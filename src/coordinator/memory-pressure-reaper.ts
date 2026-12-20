import type { TerminalSessionRegistry } from "../http/terminal.js";
import type { Logger } from "../logging/logger.js";
import type { AgentActivityService } from "../opencode/activity.js";
import {
  AgentTransitioningError,
  DeletionPendingError,
  type InstanceManager,
  type StopOptions,
} from "../opencode/manager.js";
import { recordEvent } from "../store/events.js";
import type { SqliteDatabase } from "../store/index.js";
import type { DeploymentLock } from "./deployment-lock.js";
import type { HostMemoryView } from "./host-memory.js";

export const DEFAULT_REAPER_ERROR_COOLDOWN_MS = 5 * 60 * 1000;

export interface MemoryPressureReaperOptions {
  db: SqliteDatabase;
  manager: Pick<InstanceManager, "isRestarting" | "isLaunching" | "isBuilding" | "stopApp">;
  activity: Pick<AgentActivityService, "isActive">;
  terminalSessions: Pick<TerminalSessionRegistry, "isActive">;
  deploymentLock?: Pick<DeploymentLock, "isActive">;
  drain: { isDraining(): boolean; isShuttingDown(): boolean };
  hostMemory: { view(): HostMemoryView | null };
  logger?: Logger;
  intervalMs: number;
  now?: () => number;
  errorCooldownMs?: number;
}

export interface MemoryPressureReaperReport {
  evaluated: number;
  stopped: string | null;
  skipped: Array<{ appId: string; reason: string }>;
}

interface CandidateRow {
  id: string;
  projectId: string;
  appKey: string;
  lastActivityAt: string;
}

interface ActionStateRow {
  appDeleting: number;
  projectDeleting: number;
  state: string | null;
  phase: string | null;
  lastActivityAt: string;
}

const CANDIDATE_SQL = `
SELECT a.id AS id,
       a.project_id AS projectId,
       a.app_key AS appKey,
       MAX(
         COALESCE(a.last_agent_activity_at, a.created_at),
         COALESCE(i.started_at, a.created_at),
         a.created_at
       ) AS lastActivityAt
FROM instances i
JOIN apps a ON a.id = i.app_id
JOIN projects p ON p.id = a.project_id
WHERE COALESCE(i.runtime_state, i.state) = 'running'
  AND (i.process_phase IS NULL OR i.process_phase = 'ready')
  AND a.deleting = 0 AND p.deleting = 0
ORDER BY lastActivityAt ASC, a.id ASC`;

const ACTION_STATE_SQL = `
SELECT a.deleting AS appDeleting,
       p.deleting AS projectDeleting,
       COALESCE(i.runtime_state, i.state) AS state,
       i.process_phase AS phase,
       MAX(
         COALESCE(a.last_agent_activity_at, a.created_at),
         COALESCE(i.started_at, a.created_at),
         a.created_at
       ) AS lastActivityAt
FROM apps a
JOIN projects p ON p.id = a.project_id
LEFT JOIN instances i ON i.app_id = a.id
WHERE a.id = ?`;

function emptyReport(): MemoryPressureReaperReport {
  return { evaluated: 0, stopped: null, skipped: [] };
}

export class MemoryPressureReaper {
  readonly #db: SqliteDatabase;
  readonly #manager: MemoryPressureReaperOptions["manager"];
  readonly #activity: MemoryPressureReaperOptions["activity"];
  readonly #terminalSessions: MemoryPressureReaperOptions["terminalSessions"];
  readonly #deploymentLock: MemoryPressureReaperOptions["deploymentLock"];
  readonly #drain: MemoryPressureReaperOptions["drain"];
  readonly #hostMemory: MemoryPressureReaperOptions["hostMemory"];
  readonly #logger: Logger | undefined;
  readonly #intervalMs: number;
  readonly #now: () => number;
  readonly #errorCooldownMs: number;
  readonly #cooldowns = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<MemoryPressureReaperReport> | undefined;
  #stopped = false;
  #lastActedSample: string | null = null;
  #lastNoCandidateLogAt = 0;

  constructor(options: MemoryPressureReaperOptions) {
    this.#db = options.db;
    this.#manager = options.manager;
    this.#activity = options.activity;
    this.#terminalSessions = options.terminalSessions;
    this.#deploymentLock = options.deploymentLock;
    this.#drain = options.drain;
    this.#hostMemory = options.hostMemory;
    this.#logger = options.logger;
    this.#intervalMs = Math.max(1000, Math.floor(options.intervalMs));
    this.#now = options.now ?? Date.now;
    this.#errorCooldownMs = Math.max(
      1,
      Math.floor(options.errorCooldownMs ?? DEFAULT_REAPER_ERROR_COOLDOWN_MS),
    );
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopped = false;
    const timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) => {
        this.#logError(error);
      });
    }, this.#intervalMs);
    timer.unref?.();
    this.#timer = timer;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    const running = this.#running;
    if (running !== undefined) {
      await running.catch(() => undefined);
    }
  }

  runOnce(): Promise<MemoryPressureReaperReport> {
    if (this.#stopped) return Promise.resolve(emptyReport());
    if (this.#running !== undefined) return this.#running;
    const run = this.#run().finally(() => {
      if (this.#running === run) this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  async #run(): Promise<MemoryPressureReaperReport> {
    const report = emptyReport();
    if (this.#stopped) return report;
    const view = this.#hostMemory.view();
    if (view === null || view.level !== "critical") return report;
    if (view.sampledAt === this.#lastActedSample) return report;
    if (this.#deploymentLock?.isActive() === true) return report;
    if (this.#drain.isDraining() || this.#drain.isShuttingDown()) return report;

    let rows: CandidateRow[];
    try {
      rows = this.#db.prepare(CANDIDATE_SQL).all() as CandidateRow[];
    } catch (error) {
      this.#logError(error);
      return report;
    }
    report.evaluated = rows.length;
    if (rows.length === 0) {
      this.#maybeLogNoCandidate(view);
      return report;
    }

    for (const row of rows) {
      if (this.#stopped) break;
      const appId = row.id;
      if ((this.#cooldowns.get(appId) ?? 0) > this.#now()) {
        report.skipped.push({ appId, reason: "cooldown" });
        continue;
      }
      if (
        this.#manager.isRestarting(appId) ||
        this.#manager.isLaunching(appId) ||
        (await this.#manager.isBuilding(appId))
      ) {
        report.skipped.push({ appId, reason: "transitioning" });
        continue;
      }
      if (this.#terminalSessions.isActive(appId)) {
        report.skipped.push({ appId, reason: "terminal" });
        continue;
      }
      if (await this.#activity.isActive(appId)) {
        report.skipped.push({ appId, reason: "active" });
        continue;
      }
      if (!this.#eligibleState(appId)) {
        report.skipped.push({ appId, reason: "state" });
        continue;
      }

      let actedView: HostMemoryView | null = null;
      const guard = async (): Promise<boolean> => {
        if (this.#stopped) return false;
        if (this.#deploymentLock?.isActive() === true) return false;
        if (this.#drain.isDraining() || this.#drain.isShuttingDown()) return false;
        if (this.#terminalSessions.isActive(appId)) return false;
        if (
          this.#manager.isRestarting(appId) ||
          this.#manager.isLaunching(appId) ||
          (await this.#manager.isBuilding(appId))
        ) {
          return false;
        }
        if (await this.#activity.isActive(appId)) return false;
        if (!this.#eligibleState(appId)) return false;
        const fresh = this.#hostMemory.view();
        if (fresh === null || fresh.level !== "critical") return false;
        actedView = fresh;
        return true;
      };

      let stopped: boolean;
      try {
        stopped = await this.#manager.stopApp(appId, {
          source: "system",
          reason: "memory_pressure",
          rejectIfBusy: true,
          guard,
        } satisfies StopOptions);
      } catch (error) {
        if (error instanceof DeletionPendingError || error instanceof AgentTransitioningError) {
          report.skipped.push({
            appId,
            reason: error instanceof DeletionPendingError ? "deleting" : "transitioning",
          });
          continue;
        }
        this.#cooldowns.set(appId, this.#now() + this.#errorCooldownMs);
        report.skipped.push({ appId, reason: "error" });
        this.#logError(error, appId);
        break;
      }
      if (!stopped) {
        report.skipped.push({ appId, reason: "guard" });
        continue;
      }
      if (this.#stopped) break;
      const sample = actedView ?? view;
      this.#lastActedSample = sample.sampledAt;
      try {
        recordEvent(this.#db, appId, "app.memory_pressure_stopped", {
          appId,
          projectId: row.projectId,
          appKey: row.appKey,
          level: sample.level,
          availableBytes: sample.availableBytes,
          totalBytes: sample.totalBytes,
          thresholdBytes: sample.thresholdBytes,
          lastActivityAt: row.lastActivityAt,
          sampledAt: sample.sampledAt,
          reason: "memory_pressure",
        });
      } catch (error) {
        this.#logError(error, appId);
      }
      report.stopped = appId;
      this.#logger?.info("app.memory_pressure_stopped", {
        appId,
        availableBytes: sample.availableBytes,
        totalBytes: sample.totalBytes,
        thresholdBytes: sample.thresholdBytes,
        lastActivityAt: row.lastActivityAt,
      });
      break;
    }
    return report;
  }

  #eligibleState(appId: string): boolean {
    try {
      const state = this.#db.prepare(ACTION_STATE_SQL).get(appId) as ActionStateRow | undefined;
      return (
        state !== undefined &&
        state.appDeleting === 0 &&
        state.projectDeleting === 0 &&
        state.state === "running" &&
        (state.phase === null || state.phase === "ready")
      );
    } catch (error) {
      this.#logError(error, appId);
      return false;
    }
  }

  #maybeLogNoCandidate(view: HostMemoryView): void {
    const now = this.#now();
    if (now - this.#lastNoCandidateLogAt < 60 * 60 * 1000) return;
    this.#lastNoCandidateLogAt = now;
    this.#logger?.info("memory_pressure_no_candidate", {
      level: view.level,
      availableBytes: view.availableBytes,
      thresholdBytes: view.thresholdBytes,
    });
  }

  #logError(error: unknown, appId?: string): void {
    this.#logger?.error("memory_pressure_reaper_error", {
      ...(appId === undefined ? {} : { appId }),
      error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
    });
  }
}
