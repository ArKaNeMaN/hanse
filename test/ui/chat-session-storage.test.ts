import { beforeEach, describe, expect, it } from "vitest";
import {
  clearChatSessionState,
  clearChatWorkspaceState,
  clearImageIntent,
  imageIntentStorageKey,
  readImageIntent,
  writeImageIntent,
} from "../../ui/chat/session-storage.js";

const ALPHA = { app: "alpha", project: "p" };
const BETA = { app: "beta", project: "p" };

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("chat session storage", () => {
  it("namespaces image intent by app/project", () => {
    writeImageIntent(ALPHA, { action: "build_start", startedAt: 123 });

    expect(imageIntentStorageKey(ALPHA)).toBe("hanse.chat.imageIntent:p:alpha");
    expect(readImageIntent(ALPHA)).toEqual({ action: "build_start", startedAt: 123 });
    expect(readImageIntent(BETA)).toBeNull();
  });

  it("uses an explicit scope key for local targets", () => {
    const local = { key: "local:lt_a", kind: "local" as const };
    writeImageIntent(local, { action: "rebuild", startedAt: 99 });
    expect(imageIntentStorageKey(local)).toBe("hanse.chat.imageIntent:local:lt_a");
    expect(readImageIntent(local)).toEqual({ action: "rebuild", startedAt: 99 });
    expect(readImageIntent({ key: "local:lt_b", kind: "local" })).toBeNull();
    clearChatWorkspaceState(local);
    expect(readImageIntent(local)).toBeNull();
  });

  it("round-trips the rebuild-only image intent", () => {
    writeImageIntent(ALPHA, { action: "rebuild", startedAt: 321 });

    expect(readImageIntent(ALPHA)).toEqual({ action: "rebuild", startedAt: 321 });
  });

  it("clears image intent for one session without touching another workspace", () => {
    writeImageIntent(ALPHA, { action: "rebuild_restart", startedAt: 5 });
    writeImageIntent(BETA, { action: "build_start", startedAt: 7 });

    clearChatSessionState(ALPHA, "s1");

    expect(readImageIntent(ALPHA)).toBeNull();
    expect(readImageIntent(BETA)).toEqual({ action: "build_start", startedAt: 7 });
  });

  it("clears every chat key for one workspace on route leave/app switch", () => {
    writeImageIntent(ALPHA, { action: "build_start", startedAt: 1 });
    writeImageIntent(BETA, { action: "build_start", startedAt: 2 });

    clearChatWorkspaceState(ALPHA);

    expect(readImageIntent(ALPHA)).toBeNull();
    expect(readImageIntent(BETA)).toEqual({ action: "build_start", startedAt: 2 });
  });

  it("ignores malformed image intent and storage failures", () => {
    const key = imageIntentStorageKey(ALPHA);
    if (key !== null) {
      window.sessionStorage.setItem(key, "{not json");
    }
    expect(readImageIntent(ALPHA)).toBeNull();
    clearImageIntent(ALPHA);
    expect(readImageIntent(ALPHA)).toBeNull();
  });
});
