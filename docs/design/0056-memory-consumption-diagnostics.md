# Memory consumption diagnostics

Status: owner-directed implementation, 2026-12-20. Design review was not run separately; the
scope was fixed directly by the owner request to add enough logging and metrics to collect data on
the deployment host for a later per-application memory-consumption analysis. Plan:
[`docs/plans/0060-memory-consumption-diagnostics.md`](../plans/0060-memory-consumption-diagnostics.md).
There are no open owner questions.

## 1. Goal

The existing `app_memory_samples` series answers only "what is the container working set over the
last 72 hours". That is insufficient to decide whether memory is spent by `opencode`, a child
language server, page cache, a helper MCP process, the shared IDE, or the coordinator/runner, and
72 hours is too short to collect a useful baseline. This stage adds low-cost, bounded, local
telemetry and one export path so an operator can collect a multi-day snapshot from the running
deployment and analyze it offline.

Out of scope: automatic remediation changes, tone/alert policy changes, UI chart redesign,
long-term remote metrics storage, per-process PSS/RSS inside arbitrary custom images without
`ps`, and any reduction of runtime memory use.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | Every 30-second app sample also records CPU time (cumulative microseconds), PID count, and the useful cgroup memory breakdown: active/inactive file, shmem, kernel stack, slab, socket, pgfault, pgmajfault. Missing fields from an older runner are stored as `NULL`, never invented. |
| R2 | Every five minutes, per running app, record a bounded process-group snapshot: sum of RSS and process count grouped by executable comm name, top 12 groups by RSS plus one `(other)` aggregate when more groups exist. Never store argv, environment, user, or raw command lines. |
| R3 | Persist the host memory snapshot already read by `HostMemoryMonitor` every 30 seconds, including optional MemFree/Buffers/Cached/SReclaimable/Shmem breakdown when the runner supplies it. |
| R4 | Every 30 seconds, persist container stats for the coordinator, runner, and shared IDE (`hanse.ide=true`) under stable service keys (`coordinator`, `runner`, `ide`) with the same metric fields as app samples, so host use can be decomposed. |
| R5 | Raw observation retention defaults to 7 days (168 hours), configurable by `HANSE_METRICS_RETENTION_HOURS` in `1..720`; pruning is bounded per table in batches of 500, once per hour. Existing 6/24/72-hour memory HTTP windows and UI remain unchanged. |
| R6 | `hanse metrics export --window <Nh|Nd> [--state-home <p>] [--db <p>]` streams bounded NDJSON (`meta`, `app`, `app_sample`, `app_process_sample`, `host_sample`, `service_sample`, `oom_event`) from a read-only database connection. Default window is 7 days. No secrets, argv, or credentials are exported. |
| R7 | Additive migration v33 extends `app_memory_samples` with nullable diagnostic columns and adds `app_process_samples`, `host_memory_samples`, and `service_memory_samples`. Fresh and existing databases migrate online; older binaries refuse a newer schema as today. |
| R8 | Runner endpoints `GET /v1/app-processes` and `GET /v1/service-stats` and additive fields on `GET /v1/app-stats` and `GET /v1/host-stats` do not bump the runner API version. Unsupported endpoints or per-container failures are omitted and logged once per transition/count, not fatal. |
| R9 | Process snapshots require `procps` in app images. Add it to the shared agent base so default and future custom images expose `ps`; existing custom images without `ps` simply omit process snapshots until rebuilt. |
| R10 | No new npm dependency, no change to process history, SSE, stop/reaper policy, settings schema, or rendered pages. |

## 3. Decisions

### 3.1 Store and migration

`app_memory_samples` gains nullable integer columns: `active_file_bytes`, `inactive_file_bytes`,
`shmem_bytes`, `kernel_stack_bytes`, `slab_bytes`, `sock_bytes`, `pgfault`, `pgmajfault`,
`cpu_usage_usec`, and `pids`. Existing rows keep `NULL`; the UI reads only existing columns.

New tables:

- `app_process_samples(app_id, sampled_at, name, process_count, rss_bytes)` with primary key
  `(app_id, sampled_at, name)`, `ON DELETE CASCADE`, timestamp/value CHECKs, and a `sampled_at`
  index for pruning.
- `host_memory_samples(sampled_at, total_bytes, available_bytes, swap_total_bytes,
  swap_free_bytes, free_bytes, buffers_bytes, cached_bytes, reclaimable_bytes, shmem_bytes)`.
- `service_memory_samples(service, sampled_at, usage_bytes, working_set_bytes, limit_bytes,
  anon_bytes, file_bytes, and the diagnostic columns)` with `service IN
  ('coordinator','runner','ide')`.

Inserts reuse one coordinator timestamp per batch and `ON CONFLICT DO NOTHING` for idempotency.
App/process inserts use `WHERE EXISTS (SELECT 1 FROM apps WHERE id=?)` and skip a deleted app
without aborting the batch. Host samples are one row per timestamp, service samples are one row per
`(service, sampled_at)`. Pruning uses `DELETE ... WHERE rowid IN (SELECT rowid ... WHERE sampled_at
< cutoff ORDER BY sampled_at LIMIT 500)` per table.

### 3.2 Runner collection

`DockerClient.containerStats` parses the extra memory/cpu/pids fields when present and keeps
existing required fields strict. `DockerClient.containerTop` calls
`GET /containers/<id>/top?ps_args=<encoded " -eo rss,comm">` with a 5-second timeout, uses the
returned `Titles` to locate RSS and command columns, sums RSS in bytes per executable name, and
rejects malformed payloads. The runner maps RSS KiB to bytes, sanitizes names to printable single
line text (max 64 chars), groups by name, sorts by RSS then count then name, and returns at most
12 groups plus `(other)` when more exist. `RunnerService.appProcesses()` uses the same running
managed-container dedupe/concurrency/deadline policy as `appStats()`; failed containers are omitted
and one count is logged.

`RunnerService.serviceStats()` lists all containers once, picks running containers by configured
name (`HANSE_COORDINATOR_CONTAINER` default `hanse`, new optional `HANSE_RUNNER_CONTAINER` default
`hanse-runner`) and the `hanse.ide=true` label, and samples them through `containerStats` with the
same timeout/deadline policy. Missing services are omitted; a missing IDE is normal.

`GET /v1/host-stats` keeps required totals and adds optional byte fields when `/proc/meminfo`
contains MemFree/Buffers/Cached/SReclaimable/Shmem. `GET /v1/app-processes` and
`GET /v1/service-stats` are runtime-auth GET endpoints with 405 on other methods; older
coordinators never call them.

### 3.3 Coordinator sampling

- `AppMemorySampler` stores the extended fields and uses `HANSE_METRICS_RETENTION_HOURS` for its
  hourly app-table prune.
- New `AppProcessSampler` runs immediately then every `HANSE_APP_PROCESS_INTERVAL_MS` (default
  300000 ms, minimum 60000), is single-flight, backs off from 30 s to 5 min on unavailable
  runner/transport, logs on failure transition and recovery, and prunes its table hourly.
- New `ServiceMemorySampler` uses the app sampler's 30-second cadence with independent failure
  backoff, writes only the services returned by the runner, and prunes its table hourly.
- `HostMemoryMonitor` writes one host sample per successful poll inside the same transaction as
  the level transition/alert state, stores optional breakdown fields, and prunes the host table
  hourly. A failed poll writes nothing and cannot erase prior samples.
- `resolveMetricsConfig` validates `HANSE_METRICS_RETENTION_HOURS` (`1..720`, invalid warns and
  falls back to 168) and `HANSE_APP_PROCESS_INTERVAL_MS` (`>=60000`, fallback 300000).

All samplers stop before the database closes; `stop()` awaits an in-flight tick and drops a late
response.

### 3.4 Export command

`hanse metrics export` opens the coordinator DB with `openDatabaseReadOnly` and streams one JSON
object per line through the CLI IO sink, so output can be redirected and gzip-compressed without
buffering the whole range. Records include app metadata (`id`, `projectId`, `projectName`,
`appKey`, `path`), every observation inside `[from,to)`, and OOM rows from `agent_run_events`
(`reason` or `error_code` `oom_killed`) with a short message. `--window` accepts `<positive
integer>h|d` up to 30 days, default `7d`. Output never includes environment variables, command
arguments, credentials, tokens, or host paths.

### 3.5 Deployment and rollback

Migration v33 is additive and online-safe; the coordinator image schema max moves to 33. Dockerfile
adds `procps` to `agent-base` only (the IDE and runner do not collect process snapshots). Compose
passes `HANSE_METRICS_RETENTION_HOURS`, `HANSE_APP_PROCESS_INTERVAL_MS`, and
`HANSE_RUNNER_CONTAINER`. The new runner endpoints and stat fields are additive, so coordinator
and runner can be rolled back independently while old rows stay readable.

## 4. Verification

- Migration/store tests: fresh v33, v32->v33 preservation of existing samples, nullable columns,
  new table CHECKs/PKs/cascades, idempotent inserts, unknown-app skip, selective pruning.
- Runner tests: richer stats parsing, top parsing/aggregation, app-process dedupe/omission,
  service-stats selection by name/label, auth/method and additive host fields.
- Coordinator tests: config validation, extended sampler mapping, process/service samplers
  backoff/recovery/stop, host persistence, read-only end-to-end export output and window validation.
- Full gates: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:sensitive`, `npm run check:ui`, and `npm run test:e2e` (no
  rendered route changes, but run for release confidence).
