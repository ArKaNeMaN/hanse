import type { AgentRuntimeClient } from "../agent/client.js";
import type { Logger } from "../logging/logger.js";
import type { SqliteDatabase } from "../store/index.js";
import {
  insertServiceMemorySamples,
  pruneServiceMemorySamples,
  type ServiceContainerKey,
  type ServiceMemorySampleInput,
} from "../store/memory-diagnostics.js";
import {
  MEMORY_SAMPLE_INTERVAL_MS,
  MEMORY_SAMPLE_RETENTION_MS,
  OBSERVATION_PRUNE_INTERVAL_MS,
} from "../store/memory-samples.js";

export const SERVICE_SAMPLER_BASE_BACKOFF_MS = 30_000;
export const SERVICE_SAMPLER_MAX_BACKOFF_MS = 5 * 60 * 1_000;
const SERVICE_KEYS = new Set<ServiceContainerKey>(["coordinator", "runner", "ide"]);

export interface ServiceMemorySamplerOptions {
  db: SqliteDatabase;
  runtime: AgentRuntimeClient;
  logger: Logger;
  intervalMs?: number;
  now?: () => number;
  retentionMs?: number;
}

/** Coordinator-side sampler for the fixed coordinator, runner, and IDE containers. */
export class ServiceMemorySampler {
  readonly #db: SqliteDatabase;
  readonly #runtime: AgentRuntimeClient;
  readonly #logger: Logger;
  readonly #intervalMs: number;
  readonly #now: () => number;
  readonly #retentionMs: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;
  #stopped = false;
  #failing = false;
  #backoffMs = 0;
  #nextAttemptAt = 0;
  #lastPruneAt = 0;

  constructor(options: ServiceMemorySamplerOptions) {
    this.#db = options.db;
    this.#runtime = options.runtime;
    this.#logger = options.logger;
    this.#intervalMs = options.intervalMs ?? MEMORY_SAMPLE_INTERVAL_MS;
    this.#now = options.now ?? Date.now;
    this.#retentionMs = options.retentionMs ?? MEMORY_SAMPLE_RETENTION_MS;
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopped = false;
    const timer = setInterval(() => this.#onInterval(), this.#intervalMs);
    timer.unref?.();
    this.#timer = timer;
    void this.runOnce();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    const running = this.#running;
    if (running !== undefined) await running;
  }

  runOnce(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    const run = this.#tick().finally(() => {
      if (this.#running === run) this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  #onInterval(): void {
    if (this.#stopped) return;
    if (this.#now() < this.#nextAttemptAt) return;
    void this.runOnce();
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return;
    const sampledAt = new Date(this.#now()).toISOString();
    let stats: Awaited<ReturnType<NonNullable<AgentRuntimeClient["serviceStats"]>>>;
    try {
      stats = await this.#runtime.serviceStats?.();
    } catch (error) {
      this.#recordFailure(error);
      return;
    }
    if (this.#stopped) return;
    if (stats === undefined) {
      this.#recordFailure(new Error("service stats unavailable (runner 404 or transport failure)"));
      return;
    }
    try {
      const samples: ServiceMemorySampleInput[] = [];
      for (const stat of stats.services) {
        if (!SERVICE_KEYS.has(stat.service)) continue;
        samples.push({
          service: stat.service,
          usageBytes: stat.usageBytes,
          workingSetBytes: stat.workingSetBytes,
          limitBytes: stat.limitBytes,
          anonBytes: stat.anonBytes,
          fileBytes: stat.fileBytes,
          activeFileBytes: stat.activeFileBytes ?? null,
          inactiveFileBytes: stat.inactiveFileBytes ?? null,
          shmemBytes: stat.shmemBytes ?? null,
          kernelStackBytes: stat.kernelStackBytes ?? null,
          slabBytes: stat.slabBytes ?? null,
          sockBytes: stat.sockBytes ?? null,
          pgfault: stat.pgfault ?? null,
          pgmajfault: stat.pgmajfault ?? null,
          cpuUsageUsec: stat.cpuUsageUsec ?? null,
          pids: stat.pids ?? null,
        });
      }
      insertServiceMemorySamples(this.#db, samples, sampledAt);
      this.#maybePrune();
      this.#recordSuccess();
    } catch (error) {
      this.#recordFailure(error);
    }
  }

  #maybePrune(): void {
    const now = this.#now();
    if (now - this.#lastPruneAt < OBSERVATION_PRUNE_INTERVAL_MS) return;
    const removed = pruneServiceMemorySamples(
      this.#db,
      new Date(now).toISOString(),
      this.#retentionMs,
    );
    this.#lastPruneAt = now;
    if (removed > 0) this.#logger.debug("service_memory_samples_pruned", { removed });
  }

  #recordFailure(error: unknown): void {
    const message =
      error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
    if (!this.#failing) {
      this.#failing = true;
      this.#logger.warn("service_memory_sampler_unavailable", { error: message });
    }
    this.#backoffMs =
      this.#backoffMs === 0
        ? SERVICE_SAMPLER_BASE_BACKOFF_MS
        : Math.min(this.#backoffMs * 2, SERVICE_SAMPLER_MAX_BACKOFF_MS);
    this.#nextAttemptAt = this.#now() + this.#backoffMs;
  }

  #recordSuccess(): void {
    if (this.#failing) {
      this.#failing = false;
      this.#logger.info("service_memory_sampler_recovered");
    }
    this.#backoffMs = 0;
    this.#nextAttemptAt = 0;
  }
}
