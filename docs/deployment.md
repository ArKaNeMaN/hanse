# Deployment and operations

> Current architecture and behavior: [`docs/current-state.md`](current-state.md). This file is about
> running `hanse` with Docker Compose, either from the published image or from source.

`hanse` is a single-operator, self-hosted workbench. It runs three static containers plus one
container per application (the IDE is created stopped in the `ide` profile and starts on demand):

- **`hanse`** - the coordinator: web UI, HTTP API, MCP servers, and the runtime client.
- **`hanse-ide`** - code-server with the default toolchains and the bundled Hanse Agent extension.
  It is not published directly; the coordinator proxies it at `/ide/` and enforces the operator login.
- **`hanse-runner`** - the container runner: it owns the Docker socket, validates runtime specs, and
  creates one app container per application on an isolated app network.
- **`hanse-app-<project>-<app>`** - the per-app runtime, created lazily on first chat/use from the
  default agent image. It mounts that app's directory and `/data/agents/<project>/<app>`, plus the
  read-only `HANSE_HOST_MOUNTS` leaves at `/run/hanse/attachments` and `/run/hanse/git/app`.

Only the coordinator publishes a host port. The IDE is on the `front` network, the runner is on the
`control` network, and app containers live on their own `hanse-app-*` networks; app containers cannot
reach the IDE. The human-only operator terminal is proxied by the coordinator to the runner and needs
no extra published port.

## Requirements

- Docker Engine 24+ with Compose v2 (Docker Desktop works on macOS and Windows/WSL2). The runner
  needs the Docker socket; a rootful daemon is required for the default B1 Compose stack.
- A Linux `amd64` host. The default publish workflow builds `linux/amd64`; arm64 is on-demand until
  it returns to the default matrix.
- 2 CPU cores minimum; 4+ recommended for several apps or image builds.
- About 2 GB of RAM for an idle coordinator/IDE/runner, plus up to 2 GB per app container (the
  default cap). 4 GB is the minimum for the stack and one app; 8-16 GB is recommended for several.
  The per-app memory cap comes from the hierarchical `runtime.memory_mb` setting (global, project, or
  application scope); unset scopes inherit the environment default `HANSE_APP_MEMORY_MB` (2048 MB).
  CPU and PID limits remain environment-only (`HANSE_APP_CPUS`, `HANSE_APP_PIDS`); raise them only
  with matching host capacity (set them in the coordinator environment, for example with a Compose
  override). `HANSE_APP_MEMORY_MAX_MB` is an optional runner-side hard ceiling for launch requests:
  unset by default (no ceiling), and a request above it is rejected with `400 resource_limit`, never
  clamped. Each app container also runs under a Docker init process (`HostConfig.Init`) that reaps
  orphaned children, and its memory/CPU/PID
  limits stay enforced. Do not raise the memory limit as a workaround for a leak: the runtime
  bounds its own child-process, MCP, and coordinator state.
- Absolute host paths for the workspace and agents volumes, because the runner passes them to the
  Docker daemon as bind sources.
- About 7-8 GB for the five images, plus roughly 1-2 GB per app in the `agents` volume, the
  workspace/state volumes, and room for custom images, rollbacks, and build cache. Allow 20 GB free
  minimum and 40+ GB on SSD recommended. The images bundle code-server, the toolchains, `opencode`,
  the OMO baseline, and CodeGraph.
- Outbound HTTPS from the coordinator to `models.dev` (or the configured
  `HANSE_MODEL_CATALOG_URL`) for the settings model catalog. The source is public and needs no
  credentials; if egress is blocked, previously cached data remains usable while available and
  settings fall back to keyed custom providers and manual entry.
- A model credential for `opencode`: enter a provider key in the settings UI, or reuse a host
  `opencode` login (see [Model credentials](#model-credentials)).

## Quick start (published image)

The images are published to GitHub Container Registry as
`ghcr.io/arkaneman/hanse` (coordinator), `ghcr.io/arkaneman/hanse-agent-base`,
`ghcr.io/arkaneman/hanse-agent-default` (per-app agents), `ghcr.io/arkaneman/hanse-agent-ide` (IDE),
and `ghcr.io/arkaneman/hanse-runner` (runner), all for `linux/amd64`.

```bash
mkdir -p hanse && cd hanse
curl -fsSLO https://raw.githubusercontent.com/ArKaNeMaN/hanse/main/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/ArKaNeMaN/hanse/main/.env.example
cp .env.example .env

# Generate the operator and internal runtime tokens.
TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
RUNTIME_TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
sed -i.bak "s|^HANSE_OPERATOR_TOKEN=.*|HANSE_OPERATOR_TOKEN=$TOKEN|; s|^HANSE_RUNTIME_TOKEN=.*|HANSE_RUNTIME_TOKEN=$RUNTIME_TOKEN|" .env && rm -f .env.bak
echo "operator token: $TOKEN"

mkdir -p workspace state agents mounts
ROOT=$(pwd)
sed -i.bak "s|^# HANSE_HOST_WORKSPACE=.*|HANSE_HOST_WORKSPACE=$ROOT/workspace|; s|^# HANSE_HOST_AGENTS=.*|HANSE_HOST_AGENTS=$ROOT/agents|; s|^# HANSE_HOST_MOUNTS=.*|HANSE_HOST_MOUNTS=$ROOT/mounts|" .env && rm -f .env.bak
sudo chown -R 1000:1000 workspace state agents mounts
docker compose --profile ide pull

# The per-app agent and shared base images are not Compose services. Source .env so the explicit
# pulls use the same repository and tag resolution as Compose (HANSE_AGENT_TAG, then HANSE_TAG).
set -a; . ./.env; set +a
docker pull "${HANSE_AGENT_IMAGE:-ghcr.io/arkaneman/hanse-agent-default}:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}"
docker pull "${HANSE_AGENT_BASE_IMAGE:-ghcr.io/arkaneman/hanse-agent-base:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}}"
docker compose up -d
docker compose --profile ide create ide
```

The shared `ide` service is in the `ide` Compose profile: `docker compose up -d` does not start it.
Create its container once stopped with `docker compose --profile ide create ide`; opening `/ide`
starts it on demand and stops it after `HANSE_IDE_IDLE_STOP_MS` (default one hour) without
HTTP/WebSocket activity. Existing deployments upgrading from an always-on IDE should run
`docker compose --profile ide up -d ide` once to recreate it with the `hanse.ide=true` label, then
stop it from `/ide`/idle or `docker stop` as needed.

`docker compose --profile ide pull` pulls the coordinator, IDE, and runner images. The per-app agent and shared
base images are not Compose services, so pull them explicitly as above; the runner creates app
containers from the local agent image and builds custom images from the local base image.

Open <http://127.0.0.1:8787> and sign in with the token from `.env`.

The containers run as uid/gid `1000`. If your user is not uid 1000 on the host, make the bind mounts
writable by that uid:

```bash
sudo chown -R 1000:1000 workspace state agents mounts
```

If the GHCR package is private in your fork, authenticate first:
`echo "$GITHUB_TOKEN" | docker login ghcr.io -u <user> --password-stdin`.

### First project

1. Open **Projects -> New project**. The UI creates a slugged folder with `.hanse/project.yaml` under
   `/data/workspace`.
2. Open the project and use **Add application** to create an app directory, or provide a git remote
   to clone.
3. Open **Settings** to choose the model and, if you are not reusing host auth, add the provider key.
4. Open the app's **Chat** page to start a session, or **IDE** to edit the workspace at `/ide/`.

The equivalent CLI scaffold, if you prefer a terminal:

```bash
docker compose exec hanse node dist/index.js init /data/workspace/demo
docker compose restart hanse
```

The workspace is scanned for `.hanse/project.yaml` on startup. See
[`docs/conventions.md`](conventions.md) for the manifest schemas.

## Per-app images (B2)

An application can opt into a full image environment with `.hanse/app.yaml`:

```yaml
name: web
build:
  dockerfile: Dockerfile
  args:
    NODE_VERSION: "22"
```

The Dockerfile must keep the Hanse runtime contract. With no `build.base`, its final-stage root
`FROM` decides the base: a root that consumes `${HANSE_BASE}` is `default`, a literal root is
`explicit`, and an unresolved or ambiguous root is `unknown`. Set `build.base: default` or
`build.base: base` to choose explicitly; `base` requires `HANSE_AGENT_BASE_IMAGE`, and a
contradictory declaration is rejected with `400 base_mismatch`.

```dockerfile
ARG HANSE_BASE
FROM ${HANSE_BASE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends <packages> && rm -rf /var/lib/apt/lists/*
USER 1000
```

Builds are explicit: open the application page and use **Build image**, or run
`hanse images build --app <key>`. The runner tars a contained app context, builds with `HANSE_BASE`
set to the resolved base reference (the configured default reference for `default`,
`HANSE_AGENT_BASE_IMAGE` for `base`, or the literal reference for `explicit`; an `unknown` base uses
the default reference only as a placeholder and records no base), and validates the result in a
no-network/read-only one-shot container. The app image must contain the Hanse entrypoint, `opencode`,
the Hanse MCP CLI, and `git`; image-declared volumes are rejected. A failed build or validation keeps
the previous image and container.

The build-spec hash is version 2: Dockerfile bytes, sorted build args, and the resolved base kind.
The base reference/tag/digest is excluded, so a harmless tag move does not mark an app stale; stored
version-1 hashes are never compared with version 2. Image identity is split into two domains that are
never compared: applied-versus-target uses Docker image IDs, and base drift uses manifest digests.
A running app on an older image is `restart_required`; a changed Dockerfile/args or base digest is
`rebuild_required`; a running stale app keeps working and warns in chat. An absent or unpulled image
is `unknown`, never current. Starting a build-configured app is blocked only when it has no usable
image; a prior usable image stays startable during a rebuild or after a failed build. A plain build
never restarts an app; only an explicit **Rebuild & restart**, **Rebuild only**, or the conditional
idle auto-update does.

The application page shows the derived image state, base kind/reference, build logs, and a rollback
action. Only the current and previous image versions are retained; explicit GC protects
current/rollback/running images, the in-flight build target while a build is recorded, and the
runner's own non-terminal build tags, and only removes Hanse app images. `GET /api/images/usage`
reports filesystem/Docker usage and warns at 75% used / critical at 85%; crossing the threshold never
deletes anything automatically. The runner mounts the host workspace read-only for build contexts and
validation, mounts the mounts root read-only for attachment/git bind sources, and never receives
`/data/state`.

### Build records and cancellation

The runner persists one bounded record per build under `HANSE_BUILD_RECORDS_DIR` (default
`/var/lib/hanse/builds`): version, ids, status, target, hash, timestamps, error, and at most the last
128 KiB of build log. Files are written atomically (temp + rename) with mode `0600` in a `0700`
directory. Records are capped at 200 files and seven days; older and excess records are pruned on
load and save. On startup a record still marked `building` becomes `interrupted` because the process
that owned it is gone, and its log tail is kept. Records with an unknown or newer record version are
not adopted and are skipped. Use a durable host path for this directory, not the ephemeral
`HANSE_HOST_RUNNER_TMP`. Create the host directory `0700`, owned by the host uid used by the
deployment; the runner does not chmod an existing host-owned directory (it has no `CAP_FOWNER`).

`POST /v1/images/builds/:id/cancel` aborts the runner's build request and marks the record
`cancelled` with its logs kept. Cancellation is best-effort: Docker may keep building the image in
the background, and the build-id-unique tag means a later build cannot adopt that result. The
coordinator and runner are upgraded together for these records and cancellation semantics (API 3
introduced them; API 5 adds package resolution/build endpoints and build-record version 2 with
dual-read of v1 Dockerfile records; the current runner API is 5).

### Idle agent maintenance

A durable per-app activity clock drives two background passes. The idle pass stops a running app
after `HANSE_AGENT_AUTO_STOP_MS` (default two days) without agent work, and restarts a running app
after `HANSE_AGENT_AUTO_UPDATE_MS` (default three hours) only when the image state is
`restart_required`, the target image identity is pinned and unchanged, and the launch fingerprint
still matches the applied one. Pending settings/skills/model/provider/git/rule/instruction/plugin
changes are never applied; a changed fingerprint or image skips the update. An active operator
terminal WebSocket vetoes both actions. Auto-stop and auto-update write process history with source
`system` and reasons `auto_stop`/`auto_update`; a failed update leaves the app in `error` with a
one-hour cooldown, and rollback stays manual.

The pull pass asks the runner to pull the configured default agent and shared base images every
`HANSE_AGENT_AUTO_PULL_MS` (default 15 minutes). The runner validates the reference against its exact
allowlist, serializes pulls with builds/GC, streams the Docker pull, and enforces a fail-closed disk
guard before and during the pull: `warning`/`critical` (75%/85%) or an unavailable statfs rejects
with `507`; a pull that reaches `critical` is aborted. The guard statfs'es `HANSE_DOCKER_DATA_ROOT`
(the host Docker data root, bind-mounted read-only into the runner at the same path; default
`/var/lib/docker`). When that path is not configured or its usage cannot be read, the guard reports
`disk: null` and pulls fail closed; disable auto-pull if the data root cannot be mounted. After a
successful pull the image is inspected: an image above `HANSE_PULL_MAX_BYTES`, or one whose size
cannot be determined while a budget is configured, is removed with `507`. Pulls are skipped while
drained or deployment-locked and for digest-pinned references; the explicit image GC remains the
cleanup path.

**Supply chain.** Auto-pull with mutable tags can introduce an image that no human reviewed. A
digest-pinned reference (`@sha256:...`) does not move, so auto-pull is a no-op there; set
`HANSE_AGENT_AUTO_PULL_MS=0` to disable pulling entirely. Signature verification is not implemented
in this iteration; `image.auto_pull` records the old/new image identity and resolved digest.

## Model credentials

Two options, and they can be combined (provider keys set in the UI take precedence for their scope):

1. **Settings UI (recommended).** Add the provider key under **Settings -> Providers**. Keys are
   encrypted at rest in the coordinator state with `state/hanse/secret.key`; they are reconciled into
   each managed instance's `auth.json`.
2. **Host opencode login.** If `opencode` is already authenticated on the host, reuse its
   `auth.json` through the optional overlay. Download the overlay next to `compose.yaml` if you
   started from the quick start:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/ArKaNeMaN/hanse/main/compose.host-auth.yaml
   HANSE_HOST_AUTH_FILE="$HOME/.local/share/opencode/auth.json" \
     docker compose -f compose.yaml -f compose.host-auth.yaml up -d
   ```

   The file is mounted read-only and copied into each instance. It must exist before `up`; Docker
   creates a directory when a bind-mount source is missing, and the coordinator cannot read that as a
   file.

After changing a model or provider setting, the settings page marks what needs a restart. Settings
never restart agents silently; use the restart action on the app, chat, or settings page.

### Custom model providers

If the provider is not in `opencode`'s bundled catalog, register it once for all applications:

1. Open **Settings -> Custom model providers -> Add custom provider**.
2. Enter a provider id (for example `llm-lan`), a display name, and the base URL of the
   OpenAI-compatible API root (usually ending in `/v1`). The base URL is resolved **inside the app
   container**: use the host's LAN address, not `127.0.0.1` or `localhost`.
3. Add each model with its own fields: model id, optional display name, context and max-output
   token limits, optional separate input limit, and optional cost per million input/output tokens.
   Enable **Attachments** for models that accept images, PDFs, or video, and set **Reasoning**,
   **Tool calls**, and **Temperature** to match the model. Use **Add model** for more entries.
4. Save, add the API key under **Settings -> Providers** for the same id, choose the model in the
   settings model picker (or enter `<provider-id>/<model-id>` manually), and restart the application.

The provider definition is global and non-secret; API keys remain encrypted and scoped. A provider
referenced by any `llm.model` row cannot be deleted until those models change. The registry is
capped at 32 providers and the launch overlay at 64 KiB; a definition change applies on the next
restart. Custom-provider models are still entered manually in the provider definition; the settings
model picker merges the coordinator's cached `models.dev` catalog with these custom providers and
filters to providers that have a configured credential at the target scope. Selecting a model only
fills the pending `llm.model` field; saving and restarting remain explicit. When the catalog is
unavailable, keyed custom providers and manual entry remain available. The picker reflects the
merged static catalog plus custom definitions filtered by Hanse credential presence; it does not
reproduce opencode's per-instance runtime model availability, plan/auth-derived hiding, or dynamic
discovery, and the existing host-auth non-API warning remains.

## Configuration

Compose reads `.env` in the directory containing `compose.yaml`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HANSE_OPERATOR_TOKEN` | **required** | The single operator login for the UI, IDE, and extension API. Use a long random value. |
| `HANSE_RUNTIME_TOKEN` | **required** | Shared secret between the coordinator and the internal runner. Not exposed publicly. Use a second long random value. |
| `HANSE_IMAGE` | `ghcr.io/arkaneman/hanse` | Coordinator image repository. Change it for a mirror or a fork. |
| `HANSE_TAG` | `latest` | Coordinator image tag. Pin a release, `sha-<full>`, or `sha-<short>` tag for reproducible deployments; also the fallback for the agent, IDE, and runner tags. |
| `HANSE_AGENT_IMAGE` | `ghcr.io/arkaneman/hanse-agent-default` | Per-app agent image repository. |
| `HANSE_AGENT_BASE_IMAGE` | `ghcr.io/arkaneman/hanse-agent-base:<HANSE_AGENT_TAG>` | Full reference (repository plus optional tag or `@sha256`) of the shared base image. `build.base: base` requires it; the runner allowlists it for builds and inspection. |
| `HANSE_AGENT_TAG` | `HANSE_TAG` | Per-app agent image tag; also the fallback for the IDE and runner tags. |
| `HANSE_IDE_IMAGE` | `ghcr.io/arkaneman/hanse-agent-ide` | IDE image repository. |
| `HANSE_IDE_TAG` | `HANSE_AGENT_TAG`, then `HANSE_TAG` | IDE image tag. Overrides only the IDE. |
| `HANSE_RUNNER_IMAGE` | `ghcr.io/arkaneman/hanse-runner` | Runner image repository. |
| `HANSE_RUNNER_TAG` | `HANSE_AGENT_TAG`, then `HANSE_TAG` | Runner image tag. Overrides only the runner. |
| `HANSE_DEPLOY_LOCK_FILE` | `/data/state/hanse/deploy.lock` in Compose | Absolute path of the external deployment lock read by the coordinator. The orchestrator writes and removes it; the coordinator only reads. |
| `HANSE_MODEL_CATALOG_URL` | `https://models.dev/api.json` | Upstream model catalog URL for the settings model picker. Absolute `http`/`https` without credentials only; invalid values warn and fall back to the default. Compose passes it through to the coordinator, which caches the normalized snapshot at `state/hanse/model-catalog.json` (derived; safe to delete). |
| `HANSE_SHUTDOWN_GRACE_MS` | `25000` | Graceful-shutdown budget in milliseconds, clamped to `1000..28000`. Keep it below the Compose `stop_grace_period` (`30s`). |
| `HANSE_START_DRAINED` | `0` | `1` starts the coordinator already drained (mutations return `503`). Otherwise startup resumes a draining instance. |
| `HANSE_REVISION` | image-provided | Full commit revision baked into the image and reported by `GET /readyz`. Not an operator setting; a source build without `REVISION` reports `unknown`. |
| `HANSE_BIND` | `127.0.0.1` | Host address for port 8787. Set `0.0.0.0` (or a LAN IP) to expose it. |
| `HANSE_PORT` | `8787` | Host port mapped to the coordinator. |
| `HANSE_WORKSPACE` | `./workspace` | Host path for projects and applications. |
| `HANSE_STATE` | `./state` | Host path for coordinator state. Keep it private. |
| `HANSE_AGENTS` | `./agents` | Host path for per-app HOME, XDG, mise, opencode auth/password, and MCP tokens. |
| `HANSE_HOST_WORKSPACE` | **required** | Absolute host path corresponding to `/data/workspace`. |
| `HANSE_HOST_AGENTS` | **required** | Absolute host path corresponding to `/data/agents`. |
| `HANSE_HOST_MOUNTS` | **required** | Absolute host path of the coordinator-owned bind-source root. The coordinator mounts it read-write and the runner read-only; it holds `<project>/<app>/{attachments,git}` and must not overlap the workspace or agents roots. |
| `HANSE_HOST_RUNNER_TMP` | `/var/lib/hanse/tmp` | Absolute writable host path for ephemeral Test-connection credential dirs. Mounted into the runner at the same absolute path; must not overlap the workspace or agents roots. Do not place it on a shared or backed-up volume. |
| `HANSE_BUILD_RECORDS_DIR` | `/var/lib/hanse/builds` | Absolute durable host path for bounded image build records. Mounted writable into the runner at the same absolute path and preserved across restarts. Do not use the ephemeral `HANSE_HOST_RUNNER_TMP`; records are written atomically with mode `0600`. |
| `HANSE_AGENT_AUTO_STOP_MS` | `172800000` | Idle auto-stop threshold in milliseconds (2 days); `0` disables auto-stop. |
| `HANSE_AGENT_AUTO_UPDATE_MS` | `10800000` | Idle auto-update threshold in milliseconds (3 hours); `0` disables auto-update. |
| `HANSE_AGENT_MAINTENANCE_INTERVAL_MS` | `300000` | Idle scheduler tick (5 minutes), clamped to at least 30 seconds. |
| `HANSE_AGENT_AUTO_PULL_MS` | `900000` | Default/base image pull interval (15 minutes); `0` disables auto-pull. |
| `HANSE_HOST_MEMORY_WARN_MB` | `1536` | Host `MemAvailable` warning threshold in MiB (<= triggers warning; default 1.5 GiB). Invalid values fall back with a one-time warning; reclaim must be below it. |
| `HANSE_HOST_MEMORY_RECLAIM_MB` | `768` | Host memory critical/reclaim threshold in MiB (<= triggers critical, used by the idle memory-pressure reaper). |
| `HANSE_HOST_MEMORY_HYSTERESIS_MB` | `256` | Hysteresis margin in MiB before warning/critical clears. |
| `HANSE_HOST_MEMORY_INTERVAL_MS` | `30000` | Host memory polling and memory-pressure reaper interval in milliseconds (minimum 5000). |
| `HANSE_METRICS_RETENTION_HOURS` | `168` | Raw memory-diagnostics retention in hours (`1..720`, default 7 days) for app, process, host, and service observation tables; invalid values fall back with a warning. |
| `HANSE_APP_PROCESS_INTERVAL_MS` | `300000` | Process-group snapshot cadence in milliseconds (minimum 60000, default 5 minutes). |
| `HANSE_RUNNER_CONTAINER` | `hanse-runner` | Docker container name used by `GET /v1/service-stats` to identify the runner itself; must match Compose's fixed `container_name`. |
| `HANSE_IDE_IDLE_STOP_MS` | `3600000` | Shared IDE idle auto-stop threshold in milliseconds (1 hour); `0` disables auto-stop. `HANSE_IDE_START_TIMEOUT_MS` (30000) and `HANSE_IDE_POLL_INTERVAL_MS` (500) tune startup. |
| `HANSE_APP_MEMORY_MB` | `2048` | Default for the hierarchical `runtime.memory_mb` setting, in MB (integer `128..65536`). The setting overrides it at global/project/app scope; an invalid value falls back to `2048` with a one-time warning. |
| `HANSE_APP_CPUS` | `2` | Container CPU quota for app containers. Environment-only; not a per-app setting in this stage. |
| `HANSE_APP_PIDS` | `512` | Container PID limit for app containers. Environment-only; not a per-app setting in this stage. |
| `HANSE_APP_MEMORY_MAX_MB` | unset | Optional runner-side hard ceiling for a launch memory request. A request above it returns `400 resource_limit`; it is never clamped. Unset means no ceiling. |
| `HANSE_DOCKER_DATA_ROOT` | `/var/lib/docker` | Absolute host path of the Docker data root. Bind-mounted read-only into the runner at the same path and statfs'd by the pull disk guard; unset or unreadable means `disk: null` and pulls fail closed. |
| `HANSE_PULL_MAX_BYTES` | unset | Maximum bytes for one pulled image. Above the budget, or when the pulled image size is unavailable, the image is removed and the pull returns `507`. |
| `HANSE_BUILD_IMAGE` | `hanse:dev` | Local coordinator tag used by the source-build overlay. |
| `HANSE_IDE_BUILD_IMAGE` | `hanse-agent-ide:dev` | Local IDE tag used by the source-build overlay. |
| `HANSE_RUNNER_BUILD_IMAGE` | `hanse-runner:dev` | Local runner tag used by the source-build overlay. |
| `HANSE_HOST_AUTH_FILE` | - | Required only by `compose.host-auth.yaml`; path to a host `auth.json`. |
| `HANSE_UI_DEV_URL` | unset | Development only: Vite origin (for example `http://127.0.0.1:5173`). The coordinator emits Vite client/entry module URLs instead of the built manifest. |

`HANSE_IMAGE`, `HANSE_AGENT_IMAGE`, `HANSE_IDE_IMAGE`, and `HANSE_RUNNER_IMAGE` are repository values,
not full references or digests: Compose always appends `:${tag}`. A full reference or digest in one of
those variables produces a double-tagged, invalid reference. `HANSE_AGENT_BASE_IMAGE` is the
exception: it is a complete reference and Compose does not append a tag, so a `@sha256` pin or a
custom tag is used as written. Its Compose default is the published `hanse-agent-base` repository at
`HANSE_AGENT_TAG`, then `HANSE_TAG`. Deployment must pull the resolved default and base images before
recreating services; an image that was not pulled is `unknown`, never current.

The coordinator also receives `HANSE_STATE_HOME=/data/state`, `HANSE_AGENTS_HOME=/data/agents`,
`HANSE_RUNNER_URL=http://runner:8790`, `HANSE_AGENT_API_BASE=http://hanse:8787`, `HANSE_IDE_URL=/ide/`,
and the proxy target for the IDE service. These are internal to the Compose file and normally do not
need to be overridden.

### UI rendering modes and rollback

The authenticated UI serves the Vue client under `ui/` (built into `assets/ui/`). Every page route,
including `/login`, is always SPA; all legacy renderers, clients, assets, and rollback flags are
deleted. Rollback is image-only with a UI-build check.

- **Rollback:** redeploy the last image that contains a compatible UI build. There is no runtime
  legacy fallback.
- **Login:** `/login` is a JS-required SPA document; `POST /api/session` is the only login mutation
  and `POST /login` returns `405`.
- **Missing UI build:** known pages return a self-contained static `503` and log
  `ui.manifest_invalid`; unknown paths return the static 404. No page falls through to legacy.
- **Mandatory deploy check:** after an image update, load `/`, `/projects`, `/chat`, `/local`, and
  `/terminal` and perform one client navigation in each. If the SPA entry/chunks are absent, roll
  back the image immediately.
- **Development:** run `npm run dev:ui`, then start the coordinator with
  `HANSE_UI_DEV_URL=http://127.0.0.1:5173`. The document, cookies, and `/api/ui/*` stay on the
  coordinator origin; the browser loads modules from Vite. HMR works cross-origin for localhost. A
  non-localhost page host needs Vite `server.cors.origin`/`server.allowedHosts` adjustments.

### Volumes and permissions

- `./workspace` -> `/data/workspace`: projects and applications. Shared by the coordinator and IDE;
  mounted read-only into the runner at the absolute host path so it can tar build contexts and run
  image validation without touching coordinator state. Per-app containers receive only their own app
  directory as a bind mount.
- `./state` -> `/data/state`: the coordinator database (`coordinator.db` with WAL/SHM), the secret
  key, and derived caches such as `hanse/model-catalog.json` (safe to delete). Mounted into the
  coordinator only, never into the IDE, runner, or app containers.
- `./agents` -> `/data/agents`: per-app agent HOME/XDG state, mise data, opencode auth/password, and
  MCP tokens. Mounted read-write into the coordinator and read-only into the runner; each app
  container gets only its own `/data/agents/<project>/<app>` root. **Back it up and keep it private**
  because it contains model credentials and MCP tokens.
- `HANSE_HOST_MOUNTS` -> the same absolute path in the coordinator and runner: coordinator-owned
  bind sources at `<mounts>/<project>/<app>/{attachments,git}`. The coordinator mounts it read-write
  and the runner mounts it read-only; app containers receive only read-only leaves at
  `/run/hanse/attachments` and `/run/hanse/git/app`. The mounts root is never app-writable.
  **Back it up and keep it private** because `git` contains credentials.
- `HANSE_HOST_RUNNER_TMP` -> the same absolute path in the runner: writable host space for ephemeral
  Test-connection credential directories. The runner creates a `0700` `git-test-<uuid>` directory,
  mounts it read-only into the one-shot container, and deletes it in `finally`; a startup sweep
  removes stale `git-test-*` directories. It is not a credential store and must not overlap
  `HANSE_HOST_WORKSPACE`/`HANSE_HOST_AGENTS`.

The old `HANSE_HOST_GIT_DIR` -> `/run/hanse/git` mount and the credential/config `HANSE_GIT_*`
variables were removed. Remove them from an existing `.env`; Compose no longer passes them and there
is no fallback.

The containers run as uid/gid 1000. Files created by another uid (for example by `sudo`) break
writes. Repair with `sudo chown -R 1000:1000 workspace state agents mounts`.

### Runner mount layout migration

The coordinator best-effort imports the legacy per-app `attachments` tree and
`home/.config/hanse/git` credentials from `agents/` into `HANSE_HOST_MOUNTS` during startup, before
serving requests, and records progress in `state/hanse/runner-layout.json` (mode `0600`). The copy
is verified (file count, size, and SHA-256), idempotent, and never deletes or overwrites the legacy
tree. It fills only a missing/empty mounts leaf; if both copies are non-empty and differ, the mounts
destination wins, the app is recorded as handled, and `runner_layout_conflict` is logged once. An
empty legacy leaf is treated as absent. No importer error aborts `serve`: per-app and marker errors
are logged and skipped. Stop app containers before upgrading so the legacy trees are quiescent.

The first start after this migration may take several minutes on a large workspace because it reads
and hashes every legacy tree before listening. The Compose healthcheck uses `start_period: 300s` so a
normal migration is not marked unhealthy; allow up to five minutes before treating a first start as
stuck. The grace does not bound the hashing work; a very large first import can still delay listening.
Subsequent starts skip completed apps and are fast. After verifying the mounts leaves and taking a
backup, the legacy `agents` trees may be retired; the coordinator never deletes them.

The mounts root is authoritative. Rolling back requires moving both coordinator and runner images
together to a revision that contains the empty-legacy hotfix; a pre-hotfix rollback can crash-loop
again, and there is no runner-only rollback (API 4). After the cutover every write goes only to the
mounts root; the legacy `agents` trees are a backup/source, not a lossless rollback. Deleting an app
removes its `<mounts>/<project>/<app>` directory as well as its agents state.

## Network exposure and security

The default `HANSE_BIND=127.0.0.1` is intentional: only the local host can reach the UI. For a
trusted LAN, either use an SSH tunnel or set a bound address:

```bash
# SSH tunnel from your workstation
ssh -L 8787:127.0.0.1:8787 user@server

# or listen on the LAN
HANSE_BIND=0.0.0.0 docker compose up -d
```

For anything beyond a trusted LAN, terminate TLS in a reverse proxy and keep the coordinator on
loopback. Caddy example:

```caddyfile
hanse.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Caddy handles the HTTP and WebSocket upgrade used by `/ide/` and the operator terminal automatically.
With nginx, set `proxy_http_version 1.1` and forward the `Upgrade`/`Connection` headers for `/ide/`
and `/api/apps/*/terminal`; the terminal WebSocket is proxied through the coordinator.

Security model, in short:

- One operator token, no user accounts or per-user isolation.
- Each app runs in its own hardened container as uid 1000 with a read-only root, `cap_drop: ALL`,
  `no-new-privileges`, and only its app directory and app agents root mounted. App containers have no
  `/data/state`, no Docker socket, and no operator/runtime token. Each app has its own bridge network;
  sibling app containers are not reachable by name.
- App containers run under Docker `Init: true`, so a small init process is PID 1 and `opencode
  serve` is its child. The init reaps orphaned shell/tool/MCP/terminal children, so a long-lived app
  does not accumulate zombie processes. This is additive: it does not change the uid, read-only
  root, capabilities, or network, and the memory/CPU/PID limits remain set.
- The runner is the only socket holder. It is root-equivalent by capability, so it runs on the internal
  `control` network only, has no coordinator state, and receives the host agents volume read-only for
  per-app credentials. The coordinator calls it with `HANSE_RUNTIME_TOKEN`.
- The IDE has only the workspace volume, not coordinator state or the agents volume. It receives the
  operator token because it is operator-trusted; agents never do.
- The login cookie is `HttpOnly` and `SameSite=Strict`; serve the UI over HTTPS when it is not on
  loopback.
- `no-new-privileges` is set on all static services; app containers additionally drop all capabilities
  and use a read-only root. Do not add host networking or privileged mode.
- Rotate `HANSE_OPERATOR_TOKEN`/`HANSE_RUNTIME_TOKEN` in `.env` and run `docker compose up -d`; the
  coordinator re-upserts the operator principal on start.

## Local OpenCode plugin

Local OpenCode instances (supported `opencode` `1.18.x-1.19.x`) can connect outbound to the
coordinator over a trusted LAN and appear in the `/local` workspace, reusing the existing chat UI.
Local targets are not managed applications: Hanse stores only plugin-token metadata, target
metadata, and text drafts; message history stays in local OpenCode.

### Plugin tokens

Create one named token per machine in the coordinator database:

```bash
# Running Compose stack
docker compose exec hanse node dist/index.js plugin-token create --name <MACHINE_NAME>
docker compose exec hanse node dist/index.js plugin-token list
docker compose exec hanse node dist/index.js plugin-token revoke --name <MACHINE_NAME>

# Standalone binary
hanse plugin-token create --name <MACHINE_NAME>
```

- `create` prints the plaintext token once (with its id and name). Store it on the machine; the
  coordinator keeps only a SHA-256 hash. A duplicate active name fails.
- `list` prints metadata only (id, name, created, last used, revoked); it never prints a token or
  hash.
- `revoke` is idempotent: it marks the token revoked, deletes its targets/drafts in one
  transaction, and closes its live plugin peers. The running coordinator also revalidates tokens
  from the database every 5 seconds, so a CLI revocation in another process reaches live peers; a
  future connection with the revoked token is refused.
- The CLI opens the coordinator database and runs pending migrations, so it must use the same
  state as `hanse serve` (`--state-home <p>` or `HANSE_STATE_HOME`).

### Install the plugin

1. Download the compiled plugin artifact from the coordinator. It is served as JavaScript to
   either a plugin-token bearer (the token created above) or an operator session cookie:

   ```bash
   mkdir -p ~/.config/opencode/hanse
   curl -fsS \
     -H "Authorization: Bearer <PLUGIN_TOKEN>" \
     "<COORDINATOR_LAN_URL>/api/local/plugin.js" \
     -o ~/.config/opencode/hanse/hanse-local.js
   ```

   If the compiled artifact is absent or unreadable in the coordinator image, the route returns
   `503 plugin_artifact_unavailable`.

2. Save the file outside OpenCode's auto-discovered plugin directories
   (`~/.config/opencode/plugins/`, `.opencode/plugins/`). The recommended location is
   `~/.config/opencode/hanse/hanse-local.js`. Do not also place the same file in an
   auto-discovered directory: OpenCode would load it twice.
3. Add one global entry to `~/.config/opencode/opencode.json` pointing at that file (use the
   absolute path in the `file://` URL):

   ```json
   {
     "plugin": [
       [
         "file:///<HOME_DIR>/.config/opencode/hanse/hanse-local.js",
         {
           "url": "<COORDINATOR_LAN_URL>",
           "token": "<PLUGIN_TOKEN>",
           "label": "<MACHINE_NAME>"
         }
       ]
     ]
   }
   ```

- `url` is the coordinator base URL (`http://` or `https://`; the plugin converts it to `ws://` or
  `wss://` and appends `/api/local/link`). `token` is the plugin token; `label` is optional and
  defaults to the project name or directory basename. `HANSE_PLUGIN_URL` and `HANSE_PLUGIN_TOKEN`
  provide environment fallbacks when the options are omitted.
- The plugin is global, so OpenCode loads it for every project location and each local project
  instance connects and auto-registers on a valid token (no separate approval). A missing or
  invalid URL/token logs one warning and disables the plugin; it never logs the token. The plugin
  reads `GET /global/health` from the local OpenCode server for its version and registers only
  OpenCode `1.18.x-1.19.x`; an unsupported or unhealthy instance does not register. It uses the
  local OpenCode server credentials (`OPENCODE_SERVER_USERNAME`/`OPENCODE_SERVER_PASSWORD`) for
  raw HTTP calls. The plugin artifact has no runtime imports; OpenCode itself still expects its
  standard config-directory `@opencode-ai/plugin` dependency (normally already present or
  installed by OpenCode on first use, so keep package-registry access available if it is absent).

### Operation and limits

- `/local` lists connected and offline targets grouped by machine; `target` and `session` query
  parameters select the workspace. An offline target shows its disabled state until the plugin
  reconnects; restarting the coordinator marks all persisted targets offline until plugins
  reconnect. Revoking a machine's token disconnects all of its project connections and removes its
  targets/drafts; it does not delete local OpenCode sessions or history.
- Supported chat actions: list/read sessions and subagents, session status, create session, send a
  prompt, answer questions/permissions manually, abort, and text drafts. Not supported for local
  targets: session deletion, attachments/uploads, slash commands, context meter/compaction,
  Todo/plan, saved permissions, previews, image, process/runtime lifecycle, SSH approvals,
  handoffs, notices, IDE/settings/terminal/master, pending sends, and history mirroring.
- Network trust: the connection is outbound from the local machine to the coordinator over plain
  HTTP/WS on a trusted LAN only. There is no internet relay, built-in TLS tunnel, VPN, or mDNS. If
  the coordinator is reachable beyond a trusted LAN, terminate TLS in a reverse proxy and use its
  `https://`/`wss://` URL. Plugin tokens grant only the local link/plugin-artifact channel and are
  rejected by UI/operator/agent/application routes. Never paste a plugin token into tracked files,
  screenshots, or logs.
- Schema migration v34 adds the token/target/draft tables; the coordinator schema maximum is 34.

## Updating and rollback

The coordinator is the only externally visible static service. The IDE and runner are internal, and
per-app containers keep running during a coordinator update; restart them later when they should pick
up a new base/agent image. The target sequence keeps the coordinator serving through pull, backup, and
live file copy, and stops only the small coordinator process for the switch:

1. Pull images while the old coordinator keeps serving.
2. Take a hot SQLite backup and copy live workspace/agents/mounts files while it serves. There is
   deliberately no HTTP backup or archive endpoint; use an approved SQLite hot-backup tool or
   filesystem snapshot.
3. Drain: `POST /api/deploy/drain` (operator auth) and wait for `drained: true`. New mutations answer
   `503` with `Retry-After`; reads stay available; SSE streams end with a `deploy` event and
   WebSockets close with code `1012` so clients reconnect.
4. Stop only the coordinator and copy its small database.
5. Switch with `docker compose up -d --no-deps hanse` (do not recreate IDE, runner, or app containers).
6. Verify `GET /readyz` (`status: ok`, expected `revision`, `schemaVersion`, `dbReady: true`,
   `draining` false unless started drained).
7. `POST /api/deploy/resume` if the coordinator was started drained; otherwise startup resumes
   automatically. Update IDE and runner later, then restart apps when they should pick up a new image.

```bash
set -a; . ./.env; set +a
docker compose pull
docker pull "${HANSE_AGENT_IMAGE:-ghcr.io/arkaneman/hanse-agent-default}:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}"
docker pull "${HANSE_AGENT_BASE_IMAGE:-ghcr.io/arkaneman/hanse-agent-base:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}}"

# 1. Hot DB backup and live file copy happen while the old coordinator serves.
# 2. Drain and wait for the bounded report.
curl -fsS -X POST \
  -H "Authorization: Bearer $HANSE_OPERATOR_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"timeoutSeconds":25}' \
  http://127.0.0.1:8787/api/deploy/drain
docker compose stop hanse
docker compose up -d --no-deps hanse
docker compose ps hanse
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8787/readyz
```

Drain and resume are idempotent. The drain response is:

```json
{
  "drainId": "<uuid>",
  "draining": true,
  "drained": true,
  "inFlightLifecycle": 0,
  "inFlightHttp": 0,
  "schemaVersion": 34,
  "revision": "<full-commit>",
  "walCheckpoint": { "busy": 0, "log": 0, "checkpointed": 0 }
}
```

A drain performs `PRAGMA wal_checkpoint(TRUNCATE)` after quiescence. SIGTERM follows the same path:
readiness turns `503 {"status":"shutting_down"}` immediately, new connections stop, in-flight work is
given `HANSE_SHUTDOWN_GRACE_MS` (default 25 s), the WAL is checkpointed, the database closes, and the
process exits `0` inside Compose's `stop_grace_period: 30s`. `docker compose logs hanse` records the
phase timings (`readiness_false`, `stop_accepting`, `drained`, `wal_checkpoint`, `closed`).

Pull the default and base images before recreating services. The identity cache is warmed after the
pull; a reference that is absent locally is `unknown` (never treated as current) and retried on the
next refresh. A default launch whose target cannot be inspected fails closed instead of starting the
old image. A custom app that declares `build.base: base` fails its next build if
`HANSE_AGENT_BASE_IMAGE` is unset.

### Split updates and N-1 compatibility

The coordinator must work with the previous IDE for one release. Images carry
`org.hanse.api.min` / `org.hanse.api.max` and `org.hanse.schema.min` / `org.hanse.schema.max` labels.
The coordinator image currently declares API `1..1` and schema `1..34`; the IDE and agent
images declare API `1..1` and schema `0..0` (they do not read the coordinator database). The
runner image declares API `5..5` and schema `0..0`; the coordinator's runner compatibility window
is `4..5` (coordinator API 5). Packages endpoints require an API-5 runner: a new coordinator
accepts an old API-4 runner for Dockerfile operations and maps its 404/405 on
`/v1/images/packages/*` to `runner_outdated`; an old coordinator refuses an API-5 runner. Upgrade
coordinator and runner together for package builds (same-tag deployment); API 4 remains the
mount-layout isolation boundary, API 3 added durable build records and best-effort build
cancellation. Container memory
stats (`GET /v1/app-stats`), process snapshots (`GET /v1/app-processes`), service-container
samples (`GET /v1/service-stats`), and per-app `oomEvents`/`since` on the status route remain
additive within the current API: an older runner's `404` for a newly added route is treated as
"metrics unavailable", and an older runner's status response simply has no `oomEvents`. The
existing host-stats response also gains optional MemFree/Buffers/Cached/SReclaimable/Shmem fields.

The coordinator reads the runner's authenticated `GET /v1/meta` endpoint (`apiVersion`,
`minApiVersion`, `runnerVersion`) at startup when `HANSE_RUNNER_URL` is set. A runner that does not
serve a compatible response is refused: `serve` exits `1` with an `incompatible API` message. A
transport failure is tolerated; the runner's bounded endpoints then report their normal errors. A
legacy runner that only serves `/healthz` is refused, so upgrade the coordinator and runner together.
Update both with `docker compose up -d hanse runner`; the IDE can follow separately. Never run a
runner more than one release ahead of the coordinator.

Idle maintenance adds one stricter requirement: upgrade the coordinator and runner together. Auto-pull,
the pull disk guard, and pinned-image `ensure` all need the new runner; a pre-v4 runner is refused at
startup. Recreate both with `docker compose up -d hanse runner` after the migration and confirm
`GET /v1/meta` succeeds; the IDE can follow separately.

The memory-limit upgrade changes the launch settings hash because `runtime` joined the
launch-effective settings. After the first start on the new version, every running application
reports **restart required** once, even at the default 2048 MB. This is expected: there is no
silent restart and no hash backfill. Restart an app when you want the new memory value applied;
until then it keeps its current container. Emission of memory samples begins immediately, so the
Memory card can show history before that restart.

Schema migration v32 (`host-memory-notification-kind`) rebuilds `notification_outbox` to add the
`host_memory` notification kind; it preserves all existing rows and indexes and is forward-only
and exclusive (not online-applicable), so rollback requires the pre-upgrade database backup.

Schema migration v33 (`memory-consumption-diagnostics`) is additive and online-applicable: it adds
nullable diagnostic columns to `app_memory_samples` and creates `app_process_samples`,
`host_memory_samples`, and `service_memory_samples`. Existing rows remain readable with `NULL` for
the new fields.

Schema migration v34 (`local-opencode-instances`) is additive and online-applicable: it creates
`local_plugin_tokens`, `local_targets`, and `local_drafts` for the local OpenCode plugin channel.
Existing rows and managed-app chat remain untouched. The coordinator image schema maximum is 34;
an older coordinator still refuses the newer schema, so rollback uses the matching image and
pre-upgrade backup.

### Memory-consumption diagnostics

The coordinator retains raw memory-diagnostics observations for seven days by default
(`HANSE_METRICS_RETENTION_HOURS`, 1..720; pruning runs hourly in bounded batches): every 30 seconds
it stores container memory/CPU/PID and cgroup breakdown fields for each running app and for the
coordinator, runner, and shared IDE service containers; every five minutes it stores bounded
per-app process groups (top 12 executable `comm` names by summed RSS plus `(other)`, with counts
only and never argv/environment); and every host poll persists the host memory snapshot with
optional cache breakdown. Process snapshots need `ps` inside the app image; the shared agent base
now installs `procps`, so rebuilt custom images and the default image collect them, while older
custom images without `ps` simply omit process snapshots until rebuilt.

Collect a portable capture from the deployment host with the read-only CLI exporter:

```bash
docker compose exec -T hanse node dist/index.js metrics export --window 7d \
  | gzip -c > memory-diagnostics-$(date -u +%Y%m%dT%H%M%SZ).jsonl.gz
```

The command emits NDJSON with `meta`, `app`, `app_sample`, `app_process_sample`, `host_sample`,
`service_sample`, and `oom_event` records. `--window` accepts `<N>h` or `<N>d` up to 30 days
(default `7d`); `--db <path>` selects a specific database file for offline export. No credentials,
environment, command arguments, or host paths are included. Existing 6/24/72-hour Memory chart
windows and their HTTP endpoint are unchanged.

Schema migration v29 (`app_memory_samples`) is additive and forward-only. It stores only container
memory samples; existing projects, apps, settings, sessions, images, and handoffs are untouched. An
older coordinator refuses the newer schema, so rollback still requires the pre-upgrade database
backup and matching state.

Async restart claims are persisted in SQLite before the `202` is returned. If the coordinator exits
mid-restart, the next startup finds the claim and completes the start; a stopped app left by an
interrupted `202` is therefore repaired instead of being silently abandoned.

### Operator session continuity

Operator login is a stateless cookie: `hanse_token` carries the operator token and the database stores
only its SHA-256 hash. It survives a coordinator restart or `docker compose up -d --no-deps hanse` as
long as `HANSE_OPERATOR_TOKEN` and `state/hanse/coordinator.db` are unchanged. `state/hanse/secret.key`
must also stay stable across restarts and restores; it decrypts provider keys, git credentials, and SSH
host keys. Chat sessions live in each application's `opencode` state under `agents/`, not in
coordinator memory, so a coordinator restart does not discard them.

### Migration check and online apply

```bash
# Read-only inspection; safe against a copy of the live DB.
hanse migrate --check --db <copy> --json
#   -> {current,target,pending,pendingCount,backwardCompatible,requiresExclusive,estimatedMs,...}
#   exit 0: compatible, no pending migration
#   exit 10: one or more migrations are required
#   exit 20: the database is newer than this binary or has an unknown applied migration

# Apply only additive/expand migrations where N-1 compatibility holds, while the coordinator serves.
hanse migrate --online [--db <database>]
```

`pending` is the list of pending migration descriptors (version, name, `backwardCompatible`,
`requiresExclusive`, `estimatedMs`); `pendingCount` is its length. `--online` refuses the whole batch
when any pending migration is not backward compatible or requires exclusive work. Migration 8
(`git-credentials`, which drops the legacy `secrets` table) is the only migration in the current range
that cannot be made N-1 compatible; an empty or pre-v8 database must use the normal startup migration.
The schema guard is unchanged: an older coordinator still refuses a newer schema, so rollback after a
migration remains a pre-upgrade backup restore, not an online down-migration.

`latest` tracks `main`. For a reproducible deployment, pin each image tag to a release or a
`sha-<short>`/`sha-<full>` tag produced by the publish workflow. `HANSE_TAG` pins the coordinator and
is the fallback for the other images; `HANSE_AGENT_TAG` pins the per-app agent and is the fallback for
the IDE and runner; `HANSE_IDE_TAG` and `HANSE_RUNNER_TAG` override only their own service.
`HANSE_AGENT_BASE_IMAGE` takes a full reference, so pin it with a tag or `@sha256` digest directly.

The store uses forward-only migrations. Rolling the image back after a migration may fail because
the older binary may not understand the newer schema, and a newer-than-code schema now exits before
listening. Back up `state` before an upgrade; restoring that backup is the reliable rollback path.

**Migration 18 (agent image validity) is forward-only.** After it runs, an older coordinator refuses
the schema (the schema guard treats it as newer) and cannot be used as a rollback. Restore the
pre-upgrade database backup (with the matching state) or ship a forward fix; there is no down
migration. Existing rows keep their data: startup registration backfills `build_configured`, while
legacy base kind/ref and v1 hashes stay `unknown` and no app is marked stale from a fabricated
identity. No agent is rebuilt, restarted, or recreated by the upgrade.

**Migration 21 (agent-sent chat images) is also forward-only.** It adds the `agent_media` table
only; existing app attachments, drafts, sessions, and rows are untouched. After it runs, an older
coordinator refuses the schema. Roll back by restoring the pre-upgrade database backup with the
matching `agents` state and the old image; there is no down migration. `show_image` is omitted for
non-master apps when the media store or instance manager is not configured; the rest of chat is
unchanged.

**Migration 27 (idle agent maintenance) is forward-only.** It adds `apps.last_agent_activity_at`,
`instances.applied_launch_hash`, and the `handoffs(from_app_id, state)` index, and backfills the
activity clock from existing signals; rows are otherwise untouched and no agent is stopped,
restarted, or built by the upgrade. After it runs, the schema guard blocks a pre-v27 binary. A binary
rollback therefore requires restoring the pre-v27 database backup (with matching `agents` state and
the old image); there is no down migration. Roll back the images first, then restore the backup, or
the old binary exits before listening.

On the first start after this upgrade, each application's managed skills are materialized before
`opencode serve`. If an instance already has entries outside the effective set in its Hanse-owned
`config/opencode/skills` or `config/opencode/skill` roots, the first apply moves them to
`config/opencode/skills-replaced/` instead of deleting them; review that directory after the
upgrade. Skill changes, like settings changes, apply only on an explicit agent restart and are
never hot-reloaded.

```bash
# Pin each image independently without rebuilding. Omit a line to keep its normal fallback.
HANSE_TAG=sha-<previous-coordinator> \
HANSE_AGENT_TAG=sha-<previous-agent> \
HANSE_IDE_TAG=sha-<previous-ide> \
HANSE_RUNNER_TAG=sha-<previous-runner> \
docker compose up -d
```

## Deployment lock and release identity

The coordinator reads (never writes) an advisory deployment lock at `HANSE_DEPLOY_LOCK_FILE`,
default `/data/state/hanse/deploy.lock` inside the coordinator state volume. While it is active,
coordinator actions that could destroy or replace a managed app fail with
`409 deployment_in_progress`: creating, recreating, stopping, or deleting an app container, image
build/rollback, and app/project deletion. A running app with a usable password, reconciled MCP token,
and endpoint still reconnects and serves chat; requests that would fall through to a recreate are
rejected. The lock is an operational contract, not a security boundary.

The external orchestrator contracts are:

1. Write the lock atomically before changing images or stopping containers.
2. Poll `GET /readyz` until it reports `deploying: true` and `inFlightLifecycle: 0` on **two
   consecutive polls at least two seconds apart**. Only then switch images or restart services.
3. Heartbeat every 60 seconds. A lock whose `updatedAt` is older than 300 seconds, or whose
   `expiresAt` has passed, is inactive. `expiresAt` slides from the last heartbeat and is clamped to
   `updatedAt + 2 hours`, so a long pull stays locked while heartbeats continue.
4. Remove the lock on success and on failure.

Drain is the coordinator-side companion to the lock: `POST /api/deploy/drain` additionally closes
long-lived clients, rejects mutations with `503`, waits for in-flight HTTP and lifecycle work, and
checkpoints the WAL before the orchestrator stops only the coordinator. The lock remains the advisory
guard for destructive app operations; drain does not replace it.

A malformed lock is treated as active until its file mtime is older than 300 seconds, then inactive.
`ENOENT` is inactive; any other read/stat/permission error is treated as active (fail closed) and
must be repaired or removed by the operator.

The lock file lives under `state/hanse/` but is **not** part of the database backup. A restore that
replaces the whole `state/` directory can remove or replace it. During a deploy, do not delete the
lock without rewriting it: restore only the coordinator database and other non-lock state, or rewrite
the lock atomically before continuing.

`hanse images` (the CLI) honors the lock but runs in a separate process and is **not** counted in
`inFlightLifecycle`. Do not run `hanse images build`, rollback, or GC during a deploy; use the
coordinator routes, which are counted and rejected by the lock.

### Image tags and digests

| Deployment | Repository variable | Tag variable | Fallback |
| --- | --- | --- | --- |
| Coordinator | `HANSE_IMAGE` | `HANSE_TAG` | `latest` |
| Per-app agent | `HANSE_AGENT_IMAGE` | `HANSE_AGENT_TAG` | `HANSE_TAG` |
| Shared base | `HANSE_AGENT_BASE_IMAGE` (full reference) | - | `hanse-agent-base:<HANSE_AGENT_TAG>` |
| IDE | `HANSE_IDE_IMAGE` | `HANSE_IDE_TAG` | `HANSE_AGENT_TAG`, then `HANSE_TAG` |
| Runner | `HANSE_RUNNER_IMAGE` | `HANSE_RUNNER_TAG` | `HANSE_AGENT_TAG`, then `HANSE_TAG` |

The publish workflow also produces `hanse-agent-base`; it is the base layer for `agent-default` and
is not a Compose service. A custom image records its actual base kind and reference, and drift is
compared by that base's manifest digest, never by a tag string or the coordinator revision. Tags are
mutable. For a deploy, use the `sha-<full>` tag, verify that the OCI
`org.opencontainers.image.revision` label and the runtime `HANSE_REVISION` value (`GET /readyz`)
match the commit, and pin the digest recorded in the `image-digests` workflow artifact. The artifact
lists all five image references with their manifest digests.

Automation can restart an app asynchronously with `POST /api/apps/:app/restart?async=1` (returns
`202` after the claim) and poll `GET /api/apps/:app/runtime` for `restarting`. The claim is in
memory: if the coordinator exits before the restart finishes, the app can remain stopped with no
surviving marker, so the caller must treat a stopped app after a `202` as a failure and retry (or use
the synchronous restart route when it needs a completion signal).

## Disk usage and app image GC

Use the authenticated coordinator endpoints to inspect disk/image usage and to run garbage
collection explicitly:

```bash
curl -fsS -H "Authorization: Bearer $HANSE_OPERATOR_TOKEN" \
  http://127.0.0.1:8787/api/images/usage
curl -fsS -X POST -H "Authorization: Bearer $HANSE_OPERATOR_TOKEN" \
  http://127.0.0.1:8787/api/images/gc
```

The usage report covers the host workspace filesystem (`statfs`) and Docker image/build-cache totals
(`docker system df`). `level` is `ok` below 75% used, `warning` from 75%, and `critical` from 85%;
crossing a threshold only warns, it never deletes. GC is explicit, runs one at a time, and protects
the current and rollback app images plus every image used by a running/starting instance or Docker
container. It removes only Hanse app images (`hanse-app-*` / the `hanse.app.id` label), leaves
unrelated images and images with shared unrelated tags alone, and prunes build cache through Docker's
build-cache prune API. A Docker error stops the run. Builds and rollbacks are never automatic.

## Build from source

```bash
git clone https://github.com/ArKaNeMaN/hanse.git
cd hanse
cp .env.example .env
# set HANSE_OPERATOR_TOKEN and HANSE_RUNTIME_TOKEN in .env
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

The source-build overlay builds and tags the coordinator, IDE, and runner images as `hanse:dev`,
`hanse-agent-ide:dev`, and `hanse-runner:dev` (override with `HANSE_BUILD_IMAGE`,
`HANSE_IDE_BUILD_IMAGE`, and `HANSE_RUNNER_BUILD_IMAGE`) so it does not overwrite the published tags.
The per-app agent image is not a Compose service and the overlay does not build it; build it
explicitly when you need a local default agent image:

```bash
docker build --target agent-default -t hanse-agent-default:dev .
```

The build needs network access and several GB of disk. It compiles TypeScript, Tailwind, and the Vite
client, installs production dependencies for the target architecture, then installs `opencode`, the
OMO baseline, CodeGraph, Python, PHP, and the code-server IDE layer. Source development needs Node
`>=22.12.0` (Vite 7); the runtime images use Node 22. PHP 8.3 and its extensions come from prebuilt
[`packages.sury.org`](https://packages.sury.org/php/) Debian packages rather than compiling
extensions from source.

Run the repository gates before building:

```bash
npm ci
npm run lint
npm run typecheck
npm run typecheck:ui
npm test
npm run build
npm run check:ui
```

### Image build arguments

| Argument | Default | Contents |
| --- | --- | --- |
| `NODE_VERSION` | `22` | Node.js for the coordinator and build stages. |
| `PHP_VERSION` | `8.3` | PHP CLI and extension package version from Sury. |
| `CODE_SERVER_VERSION` | `4.141.0` | Base image tag for code-server. |
| `OPENCODE_VERSION` | `1.19.3` | `opencode-ai` package. |
| `OMO_VERSION` | `5.1.35` | `oh-my-openagent` baseline. |
| `CODEGRAPH_VERSION` | `1.6.2` | `@colbymchenry/codegraph`. |
| `VSCODE_THEME_VERSION` | `6.3.5` | GitHub theme installed into code-server. |
| `VERSION`, `REVISION` | `0.1.0`, `unknown` | OCI labels; the publish workflow sets them. |

The runtime image extends the official `codercom/code-server` image and adds a Node 22 binary for the
coordinator. code-server keeps its own bundled Node for the IDE. The runner image is a small Node
image with only the control API and Docker client; it has no coordinator state. This keeps native
modules aligned with `.nvmrc` and CI while avoiding a hand-copied code-server installation.

### Multi-arch build

```bash
for target in runtime:hanse agent-base:hanse-agent-base agent-default:hanse-agent-default agent-ide:hanse-agent-ide runner:hanse-runner; do
  build_target=${target%%:*}
  image=${target#*:}
  docker buildx build \
    --platform linux/amd64,linux/arm64 \
    --target "$build_target" \
    -t "ghcr.io/arkaneman/$image:dev" \
    --push .
done
```

Use `--load` instead of `--push` for a single-platform local image. The publish workflow builds all
five images for `linux/amd64` by default and pushes provenance and SBOM attestations; arm64 is only
produced by an explicit manual-dispatch override or a local build like the one above.

## Operator terminal

Every application page links to `/terminal?app=<app>&project=<project>`. It is a human-only,
line-oriented console in the managed app container, not a second IDE terminal:

- The coordinator proxies the WebSocket at `/api/apps/<app>/terminal?project=<project>` to the
  runner's `/v1/apps/<appId>/exec` with the internal runtime token. The operator cookie is never
  forwarded to the app container, and no token appears in URLs or HTML.
- The runner opens a TTY exec as uid 1000 in the managed app container with a fixed login shell.
  Closing or reloading the page closes only that exec stream; the app container keeps running.
- Resize is applied through Docker's exec resize call. Alternate-screen applications, mouse reporting,
  and full ANSI/xterm rendering are not supported; use the IDE terminal for those.
- The terminal requires a running managed app container. If the app has not been started, open its
  chat first; the terminal does not start or restart the app.

## Health checks and logs

```bash
docker compose ps
curl -fsS http://127.0.0.1:8787/healthz   # {"status":"ok"}
curl -fsS http://127.0.0.1:8787/readyz    # version, revision, schema, deploy state
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/          # 302 to /login
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/assets/app.css  # 200
docker compose logs -f --tail=100 hanse
docker compose logs -f --tail=100 ide
docker compose logs -f --tail=100 runner
```

All three static services define health checks. `hanse` is healthy when `/healthz` answers;
`hanse-ide` is healthy when code-server answers on port 8080; `hanse-runner` is healthy when its
`/healthz` answers on port 8790. The coordinator waits for the runner; the IDE waits for the
coordinator. Check per-app containers with
`docker ps --filter label=hanse.managed=true`.

The coordinator healthcheck uses `start_period: 300s`. The one-time runner mount-layout migration
runs before the HTTP server listens and can take several minutes on a large workspace; during the
start period failed probes do not mark the container unhealthy. After that, three failed 30-second
probes mark it unhealthy. The worst case is a first start with large legacy attachment and git
trees; allow five minutes before investigating. Later starts skip completed apps.

`GET /healthz` remains exactly `{"status":"ok"}`. The separate unauthenticated `GET /readyz` keeps its
existing `status`, `version`, `revision`, `schemaVersion`, `deploying`, and `inFlightLifecycle` fields
and additively reports `draining`, `dbReady`, `migrationPending`, `inFlightHttp`, `startedAt`,
`shutdownAt`, and `uptime`, with `Cache-Control: no-store`. It performs only database reads. A schema
query failure still returns `503 {"status":"error","error":"database_unavailable"}` (with
`dbReady: false`). Once SIGTERM starts it returns `503 {"status":"shutting_down", ...}`. Because it uses
the synchronous database handle with `busy_timeout=5000`, a concurrent restore can delay it up to five
seconds; the 50 ms p99 is a target, not a gate.

### Deploy verification contract

`deploy-contract.json` is the stable, machine-readable deploy contract. It is tracked at the
repository root and copied into the coordinator image at `/app/deploy-contract.json`. It lists every
page route id and path, the required and removed assets, the health endpoints, and the expected
anonymous/authenticated HTTP semantics, with a `contractVersion`. Read it from the deployed image:

```bash
docker compose exec -T hanse cat /app/deploy-contract.json
```

Private deploy checks should assert against this file and the route/semantics listed there instead of
pinning prose. The current invariants are:

- `contractVersion` is `2`; the route set is every shared page route in `src/shared/routes.ts`,
  including the authenticated `/local` local OpenCode workspace (`public: false`, `synthetic: false`;
  it reuses the lazy `ChatPage` chunk and adds no required asset).
- `GET /healthz` is exactly `200 {"status":"ok"}`. `GET /readyz` is `200` with `status: ok` and the
  full `revision` when ready; `503` while shutting down or when the database is unavailable.
- Anonymous page routes redirect with `302` to `/login?next=...`; `303` is not used for page
  redirects.
- Every known page route, including `/login`, is an SPA document. An authenticated request returns
  `200` with `id="hanse-boot"`; an authenticated unknown page returns the SPA `not-found` shell with
  `404`, not a static "Nothing is moored here" page.
- A known page with no UI build returns the static `503` "Interface unavailable". The static `404`
  "Nothing is moored here" copy is only used when the UI build is missing.
- `/assets/app.css`, `/assets/favicon.svg`, and `/assets/ui/.vite/manifest.json` are required. Follow
  the manifest entry and its CSS for the hashed UI assets. `/assets/app.js`,
  `/assets/app-content.js`, `/assets/chat.js`, and `/assets/terminal.js` are removed and return
  `404`.
- `POST /login` returns `405`; `POST /api/session` is the only login mutation.

Changing a route id/path, a required or removed asset, a status/redirect, a health field, or the
Compose healthcheck is a contract change: bump `contractVersion` and call it out in the release notes
(see [`docs/releases/README.md`](releases/README.md)). The deploy-request generator includes the
contract version and the deploy-visible diff flags.

## Backup and restore

This is the full cold backup used for disaster recovery. The routine update path above uses a hot
SQLite backup plus live file copy while the coordinator serves, because the stop-the-world backup is
what used to dominate deploy downtime.

Stop app containers first, then back up all three volumes and the deployment files:

```bash
docker compose exec -T runner node -e 'fetch("http://127.0.0.1:8790/v1/stop-all",{method:"POST",headers:{authorization:"Bearer "+process.env.HANSE_RUNTIME_TOKEN}}).then(async r=>{if(!r.ok)process.exit(1)})' || true
docker compose stop
files=(workspace state agents mounts .env compose.yaml)
[ -f compose.override.yaml ] && files+=(compose.override.yaml)
tar czf "hanse-$(date +%F).tgz" "${files[@]}"
docker compose start
```

`hanse-down.sh` stops managed app containers through the runner before stopping the static stack, so
SQLite and per-app state are consistent. `docker compose stop` alone does not stop dynamic app
containers. The backup contains:

- `workspace/` - the projects and applications (git repositories).
- `state/` - the coordinator DB and `secret.key`. **Keep it private.** Losing `secret.key` makes
  encrypted provider keys and git credentials undecryptable; restoring an older DB can restore
  revoked keys. The derived `hanse/model-catalog.json` cache is safe to omit or delete; it is
  refetched lazily.
- `agents/` - per-app HOME/XDG/mise state, opencode auth/password, and MCP tokens. **Keep it
  private**; it contains model credentials and MCP tokens. The runner reads this volume read-only for
  each app's password; app containers see only their own app root.
- `mounts/` - coordinator-owned attachment and managed git-credential bind sources at
  `<project>/<app>/{attachments,git}`. **Keep it private**; `git` contains credentials. The runner
  reads it read-only and app containers receive only read-only leaves; the root is never
  app-writable.
- `.env` and any Compose override files.

Restore:

```bash
docker compose down
mv state state.broken
mv workspace workspace.broken
mv agents agents.broken
mv mounts mounts.broken
tar xzf hanse-<date>.tgz
sudo chown -R 1000:1000 workspace state agents mounts
docker compose up -d
```

`state/hanse/deploy.lock` is not database state. A whole-`state/` restore can remove or replace it.
Never remove the lock during a deploy without rewriting it: restore only the coordinator database and
other non-lock state, or rewrite the lock atomically before the orchestrator continues.

## Git credentials

Git identity and fetch/push credentials are first-class settings, not deployment environment
variables. Configure them in the web UI under **Settings -> Git** at the global, project, or
application scope; the design and threat model are in
[`docs/design/git-credentials.md`](design/git-credentials.md).

- **Identity**: set `git.user.name` and `git.user.email`. Missing rows inherit; clear at a narrower
  scope to suppress a wider value. Without an effective (or repository-local) identity the Commit
  action is disabled.
- **SSH (recommended)**: paste an unencrypted private key and, optionally, a `known_hosts` file. The
  page shows the derived public key and `SHA256:` fingerprint for a deploy-key entry. With
  `known_hosts`, host checking is strict; without it, SSH uses `accept-new` and the UI shows a TOFU
  warning. Passphrase-protected keys are rejected in v1. Use a per-repository deploy key, read-only
  unless push is required.
- **HTTPS**: provide one or more allowed hosts, a username, and a token/PAT. The askpass helper
  releases the token only for an exact host match and only over `https://`; a changed remote or a
  non-allowlisted host fails closed. Use a fine-grained token with the smallest permissions and an
  expiry.
- **Apply**: Git settings apply on an explicit agent restart (the settings page shows "Restart
  required"). Fetch/push from the workbench before the restart use the previously materialized files.
  The web IDE terminal does not receive these credentials.
- **Test connection** is available on the application settings page. It runs the draft values through
  the runner's network-enabled one-shot sandbox (`git ls-remote`), defaults to `origin`, and does not
  save settings or write the app's managed directory. It requires a running app.
- **Image prerequisite**: SSH needs `git` and `openssh-client` in the app image. `agent-default` and
  images built from `ARG HANSE_BASE` on the current base include them; a custom image that does not
  inherit the base must install `openssh-client`. The coordinator/runtime image also needs
  `ssh-keygen` for save validation.
- **Materialized files**: the coordinator writes each app's managed credential set under
  `<mounts>/<project>/<app>/git/` (`config`, `ssh`, `askpass`, plus optional `id`, `known_hosts`,
  `token`, `username`, `https_hosts`) and binds it read-only at the fixed app-visible path
  `/run/hanse/git/app/`. The agent can read its own credentials by design; scope keys and tokens
  accordingly.
- **Add-app clone**: when an application is added from a remote, the coordinator clones it with
  the target project's effective `global` + `project` git credential (never `app` scope, which does
  not exist yet). SSH remotes require an SSH credential and fail with a clear "no SSH git credential
  is configured for this project" message; HTTPS remotes use the token when configured and
  otherwise clone public repositories normally; `git://` is unchanged. The credential is written to
  a short-lived `0700` directory under the coordinator temp root, with the same wrapper/askpass and
  child-env allowlist as fetch/push, and removed after the clone. Every branch uses the git env
  allowlist with an empty `HOME` and does not spread `process.env`; a plain clone writes no
  credential files. Remotes containing `?` or `#` are rejected as potentially credential-bearing.
  A missing or unreadable credential fails before any clone. There is no ambient fallback.
- **No ambient credential**: there is no runner/global git credential fallback and no custom CA
  setting. A private CA belongs in the app image trust store. Local status/switch/commit work without
  a network credential; fetch/update/push fail with a clear configuration message.
- **Trusted remotes only**: repository hooks are disabled by command-line config in the one-shot
  container, but `git fetch --all --prune` still contacts every remote configured in the application
  repository. Agents run repository code under the trusted-repository model.

## SSH host access

The coordinator can hold operator SSH hosts and expose them to selected applications through the
`hanse` MCP server. The private keys stay in `state/hanse/coordinator.db` (AES-256-GCM); they are
never mounted into app containers, and the `hanse mcp` shim only forwards tool calls.

- Open `/ssh` (operator login) and add a host: name, address, port, user, private key, optional
  remote root, and whether the app must ask for approval. The page shows the derived client public
  key so it can be installed in the remote `authorized_keys`.
- Use **Test** to authenticate and pin the host key. A changed host key fails closed; use **Test &
  prepare re-pin**, compare the old/new fingerprints, and submit the new fingerprint. Changing the
  address or port clears the pin and requires a fresh test.
- On the same page, select project/application and check the allowed hosts. A host with approval
  enabled asks the operator on first use; the request appears in the chat workspace (5-second
  polling) and on `/ssh`. Approving creates an idle grant (30 min idle, 8 h maximum); the next calls
  reuse it until it expires or is revoked. Rejecting starts a 60-second cooldown.
- The agent gets `ssh_list_hosts`, `ssh_exec`, `ssh_upload`, and `ssh_download`. Commands are
  non-interactive and arbitrary as the SSH user; use a least-privilege deploy user. Upload/download
  are capped at 50 MiB, use SFTP, and are confined to the app directory and the host's remote root.
  Each allowed pair is capped at 120 operations per hour; over the cap the tool returns
  `ssh_rate_limited`, so batch related commands and files into one call.
- **Do not target the coordinator host** or any host that can read `/data/state` or the Docker socket
  with a key that the agent can use: an SSH shell there is equivalent to coordinator/host access.
- Every operation, host change, test, re-pin, grant revoke, and approval decision is in the SSH audit
  table. `ssh_audit` is readable from `/ssh`; it is not exposed to agents.
- No new environment variables are required. The coordinator image includes `ssh-keygen` for key
  validation; the `ssh2` npm package is used for connections.
- **Restart each existing app after upgrading** so it refreshes `tools/list` and picks up the 600 s
  `hanse` MCP timeout. No app image rebuild is needed.

## Troubleshooting

- **Permission denied under `/data/state`, `/data/workspace`, `/data/agents`, or the mounts root**:
  the bind mounts are not writable by uid 1000. Run
  `sudo chown -R 1000:1000 workspace state agents mounts`.
- **Port already allocated**: change `HANSE_PORT`, or stop the process using 8787.
- **`pull access denied` for GHCR**: the package is private or you are not signed in. Run
  `docker login ghcr.io`, or make the package public in its GitHub package settings.
- **`exec format error` / wrong architecture**: check `uname -m`. The published images currently
  support `linux/amd64`; build locally for another architecture.
- **`auth.json` is read as a directory**: the host file did not exist when Docker created the bind
  mount. Create/authenticate the host file first, then recreate the container.
- **Container restart loop**: `docker compose logs --tail=50 hanse`. Permission errors and an
  unreadable `auth.json` are common causes.
- **IDE shows a blank page or disconnects**: check `docker compose logs ide`; make sure the coordinator
  can resolve the `ide` service and that a reverse proxy forwards WebSocket upgrades for `/ide/`.
- **Operator terminal does not connect**: confirm the app is running, open it from the application
  page while signed in, and check `docker compose logs hanse runner`. A reverse proxy must forward
  WebSocket upgrades for `/api/apps/*/terminal`, not only `/ide/`.
- **Agent fails to start**: confirm a provider key or host `auth.json` is configured, then inspect the
  instance logs from the app page. `HANSE_AUTH_FILE` is only set by the host-auth overlay.
- **`Agent error: Model not found`**: the selected `llm.model` is not an ID the provider exposes (for
  example `deepseek/deepseek_flash` instead of `deepseek/deepseek-flash`). Fix the setting at the
  narrowest scope; the next message uses it without a restart.
- **`omo_profile_write_failed` / `omo_profile_unavailable`**: `/home/coder/.omo` and its `omo.jsonc`
  must be writable by uid 1000 and contain valid JSON. The image prepares this directory; overriding
  the user or home directory can break it.
- **Built-in search warning**: built-in search depends on the OMO baseline. Without OMO, select the
  DeepSeek web driver or leave search disabled.
- **CodeGraph MCP missing**: the image sets `HANSE_CODEGRAPH_BIN`. Queries return no data until the
  application repository is indexed with `codegraph init`.
- **`git clone` fails with a TLS error**: the image includes `git` and CA certificates; a corporate
  proxy may need its CA mounted into the container.
- **SSH add-app clone fails**: configure an SSH credential at the target project (or global) scope
  in Settings -> Git, using a deploy key for that repository. The clone runs synchronously in the
  coordinator container, so it needs `git`, `openssh-client`, and a writable/executable temp root;
  a `noexec` `/tmp` mount cannot run the wrapper. A missing key now reports "no SSH git credential
  is configured for this project" and a wrong key reports git's sanitized
  `Permission denied (publickey)` instead of a bare command failure. Stale `hanse-git-clone-*`
  directories are swept at `serve` startup (default one hour); inspect them only if a crash leaves
  a directory behind.
- **Git push/fetch fails**: configure SSH or HTTPS in Settings -> Git at the app/project/global
  scope (or use Test connection on the app page), confirm a restart was applied, and check host-key
  trust and the token's repository/permissions. Inspect `docker compose logs runner`; there is no
  `HANSE_GIT_*`/`HANSE_HOST_GIT_DIR` environment to check. Confirm the app image provides
  `openssh-client` for SSH. Check the effective commit identity with
  `docker compose exec <app-container> git -C <app-dir> var GIT_AUTHOR_IDENT`.
- **Application page says "Not a repository root"**: the app directory is inside a larger git
  repository. Move the repository root to the app directory or use the IDE.
- **Old containers after an upgrade**: `docker compose up -d --remove-orphans`.
- **Settings show "Restart required"**: settings never restart agents. Use the restart action; an
  active turn is interrupted and sessions are kept.
- **SSH tools missing after upgrade**: restart the application so opencode refreshes `tools/list`
  and the 600 s MCP timeout. No new agent image is required.
- **SSH host key mismatch**: the host key changed. Use Test & prepare re-pin, compare the old/new
  fingerprints, then submit the new fingerprint; never disable host-key checking.
- **SSH approval not shown in chat**: open `/ssh`; approvals are app-scoped and also listed there.
  The chat polls every 5 seconds while open.
- **SSH key validation fails**: the coordinator image must have `/usr/bin/ssh-keygen`; check
  `docker compose exec hanse which ssh-keygen`. Passphrase-protected keys are rejected in v1.

## Maintainers: publishing to GHCR

`.github/workflows/publish.yml` builds all five images (`hanse`, `hanse-agent-base`,
`hanse-agent-default`, `hanse-agent-ide`, and `hanse-runner`) for `linux/amd64` by default (arm64
via manual dispatch) and pushes to `ghcr.io/<owner>/...` on every push to `main`, on `v*` tags, and
on manual dispatch.

The workflow is gated: `verify` runs lint, the sensitive-data check, typecheck, tests, and the build;
`docker-verify` builds every target without pushing; only then does the `publish` matrix push. After
a partial or complete publish, `verify-images` retries manifest inspection for propagation, checks
all five `sha-<full>` tags, extracts each digest with `docker buildx imagetools inspect`, and uploads
`digests.txt` as the `image-digests` artifact. A missing tag or digest fails that run.

Tags produced:

- `main`, `sha-<short>`, and `sha-<full>` for branch builds.
- `latest` on the default branch.
- `0.1.0` and `0.1` for a `v0.1.0` tag.

The workflow uses `GITHUB_TOKEN` (`packages: write`), so no long-lived registry secret is needed.
GitHub Packages requires the image name to be lowercase; the workflow computes it from
`GITHUB_REPOSITORY`.

Package visibility is a one-time package setting, not a workflow permission. After the first publish,
check **Package settings -> Change visibility** and make the package public if anonymous pulls fail.
A package linked to a public repository may already be public; verify with
`docker pull ghcr.io/<owner>/hanse:latest` without logging in.

Local publish:

```bash
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <user> --password-stdin
VERSION=$(node -p 'require("./package.json").version')
REVISION=$(git rev-parse HEAD)
docker buildx build \
  --platform linux/amd64 \
  --target runtime \
  --build-arg VERSION="$VERSION" \
  --build-arg REVISION="$REVISION" \
  -t ghcr.io/arkaneman/hanse:dev \
  --push .
```

The `Dockerfile` pins every external component. To upgrade one, bump the matching `ARG`, rebuild,
and run the container smoke test against `/healthz`, `/readyz`, `/login`, the assets, and `/ide/`.

## Known limits

- Pre-alpha, single operator, trusted-LAN threat model. See
  [`docs/current-state.md`](current-state.md#known-limitations-and-residual-risks) for the full list.
- Agents share the coordinator uid inside the container and can read `state`; they are not a sandbox.
- Database migrations are forward-only.
- The deployment lock is advisory and single-host. It cannot stop a runner call that already
  outlived a coordinator timeout, and the CLI image commands are outside the quiescence counter.
- Async restart claims are persisted, but recovery runs on the next coordinator start: an app
  interrupted between `202` and completion stays stopped until that startup recovery finishes.
- `--online` migrations are limited to additive/expand changes; destructive or exclusive migrations
  still need the offline startup path, and an older coordinator still refuses a newer schema.
- App containers are zombie-free by construction (Docker init plus bounded MCP/coordinator state),
  but `opencode`'s own session/runtime memory is outside Hanse's control. An app that reaches its
  configured memory cap can still be OOM-killed; restart it and inspect the runtime history instead
  of raising the cap as a workaround.
- The image is large (code-server, `opencode`, OMO, and CodeGraph are bundled).
- `latest` moves with `main`; pin a tag for production.
