import { ImageServiceError } from "../images/service.js";
import {
  ImageRollbackIncompleteError,
  type ImageRollbackOutcome,
  ImageRollbackRestoreError,
} from "../opencode/manager.js";
import { findApp, toManagedApp } from "./apps.js";
import { principalFrom } from "./auth.js";
import { httpLocale, lifecycleErrorResponse, type ServerTranslator } from "./errors.js";
import { type HttpDeps, type HttpRequest, type HttpResponse, isSameOrigin } from "./handler.js";

const BUILD_PATH = /^\/api\/apps\/([^/]+)\/build$/;
const IMAGE_PATH = /^\/api\/apps\/([^/]+)\/image$/;
const ROLLBACK_PATH = /^\/api\/apps\/([^/]+)\/image\/rollback$/;
const CHECK_PATH = /^\/api\/apps\/([^/]+)\/image\/check$/;
const LOGS_PATH = /^\/api\/apps\/([^/]+)\/image\/logs$/;
const HISTORY_PATH = /^\/api\/apps\/([^/]+)\/image\/history$/;
const HISTORY_LOG_PATH = /^\/api\/apps\/([^/]+)\/image\/history\/([^/]+)\/log$/;
const USAGE_PATH = "/api/images/usage";
const GC_PATH = "/api/images/gc";

function json(status: number, value: unknown): HttpResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

function redirect(location: string): HttpResponse {
  return { status: 303, contentType: "text/plain", body: "", headers: { location } };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function wantsHtml(request: HttpRequest): boolean {
  const accept = request.headers.accept ?? "";
  return accept.includes("text/html") || accept.includes("application/xhtml+xml");
}

function isFormContentType(header: string | undefined): boolean {
  return (header ?? "").split(";")[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded";
}

function isJsonContentType(header: string | undefined): boolean {
  return (header ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";
}

function decodeField(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function parseForm(body: string | undefined): Record<string, string> {
  const fields: Record<string, string> = {};
  if (body === undefined) {
    return fields;
  }
  for (const pair of body.split("&")) {
    const index = pair.indexOf("=");
    if (index < 0) {
      continue;
    }
    fields[decodeField(pair.slice(0, index))] = decodeField(pair.slice(index + 1));
  }
  return fields;
}

function parseJsonBody(body: string | undefined): Record<string, unknown> | undefined {
  if (body === undefined || body.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function appHref(projectId: string, appKey: string): string {
  return `/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appKey)}`;
}

function appHrefWithNotice(
  projectId: string,
  appKey: string,
  message: string,
  tone: "success" | "error",
): string {
  const params = new URLSearchParams({ notice: message, tone });
  return `${appHref(projectId, appKey)}?${params.toString()}`;
}

function failure(error: ImageServiceError): HttpResponse {
  return json(error.status, { error: error.message, code: error.code });
}

function unknown(tr: ServerTranslator): HttpResponse {
  return json(404, { error: tr("errors.api.notFound"), code: "not_found" });
}

function methodNotAllowed(tr: ServerTranslator): HttpResponse {
  return json(405, { error: tr("errors.api.methodNotAllowed"), code: "method_not_allowed" });
}

function invalidMutationContentType(
  request: HttpRequest,
  tr: ServerTranslator,
): HttpResponse | undefined {
  if (
    !isFormContentType(request.headers["content-type"]) &&
    !isJsonContentType(request.headers["content-type"]) &&
    (request.body ?? "").trim().length > 0
  ) {
    return json(400, {
      error: tr("errors.images.invalidContentType"),
      code: "invalid_input",
    });
  }
  return undefined;
}

/** Defense-in-depth for human image mutations; the SameSite=Strict cookie stays primary. */
function crossOrigin(request: HttpRequest, tr: ServerTranslator): HttpResponse | undefined {
  if (isSameOrigin(request)) {
    return undefined;
  }
  return json(403, { error: tr("errors.api.crossSiteRejected"), code: "cross_origin" });
}

async function handleGlobalImages(
  deps: HttpDeps,
  request: HttpRequest,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  if (deps.images === undefined) {
    return json(503, { error: tr("errors.images.notConfigured"), code: "images_unavailable" });
  }
  if (request.path === USAGE_PATH) {
    if (request.method !== "GET") {
      return methodNotAllowed(tr);
    }
    try {
      return json(200, await deps.images.usage());
    } catch (error) {
      if (error instanceof ImageServiceError) {
        return failure(error);
      }
      throw error;
    }
  }
  if (request.method !== "POST") {
    return methodNotAllowed(tr);
  }
  const invalid = invalidMutationContentType(request, tr);
  if (invalid !== undefined) {
    return invalid;
  }
  const origin = crossOrigin(request, tr);
  if (origin !== undefined) {
    return origin;
  }
  try {
    return json(200, await deps.images.gc());
  } catch (error) {
    if (error instanceof ImageServiceError) {
      return failure(error);
    }
    throw error;
  }
}

/**
 * Human-only coordinator routes for the per-app image lifecycle.
 *
 * Builds are always explicit: these routes never enqueue work from registration or file changes.
 * Browser form posts redirect back to the application page with a notice; API callers get JSON.
 */
export async function handleImages(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired"), code: "unauthorized" });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.images.humanOnly"), code: "forbidden" });
  }

  if (request.path === USAGE_PATH || request.path === GC_PATH) {
    return handleGlobalImages(deps, request, tr);
  }

  const buildMatch = BUILD_PATH.exec(request.path);
  const rollbackMatch = ROLLBACK_PATH.exec(request.path);
  const checkMatch = CHECK_PATH.exec(request.path);
  const imageMatch = IMAGE_PATH.exec(request.path);
  const logsMatch = LOGS_PATH.exec(request.path);
  const historyMatch = HISTORY_PATH.exec(request.path);
  const historyLogMatch = HISTORY_LOG_PATH.exec(request.path);
  const match =
    buildMatch ??
    rollbackMatch ??
    checkMatch ??
    imageMatch ??
    logsMatch ??
    historyMatch ??
    historyLogMatch;
  if (match === null) {
    return unknown(tr);
  }
  if (deps.images === undefined) {
    return json(503, { error: tr("errors.images.notConfigured"), code: "images_unavailable" });
  }

  const appKey = safeDecode(match[1] ?? "");
  const body = request.body;
  const form = parseForm(isFormContentType(request.headers["content-type"]) ? body : undefined);
  let projectId = request.query?.project ?? form.project;
  if (isJsonOrEmpty(request.headers["content-type"]) && body !== undefined) {
    const parsed = parseJsonBody(body);
    if (parsed === undefined) {
      return json(400, { error: tr("errors.api.invalidJsonBody"), code: "invalid_input" });
    }
    if (typeof parsed.project === "string" && parsed.project.length > 0) {
      projectId = parsed.project;
    }
  }

  const found = findApp(deps, projectId, appKey);
  if (found === undefined) {
    return unknown(tr);
  }

  if (buildMatch !== null) {
    if (request.method !== "POST") {
      return methodNotAllowed(tr);
    }
    const invalid = invalidMutationContentType(request, tr);
    const origin = crossOrigin(request, tr);
    if (invalid !== undefined) {
      return invalid;
    }
    if (origin !== undefined) {
      return origin;
    }
    try {
      const result = await deps.images.build(found.app.id, found.app.appKey);
      if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
        return redirect(
          appHrefWithNotice(
            found.project.id,
            found.app.appKey,
            tr("notices.images.buildStarted"),
            "success",
          ),
        );
      }
      return json(202, result);
    } catch (error) {
      const mapped = lifecycleErrorResponse(error, tr);
      if (mapped !== undefined) {
        return mapped;
      }
      if (error instanceof ImageServiceError) {
        if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
          return redirect(
            appHrefWithNotice(found.project.id, found.app.appKey, error.message, "error"),
          );
        }
        return failure(error);
      }
      throw error;
    }
  }

  if (rollbackMatch !== null) {
    if (request.method !== "POST") {
      return methodNotAllowed(tr);
    }
    const invalid = invalidMutationContentType(request, tr);
    const origin = crossOrigin(request, tr);
    if (invalid !== undefined) {
      return invalid;
    }
    if (origin !== undefined) {
      return origin;
    }
    const images = deps.images;
    try {
      let outcome: ImageRollbackOutcome;
      if (deps.manager === undefined) {
        const end = deps.lifecycleActivity?.begin("image_rollback");
        try {
          deps.deploymentLock?.assertUnlocked("image_rollback");
          outcome = {
            result: await images.rollback(found.app.id, found.app.appKey),
            restarted: false,
          };
        } finally {
          end?.();
        }
      } else {
        outcome = await deps.manager.rollbackImage(toManagedApp(found), () =>
          images.rollback(found.app.id, found.app.appKey),
        );
      }
      if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
        return redirect(
          appHrefWithNotice(
            found.project.id,
            found.app.appKey,
            outcome.restarted
              ? tr("notices.images.rollbackRestarted")
              : tr("notices.images.rolledBack"),
            "success",
          ),
        );
      }
      return json(200, { ...outcome.result, restarted: outcome.restarted });
    } catch (error) {
      const mapped = lifecycleErrorResponse(error, tr);
      if (mapped !== undefined) {
        return mapped;
      }
      if (error instanceof ImageRollbackRestoreError) {
        return json(500, { error: "image_rollback_restore_failed" });
      }
      if (error instanceof ImageRollbackIncompleteError) {
        return json(502, { error: "image_rollback_incomplete" });
      }
      if (error instanceof ImageServiceError) {
        if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
          return redirect(
            appHrefWithNotice(found.project.id, found.app.appKey, error.message, "error"),
          );
        }
        return failure(error);
      }
      throw error;
    }
  }

  if (checkMatch !== null) {
    if (request.method !== "POST") {
      return methodNotAllowed(tr);
    }
    const invalid = invalidMutationContentType(request, tr);
    if (invalid !== undefined) {
      return invalid;
    }
    const origin = crossOrigin(request, tr);
    if (origin !== undefined) {
      return origin;
    }
    try {
      const result = await deps.images.check(found.app.id, found.app.appKey);
      if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
        return redirect(
          appHrefWithNotice(found.project.id, found.app.appKey, result.notice, result.tone),
        );
      }
      return json(200, result);
    } catch (error) {
      const mapped = lifecycleErrorResponse(error, tr);
      if (mapped !== undefined) {
        return mapped;
      }
      if (error instanceof ImageServiceError) {
        if (wantsHtml(request) || isFormContentType(request.headers["content-type"])) {
          return redirect(
            appHrefWithNotice(found.project.id, found.app.appKey, error.message, "error"),
          );
        }
        return failure(error);
      }
      throw error;
    }
  }

  if (request.method !== "GET") {
    return methodNotAllowed(tr);
  }

  try {
    if (logsMatch !== null) {
      return json(200, await deps.images.logs(found.app.id));
    }
    if (historyMatch !== null) {
      return json(200, await deps.images.history(found.app.id));
    }
    if (historyLogMatch !== null) {
      let recordId: string;
      try {
        recordId = decodeURIComponent(historyLogMatch[2] ?? "");
      } catch {
        return json(400, {
          error: tr("errors.images.invalidBuildRecordId"),
          code: "invalid_input",
        });
      }
      const log = await deps.images.historyLog(found.app.id, recordId);
      if (log === undefined) {
        return json(404, { error: tr("errors.images.buildRecordNotFound"), code: "not_found" });
      }
      return json(200, log);
    }
    // A persisted stopped row can have moved outside the coordinator (started or stopped by the
    // runtime); refresh it once before deriving the shared view. The probe itself never mutates a
    // running app and is a no-op for non-stopped rows.
    if (deps.manager !== undefined) {
      await deps.manager.probeStatus(found.app.id);
    }
    const refresh = request.query?.refresh === "1" || request.query?.refresh === "true";
    return json(200, await deps.images.status(found.app.id, refresh ? { refresh: true } : {}));
  } catch (error) {
    if (error instanceof ImageServiceError) {
      return failure(error);
    }
    throw error;
  }
}

function isJsonOrEmpty(type: string | undefined): boolean {
  return type === undefined || isJsonContentType(type);
}
