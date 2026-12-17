# Plan 0055 - Declarative application packages, shared artifacts, and Image block redesign

Status: **implemented and verified locally (journal 0068); not deployed.** Design `oracle` PASS (round 4); plan `momus` OKAY WITH FIXES (round 1 findings folded); Stage `0055-declarative-app-packages`.

Design: [`docs/design/app-packages.md`](../design/app-packages.md) - source of truth for modes,
package managers, git rules, base identity, artifact reuse, locks, GC/rollback, history, APIs, UI
direction, and review resolutions.
UI direction: [`docs/design/image-build-variants.html`](../design/image-build-variants.html) (Variant C).

## Process binding

| Binding | Value |
| --- | --- |
| Stage | `0055-declarative-app-packages` |
| Design reviewer | `oracle` - PASS after 4 rounds; findings folded (design §13) |
| Plan reviewer | `momus` - review pending |
| Design doc | `docs/design/app-packages.md` |
| Design index | `docs/design/README.md` |
| Plan doc | `docs/plans/0055-declarative-app-packages.md` |
| Plan index | `docs/plans/README.md` |
| Journal | `docs/journal/0068-declarative-app-packages.md` + `docs/journal/README.md` (next free number at execution) |
| Open questions | none; owner decisions D1-D10 closed in design §12 |
| Language | English (docs, code, comments) |
| Verification | `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`, `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e` (rendered routes change) |
| Commit policy | One coherent stage commit of only this stage's files on explicit owner authorization; no push and no deployment |

## Owner decisions (closed 2026-12-16)

D1 `build.packages` installer-keyed map, npm+pip now, extensible, unknown keys warn/ignore. D2
Dockerfile wins with warning. D3 package layers build on current default image, no Hanse version
pin. D4 public HTTPS git sources with explicit name/ref resolved to full commit SHA; no credentials/
SSH/local paths; pip native subdirectory only. D5 global artifact reuse by recipe + canonical base
identity + resolved lock digest. D6 no repo lock file; stored lock is metadata; fail-closed replay.
D7 explicit build/check only, no background resolution. D8 human-only explicit mutations, no
auto-restart. D9 Variant C UI. D10 full log and build history in centered native dialogs;
Build history replaces previous-image shortcut.

## Invariants (frozen)

| ID | Invariant |
| --- | --- |
| I1 | Existing Dockerfile-mode schema behavior (effective default `Dockerfile`), hash v3, base drift, build, rollback, and GC behavior remain compatible. Package-mode rows use hash v4 only. |
| I2 | Effective mode is `none | dockerfile | packages`; explicit or existing default Dockerfile wins with `PACKAGES_IGNORED_BY_DOCKERFILE` warning; unknown managers warn and are ignored; only warnings never fail registration. |
| I3 | Package acceptance is registry-only or public HTTPS git; credentials/SSH/local/HTTP rejected; git refs resolve to full commit SHAs in the lock; install uses locks, never ranges. |
| I4 | Base identity is canonical (`manifest` digest preferred, else Docker `image` ID), persisted on artifact, pinned in the generated FROM/runner build; runner verifies actual base image ID; no key reuse under a moved base. |
| I5 | Reuse requires artifact row + local image inspect whose `Id` equals recorded validated `image_id`; artifacts have ref `hanse-artifact-<64hex>` and labels `hanse.artifact.key`/`hanse.recipe.version`, never `hanse.app.id`. |
| I6 | Artifact protection is global across apps/projects; `purgeApp` never deletes artifact images; global GC manages `hanse-artifact-*` and protects every current/version/container/active-build reference; coordinator image-mutation mutex serializes attach/build/GC/rollback persistence. |
| I7 | Packages-mode rollback only to same-mode versions; cross-mode rejected; missing/mismatched artifact image fails closed; Dockerfile ↔ packages switch keeps old current usable until new build succeeds; switch to none uses default image and releases custom refs. |
| I8 | Lock drift is persisted only by explicit successful check as pending lock digest/JSON/checked-at → rebuild_required reason packages; failed check does not overwrite truthful status/pending metadata; no background resolver. |
| I9 | Durable coordinator build history records every coordinator-routed app build action (built/reused/coalesced/failed) with bounded log (128 KiB stored, 64 KiB inline history preview), 50 records/app, 30-day retention; full log endpoint and history endpoints are human-only and same-origin; CLI Dockerfile builds are excluded. |
| I10 | UI follows Variant C, preserves required image action/state semantics, uses production `.dialog`/`.dialog__frame` centered dialogs (no SFC `<style>`, no new design tokens), and keeps existing human-only/CSRF behavior. |

## Contract freeze

### Names, files, and types

```ts
// src/packages/types.ts
export type PackageManagerName = "npm" | "pip";
export type PackagePlan = { npm?: string[]; pip?: string[] };
export interface BuildWarning { code: "PACKAGES_IGNORED_BY_DOCKERFILE" | "UNKNOWN_PACKAGE_MANAGER"; message: string }
export type BuildMode = "none" | "dockerfile" | "packages";
export interface LockEntrySummary { manager: PackageManagerName; name: string; requested: string; version: string | null; source: "registry" | "git"; commit?: string; subdirectory?: string }
export interface PackageLock { npm?: Record<string, unknown>; pip?: string }
export interface PackageLockSummary { entries: LockEntrySummary[]; direct: number; transitive: number }
export const PACKAGES_RECIPE_VERSION = "packages-v1" as const; // exported by src/packages/recipe.ts
```

- `src/packages/specs.ts`: validate/normalize requirement strings, unknown-manager warnings,
  canonical JSON, lock digest, artifact key; package plan hash v4 is computed by
  `computePackagesBuildSpecHash` in `src/runtime/build-spec.ts` (single owner; `specs.ts` calls it
  and does not duplicate encoding).
- `src/packages/recipe.ts`: single deterministic pure recipe module shared by coordinator/runner
  (owned semantically by package adapters): exports `PACKAGES_RECIPE_VERSION = "packages-v1"`,
  resolver commands + install context files/Dockerfile + labels from a resolved lock. Coordinator
  computes plan/lock/key; runner materializes context from request's `lock` + `recipeVersion`
  (unsupported version fails closed; no raw Dockerfile over API).
- `src/runtime/build-spec.ts`: keep `BUILD_SPEC_HASH_VERSION = 3` unchanged; add
  `PACKAGES_BUILD_SPEC_HASH_VERSION = 4` and `computePackagesBuildSpecHash({ plan, recipeVersion,
  baseKind: "default" })` (length-prefixed, prefix `hanse-app-build-spec-v4`, excluding warnings/
  unknown managers).
- `src/registry/index.ts`: `AppBuildInspection` gains `mode`, `warnings`, `packages`; persist `build_mode`, bounded `image_warnings` JSON; effective mode resolution after filesystem inspection; resolve packages-only `base`/`args` errors before build.
- `src/images/service.ts`: packages branch for build/check/adoption/status/rollback/GC/history; `image_artifacts` and `image_build_records` access; preserve Dockerfile paths.

### Migration 31 (additive forward migration)

Add to `apps`: `build_mode`, `image_warnings`, `image_artifact_key`, `image_lock_digest`,
`image_pending_lock_digest`, `image_pending_lock`, `image_pending_lock_checked_at`,
`image_base_identity_kind`, `image_base_identity_value`, `image_base_image_id`.

Add `app_image_versions`: `artifact_key`, `build_mode`, `base_identity_kind`,
`base_identity_value`, `base_image_id`.

New `image_artifacts`: `artifact_key` PK, `recipe_version`, `image_ref` UNIQUE, `image_id`,
`base_identity_kind`, `base_identity_value`, `base_image_id`, `base_ref`, `base_digest`,
`lock_digest`, `lock_json`, `resolved_json`, `built_at`, `validated_at`, `origin_app_id`,
`created_at`.

New `image_build_records`: `id` PK, `app_id` FK apps ON DELETE CASCADE, `runner_build_id`,
`trigger`, `reason`, `mode`, `status`, `result`, `artifact_key`, `image_ref`, `image_id`,
`base_digest`, `lock_digest`, `error`, `log`, `started_at`, `finished_at`, `created_at`; index
`(app_id, created_at DESC)`.

### Runner API 5 and endpoints

- Runner API compatibility:
  - `src/runner/versions.ts`: `RUNNER_API_VERSION = 5`, `MIN_RUNNER_API_VERSION = 5`,
    `RECORD_VERSION = 2`; runner meta advertises API 5 / min 5 / record 2.
  - `src/shared/runner-api.ts`: `RUNNER_API_VERSION = 5`, `RUNNER_API_MIN = 4`,
    `RUNNER_API_MAX = 5`. `isRunnerCompatible` uses supported-range intersection
    (`[RUNNER_API_MIN, RUNNER_API_MAX]` intersects the runner's `[minApiVersion, maxApiVersion]`),
    so a new coordinator accepts an old API-4 runner for Dockerfile operations and a new API-5
    runner; an old coordinator still rejects an API-5 runner. Docs/deployment require same-tag
    coordinator+runner deploy and state the mixed-window limitation. Packages client maps an old
    runner's 404/405 on `/v1/images/packages/*` to typed `runner_outdated` update-needed error.
    Tests update `test/config.test.ts` and `test/runner-handshake.test.ts` (range intersection,
    old API-4 acceptance, API-5 min/record 2) and add an old-runner packages 404/405 client test.
- `POST /v1/images/packages/resolve` body (bounded 64 KiB):
  `{ baseImage, baseImageId, baseIdentityKind, baseIdentityValue, recipeVersion,
  packages: PackagePlan }` -> `{ lock: PackageLock, summary: PackageLockSummary }` (bounded lock
  output, resolver timeout 120 s, network = configured build network, resource limits, no host
  binds/scripts; auth/body rules same as other runner routes).
- `POST /v1/images/packages/build` body (bounded 4 MiB):
  `{ artifactKey, recipeVersion, baseImage, baseImageId, baseIdentityKind, baseIdentityValue,
  lock: PackageLock }` (no `appId`; strict keys) -> 202
  `{ buildId, status: "building", targetRef: "hanse-artifact-<artifact_key>" }`; async result via
  `GET /v1/images/builds/:buildId` with nullable `appId` and added fields `mode: "packages"`,
  `artifactKey`, `baseImageId`, `baseIdentityKind/Value`. `RunnerImageRecord`/client parser accepts
  nullable `appId` and new fields for v2 records; packages records are indexed by buildId only.
- `ImageBuildService` enforces the same mutation mutex/gate, one active build, base identity match,
  generated context from lock/shared recipe (no appDir), validation, and bounded logs; packages
  runner records are keyed by buildId/artifactKey with `appId: null` and new fields. Persisted
  record format bumps `RECORD_VERSION` to 2 with dual-read of v1 Dockerfile records + v2 packages
  records; `/v1/meta` advertises 2; `RunnerImageRecord`/client parser accepts nullable appId/new
  fields; old v1 rows stay adoptable across upgrade. Base pinning uses manifest digest reference or
  runner ephemeral verified local tag `hanse-base-<64hex>` (never bare image ID in FROM), added to
  that build's allowedImages/removed after build/failure; startup sweeps orphan `hanse-base-*`
  tags; runner resolves/verifies base image ID under mutation gate; failed candidate images
  best-effort removed; API 5 compatibility.

### Coordinator HTTP/status extensions

- `GET /api/apps/:app/image` (existing, extended status JSON): add `mode`, `warnings`, `packages`,
  `lock` (resolved summary), `artifact` (`key`, `ref`, `sharedBy`, `reused`), `pendingLock`, `driftReasons`,
  `stages` (`[{ id: "inputs"|"resolve"|"build"|"validate"|"apply", state: "done"|"active"|"pending"|"failed", detail }]`).
- `GET /api/apps/:app/image/history` -> bounded records (no log body).
- `GET /api/apps/:app/image/history/:recordId/log` -> `{ log, truncated }` or 404.
- Existing `/image/logs`, `/image/check`, `/image/build`, `/image/rollback` keep auth/CSRF and
  additive response fields; all endpoints remain human-only, same-origin, JSON/form transport.
- UI `AppImageProps`/`AppImageLive` mirror additions; page props include mode/warnings/packages/
  lock/artifact/pending/stages so the panel renders after refresh.

## Phases

### Phase A - Manifest contract, package pure modules, hash/base identity, persistence

Boundaries/non-goals: no runner build endpoints yet; no UI rewrite; no artifact sharing lifecycle.
Files: `src/schema/app.ts`, `src/packages/{types,specs,recipe}.ts`, `src/runtime/build-spec.ts`,
`src/runtime/base-image.ts`, `src/registry/index.ts`, `src/store/migrations.ts`,
`src/coordinator/service.ts`, `src/coordinator/provision.ts`, app build schema/registry/build-spec
tests, `test/migrations.test.ts` (hardcoded migration count 30/version list/app columns).

Tasks:
1. Schema: `packages` open record of string arrays; `dockerfile` optional (no schema default);
   explicit-path detection; raw/normalized package plan validation; warning collection and
   packages-only base/args errors after inspection. Effective default Dockerfile `Dockerfile`.
2. Pure package modules: requirement validation/normalization for npm/pip registry+git, public
   HTTPS rules, canonical lock JSON, lock digest, artifact key with length framing, summary parser,
   v4 package plan hash.
3. Base identity helper: canonical `manifest`/`image` resolution from inspect result; base drift
   comparison helper; artifact key helper tested.
4. Registry/inspection: return `mode`, `warnings`, `packages`; persist `build_mode`/warnings
   (migration 31 columns) on registration/merge; packages-mode merge behavior (keep usable existing
   ref on mode switch; stale/rebuild_required hash compare; clear custom ref on mode none).
5. Extend migration 31 with columns/tables from Contract freeze (forward-only SQLite compatible);
   update DB types/queries that select apps/versions to include new fields; keep existing tests
   passing.

Acceptance:
- `.hanse/app.yaml` examples parse into expected mode/plan/warnings/errors; existing Dockerfile
  configs produce identical hash v3/base behavior.
- D1/D2/D3/D4 input rules covered with unit tests (including unknown manager warning and both
  Dockerfile+packages warning).
- Migration 31 applies to previous latest DB fixture; old rows select with defaults/null.
- `npm run typecheck && npm run lint && npm test -- schema/registry/build-spec` green.

### Phase B - Resolver + packages runner build + coordinator packages build/reuse/check/history

Boundaries/non-goals: UI still old panel; GC/purge reference changes may be minimal until Phase C.
Files: `src/packages/*`, `src/runner/{images,docker,build-context,server,versions}.ts`,
`src/runner/packages.ts` (new), `src/images/{service,client}.ts`, `src/http/images.ts`,
`src/http/props/app.ts` (data only), `src/http/server.ts` (image route matcher/classifier),
`src/shared/runner-api.ts`, history/artifacts service code, tests (`test/config.test.ts`,
`test/runner-handshake.test.ts`).

Tasks:
1. Runner resolver service: one-shot container on pinned default base image with build network,
   tmpfs workdir, limits, no binds, lifecycle scripts disabled; npm `package-lock` resolve and pip
   `uv pip compile --generate-hashes`; git URLs validated and refs resolved to commits; bounded stdout
   parse to PackageLock/summary; clear errors.
2. Package recipe/context: deterministic generated Dockerfile + npm package files / pip requirements
   from locked data, PATH/NODE_PATH layout; base pinning uses manifest digest reference or runner-
   created ephemeral verified local tag `hanse-base-<64hex>` (never bare image ID in FROM), added
   to that build's allowedImages and removed after build/failure; runner verifies resolved base
   image ID under mutation gate; tar builder from file map (no app directory); unit tests for
   deterministic output/escaping/base pinning.
3. Runner `/v1/images/packages/resolve` and `/build`; request validation/limits (2 managers, 200
   reqs/manager, 2048 char req, 32 KiB plan, 4 MiB packages body, build network none ->
   `PACKAGE_NETWORK_UNAVAILABLE`); base image ID verification and per-build FROM allowlist;
   artifact ref/tag/labels; packages records keyed buildId/artifactKey with appId null; failed
   candidate image best-effort cleanup; API version 5 and client methods/timeouts/error parsing;
   validation contract after build; existing Dockerfile endpoint tests unchanged.
4. Coordinator packages build: inspect/normalize; resolve base identity via runner inspect; resolve
   lock; compute canonical lock digest/key; artifact lookup with local image-ID verification;
   same-key in-flight coalescing (runner records keyed buildId with appId null, per-app linkage
   via apps.image_build_id + history records); miss starts runner packages build with history
   record; adoption persists artifact/version/current app metadata and copies log; failure keeps
   previous image. Implement §6 resolution precedence: unchanged spec hash + no pending drift + no
   base drift (canonical base identity equals version/artifact identity) + missing/mismatched
   current artifact image replays stored lock/base; otherwise normal resolve/build on current base
   identity. Single `recipe.ts` module; runner packages records v2 dual-read; startup orphan
   `hanse-base-*` sweep; best-effort failed candidate cleanup.
5. Packages explicit check: resolve current ranges; compare lock digest; persist pending lock
   fields/rebuild_required reason on change; clear when same; failed resolution leaves current/
   pending untouched and returns error notice. Complete pending lifecycle: successful build/
   adoption, same-lock check, manifest build-spec change/mode switch/none, deletion clear pending
   lock fields. Artifact metadata rows retained while referenced by app versions/retained history;
   unreferenced rows pruned with lock JSON after 30-day history expiry during GC/maintenance. Poll/adopt packages builds via runner.getBuild(buildId); startup/status recovery
   terminalizes missing/interrupted records and linked apps; coalescing durable lookup by key.
6. Durable history: create/finish records for coordinator-routed package builds/reuse/coalesced/
   failures and coordinator Dockerfile builds/rollbacks (CLI Dockerfile builds explicitly excluded);
   result enum built|reused|failed (coalesced waiters reused with reason coalesced/shared build id);
   bounded log (128 KiB stored, 64 KiB inline history preview) + 50 records/app/30-day retention; startup/status terminalize building
   rows with missing/interrupted runner records; history/log HTTP endpoints extended in image
   matcher/classifier; status view fields; client types; CLI help/docs state packages apps skipped
   and no history/artifact writes for CLI builds.

Acceptance:
- Fake-runner/fake-resolver tests cover resolve/build/reuse/miss/mismatch/coalescing/check drift/
  failed check/history/log caps/base unavailable; runner tests cover request validation, context,
  labels/tag, validation success/failure, API 5 meta, record persistence/restart.
- No background resolution; no build auto-start on manifest/registration.
- API 5 compatibility error path explicit; existing Dockerfile build tests green.

### Phase C - Shared artifacts GC, deletion, mode transitions, rollback hardening

Files: `src/runner/{image-gc,server}.ts`, `src/runner/images.ts`, `src/images/service.ts`,
`src/images/client.ts`, `src/opencode/manager.ts`, tests.

Tasks:
1. GC managed artifacts (`hanse-artifact-*`), artifact labels/no app-id; `purgeApp` leaves artifacts;
   global protected refs include current/version/container/active build artifact refs; unreferenced
   artifacts GC'ed; coordinator image mutation serialization covers attach/GC/build/rollback;
   legacy `hanse images build` CLI explicitly stays Dockerfile-only/skips packages apps (docs +
   tests), packages builds are coordinator UI/API only.
2. App deletion removes only app refs/history; shared artifact stays while any other app version
   references it; runner container start allowlist accepts artifact images by tag/label; existing
   `isBuiltAppImage` unchanged for Dockerfile images.
3. Mode transitions: Dockerfile ↔ packages keep old current usable/rebuild_required and prune
   old-mode versions on successful new build; none clears custom ref/versions; rollback mode check;
   packages rollback restores artifact/lock/base metadata and rejects missing/mismatched image;
   extend manager snapshot/restore (`#snapshotImageState`/`#restoreImageState`), authoritative/
   preflight queries to snapshot/restore every new image field; current artifact missing follows
   stored-lock repair precedence; version retention protects shared refs.
4. Tests for GC/delete/container start/rollback/mode switch/shared reference retention.

Acceptance:
- Deleting origin app keeps artifact for other apps; deleting last referencing app lets GC remove
  local artifact image; unreferenced artifact metadata remains bounded; no Dockerfile regressions.
- Rollback and mode-switch matrices covered by service/API/GC tests; no reference leaks.

### Phase D - Variant C UI + centered full-log/history dialogs

Files: `ui/components/AppImagePanel.vue`, `ui/composables/useAppImage.ts`,
`ui/app-types.ts`, `src/http/props/app.ts`, `src/http/styles.css` (only new component classes/token
usage if needed), UI component/page tests, E2E fixtures/specs, browser QA evidence.

Tasks:
1. Build shared status/stages/lock/artifact/warnings data in props + live view; add history/log
   query methods in `useAppImage` (fetch on dialog open, no background polling beyond active build).
2. Rework Image panel to Variant C: compact summary panel, Build sheet stages, full-width Package
   lock ledger grouped by manager/source, state copy for default/Dockerfile/not built/building/
   rebuild reasons/warnings; preserve existing action semantics and required `#image-*` IDs where
   tests/e2e rely, update tests intentionally for removed previous-image shortcut.
3. Add Build history button + centered native `.dialog`/`.dialog--wide` history modal and full-log
   modal using `.dialog__frame/head/body/foot`, margin auto centering, `--scrim` backdrop, native
   focus trap, Escape-close, focus restore; show build facts, complete bounded log, history link,
   per-record actions (view log, rollback same-mode, retry). Update `styles.css` with component
   classes using existing tokens only; no SFC `<style>`.
4. Update/add component tests, AppPage tests, server props tests, server HTTP tests, E2E seed/fake
   server/specs; capture visual QA screenshots in `docs/design/artifacts/` (git-ignored) for
   desktop/phone dark/light and dialogs.

Acceptance:
- Existing image states/actions and new states render truthfully from server data; dialogs are
  centered, scrollable, accessible, and fully keyboard operable; no console errors; `npm run
  check:ui`, typecheck UI, component/page tests, and E2E green.

### Phase E - Docs, record, final verification, commit

Files: `docs/current-state.md`, `docs/conventions.md`, `docs/deployment.md` (runner API 5,
same-tag/mixed-window compatibility), `docs/design/README.md`, `docs/plans/README.md` (plan index),
`docs/journal/0068-...md`, journal README, this plan status. Untracked design artifacts
(`docs/design/artifacts/`) remain ignored; no preview server cleanup is part of this stage.

Tasks:
- Update canonical docs for packages mode, warnings, git rules, lock/artifact/GC/history, API 5,
  deployment upgrade notes, UI behavior, CLI v1 limitation (Dockerfile-only; packages via UI/API),
  concrete caps, and repair-vs-normal build precedence.
- Run full gates: lint, typecheck, typecheck:ui, test, build, check:ui, check:sensitive, test:e2e.
- Write journal record with decisions/deviations/evidence; update indexes; one coherent commit of
  stage files (do not include untracked temp artifacts; keep `docs/design/image-build-variants.html`
  as design artifact if tracked).

Acceptance: all gates green (or explicit pre-existing failures documented), journal/index updated,
commit contains only stage files.

## Risks and mitigations

- Runner API 5: same-tag coordinator+runner deploy; shared runner-api window 4..5 accepts old
  API-4 runner for Dockerfile paths and maps packages 404/405 to `runner_outdated`; old
  coordinator rejects API-5 runner; docs/deployment update; tests assert meta versions/range.
- Real npm/uv/git network resolution cannot be trusted to CI without network; pure adapters/recipe
  unit tested, runner resolver tested with fake runtime; real smoke manual documented as pending if
  unavailable.
- Shared artifact GC/rollback bugs: reference-query tests plus deletion/mode/rollback matrices;
  image mutation mutex serialization.
- Large UI/test churn: preserve stable selectors/actions where possible; update tests in same phase;
  use existing `.dialog`/card/table primitives and tokens; no styles outside styles.css.
- DB migration forward-only: additive nullable columns/new tables only; verify migration from prior
  version fixture and existing image tests.

## Plan review

### Round 1 - `momus` (2026-12-16): CHANGES REQUESTED

Findings folded into this plan:

1. Runner API 5 compatibility gap/contradiction -> contract freeze now updates both
   `src/shared/runner-api.ts` (API 5, MIN 4/MAX 5, range-intersection `isRunnerCompatible`) and
   `src/runner/versions.ts` (API 5/min 5/record 2); old API-4 runner accepted for Dockerfile,
   packages 404/405 maps to `runner_outdated`; tests and phase files added.
2. Packages build request/response contract mismatch -> exact request without `appId`; response
   `{buildId,status,targetRef}`; v2 records nullable `appId`, client parser updated, indexed by
   buildId only.
3. Design gate status mismatch -> design header/README updated with `oracle` round-4 PASS record.
4. Missing required files in phases -> Phase A adds `test/migrations.test.ts`; Phase B adds
   `src/http/server.ts`, `src/shared/runner-api.ts`, `test/config.test.ts`,
   `test/runner-handshake.test.ts`; Phase C adds `src/opencode/manager.ts`.
5. `recipe_version`/hash owner gap -> `PACKAGES_RECIPE_VERSION = "packages-v1"` frozen in
   `src/packages/recipe.ts`; `computePackagesBuildSpecHash` single owner in
   `src/runtime/build-spec.ts`; `specs.ts` calls it.
6. Inline log preview cap -> I9 and Phase B specify 128 KiB stored / 64 KiB inline history
   preview.

Re-review requested.

### Round 2 - `momus` (2026-12-16): OKAY WITH FIXES

All Round 1 findings verified folded; two non-blocking doc items folded here:

1. `docs/plans/README.md` plan-0055 entry updated to design PASS / plan approved; added to Phase E
   files so the plan index is updated at record time.
2. Removed the open "remove temporary preview server?" wording from Phase E; untracked design
   artifacts are ignored and no preview server cleanup is part of the stage.
