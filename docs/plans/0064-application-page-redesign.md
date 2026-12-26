# Plan 0064 - Application page sections redesign

Status: implemented and verified (2026-12-26); record: [journal 0078](../journal/0078-application-page-redesign.md).

## Binding and inputs

- Design: [`docs/design/0059-application-page-redesign.md`](../design/0059-application-page-redesign.md)
  — design review **PASS** (`oracle`, round 3); owner approved prototype and all decisions.
- Plan review `momus`: **PASS** (round-1 findings folded; cleared on re-review): outdated
  runner/image detection rule, synchronous fd-anchored Dockerfile reader + props-level test, and
  corrected test inventory (process-http/runner-client/runner-git/runner-validate serialization and
  rejection tests).
- Process profile: [`docs/process.md`](../process.md). Reviewers: design `oracle`, plan `momus`.
- Language: English docs/code comments; en/ru product catalogs.
- Approved visual reference (git-ignored): `docs/design/artifacts/app-page-redesign/`.
- Verification commands (all required at completion):
  `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run check:i18n`,
  `npm test`, `npm run build`, `npm run check:sensitive`, `npm run test:e2e`, plus
  `npm run check:ui` after build and visual QA at 1440/1280/1024/390 both themes.
- Commit policy: owner asked to proceed with the full feature cycle; one coherent stage commit
  at the end (code + tests + docs/record), excluding unrelated pre-existing worktree changes
  (`docs/design/README.md`, `docs/design/session-branch-worktrees.md` and others).
- Owner decisions carried from design §4: Sections layout; Stream activity; Git summary and
  staged+untracked commit semantics; Access dashboard; image Details; tabs background-only;
  delete via header/footer; master page unchanged.

## Non-goals and invariants

- No DB migration; no SSH/grant/approval/audit API changes; no process-event producer changes.
- Master page (`view.master`) keeps its current content, fetches and tests; normal-branch
  redesign must not mount new fetches/hooks on master.
- No SFC `<style>` blocks or `v-html`; no `as any`/type suppressions; all copy through shared
  en/ru keys with parity; no secrets/real data in tracked files.
- Existing unrelated worktree changes are never staged/committed.
- Preserve existing action/dialog behavior and stable hooks where possible; update tests
  deliberately when selectors intentionally change.

## Phase 1 - Backend contracts and bounded data

**Files:** `src/git/request.ts`, `src/git/service.ts`, `src/git/op.ts`, `src/git/runner-client.ts`,
`src/git/errors.ts`, `src/runner/server.ts`, `src/http/props/app.ts`, `src/http/props/dockerfile.ts`
(new), `src/http/process.ts`, `src/store/process.ts`, `ui/app-types.ts`, `ui/process/types.ts`,
`src/http/styles.css` only if error classes need styling; tests:
`test/git-service.test.ts`, `test/git-http.test.ts`, `test/git-sandbox.test.ts`,
`test/runner-git.test.ts`, `test/application-props.test.ts`, `test/process-store.test.ts`,
`test/process-http.test.ts`, `test/runner-client.test.ts`, `test/runner-validate.test.ts`,
`test/runner-git.test.ts`.

**Work:**
1. Add validated operation `commit-staged-untracked` (and keep `commit` accepted for
   compatibility) across `GIT_OPERATIONS`, request validation, runner timeout/env plumbing,
   `runGitOperation`, and `RunnerGitClient.commitAll` (sends the new operation). Add
   `runner_outdated` to server `GitErrorCode`/`isGitErrorCode` and client `gitErrorDetail`:
   `RunnerGitClient.commitAll` catches request/container failures and maps the known legacy
   rejection signatures from old binaries (old runner request validation e.g. `git operation
   must be one of: ...`, `unknown git request field`, `invalid git request`; old app-image
   `git-op` exit/validation e.g. unsupported operation / missing `git-op`) to `runner_outdated`
   with a localized actionable rebuild/update-image message, preserving fail-closed behavior and
   no index mutation. New runner/app-image paths proceed normally. `GitService.commitAll`
   implements: guard checks; require
   `staged + untracked > 0`; list untracked with `git ls-files --others --exclude-standard -z`;
   stage only untracked using literal pathspec magic (`:(literal)` / `--literal-pathspecs`) in
   bounded argv batches; fail with `git_failed` and "may remain staged" detail on staging
   failure; commit with existing hardened flow. Staged deletions/renames included; unstaged edits
   preserved; ignored excluded. Update design docs note in phase 6.
2. Add `ProcessResponse.attemptCount` additive field from a `COUNT(DISTINCT attempt_id)` query
   in the process route/store helper; mirror client type; keep existing response fields/SSE
   frames unchanged; update affected tests.
3. Add synchronous `readBoundedDockerfilePreview(appRoot, candidatePath, maxBytes = 64 KiB)`
   helper using `openSync`/`fstatSync`/`readSync`/`closeSync`: validate/resolve the explicit app
   root, compute/validate the candidate relative path from canonical `app.buildDockerfile` with
   an explicit containment check (reject absolute/`..`/empty/outside), open the app root with
   `O_RDONLY | O_DIRECTORY | O_NOFOLLOW` (or fd-equivalent), walk each relative component via
   `/proc/self/fd/<dirfd>/<component>` with `O_DIRECTORY | O_NOFOLLOW` for dirs and
   `O_RDONLY | O_NOFOLLOW` for the file, `fstatSync` regular-file check, loop `readSync` to
   64 KiB + 1 total (handle short reads/EINTR), decode UTF-8 with replacement, set truncation
   only when >64 KiB present; empty file returns `""`; unsupported fd traversal/`O_NOFOLLOW`,
   symlink, escape, outside, unreadable, or non-regular returns `null`. Add additive
   `AppImageProps.dockerfile?: string | null` and `dockerfileTruncated?: boolean` in server
   props and `ui/app-types.ts`; pass explicit app dir; read only for registered dockerfile mode
   + `buildDockerfile`. Test the helper security matrix AND `buildAppProps` with a real temp
   app dir/canonical Dockerfile path, plus packages/default modes null.

**Acceptance:** unit/sandbox tests prove new commit semantics, old image/runner fail-closed
`runner_outdated` mapping, new request validation/serialization, immutable/ignored/special
paths, partial staging failure; process `attemptCount` response additive coverage; Dockerfile
reader security matrix and `buildAppProps` integration; `npm run typecheck`, affected tests green.

## Phase 2 - Activity projection and history composable

**Files:** `ui/activity.ts` (new pure), `ui/activity.test.ts` (new), `ui/composables/useAgentProcess.ts`,
`ui/composables/useAgentActivity.ts` (new), `ui/composables/useAgentProcess.test.ts` (if needed),
`ui/activity.js` reference from prototype for visual/logic intent; `ui/format.ts`/new locale helper
for seconds if needed.

**Work:**
1. Implement pure projection in `ui/activity.ts`: group by `attemptId`; groups by max event id
   desc; events by seq/id desc; launch only `phase === "requested"` pinned bottom; setup events
   (preparing/creating/waiting_ready + duplicate requested) separated; terminal classification
   (`state stopped/error` OR phase stopped/failed/interrupted; `stopping` not event); winning
   newest terminal outcome precedence; non-terminal OOM anomaly stays event; live state from
   matching live snapshot attemptId + nonterminal phase/state (`starting`/`running`/`stopping`);
   no launch invention; fallback historical no-terminal label/duration; start/end/duration
   clamping and locale formatting helpers; empty/no-attempt state detection.
2. Extend `useAgentProcess` minimally: optional `historyLimit` (AppPage 100, Chat default
   unchanged), expose first-page events/nextCursor (or query data) and a live-transition sink;
   keep sole `/process` query + SSE owner. Do not change ChatPage behavior/URLs.
3. Implement `useAgentActivity`: enabled only non-master loaded app; seed from process first-page
   response (no second initial fetch), merge live transitions by id, merge older pages via cursor,
   complete-attempt boundary buffering, 5-page/500-event cap per click, retry on last committed
   cursor, visibleAttemptCount starts 1 then +min(5,...), total attempt count from
   `/process.attemptCount` clamped up by loaded distinct attempts, reset on app identity change,
   loading/error/hasMore state.

**Acceptance:** `ui/activity.test.ts` covers all design edge cases and split-page/cap; composable
tests prove one initial `/process` read, live merge/dedupe, older-page retry/order/cap, master
disabled; Chat defaults unchanged; `npm run typecheck:ui` green.

## Phase 3 - Feature components (Git, Activity, SSH, Image)

**Files:** `ui/components/AppActivity.vue` (new) + `AppActivity.test.ts` (new);
`ui/components/AppGitPanel.vue` + `AppGitPanel.test.ts`; `ui/composables/useAppGit.ts` and
`ui/git-types.ts` as needed; `ui/components/AppSshPanel.vue` + `AppSshPanel.test.ts`;
`ui/components/AppImagePanel.vue` + `AppImagePanel.test.ts`; locale JSONs
`src/shared/i18n/locales/{en,ru}/app.json`; `src/http/styles.css` for component classes.

**Work:**
1. `AppGitPanel.vue`: summary-only Repository card (branchline, status pill, compact refresh,
   Update/Commit/Push, counts grid, last commit), remove file list/remotes/switch/inline commit
   form; commit modal dialog with validation, error, Ctrl/Cmd+Enter IME guard, escape/backdrop,
   focus restore; commit disabled when staged+untracked=0; Update/Push existing rules;
   failure/empty/notice states; new `runner_outdated` mapping. Remove no-longer-used imports
   (SmartLink/TargetSelector except if needed) and update unit tests.
2. `AppActivity.vue`: stream timeline component consuming `useAgentActivity` state; attempt
   headers (gutter date/time/duration, live special state vs outcome pill, id/source/error),
   setup disclosure, event rail nodes with left time seconds, launch bottom, anomaly events,
   load-older button/caption, loading/error/empty text with retry; polite live region only for
   discrete updates; tests for render/load/retry/live/disclosure.
3. `AppSshPanel.vue`: Access cards (Pending approvals, Active grants, Allowed hosts, SSH audit)
   per D7 with `active` prop activation contract; allowlist serialized latest-state re-read +
   POST response apply, TargetSelector quick add, remove, scroll cap/sticky header; audit local
   fetched state vs prop fallback, bounded/truncated marker, filters/window/cap/caption, refresh,
   reset; approvals/grants actions existing endpoints; tests including race/clobber/cascade.
4. `AppImagePanel.vue`: compact/retained image card with existing actions/history/log/rollback;
   new Details button + modal showing metadata, packages/lock with live-loading/error/empty
   states, Dockerfile text/truncated/fallback; stage spacing; update tests; keep existing
   action IDs/dialog behavior.

**Acceptance:** component tests green; all new copy in both locales; no SFC style/v-html;
`npm run typecheck:ui`, `npm run check:i18n` green (interim).

## Phase 4 - AppPage sections, ribbon, tabs, master isolation, styles

**Files:** `ui/pages/AppPage.vue`, `ui/pages/AppPage.test.ts`, `ui/components/AppStateStrip.vue`
(master-only unchanged behavior/tests), `src/http/styles.css`, `ui/app-types.ts` if any
remaining; maybe `ui/components/AppRibbon.vue` if extracted, otherwise inline.

**Work:**
1. Normal branch: compact header (identity/kind/path; Chat primary; Terminal/Settings secondary;
   overflow Skills/Open IDE/Delete; footer note/Delete), ribbon (status pill, uptime tick without
   live-region noise, last transition from process snapshot, settings notice with only Restart-to-
   apply, SSH approvals jump, Activity jump+badge from same activity attemptCount, quick
   Start/Restart rules, busy/stopping guards), tablist/panels Workspace (Repository+Memory),
   Agent (Activity+Agent runtime+Image), Access (AppSshPanel active), deletion banner/dialogs.
   Tab query bidirectional sync with `router.replace` preserving path/params/hash/query (`mem`),
   invalid canonicalization without loops/history spam; keyboard arrows/Home/End; v-show panels;
   lazy Access loads via active prop; no new fetches on master.
2. Keep master template/handlers/props lazy history loader; ensure no AppActivity/SSH hooks run
   on master.
3. Port production CSS from prototype into `src/http/styles.css` with tokens/prefixes; layout
   grids, responsive breakpoints 1024/767/390, host scroll caps/sticky header, selected tab
   background-only, active ring/pulse static/reduced-motion safe, live/latency chips, modal
   styles; no prototype toolbar/preview chrome.
4. Rewrite/adapt `AppPage.test.ts` for new layout: tabs/query/back-forward, ribbon states,
   history fetch reuse, links/delete menu/footer, master preservation, no extra fetches.

**Acceptance:** AppPage tests green; `npm run typecheck`, `typecheck:ui`, `lint`, `check:i18n`,
build/check:ui green.

## Phase 5 - E2E, visual QA, test migration

**Files:** `e2e/spa-app.spec.ts`, `e2e/app.spec.ts`, shared helpers/mocks (`e2e/support/*` as
needed), other affected specs (chat/master/ssh if selector expectations change); local visual
QA artifacts under git-ignored `.hanse-runtime/visual-qa/` or design artifacts.

**Work:**
1. Update E2E flows for tabs (workspace/agent/access, URL/reload/back), ribbon actions, Activity
   stream/load older/empty/live, Git summary/dirty/conflicts/commit dialog/update/push/outdated-
   runner error, SSH approvals/grants/allowlist quick add-remove/audit filters/window/caption,
   image details/dockerfile/packages/history/rollback, delete from menu/footer, master unchanged,
   i18n en/ru and mobile no-overflow.
2. Run visual QA at 1440/1280/1024/390 in dark/light; capture after final CSS; verify no
   console/page errors and no horizontal overflow; check selected-tab background-only, empty
   activity, live state, commit dialog, access dashboard, image details.
3. Fix any defects and re-run affected suites.

**Acceptance:** full `npm run test:e2e` and updated unit/UI suites pass; visual QA recorded.

## Phase 6 - Docs, record, full gates, commit

**Files:** `docs/design/0059-application-page-redesign.md` (status/final review notes),
`docs/plans/0064-application-page-redesign.md`, `docs/journal/0078-application-page-redesign.md`,
`docs/journal/README.md`, `docs/plans/README.md`, `docs/design/README.md` (careful with
pre-existing modifications; do not include unrelated index lines in commit), `docs/design/
git-workbench.md` (commit semantics note), possibly `docs/current-state.md` app-page summary;
`test` docs if relevant.

**Work:**
1. Update design/plan statuses; write journal record with what shipped, decisions, verification
   evidence, residuals (cross-tab allowlist last-write-wins, app images needing rebuild for new
   commit behavior, bounded audit/process history).
2. Update configured indexes with only this stage's entries; preserve unrelated worktree edits
   without committing them (use a scoped commit/path staging solution; verify `git show --stat`).
3. Run every verification command from `docs/process.md`; run `npm run check:sensitive`; fix any
   failures. Stage only stage files; commit one coherent commit with Conventional Commit message.
4. Report gates/commit hash and residuals.

**Acceptance:** all verification commands green (or explicitly documented pre-existing blocker
not caused by this stage), journal + indexes updated, commit contains exactly stage files.

## Risks and verification mapping

| Risk | Mitigation | Verification |
| --- | --- | --- |
| Old app image `add -A` | new commit operation fail-closed + rebuild message | git-service/http/sandbox/runner tests |
| Activity paging/split/live | pure projection + composable boundary buffer/tests | phase 2 tests + E2E |
| SSH race/audit caps | serialized latest-read, bounded markers/tests | AppSshPanel tests + E2E |
| Dockerfile escape | fd-anchored traversal tests | application-props security matrix |
| Layout/a11y regressions | tabs/query/master isolation + responsive QA | AppPage tests, E2E, visual QA |
| Unrelated worktree | explicit path staging + diff review | `git show --stat`, `git status` |
