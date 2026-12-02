# Stage 0052 - Agent file delivery

Status: implemented; targeted verification green. Full-repository `npm test`/E2E/lint were partially
blocked by an unrelated concurrent stage's uncommitted work in the same worktree (see Verification).

Design: [`docs/design/agent-file-delivery.md`](../design/agent-file-delivery.md).
Plan: [`docs/plans/0052-agent-file-delivery.md`](../plans/0052-agent-file-delivery.md).

## Context

An app agent could publish an image explicitly (`show_image`) but had no way to hand the operator a
regular file. Operator uploads are the opposite direction, and opencode tool attachments are
deliberately not mirrored. The new `send_file` MCP tool copies one regular file from the app
workspace, runtime temp, or attachment root into the existing `agent_media` store, binds it to the
assistant message, and renders a downloadable card.

## Owner decisions

Recorded in [`docs/open-questions.md`](../open-questions.md) (stage `0052-agent-file-delivery`):

1. 500 MiB per file; shared 5 GiB per-app attachment quota.
2. Any file type; only PNG/JPEG/GIF/WebP up to 20 MiB render inline, everything else is an opaque
   attachment download.
3. Reuse `agent-media` under the app-writable agents root; the existing self-tamper residual is
   accepted.
4. Never-attached `send_file` copies expire after 24 h; `show_image` staged rows stay durable.
5. No Range/resumable download in v1.
6. Tool name `send_file` (`hanse_send_file`).
7. Safe images render inline only up to 20 MiB; larger images are forced to the compact file card and
   `content-disposition: attachment`.

## What changed

- **Migration v30**: `agent_media.kind` and `agent_media.tool`, constant defaults, CHECKs, v29-style
  `backwardCompatible`/`requiresExclusive` flags. `COLUMNS`, `AgentMediaRow`, and the staged insert
  carry both fields.
- **Service**: shared `#ingest`/`#resolveSource` with `showImage`/`sendFile` policies; 500 MiB file
  cap; any sniffed MIME; shared quota reservation; dedicated file admission (1/app, 1 GiB global);
  effective `view()` kind (`file`/mode `file`/`inline:false` for a >20 MiB safe image); streaming
  verified-fd copy with final-size verification and cleanup.
- **MCP**: `send_file` schema, listing next to `show_image` (both require the media store, manager,
  projects, and DB), dispatch, `file_unavailable`, and metadata-only results.
- **Download**: existing human-only agent-media route now uses generic `file not found` text, scopes
  missing marking by `app_id`, serves `inline` only for safe images at or below 20 MiB, and keeps GET/
  HEAD/no-Range.
- **Cleanup**: reconcile removes a non-active staged `send_file` older than 24 h before the
  size-match continue; `show_image` staged rows remain durable. Session/app/project deletion keeps
  the existing `agent_media` cleanup and cascade.
- **Projection/UI**: generic live/history media helpers now recognize both tools, append the
  deterministic `prt_<id>` synthetic part from the effective view, and redact the media path.
  `attachmentViewFromFilePart` prefers agent-origin `metadata.kind`, honors `metadata.inline`, and
  keeps MIME-first for operator parts; `ToolPart` shows a compact card for both tools only when
  `status === "completed" && failure === null`; `send_file` gets a file icon and the sanitized name.
- **Docs/indexes**: README feature line, `docs/current-state.md` schema/agent-file sections, design/
  plan indexes, and this record.

## Verification

- Targeted Phase A server tests: 91 passed (`agent-file`, `agent-file-mismatch`, `agent-media`,
  `agent-media-mcp`, `agent-media-projection`, `agent-media-http`, `agent-media-cleanup`,
  `migrations`, `migrate-cli`, `commands`).
- Targeted Phase B tests: 43 passed (`agent-media-projection`, `chat-stage-c-client`,
  `chat-tools`, `chat-image-card`).
- `npm run typecheck`, `npm run typecheck:ui`: pass.
- `npm run build`, `npm run check:ui`, `npm run check:sensitive`: pass.
- `biome check` on every changed file: pass.
- Full `npm test` was attempted twice. It found one real collateral failure from the new migration
  (`test/skills-store.test.ts` expected 18 applied migrations from v11; now 19) which is fixed, and
  then timed out under full-suite load with unrelated 15 s/10 s timeouts in `app-events`,
  `slash-commands`, and `chat-stage-a`; those tests pass individually (the two timeout cases pass
  with an explicit 60 s test/hook timeout).
- `npm run test:e2e` was attempted; it timed out after 93 of 161 tests with two unrelated
  `skills.spec.ts` failures in the shared dirty worktree. No dedicated `send_file` E2E scenario was
  added; the projection and card are covered by unit/UI tests.
- `npm run lint` is blocked by the concurrent stage's untracked `docs/design/overview-variants/`
  files (10 errors, 6 warnings); every file changed by this stage passes `biome check`.

## Residuals

- Content is not hash-verified: the agent can modify its own `agent-media` file after the tool
  returns; the download verifies size only. Moving the store under `mounts` or adding a hash is future
  hardening.
- An attach racing a session delete can leave an attached row for the deleted session; a copy that
  stays staged is removed by the 24 h TTL. Out-of-band session deletion and message compaction can
  also leave attached rows/files until a later Hanse session deletion or app/project deletion.
- No Range/resume; a 500 MiB download is a single stream.
- The legacy raw session SSE path still does not synthesize agent media (shared with `show_image`).
- Hard links inside an allowed root remain an accepted residual.

## Next steps

- Run the full gates in a clean worktree (without the unrelated concurrent stage) and complete the
  dedicated `send_file` browser/E2E scenario.
- Consider a content hash or a coordinator-only store if artifact integrity becomes a requirement.
