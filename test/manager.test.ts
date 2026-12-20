import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeClientError } from "../src/agent/client.js";
import { type EnsureAppOptions, stoppedStatus } from "../src/agent/protocol.js";
import { computeSpecHash } from "../src/agent/spec.js";
import { DeploymentInProgressError, DeploymentLock } from "../src/coordinator/deployment-lock.js";
import { LifecycleActivity } from "../src/coordinator/lifecycle-activity.js";
import { TerminalSessionRegistry } from "../src/http/terminal.js";
import {
  DefaultImageUnavailableError,
  ImageNotReadyError,
  type ImageStateView,
} from "../src/images/service.js";
import type { Logger } from "../src/logging/logger.js";
import { mintAgentToken, verifyAgentToken } from "../src/mcp/agent-tokens.js";
import { ModelProviderService } from "../src/model-providers/index.js";
import type {
  ContextMonitorLike,
  ContextMonitorOptions,
  ContextPolicy,
  ContextSnapshot,
} from "../src/opencode/context.js";
import { authorizationFor, setEndpointAuthorization } from "../src/opencode/endpoint-auth.js";
import type { HanseEvent } from "../src/opencode/events.js";
import { resolveInstanceEnv } from "../src/opencode/instance.js";
import {
  AgentStartingError,
  AgentTokenReconcileError,
  AgentTransitioningError,
  DeletionPendingError,
  ImageRollbackIncompleteError,
  ImageRollbackRestoreError,
  type InstanceImageSource,
  InstanceManager,
  type ManagedApp,
  type OmoProfileSource,
  RestartInProgressError,
  resolveRuntimeResources,
  type SettingsSource,
  settingsHashFor,
  verifyAgentModels,
} from "../src/opencode/manager.js";
import type { OmoProfileInput, OmoProfileResult } from "../src/opencode/omo-profile.js";
import {
  ATTACHMENTS_POLICY_VERSION,
  BASH_DENY_PROBES,
  credentialDenyPatterns,
  type VerifyPolicyOptions,
} from "../src/opencode/policy.js";
import { processEvents } from "../src/opencode/process-events.js";
import {
  hashFileContent,
  PROCESS_RULE_HASH,
  PROCESS_RULE_TEXT,
  processRuleAppliedPath,
  processRulePath,
  readAppliedRule,
  readProcessRule,
  writeAppliedRule,
  writeProcessRule,
} from "../src/opencode/process-rules.js";
import { SessionNoticeStore, SessionResumeStore } from "../src/opencode/recovery.js";
import type { PreviewCleanup } from "../src/preview/types.js";
import { hashValue } from "../src/settings/hash.js";
import type {
  EffectiveSettings,
  EffectiveValue,
  LaunchSettingsSnapshot,
} from "../src/settings/types.js";
import {
  type ResolvedSkills,
  type SkillApplyOptions,
  type SkillMaterializeResult,
  SkillService,
  type SkillSource,
  type SkillTarget,
  type SkillWarning,
} from "../src/skills/index.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";
import {
  type ProcessEvent,
  readAppliedLaunchHash,
  readProcess,
  readProcessEvents,
} from "../src/store/process.js";
import type { WebToolConfig } from "../src/web/types.js";
import { FakeAgentRuntime } from "./fixtures/fake-runtime.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const APP: ManagedApp = {
  id: "p:web",
  projectId: "p",
  appKey: "web",
  appDir: "/srv/apps/web",
};

function value<T>(item: T): EffectiveValue<T> {
  return { value: item, state: "set", source: "global", sources: ["global"] };
}

interface FakeSettings extends SettingsSource {
  setModel(model: string): void;
  setSearch(search: WebToolConfig | null): void;
  setGitAuthHash(hash: string): void;
  setContext(enabled: boolean, percent: number): void;
  setMemoryMb(mb: number): void;
}

function fakeSettings(
  options: {
    model?: string;
    search?: WebToolConfig | null;
    gitAuth?: LaunchSettingsSnapshot["gitAuth"];
    gitAuthHash?: string;
    gitIdentity?: { name?: string | null; email?: string | null };
    context?: { enabled?: boolean; percent?: number };
    memoryMb?: number;
  } = {},
): FakeSettings {
  let model = options.model ?? "deepseek/deepseek-flash";
  let search: WebToolConfig | null = options.search ?? { driver: "builtin" };
  const gitAuth = options.gitAuth ?? {};
  let gitAuthHash = options.gitAuthHash ?? "git-auth-hash";
  let contextEnabled = options.context?.enabled ?? false;
  let contextPercent = options.context?.percent ?? 80;
  let memoryMb = options.memoryMb ?? 2048;
  const settings: FakeSettings = {
    setModel(next) {
      model = next;
    },
    setSearch(next) {
      search = next;
    },
    setGitAuthHash(next) {
      gitAuthHash = next;
    },
    setContext(nextEnabled, nextPercent) {
      contextEnabled = nextEnabled;
      contextPercent = nextPercent;
    },
    setMemoryMb(next) {
      memoryMb = next;
    },
    snapshot: (_target): LaunchSettingsSnapshot => {
      const effective: EffectiveSettings = {
        llm: { model: value(model) },
        web: { search: value(search), fetch: value({ driver: "builtin" }) },
        context: {
          autoCompact: { enabled: value(contextEnabled), percent: value(contextPercent) },
        },
        git: {
          user: {
            name: value(options.gitIdentity?.name ?? null),
            email: value(options.gitIdentity?.email ?? null),
          },
        },
        runtime: { memoryMb: value(memoryMb) },
      };
      return {
        resolved: {
          effective,
          scoped: {},
          providerKeys: {},
          gitAuth: {
            ssh: { state: "missing", kind: "ssh" },
            https: { state: "missing", kind: "https" },
          },
          gitAuthScoped: {
            ssh: { global: "absent", project: "absent", app: "absent" },
            https: { global: "absent", project: "absent", app: "absent" },
          },
          warnings: [],
        },
        mergedAuth: { deepseek: { type: "api", key: "sk-test" } },
        authHash: "auth-hash",
        providerKeys: new Map(),
        gitAuth,
        gitAuthHash,
      };
    },
  };
  if (options.context !== undefined) {
    settings.contextPolicy = (): ContextPolicy => ({
      enabled: contextEnabled,
      percent: contextPercent,
      model,
      enabledSource: "global",
      percentSource: "global",
    });
  }
  return settings;
}

interface FakeProfiles {
  source: OmoProfileSource;
  ensures: OmoProfileInput[];
  writePaths: (string | undefined)[];
  previews: OmoProfileInput[];
}

function fakeProfiles(
  options: { applied?: boolean; warning?: string; contentHash?: string } = {},
): FakeProfiles {
  const ensures: OmoProfileInput[] = [];
  const writePaths: (string | undefined)[] = [];
  const previews: OmoProfileInput[] = [];
  const applied = options.applied ?? true;
  const contentHash = options.contentHash ?? "profile-hash";
  const result = (): OmoProfileResult => ({
    name: "hanse-app-test",
    applied,
    contentHash,
    ...(options.warning === undefined ? {} : { warning: options.warning }),
  });
  return {
    ensures,
    writePaths,
    previews,
    source: {
      ensure: async (input, writePath) => {
        ensures.push(input);
        writePaths.push(writePath);
        return result();
      },
      preview: (input) => {
        previews.push(input);
        return result();
      },
    },
  };
}

interface FakeSkills {
  source: SkillSource;
  probes: Array<{ target: SkillTarget; xdgConfigHome: string; options: SkillApplyOptions }>;
  applies: Array<{ target: SkillTarget; xdgConfigHome: string; options: SkillApplyOptions }>;
  hashes: SkillTarget[];
  setHash(hash: string | undefined): void;
  setWarnings(warnings: SkillWarning[]): void;
  failProbe?: Error;
  failApply?: Error;
}

function fakeSkills(initialHash: string | undefined = "skills-hash", order?: string[]): FakeSkills {
  let hash = initialHash;
  let warnings: SkillWarning[] = [];
  const probes: FakeSkills["probes"] = [];
  const applies: FakeSkills["applies"] = [];
  const hashes: SkillTarget[] = [];
  const resolved = (target: SkillTarget): ResolvedSkills => ({
    scope:
      target.appKey === undefined ? (target.projectId === undefined ? "global" : "project") : "app",
    effective: [],
    rows: [],
    disabled: [],
    warnings: [],
  });
  const result = (): SkillMaterializeResult => ({
    hash,
    written: [],
    removed: [],
    preserved: [],
    warnings: [...warnings],
  });
  const fake: FakeSkills = {
    probes,
    applies,
    hashes,
    setHash(next) {
      hash = next;
    },
    setWarnings(next) {
      warnings = next;
    },
    source: {
      capture: (target) => ({
        hash,
        capturedAt: new Date(0).toISOString(),
        resolved: resolved(target),
        managed: [],
        external: [],
      }),
      resolve: (target) => resolved(target),
      preview: (target) => ({ resolved: resolved(target), warnings: [] }),
      hash: (target) => {
        hashes.push(target);
        return hash;
      },
      probe: (target, xdgConfigHome, options) => {
        order?.push("probe");
        probes.push({ target, xdgConfigHome, options });
        if (fake.failProbe !== undefined) throw fake.failProbe;
        return result();
      },
      apply: (target, xdgConfigHome, options) => {
        order?.push("apply");
        applies.push({ target, xdgConfigHome, options });
        if (fake.failApply !== undefined) throw fake.failApply;
        return result();
      },
    },
  };
  return fake;
}

interface Fixture {
  manager: InstanceManager;
  runtime: FakeAgentRuntime;
  db: SqliteDatabase;
  dir: string;
}

function fixture(
  runtime: FakeAgentRuntime = new FakeAgentRuntime(),
  settings?: SettingsSource,
  profiles?: OmoProfileSource,
  modelVerifier?: (endpoint: string, expected: string) => Promise<string[]>,
  verify: (options: VerifyPolicyOptions) => Promise<string[]> = async () => [],
  hostPaths?: {
    hostWorkspace: string;
    hostAgents: string;
    workspaceRoot: string;
    hostMounts?: string;
  },
  monitorOptions?: {
    monitorFactory?: (options: ContextMonitorOptions) => ContextMonitorLike;
    enableContextMonitors?: boolean;
  },
  skills?: SkillSource | ((db: SqliteDatabase) => SkillSource),
  lifecycle?: { deploymentLock?: DeploymentLock; lifecycleActivity?: LifecycleActivity },
  logger?: Logger,
  previews?: PreviewCleanup,
  dispatch?: (
    endpoint: string,
    sessionId: string,
    text: string,
    messageID: string,
    options?: { timeoutMs?: number; maxBytes?: number },
    model?: string,
    parts?: Array<{ type: string; text?: string; [key: string]: unknown }>,
  ) => Promise<void>,
  waitForReady?: (appId: string, endpoint: string) => Promise<void>,
  activity?: { touch(appId: string, reason: string): void },
  terminalSessions?: TerminalSessionRegistry,
): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-manager-"));
  dirs.push(dir);
  const db = openDatabase(":memory:");
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(dir, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:web','p','web','apps/web','AGENTS.md',?)",
  ).run(now);
  const skillsSource = typeof skills === "function" ? skills(db) : skills;
  const manager = new InstanceManager(db, dir, {
    runtime,
    verify,
    settings,
    omoProfiles: profiles,
    modelVerifier,
    workspaceRoot: hostPaths?.workspaceRoot ?? "/srv",
    ...(hostPaths === undefined
      ? {}
      : {
          hostWorkspace: hostPaths.hostWorkspace,
          hostAgents: hostPaths.hostAgents,
          ...(hostPaths.hostMounts === undefined ? {} : { hostMounts: hostPaths.hostMounts }),
        }),
    ...monitorOptions,
    ...(skillsSource === undefined ? {} : { skills: skillsSource }),
    ...(lifecycle === undefined ? {} : lifecycle),
    ...(logger === undefined ? {} : { logger }),
    ...(previews === undefined ? {} : { previews }),
    ...(dispatch === undefined ? {} : { sendPromptAsync: dispatch }),
    ...(waitForReady === undefined ? {} : { waitForReady }),
    ...(activity === undefined ? {} : { activity }),
    ...(terminalSessions === undefined ? {} : { terminalSessions }),
  });
  return { manager, runtime, db, dir };
}

function previewFixture(runtime: FakeAgentRuntime, previews: PreviewCleanup): Fixture {
  return fixture(
    runtime,
    fakeSettings(),
    fakeProfiles().source,
    undefined,
    async () => [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    previews,
  );
}

function instanceState(db: SqliteDatabase): string | undefined {
  const row = db
    .prepare("SELECT COALESCE(runtime_state, state) AS state FROM instances WHERE app_id = 'p:web'")
    .get() as { state: string } | undefined;
  return row?.state;
}

function maxProcessEventId(db: SqliteDatabase): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(id), 0) AS id FROM agent_run_events WHERE app_id = ?")
    .get(APP.id) as { id: number };
  return row.id;
}

function processEventsAfter(db: SqliteDatabase, afterId: number): ProcessEvent[] {
  return readProcessEvents(db, APP.id, { limit: 100 }).events.filter((event) => event.id > afterId);
}

function processEventCount(db: SqliteDatabase): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM agent_run_events WHERE app_id = ?")
    .get(APP.id) as { count: number };
  return row.count;
}

function overlayOf(spec: { env: Record<string, string> }): Record<string, unknown> {
  return JSON.parse(spec.env.OPENCODE_CONFIG_CONTENT ?? "{}") as Record<string, unknown>;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function markRuntimeStopped(runtime: FakeAgentRuntime, appId: string): void {
  const status = runtime.statuses.get(appId);
  if (status === undefined) throw new Error("missing runtime status");
  runtime.statuses.set(appId, { ...status, state: "stopped", endpoint: null });
}

function imageStateView(overrides: Partial<ImageStateView> = {}): ImageStateView {
  return {
    appId: "p:web",
    appKey: "web",
    status: "ready",
    imageRef: "hanse-app-p:web:build-1",
    imageId: "sha256:one",
    buildId: null,
    hash: null,
    currentHash: null,
    baseDigest: null,
    builtAt: null,
    error: null,
    updatedAt: null,
    previousImageRef: null,
    previousImageBuiltAt: null,
    runnerAvailable: true,
    buildConfigured: true,
    state: "current",
    running: true,
    usableImageRef: "hanse-app-p:web:build-1",
    targetImageId: "sha256:one",
    appliedImageId: "sha256:one",
    hashVersion: 2,
    currentBaseDigest: null,
    baseKind: null,
    baseRef: null,
    baseDrift: null,
    hashDrift: null,
    blocked: false,
    selectedImage: "present",
    imageBuildId: null,
    latestBuildImageId: null,
    ...overrides,
  };
}

class FakeImages implements InstanceImageSource {
  readonly adoptCalls: string[] = [];
  readonly stateCalls: string[] = [];
  readonly order: string[] = [];
  view: ImageStateView;
  onAdopt?: (appId: string) => void;
  onImageState?: (appId: string) => ImageStateView | Promise<ImageStateView>;

  constructor(view: ImageStateView = imageStateView()) {
    this.view = view;
  }

  async adoptBuild(appId: string): Promise<boolean> {
    this.order.push("adopt");
    this.adoptCalls.push(appId);
    this.onAdopt?.(appId);
    return true;
  }

  async imageState(appId: string): Promise<ImageStateView> {
    this.order.push("state");
    this.stateCalls.push(appId);
    if (this.onImageState !== undefined) {
      return this.onImageState(appId);
    }
    return this.view;
  }
}

interface FakeMonitor extends ContextMonitorLike {
  options: ContextMonitorOptions;
  startCount: number;
  stopCount: number;
}

function snapshotStub(sessionID: string): ContextSnapshot {
  return {
    sessionID,
    state: "unknown",
    used: null,
    limit: null,
    percent: null,
    model: null,
    status: "unknown",
    topLevel: false,
    activeChildren: false,
    pendingTask: false,
    updatedAt: new Date(0).toISOString(),
    lastCompactedAt: null,
    lastError: null,
    autoCompact: { enabled: false, percent: 80, source: "default", percentSource: "default" },
  };
}

function fakeMonitorFactory(): {
  monitors: FakeMonitor[];
  factory: (options: ContextMonitorOptions) => ContextMonitorLike;
} {
  const monitors: FakeMonitor[] = [];
  return {
    monitors,
    factory: (options) => {
      const monitor: FakeMonitor = {
        options,
        startCount: 0,
        stopCount: 0,
        start() {
          this.startCount += 1;
        },
        stop() {
          this.stopCount += 1;
        },
        snapshot: async (sessionID) => snapshotStub(sessionID),
        compact: async () => ({ accepted: true }),
        sessionActivity: async () => ({ activeChildren: false, pendingTask: false, known: true }),
      };
      monitors.push(monitor);
      return monitor;
    },
  };
}

describe("InstanceManager lifecycle", () => {
  it("single-flights concurrent ensure calls and builds the runtime spec", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4100");
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, dir } = fixture(runtime, settings, profiles.source);

    const [first, second] = await Promise.all([manager.ensure(APP), manager.ensure(APP)]);

    expect(runtime.ensured).toHaveLength(1);
    expect(first).toBe(second);
    expect(manager.isRunning(APP.id)).toBe(true);
    expect(authorizationFor(first)).toMatch(/^Basic /);

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    expect(spec).toMatchObject({
      appId: "p:web",
      image: process.env.HANSE_AGENT_IMAGE?.trim() || "agent-default",
      pathMode: "container",
      appDir: "/srv/apps/web",
      stateDir: path.join(dir, "p", "web", "state"),
      networkName: "agents",
    });
    expect(spec.port).toBeUndefined();
    expect(spec.resources).toEqual({
      memoryBytes: 2048 * 1024 * 1024,
      nanoCpus: 2_000_000_000,
      pidsLimit: 512,
    });
    expect(spec.labels).toMatchObject({
      "hanse.managed": "true",
      "hanse.app.id": "p:web",
    });
    const { specHash, ...hashable } = spec;
    expect(computeSpecHash(hashable)).toBe(specHash);

    const overlay = overlayOf(spec);
    expect(overlay.model).toBe("deepseek/deepseek-flash");
    expect(spec.env.OMO_PROFILE).toBe("hanse-app-test");
    expect(spec.env.HANSE_OPENCODE_AUTH_FILE).toBe(
      path.join(dir, "p", "web", "data", "opencode", "auth.json"),
    );
    expect(profiles.ensures).toHaveLength(1);
    expect(profiles.writePaths).toEqual([path.join(dir, "p", "web", "home", ".omo", "omo.jsonc")]);
    expect(readFileSync(path.join(dir, "p", "web", "data", "opencode", "auth.json"), "utf8")).toBe(
      JSON.stringify({ deepseek: { type: "api", key: "sk-test" } }),
    );
  });

  it("labels the runtime spec with the per-app host agents root", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "hanse-manager-host-"));
    dirs.push(base);
    const workspace = path.join(base, "workspace");
    const hostAgents = path.join(base, "agents");
    const appDir = path.join(workspace, "apps", "web");
    mkdirSync(appDir, { recursive: true });
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source, undefined, async () => [], {
      hostWorkspace: workspace,
      hostAgents,
      workspaceRoot: workspace,
    });

    await f.manager.ensure({ ...APP, appDir });

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    expect(spec.pathMode).toBe("host");
    expect(spec.labels["hanse.agents.root"]).toBe(path.join(hostAgents, "p", "web"));
  });

  it("keeps the MCP endpoint and token file inside the config overlay", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);

    await manager.ensure(APP);

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const overlay = overlayOf(spec) as {
      mcp?: { hanse?: { environment?: Record<string, string> } };
    };
    expect(overlay.mcp?.hanse?.environment).toEqual({
      HANSE_MCP_API_BASE: "http://127.0.0.1:8787",
      HANSE_AGENT_TOKEN_FILE: tokenFile,
    });
    for (const key of [
      "HANSE_DB",
      "HANSE_PROJECT_ID",
      "HANSE_APP_KEY",
      "HANSE_OPERATOR_TOKEN",
      "HANSE_RUNTIME_TOKEN",
      "HANSE_DB",
      "HANSE_STATE_HOME",
      "OPENCODE_AUTH_CONTENT",
      "HANSE_AUTH_FILE",
    ]) {
      expect(spec.env[key]).toBeUndefined();
    }
    expect(existsSync(tokenFile)).toBe(true);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    const token = readFileSync(tokenFile, "utf8");
    expect(verifyAgentToken(db, token)).toEqual({
      appId: "p:web",
      projectId: "p",
      appKey: "web",
    });
  });

  it("mints and reuses a 0600 opencode password file", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);

    await manager.ensure(APP);
    const passwordFile = path.join(dir, "p", "web", "state", "opencode-password");
    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    expect(spec.env.HANSE_OPENCODE_PASSWORD_FILE).toBe(passwordFile);
    expect(existsSync(passwordFile)).toBe(true);
    expect(statSync(passwordFile).mode & 0o777).toBe(0o600);
    const password = readFileSync(passwordFile, "utf8").trim();
    expect(password.length).toBeGreaterThan(0);

    await manager.stopApp(APP.id);
    await manager.ensure(APP);

    expect(readFileSync(passwordFile, "utf8").trim()).toBe(password);
  });

  it("honors HANSE_AGENT_API_BASE for the MCP endpoint", async () => {
    const previous = process.env.HANSE_AGENT_API_BASE;
    process.env.HANSE_AGENT_API_BASE = "http://hanse:8787";
    try {
      const runtime = new FakeAgentRuntime();
      const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source);
      await manager.ensure(APP);
      const spec = runtime.ensured[0];
      if (spec === undefined) throw new Error("missing runtime spec");
      const overlay = overlayOf(spec) as {
        mcp?: { hanse?: { environment?: Record<string, string> } };
      };
      expect(overlay.mcp?.hanse?.environment?.HANSE_MCP_API_BASE).toBe("http://hanse:8787");
    } finally {
      if (previous === undefined) delete process.env.HANSE_AGENT_API_BASE;
      else process.env.HANSE_AGENT_API_BASE = previous;
    }
  });

  it("uses HANSE_APP_* resources from the environment", async () => {
    const previous = {
      memory: process.env.HANSE_APP_MEMORY_MB,
      cpus: process.env.HANSE_APP_CPUS,
      pids: process.env.HANSE_APP_PIDS,
    };
    process.env.HANSE_APP_MEMORY_MB = "1024";
    process.env.HANSE_APP_CPUS = "1.5";
    process.env.HANSE_APP_PIDS = "256";
    try {
      const runtime = new FakeAgentRuntime();
      const { manager } = fixture(runtime);
      await manager.ensure(APP);
      expect(runtime.ensured[0]?.resources).toEqual({
        memoryBytes: 1024 * 1024 * 1024,
        nanoCpus: 1_500_000_000,
        pidsLimit: 256,
      });
    } finally {
      if (previous.memory === undefined) delete process.env.HANSE_APP_MEMORY_MB;
      else process.env.HANSE_APP_MEMORY_MB = previous.memory;
      if (previous.cpus === undefined) delete process.env.HANSE_APP_CPUS;
      else process.env.HANSE_APP_CPUS = previous.cpus;
      if (previous.pids === undefined) delete process.env.HANSE_APP_PIDS;
      else process.env.HANSE_APP_PIDS = previous.pids;
    }
  });

  it("prefers the effective runtime memory setting over the environment", async () => {
    const previous = process.env.HANSE_APP_MEMORY_MB;
    process.env.HANSE_APP_MEMORY_MB = "8192";
    try {
      const runtime = new FakeAgentRuntime();
      const { manager } = fixture(runtime, fakeSettings({ memoryMb: 512 }), fakeProfiles().source);
      await manager.ensure(APP);
      const spec = runtime.ensured[0];
      if (spec === undefined) throw new Error("missing runtime spec");
      expect(spec.resources).toEqual({
        memoryBytes: 512 * 1024 * 1024,
        nanoCpus: 2_000_000_000,
        pidsLimit: 512,
      });
      const { specHash, ...hashable } = spec;
      expect(computeSpecHash(hashable)).toBe(specHash);
    } finally {
      if (previous === undefined) delete process.env.HANSE_APP_MEMORY_MB;
      else process.env.HANSE_APP_MEMORY_MB = previous;
    }
  });

  it("normalizes the fallback memory default when no setting is available", async () => {
    const previous = process.env.HANSE_APP_MEMORY_MB;
    process.env.HANSE_APP_MEMORY_MB = "8192";
    try {
      expect(resolveRuntimeResources(process.env).memoryBytes).toBe(8192 * 1024 * 1024);
      expect(resolveRuntimeResources(process.env, 1024).memoryBytes).toBe(1024 * 1024 * 1024);
      process.env.HANSE_APP_MEMORY_MB = "127";
      expect(resolveRuntimeResources(process.env).memoryBytes).toBe(2048 * 1024 * 1024);
      process.env.HANSE_APP_MEMORY_MB = "1.5";
      expect(resolveRuntimeResources(process.env).memoryBytes).toBe(2048 * 1024 * 1024);
    } finally {
      if (previous === undefined) delete process.env.HANSE_APP_MEMORY_MB;
      else process.env.HANSE_APP_MEMORY_MB = previous;
    }
  });

  it("changes the launch fingerprint and pending restart when memory changes", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings({ memoryMb: 512 });
    const profiles = fakeProfiles();
    const { manager } = fixture(runtime, settings, profiles.source);
    const before = manager.launchFingerprint(manager.launchSnapshot(APP));
    expect(manager.launchSnapshot(APP).resources.memoryBytes).toBe(512 * 1024 * 1024);

    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    settings.setMemoryMb(1024);
    expect(manager.launchSnapshot(APP).resources.memoryBytes).toBe(1024 * 1024 * 1024);
    expect(manager.launchFingerprint(manager.launchSnapshot(APP))).not.toBe(before);
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
  });

  it("returns an existing running endpoint without re-ensuring", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager } = fixture(runtime, settings, profiles.source);

    const first = await manager.ensure(APP);
    const second = await manager.ensure(APP);

    expect(second).toBe(first);
    expect(runtime.ensured).toHaveLength(1);
    settings.setModel("deepseek/deepseek-pro");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
    await expect(manager.ensure(APP)).resolves.toBe(first);
    expect(runtime.ensured).toHaveLength(1);
  });

  it("re-ensures a container the runtime reports as merely starting", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const first = await manager.ensure(APP);
    const starting = runtime.statuses.get(APP.id);
    if (starting === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...starting, state: "starting" });

    await expect(manager.ensure(APP)).resolves.toBe(first);

    expect(runtime.deleted).toContain(APP.id);
    expect(runtime.ensured).toHaveLength(2);
  });

  it("reuses the token file when a new manager starts against the same state", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);

    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const token = readFileSync(tokenFile, "utf8");
    const restarted = new InstanceManager(db, dir, {
      runtime,
      verify: async () => [],
      workspaceRoot: "/srv",
    });
    await expect(restarted.ensure(APP)).resolves.toBe(endpoint);

    expect(runtime.ensured).toHaveLength(1);
    expect(readFileSync(tokenFile, "utf8")).toBe(token);
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(authorizationFor(endpoint)).toMatch(/^Basic /);
  });

  it("probes before teardown and applies after delete before ensure", async () => {
    const order: string[] = [];
    class OrderedRuntime extends FakeAgentRuntime {
      override async ensure(spec: Parameters<FakeAgentRuntime["ensure"]>[0]) {
        order.push("ensure");
        return super.ensure(spec);
      }
      override async delete(appId: string) {
        order.push("delete");
        return super.delete(appId);
      }
    }
    const runtime = new OrderedRuntime();
    const skills = fakeSkills("skills-one", order);
    const { manager } = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    markRuntimeStopped(runtime, APP.id);
    order.length = 0;

    await manager.ensure(APP);

    expect(order).toEqual(["probe", "delete", "apply", "ensure"]);
    expect(skills.probes).toHaveLength(2);
    expect(skills.applies).toHaveLength(2);
  });

  it("does not probe or apply when reconnecting to a running agent", async () => {
    const order: string[] = [];
    const skills = fakeSkills("skills-one", order);
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    order.length = 0;
    skills.probes.length = 0;
    skills.applies.length = 0;

    await manager.ensure(APP);

    expect(order).toEqual([]);
    expect(skills.probes).toHaveLength(0);
    expect(skills.applies).toHaveLength(0);
  });

  it("aborts before teardown when the skills probe fails", async () => {
    const order: string[] = [];
    const skills = fakeSkills("skills-one", order);
    const runtime = new FakeAgentRuntime();
    const { manager } = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    markRuntimeStopped(runtime, APP.id);
    order.length = 0;
    runtime.deleted.length = 0;
    skills.failProbe = new Error("staging write failed");

    await expect(manager.ensure(APP)).rejects.toThrow(
      /^skills_materialize_failed: staging write failed$/,
    );
    expect(order).toEqual(["probe"]);
    expect(runtime.deleted).toEqual([]);
    expect(manager.isRunning(APP.id)).toBe(true);
  });

  it("records error and aborts when apply fails after teardown", async () => {
    const order: string[] = [];
    class OrderedRuntime extends FakeAgentRuntime {
      override async ensure(spec: Parameters<FakeAgentRuntime["ensure"]>[0]) {
        order.push("ensure");
        return super.ensure(spec);
      }
      override async delete(appId: string) {
        order.push("delete");
        return super.delete(appId);
      }
    }
    const skills = fakeSkills("skills-one", order);
    const runtime = new OrderedRuntime();
    const { manager, db } = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    markRuntimeStopped(runtime, APP.id);
    order.length = 0;
    runtime.deleted.length = 0;
    skills.failApply = new Error("live write failed");

    await expect(manager.ensure(APP)).rejects.toThrow(
      /^skills_materialize_failed: live write failed$/,
    );
    expect(order).toEqual(["probe", "delete", "apply"]);
    expect(runtime.deleted).toEqual([APP.id]);
    expect(runtime.ensured).toHaveLength(1);
    expect(manager.isRunning(APP.id)).toBe(false);
    expect(
      db
        .prepare(
          "SELECT state, runtime_state AS runtimeState, endpoint, pid FROM instances WHERE app_id = ?",
        )
        .get(APP.id),
    ).toEqual({ state: "error", runtimeState: "error", endpoint: null, pid: null });
  });

  it("keeps the old launch hash when the skills hash is undefined", () => {
    const settings = fakeSettings();
    const snapshot = settings.snapshot({ projectId: "p", appKey: "web" });
    const preSkillsEffective = {
      llm: { model: value("deepseek/deepseek-flash") },
      web: { search: value({ driver: "builtin" }), fetch: value({ driver: "builtin" }) },
      git: {
        user: { name: value<string | null>(null), email: value<string | null>(null) },
      },
      runtime: { memoryMb: value(2048) },
    };
    const expected = hashValue({
      effective: preSkillsEffective,
      providerKeys: {},
      authHash: "auth-hash",
      gitAuthHash: "git-auth-hash",
      profile: "profile-hash",
      policyVersion: ATTACHMENTS_POLICY_VERSION,
    });

    expect(settingsHashFor(snapshot, "profile-hash")).toBe(expected);
    expect(settingsHashFor(snapshot, "profile-hash", undefined)).toBe(expected);
  });

  it("includes the process-rule hash in the launch hash", () => {
    const settings = fakeSettings();
    const snapshot = settings.snapshot({ projectId: "p", appKey: "web" });
    const withoutRule = settingsHashFor(snapshot, "profile-hash");
    const withRule = settingsHashFor(snapshot, "profile-hash", undefined, undefined, "rule-a");
    expect(withRule).not.toBe(withoutRule);
    expect(settingsHashFor(snapshot, "profile-hash", undefined, undefined, "rule-a")).toBe(
      withRule,
    );
    expect(settingsHashFor(snapshot, "profile-hash", undefined, undefined, "rule-b")).not.toBe(
      withRule,
    );
  });

  it("does not mark a zero-skill install restart-required", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const skills = fakeSkills();
    skills.setHash(undefined);
    const { manager, db } = fixture(
      runtime,
      settings,
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    const recorded = db
      .prepare(
        "SELECT applied_settings_hash AS appliedSettingsHash FROM instances WHERE app_id = 'p:web'",
      )
      .get() as { appliedSettingsHash: string | null };

    expect(recorded.appliedSettingsHash).toBe(
      settingsHashFor(
        settings.snapshot({ projectId: "p", appKey: "web" }),
        "profile-hash",
        undefined,
        undefined,
        PROCESS_RULE_HASH,
      ),
    );
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("marks restart-required when the effective skills hash changes", async () => {
    const skills = fakeSkills("skills-one");
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    skills.setHash("skills-two");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["skills_changed"],
    });

    skills.setHash("skills-one");
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("ignores edits to shadowed and disabled skills when the effective hash is unchanged", async () => {
    let registry: SkillService | undefined;
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      (db) => {
        registry = new SkillService({ db });
        return registry;
      },
    );
    if (registry === undefined) throw new Error("missing skill registry");
    const target = { projectId: "p", appKey: "web" };
    const globalAlpha = registry.create(
      "global",
      {},
      { name: "alpha", description: "global alpha", content: "global alpha body" },
      "test",
    );
    registry.create(
      "app",
      target,
      { name: "alpha", description: "app alpha", content: "app alpha body" },
      "test",
    );
    const globalBeta = registry.create(
      "global",
      {},
      { name: "beta", description: "global beta", content: "global beta body" },
      "test",
    );
    const betaTombstone = registry.override(globalBeta.id, "app", target, false, "test");
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(globalAlpha.id, { content: "edited shadowed body" }, "test");
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(betaTombstone.id, { content: "edited disabled body" }, "test");
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(betaTombstone.id, { enabled: true }, "test");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["skills_changed"],
    });
  });

  it("marks restart-required for effective metadata and reference edits, not shadowed or tombstone bundle edits", async () => {
    let registry: SkillService | undefined;
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      (db) => {
        registry = new SkillService({ db });
        return registry;
      },
    );
    if (registry === undefined) throw new Error("missing skill registry");
    const target = { projectId: "p", appKey: "web" };
    const globalAlpha = registry.create(
      "global",
      {},
      {
        name: "alpha",
        description: "global alpha",
        content: "global alpha body",
        metadata: { version: "1.0.0" },
        references: [{ path: "references/global.md", content: "global ref" }],
      },
      "test",
    );
    const appAlpha = registry.create(
      "app",
      target,
      { name: "alpha", description: "app alpha", content: "app alpha body" },
      "test",
    );
    const globalBeta = registry.create(
      "global",
      {},
      {
        name: "beta",
        description: "global beta",
        content: "global beta body",
        metadata: { version: "1.0.0" },
        references: [{ path: "references/global.md", content: "global ref" }],
      },
      "test",
    );
    const betaTombstone = registry.override(globalBeta.id, "app", target, false, "test");
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(
      globalAlpha.id,
      {
        metadata: { version: "2.0.0" },
        references: [{ path: "references/global.md", content: "edited shadowed ref" }],
      },
      "test",
    );
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(
      betaTombstone.id,
      {
        metadata: { version: "2.0.0" },
        references: [{ path: "references/global.md", content: "edited disabled ref" }],
      },
      "test",
    );
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(appAlpha.id, { metadata: { author: "someone" } }, "test");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["skills_changed"],
    });
    await manager.restartIfRunning(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    registry.update(
      appAlpha.id,
      { references: [{ path: "references/app.md", content: "app ref" }] },
      "test",
    );
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["skills_changed"],
    });
    await manager.restartIfRunning(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("logs skill warnings by code, name, and root", async () => {
    const logged: Array<{ message: string; fields?: Record<string, unknown> }> = [];
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (message, fields) => {
        logged.push({ message, fields });
      },
      error: () => undefined,
    };
    const skills = fakeSkills("skills-one");
    skills.setWarnings([
      { code: "skill_collision", name: "alpha", root: "skills" },
      { code: "skill_disabled_elsewhere", name: "legacy", root: "skill" },
    ]);
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
      undefined,
      logger,
    );

    await manager.ensure(APP);

    const warnings = logged.filter((entry) => entry.message === "skills_materialize_warnings");
    expect(warnings.length).toBeGreaterThan(0);
    const fields = warnings[0]?.fields as {
      warnings: Array<Record<string, unknown>>;
    };
    expect(fields.warnings).toEqual([
      { code: "skill_collision", name: "alpha", root: "skills" },
      { code: "skill_disabled_elsewhere", name: "legacy", root: "skill" },
    ]);
    for (const warning of fields.warnings) {
      expect(warning).not.toHaveProperty("id");
    }
  });

  it("persists applied settings across detach and reattach", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, db, dir } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);

    const recorded = db
      .prepare(
        "SELECT applied_settings_hash AS appliedSettingsHash, applied_profile AS appliedProfile FROM instances WHERE app_id = 'p:web'",
      )
      .get() as { appliedSettingsHash: string | null; appliedProfile: number | null };
    expect(recorded.appliedSettingsHash).toEqual(expect.any(String));
    expect(recorded.appliedProfile).toBe(1);

    settings.setModel("deepseek/deepseek-pro");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });

    manager.detach();
    const reattached = new InstanceManager(db, dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
    });
    expect(reattached.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });

    await reattached.ensure(APP);
    expect(reattached.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });

    await expect(reattached.restartIfRunning(APP)).resolves.toBe(true);
    expect(reattached.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("reports applied_state_unknown for legacy rows without an applied hash", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, db, dir } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);
    db.prepare(
      "UPDATE instances SET applied_settings_hash = NULL, applied_profile = NULL WHERE app_id = 'p:web'",
    ).run();
    manager.detach();

    const reattached = new InstanceManager(db, dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
    });
    expect(reattached.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["applied_state_unknown"],
    });

    await reattached.ensure(APP);
    expect(reattached.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["applied_state_unknown"],
    });
  });

  it("does not report pending for a row that is not running", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, db } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);
    const recorded = db
      .prepare(
        "SELECT applied_settings_hash AS appliedSettingsHash, applied_profile AS appliedProfile FROM instances WHERE app_id = 'p:web'",
      )
      .get() as { appliedSettingsHash: string | null; appliedProfile: number | null };
    await manager.stopApp(APP.id);
    expect(
      db
        .prepare(
          "SELECT applied_settings_hash AS appliedSettingsHash, applied_profile AS appliedProfile FROM instances WHERE app_id = 'p:web'",
        )
        .get(),
    ).toEqual(recorded);
    manager.detach();
    settings.setModel("deepseek/deepseek-pro");

    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("refuses to start an app whose project is marked deleting", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    db.prepare("UPDATE projects SET deleting = 1 WHERE id = ?").run(APP.projectId);

    await expect(manager.ensure(APP)).rejects.toBeInstanceOf(DeletionPendingError);
    expect(runtime.ensured).toHaveLength(0);
    expect(manager.isRunning(APP.id)).toBe(false);
  });

  it("refuses a queued ensure after stopForDeletion commits the marker", async () => {
    const gate = deferred<void>();
    let deleteStarted = false;
    class GatedRuntime extends FakeAgentRuntime {
      override async delete(appId: string) {
        deleteStarted = true;
        await gate.promise;
        return super.delete(appId);
      }
    }
    const runtime = new GatedRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);

    const stopping = manager.stopForDeletion(APP.id);
    await waitFor(() => deleteStarted);
    const queued = manager.ensure(APP).then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runtime.ensured).toHaveLength(1);

    gate.resolve(undefined);
    await expect(stopping).resolves.toBe(true);
    const queuedError = await queued;
    expect(queuedError).toBeInstanceOf(DeletionPendingError);
    expect(runtime.ensured).toHaveLength(1);
    expect(manager.isRunning(APP.id)).toBe(false);
    const row = db.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as {
      deleting: number;
    };
    expect(row.deleting).toBe(1);
  });

  it("retries stopForDeletion on an already-marked app", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    db.prepare("UPDATE apps SET deleting = 1 WHERE id = ?").run(APP.id);
    db.prepare("UPDATE projects SET deleting = 1 WHERE id = ?").run(APP.projectId);

    await expect(manager.stopForDeletion(APP.id)).resolves.toBe(true);

    expect(runtime.deleted).toEqual([APP.id]);
    expect(manager.isRunning(APP.id)).toBe(false);
  });

  it("keeps the instance and writes no marker when the runtime delete fails", async () => {
    class FailingDeleteRuntime extends FakeAgentRuntime {
      failDelete = false;
      override async delete(appId: string) {
        if (this.failDelete) throw new Error("runtime unavailable");
        return super.delete(appId);
      }
    }
    const runtime = new FailingDeleteRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    runtime.failDelete = true;

    await expect(manager.stopForDeletion(APP.id)).rejects.toThrow("runtime unavailable");
    expect(manager.isRunning(APP.id)).toBe(true);
    expect(authorizationFor(endpoint)).toBeDefined();
    expect(runtime.deleted).toEqual([]);
    const marked = db.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as {
      deleting: number;
    };
    expect(marked.deleting).toBe(0);

    runtime.failDelete = false;
    await expect(manager.stopForDeletion(APP.id)).resolves.toBe(true);
    expect(manager.isRunning(APP.id)).toBe(false);
    const stopped = db.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as {
      deleting: number;
    };
    expect(stopped.deleting).toBe(1);
  });

  it("clears previews on stop, deletion, restart, reconcile, and container recreation", async () => {
    const cleared: string[] = [];
    const previews: PreviewCleanup = { clearApp: (appId) => cleared.push(appId) };

    const stopped = previewFixture(new FakeAgentRuntime(), previews);
    await stopped.manager.ensure(APP);
    cleared.length = 0;
    await stopped.manager.stopApp(APP.id);
    expect(cleared).toEqual([APP.id]);

    const deleted = previewFixture(new FakeAgentRuntime(), previews);
    await deleted.manager.ensure(APP);
    cleared.length = 0;
    await deleted.manager.stopForDeletion(APP.id);
    expect(cleared).toEqual([APP.id]);

    const restarted = previewFixture(new FakeAgentRuntime(), previews);
    await restarted.manager.ensure(APP);
    cleared.length = 0;
    await expect(restarted.manager.restartIfRunning(APP)).resolves.toBe(true);
    expect(cleared).toEqual([APP.id]);

    const reconciled = previewFixture(new FakeAgentRuntime(), previews);
    await reconciled.manager.ensure(APP);
    reconciled.runtime.statuses.delete(APP.id);
    cleared.length = 0;
    await reconciled.manager.reconcileStatuses();
    expect(cleared).toEqual([APP.id]);

    const recreated = previewFixture(new FakeAgentRuntime(), previews);
    await recreated.manager.ensure(APP);
    recreated.manager.detach();
    const current = recreated.runtime.statuses.get(APP.id);
    if (current === undefined) throw new Error("missing runtime status");
    recreated.runtime.statuses.set(APP.id, { ...current, endpoint: null });
    cleared.length = 0;
    await recreated.manager.ensure(APP);
    expect(cleared).toEqual([APP.id]);

    class FailingDeleteRuntime extends FakeAgentRuntime {
      failDelete = false;
      override async delete(appId: string) {
        if (this.failDelete) throw new Error("runtime unavailable");
        return super.delete(appId);
      }
    }
    const failingRuntime = new FailingDeleteRuntime();
    const failing = previewFixture(failingRuntime, previews);
    await failing.manager.ensure(APP);
    failingRuntime.failDelete = true;
    cleared.length = 0;
    await expect(failing.manager.stopApp(APP.id)).rejects.toThrow("runtime unavailable");
    expect(cleared).toEqual([]);
  });

  it("reconciles a stale running row after the container disappears", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, db } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);
    settings.setModel("deepseek/deepseek-pro");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });

    runtime.statuses.delete(APP.id);
    expect(instanceState(db)).toBe("running");

    await manager.reconcileStatuses();

    expect(instanceState(db)).toBe("stopped");
    expect(manager.isRunning(APP.id)).toBe(false);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("keeps the last known state when a status probe fails", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    runtime.status = async () => {
      throw new Error("runner unavailable");
    };

    await manager.reconcileStatuses();

    expect(instanceState(db)).toBe("running");
    expect(manager.isRunning(APP.id)).toBe(true);
  });

  it("persists stopped when restart finds a stopped agent", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const { manager, db } = fixture(runtime, settings, fakeProfiles().source);
    await manager.ensure(APP);
    settings.setModel("deepseek/deepseek-pro");
    manager.detach();
    runtime.statuses.delete(APP.id);

    expect(instanceState(db)).toBe("running");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });

    await expect(manager.restartIfRunning(APP)).resolves.toBe(false);

    expect(instanceState(db)).toBe("stopped");
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("starts a reconciler that clears a stale row", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    runtime.statuses.delete(APP.id);

    manager.startStatusReconciler(20);
    await waitFor(() => instanceState(db) === "stopped");
    manager.detach();

    expect(instanceState(db)).toBe("stopped");
  });

  it("revokes and deletes the token on stop", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);

    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const token = readFileSync(tokenFile, "utf8");

    await expect(manager.stopApp(APP.id)).resolves.toBe(true);

    expect(runtime.deleted).toEqual([APP.id]);
    expect(authorizationFor(endpoint)).toBeUndefined();
    expect(manager.isRunning(APP.id)).toBe(false);
    expect(existsSync(tokenFile)).toBe(false);
    expect(verifyAgentToken(db, token)).toBeUndefined();
    const row = db.prepare("SELECT revoked_at FROM agent_tokens WHERE app_id = 'p:web'").get() as
      | { revoked_at: string | null }
      | undefined;
    expect(row?.revoked_at).not.toBeNull();
  });

  it("reconciles a mismatched token file without recreating a running instance", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const firstEndpoint = await manager.ensure(APP);

    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const previousToken = readFileSync(tokenFile, "utf8");
    writeFileSync(tokenFile, "tampered-token", { mode: 0o600 });

    const endpoint = await manager.ensure(APP);

    expect(endpoint).toBe(firstEndpoint);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    const token = readFileSync(tokenFile, "utf8");
    expect(token).not.toBe(previousToken);
    expect(verifyAgentToken(db, previousToken)).toBeUndefined();
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(manager.isRunning(APP.id)).toBe(true);
  });

  it("reconciles a missing token row against a running container without recreating it", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const previousToken = readFileSync(tokenFile, "utf8");
    db.prepare("DELETE FROM agent_tokens WHERE app_id = ?").run(APP.id);

    await expect(manager.ensure(APP)).resolves.toBe(endpoint);

    const token = readFileSync(tokenFile, "utf8");
    expect(token).not.toBe(previousToken);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(verifyAgentToken(db, previousToken)).toBeUndefined();
  });

  it("reconciles a rotated token row against a running container without recreating it", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const previousToken = readFileSync(tokenFile, "utf8");
    const rotated = mintAgentToken(db, APP.id);

    await expect(manager.ensure(APP)).resolves.toBe(endpoint);

    const token = readFileSync(tokenFile, "utf8");
    expect(token).not.toBe(previousToken);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(verifyAgentToken(db, rotated)).toBeUndefined();
  });

  it("repairs a crash between the DB commit and the file rename on the next ensure", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const previousToken = readFileSync(tokenFile, "utf8");
    const committed = mintAgentToken(db, APP.id);

    await expect(manager.ensure(APP)).resolves.toBe(endpoint);

    const token = readFileSync(tokenFile, "utf8");
    expect(token).not.toBe(previousToken);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(verifyAgentToken(db, committed)).toBeUndefined();
  });

  it("fails closed without recreating when the token file cannot be written", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    rmSync(tokenFile);
    mkdirSync(tokenFile);

    await expect(manager.ensure(APP)).rejects.toBeInstanceOf(AgentTokenReconcileError);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    const active = db
      .prepare("SELECT COUNT(*) AS count FROM agent_tokens WHERE app_id = ? AND revoked_at IS NULL")
      .get(APP.id) as { count: number };
    expect(active.count).toBe(0);

    rmSync(tokenFile, { recursive: true });
    await expect(manager.ensure(APP)).resolves.toBe(endpoint);
    const token = readFileSync(tokenFile, "utf8");
    expect(verifyAgentToken(db, token)).toBeDefined();
  });

  it("does not write tokens on the periodic status reconciler", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const token = readFileSync(tokenFile, "utf8");
    const activeBefore = db
      .prepare(
        "SELECT token_hash FROM agent_tokens WHERE app_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
      )
      .get(APP.id) as { token_hash: string };

    manager.startStatusReconciler(10);
    await new Promise((resolve) => setTimeout(resolve, 35));
    manager.stopStatusReconciler();

    const activeAfter = db
      .prepare(
        "SELECT token_hash FROM agent_tokens WHERE app_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
      )
      .get(APP.id) as { token_hash: string };
    expect(activeAfter).toEqual(activeBefore);
    expect(readFileSync(tokenFile, "utf8")).toBe(token);
    expect(verifyAgentToken(db, token)).toBeDefined();
  });

  it("reconciles the token on startup before attaching an enabled context monitor", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4212");
    const settings = fakeSettings({ context: {} });
    const profiles = fakeProfiles();
    const initial = fixture(runtime, settings, profiles.source);
    await initial.manager.ensure(APP);
    initial.manager.detach();
    initial.db.prepare("DELETE FROM agent_tokens WHERE app_id = ?").run(APP.id);

    const monitors = fakeMonitorFactory();
    const manager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      monitorFactory: monitors.factory,
    });
    await manager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);

    const token = readFileSync(path.join(initial.dir, "p", "web", "mcp-token"), "utf8");
    expect(verifyAgentToken(initial.db, token)).toBeDefined();
    expect(monitors.monitors).toHaveLength(1);
    expect(manager.isRunning(APP.id)).toBe(true);
  });

  it("reconciles the token on startup even when context monitors are disabled", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4211");
    const settings = fakeSettings({ context: {} });
    const profiles = fakeProfiles();
    const initial = fixture(runtime, settings, profiles.source);
    await initial.manager.ensure(APP);
    initial.manager.detach();
    initial.db.prepare("DELETE FROM agent_tokens WHERE app_id = ?").run(APP.id);

    const monitors = fakeMonitorFactory();
    const manager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      enableContextMonitors: false,
      monitorFactory: monitors.factory,
    });
    await manager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);

    const token = readFileSync(path.join(initial.dir, "p", "web", "mcp-token"), "utf8");
    expect(verifyAgentToken(initial.db, token)).toBeDefined();
    expect(monitors.monitors).toHaveLength(0);
  });

  it("fans out monitor context updates to current subscribers", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4230");
    const settings = fakeSettings({ context: {} });
    const profiles = fakeProfiles();
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      settings,
      profiles.source,
      undefined,
      undefined,
      undefined,
      { monitorFactory: monitors.factory },
    );
    await manager.ensure(APP);

    const seen: ContextSnapshot[] = [];
    const unsubscribe = manager.subscribeContext(APP.id, (snapshot) => seen.push(snapshot));
    const monitor = monitors.monitors.at(-1);
    monitor?.options.onContextUpdate?.(snapshotStub("ses_live"));
    expect(seen.map((snapshot) => snapshot.sessionID)).toEqual(["ses_live"]);

    unsubscribe();
    monitor?.options.onContextUpdate?.(snapshotStub("ses_after"));
    expect(seen.map((snapshot) => snapshot.sessionID)).toEqual(["ses_live"]);
  });

  it("relaunches when the runtime status is not running", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, state: "stopped", endpoint: null });

    await manager.ensure(APP);

    expect(runtime.ensured).toHaveLength(2);
    expect(runtime.deleted).toEqual([APP.id]);
  });

  it("revokes and clears everything on stopAll", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);

    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const token = readFileSync(tokenFile, "utf8");
    await manager.stopAll();

    expect(runtime.reconcileCalls).toEqual([[]]);
    expect(authorizationFor(endpoint)).toBeUndefined();
    expect(existsSync(tokenFile)).toBe(false);
    expect(verifyAgentToken(db, token)).toBeUndefined();
    expect(manager.isRunning(APP.id)).toBe(false);
  });

  it("detach drops in-memory state without stopping hosts or revoking tokens", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const endpoint = await manager.ensure(APP);
    const tokenFile = path.join(dir, "p", "web", "mcp-token");
    const token = readFileSync(tokenFile, "utf8");

    manager.detach();

    expect(runtime.deleted).toEqual([]);
    expect(runtime.reconcileCalls).toEqual([]);
    expect(authorizationFor(endpoint)).toBeUndefined();
    expect(existsSync(tokenFile)).toBe(true);
    expect(verifyAgentToken(db, token)).toBeDefined();
    expect(manager.isRunning(APP.id)).toBe(false);

    await expect(manager.stopApp(APP.id)).resolves.toBe(true);
    expect(runtime.deleted).toEqual([APP.id]);
    expect(existsSync(tokenFile)).toBe(false);
  });

  it("skips a stop while an ensure is in flight", async () => {
    const runtime = new FakeAgentRuntime();
    const gate = deferred<void>();
    let verifyStarted = false;
    const { manager } = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => {
        verifyStarted = true;
        await gate.promise;
        return [];
      },
    );

    const ensured = manager.ensure(APP);
    await waitFor(() => verifyStarted);
    let settled = false;
    const stopping = manager.stopApp(APP.id).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    gate.resolve(undefined);
    const endpoint = await ensured;
    expect(endpoint).toContain("127.0.0.1");
    await expect(stopping).resolves.toBe(false);
    expect(manager.isRunning(APP.id)).toBe(true);
    expect(runtime.deleted).toEqual([]);
  });

  it("reports settings_changed when the snapshot hash changes", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings({ model: "deepseek/deepseek-flash" });
    const profiles = fakeProfiles();
    const { manager } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    settings.setModel("deepseek/deepseek-pro");

    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
    expect(profiles.previews.length).toBeGreaterThan(0);

    await manager.stopApp(APP.id);
    await manager.ensure(APP);
    const overlay = overlayOf(runtime.ensured[1] ?? { env: {} });
    expect(overlay.model).toBe("deepseek/deepseek-pro");
  });

  it("materializes managed git credentials and exposes only paths in the app env", async () => {
    const runtime = new FakeAgentRuntime();
    const privateKey =
      "-----BEGIN OPENSSH PRIVATE KEY-----\nkey-material\n-----END OPENSSH PRIVATE KEY-----\n";
    const token = "https-token-material";
    const settings = fakeSettings({
      gitIdentity: { name: 'Ada "Lovelace"', email: "ada@example.com" },
      gitAuth: {
        ssh: {
          privateKey,
          knownHosts: "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA",
        },
        https: { hosts: ["github.com"], username: "x-access-token", token },
      },
    });
    const profiles = fakeProfiles();
    const { manager, runtime: fakeRuntime, dir } = fixture(runtime, settings, profiles.source);

    await manager.ensure(APP);

    const home = path.join(dir, "p", "web", "home");
    const managed = path.join(home, ".config", "hanse", "git");
    for (const file of [
      "config",
      "ssh",
      "askpass",
      "id",
      "known_hosts",
      "token",
      "username",
      "https_hosts",
    ]) {
      expect(existsSync(path.join(managed, file)), file).toBe(true);
    }
    expect(statSync(path.join(managed, "config")).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(managed, "ssh")).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(managed, "askpass")).mode & 0o777).toBe(0o700);
    const config = readFileSync(path.join(managed, "config"), "utf8");
    expect(config).toContain('name = "Ada \\"Lovelace\\""');
    expect(config).toContain('email = "ada@example.com"');
    expect(config).toContain("helper =");

    const spec = fakeRuntime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    expect(spec.env.GIT_CONFIG_GLOBAL).toBe(path.join(managed, "config"));
    expect(spec.env.GIT_SSH_COMMAND).toBe(`'${path.join(managed, "ssh")}'`);
    expect(spec.env.GIT_ASKPASS).toBe(path.join(managed, "askpass"));
    expect(spec.env.GIT_ASKPASS_REQUIRE).toBe("force");
    expect(spec.env.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(spec.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(spec.env.HANSE_CREDENTIALS_DIR).toBe(managed);
    expect(spec.env.LC_ALL).toBe("C");
    expect(spec.env.LANG).toBe("C");
    expect(spec.env.GIT_CEILING_DIRECTORIES).toBe("/srv/apps");
    expect(spec.env.GIT_EDITOR).toBe(":");
    expect(spec.env.GIT_SEQUENCE_EDITOR).toBe(":");
    expect(spec.env.GIT_MERGE_AUTOEDIT).toBe("no");
    expect(spec.env.GIT_PAGER).toBe("cat");
    expect(spec.env.PAGER).toBe("cat");
    expect(spec.env.GCM_INTERACTIVE).toBe("never");
    expect(spec.env.EDITOR).toBe(":");
    expect(spec.env.VISUAL).toBe("");
    expect(spec.env.DEBIAN_FRONTEND).toBe("noninteractive");
    expect(spec.env.npm_config_yes).toBe("true");
    expect(spec.env.PIP_NO_INPUT).toBe("1");
    expect(spec.env.YARN_ENABLE_IMMUTABLE_INSTALLS).toBe("false");
    expect(spec.env.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS).toBe("300000");
    const serialized = JSON.stringify(spec);
    expect(serialized).not.toContain("key-material");
    expect(serialized).not.toContain(token);
  });

  it("creates a fresh app root and home before materializing", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const appRoot = path.join(dir, "p", "web");

    expect(existsSync(appRoot)).toBe(false);
    await manager.ensure(APP);

    expect(existsSync(path.join(appRoot, "home", ".config", "hanse", "git", "config"))).toBe(true);
  });

  it("treats a git credential hash change as a pending restart", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const { manager } = fixture(runtime, settings, fakeProfiles().source);
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    settings.setGitAuthHash("changed-git-auth-hash");

    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
  });

  it("fails the start when the app HOME is a symlink", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const appRoot = path.join(dir, "p", "web");
    const otherHome = path.join(dir, "other-home");
    mkdirSync(appRoot, { recursive: true });
    mkdirSync(otherHome, { recursive: true });
    symlinkSync(otherHome, path.join(appRoot, "home"));

    await expect(manager.ensure(APP)).rejects.toThrow(/git_credentials_materialize_failed/);
    expect(runtime.ensured).toHaveLength(0);
  });
  it("reports profile_not_applied when the profile write failed", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles({
      applied: false,
      warning: "omo_profile_unavailable: parse failure",
    });
    const { manager } = fixture(runtime, settings, profiles.source);

    await manager.ensure(APP);

    const spec = runtime.ensured[0];
    expect(spec?.env.OMO_PROFILE).toBeUndefined();
    expect(manager.profileWarnings(APP.id)).toEqual(["omo_profile_unavailable: parse failure"]);
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["profile_not_applied"],
    });
  });

  it("has no pending state when stopped or unknown", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source);

    expect(manager.pendingRestart("unknown")).toEqual({ pending: false, reasons: [] });
    await manager.ensure(APP);
    await manager.stopApp(APP.id);

    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("registers hanse_web and disables OMO websearch for managed search", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings({
      search: { driver: "deepseek", options: { provider: "deepseek" } },
    });
    const profiles = fakeProfiles();
    const { manager, dir } = fixture(runtime, settings, profiles.source);

    await manager.ensure(APP);

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    const overlay = overlayOf(spec) as {
      mcp?: Record<string, { command?: string[]; environment?: Record<string, string> }>;
    };
    expect(overlay.mcp?.hanse_web?.command).toEqual([
      process.execPath,
      process.argv[1] ?? "",
      "web-mcp",
    ]);
    expect(overlay.mcp?.hanse_web?.environment).toEqual({
      HANSE_WEB_CONFIG: JSON.stringify({ search: { provider: "deepseek" } }),
      HANSE_OPENCODE_AUTH_FILE: path.join(dir, "p", "web", "data", "opencode", "auth.json"),
    });
    expect(profiles.ensures[0]?.disableWebsearch).toBe(true);
  });

  it("keeps the existing behavior when settings and profiles are absent", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, dir } = fixture(runtime);

    await manager.ensure(APP);

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    const overlay = overlayOf(spec);
    expect(overlay.model).toBeUndefined();
    expect(spec.env.OMO_PROFILE).toBeUndefined();
    expect(spec.env.HANSE_OPENCODE_AUTH_FILE).toBeUndefined();
    expect(existsSync(path.join(dir, "p", "web", "data", "opencode", "auth.json"))).toBe(false);
    expect(
      existsSync(path.join(dir, "p", "web", "home", ".config", "hanse", "git", "config")),
    ).toBe(false);
    expect(spec.env.GIT_CONFIG_GLOBAL).toBeUndefined();
    expect(spec.env.GIT_ASKPASS).toBeUndefined();
    expect(spec.env.HANSE_CREDENTIALS_DIR).toBeUndefined();
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
  });

  it("records model mismatch warnings from the model verifier", async () => {
    const runtime = new FakeAgentRuntime();
    const warning =
      'model_mismatch: agent "oracle" uses deepseek/other, expected deepseek/deepseek-flash';
    const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source, async () => [
      warning,
    ]);

    await manager.ensure(APP);

    expect(manager.profileWarnings(APP.id)).toEqual([warning]);
  });

  it("parses /agent model mismatches and sends Basic auth", async () => {
    const endpoint = "http://127.0.0.1:4101";
    setEndpointAuthorization(endpoint, "opencode", "hunter2");
    let authorization: string | undefined;
    const fetchImpl = async (_input: string | URL | Request, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get("authorization") ?? undefined;
      return new Response(
        JSON.stringify([
          { name: "oracle", model: { providerID: "deepseek", modelID: "other" } },
          {
            name: "explore",
            model: { providerID: "deepseek", modelID: "deepseek-flash" },
          },
        ]),
        { status: 200 },
      );
    };

    await expect(
      verifyAgentModels(endpoint, "deepseek/deepseek-flash", fetchImpl),
    ).resolves.toEqual([
      'model_mismatch: agent "oracle" uses deepseek/other, expected deepseek/deepseek-flash',
    ]);
    expect(authorization).toMatch(/^Basic /);
  });
});

class EpochRuntime extends FakeAgentRuntime {
  startedAt: string | null = null;
  restartCount = 0;

  override async ensure(
    spec: Parameters<FakeAgentRuntime["ensure"]>[0],
  ): ReturnType<FakeAgentRuntime["ensure"]> {
    const base = await super.ensure(spec);
    const status = { ...base, startedAt: this.startedAt, restartCount: this.restartCount };
    this.statuses.set(spec.appId, status);
    return status;
  }
}

const RECOVERY_START = "2026-10-27T10:00:00.000Z";
const RECOVERY_NEXT = "2026-10-27T10:05:00.000Z";

function recoveryBusy(db: SqliteDatabase, sessionId = "ses_1", startedAt = RECOVERY_START): void {
  new SessionResumeStore(db).upsertBusy({
    appId: APP.id,
    sessionId,
    status: "busy",
    observedAt: RECOVERY_START,
    runtimeStartedAt: startedAt,
    runtimeRestartCount: 0,
  });
}

describe("InstanceManager process recovery", () => {
  it("persists stop reasons and consumes a fresh intent on the next epoch", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);

    await f.manager.stopApp(APP.id);

    const stopped = f.db
      .prepare(
        `SELECT state, runtime_started_at AS startedAt, last_stop_reason AS reason,
                last_stop_at AS stoppedAt
           FROM instances WHERE app_id = ?`,
      )
      .get(APP.id) as {
      state: string;
      startedAt: string;
      reason: string;
      stoppedAt: string;
    };
    expect(stopped.state).toBe("stopped");
    expect(stopped.startedAt).toBe(RECOVERY_START);
    expect(stopped.reason).toBe("stop");
    expect(stopped.stoppedAt).toEqual(expect.any(String));
    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      kind: "agent_stopped",
      reason: "operator_stop",
    });

    runtime.startedAt = RECOVERY_NEXT;
    await f.manager.ensure(APP);
    const started = f.db
      .prepare(
        "SELECT runtime_started_at AS startedAt, last_stop_reason AS reason FROM instances WHERE app_id = ?",
      )
      .get(APP.id) as { startedAt: string; reason: string | null };
    expect(started.startedAt).toBe(RECOVERY_NEXT);
    expect(started.reason).toBeNull();
  });

  it("records a deletion reason for stopForDeletion", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);

    await f.manager.stopForDeletion(APP.id);

    const row = f.db
      .prepare("SELECT last_stop_reason AS reason FROM instances WHERE app_id = ?")
      .get(APP.id) as { reason: string };
    expect(row.reason).toBe("delete");
    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      reason: "deletion",
    });
  });

  it("records a restart reason before the stop half of a restart", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    runtime.startedAt = RECOVERY_NEXT;

    await f.manager.restartIfRunning(APP);

    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      kind: "agent_stopped",
      reason: "operator_restart",
    });
    expect(new SessionResumeStore(f.db).get(APP.id, "ses_1")?.resumeState).toBe("observing");
  });

  it("samples GET /session/status after the reconciler releases the app lock", async () => {
    const server = createServer((request, response) => {
      if (request.method === "GET" && request.url === "/session/status") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ses_live: { type: "busy" } }));
        return;
      }
      response.writeHead(404);
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${address.port}`;
    const runtime = new FakeAgentRuntime(() => endpoint);
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    await f.manager.reconcileStatuses();

    expect(new SessionResumeStore(f.db).get(APP.id, "ses_live")).toMatchObject({
      observedStatus: "busy",
    });
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
  });

  it("forwards monitor session.status events to recovery", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const monitors = fakeMonitorFactory();
    const f = fixture(
      runtime,
      fakeSettings({ context: { enabled: true } }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );
    await f.manager.ensure(APP);

    monitors.monitors[0]?.options.onEvent?.({
      type: "session.status",
      sessionID: "ses_monitor",
      status: { type: "busy" },
    });
    await waitFor(() => new SessionResumeStore(f.db).get(APP.id, "ses_monitor") !== undefined);

    expect(new SessionResumeStore(f.db).get(APP.id, "ses_monitor")).toMatchObject({
      observedStatus: "busy",
    });
  });

  it("runs startup catch-up once after rebuilding running apps", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    runtime.startedAt = RECOVERY_NEXT;
    const current = runtime.statuses.get(APP.id);
    if (current !== undefined) {
      runtime.statuses.set(APP.id, { ...current, startedAt: RECOVERY_NEXT });
    }

    await f.manager.resumeRunning([APP]);
    await waitFor(() => new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices.length > 0);

    const notices = new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices;
    expect(notices.find((notice) => notice.kind === "agent_stopped")).toMatchObject({
      kind: "agent_stopped",
      reason: "unknown_restart",
    });
  });

  it("dispatches a resume outside the app lock without ensuring again", async () => {
    const server = createServer((request, response) => {
      const send = (body: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.method === "GET" && request.url === "/session") {
        send([{ id: "ses_1" }]);
        return;
      }
      if (request.method === "GET" && request.url === "/session/status") {
        send({});
        return;
      }
      if (request.method === "GET" && request.url?.startsWith("/session/ses_1/message")) {
        send([]);
        return;
      }
      response.writeHead(404);
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${address.port}`;
    const prompts: Array<{
      endpoint: string;
      sessionId: string;
      text: string;
      messageID: string;
      parts: unknown;
    }> = [];
    const runtime = new EpochRuntime(() => endpoint);
    runtime.startedAt = RECOVERY_START;
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (target, sessionId, text, messageID, _options, _model, parts) => {
        prompts.push({ endpoint: target, sessionId, text, messageID, parts });
      },
    );
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    const nowIso = new Date().toISOString();
    f.db
      .prepare(
        "UPDATE session_resume SET last_busy_seen_at = ?, observed_at = ?, updated_at = ? WHERE app_id = ? AND session_id = ?",
      )
      .run(nowIso, nowIso, nowIso, APP.id, "ses_1");
    new SessionResumeStore(f.db).markInterrupted({
      appId: APP.id,
      sessionId: "ses_1",
      interruptedAt: nowIso,
      interruptionEpoch: "epoch",
      interruptionKey: "epoch|cycle",
      reason: "process_exit",
    });

    await f.manager.reconcileStatuses();
    await waitFor(() => prompts.length > 0);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({
      endpoint,
      sessionId: "ses_1",
      parts: [
        {
          type: "text",
          text: expect.stringContaining("previous turn was interrupted"),
          synthetic: true,
          metadata: { hanse: "agent-resume" },
        },
      ],
    });
    expect(prompts[0]?.messageID).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(new SessionResumeStore(f.db).get(APP.id, "ses_1")).toMatchObject({
      dispatchState: "sent",
      autoAttempts: 1,
    });
    expect(runtime.ensured).toHaveLength(1);
  });
});

describe("InstanceManager context monitors", () => {
  it("starts one monitor per running app and keeps it across repeated ensure", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4201");
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    expect(monitors.monitors).toHaveLength(1);
    expect(monitors.monitors[0]?.startCount).toBe(1);
    expect(monitors.monitors[0]?.options.endpoint).toBe("http://127.0.0.1:4201");

    await expect(manager.contextSnapshot(APP.id, "s")).resolves.toMatchObject({ sessionID: "s" });
    await expect(manager.compactSession(APP.id, "s")).resolves.toEqual({ accepted: true });

    await manager.ensure(APP);
    expect(monitors.monitors).toHaveLength(1);
    expect(monitors.monitors[0]?.startCount).toBe(1);
  });

  it("delegates sessionActivity to the attached monitor and reports unknown without one", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4201");
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    await expect(manager.sessionActivity(APP.id, "s")).resolves.toEqual({
      activeChildren: false,
      pendingTask: false,
      known: true,
    });

    await manager.stopApp(APP.id);
    await expect(manager.sessionActivity(APP.id, "s")).resolves.toEqual({
      activeChildren: false,
      pendingTask: false,
      known: false,
    });
  });

  it("does not start a monitor when settings lack a context policy", async () => {
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    expect(monitors.monitors).toHaveLength(0);
  });

  it("stops the monitor on stopApp, stopForDeletion, and detach", async () => {
    const runtime = new FakeAgentRuntime();
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    await manager.stopApp(APP.id);
    expect(monitors.monitors[0]?.stopCount).toBe(1);

    await manager.ensure(APP);
    await manager.stopForDeletion(APP.id);
    expect(monitors.monitors[1]?.stopCount).toBe(1);

    const restarted = new FakeAgentRuntime();
    const next = fakeMonitorFactory();
    const other = fixture(
      restarted,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: next.factory },
    );
    await other.manager.ensure(APP);
    other.manager.detach();
    expect(next.monitors[0]?.stopCount).toBe(1);
    expect(other.manager.isRunning(APP.id)).toBe(false);
  });

  it("stops the old monitor before starting a new one on restart", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4202");
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    await expect(manager.restartIfRunning(APP)).resolves.toBe(true);

    expect(monitors.monitors).toHaveLength(2);
    expect(monitors.monitors[0]?.stopCount).toBe(1);
    expect(monitors.monitors[1]?.startCount).toBe(1);
  });

  it("supersedes the monitor when a reconnect sees a new endpoint", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4203");
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await manager.ensure(APP);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, endpoint: "http://127.0.0.1:4299" });

    await manager.ensure(APP);

    expect(monitors.monitors).toHaveLength(2);
    expect(monitors.monitors[0]?.stopCount).toBe(1);
    expect(monitors.monitors[1]?.options.endpoint).toBe("http://127.0.0.1:4299");
  });

  it("stops every monitor before runtime.reconcile on stopAll", async () => {
    const order: string[] = [];
    class OrderedRuntime extends FakeAgentRuntime {
      override async reconcile(appIds: string[]) {
        order.push("reconcile");
        return super.reconcile(appIds);
      }
    }
    const monitors = fakeMonitorFactory();
    const factory = (options: ContextMonitorOptions): ContextMonitorLike => {
      const monitor = monitors.factory(options);
      const stop = monitor.stop.bind(monitor);
      monitor.stop = () => {
        order.push("monitor:stop");
        stop();
      };
      return monitor;
    };
    const { manager } = fixture(
      new OrderedRuntime(),
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: factory },
    );

    await manager.ensure(APP);
    await manager.stopAll();

    expect(order[0]).toBe("monitor:stop");
    expect(order).toContain("reconcile");
    expect(order.indexOf("monitor:stop")).toBeLessThan(order.indexOf("reconcile"));
  });

  it("resumes only running or starting instances and skips deleting apps", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4204");
    const settings = fakeSettings({ context: {} });
    const profiles = fakeProfiles();
    const monitors = fakeMonitorFactory();
    const initial = fixture(
      runtime,
      settings,
      profiles.source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );
    await initial.manager.ensure(APP);
    initial.manager.detach();

    const resumed = fakeMonitorFactory();
    const manager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      monitorFactory: resumed.factory,
    });

    await manager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);
    expect(manager.isRunning(APP.id)).toBe(true);
    expect(resumed.monitors).toHaveLength(1);

    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, state: "starting" });
    manager.detach();
    const starting = fakeMonitorFactory();
    const startingManager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      monitorFactory: starting.factory,
    });
    await startingManager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);
    expect(startingManager.isRunning(APP.id)).toBe(true);
    expect(starting.monitors).toHaveLength(1);

    runtime.statuses.set(APP.id, { ...status, state: "stopped", endpoint: null });
    startingManager.detach();
    const stopped = fakeMonitorFactory();
    const stoppedManager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      monitorFactory: stopped.factory,
    });
    await stoppedManager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);
    expect(stoppedManager.isRunning(APP.id)).toBe(false);
    expect(stopped.monitors).toHaveLength(0);

    runtime.statuses.set(APP.id, status);
    initial.db.prepare("UPDATE apps SET deleting = 1 WHERE id = ?").run(APP.id);
    const deleted = fakeMonitorFactory();
    const deletedManager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
      monitorFactory: deleted.factory,
    });
    await deletedManager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);
    expect(deletedManager.isRunning(APP.id)).toBe(false);
    expect(deleted.monitors).toHaveLength(0);
  });

  it("throws AgentNotRunningError when no monitor is attached", async () => {
    const monitors = fakeMonitorFactory();
    const { manager } = fixture(
      new FakeAgentRuntime(),
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      { monitorFactory: monitors.factory },
    );

    await expect(manager.contextSnapshot(APP.id, "s")).rejects.toMatchObject({
      code: "agent_not_running",
    });
    await expect(manager.compactSession(APP.id, "s")).rejects.toMatchObject({
      code: "agent_not_running",
    });
  });

  it("hashes the pre-change effective shape and ignores context-only changes", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings({ context: { enabled: false, percent: 80 } });
    const profiles = fakeProfiles();
    const { manager, db } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);

    const recorded = db
      .prepare(
        "SELECT applied_settings_hash AS appliedSettingsHash FROM instances WHERE app_id = 'p:web'",
      )
      .get() as { appliedSettingsHash: string | null };
    const preChangeEffective = {
      llm: { model: value("deepseek/deepseek-flash") },
      web: { search: value({ driver: "builtin" }), fetch: value({ driver: "builtin" }) },
      git: {
        user: { name: value<string | null>(null), email: value<string | null>(null) },
      },
      runtime: { memoryMb: value(2048) },
    };
    expect(recorded.appliedSettingsHash).toBe(
      hashValue({
        effective: preChangeEffective,
        providerKeys: {},
        authHash: "auth-hash",
        gitAuthHash: "git-auth-hash",
        profile: "profile-hash",
        policyVersion: ATTACHMENTS_POLICY_VERSION,
        ruleHash: PROCESS_RULE_HASH,
      }),
    );
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    settings.setContext(true, 55);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    settings.setModel("deepseek/deepseek-pro");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
  });
});

interface ImageFixture {
  manager: InstanceManager;
  runtime: FakeAgentRuntime;
  app: ManagedApp;
  appDir: string;
  db: SqliteDatabase;
}

function imageFixture(
  status: ManagedApp["imageStatus"],
  imageRef: string | null,
  buildDeclaration = true,
  lifecycle: { deploymentLock?: DeploymentLock; lifecycleActivity?: LifecycleActivity } = {},
  images?: InstanceImageSource,
): ImageFixture {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-manager-image-"));
  dirs.push(dir);
  const appDir = path.join(dir, "apps", "web");
  mkdirSync(appDir, { recursive: true });
  if (buildDeclaration) {
    mkdirSync(path.join(appDir, ".hanse"), { recursive: true });
    writeFileSync(
      path.join(appDir, ".hanse", "app.yaml"),
      "name: web\nbuild:\n  dockerfile: Dockerfile\n",
      "utf8",
    );
    writeFileSync(path.join(appDir, "Dockerfile"), `FROM \${HANSE_BASE}\n`, "utf8");
  }
  const db = openDatabase(":memory:");
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(dir, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:web','p','web','apps/web','AGENTS.md',?)",
  ).run(now);
  db.prepare("UPDATE apps SET image_status = ?, image_ref = ? WHERE id = 'p:web'").run(
    status ?? "missing",
    imageRef,
  );
  const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4100");
  const manager = new InstanceManager(db, dir, {
    runtime,
    verify: async () => [],
    workspaceRoot: dir,
    ...lifecycle,
    ...(images === undefined ? {} : { images }),
  });
  return {
    manager,
    runtime,
    db,
    appDir,
    app: {
      id: "p:web",
      projectId: "p",
      appKey: "web",
      appDir,
      imageStatus: status,
      imageRef,
    },
  };
}

describe("InstanceManager app image selection", () => {
  it.each(["ready", "stale"] as const)("uses the built image when status is %s", async (status) => {
    const f = imageFixture(status, "hanse-app-p:web:build-1");
    await f.manager.ensure(f.app);
    expect(f.runtime.ensured[0]?.image).toBe("hanse-app-p:web:build-1");
  });

  it.each(["missing", "building", "error"] as const)(
    "refuses to start a build-configured app with status %s",
    async (status) => {
      const f = imageFixture(status, null);
      await expect(f.manager.ensure(f.app)).rejects.toThrow(/requires a built image/);
      expect(f.runtime.ensured).toHaveLength(0);
    },
  );

  it("refuses a ready app without an image reference", async () => {
    const f = imageFixture("ready", null);
    await expect(f.manager.ensure(f.app)).rejects.toThrow(/requires a built image/);
    expect(f.runtime.ensured).toHaveLength(0);
  });

  it("keeps the default image when the app has no build declaration", async () => {
    const f = imageFixture("missing", null, false);
    await f.manager.ensure(f.app);
    expect(f.runtime.ensured[0]?.image).toBe(
      process.env.HANSE_AGENT_IMAGE?.trim() || "agent-default",
    );
  });

  it("reconnects to a running container instead of replacing it after a failed build", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:build-1");
    const endpoint = await f.manager.ensure(f.app);
    await f.manager.ensure({ ...f.app, imageStatus: "error", imageRef: null });
    expect(f.runtime.ensured).toHaveLength(1);
    expect(f.runtime.deleted).toHaveLength(0);
    expect(await f.manager.ensure({ ...f.app, imageStatus: "error", imageRef: null })).toBe(
      endpoint,
    );
  });
  it("refuses an application whose sanitized state path collides with a sibling", async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.db
      .prepare(
        "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:web:api','p','web:api','apps/web-api-sibling','AGENTS.md',?)",
      )
      .run(now);
    await expect(
      f.manager.ensure({
        id: "p:web-api",
        projectId: "p",
        appKey: "web-api",
        appDir: path.join(f.dir, "apps", "web-api"),
      }),
    ).rejects.toThrow(/state_path_collision/);
    expect(f.runtime.ensured).toHaveLength(0);
  });
});

describe("InstanceManager applied image identity", () => {
  class ImageIdRuntime extends FakeAgentRuntime {
    readonly imageId: string | null;
    statusCalls = 0;

    constructor(imageId: string | null = "sha256:one") {
      super();
      this.imageId = imageId;
    }

    override async ensure(
      spec: Parameters<FakeAgentRuntime["ensure"]>[0],
    ): ReturnType<FakeAgentRuntime["ensure"]> {
      const status = await super.ensure(spec);
      const withImage = { ...status, imageId: this.imageId };
      this.statuses.set(spec.appId, withImage);
      return withImage;
    }

    override async status(appId: string): ReturnType<FakeAgentRuntime["status"]> {
      this.statusCalls += 1;
      return super.status(appId);
    }
  }

  function instanceRow(db: SqliteDatabase): {
    state: string;
    runtimeState: string;
    appliedImageId: string | null;
    appliedSettingsHash: string | null;
    appliedProfile: number | null;
    appliedSkillsHash: string | null;
  } {
    return db
      .prepare(
        `SELECT state, runtime_state AS runtimeState, applied_image_id AS appliedImageId,
                applied_settings_hash AS appliedSettingsHash, applied_profile AS appliedProfile,
                applied_skills_hash AS appliedSkillsHash
         FROM instances WHERE app_id = 'p:web'`,
      )
      .get() as {
      state: string;
      runtimeState: string;
      appliedImageId: string | null;
      appliedSettingsHash: string | null;
      appliedProfile: number | null;
      appliedSkillsHash: string | null;
    };
  }

  it("records the applied image ID on a destructive ensure", async () => {
    const runtime = new ImageIdRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);

    await manager.ensure(APP);

    expect(instanceRow(db).appliedImageId).toBe("sha256:one");
  });

  it("records the applied image ID on reconnect without clearing launch settings", async () => {
    const runtime = new ImageIdRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const recorded = instanceRow(db);
    db.prepare("UPDATE instances SET applied_image_id = NULL WHERE app_id = 'p:web'").run();

    await expect(manager.ensure(APP)).resolves.toBeDefined();

    const row = instanceRow(db);
    expect(row.appliedImageId).toBe("sha256:one");
    expect(row.appliedSettingsHash).toBe(recorded.appliedSettingsHash);
    expect(row.appliedProfile).toBe(recorded.appliedProfile);
    expect(runtime.deleted).toHaveLength(0);
    expect(runtime.ensured).toHaveLength(1);
  });

  it("records the applied image ID in resumeRunning without clearing launch settings", async () => {
    const runtime = new ImageIdRuntime();
    const initial = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await initial.manager.ensure(APP);
    const recorded = instanceRow(initial.db);
    initial.manager.detach();
    initial.db.prepare("UPDATE instances SET applied_image_id = NULL WHERE app_id = 'p:web'").run();

    const manager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      verify: async () => [],
      workspaceRoot: "/srv",
    });
    await manager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);

    const row = instanceRow(initial.db);
    expect(row.appliedImageId).toBe("sha256:one");
    expect(row.appliedSettingsHash).toBe(recorded.appliedSettingsHash);
    expect(row.appliedProfile).toBe(recorded.appliedProfile);
  });

  it("restores applied_skills_hash on resume so a skills change is classified correctly", async () => {
    const runtime = new FakeAgentRuntime();
    const skills = fakeSkills("skills-hash");
    const initial = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      skills.source,
    );
    await initial.manager.ensure(APP);
    expect(instanceRow(initial.db).appliedSkillsHash).toBe("skills-hash");
    initial.manager.detach();
    skills.setHash("skills-hash-2");

    const manager = new InstanceManager(initial.db, initial.dir, {
      runtime,
      settings: fakeSettings(),
      omoProfiles: fakeProfiles().source,
      skills: skills.source,
      workspaceRoot: "/srv",
      verify: async () => [],
    });
    await manager.resumeRunning([{ id: APP.id, projectId: "p", appKey: "web" }]);

    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["skills_changed"],
    });
  });

  it("records the applied image ID from the reconciler", async () => {
    const runtime = new ImageIdRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, imageId: "sha256:two" });

    await manager.reconcileStatuses();

    expect(instanceRow(db).appliedImageId).toBe("sha256:two");
  });

  it("does not probe or overwrite a persisted stopped row in the reconciler", async () => {
    const runtime = new ImageIdRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    db.prepare(
      "UPDATE instances SET state = 'stopped', runtime_state = 'stopped' WHERE app_id = 'p:web'",
    ).run();
    runtime.statusCalls = 0;

    await manager.reconcileStatuses();

    expect(runtime.statusCalls).toBe(0);
    expect(instanceRow(db)).toMatchObject({ state: "stopped", appliedImageId: "sha256:one" });
  });

  it("preserves the previous applied image ID when a stop status has no image", async () => {
    const runtime = new ImageIdRuntime();
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, imageId: null });

    await expect(manager.stopApp(APP.id)).resolves.toBe(true);

    expect(instanceRow(db)).toMatchObject({ state: "stopped", appliedImageId: "sha256:one" });
  });

  it("probes a stopped row once and persists the observed identity", async () => {
    const runtime = new ImageIdRuntime("sha256:probe");
    const { manager, db } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    await manager.stopApp(APP.id);
    db.prepare("UPDATE instances SET applied_image_id = NULL WHERE app_id = 'p:web'").run();
    const status = runtime.statuses.get(APP.id);
    runtime.statuses.set(APP.id, {
      ...(status ?? stoppedStatus(APP.id)),
      state: "running",
      endpoint: "http://127.0.0.1:4400",
      imageId: "sha256:probe",
    });

    await expect(manager.probeStatus(APP.id)).resolves.toBe(true);

    expect(instanceRow(db)).toMatchObject({
      state: "running",
      runtimeState: "running",
      appliedImageId: "sha256:probe",
    });
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toHaveLength(1);
  });

  it("does not probe a row whose persisted state is not stopped", async () => {
    const runtime = new ImageIdRuntime();
    const { manager } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    runtime.statusCalls = 0;

    await expect(manager.probeStatus(APP.id)).resolves.toBe(false);

    expect(runtime.statusCalls).toBe(0);
  });
});

describe("InstanceManager image preflight", () => {
  const builtRef = "hanse-app-p:web:build-1";

  it.each(["building", "build_error"] as const)(
    "starts a build-configured app with a usable ref while the state is %s",
    async (state) => {
      const images = new FakeImages(
        imageStateView({ state, usableImageRef: builtRef, targetImageId: "sha256:one" }),
      );
      const f = imageFixture("building", builtRef, true, {}, images);

      await f.manager.ensure(f.app);

      expect(f.runtime.ensured[0]?.image).toBe(builtRef);
    },
  );

  it("starts a build-configured app with a usable ref after a configuration error", async () => {
    const images = new FakeImages(
      imageStateView({ state: "build_error", usableImageRef: builtRef }),
    );
    const f = imageFixture("ready", builtRef, true, {}, images);
    writeFileSync(path.join(f.appDir, ".hanse", "app.yaml"), "name: [broken", "utf8");

    await f.manager.ensure(f.app);

    expect(f.runtime.ensured[0]?.image).toBe(builtRef);
  });

  it("uses the digest-bearing default reference for a default app", async () => {
    const previousDigest = process.env.HANSE_AGENT_IMAGE_DIGEST;
    process.env.HANSE_AGENT_IMAGE_DIGEST = "sha256:deadbeef";
    try {
      const images = new FakeImages(
        imageStateView({
          buildConfigured: false,
          status: "missing",
          imageRef: null,
          usableImageRef: null,
          targetImageId: "sha256:default",
        }),
      );
      const f = imageFixture("missing", null, false, {}, images);

      await f.manager.ensure(f.app);

      expect(f.runtime.ensured[0]?.image).toBe("agent-default@sha256:deadbeef");
    } finally {
      if (previousDigest === undefined) delete process.env.HANSE_AGENT_IMAGE_DIGEST;
      else process.env.HANSE_AGENT_IMAGE_DIGEST = previousDigest;
    }
  });

  it("rejects a build-configured app without a usable image and leaves the container untouched", async () => {
    const images = new FakeImages(
      imageStateView({ state: "not_ready", usableImageRef: null, targetImageId: null }),
    );
    const f = imageFixture("ready", builtRef, true, {}, images);

    await expect(f.manager.ensure(f.app)).rejects.toBeInstanceOf(ImageNotReadyError);

    expect(f.runtime.ensured).toHaveLength(0);
    expect(f.runtime.deleted).toHaveLength(0);
  });

  it("rejects a default app when the target image is unknown", async () => {
    const images = new FakeImages(
      imageStateView({
        buildConfigured: false,
        status: "missing",
        imageRef: null,
        usableImageRef: null,
        targetImageId: null,
        state: "unknown",
      }),
    );
    const f = imageFixture("missing", null, false, {}, images);

    await expect(f.manager.ensure(f.app)).rejects.toBeInstanceOf(DefaultImageUnavailableError);

    expect(f.runtime.ensured).toHaveLength(0);
  });

  it("adopts the durable build before resolving the image state", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("building", builtRef, true, {}, images);

    await f.manager.ensure(f.app);

    expect(images.order).toEqual(["adopt", "state"]);
    expect(images.adoptCalls).toEqual([f.app.id]);
  });

  it("launches the image ref selected by build adoption", async () => {
    const adoptedRef = "hanse-app-p:web:adopted";
    const images = new FakeImages(imageStateView({ usableImageRef: adoptedRef }));
    const f = imageFixture("building", "hanse-app-p:web:pending", true, {}, images);
    images.onAdopt = () => {
      f.db.prepare("UPDATE apps SET image_ref = ? WHERE id = ?").run(adoptedRef, f.app.id);
    };

    await f.manager.ensure(f.app);

    expect(f.runtime.ensured[0]?.image).toBe(adoptedRef);
  });

  it("preflightRestart rejects a not-ready image before touching a running container", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);
    await f.manager.ensure(f.app);
    images.view = imageStateView({
      state: "not_ready",
      usableImageRef: null,
      targetImageId: null,
    });

    await expect(f.manager.preflightRestart(f.app)).rejects.toBeInstanceOf(ImageNotReadyError);

    expect(images.adoptCalls).toEqual([f.app.id, f.app.id]);
    expect(f.runtime.deleted).toHaveLength(0);
    expect(f.runtime.ensured).toHaveLength(1);
  });

  it("preflightRestart does not probe or preflight a stopped app", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);

    await expect(f.manager.preflightRestart(f.app)).resolves.toBe(false);

    expect(images.adoptCalls).toHaveLength(0);
    expect(images.stateCalls).toHaveLength(0);
  });

  it("restartIfRunning rejects a not-ready image and keeps the running container", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);
    await f.manager.ensure(f.app);
    images.view = imageStateView({
      state: "build_error",
      usableImageRef: null,
      targetImageId: null,
    });

    await expect(f.manager.restartIfRunning(f.app)).rejects.toBeInstanceOf(ImageNotReadyError);

    expect(f.runtime.deleted).toHaveLength(0);
    expect(f.runtime.ensured).toHaveLength(1);
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
  });

  it("restartIfRunning proceeds with a usable ref while the app is building", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);
    await f.manager.ensure(f.app);
    images.view = imageStateView({ state: "building", usableImageRef: builtRef });

    await expect(f.manager.restartIfRunning(f.app)).resolves.toBe(true);

    expect(f.runtime.deleted).toEqual([f.app.id]);
    expect(f.runtime.ensured).toHaveLength(2);
    expect(f.runtime.ensured[1]?.image).toBe(builtRef);
  });
});

describe("InstanceManager image rollback", () => {
  interface ImageRow {
    image_status: string;
    image_ref: string | null;
    image_hash: string | null;
    image_base_digest: string | null;
    image_built_at: string | null;
    image_error: string | null;
  }

  function imageRow(db: SqliteDatabase, appId: string): ImageRow {
    return db
      .prepare(
        `SELECT image_status, image_ref, image_hash, image_base_digest, image_built_at, image_error
         FROM apps WHERE id = ?`,
      )
      .get(appId) as ImageRow;
  }

  interface FullImageRow extends ImageRow {
    image_base_ref: string | null;
    image_base_kind: string | null;
    image_hash_version: number;
    image_build_id: string | null;
    image_build_ref: string | null;
    image_build_started_at: string | null;
    image_build_rejected_ref: string | null;
  }

  function fullImageRow(db: SqliteDatabase, appId: string): FullImageRow {
    return db
      .prepare(
        `SELECT image_status, image_ref, image_hash, image_base_digest, image_built_at,
                image_error, image_base_ref, image_base_kind, image_hash_version,
                image_build_id, image_build_ref, image_build_started_at,
                image_build_rejected_ref
         FROM apps WHERE id = ?`,
      )
      .get(appId) as FullImageRow;
  }

  function setImage(db: SqliteDatabase, appId: string, values: Partial<ImageRow>): void {
    const current = imageRow(db, appId);
    db.prepare(
      `UPDATE apps SET image_status = @image_status, image_ref = @image_ref,
         image_hash = @image_hash, image_base_digest = @image_base_digest,
         image_built_at = @image_built_at, image_error = @image_error
       WHERE id = @id`,
    ).run({ id: appId, ...current, ...values });
  }

  function rollbackOne(f: ImageFixture) {
    return async () => {
      setImage(f.db, f.app.id, {
        image_status: "ready",
        image_ref: "hanse-app-p:web:one",
        image_hash: "hash-one",
        image_base_digest: "base-one",
        image_built_at: "2026-01-01T00:00:00.000Z",
        image_error: null,
      });
      return {
        appId: f.app.id,
        appKey: "web",
        status: "ready" as const,
        imageRef: "hanse-app-p:web:one",
        previousImageRef: "hanse-app-p:web:two",
        builtAt: "2026-01-01T00:00:00.000Z",
      };
    };
  }

  it("updates a stopped app and re-reads the new ref on the next ensure", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");

    const outcome = await f.manager.rollbackImage(f.app, rollbackOne(f));

    expect(outcome.restarted).toBe(false);
    expect(outcome.result.imageRef).toBe("hanse-app-p:web:one");
    expect(f.runtime.ensured).toHaveLength(0);
    expect(imageRow(f.db, f.app.id).image_ref).toBe("hanse-app-p:web:one");

    await f.manager.ensure({ ...f.app, imageRef: "hanse-app-p:web:two" });
    expect(f.runtime.ensured[0]?.image).toBe("hanse-app-p:web:one");
  });

  it("restarts a running app on the new image and reports restarted", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");
    await f.manager.ensure(f.app);

    const outcome = await f.manager.rollbackImage(f.app, rollbackOne(f));

    expect(outcome.restarted).toBe(true);
    expect(f.runtime.deleted).toEqual([f.app.id]);
    expect(f.runtime.ensured).toHaveLength(2);
    expect(f.runtime.ensured[1]?.image).toBe("hanse-app-p:web:one");
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
  });

  it("returns 409 without a DB change when a restart claim is already held", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");
    await f.manager.ensure(f.app);
    const hold = f.manager.beginRestart(f.app);
    expect(hold.accepted).toBe(true);
    let called = false;

    await expect(
      f.manager.rollbackImage(f.app, async () => {
        called = true;
        return rollbackOne(f)();
      }),
    ).rejects.toBeInstanceOf(RestartInProgressError);

    expect(called).toBe(false);
    expect(imageRow(f.db, f.app.id).image_ref).toBe("hanse-app-p:web:two");
    await hold.completion;
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
  });

  it("returns 409 without a claim or DB change when the deployment lock is active", async () => {
    const lockDir = mkdtempSync(path.join(tmpdir(), "hanse-manager-rollback-lock-"));
    dirs.push(lockDir);
    const lockPath = path.join(lockDir, "deploy.lock");
    const activity = new LifecycleActivity();
    const f = imageFixture("ready", "hanse-app-p:web:two", true, {
      deploymentLock: new DeploymentLock(lockPath),
      lifecycleActivity: activity,
    });
    await f.manager.ensure(f.app);
    const now = new Date();
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        id: "lock-1",
        phase: "switching",
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      }),
      "utf8",
    );
    let called = false;

    await expect(
      f.manager.rollbackImage(f.app, async () => {
        called = true;
        return rollbackOne(f)();
      }),
    ).rejects.toBeInstanceOf(DeploymentInProgressError);

    expect(called).toBe(false);
    expect(imageRow(f.db, f.app.id).image_ref).toBe("hanse-app-p:web:two");
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
    expect(activity.count).toBe(0);
  });

  it("restores every image field when the restart fails", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");
    setImage(f.db, f.app.id, {
      image_hash: "hash-two",
      image_base_digest: "base-two",
      image_built_at: "2026-01-02T00:00:00.000Z",
      image_error: "stale-warning",
    });
    await f.manager.ensure(f.app);
    const before = imageRow(f.db, f.app.id);
    f.runtime.ensure = async () => {
      throw new Error("start failed");
    };

    await expect(f.manager.rollbackImage(f.app, rollbackOne(f))).rejects.toBeInstanceOf(
      ImageRollbackIncompleteError,
    );

    expect(imageRow(f.db, f.app.id)).toEqual(before);
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
  });

  it("restores base/build fields and rethrows a typed error from the recomputed state", async () => {
    const images = new FakeImages(imageStateView({ usableImageRef: "hanse-app-p:web:two" }));
    const f = imageFixture("ready", "hanse-app-p:web:two", true, {}, images);
    setImage(f.db, f.app.id, {
      image_hash: "hash-two",
      image_base_digest: "base-two",
      image_built_at: "2026-01-02T00:00:00.000Z",
      image_error: "stale-warning",
    });
    f.db
      .prepare(
        `UPDATE apps SET image_base_ref = 'agent-base@sha256:two', image_base_kind = 'base',
           image_hash_version = 2, image_build_id = 'build-9',
           image_build_ref = 'hanse-app-p:web:two',
           image_build_started_at = '2026-01-02T00:00:00.000Z',
           image_build_rejected_ref = 'hanse-app-p:web:rejected'
         WHERE id = ?`,
      )
      .run(f.app.id);
    await f.manager.ensure(f.app);
    const before = fullImageRow(f.db, f.app.id);
    images.onImageState = () => {
      const current = fullImageRow(f.db, f.app.id);
      return current.image_ref === "hanse-app-p:web:one"
        ? imageStateView({ state: "not_ready", usableImageRef: null, targetImageId: null })
        : imageStateView({
            state: "current",
            usableImageRef: current.image_ref,
            targetImageId: "sha256:two",
          });
    };

    let thrown: unknown;
    try {
      await f.manager.rollbackImage(f.app, async () => {
        f.db
          .prepare(
            `UPDATE apps SET image_status = 'ready', image_ref = 'hanse-app-p:web:one',
               image_base_ref = 'agent-default', image_base_kind = 'default',
               image_hash_version = 1, image_build_id = NULL, image_build_ref = NULL,
               image_build_started_at = NULL, image_build_rejected_ref = NULL
             WHERE id = ?`,
          )
          .run(f.app.id);
        return {
          appId: f.app.id,
          appKey: "web",
          status: "ready" as const,
          imageRef: "hanse-app-p:web:one",
          previousImageRef: "hanse-app-p:web:two",
          builtAt: "2026-01-01T00:00:00.000Z",
        };
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ImageNotReadyError);
    expect((thrown as ImageNotReadyError).state).toBe("current");
    expect(fullImageRow(f.db, f.app.id)).toEqual(before);
    expect(f.runtime.deleted).toHaveLength(0);
  });

  it("returns 500 when restoring the snapshot also fails", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");
    await f.manager.ensure(f.app);
    const original = f.runtime.ensure.bind(f.runtime);
    let calls = 0;
    f.runtime.ensure = async (spec) => {
      calls += 1;
      if (calls === 1) {
        f.db.exec("ALTER TABLE apps RENAME TO apps_archive");
        throw new Error("start failed");
      }
      return original(spec);
    };

    await expect(f.manager.rollbackImage(f.app, rollbackOne(f))).rejects.toBeInstanceOf(
      ImageRollbackRestoreError,
    );
    expect(f.manager.isRestarting(f.app.id)).toBe(false);
  });

  it("starts a queued ensure on the new image when the rollback waits for the lock", async () => {
    class GatedFirstEnsure extends FakeAgentRuntime {
      calls = 0;
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.calls += 1;
        if (this.calls === 1) {
          this.entered.resolve();
          await this.gate.promise;
        }
        return super.ensure(spec);
      }
    }

    const runtime = new GatedFirstEnsure(() => "http://127.0.0.1:4310");
    const f = imageFixture("ready", "hanse-app-p:web:two");
    const manager = new InstanceManager(f.db, path.dirname(path.dirname(f.appDir)), {
      runtime,
      verify: async () => [],
      workspaceRoot: path.dirname(f.appDir),
    });
    const start = manager.ensure(f.app);
    await runtime.entered.promise;
    const rollback = manager.rollbackImage(f.app, rollbackOne(f));
    runtime.gate.resolve();
    await expect(start).resolves.toBe("http://127.0.0.1:4310");

    const outcome = await rollback;
    expect(outcome.restarted).toBe(true);
    expect(runtime.ensured[1]?.image).toBe("hanse-app-p:web:one");
  });

  it("never calls public ensure or restartIfRunning while holding the app lock", async () => {
    const f = imageFixture("ready", "hanse-app-p:web:two");
    await f.manager.ensure(f.app);
    let publicCalls = 0;
    f.manager.ensure = (async () => {
      publicCalls += 1;
      throw new Error("public ensure called");
    }) as InstanceManager["ensure"];
    f.manager.restartIfRunning = (async () => {
      publicCalls += 1;
      throw new Error("public restartIfRunning called");
    }) as InstanceManager["restartIfRunning"];

    const outcome = await f.manager.rollbackImage(f.app, rollbackOne(f));

    expect(outcome.restarted).toBe(true);
    expect(publicCalls).toBe(0);
  });
});

describe("InstanceManager deployment lock", () => {
  function activeLock(): string {
    const now = new Date();
    return JSON.stringify({
      version: 1,
      id: "lock-1",
      phase: "switching",
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    });
  }

  function lockFixture(): {
    f: Fixture;
    lock: DeploymentLock;
    lockPath: string;
    activity: LifecycleActivity;
    runtime: FakeAgentRuntime;
  } {
    const lockDir = mkdtempSync(path.join(tmpdir(), "hanse-manager-lock-"));
    dirs.push(lockDir);
    const lockPath = path.join(lockDir, "deploy.lock");
    const lock = new DeploymentLock(lockPath);
    const activity = new LifecycleActivity();
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4101");
    const f = fixture(
      runtime,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { deploymentLock: lock, lifecycleActivity: activity },
    );
    return { f, lock, lockPath, activity, runtime };
  }

  it("allows a fast reconnect under an active lock without counting it", async () => {
    const { f, lockPath, activity, runtime } = lockFixture();
    const endpoint = await f.manager.ensure(APP);
    expect(activity.count).toBe(0);
    writeFileSync(lockPath, activeLock(), "utf8");

    await expect(f.manager.ensure(APP)).resolves.toBe(endpoint);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    expect(activity.count).toBe(0);
  });

  it("refuses to start a stopped app under an active lock", async () => {
    const { f, lockPath, activity, runtime } = lockFixture();
    writeFileSync(lockPath, activeLock(), "utf8");

    await expect(f.manager.ensure(APP)).rejects.toBeInstanceOf(DeploymentInProgressError);
    expect(runtime.ensured).toEqual([]);
    expect(runtime.deleted).toEqual([]);
    expect(activity.count).toBe(0);
  });

  it("does not delete a running app whose endpoint is missing under a lock", async () => {
    const { f, lockPath, activity, runtime } = lockFixture();
    await f.manager.ensure(APP);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing status");
    runtime.statuses.set(APP.id, { ...status, endpoint: null });
    writeFileSync(lockPath, activeLock(), "utf8");

    const second = new InstanceManager(f.db, f.dir, {
      runtime,
      workspaceRoot: "/srv",
      deploymentLock: new DeploymentLock(lockPath),
      lifecycleActivity: activity,
    });
    await expect(second.ensure(APP)).rejects.toBeInstanceOf(DeploymentInProgressError);
    expect(runtime.deleted).toEqual([]);
    expect(runtime.ensured).toHaveLength(1);
    expect(activity.count).toBe(0);
  });

  it("guards stop, restart, deletion stop, and stopAll at entry", async () => {
    const { f, lockPath, runtime } = lockFixture();
    await f.manager.ensure(APP);
    writeFileSync(lockPath, activeLock(), "utf8");

    await expect(f.manager.stopApp(APP.id)).rejects.toBeInstanceOf(DeploymentInProgressError);
    await expect(f.manager.restartIfRunning(APP)).rejects.toBeInstanceOf(DeploymentInProgressError);
    await expect(f.manager.stopForDeletion(APP.id)).rejects.toBeInstanceOf(
      DeploymentInProgressError,
    );
    await expect(f.manager.stopAll()).rejects.toBeInstanceOf(DeploymentInProgressError);

    expect(runtime.deleted).toEqual([]);
    const deleting = f.db.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as {
      deleting: number;
    };
    expect(deleting.deleting).toBe(0);
    expect(f.manager.isRunning(APP.id)).toBe(true);
  });

  it("runs an operation that passed its guard before the lock to completion", async () => {
    class GatedRuntime extends FakeAgentRuntime {
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.entered.resolve();
        await this.gate.promise;
        return super.ensure(spec);
      }
    }

    const runtime = new GatedRuntime(() => "http://127.0.0.1:4102");
    const activity = new LifecycleActivity();
    const f = fixture(
      runtime,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { lifecycleActivity: activity },
    );
    const pending = f.manager.ensure(APP);
    await runtime.entered.promise;
    expect(activity.count).toBe(1);

    runtime.gate.resolve();
    await expect(pending).resolves.toBe("http://127.0.0.1:4102");
    expect(activity.count).toBe(0);
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toEqual([]);
    expect(f.manager.isRunning(APP.id)).toBe(true);
  });

  it("keeps one activity span across a restart's stop and start", async () => {
    class SecondCallGate extends FakeAgentRuntime {
      calls = 0;
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.calls += 1;
        if (this.calls === 2) {
          this.entered.resolve();
          await this.gate.promise;
        }
        return super.ensure(spec);
      }
    }

    const runtime = new SecondCallGate(() => "http://127.0.0.1:4103");
    const activity = new LifecycleActivity();
    const f = fixture(
      runtime,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { lifecycleActivity: activity },
    );
    await f.manager.ensure(APP);
    const pending = f.manager.restartIfRunning(APP);
    await runtime.entered.promise;
    expect(activity.count).toBe(1);
    expect(runtime.deleted).toEqual([APP.id]);
    runtime.gate.resolve();
    await expect(pending).resolves.toBe(true);
    expect(activity.count).toBe(0);
  });
});

describe("InstanceManager restart claims", () => {
  it("accepts exactly one same-tick async claim", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4300");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    const first = f.manager.beginRestart(APP);
    const second = f.manager.beginRestart(APP);
    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(false);
    expect(second.completion).toBeUndefined();

    await expect(first.completion).resolves.toBe(true);
    expect(f.manager.isRestarting(APP.id)).toBe(false);
    expect(runtime.ensured).toHaveLength(2);
  });

  it("rejects a synchronous restart while an async claim is held", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4301");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    const claim = f.manager.beginRestart(APP);
    expect(claim.accepted).toBe(true);
    await expect(f.manager.restartIfRunning(APP)).rejects.toBeInstanceOf(RestartInProgressError);
    await expect(claim.completion).resolves.toBe(true);
    expect(f.manager.isRestarting(APP.id)).toBe(false);
  });

  it("returns before a slow async restart completes and releases the claim", async () => {
    class SlowRuntime extends FakeAgentRuntime {
      calls = 0;
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.calls += 1;
        if (this.calls === 2) {
          this.entered.resolve();
          await this.gate.promise;
        }
        return super.ensure(spec);
      }
    }

    const runtime = new SlowRuntime(() => "http://127.0.0.1:4302");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    const claim = f.manager.beginRestart(APP);
    expect(claim.accepted).toBe(true);
    await runtime.entered.promise;
    expect(f.manager.isRestarting(APP.id)).toBe(true);

    runtime.gate.resolve();
    await expect(claim.completion).resolves.toBe(true);
    expect(f.manager.isRestarting(APP.id)).toBe(false);
  });

  it("releases the claim when a restart fails", async () => {
    class FailingRestartRuntime extends FakeAgentRuntime {
      calls = 0;

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.calls += 1;
        if (this.calls === 2) {
          throw new Error("start failed");
        }
        return super.ensure(spec);
      }
    }

    const runtime = new FailingRestartRuntime(() => "http://127.0.0.1:4303");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    await expect(f.manager.restartIfRunning(APP)).rejects.toThrow("start failed");
    expect(f.manager.isRestarting(APP.id)).toBe(false);
  });

  it("completes a restart that passed its guard before a lock appeared", async () => {
    class GatedRuntime extends FakeAgentRuntime {
      calls = 0;
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();

      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.calls += 1;
        if (this.calls === 2) {
          this.entered.resolve();
          await this.gate.promise;
        }
        return super.ensure(spec);
      }
    }

    const lockDir = mkdtempSync(path.join(tmpdir(), "hanse-manager-restart-lock-"));
    dirs.push(lockDir);
    const lockPath = path.join(lockDir, "deploy.lock");
    const runtime = new GatedRuntime(() => "http://127.0.0.1:4304");
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { deploymentLock: new DeploymentLock(lockPath), lifecycleActivity: new LifecycleActivity() },
    );
    await f.manager.ensure(APP);

    const pending = f.manager.restartIfRunning(APP);
    await runtime.entered.promise;
    const now = new Date();
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        id: "lock-1",
        phase: "switching",
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      }),
      "utf8",
    );
    runtime.gate.resolve();

    await expect(pending).resolves.toBe(true);
    expect(runtime.ensured).toHaveLength(2);
  });

  it("keeps a 202 claim in memory only (process-exit limitation)", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4305");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);

    const claim = f.manager.beginRestart(APP);
    expect(claim.accepted).toBe(true);
    expect(f.manager.isRestarting(APP.id)).toBe(true);

    // A replacement process has its own in-memory claim map; a 202 claim does not survive an exit.
    const replacement = new InstanceManager(f.db, f.dir, {
      runtime,
      verify: async () => [],
      workspaceRoot: "/srv",
    });
    expect(replacement.isRestarting(APP.id)).toBe(false);

    await claim.completion;
  });
});

describe("InstanceManager attachments policy and runner marker", () => {
  it("pre-creates the attachments root, passes credential denies, and marks the runner bind", async () => {
    const runtime = new FakeAgentRuntime();
    let denyPatterns: string[] = [];
    let bashProbes: string[] | undefined;
    const { manager, dir } = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async (options) => {
        denyPatterns = options.denyPatterns;
        bashProbes = options.bashProbes;
        return [];
      },
      { hostWorkspace: "/srv", hostAgents: "/agents", workspaceRoot: "/srv" },
    );
    await manager.ensure(APP);
    expect(bashProbes).toEqual(BASH_DENY_PROBES);
    expect(runtime.ensured[0]?.attachmentsReadOnly).toBe(true);
    expect(manager.attachmentsPathMode()).toBe("host");
    expect(manager.containerAgentsRoot()).toBe("/data/agents");
    expect(manager.attachmentVisibleRoot({ projectId: "p", appKey: "web" })).toBe(
      "/data/agents/p/web/attachments",
    );
    const appRoot = path.join(dir, "p", "web");
    expect(denyPatterns).toEqual(
      credentialDenyPatterns({
        appRoot,
        home: path.join(appRoot, "home"),
        xdgDataHome: path.join(appRoot, "data"),
        passwordFile: path.join(appRoot, "state", "opencode-password"),
      }),
    );
    expect(existsSync(path.join(dir, "p", "web", "attachments"))).toBe(true);
  });

  it("uses the fixed container mounts for git env, deny patterns, and attachments", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "hanse-manager-mounts-"));
    dirs.push(base);
    const workspace = path.join(base, "workspace");
    const hostAgents = path.join(base, "agents");
    const hostMounts = path.join(base, "mounts");
    const appDir = path.join(workspace, "apps", "web");
    mkdirSync(appDir, { recursive: true });
    const privateKey =
      "-----BEGIN OPENSSH PRIVATE KEY-----\nkey-material\n-----END OPENSSH PRIVATE KEY-----\n";
    const settings = fakeSettings({
      gitIdentity: { name: "Ada Lovelace", email: "ada@example.com" },
      gitAuth: {
        ssh: {
          privateKey,
          knownHosts: "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA",
        },
        https: { hosts: ["github.com"], username: "x-access-token", token: "https-token" },
      },
    });
    const runtime = new FakeAgentRuntime();
    let denyPatterns: string[] = [];
    const { manager, dir } = fixture(
      runtime,
      settings,
      fakeProfiles().source,
      undefined,
      async (options) => {
        denyPatterns = options.denyPatterns;
        return [];
      },
      { hostWorkspace: workspace, hostAgents, workspaceRoot: workspace, hostMounts },
    );

    await manager.ensure({ ...APP, appDir });

    const spec = runtime.ensured[0];
    if (spec === undefined) throw new Error("missing runtime spec");
    expect(spec.env.GIT_CONFIG_GLOBAL).toBe("/run/hanse/git/app/config");
    expect(spec.env.GIT_SSH_COMMAND).toBe("'/run/hanse/git/app/ssh'");
    expect(spec.env.GIT_ASKPASS).toBe("/run/hanse/git/app/askpass");
    expect(spec.env.HANSE_CREDENTIALS_DIR).toBe("/run/hanse/git/app");

    const mountsGit = path.join(hostMounts, "p", "web", "git");
    for (const file of [
      "config",
      "ssh",
      "askpass",
      "id",
      "known_hosts",
      "token",
      "username",
      "https_hosts",
    ]) {
      expect(existsSync(path.join(mountsGit, file)), file).toBe(true);
    }
    expect(existsSync(path.join(dir, "p", "web", "home", ".config", "hanse", "git"))).toBe(false);
    expect(existsSync(path.join(hostMounts, "p", "web", "attachments"))).toBe(true);

    expect(manager.attachmentsPathMode()).toBe("host");
    expect(manager.attachmentVisibleRoot({ projectId: "p", appKey: "web" })).toBe(
      "/run/hanse/attachments",
    );

    const appRoot = path.join(dir, "p", "web");
    expect(denyPatterns).toContain("/run/hanse/git/app/*");
    expect(denyPatterns).toEqual(
      credentialDenyPatterns({
        appRoot,
        home: path.join(appRoot, "home"),
        xdgDataHome: path.join(appRoot, "data"),
        passwordFile: path.join(appRoot, "state", "opencode-password"),
        credentialsDir: "/run/hanse/git/app",
      }),
    );
  });
});

describe("custom model provider projection", () => {
  const providerInput = {
    id: "llm-lan",
    name: "LLM LAN",
    baseUrl: "http://gateway:4000/v1",
    models: [{ id: "deepseek", limit: { context: 1000, output: 100 } }],
  };

  function providerFixture(): {
    db: SqliteDatabase;
    modelProviders: ModelProviderService;
    runtime: FakeAgentRuntime;
    manager: InstanceManager;
  } {
    const { db, dir } = fixture();
    const modelProviders = new ModelProviderService({ db });
    const runtime = new FakeAgentRuntime();
    const manager = new InstanceManager(db, dir, {
      runtime,
      settings: fakeSettings(),
      omoProfiles: fakeProfiles().source,
      modelProviders,
      workspaceRoot: "/srv",
      verify: async () => [],
    });
    return { db, modelProviders, runtime, manager };
  }

  it("projects a provider into the runner spec", async () => {
    const { db, modelProviders, runtime, manager } = providerFixture();
    modelProviders.create(providerInput, "operator");
    await manager.ensure(APP);
    const overlay = overlayOf(runtime.ensured[0] ?? { env: {} });
    expect(overlay.provider).toEqual({
      "llm-lan": {
        npm: "@ai-sdk/openai-compatible",
        name: "LLM LAN",
        options: { baseURL: "http://gateway:4000/v1" },
        models: { deepseek: { limit: { context: 1000, output: 100 } } },
      },
    });
    const recorded = db
      .prepare("SELECT applied_settings_hash AS hash FROM instances WHERE app_id = ?")
      .get(APP.id) as { hash: string };
    expect(recorded.hash).toBe(
      settingsHashFor(
        fakeSettings().snapshot({ projectId: "p", appKey: "web" }),
        "profile-hash",
        undefined,
        modelProviders.snapshot().hash,
        PROCESS_RULE_HASH,
      ),
    );
  });

  it("keeps the old overlay and hash for an empty registry", async () => {
    const { db, runtime, manager } = providerFixture();
    await manager.ensure(APP);
    const overlay = overlayOf(runtime.ensured[0] ?? { env: {} });
    expect(overlay).not.toHaveProperty("provider");
    const recorded = db
      .prepare("SELECT applied_settings_hash AS hash FROM instances WHERE app_id = ?")
      .get(APP.id) as { hash: string };
    expect(recorded.hash).toBe(
      settingsHashFor(
        fakeSettings().snapshot({ projectId: "p", appKey: "web" }),
        "profile-hash",
        undefined,
        undefined,
        PROCESS_RULE_HASH,
      ),
    );
  });

  it("marks a running app restart-required when a provider changes", async () => {
    const { modelProviders, manager } = providerFixture();
    modelProviders.create(providerInput, "operator");
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });
    modelProviders.update("llm-lan", { ...providerInput, name: "Renamed" }, "operator");
    expect(manager.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
  });
});

describe("InstanceManager process rule materialization", () => {
  function captureLogs(): {
    logger: Logger;
    entries: Array<{ message: string; fields?: Record<string, unknown> }>;
  } {
    const entries: Array<{ message: string; fields?: Record<string, unknown> }> = [];
    return {
      entries,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: (message, fields) => {
          entries.push({ message, fields });
        },
        error: () => undefined,
      },
    };
  }

  function replacementManager(
    db: SqliteDatabase,
    dir: string,
    runtime: FakeAgentRuntime,
    logger?: Logger,
  ): InstanceManager {
    return new InstanceManager(db, dir, {
      runtime,
      settings: fakeSettings(),
      omoProfiles: fakeProfiles().source,
      workspaceRoot: "/srv",
      verify: async () => [],
      ...(logger === undefined ? {} : { logger }),
    });
  }

  it("writes the active rule, applied sidecar, and applied hash on start", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const env = resolveInstanceEnv(dir, { projectId: "p", app: "web" });

    await manager.ensure({
      ...APP,
      instructions: ["/srv/shared/AGENTS.md", "shared/notes.md"],
    });

    expect(readProcessRule(env)).toBe(PROCESS_RULE_TEXT);
    expect(readAppliedRule(env)).toBe(PROCESS_RULE_TEXT);
    const overlay = overlayOf(runtime.ensured[0] ?? { env: {} });
    expect(overlay.instructions).toEqual([
      "/srv/shared/AGENTS.md",
      "shared/notes.md",
      processRulePath(env),
    ]);
    expect(
      db
        .prepare("SELECT applied_rule_hash AS appliedRuleHash FROM instances WHERE app_id = ?")
        .get(APP.id),
    ).toEqual({ appliedRuleHash: PROCESS_RULE_HASH });
  });

  it("materializes shared instruction sources before the contract and process rule", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const env = resolveInstanceEnv(dir, { projectId: "p", app: "web" });
    const source = path.join(dir, "shared-source.md");
    writeFileSync(source, "# Shared\n", "utf8");
    const contract = "/srv/apps/web/AGENTS.md";

    await manager.ensure({
      ...APP,
      instructions: [contract],
      sharedInstructions: [source],
    });

    const overlay = overlayOf(runtime.ensured[0] ?? { env: {} });
    const materialized = path.join(env.XDG_STATE_HOME, "hanse", "instructions", "shared-00.md");
    expect(overlay.instructions).toEqual([materialized, contract, processRulePath(env)]);
    expect(readFileSync(materialized, "utf8")).toBe("# Shared\n");
  });

  it("marks a running app restart-required when the applied hash predates the rule hash", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const { manager, db, dir } = fixture(runtime, settings, fakeProfiles().source);
    await manager.ensure(APP);
    expect(manager.pendingRestart(APP.id)).toEqual({ pending: false, reasons: [] });

    const legacyHash = settingsHashFor(
      settings.snapshot({ projectId: "p", appKey: "web" }),
      "profile-hash",
    );
    db.prepare("UPDATE instances SET applied_settings_hash = ? WHERE app_id = ?").run(
      legacyHash,
      APP.id,
    );

    expect(replacementManager(db, dir, runtime).pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
  });

  it("restores a trusted applied sidecar on reconnect without changing applied hashes", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const env = resolveInstanceEnv(dir, { projectId: "p", app: "web" });
    const appliedContent = "applied safe-test rule";
    const appliedHash = hashFileContent(appliedContent);
    writeAppliedRule(env, appliedContent);
    writeProcessRule(env, "newer code rule");
    db.prepare("UPDATE instances SET applied_rule_hash = ? WHERE app_id = ?").run(
      appliedHash,
      APP.id,
    );

    await replacementManager(db, dir, runtime).ensure(APP);

    expect(readProcessRule(env)).toBe(appliedContent);
    expect(readAppliedRule(env)).toBe(appliedContent);
    expect(
      db
        .prepare("SELECT applied_rule_hash AS appliedRuleHash FROM instances WHERE app_id = ?")
        .get(APP.id),
    ).toEqual({ appliedRuleHash: appliedHash });
    expect(runtime.ensured).toHaveLength(1);
    expect(runtime.deleted).toHaveLength(0);
  });

  it("restores the current rule, keeps the applied hash, and warns when the sidecar is missing", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const env = resolveInstanceEnv(dir, { projectId: "p", app: "web" });
    const appliedHash = hashFileContent("trusted but missing");
    db.prepare(
      "UPDATE instances SET applied_rule_hash = ?, applied_settings_hash = ? WHERE app_id = ?",
    ).run(
      appliedHash,
      settingsHashFor(fakeSettings().snapshot({ projectId: "p", appKey: "web" }), "profile-hash"),
      APP.id,
    );
    rmSync(processRuleAppliedPath(env), { force: true });
    writeProcessRule(env, "tampered active rule");
    const { logger, entries } = captureLogs();

    const replacement = replacementManager(db, dir, runtime, logger);
    await replacement.ensure(APP);

    expect(readProcessRule(env)).toBe(PROCESS_RULE_TEXT);
    expect(
      db
        .prepare("SELECT applied_rule_hash AS appliedRuleHash FROM instances WHERE app_id = ?")
        .get(APP.id),
    ).toEqual({ appliedRuleHash: appliedHash });
    expect(entries.filter((entry) => entry.message === "process_rule_integrity_failed")).toEqual([
      {
        message: "process_rule_integrity_failed",
        fields: { appId: APP.id, reason: "missing_sidecar" },
      },
    ]);
    expect(replacement.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
    expect(runtime.ensured).toHaveLength(1);
  });

  it("restores the current rule and warns on a sidecar hash mismatch", async () => {
    const runtime = new FakeAgentRuntime();
    const { manager, db, dir } = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await manager.ensure(APP);
    const env = resolveInstanceEnv(dir, { projectId: "p", app: "web" });
    writeAppliedRule(env, "tampered applied rule");
    writeProcessRule(env, "tampered active rule");
    const legacyHash = settingsHashFor(
      fakeSettings().snapshot({ projectId: "p", appKey: "web" }),
      "profile-hash",
    );
    db.prepare("UPDATE instances SET applied_settings_hash = ? WHERE app_id = ?").run(
      legacyHash,
      APP.id,
    );
    const { logger, entries } = captureLogs();

    const replacement = replacementManager(db, dir, runtime, logger);
    await replacement.ensure(APP);

    expect(readProcessRule(env)).toBe(PROCESS_RULE_TEXT);
    expect(readAppliedRule(env)).toBe("tampered applied rule");
    expect(
      db
        .prepare("SELECT applied_rule_hash AS appliedRuleHash FROM instances WHERE app_id = ?")
        .get(APP.id),
    ).toEqual({ appliedRuleHash: PROCESS_RULE_HASH });
    expect(entries.filter((entry) => entry.message === "process_rule_integrity_failed")).toEqual([
      {
        message: "process_rule_integrity_failed",
        fields: { appId: APP.id, reason: "hash_mismatch" },
      },
    ]);
    expect(replacement.pendingRestart(APP.id)).toEqual({
      pending: true,
      reasons: ["settings_changed"],
    });
    expect(runtime.ensured).toHaveLength(1);
  });
});

describe("InstanceManager activity hooks", () => {
  function activitySpy(): {
    calls: Array<[string, string]>;
    touch(appId: string, reason: string): void;
  } {
    const calls: Array<[string, string]> = [];
    return { calls, touch: (appId, reason) => calls.push([appId, reason]) };
  }

  it("resolves a running endpoint after detach and installs authorization", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4213");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const endpoint = runtime.endpoints.get(APP.id);
    if (endpoint === undefined) throw new Error("missing endpoint");
    f.manager.detach();
    expect(authorizationFor(endpoint)).toBeUndefined();

    await expect(f.manager.activityEndpoint(APP.id)).resolves.toEqual({
      state: "running",
      endpoint,
    });
    expect(authorizationFor(endpoint)).toMatch(/^Basic /);
  });

  it("returns not_running for a stopped runtime and unprobeable without a password", async () => {
    const runtime = new FakeAgentRuntime(() => "http://127.0.0.1:4214");
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    f.manager.detach();
    markRuntimeStopped(runtime, APP.id);
    await expect(f.manager.activityEndpoint(APP.id)).resolves.toEqual({ state: "not_running" });

    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing status");
    runtime.statuses.set(APP.id, {
      ...status,
      state: "running",
      endpoint: "http://127.0.0.1:4214",
    });
    const env = resolveInstanceEnv(f.dir, { projectId: "p", app: "web" });
    rmSync(path.join(env.XDG_STATE_HOME, "opencode-password"), { force: true });
    await expect(f.manager.activityEndpoint(APP.id)).resolves.toEqual({
      state: "unprobeable",
      reason: "password_missing",
    });
  });

  it("touches start on a destructive ensure and restart on a restart", async () => {
    const runtime = new FakeAgentRuntime();
    const activity = activitySpy();
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      activity,
    );

    await f.manager.ensure(APP);
    expect(activity.calls).toEqual([[APP.id, "start"]]);

    activity.calls.length = 0;
    await f.manager.restartIfRunning(APP);
    expect(activity.calls).toEqual([[APP.id, "restart"]]);
  });

  it("touches waiting and answer for monitor question and permission events", async () => {
    const runtime = new FakeAgentRuntime();
    const monitors = fakeMonitorFactory();
    const activity = activitySpy();
    const f = fixture(
      runtime,
      fakeSettings({ context: {} }),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      { monitorFactory: monitors.factory },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      activity,
    );
    await f.manager.ensure(APP);
    activity.calls.length = 0;
    const monitor = monitors.monitors[0];
    if (monitor === undefined) throw new Error("missing monitor");

    monitor.options.onEvent?.({
      type: "question.asked",
      request: { id: "q", sessionID: "ses_1", questions: [] },
    } as HanseEvent);
    monitor.options.onEvent?.({
      type: "question.replied",
      sessionID: "ses_1",
      requestID: "q",
      source: "v1",
    } as HanseEvent);
    monitor.options.onEvent?.({
      type: "permission.asked",
      request: {
        id: "p",
        sessionID: "ses_1",
        permission: "bash",
        patterns: [],
        always: [],
      },
    } as HanseEvent);
    monitor.options.onEvent?.({
      type: "permission.replied",
      sessionID: "ses_1",
      requestID: "p",
      reply: "once",
      source: "v1",
    } as HanseEvent);

    expect(activity.calls).toEqual([
      [APP.id, "waiting"],
      [APP.id, "answer"],
      [APP.id, "waiting"],
      [APP.id, "answer"],
    ]);
  });

  it("touches status for sampled busy and retry session statuses", async () => {
    const server = createServer((request, response) => {
      if (request.method === "GET" && request.url === "/session/status") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ses_live: { type: "retry" } }));
        return;
      }
      response.writeHead(404);
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${address.port}`;
    const runtime = new FakeAgentRuntime(() => endpoint);
    const activity = activitySpy();
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      activity,
    );
    await f.manager.ensure(APP);
    activity.calls.length = 0;

    await f.manager.reconcileStatuses();

    expect(activity.calls).toContainEqual([APP.id, "status"]);
  });
});

describe("InstanceManager process lifecycle", () => {
  class BlockedRuntime extends FakeAgentRuntime {
    readonly entered = deferred<void>();
    readonly gate = deferred<void>();

    override async ensure(
      spec: Parameters<FakeAgentRuntime["ensure"]>[0],
    ): ReturnType<FakeAgentRuntime["ensure"]> {
      this.entered.resolve();
      await this.gate.promise;
      return super.ensure(spec);
    }
  }

  function insertStartingRow(
    db: SqliteDatabase,
    attemptId: string,
    phase: string,
    updatedAt: string,
  ): void {
    db.prepare(
      `INSERT INTO instances
         (id, app_id, endpoint, state, runtime_state, updated_at,
          process_attempt_id, process_phase, process_started_at, process_updated_at)
       VALUES (?, ?, ?, 'starting', 'starting', ?, ?, ?, ?, ?)`,
    ).run(APP.id, APP.id, "http://127.0.0.1:77", updatedAt, attemptId, phase, updatedAt, updatedAt);
  }

  it("writes starting before a blocked runtime.ensure resolves", async () => {
    const runtime = new BlockedRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);

    const pending = f.manager.ensure(APP);
    await runtime.entered.promise;

    const blocked = readProcess(f.db, APP.id);
    expect(blocked.state).toBe("starting");
    expect(blocked.attemptId).not.toBeNull();
    expect(["requested", "preparing", "creating"]).toContain(blocked.phase);

    runtime.gate.resolve();
    await pending;
    expect(readProcess(f.db, APP.id)).toMatchObject({ state: "running", phase: "ready" });
  });

  it("persists a readiness failure across reconcile ticks", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        throw new AgentStartingError(APP.id);
      },
    );

    await expect(f.manager.ensure(APP)).rejects.toBeInstanceOf(AgentStartingError);
    const failed = readProcess(f.db, APP.id);
    expect(failed).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "readiness_timeout" },
    });
    const eventsAfterFailure = processEventCount(f.db);

    await f.manager.reconcileStatuses();
    await f.manager.reconcileStatuses();

    expect(readProcess(f.db, APP.id)).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "readiness_timeout" },
    });
    expect(processEventCount(f.db)).toBe(eventsAfterFailure);
    expect(runtime.ensured).toHaveLength(1);
  });

  it("interrupts a stale ownerless start after a failed probe and promotes a ready runtime", async () => {
    const old = new Date(Date.now() - 120_000).toISOString();
    const failing = fixture(
      new FakeAgentRuntime(() => "http://127.0.0.1:77"),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        throw new AgentStartingError(APP.id);
      },
    );
    insertStartingRow(failing.db, "att-stale", "waiting_ready", old);
    failing.runtime.statuses.set(APP.id, {
      appId: APP.id,
      endpoint: "http://127.0.0.1:77",
      state: "running",
      specHash: null,
      version: null,
    });

    await failing.manager.reconcileStatuses();

    expect(readProcess(failing.db, APP.id)).toMatchObject({
      state: "error",
      phase: "interrupted",
      error: { code: "interrupted" },
    });

    const healthy = fixture(
      new FakeAgentRuntime(() => "http://127.0.0.1:77"),
      fakeSettings(),
      fakeProfiles().source,
    );
    insertStartingRow(healthy.db, "att-live", "waiting_ready", old);
    healthy.runtime.statuses.set(APP.id, {
      appId: APP.id,
      endpoint: "http://127.0.0.1:77",
      state: "running",
      specHash: null,
      version: null,
    });

    await healthy.manager.reconcileStatuses();

    expect(readProcess(healthy.db, APP.id)).toMatchObject({ state: "running", phase: "ready" });
  });

  it("reconnects a stopped row to running", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    f.manager.detach();
    f.db
      .prepare(
        "UPDATE instances SET state = 'stopped', runtime_state = 'stopped', process_phase = 'stopped' WHERE app_id = ?",
      )
      .run(APP.id);
    const before = maxProcessEventId(f.db);

    await f.manager.ensure(APP);

    const events = processEventsAfter(f.db, before);
    expect(events.some((event) => event.state === "starting" && event.reason === "reconnect")).toBe(
      true,
    );
    expect(events.some((event) => event.state === "running" && event.reason === "reconnect")).toBe(
      true,
    );
    expect(readProcess(f.db, APP.id)).toMatchObject({ state: "running", phase: "ready" });
  });

  it("records a reconnect token failure", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const tokenFile = path.join(f.dir, "p", "web", "mcp-token");
    rmSync(tokenFile);
    mkdirSync(tokenFile);
    f.manager.detach();
    f.db
      .prepare(
        "UPDATE instances SET state = 'stopped', runtime_state = 'stopped', process_phase = 'stopped' WHERE app_id = ?",
      )
      .run(APP.id);

    await expect(f.manager.ensure(APP)).rejects.toBeInstanceOf(AgentTokenReconcileError);
    expect(readProcess(f.db, APP.id)).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "token_reconcile_failed" },
    });
  });

  it("records a reconnect readiness failure", async () => {
    let waits = 0;
    const f = fixture(
      new FakeAgentRuntime(),
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        waits += 1;
        if (waits > 1) throw new AgentStartingError(APP.id);
      },
    );
    await f.manager.ensure(APP);
    f.manager.detach();
    f.db
      .prepare(
        "UPDATE instances SET state = 'stopped', runtime_state = 'stopped', process_phase = 'stopped' WHERE app_id = ?",
      )
      .run(APP.id);

    await expect(f.manager.ensure(APP)).rejects.toBeInstanceOf(AgentStartingError);
    expect(readProcess(f.db, APP.id)).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "readiness_timeout" },
    });
  });

  it("restarts with one attempt and no terminal stopped event", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const before = maxProcessEventId(f.db);

    await expect(f.manager.restartIfRunning(APP)).resolves.toBe(true);

    const events = processEventsAfter(f.db, before);
    expect(new Set(events.map((event) => event.attemptId)).size).toBe(1);
    expect(events.filter((event) => event.phase === "requested")).toHaveLength(1);
    expect(events.some((event) => event.state === "stopped")).toBe(false);
    expect(events.some((event) => event.phase === "ready")).toBe(true);
  });

  it("treats restart of a stopped app as a no-op with no attempt or event", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    await f.manager.stopApp(APP.id);
    const before = processEventCount(f.db);

    await expect(f.manager.restartIfRunning(APP)).resolves.toBe(false);

    expect(processEventCount(f.db)).toBe(before);
    expect(readProcess(f.db, APP.id)).toMatchObject({ state: "stopped" });
  });

  it("returns the same in-flight launch promise for a concurrent start", async () => {
    const runtime = new BlockedRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);

    const first = f.manager.ensure(APP);
    const second = f.manager.ensure(APP);
    expect(second).toBe(first);

    runtime.gate.resolve();
    await Promise.all([first, second]);

    expect(runtime.ensured).toHaveLength(1);
    const events = readProcessEvents(f.db, APP.id, { limit: 100 }).events;
    expect(events.filter((event) => event.phase === "requested")).toHaveLength(1);
  });

  it("chains a restart during a start", async () => {
    const runtime = new BlockedRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);

    const starting = f.manager.ensure(APP);
    await runtime.entered.promise;
    const restarting = f.manager.restartIfRunning(APP);
    runtime.gate.resolve();

    await expect(starting).resolves.toContain("127.0.0.1");
    await expect(restarting).resolves.toBe(true);

    expect(runtime.ensured).toHaveLength(2);
    expect(runtime.deleted).toEqual([APP.id]);
    const attempts = new Set(
      readProcessEvents(f.db, APP.id, { limit: 100 }).events.map((event) => event.attemptId),
    );
    expect(attempts.size).toBe(2);
  });

  it("appends history for an out-of-band restart while coarse state stays running", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const before = maxProcessEventId(f.db);
    const status = runtime.statuses.get(APP.id);
    if (status === undefined) throw new Error("missing runtime status");
    runtime.statuses.set(APP.id, { ...status, startedAt: RECOVERY_NEXT, restartCount: 1 });

    await f.manager.reconcileStatuses();

    expect(instanceState(f.db)).toBe("running");
    const events = processEventsAfter(f.db, before);
    const restart = events.find((event) => event.reason === "external_restart");
    expect(restart).toMatchObject({ state: "running", phase: "ready" });
    expect(restart?.attemptId.startsWith("runtime:")).toBe(true);
  });

  it("records one attempt and one image error when settings preflight fails, and retries anew", async () => {
    const builtRef = "hanse-app-p:web:build-1";
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);
    await f.manager.ensure(f.app);
    const beforeFailure = maxProcessEventId(f.db);
    images.view = imageStateView({
      state: "not_ready",
      usableImageRef: null,
      targetImageId: null,
    });

    await expect(f.manager.preflightRestart(f.app)).rejects.toBeInstanceOf(ImageNotReadyError);

    const failed = processEventsAfter(f.db, beforeFailure);
    expect(new Set(failed.map((event) => event.attemptId)).size).toBe(1);
    expect(failed.filter((event) => event.phase === "requested")).toHaveLength(1);
    expect(failed.filter((event) => event.errorCode === "image_unavailable")).toHaveLength(1);

    const beforeRetry = maxProcessEventId(f.db);
    images.view = imageStateView({ usableImageRef: builtRef });
    await expect(f.manager.preflightRestart(f.app)).resolves.toBe(true);
    const claim = f.manager.beginRestart(f.app);
    await expect(claim.completion).resolves.toBe(true);

    const retried = processEventsAfter(f.db, beforeRetry);
    expect(new Set(retried.map((event) => event.attemptId)).size).toBe(1);
    expect(retried.filter((event) => event.phase === "requested")).toHaveLength(1);
    expect(retried.some((event) => event.phase === "ready")).toBe(true);
  });

  it("records one error event when a stop fails", async () => {
    class FailingDeleteRuntime extends FakeAgentRuntime {
      failDelete = false;

      override async delete(appId: string) {
        if (this.failDelete) throw new Error("runtime unavailable");
        return super.delete(appId);
      }
    }
    const runtime = new FailingDeleteRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const before = maxProcessEventId(f.db);
    runtime.failDelete = true;

    await expect(f.manager.stopApp(APP.id)).rejects.toThrow("runtime unavailable");

    const events = processEventsAfter(f.db, before);
    expect(events.filter((event) => event.state === "error")).toHaveLength(1);
    expect(events.find((event) => event.state === "error")?.errorCode).toBe("runtime_unavailable");
  });

  it("prunes history to 1,000 rows and by the 30-day window even for stopped apps", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const insert = f.db.prepare(
      `INSERT INTO agent_run_events
         (app_id, attempt_id, seq, state, phase, source, created_at)
       VALUES (?, ?, ?, 'stopped', 'stopped', 'system', ?)`,
    );
    const now = new Date().toISOString();
    f.db.transaction(() => {
      for (let seq = 1; seq <= 1_001; seq += 1) {
        insert.run(APP.id, "retention-attempt", seq, now);
      }
    })();

    await f.manager.stopApp(APP.id);

    expect(processEventCount(f.db)).toBe(1_000);

    const otherId = "p:other";
    f.db
      .prepare(
        "INSERT INTO apps (id, project_id, app_key, path, contract, created_at) VALUES (?, 'p', 'other', 'apps/other', 'AGENTS.md', ?)",
      )
      .run(otherId, now);
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1_000).toISOString();
    const insertOther = f.db.prepare(
      `INSERT INTO agent_run_events
         (app_id, attempt_id, seq, state, phase, source, created_at)
       VALUES (?, ?, ?, ?, ?, 'system', ?)`,
    );
    insertOther.run(APP.id, "old-attempt", 1, "stopped", "stopped", old);
    insertOther.run(otherId, "fresh-attempt", 1, "running", "ready", now);

    await f.manager.reconcileStatuses();

    const oldRows = f.db
      .prepare("SELECT COUNT(*) AS count FROM agent_run_events WHERE created_at = ?")
      .get(old) as { count: number };
    const otherRows = f.db
      .prepare("SELECT COUNT(*) AS count FROM agent_run_events WHERE app_id = ?")
      .get(otherId) as { count: number };
    expect(oldRows.count).toBe(0);
    expect(otherRows.count).toBe(1);
  });

  it("never stores a raw internal error message", async () => {
    class ThrowingRuntime extends FakeAgentRuntime {
      override async ensure(): ReturnType<FakeAgentRuntime["ensure"]> {
        throw new Error("Authorization: Bearer super-secret-token");
      }
    }
    const f = fixture(new ThrowingRuntime(), fakeSettings(), fakeProfiles().source);

    await expect(f.manager.ensure(APP)).rejects.toThrow();

    const events = readProcessEvents(f.db, APP.id, { limit: 100 }).events;
    const errorEvent = events.find((event) => event.state === "error");
    expect(errorEvent?.errorCode).toBe("runtime_unavailable");
    expect(errorEvent?.message).toBe("The agent runtime is unavailable.");
    expect(JSON.stringify(events)).not.toContain("super-secret-token");
  });

  it("emits each committed transition on the module-level process bus", async () => {
    const f = fixture(new FakeAgentRuntime(), fakeSettings(), fakeProfiles().source);
    const seen: ProcessEvent[] = [];
    processEvents.reset();
    const unsubscribe = processEvents.subscribe(APP.id, (event) => seen.push(event));
    try {
      await f.manager.ensure(APP);
    } finally {
      unsubscribe();
    }

    expect(seen.map((event) => event.phase)).toEqual([
      "requested",
      "preparing",
      "creating",
      "waiting_ready",
      "ready",
    ]);
  });
});

describe("InstanceManager OOM process events", () => {
  const BASE = "2026-11-07T12:00:00.000Z";
  const BASE_MS = Date.parse(BASE);

  function at(offsetMs: number): string {
    return new Date(BASE_MS + offsetMs).toISOString();
  }

  function insertStartingRow(
    db: SqliteDatabase,
    attemptId: string,
    startedAt: string,
    updatedAt = startedAt,
  ): void {
    db.prepare(
      `INSERT INTO instances
         (id, app_id, endpoint, state, runtime_state, updated_at,
          process_attempt_id, process_phase, process_started_at, process_updated_at,
          runtime_started_at, runtime_restart_count)
       VALUES (?, ?, 'http://127.0.0.1:77', 'starting', 'starting', ?, ?, 'waiting_ready', ?, ?, ?, 0)`,
    ).run(APP.id, APP.id, updatedAt, attemptId, startedAt, updatedAt, startedAt);
  }

  function oomRows(db: SqliteDatabase): ProcessEvent[] {
    return readProcessEvents(db, APP.id, { limit: 100 }).events.filter(
      (event) => event.reason === "oom_killed",
    );
  }

  function liveStatus(
    oomEvents: Array<{ appId: string; at: string }>,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      appId: APP.id,
      endpoint: "http://127.0.0.1:1",
      state: "running" as const,
      specHash: null,
      version: null,
      oomKilled: false,
      oomEvents,
      ...overrides,
    };
  }

  it("records one history-only row after an auto-restart without emitting or advancing since first", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const at = new Date(Date.now() + 1_000).toISOString();
    runtime.statuses.set(APP.id, liveStatus([{ appId: APP.id, at }]));
    const before = maxProcessEventId(f.db);
    const seen: ProcessEvent[] = [];
    processEvents.reset();
    const unsubscribe = processEvents.subscribe(APP.id, (event) => seen.push(event));
    try {
      await f.manager.reconcileStatuses();
    } finally {
      unsubscribe();
    }

    const added = processEventsAfter(f.db, before);
    expect(added).toEqual([
      expect.objectContaining({
        attemptId: expect.any(String),
        state: "running",
        phase: "ready",
        source: "runtime",
        reason: "oom_killed",
        errorCode: "oom_killed",
        message:
          "A process in the container exceeded the memory limit; the container is still running.",
        createdAt: at,
      }),
    ]);
    expect(readProcess(f.db, APP.id)).toMatchObject({ state: "running", error: null });
    expect(seen).toEqual([]);
    expect(
      runtime.statusRequests.some((call) => call.appId === APP.id && call.since === undefined),
    ).toBe(true);

    const count = processEventCount(f.db);
    await f.manager.reconcileStatuses();
    expect(processEventCount(f.db)).toBe(count);
    expect(runtime.statusRequests.some((call) => call.appId === APP.id && call.since === at)).toBe(
      true,
    );
  });

  it("records a history-only row while the auto-restarted container is still starting", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        throw new AgentStartingError(APP.id);
      },
    );
    const startedAt = at(-5_000);
    insertStartingRow(f.db, "att-start", startedAt, new Date().toISOString());
    const eventAt = at(0);
    runtime.statuses.set(
      APP.id,
      liveStatus([{ appId: APP.id, at: eventAt }], { state: "starting" }),
    );

    await f.manager.reconcileStatuses();

    expect(oomRows(f.db)).toEqual([
      expect.objectContaining({
        attemptId: "att-start",
        state: "starting",
        phase: "waiting_ready",
        errorCode: "oom_killed",
        createdAt: eventAt,
      }),
    ]);
    expect(readProcess(f.db, APP.id)).toMatchObject({ state: "starting", error: null });
  });

  it("uses a bounded synthetic attempt for an event that predates the current attempt", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const startedAt = readProcess(f.db, APP.id).startedAt;
    if (startedAt === null) throw new Error("fixture has no startedAt");
    const eventAt = new Date(Date.parse(startedAt) - 10_000).toISOString();
    runtime.statuses.set(APP.id, liveStatus([{ appId: APP.id, at: eventAt }]));

    await f.manager.reconcileStatuses();

    const rows = oomRows(f.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attemptId: `oom:${eventAt}`, seq: 1, createdAt: eventAt });
    expect(rows[0]?.attemptId.length).toBeLessThanOrEqual(128);
  });

  it("writes one terminal oom_killed error when the container does not restart", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const eventAt = new Date(Date.now() + 1_000).toISOString();
    runtime.statuses.set(
      APP.id,
      liveStatus([{ appId: APP.id, at: eventAt }], {
        state: "error",
        oomKilled: true,
        error: "container exited",
      }),
    );

    await f.manager.reconcileStatuses();

    const rows = oomRows(f.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "error",
      phase: "failed",
      errorCode: "oom_killed",
      message: "The agent was killed after exceeding its memory limit.",
    });
    expect(readProcess(f.db, APP.id)).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "oom_killed" },
    });

    await f.manager.reconcileStatuses();
    expect(oomRows(f.db)).toHaveLength(1);
    expect(
      runtime.statusRequests.some((call) => call.appId === APP.id && call.since === eventAt),
    ).toBe(true);
  });

  it.each([
    ["oomKilled", true],
    ["a matching event", false],
  ])("labels a startup OOM as oom_killed, not interrupted (%s)", async (_label, flag) => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const startedAt = at(-10_000);
    insertStartingRow(f.db, "att-startup", startedAt);
    const eventAt = at(-5_000);
    runtime.statuses.set(
      APP.id,
      liveStatus([{ appId: APP.id, at: eventAt }], {
        state: "error",
        oomKilled: flag,
      }),
    );

    await f.manager.reconcileStatuses();

    const rows = oomRows(f.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "error",
      phase: "failed",
      errorCode: "oom_killed",
      message: "The agent was killed after exceeding its memory limit.",
    });
    expect(rows[0]?.reason).not.toBe("stale_start");
  });

  it("does not duplicate a crash row when the same event is seen again after a restart", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const eventAt = new Date(Date.now() + 1_000).toISOString();
    runtime.statuses.set(
      APP.id,
      liveStatus([{ appId: APP.id, at: eventAt }], {
        state: "error",
        oomKilled: true,
      }),
    );
    await f.manager.reconcileStatuses();
    expect(oomRows(f.db)).toHaveLength(1);

    runtime.statuses.set(APP.id, liveStatus([{ appId: APP.id, at: eventAt }]));
    await f.manager.reconcileStatuses();

    expect(oomRows(f.db)).toHaveLength(1);
  });

  it("rate-limits bursts, advances the watermark for handled events, and records a later kill", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const first = new Date(Date.now() + 1_000).toISOString();
    const firstMs = Date.parse(first);
    const second = new Date(firstMs + 30_000).toISOString();
    const third = new Date(firstMs + 60_000).toISOString();
    runtime.statuses.set(
      APP.id,
      liveStatus([
        { appId: APP.id, at: second },
        { appId: APP.id, at: first },
      ]),
    );

    await f.manager.reconcileStatuses();

    let rows = oomRows(f.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.createdAt).toBe(first);

    runtime.statuses.set(
      APP.id,
      liveStatus([
        { appId: APP.id, at: first },
        { appId: APP.id, at: second },
        { appId: APP.id, at: third },
      ]),
    );
    await f.manager.reconcileStatuses();

    rows = oomRows(f.db);
    expect(rows.map((row) => row.createdAt).sort()).toEqual([first, third]);
    expect(
      runtime.statusRequests.some((call) => call.appId === APP.id && call.since === second),
    ).toBe(true);

    await f.manager.reconcileStatuses();
    expect(oomRows(f.db)).toHaveLength(2);
    expect(
      runtime.statusRequests.some((call) => call.appId === APP.id && call.since === third),
    ).toBe(true);
  });

  it("stops at a failed insert, keeps the watermark, and retries the event next tick", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const eventAt = new Date(Date.now() + 1_000).toISOString();
    runtime.statuses.set(APP.id, liveStatus([{ appId: APP.id, at: eventAt }]));
    f.db.exec(
      `CREATE TRIGGER fail_oom BEFORE INSERT ON agent_run_events
       WHEN NEW.reason = 'oom_killed' AND NEW.created_at = '${eventAt}'
       BEGIN SELECT RAISE(ABORT, 'simulated insert failure'); END;`,
    );

    await f.manager.reconcileStatuses();
    expect(oomRows(f.db)).toHaveLength(0);
    expect(
      runtime.statusRequests.some((call) => call.appId === APP.id && call.since === undefined),
    ).toBe(true);

    f.db.exec("DROP TRIGGER fail_oom;");
    await f.manager.reconcileStatuses();

    expect(oomRows(f.db)).toEqual([expect.objectContaining({ createdAt: eventAt })]);
  });
});

describe("launch snapshot and pinned image identity", () => {
  function launchFixture(
    options: { settings?: FakeSettings; skills?: FakeSkills; runtime?: FakeAgentRuntime } = {},
  ) {
    const settings = options.settings ?? fakeSettings();
    const skills = options.skills ?? fakeSkills("skills-one");
    const profiles = fakeProfiles();
    const runtime = options.runtime ?? new FakeAgentRuntime();
    const f = fixture(
      runtime,
      settings,
      profiles.source,
      undefined,
      async () => [],
      undefined,
      undefined,
      skills.source,
    );
    return { ...f, settings, skills, profiles };
  }

  it("hashes instruction, settings, and skill content but not paths or the target image", () => {
    const contractDir = mkdtempSync(path.join(tmpdir(), "hanse-launch-"));
    dirs.push(contractDir);
    const first = path.join(contractDir, "a.md");
    const second = path.join(contractDir, "b.md");
    const body = "same contract body\n";
    writeFileSync(first, body, "utf8");
    writeFileSync(second, body, "utf8");
    const { manager, settings, skills } = launchFixture();
    const fingerprint = (app: ManagedApp): string =>
      manager.launchFingerprint(manager.launchSnapshot(app));
    const appA = { ...APP, instructions: [first] };
    const appB = { ...APP, instructions: [second] };
    const baseline = fingerprint(appA);

    expect(fingerprint(appB)).toBe(baseline);

    writeFileSync(first, "changed contract body\n", "utf8");
    expect(fingerprint(appA)).not.toBe(baseline);
    writeFileSync(first, body, "utf8");
    expect(fingerprint(appA)).toBe(baseline);

    settings.setModel("deepseek/deepseek-pro");
    expect(fingerprint(appA)).not.toBe(baseline);
    settings.setModel("deepseek/deepseek-flash");
    expect(fingerprint(appA)).toBe(baseline);

    skills.setHash("skills-two");
    expect(fingerprint(appA)).not.toBe(baseline);
    skills.setHash("skills-one");
    expect(fingerprint(appA)).toBe(baseline);

    const imageChanged = {
      ...appA,
      imageStatus: "ready" as const,
      imageRef: "hanse-app-p:web:build-9",
      imageId: "sha256:other",
    };
    expect(fingerprint(imageChanged)).toBe(baseline);
  });

  it("does not write the applied launch hash when reconnecting", async () => {
    const runtime = new FakeAgentRuntime();
    const settings = fakeSettings();
    const profiles = fakeProfiles();
    const { manager, db, dir } = fixture(runtime, settings, profiles.source);
    await manager.ensure(APP);
    expect(readAppliedLaunchHash(db, APP.id)).toEqual(expect.any(String));
    db.prepare("UPDATE instances SET applied_launch_hash = 'sentinel' WHERE app_id = ?").run(
      APP.id,
    );

    const reattached = new InstanceManager(db, dir, {
      runtime,
      verify: async () => [],
      settings,
      omoProfiles: profiles.source,
      workspaceRoot: "/srv",
    });
    await reattached.ensure(APP);

    expect(readAppliedLaunchHash(db, APP.id)).toBe("sentinel");
  });

  it("treats a legacy NULL applied launch hash as not eligible for auto-update", async () => {
    const { manager, db, runtime } = launchFixture();
    await manager.ensure(APP);
    db.prepare("UPDATE instances SET applied_launch_hash = NULL WHERE app_id = ?").run(APP.id);
    const expected = manager.launchFingerprint(manager.launchSnapshot(APP));
    const applied = readAppliedLaunchHash(db, APP.id);
    runtime.deleted.length = 0;

    const restarted = await manager.restartIfRunning(APP, {
      guard: () => applied !== null && applied === expected,
      expectedLaunchFingerprint: expected,
    });

    expect(applied).toBeNull();
    expect(restarted).toBe(false);
    expect(runtime.deleted).toEqual([]);
    expect(instanceState(db)).toBe("running");
  });

  it("evaluates the caller guard before any side effect", async () => {
    class GuardedRuntime extends FakeAgentRuntime {
      statusCalls = 0;
      override async status(appId: string) {
        this.statusCalls += 1;
        return super.status(appId);
      }
    }
    const runtime = new GuardedRuntime();
    const { manager, db } = launchFixture({ runtime });
    await manager.ensure(APP);
    const before = maxProcessEventId(db);
    runtime.statusCalls = 0;
    runtime.deleted.length = 0;

    const result = await manager.restartIfRunning(APP, {
      guard: () => false,
      expectedImageId: `sha256:${"b".repeat(64)}`,
    });

    expect(result).toBe(false);
    expect(runtime.statusCalls).toBe(0);
    expect(runtime.deleted).toEqual([]);
    expect(maxProcessEventId(db)).toBe(before);
    expect(instanceState(db)).toBe("running");
  });

  it("fails with launch_changed when configuration changes after the guard", async () => {
    const { manager, db, runtime, settings } = launchFixture();
    await manager.ensure(APP);
    const expected = manager.launchFingerprint(manager.launchSnapshot(APP));

    await expect(
      manager.restartIfRunning(APP, {
        expectedLaunchFingerprint: expected,
        guard: async () => {
          settings.setModel("deepseek/deepseek-pro");
          return true;
        },
      }),
    ).rejects.toMatchObject({ code: "launch_changed" });

    expect(runtime.deleted).toContain(APP.id);
    expect(instanceState(db)).toBe("error");
    expect(readProcess(db, APP.id).error?.code).toBe("launch_changed");
  });

  it("passes the pinned image ID to the runner and records the guarded fingerprint", async () => {
    class RecordingRuntime extends FakeAgentRuntime {
      readonly ensureOptions: Array<EnsureAppOptions | undefined> = [];
      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
        options?: EnsureAppOptions,
      ) {
        this.ensureOptions.push(options);
        return super.ensure(spec);
      }
    }
    const runtime = new RecordingRuntime();
    const { manager, db } = launchFixture({ runtime });
    await manager.ensure(APP);
    runtime.ensureOptions.length = 0;
    const expected = manager.launchFingerprint(manager.launchSnapshot(APP));
    const imageId = `sha256:${"c".repeat(64)}`;

    await expect(
      manager.restartIfRunning(APP, {
        expectedLaunchFingerprint: expected,
        expectedImageId: imageId,
        guard: () => true,
      }),
    ).resolves.toBe(true);

    expect(runtime.ensureOptions).toEqual([{ expectedImageId: imageId }]);
    expect(readAppliedLaunchHash(db, APP.id)).toBe(expected);
  });

  it("records image_changed and leaves the app in error when the runner rejects the image", async () => {
    class ImageChangedRuntime extends FakeAgentRuntime {
      failEnsure = false;
      override async ensure(spec: Parameters<FakeAgentRuntime["ensure"]>[0]) {
        if (this.failEnsure) {
          throw new RuntimeClientError(
            409,
            "runtime POST /ensure -> 409: target image changed",
            "image_changed",
          );
        }
        return super.ensure(spec);
      }
    }
    const runtime = new ImageChangedRuntime();
    const { manager, db } = launchFixture({ runtime });
    await manager.ensure(APP);
    runtime.failEnsure = true;
    const expected = manager.launchFingerprint(manager.launchSnapshot(APP));

    await expect(
      manager.restartIfRunning(APP, {
        expectedLaunchFingerprint: expected,
        expectedImageId: `sha256:${"d".repeat(64)}`,
        guard: () => true,
      }),
    ).rejects.toMatchObject({ code: "image_changed" });

    expect(runtime.deleted).toContain(APP.id);
    expect(instanceState(db)).toBe("error");
    expect(readProcess(db, APP.id).error?.code).toBe("image_changed");
  });
});

describe("terminal maintenance gate", () => {
  function terminalFixture(runtime: FakeAgentRuntime = new FakeAgentRuntime()) {
    const terminalSessions = new TerminalSessionRegistry();
    const f = fixture(
      runtime,
      fakeSettings(),
      fakeProfiles().source,
      undefined,
      async () => [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      terminalSessions,
    );
    return { ...f, terminalSessions };
  }

  it("skips a stop when a terminal attached before the maintenance gate", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    const release = f.terminalSessions.register(APP.id);

    const stopped = await f.manager.stopApp(APP.id, {
      guard: () => !f.terminalSessions.isActive(APP.id),
    });

    expect(stopped).toBe(false);
    expect(f.runtime.deleted).toEqual([]);
    expect(instanceState(f.db)).toBe("running");
    expect(f.terminalSessions.isActive(APP.id)).toBe(true);
    release?.();
  });

  it("refuses a terminal during the stop gate and releases it afterwards", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    let refused: (() => void) | undefined = () => undefined;

    const stopped = await f.manager.stopApp(APP.id, {
      guard: () => {
        refused = f.terminalSessions.register(APP.id);
        return true;
      },
    });

    expect(stopped).toBe(true);
    expect(refused).toBeUndefined();
    expect(f.runtime.deleted).toEqual([APP.id]);
    const afterStop = f.terminalSessions.register(APP.id);
    expect(afterStop).toBeTypeOf("function");
    afterStop?.();
  });

  it("releases the stop gate when the guard returns false", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    let refused: (() => void) | undefined = () => undefined;

    const stopped = await f.manager.stopApp(APP.id, {
      guard: () => {
        refused = f.terminalSessions.register(APP.id);
        return false;
      },
    });

    expect(stopped).toBe(false);
    expect(refused).toBeUndefined();
    expect(instanceState(f.db)).toBe("running");
    const afterRestart = f.terminalSessions.register(APP.id);
    expect(afterRestart).toBeTypeOf("function");
    afterRestart?.();
  });

  it("releases the stop gate when the destructive branch fails", async () => {
    class FailingDeleteRuntime extends FakeAgentRuntime {
      override async delete(): Promise<never> {
        throw new Error("runtime unavailable");
      }
    }
    const f = terminalFixture(new FailingDeleteRuntime());
    await f.manager.ensure(APP);

    await expect(f.manager.stopApp(APP.id)).rejects.toThrow("runtime unavailable");

    const release = f.terminalSessions.register(APP.id);
    expect(release).toBeTypeOf("function");
    release?.();
  });

  it("skips a restart when a terminal attached before the maintenance gate", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    const release = f.terminalSessions.register(APP.id);

    const restarted = await f.manager.restartIfRunning(APP, {
      guard: () => !f.terminalSessions.isActive(APP.id),
    });

    expect(restarted).toBe(false);
    expect(f.runtime.deleted).toEqual([]);
    expect(instanceState(f.db)).toBe("running");
    expect(f.terminalSessions.isActive(APP.id)).toBe(true);
    release?.();
  });

  it("refuses a terminal during the restart gate and releases it afterwards", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    let refused: (() => void) | undefined = () => undefined;

    const restarted = await f.manager.restartIfRunning(APP, {
      guard: () => {
        refused = f.terminalSessions.register(APP.id);
        return true;
      },
    });

    expect(restarted).toBe(true);
    expect(refused).toBeUndefined();
    expect(f.runtime.deleted).toEqual([APP.id]);
    const after = f.terminalSessions.register(APP.id);
    expect(after).toBeTypeOf("function");
    after?.();
  });

  it("releases the restart gate when the destructive branch fails", async () => {
    class FailingEnsureRuntime extends FakeAgentRuntime {
      fail = false;
      override async ensure(...args: Parameters<FakeAgentRuntime["ensure"]>) {
        if (this.fail) {
          throw new Error("ensure failed");
        }
        return super.ensure(...args);
      }
    }
    const runtime = new FailingEnsureRuntime();
    const f = terminalFixture(runtime);
    await f.manager.ensure(APP);
    runtime.fail = true;

    await expect(f.manager.restartIfRunning(APP)).rejects.toThrow("ensure failed");

    const release = f.terminalSessions.register(APP.id);
    expect(release).toBeTypeOf("function");
    release?.();
  });

  it("does not set the gate on the restart claim-failure path", async () => {
    const f = terminalFixture();
    await f.manager.ensure(APP);
    f.db
      .prepare(
        "INSERT INTO restart_claims (app_id, claim_id, reason, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(APP.id, "existing-claim", "restart", new Date().toISOString());

    await expect(f.manager.restartIfRunning(APP)).rejects.toBeInstanceOf(RestartInProgressError);

    const release = f.terminalSessions.register(APP.id);
    expect(release).toBeTypeOf("function");
    release?.();
  });
});

describe("maintenance stop and restart source/reason plumbing", () => {
  it("records system/auto_stop through the stop and its process history", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    const before = maxProcessEventId(f.db);

    await expect(
      f.manager.stopApp(APP.id, { source: "system", reason: "auto_stop", guard: () => true }),
    ).resolves.toBe(true);

    expect(runtime.deleted).toEqual([APP.id]);
    const events = processEventsAfter(f.db, before);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.source === "system" && event.reason === "auto_stop")).toBe(
      true,
    );
    const stopped = f.db
      .prepare("SELECT last_stop_reason AS reason FROM instances WHERE app_id = ?")
      .get(APP.id) as { reason: string };
    expect(stopped.reason).toBe("auto_stop");
    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      kind: "agent_stopped",
      reason: "auto_stop",
    });
    expect(new SessionResumeStore(f.db).get(APP.id, "ses_1")?.resumeState).toBe("skipped_stopped");
  });

  it("records the attempt source/reason on a failed auto-stop delete", async () => {
    class FailingDeleteRuntime extends EpochRuntime {
      override async delete(): Promise<never> {
        throw new Error("runtime unavailable");
      }
    }
    const runtime = new FailingDeleteRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    const before = maxProcessEventId(f.db);

    await expect(
      f.manager.stopApp(APP.id, { source: "system", reason: "auto_stop", guard: () => true }),
    ).rejects.toThrow("runtime unavailable");

    const events = processEventsAfter(f.db, before);
    const failed = events.find((event) => event.state === "error");
    expect(failed).toMatchObject({
      source: "system",
      reason: "auto_stop",
      errorCode: "runtime_unavailable",
    });
  });

  it("records stopped when an auto_stop delete fails after the container already stopped", async () => {
    class StopsThenFailsRuntime extends EpochRuntime {
      removeStatus = false;

      override async delete(appId: string): Promise<never> {
        const previous = this.statuses.get(appId);
        if (this.removeStatus) {
          this.statuses.delete(appId);
          this.endpoints.delete(appId);
        } else if (previous !== undefined) {
          this.statuses.set(appId, { ...previous, endpoint: null, state: "stopped" });
        }
        throw new Error("runtime DELETE timed out");
      }
    }

    for (const removeStatus of [false, true]) {
      const runtime = new StopsThenFailsRuntime();
      runtime.startedAt = RECOVERY_START;
      runtime.removeStatus = removeStatus;
      const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
      await f.manager.ensure(APP);
      recoveryBusy(f.db);
      const before = maxProcessEventId(f.db);

      await expect(
        f.manager.stopApp(APP.id, { source: "system", reason: "auto_stop", guard: () => true }),
      ).resolves.toBe(true);

      const row = f.db
        .prepare(
          `SELECT state, runtime_state AS runtimeState, process_phase AS phase,
                  process_error_code AS errorCode, last_stop_reason AS reason
             FROM instances WHERE app_id = ?`,
        )
        .get(APP.id) as {
        state: string;
        runtimeState: string;
        phase: string;
        errorCode: string | null;
        reason: string | null;
      };
      expect(row).toEqual({
        state: "stopped",
        runtimeState: "stopped",
        phase: "stopped",
        errorCode: null,
        reason: "auto_stop",
      });
      const events = processEventsAfter(f.db, before);
      expect(events.some((event) => event.state === "error")).toBe(false);
      expect(events[0]).toMatchObject({
        state: "stopped",
        phase: "stopped",
        source: "system",
        reason: "auto_stop",
      });
    }
  });

  it("keeps a stop delete failure in error when the runtime cannot confirm the state", async () => {
    class UnconfirmedDeleteRuntime extends FakeAgentRuntime {
      fail = false;

      override async delete(): Promise<never> {
        throw new Error("runtime DELETE timed out");
      }

      override async status(
        appId: string,
        options?: { since?: string },
      ): ReturnType<FakeAgentRuntime["status"]> {
        if (this.fail) throw new Error("runner unavailable");
        return super.status(appId, options);
      }
    }

    const runtime = new UnconfirmedDeleteRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    runtime.fail = true;

    await expect(f.manager.stopApp(APP.id)).rejects.toThrow("runtime DELETE timed out");
    expect(readProcess(f.db, APP.id)).toMatchObject({
      state: "error",
      phase: "failed",
      error: { code: "runtime_unavailable" },
    });
  });

  it("records an auto_update stop intent and notice and resumes like a restart", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    runtime.startedAt = RECOVERY_NEXT;
    const before = maxProcessEventId(f.db);

    await expect(
      f.manager.restartIfRunning(APP, {
        source: "system",
        reason: "auto_update",
        guard: () => true,
      }),
    ).resolves.toBe(true);

    expect(runtime.deleted).toContain(APP.id);
    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      kind: "agent_stopped",
      reason: "auto_update",
    });
    expect(new SessionResumeStore(f.db).get(APP.id, "ses_1")?.resumeState).toBe("observing");
    const events = processEventsAfter(f.db, before);
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every((event) => event.source === "system" && event.reason === "auto_update"),
    ).toBe(true);
  });

  it("keeps the restart stop intent for a manual restart", async () => {
    const runtime = new EpochRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    recoveryBusy(f.db);
    runtime.startedAt = RECOVERY_NEXT;

    await expect(f.manager.restartIfRunning(APP)).resolves.toBe(true);

    expect(new SessionNoticeStore(f.db).list(APP.id, "ses_1").notices[0]).toMatchObject({
      kind: "agent_stopped",
      reason: "operator_restart",
    });
  });

  it("stops the container before marking the app deleting during a restart", async () => {
    const gate = deferred<void>();
    let deleteCalls = 0;
    let deletingDuringRestartDelete: number | undefined;
    const ref: { db?: SqliteDatabase } = {};
    class GatedDeleteRuntime extends EpochRuntime {
      override async delete(appId: string) {
        deleteCalls += 1;
        if (deleteCalls === 1) {
          const row = ref.db?.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as
            | { deleting: number }
            | undefined;
          deletingDuringRestartDelete = row?.deleting;
          await gate.promise;
        }
        return super.delete(appId);
      }
    }
    const runtime = new GatedDeleteRuntime();
    runtime.startedAt = RECOVERY_START;
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    ref.db = f.db;
    await f.manager.ensure(APP);

    const restarting = f.manager.restartIfRunning(APP);
    await waitFor(() => deleteCalls === 1);
    const deleting = f.manager.stopForDeletion(APP.id);
    gate.resolve(undefined);

    await expect(restarting).resolves.toBe(true);
    await expect(deleting).resolves.toBe(true);

    expect(deletingDuringRestartDelete).toBe(0);
    expect(runtime.deleted.filter((appId) => appId === APP.id).length).toBeGreaterThanOrEqual(2);
    const row = f.db.prepare("SELECT deleting FROM apps WHERE id = ?").get(APP.id) as {
      deleting: number;
    };
    expect(row.deleting).toBe(1);
  });

  it("returns false while an ensure launch is in flight", async () => {
    class GatedEnsureRuntime extends FakeAgentRuntime {
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();
      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.entered.resolve();
        await this.gate.promise;
        return super.ensure(spec);
      }
    }
    const runtime = new GatedEnsureRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const pending = f.manager.ensure(APP);
    await runtime.entered.promise;

    const stopping = f.manager.stopApp(APP.id, {
      guard: () => {
        throw new Error("guard must not run while a launch is in flight");
      },
    });
    runtime.gate.resolve(undefined);
    await pending;

    await expect(stopping).resolves.toBe(false);
    expect(runtime.deleted).toEqual([]);
  });

  it("returns false while a restart is claimed", async () => {
    class GatedEnsureRuntime extends FakeAgentRuntime {
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();
      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.entered.resolve();
        await this.gate.promise;
        return super.ensure(spec);
      }
    }
    const runtime = new GatedEnsureRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const pending = f.manager.ensure(APP);
    await runtime.entered.promise;
    const restarting = f.manager.restartIfRunning(APP);
    const stopping = f.manager.stopApp(APP.id, {
      guard: () => {
        throw new Error("guard must not run while a restart is claimed");
      },
    });

    runtime.gate.resolve(undefined);
    await pending;

    await expect(stopping).resolves.toBe(false);
    await expect(restarting).resolves.toBe(true);
    expect(f.manager.isRestarting(APP.id)).toBe(false);
  });

  it("returns false while an image build is active", async () => {
    const builtRef = "hanse-app-p:web:build-1";
    const images = new FakeImages(imageStateView({ usableImageRef: builtRef }));
    const f = imageFixture("ready", builtRef, true, {}, images);
    await f.manager.ensure(f.app);
    images.view = imageStateView({ state: "building", usableImageRef: builtRef });

    const stopped = await f.manager.stopApp(f.app.id, {
      guard: () => {
        throw new Error("guard must not run while a build is active");
      },
    });

    expect(stopped).toBe(false);
    expect(f.runtime.deleted).toEqual([]);
  });
});

describe("manual stop options", () => {
  it("rejects a busy stop with AgentTransitioningError when requested", async () => {
    class GatedEnsureRuntime extends FakeAgentRuntime {
      readonly entered = deferred<void>();
      readonly gate = deferred<void>();
      override async ensure(
        spec: Parameters<FakeAgentRuntime["ensure"]>[0],
      ): ReturnType<FakeAgentRuntime["ensure"]> {
        this.entered.resolve();
        await this.gate.promise;
        return super.ensure(spec);
      }
    }
    const runtime = new GatedEnsureRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    const pending = f.manager.ensure(APP);
    await runtime.entered.promise;
    const stopping = f.manager.stopApp(APP.id, { rejectIfBusy: true });
    runtime.gate.resolve(undefined);
    await pending;

    await expect(stopping).rejects.toBeInstanceOf(AgentTransitioningError);
    expect(runtime.deleted).toEqual([]);
  });

  it("skips a confirmed stopped app without rewriting history", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    runtime.statuses.set(APP.id, stoppedStatus(APP.id));
    const before = maxProcessEventId(f.db);

    const stopped = await f.manager.stopApp(APP.id, { skipIfNotRunning: true });

    expect(stopped).toBe(false);
    expect(runtime.deleted).toEqual([]);
    expect(maxProcessEventId(f.db)).toBe(before);
    const row = f.db
      .prepare("SELECT last_stop_reason AS reason FROM instances WHERE app_id = ?")
      .get(APP.id) as { reason: string | null } | undefined;
    expect(row?.reason ?? null).toBeNull();
  });

  it("still stops an error-state app with no running status when skipping", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    runtime.statuses.set(APP.id, { ...stoppedStatus(APP.id), state: "error" });

    const stopped = await f.manager.stopApp(APP.id, { skipIfNotRunning: true });

    expect(stopped).toBe(true);
    expect(runtime.deleted).toEqual([APP.id]);
  });

  it("still attempts delete when the status probe fails under skipIfNotRunning", async () => {
    class ProbeFailsRuntime extends FakeAgentRuntime {
      override async status(): Promise<undefined> {
        throw new Error("probe failed");
      }
    }
    const runtime = new ProbeFailsRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);

    const stopped = await f.manager.stopApp(APP.id, { skipIfNotRunning: true });

    expect(stopped).toBe(true);
    expect(runtime.deleted).toEqual([APP.id]);
  });

  it("rejects stopApp while a deletion marker is committed", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    f.db.prepare("UPDATE apps SET deleting = 1 WHERE id = ?").run(APP.id);

    await expect(f.manager.stopApp(APP.id)).rejects.toBeInstanceOf(DeletionPendingError);
    expect(runtime.deleted).toEqual([]);
  });
});

describe("memory pressure stop reason", () => {
  it("records memory_pressure through the shared stop path", async () => {
    const runtime = new FakeAgentRuntime();
    const f = fixture(runtime, fakeSettings(), fakeProfiles().source);
    await f.manager.ensure(APP);
    await expect(
      f.manager.stopApp(APP.id, { source: "system", reason: "memory_pressure" }),
    ).resolves.toBe(true);
    const row = f.db
      .prepare("SELECT last_stop_reason AS reason FROM instances WHERE app_id = ?")
      .get(APP.id) as { reason: string | null };
    expect(row.reason).toBe("memory_pressure");
    const events = readProcessEvents(f.db, APP.id, { limit: 100 }).events;
    expect(events[0]).toMatchObject({
      state: "stopped",
      source: "system",
      reason: "memory_pressure",
    });
  });
});
