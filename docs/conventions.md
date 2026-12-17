# Conventions

## `.hanse/` marker directory

A `.hanse/` directory marks both projects and applications. The file inside distinguishes them:

- **Project root**: `.hanse/project.yaml`
- **Application root**: `.hanse/app.yaml`

`opencode` uses `.opencode/`; `.hanse/` is coordinator metadata and is never read by `opencode`.

## `.hanse/project.yaml`

```yaml
id: 3f1c9b7a-1c2d-4e5f-8a9b-0c1d2e3f4a5b   # stable uuid, keys runtime state
name: demo-project
base_branch: main                            # default: main
shared:                                      # optional shared docs
  - shared/AGENTS.md
apps:
  - path: apps/web                           # relative to the project root
    remote: git@github.com:example/web.git   # optional
    kind: web                                # optional
```

Every `shared` path is materialized into the application state and injected as an instruction file
into each application in the project. Relative paths resolve against the project root; absolute paths
must stay inside the workspace. Missing paths are skipped.

## `.hanse/app.yaml`

```yaml
name: web            # human-readable application name
kind: web            # optional
contract: AGENTS.md  # application instruction file, relative to the app directory
ports:               # optional named ports
  http: 3000
setup: npm install   # optional setup command
build:               # optional per-app image environment
  dockerfile: Dockerfile   # explicit path relative to app dir; effective default Dockerfile
  args:                     # optional Dockerfile build arguments, hashed into spec v3
    NODE_VERSION: "22"
  base: base                # optional Dockerfile base: default | base; no schema default
  packages:                 # optional declarative package layer (npm/pip)
    npm:
      - amxx-builder@~1.8.0
      - some-tool@git+https://github.com/example/some-tool.git#v2.1.0
    pip:
      - some-lib>=2,<3
```


`contract` resolves relative to the application directory and is injected into that application's
instructions; it defaults to `AGENTS.md`.

The Dockerfile is a complete Dockerfile. It is resolved under the app directory with `realpath`
containment (no `..`, absolute paths, or escaping symlinks); an invalid manifest or Dockerfile marks
the app image `error` without failing project registration.

The build-spec hash is version 3 and covers the Dockerfile bytes, the `.dockerignore` bytes, the
sorted build args, and the resolved base kind. The base reference/tag/digest is excluded, so a
harmless tag move does not mark an app stale; base drift is compared separately by manifest digest. A
stored version-1 or version-2 hash is never compared with a version-3 hash. A legacy v1 row is
recomputed only when its historical full reference is reconstructable; a v2 row is recomputed with the
historical v2 algorithm (no `.dockerignore`). Otherwise hash drift stays `unknown` until the next
successful build.

An optional `.dockerignore` at the app root filters the build context with Docker's pattern rules.
Top-level `.git`, `.codegraph`, `node_modules`, `state`, `agents`, `.cache`, `.mise`, and the generated
`.opencode/node_modules` are a hard floor and cannot be re-included. The Dockerfile and `.dockerignore`
are always included, and a symlink or special file is rejected only when it survives the ignore rules.

Base selection is `build.base` when set, otherwise the Dockerfile's final-stage root `FROM`:

- `base: default` uses the configured default agent reference (including
  `HANSE_AGENT_IMAGE_DIGEST`, when set).
- `base: base` uses `HANSE_AGENT_BASE_IMAGE`; a missing value is a configuration error, never a
  silent default.
- With no `build.base`, the final stage is resolved to its root external `FROM` through stage aliases
  and build args. A root that consumes `${HANSE_BASE}` is `default`, a literal root is `explicit`
  (the stored reference is that literal), and an unresolved or cyclic root is `unknown`. Only the
  final-stage root is classified; `--platform` does not change the identity.
- `HANSE_BASE` is coordinator-owned and is passed to the build. A manifest build arg named
  `HANSE_BASE` is a configuration error.
- A set `build.base` whose resolved root ignores `${HANSE_BASE}` is rejected with a bounded `400`
  `base_mismatch`; the check applies to the resolved root, not the final-stage text.

Base kinds are recorded as `default | base | explicit | unknown`. A built image records its base ref,
kind, and digest; an `unknown` base has no base-driven verdict. Identity is split into two domains
that are never compared: applied-versus-target uses Docker image IDs, and base drift uses manifest
digests from `RepoDigests`. Tags and `Config.Image` are never identities, and an unresolvable value is
`unknown` rather than a false `current`.

### Declarative packages

- Effective mode: Dockerfile mode when `build.dockerfile` is explicitly set or a regular default
  `Dockerfile` exists at the app root; otherwise packages mode when at least one requirement is
  present; otherwise default image. Dockerfile wins when both are declared and emits warning
  `PACKAGES_IGNORED_BY_DOCKERFILE`. Unknown package-manager keys warn (`UNKNOWN_PACKAGE_MANAGER`) and
  are ignored; an unknown-only declaration leaves the app on the default image.
- Packages mode accepts only installer keys `npm` and `pip` (adapters are extensible), at most 200
  requirements per manager, 2048 characters per requirement, and 32 KiB normalized plan JSON.
  Requirements normalize/trim/sort; duplicate package names with different ranges are errors.
- Registry requirements use native npm/uv syntax. Git requirements must be HTTPS with explicit
  package name and optional ref: `name@git+https://host/path[#ref]` (npm) or
  `name[extras] @ git+https://host/path@ref[#subdirectory=path]` (pip). SSH, local paths,
  credentials-in-URL, plain HTTP, and npm `#semver:` ranges are rejected. Mutable refs resolve to
  full commit SHAs in the lock; installs use the locked commits.
- `build.base` and `build.args` are Dockerfile-only; setting either with effective packages and no
  active Dockerfile is a manifest error (`PACKAGES_BASE_UNSUPPORTED` / `PACKAGES_ARGS_UNSUPPORTED`).
- Packages build-spec hash is version 4; Dockerfile hash remains version 3. Package installs use the
  shared `PACKAGES_RECIPE_VERSION` (`packages-v1`); a recipe bump intentionally rebuilds packages
  apps. Package drift is explicit-check only; no background resolver runs. Build history/log APIs are
  human-only same-origin (`/api/apps/:app/image/history`, `/image/history/:id/log`). Runner API 5 is
  required for packages endpoints; `hanse images build` stays Dockerfile-only (v1 limitation).

## Naming and portability

- Use **relative paths** everywhere (manifests, shared docs) so the tree can be moved.
- The application key is the **last segment of the application path** (`apps[].path` in
  `.hanse/project.yaml`), not the `.hanse/app.yaml` `name`. The `name` is a human-readable label. The
  coordinator assigns a per-clone instance identity in its own state, so the same application can be
  cloned into more than one project with separate clones.
- Keep coordinator-specific files inside `.hanse/` so repository roots stay clean.

## Settings

Settings are **not** stored in `.hanse/` manifests. Global, project, and application settings and
encrypted model-provider keys live in the coordinator SQLite database (`settings` and
`provider_keys` migrations). Missing rows inherit; `null`/`cleared` is an explicit empty override.
Provider keys are never written to YAML, the project repository, or the opencode config overlay.

Git identity and git credentials are also Settings, not manifests: `git.user.name`/`git.user.email`
live in `settings`, and per-scope SSH/HTTPS credentials live encrypted in `setting_secrets`
(migration v8). They are materialized into the application HOME at start; do not commit them to
`.hanse/project.yaml`, `.hanse/app.yaml`, a Dockerfile, or a repository `.git/config`.

Handoff approval policy is coordinator DB state in `handoff_policies`, not a manifest. A project
default and directed pair rules select dispatch/reply approval; repository `.hanse/` files never carry
approval rules.

Agent skills are also Settings, not manifests. A managed skill is a bundle: a generated `SKILL.md`
plus flat `references/<slug>.md` files, with optional license/compatibility and a metadata map. The
coordinator stores the bundle in the `skills` and `skill_references` tables (migration v13) at
global, project, and application scope, resolves global -> project -> application by name, and
materializes the complete bundle into each instance's config root at agent start. Do not add skill
content to `.hanse/`, and do not treat a repository `.opencode/skills` directory as the managed
registry: it is user content that the coordinator never reads or modifies, and a same-named entry
there is reported as a collision rather than overridden.

## Runtime layout (outside repositories)

Coordinator state lives under `$XDG_STATE_HOME/hanse/` (`coordinator.db`, `secret.key`, and the
coordinator's own records). It is never mounted into agents.

Per-app agent state lives outside the coordinator state, under `HANSE_AGENTS_HOME` (default
`~/.local/state/hanse-agents`; Compose uses `/data/agents`). Bind sources (attachments and managed
git credentials) live under `HANSE_HOST_MOUNTS`, not in the app-writable agents tree; the app sees
them only as read-only leaves at the unchanged container paths.

```text
<projectId>/<appKey>/
├── home/                  HOME, .omo profile, tool config (git credentials are a read-only mount)
├── data/ state/ cache/    XDG data/state/cache and opencode DB
├── config/                XDG_CONFIG_HOME
│   └── opencode/
│       ├── skills/<name>/SKILL.md   coordinator-materialized managed bundle
│       ├── skills/<name>/references/<slug>.md
│       ├── skill/                   legacy alias, always emptied
│       ├── .hanse-skills-initialized
│       └── skills-replaced/         first-materialization preserve area
├── tmp/                   per-app TMPDIR
├── mise/                  per-app toolchain cache
└── mcp-token              per-app MCP token (0600)
```

The `config/opencode/{skill,skills}` roots are Hanse-owned per-instance state, not user or agent
workspaces. Every agent start rebuilds the effective set after the old container is gone, and
materialization recreates an effective `<name>/` subtree rather than trusting existing files.

The coordinator writes the Git settings (`config`, `ssh`, `askpass`, and optional `id`,
`known_hosts`, `token`, `username`, `https_hosts`) to
`<HANSE_HOST_MOUNTS>/<projectId>/<appKey>/git/` and binds it read-only at the app-visible
`/run/hanse/git/app/`; operator attachments are read-only at `/run/hanse/attachments/`. The runner
mounts the same git leaf read-only for one-shot git; the mounts root is never app-writable. The
legacy `<projectId>/<appKey>/{attachments,home/.config/hanse/git}` paths inside the agents root are a
best-effort import source only.

The app directory remains under the workspace; only its runtime state lives under the agents root.
In B1, the runner mounts the app directory at `/data/workspace/<project>/<app>` and only that app's
agents root at `/data/agents/<project>/<app>` into its container. The runner reads the host agents
volume read-only for per-app passwords; the app container never sees coordinator state or the IDE
volume. The IDE sees the workspace only.

`.hanse-runtime/` (gitignored) may be used as a local override during development.
