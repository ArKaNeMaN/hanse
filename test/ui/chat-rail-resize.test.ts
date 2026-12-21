import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ChatRail } from "../../ui/chat/rail-layout.js";
import ChatRailResizeHandle from "../../ui/components/chat/ChatRailResizeHandle.vue";
import { useChatLayoutStore } from "../../ui/stores/chat-layout.js";

const KEY = "hanse:ui:chat-rails";
const ORIGINAL_WIDTH = window.innerWidth;
const mounted: VueWrapper[] = [];

function setViewport(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

function rect(width: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width,
    height: 100,
    top: 0,
    right: width,
    bottom: 100,
    left: 0,
    toJSON() {
      return { x: this.x, y: this.y, width: this.width, height: this.height };
    },
  } as DOMRect;
}

function setupShell(): void {
  document.body.innerHTML = `
    <section id="chat-shell">
      <aside class="chat-sessions"></aside>
      <div class="chat-main"></div>
      <aside class="chat-context"></aside>
    </section>
  `;
}

function stubRailWidth(selector: string, width: number): void {
  const rail = document.querySelector(selector);
  if (!(rail instanceof HTMLElement)) {
    throw new Error(`missing rail ${selector}`);
  }
  rail.getBoundingClientRect = () => rect(width);
}

function mountHandle(rail: ChatRail) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(ChatRailResizeHandle, {
    props: { rail },
    global: { plugins: [pinia] },
    attachTo: document.getElementById("chat-shell") ?? document.body,
  });
  mounted.push(wrapper);
  let released = false;
  function release(): void {
    if (released) return;
    released = true;
    const index = mounted.indexOf(wrapper);
    if (index >= 0) mounted.splice(index, 1);
    wrapper.unmount();
  }
  return {
    wrapper,
    element: wrapper.element as HTMLElement,
    store: useChatLayoutStore(pinia),
    release,
  };
}

function keydown(element: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  element.dispatchEvent(event);
  return event;
}

function pointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: MouseEventInit,
): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  localStorage.clear();
  setViewport(1440);
  setupShell();
});

afterEach(() => {
  while (mounted.length > 0) {
    mounted.pop()?.unmount();
  }
  setViewport(ORIGINAL_WIDTH);
  localStorage.clear();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ChatRailResizeHandle semantics", () => {
  it("exposes separator roles, labels, controls, bounds, and current values", () => {
    const sessions = mountHandle("sessions");
    expect(sessions.wrapper.classes()).toEqual(["chat-rail-resize", "chat-rail-resize--sessions"]);
    expect(sessions.wrapper.attributes()).toMatchObject({
      "data-chat-resize-handle": "sessions",
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": "Resize sessions sidebar",
      "aria-controls": "chat-sessions",
      "aria-valuemin": "224",
      "aria-valuemax": "416",
      "aria-valuenow": "272",
      "aria-valuetext": "272 pixels",
      tabindex: "0",
    });
    sessions.release();

    setupShell();
    const context = mountHandle("context");
    expect(context.wrapper.classes()).toEqual(["chat-rail-resize", "chat-rail-resize--context"]);
    expect(context.wrapper.attributes()).toMatchObject({
      "data-chat-resize-handle": "context",
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": "Resize context sidebar",
      "aria-controls": "chat-context",
      "aria-valuemin": "256",
      "aria-valuemax": "352",
      "aria-valuenow": "320",
      "aria-valuetext": "320 pixels",
      tabindex: "0",
    });
    context.release();
  });

  it("updates active bounds and wide defaults when the viewport crosses 1536", async () => {
    const { wrapper, store, release } = mountHandle("sessions");
    expect(wrapper.attributes("aria-valuenow")).toBe("272");
    expect(wrapper.attributes("aria-valuemax")).toBe("416");

    setViewport(1536);
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(wrapper.attributes("aria-valuemax")).toBe("480");
    expect(wrapper.attributes("aria-valuenow")).toBe("408");
    expect(wrapper.attributes("aria-valuetext")).toBe("408 pixels");

    keydown(wrapper.element, { key: "End" });
    await nextTick();
    expect(store.sessionsWidth).toBe(480);
    expect(wrapper.attributes("aria-valuenow")).toBe("480");
    release();
  });

  it("keeps ARIA values in sync with stored widths clamped to active bounds", async () => {
    localStorage.setItem(KEY, JSON.stringify({ sessionsWidth: 460 }));
    const { wrapper, release } = mountHandle("sessions");
    expect(wrapper.attributes("aria-valuenow")).toBe("416");
    expect(wrapper.attributes("aria-valuetext")).toBe("416 pixels");

    setViewport(1536);
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(wrapper.attributes("aria-valuenow")).toBe("460");
    release();
  });

  it("clamps stored context widths to the active bounds", () => {
    localStorage.setItem(KEY, JSON.stringify({ contextWidth: 370 }));
    const { wrapper, release } = mountHandle("context");
    expect(wrapper.attributes("aria-valuenow")).toBe("352");
    release();
  });
});

describe("ChatRailResizeHandle keyboard", () => {
  it("resizes sessions by arrow, Shift+arrow, Home, and End and persists", async () => {
    const { wrapper, element, store, release } = mountHandle("sessions");

    expect(keydown(element, { key: "ArrowRight" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(288);
    expect(wrapper.attributes("aria-valuenow")).toBe("288");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ sessionsWidth: 288 });

    expect(keydown(element, { key: "ArrowLeft" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(272);

    expect(keydown(element, { key: "ArrowRight", shiftKey: true }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(336);

    expect(keydown(element, { key: "Home" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(224);

    expect(keydown(element, { key: "End" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(416);

    expect(keydown(element, { key: "ArrowLeft", shiftKey: true }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.sessionsWidth).toBe(352);
    expect(wrapper.attributes("aria-valuenow")).toBe("352");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ sessionsWidth: 352 });

    const ignored = keydown(element, { key: "Enter" });
    expect(ignored.defaultPrevented).toBe(false);
    await nextTick();
    expect(store.sessionsWidth).toBe(352);
    release();
  });

  it("resizes context in the opposite arrow direction and supports Home/End", async () => {
    const { wrapper, element, store, release } = mountHandle("context");

    expect(keydown(element, { key: "ArrowLeft" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.contextWidth).toBe(336);

    expect(keydown(element, { key: "ArrowRight" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.contextWidth).toBe(320);

    expect(keydown(element, { key: "ArrowRight", shiftKey: true }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.contextWidth).toBe(256);

    expect(keydown(element, { key: "End" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.contextWidth).toBe(352);

    expect(keydown(element, { key: "Home" }).defaultPrevented).toBe(true);
    await nextTick();
    expect(store.contextWidth).toBe(256);
    expect(wrapper.attributes("aria-valuenow")).toBe("256");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ contextWidth: 256 });

    const ignored = keydown(element, { key: "a" });
    expect(ignored.defaultPrevented).toBe(false);
    release();
  });
});

describe("ChatRailResizeHandle pointer drag", () => {
  it("starts from the measured rendered width, updates live without persisting, and persists on pointerup", async () => {
    stubRailWidth(".chat-sessions", 300);
    const { element, store, release } = mountHandle("sessions");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const shell = document.getElementById("chat-shell");
    if (shell === null) throw new Error("missing shell");

    const secondary = pointer(element, "pointerdown", { button: 2, clientX: 500 });
    expect(secondary.defaultPrevented).toBe(false);
    expect(shell.dataset.resizing).toBeUndefined();

    const down = pointer(element, "pointerdown", { button: 0, clientX: 500 });
    expect(down.defaultPrevented).toBe(true);
    expect(shell.dataset.resizing).toBe("sessions");

    pointer(window, "pointermove", { clientX: 530 });
    await nextTick();
    expect(store.sessionsWidth).toBe(330);
    expect(localStorage.getItem(KEY)).toBeNull();

    pointer(window, "pointermove", { clientX: 0 });
    await nextTick();
    expect(store.sessionsWidth).toBe(224);

    pointer(window, "pointermove", { clientX: 530 });
    await nextTick();
    expect(store.sessionsWidth).toBe(330);

    pointer(window, "pointerup", { clientX: 530 });
    expect(shell.dataset.resizing).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ sessionsWidth: 330 });
    expect(removeSpy).toHaveBeenCalledWith("pointermove", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointerup", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointercancel", expect.any(Function));

    pointer(window, "pointermove", { clientX: 700 });
    await nextTick();
    expect(store.sessionsWidth).toBe(330);
    release();
  });

  it("uses the wide default width when the rail is unmeasured and the store width is null", async () => {
    setViewport(1536);
    const { element, store, release } = mountHandle("sessions");
    pointer(element, "pointerdown", { button: 0, clientX: 100 });
    pointer(window, "pointermove", { clientX: 110 });
    await nextTick();
    expect(store.sessionsWidth).toBe(418);
    pointer(window, "pointerup", { clientX: 110 });
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ sessionsWidth: 418 });
    release();
  });

  it("resizes context in reverse on pointer drag and persists on pointercancel", async () => {
    stubRailWidth(".chat-context", 320);
    const { element, store, release } = mountHandle("context");
    const shell = document.getElementById("chat-shell");
    if (shell === null) throw new Error("missing shell");

    pointer(element, "pointerdown", { button: 0, clientX: 500 });
    expect(shell.dataset.resizing).toBe("context");
    pointer(window, "pointermove", { clientX: 480 });
    await nextTick();
    expect(store.contextWidth).toBe(340);
    expect(localStorage.getItem(KEY)).toBeNull();

    pointer(window, "pointercancel", { clientX: 480 });
    expect(shell.dataset.resizing).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ contextWidth: 340 });

    pointer(window, "pointermove", { clientX: 400 });
    await nextTick();
    expect(store.contextWidth).toBe(340);
    release();
  });

  it("cleans up drag listeners, data-resizing, and the resize listener on unmount", async () => {
    const { element, store, release } = mountHandle("sessions");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const shell = document.getElementById("chat-shell");
    if (shell === null) throw new Error("missing shell");

    pointer(element, "pointerdown", { button: 0, clientX: 400 });
    expect(shell.dataset.resizing).toBe("sessions");

    release();
    expect(shell.dataset.resizing).toBeUndefined();
    expect(removeSpy).toHaveBeenCalledWith("pointermove", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointerup", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointercancel", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("resize", expect.any(Function));

    pointer(window, "pointermove", { clientX: 700 });
    await flushPromises();
    expect(store.sessionsWidth).toBeNull();
  });
});
