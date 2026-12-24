import type { IdeStatusView } from "../coordinator/ide-controller.js";
import { escapeHtml, serializeJsonForScript, t as serverT } from "../i18n/server.js";
import {
  DEFAULT_UI_LOCALE,
  localeDir,
  normalizeUiLocale,
  type UiLocale,
} from "../shared/i18n/locale.js";
import type { HttpResponse } from "./handler.js";

export interface IdeLocaleOptions {
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
}

type IdeLocaleInput = IdeLocaleOptions | UiLocale;

export function ideStartupResponse(
  status: IdeStatusView,
  options: IdeLocaleInput = {},
): HttpResponse {
  const input = typeof options === "string" ? { locale: options } : options;
  const locale = normalizeUiLocale(input.locale, DEFAULT_UI_LOCALE);
  const fallbackLocale = normalizeUiLocale(input.fallbackLocale, DEFAULT_UI_LOCALE);
  const tr = (key: string): string => serverT(locale, key, undefined, undefined, fallbackLocale);
  const initialPhase =
    status.phase === "error" ? tr("static.ide.error") : tr("static.ide.starting");
  const labels = {
    stopped: tr("static.ide.stopped"),
    requested: tr("static.ide.requested"),
    starting_container: tr("static.ide.startingContainer"),
    waiting_ready: tr("static.ide.waitingReady"),
    ready: tr("static.ide.ready"),
    error: tr("static.ide.error"),
  };
  const inlineData = serializeJsonForScript({
    locale,
    labels,
    startingLabel: tr("static.ide.starting"),
    errorDetail: tr("static.ide.errorDetail"),
    waitingStatus: tr("static.ide.waitingStatus"),
  });
  const html = `<!doctype html>
<html lang="${locale}" dir="${localeDir(locale)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <title>${escapeHtml(tr("static.ide.title"))} - hanse</title>
    <style>
      :root { color-scheme: dark light; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #101418; color: #e6e9ee; }
      main { width: min(100%, 520px); border: 1px solid #303842; border-radius: 14px; padding: 28px; background: #171d24; }
      .eyebrow { margin: 0 0 8px; color: #d8b26e; font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; }
      h1 { margin: 0 0 12px; font-size: clamp(24px, 4vw, 32px); line-height: 1.1; }
      p { margin: 0 0 12px; color: #aeb7c2; line-height: 1.6; }
      .status { color: #e6e9ee; font-weight: 600; }
      .error { color: #ef8f8f; }
      .retry { display: none; border: 1px solid #d8b26e; border-radius: 8px; padding: 9px 14px; color: #101418; background: #d8b26e; font-weight: 650; cursor: pointer; }
      @media (prefers-color-scheme: light) {
        body { background: #f2f0eb; color: #171b20; }
        main { background: #fffdf8; border-color: #d8d2c5; }
        p { color: #5c6470; }
        .status { color: #171b20; }
      }
    </style>
  </head>
  <body>
    <main role="main">
      <p class="eyebrow">${escapeHtml(tr("static.ide.label"))}</p>
      <h1>${escapeHtml(tr("static.ide.title"))}</h1>
      <p id="phase" class="status" role="status" aria-live="polite">${escapeHtml(initialPhase)}…</p>
      <p id="detail">${escapeHtml(tr("static.ide.waiting"))}</p>
      <button id="retry" class="retry" type="button" onclick="location.reload()">${escapeHtml(tr("static.ide.retry"))}</button>
      <noscript>${escapeHtml(tr("static.ide.noscript"))}</noscript>
    </main>
    <script>
      (function () {
        var data = ${inlineData};
        var phaseNode = document.getElementById("phase");
        var detailNode = document.getElementById("detail");
        var retry = document.getElementById("retry");
        var labels = data.labels;
        var seconds = new Intl.NumberFormat(data.locale, {
          style: "unit",
          unit: "second",
          unitDisplay: "narrow"
        });
        function elapsed(startedAt) {
          if (!startedAt) return "";
          var ms = Date.now() - Date.parse(startedAt);
          if (!Number.isFinite(ms) || ms < 0) return "";
          return " · " + seconds.format(Math.max(0, Math.round(ms / 1000)));
        }
        async function poll() {
          try {
            var response = await fetch("/api/ide/status", { cache: "no-store", credentials: "same-origin" });
            if (response.status === 401) {
              location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search));
              return;
            }
            if (!response.ok) throw new Error("status " + response.status);
            var status = await response.json();
            if (status.state === "ready") {
              location.reload();
              return;
            }
            phaseNode.textContent = (labels[status.phase] || data.startingLabel) + elapsed(status.startedAt);
            if (status.state === "error" && status.error) {
              phaseNode.className = "status error";
              detailNode.textContent = status.error.message || data.errorDetail;
              retry.style.display = "inline-block";
              return;
            }
          } catch (_error) {
            detailNode.textContent = data.waitingStatus;
          }
          setTimeout(poll, 500);
        }
        poll();
      })();
    </script>
  </body>
</html>`;
  return {
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: html,
    headers: {
      "cache-control": "no-store",
      "content-language": locale,
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  };
}
