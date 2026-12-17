import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PACKAGES_RECIPE_VERSION, RESOLVE_RESULT_PREFIX } from "../src/packages/recipe.js";
import {
  artifactImageRef,
  computeArtifactKey,
  computeLockDigest,
  normalizePackageLock,
} from "../src/packages/specs.js";
import type { PackageLock, PackagePlan } from "../src/packages/types.js";
import { BuildRecordStore } from "../src/runner/build-records.js";
import type {
  DockerBuildOptions,
  DockerBuildResult,
  DockerContainerCreateOptions,
  DockerContainerInspect,
  DockerContainerSummary,
  DockerImageInspect,
  DockerLogs,
  DockerNetworkSpec,
  DockerRuntime,
  DockerSystemDf,
} from "../src/runner/docker.js";
import { ImageBuildService, type RunnerImageRecord } from "../src/runner/images.js";
import type { RunnerConfig } from "../src/runner/validate.js";
import { RECORD_VERSION } from "../src/runner/versions.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const BASE_ID = `sha256:${"b".repeat(64)}`;
const BASE_DIGEST = `sha256:${"c".repeat(64)}`;
const LOCK: PackageLock = {
  npm: {
    name: "hanse-resolve",
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@acme/tool": "~1.0.0" } },
      "node_modules/@acme/tool": { version: "1.0.2" },
    },
  },
  pip: "schema==2.4.1 --hash=sha256:abcd",
};

function config(dir: string): RunnerConfig {
  return {
    token: "runtime-token",
    hostWorkspace: path.join(dir, "workspace"),
    hostAgents: path.join(dir, "agents"),
    allowedImages: new Set(["agent-default:test"]),
    defaultImage: "agent-default:test",
    coordinatorContainer: "hanse",
    dockerSocket: "/var/run/docker.sock",
    dockerApiVersion: "v1.41",
    buildRecordsDir: path.join(dir, "records"),
  };
}

class FakeDocker implements DockerRuntime {
  readonly creates: DockerContainerCreateOptions[] = [];
  readonly builds: DockerBuildOptions[] = [];
  readonly inspected = new Map<string, DockerImageInspect>();
  readonly removed: string[] = [];
  readonly tags: Array<{ source: string; target: string }> = [];
  failValidation = false;
  buildError: string | null = null;
  buildCount = 0;

  async version(): Promise<string> {
    return "1.44";
  }
  async ensureNetwork(_spec: DockerNetworkSpec): Promise<void> {}
  async removeNetwork(_name: string): Promise<void> {}
  async connectNetwork(): Promise<void> {}
  async disconnectNetwork(): Promise<void> {}
  async systemDf(): Promise<DockerSystemDf> {
    return { Images: [], BuildCache: [], LayersSize: 0 };
  }
  async inspectImage(reference: string): Promise<DockerImageInspect | undefined> {
    return this.inspected.get(reference);
  }
  async tagImage(source: string, target: string): Promise<void> {
    this.tags.push({ source, target });
    const inspected = this.inspected.get(source);
    if (inspected?.Id !== undefined) {
      this.inspected.set(target, { ...inspected, Id: inspected.Id });
    }
  }
  async removeImage(referenceOrId: string): Promise<void> {
    this.removed.push(referenceOrId);
    this.inspected.delete(referenceOrId);
  }
  async buildImage(options: DockerBuildOptions): Promise<DockerBuildResult> {
    this.builds.push(options);
    this.buildCount += 1;
    if (this.buildError !== null) return { imageId: null, logs: "", error: this.buildError };
    const imageId = `sha256:${String(this.buildCount).repeat(64).slice(0, 64)}`;
    this.inspected.set(options.tag, { Id: imageId, Config: { Labels: options.labels } });
    return { imageId, logs: "built packages\n", error: null };
  }
  async createContainer(options: DockerContainerCreateOptions): Promise<string> {
    this.creates.push(options);
    return `container-${this.creates.length}`;
  }
  async startContainer(): Promise<void> {}
  async stopContainer(): Promise<void> {}
  async removeContainer(): Promise<void> {}
  async inspectContainer(): Promise<DockerContainerInspect | undefined> {
    return undefined;
  }
  async listContainers(): Promise<DockerContainerSummary[]> {
    return [];
  }
  async waitContainer(): Promise<{ StatusCode?: number }> {
    return { StatusCode: 0 };
  }
  async logs(id: string): Promise<DockerLogs> {
    const create = this.creates[Number(id.split("-")[1]) - 1];
    if (create?.env.HANSE_PACKAGE_REQUEST_B64 !== undefined) {
      const payload = Buffer.from(JSON.stringify({ lock: LOCK }), "utf8").toString("base64");
      return { logs: `${RESOLVE_RESULT_PREFIX}${payload}\n`, truncated: false };
    }
    if (this.failValidation) {
      return { logs: "incompatible image: missing opencode\n", truncated: false };
    }
    return { logs: "hanse image validation passed\n", truncated: false };
  }
}

async function waitForRecord(
  service: ImageBuildService,
  buildId: string,
  predicate: (record: RunnerImageRecord) => boolean,
): Promise<RunnerImageRecord> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const record = service.getBuild(buildId);
    if (record !== undefined && predicate(record)) return record;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("record did not reach expected state");
}

function request(plan: PackagePlan, identity: { kind: "manifest" | "image"; value: string }) {
  return {
    baseImage: "agent-default:test",
    baseImageId: BASE_ID,
    baseIdentityKind: identity.kind,
    baseIdentityValue: identity.value,
    recipeVersion: PACKAGES_RECIPE_VERSION,
    packages: plan,
  };
}

function buildRequest(kind: "manifest" | "image", identityValue: string) {
  const lock = normalizePackageLock(LOCK);
  const lockDigest = computeLockDigest(lock);
  const artifactKey = computeArtifactKey({
    recipeVersion: PACKAGES_RECIPE_VERSION,
    baseIdentityKind: kind,
    baseIdentityValue: identityValue,
    lockDigest,
  });
  return {
    artifactKey,
    recipeVersion: PACKAGES_RECIPE_VERSION,
    baseImage: "agent-default:test",
    baseImageId: BASE_ID,
    baseIdentityKind: kind,
    baseIdentityValue: identityValue,
    lock,
  };
}

describe("runner package resolution and builds", () => {
  it("resolves in a bounded one-shot container and summarizes the lock", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const docker = new FakeDocker();
    docker.inspected.set(BASE_ID, { Id: BASE_ID });
    const service = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
    });
    const result = await service.resolvePackages(
      request(
        { npm: ["@acme/tool@~1.0.0"], pip: ["schema>=2,<3"] },
        {
          kind: "image",
          value: BASE_ID,
        },
      ),
    );
    expect(result.lock).toEqual(LOCK);
    expect(result.summary).toMatchObject({ direct: 2, transitive: 0 });
    expect(result.summary.entries).toEqual([
      expect.objectContaining({ manager: "npm", name: "@acme/tool", version: "1.0.2" }),
      expect.objectContaining({ manager: "pip", name: "schema", version: "2.4.1" }),
    ]);
    const create = docker.creates[0];
    expect(create?.user).toBe("1000:1000");
    expect(create?.binds).toEqual([]);
    expect(create?.labels?.["hanse.app.id"]).toBeUndefined();
    expect(create?.networkMode).toBe("hanse-build");
  });

  it("builds a global artifact record v2, retags after validation, and cleans temp tags", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const docker = new FakeDocker();
    docker.inspected.set(BASE_ID, { Id: BASE_ID });
    docker.inspected.set(`agent-default:test@${BASE_DIGEST}`, { Id: BASE_ID });
    const service = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
      tagImage: (source, target) => docker.tagImage(source, target),
      removeImage: (ref) => docker.removeImage(ref),
    });
    const started = await service.startPackages(buildRequest("manifest", BASE_DIGEST));
    expect(started.appId).toBeNull();
    expect(started.targetRef).toBe(
      artifactImageRef(buildRequest("manifest", BASE_DIGEST).artifactKey),
    );
    const ready = await waitForRecord(
      service,
      started.buildId,
      (record) => record.status === "ready",
    );
    expect(ready.appId).toBeNull();
    expect(ready.buildMode).toBe("packages");
    expect(ready.imageRef).toBe(started.targetRef);
    expect(ready.imageId).toMatch(/^sha256:/);
    expect(ready.baseImageId).toBe(BASE_ID);
    expect(docker.builds[0]?.labels?.["hanse.app.id"]).toBeUndefined();
    expect(docker.builds[0]?.labels?.["hanse.artifact.key"]).toBeTruthy();
    expect(docker.builds[0]?.labels?.["hanse.recipe.version"]).toBe(PACKAGES_RECIPE_VERSION);
    expect(docker.builds[0]?.baseImage).toBe(`agent-default:test@${BASE_DIGEST}`);
    expect(docker.builds[0]?.buildArgs).toEqual({
      HANSE_BASE: `agent-default:test@${BASE_DIGEST}`,
    });
    const syntheticTar = docker.builds[0]?.tar.toString("utf8") ?? "";
    expect(syntheticTar).toContain("Dockerfile");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is intentional
    expect(syntheticTar).toContain("ARG HANSE_BASE\nFROM ${HANSE_BASE}");
    expect(syntheticTar).toContain("package.json");
    expect(syntheticTar).toContain("package-lock.json");
    expect(syntheticTar).toContain("requirements.txt");
    expect(syntheticTar).toContain("USER 1000:1000");
    expect(docker.builds[0]?.tag).toContain("hanse-artifact-build-");
    expect(docker.tags).toEqual([{ source: docker.builds[0]?.tag, target: started.targetRef }]);
    expect(docker.removed).toContain(docker.builds[0]?.tag);
    // Record file is version 2 and reloads with nullable appId.
    const file = path.join(dir, "records", `${started.buildId}.json`);
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(RECORD_VERSION);
    const reloaded = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
    });
    expect(reloaded.getBuild(started.buildId)).toMatchObject({
      status: "ready",
      appId: null,
      buildMode: "packages",
    });
  });

  it("uses an ephemeral verified base tag for image-only identity and cleans it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const docker = new FakeDocker();
    docker.inspected.set(BASE_ID, { Id: BASE_ID });
    const service = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
      tagImage: (source, target) => docker.tagImage(source, target),
      removeImage: (ref) => docker.removeImage(ref),
    });
    const started = await service.startPackages(buildRequest("image", BASE_ID));
    await waitForRecord(service, started.buildId, (record) => record.status === "ready");
    const baseTag = docker.tags.find((entry) => entry.target.startsWith("hanse-base-"));
    expect(baseTag).toEqual({ source: BASE_ID, target: expect.stringMatching(/^hanse-base-/) });
    expect(docker.builds[0]?.baseImage).toBe(baseTag?.target);
    expect(docker.removed).toContain(baseTag?.target);
  });

  it("marks failed validation as error and removes only the candidate tag", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const docker = new FakeDocker();
    docker.inspected.set(BASE_ID, { Id: BASE_ID });
    docker.inspected.set(`agent-default:test@${BASE_DIGEST}`, { Id: BASE_ID });
    docker.failValidation = true;
    const service = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
      tagImage: (source, target) => docker.tagImage(source, target),
      removeImage: (ref) => docker.removeImage(ref),
    });
    const started = await service.startPackages(buildRequest("manifest", BASE_DIGEST));
    const failed = await waitForRecord(
      service,
      started.buildId,
      (record) => record.status === "error",
    );
    expect(failed.imageRef).toBeNull();
    expect(failed.error).toContain("incompatible image");
    expect(
      docker.tags.some(
        (entry) => entry.target.startsWith("hanse-artifact-") && !entry.target.includes("build"),
      ),
    ).toBe(false);
    expect(docker.removed).toContain(docker.builds[0]?.tag);
  });

  it("dual-reads persisted v1 Dockerfile records alongside v2 package records", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const records = path.join(dir, "records");
    mkdirSync(records, { recursive: true });
    writeFileSync(
      path.join(records, "old-build.json"),
      JSON.stringify({
        version: 1,
        appId: "project:app",
        status: "ready",
        imageRef: "hanse-app-project-app-hash:old-build",
        imageId: `sha256:${"9".repeat(64)}`,
        buildId: "old-build",
        logs: "old log",
        error: null,
        updatedAt: "2026-10-01T00:00:00.000Z",
        targetRef: "hanse-app-project-app-hash:old-build",
        specHash: "a".repeat(64),
        specHashVersion: 3,
        hashVersion: 3,
        baseKind: "default",
        baseRef: "agent-default:test",
        baseDigest: null,
      }),
      "utf8",
    );
    const store = new BuildRecordStore({
      dir: records,
      now: () => Date.parse("2026-10-02T00:00:00.000Z"),
    });
    const loaded = store.load();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      appId: "project:app",
      status: "ready",
      buildMode: "dockerfile",
      imageRef: "hanse-app-project-app-hash:old-build",
    });
  });

  it("rejects tampered artifact keys and network-disabled resolution", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-pkg-"));
    dirs.push(dir);
    const docker = new FakeDocker();
    docker.inspected.set(BASE_ID, { Id: BASE_ID });
    const service = new ImageBuildService({
      config: config(dir),
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
    });
    await expect(
      service.startPackages({
        ...buildRequest("manifest", BASE_DIGEST),
        artifactKey: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ status: 400, code: "artifact_key_mismatch" });
    const noNetwork = new ImageBuildService({
      config: { ...config(dir), buildNetwork: "none" },
      build: docker,
      validation: docker,
      inspectImage: (ref) => docker.inspectImage(ref),
    });
    await expect(
      noNetwork.resolvePackages(
        request({ npm: ["@acme/tool@1.0.0"] }, { kind: "manifest", value: BASE_DIGEST }),
      ),
    ).rejects.toMatchObject({ code: "package_network_unavailable" });
  });
});
