# Plan 0066 - Local OpenCode instances and harness-capable chat targets

Status: **implemented and verified** (journal 0080), 2026-12-27; plan review OKAY WITH FIXES
(`momus`; findings 1-10 folded into this revision).
Design: [`docs/design/0061-local-opencode-instances.md`](../design/0061-local-opencode-instances.md)
(design review `oracle` PASS WITH FIXES; findings 1-15 folded). Owner decisions:
[`docs/open-questions.md`](../open-questions.md) stage `0061-local-opencode-instances` (none open).

## Project profile binding

| Binding | Value |
| --- | --- |
| Stage | `0061-local-opencode-instances` (plan 0066) |
| Design reviewer | `oracle` - PASS WITH FIXES; findings 1-15 folded into the design |
| Plan reviewer | `momus` - OKAY WITH FIXES; findings 1-10 folded (see Plan review) |
| Design doc | `docs/design/0061-local-opencode-instances.md` |
| Design index | `docs/design/README.md` |
| Plan doc | `docs/plans/0066-local-opencode-instances.md` |
| Plan index | `docs/plans/README.md` |
| Journal | `docs/journal/0080-local-opencode-instances.md` + `docs/journal/README.md` |
| Open questions | `docs/open-questions.md` (stage 0061 closed) |
| Language | English (docs, code, comments) |
| Verification | `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e`, `npm run check:i18n`, `npm test`, `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e` |
| Commit policy | One coherent stage commit of only this stage's files, authorized by the owner's full-cycle instruction; no push and no deployment |
| Working tree | Preserve unrelated concurrent changes; do not commit or revert files outside this stage |

## Owner decisions (closed)

From `docs/open-questions.md` stage `0061-local-opencode-instances`: reuse existing chat UI and
all renderers; show/use all sessions (not only busy) with active status and subagent grouping;
allow prompt send, manual question/permission answers, abort, and session creation, but no
auto-approval or session deletion; global plugin connects all projects and auto-registers without
approval; separate per-machine plugin token class with named revokeable tokens; trusted-LAN
outbound plugin connection, no internet tunnel; no handoffs or local history copy, local targets
not managed apps; OpenCode 1.18-1.19 only; base chat is mandatory and other features are declared
by capabilities (Codex/Claude later); full cycle authorized; no push/deploy.

## Goal, non-goals, invariants

Goal: implement an OpenCode 1.18-1.19 local plugin that connects over LAN to the coordinator,
registers per-project targets with a plugin token, and exposes a Local chat section reusing the
existing chat UI and renderers. The coordinator gains a target descriptor, a capability manifest
contract, a canonical adapter boundary, and a local-target API/SSE/WS implementation. Managed app
chat stays on its existing path and behavior.

Non-goals: Codex/Claude adapters; rewriting managed app chat onto the target API; handoffs,
previews, SSH approvals, attachments/uploads, commands, compaction/context meter, OMO cards,
master, previews, auto-start/stop/update, history mirroring, overview/notifications/Telegram;
internet relay/TLS/VPN/mDNS; token management UI (CLI only); deleting local sessions.

Invariants:

- I1: Local targets never create project/app/instance rows in managed-app tables; history is
  never persisted in hanse (only token/target/capability metadata and text drafts).
- I2: Plugin tokens are stored only as SHA-256 hashes; grant only `/api/local/link` and
  `/api/local/plugin.js`; never accepted by UI/app/operator/agent routes; revoke is transactional
  and idempotent and closes every peer for the token.
- I3: `/api/apps/*` and `/chat` managed behavior, routes, and tests are unchanged.
- I4: Capability ids are the exact ids in `src/shared/chat-contract.ts`; server checks
  capabilities, UI uses `supports()`; local requests never call unsupported routes/sidecars.
- I5: Local OpenCode raw types/projectors stay inside the OpenCode adapter; canonical
  contract/DTOs/events are harness-neutral and live in `src/shared/chat-contract.ts`.
- I6: The local route remains the lazy `ChatPage` chunk; no static import of ChatPage/vendor code
  in the entry, no SFC `<style>`, no hardcoded user-facing copy.
- I7: Plugin link is outbound WebSocket with hello-token auth, connection epochs, bounded frames
  (8 MiB total across fragments), bounded RPC/event queues, heartbeat, and drain/1012 lifecycle.
- I8: Only supported versions (OpenCode 1.18.x-1.19.x) register; version comes from authenticated
  local `GET /global/health`; unsupported/unhealthy plugin hello closes without registering.
- I9: All new rendered routes and UI strings pass `check:ui`, `check:i18n`, and E2E; all new
  secret/network-sensitive docs use placeholders (no real LAN addresses/tokens).

## Contract freeze (implement exactly; rename only with a plan deviation)

Files and exported seam:

- `src/shared/chat-contract.ts` (new, pure/no Node imports):
  - `CHAT_CONTRACT_VERSION = 1`
  - `ChatCapabilityId` union exactly as design §4.2 (includes `context.todo`, `target.notices`)
  - `ChatCapabilities` (`Partial<Record<ChatCapabilityId, boolean>> & Record<string, boolean |
    undefined>`), `supports(capabilities, id)`
  - `ChatTargetDescriptor` (`id`, `kind:"local"`, `harness`, `label`, `machine`, `project?`,
    `contractVersion`, `capabilities`, `online`, timestamps)
  - canonical wire types consumed by the local adapter/API: session summary/status, message
    record/part, event, prompt request/result, turn snapshot (structural; no OpenCode imports)
- `src/local/capabilities.ts`: `OPENCODE_V1_RANGE` (1.18-1.19), `opencodeCapabilities(version)`
  returns the local OpenCode manifest (design §4.2/§4.8), `isSupportedOpencodeVersion`.
- `src/local/tokens.ts`: `hashPluginToken`, `createPluginToken(db,name)` -> `{id,name,token}`,
  `listPluginTokens(db)`, `revokePluginToken(db,nameOrId)` (transaction, cascade target/draft
  delete), `verifyPluginToken(db,token)` -> `{id,name}` (hash lookup, revoked null). The running
  service separately revalidates token `revoked_at`/target existence from the DB on inbound frames
  and a bounded interval so CLI revocation reaches live peers across processes.
- `src/local/protocol.ts`: protocol version 1, WS frame message unions (`hello`, `welcome`,
  `request`, `response`, `event`, `events.dropped`, `ping`, `pong`), size/limit constants, close
  code/reason mapping, safe JSON parsing/validation, `hello` validation.
- `src/local/adapter.ts` + `src/local/opencode-adapter.ts`: `LocalHarnessAdapter` interface from
  design §4.7, `openCodeLocalAdapter(transport, hello)` factory, canonical projections using
  private `EventProjector` + existing `normalizeQuestionList`/`normalizePermissionList`/
  `deriveTurn`/`stripDataUrlParts`/`boundPart`; RPC method mapping from design §4.4.
- `src/local/service.ts`: `LocalInstanceService` (`acceptLink(request,socket,head)`, target
  snapshot/list, operations for `/api/local/*`, draft operations, `dispose`, startup offline
  marking, revoke-close hooks, SSE subscription/fanout, RPC timeout/epoch handling).
- `src/local/http.ts`: local routes/handlers from design §4.6 (`/api/local/targets...`,
  `/api/local/plugin.js`, `/api/ui/local`, `/local` page dispatch hooks as needed).
- `src/http/props/local.ts`: local page-props builder (`ChatProps`-compatible + `target`,
  target-selector groups, safe empty app/links/runtime etc.).
- `src/local-plugin/hanse.ts`: single default-export ESM plugin function; no helper exports;
  config/env (`url`, `token`, optional `label`; `HANSE_PLUGIN_URL`/`HANSE_PLUGIN_TOKEN`); reads
  `/global/health`; raw HTTP helper with Basic auth + `x-opencode-directory` + `?directory=`;
  RPC methods; event hook; bounded outbox; reconnect/backoff; dispose. Built by root tsc to
  `dist/local-plugin/hanse.js`.

Routes/commands (frozen):

- CLI: `hanse plugin-token create --name <machine>`, `plugin-token list`,
  `plugin-token revoke --name <machine>`.
- Plugin WS: `GET /api/local/link` (Upgrade; hello token auth; drain/1012).
- Plugin artifact: `GET /api/local/plugin.js` (plugin-token bearer or human cookie; 503
  `plugin_artifact_unavailable` if missing; path configurable for tests).
- UI/page: `/local?target=<id>&session=<sid>`, `/api/ui/local?target=<id>`,
  `GET /api/local/targets`.
- Target API under `/api/local/targets/:id`: `sessions` GET/POST, `sessions/:sid/messages`
  GET/POST, `sessions/:sid/turn` GET, `sessions/:sid/abort` POST, `sessions/:sid/draft` GET/PUT,
  `sessions/:sid/touch` POST, `sessions/:sid/delete-if-empty` POST (`{deleted:false}`), `prompts`
  GET, `questions/:req/reply|reject` POST, `permissions/:req/reply` POST, `events` GET SSE.
- Static absent routes (404 for local): session DELETE, pending send routes, attachments, commands,
  context/compact, todo, saved permissions, previews, image, process/runtime, SSH approvals,
  handoffs.
- Error codes from design §4.6 (including `target_not_found`, `target_offline`,
  `unsupported_capability`, `plugin_timeout`, `invalid_local_session`, `session_not_found`,
  `invalid_limit`, `cursor_requires_limit`, `invalid_cursor`, `messages_too_large`,
  `invalid_answers`, `draft_too_large`, `plugin_artifact_unavailable`).

Do not rename these seams during implementation; report any forced deviation before editing the
contract.

## Phase A - Shared contract, migration v34, token CLI

Files: `src/shared/chat-contract.ts` (new), `src/opencode/events.ts`/`prompts.ts` type aliases as
needed (keep existing exports compatible), `src/local/tokens.ts` (new), `src/local/capabilities.ts`
(new), `src/store/migrations.ts` (v34), `src/cli/cli.ts`, `src/cli/commands.ts` (or new
`src/cli/plugin-tokens.ts`), `Dockerfile` (`org.hanse.schema.max` 34), docs schema references
(`docs/deployment.md`, `docs/current-state.md`), tests:
`test/chat-contract.test.ts` (new), `test/local-tokens.test.ts` (new),
`test/migrations.test.ts`, `test/deploy-http.test.ts`, `test/http.test.ts`,
`test/migrate-cli.test.ts`, `test/cli.test.ts`/`test/commands.test.ts`,
`test/store.test.ts`, `test/memory-store.test.ts`, `test/settings-store.test.ts` as applicable.

Steps:

1. Define `src/shared/chat-contract.ts` with the frozen capability/descriptor/canonical types;
   keep it browser-safe (no `node:*`, no imports from `src/opencode`, `src/http`, `ui/`); add
   `supports()`. Make existing `src/opencode`/UI type files re-export aliases only where needed;
   no behavior change to managed app code.
2. Add migration v34 with `local_plugin_tokens`, `local_targets`, `local_drafts` per design §4.5
   (CHECKs for non-empty/capped names, 64-hex token hash, online 0/1; unique partial active-name
   index; `(token_id, online)` index; FK cascades; ISO timestamps). Add v34 fresh/upgrade schema
   tests and update all hardcoded schema-version fixtures from 33 to 34, including
   `test/store.test.ts` (version list), `test/memory-store.test.ts` and
   `test/settings-store.test.ts` (`toBe(33)`), and `test/commands.test.ts` (future-version fixture
   34 expecting `"33"` becomes 35/`"34"`). Grep for the old schema version/max before finishing.
3. Implement `src/local/tokens.ts` with `randomBytes(32).toString("base64url")` generation,
   SHA-256 hash storage/lookup, list metadata only, transactional revoke (soft `revoked_at` +
   target/draft cascade), idempotent revoke, duplicate active name error, and verify with
   `revoked_at IS NULL`.
4. Add `src/local/capabilities.ts` with supported OpenCode range 1.18.x-1.19.x and the exact
   OpenCode manifest; reject unsupported versions.
5. Add CLI `plugin-token` dispatch/usage/help and actions (`create --name`, `list`,
   `revoke --name`) opening `coordinatorDbPath(ctx.stateHome)`, running migrations, printing
   plaintext token only on create, exiting cleanly with errors to stderr and DB closed in
   `finally`.
6. Update `Dockerfile` schema maximum and docs schema version references; add/adjust tests.

Acceptance: migration fresh + v33->v34 upgrade passes; token hash/lifecycle/CLI tests pass; no
plaintext token in DB/list/log; contract module has no Node/OpenCode imports; schema-version
fixtures all expect 34. Verification:
`npx vitest run test/chat-contract.test.ts test/local-tokens.test.ts test/migrations.test.ts test/migrate-cli.test.ts test/cli.test.ts`, `npm run typecheck`.

## Phase B - Local protocol, WS link, service, adapter, plugin, backend API

Files: `src/local/protocol.ts`, `src/local/adapter.ts`, `src/local/opencode-adapter.ts`,
`src/local/service.ts`, `src/local/http.ts`, `src/local-plugin/hanse.ts` (all new),
`src/runner/ws.ts` (parameterized max + fragment cap/binary option; defaults unchanged),
`src/http/server.ts`, `src/http/handler.ts` (`HttpDeps.local?`), `src/http/deploy.ts`
(long-lived path), `src/http/props/local.ts`, `src/http/spa.ts` (`/api/ui/local` + route/page
dispatch hooks; may be completed with Phase C route registration), `src/cli/commands.ts` serve
wiring. Tests: `test/local-protocol.test.ts`, `test/local-service.test.ts`,
`test/local-api.test.ts`, `test/local-adapter.test.ts`, `test/local-plugin.test.ts`,
`test/runner-ws-fragment.test.ts` (new; extend existing `test/runner-exec.test.ts` patterns),
plus any server route/auth tests.

Steps:

1. Parameterize `src/runner/ws.ts` `acceptWebSocket` options for max message size (default
   1 MiB) and total fragmented-message cap; add binary-frame handling/close behavior for local
   link; keep runner behavior/tests unchanged. Add unit tests for fragmentation/oversize/masking.
2. Implement protocol validation/limits from design §4.4: hello 5 s timeout, protocol/harness
   version gate, frame JSON/size validation, close code/reason mapping, heartbeat ping/pong,
   45 s offline timeout, pending unauthenticated upgrade socket cap, 32 in-flight RPC cap,
   30 s read/10 s mutation timeouts, bounded event queue/drop warning.
3. Implement `LocalInstanceService`:
   - accept `/api/local/link` upgrades (in `server.ts` before terminal/preview/IDE fallback;
     drain rejection/live close 1012 + `registerStream`; no managed-agent-token rejection for
     plugin tokens);
   - hello token verification and target upsert by `(token_id, sha256(harness\0project.id\0directory))`
     with connection epoch/peer identity; second connection closes old 4001; old close/error/RPC
     timeout ignored when epoch stale; target online/offline metadata + startup online=0; heartbeat
     and pending RPC failure on close;
   - adapter factory registry (`opencode` only), per-connection adapter/projector, raw event
     ingestion -> canonical `ChatEvent` -> per-target SSE subscribers with envelope seq/streamID
     and heartbeat; events.dropped warning; close SSE on current-peer offline/disconnect; draft
     storage operations; token revoke closes all peers/deletes targets and the running service
     rechecks token `revoked_at`/target existence on inbound frames and on a 5 s tick so a CLI
     revocation in another process closes live peers; bounded per-target subscriber cap;
     dispose/shutdown; structured log hooks for link open/close/reject, target online/offline,
     RPC timeout and unsupported capability without secrets;
   - RPC transport with correlation map/timeouts; plugin version health/hello validated;
   - capability checks and error mapping.
4. Implement `OpenCodeLocalAdapter` with private `EventProjector` and canonical projection:
   sessions/statuses, messages page (`limit`/`before`/cursor, `stripDataUrlParts`, bounded parts,
   response cap), turn via `deriveTurn`, prompts via v1 normalizers, message send `messageID`/
   `promptAsync`, abort, question/permission reply/reject; no OpenCode imports in core/UI except
   this adapter module.
5. Implement local HTTP handlers from design §4.6 with exact response shapes, validation/parity
   errors, auth (human only for UI/target APIs, plugin token only for link/plugin file), same-origin
   + UI-version checks, 256 KiB body limit for local messages/drafts, `no-store`, static absent
   routes (404), capability-gated 409, `/api/local/plugin.js` artifact path/default 503, local SSE
   in long-lived path list + `registerSseDrain`/drain. Freeze the local send response/outcome
   contract: success `202 {accepted:true, messageID, userMessageID, sessionID}` (same id both
   fields) for both `async=1` and `async=0`; pre-dispatch errors (`session_not_found` 404,
   `target_offline` 503, `unsupported_capability` 409, pre-dispatch `plugin_timeout`/
   `local_request_failed` 502) carry `outcome:"not_sent"`; dispatch/acceptance-unconfirmed failures
   return `502 {error, code:"plugin_timeout"|"local_request_failed", outcome:"unknown", messageID,
   sessionID}` so the composer keeps unknown-delivery recovery. Add local page-props builder
   (`src/http/props/local.ts`) producing target descriptor + selector groups + safe `ChatProps`-
   compatible fields; `/api/ui/local` cookie-only/UI-version response; route-manifest/page dispatch
   hooks as needed. Add `HttpDeps.local` and wire service in `serveCommand` with dispose on
   shutdown.
6. Implement `src/local-plugin/hanse.ts` as a single default-export module (no relative imports,
   no helper exports): config options/env; `/global/health` version read; raw local HTTP helper
   with Basic auth (`OPENCODE_SERVER_PASSWORD`/`OPENCODE_SERVER_USERNAME`) and
   `x-opencode-directory`/`?directory=`; SDK client methods for sessions/status/create/
   promptAsync/abort; raw v1 question/permission/messages pagination; `event` hook forwarding;
   bounded outbox/backpressure/drop; hello/welcome/RPC handler; WS reconnect backoff; dispose;
   never log token. Compiled by root `tsc` to `dist/local-plugin/hanse.js`.

Acceptance: loopback WS tests cover hello auth/version rejection, duplicate epoch race, heartbeat/
timeout, fragment/oversize/binary caps, RPC/timeout/offline, raw event->SSE envelope, events.dropped
resync signal, drain 1012/SSE drain, token revoke closes all peers (including separate-DB
revocation while the service is live), and per-target subscriber cap; local API tests cover every
route, validation/error codes, send acceptance/outcome contract, capability/404 behavior, auth
boundaries, no managed-app data, and structured log events without secrets; adapter tests cover
1.18/1.19-shaped data, canonical outputs, directory-scoped raw HTTP; plugin tests cover
config/env, health/version, RPC methods, reconnect/dispose, queue; compiled artifact route test.
Verification: targeted vitest for new server/ws/local tests; `npm run typecheck`;
`npx biome check src/local src/local-plugin src/http/server.ts src/runner/ws.ts`.

## Phase C - Local UI route, scope/capability gating, i18n, UI tests

Files: `src/shared/routes.ts`, `ui/router.ts`, `ui/App.vue`, `ui/components/AppSidebar.vue`,
`ui/boot.ts`, `ui/composables/useChrome.ts`, `src/http/spa.ts` (complete `/local` route/page
chrome and dispatch), `src/http/props/chat.ts` (optional target/capabilities extension if needed),
`ui/chat/useChatRouteState.ts`, `ui/chat/send.ts`, `ui/chat/turn-state.ts`,
`ui/chat/session-storage.ts`, `ui/chat/target.ts` (new scope helper if needed),
`ui/stores/chat-session.ts`, `ui/stores/chat-context.ts`, `ui/stores/chat-prompts.ts`,
`ui/chat/feed-store.ts`, `ui/composables/useChatComposer.ts`,
`ui/composables/useAgentProcess.ts`, `ui/composables/useChatStream.ts`,
`ui/pages/ChatPage.vue`, `ui/components/chat/ChatComposer.vue`,
`ui/components/chat/ChatSessionsRail.vue`, `ui/components/chat/ChatSessionNode.vue`,
`ui/components/chat/ChatCommandPalette.vue` (local palette hidden),
`ui/components/chat/ChatContextRail.vue`, `ui/components/chat/ChatSshApprovals.vue` (optional),
`src/shared/i18n/locales/{en,ru}/route.json`,
`src/shared/i18n/locales/{en,ru}/chat.json`,
`src/shared/i18n/locales/{en,ru}/errors.json`.
Tests: update `test/shared-routes.test.ts`, `test/retired-routes.test.ts`,
`test/ui-props-chat.test.ts`, `test/ui-props-auth.test.ts`, `test/ui/router-guard.test.ts`,
`test/ui/boot.test.ts`, `test/ui/app-sidebar-compact.test.ts`,
`test/ui/chat-route-state.test.ts`, `ui/composables/useChrome.test.ts`;
add `test/local-chat-page.test.ts`/extend `test/ui/chat-page.test.ts` and `test/ui/chat-support.ts`.

Steps:

1. Add `local` RouteId/NavId + `/local` definition (`nav:"local"`, route key includes `target`);
   lazy route in `ui/router.ts` pointing to `ChatPage.vue` (keep dynamic ChatPage chunk);
   `meta: { workspace: "chat" }`; update `boot.ts` NavActive/validation, `AppSidebar` nav item
   with `route.local.label`/`data-nav-id="local"`, `useChrome` `ROUTE_LABEL_KEYS`, workspace/focus
   and swipe classification for `/local`, `App.vue` workspace/viewKey includes `local:<target>`,
   route chrome/page props/server dispatch (`/local`, `/api/ui/local`) per design.
2. Add client target/scope abstraction (`ChatTargetScope`/`ChatUrlScope` extension):
   `apiBase`/project query/scope key/capabilities/label; extend `send.ts` URL builders; update
   `useChatRouteState` to handle local `target`/`session` query and target switching; key
   session storage/chat-session bind/composer bind by scope key; update `turn-state` bind/URL; make
   `ChatPage` derive apiBase/chatPath/stream URL/all fetches from scope and use current route name
   for delete/drop URL replacement. Replace every target-scoped Vue Query cache key (chat props,
   sessions, image, turn/other target-keyed caches) with the scope/target key so two local targets
   (which both have empty app/project) cannot share cached data; on target switch/remount reset
   feed/turn/prompts/context/draft state and reconnect/create a new stream (never reuse a URL
   captured for another target).
3. Apply exact capability gating/network matrix from design §4.8 in `ChatPage` and composables:
   hide/skip app identity/selector (replace with local target selector grouped by machine),
   process/runtime/start/restart, image, previews, SSH, handoffs, commands (hide the local command
   palette entirely; do not issue `/commands` requests), context/compact, todo, saved permissions,
   notices sidecar, attachments/pending sends (including attach button in `ChatComposer.vue`),
   session delete (delete controls in `ChatSessionsRail.vue`/`ChatSessionNode.vue`), lazy part-body
   fetch in `ChatPage.loadPartBody` (no `/parts/:partID` request; histories carry bounded bodies),
   master/IDE/settings/terminal/app links; keep all core chat/rendering components reused.
   Provide local empty-target state, offline target state, online/offline prop polling, local
   target selector; pass `stopped=false`/no process props for online local; gate `useAgentProcess`;
   gate ChatPage `onReady`/`onResync`/`workspaceChanged` sidecar calls and `stream.warning`/
   `events.dropped` prompt/status refetch.
4. Add i18n keys in both en/ru route/chat slices (`route.local.label/title`, local empty/offline/
   selector/error strings) and `errors.json` keys for every new local server error code (or an
   explicit existing-key mapping documented in the plan/journal); use `t(...)` everywhere, preserve
   placeholders/plurals.
5. Update route/props/auth tests and add local ChatPage jsdom tests (fetch fake for
   `/api/local/*`, `/api/ui/local`; assert zero `/api/apps/*` or unsupported route requests;
   target switch/reset/stream remount and cache isolation between targets; offline/empty states;
   create/send/abort/prompt flows including unknown-delivery outcome; SSE event
   rendering/queue/renderers; capability-hidden controls including attach/commands/delete; no
   part-body request; storage keys; route query and route-name preservation).

Acceptance: UI typecheck and targeted UI tests pass, `check:i18n` and `check:ui` pass, managed
chat tests remain green. Verification: `npm run typecheck:ui`, `npm run check:i18n`,
`npm run build`, `npm run check:ui`, targeted vitest UI tests.

## Phase D - E2E fixture + full gates + docs/record

Files: `e2e/spa-local.spec.ts` (new), `playwright.config.ts` (add testMatch),
`e2e/support/server.ts`, `e2e/support/local-plugin-peer.ts` (new fake plugin peer using real
`/api/local/link` WS/hello/handshake with seeded plugin token and fixed local sessions/messages/
events), `e2e/support/seed.ts` as needed; deploy contract: `deploy-contract.json` (add `local`
route; bump `contractVersion` to 2), `scripts/deploy-request.mjs` (`CONTRACT_VERSION` 2),
`test/deploy-contract.test.ts`, `test/deploy-request.test.ts`, `docs/releases/README.md`,
new `docs/releases/0.2.0.md` (or next release note with a **Deploy-visible changes** section);
docs: `docs/design/0061-local-opencode-instances.md` (final status),
`docs/plans/0066-local-opencode-instances.md`, `docs/journal/0080-local-opencode-instances.md`
(new), `docs/design/README.md`, `docs/plans/README.md`, `docs/journal/README.md`,
`docs/open-questions.md`, `docs/current-state.md`, `docs/deployment.md`, `README.md`/`DESIGN.md` only
if needed; maybe `docs/decisions/0021-local-opencode-instances.md` (ADR if design record warrants;
decisions are already in design/open-questions, optional).

Steps:

1. E2E fixture: create a plugin token row and a deterministic local peer connecting over real WS to
   `/api/local/link`; serve fixed local sessions/messages/statuses/events/prompts; add control
   hooks for events/offline. Add `e2e/spa-local.spec.ts` registered in playwright config: sign in,
   `/local` route boot/nav/breadcrumb/title, target selector, sessions tree/status, renderers,
   question/permission manual reply, send prompt + streamed update, create session, abort, no app
   requests/controls, offline state, no page errors, and existing `/chat` smoke remains green.
2. Update deployment docs and deploy contract: plugin install (download `/api/local/plugin.js`
   with plugin token or human cookie, save to non-auto-discovered path, global `opencode.json`
   tuple config), per-machine `hanse plugin-token` CLI, LAN/trusted-network warning, OpenCode
   1.18-1.19 support; update current-state with local target contract/capability/limitations and
   schema v34. Add `local` route to `deploy-contract.json`, bump `contractVersion` to 2 in
   `deploy-contract.json` and `scripts/deploy-request.mjs`, update `docs/releases/README.md`
   current-contract text and add the **Deploy-visible changes** section to the next release note;
   update `test/deploy-contract.test.ts`/`test/deploy-request.test.ts` expectations (the route set
   now includes `/local` and contractVersion 2).
3. Verify logging/subscriber-limit evidence from Phase B and run the live OpenCode 1.19.3 plugin
   smoke (separate temp HOME/XDG and free port per repo process rules, not the running application
   instance): health/version, `event` delivery for `question.asked`/`permission.asked`, Basic auth
   raw HTTP, and a prompt/abort round-trip. Record exact evidence and any environment-blocked
   residual; if the smoke cannot run, mark it blocked with reason in the journal rather than
   claiming it passed.
4. Write journal 0080 (context, implementation, decisions/why, artifacts, verification evidence,
   open threads/next steps) and update indexes/open-questions status.
5. Run full verification commands in design §11/process: lint, typecheck, typecheck:ui,
   typecheck:e2e, check:i18n, test, build, check:ui, check:sensitive, test:e2e. Fix any failures
   within scope; record any pre-existing unrelated failures explicitly (do not silently ignore).
6. Commit one coherent stage commit (only this stage's files) per commit policy; leave unrelated
   working-tree changes untouched/uncommitted. Record commit hash in sensible artifacts only if
   process convention requires it; do not push/deploy.

Acceptance: all mandatory gates green (or any pre-existing failure explicitly documented and not
caused by this stage); E2E local spec passes and existing chat/app E2E remains green; docs/indexes/
journal consistent; stage commit contains only stage files.

## Verification commands (full)

```bash
npm run lint
npm run typecheck
npm run typecheck:ui
npm run typecheck:e2e
npm run check:i18n
npm test
npm run build
npm run check:ui
npm run check:sensitive
npm run test:e2e
```

Targeted runs during phases are listed above; the final gate runs the full set. Because
`test:e2e` runs `npm run build` too, ensure the plugin artifact `dist/local-plugin/hanse.js`
exists before E2E fixture plugin serving (build first or let the fixture use its configured path).

## Risks and rollback

- Managed app regression: keep `/api/apps/*` and `/chat` untouched; run targeted existing chat/app
  tests plus full E2E; revert via coherent stage commit/image rollback only.
- UI reuse leakage: capability matrix + no app-only requests test; scope key/remount test for
  target switching and stale SSE prevention.
- Plugin/event incompatibility: health-version gate + 1.18/1.19 fixture data + live 1.19.3 smoke
  (question/permission event delivery and Basic auth) before claiming complete; capability subset
  hides unsupported UI.
- Wire/resource abuse: total frame cap across fragments, binary rejection, bounded queues/RPC,
  pending-socket cap, drain/1012, token hash/revoke.
- Working-tree overlap: only edit files listed per phase; preserve unrelated uncommitted changes;
  stage only stage files for the commit.

## Plan review

`momus` round 1: **OKAY WITH FIXES**; findings folded into the phases above:

1. Deploy-visible `/local` route added to `deploy-contract.json` with contractVersion 2,
   `scripts/deploy-request.mjs`, release-note policy, and tests (Phase D).
2. CLI revocation is cross-process: running service revalidates token/target from DB on inbound
   frames and a 5 s tick, closes live peers, with a separate-DB revocation test (Phase B).
3. Capability-hidden controls require changes in `ChatComposer.vue`,
   `ChatSessionsRail.vue`/`ChatSessionNode.vue`, and `ChatPage.loadPartBody` (no local part-body
   request); added to Phase C files/steps/tests.
4. Target-scoped Vue Query cache keys and state reset for all ChatPage queries (empty app/project
   collision between local targets) added to Phase C.
5. New local server errors covered by en/ru `errors.json` keys/parity (Phase B/C).
6. Extra schema-version fixtures listed (`test/store.test.ts`, `test/memory-store.test.ts`,
   `test/settings-store.test.ts`, `test/commands.test.ts` future fixture) (Phase A).
7. Local send response/status/outcome contract frozen (202 accepted with messageID/userMessageID/
   sessionID; `not_sent` vs `unknown`) in Phase B/C.
8. Missing/incorrect references corrected: removed nonexistent `image-warning-dismiss.ts`, fixed
   `test/ui/chat-route-state.test.ts`/`test/ui/app-sidebar-compact.test.ts`, replaced nonexistent
   `test/ws.test.ts` with new `test/runner-ws-fragment.test.ts`, fixed `registerSseDrain`.
9. Local command palette is hidden (no `/commands` requests) per design matrix (Phase C).
10. Structured logs, per-target subscriber cap, and the live OpenCode 1.19.3 smoke are explicit
    Phase B/D acceptance items (smoke blocked/failed must be recorded honestly in the journal).

Implementation gate is cleared: design review, owner questions, and plan review have passed.
