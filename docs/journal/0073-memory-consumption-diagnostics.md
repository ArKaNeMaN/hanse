# Journal 0073 - Memory consumption diagnostics

Status: implemented and verified, 2026-12-20. Design:
[`docs/design/0056-memory-consumption-diagnostics.md`](../design/0056-memory-consumption-diagnostics.md);
plan: [`docs/plans/0060-memory-consumption-diagnostics.md`](../plans/0060-memory-consumption-diagnostics.md).
Owner request: add the logging/metrics needed to collect memory-consumption data on the deployment
host, then commit, push, and hand off deployment. No open questions.

## What shipped

- **Migration v33 (`memory-consumption-diagnostics`, additive/online):** nullable diagnostic columns
  on `app_memory_samples` (active/inactive file, shmem, kernel stack, slab, socket, pgfault,
  pgmajfault, cumulative CPU microseconds, PIDs); new `app_process_samples` (app/timestamp/name
  primary key, process count, summed RSS), `host_memory_samples` (host totals/available/swap plus
  optional MemFree/Buffers/Cached/SReclaimable/Shmem breakdown), and `service_memory_samples`
  (`coordinator`/`runner`/`ide` with the same metric shape). Coordinator image schema maximum is 33.
- **Runner collection:** `DockerClient.containerStats` parses the additional cgroup/CPU/PID fields
  when present; `DockerClient.containerTop` parses `ps -eo rss,comm`. `RunnerService` adds
  `GET /v1/app-processes` (top 12 executable groups by summed RSS plus `(other)`, names sanitized,
  no args/env), `GET /v1/service-stats` (coordinator/runner by container name, IDE by
  `hanse.ide=true`), and optional host breakdown fields. All endpoints are runtime-auth additive
  (`404` on older runners means unavailable). `agent-base` installs `procps`; old custom images
  without `ps` simply omit process snapshots until rebuilt.
- **Coordinator sampling:** `resolveMetricsConfig` (`HANSE_METRICS_RETENTION_HOURS` default 168,
  `1..720`; `HANSE_APP_PROCESS_INTERVAL_MS` default 300000, min 60000); extended `AppMemorySampler`;
  new `AppProcessSampler` (5-minute cadence, independent backoff) and `ServiceMemorySampler`
  (30-second cadence); `HostMemoryMonitor` persists one host sample per successful poll. Each
  observation table prunes hourly in bounded 500-row batches with the shared retention.
- **Export:** `hanse metrics export --window <Nh|Nd> [--state-home <p>] [--db <p>]` streams NDJSON
  (`meta`, `app`, `app_sample`, `app_process_sample`, `host_sample`, `service_sample`, `oom_event`)
  from `openDatabaseReadOnly`. Defaults to 7 days, caps at 30 days; no credentials, environment,
  argv, or host paths are included. Existing 6/24/72-hour Memory chart API/UI are unchanged.
- **Compose/env/docs:** Compose passes retention/process-interval and `HANSE_RUNNER_CONTAINER`;
  `.env.example`, `README.md`, `docs/current-state.md`, and `docs/deployment.md` document fields,
  schema 33, migration v33, and the capture command. `docs/open-questions.md` and design/plan/journal
  indexes record the stage.

## Verification evidence

- Targeted tests: `test/memory-diagnostics.test.ts`, `test/memory-diagnostics-samplers.test.ts`,
  `test/metrics-export.test.ts`, `test/runner-memory-stats.test.ts`,
  `test/runner-host-stats.test.ts`, `test/runtime-client.test.ts`, `test/host-memory.test.ts`,
  `test/memory-sampler.test.ts`, `test/memory-store.test.ts`, `test/migrate-cli.test.ts`,
  `test/migrations.test.ts`, and related command/HTTP/config suites pass.
- Final gates: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`,
  `npm run check:ui`, and `npm run check:sensitive` pass. UI Vitest: 101 files / 887 tests passed.
  E2E: 159 passed, 1 skipped. Server Vitest full run (`--maxWorkers=2`): 221 files passed, 1 failed
  only on the stale `skills-store` migration-count expectation (21 -> 22 for v33), 4 skipped; the
  failed file was then rerun and passed 39/39. The run also recorded the known non-fatal
  `[vitest-worker] Timeout calling "onTaskUpdate"` diagnostic under load (journal 0068 note).
## Deployment record (journals 0069-0073)

- Published images at `sha-4a993abd369c396ac30f51865196b1d53d870001`; `Publish container` run
  `50620676754` completed successfully (all five image jobs and `verify-images`).
- Deployment agent completed the cumulative deploy from
  `d79478f5eca08bb7e5be64d6d5478f07be867d9f` to
  `4a993abd369c396ac30f51865196b1d53d870001`. Normal startup migration applied 31 -> 33
  (exclusive v32 `host-memory-notification-kind` and additive v33 diagnostics); live `/readyz`
  reported target revision, `schemaVersion: 33`, `dbReady: true`, `migrationPending: false`, and
  no deploy lock.
- Deployment verification contract passed; runner `/v1/app-processes`, `/v1/service-stats`,
  `/v1/host-stats`, and `/v1/app-stats` returned `200`; `hanse metrics export --window 1h` emitted
  `meta` plus app/sample/host/service records; IDE was recreated with the `ide` profile and
  `hanse.ide=true` and verified on demand; existing managed apps stayed running with sessions
  `200`. Existing custom app images must be rebuilt on the new base image to expose `procps`
  process snapshots; the default agent/base images at the new tag include it.
