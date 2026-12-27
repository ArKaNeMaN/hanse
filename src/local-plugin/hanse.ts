/**
 * Hanse local OpenCode v1 plugin.
 *
 * Self-contained ESM module with no runtime imports. The root `tsc` build emits it to
 * `dist/local-plugin/hanse.js`; the only export is the default OpenCode v1 plugin function.
 */

type TimerHandle = ReturnType<typeof setTimeout>;

interface Scheduler {
  schedule(callback: () => void, delayMs: number): TimerHandle;
  cancel(handle: TimerHandle): void;
  clearAll(): void;
}

interface PluginSessionClient {
  list(): unknown;
  status(): unknown;
  create(options: unknown): unknown;
  promptAsync(options: unknown): unknown;
  abort(options: unknown): unknown;
}

interface PluginClient {
  readonly session: PluginSessionClient;
}

interface PluginProject {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly worktree?: unknown;
  readonly directory?: unknown;
}

interface PluginInput {
  readonly client?: PluginClient;
  readonly project?: PluginProject;
  readonly serverUrl?: URL | string;
  readonly directory?: string;
  readonly worktree?: string;
}

interface PluginOptions {
  readonly url?: unknown;
  readonly token?: unknown;
  readonly label?: unknown;
  readonly [key: string]: unknown;
}

interface Hooks {
  event(input: { readonly event: unknown }): Promise<void>;
  dispose(): Promise<void>;
}

interface ResolvedConfig {
  readonly linkUrl: string;
  readonly token: string;
  readonly label?: string;
}

interface RawRequestOptions {
  readonly query?: Record<string, string | undefined>;
  readonly body?: unknown;
  readonly timeoutMs?: number;
}

interface RawResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  header(name: string): string | undefined;
}

interface LocalHttpClient {
  request(method: "GET" | "POST", path: string, options?: RawRequestOptions): Promise<RawResponse>;
}

interface RpcContext {
  readonly client: PluginClient | undefined;
  readonly http: LocalHttpClient;
}

interface HelloProject {
  readonly id: string;
  readonly name?: string;
  readonly directory: string;
  readonly worktree?: string;
}

interface QueuedEvent {
  readonly text: string;
  readonly bytes: number;
}

interface WebSocketLike {
  readonly readyState?: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: { readonly data?: unknown }) => void) | null;
  onclose?: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
  onerror?: ((event: unknown) => void) | null;
}

interface WebSocketConstructor {
  new (url: string): WebSocketLike;
}

interface SocketListeners {
  open(): void;
  message(data: unknown): void;
  close(code: number | undefined, reason: string | undefined): void;
  error(): void;
}

const PROTOCOL_VERSION = 1;
const PLUGIN_VERSION = "0.1.0";
const HARNESS_ID = "opencode";
const HEARTBEAT_MS_DEFAULT = 20_000;
const OFFLINE_TIMEOUT_MS = 45_000;
const HEALTH_TIMEOUT_MS = 5_000;
const RAW_REQUEST_TIMEOUT_MS = 30_000;
const MAX_EVENT_QUEUE_EVENTS = 256;
const MAX_EVENT_QUEUE_BYTES = 8 * 1024 * 1024;
const MAX_SOCKET_BUFFERED_BYTES = 1024 * 1024;
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const PUMP_DELAY_MS = 50;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([4001, 4002, 4003, 4004, 4005]);
const FATAL_CLOSE_REASONS: ReadonlySet<string> = new Set([
  "duplicate_replaced",
  "unsupported_protocol",
  "unsupported_harness_version",
  "harness_not_supported",
  "invalid_plugin_token",
]);

class PluginError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PluginError";
    this.code = code;
  }
}

function createScheduler(): Scheduler {
  const active = new Set<TimerHandle>();
  return {
    schedule(callback: () => void, delayMs: number): TimerHandle {
      let handle: TimerHandle | undefined;
      handle = setTimeout(() => {
        if (handle !== undefined) active.delete(handle);
        callback();
      }, delayMs);
      active.add(handle);
      return handle;
    },
    cancel(handle: TimerHandle): void {
      clearTimeout(handle);
      active.delete(handle);
    },
    clearAll(): void {
      for (const handle of active) clearTimeout(handle);
      active.clear();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function trimmedNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined" || process.env === undefined) return undefined;
  return nonEmptyString(process.env[name]);
}

function warnDisabled(): void {
  if (typeof console !== "undefined" && typeof console.warn === "function") {
    console.warn("[hanse-plugin] local plugin disabled: missing or invalid configuration");
  }
}

function base64Encode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let result = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const hasSecond = second !== undefined;
    const hasThird = third !== undefined;
    const secondValue = second ?? 0;
    const thirdValue = third ?? 0;
    result += BASE64_ALPHABET.charAt(first >> 2);
    result += BASE64_ALPHABET.charAt(((first & 0x03) << 4) | (secondValue >> 4));
    result += hasSecond
      ? BASE64_ALPHABET.charAt(((secondValue & 0x0f) << 2) | (thirdValue >> 6))
      : "=";
    result += hasThird ? BASE64_ALPHABET.charAt(thirdValue & 0x3f) : "=";
  }
  return result;
}

function parseJsonText(
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, scheduler: Scheduler): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = scheduler.schedule(() => {
      if (settled) return;
      settled = true;
      reject(new Error("request timed out"));
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        scheduler.cancel(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        scheduler.cancel(timer);
        reject(error);
      },
    );
  });
}

function readResponseHeader(response: Response, name: string): string | undefined {
  const headers: unknown = response.headers;
  if (!isRecord(headers)) return undefined;
  const getter = headers.get;
  if (typeof getter === "function") {
    const value: unknown = Reflect.apply(getter, headers, [name]);
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

async function readResponseBody(
  response: Response,
  timeoutMs: number,
  scheduler: Scheduler,
): Promise<string> {
  const candidate: unknown = response;
  if (isRecord(candidate)) {
    if (typeof candidate.text === "function") {
      const value: unknown = await withTimeout(
        Promise.resolve(Reflect.apply(candidate.text, candidate, [])),
        timeoutMs,
        scheduler,
      );
      if (typeof value === "string") return value;
    }
    if (typeof candidate.json === "function") {
      const value: unknown = await withTimeout(
        Promise.resolve(Reflect.apply(candidate.json, candidate, [])),
        timeoutMs,
        scheduler,
      );
      return value === undefined ? "" : JSON.stringify(value);
    }
  }
  return "";
}

function normalizeServerUrl(serverUrl: PluginInput["serverUrl"]): string {
  if (serverUrl === undefined) return "";
  const text = typeof serverUrl === "string" ? serverUrl : String(serverUrl);
  return text.replace(/\/+$/, "");
}

function createLocalHttp(
  serverUrl: PluginInput["serverUrl"],
  directory: string,
  scheduler: Scheduler,
): LocalHttpClient {
  const baseUrl = normalizeServerUrl(serverUrl);
  const encodedDirectory = encodeURIComponent(directory);
  return {
    async request(
      method: "GET" | "POST",
      path: string,
      options: RawRequestOptions = {},
    ): Promise<RawResponse> {
      const normalizedPath = path.startsWith("/") ? path : `/${path}`;
      const url = new URL(`${baseUrl}${normalizedPath}`);
      if (options.query !== undefined) {
        for (const [key, value] of Object.entries(options.query)) {
          if (value !== undefined) url.searchParams.set(key, value);
        }
      }
      if (method === "GET" && !url.searchParams.has("directory")) {
        url.searchParams.set("directory", directory);
      }
      const headers: Record<string, string> = {
        "x-opencode-directory": encodedDirectory,
      };
      const password = readEnv("OPENCODE_SERVER_PASSWORD");
      if (password !== undefined) {
        const username = readEnv("OPENCODE_SERVER_USERNAME") ?? "opencode";
        headers.authorization = `Basic ${base64Encode(`${username}:${password}`)}`;
      }
      let body: string | undefined;
      if (options.body !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(options.body);
      }
      const timeoutMs = options.timeoutMs ?? RAW_REQUEST_TIMEOUT_MS;
      const response = await withTimeout(
        fetch(url.toString(), {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
        }),
        timeoutMs,
        scheduler,
      );
      const text = await readResponseBody(response, timeoutMs, scheduler);
      const rawStatus: unknown = response.status;
      const status = typeof rawStatus === "number" ? rawStatus : 0;
      const rawOk: unknown = response.ok;
      const ok = typeof rawOk === "boolean" ? rawOk : status >= 200 && status < 300;
      return {
        ok,
        status,
        text,
        header(name: string): string | undefined {
          return readResponseHeader(response, name);
        },
      };
    },
  };
}

function toLinkUrl(configuredUrl: string): string {
  const url = new URL(configuredUrl);
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = `${basePath}/api/local/link`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function resolveConfig(options: PluginOptions | undefined): ResolvedConfig | undefined {
  const source: Record<string, unknown> = isRecord(options) ? options : {};
  const rawUrl =
    trimmedNonEmptyString(source.url) ?? trimmedNonEmptyString(readEnv("HANSE_PLUGIN_URL"));
  const token = nonEmptyString(source.token) ?? nonEmptyString(readEnv("HANSE_PLUGIN_TOKEN"));
  if (rawUrl === undefined || token === undefined) return undefined;
  let linkUrl: string;
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ws:" &&
      parsed.protocol !== "wss:"
    ) {
      return undefined;
    }
    linkUrl = toLinkUrl(rawUrl);
  } catch {
    return undefined;
  }
  const rawLabel = trimmedNonEmptyString(source.label);
  const label = rawLabel === undefined ? undefined : rawLabel.slice(0, 256);
  return {
    linkUrl,
    token,
    ...(label === undefined ? {} : { label }),
  };
}

function pickDirectory(input: PluginInput): string {
  return (
    nonEmptyString(input.directory) ??
    nonEmptyString(input.project?.directory) ??
    nonEmptyString(input.worktree) ??
    nonEmptyString(input.project?.worktree) ??
    "."
  );
}

function buildHelloProject(input: PluginInput, directory: string): HelloProject {
  const projectId = nonEmptyString(input.project?.id) ?? directory;
  const name = nonEmptyString(input.project?.name);
  const worktree = nonEmptyString(input.worktree) ?? nonEmptyString(input.project?.worktree);
  return {
    id: projectId,
    ...(name === undefined ? {} : { name }),
    directory,
    ...(worktree === undefined ? {} : { worktree }),
  };
}

function normalizeHookEvent(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const type = nonEmptyString(raw.type);
  if (type === undefined) return undefined;
  const event: Record<string, unknown> = {};
  const id = nonEmptyString(raw.id);
  if (id !== undefined) event.id = id;
  event.type = type;
  event.properties = isRecord(raw.properties) ? raw.properties : {};
  return event;
}

async function readHealthVersion(http: LocalHttpClient): Promise<string | undefined> {
  try {
    const response = await http.request("GET", "/global/health", {
      timeoutMs: HEALTH_TIMEOUT_MS,
    });
    if (!response.ok) return undefined;
    const parsed = parseJsonText(response.text);
    if (!parsed.ok || !isRecord(parsed.value)) return undefined;
    if (parsed.value.healthy !== true) return undefined;
    const version = nonEmptyString(parsed.value.version);
    if (version === undefined || version.length > 64) return undefined;
    return version;
  } catch {
    return undefined;
  }
}

function requireParamString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new PluginError("invalid_params", `params.${key} must be a non-empty string`);
  }
  return value;
}

function optionalParamString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new PluginError("invalid_params", `params.${key} must be a non-empty string`);
  }
  return value;
}

function optionalPositiveInteger(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new PluginError("invalid_params", `params.${key} must be a positive integer`);
  }
  return value;
}

function requireAnswers(params: Record<string, unknown>): string[][] {
  const value = params.answers;
  if (!Array.isArray(value)) {
    throw new PluginError("invalid_params", "params.answers must be a string[][] array");
  }
  const answers: string[][] = [];
  for (const entry of value) {
    if (!Array.isArray(entry)) {
      throw new PluginError("invalid_params", "params.answers must be a string[][] array");
    }
    const group: string[] = [];
    for (const item of entry) {
      if (typeof item !== "string") {
        throw new PluginError("invalid_params", "params.answers must contain only strings");
      }
      group.push(item);
    }
    answers.push(group);
  }
  return answers;
}

function isClientResultEnvelope(
  value: unknown,
): value is { readonly data?: unknown; readonly error?: unknown } {
  if (!isRecord(value)) return false;
  return Object.hasOwn(value, "data") || Object.hasOwn(value, "error");
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  if (isRecord(error)) {
    const data = isRecord(error.data) ? error.data : undefined;
    if (data !== undefined && typeof data.message === "string" && data.message.length > 0) {
      return data.message;
    }
    if (typeof error.message === "string" && error.message.length > 0) return error.message;
    if (typeof error.name === "string" && error.name.length > 0) return error.name;
  }
  return "opencode request failed";
}

function isNotFoundError(error: unknown, message: string): boolean {
  if (error instanceof Error && error.name === "NotFoundError") return true;
  if (isRecord(error)) {
    if (error.name === "NotFoundError") return true;
    if (error.status === 404) return true;
    if (isRecord(error.data) && error.data.statusCode === 404) return true;
  }
  return message.length > 0 && /\b404\b|not found/i.test(message);
}

function unwrapClientResult(result: unknown, notFoundCode?: string): unknown {
  if (!isClientResultEnvelope(result)) return result;
  if (result.error !== undefined && result.error !== null) {
    const message = describeError(result.error);
    const code =
      notFoundCode !== undefined && isNotFoundError(result.error, message)
        ? notFoundCode
        : "local_request_failed";
    throw new PluginError(code, message);
  }
  return result.data;
}

function requireClient(ctx: RpcContext): PluginClient {
  if (ctx.client === undefined) {
    throw new PluginError("local_request_failed", "opencode client is unavailable");
  }
  return ctx.client;
}

function requireOk(response: RawResponse, context: string, notFoundCode?: string): void {
  if (response.ok) return;
  const excerpt = response.text.trim().slice(0, 200);
  const detail = excerpt.length > 0 ? `: ${excerpt}` : "";
  const code =
    response.status === 404 && notFoundCode !== undefined ? notFoundCode : "local_request_failed";
  throw new PluginError(code, `opencode ${context} returned ${response.status}${detail}`);
}

function parseJsonResponse(response: RawResponse, context: string): unknown {
  const parsed = parseJsonText(response.text);
  if (!parsed.ok) {
    throw new PluginError("plugin_protocol_error", `opencode ${context} returned invalid JSON`);
  }
  return parsed.value;
}

async function dispatchRpc(
  method: string,
  params: Record<string, unknown>,
  ctx: RpcContext,
): Promise<unknown> {
  switch (method) {
    case "sessions.list": {
      const client = requireClient(ctx);
      const raw = unwrapClientResult(await client.session.list());
      const sessions = Array.isArray(raw)
        ? raw
        : isRecord(raw) && Array.isArray(raw.sessions)
          ? raw.sessions
          : undefined;
      if (sessions === undefined) {
        throw new PluginError("plugin_protocol_error", "sessions.list result is not an array");
      }
      return { sessions };
    }
    case "sessions.status": {
      const client = requireClient(ctx);
      const raw = unwrapClientResult(await client.session.status());
      let statuses: unknown = raw;
      if (isRecord(raw) && isRecord(raw.statuses)) statuses = raw.statuses;
      if (!isRecord(statuses)) {
        throw new PluginError("plugin_protocol_error", "sessions.status result is not an object");
      }
      return { statuses };
    }
    case "sessions.create": {
      const client = requireClient(ctx);
      const title = params.title;
      if (title !== undefined && typeof title !== "string") {
        throw new PluginError("invalid_params", "params.title must be a string");
      }
      const options = title === undefined ? { body: {} } : { body: { title } };
      const raw = unwrapClientResult(await client.session.create(options));
      if (!isRecord(raw)) {
        throw new PluginError("plugin_protocol_error", "sessions.create result is not a session");
      }
      return raw;
    }
    case "messages.list": {
      const sessionID = requireParamString(params, "sessionID");
      const limit = optionalPositiveInteger(params, "limit");
      const before = optionalParamString(params, "before");
      const query: Record<string, string | undefined> = {};
      if (limit !== undefined) query.limit = String(limit);
      if (before !== undefined) query.before = before;
      const path = `/session/${encodeURIComponent(sessionID)}/message`;
      const response = await ctx.http.request("GET", path, { query });
      requireOk(response, path, "session_not_found");
      const messages = parseJsonResponse(response, path);
      if (!Array.isArray(messages)) {
        throw new PluginError("plugin_protocol_error", "messages.list result is not an array");
      }
      const nextCursor = response.header("x-next-cursor");
      return {
        messages,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      };
    }
    case "messages.send": {
      const sessionID = requireParamString(params, "sessionID");
      const text = requireParamString(params, "text");
      const messageID = requireParamString(params, "messageID");
      const client = requireClient(ctx);
      const result = await client.session.promptAsync({
        path: { id: sessionID },
        body: {
          messageID,
          parts: [{ type: "text", text }],
        },
      });
      unwrapClientResult(result, "session_not_found");
      return {};
    }
    case "session.abort": {
      const sessionID = requireParamString(params, "sessionID");
      const client = requireClient(ctx);
      const result = await client.session.abort({ path: { id: sessionID } });
      unwrapClientResult(result, "session_not_found");
      return {};
    }
    case "prompts.list": {
      const [questionsResponse, permissionsResponse] = await Promise.all([
        ctx.http.request("GET", "/question"),
        ctx.http.request("GET", "/permission"),
      ]);
      requireOk(questionsResponse, "/question");
      requireOk(permissionsResponse, "/permission");
      const questions = parseJsonResponse(questionsResponse, "/question");
      const permissions = parseJsonResponse(permissionsResponse, "/permission");
      if (!Array.isArray(questions)) {
        throw new PluginError("plugin_protocol_error", "/question result is not an array");
      }
      if (!Array.isArray(permissions)) {
        throw new PluginError("plugin_protocol_error", "/permission result is not an array");
      }
      return { questions, permissions };
    }
    case "question.reply": {
      const requestID = requireParamString(params, "requestID");
      const answers = requireAnswers(params);
      const path = `/question/${encodeURIComponent(requestID)}/reply`;
      const response = await ctx.http.request("POST", path, { body: { answers } });
      requireOk(response, path, "prompt_expired");
      return {};
    }
    case "question.reject": {
      const requestID = requireParamString(params, "requestID");
      const path = `/question/${encodeURIComponent(requestID)}/reject`;
      const response = await ctx.http.request("POST", path);
      requireOk(response, path, "prompt_expired");
      return {};
    }
    case "permission.reply": {
      const requestID = requireParamString(params, "requestID");
      const reply = params.reply;
      if (reply !== "once" && reply !== "always" && reply !== "reject") {
        throw new PluginError("invalid_params", "params.reply must be once, always, or reject");
      }
      const messageValue = params.message;
      if (messageValue !== undefined && typeof messageValue !== "string") {
        throw new PluginError("invalid_params", "params.message must be a string");
      }
      const message = typeof messageValue === "string" ? messageValue : undefined;
      const path = `/permission/${encodeURIComponent(requestID)}/reply`;
      const response = await ctx.http.request("POST", path, {
        body: {
          reply,
          ...(message === undefined ? {} : { message }),
        },
      });
      requireOk(response, path, "prompt_expired");
      return {};
    }
    default:
      throw new PluginError("unsupported_method", `unsupported RPC method "${method}"`);
  }
}

function toPluginError(error: unknown): PluginError {
  if (error instanceof PluginError) return error;
  const message = describeError(error);
  return new PluginError("local_request_failed", message.length > 0 ? message : "request failed");
}

function getWebSocketConstructor(): WebSocketConstructor | undefined {
  const globalObject = globalThis as unknown as { WebSocket?: WebSocketConstructor };
  return globalObject.WebSocket;
}

function attachSocketListeners(ws: WebSocketLike, listeners: SocketListeners): () => void {
  const onOpen = (event: unknown): void => {
    void event;
    listeners.open();
  };
  const onMessage = (event: unknown): void => {
    const data = isRecord(event) && "data" in event ? event.data : undefined;
    listeners.message(data);
  };
  const onClose = (event: unknown): void => {
    const code = isRecord(event) && typeof event.code === "number" ? event.code : undefined;
    const reason = isRecord(event) && typeof event.reason === "string" ? event.reason : undefined;
    listeners.close(code, reason);
  };
  const onError = (event: unknown): void => {
    void event;
    listeners.error();
  };
  let detached = false;
  const detach = (): void => {
    if (detached) return;
    detached = true;
    if (typeof ws.removeEventListener === "function") {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("close", onClose);
      ws.removeEventListener("error", onError);
    }
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
  };
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener("open", onOpen);
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onClose);
    ws.addEventListener("error", onError);
  } else {
    ws.onopen = onOpen;
    ws.onmessage = (event) => {
      listeners.message(event.data);
    };
    ws.onclose = (event) => {
      listeners.close(event.code, event.reason);
    };
    ws.onerror = onError;
  }
  return detach;
}

function isOpenSocket(ws: WebSocketLike): boolean {
  return ws.readyState === undefined || ws.readyState === 1;
}

function isFatalClose(code: number | undefined, reason: string | undefined): boolean {
  if (code !== undefined && FATAL_CLOSE_CODES.has(code)) return true;
  return reason !== undefined && FATAL_CLOSE_REASONS.has(reason);
}

function isFatalErrorCode(code: unknown): boolean {
  if (typeof code === "number") return FATAL_CLOSE_CODES.has(code);
  if (typeof code !== "string") return false;
  if (FATAL_CLOSE_REASONS.has(code)) return true;
  const numeric = Number(code);
  return Number.isInteger(numeric) && FATAL_CLOSE_CODES.has(numeric);
}

/**
 * OpenCode v1 plugin entry point. It is the only export in this module; OpenCode loaders treat
 * every export as a separate plugin.
 */
export default async function hansePlugin(
  input: PluginInput,
  options?: PluginOptions,
): Promise<Hooks> {
  const maybeConfig = resolveConfig(options);
  if (maybeConfig === undefined) {
    warnDisabled();
    return {
      event: async () => undefined,
      dispose: async () => undefined,
    };
  }
  const config: ResolvedConfig = maybeConfig;

  const scheduler = createScheduler();
  const directory = pickDirectory(input);
  const localHttp = createLocalHttp(input.serverUrl, directory, scheduler);
  const project = buildHelloProject(input, directory);
  const client = input.client;
  const encoder = new TextEncoder();

  let disposed = false;
  let stopped = false;
  let socket: WebSocketLike | undefined;
  let detachSocket: (() => void) | undefined;
  let reconnectTimer: TimerHandle | undefined;
  let livenessTimer: TimerHandle | undefined;
  let pumpTimer: TimerHandle | undefined;
  let welcomed = false;
  let reconnectAttempt = 0;
  let lastSeen = 0;
  let queuedBytes = 0;
  let droppedCount = 0;
  let droppedReason: string | undefined;
  let heartbeatMs = HEARTBEAT_MS_DEFAULT;
  const eventQueue: QueuedEvent[] = [];

  function clearReconnectTimer(): void {
    if (reconnectTimer === undefined) return;
    scheduler.cancel(reconnectTimer);
    reconnectTimer = undefined;
  }

  function cleanupSocket(): void {
    if (livenessTimer !== undefined) {
      scheduler.cancel(livenessTimer);
      livenessTimer = undefined;
    }
    if (pumpTimer !== undefined) {
      scheduler.cancel(pumpTimer);
      pumpTimer = undefined;
    }
    socket = undefined;
    detachSocket?.();
    detachSocket = undefined;
    welcomed = false;
    lastSeen = 0;
  }

  function closeQuietly(ws: WebSocketLike, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // The socket may already be closing or closed.
    }
  }

  function scheduleReconnect(): void {
    if (disposed || stopped || reconnectTimer !== undefined) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = scheduler.schedule(() => {
      reconnectTimer = undefined;
      void attemptConnection();
    }, delay ?? 30_000);
  }

  function handleSocketFailure(ws: WebSocketLike): void {
    if (disposed || stopped || socket !== ws) return;
    cleanupSocket();
    closeQuietly(ws, 1000, "transport_error");
    scheduleReconnect();
  }

  function sendRaw(ws: WebSocketLike, text: string): boolean {
    if (disposed || stopped || socket !== ws || !isOpenSocket(ws)) return false;
    try {
      ws.send(text);
      return true;
    } catch {
      handleSocketFailure(ws);
      return false;
    }
  }

  function recordDrop(count: number, reason: string): void {
    droppedCount = Math.min(1_000_000_000, droppedCount + count);
    droppedReason = reason;
  }

  function socketBackpressured(ws: WebSocketLike): boolean {
    return typeof ws.bufferedAmount === "number" && ws.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES;
  }

  function schedulePump(): void {
    if (disposed || stopped || pumpTimer !== undefined) return;
    pumpTimer = scheduler.schedule(() => {
      pumpTimer = undefined;
      flushQueue();
    }, PUMP_DELAY_MS);
  }

  function flushQueue(): void {
    if (disposed || stopped || socket === undefined || !welcomed) return;
    const ws = socket;
    if (!isOpenSocket(ws)) return;
    if (pumpTimer !== undefined) {
      scheduler.cancel(pumpTimer);
      pumpTimer = undefined;
    }
    if (socketBackpressured(ws)) {
      schedulePump();
      return;
    }
    if (droppedCount > 0) {
      const reason = droppedReason ?? "queue_overflow";
      const frameText = JSON.stringify({
        type: "events.dropped",
        count: Math.max(1, Math.min(1_000_000_000, droppedCount)),
        reason: reason.slice(0, 512),
      });
      if (!sendRaw(ws, frameText)) return;
      droppedCount = 0;
      droppedReason = undefined;
    }
    while (eventQueue.length > 0) {
      if (socketBackpressured(ws)) {
        schedulePump();
        return;
      }
      const next = eventQueue[0];
      if (next === undefined) break;
      if (!sendRaw(ws, next.text)) return;
      eventQueue.shift();
      queuedBytes -= next.bytes;
    }
  }

  function enqueueEvent(raw: unknown): void {
    if (disposed || stopped) return;
    const event = normalizeHookEvent(raw);
    if (event === undefined) return;
    let serialized: string;
    try {
      serialized = JSON.stringify({ type: "event", event });
    } catch {
      return;
    }
    const bytes = encoder.encode(serialized).length;
    if (bytes > MAX_EVENT_QUEUE_BYTES) {
      recordDrop(1, "event_too_large");
      flushQueue();
      return;
    }
    while (
      eventQueue.length >= MAX_EVENT_QUEUE_EVENTS ||
      queuedBytes + bytes > MAX_EVENT_QUEUE_BYTES
    ) {
      const removed = eventQueue.shift();
      if (removed === undefined) break;
      queuedBytes -= removed.bytes;
      recordDrop(1, "queue_overflow");
    }
    eventQueue.push({ text: serialized, bytes });
    queuedBytes += bytes;
    flushQueue();
  }

  function resetLiveness(): void {
    if (livenessTimer !== undefined) {
      scheduler.cancel(livenessTimer);
      livenessTimer = undefined;
    }
    if (disposed || stopped || !welcomed || socket === undefined) return;
    const ws = socket;
    const timeoutMs = Math.max(OFFLINE_TIMEOUT_MS, heartbeatMs * 2 + 5_000);
    livenessTimer = scheduler.schedule(() => {
      livenessTimer = undefined;
      if (disposed || stopped || socket !== ws) return;
      if (Date.now() - lastSeen < timeoutMs) {
        resetLiveness();
        return;
      }
      cleanupSocket();
      closeQuietly(ws, 1000, "heartbeat_timeout");
      scheduleReconnect();
    }, timeoutMs);
  }

  async function handleRequestFrame(
    ws: WebSocketLike,
    frame: Record<string, unknown>,
  ): Promise<void> {
    const id = nonEmptyString(frame.id);
    if (id === undefined) return;
    const method = nonEmptyString(frame.method) ?? "";
    const params = isRecord(frame.params) ? frame.params : {};
    let response: Record<string, unknown>;
    try {
      const result = await dispatchRpc(method, params, { client, http: localHttp });
      response = { type: "response", id, ok: true, result };
    } catch (error) {
      const typed = toPluginError(error);
      response = {
        type: "response",
        id,
        ok: false,
        error: {
          code: typed.code.slice(0, 128),
          message: typed.message.slice(0, 4096),
        },
      };
    }
    if (disposed || stopped || socket !== ws) return;
    sendRaw(ws, JSON.stringify(response));
  }

  function handleServerError(ws: WebSocketLike, frame: Record<string, unknown>): void {
    const fatal = isFatalErrorCode(frame.code) || isFatalErrorCode(frame.reason);
    if (fatal) {
      stopped = true;
      clearReconnectTimer();
      cleanupSocket();
      closeQuietly(ws, 1000, "stopped");
      return;
    }
    cleanupSocket();
    closeQuietly(ws, 1000, "server_error");
    scheduleReconnect();
  }

  function handleSocketOpen(ws: WebSocketLike, version: string): void {
    if (disposed || stopped || socket !== ws) return;
    const hello: Record<string, unknown> = {
      type: "hello",
      protocol: PROTOCOL_VERSION,
      token: config.token,
      pluginVersion: PLUGIN_VERSION,
      harness: { id: HARNESS_ID, version },
      project,
    };
    if (config.label !== undefined) hello.label = config.label;
    sendRaw(ws, JSON.stringify(hello));
  }

  function handleSocketMessage(ws: WebSocketLike, data: unknown): void {
    if (disposed || socket !== ws) return;
    if (typeof data !== "string") return;
    const parsed = parseJsonText(data);
    if (!parsed.ok || !isRecord(parsed.value)) return;
    const frame = parsed.value;
    lastSeen = Date.now();
    if (welcomed) resetLiveness();
    const type = frame.type;
    if (type === "welcome") {
      if (typeof frame.protocol === "number" && frame.protocol !== PROTOCOL_VERSION) {
        stopped = true;
        clearReconnectTimer();
        cleanupSocket();
        closeQuietly(ws, 1000, "unsupported_protocol");
        return;
      }
      welcomed = true;
      reconnectAttempt = 0;
      lastSeen = Date.now();
      heartbeatMs =
        typeof frame.heartbeatMs === "number" &&
        Number.isFinite(frame.heartbeatMs) &&
        frame.heartbeatMs > 0
          ? frame.heartbeatMs
          : HEARTBEAT_MS_DEFAULT;
      resetLiveness();
      flushQueue();
      return;
    }
    if (type === "ping") {
      sendRaw(ws, JSON.stringify({ type: "pong" }));
      return;
    }
    if (type === "pong") return;
    if (type === "request") {
      void handleRequestFrame(ws, frame);
      return;
    }
    if (type === "error") {
      handleServerError(ws, frame);
    }
  }

  function handleSocketClose(
    ws: WebSocketLike,
    code: number | undefined,
    reason: string | undefined,
  ): void {
    if (socket !== ws) return;
    const fatal = isFatalClose(code, reason);
    cleanupSocket();
    if (disposed || stopped) return;
    if (fatal) {
      stopped = true;
      clearReconnectTimer();
      return;
    }
    scheduleReconnect();
  }

  function handleSocketError(ws: WebSocketLike): void {
    if (disposed || stopped || socket !== ws) return;
    scheduleReconnect();
  }

  function openSocket(version: string): void {
    if (disposed || stopped) return;
    const Ctor = getWebSocketConstructor();
    if (Ctor === undefined) {
      scheduleReconnect();
      return;
    }
    let ws: WebSocketLike;
    try {
      ws = new Ctor(config.linkUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;
    welcomed = false;
    lastSeen = 0;
    detachSocket = attachSocketListeners(ws, {
      open: () => handleSocketOpen(ws, version),
      message: (data) => handleSocketMessage(ws, data),
      close: (code, reason) => handleSocketClose(ws, code, reason),
      error: () => handleSocketError(ws),
    });
  }

  async function attemptConnection(): Promise<void> {
    if (disposed || stopped) return;
    clearReconnectTimer();
    if (socket !== undefined) {
      const previous = socket;
      cleanupSocket();
      closeQuietly(previous, 1000, "reconnect");
    }
    const version = await readHealthVersion(localHttp);
    if (disposed || stopped) return;
    if (version === undefined) {
      scheduleReconnect();
      return;
    }
    openSocket(version);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearReconnectTimer();
    const current = socket;
    cleanupSocket();
    if (current !== undefined) closeQuietly(current, 1000, "dispose");
    eventQueue.length = 0;
    queuedBytes = 0;
    droppedCount = 0;
    droppedReason = undefined;
    scheduler.clearAll();
  }

  void attemptConnection();

  return {
    event: async (hookInput) => {
      const raw = isRecord(hookInput) && "event" in hookInput ? hookInput.event : hookInput;
      enqueueEvent(raw);
    },
    dispose: async () => {
      dispose();
    },
  };
}
