# Manual agent stop (unified stop path)

Status: implemented and verified (journal 0069), 2026-12-19. Plan:
[`docs/plans/0056-manual-agent-stop.md`](../plans/0056-manual-agent-stop.md). Design review `oracle`
PASS WITH FIXES (folded); plan review `momus` PASS.
Owner decisions: `docs/open-questions.md`, stage `0052-manual-agent-stop`.

## 1. Context

Today the coordinator can start (`POST /api/apps/:app/start`), restart
(`POST /api/apps/:app/restart`), and auto-stop idle applications
(`AgentMaintenanceScheduler` -> `InstanceManager.stopApp()`), but there is no human-only stop
action. Restart is stop plus ensure, so it frees memory only momentarily. The application page's
state strip exposes `Restart agent` for running/starting apps; a stopped app can be started from
the chat page only.

The owner chose the stop action as the single agent "hibernation" path: manual stop, idle
auto-stop, and later memory-pressure reaping must all end in `InstanceManager.stopApp()`, which
already owns the per-app lock, deployment-lock check, runtime deletion, preview/token cleanup,
and process-history transition. Manual stop must reuse that path rather than add a second stop
implementation.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | A human operator can stop any managed application (including the master application) with a confirmed UI action. |
| R2 | A human-only JSON endpoint `POST /api/apps/:app/stop` performs the stop through the existing `InstanceManager.stopApp()` path. |
| R3 | Stopping frees the container; sessions, messages, files, settings, and images remain, and the existing start endpoint restarts the app. |
| R4 | The stop actions accept an active turn interruption only after explicit confirmation; no automatic guard veto is added for manual stops. |
| R5 | Agent principals cannot call the stop endpoint; cross-site mutations, deletion-pending apps, deployment locks, and a missing runtime keep the existing typed error mappings. |
| R6 | The application page shows `Stop agent` while running/starting and a direct `Start agent` while stopped or in error, with the existing state refresh and truthful runtime transitions. |
| R7 | No new database migration, no runner API change, and no changes to idle auto-stop or its master exclusion. |

## 3. Decision

### 3.1 HTTP contract

Add `POST /api/apps/:app/stop?project=<projectId>` next to the existing start route in
`src/http/chat.ts` and dispatch it in `src/http/server.ts` before the `/api/apps/*` chat catch-all.

- Authentication: human principal only (`principalFrom`; absent -> `401`, agent -> `403`).
- Method: `POST` only (`405` otherwise).
- Cross-site `Origin` check: reuse `crossSiteMutation`; reject `403 cross_site_request` before
  looking up or mutating the app (same as `/start`).
- Application lookup: reuse `findApp(deps, projectParam(request), safeDecode(app))`; unknown ->
  `404 { error: "unknown application: <app>", code: "unknown_app" }`.
- Deleting app or project -> `409 { error: "application is pending deletion", code:
  "deletion_pending" }`.
- Missing manager -> `503 { error: "agent runtime is not configured", code: "agent_unavailable" }`.
- Call `manager.stopApp(found.app.id, { source: "operator", reason: "stop", rejectIfBusy:
  true, skipIfNotRunning: true })`. `stopApp` itself enforces the deployment lock
  (`DeploymentInProgressError` mapped by `lifecycleErrorResponse` to the shared `409
  deployment_in_progress` body), takes the per-app lock, re-checks deletion markers under that
  lock, and reports a busy app as a typed conflict.
- Typed errors: `DeletionPendingError` -> `409 { error: "application is pending deletion", code:
  "deletion_pending" }`; `AgentTransitioningError` -> `409 { error: "agent is transitioning; retry
  shortly", code: "agent_transitioning" }` with `Retry-After: 5` (mapped by
  `lifecycleErrorResponse`); deployment lock through `lifecycleErrorResponse`; other runtime
  failures -> `502 { error: "agent failed to stop", code: "agent_unavailable" }`.
- Success response: `200 { appId, state: "stopped", stopped: true }` when the stop path actually
  ran (a running/starting/error app, or an unconfirmed probe whose delete was executed), and
  `200 { appId, state: "stopped", stopped: false, reason: "not_running" }` only when the route
  skipped a confirmed stopped/absent app. With `skipIfNotRunning` the manager's boolean means
  "stop path executed" (`false` only on a confirmed skip), so the response is truthful even when
  `wasRunning` was false. No process-history event is fabricated and `last_stop_reason` is not
  overwritten on a skip. JSON response uses the existing `json()` helper with no extra headers
  (matching `/start`); the route is JSON-only (the SPA uses `apiMutation`).
- Dispatch: `isStopRoute(pathname)` is path-based (any method) and routes `/api/apps/:app/stop`
  to `handleStop` before the `/api/apps/*` chat catch-all. `handleStop` then applies auth
  (`401`/`403`), method (`405`), and cross-site checks in that order, so non-POST requests return
  `405` instead of falling through to chat.

### 3.2 Manager

`InstanceManager.stopApp()` keeps its return type and existing callers (idle auto-stop, future
reaper) unchanged, with three small additive behaviors in the same locked stop path:

- Under the per-app lock, before any side effect, reject apps whose app/project row is marked
  `deleting` with `DeletionPendingError`. This closes the pre-lock race with deletion and applies
  to every `stopApp` caller; `stopForDeletion()` remains the deletion-owned path.
- `StopOptions.rejectIfBusy` (default `false`): when a restart is claimed, a launch is in flight,
  or an image build is active, throw `AgentTransitioningError` (status 409, code
  `agent_transitioning`) instead of returning `false`. Existing callers keep the boolean `false`.
- `StopOptions.skipIfNotRunning` (default `false`): after probing runtime status inside
  `#stopLocked`, skip only when the probe did not fail and the app is neither in memory nor
  reported `running`/`starting`/`error` (that is, confirmed `stopped` or absent). Runtime `error`
  must not skip, because an error-state app can still own a failed/live container. A skip returns
  `false` before writing the stop intent, `last_stop_reason`, or any process transition. When a
  stop path actually runs (delete executed), `skipIfNotRunning` returns `true` even if
  `wasRunning` was false; existing callers that do not set the option keep the `wasRunning`
  boolean result. If the probe failed, keep the current delete attempt so an unconfirmed container
  is not abandoned.

Manual stop still uses the same `stopApp()` path: it records `operator` / `stop` on an actual
stop, runs `recordStopIntent` (so an interrupted active turn is not auto-resumed), deletes the
container, clears previews, revokes the per-app MCP token, and returns the final stopped status.

### 3.3 UI

The application page (`ui/pages/AppPage.vue`, both normal and master variants) renders runtime
actions in `ui/components/AppStateStrip.vue`. Visibility and busy state are computed live in
`AppPage` from `processState`/`processPhase` (the existing `canRestart` pattern), not taken from a
static server snapshot:

- `Restart agent` stays for running/starting apps, hidden while `processPhase === "stopping"`.
- `Stop agent` (`#app-stop`) is shown for running, starting, or error apps when not
  deletion-pending and not `stopping`. Error is included because a failed stop/delete can leave a
  live container while the process row is `error`; stopping that container must remain possible.
- `Start agent` (`#app-start`) is shown for stopped or error apps when not deletion-pending and
  not `stopping`; this gives a direct restart path after a manual stop using the existing start
  endpoint.
- All runtime action buttons are disabled while a start/stop/restart request is in flight to
  prevent duplicate mutations.
- `Stop agent` opens a native-dialog confirmation (`ui/components/AppStopDialog.vue`, mirroring
  `AppRestartDialog.vue`) explaining that an active turn is interrupted and memory is freed while
  sessions are kept. Confirming calls the stop action, closes the dialog, pushes a toast
  (`stopped: true` -> "Agent stopped."; `stopped: false` -> "Agent is not running.") and refreshes
  the page/runtime state. `Start agent` calls the start action directly, pushes success/error
  toast, and refreshes.
- Page props carry only action URLs and stop dialog copy (`AppStartProps`, `AppStopProps` on
  `AppProps`): `/api/apps/:app/{start,stop}?project=...`, `dialogTitle`, `dialogBody`. No
  availability snapshot or secret is added to props.
- The project table and chat page keep their existing links and actions; the application page is
  the single place for manual stop in this stage.

### 3.4 Master application

The stop/start actions are available for the master app on its application page under the same
conditions. The idle maintenance scheduler keeps its existing master exclusion (R7); only manual
stops and the future memory-pressure reaper may stop master. Master chat already lazily ensures
its agent, so a stopped master can be resumed from chat.

## 4. Alternatives considered

- **A separate force-kill/restart path**: rejected by the owner; all stops must use `stopApp()`.
- **Stop only via chat stop-turn action**: rejected; chat's Stop aborts a turn, not the
  container, and does not free memory.
- **Hide Stop when an agent is active**: rejected; the owner accepted confirmation-only
  interruption for manual stop, matching the existing restart dialog semantics.
- **Async stop with `202`**: not needed; manual stop should report the truthful stopped state and
  process history already exposes `stopping`; runtime deletion is bounded.

## 5. Non-goals

- Memory-pressure reaping, host RAM monitoring, and IDE lifecycle changes (separate stages).
- Turning `stopApp` into a hard kill or changing the runner API.
- Per-project bulk stop / "stop all idle" controls.
- Changing auto-stop or its master exclusion.

## 6. Risks

- Manual stop of the master app can interrupt its active operator work; confirmation is the
  accepted mitigation.
- Showing both Start and Stop in `error` state is intentional (a live container can remain after a
  failed stop/delete, and `ensure` alone may only reconnect it); the UI copy and tests pin both
  controls.
- Changing `stopApp` with opt-in options must preserve existing callers: idle auto-stop and the
  future reaper do not set `rejectIfBusy`/`skipIfNotRunning`, so their boolean/skip behavior stays
  unchanged.
- If the runtime delete fails after a container stopped, the existing stop-recovery path in
  `InstanceManager` handles it; no new HTTP-level compensation is added.

## 7. Verification

- Unit/HTTP tests for auth, method, cross-site, unknown app, deletion pending (including the
  under-lock marker re-check), missing manager, successful stop, `stopped: false` (not running
  with no history write), busy `409 agent_transitioning`, deployment lock mapping, and runtime
  failure mapping.
- Manager tests for `rejectIfBusy` and `skipIfNotRunning` (including failed status probe still
  attempting stop), the under-lock deletion rejection, and existing `stopApp` callers unchanged.
- UI tests for `AppStateStrip` button visibility and `AppPage` stop confirmation/start/stop
  mutation, busy disabling, `stopping` phase hiding, and error-state controls (normal and master
  variants).
- Required repository gates from `docs/process.md`: `npm run lint`, `npm run typecheck`,
  `npm run typecheck:ui`, `npm test`, `npm run build`, `npm run check:sensitive`, and
  `npm run test:e2e` because the rendered application page changes.

## 8. Design review

Independent design review (`oracle`, 2026-12-19): PASS WITH FIXES. Findings folded in above:

1. `stopApp()` returning `false` covers busy skips and already-stopped apps, and an error-state
   app may still own a live container; added `rejectIfBusy`/`skipIfNotRunning`, a precise 200/409
   contract, and explicit error-state UI controls.
2. Already-stopped calls previously still wrote stop history; added the opt-in no-op path and
   pinned no-history behavior for the HTTP route.
3. Deletion-pending was only a pre-lock check; placed the marker re-check under the app lock in
   `stopApp()` and mapped `DeletionPendingError` in the route.
4. UI availability was a stale server snapshot; moved visibility/busy/`stopping` state to live
   `processState`/`processPhase` computed values and added mutation disabling.
5. Non-POST route dispatch would have fallen to chat (404); specified the stop route matcher and
   handler dispatch alongside the start route, preserving auth/method/CSRF ordering and exact
   `cache-control: no-store` headers.

Re-review (`oracle`, 2026-12-19): FIXES, two remaining blockers, both folded in: (a)
`skipIfNotRunning` now skips only a confirmed `stopped`/absent app, never runtime `error` or a
failed probe, and returns `true` when the stop path actually ran so the HTTP result and UI toast
stay truthful; (b) `isStopRoute(pathname)` is explicitly path-based and dispatched to `handleStop`
so non-POST requests return 405 instead of falling to chat, and response headers follow `/start`
exactly. Design cleared for planning.
