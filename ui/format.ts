/**
 * Locale-aware time formatting shared by SPA rows and helpers.
 *
 * This lives in the client so SPA rows render consistent `<time>` labels without importing server
 * or Node-only code.
 */

import type { UiLocale } from "../src/shared/i18n/locale.js";
import { currentUiLocale, i18n, translate } from "./i18n/index.js";

function localized(key: string, locale: UiLocale): string {
  return locale === currentUiLocale() ? translate(key) : i18n.global.t(key, {}, { locale });
}

export function absoluteTime(iso: string, locale = currentUiLocale()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function timeAgo(iso: string, now: Date = new Date(), locale = currentUiLocale()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return localized("common.time.unknown", locale);
  }
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 45) {
    return localized("common.time.justNow", locale);
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return relative.format(-minutes, "minute");
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return relative.format(-hours, "hour");
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return relative.format(-days, "day");
  }
  return absoluteTime(iso, locale);
}
