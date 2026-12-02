# Design - Agent file delivery

Status: **implemented**; targeted verification green (journal 0065). Design review PASS WITH FIXES
(`oracle` rounds 1-2, 2026-12-01); all findings folded. Owner decisions are recorded in
[`docs/open-questions.md`](../open-questions.md) (stage `0052-agent-file-delivery`).

Stage: `0052-agent-file-delivery`.

Scope: an explicit, model-chosen agent-to-operator file delivery tool. An app agent calls a new
`send_file` MCP tool with a path to one regular file inside its application workspace, runtime temp, or
attachment root. Hanse copies the file into the existing per-app agent-media store, binds it to the
assistant message that produced the tool call, and renders it as a downloadable file card in chat. The
per-file limit is 500 MiB. Files count against the existing shared 5 GiB per-app attachment quota and
are deleted with the chat session that sent them. A safe image larger than 20 MiB is delivered as a
compact file card and served as an attachment, never inline.

Out of scope: automatic mirroring of opencode tool attachments; agent file generation/editing; file
preview or content rendering (safe images up to 20 MiB keep the existing image card; larger images and
all other kinds are opaque downloads); multi-file delivery in one call; automatic archive/zip;
Range/resumable downloads; a separate quota or a separate store outside `agent-media`; the master
agent; Telegram delivery; content hashing or malware scanning; moving the store under `mounts`.

## 1. Problem

The chat can already display an operator-selected image or a file the operator uploaded, and an agent
can explicitly publish an image through `show_image`. An agent has no way to hand the operator a
regular file it produced (a log, a report, a build artifact, a PDF): `show_image` rejects every
non-image MIME, and opencode tool attachments are deliberately not mirrored. The operator can reach
the workspace only through the IDE or terminal, which is not a chat delivery and leaves no session
bound, downloadable artifact.

The feature must not send file bytes through the model context or the MCP body. The coordinator MCP
endpoint buffers JSON bodies up to 1 MiB and the model only needs a media id, so the tool must take a
path and copy server-side, exactly like `show_image`.

## 2. Requirements

| ID | Requirement |
| --- | --- |
| R1 | An app agent can explicitly send one regular file from its app workspace, app runtime temp, or app attachment root through a coordinator MCP tool. |
| R2 | Only an explicit `send_file` call publishes a file. Other tool attachments stay invisible; `show_image` behavior is unchanged. |
| R3 | The copied file is durable per session and survives a coordinator restart, an app restart, and an app image change. |
| R4 | The file is attached to the assistant message that produced the tool call, in both live SSE and history reads, and is idempotent across reconnects and re-reads. |
| R5 | The model never receives the file bytes; the tool returns only a small metadata envelope. |
| R6 | The per-file limit is 500 MiB. Files count against the existing 5 GiB per-app attachment quota. |
| R7 | Files are deleted together with the chat session that sent them on every normal Hanse-initiated session deletion path, and with the application/project. A copied file that never binds to a message is removed by the next daily reconcile once it is older than 24 hours. The attach-vs-delete race, out-of-band session deletion, and message compaction are recorded residuals (D8). |
| R8 | The operator downloads the stored file's bytes from a human-only, same-origin, streamed route; the size is verified, the content is not. Non-image files are served as `attachment`; on this agent-media route, only the four safe image MIME types at or below 20 MiB may be served inline. |
| R9 | Files outside the allowed roots, symlink escapes, non-regular files, empty files, and files over 500 MiB are rejected. A symlink whose target stays inside an allowed root is resolved and allowed. Credential paths are never readable through this tool. |
| R10 | A per-app concurrency cap and a global in-flight byte budget bound 500 MiB copies without buffering the file in the coordinator heap. |
| R11 | The chat renders an agent-origin non-image file card with name, size, kind, and a Download action, using the existing attachment card and link-safety rules. |
| R12 | The `send_file` tool card is a compact action card, never a raw JSON dump; the model-supplied path is redacted from live and history payloads. |
| R13 | Any file type is accepted. For agent-delivered files, only PNG/JPEG/GIF/WebP up to 20 MiB are rendered as images; a larger safe image is forced to the file card and attachment disposition. SVG, HTML, PDF, video, and everything else are opaque downloads. Existing operator-attachment image behavior is unchanged. |

### Quality-attribute scenarios

| ID | Scenario |
| --- | --- |
| Q1 | An agent calls `send_file` on a 120 MiB PDF in its workspace; the file card appears in the same assistant message live, and after a reload the same card appears exactly once. |
| Q2 | An agent calls `send_file` on a path outside the allowed roots, a symlink escape, a directory, a zero-byte file, or a 501 MiB file; the tool returns a stable `{ok:false, code}` envelope and no row or file is created. |
| Q3 | Three concurrent `send_file` calls on 500 MiB files in different apps do not exceed the global in-flight byte budget; the excess calls return `file_busy`, and no partial file remains. |
| Q4 | A session that sent a 500 MiB file is deleted while the app container is running; the row and the file are gone and the quota is released. |
| Q5 | A copied file whose tool call never produces an assistant-message projection becomes eligible after 24 hours and is removed by the next daily reconcile (up to ~48 hours), while a staged `show_image` image keeps the existing durable behavior. |
| Q6 | The operator downloads a PDF and an SVG: both responses are `content-disposition: attachment`; a 20 MiB PNG from `send_file` is served `inline` and renders in the image card. |
| Q7 | A 25 MiB PNG from `send_file` renders as a compact file card and is served `content-disposition: attachment`, never as an inline `<img>`. |

## 3. Verified facts

### 3.1 Existing agent-media pipeline

- `show_image` is declared in `src/mcp/ssh-protocol.ts:18-31`, listed conditionally at `184-201`, and
  dispatched at `207-256`.
- `AgentMediaService.showImage` (`src/agent-media/service.ts:132-216`) validates the path and 512-byte
  MIME head, enforces 20 MiB, reserves quota under `appQuotaLocks`, inserts a `staged` row, copies from
  the verified fd with `pipeline`, fsyncs, renames, verifies the final size, and returns
  `{ok,id,name,mime,size}`.
- `AgentMediaService.view` (`service.ts:87-101`) hardcodes `kind:"image"`, `origin:"agent"`,
  `inline:true`; the synthetic part builder (`src/agent-media/projection.ts:113-138`) hardcodes
  `kind:"image"`.
- Live binding: `EventProjector.attachShowImage` (`src/opencode/events.ts:1909-1943`) parses the tool
  output and calls `attach(appId,id,sessionID,messageID,partID)`. History binding:
  `createMessageProjector` (`src/attachments/projection.ts:154-186`) does the same on read.
- The download route is `GET|HEAD /api/apps/:app/agent-media/:id?project=<projectId>`
  (`src/http/agent-media.ts:60-130`), human-only (`81-89`), attached-only (`97-100`), streamed with
  `content-type`, `content-length`, and `content-disposition` (`107-129`). It already uses
  `attachment` disposition for every MIME outside the four inline-safe images.
- `deleteSessionAgentMedia` (`src/agent-media/store.ts:148-166`) removes a session's rows and files.
  It is called from every session-deletion path: HTTP manual delete and delete-if-empty via
  `removeLocalSessionRows` (`src/http/chat.ts:526-538`), pending recovery
  (`src/chat/pending.ts:357-383`), and both sweep paths (`src/chat/sweep.ts:173-210,213-270`).
  App/project deletion removes the whole state directory and cascades `agent_media` rows
  (`src/coordinator/deletion.ts:307-309,452-454,846-880,1054-1139`).
- `agent_media` DDL: `src/store/migrations.ts:722-760`, migration v21; `app_id` cascades, `session_id`
  is nullable plain text, and the `state` CHECKs require a session/message/part for `attached` and
  `missing`.
- Reconcile (`src/agent-media/reconcile.ts:57-137`) repairs broken staged reservations after 15 min,
  marks attached files missing when absent, and removes unreferenced files older than 24 h. A valid
  staged image with a matching file is deliberately kept forever.

### 3.2 UI already supports non-image agent cards

- `AttachmentKind` already includes `"file"` and `AttachmentView.origin` already accepts `"agent"`
  (`src/attachments/types.ts:16,54-68`).
- `ChatAttachmentCard` branches only on `kind === "image"` (`ui/components/chat/ChatAttachmentCard.vue:19`)
  and renders every other kind as a compact icon card with a Download anchor
  (`:75-111`). `data-origin="agent"` is already emitted (`:50`).
- `attachmentViewFromFilePart` accepts a `type:"file"` part only when it has trusted `attachment`
  metadata, a non-empty id, and a safe same-origin or http(s) URL
  (`assets/chat-core.js:489-522`); `safeAttachmentUrl` rejects `data:`, `blob:`, and `javascript:`
  (`:597-608`). It currently derives `kind` from MIME first, falls back to `metadata.kind`, and
  hardcodes `inline: true` (`:503-521`); this must change for large images and non-image files.
- `ToolPart` has one compact `show_image` action card (`ui/components/chat/ToolPart.vue:61-67,325-339`).
  The compact branch checks only `status === "completed"` and ignores the parsed `failure`, so a
  failed `show_image`/`send_file` envelope would render as a success card unless the condition is
  tightened.
- `HANSE_TOOL_LABELS` has no `show_image` or `send_file` entry (`assets/chat-core.js:2636-2668`), so the
  label falls back to underscore replacement.

### 3.3 Constraints

- The coordinator MCP endpoint buffers JSON bodies and caps them at 1 MiB
  (`src/http/server.ts:71,111-139`). File bytes cannot travel through tool arguments.
- Existing admission ceilings are smaller than one 500 MiB file: operator uploads allow 256 MiB global
  in-flight (`src/attachments/types.ts:8`; `src/attachments/quota.ts:69-82`) and agent images allow
  64 MiB (`src/agent-media/types.ts:5`; `src/agent-media/active.ts:18-27`). Reusing either domain
  unchanged would reject every 500 MiB copy.
- No download route supports Range (`src/http/chat.ts:1692`; `src/http/agent-media.ts:119-129`).
- `sniffMime` classifies only PNG/JPEG/GIF/WebP as `image`; SVG and HTML are `file`
  (`src/attachments/mime.ts:32-78`); `isInlineSafeMime` is exactly those four (`:80-84`).
- Reconcile keeps a valid staged row forever through `if (finalSize === row.size) continue;`
  (`src/agent-media/reconcile.ts:76-87`). A 24-hour TTL branch must run before that line; the pass runs
  at startup and daily (`src/chat/sweep.ts:24,93`; `src/opencode/manager.ts:867-875`), so "after 24 h"
  means eligible at 24 h and removed on the next daily pass.
- The store column list (`src/agent-media/store.ts:8-11`) and `insertStagedAgentMedia` (`:72-90`) must
  include any new columns; existing tests call the insert without `kind`/`tool`
  (`test/agent-media-cleanup.test.ts:74-86`). Migration v29 uses
  `backwardCompatible: true, requiresExclusive: false` (`src/store/migrations.ts:1178-1182`); v30
  should match.
- The stdio-to-HTTP MCP bridge has a 600 s timeout (`src/mcp/remote.ts:5`); the coordinator HTTP server
  sets no handler timeout. A long copy is bounded by the bridge, but the opencode MCP client timeout is
  not verified.
- `show_image` is listed when `agentsHome && manager && getProjects` (`src/mcp/ssh-protocol.ts:188-192`)
  but dispatched only when `db` is also present (`:207-215`); the listing condition should be aligned.
- The typed app stream passes `agentMedia` to the projector (`src/http/prompts.ts:808-821`); the legacy
  raw session stream (`src/http/chat.ts:291`; `src/opencode/events.ts:2263-2308`) does not synthesize
  agent media. This is a pre-existing parity gap shared with `show_image`.

## 4. Alternatives considered

| Alternative | Why not |
| --- | --- |
| Send bytes as a base64 MCP argument | Exceeds the 1 MiB MCP body cap and sends the file through the model context; the model only needs an id. |
| Auto-project every opencode tool attachment | Rejected for `show_image` as noise; it would surface incidental reads and screenshots and cannot be bound to an explicit operator-facing decision. |
| New `agent_files` table/store | Cleaner naming but duplicates the copy, quota, projection, download, and cleanup machinery. The owner chose reuse in this stage. |
| Reuse `app_attachments` and its delivery state machine | That table is operator-send state (`uploading/available`, delivery attempts) and requires a session at insert time. An MCP tool has no session at insert time. |
| Store under `mounts` for tamper resistance | Stronger integrity but needs a new root, new deletion hooks, and new tests. The owner accepted the existing agent-media self-tamper residual for this stage. |
| Return a Markdown link or a preview URL | Not a file card, no durable session-bound artifact, no download disposition, and the operator must keep a service running. |
| Raise the existing 256 MiB upload or 64 MiB image global budget | Changes operator/image behavior for a file-only feature; a dedicated admission domain keeps limits explicit. |
| Add Range now | Extra route, header, and test surface for v1; the owner deferred it. |

## 5. Decisions

### D1 - Explicit `send_file` MCP tool

Add `send_file` to the non-master coordinator MCP surface next to `show_image`; opencode exposes it as
`hanse_send_file`.

```json
{
  "name": "send_file",
  "description": "Send one file to the operator in this chat. Use only when the operator should receive the file itself, not for routine reading or analysis. The path must be a real file inside the application workspace or its runtime temp/attachments roots. Save the file there first; a tool attachment or a container /tmp path is not readable. A literal leading $TMPDIR/ is expanded to the app runtime temp directory; no other shell expansion is performed. Accepts any file type up to 500 MiB. Returns a media id; the operator sees a downloadable file card, not the bytes.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "path": { "type": "string", "minLength": 1, "maxLength": 2048 },
      "caption": { "type": "string", "minLength": 1, "maxLength": 200 }
    },
    "required": ["path"],
    "additionalProperties": false
  }
}
```

- `path` is required, 1..2048 bytes, no NUL. Resolution is identical to `show_image` (D3).
- `caption` is optional, 1..200 characters raw, sanitized to one line exactly like `show_image`;
  empty or over-200 after sanitization is `invalid_caption`.
- The tool returns the same metadata envelope shape, never bytes:

```json
{ "ok": true, "id": "amed_...", "name": "report.pdf", "mime": "application/pdf", "size": 125829120 }
```

- Failures return `{ok:false, code, message}` with a stable code (D9). The tool never throws.
- The tool is listed only when `agentsHome`, the instance manager, `getProjects`, and the DB are
  configured; a direct call without them returns `file_unavailable`.
- It is non-master only, like `show_image`.

### D2 - Reuse `agent_media`; migration v30 adds `kind` and `tool`

The existing table, store, quota accounting, download route, and session deletion hooks are reused.
Migration v30 is forward-only and adds two columns with defaults so existing rows keep image behavior:

```sql
ALTER TABLE agent_media ADD COLUMN kind TEXT NOT NULL DEFAULT 'image'
  CHECK (kind IN ('image', 'video', 'pdf', 'file'));
ALTER TABLE agent_media ADD COLUMN tool TEXT NOT NULL DEFAULT 'show_image'
  CHECK (tool IN ('show_image', 'send_file'));
```

- `kind` is the sniffed attachment kind. `show_image` writes `image`; `send_file` writes the sniffed
  kind. The existing rows become `image`.
- `tool` records which tool produced the row. It is used only to scope the 24-hour staged cleanup to
  `send_file`; `show_image` staged rows stay durable exactly as today.
- `AgentMediaRow`, the `COLUMNS` projection (`src/agent-media/store.ts:8-11`), every staged/attached
  list query, and `insertStagedAgentMedia` (`:72-90`) gain `kind` and `tool`. Existing indexes are
  unchanged. Test fixtures that call the insert must pass both fields explicitly.
- The migration is declared `backwardCompatible: true, requiresExclusive: false`, matching v29
  (`src/store/migrations.ts:1178-1182`). The constant defaults backfill existing rows; SQLite does not
  validate old rows against the new CHECK, and they satisfy it anyway.
- Two columns are kept rather than a single `staged_expires_at`: `tool` scopes the TTL without
  inferring from MIME, and `kind` keeps the server-side view/route decision explicit without
  re-sniffing the file. A single expiry column would not remove the need for `kind` in the view.
- No new table, no change to `app_attachments`, `attachment_deliveries`, drafts, pending sends, or
  session state.

### D3 - Shared ingestion with two policies

Refactor `AgentMediaService.showImage` into a shared private `#ingest(input, policy)` with thin
`showImage` and `sendFile` wrappers, so the already-hardened path, fd, quota, and copy code is not
duplicated.

| Step | `show_image` | `send_file` |
| --- | --- | --- |
| path length | 1..2048 | 1..2048 |
| caption | 1..200 sanitized | 1..200 sanitized |
| allowed roots | `appDir`, `<appRoot>/tmp`, `<appRoot>/attachments` | same |
| symlink/regular-file checks | `resolveWithinRoot`, `lstat`, `O_NOFOLLOW`, `fstat` identity | same |
| empty file | reject `image_empty_file` | reject `file_empty_file` |
| size cap | 20 MiB | 500 MiB |
| MIME admission | `sniffMime` kind `image` + `isInlineSafeMime` | any sniffed MIME/kind |
| stored `kind` | `image` | sniffed `image`/`video`/`pdf`/`file` |
| stored `tool` | `show_image` | `send_file` |
| admission | `agentMediaAdmission` (2 per app, 64 MiB global) | `agentFileAdmission` (1 per app, 1 GiB global) |
| quota | shared 5 GiB | shared 5 GiB |
| error codes | existing `image_*` | new `file_*` (D9) |

The source is copied from the verified fd with the existing `pipeline(fd range → temp) → fsync →
revalidate → rename → fsync directory` sequence. The whole file is never buffered in the coordinator
heap. The final size must equal the reserved size exactly. The caller owns the fd and closes it in
`finally`.

### D4 - Limits and admission

New constants in `src/agent-media/types.ts`:

| Constant | Value | Behavior |
| --- | --- | --- |
| `MAX_AGENT_FILE_BYTES` | 500 * 1024 * 1024 (500 MiB) | `file_too_large`; temp/final removed |
| `MAX_CONCURRENT_AGENT_FILES_PER_APP` | 1 | `file_busy`; caller may retry later |
| `MAX_GLOBAL_INFLIGHT_AGENT_FILE_BYTES` | 1024 * 1024 * 1024 (1 GiB) | `file_busy` when a new declared size would exceed it |
| `AGENT_FILE_STAGED_TTL_MS` | 24 hours | removes a non-active staged `send_file` row/file |
| `MAX_AGENT_MEDIA_CAPTION` | 200 | shared caption sanitizer for both tools |
| `MAX_AGENT_MEDIA_PATH` | 2048 | shared path validation for both tools |

- `AgentMediaAdmission` takes its per-app and global limits in the constructor. Export
  `agentMediaAdmission` with the existing image limits and `agentFileAdmission` with the file limits.
- `activeAgentMediaIds` is shared by both; reconcile never touches an id with an in-memory copy.
- **Large-image guard.** `view()` computes the effective kind:
  `row.kind === "image" && row.size > MAX_AGENT_IMAGE_BYTES ? "file" : row.kind`. The synthetic part
  uses that effective kind, and the download route applies the same size check to
  `content-disposition` (D6). So `send_file` of a safe image up to 20 MiB keeps the image card; a larger
  image is a compact file card and an attachment download.
- Extend `AgentMediaErrorCode` with the `file_*` codes including `file_unavailable` (D9); share the
  caption/path constants and the `sanitizeCaption` helper between `show_image` and `send_file`.
- The listing condition for both tools is `agentsHome && manager && getProjects && db`; in practice
  `db` is always present, and this aligns the `show_image` listing with its dispatch.
- The durable per-app quota remains `ATTACHMENT_QUOTA_BYTES` (5 GiB), checked with
  `reservedAttachmentBytes` under `appQuotaLocks`. The file is reserved before the copy, so concurrent
  operator uploads and agent files cannot overshoot the quota. No new quota dimensions or UI are added.
- There is no new environment setting in v1; the constants live with the existing attachment and
  agent-media limits.

### D5 - Association in live and history projections

Rename the media helpers from image-specific to generic; behavior for `show_image` is unchanged.

- `normalizeCoordinatorToolName` strips a leading `hanse_`.
- `isAgentMediaTool(tool)` is true for `show_image` and `send_file`.
- `parseAgentMediaEnvelope(value)` is the current tolerant parser (string/object, `content[].text`,
  double-encoded JSON) and returns `{id}` only for `{ok:true, id:"amed_..."}`.
- `redactAgentMediaPath(part)` removes the model-supplied `path` and any echoed path fields for both
  tools.
- `view()` uses the effective kind from D4: `mode` is `"inline"` and `inline` is `true` only for an
  effective image; every other kind is `mode:"file"`, `inline:false`. `state`, `downloadURL`, `origin`,
  and the optional caption are unchanged.
- `syntheticAgentMediaPart` uses `view.kind`, `view.mode`, `view.inline`, `view.origin`, `view.state`,
  and the optional caption instead of hardcoding `image`/`inline`. Copying `origin:"agent"` is
  load-bearing: the client's metadata-kind precedence (below) is gated on it, so omitting it would
  re-enable inline rendering for a large image.
- Client `attachmentViewFromFilePart` (`assets/chat-core.js:503-521`) must prefer a valid
  `metadata.kind` over the MIME-derived kind **only when `metadata.origin === "agent"`** (so a large
  image forced to `file` stays a file card and agent PDF/video kinds are explicit). For every other
  origin, keep the existing MIME-first rule with `metadata.kind` as the fallback, because legacy
  operator rows may have a null `kind` (`attachmentView` falls back to `"file"` at
  `src/attachments/views.ts:49`) while their MIME still identifies an image. Honor `metadata.inline`
  (default `true` for backward compatibility) instead of hardcoding `inline:true`.
- The legacy raw session stream does not synthesize agent media (`src/http/chat.ts:291`;
  `src/opencode/events.ts:2263-2308`). The SPA chat uses the typed stream; this parity gap is shared
  with `show_image` and is recorded, not fixed, in this stage.

Live: `EventProjector` recognizes either tool, parses the envelope, calls
`agentMedia.attach(appId,id,sessionID,messageID,partID)` and, on `attached` or `missing`, emits the
synthetic `type:"file"` part. The existing per-projector seen set keys on `(messageID, mediaId)`; it is
shared by both tools. History: `createMessageProjector` does the same and appends the deterministic
`prt_<id>` part after the tool part if it is not already present. The real tool part stays in history.

The synthetic part carries no host path and no data URL:

```json
{
  "type": "file",
  "id": "prt_amed_...",
  "sessionID": "ses_...",
  "messageID": "msg_...",
  "mime": "application/pdf",
  "filename": "report.pdf",
  "url": "/api/apps/<app>/agent-media/amed_...?project=<projectId>",
  "attachment": {
    "id": "amed_...",
    "size": 125829120,
    "mode": "file",
    "kind": "pdf",
    "inline": false,
    "state": "sent",
    "origin": "agent",
    "caption": "Quarterly report"
  }
}
```

### D6 - Download route

Reuse the existing human-only route; no new endpoint:

```text
GET|HEAD /api/apps/:app/agent-media/:id?project=<projectId>
```

- Resolve the app from path/query exactly as today; the lookup includes `app_id`; a foreign id is
  `404`, not `403`.
- Require a human principal; agent tokens are `403`.
- Require `state='attached'`; staged rows are not downloadable.
- Open with `openAgentMediaFile` (`O_NOFOLLOW`, real-parent containment, `stat.size === row.size`).
  A missing or mismatched file marks the row `missing` and returns `404`.
- Stream exactly `row.size` bytes with `createReadStream`; `HEAD` sends headers and no body.
- Response headers: `content-type = row.mime`, `content-length`, `content-disposition` via
  `encodeContentDisposition`, `x-content-type-options: nosniff`,
  `cache-control: private, max-age=3600`.
- `content-disposition` is `inline` only when the MIME is one of `image/png`, `image/jpeg`,
  `image/gif`, `image/webp` **and** `row.size <= MAX_AGENT_IMAGE_BYTES`; every other case, including a
  larger safe image, SVG, HTML, PDF, and video, is `attachment`. This keeps a 500 MiB image from being
  opened inline by a direct link.
- No Range support in v1. A download is a single whole-body stream, matching the image route.
- Error messages/codes become generic (`file not found`, `agent_media_not_found`); `markAgentMediaMissing`
  is scoped by `(app_id, id)` as well as the primary key. Tests update.

### D7 - UI

`ChatAttachmentCard` and `safeAttachmentUrl` already support `kind:"file"` with `origin:"agent"`; no
card component or CSS change is required. The client projection in `chat-core.js` changes only to
honor `metadata.kind`/`metadata.inline` (D5), so an agent PDF gets `mode:"file"`/`inline:false` and a
large image forced to `file` does not render as an `<img>`.

`ToolPart.vue` generalizes the compact `show_image` card:

- `isAgentMediaTool` recognizes `show_image` and `send_file`.
- The compact branch is `isAgentMediaTool && status === "completed" && failure === null`. A
  `{ok:false,...}` envelope has `status:"completed"` but a non-null `failure`, so it keeps the normal
  error card with the bounded message. This also fixes the same latent issue for a failed
  `show_image` (a rendering fix, not a functional change).
- Completed `show_image` keeps the image icon; completed `send_file` renders a compact action card
  with a file icon, the tool label, and the sanitized file name parsed from the metadata envelope. It
  never renders the raw JSON output.
- `HANSE_TOOL_LABELS` gains `send_file: "Send file"` (and optionally `show_image: "Show image"`) in
  `assets/chat-core.js`.

The synthetic file part is rendered by the existing card:
`kind:"image"` shows the large image preview; `video`, `pdf`, and `file` show the compact icon card
with the name, size/kind, optional caption, and a Download link. `send_file` of a safe image therefore
renders as an image, which is acceptable and consistent.

### D8 - Retention and cleanup

- **Attached files** are deleted with the session through `deleteSessionAgentMedia`, which already
  runs on every session deletion path and removes both DB rows and final/temp files. No new deletion
  hook is added for the common path; tests extend the existing cleanup contract to `send_file` rows.
- **Staged files**: during reconcile, the staged-row loop order is fixed: skip active ids; if
  `tool='send_file'` and `created_at` is at least 24 hours old, remove the row plus final/temp files
  and continue; then apply the existing 15-minute age floor; then keep a finalized reservation whose
  size matches; otherwise repair the broken reservation. The TTL check must run **before** the
  `finalSize === row.size` continue in `src/agent-media/reconcile.ts:76-87`, or a normal finalized
  staged file would never expire. Because the pass runs at startup and once daily, a file becomes
  eligible at 24 hours and is removed on the next daily pass (up to ~48 hours).
- **`show_image` staged rows** keep the existing durable behavior; the owner explicitly kept it.
- **Missing files** are marked `missing` on download or reconcile and excluded from quota.
- **Orphan files** without a row are swept after 24 hours by the existing pass.
- **App/project deletion** keeps the whole-directory removal plus `agent_media.app_id` cascade.
- **Out-of-band deletion / compaction (recorded residual).** A session deleted directly through
  opencode/the IDE bypasses the Hanse cleanup call sites; its attached rows/files persist until
  app/project deletion (quota-bounded). An attached row whose message is dropped by compaction is not
  deleted while the session lives, but a later Hanse session deletion removes it through
  `deleteSessionAgentMedia`; otherwise it persists until app/project deletion. `show_image` has the
  same pre-existing gap; a future session-existence sweep can close both.
- **Attach racing a session delete (recorded residual).** `deleteSessionAgentMedia` reads then deletes
  rows while `attachAgentMedia` independently updates `staged → attached`. An attach that commits
  after the delete read can leave an attached row for a deleted session. This is pre-existing for
  `show_image` and is low probability; serializing attach with session deletion or a session-existence
  sweep is future work. For `send_file`, a copy that stays staged is still removed by the TTL.

### D9 - Failure semantics

| Failure | Behavior |
| --- | --- |
| File delivery not configured | `{ok:false, code:"file_unavailable"}`; no row/file. |
| Path outside allowed roots | `{ok:false, code:"path_outside_app"}`; no row/file. |
| Symlink target outside a root | `path_outside_app`; if the final open refuses a symlink/non-regular file, `file_unreadable`. |
| Directory, socket, or unreadable target | `file_unreadable`. |
| Empty file | `file_empty_file`. |
| File over 500 MiB | `file_too_large`; no copy. |
| Final size differs from the reservation | `file_size_mismatch`; row/temp/final removed. |
| Quota exceeded | `file_quota_exceeded`. |
| Busy | `file_busy`; caller may retry later. |
| Storage failure | `file_storage_error`; temp removed. |
| Tool succeeds, no browser stream | Row stays `staged`; the next history read attaches it. If it never attaches, the 24-hour staged TTL removes it. |
| Association sees a different message for the same media | `conflict`: skip the synthetic part; log a warning. |
| Association sees a missing file | `missing`: emit a synthetic part with `state:"missing"`; do not bind. |
| File disappears after attachment | Download marks `missing`; the card shows the missing placeholder; `404`. |
| Safe image larger than 20 MiB via `send_file` | Stored and downloadable; effective kind is `file`, so the card is compact and the response is `attachment`; never an inline `<img>`. |
| MCP client times out during a long copy | The copy may finish with no tool result; the row stays staged and the 24-hour TTL removes it. The bridge timeout is 600 s; a 500 MiB local copy is expected well inside it. |
| Session deleted | `deleteSessionAgentMedia` removes attached rows/files from every Hanse-initiated deletion path. A copy racing the delete stays staged and is removed by the 24-hour TTL. An attach that commits after the delete read is the recorded D8 residual. |
| Session deleted outside Hanse | Attached rows/files persist until app/project deletion (recorded D8 residual, shared with `show_image`). |
| Message compacted | The attached row/file persists until a later Hanse session deletion or app/project deletion (recorded D8 residual). |
| Active copy during reconcile | The active-id set skips the row/temp. |
| Concurrent operator upload + `send_file` | Both reserve under the shared per-app upload/quota lock. |
| `send_file` input path | Removed before bounding/projection; the tool part carries no host path. |

### D10 - Security

| Threat | Mitigation |
| --- | --- |
| Path traversal / symlink escape | Same `..` rejection, `realpath`/containment, `lstat`, `O_NOFOLLOW`, and fd identity checks as `show_image`; the copy reads the verified fd, never `copyFile(path)`. Directory-component swap remains the same accepted residual risk as images. |
| Credential exfiltration | Allowed roots are only the app directory, `<appRoot>/tmp`, and `<appRoot>/attachments`. Provider `auth.json`, the managed git credential directory, the MCP token, and the opencode password are outside the allowlist. This is the app's own file access boundary, not a general credential boundary. |
| Stored XSS / active content | For agent media, any MIME may be stored, but only PNG/JPEG/GIF/WebP at or below 20 MiB are served `inline` on the agent-media route; larger images, SVG, HTML, PDF, video, and everything else are served with `content-disposition: attachment` and `nosniff`. Operator attachment routing is unchanged. |
| Cross-app access | The app comes only from the verified bearer token; every DB lookup includes `app_id`; foreign ids are `404`. |
| Base64/host-path leakage | The tool returns metadata only; the synthetic part uses a same-origin download URL and a sanitized name; `state.input.path` is redacted in live and history. |
| Resource exhaustion | 500 MiB per file, 1 concurrent copy per app, 1 GiB global in-flight, 5 GiB durable quota reservation, streaming copy, 24-hour staged TTL, orphan sweep. |
| CSRF | The download route is a safe GET; the tool is agent-token-only; no new browser mutation route. |
| Message spoofing | The synthetic part is created by the server after parsing the trusted tool output and verifying the media row; the model cannot inject a URL. |
| Media self-tamper | Accepted residual risk: `<appRoot>/agent-media` is inside the app-writable agents bind, so the agent can read or modify its own published file after the tool returns. The download verifies size only. Moving the store under `mounts` or adding a content hash is future hardening. |
| Hard links | Accepted residual risk: a hard link inside an allowed root is not detected by path allowlists. |

## 6. Interfaces

### 6.1 MCP tool

See D1. Success and failure use the shared text envelope; the tool never throws.

### 6.2 Database

Migration v30 adds `kind` and `tool` to `agent_media` (D2). No other schema change.

### 6.3 Download

Existing `GET|HEAD /api/apps/:app/agent-media/:id?project=<projectId>` with generic error text; no
Range.

### 6.4 Projection

Existing synthetic `type:"file"` part, now built from the **effective `view()`** fields
(`kind`/`mode`/`inline`/`origin`/`state`/`caption`), not the raw row. Live and history projection
recognize both `show_image` and `send_file` and share the deterministic `prt_<id>` part. This is an
additive server projection change, not "no client projection change".

### 6.5 UI contract

`AttachmentView` already supports `kind:"video"|"pdf"|"file"` and `origin:"agent"`.
`ChatAttachmentCard` is unchanged. `attachmentViewFromFilePart` changes per D5: it prefers a valid
`metadata.kind` only when `metadata.origin === "agent"`, keeps the MIME-first rule otherwise, and
honors `metadata.inline` (default `true`). This is required for the large-image file card and the
non-image "File only" label.

## 7. Testing

- `test/agent-file-mcp.test.ts` (or extend `agent-media-mcp.test.ts`) - `send_file` appears in
  `tools/list`; success envelope; both `hanse_send_file` and `send_file`; app-token binding; no bytes
  or host path in the result; `file_unavailable` without the media store; a 501 MiB sparse source is
  rejected before any copy; empty/unreadable/outside-root failures.
- `test/agent-file.test.ts` (or extend `agent-media.test.ts`) - shared ingestion policy, any MIME
  accepted, kind stored, 500 MiB size gate, shared quota reservation, file admission 1 per app /
  1 GiB global, copy from the verified fd, final-size mismatch cleanup, and `view()` returning the
  effective `file`/`inline:false` for a >20 MiB safe image while a 20 MiB image stays
  `image`/`inline:true`.
- `test/agent-media-projection.test.ts` - `send_file` synthetic part in live and history for
  image/video/pdf/file kinds; `origin` and the effective kind/mode/inline copied from the view;
  source path redaction; no data URL; deterministic id; dedupe; missing state.
- `test/agent-media-http.test.ts` - non-image `content-disposition: attachment`; safe image `inline`;
  a safe image MIME with `row.size > MAX_AGENT_IMAGE_BYTES` returns `attachment` while exactly
  20 MiB returns `inline`; HEAD without body; 404 cross-app/staged; missing file marks the row; no
  Range.
- `test/agent-media-cleanup.test.ts` - session deletion removes `send_file` rows/files on every path;
  app/project removal; staged `send_file` older than 24 h removed; staged `show_image` kept.
- `test/ui/chat-tools.test.ts` or `chat-image-card.test.ts` - compact `send_file` action card (no raw
  JSON), a failed `{ok:false}` envelope renders the error card (not the compact success card),
  non-image agent card with Download, a 20 MiB PNG renders the image card, a 25 MiB PNG renders the
  file card, `attachmentViewFromFilePart` honors agent-origin `metadata.kind`/`metadata.inline`, and a
  legacy operator row with null `kind` still derives `image` from its MIME.
- `test/ui/chat-page.test.ts` / E2E chat fixture - a synthetic `send_file` part renders in the feed.
- Additional server cases: an in-root symlink is accepted while an escape is rejected; the staged TTL
  loop order (send_file >24 h removed, show_image >24 h kept, fresh send_file kept); `file_busy` leaves
  no temp/final; quota contention between an operator upload and `send_file`; download error text is
  generic and `markAgentMediaMissing` is scoped by `app_id`; migration v30 flags and `COLUMNS` include
  the new fields.
- Browser QA: extend `docs/design/chat-qa.mjs` with an agent PDF card and an agent image, at 390/1440
  dark/light, no console/page errors.

Verification commands (every phase):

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

## 8. Delivery sequence

### Phase A - store, tool, download, cleanup

- Migration v30 (flags, `COLUMNS`, list queries, test fixtures) and `AgentMediaRow`/insert changes.
- Shared ingestion refactor with the `send_file` policy, shared caption/path constants, extended
  error-code union, file limits/admission, and the aligned tool-listing condition.
- `send_file` tool declaration, `tools/list`, and dispatch.
- Generic download error text, `markAgentMediaMissing` app scoping, large-image disposition, and no
  Range.
- Reconcile 24-hour staged `send_file` TTL in the specified loop order.
- Server tests (MCP, storage, HTTP, cleanup).

### Phase B - projection and UI

- Generic media helpers and live/history `send_file` association.
- `view()` effective kind/mode/inline and the client `attachmentViewFromFilePart`
  `metadata.kind`/`metadata.inline` precedence.
- `ToolPart` compact file card with the `failure === null` guard and the `send_file` label.
- Client/projection/UI tests, browser QA, E2E.
- Update `docs/current-state.md`, README feature text, and the design/plan indexes.

The stage is complete when both phases pass all gates.

## 9. Owner decisions

Collected on 2026-12-01 (recorded in [`docs/open-questions.md`](../open-questions.md)):

1. **Per-file limit** - 500 MiB.
2. **Quota** - keep the existing shared 5 GiB per-app attachment quota; agent files count against it.
3. **File types** - any file; non-images are opaque downloads, only the four safe image MIME types are
   inline.
4. **Store** - reuse `agent-media` under the app-writable agents root; the existing self-tamper
   residual risk is accepted for this stage.
5. **Staged cleanup** - remove a never-attached `send_file` copy after 24 hours; keep `show_image`
   staged behavior unchanged.
6. **Range** - no Range/resumable download in v1.
7. **Tool name** - `send_file`, exposed as `hanse_send_file`.
8. **Large safe images** - inline preview only up to 20 MiB; a larger safe image is forced to the
   compact file card and `content-disposition: attachment`. 2026-12-01 (after design review M5).

## 10. Acceptance criteria

- An agent calls `send_file` on a regular file in its workspace; a downloadable file card appears
  exactly once in the producing assistant message live and after a reload.
- A file over 500 MiB, an empty file, a directory, a symlink escape, and a path outside the allowed
  roots return a stable failure and create no row or file.
- The operator downloads the stored file's bytes (size verified, content not); a PDF/SVG/HTML response
  is `attachment`, a safe image up to 20 MiB is `inline`, a larger safe image is `attachment`, and a
  foreign or staged id is `404`.
- A 25 MiB PNG sent through `send_file` renders as a compact file card, never an inline `<img>`.
- A session that sent a file is deleted through manual delete, delete-if-empty, pending recovery, and
  the sweep; its rows and files are gone and the quota is released. App/project deletion removes the
  remaining agent-media directory and rows. The recorded attach-vs-delete race and out-of-band
  deletion/compaction are the only residuals.
- A never-attached `send_file` copy becomes eligible at 24 hours and is removed by the next daily
  reconcile (up to ~48 hours); a staged `show_image` image is not.
- The shared 5 GiB quota, 1 concurrent copy per app, and 1 GiB global in-flight budget are enforced.
- No host path or data URL appears in the tool part, synthetic part, history payload, or download
  headers.
- All verification commands pass, including `npm run test:e2e`.

## 11. Review

### Round 1 - `oracle` - PASS WITH FIXES (2026-12-01)

The independent review found no blocking (unimplementable) flaw. It verified the migration SQL, the
streamed copy, the shared quota, the human-only route, the Hanse deletion hooks, and the existing
non-image card. The following findings were folded into this revision:

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| M1 | Major | A failed `send_file` returns `{ok:false}` as a completed MCP result, so the compact card would hide the error. | D7 now requires `failure === null` for the compact card and a UI test for the failure envelope. |
| M2 | Major | R8/AC "exact copied bytes" contradicted the accepted self-tamper residual. | R7/R8/AC now say the stored bytes are served and size is verified, not content; D10 records the residual. |
| M3 | Major | R9 claimed all symlinks are rejected; an in-root symlink is resolved and allowed. | R9 now says symlink escapes are rejected; in-root symlinks are resolved; a test is added. |
| M4 | Major | The TTL branch would be skipped by the existing `finalSize === row.size` continue, and "after 24 h" ignores the daily cadence. | D8 specifies the loop order and the next-daily-pass cadence; Q5/AC are reworded. |
| M5 | Major | A 500 MiB safe image would render inline as `<img>`. | Owner decision: inline only up to 20 MiB; larger images are effective `file`, attachment disposition; D4/D6/D7 add the guard and tests. |
| M6 | Major | Non-image agent files would be labeled "Inline" because the client hardcodes `inline:true`. | `view()` sets mode/inline by kind; `attachmentViewFromFilePart` honors `metadata.kind`/`metadata.inline`; D5/D7. |
| M7 | Major | Attached rows whose message is compacted or whose session is deleted outside Hanse are never removed while the session/app lives. | R7 is scoped to Hanse paths; D8 records the out-of-band/compaction residual. |
| M8 | Major | Attach racing session delete can leave an attached row for a deleted session. | D8/D9 record the residual; a copy left staged is still TTL-removed. |
| m1 | Minor | `COLUMNS`/insert/test fixtures and migration flags were underspecified. | D2 now names them and the v29-style flags. |
| m2 | Minor | `kind` may be redundant with MIME. | D2 justifies keeping `kind` and `tool`. |
| m3 | Minor | Tool-listing gating is asymmetric. | D4 unifies the listing condition (`db` included). |
| m4 | Minor | Error/constant plumbing was underspecified. | D3/D4 extend the error union and share caption/path constants. |
| m5 | Minor | No `send_file` tool label. | D7 adds `send_file: "Send file"`. |
| m6 | Minor | The legacy raw session stream does not synthesize agent media. | D5 records the pre-existing parity gap. |
| m7 | Minor | Test-plan gaps. | Section 7 adds the failure card, in-root symlink, TTL order, large image, busy/no-temp, quota contention, download-genericity, and migration cases. |
| m8 | Minor | Download error text was image-specific and `markAgentMediaMissing` was not app-scoped. | D6 makes the text generic and scopes the mark by `app_id`. |
| m9 | Minor | A long copy holds the MCP request open; the client timeout was unverified. | D9 records the 600 s bridge bound and the TTL fallback for a timed-out copy. |

No further owner fork remains after M5.

### Round 2 - `oracle` - PASS WITH FIXES (2026-12-01)

The focused delta review confirmed the M1-M8 fixes are functionally sound and found one documentation
contradiction plus five precision gaps, all folded:

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| D1 | Major | §6.4/§6.5 still said "no client projection change" / "`attachmentViewFromFilePart` unchanged", contradicting D5/D7 and the M5 guard; §6.4 said kind/mode come "from the row" instead of the effective view. | §6.4/§6.5 now describe the additive projection and the client rule; §6.4 says effective `view()` fields. |
| D2 | Minor | No server test for the >20 MiB safe-image route guard or a real `view()` effective kind. | Section 7 adds the HTTP boundary test (20 MiB inline, >20 MiB attachment) and the `view()` test. |
| D3 | Minor | D5's synthetic-field list omitted `origin`, on which the client rule depends. | D5 now lists `view.origin` and marks it load-bearing. |
| D4 | Minor | R7 omitted the attach-vs-delete race; D8/D9 said compacted rows persist until app/project deletion, ignoring a later Hanse session deletion. | R7 now names all three residual classes; D8/D9 distinguish out-of-band deletion from compaction. |
| D5 | Minor | R8/R13/D10 over-broadly claimed only safe images <=20 MiB are ever inline, while operator attachments allow 25 MiB inline. | The statements are scoped to the agent-media/`send_file` route; operator behavior is explicitly unchanged. |
| D6 | Minor | `file_unavailable` was missing from `AgentMediaErrorCode`/D9. | D4 and D9 now include it. |

No decision-incomplete owner item remains. Effort to fold: quick (documentation and test-plan edits).
