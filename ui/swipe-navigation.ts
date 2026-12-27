/**
 * Touch-only mobile sidebar swipe navigation: pure action resolver and passive pointer detector.
 * The detector never prevents default or synthesizes clicks; vertical scrolling, pinch zoom,
 * native horizontal scrollers, and links keep their browser behavior.
 */

export type SwipeDirection = "left" | "right";
export type SwipePage = "chat" | "other" | "login";
export type SwipeAction =
  | "open-global"
  | "close-global"
  | "open-sessions"
  | "close-sessions"
  | "open-context"
  | "close-context"
  | null;

export interface SwipeState {
  readonly page: SwipePage;
  readonly viewportWidth: number;
  readonly globalOpen: boolean;
  readonly sessionsOpen: boolean;
  readonly contextOpen: boolean;
}

export const SWIPE_MIN_DISTANCE_PX = 56;
export const SWIPE_DIRECTION_RATIO = 1.5;
export const SWIPE_AXIS_LOCK_PX = 12;
export const SWIPE_EDGE_GUARD_PX = 24;
export const SWIPE_GLOBAL_MAX_WIDTH = 1023;
export const SWIPE_SESSIONS_MAX_WIDTH = 767;
export const SWIPE_CONTEXT_MAX_WIDTH = 1359;

const BLOCKED_CONTROL_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="slider"]',
  "audio[controls]",
  "video[controls]",
  "[data-swipe-ignore]",
].join(", ");

const BLOCKED_OVERLAY_SELECTOR = [
  "dialog[open]",
  '[role="dialog"][aria-modal="true"]:not(dialog)',
  "[data-command-palette]",
].join(", ");

/**
 * Resolve which drawer action a horizontal swipe should perform for the live route and drawer
 * flags. Open flags are normalized against the current width so stale state after a resize cannot
 * close an invisible drawer or redirect a gesture away from the visible surface.
 */
export function resolveSwipeAction(direction: SwipeDirection, state: SwipeState): SwipeAction {
  const width = state.viewportWidth;
  if (width >= SWIPE_CONTEXT_MAX_WIDTH + 1) {
    return null;
  }
  if (state.page === "login") {
    return null;
  }

  const globalOpen = state.globalOpen && width <= SWIPE_GLOBAL_MAX_WIDTH;
  const sessionsOpen = state.sessionsOpen && width <= SWIPE_SESSIONS_MAX_WIDTH;
  const contextOpen = state.contextOpen && width <= SWIPE_CONTEXT_MAX_WIDTH;

  if (globalOpen) {
    return direction === "left" ? "close-global" : null;
  }

  if (state.page === "chat") {
    if (direction === "right") {
      if (sessionsOpen) {
        return "open-global";
      }
      if (contextOpen) {
        return "close-context";
      }
      if (width <= SWIPE_SESSIONS_MAX_WIDTH) {
        return "open-sessions";
      }
      if (width <= SWIPE_GLOBAL_MAX_WIDTH) {
        return "open-global";
      }
      return null;
    }
    if (sessionsOpen) {
      return "close-sessions";
    }
    if (!contextOpen && width <= SWIPE_CONTEXT_MAX_WIDTH) {
      return "open-context";
    }
    return null;
  }

  if (direction === "right" && width <= SWIPE_GLOBAL_MAX_WIDTH) {
    return "open-global";
  }
  return null;
}

function isHorizontallyScrollable(node: Element, doc: Pick<Document, "defaultView">): boolean {
  if (!(node instanceof HTMLElement) || node.scrollWidth <= node.clientWidth + 1) {
    return false;
  }
  const view = doc.defaultView;
  const style = view === null ? getComputedStyle(node) : view.getComputedStyle(node);
  return style.overflowX === "auto" || style.overflowX === "scroll";
}

/**
 * True when a swipe starting on `target` must not be interpreted as drawer navigation.
 * Non-element targets are treated as blocked so synthetic or document-level events are inert.
 */
export function isBlockedSwipeStart(
  target: EventTarget | null,
  doc?: Pick<Document, "querySelector" | "defaultView">,
): boolean {
  if (!(target instanceof Element)) {
    return true;
  }
  const ownerDocument = doc ?? target.ownerDocument;
  if (target.closest(BLOCKED_CONTROL_SELECTOR) !== null) {
    return true;
  }
  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }
  if (target.closest("dialog") !== null) {
    return true;
  }
  if (ownerDocument.querySelector(BLOCKED_OVERLAY_SELECTOR) !== null) {
    return true;
  }
  for (let node: Element | null = target; node !== null; node = node.parentElement) {
    if (isHorizontallyScrollable(node, ownerDocument)) {
      return true;
    }
  }
  return false;
}

interface ActiveGesture {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  axis: "unknown" | "x" | "y";
}

export interface SwipeController {
  dispose(): void;
  reset(): void;
}

/**
 * Install passive document-level touch pointer listeners. Every touch pointerdown updates the
 * pointer set before eligibility is decided so a second finger (including a non-primary pointer)
 * invalidates any active gesture until all touch pointers lift.
 */
export function installSwipeNavigation(
  onSwipe: (direction: SwipeDirection) => void,
): SwipeController {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { dispose: () => {}, reset: () => {} };
  }

  const touchPointers = new Set<number>();
  let active: ActiveGesture | null = null;
  let disposed = false;

  const reset = (): void => {
    active = null;
    touchPointers.clear();
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      return;
    }
    touchPointers.add(event.pointerId);
    if (touchPointers.size > 1) {
      active = null;
      return;
    }
    if (event.isPrimary === false) {
      active = null;
      return;
    }
    const width = window.innerWidth;
    if (
      event.clientX <= SWIPE_EDGE_GUARD_PX ||
      event.clientX >= width - SWIPE_EDGE_GUARD_PX ||
      isBlockedSwipeStart(event.target, document)
    ) {
      active = null;
      return;
    }
    active = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: "unknown",
    };
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || active === null || active.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (active.axis === "unknown") {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_AXIS_LOCK_PX) {
        return;
      }
      active.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }
    if (active.axis === "y") {
      active = null;
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      return;
    }
    touchPointers.delete(event.pointerId);
    if (active === null || active.pointerId !== event.pointerId) {
      return;
    }
    const gesture = active;
    active = null;
    if (gesture.axis !== "x") {
      return;
    }
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (
      Math.abs(dx) >= SWIPE_MIN_DISTANCE_PX &&
      Math.abs(dx) >= Math.abs(dy) * SWIPE_DIRECTION_RATIO
    ) {
      onSwipe(dx < 0 ? "left" : "right");
    }
  };

  const onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      return;
    }
    touchPointers.delete(event.pointerId);
    if (active?.pointerId === event.pointerId) {
      active = null;
    }
  };

  const onLostPointerCapture = (event: PointerEvent): void => {
    if (active?.pointerId === event.pointerId) {
      active = null;
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      reset();
    }
  };

  const options: AddEventListenerOptions = { passive: true, capture: true };
  document.addEventListener("pointerdown", onPointerDown, options);
  document.addEventListener("pointermove", onPointerMove, options);
  document.addEventListener("pointerup", onPointerUp, options);
  document.addEventListener("pointercancel", onPointerCancel, options);
  document.addEventListener("lostpointercapture", onLostPointerCapture, options);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", reset);

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    document.removeEventListener("pointerdown", onPointerDown, options);
    document.removeEventListener("pointermove", onPointerMove, options);
    document.removeEventListener("pointerup", onPointerUp, options);
    document.removeEventListener("pointercancel", onPointerCancel, options);
    document.removeEventListener("lostpointercapture", onLostPointerCapture, options);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("blur", reset);
    reset();
  };

  return { dispose, reset };
}
