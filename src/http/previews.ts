import { findApp } from "./apps.js";
import { humanFrom } from "./auth.js";
import { httpTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";

const LIST_PATH = /^\/api\/apps\/([^/]+)\/previews$/;
const CLOSE_PATH = /^\/api\/apps\/([^/]+)\/previews\/([^/]+)\/close$/;

function json(status: number, value: unknown): HttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(value),
    headers: { "cache-control": "no-store" },
  };
}

function decodePathSegment(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/** Absent Origin is allowed; a literal `null`, a malformed value, or a host mismatch is not. */
function sameOrigin(request: HttpRequest): boolean {
  const origin = request.origin;
  if (origin === undefined) {
    return true;
  }
  if (origin === "null") {
    return false;
  }
  const host = request.host;
  if (host === undefined || host.length === 0) {
    return false;
  }
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** True only for the human preview list and close API routes. */
export function isPreviewsRoute(method: string, pathname: string): boolean {
  return (
    (method === "GET" && LIST_PATH.test(pathname)) ||
    (method === "POST" && CLOSE_PATH.test(pathname))
  );
}

/**
 * Human-only preview list/close API.
 *
 * The preview registry is in-memory and runner-only; without a configured service the route
 * reports `preview_unavailable` so supervisor mode stays explicit.
 */
export async function handlePreviews(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const tr = httpTranslator(deps.settings);
  if (humanFrom(deps, request) === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  const previews = deps.previews;
  if (previews === undefined) {
    return json(503, { error: tr("errors.previews.notConfigured"), code: "preview_unavailable" });
  }
  const projectId = request.query?.project?.trim();
  if (projectId === undefined || projectId.length === 0) {
    return json(400, { error: tr("errors.api.projectRequired"), code: "project_required" });
  }

  const listMatch = LIST_PATH.exec(request.path);
  const closeMatch = CLOSE_PATH.exec(request.path);
  const match = listMatch ?? closeMatch;
  if (match === null) {
    return json(404, { error: tr("errors.api.notFound") });
  }
  const appKey = decodePathSegment(match[1] ?? "");
  if (appKey === undefined) {
    return json(404, { error: tr("errors.previews.unknownApplication"), code: "unknown_app" });
  }
  const found = findApp(deps, projectId, appKey);
  if (found === undefined) {
    return json(404, { error: tr("errors.previews.unknownApplication"), code: "unknown_app" });
  }

  if (listMatch !== null) {
    return json(200, { previews: previews.views(found.app.id) });
  }

  if (!sameOrigin(request)) {
    return json(403, {
      error: tr("errors.previews.crossOriginRejected"),
      code: "origin_rejected",
    });
  }
  const key = decodePathSegment(closeMatch?.[2] ?? "");
  const closed = key === undefined ? false : previews.close(found.app.id, key);
  return json(200, { ok: true, closed });
}
