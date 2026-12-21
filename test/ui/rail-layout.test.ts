import { describe, expect, it } from "vitest";
import {
  CHAT_RAIL_BREAKPOINT_WIDE,
  CHAT_RAIL_LIMITS,
  CHAT_RAIL_STEP_LARGE_PX,
  CHAT_RAIL_STEP_PX,
  CHAT_RAIL_STORAGE_KEY,
  clampRailWidth,
  defaultRailWidth,
  parseChatRailLayout,
  railBounds,
} from "../../ui/chat/rail-layout.js";

describe("chat rail layout constants", () => {
  it("exports the storage key, breakpoint, steps, and absolute bounds", () => {
    expect(CHAT_RAIL_STORAGE_KEY).toBe("hanse:ui:chat-rails");
    expect(CHAT_RAIL_BREAKPOINT_WIDE).toBe(1536);
    expect(CHAT_RAIL_STEP_PX).toBe(16);
    expect(CHAT_RAIL_STEP_LARGE_PX).toBe(64);
    expect(CHAT_RAIL_LIMITS).toEqual({
      sessions: { min: 224, max: 416, maxWide: 480 },
      context: { min: 256, max: 352, maxWide: 384 },
    });
  });
});

describe("railBounds", () => {
  it("uses the normal max below 1536 and the wide max at 1536+", () => {
    expect(railBounds("sessions", 1360)).toEqual({ min: 224, max: 416 });
    expect(railBounds("sessions", 1535)).toEqual({ min: 224, max: 416 });
    expect(railBounds("sessions", 1536)).toEqual({ min: 224, max: 480 });
    expect(railBounds("context", 1360)).toEqual({ min: 256, max: 352 });
    expect(railBounds("context", 1535)).toEqual({ min: 256, max: 352 });
    expect(railBounds("context", 1536)).toEqual({ min: 256, max: 384 });
  });
});

describe("clampRailWidth", () => {
  it("rounds finite values and clamps to active bounds", () => {
    expect(clampRailWidth("sessions", 300, 1360)).toBe(300);
    expect(clampRailWidth("sessions", 300.4, 1360)).toBe(300);
    expect(clampRailWidth("sessions", 300.6, 1360)).toBe(301);
    expect(clampRailWidth("sessions", 100, 1360)).toBe(224);
    expect(clampRailWidth("sessions", 999, 1360)).toBe(416);
    expect(clampRailWidth("sessions", 999, 1536)).toBe(480);
    expect(clampRailWidth("context", 300.6, 1360)).toBe(301);
    expect(clampRailWidth("context", 100, 1360)).toBe(256);
    expect(clampRailWidth("context", 999, 1360)).toBe(352);
    expect(clampRailWidth("context", 999, 1536)).toBe(384);
  });

  it("falls back to the minimum for non-finite values", () => {
    expect(clampRailWidth("sessions", Number.NaN, 1360)).toBe(224);
    expect(clampRailWidth("sessions", Number.POSITIVE_INFINITY, 1360)).toBe(224);
    expect(clampRailWidth("context", Number.NEGATIVE_INFINITY, 1536)).toBe(256);
  });
});

describe("defaultRailWidth", () => {
  it("uses responsive sessions defaults and a fixed context default", () => {
    expect(defaultRailWidth("sessions", 1360)).toBe(272);
    expect(defaultRailWidth("sessions", 1535)).toBe(272);
    expect(defaultRailWidth("sessions", 1536)).toBe(408);
    expect(defaultRailWidth("sessions", 1920)).toBe(408);
    expect(defaultRailWidth("context", 1360)).toBe(320);
    expect(defaultRailWidth("context", 1536)).toBe(320);
  });
});

describe("parseChatRailLayout", () => {
  it("returns an empty layout for null, malformed JSON, arrays, and primitives", () => {
    expect(parseChatRailLayout(null)).toEqual({});
    expect(parseChatRailLayout("")).toEqual({});
    expect(parseChatRailLayout("{")).toEqual({});
    expect(parseChatRailLayout("[]")).toEqual({});
    expect(parseChatRailLayout("[1,2]")).toEqual({});
    expect(parseChatRailLayout('"text"')).toEqual({});
    expect(parseChatRailLayout("123")).toEqual({});
    expect(parseChatRailLayout("true")).toEqual({});
    expect(parseChatRailLayout("null")).toEqual({});
  });

  it("parses valid widths and booleans", () => {
    expect(
      parseChatRailLayout(
        JSON.stringify({
          sessionsWidth: 300,
          contextWidth: 320.6,
          sessionsCollapsed: true,
          contextCollapsed: false,
        }),
      ),
    ).toEqual({
      sessionsWidth: 300,
      contextWidth: 321,
      sessionsCollapsed: true,
      contextCollapsed: false,
    });
  });

  it("clamps finite widths to the absolute wide bounds", () => {
    expect(parseChatRailLayout(JSON.stringify({ sessionsWidth: 100 }))).toEqual({
      sessionsWidth: 224,
    });
    expect(parseChatRailLayout(JSON.stringify({ sessionsWidth: 999 }))).toEqual({
      sessionsWidth: 480,
    });
    expect(parseChatRailLayout(JSON.stringify({ sessionsWidth: 450 }))).toEqual({
      sessionsWidth: 450,
    });
    expect(parseChatRailLayout(JSON.stringify({ contextWidth: 100 }))).toEqual({
      contextWidth: 256,
    });
    expect(parseChatRailLayout(JSON.stringify({ contextWidth: 999 }))).toEqual({
      contextWidth: 384,
    });
    expect(parseChatRailLayout(JSON.stringify({ contextWidth: 370 }))).toEqual({
      contextWidth: 370,
    });
  });

  it("ignores wrong-type fields and non-finite values", () => {
    expect(
      parseChatRailLayout(
        JSON.stringify({
          sessionsWidth: "300",
          contextWidth: null,
          sessionsCollapsed: "true",
          contextCollapsed: 1,
        }),
      ),
    ).toEqual({});
    expect(parseChatRailLayout('{"sessionsWidth":1e999,"contextWidth":-1e999}')).toEqual({});
    expect(
      parseChatRailLayout(
        JSON.stringify({ sessionsWidth: 280, sessionsCollapsed: "yes", contextCollapsed: true }),
      ),
    ).toEqual({ sessionsWidth: 280, contextCollapsed: true });
  });

  it("ignores unknown fields", () => {
    expect(
      parseChatRailLayout(
        JSON.stringify({ unknown: "ignored", sessionsWidth: 300, contextCollapsed: true }),
      ),
    ).toEqual({ sessionsWidth: 300, contextCollapsed: true });
  });
});
