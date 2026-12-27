/**
 * OpenCode 1.18.x-1.19.x local harness adapter.
 *
 * This is the only local module that imports OpenCode raw event/prompt projection. It maps the
 * plugin RPC methods to canonical `src/shared/chat-contract.ts` DTOs and events.
 */

import { PROJECTED_RESPONSE_MAX_BYTES, projectedResponseBytes } from "../attachments/history.js";
import { stripDataUrlParts } from "../attachments/projection.js";
import { boundPart, EventProjector, truncationFor } from "../opencode/events.js";
import { normalizePermissionList, normalizeQuestionList } from "../opencode/prompts.js";
import type {
  ChatCapabilities,
  ChatEvent,
  ChatMessageInfo,
  ChatMessagePage,
  ChatMessagePart,
  ChatMessageRecord,
  ChatPartType,
  ChatPromptsResult,
  ChatSessionStatus,
  ChatSessionSummary,
} from "../shared/chat-contract.js";
import {
  type CanonicalSessions,
  type CreateSessionInput,
  type ListMessagesOptions,
  LocalAdapterError,
  type LocalHarnessAdapter,
  type LocalRpcTransport,
  type SendPromptInput,
} from "./adapter.js";
import { OPENCODE_HARNESS_ID, opencodeCapabilities } from "./capabilities.js";
import { type HelloFrame, validateHarnessSupport } from "./protocol.js";

const MAX_STATUS_ENTRIES = 2_000;

const CHAT_PART_TYPES: ReadonlySet<string> = new Set<ChatPartType>([
  "text",
  "reasoning",
  "tool",
  "step-start",
  "step-finish",
  "patch",
  "file",
  "subtask",
  "retry",
  "compaction",
  "snapshot",
  "agent",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function protocolError(message: string): LocalAdapterError {
  return new LocalAdapterError("plugin_protocol_error", message, 502);
}

function canonicalTime(value: unknown): { created?: number; updated?: number } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const created = asFiniteNumber(record.created);
  const updated = asFiniteNumber(record.updated);
  if (created === undefined && updated === undefined) return undefined;
  return {
    ...(created === undefined ? {} : { created }),
    ...(updated === undefined ? {} : { updated }),
  };
}

function canonicalModel(value: unknown): { providerID: string; modelID: string } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const providerID = asString(record.providerID);
  const modelID = asString(record.modelID);
  if (providerID === undefined || modelID === undefined) return undefined;
  return { providerID, modelID };
}

function canonicalSessionSummary(raw: unknown): ChatSessionSummary | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const id = asString(record.id);
  if (id === undefined || id.length === 0) return undefined;
  const title = asString(record.title);
  const parentID = asString(record.parentID);
  const time = canonicalTime(record.time);
  return {
    id,
    ...(title === undefined ? {} : { title }),
    ...(parentID === undefined ? {} : { parentID }),
    ...(time === undefined ? {} : { time }),
  };
}

function canonicalStatus(raw: unknown): ChatSessionStatus | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const type = record.type;
  if (type !== "idle" && type !== "busy" && type !== "retry") return undefined;
  const attempt = asFiniteNumber(record.attempt);
  const message = asString(record.message);
  const next = asFiniteNumber(record.next);
  return {
    type,
    ...(attempt === undefined ? {} : { attempt }),
    ...(message === undefined ? {} : { message }),
    ...(next === undefined ? {} : { next }),
    ...(record.action === undefined ? {} : { action: record.action }),
  };
}

function canonicalMessageInfo(raw: unknown): ChatMessageInfo | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const id = asString(record.id);
  if (id === undefined || id.length === 0) return undefined;
  const role = record.role;
  if (role !== "user" && role !== "assistant") return undefined;
  const parentID = asString(record.parentID);
  const sessionID = asString(record.sessionID);
  const finish = asString(record.finish);
  const time = canonicalTime(record.time);
  const model = canonicalModel(record.model);
  const info: ChatMessageInfo & Record<string, unknown> = {
    id,
    role,
    ...(parentID === undefined ? {} : { parentID }),
    ...(sessionID === undefined ? {} : { sessionID }),
    ...(finish === undefined ? {} : { finish }),
    ...(time === undefined ? {} : { time }),
    ...(model === undefined ? {} : { model }),
    ...(typeof record.summary === "boolean" ? { summary: record.summary } : {}),
    ...(record.error === undefined ? {} : { error: record.error }),
  };
  return info;
}

function canonicalPart(raw: unknown): ChatMessagePart | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const type = asString(record.type);
  if (type === undefined || type.length === 0) return undefined;
  return { ...record, type };
}

function boundCanonicalPart(part: ChatMessagePart): ChatMessagePart {
  const partType: ChatPartType = CHAT_PART_TYPES.has(part.type)
    ? (part.type as ChatPartType)
    : "text";
  const bounded = boundPart(part, partType);
  const truncation = truncationFor(bounded.bounds);
  return {
    ...bounded.part,
    type: part.type,
    ...(truncation === undefined ? {} : { truncation }),
  };
}

interface CanonicalPage {
  readonly messages: ChatMessageRecord[];
  readonly nextCursor?: string;
}

function projectRawMessages(rawMessages: unknown): ChatMessageRecord[] {
  if (!Array.isArray(rawMessages)) {
    throw protocolError("messages.list result is missing messages array");
  }
  const projected: ChatMessageRecord[] = [];
  for (const raw of rawMessages) {
    const record = asRecord(raw);
    if (record === undefined) continue;
    const info = canonicalMessageInfo(record.info);
    if (info === undefined) continue;
    const rawParts = Array.isArray(record.parts) ? record.parts : [];
    const parts: ChatMessagePart[] = [];
    for (const rawPart of rawParts) {
      const part = canonicalPart(rawPart);
      if (part !== undefined) parts.push(part);
    }
    projected.push({ info, parts });
  }
  stripDataUrlParts(projected);
  for (const message of projected) {
    message.parts = message.parts.map((part) => boundCanonicalPart(part));
  }
  return projected;
}

export class OpenCodeLocalAdapter implements LocalHarnessAdapter {
  readonly harnessId = OPENCODE_HARNESS_ID;
  readonly capabilities: ChatCapabilities;
  readonly #transport: LocalRpcTransport;
  readonly #projector: EventProjector;

  constructor(transport: LocalRpcTransport, hello: HelloFrame) {
    this.#transport = transport;
    this.capabilities = opencodeCapabilities(hello.harness.version);
    this.#projector = new EventProjector({});
  }

  async listSessions(): Promise<CanonicalSessions> {
    const result = await this.#transport.request<unknown>("sessions.list", {});
    const record = asRecord(result);
    if (record === undefined || !Array.isArray(record.sessions)) {
      throw protocolError("sessions.list result is missing sessions array");
    }
    let statuses: Record<string, ChatSessionStatus> | undefined;
    try {
      statuses = await this.listStatuses();
    } catch {
      statuses = undefined;
    }
    const sessions: ChatSessionSummary[] = [];
    for (const raw of record.sessions) {
      const summary = canonicalSessionSummary(raw);
      if (summary === undefined) continue;
      const upstream = statuses?.[summary.id];
      const status: ChatSessionStatus | undefined =
        statuses === undefined ? undefined : (upstream ?? { type: "idle" });
      sessions.push({
        ...summary,
        ...(status === undefined ? {} : { status }),
      });
    }
    return { sessions };
  }

  async listStatuses(): Promise<Record<string, ChatSessionStatus>> {
    const result = await this.#transport.request<unknown>("sessions.status", {});
    const record = asRecord(result);
    if (record === undefined) {
      throw protocolError("sessions.status result must be an object");
    }
    const rawStatuses = record.statuses;
    if (asRecord(rawStatuses) === undefined) {
      throw protocolError("sessions.status result is missing statuses map");
    }
    const statuses: Record<string, ChatSessionStatus> = {};
    let count = 0;
    for (const [sessionId, raw] of Object.entries(rawStatuses as Record<string, unknown>)) {
      if (count >= MAX_STATUS_ENTRIES) break;
      if (sessionId.length === 0) continue;
      const status = canonicalStatus(raw);
      if (status === undefined) continue;
      statuses[sessionId] = status;
      count += 1;
    }
    return statuses;
  }

  async createSession(input: CreateSessionInput): Promise<ChatSessionSummary> {
    const params: Record<string, unknown> = input.title === undefined ? {} : { title: input.title };
    const result = await this.#transport.request<unknown>("sessions.create", params);
    const summary = canonicalSessionSummary(result);
    if (summary === undefined) {
      throw protocolError("sessions.create result is not a session");
    }
    return summary;
  }

  async #fetchPage(
    sessionId: string,
    opts: { limit?: number; before?: string },
  ): Promise<CanonicalPage> {
    const params: Record<string, unknown> = { sessionID: sessionId };
    if (opts.limit !== undefined) params.limit = opts.limit;
    if (opts.before !== undefined) params.before = opts.before;
    const result = await this.#transport.request<unknown>("messages.list", params);
    const record = asRecord(result);
    if (record === undefined) {
      throw protocolError("messages.list result must be an object");
    }
    const messages = projectRawMessages(record.messages);
    const cursor = asString(record.nextCursor);
    return {
      messages,
      ...(cursor === undefined || cursor.length === 0 ? {} : { nextCursor: cursor }),
    };
  }

  async listMessages(sessionId: string, opts: ListMessagesOptions): Promise<ChatMessagePage> {
    const exceeds = (page: CanonicalPage): boolean =>
      projectedResponseBytes({
        messages: page.messages,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
      }) > PROJECTED_RESPONSE_MAX_BYTES;
    if (opts.limit === undefined) {
      const page = await this.#fetchPage(sessionId, {
        ...(opts.before === undefined ? {} : { before: opts.before }),
      });
      if (exceeds(page)) {
        throw new LocalAdapterError(
          "messages_too_large",
          `projected messages exceed ${PROJECTED_RESPONSE_MAX_BYTES} bytes`,
          502,
        );
      }
      return page;
    }
    let limit = opts.limit;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const page = await this.#fetchPage(sessionId, {
        limit,
        ...(opts.before === undefined ? {} : { before: opts.before }),
      });
      if (!exceeds(page)) return page;
      if (limit <= 1) break;
      limit = Math.max(1, Math.floor(limit / 2));
    }
    throw new LocalAdapterError(
      "messages_too_large",
      `projected messages exceed ${PROJECTED_RESPONSE_MAX_BYTES} bytes`,
      502,
    );
  }

  async sendPrompt(input: SendPromptInput): Promise<void> {
    await this.#transport.request("messages.send", {
      sessionID: input.sessionId,
      text: input.text,
      messageID: input.messageID,
    });
  }

  async abortSession(sessionId: string): Promise<void> {
    await this.#transport.request("session.abort", { sessionID: sessionId });
  }

  async listPrompts(): Promise<ChatPromptsResult> {
    const result = await this.#transport.request<unknown>("prompts.list", {});
    const record = asRecord(result);
    if (record === undefined) {
      throw protocolError("prompts.list result must be an object");
    }
    if (record.questions !== undefined && !Array.isArray(record.questions)) {
      throw protocolError("prompts.list questions must be an array");
    }
    if (record.permissions !== undefined && !Array.isArray(record.permissions)) {
      throw protocolError("prompts.list permissions must be an array");
    }
    const questions = normalizeQuestionList(record.questions ?? [], "v1");
    const permissions = normalizePermissionList(record.permissions ?? [], "v1");
    const warnings = Array.isArray(record.warnings)
      ? record.warnings.filter((entry): entry is string => typeof entry === "string")
      : undefined;
    const failed =
      typeof record.failed === "number" && Number.isFinite(record.failed)
        ? record.failed
        : undefined;
    return {
      questions: questions.items,
      permissions: permissions.items,
      truncated: questions.truncated || permissions.truncated,
      ...(warnings === undefined || warnings.length === 0 ? {} : { warnings }),
      ...(failed === undefined ? {} : { failed }),
    };
  }

  async replyQuestion(requestId: string, answers: string[][]): Promise<void> {
    await this.#transport.request("question.reply", { requestID: requestId, answers });
  }

  async rejectQuestion(requestId: string): Promise<void> {
    await this.#transport.request("question.reject", { requestID: requestId });
  }

  async replyPermission(requestId: string, reply: string, message?: string): Promise<void> {
    await this.#transport.request("permission.reply", {
      requestID: requestId,
      reply,
      ...(message === undefined ? {} : { message }),
    });
  }

  projectEvent(raw: unknown): ChatEvent[] {
    return this.#projector.project(raw);
  }
}

export function openCodeLocalAdapter(
  transport: LocalRpcTransport,
  hello: HelloFrame,
): OpenCodeLocalAdapter {
  return new OpenCodeLocalAdapter(transport, hello);
}

/** Registered adapter factory for this stage: OpenCode 1.18.x-1.19.x only. */
export function createLocalAdapter(
  transport: LocalRpcTransport,
  hello: HelloFrame,
): LocalHarnessAdapter {
  const unsupported = validateHarnessSupport(hello);
  if (unsupported !== undefined) throw unsupported;
  return openCodeLocalAdapter(transport, hello);
}
