# Hanse - Current State (read this first)

> Last updated: 2026-12-27. This is the canonical description of what is **implemented right now**.
> If this document and the code disagree, the code wins - update this document.
> History and rationale: `docs/design/overview.md`, `docs/plans/0001-core.md`,
> `docs/journal/0001-core.md`. Deployment: `docs/deployment.md`.

## What it is

A self-hosted coordinator/workbench. A **project** contains **applications**; each application runs an
isolated `opencode` agent; applications can hand structured requests (specs) to siblings through the
coordinator. The product surface is one web UI (dashboard + chat + handoffs) plus an embedded web IDE.

## Stack and repository

- Repository: `github.com/ArKaNeMaN/hanse` (branch `main`). Local checkout: `dev/hanse`.
- TypeScript, ESM, Node >= 22.12.0, npm.
- Build: `tsc`, Tailwind CSS (`npm run build:css` -> `assets/app.css`), and Vite
  (`npm run build:ui` -> `assets/ui/`). Tests: vitest (server + jsdom UI projects). Lint/format:
  Biome. Schemas: zod. YAML: `yaml`. Database: `better-sqlite3`.
- Public OSS; license not chosen yet.

## Runtime topology (B2: runner + per-app images)

Five images are built from `Dockerfile`: `ghcr.io/arkaneman/hanse` (coordinator),
`ghcr.io/arkaneman/hanse-agent-base` (shared agent base), `ghcr.io/arkaneman/hanse-agent-default`
(per-app agent), `ghcr.io/arkaneman/hanse-agent-ide` (IDE), and `ghcr.io/arkaneman/hanse-runner`
(runner). Publish currently targets `linux/amd64`; arm64 is on-demand/backlog. Compose definitions
live in `compose.yaml`; `compose.build.yaml` adds a source build, and `compose.host-auth.yaml` mounts
a host `opencode` auth file.

- **`hanse`** (coordinator): runs `node dist/index.js serve --workspace /data/workspace`. Mounts
  `./workspace:/data/workspace`, `./state:/data/state`, and `./agents:/data/agents`; the host opencode
  auth file is optional. Talks to the runner at `http://runner:8790` with `HANSE_RUNTIME_TOKEN`.
  `HANSE_IDE=0` means it does **not** spawn code-server itself.
- **`hanse-ide`** (VS Code): runs `agent-ide` with code-server and the default toolchains. Mounts
  **only** `./workspace:/data/workspace` (no `state` or `agents`). Serves on `8080`, reachable only on
  the `front` network. It is in the `ide` Compose profile (`docker compose --profile ide create ide`
  creates it stopped) and labelled `hanse.ide=true`; the runner starts/stops it on demand and the
  coordinator shows a startup status page at `/ide` until it is ready, stopping it after one hour
  without HTTP/WebSocket activity (`HANSE_IDE_IDLE_STOP_MS`, default `3600000`; `0` disables).
- **`hanse-runner`**: the only Docker socket holder. It runs on the internal `control` network, has
  no `/data/state`, and mounts the host workspace, agents, and mounts roots read-only (workspace for
  build-context tar/validation, agents for per-app passwords, mounts for attachment and git bind
  sources). It validates runtime specs, builds app images, and creates one app container per
  application.
- **`hanse-app-<project>-<app>`** (dynamic): one `agent-default` container per app, on its own
  `hanse-app-*` bridge network. It mounts the app directory and `/data/agents/<project>/<app>`,
  plus read-only leaves from `HANSE_HOST_MOUNTS` at `/run/hanse/attachments` and
  `/run/hanse/git/app`; uid 1000, read-only root, `cap_drop: ALL`,
  no state, no Docker socket, no operator/runtime token.
  The runner sets Docker `HostConfig.Init`, so a small init process is PID 1 and `opencode serve` is
  its child; orphaned shell/tool/MCP/terminal children are reaped instead of accumulating as zombies.
  Memory, CPU, and PID limits are enforced. The memory cap comes from the hierarchical
  `runtime.memory_mb` setting (global, project, or application scope, resolved at launch) and
  defaults to `HANSE_APP_MEMORY_MB` (2048 MB). CPU and PID limits remain environment-only
  (`HANSE_APP_CPUS`, `HANSE_APP_PIDS`). `opencode serve` listens on `0.0.0.0:4100` inside the app
  network.
- **Networks:** `front` contains the coordinator and IDE; `control` contains the coordinator and
  runner; each app container has its own network. App containers cannot reach the IDE or sibling apps.
  The coordinator also needs outbound HTTPS to `models.dev` (or the configured
  `HANSE_MODEL_CATALOG_URL`) to refresh the settings model catalog; the source is public and needs
  no credentials.
- **Exposed port:** `${HANSE_BIND:-127.0.0.1}:${HANSE_PORT:-8787}` (loopback by default; set
  `HANSE_BIND=0.0.0.0` or a LAN IP to expose it). `/healthz` is an unauthenticated constant liveness
  endpoint; the separate unauthenticated `/readyz` reports version, revision, schema version,
  deployment-lock state, drain state, database/migration state, in-flight lifecycle and HTTP counts,
  and process uptime. `/` and `/api/*` are our UI; `/ide/*` is
  reverse-proxied to `ide:8080` (HTTP and WebSocket), with `/ide` stripped and `?folder` confined to
  the workspace root. The coordinator is the single front door.

## Deployment safety and readiness

- **Deployment lock.** The coordinator reads an advisory JSON lock at `HANSE_DEPLOY_LOCK_FILE`
  (default `<state>/hanse/deploy.lock`) and never writes it; the external orchestrator owns it. While
  active, operations that could delete, stop, recreate, build over, or roll back a managed app throw
  `DeploymentInProgressError` and map to `409 deployment_in_progress` with `Retry-After: 30`. A
  running app with a working password, reconciled MCP token, and endpoint still reconnects and serves
  chat. The guard runs once at operation entry; a started destructive operation completes rather than
  rechecking mid-operation. `ENOENT` is inactive, other read/stat errors fail closed, and a malformed
  lock is active until its file mtime is older than 300 seconds.
- **Quiescence handshake.** The orchestrator writes the lock, then polls `GET /readyz` until
  `deploying: true` and `inFlightLifecycle: 0` on two consecutive polls at least two seconds apart,
  then switches images, heartbeats every 60 seconds, and removes the lock. A lock older than 300
  seconds at the heartbeat or past `expiresAt` is stale; `expiresAt` slides from the last heartbeat
  and is clamped to `updatedAt + 2 hours`. The lock is not part of the database backup: a whole
  `state/` restore must restore only the DB/non-lock state or rewrite the lock before continuing.
  `hanse images` honors the lock but runs outside the process counter and must not run during a
  deploy.
- **Readiness.** `GET /readyz` is synchronous, unauthenticated, non-mutating, and keeps
  `{status,version,revision,schemaVersion,deploying,inFlightLifecycle}` additively adding
  `draining`, `dbReady`, `migrationPending`, `inFlightHttp`, `startedAt`, `shutdownAt`, and `uptime`,
  with `Cache-Control: no-store`; `revision` comes from image-provided `HANSE_REVISION` (`unknown`
  when absent), and a schema-query failure returns
  `503 {"status":"error","error":"database_unavailable","dbReady":false}`. After SIGTERM it returns
  `503 {status:"shutting_down",...}`. It never calls the manager or runtime. The existing synchronous
  database handle inherits `busy_timeout=5000`, so a concurrent restore can delay it up to five
  seconds.
- **Drain and resume.** `POST /api/deploy/drain` (human/operator auth, optional
  `{timeoutSeconds}`) persists a drain row in `deploy_state`, closes SSE streams with a `deploy` event
  and WebSockets with code `1012`, rejects new mutations with `503` + `Retry-After` (reads stay
  available), waits for `inFlightLifecycle` and counted `inFlightHttp` to reach zero, runs
  `PRAGMA wal_checkpoint(TRUNCATE)`, and returns
  `{drainId,draining,drained,inFlightLifecycle,inFlightHttp,schemaVersion,revision,walCheckpoint}`.
  It is idempotent and deliberately excludes long-lived streams from the quiescence count.
  `POST /api/deploy/resume` clears the persisted state. Startup resumes a draining instance unless
  `HANSE_START_DRAINED=1` starts it drained. SIGTERM uses the same drain path with
  `HANSE_SHUTDOWN_GRACE_MS` (default 25 s), logs phase timings, closes the DB, and exits `0` inside
  Compose's 30 s `stop_grace_period`.
- **Migration inspection.** `hanse migrate --check --db <copy> --json` is read-only and returns
  `{current,target,pending,pendingCount,backwardCompatible,requiresExclusive,estimatedMs,newer,
  unknownApplied}` with exit `0` compatible, `10` migration required, and `20` newer/unknown.
  `hanse migrate --online` applies only additive/expand pending migrations; migration v8 is the only
  current migration that is not N-1 compatible and forces the normal startup path. The schema guard
  remains unchanged, so rollback after a migration is still a backup restore.
- **Schema guard.** Starting against a database whose applied migration is newer than the binary, or
  whose applied version is unknown, exits `1` before listening and before any partial migration.
  An applied checksum that differs from the code logs `schema_checksum_mismatch` with the version and
  continues; the operator should investigate a possible edited or corrupted migration.
- **Async restart.** `POST /api/apps/:app/restart?async=1` claims synchronously and returns
  `202 {accepted:true,appId}` without waiting; a duplicate claim returns `409 restart_in_progress`.
  Sync, async, and image-rollback restarts share one per-app claim. `GET /api/apps/:app/runtime`
  exposes `restarting`. The claim is mirrored into `restart_claims` before the `202`; after a
  coordinator exit, startup recovery calls `ensure` for each surviving claim and releases it only
  after the app starts, so an interrupted `202` no longer leaves the app stopped indefinitely.
- **MCP-token reconciliation.** A running app whose token row is missing or rotated reconciles the
  token in place and reconnects without `runtime.delete`/`runtime.ensure`; the container identity and
  start time are unchanged. Mint and file write are compensated on failure, an old in-flight token
  gets `401`, and the next request re-reads the new file. A running app's reconciliation failure
  returns `500 agent_token_reconcile_failed` (or `409 deployment_in_progress` under a lock) instead
  of recreating the container. The DB/file invariant is eventual, not crash-safe: a crash between the
  DB commit and the file rename leaves a mismatch that the next startup/`ensure` repairs.
- **Release identity.** Publish is gated by a `verify` job and a non-pushing `docker-verify` matrix
  for all five targets; `publish` needs both. Images carry both `sha-<short>` and `sha-<full>` tags,
  the full commit in the OCI revision label, and the full commit in `HANSE_REVISION`. `verify-images`
  checks all five full-SHA manifests after the matrix, records digests, and uploads the
  `image-digests` artifact. Tags are mutable; the orchestrator pins digests. IDE, runner, and agent
  tags are independently overridable with backward-compatible fallbacks.
- **Startup migration and deploy contract.** The one-time runner mount-layout migration runs before
  the HTTP server listens and may take several minutes on the first start; the Compose healthcheck
  uses `start_period: 300s`. Completion is recorded per app, a completed app is skipped even if its
  legacy tree still differs, and each conflict is logged with the project id and app key while the
  run still fails closed. `deploy-contract.json` (also at `/app/deploy-contract.json` in the image)
  is the stable machine-readable route/asset/HTTP contract; see
  [`docs/deployment.md`](deployment.md#deploy-verification-contract).

## Per-app images (B2)

- `.hanse/app.yaml` may declare a Dockerfile build (`build.dockerfile`, optional effective default
  `Dockerfile`; `build.args`; optional `build.base` `default | base`) or declarative
  `build.packages` (`npm` / `pip`, including public HTTPS git sources with explicit names and refs).
  Dockerfile precedence wins; a manifest with both gets warning `PACKAGES_IGNORED_BY_DOCKERFILE`.
  Unknown manager keys warn (`UNKNOWN_PACKAGE_MANAGER`) and are ignored; packages-only manifests may
  not set `build.base`/`build.args`. Package mode resolves requirements to a lock (npm package-lock,
  uv pip compile hashes), pins git refs to commit SHAs, installs exact locked versions in a synthetic
  layer over the current default agent image, and has no Hanse version pin in the manifest. Git
  sources must be HTTPS without embedded credentials; SSH/local/plain-HTTP are rejected. Resolution
  is bounded and uses the configured build network; `HANSE_BUILD_NETWORK=none` fails
  `package_network_unavailable`. A full authoritative description lives in
  [`docs/design/app-packages.md`](design/app-packages.md).
- Without `build.base`, Dockerfile mode resolves the final-stage root `FROM` through stage aliases
  and build args: a root that consumes `${HANSE_BASE}` is `default`, a literal root is `explicit`,
  and an unresolved or ambiguous root is `unknown`. A configured `build.base` whose resolved root
  ignores `${HANSE_BASE}` is rejected as `base_mismatch` (`400`); `HANSE_BASE` is
  coordinator-owned and may not be set as a manifest build arg. `base` resolves to
  `HANSE_AGENT_BASE_IMAGE`, and a missing value is a configuration error rather than a silent
  default. Packages mode always uses the default agent base identity (manifest digest when
  available, otherwise the verified local image ID).
- Two identity domains are never mixed. Applied-versus-target compares Docker image IDs (container
  `Image` versus inspect `Id`); base drift compares manifest digests from `RepoDigests`. There is no
  coordinator-revision comparison: a Hanse update with unchanged relevant digests marks no agent
  outdated. An unresolvable identity is `unknown` and never produces a false `current`,
  `restart_required`, `rebuild_required`, or `not_ready`.
- Dockerfile-mode build-spec hash stays version 3 (Dockerfile bytes, `.dockerignore` bytes, sorted
  build args, base kind). Packages-mode rows use version 4: normalized effective package plan,
  `PACKAGES_RECIPE_VERSION` (`packages-v2`), and base kind `default`; warnings/unknown managers are
  excluded. Legacy v1/v2 recomputation is unchanged. Base identity and lock drift are compared
  separately: packages artifacts store the canonical base identity and lock digest.
- Package artifacts are content-addressed globally (`artifact_key = SHA-256(recipe version, canonical
  base identity, lock digest)`, ref `hanse-artifact-<key>`) and shared across applications/projects
  on the runner while referenced by current/previous versions, containers, or active builds. Reuse
  requires the inspected local image ID to equal the validated artifact image ID. Failed candidate
  images are cleaned best-effort; orphan `hanse-base-*` tags are swept at runner startup and
  unreferenced artifact metadata is pruned after the 30-day history window. `hanse images build`
  remains Dockerfile-only and skips packages apps.
- Package drift is explicit: `Check` resolves current ranges; a different lock stores pending lock
  metadata and marks the app rebuild-required without switching the current artifact. Failed checks
  leave status/pending state unchanged. A plain build resolves current ranges; an unchanged-manifest
  repair with a missing/mismatched current artifact image and unchanged base replays the stored lock
  without re-resolving. Base drift always builds on the current base. Mode switches keep the old
  current image usable until the new mode builds; rollback is same-mode only and fails closed when
  the artifact image is missing/mismatched.
- Build history is durable in coordinator SQLite per app action (built/reused/coalesced/failed,
  bounded 128 KiB log, 50 records/app, 30-day retention) with human-only same-origin history and log
  endpoints; CLI Dockerfile builds are excluded. The Image panel follows the approved Variant C
  build sheet, grouped package lock ledger, state gallery and centered native full-log/build-history
  dialogs; previous-image shortcut is replaced by Build history.
- The registry reads `.hanse/app.yaml` directly, records image status/ref, base kind/ref/digest,
  hash version, built-at, and error, and persists durable `build_configured` from the manifest
  inspection (registration, provisioning, image check, and build all write the same value). Invalid
  manifests or Dockerfile paths mark the app image `error` without failing the whole project.
- A human action (`POST /api/apps/:app/build`, the app page Image panel, or `hanse images build`)
  asks the runner to build. The runner tars a contained app context and builds from the resolved base;
  no build runs at deploy time and nothing auto-builds on file edits. Idle maintenance may pull a
  newer default/base image, but it never builds; a restart onto a newer image stays conditional on
  the unchanged launch fingerprint (see Idle agent maintenance). `.dockerignore` at the app root
  filters the context with Docker's pattern rules. Top-level `.git`, `.codegraph`, `node_modules`,
  `state`, `agents`, `.cache`, `.mise`, and the generated `.opencode/node_modules` are a hard floor:
  `.dockerignore` can exclude more but cannot re-include them. The Dockerfile and `.dockerignore`
  themselves are always included. A symlink or special file is rejected only when it survives the
  ignore rules, so an ignored symlink-heavy tree is safe.
- Every built image is validated in a no-network, read-only, cap-drop one-shot container. It must
  provide the Hanse entrypoint, `opencode`, the `hanse agent-host`/MCP CLI, and `git`; image-declared
  volumes are rejected. A failed validation/build keeps the previous image and container and marks
  the app `error`.
- Build identity is durable. Coordinator-routed package builds record build history and link each
  coalesced app action to the shared runner `buildId` (`appId: null` runner records, v2 dual-read);
  adoption reads `runner.getBuild(buildId)` and upserts the artifact idempotently. Dockerfile builds
  keep `image_build_id`/`image_build_ref`/`image_build_started_at` and the legacy `image_ref` rule;
  a target mismatch records `image_build_rejected_ref` and keeps the old image. A lost build becomes `build_error` after the
  reachable grace / runner timeout, and a new build, valid adoption, or rollback clears the rejected
  marker. At startup the identity cache is warmed and the adoption pass runs before the status
  reconciler and before the HTTP server; `ImageService` is constructed before `InstanceManager`.
- The state model shared by `GET /api/apps/:app/image`, the typed errors, the chat, and the
  application page is `current`, `restart_required`, `rebuild_required`, `building`, `build_error`,
  `not_ready`, and `unknown`. Running on a stale image is allowed; a build-configured app is blocked
  from a cold start only when it has no usable image, and a prior usable image stays startable during
  a rebuild or after a build failure. Default-image apps are restart-only and are never
  `not_ready`/`building`/`build_error`/`rebuild_required` from image state.
- `GET /api/apps/:app/image` returns the derived `state`, `buildConfigured`, `running`,
  `usableImageRef`, `targetImageId`, `appliedImageId`, `hashVersion`, `currentBaseDigest`,
  `baseKind`/`baseRef`, `imageBuildId` (durable) plus the diagnostic `buildId` and
  `latestBuildImageId`, and honors `?refresh=1`. The new human-only `POST /api/apps/:app/start`
  starts a stopped app without restarting a running one; `POST /api/apps/:app/restart` runs the image
  preflight synchronously before its claim and before a `202`. A missing usable image returns typed
  `409 image_not_ready`; a default image that is absent locally returns typed
  `503 default_image_unavailable`, mapped at every `ensure` site so no raw launch error reaches the
  UI.
- Human-only `POST /api/apps/:app/stop` stops through the shared `stopApp()` path (`source:
  operator`, `reason: stop`): running/starting/error apps return `{state:"stopped",stopped:true}`;
  confirmed stopped/absent apps return `stopped:false,reason:"not_running"` with no history write;
  busy transitions return `409 agent_transitioning` (`Retry-After: 5`), deletion-pending (including
  under-lock race) `409 deletion_pending`, deploy lock `409 deployment_in_progress`; runtime errors
  map to `502 agent_unavailable`. The application page runtime strip renders Restart, Stop
  (confirmation dialog; active turns interrupted, sessions kept), and Start (stopped/error), hides
  controls while `stopping`, and disables them while a mutation is in flight (normal and master
  variants). `stopApp` adds `rejectIfBusy`, `skipIfNotRunning`, and an under-lock deleting check
  used by manual stop; existing auto-stop behavior is unchanged.

- The chat fetches the image view before booting sessions/events: a blocked custom app shows
  **Build and start** (or **Retry build and start**) and waits on the same page, while a running
  outdated app keeps the chat and shows a **Restart** / **Rebuild & restart** warning. A successful
  build-and-start or rebuild-and-restart reconnects the stream; image state refreshes on a
  stopped->running transition, every 60 s while running, and on visibility. The application page
  renders the same derived `state` on both image panels, not the raw `imageStatus`.
- Migration 18 adds the durable fields (`apps.build_configured`, `image_base_ref`,
  `image_base_kind`, `image_hash_version`, `image_build_*`, `image_build_rejected_ref`;
  `app_image_versions.base_ref`, `base_kind`, `hash_version`; `instances.applied_image_id`). It is
  forward-only; existing rows keep their data and legacy base/hash identity stays `unknown` until
  the next successful build.
- The app container uses `apps.image_ref` when a build is configured. The coordinator keeps the
  current and previous image versions; the app page can roll back, and an explicit GC protects
  current/rollback/running images, the in-flight build target while `image_build_id` is set, and the
  runner's own non-terminal build tags. It only removes `hanse-app-*`/Hanse-labelled images.
- This repository's own application ships `.hanse/Dockerfile` with a headless Chromium, Debian 12
  runtime libraries, fonts, and a Playwright MCP environment for functional/visual web UI checks.
  It is application-local; `agent-default` and the other application images are unchanged.
- The image panel exposes a human-only **Check for changes** action for apps on the default image. It
  re-reads the live manifest/Dockerfile and persists the merged image metadata
  (missing/stale/error) without a build, so a newly added `.hanse/Dockerfile` appears without a
  coordinator restart. Human builds and restarts remain explicit; the only automatic restart is the
  conditional idle auto-update, which never builds and never applies pending configuration.

## App image usage and GC (B2.5b)

The runner exposes two runtime-token endpoints; the coordinator wraps them as human-only
`GET /api/images/usage` and `POST /api/images/gc`.

- `GET /v1/images/usage` returns the `HANSE_HOST_WORKSPACE` filesystem total/used/free/percent from
  `statfs`, plus Docker image/build-cache totals from `GET /system/df`. `level` is `ok` below 75%
  used, `warning` from 75%, and `critical` from 85%. Docker/statfs failures are reported as bounded
  errors with partial data. The threshold is advisory: **crossing it never deletes anything**.
- `POST /v1/images/gc` is explicit and serialized (a concurrent call returns `409`). The coordinator
  sends the durable keep set (`apps.image_ref`, `app_image_versions.image_ref`, `instances.image_ref`
  for `running`/`starting`, and `apps.image_build_ref` while `image_build_id` is set); the runner
  additionally protects every image referenced by a Docker container and its own non-terminal build
  tags, closing the window before the coordinator persists `image_build_ref`. A rejected/mismatched
  target is not protected. GC removes only `hanse-app-*` tags or images labelled `hanse.app.id`,
  skips images that also carry unrelated tags, and prunes build cache only through the Docker
  build-cache prune API. A Docker error stops the run (fail closed).

## Runner API (memory/diagnostics stats and OOM events)

- The runner API is version `5`; the coordinator accepts runners in the `4..5` window. API 4 is the
  mount-layout isolation boundary and API 5 adds package/build endpoints. The memory, process, and
  service-container endpoints remain additive within the current API (`GET /v1/app-stats`,
  `GET /v1/app-processes`, `GET /v1/service-stats`, optional `oomEvents`/`since`), so an older
  runner's `404`/missing fields degrade to unavailable metrics rather than refusing startup.
- `GET /v1/app-stats` returns `{apps: RuntimeAppMemoryStat[]}` for managed containers in the
  `running` state, one row per app id, with the newest Docker `Created` winning if a recreate briefly
  leaves two generations. Rows carry `usageBytes`, `workingSetBytes`, `limitBytes`, optional
  `anonBytes`/`fileBytes`, and optional diagnostic fields from a one-shot Docker stats call:
  active/inactive file, shmem, kernel stack, slab, socket, pgfault/pgmajfault, cumulative CPU
  microseconds, and PID count. Per-call failures are omitted and logged; one bad container never
  fails the batch. The call is authenticated with the runtime token and accepts no app path.
- `GET /v1/app-processes` returns bounded per-running-app process groups from Docker top
  (`ps -eo rss,comm`): RSS is summed and counted by sanitized executable name, top 12 groups by RSS
  plus `(other)` when more exist. Command arguments, environment, and users are never collected.
  Failed per-container calls are omitted and counted; older runners without the route are treated
  as unavailable. Reading requires `ps` in the container image; the shared agent base includes
  `procps`, so rebuilt custom images expose process snapshots while old custom images omit them.
- `GET /v1/service-stats` returns the same container metric shape for running coordinator, runner,
  and shared IDE containers. Coordinator/runner are matched by configured container names
  (`HANSE_COORDINATOR_CONTAINER` default `hanse`, `HANSE_RUNNER_CONTAINER` default `hanse-runner`);
  the IDE is matched by the `hanse.ide=true` label. Missing services are omitted.
- `GET /v1/apps/:appId?since=<ISO>` attaches `oomEvents: RuntimeOomEvent[]` for that app from the
  runner's bounded Docker `oom` event tracker. An invalid `since` is treated as absent; the default
  window is the last 10 minutes. The field is added only by the status HTTP handler, so `reconcile`
  and `ensure` responses do not grow. Events during runner or Docker daemon downtime are best-effort
  lost.

## Idle agent maintenance

Migration v27 adds a durable per-app activity clock and the applied launch fingerprint. A
maintenance scheduler evaluates running, non-master, non-deleting, non-transitioning apps while the
deployment lock and in-process drain are inactive; it skips on a live operator terminal.

- **Activity clock.** `apps.last_agent_activity_at` is advanced only by real agent work: prompt
  dispatch, busy/retry status, an answered/rejected question or permission, resume, compaction,
  handoff dispatch/reply, and a successful start/restart. `GET`/SSE/draft/terminal/preview/IDE/
  settings reads never touch it. The live check also fails closed: a malformed/unprobeable status or
  prompt source, a pending interactive prompt, a recent pending send, and dispatching/awaiting
  handoffs count as active.
- **Auto-stop.** After `HANSE_AGENT_AUTO_STOP_MS` (default two days) without agent work, a running
  app is stopped with source `system` and reason `auto_stop`. The idle scheduler still skips the
  master; the separate memory-pressure reaper below includes master. A stop deletes the container, previews,
  and the MCP token; sessions, messages, drafts, attachments, handoffs, and images remain. If
  auto-stop and auto-update are both due, stop wins.
- **Auto-update.** After `HANSE_AGENT_AUTO_UPDATE_MS` (default three hours) the scheduler restarts a
  running app only when the image state is `restart_required`, the target image identity is pinned
  and unchanged, and the launch fingerprint equals `instances.applied_launch_hash`. The runner
  creates from the pinned image ID and verifies it. Pending settings/skills/model/provider/git/rule/
  instruction/plugin changes are never applied; a changed fingerprint skips. The history records
  source `system` and reason `auto_update`; a failure leaves the app `error` with a one-hour cooldown.
  There is no automatic build or rollback.
- **Auto-pull.** Every `HANSE_AGENT_AUTO_PULL_MS` (default 15 minutes) the coordinator asks the
  runner to pull the configured default agent image and the shared base image. The runner exposes an
  authenticated, exact-allowlisted, streaming, serialized `POST /v1/images/pull` with a fail-closed
  pre/during disk guard; the coordinator skips digest-pinned references and passes drain state. A
  moved default image makes apps `restart_required`; a moved base digest makes custom apps
  `rebuild_required` and still requires an explicit rebuild. `image.auto_pull` audits each attempt.
- **Terminal veto and previews.** An active operator terminal WebSocket blocks both auto-stop and
  auto-update, and a terminal that tries to attach during maintenance gets `409 agent_maintenance`.
  Demo previews remain stoppable.
- **Rebuild-only chat action.** For `rebuild_required` the chat banner offers **Rebuild only** next
  to **Rebuild & restart**. It builds without starting or restarting and never restarts after
  `build_error`.

## Host memory monitoring and pressure reaper

- `GET /v1/host-stats` (runner, runtime auth) reads `MemTotal`/`MemAvailable`/`SwapTotal`/`SwapFree`
  from `HANSE_HOST_MEMINFO_PATH` (default `/proc/meminfo`; Compose mounts host `/proc/meminfo`
  read-only at `/host/proc/meminfo`) and returns byte totals or `503 host_stats_unavailable`.
- The coordinator `HostMemoryMonitor` polls every `HANSE_HOST_MEMORY_INTERVAL_MS` (default 30 s,
  minimum 5 s) with warn/reclaim/hysteresis defaults 1536/768/256 MiB (`HANSE_HOST_MEMORY_*`).
  Levels are `ok`/`warning`/`critical` with edge-triggered `host.memory_level_changed` events and
  durable Telegram alerts via a `host_memory` notification kind; repeated samples, stale views,
  and coordinator restarts do not duplicate alerts. Migration v32 (`host-memory-notification-kind`,
  forward-only, exclusive) rebuilds `notification_outbox` preserving rows and indexes.
- The overview page shows a `#host-memory-warning` alert banner while a fresh snapshot is
  `warning`/`critical` (available/total, threshold, sample time); stale/unavailable telemetry
  shows no banner. No automatic stop happens in the monitor.
- The `MemoryPressureReaper` runs on fresh `critical` samples and stops at most one eligible app
  per sample, oldest by `MAX(COALESCE(last_agent_activity_at, created_at), COALESCE(started_at,
  created_at), created_at)` first, including the master app. It skips active agents, operator
  terminals, deleting apps, restarting/launching/building apps, deploy lock, and drain, re-checks
  the same conditions plus the fresh critical view inside the per-app lock guard, and stops via
  `InstanceManager.stopApp()` with source `system` and reason `memory_pressure` (the recovery
  notice reason is suppressed from Telegram). Each stop records an
  `app.memory_pressure_stopped` event with app/project identity, level, bytes/threshold, sample and
  last activity; errors cool down the app for 5 minutes. No per-app Telegram alert is sent.

## Project and application deletion

Deletion is a human-only, server-confirmed destructive flow on the project and application pages
(`Danger zone`) with a native dialog. Mutations go to
`POST /api/projects/:id/delete` and `POST /api/projects/:id/apps/:appKey/delete`; JSON callers may
use `DELETE /api/projects/:id?confirm=...` and
`DELETE /api/projects/:id/apps/:appKey?confirm=...`. The exact project name or app key must be typed
and is re-validated server-side. Browser callers get a `303` plus notice; JSON gets
`200 {deleted,kind,projectId,appKey?,warnings}`; errors map `400` confirmation, `401`/`403` auth,
`404` unknown, `409` (`deletion_in_progress`, `deletion_incomplete`, `build_in_progress`,
`state_path_collision`, `shared_app_dir`, `shared_project_root`, `unsafe_*`), `502` runtime/runner
failure, and `503` when no runner-backed deletion service is configured. A present cross-site
`Origin` is rejected; `hanse_token` remains `SameSite=Strict`.

- The flow stops the managed container, removes its app network (only when the managed labels match),
  purges the app's `hanse.app.id`-labelled images, removes the per-app agents directory
  (opencode DB/sessions, auth, password, MCP token, OMO profile, cache/tmp/mise), and removes the
  per-app directory under `HANSE_HOST_MOUNTS` (attachments and git credentials). A project deletes all its apps, the project rows, project/app-scoped settings,
  provider keys, git credentials, and handoffs; handoff approvals/messages cascade and app-scoped
  policy rules are removed. Each deletion writes an `events` row (`app.deleted`/`project.deleted`).
- Source files are kept by default; `Delete files too` explicitly removes the app/project directory
  after the registry cleanup. Source deletion re-checks the live registry, refuses roots, symlink
  components, sibling apps/projects and shared directories, and is warning-only if it cannot
  proceed.
- SSH audit rows, global settings/provider keys, SSH host definitions, and other projects are
  preserved. Handoffs that reference a deleted app/project are deleted (their history is replaced by
  the `events` audit row). A shared project root is refused when its manifest belongs to the target
  (`409 shared_project_root`); a manifest that belongs to another project at the same root is
  preserved.
- Migration v11 adds durable `apps.deleting`/`projects.deleting` markers. A partially failed
  deletion leaves `Deletion incomplete`, blocks start/chat/terminal (`409 deletion_pending`), and is
  completed by a retry; it cannot be cancelled. A successful deletion removes the row and its marker.
  Deletion requires a reachable runner (Q4); a runtime failure aborts before any durable marker.
  Image-purge skips (in-use/shared tag/limit/timeout/truncated) are returned as `warnings`; the
  existing image GC remains available.

## Auth (one login)

- One operator token (`HANSE_OPERATOR_TOKEN`), stored hashed as a human principal named `operator`.
- Browser: `POST /api/session` sets the `hanse_token` cookie (`HttpOnly`, `SameSite=Strict`).
  Mutating endpoints and `/ide/*` require it. `GET /login` serves the static SPA login document and
  redirects an authenticated cookie to its validated `next`; `POST /login` is `405` and
  `POST /logout` remains.
- The IDE extension authenticates to the coordinator with the same token via `HANSE_API_BASE`
  (`http://hanse:8787`) and `HANSE_OPERATOR_TOKEN`.
- No separate IDE password; code-server runs with `--auth none` and is only reachable through the proxy.

## Web UI (stages 2-3)

- Static SPA shell (`src/http/ui.ts` `spaShell()`): the server sends a static document with empty
  chrome containers; Vue renders the fixed sidebar (navigation, projects, counters, operator,
  theme toggle, sign-out), breadcrumb, title, mobile drawer, skip link, notice toasts, and the
  status/icon/dialog primitives. Chrome is data-only: boot JSON carries the initial `ChromeData` and
  each `/api/ui/*` page response carries `{...props, chrome}`. There is no server-rendered chrome
  fragment and no `GET /api/ui/chrome`.
- Interface language and fonts are global settings (`ui.locale` default `en`, `ui.fallback_locale`
  default `en`, `ui.font_interface` `current|system-ui`, `ui.font_code` `current|fira-code`,
  `ui.code_ligatures` default `false`), global-only and human-only; they are excluded from the
  launch settings hash and never restart agents. The global **Interface** settings section saves
  them through `/api/settings` and performs a full document reload so boot, server props/chrome,
  `<html lang dir>`, and client messages share one locale. Resolution is `selected -> configured
  fallback (deduped) -> raw key/placeholder`; browser `Accept-Language` never overrides the stored
  setting. Server and client share `src/shared/i18n/locales/{en,ru}/*.json` slices (assembled in
  `src/shared/i18n/messages/{en,ru}.ts`): the Node translator `src/i18n/server.ts` renders server
  props, route chrome, static/error/IDE/preview pages, notices/errors, and Telegram wrappers, while
  Vue I18n renders the SPA and lazy-loads the `ru` messages before mount. Every HTML document sets
  `lang`/`dir` and `Content-Language`; SPA/login documents carry `data-ui-font`, `data-code-font`,
  and `data-code-ligatures` before first paint, while standalone static/IDE/preview error pages
  stay self-contained on system stacks. `--font-code` defaults to `--font-mono`; selecting Fira
  Code swaps code surfaces/tool output/terminal font to the self-hosted variable font with optional
  ligatures; metadata `.mono` stays on `--font-mono`. `current` UI/code stacks remain the defaults.
- Authenticated pages: `/` fleet overview, `/projects`, `/projects/:id`,
  `/projects/:id/apps/:appKey`, `/settings`, `/projects/:id/settings`,
  `/projects/:id/apps/:appKey/settings`, `/skills`, `/projects/:id/skills`,
  `/projects/:id/apps/:appKey/skills`, `/handoffs`, the `/chat?app=<key>&project=<id>` workspace,
  and the `/local?target=<id>&session=<sid>` local OpenCode workspace.
  `/login` is a public, JS-required SPA cover page with no server-rendered form. All other HTML
  pages except `/assets/*` require a **human** principal; unauthenticated requests redirect to
  `/login?next=<validated local path>`.
- Browser forms post to the existing API endpoints and receive a 303 back to a validated `return_to`
  with a `notice`/`tone` toast. JSON API behavior is unchanged for non-browser callers.
- Handoff decisions use `POST /api/handoffs/:id/decision` (`decision=approved|rejected`, optional
  `approval_kind=dispatch|reply`, `reason`, `return_to`); the legacy `/approve` and `/reject` endpoints
  still work. Reply relaunch/retry/cancel and the project policy editor use
  `POST /api/handoffs/:id/reply/*`, `POST /api/handoffs/:id/cancel`, and
  `POST /api/projects/:id/handoff-policy*` (all human-only).
- Static assets are allowlisted: `/assets/app.css`, `/assets/chat-core.js`,
  `/assets/chat-commands.js`, `/assets/chat-diff.js`, `/assets/chat-highlight.js`,
  `/assets/chat-highlight-worker.js`, `/assets/markdown.js`,
  `/assets/vendor/prism/prism-1.30.0.min.js`,
  `/assets/vendor/xterm/xterm-6.0.0.js`, `/assets/vendor/xterm/xterm-6.0.0.css`,
  `/assets/vendor/xterm/addon-fit-0.11.0.js`,
  `/assets/vendor/xterm/addon-unicode11-0.9.0.js`,
  `/assets/vendor/xterm/addon-unicode-graphemes-0.4.0.js`,
  `/assets/vendor/firacode/5.3.1/fira-code-{latin,latin-ext,cyrillic,cyrillic-ext,symbols2}-wght-normal.woff2`,
  and `/assets/favicon.svg`. Fira Code woff2 files are served as binary `font/woff2` with immutable
  caching (SIL OFL-1.1, license/version/checksums in `assets/vendor/firacode/5.3.1/`). There is no
  `app.js` or `app-content.js`. The sandboxed Mermaid frame is served under the
  `/assets/ui/` prefix as `mermaid-frame.html` (`text/html`, `no-store`), outside the fixed
  `/assets/*` allowlist; the main client bundle does not import Mermaid.
- All choice controls use the shared `ui/components/TargetSelector.vue` trigger/dialog instead of
  native `<select>` elements: target mode keeps the skills catalog tree (`change(target)`), while
  options mode renders explicit `SelectorOption` rows (grouping, indentation, optional
  icons/subtitles, disabled rows, placeholder, full-width/size/compact variants) and emits
  `select(value)`. The chat app menu and attachment delivery mode, settings scope/driver/enum and
  provider pickers, SSH scope and idle grant, handoff policy/grants/new-handoff forms, memory
  bucket, and git branch switch all use it; no native select remains in `ui/`.
- Vue owns the shell (`ui/stores/shell.ts`, `ui/stores/theme.ts`,
  `ui/components/AppSidebar.vue`); no document loads `app.js` or `app-content.js`. The SPA chat
  workspace is `ui/pages/ChatPage.vue` plus its `ui/chat/*` adapters, `ui/stores/chat-*`, and
  `ui/components/chat/*`; it reuses the pure helpers in `assets/chat-core.js`,
  `assets/chat-commands.js`, `assets/chat-diff.js`, and the lazy worker controller in
  `assets/chat-highlight.js`. `assets/chat.js` and `assets/terminal.js` were deleted in Stage 9;
  every route including `/login` is always SPA, and rollback is image-only.
- The chat workspace is the three-pane surface: sessions rail, thread, and context rail, rendered
  by `ui/pages/ChatPage.vue`. Below 1360 the context pane is a drawer; below 768 both rails are
  drawers. On a coarse-pointer phone layout an open virtual keyboard hides the global topbar and the
  app-selector pane head and publishes its height as `--chat-keyboard-inset`; the focused-composer
  shrink covers both iOS (visual viewport) and Android `resizes-content` (layout viewport). The thread
  is the only scroll owner. `session` is mirrored to the URL, and the optional
  `project` query disambiguates duplicate app keys across projects. SSE, drafts, send/queue/abort,
  prompts/permissions, SSH approvals, context/previews, attachments, slash commands, diffs/
  highlighting, and long-thread scrolling use the existing app-scoped APIs.
- Global sidebar compact mode (`>= 1024px`): `useShellStore` persists `hanse:ui:sidebar-compact`
  and applies `html[data-sidebar="compact"]`, pre-painted by the inline script in
  `documentPage()`. The sidebar narrows to `--sidebar-w-compact` (4rem), hides labels, nav
  labels, counts, operator name, and theme text, and shows project monogram tiles via
  `projectInitials()` (e.g. `skills-hub` -> `SH`, `ExtendedStats` -> `ES`; single tokens use the
  first two letters). The active `.nav-item__mark` check glyph stays visible next to the icon,
  compact nav/project links get explicit `aria-label`s including pending/app counts, and compact
  controls omit native titles. A single teleported `.tooltip.tooltip--right` (role tooltip,
  `aria-describedby`) shows the full name on hover and focus, wraps/clamps to the viewport, and
  hides on leave/blur, nav scroll, resize, compact-off, and unmount. Below 1024px the drawer is
  unchanged.
- Desktop chat rails (`>= 1360px`): `ui/stores/chat-layout.ts` persists widths and collapsed
  state in `hanse:ui:chat-rails`. Sessions bounds are 224-416px (up to 480px at `>= 1536px`);
  context bounds are 256-352px (up to 384px at `>= 1536px`); `.chat-shell`-scoped clamp
  variables drive the grid with explicit placement. Rails can be hidden and restored through
  desktop controls with focus transfer (sessions hide in the rail head, restore in the pane
  head; context hide in the rail head, restore owned by `TopbarActions`) while staying mounted
  as `display: none`/`0px`. Thread-side 8px separator handles resize with primary-button
  pointer drag and keyboard steps (16/64px, Home/End); `chatUi.reset()` does not clear layout.
  Below 1360px the existing drawers and toggles are unchanged.
- Mobile sidebar swipes (`<= 1359px`): `ui/swipe-navigation.ts` installs once from
  `installChrome()` (document capture-phase passive touch Pointer Events; no `preventDefault` or
  synthetic clicks). Chat drawers use the first right swipe for sessions, a repeated right swipe
  for the global sidebar (closing chat panels synchronously), and left for context; reverse
  swipes close. Other pages right-swipe open/left-swipe close the global sidebar at `<= 1023px`;
  `/login` ignores swipes. Widths normalize stale flags (`global <= 1023`, `sessions <= 767`,
  `context <= 1359`; no action `>= 1360`). Editable/form controls, open dialogs/modals/command
  palette, sliders, media controls, and horizontally scrollable ancestors are ignored; a second
  touch pointer invalidates the gesture until all pointers lift. Below 1360px `touch-action:
  pan-y pinch-zoom` covers `html` and descendants (no double-tap zoom there), form controls keep
  `auto`, and native horizontal scroll surfaces keep `pan-x pan-y pinch-zoom`. Visible controls
  remain the fallback. Unit/integration/E2E evidence is in journal 0079.
- The operator terminal (`/terminal?app=<key>&project=<id>`) is SPA-rendered by
  `ui/pages/TerminalPage.vue` with `TerminalToolbar`, `TerminalBanner`, `TerminalView`, and
  `TerminalStoppedState`. `TerminalView` is the sole owner of the vendored xterm scripts and the one
  xterm stylesheet: it loads them on demand through `ui/terminal/loader.ts`, so a first document and
  a client navigation share exactly one `<link>`. The socket adapter (`ui/terminal/socket.ts`) runs
  the runtime preflight, uses a generation guard, sends input bytes and clamped resize JSON, and
  reconnects with the recorded C9 bound - delays `[1,2,4,8,15]s`, exactly five automatic attempts,
  then manual Reconnect. A failed upgrade probes the cookie-only, data-free `/api/ui/auth` at most
  once per retry window (5 s cooldown, never while hidden); `401/403` redirects to
  `/login?next=<fullPath>`. Runtime stopped/error links to chat. `/assets/terminal.js` and its
  legacy document were deleted in Stage 9; terminal rollback is image rollback only.

## UI rendering modes (all pages SPA; login is JS-required)

- Every page route is SPA: `/`, `/projects`, `/projects/:id`, `/projects/:id/apps/:app`,
  `/handoffs`, `/ssh`, the three settings scopes, the five skills routes, `/terminal`, `/chat`,
  `/local`, and `/login`. The shared registry (`src/shared/routes.ts`) has no rollback flags. `/login` is
  `public: true`, is served without a session, and is JS-required; there is no server-rendered form
  or no-JS fallback. A missing or invalid UI build returns a self-contained static `503` and logs
  `ui.manifest_invalid`. Unknown paths and known missing resources return the Vue 404 when the UI is
  available; 500 page failures return a self-contained static page. Anonymous page routes redirect
  with `302` to `/login?next=...` (not `303`). The page dispatcher is the only place that chooses a
  response. `deploy-contract.json` (also at `/app/deploy-contract.json` in the image) publishes the
  route ids/paths, required assets, and HTTP semantics as the stable deploy verification contract.

- The Vue 3 + Vue Router + Pinia + Vue Query client lives in `ui/`, builds into `assets/ui/`
  (`npm run build:ui`), and mounts into the static shell's `<main id="main">` (no second wrapper).
  Chrome is client-owned: `ui/stores/chrome.ts` holds `ChromeData`, `usePageChrome` applies boot/page
  responses, and `AppSidebar`/`BreadcrumbBar` render the sidebar and breadcrumb. Page data comes from
  boot JSON plus per-route `/api/ui/*` endpoints. `/projects` renders the header,
  six-column ledger, search, empty states, deletion status, and create dialog in Vue. `/` renders
  the header (chats working / waiting approval / failed 7d / agents running), the featured resume
  row, up to ten day-grouped recent chats with the chat rail's status/waiting meta (subagent sessions
  excluded), the project ledger, the attention-only rail (pending approvals plus failures from the
  last seven days), and the empty/loading/error states. The project-detail page renders the header (Settings, Open
  IDE, New handoff), four-cell watch strip, applications table (runtime, pending restart, chat/IDE/app
  links, add app), handoffs table and review dialogs (approve/reject, relaunch, retry, cancel),
  waiting route cards, manifest, handoff-policy editor, danger zone, and the add-app/new-handoff/
  delete dialogs; the reserved master project renders the read-only master header/card with chat,
  settings, and skills links and no mutating controls. `/handoffs` renders the header and
  counts, the All/Waiting/Active/Closed/Replies segmented filters, the search form, the Id/Route/
  State/Summary/Updated/Actions inbox table, inline approve/reject, review dialogs, and its empty,
  loading, error, and retry states. The dialog renders specification, result, and operator note
  through the shared `SafeMarkdown` component, which clears its container and reuses
  `assets/markdown.js` on every text change. `/ssh` renders the Access header and scope
  counts, the section nav and `?target=<project>:<app>` picker, the four-cell watch strip, host
  cards with pin/approval state, host-key details, test/prepare-re-pin/re-pin actions, add/edit/
  delete dialogs, the per-application allowlist and grant table, pending approve/reject cards, and
  the read-only audit table, with loading/error/retry states. SSH host private keys stay
  write-only: page props, boot JSON, toasts, and rendered output contain only the derived public
  key, fingerprint, and key type. The settings page renders the scope/target navigation, the
  Agent/Web tools/Context/Git/Restart sections, inherited/overridden/cleared setting rows with
  effective/source/scope-detail metadata, provider keys and custom model-provider CRUD, git
  SSH/HTTPS credentials with Test connection, the restart prompt/action, and warnings. Provider
  keys, git tokens, private keys, and known-hosts content are write-only: props, boot JSON, toasts,
  and the DOM contain only the literal `Not shown` marker plus public metadata (public key,
  fingerprint, allowed hosts, username). The skills pages render scope/target navigation, counts
  and filters, the search form, the inventory table with enabled/inherited/disabled/invalid and
  override/shadow state, collision and restart rails, the create form, and the detail workspace:
  bundle identity/description, details/metadata, references, source/preview tabs, issues with repair
  anchors, override/disable/revert plus danger-zone delete, and the restart banner. Detail content
  and references render through `SafeMarkdown`. The application page reads boot props only for a matching app route and otherwise
  fetches `/api/ui/apps/:app?project=`, whose response also carries the live git read summary (boot
  props load it as `git.summary.loaded=false`). Normal pages render the compact header/links, the
  runtime/settings/approval ribbon, and `Workspace`/`Agent`/`Access` tabs synced to `?tab=`
  (Workspace = Repository summary + Memory; Agent = Stream activity + Agent runtime + Image;
  Access = approvals + active grants + allowed hosts + bounded SSH audit); the master variant keeps
  its state strip and master panel. The normal page uses the same clean/dirty/detached/conflicted/
  upstream/ahead/behind git vocabulary and exposes `Update` (fetch plus fast-forward), `Commit`
  (dialog; staged + untracked; unstaged preserved), and `Push` through the existing git JSON
  handlers; image build/rollback/check/logs and details, app SSH allowlist/grant/revoke/approve/
  reject/audit, and exact-name delete reuse their existing APIs. Runtime, memory, and image are
  polled at their own cadences (runtime 10 s, memory 60 s, image 3 s while building). Git status
  loads from `/api/projects/:id/apps/:app/git/status` on entry, on demand, and after an action only
  when the action response carries no status; failures map to the legacy title/message copy.
  settings, skills, and session links remain plain anchors; project links are client-side, and the
  native new-project dialog is a shared Vue component used by the overview and projects pages.
- Authenticated SPA documents load no `app.js`; the Vite entry and boot JSON are the only scripts.
  No app-scoped SSH key material, provider key, git token, or MCP token enters props, boot JSON,
  toasts, errors, or the DOM.
- Built client assets are served from `/assets/ui/*` with immutable caching; compressible responses
  are gzip-encoded when the client offers it (first loads measure ~136 KiB for `/projects`,
  ~134 KiB for `/`, and ~146 KiB for `/projects/:id` on the deterministic fixture). `/ssh`, the
  settings scopes, the skills pages, and application detail are lazy route chunks (skills inventory
  ~18.8 kB, detail ~16.1 kB, application detail ~77.6 kB before gzip); no new transfer budget was
  assigned.
- SPA documents and `/api/ui/*` are cookie-only. `/api/ui/*` returns `401` without a human cookie,
  `403 cookie_required` for a human bearer without a cookie, and `403` for agent tokens; responses are
  `no-store`. Page endpoints require `X-Hanse-UI-Version: 2` and return
  `409 {error, code: "ui_reload_required"}` otherwise; the data-free `GET /api/ui/auth` probe is
  exempt and returns `204`/`401`/`403`.
- No document loads `app.js` or `app-content.js`. SPA toasts are owned by the Vue `ToastHost`.
  SPA mutations send `X-Hanse-Client: spa` and
  `X-Hanse-UI-Version: 2`; `POST /api/projects` answers `200 {ok:true, project}`,
  `POST /api/projects/:id/apps` answers `200 {ok:true, app}`, `POST /api/handoffs/:id/decision`
  answers `200 {ok:true, decision}`, and `POST /api/handoffs` answers `201/202` queued/awaiting or
  `403/409/400` denied/existing/summary-required, while the legacy form path keeps its `303` +
  notice. Reply, cancel, policy, and deletion requests reuse the existing JSON handlers.
- `#ui-fallback` stays hidden, then reveals after 4 s only if the client did not mount;
  `vite:preloadError` reloads once and then renders the reload-only fallback. The Mermaid frame is a
  separate document, so its load failure keeps the diagram source and does not trigger this reload
  path. A `409
  ui_reload_required` uses the same one-shot reload guard, which is cleared after a successful boot.
- All legacy page renderers, clients, assets, and rollback flags are deleted. Every route is always
  SPA; rollback is image-only with a UI-build check. `/login` is JS-required.

## Git workbench

- The Application page (`/projects/:projectId/apps/:appKey`) is human-only, SPA-rendered by default,
  and represented by `ui/pages/AppPage.vue`. Normal pages use a compact identity header (`Open
  chat`, `Terminal`, `Settings`, and an overflow menu with `Skills`, `Open IDE`, and `Delete
  application`; delete is also in the footer), a runtime/settings/approval ribbon with the Activity
  attempt count and quick start/restart action, and `Workspace` / `Agent` / `Access` tabs synced to
  the `?tab=` query (`workspace` default; invalid values fall back; selected tab is background-only).
  Workspace contains the summary-only Repository card and Memory; Agent contains the non-terminal
  Stream process activity, Agent runtime, and Image; Access contains pending approvals, active
  grants, allowed hosts with quick add/remove and bounded scroll, and a bounded SSH audit (`Errors`
  default, last 7 days, newest 5). The reserved master page keeps its specialized layout and master
  panel and does not run normal-branch activity/SSH fetches. Memory sits in the Workspace second
  column (one column below 1024px) and in the master layout below the state strip. It shows a
  four-cell summary (Current, Peak, Average, Limit), a hand-rolled SVG chart with a min-max band, a
  working-set average line, a dashed actual-container-limit line, current point, and OOM markers,
  plus a `6 h | 24 h | 72 h` range and an `Auto | 10 min | 30 min` bucket control. The selection is
  persisted in the URL as `mem=24h:30m`; `Auto` means 10 minutes for 6 hours and 30 minutes for 24/72
  hours; 10-minute buckets are disabled for 72 hours and below 768 px, where the chart body also
  collapses behind **Show chart**. Loading, never-sampled, no-data-in-range, stopped, stale/error,
  and OOM states are explicit; missing buckets are gaps, never zero. The card polls every 60 seconds,
  keeps the previous data during a refetch, and links to the Agent settings pane at
  `#setting-runtime-memory`; editing stays in Settings.
  Repository shows branch/upstream/ahead/behind/status, `Update`, `Commit`, `Push`, group counts, and
  the last commit; there is no file list, fetch button, branch switcher, or remotes card. `Commit`
  opens a dialog and commits staged plus untracked files in one commit while leaving unstaged edits
  untouched; old runner/app-image binaries fail closed with `runner_outdated`. Image `Details` opens
  a bounded dialog with declared packages/lock data and the Dockerfile preview. Restart, git, image
  build/rollback/check/logs/restart, app SSH allowlist/grant/revoke/approve/reject/audit, and
  exact-name deletion are its mutations. The page is linked from the project application table, the
  chat context rail, and the chat breadcrumb.
- Runtime state uses one vocabulary from the runner: `starting`, `running`, `stopped`, `error`
  (legacy `failed` normalizes to `error`). The overview shows all four counts; the app, chat, and
  terminal surfaces use the same pill mapping. `POST /api/apps/:app/restart` calls
  `restartIfRunning()` (stop plus ensure) and reports a failure instead of claiming success. Applied
  settings/profile hashes are persisted on `instances` (migration v10); a running agent whose launch
  state cannot be confirmed shows `Applied state unknown` and `Restart required`, never `Applied`.
- The coordinator reconciles persisted `running`/`starting` rows with the runner at startup and
  every 15 seconds. Out-of-band stops become `stopped`/`error`; a restart that finds a stopped agent
  persists `stopped` before showing `Agent is not running; settings apply on next start.`; a status
  transport failure leaves the last known state unchanged. This prevents stale `Restart required`
  markers after a deployment or coordinator restart.
- A fresh start or reconnect only returns its endpoint after opencode answers `GET /agent` (bounded
  poll, 30 s). A container that is running but not HTTP-ready is therefore never handed to chat; if
  the deadline expires the API returns `503` `agent_starting` with `Retry-After: 5` instead of a raw
  `fetch failed`.
- Human-only JSON API under `/api/projects/:projectId/apps/:appKey/git`:
  `GET /status`, `POST /fetch`, `/update`, `/push`, `/commit`, `/branches/switch`. Mutations are
  JSON-only and require the operator session; agent principals receive `403`.
- Status shows the current branch or detached HEAD, unborn branches, upstream ahead/behind, clean/
  dirty state, staged/unstaged/untracked/conflicted files, local branches, remotes, the last commit,
  in-progress operations, and commit-identity readiness.
- Actions: fetch all remotes; fast-forward update (`pull --ff-only`); switch a local branch; commit
  all tracked, unstaged, and untracked changes with a message; push (setting an upstream when absent
  and `origin` exists).
- The application directory must be the repository root and inside the workspace. In B1 the
  coordinator delegates every operation to the runner (`POST /v1/apps/:appId/git`); the runner
  validates the fixed operation set and executes it in a one-shot container from the app image
  (uid 1000, the app directory rw, and the application's managed credential directory from the
  mounts root read-only at `/run/hanse/git/app`; `--network none` for local operations and the app
  network for fetch/update/push/test). Repository hooks, fsmonitor, SSH
  commands, ext protocols, and credential helpers therefore never run in the coordinator.
- Git identity (`git.user.name`/`git.user.email`) and per-scope SSH/HTTPS credentials are configured
  in Settings -> Git and materialized into the application HOME; see
  [`docs/design/git-credentials.md`](design/git-credentials.md). Fetch/push use the effective
  credential, not a runner environment variable.
- Adding an application from a remote (`remote` on the project page or the master `add_app` tool)
  clones synchronously with the target project's effective `global` + `project` git credential
  (never `app` scope). The coordinator writes the credential into a short-lived `0700` directory
  under its temp root, uses the same SSH wrapper/HTTPS askpass, host allowlist, and child-env
  allowlist as fetch/push, and removes the directory in `finally`; stale `hanse-git-clone-*`
  directories are swept at startup (skipping registered dirs, other uids, symlinks, and the
  workspace). SSH remotes require an SSH credential (clear failure otherwise), HTTPS remotes use the
  token when configured and otherwise clone publicly, and `git://` is unchanged. Every branch uses
  the git env allowlist with an empty `HOME` and never spreads `process.env`; plain clones write no
  credential files. Remotes with `?`/`#` are rejected. Clone stderr is sanitized on both branches
  (secrets, userinfo, and control characters removed, capped at 300 characters) and surfaced in the
  `clone_failed` message.
- `POST /api/projects/:projectId/apps/:appKey/git/test` tests **draft** SSH/HTTPS values in the same
  runner one-shot sandbox (`git ls-remote`) without saving settings or touching the managed directory.
  It is app-page-only, supports an optional remote (defaults to `origin`), and returns ref counts plus
  redacted warnings. A stopped app is `409 not_running`; a container or managed directory that predates
  the feature is `409 restart_required`.

## Agent process lifecycle and status

- Migration v23 (`agent-process-status`) adds the current process fields to `instances`
  (`process_attempt_id`, `process_phase`, `process_started_at`, `process_error_code`,
  `process_error_message`, `process_error_at`, `process_updated_at`) and backfills `process_phase`
  from the coarse state (`running -> ready`, `starting -> requested`, `stopped -> stopped`,
  `failed`/`error` -> `failed`) plus `process_updated_at = updated_at`. `process_phase` is nullable
  and validated by the writer; `process_attempt_id` is `NULL` for legacy rows and is set on the next
  explicit or lazy start. `instances.started_at` keeps its meaning (the last transition to running).
- `agent_run_events` is append-only history: `id` (global autoincrement), `app_id` (FK, cascade),
  `attempt_id`, positive `seq`, normalized `state`, nullable `phase`, `source`
  (`operator|runtime|reconciler|system`), bounded `reason`/`error_code` (200) and `message` (2000),
  and `created_at`. `(app_id, attempt_id, seq)` is unique; `(app_id, id DESC)` serves history reads;
  `created_at` serves the 30-day prune.
- `InstanceManager.#transitionProcess` is the single process writer. It never acquires the per-app
  lock; every caller holds it. One transaction upserts the `instances` row (process fields plus the
  existing runtime identity/lifecycle columns and COALESCE/`started_at` semantics), inserts the
  history row, and allocates `seq = MAX(seq)+1` for the attempt. It validates the phase/state
  pairing, normalizes legacy `failed -> error`, and sanitizes the message before storage. After
  commit it queues the existing runtime observation and emits the process event to the module-level
  bus.
- `#launches: Map<string, Promise<string>>` is the launch/idempotency boundary and resolves the
  endpoint. `ensure`, `beginRestart`, `restartIfRunning`, and `rollbackImage` register the promise
  synchronously before their locks/202; `#restartLocked` does not register. A duplicate start returns
  the in-flight promise; a restart during a start chains after it; a start during a restart joins it.
- Attempt boundary: an explicit start, an explicit restart of a running/starting app, and a lazy
  start each create an attempt; a reconnect does not (it is visible), a plain or deletion stop closes
  the current attempt, restart of a stopped app is a no-op with no attempt, and an out-of-band restart
  creates a runtime-keyed attempt. A pre-attempt refusal (deletion pending, deployment lock, state
  collision) writes no attempt; an image-preflight failure does.
- Write order: after the cheap guards and the runtime status probe, before the image preflight and
  heavy preparation, the destructive branch upserts `starting`/`requested` with a new attempt id and
  clears the current error. It then writes `preparing`, `creating`, `waiting_ready`, and, only after
  the readiness probe succeeds, `running`/`ready` with `instances.started_at = now`. A failure from
  that point writes `error`/`failed` with a sanitized code and rethrows the original error for the
  existing HTTP mapping.
- Reconnect: when the persisted state is not `running`, the manager writes
  `starting`/`waiting_ready` before token reconciliation and readiness; success writes
  `running`/`ready` and clears the error, and a token/readiness failure writes `error`/`failed` with
  `token_reconcile_failed` or `readiness_timeout`. No new attempt is created.
- Restart is one attempt: `requested -> stopping -> preparing -> creating -> waiting_ready -> ready`.
  The stop half uses `terminal=false`, so it writes `stopping` but suppresses the generic terminal
  `stopped` write, its event, coarse-state change, and observation. A restart stop failure writes
  `error`/`runtime_unavailable`; `#handleRestartFailure` treats the same attempt/state/code as a
  no-op and does not append a second event.
- Plain operator and deletion stops write `stopping` before `runtime.delete`; a successful terminal
  stop writes `stopped` and clears the current error (history keeps the error event). A delete
  failure re-probes the runtime once: an observed stopped/absent container (for example a timeout
  after Docker stopped it) finishes as a successful stop, while an unconfirmed or still-live
  failure writes `error`/`runtime_unavailable`.
- Reconciler authority: the attempt owner or a successful readiness probe is the only writer of
  `ready`. The 15 s reconciler never promotes `error` or an ownerless `starting` from Docker state
  alone; it runs a bounded readiness probe first. A propagated `error` is sticky. A stale ownerless
  `starting` becomes `error`/`interrupted` only after the probe fails and `process_updated_at` is at
  least 90 s old, or when the runtime is absent; a healthy probe promotes it to `running`/`ready`.
  An out-of-band restart appends a runtime-keyed attempt even when the coarse state stays `running`;
  an out-of-band stop or crash/OOM writes `stopped` or `error` with the observation reason. A status
  transport failure keeps the last known state.
- Current errors clear on a new attempt, a successful reconnect or readiness recovery, and an
  explicit stop; history is append-only. The stable codes are `image_unavailable`,
  `default_image_unavailable`, `token_reconcile_failed`, `skills_materialize_failed`,
  `readiness_timeout`, `runtime_unavailable`, `interrupted`, and `oom_killed`; `external_restart`
  and `out_of_band_stop` are reasons, not codes. `sanitizeProcessError` keeps the first line, strips
  ANSI and control characters, redacts Bearer/Authorization values, credential-shaped tokens, private-key
  blocks, and caller-supplied secrets, caps at 2,000 characters, and substitutes a generic
  code-keyed message for an unknown internal exception. Redaction happens at write, not at read.
- **OOM detection.** The runner observes Docker `oom` events (not only the 15-second status
  reconciler), because `unless-stopped` usually auto-restarts an OOM-killed container before the
  reconciler can see `State.OOMKilled`. The single status reconciler remains the only process
  writer. In the live (`running`/`starting`) branch it appends a **history-only** event with
  `state`/`phase` unchanged, `source: "runtime"`, `reason`/`errorCode` `oom_killed`, a neutral
  message, and `createdAt` equal to the Docker event time. When the container did not restart, the
  crashed path writes the terminal `error`/`failed` row with `errorCode: "oom_killed"`; a startup
  OOM writes `error`/`failed`/`oom_killed` instead of `interrupted`. One kill produces one OOM row,
  though the existing `external_restart` transition may still be recorded separately.
- History-only OOM rows do not update `instances` and are **not emitted on the process SSE bus**;
  they reach an open page through its `lastEventId` history poll. They use the current attempt id, or
  a bounded synthetic `oom:<at>` attempt id when the event predates the current attempt. Dedupe
  against any `reason='oom_killed'` row within ±60 seconds makes replay and coordinator restarts
  idempotent. All history-only OOM rows are rate-limited to **one per 60 seconds per app** so a crash
  loop cannot consume the 1,000-event budget; a crash loop therefore shows at most one history OOM
  row and one Memory card marker per minute, not every kill. A rate-limited event is a deliberate
  drop, not a late insert.
- Retention: an insert prunes the app to its newest 1,000 events, and every reconciler tick prunes
  rows older than 30 days for every app regardless of state, in batches of 500. Pruning is
  idempotent and does not depend on the app being running.
- `GET /api/apps/:app/runtime` keeps every existing field and adds `process`
  (`attemptId`, `phase`, `startedAt`, `updatedAt`, `error {code,message,at}|null`, `lastEventId`).
  It stays DB-only; `restarting` remains the in-memory manager flag. `GET /api/apps/:app/process`
  returns `{current, events, nextCursor}` with newest-first history, `limit` 1..100 (default 50), a
  positive-integer `before`, and a string or null cursor. Both routes are human-only, require
  `?project`, reject an agent principal with `403`, a missing project with `400`, an unknown app with
  `404`, and a deleting app with `409 deletion_pending`; they never probe the agent runtime.
- `GET /api/apps/:app/process/events` is an always-on process SSE that works while stopped, starting,
  stopping, or in error and does not need the agent endpoint. It sends `stream.ready` (`seq: 0`),
  `process.snapshot` (`seq: 1`, `{current, lastEventId}`), and `process.transition` (`seq: 2+`) in the
  existing `{seq, streamID}` envelope. The route subscribes into a bounded 256-frame buffer before
  reading the one-statement snapshot, then flushes transitions with `id > lastEventId` and filters
  or dedupes every later delivery by id. Global event ids are not per-app contiguous, so no `id+1`
  gap assumption is made. `stream.warning` reports `process_buffer_overflow`,
  `process_snapshot_failed`, or `process_slow_consumer` (over 1 MiB queued), and each warning triggers
  one `/process` refetch. A separate registry allows 4 process streams per app; the fifth gets
  `429 stream_limit`, and the client closes the `EventSource` and falls back to polling with backoff.
  The route is dispatched before the `/api/apps/` chat catch-all; a missing manager still serves the
  DB snapshot. Cookies are required for the SSE since `EventSource` cannot send a bearer header.
- Chat: the process state is authoritative over a transport `503`. Only `agent_stopped` confirms
  stopped; `agent_starting` maps to starting, and `agent_unavailable`/`default_image_unavailable` map
  to their own error presentation instead of the generic stopped shell. `running`, `starting`,
  `stopping`, `stopped`, and `error` render distinct panels; `stopping` is never labelled Starting and
  shows elapsed time. Start/Retry is disabled from server state while `starting`/`stopping`, including
  after a remount; the local `startingAgent` flag is only an immediate double-click guard. A failed
  POST refetches the process view so the persisted error appears, and a legacy error row with no
  message shows the generic no-details text.
- Application page: the ribbon shows runtime state, uptime, derived last transition, settings
  restart notice, and the quick start/restart action. The Agent tab's Stream activity groups
  non-terminal process events by attempt (launch node pinned at the bottom, setup steps behind a
  disclosure, live running as a special state, terminal outcomes represented by the block header
  rather than repeated event rows), loads older pages five attempts at a time (up to five pages/500
  events), and merges live transitions by id without duplicates. The page keeps its 10 s runtime
  poll and subscribes to the existing process SSE while visible; process history is capped at 1,000
  events per app and 30 days.
- Overview: the watch strip and the **Agent processes** block are removed from `/`; the header shows
  the coarse runtime counts and the application page owns process detail. Recent chats are a bounded
  server-side aggregation (running apps only, 10 rows, 30 s cache) with rail-style status/waiting and
  subagents excluded.
- Accepted consequences and limits: the coarse `starting` count and coarse-state readers include
  `stopping` (by design; the new block splits by phase); history is capped at 1,000 events per app and
  30 days with no pre-v23 backfill; there is no container-log streaming, no turn-level error history,
  and no cancellation of an in-flight start; a legacy row without an attempt has no attempt id and a
  null phase until its next event, so the UI falls back to the coarse state; the process SSE is
  best-effort and polling remains the correctness fallback.

## Application memory metrics and consumption diagnostics

- The coordinator samples app containers every 30 seconds through `GET /v1/app-stats`, assigns one
  `sampled_at` timestamp per batch, and inserts every row in one transaction. A replayed batch is
  idempotent (`ON CONFLICT(app_id, sampled_at) DO NOTHING`); a container for an app deleted between
  listing and insert is skipped. The sampler is single-flight, runs without a browser open, and
  never writes process state. A missing or older runner endpoint, transport failure, or `404` means
  "metrics unavailable"; samplers log on transition and back off from 30 seconds to five minutes,
  re-enabling on the first success.
- Raw observations default to seven-day retention (`HANSE_METRICS_RETENTION_HOURS=168`, 1..720) and
  are pruned hourly per table in batches of 500. The charted series is the container working set
  (`max(0, usage - inactive_file)`); raw usage, optional anon/file and extended cgroup breakdown
  (active/inactive file, shmem, kernel stack, slab, socket, faults), cumulative CPU microseconds,
  and PID count are stored for diagnosis. A stopped or never-started app is a gap, never a zero
  series.
- A five-minute `AppProcessSampler` stores bounded process groups from `GET /v1/app-processes` in
  `app_process_samples`; it is single-flight with independent backoff and hourly pruning.
  `ServiceMemorySampler` stores coordinator/runner/IDE stats in `service_memory_samples` every 30
  seconds. `HostMemoryMonitor` persists every successful host poll in `host_memory_samples` with
  optional MemFree/Buffers/Cached/SReclaimable/Shmem breakdown. All four tables use the same
  retention setting and are included in the diagnostics export.
- `GET /api/apps/:app/memory?project=<projectId>&window=24h&bucket=30m` is human-only, requires
  `?project`, returns `cache-control: no-store`, and uses the same `400`/`403`/`404`/`409` semantics
  as `/process` (agent principal, missing project, unknown app, deleting app). `window` is
  `6h`/`24h`/`72h` (default `24h`); `bucket` is `10m`/`30m` (default `30m`), and `10m` with `72h` is
  `400`. The window starts on a bucket boundary and ends at "now", so the current bucket may be
  partial. Buckets with no samples are omitted. `summary.currentBytes`/`limitBytes` come from the
  latest sample inside the window, `summary.lastSampleAt` is the latest sample overall, and
  `events` lists `oom_killed` rows from `agent_run_events` in the window.
- `hanse metrics export --window <Nh|Nd> [--state-home <p>] [--db <p>]` streams NDJSON from a
  read-only database connection (`meta`, `app`, `app_sample`, `app_process_sample`, `host_sample`,
  `service_sample`, `oom_event`). It defaults to `7d`, accepts up to 30 days, and includes no
  credentials, environment, command arguments, or host paths.

## SSH host access

- Global operator-defined hosts live in `ssh_hosts` with an AES-256-GCM-sealed private key in
  `ssh_host_credentials`; the private key is never materialized into the app container, its HOME,
  the runtime spec, `OPENCODE_CONFIG_CONTENT`, logs, or tool results.
- Access is strictly per application through `app_ssh_hosts` (no project inheritance). The app token
  selects the app; every call re-checks the allowlist. Hosts are added on the `/ssh` page with a
  write-only key, a Test connection (which pins the host key after successful authentication), and
  an optional "ask for approval" switch.
- The `hanse` MCP server exposes `ssh_list_hosts`, `ssh_exec`, `ssh_upload`, and `ssh_download`.
  Commands are arbitrary and non-interactive; upload/download use SFTP with a 50 MiB cap, a 300 s
  transfer deadline, local dirfd-relative path confinement, remote `remote_root`/`realpath`
  checks, and atomic writes.
- Limits per `(app, host)`: 120 operations (`exec`/`upload`/`download`) per rolling hour, counted
  from `ssh_audit`; one in-flight operation per host and four globally (`ssh_busy` after a 5 s
  wait). Approval waits do not consume an operation slot. The tool descriptions state the hourly
  cap and tell the agent to batch related commands/files into one call instead of many small ones;
  going over the cap returns `ssh_rate_limited`.
- `require_approval` hosts need an idle-based `(app, host)` grant (30 min idle, 8 h absolute). The
  first request appears as an app-scoped card in the chat workspace, which polls the approval API
  every 5 s; the operator can approve or reject there or on `/ssh`. Pending approvals expire after
  5 minutes; a tool waits 30 s, then returns `ssh_approval_pending`.
- Host keys are pinned automatically on the first authenticated connection (TOFU); a mismatch fails
  closed, records `host_key_mismatch_at`, and requires an explicit Test + re-pin. The pending
  observation lasts 10 minutes. Changing `address`/`port` clears the pin.
- Every operation is audited in `ssh_audit` (pre-insert, `finally`, orphan `interrupted` on startup);
  host CRUD, test, re-pin, grant revocation, and approval decisions are audited too. Audit rows
  survive host/app deletion.
- Human-only API/UI: `/ssh`, `/api/ssh/hosts`, `/api/ssh/approvals/count`,
  `/api/projects/:projectId/apps/:appKey/ssh`, `.../grants/:id/revoke`,
  `/api/apps/:app/ssh/approvals`, `.../decision`, and `/api/apps/:app/ssh/audit`; agent tokens get
  `403`. The only agent-facing route remains `/internal/mcp`.
- The `hanse` MCP entry carries `timeout: 600000`; existing agents must be restarted (no image
  rebuild) to see the tools and the timeout.
- Migration v8 (`setting_secrets`, drop legacy `secrets`) and migration v9 (SSH tables) apply in
  order; migrations v10 (applied settings/profile state), v11 (deletion markers), v12 (skills),
  v13 (skill bundles), v14 (session-bound handoffs, reply routing, and handoff policy), and v15
  (chat drafts, session state, and pending sends) and v16 (file-only attachments and deliveries)
  follow. The current schema versions are `[1..34]` (v17 adds handoff message-id lookup indexes;
  v18 adds agent image validity; v19 adds the global custom model provider registry; v20 adds the
  process-rule hash, runtime epoch/exit fields, and the session resume/notice tables; v21 adds
  `agent_media` for agent-published chat images; v22 adds the handoff-thread header fields, ordered
  `handoff_messages` columns, triggers, and indexes; v23 adds the `instances.process_*` current
  fields and the durable `agent_run_events` history; v24 adds arbitrary `skill_files`, external
  skill-source tables, fork provenance, and `instances.applied_skills_hash`; v25 adds the durable
  `deploy_state` drain row and `restart_claims`; v26 adds the durable Telegram notification outbox,
  watermarks, and channel state; v27 adds `apps.last_agent_activity_at` and
  `instances.applied_launch_hash` with the handoff activity backfill and the
  `handoffs(from_app_id, state)` index; v28 adds the `handoff_grants` table, the
  `handoffs.target_project_id` and `handoffs.grant_id` snapshot columns, and the target-project
  indexes; v29 adds `app_memory_samples` for 30-second container memory samples, a composite
  `(app_id, sampled_at)` primary key, and a `sampled_at` index for hourly pruning; v30 adds
  `agent_media.kind` and `agent_media.tool`; v31 adds declarative package build records,
  artifacts, and image identity fields; v32 adds the `host_memory` notification kind; v33 adds
  nullable diagnostic columns to `app_memory_samples` and the `app_process_samples`,
  `host_memory_samples`, and `service_memory_samples` tables; v34 adds `local_plugin_tokens`,
  `local_targets`, and `local_drafts` for local OpenCode plugin tokens, registered targets, and
  text drafts).
- Live on `deployment-host` (`sha-e2d89a2`): a temporary SSH target pinned and authenticated, an approval was
  approved, `echo QA_OK` and a 65 s `sleep` succeeded, upload/download round-tripped, a real
  `opencode` turn called `hanse_ssh_exec` and received the result after 65 s, and audit rows survived
  host deletion.

## Agents and chat

- `opencode` (`opencode-ai@1.19.3`) is installed in the agent and IDE images.
- The coordinator asks the runner to **ensure one app container per (project, app)** lazily on first
  chat use. The runner creates the container, app network, app/agents bind mounts, and coordinator
  network alias. `opencode serve` listens on `0.0.0.0:4100` inside the app container, with isolated
  `XDG_*`, `OPENCODE_DB`, and `TMPDIR` under
  `/data/agents/<projectId>/<appKey>/{home,data,state,config,cache,tmp,mise}`. The app `auth.json`
  and opencode password live in that per-app state; model access works (verified with `deepseek`).
  The container is created with Docker `HostConfig.Init`, so a container init process is PID 1 and
  reaps orphaned children; `opencode serve` runs as its child. The `hanse`/`hanse_web` MCP bridges
  bound their in-flight queues and request time, and the coordinator's TTL-only caches are
  size-bounded, so a long-lived app does not grow them without limit.
- Every managed instance also loads the image-baked OMO baseline
  (`oh-my-openagent@5.1.35`, `/opt/hanse/omo`) through `HANSE_OMO_PLUGIN`. The coordinator writes a
  per-app profile at `<app-home>/.omo/omo.jsonc` and pins OMO agents/categories to
  `deepseek/deepseek-flash`. Per-project/per-app MCP and plugin inheritance is not implemented yet.
- The opencode process receives a non-interactive shell environment that every child tool inherits:
  `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `GIT_EDITOR=:`, `GIT_SEQUENCE_EDITOR=:`,
  `GIT_MERGE_AUTOEDIT=no`, `GIT_PAGER=cat`, `PAGER=cat`, `EDITOR=:`, `VISUAL=''`,
  `DEBIAN_FRONTEND=noninteractive`, `npm_config_yes=true`, `PIP_NO_INPUT=1`, and
  `YARN_ENABLE_IMMUTABLE_INSTALLS=false`. The baked `omo/omo.jsonc` keeps plugin keys such as
  `disabled_hooks` inside `[opencode]` (the unified OMO schema rejects them at the root and runs a
  config migration on every start) and disables OMO's `non-interactive-env` hook: that hook
  prepends an `export ...;` prefix to git commands, the prefix persists in tool-call history, and
  the model then copies it onto unrelated commands. `CI` is not set globally because it changes
  test/build behavior beyond non-interactive prompts.
- The `bash` tool defaults to a five-minute timeout through
  `OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS=300000` in every instance env (opencode's own
  variable; unset/invalid falls back to 120000 ms). An explicit per-call `timeout` overrides it.
  Long or detached work must be capped in the shell (for example
  `nohup timeout 3600 <command> ><log> 2>&1 &`) and its log polled, never left unbounded.
- Every managed instance also gets the codegraph MCP server
  (`@colbymchenry/codegraph@1.6.2`, `/opt/hanse/codegraph`) through `HANSE_CODEGRAPH_BIN`. The
  application must be indexed with `codegraph init` (creates `.codegraph/`) before graph queries
  return data.
- Every managed instance gets a coordinator-owned rules file at
  `<app state>/hanse/agent-process-rules.md`, appended to `OPENCODE_CONFIG_CONTENT.instructions`.
  It carries the global coding guidelines (skill/MCP selection, task planning, simplicity, surgical
  edits, verification) followed by process-safety rules (never signal/kill the opencode server or
  its process group; inspect it only through a disposable separate instance) and chat rendering. A
  sidecar `agent-process-rules.applied.md` plus `instances.applied_rule_hash` preserve the content
  actually applied by the last explicit start; a missing/mismatched sidecar restores the current
  rules and keeps the app `Restart required`. The file is agent-writable and the instruction is a
  guardrail, not a sandbox.
- Every managed instance gets the project manifest's `shared` docs (resolved relative to the project
  root, or absolute inside the workspace, and copied into `<app state>/hanse/instructions/`), then
  the application contract (`app.yaml.contract`, default `AGENTS.md`, resolved inside the app
  directory), then the coordinator-owned rules, in `OPENCODE_CONFIG_CONTENT.instructions`. Missing or
  escaping paths are skipped. opencode deduplicates these paths, so an explicitly injected
  `AGENTS.md` is not loaded twice by native discovery.
- The permission overlay adds deny-only `bash` patterns for `pkill *opencode*`,
  `killall *opencode*`, and `kill` against PID 1/the process group (including `kill 0`); there is
  no broad `kill *` deny and no `bash` catch-all. `ATTACHMENTS_POLICY_VERSION` is 3. `/agent`
  verification requires every non-hidden agent, including subagents, to resolve all probes to
  `deny`; warnings are visible through the existing policy path but are warning-only. Wrappers,
  scripts, app-owned config/plugins, v1 `always` approvals, and v2 saved allows can widen the final
  ruleset.
- The coordinator records the runtime epoch (`started_at`, `restart_count`) and the last exit/OOM/
  stop-intent fields on `instances`. A busy/retry session is tracked in `session_resume`; terminal
  idle/error is confirmed after 5 s with `GET /session/status` and a live runtime status probe.
  Completed tails clear the marker; an unfinished tail with a changed/failed epoch is preserved as
  shutdown-induced. Detection never starts an app.
- Process interruptions are persisted in `session_notices` (latest 50 per session, deduped by
  epoch/cycle) and rendered inside the ordinary chat log as full-width break rows interleaved by
  timestamp with messages. `GET /api/apps/:app/sessions/:sid/notices?limit=&before=` is DB-only and
  works while the app is stopped; `notice.created` is an app-SSE frame. Operator restart/stop,
  external restart/stop, deployment, crashes, and child aborts are distinguished; a completed tail
  produces no interruption notice.
- Auto-resume applies only to top-level sessions with an interrupted busy/retry cycle, an
  unfinished tail, no newer user turn, and a 30-minute TTL. It requires an already-running/ready
  runtime, never calls `ensure`, and makes one automatic attempt (with one provably-not-sent
  dispatch retry). It sends one synthetic continuation prompt with
  `metadata.hanse="agent-resume"`; the client hides that part and shows a `resume_started` notice.
  There is no manual Resume route and no child auto-resume. A stopped app is never auto-started;
  the operator starts it and sends a normal message. Lease expiry first re-checks the session tail:
  a finished resumed turn settles as `completed` (`resume_completed`) and a newer user turn as
  `superseded`; only a genuinely unconfirmed outcome leaves an `ambiguous` notice, shown as
  "Agent resume unconfirmed". The client shows the persisted state.
- Chat read routes (`/sessions`, `/messages`, app SSE, `/prompts`, `/saved-permissions`, `/todo`,
  `/context`) never start a stopped app. They return `503 {error:"agent is stopped",
  code:"agent_stopped"}` when no attached endpoint exists; the client renders a stopped shell with
  notices and an explicit Start action, and keeps a cached feed on reload. Sending a message and the
  explicit Start action remain the only starters.
- Stage 0030 is deployed to `<deployment-host>` as `25e5c81`; readiness reported schema version
  20, migration 18 -> 20, restored running apps, and a passed disposable process-protection smoke.
- Our chat UI (`/chat?app=<appKey>&project=<projectId>`) lists/filters sessions, streams assistant
  text and running tool output, renders tool calls (output/error/previews), reasoning,
  syntax-highlighted `edit`/`apply_patch` diffs, `write` content, and completed `read` output
  (parsed path, line numbers, code, and status footer), GFM pipe tables, and OMO system cards, and
  sends prompts optimistically. Built-in coordinator tools are rendered from their JSON results:
  normalized `hanse_*` names and glyphs, SSH exec (host, command, exit code, stdout/stderr),
  transfers, host lists, handoff requests/status/replies, skill lists/mutations, previews, managed
  web search/fetch, and master tools; unknown JSON falls back to pretty-printed JSON instead of a
  raw one-line string. Handoff-dispatcher messages are annotated by the coordinator
  (`info.hanse.handoff`) and render as a sender-agent card with the request/reply body as safe
  Markdown; they are excluded from the operator queue. One-shot card DOM, metadata, projection,
  prompts, lifecycle, dispatch, and reply remain unchanged.
  Thread rows project additively: the live resolver checks `handoff_messages.delivery_message_id`
  first, history uses `delivery_session_id` plus the page ids with thread-first precedence, and the
  `HandoffCard` thread variant adds a `Thread` badge, author, kind, `#<seq>`, route, reply-only
  outcome, and an accessible group label with no operator-note block. History carries the DB body;
  live frames omit it and the client extracts the display body from the thread envelope only when
  the first non-empty line is a thread marker. Thread identity always comes from server metadata.
  A target-session question guard auto-rejects `question.asked` v1/v2 (including target subagents)
  only for an `in_progress` thread target root, with source-first precedence, dedupe, fail-open root
  resolution, and swallowed 404/409 races. `streamAppEvents` and `/api/apps/:app/prompts` hide those
  target-root questions when a dispatcher is present, and thread start/follow-up prompts carry the
  target-only question-ban line. `.handoff-card[data-mode="thread"]` styles use existing tokens.
  Deferred: thread-management UI/routes, operator-created threads, target-initiated messages,
  thread attachments, worktree isolation, session reuse, and per-thread agents. Diff highlighting is lazy and open-only: a checked-in
  PrismJS 1.30.0 bundle runs in a module Web Worker with a 250 ms per-stream budget, 8/64 KiB
  language-aware stream caps, a 120k-node page budget, and plain fallback. Diffs are capped at
  64 KiB per file / 128 KiB total / 50 files / 2,000 rendered lines; highlighting is hunk-local and
  does not see code before a hunk. The optional `project` query is additive and disambiguates
  duplicate app keys. API:
  `GET/POST /api/apps/:app/sessions`, `DELETE /api/apps/:app/sessions/:sid`,
  `GET/POST /api/apps/:app/sessions/:sid/messages`,
  `GET .../sessions/:sid/notices`, `GET/PUT .../sessions/:sid/draft`,
  `POST .../sessions/:sid/touch`, `POST .../sessions/:sid/delete-if-empty`,
  `POST .../sessions/:sid/pending/:pid/retry`, `DELETE .../sessions/:sid/pending/:pid`,
  `POST /api/apps/:app/attachments`, and `GET/PATCH/DELETE /api/apps/:app/attachments/:id`;
  all accept `?project=<projectId>`.
  `GET /api/apps/:app/sessions` also returns an additive per-session
  `status: {type}` (`idle | busy | retry`). The field is omitted when the bounded (1.5 s)
  `/session/status` read fails or the upstream type is unrecognized; only `type` is exposed, and an
  absent upstream entry means `idle`.
  `GET .../messages` accepts optional `limit` (1..200) and `before` (an opaque upstream cursor);
  with `limit` it returns `{messages, nextCursor}` and the chat opens a 30-message tail. Without
  `limit` the legacy `{messages}` full-history response is unchanged.
  `POST .../messages?async=1` accepts `{text?, attachments?}` and returns
  `202 {accepted, messageID, sessionID, warnings?}` without waiting for the turn. The blocking route
  returns `200 {messageID, userMessageID, info, parts}` (assistant `messageID` + generated user
  `userMessageID`), with projected parts under 8 MiB or `{messageID, userMessageID, info:null,
  truncated:true}` on overflow. Async text is capped at 32 KiB; an older upstream without
  `prompt_async` returns `502 async_unavailable`, and the blocking route remains available.
- The chat transcript is bounded: every loaded message stays in the store, but the thread renders
  only a contiguous window with two viewport heights of overscan above and below the visible area.
  Row heights are measured and cached in memory per session; gap-aware top/bottom spacers reproduce
  the full scroll height, and a DOM-first key anchor plus a bounded focus keep-alive preserve the
  scroll position and focus across window shifts and prepends. Windowing activates only above 60
  items or eight measured viewports, after the initial scroll restore, so ordinary sessions render
  every row with no spacers. Collapsed work-group, tool, reasoning, and file/subtask bodies are not
  mounted; opening mounts them, collapsing unmounts them, and open state is remembered per session
  while a row leaves and re-enters the window and across session switches (in memory; a hard reload
  starts empty). The loaded message count is exposed as `data-chat-loaded-count`, separate from the
  item count (`data-chat-item-count`) and the rendered row count. Accepted limitations: browser
  find-in-page and print see only mounted rows; full keyboard tab traversal does not reach unmounted
  history; and a focused control stays mounted until focus leaves the bounded keep-alive range,
  after which focus moves to the scroll container (focus is retained, traversal parity is not).
- The sessions rail (17rem wide, 25.5rem at >= 1536px viewports) groups `opencode` subagent
  sessions by their authoritative `parentID` under the parent row, built client-side from the
  unchanged flat session list. Children are reached with a disclosure chevron (collapsed by
  default, multi-level nesting) and the active session's ancestor branch is expanded automatically,
  including `?session=<child>` deep links. A
  collapsed parent shows one aggregate waiting count over its own and its descendants' sessions;
  children keep their own counts. Deleting a parent removes the whole subtree and clears Hanse
  session-scoped chat state (drafts, attachments, deliveries, pending sends, `session_state`, and
  the session folder) for its descendants, best effort under opencode's 100-session window. Titles
  wrap to two lines and the rail no longer shows the short session id.
  The rail also shows a live per-session agent status from the list snapshot plus the existing app
  SSE: `Working` for `busy`, `Retrying` for `retry`, and nothing for `idle`/unknown. An idle (or
  statusless) session with active `busy`/`retry` descendants instead shows
  `Subagent: <first subagent title> +N` (N = the other active subagents, omitted when zero), derived
  client-side from the same session tree and live status map. The waiting badge always wins over the
  status, and a row's own `busy`/`retry` still outranks a subagent label. A stream gap or reconnect
  clears and refetches the status map, and the active row is reconciled from the `/turn` snapshot.
  Session lifecycle (list membership) is not realtime in this stage: child sessions appear on the
  existing refresh triggers (boot, focus, visibility, selection, send, idle/reconnect, and a process
  transition back to `running`), plus a throttled `/sessions` refetch (about 5 s) when a
  `session.status` event names a session the client does not know yet, so a fresh child can surface
  its live status. The per-session agent status above is live via SSE.
- Session switching is optimistic and cancelable: the rail, title, URL, and message skeleton switch
  immediately, the previous draft is flushed in the background, the in-flight message/history read is
  aborted, and a selection generation makes the last click win. The thread mutes its current content
  and shows one explicit spinner while a session's messages load (including first-session discovery),
  and a still-fresh cached session list is canonicalized on a client-side remount even when the URL
  carries no `session`. `GET /sessions`, `GET /messages`,
  `GET .../todo`, `/prompts`, `/saved-permissions`, and `/context` attach to an already running agent
  through `endpointFor` and never start a stopped one; a missing endpoint returns `agent_stopped`
  and the client shows the persisted notices plus a Start shell.
- The chat composer has one slash-command palette (`/` at the start or the `Commands` button). It
  merges opencode's v1 `GET /command` catalog with six Hanse actions; custom
  `.opencode/command(s)`, JSON commands, MCP prompts, and skills appear automatically.
  `GET /api/apps/:app/commands` returns display metadata only (never `template`): name, description,
  origin, hints, agent/model/subtask, a `none|present|unknown` shell flag, and availability.
  `POST /api/apps/:app/sessions/:sid/commands` forwards the exact name and raw argument string to
  `POST /session/:sid/command`, requires `confirmShell` for `present`/`unknown` (including blocks
  injected through arguments), and returns `202 {accepted, sessionID, name, messageID}` after a
  750 ms early-failure window; output arrives over the app SSE and post-dispatch failures are
  `command_failed`/unknown. Hanse actions are `/new`, `/help`, `/editor` (`/ide`), `/compact`,
  `/diff`, and `/restart`; `/model` and `/stop` are deferred and 25 TUI-local commands are skipped.
  `/diff` opens the application page `Changes` in a new tab (worktree-wide, not session-scoped);
  `/editor` and `/diff` are disabled for the master. Both routes are human-only; POST is JSON-only
  and rejects a cross-site `Origin`; GET degrades to Hanse-only while the app is stopped or the
  runtime is unconfigured. Hanse never expands templates, parses arguments, or executes shell blocks.
- Context usage is tracked server-side per running application by a background monitor that
  subscribes to opencode's `/event` stream and keeps per-session prompt tokens, model, status, and
  compaction state in memory (no DB row). Usage is `tokens.input + cache.read + cache.write` from the
  latest non-summary assistant step (`step-finish` authoritative, finished `message.updated`
  fallback). `GET /api/apps/:app/sessions/:sid/context` returns the context snapshot;
  `POST /api/apps/:app/sessions/:sid/compact` starts opencode 1.19.3 `summarize` with the last-used
  session model (effective `llm.model` only when hydration finds no assistant usage) and
  `auto:false`, returning `202`. Both routes are human-only. A missing model limit degrades to a
  token count. Auto-compaction is off by default, 80% when enabled, idle-only, top-level-only, with
  hysteresis, an ineffective latch, and a failure cooldown. opencode's built-in overflow compaction
  remains enabled. The context rail has the usage meter, auto-compaction state, and `Compact now`;
  the thread header shows only the session title and id, with no counters or statuses; the stream
  state is exposed as `data-chat-stream` on the chat shell. The coordinator keeps one extra opencode
  SSE connection per running app. After each
  `step-finish` the monitor fans the refreshed snapshot out to open browser streams as a
  `context.updated` frame, so the meter moves during a busy turn without an extra request per step;
  the HTTP snapshot remains the initial/fallback source.
  Sessions are hydrated lazily, and a coordinator restart resumes monitors for still-running
  instances.
- The app-level SSE (`GET /api/apps/:app/events`) carries typed frames
  (`stream.ready`, `message.updated`, `message.part.updated`, `message.part.delta`,
  `message.part.omitted`, `session.status`, `session.error`, `session.compacted`,
  `context.updated`, `session.activity`, `todo.updated`, `notice.created`, question/permission
  events, `stream.warning`) enveloped with `seq` and `streamID`. `stream.ready` starts at `seq: 0`;
  the client drops `seq <= lastSeq` per stream, hydrates on a new `streamID`, and schedules one
  reconcile on a gap or `frame_too_large`/`invalid_json`/`delta_too_large` warning. Caps: 8 MiB app
  SSE frame, 256 KiB typed event, 64 KiB delta/text snapshot/tool output/patch, 64 KiB per-file
  diff/write content/patch input, 128 KiB total diff per part, 50 file records, 1 KiB per path /
  16 KiB total paths, 8 KiB `truncated.fields`, and an 8 MiB `GET /messages` response
  (`502 messages_too_large` over cap; the client keeps its last feed and shows the too-large notice).
  `truncated.limit` distinguishes per-file/total/content/patch/output/files cuts.
- The feed is patched through keyed message/part nodes with one `requestAnimationFrame` flush:
  markdown re-renders at most every 50 ms while streaming (and once on seal/idle), running tool output
  at most every 100 ms (and once on completion), and the feed is never replaced on a token. Snapshot
  hydration seals completed messages, leaves only the last uncompleted assistant's text/reasoning
  unsealed, merges optimistic rows by server ID, and preserves open tool disclosures and scroll.
  The client loads a 30-message tail on open and prepends 30-message older pages when the thread is
  scrolled near the top; the scroll anchor is preserved and prepends never show the "New messages"
  affordance. Tail hydration merges by message ID and keeps loaded history; a provably disjoint tail
  (more than a page missed while disconnected) resets to a contiguous window. An older-page failure
  is terminal per kind (bad cursor, missing session, oversize) or retryable on the next top-scroll.
- An in-feed generation row (`[data-chat-generating]`) mirrors the authoritative turn label
  (`Sending`, `Delivery unknown`, `Thinking`, `Working`, `Running <tool>`, `Retrying`,
  `Ready · N queued`) and elapsed time inside the conversation. It is the polite live region for
  turn-phase changes and honors `prefers-reduced-motion`; when the queue is non-empty its `N queued`
  suffix is a text-only button that opens the queue modal. The thread meta strip carries only the
  session title/id. `Waiting for you` stays in the prompt dock and creates no feed row.
- Send/queue behavior: a submitted prompt appears immediately as an optimistic operator row
  (`sending`, then `accepted` after the 202; `queued` while the agent is busy; `unknown` during the
  delivery-unknown grace, with a bounded `sending -> unknown` timeout). A client-only row never enters
  the server queue or its count. `GET /api/apps/:app/sessions/:sid/turn` (human-only, non-starting)
  returns the server-computed `{status, turnContinues, runningPromptID, activePromptID,
  queuedPromptIDs, queuedTruncated, settling, revision}` from the projected history tail and the
  upstream `/session/status` map; the SPA hydrates it on open, ready, reconnect/gap, visibility, every
  status transition, send acceptance, the idle reconcile, and dialog open. The queue strip is removed:
  an idle head is included in the count, a running prompt is excluded, and the count opens the queue
  modal (`N+` when truncated). The active labels append `· N queued` using that display count.
- Status is derived from the server turn snapshot plus the latest unsealed part: `Sending`,
  `Delivery unknown`, `Thinking`, `Working`, `Running <tool>`, `Retrying`, and `Ready · N queued`
  (an idle turn with queued work); a bare `Ready` is never rendered in the row. An idle session with
  active `busy`/`retry` descendant sessions shows `Subagent: <first subagent title> +N` (N = the
  other active subagents, omitted when zero) in the in-feed generation row; it is a client-only
  derivation from the session tree and the live status map, with no API or
  wire-status change, and `Waiting for you`/waiting still wins. Elapsed time freezes while waiting
  and resets on idle. Inline questions in the feed gate the composer and show `Waiting for you`; the
  per-session counts include them. `Paused` stays in the connection chip.
- Upstream `session.error` is projected with a 2000-char first-line message (stack traces are
  dropped) and deduplicated per attempt (`session.status: busy` resets the dedupe). The client inserts
  an `Agent error` card into the feed, marks the active and queued prompts `Failed`, drops them from
  the queue, releases the composer, and settles the session to idle, so a failed turn never looks
  hung. A `MessageAbortedError` during an intentional Stop is the exception: it settles as `Stopped.`
  without the error card/toast, failed prompts, or queue drop (0025).
- The chat workspace renders GFM pipe tables (alignment, escaped pipes/code spans, 16-column and
  200-row caps, no raw HTML), one-line tool previews, a `todowrite` checklist, streamed bash output
  with a 64 KiB live-tail window and truncation notice, and collapsed `Thinking` reasoning. OMO
  internal/synthetic messages are classified client-side into system cards (markers and
  `<system-reminder>` tags hidden, long results collapsed) and are excluded from the queue; no
  server OMO field or persistence is added.
- The transcript collapses each contiguous reasoning/tool cycle into a collapsed `Working` group
  with tool-call and thought counters. Visible assistant messages (text, image/file parts,
  subtasks), operator and OMO/handoff messages, inline questions, and interruption rows end the
  group; groups continue across assistant messages that finish with `tool-calls`.
- Layout: at `>=1024` the feed and composer share one centered content box sized
  `min(100%, max(60ch, 75%))` with a `96rem` cap (about 75%, floor-driven ~87% at 1440, and 75% at
  1920); below 1024 both are 100%. The feed/composer share horizontal padding, tables/tool bodies use
  the full feed width, and assistant prose stays near a 68ch reading measure. There is no horizontal
  page overflow at 390.
- Mobile chat polish (0025): the chat page alone sets `interactive-widget=resizes-content`; a
  `visualViewport` inset drives `--chat-keyboard-inset` on the chat shell, and a scale guard avoids
  treating pinch zoom as a keyboard. Coarse-pointer textareas use 16px, plain Enter inserts a newline,
  and tapping Send no longer moves focus out of the composer. The primary button is the sole
  `composerAction` renderer: it becomes Stop when the composer is empty and `session.status` is
  `busy`/`retry`, and Send otherwise.
- Stop/interrupt: `POST /api/apps/:app/sessions/:sid/abort?project=<id>` is human-only, resolves the
  running endpoint with `manager.endpointFor` (never `ensure`), and maps not-running/deletion/upstream
  failures to `503`/`409`/`502`. An intentional `MessageAbortedError` is suppressed (no Agent error
  card, toast, failed prompts, or queue drop); prompt docks are cleared/reconciled. The client
  queue-promotion block and its `sessionStorage` mirror are retired: the server turn snapshot plus the
  status-driven row make a phantom `Working` impossible. Status precedence is `abort-settle > sse >
  snapshot`; a late snapshot `busy` after an abort settle does not re-show the row.
- Background stream recovery (0030): hidden-tab SSE errors do not consume the three-strike `Paused`
  budget; returning from hidden/bfcache, or going online, replaces a missing/`CLOSED` source (and a
  `CONNECTING` source after 5 s or any source after 10 s hidden) and hydrates prompts plus the last
  message page. Stale source handlers are detached before the replacement.
- Plan rail: the Plan section and its divider are hidden until the active session renders at least
  one Todo; cached Todos survive a failed refresh (“Not updating”), and the Saved-permissions divider
  follows its section.
- Feed motion and reasoning: near-bottom following uses a 32px threshold and a cancellable rAF ease
  (instant on initial load/session switch and reduced motion); programmatic anchor/instant writes do
  not count as user intent, and history pagination is skipped while a smooth follow is active.
  Reasoning deltas use the server-provided `partType` (an unknown-type early delta is dropped rather
  than rendered as text), and an in-progress reasoning block shows a live elapsed value frozen at
  completion. The request elapsed timer starts only from the assistant `time.created` (activation is
  the fallback), so a page reload never starts it from page-open time.
- Policy diagnostics: `/prompts` filters `policy_unverified:` warnings (verification failure/timeout)
  from the chat banner while keeping real policy findings; the manager logs the stripped diagnostic
  once per start.
- Sessions are created lazily, but eagerly on the first non-empty, non-slash composer input (400 ms
  debounce; no prompt is dispatched), so a text draft survives reload as a real upstream session.
  Migration v15 adds `message_drafts`, `session_state`, and `pending_sends`. The human-only draft
  API is `GET/PUT /api/apps/:app/sessions/:sid/draft`, `POST .../touch`,
  `POST .../delete-if-empty`, `POST .../pending/:pid/retry`, and `DELETE .../pending/:pid`; it
  persists LWW drafts (32 KiB text; 256 KiB HTTP body cap), adds `draft {hasText, attachmentCount,
  emptyDraft, updatedAt}` to `GET /sessions`, and never starts a stopped app for metadata
  operations. A reachable upstream session with no state row is upserted with `has_messages=1` on a
  first PUT/touch; an existing Hanse-created `has_messages=0` row is preserved.
- Clearing the last draft auto-deletes an empty Hanse-created session after a ~1 s debounce; the
  server re-checks `session_state`, draft/pending rows, and a one-message upstream page, and fails
  closed on 5xx/transport. Sessions with history are never auto-deleted. A daily sweep removes
  empty Hanse-created sessions after 7 days of inactivity, using the same fail-closed check and
  never starting a stopped app. `touch` protects an unflushed draft from the sweep.
- Every send creates a durable `pending_sends` row before dispatch and deletes the draft in the
  same transaction under a per-session lock. A 202 is confirmed by the user-message event or a
  bounded 0/2/5/10/20/30 s read schedule; `session.error` (except `MessageAbortedError`) marks every
  `sending` row in that session `unknown`; a final definite 404 becomes `failed`; 5xx/transport
  remains `unknown`. Failed rows offer Restore/Retry, unknown rows offer Retry anyway/Dismiss, and
  only explicit Retry can dispatch a new message (force requires a duplicate-risk confirmation).
  When the context monitor is not connected, one shared per-app `/event` fallback subscription is
  opened before dispatch. The session rail shows `Draft` (or a dot for a session with history).
  A client `session.error` marks only the local unsent acceptance row failed, not server-backed
  queued/active rows.
- File-only attachments (Stage B of plan 0026) live under
  `<HANSE_HOST_MOUNTS>/<sanitize(project)>/<sanitize(appKey)>/attachments/<session>/<id>-<safeName>`
  in runner mode (the legacy `agents` path is used only when no mounts root is configured) and are
  streamed through `POST /api/apps/:app/attachments` (raw body, `Content-Disposition` filename,
  100 MiB/file, 25 MiB image, 5 GiB/app, 2 concurrent, 256 MiB global in-flight). Files are
  sniffed, name-sanitized, committed to `app_attachments`, downloaded with `O_NOFOLLOW` + size
  verification, and removed with the session/app. The model-visible path is
  `/run/hanse/attachments/<session>/<name>` in runner mode (fixed read-only bind, policy trusted
  root) and the host agents path in supervisor mode (weaker: the agent shares the host filesystem).
  Uploads/reconciles are crash-safe: startup settles `uploading`
  rows, `.tmp`/orphan files are swept, and missing files become `missing` and are excluded from
  prompts/quota.
- The chat composer has an attach button, hidden file input, drag/drop, and paste staging; chips show
  progress/retry/remove and a file-only/Auto mode control. Draft GET returns attachments + quota;
  sessions list `draft.attachmentCount`; sends accept `{text?, attachments:[{id,mode?}]}` (empty text
  allowed iff attachments; max 10, 250 MiB), create `attachment_deliveries` in the same transaction
  as the pending row/draft delete, and add a hidden synthetic `attachment-manifest` text part with
  the model-visible path. A pre-existing default title is PATCHed before an attachment send;
  failure is `409 title_required` with no pending/draft mutation, and attachment-first sessions use
  the neutral `Attachment` title.
- Inline media (Stage C): at send time the coordinator resolves the effective model's
  `capabilities.input.{image,video,pdf}` + `capabilities.attachment`; supported image/PDF/video under
  20 MiB is sent as a `FilePart` with a unique `prt_att_<attachmentId>_<deliveryId>`, MIME,
  filename, and `file://` model-visible URL (never base64 in the JSON). Inline mode has 4 attachments
  and a 40 MiB raw-base64 budget; unsupported/unknown/oversize modes fall back to file with
  `attachment_inline_unsupported`/`attachment_capability_unknown`/`attachment_inline_too_large`,
  and a non-blocking `attachment_context_large` advisory. File-only kinds stay file. History and
  the app stream project known file parts to short download URLs and strip every unknown `data:`
  URL; `info.hanse.attachments` carries all deliveries. History reads use 48 MiB page/per-message
  caps, a 192 MiB heap-aware budget (2 s wait, 10 s for interactive page/hydration reads, then
  `503 history_busy`; a 1-message empty check uses a 512 KiB cap), single-message fallback,
  and an 8 MiB projected response. The app SSE frame cap is 32 MiB with a 32 MiB raw/96 MiB heap
  budget and 8 browser streams/app (`429 stream_limit`); internal monitor/fallback streams are a
  separate class, and an active sender's `streamID` is prioritized. The legacy session SSE is
  human-only, projected, and never forwards a `data:` URL. The bundled IDE extension uses
  `?async=1`, a 30-message tail, merges attachments, hides the manifest, renders file-only cards,
  and bounds post-202 reads.
- Agent images (plan 0033): an app agent calls the non-master `show_image` MCP tool with a path
  inside its app directory, `<appRoot>/tmp`, or `<appRoot>/attachments` (a literal `$TMPDIR/`
  prefix is expanded). The coordinator stores a copy under `<appRoot>/agent-media` in migration-v21
  `agent_media` (PNG/JPEG/GIF/WebP, 20 MiB, shared 5 GiB quota), returns a small media id, and
  binds it to the assistant message when the completed tool part is observed live or read from
  history. The live/history projection appends a synthetic `file` part with a human-only
  `GET|HEAD /api/apps/:app/agent-media/:id` download URL; it strips nested tool-attachment
  `data:` URLs and redacts the `show_image` path. Tool attachments are never mirrored
  automatically, and the deprecated legacy session SSE route only strips nested data URLs. Chat
  images (operator and agent) render large in a single column and open in a native-dialog
  lightbox; the `show_image` tool card is a compact action card.
- Agent files (plan 0052): an app agent calls the non-master `send_file` MCP tool with the same path
  roots as `show_image` (`appDir`, `<appRoot>/tmp`, `<appRoot>/attachments`). The coordinator streams
  a copy into the same `<appRoot>/agent-media` store, records the sniffed `kind` and `tool`, returns a
  small media id, and binds it to the assistant message live/history as a synthetic `file` part. Any
  type is accepted up to 500 MiB; files share the 5 GiB per-app quota and are deleted with the
  session, app, or project. A staged copy that never binds is removed after 24 h. Only
  PNG/JPEG/GIF/WebP at or below 20 MiB render inline; every other file (including a larger safe
  image) is a compact card with `content-disposition: attachment`. The download route is the existing
  human-only `GET|HEAD /api/apps/:app/agent-media/:id`; no Range.
- Inline prompt media (plan 0046): a user-turn `file` part whose declared MIME is PNG/JPEG/GIF/WebP
  and whose URL is a strict base64 data URL of 1 byte..20 MiB is projected in history and live to a
  same-origin inline route, so a tool-created subagent prompt image renders as an attachment card
  instead of `No output`. The human-only `GET|HEAD
  /api/apps/:app/sessions/:session/messages/:message/parts/:part/inline?project=<project>` route
  reads one persisted message (48 MiB cap, history read budget), sniffs the decoded bytes, serves
  only the four inline-safe image types with `nosniff` and `private, max-age=3600`, refuses
  delivery-owned parts, and never starts a stopped app. Nothing is copied into `app_attachments` or
  `agent_media`; non-image, oversized, malformed, or id-less parts keep the honest `Inline content
  is not available.`/`No preview` fallback.
- Deletion is human-only (`403` for agent principals), proxies opencode `DELETE /session/:id`, and
  the UI selects the next session or returns to the draft when the active one is removed.
- The chat workspace renders interactive opencode prompts above the composer:
  - **Questions** support one or many questions, options, multi-select, custom answers, review, and
    dismissal. Questions correlated to a `question` tool part render inline at that part (and become
    read-only Q&A cards after completion); uncorrelated questions stay in the dock. Empty answers are
    allowed after an explicit "Send without answering?" confirmation. The custom answer renders as
    an additional option row: focusing or typing in it selects it (clearing the option selection for
    a single-select question), clearing it deselects it, and choosing an option on a single-select
    question clears the custom text so an answer never contains both. Single-select questions in a
    multi-question block auto-advance with focus and one announcement, and answering the last one
    opens Review directly; multi-select does not auto-advance, and a single-question block does not
    auto-submit. Multi-question blocks show a
    horizontally scrollable, truncated tab strip labeled by each question's header (falling back to
    the question text) plus a Review tab, so any step can be jumped to directly; Prev/Next remain
    (Next is the primary action), Send stays on the Review step, and the dock body scrolls to the
    bottom when the active question changes. The header shows the current step counter on the right
    with a progress bar for the same value (full on Review). Custom-answer Enter advances to the next
    step, or submits when the block has one question; answered cards show the question count instead
    of a step counter.
  - **Permissions** show the type, patterns, bounded metadata, and `once`/`always`/`reject` with
    optional feedback. v1 `always` lasts for the app instance until restart; v2 `always` is a durable,
    project-scoped saved permission. A reject also rejects other pending permissions in the same
    session.
  - Prompt sources are v1 and v2 (`source` on every request/reply); v2 replies use the
    session-scoped upstream routes. `tooLarge` requests are dismiss-only.
  - The session **Plan** panel shows opencode's Todo list in the context rail (its scroll area is up
    to 28rem tall), updates on `todo.updated`, and is read-only. It is hidden until the session
    renders its first Todo. v2 saved permissions are listed and revocable in the context rail.
    The context rail's **Application** block shows the project and app as one slash-separated line
    with the runtime status opposite its overline; it has no folder path or shortcuts block. The
    **Last handoff** block shows only the most recently updated handoff and keeps the inbox link, and
    it is hidden entirely when the app has no handoff; the page payload is polled every 5 s so
    handoffs created or answered elsewhere appear without a reload.
  - Requests waiting in other sessions of the same app are flagged per-session in the sessions rail
    (there is no top-bar queue button). Policy warnings from `/prompts` render as a banner/chip;
    `policy_unverified:` verification diagnostics are filtered out (0025).
- API for prompts, Todo, and events (human-only; agent principals get `403`):
  `GET /api/apps/:app/prompts`, `POST /api/apps/:app/questions/:id/reply|reject`,
  `POST /api/apps/:app/permissions/:id/reply`,
  `GET/DELETE /api/apps/:app/permissions/saved[/:id]`,
  `GET /api/apps/:app/sessions/:sid/todo`, `POST /api/apps/:app/sessions/:sid/abort`, and the typed
  app-level SSE `GET /api/apps/:app/events`; all accept `?project=<projectId>`. The old raw
  `GET /api/apps/:app/sessions/:sid/events` remains for compatibility but is no longer used by the
  chat client. The typed app SSE keeps its heartbeat, backpressure, and `session.activity`
  compatibility frames for older clients.
- Every managed instance receives an explicit permission overlay (`OPENCODE_CONFIG_CONTENT`):
  `external_directory` is allow-all, with explicit denies for the credentials mounted into the app
  container (provider `auth.json`, the managed git credential directory, the per-app MCP token, and
  the opencode server password); trusted runtime roots (tool-output, git repos cache, temp,
  per-instance config/cache skills, `~/.claude/skills`, `~/.agents/skills`, bundled plugin skills)
  are still listed as allows for compatibility; `question`, `todowrite`, `todoread`, `webfetch`,
  `websearch`, and `.env` read/write are allowed; `.opencode` config/plugin edits are denied;
  `doom_loop` asks. The
  coordinator strips its own credentials (`HANSE_OPERATOR_TOKEN`, `OPENCODE_PERMISSION`, etc.) from
  the instance environment and sets `GIT_CEILING_DIRECTORIES` to the app's real parent so a nested
  app cannot inherit a wider parent worktree. Effective rulesets are verified after start with a
  **warning-only** result (no startup block). For built-in web drivers `webfetch`/`websearch` remain
  allowed; a managed search/fetch driver denies the corresponding built-in and allows
  `hanse_web_search`/`hanse_web_fetch`.

## Local OpenCode targets

- A local `opencode` v1 plugin (supported `1.18.x-1.19.x`) connects outbound over a trusted LAN to
  `GET /api/local/link` (hello-token auth, protocol 1, heartbeat 20 s, 45 s offline timeout, 8 MiB
  total frame cap across fragments, bounded event queue with `events.dropped` resync). It is
  installed globally outside OpenCode's auto-discovered plugin directories and auto-registers every
  local project instance on a valid token with no approval; reconnect uses bounded backoff, and
  drain/shutdown closes links with code `1012`.
- The coordinator adds `/local?target=<id>&session=<sid>` as a first-class SPA route (lazy
  `ChatPage` chunk, sidebar `local`, `nav: "local"`), reusing the existing chat UI, renderers,
  session tree, composer, and prompt/permission cards. Cookie-only `GET /api/ui/local` serves the
  local page props (selected target + machine-grouped selector). The human-only target API is
  `/api/local/targets` and `/api/local/targets/:id/*` (`sessions` GET/POST, `messages` GET/POST,
  `turn`, `abort`, `draft`, `touch`, `delete-if-empty`, `prompts`, `questions/:req/reply|reject`,
  `permissions/:req/reply`, and SSE `events`); plugin channel routes are `/api/local/link` and
  `/api/local/plugin.js`.
- `src/shared/chat-contract.ts` defines the harness-neutral target descriptor, capability ids, and
  canonical wire types. The OpenCode adapter owns the manifest: `sessions.list`, `sessions.create`,
  `sessions.tree`, `sessions.status`, `messages.read`, `messages.send`, `messages.pagination`,
  `events.stream`, `turn.snapshot`, `turn.abort`, `turn.queue`, `parts.reasoning`, `parts.tools`,
  `parts.diffs`, `parts.files`, `interactions.questions`, and `interactions.permissions` are true.
  `sessions.delete`, `attachments.upload`, `commands.*`, `context.*`, `parts.plan`, saved
  permissions, and all `target.*` managed-app features are false/absent; unsupported static routes
  return `404` and capability-gated calls return `409 unsupported_capability`. The UI gates
  controls and requests on the same capability ids and never issues unsupported app-only requests.
- Local targets support all sessions (including subagents and `idle`/`busy`/`retry` status, active
  ordering), session creation, prompt send with OpenCode's own queue semantics, manual
  question/permission answers, abort, and text drafts. There is no session delete (`delete-if-empty`
  returns `{deleted:false}`), attachments/uploads, commands palette, context meter/compaction,
  Todo/plan, saved permissions, previews, image, process/runtime lifecycle, SSH approvals,
  handoffs, notices, IDE/settings/terminal/master, pending sends, or history mirroring. Message
  history stays in local OpenCode and is never persisted in Hanse; only text drafts live in
  `local_drafts`. Local targets are not managed apps/projects (no registry, container, overview,
  notification, or handoff integration); managed-app `/chat` and `/api/apps/*` are unchanged.
- Plugin tokens are a separate per-machine class in `local_plugin_tokens` (SHA-256 hash only,
  unique active name, 128-char cap) managed only through
  `hanse plugin-token create --name <machine> | list | revoke --name <machine>`. Tokens are
  accepted only by `/api/local/link` and `/api/local/plugin.js`, never by UI/app/operator/agent
  routes; revoke is transactional/idempotent, removes the token's targets/drafts, and closes its
  live peers (the running service also revalidates tokens/targets from the DB on inbound frames and
  every 5 s for cross-process revocation). Local target/UI APIs are human-only; mutations require
  same-origin and `X-Hanse-UI-Version`, responses are `no-store`, and message/draft bodies use the
  256 KiB cap.
- Schema migration v34 (`local-opencode-instances`, additive and online-applicable) adds
  `local_plugin_tokens`, `local_targets`, and `local_drafts` with FK cascades, bounded CHECKs, a
  unique `(token_id, instance_key)`, and online/token indexes. Target rows are marked offline at
  coordinator startup; a duplicate connection for one `(token, harness, project, directory)`
  replaces the old peer (`4001`). The link transport is plain HTTP/WS over a trusted LAN with no
  internet relay, TLS termination, VPN, or mDNS built in; a TLS reverse proxy is recommended beyond
  a trusted LAN. Plugin tokens never appear in drafts, errors, logs, or artifacts; target
  directory/path metadata is operator-local and not logged wholesale.

## IDE lifecycle (shared code-server)

- The shared `hanse-ide` service is default-off (`profiles: ["ide"]`, `hanse.ide=true`). Runner
  `/v1/ide/status|start|stop` (runtime auth, serialized, fixed label) report/start/stop the existing
  container without creating it; missing returns `ide_missing`. Opening `/ide` starts it, serves a
  self-contained placeholder polling cookie-only `GET /api/ide/status` with real
  `requested`/`starting_container`/`waiting_ready`/error phases and Retry, then proxies once ready.
  Non-document requests and WebSocket upgrades get `503 Retry-After: 1` while starting. Activity is
  proxied `/ide*` HTTP and open WebSockets; without activity or sockets for
  `HANSE_IDE_IDLE_STOP_MS` (default one hour; `0` disables) the coordinator stops the container.
  Deploy lock/drain block start/stop; an older runner without the endpoints falls back to the
  legacy direct proxy. No new DB migration or per-app toggle.

## App previews (demo)

- An app agent can expose an HTTP service running inside its own container to the operator with
  `preview_open`/`preview_close`/`preview_list` on the `hanse` MCP surface. The tools are app-token
  bound; the only target input is a port. `preview_open` requires the app to be running, accepts
  `key` (lowercase slug), `name`, and `port` (`1024..65535`, not `4100`), and returns the URL plus
  `base_path`/`base_path_without_trailing_slash` and `operator_host`/`operator_hostname`.
- Previews are app-scoped and in memory: max 8 per app, 2-hour absolute TTL with lazy pruning,
  upsert by key, explicit close, and no persistence across a coordinator restart. Stop, restart,
  deletion, out-of-band reconcile, and container recreation clear the app's previews.
- The operator opens `/preview/<projectId>/<appKey>/<key>/...`; the route is cookie-only (like
  `/ide`), forwards the full path and query unchanged, and proxies HTTP and WebSocket to the app
  container on its own network. The proxy streams both directions, strips `cookie`/`authorization`
  upstream, drops origin-wide response headers (`set-cookie`, `clear-site-data`,
  `service-worker-allowed`, HSTS, `alt-svc`, `report-to`, `reporting-endpoints`, `nel`,
  `www-authenticate`), and uses a 64 KiB/allowlist filter on the WebSocket 101. The WebSocket
  upgrade also checks `Origin` host = `Host` (absent allowed).
- The app must serve under the returned base: Vite `base = base_path`; Next
  `basePath = base_path_without_trailing_slash` plus `trailingSlash: true`, with
  `allowedHosts`/`allowedDevOrigins` from `operator_hostname`. The proxy does not rewrite
  HTML/CSS/JS.
- The chat tool card gets an always-visible `Open preview` action on a completed success result, and
  the context rail renders a `Previews` block only while the app has active previews. The operator
  can close a preview from the rail; the block and divider disappear when the list empties.
- Demo-only: previews are served from the coordinator origin, so the previewed app shares the
  operator's session. This is an accepted residual risk for the MVP, not a security boundary. The UI
  carries a persistent demo warning and links use `noopener`.
- Runner-mode only: `HANSE_RUNNER_URL` must be configured. In supervisor mode the MCP tools return
  `preview_unavailable`, the list/close API returns `503`, and no preview UI is shown.
- Human-only API: `GET /api/apps/:app/previews?project=...` and
  `POST /api/apps/:app/previews/:key/close?project=...`.
- Tests: `test/preview-service.test.ts`, `test/preview-mcp.test.ts`, `test/preview-http.test.ts`,
  `test/preview-proxy.test.ts`, `test/chat-page.test.ts`, and `test/manager.test.ts`; browser
  evidence is in `docs/design/artifacts/previews/`.

## Settings and web tools

- Human-only settings pages: `/settings`, `/projects/:id/settings`, and
  `/projects/:id/apps/:appKey/settings`. Values resolve global -> project -> application. Missing
  rows inherit; `null`/`cleared` is an explicit empty override. `llm.model` is a non-clearable scalar
  with default `deepseek/deepseek-flash`; `web.search` and `web.fetch` default to `{driver:"builtin"}`
  and are clearable. `context.auto_compact.enabled` (default `false`) and
  `context.auto_compact.percent` (default `80`, integer 1..99) are non-clearable live settings.
  `runtime.memory_mb` is a non-clearable integer in `128..65536` MB available at all three scopes.
  Its default is environment-derived (`HANSE_APP_MEMORY_MB`, 2048 MB when unset or invalid) and is
  resolved per read, so a coordinator restart with a different env value changes the default. The
  narrowest set value wins; **Use inherited** deletes the current-scope row. `runtime.` is
  human-only, so the master agent can read but not set or inherit the key. The key is part of the
  launch settings hash: after the upgrade that added `runtime`, every running app reports
  "restart required" once, even at the default, and nothing restarts silently.
  `git.user.name`/`git.user.email` are clearable strings (default `null`).
  The Vue settings page is a two-pane console: a scope ladder, a four-cell summary strip (set here,
  inherited, needs attention, restart pending), a sticky rail (global-only **Interface**, Agent,
  Web tools, Context, Notifications, Git, Skill sources, Restart & pending), and one active pane.
  The global Interface pane edits `ui.locale`/`ui.fallback_locale` and font preferences; these keys
  are global-only, human-only, non-clearable, and excluded from the launch settings hash. Rows show the effective value, source,
  and a G/P/A scope trace at rest; the editor, warnings, and actions are disclosed on demand. Below
  900px the rail becomes a horizontal tab strip and the page scrolls as one document. Saves use the
  JSON settings endpoints and refresh the affected props; there is no fragment contract and no
  server-rendered settings page. Context settings are excluded from the launch settings hash, so
  changing them never marks a running agent restart-required.
- `settings` and `provider_keys` live in `coordinator.db` (migration v3). Provider API keys are
  entered in the settings UI, AES-256-GCM encrypted, and never returned. At instance start the
  coordinator reconciles the host `auth.json` with effective provider keys into the per-instance
  `auth.json` (mode 0600), scrubs inherited `OPENCODE_AUTH_CONTENT`/profile env, and removes stale
  entries.
- Custom model providers live in the global `model_providers` table (migration v19). An operator
  adds an OpenAI-compatible provider under Settings -> Custom model providers with an id, display
  name, base URL, and 1-64 models. Each model is edited through separate fields: id, display name,
  context/input/output token limits, attachment/reasoning/tool-call/temperature capabilities, and
  optional input/output/cache cost metadata. Enabling attachments also enables the image, PDF, and
  video input modalities that Hanse's inline-attachment gate reads. The coordinator projects every
  validated provider into `OPENCODE_CONFIG_CONTENT.provider` with the bundled
  `@ai-sdk/openai-compatible` adapter; the API key stays in `provider_keys`/`auth.json`.
  `llm.model` remains a free-form `provider/model` string; the settings UI adds the catalog-backed
  model picker and manual entry described below. The registry is capped at 32 providers, the
  provider projection at 48 KiB, and the final overlay at 64 KiB. Adding or editing a provider marks
  running apps restart-required; a new provider id appears in the Providers key block with
  `Missing`. Deleting a provider referenced by any `llm.model` row
  returns `409 provider_in_use`. Warnings cover common bundled ids, existing key rows/host auth,
  loopback base URLs, and non-loopback plain-`http` URLs. Project/app provider definitions, automatic
  model discovery from provider endpoints, arbitrary npm adapters, custom headers, and provider
  enable/disable are not implemented.
- Model catalog: the coordinator lazily caches the upstream `models.dev` catalog
  (`https://models.dev/api.json`; `HANSE_MODEL_CATALOG_URL` overrides it, accepting only absolute
  `http`/`https` URLs without credentials, and an invalid value warns
  `model_catalog_config_invalid` and falls back to the default). The cache is the derived,
  deletable file `<state>/hanse/model-catalog.json` under coordinator state, rewritten atomically
  with mode `0600` and bounded at 16 MiB on read and write; load validation requires schema
  version 1, the configured source URL, valid ETag/timestamps, and normalized providers, so a
  corrupt, oversized, or source-mismatched file is ignored and any old ETag is discarded. The
  snapshot is refreshed lazily on the first catalog-backed settings request, with no startup
  fetch or timer: 24-hour TTL, single-flight refresh, 15-second timeout, 15-minute failure
  backoff, 16 MiB response cap, ETag/`304` revalidation, provider/model count caps (1,000
  providers, 50,000 total models, 2,000 per provider), and last-known-good stale fallback when a
  refresh fails. The normalized catalog is merged with the global custom `model_providers`
  registry; a same-id custom provider's name and models are authoritative over the catalog entry.
  Three additive, cookie-only, human-only,
  GET-only `/api/ui/*` routes use the existing UI-version gate and `Cache-Control: no-store`:
  `/api/ui/model-catalog/providers` (all merged providers),
  `/api/ui/model-picker` (providers with an effective configured credential at the current
  settings target), and `/api/ui/model-picker/models` (models for one such provider, re-checking
  the configured-provider condition). Responses contain only provider/model metadata, never keys
  or host-auth content; catalog failures degrade to `status: "unavailable"`, never a 5xx.
- Settings model picker: `llm.model` remains a free-form `provider/model` value with manual entry
  and its existing warnings preserved. For the model row, a "Choose model" dialog loads keyed
  provider summaries on open and the selected provider's models on demand; it lists only providers
  with an effective configured credential at the current settings target (global, project, or
  application; provider-key state `set` or `host`) and at least one merged model. Search filters
  models client-side; selecting a model writes `<providerId>/<modelId>` to the row's pending value
  and marks it dirty for the existing Save flow, without auto-saving. An existing unkeyed or
  unknown value is never replaced automatically, and manual mode keeps the text input and
  custom-model datalist. When the catalog
  is unavailable, keyed custom providers still appear and manual entry works. The provider-key add
  form keeps its free-text provider input and adds a searchable "Browse providers" dialog sourced
  from the merged catalog, custom providers, and ids already listed in settings; selecting an id
  fills the input and focuses the key field without submitting, and arbitrary provider ids remain
  valid. The picker reflects the merged static catalog plus custom definitions filtered by Hanse
  credential presence; it does not reproduce opencode's per-instance runtime model availability,
  plan/auth-derived hiding, or dynamic discovery, and the existing host-auth non-API warning
  remains. Existing settings read/save and provider-key mutation routes are unchanged. No new
  dependency, database migration, launch-overlay/settings-hash change, or automatic agent restart
  is involved.
- Git credentials live in `setting_secrets` (migration v8), AES-256-GCM encrypted with the same
  `secret.key`. One SSH credential (`privateKey` plus optional `knownHosts`) and one HTTPS credential
  (`hosts`, `username`, `token`) may be set per scope; a narrower scope replaces the whole credential
  object. `POST /api/settings/git` handles set/clear/inherit, returns status metadata only (public
  key/fingerprint/hosts/username, never the private key, token, or known-hosts body), and `GET
  /api/settings` and the settings pages expose the same status-only view. `cleared` is a tombstone
  that stops inheritance. The legacy `secrets` table and its unused helper were dropped.
- On instance start the coordinator materializes the effective identity and credentials into
  `<HANSE_HOST_MOUNTS>/<project>/<app>/git/` (`config`, `ssh`, `askpass`, and, when configured, `id`,
  `known_hosts`, `token`, `username`, `https_hosts`; dirs 0700, secrets 0600, wrappers 0700) and binds
  it read-only at the fixed app-visible `/run/hanse/git/app/`. The app
  env contains paths only (`GIT_CONFIG_GLOBAL`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`,
  `GIT_ASKPASS_REQUIRE=force`, `HANSE_CREDENTIALS_DIR`). A settings change is applied on an explicit
  agent restart; the existing `pendingRestart` marker covers secret-only changes because
  `settingsHashFor` includes `gitAuthHash`.
- Web drivers are selectable per tool: `builtin` (OMO `websearch` MCP for search, opencode
  `webfetch` for fetch) and `deepseek` (standalone `/v1/tools/search` and `/v1/tools/fetch`). A
  managed driver disables the corresponding built-in: search adds `websearch` to the OMO profile's
  `disabled_mcps` and denies the permission; fetch denies `webfetch`. The `hanse_web` stdio MCP
  server is registered only when at least one managed tool is configured and exposes `search`/
  `fetch` (opencode names them `hanse_web_search`/`hanse_web_fetch`).
- The selected model is written to `OPENCODE_CONFIG_CONTENT.model` and to an app-specific OMO
  profile under `~/.omo/omo.jsonc`, selected with `OMO_PROFILE`. The profile pins every OMO
  agent/category and carries `disabled_mcps`; it is applied at instance start. A post-start `/agent`
  check records a warning when an agent reports a different model (for example through a project
  `.omo` layer).
- Settings never auto-restart an agent. Running instances record the effective settings/auth/profile
  hash and `appliedProfile`; the app, chat, and settings surfaces show "Restart required" and a
  restart action. The project application row and the chat context rail link the marker to
  `#settings-restart`, which opens the pending-agent restart pane. The idle auto-update restarts only
  when the launch fingerprint is unchanged, so a settings change is never applied silently. Chat
  prompts carry the effective `llm.model`, so existing sessions switch model on the next message; OMO
  subagents use the profile and change only after a restart.
- CLI: `hanse web-mcp` runs the managed web tools MCP server (internal; spawned by opencode).
- API: `GET/POST /api/settings`, `POST /api/settings/provider`,
  `GET/POST /api/settings/model-providers`, and
  `POST /api/apps/:app/restart?project=<id>`; all human-only. Settings responses include effective
  values, sources, raw scoped rows, provider statuses (never key material), warnings, and pending
  restarts.

## Agent skills

- Human-only inventory pages `/skills`, `/projects/:id/skills`, and
  `/projects/:id/apps/:appKey/skills`, plus the dedicated `GET /skills/new` and `GET /skills/:id`
  workspace. The JSON API is `GET /api/skills?project=&app=`, `GET /api/skills/:id`,
  `POST /api/skills` (`create`/`override`), `POST /api/skills/:id`
  (`update`/`discard`/legacy `delete`), `POST /api/skills/:id/delete`, and
  `DELETE /api/skills/:id`. Agent principals receive `403`; every mutation rejects a cross-site
  `Origin`; `return_to` and `from` are validated local scope paths.
- Skills live in the coordinator DB tables `skills`, `skill_references`, and `skill_files`
  (migrations v13/v24), not in `.hanse/` manifests or repositories. `skills` rows are keyed by
  `(scope, project_id, app_key, name)` with empty strings for wider scopes, and add nullable
  `license`/`compatibility`, a `metadata_json` string map, and `origin`/`forked_from_*` provenance.
  `skill_references` stores the legacy canonical `references/<slug>.md` projection with
  `ON DELETE CASCADE`; `skill_files` is the canonical byte store for arbitrary text/binary files
  with `sha256`/`size`. App deletion removes app-scope rows, project deletion removes all rows for
  the project, and global rows (`project_id = ''`) survive.
- Local arbitrary files are accepted through `POST/POST /api/skills` as
  `files: [{path, text|base64, executable?}]` (mutually exclusive with `references` in one payload).
  `files` is a full replacement; `references` is a partial replacement of only the legacy
  `skill_references` projection and preserves binary/over-limit `references/*` files. `override`
  copies the full file set. A startup `reconcileSkillFiles` merges rolled-back legacy edits and fills
  missing digests. The API supports text and base64 files; the Vue editor still edits the legacy
  reference projection, and both the arbitrary-file text editor and binary upload UI are deferred.
- A skill is a bundle: a generated `SKILL.md` plus zero or more flat `references/<slug>.md` files.
  The slug is 1-64 lowercase-hyphen characters, the full path 15-78, with at most 20 references,
  48,000 characters each and 192,000 aggregate. The body is 48,000 characters; `description` may
  contain newlines; metadata is a string-to-string map with the known family keys and preserved
  custom keys. The generated frontmatter emits `name`, description, optional `license`/
  `compatibility`, then metadata in deterministic order with JSON-quoted scalars.
- Effective resolution runs global -> project -> application by name, and the narrowest **valid**
  row wins. An invalid-name row is not a resolution candidate but remains in the inventory for
  repair; invalid metadata, invalid references, or invalid bundle bounds make the row ineligible,
  so a wider valid row can win. A disabled narrower row is a tombstone that hides an inherited
  skill; a narrower enabled row re-enables it. Invalid rows stay visible as `Invalid here`, or as
  `Invalid local override` when a wider valid row is effective; the workspace shows the issues and
  the appropriate repair mode. `SkillWarning` remains limited to collision/resolution conditions;
  stored-row issues are `SkillStoredIssue` entries.
- Each instance receives
  `<agents>/<project>/<app>/config/opencode/skills/<name>/SKILL.md` plus
  `<name>/references/<slug>.md` files. The legacy `config/opencode/skill/` alias is emptied, the
  whole effective bundle is rebuilt from the DB (references first, `SKILL.md` last), unexpected
  entries are removed without following symlinks, and the `cache/opencode/skills` root is untouched.
  Repository `.opencode/skills` is never modified.
- The first apply for an instance moves pre-existing entries outside the effective set in the
  Hanse-owned roots to `config/opencode/skills-replaced/` and writes
  `.hanse-skills-initialized`; later applies remove unexpected entries. `skills-replaced/` is not
  cleaned up automatically.
- Start order is `probe` (a coordinator-private temporary directory outside the agent-writable
  tree) before any teardown, then `apply` after `runtime.delete` and before `runtime.ensure`. A
  probe failure leaves a running container untouched; a post-teardown apply failure persists the
  instance as `error`. Materialization failures surface as `skills_materialize_failed`. The manager
  refuses to start an application whose sanitized state segment collides with a sibling, so two
  apps cannot share a skills root.
- Global external skill sources are operator-managed rows in `skill_sources` with sealed tokens in
  `skill_source_credentials`, immutable snapshots in `skill_source_snapshots`, and a per-skill index
  in `skill_source_skills` (migration v24). The first adapter consumes a `skills-hub` instance over
  `GET /api/v1/manifest` and per-file downloads with a Bearer token, ETag/304, immutable
  content-addressed blobs under `<state>/hanse/skill-sources/`, atomic snapshot publication, deletion
  guards, per-skill quarantine, pinning, and background sync. External skills resolve below managed
  rows (`app > project > global > source priority`), external `SKILL.md` is materialized verbatim,
  and disabled managed rows are tombstones over external skills. A source hard delete keeps
  snapshot/index rows and blobs for the 24-hour retention floor. Source management is human-only
  (`/api/skill-sources*`) and is exposed as the `sources` pane of the global settings console: a
  status-first ledger,
  create/edit, write-only token replace/clear, sync/check, pin, disable/enable, typed hard delete,
  and a source drawer. The Skills inventory shows external rows read-only with a Source badge, an
  External filter/count, and a preview drawer; external rows never link to `/skills/null`.
  Fork-to-local and the arbitrary local-file/binary upload UI remain deferred.
- The effective hash includes `name`, `description`, `content`, and, only when non-empty,
  `license`, `compatibility`, `metadata`, and path-sorted `references`. A legacy single-file skill
  with no new fields keeps its pre-v13 hash and generated `SKILL.md` bytes, so upgrading does not
  mark agents restart-required. Adding or changing an effective bundle marks affected running apps
  `Restart required`; a shadowed or disabled row does not. Restarts are never automatic.
- `/api/skills*` routes accept up to 16 MiB request bodies, while the general server bound stays
  64 KiB. The extra room covers an 8 MiB arbitrary-file bundle plus base64/JSON expansion;
  per-field and per-bundle limits are enforced by the service.
- Collision scanning covers the app repository `.opencode/skill` and `.opencode/skills`,
  `<HOME>/.claude/skills`, `<HOME>/.agents/skills`, `<XDG_CACHE_HOME>/opencode/skills`, and
  `file://` baseline plugin `<root>/skills`, excluding the Hanse-owned config roots. Results are
  structured `skill_collision`/`skill_disabled_elsewhere` warnings, bounded to 20 with a
  `truncated` count. There is no precedence guarantee against those non-managed roots; the managed
  skill is still written.
- The Vue inventory is the B2 library: cards/list grouped by definition scope (`Global`, `Project`,
  `Application`, `External`), live search with a 250 ms debounce, the six `All`/`Defined here`/
  `Inherited`/`Disabled`/`Invalid`/`External` filters, a persisted `Cards`/`List` density
  (`localStorage["hanse.skills.density"]`), and a collapsible overview rail. A managed row is one
  native button; the whole row opens the read-only `SkillPreviewDrawer` (content, metadata,
  content-free files, effective link, and `Open full skill`). External rows keep the source preview
  drawer. A card/list row never nests a link or button.
- The inventory header uses the shared `TargetSelector` instead of `SkillsScopeNav`. Stage A exposes
  `mode="scope"` with the Global root; the trigger renders the current scope from page props and the
  menu is a searchable dialog/combobox/listbox. Selecting a target navigates to
  `/skills`, `/projects/:id/skills`, or `/projects/:id/apps/:app/skills` and resets filter/search.
  `GET /api/ui/targets` is cookie-only and UI-version gated; it returns operator projects
  (zero-app projects included), non-deleting apps, and the reserved master app separately, with no
  hrefs, filesystem paths, or secrets. No `UI_VERSION` bump.
- The server supplies an attention summary from the unscoped all-rows set: invalid rows, managed
  collisions, and disabled tombstones that hide a wider source. The band is capped at three entries
  with `omitted`/`truncated` counters, links to `filter=attention` while preserving search, and
  remains visible when that filter is active with zero results. It is not a seventh filter chip.
  Collision-derived matches remain bounded by the existing warning cap; the rail still shows the
  full truncated count. A disabled row with nothing to hide is not attention.
- `SkillSummary.fileCount` is the row's own bundle count, excluding the synthesized `SKILL.md`;
  scoped rows use their own count, effective-only rows use the effective count, and external rows
  keep the external count. The detail workspace adds content-free `files` plus `createdAt`/
  `updatedBy`; create mode returns `[]`/`null`/`null`. The preview drawer treats `files` as
  authoritative and appends only missing legacy reference paths, once.
- The dedicated workspace shows the scope chain, metadata groups, references, and side-by-side
  source/preview at >=1024; below that it uses Source/Preview tabs and a file selector. Every
  Details field has a one-line hint and linked error description; a collapsible field guide gives
  short examples. The bundle form and danger zone use the normal stack gap. Save/discard are
  explicit, references and metadata are edited in the bundle form, and
  delete/override/disable/revert remain normal human-only forms. `assets/markdown.js` is the shared
  safe renderer used by chat and the skill preview. There is no server-rendered skill workspace or
  legacy skill client.
- Ordinary application agents can maintain their own app-scope skill bundles through the production
  app MCP surface (`/internal/mcp`, via the remote bridge): `create_skill`, `list_skills`,
  `get_skill`, `update_skill`, `set_skill_enabled`, and `override_skill`. The target is always the
  verified token's `(projectId, appKey)`; no tool accepts `scope`, `project_id`, `app_key`, or
  `confirm_global`, and sibling/global/project writes are refused. List and mutation results are
  content-free; `get_skill` returns a body only for effective rows or the caller's own app rows.
  Same-scope duplicates conflict, wider same-name rows are shadowed/overridable, and
  delete/revert/rename remain operator-only. Every mutation stores
  `updated_by = app:<projectId>:<appKey>` and one content-free `scope='app'` event, reports
  `pendingRestart`, and never restarts an agent. Human `/api/skills*` authorization is unchanged.

## Master agent

- One built-in master agent runs as the reserved project `hanse-master` and application `master`
  (`hanse-master:master`), created idempotently at coordinator start after project discovery. Its
  app directory is `<workspace>/.hanse-master`; its state is `<agents>/hanse-master/master`. It starts
  lazily on first chat use like any application.
- The reserved rows use the same runtime, settings, skills, OMO, context, token, and restart
  machinery as an application. `kind = 'master'` is display-only; the reserved ids are authoritative
  for dispatch, hiding, deletion refusal, and provisioning guards.
- The master app directory is mounted **read-only** inside its agent container through a new
  `appDirReadOnly` runtime-spec field (B1 runner bind `:ro`); its state directory stays read-write.
  The coordinator owns and rewrites `<workspace>/.hanse-master/AGENTS.md` on every start and passes it
  through the opencode `instructions` overlay. Git credentials are not materialized for the master;
  model-provider auth is, as for every agent.
- `/internal/mcp` dispatches a separate allowlist when the presented token resolves to
  `hanse-master:master`: `list_projects`, `get_app`, `get_settings`, `set_setting`,
  `inherit_setting`, `create_skill`, `list_skills`, `get_skill`, `update_skill`,
  `set_skill_enabled`, `override_skill`, `create_project`, `add_app`, `start_app`, `restart_app`,
  `list_dir`, `read_file`, `write_file`. SSH and handoff tools are rejected as `unknown_tool`; there
  is no fall-through. Failures return `{ok:false, code, message}` text content.
- Workspace file tools are workspace-relative and confined with realpath/symlink checks,
  `O_NOFOLLOW`, regular-file checks, 256 KiB read/write caps, 500-entry listings, UTF-8/NUL checks,
  and denials for `.git`, `.hanse/project.yaml`, `.hanse/app.yaml`, and the master `AGENTS.md`.
  Writes are atomic and recorded as `events` rows with `scope = 'master'` (path and size, never
  content).
- Project and application creation share `src/coordinator/provision.ts` with the web forms: reserved
  directory/id refusal, single-segment project directories, `isValidAppId` app keys, strict
  containment, symlink-safe manifest writes, YAML-serialized names, validated clone remotes
  (`http(s)`, `ssh`, `git`, scp-like; no local/file/userinfo/query/fragment), and clone-failure
  cleanup. `add_app.path` is relative to the project root (not the workspace); omit it to default to
  `apps/<name-slug>`.
- Settings writes accept only the fourteen registry keys (no provider keys or git credentials), validate
  the target scope, and report pending restarts. `start_app` and `restart_app` refuse the master
  itself; a stopped app is not started by `restart_app`.
- `create_skill` creates an enabled bundle at global, project, or app scope through
  `SkillService.create`, with actor `master`. It accepts the same structured fields as the human
  form and reuses every service validation. Global scope requires `confirm_global: true` after the
  operator approves. Project/app targets must be registered and not deleting; the reserved master
  project/app is refused. A same-scope duplicate returns `skill_exists` with the existing row
  context; a narrower same-name row shadows a wider one. The create and its
  `master.skill_created` event commit in one transaction (audit failure rolls back the skill). The
  result reports `shadows`, `shadowedBy`, `appsInScope {total, running}`, and app-scope
  `pendingRestart`; it never echoes the body or reference contents. Creating a skill never restarts
  an agent.
- `list_skills` returns the effective set and rows defined at a global/project/app target without
  bodies or reference content; `get_skill` returns one full bundle including `metadataRaw` and
  `storedIssues`. `update_skill` edits description/body/license/compatibility/metadata/references by
  id and cannot rename or re-scope; `set_skill_enabled` toggles a tombstone;
  `override_skill` copies an enabled source into a project/app and requires `confirm_replace` when
  the exact target row exists. Global update/enable mutations require `confirm_global`. Master-app
  and deleting-target rows are readable but not mutable. Update/enable/override and their
  `master.skill_updated`/`master.skill_enabled`/`master.skill_overridden` events commit atomically;
  results report `effective`, `storedIssues`, shadowing, `appsInScope`, and app-scope
  `pendingRestart`, never content. Deleting, reverting/discarding, and renaming skills remain
  operator-only.
- UI: a **Master** navigation entry opens its chat. The master is hidden from the overview ledger,
  project index, sidebar project lists, `/api/projects`, and chat's default selection. Direct
  project/app/settings/skills URLs still resolve with a reduced master page (no git workbench, no
  image panel, no manifest card, no add-app/new-handoff controls, no danger zone). Settings and skills scope pickers intentionally list the master so it can be configured.
- Deletion is refused at the service and HTTP layers (`409 master_protected`) even when deletion is
  unconfigured. A discovered project may not use the reserved id, and no project or app may point at
  the reserved directory.
- `POST /internal/mcp` accepts up to 1 MiB so a maximum `write_file` fits; all other routes keep
  their existing limits. The stage adds no migration and no dependency.

## Handoffs (agent-to-agent requests)

- Coordinator MCP server: `hanse mcp` (stdio, bound to one app via `HANSE_DB`, `HANSE_PROJECT_ID`,
  `HANSE_APP_KEY`) or its remote bridge to `/internal/mcp`. The per-app opencode overlay
  (`OPENCODE_CONFIG_CONTENT`) registers it; tools: `request_sibling_change` (non-blocking),
  `list_apps`, `handoff_status`, `deliver_handoff`.
- A handoff is **session-bound**. The coordinator observes the app's existing `/event` stream through
  the context monitor and binds an agent request to the `sessionID` that invoked
  `request_sibling_change`; the agent cannot spoof this. The request then creates a fresh target session,
  sends a dispatch envelope (handoff id, source/target, summary, spec, reply protocol), and records the
  target session id.
- `deliver_handoff` is the target agent's reply callback (`outcome`: `completed`, `blocked`, or
  `failed`; free-text `result`) and is idempotent. The coordinator stores the result and, by default,
  injects a clearly marked `[Hanse handoff reply]` user message into the source session via
  `prompt_async`; the source agent continues in a new turn. The envelope marks the reply as untrusted
  sibling content.
- If the source session was deleted, or the handoff was created by the operator, the reply is kept with
  `reply_state = waiting_operator`. The operator can relaunch it in a new source-app session with an
  optional note, retry delivery to the known source session, cancel the reply, or cancel the handoff.
  A relaunch injects the original request, the target reply, and the note.
- Dispatch is durable and serialized per target application: at most one handoff is actively
  dispatching/running per target app; the rest wait in `queued`. The dispatcher runs inside the
  coordinator (5 s tick), starts a stopped target app, creates a session titled after the handoff, and
  enforces a 5-minute dispatch-start deadline, a 2-hour run deadline, a 10-minute source-binding
  deadline, and an 8-hop chain depth limit.
- **Stage-1 threads.** `request_sibling_change(mode="thread")` creates one `handoffs` header plus an
  ordered `handoff_messages` log: the initial request has `seq=1`, body equal to the exact validated
  spec bytes, and state `binding`. Source follow-ups use `send_handoff_message`; target replies use
  `deliver_handoff` with required `reply_to`, one non-cancelled reply per source-authored message.
  Thread headers use `queued -> awaiting_approval|dispatching -> in_progress -> expired|cancelled`;
  `rejected`/`failed` are start outcomes only. A start failure is the only thread `failed` path;
  a delivery failure parks the message in `waiting_operator`. The initial request and later messages
  are delivered by a generic queue with strict per-thread head-of-line ordering, one dispatching
  message per destination, and no retry/requeue.
- Thread binding observes the exact managed MCP tool name, exact completed tool part, and a
  coordinator nonce; it resolves the observed session to its durable root through a bounded,
  cycle-safe `listSessions` parent walk (`parentID`, depth 8). Wrong session/nonce cancels only the
  submitted message; the initial request is the exception and fails the start. Source sessions are
  never renamed; threads record `source_session_title`, one-shot keeps it null.
- Thread limits: 24 h idle TTL, 32 messages including seq 1, 32 KiB spec/body, 512-byte summary,
  5-minute stale dispatch, 8 active threads per source app, 32 pending starts plus queued messages
  per target app, 10 starts+messages/min per app, 20 failure events/hour, and 30-day terminal GC in
  batches of 100. Mutating thread tools write count-only `handoff.thread.attempt` events
  `{appId,tool,outcome}`; `handoff_status` and one-shot writes none.
- Threads end only by idle TTL, the 32-message cap (further appends reject; the thread stays open),
  or human operator cancel. Cancel is soft and atomic. Operator handoffs remain one-shot; thread
  close/retry/relaunch/retarget/shared-session and target-initiated messages are not implemented.

- Policy lives in the `handoff_policies` table (project default plus directed pair rules with `*`
  wildcards). Dispatch modes are `auto`, `approve`, and `deny`; reply modes are `auto` and `approve`.
  Precedence is exact pair > one wildcard > project default > built-in `auto/auto`. A rule always wins
  over the agent's `requires_approval` flag, which can only raise a request to approval; `deny` always
  wins. The policy is snapshotted on the handoff. The project page has the policy editor.
- `request_sibling_change` returns `{handoffId, status, state}` immediately (`queued`,
  `awaiting_approval`, or `denied`). A denied request is stored as `rejected` for audit.
  `handoff_status` is scoped to the calling application (source or target); `deliver_handoff` is accepted
  only from the target application.
- Handoff state machine: `queued`, `awaiting_approval`, `dispatching`, `in_progress`, `delivered`,
  `rejected`, `failed`, `expired`, `cancelled`. Reply routing is orthogonal: `none`, `pending`,
  `awaiting_approval`, `delivered`, `waiting_operator`, `failed`, `cancelled`.
- The dispatcher reuses the existing per-app context-monitor stream rather than opening a second SSE
  connection. If context monitors are disabled, source-session binding is unavailable and agent-created
  handoffs stay unbound (and are failed by the binding deadline).
- Operator UI: `/handoffs` (Vue SPA) has
  `All`/`Waiting`/`Active`/`Closed`/`Replies`/`Cross-project` filters, inline approvals, and a
  detail dialog with source/target session links, policy, outcome, reply state, and the
  relaunch/retry/cancel actions. Cross-project rows carry a badge and, in the detail dialog, the
  project-qualified `From project -> To project` route. The review/detail dialog is wide and renders
  the spec, result, and operator note as safe Markdown through the shared browser renderer; the Vue
  dialog uses the `SafeMarkdown` component instead of `v-html`. Project pages have a **Handoff
  policy** card and a **Cross-project grants** card (outbound grants plus a read-only inbound list).
- Human-only API: `POST /api/handoffs/:id/decision` (optional `approval_kind=dispatch|reply`),
  `POST /api/handoffs/:id/reply/relaunch|deliver|cancel`, `POST /api/handoffs/:id/cancel`,
  `POST /api/projects/:id/handoff-policy`, `POST /api/projects/:id/handoff-policy/delete`, and
  `GET /api/projects/:id/handoff-policy`. Thread cancel is the same human-only cancel route.
- Public JSON: `GET /api/projects` stays public but every `projects[].handoffs` entry uses
  `publicHandoffProjection` (`id`, `state`, `summary`, `fromAppKey`, `toAppKey`, `createdAt`,
  `updatedAt`, `lastMessageAt`, `threadIdleExpiresAt`, `mode`, `messageCount`). `GET /api/handoffs`
  is human-only and returns the same allowlist. Human `/api/ui/*` props keep full operator fields.
- Agent-token gate: a valid per-app agent token is rejected with `403` on every non-MCP HTTP route and
  every WebSocket upgrade; exact `/internal/mcp` is exempt. A valid agent token wins over a human
  cookie; invalid tokens do not trigger the gate. The handler-level check remains defense in depth.
- Not implemented: thread close/`close_handoff`, per-message retry/resend, relaunch/retarget/
  failThread, the shared-session operator path, target-initiated messages, thread-management UI/routes,
  operator-created threads, same-app threads, worktree isolation between concurrent
  target sessions, session reuse, target-initiated attachments, failure/rejection notifications back
  into the source session (the operator sees failed/rejected handoffs), and hard cancellation (there
  is no abort wrapper for an opencode turn; cancel is soft). Thread chat projection and the thread card
  are implemented; target question events are auto-rejected instead of routed. The one-shot
  envelope/security redesign remains deferred; its pre-existing note/redaction risks remain residual.

## Cross-project handoffs

- A cross-project handoff needs an explicit, source-owned **outbound grant** in `handoff_grants`:
  "app X of project A may hand off to app Y in project B". The source project owns and manages the
  grant; the target project does not consent in this stage. No grant is deny (default-deny); there
  are no deny/exception rows, so narrowing a wildcard means deleting it and adding exact grants.
- `request_sibling_change` accepts an optional `to_project`. Omitted (`undefined`) selects the
  same-project branch, which is unchanged. A non-empty project id routes to the target project only;
  `""`, `null`, and non-strings are `invalid_target_project`. The grant is resolved before the target
  app, so an ungranted caller cannot use app-existence errors as an oracle.
- `list_apps` returns the local `apps` unchanged plus `remoteApps`: only the caller's reachable
  granted targets (`projectId`, `projectName`, `appKey`, `appId`, `grantId`, `dispatchMode`,
  `replyMode`). An unbound MCP server returns `remoteApps: []`.
- A grant carries `dispatch_mode`/`reply_mode` (`auto` | `approve`). New grants default to
  **`auto/auto`**; the operator can tighten a pair to `approve` on either side. The agent's
  `requires_approval` may raise `auto` to `approve`, never lower it. One grant covers one-shot and
  threaded handoffs, and replies never require a reverse grant.
- **Read-only inbound visibility.** The target project page shows which source project/app may reach
  which target app, with no accept/revoke control. This is visibility, not consent.
- **Builtin/master exclusion.** A grant cannot involve the master project on either side; creating a
  grant to/from a deleting project or app is rejected, and admission fails closed.
- **Snapshot semantics.** Admission writes `target_project_id`, `grant_id`,
  `policy_dispatch_mode`, and `policy_reply_mode` onto the handoff. They are insert-only, so editing
  or revoking a grant affects only new handoffs; an in-flight handoff/thread keeps its snapshot and
  is stopped through the existing human cancel route.
- **Public redaction.** Public `GET /api/projects` filters each project's handoffs to same-project
  rows before `publicHandoffProjection`, so a foreign app key/project id cannot leak and a cross row
  cannot appear twice. Human `GET /api/handoffs` uses the deduped `allHandoffs` and a human-only
  projection that adds `crossProject` and both project ids/names but still excludes bodies, errors,
  sessions, and results. `buildSite` counts a cross row once.
- **Deletion/audit.** Project deletion cascades grants from either side; app deletion removes
  exact-app grants on both sides (wildcards remain). Grant lifecycle and cross-project admission
  write content-free events (`handoff.grant.created|updated|deleted`,
  `handoff.cross_project.created|denied`) with ids/keys/modes only. Repeated denials are deduped per
  app per rate window and count toward the existing failure limiter.
- Human-only grant CRUD lives at `/api/projects/:id/handoff-grants` and
  `/api/projects/:id/handoff-grants/delete`; there is no agent/MCP grant tool. Migration v28 is
  additive/backward-compatible and backfills existing handoffs with `target_project_id = project_id`.

## Telegram notifications

- The coordinator-side notifier sends Telegram messages for turn completion and operator attention.
  It is send-only in v1: no `getUpdates`/webhook, no quick replies, and one chat at a time.
- Settings resolve global -> project -> application and can be cleared/inherited:
  `notifications.mode` (`off|attention|all`, default `all`), `notifications.telegram.enabled`
  (default `false`), `notifications.telegram.chat_id`, `notifications.public_base_url`,
  `notifications.telegram.api_base_url`, `notifications.include_answer` (default `true`), and
  `notifications.telegram.locale` (`en|ru`, default `en`, separate from `ui.locale`, hierarchical
  and clearable). Telegram bodies/links/headings/expiry/host-memory labels are rendered at enqueue
  time with the effective Telegram locale and global `ui.fallback_locale`; payload data stays
  verbatim. Existing queued/sent chunks are not rewritten when the setting changes. The CLI/UI
  test message uses the resolved global Telegram locale/fallback.
  The bot token and proxy URL are AES-256-GCM encrypted in `setting_secrets`; the settings API and
  UI expose status only and never the value. Notification routing settings are human-only for
  writes; the master agent can read them but cannot change them. `POST /api/settings/telegram`
  handles set/clear/inherit; `POST /api/settings/telegram/test` sends a fixed test message and is
  limited to one call per 5 s per scope.
- Completion is enqueued only for a top-level session that is idle with a known activity snapshot,
  no active child or pending task, no active/queued prompt, no pending question/permission in the
  subtree, no in-flight one-shot handoff, no outstanding thread work, and no unbound handoff inside
  the 60 s grace. A 2.5 s debounce absorbs child-idle and prompt-answer transitions. The first enable
  initializes a per-session watermark silently; later turns notify once per distinct answer id (or a
  time-bucketed occurrence for a tool-only turn), and a turn completed while the coordinator was down
  is caught up on boot.
- Attention covers questions, permissions, SSH approvals, handoff approvals, parked/failed/terminal
  handoffs, parked thread messages, agent errors (aborts ignored), and persisted session notices.
  Subagent interruption notices stay in chat and are not sent to Telegram, and repeated stop/resume
  notices within five minutes collapse into one message. Thread-target questions are ignored.
  `mode=attention` suppresses completions; `off` suppresses everything; while disabled the watermarks
  and notice marker advance without sending.
- The durable outbox stores one row per Telegram chunk (`group_id`, `chunk_index`, `chunk_count`,
  per-chunk dedupe/retry). Completion answers use Telegram rich messages with the full answer
  (30,000 code points / 32,768 UTF-8 bytes per chunk, 20-chunk cap, plain fallback at 4,000), a
  session/app/project link on the last chunk, and a per-chat 1.1 s gap. A format/limit 400 or 404
  re-chunks the remaining suffix into a new plain group and marks the rich suffix dead; 429 honors
  `retry_after`, 5xx/network backs off up to eight attempts, and 401/403 or a non-format 400
  dead-letters the group. Sent/dead payloads are cleared; pending payloads expire after seven days;
  sent/dead rows are pruned after 30 days and the outbox is capped at 500 groups.
- Transport uses `fetch` directly or `node:http(s)` through `HttpsProxyAgent`/`HttpProxyAgent`/
  `SocksProxyAgent` (HTTP(S) and SOCKS5/SOCKS5H), with a 15 s timeout and a 1 MiB response cap.
  The token and proxy are redacted from errors and never logged. Rich messages cannot disable link
  previews in the Bot API; plain messages disable them.
- The settings page has a Notifications card for the notification keys plus a Telegram-language
  selector, write-only bot token/proxy forms, the unconfigured warning, and the Send test action.

## Web IDE

- Bundled first-party extension `extensions/hanse-agent` (packaged as `extensions/hanse-agent.vsix`,
  installed via `code-server --install-extension`): an activity-bar view with a webview chat that has a
  tab per application, backed by the coordinator API.
- GitHub Theme is installed and `workbench.colorTheme = "GitHub Dark Dimmed"` is the default.
- The IDE opens the specific project/application via `/ide/?folder=<absolute path>` (per-app and
  per-project links in the dashboard). `?folder` outside the workspace is rewritten to the workspace
  root.
- The terminal uses `shell/hanse-shell`, which sets `HOME` to the opened folder, so `cd` stays in the
  project/application.
- VS Code cannot place an extension view in the Secondary Side Bar programmatically; the
  `Hanse: Move Chat to Secondary Side Bar` command opens the move picker (the layout then persists).

## Operator terminal

- Human-only `/terminal?app=<app>&project=<project>` page, linked from the application page.
- The coordinator proxies the WebSocket at `/api/apps/<app>/terminal?project=<project>` to the
  runner's `/v1/apps/<appId>/exec` with the runtime bearer token; the operator cookie is never
  forwarded and no token appears in URLs or HTML.
- The runner opens a TTY exec in the managed app container as uid 1000 with a fixed
  `/bin/bash -l` (or `/bin/sh -l` fallback) and bridges WebSocket frames to the Docker exec stream.
  Only managed app containers resolved by `appId` are reachable.
- Closing or reloading the terminal closes only the exec stream; the app container keeps running.
- The page is a full-height xterm.js 6.0.0 terminal (vendored, fit addon) with ANSI/alternate-screen
  rendering, a 1.0 line height, 5000-line scrollback with the viewport scrollbar hidden, Unicode 15
  grapheme-cluster widths (Unicode11 + graphemes addons), a light/dark theme from the design tokens,
  copy/paste, and FitAddon/ResizeObserver sizing. Output is binary frames; keyboard/paste input is sent as binary
  UTF-8 frames, while resize is a JSON control text frame applied through Docker's
  `/exec/{id}/resize`. The runner sets `TERM=xterm-256color`, `COLORTERM=truecolor`, and
  `LANG=C.UTF-8` for the exec.
- The client preflights `/api/apps/:app/runtime` before connecting and on Reconnect. A stopped/error
  agent renders an in-place `Agent is not running` state with Open chat/Reconnect; a runner 409 is not
  observable to the browser. Abnormal closes retry with 1/2/4/8/15s backoff; a normal shell exit does
  not auto-retry; manual Close keeps scrollback and never stops the container. Reconnect starts a new
  shell (the PTY is ephemeral), not a reattach to the old one.

## Data and state layout

Host `./state` is mounted at `/data/state` in `hanse` only:

- `hanse/coordinator.db` (+ `-wal`, `-shm`) - projects, apps, instances, tasks, handoffs, handoff
  policies, approvals, principals, events, settings, skills, provider keys, custom model providers
  (`model_providers`), encrypted git credentials (`setting_secrets`), the Telegram notification
  outbox/watermarks/meta/channel state (migration v26), and bounded memory-diagnostics observations
  (`app_memory_samples`, `app_process_samples`, `host_memory_samples`,
  `service_memory_samples`, migration v33).
- `hanse/secret.key` - AES-256-GCM key for the credential store and provider keys (mode `0600`).
- `hanse/model-catalog.json` - derived coordinator cache of the normalized upstream model catalog
  (version, source URL, ETag, timestamps, providers/models; mode `0600`, atomic replace). It is
  bounded at 16 MiB and safe to delete; a corrupt, oversized, or mismatched-source file is ignored
  and replaced after a successful refresh. It is not required in backups.
- `hanse/skill-sources/` - content-addressed blobs, per-source snapshot manifests, staging, and trash
  for external skill sources. The DB and this directory are backed up together; the cache is
  rebuildable from the hub but a pinned snapshot is not a backup.

Host `./agents` is mounted at `/data/agents` read-write in `hanse` and read-only in `hanse-runner`:

- `<projectId>/<appKey>/{home,data,state,config,cache,tmp,mise}` - per-app HOME/XDG, opencode DB,
  scratch, and mise toolchains.
- `<projectId>/<appKey>/config/opencode/skills/<name>/SKILL.md` - coordinator-materialized managed
  skills, rebuilt at each agent start. `config/opencode/skill/` (legacy alias),
  `config/opencode/.hanse-skills-initialized`, and `config/opencode/skills-replaced/` are also
  Hanse-owned per-instance state.
- `<projectId>/<appKey>/home/.config/hanse/git/` and `<projectId>/<appKey>/attachments/` are legacy
  backup/source paths inside the app's agents root; they are no longer app-visible mount points. The
  live files live under `HANSE_HOST_MOUNTS` and are mounted read-only at `/run/hanse/git/app` and
  `/run/hanse/attachments` (see below). Pre-existing legacy dirs are potentially agent-writable
  depending on ownership; the importer reads them only.
- The reconciled opencode `auth.json`, opencode Basic-auth password, and per-app MCP token live under
  that app's state (`0600`).
- `<workspace>/.hanse-master/AGENTS.md` - the coordinator-owned master instructions. The directory is
  the master application's mount and is read-only inside that agent container; the coordinator
  rewrites the file on every start.
- The coordinator-generated OMO profile is `<app-home>/.omo/omo.jsonc`; OMO state is per app.
- Each app container sees only its own `/data/agents/<project>/<app>` root, plus read-only
  attachment and git leaves from `HANSE_HOST_MOUNTS`.

Host `HANSE_HOST_MOUNTS` is mounted at the same absolute path read-write in `hanse` and read-only in
`hanse-runner`:

- `<projectId>/<appKey>/attachments/` - attachment files (`<session>/<id>-<safeName>`), app-immutable.
- `<projectId>/<appKey>/git/` - managed git identity and credential files, app-immutable.
- `state/hanse/runner-layout.json` records the best-effort import from the legacy `agents` layout
  (mode `0600`). Completion is written per app; a completed app is skipped even if its legacy tree
  still differs, and a missing/damaged mounts leaf is re-copied. An empty legacy leaf is treated as
  absent (nothing to migrate), so it never conflicts with a populated mounts leaf; an empty mounts
  leaf is filled from a populated legacy one. If both copies are non-empty and differ, the populated
  mounts destination is kept, the app is recorded as handled, and `runner_layout_conflict` is logged
  once; the import never aborts `serve`. It may delay listening while hashing a first/large tree; the
  marker keeps later starts fast. A rollback is image-only for both coordinator and runner, to a
  revision that contains the empty-legacy hotfix; the old legacy copy is a backup/source, not a
  lossless rollback.
- The IDE never sees this volume.

## CLI

- `hanse init [dir]` - scaffold `.hanse/project.yaml`.
- `hanse status [dir]` - discover/register a project and print its apps.
- `hanse serve` - run the web UI/API (`--workspace`, `--hostname`, `--port`, `--state-home`); requires
  `HANSE_RUNTIME_TOKEN` and a reachable B1 runner (`HANSE_RUNNER_URL`).
- `hanse migrate --check --db <copy> --json` - read-only migration inspection with exit `0`/`10`/`20`;
  `hanse migrate --online` applies only additive/expand migrations while the coordinator serves.
- `hanse metrics export --window <Nh|Nd> [--state-home <p>] [--db <p>]` - stream memory-diagnostics
  observations as NDJSON from a read-only database connection (default `7d`, max 30 days).
- `hanse plugin-token create --name <machine> | list | revoke --name <machine>` - manage local
  OpenCode plugin tokens (plaintext shown once on create; metadata-only list; idempotent revoke
  removes targets/drafts and closes live peers).
- `hanse runner` - internal B1 container runner (`--hostname`, `--port`; default `0.0.0.0:8790`).
- `hanse agent-supervisor` / `hanse agent-host` - internal B0 compatibility commands, not used by the
  B1 Compose stack.
- `hanse mcp` - run the coordinator MCP server bound to an app (used by opencode).
- `hanse web-mcp` - run the managed web tools MCP server (internal; spawned by opencode when a
  DeepSeek web driver is configured).

## Environment variables

| Variable | Used by | Meaning |
| --- | --- | --- |
| `HANSE_OPERATOR_TOKEN` | serve, ide | operator token (UI login + extension API); never given to agents |
| `HANSE_RUNTIME_TOKEN` | serve, runner | shared coordinator/runner secret; app containers never receive the operator token |
| `HANSE_STATE_HOME` | serve | coordinator state root (default `~/.local/state`) |
| `HANSE_AGENTS_HOME` | serve | per-app agent state root (default `~/.local/state/hanse-agents`; Compose sets `/data/agents`) |
| `HANSE_RUNNER_URL` | serve | runner base URL (Compose: `http://runner:8790`) |
| `HANSE_MODEL_CATALOG_URL` | serve | upstream model catalog URL (default `https://models.dev/api.json`); absolute `http`/`https` without credentials only; invalid values warn and fall back to the default. Compose passes it through with that default. |
| `HANSE_APP_MEMORY_MB` | serve | env-derived default for `runtime.memory_mb` (default `2048`, normalized integer `128..65536`; invalid values fall back to `2048` with a one-time warning). The setting overrides it per scope. |
| `HANSE_APP_CPUS` | serve | container CPU quota for app containers (default `2`); environment-only in this stage |
| `HANSE_APP_PIDS` | serve | container PID limit for app containers (default `512`); environment-only in this stage |
| `HANSE_HOST_MEMORY_WARN_MB` / `_RECLAIM_MB` / `_HYSTERESIS_MB` / `_INTERVAL_MS` | serve | host memory warning/reclaim/hysteresis thresholds in MiB (defaults 1536/768/256) and poll/reaper interval ms (default 30000, min 5000); invalid values fall back with a warning |
| `HANSE_HOST_MEMINFO_PATH` | runner | host meminfo file read by `/v1/host-stats` (default `/proc/meminfo`; Compose mounts host `/proc/meminfo` read-only at `/host/proc/meminfo`) |
| `HANSE_METRICS_RETENTION_HOURS` | serve | raw memory-diagnostics retention in hours (`1..720`, default `168` = 7 days); invalid values fall back with a warning |
| `HANSE_APP_PROCESS_INTERVAL_MS` | serve | per-app process-group snapshot interval ms (default `300000`, minimum `60000`) |
| `HANSE_RUNNER_CONTAINER` | runner | Docker name of the runner container for `/v1/service-stats` (default `hanse-runner`) |
| `HANSE_IDE_IDLE_STOP_MS` | serve | shared IDE idle auto-stop threshold ms (default 3600000 = 1 hour; `0` disables); `HANSE_IDE_START_TIMEOUT_MS` (30000) and `HANSE_IDE_POLL_INTERVAL_MS` (500) tune startup |
| `HANSE_APP_MEMORY_MAX_MB` | runner | optional hard ceiling for a launch request; a value above it is rejected with `400 resource_limit`, never clamped. Unset by default (no ceiling). |
| `HANSE_HOST_WORKSPACE` / `HANSE_HOST_AGENTS` | serve, runner | absolute host paths used by the runner for app bind mounts |
| `HANSE_HOST_RUNNER_TMP` | runner | absolute writable host path for ephemeral Test-connection credential dirs, mounted at the same path; must not overlap workspace/agents (default `/var/lib/hanse/tmp`) |
| `HANSE_AGENT_API_BASE` | serve | coordinator URL passed to agents as the MCP API base (Compose: `http://hanse:8787`) |
| `HANSE_AGENT_IMAGE` | serve, runner | default per-app image; runner requires it to be in its allowlist |
| `HANSE_AGENT_BASE_IMAGE` | serve, runner | full reference (repository plus optional tag or `@sha256`) of the shared base image; `build.base=base` requires it, and the runner allowlists it for builds and inspection |
| `HANSE_TAG` / `HANSE_AGENT_TAG` | Compose | coordinator and per-app agent image tags; `HANSE_TAG` is the fallback for all, `HANSE_AGENT_TAG` for IDE/runner |
| `HANSE_IDE_TAG` / `HANSE_RUNNER_TAG` | Compose | independent IDE and runner image tags; fall back to `HANSE_AGENT_TAG`, then `HANSE_TAG` |
| `HANSE_DEPLOY_LOCK_FILE` | serve | absolute path of the external deployment lock (default `<state>/hanse/deploy.lock`) |
| `HANSE_SHUTDOWN_GRACE_MS` | serve | graceful-shutdown budget (default 25000, clamped 1000..28000; keep below Compose `stop_grace_period: 30s`) |
| `HANSE_START_DRAINED` | serve | `1` starts the coordinator already drained; otherwise startup resumes |
| `HANSE_REVISION` | serve, image | image-provided full commit revision reported by `/readyz`; not an operator setting |
| `HANSE_AUTH_FILE` | serve | host opencode `auth.json`; reconciled with provider-key settings into each app state |
| `HANSE_OMO_PLUGIN` | serve | comma-separated baseline plugin specs injected into every instance |
| `HANSE_CODEGRAPH_BIN` | serve | path to the codegraph CLI used for the baseline MCP server |
| `HANSE_IDE_URL` | dashboard | IDE link (set to `/ide/`) |
| `HANSE_IDE=0` | serve | do not spawn code-server in the coordinator |
| `HANSE_IDE_HOST` / `HANSE_IDE_PORT` | serve | proxy target for `/ide` (default `127.0.0.1:8080`) |
| `HANSE_IDE_BIN` | serve | code-server binary |
| `HANSE_ASSETS` | serve | directory for `app.css`, the built client assets under `assets/ui/`, `chat-core.js`, `chat-diff.js`, `chat-highlight.js`, `chat-highlight-worker.js`, `markdown.js`,
  `mermaid-frame.html` (the sandboxed renderer), `vendor/prism/prism-1.30.0.min.js`, xterm vendor files, and `favicon.svg` |
| `HANSE_UI_DEV_URL` | serve, dev | Vite dev origin (for example `http://127.0.0.1:5173`); the server emits `<url>/assets/ui/@vite/client` and `<url>/assets/ui/main.ts` instead of the built manifest |
| `HANSE_DB` / `HANSE_PROJECT_ID` / `HANSE_APP_KEY` | `hanse mcp` | MCP server binding |
| `HANSE_API_BASE` | extension | coordinator base URL (`http://hanse:8787`) |

`HANSE_HOST_GIT_DIR` and the credential/config `HANSE_GIT_*` variables (`HANSE_GIT_TOKEN`,
`HANSE_GIT_SSH_KEY`, `HANSE_GIT_KNOWN_HOSTS`, `HANSE_GIT_SSH_COMMAND`, `HANSE_GIT_ASKPASS`,
`HANSE_GIT_SSL_CAINFO`, `HANSE_GIT_AUTHOR_*`, `HANSE_GIT_COMMITTER_*`) were removed with no fallback;
Compose no longer passes them and the coordinator no longer reads them. The four non-secret sandbox
operation variables (`HANSE_GIT_OP`, `HANSE_GIT_APP_DIR`, `HANSE_GIT_BRANCH`, `HANSE_GIT_MESSAGE`)
remain internal to the git one-shot.

`HANSE_WEB_CONFIG` and `HANSE_OPENCODE_AUTH_FILE` are internal `hanse_web` MCP variables set by the
coordinator; operators do not set them.

## Verification

The most recent full repository gate run includes memory consumption diagnostics (journal 0073,
2026-12-20): `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`,
`npm run check:ui`, `npm run check:sensitive`, full E2E (159 passed / 1 skipped), UI Vitest
(101 files / 887 tests passed), and the server Vitest project (full run 221 files passed, 1 stale
migration-count assertion fixed and rerun 39/39, 4 skipped; 3,825 passed before the fix; one known
`[vitest-worker] Timeout calling "onTaskUpdate"` RPC diagnostic under host load, journal 0068).

`npm run lint && npm run typecheck && npm run typecheck:ui && npm test && npm run build &&
npm run check:ui && npm run check:sensitive && npm run test:e2e` (all green; 3,793 tests in
262 files, 1 skipped; 134 E2E passed / 1 skipped; the suite includes the jsdom UI project).
The agent process lifecycle stage (journal 0043) passes `npm run lint` (806 files),
`npm run typecheck`, `npm run typecheck:ui`, `npm test` (238 files, 3,580 tests), `npm run build`,
`npm run check:sensitive`, and `npm run test:e2e` (223 passed, 6 skipped). The deterministic
navigation assertion was corrected in a test-only change to account for the application page's
process stream; no product behavior changed.
The UX polish pass deployed as `sha-88faab7`; the settings live-save follow-up deployed as
`sha-d2fcc3b`; the runtime-state reconciliation fix deployed as coordinator `sha-98033f5` on
2026-10-21. The project/application deletion stage is verified by the four gates; it has not been
deployed or live-smoked from this checkout. The global custom model provider stage is verified by
the four gates plus `npm run check:sensitive`; its live LiteLLM smoke remains pending. The context
usage/compaction stage is verified by the four gates and the deterministic chat QA bridge (14
scenarios, zero console/page errors, context screenshots under `docs/design/artifacts/chat/`). The
context stage is deployed as coordinator
`sha-50acf4f` (journal 0017). The managed agent skills stage is verified by the four gates and
`node docs/design/skills-qa.mjs` (PASS, 49 assertions, zero console/page errors; report and
screenshots under `docs/design/artifacts/skills/`). An empirical `opencode debug skill` run against
a materialized root listed the managed names and descriptions (local 1.18.35; deployment pins
1.19.3). The skills stage is deployed as coordinator/agent/ide/runner `sha-33523f1` (2026-10-22,
journal 0018): migration v12 applied, `demo-app` materialized an empty set, a temporary global skill
was created, listed by `opencode debug skill`, then deleted and removed after restart, and the B1/B2
probes passed. The skill bundles stage is verified by the four gates,
`node docs/design/skills-qa.mjs` (12 scenarios, 505 assertions, 29 screenshots), and a real
`opencode debug skill` bundle load; it has not been deployed from this checkout.
B1 core live smoke on `deployment-host`: coordinator/IDE/runner healthy, per-app `demo-app` container running,
`scripts/agent-runtime-probe.sh b1` passes, coordinator recreate reattaches the app network, and the
app agent has no `/data/state`, Docker socket, operator/runtime token, or sibling app access.
B2 live smoke on `deployment-host`: built a test app from `ARG HANSE_BASE` with an extra `jq` package; the
builder reached `ready`, image validation passed, the app container used the built `image_ref`, a
rebuild produced a second version, rollback switched back and restarted the agent, and
`scripts/agent-runtime-probe.sh b2` plus `GET /api/images/usage` passed. The settings live-save
follow-up was deployed on 2026-10-21 as `sha-d2fcc3b`: all four images use the same tag, the static
services are healthy, the settings page serves the fragment wrapper and both updated scripts,
`demo-app` is attached on the new agent image, and B1/B2 probes pass. The new coordinator
(`sha-98033f5`, agent images unchanged on `sha-d2fcc3b`) reconciled a stale running row on startup
and reflected an external `docker stop` within 15 seconds; no `Restart required` marker survived,
the app restarted, sessions returned `200`, and B1/B2 passed. The test app is
`b2-smoke/apps/web` in the host workspace; its image is `stale` until rebuilt against the current
default base.
B1.4 terminal live smoke: `/terminal` returns `200`, direct runner exec, coordinator proxy, and the
LAN WebSocket each returned `B1_*_OK`, and closing the terminal left the app container running.
B1.6 `hanse-down.sh` live smoke: down removed the static stack and managed app/network; `compose up`
recreated the static services healthy, the app was lazily recreated, sessions returned `200`, and the
terminal page remained human-only (`303` anonymous, `200` authenticated). A subsequent
`up --remove-orphans` preserved the running app.
B1.5 live smoke: git status and fetch returned `200` through the coordinator/runner one-shot sandbox
(`demo-app`, public GitHub remote), no `hanse-git-*` container remained, the app container had no
`HANSE_GIT_*` environment, and the terminal WebSocket still returned `B1_LAN_OK`. The `b1` probe
passed again after the deploy.
Git credential live smoke on `sha-e2d89a2`: migrations `[1..9]` applied, `setting_secrets` exists,
the legacy `secrets` table is absent, and the SSH tables remain. `demo-app` was lazily started with the
then-current managed directory `<app>/home/.config/hanse/git/{config,ssh,askpass}` (historical; the
current app-visible path is `/run/hanse/git/app`); its environment contained only
the path variables and no `HANSE_GIT_*`. Authenticated `git/status` and `git/fetch` returned `200`
for the public HTTPS remote and left no one-shot container. Test connection rejected an invalid draft
key with `400 invalid_git_credential`, accepted a valid draft key far enough to reach GitHub, then
reported the TOFU warning and `502 auth_failed` without leaking the key; `HANSE_HOST_RUNNER_TMP` was
clean afterward. The app settings page exposed **Test connection**, and the `b1` probe passed. No
operator PAT/deploy key was available, so a successful credential-backed push and successful SSH
Test remain covered by tests rather than live smoke.
Chat browser
QA: `node docs/design/chat-qa.mjs` (deterministic fixtures; 3 scenarios, 81 assertions, 10
screenshots, zero console/page errors). Live smoke against a real deployment: 1
scenario, 2 assertions, streaming assistant text and a rendered markdown table, zero console/page
errors. Evidence: [`docs/design/artifacts/chat/`](design/artifacts/chat/README.md).

Settings stage verification:

- Temporary Playwright smoke of seed-generated settings pages at 1440 and 390 (dark): six pages,
  zero console/page errors, zero duplicate DOM ids; screenshots inspected.
- Built image `hanse:qa`, run as uid 1000 with a writable `/home/coder/.omo`, real
  `opencode-ai@1.19.3` + `oh-my-openagent@5.1.35`: the per-app OMO profile was written, `/agent`
  reported `deepseek/deepseek-flash` for the pinned agents, and a second run selected
  `deepseek/deepseek-v4-pro` with `/config` and `/agent` both reporting it (20 profile pins).
  Managed search registered `hanse_web`
  with `search` and removed OMO `websearch` from `/config`, permissions were `websearch: deny` and
  `hanse_web_search: allow`, and restart returned `{restarted:true}` then
  `{restarted:false,reason:"not_running"}`. The managed tool was listed through the real
  `hanse web-mcp`; no paid DeepSeek Search/Fetch call was made (driver tests use a local fake
  server).

Multilingual/interface-font stage verification: `npm run check:i18n`, `npm run lint`,
`npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`, `npm run build`,
`npm run check:ui`, `npm run check:sensitive`, the full UI suite (1,006 tests), the full server
suite (3,906 executed + 4 skipped; two load-timeout tests passed isolated), and full
`npx playwright test` (167 passed, 1 skipped) passed. Details: `docs/journal/0077-multilingual-webui.md`.

## Known limitations and residual risks

- Interface language/font changes apply through a full document reload; a missing key follows the
  configured `selected -> fallback` chain and then displays the raw key/placeholder rather than
  silently selecting another locale. Telegram language changes apply only to newly enqueued
  notifications (already formatted/sent outbox rows are not rewritten). Fira Code is opt-in with
  `font-display: optional`; the current system UI/code stacks remain the defaults.

- The per-app memory/CPU/PID limits are hard cgroup limits, not a memory-leak fix. The runtime now
  reaps orphaned children and bounds its own MCP and coordinator caches, but a long-running
  `opencode` process can still grow its own session/runtime memory; an app that reaches its
  configured cap can be OOM-killed. Restart the app after an OOM and keep the cap at its configured
  value instead of raising it as a workaround.

- Deletion is irreversible and a partially failed deletion cannot be cancelled: the app/project stays
  `Deletion incomplete` and start/chat/terminal remain blocked until a retry completes. Source-file
  deletion is opt-in and best-effort with warnings; image-purge skips are warnings, and the global
  image GC remains the fallback. The deletion mutex is in-process/single-node, there is no CLI delete
  command, and the runner must be reachable.

- App state paths, including attachment roots, use a sanitized `<project>/<app>` segment
  (`[^A-Za-z0-9._-]` -> `-`). Two app keys that sanitize to the same segment (for example `web:api`
  and `web-api`) would share a state/attachment root; provisioning and deletion already fail closed
  on this collision, but the attachment paths themselves are not independently disambiguated.
- Inline media is delivered as file parts to capable models; there is no video playback/Range
  support, no audio input, and no server-side media generation. SVG/HTML are always file-only and
  never thumbnailed/rendered inline. Supervisor mode is weaker than runner mode for attachment
  immutability because the agent shares the host filesystem.
- Inline media is verified with deterministic server/browser fixtures; a live vision/PDF/CSV smoke
  against a real capable model (and real-device QA) remains a deployment-stage verification item.
- Context accounting is in memory and lazily rehydrated; there is no historical usage chart, no
  per-message cost/billing UI, and child/subagent sessions are excluded from auto-compaction. Hanse
  keeps opencode's built-in auto-compaction, which may compact before the configured threshold for
  models with a smaller usable window. The background monitor adds one opencode SSE connection per
  running application.
- The deployment lock is advisory, not a security boundary and not distributed. A runner call that
  already outlived a coordinator timeout is outside what the counter can see, and the `hanse images`
  CLI is outside the quiescence counter; the orchestrator must also wait for runner health and must
  not run CLI image commands during a deploy. A whole-`state/` restore can remove or replace
  `deploy.lock`; restore only DB/non-lock state or rewrite the lock before continuing.
- An async restart's claim is persisted, but recovery runs on the next coordinator start: an app
  interrupted between `202` and completion can stay stopped until that recovery finishes. Use the
  sync route when a completion signal is required.
- Drain closes active SSE/WebSocket clients but does not persist their client-side reconnect state;
  the client reconnect path is unchanged. `--online` migrations are limited to additive/expand
  changes, and an older coordinator still refuses a newer schema.
- MCP-token reconciliation is eventual, not crash-safe across SQLite and the filesystem. A crash
  between the DB commit and the file rename is repaired by the next startup/`ensure`; until then an
  old token gets `401`, and no container is recreated.
- A checksum mismatch is a startup warning, not a gate: it is logged with the version and startup
  continues, so a deliberately edited migration is visible in logs but not blocked. A newer or
  unknown applied migration still exits before listening.
- `/readyz` uses the synchronous database handle with `busy_timeout=5000`, so a concurrent restore
  can delay it up to five seconds; the 50 ms p99 is a target, not a gate.
- Single user; no RBAC or multi-tenant isolation.
- Trust model: trusted repositories; agents execute code.
- **B2 runs each app in its own hardened container/network and optional per-app image.** App
  containers have no `/data/state`, Docker socket, operator/runtime token, or sibling mounts. The
  runner is root-equivalent through the Docker socket and is trusted/operator-only; it is on the
  control network, has no coordinator state, and mounts workspace/agents read-only for build context
  and per-app passwords. B1.5 git runs in a no-secret one-shot container from the app image; the
  coordinator keeps only the human-only UI/API and a runner client. The B1.4 operator terminal is
  human-only and scoped to managed app containers; it now uses a real xterm.js renderer (ANSI,
  alternate screen, 5000-line scrollback, Unicode 15 grapheme widths, resize, IME, copy/paste).
  Reconnect starts a new ephemeral shell; there is no search/web-links addon or persistent session
  multiplexer. The Unicode 15 graphemes addon is experimental upstream; the stable Unicode 11
  provider is the fallback, and the terminal enables the proposed unicode API for both. "Human-only" prompt
  routes remain a Hanse-route guarantee, not a hard boundary: an agent with `bash` can call the
  upstream prompt API directly, including a v2 `always` reply that creates a durable project-scoped
  saved permission.
- B2 image builds are explicit and local to the runner; there is no auto-build on file edits and no
  remote build farm. Builds can use network access to install OS packages. The previous image/container
  is kept on failure, and image GC is explicit rather than automatic at the 85% warning threshold.
  Custom images must include the Hanse agent contract (entrypoint, `opencode`, MCP CLI, git) or
  validation rejects them.
- The permission overlay is a guardrail, not a sandbox. App-owned `opencode.json`/plugins can widen
  the final ruleset (the `.opencode` edit deny is bypassable with `bash`), verification is
  warning-only by owner decision, `bash` path checks are best-effort, symlinks/bind mounts can
  escape, and `.env`/network are intentionally allowed. B1 adds per-app containers and networks;
  upstream authentication remains a later hardening step.
- Cross-app handoff delivery is automatic but policy-gated: the target runs in a fresh session and its
  reply wakes the source session; strict pairs require operator approval, and replies with no live
  source session wait for an operator relaunch.
- Telegram notifications are send-only v1: one chat, no inbound quick replies/webhook, and no
  per-operator routing. The full answer is stored in the outbox payload until it is sent/dead or
  expires after seven days; payloads are cleared then. Rich messages cannot disable Telegram link
  previews. Rich-format fallback and proxy transports are covered by unit tests but still need an
  operator live smoke against a real bot/chat/proxy after deployment. The completion predicate
  defers when the context tracker is not hydrated or the agent read fails; it never guesses a
  completion.

- SSH host keys are coordinator-held; the agent can run arbitrary commands as the configured SSH
  user on an approved host. The remote user's privileges are the real boundary; use least-privilege
  deploy users. Do not grant SSH to the coordinator host or a host that can read coordinator state
  or the Docker socket.
- SSH host-key pinning is TOFU on first use. After the pin, a mismatch fails closed; re-pin is an
  explicit human Test + re-pin action. A load-balanced address with multiple host keys is not
  supported in v1.
- SSH approval is app-scoped, not chat-session-scoped (the MCP call carries no opencode session id).
  v1 uses 5-second polling rather than a coordinator-originated SSE frame.
- SSH grants are not killed in flight on revoke or allowlist removal; new calls fail, a running
  command continues until its timeout. There is no recursive transfer, jump host, agent forwarding,
  password auth, or passphrase-protected key support.
- The SSH feature protects operator host keys and provides an audited managed path; it is not a
  network egress control. The app can create its own keys and connect directly.
- The OMO baseline is image-wide; the selected model is applied through a per-app profile under the
  app's HOME. A project `.omo/omo.jsonc` layer can override profile pins; the post-start `/agent`
  check is warning-only.
- Settings live in the coordinator DB, not in the repository; they do not travel with a cloned
  project. Provider keys are encrypted at rest, but each app host can read its own `auth.json`
  (model credentials) under `/data/agents`; it cannot read the coordinator DB or `secret.key`.
  Ciphertext is not AAD-bound and key rotation is not implemented; clearing is logical
  (`secure_delete` plus a WAL checkpoint), and physical media/backups may retain old pages.
- Settings changes require an explicit restart to update the OMO profile, web tools, and the
  instance config; a restart interrupts an active turn. Chat prompts carry the effective model, so
  the main session adopts a model change on its next message without a restart; OMO subagents keep
  the profile from instance start.
- Custom model providers are global-only, manually defined, and restricted to the bundled
  `@ai-sdk/openai-compatible` adapter. There is no automatic model discovery from provider
  endpoints, per-project provider definition, custom header, OAuth provider support, or provider
  enable/disable. The collision warning uses a curated bundled-id set, so an uncommon built-in id
  can be overridden without a warning. Provider definitions are non-secret and every app can read
  the base URL and model list in `OPENCODE_CONFIG_CONTENT`; keys remain encrypted. Deleting and
  recreating an id reuses its retained key against the new base URL. The registry is capped at 32
  providers and the final overlay at 64 KiB; a downgrade to a coordinator without v19 requires a
  restart.
- The settings model picker lists the merged static `models.dev` catalog and custom definitions
  filtered by Hanse credential presence (`set`/`host`) at the target scope. It does not reproduce
  opencode's per-instance runtime model availability, plan/auth-derived hiding, or dynamic loader
  discovery; it shows no cost/family/modality data, and the existing host-auth non-API warning
  remains the only extra auth signal. Custom-provider models are still entered manually in the
  provider definition.
- The model catalog cache is derived from outbound HTTPS to `models.dev` (or the configured
  `HANSE_MODEL_CATALOG_URL`) and is safe to delete. Without egress, previously cached data stays
  readable as stale, and settings without a usable cache fall back to keyed custom providers and
  manual entry; there is no bundled static catalog and no database table for it.
- Skills establish precedence between Hanse-managed rows and configured external sources;
  repository `.opencode/skill(s)`, plugin, `~/.claude/skills`, `~/.agents/skills`, and cache roots
  are scanned and warned, but Hanse cannot override them, and duplicate winner selection across
  those roots is not a stable opencode contract.
- Skills support arbitrary local text/binary files and external snapshots. Deferred: fork-to-local,
  binary upload UI, git-backed sources, project/app-scoped sources, per-app source opt-out,
  historical revision fetch, and an approval queue. External content is operator-trusted prompt
  content, not a secret store.
- Skills are never hot-reloaded; a running agent picks up a changed set only after an explicit
  restart. `pendingRestart` hashes the effective set per query, and first-deploy
  `skills-replaced/` directories are not cleaned up automatically.
- Built-in search requires the OMO baseline; without OMO the settings UI warns and no built-in
  search tool is available. Managed DeepSeek web tools depend on a usable provider key and on the
  external DeepSeek Search/Fetch API; there is no per-instance cost budget.
- Codegraph indexes are per application (`<app>/.codegraph/`) and are not built automatically;
  per-app HOME keeps the global codegraph state separate.
- No TLS; intended for a trusted LAN (VPN/reverse proxy for remote access).
- The master agent has no deletion, file removal/move, git, image-build, skill delete/revert/rename
  or provider-key/git-credential tool; skill creation, listing, reading, update, enable/disable, and
  override are available through the master skill tools, while deletion/revert/rename remain
  operator-only. Manifest changes are limited to the provisioning tools; renaming
  projects, removing apps, and changing base branches remain UI/manifest jobs. A changed master
  `AGENTS.md` needs an explicit master restart because instructions are not part of the settings
  hash. The master reads text files only, can read workspace content that itself contains secrets,
  and can send what it reads to its configured model provider and web tools; its SSH/handoff tools
  are denied, no git credentials are materialized, and it has no state volume or Docker socket. The
  B0 compatibility host does not enforce the read-only app directory.
- The writer lock is a single-node file lock (`O_EXCL` + pid liveness), not a distributed lock.
- `git clone` in the add-app endpoint is synchronous (`execFileSync`) and blocks the event loop.
  It uses the target project's global/project credential; an SSH remote without one fails with a
  clear message, an HTTPS remote without one clones publicly, and there is no ambient fallback. A
  crash can leave a `0700` credential directory in the coordinator temp root until the startup
  sweep, and a `noexec` temp root cannot run the SSH wrapper/askpass.
- The git workbench requires the application directory to be its own repository root; applications
  inside a larger repository show a "Not a repository root" state.
- The Repository card's `Commit` dialog commits staged and untracked files (ignored files stay out)
  and leaves unstaged changes untouched; old runner/app images without the new commit operation
  fail closed with `runner_outdated` and must be rebuilt/updated. There is no per-file staging, diff
  viewer, branch switch, or conflict-resolution UI on the page.
- Git actions require the app container to be running; a stopped app has no mounted git workbench.
- Git fetch/push credentials are per-application, encrypted in `setting_secrets`, and materialized
  into the app HOME before start. The **agent can read its own credentials** (accepted Variant A);
  scope each SSH deploy key to one repository and each HTTPS token to the minimum permissions and an
  expiry. There is no ambient `HANSE_GIT_*`/`HANSE_HOST_GIT_DIR` fallback. Without a credential, local
  status/switch/commit still work and fetch/update/push fail with a credential error. Commit requires
  an effective `git.user.name`/`git.user.email` or a repository-local identity.
- Git settings apply on the next agent restart. Fetch/push from the workbench before that restart use
  the previously materialized files. Passphrase-protected SSH keys are rejected in v1; HTTPS hosts
  must be allowlisted exactly; without `known_hosts` SSH uses `accept-new` with a TOFU warning and a
  learned host key lasts only until the next materialization. Custom CA (`HANSE_GIT_SSL_CAINFO`) is
  not supported; use the app image trust store. The web IDE terminal does not receive these
  credentials.
- The one-shot git helper runs with the same controlled child environment and fixed command-line
  config as B0.6: repository hooks, fsmonitor, credential helpers, ext protocols, submodule
  recursion, and repository SSH commands are disabled, and remotes are validated (HTTPS/SSH/scp/file
  inside the app). The helper ships in the app image, so the app image must match the coordinator's
  `git-op` command (agent-default does). A per-repository in-memory lock in the coordinator
  serializes UI actions but does not cover agents or the IDE writing to the same repository.
- The IDE chat can be moved to the right sidebar only by a one-time user action (VS Code limitation).
- App previews are demo-only and same-origin: the previewed app runs in the operator's Hanse origin
  and can call same-origin APIs; `Set-Cookie` responses are dropped, but direct cookie writes and
  `/logout` remain possible. Previews are runner-mode only, in-memory (lost on coordinator restart),
  2 hours/max 8, and the agent must configure the framework base path. Host ports, subdomains,
  sandboxing, and per-app authentication are not implemented.
- Settings without JavaScript submit non-Git forms and fall back to the redirect/toast path; inline
  errors and preserved values need the script. Git credential forms are JSON-only and require JS.
- Applied settings/profile hashes were not persisted before migration v10. A running instance from an
  older deployment shows `Applied state unknown` and `Restart required` until it is restarted; the UI
  does not guess that the current settings are applied.
- Chat runtime chips poll `/api/apps/:app/runtime` every 10s while visible, so an externally stopped
  container can take up to 10s to appear; there is no runtime SSE. Runtime `Running` means the
  container is up, not that a turn is active.
- Chat loads a 30-message tail and prepends older pages on scroll-up, but the loaded window is not
  virtualized; very large loaded windows remain the scaling limit. The idle `GET /messages` snapshot
  is capped at 8 MiB (`messages_too_large`); the running tool output shown live is capped to a 64 KiB
  tail and the full result appears only when the whole message snapshot fits the cap (no dedicated
  full-output fetch). Queued messages cannot be
  removed while the agent is busy (upstream `DELETE .../message/:mid` returns 409 `SessionBusyError`),
  the queue is not persisted/reorderable, and there is no client-side holding queue. OMO
  classification is client-only (no server persistence), and permissions always stay in the dock (no
  inline permission cards). Drawers close on Escape/scrim/close but do not trap focus. Markdown is a
  deliberate subset: tables are supported; a ` ```mermaid ` fence renders as an inert
  `data:image/svg+xml` image through a hidden sandboxed iframe (full Mermaid syntax is allowed inside
  the frame, which has `sandbox="allow-scripts"`, a hashed CSP, no parent/network access, and a
  no-store frame document); author Markdown images, embeds, and raw HTML are not rendered, and there
  is no server-side markdown rendering.
