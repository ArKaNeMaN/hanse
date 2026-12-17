import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ImageBuildInput,
  ImageBuildResult,
  ImageRunnerClient,
  PackagesBuildInput,
  PackagesBuildResult,
  PackagesResolveInput,
  PackagesResolveResult,
  RunnerImageInspect,
  RunnerImageRecord,
} from "../src/images/client.js";
import { ImageService } from "../src/images/service.js";
import { PACKAGES_RECIPE_VERSION } from "../src/packages/recipe.js";
import {
  artifactImageRef,
  computeArtifactKey,
  computeLockDigest,
  normalizePackageLock,
  summarizePackageLock,
} from "../src/packages/specs.js";
import type { PackageLock } from "../src/packages/types.js";
import { discoverProject, registerProject } from "../src/registry/index.js";
import { openDatabase, runMigrations } from "../src/store/index.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const BASE_ID = `sha256:${"b".repeat(64)}`;
const BASE_DIGEST = `sha256:${"c".repeat(64)}`;
const IMAGE_ID_1 = `sha256:${"1".repeat(64)}`;
const IMAGE_ID_2 = `sha256:${"2".repeat(64)}`;
const LOCK_1: PackageLock = {
  npm: {
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@acme/tool": "~1.0.0" } },
      "node_modules/@acme/tool": { version: "1.0.2" },
    },
  },
};
const LOCK_2: PackageLock = {
  npm: {
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@acme/tool": "~1.0.0" } },
      "node_modules/@acme/tool": { version: "1.0.3" },
    },
  },
};

class FakePackageRunner implements ImageRunnerClient {
  lock: PackageLock = LOCK_1;
  failResolve: string | null = null;
  resolveCalls = 0;
  buildCalls = 0;
  readonly local = new Map<string, string>();
  readonly builds = new Map<string, RunnerImageRecord>();
  readonly buildInputs: PackagesBuildInput[] = [];
  private seq = 0;

  constructor() {
    this.local.set("agent-default:test", BASE_ID);
  }

  async build(_input: ImageBuildInput): Promise<ImageBuildResult> {
    throw new Error("dockerfile build should not be called");
  }
  async get(appId: string): Promise<RunnerImageRecord> {
    return record({
      appId,
      status: "missing",
      buildId: null,
      imageRef: null,
      imageId: null,
      targetRef: null,
    });
  }
  async getBuild(buildId: string): Promise<RunnerImageRecord | undefined> {
    const record = this.builds.get(buildId);
    return record === undefined ? undefined : { ...record };
  }
  async inspect(reference: string): Promise<RunnerImageInspect> {
    if (reference === "agent-default:test") {
      return {
        found: true,
        imageId: BASE_ID,
        repoDigests: [`agent-default@${BASE_DIGEST}`],
        resolvedDigest: BASE_DIGEST,
      };
    }
    const imageId = this.local.get(reference);
    return imageId === undefined
      ? { found: false, imageId: null, repoDigests: [], resolvedDigest: null }
      : { found: true, imageId, repoDigests: [], resolvedDigest: null };
  }
  async resolvePackages(input: PackagesResolveInput): Promise<PackagesResolveResult> {
    this.resolveCalls += 1;
    if (this.failResolve !== null) throw new Error(this.failResolve);
    const lock = normalizePackageLock(this.lock);
    return { lock, summary: summarizePackageLock(lock, input.packages) };
  }
  async buildPackages(input: PackagesBuildInput): Promise<PackagesBuildResult> {
    this.buildCalls += 1;
    this.seq += 1;
    const buildId = `build-${this.seq}`;
    const ref = artifactImageRef(input.artifactKey);
    this.buildInputs.push(input);
    this.builds.set(
      buildId,
      record({
        appId: null,
        status: "building",
        buildId,
        imageRef: null,
        imageId: null,
        targetRef: ref,
        buildMode: "packages",
        artifactKey: input.artifactKey,
        baseImageId: input.baseImageId,
        baseIdentityKind: input.baseIdentityKind,
        baseIdentityValue: input.baseIdentityValue,
      }),
    );
    return { buildId, status: "building", targetRef: ref };
  }

  finish(buildId: string, imageId = IMAGE_ID_1, logs = "built layer\\n"): void {
    const current = this.builds.get(buildId);
    if (current === undefined) throw new Error("unknown build");
    const ready: RunnerImageRecord = {
      ...current,
      status: "ready",
      imageRef: current.targetRef,
      imageId,
      logs,
      updatedAt: new Date().toISOString(),
    };
    this.builds.set(buildId, ready);
    if (ready.imageRef !== null) this.local.set(ready.imageRef, imageId);
  }
}

function record(
  overrides: Partial<RunnerImageRecord> & { appId: string | null },
): RunnerImageRecord {
  return {
    appId: overrides.appId,
    status: overrides.status ?? "missing",
    imageRef: overrides.imageRef ?? null,
    imageId: overrides.imageId ?? null,
    buildId: overrides.buildId ?? null,
    logs: overrides.logs ?? "",
    error: overrides.error ?? null,
    updatedAt: overrides.updatedAt ?? null,
    targetRef: overrides.targetRef ?? null,
    specHash: null,
    specHashVersion: null,
    hashVersion: null,
    baseKind: null,
    baseRef: null,
    baseDigest: null,
    buildMode: overrides.buildMode ?? null,
    artifactKey: overrides.artifactKey ?? null,
    baseImageId: overrides.baseImageId ?? null,
    baseIdentityKind: overrides.baseIdentityKind ?? null,
    baseIdentityValue: overrides.baseIdentityValue ?? null,
  };
}

async function setup(): Promise<{
  root: string;
  service: ImageService;
  runner: FakePackageRunner;
  app1: string;
  app2: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "hanse-img-pkg-"));
  dirs.push(root);
  await mkdir(path.join(root, ".hanse"), { recursive: true });
  await writeFile(
    path.join(root, ".hanse", "project.yaml"),
    [
      "id: 3f1c9b7a-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
      "name: demo",
      "apps:",
      "  - path: apps/web",
      "  - path: apps/web2",
      "",
    ].join("\n"),
    "utf8",
  );
  for (const app of ["web", "web2"]) {
    await mkdir(path.join(root, "apps", app, ".hanse"), { recursive: true });
    await writeFile(
      path.join(root, "apps", app, ".hanse", "app.yaml"),
      `name: ${app}\nbuild:\n  packages:\n    npm:\n      - '@acme/tool@~1.0.0'\n`,
      "utf8",
    );
  }
  const { project, rootPath } = await discoverProject(root);
  const db = openDatabase(path.join(root, "db.sqlite"));
  runMigrations(db);
  const registered = registerProject(db, project, rootPath, rootPath);
  const runner = new FakePackageRunner();
  const service = new ImageService({
    db,
    workspaceRoot: root,
    hostWorkspace: root,
    defaultImage: "agent-default:test",
    runner,
  });
  const web = registered.apps.find((app) => app.appKey === "web");
  const web2 = registered.apps.find((app) => app.appKey === "web2");
  if (web === undefined || web2 === undefined) throw new Error("missing apps");
  return { root, service, runner, app1: web.id, app2: web2.id };
}

describe("ImageService declarative package builds", () => {
  it("resolves, builds, adopts shared artifacts, reuses them across apps, and checks drift", async () => {
    const { service, runner, app1, app2 } = await setup();
    const started = await service.build(app1);
    expect(started.buildId).toBe("build-1");
    expect(runner.resolveCalls).toBe(1);
    expect(runner.buildCalls).toBe(1);
    const input = runner.buildInputs[0];
    expect(input).toMatchObject({
      recipeVersion: PACKAGES_RECIPE_VERSION,
      baseImage: "agent-default:test",
      baseImageId: BASE_ID,
      baseIdentityKind: "manifest",
      baseIdentityValue: BASE_DIGEST,
    });
    expect(input?.lock).toEqual(LOCK_1);
    expect(input?.artifactKey).toBe(
      computeArtifactKey({
        recipeVersion: PACKAGES_RECIPE_VERSION,
        baseIdentityKind: "manifest",
        baseIdentityValue: BASE_DIGEST,
        lockDigest: computeLockDigest(LOCK_1),
      }),
    );

    runner.finish("build-1", IMAGE_ID_1, "built package layer\\n");
    const status = await service.status(app1, { refresh: true });
    expect(status.imageRef).toBe(artifactImageRef(input?.artifactKey ?? ""));
    expect(status.imageId).toBe(IMAGE_ID_1);
    expect(status.mode).toBe("packages");
    expect(status.artifact).toMatchObject({ key: input?.artifactKey, sharedBy: 1 });
    expect(status.lock?.digest).toBe(computeLockDigest(LOCK_1));
    expect(status.lock?.summary?.entries[0]).toMatchObject({
      name: "@acme/tool",
      version: "1.0.2",
    });
    expect(status.stages.map((stage) => stage.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
    ]);
    const history = await service.history(app1);
    expect(history.records[0]).toMatchObject({
      status: "ready",
      result: "built",
      mode: "packages",
    });
    const log = await service.historyLog(app1, history.records[0]?.id ?? "");
    expect(log?.log).toContain("built package layer");

    // Second app resolving the same lock reuses the validated artifact instead of building.
    const second = await service.build(app2, "web2");
    expect(second.buildId).toBe("");
    expect(runner.buildCalls).toBe(1);
    const secondStatus = await service.status(app2);
    expect(secondStatus.imageRef).toBe(status.imageRef);
    expect(secondStatus.artifact?.sharedBy).toBe(2);
    const secondHistory = await service.history(app2, undefined);
    expect(secondHistory.records[0]).toMatchObject({ status: "ready", result: "reused" });

    // Explicit check with a newer lock records pending drift without switching the artifact.
    runner.lock = LOCK_2;
    const check = await service.check(app1);
    expect(check.notice).toBe("Package lock update available.");
    const drifted = await service.status(app1);
    expect(drifted.state).toBe("rebuild_required");
    expect(drifted.imageRef).toBe(status.imageRef);
    expect(drifted.pendingLock?.digest).toBe(computeLockDigest(LOCK_2));
    expect(drifted.driftReasons).toContain("packages");

    // A successful check failure keeps the factual state.
    runner.failResolve = "registry unavailable";
    const failedCheck = await service.check(app1);
    expect(failedCheck.tone).toBe("error");
    expect(failedCheck.notice).toContain("registry unavailable");
    expect((await service.status(app1)).pendingLock?.digest).toBe(computeLockDigest(LOCK_2));
    runner.failResolve = null;

    // Rebuild resolves the pending lock into a new artifact and clears pending drift.
    const rebuilt = await service.build(app1);
    expect(rebuilt.buildId).toBe("build-2");
    runner.finish("build-2", IMAGE_ID_2, "built upgraded layer\\n");
    const upgraded = await service.status(app1, { refresh: true });
    expect(upgraded.imageRef).not.toBe(status.imageRef);
    expect(upgraded.lock?.digest).toBe(computeLockDigest(LOCK_2));
    expect(upgraded.pendingLock).toBeNull();
    expect((upgraded.lock?.summary?.entries[0] as { version?: string } | undefined)?.version).toBe(
      "1.0.3",
    );
  });

  it("repairs a missing current artifact from the stored lock only when base is unchanged", async () => {
    const { service, runner, app1 } = await setup();
    await service.build(app1);
    runner.finish("build-1", IMAGE_ID_1);
    const first = await service.status(app1, { refresh: true });
    const ref = first.imageRef;
    if (ref === null) throw new Error("missing ref");
    runner.local.delete(ref);
    runner.lock = LOCK_2;
    const resolveBefore = runner.resolveCalls;
    const repair = await service.build(app1);
    expect(repair.buildId).toBe("build-2");
    expect(runner.resolveCalls).toBe(resolveBefore);
    expect(runner.buildInputs[1]).toMatchObject({
      artifactKey: runner.buildInputs[0]?.artifactKey,
      lock: LOCK_1,
    });
    runner.finish("build-2", IMAGE_ID_2);
    const repaired = await service.status(app1, { refresh: true });
    expect(repaired.imageRef).toBe(ref);
    expect(repaired.imageId).toBe(IMAGE_ID_2);
  });
});
