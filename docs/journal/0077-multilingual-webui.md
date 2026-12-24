# Journal 0077 - Multilingual WebUI, interface fonts, and Telegram language

Status: implemented and verified, 2026-12-24. Owner decisions from the design §7 were folded into
the design/plan; design review (`oracle`) PASS WITH FIXES and plan review (`momus`) OKAY WITH
FIXES (findings folded). Owner authorized the full delivery cycle (including the stage commit).
Unrelated working-tree docs (`docs/design/session-branch-worktrees.md` and its existing
`docs/design/README.md` hunk) were left untouched and excluded.

## What shipped

- **Shared catalogs and translation core.** `src/shared/i18n/locales/{en,ru}/*.json` (18 domain
  slices) are assembled into `src/shared/i18n/messages/{en,ru}.ts`; `locale.ts`, `plural.ts`,
  `preferences.ts`, and `fonts.ts` hold locale/font metadata, explicit `selected -> configured
  fallback (deduped) -> raw key` chains, and `Intl.PluralRules`-backed Russian CLDR plural mapping.
  The Node translator `src/i18n/server.ts` implements nested lookup, named interpolation, plural
  selection, `{'@'}` literal-escape parity, HTML/script escaping helpers, and locale-aware
  date/number/relative formatting without a Vue runtime dependency.
- **Global Interface settings.** `ui.locale`, `ui.fallback_locale`, `ui.font_interface`,
  `ui.font_code`, and `ui.code_ligatures` are registry definitions (`scopes: ["global"]`, defaults
  `en`/`en`/`current`/`current`/`false`), strictly enforced in `SettingsService`, exposed through
  `uiPreferences()`/`effective.ui`, excluded from `launchEffectiveSettings` (no restart/launch-hash
  change), and human-only to the master (`ui.` prefix in `src/master/tools.ts`). A global-only
  **Interface** rail section (`SettingsInterfaceSection.vue`) edits them through `/api/settings`
  and performs a full document reload so boot, server props/chrome, `<html lang dir>`, and client
  messages share one locale. The new controls use the shared `TargetSelector` options mode; no
  native `<select>` remains in `ui/`.
- **Client i18n.** `ui/i18n/index.ts` configures Vue I18n 11 (`legacy: false`), explicit
  fallback-locale arrays (empty when same as primary), Russian message lazy-loading before mount,
  missing-key warnings, `datetimeFormats`/`numberFormats`, and `DefineLocaleMessage` types from the
  English catalog. `ui/main.ts` validates boot locale/fallback, awaits the catalog, and keeps a
  tiny en/ru runtime fallback for pre-mount/catalog failures. All pages, dialogs, shell/sidebar,
  settings, skills, handoffs, SSH, app/project views, chat/composer/prompts/context, terminal, and
  pure helpers (`status.ts`, `format.ts`, `git-types.ts`, `settings-view.ts`, `memory-chart.ts`,
  chat modules, standalone `assets/chat-core.js`/`markdown.js`/`chat-commands.js` with injected
  translators) render localized copy, accessible names, placeholders, relative dates, and numbers.
  Formatting helpers use `Intl.DateTimeFormat`/`RelativeTimeFormat`/`NumberFormat` instead of
  manual English suffixes or `en-GB`.
- **Server-rendered WebUI.** SPA/login documents carry `lang`, `dir`, `Content-Language`, boot
  locale/fallback, and `data-ui-font`/`data-code-font`/`data-code-ligatures` before first paint.
  Route chrome, all `/api/ui/*` props (settings, app, project, projects, overview, handoffs, ssh,
  skills, chat, terminal), notices, and `handleUiApi`/`handleAppUiApi` responses resolve the
  effective global locale once per request and thread `locale`/`fallbackLocale` to every builder.
  Static error/IDE-startup/preview pages accept keys/params and locale/fallback, escape HTML, and
  set `lang`/`dir`/`Content-Language`; standalone pages keep self-contained system stacks.
  Server-authored API errors and redirect notices in the handler/errors/server/settings/handoff/
  deletion/images/git/ssh/skills/skill-sources/chat/process/memory/prompts/commands/terminal/
  context/media/previews/model-catalog/ui-api/ui-version/deploy modules translate through the
  shared catalog while preserving JSON shapes, statuses, codes, headers, and exact English
  defaults. Raw upstream/service `error.message` pass-through remains verbatim. `check:i18n` was
  added to the repository gate list and CI workflow.
- **Telegram.** `notifications.telegram.locale` (`en|ru`, default `en`, hierarchical/clearable)
  is independent from `ui.locale`; the router/format/host-memory code renders product wrappers,
  headings, link labels, expiry, host-memory labels, and the CLI/UI test message with the
  effective Telegram locale and global fallback. Payload data stays verbatim and formatting occurs
  at enqueue time (existing outbox chunks are not rewritten). Settings notifications include the
  Telegram-language selector.
- **Self-hosted Fira Code.** `assets/vendor/firacode/5.3.1/` contains five variable `.woff2`
  subsets (Latin, Latin-ext, Cyrillic, Cyrillic-ext, symbols2), `LICENSE` (SIL OFL-1.1),
  `VERSION`, and `SHA256SUMS`. The handler allowlists the font paths and serves exact bytes as
  `font/woff2` with immutable caching; `HttpResponse.bodyBytes`/`writeHttpResponse` are
  binary-safe. `styles.css` defines the font with `font-display: optional`, adds `--font-code`
  (default `--font-mono`), interface `system-ui`, and ligature on/off selectors; code surfaces
  (Markdown code, diffs/tool output/logs, skill source/preview, command previews, terminal) use
  `--font-code`, while metadata `.mono` keeps `--font-mono`. `THIRD_PARTY_NOTICES.md` and
  `DESIGN.md` were updated; no CDN/network request is introduced.
- **Guardrail/tests.** `scripts/check-i18n.mjs` validates en/ru key parity, non-empty values, no
  `<`, plural form counts/placeholders, and SFC raw text/attributes; `scripts/i18n-allowlist.json`
  keeps zero file allowlists and only non-UI literals (brand `hanse`, scope letters, SSH example
  placeholders). Tests cover server/client plural and fallback behavior, settings defaults/scope
  validation/launch hash/Telegram locale, document lang/dir/font attributes, static/IDE pages,
  Telegram wrappers/links, font bytes/CSS selectors, settings UI, and Russian rendering/API chrome.
  Russian catalog and UI copy are complete; no deferred `ru` flag.

## Deviations from the original plan

- Catalogs are 18 domain JSON slices assembled into `messages/{en,ru}.ts` instead of one monolithic
  `en.json`/`ru.json`; documentation and imports reflect the implemented layout.
- Fira Code uses `font-display: optional` instead of `swap` to avoid a late swap/FOUT and layout
  shift; design/plan/DESIGN.md were synchronized.
- `@intlify/unplugin-vue-i18n` is configured in `vite.config.ts` only; Vitest intentionally keeps
  raw JSON imports so server-translator tests do not receive precompiled functions. Vite build
  compiles/strict-validates the catalogs.
- The i18n allowlist uses exact non-UI literals rather than file-level skips; no source file is
  allowlisted.

## Verification evidence

- `npm run check:i18n` green (18 slices, 0 allowlisted files, 9 non-UI literals).
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`, and `npm run lint` green.
- Targeted i18n/settings/HTTP/skills/chat/media/deploy/UI suites green. The isolated
  `model-catalog-http` timeout and full-UI `chat-composer` timeout under parallel load both passed
  on isolated rerun (9/9).
- Full UI suite: 115 files / 1,006 tests; 1,005 passed in the parallel run and one load-timeout in
  `test/ui/chat-composer.test.ts` passed on isolated rerun (9/9), so all 1,006 tests pass.
- Full server suite: 233 files / 3,910 tests (3,906 executed + 4 skipped); 3,904 passed and two
  load-sensitive tests (`test/chat-stage-b.test.ts` hook timeout and
  `test/permission-policy.test.ts` policy verification timeout) failed under parallel load. Both
  files passed on isolated rerun (52/52), so all 3,906 executed tests pass with 4 skipped. The
  `settings-props` suite includes Russian API props/chrome boot coverage.
- `npm run build` and `npm run check:ui` green (Vite catalogs compile with `strictMessage`; built
  chat chunk 84,604 B gzip within budget; frame build wrote 2,447,539 B gzip);
  `npm run check:sensitive` green.
- Targeted `e2e/spa-settings.spec.ts` passed 7/7 including the new interface language/code-font
  full-reload test. Full `npx playwright test`: 167 passed, 1 skipped (12.7 minutes, fresh fixture
  server). A prior shell-timeout run had two load-sensitive failures (tests 49/84); both passed on
  isolated reruns before the complete full-suite pass.
