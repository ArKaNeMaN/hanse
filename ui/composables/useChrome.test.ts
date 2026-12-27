import { flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { routeKey } from "../../src/shared/routes.js";
import type { ChromeData } from "../boot.js";
import { useChatUiStore } from "../stores/chat-ui.js";
import { useChromeStore } from "../stores/chrome.js";
import { useShellStore } from "../stores/shell.js";
import { focusMain, installChrome } from "./useChrome.js";

const CHROME: ChromeData = {
  title: "Projects",
  active: "projects",
  breadcrumb: [{ label: "Projects" }],
  projects: [],
  masterHref: "/chat?app=master&project=hanse-master",
  pendingCount: 0,
  sshPendingCount: 0,
};

function shell(): void {
  document.body.innerHTML = `
    <div id="shell" data-nav="open" data-nav-id="none">
      <button data-nav-toggle aria-expanded="true" aria-label="Close navigation"></button>
      <aside id="sidebar"><a class="nav-item" href="/projects">Projects</a></aside>
      <div data-nav-close></div>
    </div>
    <div id="route-announcer"></div>
    <main id="main" tabindex="-1"><div class="page"></div></main>
  `;
}

function fireTouchPointer(
  type: string,
  target: EventTarget,
  options: { id?: number; x: number; y: number },
): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: options.x,
    clientY: options.y,
  });
  Object.defineProperties(event, {
    pointerId: { configurable: true, value: options.id ?? 1 },
    pointerType: { configurable: true, value: "touch" },
    isPrimary: { configurable: true, value: true },
  });
  target.dispatchEvent(event);
}

function swipeTouch(target: EventTarget, startX: number, endX: number, y = 300): void {
  fireTouchPointer("pointerdown", target, { x: startX, y });
  fireTouchPointer("pointermove", target, { x: (startX + endX) / 2, y });
  fireTouchPointer("pointermove", target, { x: endX, y });
  fireTouchPointer("pointerup", target, { x: endX, y });
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

describe("installChrome", () => {
  const fetchMock = vi.fn<typeof fetch>();
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    shell();
    setActivePinia(createPinia());
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.unstubAllGlobals();
    setViewportWidth(1024);
    document.body.innerHTML = "";
  });

  it("does not fetch chrome for the initial route resolution", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/projects", component: { template: "<div />" } },
        { path: "/handoffs", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);

    await router.push("/projects");
    await flushPromises();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("advances the route key, sets a provisional title, focuses main, resets scroll, and closes the drawer", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/projects", component: { template: "<div />" } },
        { path: "/handoffs", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();

    const page = document.querySelector<HTMLElement>(".page");
    if (page !== null) {
      page.scrollTop = 240;
    }

    await router.push("/handoffs");
    await flushPromises();

    const store = useChromeStore();
    expect(store.currentRouteKey).toBe(routeKey("handoffs", {}, {}));
    expect(document.title).toBe("Handoffs - hanse");
    expect(document.activeElement?.id).toBe("main");
    expect(page?.scrollTop).toBe(0);
    expect(document.getElementById("shell")?.dataset.nav).toBe("closed");
    expect(document.querySelector("[data-nav-toggle]")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes the route key with the shared canonical form", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/chat", component: { template: "<div />" } },
        { path: "/projects", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();

    await router.push("/chat?session=s1&legacy=1&app=a&project=p");
    await flushPromises();

    expect(useChromeStore().currentRouteKey).toBe(
      routeKey("chat", {}, { app: "a", project: "p", legacy: "1" }),
    );
  });

  it("does not reset .page scroll for a workspace route", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/projects", component: { template: "<div />" } },
        { path: "/chat", component: { template: "<div />" }, meta: { workspace: "chat" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();

    const page = document.querySelector<HTMLElement>(".page");
    if (page !== null) {
      page.scrollTop = 240;
    }

    await router.push("/chat?app=web&project=p");
    await flushPromises();

    expect(page?.scrollTop).toBe(240);
    expect(document.activeElement?.id).toBe("main");
  });

  it("closes the drawer through the shell controls and Escape", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/projects", component: { template: "<div />" } }],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();
    const shellStore = useShellStore();

    document.querySelector<HTMLElement>("[data-nav-toggle]")?.click();
    expect(shellStore.open).toBe(true);
    expect(document.getElementById("shell")?.dataset.nav).toBe("open");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(shellStore.open).toBe(false);
    expect(document.getElementById("shell")?.dataset.nav).toBe("closed");
  });

  it("refreshes the registered primary query on visibility and skips while fetching", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/projects", component: { template: "<div />" } }],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();

    const store = useChromeStore();
    let fetching = false;
    let resolveRefresh: (() => void) | undefined;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    store.registerPrimaryRefresh({
      token: Symbol("primary"),
      isFetching: () => fetching,
      refresh,
    });

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(store.visibilityRefreshing).toBe(true);

    fetching = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();
    expect(refresh).toHaveBeenCalledTimes(1);

    fetching = false;
    resolveRefresh?.();
    await flushPromises();
    expect(store.visibilityRefreshing).toBe(false);
  });

  it("does not refresh on a window focus event", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/projects", component: { template: "<div />" } }],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();

    const refresh = vi.fn(async () => undefined);
    useChromeStore().registerPrimaryRefresh({
      token: Symbol("primary"),
      isFetching: () => false,
      refresh,
    });

    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("announces a same-title navigation through setChrome", () => {
    const store = useChromeStore();
    store.initialize({
      route: { id: "projects", params: {} },
      props: {},
      chrome: CHROME,
      routeKey: routeKey("projects", {}, {}),
      topbar: { ideHref: "/ide/" },
    });

    const nextKey = routeKey("projects", {}, { q: "next" });
    store.setRouteKey(nextKey);
    store.setChrome(CHROME, nextKey);

    expect(document.title).toBe("Projects - hanse");
    expect(document.getElementById("route-announcer")?.textContent).toBe("Projects");
  });

  it("does not re-announce the same route and title", () => {
    const store = useChromeStore();
    const key = routeKey("projects", {}, {});
    store.initialize({
      route: { id: "projects", params: {} },
      props: {},
      chrome: CHROME,
      routeKey: key,
      topbar: { ideHref: "/ide/" },
    });
    const announcer = document.getElementById("route-announcer");
    if (announcer !== null) {
      announcer.textContent = "";
    }

    store.setChrome(CHROME, key);

    expect(announcer?.textContent).toBe("");
  });

  it("treats /local as a chat workspace route", async () => {
    setViewportWidth(390);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/projects", component: { template: "<div />" } },
        { path: "/local", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();
    const page = document.querySelector<HTMLElement>(".page");
    if (page !== null) page.scrollTop = 220;

    await router.push("/local?target=lt_a");
    await flushPromises();
    expect(page?.scrollTop).toBe(220);
    expect(useChromeStore().currentRouteKey).toBe(routeKey("local", {}, { target: "lt_a" }));

    const chatShell = document.createElement("div");
    chatShell.id = "chat-shell";
    document.body.append(chatShell);
    const chatUi = useChatUiStore();
    swipeTouch(chatShell, 260, 170);
    expect(chatUi.contextOpen).toBe(true);
    chatUi.setContextOpen(false);
    swipeTouch(chatShell, 60, 150);
    expect(chatUi.sessionsOpen).toBe(true);
  });

  it("keeps normal routes resetting .page and workspace routes untouched", () => {
    const page = document.querySelector<HTMLElement>(".page");
    if (page !== null) {
      page.scrollTop = 120;
    }
    focusMain({ path: "/projects" });
    expect(page?.scrollTop).toBe(0);
    if (page !== null) {
      page.scrollTop = 120;
    }
    focusMain({ path: "/chat" });
    expect(page?.scrollTop).toBe(120);
  });

  it("swipes chat drawers and opens the global sidebar after sessions, closing chat panels", async () => {
    setViewportWidth(390);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/chat", component: { template: "<div />" } },
        { path: "/projects", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/chat?app=alpha&project=e2e-project-one");
    await flushPromises();
    const chatShell = document.createElement("div");
    chatShell.id = "chat-shell";
    document.body.append(chatShell);

    const chatUi = useChatUiStore();
    const shellStore = useShellStore();

    swipeTouch(chatShell, 260, 170);
    expect(chatUi.contextOpen).toBe(true);
    expect(chatUi.sessionsOpen).toBe(false);

    swipeTouch(chatShell, 240, 320);
    expect(chatUi.contextOpen).toBe(false);

    swipeTouch(chatShell, 60, 150);
    expect(chatUi.sessionsOpen).toBe(true);

    chatUi.contextOpen = true;
    chatUi.queueOpen = true;
    swipeTouch(chatShell, 300, 360);
    expect(chatUi.sessionsOpen).toBe(false);
    expect(chatUi.contextOpen).toBe(false);
    expect(chatUi.queueOpen).toBe(false);
    expect(shellStore.open).toBe(true);
    expect(document.getElementById("shell")?.dataset.nav).toBe("open");

    swipeTouch(chatShell, 200, 120);
    expect(shellStore.open).toBe(false);
    expect(document.getElementById("shell")?.dataset.nav).toBe("closed");
  });

  it("uses the live route and chat shell for page detection", async () => {
    setViewportWidth(390);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/chat", component: { template: "<div />" } },
        { path: "/projects", component: { template: "<div />" } },
        { path: "/login", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/chat?app=alpha&project=e2e-project-one");
    await flushPromises();
    const target = document.getElementById("main") ?? document.body;
    const shellStore = useShellStore();
    const chatUi = useChatUiStore();

    // Chat route without #chat-shell follows non-chat behavior: the first right swipe opens global.
    swipeTouch(target, 60, 150);
    expect(shellStore.open).toBe(true);
    expect(chatUi.sessionsOpen).toBe(false);
    shellStore.close(false);

    const chatShell = document.createElement("div");
    chatShell.id = "chat-shell";
    document.body.append(chatShell);
    await router.push("/login");
    await flushPromises();
    swipeTouch(target, 60, 150);
    expect(shellStore.open).toBe(false);
    expect(chatUi.sessionsOpen).toBe(false);
    expect(chatUi.contextOpen).toBe(false);

    await router.push("/projects");
    await flushPromises();
    swipeTouch(target, 60, 150);
    expect(shellStore.open).toBe(true);
    swipeTouch(target, 200, 120);
    expect(shellStore.open).toBe(false);
  });

  it("resets an in-progress swipe on route changes and removes listeners on cleanup", async () => {
    setViewportWidth(390);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/projects", component: { template: "<div />" } },
        { path: "/handoffs", component: { template: "<div />" } },
      ],
    });
    cleanup = installChrome(router);
    await router.push("/projects");
    await flushPromises();
    const target = document.getElementById("main") ?? document.body;
    const shellStore = useShellStore();

    fireTouchPointer("pointerdown", target, { x: 100, y: 300 });
    fireTouchPointer("pointermove", target, { x: 180, y: 300 });
    await router.push("/handoffs");
    await flushPromises();
    fireTouchPointer("pointerup", target, { x: 180, y: 300 });
    expect(shellStore.open).toBe(false);

    cleanup();
    cleanup = undefined;
    swipeTouch(target, 60, 150);
    expect(shellStore.open).toBe(false);
  });
});
