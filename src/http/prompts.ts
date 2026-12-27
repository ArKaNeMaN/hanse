import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { createEventAttachmentResolver } from "../attachments/projection.js";
import { appStreams } from "../attachments/streams.js";
import { createHandoffEventResolver } from "../coordinator/handoff-messages.js";
import {
  deleteSavedPermission,
  listPermissions,
  listPermissionsV2,
  listQuestions,
  listQuestionsV2,
  listSavedPermissions,
  listTodos,
  type OpencodePermissionReply,
  rejectQuestion,
  rejectQuestionV2,
  replyPermission,
  replyPermissionV2,
  replyQuestion,
  replyQuestionV2,
  OpencodeHttpError as UpstreamError,
} from "../opencode/client.js";
import { authorizationFor } from "../opencode/endpoint-auth.js";
import {
  APP_STREAM_MAX_FRAME_BYTES,
  createEventStream,
  type HanseEvent,
} from "../opencode/events.js";
import { DeletionPendingError } from "../opencode/manager.js";
import {
  MAX_FEEDBACK_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  MAX_QUESTIONS,
  type NormalizedPermissionRequest,
  type NormalizedQuestion,
  type NormalizedQuestionRequest,
  normalizePermissionList,
  normalizeQuestionList,
  normalizeSavedPermissions,
  normalizeTodos,
  type PromptSource,
} from "../opencode/prompts.js";
import { agentMediaServiceFor } from "./agent-media.js";
import { appDir, type FoundApp, findApp, toManagedApp } from "./apps.js";
import { principalFrom } from "./auth.js";
import { agentStoppedResponse } from "./chat.js";
import { registerSseDrain } from "./deploy.js";
import { httpTranslator, lifecycleErrorResponse, type ServerTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";

const MAX_ANSWER_BYTES = 32 * 1024;
const DEFAULT_HEARTBEAT_MS = 15_000;

type RouteKind =
  | "prompts"
  | "question-reply"
  | "question-reject"
  | "permission-reply"
  | "saved-permissions"
  | "saved-permission"
  | "todo";

interface RouteMatch {
  kind: RouteKind;
  method: "GET" | "POST" | "DELETE";
  appKey: string;
  id?: string;
}

const ROUTES: Array<{ pattern: RegExp; kind: RouteKind; method: RouteMatch["method"] }> = [
  { pattern: /^\/api\/apps\/([^/]+)\/prompts$/, kind: "prompts", method: "GET" },
  {
    pattern: /^\/api\/apps\/([^/]+)\/questions\/([^/]+)\/reply$/,
    kind: "question-reply",
    method: "POST",
  },
  {
    pattern: /^\/api\/apps\/([^/]+)\/questions\/([^/]+)\/reject$/,
    kind: "question-reject",
    method: "POST",
  },
  {
    pattern: /^\/api\/apps\/([^/]+)\/permissions\/([^/]+)\/reply$/,
    kind: "permission-reply",
    method: "POST",
  },
  {
    pattern: /^\/api\/apps\/([^/]+)\/permissions\/saved$/,
    kind: "saved-permissions",
    method: "GET",
  },
  {
    pattern: /^\/api\/apps\/([^/]+)\/permissions\/saved\/([^/]+)$/,
    kind: "saved-permission",
    method: "DELETE",
  },
  {
    pattern: /^\/api\/apps\/([^/]+)\/sessions\/([^/]+)\/todo$/,
    kind: "todo",
    method: "GET",
  },
];

function json(status: number, value: unknown): HttpResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

function errorResponse(status: number, message: string, code?: string): HttpResponse {
  return json(status, code === undefined ? { error: message } : { error: message, code });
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

function routeFor(pathname: string): RouteMatch | undefined {
  for (const route of ROUTES) {
    const match = route.pattern.exec(pathname);
    if (match === null) {
      continue;
    }
    return {
      kind: route.kind,
      method: route.method,
      appKey: safeDecode(match[1] ?? ""),
      ...(match[2] === undefined ? {} : { id: safeDecode(match[2]) }),
    };
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function sourceFrom(value: unknown): PromptSource | undefined {
  return value === "v1" || value === "v2" ? value : undefined;
}

function isJsonContentType(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const [type] = value.split(";");
  return type?.trim().toLowerCase() === "application/json";
}

type ParsedBody =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: HttpResponse };

function parseBody(request: HttpRequest, tr: ServerTranslator): ParsedBody {
  if (!isJsonContentType(request.headers["content-type"])) {
    return {
      ok: false,
      response: errorResponse(415, tr("errors.git.contentTypeJson")),
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(request.body ?? "");
  } catch {
    return { ok: false, response: errorResponse(400, tr("errors.skillSources.bodyValidJson")) };
  }
  const body = asRecord(value);
  if (body === undefined) {
    return { ok: false, response: errorResponse(400, tr("errors.api.bodyMustBeObject")) };
  }
  return { ok: true, body };
}

function startFailureMessage(error: unknown, tr: ServerTranslator): string {
  return tr("errors.api.agentFailedToStartDetail", {
    message: error instanceof Error ? error.message : String(error),
  });
}

function startFailure(error: unknown, tr: ServerTranslator): HttpResponse {
  if (error instanceof DeletionPendingError) {
    return errorResponse(409, error.message, error.code);
  }
  const mapped = lifecycleErrorResponse(error, tr);
  if (mapped !== undefined) {
    return mapped;
  }
  return errorResponse(502, startFailureMessage(error, tr));
}

function promptFailure(error: unknown, tr: ServerTranslator): HttpResponse {
  if (error instanceof UpstreamError && error.status === 404) {
    return errorResponse(404, tr("errors.prompts.expired"), "prompt_expired");
  }
  return errorResponse(502, error instanceof Error ? error.message : String(error));
}

async function loadQuestions(
  endpoint: string,
  directory: string,
  source: PromptSource,
): Promise<NormalizedQuestionRequest[]> {
  const raw =
    source === "v1" ? await listQuestions(endpoint) : await listQuestionsV2(endpoint, directory);
  return normalizeQuestionList(raw, source).items;
}

async function locateQuestion(
  endpoint: string,
  directory: string,
  source: PromptSource,
  requestId: string,
): Promise<{ request?: NormalizedQuestionRequest; mismatch?: boolean }> {
  const items = await loadQuestions(endpoint, directory, source);
  const request = items.find((candidate) => candidate.id === requestId);
  if (request !== undefined) {
    return { request };
  }
  const otherSource: PromptSource = source === "v1" ? "v2" : "v1";
  const other = await loadQuestions(endpoint, directory, otherSource).catch(() => undefined);
  return other?.some((candidate) => candidate.id === requestId) === true ? { mismatch: true } : {};
}

async function loadPermissions(
  endpoint: string,
  directory: string,
  source: PromptSource,
): Promise<NormalizedPermissionRequest[]> {
  const raw =
    source === "v1"
      ? await listPermissions(endpoint)
      : await listPermissionsV2(endpoint, directory);
  return normalizePermissionList(raw, source).items;
}

async function locatePermission(
  endpoint: string,
  directory: string,
  source: PromptSource,
  requestId: string,
): Promise<{ request?: NormalizedPermissionRequest; mismatch?: boolean }> {
  const items = await loadPermissions(endpoint, directory, source);
  const request = items.find((candidate) => candidate.id === requestId);
  if (request !== undefined) {
    return { request };
  }
  const otherSource: PromptSource = source === "v1" ? "v2" : "v1";
  const other = await loadPermissions(endpoint, directory, otherSource).catch(() => undefined);
  return other?.some((candidate) => candidate.id === requestId) === true ? { mismatch: true } : {};
}

type AnswersCheck = { ok: true; answers: string[][] } | { ok: false; message: string };

export function parseAnswers(value: unknown, tr: ServerTranslator): AnswersCheck {
  if (!Array.isArray(value)) {
    return { ok: false, message: tr("errors.prompts.answersArray") };
  }
  if (value.length > MAX_QUESTIONS) {
    return {
      ok: false,
      message: tr("errors.prompts.answersMaxQuestions", { max: MAX_QUESTIONS }),
    };
  }
  const answers: string[][] = [];
  for (const answer of value) {
    if (!Array.isArray(answer)) {
      return { ok: false, message: tr("errors.prompts.answersArray") };
    }
    if (answer.length > MAX_LABELS) {
      return {
        ok: false,
        message: tr("errors.prompts.answerMaxLabels", { max: MAX_LABELS }),
      };
    }
    const labels: string[] = [];
    for (const label of answer) {
      if (typeof label !== "string") {
        return { ok: false, message: tr("errors.prompts.answerLabelsStrings") };
      }
      if (label.length > MAX_LABEL_LENGTH) {
        return {
          ok: false,
          message: tr("errors.prompts.answerLabelsMaxLength", { max: MAX_LABEL_LENGTH }),
        };
      }
      labels.push(label);
    }
    answers.push(labels);
  }
  if (Buffer.byteLength(JSON.stringify(answers), "utf8") > MAX_ANSWER_BYTES) {
    return {
      ok: false,
      message: tr("errors.prompts.answersMaxBytes", { max: MAX_ANSWER_BYTES }),
    };
  }
  return { ok: true, answers };
}

export function validateAnswers(
  answers: string[][],
  questions: NormalizedQuestion[],
  tr: ServerTranslator,
): { ok: true; answers: string[][] } | { ok: false; message: string } {
  if (answers.length !== questions.length) {
    return {
      ok: false,
      message: tr("errors.prompts.answersEntryPerQuestion", { count: questions.length }),
    };
  }
  const output: string[][] = [];
  for (const [index, rawLabels] of answers.entries()) {
    const question = questions[index];
    if (question === undefined) {
      return { ok: false, message: tr("errors.prompts.answersMismatch") };
    }
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const rawLabel of rawLabels) {
      const label = rawLabel.trim();
      if (label.length === 0) {
        return { ok: false, message: tr("errors.prompts.answerLabelsEmpty") };
      }
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
    if (labels.length > 0) {
      const optionLabels = new Set(question.options.map((option) => option.label));
      const hasCustom = labels.some((label) => !optionLabels.has(label));
      if (!question.custom && hasCustom) {
        return { ok: false, message: tr("errors.prompts.noCustomAnswer") };
      }
      if (!question.multiple && labels.length !== 1) {
        return { ok: false, message: tr("errors.prompts.singleAnswer") };
      }
    }
    output.push(labels);
  }
  return { ok: true, answers: output };
}

async function handleQuestionReply(
  request: HttpRequest,
  match: RouteMatch,
  found: FoundApp,
  endpoint: string,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  const parsed = parseBody(request, tr);
  if (!parsed.ok) {
    return parsed.response;
  }
  const source = sourceFrom(parsed.body.source);
  if (source === undefined) {
    return errorResponse(400, tr("errors.prompts.invalidSource"), "invalid_source");
  }
  const answers = parseAnswers(parsed.body.answers, tr);
  if (!answers.ok) {
    return errorResponse(400, answers.message, "invalid_answers");
  }
  const directory = appDir(found.project, found.app);
  try {
    const located = await locateQuestion(endpoint, directory, source, match.id ?? "");
    if (located.mismatch === true) {
      return errorResponse(400, tr("errors.prompts.sourceMismatch"), "invalid_source");
    }
    if (located.request === undefined) {
      return errorResponse(404, tr("errors.prompts.expired"), "prompt_expired");
    }
    const pending = located.request;
    if (pending.tooLarge) {
      return errorResponse(
        400,
        pending.tooLargeReason ?? tr("errors.prompts.tooLarge"),
        "invalid_answers",
      );
    }
    const validated = validateAnswers(answers.answers, pending.questions, tr);
    if (!validated.ok) {
      return errorResponse(400, validated.message, "invalid_answers");
    }
    if (source === "v1") {
      await replyQuestion(endpoint, pending.id, validated.answers);
    } else {
      await replyQuestionV2(endpoint, pending.sessionID, pending.id, validated.answers);
    }
    return json(200, { ok: true });
  } catch (error) {
    return promptFailure(error, tr);
  }
}

async function handleQuestionReject(
  request: HttpRequest,
  match: RouteMatch,
  found: FoundApp,
  endpoint: string,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  const parsed = parseBody(request, tr);
  if (!parsed.ok) {
    return parsed.response;
  }
  const source = sourceFrom(parsed.body.source);
  if (source === undefined) {
    return errorResponse(400, tr("errors.prompts.invalidSource"), "invalid_source");
  }
  const directory = appDir(found.project, found.app);
  try {
    const located = await locateQuestion(endpoint, directory, source, match.id ?? "");
    if (located.mismatch === true) {
      return errorResponse(400, tr("errors.prompts.sourceMismatch"), "invalid_source");
    }
    if (located.request === undefined) {
      return errorResponse(404, tr("errors.prompts.expired"), "prompt_expired");
    }
    const pending = located.request;
    if (source === "v1") {
      await rejectQuestion(endpoint, pending.id);
    } else {
      await rejectQuestionV2(endpoint, pending.sessionID, pending.id);
    }
    return json(200, { ok: true });
  } catch (error) {
    return promptFailure(error, tr);
  }
}

async function handlePermissionReply(
  request: HttpRequest,
  match: RouteMatch,
  found: FoundApp,
  endpoint: string,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  const parsed = parseBody(request, tr);
  if (!parsed.ok) {
    return parsed.response;
  }
  const source = sourceFrom(parsed.body.source);
  if (source === undefined) {
    return errorResponse(400, tr("errors.prompts.invalidSource"), "invalid_source");
  }
  const reply = parsed.body.reply;
  const validReply: OpencodePermissionReply | undefined =
    reply === "once" || reply === "always" || reply === "reject" ? reply : undefined;
  if (validReply === undefined) {
    return errorResponse(400, tr("errors.prompts.invalidReply"), "invalid_permission_reply");
  }
  const messageValue = parsed.body.message;
  if (messageValue !== undefined) {
    if (typeof messageValue !== "string") {
      return errorResponse(400, tr("errors.prompts.messageString"), "invalid_permission_reply");
    }
    if (messageValue.length > MAX_FEEDBACK_LENGTH) {
      return errorResponse(
        400,
        tr("errors.prompts.messageMaxLength", { max: MAX_FEEDBACK_LENGTH }),
        "invalid_permission_reply",
      );
    }
    if (validReply !== "reject") {
      return errorResponse(400, tr("errors.prompts.messageOnlyReject"), "invalid_permission_reply");
    }
  }
  const message = typeof messageValue === "string" ? messageValue : undefined;
  const directory = appDir(found.project, found.app);
  try {
    const located = await locatePermission(endpoint, directory, source, match.id ?? "");
    if (located.mismatch === true) {
      return errorResponse(400, tr("errors.prompts.sourceMismatch"), "invalid_source");
    }
    if (located.request === undefined) {
      return errorResponse(404, tr("errors.prompts.expired"), "prompt_expired");
    }
    const pending = located.request;
    if (source === "v1") {
      await replyPermission(endpoint, pending.id, validReply, message);
    } else {
      await replyPermissionV2(endpoint, pending.sessionID, pending.id, validReply, message);
    }
    return json(200, { ok: true });
  } catch (error) {
    return promptFailure(error, tr);
  }
}

export interface PendingPromptsApp {
  project: Pick<FoundApp["project"], "rootPath" | "workspaceRoot">;
  app: Pick<FoundApp["app"], "id" | "path">;
}

export interface PendingPromptsRead {
  questions: NormalizedQuestionRequest[];
  permissions: NormalizedPermissionRequest[];
  truncated: boolean;
  failed: number;
  warnings: string[];
}

export async function readPendingPrompts(
  found: PendingPromptsApp,
  endpoint: string,
  options: {
    shouldSuppressQuestion?: (appId: string, sessionId: string) => Promise<boolean>;
    timeoutMs?: number;
    tr?: ServerTranslator;
  } = {},
): Promise<PendingPromptsRead> {
  const tr = options.tr ?? httpTranslator();
  const directory = appDir(found.project, found.app);
  const requestOptions =
    options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs };
  const results = await Promise.allSettled([
    listQuestions(endpoint, requestOptions),
    listPermissions(endpoint, requestOptions),
    listQuestionsV2(endpoint, directory, requestOptions),
    listPermissionsV2(endpoint, directory, requestOptions),
  ]);
  const [v1Questions, v1Permissions, v2Questions, v2Permissions] = results;
  const questions: NormalizedQuestionRequest[] = [];
  const permissions: NormalizedPermissionRequest[] = [];
  const warnings: string[] = [];
  let truncated = false;
  let failed = 0;

  if (v1Questions.status === "fulfilled") {
    const list = normalizeQuestionList(v1Questions.value, "v1");
    questions.push(...list.items);
    truncated = truncated || list.truncated;
  } else {
    failed += 1;
    warnings.push(tr("errors.prompts.v1QuestionsUnavailable"));
  }
  if (v1Permissions.status === "fulfilled") {
    const list = normalizePermissionList(v1Permissions.value, "v1");
    permissions.push(...list.items);
    truncated = truncated || list.truncated;
  } else {
    failed += 1;
    warnings.push(tr("errors.prompts.v1PermissionsUnavailable"));
  }
  if (v2Questions.status === "fulfilled") {
    const list = normalizeQuestionList(v2Questions.value, "v2");
    questions.push(...list.items);
    truncated = truncated || list.truncated;
  } else {
    failed += 1;
    warnings.push(tr("errors.prompts.v2QuestionsUnavailable"));
  }
  if (v2Permissions.status === "fulfilled") {
    const list = normalizePermissionList(v2Permissions.value, "v2");
    permissions.push(...list.items);
    truncated = truncated || list.truncated;
  } else {
    failed += 1;
    warnings.push(tr("errors.prompts.v2PermissionsUnavailable"));
  }

  if (options.shouldSuppressQuestion !== undefined) {
    const shouldSuppressQuestion = options.shouldSuppressQuestion;
    const kept: NormalizedQuestionRequest[] = [];
    for (const item of questions) {
      if (await shouldSuppressQuestion(found.app.id, item.sessionID)) continue;
      kept.push(item);
    }
    questions.splice(0, questions.length, ...kept);
  }
  return { questions, permissions, truncated, failed, warnings };
}

async function handlePromptsList(
  deps: HttpDeps,
  found: FoundApp,
  endpoint: string,
  tr: ServerTranslator,
): Promise<HttpResponse> {
  const dispatcher = deps.dispatcher;
  const read = await readPendingPrompts(found, endpoint, {
    tr,
    ...(dispatcher === undefined
      ? {}
      : {
          shouldSuppressQuestion: (appId: string, sessionId: string) =>
            dispatcher.shouldSuppressQuestion(appId, sessionId),
        }),
  });
  if (read.failed === 4) {
    return errorResponse(502, tr("errors.prompts.sourcesUnavailable"), "prompts_unavailable");
  }
  const warnings = [...read.warnings, ...(deps.manager?.policyWarnings(found.app.id) ?? [])];
  const visibleWarnings = warnings.filter(
    (warning) => !warning.trim().startsWith("policy_unverified:"),
  );
  return json(200, {
    questions: read.questions,
    permissions: read.permissions,
    truncated: read.truncated,
    ...(visibleWarnings.length === 0 ? {} : { warnings: visibleWarnings }),
  });
}

/** Handle the human-only prompt, Todo, and saved-permission routes for one app. */
export async function handlePrompts(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const tr = httpTranslator(deps.settings);
  const match = routeFor(request.path);
  if (match === undefined) {
    return errorResponse(404, tr("errors.api.notFound"));
  }
  if (request.method !== match.method) {
    return errorResponse(405, tr("errors.api.methodNotAllowed"));
  }
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    return errorResponse(401, tr("errors.api.signInRequired"));
  }
  if (principal.kind !== "human") {
    return errorResponse(403, tr("errors.prompts.humanOnly"));
  }
  if (deps.manager === undefined) {
    return errorResponse(503, tr("errors.settings.agentRuntimeNotConfigured"));
  }
  const found = findApp(deps, projectParam(request), match.appKey);
  if (found === undefined) {
    return errorResponse(404, tr("errors.api.unknownApplication", { appKey: match.appKey }));
  }
  if (found.app.deleting || found.project.deleting) {
    return errorResponse(409, tr("errors.api.applicationDeletionPending"), "deletion_pending");
  }

  let endpoint: string;
  const readKind =
    match.kind === "prompts" || match.kind === "saved-permissions" || match.kind === "todo";
  if (readKind) {
    // Reads never start a stopped app; mutation kinds below keep the explicit start path.
    const attached = deps.manager.endpointFor?.(found.app.id);
    if (attached === undefined) return agentStoppedResponse(tr);
    endpoint = attached;
  } else {
    try {
      endpoint = await deps.manager.ensure(toManagedApp(found), {
        origin: "system",
        reason: "prompt",
      });
    } catch (error) {
      return startFailure(error, tr);
    }
  }

  switch (match.kind) {
    case "prompts":
      return handlePromptsList(deps, found, endpoint, tr);
    case "question-reply": {
      const response = await handleQuestionReply(request, match, found, endpoint, tr);
      if (response.status === 200) deps.manager.noteActivity?.(found.app.id, "answer");
      return response;
    }
    case "question-reject": {
      const response = await handleQuestionReject(request, match, found, endpoint, tr);
      if (response.status === 200) deps.manager.noteActivity?.(found.app.id, "answer");
      return response;
    }
    case "permission-reply": {
      const response = await handlePermissionReply(request, match, found, endpoint, tr);
      if (response.status === 200) deps.manager.noteActivity?.(found.app.id, "answer");
      return response;
    }
    case "saved-permissions":
      try {
        return json(200, {
          permissions: normalizeSavedPermissions(await listSavedPermissions(endpoint)),
        });
      } catch (error) {
        return errorResponse(502, error instanceof Error ? error.message : String(error));
      }
    case "saved-permission":
      try {
        await deleteSavedPermission(endpoint, match.id ?? "");
        return json(200, { ok: true });
      } catch (error) {
        return errorResponse(502, error instanceof Error ? error.message : String(error));
      }
    case "todo":
      try {
        const sessionId = match.id ?? "";
        return json(200, normalizeTodos(await listTodos(endpoint, sessionId)));
      } catch (error) {
        if (error instanceof UpstreamError && error.status === 404) {
          return errorResponse(404, tr("errors.api.sessionNotFound"), "session_not_found");
        }
        return errorResponse(502, error instanceof Error ? error.message : String(error));
      }
  }
}

function writeJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.destroyed || response.writableEnded) {
    return;
  }
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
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

/**
 * Stream the typed app-scoped event feed. The caller owns the raw response and must not have sent
 * headers; this function writes them once the upstream reader is attached.
 */
export async function streamAppEvents(
  deps: HttpDeps,
  request: HttpRequest,
  response: ServerResponse,
): Promise<void> {
  const tr = httpTranslator(deps.settings);
  const match = /^\/api\/apps\/([^/]+)\/events$/.exec(request.path);
  if (match === null) {
    writeJson(response, 404, { error: tr("errors.api.notFound") });
    return;
  }
  if (request.method !== "GET") {
    writeJson(response, 405, { error: tr("errors.api.methodNotAllowed") });
    return;
  }
  const principal = principalFrom(deps, request);
  if (principal === undefined) {
    writeJson(response, 401, { error: tr("errors.api.signInRequired") });
    return;
  }
  if (principal.kind !== "human") {
    writeJson(response, 403, { error: tr("errors.prompts.humanOnlyReadEvents") });
    return;
  }
  if (deps.manager === undefined) {
    writeJson(response, 503, { error: tr("errors.settings.agentRuntimeNotConfigured") });
    return;
  }
  const appKey = safeDecode(match[1] ?? "");
  const found = findApp(deps, projectParam(request), appKey);
  if (found === undefined) {
    writeJson(response, 404, { error: tr("errors.api.unknownApplication", { appKey }) });
    return;
  }
  if (found.app.deleting || found.project.deleting) {
    writeJson(response, 409, {
      error: tr("errors.api.applicationDeletionPending"),
      code: "deletion_pending",
    });
    return;
  }
  const endpoint = deps.manager.endpointFor?.(found.app.id);
  if (endpoint === undefined) {
    writeJson(response, 503, { error: tr("errors.api.agentStopped"), code: "agent_stopped" });
    return;
  }
  const releaseSlot = appStreams.acquireBrowser(found.app.id);
  if (releaseSlot === undefined) {
    writeJson(response, 429, {
      error: tr("errors.api.tooManyEventStreams"),
      code: "stream_limit",
    });
    return;
  }
  let slotReleased = false;
  const releaseOnce = (): void => {
    if (slotReleased) return;
    slotReleased = true;
    releaseSlot();
  };
  response.once?.("close", releaseOnce);
  response.once?.("finish", releaseOnce);
  if (response.destroyed || response.writableEnded) {
    releaseOnce();
    return;
  }

  const controller = new AbortController();
  const streamID = randomUUID();
  let seq = 0;
  let heartbeat: NodeJS.Timeout | undefined;
  let unsubscribeContext: (() => void) | undefined;
  let unsubscribeNotices: (() => void) | undefined;
  let queue: Promise<void> = Promise.resolve();
  const emit = (event: HanseEvent): string => {
    seq += 1;
    return `data: ${JSON.stringify({ ...event, seq, streamID })}\n\n`;
  };
  const ready = `data: ${JSON.stringify({ type: "stream.ready", seq: 0, streamID })}\n\n`;
  const write = (chunk: string): Promise<void> => {
    queue = queue.then(() => writeChunk(response, chunk));
    return queue;
  };
  const cleanup = (): void => {
    controller.abort();
    unsubscribeContext?.();
    unsubscribeContext = undefined;
    unsubscribeNotices?.();
    unsubscribeNotices = undefined;
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  };
  response.on("close", cleanup);

  try {
    const authorization = authorizationFor(endpoint);
    const upstream = await fetch(`${endpoint}/event`, {
      headers: {
        accept: "text/event-stream",
        ...(authorization === undefined ? {} : { authorization }),
      },
      signal: controller.signal,
    });
    if (!upstream.ok || upstream.body === null) {
      cleanup();
      writeJson(response, 502, {
        error: tr("errors.prompts.eventStreamFailed", { status: upstream.status }),
      });
      releaseOnce();
      return;
    }
    const resolver = createEventAttachmentResolver({
      db: deps.db,
      appId: found.app.id,
      appKey: found.app.appKey,
      projectId: found.project.id,
    });
    const agentMedia = agentMediaServiceFor(deps, found);
    const stream = createEventStream(upstream.body, {
      signal: controller.signal,
      maxFrameBytes: APP_STREAM_MAX_FRAME_BYTES,
      attachments: resolver,
      handoffs: createHandoffEventResolver(deps.db),
      appId: found.app.id,
      ...(agentMedia === undefined ? {} : { agentMedia }),
      isPriority: () => appStreams.isActive(found.app.id, streamID),
      onAttached: () => {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const unregisterDrain = registerSseDrain(deps, response);
        response.once("close", unregisterDrain);
        void write(ready);
        heartbeat = setInterval(() => {
          void write(": ping\n\n");
        }, heartbeatInterval());
      },
    });
    if (typeof deps.manager.subscribeContext === "function") {
      unsubscribeContext = deps.manager.subscribeContext(found.app.id, (snapshot) => {
        if (response.destroyed || response.writableEnded) return;
        void write(
          emit({
            type: "context.updated",
            sessionID: snapshot.sessionID,
            context: snapshot,
          }),
        );
      });
    }
    if (typeof deps.manager.subscribeNotices === "function") {
      unsubscribeNotices = deps.manager.subscribeNotices(found.app.id, (notice) => {
        if (response.destroyed || response.writableEnded) return;
        void write(emit({ type: "notice.created", notice }));
      });
    }
    for await (const event of stream.events) {
      if (response.destroyed || response.writableEnded) {
        break;
      }
      if (
        event.type === "question.asked" &&
        deps.dispatcher !== undefined &&
        (await deps.dispatcher.shouldSuppressQuestion(found.app.id, event.request.sessionID))
      ) {
        continue;
      }
      await write(emit(event));
    }
    cleanup();
    await queue;
  } catch {
    if (!response.headersSent) {
      writeJson(response, 502, { error: tr("errors.prompts.eventStreamUnavailable") });
    }
  } finally {
    cleanup();
    response.off("close", cleanup);
    if (!response.destroyed && !response.writableEnded) {
      response.end();
    }
    releaseOnce();
  }
}

export { MAX_FEEDBACK_LENGTH } from "../opencode/prompts.js";
