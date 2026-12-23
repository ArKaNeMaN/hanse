# Journal 0075 - Model catalog and credential-aware provider/model pickers

Status: implemented and verified, 2026-12-23. Design:
[`docs/design/model-catalog-and-pickers.md`](../design/model-catalog-and-pickers.md); plan:
[`docs/plans/0062-model-catalog-and-pickers.md`](../plans/0062-model-catalog-and-pickers.md).
Owner decisions: [open questions](../open-questions.md), stage `0062-model-catalog-and-pickers`.

## What shipped

- **Source decision:** models.dev and opencode 1.19.3's `models.opencode.ai` mirror were verified
  byte-identical on 2026-12-23; opencode's remaining enrichment is per-instance config/auth/custom
  loaders. The coordinator therefore fetches `https://models.dev/api.json` directly (optional
  `HANSE_MODEL_CATALOG_URL`, validated http/https without credentials) and layers Hanse's global
  custom-provider definitions and credential state on top. No running app is required.
- **`src/model-catalog/`:**
  - `normalize.ts` normalizes the models.dev v1 provider map into the bounded
    `CatalogModel`/`CatalogProvider` shape with id/control-character/prototype/limit/name rules and
    whole-snapshot rejection on any count cap (1,000 providers, 50,000 models, 2,000/provider).
  - `config.ts` resolves and validates `HANSE_MODEL_CATALOG_URL` with warning-and-default fallback.
  - `merge.ts` overlays global custom `ModelProvider` definitions by id (name and models
    authoritative over catalog collisions) and converts custom models deterministically.
  - `service.ts` lazily loads/writes the normalized snapshot at
    `<coordinatorStateDir>/model-catalog.json` (16 MiB read/write bound, atomic temp + fsync +
    rename, mode `0600`), with 24h TTL, ETag/`304`, 15s timeout, 16 MiB response cap,
    stale-while-revalidate, 15-minute failure backoff, single-flight refresh, source-mismatch cache
    rejection, future-`checkedAt` clamping, skip-count warning, and abortable `stop()`.
- **HTTP:** `src/http/model-catalog.ts` adds the async human cookie-only GET endpoints
  `/api/ui/model-catalog/providers`, `/api/ui/model-picker`, and
  `/api/ui/model-picker/models` with `authorizeUiRead` + `requireUiVersion` + `no-store`.
  `src/http/server.ts` awaits the async catalog handler before sync `handleUiApi`; `handleUiApi`
  has an explicit early guard so `UI_API_PATHS` entries cannot fall through to the projects
  response. `src/http/ui-api.ts` shares the existing auth/JSON helpers. `HttpDeps.modelCatalog`
  is optional; catalog failures return `status: "unavailable"` and keyed custom providers remain.
- **Wiring:** `serveCommand` constructs the service with the coordinator state cache path and
  passes it to `createHttpServer`; `stopBackground` calls `stop()` (no startup fetch/timer,
  no network at construction). `compose.yaml` passes `HANSE_MODEL_CATALOG_URL` with the models.dev
  default; `test/release-config.test.ts` covers it.
- **UI:** `SettingsModelPicker.vue` is a native `<dialog>` provider `<select>` + searchable ARIA
  combobox/listbox showing only keyed providers and merged models, with lazy Vue Query fetches,
  loading/error/unavailable/empty states, keyboard navigation, focus restoration, manual entry,
  and no auto-save. `SettingsProviderPicker.vue` provides the same accessible searchable list for
  the free-text "Add provider key" provider input (merged catalog + custom + existing ids, custom
  badge) and fills/focuses without submitting. `SettingsRow.vue` integrates the model picker and
  manual input toggle (explicit `dirty` emission); `SettingsProviderSection.vue` adds the browse
  action. Labels mirrored in server props and `ui/settings-types.ts`; styles reuse design tokens.
- **Docs/tests:** current-state/deployment/README/.env.example updated; design/plan/journal
  indexes and record updated. New tests: `test/model-catalog.test.ts` (19),
  `test/model-catalog-service.test.ts` (20), `test/model-catalog-http.test.ts` (20),
  `ui/components/SettingsModelPicker.test.ts` (8), `ui/components/SettingsProviderPicker.test.ts`
  (5), extended `test/cli.test.ts` (+1), `test/release-config.test.ts` (+1), and
  `ui/pages/SettingsPage.test.ts` (+7); E2E fixture injects an in-memory model catalog and two
  new SPA settings scenarios.

## Decisions and assumptions

- Direct models.dev fetch + Hanse custom overlay + effective credential filter (`set`/`host` at
  the current target scope); existing unconfigured/unknown values and manual entry are preserved.
- Cache is derived state in coordinator state (no DB migration); source changes discard old cache
  and ETag; stale last-known-good data remains readable when refreshes fail.
- The picker does not reproduce opencode's per-instance runtime model hiding/plan/auth-derived
  availability or dynamic discovery; it shows static catalog/custom metadata only (no cost,
  family, or modality display), and the existing host-auth non-API warning remains.
- No new dependency, no launch-overlay/settings-hash change, no automatic agent restart, and no
  changes to existing settings or provider-key mutation routes.

## Review notes

- **Design review (`oracle`, round 1): PASS WITH FIXES.** No blockers; two majors (cache-load
  validation for source/ETag/size/timestamps/checkedAt persistence; normalizer cap/control-char/
  default contract) and seven minors (async dispatch naming, dirty tracking, `attachments` label,
  refetch strategy, unavailable custom-provider wording, runtime-enrichment limitation,
  verification/docs coverage) were folded into revision 2.
- **Plan review (`momus`, round 1): OKAY WITH FIXES.** No blockers; three majors (Compose env
  wiring, `UI_API_PATHS` fallthrough guard, missing `typecheck:e2e`) and five minors (skip-count
  return/logging, mandatory `serveCommand` wiring test, `check:sensitive` after staging,
  status/type naming, deterministic wording) were folded into revision 2.
- Owner questions are closed in `docs/open-questions.md`; no unresolved decisions.

## Verification evidence

- `npm run lint`: checked 1135 files, no fixes.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`: passed.
- Targeted Phase A: `npx vitest run test/model-catalog.test.ts
  test/model-catalog-service.test.ts` -> 2 files, 39 tests passed (19 + 20).
- Targeted Phase C/UI: `npx vitest run --project ui ui/components/SettingsModelPicker.test.ts
  ui/components/SettingsProviderPicker.test.ts ui/pages/SettingsPage.test.ts` -> 3 files,
  40 tests passed (8 + 5 + 27); `npm run typecheck:ui` passed.
- Targeted Phase B: `npx vitest run test/model-catalog-http.test.ts test/cli.test.ts
  test/release-config.test.ts` -> 3 files, 63 tests passed (20 + 12 + 31); server/UI/E2E
  typechecks passed.
- Full UI: `npx vitest run --project ui` -> 110 files, 967 tests passed (188.39s).
- Full server: `npx vitest run --project server --maxWorkers=2 --reporter=dot` -> 224 passed |
  1 failed | 4 skipped (229 files); 3886 passed | 1 failed | 4 skipped (3891 tests); 1015.16s.
  The only failure was the known load-sensitive timeout in `test/agent-file.test.ts`
  (`accepts any MIME...` timed out at 15000ms) accompanied by the known non-fatal
  `[vitest-worker] Timeout calling "onTaskUpdate"` diagnostic. Targeted rerun
  `npx vitest run test/agent-file.test.ts` passed 9/9 in 8.97s; the earlier plain `npm test` run
  had also passed that file before hitting the container timeout. No stage-related failure.
- Plain `npm test` (default parallelism) exceeded the 900s tool timeout in this container without
  reporting a test failure (same caveat as journal 0074); the explicit UI/server runs above are
  the gate evidence.
- `npm run build`: passed (TypeScript, Tailwind CSS, Vite UI, Mermaid frame).
- `npm run check:ui`: passed (101 SFCs, sentinel present; SettingsPage chunk 141.77 kB / 35.43 kB
  gzip, under budget).
- `npm run test:e2e`: passed; 166 passed, 1 skipped (167 total, 10.2m), including the new model
  picker and provider picker scenarios; E2E fixture uses an in-memory catalog (no external calls).
- `npm run check:sensitive`: passed after staging only this stage's files; `package.json` and
  `package-lock.json` unchanged (`git diff --quiet HEAD -- package.json package-lock.json`).
- Staging excluded the unrelated `docs/design/session-branch-worktrees.md` untracked file and its
  hunk in `docs/design/README.md`; staged design README contains only the model-catalog entry.

## Residual risks

- Coordinator needs outbound HTTPS to `models.dev` or the configured `HANSE_MODEL_CATALOG_URL`;
  without egress, cached data remains readable as stale and settings without a usable cache fall
  back to keyed custom providers and manual entry.
- The static catalog does not reproduce opencode runtime model hiding, plan/auth-derived
  availability, or dynamic loader discovery; no cost/family/modality display is included.
- Custom-provider collision warnings remain the curated bundled-id set.
- Cache file is derived and safe to delete; no DB migration or schema-guard change.
- Known in-container parallel `npm test`/`onTaskUpdate` timeout caveat is environmental and
  unrelated to this stage (targeted rerun passed).

## Commit

- `feat(settings): add model catalog and credential-aware pickers`
- Pushed to `origin main`.
