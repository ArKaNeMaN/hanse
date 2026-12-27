import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatScopeQueryKey, localChatScope, managedChatScope } from "../../ui/chat/target.js";
import {
  LOCAL_CAPABILITIES,
  LOCAL_MESSAGES,
  localChatEventSource,
  localTarget,
  mountLocalChat,
} from "./local-chat-support.js";
import { openTargetSelector, targetOption } from "./target-selector.js";

const FORBIDDEN_PATHS = [
  "/api/apps/",
  "/commands",
  "/parts/",
  "/notices",
  "/image",
  "/preview",
  "/ssh",
  "/handoffs",
  "/process",
  "/context",
  "/todo",
  "/permissions/saved",
  "/runtime",
];

function forbiddenRequests(requests: readonly { readonly url: string }[]): string[] {
  return requests
    .map((request) => request.url)
    .filter(
      (url) =>
        FORBIDDEN_PATHS.some((path) => url.includes(path)) ||
        (url.includes("/api/local/targets/") &&
          url.includes("/sessions/") &&
          url.includes("project=")),
    );
}

function bootMessage(id: string, sessionID: string, text: string): unknown {
  return {
    info: { id, sessionID, role: "user", time: { created: 1_760_000_001_000 } },
    parts: [{ id: `prt_${id}`, sessionID, messageID: id, type: "text", text }],
  };
}

function questionFixture(): Record<string, unknown> {
  return {
    key: "v1:q1",
    id: "q1",
    sessionID: "s1",
    source: "v1",
    tooLarge: false,
    questions: [
      {
        header: "Local question",
        question: "Continue locally?",
        options: [{ label: "Yes", description: "" }],
        multiple: false,
        custom: true,
      },
    ],
  };
}

function permissionFixture(): Record<string, unknown> {
  return {
    key: "v1:p1",
    id: "p1",
    sessionID: "s1",
    permission: "bash",
    patterns: ["echo local"],
    always: ["echo local"],
    metadata: { command: "echo local" },
    source: "v1",
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  sessionStorage.clear();
});

describe("chat target scope helpers", () => {
  it("derives managed app and local target URLs and keys", () => {
    const app = managedChatScope({ app: "alpha", project: "p" });
    expect(app).toMatchObject({
      key: "alpha:p",
      storageKey: "p:alpha",
      kind: "app",
      id: "alpha",
      apiBase: "/api/apps/alpha",
      query: "?project=p",
      online: true,
      harness: null,
    });
    expect(chatScopeQueryKey("chat-sessions", app)).toEqual(["chat-sessions", "p", "alpha"]);

    const target = localTarget();
    const local = localChatScope(target);
    expect(local).toMatchObject({
      key: "local:lt_a",
      storageKey: "local:lt_a",
      kind: "local",
      id: "lt_a",
      apiBase: "/api/local/targets/lt_a",
      query: "",
      label: "alpha",
      online: true,
      harness: target.harness,
    });
    expect(chatScopeQueryKey("chat-sessions", local)).toEqual(["chat-sessions", "local", "lt_a"]);
  });
});

describe("local ChatPage boot and gating", () => {
  it("renders the reused chat surface from local APIs and never calls app-only endpoints", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      messages: { s1: LOCAL_MESSAGES },
    });

    expect(wrapper.find('[data-local="true"]').exists()).toBe(true);
    expect(wrapper.find("[data-chat-target-select]").exists()).toBe(true);
    expect(wrapper.find("[data-chat-sessions-rail]").exists()).toBe(true);
    expect(wrapper.find(".chat-thread").exists()).toBe(true);
    expect(wrapper.text()).toContain("Local user message.");
    expect(wrapper.text()).toContain("Local assistant reply.");
    expect(wrapper.find("[data-session-delete]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-attach]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-commands-button]").exists()).toBe(false);
    expect(wrapper.find("[data-command-palette]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-context-rail]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-image-gate]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-image-warning]").exists()).toBe(false);
    expect(wrapper.find("[data-chat-ssh-approvals]").exists()).toBe(false);

    expect(fetchState.requests.some((request) => request.url.startsWith("/api/ui/local"))).toBe(
      true,
    );
    expect(
      fetchState.requests.some(
        (request) => request.method === "GET" && request.url === "/api/local/targets/lt_a/sessions",
      ),
    ).toBe(true);
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "GET" &&
          request.url === "/api/local/targets/lt_a/sessions/s1/messages?limit=30",
      ),
    ).toBe(true);
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "GET" && request.url === "/api/local/targets/lt_a/sessions/s1/draft",
      ),
    ).toBe(true);
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "GET" && request.url === "/api/local/targets/lt_a/sessions/s1/turn",
      ),
    ).toBe(true);
    expect(
      fetchState.requests.some(
        (request) => request.method === "GET" && request.url === "/api/local/targets/lt_a/prompts",
      ),
    ).toBe(true);
    expect(localChatEventSource()?.url).toBe("/api/local/targets/lt_a/events");
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("groups the selector by machine and switches target with isolated cache and stream", async () => {
    const messages = {
      a1: [bootMessage("msg_a", "a1", "Alpha target message.")],
      b1: [bootMessage("msg_b", "b1", "Beta target message.")],
    };
    const { wrapper, router, fetchState, queryClient } = await mountLocalChat(
      "/local?target=lt_a&session=a1",
      {
        sessions: {
          lt_a: [{ id: "a1", title: "Alpha session" }],
          lt_b: [{ id: "b1", title: "Beta session" }],
        },
        messages,
      },
    );
    await wrapper.find("[data-chat-composer-input]").setValue("Alpha draft");
    await flushPromises();

    const dialog = await openTargetSelector(wrapper, "[data-chat-target-select]");
    expect(dialog.text()).toContain("laptop");
    expect(dialog.text()).toContain("desktop");
    expect(targetOption(dialog, "alpha").exists()).toBe(true);
    const beta = targetOption(dialog, "beta");
    await beta.trigger("click");
    await flushPromises();
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toMatchObject({ target: "lt_b" }),
    );
    await vi.waitFor(() => expect(wrapper.text()).toContain("Beta target message."));

    expect(router.currentRoute.value.query.target).toBe("lt_b");
    expect(router.currentRoute.value.query.session).toBe("b1");
    expect(wrapper.text()).not.toContain("Alpha target message.");
    expect((wrapper.find("[data-chat-composer-input]").element as HTMLTextAreaElement).value).toBe(
      "",
    );
    expect(fetchState.requests.some((request) => request.url === "/api/ui/local?target=lt_b")).toBe(
      true,
    );
    expect(
      fetchState.requests.some((request) => request.url === "/api/local/targets/lt_b/sessions"),
    ).toBe(true);
    expect(
      fetchState.requests.some(
        (request) => request.url === "/api/local/targets/lt_b/sessions/b1/messages?limit=30",
      ),
    ).toBe(true);
    expect(queryClient.getQueryData(["chat", "local", "lt_a"])).toBeDefined();
    expect(queryClient.getQueryData(["chat", "local", "lt_b"])).toBeDefined();
    expect(queryClient.getQueryData(["chat-sessions", "local", "lt_a"])).toBeDefined();
    expect(queryClient.getQueryData(["chat-sessions", "local", "lt_b"])).toBeDefined();

    const streams = (await import("./chat-support.js")).FakeEventSource.instances;
    expect(streams.some((stream) => stream.url === "/api/local/targets/lt_a/events")).toBe(true);
    expect(streams.some((stream) => stream.url === "/api/local/targets/lt_b/events")).toBe(true);
    for (const stream of streams.filter(
      (entry) => entry.url === "/api/local/targets/lt_a/events",
    )) {
      expect(stream.closed).toBe(true);
    }
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("shows the empty local target state without target requests or a stream", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local", { targets: [] });
    expect(wrapper.find("[data-local-empty]").exists()).toBe(true);
    expect(wrapper.find("#chat-shell").exists()).toBe(false);
    expect(wrapper.text()).toContain("No local targets");
    expect(fetchState.requests.every((request) => request.url.startsWith("/api/ui/local"))).toBe(
      true,
    );
    expect(fetchState.requests.some((request) => request.url.includes("/api/local/targets/"))).toBe(
      false,
    );
    expect(localChatEventSource()).toBeUndefined();
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("applies online/offline prop changes without unsupported requests", async () => {
    const target = localTarget({ online: false });
    const { wrapper, fetchState, queryClient } = await mountLocalChat(
      "/local?target=lt_a&session=s1",
      { targets: [target], messages: { s1: LOCAL_MESSAGES } },
    );
    expect(wrapper.find("[data-local-offline]").exists()).toBe(true);
    expect(localChatEventSource()).toBeUndefined();

    fetchState.setOnline("lt_a", true);
    await queryClient.refetchQueries({ queryKey: ["chat", "local", "lt_a"] });
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find("[data-local-offline]").exists()).toBe(false));
    expect(wrapper.find("[data-chat-composer-input]").attributes("disabled")).toBeUndefined();
    await vi.waitFor(() => expect(localChatEventSource()).toBeDefined());
    expect(wrapper.text()).toContain("Local user message.");

    fetchState.setOnline("lt_a", false);
    await queryClient.refetchQueries({ queryKey: ["chat", "local", "lt_a"] });
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find("[data-local-offline]").exists()).toBe(true));
    expect(wrapper.find("[data-chat-composer-input]").attributes("disabled")).toBeDefined();
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("shows the offline state with a disabled composer and no target requests", async () => {
    const target = localTarget({ online: false });
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      targets: [target],
    });
    expect(wrapper.find("[data-local-offline]").exists()).toBe(true);
    expect(wrapper.text()).toContain("alpha is offline");
    expect(wrapper.find("[data-chat-composer-input]").attributes("disabled")).toBeDefined();
    expect(wrapper.find("[data-chat-send]").attributes("disabled")).toBeDefined();
    expect(fetchState.requests.every((request) => request.url.startsWith("/api/ui/local"))).toBe(
      true,
    );
    expect(localChatEventSource()).toBeUndefined();
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });
});

describe("local ChatPage flows", () => {
  it("creates a session, sends with 202, and aborts the turn", async () => {
    const { wrapper, router, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      sessions: { lt_a: [] },
      messages: { s1: [], s_new: [] },
      createSessionID: "s_new",
      turnBySession: { s_new: { status: { type: "busy" }, revision: "rev-busy" } },
      sentMessageID: "msg_local_sent",
    });
    // Turn starts idle, then send accepted refreshes busy.
    await wrapper.find("[data-chat-new-session]").trigger("click");
    await flushPromises();
    await vi.waitFor(() => expect(router.currentRoute.value.query.session).toBe("s_new"));
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "POST" && request.url === "/api/local/targets/lt_a/sessions",
      ),
    ).toBe(true);

    await wrapper.find("[data-chat-composer-input]").setValue("Hello local target");
    await wrapper.find("[data-chat-send]").trigger("click");
    await flushPromises();
    const send = fetchState.requests.find(
      (request) =>
        request.method === "POST" &&
        request.url === "/api/local/targets/lt_a/sessions/s_new/messages?async=1",
    );
    expect(send).toBeDefined();
    expect(JSON.parse(send?.body ?? "{}")).toEqual({ text: "Hello local target" });
    expect(wrapper.find('[data-message-id="msg_local_sent"]').exists()).toBe(true);

    await vi.waitFor(() => expect(wrapper.find("[data-chat-abort]").exists()).toBe(true));
    await wrapper.find("[data-chat-abort]").trigger("click");
    await flushPromises();
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "POST" &&
          request.url === "/api/local/targets/lt_a/sessions/s_new/abort",
      ),
    ).toBe(true);
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("classifies an unknown-delivery send outcome and exposes recovery", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      custom: ({ method, url }) =>
        method === "POST" && url.endsWith("/messages?async=1")
          ? {
              status: 502,
              body: {
                error: "the local plugin timed out",
                code: "plugin_timeout",
                outcome: "unknown",
                messageID: "msg_unknown_local",
              },
            }
          : undefined,
    });
    vi.useFakeTimers();
    await wrapper.find("[data-chat-composer-input]").setValue("Maybe delivered");
    await wrapper.find("[data-chat-send]").trigger("click");
    await flushPromises();
    expect(
      wrapper.find('[data-message-id="msg_unknown_local"]').attributes("data-optimistic"),
    ).toBe("unknown");
    expect(wrapper.find("[data-chat-send-recovery]").exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await flushPromises();
    expect(wrapper.find("[data-chat-send-recovery]").exists()).toBe(true);
    expect(wrapper.find("[data-chat-send-check]").exists()).toBe(true);
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("answers local questions and permissions manually", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      questions: [questionFixture()],
    });
    await wrapper.find('[data-question-option][data-label="Yes"]').trigger("click");
    await wrapper.find("[data-question-primary]").trigger("click");
    await flushPromises();
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "POST" && request.url === "/api/local/targets/lt_a/questions/q1/reply",
      ),
    ).toBe(true);
    wrapper.unmount();

    const permissions = await mountLocalChat("/local?target=lt_a&session=s1", {
      permissions: [permissionFixture()],
    });
    await permissions.wrapper.find("[data-permission-once]").trigger("click");
    await flushPromises();
    expect(
      permissions.fetchState.requests.some(
        (request) =>
          request.method === "POST" &&
          request.url === "/api/local/targets/lt_a/permissions/p1/reply",
      ),
    ).toBe(true);
    expect(forbiddenRequests(permissions.fetchState.requests)).toEqual([]);
    permissions.wrapper.unmount();
  });

  it("uses the local draft endpoint and tolerates delete-if-empty returning deleted false", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s2", {
      sessions: { lt_a: [{ id: "s2", title: "Blank" }] },
      messages: { s2: [] },
      drafts: { s2: "" },
      deleteIfEmptyBody: { deleted: false },
    });
    vi.useFakeTimers();
    // Force route session to s2 if canonicalization did not.
    const input = wrapper.find("[data-chat-composer-input]");
    await input.setValue("Local draft");
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    const put = fetchState.requests.find(
      (request) =>
        request.method === "PUT" &&
        request.url.startsWith("/api/local/targets/lt_a/sessions/") &&
        request.url.includes("/draft") &&
        !request.url.includes("project="),
    );
    expect(put?.body).toBe(JSON.stringify({ text: "Local draft" }));

    await input.setValue("");
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_600);
    await flushPromises();
    expect(
      fetchState.requests.some(
        (request) =>
          request.method === "POST" &&
          /\/api\/local\/targets\/lt_a\/sessions\/[^/]+\/delete-if-empty$/.test(request.url),
      ),
    ).toBe(true);
    expect(fetchState.requests.some((request) => request.method === "DELETE")).toBe(false);
    wrapper.unmount();
  });

  it("refetches prompts and statuses on local resync/drop without sidecars", async () => {
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1");
    vi.useFakeTimers();
    const source = localChatEventSource();
    if (source === undefined) throw new Error("missing local stream");
    source.open();
    source.emit({ type: "stream.ready", seq: 0, streamID: "local-stream" });
    await flushPromises();
    const count = (needle: string, method = "GET") =>
      fetchState.requests.filter(
        (request) => request.method === method && request.url.includes(needle),
      ).length;
    const before = {
      prompts: count("/api/local/targets/lt_a/prompts"),
      sessions: count("/api/local/targets/lt_a/sessions"),
      messages: count("/messages?"),
      turn: count("/turn"),
    };

    source.emit({
      type: "stream.warning",
      seq: 1,
      streamID: "local-stream",
      code: "stream_budget",
      message: "plugin dropped 2 events",
    });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(600);
    await flushPromises();

    expect(count("/api/local/targets/lt_a/prompts")).toBeGreaterThan(before.prompts);
    expect(count("/api/local/targets/lt_a/sessions")).toBeGreaterThan(before.sessions);
    expect(count("/messages?")).toBeGreaterThan(before.messages);
    expect(count("/turn")).toBeGreaterThan(before.turn);
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });
});

describe("local ChatPage renderers", () => {
  it("reuses text, reasoning, tool/diff, file, and unknown-part renderers", async () => {
    const messages = [
      {
        info: { id: "u1", sessionID: "s1", role: "user" },
        parts: [{ id: "pu", sessionID: "s1", messageID: "u1", type: "text", text: "Show parts" }],
      },
      {
        info: { id: "a1", sessionID: "s1", role: "assistant" },
        parts: [
          { id: "r1", sessionID: "s1", messageID: "a1", type: "reasoning", text: "Reasoning text" },
          {
            id: "t1",
            sessionID: "s1",
            messageID: "a1",
            type: "tool",
            tool: "edit",
            state: {
              status: "completed",
              input: { filePath: "src/a.ts" },
              metadata: {
                filediff: {
                  file: "src/a.ts",
                  patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new",
                },
              },
            },
          },
          { id: "f1", sessionID: "s1", messageID: "a1", type: "file", filename: "notes.txt" },
          { id: "x1", sessionID: "s1", messageID: "a1", type: "mystery", text: "?" },
        ],
      },
    ];
    const { wrapper, fetchState } = await mountLocalChat("/local?target=lt_a&session=s1", {
      messages: { s1: messages },
    });
    expect(wrapper.text()).toContain("Show parts");
    const group = wrapper.find("details.chat-work-group");
    expect(group.exists()).toBe(true);
    (group.element as HTMLDetailsElement).open = true;
    await group.trigger("toggle");
    await flushPromises();
    expect(wrapper.find('[data-tool="edit"]').exists()).toBe(true);
    expect(wrapper.find('[data-part-type="reasoning"]').exists()).toBe(true);
    expect(wrapper.find('[data-part-type="file"]').exists()).toBe(true);
    expect(wrapper.find('[data-part-type="mystery"]').exists()).toBe(true);

    const tool = wrapper.find('[data-tool="edit"]');
    (tool.element as HTMLDetailsElement).open = true;
    await tool.trigger("toggle");
    await flushPromises();
    expect(wrapper.find("[data-diff-view]").exists()).toBe(true);
    expect(forbiddenRequests(fetchState.requests)).toEqual([]);
    wrapper.unmount();
  });

  it("hides unsupported part kinds while keeping unknown fallback", async () => {
    const messages = [
      {
        info: { id: "a1", sessionID: "s1", role: "assistant" },
        parts: [
          { id: "r1", sessionID: "s1", messageID: "a1", type: "reasoning", text: "Hidden" },
          { id: "x1", sessionID: "s1", messageID: "a1", type: "mystery", text: "?" },
        ],
      },
    ];
    const target = localTarget({
      capabilities: { ...LOCAL_CAPABILITIES, "parts.reasoning": false },
    });
    const { wrapper } = await mountLocalChat("/local?target=lt_a&session=s1", {
      targets: [target],
      messages: { s1: messages },
    });
    expect(wrapper.text()).not.toContain("Hidden");
    expect(wrapper.find('[data-part-type="mystery"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
