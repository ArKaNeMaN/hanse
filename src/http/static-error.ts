import { hasMessage, t as serverT } from "../i18n/server.js";
import {
  DEFAULT_UI_LOCALE,
  localeDir,
  normalizeUiLocale,
  type UiLocale,
} from "../shared/i18n/locale.js";
import { DEFAULT_UI_PREFERENCES, type UiPreferences } from "../shared/i18n/preferences.js";
import type { HttpResponse } from "./handler.js";

export interface StaticErrorAction {
  readonly href: string;
  readonly label?: string;
  readonly labelKey?: string;
  readonly labelParams?: Readonly<Record<string, unknown>>;
}

export interface StaticErrorOptions {
  readonly status: number;
  readonly title?: string;
  readonly titleKey?: string;
  readonly titleParams?: Readonly<Record<string, unknown>>;
  readonly message?: string;
  readonly messageKey?: string;
  readonly messageParams?: Readonly<Record<string, unknown>>;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly action?: StaticErrorAction;
  readonly headers?: Readonly<Record<string, string>>;
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
  readonly preferences?: UiPreferences;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface LocalizedTextInput {
  readonly value?: string;
  readonly key?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly sharedParams?: Readonly<Record<string, unknown>>;
}

function localePair(
  options: Pick<StaticErrorOptions, "locale" | "fallbackLocale" | "preferences">,
): {
  locale: UiLocale;
  fallbackLocale: UiLocale;
} {
  const prefs = options.preferences ?? DEFAULT_UI_PREFERENCES;
  return {
    locale: normalizeUiLocale(options.locale ?? prefs.locale, DEFAULT_UI_LOCALE),
    fallbackLocale: normalizeUiLocale(
      options.fallbackLocale ?? prefs.fallbackLocale,
      DEFAULT_UI_LOCALE,
    ),
  };
}

function localizedText(
  input: LocalizedTextInput,
  locale: UiLocale,
  fallbackLocale: UiLocale,
): string {
  const params = input.params ?? input.sharedParams;
  if (input.key !== undefined) {
    return serverT(locale, input.key, params, undefined, fallbackLocale);
  }
  if (input.value !== undefined) {
    if (hasMessage(locale, input.value) || hasMessage(fallbackLocale, input.value)) {
      return serverT(locale, input.value, params, undefined, fallbackLocale);
    }
    return input.value;
  }
  return "";
}

/**
 * A self-contained error page. It intentionally depends on no build output, no icon sprite, and no
 * JavaScript, so it still works when the SPA bundle or stylesheet is missing.
 */
export function staticErrorDocument(options: StaticErrorOptions): string {
  const { locale, fallbackLocale } = localePair(options);
  const title = localizedText(
    {
      value: options.title,
      key: options.titleKey,
      params: options.titleParams,
      sharedParams: options.params,
    },
    locale,
    fallbackLocale,
  );
  const message = localizedText(
    {
      value: options.message,
      key: options.messageKey,
      params: options.messageParams,
      sharedParams: options.params,
    },
    locale,
    fallbackLocale,
  );
  const actionLabel =
    options.action === undefined
      ? ""
      : localizedText(
          {
            value: options.action.label,
            key: options.action.labelKey,
            params: options.action.labelParams,
            sharedParams: options.params,
          },
          locale,
          fallbackLocale,
        );
  const action =
    options.action === undefined
      ? ""
      : `<a class="action" href="${escapeHtml(options.action.href)}">${escapeHtml(actionLabel)}</a>`;
  return `<!doctype html>
<html lang="${locale}" dir="${localeDir(locale)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <title>${escapeHtml(title)} - hanse</title>
    <style>
      :root { color-scheme: dark light; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #101418; color: #e6e9ee; }
      main { width: min(100%, 560px); border: 1px solid #303842; border-radius: 14px; padding: 28px; background: #171d24; }
      .status { margin: 0 0 8px; color: #d8b26e; font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; }
      h1 { margin: 0 0 12px; font-size: clamp(24px, 4vw, 34px); line-height: 1.1; }
      p { margin: 0; color: #aeb7c2; line-height: 1.6; }
      .action { display: inline-block; margin-top: 20px; border: 1px solid #d8b26e; border-radius: 8px; padding: 9px 14px; color: #101418; background: #d8b26e; font-weight: 650; text-decoration: none; }
      .action:focus-visible { outline: 2px solid #e6e9ee; outline-offset: 3px; }
      @media (prefers-color-scheme: light) {
        body { background: #f2f0eb; color: #171b20; }
        main { background: #fffdf8; border-color: #d8d2c5; }
        p { color: #5c6470; }
        .action { background: #171b20; border-color: #171b20; color: #fffdf8; }
      }
    </style>
  </head>
  <body>
    <main role="main">
      <p class="status">${options.status}</p>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      ${action}
    </main>
  </body>
</html>`;
}

export function staticErrorResponse(options: StaticErrorOptions): HttpResponse {
  const { locale } = localePair(options);
  return {
    status: options.status,
    contentType: "text/html; charset=utf-8",
    body: staticErrorDocument(options),
    headers: {
      "cache-control": "no-store",
      "content-language": locale,
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...options.headers,
    },
  };
}
