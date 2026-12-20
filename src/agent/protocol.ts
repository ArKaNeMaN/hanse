import type { AppRuntimeSpec } from "./spec.js";

/** Lifecycle states reported by the runtime backend (supervisor in B0, runner in B1/B2). */
export type RuntimeAppState = "starting" | "running" | "stopped" | "error";

/** Version handshake returned for one application host. */
export interface RuntimeVersion {
  hanseVersion: string;
  opencodeVersion: string | null;
  specHash: string;
}

/** Container-level metrics shared by application and service-container samples. */
export interface RuntimeContainerMetrics {
  usageBytes: number;
  workingSetBytes: number;
  limitBytes: number;
  anonBytes: number | null;
  fileBytes: number | null;
  activeFileBytes?: number | null;
  inactiveFileBytes?: number | null;
  shmemBytes?: number | null;
  kernelStackBytes?: number | null;
  slabBytes?: number | null;
  sockBytes?: number | null;
  pgfault?: number | null;
  pgmajfault?: number | null;
  cpuUsageUsec?: number | null;
  pids?: number | null;
}

/** One application's container memory sample. */
export interface RuntimeAppMemoryStat extends RuntimeContainerMetrics {
  appId: string;
}

/** One process-name group inside an application container (RSS summed by executable name). */
export interface RuntimeAppProcessGroup {
  name: string;
  processCount: number;
  rssBytes: number;
}

/** One application's bounded process-group snapshot. */
export interface RuntimeAppProcessStat {
  appId: string;
  processes: RuntimeAppProcessGroup[];
}

/** Response body for `GET /v1/app-processes`. */
export interface RuntimeAppProcesses {
  apps: RuntimeAppProcessStat[];
}

/** One shared coordinator-service container sample. */
export interface RuntimeServiceMemoryStat extends RuntimeContainerMetrics {
  service: "coordinator" | "runner" | "ide";
}

/** Response body for `GET /v1/service-stats`. */
export interface RuntimeServiceStats {
  services: RuntimeServiceMemoryStat[];
}

/** One Docker OOM event attributed to an application. */
export interface RuntimeOomEvent {
  appId: string;
  at: string;
}

/** Response body for `GET /v1/app-stats`. */
export interface RuntimeAppStats {
  apps: RuntimeAppMemoryStat[];
}

/** Host memory snapshot from `GET /v1/host-stats` (Linux `/proc/meminfo` fields). */
export interface RuntimeHostStats {
  totalBytes: number;
  availableBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
  freeBytes?: number;
  buffersBytes?: number;
  cachedBytes?: number;
  reclaimableBytes?: number;
  shmemBytes?: number;
}

/** Effective state of the shared IDE container. */
export type RuntimeIdeState = "running" | "stopped" | "missing";

/** Response body for `/v1/ide/status`, `/v1/ide/start`, and `/v1/ide/stop`. */
export interface RuntimeIdeStatus {
  state: RuntimeIdeState;
}

/** Effective status of one application, returned by every mutating runtime endpoint. */
export interface RuntimeAppStatus {
  appId: string;
  endpoint: string | null;
  state: RuntimeAppState;
  specHash: string | null;
  version: RuntimeVersion | null;
  containerId?: string | null;
  containerName?: string | null;
  /** Docker image ID the container was launched with; `null` when unknown. */
  imageId?: string | null;
  /** Runtime epoch start; `null` when the backend cannot report it. */
  startedAt?: string | null;
  /** Docker restart counter; `0` when the backend cannot report one. */
  restartCount?: number;
  /** Last process exit code; `null` when unknown. */
  exitCode?: number | null;
  /** Whether Docker killed the process for running out of memory. */
  oomKilled?: boolean;
  /** Runtime epoch finish; `null` when the process has not finished or is unknown. */
  finishedAt?: string | null;
  /** Recent Docker OOM events for this application. */
  oomEvents?: RuntimeOomEvent[];
  error?: string;
}

/** Effective status for a host that has never been started. */
export function stoppedStatus(appId: string): RuntimeAppStatus {
  return {
    appId,
    endpoint: null,
    state: "stopped",
    specHash: null,
    version: null,
    imageId: null,
    startedAt: null,
    restartCount: 0,
    exitCode: null,
    oomKilled: false,
    finishedAt: null,
  };
}

/** Request body for `POST /v1/apps/:appId/ensure`. */
export interface EnsureAppRequest extends AppRuntimeSpec {
  /** Pinned Docker image ID the caller resolved before the destructive stop. */
  expectedImageId?: string;
}

/** Options carried beside the hashed runtime spec on an ensure request. */
export interface EnsureAppOptions {
  expectedImageId?: string;
}

/** Response body for `GET /v1/apps/:appId/logs`. */
export interface RuntimeLogs {
  appId: string;
  logs: string;
  truncated: boolean;
}

/** Request body for `POST /v1/reconcile`: the app ids that should keep running. */
export interface ReconcileRequest {
  appIds: string[];
}

/** Response body for `POST /v1/reconcile`. */
export interface ReconcileResponse {
  stopped: string[];
  apps: RuntimeAppStatus[];
}

/** Response body for `GET /healthz` (unauthenticated). */
export interface RuntimeHealth {
  ok: true;
  hanseVersion: string;
  apps: number;
  apiVersion: number;
  minApiVersion: number;
  maxApiVersion: number;
}

/** Error response body shared by every runtime endpoint. */
export interface RuntimeErrorBody {
  error: string;
  code?: string;
  root?: string;
}

/** Status file written by the agent host under `<stateDir>/runtime/host-status.json`. */
export interface HostStatusPayload {
  hanseVersion: string;
  opencodeVersion: string | null;
  specHash: string;
  state: RuntimeAppState;
  pid: number | null;
  port: number;
  startedAt: string;
  restartCount?: number;
  exitCode?: number | null;
  oomKilled?: boolean;
  finishedAt?: string | null;
}
