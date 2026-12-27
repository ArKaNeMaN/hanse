import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitService } from "../src/git/service.js";
import { isLongLivedStreamPath } from "../src/http/deploy.js";
import type { HttpDeps } from "../src/http/handler.js";
import { createHttpServer } from "../src/http/server.js";
import { createPrincipal } from "../src/identity/principals.js";
import { LocalInstanceService } from "../src/local/service.js";
import { createPluginToken } from "../src/local/tokens.js";
import type { Logger } from "../src/logging/logger.js";
import { mintAgentToken } from "../src/mcp/agent-tokens.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";
import { WsClient } from "./ws-client.js";

const dirs: string[] = [];
const servers: Server[] = [];
const databases: SqliteDatabase[] = [];
const clients: WsClient[] = [];
const services: LocalInstanceService[] = [];
const serverSockets: Array<{ destroy(): void }> = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    try {
      client.destroy();
    } catch {
      // already closed
    }
  }
  for (const service of services.splice(0)) {
    service.dispose();
  }
  for (const socket of serverSockets.splice(0)) {
    try {
      socket.destroy();
    } catch {
      // already destroyed
    }
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

class RpcErrorResult {
  readonly code: string;
  readonly message: string;

  constructor(code: string, message: string) {
    this.code = code;
    this.message = message;
  }
}

type RpcHandler = ((params: Record<string, unknown>) => unknown | Promise<unknown>) | "ignore";

interface PluginRequest {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

class FakePlugin {
  readonly #client: WsClient;
  readonly #handlers: Map<string, RpcHandler>;
  readonly requests: PluginRequest[] = [];
  readonly targetId: string;
  #running = true;

  private constructor(client: WsClient, handlers: Map<string, RpcHandler>, targetId: string) {
    this.#client = client;
    this.#handlers = handlers;
    this.targetId = targetId;
    void this.#loop();
  }

  static async connect(
    port: number,
    token: string,
    handlers: Map<string, RpcHandler>,
  ): Promise<FakePlugin> {
    const client = await WsClient.connect({ port, path: "/api/local/link" });
    clients.push(client);
    client.send(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        token,
        pluginVersion: "0.1.0",
        harness: { id: "opencode", version: "1.19.3" },
        project: {
          id: "prj_1",
          name: "repo",
          directory: "/work/repo",
          worktree: "/work/repo",
        },
        label: "repo",
      }),
    );
    const welcome = JSON.parse((await client.nextText()).toString()) as {
      type: string;
      targetId: string;
    };
    if (welcome.type !== "welcome") throw new Error("expected welcome");
    return new FakePlugin(client, handlers, welcome.targetId);
  }

  setHandler(method: string, handler: RpcHandler): void {
    this.#handlers.set(method, handler);
  }

  send(frame: Record<string, unknown>): void {
    this.#client.send(JSON.stringify(frame));
  }

  stop(): void {
    this.#running = false;
    this.#client.destroy();
  }

  async #loop(): Promise<void> {
    while (this.#running) {
      let frame: { opcode: number; payload: Buffer };
      try {
        frame = await this.#client.nextMessage(50);
      } catch (error) {
        if (!this.#running) return;
        const message = error instanceof Error ? error.message : String(error);
        if (/timed out/i.test(message)) continue;
        return;
      }
      if (frame.opcode !== 0x1) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (parsed.type === "ping") {
        this.send({ type: "pong" });
        continue;
      }
      if (parsed.type !== "request") continue;
      const id = String(parsed.id ?? "");
      const method = String(parsed.method ?? "");
      const params =
        typeof parsed.params === "object" && parsed.params !== null
          ? (parsed.params as Record<string, unknown>)
          : {};
      this.requests.push({ id, method, params });
      const handler = this.#handlers.get(method);
      if (handler === undefined || handler === "ignore") continue;
      try {
        const result = await handler(params);
        if (result instanceof RpcErrorResult) {
          this.send({
            type: "response",
            id,
            ok: false,
            error: { code: result.code, message: result.message },
          });
        } else {
          this.send({ type: "response", id, ok: true, result });
        }
      } catch (error) {
        this.send({
          type: "response",
          id,
          ok: false,
          error: {
            code: "local_request_failed",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    }
  }
}

interface LogEntry {
  level: string;
  message: string;
  fields: Record<string, unknown> | undefined;
}

function captureLogger(entries: LogEntry[]): Logger {
  const push = (level: string) => (message: string, fields?: Record<string, unknown>) => {
    entries.push({ level, message, fields });
  };
  return {
    debug: push("debug"),
    info: push("info"),
    warn: push("warn"),
    error: push("error"),
  };
}

function defaultHandlers(): Map<string, RpcHandler> {
  const qBig = {
    id: "q_big",
    sessionID: "ses_1",
    questions: Array.from({ length: 101 }, () => ({
      header: "H",
      question: "Q",
      options: [{ label: "A", description: "" }],
    })),
  };
  return new Map<string, RpcHandler>([
    [
      "sessions.list",
      () => ({
        sessions: [
          { id: "ses_1", title: "One", time: { created: 10, updated: 20 } },
          { id: "ses_2", title: "Child", parentID: "ses_1" },
        ],
      }),
    ],
    ["sessions.status", () => ({ statuses: { ses_1: { type: "busy", attempt: 2 } } })],
    ["sessions.create", (params) => ({ id: "ses_new", title: params.title ?? "New session" })],
    [
      "messages.list",
      (params) => ({
        messages: [
          {
            info: {
              id: "msg_u",
              role: "user",
              sessionID: "ses_1",
              time: { created: 5 },
            },
            parts: [{ id: "p_u", type: "text", text: "Hi" }],
          },
          {
            info: {
              id: "msg_a",
              role: "assistant",
              sessionID: "ses_1",
              time: { created: 10, completed: 20 },
              finish: "stop",
            },
            parts: [{ id: "p_a", type: "text", text: "Hello" }],
          },
        ],
        ...(params.limit === undefined ? {} : { nextCursor: "cur_next" }),
      }),
    ],
    ["messages.send", () => ({})],
    ["session.abort", () => ({})],
    [
      "prompts.list",
      () => ({
        questions: [
          {
            id: "q_1",
            sessionID: "ses_1",
            questions: [
              {
                header: "Pick",
                question: "Which?",
                options: [
                  { label: "A", description: "first" },
                  { label: "B", description: "second" },
                ],
                multiple: false,
                custom: false,
              },
            ],
          },
          qBig,
        ],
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
      }),
    ],
    ["question.reply", () => ({})],
    ["question.reject", () => ({})],
    ["permission.reply", () => ({})],
  ]);
}

interface FixtureOptions {
  connectPlugin?: boolean;
  writeArtifact?: boolean;
  pluginArtifactPath?: string;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  offlineTimeoutMs?: number;
  rpcMutationTimeoutMs?: number;
  rpcReadTimeoutMs?: number;
  revokeRecheckMs?: number;
  subscriberCap?: number;
  handlers?: Map<string, RpcHandler>;
}

interface Fixture {
  readonly dir: string;
  readonly db: SqliteDatabase;
  readonly service: LocalInstanceService;
  readonly port: number;
  readonly token: string;
  readonly tokenId: string;
  readonly humanToken: string;
  readonly plugin: FakePlugin | undefined;
  readonly handlers: Map<string, RpcHandler>;
  readonly logs: LogEntry[];
  readonly artifactPath: string;
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-local-api-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const created = createPluginToken(db, "laptop");
  const human = createPrincipal(db, { kind: "human", name: "alice" });
  const artifactPath = options.pluginArtifactPath ?? path.join(dir, "hanse-local.js");
  if (options.writeArtifact !== false) {
    writeFileSync(artifactPath, "export default function hanse() {}\n", "utf8");
  }
  const logs: LogEntry[] = [];
  const service = new LocalInstanceService({
    db,
    logger: captureLogger(logs),
    pluginArtifactPath: artifactPath,
    ...(options.helloTimeoutMs === undefined ? {} : { helloTimeoutMs: options.helloTimeoutMs }),
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.offlineTimeoutMs === undefined
      ? {}
      : { offlineTimeoutMs: options.offlineTimeoutMs }),
    ...(options.rpcMutationTimeoutMs === undefined
      ? {}
      : { rpcMutationTimeoutMs: options.rpcMutationTimeoutMs }),
    ...(options.rpcReadTimeoutMs === undefined
      ? {}
      : { rpcReadTimeoutMs: options.rpcReadTimeoutMs }),
    ...(options.revokeRecheckMs === undefined ? {} : { revokeRecheckMs: options.revokeRecheckMs }),
    ...(options.subscriberCap === undefined ? {} : { subscriberCap: options.subscriberCap }),
  });
  services.push(service);
  const deps: HttpDeps = {
    db,
    workspaceRoot: dir,
    git: new GitService({ workspaceRoot: dir }),
    getProjects: () => [],
    local: service,
  };
  const server = createHttpServer(deps);
  server.on("connection", (socket) => serverSockets.push(socket));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const handlers = options.handlers ?? defaultHandlers();
  const plugin =
    options.connectPlugin === false
      ? undefined
      : await FakePlugin.connect(address.port, created.token, handlers);
  return {
    dir,
    db,
    service,
    port: address.port,
    token: created.token,
    tokenId: created.id,
    humanToken: human.token,
    plugin,
    handlers,
    logs,
    artifactPath,
  };
}

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  json: Record<string, unknown>;
}

function request(
  f: Fixture,
  method: string,
  urlPath: string,
  options: {
    auth?: "human" | "plugin" | "agent" | "none";
    token?: string;
    cookie?: string;
    body?: string;
    headers?: Record<string, string>;
    bodyBuffer?: Buffer;
  } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    const auth = options.auth ?? "human";
    if (options.cookie !== undefined) headers.cookie = options.cookie;
    if (auth !== "none") {
      if (auth === "plugin") headers.authorization = `Bearer ${f.token}`;
      else if (auth === "agent") headers.authorization = `Bearer ${options.token ?? ""}`;
      else if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
      else headers.authorization = `Bearer ${f.humanToken}`;
    } else if (options.token !== undefined) {
      headers.authorization = `Bearer ${options.token}`;
    }
    const body =
      options.bodyBuffer ??
      (options.body === undefined ? undefined : Buffer.from(options.body, "utf8"));
    if (body !== undefined && headers["content-type"] === undefined) {
      headers["content-type"] = "application/json";
    }
    if (body !== undefined) headers["content-length"] = String(body.length);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: f.port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function humanCookie(f: Fixture): string {
  return `hanse_token=${encodeURIComponent(f.humanToken)}`;
}

function disableCapability(f: Fixture, targetId: string, capability: string): void {
  const row = f.db
    .prepare("SELECT capabilities_json AS json FROM local_targets WHERE id = ?")
    .get(targetId) as { json: string };
  const caps = JSON.parse(row.json) as Record<string, boolean>;
  caps[capability] = false;
  f.db
    .prepare("UPDATE local_targets SET capabilities_json = ? WHERE id = ?")
    .run(JSON.stringify(caps), targetId);
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for condition");
}

interface SseFrame {
  kind: "data" | "ping" | "end";
  data?: Record<string, unknown>;
}

interface SseStream {
  status: number;
  headers: IncomingHttpHeaders;
  json?: Record<string, unknown>;
  next(timeoutMs?: number): Promise<SseFrame>;
  close(): void;
}

function openSse(
  f: Fixture,
  urlPath: string,
  options: { auth?: "human" | "plugin" | "none"; cookie?: string; token?: string } = {},
): Promise<SseStream> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { accept: "text/event-stream" };
    const auth = options.auth ?? "human";
    if (options.cookie !== undefined) headers.cookie = options.cookie;
    if (auth === "human") headers.authorization = `Bearer ${options.token ?? f.humanToken}`;
    if (auth === "plugin") headers.authorization = `Bearer ${f.token}`;
    const req = http.request(
      { host: "127.0.0.1", port: f.port, path: urlPath, method: "GET", headers },
      (res) => {
        if ((res.statusCode ?? 0) !== 200) {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown;
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              json,
              next: () => Promise.resolve({ kind: "end" }),
              close: () => undefined,
            });
          });
          return;
        }
        let buffer = "";
        const queue: SseFrame[] = [];
        const waiters: Array<(frame: SseFrame) => void> = [];
        let ended = false;
        const push = (frame: SseFrame): void => {
          const waiter = waiters.shift();
          if (waiter !== undefined) waiter(frame);
          else queue.push(frame);
        };
        const consume = (): void => {
          for (;;) {
            const index = buffer.indexOf("\n\n");
            if (index < 0) return;
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            const lines = block.split("\n").filter((line) => line.length > 0);
            let dataLine: string | undefined;
            let isPing = false;
            for (const line of lines) {
              if (line.startsWith("data:")) dataLine = line.slice(5).trim();
              else if (line.startsWith(":")) isPing = true;
            }
            if (dataLine !== undefined) {
              push({ kind: "data", data: JSON.parse(dataLine) as Record<string, unknown> });
            } else if (isPing) {
              push({ kind: "ping" });
            }
          }
        };
        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          consume();
        });
        res.on("end", () => {
          ended = true;
          push({ kind: "end" });
        });
        res.on("close", () => {
          if (!ended) {
            ended = true;
            push({ kind: "end" });
          }
        });
        resolve({
          status: 200,
          headers: res.headers,
          next: (timeoutMs = 2000) => {
            const queued = queue.shift();
            if (queued !== undefined) return Promise.resolve(queued);
            if (ended) return Promise.resolve({ kind: "end" });
            return new Promise((resolveNext, rejectNext) => {
              const timer = setTimeout(() => {
                rejectNext(new Error("timed out waiting for SSE frame"));
              }, timeoutMs);
              timer.unref?.();
              waiters.push((frame) => {
                clearTimeout(timer);
                resolveNext(frame);
              });
            });
          },
          close: () => {
            req.destroy();
            res.destroy();
          },
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const noStore = (res: JsonResponse): void => {
  expect(res.headers["cache-control"]).toBe("no-store");
};

describe("local API auth and targets", () => {
  it("requires a human principal and list targets sorted with no-store", async () => {
    const f = await fixture();
    const anonymous = await request(f, "GET", "/api/local/targets", { auth: "none" });
    expect(anonymous.status).toBe(401);
    const plugin = await request(f, "GET", "/api/local/targets", { auth: "plugin" });
    expect(plugin.status).toBe(403);
    expect(plugin.json.code).toBe("human_only");
    const agent = createPrincipal(f.db, { kind: "agent", name: "bot" });
    const agentRes = await request(f, "GET", "/api/local/targets", {
      auth: "none",
      headers: { authorization: `Bearer ${agent.token}` },
    });
    expect(agentRes.status).toBe(403);

    const ok = await request(f, "GET", "/api/local/targets");
    expect(ok.status).toBe(200);
    noStore(ok);
    expect(ok.json.targets).toHaveLength(1);
    expect(ok.json.targets[0]).toMatchObject({
      id: f.plugin?.targetId,
      kind: "local",
      label: "repo",
      machine: "laptop",
      online: true,
      contractVersion: 1,
      capabilities: { "messages.send": true },
    });
  });

  it("rejects cross-site mutations and missing UI version on versioned mutations", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const cross = await request(f, "POST", `/api/local/targets/${targetId}/sessions/ses_1/abort`, {
      body: "{}",
      headers: { origin: "http://evil.example" },
    });
    expect(cross.status).toBe(403);
    expect(cross.json.code).toBe("cross_site_request");

    const draft = await request(f, "PUT", `/api/local/targets/${targetId}/sessions/ses_1/draft`, {
      body: JSON.stringify({ text: "hi" }),
    });
    expect(draft.status).toBe(409);
    expect(draft.json.code).toBe("ui_reload_required");
    const deleteIfEmpty = await request(
      f,
      "POST",
      `/api/local/targets/${targetId}/sessions/ses_1/delete-if-empty`,
      { body: "{}" },
    );
    expect(deleteIfEmpty.status).toBe(409);
    expect(deleteIfEmpty.json.code).toBe("ui_reload_required");
  });
});

describe("local API sessions, messages, turn, abort", () => {
  it("lists sessions with status/draft summaries and creates sessions", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    await request(f, "PUT", `/api/local/targets/${targetId}/sessions/ses_1/draft`, {
      body: JSON.stringify({ text: "draft text" }),
      headers: { "x-hanse-ui-version": "2" },
    });
    const list = await request(f, "GET", `/api/local/targets/${targetId}/sessions`);
    expect(list.status).toBe(200);
    noStore(list);
    expect(list.json.sessions).toHaveLength(2);
    expect(list.json.sessions[0]).toMatchObject({
      id: "ses_1",
      title: "One",
      status: { type: "busy", attempt: 2 },
      draft: { hasText: true, attachmentCount: 0, emptyDraft: false },
    });
    expect(list.json.sessions[1]).toMatchObject({
      id: "ses_2",
      parentID: "ses_1",
      status: { type: "idle" },
      draft: { hasText: false, updatedAt: null },
    });

    const created = await request(f, "POST", `/api/local/targets/${targetId}/sessions`, {
      body: JSON.stringify({ title: "  New\nthread  " }),
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ id: "ses_new", title: "New thread" });
    const invalid = await request(f, "POST", `/api/local/targets/${targetId}/sessions`, {
      body: JSON.stringify({ title: "   " }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.json.code).toBe("invalid_title");
  });

  it("validates message pagination and session ids", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const base = `/api/local/targets/${targetId}/sessions/ses_1/messages`;
    for (const [query, code] of [
      ["?limit=0", "invalid_limit"],
      ["?limit=201", "invalid_limit"],
      ["?limit=abc", "invalid_limit"],
      ["?before=cur", "cursor_requires_limit"],
      ["?limit=5&before=%20", "invalid_cursor"],
    ]) {
      const res = await request(f, "GET", `${base}${query}`);
      expect(res.status).toBe(400);
      expect(res.json.code).toBe(code);
      noStore(res);
    }
    const badSession = await request(
      f,
      "GET",
      `/api/local/targets/${targetId}/sessions/not_a_session/messages`,
    );
    expect(badSession.status).toBe(400);
    expect(badSession.json.code).toBe("invalid_local_session");

    const paged = await request(f, "GET", `${base}?limit=5&before=cursor`);
    expect(paged.status).toBe(200);
    expect(paged.json.messages).toHaveLength(2);
    expect(paged.json.messages[0].info).toMatchObject({ id: "msg_u", role: "user" });
    expect(paged.json.nextCursor).toBe("cur_next");
    const unpaged = await request(f, "GET", base);
    expect(unpaged.status).toBe(200);
    expect(unpaged.json).toHaveProperty("messages");
    expect(unpaged.json).not.toHaveProperty("nextCursor");

    f.plugin?.setHandler("messages.list", () => new RpcErrorResult("session_not_found", "gone"));
    const missing = await request(f, "GET", base);
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe("session_not_found");
  });

  it("sends messages with the frozen 202 contract and clears the draft", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    await request(f, "PUT", `/api/local/targets/${targetId}/sessions/ses_1/draft`, {
      body: JSON.stringify({ text: "clear me" }),
      headers: { "x-hanse-ui-version": "2" },
    });
    const base = `/api/local/targets/${targetId}/sessions/ses_1/messages`;
    for (const suffix of ["?async=1", "?async=0"]) {
      const res = await request(f, "POST", `${base}${suffix}`, {
        body: JSON.stringify({ text: "hello agent" }),
      });
      expect(res.status).toBe(202);
      noStore(res);
      expect(res.json).toEqual({
        accepted: true,
        messageID: expect.stringMatching(/^msg_/),
        userMessageID: res.json.messageID,
        sessionID: "ses_1",
      });
      const sent = f.plugin?.requests.filter((entry) => entry.method === "messages.send").at(-1);
      expect(sent?.params).toEqual({
        sessionID: "ses_1",
        text: "hello agent",
        messageID: res.json.messageID,
      });
      const draft = f.db
        .prepare("SELECT text FROM local_drafts WHERE target_id = ? AND session_id = 'ses_1'")
        .get(targetId) as { text: string } | undefined;
      expect(draft).toBeUndefined();
    }

    const empty = await request(f, "POST", base, { body: JSON.stringify({ text: "  " }) });
    expect(empty.status).toBe(400);
    expect(empty.json.code).toBe("empty_message");
    const tooLarge = await request(f, "POST", base, {
      body: JSON.stringify({ text: "x".repeat(40_000) }),
    });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.json.code).toBe("message_too_large");
    const invalid = await request(f, "POST", base, { body: "{bad" });
    expect(invalid.status).toBe(400);
    expect(invalid.json.code).toBe("invalid_json");
  });

  it("maps send not_sent vs unknown outcomes", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const base = `/api/local/targets/${targetId}/sessions/ses_1/messages`;
    await request(f, "PUT", `/api/local/targets/${targetId}/sessions/ses_1/draft`, {
      body: JSON.stringify({ text: "keep" }),
      headers: { "x-hanse-ui-version": "2" },
    });
    f.plugin?.setHandler("messages.send", () => new RpcErrorResult("session_not_found", "gone"));
    const notFound = await request(f, "POST", base, { body: JSON.stringify({ text: "hi" }) });
    expect(notFound.status).toBe(404);
    expect(notFound.json).toMatchObject({ code: "session_not_found", outcome: "not_sent" });
    const kept = f.db
      .prepare("SELECT text FROM local_drafts WHERE target_id = ? AND session_id = 'ses_1'")
      .get(targetId) as { text: string } | undefined;
    expect(kept?.text).toBe("keep");

    disableCapability(f, targetId, "messages.send");
    const unsupported = await request(f, "POST", base, { body: JSON.stringify({ text: "hi" }) });
    expect(unsupported.status).toBe(409);
    expect(unsupported.json).toEqual({
      error: expect.any(String),
      code: "unsupported_capability",
      outcome: "not_sent",
      capability: "messages.send",
    });
    expect(
      f.logs.some(
        (entry) =>
          entry.message === "local.unsupported_capability" &&
          entry.fields?.capability === "messages.send",
      ),
    ).toBe(true);
  });

  it("returns unknown outcomes on timeout and link loss after dispatch", async () => {
    const timeoutFixture = await fixture({ rpcMutationTimeoutMs: 60 });
    const timeoutTarget = timeoutFixture.plugin?.targetId ?? "";
    timeoutFixture.plugin?.setHandler("messages.send", "ignore");
    const timedOut = await request(
      timeoutFixture,
      "POST",
      `/api/local/targets/${timeoutTarget}/sessions/ses_1/messages`,
      { body: JSON.stringify({ text: "slow" }) },
    );
    expect(timedOut.status).toBe(502);
    expect(timedOut.json).toEqual({
      error: expect.any(String),
      code: "plugin_timeout",
      outcome: "unknown",
      messageID: expect.stringMatching(/^msg_/),
      sessionID: "ses_1",
    });
    const sent = timeoutFixture.plugin?.requests.find((entry) => entry.method === "messages.send");
    expect(sent?.params.messageID).toBe(timedOut.json.messageID);

    const dropFixture = await fixture();
    const dropTarget = dropFixture.plugin?.targetId ?? "";
    dropFixture.plugin?.setHandler("messages.send", "ignore");
    const pending = request(
      dropFixture,
      "POST",
      `/api/local/targets/${dropTarget}/sessions/ses_1/messages`,
      { body: JSON.stringify({ text: "link drops" }) },
    );
    await waitFor(
      () => dropFixture.plugin?.requests.some((entry) => entry.method === "messages.send") === true,
    );
    dropFixture.plugin?.stop();
    const lost = await pending;
    expect(lost.status).toBe(502);
    expect(lost.json).toEqual({
      error: expect.any(String),
      code: "local_request_failed",
      outcome: "unknown",
      messageID: expect.stringMatching(/^msg_/),
      sessionID: "ses_1",
    });
  });

  it("returns target_offline for an offline target", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    f.plugin?.stop();
    await waitFor(() => f.service.requireTarget(targetId).online === false);
    const res = await request(f, "POST", `/api/local/targets/${targetId}/sessions/ses_1/messages`, {
      body: JSON.stringify({ text: "hi" }),
    });
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ code: "target_offline", outcome: "not_sent" });
    expect(res.json).not.toHaveProperty("messageID");
  });

  it("derives the turn snapshot, aborts, and checks capabilities", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const turn = await request(f, "GET", `/api/local/targets/${targetId}/sessions/ses_1/turn`);
    expect(turn.status).toBe(200);
    noStore(turn);
    expect(turn.json).toMatchObject({
      sessionID: "ses_1",
      status: { type: "busy", attempt: 2 },
      queuedPromptIDs: [],
      queuedTruncated: false,
      settling: false,
    });
    expect(typeof turn.json.revision).toBe("string");
    const missingTurn = await request(
      f,
      "GET",
      `/api/local/targets/${targetId}/sessions/ses_missing/turn`,
    );
    expect(missingTurn.status).toBe(404);
    expect(missingTurn.json.code).toBe("session_not_found");

    const abort = await request(f, "POST", `/api/local/targets/${targetId}/sessions/ses_1/abort`, {
      body: "{}",
    });
    expect(abort.status).toBe(200);
    expect(abort.json).toEqual({ aborted: true });
    expect(f.plugin?.requests.some((entry) => entry.method === "session.abort")).toBe(true);

    disableCapability(f, targetId, "turn.abort");
    const blocked = await request(
      f,
      "POST",
      `/api/local/targets/${targetId}/sessions/ses_1/abort`,
      { body: "{}" },
    );
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe("unsupported_capability");
    expect(blocked.json.capability).toBe("turn.abort");
  });
});

describe("local API drafts, touch, delete-if-empty, static absent routes", () => {
  it("serves local drafts and keeps GET non-mutating", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const url = `/api/local/targets/${targetId}/sessions/ses_1/draft`;
    const initial = await request(f, "GET", url);
    expect(initial.status).toBe(200);
    noStore(initial);
    expect(initial.json).toEqual({
      text: "",
      pendingSends: [],
      attachments: [],
      quota: { percent: 0 },
      updatedAt: null,
    });
    const put = await request(f, "PUT", url, {
      body: JSON.stringify({ text: "saved draft" }),
      headers: { "x-hanse-ui-version": "2" },
    });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ text: "saved draft" });
    expect(typeof put.json.updatedAt).toBe("string");
    const read = await request(f, "GET", url);
    expect(read.json).toMatchObject({ text: "saved draft" });
    expect(read.json.pendingSends).toEqual([]);
    expect(read.json.attachments).toEqual([]);

    const tooLarge = await request(f, "PUT", url, {
      body: JSON.stringify({ text: "x".repeat(40_000) }),
      headers: { "x-hanse-ui-version": "2" },
    });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.json.code).toBe("draft_too_large");
    const invalid = await request(f, "PUT", url, {
      body: JSON.stringify({ text: 42 }),
      headers: { "x-hanse-ui-version": "2" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.json.code).toBe("invalid_json");
  });

  it("enforces the 256 KiB body limit for local messages and drafts", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const big = (bytes: number): Buffer =>
      Buffer.from(JSON.stringify({ text: "x".repeat(bytes) }), "utf8");
    const oversized = await request(
      f,
      "POST",
      `/api/local/targets/${targetId}/sessions/ses_1/messages`,
      { bodyBuffer: big(300 * 1024) },
    );
    expect(oversized.status).toBe(413);
    expect(oversized.json.code).toBe("payload_too_large");
    const underLimit = await request(
      f,
      "POST",
      `/api/local/targets/${targetId}/sessions/ses_1/messages`,
      { bodyBuffer: big(200 * 1024) },
    );
    expect(underLimit.status).toBe(400);
    expect(underLimit.json.code).toBe("message_too_large");
    const oversizedDraft = await request(
      f,
      "PUT",
      `/api/local/targets/${targetId}/sessions/ses_1/draft`,
      { bodyBuffer: big(300 * 1024), headers: { "x-hanse-ui-version": "2" } },
    );
    expect(oversizedDraft.status).toBe(413);
  });

  it("answers touch/delete-if-empty and omits unsupported static routes with 404", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const touch = await request(f, "POST", `/api/local/targets/${targetId}/sessions/ses_1/touch`, {
      body: "{}",
    });
    expect(touch.status).toBe(200);
    expect(touch.json).toEqual({ ok: true });
    const deleteIfEmpty = await request(
      f,
      "POST",
      `/api/local/targets/${targetId}/sessions/ses_1/delete-if-empty`,
      { body: "{}", headers: { "x-hanse-ui-version": "2" } },
    );
    expect(deleteIfEmpty.status).toBe(200);
    expect(deleteIfEmpty.json).toEqual({ deleted: false });
    expect(isLongLivedStreamPath(`/api/local/targets/${targetId}/events`)).toBe(true);

    const base = `/api/local/targets/${targetId}`;
    const absent: Array<[string, string]> = [
      ["DELETE", `${base}/sessions/ses_1`],
      ["GET", `${base}/sessions/ses_1/pending`],
      ["POST", `${base}/sessions/ses_1/pending/pend_1/retry`],
      ["DELETE", `${base}/sessions/ses_1/pending/pend_1`],
      ["POST", `${base}/attachments`],
      ["GET", `${base}/commands`],
      ["POST", `${base}/context/compact`],
      ["GET", `${base}/sessions/ses_1/todo`],
      ["GET", `${base}/permissions/saved`],
      ["GET", `${base}/previews`],
      ["POST", `${base}/image/build`],
      ["GET", `${base}/process`],
      ["GET", `${base}/sessions/ses_1/ssh`],
      ["GET", `${base}/handoffs`],
    ];
    for (const [method, urlPath] of absent) {
      const res = await request(f, method, urlPath, { body: method === "GET" ? undefined : "{}" });
      expect(res.status, `${method} ${urlPath}`).toBe(404);
      noStore(res);
    }
  });
});

describe("local API prompts and interactions", () => {
  it("lists normalized v1 prompts and validates question replies/rejects", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const base = `/api/local/targets/${targetId}`;
    const list = await request(f, "GET", `${base}/prompts`);
    expect(list.status).toBe(200);
    noStore(list);
    expect(list.json.truncated).toBe(false);
    expect(list.json.questions.map((q: { id: string }) => q.id)).toEqual(["q_1", "q_big"]);
    expect(list.json.questions[1].tooLarge).toBe(true);
    expect(list.json.permissions[0]).toMatchObject({
      id: "perm_1",
      source: "v1",
      permission: "bash",
    });

    const replyUrl = `${base}/questions/q_1/reply`;
    const ok = await request(f, "POST", replyUrl, {
      body: JSON.stringify({ source: "v1", answers: [["A"]] }),
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    expect(f.plugin?.requests.find((entry) => entry.method === "question.reply")?.params).toEqual({
      requestID: "q_1",
      answers: [["A"]],
    });

    const invalidSource = await request(f, "POST", replyUrl, {
      body: JSON.stringify({ source: "v2", answers: [["A"]] }),
    });
    expect(invalidSource.status).toBe(400);
    expect(invalidSource.json.code).toBe("invalid_source");
    for (const body of [
      { answers: "A" },
      { answers: [["A", "B"]] },
      { answers: [["C"]] },
      { answers: [[], []] },
    ]) {
      const res = await request(f, "POST", replyUrl, {
        body: JSON.stringify({ source: "v1", ...body }),
      });
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("invalid_answers");
    }
    const missing = await request(f, "POST", `${base}/questions/q_missing/reply`, {
      body: JSON.stringify({ answers: [["A"]] }),
    });
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe("prompt_expired");
    const tooLarge = await request(f, "POST", `${base}/questions/q_big/reply`, {
      body: JSON.stringify({ answers: [["A"]] }),
    });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.json.code).toBe("invalid_answers");

    const reject = await request(f, "POST", `${base}/questions/q_big/reject`, {
      body: JSON.stringify({ source: "v1" }),
    });
    expect(reject.status).toBe(200);
    expect(reject.json).toEqual({ ok: true });
    expect(f.plugin?.requests.find((entry) => entry.method === "question.reject")?.params).toEqual({
      requestID: "q_big",
    });
    const rejectMissing = await request(f, "POST", `${base}/questions/q_missing/reject`, {
      body: "{}",
    });
    expect(rejectMissing.status).toBe(404);
    expect(rejectMissing.json.code).toBe("prompt_expired");

    disableCapability(f, targetId, "interactions.questions");
    const blocked = await request(f, "POST", replyUrl, {
      body: JSON.stringify({ answers: [["A"]] }),
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json).toMatchObject({
      code: "unsupported_capability",
      capability: "interactions.questions",
    });
  });

  it("validates permission replies and forwards reject feedback", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const base = `/api/local/targets/${targetId}`;
    const url = `${base}/permissions/perm_1/reply`;
    const ok = await request(f, "POST", url, {
      body: JSON.stringify({ source: "v1", reply: "once" }),
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    expect(f.plugin?.requests.find((entry) => entry.method === "permission.reply")?.params).toEqual(
      { requestID: "perm_1", reply: "once" },
    );

    const rejected = await request(f, "POST", url, {
      body: JSON.stringify({ reply: "reject", message: "not now" }),
    });
    expect(rejected.status).toBe(200);
    expect(
      f.plugin?.requests.filter((entry) => entry.method === "permission.reply").at(-1)?.params,
    ).toEqual({ requestID: "perm_1", reply: "reject", message: "not now" });

    for (const body of [
      { reply: "always", message: "feedback" },
      { reply: "reject", message: "x".repeat(4001) },
      { reply: "allow" },
      { reply: "reject", message: 42 },
    ]) {
      const res = await request(f, "POST", url, { body: JSON.stringify(body) });
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("invalid_permission_reply");
    }
    const missing = await request(f, "POST", `${base}/permissions/perm_missing/reply`, {
      body: JSON.stringify({ reply: "once" }),
    });
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe("prompt_expired");
    const invalidSource = await request(f, "POST", url, {
      body: JSON.stringify({ source: "v2", reply: "once" }),
    });
    expect(invalidSource.status).toBe(400);
    expect(invalidSource.json.code).toBe("invalid_source");

    disableCapability(f, targetId, "interactions.permissions");
    const blocked = await request(f, "POST", url, {
      body: JSON.stringify({ reply: "once" }),
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe("unsupported_capability");
  });
});

describe("local API SSE, plugin artifact, ui props", () => {
  it("streams stream.ready/enveloped events/warnings and ends on plugin disconnect", async () => {
    const f = await fixture({ subscriberCap: 1 });
    const targetId = f.plugin?.targetId ?? "";
    const url = `/api/local/targets/${targetId}/events`;
    const sse = await openSse(f, url);
    expect(sse.status).toBe(200);
    expect(sse.headers["content-type"]).toContain("text/event-stream");
    expect(sse.headers["cache-control"]).toBe("no-store");
    const ready = await sse.next();
    expect(ready.kind).toBe("data");
    expect(ready.data).toMatchObject({ type: "stream.ready", seq: 0 });
    const streamID = ready.data?.streamID;
    expect(typeof streamID).toBe("string");

    f.plugin?.send({
      type: "event",
      event: {
        type: "session.status",
        properties: { sessionID: "ses_1", status: { type: "busy" } },
      },
    });
    const first = await sse.next();
    expect(first.kind).toBe("data");
    expect(first.data).toMatchObject({
      type: "session.status",
      sessionID: "ses_1",
      status: { type: "busy" },
      seq: 1,
      streamID,
    });
    const activity = await sse.next();
    expect(activity.data).toMatchObject({ type: "session.activity", seq: 2, streamID });
    f.plugin?.send({ type: "events.dropped", count: 2, reason: "full" });
    const warning = await sse.next();
    expect(warning.data).toMatchObject({
      type: "stream.warning",
      code: "stream_budget",
      seq: 3,
      streamID,
    });

    const limited = await request(f, "GET", url);
    expect(limited.status).toBe(429);
    expect(limited.json.code).toBe("stream_limit");

    f.plugin?.stop();
    const ended = await sse.next(1500);
    expect(ended.kind).toBe("end");
    sse.close();
  });

  it("rejects SSE auth/capability/offline and serves plugin.js variants", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const url = `/api/local/targets/${targetId}/events`;
    const anonymous = await openSse(f, url, { auth: "none" });
    expect(anonymous.status).toBe(401);
    const pluginSse = await openSse(f, url, { auth: "plugin" });
    expect(pluginSse.status).toBe(403);

    disableCapability(f, targetId, "events.stream");
    const blocked = await openSse(f, url);
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe("unsupported_capability");

    const pluginJsUrl = "/api/local/plugin.js";
    const withPluginToken = await request(f, "GET", pluginJsUrl, { auth: "plugin" });
    expect(withPluginToken.status).toBe(200);
    expect(withPluginToken.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(withPluginToken.headers["cache-control"]).toBe("no-store");
    expect(withPluginToken.body).toBe("export default function hanse() {}\n");
    const withCookie = await request(f, "GET", pluginJsUrl, {
      auth: "none",
      headers: { cookie: humanCookie(f) },
    });
    expect(withCookie.status).toBe(200);
    const noAuth = await request(f, "GET", pluginJsUrl, { auth: "none" });
    expect(noAuth.status).toBe(401);
    const humanBearer = await request(f, "GET", pluginJsUrl, { auth: "human" });
    expect(humanBearer.status).toBe(401);
    expect(humanBearer.json.code).toBe("invalid_plugin_token");

    f.db
      .prepare(
        "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
      )
      .run(f.dir, "2026-12-27T00:00:00.000Z", "2026-12-27T00:00:00.000Z");
    f.db
      .prepare(
        "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','apps/a','AGENTS.md',?)",
      )
      .run("2026-12-27T00:00:00.000Z");
    const agentToken = mintAgentToken(f.db, "p:a");
    const realAgent = await request(f, "GET", pluginJsUrl, {
      auth: "none",
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(realAgent.status).toBe(403);
    expect(realAgent.json.code).toBe("agent_token_forbidden");

    const missing = await fixture({ writeArtifact: false });
    const unavailable = await request(missing, "GET", pluginJsUrl, { auth: "plugin" });
    expect(unavailable.status).toBe(503);
    expect(unavailable.json.code).toBe("plugin_artifact_unavailable");
  });

  it("serves cookie-only /api/ui/local props with target selection and empty state", async () => {
    const f = await fixture();
    const targetId = f.plugin?.targetId ?? "";
    const ui = await request(f, "GET", `/api/ui/local?target=${targetId}`, {
      auth: "none",
      headers: { cookie: humanCookie(f), "x-hanse-ui-version": "2" },
    });
    expect(ui.status).toBe(200);
    expect(ui.headers["cache-control"]).toBe("no-store");
    expect(ui.json).toMatchObject({
      local: true,
      target: { id: targetId, kind: "local", label: "repo", online: true },
      app: { id: "", appKey: "", projectId: "" },
      links: { app: "", ide: "", settings: "", terminal: "" },
      runtime: { state: "stopped", runtimeUrl: "" },
      pendingRestart: false,
      handoffs: [],
      previews: [],
      deleting: { app: false, project: false, pending: false },
      topbar: { ideHref: "", contextToggle: false },
    });
    expect(ui.json.targetOptions).toEqual([
      {
        machine: "laptop",
        targets: [
          {
            id: targetId,
            value: targetId,
            label: "repo",
            machine: "laptop",
            projectName: "repo",
            online: true,
            selected: true,
            harness: { id: "opencode", version: "1.19.3" },
          },
        ],
      },
    ]);
    expect(ui.json.chrome).toBeDefined();

    const defaultTarget = await request(f, "GET", "/api/ui/local", {
      auth: "none",
      headers: { cookie: humanCookie(f), "x-hanse-ui-version": "2" },
    });
    expect(defaultTarget.status).toBe(200);
    expect(defaultTarget.json.target.id).toBe(targetId);
    const unknownTarget = await request(f, "GET", "/api/ui/local?target=lt_missing", {
      auth: "none",
      headers: { cookie: humanCookie(f), "x-hanse-ui-version": "2" },
    });
    expect(unknownTarget.status).toBe(404);
    const oldVersion = await request(f, "GET", "/api/ui/local", {
      auth: "none",
      headers: { cookie: humanCookie(f), "x-hanse-ui-version": "1" },
    });
    expect(oldVersion.status).toBe(409);
    expect(oldVersion.json.code).toBe("ui_reload_required");
    const bearer = await request(f, "GET", "/api/ui/local", { auth: "human" });
    expect(bearer.status).toBe(403);
    expect(bearer.json.code).toBe("cookie_required");

    const empty = await fixture({ connectPlugin: false });
    const emptyProps = await request(empty, "GET", "/api/ui/local", {
      auth: "none",
      headers: { cookie: humanCookie(empty), "x-hanse-ui-version": "2" },
    });
    expect(emptyProps.status).toBe(200);
    expect(emptyProps.json).toMatchObject({
      local: true,
      target: null,
      targets: [],
      targetOptions: [],
      app: { id: "" },
    });
  });

  it("returns 503 local_unavailable without a service and no-store on plugin artifact", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-local-noservice-"));
    dirs.push(dir);
    const db = openDatabase(path.join(dir, "coordinator.db"));
    databases.push(db);
    runMigrations(db);
    const human = createPrincipal(db, { kind: "human", name: "alice" });
    const deps: HttpDeps = {
      db,
      workspaceRoot: dir,
      git: new GitService({ workspaceRoot: dir }),
      getProjects: () => [],
    };
    const server = createHttpServer(deps);
    server.on("connection", (socket) => serverSockets.push(socket));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const result = await new Promise<JsonResponse>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/api/local/targets",
          method: "GET",
          headers: { authorization: `Bearer ${human.token}` },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: text,
              json: JSON.parse(text),
            });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(result.status).toBe(503);
    expect(result.json.code).toBe("local_unavailable");
  });
});
