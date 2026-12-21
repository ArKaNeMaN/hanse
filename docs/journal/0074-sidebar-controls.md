# Journal 0074 - Sidebar controls

Status: implemented and verified, 2026-12-21. Design:
[`docs/design/0057-sidebar-controls.md`](../design/0057-sidebar-controls.md); plan:
[`docs/plans/0061-sidebar-controls.md`](../plans/0061-sidebar-controls.md).
Owner request (2026-12-21, Russian): on desktop, resize and hide both chat sidebars; for the
global sidebar add an icon-only compact mode with right-side hover tooltips and project
initials inside project icons (`skills-hub` -> `SH`, `ExtendedStats` -> `ES`). English only.

## What shipped

### Global sidebar compact mode (>= 1024px)

- `useShellStore` owns persisted compact state in `hanse:ui:sidebar-compact` (`"1"`/`"0"`);
  the root `html[data-sidebar="compact"]` attribute is applied on store creation and in
  `install()`, and pre-painted by the inline script in `documentPage()`.
- Compact width uses `--sidebar-w-compact: 4rem`. Labels, nav labels, counts, the operator
  name, and theme text are hidden. Head/nav/footer layout centers icon-only rows; the footer
  stacks the avatar, theme toggle, and sign-out.
- `projectInitials()` (from `ui/project-initials.ts`) drives `.nav-item__initials` monogram
  tiles: `skills-hub` -> `SH`, `ExtendedStats` -> `ES`, `HTTPServer` -> `HS`, `my app` -> `MA`,
  `hanse` -> `HA`, `x` -> `X`; one token maps to first two letters and app counts render
  `1 app`/`N apps`.
- Active project rows keep the `.nav-item__mark` check glyph next to the icon (non-color cue),
  and compact links get explicit aria-labels including pending/app counts.
- Compact controls omit native `title`. One teleported `.tooltip.tooltip--right` (role
  tooltip, `aria-describedby`) shows on hover and focus with priority, wraps/clamps to the
  viewport, and hides on leave/blur, nav scroll, window resize, compact-off, and unmount.
- Mobile drawer below `1024px` is unchanged.

### Desktop chat rails (>= 1360px)

- New `ui/stores/chat-layout.ts` persists `hanse:ui:chat-rails` (`sessionsWidth`,
  `contextWidth`, `sessionsCollapsed`, `contextCollapsed`); the wide breakpoint is 1536px.
- Bounds tokens: `--chat-sessions-min/max/max-wide` 224/416/480 and
  `--chat-context-min/max/max-wide` 256/352/384. `.chat-shell`-scoped variables
  `--chat-*-w`, `--chat-*-max-active`, and `--chat-*-actual` implement the clamp formula;
  `.chat-shell` grid placement is explicit so a collapsed rail does not break auto placement.
- Collapse sets the rail column/actual to `0px` and `display: none` while the rail component
  stays mounted. Desktop controls: `.chat-sessions-collapse`/`.chat-context-collapse` and
  restore `.chat-sessions-expand`/`.chat-context-expand` (`TopbarActions` owns context expand).
  Focus transfers hide -> restore and restore -> hide.
- Thread-side 8px `ChatRailResizeHandle` separators (role separator, aria values) support
  primary-button pointer drag (live update, persist on up/cancel) and keyboard direction
  steps 16/64px plus Home/End; no reset gesture. Narrow `<1360px` drawers/toggles are
  unchanged; `chatUi.reset()` does not clear chat layout.

### Tests and docs

- New/updated UI tests: `test/ui/project-initials.test.ts`, `test/ui/rail-layout.test.ts`,
  `test/ui/shell-store.test.ts`, `test/ui/app-sidebar-compact.test.ts`,
  `test/ui/chat-layout.test.ts`, `test/ui/chat-rail-resize.test.ts`,
  `test/ui/chat-sidebar-controls.test.ts`, and extended `test/ui/shell-scripts.test.ts`.
- E2E: `e2e/spa-sidebar-controls.spec.ts` plus `playwright.config.ts` testMatch entry.
- `DESIGN.md` extended: tokens §4.2, compact shell §4.3, desktop chat §4.4/§5.16, active mark
  §5.9, `.tooltip--right` §5.13.

## Decisions and assumptions

- Owner request resolves scope; no open questions.
- Single-token project initials use the first two letters (`hanse` -> `HA`).
- Preferences are browser-wide (`localStorage`), not per project/app.
- Breakpoints: compact global sidebar at `>= 1024px`; desktop chat rails at `>= 1360px`.
- Wide bounds apply at `>= 1536px`; persisted widths clamp to active bounds at narrower widths.
- Thread-side handles keep the sessions scrollbar usable; no reset gesture (removed the
  pointer-only double-click affordance).
- No server/API/schema changes; no new dependencies.

## Verification evidence

- `npm run lint`: checked 1114 files, no fixes.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`: passed.
- Targeted Phase A: `npx vitest run test/ui/project-initials.test.ts
  test/ui/rail-layout.test.ts` -> 2 files, 19 tests passed.
- Targeted Phase B: app-sidebar-compact (14), AppChrome (3), shell-store (8), shell-scripts
  (5) -> 4 files, 30 tests passed.
- Full UI: `npx vitest run --project ui` -> 108 files, 950 tests passed (201.36s).
- Full server: `npx vitest run --project server --maxWorkers=2 --reporter=dot` -> 222 files
  passed | 4 skipped (226); 3826 tests passed | 4 skipped (3830); 1097.85s. Targeted affected
  server tests `http.test.ts`, `ui-manifest.test.ts`, `ui-props-auth.test.ts` -> 3 files, 86
  tests passed.
- `npm test` caveat: plain `npm test` (default parallelism) exceeded 600s and 1800s host/tool
  timeouts in this container. The full UI and full server project runs above passed with
  explicit workers; plain `npm test` did not exit 0.
- `npm run build` passed; `npm run check:ui` passed (99 SFCs, sentinel; ChatPage chunk
  84966 B gzip budget 256000 B; frame 2447539 B gzip); `npm run check:sensitive` passed.
- E2E: targeted `npx playwright test e2e/spa-sidebar-controls.spec.ts --reporter=list` -> 5
  passed; full `npm run test:e2e -- --reporter=dot` -> 164 passed, 1 skipped (165 total,
  9.9m); CLS/first-paint checks green.

## Accepted debt and status

- No deployment performed.
- No commit (owner did not authorize commit/push).
- Generated ignored assets were refreshed by the build; no tracked artifacts were added.
