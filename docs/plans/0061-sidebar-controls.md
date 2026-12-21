# Plan 0061 - Sidebar controls: resizable chat rails and compact global sidebar

Status: implemented and verified, 2026-12-21. Design:
[`docs/design/0057-sidebar-controls.md`](../design/0057-sidebar-controls.md) (design review oracle
PASS WITH FIXES rounds 1-2, cleared). Owner decisions:
[`docs/open-questions.md`](../open-questions.md), stage `0057-sidebar-controls`. Plan review:
`momus` OKAY WITH FIXES (round 1 findings folded).

## Project profile binding

- Design reviewer: `oracle`; plan reviewer: `momus`; implementation: `developer` role; QA:
  `qa-engineer`; docs language: English.
- Design artifacts: `docs/design/` (index `docs/design/README.md`).
- Plans: `docs/plans/` (index `docs/plans/README.md`).
- Journal: `docs/journal/` (index `docs/journal/README.md`).
- Open questions: `docs/open-questions.md` and the relevant plan (none open for this stage).
- Verification commands: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`,
  `npm run typecheck:e2e` (new E2E specs are not covered by root typecheck), `npm test`,
  `npm run build`, `npm run check:ui`, `npm run check:sensitive`,
  `npm run test:e2e` (rendered chat/sidebar routes change).
- Commit policy: the owner requested the change but did not authorize a commit or push for this
  stage; do not commit. Record the stage and leave changes in the working tree for owner review.

## Goal and non-goals

Implement desktop (>=1360px) resizable and hideable chat sidebars (sessions rail and context
rail) with local persistence, and a desktop (>=1024px) compact global sidebar with right-side
hover/focus tooltips and project-initial monograms. Preserve all existing narrow-width chat
drawers, the mobile global sidebar drawer, the existing design-system tokens (extend DESIGN.md
first), and all existing E2E selectors/behaviors.

Non-goals: no server/API/DB/schema changes; no new dependencies; no compact mode below 1024px;
no chat resizing/collapsing below 1360px; no touch-specific resize controls; no per-project/per-app
layout; no reset gesture.

Invariants:

- Existing `chatUi.sessionsOpen`/`contextOpen`, `chatUi.reset()`, and drawer data attributes
  (`data-chat-sessions`, `data-chat-context`) remain unchanged.
- Existing narrow-width controls stay `display:none` at desktop: `[data-chat-context-toggle]`
  and `.chat-sessions-toggle` remain hidden at 1440px; existing E2E selectors keep working.
- All desktop-only controls/rules are scoped to the existing breakpoints (`>= 1360px` chat,
  `>= 1024px` sidebar); `data-chat-*-collapsed` CSS never applies below 1360px.
- No new unnamed CSS sizes/colors/spaces/radii/motion values; new frame tokens are added to
  `DESIGN.md` and `src/http/styles.css` together.
- No `as any`, `@ts-ignore`, or type-error suppression; no dead code; tests clear localStorage.
- Rails stay mounted while collapsed (CSS hide) so session/search/context state is preserved.

## Phase A - Pure helpers, tokens, and DESIGN.md contract

Files: `ui/project-initials.ts` (new), `ui/chat/rail-layout.ts` (new),
`test/ui/project-initials.test.ts` (new), `test/ui/rail-layout.test.ts` (new),
`DESIGN.md`, `src/http/styles.css` (token block only in this phase).

1. `ui/project-initials.ts` exports `projectInitials(name: string): string`:
   - Trim input; split into tokens on runs of non-letter/non-number (`\p{L}`/`\p{N}`) and
     camel-case boundaries: lower/digit followed by upper, and an uppercase run followed by
     `Upper` (`HTTPServer` -> `HTTP` + `Server`).
   - Keep tokens with letters/digits. Two or more tokens: uppercase first grapheme of first and
     last tokens; one token: uppercase first two graphemes (one if only one); clamp result to two
     graphemes. Use `Intl.Segmenter` for grapheme clusters; fallback groups a base character with
     following combining marks (`/\P{M}\p{M}*/gu`) so marks do not split. Uppercase expansion
     (`ß` -> `SS`) is clamped to two graphemes. No token -> `"?"`.
   - Required examples: `skills-hub` -> `SH`, `ExtendedStats` -> `ES`, `HTTPServer` -> `HS`,
     `my app` -> `MA`, `hanse` -> `HA`, `x` -> `X`.
2. `ui/chat/rail-layout.ts` exports:
   - `type ChatRail = "sessions" | "context"`;
   - `CHAT_RAIL_STORAGE_KEY = "hanse:ui:chat-rails"`;
   - `CHAT_RAIL_BREAKPOINT_WIDE = 1536`;
   - `CHAT_RAIL_LIMITS` absolute px matching tokens: sessions `{ min: 224, max: 416, maxWide:
     480 }`, context `{ min: 256, max: 352, maxWide: 384 }`;
   - `CHAT_RAIL_STEP_PX = 16`, `CHAT_RAIL_STEP_LARGE_PX = 64`;
   - `ChatRailLayout` `{ sessionsWidth?: number; contextWidth?: number; sessionsCollapsed?:
     boolean; contextCollapsed?: boolean }`;
   - `railBounds(rail, viewportWidth)` returns active `{ min, max }` (`maxWide` at `>=
     1536`), `clampRailWidth(rail, value, viewportWidth)` clamps finite numbers (round to whole
     px; non-finite/NaN -> min), `defaultRailWidth(rail, viewportWidth)` (`sessions`: 272, or
     408 at wide; `context`: 320), and `parseChatRailLayout(raw: string | null): ChatRailLayout`
     returning `{}` on malformed JSON, `null`, arrays, or non-object values; wrong-type fields
     are ignored; finite widths are clamped to absolute wide bounds; non-finite widths are
     ignored (field omitted); booleans are accepted only when `typeof === "boolean"`; unknown
     fields ignored. No storage I/O here.
3. `DESIGN.md` updates (before component CSS is written):
   - §4.2 frame dimensions: add `--sidebar-w-compact: 4rem`, `--chat-sessions-min: 14rem`,
     `--chat-sessions-max: 26rem`, `--chat-sessions-max-wide: 30rem`, `--chat-context-min:
     16rem`, `--chat-context-max: 22rem`, `--chat-context-max-wide: 24rem` with breakpoint
     rules and worst-case thread geometry (360px at 1360; 440px at 1536).
   - §4.3 shell: compact sidebar width/head/nav/footer geometry, with exact compact values:
     head `padding: var(--space-3) var(--space-2)` align-items center; nav `padding: var(--space-2)
     var(--space-1) var(--space-4)`; nav item `padding-inline: var(--space-1)`, `gap:
     var(--space-1)`, centered; footer `padding: var(--space-2) var(--space-1)`, `gap:
     var(--space-1)`, stacked, theme toggle `inline-size: var(--btn-h)`, `padding-inline: 0`;
     resets for inherited `margin-inline-start: auto` on `.nav-item__mark` and
     `.sidebar__foot .btn:first-of-type`; monogram tile exact tokens; compact active check glyph;
     compact accessible names; tooltip behavior.
   - §4.4/§5.16 chat workspace: desktop (>=1360) rail collapse/restore controls, collapse grid
     (`0px` column + hidden rail, explicit column placement), thread-side 8px resize handles,
     keyboard steps/directions/Home/End, pointer behavior, persistence key/attrs, accessible
     roles/values; explicitly document the `.chat-shell`-scoped variables
     `--chat-sessions-w`, `--chat-context-w`, `--chat-sessions-max-active`,
     `--chat-context-max-active`, `--chat-sessions-actual`, `--chat-context-actual` and the
     `clamp()` formula (no `:root` definitions for actuals).
   - §5.9/§5.13: compact active mark remains a visible glyph next to the icon; `.tooltip--right`
     right-side fixed/wrapping variant with 15rem max, 8px offset, `--z-sticky`,
     `pointer-events:none`.
4. `src/http/styles.css`: add `--sidebar-w-compact`, the six chat rail bound tokens, and
   `--chat-sessions-max-active`/`--chat-context-max-active` default aliases in `:root` (no
   component selectors yet; tokens only).

Acceptance: helper unit tests pass for all documented examples plus separators, acronyms,
camel/Unicode/marks/expansions/single/empty/whitespace; bounds tests at 1360 and 1536; parser
tests for malformed JSON, wrong types, out-of-range widths, invalid booleans; DESIGN.md contains
every new token/contract before CSS selectors use them. Verification:
`npx vitest run test/ui/project-initials.test.ts test/ui/rail-layout.test.ts`.

## Phase B - Global sidebar compact mode and tooltips

Files: `ui/stores/shell.ts`, `src/http/ui.ts`, `test/ui/shell-scripts.test.ts` (inspect/update),
`ui/components/AppSidebar.vue`, `src/http/styles.css` (compact/sidebar/tooltip selectors),
`test/ui/app-sidebar-compact.test.ts` (new), `test/ui/shell-store.test.ts` (new or extend an
existing shell-store test if present).

1. `useShellStore` (`ui/stores/shell.ts`):
   - Export `SIDEBAR_COMPACT_STORAGE_KEY = "hanse:ui:sidebar-compact"` (or local const plus
     exported if useful).
   - Read `"1"` from localStorage in a `try/catch` at store setup (`compact = ref(readCompact())`).
   - `applyCompact(next)`: set `compact.value`; with `typeof document !== "undefined"`, when
     `next` is true set `document.documentElement.dataset.sidebar = "compact"`, otherwise
     `delete document.documentElement.dataset.sidebar` (never assign `undefined`, which would
     produce the literal `"undefined"`). Apply at store creation when document exists and
     again in `install()`; keep existing nav/drawer logic untouched.
   - `setCompact(next)` updates ref, applies root attribute, persists `"1"`/`"0"` in `try/catch`;
     `toggleCompact()` flips. Return `compact`, `setCompact`, `toggleCompact` alongside existing
     API.
2. `src/http/ui.ts`: extend the existing head inline pre-paint script in `documentPage()` to
   also read `localStorage.getItem("hanse:ui:sidebar-compact")` and set
   `document.documentElement.dataset.sidebar = "compact"` when `"1"`; keep the existing theme
   pre-paint behavior and `try/catch`. Inspect `test/ui/shell-scripts.test.ts` and update its
   expected inline script assertions if it pins exact text (keep behavior assertions).
3. `AppSidebar.vue`:
   - Import `useShellStore` and `projectInitials`.
   - Head: add `.btn.btn-ghost.btn-icon.btn-sm.sidebar__collapse` with
     `data-sidebar-collapse`, `aria-controls="sidebar-nav"`, `:aria-expanded="shell.compact ?
     'false' : 'true'"`, dynamic `aria-label` (`Expand sidebar`/`Collapse sidebar`), dynamic
     `:data-sidebar-tip` label, `:title="shell.compact ? undefined : 'Collapse sidebar'"`
     (no native title in compact), click `shell.toggleCompact()`, `AppIcon name="panel-left"`.
     Keep mobile `.sidebar__close` unchanged.
   - Nav links: add `data-sidebar-tip` full label (project rows use `project.name`); add explicit
     compact `:aria-label` on every link (only when `shell.compact`, or always if neutral):
     Overview, Projects, Master, Handoffs with pending count when >0 (`Handoffs, N pending`),
     Skills, Settings, SSH with pending count when >0, project links `${name}, ${appCount}
     app` when `appCount === 1` else `${name}, ${appCount} apps`, All projects. Add
     `data-sidebar-tip` to foot theme/sign-out controls and omit their native `title` when
     compact (`:title="shell.compact ? undefined : 'Switch theme'"`, same for Sign out). Keep
     existing `aria-label` attributes.
   - Project icon: when `shell.compact` render `<span class="nav-item__initials"
     aria-hidden="true">{{ projectInitials(project.name) }}</span>` instead of
     `<AppIcon name="folder" />`; keep the active `.nav-item__mark` rendered (it is CSS-shown
     on active rows) with compact check glyph.
   - Tooltip: reactive state with hovered/focused target refs/tracking; active target = focused
     target when present, otherwise hovered target (keyboard focus has priority when they
     differ). Event delegation (`pointerover`/`pointerout`, `focusin`/`focusout`) on
     head/nav/foot; ignore `pointerout`/`focusout` when `relatedTarget` remains inside the same
     trigger; active target is compact-only item with `data-sidebar-tip`; compute fixed coords
     using `getBoundingClientRect()`: `left = rect.right + 8` (`--space-2` constant), `top`
     initially centered and, after `nextTick` measures the rendered tooltip height (fallback 0),
     clamped to the viewport with 8/24px (`--space-2`/`--space-6`) margins so multi-line
     tooltips do not overflow bottom/top. Render one `<Teleport to="body"><div
     v-if="activeTip !== null" ref="tipRef" id="sidebar-compact-tooltip"
     class="tooltip tooltip--right" role="tooltip" data-sidebar-tooltip :style="tipStyle">
     {{ activeTip.label }}</div></Teleport>`. Remove `aria-describedby` from the previous target
     before setting it on the new target, and remove it on hide/compact-off/unmount; hide when
     neither hovered nor focused remains, on sidebar scroll via a capture listener on
     `.sidebar__nav` (scroll does not bubble), window resize, compact-off, and unmount; clean up
     all listeners. Do not show tooltips when expanded.
4. `src/http/styles.css`:
   - `.sidebar__collapse` base `display:none`; inside `@media (min-width: 1024px)` display
     inline-flex, positioned in the head's right slot (existing mobile `.sidebar__close` stays
     max-width:1023 only). Ensure buttons do not overlap at 1024-1199px.
   - Compact CSS inside `@media (min-width: 1024px)` using selectors scoped to
     `html[data-sidebar="compact"] .sidebar` / `html[data-sidebar="compact"] .app-shell` (and
     descendants under `.sidebar`), never unprefixed: `documentPage()` pre-paint runs on
     `/login` too where `.sidebar__kicker` exists in `LoginPage.vue`, so compact rules must not
     hide login content.
     - `.app-shell` grid columns `var(--sidebar-w-compact) minmax(0, 1fr)`; verify selector
       specificity beats the existing `max-width:1199px` `.app-shell` rule at 1024-1199.
     - head `padding: var(--space-3) var(--space-2)`, align-items center, centered collapse
       toggle; hide wordmark/kicker.
     - `.sidebar__nav` padding `var(--space-2) var(--space-1) var(--space-4)` and `.nav-item`
       horizontal padding `--space-1` (48px content), nav item centered with `gap:
       var(--space-1)`, justify-content center; hide `.nav-label`, `.nav-item__label`,
       `.nav-item__count`; keep active `.nav-item__mark` visible on active rows (specificity
       must beat the existing `display:none` base) and reset its
       `margin-inline-start: auto` to `0`; no new side stripe.
     - monogram tile exact tokens from design §3.2 (`--space-6` square, `--line-strong` border,
       `--radius-sm`, `--inset` ground, `--text-1`, `--font-mono`, `--text-micro`, 600,
       line-height 1; flex-shrink 0).
     - footer stacked/centered, `padding: var(--space-2) var(--space-1)`, `gap: var(--space-1)`,
       `min-block-size: 0`; hide `.sidebar__operator` and `[data-theme-label]`; reset
       `.sidebar__foot .btn:first-of-type { margin-inline-start: 0 }`; theme toggle
       `inline-size: var(--btn-h); padding-inline: 0; justify-content: center` without breaking
       `[data-theme-icon]` light/dark visibility; sign-out icon remains accessible.
   - `.tooltip--right` modifier: `position: fixed`, `translate: 0 -50%`, `opacity:1`,
     `visibility:visible`, `inset-block-end:auto`, `inset-inline-start:auto`,
     `white-space: normal`, `overflow-wrap:anywhere`; inherit `.tooltip` palette/typography,
     `max-inline-size:15rem`, `pointer-events:none`, `z-index:var(--z-sticky)`.
5. Tests: clear localStorage before/after each test. Cover compact default false; pre-paint
   script read; store toggle sets/removes root attr and persists `"1"`/`"0"`; malformed storage
   falls back; AppSidebar compact toggle aria-expanded/label and monogram text for project names
   (include `ExtendedStats`/`skills-hub` fixtures); active check glyph remains in DOM; compact
   aria-labels include full name/counts; no native `title` in compact for theme/sign-out/collapse;
   tooltip appears on pointerover and focusin with role/id and `aria-describedby`, switches
   targets removing previous aria-describedby, hides on pointerout/focusout/scroll/resize,
   compact-off, unmount, and never shows when expanded; no `#shell`/document safety. Keep existing
   AppChrome tests passing (they mount AppSidebar without `#shell`).
   Verification: `npx vitest run test/ui/app-sidebar-compact.test.ts test/ui/shell-store.test.ts
   test/ui/shell-scripts.test.ts ui/components/AppChrome.test.ts`.

## Phase C - Chat rail layout store, resize handles, collapse controls

Files: `ui/stores/chat-layout.ts` (new), `ui/components/chat/ChatRailResizeHandle.vue` (new),
`ui/components/chat/ChatSessionsRail.vue`, `ui/components/chat/ChatContextRail.vue`,
`ui/components/TopbarActions.vue`, `ui/pages/ChatPage.vue`, `src/http/styles.css`,
tests: `test/ui/chat-layout.test.ts` (new), `test/ui/chat-rail-resize.test.ts` (new),
`test/ui/chat-sidebar-controls.test.ts` (new), plus existing
`test/ui/chat-page.test.ts`, `test/ui/chat-context-rail.test.ts`,
`test/ui/topbar-actions.test.ts` kept green/extended.

1. `ui/stores/chat-layout.ts`:
   - Pinia setup store `useChatLayoutStore` with `sessionsWidth`, `contextWidth` refs
     (`number | null`, initial from `parseChatRailLayout(localStorage)` in `try/catch`),
     `sessionsCollapsed`, `contextCollapsed` booleans.
   - Actions: `setRailWidth(rail, px, { persist = true } = {})` clamps via
     `clampRailWidth(rail, px, Infinity)`/absolute wide bounds (use `CHAT_RAIL_BREAKPOINT_WIDE`
     for absolute clamp) and updates ref, optionally persists; `setCollapsed(rail, bool)` updates
     and persists; `toggleCollapsed(rail)`; `persist()` writes JSON of current non-default
     layout in `try/catch`; read/write storage key `hanse:ui:chat-rails`. Expose refs/actions.
     Do not reset on route leave.
2. `ChatRailResizeHandle.vue`:
   - Props `rail: "sessions" | "context"`. Root element classes
     `.chat-rail-resize.chat-rail-resize--{rail}`, `:data-chat-resize-handle="rail"`,
     `role="separator"`, `aria-orientation="vertical"`, distinct `aria-label` (`Resize sessions
     sidebar`/`Resize context sidebar`), `:aria-controls` (`chat-sessions`/`chat-context`),
     `:aria-valuemin="bounds.min"`, `:aria-valuemax="bounds.max"`,
     `:aria-valuenow="currentWidth"`, `:aria-valuetext="`${currentWidth} pixels`"`,
     `tabindex="0"`.
   - Track `viewportWidth` via `window.innerWidth` and a resize listener (cleanup on unmount).
     `bounds = computed(() => railBounds(rail, viewportWidth))`; `currentWidth = computed`:
     persisted width clamped to active bounds, else `defaultRailWidth(rail, viewportWidth)`
     (272/408/320). For DOM measurement, find `#chat-shell` and the rail element
     (`.chat-sessions`/`.chat-context`); `railRectWidth()` returns rounded
     `getBoundingClientRect().width` if >0 else `currentWidth.value`.
   - Pointerdown: ignore non-primary button; `preventDefault`; record `startX`, `startWidth =
     railRectWidth()`; add window `pointermove`/`pointerup`/`pointercancel` listeners; set
     `shell.dataset.resizing = rail`; pointermove computes
     `next = startWidth + (rail === "sessions" ? 1 : -1) * (event.clientX - startX)`, clamps
     with `railBounds(rail, window.innerWidth)`, calls `layout.setRailWidth(rail, next, {
     persist: false })`; end handler removes listeners/data attribute, calls `layout.persist()`
     on up and cancel; cleanup function reused in `onBeforeUnmount`. No CSS transition on grid.
   - Keydown: handle ArrowLeft/ArrowRight: sessions Left -step/Right +step, context Left
     +step/Right -step; normal step 16, Shift 64; Home = bounds.min, End = bounds.max;
     `preventDefault()`; compute from `currentWidth.value` clamped to active bounds and call
     `layout.setRailWidth(rail, next)` (persist). Ignore other keys. No double-click reset.
3. Rails:
   - `ChatSessionsRail.vue`: root aside gets `id="chat-sessions"` (keep `data-chat-sessions-rail`,
     `aria-label`); add `collapse` to emits; head cluster adds `.btn.btn-ghost.btn-icon.btn-sm
     .chat-sessions-collapse` with `data-chat-sessions-collapse`, `aria-label="Hide sessions"`,
     `title="Hide sessions"`, `aria-controls="chat-sessions"`, `aria-expanded="true"`,
     `AppIcon name="panel-left"`, `@click="emit('collapse')"`. Keep existing
     `.chat-sessions-close` emit close unchanged.
   - `ChatContextRail.vue`: add `collapse` emit; head adds `.btn.btn-ghost.btn-icon.btn-sm
     .chat-context-collapse` with `data-chat-context-collapse`, `aria-label="Hide context"`,
     `title="Hide context"`, `aria-controls="chat-context"`, `aria-expanded="true"`,
     `AppIcon name="panel-left"`, click `emit('collapse')`. Keep existing close button.
   - `TopbarActions.vue`: import `useChatLayoutStore` and `nextTick`; inside existing chat
     `<template>` add `.btn.btn-ghost.btn-icon.chat-context-expand` rendered with
     `v-if="layout.contextCollapsed"`, `data-chat-context-expand`,
     `aria-label="Show context"`, `title="Show context"`,
     `aria-controls="chat-context"`, `aria-expanded="false"`, `AppIcon name="panel-right"`,
     click sets `layout.setCollapsed("context", false)` then `nextTick` focuses
     `[data-chat-context-collapse]`. This component owns context-expand (remove any duplicate
     `ChatPage.expandContext`); `ChatPage.collapseContext` remains the collapse handler.
     Existing policy chip and context drawer toggle untouched.
4. `ChatPage.vue`:
   - `const chatLayout = useChatLayoutStore();`
   - Add `chatShellStyle` computed returning `--chat-sessions-w`/`--chat-context-w` px strings
     only for non-null stored widths.
   - On `#chat-shell`: `:style="chatShellStyle"`,
     `:data-chat-sessions-collapsed="chatLayout.sessionsCollapsed ? 'true' : 'false'"`,
     `:data-chat-context-collapsed="chatLayout.contextCollapsed ? 'true' : 'false'"`.
   - Handlers:
     - `collapseSessions()`: set sessionsCollapsed true; `nextTick` focus
       `[data-chat-sessions-expand]`.
     - `expandSessions()`: set false; `nextTick` focus `[data-chat-sessions-collapse]`.
     - `collapseContext()`: set true; `nextTick` focus `[data-chat-context-expand]`.
     (Context expand is owned by `TopbarActions`; do not add an unused `expandContext`.)
     (Focus target may be absent at <1360; optional query focus is safe.)
   - ChatSessionsRail binds `@collapse="collapseSessions"`; ChatContextRail binds
     `@collapse="collapseContext"`.
   - `.chat-pane-head`: add `.btn.btn-ghost.btn-icon.btn-sm.chat-sessions-expand` (always in DOM)
     with `data-chat-sessions-expand`, `aria-label="Show sessions"`, `title="Show sessions"`,
     `aria-controls="chat-sessions"`, `aria-expanded="false"`, `AppIcon name="panel-left"`,
     `@click="expandSessions"`.
   - Add `<ChatRailResizeHandle rail="sessions" />` and `<ChatRailResizeHandle rail="context" />`
     as siblings inside `#chat-shell` (after rails/main, before dialogs/scrim is fine).
5. `src/http/styles.css`:
   - `.chat-shell`: `position: relative`; define `--chat-sessions-max-active:
     var(--chat-sessions-max)`, `--chat-context-max-active: var(--chat-context-max)`; define
     `--chat-sessions-actual: clamp(var(--chat-sessions-min), var(--chat-sessions-w,
     var(--chat-sessions)), var(--chat-sessions-max-active))`, context equivalent; base
     `grid-template-columns` uses the two actuals. Keep `@media (min-width:1536px)` override of
     `--chat-sessions: var(--chat-sessions-wide)` and add max-active wide switches on
     `.chat-shell` (ensure the actuals are defined on `.chat-shell`, not `:root`).
   - Inside `@media (min-width: 1360px)`:
     - explicit placement: `.chat-shell--workspace .chat-sessions { grid-column:1; grid-row:1; }`,
       `.chat-main { grid-column:2; grid-row:1; }`, `.chat-context { grid-column:3;
       grid-row:1; }`; keep three-column template using actuals.
     - collapsed state: `[data-chat-sessions-collapsed="true"] { --chat-sessions-actual: 0px; }`
       and hide `.chat-sessions`; same for context; no effect below 1360.
     - desktop controls visibility: `.chat-context-toggle`, `.chat-sessions-toggle` stay hidden
       (existing); show `.chat-sessions-collapse` and `.chat-context-collapse` always at
       >=1360; `.chat-sessions-expand` only when `[data-chat-sessions-collapsed="true"]`;
       `.chat-context-expand` display inline-flex (rendered only when collapsed); existing
       `.chat-context-close`/`.chat-sessions-close` remain their existing narrow breakpoints.
     - `.chat-rail-resize` display block, `position:absolute`, `inset-block:0`, width
       `var(--space-2)`, `cursor:col-resize`, `touch-action:none`, `z-index:var(--z-sticky)`;
       sessions handle `inset-inline-start: var(--chat-sessions-actual)`; context handle
       `inset-inline-end: var(--chat-context-actual)`; each occupies thread-side strip; 1px
       `::after` hairline at boundary edge (`inset-inline-start:0` for sessions, `right:0` for
       context) transparent by default, `--line-strong` on hover, `--brass` on focus/drag;
       hide each handle when its rail is collapsed; `[data-resizing]` on shell sets
       `user-select:none` and brass hairline. Base `.chat-rail-resize { display:none; }`.
   - Base `.chat-sessions-collapse`, `.chat-context-collapse`, `.chat-sessions-expand`,
     `.chat-context-expand` default display none; show only inside the 1360 media rules above.
6. Tests:
   - `chat-layout.test.ts`: defaults, read/persist roundtrip, invalid JSON/types, clamping,
     absolute/breakpoint bounds, collapse persistence, no reset.
   - `chat-rail-resize.test.ts`: mount handle with store and minimal `#chat-shell`/rail DOM;
     keyboard directions (sessions/context), Shift steps, Home/End, preventDefault, aria
     valuemin/max/now, clamp, persist; pointerdown/move/up persists, pointercancel persists, data
     resizing cleared, cleanup on unmount. Clear localStorage.
   - `chat-sidebar-controls.test.ts`: mount ChatPage via existing `mountChat` helper (clear
     localStorage before/after); test collapse/expand sessions and context data attrs, buttons
     with data attrs and aria-controls/expanded, focus transfer hide<->restore, `.chat-main`
     and rails remain for state; existing mobile drawer open/close test still passes; test
     `TopbarActions` expand button appears only collapsed and focuses context collapse;
     test persisted collapse/width restored on remount; verify `chatUi.reset()` does not clear
     chat layout.
   - Update existing tests if they assert exact DOM child order/count only if necessary; keep
     existing selectors and expectations. Verification: targeted vitest for new/changed UI
     tests plus `npm run typecheck:ui`.

## Phase D - E2E, docs, record, and all gates

Files: `e2e/spa-chat.spec.ts` or a new `e2e/spa-sidebar-controls.spec.ts` (reuse existing
`signIn`/`control` helpers and deterministic fixtures from `e2e/`), `docs/current-state.md`,
`docs/design/README.md`, `docs/plans/README.md`, `docs/journal/README.md`,
`docs/open-questions.md`, `docs/design/0057-sidebar-controls.md`,
`docs/plans/0061-sidebar-controls.md`, `docs/journal/0074-sidebar-controls.md` (new).

1. E2E (Playwright default viewport is 1280x720 because `playwright.config.ts` sets no
   `use.viewport`; new desktop scenarios MUST call `await page.setViewportSize({ width: 1440,
   height: 900 })`, and a wide-bound assertion must explicitly use `{ width: 1536, height: 900 }`):
   sign in to chat; verify:
   - at 1440px: desktop resize handles exist and drag changes sessions/context rail widths and
     `aria-valuenow`, bounds hold, reload restores persisted widths;
   - at 1440px: hide/restore sessions via rail hide + pane-head restore, focus moves; hide/restore
     context via rail hide + topbar restore, focus moves; both hidden leaves thread; reload
     restores;
   - at 1440px: global sidebar compact toggle sets root `data-sidebar="compact"`, sidebar width
     shrinks, labels hidden, project monogram text + active check glyph visible, hover shows
     tooltip to the right with full project/label name, focus shows tooltip, no tooltip in
     expanded mode, reload keeps compact mode;
   - at 1536px: sessions default is 25.5rem/408px and can resize above the <1536 max up to 480px,
     persisted width renders clamped at 1440/1360 without shrinking the thread below the
     recorded geometry;
   - existing narrow behavior at the default 1280px viewport and existing explicit 1440
     assertions stay green: existing `[data-chat-context-toggle]` and `.chat-sessions-toggle`
     remain hidden at 1440 as before (the new desktop collapse controls are distinct selectors).
     Use local screenshots only if needed (not tracked), no real data.
2. Docs:
   - `docs/current-state.md`: update Web UI / UI rendering modes with compact desktop global
     sidebar, tooltips/initials, desktop chat rail resize/collapse, persistence keys, breakpoints;
     no server/API changes.
   - `docs/design/README.md`: add 0057 entry at the applicable list position (preserve the
     existing uncommitted session-branch-worktrees entry and any unrelated working-tree changes).
   - `docs/plans/README.md`: add 0061 entry status implemented/verified.
   - `docs/journal/README.md` + `docs/journal/0074-sidebar-controls.md`: record context, what
     shipped, decisions/assumptions, files, verification evidence (actual command results),
     accepted debt/follow-ups (e.g., single-token initials assumption, no reset gesture).
   - `docs/open-questions.md`: add stage `0057-sidebar-controls` resolved owner decisions/no open
     items (desktop controls, compact mode, initials examples/rule, persistence, assumption
     single-token first two letters).
   - Update design doc status/review (already cleared for design; mark implemented after code)
     and plan status/plan-review section, plus plan/journal index entries.
3. Run all gates from `docs/process.md` and record actual results:
   `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`,
   `npm test`, `npm run build`, `npm run check:ui`, `npm run check:sensitive`,
   `npm run test:e2e` (plus targeted tests during phases). If full E2E is too long for the host,
   run the new/changed chat/sidebar specs and report exactly what ran; do not claim a gate passed
   without output. Ensure no generated artifacts/screenshots/sensitive host data are tracked. Do
   not commit without explicit owner authorization.

## Risks / verification checklist

- [ ] Grid explicit placement verified for sessions-only, context-only, both collapsed at 1440.
- [ ] `--chat-sessions-wide` default at >=1536 measured/resized correctly; persisted wide width
      renders clamped at 1360-1535; 1536 and 1440 E2E assertions explicit; `typecheck:e2e` run.
- [ ] Narrow drawers at <1360 completely unaffected (existing chat-page/mobile tests + E2E).
- [ ] Compact sidebar at 1024-1199 wins over `--sidebar-w-mid`; at <1024 drawer unchanged.
- [ ] Compact accessible names contain full names/counts; active check glyph visible; tile fits
      (24+4+12 <= 48px).
- [ ] Tooltip no duplicate native title, pointer-events none, no clipping, hides on scroll/resize/
      focusout/compact off/unmount; listeners cleaned.
- [ ] Handles keyboard directions/Home/End, pointerup/cancel persistence, aria values, no
      scrollbar blocking; no focus loss on collapse/expand both ways.
- [ ] Storage malformed/quota errors safe; tests clear localStorage; no `as any`/suppression.
- [ ] DESIGN.md updated before CSS; docs indexes/current-state/open-questions/journal updated;
      no sensitive deployment data; no commit/push.

## Plan review

Plan review `momus` OKAY WITH FIXES; round 1 findings folded:

1. E2E viewports explicit: 1440 for standard desktop assertions and 1536 for wide-bound
   assertions.
2. Compact CSS scoped to sidebar selectors, and the root attribute deleted (not assigned
   `undefined`) when compact is off.
3. Compact geometry and auto-margin resets recorded with exact tokens/variables in DESIGN.md.
4. Tooltip event/visibility/measurement contract specified (hover+focus priority, clamping,
   hide triggers, listener cleanup, no native title in compact).
5. Context expand ownership resolved to `TopbarActions`; no dead `ChatPage` handler.
6. Project initials combining-mark fallback, explicit pluralization, and parse rules recorded.
7. `npm run typecheck:e2e` added to gates and 1536 verification explicit.

## Implementation / verification record

- `npm run lint`: checked 1114 files, no fixes.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`: passed.
- Targeted Phase A: `npx vitest run test/ui/project-initials.test.ts
  test/ui/rail-layout.test.ts` -> 2 files, 19 tests passed.
- Targeted Phase B: app-sidebar-compact (14), AppChrome (3), shell-store (8), shell-scripts (5)
  -> 4 files, 30 tests passed.
- Full UI: `npx vitest run --project ui` -> 108 files, 950 tests passed (201.36s).
- Full server: `npx vitest run --project server --maxWorkers=2 --reporter=dot` -> 222 files
  passed | 4 skipped (226); 3826 tests passed | 4 skipped (3830); 1097.85s. Targeted affected
  server tests `http.test.ts`, `ui-manifest.test.ts`, `ui-props-auth.test.ts` -> 3 files, 86
  tests passed.
- `npm test` caveat: plain `npm test` (default parallelism) exceeded 600s and 1800s host/tool
  timeouts in this container; the full UI and full server project runs above passed with
  explicit workers. Plain `npm test` did not exit 0.
- `npm run build` passed; `npm run check:ui` passed (99 SFCs, sentinel; ChatPage chunk 84966 B
  gzip budget 256000 B; frame 2447539 B gzip); `npm run check:sensitive` passed.
- E2E: targeted `npx playwright test e2e/spa-sidebar-controls.spec.ts --reporter=list` -> 5
  passed; full `npm run test:e2e -- --reporter=dot` -> 164 passed, 1 skipped (165 total, 9.9m),
  CLS/first-paint checks green.
