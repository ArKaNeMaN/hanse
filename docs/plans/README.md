# Plans

- [0066 - Local OpenCode instances and harness-capable chat targets](./0066-local-opencode-instances.md) -
  outbound OpenCode v1 (1.18-1.19) local plugin over LAN with a per-machine plugin token, migration
  v34 token/target/draft tables, local target API/SSE, canonical capability-declaring harness
  adapter contract, a separate `/local` chat section reusing the existing UI, and E2E/local gates.
  Status: implemented and verified (journal 0080); plan `momus` OKAY WITH FIXES (findings
  folded); design `oracle` PASS WITH FIXES (findings folded).
- [0065 - Mobile sidebar swipe navigation](./0065-mobile-sidebar-swipe.md) - touch-only mobile
  drawer swipes (`<= 1359px`): chat first right swipe opens sessions, repeated right opens global
  (closing chat panels), left opens context; other pages swipe global (`<= 1023px`); login ignored;
  blocked editable/modal/horizontal-scroller starts; scoped `touch-action` with native-scroll
  exceptions; no server/schema change. Status: implemented and verified (journal 0079); plan
  `momus` OKAY WITH FIXES (round 1 blocker folded; round 2 findings folded).
- [0063 - Multilingual WebUI and global language setting](./0063-multilingual-webui.md) - global
  Interface language/fallback/font preferences, shared en/ru catalogs and server translator, full
  WebUI/server/static/Telegram localization, a separate Telegram locale, and self-hosted Fira Code
  code font with opt-in ligatures. Status: implemented and verified (journal 0077); design `oracle`
  PASS WITH FIXES; plan `momus` OKAY WITH FIXES.
- [0062 - Model catalog and credential-aware provider/model pickers](./0062-model-catalog-and-pickers.md) -
  coordinator-cached `models.dev` catalog merged with global custom model providers, three lazy
  cookie-only `/api/ui/*` read endpoints, credential-aware model dialog, provider-key suggestions,
  manual fallback, and no DB migration. Status: implemented and verified (journal 0075); plan
  `momus` OKAY WITH FIXES (findings folded).
- [0061 - Sidebar controls](./0061-sidebar-controls.md) - resizable and hideable desktop chat
  rails (`>= 1360px`, bounds up to 480/384 at `>= 1536px`, persisted in `hanse:ui:chat-rails`)
  and the compact icon-only global sidebar (`>= 1024px`, `hanse:ui:sidebar-compact`, monogram
  initials, right-side hover/focus tooltip). Status: implemented and verified (journal 0074);
  plan `momus` OKAY WITH FIXES (findings folded).
- [0060 - Memory consumption diagnostics](./0060-memory-consumption-diagnostics.md) - migration v33
  observation tables and columns, extended runner stats and process/service endpoints, host
  persistence, process/service samplers, retained 7-day defaults, and `hanse metrics export`.
  Status: owner-directed implementation (journal 0073).
- [0059 - On-demand shared IDE lifecycle](./0059-on-demand-ide.md) - default-off Compose IDE
  profile/label, runner `/v1/ide/status|start|stop`, `IdeController` single-flight start/phases/idle
  stop/activity/WebSocket tracking, `/api/ide/status`, phase-aware startup placeholder, WS/asset
  503 gating, and docs. Status: implemented (journal 0072).
- [0058 - Memory-pressure reaper](./0058-memory-pressure-reaper.md) - `memory_pressure` stop reason
  plumbing, `MemoryPressureReaper` with candidate SQL/COALESCE, activity/terminal/transition/build/
  lock/drain guards, master inclusion, one-stop-per-sample, cooldown/events, and CLI wiring.
  Status: implemented (journal 0071).
- [0057 - Host memory monitoring and low-memory warnings](./0057-host-memory-warning.md) - runner
  host stats/parser/config, migration v32 `host_memory` notification kind, `HostMemoryMonitor`
  hysteresis/events/dedupe, Telegram helper, overview props/banner, Compose/Dockerfile env/mount.
  Status: implemented (journal 0070).
- [0056 - Manual agent stop](./0056-manual-agent-stop.md) - `stopApp` options and under-lock
  deletion guard, `POST /api/apps/:app/stop`, `agent_transitioning` mapping, AppProps and
  AppPage/AppStateStrip Stop/Start controls + dialog, tests/docs. Status: implemented (journal 0069).
- [0055 - Declarative application packages, shared artifacts, and Image block redesign](./0055-declarative-app-packages.md) - `build.packages` npm/pip/git mode with warnings/precedence, resolved locks, canonical base identity and shared `hanse-artifact-*` images, runner API 5 resolver/build endpoints, durable build history/logs, GC/rollback/deletion integration, and Variant C Image UI with centered full-log/history dialogs. Status: implemented and verified locally (journal 0068); design `oracle` PASS (round 4); plan `momus` OKAY WITH FIXES; not deployed.

- [0054 - Mount layout cutover](./0054-mount-layout-cutover.md) - the mounts root becomes
  authoritative: app containers get fixed read-only `/run/hanse/attachments` and
  `/run/hanse/git/app` leaves, the coordinator materializes the matching git env and model-visible
  attachments root, the legacy importer is best-effort and never aborts `serve`, and the runner API
  bumps to 4. No DB migration. Status: implemented and verified; all gates green (journal 0067);
  design `oracle` PASS; plan `momus` OKAY WITH FIXES.
- [0053 - Overview redesign](./0053-overview-redesign.md) - the `/` overview re-centred on up to ten
  recent app chats with rail-style status/waiting, plus an attention-only rail (pending approvals +
  seven-day failures). No migration; server recent-session aggregation with per-app cache/timeout,
  sync page/API injection, subagent exclusion. Status: implemented and verified; all gates green
  (journal 0066); design `oracle` PASS WITH FIXES; plan `momus` OKAY WITH FIXES.
- [0052 - Agent file delivery](./0052-agent-file-delivery.md) - an explicit `send_file` MCP tool for
  arbitrary agent-to-operator files up to 500 MiB, reusing `agent_media`, the shared 5 GiB quota, the
  human-only download route, session-bound deletion, a 24-hour staged-file TTL, the synthetic
  file-part projection, and the existing non-image card; large safe images render inline only to
  20 MiB. Status: implemented; targeted verification green (journal 0065); design review PASS WITH
  FIXES (rounds 1-2, findings folded); plan review `momus` OKAY.
- [0001 - Core coordinator](./0001-core.md) - stages 0.5-8 (state, launcher, queue/lock, identity, MCP, HTTP, secrets, hardening).
- [0002 - Git workbench](./0002-git-workbench.md) - application page, git status/fetch/update/switch/commit/push, client panel, tests, docs.
- [0003 - OMO baseline and isolation](./0003-opencode-baseline-and-isolation.md) - discussion draft: OMO baseline, project/app MCP/plugin config, confinement questions.
- [0004 - Interactive prompts](./0004-interactive-prompts.md) - question/permission docks (v1+v2), Todo panel, saved permissions, permission policy, tests, rollout.
- [0005 - Chat UX overhaul](./0005-chat-ux-overhaul.md) - typed streaming, optimistic send and upstream queueing, status model, inline questions/Q&A, OMO system cards, tool renderers, tables, feed measure, QA, deploy. Status: complete (QA evidence in journal 0006); deployment pending.
- [0006 - Web tools and hierarchical settings](./0006-web-tools-and-settings.md) - global/project/app settings, encrypted provider keys, model + OMO profiles, builtin/DeepSeek web drivers, per-app web MCP, explicit restart. Status: implemented and verified (journal 0007); commit/deployment pending.
- [0007 - Chat session pagination and in-thread generation indicator](./0007-chat-pagination.md) - 30-message tail on open, cursor-based scroll-up history, overlap-aware snapshot merge, in-feed generation row. Status: implemented and verified (journal 0008); commit pending.
- [0008 - Chat diff highlighting](./0008-chat-diff-highlighting.md) - vendored Prism 1.30.0 module worker, lazy syntax-highlighted `edit`/`apply_patch`/`write` tool blocks, server diff caps, CSS/theme, unit + browser QA, record and deploy. Status: implemented, verified, deployed (journal 0010).
- [0009 - Agent runtime isolation and per-app toolchains](./0009-agent-runtime.md) - staged B0/B1/B2 runtime split, layered agent images, per-app containers, full Dockerfile app images, runtime build status, deploy and rollback. Status: plan review passed; B0 implementation in progress.
- [0010 - Git credentials](./0010-git-credentials.md) - per-app SSH/HTTPS credentials in hierarchical settings, encrypted secret store, materialization into the agent HOME, read-only workbench mount, draft Test connection, removal of the legacy env/secret mechanism. Status: implemented, verified, and deployed as `sha-e2d89a2` (journal 0012).
- [0011 - SSH host access](./0011-ssh-host-access.md) - global operator-defined SSH hosts, per-app grants, idle-based approvals in chat, coordinator-side exec/SFTP with a keyless MCP bridge, host-key pinning, audit, rollout. Status: plan review PASS; implemented, verified, and deployed as `sha-b844bc3`.
- [0012 - UX/UI polish](./0012-ux-polish.md) - application-page hierarchy, compact settings rows, xterm terminal, truthful runtime/chat state, migration v10, browser QA. Status: implemented, verified, and deployed as `sha-88faab7` (journal 0013).
- [0013 - Project and application deletion](./0013-project-and-application-deletion.md) - full deletion of apps/projects: durable markers, runtime/network/image cleanup, app state and manifest removal, handoff/event retention, guarded source deletion, HTTP/UI, tests. Status: implemented and verified (journal 0015); deployment pending.
- [0014 - Context usage, manual compaction, and auto-compaction](./0014-context-compaction.md) - server-side per-session context accounting, provider limits, manual compaction, threshold auto-compaction, chat meter and settings. Status: implemented, verified, and deployed as `sha-50acf4f` (journal 0017).
- [0015 - Managed agent skills](./0015-agent-skills.md) - global/project/application skill registry, per-instance materialization into `opencode`'s config skill root, restart semantics, deletion, human-only API, and scope-aware Web UI. Status: implemented, verified, and deployed as `sha-33523f1` (journal 0018).
- [0016 - Deployment safety and release identity](./0016-deployment-safety.md) - deployment lock + quiescence handshake, schema guard, readiness/version, async restart, MCP-token reconciliation, manager-owned image rollback, CI-gated publish, full-SHA/revision identity, and independent image tags. Status: implemented, verified, and pushed; host deployment deferred (journal 0019).
- [0017 - Skill bundles and the skill workspace](./0017-skill-bundles.md) - `references/*.md` bundles, structured frontmatter metadata, a dedicated side-by-side source/preview workspace, inventory-only list pages, and backward-compatible materialization. Status: implemented and verified (journal 0020); deployment pending.
- [0018 - Hanse master agent](./0018-hanse-master.md) - reserved master application, read-only app directory, allowlisted MCP tools for projects/apps/settings/restarts, confined workspace files, shared provisioning, hidden operator surface, and deletion guards. Status: implemented and verified (journal 0021).
- [0019 - Master-authored skills](./0019-master-skill-creation.md) - create-only master skill bundles at global/project/app scope, service-reused validation, global confirmation, target and deletion guards, atomic audit, content-free results, and explicit restart reporting. Status: implemented and verified (journal 0022).
- [0020 - Full master skill management](./0020-master-skill-management.md) - master list/read/update/enable-disable/override tools, global and replacement confirmations, read-only reserved/deleting targets, atomic audit, content-free mutations, and manual deletion/revert/rename. Status: implemented and verified (journal 0023).
- [0021 - opencode slash commands](./0021-slash-commands.md) - one merged opencode/Hanse command palette, detached execution behind a human-only JSON/same-origin contract, shell-block confirmation, six actions, and a probe-gated v1/v2/Hanse-only version decision. Status: implemented and verified (journal 0025); commit pending.
- [0022 - App-agent skill authoring](./0022-app-skill-authoring.md) - app-scope create/list/get/update/enable/override tools on the app MCP surface, token-bound targets, by-id authorization, content-free audit, manual restart, and accepted self-modification risk. Status: implemented and verified (journal 0024); all five gates pass; committed.
- [0023 - App previews (demo)](./0023-app-previews.md) - path-based preview proxy for an app's in-container HTTP service, app-scoped ephemeral previews opened over MCP, tool-card and context-rail actions, runner-only target resolution, hardened HTTP/WS stream and header handling, and an accepted same-origin risk. Status: plan review PASS (`momus`); implemented; automated verification passed; local runner-backed smoke passed (journal 0026); deployment Vite/Next smoke pending; no commit yet.
- [0024 - Add-app clone with project git credentials](./0024-add-app-git-credentials.md) - clone on add-app with the target project's global+project SSH/HTTPS credential, ephemeral managed credential directory, minimal child environment, sanitized failures, cleanup and startup sweep, master capability record, tests and docs. Status: implemented, verified, and deployed as `sha-9086feb` (journal 0027).
- [0025 - Mobile chat polish and turn control](./0025-chat-mobile-polish.md) - touch composer focus/viewport and coarse Enter, human-only abort/Stop, queue-state guarding, policy diagnostic filtering, plan visibility, smooth autoscroll, reasoning type/timer, and the elapsed seed. Status: implemented; automated gates green; stage committed as `5a0a121`; background stream recovery follow-up in journal 0030; browser QA blocked by host Chromium libs (journal 0029); device QA pending.
- [0026 - Chat attachments and message drafts](./0026-attachments-and-drafts.md) - stage A drafts/eager sessions/text-only pending recovery, stage B file-only attachments/storage/quota/cards, stage C inline media/capability gating/projected history/SSE, extension update, tests and rollout. Design approved (oracle round 16); plan review PASS (momus round 3); Stage A implemented/verified (2106 tests + browser QA PASS); Stage B implemented/verified (2161 tests; browser QA 7/7, 88 assertions; security findings fixed); Stage C inline media/projection/stream budgets/extension implemented/verified (2198 tests; browser QA 12/12, 134 assertions); all three stages complete.
- [0027 - Chat session tree](./0027-chat-session-tree.md) - client-side grouping of opencode subagent sessions by `parentID`, disclosure chevrons, multi-level nesting, active-ancestor expansion, search/ancestor filtering, parent wait aggregation, subtree delete with server-side session-state cleanup, and a deferred realtime follow-up. Design approved (oracle round 3); plan review PASS (momus); implemented and verified (journal 0032); committed.
- [0028 - Agent image validity](./0028-agent-image-validity.md) - per-app agent image identity by Docker image ID, base tracking by manifest digest (`agent-base` vs `agent-default`), migration 18, durable build adoption, restart/rollback preflight, chat warnings and not-ready build-and-start card, shared image state, runner inspect/identity, `HANSE_AGENT_BASE_IMAGE`, docs and QA. Status: plan review PASS (`momus`); implementation complete (Phases A-F); all code gates pass (tests with `HANSE_CREDENTIALS_DIR` unset); browser QA PASS (6 scenarios, 32 screenshots, 0 console/page errors); live smoke pending; design owner-accepted after 12 rounds without an Oracle PASS (owner override).
- [0029 - Global custom model providers](./0029-custom-model-providers.md) - a global
  OpenAI-compatible provider registry projected into `OPENCODE_CONFIG_CONTENT.provider`, encrypted
  provider keys, restart hashing, the settings API/UI, and an in-use delete guard. Status: design
  approved (oracle round 2 PASS; momus round 2 PASS); implemented and verified (journal 0035).
- [0030 - Agent process protection](./0030-agent-process-protection.md) - persistent safe-test instruction, narrow bash self-kill denies with `/agent` verification, runtime-epoch stop detection, persisted chat notices, subagent-to-parent signals, recency-guarded top-level session auto-resume, non-starting chat read paths, tests and browser QA. Status: deployed (journal 0037; commit `25e5c81`).
- [0031 - Incremental SPA migration](./0031-spa-migration.md) - a route-by-route strangler to a
  Vue 3 client, server-rendered chrome with a client-owned `<main>`, a shared route manifest,
  cookie-only page props, `X-Hanse-Client` mutation branches, deterministic E2E fixtures, per-route
  rollback, and stages 0-8 with a chat/terminal decision gate. Status: Phase 0 complete
  (journal 0038); Phase 1A complete (2026-10-28; gates green, no route cut over); Phase 1B complete
  (2026-10-28; `/projects` cut over, all gates green); Phase 2A complete (2026-10-29); Phase 2B
  complete (2026-10-29; `/` cut over); Phase 2C complete (2026-10-29; `/projects/:id` cut over,
  Phase 2 complete - `/`, `/projects`, and `/projects/:id` are SPA; app detail stays legacy);
  Phase 3B complete (2026-10-29; `/handoffs` cut over, Phase 3 complete - `/`, `/projects`,
  `/projects/:id`, and `/handoffs` are SPA); Phase 4B complete (2026-10-29; `/ssh` cut over,
  Phase 4 complete - `/`, `/projects`, `/projects/:id`, `/handoffs`, and `/ssh` are SPA; settings,
  skills, app detail, chat, and terminal stay legacy); Phase 5B complete (2026-10-29; the three
  settings scopes cut over, Phase 5 complete - `/`, `/projects`, `/projects/:id`, `/handoffs`,
  `/ssh`, and settings are SPA); Phase 6B complete (2026-10-29; the five skills routes cut over,
  Phase 6 complete - skills are SPA); Phase 7A complete (2026-10-29; the read-only
  application-detail SPA shell and restart are previewable with `HANSE_UI_SPA_ROUTES=app`, while the
  registry keeps `app` legacy); Phase 7B complete (2026-10-29; the application git workbench
  status/refresh, fetch/update/push/commit-all/branch-switch flow, and remotes are ported while
  `app` stays legacy); Phase 7C complete (2026-10-29; image build/rollback/check/logs/poll,
  app-scoped SSH allowlist/grant/revoke/approve/reject/audit, and exact-name deletion are ported;
  `app` is `spa: true`, so every page route except chat and terminal is SPA). Gate D1 (chat/
  terminal decision) and Phase 8 (cleanup) remain.
  Gate D1 default: keep chat/terminal legacy; Phase 8 cleanup deferred until a rollback soak.
- [0032 - Chat and terminal SPA migration](./0032-chat-terminal-migration.md) - migrates `/chat`
  and `/terminal` to the Vue SPA in ten stages: deterministic opencode/runner harness and event
  inventory, workspace shell/boot route set/props, terminal port and cutover, copy-first chat feed
  store and event reducer, vertical chat slices (read-only, composer/send/queue, feed rendering,
  prompts/context, attachments/commands), full chat cutover, deployment-host operator verification,
  and post-verification legacy cleanup with `legacyRetired` and image rollback. Status: complete
  (Stages 0-7C implemented; renderers/diffs/scroll, composer/drafts/send, prompts/permissions/SSH
  approvals, context rail, attachments/commands/app menu, session tree/history, the Stage 7C parity
  audit, and the chat cutover); Stage 8 operator sign-off received; Stage 9 deleted both legacy
  renderers/clients and retired all runtime rollback flags for `/chat` and `/terminal`. Their only
  rollback is image rollback with the mandatory UI-build check.
- [0033 - Chat image display and agent-sent images](./0033-chat-image-display.md) - Phase A renders
  every chat image large in a single column with a native-dialog lightbox; Phase B adds an explicit
  `show_image` MCP tool, durable per-app agent media, live/history synthetic file-part projection,
  nested tool-attachment base64 stripping, a human-only download route, cleanup/quota, and the
  compact tool card. Status: design PASS (`oracle` round 6); plan PASS (`momus` round 2);
  implemented and verified (journal 0040); one pre-existing jsdom suite failure remains.
- [0034 - Stage-1 handoff threads](./0034-handoff-threads.md) - explicit agent-originated thread mode on `request_sibling_change`, one header plus an ordered `handoff_messages` log, `send_handoff_message`, thread `deliver_handoff` with `reply_to`, observed binding, per-thread/per-destination dispatch with no retry, idle TTL/message cap/operator cancel, quotas/attempt events, public allowlist, and the agent-token gate. Status: design approved (`oracle` PASS); plan PASS (`momus`); implemented and verified (journal 0041); commit `<commit-hash>`.
- [0035 - Thread chat rendering and the agent-to-agent question ban](./0035-thread-chat-rendering.md) - additive thread chat projection and body extraction, the `HandoffCard` thread variant and styles, the target-session question auto-reject with source-first/v1-v2/dedupe/fail-open behavior, SSE and prompts visibility filtering, the target-only prompt line, and the deterministic `/chat` E2E thread card. Status: design approved (`oracle` PASS); plan PASS (`momus`); implemented and verified (journal 0042); commit `<commit-hash>`.
- [0036 - Agent process lifecycle and status tracking](./0036-agent-process-status.md) - durable `instances.process_*` state and `agent_run_events` history (migration v23), one locked process writer with launch/reconnect/restart/reconciler semantics, human-only `/runtime` and `/process` reads plus an always-on process SSE, and distinct starting/stopping/error surfaces in chat, the application page, and the overview. Status: design `oracle` round 3 PASS; plan `momus` round 2 OKAY; implemented and verified (journal 0043); all seven verification gates pass, including the full E2E matrix (223 passed, 6 skipped).
- [0037 - External skill sources](./0037-external-skill-sources.md) - a global operator-managed source registry, a `skills-hub` HTTP manifest adapter, a content-addressed cache with immutable snapshots, composite local-wins resolution, per-app materialization, arbitrary per-skill files, launch capture, and restart semantics. Status: approved - design `oracle` round 6 PASS; plan `momus` round 3 PASS; implemented (backend/API; source UI, external inventory drawer, and arbitrary-file text editor deferred, journal 0044).
- [0038 - Truthful chat turn state](./0038-chat-turn-state.md) - a server-computed turn snapshot and a read-only `GET .../turn` route, a status-driven generation row with `Ready · N queued`, the queue modal replacing the strip, the retired client queue-promotion block, and e2e/browser-QA coverage. Status: design `oracle` Round 2 PASS WITH FIXES (findings folded); plan `momus` OKAY (R1-R10 folded); implemented and verified (journal 0045).
- [0039 - Chat notice grouping](./0039-chat-notice-grouping.md) - a pure projection that groups contiguous notice dividers by cause, a detailed collapsed caption (  notice/subagent/restart counts, kind breakdown, time range), singleton preservation, and leading-notice hiding while an older message chunk is unloaded. Status: design review cleared; plan `momus` OKAY; implemented and verified (journal 0047).
- [0040 - Client-owned application chrome](./0040-client-owned-chrome.md) - remove `GET /api/ui/chrome` and the server-rendered chrome fragments, make `ChromeData` data-only, add the static SPA shell and Vue sidebar/breadcrumb/theme/drawer, add `usePageChrome`, replace the chat/terminal probe with `/api/ui/auth`, and gate the hard cutover with `X-Hanse-UI-Version`. Status: design approved (`oracle` round 7 PASS; §10 amendment PASS); plan `momus` PASS; implemented and verified (journal 0048).
- [0041 - Telegram notifications](./0041-telegram-notifications.md) - a coordinator-side notifier for turn completion (no running subagents, no in-flight handoff reply), interactive prompts, SSH and handoff approvals, and agent interruption; full-answer rich messages, a durable per-chunk outbox, hierarchical settings with encrypted bot token/proxy, a configurable public base URL, and session links. Status: design `oracle` round 6 PASS WITH FIXES (findings folded); plan `momus` OKAY WITH FIXES (findings folded); implemented and verified (journal 0050); commit `<commit-hash>`.
- [0042 - Zero SSR](./0042-zero-ssr.md) - remove the last server-rendered page/chrome path: JS-required login, Vue 404 for unknown/missing resources, self-contained static 500/503, Vue chat-no-apps, and deletion of `app.js`/`app-content.js` plus the `HANSE_UI_LEGACY`/`?legacy=1`/`HANSE_UI_SPA_ROUTES` rollback machinery. Status: design approved (`oracle` round 2 PASS WITH FIXES, findings folded); plan `momus` OKAY; implemented; targeted and UI gates green, full repository gate blocked by unrelated concurrent notification-stage changes (journal 0049).
- [0043 - Idle agent maintenance](./0043-idle-agent-maintenance.md) - a durable per-app activity
  clock, auto-stop after two days, conditional auto-update after three hours (unchanged launch
  fingerprint and pinned image only), scheduled default/base image auto-pull with a runner disk
  guard, an active-terminal veto, migration v27, and a **Rebuild only** chat action. Status: design
  approved (`oracle` round 6 PASS WITH FIXES); plan `momus` OKAY; implemented and verified
  (journal 0051).
- [0044 - Cross-project handoffs](./0044-cross-project-handoffs.md) - source-owned outbound grants in a separate `handoff_grants` table (default-deny, `auto/auto` default), optional `to_project` admission, `remoteApps` discovery, one-shot/thread coverage with no reverse reply grant, builtin/master exclusion, insert-only snapshot semantics, read-only inbound visibility, public/human projection split, deletion/audit, migration v28, and the grant card / cross-filter UI. Status: design `oracle` PASS WITH FIXES (findings folded); plan `momus` OKAY WITH FIXES (findings folded); implemented and verified (journal 0052).
- [0045 - Session list live agent status](./0045-session-list-status.md) - an additive coarse per-session `status` (`idle | busy | retry`) in `GET /sessions`, a tolerant bounded status read, seed-if-absent plus reconnect refresh, `/turn` reconciliation for the active row, and a rail `Working`/`Retrying` indicator overridden by the waiting badge. Status: design `oracle` PASS WITH FIXES (findings folded); plan `momus` OKAY WITH FIXES (findings folded); implemented and verified (journal 0053).
- [0046 - Inline prompt media pass-through](./0046-inline-prompt-media.md) - an image `file` part from a tool-created user turn (subagent prompt) renders as an attachment card and is served on demand from the persisted message part through a human-only same-origin route; no store copy, quota, async projector,   or start-on-view, and an honest fallback for everything that does not qualify. Status: design review PASS WITH FIXES; plan `momus` OKAY WITH FIXES (findings folded); implemented and verified (journal 0055).
- [0047 - Skill sources UI](./0047-skill-sources-ui.md) - the external-source UI integrated into the two-pane settings console: a `sources` rail section and `#settings-sources` pane, global-only guard, source manager/drawers, external read-only inventory rows/filter, bounded snapshot-consistent previews, and backend truth fixes. Status: design `oracle` PASS; plan `momus` OKAY; implemented and verified (journal 0060).
- [0048 - Per-application memory limits and container memory metrics](./0048-app-memory-limits-and-metrics.md) - a hierarchical `runtime.memory_mb` setting (global/project/app, env default), 30-second container memory sampling with 72-hour retention, a 6/24/72-hour bucketed API and Memory card, and a distinct `oom_killed` process event driven by Docker events. Status: design `oracle` PASS (2026-11-16); plan `momus` review 3 OKAY; implemented and verified, final gates/E2E/visual QA passed (journal 0062).
- [0049 - Skills inventory redesign](./0049-skills-inventory-redesign.md) - the B2 card/list library grouped by definition scope, server-derived attention band and `filter=attention`, live search and persisted density, the shared target selector with `GET /api/ui/targets`, the read-only managed preview drawer, content-free workspace files, and the fileCount/attention server fixes. Status: design `oracle` PASS WITH FIXES; plan `momus` OKAY WITH FIXES; implemented and verified (journal 0063); Stage B selector rollout is a separate follow-up.
- [0050 - Mermaid sandboxed renderer](./0050-mermaid-sandbox.md) - one hidden sandboxed iframe renders full Mermaid syntax and posts the SVG back; the parent shows an inert `data:image/svg+xml` image, the frame is an opaque-origin hashed inline IIFE with a strict CSP, and the source guards are removed. Status: design `oracle` PASS WITH FIXES; plan `momus` OKAY WITH FIXES; implemented and verified (journal 0064).
- [0051 - Chat transcript windowing and lazy detail bodies](./0051-chat-transcript-windowing.md) - lazy-mount collapsed work-group/tool/reasoning/file bodies with remembered open state, and a measured-height transcript window with two viewport heights of overscan, gap-aware spacers, DOM-first key anchors, bounded focus keep-alive, and structural activation after the initial restore. Status: design `oracle` round 2 PASS WITH FIXES (findings folded); plan `momus` OKAY WITH FIXES (findings folded); implemented and verified (journal 0064); not deployed.
- [0064 - Application page sections redesign](./0064-application-page-redesign.md) - the normal app page becomes a compact header/ribbon plus `Workspace`/`Agent`/`Access` Sections, a Stream process-activity timeline, a summary-only Git card with staged+untracked commit semantics and `runner_outdated`, the Access dashboard with bounded SSH audit and quick allowlist edits, Image details with a bounded Dockerfile reader, additive process `attemptCount`, and responsive/i18n/E2E coverage. Status: design `oracle` PASS round 3; plan `momus` PASS; implemented and verified (journal 0078).
