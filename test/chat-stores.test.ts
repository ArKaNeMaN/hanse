import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { useChatContextStore } from "../ui/stores/chat-context.js";
import { useChatFeedStore } from "../ui/stores/chat-feed.js";
import { useChatSessionStore } from "../ui/stores/chat-session.js";

beforeEach(() => {
  setActivePinia(createPinia());
});

describe("chat session store", () => {
  it("builds the tree and derives first root and ancestors", () => {
    const session = useChatSessionStore();
    session.setSessions([
      { id: "ses_root", title: "Root" },
      { id: "ses_child", parentID: "ses_root", title: "Child" },
      { id: "ses_grandchild", parentID: "ses_child", title: "Grandchild" },
    ]);

    expect(session.sessions.map((item) => item.id)).toEqual([
      "ses_root",
      "ses_child",
      "ses_grandchild",
    ]);
    expect(session.tree?.roots).toEqual(["ses_root"]);
    expect(session.firstRoot()).toBe("ses_root");
    expect(session.ancestorsOf("ses_grandchild")).toEqual(["ses_root", "ses_child"]);
  });

  it("bumps selection generation and tracks per-session status", () => {
    const session = useChatSessionStore();
    session.setActive("ses_a");
    const first = session.selectionGeneration;
    session.setActive("ses_a");
    expect(session.selectionGeneration).toBe(first);
    session.setActive("ses_b");
    expect(session.selectionGeneration).toBe(first + 1);

    session.setAgentStatus("ses_b", { type: "busy" });
    expect(session.agentStatusFor("ses_b")).toEqual({ type: "busy" });
    expect(session.agentStatusFor("ses_a")).toBeNull();
  });

  it("seeds a missing agent status from the session list", () => {
    const session = useChatSessionStore();
    session.setSessions([
      { id: "ses_a", status: { type: "busy" } },
      { id: "ses_b", status: { type: "retry" } },
      { id: "ses_c" },
    ]);

    expect(session.agentStatusFor("ses_a")).toEqual({ type: "busy" });
    expect(session.agentStatusFor("ses_b")).toEqual({ type: "retry" });
    expect(session.agentStatusFor("ses_c")).toBeNull();
  });

  it("preserves an existing agent status over a list snapshot", () => {
    const session = useChatSessionStore();
    session.setAgentStatus("ses_a", { type: "idle" });
    session.setSessions([{ id: "ses_a", status: { type: "busy" } }]);

    expect(session.agentStatusFor("ses_a")).toEqual({ type: "idle" });
  });

  it("prunes agent statuses for sessions removed from the list", () => {
    const session = useChatSessionStore();
    session.setSessions([{ id: "ses_a" }, { id: "ses_b" }]);
    session.setAgentStatus("ses_a", { type: "busy" });
    session.setAgentStatus("ses_b", { type: "retry" });

    session.setSessions([{ id: "ses_b", status: { type: "idle" } }]);

    expect(session.agentStatusFor("ses_a")).toBeNull();
    expect(session.agentStatusFor("ses_b")).toEqual({ type: "retry" });
  });

  it("clears agent statuses without touching waiting counts, tree, or selection", () => {
    const session = useChatSessionStore();
    session.setSessions([{ id: "ses_a", title: "A" }]);
    session.setActive("ses_a");
    session.trackPromptPending("ses_a", "question:1");
    session.setAgentStatus("ses_a", { type: "busy" });

    session.clearAgentStatuses();

    expect(session.statusBySession.size).toBe(0);
    expect(session.sessions.map((item) => item.id)).toEqual(["ses_a"]);
    expect(session.activeSessionID).toBe("ses_a");
    expect(session.waitingCountFor("ses_a")).toBe(1);
  });
});

describe("chat context store", () => {
  it("keeps session-keyed context/todos and active mirrors separate", () => {
    const context = useChatContextStore();
    const snapshot = {
      sessionID: "ses_a",
      state: "ready" as const,
      used: 1,
      limit: 2,
      percent: 50,
      model: null,
      status: "idle" as const,
      topLevel: true,
      activeChildren: false,
      pendingTask: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastCompactedAt: null,
      lastError: null,
      autoCompact: {
        enabled: false,
        percent: 80,
        source: "default" as const,
        percentSource: "default" as const,
      },
    };
    context.setSnapshot("ses_a", snapshot, true);
    context.setSnapshot("ses_b", { ...snapshot, sessionID: "ses_b" }, false);
    context.setTodos(
      "ses_a",
      [
        { content: "one", status: "pending", priority: "low" },
        { content: "two", status: "completed", priority: "high" },
      ],
      false,
      true,
    );

    expect(context.snapshot?.sessionID).toBe("ses_a");
    expect(context.snapshotFor("ses_b")?.sessionID).toBe("ses_b");
    expect(context.todos).toHaveLength(2);
    expect(context.todoCounts).toEqual({ total: 2, completed: 1, active: 0, pending: 1 });

    context.setPreviews([]);
    context.setHandoffs([]);
    context.setRuntime("running");
    expect(context.runtime).toBe("running");
    context.markCompacted(true);
    expect(context.compactedAt).not.toBeNull();
  });
});

describe("chat feed store", () => {
  it("merges message and notice order with the shared chat-core helper", () => {
    const feed = useChatFeedStore();
    feed.reset("ses_feed");
    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_feed",
      role: "user",
      time: { created: 1_700_000_002_000 },
    });
    feed.upsertNotice({
      id: "ntc_feed",
      sessionId: "ses_feed",
      createdAt: "2023-11-14T22:13:21.000Z",
    });

    expect(feed.feedOrder.map((item) => item.id)).toEqual(["ntc_feed", "msg_feed"]);
  });

  it("keeps feedOrder cached across a content-only delta and bumps viewVersion", () => {
    const feed = useChatFeedStore();
    feed.reset("ses_feed");
    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_feed",
      role: "user",
      time: { created: 1_700_000_002_000 },
    });
    feed.upsertPart({
      type: "part/upsert",
      sessionID: "ses_feed",
      messageID: "msg_feed",
      partID: "prt_feed",
      partType: "text",
      part: { id: "prt_feed", type: "text", text: "hi" },
      known: true,
    });
    const order = feed.feedOrder;
    const version = feed.message("msg_feed")?.viewVersion ?? 0;

    feed.appendDelta({
      type: "part/delta",
      sessionID: "ses_feed",
      messageID: "msg_feed",
      partID: "prt_feed",
      partType: "text",
      field: "text",
      delta: " more",
    });

    expect(feed.feedOrder).toBe(order);
    expect(feed.message("msg_feed")?.viewVersion ?? 0).toBeGreaterThan(version);

    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_second",
      role: "assistant",
      time: { created: 1_700_000_003_000 },
    });
    expect(feed.feedOrder).not.toBe(order);
  });

  it("rekeys an optimistic message with the shared chat-core helper", () => {
    const feed = useChatFeedStore();
    feed.reset("ses_feed");
    const optimistic = feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "local_1",
      role: "user",
    });
    optimistic.optimistic = "sending";
    feed.upsertPart({
      type: "part/upsert",
      sessionID: "ses_feed",
      messageID: "local_1",
      partID: "prt_local",
      partType: "text",
      part: { id: "prt_local", type: "text", text: "hi" },
      known: true,
    });

    expect(feed.rekeyOptimistic({ tempID: "local_1", serverID: "msg_server" }).consumed).toBe(
      false,
    );
    expect(feed.thread.order).toEqual(["msg_server"]);
    expect(feed.message("msg_server")?.parts.has("prt_local")).toBe(true);
  });

  it("classifies an OMO user message through the shared chat-core classifier", () => {
    const feed = useChatFeedStore();
    feed.reset("ses_feed");
    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_omo",
      role: "user",
    });
    feed.upsertPart({
      type: "part/upsert",
      sessionID: "ses_feed",
      messageID: "msg_omo",
      partID: "prt_omo",
      partType: "text",
      part: {
        id: "prt_omo",
        type: "text",
        text: "<!-- OMO_INTERNAL_INITIATOR -->\n[SYSTEM REMINDER]\nbody",
      },
      known: true,
    });

    const system = feed.classifyUserMessage("msg_omo");
    expect(system?.kind).toBe("System reminder");
    expect(feed.message("msg_omo")?.system).toBeDefined();
  });

  it("keeps a projected thread body when a body-less live frame arrives and invents no note", () => {
    const feed = useChatFeedStore();
    feed.reset("ses_feed");
    const history = {
      id: "handoff_thread",
      direction: "request" as const,
      agent: "alpha",
      from: "alpha",
      to: "beta",
      summary: "Reconcile invoice totals",
      body: "History thread body.",
      outcome: null,
      replyState: "none",
      origin: "agent" as const,
      state: "in_progress" as const,
      mode: "thread" as const,
      kind: "message" as const,
      authorSide: "source" as const,
      messageId: 17,
      seq: 5,
    };
    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_thread",
      role: "user",
      handoff: history,
    });
    feed.upsertMessage({
      type: "message/upsert",
      sessionID: "ses_feed",
      messageID: "msg_thread",
      role: "user",
      handoff: { ...history, body: undefined },
    });

    const record = feed.message("msg_thread");
    expect(record?.handoff).toMatchObject({
      mode: "thread",
      kind: "message",
      authorSide: "source",
      messageId: 17,
      seq: 5,
    });
    expect(record?.handoff?.body).toBe("History thread body.");
    expect(record?.handoff?.operatorNote).toBeUndefined();
  });
});
