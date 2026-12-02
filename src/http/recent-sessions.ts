import {
  listSessionStatusesForList,
  listSessionsBounded,
  type OpencodeSession,
  type OpencodeSessionStatus,
  type OpencodeSessionStatusMap,
} from "../opencode/client.js";
import type { RegisteredApp } from "../registry/index.js";
import { operatorProjects, type ProjectView, type SiteModel } from "./dashboard.js";
import { type PendingPromptsApp, type PendingPromptsRead, readPendingPrompts } from "./prompts.js";
import type { RuntimeState } from "./ui.js";

const DEFAULT_TTL_MS = 30_000;
const DEFAULT_STALE_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 1_500;
const DEFAULT_MAX_SESSIONS = 10;

type SessionStatus = "idle" | "busy" | "retry";

export interface OverviewChatSessionProps {
  readonly id: string;
  readonly appId: string;
  readonly appKey: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly runtime: RuntimeState;
  readonly status: SessionStatus;
  readonly waitingCount: number;
  readonly chatHref: string;
}

export interface OverviewChats {
  readonly recentSessions: readonly OverviewChatSessionProps[];
  readonly chatsActive: number;
}

export interface RecentSessionsManager {
  endpointFor(appId: string): string | undefined;
}

export interface RecentSessionsPromptSource {
  shouldSuppressQuestion(appId: string, sessionId: string): Promise<boolean>;
}

export interface RecentSessionsClients {
  listSessions: (endpoint: string) => Promise<OpencodeSession[]>;
  listStatuses: (endpoint: string) => Promise<OpencodeSessionStatusMap>;
  readPrompts: (found: PendingPromptsApp, endpoint: string) => Promise<PendingPromptsRead>;
}

export interface RecentSessionsOptions {
  readonly manager?: RecentSessionsManager;
  readonly dispatcher?: RecentSessionsPromptSource;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly staleMs?: number;
  readonly timeoutMs?: number;
  readonly maxSessions?: number;
  readonly clients?: RecentSessionsClients;
}

interface ServiceApp {
  readonly project: ProjectView;
  readonly app: RegisteredApp;
}

interface AppSession {
  readonly id: string;
  readonly appId: string;
  readonly appKey: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly updatedAtMs: number;
  readonly status: SessionStatus;
  readonly waitingCount: number;
}

interface CacheEntry {
  readonly at: number;
  readonly items: readonly AppSession[];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function sessionTime(session: OpencodeSession): number | undefined {
  const updated = session.time?.updated;
  const created = session.time?.created;
  const value = typeof updated === "number" ? updated : created;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function sessionTitle(session: OpencodeSession): string {
  const title = session.title?.trim() ?? "";
  return title.length > 0 ? title : session.id.slice(0, 8);
}

function sessionStatus(status: OpencodeSessionStatus | undefined): SessionStatus {
  if (status?.type === "busy") return "busy";
  if (status?.type === "retry") return "retry";
  return "idle";
}

function sessionParent(session: OpencodeSession): string | undefined {
  const parent = session.parentID;
  return typeof parent === "string" && parent.length > 0 ? parent : undefined;
}

function chatHref(projectId: string, appKey: string, sessionId: string): string {
  return `/chat?app=${encodeURIComponent(appKey)}&project=${encodeURIComponent(
    projectId,
  )}&session=${encodeURIComponent(sessionId)}`;
}

function promptKeysBySession(prompts: PendingPromptsRead): Map<string, Set<string>> {
  const bySession = new Map<string, Set<string>>();
  for (const item of [...prompts.questions, ...prompts.permissions]) {
    if (typeof item.sessionID !== "string" || item.sessionID.length === 0) continue;
    const key = item.key.length > 0 ? item.key : `${item.source}:${item.id}`;
    let keys = bySession.get(item.sessionID);
    if (keys === undefined) {
      keys = new Set<string>();
      bySession.set(item.sessionID, keys);
    }
    keys.add(key);
  }
  return bySession;
}

function collectAppSessions(
  found: ServiceApp,
  sessions: readonly OpencodeSession[],
  statuses: OpencodeSessionStatusMap,
  prompts: PendingPromptsRead,
): AppSession[] {
  const nodes = new Map<string, OpencodeSession>();
  for (const session of sessions) {
    if (typeof session.id === "string" && session.id.length > 0) {
      nodes.set(session.id, session);
    }
  }
  const childrenByParent = new Map<string, string[]>();
  for (const session of nodes.values()) {
    const parent = sessionParent(session);
    if (parent === undefined || !nodes.has(parent)) continue;
    const children = childrenByParent.get(parent) ?? [];
    children.push(session.id);
    childrenByParent.set(parent, children);
  }
  const keysBySession = promptKeysBySession(prompts);

  const subtreeIds = (root: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [root];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      for (const child of childrenByParent.get(id) ?? []) stack.push(child);
    }
    return seen;
  };

  const items: AppSession[] = [];
  for (const session of nodes.values()) {
    const parent = sessionParent(session);
    if (parent !== undefined && nodes.has(parent)) continue;
    const updatedAtMs = sessionTime(session);
    if (updatedAtMs === undefined) continue;
    let waitingCount = 0;
    for (const member of subtreeIds(session.id)) {
      waitingCount += keysBySession.get(member)?.size ?? 0;
    }
    items.push({
      id: session.id,
      appId: found.app.id,
      appKey: found.app.appKey,
      projectId: found.project.id,
      projectName: found.project.name,
      title: sessionTitle(session),
      updatedAt: new Date(updatedAtMs).toISOString(),
      updatedAtMs,
      status: sessionStatus(statuses[session.id]),
      waitingCount,
    });
  }
  return items;
}

export function createRecentSessionsService(options: RecentSessionsOptions = {}) {
  const manager = options.manager;
  const dispatcher = options.dispatcher;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;

  const clients: RecentSessionsClients = options.clients ?? {
    listSessions: (endpoint) => listSessionsBounded(endpoint, { timeoutMs }),
    listStatuses: (endpoint) => listSessionStatusesForList(endpoint),
    readPrompts: (found, endpoint) =>
      readPendingPrompts(found, endpoint, {
        timeoutMs,
        ...(dispatcher === undefined
          ? {}
          : {
              shouldSuppressQuestion: (appId: string, sessionId: string) =>
                dispatcher.shouldSuppressQuestion(appId, sessionId),
            }),
      }),
  };

  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<readonly AppSession[] | undefined>>();

  async function collect(
    found: ServiceApp,
    endpoint: string,
  ): Promise<readonly AppSession[] | undefined> {
    const result = await withTimeout(
      (async () => {
        const [sessions, statuses, prompts] = await Promise.allSettled([
          clients.listSessions(endpoint),
          clients.listStatuses(endpoint),
          clients.readPrompts(found, endpoint),
        ]);
        return { sessions, statuses, prompts };
      })(),
      timeoutMs + 250,
    );
    if (result === undefined) return undefined;
    if (result.sessions.status !== "fulfilled") return undefined;
    if (result.statuses.status !== "fulfilled") return undefined;
    if (result.prompts.status !== "fulfilled") return undefined;
    if (result.prompts.value.failed === 4) return undefined;
    return collectAppSessions(
      found,
      result.sessions.value,
      result.statuses.value,
      result.prompts.value,
    );
  }

  async function loadApp(
    found: ServiceApp,
    endpoint: string,
  ): Promise<readonly AppSession[] | undefined> {
    const key = `${found.app.id}|${endpoint}`;
    const cached = cache.get(key);
    if (cached !== undefined && now() - cached.at < ttlMs) return cached.items;
    const pending = inflight.get(key);
    if (pending !== undefined) return pending;
    const loading = collect(found, endpoint)
      .then((items) => {
        if (items !== undefined) cache.set(key, { at: now(), items });
        return items;
      })
      .catch(() => undefined)
      .finally(() => inflight.delete(key));
    inflight.set(key, loading);
    const items = await loading;
    if (items !== undefined) return items;
    if (cached !== undefined && now() - cached.at <= staleMs) return cached.items;
    return undefined;
  }

  async function load(site: SiteModel): Promise<OverviewChats> {
    if (manager === undefined) return { recentSessions: [], chatsActive: 0 };
    const current = now();
    for (const [key, entry] of cache) {
      if (current - entry.at > staleMs && !inflight.has(key)) cache.delete(key);
    }
    const apps: Array<{ found: ServiceApp; endpoint: string }> = [];
    for (const project of operatorProjects(site)) {
      if (project.deleting) continue;
      for (const app of project.apps) {
        if (app.deleting) continue;
        if ((site.runtime.get(app.id) ?? "stopped") !== "running") continue;
        const endpoint = manager.endpointFor(app.id);
        if (endpoint === undefined) continue;
        apps.push({ found: { project, app }, endpoint });
      }
    }
    const settled = await Promise.allSettled(
      apps.map(({ found, endpoint }) => loadApp(found, endpoint)),
    );
    const merged: AppSession[] = [];
    for (const result of settled) {
      if (result.status === "fulfilled" && result.value !== undefined) {
        merged.push(...result.value);
      }
    }
    let chatsActive = 0;
    for (const item of merged) {
      if (item.status === "busy" || item.status === "retry") chatsActive += 1;
    }
    merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
    return {
      chatsActive,
      recentSessions: merged.slice(0, maxSessions).map((item) => ({
        id: item.id,
        appId: item.appId,
        appKey: item.appKey,
        projectId: item.projectId,
        projectName: item.projectName,
        title: item.title,
        updatedAt: item.updatedAt,
        runtime: (site.runtime.get(item.appId) ?? "stopped") as RuntimeState,
        status: item.status,
        waitingCount: item.waitingCount,
        chatHref: chatHref(item.projectId, item.appKey, item.id),
      })),
    };
  }

  return { load };
}
