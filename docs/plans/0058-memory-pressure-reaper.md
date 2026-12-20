# Plan 0058 - Memory-pressure reaper

Status: implemented, 2026-12-19. Design:
[`docs/design/0054-memory-pressure-reaper.md`](../design/0054-memory-pressure-reaper.md).
Owner decisions: [`docs/open-questions.md`](../open-questions.md), stage
`0054-memory-pressure-reaper`. Plan review: passed (blockers folded where recorded in the design).

## Project profile binding

- Design reviewer `oracle`; plan reviewer `momus`; implementer `developer`; QA `qa-engineer`;
  docs English. Design/index `docs/design/README.md`; plans/index `docs/plans/README.md`;
  journal/index `docs/journal/README.md`; open questions `docs/open-questions.md` + plan (none).
- Verification commands: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:sensitive` (plus `npm run test:e2e` if a rendered route changes;
  this stage does not). Commit pre-authorized by owner decision; no push.

## Goal and non-goals

When the fresh host-memory view is `critical`, stop one idle eligible agent app (including
master) per fresh sample, oldest last activity first, through `stopApp()` with reason
`memory_pressure`, with event audit and all existing safety guards. No active kills, no new
migration/runner API, no Telegram per-app alerts, no UI controls.

## Phase A - Stop reason vocabulary

Files: `src/opencode/recovery.ts`, `src/opencode/manager.ts`, `src/notifications/catch-up.ts`,
`test/manager.test.ts`, `test/recovery*.test.ts` (existing relevant modules),
`test/notification-predicate.test.ts`.

- Add `"memory_pressure"` to `StopIntentReason`; add `STOP_INTENT_REASON.memory_pressure =
  "memory_pressure"`; allow it in `#freshIntent` and include it in `SESSION_NOTICE_REASONS`.
  It is non-restart (`restartLike` false; resume stays `skipped_stopped`).
- In `InstanceManager.stopApp()` map `options.reason === "memory_pressure"` to intent
  `memory_pressure` (alongside existing `auto_stop` handling), preserving `operator`/`stop`
  defaults, `rejectIfBusy`, `skipIfNotRunning`, and guard semantics.
- Acceptance: manager stop with reason records `source: "system"`, reason `memory_pressure`,
  calls recordStopIntent with that reason, skips auto-resume; existing `auto_stop`/manual paths
  unchanged. Verify targeted manager/recovery tests.

## Phase B - MemoryPressureReaper service

Files: `src/coordinator/memory-pressure-reaper.ts` (new), `src/cli/commands.ts`,
`test/memory-pressure-reaper.test.ts` (new).

- Implement `MemoryPressureReaper` with options `{ db, manager, activity, terminalSessions,
  deploymentLock?, drain, hostMemory, logger?, intervalMs, now?, stopWaitMs? }`:
  - `start()` unref interval; `stop()` clears timer, sets latch, awaits in-flight at most 10 s
    (no writes after latch); `runOnce()` single-flight report `{evaluated, stopped?, skipped[]}`.
  - `runOnce()` checks `hostMemory.view()` fresh `critical` and `sampledAt !== #lastActedSample`;
    query candidates ordered `lastActivityAt ASC, a.id ASC` with same timestamp expression as idle
    maintenance, running + process phase ready/null, not deleting; no master exclusion.
  - Iterate candidates: skip cooldown map (5 min on errors), restarting/launching/building,
    terminal active, `activity.isActive`, deployment lock, draining/shutting down; for first
    eligible call `manager.stopApp(id, { source: "system", reason: "memory_pressure",
    rejectIfBusy: true, guard })`. Guard re-checks deploy lock/drain, terminal, activity,
    non-deleting running/ready state, `isRestarting`/`isLaunching`/`isBuilding` false, and fresh
    critical view. On false/typed errors mark skip and continue; on thrown error set 5-min cooldown
    and stop; on success record one event `recordEvent(db, appId,
    "app.memory_pressure_stopped", payload)` containing appId/projectId/appKey/level/availableBytes/
    totalBytes/thresholdBytes/lastActivityAt/sampledAt/reason and mark the sample acted; break.
    No victim records no event and logs bounded per sample/hour.
  - Event writes and meta are only in-memory reaper state; no new schema.
- CLI: construct after `hostMemory`/`activity`/`terminalSessions`/`drain`/`deploymentLock`;
  start after `hostMemory.start()`; stop before DB close in shutdown (after maintenance stop);
  expose no HTTP deps unless needed (not needed).
- Acceptance: fake clock/monitor/manager/activity/terminal tests for every R1-R6 skip and action
  path, ordering/tie-break (including NULL activity/started_at fallback), master included,
  one-per-sample, guard abort (activity/terminal/deleting/building/lock/fresh-view), error
  cooldown, event payload including `level`, await-to-completion stop with no post-stop event
  write. Verify targeted tests.

## Phase C - Documentation, record, gates

Files: `docs/design/0054-memory-pressure-reaper.md` (status), `docs/plans/0058-memory-pressure-reaper.md`
(status), `docs/design/README.md`, `docs/plans/README.md`, `docs/journal/README.md`,
`docs/journal/0071-memory-pressure-reaper.md`, `docs/current-state.md`, `.env.example` /
`docs/deployment.md` only if documenting behavior/defaults needs clarification.

- Add indexes; update current-state with reaper behavior, master inclusion, event/reason, and
  guard conditions; update design/plan status headers.
- Write journal 0071 with phase evidence and gate output.
- Run all profile verification commands; record results; one coherent stage commit (pre-authorized,
  no push).

## Invariants and risks

- All stops go through `stopApp()`; no direct runtime.delete or kill; active work/terminal never
  stopped.
- One stop per fresh monitor sample; stale/unavailable view never triggers; no writes after stop.
- Master is included in reaper candidates only; idle maintenance/auto-update exclusions remain.
- Existing stop behavior and tests unchanged when new options are not used.
