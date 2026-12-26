# Journal 0078 - Application page sections redesign

Status: implemented and verified, 2026-12-26. Design review `oracle` PASS (round 3); plan review
`momus` PASS. Owner approved the Sections prototype and all product choices, then authorized the
full feature cycle. Unrelated working-tree docs (`docs/design/README.md` pre-existing hunk and
`docs/design/session-branch-worktrees.md`) were left untouched and excluded from the stage commit.

## What shipped

- **Page structure.** The normal application page (`ui/pages/AppPage.vue`) is rebuilt from the
  approved **Sections** layout: compact identity header and actions (Open chat, Terminal, Settings,
  overflow Skills/Open IDE/Delete), runtime/settings/approval ribbon with quick start/restart and
  Activity attempt count, and `Workspace` / `Agent` / `Access` tabs synced bidirectionally with the
  `?tab=` query (invalid values normalize to `workspace`; selection is background-only; keyboard
  arrows/Home/End work). Workspace contains the Repository summary and Memory; Agent contains the
  Stream activity timeline, Agent runtime, and Image; Access contains pending approvals, active
  grants, allowed hosts, and SSH audit. `v-show` preserves child state across tab switches. Delete
  remains reachable from the header overflow and footer. The reserved master variant keeps its
  existing state strip/master panel and does not run normal-branch activity or SSH fetches.
- **Stream process activity.** New pure `ui/activity.ts` projects process events into
  reverse-chronological attempt blocks: only `requested` is pinned as the bottom launch node, setup
  phases are behind a disclosure, terminal events (`stopped`, `failed`, `interrupted`) become the
  block's outcome/error instead of duplicate rows, non-terminal `oom_killed` anomalies stay as
  events, and the current non-terminal attempt renders a distinct live state. New
  `ui/composables/useAgentActivity.ts` owns the single process-history read and pagination (reusing
  the first `/process` page, five attempts/pages per click, 5-page/500-event cap, split-attempt
  boundary buffering, id-deduped live merge, error/retry/remaining states). `useAgentProcess` gained
  additive `historyLimit`, first-page events/cursor/error, `attemptCount`, and live-transition
  options without changing Chat defaults. The server `/process` response carries additive
  `attemptCount` (`COUNT(DISTINCT attempt_id)`); `AppActivity.vue` renders the Stream timeline.
- **Summary Git workbench.** `AppGitPanel.vue` is a single summary card with branch/upstream/
  ahead/behind/status, `Update` (fetch + fast-forward), `Commit`, `Push`, group counts, and last
  commit; the file list, fetch button, branch switcher, and remotes card are gone. `Commit` opens a
  native dialog that explains staged+untracked vs unstaged, validates a required message, keeps
  server errors inline/visible, and closes only after a successful commit reset. `GitService`
  now stages only untracked non-ignored files with literal pathspecs and commits staged + untracked
  entries while leaving unstaged modifications untouched. The runner API validates the new
  `commit-staged-untracked` operation; legacy runner/app-image binaries fail closed with
  `runner_outdated`, which the client/UI maps to an actionable rebuild-image message without
  repeating the mutation.
- **Access dashboard.** `AppSshPanel.vue` renders Pending approvals, Active grants (active only),
  Allowed hosts, and SSH audit cards. Hosts and audit load lazily on the first Access activation
  and refresh on later activations without every parent prop `changed` clobbering fetched state.
  Allowed hosts shows a bounded sticky-header table and a `TargetSelector` + `Add host` quick-add
  form listing only unallowed hosts; add/remove re-read the allowlist, serialize mutations, update
  local state only from the POST response, emit `changed`, and surface failures inline/toast.
  Audit defaults to `Errors`, supports `Errors`/`All`/`Exec`, limits to the last 7 days and newest
  5 entries, and marks bounded data when the 200-row live read or 30-row prop fallback is hit.
- **Agent runtime and Image.** Runtime actions obey the existing permission/busy/stopping rules;
  Restart/Stop are full-width colored controls and stopped/error exposes Start. Image build,
  history, rollback, logs, drift, and restart behavior are preserved; a `Details` dialog shows
  image facts, live-loading/error/empty packages and lock rows, and bounded Dockerfile preview
  content. `src/http/props/dockerfile.ts` reads only the canonical `build.dockerfile` inside the
  explicit app root with an fd-anchored `O_NOFOLLOW` walk, regular-file `fstat`, short-read loop,
  64 KiB + 1 bound, and UTF-8 replacement, failing closed (`null`) on unsupported escapes/symlinks;
  `buildAppProps` adds optional `dockerfile`/`dockerfileTruncated` for dockerfile-mode apps.
- **Styling and localization.** Production layout/responsive rules were ported into
  `src/http/styles.css` using existing DESIGN.md tokens; all new copy is in matching
  `src/shared/i18n/locales/{en,ru}/app.json` keys, with locale-aware dates/plural/duration helpers
  and a polite live region that excludes the ticking uptime. `ui/pages/ChatPage.vue` now links the
  process-history reference to the Agent activity section (`?tab=agent#b-activity-title`).

## Implementation notes and fixes during verification

- Restored the existing `app.git.commit.label` catalog key when updating the commit dialog copy;
  the earlier object replacement had dropped it (caught by visual QA).
- Corrected `.image-dialog .dialog__head` to a row layout so the existing Close button sits beside
  the title instead of becoming a full-width bar in image history/log/details dialogs (caught by
  visual QA after waiting for the dialog opening transition).
- Made the E2E `dirty` fixture idempotent across tests after a commit by using timestamped staged/
  untracked filenames and unique content, so a later dirty-state test still gets staged=1,
  untracked=1, unstaged=1 instead of leftovers from an earlier commit.
- Added runner/API/client tests for the new operation and legacy rejection normalization, plus
  invalid request/field and serialization coverage; preserved `commit` parsing compatibility while
  changing commit behavior in `GitService`.

## Verification evidence

- `npm run lint` — pass (warnings only).
- `npm run typecheck` — pass.
- `npm run typecheck:ui` — pass.
- `npm run check:i18n` — pass (en/ru parity, plural/placeholder and SFC scans).
- `npm run build` — pass (UI and Mermaid frame; `assets/ui` and `assets/app.css` regenerated).
- `npm run check:ui` — pass (103 SFCs, sentinel present).
- `npm run test:ui` — 117 files / 980 tests passed.
- Targeted server suites — `git-service`, `git-http`, `git-hardening`, `git-sandbox`,
  `runner-client`, `runner-git`, `application-props`, `dockerfile-preview`, `process-http`,
  process store/SSE, and UI props/activity tests passed during implementation.
- Full `npm run test:e2e` — 167 passed, 1 skipped (12.7 minutes, fresh fixture server) after
  the dirty-fixture isolation fix; targeted rerun of the outdated-runner/commit-dialog and terminal
  error tests also passed.
- Full server project (`npx vitest run --project server --maxWorkers=3 --reporter=dot`) — 229 test
  files passed, 4 skipped, 3,914 tests passed / 4 skipped of 3,919, 997.66 s; one load-sensitive
  timeout in `test/permission-policy.test.ts` (`policy_unverified`, plus three Vitest
  `onTaskUpdate` worker timeouts). The failed file plus the affected backend suites were rerun
  isolated (`permission-policy`, `git-service`, `git-http`, `git-hardening`, `git-sandbox`,
  `runner-client`, `runner-git`, `application-props`, `dockerfile-preview`, `process-http`):
  10 files / 175 tests passed (51.67 s). The timeout is the known environment/parallel-load
  residual, not a failure of the changed code.
- `npm run typecheck:e2e` and `git diff --check` — pass.
- Visual QA (git-ignored `.hanse-runtime/visual-qa/app-page/`): desktop 1440×900 and mobile
  390×844, dark and light, Workspace/Agent/Access, custom image panel, Image Details, and commit
  dialog; no horizontal overflow; dialogs/timeline/access cards checked after the Close-button fix.

## Residuals and rollout

- Rebuild the runner/app image (and pull it into the deployment) before relying on the new commit
  behavior; old binaries deliberately return `runner_outdated` and leave the index untouched.
- SSH allowlist mutations remain last-write-wins across independent tabs (no backend CAS); the
  panel serializes local mutations and re-reads before each POST, with the residual race accepted.
- Process history remains capped at 1,000 events per app / 30 days; SSH audit reads are bounded to
  200 rows with an explicit bounded marker when the cap is reached.
- Not deployed by this stage; deployment is a separate operator action using the deploy request
  contract after the stage commit.
