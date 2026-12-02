# Overview redesign - recent chats first, attention rail

> Status: **implemented and verified** (journal 0066). Design review `oracle` PASS WITH FIXES; plan
> review `momus` OKAY WITH FIXES. The owner chose variant A and closed the decisions below.
> Implementation: plan [`0053`](../plans/0053-overview-redesign.md). The temporary preview harness was
> removed after implementation.
>
> Design-system contract: [`DESIGN.md`](../../DESIGN.md). Nothing in the implementation introduces a
> color, size, space, radius, shadow, or motion value that is not already a named token.

## 1. Why this page

The current `/` overview is fleet-centric: a four-cell watch strip, the project ledger, a recent
handoffs table, a waiting-approval rail, a runtime panel, and a small "agent processes" block. It
answers "what is the state of the fleet?" but the owner's real first question is
**"what was I working on, and can I get straight back into it?"** The page carries no chat or session
data, so resuming work always means navigating to an application first.

The brief:

1. **Recent chats of recent applications are the primary surface.**
2. **Handoffs that need attention are present**: every handoff **awaiting approval** (any age) and
   every handoff that **failed within the last 7 days**.
3. The rest of the UX/UI is at the agent's discretion.

## 2. What "attention" means here (precise)

- **Pending** - `handoff.state === "awaiting_approval"` **or**
  `handoff.replyState === "awaiting_approval"`. No age limit.
- **Failed, last 7 days** - `handoff.state === "failed"` **or** `handoff.replyState === "failed"`,
  with `Date.parse(updatedAt) >= now - 7 days` (inclusive). A reply can fail after dispatch, so both
  fields are checked. Pending wins if a row satisfies both.
- **Not included** - delivered, in-progress, queued, expired, cancelled, and failures older than
  seven days. There is no all-time "hidden" counter; the handoffs inbox remains the full ledger.
- Handoffs can appear in both source and target project lists; the set is deduplicated by id.

SSH approvals stay separate (sidebar/SSH page). The brief named handoffs, and the rail follows it.

## 3. What changes on the page

| Current element | New role |
|---|---|
| Watch strip | Replaced by a compact header stat row (chats working / waiting approval / failed 7d / agents running). |
| Project ledger | Kept below the chats (Project, root path, apps, running, waiting, last activity). |
| Recent handoffs table | Replaced by the attention rail: pending approvals plus the 7-day failure window. |
| Waiting-approval rail | Absorbed into attention. |
| Runtime panel | Removed; the header already shows running/total and the app pages own runtime detail. |
| Agent processes block | Removed; the application page owns process detail. |
| **New: recent chats** | The primary surface: featured resume row plus up to nine day-grouped sessions. |

## 4. Data contract

Two additions to `OverviewProps`; the rest already exists.

### 4.1 `recentSessions`

```ts
interface OverviewChatSession {
  id: string;
  appId: string;
  appKey: string;
  projectId: string;
  projectName: string;
  title: string;                       // session.title ?? short id
  updatedAt: string;                   // session.time.updated ?? created
  runtime: RuntimeState;               // the app's runtime
  status: "idle" | "busy" | "retry";   // the session's own status
  waitingCount: number;                // own + descendant prompt keys
  chatHref: string;                    // /chat?app=<key>&project=<id>&session=<id>
}
```

**Source strategy.** Sessions live in each application's isolated `opencode` instance, not in the
coordinator database. For every **running**, non-builtin, non-deleting app with
`manager.endpointFor(appId)`, read the session list, the session status map, and the pending
questions/permissions. `listSessionsBounded` gains an optional timeout (default unchanged); the status
read is already bounded at 1.5 s. Merge across apps, sort by numeric `time.updated` desc (with
`created` fallback, skipping rows with no time), dedupe by `appId + sessionId`, and **cap at 10**
(featured row included).

The page must **degrade, never fail**: a per-app cache keyed by `appId + endpoint` (TTL ~30 s, stale
fallback ~5 min), an in-flight de-dupe, and a per-app timeout. A required-read failure returns the
stale good snapshot or omits the app; a degraded read is never cached. `manager === undefined` yields
an empty list. Stopped apps are not listed in v1 (no endpoint, no durable session index).

**Status, waiting, and subagents.** Read like the chat sessions rail
(`ui/components/chat/ChatSessionNode.vue`): the waiting flag wins over the live status, the status is
`Working` / `Retrying` with a small dot, and an idle session shows nothing. Reuse the rail's
`.session-item__flag` / `.session-item__status` classes rather than a new pill.

`waitingCount` must match the rail: read v1+v2 questions **and** permissions, normalize with the same
caps, and apply the same `shouldSuppressQuestion` filter as `/prompts`. Build the session tree from
**all** sessions (including `parentID` children), sum the distinct prompt keys over each subtree, then
emit only roots. Status is the session's own status-map entry only; a busy child does not become the
parent's status. Subagent sessions are **not** listed, and the rail's subagent-derived `Subagent: …`
label is intentionally not reproduced (documented exception).

**Snippet.** Deferred for v1. `GET /session` has no message text, and reading tails for every session
is a history-budget fan-out that can starve chat. v1 renders title + app + project + time +
status/waiting; a persisted summary written on turn completion is the future path.

**`chatsActive`.** Top-level busy/retry sessions across running apps, computed **before** the 10 cap,
so the header does not silently count only the visible ten.

### 4.2 `attention`

```ts
interface OverviewAttention {
  pending: OverviewHandoffRow[];   // awaiting approval, any age
  failed: OverviewHandoffRow[];    // failed or reply-failed, updatedAt within 7 days
}
```

There is no all-time failure count: the set is exactly the seven-day window, so the rail cannot
accumulate historical noise. The handoffs inbox is still the full ledger.

`OverviewHandoffRow` extends the existing row with `displayState`, `failureKind` (`dispatch` | `reply`
| null), a capped `reason` (from `error` / `replyError`), and the inline decision descriptor
(`approval_kind`, `return_to: "/"`) for pending rows. Pending wins if a row is both pending and failed.
Failed rows show **Review** only; inline **Approve** stays for pending rows.

Do not reuse `displayState()` to classify failed rows: it only promotes reply-awaiting, so a
delivered+reply-failed row reports `delivered`. Branch on `replyState === "failed"` first and set
`displayState: "failed"` / `failureKind: "reply"`.

The 7-day boundary is computed with `Date.parse(updatedAt) >= now - 7 days` (inclusive, one `now` per
request, NaN excluded). `updatedAt` is a general mtime, so an unrelated note/message can re-surface an
old failure; this is an accepted v1 limitation (a `failedAt` column is the future fix). Reasons are
capped (300 chars). Attention is built only from non-builtin projects, deduped by handoff id, and its
pending count is the header count.

### 4.3 Retained props

`counts`, `projects`, `recentSessions`, `chatsActive`, and `attention` are the overview props.
`processes`, `recentHandoffs`, and `waitingHandoffs` are removed. `runningCount` is added to project
rows; `counts.handoffsWaiting` is set from `attention.pending.length` so the header and rail cannot
drift.

## 5. Variants (reviewed; A chosen)

- **A. Chats first - chosen.** Featured resume row, up to ten day-grouped chats with the rail's live
  meta, attention-only rail, project ledger below. Implemented by plan 0053.
- **B. Command deck.** Status deck + resumable chat cards + attention queue. Better for supervising
  many apps; not chosen.
- **C. Ship's log.** Chronological chat/handoff timeline with a pinned attention band. Better for
  catching up; not chosen.
- **D. App mosaic.** One card per application. Better for app-centric fleets; not chosen.

The interactive preview harness and screenshots were a temporary review aid; they are removed after
implementation. The written rationale above is the surviving record.

## 6. Recommendation

**Variant A**, with the owner's corrections: up to ten recent chats, rail-style status/waiting,
subagents excluded, attention-only right rail, no cross-project label, no Fleet panel, no all-time
failure counter, color-coded group heads instead of per-row pills. This matches the stated priority
and keeps the project ledger and runtime visible but subordinate.

## 7. Implementation sketch

1. **Prompts core** - extract `readPendingPrompts(found, endpoint, { shouldSuppressQuestion,
   timeoutMs })` from `handlePromptsList`; reuse it for the overview so waiting suppression cannot
   drift.
2. **Recent sessions** - add `src/http/recent-sessions.ts`: running/non-builtin/non-deleting apps,
   parallel sessions + statuses + prompts under a per-app budget, tree-first subtree waiting,
   own-status mapping, `appId+endpoint` cache + in-flight de-dupe, stale/omit on failure.
3. **Props** - `buildOverviewProps(site, { recentSessions, chatsActive, now })` stays synchronous and
   builds attention (builtin filter, dedupe, `Date.parse` 7-day, `failureKind`, capped reason).
4. **Wiring** - keep `maybeServeSpa` / `handleUiApi` synchronous; add an optional `{ site,
   overviewChats }` context and await the service only for `/` and `/api/ui/overview` in the async
   server request handler. Boot and API use the same builder (parity test).
5. **Client** - rewrite `OverviewPage.vue`; add the overview primitives to `src/http/styles.css` and
   name them in `DESIGN.md`.
6. **Tests/docs** - service + props + UI + e2e; update `current-state`, design index, plan, journal.
   No database migration.

## 8. Design-system and accessibility notes

- Tokens only; no new colors, sizes, spacing, radii, shadows, or motion. Status is always a glyph
  **and** text; color is never the only signal. Brass remains the single accent.
- Chat meta reuses the rail's classes and precedence; waiting is text, not color-only.
- Every row and card is a real link with an accessible name; the route arrow is decorative.
- Responsive: single column below 1023/768; the attention rail stacks after the main column; no
  horizontal overflow at 390.

## 9. Decisions and open questions

**Owner decisions (2026-12-02):**

- Variant **A** (chats first); recent chats capped at **10**.
- Rail-style status: `N waiting` wins, else `Working` / `Retrying`, else nothing; subagent rows are
  not listed; the subagent-derived label is not reproduced.
- Right rail attention-only; no Fleet, no `cross-project`, no all-time failure counter; group heads
  color-coded; per-row state pills removed.
- Failed rows Review only; pending rows Approve + Review; no inline retry/relaunch.
- Last-message snippet deferred.

**Resolved/deferred:**

1. Recent-chat scope: running apps only in v1; a durable session index is a follow-up.
2. Snippet: deferred (title + time only).
3. Agent-process errors: no dedicated overview surface; the application page owns them.
4. Attention ordering: newest first within each group.
5. Mobile order: chats, then attention, then projects (the rail follows the main column on mobile).
6. SSH approvals: separate, not in this rail.
7. Inline actions: Approve (pending) + Review; failed rows Review only.

## 10. Verification

- Unit: `test/recent-sessions.test.ts` (subtree waiting, suppression, subagent exclusion, timeout,
  cache), `test/overview-project-props.test.ts` (7-day boundary, reply-failed, dedupe, builtin,
  counts parity), UI `OverviewPage.test.ts`.
- Gates: lint, typecheck, typecheck:ui, test, build, check:ui, check:sensitive, test:e2e.
- Manual: `/` at 390/768/1440 light/dark, inline Approve, chat deep link.
