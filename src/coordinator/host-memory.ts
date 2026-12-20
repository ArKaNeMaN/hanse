import type { AgentRuntimeClient } from "../agent/client.js";
import type { RuntimeHostStats } from "../agent/protocol.js";
import type { Logger } from "../logging/logger.js";
import { enqueueHostMemoryAlert } from "../notifications/host-memory.js";
import type { SettingsService } from "../settings/service.js";
import { recordEvent } from "../store/events.js";
import type { SqliteDatabase } from "../store/index.js";
import { insertHostMemorySample, pruneHostMemorySamples } from "../store/memory-diagnostics.js";
import {
  MEMORY_SAMPLE_RETENTION_MS,
  OBSERVATION_PRUNE_INTERVAL_MS,
} from "../store/memory-samples.js";
import { getNotificationMeta, writeNotificationMeta } from "../store/notifications.js";

const MIB = 1024 * 1024;

export const DEFAULT_HOST_MEMORY_WARN_MB = 1536;
export const DEFAULT_HOST_MEMORY_RECLAIM_MB = 768;
export const DEFAULT_HOST_MEMORY_HYSTERESIS_MB = 256;
export const DEFAULT_HOST_MEMORY_INTERVAL_MS = 30_000;
export const MIN_HOST_MEMORY_INTERVAL_MS = 5_000;
export const HOST_MEMORY_LEVEL_META_KEY = "host.memory.level";
export const HOST_MEMORY_STOP_WAIT_MS = 10_000;

export type HostMemoryLevel = "ok" | "warning" | "critical";

export interface HostMemoryConfig {
  warnMb: number;
  reclaimMb: number;
  hysteresisMb: number;
  intervalMs: number;
}

export interface HostMemoryView {
  level: HostMemoryLevel;
  availableBytes: number;
  totalBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
  thresholdBytes: number | null;
  sampledAt: string;
}

export interface HostMemoryMonitorOptions {
  db: SqliteDatabase;
  runtime: Pick<AgentRuntimeClient, "hostStats">;
  settings: Pick<SettingsService, "resolve">;
  logger?: Logger;
  config: HostMemoryConfig;
  now?: () => number;
  retentionMs?: number;
}

type ConfigWarn = (message: string, fields?: Record<string, unknown>) => void;

function defaultWarn(message: string, fields?: Record<string, unknown>): void {
  const suffix = fields === undefined ? "" : ` ${JSON.stringify(fields)}`;
  console.warn(`[host-memory] ${message}${suffix}`);
}

function integerEnv(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  min: number,
  warn: ConfigWarn,
): number {
  const raw = env[variable]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    warn("host_memory_invalid_config", { variable, value: raw, fallback });
    return fallback;
  }
  return parsed;
}

export function resolveHostMemoryConfig(
  env: NodeJS.ProcessEnv = process.env,
  warn: ConfigWarn = defaultWarn,
): HostMemoryConfig {
  const warnMb = integerEnv(env, "HANSE_HOST_MEMORY_WARN_MB", DEFAULT_HOST_MEMORY_WARN_MB, 1, warn);
  const reclaimMb = integerEnv(
    env,
    "HANSE_HOST_MEMORY_RECLAIM_MB",
    DEFAULT_HOST_MEMORY_RECLAIM_MB,
    1,
    warn,
  );
  const hysteresisMb = integerEnv(
    env,
    "HANSE_HOST_MEMORY_HYSTERESIS_MB",
    DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
    0,
    warn,
  );
  const intervalMs = integerEnv(
    env,
    "HANSE_HOST_MEMORY_INTERVAL_MS",
    DEFAULT_HOST_MEMORY_INTERVAL_MS,
    MIN_HOST_MEMORY_INTERVAL_MS,
    warn,
  );
  if (reclaimMb >= warnMb) {
    warn("host_memory_invalid_thresholds", {
      warnMb,
      reclaimMb,
      fallbackWarnMb: DEFAULT_HOST_MEMORY_WARN_MB,
      fallbackReclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
      fallbackHysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
    });
    return {
      warnMb: DEFAULT_HOST_MEMORY_WARN_MB,
      reclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
      hysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
      intervalMs,
    };
  }
  return { warnMb, reclaimMb, hysteresisMb, intervalMs };
}

export function nextHostMemoryLevel(
  previous: HostMemoryLevel | undefined,
  availableBytes: number,
  config: Pick<HostMemoryConfig, "warnMb" | "reclaimMb" | "hysteresisMb">,
): HostMemoryLevel {
  const warn = config.warnMb * MIB;
  const reclaim = config.reclaimMb * MIB;
  const hysteresis = config.hysteresisMb * MIB;
  const criticalClear = reclaim + hysteresis;
  const warnClear = warn + hysteresis;
  if (previous === "critical") {
    if (availableBytes <= criticalClear) return "critical";
    return availableBytes > warnClear ? "ok" : "warning";
  }
  if (previous === "warning") {
    if (availableBytes <= reclaim) return "critical";
    return availableBytes > warnClear ? "ok" : "warning";
  }
  if (availableBytes <= reclaim) return "critical";
  if (availableBytes <= warn) return "warning";
  return "ok";
}

function readLevel(db: SqliteDatabase): HostMemoryLevel | undefined {
  const raw = getNotificationMeta(db, HOST_MEMORY_LEVEL_META_KEY);
  return raw === "ok" || raw === "warning" || raw === "critical" ? raw : undefined;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200);
}

export class HostMemoryMonitor {
  readonly #db: SqliteDatabase;
  readonly #runtime: Pick<AgentRuntimeClient, "hostStats">;
  readonly #settings: Pick<SettingsService, "resolve">;
  readonly #logger: Logger | undefined;
  readonly #config: HostMemoryConfig;
  readonly #now: () => number;
  readonly #retentionMs: number;
  readonly #warnBytes: number;
  readonly #reclaimBytes: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;
  #stopped = false;
  #failing = false;
  #view: HostMemoryView | null = null;
  #lastSuccessAt = 0;
  #lastPruneAt = 0;

  constructor(options: HostMemoryMonitorOptions) {
    this.#db = options.db;
    this.#runtime = options.runtime;
    this.#settings = options.settings;
    this.#logger = options.logger;
    this.#config = options.config;
    this.#now = options.now ?? Date.now;
    this.#retentionMs = options.retentionMs ?? MEMORY_SAMPLE_RETENTION_MS;
    this.#warnBytes = options.config.warnMb * MIB;
    this.#reclaimBytes = options.config.reclaimMb * MIB;
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopped = false;
    const timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) => {
        this.#recordUnavailable(error);
      });
    }, this.#config.intervalMs);
    timer.unref?.();
    this.#timer = timer;
    void this.runOnce().catch((error: unknown) => {
      this.#recordUnavailable(error);
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    const running = this.#running;
    if (running === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HOST_MEMORY_STOP_WAIT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([running, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  runOnce(): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    if (this.#running !== undefined) return this.#running;
    const run = this.#tick().finally(() => {
      if (this.#running === run) this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  view(): HostMemoryView | null {
    if (this.#view === null) return null;
    const maxAge = Math.max(3 * this.#config.intervalMs, 90_000);
    if (this.#now() - this.#lastSuccessAt > maxAge) return null;
    return { ...this.#view };
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return;
    let stats: RuntimeHostStats | undefined;
    try {
      stats = await this.#runtime.hostStats?.();
    } catch (error) {
      this.#recordUnavailable(error);
      return;
    }
    if (this.#stopped) return;
    if (stats === undefined) {
      this.#recordUnavailable(new Error("host memory statistics are unavailable"));
      return;
    }
    try {
      this.#apply(stats);
    } catch (error) {
      this.#recordUnavailable(error);
    }
  }

  #apply(stats: RuntimeHostStats): void {
    const nowMs = this.#now();
    const sampledAt = new Date(nowMs).toISOString();
    const previous = readLevel(this.#db);
    const next = nextHostMemoryLevel(previous, stats.availableBytes, this.#config);
    const transition = {
      from: previous ?? null,
      to: next,
      availableBytes: stats.availableBytes,
      totalBytes: stats.totalBytes,
      swapTotalBytes: stats.swapTotalBytes,
      swapFreeBytes: stats.swapFreeBytes,
      warnThresholdBytes: this.#warnBytes,
      reclaimThresholdBytes: this.#reclaimBytes,
      sampledAt,
    };
    const changed = previous !== next;
    const emit = changed && !(previous === undefined && next === "ok");
    const run = this.#db.transaction(() => {
      insertHostMemorySample(
        this.#db,
        {
          totalBytes: stats.totalBytes,
          availableBytes: stats.availableBytes,
          swapTotalBytes: stats.swapTotalBytes,
          swapFreeBytes: stats.swapFreeBytes,
          freeBytes: stats.freeBytes ?? null,
          buffersBytes: stats.buffersBytes ?? null,
          cachedBytes: stats.cachedBytes ?? null,
          reclaimableBytes: stats.reclaimableBytes ?? null,
          shmemBytes: stats.shmemBytes ?? null,
        },
        sampledAt,
      );
      if (changed) {
        writeNotificationMeta(this.#db, HOST_MEMORY_LEVEL_META_KEY, next, sampledAt);
      }
      if (emit) {
        recordEvent(this.#db, "host", "host.memory_level_changed", transition);
        enqueueHostMemoryAlert({
          db: this.#db,
          settings: this.#settings,
          transition,
          now: sampledAt,
        });
      }
    });
    run();
    this.#lastSuccessAt = nowMs;
    this.#view = {
      level: next,
      availableBytes: stats.availableBytes,
      totalBytes: stats.totalBytes,
      swapTotalBytes: stats.swapTotalBytes,
      swapFreeBytes: stats.swapFreeBytes,
      thresholdBytes:
        next === "critical" ? this.#reclaimBytes : next === "warning" ? this.#warnBytes : null,
      sampledAt,
    };
    if (this.#failing) {
      this.#failing = false;
      this.#logger?.info("host_memory_telemetry_recovered");
    }
    this.#maybePrune(nowMs);
  }

  #maybePrune(nowMs: number): void {
    if (nowMs - this.#lastPruneAt < OBSERVATION_PRUNE_INTERVAL_MS) return;
    this.#lastPruneAt = nowMs;
    try {
      const removed = pruneHostMemorySamples(
        this.#db,
        new Date(nowMs).toISOString(),
        this.#retentionMs,
      );
      if (removed > 0) this.#logger?.debug("host_memory_samples_pruned", { removed });
    } catch (error) {
      this.#logger?.warn("host_memory_samples_prune_failed", { error: errorMessage(error) });
    }
  }

  #recordUnavailable(error: unknown): void {
    this.#view = null;
    if (this.#failing) return;
    this.#failing = true;
    this.#logger?.warn("host_memory_unavailable", { error: errorMessage(error) });
  }
}
