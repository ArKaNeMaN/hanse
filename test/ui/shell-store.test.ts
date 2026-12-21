import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIDEBAR_COMPACT_STORAGE_KEY, useShellStore } from "../../ui/stores/shell.js";

function createStore(): ReturnType<typeof useShellStore> {
  const pinia = createPinia();
  setActivePinia(pinia);
  return useShellStore(pinia);
}

let cleanup: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  document.body.innerHTML = "";
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  document.body.innerHTML = "";
});

describe("useShellStore compact state", () => {
  it("defaults to expanded and leaves the root attribute unset", () => {
    const store = createStore();
    expect(store.compact).toBe(false);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-sidebar")).toBe(false);
  });

  it("reads a persisted compact value and applies the root attribute at creation", () => {
    localStorage.setItem(SIDEBAR_COMPACT_STORAGE_KEY, "1");
    const store = createStore();
    expect(store.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
  });

  it("falls back to expanded for missing or malformed stored values", () => {
    for (const raw of ["0", "true", "yes", "", "compact"]) {
      localStorage.clear();
      delete document.documentElement.dataset.sidebar;
      localStorage.setItem(SIDEBAR_COMPACT_STORAGE_KEY, raw);
      const store = createStore();
      expect(store.compact).toBe(false);
      expect(document.documentElement.dataset.sidebar).toBeUndefined();
      expect(document.documentElement.hasAttribute("data-sidebar")).toBe(false);
    }
  });

  it("toggles the root attribute and persists 1/0", () => {
    const store = createStore();

    store.toggleCompact();
    expect(store.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
    expect(localStorage.getItem(SIDEBAR_COMPACT_STORAGE_KEY)).toBe("1");

    store.toggleCompact();
    expect(store.compact).toBe(false);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-sidebar")).toBe(false);
    expect(localStorage.getItem(SIDEBAR_COMPACT_STORAGE_KEY)).toBe("0");
  });

  it("setCompact applies and persists explicit values", () => {
    const store = createStore();
    store.setCompact(true);
    expect(store.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
    expect(localStorage.getItem(SIDEBAR_COMPACT_STORAGE_KEY)).toBe("1");

    store.setCompact(false);
    expect(store.compact).toBe(false);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    expect(localStorage.getItem(SIDEBAR_COMPACT_STORAGE_KEY)).toBe("0");
  });

  it("keeps working when storage reads and writes throw", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    const store = createStore();
    expect(store.compact).toBe(false);
    expect(getItem).toHaveBeenCalled();

    expect(() => store.setCompact(true)).not.toThrow();
    expect(store.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
    expect(setItem).toHaveBeenCalled();

    expect(() => store.toggleCompact()).not.toThrow();
    expect(store.compact).toBe(false);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
  });

  it("applies the current compact value on install and is safe without #shell", () => {
    localStorage.setItem(SIDEBAR_COMPACT_STORAGE_KEY, "1");
    const store = createStore();
    delete document.documentElement.dataset.sidebar;

    cleanup = store.install();
    expect(document.documentElement.dataset.sidebar).toBe("compact");

    delete document.documentElement.dataset.sidebar;
    store.setCompact(false);
    cleanup();
    cleanup = store.install();
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
  });

  it("is safe without a document", () => {
    vi.stubGlobal("document", undefined);
    const store = createStore();
    expect(store.compact).toBe(false);
    expect(() => store.setCompact(true)).not.toThrow();
    expect(store.compact).toBe(true);
    const uninstall = store.install();
    expect(typeof uninstall).toBe("function");
    uninstall();
  });
});
