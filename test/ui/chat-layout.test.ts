import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_RAIL_STORAGE_KEY } from "../../ui/chat/rail-layout.js";
import { useChatLayoutStore } from "../../ui/stores/chat-layout.js";

function createStore(): ReturnType<typeof useChatLayoutStore> {
  const pinia = createPinia();
  setActivePinia(pinia);
  return useChatLayoutStore(pinia);
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useChatLayoutStore defaults and persistence", () => {
  it("defaults widths to null and both rails to expanded", () => {
    const store = createStore();
    expect(store.sessionsWidth).toBeNull();
    expect(store.contextWidth).toBeNull();
    expect(store.sessionsCollapsed).toBe(false);
    expect(store.contextCollapsed).toBe(false);
  });

  it("reads a persisted layout and round-trips through localStorage", () => {
    localStorage.setItem(
      CHAT_RAIL_STORAGE_KEY,
      JSON.stringify({
        sessionsWidth: 310,
        contextWidth: 330,
        sessionsCollapsed: true,
        contextCollapsed: true,
      }),
    );
    const store = createStore();
    expect(store.sessionsWidth).toBe(310);
    expect(store.contextWidth).toBe(330);
    expect(store.sessionsCollapsed).toBe(true);
    expect(store.contextCollapsed).toBe(true);

    store.setRailWidth("sessions", 300);
    store.setRailWidth("context", 340);
    store.setCollapsed("sessions", false);
    store.setCollapsed("context", true);

    const raw = localStorage.getItem(CHAT_RAIL_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw ?? "{}")).toEqual({
      sessionsWidth: 300,
      contextWidth: 340,
      contextCollapsed: true,
    });
  });

  it("falls back safely for malformed, wrong-type, out-of-range, and non-finite storage", () => {
    for (const raw of [
      "{",
      "[]",
      "null",
      '"text"',
      "123",
      JSON.stringify({
        sessionsWidth: "300",
        contextWidth: null,
        sessionsCollapsed: "true",
        contextCollapsed: 1,
      }),
      '{"sessionsWidth":1e999,"contextWidth":-1e999}',
    ]) {
      localStorage.setItem(CHAT_RAIL_STORAGE_KEY, raw);
      const store = createStore();
      expect(store.sessionsWidth).toBeNull();
      expect(store.contextWidth).toBeNull();
      expect(store.sessionsCollapsed).toBe(false);
      expect(store.contextCollapsed).toBe(false);
    }

    localStorage.setItem(
      CHAT_RAIL_STORAGE_KEY,
      JSON.stringify({
        sessionsWidth: 100,
        contextWidth: 999,
        sessionsCollapsed: true,
        contextCollapsed: false,
      }),
    );
    const clamped = createStore();
    expect(clamped.sessionsWidth).toBe(224);
    expect(clamped.contextWidth).toBe(384);
    expect(clamped.sessionsCollapsed).toBe(true);
    expect(clamped.contextCollapsed).toBe(false);
  });

  it("clamps setRailWidth to absolute wide bounds and can skip persistence", () => {
    const store = createStore();
    store.setRailWidth("sessions", 9999, { persist: false });
    expect(store.sessionsWidth).toBe(480);
    expect(localStorage.getItem(CHAT_RAIL_STORAGE_KEY)).toBeNull();

    store.setRailWidth("context", 1);
    expect(store.contextWidth).toBe(256);
    expect(JSON.parse(localStorage.getItem(CHAT_RAIL_STORAGE_KEY) ?? "{}")).toEqual({
      sessionsWidth: 480,
      contextWidth: 256,
    });

    store.setRailWidth("sessions", 300.6);
    expect(store.sessionsWidth).toBe(301);
    store.setRailWidth("context", Number.NaN);
    expect(store.contextWidth).toBe(256);
  });

  it("persists collapsed flags and omits defaults from the stored JSON", () => {
    const store = createStore();

    store.setCollapsed("sessions", true);
    expect(store.sessionsCollapsed).toBe(true);
    expect(JSON.parse(localStorage.getItem(CHAT_RAIL_STORAGE_KEY) ?? "{}")).toEqual({
      sessionsCollapsed: true,
    });

    store.toggleCollapsed("sessions");
    expect(store.sessionsCollapsed).toBe(false);
    expect(JSON.parse(localStorage.getItem(CHAT_RAIL_STORAGE_KEY) ?? "{}")).toEqual({});

    store.toggleCollapsed("context");
    expect(store.contextCollapsed).toBe(true);
    store.setCollapsed("context", false);

    const fresh = createStore();
    fresh.persist();
    expect(JSON.parse(localStorage.getItem(CHAT_RAIL_STORAGE_KEY) ?? "{}")).toEqual({});
  });

  it("stays safe when storage reads and writes throw", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    const store = createStore();
    expect(store.sessionsWidth).toBeNull();
    expect(store.contextWidth).toBeNull();
    expect(store.sessionsCollapsed).toBe(false);
    expect(store.contextCollapsed).toBe(false);
    expect(getItem).toHaveBeenCalled();

    expect(() => store.setRailWidth("sessions", 300)).not.toThrow();
    expect(store.sessionsWidth).toBe(300);
    expect(() => store.setCollapsed("context", true)).not.toThrow();
    expect(store.contextCollapsed).toBe(true);
    expect(() => store.persist()).not.toThrow();
    expect(setItem).toHaveBeenCalled();
  });
});
