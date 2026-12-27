/**
 * Deterministic loopback stand-in for the local OpenCode plugin link (protocol v1).
 *
 * It is a real outbound WebSocket client connecting to the coordinator `/api/local/link`, so the
 * production link handshake, capability manifest, adapter, RPC correlation, event projection, SSE
 * fanout, and target online/offline lifecycle are all exercised without a real OpenCode process.
 *
 * A small loopback control HTTP server (same pattern as `opencode-upstream.ts`) lets specs emit
 * raw OpenCode events, queue question/permission prompts, drop/reconnect the peer, and reset the
 * deterministic fixture state between tests.
 */

import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  WebSocket as NodeWebSocket,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

export const LOCAL_PRIMARY_SESSION_ID = "ses_localalpha";
export const LOCAL_CHILD_SESSION_ID = "ses_localchild";
export const LOCAL_BUSY_SESSION_ID = "ses_localbusy";
export const LOCAL_HISTORY_SESSION_ID = "ses_localhistory";

export interface LocalPeerSession {
  readonly id: string;
  readonly title?: string;
  readonly parentID?: string;
  readonly time?: { readonly created?: number; readonly updated?: number };
}

export interface LocalPeerMessagePart {
  readonly id: string;
  readonly sessionID: string;
  readonly messageID: string;
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface LocalPeerMessage {
  readonly info: {
    readonly id: string;
    readonly sessionID: string;
    readonly role: "user" | "assistant";
    readonly [key: string]: unknown;
  };
  readonly parts: readonly LocalPeerMessagePart[];
}

export interface LocalPeerQuestion {
  readonly id: string;
  readonly sessionID: string;
  readonly questions: readonly Record<string, unknown>[];
  readonly [key: string]: unknown;
}

export interface LocalPeerPermission {
  readonly id: string;
  readonly sessionID: string;
  readonly permission: string;
  readonly patterns: readonly string[];
  readonly always: readonly string[];
  readonly metadata?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface LocalPluginPeerOptions {
  /** Coordinator HTTP origin, e.g. `http://127.0.0.1:4310`. */
  readonly coordinatorUrl: string;
  readonly token: string;
  readonly label: string;
  readonly machine?: string;
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly directory: string;
    readonly worktree?: string;
  };
  readonly pluginVersion?: string;
  readonly harnessVersion?: string;
  readonly sessions?: readonly LocalPeerSession[];
  readonly messages?: Readonly<Record<string, readonly LocalPeerMessage[]>>;
  readonly statuses?: Readonly<Record<string, Record<string, unknown>>>;
  readonly questions?: readonly LocalPeerQuestion[];
  readonly permissions?: readonly LocalPeerPermission[];
}

export interface LocalPluginPeer {
  readonly controlUrl: string;
  readonly targetId: string;
  readonly label: string;
  readonly machine: string;
  sendRawEvent(event: Record<string, unknown>): boolean;
  disconnect(): Promise<void>;
  reconnect(): Promise<string>;
  stop(): Promise<void>;
}

export interface E2ELocalPeerInfo {
  readonly controlUrl: string;
  readonly targetId: string;
  readonly label: string;
  readonly machine: string;
}

export interface E2ELocalInfo {
  readonly peers: readonly E2ELocalPeerInfo[];
}

export function localInfoPath(port = 4310): string {
  return path.join(tmpdir(), `hanse-e2e-local-${port}.json`);
}

export function readLocalInfo(port = 4310): E2ELocalInfo {
  return JSON.parse(readFileSync(localInfoPath(port), "utf8")) as E2ELocalInfo;
}

export async function waitForLocalInfo(port = 4310, timeoutMs = 20_000): Promise<E2ELocalInfo> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const info = readLocalInfo(port);
      if (info.peers.length > 0) return info;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `timed out waiting for local peer fixture info: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function historyMessages(): readonly LocalPeerMessage[] {
  return Array.from({ length: 35 }, (_, index) => {
    const number = index + 1;
    const suffix = String(number).padStart(2, "0");
    const id = `msg_local_history_${suffix}`;
    return {
      info: {
        id,
        sessionID: LOCAL_HISTORY_SESSION_ID,
        role: number % 2 === 0 ? "assistant" : "user",
        time: { created: 1_760_000_100_000 + number },
      },
      parts: [
        {
          id: `prt_local_history_${suffix}`,
          sessionID: LOCAL_HISTORY_SESSION_ID,
          messageID: id,
          type: "text",
          text: `Local history message ${number}.`,
        },
      ],
    } satisfies LocalPeerMessage;
  });
}

export const DEFAULT_LOCAL_SESSIONS: readonly LocalPeerSession[] = [
  {
    id: LOCAL_PRIMARY_SESSION_ID,
    title: "Local alpha session",
    time: { created: 1_760_000_000_000, updated: 1_760_000_005_000 },
  },
  {
    id: LOCAL_CHILD_SESSION_ID,
    title: "Local child session",
    parentID: LOCAL_PRIMARY_SESSION_ID,
    time: { created: 1_760_000_001_000, updated: 1_760_000_004_000 },
  },
  {
    id: LOCAL_BUSY_SESSION_ID,
    title: "Local busy session",
    time: { created: 1_760_000_002_000, updated: 1_760_000_004_500 },
  },
  {
    id: LOCAL_HISTORY_SESSION_ID,
    title: "Local history session",
    time: { created: 1_760_000_100_000, updated: 1_760_000_100_035 },
  },
];

export const DEFAULT_LOCAL_STATUSES: Readonly<Record<string, Record<string, unknown>>> = {
  [LOCAL_CHILD_SESSION_ID]: { type: "busy" },
  [LOCAL_BUSY_SESSION_ID]: { type: "busy" },
};

export const DEFAULT_LOCAL_MESSAGES: Readonly<Record<string, readonly LocalPeerMessage[]>> = {
  [LOCAL_PRIMARY_SESSION_ID]: [
    {
      info: {
        id: "msg_local_user",
        sessionID: LOCAL_PRIMARY_SESSION_ID,
        role: "user",
        time: { created: 1_760_000_001_000 },
      },
      parts: [
        {
          id: "prt_local_user",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_user",
          type: "text",
          text: "Hello from the local synthetic fixture.",
        },
      ],
    },
    {
      info: {
        id: "msg_local_assistant",
        sessionID: LOCAL_PRIMARY_SESSION_ID,
        role: "assistant",
        parentID: "msg_local_user",
        finish: "stop",
        time: { created: 1_760_000_002_000, completed: 1_760_000_003_000 },
      },
      parts: [
        {
          id: "prt_local_assistant_text",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "text",
          text: "Local assistant reply.",
        },
        {
          id: "prt_local_reasoning",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "reasoning",
          text: "Local reasoning detail.",
        },
        {
          id: "prt_local_tool_bash",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "tool",
          callID: "call_local_bash",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "npm test" },
            metadata: { output: "local fixture output" },
          },
        },
        {
          id: "prt_local_tool_edit",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "tool",
          callID: "call_local_edit",
          tool: "edit",
          state: {
            status: "completed",
            input: { filePath: "src/local.ts" },
            metadata: {
              filediff: {
                file: "src/local.ts",
                patch: "--- a/src/local.ts\n+++ b/src/local.ts\n@@ -1 +1 @@\n-old\n+new",
              },
            },
          },
        },
        {
          id: "prt_local_file",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "file",
          filename: "local-notes.txt",
        },
        {
          id: "prt_local_unknown",
          sessionID: LOCAL_PRIMARY_SESSION_ID,
          messageID: "msg_local_assistant",
          type: "mystery",
          text: "Unknown local part",
        },
      ],
    },
  ],
  [LOCAL_CHILD_SESSION_ID]: [],
  [LOCAL_BUSY_SESSION_ID]: [
    {
      info: {
        id: "msg_local_busy_user",
        sessionID: LOCAL_BUSY_SESSION_ID,
        role: "user",
        time: { created: 1_760_000_002_100 },
      },
      parts: [
        {
          id: "prt_local_busy_user",
          sessionID: LOCAL_BUSY_SESSION_ID,
          messageID: "msg_local_busy_user",
          type: "text",
          text: "Busy local session prompt.",
        },
      ],
    },
  ],
  [LOCAL_HISTORY_SESSION_ID]: historyMessages(),
};

interface PeerState {
  sessions: LocalPeerSession[];
  messages: Map<string, LocalPeerMessage[]>;
  statuses: Record<string, Record<string, unknown>>;
  questions: Map<string, LocalPeerQuestion>;
  permissions: Map<string, LocalPeerPermission>;
  createdSequence: number;
  replySequence: number;
  requests: Array<{ readonly method: string; readonly params: Record<string, unknown> }>;
}

interface RpcOutcome {
  readonly result: unknown;
  readonly after?: () => void;
}

type RpcError = Error & { code?: string };

function rpcError(code: string, message: string): RpcError {
  const error = new Error(message) as RpcError;
  error.code = code;
  return error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function socketText(data: unknown): string | undefined {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return undefined;
}

export async function startLocalPluginPeer(
  options: LocalPluginPeerOptions,
): Promise<LocalPluginPeer> {
  const initialSessions = options.sessions ?? DEFAULT_LOCAL_SESSIONS;
  const initialMessages = options.messages ?? DEFAULT_LOCAL_MESSAGES;
  const initialStatuses = options.statuses ?? DEFAULT_LOCAL_STATUSES;
  const initialQuestions = options.questions ?? [];
  const initialPermissions = options.permissions ?? [];
  const helloBase = {
    type: "hello",
    protocol: 1,
    token: options.token,
    pluginVersion: options.pluginVersion ?? "0.1.0",
    harness: { id: "opencode", version: options.harnessVersion ?? "1.19.3" },
    project: options.project,
    label: options.label,
  };
  const httpOrigin = options.coordinatorUrl.replace(/^http/, "ws");
  const wsUrl = `${httpOrigin.replace(/\/+$/, "")}/api/local/link`;

  let state = makeInitialState();
  function makeInitialState(): PeerState {
    return {
      sessions: clone([...initialSessions]),
      messages: new Map(
        Object.entries(initialMessages).map(([sessionId, list]) => [sessionId, clone([...list])]),
      ),
      statuses: clone({ ...initialStatuses }),
      questions: new Map(initialQuestions.map((question) => [question.id, clone(question)])),
      permissions: new Map(
        initialPermissions.map((permission) => [permission.id, clone(permission)]),
      ),
      createdSequence: 0,
      replySequence: 0,
      requests: [],
    };
  }

  type PeerSocket = InstanceType<typeof NodeWebSocket>;
  const WS_OPEN = 1;
  const WS_CLOSED = 3;
  let socket: PeerSocket | null = null;
  let targetId = "";
  let connected = false;
  let connecting: Promise<string> | null = null;
  let stopped = false;
  const timers = new Set<NodeJS.Timeout>();

  function trackTimer(callback: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      callback();
    }, delayMs);
    timers.add(timer);
  }

  function clearTimers(): void {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function sendFrame(frame: Record<string, unknown>): boolean {
    if (socket === null || socket.readyState !== WS_OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }

  function sendRawEvent(event: Record<string, unknown>, expectedSocket?: PeerSocket): boolean {
    if (expectedSocket !== undefined && socket !== expectedSocket) return false;
    applyEventState(event);
    return sendFrame({ type: "event", event });
  }

  function applyEventState(event: Record<string, unknown>): void {
    const properties = isRecord(event.properties) ? event.properties : {};
    if (event.type === "session.status" || event.type === "session.idle") {
      const sessionID = typeof properties.sessionID === "string" ? properties.sessionID : "";
      if (sessionID.length === 0) return;
      if (event.type === "session.idle") {
        state.statuses[sessionID] = { type: "idle" };
        return;
      }
      const status = isRecord(properties.status) ? properties.status : undefined;
      if (status !== undefined && typeof status.type === "string") {
        state.statuses[sessionID] = clone(status);
      }
      return;
    }
    if (event.type === "question.asked" && isRecord(properties)) {
      const id = typeof properties.id === "string" ? properties.id : "";
      if (id.length > 0) state.questions.set(id, clone(properties) as LocalPeerQuestion);
      return;
    }
    if (event.type === "permission.asked" && isRecord(properties)) {
      const id = typeof properties.id === "string" ? properties.id : "";
      if (id.length > 0) state.permissions.set(id, clone(properties) as LocalPeerPermission);
      return;
    }
    if (event.type === "question.replied" || event.type === "question.rejected") {
      const requestID = typeof properties.requestID === "string" ? properties.requestID : "";
      if (requestID.length > 0) state.questions.delete(requestID);
      return;
    }
    if (event.type === "permission.replied") {
      const requestID = typeof properties.requestID === "string" ? properties.requestID : "";
      if (requestID.length > 0) state.permissions.delete(requestID);
    }
  }

  function sessionExists(sessionID: string): boolean {
    return state.sessions.some((session) => session.id === sessionID);
  }

  function messageList(sessionID: string): LocalPeerMessage[] {
    let list = state.messages.get(sessionID);
    if (list === undefined) {
      list = [];
      state.messages.set(sessionID, list);
    }
    return list;
  }

  function handleRpc(method: string, params: Record<string, unknown>, ws: PeerSocket): RpcOutcome {
    state.requests.push({ method, params: clone(params) });
    switch (method) {
      case "sessions.list":
        return { result: { sessions: clone(state.sessions) } };
      case "sessions.status":
        return { result: { statuses: clone(state.statuses) } };
      case "sessions.create": {
        const title =
          typeof params.title === "string" && params.title.trim().length > 0
            ? params.title.trim()
            : "New local session";
        state.createdSequence += 1;
        const session: LocalPeerSession = {
          id: `ses_localcreated${state.createdSequence}`,
          title,
          time: { created: Date.now(), updated: Date.now() },
        };
        state.sessions.push(session);
        state.messages.set(session.id, []);
        return { result: clone(session) };
      }
      case "messages.list": {
        const sessionID = typeof params.sessionID === "string" ? params.sessionID : "";
        if (sessionID.length === 0)
          throw rpcError("invalid_session", "params.sessionID is required");
        if (!sessionExists(sessionID)) throw rpcError("session_not_found", "session not found");
        const all = messageList(sessionID);
        let page = all;
        if (typeof params.before === "string" && params.before.length > 0) {
          const index = page.findIndex((message) => message.info.id === params.before);
          if (index < 0) throw rpcError("invalid_cursor", "unknown before cursor");
          page = page.slice(0, index);
        }
        const limit = typeof params.limit === "number" ? params.limit : undefined;
        let nextCursor: string | undefined;
        if (limit !== undefined && limit > 0 && page.length > limit) {
          page = page.slice(-limit);
          nextCursor = page[0]?.info.id;
        }
        return {
          result: {
            messages: clone(page),
            ...(nextCursor === undefined ? {} : { nextCursor }),
          },
        };
      }
      case "messages.send": {
        const sessionID = typeof params.sessionID === "string" ? params.sessionID : "";
        const text = typeof params.text === "string" ? params.text : "";
        const messageID =
          typeof params.messageID === "string" && params.messageID.length > 0
            ? params.messageID
            : `msg_local_sent_${Date.now()}`;
        if (!sessionExists(sessionID)) throw rpcError("session_not_found", "session not found");
        const now = Date.now();
        const userInfo = {
          id: messageID,
          sessionID,
          role: "user" as const,
          time: { created: now },
        };
        const userPart: LocalPeerMessagePart = {
          id: `prt_${messageID}`,
          sessionID,
          messageID,
          type: "text",
          text,
        };
        const userMessage: LocalPeerMessage = { info: userInfo, parts: [userPart] };
        const list = messageList(sessionID);
        if (!list.some((message) => message.info.id === messageID)) list.push(userMessage);
        state.replySequence += 1;
        const replyID = `msg_local_reply_${state.replySequence}`;
        const initialReply = "Local synthetic reply. ";
        const replyDelta = "Streamed local update.";
        const assistantInfo = {
          id: replyID,
          sessionID,
          role: "assistant" as const,
          parentID: messageID,
          finish: "stop",
          time: { created: now + 1, completed: now + 3 },
        };
        const assistantPart: LocalPeerMessagePart = {
          id: `prt_${replyID}`,
          sessionID,
          messageID: replyID,
          type: "text",
          text: `${initialReply}${replyDelta}`,
        };
        list.push({ info: assistantInfo, parts: [assistantPart] });
        return {
          result: {},
          after: () => {
            if (socket !== ws || ws.readyState !== WS_OPEN) return;
            sendRawEvent({ type: "message.updated", properties: { info: userInfo } }, ws);
            sendRawEvent(
              {
                type: "message.part.updated",
                properties: { sessionID, messageID, part: userPart },
              },
              ws,
            );
            state.statuses[sessionID] = { type: "busy" };
            sendRawEvent(
              { type: "session.status", properties: { sessionID, status: { type: "busy" } } },
              ws,
            );
            sendRawEvent({ type: "message.updated", properties: { info: assistantInfo } }, ws);
            sendRawEvent(
              {
                type: "message.part.updated",
                properties: {
                  sessionID,
                  messageID: replyID,
                  part: { ...assistantPart, text: initialReply },
                },
              },
              ws,
            );
            trackTimer(() => {
              if (socket !== ws || ws.readyState !== WS_OPEN) return;
              sendRawEvent(
                {
                  type: "message.part.delta",
                  properties: {
                    sessionID,
                    messageID: replyID,
                    partID: assistantPart.id,
                    field: "text",
                    delta: replyDelta,
                  },
                },
                ws,
              );
              state.statuses[sessionID] = { type: "idle" };
              sendRawEvent({ type: "session.idle", properties: { sessionID } }, ws);
            }, 40);
          },
        };
      }
      case "session.abort": {
        const sessionID = typeof params.sessionID === "string" ? params.sessionID : "";
        if (!sessionExists(sessionID)) throw rpcError("session_not_found", "session not found");
        state.statuses[sessionID] = { type: "idle" };
        return {
          result: {},
          after: () => {
            if (socket !== ws || ws.readyState !== WS_OPEN) return;
            sendRawEvent({ type: "session.idle", properties: { sessionID } }, ws);
          },
        };
      }
      case "prompts.list":
        return {
          result: {
            questions: clone([...state.questions.values()]),
            permissions: clone([...state.permissions.values()]),
          },
        };
      case "question.reply": {
        const requestID = typeof params.requestID === "string" ? params.requestID : "";
        const pending = state.questions.get(requestID);
        if (pending === undefined) throw rpcError("prompt_expired", "prompt expired");
        state.questions.delete(requestID);
        return {
          result: {},
          after: () => {
            if (socket !== ws || ws.readyState !== WS_OPEN) return;
            sendRawEvent(
              {
                type: "question.replied",
                properties: { sessionID: pending.sessionID, requestID },
              },
              ws,
            );
          },
        };
      }
      case "question.reject": {
        const requestID = typeof params.requestID === "string" ? params.requestID : "";
        const pending = state.questions.get(requestID);
        if (pending === undefined) throw rpcError("prompt_expired", "prompt expired");
        state.questions.delete(requestID);
        return {
          result: {},
          after: () => {
            if (socket !== ws || ws.readyState !== WS_OPEN) return;
            sendRawEvent(
              {
                type: "question.rejected",
                properties: { sessionID: pending.sessionID, requestID },
              },
              ws,
            );
          },
        };
      }
      case "permission.reply": {
        const requestID = typeof params.requestID === "string" ? params.requestID : "";
        const reply = typeof params.reply === "string" ? params.reply : "once";
        const pending = state.permissions.get(requestID);
        if (pending === undefined) throw rpcError("prompt_expired", "prompt expired");
        state.permissions.delete(requestID);
        return {
          result: {},
          after: () => {
            if (socket !== ws || ws.readyState !== WS_OPEN) return;
            sendRawEvent(
              {
                type: "permission.replied",
                properties: { sessionID: pending.sessionID, requestID, reply },
              },
              ws,
            );
          },
        };
      }
      default:
        throw rpcError("unsupported_method", `unsupported RPC method: ${method}`);
    }
  }

  function onServerFrame(ws: PeerSocket, frame: Record<string, unknown>): void {
    if (frame.type === "ping") {
      if (ws.readyState === WS_OPEN) ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (frame.type !== "request") return;
    const id = typeof frame.id === "string" ? frame.id : "";
    const method = typeof frame.method === "string" ? frame.method : "";
    const params = isRecord(frame.params) ? frame.params : {};
    if (id.length === 0) return;
    try {
      const outcome = handleRpc(method, params, ws);
      if (ws.readyState === WS_OPEN) {
        ws.send(JSON.stringify({ type: "response", id, ok: true, result: outcome.result }));
      }
      outcome.after?.();
    } catch (error) {
      const code = (error as RpcError | undefined)?.code ?? "local_request_failed";
      const message = error instanceof Error ? error.message : String(error);
      if (ws.readyState === WS_OPEN) {
        ws.send(
          JSON.stringify({
            type: "response",
            id,
            ok: false,
            error: { code, message },
          }),
        );
      }
    }
  }

  async function openConnection(): Promise<string> {
    if (connected && socket !== null && socket.readyState === WS_OPEN) return targetId;
    if (connecting !== null) return connecting;
    connecting = new Promise<string>((resolve, reject) => {
      const ws = new NodeWebSocket(wsUrl);
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close(1000, "welcome_timeout");
        } catch {
          // ignore close race
        }
        reject(new Error("local peer timed out waiting for welcome"));
      }, 8_000);
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(message));
      };
      ws.onopen = () => {
        if (ws.readyState === WS_OPEN) ws.send(JSON.stringify(helloBase));
      };
      ws.onmessage = (event) => {
        const text = socketText(event.data);
        if (text === undefined) return;
        let frame: unknown;
        try {
          frame = JSON.parse(text) as unknown;
        } catch {
          return;
        }
        if (!isRecord(frame)) return;
        if (!settled && frame.type === "welcome") {
          settled = true;
          clearTimeout(timeout);
          targetId = typeof frame.targetId === "string" ? frame.targetId : targetId;
          socket = ws;
          connected = true;
          resolve(targetId);
          return;
        }
        onServerFrame(ws, frame);
      };
      ws.onerror = () => {
        fail("local peer WebSocket error");
      };
      ws.onclose = (event) => {
        if (socket === ws) {
          socket = null;
          connected = false;
        }
        if (!settled) {
          fail(`local peer closed before welcome (${String(event.code)} ${String(event.reason)})`);
        }
      };
    });
    try {
      return await connecting;
    } finally {
      connecting = null;
    }
  }

  async function closeSocket(): Promise<void> {
    const ws = socket;
    socket = null;
    connected = false;
    if (ws === null) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(finish, 750);
      ws.addEventListener("close", () => finish(), { once: true });
      try {
        if (ws.readyState === WS_CLOSED) finish();
        else ws.close(1000, "fixture_offline");
      } catch {
        finish();
      }
    });
  }

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";
    const pathname = url.pathname;

    if (pathname === "/__state" && method === "GET") {
      writeJson(response, 200, {
        targetId,
        connected,
        label: options.label,
        sessions: state.sessions,
        messages: Object.fromEntries([...state.messages.entries()].map(([id, list]) => [id, list])),
        statuses: state.statuses,
        questions: [...state.questions.values()],
        permissions: [...state.permissions.values()],
        requests: state.requests,
      });
      return;
    }

    if (pathname === "/__control" && method === "POST") {
      const bodyText = await readBody(request);
      let parsed: unknown;
      try {
        parsed = bodyText.trim().length === 0 ? {} : (JSON.parse(bodyText) as unknown);
      } catch {
        writeJson(response, 400, { error: "invalid_json" });
        return;
      }
      if (!isRecord(parsed)) {
        writeJson(response, 400, { error: "invalid_body" });
        return;
      }
      try {
        if (parsed.reset === true) {
          await closeSocket();
          clearTimers();
          state = makeInitialState();
          if (parsed.online !== false) {
            await openConnection();
          }
          writeJson(response, 200, { ok: true, reset: true, targetId, connected });
          return;
        }
        if (parsed.offline === true) {
          clearTimers();
          await closeSocket();
          writeJson(response, 200, { ok: true, offline: true });
          return;
        }
        if (parsed.online === true || parsed.reconnect === true) {
          const id = await openConnection();
          writeJson(response, 200, { ok: true, online: true, targetId: id });
          return;
        }
        if (parsed.question !== undefined) {
          const question = isRecord(parsed.question) ? parsed.question : {};
          if (typeof question.id !== "string" || typeof question.sessionID !== "string") {
            writeJson(response, 400, { error: "question_requires_id_and_sessionID" });
            return;
          }
          state.questions.set(question.id, clone(question) as LocalPeerQuestion);
          sendRawEvent({ type: "question.asked", properties: question });
          writeJson(response, 200, { ok: true, question: question.id });
          return;
        }
        if (parsed.permission !== undefined) {
          const permission = isRecord(parsed.permission) ? parsed.permission : {};
          if (typeof permission.id !== "string" || typeof permission.sessionID !== "string") {
            writeJson(response, 400, { error: "permission_requires_id_and_sessionID" });
            return;
          }
          state.permissions.set(permission.id, clone(permission) as LocalPeerPermission);
          sendRawEvent({ type: "permission.asked", properties: permission });
          writeJson(response, 200, { ok: true, permission: permission.id });
          return;
        }
        if (parsed.eventsDropped !== undefined) {
          const dropped = isRecord(parsed.eventsDropped) ? parsed.eventsDropped : {};
          const count =
            typeof dropped.count === "number" && Number.isInteger(dropped.count)
              ? dropped.count
              : 1;
          const reason = typeof dropped.reason === "string" ? dropped.reason : undefined;
          sendFrame({
            type: "events.dropped",
            count,
            ...(reason === undefined ? {} : { reason }),
          });
          writeJson(response, 200, { ok: true, eventsDropped: count });
          return;
        }
        const rawEvents: Record<string, unknown>[] = [];
        if (isRecord(parsed.event)) rawEvents.push(parsed.event);
        if (Array.isArray(parsed.frames)) {
          for (const frame of parsed.frames) {
            if (isRecord(frame)) rawEvents.push(frame);
          }
        }
        if (Array.isArray(parsed.events)) {
          for (const event of parsed.events) {
            if (isRecord(event)) rawEvents.push(event);
          }
        }
        for (const event of rawEvents) sendRawEvent(event);
        writeJson(response, 200, { ok: true, accepted: rawEvents.length });
        return;
      } catch (error) {
        writeJson(response, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }

    writeJson(response, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("local peer control server did not bind");
  }
  const controlUrl = `http://127.0.0.1:${address.port}`;
  await openConnection();

  return {
    controlUrl,
    get targetId() {
      return targetId;
    },
    label: options.label,
    machine: options.machine ?? options.project.id,
    sendRawEvent(event) {
      return sendRawEvent(event);
    },
    disconnect: closeSocket,
    reconnect: openConnection,
    async stop() {
      if (stopped) return;
      stopped = true;
      clearTimers();
      await closeSocket();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
