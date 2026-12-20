import http from "node:http";
import type { AgentRuntimeClient } from "../agent/client.js";
import { RuntimeClientError } from "../agent/client.js";
import type { Logger } from "../logging/logger.js";
import type { DeploymentLock } from "./deployment-lock.js";

export type IdeLifecycleState = "stopped" | "starting" | "ready" | "error";
export type IdePhase =
  | "stopped"
  | "requested"
  | "starting_container"
  | "waiting_ready"
  | "ready"
  | "error";

export interface IdeStatusView {
  state: IdeLifecycleState;
  phase: IdePhase;
  startedAt: string | null;
  error: { code: string; message: string } | null;
}

export interface IdeConfig {
  idleStopMs: number;
  readyTimeoutMs: number;
  pollIntervalMs: number;
  idleCheckIntervalMs: number;
}

export const DEFAULT_IDE_IDLE_STOP_MS = 60 * 60 * 1000;
export const DEFAULT_IDE_READY_TIMEOUT_MS = 30_000;
export const DEFAULT_IDE_POLL_INTERVAL_MS = 500;

function positiveInt(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  min: number,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): number {
  const raw = env[variable]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    warn("ide_invalid_config", { variable, value: raw, fallback });
    return fallback;
  }
  return parsed;
}

export function resolveIdeConfig(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string, fields?: Record<string, unknown>) => void = (message, fields) =>
    console.warn(`[ide] ${message}${fields === undefined ? "" : ` ${JSON.stringify(fields)}`}`),
): IdeConfig {
  const idleStopMs = positiveInt(env, "HANSE_IDE_IDLE_STOP_MS", DEFAULT_IDE_IDLE_STOP_MS, 0, warn);
  const readyTimeoutMs = positiveInt(
    env,
    "HANSE_IDE_START_TIMEOUT_MS",
    DEFAULT_IDE_READY_TIMEOUT_MS,
    100,
    warn,
  );
  const pollIntervalMs = positiveInt(
    env,
    "HANSE_IDE_POLL_INTERVAL_MS",
    DEFAULT_IDE_POLL_INTERVAL_MS,
    10,
    warn,
  );
  return {
    idleStopMs,
    readyTimeoutMs,
    pollIntervalMs,
    idleCheckIntervalMs:
      idleStopMs === 0 ? 0 : Math.min(60_000, Math.max(1_000, Math.floor(idleStopMs / 2))),
  };
}

export function checkIdeReady(host: string, port: number, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ready);
    };
    const request = http.request(
      { host, port, path: "/", method: "GET", timeout: timeoutMs },
      (response) => {
        response.resume();
        const status = response.statusCode ?? 0;
        finish(status >= 200 && status < 400);
      },
    );
    request.on("timeout", () => {
      request.destroy();
      finish(false);
    });
    request.on("error", () => finish(false));
    request.end();
  });
}

export interface IdeControllerOptions {
  runtime: Pick<AgentRuntimeClient, "ideStatus" | "ideStart" | "ideStop">;
  probeReady: () => Promise<boolean>;
  deploymentLock?: Pick<DeploymentLock, "isActive">;
  drain: { isDraining(): boolean; isShuttingDown(): boolean };
  logger?: Logger;
  config: IdeConfig;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export class IdeController {
  readonly #runtime: IdeControllerOptions["runtime"];
  readonly #probeReady: () => Promise<boolean>;
  readonly #deploymentLock: IdeControllerOptions["deploymentLock"];
  readonly #drain: IdeControllerOptions["drain"];
  readonly #logger: Logger | undefined;
  readonly #config: IdeConfig;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  #state: IdeLifecycleState = "stopped";
  #phase: IdePhase = "stopped";
  #startedAt: string | null = null;
  #error: { code: string; message: string } | null = null;
  #lastActivityAt = 0;
  #activeWebSockets = 0;
  #legacy = false;
  #startFlow: Promise<void> | undefined;
  #idleStop: Promise<void> | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #stopped = false;
  #nextIdleAttemptAt = 0;

  constructor(options: IdeControllerOptions) {
    this.#runtime = options.runtime;
    this.#probeReady = options.probeReady;
    this.#deploymentLock = options.deploymentLock;
    this.#drain = options.drain;
    this.#logger = options.logger;
    this.#config = options.config;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? defaultSleep;
  }

  start(): void {
    if (this.#timer !== undefined || this.#config.idleCheckIntervalMs <= 0) return;
    this.#stopped = false;
    const timer = setInterval(() => {
      void this.checkIdle().catch((error: unknown) => {
        this.#logger?.warn("ide_idle_check_failed", { error: message(error) });
      });
    }, this.#config.idleCheckIntervalMs);
    timer.unref?.();
    this.#timer = timer;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    const flows = [this.#startFlow, this.#idleStop].filter(
      (flow): flow is Promise<void> => flow !== undefined,
    );
    await Promise.allSettled(flows);
  }

  status(): IdeStatusView {
    return {
      state: this.#state,
      phase: this.#phase,
      startedAt: this.#startedAt,
      error: this.#error === null ? null : { ...this.#error },
    };
  }

  ensureAccess(): IdeStatusView {
    if (this.#state === "ready" || this.#state === "starting") return this.status();
    if (this.#stopped) return this.status();
    if (this.#deploymentLock?.isActive() === true) {
      return this.#setError("deployment_locked", "Deployment is in progress; try again shortly.");
    }
    if (this.#drain.isDraining() || this.#drain.isShuttingDown()) {
      return this.#setError("draining", "The coordinator is restarting; try again shortly.");
    }
    if (this.#runtime.ideStatus === undefined || this.#runtime.ideStart === undefined) {
      return this.#markLegacy();
    }
    this.#beginStart();
    return this.status();
  }

  touch(): void {
    this.#lastActivityAt = this.#now();
  }

  trackWebSocket(): () => void {
    this.#activeWebSockets += 1;
    this.touch();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#activeWebSockets = Math.max(0, this.#activeWebSockets - 1);
      this.touch();
    };
  }

  #beginStart(): void {
    this.#state = "starting";
    this.#phase = "requested";
    this.#startedAt = new Date(this.#now()).toISOString();
    this.#error = null;
    const run = this.#startFlowRun()
      .catch((error: unknown) => {
        if (!this.#stopped) this.#setError(errorCode(error), message(error));
      })
      .finally(() => {
        if (this.#startFlow === run) this.#startFlow = undefined;
      });
    this.#startFlow = run;
  }

  async #startFlowRun(): Promise<void> {
    if (this.#stopped) return;
    this.#phase = "starting_container";
    const status = await this.#runtime.ideStatus?.();
    if (this.#stopped) return;
    if (status === undefined) {
      this.#markLegacy();
      return;
    }
    if (status.state === "missing") {
      this.#setError(
        "ide_missing",
        "The IDE container is missing. Create it with: docker compose --profile ide create ide",
      );
      return;
    }
    if (status.state === "stopped") {
      const started = await this.#runtime.ideStart?.();
      if (this.#stopped) return;
      if (started === undefined) {
        this.#markLegacy();
        return;
      }
      if (started.state === "missing") {
        this.#setError(
          "ide_missing",
          "The IDE container is missing. Create it with: docker compose --profile ide create ide",
        );
        return;
      }
    }
    this.#phase = "waiting_ready";
    const deadline = this.#now() + this.#config.readyTimeoutMs;
    while (!this.#stopped) {
      if (await this.#probeReady()) {
        if (this.#stopped) return;
        this.#state = "ready";
        this.#phase = "ready";
        this.#error = null;
        this.#legacy = false;
        this.#lastActivityAt = this.#now();
        return;
      }
      if (this.#now() >= deadline) {
        this.#setError("ready_timeout", "The IDE did not become ready in time.");
        return;
      }
      await this.#sleep(this.#config.pollIntervalMs);
    }
  }

  #markLegacy(): IdeStatusView {
    this.#legacy = true;
    this.#state = "ready";
    this.#phase = "ready";
    this.#startedAt = null;
    this.#error = null;
    this.#lastActivityAt = this.#now();
    return this.status();
  }

  #setError(code: string, messageText: string): IdeStatusView {
    this.#state = "error";
    this.#phase = "error";
    this.#startedAt = null;
    this.#error = { code, message: messageText.slice(0, 500) };
    this.#legacy = false;
    return this.status();
  }

  async checkIdle(): Promise<void> {
    if (this.#stopped || this.#state !== "ready" || this.#legacy) return;
    if (this.#config.idleStopMs <= 0 || this.#activeWebSockets > 0) return;
    const now = this.#now();
    if (now - this.#lastActivityAt < this.#config.idleStopMs) return;
    if (now < this.#nextIdleAttemptAt) return;
    if (this.#deploymentLock?.isActive() === true) return;
    if (this.#drain.isDraining() || this.#drain.isShuttingDown()) return;
    if (this.#idleStop !== undefined) return;
    if (this.#runtime.ideStop === undefined) return;
    const run = this.#idleStopRun();
    this.#idleStop = run;
    try {
      await run;
    } finally {
      if (this.#idleStop === run) this.#idleStop = undefined;
    }
  }

  async #idleStopRun(): Promise<void> {
    try {
      const result = await this.#runtime.ideStop?.();
      if (this.#stopped) return;
      if (result?.state === "missing") {
        this.#setError("ide_missing", "The IDE container is missing.");
        return;
      }
      this.#state = "stopped";
      this.#phase = "stopped";
      this.#startedAt = null;
      this.#error = null;
      this.#logger?.info("ide_idle_stopped");
    } catch (error) {
      this.#nextIdleAttemptAt = this.#now() + 60_000;
      this.#logger?.warn("ide_idle_stop_failed", { error: message(error) });
    }
  }
}

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

function errorCode(error: unknown): string {
  if (error instanceof RuntimeClientError && error.code === "ide_missing") return "ide_missing";
  return "start_failed";
}
