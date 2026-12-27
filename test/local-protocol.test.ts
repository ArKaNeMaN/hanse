import { describe, expect, it } from "vitest";
import {
  closeForReason,
  encodeFrame,
  LOCAL_CLOSE_CODES,
  LOCAL_EVENT_QUEUE_MAX_BYTES,
  LOCAL_EVENT_QUEUE_MAX_EVENTS,
  LOCAL_HEARTBEAT_MS,
  LOCAL_MAX_INFLIGHT_RPC,
  LOCAL_MAX_MESSAGE_BYTES,
  LOCAL_MUTATION_RPC_TIMEOUT_MS,
  LOCAL_OFFLINE_TIMEOUT_MS,
  LOCAL_PROTOCOL_VERSION,
  LOCAL_READ_RPC_TIMEOUT_MS,
  LocalProtocolError,
  parseClientFrame,
  parseServerFrame,
  rpcTimeoutMsForMethod,
  validateClientFrame,
  validateHarnessSupport,
  validateHelloFrame,
  validateServerFrame,
} from "../src/local/protocol.js";

const baseHello = {
  type: "hello",
  protocol: 1,
  token: "plugin-token",
  pluginVersion: "0.1.0",
  harness: { id: "opencode", version: "1.19.3" },
  project: {
    id: "prj_1",
    name: "repo",
    directory: "/work/repo",
    worktree: "/work/repo",
  },
  label: "repo",
};

describe("local protocol constants", () => {
  it("exposes the frozen v1 limits and heartbeat/heartbeat budget", () => {
    expect(LOCAL_PROTOCOL_VERSION).toBe(1);
    expect(LOCAL_MAX_MESSAGE_BYTES).toBe(8 * 1024 * 1024);
    expect(LOCAL_HEARTBEAT_MS).toBe(20_000);
    expect(LOCAL_OFFLINE_TIMEOUT_MS).toBe(45_000);
    expect(LOCAL_MAX_INFLIGHT_RPC).toBe(32);
    expect(LOCAL_READ_RPC_TIMEOUT_MS).toBe(30_000);
    expect(LOCAL_MUTATION_RPC_TIMEOUT_MS).toBe(10_000);
    expect(LOCAL_EVENT_QUEUE_MAX_EVENTS).toBe(256);
    expect(LOCAL_EVENT_QUEUE_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(rpcTimeoutMsForMethod("messages.list")).toBe(30_000);
    expect(rpcTimeoutMsForMethod("sessions.status")).toBe(30_000);
    expect(rpcTimeoutMsForMethod("prompts.list")).toBe(30_000);
    expect(rpcTimeoutMsForMethod("messages.send")).toBe(10_000);
    expect(rpcTimeoutMsForMethod("permission.reply")).toBe(10_000);
  });

  it("maps explicit close codes and reasons", () => {
    expect(closeForReason("duplicate_replaced")).toEqual({
      code: 4001,
      reason: "duplicate_replaced",
    });
    expect(closeForReason("drain")).toEqual({ code: 1012, reason: "drain" });
    expect(closeForReason("message_too_large")).toEqual({
      code: 1009,
      reason: "message_too_large",
    });
    expect(closeForReason("protocol_error")).toEqual({ code: 1002, reason: "protocol_error" });
    expect(LOCAL_CLOSE_CODES.drain.code).toBe(1012);
    expect(LOCAL_CLOSE_CODES.duplicate_replaced.code).toBe(4001);
    expect(LOCAL_CLOSE_CODES.invalid_plugin_token.reason).toBe("invalid_plugin_token");
  });
});

describe("hello validation", () => {
  it("accepts a valid hello and normalizes optional fields", () => {
    const parsed = validateHelloFrame(baseHello);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toMatchObject({
      type: "hello",
      protocol: 1,
      harness: { id: "opencode", version: "1.19.3" },
      project: { id: "prj_1", directory: "/work/repo", name: "repo" },
      label: "repo",
    });
    expect(validateHarnessSupport(parsed.value)).toBeUndefined();

    const minimal = validateHelloFrame({
      ...baseHello,
      label: undefined,
      project: { id: "prj_1", directory: "/work/repo" },
    });
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.value.label).toBeUndefined();
      expect(minimal.value.project.name).toBeUndefined();
    }
  });

  it("rejects unsupported protocol and malformed structural fields", () => {
    const badProtocol = validateHelloFrame({ ...baseHello, protocol: 2 });
    expect(badProtocol.ok).toBe(false);
    if (!badProtocol.ok) {
      expect(badProtocol.error).toMatchObject({ code: "unsupported_protocol" });
      expect(badProtocol.error).toBeInstanceOf(LocalProtocolError);
    }
    for (const invalid of [
      { ...baseHello, type: "nope" },
      { ...baseHello, token: "" },
      { ...baseHello, token: "x".repeat(600) },
      { ...baseHello, pluginVersion: undefined },
      { ...baseHello, harness: { id: "opencode" } },
      { ...baseHello, project: { id: "prj_1", directory: "" } },
      { ...baseHello, project: { id: "prj_1", directory: "/x", name: "" } },
      { ...baseHello, label: "" },
      { ...baseHello, label: "x".repeat(300) },
    ]) {
      const result = validateHelloFrame(invalid);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_frame");
    }
  });

  it("validates harness/version support separately", () => {
    const base = validateHelloFrame(baseHello);
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    expect(
      validateHarnessSupport({ ...base.value, harness: { id: "codex", version: "1.0.0" } })?.code,
    ).toBe("harness_not_supported");
    expect(
      validateHarnessSupport({ ...base.value, harness: { id: "opencode", version: "1.20.0" } })
        ?.code,
    ).toBe("unsupported_harness_version");
    expect(
      validateHarnessSupport({ ...base.value, harness: { id: "opencode", version: "1.18.35" } }),
    ).toBeUndefined();
  });
});

describe("frame validation", () => {
  it("validates every client frame type", () => {
    const frames: unknown[] = [
      baseHello,
      { type: "response", id: "rpc_1", ok: true, result: { sessions: [] } },
      {
        type: "response",
        id: "rpc_2",
        ok: false,
        error: { code: "session_not_found", message: "gone" },
      },
      { type: "event", event: { type: "session.status", properties: {} } },
      { type: "events.dropped", count: 4, reason: "queue full" },
      { type: "ping" },
      { type: "pong" },
    ];
    for (const frame of frames) {
      const result = validateClientFrame(frame);
      expect(result.ok).toBe(true);
    }
  });

  it("rejects malformed frames and JSON", () => {
    const badFrames: unknown[] = [
      null,
      [],
      { type: 1 },
      { type: "hello" },
      { type: "response", id: "", ok: true },
      { type: "response", id: "x", ok: "yes" },
      { type: "response", id: "x", ok: false },
      { type: "response", id: "x", ok: false, error: { code: "", message: "" } },
      { type: "event" },
      { type: "event", event: "text" },
      { type: "events.dropped", count: 0 },
      { type: "events.dropped", count: 1.5 },
      { type: "events.dropped", count: -1 },
      { type: "unknown" },
    ];
    for (const frame of badFrames) {
      const result = validateClientFrame(frame);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_frame");
    }
    const invalidJson = parseClientFrame("{not json");
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) expect(invalidJson.error.code).toBe("invalid_json");

    const oversized = parseClientFrame(Buffer.alloc(LOCAL_MAX_MESSAGE_BYTES + 1, 0x20));
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.error.code).toBe("message_too_large");
  });

  it("validates server frames (welcome/request/ping/pong)", () => {
    const frames = [
      {
        type: "welcome",
        protocol: 1,
        targetId: "lt_1",
        capabilities: { "messages.read": true, "sessions.delete": false },
        heartbeatMs: 20_000,
      },
      { type: "request", id: "rpc_1", method: "sessions.list", params: {} },
      { type: "request", id: "rpc_2", method: "messages.send" },
      { type: "ping" },
      { type: "pong" },
    ];
    for (const frame of frames) {
      expect(validateServerFrame(frame).ok).toBe(true);
    }
    for (const frame of [
      { type: "welcome", protocol: 2, targetId: "lt_1", capabilities: {}, heartbeatMs: 1 },
      { type: "welcome", protocol: 1, targetId: "", capabilities: {}, heartbeatMs: 1 },
      {
        type: "welcome",
        protocol: 1,
        targetId: "lt_1",
        capabilities: { x: "yes" },
        heartbeatMs: 1,
      },
      { type: "welcome", protocol: 1, targetId: "lt_1", capabilities: {}, heartbeatMs: 0 },
      { type: "request", id: "", method: "sessions.list" },
      { type: "request", id: "rpc_1", method: "", params: {} },
      { type: "request", id: "rpc_1", method: "sessions.list", params: [] },
      { type: "response", id: "x", ok: true, result: 1 },
    ]) {
      expect(validateServerFrame(frame).ok).toBe(false);
    }
    const parsed = parseServerFrame(
      encodeFrame({
        type: "request",
        id: "rpc_1",
        method: "sessions.list",
        params: {},
      }),
    );
    expect(parsed.ok).toBe(true);
  });
});
