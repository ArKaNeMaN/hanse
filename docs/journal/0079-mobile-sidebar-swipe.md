# Journal 0079 - Mobile sidebar swipe navigation

Status: implemented and verified (UI + touch E2E + targeted server; full server suite not re-run),
2026-12-27. Design:
[`docs/design/0060-mobile-sidebar-swipe.md`](../design/0060-mobile-sidebar-swipe.md); plan:
[`docs/plans/0065-mobile-sidebar-swipe.md`](../plans/0065-mobile-sidebar-swipe.md).
Owner request (2026-12-27, Russian): add mobile swipes for sidebars; in chat swipes both ways open
the chat sidebars (sessions/context), on other pages swipe left opens the global sidebar; preferred
chat behavior: first swipe opens the sessions list, a repeated swipe opens the global sidebar.
English only.

## What shipped

- **Pure swipe module (`ui/swipe-navigation.ts`).** Exports `resolveSwipeAction` with the full
  width/state matrix: no action at `>=1360px`, `/login` always inert, effective flags normalized
  (`global <= 1023`, `sessions <= 767`, `context <= 1359`), global open precedence (left closes,
  right no-op), chat right -> sessions first / repeated -> global (or context close) / 768-1023 ->
  global / >=1024 no global, chat left -> close sessions or open context, other pages right ->
  global at `<=1023`. Exports constants (56px travel, 1.5 ratio, 12px axis lock, 24px edge guard),
  `isBlockedSwipeStart`, and `installSwipeNavigation` with idempotent `dispose()` and `reset()`.
- **Detector contract.** Touch-only Pointer Events; every touch `pointerdown` id enters the
  pointer set before eligibility so a second finger (including `isPrimary:false`) invalidates the
  active gesture until all pointers lift; first touch must be primary, outside the 24px viewport
  edge, and not blocked. Axis locks on first >=12px movement; vertical lock resets tracking; swipe
  fires only on horizontal pointerup with `|dx| >= 56` and `|dx| >= |dy| * 1.5`. Passive
  capture-phase document listeners, no `preventDefault`, no synthetic clicks. Resets on
  pointercancel, lostpointercapture, window blur, hidden visibilitychange, route change; cleanup
  removes listeners.
- **Blocked starts.** Inputs, textareas, selects, contenteditable (including plaintext-only and
  `isContentEditable`), `role=slider`, audio/video with controls, `[data-swipe-ignore]`, targets
  inside dialogs, any open `dialog[open]`, modal `role=dialog[aria-modal=true]`, command palette
  (`[data-command-palette]`), and ancestors with `overflow-x: auto|scroll` and
  `scrollWidth > clientWidth + 1`.
- **Chrome integration (`ui/composables/useChrome.ts`).** Installs once in `installChrome()` and
  resolves page from the live route plus `#chat-shell` presence; uses live `window.innerWidth` and
  shell/chat store flags. `open-global` synchronously closes `chatUi` sessions/context/queue then
  calls `shellStore.openDrawer()`; `close-global` calls `shellStore.close(true)`; chat actions use
  existing setters. `router.afterEach` calls `swipe.reset()`; returned cleanup calls
  `swipe.dispose()`.
- **Touch-action CSS (`src/http/styles.css`, `<=1359px`).** Scoped block sets
  `touch-action: pan-y pinch-zoom` on `html, html *`; resets input/textarea/select/contenteditable
  to `auto`; reclaims `pan-x pan-y pinch-zoom` on native horizontal scroll surfaces and their
  subtrees (diff/code/table/pre/tab strips, memory/image/SSH tables, source preview/logs, etc).
  Desktop `>=1360px` is untouched. No colors/sizes/motion/visual tokens added.
- **Tests/docs.** New `test/ui/swipe-navigation.test.ts` (16 tests) and
  `ui/composables/useChrome.test.ts` additions (3 integration tests) cover exhaustive resolver
  matrices, stale flags, threshold/ratio/axis/edge, mouse/pen ignore, multi-touch invalidation,
  cancel/lost-capture/blur/visibility/reset, blocked targets, cleanup, chat vs other vs login page
  detection, synchronous panel closing, route reset, and dispose. New
  `e2e/spa-sidebar-swipe.spec.ts` (7 tests, touch CDP at 390x844 plus 800x900) covers the chat
  drawer hierarchy, reverse closes/global close, native horizontal diff scroll, native vertical
  thread scroll, link no-navigation, composer/command-palette ignored, non-chat global open/close,
  login ignore, 768-1023 chat, and computed `touch-action` at 1359 (`pan-y pinch-zoom`) vs 1360
  (`auto`). `playwright.config.ts` `spa` testMatch includes the new spec. `DESIGN.md` §4.3/§5.16,
  indexes, open questions, and `docs/current-state.md` updated.

## Implementation notes and fixes during verification

- `touch-action` on `html` alone was not sufficient: Chromium delivered `pointercancel` after
  touch slop inside nested `overflow: auto` containers (`#chat-scroll`, `.chat-context`, sidebar
  nav) because their computed `touch-action` was still `auto`. The scoped rule now covers
  `html, html *` with explicit form-control and horizontal-scroll-surface exceptions; touch E2E
  proves both native horizontal diff scrolling and vertical thread scrolling while swipes work
  inside the chat/context/sidebar containers.
- Listener registration uses capture-phase passive listeners so pointerdown/up are delivered even
  while transient loading/permission overlays unmount.
- E2E swipes anchor on stable `.chat-thread__meta` / context-rail header points instead of fixed
  thread coordinates (fixture approval/question/code surfaces can cover fixed points); the
  composer/palette test clears its draft after asserting so subsequent tests do not inherit the
  fixture draft/palette state; the 800px test closes the global drawer before asserting a left
  swipe opens context (global-open precedence).
- No server/API/schema/DB changes, no new dependencies, no new copy/i18n keys; no commit or push.
  Unrelated concurrent working-tree edits (`docs/design/README.md` session-branch entry, chat
  i18n/warning changes, `ChatPage.vue`/chat tests, existing untracked design/test files) were
  preserved and not clobbered.

## Verification evidence

- `npm run lint` - pass; 13 pre-existing warnings in `ui/components/AppSshPanel.test.ts` and
  `ui/pages/AppPage.test.ts`, no errors.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e` - pass.
- `npm run check:i18n` - `check:i18n ok (18 slices, 0 allowlisted files, 9 non-UI literals)`.
- `npm run check:ui` - `check:ui ok (103 SFCs, sentinel present)`, chat chunk 85,031 B gzip
  (budget 256,000 B), mermaid frame 2,447,539 B gzip.
- `npm run check:sensitive` - passed.
- Targeted unit: `npx vitest run test/ui/swipe-navigation.test.ts ui/composables/useChrome.test.ts`
  -> 2 files, 29 tests passed (16 + 13).
- Full UI: `npm run test:ui` -> 119 files, 1009 tests passed (212.95s).
- Targeted server: `npx vitest run --project server test/http.test.ts test/ui-manifest.test.ts
  test/login-spa.test.ts test/i18n-http.test.ts test/i18n-fonts.test.ts --maxWorkers=2 --reporter=dot`
  -> 5 files, 63 tests passed (37.55s).
- Full build + touch E2E: `PLAYWRIGHT_CHROMIUM=/usr/bin/chromium npm run test:e2e -- --project=spa
  --reporter=line` -> build passed; Playwright 176 total (new spec 7/7 passed): 175 passed, 1
  skipped (11.3m). Existing `spa-sidebar-controls.spec.ts` 6/6 and chat mobile-drawers E2E passed.
- Full server suite / default `npm test` was not re-run: this stage changes no server/schema code
  and the known in-container parallel `npm test`/`onTaskUpdate` timeout caveat still applies
  (journals 0074/0075). Targeted server document/manifest/auth/i18n tests passed instead.
- No commit or push; changes left for operator review.
