# Plan 0057 - Host memory monitoring and low-memory warnings

Status: implemented, 2026-12-19. Design:
[`docs/design/0053-host-memory-warning.md`](../design/0053-host-memory-warning.md).
Owner decisions: [`docs/open-questions.md`](../open-questions.md), stage
`0053-host-memory-warning`. Plan review: passed (blockers folded where recorded in the design).

## Project profile binding

- Design reviewer: `oracle`; plan reviewer: `momus`; implementation: `developer` role; QA:
  `qa-engineer`; docs language: English.
- Design artifacts/index: `docs/design/` / `docs/design/README.md`.
- Plans/index: `docs/plans/` / `docs/plans/README.md`.
- Journal/index: `docs/journal/` / `docs/journal/README.md`.
- Open questions: `docs/open-questions.md` and this plan (none open).
- Verification: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:sensitive`, `npm run test:e2e` (overview rendered change).
- Commit policy: one coherent stage commit pre-authorized by the owner decision; no push.

## Goal and non-goals

Report host memory telemetry from the runner, monitor it in the coordinator with hysteresis,
write transition events and durable Telegram alerts, and show an overview warning banner. No
automatic stopping, no new settings UI, no history UI, no app memory-limit change.

## Phase A - Runner host memory stats + protocol/client

Files: `src/agent/protocol.ts`, `src/agent/client.ts`, `src/runner/validate.ts`,
`src/runner/server.ts`, `test/runner-host-stats.test.ts` (new),
`test/agent-protocol.test.ts`, `test/runtime-client.test.ts`, plus runner config tests.

- Protocol: `RuntimeHostStats { totalBytes; availableBytes; swapTotalBytes; swapFreeBytes }`.
- Client interface `AgentRuntimeClient.hostStats?(): Promise<RuntimeHostStats | undefined>`; HTTP
  client `GET /v1/host-stats`, treating 404 or transport failure as `undefined` like `appStats`.
- Config: optional absolute `hostMeminfoPath` from `HANSE_HOST_MEMINFO_PATH` (default
  `/proc/meminfo` in `loadRunnerConfig`; invalid relative path is `ConfigError`).
- Parser `parseHostMeminfo(text)` reads `MemTotal`, `MemAvailable` (fallback `MemFree + Buffers +
  Cached + SReclaimable - Shmem`), `SwapTotal`, `SwapFree` in KiB (x1024); `MemTotal` and either
  `MemAvailable` or all six fallback fields are required, swap fields default 0 only when both are
  absent (one missing is invalid). Reject negative/non-integer/malformed/duplicate/invalid values;
  clamp available/swapFree to total; missing/invalid required fields throw `RunnerError(503, "...",
  "host_stats_unavailable")` with no host path in message/logs.
- Runner route `GET /v1/host-stats` (runtime auth; other methods 405) calls the parser; errors map
  through the existing RunnerError handler with code `host_stats_unavailable`. API version stays 5
  (additive endpoint; older runner 404 -> coordinator unavailable).
- Acceptance: parser units/formula/failures; route auth/method/200/503; client 404/transport ->
  undefined; config validation. Verify targeted runner/agent tests.

## Phase B - Migration v32 and host_memory notification kind

Files: `src/store/migrations.ts`, `src/store/notifications.ts`,
`src/notifications/telegram/format.ts`, `test/migrations.test.ts`, `test/notifications*.test.ts`,
`test/telegram-format.test.ts` (existing matching names).

- Migration v32 `host-memory-notification-kind`, `backwardCompatible: true`,
  `requiresExclusive: true` (table rebuild, not online-applicable): create
  `notification_outbox_new` with the same DDL (columns, defaults, CHECKs, FKs) and `host_memory`
  added to the `kind` CHECK, copy all rows, drop old table, rename new, recreate the four indexes
  (`group_chunk` unique, `due`, `app`, `session`). Seed rows on the real pre-v32 migration chain,
  verify every column/index and `PRAGMA foreign_key_check`, and exercise cascade still works;
  future-schema fixtures move to 32. Update `docs/deployment.md` migration notes (backup rollback).
- Extend `NotificationKind` in `store/notifications.ts` and
  `notifications/telegram/format.ts` with `"host_memory"`; add `formatNotificationBody` case that
  returns sanitized `input.message ?? "Host memory alert"` (caller supplies the full markdown
  message; no project/app heading). Existing kinds unchanged.
- Add `test` for format `host_memory` (sanitization, no heading) and store insert/check for the new
  kind; existing outbox tests stay green.

## Phase C - HostMemoryMonitor and Telegram alert helper

Files: `src/coordinator/host-memory.ts` (new), `src/notifications/host-memory.ts` (new),
`src/settings/...` unchanged, `src/cli/commands.ts`, `test/host-memory.test.ts` (new),
`test/host-memory-notify.test.ts` (new).

- Config resolver `resolveHostMemoryConfig(env, warn)` with `warnMb` default 1536, `reclaimMb`
  768, `hysteresisMb` 256, `intervalMs` 30_000 (min 5_000); env names
  `HANSE_HOST_MEMORY_WARN_MB`, `_RECLAIM_MB`, `_HYSTERESIS_MB`, `_INTERVAL_MS`; invalid values
  warn once and fall back; `reclaimMb >= warnMb` warns and restores default pair.
- `HostMemoryMonitor` takes `{ db, runtime, settings, logger, config, now? }`:
  - `start()` runs one tick immediately and then interval (unref); `stop()` clears timer, sets a
    stopped latch, awaits the in-flight tick for at most 10 s, and guarantees no write after stop
    resolves (probe timeout bounded so shutdown grace is not exceeded); single-flight ticks.
  - `tick()` calls `runtime.hostStats?.()`; failures log once per streak and set unavailable; a
    success computes level from persisted `notification_meta` level with the exact design §3.2
    transition table (enter `<=`, clear `>`, `reclaim >= warn` resets defaults), freshness
    timestamp `Date.now()`, and returns view. `view()` returns `HostMemoryView | null` when no
    success or older than `max(3*intervalMs, 90_000)`; `thresholdBytes` is null for ok, reclaim
    for critical, warn for warning.
  - First sample with no meta uses `from: null`. On level change, one transaction writes one
    `events` row (scope `host`, type `host.memory_level_changed`, payload from design), persists
    meta key `host.memory.level`, and calls the alert helper only when global notifications allow
    (enabled and mode not `off`); if disabled, event/meta still persist and no catch-up alert is
    queued when enabled later. Same level never re-emits. Transaction failure rolls back and the
    next tick retries.
- `notifications/host-memory.ts`: `enqueueHostMemoryAlert({db, settings, transition, now})`:
  resolves global `settings.resolve({})`; if Telegram disabled or mode `off`, skip (no outbox row).
  Format message: warning/critical/recovered; values in MiB/GiB; threshold; sampled time; optional
  public-base link `{ text: "Open overview", url: <public_base_url> + "/" }` when configured. Use
  `formatTelegramMessage` with `kind: "host_memory"`, `message` only (no project/app heading);
  insert group scope `global`, dedupe `host-memory:<from>:<to>:<sampledAt>:<chunkIndex>`, no
  project/app/session ids, payload `{text, link?}`. Only one group per transition (inside the
  monitor transaction); sender handles retries/rate limits and re-checks settings.
- CLI: construct `HostMemoryMonitor` after settings/notifier pieces, start with background loops
  (before or with notifier), expose via `HttpDeps.hostMemory`, await `hostMemory.stop()` during
  shutdown before DB close. Shutdown errors must not block DB close.
- Acceptance: fake-clock tests for defaults/invalid env/reclaim>=warn; thresholds and hysteresis
  (ok->warning->critical->warning->ok, jumps, initial low); stale/unavailable/failure recovery;
  meta/event persistence; restart no-duplicate; disabled/off/configured Telegram gating; event and
  outbox row shapes/dedupe; sender integration drops when disabled.

## Phase D - Overview props/UI and deployment configuration

Files: `src/http/handler.ts` (HttpDeps), `src/http/props/overview.ts`, `src/http/spa.ts`,
`ui/pages/OverviewPage.vue`, `ui/app-types.ts`, `ui/pages/OverviewPage.test.ts`,
`test/overview-props.test.ts` or existing overview tests, `Dockerfile`, `compose.yaml`,
`.env.example`, `docs/current-state.md`, `docs/deployment.md`, `README.md`.

- `HttpDeps.hostMemory?: { view(): HostMemoryView | null }`; `OverviewProps.hostMemory:
  HostMemoryView | null` in both `src/http/props/overview.ts` and `ui/app-types.ts`;
  `buildOverviewProps` accepts `hostMemory` option (default `null`) and `EMPTY` in
  `OverviewPage.vue` carries `hostMemory: null`. `spa.ts` passes `deps.hostMemory?.view() ?? null`
  for boot (`pagePropsFor`) and `/api/ui/overview`; existing tests update fixtures as needed.
- Overview page renders `#host-memory-warning` banner (`role="alert"`) when level `warning` or
  `critical`: title "Host memory low"/"Host memory critical", text with available/total bytes,
  active threshold, sampled time; no banner for `ok`/`null`. No new controls/history.
- Runner image creates `/host/proc` (Dockerfile) for the read-only rootfs; Compose runner env
  `HANSE_HOST_MEMINFO_PATH: /host/proc/meminfo`, read-only file bind
  `/proc/meminfo:/host/proc/meminfo:ro`; coordinator env passes all four `HANSE_HOST_MEMORY_*`
  defaults from `.env`. Update `.env.example` and deployment env table with defaults
  1536/768/256/30000 and host meminfo mount note.
- Acceptance: overview prop null/ok/warning/critical tests; UI banner rendering/no-banner tests;
  compose/docs strings checked. Verify targeted UI/props tests and `npm run check:sensitive`.

## Phase E - Documentation, record, gates

Files: design/plan status lines, `docs/design/README.md`, `docs/plans/README.md`,
`docs/journal/README.md`, `docs/journal/0070-host-memory-warning.md`, `docs/current-state.md`.

- Update indexes and current-state with telemetry endpoint, env thresholds, event/notification
  behavior, overview banner, migration v32.
- Write journal 0070 with phase evidence/verification and any deviations.
- Run all profile verification commands; record evidence; one coherent stage commit (pre-authorized,
  no push).

## Invariants and risks

- Host stats failure never fabricates "ok" or a view; warning banner clears when stale/unavailable.
- No automatic child stop is triggered by this monitor in this stage.
- Existing notification kinds/outbox rows survive migration v32; no secrets in events/notifications.
- Older runner compatibility degrades cleanly (404 -> unavailable).
