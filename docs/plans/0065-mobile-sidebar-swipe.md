# Plan 0065 - Mobile sidebar swipe navigation

Status: implemented and verified, 2026-12-27 (journal
[0079](../journal/0079-mobile-sidebar-swipe.md)); design:
[`docs/design/0060-mobile-sidebar-swipe.md`](../design/0060-mobile-sidebar-swipe.md) (design review
oracle rounds 1-2 PASS WITH FIXES folded, cleared). Owner request: mobile swipes for sidebars;
chat first right swipe opens sessions, repeated right swipe opens global sidebar; left swipe opens
context; other pages only left sidebar/global. Plan review: `momus` round 1 FAIL (blocker:
multi-pointer contract) folded; round 2 OKAY WITH FIXES (800px E2E state order, design wording,
targeted test command) folded.

## Project profile binding

- Design reviewer: `oracle`; plan reviewer: `momus`; implementation: `developer` role; QA:
  `qa-engineer`; docs language: English.
- Design artifacts: `docs/design/` (index `docs/design/README.md`).
- Plans: `docs/plans/` (index `docs/plans/README.md`).
- Journal: `docs/journal/` (index `docs/journal/README.md`).
- Open questions: `docs/open-questions.md` and this plan (none open).
- Verification commands: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`,
  `npm run typecheck:e2e`, `npm run check:i18n`, `npm test` (or full UI + full server
  explicit-worker runs when the default parallel run hits container timeouts),
  `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e`.
- Commit policy: no commit/push unless the owner explicitly asks; leave changes for review.
- Working-tree safety: the tree has unrelated concurrent changes (currently
  `docs/design/README.md`, i18n chat catalogs, ChatPage/ChatImageWarning/chat tests, etc.).
  This plan edits `DESIGN.md`, `src/http/styles.css`, and `docs/design/README.md` among other
  files; if those carry unrelated uncommitted hunks, edit at hunk level and preserve them.
  Preserve all unrelated files/changes; edit only the files in this plan with targeted edits.

## Goal and non-goals

Add touch-only horizontal swipe navigation that opens/closes existing mobile drawer sidebars.
In chat: right swipe opens sessions first, a repeated right swipe opens the global sidebar (and
closes chat panels); left swipe opens context; opposite swipes close open drawers. Other pages:
right swipe opens global sidebar, left swipe closes it. No server/API/DB/schema changes, no new
dependencies, no new visible copy/i18n keys, no visual redesign, no drag-follow animation.

Invariants:

- Existing sidebar controls, scrims, Escape handling, focus behavior, desktop resize/collapse
  controls, and CSS breakpoints remain unchanged.
- Swipes are an enhancement: every sidebar remains reachable through existing visible controls.
- Only touch pointers are accepted; mouse/pen and vertical pinch/scroll/horizontal native
  scroll containers/dialogs/editable controls are ignored.
- Existing `chatUi`/`shell` store semantics remain; `open-global` synchronously closes chat
  panels before `shellStore.openDrawer()` (do not depend solely on ChatPage's async
  MutationObserver).
- No new CSS colors/sizes/radius/motion; the only CSS change is `touch-action` mechanics
  documented in DESIGN.md.
- Tests must clear/preserve unrelated uncommitted files and not commit.

## Phase A - Pure swipe resolver and detector module

Files: `ui/swipe-navigation.ts` (new), `test/ui/swipe-navigation.test.ts` (new).

1. `ui/swipe-navigation.ts` exports:
   - `type SwipeDirection = "left" | "right"`; `type SwipePage = "chat" | "other" | "login"`;
     `type SwipeAction = "open-global" | "close-global" | "open-sessions" | "close-sessions" |
     "open-context" | "close-context" | null`;
   - constants `SWIPE_MIN_DISTANCE_PX = 56`, `SWIPE_DIRECTION_RATIO = 1.5`,
     `SWIPE_AXIS_LOCK_PX = 12`, `SWIPE_EDGE_GUARD_PX = 24`, breakpoint constants
     `SWIPE_GLOBAL_MAX_WIDTH = 1023`, `SWIPE_SESSIONS_MAX_WIDTH = 767`,
     `SWIPE_CONTEXT_MAX_WIDTH = 1359`;
   - `resolveSwipeAction(direction, state)` with state `{ page, viewportWidth, globalOpen,
     sessionsOpen, contextOpen }`: early return null at `viewportWidth >= 1360`; `page ===
     "login"` -> null; normalize effective flags (`globalOpen && width <= 1023`,
     `sessionsOpen && width <= 767`, `contextOpen && width <= 1359`); implement exact matrix from
     design §3.3 (global open precedence: left closes global, right null; chat right: sessions
     open -> open-global, else context open -> close-context, else sessions drawer -> open
     sessions / 768-1023 -> global / >=1024 null; chat left: sessions open -> close sessions,
     else closed context + context drawer -> open context; other: right -> open global if <=1023,
     left null).
   - `isBlockedSwipeStart(target, doc?)`: guard `target instanceof Element`; blocked controls
     `input, textarea, select, [contenteditable]:not([contenteditable="false"]),
     [role="slider"], audio[controls], video[controls]`; also `HTMLElement.isContentEditable`;
     any open modal/overlay `dialog[open], [role="dialog"][aria-modal="true"]:not(dialog),
     [data-command-palette]` or target in `dialog`; ancestor `overflow-x: auto|scroll` with
     `scrollWidth > clientWidth + 1`; `[data-swipe-ignore]`.
   - `installSwipeNavigation(onSwipe): { dispose(): void; reset(): void }`:
     - window/document guards; idempotent dispose removes listeners; reset clears active state
       and tracked touch pointer ids.
     - pointerdown listener (passive): accept `pointerType === "touch"` events and **process
       every touch pointer id first** (do NOT skip `isPrimary === false` before updating the
       pointer set). Add the id to a `touchPointers` Set; if size > 1, invalidate active tracking
       (`active = null`) and return, so pinch/second finger cancels the gesture and the first
       finger's later `pointerup` is ignored. Only when size === 1, `event.isPrimary !== false`,
       not within 24px left/right viewport edge, and `isBlockedSwipeStart` false, start a gesture
       with id/startX/Y/axis `"unknown"`. Vertical lock clears `active` but keeps the pointer id
       in `touchPointers` until it lifts; a fresh gesture requires a new single pointerdown after
       all touch pointers are up.
     - pointermove: for active pointer, lock axis when max(|dx|,|dy|) >= 12px; vertical lock
       resets active tracking (native scroll); horizontal continues.
     - pointerup: if active pointer and horizontal lock and |dx| >= 56 and |dx| >= |dy| * 1.5,
       call onSwipe(dx < 0 ? "left" : "right"); clear active and delete the pointer id from
       `touchPointers` (also delete unmatched touch pointerups so the Set drains).
     - pointercancel deletes the pointer id and clears matching active; lostpointercapture
       clears matching active; window blur and hidden document visibilitychange call reset(); do
       not subscribe to router (installChrome calls reset on route change).
     - attach all pointer listeners to document with `{ passive: true, capture: true }`; blur to
       window; visibilitychange to document. No preventDefault/click suppression.
2. Tests `test/ui/swipe-navigation.test.ts`: jsdom has no PointerEvent (build a helper creating
   cancelable `Event`/`MouseEvent` with defined `pointerId`, `pointerType`, `isPrimary`,
   `clientX/Y`), no `isContentEditable` property, and no layout scroll metrics (stub
   `isContentEditable` on test elements and define `scrollWidth`/`clientWidth` via
   `Object.defineProperty`; inline `overflowX` style is readable via getComputedStyle). Cover
   resolver matrix for widths 390/767/768/1023/1024/1359/1360 and every state/open-flag
   combination including stale flags and login; detector: right/left threshold, diagonal ratio,
   axis lock, vertical cancel, edge-guard 24px, touch-only (mouse/pen ignored), multi-touch
   with second pointer `isPrimary: false` invalidates active, first finger's later `pointerup`
   ignored, fresh single-pointer gesture works after all pointers lift, pointercancel/
   lostpointercapture/blur/hidden visibility reset, blocked targets (input/textarea/select/
   plaintext-only contenteditable/isContentEditable/role=slider/audio/video/dialog/aria-modal/
   command-palette/horizontal scroller/data-swipe-ignore), cleanup removes listeners and is
   idempotent, reset clears active/pointer set.

Acceptance: `npx vitest run test/ui/swipe-navigation.test.ts` passes; no DOM mutation or CSS
needed for pure module. Verification: targeted vitest.

## Phase B - Install in chrome, touch-action CSS, DESIGN.md contract

Files: `ui/composables/useChrome.ts`, `ui/composables/useChrome.test.ts`, `src/http/styles.css`,
`DESIGN.md`.

1. `ui/composables/useChrome.ts`:
   - Import `useChatUiStore`, `matchPage` (already imported), `resolveSwipeAction`,
     `installSwipeNavigation`.
   - In `installChrome(router)`, obtain `chatUi = useChatUiStore()` after active Pinia, install
     `const swipe = installSwipeNavigation((direction) => { ... })`.
   - Page detection at swipe time: `const match = matchPage(router.currentRoute.value.path)`;
     `match?.id === "login"` -> `"login"`; `match?.id === "chat" && document.getElementById(
     "chat-shell") !== null` -> `"chat"`; else `"other"`.
   - Resolve with live `window.innerWidth`, `shellStore.open`, `chatUi.sessionsOpen`,
     `chatUi.contextOpen`. Apply action:
     - `open-global`: `chatUi.setSessionsOpen(false); chatUi.setContextOpen(false);
       chatUi.setQueueOpen(false); shellStore.openDrawer();`
     - `close-global`: `shellStore.close(true)`
     - `open/close-sessions`, `open/close-context`: existing `chatUi` setters.
   - In `router.afterEach` call `swipe.reset()` (in addition to existing title/focus/shell close).
   - In returned cleanup call `swipe.dispose()` (plus existing cleanupShell/visibility removal).
2. `src/http/styles.css`: add only the scoped touch-action block inside the base area for
   `<= 1359px`: `html, html * { touch-action: pan-y pinch-zoom; }`, form controls `auto`, and
   native horizontal scroll surfaces/subtrees `pan-x pan-y pinch-zoom` so nested vertical
   scrollers do not cancel horizontal pointer events or break horizontal scrolling. Preserve any
   unrelated working-tree CSS hunks; do not revert or reformat other CSS.
3. `DESIGN.md`: document mobile swipe mechanics in §4.3/§5.16 (or a concise cross-reference):
   touch-only pointer gestures, 56px/1.5 ratio/12px axis lock/24px edge guard, breakpoint and
   action matrix summary, chat first-sessions/second-global, login/non-chat behavior, blocked
   targets/modal/horizontal-scroller rules, `touch-action: pan-y pinch-zoom` only at
   `<=1359px` (double-tap zoom tradeoff and visible-controls fallback), no new visual tokens.
4. Tests: extend `ui/composables/useChrome.test.ts` to cover install/cleanup, route reset, chat
   vs other vs login page detection (including chat route without `#chat-shell`), opening global
   closes chat panels synchronously, store actions, and listener cleanup/idempotency. Existing
   `installChrome` assertions must remain green.

Acceptance: targeted tests pass; existing shell/sidebar tests remain green. Verification:
`npx vitest run test/ui/swipe-navigation.test.ts ui/composables/useChrome.test.ts`, then
`npm run typecheck:ui`.

## Phase C - Touch E2E, docs/record, and full gates

Files: `e2e/spa-sidebar-swipe.spec.ts` (new), `playwright.config.ts`, docs:
`docs/design/README.md`, `docs/plans/README.md`, `docs/journal/README.md`,
`docs/open-questions.md`, `docs/current-state.md`, `docs/design/0060-mobile-sidebar-swipe.md`,
`docs/plans/0065-mobile-sidebar-swipe.md`, `docs/journal/0079-mobile-sidebar-swipe.md` (new).

1. E2E spec with `test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })` and CDP
   `Input.dispatchTouchEvent` swipe helper (`touchStart`/stepped `touchMove`/`touchEnd`), add
   `**/spa-sidebar-swipe.spec.ts` to `playwright.config.ts` `spa` `testMatch`:
   - Chat at 390 (`ses_e2ealpha`, thread around y=300): swipe left from x=260 to x=170 opens
     context (`data-chat-context="open"`); swipe right inside context (x=240→320) closes it;
     swipe right (x=60→150) opens sessions (`data-chat-sessions="open"`); second right swipe on
     the visible scrim strip (x=300→360, outside the 24px edge guards) opens global
     (`#shell[data-nav="open"]`) and closes sessions; left swipe inside global sidebar
     (x=200→120) closes global.
   - Horizontal scroller: sign in `ses_e2erender`, expand the work group and
     `[data-part-id="prt_e2e_render_edit"] summary` so `.tool-diff__scroll` is mounted; assert
     its `scrollWidth > clientWidth`; swipe left over it changes `scrollLeft` and does not open
     a sidebar. (If layout differs, assert another existing overflowing element from the same
     fixture; do not add fixture files without listing them.)
   - Vertical scroll: sign in `ses_e2escroll`, read `#chat-scroll.scrollTop`, swipe vertically in
     the thread (x=200, y=250→380) and assert scrollTop changes and no sidebar opens.
   - Link: on `/projects` drag horizontally starting on a visible `.page a[href]` center (within
     edge guards); assert URL stays on `/projects`; right swipe still opens global.
   - Blocked surfaces: swipe starting on `[data-chat-composer-input]` opens nothing; open the
     command palette via `/` and swipe on `[data-command-palette]` opens nothing.
   - Non-chat `/projects` at 390: right swipe opens global, left closes; left when closed
     no-op.
   - `/login`: swipe right/left leaves no `#shell[data-nav="open"]` and URL unchanged.
   - 768-1023 chat (`800x900`, e.g. `ses_e2ealpha`): right swipe on thread opens global directly
     (sessions static); then close global (or use a fresh state) because with global open left
     swipe resolves to `close-global`; once closed, left swipe opens context (context drawer
     breakpoint `<=1359`).
   - Computed `touch-action` of `document.documentElement`: `pan-y pinch-zoom` at 1359px and
     `auto`/default at 1360px. Collect page errors; no real data; local artifacts only.
   - Preserve `playwright.config.ts` unrelated entries; add only the new testMatch line.
2. Docs/record: after gates, finalize statuses rather than claiming verified before running:
   update design status/review, plan status/plan-review section, journal README + new journal
   0079 (actual verification results and gate caveats), open-questions stage
   `0060-mobile-sidebar-swipe` resolved decisions, current-state Web UI mobile drawers/swipe
   paragraph, design/plans indexes. Preserve all unrelated concurrent working-tree edits; use
   targeted edits; no commit/push.
3. Gates: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`,
   `npm run typecheck:e2e`, `npm run check:i18n`, `npm test` (if default parallel times out,
   record exact timeout and run full UI + server explicit-worker suites as in journal 0074),
   `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e`. Record
   actual results in journal/plan. Do not claim a gate passed without output.

## Risks / verification checklist

- [x] Resolver handles all widths/states incl. stale flags, login, chat without shell, >=1360.
- [x] Pointer detector: touch-only, threshold/ratio/axis lock, edge guard, multi-pointer
      invalidation, all reset/cancel paths, blocked controls/modals/horizontal scrollers,
      idempotent cleanup/reset.
- [x] `installChrome` installs once, resets on route change, disposes on cleanup; opening global
      closes chat panels synchronously; existing controls unchanged.
- [x] `touch-action: pan-y pinch-zoom` scoped `<=1359px`; vertical scroll, pinch zoom, native
      horizontal scroll containers, and link no-navigation proven by touch E2E.
- [x] Existing desktop/mobile sidebar tests green; no unrelated working-tree changes clobbered
      (including dirty `docs/design/README.md`, `DESIGN.md`, `src/http/styles.css` hunks) —
      `spa-sidebar-controls` 6 passed and chat mobile-drawers E2E passed.
- [x] `npm run check:i18n` included and passed; docs indexes/open-questions/journal/current-state
      updated; no commit or push.

## Execution record

- `ui/swipe-navigation.ts` new; `useChrome.ts` integration; `styles.css` scoped `touch-action`
  expanded from initial `html`-only draft to `html, html *` with form controls `auto` and explicit
  horizontal-scroll-surface subtrees `pan-x pan-y pinch-zoom` (Chromium delivered
  `pointercancel` inside nested `overflow: auto` containers otherwise). Listeners use capture-phase
  passive options; `router.afterEach` resets and cleanup disposes.
- E2E swipes anchor on `.chat-thread__meta` (stable) and context-rail header instead of fixed
  thread coordinates; composer/palette test clears the draft before subsequent tests; 800px chat
  closes global before asserting left-swipe context.
- Verification: `npm run lint` (pass; 13 pre-existing warnings in `AppSshPanel.test.ts` and
  `AppPage.test.ts`), `typecheck` / `typecheck:ui` / `typecheck:e2e` (pass), `check:i18n` (pass:
  18 slices), `check:ui` (pass: 103 SFCs), `check:sensitive` (pass); targeted vitest
  `swipe-navigation` 16 + `useChrome` 13 = 29 passed; full UI `npm run test:ui` 119 files / 1009
  tests passed; targeted server `http/ui-manifest/login-spa/i18n-http/i18n-fonts` 5 files / 63
  tests passed; full `npm run test:e2e -- --project=spa` build + 175 passed / 1 skipped (new spec
  7/7 passed). Full server suite / default `npm test` not re-run (no server/schema changes; known
  in-container parallel timeout caveat). No commit or push.
