import { readFileSync } from "node:fs";
import path from "node:path";
import { type ApprovalKind, decideApproval, getPendingApproval } from "../coordinator/approval.js";
import type { DeletionService } from "../coordinator/deletion.js";
import type { DeploymentLock } from "../coordinator/deployment-lock.js";
import type { HandoffDispatcher } from "../coordinator/dispatcher.js";
import type { DrainController } from "../coordinator/drain.js";
import { getHandoff, type Handoff } from "../coordinator/handoff.js";
import type { HostMemoryView } from "../coordinator/host-memory.js";
import type { IdeController } from "../coordinator/ide-controller.js";
import type { LifecycleActivity } from "../coordinator/lifecycle-activity.js";
import {
  addApplication,
  createProject,
  type ProvisioningDeletionGuard,
  ProvisioningError,
} from "../coordinator/provision.js";
import type { CoordinatorService } from "../coordinator/service.js";
import type { GitService } from "../git/service.js";
import { authenticate } from "../identity/auth.js";
import type { Principal } from "../identity/principals.js";
import type { ImageService } from "../images/service.js";
import type { LocalInstanceService } from "../local/service.js";
import type { Logger } from "../logging/logger.js";
import { verifyAgentToken } from "../mcp/agent-tokens.js";
import type { ModelCatalogSource } from "../model-catalog/types.js";
import type { ModelProviderService } from "../model-providers/index.js";
import type { InstanceManager } from "../opencode/manager.js";
import type { PreviewService } from "../preview/service.js";
import type { SettingsService } from "../settings/index.js";
import type { SkillSourceService } from "../skill-sources/index.js";
import type { SkillService, SkillSource } from "../skills/index.js";
import type { SshService } from "../ssh/service.js";
import { MIGRATIONS, type SqliteDatabase } from "../store/index.js";
import { readProcessSnapshot } from "../store/process.js";
import { VERSION } from "../version.js";
import { humanFrom, principalFrom } from "./auth.js";
import { buildSite } from "./dashboard.js";
import { drainingResponse } from "./deploy.js";
import { httpLocale, type ServerTranslator } from "./errors.js";
import { isHtmlPageRequest } from "./page-request.js";
import { allHandoffs } from "./props/shared.js";
import { staticErrorResponse } from "./static-error.js";
import type { TerminalSessionRegistry } from "./terminal.js";
import { safeLocalPath } from "./ui.js";
import { requireUiVersion } from "./ui-version.js";

export interface ProjectContext {
  id: string;
  name: string;
  rootPath: string;
  workspaceRoot: string;
  deleting?: boolean;
  service: CoordinatorService;
}

export interface HttpDeps {
  db: SqliteDatabase;
  workspaceRoot: string;
  getProjects: () => ProjectContext[];
  git: GitService;
  manager?: InstanceManager;
  settings?: SettingsService;
  modelProviders?: ModelProviderService;
  modelCatalog?: ModelCatalogSource;
  ssh?: SshService;
  skills?: SkillService;
  effectiveSkills?: SkillSource;
  skillSources?: SkillSourceService;
  /** Present only when the coordinator is wired to the runner; preview tools 503/unavailable otherwise. */
  previews?: PreviewService;
  agentsHome?: string;
  /** Coordinator-owned bind-source root for attachment storage, when configured. */
  mountsHome?: string;
  baselinePlugins?: string[];
  runner?: { url: string; token: string };
  /** Present when the coordinator is wired to the runner; image routes 503 otherwise. */
  images?: ImageService;
  /** Present only when a runner and host workspace are configured; deletion routes 503 otherwise. */
  deletion?: DeletionService;
  dispatcher?: HandoffDispatcher;
  /** Advisory external deployment lock reported by `/readyz`. */
  deploymentLock?: DeploymentLock;
  /** Process-local destructive-operation counter reported by `/readyz`. */
  lifecycleActivity?: LifecycleActivity;
  /** Attached operator terminal sessions and the per-app maintenance gate. */
  terminalSessions?: TerminalSessionRegistry;
  /** Persisted drain/resume state, in-flight HTTP count, and graceful-shutdown view. */
  drain?: DrainController;
  /** Latest fresh host-memory snapshot for the overview warning; absent/unavailable is null. */
  hostMemory?: { view(): HostMemoryView | null };
  /** Shared IDE lifecycle controller (runner mode); absent keeps the legacy always-on proxy. */
  ide?: Pick<IdeController, "status" | "ensureAccess" | "touch" | "trackWebSocket">;
  /** Local OpenCode plugin instances service (optional for tests/embeds; local routes 503). */
  local?: LocalInstanceService;
  /** Structured operator log; optional so tests and embeds may omit it. */
  logger?: Logger;
}

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body?: string;
  query?: Record<string, string>;
  origin?: string;
  host?: string;
}

export interface HttpResponse {
  status: number;
  contentType: string;
  body: string;
  bodyBytes?: Buffer;
  headers?: Record<string, string>;
}

const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

const ASSETS: Record<string, { file: string; contentType: string }> = {
  "/assets/app.css": { file: "app.css", contentType: "text/css; charset=utf-8" },
  "/assets/chat-core.js": {
    file: "chat-core.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/chat-commands.js": {
    file: "chat-commands.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/chat-diff.js": {
    file: "chat-diff.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/chat-highlight.js": {
    file: "chat-highlight.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/chat-highlight-worker.js": {
    file: "chat-highlight-worker.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/markdown.js": {
    file: "markdown.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/prism/prism-1.30.0.min.js": {
    file: "vendor/prism/prism-1.30.0.min.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/xterm/xterm-6.0.0.css": {
    file: "vendor/xterm/xterm-6.0.0.css",
    contentType: "text/css; charset=utf-8",
  },
  "/assets/vendor/xterm/xterm-6.0.0.js": {
    file: "vendor/xterm/xterm-6.0.0.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/xterm/addon-fit-0.11.0.js": {
    file: "vendor/xterm/addon-fit-0.11.0.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/xterm/addon-unicode11-0.9.0.js": {
    file: "vendor/xterm/addon-unicode11-0.9.0.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/xterm/addon-unicode-graphemes-0.4.0.js": {
    file: "vendor/xterm/addon-unicode-graphemes-0.4.0.js",
    contentType: "text/javascript; charset=utf-8",
  },
  "/assets/vendor/firacode/5.3.1/fira-code-latin-wght-normal.woff2": {
    file: "vendor/firacode/5.3.1/fira-code-latin-wght-normal.woff2",
    contentType: "font/woff2",
  },
  "/assets/vendor/firacode/5.3.1/fira-code-latin-ext-wght-normal.woff2": {
    file: "vendor/firacode/5.3.1/fira-code-latin-ext-wght-normal.woff2",
    contentType: "font/woff2",
  },
  "/assets/vendor/firacode/5.3.1/fira-code-cyrillic-wght-normal.woff2": {
    file: "vendor/firacode/5.3.1/fira-code-cyrillic-wght-normal.woff2",
    contentType: "font/woff2",
  },
  "/assets/vendor/firacode/5.3.1/fira-code-cyrillic-ext-wght-normal.woff2": {
    file: "vendor/firacode/5.3.1/fira-code-cyrillic-ext-wght-normal.woff2",
    contentType: "font/woff2",
  },
  "/assets/vendor/firacode/5.3.1/fira-code-symbols2-wght-normal.woff2": {
    file: "vendor/firacode/5.3.1/fira-code-symbols2-wght-normal.woff2",
    contentType: "font/woff2",
  },
  "/assets/favicon.svg": { file: "favicon.svg", contentType: "image/svg+xml" },
};

function json(status: number, value: unknown, headers?: Record<string, string>): HttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(value),
    headers,
  };
}

function redirect(location: string, headers?: Record<string, string>): HttpResponse {
  return { status: 303, contentType: "text/plain", body: "", headers: { location, ...headers } };
}

export function safeDecode(value: string): string {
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
    fields[safeDecode(pair.slice(0, index))] = safeDecode(pair.slice(index + 1));
  }
  return fields;
}

export function wantsHtml(request: HttpRequest): boolean {
  const accept = request.headers.accept ?? "";
  return accept.includes("text/html") || accept.includes("application/xhtml+xml");
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function queryString(query: Record<string, string> | undefined): string {
  if (query === undefined) {
    return "";
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    params.set(key, value);
  }
  const encoded = params.toString();
  return encoded.length === 0 ? "" : `?${encoded}`;
}

function requestPath(request: HttpRequest): string {
  return `${request.path}${queryString(request.query)}`;
}

function loginRedirect(request: HttpRequest): HttpResponse {
  return redirect(`/login?next=${encodeURIComponent(requestPath(request))}`);
}

export function loginRedirectTo(next: string): HttpResponse {
  return redirect(`/login?next=${encodeURIComponent(safeLocalPath(next, "/"))}`);
}

function loginDestination(value: string | undefined): string {
  const target = safeLocalPath(value, "/");
  if (target === "/login" || target.startsWith("/login?")) {
    return "/";
  }
  return target;
}

function sessionCookie(token: string): string {
  return `hanse_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}`;
}

/** JSON login for the SPA; the form `POST /login` keeps the legacy redirect path. */
function sessionLogin(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  if (!isSameOrigin(request)) {
    return json(403, { error: tr("errors.api.crossSiteRejected"), code: "cross_origin" });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(request.body ?? "{}");
  } catch {
    return json(400, { error: tr("errors.api.invalidRequest"), code: "invalid_body" });
  }
  if (typeof payload !== "object" || payload === null) {
    return json(400, { error: tr("errors.api.invalidRequest"), code: "invalid_body" });
  }
  const fields = payload as Record<string, unknown>;
  const token = typeof fields.token === "string" ? fields.token.trim() : "";
  const next = loginDestination(typeof fields.next === "string" ? fields.next : undefined);
  if (token.length === 0) {
    return json(401, { error: tr("errors.api.missingToken"), code: "missing_token" });
  }
  let principal: Principal;
  try {
    principal = authenticate(deps.db, `Bearer ${token}`);
  } catch {
    return json(401, { error: tr("errors.api.invalidToken"), code: "invalid_token" });
  }
  if (principal.kind !== "human") {
    return json(401, { error: tr("errors.api.notHuman"), code: "not_human" });
  }
  return json(
    200,
    { ok: true, next },
    { "set-cookie": sessionCookie(token), "cache-control": "no-store" },
  );
}

function withNotice(location: string, message: string, tone: "success" | "error"): string {
  const hashIndex = location.indexOf("#");
  const hash = hashIndex >= 0 ? location.slice(hashIndex) : "";
  const base = hashIndex >= 0 ? location.slice(0, hashIndex) : location;
  const queryIndex = base.indexOf("?");
  const pathname = queryIndex >= 0 ? base.slice(0, queryIndex) : base;
  const params = new URLSearchParams(queryIndex >= 0 ? base.slice(queryIndex + 1) : "");
  params.set("notice", message);
  params.set("tone", tone);
  return `${pathname}?${params.toString()}${hash}`;
}

export function redirectWithNotice(
  location: string,
  message: string,
  tone: "success" | "error",
): HttpResponse {
  return redirect(withNotice(location, message, tone));
}

function browserError(request: HttpRequest, location: string, message: string): HttpResponse {
  if (wantsHtml(request)) {
    return redirectWithNotice(location, message, "error");
  }
  return json(400, { error: message });
}

function deletionConflict(
  request: HttpRequest,
  location: string,
  message: string,
  code: "deletion_incomplete" | "deletion_in_progress",
): HttpResponse {
  if (wantsHtml(request)) {
    return redirectWithNotice(location, message, "error");
  }
  return json(409, { error: message, code });
}

const UI_ASSET_PREFIX = "/assets/ui/";
const UI_ASSET_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".html": "text/html; charset=utf-8",
};

/**
 * Vite-built client assets are hashed and immutable. They live under `assets/ui/` and are served
 * outside the fixed allowlist so a new build does not require a handler change.
 */
function uiAsset(request: HttpRequest, tr: ServerTranslator): HttpResponse | undefined {
  if (!request.path.startsWith(UI_ASSET_PREFIX)) {
    return undefined;
  }
  const relative = request.path.slice(UI_ASSET_PREFIX.length);
  const root = path.resolve(process.env.HANSE_ASSETS ?? path.join(process.cwd(), "assets"), "ui");
  const resolved = path.resolve(root, relative);
  if (relative.length === 0 || (resolved !== root && !resolved.startsWith(`${root}${path.sep}`))) {
    return json(404, { error: tr("errors.api.notFound") });
  }
  const binary = path.extname(resolved).toLowerCase() === ".woff2";
  try {
    return {
      status: 200,
      contentType:
        UI_ASSET_TYPES[path.extname(resolved).toLowerCase()] ?? "application/octet-stream",
      body: binary ? "" : readFileSync(resolved, "utf8"),
      ...(binary ? { bodyBytes: readFileSync(resolved) } : {}),
      headers: {
        "cache-control":
          relative === "mermaid-frame.html" ? "no-store" : "public, max-age=31536000, immutable",
      },
    };
  } catch {
    return json(404, { error: tr("errors.api.notFound") });
  }
}

function asset(request: HttpRequest, tr: ServerTranslator): HttpResponse | undefined {
  const ui = uiAsset(request, tr);
  if (ui !== undefined) {
    return ui;
  }
  const entry = ASSETS[request.path];
  if (entry === undefined) {
    return undefined;
  }
  try {
    const root = process.env.HANSE_ASSETS ?? path.join(process.cwd(), "assets");
    const filePath = path.join(root, entry.file);
    const binary = entry.contentType === "font/woff2";
    return {
      status: 200,
      contentType: entry.contentType,
      body: binary ? "" : readFileSync(filePath, "utf8"),
      ...(binary ? { bodyBytes: readFileSync(filePath) } : {}),
      ...(binary ? { headers: { "cache-control": "public, max-age=31536000, immutable" } } : {}),
    };
  } catch {
    return json(404, { error: tr("errors.api.notFound") });
  }
}

function bearerToken(request: HttpRequest): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization?.trim() ?? "");
  return match?.[1]?.trim();
}

export function agentTokenFor(request: HttpRequest) {
  const token = bearerToken(request);
  return token === undefined || token.length === 0 ? undefined : token;
}

function pendingApprovalId(
  db: SqliteDatabase,
  handoffId: string,
  kind?: ApprovalKind,
): string | undefined {
  return getPendingApproval(db, handoffId, kind)?.id;
}

function projectViews(deps: HttpDeps): ReturnType<typeof buildSite>["projects"] {
  return buildSite(deps).projects;
}

export interface PublicHandoffProjection {
  id: string;
  state: Handoff["state"];
  summary: string;
  fromAppKey: string;
  toAppKey: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  threadIdleExpiresAt: string | null;
  mode: Handoff["mode"];
  messageCount: number;
}

function appKeyFor(db: SqliteDatabase, appId: string): string {
  const row = db.prepare("SELECT app_key FROM apps WHERE id = ?").get(appId) as
    | { app_key: string }
    | undefined;
  return row?.app_key ?? appId;
}

/** The exact allowlist for handoffs on unauthenticated JSON surfaces. */
export function publicHandoffProjection(
  db: SqliteDatabase,
  handoff: Handoff,
): PublicHandoffProjection {
  return {
    id: handoff.id,
    state: handoff.state,
    summary: handoff.summary,
    fromAppKey: appKeyFor(db, handoff.fromAppId),
    toAppKey: appKeyFor(db, handoff.toAppId),
    createdAt: handoff.createdAt,
    updatedAt: handoff.updatedAt,
    lastMessageAt: handoff.lastMessageAt,
    threadIdleExpiresAt: handoff.threadIdleExpiresAt,
    mode: handoff.mode,
    messageCount: handoff.messageCount,
  };
}

export interface HumanHandoffProjection extends PublicHandoffProjection {
  crossProject: boolean;
  fromProjectId: string;
  toProjectId: string;
  fromProjectName: string;
  toProjectName: string;
}

function projectNameFor(db: SqliteDatabase, projectId: string): string {
  const row = db.prepare("SELECT name FROM projects WHERE id = ?").get(projectId) as
    | { name: string }
    | undefined;
  return row?.name ?? projectId;
}

/**
 * The human-only allowlist: the public fields plus the project pair needed to disambiguate a
 * cross-project route. Bodies, results, notes, errors, and session identifiers stay excluded.
 */
export function humanHandoffProjection(
  db: SqliteDatabase,
  handoff: Handoff,
): HumanHandoffProjection {
  const fromProjectId = handoff.projectId;
  const toProjectId = handoff.targetProjectId ?? handoff.projectId;
  return {
    ...publicHandoffProjection(db, handoff),
    crossProject: fromProjectId !== toProjectId,
    fromProjectId,
    toProjectId,
    fromProjectName: projectNameFor(db, fromProjectId),
    toProjectName: projectNameFor(db, toProjectId),
  };
}

function decisionFor(
  method: string,
  pathname: string,
): { handoffId: string; decision: "approved" | "rejected" } | undefined {
  if (method !== "POST") {
    return undefined;
  }
  const explicit = /^\/api\/handoffs\/([^/]+)\/decision$/.exec(pathname);
  if (explicit !== null && explicit[1] !== undefined) {
    return { handoffId: safeDecode(explicit[1]), decision: "approved" };
  }
  const legacy = /^\/api\/handoffs\/([^/]+)\/(approve|reject)$/.exec(pathname);
  if (legacy === null || legacy[1] === undefined || legacy[2] === undefined) {
    return undefined;
  }
  return {
    handoffId: safeDecode(legacy[1]),
    decision: legacy[2] === "approve" ? "approved" : "rejected",
  };
}

interface DecisionAttempt {
  readonly decision: "approved" | "rejected";
  readonly message: string;
}

type DecisionAttemptResult =
  | { readonly ok: true; readonly outcome: DecisionAttempt }
  | { readonly ok: false; readonly status: number; readonly message: string };

function attemptDecision(
  deps: HttpDeps,
  parsed: { handoffId: string; decision: "approved" | "rejected" },
  fields: Record<string, string>,
  explicitPath: boolean,
  principal: Principal,
): DecisionAttemptResult {
  const { tr } = httpLocale(deps.settings);
  const explicitDecision = fields.decision;
  if (explicitPath && explicitDecision !== "approved" && explicitDecision !== "rejected") {
    return {
      ok: false,
      status: 400,
      message: tr("errors.handoff.decisionMustBeApprovedOrRejected"),
    };
  }
  const decision: "approved" | "rejected" = explicitPath
    ? explicitDecision === "rejected"
      ? "rejected"
      : "approved"
    : parsed.decision;
  const reason = fields.reason?.trim();
  const approvalKind: ApprovalKind | undefined =
    fields.approval_kind === "reply"
      ? "reply"
      : fields.approval_kind === "dispatch"
        ? "dispatch"
        : undefined;

  const approvalId = pendingApprovalId(deps.db, parsed.handoffId, approvalKind);
  if (approvalId === undefined) {
    return { ok: false, status: 409, message: tr("errors.handoff.noPendingApproval") };
  }
  try {
    decideApproval(deps.db, approvalId, principal, decision, reason);
  } catch (error) {
    return {
      ok: false,
      status: 409,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const message =
    approvalKind === "reply"
      ? decision === "approved"
        ? tr("notices.handoff.replyApproved")
        : tr("notices.handoff.replyRejected")
      : decision === "approved"
        ? tr("notices.handoff.handoffApproved")
        : tr("notices.handoff.handoffRejected");
  return { ok: true, outcome: { decision, message } };
}

function spaDecision(
  deps: HttpDeps,
  request: HttpRequest,
  parsed: { handoffId: string; decision: "approved" | "rejected" },
): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const guard = guardSpaMutation(deps, request);
  if (!guard.ok) {
    return guard.response;
  }
  if (guard.principal.kind !== "human") {
    return json(403, { error: tr("errors.api.humanOnlyDecision") }, SPA_MUTATION_HEADERS);
  }
  const result = attemptDecision(deps, parsed, guard.fields, true, guard.principal);
  if (!result.ok) {
    return json(result.status, { error: result.message }, SPA_MUTATION_HEADERS);
  }
  return json(200, { ok: true, decision: result.outcome.decision }, SPA_MUTATION_HEADERS);
}

function routeDecision(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const parsed = decisionFor(request.method, request.path);
  if (parsed === undefined) {
    return json(404, { error: tr("errors.api.notFound") });
  }
  if (isSpaMutation(request) && request.path.endsWith("/decision")) {
    return spaDecision(deps, request, parsed);
  }
  const fields = parseForm(request.body);
  const browser = wantsHtml(request);
  const principal = principalFrom(deps, request);
  const returnTo = safeLocalPath(fields.return_to, browser ? "/handoffs" : "/");

  if (principal === undefined) {
    return browser
      ? loginRedirectTo(returnTo)
      : json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    if (browser) {
      return redirectWithNotice(returnTo, tr("notices.handoff.onlyHumanDecision"), "error");
    }
    return json(403, { error: tr("errors.api.humanOnlyDecision") });
  }

  const result = attemptDecision(
    deps,
    parsed,
    fields,
    request.path.endsWith("/decision"),
    principal,
  );
  if (!result.ok) {
    return browser
      ? redirectWithNotice(returnTo, result.message, "error")
      : json(result.status, { error: result.message });
  }
  return browser
    ? redirectWithNotice(returnTo, result.outcome.message, "success")
    : redirect(returnTo);
}

function routeMutation(
  deps: HttpDeps,
  request: HttpRequest,
  action: (fields: Record<string, string>) => HttpResponse,
): HttpResponse {
  const fields = parseForm(request.body);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    if (!wantsHtml(request)) {
      return json(401, { error: httpLocale(deps.settings).tr("errors.api.signInRequired") });
    }
    const fallback = request.path === "/api/projects" ? "/projects" : "/";
    return loginRedirectTo(safeLocalPath(fields.return_to, fallback));
  }
  return action(fields);
}

const SPA_MUTATION_HEADERS = { "cache-control": "no-store" };

/** The SPA asks for JSON explicitly; `Accept` alone keeps the legacy redirect behavior. */
function isSpaMutation(request: HttpRequest): boolean {
  return request.headers["x-hanse-client"] === "spa";
}

/** `Content-Type` media type only; parameters such as `charset` are ignored. */
function isFormEncoded(request: HttpRequest): boolean {
  const contentType = request.headers["content-type"] ?? "";
  return contentType.split(";")[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded";
}

/** An absent `Origin` is allowed; a present one must parse and match the request host exactly. */
export function isSameOrigin(request: HttpRequest): boolean {
  const origin = request.origin ?? request.headers.origin;
  if (origin === undefined) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = request.host ?? request.headers.host;
  return host !== undefined && parsed.host.toLowerCase() === host.toLowerCase();
}

type SpaMutationGuard =
  | { readonly ok: true; readonly fields: Record<string, string>; readonly principal: Principal }
  | { readonly ok: false; readonly response: HttpResponse };

/** Shared SPA mutation gate: form-encoded body, same-origin, then authentication. */
function guardSpaMutation(deps: HttpDeps, request: HttpRequest): SpaMutationGuard {
  const { tr } = httpLocale(deps.settings);
  if (!isFormEncoded(request)) {
    return {
      ok: false,
      response: json(
        415,
        { error: tr("errors.api.unsupportedContentType"), code: "content_type" },
        SPA_MUTATION_HEADERS,
      ),
    };
  }
  if (!isSameOrigin(request)) {
    return {
      ok: false,
      response: json(
        403,
        { error: tr("errors.api.crossSiteRejected"), code: "origin" },
        SPA_MUTATION_HEADERS,
      ),
    };
  }
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return {
      ok: false,
      response: json(401, { error: tr("errors.api.signInRequired") }, SPA_MUTATION_HEADERS),
    };
  }
  const versionFailure = requireUiVersion(request);
  if (versionFailure !== undefined) {
    return { ok: false, response: versionFailure };
  }
  return { ok: true, fields: parseForm(request.body), principal };
}

function spaProjectCreate(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const guard = guardSpaMutation(deps, request);
  if (!guard.ok) {
    return guard.response;
  }
  const fields = guard.fields;
  const name = (fields.name ?? "").trim();
  if (name.length === 0) {
    return json(400, { error: tr("errors.api.projectNameRequired") }, SPA_MUTATION_HEADERS);
  }
  try {
    const project = createProject(provisioningDeps(deps), { name });
    return json(200, { ok: true, project }, SPA_MUTATION_HEADERS);
  } catch (error) {
    if (error instanceof ProvisioningError) {
      if (error.code === "deletion_in_progress") {
        return json(
          409,
          {
            error: tr("errors.api.deletionInProgressLocation"),
            code: "deletion_in_progress",
          },
          SPA_MUTATION_HEADERS,
        );
      }
      const message =
        error.code === "project_exists" ? tr("errors.api.projectExists") : error.message;
      return json(error.status, { error: message, code: error.code }, SPA_MUTATION_HEADERS);
    }
    throw error;
  }
}

function spaAddApplication(deps: HttpDeps, request: HttpRequest, projectId: string): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const guard = guardSpaMutation(deps, request);
  if (!guard.ok) {
    return guard.response;
  }
  const fields = guard.fields;
  const project = deps.getProjects().find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return json(400, { error: tr("errors.api.projectNotFoundSentence") }, SPA_MUTATION_HEADERS);
  }
  const name = (fields.name ?? "").trim();
  if (name.length === 0) {
    return json(400, { error: tr("errors.api.applicationNameRequired") }, SPA_MUTATION_HEADERS);
  }
  const projectRow = deps.db
    .prepare("SELECT deleting FROM projects WHERE id = ?")
    .get(project.id) as { deleting: number } | undefined;
  if (project.deleting === true || projectRow?.deleting === 1) {
    return json(
      409,
      {
        error: tr("errors.api.deletionIncompleteProject"),
        code: "deletion_incomplete",
      },
      SPA_MUTATION_HEADERS,
    );
  }
  try {
    const app = addApplication(provisioningDeps(deps), {
      projectId: project.id,
      name,
      ...((fields.path ?? "").trim().length === 0 ? {} : { path: (fields.path ?? "").trim() }),
      ...((fields.remote ?? "").trim().length === 0
        ? {}
        : { remote: (fields.remote ?? "").trim() }),
    });
    return json(200, { ok: true, app }, SPA_MUTATION_HEADERS);
  } catch (error) {
    if (error instanceof ProvisioningError) {
      if (error.code === "deletion_in_progress") {
        return json(
          409,
          {
            error: tr("errors.api.deletionInProgressApplication"),
            code: "deletion_in_progress",
          },
          SPA_MUTATION_HEADERS,
        );
      }
      if (error.status === 400 && error.configCode !== undefined) {
        return json(400, { error: error.message, code: error.configCode }, SPA_MUTATION_HEADERS);
      }
      return json(error.status, { error: error.message, code: error.code }, SPA_MUTATION_HEADERS);
    }
    throw error;
  }
}

function spaHandoffCreate(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const { tr } = httpLocale(deps.settings);
  const guard = guardSpaMutation(deps, request);
  if (!guard.ok) {
    return guard.response;
  }
  const fields = guard.fields;
  const candidates = deps.getProjects();
  const requested = fields.project;
  const project =
    requested === undefined || requested.length === 0
      ? candidates[0]
      : candidates.find((candidate) => candidate.id === requested);
  if (project === undefined) {
    return json(400, { error: tr("errors.api.projectNotFoundSentence") }, SPA_MUTATION_HEADERS);
  }
  const summary = fields.summary?.trim() ?? "";
  if (summary.length === 0) {
    return json(
      400,
      { error: tr("errors.api.summaryRequired"), code: "summary_required" },
      SPA_MUTATION_HEADERS,
    );
  }
  try {
    const result = project.service.requestSiblingChange({
      fromAppKey: fields.from ?? "",
      toAppKey: fields.to ?? "",
      summary,
      spec: fields.spec ?? "",
      requiresApproval: fields.requires_approval === "1",
      origin: "operator",
    });
    const handoff = getHandoff(deps.db, result.handoffId);
    if (result.status === "denied") {
      return json(
        403,
        {
          ok: false,
          error: tr("errors.api.handoffDenied"),
          code: "handoff_denied",
          status: "denied",
        },
        SPA_MUTATION_HEADERS,
      );
    }
    if (result.status === "existing") {
      return json(
        409,
        {
          ok: false,
          error: tr("errors.api.handoffExists"),
          code: "handoff_exists",
          handoffId: result.handoffId,
          status: "existing",
          state: result.state,
          ...(handoff === undefined ? {} : { handoff }),
        },
        SPA_MUTATION_HEADERS,
      );
    }
    const status = result.status === "queued" ? 201 : 202;
    return json(
      status,
      {
        ok: true,
        handoffId: result.handoffId,
        status: result.status,
        state: result.state,
        ...(handoff === undefined ? {} : { handoff }),
      },
      SPA_MUTATION_HEADERS,
    );
  } catch (error) {
    return json(
      400,
      { error: error instanceof Error ? error.message : String(error) },
      SPA_MUTATION_HEADERS,
    );
  }
}

function routeRuntimeStatus(deps: HttpDeps, request: HttpRequest): HttpResponse | undefined {
  const match = /^\/api\/apps\/([^/]+)\/runtime$/.exec(request.path);
  if (match === null || request.method !== "GET") {
    return undefined;
  }
  const { tr } = httpLocale(deps.settings);
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return json(401, { error: tr("errors.api.signInRequired") });
  }
  if (principal.kind !== "human") {
    return json(403, { error: tr("errors.api.humanOnlyRuntimeStatus") });
  }
  const appKey = safeDecode(match[1] ?? "");
  const projectId = request.query?.project;
  if (projectId === undefined || projectId.length === 0) {
    return json(400, { error: tr("errors.api.projectQueryRequired") });
  }
  const project = deps.getProjects().find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return json(404, { error: tr("errors.api.projectNotFound") });
  }
  const app = deps.db
    .prepare("SELECT id FROM apps WHERE project_id = ? AND app_key = ?")
    .get(project.id, appKey) as { id: string } | undefined;
  if (app === undefined) {
    return json(404, { error: tr("errors.api.applicationNotFound") });
  }
  const row = deps.db
    .prepare(
      `SELECT endpoint, state, runtime_state AS runtimeState, spec_hash AS specHash,
              container_id AS containerId, container_name AS containerName,
              image_ref AS imageRef, started_at AS startedAt, updated_at AS updatedAt
       FROM instances WHERE app_id = ?`,
    )
    .get(app.id) as
    | {
        endpoint: string | null;
        state: string;
        runtimeState: string | null;
        specHash: string | null;
        containerId: string | null;
        containerName: string | null;
        imageRef: string | null;
        startedAt: string | null;
        updatedAt: string | null;
      }
    | undefined;
  const storedState = row?.runtimeState ?? row?.state ?? "stopped";
  const process = readProcessSnapshot(deps.db, app.id);
  return json(200, {
    appId: app.id,
    state: storedState === "failed" ? "error" : storedState,
    endpoint: row?.endpoint ?? null,
    specHash: row?.specHash ?? null,
    containerId: row?.containerId ?? null,
    containerName: row?.containerName ?? null,
    imageRef: row?.imageRef ?? null,
    startedAt: row?.startedAt ?? null,
    updatedAt: row?.updatedAt ?? null,
    restarting: deps.manager?.isRestarting?.(app.id) ?? false,
    process: {
      attemptId: process.attemptId,
      phase: process.phase,
      startedAt: process.startedAt,
      updatedAt: process.updatedAt,
      error: process.error,
      lastEventId: process.lastEventId,
    },
  });
}

export function provisioningDeps(deps: HttpDeps): {
  db: HttpDeps["db"];
  workspaceRoot: string;
  deletion?: ProvisioningDeletionGuard;
  resolveGitAuth?: (projectId: string) => ReturnType<SettingsService["projectGitAuth"]>;
} {
  const settings = deps.settings;
  return {
    db: deps.db,
    workspaceRoot: deps.workspaceRoot,
    ...(deps.deletion === undefined ? {} : { deletion: deps.deletion }),
    ...(settings === undefined
      ? {}
      : { resolveGitAuth: (projectId: string) => settings.projectGitAuth(projectId) }),
  };
}

function route(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const { tr, preferences } = httpLocale(deps.settings);
  const assetResponse = asset(request, tr);
  if (assetResponse !== undefined) {
    return assetResponse;
  }
  if (request.path.startsWith("/assets/")) {
    return json(404, { error: tr("errors.api.notFound") });
  }

  const presentedAgentToken = agentTokenFor(request);
  if (
    presentedAgentToken !== undefined &&
    verifyAgentToken(deps.db, presentedAgentToken) !== undefined
  ) {
    return json(403, { error: tr("errors.api.agentTokenForbidden") });
  }

  if (request.method === "GET" && request.path === "/healthz") {
    return json(200, { status: "ok" });
  }

  if (request.method === "GET" && request.path === "/readyz") {
    const headers = { "cache-control": "no-store" };
    const drain = deps.drain;
    const startedAt = drain?.startedAt ?? new Date().toISOString();
    const shutdownAt = drain?.shutdownAt ?? null;
    const uptime = Math.max(0, (Date.now() - Date.parse(startedAt)) / 1000);
    const base = {
      version: VERSION,
      draining: drain?.isDraining() ?? false,
      startedAt,
      shutdownAt,
      uptime,
      inFlightHttp: drain?.inFlightHttp ?? 0,
    };
    let schemaVersion: number | null;
    try {
      const row = deps.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
        | { version: number | null }
        | undefined;
      schemaVersion = row?.version ?? null;
    } catch {
      return json(
        503,
        {
          ...base,
          status: "error",
          error: "database_unavailable",
          dbReady: false,
          migrationPending: false,
        },
        headers,
      );
    }
    const revision = process.env.HANSE_REVISION?.trim();
    const targetSchema = MIGRATIONS.at(-1)?.version ?? 0;
    const shuttingDown = drain?.isShuttingDown() ?? false;
    return json(
      shuttingDown ? 503 : 200,
      {
        ...base,
        status: shuttingDown ? "shutting_down" : "ok",
        revision: revision === undefined || revision.length === 0 ? "unknown" : revision,
        schemaVersion,
        dbReady: true,
        migrationPending: schemaVersion !== null && schemaVersion < targetSchema,
        deploying: deps.deploymentLock?.isActive() ?? false,
        inFlightLifecycle: deps.lifecycleActivity?.count ?? 0,
      },
      headers,
    );
  }

  if (request.method === "POST" && request.path === "/login") {
    const headers = { allow: "GET, HEAD" };
    if (wantsHtml(request)) {
      return staticErrorResponse({
        status: 405,
        titleKey: "static.signInChangedTitle",
        messageKey: "static.signInChangedMessage",
        action: { href: "/login", labelKey: "static.openSignIn" },
        headers,
        preferences,
      });
    }
    return json(405, { error: tr("errors.api.methodNotAllowedTitle") }, headers);
  }

  if (request.method === "POST" && request.path === "/logout") {
    return redirect("/login", {
      "set-cookie": "hanse_token=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
    });
  }

  if (request.method === "POST" && request.path === "/api/session") {
    return sessionLogin(deps, request);
  }

  if (request.method === "GET" && request.path === "/api/projects") {
    const projects = projectViews(deps)
      .filter((project) => project.builtin !== true)
      .map((project) => {
        const { handoffGrants: _handoffGrants, inboundHandoffGrants: _inbound, ...rest } = project;
        return {
          ...rest,
          handoffs: project.handoffs
            .filter(
              (handoff) =>
                handoff.projectId === project.id &&
                (handoff.targetProjectId ?? handoff.projectId) === project.id,
            )
            .map((handoff) => publicHandoffProjection(deps.db, handoff)),
        };
      });
    return json(200, { projects });
  }
  if (request.method === "GET" && request.path === "/api/handoffs") {
    const principal = principalFrom(deps, request);
    if (principal === undefined) {
      return json(401, { error: tr("errors.api.signInRequired") });
    }
    if (principal.kind !== "human") {
      return json(403, { error: tr("errors.api.humanOnlyListHandoffs") });
    }
    const site = buildSite(deps);
    return json(200, {
      handoffs: allHandoffs(site).map((handoff) => humanHandoffProjection(deps.db, handoff)),
    });
  }

  if (request.method === "POST" && decisionFor(request.method, request.path) !== undefined) {
    return routeDecision(deps, request);
  }

  if (request.method === "POST" && request.path === "/api/handoffs") {
    if (isSpaMutation(request)) {
      return spaHandoffCreate(deps, request);
    }
    return routeMutation(deps, request, (fields) => {
      const browser = wantsHtml(request);
      const returnTo = safeLocalPath(fields.return_to, "/");
      const candidates = deps.getProjects();
      const requested = fields.project;
      const project =
        requested === undefined || requested.length === 0
          ? candidates[0]
          : candidates.find((candidate) => candidate.id === requested);
      if (project === undefined) {
        return browserError(request, "/projects", tr("errors.api.projectNotFoundSentence"));
      }
      const summary = fields.summary?.trim() ?? "";
      if (browser && summary.length === 0) {
        return redirectWithNotice(returnTo, tr("errors.api.summaryRequired"), "error");
      }
      try {
        const result = project.service.requestSiblingChange({
          fromAppKey: fields.from ?? "",
          toAppKey: fields.to ?? "",
          summary: summary.length === 0 ? tr("notices.handoff.noSummary") : summary,
          spec: fields.spec ?? "",
          requiresApproval: fields.requires_approval === "1",
          origin: "operator",
        });
        if (!browser) {
          return redirect("/");
        }
        if (result.status === "denied") {
          return redirectWithNotice(returnTo, tr("errors.api.handoffDenied"), "error");
        }
        return redirectWithNotice(
          returnTo,
          result.status === "existing"
            ? tr("errors.api.handoffExists")
            : result.status === "awaiting_approval"
              ? tr("notices.handoff.createdAwaitingApproval")
              : tr("notices.handoff.created"),
          "success",
        );
      } catch (error) {
        return browserError(
          request,
          returnTo,
          error instanceof Error ? error.message : String(error),
        );
      }
    });
  }

  const runtimeStatus = routeRuntimeStatus(deps, request);
  if (runtimeStatus !== undefined) {
    return runtimeStatus;
  }

  if (request.method === "POST" && request.path === "/api/projects") {
    if (isSpaMutation(request)) {
      return spaProjectCreate(deps, request);
    }
    return routeMutation(deps, request, (fields) => {
      const browser = wantsHtml(request);
      const name = (fields.name ?? "").trim();
      if (name.length === 0) {
        return browserError(request, "/projects", tr("errors.api.projectNameRequired"));
      }
      try {
        const project = createProject(provisioningDeps(deps), { name });
        return browser
          ? redirectWithNotice(`/projects/${project.id}`, tr("notices.project.created"), "success")
          : redirect("/");
      } catch (error) {
        if (error instanceof ProvisioningError) {
          if (error.code === "deletion_in_progress") {
            return deletionConflict(
              request,
              "/projects",
              tr("errors.api.deletionInProgressLocation"),
              "deletion_in_progress",
            );
          }
          const message =
            error.code === "project_exists" ? tr("errors.api.projectExists") : error.message;
          if (!browser) {
            return json(error.status, { error: message, code: error.code });
          }
          return browserError(request, "/projects", message);
        }
        throw error;
      }
    });
  }

  const addAppMatch = /^\/api\/projects\/([^/]+)\/apps$/.exec(request.path);
  if (request.method === "POST" && addAppMatch !== null) {
    if (isSpaMutation(request)) {
      return spaAddApplication(deps, request, safeDecode(addAppMatch[1] ?? ""));
    }
    return routeMutation(deps, request, (fields) => {
      const browser = wantsHtml(request);
      const projectId = safeDecode(addAppMatch[1] ?? "");
      const returnTo = safeLocalPath(fields.return_to, `/projects/${projectId}`);
      const project = deps.getProjects().find((candidate) => candidate.id === projectId);
      if (project === undefined) {
        return browserError(request, "/projects", tr("errors.api.projectNotFoundSentence"));
      }
      const name = (fields.name ?? "").trim();
      if (name.length === 0) {
        return browserError(request, returnTo, tr("errors.api.applicationNameRequired"));
      }
      const projectRow = deps.db
        .prepare("SELECT deleting FROM projects WHERE id = ?")
        .get(project.id) as { deleting: number } | undefined;
      if (project.deleting === true || projectRow?.deleting === 1) {
        return deletionConflict(
          request,
          returnTo,
          tr("errors.api.deletionIncompleteProject"),
          "deletion_incomplete",
        );
      }
      try {
        addApplication(provisioningDeps(deps), {
          projectId: project.id,
          name,
          ...((fields.path ?? "").trim().length === 0 ? {} : { path: (fields.path ?? "").trim() }),
          ...((fields.remote ?? "").trim().length === 0
            ? {}
            : { remote: (fields.remote ?? "").trim() }),
        });
        return browser
          ? redirectWithNotice(returnTo, tr("notices.application.added"), "success")
          : redirect("/");
      } catch (error) {
        if (error instanceof ProvisioningError) {
          if (error.code === "deletion_in_progress") {
            return deletionConflict(
              request,
              returnTo,
              tr("errors.api.deletionInProgressApplication"),
              "deletion_in_progress",
            );
          }
          if (!browser) {
            if (error.status === 400 && error.configCode !== undefined) {
              return json(400, { error: error.message, code: error.configCode });
            }
            return json(error.status, { error: error.message, code: error.code });
          }
          const message =
            error.code === "clone_failed"
              ? tr("errors.api.addApplicationFailed", { message: error.message })
              : error.code === "invalid_manifest" ||
                  error.code === "project_manifest_missing" ||
                  error.code === "io_error"
                ? tr("errors.api.updateManifestFailed", { message: error.message })
                : error.message;
          return redirectWithNotice(returnTo, message, "error");
        }
        throw error;
      }
    });
  }

  if (isApiPath(request.path)) {
    return json(404, { error: tr("errors.api.notFound") });
  }

  if (request.method === "GET") {
    const human = humanFrom(deps, request);
    if (human === undefined) {
      return loginRedirect(request);
    }
    if (!isHtmlPageRequest(request)) {
      return json(404, { error: tr("errors.api.notFound") });
    }
    return staticErrorResponse({
      status: 404,
      titleKey: "static.notFound",
      messageKey: "static.nothingMoored",
      action: { href: "/", labelKey: "static.openOverview" },
      preferences,
    });
  }

  return json(404, { error: tr("errors.api.notFound") });
}

export function handleRequest(deps: HttpDeps, request: HttpRequest): HttpResponse {
  const blocked = drainingResponse(deps, request);
  if (blocked !== undefined) {
    return blocked;
  }
  return route(deps, request);
}
