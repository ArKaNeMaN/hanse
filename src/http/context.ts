import { OpencodeHttpError } from "../opencode/client.js";
import {
  AgentNotRunningError,
  CompactInProgressError,
  ModelUnavailableError,
  NotTopLevelError,
  SessionBusyError,
  SessionNotFoundError,
} from "../opencode/context.js";
import { DeletionPendingError } from "../opencode/manager.js";
import { findApp, toManagedApp } from "./apps.js";
import { principalFrom } from "./auth.js";
import { httpTranslator, lifecycleErrorResponse, type ServerTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";

const CONTEXT_PATH = /^\/api\/apps\/([^/]+)\/sessions\/([^/]+)\/context$/;
const COMPACT_PATH = /^\/api\/apps\/([^/]+)\/sessions\/([^/]+)\/compact$/;

function json(status: number, value: unknown): HttpResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function projectParam(request: HttpRequest): string | undefined {
  const project = request.query?.project?.trim();
  return project === undefined || project.length === 0 ? undefined : project;
}

function deletionPending(tr: ServerTranslator): HttpResponse {
  return json(409, {
    error: tr("errors.api.applicationDeletionPending"),
    code: "deletion_pending",
  });
}

function agentNotRunning(tr: ServerTranslator): HttpResponse {
  return json(503, { error: tr("errors.api.agentNotRunning"), code: "agent_not_running" });
}

function sessionNotFound(tr: ServerTranslator): HttpResponse {
  return json(404, { error: tr("errors.api.sessionNotFound"), code: "session_not_found" });
}

function isMissingSession(error: unknown): boolean {
  return (
    error instanceof SessionNotFoundError ||
    (error instanceof OpencodeHttpError && error.status === 404)
  );
}

/** Route matcher for the human-only context endpoints. */
export function isContextRoute(_method: string, path: string): boolean {
  return CONTEXT_PATH.test(path) || COMPACT_PATH.test(path);
}

export async function handleContext(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const tr = httpTranslator(deps.settings);
  const contextMatch = CONTEXT_PATH.exec(request.path);
  const compactMatch = COMPACT_PATH.exec(request.path);
  if (contextMatch === null && compactMatch === null) {
    return json(404, { error: tr("errors.api.notFound") });
  }
  const read = contextMatch !== null;

  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, {
      error: read ? tr("errors.context.humanOnlyRead") : tr("errors.context.humanOnlyCompact"),
      code: "human_only",
    });
  }
  if ((read && request.method !== "GET") || (!read && request.method !== "POST")) {
    return json(405, { error: tr("errors.api.methodNotAllowed") });
  }
  if (deps.manager === undefined) {
    return json(503, { error: tr("errors.settings.agentRuntimeNotConfigured") });
  }

  const match = contextMatch ?? compactMatch;
  const appKey = safeDecode(match?.[1] ?? "");
  const sessionId = safeDecode(match?.[2] ?? "");
  const found = findApp(deps, projectParam(request), appKey);
  if (found === undefined) {
    return json(404, {
      error: tr("errors.api.unknownApplication", { appKey }),
      code: "unknown_app",
    });
  }

  if (read) {
    try {
      return json(200, await deps.manager.contextSnapshot(found.app.id, sessionId));
    } catch (error) {
      if (error instanceof AgentNotRunningError) {
        return agentNotRunning(tr);
      }
      if (error instanceof DeletionPendingError) {
        return deletionPending(tr);
      }
      if (isMissingSession(error)) {
        return sessionNotFound(tr);
      }
      return json(502, { error: tr("errors.context.unavailable"), code: "context_unavailable" });
    }
  }

  try {
    await deps.manager.ensure(toManagedApp(found), { origin: "system", reason: "context" });
  } catch (error) {
    if (error instanceof DeletionPendingError) {
      return deletionPending(tr);
    }
    const mapped = lifecycleErrorResponse(error, tr);
    if (mapped !== undefined) {
      return mapped;
    }
    return json(502, { error: tr("errors.context.agentUnavailable"), code: "agent_unavailable" });
  }

  try {
    await deps.manager.compactSession(found.app.id, sessionId);
  } catch (error) {
    if (error instanceof NotTopLevelError) {
      return json(409, {
        error: tr("errors.context.notTopLevel"),
        code: "not_top_level",
      });
    }
    if (error instanceof SessionBusyError) {
      return json(409, { error: tr("errors.context.sessionBusy"), code: "session_busy" });
    }
    if (error instanceof CompactInProgressError) {
      return json(409, {
        error: tr("errors.context.compactInProgress"),
        code: "compact_in_progress",
      });
    }
    if (error instanceof ModelUnavailableError) {
      return json(409, {
        error: tr("errors.context.modelUnavailable"),
        code: "model_unavailable",
      });
    }
    if (isMissingSession(error)) {
      return sessionNotFound(tr);
    }
    if (error instanceof AgentNotRunningError) {
      return agentNotRunning(tr);
    }
    return json(502, {
      error: tr("errors.context.compactionUnavailable"),
      code: "compaction_unavailable",
    });
  }

  deps.manager.noteActivity?.(found.app.id, "compact");
  return json(202, { accepted: true, sessionID: sessionId });
}
