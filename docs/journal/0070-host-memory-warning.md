# Journal 0070 - Host memory monitoring and low-memory warnings

Status: implemented and verified, 2026-12-19. Design:
[`docs/design/0053-host-memory-warning.md`](../design/0053-host-memory-warning.md); plan:
[`docs/plans/0057-host-memory-warning.md`](../plans/0057-host-memory-warning.md).

- Runner: `parseHostMeminfo`/`readHostMeminfo` (KiB -> bytes, MemAvailable fallback, swap rules,
  validation/clamps), `HANSE_HOST_MEMINFO_PATH` config, `GET /v1/host-stats` (runtime auth, GET,
  `503 host_stats_unavailable`); Dockerfile creates `/host/proc`; Compose mounts host
  `/proc/meminfo` read-only and passes the four coordinator memory env defaults; client
  `hostStats?` treats 404/transport/503 as unavailable.
- Coordinator: `HostMemoryMonitor` with config validation (1536/768/256 MiB, 30 s), exact
  hysteresis transition table, one transactional event/meta/notification write per transition,
  `notification_meta` `host.memory.level`, no initial-ok event/alert, stale/unavailable views,
  bounded stop/no-write latch; `enqueueHostMemoryAlert` builds/sanitizes markdown, respects
  global notifications enabled/mode, optional public link, dedupe chunk keys, global outbox rows.
- Schema/notifications: migration v32 `host-memory-notification-kind` (backwardCompatible true,
  requiresExclusive true) rebuilds `notification_outbox` preserving rows/columns/FKs/indexes;
  `host_memory` added to store/format unions; `formatNotificationBody` returns sanitized
  multiline explicit message only.
- UI: OverviewProps/boot/`/api/ui/overview` hostMemory injection; overview `#host-memory-warning`
  banner (warning/critical with available/total/threshold/sample, none for ok/null).
- Evidence: runner host stats tests (5), monitor/notify tests (5), Telegram format host test,
  overview banner test, migration v32 preservation test pass; typecheck/typecheck:ui pass.

## Final gate evidence (2026-12-20)

- `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`, `npm run check:ui`,
  `npm run check:sensitive` passed.
- Server Vitest (`--maxWorkers=2`): 219 files passed, 4 skipped; 3,801 tests passed, 4 skipped;
  one known vitest-worker `onTaskUpdate` RPC timeout diagnostic under host load (journal 0068 note).
- UI Vitest (`--maxWorkers=2`): 101 files, 887 tests passed.
- E2E (`npm run test:e2e`): 159 passed, 1 skipped.
