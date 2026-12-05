import { describe, expect, it } from "vitest";
import {
  KEYBOARD_OPEN_THRESHOLD,
  keyboardInset,
  keyboardOpen,
  keyboardShrink,
} from "../../ui/chat/keyboard.js";

describe("chat keyboard geometry", () => {
  it("measures the keyboard above the visible viewport", () => {
    expect(keyboardInset({ layoutHeight: 800, visualHeight: 500, visualOffsetTop: 0 })).toBe(300);
    expect(keyboardInset({ layoutHeight: 800, visualHeight: 500, visualOffsetTop: 40 })).toBe(260);
    expect(keyboardInset({ layoutHeight: 500, visualHeight: 500, visualOffsetTop: 0 })).toBe(0);
  });

  it("computes the shrink from the unfocused baseline", () => {
    expect(keyboardShrink(800, 500)).toBe(300);
    expect(keyboardShrink(800, 820)).toBe(0);
    expect(keyboardShrink(null, 500)).toBe(0);
  });

  it("treats a focused editor with a large shrink as an open keyboard", () => {
    expect(
      keyboardOpen({
        focused: true,
        baseline: 800,
        visualHeight: 800 - KEYBOARD_OPEN_THRESHOLD - 1,
      }),
    ).toBe(true);
    expect(
      keyboardOpen({ focused: true, baseline: 800, visualHeight: 800 - KEYBOARD_OPEN_THRESHOLD }),
    ).toBe(false);
    expect(keyboardOpen({ focused: false, baseline: 800, visualHeight: 400 })).toBe(false);
  });
});
