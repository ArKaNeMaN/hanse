import { randomUUID } from "node:crypto";
import {
  assertSupportedRecipeVersion,
  RESOLVE_RESULT_PREFIX,
  RESOLVER_SHELL_SCRIPT,
  resolverRequestEnv,
} from "../packages/recipe.js";
import {
  computeArtifactKey,
  computeLockDigest,
  normalizePackageLock,
  normalizePackagePlan,
  summarizePackageLock,
} from "../packages/specs.js";
import type { PackageLock, PackageLockSummary, PackagePlan } from "../packages/types.js";
import { boundedErrorMessage } from "../runtime/build-spec.js";
import type { ImageValidationRuntime } from "./image-validation.js";
import { DEFAULT_BUILD_NETWORK, normalizeImageReference, type RunnerConfig } from "./validate.js";

const DIGEST = /^sha256:[a-f0-9]{64}$/;
const ARTIFACT_KEY = /^[a-f0-9]{64}$/;
const MAX_RESOLVE_BODY_BYTES = 64 * 1024;
const MAX_BUILD_BODY_BYTES = 4 * 1024 * 1024;
const MAX_RESOLVE_OUTPUT_BYTES = 4 * 1024 * 1024;
const RESOLVE_TIMEOUT_MS = 120_000;
const RESOLVER_MEMORY_BYTES = 1024 * 1024 * 1024;
const RESOLVER_NANO_CPUS = 1_000_000_000;
const RESOLVER_PIDS_LIMIT = 256;
const RESOLVE_TAIL = 40;

export class PackageRunnerError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = "PackageRunnerError";
    this.status = status;
    this.code = code;
  }
}

export interface PackagesResolveInput {
  readonly baseImage: string;
  readonly baseImageId: string;
  readonly baseIdentityKind: "manifest" | "image";
  readonly baseIdentityValue: string;
  readonly recipeVersion: string;
  readonly packages: PackagePlan;
}

export interface PackagesResolveResult {
  readonly lock: PackageLock;
  readonly summary: PackageLockSummary;
}

export interface PackagesBuildInput {
  readonly artifactKey: string;
  readonly recipeVersion: string;
  readonly baseImage: string;
  readonly baseImageId: string;
  readonly baseIdentityKind: "manifest" | "image";
  readonly baseIdentityValue: string;
  readonly lock: PackageLock;
  readonly lockDigest: string;
}

const RESOLVE_KEYS = new Set([
  "baseImage",
  "baseImageId",
  "baseIdentityKind",
  "baseIdentityValue",
  "recipeVersion",
  "packages",
]);
const BUILD_KEYS = new Set([
  "artifactKey",
  "recipeVersion",
  "baseImage",
  "baseImageId",
  "baseIdentityKind",
  "baseIdentityValue",
  "lock",
]);

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PackageRunnerError(400, `${label} must be a JSON object`, "invalid_package_request");
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new PackageRunnerError(400, `unsupported request option: ${key}`, "invalid_request");
    }
  }
}

function validateBaseFields(record: Record<string, unknown>): {
  baseImage: string;
  baseImageId: string;
  baseIdentityKind: "manifest" | "image";
  baseIdentityValue: string;
} {
  const baseImageRaw = record.baseImage;
  if (typeof baseImageRaw !== "string") {
    throw new PackageRunnerError(400, "baseImage is required", "invalid_base_identity");
  }
  const baseImage = normalizeImageReference(baseImageRaw.trim());
  if (baseImage === undefined) {
    throw new PackageRunnerError(400, "baseImage is invalid", "invalid_base_identity");
  }
  const baseImageId = record.baseImageId;
  if (typeof baseImageId !== "string" || !DIGEST.test(baseImageId)) {
    throw new PackageRunnerError(
      400,
      "baseImageId must be a sha256 image id",
      "invalid_base_identity",
    );
  }
  const baseIdentityKind = record.baseIdentityKind;
  if (baseIdentityKind !== "manifest" && baseIdentityKind !== "image") {
    throw new PackageRunnerError(
      400,
      "baseIdentityKind must be manifest or image",
      "invalid_base_identity",
    );
  }
  const baseIdentityValue = record.baseIdentityValue;
  if (typeof baseIdentityValue !== "string" || baseIdentityValue.length === 0) {
    throw new PackageRunnerError(400, "baseIdentityValue is required", "invalid_base_identity");
  }
  if (baseIdentityKind === "manifest" && !DIGEST.test(baseIdentityValue)) {
    throw new PackageRunnerError(
      400,
      "manifest base identity must be sha256",
      "invalid_base_identity",
    );
  }
  if (baseIdentityKind === "image" && baseIdentityValue !== baseImageId) {
    throw new PackageRunnerError(
      400,
      "image base identity must equal baseImageId",
      "invalid_base_identity",
    );
  }
  return { baseImage, baseImageId, baseIdentityKind, baseIdentityValue };
}

export function validatePackagesResolveRequest(raw: unknown): PackagesResolveInput {
  const record = asRecord(raw, "resolve request");
  rejectUnknownKeys(record, RESOLVE_KEYS);
  const base = validateBaseFields(record);
  const recipeVersion = record.recipeVersion;
  if (typeof recipeVersion !== "string" || recipeVersion.length === 0) {
    throw new PackageRunnerError(400, "recipeVersion is required", "invalid_recipe_version");
  }
  try {
    assertSupportedRecipeVersion(recipeVersion);
  } catch (error) {
    throw new PackageRunnerError(400, boundedErrorMessage(error), "unsupported_recipe_version");
  }
  const packagesRaw = record.packages;
  if (typeof packagesRaw !== "object" || packagesRaw === null || Array.isArray(packagesRaw)) {
    throw new PackageRunnerError(400, "packages must be an object", "invalid_package_plan");
  }
  let normalized: ReturnType<typeof normalizePackagePlan>;
  try {
    normalized = normalizePackagePlan(packagesRaw as Record<string, string[]>);
  } catch (error) {
    throw new PackageRunnerError(400, boundedErrorMessage(error), "invalid_package_plan");
  }
  if (normalized.warnings.some((warning) => warning.code === "UNKNOWN_PACKAGE_MANAGER")) {
    throw new PackageRunnerError(
      400,
      "unknown package managers are not accepted",
      "invalid_package_plan",
    );
  }
  if (Object.values(normalized.plan).every((entries) => (entries?.length ?? 0) === 0)) {
    throw new PackageRunnerError(400, "packages plan is empty", "invalid_package_plan");
  }
  return { ...base, recipeVersion, packages: normalized.plan };
}

export function validatePackagesBuildRequest(raw: unknown): PackagesBuildInput {
  const record = asRecord(raw, "packages build request");
  rejectUnknownKeys(record, BUILD_KEYS);
  const base = validateBaseFields(record);
  const recipeVersion = record.recipeVersion;
  if (typeof recipeVersion !== "string") {
    throw new PackageRunnerError(400, "recipeVersion is required", "invalid_recipe_version");
  }
  try {
    assertSupportedRecipeVersion(recipeVersion);
  } catch (error) {
    throw new PackageRunnerError(400, boundedErrorMessage(error), "unsupported_recipe_version");
  }
  const artifactKey = record.artifactKey;
  if (typeof artifactKey !== "string" || !ARTIFACT_KEY.test(artifactKey)) {
    throw new PackageRunnerError(
      400,
      "artifactKey must be a sha256 hex key",
      "invalid_artifact_key",
    );
  }
  let lock: PackageLock;
  try {
    lock = normalizePackageLock(record.lock);
  } catch (error) {
    throw new PackageRunnerError(400, boundedErrorMessage(error), "invalid_package_lock");
  }
  if (lock.npm === undefined && lock.pip === undefined) {
    throw new PackageRunnerError(400, "package lock is empty", "invalid_package_lock");
  }
  const lockDigest = computeLockDigest(lock);
  const expectedKey = computeArtifactKey({
    recipeVersion,
    baseIdentityKind: base.baseIdentityKind,
    baseIdentityValue: base.baseIdentityValue,
    lockDigest,
  });
  if (expectedKey !== artifactKey) {
    throw new PackageRunnerError(
      400,
      "artifactKey does not match lock/base identity",
      "artifact_key_mismatch",
    );
  }
  return { ...base, artifactKey, recipeVersion, lock, lockDigest };
}

export function validatePackagesBodyLimit(url: string): number {
  return url === "/v1/images/packages/build" ? MAX_BUILD_BODY_BYTES : MAX_RESOLVE_BODY_BYTES;
}

export interface PackageResolveOptions {
  readonly config: RunnerConfig;
  readonly runtime: ImageValidationRuntime;
}

/** One-shot resolver container on the pinned default base image. */
export class PackageResolveService {
  readonly #config: RunnerConfig;
  readonly #runtime: ImageValidationRuntime;

  constructor(options: PackageResolveOptions) {
    this.#config = options.config;
    this.#runtime = options.runtime;
  }

  async resolve(input: PackagesResolveInput): Promise<PackagesResolveResult> {
    const network = this.#config.buildNetwork ?? DEFAULT_BUILD_NETWORK;
    if (network === "none") {
      throw new PackageRunnerError(
        503,
        "package resolution requires a build network; HANSE_BUILD_NETWORK=none",
        "package_network_unavailable",
      );
    }
    const base = await this.#runtime.inspectImage(input.baseImageId).catch(() => undefined);
    if (base === undefined || base.Id !== input.baseImageId) {
      throw new PackageRunnerError(
        409,
        `pinned base image is unavailable: ${input.baseImageId}`,
        "base_unavailable",
      );
    }
    const name = `hanse-pkg-resolve-${randomUUID().slice(0, 12)}`;
    let containerId: string | undefined;
    try {
      containerId = await this.#runtime.createContainer({
        name,
        image: input.baseImageId,
        hostname: "hanse-packages-resolve",
        user: "1000:1000",
        entrypoint: ["/bin/sh", "-c"],
        cmd: [RESOLVER_SHELL_SCRIPT],
        workingDir: "/tmp",
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          LC_ALL: "C",
          LANG: "C",
          ...resolverRequestEnv(input.packages, input.recipeVersion),
        },
        labels: { "hanse.package.resolve": "true" },
        binds: [],
        tmpfs: { "/tmp": "rw,nosuid,nodev,size=256m" },
        memoryBytes: RESOLVER_MEMORY_BYTES,
        nanoCpus: RESOLVER_NANO_CPUS,
        pidsLimit: RESOLVER_PIDS_LIMIT,
        networkName: network,
        networkAliases: [],
        networkMode: network,
        restartPolicy: "no",
      });
      await this.#runtime.startContainer(containerId);
      const wait = await this.#runtime.waitContainer(containerId, RESOLVE_TIMEOUT_MS);
      const logs = boundResolveLogs((await this.#runtime.logs(containerId, RESOLVE_TAIL)).logs);
      if (wait.Error?.Message !== undefined) {
        throw new PackageRunnerError(
          502,
          `package resolution failed: ${wait.Error.Message}${summarizeResolverLogs(logs)}`,
          "package_resolution_failed",
        );
      }
      if ((wait.StatusCode ?? 0) !== 0) {
        throw new PackageRunnerError(
          502,
          `package resolution exited with code ${wait.StatusCode ?? 0}${summarizeResolverLogs(logs)}`,
          "package_resolution_failed",
        );
      }
      return parseResolveLogs(logs, input);
    } catch (error) {
      if (error instanceof PackageRunnerError) throw error;
      const message = borderedError(error);
      if (/timed out|timeout/i.test(message)) {
        throw new PackageRunnerError(
          504,
          `package resolution timed out after ${RESOLVE_TIMEOUT_MS}ms`,
          "package_resolution_timeout",
        );
      }
      throw new PackageRunnerError(
        502,
        `package resolution failed: ${message}`,
        "package_resolution_failed",
      );
    } finally {
      if (containerId !== undefined) {
        await this.#runtime.removeContainer(containerId, true).catch(() => undefined);
      }
    }
  }
}

function parseResolveLogs(logs: string, input: PackagesResolveInput): PackagesResolveResult {
  const line = logs
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(RESOLVE_RESULT_PREFIX));
  if (line === undefined) {
    throw new PackageRunnerError(
      502,
      `package resolution produced no lock${summarizeResolverLogs(logs)}`,
      "package_resolution_failed",
    );
  }
  const encoded = line.slice(RESOLVE_RESULT_PREFIX.length);
  if (encoded.length > MAX_RESOLVE_OUTPUT_BYTES) {
    throw new PackageRunnerError(
      502,
      "package resolver output exceeds 4 MiB",
      "package_lock_too_large",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    throw new PackageRunnerError(
      502,
      "package resolver returned invalid output",
      "package_resolution_failed",
    );
  }
  const record =
    typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const lockValue = record.lock;
  let lock: PackageLock;
  try {
    lock = normalizePackageLock(lockValue);
  } catch (error) {
    throw new PackageRunnerError(400, boundedErrorMessage(error), "invalid_package_lock");
  }
  if (
    (input.packages.npm !== undefined && lock.npm === undefined) ||
    (input.packages.pip !== undefined && lock.pip === undefined)
  ) {
    throw new PackageRunnerError(
      502,
      "package resolver lock is missing a requested manager",
      "package_resolution_failed",
    );
  }
  try {
    return { lock, summary: summarizePackageLock(lock, input.packages) };
  } catch (error) {
    throw new PackageRunnerError(502, boundedErrorMessage(error), "package_resolution_failed");
  }
}

function boundResolveLogs(text: string): string {
  const max = 128 * 1024;
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  const bytes = Buffer.from(text, "utf8");
  return bytes.subarray(bytes.length - max).toString("utf8");
}

function summarizeResolverLogs(logs: string): string {
  const relevant = logs
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.includes(RESOLVE_RESULT_PREFIX))
    .slice(-6)
    .join(" | ");
  return relevant.length === 0 ? "" : `: ${relevant.slice(0, 900)}`;
}

function borderedError(error: unknown): string {
  return boundedErrorMessage(error instanceof Error ? error : new Error(String(error)), 500);
}
