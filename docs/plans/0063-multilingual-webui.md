# Plan 0063 - Multilingual WebUI and global language setting

Status: **implemented and verified (2026-12-24)**. Owner decisions recorded in the design §7
(2026-12-24) are folded into this plan; owner questions are closed. Design review (`oracle`): PASS
WITH FIXES; plan review (`momus`): OKAY WITH FIXES; findings folded. Implementation record:
[`docs/journal/0077-multilingual-webui.md`](../journal/0077-multilingual-webui.md). Design:
[`docs/design/0058-multilingual-webui.md`](../design/0058-multilingual-webui.md).
Local skill draft: [`.opencode/skills/webui-i18n/SKILL.md`](../../.opencode/skills/webui-i18n/SKILL.md).

Scope: add global UI language + fallback settings (English default, Russian shipped immediately,
chain `selected -> fallback -> raw key/placeholder`), localize all product WebUI screens, client
helpers, server-authored WebUI strings, static WebUI documents, and WebUI-visible server
errors/notices; localize Telegram notification bodies/links under a separate Telegram language
setting; add an Interface settings section with font preferences (current UI/code fonts preserved
by default; optional self-hosted Fira Code for code surfaces with opt-in ligatures).
Non-goals: per-project/application or per-user locale; languages beyond `en`/`ru`; RTL layout work
(keep `dir` plumbing); translating user/agent content, skill bundles, IDs, paths, commands, logs,
or raw upstream errors; general CLI/IDE-extension/agent-prompt localization (Telegram test message
and browser-visible static/IDE-startup/preview pages are included).

## Bindings

- Design author: maintainer; design reviewer: `oracle`; plan reviewer: `momus`.
- Implementer: `developer` role; QA: `qa-engineer`; security-sensitive static HTML/escaping review:
  `security-engineer` when the plan is reviewed/after foundation.
- Design index: `docs/design/README.md`; plan index: `docs/plans/README.md`; journal index:
  `docs/journal/README.md`; open questions: `docs/open-questions.md` (add only when the stage is
  accepted/started; owner answers are currently in the design).
- Language: English for docs and code comments.
- Verification commands (all must pass before the stage is considered done):
  `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`,
  `npm run check:i18n` (new), `npm run check:ui`, `npm test`, `npm run build`,
  `npm run check:sensitive`, `npm run test:e2e`.
- Commit policy: the owner authorized the full delivery cycle on 2026-12-24 (implementation,
  verification, stage record, and commit). Do not alter or include unrelated working-tree changes
  present at implementation time (including `docs/design/session-branch-worktrees.md`, the existing
  session-branch hunk in `docs/design/README.md`, or other uncommitted work from concurrent
  sessions).

## Global invariants for every phase

- **English remains the default** and existing English UI output stays byte-for-byte equivalent
  where tests assert copy; `en` is the catalog schema/source of truth. Russian ships in the same
  stage with full key coverage; no deferred-`ru` flag.
- **Add `en` and `ru` keys in the same change** for every migrated string; no half-translated
  screen or missing `ru` key at a phase boundary. Russian wording can be refined at final review
  (owner reviews the Russian diff), but keys/placeholders/plural forms must be complete immediately.
- **Fallback chain is explicit**: `selected locale -> ui.fallback_locale (default en, deduped) -> raw
  key/placeholder marker`; no implicit extra locale. Missing keys must be logged/telemetry-reported
  and blocked by catalog/unit/E2E tests; raw fallback keeps a lost phrase visible instead of blank.
- **Do not translate data/content**: user/agent messages, project/app/skill names, skill bodies,
  git branches/commits/paths, command arguments, IDs, filenames, model/provider IDs, Telegram
  answers/summaries/questions/options/commands/hosts, and raw upstream errors remain verbatim. Only
  product UI copy changes.
- **Telegram is in stage 1**: separate `notifications.telegram.locale` setting (default `en`,
  hierarchical notifications scope, separate from UI language; same fallback chain); only product
  wrappers/headings/link labels/host-memory labels/test message translated; formatting happens at
  enqueue time (future notifications only).
- **Fonts are self-hosted and opt-in**: current UI/code fonts remain defaults; optional Fira Code is
  bundled locally (OFL-1.1 + license/version/checksum, no CDN/network), loaded only when selected,
  with opt-in ligatures default off; `DESIGN.md` typography/token/contract updated before CSS; no
  font setting changes restart/hash behavior.
- **No new server/database migration**; `ui.*` and `notifications.telegram.locale` are existing
  `settings` key/value rows (`ui.*` global-only; Telegram locale uses existing notification scope
  hierarchy).
- **No new runtime server dependencies**; `vue-i18n` and `@intlify/unplugin-vue-i18n` are client
  build devDependencies bundled into `assets/ui/`; update `THIRD_PARTY_NOTICES.md` client bundle
  and vendored Fira Code entries. No external network/CDN dependency.
- **No HTML in message catalogs**, no `v-html` for translations, no translator-owned markup.
  Server static HTML and Telegram wrappers escape/parametrize interpolated values;
  `@intlify/unplugin-vue-i18n` keeps `strictMessage: true`.
- **Locale/font switching is server-authoritative and full-reload**: do not add localStorage as a
  second source of truth; changing `ui.*` settings never restarts agents or changes launch hashing.
- **API error strategy (delegated, chosen)**: server-authored WebUI errors/notices are localized
  server-side from the shared catalog with current locale/fallback, keeping `{error}` JSON shape
  and English default; add `code`/`params` where existing mappings/new contracts need them; raw
  upstream details stay data.
- **Standalone browser assets stay standalone**: `assets/chat-core.js` and `assets/markdown.js`
  must not gain relative imports from `src/` because they are also served directly from
  `/assets/`; inject translators/formatters from Vue callers or return keys/data.
- **Keep existing route/API contracts, deploy contract ids/paths, and auth/cookie behavior**;
  global UI prefs are global-only and human-only, validated server-side; Telegram locale is
  human-only settings mutation.
- **Tests**: no type-error suppression (`as any`, `@ts-ignore`, `@ts-expect-error`), no deleted
  assertions to make gates pass; add targeted tests per phase and update copy-pinning tests to use
  the i18n test helper/default English assertions.

---

## Phase 0 - Foundation: shared catalogs, Vue I18n, server translator, tooling

### Boundaries
In scope:
- New `src/shared/i18n/locale.ts`, `src/shared/i18n/plural.ts`, `src/shared/i18n/locales/en/*.json`,
  `src/shared/i18n/locales/ru/*.json` and `src/shared/i18n/messages/{en,ru}.ts` (initially
  foundation keys: shell/static/login/route/common statuses and test keys; full `en`/`ru` parity).
- New `src/i18n/server.ts` (shared-catalog server translator; no Vue dependency; named
  interpolation + plural branches via `shared/i18n/plural.ts`; explicit
  `selected -> configured fallback -> raw key` chain; HTML escaping helpers for static documents).
- New `ui/i18n/index.ts` (Vue I18n `createI18n({ legacy: false, locale: "en",
  fallbackLocale: "en", messages: { en }, pluralRules: { ru } ... })`, `applyLocale`, lazy
  `ru` loader via dynamic import, `uiI18n` helper for non-component modules); TypeScript
  `DefineLocaleMessage`/format types from `enMessages`.
- `vite.config.ts`: add `@intlify/unplugin-vue-i18n/vite` with
  `include: resolve(mainRoot, "src/shared/i18n/locales/**")`; keep Vite root `ui` and `fs.allow`.
- `tsconfig.json`/`tsconfig.ui.json`: `resolveJsonModule: true`; include shared i18n TS/JSON in
  the UI typecheck project; keep NodeNext ESM relative `.js` imports; server JSON imports use
  NodeNext-compatible import attributes.
- `package.json`/`package-lock.json`: add `vue-i18n` `^11.5.3` and
  `@intlify/unplugin-vue-i18n` as devDependencies (client-bundled; verify current compatible
  versions with Node >=22.12.0; update notices/licenses per repo policy). Add `check:i18n` script.
- `scripts/check-i18n.mjs`: catalog key parity (`en`/`ru`), non-empty/duplicate checks, placeholder
  parity per key, plural form counts (ru 4 CLDR forms for plural keys, en 2 unless explicit),
  message syntax checks, and a Vue SFC raw-text scanner with ratchet allowlist (see Phase 13).
  Use `@vue/compiler-sfc` directly (already part of the Vue/Vite toolchain; add explicit
  devDependency if needed) rather than adding a second linter stack. Test the script with
  fixtures; do not wire it to fail on the existing English catalog yet - start with a baseline
  allowlist so later phases can shrink it.
- `test/ui/i18n.ts` (or equivalent test helper): install i18n plugin for component mounts with
  `en` (and helper for `ru`); update `test/ui/setup.ts` only if needed. Add server translator
  unit tests and client/server parity tests.
- `THIRD_PARTY_NOTICES.md`: mention Vue I18n in the client bundle list.

Out of scope: changing visible behavior/copy yet (en default exact); locale setting; component
localization; server props/static page changes.

### Tasks
1. Define locale metadata (`SUPPORTED_LOCALES`, `UiLocale`, validation, native labels, `dir`) and
   CLDR-correct `pluralIndex` using `Intl.PluralRules` (test 0/1/2/5/11/21/22/111/112/1.5 for `ru`,
   and `en` fallback). Add explicit fallback-chain helper (`selected -> configured fallback,
   deduped -> raw key`) and tests for both directions/same-locale/missing-all cases.
2. Add minimal `en.json`/`ru.json` foundation catalogs and Vue I18n setup/type declarations;
   install `app.use(i18n)` in `ui/main.ts` with `en` default and no visible change; configure
   `fallbackLocale` from boot/default and missing-key handler/telemetry hook; add test helper and
   verify a sample component can use `useI18n`.
3. Build `src/i18n/server.ts` translator and test key lookup, configured fallback, raw-key final
   fallback, interpolation, plural forms, HTML escaping, missing/invalid locale/key behavior.
4. Add catalog parity/plural/placeholder tests, including a server-vs-Vue-I18n output parity test
   for representative keys/plural counts and fallback behavior. Add `check:i18n` script and
   baseline allowlist.

### Acceptance
- `npm run typecheck`, `npm run typecheck:ui`, targeted `npx vitest run` tests pass; existing
  English app/tests unchanged; `npm run check:i18n` passes with baseline allowlist; no message HTML;
  no server dependency on Vue runtime; bundle manifest still valid.

---

## Phase 1 - Global language/fallback settings, server locale, boot/document shell, route chrome

### Boundaries
In scope:
- Setting registry/service/types: `src/settings/registry.ts` (`ui.locale` and `ui.fallback_locale`
  definitions with `scopes: ["global"]`, `z.enum(SUPPORTED_LOCALES)`, defaults `"en"`, replace,
  not clearable), `src/settings/types.ts` (`SettingsKey`, `EffectiveSettings.ui.locale`/
  `ui.fallbackLocale`), `src/settings/service.ts` (scope enforcement, lightweight
  `uiPreferences()`/`uiLocale()` global read including fallback, resolve assembly, exclude whole
  `ui` group from `launchEffectiveSettings`; keep `effectiveHash`/diagnostics sane).
- Settings HTTP/UI: `src/http/settings.ts` (global-only validation/400 on non-global set/clear/
  inherit; locale/fallback in settings response; new-locale notice after change when browser
  form), `src/http/props/settings.ts` + `ui/settings-types.ts` (`SettingsLanguageProps` optional
  on global settings), `ui/settings-view.ts` (global-only Interface section metadata/id; not in
  G/P/A registry counts or restart-affecting keys), `ui/pages/SettingsPage.vue` and a new
  `ui/components/SettingsLanguageSection.vue` (native selects for language + fallback; save via
  existing `POST /api/settings`; then full document reload; localized errors; accessible
  label/status). Project/app settings must not render language/fallback controls.
- Server locale resolution/documents: `src/http/handler.ts`/`src/http/spa.ts`/`src/http/server.ts`
  hook locale/fallback resolution; `src/http/ui.ts` `documentPage` sets `<html lang dir>` and
  localized shell/fallback text; `src/http/spa.ts` boot and login boot include validated `locale`
  and `fallbackLocale`; `renderLoginSpaDocument` title/noscript localized; `src/shared/routes.ts`
  route definitions get `labelKey` (and callers/tests updated), `chromeFor`/`routeChrome`
  translate titles/breadcrumbs with locale/fallback; `src/http/static-error.ts` accepts
  keys/params + locale/fallback and renders localized title/message/action with `lang`/`dir`;
  callers in `spa.ts`/`handler.ts`/`server.ts`/`deletion.ts` pass keys instead of English;
  `src/http/ide-startup.ts` and `src/http/preview-proxy.ts` standalone pages receive
  locale/fallback and localized copy (including inline JS phase strings for ide-startup); add
  `Content-Language` on document/HTML responses (additive; verify deploy contract/http tests).
- Client boot: `ui/boot.ts` validate `locale`/`fallbackLocale` (default `en` for
  compatibility/tests), `ui/main.ts` create/apply i18n before mount (lazy load `ru` when primary
  or fallback needs it), explicit `fallbackLocale` array (or false when same as primary) so no
  implicit extra locale bypasses the setting, raw-key final fallback + missing key logging, set
  document lang/dir, localized fatal fallback (tiny inline map or boot locale; do not depend on
  lazy catalog), update UI test boot fixtures/helpers. `ui/composables/useChrome.ts`/
  `ui/stores/chrome.ts` provisional titles use route label keys/t() and keep route announcement
  behavior. `ui/announce.ts` remains.
- Seed initial catalog entries for shell `documentPage`/`spaShell`/login/static pages/routes/errors
  and settings language/fallback UI; both Russian and English values included.
- Tests: settings service/API global-only/default/invalid-400/no-launch-hash/no-restart,
  settings props/UI language/fallback controls, `serverLocale` fail-safe, boot/login/static/IDE/
  preview HTML `lang/dir/Content-Language` + localized strings, fallback chain (`ru -> en -> raw`,
  `en -> ru -> raw`, same-locale, missing key in both) in server + client, `check:i18n`; E2E add
  language/fallback switch spec (global settings → Russian/fallback → reload, html lang/dir,
  English default unchanged).
- Docs: update `docs/current-state.md` (settings/UI language paragraph) only if implementation is
  authorized; record phase notes in journal at stage end.

Out of scope: font/ligature preferences (Phase 1B); translating screen-specific body copy (later
phases); Telegram language row (Phase 11); all other server props.

### Acceptance
- Default `en`/fallback `en` behavior/tests remain unchanged. Setting `ui.locale=ru` (and
  `ui.fallback_locale` as configured) via `POST /api/settings` (or UI) persists, renders
  `lang="ru" dir="ltr"`, and reloads into Russian shell/login/static chrome; setting either at
  project/app scope returns 400; clearing/inherit rejected per definition; no agent restart or
  launch-hash change; invalid/missing settings fall back to `en`/default; missing-key raw fallback
  is visible/telemetry-tested; settings controls work and errors keep old settings. `npm run
  check:i18n` baseline shrinks for converted foundation files; targeted server/UI tests and E2E
  pass.

---

## Phase 1B - Interface typography preferences and self-hosted Fira Code

### Boundaries
In scope:
- New `src/shared/fonts.ts` (`INTERFACE_FONTS` current/system-ui, `CODE_FONTS` current/fira-code,
  defaults, validation helpers) and global settings `ui.font_interface`, `ui.font_code`,
  `ui.code_ligatures` (global-only, defaults `current`/`current`/`false`, clearable false),
  types/service/lightweight prefs read; exclude `ui` from launch hash/restart.
- Settings UI: extend global-only Interface section with interface-font select, code-font select,
  and ligatures toggle (default off; disabled/hidden/off when code font is not Fira Code; clear
  labels in catalog; save via `/api/settings` + full reload). Project/app settings unaffected.
- Font asset vendoring: add pinned Fira Code `.woff2` (with Cyrillic subset coverage) plus
  `LICENSE` (OFL-1.1), `VERSION`, `SHA256SUMS` under `assets/vendor/firacode/`; add allowlist
  entries in `src/http/handler.ts` and `THIRD_PARTY_NOTICES.md` (vendored static assets); no CDN
  or external network fetch; font loaded only when selected. Extend the allowlisted static/UI
  asset serving to be binary-safe for `.woff2` (`HttpResponse.body`/`asset()`/`uiAsset()` currently
  read as UTF-8 strings; `writeHttpResponse` already accepts `Buffer`), with tests for exact bytes,
  content-type, and cache headers.
- CSS/tokens/contract: update `DESIGN.md` §3.1/§3.3 and accepted-debt rows (narrow "no webfonts"
  to no external/CDN, local Fira Code code-font exception) before CSS; add `--font-code` token
  (= `var(--font-mono)` default) and `@font-face` (`font-display: optional`, chosen to avoid a late swap/FOUT) in `src/http/styles.css`;
  map code-like surfaces (Markdown code blocks/inline code, diff/tool/read/write output, build
  logs, skill source/preview code, terminal xterm font, command previews) to `--font-code`;
  keep `.mono` metadata/IDs/counts/timestamps on `--font-mono`. Root data attributes
  (`data-ui-font`, `data-code-font`, `data-code-ligatures`) rendered server-side in `documentPage`
  (including `/login`/static docs as applicable) from settings so first paint uses correct font;
  `html[data-ui-font="system-ui"]` swaps `--font-sans` to OS-native stack; `html[data-code-font=
  "fira-code"]` swaps `--font-code`; ligature attribute toggles `font-variant-ligatures:
  none`/`font-feature-settings: "liga" 0, "calt" 0` vs `"liga" 1, "calt" 1` on code surfaces only
  when Fira Code; default `current` leaves existing rendering untouched. Verify/document xterm
  ligature support limits (ligatures guaranteed on HTML code surfaces; terminal family switches).
- `ui/components/TerminalView.vue` reads `--font-code` (fallback `--font-mono`) for xterm;
  `ui/chat/mermaid-sandbox.ts`/Mermaid frame font token behavior verified (frame hidden,
  theoretical; keep parent/iframe token mapping rational).
- Tests: settings service/API/UI global-only/defaults/no-restart; font registry validation;
  `documentPage`/boot `data-*` attributes on default/selected; CSS/token tests verifying code
  surfaces use `--font-code`, metadata stays `--font-mono`, ligature states; network/asset test
  that Fira Code is not fetched in default/current path and is served from the allowlisted local
  URL when selected; `check:ui`/manifest/build checks; E2E or visual QA (default current unchanged;
  Fira Code selected + ligatures off/on; narrow/desktop + Russian text; no first-paint flash).

Out of scope: additional UI webfont families (current/system-ui only), user-local font files,
per-scope font settings, changing display serif identity.

### Acceptance
- Current fonts are the defaults and render unchanged; font/ligature selects work in the global
  Interface section and persist server-side; Fira Code is self-hosted with license/checksum/notice,
  fetched only when selected; code surfaces switch font and ligatures toggle correctly while
  metadata/mono and display serif stay unchanged; first paint has no wrong-font flash; tests,
  typechecks, `check:ui`, `check:i18n`, and `check:sensitive` pass.

---

## Phase 2 - Shared shell, primitives, login/error surfaces, shared client helpers

### Boundaries
In scope:
- Shell/primitives: `ui/App.vue` (route error fallback), `ui/components/AppSidebar.vue`,
  `TopbarActions.vue`, `BreadcrumbBar.vue`, `ToastHost.vue`, `StatusPill.vue` (no copy),
  `RouteCard.vue`, `RouteText.vue`, `AppGroup.vue` (if copy), `AppIcon.vue` (no copy), shared
  dialogs (`SettingsConfirmDialog.vue`, `ProjectDeleteDialog.vue` only if not covered by Project
  phase; ensure no duplicate work), `ui/pages/LoginPage.vue`, `NotFoundPage.vue`,
  `NotImplementedPage.vue`, `RouteErrorPage.vue`, `ChatNoAppsPage.vue`.
- Client helpers: `ui/status.ts` (status/reply/process/runtime label maps → key functions or t
  arguments), `ui/format.ts` (`absoluteTime`, `timeAgo`, `formatElapsed`/relative units via
  locale-aware Intl helpers; no hardcoded `en-GB`/English units), `ui/announce.ts`,
  `ui/stores/chrome.ts`, `ui/stores/theme.ts`/`shell.ts` aria labels, `ui/api.ts` generic error
  fallback strings, `ui/components/RouteCard.vue`/`RouteText`/`StatusPill` consumers.
- Server common copy: `src/http/handler.ts` shared auth/CSRF/body validation/SPA mutation errors
  and redirect notices; `src/http/ui.ts` shared legacy/remaining helpers audited — remove unused
  legacy HTML renderer helpers rather than leaving dead English, localize still-used ones;
  `src/http/ui-api.ts`/`ui-version.ts`/`errors.ts`/`errors` mapping messages; `src/http/server.ts`
  generic 500/404/JSON errors. Add `code`/params only where existing/new contract needs; keep
  `{error}` shape/English default.
- `ui/components/StatusPill.vue`/`ui/status.ts` map used across pages; `AppSidebar` icon/label/title
  duplication; compact-mode aria labels and tooltips; `ToastHost` `Dismiss`; login token
  validation/error messages, show/hide token aria, token placeholder/hint.
- Catalog: `common.*`, `route.*`, `nav.*`, `status.*`, `errors.*` common, `login.*`, `static.*`
  entries for these surfaces.
- Tests: update component tests to mount with i18n helper; add Russian tests for shared helpers
  (`timeAgo`, plural labels, status maps, aria labels), shell/login/error pages; keep English
  assertions; raw-text gate converts these files.

### Acceptance
- Every string in these files comes from `t()`/server translator; no raw English in templates/
  attributes or TS maps; `ui/status.ts`/`ui/format.ts` do not hardcode English plural/date output.
  Russian renders correctly for shell/login/404/error/toasts/sidebar tooltips/aria. Existing tests
  green with helper; check:i18n allowlist shrinks.

---

## Phase 3 - Overview and Projects pages

### Boundaries
In scope:
- `ui/pages/OverviewPage.vue`, `ui/pages/ProjectsPage.vue`, `ui/components/OverviewChatRow.vue`,
  `ui/components/NewProjectDialog.vue`, `ui/components/ProjectDeleteDialog.vue` (if shared with
  project phase; translate once), `ui/components/NewHandoffDialog.vue` if used here, and any
  overview/projects shared row/empty/error/pagination components.
- Server `src/http/props/overview.ts` (warning/banner/empty/status labels if any),
  `src/http/props/projects.ts` (labels/empty/search/counts), `src/http/props/shared.ts` helpers if
  they generate copy, `src/http/dashboard.ts` if it emits UI strings; `src/http/spa.ts` route
  chrome already keyed in Phase 1.
- Overview stats/attention cards, relative times, memory warning banner, recent-chat rows,
  projects ledger, search/empty/error states, deletion pending badges, project create dialog,
  aria/title/placeholder text, route cards.
- Catalog `overview.*`, `projects.*`, `projectDialog.*`, `common.*` additions; Russian values.
- Tests: update overview/projects/row/dialog tests; Russian assertions for counts, pluralization,
  empty states, relative time; E2E overview/projects Russian smoke.

### Acceptance
- All visible/accessible strings in these routes localized; English default unchanged; Russian
  plural/count/date formatting verified (0/1/2/5/21 etc.); raw-text gate shrinks. `npm test` UI/
  server suites green.

---

## Phase 4 - Project detail and Application page

### Boundaries
In scope:
- `ui/pages/ProjectPage.vue`, `ui/pages/AppPage.vue`, `ui/components/ProjectPolicyCard.vue`,
  `ProjectGrantsCard.vue`, `AddAppDialog.vue`, `AppDeleteDialog.vue`, `AppRestartDialog.vue`,
  `AppStopDialog.vue`, `AppStateStrip.vue`, `AppMemoryPanel.vue`, `AppImagePanel.vue`,
  `AppGitPanel.vue`, `AppGitRemotes.vue`, `AppSshPanel.vue` (SSH host-specific labels may wait for
  Phase 8 but shared action/status strings here), `AppGroup.vue`, `TargetSelector.vue`,
  `SettingsConfirmDialog.vue` as used, `NewHandoffDialog.vue`/`ProjectDeleteDialog.vue` if not
  already done.
- Client composables/helpers: `ui/composables/useAppGit.ts`, `useAppImage.ts`, `useAppMemory.ts`,
  `useAgentProcess.ts`, `useAppGroups.ts` (no copy?), `ui/git-types.ts` (group labels/hints/error
  maps/empty/change labels), `ui/settings-view.ts` only shared pieces if not Phase 5,
  memory chart labels/times in `ui/memory-chart.ts`.
- Server: `src/http/props/app.ts` (IMAGE_STATES/ACTION/HINT, base/runtime labels, settings/delete
  props, warnings/error wrappers), `src/http/props/project.ts` (project page labels/empty/
  handoff rows/dialogs as applicable), `src/http/props/projects`/`dashboard` if shared;
  `src/http/props/handoffs.ts` project-side handoff labels only if delegated (coordinate with
  Phase 7); server notices/errors from app/project actions in `src/http/handler.ts`,
  `src/http/settings.ts` (delete? deletion routes), `src/http/images.ts`/`src/http/git.ts` in
  scope for messages displayed here; `src/http/deletion.ts` errors/notices.
- App/project UI: runtime/settings state strips, memory card + chart/table/OOM readouts, image
  build/rollback/log/history dialogs, git status/remotes/commit/push/update/branch switch/error
  hints, SSH access block (host UI in Phase 8), danger zone/delete dialogs, add-app/clone dialog,
  handoff rows/policy editor, runtime restart/stop/start dialogs, links/aria/title.
- Catalog `project.*`, `app.*`, `git.*`, `image.*`, `memory.*`, `deletion.*`, `handoff.policy.*`
  (shared with Phase 7), warnings/status; Russian values.
- Tests: update AppPage/ProjectPage/AppGitPanel/AppImagePanel/AppMemoryPanel/AppStateStrip/
  AddAppDialog/AppDeleteDialog/ProjectDeleteDialog/ProjectGrantsCard/ProjectPolicyCard/
  memory-chart tests with i18n helper; Russian tests for plural/date/byte/duration/status maps;
  E2E app/project Russian smoke.

### Acceptance
- All product copy/aria/title/placeholder in project/app route and components localized; no raw
  English in `git-types.ts`/`format`/status maps; English output preserved; RU plural/format tests
  pass; raw-text gate shrinks.

---

## Phase 5 - Settings console and settings server props

### Boundaries
In scope:
- `ui/pages/SettingsPage.vue`, `ui/components/SettingsRow.vue`, `SettingsGitSection.vue`,
  `SettingsModelPicker.vue`, `SettingsModelProviderSection.vue`, `SettingsModelRows.vue`,
  `SettingsProviderPicker.vue`, `SettingsProviderSection.vue`, `SettingsRestartSection.vue`,
  `SettingsSkillSourcesSection.vue`, `SettingsTelegramSection.vue`, `SettingsLanguageSection.vue`
  / `SettingsInterfaceSection.vue` (already Phase 1/1B, localize remaining labels/hints incl.
  language/fallback/fonts/ligatures), `SettingsConfirmDialog.vue`,
  `ui/settings-view.ts` (section descriptions, scope labels/trace words/summary/plurals),
  `ui/settings-types.ts`, `ui/model-catalog.ts` labels if any.
- Server: `src/http/props/settings.ts` (all `LABELS`, row builders, scope titles/descriptions/
  breadcrumbs, effective/source lines, warnings, provider/model-provider labels/hints, git keys/
  status/known-hosts copy, notifications labels/hints/status, restart/pending reasons, dialogs),
  `src/model-providers/validation.ts` warnings displayed in settings, `src/web/registry.ts` driver/
  field labels, `src/settings/registry.ts`/`service.ts` resolution warning messages (only
  user-visible settings props; internal logs stay English), `src/http/settings.ts` validation/
  mutation errors/notices, `src/opencode/omo-profile.ts` warnings shown in profile warnings if
  included.
- Settings copy: section/scope nav, G/P/A trace, summary/legend, all row labels/hints/actions/
  placeholders/empty/error states, provider/model picker dialogs, delete/clear confirms, Telegram
  test/unconfigured, git test/security notes, restart/pending, skill sources section (shared with
  Phase 6; coordinate), Interface section language/fallback/fonts/ligatures copy (Telegram language
  row belongs to Phase 11 but its labels are localized here/shared), warnings. Ensure `ui.*` rows
  are not counted as G/P/A/launch.
- Catalog `settings.*`, `providers.*`, `modelPicker.*`, `notifications.*`, `telegram.*`, `git.*`
  additions; Russian values; large-string Russian layout review.
- Tests: update SettingsPage/Settings* component/settings-view/settings-props tests; Russian tests
  for source lines/trace/plural counts/placeholder picker/interface controls; E2E settings Russian
  smoke (all panes, dialogs, language/fallback/font controls).

### Acceptance
- All settings UI and server props copy localized; English default output/test behavior preserved;
  Russian warnings/labels/dialogs/aria correct; global-only `ui.*` settings remain global-only and
  do not appear in project/app settings or restart reasons; Telegram language row present in
  Notifications when Phase 11 is complete; check:i18n shrinks/empty for settings files.

---

## Phase 6 - Skills screens and skill server props

### Boundaries
In scope:
- `ui/pages/SkillsPage.vue`, `ui/pages/SkillDetailPage.vue`, `ui/components/SkillsScopeNav.vue`,
  `SkillBundleEditor.vue`, `SkillPreviewDrawer.vue`, `SkillSourceDeleteDialog.vue`,
  `SkillSourceDialog.vue`, `SkillSourceDrawer.vue`, `SkillSourceTokenDialog.vue`,
  `ExternalSkillDrawer.vue`, `ui/skills-types.ts` (metadata labels/hints/validators),
  `ui/skills-fixtures.ts` (test fixtures update to use catalog/keys or English fixture values
  appropriate for tests), `ui/components/SettingsSkillSourcesSection.vue` (remaining shared copy
  coordinated with Phase 5), `ui/skills-mutation.ts`/`skills-target.ts` errors if any.
- Server: `src/http/props/skills.ts` (all scope/state/empty/workspace labels, warnings/warning
  text, issue text, breadcrumbs/descriptions, action labels, restart/danger hints, metadata/edit
  labels), `src/http/skills.ts` notices/errors, `src/http/skill-sources.ts` validation/errors,
  `src/skills/*` validation messages that surface in props/API; `src/http/props/settings.ts`
  skill sources labels already Phase 5.
- Skill UI: inventory/filter/density/search/empty/attention/target selector, create/edit
  workspace, metadata/reference editing, preview/source tabs, issues/repair anchors,
  override/disable/revert/delete/confirm dialogs, external source CRUD/token/sync/preview
  drawers, restart banners, toasts/errors, aria/titles.
- Note: skill names/descriptions/bodies/metadata values are user data and remain untranslated;
  product labels/warnings around them are translated. Validation issue `message` from server
  should be localized by the server translator; `warningText`/`issueText` keys/params.
- Catalog `skills.*`, `skillSources.*`, `skillValidation.*`; Russian values; tests update for
  copy assertions and Russian/fixture checks; E2E skills/skill-source Russian smoke.

### Acceptance
- All skills UI/server copy localized, user content untouched; English default behavior/tests
  preserved; RU plural/format tests; check:i18n shrinks.

---

## Phase 7 - Handoffs inbox, dialogs, card components

### Boundaries
In scope:
- `ui/pages/HandoffsPage.vue`, `ui/components/HandoffReviewDialog.vue`,
  `NewHandoffDialog.vue`, `ProjectPolicyCard.vue` (if not fully Phase 4), `RouteCard.vue`/
  `RouteText.vue` (Phase 2 shared; verify), `ui/handoff-types.ts`, `ui/components/chat/HandoffCard.vue`
  (shared with chat; localize here or in Phase 9B consistently - assign once, coordinate).
- Server: `src/http/props/handoffs.ts` (filters, empty states, table titles, search placeholder,
  row strings), `src/http/props/project.ts` handoff policy props/labels, `src/http/handoff.ts`
  API errors/notices, `src/http/handler.ts` handoff decision/create errors/notices,
  `src/coordinator/handoff*.ts`/`policy.ts`/`dispatcher.ts` errors only where surfaced in WebUI
  (localize wrappers; persisted/audit message policy per design, do not translate stored user
  content), `src/http/spa.ts` handoff chrome/titles.
- UI: filter segmented controls/counts, search form, table headers/empty states/errors, inline
  approve/reject, review dialog sections, policy card labels/placeholders, create handoff dialog,
  route card/labels, toasts, aria/titles.
- Catalog `handoffs.*`, `handoffDialog.*`, `handoffPolicy.*`; Russian values; update HandoffsPage/
  handoff dialog/component tests; Russian plural/count/date tests; E2E handoffs Russian smoke.

### Acceptance
- All handoff UI/server copy localized; handoff summary/spec/result/operator notes/agent content
  remain verbatim; English default preserved; check:i18n shrinks.

---

## Phase 8 - SSH screens and SSH errors

### Boundaries
In scope:
- `ui/pages/SshPage.vue`, `ui/components/SshHostDialog.vue`, `AppSshPanel.vue` (remaining host/
  approval/audit strings), `ProjectGrantsCard.vue` (remaining SSH copy), `SettingsGitSection.vue`
  SSH credential/test copy if not fully Phase 5, shared status/expiry helpers (`timeUntil` etc.),
  `ui/ssh-types.ts` if copy.
- Server: `src/http/props/ssh.ts` (labels, nav, empty states, action copy, host/test/error
  wrappers), `src/http/ssh.ts` errors/notices, `src/ssh/service.ts`/`store.ts` validation/runtime
  errors surfaced in WebUI (map known error codes/keys; keep raw transport/exec details as data),
  `src/http/props/settings.ts` git SSH section labels/warnings if shared, `src/http/server.ts`
  SSH API error envelope.
- UI: access/scope counts, host cards, pin/approval status, host-key details, test/prepare-re-pin/
  re-pin actions, add/edit/delete dialogs, allowlist/grant/revoke/approve/reject/audit tables,
  pending approvals, expiry/time-until, placeholders/aria/title, errors/toasts.
- Catalog `ssh.*`, `sshHostDialog.*`, `sshAudit.*`; Russian values; update SshPage/SshHostDialog/
  AppSshPanel/ProjectGrantsCard/Ssh-related tests; Russian time/duration/plural tests; E2E SSH
  Russian smoke.

### Acceptance
- All SSH UI/server copy localized; host names/addresses/commands/keys/fingerprints/audit details
  stay data; English default preserved; check:i18n shrinks.

---

## Phase 9A - Chat workspace: read/render surfaces and shared chat helpers

### Boundaries
In scope:
- `ui/pages/ChatPage.vue` (read/render portions), `ui/pages/ChatNoAppsPage.vue` (Phase 2 if done),
  `ui/components/chat/ChatThread.vue`, `ChatMessage.vue`, `ChatNoticeRow.vue`,
  `ChatNoticeGroupRow.vue`, `ChatSessionNode.vue`, `ChatSessionsRail.vue`, `ChatScrim.vue`,
  `ChatImageGate.vue`, `ChatImageWarning.vue`, `ChatImageLightbox.vue`, `ChatAttachmentCard.vue`
  (read part; composer attachments Phase 9B), `ChatContextRail.vue`, `OmoCard.vue`, `ReadView.vue`,
  `WriteView.vue`, `DiffView.vue`, `ReasoningPart.vue`, `ToolPart.vue`, `HandoffCard.vue`
  (`HandoffCard`/chat handoff rendering), `ChatGeneratingRow.vue`, `MarkdownBlock.vue`,
  `SafeMarkdown.vue`, `ui/components/chat/*` remaining read surfaces.
- Shared browser helpers: `assets/chat-core.js` (notice labels/reasons, warning/stream text,
  attachment modes/sizes, runtime chip, tool display/status/summary, generation/message count,
  context/other labels; inject translator/formatter or return keys/params; preserve standalone
  `/assets` behavior and tests), `assets/markdown.js` (`Table`, truncated-table note, diagram
  status/source/alt/notes; inject translator/options; no relative src imports), `ui/chat/notice-groups.ts`,
  `ui/chat/work-groups.ts`, `ui/chat/part-body.ts`, `ui/chat/mermaid-sandbox.ts` (parent iframe
  title/errors; frame technical errors can remain codes/raw), `ui/chat/types.ts`/`transcript-window`/
  `scroll-memory` (no copy except maybe), `ui/stores/chat-feed.ts` generated `**Agent error:**`
  wrapper (localize wrapper only; message content untouched, preserve Markdown safety), `ui/stores/
  chat-session.ts`, `ui/chat/stream.ts`, `ui/process/stream.ts` stream errors/warnings, `ui/format.ts`
  time formatting in chat, `ui/status.ts`.
- Server: `src/http/props/chat.ts` (breadcrumbs/titles), `src/http/chat.ts` history/events/
  attachment read errors/warnings, `src/http/commands.ts` command palette messages/warnings
  (shared with 9B), `src/http/props/terminal` not here; server-provided chat notice/command
  descriptions/errors localized via shared catalog; raw agent/tool content untouched.
- Catalog `chat.*`, `chatNotice.*`, `chatTool.*`, `chatAttachment.*`, `chatMarkdown.*`,
  `commands.*`; Russian values; update chat-core/markdown/chat component tests with helper;
  Russian plural/relative-time/tool/notice tests; E2E chat read/render Russian smoke.

### Acceptance
- All read/render chat UI copy localized; agent/user content, tool names/arguments/output,
  markdown bodies, code stay untouched; standalone asset behavior preserved; English tests/default
  output preserved; Russian plural/time/format checks; check:i18n shrinks.

---

## Phase 9B - Chat workspace: composer, attachments, prompts, context, queue, approvals

### Boundaries
In scope:
- `ui/pages/ChatPage.vue` (interaction portions/computed labels/errors/compaction/image actions/
  previews/SSH approvals/permissions), `ui/components/chat/ChatComposer.vue`,
  `ChatAttachments.vue`, `ChatPromptDock.vue`, `ChatPermissionCard.vue`, `ChatQuestionCard.vue`,
  `ChatQueueDialog.vue`, `ChatCommandPalette.vue`, `ChatContextRail.vue` (remaining context/
  previews/compaction/plan/saved permissions/handoff copy), `ChatSshApprovals.vue`,
  `ChatRailResizeHandle.vue`/`TopbarActions`/`ChatScrim` aria labels, `ui/components/chat/ChatMessage`
  remaining states, `ChatAttachments`/`ChatAttachmentCard` modes/upload/remove labels.
- Client logic: `ui/chat/attachments.ts`, `queue.ts`, `prompt-utils.ts`, `send.ts`,
  `state-actions.ts`, `keyboard.ts` labels?, `useChatRouteState.ts`, `ui/composables/
  useChatComposer.ts`, `useChatStream.ts`, `useChatKeyboard.ts`, `useWorkspaceShell.ts`,
  `useAgentProcess.ts` (remaining), `ui/stores/chat-composer.ts`, `chat-prompts.ts`, `chat-ui.ts`,
  `chat-context.ts`, `chat-feed.ts` errors/notices, `ui/process/stream.ts` remaining errors,
  `ui/components/SafeMarkdown`/chat previews.
- Server: `src/http/chat.ts` mutation/send/queue/attachment/prompt errors/notices, `src/http/
  prompts.ts` prompt/answer/permission/todo/event-stream errors, `src/http/commands.ts` remaining
  command palette labels/warnings/errors, `src/http/context.ts` compaction errors,
  `src/http/previews.ts`/`agent-media.ts`/`inline-media.ts`/`part-body.ts` errors shown in chat,
  `src/http/process.ts` warnings/errors, `src/http/props/chat.ts` labels if any, `src/http/
  handler.ts` chat auth/body errors.
- Catalog `chat.*` interaction/composer/queue/prompt/permission/question/context/preview/
  compaction/commands; Russian values; update ChatPage/chat component/store/composable tests with
  helper; Russian tests for queue counts, permission scopes, validation/errors, plural/time;
  E2E chat interaction Russian smoke (composer, attachments, prompts, queue, context rail).

### Acceptance
- All chat interaction UI copy localized; submitted prompts, messages, attachments metadata,
  tool outputs, preview content remain data; permission/question options (agent text) untouched
  while product chrome localized; English default preserved; check:i18n shrinks.

---

## Phase 10 - Terminal, IDE startup, preview and static WebUI documents wrap-up

### Boundaries
In scope:
- Terminal: `ui/pages/TerminalPage.vue`, `ui/components/TerminalBanner.vue`,
  `TerminalStoppedState.vue`, `TerminalToolbar.vue`, `TerminalView.vue`,
  `ui/composables/useTerminalSocket.ts`, `ui/terminal/socket.ts`, `terminal/loader.ts`,
  `ui/components/terminal` related aria/titles/errors.
- Server terminal/IDE/preview: `src/http/props/terminal.ts` (breadcrumbs/title), `src/http/
  terminal.ts` WS/HTTP errors/banners, `src/http/ide-startup.ts` remaining copy/phase labels
  (already partly Phase 1), `src/http/preview-proxy.ts` remaining standalone pages,
  `src/http/static-error.ts`/`src/http/spa.ts` static error/404/no-app route copy (verify all
  callers keyed), `src/http/server.ts` fallback page paths, `src/http/deletion.ts` static 503
  page, `ui/chat/mermaid-sandbox.ts` if remaining, HTML lang/dir/Content-Language across all.
- Static document strings: `ui.ts` `spaShell`/`documentPage`/legacy helpers remaining; ensure no
  unused English HTML helper remains in a live path; delete dead helpers only if tests confirm
  unused per repo convention.
- Catalog `terminal.*`, `ide.*`, `preview.*`, `static.*` additions; Russian values; update
  terminal/IDE/static/error tests; Russian E2E for terminal stopped/error/toolbar, IDE startup
  page, preview 404, static 404/500/503, login document.

### Acceptance
- All terminal/IDE startup/preview/static WebUI copy localized with correct lang/dir; terminal
  raw output/commands remain data; English default preserved; check:i18n shrinks for these files.

---

## Phase 11 - Telegram notification localization and separate language setting

### Boundaries
In scope:
- Setting: `notifications.telegram.locale` in `src/settings/registry.ts`/`types.ts`/`service.ts`
  (`z.enum(SUPPORTED_LOCALES)`, default `en`, merge replace, clearable true, normal notification
  hierarchy global/project/app; effective null -> default `en`), `EffectiveSettings.notifications`
  assembly, `SettingsService` lightweight/resolved access, settings props/HTTP validation already
  handles scoped keys; add props/UI row in `src/http/props/settings.ts`,
  `ui/settings-types.ts`, `SettingsTelegramSection.vue` (language select with en/ru labels,
  localized hint/status, inherit/clear behavior; separate from Interface language; labels use
  catalog keys from Phase 5/Phase 3 UI).
- Notification formatting: `src/notifications/telegram/format.ts` (`formatNotificationBody`,
  `formatTelegramMessage`, `buildTelegramLink`, `NotificationBodyInput`, link/heading/wrapper/
  expiry/fallback strings) accepts explicit locale + fallback options (defaults preserve current
  tests/English output); `src/notifications/host-memory.ts` localizes alert headings/labels/
  numbers/bytes and `Open overview` link with locale/fallback; `src/notifications/router.ts`
  passes resolved `notifications.telegram.locale` + global fallback through gate/completion/
  attention/notice/approval enqueue paths; `src/notifications/sender.ts` stays data-only unless a
  rendered wrapper is found; `src/cli/commands.ts` Telegram test message uses resolved global
  Telegram locale/fallback (default en).
- Catalog namespace `telegram.*` (wrappers/headings/status labels/link labels/expiry/host-memory/
  test message) added to both `en`/`ru`; payload data stays verbatim (project/app/session names,
  summaries, questions/options, commands, tool names, answers, hosts, paths, IDs, message bodies).
- Preserve Telegram Markdown boundaries, `format` rich/plain selection, 30k/32k/4k budgets,
  chunk splitting, link placement, plain fallback, dedupe; escape data only as before and never
  translate code fences/user content.
- Tests: update/add tests in `test/telegram-format.test.ts`, `test/host-memory.test.ts`,
  `test/notification-router.test.ts`, `test/notification-predicate.test.ts`,
  `test/notification-sender.test.ts` (as needed), `test/settings.test.ts`,
  `test/settings-props.test.ts`, `test/settings-http.test.ts`, CLI tests; assert English defaults
  unchanged, Russian bodies/links/host-memory/test message, fallback chain `ru -> en -> raw` and
  custom fallback, hierarchy/clear/default resolution, payload data untouched, chunking/budgets
  preserved, and queued outbox rows remain in language at enqueue time (new rows use new locale).
- Note in docs/current-state on enqueue-time semantics and separate language setting.

Out of scope: Telegram transport/API error-code localization, general CLI help/output, translating
agent/user payload data.

### Acceptance
- Telegram language setting persists/resolves per notification scope (default `en`, global fallback
  chain), UI row works in Notifications; all product Telegram wrappers/link labels/host-memory/
  test message render en/ru correctly while payload data remains verbatim; existing English tests
  pass; budgets/chunking/Markdown behavior unchanged; check:i18n covers `telegram.*`.

---

## Phase 12 - Cross-screen server error/notice audit and client helper cleanup

### Boundaries
In scope:
- Audit every route in `src/http/` for user-visible strings not covered by earlier phases:
  `handler.ts`, `settings.ts`, `handoff.ts`, `skills.ts`, `skill-sources.ts`, `ssh.ts`,
  `deletion.ts`, `images.ts`, `git.ts`, `commands.ts`, `prompts.ts`, `chat.ts`, `process.ts`,
  `memory.ts`, `agent-media.ts`, `inline-media.ts`, `part-body.ts`, `previews.ts`, `deploy.ts`
  (only WebUI-visible errors/notices; deploy/readiness operational JSON stays machine values),
  `model-catalog.ts`, `context.ts`, `errors.ts`, `ui-api.ts`, `ui-version.ts`, `server.ts`,
  `static-error.ts`, `ide-startup.ts`, `preview-proxy.ts`, `props/*.ts`, `src/http/ui.ts`.
- Add localized keys for every server-authored WebUI error/notice/validation message; use
  current locale/fallback chain; avoid translating raw upstream errors (wrap with localized
  generic + raw detail or leave detail raw). Record the chosen API strategy in docs: keep
  `{error}` JSON shape/English default compatibility; add stable `code`/`params` where responses
  already have codes or where UI needs to branch. Ensure client `ApiError` carries code/params
  where added and mapping tests exist.
- Audit client TS/assets for any remaining UI string literals: `ui/**/*.ts`, `.vue`, `assets/
  chat-core.js`, `assets/markdown.js`, `ui/chat/*`, `ui/composables/*`, `ui/stores/*`,
  `ui/terminal/*`, `ui/pages/*`, `src/notifications/*` wrappers, `src/cli/commands.ts` Telegram
  message; convert all to keys/translator/formatter. Remove temporary `en`-only fallbacks where
  the shared translator is now always available; keep standalone asset English defaults only
  where public asset callers/tests need them (document). Confirm no raw fallback keys occur for
  shipped catalogs except dedicated missing-key tests/fixtures.
- Tests: server error/notice tests with `en`+`ru`/fallback; `check:i18n` allowlist emptied for all
  migrated files; add tests that every UI route/component source has no raw text (gate); verify
  server props in both locales and no data translation (spot-check skill bodies, agent messages,
  git paths, command output, Telegram payloads). Verify `ui.*` and Telegram locale remain
  excluded from launch/restart hashing.
- Docs: update `docs/current-state.md` for i18n architecture/scope/known limits (after owner
  accepts/implementation); update `docs/design/README.md`/`docs/plans/README.md` indexes only at
  record/acceptance time (preserve unrelated working-tree changes).

### Acceptance
- No remaining hardcoded WebUI English strings in migrated scope; `npm run check:i18n` passes
  with empty allowlist; all server WebUI-visible messages localized with fallback; Telegram
  wrappers localized; API shape compatibility verified; no user/agent data translated.

---

## Phase 13 - Russian review, QA, docs, record, gates

### Boundaries
In scope:
- Final Russian catalog audit (terminology consistency, punctuation/quotes/ё, plural categories,
  capitalization, long-string layouts); owner reviews the Russian diff and updates wording as
  needed; update catalog only (keys/placeholders/plural forms stay complete).
- Full E2E in English and Russian: all routes, dialogs, empty/loading/error states, static/IDE/
  preview/login documents, language/fallback switch persistence, fallback chain behavior
  (`ru/en/custom` + missing-key fixture/telemetry), no restart on setting changes,
  `html lang/dir`, accessible names/announcements, keyboard/focus intact; Telegram formatter/
  host-memory/routing tests and CLI test-message check; font preferences (current defaults
  unchanged, Fira Code selected/off/on ligatures, only-selected font fetch).
- Visual QA at mobile/narrow and desktop widths with Russian long text and both font settings;
  check sidebar compact labels, settings tables/rows/dialogs/toasts, chat composer/attachment
  chips, SSH/audit tables, skills editor/drawers, code blocks/diffs/tool output/terminal (Fira
  Code + ligatures), login/static pages; use `docs/design/*` harnesses or targeted Playwright
  checks; Cyrillic coverage with current + Fira Code stacks; no new external font assets.
- Update `docs/current-state.md`, design status/links, journal record, README if user-facing docs
  mention language/settings; `DESIGN.md` updated in Phase 1B and checked against final CSS; no
  extra visual/token drift.
- Run all verification commands; record evidence (test counts, E2E/visual report paths, remaining
  known limits/follow-ups). No commit/push unless owner authorizes; if authorized after review,
  one coherent stage commit including code/tests/docs/record and skill (if accepted).

### Acceptance
- All gates pass: lint, typechecks (root/UI/E2E), check:i18n, check:ui, tests, build,
  check:sensitive, test:e2e (English + Russian + fallback + Telegram + font cases); owner review
  of Russian catalog and font behavior complete; documented scope/exceptions; journal/record/index
  updates complete.

---

## File-to-scope quick index (for phase assignment during implementation)

- Shared i18n/fonts: `src/shared/i18n/**`, `src/i18n/server.ts`, `ui/i18n/**`,
  `src/shared/fonts.ts`, `scripts/check-i18n.mjs`, `assets/vendor/firacode/**`,
  `THIRD_PARTY_NOTICES.md`, `DESIGN.md`.
- Settings/global: `src/settings/registry.ts`, `types.ts`, `service.ts`, `src/http/settings.ts`,
  `src/http/props/settings.ts`, `ui/settings-types.ts`, `ui/settings-view.ts`,
  `ui/pages/SettingsPage.vue`, `ui/components/Settings*.vue` (Interface/Telegram sections).
- Shell/static: `src/http/ui.ts`, `spa.ts`, `handler.ts`, `static-error.ts`, `ide-startup.ts`,
  `preview-proxy.ts`, `server.ts`, `ui-api.ts`, `ui-version.ts`, `errors.ts`, `src/shared/routes.ts`,
  `ui/main.ts`, `ui/boot.ts`, `ui/App.vue`, `ui/api.ts`, `ui/announce.ts`, `ui/stores/chrome.ts`,
  `ui/composables/useChrome.ts`, `ui/components/AppSidebar.vue`, `TopbarActions.vue`,
  `BreadcrumbBar.vue`, `ToastHost.vue`, `RouteCard.vue`, `RouteText.vue`, `src/http/styles.css`.
- Screens: `ui/pages/{Overview,Projects,Project,App,Settings,Skills,SkillDetail,Handoffs,Ssh,Chat,
  Terminal,Login,NotFound,NotImplemented,RouteError,ChatNoApps}Page*.vue` + matching
  `ui/components/*` and server `src/http/props/{overview,projects,project,app,settings,skills,
  handoffs,ssh,chat,terminal}.ts`.
- Chat helpers/assets: `assets/chat-core.js`, `assets/markdown.js`, `assets/chat-commands.js`,
  `ui/chat/**`, `ui/components/chat/**`, `ui/stores/chat-*.ts`, `ui/composables/useChat*.ts`,
  `ui/terminal/**`, `src/http/{chat,prompts,commands,context,process,agent-media,inline-media,
  part-body,previews}.ts`.
- Notifications/Telegram: `src/notifications/telegram/format.ts`,
  `src/notifications/host-memory.ts`, `src/notifications/router.ts`, `src/notifications/sender.ts`
  (check only), `src/cli/commands.ts` (test message), `test/telegram-format.test.ts`,
  `test/host-memory.test.ts`, `test/notification-*.test.ts`.
- Verification scripts: `scripts/check-i18n.mjs`, `scripts/check-ui.mjs`, existing Playwright specs
  + new Russian/fallback/font spec, `docs/design/*-qa.mjs` visual harnesses.
