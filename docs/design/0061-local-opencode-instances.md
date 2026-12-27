# 0061 - Local OpenCode instances and harness-capable chat targets

> Status: **implemented and verified** (journal 0080); design review PASS WITH FIXES
> (`oracle`; findings 1-15 folded into this revision).
> Plan: [`docs/plans/0066-local-opencode-instances.md`](../plans/0066-local-opencode-instances.md)
> (`momus` OKAY WITH FIXES; findings 1-10 folded).
> Journal: [`docs/journal/0080-local-opencode-instances.md`](../journal/0080-local-opencode-instances.md).
> Owner decisions: closed in `docs/open-questions.md` under stage `0061-local-opencode-instances`.
> English only.

## 1. Context and goal

Hanse currently chats with managed applications only: each chat target is a
`projectId + appKey` application whose `opencode serve` runs in an isolated app container owned by
the runner. Its chat API is `/api/apps/:appKey/*`, its page is `/chat?app=&project=`, and the
browser/client chat code resolves sessions, turns, prompts, events, drafts, and the context rail
through that app scope.

The owner runs `opencode` v1 locally on LAN hosts and wants local projects to connect to hanse:
their active sessions should appear in a separate section, use the same chat UI and renderers, and
accept prompts from the operator. The operator also wants the chat contract to be harness-capable:
future harnesses (Codex, Claude Code) will be added later with only a basic feature set, and each
target must declare which capabilities it provides instead of assuming every harness has every
OpenCode feature.

This stage adds a **local target** kind: a local `opencode` v1 plugin (1.18-1.19) connects outbound
over the LAN to the coordinator, registers its OpenCode project instance, and serves a chat
contract through a harness adapter. The existing managed application chat remains unchanged and
continues to use its current path; the contract and capability vocabulary introduced here are the
future basis for moving managed apps and new harnesses onto the same model.

## 2. Owner decisions (closed)

Recorded from the owner conversation on 2026-12-27 (also in `docs/open-questions.md`):

1. **Renderer scope** - reuse the existing chat UI and all its renderers (text, tools, reasoning,
   diffs, question/permission cards). Do not build a simplified local-only renderer.
2. **Sessions** - show and allow using all sessions, not only currently busy ones; mark active and
   awaiting-input sessions clearly. Subagent sessions are available in the tree/grouping.
3. **Authority** - prompt send, abort, answers to questions and **manual permission approval from
   hanse** are allowed. No auto-approval. No deleting local sessions from hanse. Creating new local
   sessions from hanse is allowed.
4. **Installation** - plugin is installed globally and connects all local projects; instances
   register automatically on a valid token, with no separate approval step.
5. **Token** - a separate plugin-token class, distinct from the operator token; one token per local
   machine; multiple named tokens may exist in hanse (one per machine) and must be revocable.
6. **Network** - hosts are on the trusted LAN; no internet/TLS-tunnel feature now. The plugin
   initiates an outbound connection to a configured hanse URL.
7. **Boundaries** - no handoff support and do not lay handoff machinery into the design. Local
   history is not copied into hanse; local targets are not managed apps (no image/preview/SSH
   approval/auto-stop/auto-update/overview/notification integration in this stage).
8. **OpenCode versions** - support OpenCode 1.18-1.19 only for the local plugin.
9. **Harness contract** - base chat is mandatory; other features are declared through capabilities.
   Codex/Claude integration may happen later and need not cover every feature.
10. **Delivery** - full cycle authorized: design, design review, owner questions, plan, plan review,
    implementation, record, commit. No push or deployment.

## 3. Requirements and acceptance criteria

| ID | Requirement | Acceptance |
| --- | --- | --- |
| R1 | Local plugin connects all local OpenCode projects to hanse | Global plugin with options/env auto-registers each OpenCode 1.18-1.19 project instance on connect; no manual approval; reconnect after hanse/plugin restart. |
| R2 | Separate Local section | `/local` is a first-class SPA route with a sidebar item, breadcrumb/title, and empty state; it does not reuse a managed app identity. |
| R3 | Reuse the chat UI | The local workspace uses the existing chat shell/components and renders text, tool, reasoning, diff, question/permission, notice and session-tree surfaces; no second renderer implementation. |
| R4 | Show and use all sessions | All sessions of a connected local target are listed with status (`busy`/`retry`/`idle`), active/awaiting-first ordering, subagent nesting, and can be opened, read, prompted, and aborted. |
| R5 | Create, no delete | New session creation works from hanse; local-session deletion is not offered and not implemented. |
| R6 | Interactive approvals | Questions and permission requests are shown in hanse and answered manually there; no auto-approve. |
| R7 | Separate plugin token | A plugin token grants only the local plugin channel; it cannot use operator/UI/agent APIs. One named token per machine; create/list/revoke via CLI; revocation disconnects and removes its targets. |
| R8 | Capability declaration | Every local target advertises a capability manifest; the server enforces capabilities; the UI hides/degrades unsupported surfaces and unknown parts without errors. |
| R9 | Harness-neutral boundary | The coordinator defines a target descriptor, capability vocabulary and harness-adapter interface; OpenCode semantics are confined to the OpenCode adapter; the browser API/page uses the capability contract, not OpenCode-specific endpoints. |
| R10 | No feature leakage | Unsupported surfaces (attachments, commands, compaction/context meter, saved permissions, previews, handoffs, SSH approvals, image build, managed runtime lifecycle, master commands, notifications/overview) are absent for local targets and issue no failing requests from the page. |
| R11 | Local data stays local | Message history is read live from local OpenCode and not persisted in hanse; hanse stores only target metadata, capability snapshot and local drafts. |
| R12 | Safe lifecycle | Drain/shutdown closes plugin links/SSE; plugin reconnects; server restart marks targets offline and clears live peers; stale/duplicate connections for one project replace each other. |
| R13 | Regression safety | Managed app chat (`/chat`, `/api/apps/*`) keeps its current behavior and tests; all mandatory repository gates pass, including E2E for the new rendered route. |

## 4. Design decisions

### 4.1 Boundaries: transport, harness, coordinator chat

Three layers are kept separate:

1. **Transport** - how the coordinator reaches a chat target:
   - managed app: coordinator HTTP to the app container's `opencode serve` endpoint (existing);
   - local plugin: outbound WebSocket from the local plugin to the coordinator
     (`/api/local/link`);
   - future remote OpenCode: same OpenCode adapter over another transport;
   - future harnesses: their own transport/adapter.
2. **Harness adapter** (coordinator-side) - translates a harness' operations/events into the
   canonical Hanse chat model/events and declares capabilities.
3. **Coordinator chat/UI layer** - target registry, auth, capabilities, drafts, SSE envelope,
   projection bounds, page props and Vue chat UI. It consumes the canonical `HanseEvent`/view
   contract and never talks to OpenCode directly for local targets.

The existing `/api/apps/:appKey` chat path is not removed or rewritten in this stage; it remains the
managed-app implementation. New local targets use the target API (`/api/local/targets/:id/...`)
and a new target-aware local page shell. `src/shared/chat-contract.ts` is the canonical shared
contract (`ChatTargetDescriptor`, `ChatCapabilities`, capability ids, contract version) used by
server and UI. Future adapters (Codex/Claude) implement the same server adapter interface and
declare a subset of capabilities.

### 4.2 Capability declaration

Capabilities are stable namespaced string ids mapped to booleans in a per-target manifest:

```ts
export const CHAT_CONTRACT_VERSION = 1;

export type ChatCapabilityId =
  | "sessions.list" | "sessions.create" | "sessions.delete" | "sessions.tree" | "sessions.status"
  | "messages.read" | "messages.send" | "messages.pagination"
  | "events.stream"
  | "turn.snapshot" | "turn.abort" | "turn.queue"
  | "parts.reasoning" | "parts.tools" | "parts.diffs" | "parts.files" | "parts.plan"
  | "attachments.upload" | "interactions.questions" | "interactions.permissions"
  | "interactions.savedPermissions" | "commands.list" | "commands.run"
  | "context.usage" | "context.compaction" | "context.todo"
  | "target.processLifecycle" | "target.image" | "target.previews" | "target.sshApprovals"
  | "target.handoffs" | "target.notices" | "target.ide" | "target.settings" | "target.terminal"
  | "target.master";

export type ChatCapabilities = Readonly<Partial<Record<ChatCapabilityId, boolean>>> &
  Readonly<Record<string, boolean | undefined>>;

export function supports(capabilities: ChatCapabilities, id: string): boolean {
  return capabilities[id] === true;
}

export interface ChatTargetDescriptor {
  readonly id: string;
  readonly kind: "local";
  readonly harness: { readonly id: string; readonly version: string };
  readonly label: string;
  readonly machine: string;
  readonly project?: { readonly id?: string; readonly name?: string; readonly directory?: string };
  readonly contractVersion: number;
  readonly capabilities: ChatCapabilities;
  readonly online: boolean;
  readonly connectedAt?: string;
  readonly lastSeenAt?: string;
}
```

Rules:

- The **server adapter** owns the capability manifest for its harness/version. The plugin reports
  harness id/version in `hello`; it does not get to turn on capabilities by assertion. A harness
  outside the supported range is rejected with `unsupported_harness_version`.
- The manifest is exposed on every target descriptor and in local page props/API. The UI uses
  `supports(capabilities, id)` and treats absent/false as unsupported. The same helper/gate list is
  normative for server checks and UI blocks: no block uses an unlisted alias.
- Unsupported static surfaces are not registered at all (404), for example attachments, pending
  sends, commands, context/compact, todo, saved permissions, previews, image, process, SSH,
  handoffs, and session deletion. Capability-gated operations on registered routes
  (`sessions.create`, `messages.pagination`, `turn.abort`, `interactions.*`) check the capability
  before invoking the adapter and return `409 {code:"unsupported_capability", capability}` on direct
  calls. The UI must not issue known-unsupported requests.
- Capability keys are additive. Unknown keys are ignored; a breaking vocabulary change bumps
  `contractVersion`. Unknown part types/events remain renderable/skippable via the existing
  fallback/unknown warning paths.
- Local **OpenCode 1.18-1.19** declares: `sessions.list`, `sessions.create`, `sessions.tree`,
  `sessions.status`, `messages.read`, `messages.send`, `messages.pagination`, `events.stream`,
  `turn.snapshot`, `turn.abort`, `turn.queue`, `parts.reasoning`, `parts.tools`, `parts.diffs`,
  `parts.files`, `interactions.questions`, `interactions.permissions`.
  It declares **false/absent**: `sessions.delete`, `attachments.upload`,
  `interactions.savedPermissions`, `commands.list`, `commands.run`, `context.usage`,
  `context.compaction`, `context.todo`, `parts.plan`, `target.notices`, and all other `target.*`
  managed-app/coordinator features.
- `contractVersion: 1` is required on the hello/welcome handshake.

### 4.3 Local OpenCode plugin

**Location and distribution.** `src/local-plugin/hanse.ts` is a single self-contained ESM module
(no relative imports; only standard JS globals/Bun-compatible APIs) compiled by the existing root
`tsc` to `dist/local-plugin/hanse.js`. The coordinator serves it at `GET /api/local/plugin.js` to
a valid plugin-token bearer or human cookie. It exports only a default OpenCode v1 plugin function;
no helper exports (v1 loaders treat every export as a plugin).

**Install/config.** Documentation installs the file outside OpenCode's auto-discovered plugin
directories (`~/.config/opencode/plugins/`, `.opencode/plugins/`) so it is loaded exactly once from
the explicit config entry. Use the repository's own non-discovered directory
`~/.config/opencode/hanse/hanse-local.js` and one global entry in
`~/.config/opencode/opencode.json`:

```json
{
  "plugin": [
    ["file:///home/<user>/.config/opencode/hanse/hanse-local.js",
     { "url": "http://<hanse-host>:8787", "token": "<plugin-token>" }]
  ]
}
```

The plugin also accepts `HANSE_PLUGIN_URL`/`HANSE_PLUGIN_TOKEN` env fallback (useful for tests) and
an optional `label`. It reads no operator/agent tokens, never logs the token, and fails quietly
(with a single warning) if URL/token are missing. Because it is global, OpenCode instantiates it
once per project location; all projects connect, as decided. Documentation must warn that placing
the same file in an auto-discovered plugin directory in addition to this config entry loads it
twice.

**Plugin API use (OpenCode 1.18-1.19).** The plugin receives OpenCode's v1 `PluginInput`
(`client`, `project`, `directory`, `worktree`, `serverUrl`, `$`; both 1.18.35 and 1.19.3 expose the
same fields, and `PluginInput` has no version field). It uses:

- `client.session.list()` / `client.session.status()` for session lists/statuses;
- `client.session.create()` for `sessions.create`;
- authenticated local HTTP GET `/session/:id/message` with `limit`/`before` and `x-next-cursor` for
  `messages.list` (the 1.19.3 generated SDK types omit `before`; raw HTTP matches Hanse's own client
  and preserves cursor pagination);
- `client.session.promptAsync()` for `messages.send` (returns immediately; assistant output comes
  through events);
- `client.session.abort()` for `session.abort`;
- local server HTTP with the same Basic auth as OpenCode's server
  (`OPENCODE_SERVER_PASSWORD`/`OPENCODE_SERVER_USERNAME`, built against `serverUrl`) for legacy v1
  `/question`, `/permission`, `/question/:id/reply|reject`, `/permission/:id/reply`, and message
  pagination;
- `GET /global/health` over the same authenticated local HTTP to read `{healthy, version}` for the
  hello handshake; health failure/timeout means the plugin does not register (bounded retry);
- the v1 `event` hook to forward raw OpenCode events for the project instance.

**Project/directory scoping for raw HTTP.** One local OpenCode server can host several project
instances. The injected SDK client binds its requests to `directory`; raw `fetch` to `serverUrl`
must do the same: send `x-opencode-directory: encodeURIComponent(directory)` on every raw request
and add `?directory=<encoded>` to raw GET URLs (matching the SDK rewrite behavior). This is required
for `/question`, `/permission`, replies, message pagination, `/global/health` (health is global but
still use a consistent helper), and any future raw call. Add a two-project single-server test.

The plugin returns `{ event, dispose }` (`dispose` is a returned `Hooks` member, not a
`PluginInput` field); `event` enqueues raw events non-blockingly, `dispose` closes the socket and
timers. It must not block the OpenCode init function or hook handlers while connecting: start the
outbound connection/timers detached, buffer bounded events while connecting, and reconnection
follows bounded backoff (`1s, 2s, 5s, 10s, 30s`). A connection is per project location; no
process/global HTTP server is added.

**Supported versions.** The coordinator adapter accepts OpenCode `1.18.x` and `1.19.x` only. The
plugin discovers the version with `GET /global/health` and sends it in `hello`; a version outside
the range or an unreadable health response receives a welcome error/close and is not registered.
The manifest is fixed by the adapter for that range; capability differences within the range are
resolved by the adapter's tested projection (v1/v2 tolerant event projection already exists).

### 4.4 Plugin ↔ coordinator wire protocol

Transport is an outbound WebSocket from the plugin to `GET /api/local/link` (HTTP Upgrade). No new
npm dependency: the server reuses the zero-dependency RFC 6455 server implementation in
`src/runner/ws.ts` (the per-route max message size is parameterized; the runner default stays
1 MiB), and the Node 22/Bun global WebSocket client on the plugin side. The shared WS helper is
extended to enforce a total byte cap across continuation fragments (not just per-frame) before
buffering, reject binary frames on the plugin link, and keep its existing 1009/1002 close
semantics; the local link uses an 8 MiB total-message cap and closes oversized/invalid frames with
a typed close reason.

All frames are UTF-8 JSON objects. First client frame must be `hello` within 5 seconds:

```jsonc
// plugin -> coordinator
{ "type": "hello", "protocol": 1, "token": "...", "pluginVersion": "0.1.0",
  "harness": { "id": "opencode", "version": "1.19.3" },
  "project": { "id": "prj_...", "name": "repo", "directory": "/abs/path", "worktree": "/abs/path" },
  "label": "repo" }

// coordinator -> plugin
{ "type": "welcome", "protocol": 1, "targetId": "lt_...", "capabilities": { "...": true },
  "heartbeatMs": 20000 }
```

Subsequent frames:

- `{"type":"request","id":"<rpc>","method":"<name>","params":{...}}` (coordinator -> plugin)
- `{"type":"response","id":"<rpc>","ok":true,"result":...}` or
  `{"type":"response","id":"<rpc>","ok":false,"error":{"code":"...","message":"..."}}` (plugin ->
  coordinator)
- `{"type":"event","event":{...raw OpenCode event...}}` (plugin -> coordinator, after `welcome`);
  events are bounded and normalized by the OpenCode adapter's `EventProjector`;
- **heartbeat:** after `welcome`, the coordinator sends `{"type":"ping"}` every `heartbeatMs`
  (20 s); the plugin replies `{"type":"pong"}`. Either side may send ping; any valid frame
  (including pong or event) resets the receiver's last-seen timer. A link with no valid traffic for
  45 s is closed and the target marked offline;
- `{"type":"events.dropped","count":N,"reason":"..."}` when the plugin's bounded send queue
  overflowed (for example 256 events/8 MiB; drop oldest). The coordinator emits a
  `stream.warning` and the UI must refetch sessions/statuses, messages, turn, and prompts (not only
  history, because dropped `question.asked`/`permission.asked`/status events may not appear in
  history).

Protocol close reasons/codes are explicit: `unsupported_protocol` / `unsupported_harness_version`
/ `harness_not_supported` / `invalid_plugin_token` at hello; `duplicate_replaced` (4001) for the
replaced peer; `heartbeat_timeout` and `message_too_large`/`protocol_error` for wire failures;
`drain` (1012) for shutdown. Hello `welcome` failures close without registering a target.

RPC method set for the OpenCode adapter (methods are adapter-owned; future harnesses may expose
different method names to their adapter):

| Method | Request | Result |
| --- | --- | --- |
| `sessions.list` | `{}` | `{sessions: RawSession[]}` |
| `sessions.status` | `{}` | `{statuses: Record<string, RawStatus>}` |
| `sessions.create` | `{title?}` | `RawSession` |
| `messages.list` | `{sessionID, limit?, before?}` | `{messages: RawMessage[], nextCursor?: string}` |
| `messages.send` | `{sessionID, text, messageID}` | `{}` (after `promptAsync` accepted) |
| `session.abort` | `{sessionID}` | `{}` |
| `prompts.list` | `{}` | `{questions: RawQuestion[], permissions: RawPermission[]}` |
| `question.reply` | `{requestID, answers}` | `{}` |
| `question.reject` | `{requestID}` | `{}` |
| `permission.reply` | `{requestID, reply, message?}` | `{}` |

Request rules: per-link correlation map bounded to 32 in-flight requests; per-request timeout
(30 s read for sessions/messages/turn/prompts, 10 s mutation); duplicate ids rejected; unknown
methods return `unsupported_method`; requests in flight are failed when the link closes; plugin
rejects requests while not connected. Frames above the route's max size (8 MiB total) close the
link with protocol error; the plugin's event queue is bounded (for example 256 events/8 MiB) and
drops oldest with `events.dropped` rather than growing without bound.

**Identity and replacement.** Token name is the machine label (`local_plugin_tokens.name`). The
target's durable identity is `(token_id, sha256(harness + "\0" + project.id + "\0" + directory))`;
the target id (`lt_<uuid>`) is generated by the coordinator and reused on reconnect. Every accepted
peer gets a monotonically increasing connection epoch. A second connection for the same identity
closes the old peer with 4001 and installs the new epoch; close/error/timeout/RPC-cleanup handlers
must check the target's current epoch and peer identity before mutating online state, replacing the
projector, rejecting RPCs, or ending subscribers, so a late old-peer close can never mark the
replacement offline or close its SSE streams. Token revocation closes every peer for that token.
The target stores label/project metadata on hello and marks `online=1`; on disconnect/shutdown of
the current peer it marks `online=0`, keeps metadata/capabilities for offline listing, and closes
its subscriber SSE streams.

### 4.5 Coordinator local service and persistence

Add **migration v34** (additive, `backwardCompatible: true`, `requiresExclusive: false`):

- `local_plugin_tokens(id PK, name, token_hash UNIQUE, created_at, revoked_at, last_used_at)`;
  unique partial index on active `name`; SHA-256 hash only (64 lowercase hex CHECK); 32-byte
  base64url plaintext returned once by CLI. Token name is non-empty/capped
  (CHECK length 1..128); timestamps are ISO strings; `last_used_at` updated throttled on hello.
- `local_targets(id PK 'lt_<uuid>', token_id FK -> local_plugin_tokens ON DELETE CASCADE,
  instance_key, harness, harness_version, plugin_version, label, project_id, project_name,
  directory, worktree, capabilities_json, online, connected_at, last_seen_at, disconnected_at,
  created_at, updated_at, UNIQUE(token_id, instance_key))` with a machine-readable index for
  online/listing (`token_id`, `online`) and bounded CHECKs for bounded text/JSON columns.
- `local_drafts(target_id FK CASCADE, session_id, text, updated_at, PK(target_id, session_id))` -
  text drafts only, capped like message text; no attachments.
- No message/session/notice/pending tables; history stays in OpenCode. `local_targets` rows are
  marked offline at service startup (no live links survive a coordinator restart).

The migration is added as v34 in `src/store/migrations.ts`; the change list must also update the
schema maximum in `Dockerfile` (`org.hanse.schema.max` 33 -> 34), the schema-version references in
`docs/deployment.md` and `docs/current-state.md`, and every hardcoded schema-version fixture
(`test/migrations.test.ts`, `test/deploy-http.test.ts`, `test/http.test.ts`, CLI/schema tests).

Token revocation is one DB transaction: set `revoked_at`, delete the token's targets (drafts
cascade), and mark the token's live peers for close; after commit, close every live peer for the
token (all project connections, not one) with an explicit close reason. Revoking an
already-revoked name is idempotent.

**CLI contract.** Add `hanse plugin-token` (dispatch/usage in `src/cli/cli.ts`, implementation in
`src/cli/commands.ts` or a focused module) with actions: `create --name <machine>` prints the
plaintext token once (plus token id/name; never stored/logged; duplicate active name fails with a
clear error/exit code), `list` prints id/name/created/last-used/revoked metadata only (no token or
hash), `revoke --name <machine>` performs the idempotent revocation transaction above. Commands
open `coordinatorDbPath(ctx.stateHome)`, run migrations as existing CLI commands do, and close the
DB in `finally`. Because the CLI is a separate process from a running coordinator, the service
must also enforce revocation from the DB: re-check the peer's token (`revoked_at IS NULL`) and
target existence on every inbound frame and on a bounded service interval (e.g. 5 s) in addition
to the revoke path, closing live peers with the defined close reason as soon as revocation is
observed. The local service test must cover revocation through a second DB connection while the
service is live.

Service: `LocalInstanceService` (constructed in `serveCommand`, optional on `HttpDeps` for tests
and fixture injection) owns live peers, target rows, RPC correlation, event projectors,
per-target SSE subscribers, and draft operations. It exposes snapshot methods for page props,
per-target operations, link acceptance, and graceful dispose on shutdown. All mutating UI routes
are human-only (`principalFrom` + `kind === "human"`, same-origin check for non-GET, UI-version
header for mutating/SPA routes).

### 4.6 HTTP API and routes

**Local target/UI API** (cookie-only SPA page endpoints follow existing patterns; target APIs are
human cookie/bearer but reject agent/plugin tokens):

- `GET /api/local/targets` -> `{targets: ChatTargetDescriptor[]}` sorted by machine then label.
- `GET /api/local/targets/:id/sessions` -> `{sessions: ChatSessionSummary[]}` (all sessions with
  status and draft summary, active sorted in the UI).
- `POST /api/local/targets/:id/sessions` `{title?}` -> created session payload; capability
  `sessions.create`.
- `GET /api/local/targets/:id/sessions/:sid/messages?limit=&before=` -> `{messages, nextCursor}`;
  adapter-projected canonical messages bounded by the local projection, with app-chat-equivalent
  pagination validation (`limit` 1..200, `before` requires `limit`, opaque cursor; `invalid_limit`,
  `cursor_requires_limit`, `invalid_cursor`), session validation (`invalid_local_session` /
  `session_not_found`), and the same 8 MiB projected-response cap (`messages_too_large`).
- `POST /api/local/targets/:id/sessions/:sid/messages` `{text}` (accepts `?async=1`; `async=0`
  and `async=1` both return `202 {accepted:true, messageID, userMessageID, sessionID}` after
  adapter acceptance; `messageID` and `userMessageID` are the same coordinator id) - calls the
  adapter, records no message body, clears the session draft. `text` bounded like chat (256 KiB
  request body, same text cap). Failure contract: validation/offline/capability/pre-dispatch errors
  return `outcome:"not_sent"` with the existing status/code (`session_not_found` 404,
  `target_offline` 503, `plugin_timeout` 502, `local_request_failed` 502, etc.); failures after
  dispatch where acceptance cannot be confirmed return
  `502 {code:"plugin_timeout"|"local_request_failed", outcome:"unknown", messageID, sessionID}` so
  the composer keeps unknown-delivery recovery instead of claiming failure/success.
- `GET /api/local/targets/:id/sessions/:sid/turn` -> `TurnSnapshot` derived from statuses + tail
  history (`deriveTurn`); capability `turn.snapshot`.
- `POST /api/local/targets/:id/sessions/:sid/abort` -> `{aborted:true}`; capability `turn.abort`.
- `GET/PUT /api/local/targets/:id/sessions/:sid/draft` -> `{text, pendingSends:[], attachments:[],
  quota:{percent:0}}` / `{text, updatedAt}`; stores only `local_drafts`; `GET` clears nothing.
- `POST /api/local/targets/:id/sessions/:sid/touch` -> `{ok:true}` (no-op activity marker);
  `POST .../delete-if-empty` -> `{deleted:false}` (deletion disabled); no pending/attachment routes
  are exposed.
- `GET /api/local/targets/:id/prompts` -> normalized questions/permissions (source `v1`) with
  warning/truncation fields matching app chat; `POST .../questions/:req/reply|reject` and
  `POST .../permissions/:req/reply` validate answers/reply/message with the same helpers and
  bounds as app chat (non-empty/answer shape, option validation, `once|always|reject`, reject-only
  feedback, size caps), then forward to the adapter/capabilities. `tooLarge` requests stay
  dismiss-only.
- `GET /api/local/targets/:id/events` -> SSE with the same envelope as app chat (`stream.ready`,
  per-connection `seq`/`streamID`, heartbeat, `data: <enveloped HanseEvent>`), streamed from the
  target's `EventProjector`. On plugin disconnect/link close the response ends so browser
  `EventSource` reconnects and `stream.ready` triggers reconciliation/refetch. `stream.warning`
  for dropped events must refetch prompts/statuses as well as history.
- `GET /api/ui/local?target=<id>` (cookie-only, `X-Hanse-UI-Version` checked) -> `{...local page
  props, chrome}`; `GET /local?target=<id>&session=<sid>` is the SPA page. Missing `target` selects
  the first target server-side; no targets serves a local empty state without app identity.
- `GET /api/local/plugin.js` -> the compiled plugin module (`text/javascript`), accepted with a
  valid plugin-token bearer or human cookie. The route reads a configured plugin artifact path
  (default `dist/local-plugin/hanse.js`); if it is absent/unreadable it returns
  `503 {code:"plugin_artifact_unavailable"}`. Tests/dev may inject a fixture path through
  `LocalInstanceService` configuration rather than relying on an unbuilt `dist`.
- `GET /api/local/link` (WebSocket Upgraded in `server.ts` before terminal/preview/IDE fallback) ->
  plugin peer. Only plugin tokens are accepted (via `hello.token`, no browser cookie). Upgrade is
  refused with an HTTP rejection during drain; live links close with 1012 and register with
  `drain.registerStream`.

**Server plumbing requirements.** In `src/http/server.ts`, local `/api/local/*` routes are dispatched
in the main request pipeline (before SPA/static/fallback), `/api/local/plugin.js` and `/api/local/link`
are exempt from the managed-agent-token rejection gates (they use plugin-token checks instead),
local draft/message routes get the same 256 KiB body limit as app draft/messages in `bodyLimitFor`,
local responses are `no-store`, and `/api/local/targets/:id/events` is added to
`isLongLivedStreamPath`/SSE drain accounting. `/api/ui/local` is added to `UI_API_PATHS` and uses the
cookie-only/UI-version gate; `/local` is added to the shared route manifest, route chrome, and SPA
dispatch. Local prompt/message/draft/session validation reuses or lifts the existing pure helpers
from app chat rather than reimplementing caps; read RPC timeouts are 30 s (mutations 10 s) and the
client keeps retry/reconnect behavior on transient plugin errors.

**Local queue/pending semantics.** `turn.queue: true` means the UI may display whatever queued
user prompts are derived from OpenCode's own server-side queue/history (`deriveTurn`); there is no
Hanse pending-send/outbox table or `/pending` route for local targets, and draft GET always returns
`pendingSends: []`. `POST messages` accepts a prompt after OpenCode's `promptAsync` accepts it;
failures before acceptance are typed and failures where acceptance cannot be confirmed are reported
as `unknown` delivery so the composer does not claim success. Pending-send UI/endpoints remain
app-chat-only and are not requested for local targets.

All local errors use the existing JSON error shape with machine-readable `code`
(`target_not_found`, `target_offline`, `unsupported_capability`, `target_not_connected`,
`plugin_protocol_error`, `plugin_timeout`, `local_request_failed`, `invalid_local_session`,
`session_not_found`, `invalid_limit`, `cursor_requires_limit`, `invalid_cursor`,
`messages_too_large`, `invalid_answers`, `draft_too_large`, `plugin_artifact_unavailable`, etc.) and
localized messages via existing server translator. Plugin-side failures map to 502/503 with
`Retry-After` where transient; an offline target is 503.

**Capability enforcement:** static surfaces not available for a target are not registered (404:
attachments, pending sends, commands, context/compact, todo, saved permissions, previews, image,
process/runtime, SSH, handoffs, session delete). Registered operations check their capability before
calling the adapter and return `409 {code:"unsupported_capability", capability}` on a direct call
when false. The UI never requests known-unsupported routes.

**Page props.** Local page props reuse the existing `ChatProps`/`ChromeData` delivery shape with a
target descriptor extension: `target` (kind, id, label, machine, harness, online, capabilities),
`appOptions`-equivalent local target selector groups (`machine -> targets`), safe empty
app/links/runtime/deleting/handoffs/previews/topbar values, and a `local` flag. Managed-app pages
omit `target` or mark it as the existing app target, preserving current behavior. The local prop
builder lives in `src/http/props/local.ts` and shares UI chrome/title/breadcrumb helpers.

### 4.7 OpenCode adapter and projection

The canonical harness-neutral boundary is one pure browser-safe contract module
(`src/shared/chat-contract.ts`): capability ids/descriptor above plus canonical session, message
record/part, prompt-request, turn and `ChatEvent` (current `HanseEvent`/view shapes become the
canonical v1 wire shapes; OpenCode modules re-export type aliases during migration). OpenCode's
raw event/type modules stay inside `src/opencode/` and import/alias the canonical contract; the
browser/UI and coordinator chat layer must not import OpenCode modules for local targets.

`LocalHarnessAdapter` interface (server-side, one instance per connected target):

```ts
interface LocalHarnessAdapter {
  readonly harnessId: string;
  readonly capabilities: ChatCapabilities;
  listSessions(): Promise<CanonicalSessions>;
  listStatuses(): Promise<Record<string, ChatSessionStatus>>;
  createSession(input: { title?: string }): Promise<CanonicalSession>;
  listMessages(sessionId: string, opts: { limit?: number; before?: string }): Promise<CanonicalMessagePage>;
  sendPrompt(input: { sessionId: string; text: string; messageID: string }): Promise<void>;
  abortSession(sessionId: string): Promise<void>;
  listPrompts(): Promise<CanonicalPromptsResult>;
  replyQuestion(requestId: string, answers: string[][]): Promise<void>;
  rejectQuestion(requestId: string): Promise<void>;
  replyPermission(requestId: string, reply: string, message?: string): Promise<void>;
  /** Stateful per-connection projector; returns canonical events only. */
  projectEvent(raw: unknown): ChatEvent[];
}
```

For this stage the only registered factory is `opencode` for 1.18-1.19. `OpenCodeLocalAdapter`
owns a private `EventProjector` (from `src/opencode/events.ts`) and all OpenCode normalizers; it
invokes the plugin RPC methods and returns canonical data/events:

- events: private `EventProjector` -> canonical `ChatEvent`, no attachment/handoff/app projectors;
- messages: `stripDataUrlParts` + bounded part projection (`boundPart`/response cap) so history
  never carries inline `data:`/file URLs; no lazy part-body capability (full bounded bodies are
  delivered in history) and no agent media;
- sessions: map raw sessions + statuses (`idle | busy | retry`) into canonical sessions, derive
  `parentID` tree, draft summary from `local_drafts`;
- turn: `deriveTurn` from `src/chat/turn.ts` with statuses and a bounded tail; `isSubagent` from
  session parent link; no server-side caching beyond a short in-flight coalesce if needed;
- prompts: `normalizeQuestionList`/`normalizePermissionList` with source `v1` into canonical
  prompt DTOs; reply/reject calls go to the plugin v1 endpoints after validation;
- send: coordinator generates `messageID` (`msg_...`) and forwards text; plugin calls
  `promptAsync`, so assistant/user events arrive through the event stream and the UI rekeys its
  optimistic row by the returned id.

`projectEvent`/`EventProjector` ownership is single (no duplicate adapter projector method). Future
Codex/Claude adapters implement the same canonical interface with their own projection and
capability subset; unknown harness ids are rejected at `hello` (`harness_not_supported`).

### 4.8 UI implementation and reuse

**Route and shell.** Add `local` to `RouteId`/`NavId`, a `/local` route definition with
`nav: "local"` and route keys including `target`, a lazy Vue route to `ChatPage.vue` (must stay the
same lazy `ChatPage` chunk for `check:ui`), a sidebar item, `NavActive`/`ROUTE_LABEL_KEYS`, and
server route chrome/page props. `/local` uses query `target` and `session`; `routeKey` includes
`target` (excludes `session` as before). Give the route `meta: { workspace: "chat" }` so
`router.scrollBehavior`/focus and `TopbarActions` treat it as a chat workspace; update
`App.vue` workspace detection (`route.name === "chat"` today) and `viewKey` to include
`local:<target>` (or equivalent target identity) so changing target remounts ChatPage and creates a
new stream/feed/store scope; update `useChrome` workspace/focus and mobile swipe chat-page
classification to recognize the local chat route. On target switch/session query clear, reset
feed/turn/prompts/context/preview/draft state and disconnect/reconnect the target stream (never
reuse a stream captured for another target); use the current route name for drop/delete URL
replacement rather than hardcoded `"chat"`.

Empty target list shows a local empty/instruction state inside the page; switching target uses a
selector grouped by machine (options-mode `TargetSelector`/the existing selector mapping),
selects the first target online-preferred, and preserves session/query semantics. The page
title/breadcrumb and topbar are target-aware; no app/project links, image actions, runtime
start/stop/restart, previews, SSH approvals, handoffs, master controls, or app-only context rail
sections are rendered for local targets.

**Scope abstraction.** Add a small client chat scope type (`ChatTargetScope`/`ChatUrlScope`
extension): `{ key, kind, id, apiBase, query, capabilities, label }`. `send.ts` URL builders accept
the scope (managed-app default `apiBase = /api/apps/<app>`, `project` query; local
`apiBase = /api/local/targets/<id>`, no project). Route/storage/cache keys use the scope key
instead of `${app}:${project}` (`useChatRouteState`, `session-storage`, `image-warning-dismiss`,
`chat-session.bindWorkspace`, `useChatComposer`); `turn-state` binds the scope/API base;
`ChatPage` derives `apiBase`, `chatPath`/`/api/ui/local`, stream URL, and all existing fetches from
it. `ChatPage` boot-prop matching accepts the local route/target (not only `route.id === "chat"` /
`candidate.app` equality) and uses the current route name for delete/drop navigation instead of
hardcoded `chat`.

**Capability gating and network matrix.** Every ChatPage request/composable/component is gated by
the exact capability ids; local targets must never issue an unsupported request. The normative
matrix is:

| UI surface / request | Capability gate | Local OpenCode behavior |
| --- | --- | --- |
| sessions list/create, messages read/send, events, turn, abort, prompts/questions/permissions, draft, touch | `sessions.list`, `sessions.create`, `messages.read`, `messages.send`, `events.stream`, `turn.snapshot`, `turn.abort`, `interactions.questions`, `interactions.permissions` (draft/touch are local-coordinator endpoints) | supported |
| session delete / delete-if-empty delete | `sessions.delete` | no DELETE route; delete-if-empty returns `{deleted:false}`; control hidden |
| messages pagination / load earlier | `messages.pagination` | supported |
| saved permissions | `interactions.savedPermissions` | no request, section hidden |
| commands palette/send | `commands.list` / `commands.run` | no request; local command palette is hidden |
| context meter/compact | `context.usage` / `context.compaction` | no request, rail omitted |
| todo/plan panel and `/todo` | `context.todo` / `parts.plan` | no request, section hidden |
| notices sidecar (`/notices`) | `target.notices` | no request, no hanse notices |
| process/runtime, start/restart, process SSE | `target.processLifecycle` | no request; pass `stopped=false`, no process props |
| image gate/build/warning | `target.image` | no query/actions |
| previews | `target.previews` | no query/rail section |
| SSH approvals | `target.sshApprovals` | no polling/section |
| handoffs | `target.handoffs` | no rail section |
| attachments upload/part body | `attachments.upload` | no request, attachment UI hidden; history parts bounded inline |
| pending-send endpoints | app-only outbox; local draft returns `pendingSends:[]` | no pending routes/calls; local queue is OpenCode's own server queue |
| app links/settings/IDE/terminal/master | `target.settings`, `target.ide`, `target.terminal`, `target.master` | hidden |

Core chat surfaces—sessions rail/thread, session tree/status, composer, prompts/questions/
permissions dock, notice/stream-warning rows, work groups, message/part renderers (including
text/tool/reasoning/diff/file/unknown fallback), queue dialog, scroll/windowing, and event
reducer—are reused unchanged. `ChatThread` receives `stopped=false` and no process props for an
online local target so it does not show start/stop UI; offline state is separate (offline label,
message, disabled composer/send, no app lifecycle controls). `onReady`/`onResync`/`workspaceChanged`
and `stream.warning` handlers apply the same matrix: in particular a dropped-events warning or
resync refetches prompts and session statuses in addition to messages/turn/sessions. The existing
local page data poll keeps target online/offline state current without issuing unsupported
requests.

**Local capability gates in UI:** use only the exact `ChatCapabilityId` values in §4.2 (plus the
matrix above) via `supports()`; no aliases or undefined names such as `draftsUpload`. For future
harnesses, part/interaction gates (`parts.reasoning`, `parts.tools`, `parts.diffs`, `parts.files`,
`interactions.*`) hide unsupported controls while unknown parts keep the generic fallback.

**i18n.** Add `route.local.label/title` and local empty/offline/selector/error copy to both en and
ru `route.json`/`chat.json` slices, plus `errors.json` keys for every new local server error code
(or an explicit existing-key mapping; both locales parity). All new template copy uses `t(...)`
so `check:i18n` raw-Latin scan passes; keep placeholder/plural parity.

### 4.9 Explicit non-goals

- No handoffs, project/app registration, previews, SSH approvals, agent media, attachments,
  commands, compaction/context meter, OMO cards, or master integration for local targets.
- No message history mirroring, search, notifications, Telegram, or overview recent-chat inclusion.
- No session deletion from hanse; no auto-approval of permissions; no auto-start/stop/update.
- No internet relay, TLS termination, VPN, or non-LAN discovery; no mDNS.
- No Codex/Claude adapters in this stage; only the interface/capability contract and OpenCode
  local adapter.
- No refactor of the managed app chat API onto the new target namespace in this stage.

## 5. Data and state ownership

- **Local OpenCode** owns sessions, messages, parts, statuses, questions/permissions, and model
  context. Hanse never persists assistant/user message bodies for local targets.
- **Coordinator SQLite** owns plugin-token metadata (hash), target registration/capability snapshot,
  online/offline timestamps, and local drafts. No app/project rows are created for local targets.
- **Coordinator memory** owns live peer sockets, RPC correlation, per-target adapter/projector
  instance and SSE subscribers. Restart clears memory and marks persisted targets offline.
- **Browser** owns selected target/session query state, UI stores, and local UI preferences; cache
  keys scoped by target identity.

## 6. Failure handling, reconnect, drain

- **Plugin offline/disconnect:** only the current peer epoch may clear state; close the live peer,
  fail its in-flight RPC requests with typed errors, mark target offline (`online=0`,
  `disconnected_at`), end target SSE streams so browser reconnects; local API reads return 503
  `target_offline`; UI shows offline state. Reconnect replaces status and starts a fresh adapter
  projector; `/sessions`/`/messages`/`/turn`/`/prompts` reads provide current state. Late
  close/error/timeout from a replaced peer is ignored.
- **Server/plugin restart:** plugin reconnect loop with bounded backoff; server restart marks all
  targets offline at startup; old peer sockets do not survive; same `(token, instance_key)`
  reconnect reuses target id. SSE `stream.ready`/onReady triggers messages/prompts/turn/sessions
  refetch; `events.dropped`/`stream.warning` triggers the same refetch set.
- **Drain/shutdown:** WebSocket upgrades rejected during drain and live plugin links closed with
  code 1012; local SSE streams use `registerSseDrain` and end cleanly; `/api/local/targets/:id/events`
  is in the long-lived path list and excluded from quiescence accounting; service dispose clears
  timers/sockets. Plugin reconnects after restart.
- **Oversized/slow data:** max WS total message 8 MiB including continuation fragments; reject
  binary frames; bounded event queue/backpressure; bounded message projection/response caps; max
  in-flight RPC 32; heartbeat timeout 45 s; event projector bounds already apply. Drop/replace old
  duplicate connections; cap pending unauthenticated upgrade sockets/timers.
- **Token revocation:** revoke sets `revoked_at`, deletes all its targets/drafts in one
  transaction, and (after commit) closes every live peer for the token; future hello with that
  token returns `invalid_plugin_token`; CLI list reflects revoked state; revoke is idempotent.

## 7. Security and trust

- Plugin tokens are high-entropy random tokens stored only as SHA-256 hashes (same pattern as
  agent tokens); separate table and route gate, never accepted by `/api/ui/*`, app APIs, or
  operator/agent routes. Only the local link/plugin-file endpoints accept them.
- Local plugin runs trusted code in the local OpenCode process with the user's privileges; it is
  installed manually from a configured URL/token. Token grants only its own registration/RPC
  channel; no access to other targets, coordinator DB, operator token, or app containers.
- Local UI APIs are human-only (operator session/bearer) and same-origin/UI-version guarded for
  mutations; no local data is included in agent MCP routes.
- The network path is trusted LAN over plain HTTP/WS in this stage; docs state the risk and
  recommend a TLS reverse proxy for anything beyond trusted LAN. No operator/agent credentials are
  ever sent to the plugin.
- Drafts/errors/logs never include plugin tokens; target directory/path is operator-local metadata
  and not logged wholesale. `check:sensitive` forbids real LAN addresses/secrets in repo artifacts.

## 8. Limits and observability

- Token name <= 128 chars; label/project/path fields capped; capabilities JSON bounded.
- WS link: hello timeout 5 s, total message 8 MiB including fragments, heartbeat 20 s, offline
  45 s, RPC timeout 30 s read / 10 s mutation, max in-flight 32, bounded pending unauthenticated
  upgrade sockets, max events queue bounded with drop warning; max concurrent local subscribers
  per target bounded like app streams.
- Server logs structured events (`local.link.open/close/reject`, `local.target.online/offline`,
  `local.rpc.timeout`, `local.unsupported_capability`) without secrets; target/online state is
  observable in local page props; `/readyz`/drain counts treat links as streams.

## 9. Alternatives considered

- **Direct coordinator-to-local HTTP instead of an outbound plugin channel:** rejected - local
  instances are behind workstations/NAT and should not expose OpenCode ports; the plugin can also
  use the injected OpenCode SDK client/auth and reconnect cleanly.
- **Long-poll/SSE instead of WebSocket:** considered; SSE + POST is workable and follows existing
  patterns, but bidirectional RPC/event traffic is simpler with one WebSocket; the repo already
  has a zero-dependency WS server helper and Node 22/Bun provide a client. SSE handling remains the
  pattern for browser fan-out.
- **Register local instances as synthetic apps/projects in `apps` table:** rejected - app rows
  imply manifests, containers, images, deletion, activity, handoffs, and FKs throughout chat
  metadata; it would corrupt managed-app invariants and delete semantics.
- **Rich message model copied from OpenCode into shared types:** rejected; instead the canonical
  v1 wire contract moves to a pure `src/shared` module using the existing Hanse event/view shapes,
  and OpenCode raw types/projectors stay inside the OpenCode adapter. Semantic normalization of
  tool payload kinds beyond that canonical part vocabulary can happen when a second harness
  adapter is added.
- **Plugin declares arbitrary capabilities:** rejected - a plugin cannot be trusted to claim
  semantics the coordinator/adapter cannot honor; the adapter owns the manifest and only echoes a
  target descriptor.
- **Store message history in hanse:** rejected - local OpenCode remains the source of truth, avoids
  data duplication/retention and keeps the local codebase private by default.
- **Web UI token management in this stage:** CLI-only token lifecycle is smaller and sufficient;
  UI token management can be added later on the same service.

## 10. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| ChatPage app-specific code leaks into local page or breaks managed apps | Introduce shared scope/capabilities; default managed app behavior unchanged; explicit capability gates; regression tests for `/chat` and new `/local`; E2E both routes. |
| OpenCode 1.18-1.19 event/message differences | Adapter uses existing v1/v2-tolerant projector/normalizers; version gate refuses unsupported versions; tests cover representative raw events/messages and capability manifest. |
| Plugin reconnect loses events | Initial `/sessions`/`/messages`/`/turn`/`/prompts` reads + `stream.ready`-driven refetch/resync; bounded queue/drop warning; fresh projector per connection. |
| Large events/messages or slow plugin exhaust memory/drain | Total WS message cap across fragments (8 MiB), binary frame rejection, bounded projector/projection, in-flight limit/timeouts, bounded event queue/backpressure, SSE stream limits, drain closes links/streams. |
| Token leakage or privilege escalation | SHA-256 hash at rest, separate token table/route, human-only UI APIs, no operator token exposure, constant-time/unique lookup, revoke cascade, docs for trusted LAN/TLS. |
| Duplicate local plugins / multiple projects | Global file kept outside auto-discovered plugin dirs (loaded once from explicit config); per-project plugin identity keyed `(token, harness, project, directory)`, connection epochs make duplicate replacement and old-close races safe, target selector groups by machine/project. |
| Dropped events hide prompts/status | Bounded queue emits `events.dropped`; warning/resync refetches sessions, statuses, messages, turn, and prompts. |
| Permission approval stalls local agent | Manual question/permission cards via existing UI + plugin v1 reply/reject; no auto-approve. |
| Local session deletion accidentally exposed | Capability false, no DELETE route, delete-if-empty returns false, UI hides delete, E2E asserts no delete control. |
| Managed app behavior regression / bundle budget | New endpoint namespace and local props optional; ChatPage stays lazy under budget; run all gates including `check:ui` and E2E. |

## 11. Verification plan

- Unit/server tests:
  - migration v34 fresh/upgrade/token tables/draft cascade/CHECKs/indexes and updated hardcoded
    schema-version expectations (including schema-max/docs parity);
  - plugin-token CLI create/list/revoke (plaintext once, hash at rest, duplicate-name error,
    idempotent revoke), token verification, revocation deleting targets/drafts and closing all
    token peers;
  - WS protocol/link tests using a loopback server and `test/ws-client.ts`/raw client: hello auth,
    unsupported token/version/health failure, duplicate replacement + old-peer late-close epoch
    safety, ping/timeout, total fragmented message cap/binary rejection, RPC request/response,
    timeout/offline errors, raw event -> canonical `ChatEvent` SSE envelope,
    `events.dropped`/`stream.ready` resync, drain close 1012 and SSE drain;
  - local route capability tests: session list/create, message read/send (async and sync fallback),
    pagination/limit/cursor/session/error-code parity, turn derivation, abort, prompts and
    answer/reply validation, drafts, delete-if-empty false, unsupported capability/absent routes,
    human-only auth/no plugin-token access to UI, no unsupported ChatPage requests;
  - OpenCode adapter projection tests with raw 1.18/1.19-shaped sessions/messages/events/prompts
    (including raw HTTP `x-opencode-directory` two-project scoping), canonical DTOs/events and
    capability manifest;
  - plugin module test using documented stubbing/loopback harness (fake `PluginInput`/WebSocket/fetch
    or injected global stubs): health/version, config/env fallback, hello/welcome, event
    forwarding/bounded queue, prompt/abort/question/permission methods, reconnect/dispose, compiled
    artifact served by `/api/local/plugin.js`; plus a live OpenCode 1.19.3 smoke confirming the
    `event` hook delivers `question.asked`/`permission.asked` and `OPENCODE_SERVER_PASSWORD` auth
    works for raw HTTP.
- UI tests (Vitest jsdom):
  - ChatPage local mode with generalized scope: loads target/sessions/messages via `/local`
    endpoints, renders all part renderers, sends prompt, handles SSE events, switches target and
    remounts/resets stream/feed/query correctly, creates session, hides app-only controls, issues
    zero app-only/unsupported requests (including sidecars: notices/context/todo/runtime/commands/
    saved permissions/previews/image/process/SSH/attachments/pending/delete), offline/empty states,
    local empty target list, target selector grouping, route query/name preservation, and app-chat
    regression checks;
  - route/shared tests: shared route table, router guard, boot/NavActive/sidebar active, App.vue
    workspace/viewKey, useChrome focus/swipe, i18n parity/raw-text, `/api/ui/local` props/auth,
    retired-route dispatch.
- Playwright E2E (`e2e/spa-local.spec.ts`, registered in `playwright.config.ts`):
  - fixture server seeds a local target via a deterministic fake plugin peer over loopback WS
    (same protocol as production); sign in, `/local`, boot route id/nav/breadcrumb/title, target
    selector, sessions list/tree/status, history renderers, question/permission cards, send a
    prompt and receive a streamed event response, create a session, abort, no app-only requests or
    controls, offline target state, no page errors. Existing chat/app E2E remains green.
- Gates: `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run check:i18n`,
  `npm test`, `npm run build`, `npm run check:ui`, `npm run check:sensitive`, `npm run test:e2e`
  (new rendered route), and `npm run typecheck:e2e`.

## 12. Open questions

None for the owner; all product decisions are closed in `docs/open-questions.md` stage
`0061-local-opencode-instances`. Design-review findings will be folded before the plan.
