# Plan 0060 - Memory consumption diagnostics

Status: owner-directed implementation, 2026-12-20. Design:
[`docs/design/0056-memory-consumption-diagnostics.md`](../design/0056-memory-consumption-diagnostics.md).
Owner request: add the metrics and logging needed to collect memory-consumption data on the
deployment host, then commit, push, and hand off deployment. No open questions.

## Phases

### A - Schema v33 and observation stores

Files: `src/store/migrations.ts`, `src/store/memory-samples.ts`,
`src/store/memory-diagnostics.ts`, `src/store/index.ts`, migration/store fixtures.

- Migration v33 `memory-consumption-diagnostics`: nullable diagnostic columns on
  `app_memory_samples`; `app_process_samples`, `host_memory_samples`, `service_memory_samples`
  tables and prune indexes; additive/online-safe.
- Extend `insertMemorySamples`/select columns for the new fields. Add process/host/service insert
  and prune helpers with timestamp/idempotency/cascade guards and batched pruning.
- Update schema max to 33 in Dockerfile, migration fixtures, readiness fixtures, and docs.

### B - Runner collection and protocol

Files: `src/runner/docker.ts`, `src/runner/host-memory.ts`, `src/runner/validate.ts`,
`src/runner/server.ts`, `src/agent/protocol.ts`, `src/agent/client.ts`, `Dockerfile`.

- Extend `DockerContainerStats` parsing with optional CPU/PID/memory breakdown fields.
- Add `DockerClient.containerTop`, optional `DockerRuntime.containerTop`, and bounded
  `appProcesses()` aggregation (top 12 groups + `(other)`).
- Add optional `serviceStats()` for coordinator/runner/IDE containers.
- Add runtime-auth `GET /v1/app-processes` and `GET /v1/service-stats`; add optional host breakdown
  fields; add optional client methods (`404`/transport -> unsupported/undefined).
- Add `procps` to `agent-base`; document custom-image rebuild requirement.

### C - Coordinator samplers and export CLI

Files: new `src/coordinator/metrics-config.ts`, new `src/opencode/process-sampler.ts`, new
`src/opencode/service-sampler.ts`, `src/opencode/memory-sampler.ts`,
`src/coordinator/host-memory.ts`, `src/cli/commands.ts`, new `src/cli/metrics-export.ts`,
`src/cli/cli.ts`, `compose.yaml`, `.env.example`.

- Validate retention/process interval config; wire retention into all samplers.
- Extend the app memory sampler's inserts; add process and service samplers with single-flight,
  backoff, hourly bounded prune, and stop-before-close semantics; persist host samples.
- Add `metrics export` CLI streaming NDJSON from a read-only DB connection; update compose/env.

### D - Tests and verification

- Extend `test/runner-memory-stats.test.ts` and `test/runner-host-stats.test.ts`; add process and
  service runner tests; extend `test/runtime-client.test.ts`/`test/agent-protocol.test.ts`.
- Add store/migration tests in `test/memory-store.test.ts` or `test/memory-diagnostics.test.ts`;
  sampler tests; host monitor persistence; CLI export tests.
- Run targeted suites, then all repository gates and full server/UI/E2E suites.

### E - Records, commit, push, deploy handoff

- Update `docs/current-state.md`, `docs/deployment.md`, `README.md`, `.env.example`, indexes and
  journal `0073-memory-consumption-diagnostics.md`.
- Commit code/docs, push to `origin/main`, wait for the `Publish container` workflow, generate the
  deploy request with `npm run deploy:request`, and hand off to the deployment agent.
