# Design - Mount layout cutover

Status: **implemented and verified (journal 0067).** Design review `oracle` PASS after three rounds;
plan review `momus` OKAY WITH FIXES; all findings folded. Stage `0054-mount-layout-cutover`.

Scope: make `<HANSE_HOST_MOUNTS>/<project>/<app>/{attachments,git}` the only runtime source of truth
for operator attachments and managed git credentials, and stop mounting either leaf inside the
container agents root. The app container gets two fixed, non-legacy read-only targets under `/run`.
The legacy importer stops being a startup gate and becomes a best-effort, non-aborting copy. No
database schema migration, no new dependency, no Docker volume/namespace redesign.

## Delivery bindings

| Binding | Value |
| --- | --- |
| Design docs | `docs/design/`; this file; index `docs/design/README.md` |
| Stage | `0054-mount-layout-cutover` |
| Design reviewer | `oracle` (per `docs/process.md`); verdict PASS WITH FIXES, findings folded below |
| Plan | `docs/plans/` (to be written after re-review) |
| Journal | `docs/journal/` (`docs/journal/README.md`) |
| Documentation language | English |
| Verification | `npm run lint && npm run typecheck && npm run typecheck:ui && npm test && npm run build && npm run check:sensitive`; `npm run test:e2e` is not required (no rendered route changes) |
| Commit policy | one coherent stage commit, only on explicit owner authorization |

## 1. Context and problem

The runner creates one app container from a spec whose bind list currently nests the attachments leaf
and the git leaf inside the container agents root (`src/runner/server.ts:1129-1138`). Docker must
create the nested mountpoints inside the agents-root bind, so it leaves empty root-owned directories
at `<agentsRoot>/attachments` and `<agentsRoot>/home/.config/hanse/git`. The legacy importer treats a
non-empty legacy tree next to a non-empty mounts tree as `runner_layout_conflict` and the `serve`
startup path turns that into exit code 1 (`src/coordinator/runner-layout-migration.ts:650-655`,
`src/cli/commands.ts:914-920`).

The worktree already contains a hotfix that treats an *empty* legacy leaf as absent
(`leafNeedsRecovery`/`treeHasFiles`, `src/coordinator/runner-layout-migration.ts:517-547`). That
hotfix unblocks the immediate crash but leaves the root cause: Docker keeps creating legacy
mountpoints because the binds still target paths under the agents root. The correct fix is to remove
those nested targets entirely so Docker cannot create the legacy directories, while keeping new
attachments working.

Old operator attachments may be lost (owner decision). Keeping them through a non-fatal best-effort
import is still preferred when it adds no correctness risk, because this is a public repository and
the import is cheap.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | `<HANSE_HOST_MOUNTS>/<project>/<app>/{attachments,git}` is the only runtime source of truth for operator attachments and managed git credentials. The coordinator and runner never write git credentials or operator attachments under the agents root in runner mode. |
| R2 | No app-container bind target may be under the container agents root (`/data/agents/...`) except the agents root itself. Docker must no longer create `<agentsRoot>/attachments` or `<agentsRoot>/home/.config/hanse/git`. |
| R3 | The app-container bind list becomes exactly: the app directory; the agents root; `${hostMountsAppDir}/attachments:/run/hanse/attachments:ro` when attachments are enabled; `${hostMountsAppDir}/git:/run/hanse/git/app:ro`. |
| R4 | The fixed container targets are shared constants reused by the one-shot git sandbox; the one-shot sandbox keeps `/run/hanse/git/app` unchanged. |
| R5 | In runner mode the coordinator materializes git credentials with `visibleDir: /run/hanse/git/app`, so `GIT_CONFIG_GLOBAL`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, and `HANSE_CREDENTIALS_DIR` match the git bind. |
| R6 | `attachmentVisibleRoot` returns `/run/hanse/attachments` only when a mounts root is configured (runner+mounts); otherwise it keeps the existing behavior (`/data/agents/<project>/<app>/attachments` for host path mode without mounts, host agents path for supervisor). The prompt manifest, inline `file://` parts, and permission allow-root use it. |
| R7 | Runner validation relaxes the fixed `/run` git root **only** for `GIT_CONFIG_GLOBAL`, `GIT_ASKPASS`, `HANSE_CREDENTIALS_DIR`, and the parsed `GIT_SSH_COMMAND` path. Every other `ENV_PATH_KEYS` value (`HOME`, `TMPDIR`, `XDG_*`, `OPENCODE_DB`, `HANSE_OPENCODE_PASSWORD_FILE`, ...) stays constrained to the agents root/app dir. It also requires `hostMountsAppDir`'s final two segments to equal `hostAgentsRoot`'s final two segments (`mount_source_unsafe` on mismatch). `hostPathForSpecEnv` maps the fixed git path back to `<hostMountsAppDir>/git`. |
| R8 | `credentialDenyPatterns()` denies the new git path (appended after the existing patterns, deduped against the legacy home path); policy tests cover deny and allow. `ATTACHMENTS_POLICY_VERSION` is bumped to `4` because the model-visible attachments root changes. |
| R9 | The legacy importer is best-effort: it fills a destination only when it is missing/empty, never overwrites a populated mounts leaf, treats an empty legacy leaf as absent, and **never aborts** `serve`. It may delay listening while hashing a first/large legacy tree; the marker keeps later starts fast and the deployment `start_period` stays at 300 s. |
| R10 | No database schema change (attachment `rel_path`s are already relative), no new dependency, no Docker volume/namespace redesign. Supervisor mode keeps its current layout. `show_image`/`send_file` keep their existing roots and do not accept `/run/hanse/attachments` in this stage (documented limitation, section 5.4). |
| R11 | Coordinator and runner move together, enforced by bumping the runner API version pair to `4`. Rollback is only safe to a revision that contains the empty-legacy hotfix. All running apps are restarted before new attachments are sent. |

### Quality-attribute scenarios

| ID | Scenario |
| --- | --- |
| Q1 | An app created in the new layout is started, then `hanse serve` restarts: the importer sees an empty legacy leaf and a populated mounts leaf, logs nothing fatal, and `serve` reaches listening. |
| Q2 | An app container is created with attachments and git enabled: its bind targets are only the app dir, the agents root, `/run/hanse/attachments`, and `/run/hanse/git/app`, none under `/data/agents/<project>/<app>/`. |
| Q3 | The agent reads a freshly uploaded attachment from `/run/hanse/attachments/<session>/<name>`; the prompt manifest and inline `file://` URL use the same path. |
| Q4 | The agent runs native git: `GIT_CONFIG_GLOBAL`, `GIT_ASKPASS`, `HANSE_CREDENTIALS_DIR`, and the parsed `GIT_SSH_COMMAND` path all resolve inside `/run/hanse/git/app`, which is the read-only bind of the mounts git leaf. |
| Q5 | A legacy tree and a mounts tree both contain different, non-empty content: the importer keeps the mounts tree, logs `runner_layout_conflict` for that app, records it handled, and `serve` continues. |
| Q6 | A corrupt marker file is present: `serve` logs the marker error and continues; the importer does not abort. |
| Q7 | An agent calls `show_image`/`send_file` with `/run/hanse/attachments/...`: it is rejected as `path_outside_app` (documented limitation, not a regression). |
| Q8 | After the coordinator upgrade, a still-running old app container cannot read a newly sent attachment's manifest/`file://` path until it is restarted; the operator restarts apps before sending new attachments. |

## 3. Verified facts

### 3.1 Current app-container binds and container paths

- The app container bind list is built at `src/runner/server.ts:1129-1138`: app dir at 1130, agents
  root at 1131, attachments at 1132-1136, git via `mountsGitBind(spec)` at 1137.
- The attachments target is `path.posix.join(spec.containerAgentsRoot, MOUNTS_ATTACHMENTS_DIR)` =
  `/data/agents/<project>/<app>/attachments` (`src/runner/server.ts:1134`).
- `mountsGitBind` targets `/<containerAgentsRoot>/home/.config/hanse/git`
  (`src/runner/server.ts:549-560`).
- The app container has a `/run` tmpfs (`tmpfs: { "/run": "rw,nosuid,size=16m" }`,
  `src/runner/server.ts:1139-1142`), and the one-shot git container already mounts the managed
  credential directory at `/run/hanse/git/app` (`src/runner/server.ts:1475-1488,1567-1577`).
- Runner-created containers set `ReadonlyRootfs: true` (`src/runner/docker.ts:1203-1207`), so a
  silent missing bind is user-visible as a read-only failure.
- `GIT_CONTAINER_APP_CREDENTIAL_DIR = "/run/hanse/git/app"` is a local constant in
  `src/runner/server.ts:99`; it is reused by `managedGitEnv` (`:613-640`), the one-shot git mount
  (`:1477`) and the test mount (`:1569`), and as `visibleDir` for the test materializer (`:1541`).

### 3.2 Coordinator materialization and visible roots

- `InstanceManager.ensure` pre-creates the mount leaves with `#ensureMountsAppDirs`
  (`src/opencode/manager.ts:1128,1486-1502`). With a mounts root it creates
  `mountsAttachmentsDir(...)` and `mountsGitDir(...)` (`:1494-1500`); without one it creates
  `<appRoot>/attachments` next to the app HOME (`:1496`).
- Git is materialized at `src/opencode/manager.ts:1208-1228`. It passes `mountsRoot` when
  `this.#options.hostMounts !== undefined` (`:1216-1218`) but does not pass `visibleDir`, so the
  env fragment defaults to `<home>/.config/hanse/git` (`src/git/materialize.ts:501-521`).
- `credentialEnv(visibleDir)` returns `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`,
  `GIT_TERMINAL_PROMPT`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_ASKPASS_REQUIRE`,
  `HANSE_CREDENTIALS_DIR`, `LC_ALL`, and `LANG` (`src/git/materialize.ts:433-449`). The values are
  `visibleDir`-relative, so passing the correct `visibleDir` is sufficient.
- These env values are merged into the app spec env at `src/opencode/manager.ts:1304-1321`
  (`...gitEnv` at 1318); `GIT_CEILING_DIRECTORIES` is separate (`:1314`).
- `attachmentVisibleRoot` (`src/opencode/manager.ts:831-839`) delegates to
  `attachmentVisibleRoot()` in `src/attachments/paths.ts:41-62`. The runner branch (`pathMode "host"`)
  returns `DEFAULT_AGENT_AGENTS_ROOT/<project>/<app>/attachments`
  (`src/attachments/paths.ts:48-55`); the supervisor branch returns the host agents path
  (`:56-62`).
- `attachmentsPathMode()` returns `"host"` when both host workspace and host agents are configured
  (runner mode) and `"container"` otherwise (`src/opencode/manager.ts:819-824`). It does **not**
  consider `hostMounts`, although production `serve` requires all three in runner mode
  (`src/cli/commands.ts:805-815`).
- The visible root feeds the permission allow-root (`src/opencode/manager.ts:1692-1700`), the prompt
  manifest (`src/attachments/manifest.ts:25-48`), and inline `file://` parts
  (`src/attachments/manifest.ts:51-63`). `manifestFor`/`sendPartsForPlan` do not currently pass a
  mounts root (`src/attachments/delivery.ts:219-235`, `src/http/chat.ts:1017-1033`).

### 3.3 Policy

- `ATTACHMENTS_POLICY_VERSION = 3` (`src/opencode/policy.ts:66`) is folded into the launch/settings
  hash (`src/opencode/manager.ts:605-615,1673-1679`) and the runtime policy snapshot
  (`src/opencode/manager.ts:1691-1707`).
- `credentialDenyPatterns` currently denies the opencode `auth.json`, `<home>/.config/hanse/git/*`,
  `<appRoot>/mcp-token`, and the opencode password file (`src/opencode/policy.ts:187-194`).
- `resolvePermissionPaths` adds the explicit `attachmentsRoot` to the trusted roots
  (`src/opencode/policy.ts:203-225,221`); `buildPermissionPolicy` converts a root to `<root>/*`
  (`src/opencode/policy.ts:168-171`). Deny patterns are appended last so they win
  (`src/opencode/policy.ts:181-194`).

### 3.4 Runner spec validation

- `ENV_PATH_KEYS` contains `HOME`, `XDG_*`, `OPENCODE_DB`, `TMPDIR`, `MISE_DATA_DIR`,
  `HANSE_OPENCODE_AUTH_FILE`, `HANSE_OPENCODE_PASSWORD_FILE`, `GIT_CONFIG_GLOBAL`, `GIT_ASKPASS`,
  and `HANSE_CREDENTIALS_DIR` (`src/runner/validate.ts:59-73`).
- `validateRunnerSpec` maps host paths to the fixed container roots (`:495-506`) and requires every
  `ENV_PATH_KEYS` value to be inside the container agents root or app dir (`:508-513`). It parses
  `GIT_SSH_COMMAND` with `parseGitSshCommand` and applies the same containment (`:514-520`).
- `hostPathForSpecEnv` maps a spec env value back through the agents root or app dir only
  (`src/runner/validate.ts:539-552`); it has no branch for a fixed `/run` git path. Its only runtime
  caller is `HANSE_OPENCODE_PASSWORD_FILE` (`src/runner/server.ts:436-455`).
- `hostMountsAppDir` is validated to a real `<mounts>/<project>/<app>` directory
  (`src/runner/validate.ts:394-418`), and `hostAgentsRoot` is separately derived from `stateDir`
  (`:463-478`); there is no cross-check that the two `<project>/<app>` pairs agree. `attachmentsReadOnly`
  requires `hostMountsAppDir` (`:491-493`).
- In the shared spec validator, `hostMountsAppDir` is deliberately excluded from `specHash`
  (`src/agent/spec.ts:37-43,288-303`), while env values are hashed (`:299`). In host mode the shared
  validator does not apply the container containment (`:344-355`), so `/run/...` env values pass
  there; the runner's own loop is the one that must be relaxed.

### 3.5 Legacy importer and startup

- `runRunnerLayoutMigration` computes the legacy paths `<appRoot>/attachments` and
  `<appRoot>/home/.config/hanse/git` and the mounts paths under `<mounts>/<project>/<app>`
  (`src/coordinator/runner-layout-migration.ts:603-610`).
- A completed app is skipped unless a legacy tree needs recovery (`:611-618`); the hotfix
  `leafNeedsRecovery`/`treeHasFiles` treats an empty legacy leaf as absent (`:517-547`).
- `copyLeaf` copies into a temp dir, verifies the tree hash, then renames (`:434-488`). With the
  hotfix it fills an empty destination (`:441-484`) but still throws `runner_layout_conflict` when
  both trees are non-empty and differ (`:454-460`).
- Current call order: `readMarker` before the loop (`:584,181-205`); `ensureMountsAppDir` and
  `cleanupStaleTemps` outside the per-app `try` (`call at :608`, `:619`); `persistMarker` inside the
  try (`:634`); the loop only catches `runner_layout_conflict` (`:641-648`). Per-app conflicts are
  collected and, after visiting every app, rethrown (`:650-655`).
- The CLI call logs conflicts and maps the throw to `return 1` (`src/cli/commands.ts:897-921`, catch
  at `:914-920`), aborting `serve` before `createHttpServer` (`src/cli/commands.ts:1094`). The
  importer is still awaited, so a large/corrupt legacy tree delays listening; the deployment
  `start_period` is 300 s (`docs/deployment.md:391`).
- The marker (`state/hanse/runner-layout.json`, mode `0600`) records per-app verified tree summaries
  and completion (`src/coordinator/runner-layout-migration.ts:26,549-571,580-662`).

### 3.6 Legacy trees remain inside the rw agents root

- The app container mounts `<hostAgentsRoot>:<containerAgentsRoot>:rw`
  (`src/runner/server.ts:1131`). That bind includes the legacy paths
  `<agentsRoot>/attachments` and `<agentsRoot>/home/.config/hanse/git`
  (`src/coordinator/runner-layout-migration.ts:603-610`).
- They are therefore agent-visible and potentially agent-writable. The legacy git dir is tool-denied
  only by the `<home>/.config/hanse/git/*` pattern (`src/opencode/policy.ts:187-194`). The legacy
  attachments path is **not** tool-denied; `external_directory` is allow-all
  (`src/opencode/policy.ts:196-225`).
- `leafNeedsRecovery` can re-copy a legacy tree when the mounts leaf is missing/empty
  (`src/coordinator/runner-layout-migration.ts:534-547`), so agent-written legacy files could be
  imported in that window.

### 3.7 `agent-media` is a separate reader with its own root

- `AgentMediaService.#resolveSource` accepts `/data/workspace/...` and
  `/data/agents/<project>/<app>/{tmp,attachments}/...`, and otherwise rejects in runner mode
  (`src/agent-media/service.ts:354-388`). It maps `attachments/` under the **agents** app root.
- Both the HTTP and MCP constructors set `appRoot: appStateRoot(deps.agentsHome, ...)` (the agents
  app root) and `pathMode` from `manager.attachmentsPathMode()`
  (`src/http/agent-media.ts:50-57`, `src/mcp/ssh-protocol.ts:254-260`).
- So a manifest path `/run/hanse/attachments/...` is rejected by `show_image`/`send_file`. The mounts
  split had already made its `attachments/` mapping point at the wrong physical root; this stage
  makes the rejection the documented behavior rather than a hidden gap.

### 3.8 Runner API version and image labels

- `src/shared/runner-api.ts:1-3` and `src/runner/versions.ts:7-8` both declare API version `3`, and
  the handshake (`isRunnerCompatible`, `src/shared/runner-api.ts:12-20`) accepts a mixed
  coordinator/runner. `serve` logs the required version and refuses an incompatible runner
  (`src/cli/commands.ts:828`).
- `Dockerfile:366-367` labels the runner image `org.hanse.api.min="3"` / `org.hanse.api.max="3"`.
- `test/config.test.ts:191-192` pins `RUNNER_API_VERSION`/`MIN_RUNNER_API_VERSION` to `3`.
- `test/runner-handshake.test.ts` does **not** derive everything from the shared constant:
  `:24-40` hardcodes `minApiVersion: 3` and expects `apiVersion/min/max = 3/3/3`; `:59-66` uses
  `{apiVersion: 4, minApiVersion: 4}` as the **out-of-window** case; `:108-116` expects `/v1/meta`
  `apiVersion=3, minApiVersion=3`.
- `docs/current-state.md:246-249` says the runner API stays at `3` and that coordinator-only and
  runner-only rollback remain possible; `docs/deployment.md:520-537` says the runner declares
  `3..3` and that API 3 is the isolation boundary. Both are superseded by API `4..4`.

### 3.9 Tests that encode the current behavior

- `test/runner-containers.test.ts:539-564` asserts the exact bind list with attachments and git
  targets under `/data/agents/project/a`.
- `test/runner-validate.test.ts:77-96` has a base `raw(f)` fixture **without** `hostMountsAppDir`;
  `:248-260` asserts `hostPathForSpecEnv("GIT_CONFIG_GLOBAL")`; `:262-288` exercises
  `GIT_SSH_COMMAND`; `:314-322` rejects managed git keys outside the app mounts.
- `test/manager.test.ts:3955-3985` is a runner fixture **without** `hostMounts` and asserts the
  runner `attachmentVisibleRoot` is `/data/agents/p/web/attachments`.
- `test/attachments.test.ts:162-204` asserts `attachmentVisibleRoot` runner output and the policy
  allow-root; migration tests at `:458-735` include reject expectations at `:543,:634,:684,:732`.
- `test/permission-policy.test.ts:177` pins `ATTACHMENTS_POLICY_VERSION` to `3`; `:53,154-166,568+`
  build and order the credential deny patterns.
- `test/runner-git.test.ts:310-322,539-546` already assert the one-shot git container uses
  `/run/hanse/git/app`.
- `test/agent-media.test.ts` / `test/agent-file.test.ts` exercise `show_image`/`send_file` source
  resolution.

### 3.10 Deployment constraint

- The deployment guide requires upgrading coordinator and runner together
  (`docs/deployment.md:535`) and documents the mount layout and importer at
  `docs/deployment.md:15-16,356-394,958-963`. This stage enforces that contract with the API version
  bump instead of relying on deploy discipline.
- `docs/deployment.md:520-537` must change from "runner declares API `3..3`; API 3 is the isolation
  boundary; N-1/rollback" to "runner declares `4..4`; API 4 is the mount-layout isolation boundary;
  coordinator+runner move as a unit; no runner-only rollback". `docs/current-state.md:246-249` must
  likewise change from "runner API stays at 3; coordinator-only and runner-only rollback remain
  possible" to API 4 and no runner-only rollback.

## 4. Alternatives considered

| Alternative | Why not |
| --- | --- |
| Keep the nested `/data/agents/...` targets and rely on the empty-legacy hotfix | Leaves the root cause: Docker keeps creating legacy mountpoints, and a future non-empty legacy leaf (or a lost hotfix) re-creates the crash class. |
| Delete the legacy importer entirely | Simplest code, but it discards old operator attachments for existing public installs. The owner accepts that loss, but best-effort import is cheap and has no correctness risk, so delete is the fallback, not the choice. |
| Keep the importer but make only `runner_layout_conflict` non-fatal | Other per-app errors (unsafe/unstable/verify) would still abort `serve`; the requirement is that no importer error aborts startup. |
| Put the new leaves under a new `/hanse` tmpfs or a new Docker volume | Adds a volume/namespace redesign and a new deployment requirement; bind mounts already work and the one-shot git container already proves `/run` mounts. |
| Change the app container to mount the whole mounts app dir at one path | Would expose `git` and `attachments` under one writable-looking root and complicate deny/allow policy; two explicit read-only leaves keep the permission model unchanged. |
| Move attachments to the agents root and leave git under mounts | Attachments must be app-immutable and are already physically under mounts; leaving them under the agents root keeps the nested-mount crash and weakens tamper resistance. |
| Reintroduce a DB column/absolute paths for attachments | `rel_path` is already relative (`src/attachments/paths.ts:101-108`); a schema migration would add risk for no benefit and is a non-goal. |
| Accept `/run/hanse/attachments` in `show_image`/`send_file` now | Requires threading the mounts root into `AgentMediaService` and a new mapping branch; the owner chose the documented limitation for this stage (a follow-up may map it). |
| Add a spec flag to negotiate the attachments target for mixed versions | The runner API version bump now refuses the mixed pair at handshake; a spec flag would be a second, weaker mechanism. |

## 5. Decision

### 5.1 Fixed container targets (shared constants)

Add two exported constants to `src/shared/mounts.ts` next to the existing leaf names:

```ts
/** Fixed app-container path for the managed git credential leaf (read-only). */
export const GIT_CONTAINER_APP_CREDENTIAL_DIR = "/run/hanse/git/app";
/** Fixed app-container path for the operator attachments leaf (read-only). */
export const ATTACHMENTS_CONTAINER_DIR = "/run/hanse/attachments";
```

- `GIT_CONTAINER_APP_CREDENTIAL_DIR` is the existing value from `src/runner/server.ts:99`; the local
  constant is removed and the shared one imported by the runner (git bind, managed git env, one-shot
  git mount, test materializer), the coordinator (`visibleDir`), `src/runner/validate.ts`, and
  `src/opencode/policy.ts` (deny pattern).
- `/run` is safe for both: the app container has a `/run` tmpfs (`src/runner/server.ts:1141`), so
  only the empty mountpoint lives in tmpfs; the bind content is the host mounts volume and is not
  size-limited by the 16 MiB tmpfs. The one-shot git container already mounts
  `.../git:/run/hanse/git/app:ro` (`src/runner/server.ts:1477,1569`), and Moby's `WithMounts`
  appends tmpfs before sorting the OCI mount list, so the pattern is proven. `/run` holds no
  persisted secrets; on restart the tmpfs is recreated and the bind re-applied.
- One app per container means `/run/hanse/attachments` cannot collide across apps.

### 5.2 App-container binds (exact)

In `src/runner/server.ts` `#createOrAdoptContainer` (`:1129-1138`), the binds become:

```ts
binds: [
  `${spec.hostAppDir}:${spec.containerAppDir}:${spec.appDirReadOnly === true ? "ro" : "rw"}`,
  `${spec.hostAgentsRoot}:${spec.containerAgentsRoot}:rw`,
  ...(spec.attachmentsReadOnly === true
    ? [`${requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_ATTACHMENTS_DIR)}:${ATTACHMENTS_CONTAINER_DIR}:ro`]
    : []),
  ...mountsGitBind(spec),
],
```

and `mountsGitBind` (`:549-560`) returns
`` [`${requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_GIT_DIR)}:${GIT_CONTAINER_APP_CREDENTIAL_DIR}:ro`] ``.

- The app dir and agents root binds are unchanged.
- The attachments bind is present only when `attachmentsReadOnly === true`; the existing pre-check
  `requiredMountLeaf(spec.hostMountsAppDir, MOUNTS_ATTACHMENTS_DIR)` in `ensure()` (`:949-951`) stays.
- The git bind is present only when `hostMountsAppDir` is defined, exactly as today.
- No bind target is under `spec.containerAgentsRoot` except the agents root itself. Docker therefore
  stops **creating** `<agentsRoot>/attachments` and `<agentsRoot>/home/.config/hanse/git`; any
  pre-existing leftovers remain inside the rw agents root (section 3.6, section 6).
- The `requiredMountLeaf` helper and `mountsGitBind` keep the same fail-closed behavior
  (`mount_source_unsafe`) when a leaf is missing, symlinked, or not a directory (`:538-547`).

### 5.3 Coordinator git materialization and env

In `src/opencode/manager.ts:1208-1228`, pass the fixed `visibleDir` when the coordinator is in the
mounts layout (i.e. when `mountsRoot` is passed):

```ts
gitEnv = materializeGitCredentials({
  agentsRoot: this.#runtimeRoot,
  appRoot: path.dirname(isolated.HOME),
  home: isolated.HOME,
  projectId: app.projectId,
  appKey: app.appKey,
  ...(this.#options.hostMounts === undefined ? {} : {
    mountsRoot: this.#options.hostMounts,
    visibleDir: GIT_CONTAINER_APP_CREDENTIAL_DIR,
  }),
  identity: { ... },
  auth: snapshot.gitAuth,
});
```

The resulting env fragment is path-only and matches the bind:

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

- The managed files continue to be written physically to `<mounts>/<project>/<app>/git`
  (`src/git/materialize.ts:509-521`); only the appended `visibleDir` changes. The wrapper scripts
  discover their own directory, so the same file content works at the new mount location.
- Supervisor mode (no mounts root) is unchanged: git stays at `<home>/.config/hanse/git` and the env
  keeps that path.
- `#ensureMountsAppDirs` already creates both mounts leaves in runner mode
  (`src/opencode/manager.ts:1486-1502`); the git leaf is still created even with no credential so the
  read-only bind always has a source. Reword its stale comment (`:1486-1491`), which currently says
  the bind "shadows the legacy agents-root path".

### 5.4 Model-visible attachments root (gated on mounts)

In `src/attachments/paths.ts:41-62`, add an optional `mountsHome` to `AttachmentVisibleRootInput` and
gate the fixed target on mounts presence, not `pathMode` alone (m1):

```ts
if (input.pathMode === "host" && input.mountsHome !== undefined) {
  return ATTACHMENTS_CONTAINER_DIR; // "/run/hanse/attachments"
}
if (input.pathMode === "host") {
  return path.posix.join(DEFAULT_AGENT_AGENTS_ROOT, <project>, <app>, "attachments"); // old no-mounts behavior
}
return path.join(input.agentsHome, <project>, <app>, "attachments"); // supervisor
```

- Thread `mountsHome` from `manager.attachmentVisibleRoot` (`src/opencode/manager.ts:831-839`),
  `ManifestInput` (`src/attachments/manifest.ts:14-34`), `manifestFor`/`sendPartsForPlan`
  (`src/attachments/delivery.ts:219-253`), and the send path (`src/http/chat.ts:1017-1033`, pass
  `deps.mountsHome`). In production runner mode all three of `hostWorkspace`, `hostAgents`, and
  `hostMounts` are set (`src/cli/commands.ts:805-815`), so the mount leaf carries the new path.
- Because the manifest (`src/attachments/manifest.ts:25-48`) and inline `file://` parts (`:51-63`)
  call `attachmentVisibleRoot`, the agent now sees `/run/hanse/attachments/<session>/<name>` and
  reads exactly the read-only bind.
- The physical storage path is unchanged: `attachmentAppRoot` uses `mountsAppRoot` when a mounts root
  is configured (`src/attachments/paths.ts:21-31`); upload, commit, read, and reconcile continue to
  use that physical mounts path. This statement is scoped to the operator-attachment pipeline; it
  does **not** mean every reader understands the new path (see the agent-media limitation below).
- The permission allow-root follows the same value (`src/opencode/manager.ts:1692-1700`), producing
  `/run/hanse/attachments/*` (`src/opencode/policy.ts:168-171`).

**Documented limitation - agent-media (M2).** `show_image`/`send_file` do **not** accept
`/run/hanse/attachments` in this stage. `AgentMediaService.#resolveSource` maps only the workspace
and the agents app root (`src/agent-media/service.ts:354-388`), and both constructors set
`appRoot` to the agents app root (`src/http/agent-media.ts:50-57`,
`src/mcp/ssh-protocol.ts:254-260`). Operator attachments are therefore not `show_image`/`send_file`
inputs. This was already the effective behavior after the mounts split (the service's `attachments/`
mapping already pointed at the agents root, not the mounts physical root); this stage makes it
explicit and pins it with a test. A follow-up may add a mounts-root mapping to `AgentMediaService`.
The agent can still read operator attachments directly through its normal file tools under the
allow-root.

### 5.5 Runner validation and host path mapping (M1)

In `src/runner/validate.ts`:

1. Import `GIT_CONTAINER_APP_CREDENTIAL_DIR` and `MOUNTS_GIT_DIR`.
2. Keep the generic containment loop for every `ENV_PATH_KEYS` value (`:508-513`) and add a
   **git-only** exception:

```ts
const MANAGED_GIT_PATH_KEYS = new Set([
  "GIT_CONFIG_GLOBAL",
  "GIT_ASKPASS",
  "HANSE_CREDENTIALS_DIR",
]);

for (const [key, value] of Object.entries(spec.env)) {
  if (!ENV_PATH_KEYS.has(key)) continue;
  if (isInside(containerAgentsRoot, value) || isInside(containerAppDir, value)) continue;
  if (
    hostMountsAppDir !== undefined &&
    MANAGED_GIT_PATH_KEYS.has(key) &&
    isInside(GIT_CONTAINER_APP_CREDENTIAL_DIR, value)
  ) continue;
  throw invalid(`${key} must stay inside the application's container mounts: ${value}`);
}
```

   `HOME`, `TMPDIR`, `XDG_*`, `OPENCODE_DB`, `HANSE_OPENCODE_PASSWORD_FILE`, and every other
   `ENV_PATH_KEYS` entry are **not** allowed under `/run/hanse/git/app`. This prevents an unintended
   `HOME=/run/hanse/git/app` or a password-file path being accepted there; the password file reaches
   `containerEnvironment` through `hostPathForSpecEnv` (`src/runner/server.ts:436-455`).
3. Extend only the `GIT_SSH_COMMAND` check (`:514-520`): the parsed path is allowed inside
   `containerAgentsRoot`, `containerAppDir`, or (when `hostMountsAppDir` is set)
   `GIT_CONTAINER_APP_CREDENTIAL_DIR`.
4. Add the segment cross-check **inside** the `if (rawHostMountsAppDir !== undefined)` block
   (`:484-490`), where `config.hostMounts` is narrowed to a string. Reuse the relative segments
   already computed by `resolveHostMountsAppDir` (`:413`) and
   `path.relative(config.hostAgents, hostAgentsRoot)` (`:475`), or realpath `config.hostMounts`
   before comparing, to avoid symlink/canonicalization drift. A mismatch is
   `MountSourceUnsafeError` (`mount_source_unsafe`):

```ts
// inside `if (rawHostMountsAppDir !== undefined)`; both segments are already resolved:
const mountsSegments = path.relative(config.hostMounts, hostMountsAppDir).split(path.sep); // [:413]
const agentSegments = path.relative(config.hostAgents, hostAgentsRoot).split(path.sep);     // [:475]
if (
  mountsSegments.length !== 2 ||
  mountsSegments[0] !== agentSegments.at(-2) ||
  mountsSegments[1] !== agentSegments.at(-1)
) {
  throw new MountSourceUnsafeError(
    "hostMountsAppDir does not match the application's agents root",
  );
}
```

   The implementation should reuse the relative segments rather than recomputing from an
   unrealpathed root, and must keep the check inside the narrowed block. This stops app A's spec from
   pointing at app B's mounts dir now that the runner trusts `hostMountsAppDir` to authorize a fixed
   credential root.
5. Extend `hostPathForSpecEnv` (`:539-552`) before the agents-root/app-dir branches:

```ts
if (spec.hostMountsAppDir !== undefined && isInside(GIT_CONTAINER_APP_CREDENTIAL_DIR, value)) {
  const hostGitRoot = path.join(spec.hostMountsAppDir, MOUNTS_GIT_DIR);
  return value === GIT_CONTAINER_APP_CREDENTIAL_DIR
    ? hostGitRoot
    : mapToHostPath(GIT_CONTAINER_APP_CREDENTIAL_DIR, value, hostGitRoot, key);
}
```

   `HANSE_CREDENTIALS_DIR` equals the root exactly, so the equality branch is required;
   `mapToHostPath` rejects an exact-root match (`src/runner/names.ts:90-99`). Keep this branch
   minimal: it is reachable only for the managed git path keys, and today only tests exercise it
   (the only runtime caller is the password file at `src/runner/server.ts:438`). The legacy
   agents-root/app-dir branches remain for the no-mounts cases.
- `src/agent/spec.ts` needs no validation change: in host mode it does not apply container
  containment (`:344-355`), and `/run/...` is outside `/data/state`, so `parseEnv` and
  `parseGitSshCommand` accept it. Only stale comments are reworded (`src/agent/spec.ts:32-36`).

### 5.6 Policy and security

- Extend `CredentialDenyOptions` (`src/opencode/policy.ts:173-179`) with an optional
  `credentialsDir?: string`. `credentialDenyPatterns` keeps the legacy
  `permissionPattern(path.join(home, ".config", "hanse", "git"))` and **appends** the managed dir
  pattern after the existing four, deduped when it equals the legacy home path (m5):

```ts
const patterns = [
  authJsonPattern,
  permissionPattern(path.join(options.home, ".config", "hanse", "git")),
  mcpTokenPattern,
  passwordFilePattern,
];
if (options.credentialsDir !== undefined) {
  const managed = permissionPattern(options.credentialsDir);
  if (!patterns.includes(managed)) patterns.push(managed);
}
return patterns;
```

- Pass `credentialsDir: GIT_CONTAINER_APP_CREDENTIAL_DIR` from both manager call sites
  (`src/opencode/manager.ts:1702-1707` and `#verifyPolicy` at `:3851-3858`) when
  `this.#options.hostMounts !== undefined`; leave `src/opencode/launcher.ts` (supervisor/B0)
  unchanged. This keeps `DENY[0]` and probe expectations stable while adding
  `/run/hanse/git/app/*`.
- Bump `ATTACHMENTS_POLICY_VERSION` from `3` to `4` (`src/opencode/policy.ts:66`) because the
  model-visible attachments root and the deny set change. This changes the launch/settings hash
  (`src/opencode/manager.ts:605-615,1673-1679`), so the existing "Restart required" marker appears
  and the container recreates on the next explicit restart.
- The app is still allow-all for tool file access except credentials. The hard boundary remains the
  container mount list: only `/run/hanse/git/app` (ro) carries credentials. The deny pattern is the
  tool-level guardrail, as before.

### 5.7 Migration: best-effort, non-aborting import

Keep `runRunnerLayoutMigration` as a startup best-effort importer. Mounts is authoritative.

**Contract.** `runRunnerLayoutMigration` resolves and never rejects. It may **delay** listening while
it hashes a first/large legacy tree; the marker keeps later starts fast, and operators should allow
the documented deployment grace (`docs/deployment.md:391`, 300 s `start_period`). The grace does not
bound the hashing work - a first/large tree can exceed it - so the contract is only that the importer
does not *abort* serve.

**Per-app order (M5).** Keep the completed-skip check valid while moving the I/O into the try:

1. Before the skip check, compute the per-app paths **without I/O**, using
   `mountsAppRoot(mountsRoot, projectId, appKey)`:
   `mountsAppDir`, `newAttachments = path.join(mountsAppDir, MOUNTS_ATTACHMENTS_DIR)`, and
   `newGit = path.join(mountsAppDir, MOUNTS_GIT_DIR)` (today `ensureMountsAppDir` both computes and
   creates them at the call at `:608`; split path computation from creation).
2. Keep the `completed.has(key)` + `leafNeedsRecovery(oldAttachments, newAttachments)` +
   `leafNeedsRecovery(oldGit, newGit)` skip check (`:611-618`) on those computed paths.
3. Inside the per-app `try`, call `ensureMountsAppDir` (which re-validates/realpaths, `:394-421`) and
   `cleanupStaleTemps` (`:619`), then migrate both leaves.
4. Wrap `readMarker` (`:584`) in `try/catch`; on failure call
   `onError({code:"runner_layout_marker_invalid", message})`, set `markerWasReadable = false`, and
   continue with an empty marker. Do not abort.
5. Catch **all** per-app errors, not only `RunnerLayoutMigrationError`/`runner_layout_conflict`: log
   via `onError` with the app's project/app, increment `failed`, skip the app, continue.
6. Never rethrow an aggregate conflict. Remove the
   `if (conflicts.length > 0) throw new RunnerLayoutMigrationError(...)` at `:650-655`.

**Conflict accounting (m4).** `copyLeaf`/`migrateLeaf` run per **leaf**, but a conflict is counted per
**app**. Return a result that distinguishes "same/empty, no conflict" from "diverged, destination
kept":

```ts
interface LeafMigration { summary: TreeSummary | null; conflict: boolean }
function copyLeaf(...): LeafMigration;   // conflict:false except a both-non-empty divergence
function migrateLeaf(...): LeafMigration;
```

- "Same/empty/present destination" and "copied" return `conflict: false`.
- A both-non-empty divergence keeps the destination and returns
  `{ summary: destinationSummary, conflict: true }`; it does not throw.
- The per-app loop runs both leaves, calls `onConflict({code:"runner_layout_conflict", ...})`
  **once per app** if either leaf reports `conflict`, increments `conflicts` **once**, and records
  the app **once** in the marker. Both leaves diverging still counts one app.
- Unsafe/unstable/verify-fail still throws internally; the per-app catch logs via `onError` and
  counts `failed`.

**Counters and marker policy.** `RunnerLayoutMigrationResult` (`:80-84`) gains `conflicts` and
`failed`:

- `migrated`: apps recorded/refreshed in the marker in this pass, including a divergence recorded as
  handled.
- `skipped`: completed apps with no recovery needed.
- `conflicts`: a subset of `migrated` (apps that kept a populated destination on divergence), counted
  once per app.
- `failed`: per-app non-fatal errors that were not recorded.
- `markerWasReadable`: **false** when the marker is absent, unreadable, or corrupt; true only when a
  valid marker was read.
- `alreadyDone = migrated === 0 && failed === 0 && markerWasReadable` (a fresh install has no
  marker, so it is false).

**Marker write policy.** Write/refresh the marker only when at least one app was recorded in this pass
(`migrated > 0`; a divergence recorded as handled counts as recorded). Do **not** create a marker on
a fresh install where every app fails, so `test/attachments.test.ts:733` stays marker=false. If a
marker already existed and a pass only skips apps, do not rewrite it. `persistMarker` is best-effort:
on failure call `onError`, keep the in-memory `markerApps`/`completed` set, and continue; the final
best-effort retry must not abort.

**`copyLeaf` table** (the return now carries `{summary, conflict}`):

| Source | Destination | Result |
| --- | --- | --- |
| missing | any | no copy; keep destination summary if present; `conflict:false` |
| present | missing | copy and verify; `conflict:false` |
| empty | present | keep destination (empty legacy is absent); `conflict:false` |
| same tree | present | keep destination; `conflict:false` |
| present | empty dir | replace the empty dir with the verified copy; `conflict:false` |
| non-empty, different | non-empty | **keep destination**, return `{summary: destination, conflict:true}`; the loop calls `onConflict` once per app; do not throw |
| unsafe/unstable/verify-fail | any | throw internally; the per-app catch logs via `onError`, counts `failed`, skips the app, continues |

`leafNeedsRecovery`/`treeHasFiles` (`:517-547`) keep the hotfix semantics: empty legacy is absent; a
completed app is re-scanned only when its mounts destination is missing/empty while the legacy tree
has files.

**Marker and idempotency.** Per-app completion is still written to
`state/hanse/runner-layout.json` (mode `0600`) after a successful app. A divergent app is recorded
handled; if its mounts destination later disappears, `leafNeedsRecovery` re-copies from the preserved
legacy tree. The importer never deletes or modifies the legacy trees.

**CLI.** `src/cli/commands.ts:897-921` keeps the call but replaces the aborting catch: on an
unexpected top-level throw it logs `runner_layout_migration_failed` and continues (`serve` listens);
it no longer calls `db.close()`/`return 1` for the importer. Normal per-app conflicts are logged
through `onConflict` and do not throw.

**Simpler alternative (rejected, still valid fallback).** Delete
`src/coordinator/runner-layout-migration.ts`, the CLI call, and the marker. It is less code and
removes the startup-incident class, but it discards old operator attachments for existing public
installs. Best-effort import is preferred because it only fills missing/empty destinations, never
overwrites authoritative mounts content, and (with the total handling above) cannot abort startup.

### 5.8 Runner API version 4 (M3)

Bump the same-tag contract to version `4` so the handshake refuses a mixed coordinator/runner at
`serve` instead of failing each app start later:

- `src/shared/runner-api.ts`: `RUNNER_API_VERSION = 4`, `RUNNER_API_MIN = 4`, `RUNNER_API_MAX = 4`.
- `src/runner/versions.ts`: `RUNNER_API_VERSION = 4`, `MIN_RUNNER_API_VERSION = 4`.
- `Dockerfile:366-367`: bump the runner image labels `org.hanse.api.min` and `org.hanse.api.max`
  from `3` to `4`.
- Update `test/config.test.ts:191-192` to `4`. Update `test/runner-handshake.test.ts` explicitly:
  `:24-40` hardcoded `minApiVersion: 3` and expected `3/3/3` become `4` / `4/4/4`; `:59-66` uses
  `{apiVersion: 4, minApiVersion: 4}` as the out-of-window case, which becomes `5` (or
  `RUNNER_API_VERSION + 1`); `:108-116` `/v1/meta` expectation `3/3` becomes `4/4`.
- Correct the docs truth: `docs/current-state.md:246-249` and `docs/deployment.md:520-537` move from
  API 3 / runner-only rollback to API `4..4`, "coordinator+runner move as a unit", "API 4 is the
  mount-layout isolation boundary", and "no runner-only rollback".
- `isRunnerCompatible` (`src/shared/runner-api.ts:12-20`) and the `serve` handshake
  (`src/cli/commands.ts:828`) then reject new-coordinator/old-runner and old-coordinator/new-runner.
- This replaces the weaker "same-tag deploy discipline" with an enforced contract. The coordinator
  and runner move together; there is no runner-only rollback.

## 6. Data and path model

| Artifact | Physical host path | App-container path | Mode | Writer |
| --- | --- | --- | --- | --- |
| Application directory | `<hostWorkspace>/...` | `/data/workspace/...` | rw (or ro for master) | operator/repo |
| Agents root | `<hostAgents>/<project>/<app>` | `/data/agents/<project>/<app>` | rw | coordinator + agent |
| Operator attachments (live) | `<HANSE_HOST_MOUNTS>/<project>/<app>/attachments` | `/run/hanse/attachments` | ro | coordinator only |
| Managed git credentials (live) | `<HANSE_HOST_MOUNTS>/<project>/<app>/git` | `/run/hanse/git/app` | ro | coordinator only |
| One-shot git credential dir | `<HANSE_HOST_MOUNTS>/<project>/<app>/git` | `/run/hanse/git/app` | ro | coordinator/runner |
| Legacy attachments (backup/source) | `<hostAgents>/<project>/<app>/attachments` | inside the rw agents-root bind; **not** a bind target | potentially agent-writable depending on ownership | importer reads only; agent may write via bash |
| Legacy git (backup/source) | `<hostAgents>/<project>/<app>/home/.config/hanse/git` | inside the rw agents-root bind; **not** a bind target | potentially agent-writable depending on ownership; tool-denied by home-git pattern | importer reads only; agent may write via bash |
| Marker | `<state>/hanse/runner-layout.json` | n/a | 0600 | coordinator |

- `<project>/<app>` segments are `sanitizeAppKey`-normalized (`src/shared/mounts.ts:16-32`), matching
  the agents-root segments. The runner cross-check (section 5.5) enforces equality.
- Attachment `rel_path`/`temp_rel_path` stay forward-slash relative
  (`src/attachments/paths.ts:101-108`), so no DB change.
- **The legacy trees are not isolated backups.** They live inside the rw agents-root bind and remain
  agent-visible. Ownership varies: root-owned Docker-created empty dirs are not agent-writable, while
  uid-1000 legacy content can be written by the agent. The legacy attachments path is not tool-denied
  (`external_directory` is allow-all), and the legacy git dir is denied only by the
  `<home>/.config/hanse/git/*` pattern. The importer reads them only; the recovery copy can import
  agent-written legacy files only when the mounts leaf is missing/empty. Operators should remove
  leftover root-owned dirs as host root after backup; this stage adds no destructive cleanup.
- The table does not change supervisor mode: there the attachments and git paths remain under the
  host agents app root and are model-visible directly (`src/attachments/paths.ts:56-62`,
  `src/opencode/manager.ts:1486-1502`).

## 7. Security considerations

| Threat / concern | Mitigation / residual |
| --- | --- |
| Agent reads managed git credentials | Credentials are a read-only bind at `/run/hanse/git/app`; `credentialDenyPatterns` denies `/run/hanse/git/app/*` in addition to the legacy home path; the container mount list is the hard boundary. |
| Agent tampers with the live attachments or credentials | Both live leaves are read-only and physically on the mounts volume; the app cannot write them. |
| Secret material in the `/run` tmpfs | Only mountpoints live in tmpfs; content is the host bind. No credential or attachment bytes are written to tmpfs. |
| Docker-created legacy dirs / root-owned mountpoints | No longer **created** because the nested targets are gone. Pre-existing leftovers remain inside the rw agents root, are agent-visible, and need host-root cleanup after backup (section 6). Root-owned Docker leftovers are not agent-writable; uid-1000 legacy content can be. |
| Legacy attachments are potentially agent-writable and not tool-denied | Accepted residual: `external_directory` is allow-all, so the agent can read `<agentsRoot>/attachments` and, depending on ownership, may write it; the recovery copy can import those files only when the mounts leaf is missing/empty. No new deny or destructive cleanup is added in this stage. |
| Legacy git dir exposure | Kept tool-denied by `<home>/.config/hanse/git/*` (existing pattern); the new managed deny is appended. |
| Import overwrites authoritative mounts content | `copyLeaf` only fills missing/empty destinations and keeps a populated destination on divergence (recorded, non-fatal). Legacy trees are never modified. |
| Startup denial of service via a bad legacy tree or marker | Importer never aborts; per-app and marker errors are logged and skipped. It may delay listening while hashing a large first tree; the marker keeps later starts fast, and operators should allow the documented deployment grace. The 300 s `start_period` does not bound the hashing work. |
| Path traversal / cross-app mounts | `hostMountsAppDir` must be a real `<mounts>/<project>/<app>` directory (`src/runner/validate.ts:394-418`), its `<project>/<app>` must equal the agents root's, and leaf sources are re-checked by `requiredMountLeaf` (`src/runner/server.ts:538-547`); container targets are fixed constants. |
| Deny-rule ordering regression | Deny patterns remain appended after allow-all and trusted roots (`src/opencode/policy.ts:181-194`); the new path is appended after the existing four and deduped (section 5.6). |
| Model path spoofing | The manifest and inline `file://` URLs are server-built from `attachmentVisibleRoot`; the model cannot choose the root. |
| Mixed coordinator/runner | Runner API version `4` makes the handshake refuse the mix at `serve` (section 5.8). |

## 8. Compatibility and rollout

- **One-time app restart is required.** The spec hash changes because the git env values change
  (env is hashed, `src/agent/spec.ts:299`), and `ATTACHMENTS_POLICY_VERSION` bumps to 4. The existing
  `pendingRestart`/settings hash mechanism shows "Restart required"; an explicit restart recreates
  the container with the new binds and env.
- **Restart all running apps before sending new attachments.** An old container keeps working **for
  pre-existing paths only**; after the coordinator upgrade, a new attachment manifest or inline
  `file://` URL points at `/run/hanse/attachments`, which the old container does not have until it is
  restarted. New attachments sent to an old container are unreadable.
- **Coordinator and runner move together; no runner-only rollback.** The runner API version pair is
  bumped to 4, so the `serve` handshake refuses a mixed pair (`src/shared/runner-api.ts:12-20`,
  `src/cli/commands.ts:828`) rather than failing each app start later. `Dockerfile:366-367` labels
  follow to `4..4`.
- **Rollback only to a revision that contains the empty-legacy hotfix.** Rolling back both images to
  a pre-hotfix revision reintroduces the incident: `HEAD`'s `copyLeaf` throws on an empty legacy leaf
  next to a populated mounts leaf, and an unmarked app can crash-loop `serve` again.
- **Old DB attachment rows remain valid.** `rel_path` is relative; if the legacy tree is imported (or
  already present under mounts) the file resolves; if not, the row becomes `missing` on read, which
  the owner accepts.
- **New uploads/reads work after the restart.** Physical storage is unchanged; only the
  model-visible path changes. The agent reads the new path; `show_image`/`send_file` keep the
  documented limitation (section 5.4).
- **Old legacy directories stop being created.** Leftovers remain inside the rw agents-root bind
  (potentially agent-writable depending on ownership) and are a backup/source only; the importer
  reads them once and never deletes them. Operators may remove them as host root after a backup
  (`docs/deployment.md:394`).
- **Rollback is image-only** (both images, to a hotfix-containing revision, with no runner-only
  rollback). The mounts leaves are the same physical sources for the old nested binds, so no reverse
  data migration is needed.
- **Documentation to update during implementation (not in this design-only stage):**
  `docs/conventions.md:152-154`; `docs/deployment.md:15-16,356-394,520-537,958-963`;
  `docs/current-state.md:45-47,246-249,1134-1145,1351-1353,1803,1813-1829,1952`;
  `Dockerfile:366-367` (API labels); and the `docs/design/README.md` index entry.
- **Historical design records (NEW-10).** `docs/design/git-credentials.md:213` and
  `docs/design/attachments-and-drafts.md:185` describe the pre-cutover `<agentsRoot>/...`
  app-visible paths. They are implemented/historical records, not current-state docs; they do not
  need rewriting, but they are superseded for the app-visible path.

## 9. Non-goals

- A database schema migration or converting attachment paths to absolute paths (`rel_path` is already
  relative).
- Extending `show_image`/`send_file` to accept `/run/hanse/attachments` (documented limitation,
  section 5.4; a follow-up may add a mounts-root mapping).
- Deleting the legacy importer/module (kept as the accepted fallback).
- Guaranteeing preservation of pre-cutover operator attachments.
- A new Docker volume, namespace, or rootless redesign; bind mounts stay.
- Changing supervisor-mode paths or the one-shot git sandbox target (it already uses
  `/run/hanse/git/app`).
- Mixed coordinator/runner version compatibility (now refused by the API version bump).
- Content hashing or integrity verification of attachments.
- Destructive cleanup of leftover legacy directories (operator action after backup).

## 10. Tests and acceptance criteria

### 10.1 Tests to update or add (M6)

| File | Change |
| --- | --- |
| `test/runner-containers.test.ts` | Update the bind list at `:539-564` to `/run/hanse/attachments` and `/run/hanse/git/app`; add an assertion that every bind target parsed from `container:target[:mode]` is not under `/data/agents/project/a` except the agents-root bind. Keep the missing-source `mount_source_unsafe` case. |
| `test/runner-validate.test.ts` | **Keep the base `raw(f)` fixture in the legacy no-`hostMountsAppDir` form** (`:77-96`) and its current assertions (`:248-260,262-288,314-322`). Add a separate mounts-layout fixture/test that sets `hostMountsAppDir`, creates both mounts leaves, uses the `/run/hanse/git/app` git env paths, and exercises the `hostPathForSpecEnv` mapping back to `<mounts>/<project>/<app>/git`. Add a non-git key under `/run/hanse/git/app` (for example `HOME`) reject case, and a `hostMountsAppDir` vs agents-root segment-mismatch `mount_source_unsafe` case. |
| `test/manager.test.ts` | Keep the existing no-mounts runner test with its `/data/agents/p/web/attachments` expectation (`:3955-3985`). Add a runner+mounts fixture (set `hostMounts`) and assert the materialized git env uses `/run/hanse/git/app`, the deny patterns include `/run/hanse/git/app/*`, and `attachmentVisibleRoot` is `/run/hanse/attachments`. |
| `test/attachments.test.ts` | Update `attachmentVisibleRoot` runner expectations (`:162-204`) to cover both no-mounts (old `/data/agents/...`) and mounts (`/run/hanse/attachments`) and the policy allow-root. Flip **all** reject expectations to the new contract: `:543` (both non-empty), `:634` (git divergence), `:684` (completed app then later conflict), `:732` (symlinked legacy source) must resolve and report via `onConflict`/`onError`, not reject. Update the marker assertions for divergence-recorded-handled: `:548` and `:639` now assert the marker **exists**; `:693` expects `["a","b"]` (both apps recorded, b diverged-handled); `:733` stays marker=false because every app failed in that pass (all-failed policy). Add an "empty legacy leaf + populated destination" case, a "corrupt marker continues" case, a "per-app unsafe source does not throw" case, and a "failing marker write does not abort the pass" case. Add a manifest/inline `file://` test for `/run/hanse/attachments`. |
| `test/permission-policy.test.ts` | Change the version assertion at `:177` to `4`; add the `/run/hanse/git/app/*` deny assertion and verify it is appended after the existing four and deduped with the legacy home path when equal. |
| `test/agent-media.test.ts` / `test/agent-file.test.ts` | Add a test pinning that `show_image`/`send_file` reject `/run/hanse/attachments/...` with `path_outside_app`; use `pathMode: "runner"` (the current fixture is `supervisor`, `test/agent-media.test.ts:71-73`) so the test matches the documented runner limitation. |
| `test/config.test.ts` / `test/runner-handshake.test.ts` | Update `test/config.test.ts:191-192` to `4`. In `test/runner-handshake.test.ts`, `:24-40` hardcoded `minApiVersion: 3` and the `3/3/3` expectation become `4` / `4/4/4`; `:59-66` changes the out-of-window handshake from `{apiVersion:4, minApiVersion:4}` to `{apiVersion:5, minApiVersion:5}` (or `RUNNER_API_VERSION+1`); `:108-116` `/v1/meta` expectation `3/3` becomes `4/4`. |
| `test/cli.test.ts` | Add a `serve`-continues test that seeds a conflicting app. It must set/save/restore `HANSE_AGENTS_HOME` (the importer uses `agentsHome()` = `HANSE_AGENTS_HOME` or the default state dir, `src/runtime/paths.ts:20-27`, `src/cli/commands.ts:903`, **not** `HANSE_HOST_AGENTS`), seed the legacy tree under that temp agents home, and seed the mounts tree under `HANSE_HOST_MOUNTS`; then assert `serve` reaches listening instead of exiting 1. |

### 10.2 Required deploy/runtime check

CI Docker is environment-gated, so the design promotes the runtime visibility check to a **required
named deploy-runbook step**: after deploying, start one app and confirm inside the app container that
both `/run/hanse/attachments` and `/run/hanse/git/app` are the read-only mounts of the expected
mounts leaves and are readable by the agent (tmpfs-then-bind ordering). This complements the unit
assertion that every app-container bind target is outside the agents-root path except the agents root
itself; `ReadonlyRootfs: true` (`src/runner/docker.ts:1203-1207`) makes a silent missing bind fail
loudly.

### 10.3 Acceptance criteria

- An app container created with attachments and git enabled has exactly the four binds in R3, and no
  target under `/data/agents/<project>/<app>/`.
- Starting such an app once and then restarting `hanse serve` does not abort on
  `runner_layout_conflict`; an empty legacy leaf next to a populated mounts leaf is ignored.
- A both-non-empty divergence keeps the mounts destination, logs the conflict once, records the app
  and writes/refreshes the marker (both leaves diverging still counts one app), and `serve`
  continues. A corrupt marker, an unsafe per-app source, and a failing marker write all log and
  continue; a fresh install where every app fails does not create a marker.
- The agent reads a new attachment at `/run/hanse/attachments/...`, and native git uses
  `/run/hanse/git/app` for config, SSH, askpass, and `HANSE_CREDENTIALS_DIR`.
- `show_image`/`send_file` reject `/run/hanse/attachments/...` as `path_outside_app` (documented
  limitation).
- `credentialDenyPatterns` denies `/run/hanse/git/app/*`; `ATTACHMENTS_POLICY_VERSION` is `4`; a
  `hostMountsAppDir` segment mismatch is `mount_source_unsafe`; the runner API constants and image
  labels are `4` (`4..4`).
- No DB migration is added; attachment `rel_path`s are unchanged and remain relative.
- The required deploy/runtime check confirms both `/run` binds inside a real app container.
- All verification commands in the Delivery bindings table pass, and the documentation list in
  section 8 is updated in the implementation commit.

## 11. Change surface (for the plan)

| File | Change |
| --- | --- |
| `src/shared/mounts.ts` | Add `GIT_CONTAINER_APP_CREDENTIAL_DIR` and `ATTACHMENTS_CONTAINER_DIR`. |
| `src/runner/server.ts` | Import the shared git constant (remove the local one); retarget `mountsGitBind` and the attachments bind; keep the one-shot git mount on the shared constant. |
| `src/runner/validate.ts` | Git-only `/run` allowance; `GIT_SSH_COMMAND` allowance; `hostMountsAppDir` vs agents-root segment cross-check; `hostPathForSpecEnv` mapping. |
| `src/opencode/manager.ts` | Pass `visibleDir` to `materializeGitCredentials`; pass `mountsHome` to `attachmentVisibleRoot`; pass `credentialsDir` to `credentialDenyPatterns`; reword the `#ensureMountsAppDirs` comment. |
| `src/attachments/paths.ts` | Add `mountsHome` to the `attachmentVisibleRoot` input; gate the `/run` result on mounts presence; reword the stale comment (`:37-40`). |
| `src/attachments/manifest.ts` | Add `mountsHome` to `ManifestInput` and pass it to `attachmentVisibleRoot`. |
| `src/attachments/delivery.ts` | Thread `mountsHome` through `manifestFor`/`sendPartsForPlan`/`sendPartsForAttachments`. |
| `src/http/chat.ts` | Pass `deps.mountsHome` into `sendPartsForPlan` (`:1017-1033`). |
| `src/opencode/policy.ts` | Add `credentialsDir` to `CredentialDenyOptions`; append/dedupe the managed den; bump `ATTACHMENTS_POLICY_VERSION` to 4. |
| `src/coordinator/runner-layout-migration.ts` | Best-effort non-aborting semantics: compute mounts paths before the completed-skip check; `ensureMountsAppDir`/`cleanupStaleTemps` inside the per-app try; marker catch; per-app total catch; best-effort marker writes only when `migrated > 0`; `copyLeaf`/`migrateLeaf` return `{summary, conflict}` coalesced once per app; new result counters/`onError`; remove aggregate throw. |
| `src/cli/commands.ts` | Log and continue on an importer failure instead of `return 1`. |
| `src/shared/runner-api.ts` | `RUNNER_API_VERSION=4`, `RUNNER_API_MIN=4`, `RUNNER_API_MAX=4`. |
| `src/runner/versions.ts` | `RUNNER_API_VERSION=4`, `MIN_RUNNER_API_VERSION=4`. |
| `Dockerfile` | Bump `org.hanse.api.min`/`org.hanse.api.max` from `3` to `4` (`:366-367`). |
| `src/agent/spec.ts` | Comment-only clarification of `attachmentsReadOnly` (`:32-36`); no behavior change. |
| `src/agent-media/service.ts` | No code change; the documented limitation is pinned by tests (a follow-up may add a mounts-root mapping). |
| `test/*` | Per section 10.1 (including the API-4 handshake/meta cases and the `HANSE_AGENTS_HOME`-seeded CLI test). |
| `docs/*` | Per section 8, including the API-4 wording in `docs/current-state.md:246-249` and `docs/deployment.md:520-537`, the `Dockerfile` label note, and the `docs/design/README.md` index entry. |

## 12. Owner decisions and open questions

Owner decisions already made for this stage:

1. Loss of old operator attachments is acceptable; the main requirement is that new attachments work.
2. The owner authorized the full feature-delivery cycle for the stage.
3. Mounts is authoritative; `runner_layout_conflict` must not crash startup.
4. Best-effort legacy import is preferred over deleting the importer when it adds no correctness risk.
5. `show_image`/`send_file` do not accept `/run/hanse/attachments` in this stage; the limitation is
   documented and tested, with a follow-up possible (M2).
6. The runner API version is bumped to 4 to enforce the coordinator/runner same-tag contract (M3).

Open questions: **none.** The remaining choices (fixed `/run` targets, `visibleDir`, gated visible
root, total best-effort import semantics) are resolved above and do not require a new owner decision.

## 13. Review

**First-round Oracle design review: PASS WITH FIXES (no blockers).** The fixed-`/run` target approach
was accepted. All first-round must-fold findings were folded in the prior revision:

| ID | Finding | Resolution in this revision |
| --- | --- | --- |
| M1 | `/run` validation allowance was broader than R7 and could accept `HOME`/`TMPDIR`/`XDG_*`/password under the credential root; no `hostMountsAppDir` vs agents-root cross-check. | §5.5 now allows `/run` only for `GIT_CONFIG_GLOBAL`, `GIT_ASKPASS`, `HANSE_CREDENTIALS_DIR`, and parsed `GIT_SSH_COMMAND`; R7 states the restriction; a project/app segment cross-check (`mount_source_unsafe`) and tests were added. |
| M2 | `agent-media` (`show_image`/`send_file`) does not understand the new model-visible path. | Owner chose the documented-limitation option; §5.4/§9/§7 state it, note it was already effective after the mounts split, and a rejection test is added (section 10.1). |
| M3 | "Old containers keep working" and mixed-version/rollback claims were overstated. | §8 now says old containers only serve pre-existing paths and new attachment paths are unreadable until restart; all apps must be restarted before new attachments; rollback only to a hotfix-containing revision; runner API bumped to 4 to refuse mixed pairs (section 5.8). |
| M4 | Legacy trees are not "not mounted"; they sit inside the rw agents-root bind and are agent-writable. | §3.6, §6, and §7 corrected; the residual (legacy attachments not tool-denied; recovery may import agent-written files only when mounts leaf missing/empty) is explicit; the legacy git home deny is kept; operator host-root cleanup is documented; no destructive cleanup added. |
| M5 | Best-effort importer contract was not achieved; "never blocks" was false. | §5.7 now specifies total per-app handling (marker catch, ensure/cleanup inside try, catch all errors, best-effort marker writes, no aggregate throw), corrects "never aborts / may delay listening", and defines `alreadyDone`; tests added. |
| M6 | Test plan could not pass against current fixtures. | §10.1 keeps the no-mounts base fixture, adds a separate mounts fixture, flips all four reject expectations (`:543,:634,:684,:732`), adds manifest/`file://`, marker/unsafe-source/marker-write/CLI tests, and promotes the runtime `/run` visibility check to a required deploy-runbook step. |
| m1 | `attachmentVisibleRoot` gated on `pathMode` alone. | §5.4 adds `mountsHome` gating and preserves the no-mounts path; tests cover both. |
| m2 | Documentation update list incomplete. | §8 now lists `docs/conventions.md:152-154`, `docs/deployment.md:15-16,356-394,958-963`, `docs/current-state.md:45-47,1134-1145,1351-1353,1803,1813-1829,1952`, and the design index. |
| m3 | Citation drift / stale comments. | `ensureMountsAppDir` call cited at `:608`; stale comments to reword in `src/agent/spec.ts:32-36`, `src/attachments/paths.ts:37-40`, `src/opencode/manager.ts:1486-1491` are listed. |
| m4 | Conflict-recording API and `alreadyDone` undefined. | §5.7 specifies `copyLeaf`/`migrateLeaf` returning the destination summary on divergence and documents `alreadyDone`. |
| m5 | Deny-pattern order/dedupe unspecified. | §5.6 appends the managed pattern after the existing four and dedupes it when equal to the legacy home path. |
| m6 | `hostPathForSpecEnv` `/run` branch implied to be on the credential path. | §5.5 notes it is test-only today (only runtime caller is the password file) and keeps it minimal. |

**Second-round Oracle design review: PASS WITH FIXES (no blockers; core decision intact).** The
second round confirmed M1, M2, M4, m1, m3, m5, and m6 folded, and marked M3, M5, M6, m2, and m4 as
partial. They are now folded as follows:

| ID | Round-2 status | Folded in this revision |
| --- | --- | --- |
| M1 | FOLDED (robustness nit) | §5.5 places the segment cross-check inside the narrowed `if (rawHostMountsAppDir !== undefined)` block and reuses the already-resolved relative segments (`:413`, `:475`) / realpaths `config.hostMounts` to avoid symlink drift. |
| M2 | FOLDED (test nit) | §10.1 pins the agent-media rejection with `pathMode: "runner"`. |
| M3 | NOW FOLDED | §5.8 adds `Dockerfile:366-367` labels `3 -> 4`; §3.10/§5.8/§8 correct `docs/current-state.md:246-249` and `docs/deployment.md:520-537` to API `4..4`, "coordinator+runner as a unit", "no runner-only rollback", "API 4 is the mount-layout isolation boundary". |
| M4 | FOLDED | §3.6/§6/§8 use "potentially agent-writable depending on ownership" consistently (root-owned Docker leftovers vs uid-1000 legacy content). |
| M5 | NOW FOLDED | §5.7 specifies path computation before the completed-skip check, `ensureMountsAppDir`/`cleanupStaleTemps` inside the try, marker writes only when `migrated > 0`, best-effort marker writes, `markerWasReadable` (absent/unreadable/corrupt = false), and corrects the 300 s grace wording. |
| M6 | NOW FOLDED | §10.1 records the exact `test/runner-handshake.test.ts:24-40,59-66,108-116` updates (hardcoded 3 -> 4; out-of-window 4 -> 5/`RUNNER_API_VERSION+1`; meta 3/3 -> 4/4), the marker assertions `:548,:639,:693,:733`, and the `HANSE_AGENTS_HOME`-seeded CLI test. |
| m1 | FOLDED | Unchanged from round 1. |
| m2 | NOW FOLDED | §8/§11 add `docs/current-state.md:246-249`, `docs/deployment.md:520-537`, and `Dockerfile:366-367` to the change/update list. |
| m3 | FOLDED | Unchanged from round 1. |
| m4 | NOW FOLDED | §5.7 defines `LeafMigration {summary, conflict}`, per-app coalescing of `onConflict`/`conflicts`/marker recording, and updated counters/`alreadyDone`. |
| m5 | FOLDED | Unchanged from round 1. |
| m6 | FOLDED | Unchanged from round 1. |
| NEW-10 | FOLDED | §8 notes `docs/design/git-credentials.md:213` and `docs/design/attachments-and-drafts.md:185` are historical records superseded for the app-visible path, not requiring rewrite. |

**Final targeted re-review: PASS.** No remaining must-fold items. Implementation and verification
are recorded in journal 0067.
