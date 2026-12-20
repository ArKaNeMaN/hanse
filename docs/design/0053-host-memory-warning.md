# Host memory monitoring and low-memory warnings

Status: implemented and verified (journal 0070), 2026-12-19. Plan:
[`docs/plans/0057-host-memory-warning.md`](../plans/0057-host-memory-warning.md). Design review
`oracle` PASS WITH FIXES (folded); plan review `momus` PASS.
Owner decisions: `docs/open-questions.md`, stage `0053-host-memory-warning`.

## 1. Context

The coordinator samples per-application container memory (30 s, 72 h) and shows warnings for host
disk usage, but there is no host RAM telemetry or warning. The owner wants a visible warning when
free host memory is low (roughly 1-2 GiB remaining is considered low) and Telegram delivery through
the existing notification infrastructure. This stage only observes and warns; automatic stopping
is a separate memory-pressure reaper stage.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | The runner exposes host memory via `GET /v1/host-stats`, reading `MemTotal`, `MemAvailable`, `SwapTotal`, and `SwapFree` from an explicit host meminfo path; missing/unreadable/invalid data is a typed unavailable error, never a fabricated value. |
| R2 | The coordinator polls host stats on an interval (default 30 s), tracks level `ok | warning | critical` with hysteresis, and exposes the latest fresh snapshot to the overview. |
| R3 | Defaults: warn at `MemAvailable <= 1536 MiB`, critical/reclaim at `<= 768 MiB`, clear hysteresis `256 MiB`, all overridable by env (`HANSE_HOST_MEMORY_*`). Warning and critical thresholds must be validated; reclaim must stay below warning. |
| R4 | Level transitions write a bounded `events` audit row (`host.memory_level_changed`) and enqueue one durable Telegram notification through the notification outbox, respecting existing Telegram/notification-mode settings. Repeated samples at the same level or coordinator restarts must not re-send the same alert. |
| R5 | The overview page shows a visible host-memory warning banner while the latest snapshot is fresh at `warning` or `critical`; stale/unavailable telemetry hides the banner rather than showing a stale warning. |
| R6 | Older runners without `/v1/host-stats` (404) or transport failures degrade to "unavailable" without crashing or disabling other background work; no automatic app/IDE stop, no new settings UI. |
| R7 | Notification outbox gains the `host_memory` kind via one forward-only exclusive migration (v32, backup-rollback); no existing notification rows, settings, or secrets change. |

## 3. Decision

### 3.1 Runner telemetry

- Extend `RunnerEnvironmentConfig`/`loadRunnerConfig` with optional `hostMeminfoPath`
  (`HANSE_HOST_MEMINFO_PATH`, absolute, default `/proc/meminfo`). Compose mounts host
  `/proc/meminfo` read-only at `/host/proc/meminfo` and sets the env to that path; the default keeps
  tests/non-Compose runs working.
- Add protocol `RuntimeHostStats { totalBytes, availableBytes, swapTotalBytes, swapFreeBytes }`.
  Parse `MemTotal`/`MemAvailable`/`SwapTotal`/`SwapFree` lines (`NNN kB` -> bytes). If
  `MemAvailable` is absent, derive it from `MemFree + Buffers + Cached + SReclaimable - Shmem`
  using the same fields; missing `MemTotal` or non-positive total fails. Cap/clamp only for
  nonsense (`available <= total`); do not invent values.
- Runner `GET /v1/host-stats` (runtime-token auth, GET only) returns the struct or
  `503 {error, code: "host_stats_unavailable"}`. `kB` values are KiB (x1024); required fields are
  `MemTotal` and either `MemAvailable` or all of `MemFree`, `Buffers`, `Cached`, `SReclaimable`,
  `Shmem`; swap fields default to 0 only when both `SwapTotal`/`SwapFree` are absent, otherwise
  both must be valid; negative/non-integer/malformed values fail. `availableBytes` and
  `swapFreeBytes` are clamped to their respective totals; errors/logs expose only
  `host_stats_unavailable`, never the host path. No runner API version bump: additive endpoint
  inside API 5; older runners return 404 and the coordinator treats it as unavailable.

### 3.2 Coordinator monitor and thresholds

- New `src/coordinator/host-memory.ts` owns `HostMemoryMonitor`: immediate tick + interval
  (default 30 s, minimum 5 s), single-flight, unref'ed timer, awaited `stop()`. Failures log once
  per streak, mark the snapshot unavailable, and retry at the interval; a later success recovers.
- Freshness: a view is returned only while `now - lastSuccess <= max(3 * intervalMs, 90_000)`.
  Stale or never-sampled telemetry yields `view() === null`; `level` never claims ok on failure.
- Config defaults: warn `1536 MiB`, reclaim/critical `768 MiB`, hysteresis `256 MiB`; env
  `HANSE_HOST_MEMORY_WARN_MB`, `HANSE_HOST_MEMORY_RECLAIM_MB`,
  `HANSE_HOST_MEMORY_HYSTERESIS_MB`, `HANSE_HOST_MEMORY_INTERVAL_MS`. Invalid values fall back
  with one warning per variable; if `reclaim >= warn`, keep the defaults (with a warning).
- Level state machine (thresholds in MiB, converted to bytes; `<=` for entering a low level):
  - `criticalEnter = reclaim`, `criticalClear = reclaim + hysteresis`;
    `warnEnter = warn`, `warnClear = warn + hysteresis`.
  - from `ok`/unknown: `critical` if `available <= criticalEnter`; else `warning` if
    `available <= warnEnter`; else `ok`.
  - from `warning`: `critical` if `available <= criticalEnter`; else `ok` if
    `available > warnClear`; else `warning`.
  - from `critical`: `critical` if `available <= criticalClear`; else `ok` if `available >
    warnClear`; else `warning`.
  - Validation: positive integer MiB values (`warn >= 1`, `reclaim >= 1`, `hysteresis >= 0`),
    interval integer ms >= 5000; invalid values fall back individually with one warning; if
    `reclaim >= warn`, warn and restore both default thresholds (1536/768) with default hysteresis
    256.
- Persist the last observed level in `notification_meta` key `host.memory.level` (not only the last
  emitted one). On a level change, in one SQLite transaction: insert the `events` row, upsert the
  meta level, and enqueue the Telegram group when alerts are enabled. If the transaction fails,
  nothing is written and the next tick retries the transition. Alerts are edge-triggered: a
  transition is alerted only if Telegram is enabled and mode is not `off` at transition time;
  enabling Telegram while already low does not retroactively enqueue an alert (the next level
  change alerts). On first sample with no meta/event, `from` is `null`; an initial non-`ok` level
  writes one event and alert. A coordinator restart reads the persisted level and does not repeat
  an unchanged level.
- Global `settings.resolve({})` supplies the notification gate for enqueueing; the sender still
  re-checks settings before delivery.
- Bounded polling/shutdown: the monitor owns its in-flight tick promise, sets a stopped latch so a
  late tick never writes after `stop()`, and `stop()` awaits the in-flight tick for at most a
  bounded grace (10 s) after clearing the timer; the host-stats client call is also bounded so a
  hung runner cannot block shutdown past the coordinator grace. Failure logs once per streak and
  marks the snapshot unavailable immediately; a later success recovers.

### 3.3 Telegram notification

- Add `host_memory` to `NotificationKind` (both `store/notifications.ts` and
  `notifications/telegram/format.ts`) and migration v32 rebuilds `notification_outbox` with the
  extended CHECK while copying all existing rows and recreating indexes. The migration is
  `requiresExclusive: true` (table rebuild; not online-applicable) and forward-only for rollback
  (restore pre-upgrade backup), with the exact schema/FKs/defaults/constraints preserved.
  `formatNotificationBody` for `host_memory` ignores project/app headings and returns the
  sanitized explicit `message` field only (the enqueue helper supplies the full markdown body).
- New helper enqueues at most one group per transition with dedupe key
  `host-memory:<from>:<to>:<sampledAt>:<index>` (coordinator tick timestamps are ISO ms; the
  transaction prevents duplicate transitions), scope `global`, no project/app/session ids, and an
  optional last-chunk "Open overview" link `{ text: "Open overview", url: <public_base_url> + "/" }`
  when `notifications.public_base_url` is configured. Payload is `{ text, link? }`; enqueue only
  when global `settings.resolve({}).effective.notifications` has Telegram enabled and mode not
  `off`; the sender still re-checks configuration before delivery.
- Recovery to `ok` sends one "Host memory recovered" message; warning/critical transitions send
  the low-memory message. No repeated messages while the level is unchanged.
- The `events` write is one row per transition (not capped by a new retention table); it is not
  described as bounded storage.

### 3.4 UI and wiring

- `HttpDeps` gains `hostMemory?: { view(): HostMemoryView | null }`. `OverviewProps` gains
  `hostMemory: HostMemoryView | null` in both `src/http/props/overview.ts` and `ui/app-types.ts`;
  both boot props (`pagePropsFor`) and `GET /api/ui/overview` inject `deps.hostMemory?.view() ??
  null`; `buildOverviewProps` defaults it to `null` for existing callers/tests, and
  `OverviewPage.vue` `EMPTY` includes `hostMemory: null`. `HostMemoryView` is `{ level,
  availableBytes, totalBytes, swapTotalBytes, swapFreeBytes, thresholdBytes: number | null,
  sampledAt }`; `thresholdBytes` is `null` for `ok`, reclaim for `critical`, warn for `warning`.
- Overview page renders a visible alert banner (`#host-memory-warning`, `role="alert"`) above the
  layout when `hostMemory.level` is `warning` or `critical`, showing available/total memory,
  switch text ("Low"/"Critical"), active threshold, and sampled time. No banner for `ok`/null;
  no new controls.
- CLI wires `HostMemoryMonitor` with the runtime client, DB, settings, logger, and env config;
  starts it with the other background loops and awaits `stop()` during shutdown before DB close.
  `AgentRuntimeClient.hostStats?()` is optional; a missing method, 404, or transport failure is
  treated as unavailable without crashing.
- Compose: runner image creates `/host/proc`; runner mounts host `/proc/meminfo` read-only at
  `/host/proc/meminfo` and sets `HANSE_HOST_MEMINFO_PATH=/host/proc/meminfo`; coordinator receives
  all four `HANSE_HOST_MEMORY_*` env defaults. Add a compose/docs verification and update
  `.env.example`, `docs/current-state.md`, `docs/deployment.md`, and README/deployment tables.

## 4. Alternatives considered

- Reading `/proc/meminfo` directly in the coordinator: simpler, but couples host telemetry to the
  coordinator container's proc/lxcfs view; runner is the host-facing component.
- Browser-only toast: not durable and misses the operator when away; Telegram through the existing
  outbox is durable and already configured.
- New settings scope/UI for thresholds: unnecessary; env defaults with explicit validation cover
  the deployment, while Telegram settings already exist.
- Reusing an existing notification kind: avoids a migration but mislabels outbox rows and format
  semantics; the rebuild migration is contained and forward-compatible.

## 5. Non-goals

- Automatic stopping/reaping on memory pressure (next stage).
- Long-term host-memory history charts or per-process host breakdown.
- New notification channels beyond the existing Telegram outbox.
- Changing app memory limits (separate consumption-reduction follow-up).

## 6. Risks

- Bind-mounting `/proc/meminfo` on unusual hosts could fail Compose; the runner fails closed with
  `host_stats_unavailable` and the UI stays quiet rather than warning on a container view. The
  `/host/proc` mount target is created in the runner image and verified in Compose.
- A v32 schema bump forces the normal startup migration and backup rollback; the table rebuild is
  exclusive, preserves all outbox rows/columns/FKs/defaults/indexes, and is covered by a seeded
  migration test and `PRAGMA foreign_key_check`.
- Telegram delivery still depends on existing sender retry/dead-letter behavior; alerts are
  best-effort after enqueue, and repeated/old alerts are not replayed after delivery. Enabling
  Telegram while already low alerts only on the next transition.
- A hung runner probe cannot block shutdown: monitor stop is bounded and late ticks never write.

## 7. Verification

- Runner parser tests (normal, fallback MemAvailable formula, missing/invalid fields, unit
  conversion), HTTP route auth/method/error tests, config validation tests.
- Monitor tests with fake clock: thresholds, hysteresis both directions, first-sample already low,
  restart no-duplicate state, stale/unavailable view, failure/recovery, event rows and notification
  enqueue gating.
- Notification format/sender/store/migration tests: v32 preserves existing outbox rows and allows
  `host_memory`; sender respects disabled/mode/unconfigured; chunk/retry behavior unchanged.
- Overview props/UI tests for warning/critical/ok/null banner content; Compose/env docs and
  `npm run check:sensitive`; all repository gates from `docs/process.md` including E2E for the
  rendered overview change.

## 8. Design review

Independent design review (`oracle`, 2026-12-19): PASS WITH FIXES. All findings were folded into
sections 3 and 6: migration v32 is forward-only/`requiresExclusive` with exact rebuild and seeded
preservation tests; monitor level/event/notification writes are one transaction with persistent
`notification_meta` state and explicit disabled-at-transition behavior; polling/stop are bounded;
the hysteresis table and env validation are exact; the runner parser field/unit/fallback rules are
explicit; `host_memory` formatting/payload/link/gating contracts are pinned; both `OverviewProps`
declarations and `thresholdBytes` nullability are specified with optional client fallback; the
Compose `/host/proc` target creation and env wiring are required. Design cleared for planning.
