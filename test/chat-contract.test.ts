import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_CONTRACT_VERSION,
  type ChatCapabilities,
  type ChatCapabilityId,
  type ChatEvent,
  type ChatMessageRecord,
  type ChatPermissionRequest,
  type ChatPromptsResult,
  type ChatQuestionRequest,
  type ChatSessionSummary,
  type ChatTargetDescriptor,
  type ChatTurnSnapshot,
  supports,
} from "../src/shared/chat-contract.js";

describe("chat contract", () => {
  it("stays pure and browser-safe", () => {
    const source = readFileSync(path.join(process.cwd(), "src/shared/chat-contract.ts"), "utf8");
    expect(source).not.toMatch(/(?:from|import)\s*\(?\s*["']node:/);
    expect(source).not.toMatch(/(?:from|import)\s*\(?\s*["'][^"']*(?:opencode|http|ui\/)/);
  });

  it("exports contract version 1 and evaluates capabilities strictly", () => {
    expect(CHAT_CONTRACT_VERSION).toBe(1);
    const capabilities: ChatCapabilities = {
      "sessions.list": true,
      "sessions.delete": false,
      "context.todo": true,
      "target.notices": false,
      "unknown.feature": true,
    };
    expect(supports(capabilities, "sessions.list")).toBe(true);
    expect(supports(capabilities, "context.todo")).toBe(true);
    expect(supports(capabilities, "sessions.delete")).toBe(false);
    expect(supports(capabilities, "target.notices")).toBe(false);
    expect(supports(capabilities, "missing")).toBe(false);
    expect(supports(capabilities, "unknown.feature")).toBe(true);
    expect(supports({ "sessions.list": undefined }, "sessions.list")).toBe(false);
  });

  it("models the canonical target descriptor and wire types structurally", () => {
    const capabilityIds: ChatCapabilityId[] = [
      "sessions.list",
      "sessions.delete",
      "interactions.savedPermissions",
      "context.todo",
      "target.notices",
      "target.master",
    ];
    expect(new Set(capabilityIds).size).toBe(capabilityIds.length);

    const target: ChatTargetDescriptor = {
      id: "lt_1",
      kind: "local",
      harness: { id: "opencode", version: "1.19.3" },
      label: "repo",
      machine: "laptop",
      project: { id: "prj_1", name: "repo", directory: "/home/operator/repo" },
      contractVersion: CHAT_CONTRACT_VERSION,
      capabilities: { "messages.read": true, "commands.list": false },
      online: true,
      connectedAt: "2026-12-27T00:00:00.000Z",
      lastSeenAt: "2026-12-27T00:01:00.000Z",
    };
    expect(target.kind).toBe("local");
    expect(target.capabilities["commands.list"]).toBe(false);

    const session: ChatSessionSummary = {
      id: "ses_1",
      title: "Fix tests",
      parentID: "ses_0",
      time: { created: 1, updated: 2 },
      status: { type: "busy", attempt: 1 },
    };
    expect(session.status?.type).toBe("busy");

    const message: ChatMessageRecord = {
      info: { id: "msg_1", role: "assistant" },
      parts: [{ type: "text", text: "hello" }],
    };
    expect(message.parts[0]?.type).toBe("text");

    const question: ChatQuestionRequest = {
      key: "v1:q1",
      id: "q1",
      sessionID: "ses_1",
      questions: [
        {
          header: "Pick",
          question: "Which?",
          options: [{ label: "A", description: "" }],
          multiple: false,
          custom: true,
        },
      ],
      source: "v1",
      tooLarge: false,
    };
    const permission: ChatPermissionRequest = {
      key: "v1:p1",
      id: "p1",
      sessionID: "ses_1",
      permission: "bash",
      patterns: ["ls"],
      metadata: { command: "ls", nested: [true, null] },
      always: ["ls"],
      source: "v1",
    };
    const prompts: ChatPromptsResult = {
      questions: [question],
      permissions: [permission],
      truncated: false,
    };
    expect(prompts.questions[0]?.id).toBe("q1");

    const turn: ChatTurnSnapshot = {
      sessionID: "ses_1",
      status: { type: "idle" },
      turnContinues: false,
      runningPromptID: null,
      activePromptID: null,
      queuedPromptIDs: [],
      queuedTruncated: false,
      settling: false,
      revision: "rev",
    };
    expect(turn.status.type).toBe("idle");

    const events: ChatEvent[] = [
      { type: "stream.ready" },
      { type: "session.status", sessionID: "ses_1", status: { type: "idle" } },
      { type: "question.asked", request: question },
      { type: "stream.warning", code: "stream_budget", message: "dropped" },
    ];
    expect(events.map((event) => event.type)).toEqual([
      "stream.ready",
      "session.status",
      "question.asked",
      "stream.warning",
    ]);
  });
});
