# Plan 0053 - Overview redesign (recent chats + attention)

Status: **implemented and verified**; all gates green (journal 0066). Design review `oracle` PASS WITH
FIXES (findings folded into the design and this plan); plan review `momus` OKAY WITH FIXES (findings
folded).

Design: [`docs/design/overview-redesign.md`](../design/overview-redesign.md).

## Process binding

| Binding | Value |
| --- | --- |
| Design reviewer | `oracle` (PASS WITH FIXES; findings folded) |
| Plan reviewer | `momus` (this document) |
| Design doc | `docs/design/overview-redesign.md` |
| Plan doc | `docs/plans/0053-overview-redesign.md` |
| Journal | `docs/journal/0066-overview-redesign.md` |
| Commit policy | One coherent stage commit (code + tests + docs + record). Do not stage another stage's uncommitted files (there is an unrelated TargetSelector tree-guide change in the worktree). |

### Owner decisions (closed 2026-12-02)

1. Variant **A (chats first)** is the direction; the right rail is attention-only.
2. Recent chats are capped at **10** (featured row included).
3. Session status is shown exactly like the chat sessions rail: `N waiting` wins, else `Working` /
   `Retrying` with the dot, else nothing. Subagent sessions are **not listed**; the rail's
   subagent-derived `Subagent: …` label is intentionally not reproduced (documented exception).
4. Attention = every handoff awaiting approval (any age) plus every handoff failed in the last seven
   days. No all-time failure counter, no `cross-project` label, no Fleet panel. Per-row state pills
   are dropped; the two group heads are color-coded.
5. Failed rows link to the inbox (`Review`); inline `Approve` is kept for pending rows. No inline
   retry/relaunch on the overview in v1 (the inbox owns that state machine).
6. Last-message snippet is **deferred**; v1 shows title + app + project + relative time + status.
7. Full delivery cycle authorized; commit, push, and hand off to the deploy agent.

### Invariants

| ID | Invariant |
| --- | --- |
| O1 | The overview page never fails or blocks because one application's agent is slow, stopped, or erroring. The worst case is a missing app's rows. |
| O2 | `N waiting` is computed from the same normalized questions/permissions (v1+v2) and the same question suppression as the chat rail; subagent prompts count toward the top-level parent. |
| O3 | Subagent sessions are never rendered as rows; the session tree is built first, so descendant prompts still contribute to the parent's waiting count. |
| O4 | Attention `failed` is exactly `state === "failed"` or `replyState === "failed"` with `Date.parse(updatedAt) >= now - 7 days` (inclusive); pending wins if a row satisfies both. |
| O5 | Attention is built only from non-builtin projects, deduped across source/target project rows; its pending count equals the header count. |
| O6 | `maybeServeSpa` and `handleUiApi` stay synchronous; recent sessions are pre-fetched only for `/` and `/api/ui/overview` and injected as optional context, so boot and API use one builder. |
| O7 | No database migration, no new route id, no deploy-contract change. |

### Non-goals

- A durable coordinator-side session index for stopped apps.
- Persisted last-message snippets or message-count reads.
- Inline handoff reject/retry/relaunch on the overview.
- SSH approvals in the attention rail.
- A real-time session list over SSE (the overview uses a short server cache).

## Contract freeze

```ts
// src/http/props/overview.ts
interface OverviewChatSessionProps {
  id: string;
  appId: string;
  appKey: string;
  projectId: string;
  projectName: string;
  title: string;
  updatedAt: string;                       // ISO from session.time.updated ?? created
  runtime: RuntimeState;
  status: "idle" | "busy" | "retry";       // own session only
  waitingCount: number;                    // own + descendant prompt keys
  chatHref: string;                        // /chat?app=&project=&session=
}

interface OverviewHandoffRowProps {
  id: string;
  fromAppId: string; toAppId: string;
  fromAppKey: string; toAppKey: string;
  summary: string;
  state: HandoffState; replyState: HandoffReplyState;
  displayState: HandoffState;              // pending => awaiting_approval, failed => failed
  failureKind: "dispatch" | "reply" | null;
  reason: string | null;                   // capped error/replyError
  updatedAt: string;
  reviewHref: string;
  inlineDecision: { action: string; approvalKind: "dispatch" | "reply"; returnTo: string } | null;
}

interface OverviewProps {
  counts: OverviewCountsProps;             // shape unchanged
  projects: OverviewProjectRowProps[];     // + runningCount
  recentSessions: OverviewChatSessionProps[];
  chatsActive: number;                     // top-level busy/retry, before the 10 cap
  attention: { pending: OverviewHandoffRowProps[]; failed: OverviewHandoffRowProps[] };
}
```

`OverviewProps` drops `processes`, `recentHandoffs`, and `waitingHandoffs`. `counts.handoffsWaiting`
is set to `attention.pending.length` so the header and rail cannot drift.

## Phase A - server data layer

1. **`src/http/prompts.ts`**: extract the body of `handlePromptsList` into an exported
   `readPendingPrompts(found, endpoint, { shouldSuppressQuestion?, timeoutMs? })` returning
   `{ questions, permissions, truncated, failed, warnings }`. It keeps the existing all-settled read of
   v1/v2 questions+permissions, `normalize*List`, and the `shouldSuppressQuestion` filter. The handler
   keeps the 502-on-total-failure, policy warnings, and JSON shape. Behaviour is unchanged.
2. **`src/opencode/client.ts`**: add an optional `OpencodeRequestOptions` parameter to
   `listSessionsBounded` (defaults preserved) so the overview can pass `timeoutMs: 1500`.
3. **New `src/http/recent-sessions.ts`**:
   - `createRecentSessionsService({ deps, now?, ttlMs?, staleMs?, timeoutMs?, clients? })` returns
     `{ load(site) }`.
   - For each non-builtin, non-deleting project and running, non-deleting app with
     `deps.manager.endpointFor(app.id)`: read sessions + statuses + `readPendingPrompts` with the
     same dispatcher suppression.
   - Per-app cache key `${app.id}|${endpoint}` (TTL 30 s), an in-flight map for de-duplication, a
     stale fallback up to 5 min, and a per-app timeout. Query apps with `Promise.allSettled` under one
     overall deadline plus a per-app timeout, so a slow app never blocks a fast one.
   - Required reads: the session list, the status map, and at least one prompt source. A required
     read failure returns the stale good snapshot or omits the app; 1-3 prompt-source failures use
     the available lists (same as `/prompts`) and may undercount waiting; all four prompt failures
     omit the app. A degraded result is **never** written to the cache.
   - Build the tree from **all** sessions (including `parentID` children), count distinct prompt keys
     per session, then emit only roots with `waitingCount = own + descendants`.
   - Map status from the session's own map entry only (`busy`/`retry`/else `idle`). Skip sessions with
     no `updated`/`created` time. Sort by numeric `updatedAt` desc, dedupe by `appId + sessionId`,
     cap at 10; `chatsActive` is the top-level busy/retry count before the cap.
   - `deps.manager === undefined` returns `{ recentSessions: [], chatsActive: 0 }`.
4. Tests: `test/recent-sessions.test.ts` with injected clients - subtree waiting, subagent exclusion,
   suppression, status mapping, cap/chatsActive, stale/omit on status failure, partial prompt failure,
   all-prompt failure, slow-app-plus-fast-app isolation, endpoint-keyed cache, manager absent, app stop
   mid-flight.

## Phase B - overview props

5. **`src/http/props/overview.ts`**:
   - `buildOverviewProps(site, { recentSessions = [], chatsActive = 0, now = new Date() } = {})` stays
     synchronous.
   - Build attention from `site.projects` where `builtin !== true`, deduped by handoff id; pending
     first; failed by `Date.parse` (finite) within the inclusive 7-day window. Pending rows:
     `failureKind: null`, `displayState: "awaiting_approval"`, `reviewHref = /handoffs?filter=waiting`,
     inline decision with `returnTo: "/"`. Failed rows: `failureKind = replyState === "failed" ?
     "reply" : "dispatch"` (reply wins), `displayState: "failed"`,
     `reviewHref = /handoffs?q=<shortId>`, no inline decision. `reason` is the matching
     error/replyError, capped at 300 chars.
   - Sort both groups by `updatedAt` desc; set `counts.handoffsWaiting = attention.pending.length`.
   - Add `runningCount` to project rows; drop `processes`, `recentHandoffs`, `waitingHandoffs`.
6. Tests: extend `test/overview-project-props.test.ts` (pending any age, inclusive 7-day boundary,
   reply-failed delivered, reason source/cap, pending precedence, cross-project dedupe, builtin
   exclusion, counts parity, runningCount, the exact project-row `toEqual`), update
   `test/ui-props-auth.test.ts` for the new empty `recentSessions`/`attention` shapes, and trim the
   process assertions in `test/dashboard-runtime.test.ts`.

## Phase C - wiring

7. **`src/http/spa.ts`**: add an optional context `{ site?: SiteModel; overviewChats?: { recentSessions; chatsActive } }`
   to `maybeServeSpa` and `handleUiApi`; use `context.site ?? buildSite(deps)` and pass the chats into
   the overview props only. Both functions stay synchronous.
8. **`src/http/server.ts`**: construct one `createRecentSessionsService` at server creation; in the
   request handler (made async), when the request is `/` or `/api/ui/overview` for a human cookie,
   `await service.load(site)` once, then pass `{ site, overviewChats }` into the sync dispatchers.
   Prefetch failures degrade to empty chats; never throw.
9. Tests: `test/ui-props-auth.test.ts` (boot-vs-`/api/ui/overview` parity, anonymous requests do not
   query agents, manager-absent empty chats) and `test/http.test.ts` (a rejected `service.load` still
   renders `/` and `/api/ui/overview` with empty chats).

## Phase D - client

10. Rewrite `ui/pages/OverviewPage.vue` to variant A:
    - Header: `Overview` h1, stat row (chats working / waiting approval / failed 7d / agents running),
      New project + Projects actions.
    - Featured resume row selected from the ten returned sessions (most recent busy/retry/waiting in
      the current filter; absent if none qualify), then the remaining day-grouped rows; the featured
      row is excluded from the groups. Working/Retrying/N waiting
      use the rail's `.session-item__status` / `.session-item__flag` classes with waiting precedence.
    - Functional `All / Working / Waiting` segmented filter; empty-filter state.
    - Project ledger table (Project, Root path, Apps, Running, Waiting, Last activity) with the
      `project-ledger-title` id.
    - Attention-only rail: color-coded group heads, route + summary + capped reason + time,
      Approve (pending; `apiMutation` against the inline decision, then refetch + toast) and Review
      links; no Fleet panel.
    - Keep the new-project dialog, loading/error/no-projects states, boot/query contract.
11. `ui/app-types.ts`: replace the process/overview types with the new chat/attention types.
12. `src/http/styles.css` + `DESIGN.md`: add the overview chat ledger, stat row, attention rail, and
    route/mini classes using named tokens only; document them in DESIGN.md. Do not add SFC `<style>`.
13. Tests: rewrite `ui/pages/OverviewPage.test.ts` (header, featured + groups, rail status vs waiting,
    no subagents, filters, attention groups, approve mutation/refetch, no Fleet, empty/error/loading,
    dialog, fetch fallback).

## Phase E - e2e, docs, record

14. Update `e2e/overview.spec.ts` and `e2e/spa-overview.spec.ts` for the new h1 "Overview" and the new
    surfaces; delete the agent-processes test. The fixture already serves an `E2E alpha session` with a
    child session, so assert the parent chat appears and the child does not. Update other specs that
    assert the overview heading (`e2e/spa-project.spec.ts`); the document title stays "Fleet overview".
15. Update `docs/current-state.md`, `docs/design/README.md`, `docs/design/overview-redesign.md`
    (status implemented; snippet deferred; subagent status exception; the `updatedAt` mtime limitation),
    `docs/plans/README.md`, and add `docs/journal/0066-overview-redesign.md` + journal index.
16. Remove the temporary preview harness (`docs/design/overview-variants/`) and its screenshots after
    the implementation is verified; the design doc keeps the written rationale only.

## Risks and accepted limitations

- `handoff.updatedAt` is a general mtime; an unrelated note/message can re-surface an old failure into
  the 7-day window. No migration in this stage; documented and boundary-tested. A `failedAt` column is
  the future fix.
- The 30 s cache can lag the rail's live SSE status. Accepted for an overview.
- `listSessionsBounded` has a 2 MB response cap; a very large app can be omitted (stale fallback).
- If all four prompt sources fail, the app is omitted rather than shown with a false `0 waiting`.
- The rail's `Subagent: …` label is not reproduced; only the parent's own status and aggregated waiting
  are shown (owner decision).

## Verification

```bash
npm run lint
npm run typecheck
npm run typecheck:ui
npm test
npm run build
npm run check:ui
npm run check:sensitive
npm run test:e2e
```

Plus a manual load of `/` at 390/768/1440 light/dark, an inline approve, and a chat link that opens the
session. Stage only this stage's files; leave the unrelated TargetSelector/`styles.css` hunks unstaged.
After the gates: stage only this stage's hunks (`git add -p src/http/styles.css`; verify
`git diff --cached`), commit, push, wait for the successful `Publish container` run, then generate
`npm run deploy:request -- --deployed <deployed-full-sha> --target <this-full-sha>
--publish-run-id <run-id>` (cumulative delta included) and hand it to the deploy agent.
