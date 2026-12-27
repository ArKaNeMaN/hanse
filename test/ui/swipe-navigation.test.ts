import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installSwipeNavigation,
  isBlockedSwipeStart,
  resolveSwipeAction,
  SWIPE_AXIS_LOCK_PX,
  SWIPE_CONTEXT_MAX_WIDTH,
  SWIPE_DIRECTION_RATIO,
  SWIPE_EDGE_GUARD_PX,
  SWIPE_GLOBAL_MAX_WIDTH,
  SWIPE_MIN_DISTANCE_PX,
  SWIPE_SESSIONS_MAX_WIDTH,
  type SwipeAction,
  type SwipeController,
  type SwipeDirection,
} from "../../ui/swipe-navigation.js";

interface PointerOptions {
  id?: number;
  x?: number;
  y?: number;
  pointerType?: string;
  isPrimary?: boolean;
}

function firePointer(type: string, target: EventTarget, options: PointerOptions = {}): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: options.x ?? 0,
    clientY: options.y ?? 0,
  });
  Object.defineProperties(event, {
    pointerId: { configurable: true, value: options.id ?? 1 },
    pointerType: { configurable: true, value: options.pointerType ?? "touch" },
    isPrimary: { configurable: true, value: options.isPrimary ?? true },
  });
  target.dispatchEvent(event);
}

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

function flags(mask: number): {
  globalOpen: boolean;
  sessionsOpen: boolean;
  contextOpen: boolean;
} {
  return {
    globalOpen: (mask & 1) !== 0,
    sessionsOpen: (mask & 2) !== 0,
    contextOpen: (mask & 4) !== 0,
  };
}

function expectedChat(width: number, mask: number): [SwipeAction, SwipeAction] {
  if (width >= SWIPE_CONTEXT_MAX_WIDTH + 1) {
    return [null, null];
  }
  const state = flags(mask);
  const globalOpen = state.globalOpen && width <= SWIPE_GLOBAL_MAX_WIDTH;
  const sessionsOpen = state.sessionsOpen && width <= SWIPE_SESSIONS_MAX_WIDTH;
  const contextOpen = state.contextOpen && width <= SWIPE_CONTEXT_MAX_WIDTH;
  if (globalOpen) {
    return ["close-global", null];
  }
  if (sessionsOpen) {
    return ["close-sessions", "open-global"];
  }
  if (contextOpen) {
    return [null, "close-context"];
  }
  const right =
    width <= SWIPE_SESSIONS_MAX_WIDTH
      ? "open-sessions"
      : width <= SWIPE_GLOBAL_MAX_WIDTH
        ? "open-global"
        : null;
  return ["open-context", right];
}

function expectedOther(width: number, mask: number): [SwipeAction, SwipeAction] {
  if (width >= SWIPE_CONTEXT_MAX_WIDTH + 1) {
    return [null, null];
  }
  const globalOpen = (mask & 1) !== 0 && width <= SWIPE_GLOBAL_MAX_WIDTH;
  if (globalOpen) {
    return ["close-global", null];
  }
  return [null, width <= SWIPE_GLOBAL_MAX_WIDTH ? "open-global" : null];
}

function swipe(
  target: EventTarget,
  direction: SwipeDirection,
  options: {
    id?: number;
    startX?: number;
    startY?: number;
    distance?: number;
    pointerType?: string;
    isPrimary?: boolean;
  } = {},
): void {
  const id = options.id ?? 1;
  const startX = options.startX ?? (direction === "right" ? 60 : window.innerWidth - 100);
  const startY = options.startY ?? 300;
  const distance = options.distance ?? 80;
  const endX = startX + (direction === "right" ? distance : -distance);
  const common = {
    id,
    pointerType: options.pointerType,
    isPrimary: options.isPrimary,
  };
  firePointer("pointerdown", target, { ...common, x: startX, y: startY });
  firePointer("pointermove", target, {
    ...common,
    x: startX + (endX - startX) / 2,
    y: startY,
  });
  firePointer("pointermove", target, { ...common, x: endX, y: startY });
  firePointer("pointerup", target, { ...common, x: endX, y: startY });
}

function markScrollable(
  element: HTMLElement,
  options: { overflowX?: string; scrollWidth?: number; clientWidth?: number } = {},
): void {
  element.style.overflowX = options.overflowX ?? "auto";
  Object.defineProperty(element, "scrollWidth", {
    configurable: true,
    value: options.scrollWidth ?? 300,
  });
  Object.defineProperty(element, "clientWidth", {
    configurable: true,
    value: options.clientWidth ?? 200,
  });
}

let root: HTMLDivElement;
let controller: SwipeController | undefined;

beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  setWidth(390);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  document.body.innerHTML = "";
  setWidth(1024);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.restoreAllMocks();
});

describe("swipe constants", () => {
  it("pins the documented thresholds and breakpoints", () => {
    expect(SWIPE_MIN_DISTANCE_PX).toBe(56);
    expect(SWIPE_DIRECTION_RATIO).toBe(1.5);
    expect(SWIPE_AXIS_LOCK_PX).toBe(12);
    expect(SWIPE_EDGE_GUARD_PX).toBe(24);
    expect(SWIPE_GLOBAL_MAX_WIDTH).toBe(1023);
    expect(SWIPE_SESSIONS_MAX_WIDTH).toBe(767);
    expect(SWIPE_CONTEXT_MAX_WIDTH).toBe(1359);
  });
});

describe("resolveSwipeAction", () => {
  const widths = [390, 767, 768, 1023, 1024, 1359, 1360];

  it("returns null for login at every width and for every page at >=1360", () => {
    for (const width of widths) {
      for (let mask = 0; mask < 8; mask += 1) {
        for (const direction of ["left", "right"] as const) {
          expect(
            resolveSwipeAction(direction, {
              page: "login",
              viewportWidth: width,
              ...flags(mask),
            }),
            `login ${width} mask=${mask} ${direction}`,
          ).toBeNull();
        }
      }
    }
    for (const page of ["chat", "other", "login"] as const) {
      for (let mask = 0; mask < 8; mask += 1) {
        for (const direction of ["left", "right"] as const) {
          expect(
            resolveSwipeAction(direction, {
              page,
              viewportWidth: 1360,
              ...flags(mask),
            }),
            `${page} 1360 mask=${mask} ${direction}`,
          ).toBeNull();
        }
      }
    }
  });

  it("covers the full chat matrix at every breakpoint and open-flag combination", () => {
    for (const width of widths) {
      for (let mask = 0; mask < 8; mask += 1) {
        const [left, right] = expectedChat(width, mask);
        const state = { page: "chat" as const, viewportWidth: width, ...flags(mask) };
        expect(resolveSwipeAction("left", state), `chat ${width} mask=${mask} left`).toBe(left);
        expect(resolveSwipeAction("right", state), `chat ${width} mask=${mask} right`).toBe(right);
      }
    }
  });

  it("covers the full non-chat matrix at every breakpoint and open-flag combination", () => {
    for (const width of widths) {
      for (let mask = 0; mask < 8; mask += 1) {
        const [left, right] = expectedOther(width, mask);
        const state = { page: "other" as const, viewportWidth: width, ...flags(mask) };
        expect(resolveSwipeAction("left", state), `other ${width} mask=${mask} left`).toBe(left);
        expect(resolveSwipeAction("right", state), `other ${width} mask=${mask} right`).toBe(right);
      }
    }
  });

  it("normalizes stale drawer flags after a resize", () => {
    expect(
      resolveSwipeAction("right", {
        page: "chat",
        viewportWidth: 768,
        globalOpen: false,
        sessionsOpen: true,
        contextOpen: false,
      }),
    ).toBe("open-global");
    expect(
      resolveSwipeAction("left", {
        page: "other",
        viewportWidth: 1024,
        globalOpen: true,
        sessionsOpen: false,
        contextOpen: false,
      }),
    ).toBeNull();
    expect(
      resolveSwipeAction("right", {
        page: "chat",
        viewportWidth: 1024,
        globalOpen: false,
        sessionsOpen: false,
        contextOpen: false,
      }),
    ).toBeNull();
  });
});

describe("isBlockedSwipeStart", () => {
  it("allows ordinary content and rejects non-element targets", () => {
    expect(isBlockedSwipeStart(root)).toBe(false);
    expect(isBlockedSwipeStart(null)).toBe(true);
    expect(isBlockedSwipeStart(document)).toBe(true);
  });

  it("blocks editable and form controls plus interactive media and sliders", () => {
    for (const tag of ["input", "textarea", "select"]) {
      const element = document.createElement(tag);
      root.append(element);
      expect(isBlockedSwipeStart(element), tag).toBe(true);
    }
    for (const value of ["", "true", "plaintext-only"]) {
      const editor = document.createElement("div");
      editor.setAttribute("contenteditable", value);
      const child = document.createElement("span");
      editor.append(child);
      root.append(editor);
      expect(isBlockedSwipeStart(child), `contenteditable=${value}`).toBe(true);
    }
    const inherited = document.createElement("div");
    Object.defineProperty(inherited, "isContentEditable", { configurable: true, value: true });
    root.append(inherited);
    expect(isBlockedSwipeStart(inherited)).toBe(true);

    const slider = document.createElement("div");
    slider.setAttribute("role", "slider");
    root.append(slider);
    expect(isBlockedSwipeStart(slider)).toBe(true);

    for (const tag of ["audio", "video"]) {
      const media = document.createElement(tag);
      media.setAttribute("controls", "");
      root.append(media);
      expect(isBlockedSwipeStart(media), tag).toBe(true);
    }
  });

  it("blocks targets inside dialogs and any open modal or command palette", () => {
    const dialog = document.createElement("dialog");
    const button = document.createElement("button");
    dialog.append(button);
    root.append(dialog);
    expect(isBlockedSwipeStart(button)).toBe(true);

    dialog.remove();
    const openDialog = document.createElement("dialog");
    openDialog.setAttribute("open", "");
    document.body.append(openDialog);
    expect(isBlockedSwipeStart(root)).toBe(true);
    openDialog.remove();

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(isBlockedSwipeStart(root)).toBe(true);
    modal.remove();

    const palette = document.createElement("div");
    palette.setAttribute("data-command-palette", "");
    document.body.append(palette);
    expect(isBlockedSwipeStart(root)).toBe(true);
    palette.remove();
  });

  it("blocks horizontal scrollers only when overflow is auto/scroll and wider than the box", () => {
    const scroller = document.createElement("div");
    const child = document.createElement("span");
    scroller.append(child);
    root.append(scroller);
    markScrollable(scroller, { overflowX: "auto", scrollWidth: 300, clientWidth: 200 });
    expect(isBlockedSwipeStart(child)).toBe(true);

    markScrollable(scroller, { overflowX: "scroll", scrollWidth: 300, clientWidth: 200 });
    expect(isBlockedSwipeStart(scroller)).toBe(true);

    scroller.style.overflowX = "hidden";
    expect(isBlockedSwipeStart(child)).toBe(false);

    markScrollable(scroller, { overflowX: "auto", scrollWidth: 201, clientWidth: 200 });
    expect(isBlockedSwipeStart(child)).toBe(false);

    const optOut = document.createElement("div");
    optOut.setAttribute("data-swipe-ignore", "");
    root.append(optOut);
    expect(isBlockedSwipeStart(optOut)).toBe(true);
  });
});

describe("installSwipeNavigation", () => {
  it("detects horizontal swipes by threshold and direction ratio", () => {
    setWidth(390);
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    controller = installSwipeNavigation(onSwipe);

    swipe(root, "right");
    expect(onSwipe).toHaveBeenLastCalledWith("right");
    swipe(root, "left");
    expect(onSwipe).toHaveBeenLastCalledWith("left");

    onSwipe.mockClear();
    firePointer("pointerdown", root, { id: 2, x: 100, y: 300 });
    firePointer("pointermove", root, { id: 2, x: 155, y: 300 });
    firePointer("pointerup", root, { id: 2, x: 155, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    firePointer("pointerdown", root, { id: 3, x: 100, y: 300 });
    firePointer("pointermove", root, { id: 3, x: 160, y: 350 });
    firePointer("pointerup", root, { id: 3, x: 160, y: 350 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("locks the axis on first movement and ignores vertical gestures", () => {
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    controller = installSwipeNavigation(onSwipe);

    firePointer("pointerdown", root, { id: 1, x: 100, y: 300 });
    for (const offset of [5, 11]) {
      firePointer("pointermove", root, { id: 1, x: 100 + offset, y: 300 });
    }
    firePointer("pointermove", root, { id: 1, x: 130, y: 301 });
    firePointer("pointermove", root, { id: 1, x: 180, y: 301 });
    firePointer("pointerup", root, { id: 1, x: 180, y: 301 });
    expect(onSwipe).toHaveBeenCalledWith("right");

    onSwipe.mockClear();
    firePointer("pointerdown", root, { id: 2, x: 100, y: 300 });
    firePointer("pointermove", root, { id: 2, x: 100, y: 320 });
    firePointer("pointermove", root, { id: 2, x: 200, y: 320 });
    firePointer("pointerup", root, { id: 2, x: 200, y: 320 });
    expect(onSwipe).not.toHaveBeenCalled();

    swipe(root, "left", { id: 3 });
    expect(onSwipe).toHaveBeenCalledWith("left");
  });

  it("guards both viewport edges and ignores mouse/pen or lone non-primary pointers", () => {
    setWidth(390);
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    controller = installSwipeNavigation(onSwipe);

    swipe(root, "right", { startX: 24, distance: 80 });
    swipe(root, "left", { startX: 366, distance: 80 });
    swipe(root, "right", { startX: 60, pointerType: "mouse" });
    swipe(root, "right", { startX: 60, pointerType: "pen" });
    swipe(root, "right", { startX: 60, isPrimary: false });
    expect(onSwipe).not.toHaveBeenCalled();

    firePointer("pointerdown", root, { id: 9, x: 25, y: 300 });
    firePointer("pointermove", root, { id: 9, x: 105, y: 300 });
    firePointer("pointerup", root, { id: 9, x: 105, y: 300 });
    expect(onSwipe).toHaveBeenCalledWith("right");

    onSwipe.mockClear();
    firePointer("pointerdown", root, { id: 10, x: 365, y: 300 });
    firePointer("pointermove", root, { id: 10, x: 285, y: 300 });
    firePointer("pointerup", root, { id: 10, x: 285, y: 300 });
    expect(onSwipe).toHaveBeenCalledWith("left");
  });

  it("invalidates multi-touch gestures until every touch pointer lifts", () => {
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    controller = installSwipeNavigation(onSwipe);

    firePointer("pointerdown", root, { id: 1, x: 100, y: 300 });
    firePointer("pointermove", root, { id: 1, x: 170, y: 300 });
    firePointer("pointerdown", root, { id: 2, x: 250, y: 300, isPrimary: false });
    firePointer("pointerup", root, { id: 1, x: 170, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    firePointer("pointerdown", root, { id: 3, x: 100, y: 300 });
    firePointer("pointermove", root, { id: 3, x: 170, y: 300 });
    firePointer("pointerup", root, { id: 3, x: 170, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    firePointer("pointerup", root, { id: 2, x: 250, y: 300, isPrimary: false });
    swipe(root, "right", { id: 4 });
    expect(onSwipe).toHaveBeenCalledWith("right");
  });

  it("resets on cancel, lost capture, blur, hidden visibility, and explicit reset", () => {
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    controller = installSwipeNavigation(onSwipe);
    const startMove = (id: number): void => {
      firePointer("pointerdown", root, { id, x: 100, y: 300 });
      firePointer("pointermove", root, { id, x: 180, y: 300 });
    };

    startMove(1);
    firePointer("pointercancel", root, { id: 1, x: 180, y: 300 });
    firePointer("pointerup", root, { id: 1, x: 180, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    startMove(2);
    firePointer("lostpointercapture", root, { id: 2, x: 180, y: 300 });
    firePointer("pointerup", root, { id: 2, x: 180, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    startMove(3);
    window.dispatchEvent(new Event("blur"));
    firePointer("pointerup", root, { id: 3, x: 180, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    startMove(4);
    document.dispatchEvent(new Event("visibilitychange"));
    firePointer("pointerup", root, { id: 4, x: 180, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    startMove(5);
    controller.reset();
    firePointer("pointerup", root, { id: 5, x: 180, y: 300 });
    expect(onSwipe).not.toHaveBeenCalled();

    swipe(root, "right", { id: 6 });
    expect(onSwipe).toHaveBeenCalledWith("right");
  });

  it("ignores swipes starting on blocked targets and cleans up idempotently", () => {
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    const input = document.createElement("input");
    root.append(input);
    controller = installSwipeNavigation(onSwipe);

    swipe(input, "right");
    const scroller = document.createElement("div");
    const child = document.createElement("span");
    scroller.append(child);
    root.append(scroller);
    markScrollable(scroller);
    swipe(child, "left");
    expect(onSwipe).not.toHaveBeenCalled();

    controller.dispose();
    controller.dispose();
    controller.reset();
    swipe(root, "right");
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("no-ops safely without a DOM document or window", () => {
    const onSwipe = vi.fn<(direction: SwipeDirection) => void>();
    try {
      vi.stubGlobal("document", undefined);
      vi.stubGlobal("window", undefined);
      const inert = installSwipeNavigation(onSwipe);
      expect(() => inert.reset()).not.toThrow();
      expect(() => inert.dispose()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
