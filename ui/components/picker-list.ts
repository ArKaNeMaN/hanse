/**
 * Small shared search/keyboard helpers for picker dialogs.
 *
 * Pickers use a labelled combobox input with an active descendant option, so movement and
 * filtering stay consistent without introducing a generic list component.
 */

export function pickerMatches(
  query: string,
  ...fields: readonly (string | null | undefined)[]
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return fields.some((field) => typeof field === "string" && field.toLowerCase().includes(needle));
}

export function movePickerActive(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) {
    return -1;
  }
  if (current < 0) {
    return delta > 0 ? 0 : total - 1;
  }
  return (current + delta + total) % total;
}

export function clampPickerActive(current: number, total: number): number {
  if (total <= 0) {
    return -1;
  }
  return current < 0 || current >= total ? 0 : current;
}

export function pickerOptionId(prefix: string, index: number): string {
  return `${prefix}-option-${index}`;
}

let pickerIdSequence = 0;

export function nextPickerId(prefix: string): string {
  pickerIdSequence += 1;
  return `${prefix}-${pickerIdSequence}`;
}

/**
 * Programmatic search focus opens the virtual keyboard on touch devices, so picker dialogs
 * autofocus search only for fine pointers (and non-browser test contexts).
 */
export function shouldAutofocusPickerSearch(): boolean {
  return (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function" ||
    !window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * Open a modal picker without native first-field autofocus. `showModal()` focuses the first
 * focusable field, which opens the mobile keyboard before the user taps search; making the frame
 * inert only during the synchronous focusing steps leaves focus on the dialog itself.
 */
export function openPickerDialog(dialog: HTMLDialogElement): void {
  const frame = dialog.querySelector<HTMLElement>(".dialog__frame");
  frame?.setAttribute("inert", "");
  try {
    dialog.showModal();
  } finally {
    frame?.removeAttribute("inert");
  }
}

/**
 * Bring the active/current picker row to the centre of its listbox when the dialog opens.
 */
export function scrollPickerOptionIntoView(
  listbox: HTMLElement | null,
  optionId: string | undefined,
): void {
  if (listbox === null || optionId === undefined || typeof document === "undefined") {
    return;
  }
  const option = document.getElementById(optionId);
  if (option === null || !listbox.contains(option)) {
    return;
  }
  if (typeof option.scrollIntoView === "function") {
    option.scrollIntoView({ block: "center", inline: "nearest" });
  }
}
