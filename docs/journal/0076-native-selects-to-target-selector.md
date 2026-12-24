# Journal 0076 - Shared target selector for all UI selects

Status: implemented and verified, 2026-12-24. Refactor cycle: baseline `b56f258`, UI-only
contract change (no server, API, schema, or migration changes). Working-tree docs changes owned by
another task (`docs/design/README.md`, `docs/design/session-branch-worktrees.md`, and the
multilingual-UI drafts) were left untouched and excluded from this record/commit.

## What shipped

- **`ui/components/TargetSelector.vue`** keeps the existing target mode (`config`/`current`/
  `catalog`, emits `change(Target)`) for the skills inventory and gains an options mode driven by
  `options: readonly SelectorOption[]` plus `value` (emits `select(value)`). Options support
  groups, indented rows, optional icons/subtitles, disabled rows, placeholder/empty/no-match
  labels, `fullWidth`, `size="sm"`, and a compact trigger variant. The dialog frame is rendered only
  while open; option buttons expose `data-value` for stable tests, and all dialog/listbox/option
  ids use the shared `nextPickerId()` sequence so multiple selectors can coexist on one page.
- **`ui/selector-types.ts`** defines the client option row shape.
- **All 21 native `<select>` elements in `ui/` were replaced** with the shared trigger/dialog:
  - chat app menu (`ChatPage.vue`) and attachment delivery mode (`ChatAttachments.vue`, compact
    variant; `ChatPage` no longer treats native selects as editable targets);
  - settings scope (`SettingsPage.vue`), driver and enum rows (`SettingsRow.vue`), the
    notifications mode submit hook (`SettingsTelegramSection.vue` reads the trigger's
    `data-selected-value`), and the nested model-picker provider selector
    (`SettingsModelPicker.vue`);
  - SSH application scope (`SshPage.vue`) and idle grant (`SshHostDialog.vue`);
  - new handoff from/to (`NewHandoffDialog.vue`), handoff policy rules (`ProjectPolicyCard.vue`),
    and cross-project grant forms (`ProjectGrantsCard.vue`);
  - app memory bucket (`AppMemoryPanel.vue`) and git branch switch (`AppGitPanel.vue`).
- **`src/http/styles.css`** adds trigger variants (`--block`, `--sm`, `--compact`), disabled
  option styling, and updates the scoped rules for chat app, attachment, memory bucket, git switch,
  settings, and SSH scope widths. Datalist inputs (`SkillBundleEditor`, `SettingsRow` text rows)
  are not selects and were left unchanged.
- **Tests/e2e:** `TargetSelector.test.ts` adds options-mode coverage (grouping, indentation,
  disabled skipping, placeholder/empty/no-match, attribute forwarding, multiple-instance ids);
  the unit suites for all migrated components and `e2e` helpers/specs now open the trigger and
  choose options through the shared control. `docs/design/memory-qa.mjs` and
  `attachments-qa.mjs` retain pre-SPA selector debt already documented in `docs/design/README.md`.

## Visual QA

Headless Chromium against the deterministic fixture (fresh build, `test-operator-token`) captured
desktop `1440x900` and mobile `390x844` screenshots in `.hanse-runtime/visual-qa/` (ignored):
chat app trigger/dialog and attachment chip/dialog, settings scope/driver/mode/provider triggers
and dialogs (including nested provider dialog), SSH scope/add/idle dialogs, handoff policy/grants
and new-handoff dialogs, git branch and memory bucket dialogs, plus mobile memory. All triggers
matched the skills-page target-trigger look and the dialogs stayed legible on the chart grid; the
first capture of dialog frames was mid-animation and was recaptured after the dialog-in transition.

## Verification evidence

- Baseline before edits: `npm run typecheck`, `npm run typecheck:ui`, `npm run lint`, and
  `npm run test:ui` (110 files / 967 tests) green; full `npm test` was still passing when the
  15-minute shell timeout stopped the long server suite.
- Changed-surface unit run: 12 files / 203 tests green; `TargetSelector.test.ts` 29 tests green
  after adding Escape propagation and options-mode coverage.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`, and `npm run lint`
  (1,142 files) green.
- `npm test`: 335 test files passed (4 skipped), 4,863 tests passed (4 skipped).
- `npm run build` + `npm run check:ui` green; `npm run check:sensitive` green.
- Full e2e on a fresh fixture server: 166 passed, 1 skipped (`npx playwright test`, including
  all migrated chat/settings/SSH/project/app/skills selectors and responsive/theme scenarios).
- The nested-dialog Escape regression was caught by the settings model-picker e2e, fixed in
  `TargetSelector` (`stopPropagation`), covered by a new unit test, and re-verified with the full
  e2e run.
