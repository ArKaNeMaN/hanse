import type { IdeStatusView } from "../coordinator/ide-controller.js";
import type { HttpResponse } from "./handler.js";

export function ideStartupResponse(status: IdeStatusView): HttpResponse {
  const initialPhase = status.phase === "error" ? "Could not start the IDE" : "Starting the IDE";
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <title>Starting IDE - hanse</title>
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
      <p class="eyebrow">IDE</p>
      <h1>Starting IDE</h1>
      <p id="phase" class="status" role="status" aria-live="polite">${initialPhase}…</p>
      <p id="detail">The coordinator will reload this page as soon as the editor answers.</p>
      <button id="retry" class="retry" type="button" onclick="location.reload()">Retry</button>
      <noscript>JavaScript is required to start and open the IDE.</noscript>
    </main>
    <script>
      (function () {
        var phaseNode = document.getElementById("phase");
        var detailNode = document.getElementById("detail");
        var retry = document.getElementById("retry");
        var labels = {
          stopped: "Stopped",
          requested: "Starting the IDE",
          starting_container: "Starting the IDE container",
          waiting_ready: "Waiting for the editor to answer",
          ready: "Ready",
          error: "Could not start the IDE"
        };
        function elapsed(startedAt) {
          if (!startedAt) return "";
          var ms = Date.now() - Date.parse(startedAt);
          if (!Number.isFinite(ms) || ms < 0) return "";
          return " · " + Math.max(0, Math.round(ms / 1000)) + "s";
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
            phaseNode.textContent = (labels[status.phase] || "Starting the IDE") + elapsed(status.startedAt);
            if (status.state === "error" && status.error) {
              phaseNode.className = "status error";
              detailNode.textContent = status.error.message || "The IDE could not be started.";
              retry.style.display = "inline-block";
              return;
            }
          } catch (_error) {
            detailNode.textContent = "Waiting for the coordinator to report status…";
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
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  };
}
