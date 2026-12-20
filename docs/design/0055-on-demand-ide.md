# On-demand shared IDE lifecycle and startup placeholder

Status: implemented and verified (journal 0072), 2026-12-19. Owner-approved design (session
2026-12-19); plan: [`docs/plans/0059-on-demand-ide.md`](../plans/0059-on-demand-ide.md). Owner decisions:
`docs/open-questions.md`, stage `0055-on-demand-ide`.

## Context

There is one shared `hanse-ide` code-server container (not one per app). The owner wanted it off
by default, started automatically when `/ide` is opened, showing a placeholder with the real
startup phase while it starts, and stopped automatically after one hour without use so its RAM is
released. The stop/start path is runner-controlled; the coordinator owns the proxy, activity
tracking, and status page.

## Requirements

| ID | Requirement |
| --- | --- |
| R1 | The shared `hanse-ide` container is default-off in Compose (`profiles: ["ide"]`) and labelled `hanse.ide=true`; deployment creates it once (stopped) with `docker compose --profile ide create ide`. |
| R2 | Runner API exposes `GET /v1/ide/status`, `POST /v1/ide/start`, `POST /v1/ide/stop` (runtime auth, fixed label/container only, serialized; missing container is reported/typed `ide_missing`, never creates containers). |
| R3 | Opening `GET /ide` or `/ide/` with HTML navigation when not ready triggers a single-flight start and serves a self-contained placeholder page; the page polls cookie-only `GET /api/ide/status` and displays the real phase (`requested`, `starting_container`, `waiting_ready`, `error`) and elapsed time, reloads on `ready`, and offers Retry on error. |
| R4 | Non-document `/ide/*` requests and WebSocket upgrades during startup receive `503` with `Retry-After: 1`; when ready, HTTP and WebSocket traffic are proxied and count as activity. |
| R5 | Activity is proxied `/ide*` requests and open WebSockets (tracked through coordinator upgrade/close); status polling and placeholder traffic do not extend life. After `HANSE_IDE_IDLE_STOP_MS` (default one hour, `0` disables) without activity and with no open WebSocket, the coordinator asks the runner to stop the container. |
| R6 | Deploy lock and drain disable starting/stopping; an already-running IDE remains proxied. A missing container shows `ide_missing` with the recreate command; runner-unavailable/missing-endpoint legacy behavior keeps the old direct proxy when the controller cannot manage the container. |
| R7 | `GET /api/ide/status` is cookie-only human auth, `GET`, `no-store`, returns `{state, phase, startedAt, error}`. No new DB migration, no UI SPA route changes, no per-app opt-in flag. |

## Decision

- **Compose/deployment:** add `profiles: ["ide"]` and `labels: { "hanse.ide": "true" }` to `ide`.
  Deployment creates the stopped container once (`docker compose --profile ide create ide`);
  `restart: unless-stopped` respects the manual stop. Existing deployments recreate `ide` once to
  gain the label. Disable auto-stop with `HANSE_IDE_IDLE_STOP_MS=0`.
- **Runner:** implement the three endpoints on the fixed `hanse.ide=true` labelled container
  (excluding `hanse.app.id`), serialized in the runner service; start/stop are idempotent. Start
  missing throws `409 ide_missing`; status reports `missing`.
- **Coordinator `IdeController`:** constructor-injected runner client, readiness probe (HTTP
  `GET /` status 2xx/3xx), deployment lock, drain, clock/sleep, and config. `ensureAccess()`
  triggers a single-flight start if stopped/error, returns immediately; startup flow sets
  `starting_container` -> `waiting_ready` -> `ready`/`error`, polling readiness until timeout.
  Missing endpoints/404 (older runner) fall back to legacy direct proxy (`ready`, no idle stop).
  `touch()` records proxied requests; `trackWebSocket()` increments/releases and touches on open
  and close. `checkIdle()` (timer unref'ed) stops only ready non-legacy, no active WS, idle timed
  out, not locked/draining; stop wait is awaited to completion on shutdown and late startup
  checks the stopped latch.
- **HTTP:** server keeps `proxyHttp` for ready; adds the status endpoint, placeholder document
  response (`ideStartupResponse`) with CSP (`script-src 'unsafe-inline'`, `connect-src 'self'`),
  non-document `503`s during startup, and WebSocket gating/activity tracking. Proxy continues to
  forward to `IDE_HOST:IDE_PORT` and validates `?folder` as before.
- **No new migration or runner API version bump:** endpoints are additive within API 5; older
  runner 404/legacy falls back as above.

## Non-goals

- Per-app IDE containers or per-app IDE enable toggles.
- True checkpoint/restore (CRIU) or pausing.
- Recreating the IDE container automatically from the coordinator/runner.

## Risks

- Compose profile requires the explicit one-time `create`; docs must explain it. A missing
  container shows an actionable error instead of being fabricated.
- Stopping the IDE kills its processes; auto-stop only runs with no open WebSocket/HTTP activity
  for an hour, and manual stop is intentionally absent.
- A proxy failure from an externally stopped container is recovered by reload; controller's
  startup flow rechecks runner status on the next access.

## Verification

- Runner IDE endpoint unit tests (missing/stopped/running/idempotent/start/stop/label).
- Controller tests (single-flight, phases/ready, running skip start, missing/error, lock/drain,
  timeout, legacy fallback, idle/WS/touch, stop latch/no late ready).
- HTTP tests (status cookie auth/405/no-store, placeholder + CSP/script, non-document 503,
  activity gating); existing proxy tests; full gates per `docs/process.md` including E2E because
  the HTTP surface changes.
