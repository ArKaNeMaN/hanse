---
name: webui-i18n
description: Use when adding, changing, or reviewing user-visible text in the Hanse WebUI or Telegram notifications — Vue files under ui/, client helpers under ui/chat, ui/composables, ui/stores or ui/terminal, browser shared assets assets/chat-core.js and assets/markdown.js, server-rendered WebUI props/static documents/notices/errors under src/http, Telegram formatting under src/notifications plus the Telegram test message, or the shared locale catalogs. Enforces shared English/Russian catalogs instead of hardcoded phrases, the configured fallback chain, locale-aware formatting, preserving user/agent data, and tests. Do NOT use for backend logs, general CLI output, agent prompts, documentation prose, or the separate IDE extension unless that text is rendered in the WebUI or Telegram notification.
---

# Hanse WebUI i18n

This skill makes product UI copy translatable by default. Hanse ships a shared English/Russian
catalog and resolves one global language on the server. Hardcoded user-visible English on a
WebUI surface is a regression: it bypasses the language setting, Russian pluralization, and the
catalog validation gate.

**Precondition:** the shared i18n foundation exists in `src/shared/i18n/locales/{en,ru}/*.json`
(assembled in `src/shared/i18n/messages/{en,ru}.ts`), `src/i18n/server.ts`, `ui/i18n/index.ts`,
and `npm run check:i18n`. If a different project lacks that foundation, do not invent a parallel
i18n scheme; follow its existing conventions unless the task explicitly is to build one.

## When to use

- Adding or changing any text a user sees or a screen reader announces in the WebUI: labels,
  buttons, headings, hints, placeholders, empty/loading/error states, dialogs, toasts, status
  maps, titles, `aria-label`, `title`, `alt`, `data-*` tooltip text, route titles/breadcrumbs.
- Editing server-rendered WebUI output: `src/http/props/*`, `src/http/ui.ts`, `src/http/spa.ts`,
  `src/http/static-error.ts`, `src/http/ide-startup.ts`, `src/http/preview-proxy.ts`, redirect
  notices, and server-authored WebUI errors/validation messages.
- Editing shared browser helpers that produce labels or formatted text: `assets/chat-core.js`,
  `assets/markdown.js`, `ui/status.ts`, `ui/format.ts`, `ui/git-types.ts`, `ui/settings-view.ts`,
  `ui/chat/*`, `ui/composables/*`, `ui/stores/*`, `ui/terminal/*`.
- Editing Telegram notification output: `src/notifications/telegram/format.ts` (bodies, headings,
  link labels, expiry/fallback wrappers), `src/notifications/host-memory.ts`, locale threading in
  `src/notifications/router.ts`/`sender.ts`, and the Telegram test message in `src/cli/commands.ts`.
- Reviewing a diff that touches `ui/**/*.vue`, those helpers, or server WebUI/Telegram copy.

Do not use for backend logs, metrics, general CLI output, agent instructions/prompts, persisted
audit data, or user/agent content; those are not WebUI/Telegram product copy.

## Core rules

1. **Translate through the shared catalog only.** Put every WebUI product string in the
   appropriate `src/shared/i18n/locales/{en,ru}/*.json` slice (assembled into
   `messages/{en,ru}.ts`); use a semantic nested key (`settings.labels.save`,
   `chat.composer.send`, `errors.notAuthorized`). Never leave an English literal in a template,
   script, attribute, or helper.
2. **Add English and Russian in the same change.** Every new/changed key must exist in both
   catalogs with identical named placeholders. Do not ship an English-only key or a fallback-only
   Russian value. Keep the `en` value equal to the current English output when preserving behavior.
   Resolution is explicit: `selected locale -> configured fallback locale (default en, deduped) ->
   raw key/placeholder`; do not add an implicit `en` step when the configured fallback differs, and
   make missing keys visible/logged/tested rather than blank.
3. **One complete sentence per key.** Do not concatenate translated fragments, build sentences with
   `+`, or pass precooked dates/numbers/currency/units. Interpolate named values (`{name}`,
   `{count}`, `{app}`) and keep punctuation in the translated sentence. Use components/slots for
   links and emphasis; never put HTML in a message or use `v-html` for translations.
4. **Use locale-aware formatting.** Use Vue I18n `d()`/`n()` or shared Intl helpers for dates,
   times, relative time, numbers, percentages, bytes/units, and lists. Do not hardcode `en-GB`,
   `min ago`, `yesterday`, `+ "s"`, or manual plural suffixes. Replace existing manual helpers when
   touching them.
5. **Russian plurals use CLDR.** Use the shared `pluralIndex`/`pluralRules` built on
   `Intl.PluralRules`; provide four forms in order `one | few | many | other` for Russian (for
   integer-count strings include all four; `0` maps to `many`, `111`–`114` are `many`). Do not copy
   the simplified Vue docs Slavic rule; it is wrong for `111`. Test `0, 1, 2, 5, 21, 111, 1.5`.
6. **Server-authored WebUI copy goes through `src/i18n/server.ts`.** Pass the resolved `locale` and
   `fallback` through props/helpers; default test builders to `en`/`en`; never call full settings
   resolution just for locale. Static HTML builders must HTML-escape localized values and set
   `lang`/`dir`/document language consistently. Server API errors keep the existing `{error}` shape/
   English default and may add stable `code`/`params`; never expose raw internal details as the only
   message.
7. **Do not translate data.** Project/app/skill names, skill bodies, metadata values, agent/user
   messages, git commits/branches/paths, command arguments/output, preview content, filenames,
   IDs, URLs, Telegram answers/summaries/questions/options/commands/hosts, and raw upstream errors
   stay verbatim. Localize the wrapper around them. Do not pass Markdown/code through translation
   functions; keep Telegram Markdown wrappers/budgets/chunking intact.
8. **Standalone assets stay standalone.** `assets/chat-core.js` and `assets/markdown.js` are
   served directly from `/assets/`; do not add relative imports from `src/`. Accept translator/
   formatter callbacks/options from Vue callers (and keep English defaults for standalone/tests
   only until callers pass them), or return keys/params for the component to translate.
9. **Keep tests meaningful.** Mount components with the i18n test helper; preserve English
   assertions where they guard output; add Russian cases for changed plural/format/error text.
   Assert roles/labels/data attributes rather than copy where practical. Update copy-asserting
   server tests with both `en` and `ru` where behavior is locale-sensitive.
10. **Do not add a second translation mechanism.** No component-local dictionaries, no English
    fallback literals inside components, no `navigator.language`/localStorage locale source, no new
    dependencies or runtime translation services unless the task explicitly asks.
11. **Fonts/preferences are data, not copy.** Font IDs/attributes/tokens (`ui.font_interface`,
    `ui.font_code`, `ui.code_ligatures`, `data-*`) are stable identifiers; only their labels/descriptions
    are translated. Keep current fonts default; Fira Code is self-hosted (no CDN/network), and
    ligatures are opt-in; never translate token values or embed font URLs in messages.

## Workflow

1. **Locate every affected string and surface.** Before editing, grep the touched component/helper
   and its server props/errors/static callers for user-visible literals and attributes. Done when
   you have a list of client strings, server strings, and data fields that must stay verbatim.
2. **Reuse or add catalog keys.** Search the `en` catalog slices for an existing semantic key with the same
   context; reuse only when context is truly identical, otherwise add a contextual key. Add `ru`
   with correct grammar/plural forms and equal placeholders. Done when both catalogs contain every
   key introduced in this change.
3. **Wire the right layer.** In Vue setup use `const { t, d, n } = useI18n({ useScope: "global" })`;
   in non-component client modules use the shared UI i18n helper/formatter; in server props/static
   documents pass `locale` and call the server translator; in standalone assets pass an injected
   translator/formatter or return keys. Done when no raw user-facing string remains in the changed
   path and HTML/markdown output stays escaped/text-only.
4. **Format and pluralize through locale APIs.** Replace manual concatenation/plural/date/unit code
   in the touched path; use `t(key, { count }, count)` or shared server plural selection with
   CLDR-correct Russian forms. Done when RU tests cover relevant counts/formats and no manual `+ "s"`
   or `en-GB` literal remains in the touched UI code.
5. **Update and add tests.** Mount with the i18n helper; keep English behavior; add Russian tests
   for changed strings/plurals/formats/server props/HTML `lang`/`dir` as applicable. Done when
   targeted tests pass and new behavior has a failing-before/passing-after regression test where
   applicable.
6. **Run verification.** Run `npm run check:i18n`, focused tests (including Telegram formatter/
   host-memory/link tests and fallback-chain tests when touched), `npm run typecheck`,
   `npm run typecheck:ui`, and `npm run lint` (or the repository's required subset for the task).
   Inspect `git diff` for unrelated changes and leftover hardcoded copy. Done when all required
   checks pass with fresh output and no unrelated edits are included.

## Decision guide

| Situation | Do this |
| --- | --- |
| Vue template text/attribute | `{{ t("domain.key") }}` / `:aria-label="t("domain.key")"` — no raw text |
| Dynamic count | `t("domain.count", { count, ... }, count)` with correct plural forms; format number with `n()` if shown |
| Date/time/duration | `d(date, "short")` / `d(date, "long")` or shared Intl helper; no `toLocaleString("en-GB")` |
| Error from client code | `t("errors.key", { detail })`; map HTTP/status/API code to a key; unknown raw detail may follow a localized wrapper |
| Error/status from server | Localize server-authored `error`/prop via shared server translator; keep stable code where present; raw upstream detail stays data |
| Server props label/status/empty state | Add key; pass `locale`/`fallback` to builder; translate via server helper; keep user names/counts as params |
| Server static HTML | Translate via server helper, escape interpolations, set `lang`/`dir`; no client dependency |
| Telegram notification wrapper/heading/link/expiry | Add `telegram.*` key; pass resolved `notifications.telegram.locale` + fallback into formatter/link builder; keep payload data and Markdown wrappers intact |
| Telegram host-memory/test message | Localize labels/formatting via shared translator; keep bytes/numbers locale-formatted and payload data raw |
| Standalone `assets/*.js` label | Accept `t`/formatter callback in options (or return key/params); update Vue callers; keep defaults for tests only |
| Font preference control | Translate labels/descriptions only; persist stable font IDs/booleans; keep current defaults, self-host Fira Code, no CDN |
| User/agent/skill/markdown/code content | Leave verbatim; do not call `t()`; wrap with localized chrome around it |
| Unsure if string is data or UI | If it is a name/value/content supplied by a user, agent, file, remote, or protocol, leave it untranslated; if it is product chrome, translate it |

## Gotchas

- `aria-label`, `title`, `placeholder`, `alt`, `data-sidebar-tip` and compact-mode tooltip text are
  user-visible copy too; hidden labels are easy to miss.
- Template literals in TS helpers (`status.ts`, `git-types.ts`, `chat-core.js`, `markdown.js`,
  `settings-view.ts`) contain copy that a screenshot/DOM scan may not see; search them explicitly.
- `${count} item${count === 1 ? "" : "s"}` is always wrong for Russian; use CLDR plural forms.
- A single English word reused in unrelated contexts often needs different Russian cases/gender;
  add context-specific keys rather than over-reusing one key.
- `0` in Russian is `many` per CLDR; if you want "Нет элементов", use a separate empty-state key,
  not a `zero` plural branch.
- `v-html` with translated text and server HTML interpolation without escaping are security bugs;
  keep `strictMessage` enabled and use text/DOM nodes.
- Server props/API errors are cached in the client response; changing the setting requires a full
  reload flow, not just mutating `i18n.global.locale.value` in place.
- A missing key must not silently fall back to `en` when a different fallback locale is configured;
  the explicit chain ends in the raw key/placeholder marker and is logged/gated by tests.
- Telegram messages are formatted at enqueue time; changing `notifications.telegram.locale`
  affects future notifications, not already queued/sent chunks. Do not translate answers,
  summaries, questions/options, commands, tool names, or hosts.
- Never translate `lang`/`dir` attribute values, locale codes, font IDs/data attributes, URLs,
  status codes, CSS classes, or protocol values.

## Must do

- Keep `en` and `ru` catalogs key/placeholder-complete in every change.
- Use `vue-i18n` v11 Composition API (`legacy: false`) and shared server translator; no extra i18n
  library.
- Preserve English default output; add Russian tests for plural/format/error changes.
- Use `Intl`/CLDR formatting and `Intl.PluralRules`-backed Russian rules.
- Keep data, agent content, raw external errors, and Telegram payload fields untranslated; escape
  server HTML/Telegram interpolations and preserve Markdown/chunk budgets.
- Respect the configured fallback chain and raw-key final fallback; log/test missing keys.
- Run `npm run check:i18n`, typechecks, lint, and targeted tests; report fresh results.

## Must not do

- Do not add hardcoded English product strings in Vue templates, attributes, TS helpers, server
  props, static HTML, notices, or client assets.
- Do not concatenate translated fragments or embed preformatted numbers/dates/currency/units.
- Do not use `v-html` for translations, insert HTML into messages, or skip server HTML escaping.
- Do not add localStorage/query-param language state, browser-language override of the global
  setting, or a second translation system.
- Do not translate user/agent/skill content or raw technical details; do not alter identifiers,
  paths, commands, logs, or enums.
- Do not add new dependencies or runtime translation services unless the task explicitly asks.

## Verification

- `npm run check:i18n` passes (catalog parity, placeholders, plural forms, raw-text gate).
- Focused unit tests pass for changed components/server props/helpers/Telegram formatters; English
  defaults unchanged; fallback chain (`selected -> fallback -> raw`) covered.
- Russian cases cover plural counts (`0/1/2/5/21/111/112/1.5` where relevant), date/number/time
  formatting, server props/errors, static HTML `lang`/`dir`/escaping, and Telegram bodies/links/
  host-memory without changing payload data/chunk budgets.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run lint` pass; E2E/build commands pass when the
  change touches rendered routes or assets.
- Diff contains no unrelated edits, no secrets, and no leftover hardcoded UI copy.
