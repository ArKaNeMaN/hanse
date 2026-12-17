# Design - Declarative application packages and shared image artifacts

Status: **implemented and verified locally (2026-12-17; journal 0068); not deployed.** Design review
`oracle` PASS (round 4) and plan review `momus` OKAY WITH FIXES are recorded below. Owner decisions
and the approved Variant C UI are implemented.
Owner decisions and the approved Variant C UI are fixed. Scope: a declarative
`build.packages` app-image mode for npm and pip (including HTTPS git sources), a resolved per-build
lock, globally reused package-layer image artifacts, durable build history, and the approved Image
block redesign. Out of scope: a repository-committed lock file, non-npm/pip package managers,
private registry/git credentials in builds, and background package update polling.

## 1. Problem

Every application with the same runtime toolchain, for example every application using a package
builder, duplicates a Dockerfile. The toolchain image is pinned in each application, so updating it
means touching many repositories, and the application becomes coupled to the Hanse base image
version it started from. Many applications also install the same package at the same resolved
version and build byte-identical environment layers that are currently stored per application.

The feature lets an application declare package requirements in `.hanse/app.yaml` instead of a
Dockerfile, builds the package layer on top of the current default agent image, records exact
resolved versions in build metadata, and shares one local image artifact between every application
that resolved to the same content.

## 2. Goals and non-goals

- An application without an active Dockerfile can declare npm and pip requirements in
  `.hanse/app.yaml` and get an image built by Hanse.
- The manifest does not pin a Hanse image version. A package layer builds on the default agent
  image in force at build time; a base change marks the application rebuild-required.
- Builds install exact locked versions/commits; mutable ranges are resolved only at build or
  explicit check.
- Identical package-layer artifacts are built once and reused globally across applications and
  projects on the same runner/coordinator host, keyed by actual resolved content, not declared
  ranges.
- The package manager set is extensible; npm and pip are implemented now.
- Warnings, not hard failures, cover Dockerfile precedence and unknown package-manager keys.
- Full build logs and detailed build history are durable and visible in centered dialogs.

Non-goals: repository lock file (deferred); background registry polling/auto-rebuild; apt/apk,
mise-managed toolchains, or arbitrary shell setup in `build.packages`; private registry/git
authentication in builds; sharing Dockerfile-mode images; auto-restarting running agents; package-
mode builds through the legacy `hanse images build` CLI (that command remains Dockerfile-mode-only
and skips packages-mode applications; packages build actions are available through the coordinator
UI/API, documented as a v1 CLI limitation).

## 3. Manifest, modes, and precedence

```yaml
build:
  packages:
    npm:
      - amxx-builder@~1.8.0
      - some-tool@git+https://github.com/example/some-tool.git#v2.1.0
    pip:
      - some-lib>=2,<3
      - another @ git+https://github.com/example/another.git@v1.4.0#subdirectory=python
```

- `build.packages` maps package-manager keys to ordered requirement lists. Each manager adapter
  validates/normalizes its list. Entries are trimmed, empty rejected, exact duplicates removed, and
  remaining entries sorted. The same package twice with different requirements in one manager is a
  manifest error.
- Manager keys are open-ended (`npm`, `pip` implemented); the schema records unknown keys instead
  of rejecting them. Unknown manager keys are ignored with warning `UNKNOWN_PACKAGE_MANAGER`. If
  only unknown keys are present, there are no effective packages: no custom build is configured,
  the default image is used, and the warning remains visible.
- `build.args` and `build.base` belong to Dockerfile mode. With effective packages and no active
  Dockerfile, `build.base` and `build.args` are manifest errors (`PACKAGES_BASE_UNSUPPORTED`,
  `PACKAGES_ARGS_UNSUPPORTED`); mode/error resolution happens after filesystem inspection, not in
  the pure schema parser.
- `build.dockerfile` becomes optional in the schema (no schema-default value) so an explicit path
  is distinguishable from the effective default. Resolver behavior when `build.dockerfile` is
  absent is unchanged: the effective default path is `Dockerfile` relative to the application
  directory, matching current schema/conventions. The runner default path is aligned to the same
  value. Explicit `build.dockerfile` still resolves and fails if missing.

Effective mode is computed during manifest inspection with typed warnings:

1. **Dockerfile mode**: `build.dockerfile` is explicitly set, or a regular `Dockerfile` exists at
   the effective default path. Dockerfile is authoritative. If `build.packages` is also present,
   packages are inactive with warning `PACKAGES_IGNORED_BY_DOCKERFILE` (not an error).
2. **Packages mode**: no active Dockerfile and at least one effective package requirement.
3. **None**: no active Dockerfile and no effective packages; default image behavior.

Inspection returns typed `mode` and `warnings[]` alongside errors. `build_mode` and the bounded
warnings JSON are persisted with the app image metadata so the app page and status view can show
them after restart without re-reading the manifest. Package-mode builds never write a generated
Dockerfile into the application directory.

## 4. Package managers and git sources

Each manager adapter validates/normalizes specs, builds resolver input, parses the resolver lock,
generates the install recipe, and declares its expected installer in the base image.

### npm

- Registry: `name` or `name@range` (npm semver, scoped allowed).
- Git: `name@git+https://<host>/<path>[#<committish>]`.
- Resolve and install through a dedicated prefix under `/opt/hanse/packages/npm` with a generated
  `package.json` and `package-lock.json`; use `npm ci --omit=dev` from the lock. Expose binaries on
  `PATH` after system paths (system tools keep precedence) and libraries via `NODE_PATH`. Never
  mutate the base image's global npm tree. npm git entries are repository-root only.

### pip

- Registry: PEP 508 requirement with optional extras/version specifier.
- Git: `name[extras] @ git+https://<host>/<path>@<committish>[#subdirectory=<path>]`.
- Resolve with `uv pip compile` to a hashed requirements lock; install with
  `uv pip install --require-hashes` into the image's Python environment.

### Git rules

- HTTPS only. Reject SSH, `file://`, local paths, URL-embedded credentials, and plain HTTP.
  Builds receive no credentials; public repositories work, private ones fail fetch with a bounded
  error.
- Mutable refs (branch/tag/omitted default) resolve once to a full 40-char commit SHA. The lock
  records requested URL/ref, resolved commit, optional subdirectory, and any integrity value the
  installer lock provides. Installation always uses the resolved commit SHA, never the ref.
- npm `#semver:` git ranges and arbitrary git protocols are out v1. Git subdirectories are
  supported only where natively supported (pip).
- Resolved package metadata name must match the declared name; mismatch is a resolution error.
- Installing a git package executes lifecycle scripts just like a registry package; build-time trust
  is the same as Dockerfile mode. Resolution itself runs package managers with lifecycle scripts
  disabled.

## 5. Resolution, lock, build recipe, and network policy

1. Determine effective mode and normalized package plan from `.hanse/app.yaml`.
2. Resolve requirements in a one-shot resolver container based on the pinned default agent base
   image, with the configured build network, CPU/memory/pids limits, DNS/network timeout, and a
   bounded 120 s resolution timeout. No host bind mounts; lock output is written to stdout as
   canonical JSON, capped at 1 MiB per manager (and 2 MiB total). Resolver lifecycle scripts are
   disabled (`--ignore-scripts` / compile-only). Resolution failure/timeout/rate limit fails the
   action with typed error; previous image stays.
3. Canonicalize each manager lock (strip timestamps, temp paths, resolver noise; include lock
   format/tool version) and compute `lock_digest = SHA-256(canonical(...))`. Validate/parse the lock
   back into the manager's model; reject malformed/over-cap output.
4. Compute artifact key (section 6).
5. On reuse miss, generate a synthetic build context from the locked requirements and install
   recipe. Installation builds with the configured build network; exact locked versions/commits and
   integrity are used. Network is required to fetch locked artifacts; if a locked package/git source
   is unavailable, the build fails cleanly and keeps the previous image. The generated Dockerfile
   starts `FROM` the pinned immutable base identity (section 6), inherits the base entrypoint,
   `USER 1000`, contract tooling and env, and adds only the install layer plus `PATH`/`NODE_PATH`
   changes. Installer lifecycle scripts run in the build layer, same trust level as Dockerfile
   builds.
6. Run the existing no-network, read-only, cap-drop Hanse contract validation. Only a validated
   image becomes an artifact; failure keeps previous image/container and records a failed build.
   On build/validation failure the runner best-effort removes the failed candidate image/tag it
   produced (without touching any previously validated artifact image) and records cleanup errors
   in bounded logs; unreferenced candidates must not accumulate until explicit GC.

`recipe_version` is a constant owned by Hanse code covering install layout, commands, lock
canonicalization, resolver invocation, and generated Dockerfile shape. The pure recipe module
`src/packages/recipe.ts` is shared by coordinator and runner (single source owned semantically by
the package adapters): the coordinator validates/normalizes requirements, resolves locks,
canonicalizes and computes keys; the runner materializes the deterministic resolver/install
recipe from that shared module for the request's `recipe_version` (unsupported recipe version
fails closed). This avoids manager logic duplicated in the runner and keeps coordinator ownership
of adapter semantics. Changing `recipe_version` is a deliberate bump that marks packages-mode
applications rebuild-required. The runner resolves/verifies base pinning under its mutation gate
as specified in section 6; mismatch fails closed.

Input caps are concrete: at most 2 known managers, 200 requirements per manager, 2048 characters
per requirement string, and 32 KiB total normalized requirement JSON; at most 1 MiB per manager lock
and 2 MiB total. The resolver container uses `networkMode = buildNetwork`; if the configured build
network is `none`, packages resolve/install fails immediately with `PACKAGE_NETWORK_UNAVAILABLE`
(never silently uses another network).

## 6. Artifact identity, base identity, and reuse

### Canonical base identity

- Resolve the default agent image actual identity on the runner as:
  - `kind = "manifest"`, `value = <sha256 manifest digest>` when the local image has exactly one
    matching `RepoDigests` entry (or the configured reference is digest-pinned and resolved);
  - otherwise `kind = "image"`, `value = <sha256 Docker image ID>`.
- Artifacts store `base_identity_kind`, `base_identity_value`, `base_image_id`, `base_ref`,
  `base_digest` (nullable), and `base_kind` (`default`).
- Builds pin the base through an explicit runner-resolved reference that is valid for Dockerfile
  `FROM`:
  - manifest identity uses `FROM <ref>@<manifest digest>` (or the configured digest reference),
    resolved by the runner (inspect the exact digest reference, or `pull` that exact digest if
    missing) and verified that its local image ID equals `base_image_id`;
  - image-only identity (no manifest digest available) never emits a bare image ID in `FROM`.
    The runner creates an ephemeral runner-owned local tag `hanse-base-<64hex hash of image ID>`
    for the exact local `base_image_id`, verifies by inspect that the tag resolves to
    `base_image_id`, and uses `FROM hanse-base-<64hex>` in the generated Dockerfile. The tag is
    added only to that packages-build request's `allowedImages` and is removed after the build
    completes or fails under the runner mutation gate. If the exact base image is missing, the
    build fails `BASE_UNAVAILABLE` rather than retagging a moving default.
  The runner verifies the resolved `FROM` reference's image ID equals `base_image_id` before build
  under its mutation gate; a concurrent tag move cannot change the actual base. `DockerBuildRuntime`
  / packages build result also returns/report the resolved base image ID used, and mismatch fails
  closed. On runner startup/reconciliation (after loading/terminalizing build records), the runner
  best-effort removes every local `hanse-base-*` tag not belonging to a currently active build, so
  a crash cannot leave an ephemeral tag pinning an old base image; this cleanup uses the same
  mutation gate and is covered by tests.
- Packages-mode base drift compares the current canonical base identity with the artifact's
  recorded canonical identity (manifest digest preferred, image ID fallback). Dockerfile-mode base
  drift keeps its existing manifest-digest comparison unchanged.
- If neither identity is resolvable, packages build/check fails closed with `BASE_IDENTITY_UNKNOWN`.

### Artifact key

```
artifact_key = SHA-256( length-prefixed(
  "hanse-packages-artifact-v1",
  recipe_version,
  base_identity_kind,
  base_identity_value,
  lock_digest
) )
```

- Declared ranges are not part of the key. Two apps whose ranges resolve to the same full lock share
  the artifact. An artifact built when `~1.8.0` resolved to `1.8.0` never matches a new resolution
  of `1.8.3`.
- Reuse is global across projects/applications on the coordinator/runner host. Package layers
  contain no app source, secrets, or project data.
- Reuse requires the artifact row to exist, its local Docker ref to inspect to the **same
  `image_id`** recorded at validation (`ARTIFACT_IMAGE_MISMATCH` triggers rebuild/revalidate), and
  no active deletion/GC. A tag overwritten to another image is never trusted.
- Build action resolution precedence (closes the resolve-vs-replay fork):
  1. **Stored-lock repair path**: if packages mode is current, the app has a same-mode current
     version whose `spec_hash` equals the current manifest build-spec hash, the current canonical
     base identity equals that version/artifact's recorded base identity (no base drift), no
     pending lock drift is recorded, and the local artifact image is missing or its inspected
     image ID differs from the artifact's validated `image_id`, the build replays that version's
     stored lock and base identity without re-resolving ranges. If base drift exists, repair does
     not apply: normal resolution builds for the current base identity (section 8). It recreates the same key/ref. For manifest-backed
     bases, re-pull the exact digest; for local image-only bases, require that exact local image.
     If the recorded base or a locked package source is unavailable, fail with
     `BASE_UNAVAILABLE`/`PACKAGE_SOURCE_UNAVAILABLE` and do not silently rebase/upgrade under the
     old key.
  2. **Normal resolve/build path**: otherwise (local current image valid; or base drift/new
     canonical base identity; or manifest build-spec hash changed; or a pending lock update from
     explicit check exists; or no current same-mode version), resolve current ranges for the
     current base identity, compute the lock/key, reuse an existing artifact for that key
     (rebuilding from that stored lock/base identity if its local image is missing), or build and
     attach a new version. Build always clears pending lock state on success.
  These paths are mutually exclusive and deterministic; a plain build with an unchanged manifest
  but missing current artifact repairs the stored lock first, while a manifest change/check drift
  resolves new ranges.
- Same-key build requests coalesce on one coordinator in-flight packages build; waiters link to the
  same runner build ID and attach to the result (each app gets its own build-history record with
  result `reused` and reason `coalesced`; the leading record is `built` or `reused`, failed
  records are `failed`). Different-key builds follow the runner's existing one-active-build behavior
  (clear busy/409 response); no unbounded build queue is added. Coalescing uses a durable lookup of
  building packages records by artifact key plus the in-memory map, so a restart can still link to
  an active runner build; missing/terminal runner records terminalize linked app records without
  hanging (section 9).
- Artifact reuse from a valid local image requires the inspected image ID equality above; a valid
  artifact row whose local image is missing is rebuilt only through the repair/normal paths, never
  reused by tag alone. Failed candidate artifact images are cleaned by the runner per section 5.

## 7. Image model, storage invariants, lifecycle, rollback, and GC

New logical entities (physical migration designed with the database engineer; additive forward
migration):

- **Image artifact**: `artifact_key` (unique, canonical), recipe version, local `image_ref` tag
  (`hanse-artifact-<full key hash>`), validated `image_id`, base identity kind/value, base ref/
  kind/digest, `lock_digest`, bounded canonical lock JSON, top-level resolved summary, built-at,
  validated-at, origin app/build (nullable/deletable without cascading the artifact), timestamps.
  Artifact local images carry labels `hanse.artifact.key` and `hanse.recipe.version` and **no**
  `hanse.app.id` label. Artifact metadata retention: rows referenced by any app image version or
  by any retained build-history record stay; unreferenced rows whose last retained history record
  has expired (>30 days) are pruned together with their bounded lock JSON during GC/maintenance
  (bounded table/lock storage, no indefinite growth).
- **Application image version** additions: `artifact_key` nullable and `build_mode` for
  Dockerfile/packages mode; existing Dockerfile fields remain. Multiple app versions across apps
  may reference one artifact. Existing `UNIQUE(app_id, image_ref)` remains; each app version row
  stores the artifact's global `image_ref`. Artifact refs are only created/removed by the artifact
  lifecycle, never by per-app purge.
- **Build history record** (section 9): durable per app action, capped and pruned.

Ownership and GC:

- Artifact-protecting references are all `apps.image_ref`, all `app_image_versions.image_ref`
  (any app, current/rollback), running/starting container images, active build/validation targets,
  and in-flight artifact builds. Coordinator serializes image mutations (build/attach/rollback/check
  persistence/GC/delete) with its image mutation mutex, and persists artifact + app version before
  releasing the build, so GC cannot interleave between runner completion and attachment.
- Runner managed images include prefix `hanse-app-` (existing) and `hanse-artifact-` (new).
  `purgeApp(appId)` continues to delete only images labeled `hanse.app.id = appId`; shared artifact
  images are never purged by app deletion. Global GC removes an unreferenced artifact local image
  when no app version/current app/container/active build references it; artifact metadata rows stay
  while referenced by app versions or retained history and are pruned after history expiry as
  stated above.
- App deletion removes only that app’s versions/current refs; other apps keep the artifact alive.
- Retention: current + previous per app (existing two-version retention) plus running refs.
  Packages-mode version retention/pruning is per app; a shared artifact stays protected while any
  other app version references it.

Mode transitions and rollback:

- Rollback candidates are versions created in the app’s current effective `build_mode`.
  Cross-mode rollback (Dockerfile ↔ packages) is rejected (`ROLLBACK_MODE_MISMATCH`); history may
  show old records but rollback action is unavailable for another mode.
- Switching Dockerfile ↔ packages with an existing image keeps the old current image usable and
  marks the app `rebuild_required` until a build in the new mode succeeds; on success the old-mode
  current/previous version rows are pruned (refs released to GC).
- Switching to none uses the default image immediately, clears custom current ref and removes that
  app’s custom version rows (releasing refs to GC).
- Packages rollback restores the selected same-mode version’s artifact ref, artifact key, lock and
  base metadata, and requires the local image ID to match the artifact’s validated `image_id`; if
  missing/mismatched, fail closed with `ARTIFACT_IMAGE_MISSING` without switching the app. Existing
  Dockerfile rollback semantics remain unchanged. Manager rollback snapshot/restore
  (`#snapshotImageState`/`#restoreImageState`) and authoritative/image preflight queries must cover
  every newly persisted image field (`build_mode`, `image_artifact_key`, `image_lock_digest`,
  pending-lock fields, base identity fields, and version artifact/lock fields), so a failed
  in-place restart after rollback restores an exact consistent snapshot.
- Rebuild of a current packages artifact whose local image went missing follows the stored-lock
  repair path in section 6 only when the manifest build-spec hash is unchanged, no pending lock
  drift exists, and the canonical base identity is unchanged (no base drift); otherwise the normal
  resolve builds on the current base identity (so a base update rebuilds onto the new default base
  rather than replaying an unavailable old base). A normal build of changed ranges or after a
  check-pending lock update resolves a new lock.
- Pending lock-update lifecycle: clear `pending_lock_digest`/pending lock JSON/checked-at on (a) any
  successful packages build/adoption (the new current lock replaces it), (b) a successful check
  resolving the same lock, (c) manifest build-spec hash change or effective mode switch
  (`packages` ↔ Dockerfile ↔ none), (d) app deletion. A failed check or failed build leaves the
  pending fields unchanged unless the manifest inspection itself changed the spec hash (then they
  were cleared as invalid).

## 8. Status, drift, hashing, and explicit checks

- **Build-spec hash**: Dockerfile-mode rows keep the existing version-3 algorithm unchanged
  (exact compatibility with current rows). Packages-mode rows use hash version 4 with distinct
  prefix `hanse-app-build-spec-v4` and length-prefixed fields: normalized effective package plan
  (known manager keys, sorted requirements), `recipe_version`, and base kind `default`. Unknown
  manager keys/warnings are excluded from the hash. No migration/recompute of existing rows is
  needed.
- **Base drift**: packages mode compares canonical base identity as in section 6; Dockerfile mode
  keeps manifest-digest comparison. A new default image marks packages apps `rebuild_required`.
  Base drift excludes the stored-lock repair path in section 6: a build after a base update
  resolves/builds onto the current default base.
- **Lock drift**: only an explicit image check re-resolves manifest ranges and compares the
  resulting `lock_digest` with the current artifact lock. A different lock stores a bounded pending
  update (`pending_lock_digest`, pending lock summary/JSON, checked-at) on the app and makes status
  `rebuild_required` with reason `packages`; it never switches the current artifact or image. A
  check resolving the same lock clears a pending lock update. Pending fields follow the full
  lifecycle in section 7 (successful build/adoption, manifest change, mode switch, delete clear
  them); a failed resolution/check reports an error notice and persists no false state
  (`image_status` stays truthful; pending update remains unchanged); no background resolution runs.
- A normal plain build follows section 6’s resolution precedence: repair replay for an unchanged
  manifest with a missing/mismatched current artifact image, otherwise resolves current ranges
  (including pending drift) so it picks newest matching versions, reuses an existing artifact,
  clears pending state on success, or builds one. Running agents are never auto-restarted; build
  actions are human-only. Explicit check success returns a notice; check failure returns error
  notice without overwriting usable image state.
- Status view adds `mode`, `warnings`, requested packages, resolved lock summary/digest, artifact
  identity/reuse info, drift reasons, and build phase/stages. Existing image state enums and
  Dockerfile semantics stay backward-compatible.

## 9. Interfaces, runner contract, and build history

- **Schema**: extend `appBuildSchema` with `packages`, make `dockerfile` optional (effective default
  preserved in resolver), keep Dockerfile args/base. Manifest parsing returns effective mode,
  errors, and typed warnings. Persist `build_mode`, bounded warnings JSON, lock/base/artifact fields
  on apps and artifacts as described.
- **Coordinator**: owns adapter registry, manifest/mode resolution, package-plan normalization,
  lock canonicalization/hash, artifact key, resolution orchestration, artifact selection/reuse/
  coalescing, synthetic recipe version semantics, app version/artifact persistence, pending lock
  drift, build-history records, and reference-aware GC/delete. Image mutations serialized through
  coordinator image mutex. The coordinator does not send raw Dockerfiles; the runner materializes
  the deterministic synthetic build context from the coordinator-validated `lock` +
  `recipeVersion` through the shared pure `src/packages/recipe.ts` module (single semantic owner:
  the package adapters).
- **Runner**: bump runner API to version 5 for packages capability; add exact bounded endpoints
  `POST /v1/images/packages/resolve` (request `{baseImage, baseImageId, baseIdentityKind,
  baseIdentityValue, recipeVersion, packages}` -> `{lock, summary}`) and
  `POST /v1/images/packages/build` (request `{artifactKey, recipeVersion, baseImage, baseImageId,
  baseIdentityKind, baseIdentityValue, lock}` -> 202 `{buildId, status:"building", targetRef}`),
  with strict key allowlists and a 4 MiB body limit for these routes (existing routes remain at
  64 KiB). Runner verifies supported `recipeVersion`, materializes the deterministic synthetic
  resolver/install context via the shared recipe module (no application directory read), resolves/
  validates pinned base per section 6, runs resolver or build container with configured build
  network and resource/time limits, tags/labels result as global artifact `hanse-artifact-*`
  (no `hanse.app.id`), runs existing no-network contract validation, cleans failed candidates, and
  returns image ID + resolved base image ID + bounded logs.
  - Packages runner build records are keyed by `buildId` (and artifact key), with `appId: null`,
  `mode: "packages"`, `artifactKey`, `baseImageId`, `baseIdentityKind/Value`; they are served by
    `GET /v1/images/builds/:buildId` and cancelled by build ID. They are not indexed by app, and
    `GET /v1/images/:appId` remains Dockerfile-mode only.
  - Persisted build-record format bumps to `RECORD_VERSION = 2` (reported by `/v1/meta`).
    `BuildRecordStore` dual-reads existing version-1 Dockerfile records (string `appId`) and writes
    version-2 records (nullable `appId`, `mode`, `artifactKey`, `baseImageId`, `baseIdentityKind/
    Value`, plus existing fields); `RunnerImageRecord`/client parser accepts nullable `appId` and
    new fields. Version-1 records remain readable/adoptable across runner upgrade, so startup
    recovery works for both Dockerfile and packages/coalesced builds; the writer persists v2 for
    new records and preserves old v1 rows until retention prunes them.
  - Coordinator links every coalesced app action to the same runner `buildId` (durable via each
    app's build-history record and `apps.image_build_id`/build ref); status polling/adoption for
    packages apps reads `runner.getBuild(buildId)`, not `runner.get(appId)`. On a ready record the
    first adoption transaction upserts the artifact + version (idempotent by key); each linked app
    attaches its version and copies the bounded runner log into its history record under the
    coordinator mutation mutex. Startup `adoptBuilds` and status/preflight recover linked apps from
    durable build records; missing/interrupted/cancelled/error runner records terminalize each
    linked app's build record and app image state (`failed`/`interrupted`, keeping the previous
    image), without recording an artifact or hanging waiters. Coalescing lookup also considers
    building history records by artifact key so restart can link to an active runner build.
  - Existing Dockerfile build request/behavior remains unchanged. Coordinator/runner compatibility
    check includes API 5; old runner reports clear update-needed error for packages endpoints.
    Docs/deployment updated with same-tag coordinator+runner upgrade requirement.
- **Durable build history** (new coordinator table): per app action record with id, app id,
  nullable runner build id, trigger (human action), reason (manifest/base/lock/recipe/reuse),
  mode, status (`building|ready|failed|cancelled`), result (`built|reused|failed`), artifact key,
  image ref/id, base/lock digests, duration, bounded error, bounded full log (128 KiB), started/
  finished timestamps. Records are written for coordinator-routed packages builds, reuse/coalesced
  attaches, failed builds, and coordinator Dockerfile builds/rollbacks so history is cohesive;
  CLI-initiated `hanse images build` Dockerfile builds are explicitly excluded from coordinator
  history/artifact tables (legacy CLI scope, section 9). Caps: 50 records per app, 30-day
  age; logs truncated with marker. Runner's durable build record remains the live-build transport;
  coordinator copies the final log and records summary on adoption/coalescing. Reused and
  coalesced waiter records use result `reused` (with reason/detail `coalesced` and the shared
  runner build id in the log/metadata), never a separate result enum. Startup recovery
  terminalizes any `building` history row whose runner record is missing/interrupted/cancelled/
  error and updates linked app rows truthfully.
- **APIs (human-only, same-origin, existing auth/CSRF conventions)**: existing `/api/apps/:app/image`,
  `/image/logs`, `/image/check`, `/image/build`, `/image/rollback` extended additively; extend the
  central image route matcher/classifier and auth/CSRF checks for new subpaths. Add
  `GET /api/apps/:app/image/history` (bounded records, no full log) and
  `GET /api/apps/:app/image/history/:recordId/log` (bounded full log) for the centered dialogs. App
  props/status include mode/warnings/lock/artifact/stages/history availability; SPA app types
  mirror them. `image/logs` remains for live build polling (`runner.get` for Dockerfile builds,
  `runner.getBuild(buildId)` for packages/coalesced builds).
- **Legacy CLI**: `hanse images build` stays Dockerfile-mode-only (existing candidate filter) and
  skips packages-mode apps; package builds are coordinator UI/API only in v1. CLI-initiated
  Dockerfile builds are excluded from coordinator build-history records and never touch artifact
  tables/history; only coordinator-routed image actions write history. CLI behavior/help and docs
  state the limitation; CLI Dockerfile builds continue through existing runner gate/DB protection.
- **UI**: approved Variant C: compact summary panel + Build sheet stages; full-width Package lock
  ledger grouped by manager/source; state grammar for default, Dockerfile (with packages-ignored
  warning), not built, building, rebuild reasons (base, manifest, lock, recipe, Dockerfile), and
  warnings. Remove previous-image shortcut; add Build history button opening centered native dialog
  listing records with trigger/reason/result/artifact/lock/base/duration/build id and View log /
  Roll back / Retry actions. Full log button and history rows open centered native full-log dialog
  with build facts, complete log, and history link. Dialogs use production `.dialog` /
  `.dialog--wide` / `.dialog__frame` / `.dialog__head` / `.dialog__body` / `.dialog__foot` centered
  by `margin:auto` with `--scrim` backdrop, native focus trap, Escape close, focus restored to
  opener; no SFC `<style>` and no new tokens.

## 10. Errors, security, and limits

- Typed stable error codes: invalid requirement/git URL, unknown manager warning, packages/Dockerfile
  warning, packages base/args error, resolution failed/timeout, git fetch failure, lock too large/
  malformed, base identity unknown/unavailable, artifact image missing/mismatched, install/validation
  failed, rollback mode mismatch, runner API outdated. Errors bounded one-line; logs bounded.
- Security posture matches Dockerfile builds: install scripts run as root in the build container;
  no application secrets passed; final image validated no-network/read-only/cap-drop; generation no
  VOLUME. Git accepts public HTTPS only and URL credentials rejected. Resolver container has no host
  binds; lock stdout bounded; install build network same configured build network; shared artifact
  has no app code/secrets. Shared artifact reuse only after contract validation and image-ID match.
- Limits: at most 2 known managers, 200 requirements per manager, 2048 chars per requirement, 32 KiB
  normalized plan JSON, 1 MiB per manager lock (2 MiB total), 120 s resolution timeout, 4 MiB
  packages runner request body, 128 KiB stored history log (64 KiB inline preview), 50 history
  records/app, 30-day history retention, and artifact-row retention tied to app-version references
  and retained history (unreferenced rows pruned with their lock JSON after history expiry).
  Package resolve/build with build network `none` fails `PACKAGE_NETWORK_UNAVAILABLE`. Source/
  registry unavailability fails cleanly; zero silent fallback to newer base for an existing key.
  Failed candidate artifact images are best-effort removed by the runner; failed history rows are
  terminalized on adoption/startup; orphan `hanse-base-*` tags are swept at runner startup.

## 11. Compatibility and rollout

- Existing Dockerfile apps keep identical schema/effective path/hash v3/base drift/build/rollback
  behavior; apps without build config keep default image.
- New packages rows use hash v4 and artifact-backed versions; no historical v3 migration needed.
  Existing Dockerfile `app_image_versions` rows stay valid.
- Additive forward migration for `image_artifacts`, app/version columns (`build_mode`,
  `artifact_key`, warnings, pending lock, build history). Physical schema/migration mechanics are
  delegated to database-engineer during planning; migration must be forward-only compatible with
  existing data.
- Runner API bump to 5; coordinator/runner same-tag deploy; packages endpoints fail clearly on old
  runner; Dockerfile endpoints unchanged. `hanse images build` CLI remains Dockerfile-only and
  skips packages apps (v1 limitation documented in CLI/docs/conventions/current-state). Update
  docs/current-state.md, docs/conventions.md, docs/deployment.md, schema docs/tests, and design
  index.
- Suggested slices: (1) manifest/mode/warnings, adapters npm/pip/git, resolution/lock, synthetic
  build/validation, base identity pinning, explicit check drift, build history/API, Variant C UI
  and centered dialogs; (2) shared artifacts, reuse/coalescing, reference-aware GC/delete/rollback,
  due new artifacts schema. Could implement artifact storage together with (1) to avoid rework.

## 12. Owner decisions (closed)

| # | Decision | Status |
| --- | --- | --- |
| D1 | `build.packages` keyed by installer names; npm and pip now; extensible adapters; unknown keys warn and are ignored. | Owner confirmed |
| D2 | Dockerfile wins over packages; conflict visible warning, not error. | Owner confirmed |
| D3 | Package layers always derive from current default agent image; no Hanse version pin in manifest. | Owner confirmed |
| D4 | HTTPS git sources supported via explicit name + ref resolved to full commit SHA; no credentials/SSH/local paths; pip native subdirectory only. | Owner confirmed |
| D5 | Reuse global across apps/projects on same runner, keyed by recipe + canonical immutable base identity + resolved lock digest. | Owner confirmed |
| D6 | No repo lock file; resolved lock is build metadata; recreate from stored lock/base identity with fail-closed availability. | Owner confirmed |
| D7 | No background package update polling; re-resolve only on build and explicit image check. | Owner confirmed |
| D8 | Rebuild/restart/rollback/build actions explicit human-only; no auto-restart. | Existing policy |
| D9 | UI follows Variant C Build sheet + package lock ledger + state gallery. | Owner confirmed |
| D10 | Full build log and build history open in centered native dialogs; remove previous-image shortcut, add Build history button. | Owner confirmed |

## 13. Design review record

### Round 1 - `oracle` (2026-12-16): CHANGES REQUESTED

Findings were folded into sections 3, 4, 5, 6, 7, 8, 9, 10, 11 as follows:

1. **Artifact replay/base identity (blocker)** -> canonical `manifest`/`image` base identity persisted
   on artifact; stored-lock replay pins that identity; missing base/source fails closed
   `BASE_UNAVAILABLE`, never rebases under old key (sections 5, 6).
2. **Non-deterministic base identity/TOCTOU (blocker)** -> single canonical rule, runner reports and
   verifies actual base image ID, builds pin `FROM` to manifest digest or image ID, packages base
   drift compares canonical identity (section 6, 8).
3. **Runner contract/coalescing (blocker)** -> runner API 5 packages endpoints/extended request with
   synthetic context, global artifact tag/labels, pinned base, resource/network limits, same-key
   coordinator coalescing, different-key busy behavior, compatibility requirement (section 9).
4. **Shared artifact vs app purge/labels/refs (blocker)** -> artifact global ref `hanse-artifact-*`
   with no app-id label; purgeApp stays app-label-only; GC includes managed artifact prefix and
   global reference query; docs/invariants in sections 7, 8.
5. **Reuse image-ID trust/GC attach race (major)** -> reuse requires validated image ID match;
   coordinator mutation mutex serializes persist/attach/GC (sections 6, 7).
6. **Hash v4 v3 compatibility (major)** -> Dockerfile rows keep v3 unchanged; packages rows use v4
   variant; no v3 recompute needed; canonical fields exclude warnings/unknown managers (section 8).
7. **Schema/mode precedence/default path (major)** -> optional explicit dockerfile with resolver
   effective default `Dockerfile`; typed mode/warnings persisted; packages base/args validation after
   inspection (sections 3, 9).
8. **Lock-drift persistence/check truthfulness (major)** -> pending lock digest/JSON/checked-at
   persisted; failed check leaves status/pending unchanged; no overwrite to error (sections 8, 9).
9. **Mode transitions/rollback/mixed versions (major)** -> current-mode-only rollback; mode-switch
   behavior; version pruning/ref release; missing/mismatched artifact rollback fail closed (section
   7).
10. **Durable build history/logs/stages (major)** -> coordinator build-history table with caps,
    records for built/reused/failed/Dockerfile actions, bounded logs, history/log APIs, UI stages
    fields (section 9).
11. **Resolution/install network policy (major)** -> isolated resolver container limits, no scripts
    during resolve, build network for install, missing source fails cleanly, replay policy
    documented (sections 4, 5, 10).
12. **Artifact schema invariants (minor)** -> unique key, canonical bounded lock, persisted base
    identity/image ID, nullable/deletable origin, reference-based GC/atomic attach defined (sections
    7, 9; physical DDL delegated to database-engineer).

Re-review requested before plan gate.


### Round 2 - `oracle` (2026-12-16): CHANGES REQUESTED

Remaining findings folded:

1. **Build resolution vs stored-lock replay contradiction** -> deterministic precedence in §6:
   unchanged manifest hash + no pending drift + missing/mismatched current artifact image uses
   stored-lock repair replay without re-resolution; otherwise normal resolve/build (§6–8).
2. **Global/coalesced build runner identity and recovery** -> exact runner packages endpoints,
   build records keyed by buildId/artifactKey with `appId: null`, durable per-app linkage via
   `apps.image_build_id` + history rows, `runner.getBuild` polling/adoption, startup/status
   recovery and terminalization, durable coalescing lookup (§6, §9).
3. **Rollback snapshot/restore new fields** -> manager snapshot/restore and authoritative/preflight
   queries must cover all new mode/artifact/lock/pending/base/version fields (§7).
4. **Pending lock lifecycle** -> full clear rules on successful build/adoption, same-lock check,
   manifest hash change/mode switch, and deletion; failed check/build leaves pending unchanged
   except invalidated manifest-change clearing (§7, §8).
5. **Image-only base pinning / base verification** -> no bare image ID in `FROM`; runner-created
   ephemeral verified local tag `hanse-base-<64hex>` added to per-build allowlist, or manifest
   digest reference; runner resolves/verifies image ID under mutation gate; build result reports
   resolved base image ID; failed candidate cleanup (§5, §6, §9).
6. **CLI compatibility/serialization** -> explicit v1 scope: `hanse images build` remains
   Dockerfile-only and skips packages-mode apps; packages builds are coordinator UI/API only, docs
   updated (§2, §9, §11).
7. **History result enum** -> `built|reused|failed`; coalesced waiters are `reused` with
   reason/detail `coalesced` and shared runner build id (§6, §9).
8. **Failed candidate artifact image cleanup** -> runner best-effort removes failed candidate
   image/tag, preserves previous artifact image, logs bounded cleanup errors (§5, §10).
9. **History interruption recovery** -> startup/adoption terminalizes building history rows whose
   runner record is missing/interrupted/cancelled/error and updates linked apps (§9).
10. **API route integration and limits** -> extend image route matcher/classifier; concrete numeric
    input caps and network-`none` error (§9, §10).

Re-review requested before plan gate.


### Round 3 - `oracle` (2026-12-16): CHANGES REQUESTED

Remaining findings folded:

1. **Stored-lock repair ignored base drift** -> repair path now requires current canonical base
   identity equal to the version/artifact recorded identity (no base drift); base drift forces
   normal resolution/build on the current default base (§6, §7, §8).
2. **Coordinator/runner synthetic context and recipe ownership contradiction** -> shared pure
   deterministic recipe module `src/packages/recipe.ts`; coordinator owns adapter semantics,
   normalization, lock/key computation and `recipeVersion`; runner materializes resolver/install
   context from `lock` + shared recipe module after verifying `recipeVersion`; resolve request adds
   `recipeVersion`; package build request unchanged (no raw Dockerfile); unsupported version fails
   closed (§5, §9).
3. **Runner durable record schema/version compatibility for `appId: null` packages records** ->
   `RECORD_VERSION = 2`; BuildRecordStore dual-reads v1 Dockerfile and v2 packages records, writes
   v2 for new records; client record parser accepts nullable appId/new fields; `/v1/meta`
   advertises 2; old v1 records remain adoptable across upgrade (§9).
4. **Artifact metadata rows unbounded** -> retention: rows referenced by app versions or retained
   history stay; unreferenced rows after 30-day history expiry are pruned with their lock JSON
   during GC/maintenance; documented in §7/§10.
5. **Ephemeral `hanse-base-*` tag crash cleanup** -> runner startup/reconciliation best-effort
   removes orphan `hanse-base-*` tags not belonging to an active build under the mutation gate
   (§6, §9, §10).
6. **CLI Dockerfile builds vs history wording** -> history records only coordinator-routed image
   actions; CLI-initiated Dockerfile builds are explicitly excluded from coordinator history and
   never touch artifact tables (§9).

Re-review requested before plan gate.


### Round 4 - `oracle` (2026-12-16): PASS

All Round 3 findings were verified as folded (repair base-drift guard, shared recipe ownership
with `recipeVersion`, record version 2 dual-read, artifact metadata retention, orphan
`hanse-base-*` cleanup, coordinator-only history wording). No remaining concrete blockers/majors
were found.
