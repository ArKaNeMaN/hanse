/**
 * Coordinator-side local instance service.
 *
 * Owns live plugin WebSocket links, target rows/descriptors, per-link RPC correlation, raw event
 * projection/fanout to per-target SSE subscribers, local drafts, and token revocation revalidation.
 * History stays in the local OpenCode instance; only token/target metadata and drafts live in the
 * coordinator database.
 */

import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { isSessionId, MAX_DRAFT_BYTES } from "../chat/state.js";
import { deriveTurn } from "../chat/turn.js";
import type { Logger } from "../logging/logger.js";
import { acceptWebSocket, type WebSocketPeer, websocketHandshakeError } from "../runner/ws.js";
import type {
  ChatCapabilities,
  ChatEvent,
  ChatMessagePage,
  ChatMessageRecord,
  ChatPromptsResult,
  ChatSessionStatus,
  ChatSessionSummary,
  ChatTargetDescriptor,
  ChatTurnSnapshot,
} from "../shared/chat-contract.js";
import { CHAT_CONTRACT_VERSION, supports } from "../shared/chat-contract.js";
import type { SqliteDatabase } from "../store/index.js";
import { LocalAdapterError, type LocalHarnessAdapter, type LocalRpcTransport } from "./adapter.js";
import { createLocalAdapter } from "./opencode-adapter.js";
import {
  closeForReason,
  type HelloFrame,
  isReadRpcMethod,
  LOCAL_EVENT_QUEUE_MAX_BYTES,
  LOCAL_EVENT_QUEUE_MAX_EVENTS,
  LOCAL_HEARTBEAT_MS,
  LOCAL_HELLO_TIMEOUT_MS,
  LOCAL_MAX_INFLIGHT_RPC,
  LOCAL_MAX_MESSAGE_BYTES,
  LOCAL_MAX_PENDING_UNAUTHENTICATED,
  LOCAL_MAX_SUBSCRIBERS_PER_TARGET,
  LOCAL_MUTATION_RPC_TIMEOUT_MS,
  LOCAL_OFFLINE_TIMEOUT_MS,
  LOCAL_READ_RPC_TIMEOUT_MS,
  type LocalCloseReason,
  type LocalProjectInfo,
  LocalProtocolError,
  parseClientFrame,
  type RequestFrame,
  type ResponseFrame,
  validateHarnessSupport,
} from "./protocol.js";
import { verifyPluginToken } from "./tokens.js";

const TOKEN_LAST_USED_THROTTLE_MS = 60_000;
const TURN_PAGE_LIMIT = 30;
const TURN_PAGE_BUDGET = 3;

export interface LocalInstanceServiceOptions {
  db: SqliteDatabase;
  logger?: Logger;
  pluginArtifactPath?: string;
  now?: () => number;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  offlineTimeoutMs?: number;
  rpcReadTimeoutMs?: number;
  rpcMutationTimeoutMs?: number;
  revokeRecheckMs?: number;
  subscriberCap?: number;
  maxPendingUnauthenticated?: number;
  maxInflightRpc?: number;
}

export type LocalSendOutcome = "not_sent" | "unknown";

export class LocalServiceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly capability?: string;
  readonly outcome?: LocalSendOutcome;
  readonly messageID?: string;
  readonly sessionID?: string;

  constructor(
    code: string,
    status: number,
    message: string,
    extra: {
      capability?: string;
      outcome?: LocalSendOutcome;
      messageID?: string;
      sessionID?: string;
    } = {},
  ) {
    super(message);
    this.name = "LocalServiceError";
    this.code = code;
    this.status = status;
    if (extra.capability !== undefined) this.capability = extra.capability;
    if (extra.outcome !== undefined) this.outcome = extra.outcome;
    if (extra.messageID !== undefined) this.messageID = extra.messageID;
    if (extra.sessionID !== undefined) this.sessionID = extra.sessionID;
  }
}

export interface LocalEventSubscriber {
  onEvent(event: ChatEvent): void;
  onEnd(): void;
}

interface TargetRow {
  id: string;
  token_id: string;
  instance_key: string;
  harness: string;
  harness_version: string;
  plugin_version: string;
  label: string;
  project_id: string | null;
  project_name: string | null;
  directory: string | null;
  worktree: string | null;
  capabilities_json: string;
  online: number;
  connected_at: string | null;
  last_seen_at: string | null;
  disconnected_at: string | null;
  created_at: string;
  updated_at: string;
  machine: string;
}

interface PendingRpc {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: LocalProtocolError) => void;
  readonly timer: NodeJS.Timeout;
}

interface LivePeer {
  readonly targetId: string;
  readonly tokenId: string;
  readonly machine: string;
  readonly epoch: number;
  readonly peer: WebSocketPeer;
  readonly hello: HelloFrame;
  readonly capabilities: ChatCapabilities;
  readonly adapter: LocalHarnessAdapter;
  readonly rpc: Map<string, PendingRpc>;
  heartbeatTimer?: NodeJS.Timeout;
  timeoutTimer?: NodeJS.Timeout;
  lastSeenAt: number;
  lastDbSeenAt: number;
  cleaned: boolean;
}

interface Connection {
  readonly peer: WebSocketPeer;
  pending: boolean;
  live?: LivePeer;
  helloTimer?: NodeJS.Timeout;
  closed: boolean;
}

interface DraftRow {
  text: string;
  updatedAt: string;
}

interface DraftSummary {
  hasText: boolean;
  attachmentCount: number;
  emptyDraft: boolean;
  updatedAt: string | null;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseCapabilities(json: string): ChatCapabilities {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const capabilities: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") capabilities[key] = value;
    }
    return capabilities;
  } catch {
    return {};
  }
}

function descriptorFromRow(row: TargetRow): ChatTargetDescriptor {
  const project: { id?: string; name?: string; directory?: string } = {};
  if (row.project_id !== null) project.id = row.project_id;
  if (row.project_name !== null) project.name = row.project_name;
  if (row.directory !== null) project.directory = row.directory;
  return {
    id: row.id,
    kind: "local",
    harness: { id: row.harness, version: row.harness_version },
    label: row.label,
    machine: row.machine,
    ...(Object.keys(project).length === 0 ? {} : { project }),
    contractVersion: CHAT_CONTRACT_VERSION,
    capabilities: parseCapabilities(row.capabilities_json),
    online: row.online === 1,
    ...(row.connected_at === null ? {} : { connectedAt: row.connected_at }),
    ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  };
}

function closeReasonForProtocolCode(code: string): LocalCloseReason {
  switch (code) {
    case "unsupported_protocol":
      return "unsupported_protocol";
    case "unsupported_harness_version":
      return "unsupported_harness_version";
    case "harness_not_supported":
      return "harness_not_supported";
    case "invalid_plugin_token":
      return "invalid_plugin_token";
    case "message_too_large":
      return "message_too_large";
    default:
      return "protocol_error";
  }
}

function sanitizeLabel(raw: string, fallback: string): string {
  const singleLine = raw.replace(/[\r\n\t]+/g, " ");
  const cleaned = Array.from(singleLine)
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
    })
    .join("")
    .trim();
  const bounded = Array.from(cleaned).slice(0, 256).join("").trim();
  if (bounded.length > 0) return bounded;
  const fallbackBounded = Array.from(fallback).slice(0, 256).join("").trim();
  return fallbackBounded.length > 0 ? fallbackBounded : "local";
}

function deriveLabel(hello: HelloFrame, machine: string): string {
  const explicit = hello.label ?? hello.project.name ?? path.basename(hello.project.directory);
  return sanitizeLabel(explicit, machine);
}

function hasVisibleTextAssistant(messages: readonly ChatMessageRecord[]): boolean {
  return messages.some((message) => {
    if (message.info.role !== "assistant") return false;
    return message.parts.some((part) => {
      if (part.type !== "text") return false;
      if (part.synthetic === true || part.ignored === true) return false;
      const text = part.text;
      return typeof text === "string" && text.trim().length > 0;
    });
  });
}

export class LocalInstanceService {
  readonly #db: SqliteDatabase;
  readonly #logger: Logger | undefined;
  readonly #pluginArtifactPath: string;
  readonly #now: () => number;
  readonly #helloTimeoutMs: number;
  readonly #heartbeatMs: number;
  readonly #offlineTimeoutMs: number;
  readonly #rpcReadTimeoutMs: number;
  readonly #rpcMutationTimeoutMs: number;
  readonly #revokeRecheckMs: number;
  readonly #subscriberCap: number;
  readonly #maxPendingUnauthenticated: number;
  readonly #maxInflightRpc: number;
  readonly #pending = new Set<Connection>();
  readonly #live = new Map<string, LivePeer>();
  readonly #subscribers = new Map<string, Set<LocalEventSubscriber>>();
  #epoch = 0;
  #revokeTimer: NodeJS.Timeout | undefined;
  #disposed = false;

  constructor(options: LocalInstanceServiceOptions);
  constructor(db: SqliteDatabase, logger?: Logger);
  constructor(optionsOrDb: LocalInstanceServiceOptions | SqliteDatabase, logger?: Logger) {
    const options: LocalInstanceServiceOptions =
      "db" in optionsOrDb
        ? optionsOrDb
        : { db: optionsOrDb, ...(logger === undefined ? {} : { logger }) };
    this.#db = options.db;
    this.#logger = options.logger;
    this.#pluginArtifactPath = path.resolve(
      options.pluginArtifactPath ?? path.join("dist", "local-plugin", "hanse.js"),
    );
    this.#now = options.now ?? Date.now;
    this.#helloTimeoutMs = options.helloTimeoutMs ?? LOCAL_HELLO_TIMEOUT_MS;
    this.#heartbeatMs = options.heartbeatMs ?? LOCAL_HEARTBEAT_MS;
    this.#offlineTimeoutMs = options.offlineTimeoutMs ?? LOCAL_OFFLINE_TIMEOUT_MS;
    this.#rpcReadTimeoutMs = options.rpcReadTimeoutMs ?? LOCAL_READ_RPC_TIMEOUT_MS;
    this.#rpcMutationTimeoutMs = options.rpcMutationTimeoutMs ?? LOCAL_MUTATION_RPC_TIMEOUT_MS;
    this.#revokeRecheckMs = options.revokeRecheckMs ?? 5_000;
    this.#subscriberCap = options.subscriberCap ?? LOCAL_MAX_SUBSCRIBERS_PER_TARGET;
    this.#maxPendingUnauthenticated =
      options.maxPendingUnauthenticated ?? LOCAL_MAX_PENDING_UNAUTHENTICATED;
    this.#maxInflightRpc = options.maxInflightRpc ?? LOCAL_MAX_INFLIGHT_RPC;
    this.#markAllOffline();
    this.#revokeTimer = setInterval(() => {
      try {
        this.revalidatePeers();
      } catch (error) {
        this.#logger?.warn("local.revalidate.error", {
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }, this.#revokeRecheckMs);
    this.#revokeTimer.unref?.();
  }

  /** Test/dev helper: the configured plugin artifact path. */
  pluginArtifactPath(): string {
    return this.#pluginArtifactPath;
  }

  get eventQueueLimits(): { maxEvents: number; maxBytes: number } {
    return { maxEvents: LOCAL_EVENT_QUEUE_MAX_EVENTS, maxBytes: LOCAL_EVENT_QUEUE_MAX_BYTES };
  }

  #nowMs(): number {
    return this.#now();
  }

  #nowIso(): string {
    return new Date(this.#nowMs()).toISOString();
  }

  #markAllOffline(): void {
    const now = this.#nowIso();
    this.#db
      .prepare(
        "UPDATE local_targets SET online = 0, disconnected_at = ?, updated_at = ? WHERE online = 1",
      )
      .run(now, now);
  }

  #targetRow(targetId: string): TargetRow | undefined {
    return this.#db
      .prepare(
        `SELECT t.id, t.token_id, t.instance_key, t.harness, t.harness_version, t.plugin_version,
                t.label, t.project_id, t.project_name, t.directory, t.worktree,
                t.capabilities_json, t.online, t.connected_at, t.last_seen_at,
                t.disconnected_at, t.created_at, t.updated_at, p.name AS machine
           FROM local_targets t
           JOIN local_plugin_tokens p ON p.id = t.token_id
          WHERE t.id = ?`,
      )
      .get(targetId) as TargetRow | undefined;
  }

  requireTarget(targetId: string): ChatTargetDescriptor {
    const row = this.#targetRow(targetId);
    if (row === undefined) {
      throw new LocalServiceError("target_not_found", 404, "local target not found");
    }
    return descriptorFromRow(row);
  }

  listTargets(): ChatTargetDescriptor[] {
    const rows = this.#db
      .prepare(
        `SELECT t.id, t.token_id, t.instance_key, t.harness, t.harness_version, t.plugin_version,
                t.label, t.project_id, t.project_name, t.directory, t.worktree,
                t.capabilities_json, t.online, t.connected_at, t.last_seen_at,
                t.disconnected_at, t.created_at, t.updated_at, p.name AS machine
           FROM local_targets t
           JOIN local_plugin_tokens p ON p.id = t.token_id`,
      )
      .all() as TargetRow[];
    return rows
      .map(descriptorFromRow)
      .sort(
        (left, right) =>
          compareStrings(left.machine, right.machine) ||
          compareStrings(left.label, right.label) ||
          compareStrings(left.id, right.id),
      );
  }

  assertCapability(targetId: string, capability: string): void {
    const row = this.#targetRow(targetId);
    if (row === undefined) {
      throw new LocalServiceError("target_not_found", 404, "local target not found");
    }
    this.#checkCapability(row, capability);
  }

  #checkCapability(row: TargetRow, capability: string): void {
    const capabilities = parseCapabilities(row.capabilities_json);
    if (!supports(capabilities, capability)) {
      this.#logger?.warn("local.unsupported_capability", { targetId: row.id, capability });
      throw new LocalServiceError(
        "unsupported_capability",
        409,
        `capability "${capability}" is not supported by this target`,
        { capability },
      );
    }
  }

  #requireLive(targetId: string, capability?: string): { row: TargetRow; live: LivePeer } {
    const row = this.#targetRow(targetId);
    if (row === undefined) {
      throw new LocalServiceError("target_not_found", 404, "local target not found");
    }
    if (capability !== undefined) this.#checkCapability(row, capability);
    const live = this.#live.get(targetId);
    if (live === undefined) {
      throw new LocalServiceError("target_offline", 503, "local target is offline");
    }
    return { row, live };
  }

  #requireSessionId(sessionId: string): void {
    if (!isSessionId(sessionId)) {
      throw new LocalServiceError("invalid_local_session", 400, "invalid local session id");
    }
  }

  #requireDraftTarget(targetId: string): TargetRow {
    const row = this.#targetRow(targetId);
    if (row === undefined) {
      throw new LocalServiceError("target_not_found", 404, "local target not found");
    }
    return row;
  }

  #draftSummaries(targetId: string, sessionIds: readonly string[]): Map<string, DraftSummary> {
    const wanted = new Set(sessionIds);
    const rows = this.#db
      .prepare(
        "SELECT session_id AS sessionId, text, updated_at AS updatedAt FROM local_drafts WHERE target_id = ?",
      )
      .all(targetId) as Array<{ sessionId: string; text: string; updatedAt: string }>;
    const summaries = new Map<string, DraftSummary>();
    for (const row of rows) {
      if (!wanted.has(row.sessionId)) continue;
      summaries.set(row.sessionId, {
        hasText: row.text.trim().length > 0,
        attachmentCount: 0,
        emptyDraft: false,
        updatedAt: row.updatedAt,
      });
    }
    for (const sessionId of sessionIds) {
      if (summaries.has(sessionId)) continue;
      summaries.set(sessionId, {
        hasText: false,
        attachmentCount: 0,
        emptyDraft: false,
        updatedAt: null,
      });
    }
    return summaries;
  }

  async listSessions(targetId: string): Promise<ChatSessionSummary[]> {
    const { live } = this.#requireLive(targetId, "sessions.list");
    const result = await live.adapter.listSessions();
    const summaries = this.#draftSummaries(
      targetId,
      result.sessions.map((session) => session.id),
    );
    return result.sessions.map((session) => ({
      ...session,
      draft: summaries.get(session.id),
    }));
  }

  async createSession(targetId: string, input: { title?: string }): Promise<ChatSessionSummary> {
    const { live } = this.#requireLive(targetId, "sessions.create");
    return live.adapter.createSession(input);
  }

  async listMessages(
    targetId: string,
    sessionId: string,
    opts: { limit?: number; before?: string } = {},
  ): Promise<ChatMessagePage> {
    const { row, live } = this.#requireLive(targetId, "messages.read");
    this.#requireSessionId(sessionId);
    if (opts.limit !== undefined || opts.before !== undefined) {
      this.#checkCapability(row, "messages.pagination");
    }
    return live.adapter.listMessages(sessionId, opts);
  }

  #sendFailure(error: unknown, sessionId: string): LocalServiceError {
    if (error instanceof LocalServiceError) {
      return new LocalServiceError(error.code, error.status, error.message, {
        ...(error.capability === undefined ? {} : { capability: error.capability }),
        outcome: "not_sent",
      });
    }
    if (error instanceof LocalProtocolError) {
      if (error.origin === "timeout") {
        return new LocalServiceError("plugin_timeout", 502, error.message, {
          outcome: "unknown",
          sessionID: sessionId,
        });
      }
      if (error.origin === "transport") {
        return new LocalServiceError("local_request_failed", 502, error.message, {
          outcome: "unknown",
          sessionID: sessionId,
        });
      }
      if (error.origin === "response") {
        if (error.code === "session_not_found") {
          return new LocalServiceError("session_not_found", 404, error.message, {
            outcome: "not_sent",
          });
        }
        if (error.code === "invalid_session" || error.code === "invalid_local_session") {
          return new LocalServiceError("invalid_local_session", 400, error.message, {
            outcome: "not_sent",
          });
        }
        if (error.code === "plugin_timeout") {
          return new LocalServiceError("plugin_timeout", 502, error.message, {
            outcome: "not_sent",
          });
        }
        return new LocalServiceError("local_request_failed", 502, error.message, {
          outcome: "not_sent",
        });
      }
      return new LocalServiceError("local_request_failed", 502, error.message, {
        outcome: "not_sent",
      });
    }
    if (error instanceof LocalAdapterError) {
      return new LocalServiceError(error.code, error.status, error.message, {
        outcome: "not_sent",
      });
    }
    return new LocalServiceError(
      "local_request_failed",
      502,
      error instanceof Error ? error.message : String(error),
      { outcome: "not_sent" },
    );
  }

  async sendMessage(
    targetId: string,
    sessionId: string,
    text: string,
    messageID: string,
  ): Promise<{ accepted: true; messageID: string; userMessageID: string; sessionID: string }> {
    let live: LivePeer;
    try {
      const found = this.#requireLive(targetId, "messages.send");
      this.#requireSessionId(sessionId);
      live = found.live;
    } catch (error) {
      throw this.#sendFailure(error, sessionId);
    }
    try {
      await live.adapter.sendPrompt({ sessionId, text, messageID });
    } catch (error) {
      const failure = this.#sendFailure(error, sessionId);
      if (failure.outcome === "unknown") {
        throw new LocalServiceError(failure.code, failure.status, failure.message, {
          outcome: "unknown",
          messageID,
          sessionID: sessionId,
        });
      }
      throw failure;
    }
    this.#db
      .prepare("DELETE FROM local_drafts WHERE target_id = ? AND session_id = ?")
      .run(targetId, sessionId);
    return { accepted: true, messageID, userMessageID: messageID, sessionID: sessionId };
  }

  async abortSession(targetId: string, sessionId: string): Promise<{ aborted: true }> {
    const { live } = this.#requireLive(targetId, "turn.abort");
    this.#requireSessionId(sessionId);
    await live.adapter.abortSession(sessionId);
    return { aborted: true };
  }

  async getTurn(targetId: string, sessionId: string): Promise<ChatTurnSnapshot> {
    const { live } = this.#requireLive(targetId, "turn.snapshot");
    this.#requireSessionId(sessionId);
    const sessionsPage = await live.adapter.listSessions();
    const session = sessionsPage.sessions.find((candidate) => candidate.id === sessionId);
    if (session === undefined) {
      throw new LocalServiceError("session_not_found", 404, "local session not found");
    }
    const status: ChatSessionStatus | undefined = session.status;
    const parentID = session.parentID;
    const isSubagent =
      typeof parentID === "string" && parentID.length > 0 && parentID !== sessionId;

    let messages: ChatMessageRecord[] = [];
    let before: string | undefined;
    let queuedTruncated = false;
    for (let pageIndex = 0; pageIndex < TURN_PAGE_BUDGET; pageIndex += 1) {
      const page = await live.adapter.listMessages(sessionId, {
        limit: TURN_PAGE_LIMIT,
        ...(before === undefined ? {} : { before }),
      });
      messages = [...page.messages, ...messages];
      if (hasVisibleTextAssistant(messages)) {
        queuedTruncated = false;
        break;
      }
      if (page.nextCursor === undefined) {
        queuedTruncated = false;
        break;
      }
      if (pageIndex === TURN_PAGE_BUDGET - 1) {
        queuedTruncated = true;
        break;
      }
      before = page.nextCursor;
    }
    const snapshot = deriveTurn(messages, status, {
      isSubagent,
      settling: false,
      queuedTruncated,
    });
    return { ...snapshot, sessionID: sessionId };
  }

  getDraft(
    targetId: string,
    sessionId: string,
  ): {
    text: string;
    pendingSends: [];
    attachments: [];
    quota: { percent: 0 };
    updatedAt: string | null;
  } {
    this.#requireDraftTarget(targetId);
    this.#requireSessionId(sessionId);
    const row = this.#db
      .prepare(
        "SELECT text, updated_at AS updatedAt FROM local_drafts WHERE target_id = ? AND session_id = ?",
      )
      .get(targetId, sessionId) as DraftRow | undefined;
    return {
      text: row?.text ?? "",
      pendingSends: [],
      attachments: [],
      quota: { percent: 0 },
      updatedAt: row?.updatedAt ?? null,
    };
  }

  putDraft(targetId: string, sessionId: string, text: string): { text: string; updatedAt: string } {
    this.#requireDraftTarget(targetId);
    this.#requireSessionId(sessionId);
    if (Buffer.byteLength(text, "utf8") > MAX_DRAFT_BYTES) {
      throw new LocalServiceError("draft_too_large", 400, "draft is too large");
    }
    const now = this.#nowIso();
    this.#db
      .prepare(
        `INSERT INTO local_drafts (target_id, session_id, text, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(target_id, session_id)
         DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      )
      .run(targetId, sessionId, text, now);
    return { text, updatedAt: now };
  }

  touch(targetId: string, sessionId: string): { ok: true } {
    this.#requireDraftTarget(targetId);
    this.#requireSessionId(sessionId);
    return { ok: true };
  }

  deleteIfEmpty(targetId: string, sessionId: string): { deleted: false } {
    this.#requireDraftTarget(targetId);
    this.#requireSessionId(sessionId);
    return { deleted: false };
  }

  async listPrompts(targetId: string): Promise<ChatPromptsResult> {
    const row = this.#requireDraftTarget(targetId);
    const capabilities = parseCapabilities(row.capabilities_json);
    const canQuestions = supports(capabilities, "interactions.questions");
    const canPermissions = supports(capabilities, "interactions.permissions");
    if (!canQuestions && !canPermissions) {
      this.#logger?.warn("local.unsupported_capability", {
        targetId,
        capability: "interactions.questions",
      });
      throw new LocalServiceError(
        "unsupported_capability",
        409,
        'capability "interactions.questions" is not supported by this target',
        { capability: "interactions.questions" },
      );
    }
    const live = this.#live.get(targetId);
    if (live === undefined) {
      throw new LocalServiceError("target_offline", 503, "local target is offline");
    }
    const result = await live.adapter.listPrompts();
    return {
      ...result,
      questions: canQuestions ? result.questions : [],
      permissions: canPermissions ? result.permissions : [],
    };
  }

  async replyQuestion(targetId: string, requestId: string, answers: string[][]): Promise<void> {
    const { live } = this.#requireLive(targetId, "interactions.questions");
    await live.adapter.replyQuestion(requestId, answers);
  }

  async rejectQuestion(targetId: string, requestId: string): Promise<void> {
    const { live } = this.#requireLive(targetId, "interactions.questions");
    await live.adapter.rejectQuestion(requestId);
  }

  async replyPermission(
    targetId: string,
    requestId: string,
    reply: string,
    message?: string,
  ): Promise<void> {
    const { live } = this.#requireLive(targetId, "interactions.permissions");
    await live.adapter.replyPermission(requestId, reply, message);
  }

  subscribeEvents(targetId: string, subscriber: LocalEventSubscriber): () => void {
    const row = this.#requireDraftTarget(targetId);
    this.#checkCapability(row, "events.stream");
    if (this.#live.get(targetId) === undefined) {
      throw new LocalServiceError("target_offline", 503, "local target is offline");
    }
    let set = this.#subscribers.get(targetId);
    if (set === undefined) {
      set = new Set();
      this.#subscribers.set(targetId, set);
    }
    if (set.size >= this.#subscriberCap) {
      throw new LocalServiceError("stream_limit", 429, "too many local event streams");
    }
    set.add(subscriber);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const current = this.#subscribers.get(targetId);
      if (current === undefined) return;
      current.delete(subscriber);
      if (current.size === 0) this.#subscribers.delete(targetId);
    };
  }

  /** Revalidate every live peer's token/target against the database (cross-process revoke). */
  revalidatePeers(): void {
    for (const live of [...this.#live.values()]) {
      if (!this.#peerValidInDb(live)) {
        this.#closeLivePeer(live, "invalid_plugin_token", "token_revoked");
      }
    }
  }

  /** Close live links during drain/dispose with code 1012 and clear timers. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#revokeTimer !== undefined) {
      clearInterval(this.#revokeTimer);
      this.#revokeTimer = undefined;
    }
    for (const connection of [...this.#pending]) {
      if (connection.helloTimer !== undefined) {
        clearTimeout(connection.helloTimer);
        connection.helloTimer = undefined;
      }
      connection.closed = true;
      this.#pending.delete(connection);
      const close = closeForReason("drain");
      connection.peer.close(close.code, close.reason);
    }
    for (const live of [...this.#live.values()]) {
      this.#closeLivePeer(live, "drain", "dispose");
    }
    for (const [targetId, set] of [...this.#subscribers]) {
      this.#subscribers.delete(targetId);
      for (const subscriber of [...set]) {
        try {
          subscriber.onEnd();
        } catch (error) {
          this.#logger?.warn("local.stream.error", {
            targetId,
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    this.#markAllOffline();
  }

  /** Accept a plugin WebSocket upgrade on `/api/local/link` (server owns drain checks). */
  acceptLink(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.#disposed) {
      socket.write(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      socket.end();
      return;
    }
    const handshakeError = websocketHandshakeError(request);
    if (handshakeError !== undefined) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.end();
      this.#logger?.info("local.link.reject", { reason: "invalid_handshake" });
      return;
    }
    if (this.#pending.size >= this.#maxPendingUnauthenticated) {
      socket.write(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      socket.end();
      this.#logger?.info("local.link.reject", { reason: "pending_limit" });
      return;
    }
    const peer = acceptWebSocket(request, socket, head, {
      maxMessageBytes: LOCAL_MAX_MESSAGE_BYTES,
      rejectBinary: true,
      closeReasons: {
        messageTooLarge: closeForReason("message_too_large").reason,
        protocolError: closeForReason("protocol_error").reason,
        binaryRejected: closeForReason("binary_not_allowed").reason,
      },
    });
    const connection: Connection = { peer, pending: true, closed: false };
    this.#pending.add(connection);
    connection.helloTimer = setTimeout(() => {
      this.#handleHelloTimeout(connection);
    }, this.#helloTimeoutMs);
    connection.helloTimer.unref?.();
    peer.onClose(() => {
      this.#handleConnectionClose(connection);
    });
    peer.onMessage((data, type) => {
      if (type !== "text") {
        this.#rejectPending(connection, "binary_not_allowed", "binary_frame");
        return;
      }
      this.#handleConnectionMessage(connection, data);
    });
  }

  #pendingCount(): number {
    return this.#pending.size;
  }

  #handleHelloTimeout(connection: Connection): void {
    if (!connection.pending || connection.closed) return;
    this.#rejectPending(connection, "protocol_error", "hello_timeout");
  }

  #handleConnectionClose(connection: Connection): void {
    if (connection.closed) return;
    connection.closed = true;
    if (connection.helloTimer !== undefined) {
      clearTimeout(connection.helloTimer);
      connection.helloTimer = undefined;
    }
    if (connection.pending) {
      connection.pending = false;
      this.#pending.delete(connection);
      this.#logger?.info("local.link.close", { reason: "closed_before_hello" });
    }
    if (connection.live !== undefined) {
      this.#handlePeerClosed(connection.live, "closed");
    }
  }

  #rejectPending(connection: Connection, reason: LocalCloseReason, logReason: string): void {
    if (connection.closed) return;
    connection.closed = true;
    connection.pending = false;
    if (connection.helloTimer !== undefined) {
      clearTimeout(connection.helloTimer);
      connection.helloTimer = undefined;
    }
    this.#pending.delete(connection);
    const close = closeForReason(reason);
    connection.peer.close(close.code, close.reason);
    this.#logger?.info("local.link.reject", { reason: logReason });
  }

  #handleConnectionMessage(connection: Connection, data: Buffer): void {
    if (connection.closed) return;
    if (connection.live !== undefined) {
      this.#handleLiveFrame(connection.live, data);
      return;
    }
    if (!connection.pending) return;
    const parsed = parseClientFrame(data);
    if (!parsed.ok) {
      this.#rejectPending(
        connection,
        closeReasonForProtocolCode(parsed.error.code),
        parsed.error.code,
      );
      return;
    }
    if (parsed.value.type !== "hello") {
      this.#rejectPending(connection, "protocol_error", "hello_required");
      return;
    }
    const hello = parsed.value;
    const identity = verifyPluginToken(this.#db, hello.token);
    if (identity === undefined) {
      this.#rejectPending(connection, "invalid_plugin_token", "invalid_plugin_token");
      return;
    }
    const unsupported = validateHarnessSupport(hello);
    if (unsupported !== undefined) {
      this.#rejectPending(
        connection,
        closeReasonForProtocolCode(unsupported.code),
        unsupported.code,
      );
      return;
    }
    try {
      this.#acceptHello(connection, hello, identity);
    } catch {
      this.#rejectPending(connection, "protocol_error", "registration_failed");
    }
  }

  #acceptHello(
    connection: Connection,
    hello: HelloFrame,
    identity: { id: string; name: string },
  ): void {
    connection.pending = false;
    this.#pending.delete(connection);
    if (connection.helloTimer !== undefined) {
      clearTimeout(connection.helloTimer);
      connection.helloTimer = undefined;
    }
    const holder: { live?: LivePeer } = {};
    const transport: LocalRpcTransport = {
      request: async <R>(method: string, params?: Record<string, unknown>): Promise<R> => {
        const current = holder.live;
        if (current === undefined) {
          throw new LocalProtocolError(
            "target_not_connected",
            "local peer is not connected",
            "transport",
          );
        }
        return this.#requestRpc<R>(current, method, params);
      },
    };
    let adapter: LocalHarnessAdapter;
    try {
      adapter = createLocalAdapter(transport, hello);
    } catch (error) {
      const code = error instanceof LocalProtocolError ? error.code : "harness_not_supported";
      this.#rejectPending(connection, closeReasonForProtocolCode(code), code);
      return;
    }
    const nowMs = this.#nowMs();
    const now = new Date(nowMs).toISOString();
    const machine = identity.name;
    const label = deriveLabel(hello, machine);
    const instanceKey = createHash("sha256")
      .update(`${hello.harness.id}\u0000${hello.project.id}\u0000${hello.project.directory}`)
      .digest("hex");
    const capabilitiesJson = JSON.stringify(adapter.capabilities);
    const targetId = this.#upsertTarget({
      tokenId: identity.id,
      instanceKey,
      hello,
      label,
      capabilitiesJson,
      now,
    });
    this.#updateTokenLastUsed(identity.id, nowMs, now);
    this.#epoch += 1;
    const epoch = this.#epoch;
    const livePeer: LivePeer = {
      targetId,
      tokenId: identity.id,
      machine,
      epoch,
      peer: connection.peer,
      hello,
      capabilities: adapter.capabilities,
      adapter,
      rpc: new Map(),
      lastSeenAt: nowMs,
      lastDbSeenAt: nowMs,
      cleaned: false,
    };
    holder.live = livePeer;
    connection.live = livePeer;
    const previous = this.#live.get(targetId);
    this.#live.set(targetId, livePeer);
    if (previous !== undefined) {
      const close = closeForReason("duplicate_replaced");
      previous.peer.close(close.code, close.reason);
      this.#handlePeerClosed(previous, "duplicate_replaced");
    }
    this.#startPeerTimers(livePeer);
    const welcome = {
      type: "welcome" as const,
      protocol: 1,
      targetId,
      capabilities: adapter.capabilities,
      heartbeatMs: this.#heartbeatMs,
    };
    connection.peer.send(Buffer.from(JSON.stringify(welcome), "utf8"), "text");
    this.#logger?.info("local.link.open", {
      targetId,
      tokenId: identity.id,
      machine,
      harness: hello.harness.id,
      harnessVersion: hello.harness.version,
      pluginVersion: hello.pluginVersion,
    });
    this.#logger?.info("local.target.online", {
      targetId,
      machine,
      label,
      harness: hello.harness.id,
      harnessVersion: hello.harness.version,
    });
  }

  #upsertTarget(input: {
    tokenId: string;
    instanceKey: string;
    hello: HelloFrame;
    label: string;
    capabilitiesJson: string;
    now: string;
  }): string {
    const project: LocalProjectInfo = input.hello.project;
    return this.#db.transaction((): string => {
      const existing = this.#db
        .prepare("SELECT id FROM local_targets WHERE token_id = ? AND instance_key = ?")
        .get(input.tokenId, input.instanceKey) as { id: string } | undefined;
      if (existing !== undefined) {
        this.#db
          .prepare(
            `UPDATE local_targets
                SET harness = ?, harness_version = ?, plugin_version = ?, label = ?,
                    project_id = ?, project_name = ?, directory = ?, worktree = ?,
                    capabilities_json = ?, online = 1, connected_at = ?, last_seen_at = ?,
                    disconnected_at = NULL, updated_at = ?
              WHERE id = ?`,
          )
          .run(
            input.hello.harness.id,
            input.hello.harness.version,
            input.hello.pluginVersion,
            input.label,
            project.id,
            project.name ?? null,
            project.directory,
            project.worktree ?? null,
            input.capabilitiesJson,
            input.now,
            input.now,
            input.now,
            existing.id,
          );
        return existing.id;
      }
      const id = `lt_${randomUUID()}`;
      this.#db
        .prepare(
          `INSERT INTO local_targets (
             id, token_id, instance_key, harness, harness_version, plugin_version, label,
             project_id, project_name, directory, worktree, capabilities_json, online,
             connected_at, last_seen_at, disconnected_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?)`,
        )
        .run(
          id,
          input.tokenId,
          input.instanceKey,
          input.hello.harness.id,
          input.hello.harness.version,
          input.hello.pluginVersion,
          input.label,
          project.id,
          project.name ?? null,
          project.directory,
          project.worktree ?? null,
          input.capabilitiesJson,
          input.now,
          input.now,
          input.now,
          input.now,
        );
      return id;
    })();
  }

  #updateTokenLastUsed(tokenId: string, nowMs: number, now: string): void {
    const row = this.#db
      .prepare("SELECT last_used_at AS lastUsedAt FROM local_plugin_tokens WHERE id = ?")
      .get(tokenId) as { lastUsedAt: string | null } | undefined;
    if (row === undefined) return;
    const previous = row.lastUsedAt === null ? Number.NaN : Date.parse(row.lastUsedAt);
    if (
      row.lastUsedAt === null ||
      !Number.isFinite(previous) ||
      nowMs - previous >= TOKEN_LAST_USED_THROTTLE_MS
    ) {
      this.#db
        .prepare(
          "UPDATE local_plugin_tokens SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL",
        )
        .run(now, tokenId);
    }
  }

  #startPeerTimers(live: LivePeer): void {
    if (live.heartbeatTimer !== undefined) clearInterval(live.heartbeatTimer);
    live.heartbeatTimer = setInterval(() => {
      if (live.cleaned || this.#live.get(live.targetId) !== live) return;
      this.#sendFrame(live.peer, { type: "ping" });
    }, this.#heartbeatMs);
    live.heartbeatTimer.unref?.();
    this.#resetPeerTimeout(live);
  }

  #resetPeerTimeout(live: LivePeer): void {
    if (live.timeoutTimer !== undefined) clearTimeout(live.timeoutTimer);
    live.timeoutTimer = setTimeout(() => {
      if (live.cleaned || this.#live.get(live.targetId) !== live) return;
      this.#closeLivePeer(live, "heartbeat_timeout", "heartbeat_timeout");
    }, this.#offlineTimeoutMs);
    live.timeoutTimer.unref?.();
  }

  #sendFrame(peer: WebSocketPeer, frame: object): void {
    peer.send(Buffer.from(JSON.stringify(frame), "utf8"), "text");
  }

  #handleLiveFrame(live: LivePeer, data: Buffer): void {
    if (live.cleaned || this.#live.get(live.targetId) !== live) return;
    if (!this.#peerValidInDb(live)) {
      this.#closeLivePeer(live, "invalid_plugin_token", "token_revoked");
      return;
    }
    const parsed = parseClientFrame(data);
    if (!parsed.ok) {
      this.#closeLivePeer(live, closeReasonForProtocolCode(parsed.error.code), parsed.error.code);
      return;
    }
    const frame = parsed.value;
    if (frame.type === "hello") {
      this.#closeLivePeer(live, "protocol_error", "duplicate_hello");
      return;
    }
    const nowMs = this.#nowMs();
    live.lastSeenAt = nowMs;
    if (nowMs - live.lastDbSeenAt >= 1_000) {
      live.lastDbSeenAt = nowMs;
      try {
        this.#db
          .prepare("UPDATE local_targets SET last_seen_at = ? WHERE id = ?")
          .run(new Date(nowMs).toISOString(), live.targetId);
      } catch (error) {
        this.#logger?.warn("local.target.touch_failed", {
          targetId: live.targetId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.#resetPeerTimeout(live);
    switch (frame.type) {
      case "response":
        this.#handleResponse(live, frame);
        break;
      case "event": {
        let events: ChatEvent[];
        try {
          events = live.adapter.projectEvent(frame.event);
        } catch (error) {
          this.#logger?.warn("local.event.error", {
            targetId: live.targetId,
            detail: error instanceof Error ? error.message : String(error),
          });
          this.#closeLivePeer(live, "protocol_error", "event_projection_error");
          return;
        }
        for (const event of events) this.#publish(live.targetId, event);
        break;
      }
      case "events.dropped": {
        const reason =
          frame.reason === undefined || frame.reason.length === 0 ? "" : `: ${frame.reason}`;
        this.#publish(live.targetId, {
          type: "stream.warning",
          code: "stream_budget",
          message: `plugin dropped ${frame.count} event(s)${reason}`,
        });
        break;
      }
      case "ping":
        this.#sendFrame(live.peer, { type: "pong" });
        break;
      case "pong":
        break;
      default:
        break;
    }
  }

  #handleResponse(live: LivePeer, frame: ResponseFrame): void {
    const pending = live.rpc.get(frame.id);
    if (pending === undefined) return;
    live.rpc.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.ok) {
      pending.resolve(frame.result);
    } else {
      pending.reject(new LocalProtocolError(frame.error.code, frame.error.message, "response"));
    }
  }

  #peerValidInDb(live: LivePeer): boolean {
    const row = this.#db
      .prepare(
        `SELECT p.revoked_at AS revokedAt, t.token_id AS tokenId
           FROM local_targets t
           JOIN local_plugin_tokens p ON p.id = t.token_id
          WHERE t.id = ?`,
      )
      .get(live.targetId) as { revokedAt: string | null; tokenId: string } | undefined;
    if (row === undefined) return false;
    if (row.revokedAt !== null) return false;
    return row.tokenId === live.tokenId;
  }

  async #requestRpc<R>(
    live: LivePeer,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<R> {
    if (live.cleaned || this.#live.get(live.targetId) !== live) {
      throw new LocalProtocolError("target_offline", "local target is offline", "transport");
    }
    if (live.rpc.size >= this.#maxInflightRpc) {
      throw new LocalProtocolError(
        "rpc_limit_exceeded",
        `more than ${this.#maxInflightRpc} local RPC requests are in flight`,
        "protocol",
      );
    }
    let id = `rpc_${randomUUID()}`;
    for (let attempt = 0; attempt < 4 && live.rpc.has(id); attempt += 1) {
      id = `rpc_${randomUUID()}`;
    }
    if (live.rpc.has(id)) {
      throw new LocalProtocolError(
        "duplicate_request",
        "duplicate local RPC request id",
        "protocol",
      );
    }
    const timeoutMs = isReadRpcMethod(method) ? this.#rpcReadTimeoutMs : this.#rpcMutationTimeoutMs;
    return await new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!live.rpc.has(id)) return;
        live.rpc.delete(id);
        this.#logger?.warn("local.rpc.timeout", { targetId: live.targetId, method });
        reject(
          new LocalProtocolError(
            "plugin_timeout",
            `local RPC ${method} timed out after ${timeoutMs}ms`,
            "timeout",
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      live.rpc.set(id, {
        method,
        resolve: (value) => resolve(value as R),
        reject,
        timer,
      });
      const frame: RequestFrame = { type: "request", id, method, params };
      this.#sendFrame(live.peer, frame);
    });
  }

  #failRpcs(live: LivePeer, reason: string): void {
    for (const [id, pending] of live.rpc) {
      clearTimeout(pending.timer);
      live.rpc.delete(id);
      pending.reject(new LocalProtocolError("target_offline", reason, "transport"));
    }
  }

  #closeLivePeer(live: LivePeer, closeReason: LocalCloseReason, logReason: string): void {
    if (live.cleaned) return;
    const close = closeForReason(closeReason);
    live.peer.close(close.code, close.reason);
    this.#handlePeerClosed(live, logReason);
  }

  #handlePeerClosed(live: LivePeer, logReason: string): void {
    if (live.cleaned) return;
    live.cleaned = true;
    if (live.heartbeatTimer !== undefined) {
      clearInterval(live.heartbeatTimer);
      live.heartbeatTimer = undefined;
    }
    if (live.timeoutTimer !== undefined) {
      clearTimeout(live.timeoutTimer);
      live.timeoutTimer = undefined;
    }
    this.#failRpcs(live, "local target link closed");
    const current = this.#live.get(live.targetId) === live;
    if (current) {
      this.#live.delete(live.targetId);
      const now = this.#nowIso();
      this.#db
        .prepare(
          `UPDATE local_targets
              SET online = 0, disconnected_at = ?, updated_at = ?
            WHERE id = ? AND online = 1`,
        )
        .run(now, now, live.targetId);
      this.#endSubscribers(live.targetId);
      this.#logger?.info("local.target.offline", {
        targetId: live.targetId,
        reason: logReason,
      });
    }
    this.#logger?.info("local.link.close", {
      targetId: live.targetId,
      tokenId: live.tokenId,
      reason: logReason,
    });
  }

  #publish(targetId: string, event: ChatEvent): void {
    const subscribers = this.#subscribers.get(targetId);
    if (subscribers === undefined) return;
    for (const subscriber of [...subscribers]) {
      try {
        subscriber.onEvent(event);
      } catch (error) {
        this.#logger?.warn("local.stream.error", {
          targetId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  #endSubscribers(targetId: string): void {
    const subscribers = this.#subscribers.get(targetId);
    if (subscribers === undefined) return;
    this.#subscribers.delete(targetId);
    for (const subscriber of [...subscribers]) {
      try {
        subscriber.onEnd();
      } catch (error) {
        this.#logger?.warn("local.stream.error", {
          targetId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Test-only visibility into live connection counts. */
  pendingUnauthenticatedCount(): number {
    return this.#pendingCount();
  }
}
