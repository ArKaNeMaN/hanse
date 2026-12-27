/**
 * `route.query` is the single source of truth for the chat workspace identity.
 *
 * Managed chat uses `app`/`project`; local targets use `target`. Both share `session`. The
 * composable has exactly one watcher, applies the route identity to the session store, and every
 * user action goes through the router (`replace` for a session, `push` for an app/target switch).
 */

import { type ComputedRef, computed, type Ref, ref, watch } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { buildSessionTree, firstRootId } from "../../assets/chat-core.js";
import { type ChatSessionSummary, useChatSessionStore } from "../stores/chat-session.js";

export interface NormalizedChatQuery {
  readonly app: string;
  readonly project: string;
  readonly session: string | null;
  readonly target?: string;
}

export interface NormalizedLocalQuery {
  readonly target: string;
  readonly session: string | null;
}

export interface ChatRouteStateOptions {
  /** Background draft flush hook; Stage 4A owns the composer. */
  readonly onBeforeSessionChange?: (previous: string | null, next: string) => void;
  readonly onBeforeAppSwitch?: () => void;
}

export interface ChatRouteState {
  readonly kind: Ref<"app" | "local">;
  readonly app: Ref<string>;
  readonly project: Ref<string>;
  readonly target: Ref<string>;
  readonly session: Ref<string | null>;
  readonly generation: Ref<number>;
  readonly pendingSession: Ref<string | null>;
  readonly workspaceKey: ComputedRef<string>;
  readonly scopeQuery: ComputedRef<string>;
  selectSession(sessionID: string): void;
  switchApp(appKey: string, projectId: string): void;
  switchTarget(targetId: string): void;
  canonicalize(
    sessions: readonly ChatSessionSummary[],
    options?: { readonly unavailable?: boolean; readonly stopped?: boolean },
  ): string | null;
}

function stringValue(query: Record<string, unknown>, key: string): string {
  const raw = query[key];
  return typeof raw === "string" ? raw.trim() : "";
}

/** String-only normalization: arrays, blanks, and unknown keys are dropped. */
export function normalizeChatQuery(query: Record<string, unknown>): NormalizedChatQuery {
  const session = stringValue(query, "session");
  const target = stringValue(query, "target");
  return {
    app: stringValue(query, "app"),
    project: stringValue(query, "project"),
    session: session.length > 0 ? session : null,
    ...(target.length > 0 ? { target } : {}),
  };
}

/** Local target route normalization (`target` + `session` only). */
export function normalizeLocalQuery(query: Record<string, unknown>): NormalizedLocalQuery {
  const session = stringValue(query, "session");
  return {
    target: stringValue(query, "target"),
    session: session.length > 0 ? session : null,
  };
}

export function useChatRouteState(
  router: Router,
  route: RouteLocationNormalizedLoaded,
  options: ChatRouteStateOptions = {},
): ChatRouteState {
  const sessions = useChatSessionStore();
  const initialLocal = route.name === "local";
  const initial = initialLocal
    ? normalizeLocalQuery(route.query as Record<string, unknown>)
    : normalizeChatQuery(route.query as Record<string, unknown>);
  const kind = ref<"app" | "local">(initialLocal ? "local" : "app");
  const app = ref(initialLocal ? "" : (initial as NormalizedChatQuery).app);
  const project = ref(initialLocal ? "" : (initial as NormalizedChatQuery).project);
  const target = ref(initialLocal ? (initial as NormalizedLocalQuery).target : "");
  const session = ref<string | null>(initial.session);
  const generation = ref(0);
  const pendingSession = ref<string | null>(null);
  const workspaceKey = computed(() =>
    kind.value === "local" ? `local:${target.value}` : `${app.value}:${project.value}`,
  );
  const scopeQuery = computed(() => {
    if (kind.value === "local") return "";
    return project.value.length === 0 ? "" : `?project=${encodeURIComponent(project.value)}`;
  });

  // The one watcher: query -> refs + store mirror. No guard flags suppress re-application.
  watch(
    () =>
      [
        route.name,
        route.query.app,
        route.query.project,
        route.query.target,
        route.query.session,
      ] as const,
    () => {
      const local = route.name === "local";
      const next = local
        ? normalizeLocalQuery(route.query as Record<string, unknown>)
        : normalizeChatQuery(route.query as Record<string, unknown>);
      kind.value = local ? "local" : "app";
      if (local) {
        app.value = "";
        project.value = "";
        target.value = (next as NormalizedLocalQuery).target;
      } else {
        const managed = next as NormalizedChatQuery;
        app.value = managed.app;
        project.value = managed.project;
        target.value = "";
      }
      session.value = next.session;
      generation.value += 1;
      sessions.setActive(next.session);
      if (pendingSession.value === next.session) {
        pendingSession.value = null;
      }
    },
    { immediate: true, flush: "sync" },
  );

  function selectSession(sessionID: string): void {
    const next = sessionID.trim();
    if (next.length === 0) {
      return;
    }
    if (next === session.value && pendingSession.value === null) {
      return;
    }
    generation.value += 1;
    sessions.bumpSelection();
    pendingSession.value = next;
    sessions.setActive(next);
    options.onBeforeSessionChange?.(session.value, next);
    void router.replace({ query: { ...route.query, session: next } });
  }

  function switchApp(appKey: string, projectId: string): void {
    const nextApp = appKey.trim();
    if (nextApp.length === 0) {
      return;
    }
    generation.value += 1;
    pendingSession.value = null;
    sessions.clear();
    options.onBeforeAppSwitch?.();
    const nextProject = projectId.trim();
    void router.push({
      name: "chat",
      query: nextProject.length === 0 ? { app: nextApp } : { app: nextApp, project: nextProject },
    });
  }

  function switchTarget(targetId: string): void {
    const nextTarget = targetId.trim();
    if (nextTarget.length === 0 || nextTarget === target.value) {
      return;
    }
    generation.value += 1;
    pendingSession.value = null;
    sessions.clear();
    options.onBeforeAppSwitch?.();
    // A session id belongs to one target; switching targets clears it.
    void router.push({ name: "local", query: { target: nextTarget } });
  }

  function canonicalize(
    list: readonly ChatSessionSummary[],
    canonicalOptions: { readonly unavailable?: boolean; readonly stopped?: boolean } = {},
  ): string | null {
    // Preserve the requested deep link when sessions are unreadable, the agent is stopped/error,
    // or the list is empty; do not invent a session.
    if (canonicalOptions.unavailable === true || canonicalOptions.stopped === true) {
      return null;
    }
    if (list.length === 0) {
      return null;
    }
    const requested = session.value;
    if (requested !== null && list.some((entry) => entry.id === requested)) {
      return null;
    }
    const tree = buildSessionTree(list);
    const first = firstRootId(tree) ?? list[0]?.id ?? null;
    if (first === null || first === requested) {
      return null;
    }
    void router.replace({ query: { ...route.query, session: first } });
    return first;
  }

  return {
    kind,
    app,
    project,
    target,
    session,
    generation,
    pendingSession,
    workspaceKey,
    scopeQuery,
    selectSession,
    switchApp,
    switchTarget,
    canonicalize,
  };
}
