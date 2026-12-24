# Design 0058 - Multilingual WebUI and global language setting

Status: **implemented and verified (2026-12-24)**. Owner decisions from 2026-12-24 are recorded in
§7 (Telegram included in stage 1 with a separate language setting; default always `en` plus
configurable fallback `selected -> fallback -> raw key/placeholder`; Russian shipped immediately;
API error strategy chosen in §7; separate Interface settings section including font preferences
with optional self-hosted Fira Code ligatures). Design review (`oracle`): PASS WITH FIXES; plan
review (`momus`): OKAY WITH FIXES; findings folded. Implementation record:
[`docs/journal/0077-multilingual-webui.md`](../journal/0077-multilingual-webui.md). Plan:
[`docs/plans/0063-multilingual-webui.md`](../plans/0063-multilingual-webui.md).
Local skill draft: [`.opencode/skills/webui-i18n/SKILL.md`](../../.opencode/skills/webui-i18n/SKILL.md).

Scope: add a global UI language setting (English default, Russian shipped in the same stage) with
a configurable fallback language and raw-key final fallback; make every user-visible WebUI string
across all routes, dialogs, toasts, empty/loading/error states, accessibility names, titles,
placeholders, and server-rendered WebUI documents render in the selected language; localize
Telegram notification bodies/links under a separate Telegram language setting; add an Interface
settings section with language/fallback and font preferences (current UI font preserved by
default, current code font preserved by default, optional self-hosted Fira Code for code surfaces
with optional ligatures).

Out of scope in this stage: per-project/application or per-user locale; languages beyond `en`/`ru`;
RTL layout work (keep `dir` plumbing only); translating user/agent content, skill bundles, git or
message data, IDs, paths, commands, logs, or raw upstream errors; general CLI output (except the
Telegram test notification), agent prompts, and the separate IDE/code-server extension UI.

## 1. Context

- The WebUI is a Vue 3 + Vite SPA under `ui/` (`ui/router.ts`, `ui/App.vue`) with a Node coordinator
  serving the static SPA document, boot JSON, and `/api/ui/*` page props (`src/http/spa.ts`,
  `src/http/ui.ts`, `src/http/props/*.ts`). There is no SSR/legacy renderer in the product path.
- All product copy is currently hardcoded English: roughly 2,200+ string sites in `ui/` alone
  (pages, shared controls, chat components, pure helpers), plus server-authored labels/statuses/
  empty states/notices/errors in `src/http/`, static HTML/error/IDE-startup/preview pages, route
  titles and breadcrumbs, and shared browser helpers `assets/chat-core.js` and `assets/markdown.js`.
- The existing hierarchical settings store already supports a new key without a database migration:
  `settings` rows are `(scope, project_id, app_key, key, value_json)`; definitions live in
  `src/settings/registry.ts`, resolution/writes in `src/settings/service.ts`, and the settings
  console in `ui/pages/SettingsPage.vue` + `ui/components/Settings*.vue`.
- `docs/current-state.md` and `DESIGN.md` pin the UI surface, design tokens, and gates; the plan must
  preserve the English default and existing English output/tests while adding Russian.

## 2. Requirements and acceptance criteria

| ID | Requirement | Acceptance |
| --- | --- | --- |
| R1 | Global language setting | Global **Interface** settings section exposes the language selector with English and Russian; value persists in global setting `ui.locale`; default is always English; project/app scopes cannot set it. |
| R2 | All WebUI screens localized | Every route (`/`, `/projects`, `/projects/:id`, `/projects/:id/apps/:app`, `/settings`, project/app settings, `/skills` variants, `/skills/:id`, `/handoffs`, `/ssh`, `/chat`, `/terminal`, `/login`, not-found/error surfaces) renders product UI, dialogs, toasts, empty/loading/error copy, accessible names, titles, placeholders, dates/numbers/plurals in the selected locale. |
| R3 | Server-rendered WebUI copy localized | Boot/document shell, login document, route titles/breadcrumbs, page props labels/statuses/empty states/warnings, redirect notices, server-authored API errors shown by WebUI, static 500/503/404 pages, IDE startup page, and preview 404/unavailable pages use the selected locale (fallback chain below). |
| R4 | Shared, validated catalog | One shared catalog source (`src/shared/i18n/locales/{en,ru}/*.json` slices assembled in `messages/{en,ru}.ts`) is used by server and client; English is the schema/source of truth; Russian has full key coverage in the same stage; placeholders and plural forms validate in CI. |
| R5 | Correct Russian grammar and formatting | Russian plurals use `Intl.PluralRules`/CLDR rules (`one`/`few`/`many`/`other`), not the simplified Vue docs rule; dates, times, relative time, numbers, bytes, lists use locale-aware formatting; no hardcoded `en-GB`/manual plural/unit concatenation. |
| R6 | Untranslated data stays untouched | Project/app/skill names, agent/user content, skill bodies, command/git/path/log data, external tool output, IDs, Telegram answers/summaries/questions, and unknown upstream error details remain verbatim. No translation is applied to Markdown/source content. |
| R7 | Safe rendering | Translated strings are escaped when inserted into server HTML and Telegram Markdown wrappers; Vue templates use text/interpolation (`t()`), never `v-html`; messages contain no HTML; `@intlify/unplugin-vue-i18n` `strictMessage` remains enabled; no translation of user content. |
| R8 | Locale changes apply consistently | Changing language writes the global setting, then reloads the app so boot, server props/chrome, `<html lang dir>`, and client messages are all in one language; no agent restart/launch-hash change; no stale-language flash. |
| R9 | Configurable fallback, raw last resort | Global fallback-language setting (default `en`, supported locales) yields `selected -> fallback` (deduped/validated) -> raw message key/placeholder marker if a key is missing; missing keys are logged/telemetry-reported and gated by catalog tests so they cannot ship silently. |
| R10 | Accessibility | `<html lang>` and `dir` match the selected locale; route title announcements and accessible names/ARIA labels are localized; mixed-language user/agent content is isolated where practical (`lang`/`dir`/`bdi`). |
| R11 | Telegram notifications localized | Telegram notification bodies, headings, link-button labels, host-memory alerts, and the Telegram test message are localized using a separate Telegram language setting (`notifications.telegram.locale`, default `en`, same fallback chain); summaries, answers, questions, options, commands, host names, and other payload data stay verbatim; changes affect newly enqueued notifications. |
| R12 | Interface font preferences | Same global Interface section exposes interface-font and code-font selectors. Defaults preserve current fonts (current system UI stack and current mono stack). Code font can switch to self-hosted Fira Code (OFL-1.1, bundled locally, no CDN) with an optional ligatures toggle (default off); code surfaces (Markdown code blocks, diffs/tool output, terminal font, skill source/preview code, logs/command previews) use the code token while metadata `.mono` (IDs/counts/timestamps) keeps `--font-mono`. Font choices persist globally, apply from the first paint, and keep current fonts when unset. |

## 3. Best-practice research summary

### 3.1 Locale source of truth and negotiation

- Store a single canonical BCP 47 locale tag server-side (`ui.locale`). Default is always `en`;
  browser `Accept-Language`/`navigator.language` never overrides an unset setting or an explicit
  choice. Validate every input against the supported set; never trust arbitrary query/cookie
  values. Vue I18n documents that a locale from a request must be checked against the application
  locales before setting, and that BCP 47 tags matter (`pt_BR` does not fall back like `pt-BR`).
- Add a configurable `ui.fallback_locale` (default `en`, supported locales). Resolution is
  `selected locale -> configured fallback (unless same as selected) -> raw key/placeholder`. The
  final raw step makes a lost phrase visible during testing instead of showing a blank string;
  missing keys/placeholders must additionally be logged (dev warning/runtime telemetry) and blocked
  by catalog/unit/E2E tests. Do not silently chain to `en` when the user configured a different
  fallback: the chain is explicit and deduped. For Vue I18n, pass `fallbackLocale: fallback ===
  locale ? false : [fallback]` (or equivalent) so it does not add an implicit third locale; the
  template `t()`/server translator final raw key behavior is tested explicitly.
- The selected global setting is authoritative for all WebUI requests and responses. Do not let
  browser `Accept-Language` override an explicit setting on every request; `Content-Language` on
  HTML documents and payloads should reflect the actual locale; cacheable documents must be
  locale-aware/invalidated on change.
- Keep `lang`/`dir` synchronized on the document root. WCAG 3.1.1 requires programmatically
  determinable page language; WCAG 3.1.2 applies to language changes inside content. Set `dir` from
  locale metadata now (both `en` and `ru` are `ltr`; future RTL locales remain possible).
- For a future multi-user deployment, separate an **instance default locale** from a per-user
  preference. This stage's single global setting is an explicit single-user/single-deployment
  choice.

References: Vue I18n fallback guidance (https://vue-i18n.intlify.dev/guide/essentials/fallback.html);
W3C language tags (https://www.w3.org/International/articles/language-tags/); W3C
Accept-Language/locale guidance (https://www.w3.org/International/questions/qa-accept-lang-locales);
WCAG 3.1.1 (https://www.w3.org/WAI/WCAG22/Understanding/language-of-page.html), WCAG 3.1.2
(https://www.w3.org/WAI/WCAG22/Understanding/language-of-parts.html).

### 3.2 Library and message format

- Recommended: **`vue-i18n` v11 (currently `^11.5.3`) Composition API** (`legacy: false`,
  `useI18n()`, global composer for non-component code), with **`@intlify/unplugin-vue-i18n`** for
  Vite catalog precompilation and runtime-only production bundle. Add as a client devDependency
  alongside Vue/Vue Router/Pinia/Vue Query; update `THIRD_PARTY_NOTICES.md` client bundle list.
- Use JSON catalogs and Vue I18n message syntax: named interpolation `{name}` and plural branches
  with `|`; do not mix ICU MessageFormat syntax into Vue I18n catalogs. For Russian pluralization,
  pass a custom `pluralRules` implementation for Composition API; the Vue docs' simplified Slavic
  rule is **not** fully CLDR-correct for `111`–`114` and other `%100` teens, so implement with
  `Intl.PluralRules` (see §3.4).
- Server/client parity: use the **same JSON catalogs** on both sides. Client uses Vue I18n; server
  uses a small pure translator over the same catalog (named interpolation + plural branches using
  the same `Intl.PluralRules` index mapping). Keep server-only features out of catalogs (no linked
  messages/tags on server-used keys); add a parity test that checks placeholders/plural forms/key
  sets and compares server vs Vue I18n output for representative keys/plural counts.
- Alternatives considered:
  - **Petite Vue I18n**: smaller (~5.5 KB vs ~10 KB runtime), but omits `n`/`d`/`te`/message
    components/rich features; unsuitable for the formatting and plural requirements here.
  - **i18next**: mature namespace/plural architecture but an extra framework layer in a Vue app;
    Vue I18n is first-party and simpler for two locales.
  - **FormatJS/ICU (`intl-messageformat`)**: ideal if ICU `select`/rich grammar is a hard
    requirement; integrating into Vue via custom compiler is possible but not necessary for `en`/
    `ru` now. Adopt sentence-level messages now so a later ICU migration is mechanical.
  - **Fluent**: strong asymmetric grammar support, smaller Vue ecosystem; keep as a follow-up only
    if Russian review shows grammar/gender variants that native Vue I18n syntax cannot express well.
  - **Custom i18n runtime**: avoid; reimplementing fallback, plural rules, number/date formats,
    lazy loading, and lint/tooling is more risk than value.

References: Vue I18n v11 docs (https://vue-i18n.intlify.dev/), Composition API
(https://vue-i18n.intlify.dev/guide/advanced/composition), pluralization
(https://vue-i18n.intlify.dev/guide/essentials/pluralization), optimization/Vite
(https://vue-i18n.intlify.dev/guide/advanced/optimization), TypeScript support
(https://vue-i18n.intlify.dev/guide/advanced/typescript), runtime bundle sizes
(https://vue-i18n.intlify.dev/guide/advanced/lite.html), unplugin
(https://github.com/intlify/bundle-tools/tree/main/packages/unplugin-vue-i18n), FormatJS best
practices (https://formatjs.github.io/docs/guides/best-practices/), FormatJS ICU syntax
(https://formatjs.github.io/docs/core-concepts/icu-syntax/), Microsoft localizability guidance
(https://learn.microsoft.com/en-us/windows/apps/design/globalizing/prepare-your-app-for-localization),
Google translation style (https://developers.google.com/style/translation).

### 3.3 Catalog design and key rules

- **English is the schema/source of truth**; every key exists in `en` and `ru`. Use semantic nested
  keys by domain/screen, not English text as keys and not component-filename keys. Example domains:
  `common.*`, `route.*`, `nav.*`, `status.*`, `notices.*`, `errors.*`, `overview.*`, `projects.*`,
  `project.*`, `app.*`, `settings.*`, `skills.*`, `handoffs.*`, `ssh.*`, `chat.*`, `terminal.*`,
  `login.*`, `static.*`. Shared labels live in `common`/`status`; avoid cross-context English reuse.
- **One complete sentence per key.** Never concatenate translated fragments or stitch sentences
  around dynamic names. Named placeholders only (`{name}`, `{count}`, `{app}`), never positional
  concatenation; punctuation belongs to the full translated sentence. Use component interpolation or
  slots for links/emphasis instead of HTML inside messages.
- **Plurals/selects only for grammar.** Do not store UI states or error codes as `select` branches;
  use separate keys per state/code. For Russian, provide 4 CLDR forms in order
  `one | few | many | other`; for English use the normal `one | other` (or explicit forms where a
  count has special wording). Test `0, 1, 2, 5, 21, 111, 1.5` in unit tests.
- **Do not localize data.** User/agent messages, app/project/skill names and bodies, git branches/
  commits/paths, command arguments, IDs, file names, model/provider IDs, tool protocol names, and
  raw upstream error strings stay verbatim. Product wrappers around them are localized; unknown
  technical details may be shown as raw data/details after a localized wrapper.
- **Translator context:** descriptions/comments in catalog source are not required for this
  repository's JSON shape, but keep keys and grouping context-rich; maintain a small glossary for
  Hanse terms in `docs/` (project, application, agent, handoff, skill, scope, settings, provider,
  etc.) and have the owner review Russian terminology before enabling the locale.
- **Style:** concise, consistent, sentence case; avoid idioms/slang; keep brand/product/technical
  identifiers untranslated; use Russian typographic conventions (ё where standard, «ёлочки» quotes,
  non-breaking spacing where practical) consistently. Native language names in the selector
  (`English`, `Русский`) are not translated.

### 3.4 Russian pluralization (must be CLDR-correct)

`Intl.PluralRules('ru')` returns `one`, `few`, `many`, `other` (no `zero` category):

| Count | Category | Example |
| ---: | --- | --- |
| 0 | many | `0 проектов` |
| 1 | one | `1 проект` |
| 2 | few | `2 проекта` |
| 5 | many | `5 проектов` |
| 11 | many | `11 проектов` |
| 21 | one | `21 проект` |
| 22 | few | `22 проекта` |
| 25 | many | `25 проектов` |
| 101 | one | `101 проект` |
| 111 | many | `111 проектов` |
| 112 | many | `112 проектов` |
| 1.5 | other | `1,5 проекта` |

- Use `Intl.PluralRules` to map category to the Vue I18n choice index (`one→0, few→1, many→2,
  other→3`; clamp to `choicesLength - 1` for English 2-form messages). Do **not** copy the simplified
  Vue docs custom rule (`choice > 10 && choice < 20` fails for 111/112/...); add explicit unit tests
  for those values. Official Russian example messages in Vue docs use a `0` slot, but CLDR puts `0`
  in `many`; use CLDR ordering and branch UI-only "no items" wording separately if desired.
- For fractional counts/units, `other` is used; ensure catalogs and tests cover the intended form.
- Do not hand-write plural suffixes (`+ "s"`, `count === 1 ? ... : ...`) in components or helpers;
  use `t(key, { count }, count)` / shared server translator.

Refs: CLDR plural rules (https://www.unicode.org/cldr/charts/latest/supplemental/language_plural_rules.html),
CLDR JSON (https://raw.githubusercontent.com/unicode-org/cldr-json/main/cldr-json/cldr-core/supplemental/plurals.json),
MDN `Intl.PluralRules` (https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules).

### 3.5 Dates, numbers, relative time, lists

- Use `Intl.DateTimeFormat` (or Vue I18n `d()` with locale `datetimeFormats`) for dates/times; use
  `Intl.NumberFormat` (or `n()`) for counts, numbers, bytes/units, percentages; use
  `Intl.RelativeTimeFormat`/`Intl.ListFormat` where applicable. Replace hardcoded `en-GB`, manual
  `min ago`/`yesterday`/`days ago`, `formatElapsed` units, and hand-built byte/plural text in
  `ui/format.ts`, `ui/memory-chart.ts`, `ui/chat/notice-groups.ts`, `ui/pages/SshPage.vue`,
  `ui/composables/useAppGit.ts`, `ui/composables/useAgentProcess.ts`, `assets/chat-core.js`
  (`formatByteCount`, `formatAttachmentSize`), etc.
- Keep date/time formatting on the side that owns the raw value. For server-rendered props, pass
  ISO timestamps where possible and format in the component; where a server prop historically
  contains a preformatted time string, either change the prop to an ISO/structured value or use
  the shared locale-aware server formatter consistently. Pin timezone in tests; decide/display
  server-vs-browser timezone behavior explicitly (existing server formatting uses the coordinator
  timezone).
- Currency/units are not inferred from language: pass the actual currency/unit code; locale only
  controls formatting. Use major units for currency and fractions for percentages (Intl semantics).

Refs: Vue I18n number/datetime guides (https://vue-i18n.intlify.dev/guide/essentials/number.html,
https://vue-i18n.intlify.dev/guide/essentials/datetime.html); MDN `Intl.NumberFormat`/`Intl.DateTimeFormat`
(https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat,
https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat);
W3C number/date formatting guidance (https://www.w3.org/International/questions/qa-number-format,
https://www.w3.org/International/questions/qa-date-format).

### 3.6 Client vs server translation boundary

- **Client-owned strings** (Vue templates/setup, accessibility labels, empty/loading states, client
  error mappings, form validation generated in components, client formatting): `vue-i18n` `t`/`d`/
  `n`, using the shared catalog.
- **Server-owned WebUI strings** (boot/document shell, route chrome/titles/breadcrumbs, page props
  labels/hints/statuses/empty states/warnings, redirect notice text, server-authored API error
  messages displayed in WebUI, static HTML error/503/login docs, IDE startup/preview pages): server
  translator over the same catalog, resolved from the global setting per request. Server props stay
  view-model strings for now (the current architecture already emits presentation strings); this
  avoids rewriting hundreds of prop fields/contracts in the first i18n stage. New/refactored
  contracts should prefer semantic codes + params, keeping human text as a fallback. Unknown/raw
  upstream errors remain raw data.
- **No English-only UI helpers left**: `ui/status.ts`, `ui/format.ts`, `ui/git-types.ts`,
  `ui/chat/*`, `assets/chat-core.js`, `assets/markdown.js`, and server `src/http/ui.ts`/`props/*`
  contain UI copy in non-SFC modules; convert them to key maps/functions taking `t`/locale or
  injected callbacks. Standalone assets (`assets/chat-core.js`, `assets/markdown.js`) must keep
  working without relative source imports because they are also served directly from `/assets/`;
  pass translator/formatter callbacks/options from Vue components and keep English defaults only
  for standalone/test callers until all callers pass the translator.
- **Escaping/security:** Treat catalog content as trusted code-owned data but still escape it when
  interpolating into server HTML/attribute contexts; escape user data separately. Vue I18n messages
  must not contain HTML (strictMessage true); do not use `v-html` for translations. Existing
  `SafeMarkdown`/`MarkdownBlock` keep text-only DOM rendering.
- **Error shape:** Existing API errors are `{error: string}` and UI displays `ApiError.message`.
  Keep the shape compatible (English default unchanged) while adding localized `error` text from
  the shared server translator for server-authored messages; add stable `code`/`params` fields where
  clients need language-independent branching (auth/cross-site, validation, state conflicts,
  lifecycle errors, etc.) without removing the legacy message. Do not parse translated prose.

### 3.7 Testing and guardrails

- **Catalog gate (`npm run check:i18n`)**:
  - parse catalogs; assert identical key sets across `en`/`ru`; non-empty strings; no duplicate keys;
  - assert placeholder sets match per key; for plural keys, validate form counts and placeholders
    (ru 4 forms, en 2 unless explicitly documented);
  - compile/validate message syntax via Vue I18n compiler during build/tests;
  - scan Vue SFC templates (and a maintained allowlist for non-UI literals) for raw UI text and
    unlocalized text-bearing attributes; run as a ratchet from Phase 0, empty allowlist by final
    phase. Prefer a small `scripts/check-i18n.mjs` using `@vue/compiler-sfc` over adding a second
    linter stack to a Biome-only repo; if maintainers prefer the official
    `@intlify/eslint-plugin-vue-i18n`, treat it as an alternate implementation of the same gate.
- **Fallback-chain tests**: explicitly test `ru -> en -> raw` (and `en -> ru -> raw`/same-locale
  cases), missing key in primary only, missing in primary+fallback (raw key/placeholder visible and
  telemetry/dev warning fired), and invalid/missing stored setting falling back to `en`/default
  fallback. Also verify no implicit third locale bypasses the configured fallback.
- **Unit tests**: install the i18n plugin in UI test mount helpers; add a shared `en` fixture/test
  helper; assert English output remains unchanged where tests pin copy; add Russian tests for
  plural rules, formatting, server translator, setting validation, boot locale, static pages, and
  route/chrome keys. Add a server-vs-client catalog parity test. Cover Telegram formatter/link
  labels/separate locale + fallback, and font preference validation/application (`data-*`/tokens).
- **E2E**: default English flows stay green; add a language-switch spec (global settings → Russian →
  reload), assert `html[lang="ru"]`, `dir="ltr"`, Russian copy on every route/dialog/toast/empty
  state/error/static page, persistence across reload/new browser context (server setting), and
  fallback-to-English/raw behavior as configured. Use semantic selectors/roles; avoid new
  copy-specific selectors where possible. Include visual layout check for longer Russian text at
  narrow/mobile widths (e.g. Playwright screenshot review or existing visual QA harness). Add
  font-preference checks (current default unchanged; Fira Code selected loads only then, code
  surfaces switch, ligatures toggle changes `font-feature-settings`, no CLS/first-paint flash).
- **Accessibility checks**: `lang`/`dir` updates, localized aria-labels/titles, screen-reader route
  announcements, focus-visible and keyboard paths unaffected; no emoji/icons replacing text.

### 3.8 Telegram notification localization

- Telegram bodies are formatted **server-side at enqueue time** (`src/notifications/telegram/
  format.ts`, `formatTelegramMessage`, `formatNotificationBody`, `buildTelegramLink`;
  `src/notifications/host-memory.ts`, `src/notifications/router.ts`). Add a separate language
  setting `notifications.telegram.locale` (default `en`, supported locales, hierarchical like the
  existing notification settings, with the same `selected -> fallback -> raw` chain). The message
  renderer takes an explicit locale (and fallback) so tests and callers do not read global state.
- Translate only product-generated wrappers/headings/status phrases/link-button labels/expiry
  labels/host-memory labels and the Telegram test message; leave project/app/session names,
  summaries, question text/options, command previews, tool names, answers, host names, and user
  content verbatim. Keep Telegram Markdown wrappers (`**...**`, lists, links) around translated
  text; escape/parametrize data where needed; preserve existing 4096/32768 budgets, chunking, and
  rich/plain fallback behavior.
- Because outbox rows store formatted chunks, changing the Telegram language applies to newly
  enqueued notifications; already queued/sent chunks are not retroactively rewritten. Document
  this behavior and test it. Telegram test message sent by the CLI uses the resolved global
  Telegram locale/fallback (or default `en`).
- The UI language selector and Telegram language selector are separate; Telegram does not silently
  follow the UI language unless the user sets it to the same value.

### 3.9 Self-hosted code font and typography preferences

- Preserve current fonts by default (`--font-sans`, `--font-mono`, display stack). Do not add
  external font/CDN requests; the repo's offline/LAN constraint remains. Self-host a pinned Fira
  Code `.woff2` (SIL Open Font License 1.1; Cyrillic/Greek/Latin subsets available) under
  `assets/vendor/firacode/` with `LICENSE`, `VERSION`, `SHA256SUMS`, add the allowlist entries and
  `THIRD_PARTY_NOTICES.md` entry, and serve it from the coordinator like the existing vendored
  Prism/xterm assets. Declare `@font-face` with `font-display: optional` (avoids a late swap/FOUT and layout
  shift); browsers fetch it only when the selected code font uses it, so default sessions do not
  download Fira Code.
- Separate tokens: keep `--font-mono` for metadata (IDs, paths, timestamps, counts, mono badges)
  and introduce `--font-code` (default `var(--font-mono)`) for code/text blocks and code-like
  surfaces: Markdown fenced/inline code, diff/tool output and log/previews, skill source editor/
  preview code, terminal font family, command previews. Interface font preference swaps
  `--font-sans` (current stack default; OS-native `system-ui` alternative, no new assets); display
  serif remains the identity token. Add root data attributes (`data-ui-font`, `data-code-font`,
  `data-code-ligatures`) rendered from global settings in the SPA/login document shell so the choice
  applies before first paint; standalone static error/IDE-startup/preview pages keep their
  self-contained system stacks; no localStorage source of truth.
- Ligatures are opt-in (default off). With Fira Code selected, off sets
  `font-variant-ligatures: none; font-feature-settings: "liga" 0, "calt" 0` on code surfaces; on
  sets contextual/common ligatures (`"liga" 1, "calt" 1`). For the current system mono font,
  leave existing behavior untouched unless the toggle is explicitly supported/tested. Terminal
  (xterm) uses the selected code font family; verify/document that the xterm renderer may not draw
  OpenType ligatures, so ligature guarantees apply to HTML code surfaces.
- Update `DESIGN.md` typography/tokens and accepted-debt rows before CSS changes; the existing
  "no webfonts" rule is narrowed to "no external/CDN webfonts; local Fira Code exception for code
  surfaces". Russian/Cyrillic coverage must be checked for both current and Fira Code stacks;
  preserve contrast, focus, line-height, tabular-nums, and mobile layouts. Visual QA at narrow and
  desktop widths is required for both fonts and ligature states.

## 4. Architecture
### 4.1 Shared locale/font module and catalogs

New shared pure files (no `node:*`, importable by server and client):

- `src/shared/i18n/locale.ts` — `SUPPORTED_LOCALES = ["en", "ru"] as const`,
  `DEFAULT_UI_LOCALE = "en"`, `UiLocale`, `isUiLocale(value)`, `localeLabel(locale)` (native names),
  `localeDir(locale): "ltr" | "rtl"` (both LTR now; RTL-ready), and fallback chain helper
  (`localeChain(selected, fallback)` dedupes/validates `[selected, fallback]`).
- `src/shared/i18n/plural.ts` — `pluralIndex(locale, choice, choicesLength)` backed by
  `Intl.PluralRules` (CLDR mapping; tested for `ru` values and `en` two-form fallback); export the
  Vue I18n `pluralRules` map/function built from it.
- `src/shared/i18n/locales/en/*.json`, `ru/*.json` — nested message catalog slices
  (`common`, `route`, `settings`, `chat`, etc.); no HTML; named placeholders; Vue I18n plural
  branches (`one | few | many | other` for ru); assembled into `src/shared/i18n/messages/{en,ru}.ts`.
  Russian ships full in the same stage as English keys (no deferred/empty ru values).
- `src/shared/fonts.ts` — `INTERFACE_FONTS` (`current` default, `system-ui`), `CODE_FONTS`
  (`current` default, `fira-code`), `DEFAULT_INTERFACE_FONT`, `DEFAULT_CODE_FONT`,
  `DEFAULT_CODE_LIGATURES = false`, validation helpers; labels live in the catalog while stable font
  ids/tokens live in shared metadata.
- `src/i18n/server.ts` (Node-only) — imports both JSON catalogs (with NodeNext-compatible JSON import
  attributes + `resolveJsonModule`), implements `t(locale, key, params?, count?, fallback?)`,
  nested lookup, explicit fallback chain (`selected -> configured fallback -> raw key`, no implicit
  extra locale), `|` plural selection via shared `pluralIndex`, named interpolation, and HTML
  escaping helpers for static documents; exposes `serverLocale(deps)`/`serverFallbackLocale(deps)`
  and `serverNotificationLocale(deps, target)` (Telegram setting). No Vue/runtime dependency.
- Client `ui/i18n/index.ts` — `createI18n({ legacy: false, locale: DEFAULT_UI_LOCALE,
  fallbackLocale: ... from boot/config, messages: { en }, pluralRules: { ru: ... },
  datetimeFormats: {...}, numberFormats: {...} })`; lazy-load compiled `ru` messages via dynamic
  import and `i18n.global.setLocaleMessage("ru", messages)` before mounting; explicit
  `fallbackLocale` from boot (array of configured fallback unless same) and missing-key
  logging/telemetry; expose `applyUiLocale(locale, fallback)` and `uiI18n` singleton for
  non-component modules; configure TypeScript `DefineLocaleMessage` from `enMessages`. Vite
  `VueI18nPlugin({ include: resolve(repoRoot, "src/shared/i18n/locales/**") })` in
  `vite.config.ts` (vitest keeps raw JSON imports so server-translator tests do not get
  precompiled functions); add `resolveJsonModule`/shared includes to `tsconfig.json` and
  `tsconfig.ui.json`.
- Do not add SFC `<i18n>` blocks (type safety/format constraints and one shared catalog are enough).

### 4.2 Global settings: language, fallback, fonts, Telegram language

- Registry definitions (`src/settings/registry.ts`):
  - `ui.locale`: `key: "ui.locale"`, schema `z.enum(SUPPORTED_LOCALES)`,
    `merge: "replace"`, `clearable: false`, `defaultValue: DEFAULT_UI_LOCALE`,
    `scopes: ["global"]`.
  - `ui.fallback_locale`: `key: "ui.fallback_locale"`, same enum/default `en`,
    `merge: "replace"`, `clearable: false`, `scopes: ["global"]`; fallback chain dedupes if equal to
    `ui.locale`.
  - `ui.font_interface`: schema enum `INTERFACE_FONTS`, default `current`, `scopes: ["global"]`,
    `clearable: false`.
  - `ui.font_code`: schema enum `CODE_FONTS`, default `current`, `scopes: ["global"]`,
    `clearable: false`.
  - `ui.code_ligatures`: `z.boolean()`, default `false`, `scopes: ["global"]`, `clearable: false`
    (effective only with `fira-code`; value still stored so switching back remembers it).
  - `notifications.telegram.locale`: schema `z.enum(SUPPORTED_LOCALES)`, default `en`,
    `merge: "replace"`, `clearable: true`, normal notification scopes (global/project/app,
    hierarchical like `notifications.mode`/Telegram toggles); effective null resolves to default
    `en`. Keep it in the Notifications settings section, separate from Interface.
- Types (`src/settings/types.ts`): add keys to `SettingsKey`; add `ui: { locale, fallbackLocale,
  fontInterface, fontCode, codeLigatures }` to `EffectiveSettings` and resolved assembly; add
  `notifications.telegram.locale` to the notifications group. Keep the whole `ui` group out of
  `launchEffectiveSettings` (`src/settings/service.ts`) so language/fallback/font changes never mark
  agents for restart or enter launch hashing. Telegram locale remains notification config (already
  outside launch hash).
- Service enforcement (`src/settings/service.ts`): reject `set`/`clear`/`inherit` at non-global scope
  for `scopes: ["global"]` keys with `SettingsValidationError` (400); ignore/reject stray non-global
  rows at resolve (validate on write; resolve global only). Add lightweight
  `SettingsService.uiPreferences()` / `uiLocale()` (or equivalent) reading only the global `ui.*`
  rows plus `fallbackLocale` for server/request-level boot; never call full `resolve({})` just for
  locale/fonts (avoid provider/auth/telegram resolution on every page); notification formatting may
  resolve the target's notifications group via existing settings resolution. Fail safe to
  `en`/`current`/`false` when settings are absent or rows are invalid/corrupt; log bounded warning
  without secrets if appropriate.
- Settings API/UI (`src/http/settings.ts`, `src/http/props/settings.ts`, `ui/settings-types.ts`,
  `ui/settings-view.ts`, `ui/pages/SettingsPage.vue`): add a global-only **Interface** pane/section
  (first rail item on global settings; hidden on project/app scope) containing language, fallback
  language, interface font, code font, and code-ligatures controls. Add a native language/select
  implementation in `SettingsLanguageSection.vue`/`SettingsInterfaceSection.vue` (or extend
  `SettingsRow` with explicit string-enum handling instead of the boolean-only select assumption;
  do not reuse the G/P/A scoped row counters). Option labels/descriptions are localized via the
  catalog; proper font names stay stable (`System UI`, `Fira Code`), and the current-stack option
  uses localized wording; ligatures control visible/enabled only when Fira Code is selected (or
  disabled with hint). Interface values are global-only; project/app settings pages cannot
  see/mutate them.
  Save uses existing `POST /api/settings` with `{scope:"global", key, action:"set", value}`, then
  full document reload (see §4.4); on failure show a localized error and keep old settings active.
  Add `notifications.telegram.locale` row in `SettingsTelegramSection`/notifications props with
  `en`/`ru` labels and hierarchy/clear behavior; label it as Telegram notification language
  (separate from Interface language).
- No migration: existing `settings` table stores key/value JSON; absence resolves to defaults
  (`en`, `en`, `current`, `current`, `false`, Telegram `en`).

### 4.3 Server locale resolution and documents

- `serverLocale(deps)`/`serverFallbackLocale(deps)` use lightweight global settings reads
  (`deps.settings?.uiPreferences()` / `uiLocale()`; fallback defaults `en`); props builders
  (`src/http/props/*.ts`) accept explicit `locale: UiLocale = "en"` and `fallbackLocale: UiLocale =
  "en"` inputs (defaults preserve existing tests; production callers in `spa.ts`/handlers pass
  resolved values). `chromeFor`/`routeChrome` accept locale/fallback; `src/shared/routes.ts` route
  definitions add `labelKey` (remove English `label` or keep only as deprecated fallback until all
  callers use keys), and `ui/composables/useChrome.ts` translates the key for provisional titles.
  Server translator implements explicit chain `[locale, fallback]` (dedupe) then raw key.
- Boot/document (`src/http/ui.ts`, `src/http/spa.ts`):
  - add `locale`, `fallbackLocale` to the boot payload (server always sends; `ui/boot.ts` validates
    and defaults to `en` for compatibility/tests) for both SPA documents and `/login` document;
  - `documentPage` renders `<html lang="<locale>" dir="<dir>" data-ui-font="<id>"
    data-code-font="<id>" data-code-ligatures="<on|off>">`; `spaShell` fallback text and inline
    pre-paint script strings/titles use server translator for the locale; font data attributes are
    rendered from the resolved global UI preferences (no localStorage font source of truth) so
    fonts apply before first paint and on `/login`/static shells;
  - login document `<title>`, `<noscript>`, fallback copy; `ui/main.ts` runtime fallback uses boot
    locale/fallback or a tiny inline en/ru map for pre-i18n failures (no lazy import dependency);
  - route title/breadcrumb strings from `routeChrome` use server translator keys; static page
    construction sets `Content-Language`;
  - update `src/http/ui.ts` inline pre-paint script only for theme/sidebar existing behavior; font
    attributes come from server settings, not localStorage.
- Static/standalone WebUI documents:
  - `src/http/static-error.ts` accepts message keys/params/locale/fallback and renders localized
    title/message/action with `lang`/`dir`;
  - `src/http/static-error.ts` callers in `src/http/spa.ts`, `src/http/handler.ts`,
    `src/http/server.ts`, `src/http/deletion.ts` pass keys/params instead of English literals;
  - `src/http/ide-startup.ts` startup/error page strings and phase labels are localized
    server-side (inject safe JSON/strings into its inline script) with `lang`/`dir`;
  - `src/http/preview-proxy.ts` standalone 404/unavailable pages localized; `src/http/server.ts`
    page error/fallback paths pass locale;
  - audit/remove dead legacy HTML renderer helpers in `src/http/ui.ts` (e.g. old status/dialog
    builders no longer used by SPA) rather than leaving untranslated English helpers; localize any
    still-used helpers (`absoluteTime` for skill props, `documentPage`, `spaShell`, route chrome).
- Server API errors/notices: route handlers use `t(locale, key, params, count, fallback)` for
  server-authored messages; keep `{error}` JSON shape (default `en` unchanged) and add
  `code`/`params` where already needed/stable (owner delegated API error strategy; selected
  approach). Redirect notices are generated after mutations using the effective locale/fallback for
  the response (e.g. after changing `ui.locale`, use the new locale for "Settings saved"); client
  toast renders `notice` as text. Raw upstream/service messages (`error.message` pass-through) are
  not blindly translated; wrap with a localized fallback when possible.
- Telegram: `serverNotificationLocale(deps, target)` resolves
  `effective.notifications.telegram.locale` (default `en`) and the global fallback; `format.ts`,
  `host-memory.ts`, `router.ts`, and the CLI Telegram test message pass locale/fallback into the
  shared server translator for wrappers/links/labels; payload data stays verbatim (see §3.8).
- Missing keys: server translator and client both fall back explicitly to the configured fallback
  locale; if still missing, return the raw key/placeholder marker and report via logger/telemetry
  (no blank output, no silent English when fallback is not `en`).

### 4.4 Client initialization and language/font switching

- `ui/main.ts` builds `i18n` before app mount: read validated `boot.locale` and
  `boot.fallbackLocale`; if primary or fallback requires `ru`, dynamically import the Russian
  catalog and set it before mounting (no English UI flash; server-rendered shell fallback is
  already localized). Explicit `fallbackLocale: fallback === locale ? false : [fallback]`; missing
  handler logs/telemetry and Vue I18n's raw-key fallback remains the final step (do not silently
  fallback to `en` unless configured). Install `app.use(i18n)`. Set
  `document.documentElement.lang`/`dir` from shared locale helper; font attributes are already on
  `<html>` from server document; no client font storage.
- Components/SFCs use `const { t, d, n } = useI18n({ useScope: "global" })` (or `$t` in templates
  where existing style prefers; explicit `t` preferred). Pure modules/composables/stores import a
  small `ui/i18n` helper (`translate(key, params, count)` / locale-aware formatters) rather than
  calling `useI18n` outside setup; switch is a full reload so no reactive global-locale edge cases
  in stores. `ui/announce.ts`/`stores/chrome.ts` continue to announce localized titles.
- Language/fallback/font change flow: global Interface settings controls → `apiMutation` save one
  or more `ui.*` keys → on success perform full document navigation/reload (`window.location.assign`/
  `fullDocumentNavigate` to the current settings URL with a localized/neutral notice or route path)
  so boot JSON, server props/chrome, `<html lang/dir data-ui-font data-code-font
  data-code-ligatures>`, and client catalog all reload in the new settings; do not mutate client
  locale/fonts in place while server props remain old.
  `settingsResponse`/`/api/ui/settings` responses after the write reflect the new values for any
  client that reads them. For font changes, server-rendered attributes avoid a runtime stylesheet
  hack; Fira Code font file is fetched only when selected (default/system sessions never request
  it).
- No new localStorage locale/font source of truth; existing theme/UI prefs stay untouched. Font
  @font-face declarations live in `src/http/styles.css`, code tokens/attribute selectors apply in
  base CSS; `TerminalView` reads `--font-code` (fallback `--font-mono`) for xterm font family.

### 4.5 Telegram notifications (separate language setting)

- Add `notifications.telegram.locale` to registry/types/service/effective notifications settings and
  settings UI (Notifications section, All scopes/hierarchical, default `en`, clearable with
  effective null -> `en`). `NotificationRouter`/`HostMemory` read the resolved locale+global
  fallback and pass them into `formatTelegramMessage`; `formatNotificationBody` and
  `buildTelegramLink` localize product wrappers/headings/expiry/link labels using the shared
  server translator. Add catalog namespace `telegram.*`; dynamic fields (project/app/session
  names, summaries, questions/options, commands, tool names, answers, hosts) remain data.
- Keep Markdown wrappers and chunk/fallback/budget logic intact; wrap user data exactly where it
  was wrapped before; no translated text is inserted into code fences or links. Host-memory alerts
  use translated templates and locale-aware number/byte formatting where appropriate; `Overview`
  link text localized; CLI Telegram test message uses resolved global Telegram locale/fallback.
- Test en + ru bodies/links/host-memory and chunk splitting, plus fallback-chain behavior; document
  that outbox chunks are formatted at enqueue time so existing queued/sent messages are not
  rewritten when the setting changes.

### 4.6 Interface fonts and Fira Code

- Font registry in `src/shared/fonts.ts`: interface fonts `current` (default; existing
  `--font-sans` stack) and `system-ui` (OS-native `system-ui, -apple-system, "Segoe UI", Roboto,
  "Helvetica Neue", Arial, sans-serif`; no new asset); code fonts `current` (default; existing
  `--font-mono` stack) and `fira-code` (self-hosted). Code ligatures boolean default `false`.
- Vendor Fira Code woff2 + `LICENSE`/`VERSION`/`SHA256SUMS` under `assets/vendor/firacode/` (pin
  upstream/Fontsource source; SIL OFL-1.1; include Cyrillic subset as needed), add static allowlist
  entries in `src/http/handler.ts` and `THIRD_PARTY_NOTICES.md` vendored-assets table. Declare
  `@font-face` in `src/http/styles.css` with `font-display: optional` (chosen over `swap` to avoid
  a late swap/FOUT and layout shift); no CDN/network fetch; the font
  is downloaded only when `data-code-font="fira-code"` is rendered/used by code surfaces.
  Binary-safe serving: `src/http/handler.ts` currently reads allowlisted assets with
  `readFileSync(..., "utf8")` and types `HttpResponse.body` as `string`; extend that path (and
  `uiAsset` `.woff2` handling) to read/serve `Buffer`/binary bytes correctly while keeping text
  assets unchanged, with a test asserting exact font bytes/content-type/cache headers.
- CSS/tokens (`src/http/styles.css`, `DESIGN.md` first): keep `--font-mono` for existing metadata
  (IDs, paths, timestamps, counts, mono badges); add `--font-code: var(--font-mono)` for code-like
  surfaces (Markdown fenced/inline code, diff/tool output, read/write blocks, build logs, skill
  source editor/preview code, terminal font, command previews; update the relevant selectors and
  `TerminalView` to use `--font-code`). `html[data-ui-font="system-ui"]` overrides `--font-sans`;
  `html[data-code-font="fira-code"]` overrides `--font-code`; display serif stays unchanged.
  `html[data-code-font="fira-code"][data-code-ligatures="off"]` sets `font-variant-ligatures: none;
  font-feature-settings: "liga" 0, "calt" 0` on code surfaces; `...="on"` sets common/contextual
  ligatures (`"liga" 1, "calt" 1`). Default `current` leaves existing font rendering untouched.
  Verify xterm ligature support (likely not rendered by xterm canvas/dom; document that guarantee
  applies to HTML code surfaces; terminal family still switches).
- `DESIGN.md`: update §3.1 typography/table, add `--font-code` token/rule, narrow accepted debt
  "no webfonts" to "no external/CDN webfonts; local Fira Code exception for code font"; document
  data attributes/tokens and first-paint behavior; any new token/selector goes to `DESIGN.md`
  before CSS. Default UI/current code stacks remain exactly as today.
- Settings UI: Interface section control for UI font (current/system UI), code font
  (current/Fira Code), and ligatures toggle (disabled/hidden/off when not Fira Code; default off).
  Show Fira Code licensing/provenance only in notices/docs, not as noise; proper font names
  (`System UI`, `Fira Code`) are untranslated while generic option labels/descriptions use the
  catalog. Changing a font saves to global settings and reloads via the same full-reload flow;
  tests assert first-paint attributes, CSS selector/token application, only-selected font fetch
  (network), current defaults unchanged, and both ligature states.

### 4.7 Screen coverage map (planning inventory)

All route pages: `ui/pages/AppPage.vue`, `ChatNoAppsPage.vue`, `ChatPage.vue`, `HandoffsPage.vue`,
`LoginPage.vue`, `NotFoundPage.vue`, `NotImplementedPage.vue`, `OverviewPage.vue`, `ProjectPage.vue`,
`ProjectsPage.vue`, `RouteErrorPage.vue`, `SettingsPage.vue`, `SkillDetailPage.vue`,
`SkillsPage.vue`, `SshPage.vue`, `TerminalPage.vue`. Shared shell/primitives:
`ui/App.vue`, `AppSidebar.vue`, `TopbarActions.vue`, `BreadcrumbBar.vue`, `ToastHost.vue`,
`StatusPill.vue`, `RouteCard.vue`, `RouteText.vue`, dialogs/selectors. Server copy is concentrated
in `src/http/ui.ts`, `src/http/spa.ts`, `src/http/static-error.ts`, `src/http/ide-startup.ts`,
`src/http/preview-proxy.ts`, `src/http/handler.ts`, `src/http/props/*.ts` (settings, app,
handoffs, ssh, skills, chat, terminal, project), and route/API handlers. External browser helpers
with UI text: `assets/chat-core.js` (`noticeLabel`, warning/stream text, attachment labels,
`runtimeChip`, tool labels/status/summary, generation/message count, byte formatting, etc.) and
`assets/markdown.js` (`Table`, diagram notes/source/title, etc.), plus `ui/chat/mermaid-sandbox.ts`.
Non-SFC UI logic with copy includes `ui/status.ts`, `ui/format.ts`, `ui/git-types.ts`,
`ui/settings-view.ts`, `ui/skills-types.ts`, `ui/chat/*`, `ui/composables/*`, `ui/stores/chat-*`,
`ui/terminal/*`. Telegram copy lives in `src/notifications/telegram/format.ts`,
`src/notifications/host-memory.ts`, `src/notifications/router.ts` (locale threading), and the
Telegram test message in `src/cli/commands.ts`; Telegram settings labels live in
`src/http/props/settings.ts`/`SettingsTelegramSection.vue`. Typography/font preferences add
`src/shared/fonts.ts`, `assets/vendor/firacode/` (font + license/checksum), `src/http/styles.css`
tokens/`@font-face`/selectors, `DESIGN.md`, `src/http/handler.ts` asset allowlist, settings
UI/props, and `TerminalView.vue` font token wiring. Tests that pin copy are listed in the plan
phases; update them to mount with the i18n test helper / assert English defaults / add Russian
assertions where needed.

## 5. Alternatives considered

| Alternative | Cost | Risk | Verdict |
| --- | --- | --- | --- |
| Client-only Vue I18n; leave server props/errors/static HTML English | Low | Fails R3; server labels/errors remain English; mixed-language screens; static pages untranslated | Rejected |
| Server translates everything including client UI? | Medium/High | Couples server to every client interaction; switching needs full reload/refetch for every client-generated string; no reactive client formatting | Rejected |
| Convert all server props/API errors to codes + client-only catalogs first | High | Large contract/test/E2E refactor before any value; delays full coverage; still needs server static docs catalog | Deferred/partial: adopt codes for new/refactored contracts; use shared server translator now |
| Shared JSON catalog + Vue I18n client + small server translator (selected) | Medium | Two consumers of catalog; need parity tests/server subset discipline | **Selected** |
| Custom minimal i18n runtime | Medium | Rebuild plural/format/fallback/lint; locale-specific bugs (Russian rules) | Rejected |
| ICU/FormatJS or Fluent from day one | Medium/High | Extra compiler/runtime integration and tooling; no current requirement beyond plural/format | Rejected for first stage; keep message discipline migration-friendly |

## 6. Risks and mitigations

- **Server/client catalog drift** → single JSON source; server translator supports only a validated
  subset; parity tests + `check:i18n` fail on placeholder/plural/key mismatch.
- **Mixed-language page after switching** → full reload flow; no in-place locale mutation while
  server props are loaded; E2E asserts all visible chrome/labels update after reload.
- **Russian plural bugs** → use `Intl.PluralRules` mapping, not docs' simplified rule; unit tests
  for 0/1/2/5/11/21/111/112/1.5; review pluralized keys.
- **Missing key hidden or leaked** → explicit configurable fallback chain (`selected -> fallback ->
  raw key/placeholder`); tests/CI fail on catalog gaps/placeholders; dev warnings + runtime
  telemetry for missing keys; E2E covers both fallback directions.
- **Huge string surface / regressions** → phased screen migration with en-output preservation,
  ratcheted raw-text check, targeted tests per phase, English default/fallback.
- **Escaping/XSS via server/Telegram static output or translations** → no HTML in messages; escape
  server/Telegram interpolation where needed; strictMessage; no `v-html`; tests for static page /
  Telegram interpolation.
- **Wrong language on first paint or login** → server resolves locale/fallback for both SPA and
  login docs, sets `lang`/`dir`, boot carries validated locale/fallback; client awaits optional
  `ru` chunk before mount; fallback shell uses server locale.
- **Agent restart churn** → all `ui.*` preferences excluded from launch-effective settings and
  restart-affecting keys; Telegram locale is notification config already outside launch hash; tests
  verify no pending restart.
- **Standalone asset breakage** → `assets/chat-core.js`/`assets/markdown.js` keep no new relative
  imports; localize via injected callbacks/options with test-compatible defaults; check `/assets`
  allowlist and `check:ui`.
- **Telegram long/mixed payloads** → only wrappers/labels/links translated; data kept intact;
  preserve Markdown/chunk budgets and rich/plain fallback; outsized translated strings tested.
  Language changes affect new outbox rows only (documented).
- **Font payload/FOUT/CLS/ligature regressions** → self-hosted pinned Fira Code, `font-display:
  optional`, font requested only when selected, server-rendered attributes before paint, no new
  dependency/CDN; visual/layout QA for both fonts/ligature states and Russian Cyrillic coverage;
  current defaults unchanged; update `DESIGN.md` contract before CSS; verify xterm ligature limits.
- **Scope creep** → Telegram is included in stage 1; general CLI text, IDE/code-server extension,
  and user/agent data remain excluded.

## 7. Decisions (owner decisions recorded 2026-12-24)

1. **Library/runtime**: Vue I18n v11 Composition API + `@intlify/unplugin-vue-i18n`; JSON shared
   catalogs; client lazy-loads `ru` when needed; server uses a small shared-catalog translator.
2. **Language settings**: global-only `ui.locale` (English default; Russian shipped immediately)
   and `ui.fallback_locale` (default `en`), no DB migration, excluded from launch hash/restart;
   chain `selected -> fallback -> raw key/placeholder`; selector in a separate global **Interface**
   settings section; changing language/fallback reloads the document. No browser-language override
   of explicit/default settings.
3. **API error strategy (delegated, chosen)**: server-authored WebUI error/validation/notice text
   is localized server-side from the shared catalog using the current locale/fallback while keeping
   the existing `{error}` JSON shape and English default; add stable `code`/`params` fields where
   mappings already exist or new/refactored contracts need language-independent branching; raw
   upstream details remain data; no big-bang API refactor.
4. **Telegram**: included in stage 1 with a separate `notifications.telegram.locale` setting
   (hierarchical notification setting, default `en`, same fallback chain) in the Notifications
   section; all product wrappers/headings/link labels/host-memory/test message localized; payload
   content (answers, summaries, questions/options, commands, hosts, names) stays verbatim; outbox
   formatting at enqueue time means changes apply to future notifications.
5. **Russian rules**: `Intl.PluralRules` mapping with 4 CLDR forms; `Intl` date/number/relative
   formatting; replace manual English plural/date formatting. Russian catalog is added together
   with English keys in each phase; no deferred-`ru` flag; review can refine wording before final
   gates (owner can review the Russian diff).
6. **Typography**: preserve current UI and code fonts by default; add interface-font preference
   (current system stack default, OS-native `system-ui` alternative; no new UI webfont) and
   code-font preference (current mono default, optional self-hosted Fira Code OFL-1.1 with
   Cyrillic support) plus opt-in ligatures toggle (default off, only with Fira Code) in the same
   global Interface section; `--font-code` covers code surfaces while `--font-mono` keeps metadata
   (IDs/counts/timestamps); server-rendered `data-*` attributes prevent first-paint flash; no CDN.
7. **Static/IDE/preview/Mermaid**: localize Chromium-visible static/IDE-startup/preview pages with
   the existing system stacks (no new font assets); keep the hidden Mermaid frame's technical
   `lang="en"`/title unlocalized (localize the parent iframe title/error chrome); Russian/Cyrillic
   rendering checked on current + Fira Code.
8. **Guardrail**: `npm run check:i18n` catalog parity/placeholder/plural validation + Vue SFC raw
   text scan ratcheted to zero; unit/E2E/visual QA per plan (including fallback-chain, Telegram,
   and font/ligature cases).
9. **Scope**: all WebUI routes, dialogs, static WebUI documents, client helpers, and Telegram
   notifications; defer general CLI output (except Telegram test message), IDE/code-server
   extension, agent prompts, and user/agent data translation.

There are no open owner questions for this stage; implementation remains gated on the owner's go-ahead
and the repository's design/plan review gates (`oracle`/`momus`).
