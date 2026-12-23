# Design - Model catalog and credential-aware provider/model pickers

Status: **implemented and verified** (journal 0075) - design review round 1 (`oracle`) PASS WITH
FIXES (2 majors, 7 minors folded into revision 2); plan review round 1 (`momus`) OKAY WITH FIXES
(findings folded into revision 2).
Date: 2026-12-23.
Scope: a coordinator-owned cached `models.dev` catalog, merged with Hanse's global custom model
providers, plus searchable settings pickers for `llm.model` and the provider-key provider field.
Out of scope: implementation in this document; database schema changes; model auto-discovery;
changing `llm.model` storage/validation; per-project/app provider definitions; opencode upgrades.

## 1. Problem

An operator configuring `llm.model` must type a `provider/model` string from memory. The row's
datalist is populated only from Hanse's custom `model_providers` entries
(`src/http/props/settings.ts:1733-1740`); the bundled providers and models known to opencode are
invisible in settings. The provider-key form likewise asks for a free-text provider id
(`ui/components/SettingsProviderSection.vue:242-269`), so the same identifier is typed repeatedly
and easy to misspell.

`opencode` already knows a large catalog. The coordinator should provide the same kind of discovery
inside settings without depending on a running application: show known providers and models
(including Hanse custom providers), and restrict the model picker to providers that actually have a
configured credential for the settings target being edited.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | The coordinator exposes a merged provider/model catalog built from `models.dev` and Hanse's global `model_providers` registry. |
| R2 | The `llm.model` settings picker shows only providers with an effective configured credential at the current settings target (global/project/application), and their models from the merged catalog. |
| R3 | Selecting a model from the picker writes the same `provider/model` string to `llm.model` through the existing settings mutation; storage, scope resolution, inherit/clear behavior, and restart semantics are unchanged. |
| R4 | The provider-key "add provider" form offers searchable suggestions from the merged known-provider list (catalog plus custom plus already-listed ids), while still allowing an arbitrary typed provider id. |
| R5 | Manual free-text entry remains available for both `llm.model` and the provider-key provider field. Existing values that are not in the catalog or have no configured key are preserved and keep their current warnings; never silently replaced or rejected. |
| R6 | Catalog acquisition is server-side, independent of any running app, bounded, cached durably, and degrades without blocking settings edits. |
| R7 | No provider key, host-auth content, or other secret enters catalog caches, props, API responses, logs, or rendered HTML. |
| R8 | No new npm dependency and no database migration. Existing launch/config overlay and settings files are untouched. |
| R9 | The new pickers follow the existing settings console visual/accessibility patterns (native dialog, keyboard listbox, focus return, loading/error/empty states) and are documented and tested. |

## 3. Verified upstream facts (2026-12-23)

- The repository pins `opencode` `1.19.3` (`Dockerfile:6`). In that source, `ModelsDev` fetches
  `${Flag.OPENCODE_MODELS_URL || "https://models.opencode.ai"}/api.json` and validates it against a
  provider/model schema (`packages/core/src/models-dev.ts`); the provider service then enriches the
  per-instance result with config-defined providers/models, env/auth credentials, plugin auth, and
  provider-specific custom loaders (`packages/opencode/src/provider/provider.ts`).
- Byte-for-byte comparison on 2026-12-23: `https://models.opencode.ai/api.json` and
  `https://models.dev/api.json` both returned 7,441,580 bytes with SHA-256
  `720e544baf75f76ce0d6a4a0953ed7f39ff49444422e73549e94f617d6565063`, containing 330 providers
  and 10,773 models. The largest provider has 590 models. The response supports ETag/304 and is
  served through Cloudflare with `access-control-allow-origin: *`.
- opencode's runtime enrichment is per-instance: for example, the `opencode` loader hides paid
  models when no auth/env key exists, and several provider loaders adjust env/options or discover
  models from the authenticated service. Those runtime details are not part of the shared catalog.
- Hanse already owns the non-catalog inputs: `model_providers` (global custom definitions projected
  into `OPENCODE_CONFIG_CONTENT.provider`) and effective provider credentials (`provider_keys` +
  host auth), resolved by `SettingsService` (`src/settings/service.ts:577-692`) and exposed as
  `ResolvedSettings.providerKeys` (`src/settings/provider-keys.ts:177-225`).
- Fetching from a *running app's* opencode would require a running app, would differ by app, would
  be stale until restart after custom-provider changes, and would expose per-instance auth-derived
  state for an admin picker. The shared catalog source is available directly, and Hanse already
  owns the two things that must be overlaid on it (custom providers and credentials).

## 4. Alternatives

| Alternative | Cost | Risk | Verdict |
| --- | --- | --- | --- |
| Do nothing; keep free-text fields | None | Operators must memorize exact ids; the two halves of provider setup remain disconnected | Rejected |
| Read a running app's opencode `/provider` or `/config/providers` | Medium | Not available with no running app, stale after config changes/restart, per-app differences, mixes auth/runtime state into admin UI | Rejected |
| Browser fetches `models.dev` directly | Low | No shared cache, browser network/CORS dependency, duplicated parsing per page, no server-side credential filter | Rejected |
| Bundle a static catalog into a release | Low | Stales between releases; adds a large generated artifact; no refresh path | Rejected as primary (a future offline fallback if needed) |
| Normalized catalog tables in SQLite with a migration | High | Derived data, migration/index maintenance, no query need beyond in-memory filtering | Rejected |
| Coordinator-side cached fetch of `models.dev` + custom overlay + credential filter | Medium | One outbound network dependency, bounded cache/parser, small new module | **Selected** |

Selection is also based on the owner's 2026-12-23 direction: use `models.dev` directly if opencode
does not enrich the catalog; enrich on Hanse's side with custom providers; show only providers
with configured credentials in model selection; cache parameters are an implementation decision.

## 5. Decisions

### D1 - Source and fetch

- Default source URL: `https://models.dev/api.json`, overridable with `HANSE_MODEL_CATALOG_URL`
  (validated absolute `http:`/`https:` URL without credentials; invalid value warns and falls back
  to the default, using the repository's per-service config-resolver idiom).
- `ModelCatalogService` accepts injectable `fetchImpl`, `now`, `logger`, and cache path for tests.
  It uses `AbortSignal.timeout(15_000)` and `redirect: "error"`, sends `Accept: application/json`,
  and sends `If-None-Match` when a cached ETag exists.
- The response body is streamed with a hard cap of 16 MiB; an overflow aborts the response and is
  treated as a refresh failure. One in-flight refresh is shared by concurrent readers.
- No startup or periodic fetch timer. The first catalog-backed settings request triggers loading
  (disk cache synchronously/lazily, then a refresh if needed). This keeps `serve` startup and
  `commands` tests free of network side effects. If the process shuts down while a fetch is in
  flight, `stop()` aborts it.

### D2 - Durable cache and refresh semantics

- Cache file: `<coordinatorStateDir(stateHome)>/model-catalog.json` (derived data; no DB migration).
  Written with the repository's same-directory temp-file + fsync + rename pattern, mode `0600`.
  The normalized snapshot is capped at 16 MiB; reads use the same 16 MiB bound and an oversized
  file is treated as invalid. On load, the file is accepted only when the JSON parses, the schema
  version matches, `source` equals the currently configured URL, `etag` is `null` or a <= 1024
  character printable header value without CR/LF/control characters, and both timestamps parse as
  ISO dates. A `checkedAt` in the future is clamped to `now` so a skewed or corrupt cache cannot
  pin freshness indefinitely. Corrupt, unknown-version, mismatched-source, or schema-invalid cache
  files are ignored (a mismatched source never reuses the old ETag) and replaced after a successful
  fetch.
- Snapshot shape (versioned):
  ```ts
  interface StoredCatalog {
    version: 1;
    source: string;
    etag: string | null;
    fetchedAt: string; // ISO time of the last 200 response that changed content
    checkedAt: string; // ISO time of the last successful 200/304 validation
    providers: CatalogProvider[];
  }
  ```
- Constants, exported for tests:
  - `CATALOG_TTL_MS = 24 * 60 * 60 * 1000` (24 h before revalidation)
  - `CATALOG_RETRY_MS = 15 * 60 * 1000` (failure backoff)
  - `CATALOG_TIMEOUT_MS = 15_000`
  - `CATALOG_MAX_BYTES = 16 * 1024 * 1024`
  - `CATALOG_MAX_PROVIDERS = 1000`
  - `CATALOG_MAX_MODELS = 50_000`
  - `CATALOG_MAX_MODELS_PER_PROVIDER = 2000`
- Status vocabulary in API responses: `fresh` (snapshot within TTL), `stale` (snapshot exists but
  is past TTL or its refresh failed/is in progress), `unavailable` (no valid snapshot).
- Reads:
  - Fresh snapshot: return it without network.
  - Stale snapshot: return it immediately and trigger one background refresh. A 304 updates
    `checkedAt` and persists the updated snapshot atomically; a 200 replaces the snapshot and
    rewrites the cache. If the source URL changed, the old snapshot is discarded instead of served
    or revalidated against the new source.
  - No snapshot: await the single-flight refresh, bounded by the fetch timeout; on success return
    fresh data, on failure return `unavailable`.
- Failure backoff: after a failed refresh, no new refresh is attempted until `now + 15 min`; a
  last-known-good snapshot stays readable as `stale`. Cache write failures are logged and do not
  fail the response. No snapshot plus an active backoff returns `unavailable` immediately.
- `stop()` aborts an in-flight fetch and swallows its result; shutdown does not need to persist it.
- Refresh failures never delete the previous snapshot and never fail a settings mutation.

### D3 - Normalized catalog and bounds

Normalize models.dev's v1 response into a minimal, UI-facing shape, ignoring unknown fields:

```ts
interface CatalogModel {
  id: string;
  name: string;
  context: number;
  output: number;
  attachment: boolean;
  reasoning: boolean;
  toolCall: boolean;
}

interface CatalogProvider {
  id: string;
  name: string;
  models: CatalogModel[];
}
```

- Provider/model ids must be usable in `llm.model`: trim; non-empty; no control characters; id
  bounds are provider id <= 128 chars with no `/` or whitespace and model id with no whitespace;
  composed `provider/model` <= 256 chars (matching `src/settings/registry.ts:28-32` and the
  control-character rule of `validateProvider` in `src/settings/service.ts:153-176`). Invalid
  entries are skipped; duplicate model ids within a provider are kept once (first occurrence).
- Display names trim; blank names or names containing control characters fall back to the id and
  are capped at 200 characters.
- `limit.context`/`limit.output` must be finite positive integers in `1..1_000_000_000`; a model
  with a missing/invalid limit is skipped. `attachment`/`reasoning`/`tool_call` are booleans when
  present; absent or non-boolean values normalize to `false`. Cost/modalities/family/etc. are
  intentionally not stored in this first version.
- Prototype-key ids are rejected/skipped; parsing builds arrays/Maps, never assigns external keys
  onto a normal object.
- Top-level non-object data, zero valid providers, or any cap exceeded (provider count above
  `CATALOG_MAX_PROVIDERS`, total model count above `CATALOG_MAX_MODELS`, or any single provider
  above `CATALOG_MAX_MODELS_PER_PROVIDER`) rejects the whole snapshot and keeps the previous
  snapshot. Individual malformed provider/model entries below those caps are skipped and counted
  in one warning log per refresh. Over-cap data is never silently truncated.
- Capability defaults are intentionally asymmetric: an absent catalog boolean normalizes to
  `false`, while a custom model's omitted `toolCall` follows opencode's default `true` (D4). Tests
  cover absent and explicit `true`/`false` for both sources.

### D4 - Merge rule: custom overlay wins

- `mergeProviders(catalog, custom)` is a pure, keyed merge:
  - start with catalog providers (source `"catalog"`);
  - for each Hanse custom provider with the same id, replace the entry with the custom provider
    (source `"custom"`): its name and **models map are authoritative**, matching opencode's verified
    overlay precedence (`docs/design/custom-model-providers.md`, P10/§3);
  - custom providers with new ids are added; catalog providers without a custom entry are kept.
- Custom model conversion: `id`, name (fallback id), `context = limit.context`,
  `output = limit.output`, `attachment = attachment === true`, `reasoning = reasoning === true`,
  `toolCall = toolCall ?? true` (opencode's default; intentional asymmetric default versus catalog
  booleans, see D3), model list sorted by id. Catalog list sorted by id; provider list uses the
  same deterministic order so responses are stable for tests.
- No mutation of either source object.

### D5 - Credential-aware filtering

- "Configured credential" for the model picker is the effective `ResolvedSettings.providerKeys[id]`
  status at the requested settings target: include `state === "set"` and `state === "host"`;
  exclude `missing`, `cleared`, and `error`. This reuses the existing provider-key semantics
  (`src/http/props/settings.ts:1052-1058`) rather than creating a second auth model.
- Scope rules follow settings resolution: global target sees global keys + host auth; project
  target sees global + project + host auth; application target sees global + project + app + host
  auth. A narrower key overrides a wider key; a cleared row suppresses wider/host auth; an error
  does not fall back to host auth.
- A provider appears in the model picker only when it is both (a) configured as above and (b)
  present in the merged catalog with at least one model. A keyed provider with no known model
  definition is omitted from the picker and remains reachable through manual entry.
- `/api/ui/model-picker/models` re-checks the keyed-provider condition server-side; a provider that
  is not configured for the target (or unknown) returns `404`. Public catalog metadata is still
  never combined with unconfigured provider ids in the picker response.
- Host auth of type `oauth`/`wellknown` is still considered configured; the existing
  `modelProviderWarning` continues to warn after selection that it is not an API key and may fail
  to authenticate. No new warning/status vocabulary is introduced.

### D6 - HTTP contracts (all human cookie-only UI endpoints)

All three are added to the `/api/ui/*` allowlist (`UI_API_PATHS` in `src/http/spa.ts`) and use
`authorizeUiRead` (cookie-only human; bearer gets `403 cookie_required`; agent tokens `403`;
anonymous `401`) plus `requireUiVersion` (`409 ui_reload_required`) and `Cache-Control: no-store`.
They are GET-only. Because `handleUiApi` is synchronous and the first catalog request may await an
initial fetch, add an awaited async handler `handleModelCatalogUiApi` (new `src/http/model-catalog.ts`)
invoked from `src/http/server.ts` beside the existing async `handleAppUiApi` dispatch, before the
synchronous `handleUiApi` and body-read path. It performs `authorizeUiRead` then `requireUiVersion`
in the same order, returns `undefined` for non-GET/unknown paths so the existing fallthrough is
unchanged, and never lets catalog failures become 5xx responses.

1. `GET /api/ui/model-catalog/providers`
   - `200 { status, updatedAt, providers: [{ id, name, source }] }`
   - Merged catalog + custom summaries (all known providers); used by the provider-key picker.
   - `status` is `fresh|stale|unavailable`; `updatedAt` is `fetchedAt` or `null`.
   - When no external catalog exists (fetch failed/no cache), the endpoint still returns `200` with
     `status: "unavailable"` and all valid custom-provider summaries in `providers`; only the
     external catalog contribution is empty.
   - No `settings` dependency required; `modelCatalog`/`modelProviders` absent yield empty lists.

2. `GET /api/ui/model-picker?scope=global|project|app[&project=<id>][&app=<key>]`
   - Parses/validates the target with the same helpers/statuses as `/api/ui/settings`:
     `400` invalid target, `404` unknown project/app, `503` when settings are not configured.
   - `200 { status, updatedAt, providers: [{ id, name, source }] }` for keyed providers only.
   - Each provider has at least one merged model; unkeyed/unknown providers are omitted. When the
     external catalog is unavailable, keyed custom providers with models are still returned (only
     the external catalog contribution is empty).

3. `GET /api/ui/model-picker/models?scope=...[&project][&app]&provider=<id>`
   - Same target validation and `503` settings check. Missing/empty `provider` -> `400`.
   - `404 { error: "not found" }` unless `provider` is a configured provider at the target and has
     merged models.
   - `200 { status, updatedAt, provider: { id, name, source }, models: CatalogModel[] }`.
   - Model entries use the normalized fields from D3 (custom models converted the same way).

`updatedAt`/`status` let the UI show a non-blocking unavailable notice and keep manual entry
available; catalog failure never becomes a 5xx response.

### D7 - UI/UX

Shared picker pattern (native `<dialog>` + searchable listbox, following
`ui/components/TargetSelector.vue` and `ui/components/SettingsConfirmDialog.vue`):

- **Model selector (`SettingsRow.vue` when `row.kind === "model"`)**:
  - Keep the existing `llm.model` row semantics (`set`/`inherit`/`clear`, dirty tracking, Save
    action). Add a "Choose model" trigger showing the current value; it opens a native dialog.
  - Dialog: load keyed providers on open (`/api/ui/model-picker`); show a labeled provider
    `<select>` (native, keyboard type-ahead; initialized to the current provider when present,
    otherwise the first provider). Load that provider's models lazily
    (`/api/ui/model-picker/models`, cached per target/provider in Vue Query) and render a
    search input + listbox filtered by model name/id. Selecting an option (click or Enter) sets
    the row's pending value to `${provider}/${model}` and closes the dialog; the operator still
    clicks Save to persist through `POST /api/settings` (no auto-save).
  - Model option shows name, secondary id when different, and compact metadata: context window
    and capability tags (`attachments` for `attachment`, `tools` for `toolCall`, `reasoning`;
    only where true). Loading (`role=status`), error with Retry (`role=alert`), and empty states
    are explicit.
  - Always expose an "Enter manually" action that closes the dialog and reveals the existing
    free-text input (with its current datalist suggestions), preserving legacy/unknown values.
    If the dialog has no keyed providers, show an empty state instructing the operator to add a
    provider key in the Providers block (same pane) or enter manually.
  - Selecting an option updates the same local value state as the text input and explicitly emits
    `dirty` (programmatic value assignment does not fire a DOM `input` event), so the row's
    "Unsaved changes" indicator and Save flow stay in sync. It does not save automatically.
  - If the current value's provider/model is not in the keyed options, the row keeps showing it and
    the existing `modelProviderWarning`; opening the picker never overwrites it until the
    operator selects a new option. A 404/error for a previously selected provider shows the error
    state with Retry (or manual entry), never crashes.
  - Keyboard/focus: dialog `showModal()`, `aria-labelledby`, search input as combobox with
    `aria-controls`/`aria-expanded`/`aria-activedescendant`, Arrow/Home/End/Enter/Escape handling,
    backdrop click/Escape closes, focus returns to the trigger. No inline popover inside the
    fixed-height settings console (avoids clipping).
- **Provider-key form (`SettingsProviderSection.vue`)**:
  - Keep the editable provider input and the existing form/mutation. Add a "Browse providers"
    action next to it that opens a searchable native-dialog list sourced lazily from
    `/api/ui/model-catalog/providers`, merged client-side with ids already present in
    `settings.providers`. Options show name + id and a `Custom` marker for custom providers.
  - Selecting a provider fills the provider input and moves focus to the key field; it does not
    submit. Typing an arbitrary id remains valid. If the catalog is unavailable, the dialog
    still shows known/custom/existing suggestions or an unavailable notice, and typing works.
- **Labels**: add the new picker trigger/dialog/state strings to the server-built `labels` object
  (`src/http/props/settings.ts`) and its UI mirror (`ui/settings-types.ts`), rather than hardcoding
  duplicate copy across components. All existing settings fixture helpers/tests get the additive
  fields.
- **Visuals**: reuse existing `.dialog`, `.field`/`.label`/`.input`/`.select`/`.select-wrap`,
  `.empty-state`, `.error-state`, and `.target-*` listbox styles/tokens from
  `src/http/styles.css` / `DESIGN.md`. Add any missing classes there using existing semantic
  variables only; no SFC `<style>`, no `v-html`, no new visual language. Respect the mobile
  settings layout (`styles.css:10469+`) and 44px touch targets (`target-option` pattern).
- **Caching in the client**: picker queries are lazy and the dialog content is mounted only while
  open (`v-if` on the open state), so each open remounts and fetches fresh data with
  `staleTime: 0` and `retry: false` (provider summaries keyed by target, models keyed by
  target+provider). Thus a provider key or custom definition changed since the last open appears on
  the next open without relying on a cross-open cache. Loading/error states have explicit Retry.
- **No mutation from the catalog UI**: the picker only feeds existing row/form values; the
  provider-key picker selection fills the provider input and updates its form value but does not
  submit or add a key.

### D8 - Security and failure behavior

- Catalog responses are public data; still validate/bound them before use and never inject HTML.
  Vue interpolation escapes names; no `v-html`.
- Provider credential status is only used server-side for filtering. API responses contain no
  keys, host-auth types/content, or provider-key scopes; existing `providerKeys` prop handling is
  unchanged.
- `HANSE_MODEL_CATALOG_URL` is operator-configured; validate URL shape and fall back on invalid
  input. Requests send no credentials. `redirect: "error"` prevents an unexpected host jump; the
  16 MiB/structural caps and timeout bound the resource use.
- Cache file lives in coordinator state (not mounted into app containers), mode `0600`, atomic
  replace; a manual DB/app write cannot influence it. Invalid JSON/cache is ignored.
- Failure modes: DNS/TLS/HTTP errors, timeout, oversized body, 304, malformed JSON, missing
  fields, over-cap counts, disk read/write failures. Every failure keeps the last-known-good
  snapshot when present, logs one bounded warning, and enters the retry window; with no snapshot,
  endpoints return `unavailable` and the UI falls back to custom providers/manual input.

### D9 - Wiring and compatibility

- New module `src/model-catalog/` (types, normalization/merge pure helpers, service); no DB
  migration and no changes to `src/settings/`, `src/model-providers/` storage, launch overlay,
  auth reconciliation, or settings mutation endpoints.
- HTTP additions: `src/http/model-catalog.ts` with async `handleModelCatalogUiApi`; its awaited
  dispatch is placed in `src/http/server.ts` beside `handleAppUiApi`, before `handleUiApi` and
  the synchronous body-read path. Exact store paths are added to `UI_API_PATHS`
  (`src/http/spa.ts`); auth/version/no-store match the existing `/api/ui/*` contract.
- `HttpDeps` gains an optional `modelCatalog` dependency (`src/http/handler.ts`); optional keeps
  existing fixtures/tests compiling. `serveCommand` constructs `ModelCatalogService` with
  `path.join(coordinatorStateDir(ctx.stateHome), "model-catalog.json")` and the resolved
  `HANSE_MODEL_CATALOG_URL`, passes it to `createHttpServer`; `stopBackground` calls its `stop()`
  to abort an in-flight fetch. No background timer is started.
- Existing `/api/ui/settings` payloads and `/api/settings*` mutation responses stay valid; only
  additive picker label fields and the client-side model picker UI change. Old clients ignore the
  new fields. The new `/api/ui/*` paths are additive; no SPA route is added.
- The cache file is ignored/refetched by a downgraded coordinator and by a source URL change; no
  schema guard or restart requirement is introduced. No automatic agent restart is triggered by
  catalog refresh.

## 6. Interfaces and data flow

```
settings UI (model dialog / provider dialog)
  -> GET /api/ui/model-picker[...]                 -> SettingsService.resolve(target) + ModelCatalog + ModelProviderService
  -> GET /api/ui/model-picker/models?provider=...  -> same, filtered to configured providers
  -> GET /api/ui/model-catalog/providers           -> ModelCatalog + ModelProviderService
  -> existing POST /api/settings { key: "llm.model", value: "provider/model" }
  -> existing POST /api/settings/provider { provider, key, action: "set" }
```

`ModelCatalogService` dependencies:
- `url` (default models.dev, env override), `cacheFile`, `fetchImpl`, `now`, logger.
- Public methods: `snapshot(): Promise<CatalogView>` (normalized providers + status/updatedAt,
  applying load/refresh/backoff), `stop(): void`.
- Pure helpers in the module: `normalizeCatalog(raw)` and `mergeProviders(catalog, custom)`.
  Credential filtering is a small pure helper taking a `Set<string>` of configured provider ids
  and lives with the HTTP projection, reusing `ProviderKeyStatus` semantics.

Provider/model data flow for the model row:
1. Operator opens "Choose model"; client requests keyed provider summaries for the current target.
2. Selects a provider -> client requests that provider's normalized models.
3. Selects a model -> row pending value becomes `<providerId>/<modelId>`; Save uses existing
   `POST /api/settings` path. No new mutation route.

## 7. Non-goals

- Per-project/application provider definitions; editing catalog providers in Hanse.
- Model auto-discovery from a provider's `/v1/models`; arbitrary npm adapters, custom headers,
  OAuth login, provider enable/disable.
- Changing `llm.model` format/validation, making the picker a closed enum, or blocking manual
  entry/unconfigured values.
- Reading provider/model data from running opencode instances; replacing opencode's own catalog
  fetch/loaders; upgrading opencode.
- Reproducing opencode's runtime model availability/derivation in the picker: provider loaders may
  hide models unless plan/auth/env applies, change options, or discover models dynamically. The
  picker reflects the merged static catalog + custom definitions filtered by Hanse credential
  presence; the existing host-auth warning remains the only extra auth signal.
- Showing cost/family/modalities or advanced filtering/capability search in the picker.
- Pickers for the DeepSeek web-tool provider field or master-agent management.
- A bundled static catalog or a database-backed catalog store (revisit only if offline installs
  require a seeded snapshot).
- Changing collision-warning sets for custom providers (existing curated list remains).

## 8. Rollout and backward compatibility

- Additive cache file and API endpoints; no migration, no restart marker, no settings-hash
  change. Existing settings pages continue to work if the catalog fetch fails.
- First use without a cache may wait for one bounded fetch; subsequent fresh reads are memory-only.
  Stale reads return immediately while one refresh runs.
- Downgrade ignores the cache file and new routes; existing data is untouched.
- Deployment docs/README network requirements add outbound access to `models.dev` (or the
  configured catalog URL); state docs note the cache file. Because the source is public,
  no credentials are required.
- Documentation updates in the implementation stage: `docs/current-state.md` (cache file, routes,
  credential-aware picker behavior, runtime-enrichment non-goal), `docs/deployment.md` (network
  egress and `HANSE_MODEL_CATALOG_URL`), `README.md` (network requirements),
  `.env.example` (commented optional URL), and the design/plan/journal indexes,
  `docs/open-questions.md` stage decisions, plus the stage journal record.

## 9. Quality attributes

| Scenario | Mechanism |
| --- | --- |
| When settings open, no catalog request is made until a picker dialog opens. | Lazy Vue Query fetches gated on dialog open; no startup fetch/timer. |
| When the cache is fresh, both picker endpoints return from memory without an outbound request. | `checkedAt` TTL check in `ModelCatalogService`; ETag/304 only after 24h. |
| When the catalog is stale, the first request returns cached data immediately and at most one refresh runs. | Stale-while-revalidate + single-flight `#pending` promise. |
| When the origin times out, returns non-2xx, or exceeds 16 MiB, a cached snapshot remains usable (`stale`) and no retry occurs for 15 min. | Last-known-good memory/file snapshot, bounded stream read, `nextAttemptAt`. |
| When no cache exists and the origin fails, `/api/ui/model-picker` returns `200` with `status: "unavailable"` and no external catalog models; keyed custom providers still appear, and settings save/manual entry still work. | Graceful snapshot response, manual fallback UI, no 5xx from catalog failures. |
| When `HANSE_MODEL_CATALOG_URL` changes, the old snapshot/source/ETag is ignored rather than served or revalidated. | Cache-load `source === configuredUrl` check; discard on mismatch. |
| When a 304 refresh succeeds, `checkedAt` is persisted atomically so a restart does not revalidate immediately. | Atomic snapshot rewrite on 304; cache load validates timestamps/ETag/size. |
| When the cache file is corrupt/oversized/mismatched or has invalid ids/timestamps, it is ignored with a warning and the old in-memory snapshot stays usable. | Bounded cache read + load validation; failure isolation. |
| When a provider key is missing/cleared/error or scoped out, that provider never appears in picker providers or models responses. | Server-side `SettingsService.resolve(target).providerKeys` filter; `/models` re-check. |
| When a catalog or custom model has invalid control characters/prototype ids/limits, or the snapshot exceeds a count cap, it is skipped or the whole snapshot is rejected; no partial over-cap snapshot is served. | Bounded normalizer + cap rejection + per-entry skip rules; warning counts. |
| When a custom provider has the same id as a catalog provider, its name/models replace the catalog entry; other catalog providers remain. | Keyed `mergeProviders` overlay with custom shadowing and deterministic ordering. |
| When `llm.model` is selected in the picker, the row value matches the chosen `provider/model`, the dirty indicator is set, and Save posts the existing settings payload; manual entry remains. | Explicit `textValue`/`dirty` update in the dialog handler; existing `mutateRow` path; manual-input tests. |
| When an operator opens the model dialog with no keyed providers, the empty state explains how to add a key and manual entry remains usable. | Empty-state branch + row manual input fallback. |
| When a dialog is keyboard-driven, focus is trapped, arrow/Home/End/Enter select, Escape closes, and focus returns to the trigger. | Native `<dialog>.showModal()` + listbox/combobox ARIA/keyboard handling patterned on `TargetSelector.vue`. |
| When an agent token or bearer-only client calls the new routes, it receives 403/401; a stale UI gets 409; responses are no-store; no keys/host-auth values appear. | `UI_API_PATHS` + `authorizeUiRead` + `requireUiVersion`; no secrets in DTOs; serialized-response assertions. |
| When the catalog refresh produces corrupt JSON or structural over-cap data, the previous snapshot/cache remains in use and the daemon stays healthy. | Pure bounded normalizer; reject-on-over-cap; file validation/skip; atomic replace only on success. |
| When `npm run` verification runs, no test makes a real external network call. | Injectable `fetchImpl`; temp cache paths; deterministic fixtures; fake catalog injected into E2E fixture. |

### Verification coverage

- Normalizer/merge unit tests: valid/minimal catalogs, missing/extra fields, invalid limits/ids,
  control characters, prototype keys, duplicate models, all cap boundaries (including per-provider
  overflow), custom shadowing, absent-vs-explicit booleans for both sources, deterministic order.
- Cache/service tests: source mismatch, size/ETag/timestamp validation, corrupt/oversized cache,
  fresh/stale/unavailable statuses, ETag/304 persistence, TTL and 15-minute backoff boundaries,
  single-flight concurrency, stale-while-revalidate, no-cache failure, last-known-good retention,
  cache write failure, `stop()` abort, timeouts/prototype-safe parsing.
- HTTP tests: cookie/bearer/agent/anonymous auth matrix, UI-version `409`, `Cache-Control: no-store`,
  `400`/`404`/`503` target/provider cases, global/project/app credential scope matrix, missing
  dependencies, no-secret response assertions, and async dispatch through `server.ts`.
- UI tests: dialog lazy load, provider/model search and keyboard/focus/ARIA, loading/error/empty
  states, 404 for a removed provider, selection updates value+dirty, manual fallback/current
  unkeyed value preservation, provider-key dialog fill-without-submit and free-text, refetch on
  open after a key/custom-provider change.
- E2E fixture: inject a deterministic fake catalog (no network), seed configured keys/custom
  provider, pick a model through the dialog and save, verify unkeyed providers are hidden, exercise
  the provider-key suggestions and manual fallback.
- Docs checks above; `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm test`,
  `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e`.

## 10. Open questions

None. Owner decisions recorded 2026-12-23:
1. Source directly from models.dev (opencode's catalog is the same upstream data; Hanse overlays
   its own custom providers and credentials).
2. Model picker shows only providers with configured credentials.
3. Cache parameters and manual-entry fallback are implementation decisions.
4. Full feature cycle including commit and push authorized.

## 11. Review

### Round 1 (`oracle`, 2026-12-23): PASS WITH FIXES

No blockers. Two majors and seven minors were folded into revision 2:

**Majors**

1. **Cache-load validation (D2/D8).** Added source equality (`source === configuredUrl`, mismatched
   cache discarded without reusing ETag), a 16 MiB cache read bound, ETag/timestamp validation,
   future-`checkedAt` clamping, and atomic persistence of a 304 `checkedAt` update.
2. **Normalizer contract (D3).** Made all count caps reject the whole snapshot (never truncate),
   applied the same control-character rejection as provider-key validation to ids and names at
   200-character names, required integer limits in `1..1_000_000_000`, kept first duplicate model,
   and stated the intentional catalog (`false`) versus custom `toolCall` (`true`) defaults with
   tests for absent/explicit values.

**Minors**

1. **Async dispatch (D6/D9).** Named the awaited `handleModelCatalogUiApi` in
   `src/http/model-catalog.ts` invoked from `src/http/server.ts` beside `handleAppUiApi` before
   synchronous `handleUiApi`/body reads, preserving auth then version gate order.
2. **Dirty tracking (D7).** Model selection explicitly updates row value state and emits `dirty`.
3. **Capability label (D7).** Replaced "vision" with `attachments` for the `attachment` boolean.
4. **Refetch strategy (D7).** Dialog content mounts only while open and fetches with
   `staleTime: 0`, so each open refetches fresh provider/model data.
5. **Unavailable-catalog wording (D6/§9).** Clarified that only the external catalog contribution is
   empty; keyed custom providers remain returned.
6. **Runtime-enrichment limitation (§7).** Added explicit non-goal that opencode's runtime model
   hiding/discovery/plans are not reproduced; credential presence plus existing host-auth warning
   is the only signal.
7. **Verification/docs coverage (§8/§9).** Added explicit unit/service/HTTP/UI/E2E test obligations
   for source switch, cache corruption/ETag/304 persistence/backoff, control characters/caps,
   auth/no-secrets, keyboard/dirty/manual fallback, and the concrete docs update list.

Verdict: **PASS WITH FIXES**. No blocker remains open; findings folded in revision 2. Design review
gate cleared; plan may proceed. No owner decisions remain open.
