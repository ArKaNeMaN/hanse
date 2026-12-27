/**
 * Local plugin link protocol v1: frame types, validation, limits, close codes, and typed errors.
 *
 * Pure and server/test friendly: no WebSocket or database access. All frames are UTF-8 JSON objects
 * over the `/api/local/link` WebSocket; the plugin authenticates in `hello`, the coordinator replies
 * `welcome`, then both sides exchange RPC requests/responses and raw OpenCode event frames.
 */

import type { ChatCapabilities } from "../shared/chat-contract.js";
import { isSupportedOpencodeVersion, OPENCODE_HARNESS_ID } from "./capabilities.js";

export const LOCAL_PROTOCOL_VERSION = 1;

export const LOCAL_HELLO_TIMEOUT_MS = 5_000;
export const LOCAL_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
export const LOCAL_HEARTBEAT_MS = 20_000;
export const LOCAL_OFFLINE_TIMEOUT_MS = 45_000;
export const LOCAL_MAX_INFLIGHT_RPC = 32;
export const LOCAL_READ_RPC_TIMEOUT_MS = 30_000;
export const LOCAL_MUTATION_RPC_TIMEOUT_MS = 10_000;
export const LOCAL_EVENT_QUEUE_MAX_EVENTS = 256;
export const LOCAL_EVENT_QUEUE_MAX_BYTES = 8 * 1024 * 1024;
export const LOCAL_MAX_PENDING_UNAUTHENTICATED = 32;
export const LOCAL_MAX_SUBSCRIBERS_PER_TARGET = 8;

export const LOCAL_MAX_TOKEN_LENGTH = 512;
export const LOCAL_MAX_PLUGIN_VERSION = 64;
export const LOCAL_MAX_HARNESS_ID = 128;
export const LOCAL_MAX_HARNESS_VERSION = 64;
export const LOCAL_MAX_PROJECT_ID = 256;
export const LOCAL_MAX_PROJECT_NAME = 512;
export const LOCAL_MAX_PROJECT_DIRECTORY = 4096;
export const LOCAL_MAX_PROJECT_WORKTREE = 4096;
export const LOCAL_MAX_LABEL = 256;
export const LOCAL_MAX_REQUEST_ID = 128;
export const LOCAL_MAX_METHOD = 128;

/** RPC methods owned by the OpenCode adapter. Future harnesses may expose different names. */
export const LOCAL_RPC_METHODS = [
  "sessions.list",
  "sessions.status",
  "sessions.create",
  "messages.list",
  "messages.send",
  "session.abort",
  "prompts.list",
  "question.reply",
  "question.reject",
  "permission.reply",
] as const;

export type LocalRpcMethod = (typeof LOCAL_RPC_METHODS)[number];

const READ_RPC_METHODS: ReadonlySet<string> = new Set([
  "sessions.list",
  "sessions.status",
  "messages.list",
  "prompts.list",
]);

export function isReadRpcMethod(method: string): boolean {
  return READ_RPC_METHODS.has(method);
}

export function rpcTimeoutMsForMethod(method: string): number {
  return isReadRpcMethod(method) ? LOCAL_READ_RPC_TIMEOUT_MS : LOCAL_MUTATION_RPC_TIMEOUT_MS;
}

export type LocalProtocolErrorCode =
  | "invalid_json"
  | "invalid_frame"
  | "message_too_large"
  | "unsupported_protocol"
  | "invalid_plugin_token"
  | "unsupported_harness_version"
  | "harness_not_supported"
  | "unsupported_method"
  | "duplicate_request"
  | "rpc_limit_exceeded"
  | "plugin_timeout"
  | "local_request_failed"
  | "plugin_protocol_error"
  | "target_offline"
  | "target_not_connected"
  | "not_connected";

export type LocalProtocolErrorOrigin = "protocol" | "response" | "timeout" | "transport";

export class LocalProtocolError extends Error {
  readonly code: LocalProtocolErrorCode | string;
  readonly origin: LocalProtocolErrorOrigin;

  constructor(
    code: LocalProtocolErrorCode | string,
    message: string,
    origin: LocalProtocolErrorOrigin = "protocol",
  ) {
    super(message);
    this.name = "LocalProtocolError";
    this.code = code;
    this.origin = origin;
  }
}

export type LocalCloseReason =
  | "unsupported_protocol"
  | "unsupported_harness_version"
  | "harness_not_supported"
  | "invalid_plugin_token"
  | "duplicate_replaced"
  | "heartbeat_timeout"
  | "message_too_large"
  | "protocol_error"
  | "binary_not_allowed"
  | "drain";

export const LOCAL_CLOSE_CODES: Readonly<
  Record<LocalCloseReason, { code: number; reason: string }>
> = Object.freeze({
  unsupported_protocol: { code: 4002, reason: "unsupported_protocol" },
  unsupported_harness_version: { code: 4003, reason: "unsupported_harness_version" },
  harness_not_supported: { code: 4004, reason: "harness_not_supported" },
  invalid_plugin_token: { code: 4005, reason: "invalid_plugin_token" },
  duplicate_replaced: { code: 4001, reason: "duplicate_replaced" },
  heartbeat_timeout: { code: 4006, reason: "heartbeat_timeout" },
  message_too_large: { code: 1009, reason: "message_too_large" },
  protocol_error: { code: 1002, reason: "protocol_error" },
  binary_not_allowed: { code: 1003, reason: "protocol_error" },
  drain: { code: 1012, reason: "drain" },
});

export function closeForReason(reason: LocalCloseReason): { code: number; reason: string } {
  const resolved = LOCAL_CLOSE_CODES[reason];
  return { code: resolved.code, reason: resolved.reason };
}

export interface LocalHarnessInfo {
  readonly id: string;
  readonly version: string;
}

export interface LocalProjectInfo {
  readonly id: string;
  readonly name?: string;
  readonly directory: string;
  readonly worktree?: string;
}

export interface HelloFrame {
  readonly type: "hello";
  readonly protocol: number;
  readonly token: string;
  readonly pluginVersion: string;
  readonly harness: LocalHarnessInfo;
  readonly project: LocalProjectInfo;
  readonly label?: string;
}

export interface WelcomeFrame {
  readonly type: "welcome";
  readonly protocol: number;
  readonly targetId: string;
  readonly capabilities: ChatCapabilities;
  readonly heartbeatMs: number;
}

export interface RequestFrame {
  readonly type: "request";
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface ResponseErrorBody {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export type ResponseFrame =
  | { readonly type: "response"; readonly id: string; readonly ok: true; readonly result: unknown }
  | {
      readonly type: "response";
      readonly id: string;
      readonly ok: false;
      readonly error: ResponseErrorBody;
    };

export interface EventFrame {
  readonly type: "event";
  readonly event: Record<string, unknown>;
}

export interface EventsDroppedFrame {
  readonly type: "events.dropped";
  readonly count: number;
  readonly reason?: string;
}

export interface PingFrame {
  readonly type: "ping";
}

export interface PongFrame {
  readonly type: "pong";
}

export type ClientFrame =
  | HelloFrame
  | ResponseFrame
  | EventFrame
  | EventsDroppedFrame
  | PingFrame
  | PongFrame;

export type ServerFrame = WelcomeFrame | RequestFrame | PingFrame | PongFrame;

export type LocalFrame = ClientFrame | ServerFrame;

export function encodeFrame(frame: LocalFrame): string {
  return JSON.stringify(frame);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, min: number, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length < min || value.length > max) return undefined;
  return value;
}

type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: LocalProtocolError;
    };

function invalid(
  message: string,
  code: LocalProtocolErrorCode = "invalid_frame",
): {
  ok: false;
  error: LocalProtocolError;
} {
  return { ok: false, error: new LocalProtocolError(code, message) };
}

function parseJson(raw: string | Buffer):
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: LocalProtocolError;
    } {
  const byteLength = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength;
  if (byteLength > LOCAL_MAX_MESSAGE_BYTES) {
    return {
      ok: false,
      error: new LocalProtocolError(
        "message_too_large",
        `frame exceeds ${LOCAL_MAX_MESSAGE_BYTES} bytes`,
      ),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
  } catch {
    return { ok: false, error: new LocalProtocolError("invalid_json", "frame is not valid JSON") };
  }
  return { ok: true, value: parsed };
}

function validateHelloPayload(value: unknown): ValidationResult<HelloFrame> {
  if (!isRecord(value)) return invalid("hello must be an object");
  if (value.type !== "hello") return invalid("expected hello frame");
  if (typeof value.protocol !== "number" || !Number.isInteger(value.protocol)) {
    return invalid("hello protocol must be an integer");
  }
  if (value.protocol !== LOCAL_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: new LocalProtocolError(
        "unsupported_protocol",
        `protocol ${value.protocol} is not supported (expected ${LOCAL_PROTOCOL_VERSION})`,
      ),
    };
  }
  const token = boundedString(value.token, 1, LOCAL_MAX_TOKEN_LENGTH);
  if (token === undefined) return invalid("hello token is required");
  const pluginVersion = boundedString(value.pluginVersion, 1, LOCAL_MAX_PLUGIN_VERSION);
  if (pluginVersion === undefined) return invalid("hello pluginVersion is required");
  if (!isRecord(value.harness)) return invalid("hello harness must be an object");
  const harnessId = boundedString(value.harness.id, 1, LOCAL_MAX_HARNESS_ID);
  if (harnessId === undefined) return invalid("hello harness.id is required");
  const harnessVersion = boundedString(value.harness.version, 1, LOCAL_MAX_HARNESS_VERSION);
  if (harnessVersion === undefined) return invalid("hello harness.version is required");
  if (!isRecord(value.project)) return invalid("hello project must be an object");
  const projectId = boundedString(value.project.id, 1, LOCAL_MAX_PROJECT_ID);
  if (projectId === undefined) return invalid("hello project.id is required");
  const directory = boundedString(value.project.directory, 1, LOCAL_MAX_PROJECT_DIRECTORY);
  if (directory === undefined) return invalid("hello project.directory is required");
  let projectName: string | undefined;
  if (value.project.name !== undefined) {
    projectName = boundedString(value.project.name, 1, LOCAL_MAX_PROJECT_NAME);
    if (projectName === undefined) return invalid("hello project.name is invalid");
  }
  let worktree: string | undefined;
  if (value.project.worktree !== undefined) {
    worktree = boundedString(value.project.worktree, 1, LOCAL_MAX_PROJECT_WORKTREE);
    if (worktree === undefined) return invalid("hello project.worktree is invalid");
  }
  let label: string | undefined;
  if (value.label !== undefined) {
    label = boundedString(value.label, 1, LOCAL_MAX_LABEL);
    if (label === undefined) return invalid("hello label is invalid");
  }
  return {
    ok: true,
    value: {
      type: "hello",
      protocol: LOCAL_PROTOCOL_VERSION,
      token,
      pluginVersion,
      harness: { id: harnessId, version: harnessVersion },
      project: {
        id: projectId,
        ...(projectName === undefined ? {} : { name: projectName }),
        directory,
        ...(worktree === undefined ? {} : { worktree }),
      },
      ...(label === undefined ? {} : { label }),
    },
  };
}

function validateResponsePayload(value: Record<string, unknown>): ValidationResult<ResponseFrame> {
  const id = boundedString(value.id, 1, LOCAL_MAX_REQUEST_ID);
  if (id === undefined) return invalid("response id is required");
  if (typeof value.ok !== "boolean") return invalid("response ok must be a boolean");
  if (value.ok) {
    return {
      ok: true,
      value: { type: "response", id, ok: true, result: value.result },
    };
  }
  if (!isRecord(value.error)) return invalid("response error must be an object");
  const code = boundedString(value.error.code, 1, LOCAL_MAX_REQUEST_ID);
  if (code === undefined) return invalid("response error.code is required");
  const message = boundedString(value.error.message, 0, 4096);
  if (message === undefined) return invalid("response error.message is invalid");
  return {
    ok: true,
    value: {
      type: "response",
      id,
      ok: false,
      error: {
        code,
        message,
        ...(value.error.details === undefined ? {} : { details: value.error.details }),
      },
    },
  };
}

function validateEventPayload(value: Record<string, unknown>): ValidationResult<EventFrame> {
  if (!isRecord(value.event)) return invalid("event frame needs an event object");
  return { ok: true, value: { type: "event", event: value.event } };
}

function validateEventsDroppedPayload(
  value: Record<string, unknown>,
): ValidationResult<EventsDroppedFrame> {
  const count = value.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 1_000_000_000) {
    return invalid("events.dropped count must be a positive integer");
  }
  let reason: string | undefined;
  if (value.reason !== undefined) {
    reason = boundedString(value.reason, 0, 512);
    if (reason === undefined) return invalid("events.dropped reason is invalid");
  }
  return {
    ok: true,
    value: { type: "events.dropped", count, ...(reason === undefined ? {} : { reason }) },
  };
}

export function validateHelloFrame(value: unknown): ValidationResult<HelloFrame> {
  return validateHelloPayload(value);
}

/**
 * Validate harness support for a structurally valid hello. An unknown harness is
 * `harness_not_supported`; an OpenCode version outside 1.18.x-1.19.x is
 * `unsupported_harness_version`.
 */
export function validateHarnessSupport(hello: HelloFrame): LocalProtocolError | undefined {
  if (hello.harness.id !== OPENCODE_HARNESS_ID) {
    return new LocalProtocolError(
      "harness_not_supported",
      `harness "${hello.harness.id}" is not supported`,
    );
  }
  if (!isSupportedOpencodeVersion(hello.harness.version)) {
    return new LocalProtocolError(
      "unsupported_harness_version",
      `opencode version "${hello.harness.version}" is not supported`,
    );
  }
  return undefined;
}

export function validateClientFrame(value: unknown): ValidationResult<ClientFrame> {
  if (!isRecord(value)) return invalid("frame must be an object");
  const type = value.type;
  if (typeof type !== "string") return invalid("frame type is required");
  switch (type) {
    case "hello":
      return validateHelloPayload(value);
    case "response":
      return validateResponsePayload(value);
    case "event":
      return validateEventPayload(value);
    case "events.dropped":
      return validateEventsDroppedPayload(value);
    case "ping":
      return { ok: true, value: { type: "ping" } };
    case "pong":
      return { ok: true, value: { type: "pong" } };
    default:
      return invalid(`unsupported client frame type "${type}"`);
  }
}

function validateCapabilities(value: unknown): ChatCapabilities | undefined {
  if (!isRecord(value)) return undefined;
  const capabilities: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "boolean") return undefined;
    capabilities[key] = entry;
  }
  return capabilities;
}

function validateWelcomePayload(value: Record<string, unknown>): ValidationResult<WelcomeFrame> {
  if (value.type !== "welcome") return invalid("expected welcome frame");
  if (value.protocol !== LOCAL_PROTOCOL_VERSION) {
    return invalid("welcome protocol mismatch", "unsupported_protocol");
  }
  const targetId = boundedString(value.targetId, 1, LOCAL_MAX_REQUEST_ID);
  if (targetId === undefined) return invalid("welcome targetId is required");
  const capabilities = validateCapabilities(value.capabilities);
  if (capabilities === undefined) return invalid("welcome capabilities must be a boolean map");
  const heartbeatMs = value.heartbeatMs;
  if (typeof heartbeatMs !== "number" || !Number.isFinite(heartbeatMs) || heartbeatMs <= 0) {
    return invalid("welcome heartbeatMs must be a positive number");
  }
  return {
    ok: true,
    value: {
      type: "welcome",
      protocol: LOCAL_PROTOCOL_VERSION,
      targetId,
      capabilities,
      heartbeatMs,
    },
  };
}

function validateRequestPayload(value: Record<string, unknown>): ValidationResult<RequestFrame> {
  const id = boundedString(value.id, 1, LOCAL_MAX_REQUEST_ID);
  if (id === undefined) return invalid("request id is required");
  const method = boundedString(value.method, 1, LOCAL_MAX_METHOD);
  if (method === undefined) return invalid("request method is required");
  const params = value.params === undefined ? {} : value.params;
  if (!isRecord(params)) return invalid("request params must be an object");
  return { ok: true, value: { type: "request", id, method, params } };
}

export function validateServerFrame(value: unknown): ValidationResult<ServerFrame> {
  if (!isRecord(value)) return invalid("frame must be an object");
  const type = value.type;
  if (typeof type !== "string") return invalid("frame type is required");
  switch (type) {
    case "welcome":
      return validateWelcomePayload(value);
    case "request":
      return validateRequestPayload(value);
    case "ping":
      return { ok: true, value: { type: "ping" } };
    case "pong":
      return { ok: true, value: { type: "pong" } };
    default:
      return invalid(`unsupported server frame type "${type}"`);
  }
}

export function parseClientFrame(raw: string | Buffer): ValidationResult<ClientFrame> {
  const parsed = parseJson(raw);
  if (!parsed.ok) return parsed;
  return validateClientFrame(parsed.value);
}

export function parseServerFrame(raw: string | Buffer): ValidationResult<ServerFrame> {
  const parsed = parseJson(raw);
  if (!parsed.ok) return parsed;
  return validateServerFrame(parsed.value);
}
