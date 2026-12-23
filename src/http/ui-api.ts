import { verifyAgentToken } from "../mcp/agent-tokens.js";
import { humanFromCookie } from "./auth.js";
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

export function agentForbidden(): HttpResponse {
  return jsonResponse(
    403,
    { error: "agent tokens may only call the MCP endpoint" },
    { "cache-control": "no-store" },
  );
}

/** Shared cookie-only auth envelope for `/api/ui/*`: agent tokens and human bearers are rejected. */
export function authorizeUiRead(deps: HttpDeps, request: HttpRequest): HttpResponse | undefined {
  const presented = agentTokenFor(request);
  if (presented !== undefined && verifyAgentToken(deps.db, presented) !== undefined) {
    return agentForbidden();
  }
  if (humanFromCookie(deps, request) !== undefined) {
    return undefined;
  }
  const authorization = request.headers.authorization?.trim();
  if (authorization !== undefined && authorization.length > 0) {
    return jsonResponse(
      403,
      { error: "cookie sign-in required", code: "cookie_required" },
      {
        "cache-control": "no-store",
      },
    );
  }
  return jsonResponse(
    401,
    { error: "sign in required", code: "unauthenticated" },
    {
      "cache-control": "no-store",
    },
  );
}
