/**
 * Small shared search/keyboard helpers for the settings picker dialogs.
 *
 * Both pickers use a labelled combobox input with an active descendant option, so movement and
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
