# Journal 0080 - Local OpenCode instances and harness-capable chat targets

Status: implemented and verified, 2026-12-27. Design:
[`docs/design/0061-local-opencode-instances.md`](../design/0061-local-opencode-instances.md); plan:
[`docs/plans/0066-local-opencode-instances.md`](../plans/0066-local-opencode-instances.md). Owner
request (2026-12-27): connect local OpenCode v1 projects over the LAN to Hanse, show them in a
separate Local section reusing the existing chat UI/renderers, allow prompts/abort/manual
question-permission answers/session creation, use a separate per-machine plugin token, and make
the chat contract capability-declaring for future harnesses (Codex/Claude later). Full cycle
(design, reviews, plan, execution, record, commit) authorized; no push/deploy. English only.

## What shipped

- **Shared chat contract (`src/shared/chat-contract.ts`).** Added `CHAT_CONTRACT_VERSION = 1`, the
  exact capability-id vocabulary and `supports()`, `ChatTargetDescriptor`, canonical
  session/status/message/part/event/prompt/turn DTOs, and browser-safe pure helpers. Existing
  `src/opencode/events.ts`/`prompts.ts` and UI type files re-export aliases so managed chat
  behavior stays unchanged.
- **Migration v34 (`local-opencode-instances`).** Added additive tables `local_plugin_tokens`
  (SHA-256 hash only, unique active name, bounded CHECKs), `local_targets` (unique
  `(token_id, instance_key)` target identity, capability JSON, online/connected/last-seen times),
  and `local_drafts` (text drafts only), with FK cascades and indexes. Dockerfile schema maximum
  and schema-version fixtures updated to 34.
- **Plugin-token CLI.** `hanse plugin-token create --name <machine>` prints the plaintext token
  once; `list` prints metadata only; `revoke --name <machine>` is transactional/idempotent,
  removes the token's targets/drafts, and closes live peers. Tokens are verified by hash and the
  running service revalidates revocation from the DB on inbound frames and every 5 s (cross-process
  CLI revocation).
- **Local protocol and service.** Protocol v1 frames (`hello`, `welcome`, `request`,
  `response`, `event`, `events.dropped`, `ping`, `pong`), hello 5 s timeout, OpenCode
  1.18.x-1.19.x version gate, heartbeat 20 s / offline 45 s, 8 MiB total frame cap across
  fragments, 32 in-flight RPC cap, 30 s read / 10 s mutation timeouts, bounded event queue and
  `events.dropped` warning, explicit close code/reason mapping (4001 duplicate replacement, 1012
  drain, 1009/1002/1003 wire failures), connection epochs, duplicate replacement, startup
  offline marking, per-target SSE subscribers with cap and epoch isolation, and structured
  no-secret logging.
- **OpenCode adapter and local HTTP API.** `LocalHarnessAdapter` + `OpenCodeLocalAdapter` own
  OpenCode raw types and `EventProjector`; canonical projections strip data URLs, bound parts,
  enforce the 8 MiB projected response cap, use v1 prompt normalizers and `deriveTurn`. Human-only
  `/api/local/targets` and `/api/local/targets/:id/*` routes cover sessions GET/POST, messages
  GET/POST, turn, abort, draft, touch, delete-if-empty, prompts, question/permission replies, and
  target SSE; `/api/local/link` accepts plugin WS upgrades; `/api/local/plugin.js` serves the
  compiled plugin artifact to a plugin-token bearer or human cookie (503 when absent). Local
  mutations reuse same-origin/UI-version/body-limit/auth conventions; unsupported static surfaces
  return 404; capability-gated calls return 409 `unsupported_capability`; send uses the frozen 202
  contract and `not_sent`/`unknown` outcomes.
- **OpenCode v1 plugin (`src/local-plugin/hanse.ts`).** Single default-export self-contained ESM
  module (no runtime imports, no helper exports), built by root `tsc` to
  `dist/local-plugin/hanse.js`. Reads authenticated local `/global/health`, sends hello with
  harness version, connects outbound to `/api/local/link`, supports all RPC methods, forwards raw
  events with a bounded outbox, handles ping/pong and bounded reconnect/backoff, and disposes
  cleanly. Supports options/env (`url`, `token`, optional `label`; `HANSE_PLUGIN_URL`/
  `HANSE_PLUGIN_TOKEN`) and never logs the token.
- **Local UI (`/local`).** Added a lazy ChatPage route and sidebar item (`nav: "local"`), target
  selector grouped by machine, route/target switching that remounts and isolates Vue Query
  caches/streams/drafts/storage, online/offline/empty states, and a client `ChatTargetScope`
  abstraction (`kind`, `key`, `storageKey`, `apiBase`, `query`, capabilities). All chat surfaces
  are reused; capability gating hides/skips app-only requests and controls (delete, attach/upload,
  commands, context/compact, todo, saved permissions, notices, process/runtime, image, previews,
  SSH, handoffs, links/master, lazy part-body fetch) and parts not declared by the target.
  Local resync/drop warning refetches prompts + statuses + messages/turn/sessions without
  sidecars. Added en/ru route/chat/errors copy and local API error mapping.
- **E2E and deploy contract.** Added `e2e/support/local-plugin-peer.ts` (real outbound WS peer with
  seeded plugin token, deterministic sessions/messages/statuses/prompts and control hooks),
  wired two peers into the E2E fixture server, added `e2e/spa-local.spec.ts` (6 tests) and
  Playwright testMatch. Bumped `deploy-contract.json`/`scripts/deploy-request.mjs` to
  contractVersion 2 with the `/local` route; updated deploy-contract/deploy-request tests,
  release README, new `docs/releases/0.2.0.md` (Deploy-visible changes), `README.md`,
  `docs/current-state.md`, and `docs/deployment.md` (plugin tokens, download/install, global
  `opencode.json` config, trusted-LAN warning, operation/limits).

## Decisions and why

- Owner decisions are closed in `docs/open-questions.md` stage `0061-local-opencode-instances`:
  reuse all chat UI/renderers; show all sessions with active status and tree; allow send/abort/
  create/manual answers but no delete/auto-approval; global plugin auto-registers all projects;
  separate per-machine revocable plugin token; trusted-LAN outbound WS with no relay/tunnel; no
  handoffs/history mirror; OpenCode 1.18-1.19; harness contract/capabilities; full cycle
  authorized, no push/deploy.
- Local targets stay out of managed-app tables and UI paths; history stays in local OpenCode,
  Hanse stores only token/target metadata and text drafts.
- Capability ids are the only gates; the server owns the adapter manifest and rejects unsupported
  calls, while the UI uses the same ids to avoid issuing unsupported requests.
- The local route keeps the exact lazy `ChatPage` chunk; managed chat cache/storage keys stay
  backward-compatible while local keys are namespaced `local:<target>`.

## Implementation notes and fixes

- Phase A moved canonical event/part/type definitions to `src/shared/chat-contract.ts`; the
  existing `test/chat-parity.test.ts` source scanner was updated to read the new canonical
  definitions instead of the old `src/opencode/events.ts` aliases.
- `test/local-service.test.ts`'s hello-failure table used a 40 ms hello timeout alongside a silent
  timeout case; under the full 4-worker server suite that raced with normal frame reads and
  produced a spurious `1002 protocol_error` instead of `4002 unsupported_protocol`. Increased that
  fixture's hello timeout to 500 ms (still exercises timeout close for the silent client).
- OpenCode 1.19.3's plugin loader in a completely fresh config directory initially spends time
  provisioning its config-dir `@opencode-ai/plugin` dependency before loading a configured plugin;
  the focused live smoke pre-provisioned the standard config dependency and then loaded the actual
  artifact through the normal global `opencode.json` file-URL tuple. The Hanse plugin itself has no
  runtime imports; deployment docs note keeping registry access available if the standard OpenCode
  dependency is not already present.
- No changes to managed application chat behavior, routes, or tests other than shared-type
  aliasing and the new `/local` sidebar/nav entries. Unrelated concurrent working-tree changes
  were preserved; no push/deploy performed.

## Verification evidence

- `npm run lint` - pass (13 pre-existing warnings in `ui/components/AppSshPanel.test.ts` and
  `ui/pages/AppPage.test.ts`, 0 errors).
- `npm run typecheck`, `npm run typecheck:ui`, `npm run typecheck:e2e` - pass.
- `npm run check:i18n` - `check:i18n ok (18 slices, 0 allowlisted files, 9 non-UI literals)`.
- `npm run build` - pass (`ChatPage` remains a lazy chunk); `npm run check:ui` -
  `check:ui ok (103 SFCs, sentinel present)`, ChatPage chunk 89,115 B gzip (budget 256,000 B),
  mermaid frame 2,447,539 B gzip.
- `npm run check:sensitive` - passed.
- Targeted server: `npx vitest run --project server test/local-plugin.test.ts
  test/local-protocol.test.ts test/local-service.test.ts test/local-api.test.ts
  test/local-adapter.test.ts test/runner-ws-fragment.test.ts` -> 6 files, 69 tests passed.
- Targeted server round 2: `test/local-props.test.ts test/ui-props-auth.test.ts` -> 36 tests
  passed; `test/deploy-contract.test.ts test/deploy-request.test.ts test/local-props.test.ts
  test/shared-routes.test.ts test/retired-routes.test.ts` -> 29 tests passed.
- Targeted UI: local-chat-page/chat-page/chat-route-state/session-storage/turn-state/boot/
  sidebar/terminal-route/useChrome -> 9 files, 135 tests passed.
- Full UI: `npm run test:ui -- --reporter=dot` -> 119 files, 1025 tests passed (223.83 s).
- Full server: first `npm test` run hit the known in-container long-run/onTaskUpdate timeout.
  `npx vitest run --project server --maxWorkers=4 --reporter=dot` -> 244 files (239 passed,
  4 skipped), 4007 tests (4002 passed, 4 skipped), 1 unrelated failure:
  `permission-policy.test.ts > manager policy warnings > stores mismatch warnings and exposes
  them per app` timed out with `policy_unverified: agent policy verification timed out` under the
  4-worker load (plus the known in-container `onTaskUpdate` timeout note). Isolated rerun
  `npx vitest run --project server test/permission-policy.test.ts --maxWorkers=1` -> 27 passed.
  The earlier failed/isolated rerun set (`chat-parity`, `local-service`, `manager`) -> 3 files,
  219 tests passed. No local/schema/API/UI failure remained in the full server run.
- Targeted E2E: `npx playwright test e2e/spa-local.spec.ts` -> 6 passed (44.8 s), covering boot/
  nav/selector/renderers, manual questions+permissions, prompt/streamed updates, create/abort,
  offline/reconnect, and managed `/chat` coexistence. Full E2E: `npx playwright test --reporter=line`
  -> 182 tests: 181 passed, 1 skipped (12.3 min), including the new local spec and existing chat/
  app/terminal/settings/swipe matrices.
- Focused live OpenCode 1.19.3 plugin smoke (separate temp HOME/XDG/free port, never the running
  app instance): plugin loaded through global `opencode.json` connected over real outbound WS with
  protocol 1 hello (`opencode` 1.19.3) after authenticated `/global/health` (unauth health 401,
  authed 200 healthy/1.19.3); raw authenticated `/question` and `/permission` calls succeeded;
  `sessions.list`/`sessions.create`/`messages.list`/`messages.send`/`session.abort` round-tripped;
  a model-driven bash prompt emitted real `permission.asked`, `permission.reply once` completed it;
  a model-driven question prompt emitted real `question.asked`, `question.reply [["Yes"]]`
  answered it; forwarded event types included `session.created/updated/status/idle`,
  `message.updated/part.updated/part.delta`, `permission.asked/replied`, `question.asked/replied`;
  final message count 6, all checks `ok: true`.
- No push or deployment performed; one coherent stage commit follows this record.
