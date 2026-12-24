import { verifyAgentToken } from "../mcp/agent-tokens.js";
import { humanFromCookie } from "./auth.js";
import { httpTranslator, type ServerTranslator } from "./errors.js";
import { agentTokenFor, type HttpDeps, type HttpRequest, type HttpResponse } from "./handler.js";

export function jsonResponse(
  status: number,
  value: unknown,
  headers?: Record<string, string>,
): HttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(value),
    ...(headers === undefined ? {} : { headers }),
  };
}

export function agentForbidden(tr: ServerTranslator = httpTranslator()): HttpResponse {
  return jsonResponse(
    403,
    { error: tr("errors.api.agentTokenForbidden") },
    { "cache-control": "no-store" },
  );
}

/** Shared cookie-only auth envelope for `/api/ui/*`: agent tokens and human bearers are rejected. */
export function authorizeUiRead(deps: HttpDeps, request: HttpRequest): HttpResponse | undefined {
  const tr = httpTranslator(deps.settings);
  const presented = agentTokenFor(request);
  if (presented !== undefined && verifyAgentToken(deps.db, presented) !== undefined) {
    return agentForbidden(tr);
  }
  if (humanFromCookie(deps, request) !== undefined) {
    return undefined;
  }
  const authorization = request.headers.authorization?.trim();
  if (authorization !== undefined && authorization.length > 0) {
    return jsonResponse(
      403,
      { error: tr("errors.ui.cookieSignInRequired"), code: "cookie_required" },
      {
        "cache-control": "no-store",
      },
    );
  }
  return jsonResponse(
    401,
    { error: tr("errors.api.signInRequired"), code: "unauthenticated" },
    {
      "cache-control": "no-store",
    },
  );
}
