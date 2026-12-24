import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import type {
  OverviewAttentionRowProps,
  OverviewChatSessionProps,
  OverviewProps,
} from "../app-types.js";
import type { BootPayload } from "../boot.js";
import { applyUiLocale } from "../i18n/index.js";
import OverviewPage from "./OverviewPage.vue";

const mocks = vi.hoisted(() => ({
  apiQuery: vi.fn(),
  apiMutation: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiQuery: mocks.apiQuery, apiMutation: mocks.apiMutation };
});

vi.mock("../navigation.js", () => ({ fullDocumentNavigate: mocks.navigate }));

const NOW = new Date().toISOString();

const SESSION_BUSY: OverviewChatSessionProps = {
  id: "s1",
  appId: "p:alpha",
  appKey: "alpha",
  projectId: "p",
  projectName: "Project One",
  title: "Ship the change",
  updatedAt: NOW,
  runtime: "running",
  status: "busy",
  waitingCount: 0,
  chatHref: "/chat?app=alpha&project=p&session=s1",
};

const SESSION_WAITING: OverviewChatSessionProps = {
  ...SESSION_BUSY,
  id: "s2",
  appKey: "beta",
  title: "Needs input",
  status: "idle",
  waitingCount: 2,
  chatHref: "/chat?app=beta&project=p&session=s2",
};

const SESSION_RETRY: OverviewChatSessionProps = {
  ...SESSION_BUSY,
  id: "s3",
  title: "Retry the build",
  status: "retry",
  chatHref: "/chat?app=alpha&project=p&session=s3",
};

const PENDING: OverviewAttentionRowProps = {
  id: "h1",
  fromAppId: "p:alpha",
  toAppId: "p:beta",
  fromAppKey: "alpha",
  toAppKey: "beta",
  summary: "Add an idempotency key",
  state: "awaiting_approval",
  replyState: "none",
  displayState: "awaiting_approval",
  failureKind: null,
  reason: null,
  updatedAt: NOW,
  reviewHref: "/handoffs?filter=waiting&q=h1",
  inlineDecision: {
    action: "/api/handoffs/h1/decision",
    approvalKind: "dispatch",
    returnTo: "/",
  },
};

const FAILED: OverviewAttentionRowProps = {
  id: "h2",
  fromAppId: "p:alpha",
  toAppId: "p:beta",
  fromAppKey: "alpha",
  toAppKey: "beta",
  summary: "Backfill ledger entries",
  state: "failed",
  replyState: "none",
  displayState: "failed",
  failureKind: "dispatch",
  reason: "Target agent offline",
  updatedAt: NOW,
  reviewHref: "/handoffs?q=h2",
  inlineDecision: null,
};

const PROPS: OverviewProps = {
  counts: {
    projects: 1,
    applications: 2,
    running: 1,
    starting: 0,
    stopped: 1,
    error: 0,
    handoffsWaiting: 1,
    handoffsTotal: 2,
  },
  projects: [
    {
      id: "p",
      name: "Project One",
      rootPath: "/workspace/p",
      appCount: 2,
      runningCount: 1,
      waitingCount: 1,
      lastActivity: NOW,
      deleting: false,
    },
  ],
  recentSessions: [SESSION_BUSY, SESSION_WAITING, SESSION_RETRY],
  chatsActive: 2,
  attention: { pending: [PENDING], failed: [FAILED] },
  hostMemory: null,
};

function boot(overrides: Partial<OverviewProps> = {}, routeId = "overview"): BootPayload {
  return {
    route: { id: routeId as BootPayload["route"]["id"], params: {} },
    props: { ...PROPS, ...overrides },
    topbar: { ideHref: "/ide/" },
    chrome: {
      title: "Fleet overview",
      active: "overview",
      breadcrumb: [],
      projects: [],
      masterHref: "/chat?app=master&project=hanse-master",
      pendingCount: 1,
      sshPendingCount: 0,
    },
    routeKey: JSON.stringify(["overview", [], []]),
  };
}

function testRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/projects", component: { template: "<div />" } },
      { path: "/projects/:id", component: { template: "<div />" } },
      { path: "/handoffs", component: { template: "<div />" } },
      { path: "/chat", component: { template: "<div />" } },
    ],
  });
}

async function mountPage(payload: BootPayload, router = testRouter()): Promise<VueWrapper> {
  await router.push("/");
  await router.isReady();

  const pinia = createPinia();
  setActivePinia(pinia);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return mount(OverviewPage, {
    props: { boot: payload },
    global: {
      plugins: [pinia, router, [VueQueryPlugin, { queryClient }]],
    },
  });
}

describe("OverviewPage", () => {
  beforeEach(() => {
    mocks.apiQuery.mockReset();
    mocks.apiMutation.mockReset();
    mocks.navigate.mockReset();
  });

  it("renders a host-memory warning banner for warning and critical snapshots", async () => {
    const warning = await mountPage(
      boot({
        hostMemory: {
          level: "warning",
          availableBytes: 1200 * 1024 * 1024,
          totalBytes: 8192 * 1024 * 1024,
          swapTotalBytes: 0,
          swapFreeBytes: 0,
          thresholdBytes: 1536 * 1024 * 1024,
          sampledAt: NOW,
        },
      }),
    );
    const banner = warning.get("#host-memory-warning");
    expect(banner.attributes("role")).toBe("alert");
    expect(banner.text()).toContain("Host memory low");
    expect(banner.text()).toContain("1.2 GiB");
    expect(banner.text()).toContain("8.0 GiB");
    expect(banner.text()).toContain("1.5 GiB");

    const critical = await mountPage(
      boot({
        hostMemory: {
          level: "critical",
          availableBytes: 500 * 1024 * 1024,
          totalBytes: 8192 * 1024 * 1024,
          swapTotalBytes: 0,
          swapFreeBytes: 0,
          thresholdBytes: 768 * 1024 * 1024,
          sampledAt: NOW,
        },
      }),
    );
    expect(critical.get("#host-memory-warning").text()).toContain("Host memory critical");

    const ok = await mountPage(
      boot({
        hostMemory: {
          level: "ok",
          availableBytes: 4096 * 1024 * 1024,
          totalBytes: 8192 * 1024 * 1024,
          swapTotalBytes: 0,
          swapFreeBytes: 0,
          thresholdBytes: null,
          sampledAt: NOW,
        },
      }),
    );
    expect(ok.find("#host-memory-warning").exists()).toBe(false);
  });

  it("renders the header, featured chat, recent chats, attention, and projects", async () => {
    const wrapper = await mountPage(boot());

    expect(wrapper.get("h1").text()).toBe("Overview");
    expect(wrapper.findAll(".overview-stat__value").map((entry) => entry.text())).toEqual([
      "2",
      "1",
      "1",
      "1/2",
    ]);
    expect(wrapper.findAll(".overview-stat__label").map((entry) => entry.text())).toEqual([
      "chats working",
      "waiting approval",
      "failed · 7 days",
      "agents running",
    ]);
    expect(wrapper.find("#host-memory-warning").exists()).toBe(false);

    expect(wrapper.findAll(".chat-row")).toHaveLength(3);
    expect(wrapper.get(".chat-row--featured").text()).toContain("Ship the change");
    expect(wrapper.text()).toContain("2 waiting");
    expect(wrapper.text()).toContain("Retrying");
    expect(wrapper.text()).not.toContain("Fleet");
    expect(wrapper.text()).not.toContain("Agent processes");

    expect(wrapper.get("#overview-attention-title").text()).toBe("Needs attention");
    expect(wrapper.text()).toContain("Awaiting approval");
    expect(wrapper.text()).toContain("Failed · last 7 days");
    expect(wrapper.text()).toContain("Target agent offline");
    expect(wrapper.findAll("button").filter((button) => button.text() === "Approve")).toHaveLength(
      1,
    );

    expect(wrapper.get("#project-ledger-title").text()).toBe("Projects");
    expect(wrapper.text()).toContain("Project One");
    expect(wrapper.find("style").exists()).toBe(false);
    expect(mocks.apiQuery).not.toHaveBeenCalled();
  });

  it("filters the recent chats and keeps the featured row in the filter", async () => {
    const wrapper = await mountPage(boot());

    const waiting = wrapper
      .findAll(".segmented__item")
      .find((button) => button.text() === "Waiting");
    await waiting?.trigger("click");
    expect(wrapper.get(".chat-row--featured").text()).toContain("Needs input");
    expect(wrapper.text()).toContain("No other recent chats.");

    const working = wrapper
      .findAll(".segmented__item")
      .find((button) => button.text() === "Working");
    await working?.trigger("click");
    expect(wrapper.get(".chat-row--featured").text()).toContain("Ship the change");
    expect(wrapper.text()).toContain("Retry the build");

    const all = wrapper.findAll(".segmented__item").find((button) => button.text() === "All");
    await all?.trigger("click");
    expect(wrapper.findAll(".chat-row")).toHaveLength(3);
  });

  it("approves a pending handoff inline and refetches the overview", async () => {
    mocks.apiMutation.mockResolvedValue({ ok: true, decision: "approved" });
    mocks.apiQuery.mockResolvedValue(PROPS);
    const wrapper = await mountPage(boot());

    const approve = wrapper.findAll("button").find((button) => button.text() === "Approve");
    await approve?.trigger("click");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/handoffs/h1/decision", {
      form: {
        decision: "approved",
        approval_kind: "dispatch",
        return_to: "/",
      },
    });
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/overview");
  });

  it("renders the empty state with a dialog and no header action", async () => {
    const wrapper = await mountPage(
      boot({
        counts: {
          projects: 0,
          applications: 0,
          running: 0,
          starting: 0,
          stopped: 0,
          error: 0,
          handoffsWaiting: 0,
          handoffsTotal: 0,
        },
        projects: [],
        recentSessions: [],
        chatsActive: 0,
        attention: { pending: [], failed: [] },
      }),
    );

    expect(wrapper.text()).toContain("No projects yet");
    expect(wrapper.find(".overview-layout").exists()).toBe(false);
    expect(wrapper.find(".page-header__actions").exists()).toBe(false);
    expect(wrapper.find("#new-project").exists()).toBe(true);
  });

  it("creates a project from the shared dialog and full-loads the legacy detail", async () => {
    mocks.apiMutation.mockResolvedValue({
      ok: true,
      project: { id: "new-project", name: "Northbank" },
    });
    const wrapper = await mountPage(boot());

    await wrapper.get(".page-header__actions button").trigger("click");
    expect(wrapper.get("#new-project").attributes("open")).toBeDefined();

    await wrapper.get("#new-project-name").setValue("Northbank");
    await wrapper.get("#new-project form").trigger("submit");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/projects", {
      form: { name: "Northbank" },
    });
    expect(mocks.navigate).toHaveBeenCalledWith(
      "/projects/new-project?notice=Project+created.&tone=success",
    );
  });

  it("fetches current props when the document boot belongs to another route", async () => {
    mocks.apiQuery.mockResolvedValue(PROPS);
    const wrapper = await mountPage(boot({}, "projects"));

    expect(wrapper.text()).toContain("Loading overview…");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/overview");
    expect(wrapper.get("h1").text()).toBe("Overview");
    expect(wrapper.findAll(".overview-stat__value").map((entry) => entry.text())).toEqual([
      "2",
      "1",
      "1",
      "1/2",
    ]);
  });

  it("keeps project-detail links as client anchors", async () => {
    const wrapper = await mountPage(boot());
    const link = wrapper.get("a.table__primary");

    expect(link.attributes("href")).toBe("/projects/p");
  });

  it("renders Russian overview labels, plural counts, and memory formatting", async () => {
    await applyUiLocale("ru", "en");
    try {
      const wrapper = await mountPage(
        boot({
          hostMemory: {
            level: "warning",
            availableBytes: 1200 * 1024 * 1024,
            totalBytes: 8192 * 1024 * 1024,
            swapTotalBytes: 0,
            swapFreeBytes: 0,
            thresholdBytes: 1536 * 1024 * 1024,
            sampledAt: NOW,
          },
        }),
      );
      expect(wrapper.get("h1").text()).toBe("Обзор");
      expect(wrapper.findAll(".overview-stat__label").map((entry) => entry.text())).toEqual([
        "в работе",
        "на подтверждении",
        "с ошибкой · 7 дней",
        "запущено",
      ]);
      expect(wrapper.text()).toContain("1 проект");
      expect(wrapper.text()).toContain("2 чата");
      expect(wrapper.text()).toContain("2 приложения");
      expect(wrapper.text()).toContain("1,2 GiB");
      expect(wrapper.get("#host-memory-warning").text()).toContain("Мало памяти на хосте");
    } finally {
      await applyUiLocale("en", "en");
    }
  });
});
