import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code: number | undefined; reason: string | undefined }> = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data?: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const existing = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    existing.add(listener);
    this.listeners.set(type, existing);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  private emit(type: string, event: unknown): void {
    const listeners = [...(this.listeners.get(type) ?? [])];
    for (const listener of listeners) listener(event);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    if (this.readyState === 0 || this.readyState === 1) this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  receive(frame: unknown): void {
    const data = typeof frame === "string" ? frame : JSON.stringify(frame);
    this.emit("message", { data });
  }

  serverClose(code: number, reason: string): void {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  serverError(): void {
    this.emit("error", {});
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map((entry) => JSON.parse(entry) as Record<string, unknown>);
  }

  pongFrames(): number {
    return this.frames().filter((frame) => frame.type === "pong").length;
  }
}

interface FetchCall {
  readonly url: URL;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function parseFetchUrl(input: unknown): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return new URL(input.href);
  if (typeof input === "object" && input !== null && "url" in input) {
    const raw = (input as { readonly url?: unknown }).url;
    if (typeof raw === "string") return new URL(raw);
  }
  return new URL(String(input));
}

function normalizeHeaders(headers: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (headers === undefined || headers === null) return result;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value;
    });
    return result;
  }
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        result[entry[0].toLowerCase()] = entry[1];
      }
    }
    return result;
  }
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string") result[key.toLowerCase()] = value;
    }
  }
  return result;
}

function parseBody(body: unknown): unknown {
  if (typeof body !== "string" || body.length === 0) return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

function installFetch(handler: (url: URL, call: FetchCall) => Promise<Response> | Response): {
  readonly calls: FetchCall[];
  readonly fetchMock: ReturnType<typeof vi.fn>;
} {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = parseFetchUrl(input);
    const call: FetchCall = {
      url,
      method: init?.method ?? "GET",
      headers: normalizeHeaders(init?.headers),
      body: parseBody(init?.body),
    };
    calls.push(call);
    return await handler(url, call);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

function healthResponse(version = "1.19.3", healthy = true): Response {
  return new Response(JSON.stringify({ healthy, version }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function jsonResponse(value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function createFakeClient() {
  const list = vi.fn(async (): Promise<unknown> => ({ data: [], error: undefined }));
  const status = vi.fn(async (): Promise<unknown> => ({ data: {}, error: undefined }));
  const create = vi.fn(
    async (_options: unknown): Promise<unknown> => ({
      data: { id: "ses_new", title: "New session" },
      error: undefined,
    }),
  );
  const promptAsync = vi.fn(
    async (_options: unknown): Promise<unknown> => ({ data: undefined, error: undefined }),
  );
  const abort = vi.fn(
    async (_options: unknown): Promise<unknown> => ({ data: true, error: undefined }),
  );
  return {
    client: { session: { list, status, create, promptAsync, abort } },
    mocks: { list, status, create, promptAsync, abort },
  };
}

function makeInput(client: unknown, overrides: Record<string, unknown> = {}) {
  const directory = typeof overrides.directory === "string" ? overrides.directory : "/work/repo";
  return {
    client,
    project: { id: "prj_1", worktree: directory },
    directory,
    worktree: directory,
    serverUrl: new URL("http://127.0.0.1:4096"),
    ...overrides,
  };
}

async function loadPlugin() {
  const module = await import("../src/local-plugin/hanse.ts");
  return module.default;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

async function settle(rounds = 40): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

function frameByResponseId(ws: FakeWebSocket, id: string): Record<string, unknown> | undefined {
  return ws.frames().find((frame) => frame.type === "response" && frame.id === id);
}

async function requestRpc(
  ws: FakeWebSocket,
  id: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  ws.receive({ type: "request", id, method, params });
  await waitFor(() => frameByResponseId(ws, id) !== undefined);
  const response = frameByResponseId(ws, id);
  if (response === undefined) throw new Error(`missing response ${id}`);
  return response;
}

const activeHooks: Array<{ dispose(): Promise<void> }> = [];

async function rememberHooks<T extends { dispose(): Promise<void> }>(hooks: T): Promise<T> {
  activeHooks.push(hooks);
  return hooks;
}

beforeEach(() => {
  vi.stubEnv("HANSE_PLUGIN_URL", "");
  vi.stubEnv("HANSE_PLUGIN_TOKEN", "");
  vi.stubEnv("OPENCODE_SERVER_PASSWORD", "");
  vi.stubEnv("OPENCODE_SERVER_USERNAME", "");
  FakeWebSocket.instances = [];
  activeHooks.length = 0;
});

afterEach(async () => {
  for (const hooks of activeHooks.splice(0)) {
    try {
      await hooks.dispose();
    } catch {
      // ignore clean-up failures in tests
    }
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  FakeWebSocket.instances = [];
});

describe("local OpenCode plugin", () => {
  it("logs one warning and no-ops when configuration is missing without logging the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { fetchMock } = installFetch(() => healthResponse());
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();

    const hooks = await rememberHooks(
      await plugin(makeInput(client), { token: "secret-plugin-token" }),
    );
    await hooks.event({
      event: { type: "session.status", properties: { sessionID: "ses_1" } },
    });
    await hooks.dispose();

    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).not.toContain("secret-plugin-token");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("uses env fallback, authenticates health, scopes requests by directory, and sends hello", async () => {
    vi.stubEnv("HANSE_PLUGIN_URL", "http://hanse.local:8787/");
    vi.stubEnv("HANSE_PLUGIN_TOKEN", "plug-env-token");
    vi.stubEnv("OPENCODE_SERVER_PASSWORD", "secret-pass");
    const { calls } = installFetch((url) => {
      if (url.pathname === "/global/health") return healthResponse();
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();

    const hooks = await rememberHooks(await plugin(makeInput(client), { label: "laptop" }));
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");

    expect(calls).toHaveLength(1);
    const healthCall = calls[0];
    expect(healthCall?.method).toBe("GET");
    expect(healthCall?.url.pathname).toBe("/global/health");
    const encodedDirectory = encodeURIComponent("/work/repo");
    expect(healthCall?.url.searchParams.get("directory")).toBe("/work/repo");
    expect(healthCall?.url.toString()).toContain(`directory=${encodeURIComponent("/work/repo")}`);
    expect(healthCall?.headers["x-opencode-directory"]).toBe(encodedDirectory);
    expect(healthCall?.headers.authorization).toBe(
      `Basic ${Buffer.from("opencode:secret-pass", "utf8").toString("base64")}`,
    );
    expect(ws.url).toBe("ws://hanse.local:8787/api/local/link");

    ws.open();
    expect(ws.frames()).toHaveLength(1);
    expect(ws.frames()[0]).toEqual({
      type: "hello",
      protocol: 1,
      token: "plug-env-token",
      pluginVersion: "0.1.0",
      harness: { id: "opencode", version: "1.19.3" },
      project: { id: "prj_1", directory: "/work/repo", worktree: "/work/repo" },
      label: "laptop",
    });

    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });
    ws.receive({ type: "ping" });
    expect(ws.pongFrames()).toBe(1);
    await hooks.dispose();
  });

  it("uses the configured Basic auth username and omits Authorization without a password", async () => {
    vi.stubEnv("OPENCODE_SERVER_PASSWORD", "pw");
    vi.stubEnv("OPENCODE_SERVER_USERNAME", "alice");
    const first = installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const clientOne = createFakeClient();
    const hooksOne = await rememberHooks(
      await plugin(makeInput(clientOne.client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await waitFor(() => first.calls.length === 1);
    expect(first.calls[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from("alice:pw", "utf8").toString("base64")}`,
    );
    await hooksOne.dispose();

    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
    vi.stubEnv("OPENCODE_SERVER_PASSWORD", "");
    vi.stubEnv("OPENCODE_SERVER_USERNAME", "alice");
    const second = installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const clientTwo = createFakeClient();
    await rememberHooks(
      await plugin(makeInput(clientTwo.client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await waitFor(() => second.calls.length === 1);
    expect(second.calls[0]?.headers.authorization).toBeUndefined();
    expect(second.calls[0]?.headers["x-opencode-directory"]).toBe(encodeURIComponent("/work/repo"));
  });

  it("does not connect when health is unreadable and retries with bounded backoff", async () => {
    vi.useFakeTimers();
    let healthAttempts = 0;
    installFetch((url) => {
      if (url.pathname !== "/global/health") return new Response("not found", { status: 404 });
      healthAttempts += 1;
      if (healthAttempts <= 2) return healthResponse("1.19.3", false);
      return healthResponse();
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();

    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    expect(healthAttempts).toBe(1);
    expect(FakeWebSocket.instances).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(999);
    expect(healthAttempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(healthAttempts).toBe(2);
    expect(FakeWebSocket.instances).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1999);
    expect(healthAttempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(healthAttempts).toBe(3);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await hooks.dispose();
  });

  it("serves all RPC methods with SDK options and raw v1 HTTP endpoints", async () => {
    const { calls } = installFetch((url, call) => {
      if (url.pathname === "/global/health") return healthResponse();
      if (url.pathname === "/question" && call.method === "GET") {
        return jsonResponse([{ id: "q_1", sessionID: "ses_1", questions: [] }]);
      }
      if (url.pathname === "/permission" && call.method === "GET") {
        return jsonResponse([{ id: "p_1", sessionID: "ses_1" }]);
      }
      if (url.pathname === "/session/ses_1/message" && call.method === "GET") {
        return jsonResponse([{ info: { id: "msg_1", role: "user" }, parts: [] }], {
          "x-next-cursor": "cursor-2",
        });
      }
      if (url.pathname === "/question/q_1/reply" && call.method === "POST") {
        return jsonResponse(true);
      }
      if (url.pathname === "/question/q_1/reject" && call.method === "POST") {
        return jsonResponse(true);
      }
      if (url.pathname === "/permission/p_1/reply" && call.method === "POST") {
        return jsonResponse(true);
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client, mocks } = createFakeClient();
    mocks.list.mockResolvedValue({ data: [{ id: "ses_1", title: "One" }], error: undefined });
    mocks.status.mockResolvedValue({ data: { ses_1: { type: "busy" } }, error: undefined });
    mocks.create.mockResolvedValue({
      data: { id: "ses_new", title: "Created" },
      error: undefined,
    });
    mocks.promptAsync.mockResolvedValue({ data: undefined, error: undefined });
    mocks.abort.mockResolvedValue({ data: true, error: undefined });

    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.open();
    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });

    const listResponse = await requestRpc(ws, "r1", "sessions.list", {});
    expect(listResponse).toEqual({
      type: "response",
      id: "r1",
      ok: true,
      result: { sessions: [{ id: "ses_1", title: "One" }] },
    });
    expect(mocks.list).toHaveBeenCalledTimes(1);

    const statusResponse = await requestRpc(ws, "r2", "sessions.status", {});
    expect(statusResponse).toEqual({
      type: "response",
      id: "r2",
      ok: true,
      result: { statuses: { ses_1: { type: "busy" } } },
    });

    const createResponse = await requestRpc(ws, "r3", "sessions.create", { title: "Created" });
    expect(createResponse).toEqual({
      type: "response",
      id: "r3",
      ok: true,
      result: { id: "ses_new", title: "Created" },
    });
    expect(mocks.create).toHaveBeenCalledWith({ body: { title: "Created" } });

    const messagesResponse = await requestRpc(ws, "r4", "messages.list", {
      sessionID: "ses_1",
      limit: 5,
      before: "cursor-1",
    });
    expect(messagesResponse).toEqual({
      type: "response",
      id: "r4",
      ok: true,
      result: {
        messages: [{ info: { id: "msg_1", role: "user" }, parts: [] }],
        nextCursor: "cursor-2",
      },
    });
    const messagesCall = calls.find(
      (call) => call.method === "GET" && call.url.pathname === "/session/ses_1/message",
    );
    expect(messagesCall).toBeDefined();
    expect(messagesCall?.url.searchParams.get("limit")).toBe("5");
    expect(messagesCall?.url.searchParams.get("before")).toBe("cursor-1");
    expect(messagesCall?.url.searchParams.get("directory")).toBe("/work/repo");
    expect(messagesCall?.headers["x-opencode-directory"]).toBe(encodeURIComponent("/work/repo"));

    const sendResponse = await requestRpc(ws, "r5", "messages.send", {
      sessionID: "ses_1",
      text: "hello",
      messageID: "msg_1",
    });
    expect(sendResponse).toEqual({ type: "response", id: "r5", ok: true, result: {} });
    expect(mocks.promptAsync).toHaveBeenCalledWith({
      path: { id: "ses_1" },
      body: {
        messageID: "msg_1",
        parts: [{ type: "text", text: "hello" }],
      },
    });

    const abortResponse = await requestRpc(ws, "r6", "session.abort", { sessionID: "ses_1" });
    expect(abortResponse).toEqual({ type: "response", id: "r6", ok: true, result: {} });
    expect(mocks.abort).toHaveBeenCalledWith({ path: { id: "ses_1" } });

    const promptsResponse = await requestRpc(ws, "r7", "prompts.list", {});
    expect(promptsResponse).toEqual({
      type: "response",
      id: "r7",
      ok: true,
      result: {
        questions: [{ id: "q_1", sessionID: "ses_1", questions: [] }],
        permissions: [{ id: "p_1", sessionID: "ses_1" }],
      },
    });
    const questionListCall = calls.find(
      (call) => call.method === "GET" && call.url.pathname === "/question",
    );
    const permissionListCall = calls.find(
      (call) => call.method === "GET" && call.url.pathname === "/permission",
    );
    expect(questionListCall?.url.searchParams.get("directory")).toBe("/work/repo");
    expect(permissionListCall?.url.searchParams.get("directory")).toBe("/work/repo");

    const questionReplyResponse = await requestRpc(ws, "r8", "question.reply", {
      requestID: "q_1",
      answers: [["Yes"]],
    });
    expect(questionReplyResponse).toEqual({ type: "response", id: "r8", ok: true, result: {} });
    const questionReplyCall = calls.find(
      (call) => call.method === "POST" && call.url.pathname === "/question/q_1/reply",
    );
    expect(questionReplyCall?.body).toEqual({ answers: [["Yes"]] });
    expect(questionReplyCall?.url.searchParams.get("directory")).toBeNull();
    expect(questionReplyCall?.headers["x-opencode-directory"]).toBe(
      encodeURIComponent("/work/repo"),
    );

    const questionRejectResponse = await requestRpc(ws, "r9", "question.reject", {
      requestID: "q_1",
    });
    expect(questionRejectResponse).toEqual({
      type: "response",
      id: "r9",
      ok: true,
      result: {},
    });
    const questionRejectCall = calls.find(
      (call) => call.method === "POST" && call.url.pathname === "/question/q_1/reject",
    );
    expect(questionRejectCall?.body).toBeUndefined();

    const permissionReplyResponse = await requestRpc(ws, "r10", "permission.reply", {
      requestID: "p_1",
      reply: "reject",
      message: "not now",
    });
    expect(permissionReplyResponse).toEqual({
      type: "response",
      id: "r10",
      ok: true,
      result: {},
    });
    const permissionReplyCall = calls.find(
      (call) => call.method === "POST" && call.url.pathname === "/permission/p_1/reply",
    );
    expect(permissionReplyCall?.body).toEqual({ reply: "reject", message: "not now" });
    await hooks.dispose();
  });

  it("supports raw client fallbacks and returns typed errors for invalid or failed RPCs", async () => {
    installFetch((url) => {
      if (url.pathname === "/global/health") return healthResponse();
      if (url.pathname === "/question") return jsonResponse([]);
      if (url.pathname === "/permission") return jsonResponse([]);
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client, mocks } = createFakeClient();
    mocks.list.mockResolvedValue([{ id: "ses_raw" }]);
    mocks.status.mockResolvedValue({ ses_raw: { type: "idle" } });
    mocks.create.mockResolvedValue({ id: "ses_created", title: "Raw" });
    mocks.promptAsync.mockResolvedValue(undefined);
    mocks.abort.mockResolvedValue(true);

    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.open();
    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });

    expect(await requestRpc(ws, "raw1", "sessions.list", {})).toEqual({
      type: "response",
      id: "raw1",
      ok: true,
      result: { sessions: [{ id: "ses_raw" }] },
    });
    expect(await requestRpc(ws, "raw2", "sessions.status", {})).toEqual({
      type: "response",
      id: "raw2",
      ok: true,
      result: { statuses: { ses_raw: { type: "idle" } } },
    });
    expect(await requestRpc(ws, "raw3", "sessions.create", {})).toEqual({
      type: "response",
      id: "raw3",
      ok: true,
      result: { id: "ses_created", title: "Raw" },
    });
    expect(
      await requestRpc(ws, "raw4", "messages.send", {
        sessionID: "ses_1",
        text: "hi",
        messageID: "msg_1",
      }),
    ).toEqual({ type: "response", id: "raw4", ok: true, result: {} });
    expect(await requestRpc(ws, "raw5", "session.abort", { sessionID: "ses_1" })).toEqual({
      type: "response",
      id: "raw5",
      ok: true,
      result: {},
    });

    const unknown = await requestRpc(ws, "err1", "nope.method", {});
    expect(unknown.ok).toBe(false);
    expect((unknown.error as { code?: string }).code).toBe("unsupported_method");

    const invalid = await requestRpc(ws, "err2", "messages.list", {});
    expect(invalid.ok).toBe(false);
    expect((invalid.error as { code?: string }).code).toBe("invalid_params");

    mocks.promptAsync.mockResolvedValue({
      data: undefined,
      error: { name: "NotFoundError", data: { message: "session gone" }, status: 404 },
    });
    const notFound = await requestRpc(ws, "err3", "messages.send", {
      sessionID: "ses_missing",
      text: "hi",
      messageID: "msg_2",
    });
    expect(notFound.ok).toBe(false);
    expect(notFound.error).toMatchObject({ code: "session_not_found", message: "session gone" });
    await hooks.dispose();
  });

  it("buffers pre-welcome events within the bounded queue and forwards raw events after welcome", async () => {
    installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();

    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.open();

    for (let index = 0; index < 300; index += 1) {
      await hooks.event({
        event: {
          id: `evt_${index}`,
          type: "test.tick",
          properties: { index },
        },
      });
    }
    expect(ws.frames()).toHaveLength(1);

    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });
    const framesAfterWelcome = ws.frames();
    const dropped = framesAfterWelcome.find((frame) => frame.type === "events.dropped");
    expect(dropped).toMatchObject({ type: "events.dropped", count: 44 });
    expect(typeof dropped?.reason).toBe("string");
    const events = framesAfterWelcome.filter((frame) => frame.type === "event");
    expect(events).toHaveLength(256);
    expect(events[0]).toEqual({
      type: "event",
      event: {
        id: "evt_44",
        type: "test.tick",
        properties: { index: 44 },
      },
    });
    expect(events[255]).toEqual({
      type: "event",
      event: {
        id: "evt_299",
        type: "test.tick",
        properties: { index: 299 },
      },
    });

    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "ses_1", status: { type: "idle" } },
      },
    });
    const last = ws.frames().at(-1);
    expect(last).toEqual({
      type: "event",
      event: {
        type: "session.status",
        properties: { sessionID: "ses_1", status: { type: "idle" } },
      },
    });
    await hooks.dispose();
  });

  it("replies pong to ping and resets the last-seen timer on any frame", async () => {
    vi.useFakeTimers();
    installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();
    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.open();
    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });

    await vi.advanceTimersByTimeAsync(30_000);
    ws.receive({ type: "ping" });
    expect(ws.pongFrames()).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.closeCalls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(ws.closeCalls).toHaveLength(1);
    expect(ws.closeCalls[0]?.reason).toBe("heartbeat_timeout");
    await hooks.dispose();
  });

  it("reconnects with bounded backoff after a disconnect and stops on fatal close reasons", async () => {
    vi.useFakeTimers();
    installFetch((url, call) => {
      expect(call.method).toBe("GET");
      if (url.pathname === "/global/health") return healthResponse();
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();
    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);

    const delays = [1_000, 2_000, 5_000, 10_000, 30_000, 30_000];
    for (const delay of delays) {
      const currentIndex = FakeWebSocket.instances.length - 1;
      const current = FakeWebSocket.instances[currentIndex];
      if (current === undefined) throw new Error("missing current socket");
      current.serverClose(1006, "");
      const expectedCount = FakeWebSocket.instances.length + 1;
      await vi.advanceTimersByTimeAsync(delay - 1);
      await settle();
      expect(FakeWebSocket.instances.length).toBe(expectedCount - 1);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(FakeWebSocket.instances.length).toBe(expectedCount);
    }

    vi.useRealTimers();
    const drainIndex = FakeWebSocket.instances.length - 1;
    const drainSocket = FakeWebSocket.instances[drainIndex];
    if (drainSocket === undefined) throw new Error("missing drain socket");
    drainSocket.open();
    drainSocket.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });
    const beforeDrain = FakeWebSocket.instances.length;
    drainSocket.serverClose(1012, "drain");
    await vi.waitFor(() => FakeWebSocket.instances.length === beforeDrain + 1);

    const replacedSocket = FakeWebSocket.instances.at(-1);
    if (replacedSocket === undefined) throw new Error("missing replacement socket");
    const countBeforeReplaced = FakeWebSocket.instances.length;
    replacedSocket.serverClose(4001, "duplicate_replaced");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(FakeWebSocket.instances.length).toBe(countBeforeReplaced);

    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances.length).toBe(countBeforeReplaced);
    await hooks.dispose();
  });

  it("stops reconnecting on invalid token or unsupported version closes", async () => {
    vi.useFakeTimers();
    installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();
    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.serverClose(4005, "invalid_plugin_token");
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
    await hooks.dispose();

    FakeWebSocket.instances = [];
    const pluginTwo = await loadPlugin();
    const { client: clientTwo } = createFakeClient();
    const hooksTwo = await rememberHooks(
      await pluginTwo(makeInput(clientTwo), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    const wsTwo = FakeWebSocket.instances[0];
    if (wsTwo === undefined) throw new Error("missing fake socket");
    wsTwo.serverClose(4003, "unsupported_harness_version");
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
    await hooksTwo.dispose();
  });

  it("dispose closes the socket and clears timers without reconnecting", async () => {
    vi.useFakeTimers();
    installFetch((url) =>
      url.pathname === "/global/health" ? healthResponse() : new Response("", { status: 404 }),
    );
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();
    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    const ws = FakeWebSocket.instances[0];
    if (ws === undefined) throw new Error("missing fake socket");
    ws.open();
    ws.receive({
      type: "welcome",
      protocol: 1,
      targetId: "lt_1",
      capabilities: {},
      heartbeatMs: 20_000,
    });
    await hooks.dispose();
    expect(ws.closeCalls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    const framesBefore = ws.sent.length;
    ws.serverClose(1012, "drain");
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws.sent.length).toBe(framesBefore);
  });

  it("cancels pending health request timers on dispose", async () => {
    vi.useFakeTimers();
    installFetch(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const plugin = await loadPlugin();
    const { client } = createFakeClient();
    const hooks = await rememberHooks(
      await plugin(makeInput(client), {
        url: "http://hanse.local:8787",
        token: "tok",
      }),
    );
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
    await hooks.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });
});
