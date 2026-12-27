# Mobile sidebar swipe navigation

> Status: **implemented and verified**, revision 4; design review rounds 1-2 PASS WITH FIXES
> folded; plan review `momus` round 1 FAIL (folded) and round 2 OKAY WITH FIXES (folded).
> Plan: [`docs/plans/0065-mobile-sidebar-swipe.md`](../plans/0065-mobile-sidebar-swipe.md).
> Journal: [`docs/journal/0079-mobile-sidebar-swipe.md`](../journal/0079-mobile-sidebar-swipe.md).
> Owner request (follow-up to `0057-sidebar-controls`): add mobile swipe gestures for sidebars.
> In chat, horizontal swipes open the chat sidebars (sessions list and context); on all other
> pages only a left-sidebar swipe opens the global sidebar. Preferred chat behavior: the first
> right swipe opens the sessions list; a repeated right swipe then opens the global sidebar.
> English only.

## 1. Context

- Drawer sidebars are CSS breakpoint driven: global sidebar is an off-canvas drawer at
  `<= 1023px` (`#shell[data-nav]`, `useShellStore.openDrawer()/close()`); the chat sessions rail
  is a drawer at `<= 767px` (`chatUi.sessionsOpen` / `#chat-shell[data-chat-sessions]`); the
  chat context rail is a drawer at `<= 1359px` (`chatUi.contextOpen` /
  `#chat-shell[data-chat-context]`). At `>= 1360px` both chat rails are docked/desktop and the
  global sidebar is fixed at `>= 1024px`.
- Existing mobile controls remain: global nav toggle/close and scrim, chat sessions toggle and
  rail close, chat context topbar toggle and rail close, chat scrim, Escape handling. Opening the
  global drawer mutates `#shell[data-nav]`, and `ChatPage`'s existing `MutationObserver` closes
  open chat drawers when that attribute becomes `open`.
- There are no touch/swipe gestures today. The static shell sets the mobile viewport meta, and
  `ChatPage` sets `interactive-widget=resizes-content`; no page sets `touch-action` globally.
- Target source state is uncommitted/concurrent work in the repository; this stage should avoid
  touching unrelated i18n/chat-warning/application-page changes.

## 2. Requirements and acceptance criteria

| ID | Requirement | Acceptance |
|---|---|---|
| S1 | Chat mobile swipes open both chat sidebars. | On a chat drawer layout, swipe right opens sessions when no chat drawer is open; swipe left opens context. |
| S2 | Chat second right swipe opens global sidebar. | With sessions open, another right swipe opens the global sidebar and closes the chat drawer; with no sessions drawer (e.g. 768-1023px chat) a right swipe opens the global sidebar directly. |
| S3 | Other pages only swipe the global sidebar. | On non-chat routes at `<= 1023px`, swipe right opens the global sidebar and swipe left closes it; swipe left does nothing when closed. At `> 1023px` swipes do not open fixed sidebars. |
| S4 | Opposite swipes close open drawers. | Left swipe closes global/sessions; right swipe closes context. Existing scrim, buttons, Escape, and focus behavior remain untouched. |
| S5 | Gestures are touch-only and do not break scrolling. | Mouse/pen and vertical scroll/pinch/horizontal scroll containers/dialogs/inputs are not interpreted as swipes. Vertical scrolling and horizontal code/diff/table scroll still work natively. |
| S6 | Gesture recognition is deterministic and accessible. | Minimum horizontal distance 56px, horizontal dominance `abs(dx) >= abs(dy) * 1.5`, vertical axis lock at 12px, single primary touch pointer only, cleanup on pointercancel/unmount; swipe remains an enhancement and every sidebar still has its visible control. |
| S7 | No login gesture or accidental navigation. | Login page ignores swipes; no click/navigation is synthesized by a recognized swipe; gestures do not fire inside modal dialogs or editable controls. |

## 3. Design decisions

### 3.1 Gesture surface and touch-action

- In `src/http/styles.css`, scoped to `@media (max-width: 1359px)` (no swipe action exists at
  `>= 1360px`, so desktop touch behavior is untouched): set `touch-action: pan-y pinch-zoom` on
  `html, html *`; reset form controls/contenteditable to `auto`; and reclaim
  `touch-action: pan-x pan-y pinch-zoom` on native horizontal scroll surfaces and their
  descendants (diff/code/table/pre/tab strips and equivalent lists). This keeps vertical
  panning and pinch-zoom native while delivering horizontal touch pointer events to JS inside
  nested vertical scrollers instead of browser pointer-cancel/navigation. Double-tap zoom is
  disabled on these widths as an accepted tradeoff of `pan-y pinch-zoom`; visible sidebar
  controls remain the fallback. `touch-action` support is not fully uniform on older iOS Safari;
  Chromium E2E validates the intended behavior, and system/browser edge-back gestures win over
  page gestures on iOS/Android.
- Native horizontal scroll containers (code/diff blocks, tables, other `overflow-x: auto|scroll`
  regions) still scroll with a horizontal finger drag; the browser cancels the pointer gesture
  on them (`pointercancel`), and the detector also ignores a start inside a horizontally
  scrollable ancestor.
- Use Pointer Events on `document`/`window` (capture-phase passive listeners; no
  `preventDefault`), not touch events: one unified path for touch pointers, clean cancellation,
  robust delivery while transient loading overlays unmount, and no scroll-jank listener. Only
  `event.pointerType === "touch"` is accepted; mouse/pen are ignored.
- Gestures work anywhere on the page except ignored surfaces, not only edge strips. Starts
  within `SWIPE_EDGE_GUARD_PX = 24` of the left/right viewport edge are ignored so system/browser
  edge-back gestures are not fought; users swipe in from just inside the edge. Though the guard
  may still be narrower than some OS edge-back zones, the residual risk is accepted because the
  visible controls remain the fallback. Edge-only detection was rejected: it conflicts with
  system/browser edge back gestures and misses swipable page content.

### 3.2 Gesture recognition (pure module `ui/swipe-navigation.ts`)

- Constants: `SWIPE_MIN_DISTANCE_PX = 56`, `SWIPE_DIRECTION_RATIO = 1.5`,
  `SWIPE_AXIS_LOCK_PX = 12`, `SWIPE_EDGE_GUARD_PX = 24`.
- On `pointerdown`: accept touch pointers and process every touch pointer id first (including
  `isPrimary === false`), then decide eligibility. A single primary touch outside the edge guard
  whose target is not blocked starts tracking; a second touch pointerdown cancels/resets the
  active gesture and invalidates it, so neither pinch nor the remaining finger can complete a
  swipe. Pointer tracking only restarts on a fresh single pointerdown after all pointers lift.
- On `pointermove` for the tracked pointer: after the first 12px movement, lock axis by larger
  delta; vertical lock cancels tracking (native scroll), horizontal lock continues. On
  `pointerup`, if horizontal lock was reached and `abs(dx) >= 56` and
  `abs(dx) >= abs(dy) * 1.5`, report direction `"left"` (`dx < 0`) or `"right"` (`dx > 0`).
  `pointercancel`, `pointerup`, `lostpointercapture`, `window.blur`, hidden
  `visibilitychange`, and second-pointer conflicts reset active state. The module exposes
  `reset()` for `installChrome`'s `router.afterEach` to call on route changes; the module does
  not subscribe to the router itself.
- Blocked starts (`target instanceof Element` guard before every `closest`):
  - editable/form controls: `input`, `textarea`, `select`,
    `[contenteditable]:not([contenteditable="false"])` (covers `plaintext-only` and inherited
    editability; also `HTMLElement.isContentEditable`), `[role="slider"]`,
    `audio[controls]`, `video[controls]`;
  - any open modal/overlay: `dialog[open]`, `[role="dialog"][aria-modal="true"]:not(dialog)`
    (same check `ChatPage` uses for keyboard focus), or `[data-command-palette]`; or target
    inside a dialog;
  - a target/ancestor with `overflow-x: auto|scroll` and `scrollWidth > clientWidth + 1`;
  - `[data-swipe-ignore]` opt-out attribute for future surfaces.
- Do not synthesize clicks or block clicks; Chromium's touch gesture suppression after a
  horizontal drag already prevents link activation (verified in a touch CDP smoke); touch E2E
  also asserts drag-over-link causes no navigation.
- Export `installSwipeNavigation(onSwipe: (direction: "left" | "right") => void):
  { dispose(): void; reset(): void }` with full idempotent listener cleanup and a `reset()`
  for route changes. Install once in `installChrome()` (`ui/composables/useChrome.ts`), whose
  cleanup must call `dispose()` and whose `router.afterEach` calls `reset()`; do not add
  per-page listeners.

### 3.3 State resolution (pure `resolveSwipeAction`)

`resolveSwipeAction(direction, state)` with state:
`{ page: "chat" | "other" | "login"; viewportWidth: number; globalOpen: boolean;
sessionsOpen: boolean; contextOpen: boolean }`. Existing drawer breakpoints:
`global <= 1023`, `sessions <= 767`, `context <= 1359`; no action at `>= 1360` (early return
before any state handling). Flags are normalized by the current width before use, because
`chatUi` flags are not cleared on resize and the global drawer auto-close only runs at `>= 1024`:
`globalOpen = state.globalOpen && viewportWidth <= 1023`,
`sessionsOpen = state.sessionsOpen && viewportWidth <= 767`,
`contextOpen = state.contextOpen && viewportWidth <= 1359`. Stale flags beyond their breakpoint
are ignored (no stale close/open actions).

- `page === "login"`: no action (explicit resolver state; `installChrome` computes the page from
  the live route at gesture time).
- If effective `globalOpen`: direction `"left"` -> `close-global`; direction `"right"` -> no
  action.
- Chat page:
  - direction `"right"`:
    - if sessions drawer exists (`<= 767`): effective `sessionsOpen` -> `open-global` (closes
      chat panels); else effective `contextOpen` -> `close-context`; else `open-sessions`.
    - if no sessions drawer (`768-1023`): effective `contextOpen` -> `close-context`; else
      `open-global`.
    - at `>= 1024`: effective `contextOpen` -> `close-context`; else no action (global is
      fixed).
  - direction `"left"`:
    - effective `sessionsOpen` -> `close-sessions`;
    - else if not effective `contextOpen` and context drawer exists (`<= 1359`) ->
      `open-context`;
    - else no action.
- Other pages:
  - direction `"right"`: global drawer exists (`<= 1023`) -> `open-global`; else no action.
  - direction `"left"`: no action (global open handled above).
- Live route/page detection in `installChrome` at gesture time: `matchPage` on
  `router.currentRoute.value.path`; login route id -> `"login"`; chat route with live
  `#chat-shell` -> `"chat"`; everything else (including chat route without shell) -> `"other"`.

Action application in `installChrome`:
- `open-global`: close chat `sessionsOpen`, `contextOpen`, `queueOpen`, then
  `shellStore.openDrawer()` (same existing focus-after-open behavior).
- `close-global`: `shellStore.close(true)`.
- `open-sessions`/`close-sessions`/`open-context`/`close-context`: existing `chatUi` setters
  (mutual exclusion stays in `chatUi`).

### 3.4 Interaction flow summary

- Chat `<= 767`, closed: right -> sessions; left -> context.
- Chat `<= 767`, sessions open: right -> global (chat drawer closes); left -> sessions close.
- Chat `<= 767`, context open: right -> context close; left -> no action.
- Chat `768-1023`, closed: right -> global; left -> context.
- Chat `1024-1359`, closed: left -> context; right -> no action.
- Any page, global open: left -> global close; right -> no action.
- Non-chat `<= 1023`, closed: right -> global; left -> no action.
- Any page `>= 1360`: no action.

### 3.5 Accessibility, focus, and motion

- Swipes duplicate existing visible controls; they are not the only way to open/close drawers.
- Opening/closing uses the existing store paths: global open focuses the first nav item after
  open; global close returns focus to the nav toggle (`close(true)`); chat drawer focus behavior
  is unchanged from existing toggle/scrim/Escape paths.
- Existing CSS drawer transitions remain; no new animation or color tokens. Gesture constants
  are interaction mechanics documented in `DESIGN.md` (new mobile swipe paragraph in §4.3 and a
  §5.16 reference).
- Keep `touch-action: pan-y pinch-zoom` on `html, html *` with the form-control and horizontal
  scroll-surface exceptions so pinch zoom remains available; no screen-orientation or keyboard
  changes.

## 4. Alternatives considered

- **Touch events with non-passive `touchmove`:** rejected: adds scroll-blocking main-thread
  listeners; Pointer Events with `touch-action: pan-y pinch-zoom` plus passive listeners achieve
  the same without janking scrolling and preserve native pinch zoom/horizontal scrollers.
- **Edge-only swipe zones:** rejected: conflicts with system edge-back gestures, is harder to
  discover in chat thread, and the owner described generic swipes.
- **Per-component listeners (ChatPage + Shell):** rejected: duplicated gesture state and
  ordering conflicts; one global installer with a pure route/state resolver is simpler and
  testable.
- **Persisting swipe settings:** rejected: no preference requested; gestures are always active
  on touch drawer layouts.
- **Opening global directly with right swipe in chat when sessions closed:** rejected by the
  owner's preferred flow (first sessions, second global).

## 5. Non-goals

- No server/API/DB/schema changes, no new dependencies, no new visible copy/i18n keys.
- No gesture-drag-follow animation or interactive edge rubber-banding.
- No desktop mouse-drag navigation, no swipe gestures for tabs/carousels, no changes to desktop
  sidebar resize/collapse controls.
- No change to existing mobile drawer buttons, scrims, focus traps, or keyboard shortcuts.

## 6. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Vertical scroll or pinch broken by gesture detection | `touch-action: pan-y pinch-zoom`; vertical axis lock cancels tracking; no preventDefault; pointercancel resets. |
| Horizontal code/diff/table scroll hijacked | Ignore starts inside horizontally scrollable ancestors; browser emits pointercancel for native horizontal scroll; pointercancel never triggers swipe. |
| Accidental navigation from a swipe over a link | No click synthesis; Chromium suppresses click after horizontal touch drag; verify in touch E2E; mobile controls remain primary. |
| Drawer-open state conflict between chat and global | `open-global` closes chat panels before `shellStore.openDrawer()`; existing MutationObserver also closes them; resolver handles all states deterministically. |
| Gesture active inside modal/input | Blocked selector + open-modal document check at pointerdown; a second touch pointerdown cancels/invalidates the active gesture, and a new gesture requires a fresh single pointerdown after all pointers lift. |
| Listener leaks / duplicate install | One install in `installChrome`, cleanup returned and called; tests verify removeEventListener/cleanup. |
| Route/width edge cases | Pure resolver matrix tests for 390/767/768/1023/1024/1359/1360 and every open-state combination; E2E touch at 390 and non-chat page. |
| Existing desktop/mobile tests break | Listener ignores mouse/pen; existing controls untouched; E2E new spec uses `hasTouch: true`; existing sidebar-controls specs stay green. |
| Stale flags after viewport resize | Resolver normalizes every flag against the active breakpoint and early-returns no action at `>= 1360`; matrix tests include stale flags. |
| Lost pointerup wedges gesture state | Reset on second pointer, pointercancel, lostpointercapture, blur, hidden visibilitychange, route change; idempotent dispose. |
| System/browser edge-back conflicts (iOS/Android) | 24px edge-start guard; gestures available just inside the edge; system gesture behavior and residual narrower OS-zone risk remain accepted and documented. |
| Older iOS Safari touch-action differences | Scoped `pan-y pinch-zoom` with visible controls fallback; Chromium E2E validates logic; note accepted browser support limitation. |

## 7. Verification plan

- Unit (ui project; jsdom has no `PointerEvent`, so add a test event helper that creates a
  cancelable `Event`/`MouseEvent` with `pointerId`, `pointerType`, `isPrimary`, `clientX/Y`):
  - `resolveSwipeAction` exhaustive matrix across breakpoints (390/767/768/1023/1024/1359/1360)
    and every open/session/context/global/login state, including stale flags and no actions at
    `>= 1360`.
  - `installSwipeNavigation` with synthetic touch pointer events: right/left threshold,
    ratio/axis lock, edge-start guard, pointercancel/lostpointercapture/blur/visibility/route
    reset, mouse/pen ignored, multi-touch invalidates active and ignores remaining finger,
    editable (`plaintext-only`/`isContentEditable`)/dialog/horizontal-scroller/
    `data-swipe-ignore` blocked starts, cleanup removes all listeners and is idempotent.
  - `installChrome` integration: chat route vs other route vs login route; live route change;
    `chatUi`/`shell` store mutations; global opening closes chat panels synchronously; header
    no navigation on swipe; cleanup.
- Browser/E2E (`spa-sidebar-swipe.spec.ts`, added to `playwright.config.ts` `spa` testMatch,
  `test.use({ hasTouch: true })`, CDP `Input.dispatchTouchEvent` helper):
  - 390px chat: left opens context, right closes context; right opens sessions, second right
    opens global and closes chat drawer, left closes global; swipe left over a horizontal
    scroller does not open a sidebar and changes the scroller's `scrollLeft` (native horizontal
    scroll proven); swipe over a link does not navigate; modal/input ignored.
  - 390px chat vertical touch drag changes the thread's vertical scroll position (native
    vertical scroll proven, no drawer opens).
  - 390px non-chat (`/projects`): right opens global, left closes, left when closed does
    nothing; `/login` ignores swipes.
  - Required 768-1023 chat case: right swipe opens global directly (sessions static); context
    drawer still opens via left swipe if practical; collect page errors; local artifacts only,
    no real data.

## 8. Open questions

None. Owner request resolves the chat hierarchy (first sessions, second global); reverse-swipe
close, anywhere-surface filtering, breakpoint alignment, current-page-only swipe, and
touch-only detection are recorded implementation decisions above.

## 9. Review

### Round 1 (`oracle`, 2026-12-27): PASS WITH FIXES

Findings folded into revision 2:

1. Normalize drawer flags by breakpoint (`global <=1023`, `sessions <=767`, `context <=1359`) and
   early-return no action at `>= 1360`; matrix covers stale flags.
2. Login is an explicit resolver state computed from the live route at gesture time.
3. Multi-pointer handling specified: second touch invalidates active gesture; reset on
   pointercancel/lostpointercapture/blur/visibility hidden/route change; controller exposes
   `reset()` and idempotent `dispose()`.
4. Editable-target filter covers `plaintext-only`/`isContentEditable` and guards element checks.
5. iOS Safari/system edge-back risk documented; 24px edge-start guard; `touch-action` scoped to
   `@media (max-width: 1359px)`; double-tap zoom tradeoff noted; visible controls fallback.
6. Verification plan adds E2E testMatch entry, login ignore, horizontal scroller/link checks,
   required 768-1023 chat case, and jsdom pointer-event helper; DESIGN.md/index updates preserve
   unrelated concurrent diffs.

Re-review of revision 2: **PASS WITH FIXES** (no blockers).

### Round 2 (`oracle`, 2026-12-27): PASS WITH FIXES (minor)

Findings folded into revision 3:

1. Risk-table wording now matches the multi-pointer contract (second touch cancels/invalidates).
2. E2E plan asserts horizontal scroller `scrollLeft` changes and vertical thread scroll changes.
3. `SWIPE_EDGE_GUARD_PX` widened to 24px with residual OS-zone risk recorded.
4. Route-change reset is owned only by `installChrome`'s `router.afterEach` calling module
   `reset()`; the module does not subscribe to the router.

Design cleared for planning.

### Implementation notes (revision 4)

- `touch-action` on `html` alone was insufficient inside nested vertical scroll containers
  (Chromium canceled horizontal pointers inside `overflow: auto` chat drawers/thread before the
  detector could see them); the scoped rule now covers `html, html *` with form-control and
  horizontal-scroll-surface exceptions, verified by touch CDP E2E for both horizontal diff
  scrolling and vertical thread scrolling.
- Touch CDP E2E anchors swipes on the stable `.chat-thread__meta` strip rather than fixed thread
  coordinates, because fixture loading/approval overlays and horizontal code blocks can transiently
  cover fixed points; the composer/palette test clears its draft before the next test to avoid
  fixture draft leakage.
- Full UI and touch E2E gates passed; targeted server document/manifest/i18n tests passed; the
  full server suite was not re-run because this stage changes no server/schema code and the known
  in-container parallel `npm test` timeout caveat still applies (see journal 0079).
