export const INTERFACE_FONTS = ["current", "system-ui"] as const;
export type InterfaceFont = (typeof INTERFACE_FONTS)[number];
export const DEFAULT_INTERFACE_FONT: InterfaceFont = "current";

export const CODE_FONTS = ["current", "fira-code"] as const;
export type CodeFont = (typeof CODE_FONTS)[number];
export const DEFAULT_CODE_FONT: CodeFont = "current";

export const DEFAULT_CODE_LIGATURES = false;

export function isInterfaceFont(value: unknown): value is InterfaceFont {
  return value === "current" || value === "system-ui";
}

export function isCodeFont(value: unknown): value is CodeFont {
  return value === "current" || value === "fira-code";
}

export function normalizeInterfaceFont(value: unknown): InterfaceFont {
  return isInterfaceFont(value) ? value : DEFAULT_INTERFACE_FONT;
}

export function normalizeCodeFont(value: unknown): CodeFont {
  return isCodeFont(value) ? value : DEFAULT_CODE_FONT;
}
