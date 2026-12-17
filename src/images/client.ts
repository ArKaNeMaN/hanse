/**
 * Coordinator client for the runner's per-app image build endpoints.
 *
 * The coordinator never talks to Docker itself; it forwards one validated build spec and reads the
 * runner's bounded status/log records. The runtime token is only ever sent in the Authorization
 * header and is deliberately excluded from every error message.
 */

import type { PackageLock, PackageLockSummary, PackagePlan } from "../packages/types.js";
import type {
  DiskUsage,
  DockerUsage,
  ImageGcReport,
  ImageGcSkipped,
  ImageUsageReport,
} from "../runner/image-gc.js";
import type { BaseImageKind } from "../runtime/base-image.js";

export type RunnerImageStatus =
  | "missing"
  | "building"
  | "ready"
  | "error"
  | "interrupted"
  | "cancelled";

export interface ImageBuildInput {
  appId: string;
  /** Absolute host path the runner will contain under HANSE_HOST_WORKSPACE. */
  appDir: string;
  /** Dockerfile path relative to the app directory. */
  dockerfile: string;
  /** Default/base image reference, including an optional digest. */
  baseImage: string;
  buildArgs?: Record<string, string>;
  specHash?: string;
  /** Resolved base kind from the manifest/Dockerfile resolver. */
  baseKind?: BaseImageKind;
  /** Build-spec hash version. New builds always send 2. */
  hashVersion?: number;
}

export interface ImageBuildResult {
  buildId: string;
  appId: string;
  status: "building";
  /** Deterministic app/build tag the runner will produce. */
  targetRef?: string | null;
}

export interface RunnerImageRecord {
  appId: string | null;
  status: RunnerImageStatus;
  imageRef: string | null;
  imageId: string | null;
  buildId: string | null;
  logs: string;
  error: string | null;
  updatedAt: string | null;
  targetRef?: string | null;
  specHash?: string | null;
  specHashVersion?: number | null;
  hashVersion?: number | null;
  baseKind?: BaseImageKind | null;
  baseRef?: string | null;
  baseDigest?: string | null;
  buildMode?: "dockerfile" | "packages" | null;
  artifactKey?: string | null;
  baseImageId?: string | null;
  baseIdentityKind?: "manifest" | "image" | null;
  baseIdentityValue?: string | null;
}

export interface PackagesResolveInput {
  baseImage: string;
  baseImageId: string;
  baseIdentityKind: "manifest" | "image";
  baseIdentityValue: string;
  recipeVersion: string;
  packages: PackagePlan;
}

export interface PackagesResolveResult {
  lock: PackageLock;
  summary: PackageLockSummary;
}

export interface PackagesBuildInput {
  artifactKey: string;
  recipeVersion: string;
  baseImage: string;
  baseImageId: string;
  baseIdentityKind: "manifest" | "image";
  baseIdentityValue: string;
  lock: PackageLock;
}

export interface PackagesBuildResult {
  buildId: string;
  status: "building";
  targetRef: string;
}

export interface RunnerImageInspect {
  found: boolean;
  imageId: string | null;
  repoDigests: string[];
  resolvedDigest: string | null;
}

export type ImagePullSkipReason =
  | "mutation_in_progress"
  | "disk_critical"
  | "disk_guard_unavailable"
  | "unsupported";

export interface RunnerImagePullResult {
  reference: string;
  previousImageId: string | null;
  imageId: string | null;
  changed: boolean;
  digest: string | null;
  skipped: boolean;
  skipReason?: ImagePullSkipReason;
}

export interface RunnerImageClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** Status/build-start requests are bounded; they never wait for the build itself. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 120_000;
const PACKAGES_RESOLVE_TIMEOUT_MS = 180_000;
const GC_TIMEOUT_MS = 120_000;
const PULL_TIMEOUT_MS = 12 * 60 * 1000;
const ERROR_EXCERPT_CHARS = 300;
const MAX_REPORT_ENTRIES = 100;
const STATUSES: ReadonlySet<string> = new Set([
  "missing",
  "building",
  "ready",
  "error",
  "interrupted",
  "cancelled",
]);
const LEVELS: ReadonlySet<string> = new Set(["ok", "warning", "critical"]);
const BASE_KINDS: ReadonlySet<string> = new Set(["default", "base", "explicit", "unknown"]);
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const MAX_INSPECT_DIGESTS = 16;

/** Typed failure from the runner image API. `transport` marks a network/timeout failure. */
export class ImageClientError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly transport: boolean;

  constructor(
    message: string,
    options: { status?: number; code?: string; transport?: boolean } = {},
  ) {
    super(message);
    this.name = "ImageClientError";
    this.status = options.status ?? 0;
    this.code = options.code;
    this.transport = options.transport ?? false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function transportMessage(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "request timed out";
  }
  return error instanceof Error ? error.message : String(error);
}

function parseRecord(value: unknown): RunnerImageRecord {
  if (!isRecord(value)) {
    throw new ImageClientError("image runner returned an invalid record");
  }
  const status = value.status;
  if (typeof status !== "string" || !STATUSES.has(status)) {
    throw new ImageClientError("image runner returned an unknown image status");
  }
  const appId = value.appId;
  if (appId !== null && (typeof appId !== "string" || appId.length === 0)) {
    throw new ImageClientError("image runner returned an invalid app id");
  }
  return {
    appId: appId ?? null,
    status: status as RunnerImageStatus,
    imageRef: stringOrNull(value.imageRef),
    imageId: stringOrNull(value.imageId),
    buildId: stringOrNull(value.buildId),
    logs: typeof value.logs === "string" ? value.logs : "",
    error: stringOrNull(value.error),
    updatedAt: stringOrNull(value.updatedAt),
    targetRef: stringOrNull(value.targetRef),
    specHash: stringOrNull(value.specHash),
    specHashVersion: integerOrNull(value.specHashVersion),
    hashVersion: integerOrNull(value.hashVersion),
    baseKind: baseKindOrNull(value.baseKind),
    baseRef: stringOrNull(value.baseRef),
    baseDigest: digestOrNull(value.baseDigest),
    buildMode:
      value.buildMode === "dockerfile" || value.buildMode === "packages" ? value.buildMode : null,
    artifactKey: stringOrNull(value.artifactKey),
    baseImageId: stringOrNull(value.baseImageId),
    baseIdentityKind:
      value.baseIdentityKind === "manifest" || value.baseIdentityKind === "image"
        ? value.baseIdentityKind
        : null,
    baseIdentityValue: stringOrNull(value.baseIdentityValue),
  };
}

function integerOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

function baseKindOrNull(value: unknown): BaseImageKind | null {
  return typeof value === "string" && BASE_KINDS.has(value) ? (value as BaseImageKind) : null;
}

function digestOrNull(value: unknown): string | null {
  return typeof value === "string" && DIGEST.test(value) ? value : null;
}

function mapPackagesRunnerError(error: unknown): ImageClientError {
  if (error instanceof ImageClientError && (error.status === 404 || error.status === 405)) {
    return new ImageClientError(
      "image runner does not support package builds; update the runner to API 5",
      { status: 503, code: "runner_outdated" },
    );
  }
  return error instanceof ImageClientError
    ? error
    : new ImageClientError(error instanceof Error ? error.message : String(error));
}

function parseInspect(value: unknown): RunnerImageInspect {
  if (!isRecord(value) || typeof value.found !== "boolean") {
    throw new ImageClientError("image runner returned an invalid inspect response");
  }
  if (!value.found) {
    return { found: false, imageId: null, repoDigests: [], resolvedDigest: null };
  }
  const imageId = stringOrNull(value.imageId);
  const repoDigests = Array.isArray(value.repoDigests)
    ? value.repoDigests
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, MAX_INSPECT_DIGESTS)
    : [];
  return {
    found: true,
    imageId,
    repoDigests,
    resolvedDigest: digestOrNull(value.resolvedDigest),
  };
}

function skipReasonFor(status: number, payload: unknown): ImagePullSkipReason | undefined {
  if (status === 404 || status === 405) return "unsupported";
  if (status === 409) return "mutation_in_progress";
  if (status === 507) {
    const code = isRecord(payload) && typeof payload.code === "string" ? payload.code : undefined;
    return code === "disk_guard_unavailable" ? "disk_guard_unavailable" : "disk_critical";
  }
  return undefined;
}

function parsePull(value: unknown, reference: string): RunnerImagePullResult {
  if (!isRecord(value)) {
    throw new ImageClientError("image runner returned an invalid pull response");
  }
  const imageId = stringOrNull(value.imageId);
  if (typeof value.reference !== "string" || value.reference.length === 0 || imageId === null) {
    throw new ImageClientError("image runner returned an invalid pull response");
  }
  if (typeof value.changed !== "boolean") {
    throw new ImageClientError("image runner returned an invalid pull response");
  }
  return {
    reference,
    previousImageId: stringOrNull(value.previousImageId),
    imageId,
    changed: value.changed,
    digest: digestOrNull(value.digest),
    skipped: false,
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string").slice(0, 100);
}

function parseDisk(value: unknown): DiskUsage | null {
  if (!isRecord(value)) return null;
  const totalBytes = finiteNumber(value.totalBytes);
  const usedBytes = finiteNumber(value.usedBytes);
  const freeBytes = finiteNumber(value.freeBytes);
  const usedPercent = finiteNumber(value.usedPercent);
  const level = value.level;
  if (
    totalBytes === undefined ||
    usedBytes === undefined ||
    freeBytes === undefined ||
    usedPercent === undefined ||
    typeof level !== "string" ||
    !LEVELS.has(level)
  ) {
    return null;
  }
  return {
    totalBytes,
    usedBytes,
    freeBytes,
    usedPercent,
    level: level as DiskUsage["level"],
  };
}

function parseDocker(value: unknown): DockerUsage | null {
  if (!isRecord(value)) return null;
  const fields = [
    "imageCount",
    "imageBytes",
    "buildCacheCount",
    "buildCacheBytes",
    "buildCacheInUseBytes",
    "layersBytes",
  ] as const;
  const parsed: Partial<DockerUsage> = {};
  for (const field of fields) {
    const number = finiteNumber(value[field]);
    if (number === undefined) return null;
    parsed[field] = number;
  }
  return parsed as DockerUsage;
}

function parseUsage(value: unknown): ImageUsageReport {
  if (!isRecord(value)) {
    throw new ImageClientError("image runner returned an invalid usage report");
  }
  const level = value.level;
  if (typeof level !== "string" || !LEVELS.has(level)) {
    throw new ImageClientError("image runner returned an invalid usage level");
  }
  return {
    level: level as ImageUsageReport["level"],
    disk: parseDisk(value.disk),
    docker: parseDocker(value.docker),
    errors: stringArray(value.errors),
    generatedAt:
      typeof value.generatedAt === "string" ? value.generatedAt : new Date().toISOString(),
  };
}

const SKIP_REASONS: ReadonlySet<string> = new Set(["protected", "shared_tag", "limit", "timeout"]);

function parseSkipped(value: unknown): ImageGcSkipped[] {
  if (!Array.isArray(value)) return [];
  const skipped: ImageGcSkipped[] = [];
  for (const entry of value.slice(0, MAX_REPORT_ENTRIES)) {
    if (!isRecord(entry)) continue;
    if (typeof entry.ref !== "string") continue;
    if (typeof entry.reason !== "string" || !SKIP_REASONS.has(entry.reason)) continue;
    skipped.push({ ref: entry.ref, reason: entry.reason as ImageGcSkipped["reason"] });
  }
  return skipped;
}

function parseGc(value: unknown): ImageGcReport {
  if (!isRecord(value) || value.ok !== true) {
    throw new ImageClientError("image runner returned an invalid gc report");
  }
  return {
    ok: true,
    startedAt: typeof value.startedAt === "string" ? value.startedAt : "",
    finishedAt: typeof value.finishedAt === "string" ? value.finishedAt : "",
    durationMs: finiteNumber(value.durationMs) ?? 0,
    protectedRefCount: finiteNumber(value.protectedRefCount) ?? 0,
    removedImageCount: finiteNumber(value.removedImageCount) ?? 0,
    removedImageIds: stringArray(value.removedImageIds),
    removedRefs: stringArray(value.removedRefs),
    estimatedReclaimedBytes: finiteNumber(value.estimatedReclaimedBytes) ?? 0,
    buildCachePruned: value.buildCachePruned === true,
    buildCacheReclaimedBytes: finiteNumber(value.buildCacheReclaimedBytes) ?? 0,
    skipped: parseSkipped(value.skipped),
    truncated: value.truncated === true,
  };
}

export class RunnerImageClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: RunnerImageClientOptions) {
    const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    if (baseUrl.length === 0) {
      throw new Error("image runner base URL is required");
    }
    if (options.token.trim().length === 0) {
      throw new Error("HANSE_RUNTIME_TOKEN is required for runner-backed image builds");
    }
    this.#baseUrl = baseUrl;
    this.#token = options.token;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async build(input: ImageBuildInput): Promise<ImageBuildResult> {
    const parsed = await this.#request(
      "/v1/images/build",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
      BUILD_TIMEOUT_MS,
    );
    if (
      !isRecord(parsed) ||
      typeof parsed.buildId !== "string" ||
      typeof parsed.appId !== "string" ||
      parsed.status !== "building"
    ) {
      throw new ImageClientError("image runner returned an invalid build response");
    }
    return {
      buildId: parsed.buildId,
      appId: parsed.appId,
      status: "building",
      targetRef: stringOrNull(parsed.targetRef),
    };
  }

  async resolvePackages(input: PackagesResolveInput): Promise<PackagesResolveResult> {
    let parsed: unknown;
    try {
      parsed = await this.#request(
        "/v1/images/packages/resolve",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
        PACKAGES_RESOLVE_TIMEOUT_MS,
      );
    } catch (error) {
      throw mapPackagesRunnerError(error);
    }
    if (
      !isRecord(parsed) ||
      !isRecord(parsed.lock) ||
      !isRecord(parsed.summary) ||
      !Array.isArray(parsed.summary.entries)
    ) {
      throw new ImageClientError("image runner returned an invalid package resolve response");
    }
    return {
      lock: parsed.lock as PackageLock,
      summary: parsed.summary as unknown as PackageLockSummary,
    };
  }

  async buildPackages(input: PackagesBuildInput): Promise<PackagesBuildResult> {
    let parsed: unknown;
    try {
      parsed = await this.#request(
        "/v1/images/packages/build",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
        BUILD_TIMEOUT_MS,
      );
    } catch (error) {
      throw mapPackagesRunnerError(error);
    }
    if (
      !isRecord(parsed) ||
      typeof parsed.buildId !== "string" ||
      parsed.status !== "building" ||
      typeof parsed.targetRef !== "string"
    ) {
      throw new ImageClientError("image runner returned an invalid packages build response");
    }
    return {
      buildId: parsed.buildId,
      status: "building",
      targetRef: parsed.targetRef,
    };
  }

  async inspect(reference: string, appId?: string): Promise<RunnerImageInspect> {
    const params = new URLSearchParams({ ref: reference });
    if (appId !== undefined && appId.length > 0) {
      params.set("appId", appId);
    }
    const parsed = await this.#request(
      `/v1/images/inspect?${params.toString()}`,
      { method: "GET" },
      this.#timeoutMs,
    );
    return parseInspect(parsed);
  }

  async get(appId: string): Promise<RunnerImageRecord> {
    const parsed = await this.#request(
      `/v1/images/${encodeURIComponent(appId)}`,
      { method: "GET" },
      this.#timeoutMs,
    );
    return parseRecord(parsed);
  }

  /** Fetch a historical build record; an unknown build returns `undefined`. */
  async getBuild(buildId: string): Promise<RunnerImageRecord | undefined> {
    try {
      const parsed = await this.#request(
        `/v1/images/builds/${encodeURIComponent(buildId)}`,
        { method: "GET" },
        this.#timeoutMs,
      );
      return parseRecord(parsed);
    } catch (error) {
      if (error instanceof ImageClientError && error.status === 404) {
        return undefined;
      }
      throw error;
    }
  }

  async usage(): Promise<ImageUsageReport> {
    const parsed = await this.#request("/v1/images/usage", { method: "GET" }, this.#timeoutMs);
    return parseUsage(parsed);
  }

  async gc(protectedRefs: string[]): Promise<ImageGcReport> {
    const parsed = await this.#request(
      "/v1/images/gc",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ protectedRefs }),
      },
      GC_TIMEOUT_MS,
    );
    return parseGc(parsed);
  }

  /** Purge every image labelled for one app; the runner returns a GC report. */
  async purgeApp(appId: string): Promise<ImageGcReport> {
    const parsed = await this.#request(
      `/v1/images/${encodeURIComponent(appId)}`,
      { method: "DELETE" },
      GC_TIMEOUT_MS,
    );
    return parseGc(parsed);
  }

  /** Pull one already-allowlisted reference; conflicts and disk guards are benign skips. */
  async pull(
    reference: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<RunnerImagePullResult> {
    const timeout = AbortSignal.timeout(PULL_TIMEOUT_MS);
    const signal =
      options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/v1/images/pull`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ reference }),
        signal,
      });
    } catch (error) {
      const message =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "image runner pull timed out"
          : `image runner pull failed: ${transportMessage(error)}`;
      throw new ImageClientError(message, { transport: true });
    }

    const text = await response.text().catch(() => "");
    let payload: unknown;
    try {
      payload = text.trim().length === 0 ? undefined : JSON.parse(text);
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const skipReason = skipReasonFor(response.status, payload);
      if (skipReason !== undefined) {
        return {
          reference,
          previousImageId: null,
          imageId: null,
          changed: false,
          digest: null,
          skipped: true,
          skipReason,
        };
      }
      if (isRecord(payload) && typeof payload.error === "string") {
        throw new ImageClientError(payload.error, {
          status: response.status,
          code: typeof payload.code === "string" ? payload.code : undefined,
        });
      }
      throw new ImageClientError(
        `image runner rejected the pull with HTTP ${response.status}: ${text.slice(
          0,
          ERROR_EXCERPT_CHARS,
        )}`,
        { status: response.status },
      );
    }
    return parsePull(payload, reference);
  }

  async #request(path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${this.#token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "image runner request timed out"
          : `image runner request failed: ${transportMessage(error)}`;
      throw new ImageClientError(message, { transport: true });
    }

    const text = await response.text().catch(() => "");
    if (!response.ok) {
      let payload: unknown;
      try {
        payload = text.trim().length === 0 ? undefined : JSON.parse(text);
      } catch {
        payload = undefined;
      }
      if (isRecord(payload) && typeof payload.error === "string") {
        throw new ImageClientError(payload.error, {
          status: response.status,
          code: typeof payload.code === "string" ? payload.code : undefined,
        });
      }
      throw new ImageClientError(
        `image runner rejected the request with HTTP ${response.status}: ${text.slice(
          0,
          ERROR_EXCERPT_CHARS,
        )}`,
        { status: response.status },
      );
    }

    if (text.trim().length === 0) {
      throw new ImageClientError("image runner returned an empty response");
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ImageClientError("image runner returned invalid JSON");
    }
  }
}
