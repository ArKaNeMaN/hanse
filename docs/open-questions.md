# Open questions

> Stage: `0061-local-opencode-instances`. Owner request received 2026-12-27. There are no open
> items. Status: implemented and verified (journal 0080).

## Stage `0061-local-opencode-instances` - resolved owner decisions

1. **UI reuse and renderers** - reuse the existing chat UI and all renderers (text, tools,
   reasoning, diffs, question/permission cards); do not build a simplified renderer.
2. **Sessions** - show and use all sessions (not only busy); mark active/awaiting input and keep
   subagent sessions available in the tree/grouping.
3. **Authority** - prompt send, abort, manual question/permission answering from hanse, and new
   session creation are allowed; no auto-approval and no deletion of local sessions from hanse.
4. **Installation/registration** - a global plugin connects all local projects; instances
   auto-register with a valid token, without separate approval.
5. **Token** - a separate plugin-token class distinct from operator tokens; one token per local
   machine; multiple named tokens (one per machine) with revoke support.
6. **Network** - local hosts are on the trusted LAN; the plugin initiates an outbound connection
   to a configured hanse URL; no internet/tunnel feature now.
7. **Boundaries** - no handoffs now and none laid into the design; no local history copy; local
   targets are not managed apps (no image/preview/SSH approval/auto-stop/overview/notification
   integration).
8. **OpenCode versions** - support OpenCode 1.18-1.19 only.
9. **Harness contract** - base chat is mandatory; other features are declared via capabilities;
   Codex/Claude adapters may come later without full feature coverage.
10. **Delivery cycle** - full cycle authorized: design, design review, owner questions, plan, plan
    review, implementation, record, commit; no push and no deployment.

> Stage: `0060-mobile-sidebar-swipe`. Owner request received 2026-12-27. There are no open items.

## Stage `0060-mobile-sidebar-swipe` - resolved owner decisions

1. **Chat hierarchy** - preferred preview/owner behavior: first right swipe opens the sessions list;
   a repeated right swipe then opens the global sidebar (closing chat panels); left swipe opens the
   context drawer; reverse swipes close the visible chat drawer/context drawer/global sidebar.
2. **Other pages** - at `<= 1023px`, right swipe opens the global sidebar and left closes it; left
   does nothing when closed. No swipe opens fixed desktop sidebars at `>= 1360px`; login ignores
   swipes.
3. **Gesture surface** - touch-only Pointer Events (mouse/pen ignored), passive listeners without
   `preventDefault`, no synthetic clicks; vertical scrolling, pinch zoom, editable controls, open
   modals/command palette, sliders, media controls, and horizontal scroll containers stay native /
   ignored. 24px edge guard, 56px travel, 1.5 ratio, 12px axis lock; second touch invalidates the
   gesture until all touch pointers lift.
4. **Touch-action tradeoff** - below 1360px `html` and descendants use `pan-y pinch-zoom` (no
   double-tap zoom there), form controls keep `auto`, and native horizontal scroll surfaces reclaim
   `pan-x pan-y pinch-zoom`; visible sidebar controls remain the fallback.
5. **Scope** - no server/API/DB/schema changes, no new dependencies, no new copy/i18n keys, no
   visual redesign; no commit or push authorized for this stage.

> Stage: `0062-model-catalog-and-pickers`. Owner request received 2026-12-23. There are no open
> items.

## Stage `0062-model-catalog-and-pickers` - resolved owner decisions

1. **Catalog source** - choose at maintainer discretion: fetch models.dev directly unless opencode
   enriches the catalog meaningfully. Verified: upstream catalog is byte-identical; opencode's
   extra changes are per-instance config/auth/custom-loaders. Chosen: direct
   `https://models.dev/api.json` with Hanse-owned custom-provider overlay and credential filter.
2. **Hanse-side enrichment** - merge Hanse's global custom model providers into the catalog; custom
   definitions/models shadow same-id catalog entries.
3. **Model picker visibility** - show only providers with an effective configured credential
   (provider key or host auth) at the current global/project/application settings target.
4. **Cache and fallback** - cache URL/TTL/backoff/limits and keeping manual free-text entry are
   implementation decisions; catalog failure must never block settings edits.
5. **Delivery** - full feature cycle authorized: design, design review, owner questions, plan, plan
   review, implementation, record, commit, and push to `origin`.

> Stage: `0057-sidebar-controls`. Owner request received 2026-12-21. There are no open items.

## Stage `0057-sidebar-controls` - resolved owner decisions

1. **Desktop chat rails** - at `>= 1360px` resize and hide both chat sidebars (sessions and
   context); bounds widen at `>= 1536px` (sessions up to 480px, context up to 384px).
2. **Compact global sidebar** - at `>= 1024px` an icon-only compact mode with right-side
   hover/focus tooltips; below `1024px` the mobile drawer stays unchanged.
3. **Project initials** - first and last words of the project name (`skills-hub` -> `SH`,
   `ExtendedStats` -> `ES`); single-token names use the first two letters (`hanse` -> `HA`).
4. **Persistence** - browser-wide `localStorage` (`hanse:ui:sidebar-compact`,
   `hanse:ui:chat-rails`), not per project/app.
5. **No reset gesture** - rail widths stay within bounds and are adjustable by pointer or
   keyboard; no pointer-only double-click reset.
6. **Scope** - no server/API/DB/schema changes and no new dependencies.
7. **Delivery** - no commit or push authorized for this stage.

> Stage: `0056-memory-consumption-diagnostics`. Owner requested diagnostics for a later
> memory-consumption analysis on 2026-12-20. There are no open items.

## Stage `0056-memory-consumption-diagnostics` - resolved owner decisions

1. **Scope** - add all logging/metrics needed to collect consumption data on the deployment host;
   consumption reduction remains a later analysis.
2. **Collection** - implement richer container, host, process-group, and service-container
   sampling with a seven-day configurable retention and a local export command.
3. **Delivery** - commit, push, and hand off deployment after verification.

> Stage: `0055-on-demand-ide`. Owner decisions were collected on 2026-12-19. There are no open
> items for this stage.

## Stage `0055-on-demand-ide` - resolved owner decisions

1. **Shared IDE behavior** - the single shared `hanse-ide` container may be stopped by default;
   opening `/ide` automatically starts it and shows a placeholder with the real start status.
2. **Idle stop** - stop after one hour without IDE activity (no open WebSocket/HTTP), default
   `HANSE_IDE_IDLE_STOP_MS=3600000`; no CRIU/pause approach.
3. **Container creation** - the container is created once by deployment (Compose profile
   `ide`); the coordinator starts/stops the existing container and never creates it.
4. **Delivery cycle** - full cycle authorized per feature (design, design review, owner
   questions, plan, plan review, implementation, record, commit).

> Stage: `0054-memory-pressure-reaper`. Owner decisions were collected on 2026-12-19. There are no
> open items for this stage.

## Stage `0054-memory-pressure-reaper` - resolved owner decisions

1. **Master inclusion** - the master application may also be stopped by the memory-pressure reaper
   under the same activity/terminal/transition/lock conditions.
2. **Other conditions** - approve the proposed idle-only reaping policy (no active-agent kills,
   oldest last activity first, graceful `stopApp()` path); no Telegram alert per reap.
3. **Delivery cycle** - full cycle authorized per feature (design, design review, owner questions,
   plan, plan review, implementation, record, commit).

> Stage: `0053-host-memory-warning`. Owner decisions were collected on 2026-12-19. There are no
> open items for this stage.

## Stage `0053-host-memory-warning` - resolved owner decisions

1. **Delivery** - show a host low-memory warning in the UI and deliver it through Telegram using
   the existing notifications settings/outbox.
2. **Thresholds** - the implementer chooses defaults; the owner considers roughly 1-2 GiB of
   available host RAM already low. Use 1536 MiB warning, 768 MiB critical/reclaim, 256 MiB
   hysteresis, all overridable by environment.
3. **Scope** - observation/warnings only in this stage; no automatic stops and no new settings UI.
4. **Delivery cycle** - the owner authorized the full cycle for each memory-optimization feature
   separately (design, design review, owner questions, plan, plan review, implementation, record,
   commit).

> Stage: `0052-manual-agent-stop`. Owner decisions were collected on 2026-12-19. There are no open
> items for this stage.

## Stage `0052-manual-agent-stop` - resolved owner decisions

1. **Manual stop** - implement a human-only stop action for applications; the owner approved the
   manual stop design.
2. **Unified stop path** - all agent stops, including manual stops and the later memory-pressure
   reaper, must go through the existing `stopApp()` path; hibernation is accepted on that basis.
3. **Delivery cycle** - the owner authorized the full cycle for each memory-optimization feature
   separately (design, design review, owner questions, plan, plan review, implementation, record,
   commit).

> Stage: `0054-mount-layout-cutover`. Owner decisions were collected on 2026-12-10 after the design
> review. There are no open items for this stage.

## Stage `0054-mount-layout-cutover` - resolved owner decisions

1. **Old attachments** - loss of pre-cutover operator attachments is acceptable; the hard requirement
   is that new attachments keep working correctly.
2. **Source of truth** - `<HANSE_HOST_MOUNTS>/<project>/<app>/{attachments,git}` is authoritative; the
   app container must not mount either leaf inside the agents root.
3. **Importer** - keep a best-effort legacy import that only fills missing/empty destinations, never
   overwrites a populated mounts leaf, and never aborts `serve`; deletion of the importer is the
   fallback, not the choice.
4. **Agent-media limitation** - `show_image`/`send_file` keep their existing roots and do not accept
   `/run/hanse/attachments` in this stage; this is documented as a pre-existing limitation after the
   mounts split, with a follow-up possible.
5. **Compatibility** - the runner API is bumped to `4`; coordinator and runner move as a unit, with no
   runner-only rollback. Rollback is only safe to a revision that contains the empty-legacy hotfix.
6. **Delivery cycle** - the owner authorized design, design review, owner questions, plan, plan
   review, implementation, record, and one commit. No push and no deployment in this stage.

> Stage: `0052-agent-file-delivery`. Owner decisions were collected on 2026-12-01. There are no open
> items for this stage.

## Stage `0052-agent-file-delivery` - resolved owner decisions

1. **Per-file limit** - 500 MiB.
2. **Quota** - keep the existing shared 5 GiB per-app attachment quota; agent files count against it.
3. **File types** - any file; non-images are opaque downloads, only the four safe image MIME types are
   served inline.
4. **Store** - reuse `agent-media` under the app-writable agents root; the existing self-tamper
   residual risk is accepted for this stage.
5. **Staged cleanup** - remove a copied `send_file` that never binds to a message after 24 hours; keep
   `show_image` staged behavior unchanged.
6. **Range** - no Range/resumable download in v1.
7. **Tool name** - `send_file`, exposed as `hanse_send_file`.
8. **Large safe images** - inline preview only up to 20 MiB; a larger safe image is forced to the
   compact file card and `content-disposition: attachment` (decided 2026-12-01 after design review M5).
9. **Delivery cycle** - the owner authorized design, design review, owner questions, plan, plan review,
   implementation, record, and commit.

> Stage: `0050-mermaid-sandbox` (variant B). Owner decisions were collected on 2026-11-20 after
> variant A hit the 8-round design-review limit. There are no open items for this stage.

## Stage `0050-mermaid-sandbox` - resolved owner decisions

Variant A (inert image plus source-text guards) is superseded. The variant-A decisions that still
hold: Mermaid 12.3.0 as a pinned npm `devDependency`; the Node floor is raised to `>=22.12.0`; all
Markdown surfaces (chat/handoff cards, the handoff review dialog, the skill workspace preview, and
the three read-only skill previews including external sources) render diagrams; the persistent agent
instruction gains the Mermaid line and accepts the restart-required consequence.

1. **Render mode** - one hidden, shared sandboxed iframe renders Mermaid and posts the SVG string
   back; the parent displays it as an inert `data:image/svg+xml` `<img>`, exactly like variant A's
   artifact. Not one visible iframe per diagram.
2. **Syntax scope** - full Mermaid syntax is allowed inside the sandbox (`classDef`, `style`,
   `linkStyle`, `@{...}`, URLs in labels). The sandbox plus CSP is the boundary; source-text guards
   are removed. Only source/SVG size caps and timeouts remain.
3. **Interaction** - the diagram is inert: no links, zoom, pan, or popups; the iframe sandbox has
   `allow-scripts` only (no `allow-same-origin`, popups, top navigation, forms, downloads, or
   modals). The collapsed source disclosure remains the copy/inspection path.

> Stage `0050-mermaid-diagrams` (variant A) is historical: Oracle rounds 1-8 FAIL; the design doc is
> kept at [`docs/design/mermaid-diagrams.md`](design/mermaid-diagrams.md) and marked superseded.

> Stage: `0050-mermaid-diagrams`. Owner decisions were collected on 2026-11-20. There are no open
> items for this stage. The owner authorized the full cycle (design, design review, owner questions,
> plan, plan review, implementation, record, commit) and chose variant A.

## Stage `0050-mermaid-diagrams` - resolved owner decisions

1. **Dependency** - add Mermaid 12.3.0 as a pinned npm `devDependency` and load it lazily through a
   Vite chunk; do not vendor a prebuilt file. The initial payload and pages without diagrams must not
   download it.
2. **Surfaces** - render Mermaid in all three shared-Markdown surfaces: chat/handoff cards, the
   handoff review dialog, and the skill preview (including external skill sources). The inert-image
   boundary and the caps are the mitigation, not a narrower surface.
3. **Agent adoption** - add one line to the persistent agent rules saying a `mermaid` fence is
   rendered as an image. The owner accepts that the rule-hash change marks every managed application
   **Restart required** after the upgrade; no separate instruction file is created.
4. **Node floor** - Mermaid 12.3.0 declares Node `>=22.12.0`. Raise the documented and CI floor to
   `>=22.12.0` (package.json engines, README, AGENTS.md, current-state/deployment docs, and the CI
   matrix leg) and keep the latest Mermaid line; do not pin Mermaid 11.17.x to preserve Node 20.19.
   Images and `.nvmrc` already use Node 22.

> Stage: `0049-skills-inventory-redesign`. Owner decisions were collected on 2026-11-19. There
> are no open items for this stage. The owner authorized the full cycle without further decisions.

## Stage `0049-skills-inventory-redesign` - resolved owner decisions

1. **Direction** - B2: cards/list grouped by definition scope, a ruled attention band, the shared
   target selector, Cards/List density, a collapsible rail, and a read-only preview drawer. Create
   and detail keep the existing workspace.
2. **Attention** - server-derived from the unscoped all-rows set; invalid, managed collision, and a
   disabled tombstone that hides a wider source are attention. A disabled row with nothing to hide
   is not. `Show only` filters the same list through `filter=attention`; there is no seventh chip.
   The band stays visible when the active filter has zero results.
3. **Target selector** - introduce the shared `Target`/`TargetSelectorConfig` contract and
   `GET /api/ui/targets`. Stage A implements only `mode="scope"` + `root="global"`; the remaining
   modes are typed for the Stage B rollout. App identity always carries `(projectId, appKey)`;
   Master is the reserved app, not a scope; an app-only UI is a flat presentation, not a
   projectless identity.
4. **Density and drawer** - density persists at `localStorage["hanse.skills.density"]`; the managed
   preview drawer is read-only and mutations stay on the existing workspace. No schema migration
   and no new npm dependency.
5. **Delivery** - full cycle authorized: design, design review, plan, plan review, implementation,
   record, commit, and push. Stage B reuse in Chat/Settings/SSH/handoffs is a separate follow-up.

> Stage: `0048-app-memory-limits-and-metrics`. Owner decisions were collected on 2026-11-16. There
> are no open items for this stage.

## Stage `0048-app-memory-limits-and-metrics` - resolved owner decisions

1. **Per-app memory setting** - implement it across global, project, and application scopes; the
   current environment value (`HANSE_APP_MEMORY_MB`) is the default.
2. **Metrics** - sampling interval, retention, and aggregation are delegated to the implementer,
   optimizing for low disk use and fast page open.
3. **OOM markers** - delegated; OOM-killed must also be a distinct, obvious interruption event
   because the current cause is unclear.
4. **UI placement** - a card is acceptable; the owner is not opinionated and asked for an
   independent design opinion. Accepted: a full-width card between the state strip and the
   accordion, not a fifth group and not a third strip cell.
5. **Delivery cycle** - design, design review, owner questions, plan, plan review, implementation,
   record, and commit.

> Stage: `0044-cross-project-handoffs`. Owner decisions were collected on 2026-11-10. There are no
> open items for this stage.

## Stage `0044-cross-project-handoffs` - resolved owner decisions

1. **Grant ownership** - outbound: the source project owns the grant ("app X of this project may
   hand off to app Y in project Z"); the target project does not consent in this stage.
2. **Grant model** - a separate `handoff_grants` table, not an extension of `handoff_policies`.
   Absence of a grant is deny; the grant carries `dispatch_mode` and `reply_mode`; the agent's
   `requires_approval` may raise `auto` to `approve`, never lower it.
3. **Policy scope** - `handoff_policies` remain the authority for same-project pairs only; the
   matching outbound grant is authoritative for cross-project pairs.
4. **Threads** - cross-project one-shot and threaded handoffs use the same grant; replies do not
   require a reverse grant.
5. **Discovery** - `list_apps` includes reachable remote targets (`remoteApps`).
6. **Default grant mode** - `auto/auto` (owner choice); the operator can tighten a specific pair to
   `approve` on either side.
7. **Target-project inbound visibility** - yes, read-only; visibility only, not consent.
8. **Delivery cycle** - the owner authorized the full cycle: design, design review, owner questions,
   plan, plan review, implementation, record, and commit.

> Stage: `0043-idle-agent-maintenance`. Owner decisions were collected on 2026-11-10. There are no
> open items for this stage.

## Stage `0043-idle-agent-maintenance` - resolved owner decisions

1. **Auto-stop threshold** - 2 days without agent work.
2. **Auto-update threshold** - 3 hours without agent work, only when the target image is already
   built or pulled.
3. **Activity** - any agent work counts; opening chat and any other `GET` do not. Waiting for an
   interactive answer counts as active; a text answer that merely contains questions counts as
   inactive.
4. **Rebuild** - always explicit. Auto-update never rebuilds; it only restarts onto an already
   built/pulled image. A separate "Rebuild only" button is added to the chat restart banner.
5. **Auto-pull** - allowed and on by default; mutable-tag supply-chain risk is accepted, with
   digest pinning or disabling auto-pull as the operator opt-out.
6. **Terminal** - an active operator terminal WebSocket blocks both auto-stop and auto-update;
   previews/demo services remain stoppable; the IDE is separate and not app-specific.
7. **Pending configuration** - auto-update never applies pending settings/skills/model restarts; it
   requires an unchanged launch fingerprint.
8. **Rollback** - automatic rollback is deferred; manual rollback is acceptable for the first
   iteration.
9. **Configuration surface** - environment thresholds only for v1; per-app overrides are a
   follow-up.
10. **Base image** - auto-pull also pulls the configured shared base image; a changed base only marks
    custom apps `rebuild_required` and still needs an explicit rebuild.
11. **Delivery cycle** - the owner authorized the full cycle: design, design review, plan, plan
    review, implementation, record, and commit.

> Stage: `0041-telegram-notifications`. Owner decisions were collected on 2026-11-10. There are no
> open items for this stage.

## Stage `0041-telegram-notifications` - resolved owner decisions

1. **Completion** - `turn idle`, but only when no subagent of the session is running and the
   session is not waiting for an in-flight handoff reply (in-process handoffs only).
2. **Recipients** - one Telegram chat for now; the settings hierarchy is used so project/app
   separation is possible later.
3. **Public URL** - configured in settings, because the operator sometimes opens the UI through
   different addresses. It resolves per scope.
4. **Scope** - everything that interrupted the agent (questions, permissions, SSH approvals,
   handoff approvals, parked handoff replies, stop/error) plus completion.
5. **Text** - the full final assistant answer with Telegram rich formatting.
6. **Proxy** - outbound Telegram traffic must support an HTTP(S) or SOCKS5 proxy.
7. **Delivery cycle** - the owner authorized the full cycle: design, design review, plan, plan
   review, implementation, record, and commit.

> Stage: `0039-chat-notice-grouping`. Owner decisions were collected on 2026-11-09. There are no
> open items for this stage.

## Stage `0039-chat-notice-grouping` - resolved owner decisions

1. **Scope** - only the persisted notice divider rows (`agent_stopped`,
   `subagent_interrupted`, `resume_*`, and client warning notices). OMO/system-reminder cards and
   synthetic error rows are out of scope.
2. **Collapsed caption** - the most detailed variant: cause, notice count, distinct subagents,
   distinct restarts, per-kind breakdown, and time range.
3. **Leading notices** - while an older message chunk is not loaded (`historyCursor !== null`), a
   notice before the first locally loaded message is hidden; it reappears when history is exhausted.
   A notice-only session with complete history keeps its notice.
4. **Remaining forks** - delegated to the implementer; the design records grouping by normalized
   reason (not kind), singleton preservation, the metric rules, and the accessibility contract.

> Stage: `0038-chat-turn-state`. Owner decisions were collected on 2026-11-08. There are no open
> items for this stage.

## Stage `0038-chat-turn-state` - resolved owner decisions

1. **Idle + queue** - render `Ready · N queued`. A queue means the work is not fully finished, so a
   bare `Ready` would be wrong. Remove the queue strip; open the queue modal from the `N queued`
   control. Active labels append `· N queued` (for example `Working · N queued`).
2. **Busy labels** - restore the full legacy vocabulary: `Working` with unsealed text, `Thinking`
   with reasoning, `Running <tool>`, `Waiting for you`, `Retrying`, `Paused`.
3. **Architecture** - server-computed turn snapshot (Option B). The coordinator derives
   `status`, `activePromptID`, and `queuedPromptIDs`; the client hydrates the snapshot on
   ready/reconnect/visibility/status transition/send acceptance/idle reconcile.
4. **Multi-tab** - best-effort: another tab sees a prompt after the server accepts/persists it.
5. **Vocabulary** - keep the existing label names; no renaming in this stage.
6. **Reviews** - design `oracle` pending; plan `momus` pending.

> Stage: `0037-external-skill-sources`. Owner decisions were collected on 2026-11-07. The owner
> selected storage variant B (content-addressed cache + thin DB index + per-app materialization)
> and mixing variant A (local managed skills always win). The owner delegated the remaining forks;
> the autonomous decisions are recorded in the design and repeated below.

## Stage `0037-external-skill-sources` - resolved owner decisions

1. **Storage/caching** - content-addressed cache under coordinator state plus a thin DB index;
   external bytes never enter `skills`; each app receives a materialized copy.
2. **Mixing** - `app > project > global > external sources`; a disabled managed row is a tombstone
   over external skills.
3. **Corrupt active cache** - fail closed; the operator can disable the source to start without it.
4. **Local arbitrary files** - `skill_files` storage and text/base64 API land in this stage; the Vue
   editor starts with text files; a binary upload UI is a follow-up.
5. **Deletion guard** - a fully successful full manifest is required; an empty set for a previously
   non-empty source or a removal above the threshold requires `force`.
6. **Source position** - fixed below global; no per-source position setting in this stage.
7. **Pinning** - freeze the cached snapshot; the hub cannot serve arbitrary revisions.
8. **Token rotation** - write-only replace; the next sync uses the new token; no version history.
9. **Approval queue and per-app source opt-out** - deferred.

> Stage: `0036-agent-process-status`. Owner decisions were collected on 2026-11-07. There are no
> open items for this stage.

## Stage `0036-agent-process-status` - resolved owner decisions

1. **Scope** - all process lifecycle events with durable history: start, lazy start, reconnect,
   restart, stop, crash, OOM, out-of-band stop, and readiness failure.
2. **Surfaces** - chat and the application page, plus a compact fleet-overview summary.
3. **Delivery** - SSE with a snapshot and a per-app `lastEventId`; polling remains a fallback.
4. **Retention** - 1,000 events per app and 30 days, whichever comes first.
5. **Overview** - compact block with counts and up to five affected apps (starting, stopping, error).
6. **Error text** - sanitized runner/container text is visible; no secrets; unknown errors show a
   generic message keyed by code.
7. **Lazy starts** - recorded as a new attempt with source `system` and a caller reason.
8. **Stopping count** - the existing coarse `starting` count may include `stopping`; the new block
   splits them by phase.
9. **Restart-on-stopped** - no-op, no attempt (current behavior).
10. **Stop from error** - clears the current error fields; the error event stays in history.
11. **Reviews** - design `oracle` round 3 PASS; plan `momus` round 2 OKAY; implementation verified
    (journal 0043). No open questions remain.

> Stage: `0035-thread-chat-rendering`. Owner decisions were collected on 2026-11-06. There are no
> open items for this stage.

## Stage `0035-thread-chat-rendering` - resolved owner decisions

1. **Rendering** - thread messages appear in chat as messages from the sending agent, with a
   subtle visual distinction from operator input. Use the existing handoff card vocabulary and a
   `Thread` marker; do not add a separate thread-management UI.
2. **Question ban** - agent-to-agent interactive questions are forbidden, not merely discouraged.
   The coordinator auto-rejects the interactive question tool in thread target sessions; source and
   operator sessions keep their question flow.
3. **Operator surface** - operator-created threads/handoffs are not needed. The operator writes
   directly in chat; no operator thread creation, close, retry, relaunch, retarget, or list.
4. **Sessions** - keep a fresh target session per thread; do not reuse or share sessions between
   threads.
5. **Future work** - target-initiated messages and attachments through handoffs/threads are future
   work; worktree isolation is a separate future plan. Neither is part of this stage.
6. **One-shot compatibility** - one-shot handoff cards, projection, prompts, and lifecycle remain
   unchanged; thread metadata and rendering are additive.
7. **Design review** - `oracle` PASS after blocker fixes (thread-marker first-line gate, mandatory
   `test:e2e`, `{rootId,title}` guard shape). Plan: `docs/plans/0035-thread-chat-rendering.md`
   (`momus` PASS).

> Stage: `0034-handoff-threads`. Owner decisions were collected on 2026-11-06, before the design
> was written. There are no open items for this stage.

## Stage `0034-handoff-threads` - resolved owner decisions

1. **Model** - variant B: a first-class handoff thread with an ordered message log, not a chain of
   one-shot handoffs.
2. **Multiple messages** - allowed; messages queue like operator messages and are delivered between
   agent turns.
3. **Opt-in** - thread mode is an explicit argument chosen by the source agent. Ordinary handoffs
   stay one-shot: an operator instruction such as "discuss this with agent X" opens a thread, while
   "give this task and forget" does not.
4. **Approval** - only at thread start, through the existing dispatch policy (`auto`, `approve`, or
   `deny`, and optional as today). After the thread starts, agent-to-agent messages are autonomous;
   there is no per-message approval. The one-shot reply-approval behavior is unchanged.
5. **Concurrency** - multiple threads may target one session and share it through a delivery queue;
   at most one active thread per (source session, target session) pair.
6. **UI** - the handoffs-page transcript view is deferred; chat tool-call blocks plus the
   handoff-message projection are the first surface. The deferred UI is recorded as follow-up work.
7. **Titles** - informative session titles with a short `[HO]` prefix; the summary must survive
   truncation.
8. **Scope** - same-application session handoffs remain out of scope; the model stays
   cross-application.
9. **Priority** - correctness over the smallest diff.
10. **`reply_mode='approve'` for threads** - design resolution, not a new owner fork: because
    per-message approval is excluded, a pair whose reply policy is `approve` requires approval at
    thread start instead (the reply gate is folded into the one allowed human gate). `deny` still
    wins, and one-shot reply approval is unchanged. This preserves the configured reply protection
    rather than silently ignoring it.
11. **Scope reduction** - after four design-review rounds, the owner chose a compact stage 1: core
    thread start, ordered messages, queued delivery, start approval, idle TTL, message cap, operator
    cancel, `[HO]` titles, session binding, quotas, public-read allowlist, and agent-token gate.
    Deferred to later stages: `close_handoff`, per-message retry/resend, relaunch/retarget/failThread,
    the shared-session operator path, target unsolicited messages, thread chat projection/client
    parser changes, and the one-shot envelope/security redesign. One-shot lifecycle, prompts,
    projection, dispatch/reply behavior, and one-shot-specific input validation stay as today; the
    intentional one-shot-visible exceptions are the `[HO]` session titles and the public-read
    allowlist/agent-token hardening on `/api/projects`, `/api/handoffs`, and non-MCP routes.

> Design review: `oracle` PASS on the reduced stage-1 design (2026-11-06); the exact v22 SQL passed
> a temporary-DB validation (41/41). Plan: `docs/plans/0034-handoff-threads.md` (`momus` PASS).

> Stage: `0033-chat-image-display`. The owner delegated decisions on 2026-11-02 and asked for
> autonomous delivery. There are no open items for this stage.

## Stage `0033-chat-image-display` - resolved owner decisions

1. **Intent** - an explicit `show_image` MCP tool; the model decides when the operator should see an
   image. Automatically mirroring every `ToolPart.state.attachments` is rejected as noise.
2. **Layout** - images render in a single column, stacked, at the full chat feed width.
3. **Lightbox** - fit-to-screen plus download; no zoom/pan in v1.
4. **Size and quota** - 20 MiB per agent image, counted against the existing 5 GiB per-app
   attachment quota.
5. **Tool name** - `show_image`, exposed by opencode as `hanse_show_image`.
6. **Paths** - the application directory, `<appRoot>/tmp`, and `<appRoot>/attachments` only;
   credential paths are excluded at the tool boundary.
7. **Master agent** - out of scope in this stage; its MCP surface is a separate follow-up.
8. **Transport** - store-and-return-metadata. The image bytes never enter the model context.
9. **Retention** - staged media never expires by time; it is durable until attached, until the app
   is deleted, or until a future explicit maintenance action. A staged row has no session
   association, so session deletion cannot target it.
10. **Caption** - reject an empty or over-200-character caption after single-line sanitization;
    never silently truncate.
11. **Payload hygiene** - nested tool-attachment `data:` URLs are stripped from live and history;
    the "no base64 from tool attachments" invariant applies to tool parts. Other nested `data:`
    fields are out of scope.
12. **Media location** - `<appRoot>/agent-media` inside the app-writable agents bind is accepted,
    with the self-tamper risk recorded; the destination is protected against symlink planting;
    moving it outside that root is a future hardening option.
13. **Path redaction** - `show_image` input/output paths are removed before projection; the tool
    part carries no host path.
14. **Shared quota lock** - operator uploads and `show_image` reserve under the same per-app
    upload/quota lock; the lock is released before the copy/stream.
15. **Association result** - `attach` returns `attached`/`missing`/`conflict`/`unknown`; missing
    emits a placeholder card; conflict/unknown skip.

> Stage: `0031-spa-migration`. Owner decisions were collected on 2026-10-28, before the design was
> written. There are no open items for this stage.

## Stage `0031-spa-migration` - resolved owner decisions

1. **Framework** - Vue 3 + Vue Router + Pinia. Server data uses `@tanstack/vue-query`; Pinia is
   limited to boot/session, toasts, dialogs, and other client UI state.
2. **Chat and terminal** - decided after the app-detail stage (Stage 7 in the revised order). Default
   expectation is to keep `/chat` and `/terminal` as legacy documents; migrating them requires a
   separate design and review.
3. **Test harness** - Playwright (`@playwright/test`) for E2E plus Vitest with jsdom and
   `@vue/test-utils` for component tests. Both are devDependencies.
4. **Turbo / Inertia** - rejected. The program goes directly to the Vue SPA; full-page boundary
   loads are accepted.
5. **SPA auth** - cookie-only applies to both the SPA HTML document and the whole `/api/ui/*`
   surface. Legacy pages keep their current behavior. This is an intentional hardening recorded in
   design S7; a bearer-only client cannot open the SPA and then read page props.

### Gate D1 - chat and terminal (revised 2026-10-29)

- **Decision:** migrate both `/chat` and `/terminal` to the SPA, then let the operator verify the
  full chat/terminal surface before deleting legacy. This revises the earlier default that kept
  them legacy.
- **Process:** this is a separate design and plan cycle (new design under `docs/design/`, Oracle
  review, plan + review). It is not a mechanical continuation of plan 0031; `chat.js` is 14,362
  lines and owns SSE, URL state, and DOM lifecycle.
- **Phase 8:** cleanup remains blocked until the operator's full chat/terminal verification; the
  legacy renderers and scripts stay available in the meantime.

> Stage: `0030-agent-process-protection`. Owner decisions were collected on 2026-10-27, after the
> design review PASS. There are no open items for this stage.

## Stage `0030-agent-process-protection` - resolved owner decisions

1. **Notice presentation** - inside the ordinary chat log as full-width "break" rows with a
   horizontal rule and a label such as "Agent was restarted here", interleaved by timestamp with
   messages. A separate notice timeline is rejected.
2. **Auto-resume trigger** - any restart, including an explicit operator restart and an external
   `docker restart`; the reason is shown in the notice but does not block auto-resume. A stopped app
   is never auto-started.
3. **TTL and attempts** - 30 minutes from the last `busy` observation, one automatic attempt. No
   manual-attempt mechanism: if auto-resume is skipped or fails, the operator sends a normal chat
   message (for example "Продолжай") with the session context intact.
4. **Scope** - top-level sessions only; child/subagent sessions get a notice and are retried through
   the parent.
5. **Settings** - constants in this stage; a global setting/UI is a follow-up.

> Stage: `0029-custom-model-providers`. Owner decisions were collected on 2026-10-27, before the
> plan was written. There are no open items for this stage.

## Stage `0029-custom-model-providers` - resolved owner decisions

1. **Scope** - global provider definitions only. `llm.model` keeps its existing global/project/app
   resolution.
2. **Model list** - manual entry in this stage; auto-discovery from `/v1/models` is a follow-up.
3. **Adapter** - only the bundled `@ai-sdk/openai-compatible`; no arbitrary npm packages.
4. **Delete guard** - a provider referenced by any `llm.model` row cannot be deleted.
5. **UI surface** - a settings block on the Global settings page, not a separate page.

> Stage: `0027-chat-session-tree`. Owner decisions were collected on 2026-10-25, after design review
> round 1 and before the plan was written. There are no open items for this stage.

## Stage `0027-chat-session-tree` - resolved owner decisions

1. **Expansion and reload** - collapsed by default; only the active session's ancestor chain is
   expanded automatically. Expansion is not persisted across reloads in this stage.
2. **Ordering** - keep the upstream `opencode` order for roots and siblings. Do not reorder roots by
   subtree activity; that is a separate follow-up.
3. **Waiting on children** - a parent shows one aggregate waiting count over its whole subtree
   (including its own), excluding the active session. A child shows its own count. The top-bar
   `input needed` count is unchanged.
4. **Delete** - deleting a parent deletes its whole subtree, confirms with the child count, and
   selects the first root if the active session was deleted. Client state and server-side
   session-scoped rows/folders for descendants are cleaned; an upstream refresh reconciles.
5. **Search** - show matching nodes plus their ancestor chain. Forced-open ancestors are not
   collapsible while the filter is active; unrelated descendants stay hidden.
6. **Title width** - widen the sessions rail from `16rem` to `17rem` (the largest width that
   preserves the 1440 feed budgets) and add a full-title tooltip.
   Indentation is 10px per visual level, clamped at five levels. No `agent` badge in this stage.

> Stage: `0023-app-previews`. Owner decisions were collected on 2026-10-23, before the plan was
> written. There are no open items for this stage.

## Stage `0023-app-previews` - resolved owner decisions

1. **Routing** - path-based preview on the coordinator; wildcard subdomains and host-port publishing
   are rejected for this stage. The feature is demo-only.
2. **Same-origin risk** - accepted for the MVP. The previewed app runs in the operator's Hanse
   origin; the design records the mandatory guards and the residual risk, and the UI carries a demo
   warning.
3. **TTL** - delegated to the architect. Decision: 2 hours absolute, lazy pruning, explicit close,
   and clearing on app stop/restart/delete and coordinator restart.
4. **Limit** - 8 previews per application.
5. **Operator close** - allowed from the chat context rail, in addition to the agent's
   `preview_close` tool.
6. **Scope** - previews are app-scoped, not session-scoped; they stay visible across chat sessions
   of the same application.
7. **UI delegation** - the chat rail and tool-card design is produced by the visual-engineering
   agent and recorded in `docs/design/app-previews.md` §8.

> Stage: `0021-slash-commands`. Owner decisions were collected on 2026-10-23, before the plan was
> written. There are no open items for this stage.

## Stage `0021-slash-commands` - resolved owner decisions

1. **opencode server commands** - proxy the opencode command catalog and command execution as-is.
   No per-command implementation, no template expansion, and no argument parsing in hanse; custom
   `.opencode/command(s)` files, JSON `command` entries, MCP prompts, and skills appear automatically.
2. **TUI-local commands** - implement as a hanse-internal registry merged into the same palette, with
   hanse actions mapped to the existing web UI. `/sessions` is explicitly excluded because the chat
   page already shows every session in the sessions rail.
3. **`/restart` and `/diff`** - included in this stage, not deferred.
4. **Shell-block warning** - delegated to the implementer. Decision: never send an opencode command
   `template` to the browser; compute a conservative `hasShell` flag on the server from the v1
   template, show a `shell` badge and a one-line warning in the palette, and require an explicit
   confirmation before invoking a `hasShell` command. When the upstream does not return templates
   (v2 command shape), `hasShell` is unknown and the UI makes no safety claim.
5. **Remaining TUI-local commands** - the verified opencode v1.19.3 client-local set is 30 slash
   commands. After the five implemented TUI-local actions (`/new`, `/help`, `/editor`, `/compact`,
   `/diff`), the other 25 are not implemented: `/sessions`, `/workspaces`, `/models`, `/agents`,
   `/mcps`, `/variants`, `/connect`, `/org`, `/status`, `/update`, `/debug`, `/themes`, `/exit`,
   `/skills`, `/warp`, `/move`, `/rename`, `/timeline`, `/fork`, `/undo`, `/redo`, `/timestamps`,
   `/thinking`, `/copy`, `/export`. The per-command rationale is recorded in the design doc;
   `/model` and `/stop` remain separate future work because they need a model catalog or a new abort
   route.
6. **`/diff` semantics** - the command opens the application page `Changes` card (worktree-wide) in a
   new tab; inline feed diffs remain the per-edit view. A session-scoped aggregate diff is deferred,
   because it needs a verified upstream route or a new client-side patch log.

> Stage: `0017-skill-bundles`. Owner decisions were collected on 2026-10-23, before the plan was
> written. There are no open items for the core bundle/editor stage.

## Stage `0017-skill-bundles` - resolved owner decisions

1. **Bulk import** - deferred to a separate stage. This stage ships manual creation plus reference
   editing; no folder/ZIP importer.
2. **Reading the body** - the dedicated skill page uses side-by-side source and preview, not a
   raw-only editor or a separate read-first mode. Mobile falls back to source/preview tabs.
3. **Agent-assisted authoring** - deferred. Skill management stays human-only in this stage; a future
   stage will compare a coordinator-level management agent with a narrow tool surface and human
   approval, per-application opt-in grants, and an operator-only authoring assistant.

> Stage: `0014-context-compaction`. Owner decisions were delegated and resolved autonomously on
> 2026-10-21, before the plan review. There are no open items for this stage.

## Stage `0014-context-compaction` - resolved owner decisions

1. **Defaults** - auto-compaction off; threshold 80%.
2. **Usage formula** - latest non-summary assistant step prompt tokens
   (`input + cache.read + cache.write`); `step-finish` is authoritative, finished `message.updated`
   is the fallback.
3. **Limit source** - `GET /config/providers` -> `limit.context`; a missing limit shows tokens only
   and disables auto-compaction.
4. **Auto scope** - top-level sessions of the app; child/subagent sessions are excluded.
5. **Manual compaction while busy** - `409 session_busy`; unknown status is allowed.
6. **Compaction model** - last-used session model, effective `llm.model` only when hydration finds no
   assistant usage; no per-action override.
7. **Settings application** - live, excluded from the launch settings hash; no restart prompt.
8. **API** - `GET /api/apps/:app/sessions/:sid/context`, `POST .../compact` returning `202`;
   human-only.
9. **Persistence** - in-memory tracker, lazy hydration, best-effort resume of running instances.
10. **UI** - chip in the thread meta, full meter/action in the context rail, new `Context` settings
    section.
11. **No DB migration** and no new dependency.
12. **Loop prevention** - hysteresis floor, armed/ineffective latch, failure cooldown from the
    failure instant with one retry after cooldown.

> Stage: `0013-project-and-application-deletion`. Owner decisions were collected on 2026-10-21,
> before the plan was reviewed. There are no open items for this stage.

## Stage `0013-project-and-application-deletion` - resolved owner decisions

1. **Workspace files** - keep source by default; the delete dialog offers an explicit
   `Delete files too` checkbox. The checkbox path is guarded by root, symlink, shared-directory, and
   coordinator-state containment checks.
2. **Handoff history** - delete handoffs that reference the deleted app/project and write a durable
   `events` audit row. No nullable-FK migration.
3. **Images** - purge the app's managed images immediately with a targeted, label-scoped runner
   operation. In-use/shared images are warnings; the existing global GC remains.
4. **Runtime failure** - strictly require the runner; a runner failure aborts with `502` before a
   durable marker, and deletion is retried later. No force-delete path.
5. **Confirmation** - require the exact project name or app key, validated server-side.

> Stage: `0011-ssh-host-access`. Owner decisions were collected on 2026-10-21, before the plan was
> written. There are no open items for this stage.

## Resolved owner decisions

1. **Runner/daemon model** - whole-stack rootful Docker with a narrow runner broker for v1. Rootless
   would change the daemon, uid mapping, bind-mount ownership, and Compose host; it is a later
   hardening stage, not a flag flip. Mixed rootless/rootful is unsupported.
2. **B0 limitations** - accepted. B0 isolates coordinator secrets only; B1 adds per-app isolation.
   Cross-app auth/token/state access and supervisor reachability are documented B0 limitations.
3. **State migration** - reset per-app sessions for pre-alpha, with a documented backup. No copy
   migration code in B0.
4. **App Dockerfile** - full Dockerfile, so standard linting works. `ARG HANSE_BASE`/`FROM
   ${HANSE_BASE}` is the preferred pattern; an image that lacks the agent runtime is marked
   incompatible and agent deployment fails with a clear error.
5. **Build trigger** - runtime build on a human action (add app or explicit rebuild), with status and
   logs in the Web UI. No deploy-time build; no automatic build on agent file edit.
6. **IDE token** - the operator token remains only in the operator-trusted IDE, with safe shell,
   controlled HOME, restricted workspace, and no auto-run. A scoped IDE principal is a later option.
7. **Git workbench** - harden in B0 with coordinator-controlled fetch/push credentials and tests; move
   app-repo git to a no-secret context in B1.
8. **Default package set** - minimal image: Python 3.12, Node 22, PHP 8.3 (prebuilt, fixed extensions),
   build-essential/pkg-config/dev libraries/CLI clients. Go, Rust, and Java are installed per project
   with mise or an app Dockerfile. No DB servers or browsers.
9. **Egress** - open in B0-B2 for model API and package installs. A forward proxy/allowlist and
   metadata/link-local blocking are a separate hardening stage after B2.
10. **Disk/retention** - two app-image versions per app, GC at 85%, caches excluded from backup.
11. **Cleanup** - `hanse down`/wrapper stops dynamic app containers before `compose down`.
12. **Workspace** - the per-app container mounts only the app directory. Image layers are shared;
    per-app containers add a thin writable layer, not a copy of the image. Project-root read-only is a
    small later addition if a workflow needs it.
13. **Terminal exec** - the operator terminal in the app container ships in B1.
14. **Commit/deploy** - one coherent commit + push to `origin/main` + deploy to `deployment-host` per stage,
    after agent checks and owner manual verification.

## Deliberate non-goals

- No multi-user, RBAC, or multi-tenant isolation.
- No egress proxy/allowlist or metadata blocking in B0-B2; separate hardening stage after B2.
- No per-app code-server, per-app IDE image, or per-app VS Code extensions.
- No automatic build on an agent file edit; builds are human-triggered.
- No shared mutable toolchain cache; per-app `MISE_DATA_DIR`.
- No Kubernetes, microVMs, or distributed coordination.
- No arbitrary app base without the agent runtime; build validation rejects it.

Previous stage decisions are recorded in
[`docs/journal/0010-chat-diff-highlighting.md`](./journal/0010-chat-diff-highlighting.md).

## Previous stage: `0010-git-credentials`

> No open items for `0010-git-credentials`; the nine owner decisions are recorded in [`docs/design/git-credentials.md`](design/git-credentials.md) section 4.

## Resolved owner decisions

1. **Variant A: native git inside the app container with per-app materialized credentials.** The agent
   can read its own credentials; this is accepted. Mitigate with repository-scoped deploy keys or
   fine-grained tokens and operator documentation.
2. **SSH first, HTTPS also required.** GPG signing is out of scope. Passphrase-protected SSH keys are
   rejected on save in v1; the derived public key and fingerprint are shown for the deploy-key
   workflow.
3. **`known_hosts` is optional.** When provided, SSH uses `StrictHostKeyChecking=yes` with the managed
   file; when absent, `accept-new` plus a TOFU warning.
4. **The application directory is the repository root for v1.** Monorepo/project-root repositories are
   out of scope; `GIT_CEILING_DIRECTORIES` stays.
5. **The web IDE is out of scope** and its terminal does not receive these credentials.
6. **Git settings apply on an explicit agent restart.** The web workbench reads the same materialized
   files; Test connection tests draft values without saving.
7. **One SSH credential and one HTTPS credential per scope.** The schema and wrappers leave a seam for
   host-keyed credentials later.
8. **Remove the entire credential/config `HANSE_GIT_*` mechanism, `HANSE_HOST_GIT_DIR`, and
   `HANSE_GIT_SSL_CAINFO` with no fallback**, plus the unused legacy `secrets` table/helper. The
   legacy table was empty, so no data migration is required.
9. **Test connection** runs draft values through the runner's network-enabled one-shot sandbox and is
   app-page-only.
