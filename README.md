# Hanse

[![CI](https://github.com/ArKaNeMaN/hanse/actions/workflows/ci.yml/badge.svg)](https://github.com/ArKaNeMaN/hanse/actions/workflows/ci.yml)
[![Container](https://img.shields.io/badge/container-ghcr.io%2Farkaneman%2Fhanse-blue)](https://github.com/ArKaNeMaN/hanse/pkgs/container/hanse)

**Run a team of AI coding agents on your own machine - without losing control of their workspaces,
credentials, or conversations.**

Hanse is a self-hosted workbench for running multiple [`opencode`](https://opencode.ai) coding
agents side by side. Each application gets its own isolated container, workspace, state, and
session history. Everything else - chat, a web IDE, app previews, git, SSH, skills, and
agent-to-agent handoffs - lives behind one web UI.

Running one coding agent is easy. Running several across real projects gets messy fast: separate
terminals, duplicated credentials and toolchains, orphaned sessions, and no safe way for agents to
coordinate changes without stepping on each other. Hanse turns that into a single control plane.

> **Status: pre-alpha.** The core is functional and ready to try, but features and APIs may change.
> Linux `x86_64` is the production target; Windows is supported through WSL2.

## Why Hanse?

- **Isolated applications.** Every application runs its own `opencode` container with a separate
  workspace, state, sessions, network, and memory/CPU limits. App containers cannot reach each
  other or the IDE, and they get no Docker socket, coordinator state, or operator token.
- **Agents can work together.** An agent can ask a sibling application for a change through
  structured MCP tools. Hanse queues the request, enforces your `auto` / `approve` / `deny` policy,
  starts the target when needed, and delivers the reply back into the source chat - like independent
  teams exchanging tickets.
- **Chat built for real work.** Streaming sessions, tool-call and diff rendering, inline images and
  file attachments, Mermaid diagrams, session tree, context usage, and manual or automatic
  compaction. Local `opencode` instances (1.18-1.19) on your LAN can connect through an outbound
  plugin and appear in a separate **Local** workspace reusing the same chat UI.
- **One place for the whole fleet.** Create projects, add applications by path or `git clone`,
  follow handoffs, inspect logs and memory metrics, and open the embedded code-server IDE or an
  operator terminal on demand.
- **Developer workflow included.** A per-app git workbench, encrypted provider and git credentials,
  SSH hosts with per-app allowlists and SFTP, app previews at `/preview/...`, and optional custom
  per-app images built from `.hanse/Dockerfile`.
- **Settings that do not require editing configs.** Global, project, and application scopes for
  models, custom OpenAI-compatible providers, skills, git, SSH, and UI preferences, with provider
  keys encrypted at rest. A built-in master agent can administer Hanse itself from chat.
- **Predictable self-hosting.** Docker Compose deployment, explicit restart semantics, idle
  auto-stop for agents, memory diagnostics, and documented backup, restore, and upgrade flows. No
  GPU is required: model inference runs at your configured provider.

## How it works

The stack has four kinds of containers:

- `hanse` - the coordinator: web UI, HTTP API, MCP servers, and chat.
- `hanse-runner` - owns the Docker socket and creates one isolated app container per application.
- `hanse-ide` - a shared code-server IDE, created stopped and started on demand when you open `/ide/`.
- `hanse-app-<project>-<app>` - one container per application, created lazily on first use.

Only the coordinator publishes a host port (`127.0.0.1:8787` by default). The IDE, previews, and
app terminals are proxied through it. Hanse is a single-operator workbench for a trusted host or
LAN; it is not multi-tenant.

## Requirements

| | Minimum | Recommended |
| --- | --- | --- |
| Host | Linux `x86_64`, or Windows `x86_64` with WSL2 | Linux `x86_64` |
| CPU | 2 cores | 4+ cores |
| RAM | 4 GB | 8-16 GB |
| Free disk | 20 GB | 40+ GB on SSD |
| Browser | Current browser with WebSocket support | Same |

- **Container runtime:** Docker Engine 24+ with Compose v2 and a rootful daemon (rootless Docker is
  not supported). Install guides: [Docker Engine on Linux](https://docs.docker.com/engine/install/)
  and, on Windows, [WSL 2](https://learn.microsoft.com/en-us/windows/wsl/install) plus
  [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) with
  [WSL 2 integration](https://docs.docker.com/desktop/wsl/). A rootful Docker Engine inside WSL
  also works.
- **Model access:** an API key from an
  [opencode-supported provider](https://opencode.ai/docs/providers/) (add it in Hanse settings), or
  an existing host `opencode` login.
- **Network:** outbound HTTPS to GHCR, `models.dev` (or `HANSE_MODEL_CATALOG_URL`), your model
  provider, and your git remotes; outbound SSH for configured SSH hosts.
- **Images:** published for `linux/amd64`; on arm64 hosts, build them locally.

Each app container is capped at 2 GB RAM and 2 CPUs by default (`HANSE_APP_MEMORY_MB`,
`HANSE_APP_CPUS`). The five images take roughly 7-8 GB, and the `agents` volume grows by about
1-2 GB per app as toolchains are installed. For 1-3 apps at the default cap, plan for 4 cores / 8 GB
RAM / 40 GB free; for 5+ apps or frequent builds, 8 cores / 16 GB RAM / 80 GB free.

## Quick start

The same commands work on Linux `x86_64` and inside WSL2. Run them in a normal user directory on
the Linux filesystem. On WSL, use your WSL home directory (for example `~/hanse`), not `/mnt/c/...`.

```bash
mkdir -p ~/hanse && cd ~/hanse
curl -fsSLO https://raw.githubusercontent.com/ArKaNeMaN/hanse/main/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/ArKaNeMaN/hanse/main/.env.example
cp .env.example .env

TOKEN=$(openssl rand -hex 32)
RUNTIME_TOKEN=$(openssl rand -hex 32)
ROOT=$(pwd)
sed -i.bak \
  -e "s|^HANSE_OPERATOR_TOKEN=.*|HANSE_OPERATOR_TOKEN=$TOKEN|" \
  -e "s|^HANSE_RUNTIME_TOKEN=.*|HANSE_RUNTIME_TOKEN=$RUNTIME_TOKEN|" \
  -e "s|^# HANSE_HOST_WORKSPACE=.*|HANSE_HOST_WORKSPACE=$ROOT/workspace|" \
  -e "s|^# HANSE_HOST_AGENTS=.*|HANSE_HOST_AGENTS=$ROOT/agents|" \
  -e "s|^# HANSE_HOST_MOUNTS=.*|HANSE_HOST_MOUNTS=$ROOT/mounts|" \
  .env && rm -f .env.bak

mkdir -p workspace state agents mounts
sudo chown -R 1000:1000 workspace state agents mounts

# Pull the Compose services and the per-app agent/base images, then start.
docker compose --profile ide pull
set -a; . ./.env; set +a
docker pull "${HANSE_AGENT_IMAGE:-ghcr.io/arkaneman/hanse-agent-default}:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}"
docker pull "${HANSE_AGENT_BASE_IMAGE:-ghcr.io/arkaneman/hanse-agent-base}:${HANSE_AGENT_TAG:-${HANSE_TAG:-latest}}"
docker compose up -d
docker compose --profile ide create ide

echo "Operator token: $TOKEN"
```

Open <http://127.0.0.1:8787> and sign in with the operator token printed above (it is also stored
in `.env`).

Then:

1. Open **Settings -> Providers**, add a model provider API key, and select a model.
2. Open **Projects -> New project** to create your first project.
3. Add an application by path or `git clone`.
4. Open the application's **Chat**, **IDE** (`/ide/`), or **Terminal** to start working.

The IDE container is created stopped; opening `/ide/` starts it on demand, and it stops after one
hour without activity. By default Hanse listens only on `127.0.0.1:8787`. To expose it on a trusted
LAN, set `HANSE_BIND=0.0.0.0` in `.env`; use a TLS reverse proxy for anything beyond a trusted LAN.

For full deployment, operations, backups, upgrades, LAN/TLS setup, and troubleshooting, see
[`docs/deployment.md`](docs/deployment.md).

## Documentation

- [`docs/current-state.md`](docs/current-state.md) - what is implemented right now (canonical).
- [`docs/deployment.md`](docs/deployment.md) - deployment, operations, backups, upgrades, LAN/TLS.
- [`docs/conventions.md`](docs/conventions.md) - `.hanse/` project and application manifests.
- [`docs/journal/0001-core.md`](docs/journal/0001-core.md) - stage-by-stage history and decisions.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) - development setup and contribution guidelines.

## Development

Requires Node.js >= 22.12.0 (CI and images use Node 22) and npm.

```bash
npm install
npm run typecheck
npm test
npm run lint
npm run build
node dist/index.js --help
```

The Vue client lives in `ui/` and builds into `assets/ui/`. Run it with `npm run dev:ui` and start
the coordinator with `HANSE_UI_DEV_URL=http://127.0.0.1:5173`. For source builds of the Docker stack
and image publishing, see [`docs/deployment.md`](docs/deployment.md).

Build the stack from source with the Compose overlay:

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

## License

[MIT](LICENSE) © 2026 ArKaNeMaN.

Third-party components and their licenses are listed in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
