import {
  type CodeFont,
  DEFAULT_CODE_FONT,
  DEFAULT_CODE_LIGATURES,
  DEFAULT_INTERFACE_FONT,
  type InterfaceFont,
} from "../fonts.js";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./locale.js";

export interface UiPreferences {
  readonly locale: UiLocale;
  readonly fallbackLocale: UiLocale;
  readonly fontInterface: InterfaceFont;
  readonly fontCode: CodeFont;
  readonly codeLigatures: boolean;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  locale: DEFAULT_UI_LOCALE,
  fallbackLocale: DEFAULT_UI_LOCALE,
  fontInterface: DEFAULT_INTERFACE_FONT,
  fontCode: DEFAULT_CODE_FONT,
  codeLigatures: DEFAULT_CODE_LIGATURES,
};
