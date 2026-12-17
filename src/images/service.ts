import { randomUUID } from "node:crypto";
import { ConfigError } from "../config/load.js";
import type { DeploymentLock } from "../coordinator/deployment-lock.js";
import type { LifecycleActivity } from "../coordinator/lifecycle-activity.js";
import { PACKAGES_RECIPE_VERSION } from "../packages/recipe.js";
import {
  artifactImageRef,
  canonicalJson,
  computeArtifactKey,
  computeLockDigest,
  normalizePackageLock,
  resolveCanonicalBaseIdentity,
  summarizePackageLock,
} from "../packages/specs.js";
import type {
  BuildMode,
  BuildWarning,
  LockEntrySummary,
  PackageLock,
  PackageLockSummary,
  PackagePlan,
} from "../packages/types.js";
import type { AppBuildInspection, AppImageBaseKind, AppImageStatus } from "../registry/index.js";
import { mergeImageMetadata, resolveAppBuild } from "../registry/index.js";
import type { ImageGcReport, ImageUsageReport } from "../runner/image-gc.js";
import { mapToHostPath } from "../runner/names.js";
import { resolveAppPath } from "../runtime/app-path.js";
import { isDigest, legacyV1BaseReference, resolveManifestDigest } from "../runtime/base-image.js";
import {
  BUILD_SPEC_HASH_VERSION,
  boundedErrorMessage,
  computeLegacyBuildSpecHashV1,
  computeLegacyBuildSpecHashV2,
  PACKAGES_BUILD_SPEC_HASH_VERSION,
} from "../runtime/build-spec.js";
import { recordEvent } from "../store/events.js";
import type { SqliteDatabase } from "../store/index.js";
import type {
  ImageBuildInput,
  ImageBuildResult,
  PackagesBuildInput,
  PackagesBuildResult,
  PackagesResolveInput,
  PackagesResolveResult,
  RunnerImageInspect,
  RunnerImagePullResult,
  RunnerImageRecord,
} from "./client.js";
import { ImageClientError } from "./client.js";

export interface ImageServiceOptions {
  db: SqliteDatabase;
  /** Coordinator-visible workspace root used to contain app paths. */
  workspaceRoot: string;
  /** Host path the runner sees for the same workspace. */
  hostWorkspace: string;
  /** Default agent image reference, including an optional digest. */
  defaultImage: string;
  /** Configured shared base reference (`HANSE_AGENT_BASE_IMAGE`), if any. */
  baseImage?: string;
  runner: ImageRunnerClient;
  /** Advisory external deployment lock; builds and rollbacks are destructive. */
  deploymentLock?: DeploymentLock;
  /** Process-local destructive-operation counter; the CLI leaves this unset. */
  lifecycleActivity?: LifecycleActivity;
}

/** Build runners are injected so tests never need Docker or a live runner. */
export interface ImageRunnerClient {
  build(input: ImageBuildInput): Promise<ImageBuildResult>;
  resolvePackages?(input: PackagesResolveInput): Promise<PackagesResolveResult>;
  buildPackages?(input: PackagesBuildInput): Promise<PackagesBuildResult>;
  get(appId: string): Promise<RunnerImageRecord>;
  getBuild(buildId: string): Promise<RunnerImageRecord | undefined>;
  inspect?(reference: string, appId?: string): Promise<RunnerImageInspect>;
  usage?(): Promise<ImageUsageReport>;
  gc?(protectedRefs: string[]): Promise<ImageGcReport>;
  purgeApp?(appId: string): Promise<ImageGcReport>;
  pull?(reference: string, options?: { signal?: AbortSignal }): Promise<RunnerImagePullResult>;
}

/** Every derived image state (D5). */
export type ImageStateName =
  | "current"
  | "restart_required"
  | "rebuild_required"
  | "building"
  | "build_error"
  | "not_ready"
  | "unknown";

export type SelectedImageVerdict = "present" | "missing" | "unknown";

export interface AppImageStatusView {
  appId: string;
  appKey: string;
  status: AppImageStatus;
  imageRef: string | null;
  imageId: string | null;
  buildId: string | null;
  hash: string | null;
  currentHash: string | null;
  baseDigest: string | null;
  builtAt: string | null;
  error: string | null;
  updatedAt: string | null;
  previousImageRef: string | null;
  previousImageBuiltAt: string | null;
  runnerAvailable: boolean;
  buildConfigured: boolean;
  state: ImageStateName;
  running: boolean;
  usableImageRef: string | null;
  targetImageId: string | null;
  appliedImageId: string | null;
  hashVersion: number | null;
  currentBaseDigest: string | null;
  baseKind: AppImageBaseKind | null;
  baseRef: string | null;
  baseDrift: boolean | null;
  hashDrift: boolean | null;
  blocked: boolean;
  selectedImage: SelectedImageVerdict | null;
  imageBuildId: string | null;
  latestBuildImageId: string | null;
  mode: BuildMode;
  warnings: BuildWarning[];
  packages: PackagePlan | null;
  lock: { digest: string; summary: PackageLockSummary | null } | null;
  artifact: { key: string; ref: string; sharedBy: number; reused: boolean } | null;
  pendingLock: {
    digest: string;
    summary: PackageLockSummary | null;
    checkedAt: string | null;
  } | null;
  driftReasons: ("manifest" | "base" | "packages" | "recipe" | "dockerfile")[];
  stages: {
    id: "inputs" | "resolve" | "build" | "validate" | "apply";
    state: "done" | "active" | "pending" | "failed";
    detail: string;
  }[];
}

/** Shared image view exported for the HTTP route and the manager preflight. */
export type ImageStateView = AppImageStatusView;

export interface AppImageRollbackResult {
  appId: string;
  appKey: string;
  status: AppImageStatus;
  imageRef: string | null;
  previousImageRef: string | null;
  builtAt: string | null;
}

/** Result of re-reading one app's manifest/Dockerfile without building. */
export interface AppImageCheckResult {
  appId: string;
  appKey: string;
  status: AppImageStatus;
  imageRef: string | null;
  imageHash: string | null;
  buildConfigured: boolean;
  state: ImageStateName;
  notice: string;
  tone: "success" | "error";
}

export interface AppImageLogsView {
  appId: string;
  buildId: string | null;
  status: AppImageStatus;
  logs: string;
  runnerAvailable: boolean;
}

export interface AppImageHistoryRecordView {
  id: string;
  runnerBuildId: string | null;
  trigger: string;
  reason: string | null;
  mode: "dockerfile" | "packages";
  status: "building" | "ready" | "failed" | "cancelled";
  result: "built" | "reused" | "failed" | null;
  artifactKey: string | null;
  imageRef: string | null;
  imageId: string | null;
  baseDigest: string | null;
  lockDigest: string | null;
  error: string | null;
  logBytes: number;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface AppImageHistoryView {
  appId: string;
  records: AppImageHistoryRecordView[];
}

export type ImagePullOutcome = "changed" | "unchanged" | "skipped" | "failed";

export interface ImagePullAttemptReport {
  reference: string;
  outcome: ImagePullOutcome;
  previousImageId: string | null;
  imageId: string | null;
  digest: string | null;
  changed: boolean;
  reason?: string;
  error?: string;
}

export interface ImagePullReport {
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  attempts: ImagePullAttemptReport[];
  truncated: boolean;
}

/** Typed image-service failure; the HTTP layer maps `status`/`code` directly. */
export class ImageServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = "ImageServiceError";
    this.status = status;
    this.code = code;
  }
}

/** A build-configured application has no usable image for a cold start. HTTP 409. */
export class ImageNotReadyError extends Error {
  readonly status = 409;
  readonly code = "image_not_ready";
  readonly appId: string;
  readonly imageStatus: AppImageStatus;
  readonly buildConfigured: boolean;
  readonly state: ImageStateName;

  constructor(view: ImageStateView) {
    super(`application image is not ready (${view.state})`);
    this.name = "ImageNotReadyError";
    this.appId = view.appId;
    this.imageStatus = view.status;
    this.buildConfigured = view.buildConfigured;
    this.state = view.state;
  }
}

/** A default-image application's image is unavailable locally. HTTP 503. */
export class DefaultImageUnavailableError extends Error {
  readonly status = 503;
  readonly code = "default_image_unavailable";
  readonly appId: string;
  readonly state: ImageStateName;

  constructor(view: ImageStateView) {
    super("the default agent image is unavailable");
    this.name = "DefaultImageUnavailableError";
    this.appId = view.appId;
    this.state = view.state;
  }
}

export interface DeriveImageStateInput {
  buildConfigured: boolean;
  imageStatus: AppImageStatus;
  inspectionError: boolean;
  buildActive: boolean;
  usableImageRef: string | null;
  selectedImage: SelectedImageVerdict | null;
  baseDrift: boolean | null;
  hashDrift: boolean | null;
  appliedImageId: string | null;
  targetImageId: string | null;
  running: boolean;
}

export interface DerivedImageState {
  state: ImageStateName;
  baseDrift: boolean | null;
  hashDrift: boolean | null;
  blocked: boolean;
}

/** The single D5 state derivation used by the view, typed errors, and the manager. */
export function deriveImageState(input: DeriveImageStateInput): DerivedImageState {
  const blocked = (state: ImageStateName): boolean =>
    input.buildConfigured &&
    input.usableImageRef === null &&
    (state === "not_ready" || state === "building" || state === "build_error");

  if (!input.buildConfigured) {
    let state: ImageStateName;
    if (input.running) {
      if (input.appliedImageId !== null && input.targetImageId !== null) {
        state = input.appliedImageId === input.targetImageId ? "current" : "restart_required";
      } else {
        state = "unknown";
      }
    } else {
      state = input.targetImageId !== null ? "current" : "unknown";
    }
    return {
      state,
      baseDrift: null,
      hashDrift: null,
      blocked: blocked(state),
    };
  }

  let state: ImageStateName;
  if (input.buildActive) {
    state = "building";
  } else if (input.imageStatus === "error" || input.inspectionError) {
    state = "build_error";
  } else if (input.usableImageRef === null) {
    state = "not_ready";
  } else if (input.baseDrift === true || input.hashDrift === true) {
    state = "rebuild_required";
  } else if (
    input.running &&
    input.appliedImageId !== null &&
    input.targetImageId !== null &&
    input.appliedImageId !== input.targetImageId
  ) {
    state = "restart_required";
  } else if (
    input.selectedImage === "unknown" ||
    input.baseDrift === null ||
    input.hashDrift === null
  ) {
    state = "unknown";
  } else if (input.targetImageId === null) {
    state = "unknown";
  } else if (input.running && input.appliedImageId === null) {
    state = "unknown";
  } else {
    state = "current";
  }
  return { state, baseDrift: input.baseDrift, hashDrift: input.hashDrift, blocked: blocked(state) };
}

interface AppRow {
  id: string;
  project_id: string;
  app_key: string;
  path: string;
  root_path: string;
  image_ref: string | null;
  image_status: AppImageStatus;
  image_hash: string | null;
  image_base_digest: string | null;
  image_built_at: string | null;
  image_error: string | null;
  build_configured: number;
  image_base_ref: string | null;
  image_base_kind: AppImageBaseKind | null;
  image_hash_version: number;
  image_build_id: string | null;
  image_build_ref: string | null;
  image_build_started_at: string | null;
  image_build_rejected_ref: string | null;
  build_mode: BuildMode | null;
  image_warnings: string | null;
  image_artifact_key: string | null;
  image_lock_digest: string | null;
  image_pending_lock_digest: string | null;
  image_pending_lock: string | null;
  image_pending_lock_checked_at: string | null;
  image_base_identity_kind: "manifest" | "image" | null;
  image_base_identity_value: string | null;
  image_base_image_id: string | null;
  instance_state: string | null;
  applied_image_id: string | null;
  deleting: number;
  project_deleting: number;
}

interface AppImageVersionRow {
  image_ref: string;
  image_id: string | null;
  spec_hash: string | null;
  base_digest: string | null;
  base_ref: string | null;
  base_kind: AppImageBaseKind | null;
  hash_version: number;
  built_at: string | null;
  created_at: string;
  artifact_key: string | null;
  build_mode: BuildMode | null;
  base_identity_kind: "manifest" | "image" | null;
  base_identity_value: string | null;
  base_image_id: string | null;
}

interface ImageArtifactRow {
  artifact_key: string;
  recipe_version: string;
  image_ref: string;
  image_id: string;
  base_identity_kind: "manifest" | "image";
  base_identity_value: string;
  base_image_id: string;
  base_ref: string;
  base_digest: string | null;
  lock_digest: string;
  lock_json: string;
  resolved_json: string;
  built_at: string;
  validated_at: string;
  origin_app_id: string | null;
  created_at: string;
}

interface ImageBuildHistoryRow {
  id: string;
  app_id: string;
  runner_build_id: string | null;
  trigger: string;
  reason: string | null;
  mode: "dockerfile" | "packages";
  status: "building" | "ready" | "failed" | "cancelled";
  result: "built" | "reused" | "failed" | null;
  artifact_key: string | null;
  recipe_version: string | null;
  spec_hash: string | null;
  hash_version: number | null;
  image_ref: string | null;
  image_id: string | null;
  base_digest: string | null;
  base_identity_kind: "manifest" | "image" | null;
  base_identity_value: string | null;
  base_image_id: string | null;
  base_ref: string | null;
  lock_digest: string | null;
  lock_json: string | null;
  resolved_json: string | null;
  error: string | null;
  log: string;
  started_at: string;
  finished_at: string | null;
  created_at: string;
}

interface BuildMeta {
  appId: string;
  specHash: string;
  baseKind: AppImageBaseKind;
  baseRef: string | null;
  buildMode?: "dockerfile" | "packages";
  historyId?: string;
}

interface ResolvedBuild {
  appDir: string;
  hostAppDir: string;
  dockerfile: string;
  buildArgs: Record<string, string>;
  specHash: string;
  baseKind: AppImageBaseKind;
  baseRef: string | null;
}

interface IdentityCacheEntry extends RunnerImageInspect {
  expiresAt: number;
}

interface Derivation {
  state: ImageStateName;
  running: boolean;
  appliedImageId: string | null;
  targetImageId: string | null;
  usableImageRef: string | null;
  selectedImage: SelectedImageVerdict | null;
  currentBaseDigest: string | null;
  hashVersion: number | null;
  baseDrift: boolean | null;
  hashDrift: boolean | null;
  blocked: boolean;
}

const MAX_LOG_BYTES = 64 * 1024;
const MAX_PULL_ATTEMPTS = 16;
const MAX_PULL_AUDIT_APPS = 500;
const IDENTITY_CACHE_TTL_MS = 60_000;
const BUILD_REACHABLE_GRACE_MS = 60_000;
const BUILD_UNREACHABLE_TIMEOUT_MS = 30 * 60 * 1_000;
const LOST_BUILD_MESSAGE = "build state was lost; retry the image build";
const MISMATCH_MESSAGE = "image build target mismatch; retry the build";

/**
 * Human-triggered app image builds.
 *
 * The service is the only place the coordinator turns a registered app into a runner build request:
 * it re-reads the live manifest/Dockerfile (never a stale DB snapshot), enforces one in-flight build
 * per app, proxies status/logs, persists durable build identity, and derives the shared image state.
 */
export class ImageService {
  readonly #db: SqliteDatabase;
  readonly #workspaceRoot: string;
  readonly #hostWorkspace: string;
  readonly #defaultImage: string;
  readonly #baseImage: string | undefined;
  readonly #runner: ImageRunnerClient;
  readonly #deploymentLock: DeploymentLock | undefined;
  readonly #lifecycleActivity: LifecycleActivity | undefined;
  readonly #active = new Map<string, string>();
  readonly #builds = new Map<string, BuildMeta>();
  readonly #deleting = new Set<string>();
  readonly #identities = new Map<string, IdentityCacheEntry>();

  constructor(options: ImageServiceOptions) {
    this.#db = options.db;
    this.#workspaceRoot = options.workspaceRoot;
    this.#hostWorkspace = options.hostWorkspace;
    this.#defaultImage = options.defaultImage;
    this.#baseImage = normalizeOptional(options.baseImage ?? process.env.HANSE_AGENT_BASE_IMAGE);
    this.#runner = options.runner;
    this.#deploymentLock = options.deploymentLock;
    this.#lifecycleActivity = options.lifecycleActivity;
  }

  /** Start one human-requested build. Never triggered by file changes or registration. */
  async build(appId: string, appKey?: string): Promise<ImageBuildResult> {
    const app = this.#getApp(appId);
    if (appKey !== undefined && app.app_key !== appKey) {
      throw new ImageServiceError(404, "application not found", "not_found");
    }
    if (this.#deleting.has(appId) || app.deleting === 1 || app.project_deleting === 1) {
      throw new ImageServiceError(
        409,
        "the application is being deleted; image builds are disabled",
        "deletion_pending",
      );
    }
    if (this.#active.has(appId) || app.image_build_id !== null || app.image_status === "building") {
      throw new ImageServiceError(
        409,
        "an image build is already running for this app",
        "build_in_progress",
      );
    }
    const end = this.#beginLifecycle("image_build");
    try {
      this.#assertDeploymentUnlocked("image_build");
      const inspection = this.#inspect(app);
      if (inspection.status === "error") {
        this.#persistBuildConfigFailure(app, inspection);
        throw new ImageServiceError(
          inspection.baseErrorCode === null || inspection.baseErrorCode === undefined ? 409 : 400,
          `application image configuration is invalid: ${inspection.error ?? "unknown error"}`,
          inspection.baseErrorCode ?? "invalid_build",
        );
      }
      if (inspection.mode === "packages") {
        return await this.#buildPackages(app, inspection);
      }
      const spec = this.#resolveBuild(app, inspection);

      this.#active.set(appId, "pending");
      let result: ImageBuildResult;
      try {
        result = await this.#runner.build({
          appId: app.id,
          appDir: spec.hostAppDir,
          dockerfile: spec.dockerfile,
          baseImage: spec.baseRef ?? this.#defaultImage,
          buildArgs: spec.buildArgs,
          specHash: spec.specHash,
          baseKind: spec.baseKind,
          hashVersion: BUILD_SPEC_HASH_VERSION,
        });
      } catch (error) {
        this.#active.delete(appId);
        throw this.#runnerFailure(error);
      }

      this.#active.set(appId, result.buildId);
      this.#builds.set(result.buildId, {
        appId,
        specHash: spec.specHash,
        baseKind: spec.baseKind,
        baseRef: spec.baseRef,
      });
      this.#db
        .prepare(
          `UPDATE apps SET
             image_status = 'building', image_error = NULL, build_configured = 1,
             image_build_id = @build_id, image_build_ref = @build_ref,
             image_build_started_at = @started_at, image_build_rejected_ref = NULL
           WHERE id = @id`,
        )
        .run({
          id: appId,
          build_id: result.buildId,
          build_ref: result.targetRef ?? null,
          started_at: new Date().toISOString(),
        });
      this.invalidateCache();
      return result;
    } finally {
      end();
    }
  }

  async #buildPackages(app: AppRow, inspection: AppBuildInspection): Promise<ImageBuildResult> {
    const resolvePackages = this.#runner.resolvePackages;
    const buildPackages = this.#runner.buildPackages;
    if (resolvePackages === undefined || buildPackages === undefined) {
      throw new ImageServiceError(
        503,
        "package image builds are not available on this runner (API 5 required)",
        "packages_unavailable",
      );
    }
    const packages = inspection.packages ?? {};
    if ((packages.npm?.length ?? 0) + (packages.pip?.length ?? 0) === 0) {
      throw new ImageServiceError(
        409,
        "application has no package requirements",
        "not_build_configured",
      );
    }
    this.#persistPackagesInspection(app, inspection);
    this.invalidateCache();
    const currentBase = await this.#currentBaseIdentity();
    const repair = await this.#packagesRepair(app, inspection, currentBase);

    let lock: PackageLock;
    let lockDigest: string;
    let artifactKey: string;
    let recipeVersion: string = PACKAGES_RECIPE_VERSION;
    let baseForBuild: {
      kind: "manifest" | "image";
      value: string;
      imageId: string;
      ref: string;
      digest: string | null;
    };
    let existingArtifact: ImageArtifactRow | undefined;

    if (repair !== null) {
      lock = repair.lock;
      lockDigest = repair.artifact.lock_digest;
      artifactKey = repair.artifact.artifact_key;
      recipeVersion = repair.artifact.recipe_version;
      baseForBuild = {
        kind: repair.artifact.base_identity_kind,
        value: repair.artifact.base_identity_value,
        imageId: repair.artifact.base_image_id,
        ref: repair.artifact.base_ref,
        digest: repair.artifact.base_digest,
      };
    } else {
      let resolved: PackagesResolveResult;
      try {
        resolved = await resolvePackages.call(this.#runner, {
          baseImage: this.#defaultImage,
          baseImageId: currentBase.imageId,
          baseIdentityKind: currentBase.kind,
          baseIdentityValue: currentBase.value,
          recipeVersion,
          packages,
        });
      } catch (error) {
        this.#recordFailedPackageBuild(app, error);
        throw this.#runnerFailure(error);
      }
      try {
        lock = normalizePackageLock(resolved.lock);
      } catch (error) {
        throw new ImageServiceError(502, boundedErrorMessage(error), "invalid_package_lock");
      }
      lockDigest = computeLockDigest(lock);
      artifactKey = computeArtifactKey({
        recipeVersion,
        baseIdentityKind: currentBase.kind,
        baseIdentityValue: currentBase.value,
        lockDigest,
      });
      baseForBuild = {
        kind: currentBase.kind,
        value: currentBase.value,
        imageId: currentBase.imageId,
        ref: this.#defaultImage,
        digest: currentBase.digest,
      };
      existingArtifact = this.#artifactByKey(artifactKey);
    }

    if (existingArtifact !== undefined) {
      const inspected = await this.#inspectReference(existingArtifact.image_ref, app.id);
      if (inspected?.found === true && inspected.imageId === existingArtifact.image_id) {
        this.#attachPackagesArtifact(app, existingArtifact, inspection, {
          reason: repair === null ? "reuse" : "stored-lock repair",
          result: "reused",
        });
        return {
          buildId: "",
          appId: app.id,
          status: "building",
          targetRef: existingArtifact.image_ref,
        };
      }
      // Missing/mismatched local artifact: replay its stored lock/base identity to recreate it.
      const storedLock = parseLockJson(existingArtifact.lock_json);
      if (storedLock === null) {
        throw new ImageServiceError(
          409,
          "stored package artifact lock is invalid",
          "invalid_package_lock",
        );
      }
      lock = storedLock;
      lockDigest = existingArtifact.lock_digest;
      artifactKey = existingArtifact.artifact_key;
      recipeVersion = existingArtifact.recipe_version;
      baseForBuild = {
        kind: existingArtifact.base_identity_kind,
        value: existingArtifact.base_identity_value,
        imageId: existingArtifact.base_image_id,
        ref: existingArtifact.base_ref,
        digest: existingArtifact.base_digest,
      };
    }

    const inFlight = this.#db
      .prepare(
        `SELECT runner_build_id FROM image_build_records
         WHERE artifact_key = ? AND status = 'building' AND runner_build_id IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(artifactKey) as { runner_build_id: string } | undefined;
    if (inFlight !== undefined && inFlight.runner_build_id.length > 0) {
      this.#markAppPackagesBuilding(app, inspection, inFlight.runner_build_id, artifactKey);
      this.#insertHistory({
        appId: app.id,
        runnerBuildId: inFlight.runner_build_id,
        reason: "coalesced",
        mode: "packages",
        status: "building",
        result: "reused",
        artifactKey,
        recipeVersion,
        specHash: inspection.specHash,
        hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
        imageRef: artifactImageRef(artifactKey),
        baseDigest: baseForBuild.kind === "manifest" ? baseForBuild.value : null,
        baseIdentityKind: baseForBuild.kind,
        baseIdentityValue: baseForBuild.value,
        baseImageId: baseForBuild.imageId,
        baseRef: baseForBuild.ref,
        lockDigest,
        lock,
        summary: summarizePackageLock(lock, packages),
        startedAt: new Date().toISOString(),
      });
      this.#active.set(app.id, inFlight.runner_build_id);
      return {
        buildId: inFlight.runner_build_id,
        appId: app.id,
        status: "building",
        targetRef: artifactImageRef(artifactKey),
      };
    }

    const input: PackagesBuildInput = {
      artifactKey,
      recipeVersion,
      baseImage: baseForBuild.ref,
      baseImageId: baseForBuild.imageId,
      baseIdentityKind: baseForBuild.kind,
      baseIdentityValue: baseForBuild.value,
      lock,
    };
    let result: PackagesBuildResult;
    try {
      result = await buildPackages.call(this.#runner, input);
    } catch (error) {
      this.#recordFailedPackageBuild(app, error);
      throw this.#runnerFailure(error);
    }
    this.#active.set(app.id, result.buildId);
    const historyId = this.#insertHistory({
      appId: app.id,
      runnerBuildId: result.buildId,
      reason:
        repair !== null
          ? "stored-lock repair"
          : existingArtifact !== undefined
            ? "artifact replay"
            : "build",
      mode: "packages",
      status: "building",
      result: "built",
      artifactKey,
      recipeVersion,
      specHash: inspection.specHash,
      hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
      imageRef: result.targetRef,
      baseDigest: baseForBuild.kind === "manifest" ? baseForBuild.value : null,
      baseIdentityKind: baseForBuild.kind,
      baseIdentityValue: baseForBuild.value,
      baseImageId: baseForBuild.imageId,
      baseRef: baseForBuild.ref,
      lockDigest,
      lock,
      summary: summarizePackageLock(lock, packages),
      startedAt: new Date().toISOString(),
    });
    this.#markAppPackagesBuilding(app, inspection, result.buildId, artifactKey);
    this.#builds.set(result.buildId, {
      appId: app.id,
      specHash: inspection.specHash ?? "",
      baseKind: "default",
      baseRef: baseForBuild.ref,
      buildMode: "packages",
      historyId,
    });
    this.#persistBuildConfigWarnings(app.id, inspection);
    return { ...result, appId: app.id };
  }

  #persistPackagesInspection(app: AppRow, inspection: AppBuildInspection): void {
    this.#db
      .prepare(
        `UPDATE apps SET build_mode = @mode, image_warnings = @warnings,
           build_configured = 1 WHERE id = @id`,
      )
      .run({
        id: app.id,
        mode: inspection.mode,
        warnings: encodeWarnings(inspection.warnings ?? []),
      });
  }

  #persistBuildConfigWarnings(appId: string, inspection: AppBuildInspection): void {
    this.#db
      .prepare(
        `UPDATE apps SET build_mode = @mode, image_warnings = @warnings, build_configured = 1
         WHERE id = @id`,
      )
      .run({
        id: appId,
        mode: inspection.mode,
        warnings: encodeWarnings(inspection.warnings ?? []),
      });
  }

  #markAppPackagesBuilding(
    app: AppRow,
    inspection: AppBuildInspection,
    buildId: string,
    artifactKey: string,
  ): void {
    const startedAt = new Date().toISOString();
    this.#db
      .prepare(
        `UPDATE apps SET
           image_status = 'building', image_error = NULL, build_configured = 1,
           build_mode = 'packages', image_warnings = @warnings,
           image_build_id = @build_id, image_build_ref = @build_ref,
           image_build_started_at = @started_at, image_build_rejected_ref = NULL,
           image_artifact_key = @artifact_key
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        build_id: buildId,
        build_ref: artifactImageRef(artifactKey),
        started_at: startedAt,
        artifact_key: artifactKey,
        warnings: encodeWarnings(inspection.warnings ?? []),
      });
  }

  async #currentBaseIdentity(): Promise<{
    kind: "manifest" | "image";
    value: string;
    imageId: string;
    digest: string | null;
  }> {
    const inspected = await this.#inspectReference(this.#defaultImage);
    if (inspected === undefined || !inspected.found) {
      throw new ImageServiceError(
        409,
        "default agent image identity is unavailable",
        "base_identity_unknown",
      );
    }
    const identity = resolveCanonicalBaseIdentity({
      imageId: inspected.imageId,
      repoDigests: inspected.repoDigests,
      resolvedDigest: inspected.resolvedDigest,
      reference: this.#defaultImage,
    });
    if (identity === null) {
      throw new ImageServiceError(
        409,
        "default agent image identity is unavailable",
        "base_identity_unknown",
      );
    }
    return identity;
  }

  async #packagesRepair(
    app: AppRow,
    inspection: AppBuildInspection,
    currentBase: { kind: "manifest" | "image"; value: string },
  ): Promise<{ artifact: ImageArtifactRow; lock: PackageLock } | null> {
    if (app.image_ref === null || app.image_pending_lock_digest !== null) return null;
    const version = this.#versionByRef(app.id, app.image_ref);
    if (version === undefined || version.build_mode !== "packages") return null;
    if (version.artifact_key === null || version.spec_hash !== inspection.specHash) return null;
    const artifact = this.#artifactByKey(version.artifact_key);
    if (artifact === undefined) return null;
    if (
      artifact.base_identity_kind !== currentBase.kind ||
      artifact.base_identity_value !== currentBase.value
    ) {
      return null;
    }
    const inspected = await this.#inspectReference(artifact.image_ref, app.id);
    const missing =
      inspected === undefined ||
      !inspected.found ||
      (artifact.image_id.length > 0 && inspected.imageId !== artifact.image_id);
    if (!missing) return null;
    const lock = parseLockJson(artifact.lock_json);
    if (lock === null) return null;
    return { artifact, lock };
  }

  #attachPackagesArtifact(
    app: AppRow,
    artifact: ImageArtifactRow,
    inspection: AppBuildInspection,
    meta: { reason: string; result: "built" | "reused"; specHash?: string | null },
  ): void {
    const now = new Date().toISOString();
    const specHash = meta.specHash ?? inspection.specHash ?? app.image_hash;
    const warnings = encodeWarnings(inspection.warnings ?? []);
    const version = {
      imageRef: artifact.image_ref,
      imageId: artifact.image_id,
      specHash,
      baseDigest: artifact.base_digest,
      baseRef: artifact.base_ref,
      baseKind: "default" as const,
      hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
      builtAt: artifact.validated_at,
      artifactKey: artifact.artifact_key,
      buildMode: "packages" as const,
      baseIdentityKind: artifact.base_identity_kind,
      baseIdentityValue: artifact.base_identity_value,
      baseImageId: artifact.base_image_id,
    };
    this.#db
      .prepare(
        `UPDATE apps SET
           image_status = 'ready', image_ref = @image_ref, image_hash = @image_hash,
           image_base_ref = @image_base_ref, image_base_kind = 'default',
           image_base_digest = @image_base_digest, image_hash_version = @image_hash_version,
           image_built_at = @image_built_at, image_error = NULL, build_configured = 1,
           build_mode = 'packages', image_warnings = @warnings,
           image_artifact_key = @artifact_key, image_lock_digest = @lock_digest,
           image_pending_lock_digest = NULL, image_pending_lock = NULL,
           image_pending_lock_checked_at = NULL,
           image_base_identity_kind = @identity_kind, image_base_identity_value = @identity_value,
           image_base_image_id = @base_image_id,
           image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL,
           image_build_rejected_ref = NULL
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        image_ref: artifact.image_ref,
        image_hash: specHash,
        image_base_ref: artifact.base_ref,
        image_base_digest: artifact.base_digest,
        image_hash_version: PACKAGES_BUILD_SPEC_HASH_VERSION,
        image_built_at: artifact.validated_at,
        warnings,
        artifact_key: artifact.artifact_key,
        lock_digest: artifact.lock_digest,
        identity_kind: artifact.base_identity_kind,
        identity_value: artifact.base_identity_value,
        base_image_id: artifact.base_image_id,
      });
    this.#recordPackagesVersion(app.id, version);
    const existingHistory = this.#db
      .prepare(
        `SELECT id FROM image_build_records
         WHERE app_id = ? AND artifact_key = ? AND status = 'building'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(app.id, artifact.artifact_key) as { id: string } | undefined;
    if (existingHistory === undefined) {
      const started = new Date(now);
      this.#insertHistory({
        appId: app.id,
        runnerBuildId: null,
        reason: meta.reason,
        mode: "packages",
        status: "ready",
        result: meta.result,
        artifactKey: artifact.artifact_key,
        recipeVersion: artifact.recipe_version,
        specHash,
        hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
        imageRef: artifact.image_ref,
        imageId: artifact.image_id,
        baseDigest: artifact.base_digest,
        baseIdentityKind: artifact.base_identity_kind,
        baseIdentityValue: artifact.base_identity_value,
        baseImageId: artifact.base_image_id,
        baseRef: artifact.base_ref,
        lockDigest: artifact.lock_digest,
        lock: parseLockJson(artifact.lock_json),
        summary: parseSummary(artifact.resolved_json),
        startedAt: started.toISOString(),
        finishedAt: started.toISOString(),
        log: `package artifact ${meta.result}: ${artifact.image_ref}\n`,
      });
    }
    this.invalidateCache();
  }

  #recordFailedPackageBuild(app: AppRow, error: unknown): void {
    this.#insertHistory({
      appId: app.id,
      runnerBuildId: null,
      reason: "resolution failed",
      mode: "packages",
      status: "failed",
      result: "failed",
      artifactKey: null,
      recipeVersion: PACKAGES_RECIPE_VERSION,
      specHash: null,
      hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
      imageRef: null,
      baseDigest: null,
      baseIdentityKind: null,
      baseIdentityValue: null,
      baseImageId: null,
      baseRef: this.#defaultImage,
      lockDigest: null,
      lock: null,
      summary: null,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      error: boundedErrorMessage(error),
      log: `${boundedErrorMessage(error)}\n`,
    });
  }

  #insertHistory(input: {
    appId: string;
    runnerBuildId: string | null;
    reason: string;
    mode: "dockerfile" | "packages";
    status: "building" | "ready" | "failed" | "cancelled";
    result: "built" | "reused" | "failed";
    artifactKey: string | null;
    recipeVersion: string | null;
    specHash: string | null;
    hashVersion: number | null;
    imageRef: string | null;
    imageId?: string | null;
    baseDigest: string | null;
    baseIdentityKind: "manifest" | "image" | null;
    baseIdentityValue: string | null;
    baseImageId: string | null;
    baseRef: string | null;
    lockDigest: string | null;
    lock: PackageLock | null;
    summary: PackageLockSummary | null;
    startedAt: string;
    finishedAt?: string | null;
    error?: string | null;
    log?: string;
  }): string {
    const id = randomUUID();
    this.#db
      .prepare(
        `INSERT INTO image_build_records
           (id, app_id, runner_build_id, trigger, reason, mode, status, result, artifact_key,
            recipe_version, spec_hash, hash_version, image_ref, image_id, base_digest,
            base_identity_kind, base_identity_value, base_image_id, base_ref, lock_digest,
            lock_json, resolved_json, error, log, started_at, finished_at, created_at)
         VALUES
           (@id, @app_id, @runner_build_id, 'human', @reason, @mode, @status, @result, @artifact_key,
            @recipe_version, @spec_hash, @hash_version, @image_ref, @image_id, @base_digest,
            @identity_kind, @identity_value, @base_image_id, @base_ref, @lock_digest,
            @lock_json, @resolved_json, @error, @log, @started_at, @finished_at, @created_at)`,
      )
      .run({
        id,
        app_id: input.appId,
        runner_build_id: input.runnerBuildId,
        reason: input.reason,
        mode: input.mode,
        status: input.status,
        result: input.result,
        artifact_key: input.artifactKey,
        recipe_version: input.recipeVersion,
        spec_hash: input.specHash,
        hash_version: input.hashVersion,
        image_ref: input.imageRef,
        image_id: input.imageId ?? null,
        base_digest: input.baseDigest,
        identity_kind: input.baseIdentityKind,
        identity_value: input.baseIdentityValue,
        base_image_id: input.baseImageId,
        base_ref: input.baseRef,
        lock_digest: input.lockDigest,
        lock_json: input.lock === null ? null : canonicalJson(input.lock),
        resolved_json: input.summary === null ? null : JSON.stringify(input.summary),
        error: input.error ?? null,
        log: boundedHistoryLog(input.log ?? ""),
        started_at: input.startedAt,
        finished_at: input.finishedAt ?? null,
        created_at: new Date().toISOString(),
      });
    this.#pruneHistory(input.appId);
    return id;
  }

  #finishHistory(
    runnerBuildId: string | null,
    appId: string,
    updates: {
      status: "ready" | "failed" | "cancelled";
      result: "built" | "reused" | "failed";
      imageId?: string | null;
      imageRef?: string | null;
      error?: string | null;
      log?: string;
    },
  ): void {
    if (runnerBuildId === null) return;
    this.#db
      .prepare(
        `UPDATE image_build_records SET
           status = @status, result = @result,
           image_id = COALESCE(@image_id, image_id),
           image_ref = COALESCE(@image_ref, image_ref),
           error = @error,
           log = CASE WHEN @log IS NOT NULL AND length(@log) > 0 THEN @log ELSE log END,
           finished_at = @finished_at
         WHERE id = (
           SELECT id FROM image_build_records
           WHERE runner_build_id = @runner_build_id AND app_id = @app_id
           ORDER BY created_at DESC LIMIT 1
         )`,
      )
      .run({
        runner_build_id: runnerBuildId,
        app_id: appId,
        status: updates.status,
        result: updates.result,
        image_id: updates.imageId ?? null,
        image_ref: updates.imageRef ?? null,
        error: updates.error ?? null,
        log: updates.log === undefined ? null : boundedHistoryLog(updates.log),
        finished_at: new Date().toISOString(),
      });
  }

  #recordPackagesVersion(
    appId: string,
    metadata: {
      imageRef: string;
      imageId: string;
      specHash: string | null;
      baseDigest: string | null;
      baseRef: string | null;
      baseKind: "default";
      hashVersion: number;
      builtAt: string;
      artifactKey: string;
      buildMode: "packages";
      baseIdentityKind: "manifest" | "image";
      baseIdentityValue: string;
      baseImageId: string;
    },
  ): void {
    const createdAt = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO app_image_versions
           (app_id, image_ref, image_id, spec_hash, base_digest, base_ref, base_kind,
            hash_version, built_at, created_at, artifact_key, build_mode, base_identity_kind,
            base_identity_value, base_image_id)
         VALUES (@app_id, @image_ref, @image_id, @spec_hash, @base_digest, @base_ref, @base_kind,
           @hash_version, @built_at, @created_at, @artifact_key, @build_mode, @identity_kind,
           @identity_value, @base_image_id)
         ON CONFLICT(app_id, image_ref) DO UPDATE SET
           image_id = excluded.image_id, spec_hash = excluded.spec_hash,
           base_digest = excluded.base_digest, base_ref = excluded.base_ref,
           base_kind = excluded.base_kind, hash_version = excluded.hash_version,
           built_at = excluded.built_at, artifact_key = excluded.artifact_key,
           build_mode = excluded.build_mode, base_identity_kind = excluded.base_identity_kind,
           base_identity_value = excluded.base_identity_value,
           base_image_id = excluded.base_image_id`,
      )
      .run({
        app_id: appId,
        image_ref: metadata.imageRef,
        image_id: metadata.imageId,
        spec_hash: metadata.specHash,
        base_digest: metadata.baseDigest,
        base_ref: metadata.baseRef,
        base_kind: metadata.baseKind,
        hash_version: metadata.hashVersion,
        built_at: metadata.builtAt,
        created_at: createdAt,
        artifact_key: metadata.artifactKey,
        build_mode: metadata.buildMode,
        identity_kind: metadata.baseIdentityKind,
        identity_value: metadata.baseIdentityValue,
        base_image_id: metadata.baseImageId,
      });
    // Same-mode retention plus running refs; old-mode rows are released when the new mode builds.
    this.#db
      .prepare(
        `DELETE FROM app_image_versions
         WHERE app_id = ? AND COALESCE(build_mode, 'dockerfile') <> 'packages'
           AND image_ref NOT IN (
             SELECT image_ref FROM instances WHERE app_id = ? AND state IN ('running','starting')
               AND image_ref IS NOT NULL
           )`,
      )
      .run(appId, appId);
    const keep = new Set(
      (
        this.#db
          .prepare(
            `SELECT image_ref FROM app_image_versions
             WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT 2`,
          )
          .all(appId) as { image_ref: string }[]
      ).map((row) => row.image_ref),
    );
    const running = this.#db
      .prepare(
        "SELECT image_ref FROM instances WHERE app_id = ? AND state IN ('running','starting') AND image_ref IS NOT NULL LIMIT 1",
      )
      .get(appId) as { image_ref: string } | undefined;
    if (running !== undefined) keep.add(running.image_ref);
    if (keep.size === 0) return;
    const refs = [...keep];
    const placeholders = refs.map(() => "?").join(", ");
    this.#db
      .prepare(
        `DELETE FROM app_image_versions WHERE app_id = ? AND image_ref NOT IN (${placeholders})`,
      )
      .run(appId, ...refs);
  }

  /** Refresh the DB from the runner and return the shared state view. */
  async status(appId: string, options: { refresh?: boolean } = {}): Promise<ImageStateView> {
    if (options.refresh === true) {
      this.invalidateCache();
    }
    const app = this.#getApp(appId);
    let latest: RunnerImageRecord | undefined;
    let runnerAvailable = true;
    try {
      latest = await this.#runner.get(appId);
    } catch (error) {
      if (!(error instanceof ImageClientError)) {
        throw error;
      }
      runnerAvailable = false;
    }

    if (this.#findApp(appId) === undefined) {
      const inspection = this.#inspect(app);
      const derivation = await this.#derive(app, inspection);
      return this.#view(app, inspection, {
        latest,
        runnerAvailable,
        derivation,
      });
    }

    let current = app;
    if (app.image_build_id !== null) {
      const adopted = await this.#adoptDurable(app);
      if (adopted !== null) current = adopted;
    } else if (latest !== undefined) {
      const applied = this.#applyLegacyRecord(current, latest);
      if (applied !== null) current = applied;
    }

    current = this.#findApp(appId) ?? current;
    const inspection = this.#inspect(current);
    const derivation = await this.#derive(current, inspection);
    return this.#view(current, inspection, { latest, runnerAvailable, derivation });
  }

  /** Shared state for the manager/HTTP contracts. */
  async imageState(appId: string, options: { refresh?: boolean } = {}): Promise<ImageStateView> {
    return this.status(appId, options);
  }

  /**
   * Resolve one durable in-flight build. Returns true when the durable row was resolved or adopted.
   * Both adoption branches are safe to call repeatedly; a rejected ref is never re-adopted.
   */
  async adoptBuild(appId: string): Promise<boolean> {
    const app = this.#getApp(appId);
    if (app.image_build_id === null) {
      return false;
    }
    return (await this.#adoptDurable(app)) !== null;
  }

  /** Startup adoption pass over every app with a durable in-flight build. Bounded per app. */
  async adoptBuilds(): Promise<void> {
    const rows = this.#db
      .prepare("SELECT id FROM apps WHERE image_build_id IS NOT NULL ORDER BY id")
      .all() as { id: string }[];
    for (const row of rows) {
      try {
        const app = this.#findApp(row.id);
        if (app !== undefined) {
          await this.#adoptDurable(app);
        }
      } catch {
        // One broken build must not abort startup; the next status poll retries that app.
      }
    }
  }

  /** Warm the identity cache for the default, shared base, and every recorded explicit base. */
  async warmCache(): Promise<void> {
    const refs = new Set<string>();
    if (this.#defaultImage.length > 0) refs.add(this.#defaultImage);
    if (this.#baseImage !== undefined) refs.add(this.#baseImage);
    const explicit = this.#db
      .prepare(
        `SELECT DISTINCT image_base_ref FROM apps
         WHERE image_base_kind = 'explicit' AND image_base_ref IS NOT NULL`,
      )
      .all() as { image_base_ref: string }[];
    for (const row of explicit) refs.add(row.image_base_ref);
    for (const reference of refs) {
      try {
        await this.#inspectReference(reference);
      } catch {
        // A missing/uninspectable reference stays unknown and is retried later.
      }
    }
  }

  invalidateCache(): void {
    this.#identities.clear();
  }

  /**
   * Pull the configured default agent image and, when used, the shared base image.
   *
   * Skips digest-pinned, draining, deployment-locked, and critically-full targets; the runner-side
   * guard remains authoritative. Never throws for one reference: the bounded report carries each
   * outcome and the audit rows are written here.
   */
  async pullConfigured(
    options: { signal?: AbortSignal; isDraining?: () => boolean } = {},
  ): Promise<ImagePullReport> {
    const startedMs = Date.now();
    const attempts: ImagePullAttemptReport[] = [];
    let truncated = false;
    const push = (attempt: ImagePullAttemptReport): void => {
      if (attempts.length >= MAX_PULL_ATTEMPTS) {
        truncated = true;
        return;
      }
      attempts.push(attempt);
    };
    const skipped = (reference: string, reason: string): ImagePullAttemptReport => ({
      reference,
      outcome: "skipped",
      previousImageId: null,
      imageId: null,
      digest: null,
      changed: false,
      reason,
    });

    const pull = this.#runner.pull?.bind(this.#runner);
    const usage = this.#runner.usage?.bind(this.#runner);

    let diskCritical = false;
    if (usage !== undefined) {
      try {
        diskCritical = (await usage()).level === "critical";
      } catch {
        diskCritical = false;
      }
    }

    for (const reference of this.#pullReferences()) {
      if (reference.includes("@")) {
        push(skipped(reference, "digest_pinned"));
        continue;
      }
      if (options.isDraining?.() === true) {
        push(skipped(reference, "draining"));
        continue;
      }
      if (this.#deploymentLock?.isActive() === true) {
        push(skipped(reference, "deployment_locked"));
        continue;
      }
      if (diskCritical) {
        push(skipped(reference, "disk_critical"));
        continue;
      }
      if (pull === undefined) {
        push(skipped(reference, "unsupported"));
        continue;
      }

      const previousDigest = await this.#currentDigest(reference);
      let result: RunnerImagePullResult;
      try {
        result = await pull(
          reference,
          options.signal === undefined ? {} : { signal: options.signal },
        );
      } catch (error) {
        const message = boundedErrorMessage(error);
        push({
          reference,
          outcome: "failed",
          previousImageId: null,
          imageId: null,
          digest: null,
          changed: false,
          error: message,
        });
        recordEvent(this.#db, "global", "image.auto_pull", {
          reference,
          previousImageId: null,
          imageId: null,
          digest: null,
          changed: false,
          outcome: "failed",
        });
        continue;
      }

      if (result.skipped) {
        const reason = result.skipReason ?? "skipped";
        push(skipped(result.reference, reason));
        recordEvent(this.#db, "global", "image.auto_pull", {
          reference: result.reference,
          previousImageId: null,
          imageId: null,
          digest: null,
          changed: false,
          outcome: "skipped",
          reason,
        });
        continue;
      }

      this.invalidateCache();
      const outcome: ImagePullOutcome = result.changed ? "changed" : "unchanged";
      push({
        reference: result.reference,
        outcome,
        previousImageId: result.previousImageId,
        imageId: result.imageId,
        digest: result.digest,
        changed: result.changed,
      });
      recordEvent(this.#db, "global", "image.auto_pull", {
        reference: result.reference,
        previousImageId: result.previousImageId,
        imageId: result.imageId,
        digest: result.digest,
        changed: result.changed,
        outcome,
      });
      if (result.changed) {
        this.#auditPullChange(result, reference, previousDigest);
      }
    }

    const finishedMs = Date.now();
    return {
      ok: attempts.every((attempt) => attempt.outcome !== "failed"),
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: new Date(finishedMs).toISOString(),
      durationMs: Math.max(0, finishedMs - startedMs),
      attempts,
      truncated,
    };
  }

  #pullReferences(): string[] {
    const references = new Set<string>();
    if (this.#defaultImage.length > 0) references.add(this.#defaultImage);
    if (this.#baseImage !== undefined) {
      const used = this.#db
        .prepare(
          `SELECT 1 AS used FROM apps a
           JOIN projects p ON p.id = a.project_id
           WHERE (a.image_base_kind = 'base' OR a.image_base_ref = @base)
             AND a.deleting = 0 AND p.deleting = 0
           LIMIT 1`,
        )
        .get({ base: this.#baseImage });
      if (used !== undefined) references.add(this.#baseImage);
    }
    return [...references];
  }

  #auditPullChange(
    result: RunnerImagePullResult,
    reference: string,
    previousDigest: string | null,
  ): void {
    const isDefault = reference === this.#defaultImage;
    const isBase = reference === this.#baseImage;
    if (isDefault) {
      const apps = this.#db
        .prepare(
          `SELECT a.id FROM apps a
           JOIN projects p ON p.id = a.project_id
           WHERE a.build_configured = 0 AND a.deleting = 0 AND p.deleting = 0
           ORDER BY a.id LIMIT @limit`,
        )
        .all({ limit: MAX_PULL_AUDIT_APPS }) as { id: string }[];
      for (const app of apps) {
        recordEvent(this.#db, app.id, "app.auto_pulled", {
          appId: app.id,
          reference,
          previousImageId: result.previousImageId,
          imageId: result.imageId,
          digest: result.digest,
        });
      }
    }
    const kind = isDefault ? "default" : isBase ? "base" : null;
    if (kind === null || result.digest === null) return;
    const apps = this.#db
      .prepare(
        `SELECT a.id, a.image_base_digest FROM apps a
         JOIN projects p ON p.id = a.project_id
         WHERE a.build_configured = 1 AND a.image_base_kind = @kind
           AND a.image_base_digest IS NOT NULL
           AND a.deleting = 0 AND p.deleting = 0
         ORDER BY a.id LIMIT @limit`,
      )
      .all({ kind, limit: MAX_PULL_AUDIT_APPS }) as {
      id: string;
      image_base_digest: string;
    }[];
    for (const app of apps) {
      if (app.image_base_digest === result.digest) continue;
      if (previousDigest !== null && app.image_base_digest !== previousDigest) continue;
      recordEvent(this.#db, app.id, "app.rebuild_required", {
        appId: app.id,
        reference,
        previousDigest: app.image_base_digest,
        digest: result.digest,
      });
    }
  }

  /**
   * Re-read the live manifest/Dockerfile and persist the merged image metadata.
   *
   * This is the explicit human check used when an app has no build declared in the DB yet. It never
   * builds, starts, or restarts anything; a detected build still needs an explicit build and restart.
   */
  async check(appId: string, appKey?: string): Promise<AppImageCheckResult> {
    const app = this.#getApp(appId);
    if (appKey !== undefined && app.app_key !== appKey) {
      throw new ImageServiceError(404, "application not found", "not_found");
    }
    if (this.#deleting.has(appId) || app.deleting === 1 || app.project_deleting === 1) {
      throw new ImageServiceError(
        409,
        "the application is being deleted; image checks are disabled",
        "deletion_pending",
      );
    }
    if (this.#active.has(appId) || app.image_build_id !== null || app.image_status === "building") {
      throw new ImageServiceError(
        409,
        "an image build is already running for this app",
        "build_in_progress",
      );
    }

    const inspection = this.#inspect(app);
    if (inspection.mode === "packages") {
      return await this.#checkPackages(app, inspection);
    }
    const merged = mergeImageMetadata(app, inspection);
    const buildConfigured = inspectionBuildConfigured(inspection);
    this.#db
      .prepare(
        `UPDATE apps SET
           image_status = @image_status,
           image_ref = @image_ref,
           image_hash = @image_hash,
           image_base_digest = @image_base_digest,
           image_built_at = @image_built_at,
           image_error = @image_error,
           build_configured = @build_configured,
           image_base_ref = @image_base_ref,
           image_base_kind = @image_base_kind,
           image_hash_version = @image_hash_version,
           image_build_rejected_ref = @image_build_rejected_ref
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        image_status: merged.imageStatus,
        image_ref: merged.imageRef,
        image_hash: merged.imageHash,
        image_base_digest: merged.imageBaseDigest,
        image_built_at: merged.imageBuiltAt,
        image_error: merged.imageError,
        build_configured: buildConfigured ? 1 : 0,
        image_base_ref: merged.imageBaseRef,
        image_base_kind: merged.imageBaseKind,
        image_hash_version: merged.imageHashVersion,
        image_build_rejected_ref: merged.imageBuildRejectedRef,
      });
    this.invalidateCache();

    const updated = this.#getApp(appId);
    const derivation = await this.#derive(updated, inspection);
    return {
      appId: updated.id,
      appKey: updated.app_key,
      status: updated.image_status,
      imageRef: updated.image_ref,
      imageHash: updated.image_hash,
      buildConfigured,
      state: derivation.state,
      ...checkNotice(inspection, updated),
    };
  }

  async #checkPackages(app: AppRow, inspection: AppBuildInspection): Promise<AppImageCheckResult> {
    const baseResult = {
      appId: app.id,
      appKey: app.app_key,
      status: app.image_status,
      imageRef: app.image_ref,
      imageHash: app.image_hash,
      buildConfigured: app.build_configured === 1,
    };
    if (inspection.status === "error") {
      const derivation = await this.#derive(app, inspection);
      return {
        ...baseResult,
        state: derivation.state,
        notice: inspection.error ?? "package build configuration is invalid",
        tone: "error",
      };
    }
    const packages = inspection.packages ?? {};
    const resolvePackages = this.#runner.resolvePackages;
    if (resolvePackages === undefined) {
      const derivation = await this.#derive(app, inspection);
      return {
        ...baseResult,
        state: derivation.state,
        notice: "package resolution is not available on this runner (API 5 required)",
        tone: "error",
      };
    }
    try {
      const base = await this.#currentBaseIdentity();
      const resolved = await resolvePackages.call(this.#runner, {
        baseImage: this.#defaultImage,
        baseImageId: base.imageId,
        baseIdentityKind: base.kind,
        baseIdentityValue: base.value,
        recipeVersion: PACKAGES_RECIPE_VERSION,
        packages,
      });
      const lock = normalizePackageLock(resolved.lock);
      const digest = computeLockDigest(lock);
      const artifact =
        app.image_artifact_key === null ? undefined : this.#artifactByKey(app.image_artifact_key);
      const currentDigest = app.image_lock_digest ?? artifact?.lock_digest ?? null;
      const now = new Date().toISOString();
      const warnings = encodeWarnings(inspection.warnings ?? []);
      if (currentDigest !== null && currentDigest !== digest) {
        this.#db
          .prepare(
            `UPDATE apps SET build_mode = 'packages', image_warnings = @warnings,
               build_configured = 1, image_pending_lock_digest = @digest,
               image_pending_lock = @lock, image_pending_lock_checked_at = @checked,
               image_status = CASE WHEN image_ref IS NOT NULL THEN 'stale' ELSE image_status END
             WHERE id = @id`,
          )
          .run({
            id: app.id,
            warnings,
            digest,
            lock: canonicalJson(lock),
            checked: now,
          });
        this.invalidateCache();
        const updated = this.#getApp(app.id);
        const derivation = await this.#derive(updated, inspection);
        return {
          ...baseResult,
          status: updated.image_status,
          imageRef: updated.image_ref,
          imageHash: updated.image_hash,
          state: derivation.state,
          notice: "Package lock update available.",
          tone: "success",
        };
      }
      this.#db
        .prepare(
          `UPDATE apps SET build_mode = 'packages', image_warnings = @warnings,
             build_configured = 1, image_pending_lock_digest = NULL,
             image_pending_lock = NULL, image_pending_lock_checked_at = NULL
           WHERE id = @id`,
        )
        .run({ id: app.id, warnings });
      this.invalidateCache();
      const updated = this.#getApp(app.id);
      const derivation = await this.#derive(updated, inspection);
      return {
        ...baseResult,
        status: updated.image_status,
        imageRef: updated.image_ref,
        imageHash: updated.image_hash,
        state: derivation.state,
        notice: "Package lock is up to date.",
        tone: "success",
      };
    } catch (error) {
      const derivation = await this.#derive(app, inspection);
      return {
        ...baseResult,
        state: derivation.state,
        notice: boundedErrorMessage(error),
        tone: "error",
      };
    }
  }

  /** Switch the app back to its previous recorded image version. DB-only; the manager owns guards. */
  async rollback(appId: string, appKey?: string): Promise<AppImageRollbackResult> {
    const app = this.#getApp(appId);
    if (appKey !== undefined && app.app_key !== appKey) {
      throw new ImageServiceError(404, "application not found", "not_found");
    }
    if (app.image_ref === null) {
      throw new ImageServiceError(409, "application has no current image to roll back", "no_image");
    }
    const inspection = this.#inspect(app);
    const mode: BuildMode = app.build_mode ?? inspection.mode ?? "dockerfile";
    const previous = this.#previousVersionForMode(app.id, app.image_ref, mode);
    if (previous === undefined) {
      const anyOther = this.#previousVersion(app.id, app.image_ref);
      if (anyOther !== undefined && (anyOther.build_mode ?? "dockerfile") !== mode) {
        throw new ImageServiceError(
          409,
          "rollback across build modes is not allowed",
          "rollback_mode_mismatch",
        );
      }
      throw new ImageServiceError(
        409,
        "no previous image version is available",
        "no_previous_image",
      );
    }
    if (mode === "packages") {
      const artifact =
        previous.artifact_key === null ? undefined : this.#artifactByKey(previous.artifact_key);
      if (artifact === undefined) {
        throw new ImageServiceError(
          409,
          "package artifact metadata is unavailable",
          "artifact_image_missing",
        );
      }
      const inspected = await this.#inspectReference(previous.image_ref, app.id);
      if (
        inspected === undefined ||
        !inspected.found ||
        inspected.imageId !== artifact.image_id ||
        previous.image_id !== artifact.image_id
      ) {
        throw new ImageServiceError(
          409,
          "package artifact image is missing or does not match its validated image id",
          "artifact_image_missing",
        );
      }
      const matches = this.#versionHashMatches(previous, inspection);
      const baseDrift = await this.#versionBaseDrift(previous);
      const status: AppImageStatus = matches === false || baseDrift === true ? "stale" : "ready";
      this.#db
        .prepare(
          `UPDATE apps SET
             image_status = @status, image_ref = @image_ref, image_hash = @image_hash,
             image_base_digest = @image_base_digest, image_base_ref = @image_base_ref,
             image_base_kind = @image_base_kind, image_hash_version = @image_hash_version,
             image_built_at = @image_built_at, image_error = NULL,
             build_mode = 'packages', image_artifact_key = @artifact_key,
             image_lock_digest = @lock_digest, image_pending_lock_digest = NULL,
             image_pending_lock = NULL, image_pending_lock_checked_at = NULL,
             image_base_identity_kind = @identity_kind,
             image_base_identity_value = @identity_value,
             image_base_image_id = @base_image_id,
             image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL,
             image_build_rejected_ref = NULL
           WHERE id = @id`,
        )
        .run({
          id: app.id,
          status,
          image_ref: previous.image_ref,
          image_hash: previous.spec_hash,
          image_base_digest: previous.base_digest,
          image_base_ref: previous.base_ref,
          image_base_kind: previous.base_kind,
          image_hash_version: previous.hash_version,
          image_built_at: previous.built_at,
          artifact_key: previous.artifact_key,
          lock_digest: artifact.lock_digest,
          identity_kind: artifact.base_identity_kind,
          identity_value: artifact.base_identity_value,
          base_image_id: artifact.base_image_id,
        });
    } else {
      if ((previous.build_mode ?? "dockerfile") !== "dockerfile") {
        throw new ImageServiceError(
          409,
          "rollback across build modes is not allowed",
          "rollback_mode_mismatch",
        );
      }
      const matches = this.#versionHashMatches(previous, inspection);
      const baseDrift = await this.#versionBaseDrift(previous);
      const status: AppImageStatus = matches === false || baseDrift === true ? "stale" : "ready";
      this.#db
        .prepare(
          `UPDATE apps SET
             image_status = @status, image_ref = @image_ref, image_hash = @image_hash,
             image_base_digest = @image_base_digest, image_base_ref = @image_base_ref,
             image_base_kind = @image_base_kind, image_hash_version = @image_hash_version,
             image_built_at = @image_built_at, image_error = NULL,
             build_mode = 'dockerfile', image_artifact_key = NULL, image_lock_digest = NULL,
             image_pending_lock_digest = NULL, image_pending_lock = NULL,
             image_pending_lock_checked_at = NULL,
             image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL,
             image_build_rejected_ref = NULL
           WHERE id = @id`,
        )
        .run({
          id: app.id,
          status,
          image_ref: previous.image_ref,
          image_hash: previous.spec_hash,
          image_base_digest: previous.base_digest,
          image_base_ref: previous.base_ref,
          image_base_kind: previous.base_kind,
          image_hash_version: previous.hash_version,
          image_built_at: previous.built_at,
        });
    }
    this.invalidateCache();
    const updated = this.#getApp(appId);
    const next =
      updated.image_ref === null
        ? undefined
        : this.#previousVersionForMode(updated.id, updated.image_ref, mode);
    return {
      appId: updated.id,
      appKey: updated.app_key,
      status: updated.image_status,
      imageRef: updated.image_ref,
      previousImageRef: next?.image_ref ?? null,
      builtAt: updated.image_built_at,
    };
  }

  async history(appId: string): Promise<AppImageHistoryView> {
    const app = this.#getApp(appId);
    this.#pruneHistory(app.id);
    const rows = this.#db
      .prepare(
        `SELECT id, runner_build_id, trigger, reason, mode, status, result, artifact_key,
                image_ref, image_id, base_digest, lock_digest, error, length(log) AS log_bytes,
                started_at, finished_at, created_at
         FROM image_build_records WHERE app_id = ?
         ORDER BY created_at DESC, id DESC LIMIT 50`,
      )
      .all(app.id) as Array<Record<string, unknown>>;
    return {
      appId: app.id,
      records: rows.map((row) => ({
        id: String(row.id),
        runnerBuildId: typeof row.runner_build_id === "string" ? row.runner_build_id : null,
        trigger: String(row.trigger),
        reason: typeof row.reason === "string" ? row.reason : null,
        mode: row.mode === "packages" ? "packages" : "dockerfile",
        status: row.status as "building" | "ready" | "failed" | "cancelled",
        result:
          row.result === "built" || row.result === "reused" || row.result === "failed"
            ? row.result
            : null,
        artifactKey: typeof row.artifact_key === "string" ? row.artifact_key : null,
        imageRef: typeof row.image_ref === "string" ? row.image_ref : null,
        imageId: typeof row.image_id === "string" ? row.image_id : null,
        baseDigest: typeof row.base_digest === "string" ? row.base_digest : null,
        lockDigest: typeof row.lock_digest === "string" ? row.lock_digest : null,
        error: typeof row.error === "string" ? row.error : null,
        logBytes: typeof row.log_bytes === "number" ? row.log_bytes : 0,
        startedAt: String(row.started_at),
        finishedAt: typeof row.finished_at === "string" ? row.finished_at : null,
        createdAt: String(row.created_at),
      })),
    };
  }

  async historyLog(
    appId: string,
    recordId: string,
  ): Promise<{ log: string; truncated: boolean } | undefined> {
    this.#getApp(appId);
    if (!/^[A-Za-z0-9-]{1,64}$/.test(recordId)) return undefined;
    const row = this.#db
      .prepare("SELECT log FROM image_build_records WHERE app_id = ? AND id = ?")
      .get(appId, recordId) as { log?: unknown } | undefined;
    if (row === undefined) return undefined;
    const raw = typeof row.log === "string" ? row.log : "";
    return {
      log: sanitizeLogs(raw, [this.#hostWorkspace, this.#workspaceRoot]),
      truncated: raw.includes("[logs truncated]"),
    };
  }

  async finishHistoryForApp(appId: string): Promise<void> {
    this.#db
      .prepare(
        `UPDATE image_build_records SET status = 'failed', result = 'failed',
           error = COALESCE(error, 'build interrupted'),
           finished_at = COALESCE(finished_at, @now)
         WHERE app_id = ? AND status = 'building'`,
      )
      .run({ appId, now: new Date().toISOString() });
  }

  #pruneArtifacts(): void {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    this.#db
      .prepare(
        `DELETE FROM image_artifacts
         WHERE artifact_key NOT IN (
           SELECT artifact_key FROM app_image_versions WHERE artifact_key IS NOT NULL
           UNION
           SELECT image_artifact_key FROM apps WHERE image_artifact_key IS NOT NULL
           UNION
           SELECT artifact_key FROM image_build_records
             WHERE artifact_key IS NOT NULL AND created_at >= @cutoff
         )`,
      )
      .run({ cutoff });
  }

  #pruneHistory(appId: string): void {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    this.#db
      .prepare("DELETE FROM image_build_records WHERE app_id = ? AND created_at < ?")
      .run(appId, cutoff);
    this.#db
      .prepare(
        `DELETE FROM image_build_records
         WHERE app_id = ? AND id NOT IN (
           SELECT id FROM image_build_records WHERE app_id = ?
           ORDER BY created_at DESC, id DESC LIMIT 50
         )`,
      )
      .run(appId, appId);
  }

  /** Return the bounded build log tail for the app's current (or last) build. */
  async logs(appId: string): Promise<AppImageLogsView> {
    const app = this.#getApp(appId);
    let record: RunnerImageRecord | undefined;
    try {
      if (app.build_mode === "packages" || app.image_build_id !== null) {
        if (app.image_build_id === null) {
          const row = this.#db
            .prepare(
              `SELECT log, runner_build_id FROM image_build_records
               WHERE app_id = ? ORDER BY created_at DESC LIMIT 1`,
            )
            .get(appId) as { log?: unknown; runner_build_id?: unknown } | undefined;
          return {
            appId,
            buildId: typeof row?.runner_build_id === "string" ? row.runner_build_id : null,
            status: app.image_status,
            logs: sanitizeLogs(typeof row?.log === "string" ? row.log : "", [
              this.#hostWorkspace,
              this.#workspaceRoot,
            ]),
            runnerAvailable: true,
          };
        }
        record = await this.#runner.getBuild(app.image_build_id);
        if (record === undefined) {
          const row = this.#db
            .prepare(
              "SELECT log FROM image_build_records WHERE app_id = ? ORDER BY created_at DESC LIMIT 1",
            )
            .get(appId) as { log?: unknown } | undefined;
          return {
            appId,
            buildId: app.image_build_id,
            status: app.image_status,
            logs: sanitizeLogs(typeof row?.log === "string" ? row.log : "", [
              this.#hostWorkspace,
              this.#workspaceRoot,
            ]),
            runnerAvailable: true,
          };
        }
      } else {
        record = await this.#runner.get(appId);
        if (record.buildId !== null) {
          const byBuild = await this.#runner.getBuild(record.buildId).catch(() => undefined);
          if (byBuild !== undefined) {
            record = byBuild;
          }
        }
      }
    } catch (error) {
      if (!(error instanceof ImageClientError)) {
        throw error;
      }
      return {
        appId,
        buildId: null,
        status: app.image_status,
        logs: "",
        runnerAvailable: false,
      };
    }
    return {
      appId,
      buildId: record?.buildId ?? null,
      status: record === undefined ? app.image_status : terminalStatusAsError(record.status),
      logs: sanitizeLogs(record?.logs ?? "", [this.#hostWorkspace, this.#workspaceRoot]),
      runnerAvailable: true,
    };
  }

  /** Disk and Docker usage as reported by the runner (disk thresholds are advisory). */
  async usage(): Promise<ImageUsageReport> {
    if (this.#runner.usage === undefined) {
      throw new ImageServiceError(503, "image usage is not available", "usage_unavailable");
    }
    try {
      return await this.#runner.usage();
    } catch (error) {
      throw this.#runnerFailure(error);
    }
  }

  /**
   * Explicit garbage collection.
   *
   * The coordinator computes the keep set from durable state so the runner cannot remove the
   * current or rollback images, or any image a running/starting instance is using.
   */
  async gc(): Promise<ImageGcReport> {
    this.#pruneArtifacts();
    if (this.#runner.gc === undefined) {
      throw new ImageServiceError(503, "image gc is not available", "gc_unavailable");
    }
    const protectedRefs = this.#protectedImageRefs();
    try {
      return await this.#runner.gc(protectedRefs);
    } catch (error) {
      throw this.#runnerFailure(error);
    }
  }

  /**
   * Ask the runner whether a build is in flight before a deletion reserves the app. The returned
   * record is the observation `reserveDelete` reconciles coordinator state against.
   */
  async assertRunnerIdle(appId: string): Promise<RunnerImageRecord> {
    let record: RunnerImageRecord;
    try {
      record = await this.#runner.get(appId);
    } catch (error) {
      throw this.#runnerFailure(error);
    }
    if (record.status === "building") {
      throw new ImageServiceError(
        409,
        "an image build is running for this app",
        "build_in_progress",
      );
    }
    return record;
  }

  /**
   * Reserve the app for deletion across the check-to-build window. This is synchronous on purpose:
   * no build can slip in between the runner check and the local reservation.
   */
  reserveDelete(appId: string, observed: RunnerImageRecord): void {
    const active = this.#active.get(appId);
    if (active === "pending" || observed.status === "building") {
      throw new ImageServiceError(
        409,
        "an image build is running for this app",
        "build_in_progress",
      );
    }
    this.#clearBuildIdentity(appId);
    if (active !== undefined) {
      this.#active.delete(appId);
      this.#builds.delete(active);
    }
    this.#deleting.add(appId);
  }

  endDelete(appId: string): void {
    this.#deleting.delete(appId);
  }

  /** Purge one app's runner images by id; the row may already be gone from the DB. */
  async purgeApp(appId: string): Promise<ImageGcReport> {
    try {
      if (this.#runner.purgeApp === undefined) {
        throw new ImageServiceError(503, "app image purge is not available", "purge_unavailable");
      }
      return await this.#runner.purgeApp(appId);
    } catch (error) {
      if (error instanceof ImageServiceError) {
        throw error;
      }
      throw this.#runnerFailure(error);
    } finally {
      this.forgetApp(appId);
    }
  }

  forgetApp(appId: string): void {
    this.#active.delete(appId);
    for (const [buildId, meta] of this.#builds) {
      if (meta.appId === appId) {
        this.#builds.delete(buildId);
      }
    }
    this.#clearBuildIdentity(appId);
  }

  #clearBuildIdentity(appId: string): void {
    this.#db
      .prepare(
        `UPDATE apps SET image_build_id = NULL, image_build_ref = NULL,
           image_build_started_at = NULL,
           image_status = CASE WHEN image_ref IS NOT NULL THEN 'ready' ELSE 'missing' END
         WHERE id = ?`,
      )
      .run(appId);
  }

  #beginLifecycle(operation: string): () => void {
    return this.#lifecycleActivity?.begin(operation) ?? (() => undefined);
  }

  #assertDeploymentUnlocked(operation: string): void {
    this.#deploymentLock?.assertUnlocked(operation);
  }

  #protectedImageRefs(): string[] {
    const rows = this.#db
      .prepare(
        `SELECT image_ref FROM apps WHERE image_ref IS NOT NULL
         UNION
         SELECT image_ref FROM app_image_versions WHERE image_ref IS NOT NULL
         UNION
         SELECT image_ref FROM instances
           WHERE state IN ('running', 'starting') AND image_ref IS NOT NULL
         UNION
         SELECT image_build_ref FROM apps
           WHERE image_build_id IS NOT NULL AND image_build_ref IS NOT NULL`,
      )
      .all() as { image_ref: string }[];
    return [...new Set(rows.map((row) => row.image_ref))].sort();
  }

  async #adoptDurable(app: AppRow): Promise<AppRow | null> {
    const buildId = app.image_build_id;
    if (buildId === null) return null;

    let record: RunnerImageRecord | undefined;
    let reachable = true;
    try {
      record = await this.#runner.getBuild(buildId);
    } catch (error) {
      if (!(error instanceof ImageClientError) || !error.transport) {
        return null;
      }
      reachable = false;
    }

    if (this.#findApp(app.id) === undefined) {
      return null;
    }

    if (record === undefined) {
      this.#applyLostBuild(app, reachable);
      return this.#findApp(app.id) ?? null;
    }
    if (record.buildId !== buildId) {
      this.#finish(app.id, record.buildId);
      return null;
    }
    if (record.status === "building") {
      this.#db
        .prepare(
          `UPDATE apps SET image_status = 'building', image_error = NULL,
             image_build_ref = COALESCE(@build_ref, image_build_ref),
             image_build_started_at = COALESCE(image_build_started_at, @started_at)
           WHERE id = @id`,
        )
        .run({
          id: app.id,
          build_ref: record.targetRef ?? null,
          started_at: new Date().toISOString(),
        });
      return this.#findApp(app.id) ?? null;
    }
    if (record.status === "ready") {
      this.#adoptReady(app, record);
      return this.#findApp(app.id) ?? null;
    }
    if (
      record.status === "error" ||
      record.status === "interrupted" ||
      record.status === "cancelled"
    ) {
      this.#applyTerminalError(app, record);
      return this.#findApp(app.id) ?? null;
    }
    this.#applyLostBuild(app, reachable);
    return this.#findApp(app.id) ?? null;
  }

  #applyLostBuild(app: AppRow, reachable: boolean): void {
    const started = app.image_build_started_at;
    const startedAt = started === null ? Number.NaN : Date.parse(started);
    if (Number.isFinite(startedAt)) {
      const grace = reachable ? BUILD_REACHABLE_GRACE_MS : BUILD_UNREACHABLE_TIMEOUT_MS;
      if (Date.now() - startedAt < grace) {
        return;
      }
    } else if (!reachable) {
      return;
    }
    this.#db
      .prepare(
        `UPDATE apps SET image_status = 'error', image_error = @error,
           image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL
         WHERE id = @id`,
      )
      .run({ id: app.id, error: LOST_BUILD_MESSAGE });
    this.#finish(app.id, app.image_build_id);
  }

  #applyTerminalError(app: AppRow, record: RunnerImageRecord): void {
    this.#finishHistory(record.buildId, app.id, {
      status: record.status === "cancelled" ? "cancelled" : "failed",
      result: "failed",
      error: boundedErrorMessage(new Error(record.error ?? "image build failed")),
      log: record.logs,
    });
    this.#db
      .prepare(
        `UPDATE apps SET image_status = 'error', image_error = @error,
           image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        error: boundedErrorMessage(new Error(record.error ?? "image build failed")),
      });
    this.#finish(app.id, record.buildId);
  }

  #adoptReady(app: AppRow, record: RunnerImageRecord): boolean {
    if (record.imageRef === null) {
      this.#finish(app.id, record.buildId);
      return false;
    }
    const rejected = app.image_build_rejected_ref;
    if (rejected !== null && rejected === record.imageRef) {
      this.#finish(app.id, record.buildId);
      return false;
    }
    const durableId = app.image_build_id;
    if (durableId !== null) {
      if (record.buildId !== durableId) {
        this.#finish(app.id, record.buildId);
        return false;
      }
      if (app.image_build_ref !== null && record.imageRef !== app.image_build_ref) {
        this.#db
          .prepare(
            `UPDATE apps SET
               image_status = 'error', image_error = @error,
               image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL,
               image_build_rejected_ref = @rejected
             WHERE id = @id`,
          )
          .run({ id: app.id, error: MISMATCH_MESSAGE, rejected: record.imageRef });
        this.#finish(app.id, record.buildId);
        return false;
      }
    }
    this.#writeAdoption(app, record);
    this.#finish(app.id, record.buildId);
    return true;
  }

  #writeAdoption(app: AppRow, record: RunnerImageRecord): void {
    const imageRef = record.imageRef;
    if (imageRef === null) return;
    if (record.buildMode === "packages" || record.artifactKey) {
      this.#writePackagesAdoption(app, record);
      return;
    }
    const meta = record.buildId === null ? undefined : this.#builds.get(record.buildId);
    const specHash =
      record.specHash ?? meta?.specHash ?? (app.image_ref === imageRef ? app.image_hash : null);
    const hashVersion =
      record.hashVersion ??
      record.specHashVersion ??
      (specHash === null ? (app.image_hash_version ?? 1) : BUILD_SPEC_HASH_VERSION);
    const baseKind = record.baseKind ?? meta?.baseKind ?? null;
    const baseRef =
      baseKind === null || baseKind === "unknown"
        ? null
        : (record.baseRef ?? meta?.baseRef ?? null);
    const baseDigest = isDigest(record.baseDigest) ? record.baseDigest : null;
    const builtAt = record.updatedAt ?? new Date().toISOString();
    this.#db
      .prepare(
        `UPDATE apps SET
           image_status = 'ready', image_ref = @image_ref, image_hash = @image_hash,
           image_base_ref = @image_base_ref, image_base_kind = @image_base_kind,
           image_base_digest = @image_base_digest, image_hash_version = @image_hash_version,
           image_built_at = @image_built_at, image_error = NULL,
           image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL,
           image_build_rejected_ref = NULL
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        image_ref: imageRef,
        image_hash: specHash,
        image_base_ref: baseRef,
        image_base_kind: baseKind,
        image_base_digest: baseDigest,
        image_hash_version: hashVersion,
        image_built_at: builtAt,
      });
    this.#recordVersion(app.id, record, {
      specHash,
      baseDigest: baseDigest ?? record.baseDigest ?? null,
      baseRef,
      baseKind,
      hashVersion,
      builtAt,
    });
    this.invalidateCache();
  }

  #writePackagesAdoption(app: AppRow, record: RunnerImageRecord): void {
    if (record.buildId === null || record.imageRef === null || record.imageId === null) {
      this.#finish(app.id, record.buildId);
      return;
    }
    const history = this.#db
      .prepare(
        `SELECT * FROM image_build_records
         WHERE app_id = ? AND runner_build_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(app.id, record.buildId) as ImageBuildHistoryRow | undefined;
    const artifactKey = record.artifactKey ?? history?.artifact_key ?? null;
    const lock = parseLockJson(history?.lock_json ?? null);
    if (
      history === undefined ||
      artifactKey === null ||
      lock === null ||
      history.base_identity_kind === null ||
      history.base_identity_value === null ||
      history.base_image_id === null ||
      history.base_ref === null ||
      history.lock_digest === null ||
      history.recipe_version === null ||
      history.resolved_json === null
    ) {
      this.#db
        .prepare(
          `UPDATE apps SET image_status = 'error', image_error = @error,
             image_build_id = NULL, image_build_ref = NULL, image_build_started_at = NULL
           WHERE id = @id`,
        )
        .run({
          id: app.id,
          error: "package build metadata is incomplete; retry the build",
        });
      this.#finishHistory(record.buildId, app.id, {
        status: "failed",
        result: "failed",
        error: "package build metadata is incomplete; retry the build",
        log: record.logs,
      });
      this.#finish(app.id, record.buildId);
      return;
    }
    const now = new Date().toISOString();
    const builtAt = record.updatedAt ?? now;
    this.#db
      .prepare(
        `INSERT INTO image_artifacts
           (artifact_key, recipe_version, image_ref, image_id, base_identity_kind,
            base_identity_value, base_image_id, base_ref, base_digest, lock_digest, lock_json,
            resolved_json, built_at, validated_at, origin_app_id, created_at)
         VALUES
           (@artifact_key, @recipe_version, @image_ref, @image_id, @base_identity_kind,
            @base_identity_value, @base_image_id, @base_ref, @base_digest, @lock_digest,
            @lock_json, @resolved_json, @built_at, @validated_at, @origin_app_id, @created_at)
         ON CONFLICT(artifact_key) DO UPDATE SET
           image_ref = excluded.image_ref, image_id = excluded.image_id,
           recipe_version = excluded.recipe_version, base_identity_kind = excluded.base_identity_kind,
           base_identity_value = excluded.base_identity_value,
           base_image_id = excluded.base_image_id, base_ref = excluded.base_ref,
           base_digest = excluded.base_digest, lock_digest = excluded.lock_digest,
           lock_json = excluded.lock_json, resolved_json = excluded.resolved_json,
           built_at = excluded.built_at, validated_at = excluded.validated_at,
           origin_app_id = COALESCE(image_artifacts.origin_app_id, excluded.origin_app_id)`,
      )
      .run({
        artifact_key: artifactKey,
        recipe_version: history.recipe_version,
        image_ref: record.imageRef,
        image_id: record.imageId,
        base_identity_kind: history.base_identity_kind,
        base_identity_value: history.base_identity_value,
        base_image_id: history.base_image_id,
        base_ref: history.base_ref,
        base_digest: history.base_digest,
        lock_digest: history.lock_digest,
        lock_json: history.lock_json ?? canonicalJson(lock),
        resolved_json: history.resolved_json,
        built_at: history.started_at,
        validated_at: builtAt,
        origin_app_id: app.id,
        created_at: history.created_at,
      });
    const artifact = this.#artifactByKey(artifactKey);
    if (artifact === undefined) {
      this.#finish(app.id, record.buildId);
      return;
    }
    const current = this.#inspect(app);
    const inspection: AppBuildInspection = {
      ...current,
      mode: "packages",
      specHash: history.spec_hash ?? current.specHash,
      warnings: parseWarnings(app.image_warnings),
    };
    this.#attachPackagesArtifact(app, artifact, inspection, {
      reason: history.reason ?? "build",
      result: history.result === "reused" ? "reused" : "built",
      specHash: history.spec_hash,
    });
    this.#finishHistory(record.buildId, app.id, {
      status: "ready",
      result: history.result === "reused" ? "reused" : "built",
      imageId: record.imageId,
      imageRef: record.imageRef,
      error: null,
      log: record.logs,
    });
    this.#finish(app.id, record.buildId);
  }

  #applyLegacyRecord(app: AppRow, record: RunnerImageRecord): AppRow | null {
    if (record.status === "building") {
      this.#db
        .prepare("UPDATE apps SET image_status = 'building', image_error = NULL WHERE id = ?")
        .run(app.id);
      return this.#findApp(app.id) ?? null;
    }
    if (record.status === "ready") {
      if (record.imageRef === null) {
        this.#finish(app.id, record.buildId);
        return null;
      }
      const rejected = app.image_build_rejected_ref;
      if (rejected !== null && rejected === record.imageRef) {
        this.#finish(app.id, record.buildId);
        return null;
      }
      if (app.image_ref !== null && app.image_ref !== record.imageRef) {
        this.#finish(app.id, record.buildId);
        return null;
      }
      const recorded = this.#versionByRef(app.id, record.imageRef);
      if (
        app.image_ref === record.imageRef &&
        recorded !== undefined &&
        recorded.image_id !== null &&
        recorded.image_id === record.imageId
      ) {
        this.#finish(app.id, record.buildId);
        return app;
      }
      this.#writeAdoption(app, record);
      this.#finish(app.id, record.buildId);
      return this.#findApp(app.id) ?? null;
    }
    if (record.status === "error") {
      if (app.image_status === "building" || app.image_ref === null) {
        this.#applyTerminalError(app, record);
      } else {
        this.#finish(app.id, record.buildId);
      }
      return this.#findApp(app.id) ?? null;
    }
    if (app.image_status === "building") {
      this.#applyLostBuild(app, true);
      return this.#findApp(app.id) ?? null;
    }
    this.#finish(app.id, record.buildId);
    return null;
  }

  #finish(appId: string, buildId: string | null): void {
    if (buildId !== null) {
      this.#builds.delete(buildId);
      if (this.#active.get(appId) === buildId) {
        this.#active.delete(appId);
      }
    } else if (this.#active.get(appId) !== "pending") {
      this.#active.delete(appId);
    }
  }

  #recordVersion(
    appId: string,
    record: RunnerImageRecord,
    metadata: {
      specHash: string | null;
      baseDigest: string | null;
      baseRef: string | null;
      baseKind: AppImageBaseKind | null;
      hashVersion: number;
      builtAt: string;
    },
  ): void {
    if (record.imageRef === null || record.imageRef.length === 0) {
      return;
    }
    const createdAt = new Date().toISOString();
    const write = this.#db.transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO app_image_versions
             (app_id, image_ref, image_id, spec_hash, base_digest, base_ref, base_kind,
              hash_version, built_at, created_at, build_mode)
           VALUES (@app_id, @image_ref, @image_id, @spec_hash, @base_digest, @base_ref, @base_kind,
             @hash_version, @built_at, @created_at, 'dockerfile')
           ON CONFLICT(app_id, image_ref) DO UPDATE SET
             image_id = excluded.image_id,
             spec_hash = excluded.spec_hash,
             base_digest = excluded.base_digest,
             base_ref = excluded.base_ref,
             base_kind = excluded.base_kind,
             hash_version = excluded.hash_version,
             built_at = excluded.built_at,
             build_mode = 'dockerfile'`,
        )
        .run({
          app_id: appId,
          image_ref: record.imageRef,
          image_id: record.imageId,
          spec_hash: metadata.specHash,
          base_digest: metadata.baseDigest,
          base_ref: metadata.baseRef,
          base_kind: metadata.baseKind,
          hash_version: metadata.hashVersion,
          built_at: metadata.builtAt,
          created_at: createdAt,
        });
      this.#db
        .prepare(
          `DELETE FROM app_image_versions
           WHERE app_id = ? AND build_mode = 'packages'
             AND image_ref NOT IN (
               SELECT image_ref FROM instances WHERE app_id = ? AND state IN ('running','starting')
                 AND image_ref IS NOT NULL
             )`,
        )
        .run(appId, appId);
      const keep = new Set(
        (
          this.#db
            .prepare(
              `SELECT image_ref FROM app_image_versions
               WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT 2`,
            )
            .all(appId) as { image_ref: string }[]
        ).map((row) => row.image_ref),
      );
      const running = this.#db
        .prepare(
          `SELECT image_ref FROM instances
           WHERE app_id = ? AND state IN ('running', 'starting') AND image_ref IS NOT NULL`,
        )
        .get(appId) as { image_ref: string } | undefined;
      if (running !== undefined) {
        keep.add(running.image_ref);
      }
      if (keep.size === 0) {
        return;
      }
      const refs = [...keep];
      const placeholders = refs.map(() => "?").join(", ");
      this.#db
        .prepare(
          `DELETE FROM app_image_versions
           WHERE app_id = ? AND image_ref NOT IN (${placeholders})`,
        )
        .run(appId, ...refs);
    });
    write();
  }

  #versionByRef(appId: string, imageRef: string): AppImageVersionRow | undefined {
    return this.#db
      .prepare(
        `SELECT image_ref, image_id, spec_hash, base_digest, base_ref, base_kind, hash_version,
                built_at, created_at, artifact_key, build_mode, base_identity_kind,
                base_identity_value, base_image_id
         FROM app_image_versions WHERE app_id = ? AND image_ref = ?`,
      )
      .get(appId, imageRef) as AppImageVersionRow | undefined;
  }

  #previousVersion(appId: string, currentRef: string): AppImageVersionRow | undefined {
    return this.#db
      .prepare(
        `SELECT image_ref, image_id, spec_hash, base_digest, base_ref, base_kind, hash_version,
                built_at, created_at, artifact_key, build_mode, base_identity_kind,
                base_identity_value, base_image_id
         FROM app_image_versions
         WHERE app_id = ? AND image_ref <> ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(appId, currentRef) as AppImageVersionRow | undefined;
  }

  #versionHashMatches(version: AppImageVersionRow, inspection: AppBuildInspection): boolean | null {
    if (version.spec_hash === null || inspection.specHash === null) return null;
    const hashVersion = version.hash_version ?? 1;
    if (hashVersion === PACKAGES_BUILD_SPEC_HASH_VERSION) {
      if (inspection.mode !== "packages") return false;
      return version.spec_hash === inspection.specHash;
    }
    if (inspection.mode !== "dockerfile") return false;
    if (hashVersion === BUILD_SPEC_HASH_VERSION) {
      return version.spec_hash === inspection.specHash;
    }
    if (hashVersion === 2) {
      if (
        !inspection.dockerfileContent ||
        inspection.baseKind === null ||
        inspection.baseKind === undefined
      )
        return null;
      const recomputed = computeLegacyBuildSpecHashV2({
        dockerfile: inspection.dockerfileContent,
        buildArgs: inspection.args,
        baseKind: inspection.baseKind,
      });
      return recomputed === version.spec_hash;
    }
    if (hashVersion !== 1) return null;
    const legacyReference = legacyV1BaseReference(version.base_digest);
    if (legacyReference === null || !inspection.dockerfileContent) return null;
    const recomputed = computeLegacyBuildSpecHashV1({
      dockerfile: inspection.dockerfileContent,
      defaultImage: legacyReference,
      buildArgs: inspection.args,
    });
    return recomputed === version.spec_hash;
  }

  #hashDrift(app: AppRow, inspection: AppBuildInspection): boolean | null {
    if (app.image_ref === null) return false;
    if (app.image_hash === null || inspection.specHash === null) return null;
    const version = app.image_hash_version ?? 1;
    if (inspection.mode === "packages") {
      if (version !== PACKAGES_BUILD_SPEC_HASH_VERSION) return true;
      return app.image_hash !== inspection.specHash;
    }
    if (version === PACKAGES_BUILD_SPEC_HASH_VERSION) return true;
    if (inspection.mode !== "dockerfile") return true;
    if (version === BUILD_SPEC_HASH_VERSION) {
      return app.image_hash !== inspection.specHash;
    }
    if (version === 2) {
      if (
        !inspection.dockerfileContent ||
        inspection.baseKind === null ||
        inspection.baseKind === undefined
      )
        return null;
      const recomputed = computeLegacyBuildSpecHashV2({
        dockerfile: inspection.dockerfileContent,
        buildArgs: inspection.args,
        baseKind: inspection.baseKind,
      });
      return recomputed !== app.image_hash;
    }
    if (version !== 1) return null;
    const legacyReference = legacyV1BaseReference(app.image_base_digest);
    if (legacyReference === null || !inspection.dockerfileContent) return null;
    const recomputed = computeLegacyBuildSpecHashV1({
      dockerfile: inspection.dockerfileContent,
      defaultImage: legacyReference,
      buildArgs: inspection.args,
    });
    return recomputed !== app.image_hash;
  }

  async #packagesBaseDrift(app: AppRow): Promise<boolean | null> {
    if (app.image_ref === null) return false;
    const version = this.#versionByRef(app.id, app.image_ref);
    const artifactKey = version?.artifact_key ?? app.image_artifact_key;
    if (artifactKey === null || artifactKey === undefined) return null;
    const artifact = this.#artifactByKey(artifactKey);
    if (artifact === undefined) return null;
    const inspected = await this.#inspectReference(this.#defaultImage);
    if (inspected === undefined || !inspected.found) return null;
    const current = resolveCanonicalBaseIdentity({
      imageId: inspected.imageId,
      repoDigests: inspected.repoDigests,
      resolvedDigest: inspected.resolvedDigest,
    });
    if (current === null) return null;
    return (
      current.kind !== artifact.base_identity_kind || current.value !== artifact.base_identity_value
    );
  }

  #currentBaseReference(app: AppRow): string | null {
    if (app.image_base_kind === "default") return this.#defaultImage;
    if (app.image_base_kind === "base") return this.#baseImage ?? null;
    if (app.image_base_kind === "explicit") return app.image_base_ref;
    return null;
  }

  #baseDrift(app: AppRow): Promise<boolean | null> {
    if (!isDigest(app.image_base_digest)) return Promise.resolve(null);
    const reference = this.#currentBaseReference(app);
    if (reference === null) return Promise.resolve(null);
    return this.#currentDigest(reference).then((current) => {
      if (current === null) return null;
      return app.image_base_digest !== current;
    });
  }

  #versionBaseDrift(version: AppImageVersionRow): Promise<boolean | null> {
    if (version.build_mode === "packages") {
      if (version.base_identity_kind === null || version.base_identity_value === null) {
        return Promise.resolve(null);
      }
      return this.#inspectReference(this.#defaultImage).then((inspected) => {
        if (inspected === undefined || !inspected.found) return null;
        const current = resolveCanonicalBaseIdentity({
          imageId: inspected.imageId,
          repoDigests: inspected.repoDigests,
          resolvedDigest: inspected.resolvedDigest,
        });
        if (current === null) return null;
        return (
          current.kind !== version.base_identity_kind ||
          current.value !== version.base_identity_value
        );
      });
    }
    if (!isDigest(version.base_digest)) return Promise.resolve(null);
    let reference: string | null = null;
    if (version.base_kind === "default") reference = this.#defaultImage;
    else if (version.base_kind === "base") reference = this.#baseImage ?? null;
    else if (version.base_kind === "explicit") reference = version.base_ref;
    if (reference === null) return Promise.resolve(null);
    return this.#currentDigest(reference).then((current) => {
      if (current === null) return null;
      return version.base_digest !== current;
    });
  }

  #currentDigest(reference: string): Promise<string | null> {
    const at = reference.indexOf("@");
    if (at >= 0 && isDigest(reference.slice(at + 1))) {
      return Promise.resolve(reference.slice(at + 1));
    }
    return this.#inspectReference(reference).then((entry) => {
      if (entry === undefined || !entry.found) return null;
      if (isDigest(entry.resolvedDigest)) return entry.resolvedDigest;
      return resolveManifestDigest(reference, entry.repoDigests);
    });
  }

  async #inspectReference(
    reference: string,
    appId?: string,
  ): Promise<RunnerImageInspect | undefined> {
    const cached = this.#identities.get(reference);
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached;
    }
    const inspect = this.#runner.inspect;
    if (inspect === undefined) return undefined;
    let result: RunnerImageInspect;
    try {
      result = await inspect.call(this.#runner, reference, appId);
    } catch {
      return undefined;
    }
    this.#identities.set(reference, {
      ...result,
      expiresAt: Date.now() + IDENTITY_CACHE_TTL_MS,
    });
    return result;
  }

  async #derive(app: AppRow, inspection: AppBuildInspection): Promise<Derivation> {
    const buildConfigured = app.build_configured === 1;
    const running = app.instance_state === "running" || app.instance_state === "starting";
    const appliedImageId = running ? app.applied_image_id : null;
    const hashVersion = buildConfigured ? (app.image_hash_version ?? 1) : null;
    const artifact =
      app.image_artifact_key === null ? undefined : this.#artifactByKey(app.image_artifact_key);
    const pendingLockDrift =
      inspection.mode === "packages" &&
      app.image_pending_lock_digest !== null &&
      app.image_pending_lock_digest !== (artifact?.lock_digest ?? app.image_lock_digest);
    const rawHashDrift = buildConfigured ? this.#hashDrift(app, inspection) : null;
    const hashDrift = pendingLockDrift ? true : rawHashDrift;
    const baseDrift = buildConfigured
      ? inspection.mode === "packages"
        ? await this.#packagesBaseDrift(app)
        : await this.#baseDrift(app)
      : null;
    const currentBaseReference = buildConfigured ? this.#currentBaseReference(app) : null;
    const currentBaseDigest =
      currentBaseReference === null ? null : await this.#currentDigest(currentBaseReference);

    let usableImageRef: string | null = null;
    let selectedImage: SelectedImageVerdict | null = null;
    let targetImageId: string | null = null;
    if (buildConfigured) {
      if (app.image_ref === null) {
        selectedImage = "missing";
      } else {
        const version = this.#versionByRef(app.id, app.image_ref);
        targetImageId = version?.image_id ?? null;
        const inspected = await this.#inspectReference(app.image_ref, app.id);
        if (inspected === undefined) {
          selectedImage = "unknown";
          usableImageRef = app.image_ref;
        } else if (!inspected.found) {
          selectedImage = "missing";
        } else if (
          version?.image_id !== null &&
          version?.image_id !== undefined &&
          inspected.imageId !== version.image_id
        ) {
          selectedImage = "missing";
        } else {
          selectedImage = "present";
          usableImageRef = app.image_ref;
        }
      }
    } else {
      targetImageId = await this.#imageIdFor(this.#defaultImage);
    }

    const derived = deriveImageState({
      buildConfigured,
      imageStatus: app.image_status,
      inspectionError: inspection.status === "error",
      buildActive:
        buildConfigured &&
        (app.image_build_id !== null ||
          app.image_status === "building" ||
          this.#active.has(app.id)),
      usableImageRef,
      selectedImage,
      baseDrift,
      hashDrift,
      appliedImageId,
      targetImageId,
      running,
    });
    return {
      state: derived.state,
      running,
      appliedImageId,
      targetImageId,
      usableImageRef,
      selectedImage,
      currentBaseDigest,
      hashVersion,
      baseDrift: derived.baseDrift,
      hashDrift: derived.hashDrift,
      blocked: derived.blocked,
    };
  }

  async #imageIdFor(reference: string, appId?: string): Promise<string | null> {
    const entry = await this.#inspectReference(reference, appId);
    return entry?.found ? entry.imageId : null;
  }

  #runnerFailure(error: unknown): ImageServiceError {
    if (error instanceof ImageClientError) {
      if (error.transport) {
        return new ImageServiceError(502, "the image runner is unavailable", "runner_unavailable");
      }
      const status = error.status >= 400 && error.status < 600 ? error.status : 502;
      return new ImageServiceError(status, error.message, error.code ?? "runner_rejected");
    }
    return new ImageServiceError(
      502,
      `image runner request failed: ${boundedErrorMessage(error)}`,
      "runner_unavailable",
    );
  }

  #persistBuildConfigFailure(app: AppRow, inspection: AppBuildInspection): void {
    this.#db
      .prepare(
        `UPDATE apps SET image_status = 'error', image_error = @error, build_configured = 1,
           build_mode = @mode, image_warnings = @warnings
         WHERE id = @id`,
      )
      .run({
        id: app.id,
        error:
          inspection.error === null
            ? "image build configuration is invalid"
            : boundedErrorMessage(new Error(inspection.error)),
        mode: inspection.mode ?? "dockerfile",
        warnings: encodeWarnings(inspection.warnings ?? []),
      });
  }

  #resolveBuild(app: AppRow, inspection: AppBuildInspection): ResolvedBuild {
    if (
      inspection.dockerfile === null ||
      inspection.relativeDockerfile === null ||
      inspection.specHash === null
    ) {
      throw new ImageServiceError(
        409,
        "application has no image build configured",
        "not_build_configured",
      );
    }
    const appDir = this.#appDir(app);
    let hostAppDir: string;
    try {
      hostAppDir = mapToHostPath(this.#workspaceRoot, appDir, this.#hostWorkspace, "appDir");
    } catch {
      throw new ImageServiceError(
        400,
        "application path cannot be mapped to the runner workspace",
        "outside_workspace",
      );
    }
    const baseKind = inspection.baseKind ?? "unknown";
    return {
      appDir,
      hostAppDir,
      dockerfile: inspection.relativeDockerfile,
      buildArgs: inspection.args,
      specHash: inspection.specHash,
      baseKind,
      baseRef: baseKind === "unknown" ? null : (inspection.baseRef ?? null),
    };
  }

  #inspect(app: AppRow): AppBuildInspection {
    try {
      return resolveAppBuild(this.#appDir(app), this.#defaultImage, this.#baseImage);
    } catch (error) {
      return {
        status: "error",
        error: boundedErrorMessage(error),
        buildConfigured: true,
        mode: "dockerfile",
        warnings: [],
        dockerfile: null,
        relativeDockerfile: null,
        args: {},
        specHash: null,
      };
    }
  }

  #appDir(app: AppRow): string {
    try {
      return resolveAppPath({
        appPath: app.path,
        projectRoot: app.root_path,
        workspaceRoot: this.#workspaceRoot,
      });
    } catch (error) {
      if (error instanceof ConfigError) {
        throw new ImageServiceError(403, error.message, "outside_workspace");
      }
      throw error;
    }
  }

  #getApp(appId: string): AppRow {
    const row = this.#findApp(appId);
    if (row === undefined) {
      throw new ImageServiceError(404, "application not found", "not_found");
    }
    return row;
  }

  #findApp(appId: string): AppRow | undefined {
    return this.#db
      .prepare(
        `SELECT a.id, a.project_id, a.app_key, a.path,
                a.image_ref, a.image_status, a.image_hash,
                a.image_base_digest, a.image_built_at, a.image_error,
                a.build_configured, a.image_base_ref, a.image_base_kind, a.image_hash_version,
                a.image_build_id, a.image_build_ref, a.image_build_started_at,
                a.image_build_rejected_ref,
                a.build_mode, a.image_warnings, a.image_artifact_key, a.image_lock_digest,
                a.image_pending_lock_digest, a.image_pending_lock,
                a.image_pending_lock_checked_at, a.image_base_identity_kind,
                a.image_base_identity_value, a.image_base_image_id,
                a.deleting, p.deleting AS project_deleting, p.root_path,
                i.state AS instance_state, i.applied_image_id
         FROM apps a
         JOIN projects p ON p.id = a.project_id
         LEFT JOIN instances i ON i.app_id = a.id
         WHERE a.id = ?`,
      )
      .get(appId) as AppRow | undefined;
  }

  #view(
    app: AppRow,
    inspection: AppBuildInspection,
    extra: {
      latest: RunnerImageRecord | undefined;
      runnerAvailable: boolean;
      derivation: Derivation;
    },
  ): AppImageStatusView {
    const previous =
      app.image_ref === null ? undefined : this.#previousVersion(app.id, app.image_ref);
    const currentVersion =
      app.image_ref === null ? undefined : this.#versionByRef(app.id, app.image_ref);
    const latest = extra.latest;
    return {
      appId: app.id,
      appKey: app.app_key,
      status: app.image_status,
      imageRef: app.image_ref,
      imageId: latest?.imageId ?? currentVersion?.image_id ?? null,
      buildId: latest?.buildId ?? null,
      hash: app.image_hash,
      currentHash: inspection.specHash,
      baseDigest: app.image_base_digest,
      builtAt: app.image_built_at,
      error: app.image_error,
      updatedAt: latest?.updatedAt ?? app.image_built_at,
      previousImageRef: previous?.image_ref ?? null,
      previousImageBuiltAt: previous?.built_at ?? null,
      runnerAvailable: extra.runnerAvailable,
      buildConfigured: app.build_configured === 1,
      state: extra.derivation.state,
      running: extra.derivation.running,
      usableImageRef: extra.derivation.usableImageRef,
      targetImageId: extra.derivation.targetImageId,
      appliedImageId: extra.derivation.appliedImageId,
      hashVersion: extra.derivation.hashVersion,
      currentBaseDigest: extra.derivation.currentBaseDigest,
      baseKind: app.image_base_kind,
      baseRef: app.image_base_ref,
      baseDrift: extra.derivation.baseDrift,
      hashDrift: extra.derivation.hashDrift,
      blocked: extra.derivation.blocked,
      selectedImage: extra.derivation.selectedImage,
      imageBuildId: app.image_build_id,
      latestBuildImageId: latest?.imageId ?? null,
      ...this.#packagesView(app, inspection, extra.derivation),
    };
  }

  #packagesView(
    app: AppRow,
    inspection: AppBuildInspection,
    derivation: Derivation,
  ): Pick<
    AppImageStatusView,
    | "mode"
    | "warnings"
    | "packages"
    | "lock"
    | "artifact"
    | "pendingLock"
    | "driftReasons"
    | "stages"
  > {
    const mode: BuildMode = app.build_mode ?? inspection.mode ?? "none";
    const warnings = parseWarnings(app.image_warnings ?? null);
    const packages = mode === "packages" ? (inspection.packages ?? null) : null;
    const currentVersion =
      app.image_ref === null ? undefined : this.#versionByRef(app.id, app.image_ref);
    const artifactKey = app.image_artifact_key ?? currentVersion?.artifact_key ?? null;
    const artifact = artifactKey === null ? undefined : this.#artifactByKey(artifactKey);
    let lock: AppImageStatusView["lock"] = null;
    let artifactView: AppImageStatusView["artifact"] = null;
    if (artifact !== undefined) {
      const summary = parseSummary(artifact.resolved_json);
      lock = { digest: artifact.lock_digest, summary };
      const shared = this.#db
        .prepare(
          "SELECT COUNT(DISTINCT app_id) AS count FROM app_image_versions WHERE artifact_key = ?",
        )
        .get(artifact.artifact_key) as { count?: number } | undefined;
      artifactView = {
        key: artifact.artifact_key,
        ref: artifact.image_ref,
        sharedBy: typeof shared?.count === "number" && shared.count > 0 ? shared.count : 1,
        reused: false,
      };
    }
    const pendingDigest =
      app.image_pending_lock_digest !== null && app.image_pending_lock_digest !== undefined
        ? app.image_pending_lock_digest
        : null;
    let pendingLock: AppImageStatusView["pendingLock"] = null;
    if (pendingDigest !== null) {
      const pendingLockObj = parseLockJson(app.image_pending_lock ?? null);
      pendingLock = {
        digest: pendingDigest,
        summary:
          pendingLockObj !== null && packages !== null
            ? summarizePackageLock(pendingLockObj, packages)
            : null,
        checkedAt: app.image_pending_lock_checked_at ?? null,
      };
    }
    const driftReasons: AppImageStatusView["driftReasons"] = [];
    if (derivation.hashDrift === true) {
      driftReasons.push(mode === "dockerfile" ? "dockerfile" : "manifest");
    }
    if (derivation.baseDrift === true) driftReasons.push("base");
    if (
      pendingDigest !== null &&
      artifact !== undefined &&
      pendingDigest !== artifact.lock_digest
    ) {
      driftReasons.push("packages");
    }
    const state = derivation.state;
    const isBuilding = state === "building";
    const artifactExists = artifact !== undefined;
    const stages: AppImageStatusView["stages"] =
      mode === "packages"
        ? [
            {
              id: "inputs",
              state: isBuilding ? "done" : artifactExists || packages !== null ? "done" : "pending",
              detail:
                packages === null
                  ? "build.packages"
                  : `${(packages.npm?.length ?? 0) + (packages.pip?.length ?? 0)} requirements`,
            },
            {
              id: "resolve",
              state:
                artifactExists || pendingDigest !== null
                  ? "done"
                  : isBuilding
                    ? "active"
                    : "pending",
              detail: lock?.digest ?? pendingDigest ?? "not resolved",
            },
            {
              id: "build",
              state: artifactExists
                ? "done"
                : state === "build_error"
                  ? "failed"
                  : isBuilding
                    ? "active"
                    : "pending",
              detail: artifact?.image_ref ?? "pending",
            },
            {
              id: "validate",
              state: artifactExists ? "done" : isBuilding ? "pending" : "pending",
              detail: artifactExists ? "contract validated" : "pending",
            },
            {
              id: "apply",
              state:
                state === "build_error"
                  ? "failed"
                  : artifactExists && state !== "building"
                    ? "done"
                    : "pending",
              detail: artifactExists ? "applied explicitly" : "pending",
            },
          ]
        : [];
    return {
      mode,
      warnings,
      packages,
      lock,
      artifact: artifactView,
      pendingLock,
      driftReasons,
      stages,
    };
  }

  #artifactByKey(key: string): ImageArtifactRow | undefined {
    return this.#db.prepare("SELECT * FROM image_artifacts WHERE artifact_key = ?").get(key) as
      | ImageArtifactRow
      | undefined;
  }

  #previousVersionForMode(
    appId: string,
    currentRef: string,
    mode: BuildMode,
  ): AppImageVersionRow | undefined {
    const modeClause =
      mode === "packages"
        ? "build_mode = 'packages'"
        : "COALESCE(build_mode, 'dockerfile') = 'dockerfile'";
    return this.#db
      .prepare(
        `SELECT image_ref, image_id, spec_hash, base_digest, base_ref, base_kind, hash_version,
                built_at, created_at, artifact_key, build_mode, base_identity_kind,
                base_identity_value, base_image_id
         FROM app_image_versions
         WHERE app_id = ? AND image_ref <> ? AND ${modeClause}
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(appId, currentRef) as AppImageVersionRow | undefined;
  }
}

function inspectionBuildConfigured(inspection: AppBuildInspection): boolean {
  return (
    inspection.buildConfigured ?? (inspection.status === "error" || inspection.dockerfile !== null)
  );
}

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function checkNotice(
  inspection: AppBuildInspection,
  app: AppRow,
): { notice: string; tone: "success" | "error" } {
  if (inspection.status === "error") {
    return {
      notice: `Application image configuration is invalid: ${inspection.error ?? "unknown error"}`,
      tone: "error",
    };
  }
  if (inspection.dockerfile === null) {
    return {
      notice: "No application image build configured; using the default agent image.",
      tone: "success",
    };
  }
  if (app.image_status === "error") {
    return {
      notice: `Application image configuration is invalid: ${app.image_error ?? "unknown error"}`,
      tone: "error",
    };
  }
  if (app.image_status === "stale") {
    return { notice: "The image is out of date; rebuild it.", tone: "success" };
  }
  if (app.image_status === "ready") {
    return { notice: "The image is up to date.", tone: "success" };
  }
  return { notice: "Image build configuration detected; build the image.", tone: "success" };
}

function terminalStatusAsError(status: RunnerImageRecord["status"]): AppImageStatus {
  return status === "interrupted" || status === "cancelled" ? "error" : status;
}

/** Keep the tail of a build log, strip control bytes, and redact known host paths/tokens. */
export function sanitizeLogs(text: string, roots: readonly string[]): string {
  let cleaned = Array.from(text, (character) => {
    if (character === "\n" || character === "\t") {
      return character;
    }
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? "" : character;
  }).join("");

  for (const root of [...new Set(roots)]
    .filter((entry) => entry.length > 0)
    .sort((left, right) => right.length - left.length)) {
    cleaned = cleaned.split(root).join("<workspace>");
  }
  cleaned = cleaned
    .replace(/(Bearer\s+)[^\s]+/gi, "$1<redacted>")
    .replace(/(HANSE_RUNTIME_TOKEN\s*=\s*)[^\s]+/gi, "$1<redacted>");

  const bytes = Buffer.from(cleaned, "utf8");
  if (bytes.length <= MAX_LOG_BYTES) {
    return cleaned;
  }
  return `[logs truncated]\n${bytes.subarray(bytes.length - MAX_LOG_BYTES).toString("utf8")}`;
}

function parseWarnings(raw: string | null): BuildWarning[] {
  if (raw === null || raw.length === 0) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value
      .flatMap((entry): BuildWarning[] => {
        if (typeof entry !== "object" || entry === null) return [];
        const record = entry as Record<string, unknown>;
        if (
          (record.code === "PACKAGES_IGNORED_BY_DOCKERFILE" ||
            record.code === "UNKNOWN_PACKAGE_MANAGER") &&
          typeof record.message === "string"
        ) {
          return [{ code: record.code, message: record.message.slice(0, 500) }];
        }
        return [];
      })
      .slice(0, 32);
  } catch {
    return [];
  }
}

function encodeWarnings(warnings: readonly BuildWarning[]): string | null {
  return warnings.length === 0 ? null : JSON.stringify(warnings.slice(0, 32));
}

function parseLockJson(raw: string | null): PackageLock | null {
  if (raw === null || raw.length === 0) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    return normalizePackageLock(value);
  } catch {
    return null;
  }
}

function parseSummary(raw: string | null): PackageLockSummary | null {
  if (raw === null || raw.length === 0) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (!Array.isArray(record.entries)) return null;
    return {
      entries: record.entries as LockEntrySummary[],
      direct: typeof record.direct === "number" ? record.direct : 0,
      transitive: typeof record.transitive === "number" ? record.transitive : 0,
    };
  } catch {
    return null;
  }
}

function boundedHistoryLog(text: string): string {
  const max = 128 * 1024;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return text;
  const prefix = "[logs truncated]\n";
  const tail = bytes.subarray(bytes.length - (max - Buffer.byteLength(prefix)));
  return `${prefix}${tail.toString("utf8")}`;
}
