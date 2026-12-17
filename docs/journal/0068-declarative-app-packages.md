# 0068 - Declarative application packages, shared artifacts, and Image block redesign

Status: implemented and verified locally; not deployed. Design review `oracle` PASS after four
rounds (all findings folded in `docs/design/app-packages.md`); plan review `momus` OKAY WITH FIXES
(round 1 findings folded in `docs/plans/0055-declarative-app-packages.md`). Owner decisions D1-D10
are closed in the design. Scope: `.hanse/app.yaml` `build.packages` for npm and pip (including
public HTTPS git sources), resolved locks, globally reused package-layer artifacts, durable build
history/logs, shared runner API 5 contract, GC/rollback/deletion integration, variants C image UI
with centered full-log and build-history dialogs, migration v31, tests, docs.

## What shipped

- **Manifest and mode precedence.** `build.packages` is an open manager-keyed map with adapter
  validation for npm/pip and warnings for unknown managers (`UNKNOWN_PACKAGE_MANAGER`). Effective
  mode is deterministic: an explicit Dockerfile path or regular app-root `Dockerfile` activates
  Dockerfile mode (warning `PACKAGES_IGNORED_BY_DOCKERFILE` when packages are also present);
  otherwise non-empty effective packages activate packages mode; otherwise the default image is
  used. `build.dockerfile` is optional in the schema with resolver effective default `Dockerfile`.
  Packages-only `build.base`/`build.args` are rejected. Modes/warnings are persisted on the app
  image metadata and exposed through status/props.
- **Package semantics and locks.** `src/packages/specs.ts` validates/normalizes registry and HTTPS
  git requirements, rejects SSH/local/HTTP/embedded-credential/npm semver-git forms, enforces
  200 requirements/manager, 2048 chars, 32 KiB plan, 1 MiB/manager lock (2 MiB total), canonical
  lock JSON/digest, canonical `manifest` (preferred) / `image` base identity, content-addressed
  artifact keys and `hanse-artifact-<key>` refs. `src/packages/recipe.ts` is the shared pure
  recipe module (`PACKAGES_RECIPE_VERSION = "packages-v1"`), resolver shell entrypoint, and
  deterministic install context (npm dedicated prefix/PATH/NODE_PATH; uv hashed system install).
- **Runner API 5 and package builds.** `RUNNER_API_VERSION=RUNNER_API_VERSION=5`,
  `MIN_RUNNER_API_VERSION=5`, `RECORD_VERSION=2`; `src/shared/runner-api.ts` accepts the
  coordinator window `4..5` (old API-4 runners work for Dockerfile operations; packages 404/405
  maps to `runner_outdated`). New `POST /v1/images/packages/resolve` and
  `POST /v1/images/packages/build` endpoints validate strict keys, enforce the 4 MiB build body,
  resolve in a no-bind/read-only one-shot container on the pinned base with the configured build
  network and the 120 s timeout, build synthetic context under a temporary
  `hanse-artifact-build-*` tag, validate via the existing contract check, then retag to the final
  artifact ref. Base pinning uses a manifest digest reference or runner-created verified ephemeral
  `hanse-base-*` tag; failed candidates are cleaned best-effort and orphan base tags are swept at
  runner startup. Durable records are version 2 with dual-read of v1 Dockerfile records and
  nullable `appId` for global builds.
- **Coordinator package lifecycle.** `ImageService` resolves base identity and locks, computes
  artifact keys, verifies local image ID before reuse, replays a stored lock for unchanged-manifest
  repair only when the base identity is unchanged, coalesces same-key builds onto one runner
  `buildId` through durable history linkage, adopts ready records via `getBuild`, upserts artifacts
  idempotently, records per-app history for built/reused/coalesced/failed actions, and clears
  pending drift on successful build/check/mode change/deletion. Explicit check stores pending lock
  metadata as rebuild-required `packages` drift without switching the artifact; failed checks keep
  the previous truthful state. Packages rollback is same-mode only, verifies artifact image ID and
  fails closed with `artifact_image_missing`; base drift always rebuilds onto the current base.
- **Shared artifact lifecycle and GC.** Migration v31 adds app/version artifact/lock/base fields,
  `image_artifacts`, and `image_build_records`. Artifact images carry `hanse.artifact.key`/
  `hanse.recipe.version` labels and no `hanse.app.id`; app purge leaves them intact, global GC
  recognizes `hanse-artifact-*`, protects current/version/container/active refs, and artifact rows
  are retained while referenced by app versions/retained history and pruned after the 30-day
  history window. App deletion removes only its own refs/history; mode switches release old-mode
  versions on successful build; switching to none clears custom versions.
- **History/log APIs and UI.** `GET /api/apps/:app/image/history` (50 records/app, 30 days) and
  `GET /api/apps/:app/image/history/:recordId/log` (bounded 128 KiB log) are human-only same-origin
  routes wired through the image route matcher. `AppImagePanel.vue` implements Variant C: compact
  summary card, build sheet stages, package lock ledger grouped by manager/source, warning notices,
  mode/drift/reuse fields, and centered native `.dialog dialog--wide` full-log and build-history
  dialogs using production `.dialog__frame/head/body/foot` (margin-auto centering, `--scrim`
  backdrop, Escape/cancel and focus-safe buttons). Previous-image shortcut was replaced by Build
  history; docs/design mockup `image-build-variants.html` remains the approved visual reference.
- **Docs and contract.** Updated `docs/current-state.md`, `docs/conventions.md`,
  `docs/deployment.md` (runner API 5/window and schema labels), `Dockerfile` schema max label,
  design/plan indexes, and this journal. `docs/design/app-packages.md` records all review rounds
  and closures; `docs/plans/0055-declarative-app-packages.md` records the folded plan review.

## Verification evidence

- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e` - green.
- `npm run lint` - exit 0 (Biome reports warnings only, no errors).
- Full server Vitest project (`vitest run --project server --maxWorkers=2`): 214 files passed,
  4 skipped; 3755 tests passed, 4 skipped; Vitest emitted two non-test
  `[vitest-worker]: Timeout calling "onTaskUpdate"` RPC diagnostics under host load. Targeted suites
  for packages/recipes/runner/registry/lifecycle/GC/API/migrations/deletion/CLI/config/UI all green.
- Full UI Vitest project: 101 files / 880 tests passed; final Image/AppPage targeted re-run after
  the last UI watch: 70 passed.
- `npm run build` (tsc + CSS + Vite + Mermaid frame) and `npm run check:ui` (`97 SFCs`, sentinel
  present) - green; approved Variant C mockup served via preview at
  `docs/design/image-build-variants.html`; browser QA screenshots (ignored) verified dialog
  centering, full log and build history.
- Full `npm run test:e2e`: 159 passed, 1 skipped (including the updated SPA image build/log/poll/
  history/rollback and default/out-of-date flows).
- `npm run check:sensitive` - passed after all docs and source changes.

## Residuals and limits

- No real Docker daemon/npm/uv/git registry smoke was available inside this development
  environment; resolver/install commands are covered by pure recipe/spec tests and fake-runtime
  runner/service tests. A deployment-host smoke remains an operator follow-up.
- `hanse images build` stays Dockerfile-only and skips packages-mode apps in this iteration;
  packages builds are coordinator UI/API only (documented).
- Coordinator accepts an old API-4 runner only for Dockerfile operations (packages endpoints map
  to `runner_outdated`); old coordinator rejects API-5 runner. Upgrade coordinator+runner together
  for packages.
- Existing UI/tests were updated for the Variant C selectors; legacy `#image-logs-details` and
  direct panel rollback shortcut are intentionally replaced by centered log/history dialogs.
