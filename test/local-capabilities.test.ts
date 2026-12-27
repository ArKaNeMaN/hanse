import { describe, expect, it } from "vitest";
import {
  isSupportedOpencodeVersion,
  OPENCODE_V1_RANGE,
  opencodeCapabilities,
  UnsupportedOpencodeVersionError,
} from "../src/local/capabilities.js";
import { supports } from "../src/shared/chat-contract.js";

const TRUE_CAPABILITIES = [
  "sessions.list",
  "sessions.create",
  "sessions.tree",
  "sessions.status",
  "messages.read",
  "messages.send",
  "messages.pagination",
  "events.stream",
  "turn.snapshot",
  "turn.abort",
  "turn.queue",
  "parts.reasoning",
  "parts.tools",
  "parts.diffs",
  "parts.files",
  "interactions.questions",
  "interactions.permissions",
] as const;

const FALSE_CAPABILITIES = [
  "sessions.delete",
  "attachments.upload",
  "interactions.savedPermissions",
  "commands.list",
  "commands.run",
  "context.usage",
  "context.compaction",
  "context.todo",
  "parts.plan",
  "target.notices",
  "target.processLifecycle",
  "target.image",
  "target.previews",
  "target.sshApprovals",
  "target.handoffs",
  "target.ide",
  "target.settings",
  "target.terminal",
  "target.master",
] as const;

describe("opencode local capabilities", () => {
  it("accepts OpenCode 1.18.x and 1.19.x only", () => {
    expect(OPENCODE_V1_RANGE.label).toBe("1.18.x-1.19.x");
    for (const version of ["1.18.0", "1.18.35", "1.19.3", "1.19.99"]) {
      expect(isSupportedOpencodeVersion(version)).toBe(true);
    }
    for (const version of [
      "",
      "1.17.9",
      "1.20.0",
      "1.18",
      "1.18.3-beta.1",
      "2.0.0",
      "v1.18.0",
      "garbage",
    ]) {
      expect(isSupportedOpencodeVersion(version)).toBe(false);
    }
  });

  it("returns the exact manifest and rejects unsupported versions", () => {
    for (const version of ["1.18.35", "1.19.3"]) {
      const capabilities = opencodeCapabilities(version);
      for (const id of TRUE_CAPABILITIES) {
        expect(supports(capabilities, id)).toBe(true);
      }
      for (const id of FALSE_CAPABILITIES) {
        expect(supports(capabilities, id)).toBe(false);
      }
      expect(Object.values(capabilities)).toHaveLength(
        TRUE_CAPABILITIES.length + FALSE_CAPABILITIES.length,
      );
      expect(Object.values(capabilities).filter(Boolean)).toHaveLength(TRUE_CAPABILITIES.length);
    }
    expect(() => opencodeCapabilities("1.17.9")).toThrow(UnsupportedOpencodeVersionError);
    try {
      opencodeCapabilities("1.20.0");
    } catch (error) {
      expect(error).toMatchObject({
        code: "unsupported_harness_version",
        version: "1.20.0",
      });
    }
  });
});
