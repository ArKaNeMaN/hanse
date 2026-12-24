import { createI18n } from "vue-i18n";
import {
  DEFAULT_UI_LOCALE,
  isUiLocale,
  localeDir,
  normalizeUiLocale,
  type UiLocale,
} from "../../src/shared/i18n/locale.js";
import { enMessages, type MessageSchema } from "../../src/shared/i18n/messages/en.js";
import { VUE_PLURAL_RULES } from "../../src/shared/i18n/plural.js";

declare module "vue-i18n" {
  export interface DefineLocaleMessage extends MessageSchema {}
}

const DATETIME_FORMATS = {
  short: {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  },
  time: { hour: "2-digit", minute: "2-digit" },
  day: { weekday: "short", year: "numeric", month: "short", day: "numeric" },
} as const;

const NUMBER_FORMATS = {
  decimal: { style: "decimal" },
  percent: { style: "percent" },
} as const;

export const i18n = createI18n({
  legacy: false,
  locale: DEFAULT_UI_LOCALE,
  fallbackLocale: [],
  messages: { en: enMessages },
  pluralRules: VUE_PLURAL_RULES,
  datetimeFormats: { en: DATETIME_FORMATS, ru: DATETIME_FORMATS },
  numberFormats: { en: NUMBER_FORMATS, ru: NUMBER_FORMATS },
  missingWarn: false,
  fallbackWarn: false,
  missing: (_locale, key) => {
    if (import.meta.env.DEV) {
      console.warn(`[i18n] missing key: ${key}`);
    }
  },
});

let ruLoaded = false;

async function ensureRussianMessages(): Promise<void> {
  if (ruLoaded) {
    return;
  }
  const mod = await import("../../src/shared/i18n/messages/ru.js");
  i18n.global.setLocaleMessage("ru", mod.ruMessages as MessageSchema);
  ruLoaded = true;
}

export async function applyUiLocale(
  localeInput: unknown,
  fallbackInput?: unknown,
): Promise<UiLocale> {
  const locale = normalizeUiLocale(localeInput, DEFAULT_UI_LOCALE);
  const fallback = normalizeUiLocale(fallbackInput, DEFAULT_UI_LOCALE);
  if (locale === "ru" || fallback === "ru") {
    await ensureRussianMessages();
  }
  i18n.global.locale.value = locale;
  i18n.global.fallbackLocale.value = fallback === locale ? [] : [fallback];
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDir(locale);
  }
  return locale;
}

export function currentUiLocale(): UiLocale {
  const value = i18n.global.locale.value;
  return isUiLocale(value) ? value : DEFAULT_UI_LOCALE;
}

export function translate(
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
): string {
  if (count === undefined && params === undefined) {
    return i18n.global.t(key);
  }
  return i18n.global.t(key, params ?? {}, count as number);
}
