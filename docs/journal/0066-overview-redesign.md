# 0066 - Overview redesign (recent chats + attention)

Status: implemented and verified. Design review `oracle` PASS WITH FIXES (findings folded); plan
review `momus` OKAY WITH FIXES (findings folded). The owner chose variant A on 2026-12-02.

## What shipped

- `/` is chats-first: header stats (chats working / waiting approval / failed 7d / agents running),
  a featured resume row, up to ten day-grouped recent chats, an attention-only rail, and the project
  ledger. The watch strip, recent-handoffs table, waiting cards, runtime rail, agent-processes block,
  and the Fleet panel are gone.
- Session rows use the chat rail's own `.session-item__flag` / `.session-item__status` markup:
  `N waiting` wins, otherwise `Working` / `Retrying` with the dot, otherwise nothing. Subagent
  sessions are excluded; only a top-level session's own status and its subtree waiting count show.
- Server: `readPendingPrompts` extracted from the prompts handler (v1+v2 questions/permissions,
  normalizers, and the rail's question suppression); `listSessionsBounded` gained an optional timeout;
  new `recent-sessions` service aggregates running, non-builtin, non-deleting apps, builds the tree
  before filtering subagents, sums distinct prompt keys per subtree, caps at 10, counts `chatsActive`
  before the cap, caches by `appId+endpoint` (30 s TTL, 5 min stale, in-flight de-dupe, no degraded
  caching), and degrades to stale/omit per app. `buildOverviewProps` computes attention (non-builtin,
  deduped, `Date.parse` inclusive 7-day window, pending wins, reply-failed `failureKind`, capped
  reason, inline decision) and project `runningCount`.
- Wiring keeps `maybeServeSpa` / `handleUiApi` synchronous: an optional `{ site, overviewChats }`
  context lets the server prefetch once for `/` and `/api/ui/overview` (human cookie only). Boot and
  API share one builder.
- UI: `OverviewPage.vue` rewritten; new `OverviewChatRow.vue`; functional All / Working / Waiting
  filter; inline Approve via the existing decision endpoint then refetch; attention groups with
  color-coded heads; no per-row state pills; no cross-project label; no all-time failure counter.
  New primitives are in `src/http/styles.css` and documented in DESIGN.md section 5.21.
- No database migration, no new route, no deploy-contract change.

## Owner decisions

Variant A; recent chats capped at 10; rail-style status/waiting; subagent sessions and the
subagent-derived label excluded; attention-only rail; failed rows Review only (inline Approve for
pending); last-message snippet deferred.

## Verification

- `npm run lint` - green.
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e` - green.
- `npm test` - 307 files, 4570 passed, 4 skipped.
- `npm run build` - green; `npm run check:ui` - 97 SFCs, sentinel present; `npm run check:sensitive`
  - passed.
- `npm run test:e2e` - 159 passed, 1 skipped (10 min).
- A temporary static preview harness was reviewed at 1440/820/390 in both themes and then removed;
  it was not committed.

## Verification-only fixes (unrelated product behavior)

These were stale/flaky expectations in the current tree, fixed to clear the gates without changing
product behavior:

- Overview e2e no longer depends on fixture session titles that other e2e specs mutate.
- Handoffs e2e expects the new `/handoffs?filter=waiting` inbox link.
- Terminal e2e expects no topbar IDE link after the already-committed `ab5b31a` topbar trim.
- The 500-message chat e2e's `Load earlier` click is a DOM click because the button is re-created
  while a page loads; the test still asserts the message count grows to 500.

## Residuals and accepted limits

- No last-message snippet in v1; a persisted summary written on turn completion is the future path.
- Stopped apps are not listed (no durable session index).
- The 30 s cache can lag the rail's live SSE status; the 2 MB session-list cap can omit a very large
  app (stale fallback).
- `handoff.updatedAt` is a general mtime, so an unrelated note/message can re-surface an old failure
  into the seven-day window; a `failedAt` column is the future fix.
- The rail's `Subagent: …` label is intentionally not reproduced (owner decision).

## Files

- Server: `src/http/recent-sessions.ts` (new), `src/http/props/overview.ts`, `src/http/prompts.ts`,
  `src/http/spa.ts`, `src/http/server.ts`, `src/http/apps.ts`, `src/opencode/client.ts`.
- UI: `ui/pages/OverviewPage.vue`, `ui/components/OverviewChatRow.vue` (new), `ui/app-types.ts`,
  `src/http/styles.css`, `DESIGN.md`.
- Tests: `test/recent-sessions.test.ts` (new), `test/overview-project-props.test.ts`,
  `test/dashboard-runtime.test.ts`, `test/ui-props-auth.test.ts`, `ui/pages/OverviewPage.test.ts`,
  e2e overview/handoffs/terminal/chat.
- Docs: `docs/current-state.md`, `docs/design/overview-redesign.md`, `docs/design/README.md`,
  `docs/plans/0053-overview-redesign.md`, `docs/plans/README.md`, this journal.
