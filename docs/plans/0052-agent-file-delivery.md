# Plan 0052 - Agent file delivery

Status: **implemented**; targeted verification green (journal 0065). Design review PASS WITH FIXES
(`oracle` rounds 1-2, all findings folded); plan review `momus` OKAY. Full-suite/E2E/lint were
blocked by an unrelated concurrent worktree; see the journal.

Design: [`docs/design/agent-file-delivery.md`](../design/agent-file-delivery.md).

## Process binding

| Binding | Value |
| --- | --- |
| Design reviewer | `oracle` (round 1 PASS WITH FIXES; focused round 2 PASS WITH FIXES; all findings folded) |
| Plan reviewer | `momus` (this document) |
| Design doc | `docs/design/agent-file-delivery.md` |
| Design index | `docs/design/README.md` |
| Plan doc | `docs/plans/0052-agent-file-delivery.md` |
| Plan index | `docs/plans/README.md` |
| Journal | `docs/journal/0065-agent-file-delivery.md` + `docs/journal/README.md` |
| Open questions | `docs/open-questions.md` (stage 0052 decisions closed) |
| Language | English (docs, code, comments) |
| Commit policy | One coherent stage commit (code + tests + docs + record). The owner authorized the commit. Do not push unless explicitly asked. Do not stage another stage's uncommitted files. |

### Owner decisions (closed 2026-12-01)

1. Per-file limit: 500 MiB.
2. Keep the existing shared 5 GiB per-app attachment quota; agent files count against it.
3. Any file type; non-images are opaque downloads, only the four safe image MIME types are inline.
4. Reuse `agent-media` under the app-writable agents root; the existing self-tamper residual is
   accepted.
5. Staged `send_file` copies expire after 24 hours; `show_image` staged behavior is unchanged.
6. No Range/resumable download in v1.
7. Tool name `send_file`, exposed as `hanse_send_file`.
8. Safe images render inline only up to 20 MiB; a larger safe image is forced to the file card and
   `content-disposition: attachment`.

### Invariants

| ID | Invariant |
| --- | --- |
| T1 | `send_file` accepts only a path and copy metadata; no file bytes travel through the MCP body. |
| T2 | The copied file is streamed from the verified source fd; the coordinator never buffers the whole file. |
| T3 | A `send_file` row is `staged` until a completed tool part binds it to `(session, message, part)`; attach is idempotent and never rebinds. |
| T4 | A `send_file` row counts against the shared 5 GiB per-app quota from the staged reservation until deletion or `missing`. |
| T5 | Every normal Hanse-initiated session deletion path removes attached `send_file` rows and their final/temp files. App/project deletion removes the state directory and cascades rows. The attach-vs-delete race, out-of-band deletion, and compaction are recorded residuals. |
| T6 | A non-active staged `send_file` row older than 24 hours is removed by reconcile before the valid-staged `continue`; a staged `show_image` row is never removed by that TTL. |
| T7 | Only `image/png`, `image/jpeg`, `image/gif`, and `image/webp` at or below 20 MiB are served `inline`; every other file, including a larger safe image, is `attachment` with `nosniff`. |
| T8 | A safe image larger than 20 MiB has effective kind `file` in both the synthetic part and the client card. |
| T9 | The synthetic part id is deterministic (`prt_<mediaId>`), and live plus history projection never yields a duplicate card. |
| T10 | No host path or data URL appears in the tool part, synthetic part, history payload, or download headers. |
| T11 | `show_image` keeps its 20 MiB cap, image-only admission, durable staged rows, and download behavior. |
| T12 | There is no new environment setting, route, dependency, or SPA style block. |

### Non-goals

- Range/resumable downloads or a resumable upload protocol.
- A separate quota, store, table, or UI quota meter.
- Multi-file delivery, archives, or automatic zip.
- File preview/rendering for non-image kinds.
- Content hashing, malware scanning, or execution.
- Master-agent support.
- Telegram delivery.
- Fixing the pre-existing attach-vs-delete race or out-of-band session deletion/compaction; both are
  recorded residuals.

### Contract freeze

Freeze these names and shapes before Phase A; later phases must not rename them.

```ts
// src/agent-media/types.ts
export const MAX_AGENT_FILE_BYTES = 500 * 1024 * 1024;
export const MAX_CONCURRENT_AGENT_FILES_PER_APP = 1;
export const MAX_GLOBAL_INFLIGHT_AGENT_FILE_BYTES = 1024 * 1024 * 1024;
export const AGENT_FILE_STAGED_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_AGENT_MEDIA_CAPTION = 200;
export const MAX_AGENT_MEDIA_PATH = 2048;

export type AgentMediaTool = "show_image" | "send_file";
export type AgentMediaRow = {
  // existing fields plus:
  kind: "image" | "video" | "pdf" | "file";
  tool: AgentMediaTool;
};
export type AgentMediaErrorCode =
  | /* existing image codes including image_unavailable */
  | "file_unavailable"
  | "file_unreadable"
  | "file_empty_file"
  | "file_too_large"
  | "file_size_mismatch"
  | "file_quota_exceeded"
  | "file_busy"
  | "file_storage_error";

// src/agent-media/service.ts
export class AgentMediaService {
  view(row: AgentMediaRow): AttachmentView;
  attach(appId: string, id: string, sessionId: string, messageId: string, partId: string): AgentMediaAttachResult;
  showImage(input: { path: string; caption?: string }): Promise<AgentMediaResult>;
  sendFile(input: { path: string; caption?: string }): Promise<AgentMediaResult>;
}
```

```sql
-- migration v30, after v29
ALTER TABLE agent_media ADD COLUMN kind TEXT NOT NULL DEFAULT 'image'
  CHECK (kind IN ('image', 'video', 'pdf', 'file'));
ALTER TABLE agent_media ADD COLUMN tool TEXT NOT NULL DEFAULT 'show_image'
  CHECK (tool IN ('show_image', 'send_file'));
```

Effective kind rule, used by `view()`, the synthetic part, and the download disposition:

```ts
const effectiveKind =
  row.kind === "image" && row.size > MAX_AGENT_IMAGE_BYTES ? "file" : row.kind;
const mode = effectiveKind === "image" ? "inline" : "file";
const inline = effectiveKind === "image";
```

Client transport rule in `assets/chat-core.js` `attachmentViewFromFilePart`:

```ts
const kind =
  metadata.origin === "agent" && ATTACHMENT_KINDS.has(metadata.kind)
    ? metadata.kind
    : mime.length > 0
      ? attachmentKindForMime(mime)
      : ATTACHMENT_KINDS.has(metadata.kind)
        ? metadata.kind
        : "file";
const inline = metadata.inline === undefined ? true : metadata.inline === true;
```

The `origin === "agent"` guard is required: legacy operator attachment rows can have a null `kind`
(`attachmentView` falls back to `"file"` at `src/attachments/views.ts:49`) while the MIME still
identifies an image, so a global metadata-first rule would regress those cards.

MCP tool:

```json
{
  "name": "send_file",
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

---

## Phase A - Store, tool, download, cleanup

**Goal:** `send_file` works end-to-end on the server: copy, quota, admission, download, and cleanup.
Projection/UI stays unchanged in this phase (the file is not visible in chat yet).

**Files:** `src/store/migrations.ts`, `src/agent-media/types.ts`,
`src/agent-media/store.ts`, `src/agent-media/service.ts`, `src/agent-media/active.ts`,
`src/agent-media/reconcile.ts`, `src/mcp/ssh-protocol.ts`, `src/http/agent-media.ts`,
`test/agent-media*.test.ts` (extend) or `test/agent-file*.test.ts` (new).

**Work items**

A1. Add migration v30 with the two `ALTER TABLE` statements and
`backwardCompatible: true, requiresExclusive: false` (match v29).
- Update `COLUMNS` in `src/agent-media/store.ts:8-11` to select `kind` and `tool`.
- Add `kind`/`tool` to `AgentMediaRow`, `InsertStagedInput`, and the `INSERT` in
  `insertStagedAgentMedia`.
- Update every test fixture that calls the insert to pass both fields.
- Verify `npm run typecheck` before continuing.

A2. Add the constants from the contract; extend `AgentMediaErrorCode` with the `file_*` codes.
- Add `MAX_AGENT_MEDIA_CAPTION`/`MAX_AGENT_MEDIA_PATH` and use them in the shared caption/path
  validation.
- Parameterize `AgentMediaAdmission` with `(maxPerApp, maxGlobalBytes)`; export the existing
  `agentMediaAdmission` (2 / 64 MiB) and the new `agentFileAdmission` (1 / 1 GiB). Keep
  `activeAgentMediaIds` shared.

A3. Refactor `AgentMediaService.showImage` into a shared private `#ingest(input, policy)` with
`showImage` and `sendFile` wrappers.
- `policy` carries `tool`, `maxBytes`, the MIME admission rule, the admission controller, and the
  error-code mapping.
- `#resolveSource(path, policy)` keeps the existing path mapping, `resolveWithinRoot`, lstat/
  `O_NOFOLLOW`/fstat identity, empty-file rejection (tool-specific code), size cap, and 512-byte
  positional MIME sniff. It returns the sniffed `kind` as well as `mime`. `show_image` requires image
  kind + `isInlineSafeMime`; `send_file` accepts any sniffed kind.
- Reserve admission, then under `appQuotaLocks` check
  `reservedAttachmentBytes(appId) + size > ATTACHMENT_QUOTA_BYTES`, insert the staged row with
  `kind`/`tool`, release the lock, copy the verified fd with the existing pipeline/fsync/rename,
  verify the final size, and `touchAgentMedia`.
- On failure delete the row and temp/final; always release admission/active id and close the fd.
- `view(row)` applies the effective-kind/mode/inline rule from the contract.
- `showImage` returns the existing `image_*` codes; `sendFile` returns `file_*` codes.

A4. Add `SEND_FILE_TOOL` to `src/mcp/ssh-protocol.ts` and share the `AgentMediaService` construction.
- The listing condition for both tools is `agentsHome && manager && getProjects && db`; list both or
  neither.
- Dispatch `send_file` before preview/skill/ssh; parse `path`/`caption`; return
  `textResult(result)`.
- Without the dependencies return `{ok:false, code:"file_unavailable", message:"file delivery is not configured"}`.

A5. Generalize `src/http/agent-media.ts`.
- Error text becomes `file not found`; keep `code:"agent_media_not_found"`.
- `content-disposition` is `inline` only when `isInlineSafeMime(row.mime) && row.size <= MAX_AGENT_IMAGE_BYTES`;
  otherwise `attachment`.
- Change `markAgentMediaMissing(db, appId, id, now)` to scope by `(app_id, id)` and update both
  callers: `src/http/agent-media.ts:103` and `src/agent-media/reconcile.ts:93` (the latter passes
  `row.appId`).
- Keep GET/HEAD, streamed body, `nosniff`, and no Range.

A6. Add the staged `send_file` TTL to `src/agent-media/reconcile.ts`.
- In the staged row loop, after the active-id skip and before the 15-minute age floor:
  `if (row.tool === "send_file" && age(now, row.createdAt) >= AGENT_FILE_STAGED_TTL_MS) { removeStagedAgentMedia(...); repaired += 1; continue; }`.
- Keep the existing 15-minute repair and size-match behavior for the other rows; `show_image` staged
  rows remain durable.

A7. Extend the cleanup contract tests. No production change is expected:
`deleteSessionAgentMedia` already runs on the HTTP manual/delete-if-empty paths, pending recovery, and
both sweep paths; app/project deletion removes the state directory and cascades rows.

**Tests (Phase A)**

- Migration v30: columns/defaults/CHECKs, existing rows backfill, bad values rejected, `COLUMNS`
  round-trip, migration flags.
- `sendFile`: any MIME accepted; kind stored; 500 MiB cap boundary (501 MiB sparse source rejected
  before copy); empty/directory/unreadable/outside-root failures; in-root symlink accepted and
  escape rejected; file admission `file_busy` with no temp/final; shared quota reservation and
  contention with an operator upload; final-size mismatch cleanup; `view()` returns effective
  `file`/`inline:false` for a >20 MiB safe image and `image`/`inline:true` at exactly 20 MiB.
- MCP: `send_file` listed and dispatched; `hanse_send_file` and bare name; app-token binding; no bytes
  or host path in the result; `file_unavailable` without the store.
- Download: non-image `attachment`; 20 MiB image `inline`; 25 MiB image `attachment`; HEAD; 404
  cross-app/staged; missing file marks the row with the app-scoped call; no Range.
- Cleanup: session deletion removes `send_file` rows/files on every Hanse path; app/project removal;
  staged `send_file` >24 h removed; staged `show_image` >24 h kept; fresh `send_file` kept.

**Acceptance:** the new server tests and the existing agent-media/attachments tests pass; no UI or
projection change; `npm run typecheck` and `npm run lint` pass.

---

## Phase B - Projection, UI, and record

**Goal:** a `send_file` result appears as a downloadable file card live and in history, exactly once,
with the correct kind and failure behavior.

**Files:** `src/agent-media/projection.ts`, `src/opencode/events.ts`,
`src/attachments/projection.ts`, `ui/components/chat/ToolPart.vue`, `assets/chat-core.js`,
`test/agent-media-projection.test.ts`, `test/ui/chat-tools.test.ts`,
`test/ui/chat-image-card.test.ts`, `test/ui/chat-page.test.ts`, `docs/design/chat-qa.mjs`.

**Work items**

B1. Rename the media helpers generically in `src/agent-media/projection.ts`:
`normalizeCoordinatorToolName`, `isAgentMediaTool` (both tool names), `parseAgentMediaEnvelope`,
`redactAgentMediaPath`, `syntheticAgentMediaPart`.
- `syntheticAgentMediaPart` uses `view.kind`, `view.mode`, `view.inline`, `view.origin`, `view.state`,
  and the optional caption; part id remains `prt_<id>`. `origin:"agent"` is load-bearing for the
  client's metadata-kind precedence.
- Update `src/opencode/events.ts` (`attachAgentMedia`, seen set keyed by `messageID:mediaId`, synthetic
  event) and `src/attachments/projection.ts` (history append/dedupe).

B2. Update `assets/chat-core.js`:
- `attachmentViewFromFilePart` prefers a valid `metadata.kind` over the MIME-derived kind **only when
  `metadata.origin === "agent"`**, keeps the existing MIME-first rule for every other origin, and
  honors `metadata.inline` (default true).
- Add `send_file: "Send file"` to `HANSE_TOOL_LABELS` (and optionally `show_image`).
- Keep `safeAttachmentUrl` unchanged.

B3. Update `ui/components/chat/ToolPart.vue`:
- Recognize both tools with `normalizeToolName`.
- Compact branch: `isAgentMediaTool && status === "completed" && failure === null`.
- `show_image` keeps the image icon; `send_file` uses a file icon and the sanitized name from the
  metadata envelope. A `{ok:false}` envelope uses the normal error card.
- No SFC `<style>` block; reuse existing tool-call classes.

B4. Tests and QA:
- Projection: `send_file` synthetic part in live and history for image/video/pdf/file; `origin` and
  effective kind/mode/inline copied from the view; source path redaction; no data URL; deterministic
  id; dedupe; missing state; `show_image` unchanged.
- UI: compact `send_file` success card; failed envelope renders the error card; 20 MiB PNG image card;
  25 MiB PNG file card; non-image card with Download; `attachmentViewFromFilePart`
  agent-origin metadata precedence; a legacy operator row with null `kind` still derives `image` from
  its MIME; `show_image` regression.
- E2E: a synthetic `send_file` part renders in the chat feed.
- Browser QA: agent PDF card and agent image at 390/1440 dark/light, no console/page errors.
- Docs: update `docs/current-state.md` (chat/agent media section), README feature text, design/plan
  indexes; write `docs/journal/0065-agent-file-delivery.md` and update the journal index.

**Acceptance:** a `send_file` PDF appears exactly once in the same assistant message live and after a
reload; the card downloads the stored bytes; a 25 MiB PNG is a file card; a failed call renders the
error card; `show_image` behavior is unchanged; all verification commands pass.

---

## Verification

Run after each phase and before the commit:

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

## Risks and rollback

| Risk | Mitigation |
| --- | --- |
| Migration v30 data/default errors | Constant defaults backfill existing rows; add a temporary-DB migration test; forward-only rollback leaves unused columns (safe for older code). |
| 500 MiB copy blocks the MCP request | Stream from the verified fd; the stdio→HTTP bridge bounds the call at 600 s; a timed-out copy leaves a staged row that the 24 h TTL removes. |
| Quota overshoot under concurrency | Admission + `appQuotaLocks` + durable staged row before the copy; test operator upload vs `send_file` contention. |
| Large image in the browser | Effective kind `file` and `attachment` disposition above 20 MiB; test 20 vs 25 MiB. |
| Self-tamper after send | Accepted residual; download verifies size only; future content hash or mounts store. |
| Attach racing session delete / out-of-band deletion | Recorded residuals; normal Hanse paths tested; copy left staged is TTL-removed. |
| show_image regression | Phase A/B tests include the existing image behavior; the only intentional UI change is the failed-envelope error card. |

Rollback: revert the code and UI; the v30 columns are additive and harmless to the previous code. No
route, env, or data deletion is required.

## Review

`momus` round 1 **OKAY** (2026-12-01): every referenced file, line range, constant, and verification
command was checked against the working tree and matched; both phases are startable; the test/QA
coverage is concrete enough to execute. No blocking issues. The only note is that the listing gate
adds `db` for `show_image` (a deliberate consistency change; `db` is always present in the real MCP
path).
