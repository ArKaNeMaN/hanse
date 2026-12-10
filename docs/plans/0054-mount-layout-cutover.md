# Plan 0054 - Mount layout cutover

Status: **implemented and verified** (journal 0067). Design review `oracle` PASS (three rounds; all
findings folded into the design). Plan review `momus` OKAY WITH FIXES; all findings folded (see the
Plan review section). Stage `0054-mount-layout-cutover`.

Design: [`docs/design/mount-layout-cutover.md`](../design/mount-layout-cutover.md) - source of truth
for architecture, paths, migration semantics, and change surface.
Owner decisions: [`docs/open-questions.md`](../open-questions.md) - stage `0054-mount-layout-cutover`
(no open items).

## Process binding

| Binding | Value |
| --- | --- |
| Stage | `0054-mount-layout-cutover` |
| Design reviewer | `oracle` - PASS after three rounds; findings folded in the design |
| Plan reviewer | `momus` - OKAY WITH FIXES; findings folded (see Plan review) |
| Design doc | `docs/design/mount-layout-cutover.md` |
| Design index | `docs/design/README.md` |
| Plan doc | `docs/plans/0054-mount-layout-cutover.md` |
| Plan index | `docs/plans/README.md` |
| Journal | `docs/journal/0067-mount-layout-cutover.md` + `docs/journal/README.md` |
| Open questions | `docs/open-questions.md` (stage 0054 decisions closed) |
| Language | English (docs, code, comments) |
| Verification | `npm run lint && npm run typecheck && npm run typecheck:ui && npm test && npm run build && npm run check:sensitive`; `npm run test:e2e` is **not** required (no rendered route changes) |
| Commit policy | One coherent stage commit of only this stage's files, on explicit owner authorization; no push and no deployment in this stage |

## Owner decisions (closed 2026-12-10)

1. **Old attachments** - loss of pre-cutover operator attachments is acceptable; the hard
   requirement is that new attachments keep working correctly.
2. **Source of truth** - `<HANSE_HOST_MOUNTS>/<project>/<app>/{attachments,git}` is authoritative;
   the app container must not mount either leaf inside the agents root.
3. **Importer** - keep a best-effort legacy import that only fills missing/empty destinations, never
   overwrites a populated mounts leaf, and never aborts `serve`; deleting the importer is the
   fallback, not the choice.
4. **Agent-media limitation** - `show_image`/`send_file` keep their existing roots and do not accept
   `/run/hanse/attachments` in this stage; this is documented as a pre-existing limitation after the
   mounts split, with a follow-up possible.
5. **Compatibility** - the runner API is bumped to `4`; coordinator and runner move as a unit, with
   no runner-only rollback. Rollback is only safe to a revision that contains the empty-legacy hotfix.
6. **Delivery cycle** - the owner authorized design, design review, owner questions, plan, plan
   review, implementation, record, and one coherent commit.
7. **No push and no deployment** in this stage.

> Decisions 6 and 7 are the two facts of the single `docs/open-questions.md` delivery-cycle item,
> split here for clarity.

## Invariants

| ID | Invariant |
| --- | --- |
| I1 | `<HANSE_HOST_MOUNTS>/<project>/<app>/{attachments,git}` is the only runtime source of truth for operator attachments and managed git credentials. The coordinator and runner never write either under the agents root in runner mode. |
| I2 | Both app-container targets are exactly `/run/hanse/attachments` (attachments enabled) and `/run/hanse/git/app` (git enabled). |
| I3 | No app-container bind target is under the container agents root (`/data/agents/<project>/<app>`) except the agents root itself. Docker therefore stops creating `<agentsRoot>/attachments` and `<agentsRoot>/home/.config/hanse/git`. |
| I4 | There is **no database migration**; attachment `rel_path`/`temp_rel_path` stay relative. |
| I5 | Supervisor mode keeps its current layout (attachments and git stay under the host agents app root). |
| I6 | The legacy importer is best-effort and non-aborting: it may delay listening while hashing a first/large tree, but no importer error aborts `serve`. |
| I7 | The runner API is `4..4` (same tag); coordinator and runner move as a unit and there is no runner-only rollback. |
| I8 | The one-shot git sandbox keeps `/run/hanse/git/app`; both the app bind and the one-shot bind reuse the same shared constants. |

## Non-goals

- A database schema migration or converting attachment paths to absolute paths.
- Extending `show_image`/`send_file` to accept `/run/hanse/attachments` (documented limitation, §5.4
  of the design; a follow-up may add a mounts-root mapping).
- Deleting the legacy importer/module (kept as the accepted fallback).
- Guaranteeing preservation of pre-cutover operator attachments.
- A new Docker volume, namespace, or rootless redesign; bind mounts stay.
- Changing supervisor-mode paths or the one-shot git sandbox target.
- Mixed coordinator/runner version compatibility (now refused by the API bump).
- Content hashing or integrity verification of attachments.
- Destructive cleanup of leftover legacy directories (operator action after backup).

## Contract freeze

Freeze these names and shapes before Phase A; later phases must not rename them.

```ts
// src/shared/mounts.ts (added next to the existing MOUNTS_* leaf names)
/** Fixed app-container path for the managed git credential leaf (read-only). */
export const GIT_CONTAINER_APP_CREDENTIAL_DIR = "/run/hanse/git/app";
/** Fixed app-container path for the operator attachments leaf (read-only). */
export const ATTACHMENTS_CONTAINER_DIR = "/run/hanse/attachments";
```

```ts
// src/opencode/policy.ts
export const ATTACHMENTS_POLICY_VERSION = 4;

export interface CredentialDenyOptions {
  appRoot: string;
  home: string;
  xdgDataHome: string;
  passwordFile: string;
  /** Managed live credentials dir; appended (deduped) after the legacy home path. */
  credentialsDir?: string;
}
export function credentialDenyPatterns(options: CredentialDenyOptions): string[];
```

```ts
// src/shared/runner-api.ts
export const RUNNER_API_VERSION = 4;
export const RUNNER_API_MIN = 4;
export const RUNNER_API_MAX = 4;

// src/runner/versions.ts
export const RUNNER_API_VERSION = 4;
export const MIN_RUNNER_API_VERSION = 4;
```

```ts
// src/coordinator/runner-layout-migration.ts
interface LeafMigration {
  summary: TreeSummary | null;
  /** true only for a both-non-empty divergence that kept the destination (does not throw). */
  conflict: boolean;
}
function copyLeaf(source: string, destination: string, mountsAppDir: string, label: string): LeafMigration;
function migrateLeaf(source: string, destination: string, mountsAppDir: string, label: string): LeafMigration;

export interface RunnerLayoutMigrationResult {
  /** Apps recorded/refreshed in the marker this pass, including a divergence recorded as handled. */
  migrated: number;
  /** Completed apps with no recovery needed. */
  skipped: number;
  /** Subset of `migrated`: apps that kept a populated destination on divergence, once per app. */
  conflicts: number;
  /** Per-app non-fatal errors that were not recorded. */
  failed: number;
  /** migrated === 0 && failed === 0 && markerWasReadable (a fresh install is false). */
  alreadyDone: boolean;
}

export interface RunnerLayoutMigrationErrorInfo {
  projectId?: string;
  appKey?: string;
  code: string;
  message: string;
}

export interface RunnerLayoutMigrationOptions {
  agentsHome: string;
  mountsRoot: string;
  apps: readonly RunnerLayoutMigrationApp[];
  markerPath: string;
  now?: () => Date;
  /** Called once per app that keeps a populated destination on divergence. */
  onConflict?: (conflict: RunnerLayoutMigrationConflict) => void;
  /** Called for marker read/write errors and per-app non-fatal errors. Never throws. */
  onError?: (error: RunnerLayoutMigrationErrorInfo) => void;
}
```

```ts
// src/attachments/paths.ts
export function attachmentVisibleRoot(input: {
  agentsHome: string;
  projectId: string;
  appKey: string;
  pathMode: AttachmentPathMode;
  /** When set (runner+mounts), the model-visible root is ATTACHMENTS_CONTAINER_DIR. */
  mountsHome?: string;
}): string;

// src/attachments/manifest.ts
export interface ManifestInput {
  agentsHome: string;
  projectId: string;
  appKey: string;
  pathMode: AttachmentPathMode;
  mountsHome?: string;
  sessionId: string;
  attachments: AttachmentRow[];
  modes?: ReadonlyMap<string, "inline" | "file">;
}

// src/attachments/delivery.ts
export function sendPartsForPlan(input: {
  text: string;
  agentsHome: string;
  projectId: string;
  appKey: string;
  pathMode: AttachmentPathMode;
  mountsHome?: string;
  sessionId: string;
  attachments: SendAttachment[];
}): OpencodePart[];
// sendPartsForAttachments threads the same optional mountsHome.
```

`attachmentVisibleRoot` resolution order (unchanged signature, new branch first):

```ts
if (input.pathMode === "host" && input.mountsHome !== undefined) return ATTACHMENTS_CONTAINER_DIR;
if (input.pathMode === "host") return path.posix.join(DEFAULT_AGENT_AGENTS_ROOT, project, app, "attachments");
return path.join(input.agentsHome, project, app, "attachments"); // supervisor, unchanged
```

Runner validation helpers (in `src/runner/validate.ts`):

```ts
const MANAGED_GIT_PATH_KEYS = new Set(["GIT_CONFIG_GLOBAL", "GIT_ASKPASS", "HANSE_CREDENTIALS_DIR"]);
// every other ENV_PATH_KEYS value stays constrained to containerAgentsRoot / containerAppDir;
// the parsed GIT_SSH_COMMAND path may additionally be inside GIT_CONTAINER_APP_CREDENTIAL_DIR
// only when spec.hostMountsAppDir is set.
```

Git materialization env (`src/git/materialize.ts` is unchanged; the caller passes `visibleDir`):

| Variable | Value |
| --- | --- |
| `GIT_CONFIG_GLOBAL` | `/run/hanse/git/app/config` |
| `GIT_CONFIG_NOSYSTEM` | `1` |
| `GIT_TERMINAL_PROMPT` | `0` |
| `GIT_SSH_COMMAND` | `'/run/hanse/git/app/ssh'` |
| `GIT_ASKPASS` | `/run/hanse/git/app/askpass` |
| `GIT_ASKPASS_REQUIRE` | `force` |
| `HANSE_CREDENTIALS_DIR` | `/run/hanse/git/app` |
| `LC_ALL` / `LANG` | `C` |

`hostPathForSpecEnv` new branch (before the agents-root/app-dir branches):

```ts
if (spec.hostMountsAppDir !== undefined && isInside(GIT_CONTAINER_APP_CREDENTIAL_DIR, value)) {
  const hostGitRoot = path.join(spec.hostMountsAppDir, MOUNTS_GIT_DIR);
  return value === GIT_CONTAINER_APP_CREDENTIAL_DIR
    ? hostGitRoot
    : mapToHostPath(GIT_CONTAINER_APP_CREDENTIAL_DIR, value, hostGitRoot, key);
}
```

`src/agent-media/service.ts` is unchanged; the `/run/hanse/attachments` rejection is pinned by tests
only.

---

## Phase A - Shared constants and runner binds/validation

**Goal:** the fixed `/run` targets exist as shared constants, the app-container bind list stops
nesting under the agents root, and the runner trusts `/run/hanse/git/app` only for the managed git
keys with a `hostMountsAppDir`/agents-root segment cross-check.

**Files:** `src/shared/mounts.ts`, `src/runner/server.ts`, `src/runner/validate.ts`.

**Work items**

A1. `src/shared/mounts.ts`: add `GIT_CONTAINER_APP_CREDENTIAL_DIR` and `ATTACHMENTS_CONTAINER_DIR`
    exactly as in the contract freeze, with the doc comments.

A2. `src/runner/server.ts`:
- Remove the local `const GIT_CONTAINER_APP_CREDENTIAL_DIR = "/run/hanse/git/app";` (`:99`).
- Import both shared constants (and keep `MOUNTS_ATTACHMENTS_DIR`, `MOUNTS_GIT_DIR`, `mountsGitDir`)
  from `../shared/mounts.js`.
- `mountsGitBind` (`:549-560`): return `` [`${source}:${GIT_CONTAINER_APP_CREDENTIAL_DIR}:ro`] ``
  (drop the `path.posix.join(containerAgentsRoot, "home", ".config", "hanse", MOUNTS_GIT_DIR)` target).
- App-container binds (`:1129-1138`): the attachments target becomes `ATTACHMENTS_CONTAINER_DIR`
  (`...:${ATTACHMENTS_CONTAINER_DIR}:ro`); the app-dir, agents-root, and `mountsGitBind` entries are
  otherwise unchanged.
- `managedGitEnv` (`:613-640`), the one-shot git mount (`:1477`), the test materializer `visibleDir`
  (`:1541`), and the test mount (`:1569`) now reference the imported constant; values are unchanged.

A3. `src/runner/validate.ts`:
- Import `GIT_CONTAINER_APP_CREDENTIAL_DIR` and `MOUNTS_GIT_DIR` from `../shared/mounts.js`.
- Add `MANAGED_GIT_PATH_KEYS`. Replace the env containment loop (`:508-513`) so an `ENV_PATH_KEYS`
  value is accepted when inside `containerAgentsRoot`/`containerAppDir`, **or** when
  `hostMountsAppDir !== undefined`, the key is a `MANAGED_GIT_PATH_KEYS` member, and the value is
  inside `GIT_CONTAINER_APP_CREDENTIAL_DIR`. Everything else (including `HOME`, `TMPDIR`, `XDG_*`,
  `OPENCODE_DB`, `HANSE_OPENCODE_PASSWORD_FILE`) fails with the existing message.
- Extend the `GIT_SSH_COMMAND` check (`:514-520`): the parsed path is allowed inside
  `containerAgentsRoot`, `containerAppDir`, or (when `hostMountsAppDir` is set)
  `GIT_CONTAINER_APP_CREDENTIAL_DIR`.
- Inside the narrowed `if (rawHostMountsAppDir !== undefined)` block (`:484-490`) add the
  project/app segment cross-check: compute `mountsSegments = path.relative(config.hostMounts,
  hostMountsAppDir).split(path.sep)` and reuse `relativeAgents` (computed at `:475`) for
  `agentSegments`; require `mountsSegments.length === 2` and `mountsSegments[0/1]` equal
  `agentSegments.at(-2/-1)`, else throw `MountSourceUnsafeError("hostMountsAppDir does not match the
  application's agents root")`. If `config.hostMounts` is a symlink, realpath it before comparing so
  the segments do not drift.
- Extend `hostPathForSpecEnv` (`:539-552`) with the `/run` git branch from the contract freeze,
  placed before the agents-root/app-dir branches; keep the exact-root equality branch for
  `HANSE_CREDENTIALS_DIR`.

A4. Comment-only: reword the stale `attachmentsReadOnly` comment in `src/agent/spec.ts:32-36` to say
    the leaf is bound read-only at `/run/hanse/attachments` (no behavior, no hash change).

**Acceptance:** `npm run typecheck` and `npm run lint` pass; `mountsGitBind` and the app bind list
target only `/run/hanse/git/app` and `/run/hanse/attachments`; the runner rejects a non-git key under
`/run/hanse/git/app` and a `hostMountsAppDir` segment mismatch.

**Focused tests (RED evidence, updated in Phase D):**

```bash
npx vitest run test/runner-containers.test.ts    # fails on the old /data/agents/... bind expectations
npx vitest run test/runner-git.test.ts           # passes: one-shot already uses /run/hanse/git/app
npx vitest run test/runner-validate.test.ts      # fails until the mounts fixture/assertions are added
```

**Verification:** `npm run typecheck && npm run lint`.

---

## Phase B - Coordinator env, visible roots, policy, API bump

**Goal:** the coordinator materializes git credentials at the fixed `visibleDir`, makes
`/run/hanse/attachments` the model-visible attachments root when mounts are configured, denies the
managed git dir, bumps the policy version, and moves the runner API to 4.

**Files:** `src/opencode/manager.ts`, `src/attachments/paths.ts`, `src/attachments/manifest.ts`,
`src/attachments/delivery.ts`, `src/http/chat.ts`, `src/opencode/policy.ts`,
`src/shared/runner-api.ts`, `src/runner/versions.ts`, `Dockerfile`, `src/agent/spec.ts` (comment only
from Phase A).

**Work items**

B1. `src/opencode/manager.ts`:
- `attachmentVisibleRoot` (`:831-839`): pass `...(this.#options.hostMounts === undefined ? {} :
  { mountsHome: this.#options.hostMounts })` to `resolveAttachmentVisibleRoot`.
- `materializeGitCredentials` call (`:1210-1224`): when `this.#options.hostMounts !== undefined`, add
  `visibleDir: GIT_CONTAINER_APP_CREDENTIAL_DIR` alongside `mountsRoot`.
- `credentialDenyPatterns` at the launch snapshot (`:1702-1707`) and in `#verifyPolicy`
  (`:3853-3858`): add `...(this.#options.hostMounts === undefined ? {} : {
  credentialsDir: GIT_CONTAINER_APP_CREDENTIAL_DIR })`. Leave `src/opencode/launcher.ts` (supervisor)
  unchanged.
- Reword the `#ensureMountsAppDirs` comment (`:1486-1491`) to drop the "shadows the legacy
  agents-root path" wording; keep creating both mounts leaves in runner mode.

B2. `src/attachments/paths.ts`: add `mountsHome?: string` to the `attachmentVisibleRoot` input type,
    import `ATTACHMENTS_CONTAINER_DIR`, and add the mounts-gated first branch from the contract
    freeze. Reword the stale module comment (`:35-40`) that says runner mode maps the per-app agents
    directory to the fixed root.

B3. `src/attachments/manifest.ts`: add `mountsHome?: string` to `ManifestInput`; `attachmentVisiblePath`
    forwards `mountsHome` to `attachmentVisibleRoot`.

B4. `src/attachments/delivery.ts`: add `mountsHome?: string` to the `manifestFor` input type and to
    `sendPartsForPlan`/`sendPartsForAttachments`; forward it into the `ManifestInput`.

B5. `src/http/chat.ts` `attachParts` (`:1017-1034`): pass
    `...(input.deps.mountsHome === undefined ? {} : { mountsHome: input.deps.mountsHome })` to
    `sendPartsForPlan`. `deps.mountsHome` already exists (`src/http/handler.ts:68`).

B6. `src/opencode/policy.ts`:
- `ATTACHMENTS_POLICY_VERSION = 4` (`:66`).
- `CredentialDenyOptions` gains `credentialsDir?: string`.
- `credentialDenyPatterns` (`:187-194`) keeps the existing four patterns in order; when
  `credentialsDir !== undefined`, append `permissionPattern(credentialsDir)` unless it already equals
  the legacy `path.join(home, ".config", "hanse", "git")` pattern. Do not reorder the existing four.

B7. `src/shared/runner-api.ts`: `RUNNER_API_VERSION = 4`, `RUNNER_API_MIN = 4`,
    `RUNNER_API_MAX = 4`.

B8. `src/runner/versions.ts`: `RUNNER_API_VERSION = 4`, `MIN_RUNNER_API_VERSION = 4`.

B9. `Dockerfile` (`:366-367`): `org.hanse.api.min="4"`, `org.hanse.api.max="4"`.

B10. No further `src/agent/spec.ts` edit: the comment-only clarification is in Phase A (A4); do not
     repeat it here.

**Acceptance:** in runner+mounts mode `attachmentVisibleRoot` returns `/run/hanse/attachments`; the
materialized git env values match the contract table; `credentialDenyPatterns` includes
`/run/hanse/git/app/*` appended after the existing four; `ATTACHMENTS_POLICY_VERSION` is `4`; the
runner API constants and image labels are `4`.

**Focused tests (RED evidence, updated in Phase D):**

```bash
npx vitest run test/manager.test.ts test/attachments.test.ts test/permission-policy.test.ts \
  test/config.test.ts test/runner-handshake.test.ts test/agent-media.test.ts test/agent-file.test.ts
# fails on the old visible root / policy version 3 / API 3 assertions until Phase D
```

**Verification:** `npm run typecheck && npm run lint`.

---

## Phase C - Best-effort, non-aborting importer and CLI

**Goal:** the legacy importer fills only missing/empty mounts leaves, keeps a populated destination
on divergence, never throws, and never aborts `serve`; the CLI logs and continues.

**Files:** `src/coordinator/runner-layout-migration.ts`, `src/cli/commands.ts`.

**Work items**

C1. `src/coordinator/runner-layout-migration.ts` - path computation before the skip check:
- Inside the per-app loop, compute `mountsAppDir = mountsAppRoot(mountsRoot, projectId, appKey)`,
  `newAttachments = path.join(mountsAppDir, MOUNTS_ATTACHMENTS_DIR)`, and
  `newGit = path.join(mountsAppDir, MOUNTS_GIT_DIR)` **without I/O**, before the `completed.has(key)` +
  `leafNeedsRecovery` skip check (`:611-618`). Do not call `ensureMountsAppDir` before the skip check.
- Move `ensureMountsAppDir` (call at `:608`) and `cleanupStaleTemps` (`:619`) inside the per-app
  `try`.

C2. Marker read (`:584`): wrap `readMarker` in `try/catch`; on failure call
    `onError?.({ code: "runner_layout_marker_invalid", message })`, set `markerWasReadable = false`,
    and continue with an empty marker and empty `completed` set. After a non-throwing read set
    `markerWasReadable = marker !== undefined`: an absent marker is `false`, and only a valid marker
    object is `true` (so `alreadyDone` stays false on a fresh empty install).

C3. `copyLeaf` (`:434-488`) and `migrateLeaf` (`:490-515`) return `LeafMigration`:
- missing source → keep the destination summary if present, `conflict: false`;
- empty source → absent, `conflict: false`;
- same tree / populated destination → keep destination, `conflict: false`;
- source present + empty destination → copy and verify, `conflict: false`;
- both non-empty and different → **keep the destination**, return `{ summary: destinationSummary,
  conflict: true }`; do **not** throw;
- unsafe/unstable/verify-fail/unsafe-destination → still throw internally.

C4. Per-app loop:
- Run both leaves via `migrateLeaf`; if either returns `conflict: true`, call `onConflict?.({...})`
  **once per app**, increment `conflicts` **once**, and record the app in the marker once (both leaves
  diverging still counts one app).
- Catch **all** per-app errors (not just `RunnerLayoutMigrationError`/`runner_layout_conflict`): call
  `onError?.({ projectId, appKey, code, message })` (use the error's `code` when it is a
  `RunnerLayoutMigrationError`, else a generic `runner_layout_migration_failed`), increment `failed`,
  skip the app, continue.
- On success (including a recorded divergence): update `markerApps`/`completed`, increment `migrated`,
  and persist the marker.
- Remove the aggregate `throw new RunnerLayoutMigrationError(...)` block (`:650-655`).

C5. Marker write policy (`:592-601`, `:657-659`):
- Write/refresh the marker only when at least one app was recorded this pass (`migrated > 0`); do not
  create a marker on a fresh install where every app failed, and do not rewrite an existing marker on
  a pass that only skips apps.
- `persistMarker` is best-effort: on failure call `onError?.({ code: "runner_layout_marker_write_failed",
  message })`, keep the in-memory `markerApps`/`completed`, and continue. The final best-effort write
  must not abort.
- `alreadyDone = migrated === 0 && failed === 0 && markerWasReadable` (internal `markerWasReadable`;
  not part of the returned result).
- Keep `leafNeedsRecovery`/`treeHasFiles` hotfix semantics (`:517-547`): empty legacy is absent; a
  completed app is re-scanned only when its mounts destination is missing/empty while the legacy tree
  has files. The importer never deletes or modifies the legacy trees.

C6. `src/cli/commands.ts` (`:897-921`): keep the `runRunnerLayoutMigration` call and its
    `onConflict` log; add an `onError` that logs (`logger.warn("runner_layout_migration_error", ...)`
    or the existing warning channel). Replace the aborting `catch` (`:914-920`) so an unexpected
    top-level throw logs `runner_layout_migration_failed` and continues to `createHttpServer`; do not
    call `db.close()`/`return 1` for the importer. Keep the existing `migration.migrated > 0` stdout
    line.

**Acceptance:** no importer path throws to the caller; a corrupt marker, an unsafe per-app source, and
a failing marker write log and continue; a both-non-empty divergence keeps the mounts destination,
logs once, records the app, and writes/refreshes the marker; a fresh install where every app fails
does not create a marker; `serve` reaches listening.

**Focused tests (RED evidence, updated in Phase D):**

```bash
npx vitest run test/attachments.test.ts test/cli.test.ts
# migration reject expectations (:543,:634,:684,:732) now resolve; serve test still missing
```

**Verification:** `npm run typecheck && npm run lint`.

---

## Phase D - Tests

**Goal:** update every behavior-pinning test and add the new coverage in the design §10.1. All
focused suites are GREEN after this phase. This phase does not change production code; if a test
reveals a production gap, fix it in the owning phase (A/B/C), not here.

**Files and exact changes**

D1. `test/runner-containers.test.ts` (`:539-564`):
- Update the exact bind list to the four binds: app dir (`:rw`), agents root (`:rw`),
  `<mountsAppDir>/attachments:/run/hanse/attachments:ro`, `<mountsAppDir>/git:/run/hanse/git/app:ro`.
- Add an assertion that every parsed `container:target[:mode]` target is not under
  `/data/agents/project/a` except the agents-root bind itself.
- Keep the missing-source `mount_source_unsafe` case.

D2. `test/runner-validate.test.ts`:
- **Keep** the base `raw(f)` fixture (`:77-96`) and its current no-`hostMountsAppDir` assertions
  (`:248-260`, `:262-288`, `:314-322`).
- Add a mounts-layout fixture that sets `hostMountsAppDir`, creates both mounts leaves, uses the
  `/run/hanse/git/app` git env paths, and exercises `hostPathForSpecEnv` mapping back to
  `<mounts>/<project>/<app>/git` (including the exact-root `HANSE_CREDENTIALS_DIR` case).
- Add a non-git key (e.g. `HOME`) under `/run/hanse/git/app` reject case.
- Add a `hostMountsAppDir` vs agents-root segment-mismatch `mount_source_unsafe` case.

D3. `test/manager.test.ts`:
- Keep the existing no-mounts runner test with its `/data/agents/p/web/attachments` expectation
  (`:3955-3985`).
- Add a runner+mounts fixture (set `hostMounts`) and assert: the materialized git env uses
  `/run/hanse/git/app`; the deny patterns include `/run/hanse/git/app/*`; `attachmentVisibleRoot` is
  `/run/hanse/attachments`.

D4. `test/attachments.test.ts`:
- Update `attachmentVisibleRoot` expectations (`:162-204`) to cover both no-mounts
  (`/data/agents/...`) and mounts (`/run/hanse/attachments`) and the policy allow-root.
- Flip **all four** reject expectations to the new contract: `:543` (both non-empty) and `:634`
  (git divergence) resolve and report via `onConflict`; `:684` (completed app then later conflict)
  resolves with both apps recorded; `:732` (symlinked legacy source) resolves and reports via
  `onError` as a `failed` app, not `onConflict`.
- Marker assertions: `:548` and `:639` now assert the marker **exists**; `:693` expects
  `["a","b"]` (both apps recorded; b diverged-handled); `:733` stays marker=false because every app
  failed that pass (all-failed policy).
- Add: "empty legacy leaf + populated destination"; "corrupt marker continues" (marker read error →
  `onError`, serve continues); "per-app unsafe source does not throw" (counts `failed`, continues);
  "failing marker write does not abort the pass" (`onError`, keeps in-memory state).
- Add a manifest/inline `file://` test asserting the built path is
  `/run/hanse/attachments/<session>/<name>` when `mountsHome` is set.

D5. `test/permission-policy.test.ts`:
- Change the version assertion (`:177`) to `4`.
- Add the `/run/hanse/git/app/*` deny assertion; verify it is appended after the existing four and
  deduped with the legacy home path when `credentialsDir` equals it.

D6. `test/agent-media.test.ts` / `test/agent-file.test.ts`:
- Add a test pinning that `show_image`/`send_file` reject `/run/hanse/attachments/...` with
  `path_outside_app`, using `pathMode: "runner"` in the fixture (the current fixture is
  `supervisor`, `test/agent-media.test.ts:71-73`).

D7. `test/config.test.ts` / `test/runner-handshake.test.ts`:
- `test/config.test.ts:191-192`: `RUNNER_API_VERSION`/`MIN_RUNNER_API_VERSION` become `4`.
- `test/runner-handshake.test.ts:24-40`: hardcoded `minApiVersion: 3` and the `3/3/3` expectation
  become `4` / `4/4/4`.
- `:59-66`: the out-of-window handshake becomes `{ apiVersion: 5, minApiVersion: 5 }` (or
  `RUNNER_API_VERSION + 1`).
- `:108-116`: `/v1/meta` expectation `3/3` becomes `4/4`.

D8. `test/cli.test.ts`:
- Add a `serve`-continues test that seeds a conflicting app. It must:
  - set/save/restore `HANSE_AGENTS_HOME` (the importer uses `agentsHome()` = `HANSE_AGENTS_HOME`, not
    `HANSE_HOST_AGENTS`);
  - seed the coordinator DB `apps` row for the conflicting app with
    `openCoordinatorDatabase(stateHome)` and
    `INSERT INTO apps (id, project_id, app_key, path, contract, created_at) ...`, then close it
    (existing pattern at `test/cli.test.ts:273-288`); without this row the importer iterates zero
    apps and the test is a false green;
  - seed the non-empty legacy tree under that temp agents home and a different non-empty mounts tree
    under `HANSE_HOST_MOUNTS`;
  - assert `serve` reaches listening instead of exiting 1 and that the conflict is logged.
- Follow the existing `serve startup order` harness (`:206-265`) for env save/restore and SIGTERM
  cleanup.

D9. `test/runner-git.test.ts`: no change; confirm `:310-322`, `:539-546` still pass with the shared
    constant.

**Acceptance:** every focused suite is green; the four reject flips resolve; the marker assertions
match the divergence-recorded/handled policy; the agent-media rejection uses runner mode.

**Verification:**

```bash
npx vitest run test/runner-containers.test.ts test/runner-validate.test.ts test/manager.test.ts \
  test/attachments.test.ts test/permission-policy.test.ts test/agent-media.test.ts \
  test/agent-file.test.ts test/config.test.ts test/runner-handshake.test.ts test/cli.test.ts \
  test/runner-git.test.ts
```

---

## Phase E - Documentation and stage record

**Goal:** the docs describe the cutover truth and the stage is recorded.

**Files and exact changes**

E1. `docs/current-state.md`:
- `:45-47` container topology: the app container mounts the app dir, the agents root, and read-only
  `HANSE_HOST_MOUNTS` leaves at `/run/hanse/attachments` and `/run/hanse/git/app` (not under
  `/data/agents/...`).
- `:246-249` runner API: API `4..4`; API 4 is the mount-layout isolation boundary; coordinator+runner
  move as a unit; no runner-only rollback.
- `:1134-1145`, `:1351-1353`, `:1803`, `:1952` as needed for the new app-visible paths.
- `:1813-1829`: rewrite the importer paragraph. The stale "an unrecorded app with conflicting
  non-empty old/new content fails startup closed" text must become "keeps the populated mounts
  destination, logs `runner_layout_conflict` once, records the app as handled, and never aborts
  `serve`"; the empty-legacy and marker semantics must match Phase C.

E2. `docs/deployment.md`:
- `:15-16`, `:958-963` mount layout wording.
- `:356-394`: rewrite the importer/rollback paragraphs; the stale "startup fails instead of choosing
  one" text must become the best-effort "keep the mounts destination, log once, record, continue"
  behavior; keep the backup/rollback caveats.
- `:520-537` split-updates section: change "runner declares API `3..3`; API 3 is the isolation
  boundary; N-1/rollback" to "runner declares `4..4`; API 4 is the mount-layout isolation boundary;
  coordinator+runner move as a unit; no runner-only rollback". Keep the additive stats/`oomEvents`
  wording scoped to the new baseline only where it remains true (the version is no longer `3`).
- Add the **required runtime deploy check**: after deploy, start one app and confirm inside the app
  container that `/run/hanse/attachments` and `/run/hanse/git/app` are the read-only mounts of the
  expected mounts leaves and are readable by the agent (tmpfs-then-bind ordering). Mark it a required
  named runbook step.

E3. `docs/conventions.md:148-154`: the coordinator writes git files under
    `<HANSE_HOST_MOUNTS>/<projectId>/<appKey>/git/` bound read-only at `/run/hanse/git/app`; operator
    attachments are at `/run/hanse/attachments`; the mounts root is never app-writable.

E4. `docs/design/README.md`: add the stage entry with status "design `oracle` PASS; plan `momus`
    (this plan); implemented and verified (journal 0067)".

E5. `docs/plans/README.md`: add the `0054` plan entry.

E6. `docs/design/mount-layout-cutover.md`: update the status line from "not implemented" to
    "implemented and verified (journal 0067)" and note the final targeted re-review/plan result.

E7. `docs/journal/0067-mount-layout-cutover.md` + `docs/journal/README.md`: record the stage
    (bind cutover, visible roots, best-effort importer, API 4, tests, verification evidence, accepted
    limitations, required runtime deploy check).

E8. Historical note only (do not rewrite): `docs/design/git-credentials.md:213` and
    `docs/design/attachments-and-drafts.md:185` describe the pre-cutover app-visible paths; they are
    superseded for the app-visible path. No content change required.

**Acceptance:** all docs named in design §8 reflect the new layout and API; the deploy-runbook runtime
check is present; the design/plan/journal indexes and the journal record exist.

**Verification:** `npm run check:sensitive` (plus the full gate set below).

---

## Risks and accepted limitations

| Risk / limitation | Mitigation / residual |
| --- | --- |
| **agent-media limitation** - `show_image`/`send_file` do not accept `/run/hanse/attachments` (`path_outside_app`) | Documented in the design §5.4/§9 and pinned by a runner-mode test. It was already the effective behavior after the mounts split; a follow-up may add a mounts-root mapping. The agent still reads operator attachments via normal file tools under the allow-root. |
| **Legacy trees remain inside the rw agents-root bind** | They are no longer created, but pre-existing leftovers are agent-visible and potentially agent-writable depending on ownership. The importer reads them only; the recovery copy can import agent-written files only when the mounts leaf is missing/empty. Operators may remove them as host root after backup; no destructive cleanup in this stage. |
| **Old running containers cannot read new attachment paths until restarted** | After the coordinator upgrade, a new manifest/`file://` URL points at `/run/hanse/attachments`; an old container lacks it. Restart all running apps before sending new attachments. `ATTACHMENTS_POLICY_VERSION=4` and the changed env hash surface "Restart required". |
| **Rollback only to a hotfix-containing revision** | Rolling both images back to a pre-hotfix revision reintroduces the empty-legacy crash. API `4..4` refuses a mixed pair; rollback is image-only, both images, to a hotfix-containing revision, with no runner-only rollback. |
| **Importer may delay listening** | It never aborts, but a first/large legacy tree can delay `serve` while it hashes; the marker keeps later starts fast and the deployment `start_period` stays 300 s. The grace does not bound the hashing work. |
| **Runtime `/run` bind visibility** | A required named deploy-runbook check (Phase E) confirms both `/run` binds inside a real app container; `ReadonlyRootfs: true` makes a silent missing bind fail loudly. CI Docker is environment-gated, so this is a runtime check, not a unit gate. |
| **Path traversal / cross-app mounts** | `hostMountsAppDir` must be a real `<mounts>/<project>/<app>`; its segments must equal the agents root's (Phase A cross-check); leaf sources are re-checked by `requiredMountLeaf`; container targets are fixed constants. |
| **Deny-rule ordering regression** | The managed deny is appended after the existing four and deduped; deny patterns remain appended after allow-all/trusted roots so they win. |

## Verification

Focused suites run during execution (Phases A-D). The stage is done only when the full gate set is
green:

```bash
npm run lint
npm run typecheck
npm run typecheck:ui
npm test
npm run build
npm run check:sensitive
```

`npm run test:e2e` is **not** required: this stage changes no rendered route or client surface.

## Commit

One coherent stage commit containing only this stage's files: `src/shared/mounts.ts`,
`src/runner/server.ts`, `src/runner/validate.ts`, `src/opencode/manager.ts`,
`src/attachments/paths.ts`, `src/attachments/manifest.ts`, `src/attachments/delivery.ts`,
`src/http/chat.ts`, `src/opencode/policy.ts`, `src/coordinator/runner-layout-migration.ts`,
`src/cli/commands.ts`, `src/shared/runner-api.ts`, `src/runner/versions.ts`, `Dockerfile`,
`src/agent/spec.ts` (comment only), the tests in Phase D, and the docs/record in Phase E.

- The worktree already contains unrelated uncommitted work from other stages: the untracked
  `docs/design/session-branch-worktrees.md` and an unrelated "Session branch worktrees" hunk already
  present in `docs/design/README.md`. **Do not stage either.** Phase E4 edits
  `docs/design/README.md`, so stage that file hunk-by-hunk (`git add -p`) or temporarily
  restore/exclude the foreign entry; only the stage-0054 index entry may enter the commit.
- This stage's already-uncommitted hotfix files ARE part of the stage and must be staged/evolved:
  `src/coordinator/runner-layout-migration.ts`, `test/attachments.test.ts`, and the importer/doc
  hunks in `docs/current-state.md`/`docs/deployment.md`. Do not revert the
  `leafNeedsRecovery`/`treeHasFiles` hotfix.
- Do not push and do not deploy. The owner authorizes the commit; commit messages follow
  Conventional Commits (`type(scope): summary`).

## Plan review

**`momus` plan review: OKAY WITH FIXES (no blockers).** The architecture and contract freeze matched
the design and the code; the cited test/fixture references were valid. The fixes below are folded:

| ID | Finding | Resolution |
| --- | --- | --- |
| M1 | Commit/worktree hygiene was mislabeled; the unrelated `docs/design/session-branch-worktrees.md` and the foreign README hunk could enter the commit. | Commit section now names both artifacts, requires hunk-level staging of `docs/design/README.md`, and explicitly retains/evolves the stage hotfix files. |
| M2 | The `serve`-continues test could be a false green without a DB `apps` row. | D8 now requires `openCoordinatorDatabase(stateHome)` + `INSERT INTO apps ...` (pattern `test/cli.test.ts:273-288`) and a logged-conflict assertion. |
| M3 | Phase E did not explicitly reverse the stale "fails startup closed / startup fails" importer docs. | E1 `:1813-1829` and E2 `:356-394` now require rewriting those paragraphs to the non-aborting/divergence-recorded behavior. |
| m1 | `markerWasReadable` ambiguity for an absent marker. | C2 now sets `markerWasReadable = marker !== undefined`; absent is false. |
| m2 | `src/agent/spec.ts:32-36` was assigned in Phases A and B. | B10 now points to A4 and performs no duplicate edit. |
| m3 | D4 conflated the `:732` symlink case with `onConflict`. | D4 now states `:732` is an `onError`/`failed` case; `:733` marker=false follows. |

No blockers; the plan is ready for execution.
