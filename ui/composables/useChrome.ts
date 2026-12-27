import type { Router } from "vue-router";
import { matchPage, type RouteId, routeKey } from "../../src/shared/routes.js";
import { translate } from "../i18n/index.js";
import { useChatUiStore } from "../stores/chat-ui.js";
import { useChromeStore } from "../stores/chrome.js";
import { useShellStore } from "../stores/shell.js";
import {
  installSwipeNavigation,
  resolveSwipeAction,
  type SwipeDirection,
  type SwipePage,
} from "../swipe-navigation.js";

export { announce } from "../announce.js";

const ROUTE_LABEL_KEYS: Readonly<Record<RouteId, string>> = {
  overview: "route.overview.label",
  projects: "route.projects.label",
  project: "route.project.label",
  handoffs: "route.handoffs.label",
  ssh: "route.ssh.label",
  "settings-global": "route.settings.label",
  "settings-project": "route.settings.label",
  "settings-app": "route.settings.label",
  "skills-global": "route.skills.label",
  "skills-project": "route.skills.label",
  "skills-app": "route.skills.label",
  "skills-new": "route.newSkill.label",
  "skills-detail": "route.skill.label",
  app: "route.app.label",
  terminal: "route.terminal.label",
  chat: "route.chat.label",
  local: "route.local.label",
  login: "route.login.label",
  "not-found": "route.notFound.label",
};

interface FocusDestination {
  readonly path?: string;
  readonly meta?: { readonly workspace?: unknown };
}

function isWorkspaceDestination(destination: FocusDestination | undefined): boolean {
  if (destination === undefined) {
    return false;
  }
  if (destination.meta?.workspace === "chat" || destination.meta?.workspace === "terminal") {
    return true;
  }
  if (destination.path === undefined) {
    return false;
  }
  const match = matchPage(destination.path);
  return match?.id === "chat" || match?.id === "local" || match?.id === "terminal";
}

/**
 * Move keyboard focus to the client-owned main landmark. Normal routes reset `.page`; workspace
 * routes own their scroll container and keep it untouched.
 */
export function focusMain(destination?: FocusDestination): void {
  const main = document.getElementById("main");
  if (main !== null) {
    main.focus({ preventScroll: true });
  }
  if (isWorkspaceDestination(destination)) {
    return;
  }
  const scrollContainer = document.querySelector<HTMLElement>(".page");
  if (scrollContainer !== null) {
    scrollContainer.scrollTop = 0;
  }
}

function queryForRouteKey(query: Record<string, unknown>): Record<string, string | null> {
  const normalized: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      const last = value[value.length - 1];
      normalized[key] = typeof last === "string" ? last : null;
    } else if (typeof value === "string" || value === null) {
      normalized[key] = value;
    }
  }
  return normalized;
}

/**
 * Install route title/identity updates, focus, drawer behavior, and the visibility refresh.
 *
 * Chrome data itself is owned by pages through `usePageChrome`; this hook only advances the route
 * identity and the provisional title so a same-title navigation can still be announced when the
 * page response lands.
 */
export function installChrome(router: Router): () => void {
  const chromeStore = useChromeStore();
  const shellStore = useShellStore();
  const chatUi = useChatUiStore();
  let initial = true;

  function applySwipe(direction: SwipeDirection): void {
    const match = matchPage(router.currentRoute.value.path);
    const page: SwipePage =
      match?.id === "login"
        ? "login"
        : (match?.id === "chat" || match?.id === "local") &&
            document.getElementById("chat-shell") !== null
          ? "chat"
          : "other";
    const action = resolveSwipeAction(direction, {
      page,
      viewportWidth: window.innerWidth,
      globalOpen: shellStore.open,
      sessionsOpen: chatUi.sessionsOpen,
      contextOpen: chatUi.contextOpen,
    });
    switch (action) {
      case "open-global":
        chatUi.setSessionsOpen(false);
        chatUi.setContextOpen(false);
        chatUi.setQueueOpen(false);
        shellStore.openDrawer();
        break;
      case "close-global":
        shellStore.close(true);
        break;
      case "open-sessions":
        chatUi.setSessionsOpen(true);
        break;
      case "close-sessions":
        chatUi.setSessionsOpen(false);
        break;
      case "open-context":
        chatUi.setContextOpen(true);
        break;
      case "close-context":
        chatUi.setContextOpen(false);
        break;
      case null:
        break;
    }
  }

  const swipe = installSwipeNavigation(applySwipe);

  router.afterEach((to) => {
    swipe.reset();
    if (initial) {
      initial = false;
      return;
    }
    const match = matchPage(to.path);
    if (match !== undefined) {
      chromeStore.setProvisionalTitle(translate(ROUTE_LABEL_KEYS[match.id]));
      chromeStore.setRouteKey(
        routeKey(match.id, match.params, queryForRouteKey(to.query as Record<string, unknown>)),
      );
    }
    shellStore.close(false);
    focusMain(to);
  });

  const cleanupShell = shellStore.install();

  const onVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") {
      return;
    }
    const entry = chromeStore.primaryRefresh;
    if (entry === undefined || entry.isFetching() || chromeStore.visibilityRefreshing) {
      return;
    }
    chromeStore.visibilityRefreshing = true;
    void entry
      .refresh()
      .catch(() => undefined)
      .finally(() => {
        chromeStore.visibilityRefreshing = false;
      });
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return () => {
    swipe.dispose();
    cleanupShell();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
