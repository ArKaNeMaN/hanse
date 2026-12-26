# Design 0059 - Application page sections redesign

Status: **implemented and verified (2026-12-26)**; design review PASS (oracle round 3); plan
review PASS (momus); owner approved the prototype and all decisions. The approved visual/prototype
reference is the local, git-ignored harness at
`docs/design/artifacts/app-page-redesign/` (variant **Sections**, activity list **Stream**). Owner
review closed all product choices in the prototype iterations on 2026-12-25.

Scope: reorganize the normal application detail page (`/projects/:id/apps/:app`) into a compact
header, status ribbon, and three role-based sections (**Workspace**, **Agent**, **Access**), with a
stream timeline for process activity, a summary-only Git workbench with corrected commit semantics,
a dashboard-style Access section, and image details (packages + Dockerfile). No database migration.

Out of scope: the reserved master application page (it keeps its existing specialized layout and
master panel); schema/process-event producer changes; changing SSH/grant/approval/audit backends;
branch switching, remote listing, or repository file-list views in the page (their APIs remain, and
the IDE link remains); repository mutations not listed below; alternate activity layouts (Axis,
Markers); and deployment.

## 1. Context

- `ui/pages/AppPage.vue` currently renders a tall stack: header, `AppStateStrip` (runtime,
  settings, process history disclosure), `AppMemoryPanel`, collapsed `AppGroup` sections for Git,
  Image, SSH, and Danger. The page has strong individual components (`AppGitPanel`,
  `AppImagePanel`, `AppMemoryPanel`, `AppSshPanel`, `AppStateStrip`) but weak information
  hierarchy: runtime status, activity history, and three independent subsystems are interleaved.
- The approved prototype exercises a **Sections** layout on one synthetic app: compact identity
  header and actions; a runtime/settings/approval ribbon; tabs `Workspace`, `Agent`, `Access`;
  Workspace = Repository summary + Memory; Agent = activity stream + Agent runtime + Image; Access
  = pending approvals + active grants + allowed hosts + SSH audit.
- The prototype also encodes concrete behavior changes beyond layout:
  - Git shows counts by group only and exposes `Update` (fetch + fast-forward update), `Commit`
    (staged + untracked in one commit, unstaged preserved), and `Push`. The commit form moves into
    a confirmation dialog. The current backend `commitAll` runs `git add -A` and commits unstaged
    changes too — this must be corrected to match the approved semantics.
  - Agent activity shows only non-terminal process events in a grouped attempt timeline. The
    earliest event (launch/start) is always the bottom node of its attempt group; terminal
    events are represented by the group's outcome state and are not repeated as event rows;
    current running is a special live state, not an event pill; no launched attempt shows an
    explanatory empty state instead of an empty rail.
  - The SSH Access view defaults audit to `Errors`, shows the latest 5 entries from the last 7
    days, supports `Errors / All / Exec`, and replaces the checkbox allowlist save form with an
    allowed-hosts table, quick add from unallowed hosts, immediate removal, and bounded scrolling.
  - Image details exposes a dialog with declared packages/lock data and Dockerfile content; the
    process history is no longer duplicated inside the runtime strip.

## 2. Requirements and acceptance criteria

| ID | Requirement | Acceptance |
| --- | --- | --- |
| R1 | Sections layout for normal apps | The normal app page renders a compact header, status ribbon, and accessible `Workspace` / `Agent` / `Access` tablist. Workspace contains Repository + Memory; Agent contains Agent activity + Agent runtime + Image; Access contains Pending approvals + Active grants + Allowed hosts + SSH audit. Selected tab uses background/text styling only (no ornament). Tabs support arrow/Home/End keyboard navigation; active tab is in the URL query (`tab`), defaults to `workspace`, survives reload, and invalid values fall back safely. Master page remains unchanged. |
| R2 | Header, ribbon, delete access | Header shows app identity/kind/path and primary Chat, secondary Terminal/Settings, overflow Skills/Open IDE, and Delete application; a persistent footer expose Delete application too. Existing delete dialog and exact confirmation remain. Ribbon shows runtime state, uptime, derived last transition, settings state/restart notice (with the only duplicate-free restart-to-apply action), pending SSH approvals jump, Activity jump with attempt count, and quick Start/Restart action obeying existing permissions/busy/stopping rules. Deletion banner remains above content. |
| R3 | Git summary and actions | Repository card renders branch/upstream/ahead/behind/status, `Update`, `Commit`, `Push` (no Fetch button, no file list, no branch switch, no remotes card), group counts `Staged/Unstaged/Untracked/Conflicted`, and the last commit line. Commit opens a native dialog with required message, explains staged+untracked vs unstaged, validates and reports errors, and closes on success. Commit is disabled when no staged or untracked files exist. Update covers fetch+fast-forward update; Push keeps fast-forward/upstream rules. Refresh remains available as a read control. |
| R4 | Commit semantics backend | `GitService.commitAll` commits all already-staged entries plus all untracked non-ignored files while leaving unstaged modifications unstaged. If there are no staged or untracked changes (even with unstaged changes), it returns `nothing_to_commit`. Existing conflict/identity/detached/signing guards remain. Tests cover staged+untracked success, unstaged preservation, only-unstaged rejection, ignored files, and HTTP/service behavior. |
| R5 | Agent activity stream | Process events are grouped by `attemptId` into reverse-chronological attempt blocks. Each block derives an outcome state, start time, duration, source, attempt id, setup steps, and non-terminal events. The earliest attempt event is the bottom launch node; later non-terminal runtime events (`Ready`, runtime OOM-while-running, etc.) appear above it sorted newest-first. Setup phases after the launch node are behind a `Show N setup steps` disclosure. Terminal events (`stopped`, `failed`, `interrupted`) are not rendered as event rows; their outcome/error is shown in the block header/error line. The current non-terminal attempt renders a distinct live state (`Running now` / starting / stopping) instead of an outcome pill event. `Load older` reveals 5 attempts per click and loads older process-history pages as needed; live transitions merge without duplicates. Loading/error/empty states are explicit; with no attempts the card shows explanatory text instead of an empty timeline. |
| R6 | Agent runtime and Image | Agent runtime card shows status, uptime, last transition, runtime error, settings restart notice without a duplicate action button, and full-width two-column colored `Restart` (primary) / `Stop` (danger) controls; stopped/error exposes Start; busy/stopping states disable controls. Image card keeps existing build/check/rollback/history/full-log/restart behavior, shows build stages with vertical spacing, and adds a `Details` button opening a dialog with declared packages/lock table and Dockerfile content (or explicit empty/no-Dockerfile fallbacks); details content is bounded. |
| R7 | Access dashboard | Access renders Pending approvals, Active grants (active only), Allowed hosts, and SSH audit cards. Pending approvals retain approve/reject with inline padding and empty state; grants retain revoke for active grants. Allowed hosts loads all hosts + app allowlist, shows a table (Host/Address/User/Remove) capped in height with vertical scroll and sticky header, and a `TargetSelector` + `Add host` form listing only hosts not already allowed; add/remove persists immediately through the existing allowlist endpoint, updates the card count and emits change, and handles busy/errors/empty states. SSH audit defaults to `Errors`, supports `Errors` (error/exit) / `All` / `Exec`, filters to the last 7 days, shows at most 5 newest rows, preserves refresh, and renders filter-specific empty text plus a count. |
| R8 | Shared i18n and accessibility | Every new or changed product string uses shared en/ru catalogs with key parity; dates/relative times/plurals use existing locale helpers; no raw internal codes replace localized labels for known states (unknown upstream messages stay verbatim). Tabs, dialogs, disclosures, buttons, empty/loading/error regions, and live ribbon/activity updates are keyboard-accessible with visible focus; no SFC `<style>` blocks or `v-html`. |
| R9 | Responsive and visual contract | Desktop pages fit 1440 and 1280 widths without horizontal overflow: Workspace two-column (1.35fr/1fr), Agent two-column (activity + 18-22rem rail), Access approvals/grants+hosts/audit stack; breakpoints collapse to one column below 1024px and keep tables/scroll containers contained at 390px. Styling uses existing DESIGN.md tokens and `src/http/styles.css`; status/token colors match the prototype intent. All existing master behavior remains unchanged. |
| R10 | Verification and record | Unit/UI tests cover pure activity projection and commit semantics, rewritten components and AppPage; E2E covers tabs, activity, git commit dialog/update/push, SSH access actions, image details, delete path, master unchanged, i18n and responsive/tab states. All repository gates in `docs/process.md` pass (with `test:e2e` run), and the stage journal + indexes are updated. |

## 3. Decisions

### D1 - Page structure and tabs

- Keep the existing global shell/breadcrumb/sidebar untouched. Inside `AppPage.vue`, the normal
  (`!view.master`) branch becomes: compact header, ribbon, tablist, three tabpanels, footer. The
  master branch stays byte-for-byte behaviorally compatible with its current template and keeps
  `AppStateStrip`/master panel.
- Tab state is a local `ref<"workspace"|"agent"|"access">` bidirectionally synchronized with
  route query `tab`: query changes (reload/back/forward) update the ref; user tab clicks use a
  single `router.replace` preserving path/params/hash and all other query (including memory's
  `mem`), avoiding history spam. Query arrays/unknown/empty values normalize to `workspace` (the
  invalid value does not create a loop or extra history entry). Panels use `v-show` so existing
  child state (image/git/memory/activity) survives tab switches; ARIA uses `role="tablist"`,
  `role="tab"`, `aria-selected`, `aria-controls`, `role="tabpanel"`, `aria-labelledby`, roving
  `tabindex`, and Left/Right/Home/End handling. Selection is background plus text color only
  (no pseudo-element/dot) with visible focus. Initial normal-page data loads: existing
  runtime/image/process queries stay as today; Activity reuses the process query; SSH
  hosts+audit fetch on first Access activation; master never runs these normal-branch fetches.
- The old normal-branch `AppGroup` accordions, Danger group, and normal-branch `AppStateStrip`
  are removed from the normal template. `AppGroup` stays for other pages/master where used;
  `AppStateStrip` remains for master. Delete stays reachable via the header overflow menu and a
  footer button (same `AppDeleteDialog`, exact-name confirmation) and keeps the deletion banner.

### D2 - Header and ribbon

- Header uses existing `view.header`/identity/link data; title + kind badge + path remain
  prominent. Primary Chat, secondary Terminal/Settings, overflow menu for Skills, Open IDE, and
  Delete. Footer shows identity/path note and Delete. Keep stable IDs on key actions/dialogs so
  E2E and accessibility selectors stay stable.
- Ribbon is inline markup in `AppPage` (or a small local component if tests warrant, but no new
  network source). It consumes existing `processState`, `processPhase`, `agentProcess.elapsed`,
  `runtime`, `settings`, `ssh.pendingApprovals`, and loaded attempt count. Uptime for running uses
  process `startedAt` with a lightweight local tick; last transition is derived from the live
  process snapshot (`phase`, `updatedAt`, error) — no new backend field is required. If the live
  snapshot lacks a phase/time, show the localized no-events copy.
- Quick action matrix: when `restart_required`, show the restart-to-apply button in the settings
  notice and do not duplicate it in the quick slot; otherwise running shows Restart, stopped or
  error shows Start (subject to existing `canStart`/`canRestart` and busy/stopping guards).
  Approvals/Activity jump buttons switch tabs and focus the relevant tab/heading; Activity badge
  uses the distinct loaded attempt count and is updated when history/live transitions arrive.

### D3 - Workspace: Repository + Memory

- Repository (`AppGitPanel`) becomes a single summary card. Port the prototype's branchline,
  action row, counts grid, and last-commit line; keep a compact icon-only refresh control in the
  card head. Remove the file-list card, inline commit form, branch-switch form, and remotes card
  from this component's template. `AppGitRemotes.vue` remains in the repository for other uses;
  no backend removal.
- Actions: `Update` calls existing `update` (fast-forward pull; it fetches as part of update),
  `Commit` opens a native modal, `Push` calls existing `push`. Keep existing rules/disabled
  reasons/notices/toasts, but commit readiness additionally requires `staged + untracked > 0`
  (unstaged alone is not committable). Dialog copy explicitly says all staged and untracked files
  are committed in one commit and unstaged files stay; has required message validation, server
  errors, Ctrl/Cmd+Enter, Cancel/Confirm, Escape/backdrop close, and clears draft on success.
- Memory remains `AppMemoryPanel` unchanged functionally, placed in the Workspace second column
  (single column below 1024px). Existing memory chart/query route behavior is preserved.

### D4 - Commit backend semantics

- In `src/git/service.ts`, replace `git add -A` in the local `commitAll` path with: compute
  status/guard checks; require `staged + untracked > 0`; list untracked files with
  `git ls-files --others --exclude-standard -z`; stage only those untracked paths using literal
  pathspecs (`--literal-pathspecs` or `:(literal)` prefixes), passing NUL-delimited batches via an
  argv-safe mechanism (e.g. `--pathspec-from-file=- --pathspec-file-nul` on a stdin-capable git
  invocation, or bounded batches; never unpack unlimited path lists into argv); then commit with
  the existing hardening/message/signing guards. Already-staged deletions/renames remain in the
  index and commit normally; unstaged tracked edits remain unstaged; ignored files are excluded.
- Failure semantics: stage only after all prechecks; if listing or staging untracked files fails
  (including a partial `git add` failure or vanished file), return `git_failed` with bounded detail
  stating untracked changes may remain staged, and the UI must refresh status after the failure so
  the index is truthful. Commit failure keeps git's index state and the existing explanatory
  error. No staged/untracked -> `nothing_to_commit`. The commit result message/hash stays
  unchanged.
- Sandbox parity and fail-closed gate: git operations execute through the one-shot container's
  `/usr/local/bin/hanse git-op` from the **application image**, so existing custom app images and
  unrefreshed default/base images can still contain the old `add -A` implementation after a
  coordinator/runner deploy. Add a distinct validated operation (e.g. `commit-staged-untracked`)
  for this behavior across `GIT_OPERATIONS`, runner validation/env, `runGitOperation`, and
  `RunnerGitClient.commitAll`; keep the existing `commit` operation for compatibility only where
  needed by tests/other callers but never use it from the new UI/API path. Old runners/app-image
  `git-op` binaries reject the unknown operation/field before mutating anything (fail closed);
  map that rejection to a clear localized "rebuild/update the application image to use the new
  commit behavior" error and refresh status. Document that default/base/app images must be
  rebuilt or pulled at the new release before commits use the new semantics; add
  `runGitOperation`/sandbox-path tests proving old-operation rejection and new staged+untracked
  behavior. Update `docs/design/git-workbench.md` or the stage journal; no migration.

### D5 - Agent activity projection and UI

- New pure module `ui/activity.ts` (no DOM/Vue/server imports) projects `ProcessEvent[]` +
  live process snapshot into attempt groups. Grouping key `attemptId`; groups ordered by latest
  append `id` descending (backfilled history rows can carry old `createdAt` with a newer id — id is
  authoritative for ordering/merging). Per group:
  - within a group, display order is append/`seq`/`id` newest-first (never raw `createdAt` order,
    which would move backfilled OOM rows around); times shown are their real `createdAt` values;
  - `launch` is **only** an actual launch-lifecycle event with `phase === "requested"` (normal
    start); it is always the last/bottom node. Do not synthesize a launch from a runtime-only
    or reconnect group (`oom:<at>` synthetic attempts, waiting_ready reconnect groups); such
    groups render their real nodes without a launch row. If an attempt has a requested event
    that is not chronologically earliest, it still pins to the bottom; partial pages must be
    completed before rendering that attempt (see pagination);
  - setup events = non-terminal/non-launch events whose phase is `preparing`, `creating`,
    `waiting_ready` (and requested duplicates if any), collapsed behind disclosure count;
  - timeline events = remaining non-terminal events with phase `ready` or other non-lifecycle
    events (including runtime OOM-while-running `reason=oom_killed`); newest first;
  - terminal events = `state === "stopped"` or `state === "error"` OR phase `stopped`/`failed`/
    `interrupted`; `stopping` is a live/state transition, not a timeline event. If several
    terminal-ish rows exist, the newest by id wins. Outcome precedence: errorCode/reason
    `oom_killed` -> Out of memory; phase/reason `interrupted` -> Interrupted; state error/failed
    -> Failed; state stopped/stopped -> Stopped; otherwise fallback to the latest event's
    localized phase/state (never invent a terminal). Error message retained for the group error
    line;
  - start/end/duration: start = live snapshot `startedAt` for the current attempt, otherwise the
    group's earliest event time (prefer requested); end = terminal event time, otherwise live
    snapshot `updatedAt`/now for the current attempt; clamp negative durations to zero; format
    with locale-aware duration (seconds for launch-to-ready) helpers, not hardcoded en-GB;
  - live state: only when the live snapshot's `attemptId` is non-null and matches the group and
    the group is not terminal; expose live phase/state (`starting` / `running` / `stopping`)
    instead of a terminal outcome. A null/unmatched attemptId leaves groups non-live (ribbon
    still reflects runtime). The component renders the localized special live state, not a
    status-pill event.

- Ownership/interface: add `ui/composables/useAgentActivity.ts` as the single owner of merged
  process history, paging/split-attempt buffering, live merging, projection and delivered
  attempt count. Extend `useAgentProcess` minimally with optional `historyLimit` (AppPage passes
  100; ChatPage keeps its current default/URL), and expose the `/process` query's first-page
  `events`/`nextCursor` plus a live-transition callback/sink (still the sole `/process` query and
  SSE owner; ChatPage callers are unaffected). `useAgentActivity` is enabled only for a loaded
  non-master app, seeds from that one `/process?limit=100` read (no second initial `/process`
  request), subscribes to live transitions by event id, merges older pages (`before=cursor`,
  limit 100), resets on project/app change, and provides `attempts`, `attemptCount`,
  `visibleAttempts`, `loadOlder`, `loading/error/hasMore`. `GET /process` gains an additive
  `attemptCount` (`COUNT(DISTINCT attempt_id)`), so the ribbon badge and activity both consume
  the same total (clamped upward to loaded distinct attempts when live creates a new attempt).
  The process endpoint/SSE otherwise stay unchanged; no migration.
- `AppActivity.vue` renders the Stream timeline with prototype-inspired classes (`tl--stream`),
  left time gutter with seconds for event times and date/time/duration in the attempt header,
  a continuous attempt rail, launch bottom node when present, ready/anomaly nodes, setup
  disclosure, error line, and load-older control. No "Started… ended…" meta sentence.
  `visibleAttemptCount` starts at 1; each `Load older` adds up to 5 attempts. A fetch loop per
  click is capped (max 5 pages / 500 events per click). A complete attempt requires evidence of
  its old-side boundary (an older event with a different attemptId) or a null cursor; while a
  page boundary splits the oldest attempt, keep fetching toward that boundary up to the cap.
  If the cap or a failure is reached while the oldest attempt is incomplete, do not render that
  partial attempt: keep its buffered events, expose `Load older`/retry using the last committed
  cursor so a mid-loop failure never skips or duplicates events, and if no complete attempt can
  be rendered yet show the loading/error state (never fabricate a launch/terminal). On cursor
  null, the oldest loaded attempt is complete even if it lacks launch (e.g. reconnect/legacy).
  Live SSE transitions merge by event id; a newly created live attempt is always in the newest
  visible window. Loading/error/empty states are explicit; with zero attempts/events render
  localized "Not launched yet" explanatory text instead of a rail. Master never mounts
  AppActivity, useAgentActivity, or its fetch path. `AppStateStrip` remains for master and its
  lazy history loader/tests remain valid.
- Outcome/duration edge rules: precedence applies only to the winning terminal row; a
  non-terminal `oom_killed` anomaly while running does not turn a live/ready group into Out of
  memory (it renders as an event). A historical non-terminal group with no terminal row uses the
  latest non-terminal phase/state as its fallback label and computes duration from earliest
  event to latest known event (clamped >= 0), never inventing a terminal outcome.

### D6 - Agent runtime and Image

- Agent runtime side card consumes existing runtime props/actions and restart/stop dialogs.
  Restart and Stop are full-width two-column buttons with prototype primary/danger colors; Start
  uses the primary button in the same action area; busy/stopping disables. Error text uses
  existing localized error rendering; settings restart notice has text/pill but no action button
  in this card (the ribbon owns the apply action).
- Image panel remains `AppImagePanel.vue` with existing API/state/dialogs; add a `Details` action
  and native dialog (`#image-details-dialog`) showing:
  - image summary metadata (ref, status/mode, hash, base/base digest, lock digest, built time,
    rollback ref) as available;
  - declared package requirements from `image.packages` (npm/pip) and resolved lock rows from
    `image.lock.summary` (reusing the existing grouping logic), with explicit empty copy when
    none;
  - Dockerfile text from a new additive `AppImageProps.dockerfile` field (bounded read, see D7),
    monospace scrollable `<pre>`; explicit "No Dockerfile for packages mode"/"Dockerfile
    unavailable" when absent, and a truncation hint if truncated.
  The old inline metadata disclosure/lock table can be removed from the main card once moved into
  this dialog; Build history, Full log, rollback, check, build and warning/error notices remain
  accessible (Full log as a compact ghost/icon action or in the history/log dialog). Build stage
  list gets explicit vertical spacing (>=10px). Keep stable existing IDs for actions/dialogs and
  update tests/e2e selectors deliberately.
- `src/http/props/app.ts` adds a bounded, read-only Dockerfile preview to `imageProps`:
  `AppImageProps` gains `dockerfile?: string | null` (and optional `dockerfileTruncated?:
  boolean`). Resolve and pass the registered app directory explicitly; read only when
  `app.buildMode === "dockerfile"` and `app.buildDockerfile !== null`. Implement a dedicated
  single-open bounded reader (not unbounded `resolveBuildDockerfile`): resolve the app root and
  candidate path by per-component traversal from an opened app-root directory fd: open the app
  root with `O_RDONLY | O_DIRECTORY`, walk each relative component through an fd-anchored path
  (`/proc/self/fd/<dirfd>/<component>` on Linux) with `O_DIRECTORY | O_NOFOLLOW` for
  directories and `O_RDONLY | O_NOFOLLOW` for the final file; fail closed (`null`) when
  `O_NOFOLLOW`/fd traversal is unavailable, and never rely on realpath + final open alone
  (intermediate directory swaps are a TOCTOU escape). `fstat` the opened fd and reject
  dirs/FIFOs/devices; read in a loop capped at 64 KiB + 1 total byte to handle short reads;
  decode UTF-8 with replacement for invalid bytes; set `dockerfileTruncated` only when more
  than 64 KiB was actually present; empty file returns `""`; symlink/escape/outside/unreadable/
  non-regular returns `null`. Mirror the additive fields in `ui/app-types.ts`; never read
  secrets. Tests cover traversal/escape/TOCTOU-safe path behavior, non-regular files, short
  reads, invalid UTF-8, empty, and truncation boundaries.
- Image Details data source: boot props keep `packages: null` / `lock.summary: null` (they come
  from live `/image`); the dialog distinguishes loading (`live === null`), live error with no
  data, and loaded-empty, and never claims "No packages declared" until live data has loaded (or
  for the default/no-build image). Precedence is `live ?? prop`; Dockerfile text is available
  from props; explicit retry/refresh action on live failure.

### D7 - Access dashboard

- `AppSshPanel.vue` is reshaped into the Access dashboard (keeping its props/emits and existing
  endpoint usage), with `#ssh-panel` as the section root and stable headings/IDs:
  - **Pending approvals** card: uses `ssh.approvals` (server already returns pending only);
    approve/reject buttons keep existing mutation URL; inline padding matches prototype; empty
    state localized.
  - **Active grants** card: filter `ssh.grants` to `state === "active"`; revoke action keeps
    existing URL; columns Host/State/Last used/Idle expires/Actions; empty state localized.
  - **Allowed hosts** card: AppPage passes `active` (`tab === "access"`); fetch `/api/ssh/hosts`
    + app allowlist on first Access activation and refresh the allowlist on subsequent
    activations (never while inactive, never on every parent `changed`), maintain local allowed
    ids set; table rows Host/Address/User/Remove with capped height/overflow auto/sticky header;
    `TargetSelector` lists only hosts not currently allowed (never native `<select>`) and
    `Add host` persists the resulting id list immediately via
    `POST /api/projects/:id/apps/:app/ssh`; Remove persists immediately; busy/error handling and
    confirmation-free immediate actions match existing service semantics; emit `changed` so
    AppPage refreshes app props/card count; empty states cover no hosts / all allowed.
  - **SSH audit** card: keep a separate fetched-audit state (`auditRows`, loaded/error,
    `bounded`) from the prop fallback; fetch latest audit rows on first Access activation with
    limit 200 (server cap), mark fallback as bounded, and do not let a parent `changed` prop
    refresh clobber a successful local fetch (refetch locally on later activation/refresh or key
    reset). Reset on project/app change. Default filter `errors` (`outcome` error or exit),
    `all`, `exec` (`action === "exec"`); window `startedAt` within 7*24h of now; sort
    newest-first; slice 5. Caption means `shown` = rows after filter/window/cap, `window` =
    loaded rows in the last 7 days before the filter (exact localized `{shown} of {window} in
    last 7 days`). Whenever the 200-row response cap is reached, or only the 30-row prop fallback
    is available, append a localized bounded marker ("latest {n} loaded") so completeness is
    never overstated. Refresh uses limit 200, retains rows on failure and shows error; filter
    controls `aria-pressed`; filter-specific empty states and full-audit link. The GET-then-POST
    allowlist update remains last-write-wins across tabs (no backend CAS); document that residual
    single-operator race and mitigate with serialized local mutations plus allowlist re-read on
    activation/focus and `changed` refresh, never optimistic writes.
- SSH allowlist mutations are serialized (`busy` disables all cards' actions): before each
  add/remove, re-read the app allowlist via GET, compute the next id set from the latest server
  state, POST it, and use the POST response's allowed host ids to update local state only on
  success; emit `changed`. Never optimistically mutate or overwrite local state on failure; do
  not fetch when `ssh.available === false`; reset on project/app identity change. Document/test
  the backend cascade: removing a host revokes related grants/approvals; parent prop refresh
  follows the normal `changed` path without clobbering in-flight state.
- Audit host/user fields remain read-only; no new backend routes. Existing table classes and
  responsive stacked tables are reused. Card/count updates propagate through existing `changed`
  refresh path.

### D8 - Styling, localization, and test strategy

- Add the production CSS for new classes to `src/http/styles.css` using DESIGN.md tokens; port
  only needed rules from the prototype (not toolbar/preview chrome). Use `app-`/`tl-` class
  names; no SFC `<style>` blocks, no inline styles beyond existing data-driven CSS custom props.
  Breakpoints: tabs scroll horizontally if needed; workspace/agent/access collapse at 1024px;
  tables and audit filters stay contained at 390px; allowed hosts scroll cap 13.25rem desktop /
  17rem mobile; selected tab background only.
- Add all new/changed copy to `src/shared/i18n/locales/{en,ru}/app.json` (and any reused common
  keys), keeping en/ru parity and plural categories valid; localized labels for activity
  states/reasons/phases, source names, live states, outcomes, SSH audit actions (`exec/upload/
  download` and host/grant actions when shown), tabs, ribbon, access, image details, commit
  dialog and empty states. Known internal reason/error codes map through catalogs; unknown
  messages render verbatim. Use locale-aware time/duration/plural helpers (seconds precision for
  launch-to-ready) with en/ru tests; add a single polite live region for discrete ribbon/activity
  state changes (never the ticking uptime, so screen readers are not interrupted every second),
  `aria-expanded`/`aria-controls` on setup disclosures, loading/error/empty roles, and accessible
  native dialogs with initial focus, Escape/backdrop handling (IME-safe shortcut guard), and
  focus restore.
- Tests: add `ui/activity.test.ts` for grouping/append ordering/terminal precedence/duration/
  launch-present-vs-absent/reconnect/synthetic-OOM/live-unmatched/empty/setup projections and
  split-page completion; add `AppActivity.test.ts` for render/load-older/retry/empty/live/
  disclosure and live merge; rewrite Git panel tests for summary/commit dialog/open-validation/
  cancel/server error/close; add Git service tests for literal special paths, ignored/vanished
  files, partial add failure, commit failure, staged deletions/renames, unstaged preservation,
  HTTP/sandbox runner path; extend SSH tests for allowlist quick add/remove (race refresh, failure
  state, cascade), audit filter/window/caption/clobber/fallback/refresh/reset, active grants;
  extend AppImagePanel tests for Details dialog/loading-error-empty/packages/lock/Dockerfile/
  truncation/security boundaries; rewrite AppPage normal-page tests for tabs/ribbon/links/delete/
  master preservation/query sync/back-forward/no-extra-fetch; update E2E (`e2e/spa-app.spec.ts`,
  `e2e/app.spec.ts`, relevant chat/master specs) for new selectors/flows and visual QA at
  1440/1280/1024/390 in both themes; update server tests (`test/git-service.test.ts`,
  `test/git-http.test.ts`, `test/application-props.test.ts`, `test/git-sandbox.test.ts`) for
  commit semantics, Dockerfile prop/security, and additive types. Run the full verification list
  in `docs/process.md`, including `npm run test:e2e`.

## 4. Owner decisions (closed)

The owner reviewed the live prototype and feedback rounds; all forks below are closed and no open
owner question remains:

| Question | Decision |
| --- | --- |
| Base page shape | Variant **Sections** only; other layouts removed. |
| Activity list shape | **Stream** timeline only; terminal events not duplicated; launch always bottom; `Ready` carries launch duration; current running is a special live state; no attempts shows explanatory text. |
| Git UI scope | Summary counts only; no file list; actions `Update` (includes fetch), `Commit`, `Push`; commit includes staged + untracked and leaves unstaged; commit in dialog. |
| SSH Access scope | Dashboard cards; audit defaults `Errors`, 7-day window, max 5, `Errors/All/Exec`; allowed hosts table + bounded scroll + quick add from unallowed hosts; active grants only. |
| Image details | Details dialog/button with packages and Dockerfile; stages spaced; runtime `Restart`/`Stop` full-width two-column colored buttons. |
| Tabs | Selected section uses background only (no dot); keyboard accessible. |
| Delete access | Keep deletion available from header overflow/footer; master page unchanged. |

## 5. Risks and mitigations

- **Large test surface**: existing AppPage/AppGitPanel/AppSshPanel/AppImagePanel and E2E tests
  encode old layout. Mitigation: preserve stable action/dialog IDs where possible, isolate pure
  logic (`ui/activity.ts`, git service) with focused unit tests, update tests in the same commit
  and run the full E2E matrix.
- **Commit index mutation**: staging untracked before committing changes the index if commit
  fails. Mitigation: only stage untracked after all prechecks, document that failed commit leaves
  staged entries as git does, and verify success/failure semantics in git service + HTTP tests.
- **Dockerfile read**: path/file exposure. Mitigation: only canonical `buildDockerfile` for
  registered dockerfile-mode apps, bounded regular-file read inside app dir; never read secrets;
  expose only to authenticated human UI props and mirror optional type.
- **Activity grouping ambiguity**: process events can start with reconnect/waiting_ready or have
  OOM-while-running. Mitigation: pure projection defines launch as earliest event, treats only
  terminal phases/states as terminal, keeps non-terminal anomaly events, and tests each case.
- **Tab/layout regressions**: master page and existing links. Mitigation: leave master branch
  intact, preserve IDs for dialogs, run existing master and chat/SSH E2E suites.

## 6. Design review

Review round 1 (independent read-only review session, findings folded into §2-§5 and D4-D8):
**PASS WITH FIXES** — findings addressed above:

1. Commit pathspec/argv and partial add failure were underspecified; D4 now requires literal
   pathspecs, NUL/batched argv handling, bounded errors, status refresh after add failure, and
   explicit tests.
2. Runner parity: sandbox uses `src/git/op.ts` + same `GitService`; added sandbox tests and a
   same-release deployment note.
3. Activity launch detection now requires a real `requested` lifecycle event and never invents a
   launch for synthetic OOM/reconnect groups; non-live/no-terminal fallback is defined.
4. Terminal classification (`state error` included), id/seq ordering vs backfilled createdAt,
   duration sources/clamping and null/unmatched live snapshots are now pinned in D5.
5. Pagination now reuses the existing process query, completes split oldest attempts with a page
   cap, retries without cursor loss, and defines live-attempt visibility/badge semantics and
   master isolation.
6. Dockerfile preview now requires an explicit app dir plus a single-open bounded regular-file
   reader and a security test matrix.
7. Image details distinguishes loading/error/empty live data and live-vs-prop precedence.
8. SSH audit separates fetched state from prop fallback, prevents clobbering, marks bounded
   fallback, and defines caption semantics.
9. Allowlist mutations are serialized with latest-state re-read, success-only local update,
   unavailable/reset handling, and cascade tests.
10. Tab query sync is bidirectional with path/params/hash/query preservation, canonical invalid
    handling, lazy Access loads, and master isolation.
11. Localization/a11y now enumerate state/source/action/phase keys, locale-aware formatting,
    live-region and dialog focus requirements.
12. Test/visual QA matrix expanded for all the above.

Review round 2 (oracle): **PASS WITH FIXES** — six findings were folded into D4-D8 and §2/§5:

1. Sandbox `git-op` runs from the app image: add a distinct validated commit operation as a
   fail-closed capability gate, map old-runner/app-image rejection to an actionable rebuild
   error, require image rebuild/pull, and test old-operation rejection plus sandbox parity.
2. Activity ownership: `useAgentActivity` owns merged history/paging/projection; extend
   `useAgentProcess` minimally with `historyLimit=100`, first-page events/cursor and live
   transition sink; add additive `/process.attemptCount`; one initial read, master disabled.
3. Split-page/cap rules: only boundary-complete attempts render; buffer partial oldest attempt,
   keep Load older/retry on last cursor, cap 5 pages/500 events; outcome precedence only on
   winning terminal row; historical no-terminal fallback + duration defined.
4. Access activation: `AppSshPanel` gets `active` prop and loads hosts/allowlist/audit only on
   first/subsequent Access activation, never while inactive or on every `changed`.
5. Audit caps: append bounded marker when 200-row cap or 30-row fallback is hit; document
   residual last-write-wins allowlist race and re-read/focus mitigation.
6. Dockerfile read: fd-anchored per-component `O_NOFOLLOW` traversal, fail closed if
   unsupported, `fstat` regular-file, capped short-read loop; keep ticking uptime out of live
   region.

Review round 3 (oracle): **PASS** — the revised D4-D8 are decision-complete and safe to plan. No remaining design blockers.
