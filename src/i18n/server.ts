import { DEFAULT_UI_LOCALE, localeChain, type UiLocale } from "../shared/i18n/locale.js";
import { enMessages } from "../shared/i18n/messages/en.js";
import { ruMessages } from "../shared/i18n/messages/ru.js";
import { pluralIndex } from "../shared/i18n/plural.js";
import { DEFAULT_UI_PREFERENCES, type UiPreferences } from "../shared/i18n/preferences.js";

type Messages = Record<string, unknown>;

const CATALOGS: Readonly<Record<UiLocale, Messages>> = {
  en: enMessages as unknown as Messages,
  ru: ruMessages as unknown as Messages,
};

function lookup(messages: Messages, key: string): string | undefined {
  let current: unknown = messages;
  for (const part of key.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Messages)[part];
  }
  return typeof current === "string" ? current : undefined;
}

function messageFor(locale: UiLocale, key: string): string | undefined {
  return lookup(CATALOGS[locale], key);
}

function interpolate(
  template: string,
  params: Readonly<Record<string, unknown>> | undefined,
  count: number | undefined,
  locale: UiLocale,
): string {
  let message = template;
  if (count !== undefined && message.includes("|")) {
    const forms = message.split("|").map((part) => part.trim());
    const index = pluralIndex(locale, count, forms.length);
    message = forms[index] ?? forms[0] ?? template;
  }
  const unescaped = message.replace(/\{'([@|{}])'\}/g, "$1");
  return unescaped.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name: string) => {
    if (params === undefined || !(name in params)) {
      return `{${name}}`;
    }
    const value = params[name];
    return value === null || value === undefined ? "" : String(value);
  });
}

export function t(
  locale: UiLocale,
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
  fallback: UiLocale = DEFAULT_UI_LOCALE,
): string {
  for (const candidate of localeChain(locale, fallback)) {
    const message = messageFor(candidate, key);
    if (message !== undefined) {
      return interpolate(message, params, count, candidate);
    }
  }
  return key;
}

export function hasMessage(locale: UiLocale, key: string): boolean {
  return messageFor(locale, key) !== undefined;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function serializeJsonForScript(value: unknown): string {
  return (JSON.stringify(value) ?? "null")
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function formatDateTime(
  locale: UiLocale,
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "";
  }
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function formatNumber(
  locale: UiLocale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

export function formatRelativeTime(
  locale: UiLocale,
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  options?: Intl.RelativeTimeFormatOptions,
): string {
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto", ...options }).format(value, unit);
}

export interface UiPreferencesSource {
  uiPreferences(): UiPreferences;
}

export function resolveUiPreferences(settings?: UiPreferencesSource): UiPreferences {
  if (settings === undefined) {
    return DEFAULT_UI_PREFERENCES;
  }
  try {
    return settings.uiPreferences();
  } catch {
    return DEFAULT_UI_PREFERENCES;
  }
}

export function serverLocale(settings?: UiPreferencesSource): {
  locale: UiLocale;
  fallbackLocale: UiLocale;
} {
  const preferences = resolveUiPreferences(settings);
  return {
    locale: preferences.locale,
    fallbackLocale: preferences.fallbackLocale,
  };
}
