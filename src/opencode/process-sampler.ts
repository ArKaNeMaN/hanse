import type { AgentRuntimeClient } from "../agent/client.js";
import type { Logger } from "../logging/logger.js";
import type { SqliteDatabase } from "../store/index.js";
import { insertAppProcessSamples, pruneAppProcessSamples } from "../store/memory-diagnostics.js";
import {
  MEMORY_SAMPLE_RETENTION_MS,
  OBSERVATION_PRUNE_INTERVAL_MS,
} from "../store/memory-samples.js";

export const APP_PROCESS_SAMPLER_BASE_BACKOFF_MS = 30_000;
export const APP_PROCESS_SAMPLER_MAX_BACKOFF_MS = 5 * 60 * 1_000;

export interface AppProcessSamplerOptions {
  db: SqliteDatabase;
  runtime: AgentRuntimeClient;
  logger: Logger;
  /** Defaults to 5 minutes. */
  intervalMs?: number;
  now?: () => number;
  retentionMs?: number;
}

/** Coordinator-side bounded process-group snapshot sampler (5-minute cadence by default). */
export class AppProcessSampler {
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

  constructor(options: AppProcessSamplerOptions) {
    this.#db = options.db;
    this.#runtime = options.runtime;
    this.#logger = options.logger;
    this.#intervalMs = options.intervalMs ?? 5 * 60 * 1_000;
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
    let stats: Awaited<ReturnType<NonNullable<AgentRuntimeClient["appProcesses"]>>>;
    try {
      stats = await this.#runtime.appProcesses?.();
    } catch (error) {
      this.#recordFailure(error);
      return;
    }
    if (this.#stopped) return;
    if (stats === undefined) {
      this.#recordFailure(new Error("app processes unavailable (runner 404 or transport failure)"));
      return;
    }
    try {
      const result = insertAppProcessSamples(
        this.#db,
        stats.apps.map((app) => ({
          appId: app.appId,
          processes: app.processes,
        })),
        sampledAt,
      );
      this.#maybePrune();
      this.#recordSuccess();
      if (result.skipped > 0) {
        this.#logger.debug("app_process_samples_skipped", { skipped: result.skipped });
      }
    } catch (error) {
      this.#recordFailure(error);
    }
  }

  #maybePrune(): void {
    const now = this.#now();
    if (now - this.#lastPruneAt < OBSERVATION_PRUNE_INTERVAL_MS) return;
    const removed = pruneAppProcessSamples(
      this.#db,
      new Date(now).toISOString(),
      this.#retentionMs,
    );
    this.#lastPruneAt = now;
    if (removed > 0) this.#logger.debug("app_process_samples_pruned", { removed });
  }

  #recordFailure(error: unknown): void {
    const message =
      error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
    if (!this.#failing) {
      this.#failing = true;
      this.#logger.warn("app_process_sampler_unavailable", { error: message });
    }
    this.#backoffMs =
      this.#backoffMs === 0
        ? APP_PROCESS_SAMPLER_BASE_BACKOFF_MS
        : Math.min(this.#backoffMs * 2, APP_PROCESS_SAMPLER_MAX_BACKOFF_MS);
    this.#nextAttemptAt = this.#now() + this.#backoffMs;
  }

  #recordSuccess(): void {
    if (this.#failing) {
      this.#failing = false;
      this.#logger.info("app_process_sampler_recovered");
    }
    this.#backoffMs = 0;
    this.#nextAttemptAt = 0;
  }
}
