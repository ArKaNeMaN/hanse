/**
 * Option row for `TargetSelector`'s generic options mode. Values are opaque strings; consumers map
 * a selected value to a route, setting, or form field. Grouped rows keep first-seen order.
 */
export interface SelectorOption {
  readonly value: string;
  readonly label: string;
  readonly subtitle?: string | null;
  readonly initials?: string | null;
  readonly icon?: string | null;
  readonly group?: string | null;
  readonly indented?: boolean;
  readonly disabled?: boolean;
  readonly keywords?: string | null;
}
