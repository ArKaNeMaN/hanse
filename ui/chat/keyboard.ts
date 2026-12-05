/**
 * Mobile virtual-keyboard geometry. iOS shrinks the visual viewport while the layout viewport
 * stays put; Android's `interactive-widget=resizes-content` shrinks the layout viewport too. A
 * focused editor plus a large shrink from the last unfocused height identifies the keyboard on both.
 */

export const KEYBOARD_OPEN_THRESHOLD = 140;

export interface KeyboardViewport {
  readonly layoutHeight: number;
  readonly visualHeight: number;
  readonly visualOffsetTop: number;
}

/** Height the virtual keyboard occupies, relative to the layout viewport. */
export function keyboardInset(viewport: KeyboardViewport): number {
  return Math.max(0, viewport.layoutHeight - (viewport.visualHeight + viewport.visualOffsetTop));
}

/** How far the visual viewport has shrunk since the last unfocused baseline. */
export function keyboardShrink(baseline: number | null, visualHeight: number): number {
  if (baseline === null) return 0;
  return Math.max(0, baseline - visualHeight);
}

export function keyboardOpen(input: {
  readonly focused: boolean;
  readonly baseline: number | null;
  readonly visualHeight: number;
}): boolean {
  return (
    input.focused && keyboardShrink(input.baseline, input.visualHeight) > KEYBOARD_OPEN_THRESHOLD
  );
}
