import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitService } from "../src/git/service.js";
import type { HttpDeps } from "../src/http/handler.js";
import { createHttpServer } from "../src/http/server.js";
import { LocalInstanceService } from "../src/local/service.js";
import { createPluginToken, revokePluginToken } from "../src/local/tokens.js";
import type { Logger } from "../src/logging/logger.js";
import type { ChatEvent } from "../src/shared/chat-contract.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";
import { requestUpgrade, WsClient } from "./ws-client.js";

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
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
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
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

interface Fixture {
  readonly dir: string;
  readonly dbPath: string;
  readonly db: SqliteDatabase;
  readonly service: LocalInstanceService;
  readonly server: Server;
  readonly port: number;
  readonly token: string;
  readonly tokenId: string;
  readonly logs: LogEntry[];
  connect(): Promise<WsClient>;
}

type FixtureOptions = Partial<Omit<LocalInstanceServiceOptionsForFixture, "db" | "logger">>;

interface LocalInstanceServiceOptionsForFixture {
  db: SqliteDatabase;
  logger?: Logger;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  offlineTimeoutMs?: number;
  rpcReadTimeoutMs?: number;
  rpcMutationTimeoutMs?: number;
  revokeRecheckMs?: number;
  subscriberCap?: number;
  maxPendingUnauthenticated?: number;
  maxInflightRpc?: number;
  pluginArtifactPath?: string;
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-local-service-"));
  dirs.push(dir);
  const dbPath = path.join(dir, "coordinator.db");
  const db = openDatabase(dbPath);
  databases.push(db);
  runMigrations(db);
  const created = createPluginToken(db, "laptop");
  const logs: LogEntry[] = [];
  const service = new LocalInstanceService({
    db,
    logger: captureLogger(logs),
    ...options,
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
  server.on("connection", (socket) => {
    serverSockets.push(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    dir,
    dbPath,
    db,
    service,
    server,
    port: address.port,
    token: created.token,
    tokenId: created.id,
    logs,
    connect: async () => {
      const client = await WsClient.connect({ port: address.port, path: "/api/local/link" });
      clients.push(client);
      return client;
    },
  };
}

function helloFrame(
  token: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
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
    ...overrides,
  };
}

async function nextJson(
  client: WsClient,
  options: { autoPong?: boolean; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  for (;;) {
    const frame = await client.nextMessage(options.timeoutMs ?? 2000);
    if (frame.opcode !== 0x1) {
      throw new Error(`expected text frame, got opcode ${frame.opcode}`);
    }
    const parsed = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
    if (options.autoPong !== false && parsed.type === "ping") {
      client.send(JSON.stringify({ type: "pong" }));
      continue;
    }
    return parsed;
  }
}

async function nextClose(
  client: WsClient,
  timeoutMs = 2000,
): Promise<{ code: number; reason: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("timed out waiting for close frame");
    let frame: { opcode: number; payload: Buffer };
    try {
      frame = await client.nextMessage(remaining);
    } catch (error) {
      if (error instanceof Error && /socket closed/.test(error.message)) {
        return { code: 0, reason: "" };
      }
      throw error;
    }
    if (frame.opcode === 0x8) {
      const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 0;
      const reason = frame.payload.length > 2 ? frame.payload.subarray(2).toString("utf8") : "";
      return { code, reason };
    }
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for condition");
}

async function connectHello(
  f: Fixture,
  overrides: Record<string, unknown> = {},
): Promise<{ client: WsClient; targetId: string; welcome: Record<string, unknown> }> {
  const client = await f.connect();
  client.send(JSON.stringify(helloFrame(f.token, overrides)));
  const welcome = await nextJson(client);
  expect(welcome.type).toBe("welcome");
  expect(typeof welcome.targetId).toBe("string");
  return { client, targetId: welcome.targetId as string, welcome };
}

describe("local instance service links", () => {
  it("accepts hello, registers the target, and reuses its id on reconnect", async () => {
    const f = await fixture();
    const { client, targetId, welcome } = await connectHello(f);
    expect(welcome).toMatchObject({
      type: "welcome",
      protocol: 1,
      targetId,
      heartbeatMs: 20_000,
      capabilities: { "messages.send": true, "sessions.delete": false },
    });
    expect(targetId).toMatch(/^lt_/);
    const targets = f.service.listTargets();
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({
      id: targetId,
      kind: "local",
      harness: { id: "opencode", version: "1.19.3" },
      label: "repo",
      machine: "laptop",
      project: { id: "prj_1", name: "repo", directory: "/work/repo" },
      contractVersion: 1,
      online: true,
    });
    const row = f.db.prepare("SELECT * FROM local_targets WHERE id = ?").get(targetId) as {
      online: number;
      instance_key: string;
      token_id: string;
      connected_at: string | null;
    };
    expect(row.online).toBe(1);
    expect(row.token_id).toBe(f.tokenId);
    expect(row.instance_key).toBe(
      createHash("sha256").update("opencode\u0000prj_1\u0000/work/repo").digest("hex"),
    );
    expect(row.connected_at).not.toBeNull();
    const tokenRow = f.db
      .prepare("SELECT last_used_at AS lastUsedAt FROM local_plugin_tokens WHERE id = ?")
      .get(f.tokenId) as { lastUsedAt: string | null };
    expect(tokenRow.lastUsedAt).not.toBeNull();
    expect(f.logs.some((entry) => entry.message === "local.link.open")).toBe(true);
    expect(f.logs.some((entry) => entry.message === "local.target.online")).toBe(true);
    const logText = JSON.stringify(f.logs);
    expect(logText).not.toContain(f.token);
    expect(logText).not.toContain("/work/repo");

    client.close();
    await waitFor(() => f.service.requireTarget(targetId).online === false);
    const offlineRow = f.db
      .prepare(
        "SELECT online, disconnected_at AS disconnectedAt, label FROM local_targets WHERE id = ?",
      )
      .get(targetId) as { online: number; disconnectedAt: string | null; label: string };
    expect(offlineRow.online).toBe(0);
    expect(offlineRow.disconnectedAt).not.toBeNull();
    expect(offlineRow.label).toBe("repo");

    const reconnect = await connectHello(f);
    expect(reconnect.targetId).toBe(targetId);
    expect(f.service.listTargets()).toHaveLength(1);
    expect(f.service.requireTarget(targetId).online).toBe(true);
  });

  it("sorts targets by machine then label", async () => {
    const f = await fixture();
    const second = createPluginToken(f.db, "alpha");
    const first = await connectHello(f, { label: "zeta" });
    const secondPeer = await f.connect();
    secondPeer.send(JSON.stringify(helloFrame(second.token, { label: "alpha-label" })));
    await nextJson(secondPeer);
    const thirdPeer = await f.connect();
    thirdPeer.send(
      JSON.stringify(
        helloFrame(second.token, {
          label: "beta",
          project: { id: "prj_2", directory: "/work/two" },
        }),
      ),
    );
    await nextJson(thirdPeer);
    const targets = f.service.listTargets();
    expect(targets.map((target) => `${target.machine}:${target.label}`)).toEqual([
      "alpha:alpha-label",
      "alpha:beta",
      "laptop:zeta",
    ]);
    expect(f.service.requireTarget(first.targetId).label).toBe("zeta");
  });

  it("rejects hello failures with explicit close codes and no target", async () => {
    const f = await fixture({ helloTimeoutMs: 500 });
    const cases: Array<{ hello: Record<string, unknown> | string; code: number; reason: string }> =
      [
        { hello: helloFrame("wrong"), code: 4005, reason: "invalid_plugin_token" },
        { hello: helloFrame(f.token, { protocol: 2 }), code: 4002, reason: "unsupported_protocol" },
        {
          hello: helloFrame(f.token, { harness: { id: "codex", version: "1.0.0" } }),
          code: 4004,
          reason: "harness_not_supported",
        },
        {
          hello: helloFrame(f.token, { harness: { id: "opencode", version: "1.20.0" } }),
          code: 4003,
          reason: "unsupported_harness_version",
        },
        { hello: JSON.stringify({ type: "ping" }), code: 1002, reason: "protocol_error" },
        { hello: "{bad json", code: 1002, reason: "protocol_error" },
      ];
    for (const entry of cases) {
      const client = await f.connect();
      client.send(typeof entry.hello === "string" ? entry.hello : JSON.stringify(entry.hello));
      const close = await nextClose(client);
      expect(close).toEqual({ code: entry.code, reason: entry.reason });
    }
    expect(f.service.listTargets()).toEqual([]);

    const binaryClient = await f.connect();
    binaryClient.send(Buffer.from("binary"), "binary");
    expect(await nextClose(binaryClient)).toEqual({ code: 1003, reason: "protocol_error" });

    const silent = await f.connect();
    expect(await nextClose(silent)).toEqual({ code: 1002, reason: "protocol_error" });
    expect(f.logs.some((entry) => entry.message === "local.link.reject")).toBe(true);
  });

  it("caps pending unauthenticated sockets", async () => {
    const f = await fixture({ maxPendingUnauthenticated: 1 });
    const first = await f.connect();
    expect(f.service.pendingUnauthenticatedCount()).toBe(1);
    const second = await requestUpgrade({ port: f.port, path: "/api/local/link" });
    expect(second.status).toBe(503);
    expect(f.service.pendingUnauthenticatedCount()).toBe(1);
    first.close();
    await waitFor(() => f.service.pendingUnauthenticatedCount() === 0);
  });

  it("replaces duplicate connections, ignores stale closes, and keeps subscribers for the new peer", async () => {
    const f = await fixture();
    const first = await connectHello(f);
    const events: ChatEvent[] = [];
    let ended = 0;
    const unsubscribe = f.service.subscribeEvents(first.targetId, {
      onEvent: (event) => events.push(event),
      onEnd: () => {
        ended += 1;
      },
    });
    const secondClient = await f.connect();
    secondClient.send(JSON.stringify(helloFrame(f.token)));
    const secondWelcome = await nextJson(secondClient);
    expect(secondWelcome.targetId).toBe(first.targetId);
    expect(await nextClose(first.client)).toEqual({
      code: 4001,
      reason: "duplicate_replaced",
    });
    first.client.destroy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(f.service.requireTarget(first.targetId).online).toBe(true);
    expect(ended).toBe(0);

    secondClient.send(
      JSON.stringify({
        type: "event",
        event: {
          type: "session.status",
          properties: { sessionID: "ses_1", status: { type: "busy" } },
        },
      }),
    );
    await waitFor(() => events.length >= 2);
    expect(events[0]).toEqual({
      type: "session.status",
      sessionID: "ses_1",
      status: { type: "busy" },
    });
    expect(events[1]).toMatchObject({ type: "session.activity", sessionID: "ses_1" });

    secondClient.close();
    await waitFor(() => f.service.requireTarget(first.targetId).online === false);
    expect(ended).toBe(1);
    unsubscribe();
  });

  it("correlates RPC responses/errors, enforces timeouts, and logs timeout", async () => {
    const f = await fixture({ rpcMutationTimeoutMs: 40 });
    const { client, targetId } = await connectHello(f);
    const sessionsPromise = f.service.listSessions(targetId);
    const listRequest = await nextJson(client);
    expect(listRequest).toMatchObject({ type: "request", method: "sessions.list" });
    client.send(
      JSON.stringify({
        type: "response",
        id: listRequest.id,
        ok: true,
        result: { sessions: [{ id: "ses_1", title: "One" }] },
      }),
    );
    const statusRequest = await nextJson(client);
    expect(statusRequest).toMatchObject({ type: "request", method: "sessions.status" });
    client.send(
      JSON.stringify({
        type: "response",
        id: statusRequest.id,
        ok: true,
        result: { statuses: { ses_1: { type: "busy" } } },
      }),
    );
    const sessions = await sessionsPromise;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: "ses_1",
      title: "One",
      status: { type: "busy" },
      draft: { hasText: false, attachmentCount: 0, updatedAt: null },
    });

    const abortPromise = f.service.abortSession(targetId, "ses_1");
    const abortRequest = await nextJson(client);
    expect(abortRequest).toMatchObject({ type: "request", method: "session.abort" });
    client.send(
      JSON.stringify({
        type: "response",
        id: abortRequest.id,
        ok: false,
        error: { code: "session_not_found", message: "gone" },
      }),
    );
    await expect(abortPromise).rejects.toMatchObject({
      code: "session_not_found",
      origin: "response",
    });

    const timeoutPromise = f.service.abortSession(targetId, "ses_1");
    await nextJson(client);
    await expect(timeoutPromise).rejects.toMatchObject({
      code: "plugin_timeout",
      origin: "timeout",
    });
    expect(
      f.logs.some(
        (entry) =>
          entry.message === "local.rpc.timeout" &&
          entry.fields?.method === "session.abort" &&
          entry.fields?.targetId === targetId,
      ),
    ).toBe(true);
  });

  it("bounds concurrent in-flight RPCs", async () => {
    const f = await fixture({ maxInflightRpc: 2, rpcMutationTimeoutMs: 10_000 });
    const { client, targetId } = await connectHello(f);
    const first = f.service.abortSession(targetId, "ses_1");
    const second = f.service.abortSession(targetId, "ses_1");
    await nextJson(client);
    await nextJson(client);
    await expect(f.service.abortSession(targetId, "ses_1")).rejects.toMatchObject({
      code: "rpc_limit_exceeded",
    });
    client.close();
    await expect(first).rejects.toMatchObject({ code: "target_offline" });
    await expect(second).rejects.toMatchObject({ code: "target_offline" });
  });

  it("keeps the link online while pongs arrive and closes at the offline timeout", async () => {
    const f = await fixture({
      heartbeatMs: 15,
      offlineTimeoutMs: 90,
      revokeRecheckMs: 10_000,
    });
    const { client, targetId } = await connectHello(f);
    let pongs = 0;
    const deadline = Date.now() + 140;
    while (Date.now() < deadline) {
      const frame = await client.nextMessage(100);
      if (frame.opcode !== 0x1) continue;
      const parsed = JSON.parse(frame.payload.toString("utf8")) as { type?: string };
      if (parsed.type === "ping") {
        client.send(JSON.stringify({ type: "pong" }));
        pongs += 1;
      }
      if (parsed.type === "event") break;
    }
    expect(pongs).toBeGreaterThan(0);
    expect(f.service.requireTarget(targetId).online).toBe(true);

    const close = await nextClose(client, 1500);
    expect(close).toEqual({ code: 4006, reason: "heartbeat_timeout" });
    await waitFor(() => f.service.requireTarget(targetId).online === false);
    expect(
      f.logs.some(
        (entry) =>
          entry.message === "local.target.offline" && entry.fields?.reason === "heartbeat_timeout",
      ),
    ).toBe(true);
  });

  it("publishes events.dropped as stream_budget warnings and bounds subscribers", async () => {
    const f = await fixture({ subscriberCap: 1 });
    const { client, targetId } = await connectHello(f);
    const events: ChatEvent[] = [];
    let ended = 0;
    const unsubscribe = f.service.subscribeEvents(targetId, {
      onEvent: (event) => events.push(event),
      onEnd: () => {
        ended += 1;
      },
    });
    expect(() =>
      f.service.subscribeEvents(targetId, { onEvent: () => undefined, onEnd: () => undefined }),
    ).toThrowError(/stream/);
    client.send(JSON.stringify({ type: "events.dropped", count: 7, reason: "queue full" }));
    await waitFor(() => events.length === 1);
    expect(events[0]).toEqual({
      type: "stream.warning",
      code: "stream_budget",
      message: "plugin dropped 7 event(s): queue full",
    });
    expect(f.service.eventQueueLimits).toEqual({
      maxEvents: 256,
      maxBytes: 8 * 1024 * 1024,
    });
    unsubscribe();
    expect(ended).toBe(0);
  });

  it("revalidates revocation through a second DB connection on inbound frames and the tick", async () => {
    const f = await fixture({ revokeRecheckMs: 20 });
    const { client, targetId } = await connectHello(f);
    let ended = 0;
    f.service.subscribeEvents(targetId, {
      onEvent: () => undefined,
      onEnd: () => {
        ended += 1;
      },
    });
    const second = openDatabase(f.dbPath);
    databases.push(second);
    revokePluginToken(second, "laptop");
    second.close();
    // The live service must observe the revoke without a restart either on the next tick or frame.
    const close = await nextClose(client, 2000);
    expect(close).toEqual({ code: 4005, reason: "invalid_plugin_token" });
    await waitFor(() => ended === 1);
    expect(f.service.listTargets()).toEqual([]);
    expect(
      f.logs.some(
        (entry) => entry.message === "local.link.close" && entry.fields?.reason === "token_revoked",
      ),
    ).toBe(true);
  });

  it("revalidates revocation on the next inbound frame before processing it", async () => {
    const f = await fixture({ revokeRecheckMs: 60_000 });
    const { client } = await connectHello(f);
    const second = openDatabase(f.dbPath);
    databases.push(second);
    revokePluginToken(second, "laptop");
    second.close();
    client.send(JSON.stringify({ type: "pong" }));
    expect(await nextClose(client)).toEqual({
      code: 4005,
      reason: "invalid_plugin_token",
    });
  });

  it("marks persisted targets offline at startup", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-local-startup-"));
    dirs.push(dir);
    const db = openDatabase(path.join(dir, "coordinator.db"));
    databases.push(db);
    runMigrations(db);
    const token = createPluginToken(db, "laptop");
    const now = "2026-12-27T00:00:00.000Z";
    db.prepare(
      `INSERT INTO local_targets (
         id, token_id, instance_key, harness, harness_version, plugin_version, label,
         capabilities_json, online, connected_at, last_seen_at, created_at, updated_at
       ) VALUES ('lt_old', ?, 'key', 'opencode', '1.19.3', '0.1.0', 'repo', '{}', 1, ?, ?, ?, ?)`,
    ).run(token.id, now, now, now, now);
    const service = new LocalInstanceService({ db });
    services.push(service);
    const row = db
      .prepare(
        "SELECT online, disconnected_at AS disconnectedAt FROM local_targets WHERE id = 'lt_old'",
      )
      .get() as { online: number; disconnectedAt: string | null };
    expect(row.online).toBe(0);
    expect(row.disconnectedAt).not.toBeNull();
  });

  it("disposes live links with drain 1012 and clears pending state", async () => {
    const f = await fixture({ maxPendingUnauthenticated: 2 });
    const { client } = await connectHello(f);
    const pending = await f.connect();
    f.service.dispose();
    const close = await nextClose(client);
    expect(close).toEqual({ code: 1012, reason: "drain" });
    expect(f.service.pendingUnauthenticatedCount()).toBe(0);
    pending.destroy();
    f.service.dispose();
  });
});
