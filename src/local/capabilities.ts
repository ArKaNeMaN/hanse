import type { ChatCapabilities } from "../shared/chat-contract.js";

export const OPENCODE_HARNESS_ID = "opencode";

/** Supported OpenCode local-plugin range: 1.18.x through 1.19.x. */
export const OPENCODE_V1_RANGE = Object.freeze({
  harness: OPENCODE_HARNESS_ID,
  major: 1,
  minMinor: 18,
  maxMinor: 19,
  min: "1.18.0",
  max: "1.19.x",
  label: "1.18.x-1.19.x",
} as const);

export class UnsupportedOpencodeVersionError extends Error {
  readonly code = "unsupported_harness_version";
  readonly version: string;

  constructor(version: string) {
    super(
      `opencode version "${version}" is outside the supported ${OPENCODE_V1_RANGE.label} range`,
    );
    this.name = "UnsupportedOpencodeVersionError";
    this.version = version;
  }
}

const VERSION_PATTERN = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/;

export function isSupportedOpencodeVersion(version: string): boolean {
  const match = VERSION_PATTERN.exec(version);
  if (match === null) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (
    major === OPENCODE_V1_RANGE.major &&
    minor >= OPENCODE_V1_RANGE.minMinor &&
    minor <= OPENCODE_V1_RANGE.maxMinor
  );
}

const OPENCODE_CAPABILITIES: ChatCapabilities = Object.freeze({
  "sessions.list": true,
  "sessions.create": true,
  "sessions.delete": false,
  "sessions.tree": true,
  "sessions.status": true,
  "messages.read": true,
  "messages.send": true,
  "messages.pagination": true,
  "events.stream": true,
  "turn.snapshot": true,
  "turn.abort": true,
  "turn.queue": true,
  "parts.reasoning": true,
  "parts.tools": true,
  "parts.diffs": true,
  "parts.files": true,
  "parts.plan": false,
  "attachments.upload": false,
  "interactions.questions": true,
  "interactions.permissions": true,
  "interactions.savedPermissions": false,
  "commands.list": false,
  "commands.run": false,
  "context.usage": false,
  "context.compaction": false,
  "context.todo": false,
  "target.processLifecycle": false,
  "target.image": false,
  "target.previews": false,
  "target.sshApprovals": false,
  "target.handoffs": false,
  "target.notices": false,
  "target.ide": false,
  "target.settings": false,
  "target.terminal": false,
  "target.master": false,
});

/** Capability manifest for an OpenCode 1.18.x-1.19.x local target. */
export function opencodeCapabilities(version: string): ChatCapabilities {
  if (!isSupportedOpencodeVersion(version)) {
    throw new UnsupportedOpencodeVersionError(version);
  }
  return OPENCODE_CAPABILITIES;
}
