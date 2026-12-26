import { ConfigError } from "../config/load.js";
import { GitCredentialValidationError, validateSshCredential } from "../git/credentials.js";
import { validateGitTestRequest } from "../git/request.js";
import { GitError, type GitErrorCode } from "../git/service.js";
import { appDir, findApp } from "./apps.js";
import { principalFrom } from "./auth.js";
import { httpLocale, type ServerTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";

type GitAction = "status" | "fetch" | "update" | "push" | "commit" | "switch" | "test";

const GIT_PATH = /^\/api\/projects\/([^/]+)\/apps\/([^/]+)\/git(?:\/(.*))?$/;

function mutationFor(subpath: string): Exclude<GitAction, "status"> | undefined {
  switch (subpath) {
    case "fetch":
      return "fetch";
    case "update":
      return "update";
    case "push":
      return "push";
    case "commit":
      return "commit";
    case "branches/switch":
      return "switch";
    default:
      return undefined;
  }
}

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

function isJsonContentType(header: string | undefined): boolean {
  if (header === undefined) {
    return false;
  }
  const media = header.split(";")[0]?.trim().toLowerCase();
  return media === "application/json";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonBody(body: string | undefined): Record<string, unknown> | undefined {
  if (body === undefined || body.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as Record<string, unknown>;
}

/**
 * Use the effective saved SSH credential when the test draft carries no private key.
 *
 * Saving clears the secret fields, and an app that inherits its key shows a configured credential
 * with an empty form. A draft key that is present always wins, so editing before saving still tests
 * the edit.
 */
function withStoredSshDraft(
  deps: HttpDeps,
  projectId: string,
  appKey: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (body.kind !== "ssh" || deps.settings === undefined || !isRecord(body.ssh)) {
    return body;
  }
  const draft = body.ssh;
  if (draft.privateKey !== undefined && typeof draft.privateKey !== "string") {
    return body;
  }
  if (typeof draft.privateKey === "string" && draft.privateKey.trim().length > 0) {
    return body;
  }
  const stored = deps.settings.appGitAuth(projectId, appKey).gitAuth.ssh;
  if (stored === undefined) {
    return body;
  }
  const draftKnownHosts =
    typeof draft.knownHosts === "string" && draft.knownHosts.trim().length > 0
      ? draft.knownHosts
      : undefined;
  const knownHosts = draftKnownHosts ?? stored.knownHosts;
  return {
    ...body,
    ssh: {
      privateKey: stored.privateKey,
      ...(knownHosts === undefined ? {} : { knownHosts }),
    },
  };
}

function errorStatus(code: GitErrorCode, action: GitAction): number {
  switch (code) {
    case "invalid_input":
    case "invalid_remote":
    case "credential_scheme_mismatch":
    case "host_not_allowed":
      return 400;
    case "outside_workspace":
      return 403;
    case "not_git":
    case "not_root":
    case "missing_path":
    case "busy":
    case "git_locked":
    case "no_upstream":
    case "detached":
    case "conflicts":
    case "operation_in_progress":
    case "nothing_to_commit":
    case "branch_not_found":
    case "diverged":
    case "worktree_dirty":
    case "push_rejected":
    case "not_running":
    case "restart_required":
    case "missing_remote":
      return 409;
    case "auth_failed":
      return 502;
    case "timeout":
      return 504;
    case "output_too_large":
      return 500;
    case "runner_required":
    case "runner_outdated":
      return 503;
    case "git_failed":
      return action === "fetch" || action === "update" || action === "push" || action === "test"
        ? 502
        : 500;
  }
}

function errorResponse(error: GitError, action: GitAction): HttpResponse {
  return json(errorStatus(error.code, action), { error: error.message, code: error.code });
}

function failed(action: GitAction, error: unknown, tr: ServerTranslator): HttpResponse {
  if (error instanceof GitError) {
    return errorResponse(error, action);
  }
  return json(500, { error: tr("errors.git.operationFailed"), code: "git_failed" });
}

function methodNotAllowed(tr: ServerTranslator): HttpResponse {
  return json(405, { error: tr("errors.api.methodNotAllowed"), code: "method_not_allowed" });
}

/** Human-only JSON API for one application repository. */
export async function handleGit(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired"), code: "unauthorized" });
  }
  if (principal.kind !== "human") {
    return json(403, {
      error: tr("errors.git.humanOnly"),
      code: "forbidden",
    });
  }

  const match = GIT_PATH.exec(request.path);
  if (match === null) {
    return json(404, { error: tr("errors.api.notFound"), code: "not_found" });
  }
  const projectId = safeDecode(match[1] ?? "");
  const appKey = safeDecode(match[2] ?? "");
  const subpath = (match[3] ?? "").replace(/\/+$/, "");

  const found = findApp(deps, projectId, appKey);
  if (found === undefined) {
    return json(404, { error: tr("errors.api.notFound"), code: "not_found" });
  }
  let folder: string;
  try {
    folder = appDir(found.project, found.app);
  } catch (error) {
    if (error instanceof ConfigError) {
      return json(403, { error: error.message, code: "outside_workspace" });
    }
    throw error;
  }

  if (subpath === "test") {
    if (request.method !== "POST") {
      return methodNotAllowed(tr);
    }
    if (!isJsonContentType(request.headers["content-type"])) {
      return json(400, {
        error: tr("errors.git.contentTypeJson"),
        code: "invalid_input",
      });
    }
    const body = parseJsonBody(request.body);
    if (body === undefined) {
      return json(400, { error: tr("errors.api.invalidJsonBody"), code: "invalid_input" });
    }
    try {
      const testRequest = await validateGitTestRequest(
        withStoredSshDraft(deps, projectId, appKey, body),
      );
      if (testRequest.kind === "ssh" && testRequest.ssh !== undefined) {
        try {
          validateSshCredential(testRequest.ssh);
        } catch (error) {
          if (error instanceof GitCredentialValidationError) {
            return json(400, {
              error: error.message,
              code: "invalid_git_credential",
              ...(error.field === undefined ? {} : { field: error.field }),
            });
          }
          throw error;
        }
      }
      const resolved = await deps.git.resolveRepository(
        found.project.rootPath,
        folder,
        found.app.id,
      );
      if (deps.runner === undefined) {
        throw new GitError("runner_required", tr("errors.git.runnerRequired"));
      }
      return json(200, await deps.git.testConnection(resolved, testRequest));
    } catch (error) {
      return failed("test", error, tr);
    }
  }

  if (subpath === "status") {
    if (request.method !== "GET") {
      return methodNotAllowed(tr);
    }
    try {
      const status = await deps.git.statusFor(found.project.rootPath, folder, found.app.id);
      return json(200, { status });
    } catch (error) {
      return failed("status", error, tr);
    }
  }

  const action = mutationFor(subpath);
  if (action === undefined) {
    return json(404, { error: tr("errors.api.notFound"), code: "not_found" });
  }
  if (request.method !== "POST") {
    return methodNotAllowed(tr);
  }
  if (!isJsonContentType(request.headers["content-type"])) {
    return json(400, {
      error: tr("errors.git.contentTypeJson"),
      code: "invalid_input",
    });
  }
  const body = parseJsonBody(request.body);
  if (body === undefined) {
    return json(400, { error: tr("errors.api.invalidJsonBody"), code: "invalid_input" });
  }

  try {
    const resolved = await deps.git.resolveRepository(found.project.rootPath, folder, found.app.id);
    if (action === "fetch") {
      return json(200, await deps.git.fetch(resolved));
    }
    if (action === "update") {
      return json(200, await deps.git.update(resolved));
    }
    if (action === "push") {
      return json(200, await deps.git.push(resolved));
    }
    if (action === "commit") {
      if (typeof body.message !== "string") {
        return json(400, { error: tr("errors.git.messageRequired"), code: "invalid_input" });
      }
      return json(200, await deps.git.commitAll(resolved, body.message));
    }
    if (typeof body.branch !== "string") {
      return json(400, { error: tr("errors.git.branchRequired"), code: "invalid_input" });
    }
    return json(200, await deps.git.switchBranch(resolved, body.branch));
  } catch (error) {
    return failed(action, error, tr);
  }
}
