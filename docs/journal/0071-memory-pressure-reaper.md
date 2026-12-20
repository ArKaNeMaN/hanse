# Journal 0071 - Memory-pressure reaper

Status: implemented and verified, 2026-12-19. Design:
[`docs/design/0054-memory-pressure-reaper.md`](../design/0054-memory-pressure-reaper.md); plan:
[`docs/plans/0058-memory-pressure-reaper.md`](../plans/0058-memory-pressure-reaper.md).

- Stop reason: `StopIntentReason.memory_pressure` and `STOP_INTENT_REASON` mapping; recovery
  `#freshIntent` accepts it; `SESSION_NOTICE_REASONS` includes it and `SUPPRESS_REASONS` suppresses
  agent-stopped notices so reaps never enqueue Telegram alerts; manager maps reason to
  `memory_pressure` intent.
- Reaper: `MemoryPressureReaper` on fresh `critical` samples only, one stop per sample, oldest
  activity first using the idle-maintenance COALESCE SQL, includes master, skips active/terminal/
  deleting/transitioning/building/lock/drain, under-lock guard re-checks activity/terminal/state/
  transitions/fresh critical view, `stopApp({source:"system",reason:"memory_pressure",
  rejectIfBusy:true,guard})`, error cooldown 5 min, event `app.memory_pressure_stopped` with
  identity/level/bytes/threshold/lastActivity/sample/reason, single-flight, `stop()` awaits the
  in-flight flow/no late writes; CLI wiring start/stop around shutdown.
- Evidence: reaper tests (5, including null timestamp/master ordering, guard abort, cooldown,
  stop wait), manager reason test (1), notice matrix memory_pressure suppression (1) pass.

## Final gate evidence (2026-12-20)

- `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`, `npm run check:ui`,
  `npm run check:sensitive` passed.
- Server Vitest (`--maxWorkers=2`): 219 files passed, 4 skipped; 3,801 tests passed, 4 skipped;
  one known vitest-worker `onTaskUpdate` RPC timeout diagnostic under host load (journal 0068 note).
- UI Vitest (`--maxWorkers=2`): 101 files, 887 tests passed.
- E2E (`npm run test:e2e`): 159 passed, 1 skipped.
