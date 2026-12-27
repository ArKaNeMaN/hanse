/**
 * Local target HTTP API (`/api/local/*`).
 *
 * Human-only target endpoints accept the operator cookie or bearer (never plugin/agent tokens),
 * reuse the existing chat validation helpers/caps, and expose only the local target surface.
 * Plugin tokens are accepted only by `GET /api/local/plugin.js`; `/api/local/link` is the
 * WebSocket link handled by `LocalInstanceService`.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { isSessionId, MAX_DRAFT_BYTES } from "../chat/state.js";
import { isHumanCookie, principalFrom } from "../http/auth.js";
import { crossSiteMutation, pageLimit, parseSessionTitle } from "../http/chat.js";
import { registerSseDrain } from "../http/deploy.js";
import { httpLocale, type ServerTranslator } from "../http/errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "../http/handler.js";
import { MAX_FEEDBACK_LENGTH, parseAnswers, validateAnswers } from "../http/prompts.js";
import { requireUiVersion } from "../http/ui-version.js";
import { verifyAgentToken } from "../mcp/agent-tokens.js";
import type { ChatEvent, ChatPromptsResult } from "../shared/chat-contract.js";
import { LocalAdapterError } from "./adapter.js";
import { LocalProtocolError } from "./protocol.js";
import { type LocalInstanceService, LocalServiceError } from "./service.js";
import { verifyPluginToken } from "./tokens.js";

const NO_STORE = { "cache-control": "no-store" } as const;
const DEFAULT_HEARTBEAT_MS = 15_000;

const LOCAL_TARGET = "[^/]+";

interface LocalRouteMatch {
  readonly kind:
    | "targets"
    | "sessions"
    | "messages"
    | "turn"
    | "abort"
    | "draft"
    | "touch"
    | "delete-if-empty"
    | "prompts"
    | "question-reply"
    | "question-reject"
    | "permission-reply"
    | "events"
    | "link";
  readonly targetId?: string;
  readonly sessionId?: string;
  readonly requestId?: string;
}

const ROUTE_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly kind: LocalRouteMatch["kind"];
  readonly groups: readonly ("targetId" | "sessionId" | "requestId")[];
}> = [
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions$`),
    kind: "sessions",
    groups: ["targetId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/messages$`),
    kind: "messages",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/turn$`),
    kind: "turn",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/abort$`),
    kind: "abort",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/draft$`),
    kind: "draft",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/touch$`),
    kind: "touch",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/sessions/([^/]+)/delete-if-empty$`),
    kind: "delete-if-empty",
    groups: ["targetId", "sessionId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/prompts$`),
    kind: "prompts",
    groups: ["targetId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/questions/([^/]+)/reply$`),
    kind: "question-reply",
    groups: ["targetId", "requestId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/questions/([^/]+)/reject$`),
    kind: "question-reject",
    groups: ["targetId", "requestId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/permissions/([^/]+)/reply$`),
    kind: "permission-reply",
    groups: ["targetId", "requestId"],
  },
  {
    pattern: new RegExp(`^/api/local/targets/(${LOCAL_TARGET})/events$`),
    kind: "events",
    groups: ["targetId"],
  },
];

const ALLOWED_METHODS: Readonly<Record<LocalRouteMatch["kind"], readonly string[]>> = {
  targets: ["GET"],
  sessions: ["GET", "POST"],
  messages: ["GET", "POST"],
  turn: ["GET"],
  abort: ["POST"],
  draft: ["GET", "PUT"],
  touch: ["POST"],
  "delete-if-empty": ["POST"],
  prompts: ["GET"],
  "question-reply": ["POST"],
  "question-reject": ["POST"],
  "permission-reply": ["POST"],
  events: ["GET"],
  link: ["GET"],
};

const ERROR_KEYS: Readonly<Record<string, string>> = {
  target_not_found: "errors.local.targetNotFound",
  target_offline: "errors.local.targetOffline",
  target_not_connected: "errors.local.targetNotConnected",
  unsupported_capability: "errors.local.unsupportedCapability",
  local_unavailable: "errors.local.localUnavailable",
  plugin_timeout: "errors.local.pluginTimeout",
  local_request_failed: "errors.local.localRequestFailed",
  plugin_protocol_error: "errors.local.pluginProtocolError",
  invalid_local_session: "errors.local.invalidLocalSession",
  session_not_found: "errors.local.sessionNotFound",
  invalid_limit: "errors.chat.invalidLimit",
  cursor_requires_limit: "errors.chat.cursorRequiresLimit",
  invalid_cursor: "errors.chat.invalidCursor",
  messages_too_large: "errors.chat.messagesTooLarge",
  draft_too_large: "errors.chat.draftTooLarge",
  plugin_artifact_unavailable: "errors.local.pluginArtifactUnavailable",
  stream_limit: "errors.local.streamLimit",
  invalid_title: "errors.chat.invalidTitle",
  empty_message: "errors.chat.emptyMessage",
  message_too_large: "errors.chat.messageTooLarge",
  invalid_json: "errors.api.invalidJsonBody",
  invalid_source: "errors.prompts.invalidSource",
  invalid_reply: "errors.prompts.invalidReply",
  invalid_permission_reply: "errors.prompts.invalidReply",
  prompt_expired: "errors.prompts.expired",
  invalid_answers: "errors.local.invalidAnswers",
  invalid_plugin_token: "errors.local.invalidPluginToken",
};

function json(status: number, value: unknown, headers?: Record<string, string>): HttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(value),
    headers: { ...NO_STORE, ...(headers ?? {}) },
  };
}

function errorJson(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): HttpResponse {
  return json(status, { error: message, code, ...extra });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function matchRoute(pathname: string): LocalRouteMatch | undefined {
  if (pathname === "/api/local/targets") {
    return { kind: "targets" };
  }
  if (pathname === "/api/local/link") {
    return { kind: "link" };
  }
  for (const entry of ROUTE_PATTERNS) {
    const match = entry.pattern.exec(pathname);
    if (match === null) continue;
    const result: {
      kind: LocalRouteMatch["kind"];
      targetId?: string;
      sessionId?: string;
      requestId?: string;
    } = { kind: entry.kind };
    entry.groups.forEach((group, index) => {
      const raw = match[index + 1];
      if (raw !== undefined) result[group] = safeDecode(raw);
    });
    return result;
  }
  return undefined;
}

function isLocalPath(pathname: string): boolean {
  return pathname === "/api/local" || pathname.startsWith("/api/local/");
}

function localizedMessage(tr: ServerTranslator, code: string, capability?: string): string {
  const key = ERROR_KEYS[code];
  if (key === undefined) {
    return tr("errors.local.localRequestFailed");
  }
  if (code === "unsupported_capability" && capability !== undefined) {
    return tr(key, { capability });
  }
  return tr(key);
}

interface MappedFailure {
  readonly status: number;
  readonly code: string;
  readonly capability?: string;
  readonly outcome?: string;
  readonly messageID?: string;
  readonly sessionID?: string;
}

function protocolFailure(error: LocalProtocolError): MappedFailure {
  switch (error.code) {
    case "session_not_found":
      return { status: 404, code: "session_not_found" };
    case "prompt_expired":
      return { status: 404, code: "prompt_expired" };
    case "invalid_session":
    case "invalid_local_session":
      return { status: 400, code: "invalid_local_session" };
    case "invalid_answers":
      return { status: 400, code: "invalid_answers" };
    case "invalid_reply":
    case "invalid_permission_reply":
      return { status: 400, code: "invalid_permission_reply" };
    case "invalid_source":
      return { status: 400, code: "invalid_source" };
    case "invalid_cursor":
      return { status: 400, code: "invalid_cursor" };
    case "messages_too_large":
      return { status: 502, code: "messages_too_large" };
    case "plugin_timeout":
      return { status: 502, code: "plugin_timeout" };
    case "target_offline":
    case "target_not_connected":
    case "not_connected":
      return { status: 503, code: "target_offline" };
    case "unsupported_capability":
      return { status: 409, code: "unsupported_capability" };
    case "plugin_protocol_error":
      return { status: 502, code: "plugin_protocol_error" };
    default:
      return { status: 502, code: "local_request_failed" };
  }
}

function mappedFailure(error: unknown): MappedFailure | undefined {
  if (error instanceof LocalServiceError) {
    return {
      status: error.status,
      code: error.code,
      ...(error.capability === undefined ? {} : { capability: error.capability }),
      ...(error.outcome === undefined ? {} : { outcome: error.outcome }),
      ...(error.messageID === undefined ? {} : { messageID: error.messageID }),
      ...(error.sessionID === undefined ? {} : { sessionID: error.sessionID }),
    };
  }
  if (error instanceof LocalProtocolError) {
    const mapped = protocolFailure(error);
    return { ...mapped };
  }
  if (error instanceof LocalAdapterError) {
    if (error.code === "messages_too_large") {
      return { status: 502, code: "messages_too_large" };
    }
    if (error.code === "plugin_protocol_error") {
      return { status: 502, code: "plugin_protocol_error" };
    }
    return { status: error.status, code: error.code };
  }
  return undefined;
}

function failureResponse(
  error: unknown,
  tr: ServerTranslator,
  defaultOutcome?: string,
): HttpResponse | undefined {
  const mapped = mappedFailure(error);
  if (mapped === undefined) return undefined;
  const outcome = mapped.outcome ?? defaultOutcome;
  return errorJson(
    mapped.status,
    mapped.code,
    localizedMessage(tr, mapped.code, mapped.capability),
    {
      ...(mapped.capability === undefined ? {} : { capability: mapped.capability }),
      ...(outcome === undefined ? {} : { outcome }),
      ...(mapped.messageID === undefined ? {} : { messageID: mapped.messageID }),
      ...(mapped.sessionID === undefined ? {} : { sessionID: mapped.sessionID }),
    },
  );
}

function bearerToken(request: HttpRequest): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization?.trim() ?? "");
  const token = match?.[1]?.trim();
  return token === undefined || token.length === 0 ? undefined : token;
}

function authorizeHuman(
  deps: HttpDeps,
  request: HttpRequest,
  tr: ServerTranslator,
): HttpResponse | undefined {
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    const bearer = bearerToken(request);
    if (bearer !== undefined && verifyPluginToken(deps.db, bearer) !== undefined) {
      return errorJson(403, "human_only", tr("errors.local.humanOnly"));
    }
    if (bearer !== undefined && verifyAgentToken(deps.db, bearer) !== undefined) {
      return errorJson(403, "agent_token_forbidden", tr("errors.api.agentTokenForbidden"));
    }
    return errorJson(401, "unauthenticated", tr("errors.api.signInRequired"));
  }
  if (principal.kind !== "human") {
    return errorJson(403, "human_only", tr("errors.local.humanOnly"));
  }
  return undefined;
}

function parseJsonObject(
  body: string | undefined,
  tr: ServerTranslator,
): { ok: true; value: Record<string, unknown> } | { ok: false; response: HttpResponse } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? "");
  } catch {
    return {
      ok: false,
      response: errorJson(400, "invalid_json", tr("errors.api.invalidJsonBody")),
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      response: errorJson(400, "invalid_json", tr("errors.api.invalidJsonBody")),
    };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function pluginArtifactResponse(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const tr = httpLocale(deps.settings).tr;
  if (request.method !== "GET") {
    return errorJson(405, "method_not_allowed", tr("errors.api.methodNotAllowed"));
  }
  const bearer = bearerToken(request);
  if (bearer !== undefined) {
    if (verifyPluginToken(deps.db, bearer) === undefined) {
      if (verifyAgentToken(deps.db, bearer) !== undefined) {
        return errorJson(403, "agent_token_forbidden", tr("errors.api.agentTokenForbidden"));
      }
      return errorJson(401, "invalid_plugin_token", tr("errors.local.invalidPluginToken"));
    }
  } else if (!isHumanCookie(deps, request.headers.cookie)) {
    return errorJson(401, "unauthenticated", tr("errors.api.signInRequired"));
  }
  if (deps.local === undefined) {
    return errorJson(
      503,
      "plugin_artifact_unavailable",
      tr("errors.local.pluginArtifactUnavailable"),
    );
  }
  try {
    const body = readFileSync(deps.local.pluginArtifactPath(), "utf8");
    return {
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      body,
      headers: { ...NO_STORE },
    };
  } catch {
    return errorJson(
      503,
      "plugin_artifact_unavailable",
      tr("errors.local.pluginArtifactUnavailable"),
    );
  }
}

function routeSessionId(
  sessionId: string,
  tr: ServerTranslator,
): { ok: true } | { ok: false; response: HttpResponse } {
  if (!isSessionId(sessionId)) {
    return {
      ok: false,
      response: errorJson(400, "invalid_local_session", tr("errors.local.invalidLocalSession")),
    };
  }
  return { ok: true };
}

async function handleTargetRoute(
  service: LocalInstanceService,
  request: HttpRequest,
  route: LocalRouteMatch,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  if (route.targetId === undefined) {
    return errorJson(404, "not_found", tr("errors.api.notFound"));
  }
  const targetId = route.targetId;
  const sendPreDispatch = route.kind === "messages" && request.method === "POST";
  try {
    service.requireTarget(targetId);
  } catch (error) {
    const mapped = failureResponse(error, tr, sendPreDispatch ? "not_sent" : undefined);
    if (mapped !== undefined) return mapped;
    throw error;
  }
  const sessionId = route.sessionId;
  if (sessionId !== undefined) {
    const checked = routeSessionId(sessionId, tr);
    if (!checked.ok) {
      if (sendPreDispatch) {
        return errorJson(400, "invalid_local_session", tr("errors.local.invalidLocalSession"), {
          outcome: "not_sent",
        });
      }
      return checked.response;
    }
  }

  switch (route.kind) {
    case "sessions": {
      if (request.method === "GET") {
        const sessions = await service.listSessions(targetId);
        return json(200, { sessions });
      }
      const parsed = parseSessionTitle(request.body);
      if ("invalid" in parsed) {
        return errorJson(400, "invalid_title", tr("errors.chat.invalidTitle"));
      }
      const created = await service.createSession(
        targetId,
        parsed.title === undefined ? {} : { title: parsed.title },
      );
      return json(200, created);
    }
    case "messages": {
      if (request.method === "GET") {
        let limit: number | undefined;
        let before: string | undefined;
        const rawLimit = request.query?.limit;
        if (rawLimit !== undefined) {
          limit = pageLimit(rawLimit);
          if (limit === undefined) {
            return errorJson(400, "invalid_limit", tr("errors.chat.invalidLimit"));
          }
        }
        const rawBefore = request.query?.before;
        if (rawBefore !== undefined) {
          if (limit === undefined) {
            return errorJson(400, "cursor_requires_limit", tr("errors.chat.cursorRequiresLimit"));
          }
          before = rawBefore.trim();
          if (before.length === 0) {
            return errorJson(400, "invalid_cursor", tr("errors.chat.invalidCursor"));
          }
        }
        const page = await service.listMessages(targetId, sessionId ?? "", {
          ...(limit === undefined ? {} : { limit }),
          ...(before === undefined ? {} : { before }),
        });
        if (limit === undefined) {
          return json(200, { messages: page.messages });
        }
        return json(200, { messages: page.messages, nextCursor: page.nextCursor ?? null });
      }
      const parsed = parseJsonObject(request.body, tr);
      if (!parsed.ok) {
        return errorJson(400, "invalid_json", tr("errors.api.invalidJsonBody"), {
          outcome: "not_sent",
        });
      }
      const text = typeof parsed.value.text === "string" ? parsed.value.text : "";
      if (text.trim().length === 0) {
        return errorJson(400, "empty_message", tr("errors.chat.emptyMessage"), {
          outcome: "not_sent",
        });
      }
      if (Buffer.byteLength(text, "utf8") > MAX_DRAFT_BYTES) {
        return errorJson(400, "message_too_large", tr("errors.chat.messageTooLarge"), {
          outcome: "not_sent",
        });
      }
      const messageID = `msg_${randomUUID().replaceAll("-", "")}`;
      try {
        const result = await service.sendMessage(targetId, sessionId ?? "", text, messageID);
        return json(202, result);
      } catch (error) {
        const failure = failureResponse(error, tr, "not_sent");
        if (failure !== undefined) return failure;
        throw error;
      }
    }
    case "turn":
      return json(200, await service.getTurn(targetId, sessionId ?? ""));
    case "abort":
      return json(200, await service.abortSession(targetId, sessionId ?? ""));
    case "draft": {
      if (request.method === "GET") {
        return json(200, service.getDraft(targetId, sessionId ?? ""));
      }
      const parsed = parseJsonObject(request.body, tr);
      if (!parsed.ok) return parsed.response;
      const text = parsed.value.text;
      if (typeof text !== "string") {
        return errorJson(400, "invalid_json", tr("errors.api.invalidJsonBody"));
      }
      return json(200, service.putDraft(targetId, sessionId ?? "", text));
    }
    case "touch":
      return json(200, service.touch(targetId, sessionId ?? ""));
    case "delete-if-empty":
      return json(200, service.deleteIfEmpty(targetId, sessionId ?? ""));
    case "prompts":
      return json(200, await service.listPrompts(targetId));
    case "question-reply": {
      const requestId = route.requestId ?? "";
      const parsed = parseJsonObject(request.body, tr);
      if (!parsed.ok) return parsed.response;
      if (parsed.value.source !== undefined && parsed.value.source !== "v1") {
        return errorJson(400, "invalid_source", tr("errors.prompts.invalidSource"));
      }
      const answers = parseAnswers(parsed.value.answers, tr);
      if (!answers.ok) {
        return errorJson(400, "invalid_answers", answers.message);
      }
      service.assertCapability(targetId, "interactions.questions");
      const prompts = await service.listPrompts(targetId);
      const pending = prompts.questions.find((candidate) => candidate.id === requestId);
      if (pending === undefined) {
        return errorJson(404, "prompt_expired", tr("errors.prompts.expired"));
      }
      if (pending.tooLarge) {
        return errorJson(
          400,
          "invalid_answers",
          pending.tooLargeReason ?? tr("errors.prompts.tooLarge"),
        );
      }
      const validated = validateAnswers(answers.answers, pending.questions, tr);
      if (!validated.ok) {
        return errorJson(400, "invalid_answers", validated.message);
      }
      await service.replyQuestion(targetId, requestId, validated.answers);
      return json(200, { ok: true });
    }
    case "question-reject": {
      const requestId = route.requestId ?? "";
      const bodyText = request.body ?? "";
      let parsedBody: Record<string, unknown> = {};
      if (bodyText.trim().length > 0) {
        const parsed = parseJsonObject(bodyText, tr);
        if (!parsed.ok) return parsed.response;
        parsedBody = parsed.value;
      }
      if (parsedBody.source !== undefined && parsedBody.source !== "v1") {
        return errorJson(400, "invalid_source", tr("errors.prompts.invalidSource"));
      }
      service.assertCapability(targetId, "interactions.questions");
      const prompts = await service.listPrompts(targetId);
      const pending = prompts.questions.find((candidate) => candidate.id === requestId);
      if (pending === undefined) {
        return errorJson(404, "prompt_expired", tr("errors.prompts.expired"));
      }
      await service.rejectQuestion(targetId, requestId);
      return json(200, { ok: true });
    }
    case "permission-reply": {
      const requestId = route.requestId ?? "";
      const parsed = parseJsonObject(request.body, tr);
      if (!parsed.ok) return parsed.response;
      if (parsed.value.source !== undefined && parsed.value.source !== "v1") {
        return errorJson(400, "invalid_source", tr("errors.prompts.invalidSource"));
      }
      const reply = parsed.value.reply;
      if (reply !== "once" && reply !== "always" && reply !== "reject") {
        return errorJson(400, "invalid_permission_reply", tr("errors.prompts.invalidReply"));
      }
      const messageValue = parsed.value.message;
      let message: string | undefined;
      if (messageValue !== undefined) {
        if (typeof messageValue !== "string") {
          return errorJson(400, "invalid_permission_reply", tr("errors.prompts.messageString"));
        }
        if (messageValue.length > MAX_FEEDBACK_LENGTH) {
          return errorJson(
            400,
            "invalid_permission_reply",
            tr("errors.prompts.messageMaxLength", { max: MAX_FEEDBACK_LENGTH }),
          );
        }
        if (reply !== "reject") {
          return errorJson(400, "invalid_permission_reply", tr("errors.prompts.messageOnlyReject"));
        }
        message = messageValue;
      }
      service.assertCapability(targetId, "interactions.permissions");
      const prompts: ChatPromptsResult = await service.listPrompts(targetId);
      const pending = prompts.permissions.find((candidate) => candidate.id === requestId);
      if (pending === undefined) {
        return errorJson(404, "prompt_expired", tr("errors.prompts.expired"));
      }
      await service.replyPermission(targetId, requestId, reply, message);
      return json(200, { ok: true });
    }
    default:
      return errorJson(404, "not_found", tr("errors.api.notFound"));
  }
}

export async function handleLocalHttp(
  deps: HttpDeps,
  request: HttpRequest,
): Promise<HttpResponse | undefined> {
  if (!isLocalPath(request.path)) return undefined;
  if (request.path === "/api/local/plugin.js") {
    return pluginArtifactResponse(deps, request);
  }
  const tr = httpLocale(deps.settings).tr;
  const route = matchRoute(request.path);
  if (route === undefined) {
    return errorJson(404, "not_found", tr("errors.api.notFound"));
  }
  if (route.kind === "link") {
    return errorJson(426, "upgrade_required", tr("errors.local.upgradeRequired"), {
      Upgrade: "websocket",
    });
  }
  if (route.kind === "events") {
    return errorJson(405, "method_not_allowed", tr("errors.api.methodNotAllowed"));
  }
  const allowed = ALLOWED_METHODS[route.kind];
  if (!allowed.includes(request.method)) {
    return errorJson(405, "method_not_allowed", tr("errors.api.methodNotAllowed"));
  }
  if (deps.local === undefined) {
    return errorJson(503, "local_unavailable", tr("errors.local.localUnavailable"));
  }
  const authFailure = authorizeHuman(deps, request, tr);
  if (authFailure !== undefined) return authFailure;
  if (request.method !== "GET" && crossSiteMutation(request)) {
    return errorJson(403, "cross_site_request", tr("errors.api.crossSiteRejected"));
  }
  const mutatingVersionRequired =
    (route.kind === "draft" && request.method === "PUT") ||
    (route.kind === "delete-if-empty" && request.method === "POST");
  if (mutatingVersionRequired) {
    const versionFailure = requireUiVersion(request, tr);
    if (versionFailure !== undefined) return versionFailure;
  }
  if (route.kind === "targets") {
    return json(200, { targets: deps.local.listTargets() });
  }
  try {
    return await handleTargetRoute(deps.local, request, route, tr);
  } catch (error) {
    const failure = failureResponse(error, tr);
    if (failure !== undefined) return failure;
    throw error;
  }
}

function writeJsonResponse(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...NO_STORE,
  });
  response.end(JSON.stringify(value));
}

function writeChunk(response: ServerResponse, chunk: string): Promise<void> {
  if (response.destroyed || response.writableEnded) {
    return Promise.resolve();
  }
  if (response.write(chunk)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (): void => {
      response.off("drain", done);
      response.off("close", done);
      resolve();
    };
    response.once("drain", done);
    response.once("close", done);
  });
}

function heartbeatInterval(): number {
  const override = Number(process.env.HANSE_EVENT_HEARTBEAT_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_HEARTBEAT_MS;
}

export async function handleLocalEvents(
  deps: HttpDeps,
  request: HttpRequest,
  response: ServerResponse,
): Promise<void> {
  const tr = httpLocale(deps.settings).tr;
  const match = /^\/api\/local\/targets\/([^/]+)\/events$/.exec(request.path);
  if (match === null) {
    writeJsonResponse(response, 404, { error: tr("errors.api.notFound"), code: "not_found" });
    return;
  }
  if (request.method !== "GET") {
    writeJsonResponse(response, 405, {
      error: tr("errors.api.methodNotAllowed"),
      code: "method_not_allowed",
    });
    return;
  }
  if (deps.local === undefined) {
    writeJsonResponse(response, 503, {
      error: tr("errors.local.localUnavailable"),
      code: "local_unavailable",
    });
    return;
  }
  const authFailure = authorizeHuman(deps, request, tr);
  if (authFailure !== undefined) {
    writeJsonResponse(response, authFailure.status, JSON.parse(authFailure.body));
    return;
  }
  const targetId = safeDecode(match[1] ?? "");
  const streamID = randomUUID();
  let seq = 0;
  let cleaned = false;
  let unsubscribe: (() => void) | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let queue: Promise<void> = Promise.resolve();

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    unsubscribe?.();
    unsubscribe = undefined;
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  };
  const enqueue = (chunk: string): void => {
    queue = queue
      .then(() => writeChunk(response, chunk))
      .catch(() => {
        cleanup();
      });
  };
  const subscriber = {
    onEvent: (event: ChatEvent): void => {
      if (cleaned) return;
      seq += 1;
      enqueue(`data: ${JSON.stringify({ ...event, seq, streamID })}\n\n`);
    },
    onEnd: (): void => {
      if (cleaned) return;
      cleanup();
      if (!response.destroyed && !response.writableEnded) response.end();
    },
  };

  try {
    unsubscribe = deps.local.subscribeEvents(targetId, subscriber);
  } catch (error) {
    if (error instanceof LocalServiceError) {
      writeJsonResponse(response, error.status, {
        error: localizedMessage(tr, error.code, error.capability),
        code: error.code,
        ...(error.capability === undefined ? {} : { capability: error.capability }),
      });
      return;
    }
    throw error;
  }

  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  const unregisterDrain = registerSseDrain(deps, response);
  const onClose = (): void => {
    cleanup();
    unregisterDrain();
  };
  response.once("close", onClose);
  response.once("finish", onClose);
  enqueue(`data: ${JSON.stringify({ type: "stream.ready", seq: 0, streamID })}\n\n`);
  heartbeat = setInterval(() => {
    if (cleaned) return;
    enqueue(": ping\n\n");
  }, heartbeatInterval());
  heartbeat.unref?.();
  await queue;
}

export function isLocalEventsPath(pathname: string): boolean {
  return /^\/api\/local\/targets\/[^/]+\/events$/.test(pathname);
}

export async function pluginArtifact(
  deps: HttpDeps,
  request: HttpRequest,
): Promise<HttpResponse | undefined> {
  if (request.path !== "/api/local/plugin.js") return undefined;
  return pluginArtifactResponse(deps, request);
}

// Keep the imported type referenced in emitted declarations without runtime effects.
export type LocalHttpService = LocalInstanceService;
