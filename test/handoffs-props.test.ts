import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setHandoffGrant } from "../src/coordinator/grants.js";
import type { HandoffReplyState, HandoffState } from "../src/coordinator/handoff.js";
import { CoordinatorService } from "../src/coordinator/service.js";
import { buildSite, type SiteModel } from "../src/http/dashboard.js";
import { buildHandoffsProps } from "../src/http/props/handoffs.js";
import { buildProjectProps } from "../src/http/props/project.js";
import { allHandoffs } from "../src/http/props/shared.js";
import { MASTER_PROJECT_ID } from "../src/master/constants.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const databases: SqliteDatabase[] = [];
const originalTimezone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "UTC";
});

afterAll(() => {
  if (originalTimezone === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTimezone;
  }
});

afterEach(() => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
});

interface SeedHandoff {
  readonly id: string;
  readonly state: HandoffState;
  readonly replyState?: HandoffReplyState;
  readonly summary?: string;
  readonly updatedAt: string;
  readonly projectId?: string;
  readonly targetProjectId?: string;
  readonly fromAppId?: string;
  readonly toAppId?: string;
  readonly result?: string;
  readonly error?: string;
  readonly outcome?: "completed" | "blocked" | "failed";
  readonly sourceSessionId?: string;
  readonly sourceSessionDeletedAt?: string;
  readonly targetSessionId?: string;
  readonly replyDeliveredSessionId?: string;
  readonly replyDeliveredAt?: string;
  readonly replyError?: string;
  readonly operatorNote?: string;
  readonly deliveredVia?: string;
  readonly policyDispatchMode?: "auto" | "approve" | "deny";
  readonly policyReplyMode?: "auto" | "approve";
  readonly origin?: "agent" | "operator";
}

interface ExtraProject {
  readonly id: string;
  readonly name?: string;
  readonly deleting?: boolean;
  readonly appKeys?: readonly string[];
}

interface GrantSeed {
  readonly projectId: string;
  readonly targetProjectId: string;
  readonly fromAppKey?: string;
  readonly toAppKey?: string;
  readonly dispatchMode?: "auto" | "approve";
  readonly replyMode?: "auto" | "approve";
}

function fixture(
  seeds?: readonly SeedHandoff[],
  extraProjects: readonly ExtraProject[] = [],
  grants: readonly GrantSeed[] = [],
): SiteModel {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-02T12:00:00.000Z"));
  const db = openDatabase(":memory:");
  databases.push(db);
  runMigrations(db);
  const created = "2026-01-01T00:00:00.000Z";
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','Demo','main','/workspace/demo',?,?)",
  ).run(created, created);
  for (const key of ["a", "b"]) {
    db.prepare(
      "INSERT INTO apps (id,project_id,app_key,path,kind,contract,created_at) VALUES (?, 'p', ?, ?, 'app', 'AGENTS.md', ?)",
    ).run(`p:${key}`, key, `apps/${key}`, created);
  }
  for (const extra of extraProjects) {
    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at,deleting) VALUES (?,?, 'main', ?,?,?,?)",
    ).run(
      extra.id,
      extra.name ?? extra.id,
      `/workspace/${extra.id}`,
      created,
      created,
      extra.deleting === true ? 1 : 0,
    );
    for (const key of extra.appKeys ?? ["x"]) {
      db.prepare(
        "INSERT INTO apps (id,project_id,app_key,path,kind,contract,created_at) VALUES (?, ?, ?, ?, 'app', 'AGENTS.md', ?)",
      ).run(`${extra.id}:${key}`, extra.id, key, `apps/${key}`, created);
    }
  }
  const insert = db.prepare(
    `INSERT INTO handoffs
      (id, project_id, target_project_id, from_app_id, to_app_id, state, summary, spec,
       idempotency_key, attempts, result, error, outcome, origin, source_session_id,
       source_session_deleted_at, target_session_id, reply_state, reply_delivered_session_id,
       reply_delivered_at, reply_error, operator_note, delivered_via, policy_dispatch_mode,
       policy_reply_mode, created_at, updated_at)
     VALUES
      (@id, @projectId, @targetProjectId, @fromAppId, @toAppId, @state, @summary, @spec, @key, 1,
       @result, @error, @outcome, @origin, @sourceSessionId, @sourceSessionDeletedAt,
       @targetSessionId, @replyState, @replyDeliveredSessionId, @replyDeliveredAt, @replyError,
       @operatorNote, @deliveredVia, @policyDispatchMode, @policyReplyMode, @createdAt, @updatedAt)`,
  );
  const rows = seeds ?? defaultSeeds();
  for (const seed of rows) {
    insert.run({
      id: seed.id,
      projectId: seed.projectId ?? "p",
      targetProjectId: seed.targetProjectId ?? "p",
      fromAppId: seed.fromAppId ?? "p:a",
      toAppId: seed.toAppId ?? "p:b",
      state: seed.state,
      summary: seed.summary ?? `Summary ${seed.id}`,
      spec: `Spec for ${seed.id}`,
      key: `key-${seed.id}`,
      result: seed.result ?? null,
      error: seed.error ?? null,
      outcome: seed.outcome ?? null,
      origin: seed.origin ?? "agent",
      sourceSessionId: seed.sourceSessionId ?? null,
      sourceSessionDeletedAt: seed.sourceSessionDeletedAt ?? null,
      targetSessionId: seed.targetSessionId ?? null,
      replyState: seed.replyState ?? "none",
      replyDeliveredSessionId: seed.replyDeliveredSessionId ?? null,
      replyDeliveredAt: seed.replyDeliveredAt ?? null,
      replyError: seed.replyError ?? null,
      operatorNote: seed.operatorNote ?? null,
      deliveredVia: seed.deliveredVia ?? null,
      policyDispatchMode: seed.policyDispatchMode ?? "auto",
      policyReplyMode: seed.policyReplyMode ?? "auto",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: seed.updatedAt,
    });
  }
  for (const grant of grants) {
    setHandoffGrant(db, { ...grant, actor: "human" });
  }
  return buildSite({
    db,
    getProjects: () => [
      {
        id: "p",
        name: "Demo",
        rootPath: "/workspace/demo",
        workspaceRoot: "/workspace",
        service: new CoordinatorService(db, "p"),
      },
      ...extraProjects.map((extra) => ({
        id: extra.id,
        name: extra.name ?? extra.id,
        rootPath: `/workspace/${extra.id}`,
        workspaceRoot: "/workspace",
        deleting: extra.deleting === true,
        service: new CoordinatorService(db, extra.id),
      })),
    ],
  });
}

function defaultSeeds(): SeedHandoff[] {
  return [
    { id: "h-queued", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
    {
      id: "h-awaiting",
      state: "awaiting_approval",
      updatedAt: "2026-01-02T11:40:00.000Z",
      policyDispatchMode: "approve",
    },
    { id: "h-dispatching", state: "dispatching", updatedAt: "2026-01-02T11:30:00.000Z" },
    { id: "h-progress", state: "in_progress", updatedAt: "2026-01-02T11:20:00.000Z" },
    {
      id: "h-delivered",
      state: "delivered",
      updatedAt: "2026-01-02T11:10:00.000Z",
      result: "Delivered result",
      outcome: "completed",
    },
    { id: "h-rejected", state: "rejected", updatedAt: "2026-01-02T11:00:00.000Z" },
    {
      id: "h-failed",
      state: "failed",
      updatedAt: "2026-01-02T10:50:00.000Z",
      error: "Target repository unavailable.",
    },
    { id: "h-expired", state: "expired", updatedAt: "2026-01-02T10:40:00.000Z" },
    { id: "h-cancelled", state: "cancelled", updatedAt: "2026-01-02T10:30:00.000Z" },
    {
      id: "h-reply-wait",
      state: "delivered",
      replyState: "waiting_operator",
      summary: "Sibling reply waiting",
      updatedAt: "2026-01-02T10:20:00.000Z",
      result: "Sibling result",
      outcome: "blocked",
      sourceSessionId: "ses_source",
      sourceSessionDeletedAt: "2026-01-02T10:25:00.000Z",
      targetSessionId: "ses_target",
      replyError: "Source session disappeared",
      operatorNote: "Look <at> this",
      policyDispatchMode: "approve",
      policyReplyMode: "approve",
    },
    {
      id: "h-reply-failed",
      state: "delivered",
      replyState: "failed",
      updatedAt: "2026-01-02T10:10:00.000Z",
      result: "Partial result",
      outcome: "failed",
    },
    {
      id: "h-reply-approval",
      state: "delivered",
      replyState: "awaiting_approval",
      updatedAt: "2026-01-02T10:00:00.000Z",
      result: "Awaiting approval result",
      outcome: "completed",
      deliveredVia: "operator_relaunch",
      replyDeliveredSessionId: "ses_delivered",
      replyDeliveredAt: "2026-01-02T10:05:00.000Z",
    },
  ];
}

describe("handoffs page props", () => {
  it("assembles counts, filter links, query, and rows in legacy order", () => {
    const props = buildHandoffsProps(fixture(), "waiting", "  reply  ");
    expect(props.filter).toBe("waiting");
    expect(props.query).toBe("reply");
    expect(props.counts).toEqual({
      all: 12,
      waiting: 2,
      active: 3,
      closed: 8,
      replies: 3,
      cross: 0,
    });
    expect(props.filters).toEqual([
      {
        value: "all",
        label: "All",
        href: "/handoffs?q=reply",
        count: 12,
        current: false,
      },
      {
        value: "waiting",
        label: "Waiting",
        href: "/handoffs?filter=waiting&q=reply",
        count: 2,
        current: true,
      },
      {
        value: "active",
        label: "Active",
        href: "/handoffs?filter=active&q=reply",
        count: 3,
        current: false,
      },
      {
        value: "closed",
        label: "Closed",
        href: "/handoffs?filter=closed&q=reply",
        count: 8,
        current: false,
      },
      {
        value: "replies",
        label: "Replies",
        href: "/handoffs?filter=replies&q=reply",
        count: 3,
        current: false,
      },
      {
        value: "cross",
        label: "Cross-project",
        href: "/handoffs?filter=cross&q=reply",
        count: 0,
        current: false,
      },
    ]);
    expect(props.search).toEqual({
      action: "/handoffs",
      filter: "waiting",
      query: "reply",
      hiddenFilter: "waiting",
      placeholder: "Id, summary, application",
      clearHref: "/handoffs?filter=waiting",
    });
    expect(props.returnTo).toBe("/handoffs?filter=waiting");
    expect(props.tableTitle).toBe("Waiting for approval");
    expect(props.rows.map((row) => row.id)).toEqual(["h-reply-approval"]);
    expect(props.rows.map((row) => row.updatedAt)).toEqual(["2026-01-02T10:00:00.000Z"]);
    expect(props.emptyState).toBeNull();
  });

  it("matches the legacy query across id, summary, app keys, and project name", () => {
    const site = fixture();
    expect(buildHandoffsProps(site, undefined, "h-expired").rows.map((row) => row.id)).toEqual([
      "h-expired",
    ]);
    expect(buildHandoffsProps(site, undefined, "sibling").rows.map((row) => row.id)).toEqual([
      "h-reply-wait",
    ]);
    expect(buildHandoffsProps(site, undefined, "DEMO").rows).toHaveLength(12);
    expect(buildHandoffsProps(site, "invalid", undefined).filter).toBe("all");
  });

  it("builds the full dialog data with the current return_to", () => {
    const props = buildHandoffsProps(fixture(), "replies", "sibling");
    expect(props.rows.map((row) => row.id)).toEqual(["h-reply-wait"]);
    const row = props.rows[0];
    expect(row).toBeDefined();
    if (row === undefined) {
      throw new Error("expected a reply row");
    }
    expect(row.shortId).toBe("h-reply-");
    expect(row.fromAppKey).toBe("a");
    expect(row.toAppKey).toBe("b");
    expect(row.displayState).toBe("delivered");
    expect(row.inlineDecision).toBeNull();
    expect(row.dialog).toMatchObject({
      id: "h-reply-wait",
      approvalKind: null,
      returnTo: "/handoffs?filter=replies",
      state: "delivered",
      replyState: "waiting_operator",
      displayState: "delivered",
      sourceSessionId: "ses_source",
      sourceSessionHref: "/chat?app=a&project=p&session=ses_source",
      sourceSessionDeleted: true,
      targetSessionId: "ses_target",
      targetSessionHref: "/chat?app=b&project=p&session=ses_target",
      replyError: "Source session disappeared",
      operatorNote: "Look <at> this",
      policyDispatchMode: "approve",
      policyReplyMode: "approve",
      canCancel: false,
      canRelaunch: true,
      canRetryReply: false,
      canCancelReply: true,
    });
  });

  it("marks dispatch and reply approvals for inline and dialog actions", () => {
    const props = buildHandoffsProps(fixture(), "waiting", undefined);
    expect(props.rows.map((row) => row.id)).toEqual(["h-awaiting", "h-reply-approval"]);
    const [dispatchRow, replyRow] = props.rows;
    expect(dispatchRow?.inlineDecision).toEqual({
      action: "/api/handoffs/h-awaiting/decision",
      approvalKind: "dispatch",
      returnTo: "/handoffs?filter=waiting",
    });
    expect(dispatchRow?.dialog.approvalKind).toBe("dispatch");
    expect(dispatchRow?.dialog.returnTo).toBe("/handoffs?filter=waiting");
    expect(replyRow?.inlineDecision).toEqual({
      action: "/api/handoffs/h-reply-approval/decision",
      approvalKind: "reply",
      returnTo: "/handoffs?filter=waiting",
    });
    expect(replyRow?.dialog.approvalKind).toBe("reply");
  });

  it("derives the empty-state copy for every filter and query combination", () => {
    const empty = buildHandoffsProps(fixture([]), undefined, undefined);
    expect(empty.emptyState).toEqual({
      iconName: "branch",
      title: "No handoffs yet",
      body: "Handoffs route work between applications. Open a project to create the first one.",
      actionLabel: "Open a project",
      actionHref: "/projects",
    });

    const queued = fixture([
      { id: "h-queued", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
    ]);
    expect(buildHandoffsProps(queued, "waiting", undefined).emptyState).toMatchObject({
      title: "No handoffs waiting",
      actionLabel: "Show all handoffs",
      actionHref: "/handoffs",
    });
    expect(buildHandoffsProps(queued, "closed", "zzz").emptyState).toEqual({
      iconName: "search",
      title: "No matching handoffs",
      body: "Nothing matches “zzz” in this filter.",
      actionLabel: "Clear search",
      actionHref: "/handoffs?filter=closed",
    });

    const closed = fixture([
      { id: "h-delivered", state: "delivered", updatedAt: "2026-01-02T11:50:00.000Z" },
    ]);
    expect(buildHandoffsProps(closed, "active", undefined).emptyState).toMatchObject({
      title: "No active handoffs",
    });
    expect(buildHandoffsProps(closed, "replies", undefined).emptyState).toMatchObject({
      title: "No replies waiting",
    });
  });

  it("builds crossProject, project ids/names, and the cross count/filter", () => {
    const site = fixture(
      [
        { id: "h-same", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
        {
          id: "h-cross",
          state: "queued",
          projectId: "p",
          targetProjectId: "p2",
          fromAppId: "p:a",
          toAppId: "p2:x",
          summary: "Cross route",
          updatedAt: "2026-01-02T11:40:00.000Z",
        },
      ],
      [{ id: "p2", name: "Second", appKeys: ["x"] }],
    );
    const props = buildHandoffsProps(site, "cross", undefined);
    expect(props.counts).toMatchObject({ all: 2, cross: 1 });
    expect(props.filters.find((filter) => filter.value === "cross")).toMatchObject({
      label: "Cross-project",
      count: 1,
      current: true,
    });
    expect(props.rows.map((row) => row.id)).toEqual(["h-cross"]);
    expect(props.tableTitle).toBe("Cross-project handoffs");
    const row = props.rows[0];
    expect(row).toMatchObject({
      crossProject: true,
      fromProjectId: "p",
      toProjectId: "p2",
      fromProjectName: "Demo",
      toProjectName: "Second",
    });
    expect(row?.dialog).toMatchObject({
      crossProject: true,
      fromProjectId: "p",
      toProjectId: "p2",
      fromProjectName: "Demo",
      toProjectName: "Second",
    });
    expect(site.projects.find((project) => project.id === "p")?.handoffs).toHaveLength(2);
    expect(site.projects.find((project) => project.id === "p2")?.handoffs).toHaveLength(1);
  });

  it("dedupes a cross-project row in allHandoffs", () => {
    const site = fixture(
      [
        { id: "h-same", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
        {
          id: "h-cross",
          state: "queued",
          projectId: "p",
          targetProjectId: "p2",
          fromAppId: "p:a",
          toAppId: "p2:x",
          updatedAt: "2026-01-02T11:40:00.000Z",
        },
      ],
      [{ id: "p2", name: "Second", appKeys: ["x"] }],
    );
    expect(site.projects.find((project) => project.id === "p")?.handoffs).toHaveLength(2);
    expect(site.projects.find((project) => project.id === "p2")?.handoffs).toHaveLength(1);
    const ids = allHandoffs(site).map((handoff) => handoff.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("counts a cross-project row once in global handoffCount and pendingCount (m4)", () => {
    const site = fixture(
      [
        { id: "h-same", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
        {
          id: "h-cross",
          state: "awaiting_approval",
          projectId: "p",
          targetProjectId: "p2",
          fromAppId: "p:a",
          toAppId: "p2:x",
          updatedAt: "2026-01-02T11:40:00.000Z",
        },
      ],
      [{ id: "p2", name: "Second", appKeys: ["x"] }],
    );
    expect(site.handoffCount).toBe(2);
    expect(site.pendingCount).toBe(1);
  });

  it("keeps the same-project payload unchanged", () => {
    const site = fixture();
    const props = buildHandoffsProps(site, undefined, undefined);
    const row = props.rows.find((candidate) => candidate.id === "h-queued");
    expect(row).toMatchObject({
      crossProject: false,
      fromProjectId: "p",
      toProjectId: "p",
      fromProjectName: "Demo",
      toProjectName: "Demo",
    });
    expect(props.counts.cross).toBe(0);
    const project = buildProjectProps(site, "p");
    expect(project?.grants).toEqual({
      outbound: [],
      inbound: [],
      fromOptions: ["a", "b", "*"],
      targetProjects: [],
      wildcard: "*",
      dispatchModes: ["auto", "approve"],
      replyModes: ["auto", "approve"],
    });
  });

  it("maps outbound and inbound grants with targetProjects excluding builtin/deleting/current", () => {
    const site = fixture(
      [],
      [
        { id: "p2", name: "Second", appKeys: ["x"] },
        { id: "pdel", name: "Deleting", deleting: true, appKeys: ["y"] },
        { id: MASTER_PROJECT_ID, name: "Hanse master", appKeys: ["master"] },
      ],
      [
        {
          projectId: "p",
          fromAppKey: "a",
          targetProjectId: "p2",
          toAppKey: "x",
          dispatchMode: "approve",
          replyMode: "approve",
        },
        {
          projectId: "p2",
          fromAppKey: "*",
          targetProjectId: "p",
          toAppKey: "b",
        },
      ],
    );
    const projectView = site.projects.find((project) => project.id === "p");
    expect(projectView?.handoffGrants).toHaveLength(1);
    expect(projectView?.inboundHandoffGrants).toHaveLength(1);
    const project = buildProjectProps(site, "p");
    expect(project?.grants.outbound).toMatchObject([
      {
        sourceProjectId: "p",
        sourceProjectName: "Demo",
        fromAppKey: "a",
        targetProjectId: "p2",
        targetProjectName: "Second",
        toAppKey: "x",
        dispatchMode: "approve",
        replyMode: "approve",
      },
    ]);
    expect(project?.grants.inbound).toMatchObject([
      {
        sourceProjectId: "p2",
        sourceProjectName: "Second",
        fromAppKey: "*",
        targetProjectId: "p",
        targetProjectName: "Demo",
        toAppKey: "b",
      },
    ]);
    expect(project?.grants.fromOptions).toEqual(["a", "b", "*"]);
    expect(project?.grants.targetProjects).toEqual([{ id: "p2", name: "Second", appKeys: ["x"] }]);
    expect(project?.grants.targetProjects.map((target) => target.id)).not.toContain("p");
    expect(project?.grants.targetProjects.map((target) => target.id)).not.toContain("pdel");
    expect(project?.grants.targetProjects.map((target) => target.id)).not.toContain(
      MASTER_PROJECT_ID,
    );
  });

  it("localizes filters, search placeholder, titles, and empty states in Russian", () => {
    const empty = buildHandoffsProps(fixture([]), undefined, undefined, {
      locale: "ru",
      fallbackLocale: "en",
    });
    expect(empty.filters.map((entry) => entry.label)).toEqual([
      "Все",
      "Ожидающие",
      "Активные",
      "Закрытые",
      "Ответы",
      "Межпроектные",
    ]);
    expect(empty.search.placeholder).toBe("Идентификатор, сводка, приложение");
    expect(empty.tableTitle).toBe("Все передачи");
    expect(empty.emptyState).toMatchObject({
      title: "Передач пока нет",
      body: "Передачи направляют работу между приложениями. Откройте проект, чтобы создать первую.",
      actionLabel: "Открыть проект",
    });

    const site = fixture([
      { id: "h-queued", state: "queued", updatedAt: "2026-01-02T11:50:00.000Z" },
    ]);
    const filtered = buildHandoffsProps(site, "closed", "zzz", { locale: "ru" });
    expect(filtered.emptyState).toMatchObject({
      title: "Подходящих передач нет",
      body: "В этом фильтре ничего не совпадает с «zzz».",
      actionLabel: "Очистить поиск",
    });
  });
});
