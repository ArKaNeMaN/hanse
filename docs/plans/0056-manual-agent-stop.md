# Plan 0056 - Manual agent stop

Status: implemented, 2026-12-19. Design:
[`docs/design/0052-manual-agent-stop.md`](../design/0052-manual-agent-stop.md).
Owner decisions: [`docs/open-questions.md`](../open-questions.md), stage
`0052-manual-agent-stop`. Plan review: passed (blockers folded where recorded in the design).

## Project profile binding

- Design reviewer: `oracle`; plan reviewer: `momus`; implementation: `developer` role; QA:
  `qa-engineer`; docs language: English.
- Design artifacts: `docs/design/` (index `docs/design/README.md`).
- Plans: `docs/plans/` (index `docs/plans/README.md`).
- Journal: `docs/journal/` (index `docs/journal/README.md`).
- Open questions: `docs/open-questions.md` and the relevant plan (none open for this stage).
- Verification commands: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:sensitive`, `npm run test:e2e` (rendered app page changes).
- Commit policy: the owner authorized the full delivery cycle for this stage in
  `docs/open-questions.md` stage `0052-manual-agent-stop`; one coherent stage commit is
  pre-authorized, no push is authorized.

## Goal and non-goals

Add a human-only manual stop action for managed applications (including the master application)
that uses the existing `InstanceManager.stopApp()` path and exposes Stop/Start controls on the
application page. No new migration, runner API change, bulk-stop UI, chat-page stop control, or
change to idle auto-stop / its master exclusion.

## Phase A - Manager stop options and locked deletion check

Files: `src/opencode/manager.ts`, `test/manager.test.ts`.

- Add exported `AgentTransitioningError` (`status = 409`, `code = "agent_transitioning"`).
- Extend `StopOptions` with optional `rejectIfBusy?: boolean` and `skipIfNotRunning?: boolean`.
- Inside `stopApp()`'s per-app lock, after `#assertDeploymentUnlocked("stop")` and before the
  busy check/guard/side effects, load `apps.deleting` + joined `projects.deleting`; if either is
  `1`, throw `DeletionPendingError` (deployment-lock error takes precedence).
- Busy check: when `rejectIfBusy` is true, throw `AgentTransitioningError`; otherwise keep
  returning `false`.
- Forward `skipIfNotRunning` into `#stopLocked` (extend its options object). `#stopLocked`
  tracks whether the runtime status probe failed. `skipIfNotRunning` skips (returns `false`
  before `recordStopIntent`, `last_stop_reason`, or any process transition) only when the probe
  did not fail, no in-memory entry exists, and status is not `running`/`starting`/`error`
  (confirmed `stopped`/absent). When the stop path runs (delete executed), `#stopLocked` returns
  `true` if `skipIfNotRunning` was requested; without the option it keeps returning `wasRunning`.
  `stopForDeletion()` (which calls `#stopLocked` without the option), `restartIfRunning`, and
  other existing callers are unchanged.
- Acceptance: tests cover busy skip/throw, confirmed-stopped skip without history, error-state/no-entry
  stop executing and returning true, failed probe still deleting, deleting marker rejection
  (after deployment lock), and unchanged existing stop behavior. Verification: targeted
  `npx vitest run test/manager.test.ts`.

## Phase B - HTTP stop route and error mapping

Files: `src/http/chat.ts`, `src/http/server.ts`, `src/http/errors.ts`, `test/stop-http.test.ts`
(or the existing HTTP test module with matching fixtures).

- In `src/http/errors.ts`, map `AgentTransitioningError` to `409 { error: "agent is
  transitioning; retry shortly", code: "agent_transitioning" }` with `Retry-After: 5`.
- In `src/http/chat.ts`, add `STOP_PATH = /^\/api\/apps\/([^/]+)\/stop$/`, path-based
  `isStopRoute(pathname: string): boolean`, and async `handleStop`.
  `handleStop`: auth human (`401` absent, `403` agent), method POST (`405`), cross-site check
  (`403 cross_site_request`), then lookup via `findApp(deps, projectParam(request),
  safeDecode(...))`; unknown -> `404 unknown_app`; deleting -> `409 deletion_pending`; missing
  manager -> `503 agent_unavailable`.
- Call `manager.stopApp(found.app.id, { source: "operator", reason: "stop", rejectIfBusy: true,
  skipIfNotRunning: true })`. Catch `DeletionPendingError` -> exact body `409 { error:
  "application is pending deletion", code: "deletion_pending" }` (same for the pre-check and the
  under-lock throw); map lifecycle errors through `lifecycleErrorResponse`; other failures ->
  `502 { error: "agent failed to stop", code: "agent_unavailable" }`.
- Success: `200 { appId, state: "stopped", stopped: true }` or `200 { appId, state: "stopped",
  stopped: false, reason: "not_running" }` using the shared `json()` helper (no extra headers).
- In `src/http/server.ts`, compute path-based `isStopRoute(url.pathname)` and dispatch
  `handleStop` before `isChat`/`handleChat` (after `isStart`), so non-POST returns 405.
- Acceptance: tests for auth, method, cross-site, unknown app, deletion pending, missing manager,
  success, not-running response, busy 409, deployment lock 409, runtime failure 502, and dispatch
  routing. Verification: targeted vitest for the new/updated HTTP tests.

## Phase C - Props and application-page UI

Files: `src/http/props/app.ts`, `ui/app-types.ts`, `ui/components/AppStateStrip.vue`,
`ui/pages/AppPage.vue`, `ui/components/AppStopDialog.vue`, `ui/components/AppStateStrip.test.ts`,
`ui/pages/AppPage.test.ts`, `test/application-props.test.ts`.

- Add `AppStartProps { action: string }` and `AppStopProps { action: string; dialogTitle: string;
  dialogBody: string }` to `AppProps` (`start`, `stop`), assembled in `buildAppProps` from
  `/api/apps/:app/{start,stop}?project=...`; no availability snapshot.
- `AppStateStrip`: props `canStart`, `canStop`, `actionsBusy` (default false); emits `start`,
  `stop`; render `#app-stop` (Stop agent, `stop` icon) and `#app-start` (Start agent) and disable
  all of `#app-restart`, `#app-stop`, `#app-start` when `actionsBusy` is true; preserve
  `#app-restart` behavior and process history.
- New `ui/components/AppStopDialog.vue` mirroring `AppRestartDialog.vue` (native dialog, stop copy,
  Cancel/Stop agent, busy state). Exact copy: title `Stop <appKey>?`, body "The agent container
  will be stopped to free memory. An active turn will be interrupted; sessions are kept.";
  buttons Cancel and "Stop agent" (busy label "Stopping…").
- `AppPage`: compute live `canRestart`, `canStop`, `canStart` from `processState`/`processPhase`
  and deletion pending: hide all while `stopping`; Stop for running/starting/error; Start for
  stopped/error; Restart for running/starting. Define `actionsBusy = restartBusy || stopBusy ||
  startBusy` and pass it to the strip; every handler (start/stop/restart) guards against busy.
  `stopAgent` opens the confirmation, confirming calls `view.stop.action` and on success closes
  the dialog and toasts "Agent stopped." when `stopped:true` else "Agent is not running."; on
  error it keeps the dialog open and pushes the API/error message (fallback "Could not stop the
  agent."). Start calls `view.start.action` and toasts success ("Agent started.") or error
  (fallback "Could not start the agent."); both refresh app/runtime. Wire both master and normal
  variants.
- Acceptance: UI tests for button visibility in running/starting/stopped/error/stopping states,
  combined busy disabling of all three buttons and dialog actions, dialog confirm/cancel,
  success/error toast and dialog-close behavior, mutation payloads, refresh, master variant.
  Verification: targeted vitest UI/props tests, then `npm run typecheck:ui`.

## Phase D - Documentation, journal, and gates

Files: `docs/current-state.md`, `docs/design/README.md`, `docs/plans/README.md`,
`docs/journal/README.md`, `docs/journal/0069-manual-agent-stop.md`,
`docs/design/0052-manual-agent-stop.md`, `docs/plans/0056-manual-agent-stop.md`.

- Update the design/plan header status lines, indexes, and current-state runtime/API/UI sections
  with `POST /api/apps/:app/stop`, stop outcome semantics, Stop/Start controls, and master
  behavior.
- Add index entries with implementation/verification status.
- Write journal `0069-manual-agent-stop.md` with phase evidence and any deviations.
- Run all verification commands from the profile. Record results. Create one coherent stage
  commit (pre-authorized by the owner decisions; no push).

## Invariants and risks

- `stopApp` remains the single stop/hibernation path; existing callers keep their boolean and
  skip behavior when the new options are absent.
- No secret material enters props, toasts, errors, or docs.
- A master stop is allowed; idle auto-stop still skips master.
- If a phase changes the design materially, stop and revise/re-review before proceeding.
