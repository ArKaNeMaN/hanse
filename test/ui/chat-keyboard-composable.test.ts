import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { useChatKeyboard } from "../../ui/composables/useChatKeyboard.js";

class FakeViewport extends EventTarget {
  height = window.innerHeight;
  offsetTop = 0;
}

function mountHost(): ReturnType<typeof mount> {
  const Host = defineComponent({
    setup() {
      useChatKeyboard();
      return () => null;
    },
  });
  return mount(Host, { attachTo: document.body });
}

function media(matches: boolean): MediaQueryList {
  return {
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaQueryList;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "visualViewport");
  document.documentElement.removeAttribute("data-chat-keyboard");
  document.documentElement.style.removeProperty("--chat-keyboard-inset");
});

describe("useChatKeyboard", () => {
  it("hides the chrome while a focused editor reports a keyboard-sized shrink", () => {
    const viewport = new FakeViewport();
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(media(true));

    const wrapper = mountHost();
    expect(document.documentElement.hasAttribute("data-chat-keyboard")).toBe(false);

    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    viewport.height = window.innerHeight - 400;
    viewport.dispatchEvent(new Event("resize"));

    expect(document.documentElement.getAttribute("data-chat-keyboard")).toBe("open");
    expect(document.documentElement.style.getPropertyValue("--chat-keyboard-inset")).toBe("400px");

    input.blur();
    expect(document.documentElement.hasAttribute("data-chat-keyboard")).toBe(false);
    wrapper.unmount();
  });

  it("ignores editable fields inside modal dialogs", () => {
    const viewport = new FakeViewport();
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(media(true));

    const wrapper = mountHost();
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    const input = document.createElement("input");
    dialog.appendChild(input);
    document.body.appendChild(dialog);
    input.focus();
    viewport.height = window.innerHeight - 400;
    viewport.dispatchEvent(new Event("resize"));

    expect(document.activeElement).toBe(input);
    expect(document.documentElement.hasAttribute("data-chat-keyboard")).toBe(false);
    expect(document.documentElement.style.getPropertyValue("--chat-keyboard-inset")).toBe("0px");
    wrapper.unmount();
  });

  it("stays off outside the mobile layout", () => {
    const viewport = new FakeViewport();
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(media(false));

    const wrapper = mountHost();
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    viewport.height = window.innerHeight - 400;
    viewport.dispatchEvent(new Event("resize"));

    expect(document.documentElement.hasAttribute("data-chat-keyboard")).toBe(false);
    expect(document.documentElement.style.getPropertyValue("--chat-keyboard-inset")).toBe("");
    wrapper.unmount();
  });
});
