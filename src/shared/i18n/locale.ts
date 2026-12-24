export const SUPPORTED_LOCALES = ["en", "ru"] as const;

export type UiLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_UI_LOCALE: UiLocale = "en";

export function isUiLocale(value: unknown): value is UiLocale {
  return value === "en" || value === "ru";
}

export function normalizeUiLocale(
  value: unknown,
  fallback: UiLocale = DEFAULT_UI_LOCALE,
): UiLocale {
  return isUiLocale(value) ? value : fallback;
}

export function localeChain(locale: UiLocale, fallback: UiLocale = DEFAULT_UI_LOCALE): UiLocale[] {
  return locale === fallback ? [locale] : [locale, fallback];
}

export function localeLabel(locale: UiLocale): string {
  return locale === "ru" ? "Русский" : "English";
}

export function localeDir(_locale: UiLocale): "ltr" | "rtl" {
  return "ltr";
}
