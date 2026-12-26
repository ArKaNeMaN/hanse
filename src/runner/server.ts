import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  type ReconcileResponse,
  type RuntimeAppMemoryStat,
  type RuntimeAppProcesses,
  type RuntimeAppProcessGroup,
  type RuntimeAppState,
  type RuntimeAppStats,
  type RuntimeAppStatus,
  type RuntimeErrorBody,
  type RuntimeIdeStatus,
  type RuntimeLogs,
  type RuntimeServiceMemoryStat,
  type RuntimeServiceStats,
  stoppedStatus,
} from "../agent/protocol.js";
import { isValidAppId } from "../agent/spec.js";
import { ConfigError } from "../config/load.js";
import { shellQuote } from "../git/env.js";
import { GitError, isGitErrorCode } from "../git/errors.js";
import { writeGitCredentialFiles } from "../git/materialize.js";
import {
  GIT_SANDBOX_APP_DIR_ENV,
  GIT_SANDBOX_BRANCH_ENV,
  GIT_SANDBOX_MESSAGE_ENV,
  GIT_SANDBOX_OPERATION_ENV,
  GIT_SANDBOX_TEST_KIND_ENV,
  GIT_SANDBOX_TEST_REMOTE_ENV,
  type GitOpPayload,
} from "../git/op.js";
import {
  type GitOperation,
  type GitRequest,
  type GitTestRequest,
  type GitTestResult,
  validateGitRequest,
  validateGitTestRequest,
} from "../git/request.js";
import { readRegularFileNoFollow } from "../opencode/password.js";
import { isInside, resolveWithinRoot } from "../runtime/app-path.js";
import {
  ATTACHMENTS_CONTAINER_DIR,
  GIT_CONTAINER_APP_CREDENTIAL_DIR,
  MOUNTS_ATTACHMENTS_DIR,
  MOUNTS_GIT_DIR,
  mountsGitDir,
} from "../shared/mounts.js";
import { VERSION } from "../version.js";
import { ensureBuildNetwork } from "./build-network.js";
import { ContainerEventTracker } from "./container-events.js";
import {
  type DockerBuildRuntime,
  type DockerContainerInspect,
  type DockerContainerSummary,
  DockerError,
  type DockerExecRuntime,
  type DockerExecSize,
  type DockerExecStream,
  type DockerImageInspect,
  type DockerRuntime,
} from "./docker.js";
import { readHostMeminfo } from "./host-memory.js";
import { ImageGcError, ImageGcService } from "./image-gc.js";
import {
  ImageGate,
  ImageMutationConflictError,
  type ImageMutationLease,
  ImageMutationMutex,
} from "./image-mutation.js";
import { ImagePullError, ImagePullService } from "./image-pull.js";
import type { ImageValidationRuntime } from "./image-validation.js";
import { ImageBuildError, ImageBuildService, resolveImageDigest } from "./images.js";
import { GIT_LABEL, NAME_VERSION_LABEL, VALIDATION_LABEL } from "./labels.js";
import { appContainerName, appNetworkName, legacyAppNetworkName } from "./names.js";
import { PackageRunnerError, validatePackagesBodyLimit } from "./packages.js";
import {
  DEFAULT_BUILD_NETWORK,
  hostPathForSpecEnv,
  MountSourceUnsafeError,
  normalizeImageReference,
  RUNNER_APP_PORT,
  RUNNER_CONTAINER_WORKSPACE_ROOT,
  type RunnerConfig,
  type RunnerSpec,
  validateRunnerSpec,
} from "./validate.js";
import * as versions from "./versions.js";
import { acceptWebSocket, websocketHandshakeError } from "./ws.js";

const MAX_BODY_BYTES = 64 * 1024;
const IMAGE_PULL_DEADLINE_MS = 10 * 60 * 1000;
const MAX_RECONCILE_APPS = 1000;
const MAX_INSPECT_DIGESTS = 16;
const MAX_INSPECT_DIGEST_LENGTH = 255;
const MAX_INSPECT_BODY_BYTES = 8 * 1024;
const BUILD_ID = /^[A-Za-z0-9-]{1,64}$/;
const DEFAULT_LOG_TAIL = 500;
const RUNNER_ENTRYPOINT = "/usr/local/bin/hanse-agent-entrypoint";
const CONTAINER_CREATE_TIMEOUT_MS = 20_000;
const EXEC_SHELL = "if [ -x /bin/bash ]; then exec /bin/bash -l; fi; exec /bin/sh -l";
const MAX_EXEC_DIMENSION = 1000;
const GIT_TEST_TIMEOUT_MS = 75_000;
const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024;
const GIT_LOG_TAIL = 10_000;
const GIT_CONTAINER_MEMORY_BYTES = 1024 * 1024 * 1024;
const GIT_CONTAINER_NANO_CPUS = 1;
const GIT_CONTAINER_PIDS_LIMIT = 128;
const GIT_NETWORK_OPERATIONS: ReadonlySet<GitOperation> = new Set(["fetch", "update", "push"]);
const GIT_TIMEOUTS: Record<GitOperation, number> = {
  status: 45_000,
  fetch: 135_000,
  update: 135_000,
  switch: 45_000,
  commit: 45_000,
  "commit-staged-untracked": 45_000,
  push: 195_000,
};
/** Running one-shots older than this are orphans: it exceeds every one-shot operation timeout. */
const ONE_SHOT_MAX_AGE_MS = 10 * 60 * 1000;
const ONE_SHOT_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const APP_STATS_CONCURRENCY = 4;
const APP_STATS_CALL_TIMEOUT_MS = 5_000;
const APP_STATS_BATCH_DEADLINE_MS = 15_000;
const MAX_APP_PROCESS_GROUPS = 12;
const OTHER_PROCESS_GROUP = "(other)";
const MAX_PROCESS_NAME_LENGTH = 64;
const OOM_EVENTS_DEFAULT_WINDOW_MS = 10 * 60 * 1000;

class RunnerError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "RunnerError";
    this.status = status;
    this.code = code;
  }
}

/** A failure reported by the sandboxed git helper; the wire code is a git error code. */
class RunnerGitError extends Error {
  readonly status: number;
  readonly code: string;
  readonly root?: string;

  constructor(code: string, status: number, message: string, root?: string) {
    super(message);
    this.name = "RunnerGitError";
    this.code = code;
    this.status = status;
    this.root = root;
  }
}

interface GitContainerMounts {
  hostAppDir: string;
  containerAppDir: string;
}

interface GitEnvelope {
  status?: unknown;
  result?: unknown;
  test?: unknown;
  error?: string;
  code?: string;
  root?: string;
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  response.end(payload);
}

function writeSocketResponse(socket: Duplex, status: number, body: unknown): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const payload = JSON.stringify(body);
  socket.write(
    [
      `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}`,
      "content-type: application/json; charset=utf-8",
      `content-length: ${Buffer.byteLength(payload)}`,
      "cache-control: no-store",
      "connection: close",
      "",
      payload,
    ].join("\r\n"),
  );
  socket.end();
}

function parseResizeControl(data: Buffer, type: "text" | "binary"): DockerExecSize | undefined {
  if (type !== "text") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const candidate = parsed as { type?: unknown; rows?: unknown; cols?: unknown };
  if (candidate.type !== "resize") return undefined;
  if (!Number.isInteger(candidate.rows) || !Number.isInteger(candidate.cols)) return undefined;
  const rows = candidate.rows as number;
  const cols = candidate.cols as number;
  if (rows < 1 || cols < 1 || rows > MAX_EXEC_DIMENSION || cols > MAX_EXEC_DIMENSION) {
    return undefined;
  }
  return { rows, cols };
}

function bearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

function tokenMatches(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const declared = Number(request.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new RunnerError(413, "request body too large");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) {
      throw new RunnerError(413, "request body too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const body = await readBody(request, maxBytes);
  if (body.trim().length === 0) {
    throw new RunnerError(400, "request body is required");
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new RunnerError(400, "request body must be valid JSON");
  }
}

async function readOptionalJson(request: IncomingMessage): Promise<unknown> {
  const body = await readBody(request);
  if (body.trim().length === 0) return {};
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new RunnerError(400, "request body must be valid JSON");
  }
}

function errorBody(error: unknown): RuntimeErrorBody {
  if (error instanceof MountSourceUnsafeError) {
    return { error: error.message, code: error.code };
  }
  if (error instanceof ConfigError) {
    return { error: error.message, code: error.code };
  }
  if (error instanceof RunnerGitError) {
    return {
      error: error.message,
      code: error.code,
      ...(error.root === undefined ? {} : { root: error.root }),
    };
  }
  if (error instanceof ImageBuildError) {
    return { error: error.message, ...(error.code === undefined ? {} : { code: error.code }) };
  }
  if (error instanceof PackageRunnerError) {
    return { error: error.message, code: error.code };
  }
  if (error instanceof ImageGcError) {
    return { error: error.message, code: error.code };
  }
  if (error instanceof RunnerError) {
    return { error: error.message, ...(error.code === undefined ? {} : { code: error.code }) };
  }
  if (error instanceof DockerError) {
    return { error: error.message, code: "docker_error" };
  }
  return { error: "internal error" };
}

function statusFor(error: unknown): number {
  if (error instanceof MountSourceUnsafeError) return 409;
  if (error instanceof RunnerGitError) return error.status;
  if (error instanceof ImageBuildError) return error.status;
  if (error instanceof PackageRunnerError) return error.status;
  if (error instanceof ImageGcError) return error.status;
  if (error instanceof RunnerError) return error.status;
  if (error instanceof ConfigError) return 400;
  if (error instanceof DockerError) return error.status >= 500 ? 502 : 400;
  return 500;
}

function appIdFromContainer(summary: { Labels?: Record<string, string> }): string | undefined {
  return summary.Labels?.["hanse.app.id"];
}

function stripContainerSlash(name: string | undefined): string | undefined {
  if (name === undefined || name.length === 0) return undefined;
  return name.startsWith("/") ? name.slice(1) : name;
}

function summaryContainerName(summary: DockerContainerSummary): string | undefined {
  return stripContainerSlash(
    summary.Names?.find((name) => typeof name === "string" && name.length > 0),
  );
}

function inspectContainerName(inspect: DockerContainerInspect): string | undefined {
  return stripContainerSlash(inspect.Name);
}

/** Only an exited/dead container is safe to replace automatically; anything else fails closed. */
function isStoppedLegacyState(state: string | undefined): boolean {
  return state === "exited" || state === "dead";
}

function isLiveOneShotState(state: string | undefined): boolean {
  return state === "running" || state === "paused" || state === "restarting";
}

function logOneShotSweep(removed: readonly string[]): void {
  if (removed.length > 0) {
    console.log(`[runner] swept ${removed.length} stale one-shot container(s)`);
  }
}

function containerState(inspect: DockerContainerInspect): RuntimeAppState {
  if (inspect.State?.Running === true) return "running";
  const status = inspect.State?.Status;
  if (status === "created" || status === "restarting") return "starting";
  if (
    inspect.State?.Error !== undefined ||
    (inspect.State?.ExitCode !== undefined && inspect.State.ExitCode !== 0)
  ) {
    return "error";
  }
  return "stopped";
}

function restartCount(inspect: DockerContainerInspect): number {
  const value = inspect.RestartCount;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function parseOomSince(raw: string | null): string | undefined {
  if (raw === null || raw.trim().length === 0) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function sanitizeProcessName(raw: string): string {
  let result = "";
  let count = 0;
  for (const character of raw) {
    const code = character.codePointAt(0) ?? 0;
    const clean = code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : character;
    if (count >= MAX_PROCESS_NAME_LENGTH) break;
    result += clean;
    count += 1;
  }
  const trimmed = result.trim();
  return trimmed.length === 0 ? "(unknown)" : trimmed;
}

function aggregateProcessGroups(
  processes: ReadonlyArray<{ name: string; rssBytes: number }>,
): RuntimeAppProcessGroup[] {
  const grouped = new Map<string, { processCount: number; rssBytes: number }>();
  for (const process of processes) {
    const name = sanitizeProcessName(process.name);
    const current = grouped.get(name);
    if (current === undefined) {
      grouped.set(name, { processCount: 1, rssBytes: process.rssBytes });
    } else {
      current.processCount += 1;
      current.rssBytes += process.rssBytes;
    }
  }
  const sorted = [...grouped.entries()]
    .map(([name, value]) => ({ name, ...value }))
    .sort(
      (left, right) =>
        right.rssBytes - left.rssBytes ||
        right.processCount - left.processCount ||
        left.name.localeCompare(right.name),
    );
  if (sorted.length <= MAX_APP_PROCESS_GROUPS) return sorted;
  const kept = sorted.slice(0, MAX_APP_PROCESS_GROUPS);
  const rest = sorted.slice(MAX_APP_PROCESS_GROUPS);
  kept.push({
    name: OTHER_PROCESS_GROUP,
    processCount: rest.reduce((total, group) => total + group.processCount, 0),
    rssBytes: rest.reduce((total, group) => total + group.rssBytes, 0),
  });
  return kept;
}

function containerNameMatches(container: DockerContainerSummary, name: string): boolean {
  return (container.Names ?? []).some((entry) => entry.replace(/^\/+/, "") === name);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function statusFromInspect(
  appId: string,
  containerName: string,
  inspect: DockerContainerInspect,
): RuntimeAppStatus {
  const state = containerState(inspect);
  const specHash = inspect.Config?.Labels?.["hanse.spec.hash"] ?? null;
  return {
    appId,
    endpoint:
      state === "running" || state === "starting"
        ? `http://${containerName}:${RUNNER_APP_PORT}`
        : null,
    state,
    specHash,
    version: null,
    containerId: inspect.Id,
    containerName,
    imageId: inspect.Image ?? null,
    startedAt: inspect.State?.StartedAt ?? null,
    restartCount: restartCount(inspect),
    exitCode: inspect.State?.ExitCode ?? null,
    oomKilled: inspect.State?.OOMKilled === true,
    finishedAt: inspect.State?.FinishedAt ?? null,
    ...(inspect.State?.Error === undefined ? {} : { error: inspect.State.Error }),
  };
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function boundedRepoDigests(value: readonly string[] | undefined): string[] {
  const digests: string[] = [];
  for (const entry of value ?? []) {
    if (digests.length >= MAX_INSPECT_DIGESTS) break;
    if (typeof entry !== "string") continue;
    if (entry.length === 0 || entry.length > MAX_INSPECT_DIGEST_LENGTH) continue;
    if (hasControlCharacters(entry)) continue;
    digests.push(entry);
  }
  return digests;
}

function containerEnvironment(spec: RunnerSpec): Record<string, string> {
  const env: Record<string, string> = { ...spec.env };
  const passwordFile = hostPathForSpecEnv(spec, "HANSE_OPENCODE_PASSWORD_FILE");
  if (passwordFile !== undefined) {
    let password: string;
    try {
      password = (readRegularFileNoFollow(passwordFile) ?? "").trim();
    } catch (error) {
      throw new RunnerError(
        400,
        `cannot read opencode password file: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (password.length === 0) {
      throw new RunnerError(400, "opencode password file is empty");
    }
    env.OPENCODE_SERVER_PASSWORD = password;
  }
  delete env.HANSE_OPENCODE_PASSWORD_FILE;
  return env;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gitStatusFor(code: string): number {
  switch (code) {
    case "invalid_input":
    case "invalid_remote":
    case "credential_scheme_mismatch":
    case "host_not_allowed":
      return 400;
    case "outside_workspace":
      return 403;
    case "auth_failed":
      return 502;
    case "timeout":
      return 504;
    case "output_too_large":
      return 500;
    case "git_failed":
      return 502;
    case "runner_required":
      return 503;
    case "not_running":
    case "restart_required":
    case "missing_remote":
      return 409;
    default:
      return 409;
  }
}

/**
 * Derive the app mount from the managed container's bind list.
 *
 * Only a bind whose destination is inside the fixed `/data/workspace` root is accepted; the host
 * source is re-resolved under `HANSE_HOST_WORKSPACE`, so a container with forged labels or binds
 * cannot point the one-shot git container at an arbitrary host path.
 */
function gitContainerMounts(
  inspect: DockerContainerInspect,
  config: RunnerConfig,
): GitContainerMounts | undefined {
  const marker = `:${RUNNER_CONTAINER_WORKSPACE_ROOT}/`;
  for (const bind of inspect.HostConfig?.Binds ?? []) {
    const at = bind.lastIndexOf(marker);
    if (at <= 0) continue;
    const source = bind.slice(0, at);
    const target = bind.slice(at + 1).split(":")[0] ?? "";
    if (!path.isAbsolute(source)) continue;
    if (!isInside(RUNNER_CONTAINER_WORKSPACE_ROOT, target)) continue;
    if (target === RUNNER_CONTAINER_WORKSPACE_ROOT) continue;
    const hostAppDir = resolveWithinRoot({
      target: source,
      root: config.hostWorkspace,
      label: "git appDir",
    });
    return { hostAppDir, containerAppDir: target };
  }
  return undefined;
}

interface ManagedGitDirectory {
  hostAgentsRoot: string;
  credentialDirHost: string;
}

function restartRequired(message: string): RunnerError {
  return new RunnerError(409, message, "restart_required");
}

function mountSourceUnsafe(message: string): RunnerError {
  return new RunnerError(409, message, "mount_source_unsafe");
}

function realDirectory(directory: string): boolean {
  const info = lstatSync(directory, { throwIfNoEntry: false });
  return info !== undefined && !info.isSymbolicLink() && info.isDirectory();
}

function requiredMountLeaf(hostMountsAppDir: string | undefined, leaf: string): string {
  if (hostMountsAppDir === undefined) {
    throw mountSourceUnsafe("application mount-source directory is not configured");
  }
  const source = path.join(hostMountsAppDir, leaf);
  if (!realDirectory(source)) {
    throw mountSourceUnsafe(`mount source is missing or unsafe: ${leaf}`);
  }
  return source;
}

function mountsGitBind(spec: RunnerSpec): string[] {
  if (spec.hostMountsAppDir === undefined) return [];
  const source = requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_GIT_DIR);
  return [`${source}:${GIT_CONTAINER_APP_CREDENTIAL_DIR}:ro`];
}

function managedGitDirectory(
  inspect: DockerContainerInspect,
  config: RunnerConfig,
): ManagedGitDirectory {
  if (config.hostMounts === undefined) {
    throw mountSourceUnsafe("HANSE_HOST_MOUNTS is not configured");
  }
  const label = inspect.Config?.Labels?.["hanse.agents.root"];
  if (label === undefined || label.trim().length === 0) {
    throw restartRequired("Restart the agent to materialize git credentials.");
  }
  let hostAgentsRoot: string;
  try {
    hostAgentsRoot = resolveWithinRoot({
      target: label,
      root: config.hostAgents,
      label: "hanse.agents.root",
    });
  } catch {
    throw restartRequired("Restart the agent to materialize git credentials.");
  }
  const relative = path.relative(config.hostAgents, hostAgentsRoot);
  const segments = relative.split(path.sep);
  if (relative.length === 0 || segments.length !== 2) {
    throw restartRequired("Restart the agent to materialize git credentials.");
  }
  const projectSegment = segments[0] as string;
  const appSegment = segments[1] as string;
  const credentialDir = mountsGitDir(config.hostMounts, projectSegment, appSegment);
  let realCredentialDir: string;
  try {
    const realMountsRoot = realpathSync(config.hostMounts);
    realCredentialDir = realpathSync(credentialDir);
    const expected = path.join(realMountsRoot, projectSegment, appSegment, MOUNTS_GIT_DIR);
    if (realCredentialDir !== expected || !isInside(realMountsRoot, realCredentialDir)) {
      throw new Error("unsafe");
    }
  } catch {
    throw mountSourceUnsafe("the application git mount source is missing or unsafe");
  }
  if (!realDirectory(credentialDir)) {
    throw mountSourceUnsafe("the application git mount source is not a real directory");
  }
  for (const file of ["config", "ssh", "askpass"]) {
    if (!existsSync(path.join(credentialDir, file))) {
      throw restartRequired("Restart the agent to materialize git credentials.");
    }
  }
  return { hostAgentsRoot, credentialDirHost: credentialDir };
}

function managedGitEnv(operation?: GitRequest, test?: GitTestRequest): Record<string, string> {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp/hanse-git-home",
    TMPDIR: "/tmp",
    LC_ALL: "C",
    LANG: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: `${GIT_CONTAINER_APP_CREDENTIAL_DIR}/config`,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: shellQuote(`${GIT_CONTAINER_APP_CREDENTIAL_DIR}/ssh`),
    GIT_ASKPASS: `${GIT_CONTAINER_APP_CREDENTIAL_DIR}/askpass`,
    GIT_ASKPASS_REQUIRE: "force",
    HANSE_CREDENTIALS_DIR: GIT_CONTAINER_APP_CREDENTIAL_DIR,
    HANSE_CREDENTIALS_READONLY: "1",
    ...(operation === undefined ? {} : { [GIT_SANDBOX_OPERATION_ENV]: operation.operation }),
    ...(operation?.branch === undefined ? {} : { [GIT_SANDBOX_BRANCH_ENV]: operation.branch }),
    ...(operation?.message === undefined ? {} : { [GIT_SANDBOX_MESSAGE_ENV]: operation.message }),
    ...(test === undefined
      ? {}
      : {
          [GIT_SANDBOX_OPERATION_ENV]: "test",
          [GIT_SANDBOX_TEST_KIND_ENV]: test.kind,
          ...(test.remote === undefined ? {} : { [GIT_SANDBOX_TEST_REMOTE_ENV]: test.remote }),
        }),
  };
}

function gitContainerEnv(request: GitRequest, containerAppDir: string): Record<string, string> {
  return {
    ...managedGitEnv(request),
    [GIT_SANDBOX_APP_DIR_ENV]: containerAppDir,
  };
}

function gitTestContainerEnv(
  request: GitTestRequest,
  containerAppDir: string,
): Record<string, string> {
  return {
    ...managedGitEnv(undefined, request),
    [GIT_SANDBOX_APP_DIR_ENV]: containerAppDir,
  };
}

function parseGitEnvelope(
  logs: string,
  exitCode: number,
  credentialsMaterialized: boolean,
  config: RunnerConfig,
): GitEnvelope {
  if (logs.length > MAX_GIT_OUTPUT_BYTES) {
    throw new RunnerGitError(
      "output_too_large",
      gitStatusFor("output_too_large"),
      "sandboxed git output exceeded the 4 MiB limit",
    );
  }
  const text = logs.trim();
  if (text.length === 0) {
    const hint =
      exitCode === 127 ? "; the app image does not provide /usr/local/bin/hanse git-op" : "";
    throw new RunnerGitError(
      "git_failed",
      gitStatusFor("git_failed"),
      `sandboxed git exited with code ${exitCode} without a result${hint}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RunnerGitError(
      "git_failed",
      gitStatusFor("git_failed"),
      `sandboxed git returned an unreadable result (exit code ${exitCode})`,
    );
  }
  if (!isRecord(parsed)) {
    throw new RunnerGitError(
      "git_failed",
      gitStatusFor("git_failed"),
      "sandboxed git returned an invalid result",
    );
  }
  if (typeof parsed.error === "string") {
    const code = isGitErrorCode(parsed.code) ? parsed.code : "git_failed";
    let message = parsed.error;
    if (
      code === "auth_failed" &&
      !credentialsMaterialized &&
      !/credentials are not configured/i.test(message)
    ) {
      message = `${message} Git credentials are not configured for this application. Configure SSH or HTTPS in Settings.`;
    }
    const root = typeof parsed.root === "string" ? hostGitRoot(parsed.root, config) : undefined;
    throw new RunnerGitError(code, gitStatusFor(code), message, root);
  }
  if (exitCode !== 0) {
    throw new RunnerGitError(
      "git_failed",
      gitStatusFor("git_failed"),
      `sandboxed git exited with code ${exitCode}`,
    );
  }
  return parsed as GitEnvelope;
}

function hostGitRoot(root: string, config: RunnerConfig): string {
  if (!isInside(RUNNER_CONTAINER_WORKSPACE_ROOT, root)) return root;
  const relative = path.posix.relative(RUNNER_CONTAINER_WORKSPACE_ROOT, root);
  return relative.length === 0
    ? config.hostWorkspace
    : path.join(config.hostWorkspace, ...relative.split("/"));
}

function mapGitPayloadRoots(payload: GitEnvelope, config: RunnerConfig): GitEnvelope {
  if (isRecord(payload.status) && typeof payload.status.root === "string") {
    payload.status = { ...payload.status, root: hostGitRoot(payload.status.root, config) };
  }
  if (isRecord(payload.result)) {
    const status = payload.result.status;
    if (isRecord(status) && typeof status.root === "string") {
      payload.result = {
        ...payload.result,
        status: { ...status, root: hostGitRoot(status.root, config) },
      };
    }
  }
  return payload;
}

export interface RunnerServiceOptions {
  config: RunnerConfig;
  docker: DockerRuntime;
  containerEvents?: ContainerEventTracker;
  exec?: DockerExecRuntime;
  build?: DockerBuildRuntime;
  validation?: ImageValidationRuntime;
  imageGc?: ImageGcService;
  mutex?: ImageMutationMutex;
  gate?: ImageGate;
}

/** Per-app container runtime behind the same API shape as the B0 supervisor. */
export class RunnerService {
  readonly #config: RunnerConfig;
  readonly #docker: DockerRuntime;
  readonly #containerEvents: ContainerEventTracker | undefined;
  readonly #exec: DockerExecRuntime | undefined;
  readonly #images: ImageBuildService;
  readonly #imageGc: ImageGcService;
  readonly #imagePull: ImagePullService;
  readonly #gate: ImageGate;

  constructor(options: RunnerServiceOptions) {
    this.#config = options.config;
    this.#docker = options.docker;
    this.#containerEvents = options.containerEvents;
    this.#exec = options.exec;
    const inspectImage = options.docker.inspectImage?.bind(options.docker);
    const mutex = options.mutex ?? new ImageMutationMutex();
    const gate = options.gate ?? new ImageGate();
    this.#gate = gate;
    this.#images = new ImageBuildService({
      config: options.config,
      mutex,
      gate,
      network: options.docker,
      ...(options.build === undefined ? {} : { build: options.build }),
      ...(options.validation === undefined ? {} : { validation: options.validation }),
      ...(inspectImage === undefined ? {} : { inspectImage }),
      ...(options.docker.tagImage === undefined
        ? {}
        : { tagImage: options.docker.tagImage.bind(options.docker) }),
      ...(options.docker.removeImage === undefined
        ? {}
        : { removeImage: options.docker.removeImage.bind(options.docker) }),
      ...(options.docker.systemDf === undefined
        ? {}
        : { systemDf: options.docker.systemDf.bind(options.docker) }),
    });
    this.#imageGc =
      options.imageGc ??
      new ImageGcService({
        docker: options.docker,
        ...(options.config.dockerDataRoot === undefined
          ? {}
          : { diskPath: options.config.dockerDataRoot }),
        mutex,
        gate,
        protectedRefs: () => this.#images.protectedBuildTags(),
      });
    this.#imagePull = new ImagePullService({
      config: options.config,
      docker: options.docker,
      imageGc: this.#imageGc,
      mutex,
      gate,
    });
  }

  #enforceResourceLimits(spec: RunnerSpec): void {
    const { appMemoryMaxMb, appCpusMax, appPidsMax } = this.#config;
    if (appMemoryMaxMb !== undefined && spec.resources.memoryBytes > appMemoryMaxMb * 1024 * 1024) {
      throw new RunnerError(
        400,
        `resources.memoryBytes exceeds the runner maximum of ${appMemoryMaxMb} MiB`,
        "resource_limit",
      );
    }
    if (appCpusMax !== undefined && spec.resources.nanoCpus > appCpusMax * 1_000_000_000) {
      throw new RunnerError(
        400,
        `resources.nanoCpus exceeds the runner maximum of ${appCpusMax} CPUs`,
        "resource_limit",
      );
    }
    if (appPidsMax !== undefined && spec.resources.pidsLimit > appPidsMax) {
      throw new RunnerError(
        400,
        `resources.pidsLimit exceeds the runner maximum of ${appPidsMax}`,
        "resource_limit",
      );
    }
  }

  async #isBuiltAppImage(appId: string, image: string): Promise<boolean> {
    if (this.#config.allowedImages.has(image) || image === this.#config.defaultImage) {
      return true;
    }
    const record = this.#images.get(appId);
    if (record.status === "ready" && record.imageRef === image) {
      return true;
    }
    const inspectImage = this.#docker.inspectImage?.bind(this.#docker);
    if (inspectImage === undefined) {
      return false;
    }
    const inspected = await inspectImage(image).catch(() => undefined);
    const labels = inspected?.Config?.Labels;
    if (image.startsWith("hanse-artifact-")) {
      return typeof labels?.["hanse.artifact.key"] === "string";
    }
    return labels?.["hanse.app.id"] === appId && typeof labels["hanse.image.version"] === "string";
  }

  async #targetImageId(reference: string): Promise<string | null> {
    const inspectImage = this.#docker.inspectImage?.bind(this.#docker);
    if (inspectImage === undefined) return null;
    try {
      const inspected = await inspectImage(reference);
      return typeof inspected?.Id === "string" && inspected.Id.length > 0 ? inspected.Id : null;
    } catch {
      return null;
    }
  }

  async #inspectImageRequest(url: URL): Promise<{
    found: boolean;
    imageId: string | null;
    repoDigests: string[];
    resolvedDigest: string | null;
  }> {
    const rawRef = url.searchParams.get("ref");
    const reference = rawRef === null ? undefined : normalizeImageReference(rawRef);
    if (reference === undefined) {
      throw new RunnerError(400, "ref must be a valid image reference", "invalid_reference");
    }
    const rawAppId = url.searchParams.get("appId");
    let appId: string | undefined;
    if (rawAppId !== null) {
      if (!isValidAppId(rawAppId)) {
        throw new RunnerError(400, "appId must be a safe app id", "invalid_app_id");
      }
      appId = rawAppId;
    }
    const artifactReference = reference.startsWith("hanse-artifact-");
    const preallowed =
      this.#config.allowedImages.has(reference) ||
      reference === this.#config.defaultImage ||
      reference === this.#config.baseImage;
    if (
      !preallowed &&
      !(appId !== undefined && (reference.startsWith("hanse-app-") || artifactReference))
    ) {
      throw new RunnerError(
        403,
        "image reference is not allowed by the runner",
        "image_disallowed",
      );
    }
    const inspectImage = this.#docker.inspectImage?.bind(this.#docker);
    if (inspectImage === undefined) {
      throw new RunnerError(501, "image inspection is not supported", "inspect_unavailable");
    }
    let inspected: DockerImageInspect | undefined;
    try {
      inspected = await inspectImage(reference);
    } catch {
      throw new RunnerError(502, "image inspection failed", "docker_error");
    }
    if (
      !preallowed &&
      inspected !== undefined &&
      (artifactReference
        ? typeof inspected.Config?.Labels?.["hanse.artifact.key"] !== "string"
        : inspected.Config?.Labels?.["hanse.app.id"] !== appId)
    ) {
      throw new RunnerError(
        403,
        "image reference is not allowed for this application",
        "image_disallowed",
      );
    }
    if (inspected === undefined) {
      return { found: false, imageId: null, repoDigests: [], resolvedDigest: null };
    }
    const imageId =
      typeof inspected.Id === "string" && inspected.Id.length > 0 ? inspected.Id : null;
    let repoDigests = boundedRepoDigests(inspected.RepoDigests);
    let resolvedDigest = resolveImageDigest(reference, repoDigests);
    while (
      repoDigests.length > 0 &&
      Buffer.byteLength(JSON.stringify({ found: true, imageId, repoDigests, resolvedDigest })) >
        MAX_INSPECT_BODY_BYTES
    ) {
      repoDigests = repoDigests.slice(0, -1);
      resolvedDigest = resolveImageDigest(reference, repoDigests);
    }
    return { found: true, imageId, repoDigests, resolvedDigest };
  }

  async #extraAllowedImages(raw: unknown): Promise<ReadonlySet<string> | undefined> {
    if (!isRecord(raw)) {
      return undefined;
    }
    const { appId, image } = raw;
    if (typeof appId !== "string" || typeof image !== "string") {
      return undefined;
    }
    if (this.#config.allowedImages.has(image) || image === this.#config.defaultImage) {
      return undefined;
    }
    return (await this.#isBuiltAppImage(appId, image)) ? new Set([image]) : undefined;
  }

  async ensure(raw: unknown, expectedAppId?: string): Promise<RuntimeAppStatus> {
    const spec = validateRunnerSpec(raw, this.#config, await this.#extraAllowedImages(raw));
    this.#enforceResourceLimits(spec);
    if (expectedAppId !== undefined && spec.appId !== expectedAppId) {
      throw new RunnerError(400, "appId in the path does not match the spec");
    }
    if (spec.attachmentsReadOnly === true) {
      requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_ATTACHMENTS_DIR);
    }
    const managed = await this.#managedContainers(spec.appId);
    if (managed.length > 1) {
      throw new RunnerError(
        409,
        "multiple managed containers exist for this application",
        "ambiguous_container",
      );
    }
    let found = managed[0];
    if (found !== undefined) {
      const foundName = summaryContainerName(found);
      if (foundName !== spec.containerName) {
        if (!isStoppedLegacyState(found.State)) {
          throw new RunnerError(
            409,
            "application container uses the pre-v2 name; stop it before starting",
            "migration_required",
          );
        }
        const legacy = await this.#docker.inspectContainer(found.Id);
        if (legacy !== undefined) {
          if (!this.#isManagedForApp(legacy, spec.appId)) {
            throw new RunnerError(
              409,
              "managed container labels changed before migration",
              "label_mismatch",
            );
          }
          await this.#docker.removeContainer(legacy.Id, true);
        }
        found = undefined;
      }
    }

    const pinnedImageId = await this.#resolvePinnedImageId(spec);
    await this.#docker.ensureNetwork({
      name: spec.networkName,
      labels: {
        "hanse.managed": "true",
        "hanse.app.id": spec.appId,
        [NAME_VERSION_LABEL]: String(versions.NAME_VERSION),
      },
    });

    const existing =
      found === undefined ? undefined : await this.#docker.inspectContainer(found.Id);
    if (found !== undefined && existing === undefined) {
      throw new RunnerError(409, "managed container disappeared before adoption", "label_mismatch");
    }
    if (existing !== undefined && !this.#isManagedForApp(existing, spec.appId)) {
      throw new RunnerError(
        409,
        "managed container labels changed before adoption",
        "label_mismatch",
      );
    }
    if (existing !== undefined && existing.Config?.Labels?.["hanse.spec.hash"] === spec.specHash) {
      const running = existing.State?.Running === true;
      if (!running) {
        const targetImageId = pinnedImageId ?? (await this.#targetImageId(spec.image));
        if (targetImageId === null) {
          throw new RunnerError(
            503,
            `target image is unavailable: ${spec.image}`,
            "image_unavailable",
          );
        }
        if (existing.Image === targetImageId) {
          await this.#docker.startContainer(existing.Id);
          await this.#connectCoordinator(spec.networkName);
          const inspected = await this.#docker.inspectContainer(existing.Id);
          if (inspected === undefined) {
            throw new RunnerError(502, "container disappeared after start");
          }
          return statusFromInspect(spec.appId, spec.containerName, inspected);
        }
        await this.#docker.stopContainer(existing.Id);
        await this.#docker.removeContainer(existing.Id, true);
      } else {
        if (pinnedImageId !== null && existing.Image !== pinnedImageId) {
          throw new RunnerError(409, "running container image changed", "image_changed");
        }
        await this.#connectCoordinator(spec.networkName);
        return statusFromInspect(spec.appId, spec.containerName, existing);
      }
    } else if (existing !== undefined) {
      await this.#docker.stopContainer(existing.Id);
      await this.#docker.removeContainer(existing.Id, true);
    }

    let createLease: ImageMutationLease;
    try {
      createLease = this.#gate.tryShared("create");
    } catch (error) {
      if (error instanceof ImageMutationConflictError) {
        throw new RunnerError(409, error.message, "image_mutation_in_progress");
      }
      throw error;
    }
    let id: string;
    try {
      id = await this.#createOrAdoptContainer(spec, pinnedImageId ?? spec.image);
    } finally {
      createLease.release();
    }
    if (pinnedImageId !== null) {
      const created = await this.#docker.inspectContainer(id);
      if (created === undefined || created.Image !== pinnedImageId) {
        await this.#docker.removeContainer(id, true).catch(() => undefined);
        throw new RunnerError(409, "created container image changed", "image_changed");
      }
    }
    try {
      await this.#docker.startContainer(id);
      await this.#connectCoordinator(spec.networkName);
    } catch (error) {
      await this.#docker.removeContainer(id, true).catch(() => undefined);
      throw error;
    }
    const inspected = await this.#docker.inspectContainer(id);
    if (inspected === undefined) {
      throw new RunnerError(502, "container disappeared after create");
    }
    return statusFromInspect(spec.appId, spec.containerName, inspected);
  }

  async #resolvePinnedImageId(spec: RunnerSpec): Promise<string | null> {
    if (spec.expectedImageId === undefined) {
      return null;
    }
    const resolved = await this.#targetImageId(spec.image);
    if (resolved === null || resolved !== spec.expectedImageId) {
      throw new RunnerError(409, "target image changed", "image_changed");
    }
    return spec.expectedImageId;
  }

  /**
   * Create the app container, recovering the one a timed-out create may already have made.
   *
   * Docker can finish creating a container after the client request times out. If the result is
   * ours (same app and spec hash) it is adopted, so a slow create cannot leave the app in
   * `created` forever with no start attempted. A container belonging to another spec is left alone.
   */
  async #createOrAdoptContainer(spec: RunnerSpec, image: string): Promise<string> {
    const conflict = await this.#docker.inspectContainer(spec.containerName);
    if (conflict !== undefined && !this.#isManagedForApp(conflict, spec.appId)) {
      throw new RunnerError(
        409,
        "container name is already in use by a container not managed for this application",
        "name_conflict",
      );
    }
    try {
      return await this.#docker.createContainer(
        {
          name: spec.containerName,
          image,
          hostname: spec.containerName,
          user: "1000:1000",
          entrypoint: [RUNNER_ENTRYPOINT],
          cmd: [],
          // The fixed entrypoint overrides the image's dumb-init, so Docker's init must reap
          // orphaned children instead.
          init: true,
          workingDir: spec.containerAppDir,
          env: containerEnvironment(spec),
          labels: {
            ...spec.labels,
            "hanse.managed": "true",
            "hanse.app.id": spec.appId,
            [NAME_VERSION_LABEL]: String(versions.NAME_VERSION),
            "hanse.image": spec.image,
            "hanse.spec.hash": spec.specHash,
            "hanse.network.name": spec.networkName,
            "hanse.agents.root": spec.hostAgentsRoot,
          },
          binds: [
            `${spec.hostAppDir}:${spec.containerAppDir}:${spec.appDirReadOnly === true ? "ro" : "rw"}`,
            `${spec.hostAgentsRoot}:${spec.containerAgentsRoot}:rw`,
            ...(spec.attachmentsReadOnly === true
              ? [
                  `${requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_ATTACHMENTS_DIR)}:${ATTACHMENTS_CONTAINER_DIR}:ro`,
                ]
              : []),
            ...mountsGitBind(spec),
          ],
          tmpfs: {
            "/tmp": "rw,exec,nosuid,size=1g",
            "/run": "rw,nosuid,size=16m",
          },
          memoryBytes: spec.resources.memoryBytes,
          nanoCpus: spec.resources.nanoCpus,
          pidsLimit: spec.resources.pidsLimit,
          networkName: spec.networkName,
          networkAliases: [spec.containerName],
        },
        CONTAINER_CREATE_TIMEOUT_MS,
      );
    } catch (error) {
      const adopted = await this.#adoptCreatedContainer(spec);
      if (adopted === undefined) {
        throw error;
      }
      return adopted;
    }
  }

  async #adoptCreatedContainer(spec: RunnerSpec): Promise<string | undefined> {
    let existing: DockerContainerInspect | undefined;
    try {
      existing = await this.#docker.inspectContainer(spec.containerName);
    } catch {
      return undefined;
    }
    if (existing === undefined) return undefined;
    const labels = existing.Config?.Labels;
    if (labels?.["hanse.managed"] !== "true" || labels["hanse.app.id"] !== spec.appId) {
      throw new RunnerError(
        409,
        "container name is already in use by a container not managed for this application",
        "name_conflict",
      );
    }
    if (labels["hanse.spec.hash"] !== spec.specHash) {
      return undefined;
    }
    if (spec.expectedImageId !== undefined && existing.Image !== spec.expectedImageId) {
      await this.#docker.removeContainer(existing.Id, true).catch(() => undefined);
      throw new RunnerError(409, "created container image changed", "image_changed");
    }
    return existing.Id;
  }

  async delete(appId: string): Promise<RuntimeAppStatus> {
    const containers = await this.#managedContainers(appId);
    const networks = new Set<string>([appNetworkName(appId), legacyAppNetworkName(appId)]);
    let specHash: string | null = null;
    for (const summary of containers) {
      const inspect = await this.#docker.inspectContainer(summary.Id);
      if (inspect === undefined) continue;
      if (!this.#isManagedForApp(inspect, appId)) continue;
      specHash = inspect.Config?.Labels?.["hanse.spec.hash"] ?? specHash;
      const network = inspect.Config?.Labels?.["hanse.network.name"];
      if (network !== undefined && network.length > 0) networks.add(network);
      await this.#docker.stopContainer(summary.Id);
      await this.#docker.removeContainer(summary.Id, true);
    }
    for (const network of networks) {
      await this.#removeManagedAppNetwork(network, appId);
    }
    return { ...stoppedStatus(appId), specHash };
  }

  async #inspectNetwork(name: string) {
    const inspectNetwork = this.#docker.inspectNetwork?.bind(this.#docker);
    if (inspectNetwork === undefined) return undefined;
    try {
      return await inspectNetwork(name);
    } catch (error) {
      if (error instanceof DockerError && error.status === 404) return undefined;
      throw error;
    }
  }

  async #removeManagedAppNetwork(network: string, appId: string): Promise<void> {
    const inspected = await this.#inspectNetwork(network);
    const labels = inspected?.Labels;
    if (labels?.["hanse.managed"] !== "true" || labels["hanse.app.id"] !== appId) return;
    await this.#docker
      .disconnectNetwork(network, this.#config.coordinatorContainer)
      .catch(() => undefined);
    const remaining = await this.#inspectNetwork(network);
    const attached = Object.keys(remaining?.Containers ?? {}).length;
    if (attached > 0) {
      console.warn(`[runner] leaving app network ${network}: ${attached} container(s) attached`);
      return;
    }
    try {
      await this.#docker.removeNetwork(network);
    } catch (error) {
      if (error instanceof DockerError && (error.status === 404 || error.status === 409)) return;
      throw error;
    }
  }

  async #managedContainers(appId: string): Promise<DockerContainerSummary[]> {
    const containers = await this.#docker.listContainers("hanse.managed=true");
    return containers.filter(
      (container) =>
        container.Labels?.["hanse.managed"] === "true" &&
        container.Labels?.["hanse.app.id"] === appId,
    );
  }

  #isManagedForApp(inspect: DockerContainerInspect, appId: string): boolean {
    const labels = inspect.Config?.Labels;
    return labels?.["hanse.managed"] === "true" && labels?.["hanse.app.id"] === appId;
  }

  async #findManagedContainer(appId: string): Promise<DockerContainerSummary | undefined> {
    const containers = await this.#managedContainers(appId);
    if (containers.length > 1) {
      throw new RunnerError(
        409,
        "multiple managed containers exist for this application",
        "ambiguous_container",
      );
    }
    return containers[0];
  }

  async status(appId: string): Promise<RuntimeAppStatus | undefined> {
    if (!isValidAppId(appId)) {
      throw new RunnerError(400, "invalid app id");
    }
    const summary = await this.#findManagedContainer(appId);
    if (summary === undefined) return undefined;
    const inspect = await this.#docker.inspectContainer(summary.Id);
    if (inspect === undefined) return undefined;
    if (!this.#isManagedForApp(inspect, appId)) {
      throw new RunnerError(409, "managed container labels changed", "label_mismatch");
    }
    const containerName =
      inspectContainerName(inspect) ?? summaryContainerName(summary) ?? appContainerName(appId);
    if (inspect.State?.Running === true) {
      const network = inspect.Config?.Labels?.["hanse.network.name"];
      if (network !== undefined) {
        await this.#connectCoordinator(network).catch(() => undefined);
      }
    }
    return statusFromInspect(appId, containerName, inspect);
  }

  #ideWork: Promise<void> = Promise.resolve();

  async #withIdeLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.#ideWork;
    let release!: () => void;
    this.#ideWork = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  async #findIdeContainer(): Promise<DockerContainerSummary | undefined> {
    const containers = await this.#docker.listContainers("hanse.ide=true");
    const matches = containers
      .filter(
        (container) =>
          container.Labels?.["hanse.ide"] === "true" &&
          container.Labels?.["hanse.app.id"] === undefined,
      )
      .sort((left, right) => (right.Created ?? 0) - (left.Created ?? 0));
    return matches[0];
  }

  async ideStatus(): Promise<RuntimeIdeStatus> {
    const container = await this.#findIdeContainer();
    if (container === undefined) return { state: "missing" };
    return { state: container.State === "running" ? "running" : "stopped" };
  }

  async ideStart(): Promise<RuntimeIdeStatus> {
    return this.#withIdeLock(async () => {
      const container = await this.#findIdeContainer();
      if (container === undefined) {
        throw new RunnerError(409, "IDE container is missing", "ide_missing");
      }
      if (container.State === "running") return { state: "running" };
      await this.#docker.startContainer(container.Id);
      return { state: "running" };
    });
  }

  async ideStop(): Promise<RuntimeIdeStatus> {
    return this.#withIdeLock(async () => {
      const container = await this.#findIdeContainer();
      if (container === undefined) return { state: "missing" };
      if (container.State === "running") {
        await this.#docker.stopContainer(container.Id, 10);
      }
      return { state: "stopped" };
    });
  }

  async #runningManagedContainers(): Promise<Array<[string, DockerContainerSummary]>> {
    const containers = await this.#docker.listContainers("hanse.managed=true");
    const newestByApp = new Map<string, DockerContainerSummary>();
    for (const container of containers) {
      if (container.State !== "running") continue;
      const labels = container.Labels;
      if (labels?.["hanse.managed"] !== "true") continue;
      const appId = labels["hanse.app.id"];
      if (appId === undefined || appId.length === 0) continue;
      const existing = newestByApp.get(appId);
      if (existing === undefined || (container.Created ?? 0) > (existing.Created ?? 0)) {
        newestByApp.set(appId, container);
      }
    }
    return [...newestByApp.entries()].sort(([left], [right]) => left.localeCompare(right));
  }

  async appStats(): Promise<RuntimeAppStats> {
    const collect = this.#docker.containerStats?.bind(this.#docker);
    if (collect === undefined) return { apps: [] };
    const entries = await this.#runningManagedContainers();
    const deadline = Date.now() + APP_STATS_BATCH_DEADLINE_MS;
    const apps: RuntimeAppMemoryStat[] = [];
    let omitted = 0;
    for (let start = 0; start < entries.length; start += APP_STATS_CONCURRENCY) {
      if (deadline - Date.now() <= 0) {
        omitted += entries.length - start;
        break;
      }
      const batch = entries
        .slice(start, start + APP_STATS_CONCURRENCY)
        .map(([appId, container]) => {
          const timeout = Math.min(APP_STATS_CALL_TIMEOUT_MS, deadline - Date.now());
          if (timeout <= 0) return Promise.reject(new Error("batch deadline exceeded"));
          return withTimeout(collect(container.Id), timeout).then((stat) => ({ appId, ...stat }));
        });
      const settled = await Promise.allSettled(batch);
      for (const result of settled) {
        if (result.status === "fulfilled") apps.push(result.value);
        else omitted += 1;
      }
    }
    if (omitted > 0) {
      console.warn(`[runner] app-stats omitted ${omitted} container(s)`);
    }
    apps.sort((left, right) => left.appId.localeCompare(right.appId));
    return { apps };
  }

  async appProcesses(): Promise<RuntimeAppProcesses> {
    const collect = this.#docker.containerTop?.bind(this.#docker);
    if (collect === undefined) return { apps: [] };
    const entries = await this.#runningManagedContainers();
    const deadline = Date.now() + APP_STATS_BATCH_DEADLINE_MS;
    const apps: RuntimeAppProcesses["apps"] = [];
    let omitted = 0;
    for (let start = 0; start < entries.length; start += APP_STATS_CONCURRENCY) {
      if (deadline - Date.now() <= 0) {
        omitted += entries.length - start;
        break;
      }
      const batch = entries
        .slice(start, start + APP_STATS_CONCURRENCY)
        .map(([appId, container]) => {
          const timeout = Math.min(APP_STATS_CALL_TIMEOUT_MS, deadline - Date.now());
          if (timeout <= 0) return Promise.reject(new Error("batch deadline exceeded"));
          return withTimeout(collect(container.Id), timeout).then((top) => ({
            appId,
            processes: aggregateProcessGroups(top.processes),
          }));
        });
      const settled = await Promise.allSettled(batch);
      for (const result of settled) {
        if (result.status === "fulfilled") apps.push(result.value);
        else omitted += 1;
      }
    }
    if (omitted > 0) {
      console.warn(`[runner] app-processes omitted ${omitted} container(s)`);
    }
    apps.sort((left, right) => left.appId.localeCompare(right.appId));
    return { apps };
  }

  async serviceStats(): Promise<RuntimeServiceStats> {
    const collect = this.#docker.containerStats?.bind(this.#docker);
    if (collect === undefined) return { services: [] };
    const containers = await this.#docker.listContainers();
    const selected = new Map<string, DockerContainerSummary>();
    const consider = (
      service: RuntimeServiceMemoryStat["service"],
      matches: (container: DockerContainerSummary) => boolean,
    ): void => {
      const candidates = containers.filter(
        (container) => container.State === "running" && matches(container),
      );
      candidates.sort((left, right) => (right.Created ?? 0) - (left.Created ?? 0));
      const chosen = candidates[0];
      if (chosen !== undefined) selected.set(service, chosen);
    };
    consider("coordinator", (container) =>
      containerNameMatches(container, this.#config.coordinatorContainer),
    );
    consider("runner", (container) =>
      containerNameMatches(container, this.#config.runnerContainer ?? "hanse-runner"),
    );
    consider("ide", (container) => container.Labels?.["hanse.ide"] === "true");
    const deadline = Date.now() + APP_STATS_BATCH_DEADLINE_MS;
    const services: RuntimeServiceMemoryStat[] = [];
    let omitted = 0;
    for (const service of ["coordinator", "runner", "ide"] as const) {
      const container = selected.get(service);
      if (container === undefined) continue;
      if (deadline - Date.now() <= 0) {
        omitted += 1;
        continue;
      }
      try {
        const timeout = Math.min(APP_STATS_CALL_TIMEOUT_MS, deadline - Date.now());
        if (timeout <= 0) throw new Error("batch deadline exceeded");
        const stat = await withTimeout(collect(container.Id), timeout);
        services.push({ service, ...stat });
      } catch {
        omitted += 1;
      }
    }
    if (omitted > 0) {
      console.warn(`[runner] service-stats omitted ${omitted} container(s)`);
    }
    return { services };
  }

  async logs(appId: string): Promise<RuntimeLogs | undefined> {
    if (!isValidAppId(appId)) {
      throw new RunnerError(400, "invalid app id");
    }
    const summary = await this.#findManagedContainer(appId);
    if (summary === undefined) return undefined;
    const inspect = await this.#docker.inspectContainer(summary.Id);
    if (inspect === undefined || !this.#isManagedForApp(inspect, appId)) return undefined;
    const logs = await this.#docker.logs(inspect.Id, DEFAULT_LOG_TAIL);
    return { appId, logs: logs.logs, truncated: logs.truncated };
  }

  async reconcile(appIds: unknown): Promise<ReconcileResponse> {
    if (!Array.isArray(appIds) || appIds.some((appId) => !isValidAppId(appId))) {
      throw new RunnerError(400, 'body must be {"appIds": [safe app ids]}');
    }
    if (appIds.length > MAX_RECONCILE_APPS) {
      throw new RunnerError(400, "too many app ids");
    }
    const desired = new Set(appIds);
    const containers = await this.#docker.listContainers("hanse.managed=true");
    const stopped: string[] = [];
    for (const container of containers) {
      const appId = appIdFromContainer(container);
      if (appId === undefined || desired.has(appId)) continue;
      await this.delete(appId);
      stopped.push(appId);
    }
    const apps: RuntimeAppStatus[] = [];
    for (const appId of appIds) {
      const status = await this.status(appId);
      if (status !== undefined) apps.push(status);
    }
    return { stopped, apps };
  }

  async stopAll(): Promise<ReconcileResponse> {
    return this.reconcile([]);
  }

  /** Remove stopped pre-v2 containers only; a running app container is never touched. */
  async sweepOrphanBaseTags(): Promise<void> {
    await this.#images.sweepOrphanBaseTags();
  }

  async sweepStoppedLegacyContainers(): Promise<string[]> {
    const containers = await this.#docker.listContainers("hanse.managed=true");
    const removed: string[] = [];
    for (const summary of containers) {
      const appId = appIdFromContainer(summary);
      if (appId === undefined) continue;
      if (summaryContainerName(summary) === appContainerName(appId)) continue;
      if (!isStoppedLegacyState(summary.State)) continue;
      const inspect = await this.#docker.inspectContainer(summary.Id);
      if (inspect === undefined || !this.#isManagedForApp(inspect, appId)) continue;
      const name = inspectContainerName(inspect) ?? summaryContainerName(summary);
      if (name === appContainerName(appId)) continue;
      await this.#docker.removeContainer(summary.Id, true);
      removed.push(appId);
    }
    return removed;
  }

  /**
   * Remove orphaned one-shot git/validation containers. A stopped one-shot is always removed; a
   * live one is removed only when Docker reports its creation time and it exceeds the one-shot
   * operation timeout, so an in-flight git/validation job is never killed. Managed app containers
   * and containers without the one-shot labels are never touched. Best-effort: removal errors leave
   * the container for a later sweep.
   */
  async sweepOneShotContainers(now = Date.now()): Promise<string[]> {
    const containers = await this.#docker.listContainers();
    const removed: string[] = [];
    for (const summary of containers) {
      const labels = summary.Labels;
      if (labels?.["hanse.managed"] === "true") continue;
      if (labels?.[GIT_LABEL] !== "true" && labels?.[VALIDATION_LABEL] !== "true") continue;
      if (isLiveOneShotState(summary.State)) {
        if (summary.Created === undefined || !Number.isFinite(summary.Created)) continue;
        if (now - summary.Created * 1000 < ONE_SHOT_MAX_AGE_MS) continue;
      }
      try {
        await this.#docker.removeContainer(summary.Id, true);
        removed.push(summary.Id);
      } catch {
        // Best-effort; a stale container is retried by the next sweep.
      }
    }
    return removed;
  }

  async #gitTarget(appId: string): Promise<{
    inspect: DockerContainerInspect;
    image: string;
    mounts: GitContainerMounts;
    managed: ManagedGitDirectory;
  }> {
    if (!isValidAppId(appId)) {
      throw new RunnerError(400, "invalid app id");
    }
    const summary = await this.#findManagedContainer(appId);
    if (summary === undefined) {
      throw new RunnerError(404, "unknown app");
    }
    const inspect = await this.#docker.inspectContainer(summary.Id);
    if (inspect === undefined || !this.#isManagedForApp(inspect, appId)) {
      throw new RunnerError(404, "unknown app");
    }
    if (inspect.State?.Running !== true) {
      throw new RunnerError(409, "app is not running", "not_running");
    }
    const image = inspect.Config?.Image;
    if (image === undefined || !(await this.#isBuiltAppImage(appId, image))) {
      throw new RunnerError(400, "app image is not allowed by the runner");
    }
    const mounts = gitContainerMounts(inspect, this.#config);
    if (mounts === undefined) {
      throw new RunnerError(409, "app container has no workspace mount");
    }
    const managed = managedGitDirectory(inspect, this.#config);
    return { inspect, image, mounts, managed };
  }

  async git(appId: string, raw: unknown): Promise<GitOpPayload> {
    const request = validateGitRequest(raw);
    const { inspect, image, mounts, managed } = await this.#gitTarget(appId);

    const appNetwork = inspect.Config?.Labels?.["hanse.network.name"] ?? appNetworkName(appId);
    const network = !GIT_NETWORK_OPERATIONS.has(request.operation) ? "none" : appNetwork;
    const timeout = GIT_TIMEOUTS[request.operation];
    const containerName = `hanse-git-${appId.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 40)}-${randomUUID().slice(0, 8)}`;
    const credentialsMaterialized =
      existsSync(path.join(managed.credentialDirHost, "id")) ||
      existsSync(path.join(managed.credentialDirHost, "token"));

    let id: string | undefined;
    try {
      id = await this.#docker.createContainer({
        name: containerName,
        image,
        hostname: containerName,
        user: "1000:1000",
        entrypoint: ["/usr/local/bin/hanse"],
        cmd: ["git-op"],
        workingDir: mounts.containerAppDir,
        env: gitContainerEnv(request, mounts.containerAppDir),
        labels: { "hanse.git": "true", "hanse.app.id": appId },
        binds: [
          `${mounts.hostAppDir}:${mounts.containerAppDir}:rw`,
          `${managed.credentialDirHost}:${GIT_CONTAINER_APP_CREDENTIAL_DIR}:ro`,
        ],
        tmpfs: {
          "/tmp": "rw,nosuid,size=512m",
          "/run": "rw,nosuid,size=16m",
        },
        memoryBytes: GIT_CONTAINER_MEMORY_BYTES,
        nanoCpus: GIT_CONTAINER_NANO_CPUS,
        pidsLimit: GIT_CONTAINER_PIDS_LIMIT,
        networkName: network,
        networkAliases: [],
        networkMode: network,
        restartPolicy: "no",
      });
      await this.#docker.startContainer(id);
      const wait = await this.#docker.waitContainer(id, timeout + 15_000);
      const logs = await this.#docker.logs(id, GIT_LOG_TAIL);
      const envelope = parseGitEnvelope(
        logs.logs,
        wait.StatusCode ?? 0,
        credentialsMaterialized,
        this.#config,
      );
      return mapGitPayloadRoots(envelope, this.#config) as GitOpPayload;
    } catch (error) {
      if (error instanceof DockerError && error.status === 413) {
        throw new RunnerGitError(
          "output_too_large",
          gitStatusFor("output_too_large"),
          "sandboxed git output exceeded the 8 MiB transport limit",
        );
      }
      if (error instanceof DockerError && /timed out/i.test(error.message)) {
        throw new RunnerGitError("timeout", gitStatusFor("timeout"), "git operation timed out");
      }
      throw error;
    } finally {
      if (id !== undefined) {
        await this.#docker.removeContainer(id, true).catch(() => undefined);
      }
    }
  }

  async test(appId: string, raw: unknown): Promise<{ test: GitTestResult }> {
    let request: GitTestRequest;
    try {
      request = await validateGitTestRequest(raw);
    } catch (error) {
      if (error instanceof GitError) {
        throw new RunnerGitError(error.code, gitStatusFor(error.code), error.message);
      }
      throw error;
    }
    const { inspect, image, mounts } = await this.#gitTarget(appId);

    mkdirSync(this.#config.hostRunnerTmp, { recursive: true, mode: 0o700 });
    const tempRoot = path.join(this.#config.hostRunnerTmp, `git-test-${randomUUID()}`);
    mkdirSync(tempRoot, { mode: 0o700 });
    const credentialDir = path.join(tempRoot, "git");
    mkdirSync(credentialDir, { mode: 0o700 });
    try {
      writeGitCredentialFiles(credentialDir, {
        identity: {},
        auth: request.kind === "ssh" ? { ssh: request.ssh } : { https: request.https },
        visibleDir: GIT_CONTAINER_APP_CREDENTIAL_DIR,
        ownership:
          typeof process.getuid === "function" && process.getuid() === 0
            ? { uid: 1000, gid: 1000 }
            : null,
      });
    } catch (error) {
      rmSync(tempRoot, { recursive: true, force: true });
      throw error;
    }

    const containerName = `hanse-git-test-${appId.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 40)}-${randomUUID().slice(0, 8)}`;
    const network = inspect.Config?.Labels?.["hanse.network.name"] ?? appNetworkName(appId);

    let id: string | undefined;
    try {
      id = await this.#docker.createContainer({
        name: containerName,
        image,
        hostname: containerName,
        user: "1000:1000",
        entrypoint: ["/usr/local/bin/hanse"],
        cmd: ["git-op"],
        workingDir: mounts.containerAppDir,
        env: gitTestContainerEnv(request, mounts.containerAppDir),
        labels: { "hanse.git": "true", "hanse.app.id": appId, "hanse.git.test": "true" },
        binds: [
          `${mounts.hostAppDir}:${mounts.containerAppDir}:ro`,
          `${credentialDir}:${GIT_CONTAINER_APP_CREDENTIAL_DIR}:ro`,
        ],
        tmpfs: {
          "/tmp": "rw,nosuid,size=512m",
          "/run": "rw,nosuid,size=16m",
        },
        memoryBytes: GIT_CONTAINER_MEMORY_BYTES,
        nanoCpus: GIT_CONTAINER_NANO_CPUS,
        pidsLimit: GIT_CONTAINER_PIDS_LIMIT,
        networkName: network,
        networkAliases: [],
        networkMode: network,
        restartPolicy: "no",
      });
      await this.#docker.startContainer(id);
      const wait = await this.#docker.waitContainer(id, GIT_TEST_TIMEOUT_MS);
      const logs = await this.#docker.logs(id, GIT_LOG_TAIL);
      const envelope = parseGitEnvelope(logs.logs, wait.StatusCode ?? 0, true, this.#config);
      const test = envelope.test;
      if (!isRecord(test)) {
        throw new RunnerGitError(
          "git_failed",
          gitStatusFor("git_failed"),
          "sandboxed git test returned no result",
        );
      }
      return { test: test as unknown as GitTestResult };
    } catch (error) {
      if (error instanceof DockerError && error.status === 413) {
        throw new RunnerGitError(
          "output_too_large",
          gitStatusFor("output_too_large"),
          "sandboxed git output exceeded the 8 MiB transport limit",
        );
      }
      if (error instanceof DockerError && /timed out/i.test(error.message)) {
        throw new RunnerGitError("timeout", gitStatusFor("timeout"), "git test timed out");
      }
      throw error;
    } finally {
      if (id !== undefined) {
        await this.#docker.removeContainer(id, true).catch(() => undefined);
      }
      try {
        rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        process.stderr.write(`hanse runner: failed to remove git test dir ${tempRoot}\n`);
      }
    }
  }

  createServer(): Server {
    const server = createServer((request, response) => {
      void this.#handle(request, response).catch((error: unknown) => {
        const status = statusFor(error);
        if (status >= 500 && !(error instanceof DockerError)) {
          process.stderr.write(
            `hanse runner: ${request.method ?? "?"} ${request.url ?? "?"} failed: ${
              error instanceof Error ? error.message : String(error)
            }\n`,
          );
        }
        if (!response.headersSent) {
          writeJson(response, status, errorBody(error));
        } else {
          response.destroy();
        }
      });
    });
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.#handleUpgrade(request, socket, head).catch((error: unknown) => {
        writeSocketResponse(socket, statusFor(error), errorBody(error));
      });
    });
    return server;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const method = request.method ?? "GET";

    if (url.pathname === "/healthz") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, { status: "ok" });
      return;
    }

    const provided = bearerToken(request);
    if (provided === undefined || !tokenMatches(provided, this.#config.token)) {
      writeJson(response, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }

    if (url.pathname === "/readyz") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      try {
        if (this.#docker.ping !== undefined) {
          await this.#docker.ping();
        } else {
          await this.#docker.version();
        }
      } catch (error) {
        throw new RunnerError(
          503,
          `docker unavailable: ${error instanceof Error ? error.message : String(error)}`,
          "docker_unavailable",
        );
      }
      writeJson(response, 200, { status: "ok" });
      return;
    }

    if (url.pathname === "/v1/meta") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, {
        apiVersion: versions.RUNNER_API_VERSION,
        minApiVersion: versions.MIN_RUNNER_API_VERSION,
        nameVersion: versions.NAME_VERSION,
        recordVersion: versions.RECORD_VERSION,
        runnerVersion: VERSION,
      });
      return;
    }

    if (url.pathname === "/v1/app-stats") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.appStats());
      return;
    }

    if (url.pathname === "/v1/app-processes") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.appProcesses());
      return;
    }

    if (url.pathname === "/v1/service-stats") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.serviceStats());
      return;
    }

    if (url.pathname === "/v1/ide/status") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.ideStatus());
      return;
    }

    if (url.pathname === "/v1/ide/start") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.ideStart());
      return;
    }

    if (url.pathname === "/v1/ide/stop") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.ideStop());
      return;
    }

    if (url.pathname === "/v1/host-stats") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      const stats = readHostMeminfo(this.#config.hostMeminfoPath ?? "/proc/meminfo");
      if (stats === undefined) {
        throw new RunnerError(
          503,
          "host memory statistics are unavailable",
          "host_stats_unavailable",
        );
      }
      writeJson(response, 200, stats);
      return;
    }

    if (url.pathname === "/v1/images/usage") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.#imageGc.usage());
      return;
    }

    if (url.pathname === "/v1/images/gc") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.#imageGc.gc(await readOptionalJson(request)));
      return;
    }

    if (url.pathname === "/v1/images/build") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 202, await this.#images.start(await readJson(request)));
      return;
    }

    if (url.pathname === "/v1/images/packages/resolve") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.#images.resolvePackages(await readJson(request)));
      return;
    }

    if (url.pathname === "/v1/images/packages/build") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      const limit = validatePackagesBodyLimit(url.pathname);
      writeJson(response, 202, await this.#images.startPackages(await readJson(request, limit)));
      return;
    }

    if (url.pathname === "/v1/images/pull") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      const raw = await readJson(request);
      const controller = new AbortController();
      let disconnected = false;
      const onResponseClose = (): void => {
        if (response.writableFinished) return;
        disconnected = true;
        controller.abort();
      };
      const onSocketClose = (): void => {
        disconnected = true;
        controller.abort();
      };
      response.on("close", onResponseClose);
      request.socket.on("close", onSocketClose);
      const deadline = setTimeout(() => controller.abort(), IMAGE_PULL_DEADLINE_MS);
      deadline.unref();
      try {
        const result = await this.#imagePull.pull(raw, { signal: controller.signal });
        writeJson(response, 200, result);
      } catch (error) {
        if (disconnected && !response.writableFinished) {
          response.destroy();
          return;
        }
        if (error instanceof ImagePullError) {
          writeJson(response, error.status, { error: error.message, code: error.code });
          return;
        }
        throw error;
      } finally {
        clearTimeout(deadline);
        response.off("close", onResponseClose);
        request.socket.off("close", onSocketClose);
      }
      return;
    }

    const buildCancelMatch = /^\/v1\/images\/builds\/([^/]+)\/cancel$/.exec(url.pathname);
    if (buildCancelMatch !== null) {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      let buildId: string;
      try {
        buildId = decodeURIComponent(buildCancelMatch[1] ?? "");
      } catch {
        throw new RunnerError(400, "invalid build id");
      }
      if (!BUILD_ID.test(buildId)) {
        throw new RunnerError(400, "invalid build id");
      }
      const record = this.#images.cancel(buildId);
      writeJson(response, 202, { buildId: record.buildId ?? buildId, status: "cancelled" });
      return;
    }

    const buildMatch = /^\/v1\/images\/builds\/([^/]+)$/.exec(url.pathname);
    if (buildMatch !== null) {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      let buildId: string;
      try {
        buildId = decodeURIComponent(buildMatch[1] ?? "");
      } catch {
        throw new RunnerError(400, "invalid build id");
      }
      const record = this.#images.getBuild(buildId);
      if (record === undefined) {
        writeJson(response, 404, { error: "unknown build" });
        return;
      }
      writeJson(response, 200, record);
      return;
    }

    if (url.pathname === "/v1/images/inspect") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      writeJson(response, 200, await this.#inspectImageRequest(url));
      return;
    }

    const imageMatch = /^\/v1\/images\/([^/]+)$/.exec(url.pathname);
    if (imageMatch !== null) {
      if (method !== "GET" && method !== "DELETE") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET, DELETE" });
        return;
      }
      let appId: string;
      try {
        appId = decodeURIComponent(imageMatch[1] ?? "");
      } catch {
        throw new RunnerError(400, "invalid app id");
      }
      if (!isValidAppId(appId)) {
        throw new RunnerError(400, "invalid app id");
      }
      if (method === "DELETE") {
        this.#images.beginDelete(appId);
        try {
          const report = await this.#imageGc.purgeApp(appId);
          this.#images.forget(appId);
          writeJson(response, 200, report);
        } finally {
          this.#images.endDelete(appId);
        }
        return;
      }
      writeJson(response, 200, this.#images.get(appId));
      return;
    }

    if (url.pathname === "/v1/reconcile" || url.pathname === "/v1/stop-all") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      if (url.pathname === "/v1/stop-all") {
        writeJson(response, 200, await this.stopAll());
        return;
      }
      const body = await readJson(request);
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray((body as { appIds?: unknown }).appIds)
      ) {
        throw new RunnerError(400, 'body must be {"appIds": [...]}');
      }
      writeJson(response, 200, await this.reconcile((body as { appIds: unknown[] }).appIds));
      return;
    }

    const gitTestMatch = /^\/v1\/apps\/([^/]+)\/git\/test$/.exec(url.pathname);
    if (gitTestMatch !== null) {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      let appId: string;
      try {
        appId = decodeURIComponent(gitTestMatch[1] ?? "");
      } catch {
        throw new RunnerError(400, "invalid app id");
      }
      if (!isValidAppId(appId)) {
        throw new RunnerError(400, "invalid app id");
      }
      writeJson(response, 200, await this.test(appId, await readJson(request)));
      return;
    }

    const match = /^\/v1\/apps\/([^/]+)(?:\/(ensure|logs|git|exec))?$/.exec(url.pathname);
    if (match === null) {
      writeJson(response, 404, { error: "not found" });
      return;
    }
    const rawAppId = match[1];
    if (rawAppId === undefined) {
      writeJson(response, 404, { error: "not found" });
      return;
    }
    let appId: string;
    try {
      appId = decodeURIComponent(rawAppId);
    } catch {
      throw new RunnerError(400, "invalid app id");
    }
    if (!isValidAppId(appId)) {
      throw new RunnerError(400, "invalid app id");
    }
    const action = match[2];

    if (action === "ensure") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.ensure(await readJson(request), appId));
      return;
    }
    if (action === "logs") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      const logs = await this.logs(appId);
      if (logs === undefined) {
        writeJson(response, 404, { error: "unknown app" });
        return;
      }
      writeJson(response, 200, logs);
      return;
    }
    if (action === "git") {
      if (method !== "POST") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      writeJson(response, 200, await this.git(appId, await readJson(request)));
      return;
    }
    if (action === "exec") {
      if (method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET" });
        return;
      }
      throw new RunnerError(426, "websocket upgrade required");
    }
    if (method === "GET") {
      const status = await this.status(appId);
      if (status === undefined) {
        writeJson(response, 404, { error: "unknown app" });
        return;
      }
      if (this.#containerEvents === undefined) {
        writeJson(response, 200, status);
        return;
      }
      const since =
        parseOomSince(url.searchParams.get("since")) ??
        new Date(Date.now() - OOM_EVENTS_DEFAULT_WINDOW_MS).toISOString();
      writeJson(response, 200, {
        ...status,
        oomEvents: this.#containerEvents.eventsFor(appId, since),
      });
      return;
    }
    if (method === "DELETE") {
      writeJson(response, 200, await this.delete(appId));
      return;
    }
    writeJson(response, 405, { error: "method not allowed" }, { Allow: "GET, DELETE" });
  }

  async #handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const match = /^\/v1\/apps\/([^/]+)\/exec$/.exec(url.pathname);
    if (match === null) {
      writeSocketResponse(socket, 404, { error: "not found" });
      return;
    }
    if ((request.method ?? "GET") !== "GET") {
      writeSocketResponse(socket, 405, { error: "method not allowed" });
      return;
    }
    const provided = bearerToken(request);
    if (provided === undefined || !tokenMatches(provided, this.#config.token)) {
      writeSocketResponse(socket, 401, { error: "unauthorized" });
      return;
    }

    let appId: string;
    try {
      appId = decodeURIComponent(match[1] ?? "");
    } catch {
      writeSocketResponse(socket, 400, { error: "invalid app id" });
      return;
    }
    if (!isValidAppId(appId)) {
      writeSocketResponse(socket, 400, { error: "invalid app id" });
      return;
    }

    const summary = await this.#findManagedContainer(appId);
    const inspect =
      summary === undefined ? undefined : await this.#docker.inspectContainer(summary.Id);
    if (inspect === undefined || !this.#isManagedForApp(inspect, appId)) {
      writeSocketResponse(socket, 404, { error: "unknown app" });
      return;
    }
    if (inspect.State?.Running !== true) {
      writeSocketResponse(socket, 409, { error: "app is not running" });
      return;
    }

    const handshakeError = websocketHandshakeError(request);
    if (handshakeError !== undefined) {
      writeSocketResponse(socket, 400, { error: handshakeError });
      return;
    }
    if (this.#exec === undefined) {
      writeSocketResponse(socket, 501, { error: "exec is not enabled" });
      return;
    }

    const execId = await this.#exec.createExec(inspect.Id, {
      cmd: ["/bin/sh", "-lc", EXEC_SHELL],
      env: { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "C.UTF-8" },
    });
    const stream = await this.#exec.startExec(execId);
    if (!socket.writable) {
      stream.close();
      return;
    }
    const peer = acceptWebSocket(request, socket, head);
    this.#bridgeExec(this.#exec, execId, stream, peer);
  }

  #bridgeExec(
    exec: DockerExecRuntime,
    execId: string,
    stream: DockerExecStream,
    peer: ReturnType<typeof acceptWebSocket>,
  ): void {
    stream.onData((chunk) => {
      if (!peer.send(chunk)) {
        stream.pause();
        peer.onDrain(() => stream.resume());
      }
    });
    peer.onMessage((data, type) => {
      const resize = parseResizeControl(data, type);
      if (resize !== undefined) {
        void exec.resizeExec(execId, resize).catch(() => undefined);
        return;
      }
      stream.write(data);
    });
    stream.onEnd(() => peer.close(1000, "exec ended"));
    stream.onError(() => peer.close(1011, "exec failed"));
    peer.onClose(() => stream.close());
  }

  async #connectCoordinator(network: string): Promise<void> {
    await this.#docker.connectNetwork(network, this.#config.coordinatorContainer, ["hanse"]);
  }
}

export interface RunRunnerOptions {
  config: RunnerConfig;
  docker: DockerRuntime;
  exec?: DockerExecRuntime;
  build?: DockerBuildRuntime;
  validation?: ImageValidationRuntime;
  hostname: string;
  port: number;
  onListening?: (address: string) => void;
}

export function sweepStaleGitTestDirs(root: string, now = Date.now()): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  const cutoff = now - 60 * 60 * 1000;
  for (const name of entries) {
    if (!name.startsWith("git-test-")) {
      continue;
    }
    const target = path.join(root, name);
    try {
      const info = lstatSync(target);
      if (info.isSymbolicLink() || !info.isDirectory() || info.mtimeMs >= cutoff) {
        continue;
      }
      rmSync(target, { recursive: true, force: true });
    } catch {
      /* skip unreadable or concurrently removed entries */
    }
  }
}

/** Start the runner HTTP server and close it on SIGTERM/SIGINT. */
export async function runRunner(options: RunRunnerOptions): Promise<number> {
  sweepStaleGitTestDirs(options.config.hostRunnerTmp);
  await ensureBuildNetwork(
    options.config.buildNetwork ?? DEFAULT_BUILD_NETWORK,
    options.docker,
  ).catch((error) => {
    console.warn(
      `[runner] build network unavailable; builds will fail closed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  const streamEvents = options.docker.streamEvents?.bind(options.docker);
  const containerEvents =
    streamEvents === undefined
      ? undefined
      : new ContainerEventTracker({
          docker: {
            streamEvents,
            inspectContainer: options.docker.inspectContainer.bind(options.docker),
          },
        });
  containerEvents?.start();
  const service = new RunnerService({
    config: options.config,
    docker: options.docker,
    ...(containerEvents === undefined ? {} : { containerEvents }),
    ...(options.exec === undefined ? {} : { exec: options.exec }),
    ...(options.build === undefined ? {} : { build: options.build }),
    ...(options.validation === undefined ? {} : { validation: options.validation }),
  });
  await service.sweepStoppedLegacyContainers().catch(() => undefined);
  await service.sweepOrphanBaseTags().catch(() => undefined);
  await service
    .sweepOneShotContainers()
    .then(logOneShotSweep)
    .catch(() => undefined);
  const sweepTimer = setInterval(() => {
    void service
      .sweepOneShotContainers()
      .then(logOneShotSweep)
      .catch(() => undefined);
  }, ONE_SHOT_SWEEP_INTERVAL_MS);
  sweepTimer.unref();
  const server = service.createServer();
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.removeListener("error", onError);
      const address = server.address();
      options.onListening?.(
        typeof address === "string"
          ? address
          : `${address?.address ?? options.hostname}:${address?.port ?? options.port}`,
      );
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, options.hostname);
  });

  return await new Promise<number>((resolve) => {
    let stopping = false;
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      clearInterval(sweepTimer);
      containerEvents?.stop();
      server.closeAllConnections();
      server.close(() => resolve(0));
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });
}
