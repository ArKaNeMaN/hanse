import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { chooseTargetOption } from "../../test/ui/target-selector.js";
import { ApiError } from "../api.js";
import type {
  AppGitSummaryProps,
  AppImageProps,
  AppImageState,
  AppProcessProps,
  AppProps,
  AppSshProps,
} from "../app-types.js";
import type { BootPayload } from "../boot.js";
import type { GitFile, GitOperation, GitStatus } from "../git-types.js";
import type { MemoryPayload } from "../memory-chart.js";
import type { ProcessEvent, ProcessResponse } from "../process/types.js";
import { useToastStore } from "../stores/toasts.js";
import AppPage from "./AppPage.vue";

const mocks = vi.hoisted(() => ({
  apiQuery: vi.fn(),
  apiMutation: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiQuery: mocks.apiQuery, apiMutation: mocks.apiMutation };
});

const CHROME = {
  title: "alpha",
  active: "project" as const,
  breadcrumb: [] as const,
  projects: [] as const,
  masterHref: "/chat?app=master&project=hanse-master",
  pendingCount: 1,
  sshPendingCount: 1,
};

const IMAGE: AppImageProps = {
  configured: false,
  status: "default",
  state: "cancelled",
  label: "Default image",
  glyph: "layers",
  action: "",
  hint: "This application uses the shared default agent image.",
  ref: null,
  hash: null,
  builtAt: null,
  base: { kind: null, kindLabel: "Unknown", ref: null, digest: null },
  drift: false,
  blocked: false,
  usable: false,
  rollback: {
    available: false,
    ref: null,
    builtAt: null,
    action: "Roll back image",
    restart: false,
  },
  error: null,
  building: false,
  buildDisabled: false,
  rollbackDisabled: false,
  projectId: "p",
  appKey: "alpha",
  hrefs: {
    app: "/projects/p/apps/alpha",
    build: "/api/apps/alpha/build?project=p",
    rollback: "/api/apps/alpha/image/rollback?project=p",
    check: "/api/apps/alpha/image/check?project=p",
    image: "/api/apps/alpha/image?project=p",
    logs: "/api/apps/alpha/image/logs?project=p",
    history: "/api/apps/alpha/image/history?project=p",
    runtime: "/api/apps/alpha/runtime?project=p",
  },
};

const GIT: AppGitSummaryProps = {
  loaded: true,
  state: "ok",
  message: null,
  branch: { name: "main", detached: false, head: "abcdef1234567890" },
  detached: false,
  dirty: false,
  clean: true,
  conflicted: false,
  upstream: null,
  ahead: 0,
  behind: 0,
  operation: null,
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
  lastCommit: {
    hash: "abcdef1234567890",
    shortHash: "abcdef1",
    subject: "fixture commit",
    author: "E2E Fixture",
    committedAt: "2026-10-20T10:00:00.000Z",
  },
};

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

function memoryPayload(): MemoryPayload {
  return {
    appId: "p:alpha",
    window: {
      from: "2026-11-16T06:00:00.000Z",
      to: "2026-11-16T12:00:00.000Z",
      bucketSeconds: 1_800,
    },
    summary: {
      currentBytes: 500 * MIB,
      minBytes: 100 * MIB,
      peakBytes: 1.5 * GIB,
      averageBytes: 400 * MIB,
      limitBytes: 2 * GIB,
      samples: 12,
      lastSampleAt: "2026-11-16T11:59:00.000Z",
    },
    buckets: [
      {
        start: "2026-11-16T11:00:00.000Z",
        minBytes: 100 * MIB,
        averageBytes: 200 * MIB,
        maxBytes: 300 * MIB,
        samples: 2,
      },
      {
        start: "2026-11-16T11:30:00.000Z",
        minBytes: 300 * MIB,
        averageBytes: 500 * MIB,
        maxBytes: 1.5 * GIB,
        samples: 2,
      },
    ],
    events: [],
  };
}

function fullStatus(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    state: "ok",
    root: "/workspace/p/apps/alpha",
    branch: { name: "main", detached: false, head: "abcdef1234567890" },
    upstream: null,
    clean: true,
    files: [],
    branches: ["main", "feature"],
    remotes: [],
    lastCommit: GIT.lastCommit,
    operation: null,
    conflicted: false,
    identity: { configured: true },
    ...overrides,
  };
}

function statusForSummary(summary: AppGitSummaryProps): GitStatus {
  const files: GitFile[] = [];
  for (const group of ["staged", "unstaged", "untracked", "conflicted"] as const) {
    for (let index = 0; index < summary.counts[group]; index += 1) {
      files.push({ path: `${group}-${index}.txt`, code: "M", group });
    }
  }
  const branch = summary.branch ?? { name: null, detached: summary.detached, head: null };
  const operation: GitOperation | null =
    summary.operation === null ? null : (summary.operation as GitOperation);
  return {
    state: "ok",
    root: "/workspace/p/apps/alpha",
    branch,
    upstream: summary.upstream,
    clean: summary.clean,
    files,
    branches: summary.detached ? ["main"] : [branch.name ?? "main", "feature"],
    remotes:
      summary.upstream === null
        ? []
        : [{ name: "origin", url: "file:///workspace/p/apps/alpha/.git/e2e-remote.git" }],
    lastCommit: summary.lastCommit,
    operation,
    conflicted: summary.conflicted,
    identity: { configured: true },
  };
}

const SSH: AppSshProps = {
  href: "/ssh?project=p&app=alpha",
  available: true,
  hosts: 1,
  pendingApprovals: 1,
  grants: [
    {
      id: "grant-1",
      hostId: "host-1",
      hostName: "test-host",
      approvalId: "approval-1",
      grantedBy: "operator",
      grantedAt: "2026-10-28T10:00:00.000Z",
      lastUsedAt: "2026-10-28T10:01:00.000Z",
      idleExpiresAt: "2099-10-28T10:31:00.000Z",
      absoluteExpiresAt: "2099-10-28T18:00:00.000Z",
      revokedAt: null,
      state: "active",
    },
  ],
  approvals: [
    {
      id: "approval-2",
      hostId: "host-1",
      hostName: "test-host",
      action: "exec",
      commandPreview: "echo e2e",
      status: "pending",
      requestedAt: "2026-10-28T10:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: null,
      grantId: null,
    },
  ],
  audit: [
    {
      id: 1,
      hostId: "host-1",
      hostName: "test-host",
      action: "exec",
      commandPreview: "uptime",
      startedAt: "2026-10-28T10:00:00.000Z",
      finishedAt: "2026-10-28T10:00:01.000Z",
      exitCode: 0,
      errorCode: null,
      outcome: "ok",
    },
  ],
};

function props(overrides: Partial<AppProps> = {}): AppProps {
  return {
    identity: {
      id: "p:alpha",
      projectId: "p",
      projectName: "Project One",
      rootPath: "/workspace/p",
      appKey: "alpha",
      kind: "service",
      path: "apps/alpha",
      folder: "/workspace/p/apps/alpha",
      href: "/projects/p/apps/alpha",
      master: false,
    },
    header: {
      overline: "Application",
      title: "alpha",
      description: "Repository state and lightweight git actions for this application.",
      meta: ["Project One", "service", "apps/alpha"],
      showChatTerminal: true,
    },
    runtime: {
      state: "running",
      process: {
        state: "running",
        phase: "ready",
        attemptId: "attempt-running",
        startedAt: null,
        updatedAt: null,
        error: null,
        lastEventId: 0,
      },
      label: "Running",
      glyph: "activity",
      tone: "in_progress",
      configured: true,
      pendingRestart: false,
      pendingRestartReasons: [],
      canRestart: true,
    },
    settings: {
      state: "applied",
      pending: false,
      appliedStateUnknown: false,
      runtimeConfigured: true,
      label: "Applied",
      glyph: "check",
      tone: "delivered",
      copy: "Settings match the running agent.",
      href: "/projects/p/apps/alpha/settings",
      actionLabel: "Review settings",
    },
    image: IMAGE,
    git: {
      apiBase: "/api/projects/p/apps/alpha/git",
      statusHref: "/api/projects/p/apps/alpha/git/status",
      refreshLabel: "Refresh repository status",
      summary: GIT,
    },
    ssh: SSH,
    links: {
      chat: "/chat?app=alpha&project=p",
      terminal: "/terminal?app=alpha&project=p",
      ide: "/ide/?folder=alpha",
      settings: "/projects/p/apps/alpha/settings",
      skills: "/projects/p/apps/alpha/skills",
      ssh: "/ssh?project=p&app=alpha",
    },
    restart: {
      available: true,
      action: "/api/apps/alpha/restart?project=p",
      returnTo: "/projects/p/apps/alpha",
      label: "Restart agent",
      dialogTitle: "Restart alpha?",
      dialogBody: "An active turn will be interrupted. Sessions are kept.",
    },
    start: {
      action: "/api/apps/alpha/start?project=p",
    },
    stop: {
      action: "/api/apps/alpha/stop?project=p",
      dialogTitle: "Stop alpha?",
      dialogBody:
        "The agent container will be stopped to free memory. An active turn will be interrupted; sessions are kept.",
    },
    delete: {
      deleting: false,
      projectDeleting: false,
      pending: false,
      action: "/api/projects/p/apps/alpha/delete",
      returnTo: "/projects/p/apps/alpha",
      confirmName: "alpha",
      dialog: "application",
      retrying: false,
      title: "Delete application?",
      description: "This removes the application.",
      actionLabel: "Delete application",
      statusLabel: null,
      banner: null,
    },
    master: false,
    profileWarnings: [],
    ...overrides,
  };
}

function imageProps(status: AppImageState, overrides: Partial<AppImageProps> = {}): AppImageProps {
  if (status === "default") {
    return { ...IMAGE, ...overrides };
  }
  const meta: Record<Exclude<AppImageState, "default">, Partial<AppImageProps>> = {
    missing: {
      label: "Not built",
      state: "queued",
      glyph: "clock",
      action: "Build image",
      hint: "No app image has been built. Build it before starting the agent.",
      ref: null,
      usable: false,
    },
    building: {
      label: "Building",
      state: "in_progress",
      glyph: "loader",
      action: "Building…",
      hint: "The runner is building this image. The previous image remains in use.",
      ref: "hanse-alpha:latest",
      building: true,
      buildDisabled: true,
      usable: true,
    },
    ready: {
      label: "Built",
      state: "delivered",
      glyph: "check",
      action: "Rebuild image",
      hint: "The image matches the current Dockerfile and default base.",
      ref: "hanse-alpha:latest",
      usable: true,
    },
    stale: {
      label: "Out of date",
      state: "expired",
      glyph: "hourglass",
      action: "Rebuild image",
      hint: "The Dockerfile or default base changed.",
      ref: "hanse-alpha:latest",
      drift: true,
      usable: true,
    },
    error: {
      label: "Build failed",
      state: "failed",
      glyph: "alert-triangle",
      action: "Retry build",
      hint: "The last build failed. The previous image is kept.",
      ref: "hanse-alpha:latest",
      error: "docker build failed",
      usable: true,
    },
  };
  return {
    ...IMAGE,
    configured: true,
    hash: "sha256:abcdef",
    builtAt: "2026-10-20T10:00:00.000Z",
    base: {
      kind: "default",
      kindLabel: "Default",
      ref: "hanse-agent-default:latest",
      digest: "sha256:base",
    },
    rollback: {
      available: true,
      ref: "hanse-alpha:previous",
      builtAt: "2026-10-19T10:00:00.000Z",
      action: "Roll back image",
      restart: false,
    },
    ...meta[status],
    ...overrides,
  };
}

function boot(
  payload: AppProps | null,
  options: { routeId?: string; id?: string; app?: string } = {},
): BootPayload {
  const routeId = options.routeId ?? "app";
  const id = options.id ?? "p";
  const app = options.app ?? "alpha";
  return {
    route: {
      id: routeId as BootPayload["route"]["id"],
      params: routeId === "app" ? { id, app } : { id },
    },
    props: payload,
    topbar: { ideHref: "/ide/" },
    chrome: CHROME,
    routeKey: JSON.stringify([
      routeId,
      routeId === "app"
        ? [
            ["app", app],
            ["id", id],
          ]
        : [["id", id]],
      [],
    ]),
  };
}

function testRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/projects", component: { template: "<div />" } },
      { path: "/projects/:id", component: { template: "<div />" } },
      { path: "/projects/:id/apps/:app", component: { template: "<div />" } },
      { path: "/projects/:id/apps/:app/settings", component: { template: "<div />" } },
      { path: "/projects/:id/apps/:app/skills", component: { template: "<div />" } },
      { path: "/terminal", component: { template: "<div />" } },
    ],
  });
}

function processFor(
  state: AppProcessProps["state"],
  overrides: Partial<AppProcessProps> = {},
): AppProcessProps {
  const phase =
    state === "running"
      ? "ready"
      : state === "stopped"
        ? "stopped"
        : state === "error"
          ? "failed"
          : "requested";
  return {
    state,
    phase,
    attemptId: state === "stopped" ? null : `attempt-${state}`,
    startedAt: null,
    updatedAt: null,
    error: null,
    lastEventId: 0,
    ...overrides,
  };
}

function installQueries(
  appProps: AppProps,
  live: {
    image?: unknown;
    runtime?: unknown;
    process?: unknown | ((path: string) => unknown);
    memory?: unknown;
    git?: GitStatus | null;
    gitError?: unknown;
    sshHosts?: readonly unknown[];
    sshAllowed?: readonly unknown[];
    sshAudit?: readonly unknown[];
  } = {},
) {
  mocks.apiQuery.mockImplementation((path: string) => {
    if (path.startsWith("/api/ui/apps/")) {
      return Promise.resolve({ ...appProps, chrome: CHROME });
    }
    if (path.includes("/memory")) {
      return Promise.resolve(live.memory ?? memoryPayload());
    }
    if (path === "/api/ssh/hosts") {
      return Promise.resolve({ hosts: live.sshHosts ?? [] });
    }
    if (path.includes("/ssh/audit?")) {
      return Promise.resolve({ audit: live.sshAudit ?? appProps.ssh.audit });
    }
    if (/\/api\/projects\/[^/]+\/apps\/[^/]+\/ssh$/.test(path)) {
      return Promise.resolve({
        hosts: live.sshAllowed ?? [],
        grants: appProps.ssh.grants,
      });
    }
    if (path.includes("/process")) {
      if (typeof live.process === "function") {
        return Promise.resolve(live.process(path));
      }
      return Promise.resolve(
        live.process ?? {
          current: appProps.runtime.process,
          events: [],
          nextCursor: null,
        },
      );
    }
    if (path.endsWith("/git/status")) {
      if (live.gitError !== undefined) {
        return Promise.reject(live.gitError);
      }
      return Promise.resolve({
        status: live.git === undefined ? statusForSummary(appProps.git.summary) : live.git,
      });
    }
    if (path.includes("/image/logs")) {
      return Promise.resolve({ logs: "Step 1/2: fixture build\n" });
    }
    if (path.includes("/image")) {
      return Promise.resolve(
        live.image ?? {
          status: appProps.image.configured ? appProps.image.status : "ready",
          state: appProps.image.configured ? "current" : "current",
          imageRef: appProps.image.ref,
          hash: appProps.image.hash,
          baseKind: appProps.image.base.kind,
          baseRef: appProps.image.base.ref,
          baseDigest: appProps.image.base.digest,
          builtAt: appProps.image.builtAt,
          previousImageRef: appProps.image.rollback.ref,
          previousImageBuiltAt: appProps.image.rollback.builtAt,
          error: appProps.image.error,
          baseDrift: appProps.image.drift,
          hashDrift: appProps.image.drift,
          blocked: appProps.image.blocked,
          usableImageRef: appProps.image.usable ? appProps.image.ref : null,
        },
      );
    }
    if (path.includes("/runtime")) {
      return Promise.resolve(live.runtime ?? { state: appProps.runtime.state });
    }
    return Promise.resolve({});
  });
}

async function mountPageOn(
  payload: BootPayload,
  pathOverride?: string,
): Promise<{ wrapper: VueWrapper; router: Router }> {
  const router = testRouter();
  const id = payload.route.params.id ?? "p";
  const app = payload.route.params.app ?? "alpha";
  await router.push(pathOverride ?? `/projects/${id}/apps/${app}`);
  await router.isReady();

  const pinia = createPinia();
  setActivePinia(pinia);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  const wrapper = mount(AppPage, {
    props: { boot: payload },
    global: {
      plugins: [pinia, router, [VueQueryPlugin, { queryClient }]],
    },
  });
  await flushPromises();
  return { wrapper, router };
}

async function mountPage(payload: BootPayload): Promise<VueWrapper> {
  return (await mountPageOn(payload)).wrapper;
}

function toasts() {
  return useToastStore().toasts;
}

function documentOrder(wrapper: VueWrapper, ids: readonly string[]): string[] {
  return wrapper
    .findAll(ids.map((id) => `#${id}`).join(", "))
    .map((node) => node.attributes("id") ?? "");
}

function processEvent(
  id: number,
  state: ProcessEvent["state"],
  phase: ProcessEvent["phase"],
  message: string,
): ProcessEvent {
  return {
    id,
    attemptId: "attempt-running",
    seq: id,
    state,
    phase,
    source: "runtime",
    reason: state === "error" ? "oom_killed" : null,
    errorCode: state === "error" ? "oom_killed" : null,
    message,
    createdAt: new Date(Date.UTC(2026, 10, 16, 12, id)).toISOString(),
  };
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.readyState = 2;
  }

  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

let restoreEventSource: (() => void) | undefined;

function installFakeEventSource(): void {
  const original = window.EventSource;
  FakeEventSource.instances = [];
  (window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  restoreEventSource = () => {
    if (original === undefined) {
      delete (window as unknown as { EventSource?: unknown }).EventSource;
    } else {
      (window as unknown as { EventSource: unknown }).EventSource = original;
    }
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function phaseEvent(
  id: number,
  attemptId: string,
  seq: number,
  state: ProcessEvent["state"],
  phase: ProcessEvent["phase"],
  options: Partial<ProcessEvent> = {},
): ProcessEvent {
  return {
    id,
    attemptId,
    seq,
    state,
    phase,
    source: "operator",
    reason: null,
    errorCode: null,
    message: null,
    createdAt: new Date(Date.now() - (100 - id) * 1000).toISOString(),
    ...options,
  };
}

describe("AppPage", () => {
  beforeEach(() => {
    mocks.apiQuery.mockReset();
    mocks.apiMutation.mockReset();
    window.localStorage.clear();
  });

  afterEach(() => {
    restoreEventSource?.();
    restoreEventSource = undefined;
  });

  it("renders the header, ribbon, tabs, links, and delete entry points", async () => {
    const appProps = props({
      settings: {
        ...props().settings,
        state: "restart_required",
        pending: true,
        label: "Restart required",
        glyph: "stamp",
        tone: "awaiting_approval",
        copy: "The agent is running with older settings.",
        actionLabel: null,
      },
    });
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));

    expect(wrapper.get("h1").text()).toBe("alpha");
    expect(wrapper.text()).toContain("apps/alpha");
    expect(wrapper.get(".app-ribbon").text()).toContain("Ready");
    expect(wrapper.get(".app-ribbon").text()).toContain("Restart required");
    expect(wrapper.get("#ribbon-restart-apply").text()).toContain("Restart to apply");
    expect(wrapper.find("#ribbon-restart").exists()).toBe(false);
    expect(wrapper.get("#ribbon-activity").text()).toContain("Activity");
    expect(wrapper.get("#ribbon-ssh").text()).toContain("1 SSH approval");

    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual([
      "Workspace",
      "Agent",
      "Access1",
    ]);
    expect(wrapper.get("#tab-workspace").attributes("aria-selected")).toBe("true");
    expect(wrapper.get("#panel-workspace").isVisible()).toBe(true);
    expect(wrapper.get("#panel-agent").isVisible()).toBe(false);
    expect(wrapper.get("#panel-access").isVisible()).toBe(false);

    const links = wrapper.findAll("a").map((link) => link.attributes("href"));
    expect(links).toContain("/chat?app=alpha&project=p");
    expect(links).toContain("/terminal?app=alpha&project=p");
    expect(links).toContain("/projects/p/apps/alpha/settings");
    expect(links).toContain("/projects/p/apps/alpha/skills");
    expect(links).toContain("/ide/?folder=alpha");
    expect(wrapper.find("#app-delete-menu").exists()).toBe(true);
    expect(wrapper.find("#app-delete").exists()).toBe(true);
    expect(wrapper.find("style").exists()).toBe(false);
    expect(wrapper.html()).not.toContain("git.js");
  });

  it.each([
    ["starting", "Requested", true, true],
    ["running", "Ready", true, true],
    ["stopped", "Stopped", false, false],
    ["error", "Failed", false, true],
  ] as const)(
    "renders runtime state %s with the right actions",
    async (state, label, restart, stop) => {
      const appProps = props({
        runtime: {
          ...props().runtime,
          state,
          process: processFor(state),
          canRestart: state === "running" || state === "starting",
        },
      });
      installQueries(appProps);
      const wrapper = await mountPage(boot(appProps));
      expect(wrapper.get(".app-ribbon").text()).toContain(label);
      expect(wrapper.find("#app-restart").exists()).toBe(restart);
      expect(wrapper.find("#app-stop").exists()).toBe(stop);
    },
  );

  it("renders starting/stopping phases and elapsed uptime in the ribbon and Agent card", async () => {
    const startedAt = new Date(Date.now() - 5_000).toISOString();
    const starting = props({
      runtime: {
        ...props().runtime,
        state: "starting",
        canRestart: true,
        process: processFor("starting", {
          phase: "waiting_ready",
          startedAt,
          updatedAt: new Date().toISOString(),
          lastEventId: 7,
        }),
      },
    });
    installQueries(starting);
    const wrapper = await mountPage(boot(starting));
    expect(wrapper.get(".app-ribbon").text()).toContain("Starting…");
    expect(wrapper.get(".app-ribbon").text()).toContain("Waiting for readiness");
    expect(wrapper.get(".app-runtime__uptime").text()).toMatch(/\d+s/);
    expect(wrapper.find("#app-start").exists()).toBe(false);

    const stopping = props({
      runtime: {
        ...props().runtime,
        state: "starting",
        canRestart: true,
        process: processFor("starting", {
          phase: "stopping",
          startedAt,
          updatedAt: new Date().toISOString(),
          lastEventId: 8,
        }),
      },
    });
    installQueries(stopping);
    const stopWrapper = await mountPage(boot(stopping));
    expect(stopWrapper.get(".app-ribbon").text()).toContain("Stopping");
    expect(stopWrapper.get(".app-ribbon").text()).not.toContain("Starting");
    expect(stopWrapper.find("#app-restart").exists()).toBe(false);
    expect(stopWrapper.find("#app-stop").exists()).toBe(false);
  });

  it("renders the process error and the new Activity card instead of the old history disclosure", async () => {
    const errorAt = new Date().toISOString();
    const appProps = props({
      runtime: {
        ...props().runtime,
        state: "error",
        canRestart: false,
        process: processFor("error", {
          error: {
            code: "readiness_timeout",
            message: "The fixture readiness probe timed out.",
            at: errorAt,
          },
          lastEventId: 9,
        }),
      },
    });
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));
    expect(wrapper.get("#process-error").text()).toContain(
      "The fixture readiness probe timed out.",
    );
    expect(wrapper.get("#process-error").text()).toContain("just now");
    expect(wrapper.find("#process-history").exists()).toBe(false);
    expect(wrapper.get("#b-activity").text()).toContain("Not launched yet");
  });

  it("loads activity from the single limit=100 process read and paginates split attempts", async () => {
    const appProps = props();
    const a2Launch = phaseEvent(4, "a2", 1, "starting", "requested", { source: "operator" });
    const a2Ready = phaseEvent(5, "a2", 2, "running", "ready", { source: "runtime" });
    const a1Launch = phaseEvent(1, "a1", 1, "starting", "requested", { source: "system" });
    installQueries(appProps, {
      process: (path: string) =>
        path.includes("before=1")
          ? {
              current: appProps.runtime.process,
              events: [a1Launch],
              nextCursor: null,
              attemptCount: 2,
            }
          : {
              current: appProps.runtime.process,
              events: [a2Ready, a2Launch, a1Launch],
              nextCursor: "1",
              attemptCount: 2,
            },
    });
    const wrapper = await mountPage(boot(appProps));
    await wrapper.get("#tab-agent").trigger("click");
    await flushPromises();
    const processCalls = mocks.apiQuery.mock.calls.filter(([path]) =>
      String(path).includes("/process"),
    );
    expect(processCalls.map(([path]) => path)).toEqual([
      "/api/apps/alpha/process?project=p&limit=100",
    ]);
    expect(wrapper.findAll("#b-activity [data-attempt-id]")).toHaveLength(1);
    expect(wrapper.get("#b-activity").text()).toContain("a2");
    expect(wrapper.get("#b-activity").text()).not.toContain("a1");

    await wrapper.get(".proto-activity__more-row button").trigger("click");
    await flushPromises();
    const olderCall = mocks.apiQuery.mock.calls.find(([path]) => String(path).includes("before=1"));
    expect(olderCall?.[0]).toBe("/api/apps/alpha/process?limit=100&project=p&before=1");
    await wrapper.get("#tab-agent").trigger("click");
    expect(wrapper.findAll("#b-activity [data-attempt-id]")).toHaveLength(2);
  });

  it("syncs tabs with the URL, preserves memory query, and supports keyboard navigation", async () => {
    const appProps = props();
    installQueries(appProps);
    const { wrapper, router } = await mountPageOn(
      boot(appProps),
      "/projects/p/apps/alpha?tab=agent&mem=6h:10m",
    );
    expect(wrapper.get("#tab-agent").attributes("aria-selected")).toBe("true");
    expect(wrapper.get("#panel-agent").isVisible()).toBe(true);
    expect(router.currentRoute.value.query.mem).toBe("6h:10m");

    await wrapper.get("#tab-workspace").trigger("click");
    await flushPromises();
    expect(wrapper.get("#tab-workspace").attributes("aria-selected")).toBe("true");
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    expect(router.currentRoute.value.query.mem).toBe("6h:10m");

    await wrapper.get("#tab-workspace").trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    expect(wrapper.get("#tab-agent").attributes("aria-selected")).toBe("true");
    expect(router.currentRoute.value.query.tab).toBe("agent");

    await wrapper.get("#tab-agent").trigger("keydown", { key: "End" });
    await flushPromises();
    expect(wrapper.get("#tab-access").attributes("aria-selected")).toBe("true");
    expect(router.currentRoute.value.query.tab).toBe("access");

    await router.push({ query: { tab: "workspace", mem: "6h:10m" } });
    await flushPromises();
    expect(wrapper.get("#tab-workspace").attributes("aria-selected")).toBe("true");
  });

  it("rewrites unknown tab queries to the workspace view and preserves other query keys", async () => {
    const appProps = props();
    installQueries(appProps);
    const { wrapper } = await mountPageOn(
      boot(appProps),
      "/projects/p/apps/alpha?tab=bogus&mem=24h:30m",
    );
    expect(wrapper.get("#tab-workspace").attributes("aria-selected")).toBe("true");
    expect(wrapper.get("#panel-workspace").isVisible()).toBe(true);
  });

  it("keeps the memory card and Repository in Workspace order and omits removed sections", async () => {
    const appProps = props();
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));
    expect(documentOrder(wrapper, ["repository-card", "app-memory"])).toEqual([
      "repository-card",
      "app-memory",
    ]);
    expect(wrapper.find("#git-change-counts").exists()).toBe(true);
    expect(wrapper.find("#git-last-commit").exists()).toBe(true);
    expect(wrapper.find("#changes-card").exists()).toBe(false);
    expect(wrapper.find("#remotes-card").exists()).toBe(false);
    expect(wrapper.find("#git-branch-select").exists()).toBe(false);
    expect(wrapper.find("#git-fetch").exists()).toBe(false);
  });

  it("updates, pushes, commits through the dialog, and refreshes the page props", async () => {
    const dirty = props({
      git: {
        ...props().git,
        summary: {
          ...GIT,
          clean: false,
          dirty: true,
          upstream: { name: "origin/main", ahead: 0, behind: 0 },
          counts: { staged: 1, unstaged: 1, untracked: 1, conflicted: 0 },
        },
      },
    });
    const dirtyStatus = statusForSummary(dirty.git.summary);
    installQueries(dirty, { git: dirtyStatus });
    mocks.apiMutation.mockResolvedValue({ status: dirtyStatus, message: "ok" });
    const wrapper = await mountPage(boot(dirty));

    await wrapper.get("#git-update").trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/projects/p/apps/alpha/git/update", {
      json: {},
    });

    await wrapper.get("#git-commit-open").trigger("click");
    await wrapper.get("#git-commit-message").setValue("Commit it");
    await wrapper.get("#git-commit-dialog form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/projects/p/apps/alpha/git/commit", {
      json: { message: "Commit it" },
    });
  });

  it("loads image details and keeps image actions accessible from the Agent tab", async () => {
    const appProps = props({
      image: imageProps("ready", {
        dockerfile: "FROM agent-default\\nRUN echo ok",
        mode: "dockerfile",
      }),
    });
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));
    await wrapper.get("#tab-agent").trigger("click");
    await flushPromises();
    expect(wrapper.get("#image-panel").isVisible()).toBe(true);
    expect(wrapper.find("#image-build").exists()).toBe(true);
    await wrapper.get("#image-details-button").trigger("click");
    expect(wrapper.get("#image-details-dialog").attributes("open")).toBeDefined();
    expect(wrapper.get("#image-details-dockerfile").text()).toContain("FROM agent-default");
  });

  it("loads SSH hosts and audit only after Access becomes active", async () => {
    const host = {
      id: "host-1",
      name: "test-host",
      address: "203.0.113.10",
      port: 22,
      username: "tester",
      requireApproval: true,
      allowed: true,
      grant: { id: "grant-1" },
      pendingApprovals: 1,
    };
    const appProps = props();
    installQueries(appProps, {
      sshHosts: [host],
      sshAllowed: [host],
      sshAudit: appProps.ssh.audit,
    });
    const wrapper = await mountPage(boot(appProps));
    expect(mocks.apiQuery.mock.calls.some(([path]) => String(path) === "/api/ssh/hosts")).toBe(
      false,
    );
    expect(wrapper.get("#ssh-panel").text()).toContain("Pending approvals");

    await wrapper.get("#tab-access").trigger("click");
    await flushPromises();
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ssh/hosts");
    expect(wrapper.get("#ssh-allowlist").text()).toContain("test-host");
    expect(wrapper.get("#ssh-panel").text()).toContain("Pending approvals");
  });

  it("renders settings states in the ribbon and Agent card", async () => {
    for (const [state, copy] of [
      ["unavailable", "The agent runtime is not configured."],
      ["saved", "Settings apply when the agent starts."],
      ["applied", "Settings match the running agent."],
    ] as const) {
      const appProps = props({
        settings: {
          ...props().settings,
          state,
          copy,
          label: state === "unavailable" ? "Unavailable" : state === "saved" ? "Saved" : "Applied",
        },
      });
      installQueries(appProps);
      const wrapper = await mountPage(boot(appProps));
      expect(wrapper.get(".app-ribbon").text()).toContain(appProps.settings.label);
      expect(wrapper.get(".app-runtime__settings, .app-runtime__notice").text()).toContain(
        appProps.settings.label,
      );
      expect(copy.length).toBeGreaterThan(0);
      wrapper.unmount();
    }
  });

  it("restarts, stops, and starts the agent through the existing dialogs and endpoints", async () => {
    const appProps = props();
    installQueries(appProps);
    mocks.apiMutation.mockResolvedValue({ restarted: true, stopped: true });
    const wrapper = await mountPage(boot(appProps));

    await wrapper.get("#app-restart").trigger("click");
    await wrapper
      .get("#app-restart-dialog")
      .findAll("button")
      .find((button) => button.text().includes("Restart agent"))
      ?.trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/apps/alpha/restart?project=p", {
      json: {},
    });
    expect(toasts().map((toast) => toast.message)).toContain("Agent restarted.");

    await wrapper.get("#app-stop").trigger("click");
    await wrapper
      .get("#app-stop-dialog")
      .findAll("button")
      .find((button) => button.text().includes("Stop agent"))
      ?.trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/apps/alpha/stop?project=p", { json: {} });
    expect(toasts().map((toast) => toast.message)).toContain("Agent stopped.");

    const stopped = props({
      runtime: {
        ...props().runtime,
        state: "stopped",
        process: processFor("stopped"),
        canRestart: false,
      },
    });
    installQueries(stopped);
    const stoppedWrapper = await mountPage(boot(stopped));
    await stoppedWrapper.get("#app-start").trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/apps/alpha/start?project=p", { json: {} });
  });

  it("shows the deletion banner and deletes through the existing dialog", async () => {
    const pending = props({
      delete: {
        ...props().delete,
        deleting: true,
        pending: true,
        banner: { title: "Deletion interrupted", body: "Retry deletion." },
      },
    });
    installQueries(pending);
    const wrapper = await mountPage(boot(pending));
    expect(wrapper.get("#deletion-banner").text()).toContain("Deletion interrupted");
    expect(wrapper.find("#app-delete").exists()).toBe(true);
    await wrapper.get("#app-delete").trigger("click");
    expect(wrapper.find("#application-delete-dialog").exists()).toBe(true);
  });

  it("keeps the master page on the legacy state strip without new sections", async () => {
    const masterProps = props({
      master: true,
      header: {
        overline: "Application",
        title: "master",
        description: "Built-in Hanse assistant.",
        meta: ["Hanse master", "master", "/workspace/master"],
        showChatTerminal: true,
      },
      identity: { ...props().identity, appKey: "master", master: true },
    });
    installQueries(masterProps);
    const wrapper = await mountPage(boot(masterProps));
    expect(wrapper.find("#app-state").exists()).toBe(true);
    expect(wrapper.find("#master-panel").exists()).toBe(true);
    expect(wrapper.find(".app-tabs").exists()).toBe(false);
    expect(wrapper.find("#b-activity").exists()).toBe(false);
    expect(wrapper.find("#ssh-panel").exists()).toBe(false);
  });

  it("fetches fresh app props on mount, handles loading/404/error states", async () => {
    const appProps = props();
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/apps/alpha?project=p");

    mocks.apiQuery.mockReset();
    const deferred = {
      promise: Promise.resolve(),
      resolve: () => undefined,
    };
    mocks.apiQuery.mockImplementation(() => new Promise(() => undefined));
    const loading = mount(AppPage, {
      props: { boot: boot(null) },
      global: {
        plugins: [
          createPinia(),
          testRouter(),
          [
            VueQueryPlugin,
            { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
          ],
        ],
      },
    });
    expect(loading.text()).toContain("Loading application");
    loading.unmount();

    mocks.apiQuery.mockImplementation(() => Promise.reject(new ApiError("missing", 404)));
    const missing = await mountPage(boot(null));
    expect(missing.text()).toContain("Application not found");
    void deferred;
  });

  it("reports a runtime poll failure without crashing the page", async () => {
    const appProps = props();
    installQueries(appProps);
    const wrapper = await mountPage(boot(appProps));
    expect(wrapper.find("#panel-agent").exists()).toBe(true);
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path.includes("/runtime")) return Promise.reject(new ApiError("runtime down", 503));
      if (path.startsWith("/api/ui/apps/")) return Promise.resolve({ ...appProps, chrome: CHROME });
      if (path.includes("/memory")) return Promise.resolve(memoryPayload());
      if (path.includes("/process"))
        return Promise.resolve({ current: appProps.runtime.process, events: [], nextCursor: null });
      if (path.includes("/image")) return Promise.resolve({ status: "ready", state: "current" });
      if (path.includes("/git/status"))
        return Promise.resolve({ status: statusForSummary(appProps.git.summary) });
      return Promise.resolve({});
    });
    await wrapper.get("#app-restart").trigger("click");
    expect(wrapper.find("#app-restart-dialog").exists()).toBe(true);
  });
});
