# Sidebar controls: resizable chat rails and compact global sidebar

> Status: **implemented and verified, 2026-12-21**; design review round 1 PASS WITH FIXES folded,
> round 2 PASS WITH FIXES (minor) folded; plan review `momus` OKAY WITH FIXES folded; journal 0074.
> Owner request (2026-12-21), Russian: on desktop, resize and hide both chat sidebars; for the
> global sidebar add a compact icon-only mode with right-side hover tooltips and project initials
> inside project icons (`skills-hub` -> `SH`, `ExtendedStats` -> `ES`). English only.

## 1. Context

- The global sidebar (`ui/components/AppSidebar.vue`, teleported into `#sidebar`) is a fixed
  `14.5rem` column at `>= 1200px`, `13.25rem` at `1024-1199px`, and an off-canvas drawer below
  `1024px`. It lists Workbench links, up to six project links (active project always included),
  and the operator footer. Widths are root CSS tokens in `src/http/styles.css`; there is no
  collapse state, pre-paint state, or persistence.
- The chat workspace (`ui/pages/ChatPage.vue`) is a three-pane grid at `>= 1360px`: sessions rail
  (`17rem`, widening to `25.5rem` at `>= 1536px`), thread, and context rail (`20rem`). At
  `<= 1359px` the context rail is a right drawer; at `<= 767px` the sessions rail is also a
  drawer. Dock visibility at desktop is unconditional; `chatUi.sessionsOpen` and
  `chatUi.contextOpen` only drive narrow-width drawers and are reset by `chatUi.reset()` on
  route leave.
- No JS resize or persistence exists for either surface. The only persisted UI preferences are
  `hanse:ui:app-groups:*` (`ui/composables/useAppGroups.ts`), `hanse-theme`
  (`ui/stores/theme.ts`), and `hanse.skills.density` (`ui/pages/SkillsPage.vue`). The theme
  preference is applied before paint by the inline script in `documentPage()` (`src/http/ui.ts`).

## 2. Requirements and acceptance criteria

| ID | Requirement | Acceptance |
|---|---|---|
| R1 | Desktop chat rails can be resized. | At `>= 1360px` both rails have visible-on-hover/focus drag boundaries and keyboard resize; widths stay within active bounds and update the grid live. |
| R2 | Desktop chat rails can be hidden and restored. | Each rail has a desktop-only hide control and a desktop-only restore control; a hidden rail leaves the grid and the thread takes the space. |
| R3 | Desktop chat layout survives navigation/reload. | Width overrides and hidden state persist locally; malformed storage falls back safely. |
| R4 | Narrow chat behavior is unchanged. | Below `1360px`, the existing drawer breakpoints, toggles, scrim, Escape handling, and open/close state are unchanged. |
| R5 | Global sidebar has a desktop compact mode. | At `>= 1024px` a toggle switches between expanded and icon-only `4rem` sidebar; below `1024px` the drawer stays expanded. |
| R6 | Compact mode shows only icons plus right-side tooltips. | Labels, nav labels, counters, and theme text are hidden; hovering or focusing an icon shows a tooltip to its right with the full name; tooltips are not shown when expanded. |
| R7 | Projects are distinguishable in compact mode. | Project items render initials inside their icon tile instead of the folder glyph, using the first and last word; `skills-hub` -> `SH`, `ExtendedStats` -> `ES`. |
| R8 | Preferences persist and remain accessible. | Compact mode and chat rail layout persist in `localStorage`; controls expose `aria-label`/`aria-expanded`, handles expose separator semantics and keyboard operation, compact items have explicit accessible names, and focus moves to the matching restore/hide control on toggle. |

## 3. Design decisions

### 3.1 Tokens and geometry (extend DESIGN.md first)

Add to `:root` in `src/http/styles.css` and document in `DESIGN.md` Sections 4.2, 4.3, 4.4, 5.9,
5.13, and 5.16:

| Token | Value | Purpose |
|---|---|---|
| `--sidebar-w-compact` | `4rem` (64px) | Compact global sidebar at `>= 1024px` |
| `--chat-sessions-min` | `14rem` (224px) | Sessions rail minimum |
| `--chat-sessions-max` | `26rem` (416px) | Sessions rail maximum below `1536px` |
| `--chat-sessions-max-wide` | `30rem` (480px) | Sessions rail maximum at `>= 1536px` |
| `--chat-context-min` | `16rem` (256px) | Context rail minimum |
| `--chat-context-max` | `22rem` (352px) | Context rail maximum below `1536px` |
| `--chat-context-max-wide` | `24rem` (384px) | Context rail maximum at `>= 1536px` |

Defaults stay unchanged: `--sidebar-w`, `--sidebar-w-mid`, `--chat-sessions`,
`--chat-sessions-wide`, `--chat-context`.

Active bounds are breakpoint-aware so the wide default (`25.5rem`) remains resizable:

| Viewport | Sessions range | Context range | Worst-case thread |
|---|---|---|---|
| `1360-1535px` | 224-416px | 256-352px | `1360 - 232 - 416 - 352 = 360px` |
| `>= 1536px` | 224-480px | 256-384px | `1536 - 232 - 480 - 384 = 440px` |

`--chat-sessions-max-wide`/`--chat-context-max-wide` apply only at `>= 1536px`. CSS uses `clamp()`
against the media-active bound so a persisted wide width renders safely in a narrower desktop
window. Persisted values are validated against the absolute wide maximum.

The resize hit strip reuses `--space-2` (8px) and feedback line uses `--line-strong`,
`--brass`, and existing focus-visible ring; keyboard steps reuse `--space-4` (16px) and
`--space-16` (64px). The monogram tile reuses `--space-6` (24px). No new colors, fonts, radii,
or motion values are introduced.

### 3.2 Global sidebar compact mode

- **State ownership and pre-paint.** `useShellStore` (`ui/stores/shell.ts`) already owns the
  sidebar behavior. Add `compact: Ref<boolean>`, `setCompact(next)`, `toggleCompact()`, and
  storage key `hanse:ui:sidebar-compact` (`"1"` compact, `"0"` expanded, read/write in
  `try/catch`). The store owns the root attribute `html[data-sidebar="compact"]` (set/removed
  from `compact`), analogous to `html[data-theme]`. Extend the existing head inline script in
  `documentPage()` (`src/http/ui.ts:300-309`) to read the same key and set the root attribute
  before first paint, preventing a layout shift when a persisted compact layout loads. Apply
  the current value on store creation and in `install()`.
- **Desktop-only effect.** Compact styles live inside `@media (min-width: 1024px)` and target
  `html[data-sidebar="compact"] .app-shell` / the matching sidebar selectors. The compact grid
  rule must win over the `max-width: 1199px` `.app-shell` rule; verify both `1024-1199px` and
  `>= 1200px`. At `<= 1023px` the sidebar remains a full-width drawer with all labels and the
  desktop toggle is hidden.
- **Toggle.** Add `.btn.btn-ghost.btn-icon.btn-sm.sidebar__collapse` to the sidebar head (28px
  `btn-sm` height; hidden below `1024px`; shares the head's right-side slot with mobile
  `.sidebar__close`). The same element toggles compact and expanded, so focus stays on it. It
  carries `data-sidebar-collapse`, `aria-controls="sidebar-nav"`, `aria-expanded="true"` when
  expanded and `"false"` when compact, and `aria-label` `Collapse sidebar`/`Expand sidebar`. In
  compact mode the wordmark/kicker hide and the toggle centers in the head; head padding is
  reduced so the 28px control and focus ring fit the 64px sidebar.
- **Compact content rules.**
  - Workbench and all-projects links keep their existing `AppIcon`.
  - Project links replace `<AppIcon name="folder" />` with
    `<span class="nav-item__initials" aria-hidden="true">{{ projectInitials(project.name) }}</span>`
    when compact (`v-if`), and keep the folder icon when expanded. The monogram tile uses:
    `inline-size`/`block-size: var(--space-6)`, `1px solid var(--line-strong)`,
    `border-radius: var(--radius-sm)`, `background: var(--inset)`, `color: var(--text-1)`,
    `font-family: var(--font-mono)`, `font-size: var(--text-micro)`, `font-weight: 600`,
    `line-height: 1`.
  - `.nav-label`, `.nav-item__label`, and `.nav-item__count` are hidden with `display: none` in
    compact. Compact horizontal padding is `--space-1` (4px) on `.sidebar__nav` and `.nav-item`,
    leaving 48px of row content width inside the 64px sidebar; nav items center their icon(s)
    with `gap: var(--space-1)`. The active `.nav-item__mark` check glyph stays visible next to
    the icon (12px, brass), preserving the non-color active cue required by DESIGN.md: the
    widest case is the 24px monogram + 4px gap + 12px check = 40px, which fits without shrinking
    the tile. Active row also keeps the existing wash and `--text-1` icon. No new color or side
    stripe.
  - Footer stacks vertically and centers: avatar, icon-only theme toggle (existing light/dark
    glyph), icon-only sign-out button. Operator name and theme text label hide. Existing
    `aria-label`s remain.
- **Explicit accessible names in compact.** Every compact nav/project link gets an explicit
  `aria-label` (bound only when compact, or always where neutral) because `display: none` removes
  label text from accessible-name computation:
  - Workbench links: visible label; `Handoffs`/`SSH` include pending count when non-zero
    (`Handoffs, 3 pending`, `SSH, 1 pending`); `All projects`.
  - Project links: `${project.name}, ${appCount} apps` (singular `1 app`).
  - The initials tile and icons remain `aria-hidden`. Active state is additionally conveyed by
    `aria-current="page"` and the visible check glyph.
- **Project initials algorithm** (`ui/project-initials.ts`):
  1. Trim the name.
  2. Tokenize on any run of non-letter/non-number characters (Unicode property escapes `\p{L}`,
     `\p{N}`) plus camel-case boundaries (`lower/digit` followed by `upper`, and `UPPER` run
     followed by `Upper`).
  3. Keep tokens containing Unicode letters or digits.
  4. If there are two or more tokens, take the uppercase first grapheme of the first and last
     tokens. If there is one token, take its first two graphemes uppercased (one if only one
     exists). Clamp the result to two graphemes. Use `Intl.Segmenter` for grapheme clusters with
     a fallback that groups a base character with following combining marks
     (`/\P{M}\p{M}*/gu`) so marks and surrogate pairs do not split; uppercase expansion that
     grows (`ß` -> `SS`) is clamped to two graphemes. If no token remains, return `"?"`.
  - Examples: `skills-hub` -> `SH`; `ExtendedStats` -> `ES`; `HTTPServer` -> `HS`; `my app` ->
    `MA`; `hanse` -> `HA`; `x` -> `X`.
- **Tooltips.**
  - Reuse the existing `.tooltip` palette/typography/tokens with a right-side floating modifier
    `.tooltip--right` (documented in DESIGN.md Section 5.13; no duplicated palette class). The
    modifier sets `position: fixed`, `translate: 0 -50%`, `opacity: 1`, `visibility: visible`,
    `inset-block-end: auto`, `inset-inline-start: auto`, `white-space: normal`,
    `overflow-wrap: anywhere`, and keeps `max-inline-size: 15rem`, `pointer-events: none`,
    `z-index: var(--z-sticky)`.
  - One teleported tooltip element (`role="tooltip"`, `id="sidebar-compact-tooltip"`,
    `data-sidebar-tooltip`) is rendered by `AppSidebar` into `body` only while visible in
    compact mode. Coordinates: fixed, `left = item.right + var(--space-2)` (8px constant),
    vertically centered and clamped to the viewport with `--space-2`/`--space-6` (8px/24px)
    margins so long lists near the bottom stay visible.
  - Trigger by pointerover/pointerout and focusin/focusout on sidebar items carrying
    `data-sidebar-tip` (all nav items incl. project rows, plus theme/sign-out and collapse
    controls). Track hovered and focused targets separately; the tooltip stays while either is
    the same item, switches active target cleanly by removing `aria-describedby` from the
    previous item before setting it on the new one, and hides when neither remains. Also hide
    on sidebar scroll, window resize, compact-off, and unmount; clean up listeners.
  - All compact controls omit native `title` in compact mode (`:title="compact ? undefined :
    '...'"`) to avoid a second browser tooltip; existing `aria-label`/explicit accessible names
    remain. Expanded mode keeps existing `title` behavior.
- **Persistence edge cases:** missing/malformed values mean expanded; storage exceptions never
  break rendering.

### 3.3 Chat rail resize and collapse

- **State ownership.** New Pinia store `ui/stores/chat-layout.ts` owns durable layout state so
  `chatUi.reset()` on route leave does not erase it:
  - `sessionsWidth: Ref<number | null>`, `contextWidth: Ref<number | null>` (null = responsive
    design default; persisted integer px).
  - `sessionsCollapsed: Ref<boolean>`, `contextCollapsed: Ref<boolean>` (default false).
  - Storage key `hanse:ui:chat-rails`; JSON object with optional valid fields. Invalid/malformed
    JSON, wrong types, non-finite widths, or storage errors fall back; widths are clamped to
    the absolute wide bounds on read.
  - Pure module `ui/chat/rail-layout.ts`: `CHAT_RAIL_STORAGE_KEY`, breakpoint `1536`,
    `railBounds(rail, viewportWidth)` (active min/max from tokens), `clampRailWidth(rail, value,
    viewportWidth)`, `CHAT_RAIL_LIMITS` (absolute min/max in px matching rem tokens at a 16px
    root), and steps `16px`/`64px`. Store actions: `setRailWidth(rail, px, { persist?: boolean })`
    (clamps to absolute bounds; default persist true), `setCollapsed(rail, boolean)` (persist),
    `toggleCollapsed(rail)`, `persist()`.
- **Scope.** Controls operate only at `>= 1360px`. At `<= 1359px` the store values are ignored
  by CSS and existing drawer behavior (`chatUi.sessionsOpen/contextOpen`) is untouched.
  `data-chat-sessions-collapsed` / `data-chat-context-collapsed` CSS rules are strictly inside
  `@media (min-width: 1360px)`.
- **Grid and DOM contract.**
  - `#chat-shell` gains `data-chat-sessions-collapsed="true|false"` and
    `data-chat-context-collapsed="true|false"`, keeping existing `data-chat-sessions` /
    `data-chat-context` for narrow drawers.
  - Define `--chat-sessions-actual` / `--chat-context-actual` on `.chat-shell` (not `:root`) so
    the `@media (min-width: 1536px)` `--chat-sessions` override is visible:
    `--chat-sessions-actual: clamp(var(--chat-sessions-min),
    var(--chat-sessions-w, var(--chat-sessions)), var(--chat-sessions-max-active))` (and the
    context equivalent), where `--chat-sessions-max-active` switches to the `-wide` token at
    `>= 1536px`. Inline style sets `--chat-sessions-w` / `--chat-context-w` only when the
    persisted width is non-null.
  - **Explicit grid placement at `>= 1360px`:** assign `.chat-sessions { grid-column: 1;
    grid-row: 1 }`, `.chat-main { grid-column: 2; grid-row: 1 }`, `.chat-context {
    grid-column: 3; grid-row: 1 }` and keep the three-column template using the actuals. This
    prevents auto-placement from moving `.chat-main` into the zero-width first column when
    `.chat-sessions` is `display: none`. Narrow breakpoints keep their existing auto placement.
  - `.chat-shell` becomes `position: relative`. Inside `@media (min-width: 1360px)`, a collapsed
    rail sets its actual column to `0px` and `display: none` on the rail, preserving rail
    component state in memory; the thread takes the freed column. Rails keep `min-block-size: 0`
    and scroll ownership; only grid columns change.
- **Hide/restore controls.**
  - Add `id="chat-sessions"` to the sessions rail aside (context already has
    `id="chat-context"`) for `aria-controls`.
  - Sessions rail head: add `.chat-sessions-collapse` (`data-chat-sessions-collapse`, label
    `Hide sessions`, `AppIcon name="panel-left"`), visible only `>= 1360px`,
    `aria-controls="chat-sessions"`, `aria-expanded="true"`; existing `.chat-sessions-close`
    remains mobile-only (`<= 767px`). Chat pane head adds `.chat-sessions-expand`
    (`data-chat-sessions-expand`, label `Show sessions`, same icon), always present in the DOM,
    visible only at `>= 1360px` while `data-chat-sessions-collapsed="true"`,
    `aria-controls="chat-sessions"`, `aria-expanded="false"`.
  - Context rail head: add `.chat-context-collapse` (`data-chat-context-collapse`, label
    `Hide context`, `AppIcon name="panel-left"`), visible only `>= 1360px`,
    `aria-controls="chat-context"`, `aria-expanded="true"`; existing `.chat-context-close`
    remains for `<= 1359px`. Topbar actions add `.chat-context-expand`
    (`data-chat-context-expand`, label `Show context`, `AppIcon name="panel-right"`),
    rendered only while `chatLayout.contextCollapsed` inside the existing `chat` branch and
    visible only `>= 1360px`, `aria-controls="chat-context"`, `aria-expanded="false"`. Existing
    `.chat-context-toggle` and `.chat-sessions-toggle` remain narrow-width controls, so current
    desktop E2E expectations (those toggles hidden at `1440`) stay valid.
  - Handlers: `ChatPage` owns `collapseSessions`, `expandSessions`, `collapseContext`
    (collapse emits from the rails); `TopbarActions` owns the topbar expand click
    (`layout.setCollapsed("context", false)` then focus). Each handler updates the store and on
    `nextTick` moves focus to the counterpart control: hide -> restore and restore -> hide
    (after its CSS/`v-if` update). Both directions are keyboard reachable and no focus is lost
    when the clicked control disappears.
- **Resize handles.**
  - Two sibling elements inside `#chat-shell`: `div.chat-rail-resize.chat-rail-resize--sessions`
    and `--context`, each with `data-chat-resize-handle="sessions|context"`,
    `role="separator"`, `aria-orientation="vertical"`, distinct `aria-label`
    (`Resize sessions sidebar` / `Resize context sidebar`), `aria-valuemin`, `aria-valuemax`,
    `aria-valuenow` (actual rendered/clamped width in px), optional `aria-valuetext`
    (`${width} pixels`), and `tabindex="0"`.
  - **Thread-side hit strips:** to avoid covering the sessions rail's scrollbar, the sessions
    handle starts at the sessions boundary and occupies the 8px strip into the thread; the
    context handle ends at the context boundary and occupies the 8px strip into the thread.
    `inset-block: 0`, `z-index: var(--z-sticky)`, `cursor: col-resize`, `touch-action: none`,
    hidden below `1360px` and when that rail is collapsed. A 1px hairline pseudo-element on the
    boundary edge brightens on hover/focus/drag using existing tokens; global
    `[tabindex]:focus-visible` supplies the focus ring.
  - Component `ui/components/chat/ChatRailResizeHandle.vue` owns pointer/keyboard interaction
    and uses the store. Pointer drag: primary button only, `preventDefault`, attaches window
    `pointermove`/`pointerup`/`pointercancel` listeners (cleaned on end and on unmount); captures
    start width from the **actual rendered** rail width (`getBoundingClientRect`, clamped
    default when store width is null; at `>= 1536px` the 25.5rem default is measured, not
    assumed 17rem), applies `direction * (clientX - startX)` (`sessions` +, `context` -), clamps
    with `railBounds(rail, window.innerWidth)` to the active bounds, updates store live with
    `persist: false`, marks `#chat-shell[data-resizing="sessions|context"]` to suppress
    selection/cursor, and persists on both `pointerup` and `pointercancel`, then removes
    listeners and `data-resizing`. Values are rounded to whole pixels; no CSS transition on grid
    columns.
  - Keyboard: `ArrowLeft`/`ArrowRight` move the boundary in the arrow direction — sessions:
    Left decreases / Right increases width; context: Left increases / Right decreases width.
    Step is `--space-4` (16px), Shift+Arrow is `--space-16` (64px). `Home` = width minimum,
    `End` = width maximum (active bounds). `preventDefault()` on handled keys, update with
    default persistence, and keep `aria-valuenow` in sync. No reset gesture (double-click reset
    removed) to avoid a pointer-only affordance; min/max and any width are reachable by
    keyboard/pointer.

### 3.4 Persistence details

- `hanse:ui:sidebar-compact`: `"1"` compact, `"0"` expanded.
- `hanse:ui:chat-rails`: JSON `{ "sessionsWidth"?: number, "contextWidth"?: number,
  "sessionsCollapsed"?: boolean, "contextCollapsed"?: boolean }`; omitted fields use defaults.
- Reading/writing is guarded with `try/catch` like `useAppGroups`; quota/security errors fall back
  to in-memory state. All values are validated before use; no user text is persisted.

### 3.5 Accessibility and reduced motion

- Every icon-only control has `aria-label`; compact nav/project links have explicit accessible
  names including full label and hidden count information; the initials tile is `aria-hidden`.
- Compact active state retains the check glyph plus wash/`aria-current`, never color alone.
- Compact tooltip appears on hover and keyboard focus, uses `role="tooltip"` and
  `aria-describedby`, and hides cleanly without duplicate native titles.
- Collapse/expand controls expose `aria-expanded`/`aria-controls` and move focus in both
  directions to the newly visible counterpart.
- Resize separators are focusable, keyboard-operable, expose min/max/current values, and are
  hidden from the accessibility tree via `display: none` when not applicable.
- No new animations; reduced-motion behavior is unchanged.

## 4. Alternatives considered

- **CSS-only resize/`resize: horizontal` on rails:** rejected: not reliable for grid tracks,
  no keyboard/ARIA single separator semantics, and inconsistent bounds.
- **CSS-only tooltip inside `.sidebar__nav`:** rejected: the nav is a vertical scroll container,
  so an absolutely positioned right-side tooltip is clipped; teleporting to `body` with fixed
  coordinates avoids changing scroll ownership.
- **Reusing `chatUi.sessionsOpen`/`contextOpen` for desktop collapse:** rejected: those flags
  drive narrow drawers and are reset by `chatUi.reset()` on route leave; mixing them would
  break mobile semantics and lose persistence.
- **Static single max widths:** rejected because the `>= 1536px` default sessions width
  (`25.5rem`) would leave almost no growth; breakpoint-aware bounds plus CSS `clamp()` preserve
  both the wide default and the 1360px thread minimum.
- **Centered resize handles:** rejected because they overlap the sessions rail scrollbar;
  thread-side strips keep scrollbar interaction intact.
- **Persist in sessionStorage:** rejected; layout preferences are expected across reloads/visits.

## 5. Non-goals

- No server/API/database changes, no schema migration, no new dependencies.
- No drag reordering of sessions or projects, no new sidebar sections.
- No compact mode for narrow drawers, no touch resizing on phones/tablets.
- No redesign of the context rail contents, chat thread measure, or existing drawer behaviors.
- Not persisting per-project/per-app chat layouts (one browser-wide layout).
- No reset-to-default gesture for rail widths.

## 6. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Collapsed rail breaks grid auto-placement | Explicit `grid-column`/`grid-row` placement at `>= 1360px`; tests for sessions-only, context-only, both collapsed. |
| Tooltip clipped or off-screen near bottom | Teleport to `body`, fixed coordinates, clamp vertical center to viewport, hide on scroll/resize; long names wrap. |
| Duplicate native + custom tooltip | Omit native `title` in compact mode for sidebar controls with custom tooltips. |
| Compact labels hidden lose accessible names | Explicit `aria-label` on compact links, counts included; initials/icons `aria-hidden`. |
| Color-only active state in compact | Keep active check glyph next to the icon; wash + `aria-current` unchanged. |
| Window listeners leak during/after drag | Store cleanup in handle component; remove on pointerup/cancel and `onBeforeUnmount`; persist on cancel. |
| Persisted widths break `<= 1359px` drawers | Width vars consumed only by desktop grid; collapse rules scoped to `@media (min-width:1360px)`; narrow breakpoints keep auto placement. |
| Persisted compact paints a layout shift | Head inline pre-paint script mirrors the theme pre-paint and sets the root attribute before first paint; verify CLS. |
| Hidden rail leaves focus on removed button | Explicit `nextTick` focus transfer in both directions. |
| Existing E2E selectors for narrow toggles change | Keep `.chat-context-toggle`/`.chat-sessions-toggle` selector semantics unchanged; add distinct desktop controls. |
| Storage corruption breaks UI | Validated parse, absolute-bound clamp plus CSS active clamp, try/catch, defaults on any error. |
| Project initials inconsistent with request | Pure helper with documented tokenizer/examples; unit tests cover separators, camelCase, acronyms, single tokens, Unicode/grapheme/uppercase expansion, empty. |

## 7. Verification plan

- Unit (`vitest`, ui project; clear `localStorage` between tests):
  - `projectInitials`: `skills-hub`/`ExtendedStats`/`HTTPServer`/spaced/single/acronym/Unicode/
    combining mark/expansion (`ß`)/empty/whitespace.
  - `rail-layout` + `chat-layout` store: breakpoint bounds at 1360 and 1536, clamp, keyboard
    bounds, persistence, invalid JSON/types, storage exceptions, default null behavior.
  - `useShellStore`: compact default, toggle, root attribute, pre-paint read, persistence,
    missing `#shell`/no document safety.
  - `AppSidebar`: compact title toggle/aria-expanded, labels hidden, explicit accessible names
    incl. counts, project monograms, active check glyph present, tooltip show/hide on hover and
    focus, `aria-describedby` transfer/removal, no native title in compact, expanded mode
    unchanged, no tooltip in expanded mode.
  - `ChatPage` / rails / `TopbarActions` / `ChatRailResizeHandle`: collapse and restore each
    rail, data attributes, `aria-expanded`/`aria-controls`, explicit grid placement classes and
    state combinations, focus transfer both directions, keyboard directions/steps/Home/End/
    values, pointer drag/cancel persistence, resize while store width null (including wide
    default), existing mobile drawer tests unchanged.
- Browser/E2E (`npm run test:e2e`): add focused desktop (1440px) scenario for pointer resize,
  hide/restore both rails, reload persistence, compact global sidebar + tooltip + initials, no
  tooltip when expanded; verify existing 1280 drawer and 1440 existing assertions (narrow
  toggles hidden). Screenshots local only, never tracked; no real data.
- Required gates from `docs/process.md`: `npm run lint`, `npm run typecheck`,
  `npm run typecheck:ui`, `npm test`, `npm run build`, `npm run check:sensitive`,
  `npm run test:e2e` (route-rendering change). Also `npm run check:ui`.

## 8. Open questions

None. Owner request resolves scope; defaults above are implementation details within the
existing design system. Assumptions recorded: single-token initials use the first two letters;
preferences are browser-wide and persisted; desktop controls activate at `>= 1360px` for chat
rails and `>= 1024px` for the global sidebar; compact active state keeps the existing check
glyph next to the icon.

## 9. Review

### Round 1 (`oracle`, 2026-12-21): PASS WITH FIXES

Findings folded into revision 2:

1. **Blocker — collapsed rails break grid auto-placement.** Fixed by explicit
   `grid-column`/`grid-row` placement at `>= 1360px`; design now also requires tests for
   sessions-only, context-only, and both collapsed.
2. **Blocker — compact mode removes accessible names.** Fixed by explicit `aria-label` on every
   compact nav/project link (including pending/app counts), initials/icons `aria-hidden`, no
   native titles in compact.
3. **Blocker — compact active state color-only.** Fixed by keeping the active `.nav-item__mark`
   check glyph next to the compact icon; DESIGN.md updated.
4. **Separator contract.** Fixed: explicit per-rail arrow directions, Home/End meanings,
   starting width from actual rendered default (including 25.5rem wide default), preventDefault,
   `aria-valuenow` from actual/clamped width, persist on pointerup and pointercancel, cleanup
   data/listeners, distinct labels; removed pointer-only double-click reset.
5. **Tooltip contract.** Fixed: reuse `.tooltip` with `.tooltip--right`, pointer-events none,
   wrap long names, z-index, hover/focus target tracking, previous `aria-describedby` cleanup,
   no native title duplication in compact, viewport clamping, listener cleanup.
6. **ARIA/focus details.** Fixed: explicit `aria-expanded`/`aria-controls` values and added
   `id="chat-sessions"`; focus transfer both directions; desktop collapse rules scoped to
   `>= 1360px`.
7. **CSS variable scope and initial paint.** Fixed: actuals defined on `.chat-shell`; compact
   selector wins over 1199px rule; root pre-paint attribute added via the existing head inline
   script; CLS verified.
8. **DESIGN.md extension and max width.** Fixed: Sections 4.2/4.3/4.4/5.9/5.13/5.16 listed,
   exact monogram tokens named, breakpoint-aware wide maxima added, thread geometry recorded.
9. **Tests / existing-test impact.** Added clear-localStorage rule, collapsed-grid/accessibility/
   active-cue/tooltip/resize/focus/Unicode/storage tests; existing selectors preserved;
   E2E default 1280 drawer note recorded.
10. **Thread-side handles.** Fixed by moving the 8px hit strip to the thread side of each
    boundary so the sessions scrollbar is unobstructed.

Re-review of revision 2: **PASS WITH FIXES (minor)** — no remaining blockers.

### Round 2 (`oracle`, 2026-12-21): PASS WITH FIXES (minor)

Findings folded into revision 3:

1. **Compact active project row fit.** Specified compact horizontal padding `--space-1` on
   `.sidebar__nav`/`.nav-item` (48px row content) and recorded the widest active monogram row
   `24px + 4px + 12px = 40px` fit.
2. **Token/selector wording.** Replaced raw tooltip margins with `--space-2`/`--space-6`
   constants, standardized the compact grid selector on
   `html[data-sidebar="compact"] .app-shell`, and aligned the toggle size wording to the 28px
   `.btn-sm` class.

Design cleared for planning.

## 10. Implementation record

Implemented and verified 2026-12-21 (journal 0074). No material deviations from the design:

- Tooltips, thread-side resize handles, and breakpoint-aware bounds shipped as designed.
- `--chat-sessions-max-active` / `--chat-context-max-active` (with the actuals) are
  `.chat-shell`-scoped, not `:root`.
- Seven new tokens were added: `--sidebar-w-compact`, `--chat-sessions-min`,
  `--chat-sessions-max`, `--chat-sessions-max-wide`, `--chat-context-min`,
  `--chat-context-max`, and `--chat-context-max-wide`.
- No new dependencies, server/API changes, or schema changes.
- No commit was made (not authorized).
