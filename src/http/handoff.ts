import {
  deleteHandoffGrant,
  HandoffGrantError,
  listHandoffGrants,
  setHandoffGrant,
} from "../coordinator/grants.js";
import { getHandoff } from "../coordinator/handoff.js";
import {
  deleteHandoffPolicy,
  HandoffPolicyError,
  listHandoffPolicies,
  setHandoffPolicy,
} from "../coordinator/policy.js";
import { CoordinatorService } from "../coordinator/service.js";
import { principalFrom } from "./auth.js";
import { httpLocale, lifecycleErrorResponse } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";
import { safeLocalPath } from "./ui.js";

const MAX_NOTE_BYTES = 4 * 1024;

function json(status: number, value: unknown): HttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(value),
    headers: { "cache-control": "no-store" },
  };
}

function redirect(location: string): HttpResponse {
  return { status: 303, contentType: "text/plain", body: "", headers: { location } };
}

function withNotice(location: string, message: string, tone: "success" | "error"): string {
  const separator = location.includes("?") ? "&" : "?";
  return `${location}${separator}notice=${encodeURIComponent(message)}&tone=${tone}`;
}

function redirectWithNotice(
  location: string,
  message: string,
  tone: "success" | "error",
): HttpResponse {
  return redirect(withNotice(location, message, tone));
}

function wantsHtml(request: HttpRequest): boolean {
  return (request.headers.accept ?? "").toLowerCase().includes("text/html");
}

function parseForm(body: string | undefined): Record<string, string> {
  const params = new URLSearchParams(body ?? "");
  const fields: Record<string, string> = {};
  for (const [key, value] of params) {
    fields[key] = value;
  }
  return fields;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fail(
  request: HttpRequest,
  returnTo: string,
  status: number,
  message: string,
  code?: string,
): HttpResponse {
  if (wantsHtml(request)) {
    return redirectWithNotice(returnTo, message, "error");
  }
  return json(status, code === undefined ? { error: message } : { error: message, code });
}

/**
 * Human-only handoff actions that need the running dispatcher (relaunch, retry, cancel) and the
 * handoff policy editor. Returns undefined for every other request so the main router can continue.
 */
export async function handleHandoffHttp(
  deps: HttpDeps,
  request: HttpRequest,
): Promise<HttpResponse | undefined> {
  const policyMatch = /^\/api\/projects\/([^/]+)\/handoff-policy(\/delete)?$/.exec(request.path);
  if (policyMatch !== null && (request.method === "POST" || request.method === "GET")) {
    return handlePolicy(deps, request, policyMatch);
  }
  const grantMatch = /^\/api\/projects\/([^/]+)\/handoff-grants(\/delete)?$/.exec(request.path);
  if (grantMatch !== null && (request.method === "POST" || request.method === "GET")) {
    return handleGrants(deps, request, grantMatch);
  }
  const replyMatch = /^\/api\/handoffs\/([^/]+)\/reply\/(relaunch|deliver|cancel)$/.exec(
    request.path,
  );
  if (replyMatch !== null && request.method === "POST") {
    return handleReplyAction(deps, request, replyMatch);
  }
  const cancelMatch = /^\/api\/handoffs\/([^/]+)\/cancel$/.exec(request.path);
  if (cancelMatch !== null && request.method === "POST") {
    return handleHandoffCancel(deps, request, cancelMatch);
  }
  return undefined;
}

function handlePolicy(deps: HttpDeps, request: HttpRequest, match: RegExpExecArray): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.handoff.humanOnlyPolicy") });
  }
  const projectId = safeDecode(match[1] ?? "");
  const project = deps.getProjects().find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return json(404, { error: tr("errors.api.projectNotFound") });
  }
  const returnTo = safeLocalPath(
    request.query?.return_to ?? parseForm(request.body).return_to,
    `/projects/${encodeURIComponent(project.id)}`,
  );
  if (request.method === "GET") {
    return json(200, { policies: listHandoffPolicies(deps.db, project.id) });
  }
  const fields = parseForm(request.body);
  try {
    if (match[2] === "/delete") {
      deleteHandoffPolicy(deps.db, project.id, fields.from ?? "*", fields.to ?? "*");
      return wantsHtml(request)
        ? redirectWithNotice(returnTo, tr("notices.handoff.policyRuleDeleted"), "success")
        : json(200, { ok: true });
    }
    const policy = setHandoffPolicy(deps.db, {
      projectId: project.id,
      fromAppKey: fields.from,
      toAppKey: fields.to,
      dispatchMode: fields.dispatch_mode,
      replyMode: fields.reply_mode,
      updatedBy: principal.id,
    });
    return wantsHtml(request)
      ? redirectWithNotice(returnTo, tr("notices.handoff.policySaved"), "success")
      : json(200, { policy });
  } catch (error) {
    if (error instanceof HandoffPolicyError) {
      return fail(request, returnTo, 400, error.message, error.code);
    }
    const message = error instanceof Error ? error.message : String(error);
    return fail(request, returnTo, 500, message);
  }
}

function handleGrants(deps: HttpDeps, request: HttpRequest, match: RegExpExecArray): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.handoff.humanOnlyGrants") });
  }
  const projectId = safeDecode(match[1] ?? "");
  const project = deps.getProjects().find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return json(404, { error: tr("errors.api.projectNotFound") });
  }
  if (project.deleting === true) {
    return json(409, { error: tr("errors.api.projectBeingDeleted") });
  }
  const returnTo = safeLocalPath(
    request.query?.return_to ?? parseForm(request.body).return_to,
    `/projects/${encodeURIComponent(project.id)}`,
  );
  if (request.method === "GET") {
    return json(200, { grants: listHandoffGrants(deps.db, project.id) });
  }
  const fields = parseForm(request.body);
  const targetProject = (fields.target_project ?? "").trim();
  if (targetProject.length === 0) {
    return fail(
      request,
      returnTo,
      400,
      tr("errors.handoff.targetProjectRequired"),
      "invalid_grant",
    );
  }
  const from = (fields.from ?? "").trim() || "*";
  const to = (fields.to ?? "").trim() || "*";
  try {
    if (match[2] === "/delete") {
      const deleted = deleteHandoffGrant(
        deps.db,
        project.id,
        from,
        targetProject,
        to,
        principal.id,
      );
      if (!deleted) {
        return wantsHtml(request)
          ? redirectWithNotice(returnTo, tr("notices.handoff.grantNotFound"), "error")
          : json(404, { ok: false });
      }
      return wantsHtml(request)
        ? redirectWithNotice(returnTo, tr("notices.handoff.grantDeleted"), "success")
        : json(200, { ok: true });
    }
    const grant = setHandoffGrant(deps.db, {
      projectId: project.id,
      fromAppKey: from,
      targetProjectId: targetProject,
      toAppKey: to,
      dispatchMode: fields.dispatch_mode,
      replyMode: fields.reply_mode,
      actor: principal.id,
    });
    return wantsHtml(request)
      ? redirectWithNotice(returnTo, tr("notices.handoff.grantSaved"), "success")
      : json(200, { grant });
  } catch (error) {
    if (error instanceof HandoffGrantError) {
      return fail(request, returnTo, 400, error.message, error.code);
    }
    const message = error instanceof Error ? error.message : String(error);
    return fail(request, returnTo, 500, message);
  }
}

function handleHandoffCancel(
  deps: HttpDeps,
  request: HttpRequest,
  match: RegExpExecArray,
): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.handoff.humanOnlyCancel") });
  }
  const fields = parseForm(request.body);
  const returnTo = safeLocalPath(fields.return_to, "/handoffs");
  const handoff = getHandoff(deps.db, safeDecode(match[1] ?? ""));
  if (handoff === undefined) {
    return fail(request, returnTo, 404, tr("errors.handoff.notFound"));
  }
  try {
    const service = new CoordinatorService(
      deps.db,
      handoff.projectId,
      deps.dispatcher?.threadLimits,
    );
    if (handoff.mode === "thread") {
      service.cancelThread(handoff.id, principal);
    } else {
      service.cancelHandoff(handoff.id, principal);
    }
    return wantsHtml(request)
      ? redirectWithNotice(returnTo, tr("notices.handoff.cancelled"), "success")
      : json(200, { ok: true });
  } catch (error) {
    return fail(request, returnTo, 409, error instanceof Error ? error.message : String(error));
  }
}

async function handleReplyAction(
  deps: HttpDeps,
  request: HttpRequest,
  match: RegExpExecArray,
): Promise<HttpResponse> {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.handoff.humanOnlyReply") });
  }
  const fields = parseForm(request.body);
  const returnTo = safeLocalPath(fields.return_to, "/handoffs");
  const handoffId = safeDecode(match[1] ?? "");
  const action = match[2];
  const handoff = getHandoff(deps.db, handoffId);
  if (handoff?.mode === "thread") {
    return fail(request, returnTo, 409, tr("errors.handoff.threadReplyManaged"));
  }
  if (deps.dispatcher === undefined) {
    return fail(
      request,
      returnTo,
      503,
      tr("errors.handoff.dispatcherNotConfigured"),
      "dispatcher_unavailable",
    );
  }
  const note = (fields.note ?? "").trim();
  if (Buffer.byteLength(note, "utf8") > MAX_NOTE_BYTES) {
    return fail(request, returnTo, 400, tr("errors.handoff.noteTooLarge"));
  }
  try {
    if (action === "relaunch") {
      const result = await deps.dispatcher.relaunchReply(handoffId, note);
      return wantsHtml(request)
        ? redirectWithNotice(returnTo, tr("notices.handoff.replyStarted"), "success")
        : json(200, { ok: true, ...result });
    }
    if (action === "deliver") {
      deps.dispatcher.retryReplyDelivery(handoffId);
      return wantsHtml(request)
        ? redirectWithNotice(returnTo, tr("notices.handoff.replyQueued"), "success")
        : json(200, { ok: true });
    }
    deps.dispatcher.cancelReply(handoffId);
    return wantsHtml(request)
      ? redirectWithNotice(returnTo, tr("notices.handoff.replyCancelled"), "success")
      : json(200, { ok: true });
  } catch (error) {
    const mapped = lifecycleErrorResponse(error, tr);
    if (mapped !== undefined) {
      if (wantsHtml(request)) {
        return redirectWithNotice(
          returnTo,
          error instanceof Error ? error.message : tr("errors.images.notReadyFallback"),
          "error",
        );
      }
      return mapped;
    }
    const message = error instanceof Error ? error.message : String(error);
    const status = /not found/i.test(message)
      ? 404
      : /not waiting|no reply/i.test(message)
        ? 409
        : 502;
    return fail(request, returnTo, status, message);
  }
}
