import { describe, expect, it } from "vitest";
import type { LocalRpcTransport } from "../src/local/adapter.js";
import { LocalAdapterError } from "../src/local/adapter.js";
import { createLocalAdapter, openCodeLocalAdapter } from "../src/local/opencode-adapter.js";
import type { HelloFrame } from "../src/local/protocol.js";
import { supports } from "../src/shared/chat-contract.js";

const hello: HelloFrame = {
  type: "hello",
  protocol: 1,
  token: "token",
  pluginVersion: "0.1.0",
  harness: { id: "opencode", version: "1.19.3" },
  project: { id: "prj_1", name: "repo", directory: "/work/repo" },
  label: "repo",
};

type Handler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

class FakeTransport implements LocalRpcTransport {
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  readonly handlers = new Map<string, Handler>();

  on(method: string, handler: Handler): this {
    this.handlers.set(method, handler);
    return this;
  }

  async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    const handler = this.handlers.get(method);
    if (handler === undefined) throw new Error(`unhandled RPC ${method}`);
    return (await handler(params)) as T;
  }
}

function adapter(transport = new FakeTransport()) {
  return { transport, adapter: openCodeLocalAdapter(transport, hello) };
}

describe("OpenCode local adapter", () => {
  it("exposes the OpenCode harness and capability manifest", () => {
    const { adapter: instance } = adapter();
    expect(instance.harnessId).toBe("opencode");
    expect(supports(instance.capabilities, "sessions.list")).toBe(true);
    expect(supports(instance.capabilities, "messages.send")).toBe(true);
    expect(supports(instance.capabilities, "sessions.delete")).toBe(false);
    expect(supports(instance.capabilities, "attachments.upload")).toBe(false);
  });

  it("rejects unsupported harnesses/versions in the factory", () => {
    const transport = new FakeTransport();
    expect(() =>
      createLocalAdapter(transport, { ...hello, harness: { id: "codex", version: "1.0.0" } }),
    ).toThrow(/harness/);
    expect(() =>
      createLocalAdapter(transport, { ...hello, harness: { id: "opencode", version: "1.20.0" } }),
    ).toThrow(/version/);
    expect(() =>
      createLocalAdapter(transport, {
        ...hello,
        harness: { id: "opencode", version: "1.18.35" },
      }),
    ).not.toThrow();
  });

  it("maps sessions and statuses into canonical sessions", async () => {
    const { transport, adapter: instance } = adapter();
    transport
      .on("sessions.list", () => ({
        sessions: [
          {
            id: "ses_1",
            title: "Fix tests",
            parentID: "ses_root",
            time: { created: 10, updated: 20 },
            extraOpenCodeField: "drop-ish",
          },
          { id: "ses_2", title: "Idle one" },
          { notASession: true },
        ],
      }))
      .on("sessions.status", () => ({
        statuses: {
          ses_1: { type: "busy", attempt: 2, message: "working" },
          ses_other: { type: "retry", next: 5 },
          ses_bad: { type: "exploded" },
        },
      }));

    const result = await instance.listSessions();
    expect(result.sessions).toEqual([
      {
        id: "ses_1",
        title: "Fix tests",
        parentID: "ses_root",
        time: { created: 10, updated: 20 },
        status: { type: "busy", attempt: 2, message: "working" },
      },
      { id: "ses_2", title: "Idle one", status: { type: "idle" } },
    ]);
    expect(await instance.listStatuses()).toEqual({
      ses_1: { type: "busy", attempt: 2, message: "working" },
      ses_other: { type: "retry", next: 5 },
    });
  });

  it("still lists sessions when the status RPC fails", async () => {
    const { transport, adapter: instance } = adapter();
    transport
      .on("sessions.list", () => ({ sessions: [{ id: "ses_1", title: "One" }] }))
      .on("sessions.status", () => {
        throw new Error("status unavailable");
      });
    const result = await instance.listSessions();
    expect(result.sessions).toEqual([{ id: "ses_1", title: "One" }]);
  });

  it("creates sessions and maps success/failure payloads", async () => {
    const { transport, adapter: instance } = adapter();
    transport.on("sessions.create", (params) => {
      expect(params).toEqual({ title: "New thread" });
      return { id: "ses_new", title: "New thread", time: { created: 1 } };
    });
    await expect(instance.createSession({ title: "New thread" })).resolves.toEqual({
      id: "ses_new",
      title: "New thread",
      time: { created: 1 },
    });
    const { transport: badTransport, adapter: badAdapter } = adapter();
    badTransport.on("sessions.create", () => ({ nope: true }));
    await expect(badAdapter.createSession({})).rejects.toMatchObject({
      code: "plugin_protocol_error",
    });
  });

  it("projects messages canonically and bounds parts without data URLs", async () => {
    const { transport, adapter: instance } = adapter();
    const largeText = "a".repeat(100_000);
    const largeToolOutput = "o".repeat(100_000);
    transport.on("messages.list", (params) => {
      expect(params).toEqual({ sessionID: "ses_1", limit: 5, before: "cursor-1" });
      return {
        messages: [
          {
            info: {
              id: "msg_1",
              role: "user",
              sessionID: "ses_1",
              time: { created: 100 },
              extraRawField: "should-not-leak",
            },
            parts: [
              { id: "p1", type: "text", text: largeText },
              { id: "p2", type: "file", url: "data:image/png;base64,AAAA", mime: "image/png" },
              {
                id: "p3",
                type: "tool",
                tool: "bash",
                state: { status: "completed", output: largeToolOutput },
              },
              { id: "p4", type: "mystery", payload: "kept" },
            ],
          },
          {
            info: { id: "msg_2", role: "assistant", sessionID: "ses_1", parentID: "msg_1" },
            parts: [{ id: "p5", type: "text", text: "done" }],
          },
          { info: { id: "", role: "user" }, parts: [] },
        ],
        nextCursor: "cursor-2",
      };
    });

    const page = await instance.listMessages("ses_1", { limit: 5, before: "cursor-1" });
    expect(page.nextCursor).toBe("cursor-2");
    expect(page.messages).toHaveLength(2);
    const user = page.messages[0];
    expect(user?.info).toEqual({
      id: "msg_1",
      role: "user",
      sessionID: "ses_1",
      time: { created: 100 },
    });
    expect(user?.info).not.toHaveProperty("extraRawField");
    const parts = user?.parts ?? [];
    expect(parts.map((part) => part.type)).toEqual(["text", "file", "tool", "mystery"]);
    const textPart = parts[0];
    expect(textPart?.truncation).toMatchObject({ fields: ["text"] });
    expect((textPart?.truncation as { omittedBytes?: number })?.omittedBytes ?? 0).toBeGreaterThan(
      0,
    );
    expect(Buffer.byteLength(String(textPart?.text ?? ""), "utf8")).toBeLessThanOrEqual(64 * 1024);
    const filePart = parts[1];
    expect(filePart?.url).toBe("");
    expect(filePart?.truncated).toBe(true);
    const toolPart = parts[2];
    expect(toolPart?.truncation).toBeDefined();
    expect(parts[3]).toEqual({ type: "mystery", id: "p4", payload: "kept" });
    expect(JSON.stringify(page)).not.toContain("data:image");
    expect(page.messages[1]?.info.parentID).toBe("msg_1");
  });

  it("enforces the projected 8 MiB response cap and degrades paged reads", async () => {
    const { transport, adapter: instance } = adapter();
    const bigError = "e".repeat(1_000_000);
    transport.on("messages.list", (params) => {
      const limit = typeof params.limit === "number" ? params.limit : 1;
      return {
        messages: Array.from({ length: limit }, (_, index) => ({
          info: { id: `msg_${index}`, role: "assistant", error: bigError },
          parts: [],
        })),
      };
    });
    const page = await instance.listMessages("ses_1", { limit: 9 });
    expect(page.messages.length).toBeLessThan(9);
    expect(transport.calls.map((call) => call.params.limit)).toEqual([9, 4]);

    const { transport: hugeTransport, adapter: hugeAdapter } = adapter();
    hugeTransport.on("messages.list", () => ({
      messages: [
        {
          info: { id: "msg_huge", role: "assistant", error: "x".repeat(9 * 1024 * 1024) },
          parts: [],
        },
      ],
    }));
    await expect(hugeAdapter.listMessages("ses_1", {})).rejects.toMatchObject({
      code: "messages_too_large",
      status: 502,
    });
    await expect(hugeAdapter.listMessages("ses_1", { limit: 1 })).rejects.toBeInstanceOf(
      LocalAdapterError,
    );
  });

  it("maps send/abort/replies to the plugin RPC method set", async () => {
    const { transport, adapter: instance } = adapter();
    for (const method of [
      "messages.send",
      "session.abort",
      "question.reply",
      "question.reject",
      "permission.reply",
    ]) {
      transport.on(method, () => ({}));
    }
    await instance.sendPrompt({ sessionId: "ses_1", text: "hello", messageID: "msg_1" });
    await instance.abortSession("ses_1");
    await instance.replyQuestion("req_1", [["Yes"]]);
    await instance.rejectQuestion("req_2");
    await instance.replyPermission("req_3", "once");
    await instance.replyPermission("req_4", "reject", "no");
    expect(transport.calls).toEqual([
      {
        method: "messages.send",
        params: { sessionID: "ses_1", text: "hello", messageID: "msg_1" },
      },
      { method: "session.abort", params: { sessionID: "ses_1" } },
      { method: "question.reply", params: { requestID: "req_1", answers: [["Yes"]] } },
      { method: "question.reject", params: { requestID: "req_2" } },
      { method: "permission.reply", params: { requestID: "req_3", reply: "once" } },
      {
        method: "permission.reply",
        params: { requestID: "req_4", reply: "reject", message: "no" },
      },
    ]);
  });

  it("normalizes v1 prompts and truncation flags", async () => {
    const { transport, adapter: instance } = adapter();
    transport.on("prompts.list", () => ({
      questions: Array.from({ length: 51 }, (_, index) => ({
        id: `q_${index}`,
        sessionID: "ses_1",
        questions: [
          {
            header: "Pick",
            question: "Which?",
            options: [{ label: "A", description: "a" }],
            multiple: false,
            custom: true,
          },
        ],
      })),
      permissions: [
        {
          id: "perm_1",
          sessionID: "ses_1",
          permission: "bash",
          patterns: ["ls *"],
          always: ["bash"],
          metadata: { command: "ls" },
        },
      ],
    }));
    const result = await instance.listPrompts();
    expect(result.truncated).toBe(true);
    expect(result.questions).toHaveLength(50);
    expect(result.questions[0]).toMatchObject({
      id: "q_0",
      key: "v1:q_0",
      source: "v1",
      sessionID: "ses_1",
      tooLarge: false,
    });
    expect(result.permissions).toEqual([
      {
        key: "v1:perm_1",
        id: "perm_1",
        sessionID: "ses_1",
        permission: "bash",
        patterns: ["ls *"],
        metadata: { command: "ls" },
        always: ["bash"],
        source: "v1",
        tool: undefined,
      },
    ]);

    const { transport: badTransport, adapter: badAdapter } = adapter();
    badTransport.on("prompts.list", () => ({ questions: "nope", permissions: [] }));
    await expect(badAdapter.listPrompts()).rejects.toMatchObject({
      code: "plugin_protocol_error",
    });
  });

  it("projects raw events with a private stateful projector and no app extras", () => {
    const { adapter: instance } = adapter();
    const status = instance.projectEvent({
      id: "evt_1",
      type: "session.status",
      properties: { sessionID: "ses_1", status: { type: "busy" } },
    });
    expect(status).toEqual([
      { type: "session.status", sessionID: "ses_1", status: { type: "busy" } },
      { type: "session.activity", sessionID: "ses_1", cause: "status" },
    ]);
    expect(
      instance.projectEvent({
        id: "evt_1",
        type: "session.status",
        properties: { sessionID: "ses_1", status: { type: "busy" } },
      }),
    ).toEqual([]);

    const messageEvents = instance.projectEvent({
      type: "message.updated",
      properties: {
        info: {
          id: "msg_1",
          role: "assistant",
          sessionID: "ses_1",
          time: { created: 1, completed: 2 },
        },
      },
    });
    expect(messageEvents[0]).toMatchObject({
      type: "message.updated",
      sessionID: "ses_1",
      messageID: "msg_1",
      role: "assistant",
    });
    expect(messageEvents[0]).not.toHaveProperty("attachments");
    expect(messageEvents[0]).not.toHaveProperty("handoff");

    const partEvents = instance.projectEvent({
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_1",
          sessionID: "ses_1",
          messageID: "msg_1",
          type: "text",
          text: "stream this",
        },
      },
    });
    expect(partEvents[0]).toMatchObject({
      type: "message.part.updated",
      sessionID: "ses_1",
      messageID: "msg_1",
      partID: "part_1",
      partType: "text",
    });

    const questionEvents = instance.projectEvent({
      type: "question.asked",
      properties: {
        id: "q_1",
        sessionID: "ses_1",
        questions: [{ header: "H", question: "Q?", options: [{ label: "A", description: "" }] }],
      },
    });
    expect(questionEvents[0]).toMatchObject({
      type: "question.asked",
      request: { id: "q_1", source: "v1", sessionID: "ses_1" },
    });

    const permissionEvents = instance.projectEvent({
      type: "permission.asked",
      properties: {
        id: "perm_1",
        sessionID: "ses_1",
        permission: "bash",
        patterns: ["ls"],
        always: [],
        metadata: {},
      },
    });
    expect(permissionEvents[0]).toMatchObject({
      type: "permission.asked",
      request: { id: "perm_1", source: "v1", permission: "bash" },
    });
  });

  it("rejects malformed RPC results with plugin_protocol_error", async () => {
    const { transport, adapter: instance } = adapter();
    transport.on("messages.list", () => ({ messages: "no" }));
    await expect(instance.listMessages("ses_1", {})).rejects.toMatchObject({
      code: "plugin_protocol_error",
    });
    const { transport: badTransport, adapter: badAdapter } = adapter();
    badTransport.on("sessions.list", () => ({}));
    await expect(badAdapter.listSessions()).rejects.toMatchObject({
      code: "plugin_protocol_error",
    });
  });
});
