import { onBeforeUnmount, onMounted } from "vue";
import { keyboardInset, keyboardOpen } from "../chat/keyboard.js";

const MOBILE_QUERY = "(max-width: 767px) and (pointer: coarse)";

function isEditable(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  // Picker/modal search fields are not chat editors; treating them as chat input hides the
  // chat-pane head (their ancestor) and drops focus, which immediately closes the mobile keyboard.
  if (element.closest("dialog, [role='dialog']") !== null) return false;
  return element.isContentEditable || element.tagName === "TEXTAREA" || element.tagName === "INPUT";
}

/**
 * Owns the mobile chat keyboard state: while a virtual keyboard is open it hides the global topbar
 * and the app-selector pane head and publishes the keyboard height as `--chat-keyboard-inset` on
 * the root. Inactive outside a coarse-pointer phone layout; restored on unmount.
 */
export function useChatKeyboard(): void {
  if (typeof window === "undefined") return;
  const viewport = window.visualViewport;
  if (viewport === null || viewport === undefined) return;
  const root = document.documentElement;
  const mobile = window.matchMedia(MOBILE_QUERY);
  let baseline: number | null = viewport.height;

  const apply = (): void => {
    if (!mobile.matches) {
      root.removeAttribute("data-chat-keyboard");
      root.style.removeProperty("--chat-keyboard-inset");
      return;
    }
    const focused = isEditable(document.activeElement);
    if (!focused) baseline = viewport.height;
    const open = keyboardOpen({ focused, baseline, visualHeight: viewport.height });
    if (!open) {
      root.removeAttribute("data-chat-keyboard");
      root.style.setProperty("--chat-keyboard-inset", "0px");
      return;
    }
    root.setAttribute("data-chat-keyboard", "open");
    root.style.setProperty(
      "--chat-keyboard-inset",
      `${keyboardInset({
        layoutHeight: window.innerHeight,
        visualHeight: viewport.height,
        visualOffsetTop: viewport.offsetTop,
      })}px`,
    );
  };

  const onViewportChange = (): void => apply();
  const onFocusChange = (): void => apply();

  onMounted(() => {
    baseline = viewport.height;
    viewport.addEventListener("resize", onViewportChange);
    viewport.addEventListener("scroll", onViewportChange);
    document.addEventListener("focusin", onFocusChange);
    document.addEventListener("focusout", onFocusChange);
    mobile.addEventListener("change", onViewportChange);
    apply();
  });

  onBeforeUnmount(() => {
    viewport.removeEventListener("resize", onViewportChange);
    viewport.removeEventListener("scroll", onViewportChange);
    document.removeEventListener("focusin", onFocusChange);
    document.removeEventListener("focusout", onFocusChange);
    mobile.removeEventListener("change", onViewportChange);
    root.removeAttribute("data-chat-keyboard");
    root.style.removeProperty("--chat-keyboard-inset");
  });
}
