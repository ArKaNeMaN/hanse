import type { IncomingMessage, ServerResponse } from "node:http";
import { historyReadBudget } from "../attachments/budget.js";
import { PROJECTED_RESPONSE_MAX_BYTES, projectedResponseBytes } from "../attachments/history.js";
import { INLINE_READ_BUDGET_WAIT_MS } from "../attachments/inline-media.js";
import { createMessageProjector, type ProjectableMessage } from "../attachments/projection.js";
import {
  getMessage,
  MESSAGES_HISTORY_MAX_BYTES,
  MESSAGES_RESPONSE_TIMEOUT_MS,
  OpencodeHttpError,
} from "../opencode/client.js";
import { boundPart, type PartType, truncationFor } from "../opencode/events.js";
import { findApp } from "./apps.js";
import { principalFrom } from "./auth.js";
import { httpTranslator, type ServerTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest } from "./handler.js";

const ROUTE = /^\/api\/apps\/([^/]+)\/sessions\/([^/]+)\/messages\/([^/]+)\/parts\/([^/]+)$/;

const ALLOWED_PART_TYPES: ReadonlySet<PartType> = new Set<PartType>([
  "text",
  "reasoning",
  "tool",
  "file",
  "subtask",
]);

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

function json(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(headers ?? {}),
  });
  response.end(JSON.stringify(body));
}

function notFound(response: ServerResponse, tr: ServerTranslator): void {
  json(response, 404, { error: tr("errors.media.partNotFound"), code: "part_not_found" });
}

function projectParam(request: HttpRequest): string | undefined {
  const value = request.query?.project;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function findPart(parts: unknown, partId: string): Record<string, unknown> | undefined {
  if (!Array.isArray(parts)) return undefined;
  for (const part of parts) {
    if (part !== null && typeof part === "object" && !Array.isArray(part)) {
      const record = part as Record<string, unknown>;
      if (record.id === partId) return record;
    }
  }
  return undefined;
}

interface Failure {
  status: number;
  code: string;
  message: string;
}

/** Map a message-read failure without ever exposing the upstream body. */
function messageReadFailure(error: unknown, tr: ServerTranslator): Failure {
  if (error instanceof OpencodeHttpError) {
    if (error.code === "messages_too_large") {
      return {
        status: 413,
        code: "message_too_large",
        message: tr("errors.media.partReadCap"),
      };
    }
    if (error.status === 404 || error.status === 410) {
      return {
        status: 404,
        code: "part_not_found",
        message: tr("errors.media.partNotFound"),
      };
    }
  }
  return { status: 502, code: "agent_unavailable", message: tr("errors.api.agentUnavailable") };
}

/**
 * Human-only, read-only delivery of one message part body. The default response is the same bounded
 * shape the live stream carries; `full=1` returns the raw projected part up to the response cap.
 */
export async function handlePartBody(
  deps: HttpDeps,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  const tr = httpTranslator(deps.settings);
  const match = ROUTE.exec(url.pathname);
  if (match === null) {
    json(response, 404, { error: tr("errors.api.notFound") });
    return;
  }
  const httpRequest: HttpRequest = {
    method: request.method ?? "GET",
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: {
      authorization: headerValue(request.headers.authorization),
      cookie: headerValue(request.headers.cookie),
    },
    host: headerValue(request.headers.host),
  };
  const project = projectParam(httpRequest);
  if (project === undefined) {
    json(response, 400, { error: tr("errors.api.projectRequired"), code: "project_required" });
    return;
  }
  const principal = principalFrom(deps, httpRequest);
  if (principal === undefined) {
    json(response, 401, {
      error: tr("errors.api.signInRequired"),
      code: "sign_in_required",
    });
    return;
  }
  if (principal.kind !== "human") {
    json(response, 403, {
      error: tr("errors.media.humanOnlyPart"),
      code: "human_only",
    });
    return;
  }
  const found = findApp(deps, project, decode(match[1] ?? ""));
  if (found === undefined) {
    notFound(response, tr);
    return;
  }
  if (found.app.deleting === true || found.project.deleting === true) {
    json(response, 409, {
      error: tr("errors.api.applicationDeletionPending"),
      code: "deletion_pending",
    });
    return;
  }
  const endpoint = deps.manager?.endpointFor?.(found.app.id);
  if (endpoint === undefined) {
    json(response, 503, { error: tr("errors.api.agentStopped"), code: "agent_stopped" });
    return;
  }
  const sessionID = decode(match[2] ?? "");
  const messageID = decode(match[3] ?? "");
  const partID = decode(match[4] ?? "");
  const release = await historyReadBudget.acquire(
    MESSAGES_HISTORY_MAX_BYTES * 4,
    INLINE_READ_BUDGET_WAIT_MS,
  );
  if (release === undefined) {
    json(
      response,
      503,
      { error: tr("errors.media.partBusy"), code: "part_body_busy" },
      { "retry-after": "1" },
    );
    return;
  }
  try {
    let message: Awaited<ReturnType<typeof getMessage>>;
    try {
      message = await getMessage(endpoint, sessionID, messageID, {
        maxBytes: MESSAGES_HISTORY_MAX_BYTES,
        timeoutMs: MESSAGES_RESPONSE_TIMEOUT_MS,
        overflowCode: "messages_too_large",
      });
    } catch (error) {
      const failure = messageReadFailure(error, tr);
      json(response, failure.status, { error: failure.message, code: failure.code });
      return;
    }
    const projected: ProjectableMessage[] = [message];
    createMessageProjector({
      db: deps.db,
      appId: found.app.id,
      appKey: found.app.appKey,
      projectId: found.project.id,
      sessionID,
    })(projected);
    const part = findPart(projected[0]?.parts, partID);
    if (part === undefined) {
      notFound(response, tr);
      return;
    }
    const partType = part.type;
    if (typeof partType !== "string" || !ALLOWED_PART_TYPES.has(partType as PartType)) {
      notFound(response, tr);
      return;
    }
    if (httpRequest.query?.full === "1") {
      const payload = { part };
      if (projectedResponseBytes(payload) > PROJECTED_RESPONSE_MAX_BYTES) {
        json(response, 502, { error: tr("errors.media.partTooLarge"), code: "part_too_large" });
        return;
      }
      json(response, 200, payload);
      return;
    }
    const bounded = boundPart(part, partType as PartType);
    const truncated = truncationFor(bounded.bounds);
    json(response, 200, {
      part: bounded.part,
      ...(truncated === undefined ? {} : { truncated }),
    });
  } finally {
    release();
  }
}
