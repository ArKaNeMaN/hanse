# Journal 0069 - Manual agent stop

Status: implemented and verified, 2026-12-19. Design:
[`docs/design/0052-manual-agent-stop.md`](../design/0052-manual-agent-stop.md); plan:
[`docs/plans/0056-manual-agent-stop.md`](../plans/0056-manual-agent-stop.md).

- Manager: `AgentTransitioningError` (409 `agent_transitioning`); `StopOptions` gained
  `rejectIfBusy` and `skipIfNotRunning`; `stopApp()` rejects deletion markers under the per-app
  lock before side effects; confirmed stopped/absent apps skip without history/`last_stop_reason`;
  error-state/unknown-probe apps still run delete; existing callers keep boolean behavior.
- HTTP: path-based `isStopRoute`/`handleStop` dispatched before chat; human auth, POST-only,
  cross-site rejection, exact `404 unknown_app`, `409 deletion_pending`, `503 agent_unavailable`,
  lifecycle mappings (lock/busy), `502 agent_unavailable` on runtime failure, and `200` with
  `stopped:true` or `stopped:false,reason:"not_running"`.
- UI: `AppStartProps`/`AppStopProps`, AppStateStrip Stop/Start/Restart controls with busy
  disabling, `AppStopDialog`, live `canStop`/`canStart`/`canRestart` (hides while stopping,
  error shows both), toasts/refresh, normal+master variants.
- Evidence: targeted manager stop options (5), stop route (4), HTTP dispatch (1), AppStateStrip
  (1), AppPage stop/start/busy tests (5) passed; typecheck/typecheck:ui passed at phase end.

## Final gate evidence (2026-12-20)

- `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`, `npm run check:ui`,
  `npm run check:sensitive` passed.
- Server Vitest (`--maxWorkers=2`): 219 files passed, 4 skipped; 3,801 tests passed, 4 skipped;
  one known vitest-worker `onTaskUpdate` RPC timeout diagnostic under host load (journal 0068 note).
- UI Vitest (`--maxWorkers=2`): 101 files, 887 tests passed.
- E2E (`npm run test:e2e`): 159 passed, 1 skipped.
