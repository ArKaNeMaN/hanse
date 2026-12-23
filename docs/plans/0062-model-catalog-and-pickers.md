# Plan 0062 - Model catalog and credential-aware provider/model pickers

Status: **implemented and verified** (journal 0075) - plan review round 1 (`momus`) OKAY WITH
FIXES; 3 majors and 5 minors folded into revision 2.
Design: [Model catalog and credential-aware provider/model pickers](../design/model-catalog-and-pickers.md)
(approved, `oracle` round 1 PASS WITH FIXES, findings folded into revision 2).
Owner decisions: [open questions](../open-questions.md), stage `0062-model-catalog-and-pickers`,
2026-12-23.

Scope: a coordinator-side cached `models.dev` catalog merged with global `model_providers`, the
three human-only `/api/ui/*` read endpoints, searchable settings pickers for `llm.model` and the
provider-key provider field, manual entry fallback, and the Compose env pass-through for
`HANSE_MODEL_CATALOG_URL`.
Non-goals: see design §7 (no DB schema/migration, no new dependency, no changes to launch/config
overlay or settings storage, no provider auto-discovery, no opencode runtime model availability
reproduction, no provider definitions at project/app scope, no web-tool provider picker).

## Bindings

- Design author: maintainer; design reviewer: `oracle` (round 1 PASS WITH FIXES; findings folded).
- Plan author: maintainer; plan reviewer: `momus`.
- Design index: `docs/design/README.md`; plan index: `docs/plans/README.md`; journal index:
  `docs/journal/README.md`; open questions: `docs/open-questions.md`.
- Language: English for docs and code comments.
- Verification commands: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`,
  `npm run typecheck:e2e` (E2E specs are not covered by root typecheck), `npm test`,
  `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e`.
- Commit policy: one coherent stage commit (code + tests + docs + record); owner authorized commit
  and push to `origin` on the current branch (`main`).
- Working tree already contains unrelated changes: untracked
  `docs/design/session-branch-worktrees.md` and an unrelated hunk in `docs/design/README.md`
  (session-branch-worktrees entry). Do not include them. `docs/design/README.md` also contains our
  stage's model-catalog entry; stage only our hunk (split patch/`git apply --cached`), never the
  other hunk or untracked file.

## Owner decisions carried into this plan

1. Source: fetch `models.dev` directly; verified upstream catalog is byte-identical to opencode's
   mirror and opencode's extra effects are per-instance config/auth/loaders. Hanse adds its global
   custom provider overlay and credential filter.
2. Model picker only shows providers with an effective configured credential at the current
   settings target (`providerKeys` state `set` or `host`).
3. Cache URL/TTL/backoff/limits and manual fallback are implementation decisions (D1-D3).
4. Full cycle including commit and push authorized.

## Conventions for every phase

- Do not add npm dependencies; do not change `package.json`/`package-lock.json`.
- No real external network calls in tests or E2E; inject `fetchImpl`/fake `ModelCatalogSource`.
- No secrets, host-auth values, or provider key material in catalog caches, logs, DTOs, props, or
  DOM; existing write-only semantics stay unchanged.
- Keep diffs additive; preserve existing route/API contracts and settings scopes/restart behavior.
- Run targeted tests for the phase plus `npm run typecheck` / `npm run typecheck:ui` as applicable;
  fix only failures caused by this stage.

---

## Phase A - `src/model-catalog/` types, normalization, merge, cache service

### Boundaries
In scope:
- New `src/model-catalog/` module: `types.ts`, `config.ts`, `normalize.ts`, `merge.ts`,
  `service.ts`, `index.ts` (naming may be adjusted only if equivalent boundaries remain).
- New unit tests `test/model-catalog.test.ts` (normalize + merge) and
  `test/model-catalog-service.test.ts` (config + cache/service), plus fixtures.
- No HTTP, UI, commands, or settings/model-provider changes.

Out of scope: HTTP routes, UI, E2E fixture, docs (except this plan).

### Interfaces and invariants
- Export types/functions:
  - `CatalogModel { id, name, context, output, attachment, reasoning, toolCall }`.
  - `CatalogProvider { id, name, models: CatalogModel[] }`.
  - `CatalogProviderSummary { id, name, source: "catalog" | "custom" }`.
  - `CatalogStatus = "fresh" | "stale" | "unavailable"`.
  - `CatalogView { status: CatalogStatus; updatedAt: string | null; providers: readonly CatalogProvider[] }`.
  - `ModelCatalogSource { snapshot(): Promise<CatalogView> }`.
  - `MergedProvider extends CatalogProvider { source: "catalog" | "custom" }`.
  - `StoredCatalog { version: 1; source: string; etag: string | null; fetchedAt: string; checkedAt: string; providers: CatalogProvider[] }`.
  - `normalizeCatalog(raw: unknown): { providers: CatalogProvider[]; skippedProviders: number;
    skippedModels: number }`.
  - `mergeProviders(catalog: readonly CatalogProvider[], custom: readonly ModelProvider[]): MergedProvider[]`.
  - `ModelCatalogService implements ModelCatalogSource { snapshot(): Promise<CatalogView>; stop(): void }`.
- Constants exactly as design D2/D3:
  `MODELS_DEV_URL = "https://models.dev/api.json"`, `CATALOG_TTL_MS = 86_400_000`,
  `CATALOG_RETRY_MS = 900_000`, `CATALOG_TIMEOUT_MS = 15_000`,
  `CATALOG_MAX_BYTES = 16 * 1024 * 1024`, `CATALOG_MAX_PROVIDERS = 1000`,
  `CATALOG_MAX_MODELS = 50_000`, `CATALOG_MAX_MODELS_PER_PROVIDER = 2000`,
  `CATALOG_CACHE_VERSION = 1`. Export constants for tests.
- `config.ts`: `resolveModelCatalogConfig(env = process.env, warn = ...)` returns `{ url }`.
  Default URL if env absent/empty; parse with `new URL`, require absolute `http:`/`https:` and no
  username/password; invalid value calls `warn("model_catalog_config_invalid", { variable, fallback })`
  (or equivalent bounded fields) and falls back to default. No other cache envs.
- Normalization (`normalize.ts`):
  - Input must be a non-null object map keyed by provider id (models.dev v1 shape); ignore unknown
    provider/model fields. Parse providers sorted by id; models sorted by id.
  - Validate IDs per design D3: trim; non-empty; no C0/DEL control characters (same character rule
    as existing provider validation); provider id <= 128 and no `/`/whitespace; model id has no
    whitespace; composed `${providerId}/${modelId}` <= 256; reject prototype keys and normalize
    via Maps/arrays (never assign external ids onto normal objects).
  - Names: trim; blank or containing control characters falls back to id; cap at 200 chars.
  - Limits: `limit.context` and `limit.output` finite positive integers `1..1_000_000_000`;
    missing/invalid model skipped. `attachment`/`reasoning`/`tool_call` are booleans when present;
    absent/non-boolean -> false. Keep first duplicate model id within a provider.
  - Skip individual malformed providers/models below caps and return their counts; reject the
    entire snapshot with a typed error when top-level shape invalid, zero valid providers,
    provider count > cap, total model count > cap, or any provider models > cap. Never silently
    truncate over-cap data. The service logs one `model_catalog_invalid` warning per refresh with
    the skipped provider/model counts (bounded to numeric counts, no raw entries) when any entry
    was skipped.
  - Export cache validator `parseStoredCatalog(raw, expectedSource, nowMs)` (or equivalent used by
    service): requires version 1, `source === expectedSource`, `etag` null or printable <= 1024
    chars with no CR/LF/control chars, parseable ISO `fetchedAt`/`checkedAt`; clamp future
    `checkedAt` to `nowMs`; validate providers through the same normalized shape; reject invalid.
- Merge (`merge.ts`):
  - `mergeProviders`: catalog entries start `source: "catalog"`; custom providers override by id
    and are `source: "custom"` with custom name and models authoritative; custom-only ids added;
    catalog-only ids retained. Convert custom `ModelProviderModel` to `CatalogModel`:
    `name = model.name?.trim() || model.id` (bounded as above), `context = limit.context`,
    `output = limit.output`, `attachment = model.attachment === true`,
    `reasoning = model.reasoning === true`, `toolCall = model.toolCall ?? true`. Sort providers
    and models by id ascending using a simple code-point comparator; no source mutation; return
    a new array/objects.
- Service (`service.ts`):
  - Constructor options `{ cacheFile: string; url: string; fetchImpl?: typeof fetch;
    now?: () => number; logger?: Pick<Logger, "warn"> }`; `fetchImpl` defaults to global `fetch`,
    `now` to `Date.now`, logger optional. Tests pass fake timers/fetch.
  - Lazy cache load on first `snapshot()`: bounded regular-file read <= 16 MiB (missing file means
    no cache; oversized/non-regular/invalid logs one `model_catalog_cache_invalid` warning and is
    ignored). No disk IO or network in constructor. No timers.
  - Fetch: `AbortSignal.timeout(15_000)` combined with internal stop controller, `redirect: "error"`,
    `Accept: application/json`, `If-None-Match` when a cached ETag exists; stream body with 16 MiB
    cap (cancel + fail on overflow); non-2xx fails; only 200/304 accepted.
  - 200: normalize; on success replace snapshot (`fetchedAt=checkedAt=now`, etag when printable/
    bounded else null), clear failure window, persist atomically. 304: update `checkedAt=now` and
    persist atomically (same etag/snapshot). Invalid 200 keeps previous snapshot and counts as
    failure.
  - Cache write: same-directory temp file, mode 0600, write + fsync + close + rename; best-effort
    directory fsync; cleanup temp on error; ensure parent directory exists 0700 (`mkdirSync`).
    Write errors log `model_catalog_cache_write_failed` and do not fail `snapshot()`.
  - State machine exactly as design D2:
    - fresh snapshot (`now - checkedAt < TTL`): return fresh without network;
    - stale snapshot: return stale immediately, kick off one background refresh unless within
      failure backoff or a refresh is in flight (after refresh succeeds next request is fresh);
    - no snapshot: if within failure backoff return `unavailable` immediately; otherwise await the
      single-flight refresh; return fresh on success or `unavailable` on failure;
    - failure sets `nextAttemptAt = now + RETRY_MS`, logs one bounded warning, keeps last known
      snapshot; single-flight promise shared; `snapshot()` never rejects for fetch/parse/cache
      failures.
  - `stop()` is idempotent, aborts the internal controller used by an in-flight fetch, swallows
    aborts, and prevents starting new fetches after stop. `fetchImpl` aborts must not leak
    unhandled rejections.
  - Logger messages use stable event names (`model_catalog_fetch_failed`,
    `model_catalog_invalid`, `model_catalog_cache_invalid`,
    `model_catalog_cache_write_failed`) with only url/status/error kind/counts, never keys.
- No imports from `src/settings/` or `src/opencode/` except pure types as needed; no HTTP imports.

### Work order
1. Add `types.ts`, `config.ts`, `normalize.ts`, `merge.ts`, `service.ts`, `index.ts`.
2. Add tests:
   - `test/model-catalog.test.ts`: normalize valid/minimal/unknown fields, skip malformed
     provider/model and returned skip counts, control-char/prototype/whitespace/length/composed-ID
     rejection, name fallback/cap, integer limit bounds, duplicate model, cap boundaries
     (providers, total, per-provider -> whole rejection), absent vs explicit booleans, merge
     custom shadowing, custom `toolCall` default true vs catalog false, deterministic order, no
     input mutation; `parseStoredCatalog` source/version/etag/timestamp/size/schema rejection +
     future checkedAt clamp.
   - `test/model-catalog-service.test.ts`: config default/override/invalid fallback warning;
     fresh no-fetch; stale returns stale immediately and single-flight background refresh;
     200/304 paths including atomic cache rewrite + reload; source mismatch ignores old
     cache/ETag; corrupt/oversized cache ignored; cache write failure returns data and warns;
     TTL boundary, retry backoff boundary/no retry during window, no-snapshot failure returns
     unavailable, no-snapshot success, timeout/abort/oversize/non-2xx handling, last-known-good
     retention, one bounded `model_catalog_invalid` warning with skipped provider/model counts,
     `stop()` abort and idempotence, no unhandled rejection.
3. Verify Phase A tests + `npm run typecheck`.

### Acceptance criteria
- Module compiles with no new dependency and no DB/HTTP/UI file changes.
- Normalizer/merge/service match design D1-D4 and all boundary/failure tests pass.
- Every failure path returns/keeps the documented view and never throws through `snapshot()`.

---

## Phase B - HTTP endpoints, dispatch, and coordinator wiring

### Boundaries
In scope:
- New `src/http/ui-api.ts` (move existing private `jsonResponse`, `agentForbidden`,
  `authorizeUiRead` from `src/http/spa.ts` unchanged and export them; update `spa.ts` imports).
- New `src/http/model-catalog.ts`: path predicate/allowlist constant and async
  `handleModelCatalogUiApi(deps, request, input?)`.
- Updates: `src/http/spa.ts` (`UI_API_PATHS` includes the new paths via exported constant), plus
  an explicit early `return undefined` guard in `handleUiApi` whenever `isModelCatalogUiPath(request.path)`
  is true; this prevents the existing fallthrough-to-`/projects` behavior for direct handler calls
  while keeping existing handler branches unchanged. `src/http/handler.ts`
  (`HttpDeps.modelCatalog?: ModelCatalogSource`),
  `src/http/server.ts` (async dispatch for the new paths), `src/http/props/settings.ts`
  (export existing `providerConfigured`; no logic change), `src/cli/commands.ts` (config resolve,
  service construction, pass to `HttpDeps`, `stopBackground` call `stop()`).
- Tests: `test/model-catalog-http.test.ts` (routes/handler + real `createHttpServer` dispatch),
  extend `test/ui-props-auth.test.ts` auth/version matrix if helper covers paths, extend
  `test/commands.test.ts`/`test/cli.test.ts` only if construction/stop needs coverage.

Out of scope: UI components, E2E fixtures, docs (except plan).

### HTTP contract
- Exact paths in allowlist and async handler:
  - `GET /api/ui/model-catalog/providers`
  - `GET /api/ui/model-picker`
  - `GET /api/ui/model-picker/models`
- Handler order: GET + exact path match (otherwise return `undefined`), then `authorizeUiRead`
  (exports/moved helpers; cookie-only human, bearer `403 cookie_required`, agent `403`, anonymous
  `401`), then `requireUiVersion` (`409 ui_reload_required`), then route logic. All JSON responses
  use `cache-control: no-store`.
- `server.ts` integration: in the `/api/ui/*` branch, when `isModelCatalogUiPath(url.pathname)`
  (before synchronous `handleUiApi`/body read), invoke async `handleModelCatalogUiApi` with the
  same `.then/.catch` shape as `handleAppUiApi`: undefined -> 404 JSON `{error:"not found"}`;
  rejected -> 500 JSON `{error:"request failed"}` if headers unsent; write via
  `writeHttpResponse`. Preserve ordering with `maybeServeSpa`/app UI paths; no change to
  existing `/api/ui/*` behavior.
- Endpoint 1 `/api/ui/model-catalog/providers`:
  - no settings required; `snapshot = deps.modelCatalog ? await snapshot() : {status:"unavailable",
    updatedAt:null, providers:[]}`; if snapshot throws unexpectedly treat as unavailable (handler
    must not 5xx for catalog errors).
  - `custom = deps.modelProviders?.list() ?? []`; `merged = mergeProviders(snapshot.providers, custom)`;
    200 `{status, updatedAt, providers: merged.map(({id,name,source}) => ({id,name,source}))}`.
- Endpoint 2 `/api/ui/model-picker`:
  - `deps.settings === undefined` -> 503 `{error:"settings are not configured"}` no-store.
  - `parseSettingsTarget(request.query ?? {})` (throws `SettingsValidationError` -> 400
    `{error: message}` no-store); check existence with `settingsPageEntities(site, scope, target)`
    using `buildSite(deps)` (or supplied site) -> undefined -> 404 `{error:"not found"}`.
  - `resolved = deps.settings.resolve(target)`; configured id set = entries whose
    `providerConfigured(status)` is true. Merge catalog+custom as endpoint 1; filter merged
    providers to configured IDs and `models.length > 0`; return 200 `{status, updatedAt,
    providers: [{id,name,source}]}`.
- Endpoint 3 `/api/ui/model-picker/models`:
  - Same settings 503, target parse 400, target existence 404.
  - Read `provider` from request query (trimmed string); missing/empty/non-string -> 400
    `{error:"provider is required"}`. Otherwise perform an exact id lookup; any
    invalid/control-character/whitespace-containing or unknown id is a normal 404 `{error:"not found"}`
    (no separate validation status).
  - `resolved.providerKeys[provider]` must satisfy `providerConfigured`; merged provider must
    exist with models > 0; otherwise 404 `{error:"not found"}` no-store (check this before
    returning any models; side effect: unconfigured provider ids never appear).
  - 200 `{status, updatedAt, provider: {id,name,source}, models: [...models]}`.
- `commands.ts` wiring:
  - After logger is created, resolve `{ url } = resolveModelCatalogConfig(process.env, (message,
    fields) => logger.warn(message, fields))`; construct `ModelCatalogService({ cacheFile:
    path.join(coordinatorStateDir(ctx.stateHome), "model-catalog.json"), url, logger })`.
  - Include `modelCatalog` in `createHttpServer` deps; in `stopBackground` call
    `modelCatalog.stop()` (before/within the cleanup list; no `await` needed since `stop()` sync).
  - No timer/start call; lazy only.
- Tests:
  - Handler/API: auth matrix (cookie human 200, anonymous 401, human bearer 403
    `cookie_required`, agent token 403), UI version 409 before/after auth ordering, GET-only,
    `cache-control: no-store`; direct `handleUiApi` call for each new path returns `undefined`
    (guarding against the projects fallthrough); target 400/404/503; provider 400/404; configured
    provider returns providers/models; unkeyed provider excluded and 404 on models; custom
    provider model list included when keyed; custom models authoritative over catalog;
    unavailable external catalog still returns keyed custom providers and status unavailable; no
    secrets in response; absent `modelCatalog`/`modelProviders` graceful; real `createHttpServer`
    dispatch test confirms async handler runs before sync body/route handling and server error
    path maps 500.
  - Commands: required test (no network/timers) that `serveCommand` constructs and passes a
    lazy `modelCatalog` in `HttpDeps` and calls `stop()` during shutdown. Extend
    `test/cli.test.ts` fake `createHttpServer` capture (or equivalent mocked server wiring) to
    assert the dependency and stop call; do not skip this as optional.
- Verify Phase A+B tests, typecheck server and UI (UI should still compile with no UI change).

### Acceptance criteria
- All three endpoints match the contract, auth/version/no-store matrix, and graceful catalog
  failures; no external network in tests.
- `serveCommand` passes the service and stops it; no new startup timers/network.

---

## Phase C - Settings UI pickers, labels, and tests

### Boundaries
In scope:
- `src/http/props/settings.ts` label additions; `ui/settings-types.ts` mirrored labels.
- New UI helpers/types: `ui/model-catalog.ts` (types for API responses + query-param builder)
  and optionally a small shared search/keyboard helper (e.g. `ui/components/picker-list.ts` or
  equivalent) used by both new dialogs, with no new dependency. Do not generalize `TargetSelector`.
- New `ui/components/SettingsModelPicker.vue` and `ui/components/SettingsProviderPicker.vue`
  (native dialog + searchable listbox; labels from `settings.labels`).
- Updates: `ui/components/SettingsRow.vue` (model picker trigger/manual toggle for `kind ===
  "model"`, dirty emission, existing input preserved as manual fallback),
  `ui/components/SettingsProviderSection.vue` (browse provider button/dialog fills existing
  provider input and focuses key input), `src/http/styles.css` only if required for picker
  layout using existing semantic tokens (no SFC styles, no v-html).
- UI tests: new picker component tests if jsdom supports the dialog pattern (polyfill if
  needed), extend `ui/pages/SettingsPage.test.ts`; update label fixtures in
  `ui/pages/SettingsPage.test.ts`, `ui/components/SettingsTelegramSection.test.ts`, and
  `ui/settings-view.test.ts` as required by compile errors.
- Update existing model-row tests/selectors for the new manual-entry toggle while preserving
  their behavior assertions.

Out of scope: docs current-state/deployment/README, E2E fixtures/specs (Phase D), backend
behavior changes.

### Contracts and behavior
- Labels: extend `SettingsLabelsProps` with a picker group/two groups containing at least:
  choose model, model dialog title, provider label, search providers, search models, manual entry,
  no keyed providers, no models, catalog unavailable notice, loading, retry, browse providers,
  provider dialog title, custom badge, context/attachments/tools/reasoning tags, close/cancel
  (reuse existing action labels where natural). Mirror exact shape in `ui/settings-types.ts` and
  update all fixtures; no hardcoded duplicate copy in components.
- `ui/model-catalog.ts`: exported response types matching Phase B:
  `CatalogPickerProvider`, `CatalogPickerModel`, `ModelPickerProvidersResponse`,
  `ModelPickerModelsResponse`, `ModelCatalogProvidersResponse`, and a pure `scopeQuery(scope)`
  / query-string builder using `settings.scope` fields (`scope`, `project`/`app` names matching
  `/api/ui/settings`). Build URLs exactly:
  `/api/ui/model-catalog/providers`, `/api/ui/model-picker?<scopeQuery>`,
  `/api/ui/model-picker/models?<scopeQuery>&provider=<encoded>`; picker targets are current
  settings target.
- `SettingsModelPicker.vue`:
  - Props are explicit (open, scope target, labels, current value); no direct route dependency.
    Emits `select(value)`, `manual()`, `close()`; does not mutate settings or call mutation API.
  - Native `<dialog>` with `showModal()`, `aria-labelledby`, focus trap/Escape/backdrop close,
    focus returned to trigger; mounted only while open by parent (`v-if`) or equivalent reset.
  - Vue Query fetches provider summaries on open (`queryKey` includes target; `enabled: open`,
    `staleTime: 0`, `retry: false`), shows loading status (`role=status`), error + Retry
    (`role=alert`), unavailable notice, empty keyed-provider state.
  - Provider chooser (native `<select>` labelled, initial: current provider id if present in
    returned providers else first provider). On provider change, fetch models lazily via
    `/api/ui/model-picker/models` (query key includes target+provider; staleTime 0; error/retry;
    404/empty handled).
  - Model search input + listbox filtered client-side by name/id (case-insensitive); option
    shows name, secondary id when different, context + `attachments`/`tools`/`reasoning` tags;
    ARIA combobox/listbox (`aria-expanded`, `aria-controls`, `aria-activedescendant`, option
    ids/aria-selected); ArrowUp/Down/Home/End/Enter/Escape; selecting emits
    `${provider.id}/${model.id}`. "Enter manually" closes and emits `manual()`. Do not overwrite
    current value on open.
  - No direct dependency on `SettingsRow` state; parent handles selection.
- `SettingsRow.vue` integration:
  - For `row.kind === "model"` and `row.text !== null`: add "Choose model" button (type=button)
    opening mounted-only-while-open `SettingsModelPicker`, and an "Enter manually"/picker toggle
    that reveals the existing `<input name="value">` + datalist. Non-model rows unchanged.
  - Opening picker keeps existing effective/own text; selecting sets `textValue` (same value the
    form input binds) and explicitly emits `dirty(row)`; closing without selection preserves
    value. Manual mode shows/focuses input; submit/inherit/clear behavior and server error
    handling unchanged. Row `warnings` (including existing `modelProviderWarning`) remain visible.
  - If current provider has no configured key, row still shows current value and warnings;
    picker options remain keyed-only.
- `SettingsProviderSection.vue` integration:
  - Add "Browse providers" button next to add-provider input opening
    `SettingsProviderPicker` (mounted only when open, labels from settings); pass existing
    `settings.providers.map(p => p.provider)` ids.
  - Dialog fetches `/api/ui/model-catalog/providers` on open (`staleTime: 0`, `enabled` open),
    merges client-side with existing ids (dedupe; catalog/custom name preferred), shows
    `Custom` badge, search input/listbox keyboard/ARIA, loading/error/retry/empty/unavailable
    states. Selecting fills the existing provider `<input name="provider">` value, focuses the
    key input, closes; no submit. Free-text typing and existing mutation remain unchanged.
    If catalog request fails, the dialog shows retry/unavailable and manual input still works.
- CSS: reuse `.dialog`, `.field/.label/.input/.select/.select-wrap`, `.empty-state/.error-state`,
  `.target-list/.target-option` patterns/tokens. If new classes are needed, add them in
  `src/http/styles.css` with existing variables only, ensure mobile settings layout and 44px
  touch targets. No SFC `<style>`, no `v-html`. Run `npm run build` + `npm run check:ui`.
- Tests:
  - New component tests for both dialogs (query gating/staleTime refetch on open, select emits
    value, keyboard/ARIA/focus return/backdrop/Escape if harness supports, loading/error/empty/
    unavailable states, provider picker fills input without submit).
  - Extend `ui/pages/SettingsPage.test.ts`: model picker flow (`apiQuery` paths with scope target +
    version header via `apiQuery` mock; select model -> dirty + Save posts exact `llm.model` value;
    manual fallback; existing/unknown value preserved; error/empty/unavailable; provider-key
    browse picks provider then save posts provider/key; arbitrary text still works); update label
    fixtures; adjust existing model-row `input[name=value]` tests to open manual mode.
  - Update `SettingsTelegramSection.test.ts`/`settings-view.test.ts` full-label fixtures; run
    `npm run typecheck:ui` and UI tests.

### Acceptance criteria
- Keyboard-operable accessible dialogs with focus return; all loading/error/empty/unavailable
  states; no secret leakage; manual entry works with no catalog/no keys; selected model updates
  dirty state and saves via existing settings route; provider-key selection fills input without
  submitting.
- UI typecheck, component/page tests, build, and `check:ui` pass.

---

## Phase D - E2E fixture, docs, record, gates, commit, push

### Boundaries
In scope:
- E2E fixture: add an in-memory `ModelCatalogSource` fake in `e2e/support/seed.ts` (deterministic
  providers/models, no network) and pass it through `e2e/support/server.ts` `HttpDeps`; extend the
  `SeedResult` return type/value with the fake catalog. Extend `e2e/spa-settings.spec.ts` or
  `e2e/settings.spec.ts` (SPA settings) with:
  - model picker shows only keyed providers (fixture seeds `deepseek` key; fake catalog also has
    an unkeyed provider e.g. `openai` that must not appear); picks a model, saves, API/UI reflects
    `deepseek/<model>`; manual fallback visible;
  - provider-key browse dialog shows merged known providers incl. `E2E LLM` custom and fills the
    provider input without submitting; add-key flow for custom provider then model picker shows
    its model (optional second assertion); keyboard/focus at least one dialog check;
  - no external network requests in fixture; new E2E should not rely on `models.dev`.
- Compose/deployment wiring:
  - `compose.yaml`: add `HANSE_MODEL_CATALOG_URL: ${HANSE_MODEL_CATALOG_URL:-https://models.dev/api.json}`
    to the coordinator `hanse` service `environment` (without this, an operator setting the
    documented `.env` variable never reaches the container because Compose defines environment
    explicitly and has no `env_file:`).
  - `test/release-config.test.ts`: add/update the Compose config assertion covering the
    `HANSE_MODEL_CATALOG_URL` pass-through and default.
- Docs:
  - `docs/current-state.md`: update settings/model-provider and state sections with the cache file
    (`<state>/hanse/model-catalog.json`), three `/api/ui/*` routes, credential-filtered picker +
    manual fallback, cache TTL/backoff/source URL, runtime-enrichment limitation, and the
    `HANSE_MODEL_CATALOG_URL` environment-table row; update the "free-form/datalist only"
    statements.
  - `docs/deployment.md`: outbound HTTPS to `models.dev` (or configured URL) in network
    requirements; `HANSE_MODEL_CATALOG_URL` env row/note; state cache mention/backup note if
    applicable.
  - `README.md`: add models.dev to network requirements.
  - `.env.example`: commented optional `HANSE_MODEL_CATALOG_URL` default example.
  - `docs/design/model-catalog-and-pickers.md`: update the header status to implemented/verified
    (journal 0075) after gates pass.
  - `docs/design/README.md`: update model-catalog entry status to implemented/verified (journal
    0075), design oracle PASS WITH FIXES, plan momus result.
  - `docs/plans/0062-model-catalog-and-pickers.md`: update the plan header/review status with
    the momus result and implemented/verified status.
  - `docs/plans/README.md`: add plan 0062 entry with implemented/verified status (journal 0075)
    and review results.
  - `docs/journal/README.md`: add 0075 entry; create `docs/journal/0075-model-catalog-and-pickers.md`
    with shipped summary, review notes/decisions, verification evidence (including
    `typecheck:e2e` and `check:sensitive` after staging), residual risks, commit hash/push result.
  - `docs/open-questions.md`: stage entry already present; keep it consistent with final record
    (add any final implementation decision if needed, none expected).
- Verification/gates (run after staging new files once final edits are done; rerun affected gates
  after any fix):
  - `npm run lint`
  - `npm run typecheck`
  - `npm run typecheck:ui`
  - `npm run typecheck:e2e`
  - `npm test` (if the container's default timeout/environment is flaky, record the exact
    command/options used, e.g. managed credential env unset/timeout override, and re-run the
    affected suites; do not mask real failures)
  - `npm run build`
  - `npm run check:ui`
  - `npm run check:sensitive` (after staging all new tracked files; `git grep` omits untracked
    files, so run this gate on the staged tree/index; keep unrelated worktree hunk/file unstaged)
  - `npm run test:e2e`
  - `git diff --quiet HEAD -- package.json package-lock.json` (after staging) confirms no new
    dependency.
- Commit/push (owner authorized):
  - Inspect `git status`, `git diff`, `git diff --cached --stat`; stage only this stage's files
    before running the staged-tree `check:sensitive` gate.
  - For `docs/design/README.md`, stage only the model-catalog entry hunk; do not stage the existing
    `docs/design/session-branch-worktrees.md` untracked file or its README hunk. Use a split patch
    or `git apply --cached` if needed; verify with `git diff --cached -- docs/design/README.md`.
  - Do not stage unrelated pre-existing changes/untracked files.
  - Commit: `feat(settings): add model catalog and credential-aware pickers`
  - Push current branch (`main`) to `origin`; report remote result and final commit SHA.

### Acceptance criteria
- All verification gates pass including `typecheck:e2e` and `check:sensitive` after staging;
  no real external network in tests/E2E; no dependency changes.
- `compose.yaml` passes `HANSE_MODEL_CATALOG_URL` with default and `test/release-config.test.ts`
  covers it.
- E2E proves picker selection/save, keyed-only visibility, provider-key suggestion/fill, manual
  fallback; docs/indexes/journal match behavior.
- `serveCommand` dependency/stop wiring is proven by a non-optional test; `handleUiApi` direct
  calls for the new paths return `undefined`.
- Commit contains exactly the stage files; push succeeds; no unrelated session-branch-worktrees
  hunk/file included.

## Test matrix

| Requirement | Tests / evidence |
| --- | --- |
| R1 catalog + custom merge | `test/model-catalog.test.ts` (normalize, merge, shadowing), HTTP tests, E2E fake catalog |
| R2 credential-aware filtering by target scope | `test/model-catalog-http.test.ts` (global/project/app key scope matrix, host auth, missing/cleared/error), UI tests |
| R3 existing `llm.model` string/save/scopes | `ui/pages/SettingsPage.test.ts` (`/api/settings` payload), E2E save/reload, no settings schema changes |
| R4 provider-key suggestions + free text | `test/model-catalog-http.test.ts`, provider dialog tests, `SettingsPage.test.ts`, E2E |
| R5 manual fallback / preserve unknown values | picker/row tests (manual toggle, current unkeyed/long value), server validation unchanged tests |
| R6 bounded resilient server cache | `test/model-catalog-service.test.ts` (TTL/backoff/ETag/caps/source mismatch/corrupt/stop), HTTP failure degradation |
| R7 no secrets / cookie-only UI | `test/model-catalog-http.test.ts`, `test/ui-props-auth.test.ts`, serialized response assertions, check:sensitive |
| R8 no migration/new dependency | `git diff --quiet HEAD -- package.json package-lock.json`; migration tests unchanged; no schema file changes |
| R9 UI accessibility/design/tests | picker component tests (keyboard/ARIA/focus), `SettingsPage.test.ts`, E2E, `npm run check:ui`, `DESIGN.md` token review |

## Rollout and compatibility

- Purely additive cache file, module, routes, labels, and picker components; no DB migration, no
  agent restart marker/settings hash change, no launch overlay change. Existing settings API and
  custom provider routes remain unchanged.
- Cache file is derived and safe to delete; old coordinator ignores it. New coordinator serves
  manual entry/custom provider fallback when origin is unavailable. No data backfill.

## Risks and mitigations

- **Network in tests/E2E**: inject `fetchImpl`/fake `ModelCatalogSource`, no startup fetch; verify
  no real outbound calls; timeout/abort paths unit-tested.
- **Untrusted catalog data / parser DoS**: streaming 16 MiB cap, provider/model count caps,
  reject whole snapshot on caps, control-char/prototype/ID-length validation, ignore unknown
  fields, Map/array construction; warnings bounded.
- **Cache safety/correctness**: atomic 0600 writes, bounded read, source/version/ETag/timestamp
  validation, future timestamp clamp, last-known-good retention, stale-while-revalidate,
  single-flight + 15m backoff; cache failures non-fatal.
- **Credential leakage/filter bypass**: server-side `SettingsService.resolve(target)` +
  `providerConfigured` filter; `/models` re-checks configured+known; no keys/host-auth in responses;
  cookie-only UI routes.
- **UI regression/undefined value**: model row keeps manual input and all existing actions; only
  `kind === "model"` gets picker UI; dirty emission tested; unkeyed/unknown current values are
  never auto-replaced.
- **UI accessibility/clipping**: native dialog top-layer pattern like TargetSelector; keyboard/
  focus/ARIA tests; reusable token styles; no SFC style; mobile width/touch checks.
- **Fixtures/labels blast radius**: additive label group mirrored in server/UI; update every
  fixture compile error; adjust existing model-row tests for manual toggle.
- **Staging unrelated changes**: split `docs/design/README.md` hunk; verify staged diff before
  commit; leave `session-branch-worktrees` file/hunk untouched.
- **Container test flakiness**: record any environment/timeout workaround accurately; fix only
  stage regressions.

## Review

### Round 1 (`momus`, 2026-12-23): OKAY WITH FIXES

No blockers. Three majors and five minors were folded into revision 2:

**Majors**

1. **Compose env wiring omitted.** The plan documented `HANSE_MODEL_CATALOG_URL` in deployment
   docs/.env.example but did not pass it into the `hanse` service; added `compose.yaml`
   pass-through default, `test/release-config.test.ts` assertion, and Phase D scope/acceptance.
2. **`UI_API_PATHS` fallthrough contract bug.** Adding the new paths to `UI_API_PATHS` without an
   explicit guard could make direct `handleUiApi` calls fall through to the `/projects` response;
   added an early `return undefined` for `isModelCatalogUiPath(request.path)` and a direct-handler
   test.
3. **Missing `typecheck:e2e` gate.** E2E TypeScript is not covered by root typecheck and CI runs
   `typecheck:e2e`; added it to bindings, Phase D gates, and acceptance/record evidence.

**Minors**

1. Normalizer skip counts: changed `normalizeCatalog` return to include skipped provider/model
   counts and specified one bounded `model_catalog_invalid` warning with tests.
2. Made the `serveCommand` model-catalog dependency/stop wiring test mandatory (not “if
   practical”).
3. Required `check:sensitive` to run after staging new files (`git grep` omits untracked files)
   while excluding the unrelated worktree hunk/file.
4. Added explicit status updates for the design header/plan header and `SeedResult` naming.
5. Removed unresolved rhetorical wording by fixing deterministic id ordering and exact provider
   query lookup/404 behavior.

Verdict: **OKAY WITH FIXES**; findings folded into revision 2. Plan review gate cleared;
implementation permitted.
