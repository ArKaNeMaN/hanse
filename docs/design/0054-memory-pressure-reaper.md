# Memory-pressure reaper (idle agent auto-stop on low host RAM)

Status: implemented and verified (journal 0071), 2026-12-19. Plan:
[`docs/plans/0058-memory-pressure-reaper.md`](../plans/0058-memory-pressure-reaper.md). Design review
`oracle` FAIL (3 blockers folded); plan review `momus` FAIL (2 blockers folded).
Owner decisions: `docs/open-questions.md`, stage `0054-memory-pressure-reaper`.

## 1. Context

Host memory telemetry and warning thresholds exist from `0053-host-memory-warning`. When the host
is in its `critical` (reclaim) band, the owner wants idle application containers stopped
automatically, oldest by last agent activity first, using the same `stopApp()` path as manual and
idle auto-stop. The owner explicitly allowed the master application to be stopped under the same
conditions; all other existing safety conditions apply.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | When the latest fresh host-memory view is `critical` (not stale/unavailable), stop at most one eligible running application per fresh monitor sample, oldest by last agent activity first. |
| R2 | Eligible: managed app (including master) in `running` with process phase `ready`/null, app/project not deleting, no operator terminal, no active agent work (`AgentActivityService.isActive` false), not restarting/launching/building, no deployment lock, not draining/shutting down. |
| R3 | Stop uses `InstanceManager.stopApp()` with `source: "system"`, `reason: "memory_pressure"`, `rejectIfBusy: true`, and a guard that re-checks the same conditions (including restarting/launching/building) plus the fresh critical view under the per-app lock. |
| R4 | Equal-timestamp ordering is deterministic (app id tie-break); the oldest timestamp uses the idle-maintenance SQL form `MAX(COALESCE(a.last_agent_activity_at, a.created_at), COALESCE(i.started_at, a.created_at), a.created_at)` (nullable operands must not produce NULL). |
| R5 | Each executed stop records one `app.memory_pressure_stopped` event with the app/project identity (`appId`, `projectId`, `appKey`), `level`, sample timestamp, threshold bytes, available/total bytes, last activity, and reason. Failures/skips are logged bounded; an error cooldown prevents hammering a failing app. No Telegram per-app alert is added (`memory_pressure` is suppressed in the notification reason matrix). |
| R6 | The reaper only acts on a new monitor sample timestamp, never twice on the same sample, and is single-flight; `stop()` awaits an in-flight stop to completion before returning and no late tick/event writes occur after stop (late resolver checks the stopped latch). |
| R7 | No database migration, no runner API change, and no change to existing idle auto-stop/auto-update or manual stop behavior (except adding the `memory_pressure` stop reason to recovery/notice vocabulary). |

## 3. Decision

### 3.1 Reaper component

New `src/coordinator/memory-pressure-reaper.ts` with `MemoryPressureReaper`:
- Dependencies: `db`, `manager` (methods `isRestarting`, `isLaunching`, `isBuilding`, `stopApp`),
  `activity` (`isActive`), `terminalSessions.isActive`, `deploymentLock.isActive`, `drain`
  (`isDraining`, `isShuttingDown`), `hostMemory.view()`, `logger`, `config.intervalMs` (reuse
  `HANSE_HOST_MEMORY_INTERVAL_MS`, default 30 s), `now`, optional `maxConcurrent` n/a (one stop).
- `start()` creates an unref'ed interval (and optionally runs once immediately); `stop()` clears
  the timer, sets a stopped latch, and awaits in-flight work for at most 10 s (same pattern as
  `HostMemoryMonitor`). `runOnce()` is single-flight and returns a small report.
- `runOnce()` returns early unless `view !== null && view.level === "critical"` and
  `view.sampledAt` differs from the last acted sample. Query candidate rows ordered by
  `lastActivityAt ASC, a.id ASC`:
  ```sql
  SELECT a.id, a.project_id, a.app_key, MAX(...) AS lastActivityAt
  FROM instances i JOIN apps a ... JOIN projects p ...
  WHERE COALESCE(i.runtime_state, i.state) = 'running'
    AND (i.process_phase IS NULL OR i.process_phase = 'ready')
    AND a.deleting = 0 AND p.deleting = 0
  ORDER BY lastActivityAt ASC, a.id ASC
  ```
  Skip rows in error cooldown; skip if target is transitioning/building, terminal active, activity
  active, deployment locked, or draining. For the first eligible row call `manager.stopApp(id,
  { source: "system", reason: "memory_pressure", rejectIfBusy: true, guard })`; guard re-checks:
  deadline? no deadline across one stop; `drain` not active, deployment lock inactive, terminal
  inactive, `activity.isActive(id)` false, target still running/ready/not-deleting, and
  `hostMemory.view()` still fresh critical (newer sample may have recovered). On success record
  event and stop the loop; on `DeletionPendingError`/`AgentTransitioningError`/guard false/error
  cooldown the app (error cooldown 5 min) and continue to the next candidate? Stop after a failure
  to avoid hammering; skipped candidate continues to next. No victim -> record no event; log at
  most once per sample/hour for no-candidate.
- Master: included in candidates (no `isMasterApp` exclusion). Existing idle maintenance remains
  unchanged.

### 3.2 Stop reason vocabulary

Extend `StopIntentReason`/`STOP_INTENT_REASON` with `memory_pressure` (recovery notice reason
`memory_pressure`), include it in `SESSION_NOTICE_REASONS`, allow it in recovery `#freshIntent`,
and map `manager.stopApp`'s intent when `options.reason === "memory_pressure"`. It is a
non-restart intent (resume stays skipped_stopped), same as `auto_stop`. Add `memory_pressure` to
`SUPPRESS_REASONS` in `notifications/catch-up.ts` so any agent-stopped notice is never sent to
Telegram, matching the owner's no-Telegram-per-reap decision.

### 3.3 Wiring

CLI constructs the reaper after manager/activity/terminal/hostMemory are available, passes it to
`createHttpServer`/`HttpDeps` only if needed for status (not required for props in this stage),
starts it with the maintenance loop, and awaits `stop()` in shutdown before DB close. No UI controls
or new settings.

## 4. Alternatives considered

- Reuse `AgentMaintenanceScheduler` idle pass: it runs every 5 min, excludes master, and is tied
  to idle-age thresholds; reusing its scheduler would add pressure logic into a different
  lifecycle. A small dedicated reaper sharing the same selection/guard rules is clearer.
- Stopping all eligible apps at once: rejected; one per fresh sample allows memory to recover and
  avoids over-reacting to a transient low reading.
- Killing active agents: rejected; only idle apps (activity false, no terminal) are eligible.
- Stop at warning level: warning is the operator alert band; automatic stops use the critical
  reclaim band (default 768 MiB), matching the hysteresis design.

## 5. Non-goals

- Killing active agents, changing limits, or editing IDE lifecycle.
- Per-app Telegram notifications for each reap (events/process history/UI history only).
- New DB migration or runner API.

## 6. Risks

- Low memory can change between selection and stop; the under-lock guard re-checks activity,
  terminal, deletion, lock/drain, and fresh critical state, and `stopApp` uses the existing shared
  stop path (never a raw kill).
- Stopping master interrupts a long-running master turn only if it is not active; active work is
  protected by `isActive` and the guard.
- A slow stop can overlap a monitor tick; single-flight/sample timestamp prevents duplicate
  stops and bounded stop keeps shutdown safe.

## 7. Design review

Independent design review (`oracle`, 2026-12-19) returned FAIL with three blockers, all folded
in: nullable SQL operands now use the exact idle-maintenance COALESCE expression; the under-lock
guard re-checks restarting/launching/building; shutdown awaits the in-flight stop (and late
resolvers check the latch) instead of abandoning it at a 10 s bound. Plan review (`momus`,
2026-12-19) found event payload `level` omitted and `memory_pressure` notices unsuppressed for
Telegram; both are now specified in R5/§3.2 and the plan.

## 8. Verification

- Fake-clock reaper tests: no action at ok/warning/stale/null; stops oldest eligible once per
  sample; master included; skips active/terminal/deleting/transitioning/building/locked/drained;
  guard re-check aborts when activity appears; same sample no double stop; error cooldown/skip
  next candidate; event payload; bounded stop/no writes after stop.
- Manager/recovery tests for `memory_pressure` intent mapping/recovery notice reason and
  non-resume behavior; existing maintenance tests unchanged.
- All gates from `docs/process.md`; no new rendered route (targeted UI unaffected, full E2E only as
  required by the profile).
