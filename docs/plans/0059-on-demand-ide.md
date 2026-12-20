# Plan 0059 - On-demand shared IDE lifecycle

Status: implemented, 2026-12-19. Design:
[`docs/design/0055-on-demand-ide.md`](../design/0055-on-demand-ide.md). Owner decisions:
[`docs/open-questions.md`](../open-questions.md), stage `0055-on-demand-ide`.

## Project profile binding

- Design reviewer `oracle`; plan reviewer `momus`; implementer `developer`; QA `qa-engineer`;
  docs English. Indexes: `docs/design/README.md`, `docs/plans/README.md`,
  `docs/journal/README.md`; open questions `docs/open-questions.md` + plan (none).
- Verification: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:sensitive`, `npm run test:e2e` (HTTP/IDE surface changes).
  Commit pre-authorized by owner decision; no push.

## Goal and non-goals

The shared IDE container stays stopped by default and after one hour without activity; opening
`/ide` starts it and shows a placeholder with real driver phases; the coordinator proxies normally
once ready. No per-app IDE enable flag, no checkpoint/restore, no coordinator container creation.

## Phases (implemented)

### A - Runner endpoints and Compose default-off

Files: `src/agent/protocol.ts`, `src/agent/client.ts`, `src/runner/server.ts`, `compose.yaml`,
`test/runner-ide.test.ts`.

- Protocol/client: `RuntimeIdeStatus`, optional `ideStatus?`/`ideStart?`/`ideStop?`; client
  treats 404/transport on status as legacy/undefined.
- Runner: `GET /v1/ide/status`, `POST /v1/ide/start`, `POST /v1/ide/stop`, runtime auth, fixed
  `hanse.ide=true` label (no `hanse.app.id`), serialized via an in-process lock; missing ->
  status `{state:"missing"}`, start `409 ide_missing`, stop `{state:"missing"}`; idempotent
  running/stopped transitions.
- Compose: `ide` profile `["ide"]`, label `hanse.ide: "true"`; `restart: unless-stopped` kept.

### B - IdeController

Files: `src/coordinator/ide-controller.ts`, `src/cli/commands.ts`, `test/ide-controller.test.ts`.

- `resolveIdeConfig`: `HANSE_IDE_IDLE_STOP_MS` default 3_600_000 (0 disables; invalid warns and
  falls back), ready timeout 30 s, poll 500 ms, idle check interval min(60 s, idle/2).
- `checkIdeReady(host, port)` HTTP `GET /` 2xx/3xx with timeout.
- Controller state machine: `ensureAccess()` starts single-flight if stopped/error; phases
  requested -> starting_container -> waiting_ready -> ready/error; errors for
  deployment_locked, draining, ide_missing, ready_timeout, start_failed; legacy fallback when
  runner has no endpoints/404; `touch`/`trackWebSocket` activity; `checkIdle` stops after
  idleStopMs only when ready/legacy=false/no WS/not locked or draining; `stop()` sets latch and
  awaits flows; late checks never write after stop.
- CLI constructs in runner mode with runner client, readiness probe, lock, drain, logger;
  passes to HTTP deps; starts with background loops; stops before DB close.

### C - HTTP status, placeholder, WebSocket gating, docs

Files: `src/http/ide-startup.ts`, `src/http/server.ts`, `src/http/handler.ts`, `test/http.test.ts`,
`.env.example`, `README.md`, `docs/deployment.md`, `docs/current-state.md`.

- `GET /api/ide/status`: cookie-only human auth, GET only (405), `no-store`, returns controller
  status; 503 if controller absent.
- `/ide` HTTP/WS gating: if not ready, HTML document navigation gets the self-contained startup
  page (`/api/ide/status` polling, real phase/elapsed, error+Retry, reload on ready, CSP with
  inline style/script + self connect), other requests/WS get 503 `Retry-After: 1`; ready requests
  call `touch()` and proxy; WebSocket opens track/release and touch; `?folder` validation
  unchanged.
- Docs: default-off Compose profile and one-time `docker compose --profile ide create ide`;
  `HANSE_IDE_IDLE_STOP_MS` env; on-demand behavior and placeholder; update deployment/README/
  current-state and indexes.

## Verification evidence

- Targeted: `npx vitest run test/ide-controller.test.ts` (8 tests), `test/runner-ide.test.ts`
  (2), `test/http.test.ts` IDE gating (1), plus feature 1-3 targeted suites; `npm run typecheck`
  and `npm run typecheck:ui` pending final gate run.
- Final full gates are recorded in journal `0072-on-demand-ide.md`.

## Invariants and risks

- No secret or host path is exposed by status/placeholder; status is cookie-only.
- Existing `/ide/?folder=` proxy contract and login redirects remain unchanged.
- Default-off profile requires a documented one-time container creation; missing container shows
  the exact create command; older runner without endpoints keeps legacy proxy behavior.
