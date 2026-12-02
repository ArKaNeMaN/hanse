import { describe, expect, it } from "vitest";
import type { SiteModel } from "../src/http/dashboard.js";
import type { PendingPromptsRead } from "../src/http/prompts.js";
import {
  createRecentSessionsService,
  type RecentSessionsClients,
} from "../src/http/recent-sessions.js";
import type { OpencodeSession, OpencodeSessionStatusMap } from "../src/opencode/client.js";

interface AppSpec {
  readonly project?: { id: string; name: string; builtin?: boolean; deleting?: boolean };
  readonly appKey: string;
  readonly running?: boolean;
  readonly endpoint?: string;
  readonly deleting?: boolean;
}

function site(apps: readonly AppSpec[]): SiteModel {
  const projects = new Map<string, Record<string, unknown>>();
  const runtime = new Map<string, "running" | "stopped">();
  for (const spec of apps) {
    const project = spec.project ?? { id: "p", name: "Project" };
    const projectId = project.id;
    const appId = `${projectId}:${spec.appKey}`;
    const existing = projects.get(projectId) ?? {
      id: projectId,
      name: project.name,
      rootPath: `/workspace/${projectId}`,
      workspaceRoot: "/workspace",
      deleting: project.deleting === true,
      builtin: project.builtin === true,
      apps: [],
      handoffs: [],
    };
    (existing.apps as unknown[]).push({
      id: appId,
      appKey: spec.appKey,
      path: `apps/${spec.appKey}`,
      deleting: spec.deleting === true,
    });
    projects.set(projectId, existing);
    runtime.set(appId, spec.running === false ? "stopped" : "running");
  }
  return {
    projects: [...projects.values()],
    runtime,
    apps: new Map(),
    process: new Map(),
    pendingRestart: new Map(),
    pendingRestartReasons: new Map(),
    pendingCount: 0,
    sshPendingCount: 0,
    sshPendingByApp: new Map(),
    sshHostsByApp: new Map(),
    startingCount: 0,
    runningCount: 0,
    errorCount: 0,
    stoppedCount: 0,
    appCount: apps.length,
    handoffCount: 0,
  } as unknown as SiteModel;
}

function sess(id: string, updated: number, parentID?: string): OpencodeSession {
  return { id, title: `Session ${id}`, parentID, time: { created: updated, updated } };
}

function prompts(
  questions: ReadonlyArray<{ sessionID: string; key: string }> = [],
  permissions: ReadonlyArray<{ sessionID: string; key: string }> = [],
  failed = 0,
): PendingPromptsRead {
  return {
    questions: questions.map((item) => ({
      key: item.key,
      id: item.key,
      sessionID: item.sessionID,
      source: "v1",
      questions: [],
      tooLarge: false,
    })),
    permissions: permissions.map((item) => ({
      key: item.key,
      id: item.key,
      sessionID: item.sessionID,
      source: "v1",
      permission: "read",
      patterns: [],
      metadata: {},
      always: [],
    })),
    truncated: false,
    failed,
    warnings: failed === 0 ? [] : [`${failed} sources unavailable`],
  } as unknown as PendingPromptsRead;
}

function clients(overrides: Partial<RecentSessionsClients> = {}): RecentSessionsClients {
  return {
    listSessions: async () => [],
    listStatuses: async () => ({}),
    readPrompts: async () => prompts(),
    ...overrides,
  };
}

function service(input: {
  apps: readonly AppSpec[];
  sessions: Record<string, readonly OpencodeSession[]>;
  statuses?: OpencodeSessionStatusMap;
  prompts?: PendingPromptsRead;
  clients?: Partial<RecentSessionsClients>;
  now?: () => number;
}) {
  const endpoints = new Map(
    input.apps.map((app) => [
      `${(app.project ?? { id: "p" }).id}:${app.appKey}`,
      app.endpoint ?? `http://${app.appKey}`,
    ]),
  );
  return createRecentSessionsService({
    manager: { endpointFor: (appId) => endpoints.get(appId) },
    clients: clients({
      listSessions: async (endpoint) => input.sessions[endpoint.replace("http://", "")] ?? [],
      listStatuses: async () => input.statuses ?? {},
      readPrompts: async () => input.prompts ?? prompts(),
      ...input.clients,
    }),
    ...(input.now === undefined ? {} : { now: input.now }),
    timeoutMs: 40,
  });
}

describe("recent sessions service", () => {
  it("emits roots with own status and subtree waiting, and hides subagents", async () => {
    const svc = service({
      apps: [{ appKey: "alpha" }],
      sessions: {
        alpha: [sess("root", 1_000), sess("child", 2_000, "root"), sess("another", 3_000)],
      },
      statuses: { root: { type: "idle" }, child: { type: "busy" }, another: { type: "retry" } },
      prompts: prompts([{ sessionID: "child", key: "q:1" }], [{ sessionID: "root", key: "p:1" }]),
    });
    const result = await svc.load(site([{ appKey: "alpha" }]));
    expect(result.recentSessions.map((row) => row.id)).toEqual(["another", "root"]);
    expect(result.recentSessions.map((row) => row.status)).toEqual(["retry", "idle"]);
    expect(result.recentSessions.map((row) => row.waitingCount)).toEqual([0, 2]);
    expect(result.chatsActive).toBe(1);
  });

  it("caps at ten sessions but counts active chats before the cap", async () => {
    const sessions = Array.from({ length: 12 }, (_, index) => sess(`s${index}`, 1_000 + index));
    const statuses = Object.fromEntries(
      sessions.slice(0, 5).map((session) => [session.id, { type: "busy" }]),
    );
    const svc = service({ apps: [{ appKey: "alpha" }], sessions: { alpha: sessions }, statuses });
    const result = await svc.load(site([{ appKey: "alpha" }]));
    expect(result.recentSessions).toHaveLength(10);
    expect(result.chatsActive).toBe(5);
  });

  it("omits an app when the status read fails", async () => {
    const svc = service({
      apps: [{ appKey: "alpha" }],
      sessions: { alpha: [sess("root", 1_000)] },
      clients: { listStatuses: async () => Promise.reject(new Error("down")) },
    });
    const result = await svc.load(site([{ appKey: "alpha" }]));
    expect(result.recentSessions).toEqual([]);
  });

  it("uses available prompt sources on a partial failure and omits the app when all fail", async () => {
    const partial = service({
      apps: [{ appKey: "alpha" }],
      sessions: { alpha: [sess("root", 1_000)] },
      prompts: prompts([{ sessionID: "root", key: "q:1" }], [], 2),
    });
    const partialResult = await partial.load(site([{ appKey: "alpha" }]));
    expect(partialResult.recentSessions[0]?.waitingCount).toBe(1);

    const total = service({
      apps: [{ appKey: "alpha" }],
      sessions: { alpha: [sess("root", 1_000)] },
      prompts: prompts([], [], 4),
    });
    const totalResult = await total.load(site([{ appKey: "alpha" }]));
    expect(totalResult.recentSessions).toEqual([]);
  });

  it("does not let a slow app block a fast one", async () => {
    const svc = createRecentSessionsService({
      manager: {
        endpointFor: (appId) =>
          appId === "p:slow" ? "http://slow" : appId === "p:fast" ? "http://fast" : undefined,
      },
      timeoutMs: 20,
      clients: clients({
        listSessions: (endpoint) =>
          endpoint === "http://slow"
            ? new Promise<OpencodeSession[]>(() => {})
            : Promise.resolve([sess("fast", 1_000)]),
      }),
    });
    const result = await svc.load(site([{ appKey: "slow" }, { appKey: "fast" }]));
    expect(result.recentSessions.map((row) => row.id)).toEqual(["fast"]);
  });

  it("caches by app and endpoint, and refreshes after the TTL", async () => {
    let calls = 0;
    let clock = 0;
    const svc = service({
      apps: [{ appKey: "alpha" }],
      sessions: { alpha: [sess("root", 1_000)] },
      now: () => clock,
      clients: {
        listSessions: async () => {
          calls += 1;
          return [sess("root", 1_000)];
        },
      },
    });
    await svc.load(site([{ appKey: "alpha" }]));
    await svc.load(site([{ appKey: "alpha" }]));
    expect(calls).toBe(1);
    clock = 31_000;
    await svc.load(site([{ appKey: "alpha" }]));
    expect(calls).toBe(2);
  });

  it("returns empty data without a manager and ignores builtin projects", async () => {
    let called = false;
    const noManager = createRecentSessionsService({ clients: clients() });
    expect(await noManager.load(site([{ appKey: "alpha" }]))).toEqual({
      recentSessions: [],
      chatsActive: 0,
    });

    const svc = service({
      apps: [{ appKey: "alpha", project: { id: "hanse-master", name: "Master", builtin: true } }],
      sessions: {},
      clients: {
        listSessions: async () => {
          called = true;
          return [];
        },
      },
    });
    const result = await svc.load(
      site([{ appKey: "alpha", project: { id: "hanse-master", name: "Master", builtin: true } }]),
    );
    expect(result.recentSessions).toEqual([]);
    expect(called).toBe(false);
  });
});
