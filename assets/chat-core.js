/**
 * Pure chat-core helpers.
 *
 * Browser ESM only: no DOM, network, storage, timers, or Node APIs. The module is also imported
 * directly by Vitest. Store shapes are expressed with JSDoc so they stay plain objects/Maps at
 * runtime.
 *
 * @typedef {"text" | "reasoning" | "tool" | "step-start" | "step-finish" | "patch" | "file" |
 *   "subtask" | "retry" | "compaction" | "snapshot" | "agent"} PartType
 */

/**
 * @typedef {Object} PartRecord
 * @property {string} id
 * @property {PartType | string} type
 * @property {Record<string, unknown>} data Bounded snapshot as received.
 * @property {boolean} [provisional] Created by a delta before a snapshot arrived.
 * @property {boolean} [partial] Truncated snapshot or omitted event.
 * @property {boolean} [sealed] Set on snapshot/idle for text/reasoning parts.
 * @property {number} version
 */

/**
 * @typedef {"System reminder" | "Background task" | "Task result" | "Continuation" | "System"} OmoKind
 */

/**
 * @typedef {Object} OmoSystemMeta
 * @property {OmoKind} kind
 * @property {"neutral" | "info" | "success" | "warning" | "error"} tone
 * @property {string[]} headers Extracted leading header lines.
 * @property {string} title headers.join(" · "), bounded to 240 characters.
 * @property {string} body Markers stripped and system-reminder tags unwrapped.
 */

/**
 * One attachment as the server projects it (upload, draft, history, or typed event).
 *
 * @typedef {Object} AttachmentView
 * @property {string} id
 * @property {string} name
 * @property {string} mime
 * @property {number} size
 * @property {"image" | "video" | "pdf" | "file"} kind
 * @property {"auto" | "inline" | "file"} mode
 * @property {"draft" | "in_flight" | "sent" | "missing"} state
 * @property {string} downloadURL
 * @property {boolean} inline
 */

/**
 * @typedef {Object} MessageRecord
 * @property {string} id
 * @property {"user" | "assistant"} role
 * @property {string} [parentID] Assistant -> last consumed user message.
 * @property {string} [finish] Assistant finish reason.
 * @property {{ created?: number, completed?: number }} [time]
 * @property {"sending" | "queued" | "accepted" | "unknown" | "failed"} [optimistic] Presentation only.
 * @property {OmoSystemMeta} [system] Derived, never persisted.
 * @property {HandoffMessageMeta} [handoff] Dispatcher-inserted request/reply; renders as an agent message.
 * @property {AttachmentView[]} [attachments] File-only strip; history info.hanse.attachments.
 * @property {string[]} partOrder
 * @property {Map<string, PartRecord>} parts
 * @property {boolean} [classificationPending] Live OMO buffer flag (optional).
 * @property {boolean} [needsReconcile]
 * @property {number} version
 */

/**
 * @typedef {Object} ThreadStore
 * @property {string | null} sessionID
 * @property {number} generation
 * @property {number} turnGeneration Increments on send acceptance and busy/idle.
 * @property {string[]} order
 * @property {Map<string, MessageRecord>} messages
 * @property {string | null} activePromptID Current/active trailing operator row; never in queue.
 * @property {string[]} queue Queued message IDs, chronological; derived, never persisted.
 * @property {Set<string>} openParts
 * @property {Map<string, number>} lastSeqByStream
 * @property {string | null} currentStreamID
 * @property {Map<string, string>} pendingDeltas partID -> unapplied text.
 * @property {{ type?: string } | null} agentStatus
 * @property {"live" | "reconnecting" | "paused" | "connecting"} connection
 */

const INITIATOR_DETECT = /<!--\s*OMO_INTERNAL_INITIATOR\s*-->/;
const INITIATOR_STRIP = /\n*<!--\s*OMO_INTERNAL_INITIATOR\s*-->\s*/g;
const NOREPLY_STRIP = /\n*<!--\s*OMO_INTERNAL_NOREPLY\s*-->\s*/g;
const SYSTEM_REMINDER_TAG = /<\/?system-reminder>/gi;

const VISIBLE_NON_TEXT_TYPES = new Set([
  "tool",
  "reasoning",
  "patch",
  "file",
  "subtask",
]);

const TASK_SUCCESS = Object.freeze({
  kind: "Task result",
  tone: "success",
});
const TASK_ERROR = Object.freeze({
  kind: "Task result",
  tone: "error",
});
const BACKGROUND_WARNING = Object.freeze({
  kind: "Background task",
  tone: "warning",
});
const BACKGROUND_INFO = Object.freeze({
  kind: "Background task",
  tone: "info",
});
const CONTINUATION = Object.freeze({
  kind: "Continuation",
  tone: "neutral",
});
const SYSTEM_REMINDER = Object.freeze({
  kind: "System reminder",
  tone: "neutral",
});
const SYSTEM = Object.freeze({
  kind: "System",
  tone: "neutral",
});

const OMO_TITLE_LIMIT = 240;
const TABLE_MAX_COLUMNS = 16;
const TABLE_MAX_ROWS = 200;
const TABLE_MAX_CELL_CHARS = 2000;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null;
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function asString(value) {
  return typeof value === "string" ? value : undefined;
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Translate an optional injected callback while preserving the standalone English default.
 * @param {unknown} t
 * @param {string} key
 * @param {string} fallback
 * @param {Record<string, unknown>} [params]
 * @param {number} [count]
 * @returns {string}
 */
function localize(t, key, fallback, params, count) {
  if (typeof t === "function") {
    const value =
      count === undefined
        ? params === undefined
          ? t(key)
          : t(key, params)
        : t(key, params ?? {}, count);
    if (typeof value === "string" && value.length > 0) return value;
  }
  return fallback;
}

/**
 * @param {Record<string, unknown>} part
 * @returns {Record<string, unknown>}
 */
function partData(part) {
  const data = part.data;
  return isRecord(data) ? data : part;
}

/**
 * @param {Record<string, unknown>} part
 * @returns {string | undefined}
 */
function partText(part) {
  const data = partData(part);
  return asString(data.text) ?? asString(part.text);
}

/**
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
function isIgnoredPart(part) {
  return part.ignored === true || partData(part).ignored === true;
}

/**
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
function isSyntheticPart(part) {
  return part.synthetic === true || partData(part).synthetic === true;
}

const ATTACHMENT_KINDS = new Set(["image", "video", "pdf", "file"]);
const ATTACHMENT_MODES = new Set(["auto", "inline", "file"]);
const ATTACHMENT_STATES = new Set(["draft", "in_flight", "sent", "missing"]);
const INLINE_ATTACHMENT_KINDS = new Set(["image", "video", "pdf"]);
const MANIFEST_MARKER = "attachment-manifest";
const RESUME_MARKER = "agent-resume";
const SYNTHETIC_READ_PREFIX = "Called the Read tool";
const ATTACHMENT_WARNING_TEXT = Object.freeze({
  attachment_inline_unsupported:
    "This model cannot display this attachment inline; it was sent as a file instead.",
  attachment_inline_too_large:
    "This attachment is too large to send inline; it was sent as a file instead.",
  attachment_capability_unknown:
    "The model capabilities could not be confirmed; the attachment was sent as a file instead.",
  attachment_context_large:
    "This message is large for the model context; it was sent anyway.",
});
const ATTACHMENT_DOWNGRADE_CODES = new Set([
  "attachment_inline_unsupported",
  "attachment_inline_too_large",
  "attachment_capability_unknown",
]);
const STREAM_WARNING_TEXT = Object.freeze({
  stream_limit:
    "Too many live streams are open for this app (8). Close another chat tab, then retry; history still loads here.",
  frame_too_large: "A live update was too large and was skipped; refreshing it from history.",
  delta_too_large: "A very large text update was skipped; refreshing it from history.",
  invalid_json: "A live update could not be read; refreshing from history.",
});

/**
 * The coordinator's synthetic manifest text part is never part of the feed.
 *
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
export function isAttachmentManifestPart(part) {
  if (!isRecord(part)) return false;
  const data = partData(part);
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  return (
    (data.synthetic === true || part.synthetic === true) &&
    metadata !== undefined &&
    metadata.hanse === MANIFEST_MARKER
  );
}

/**
 * The coordinator's auto-resume continuation prompt is model-visible but never part of the feed.
 * Its text part carries `metadata.hanse === "agent-resume"`; the visible `resume_started` notice is
 * the only UI representation.
 *
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
export function isResumeSyntheticPart(part) {
  if (!isRecord(part)) return false;
  const data = partData(part);
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  return metadata !== undefined && metadata.hanse === RESUME_MARKER;
}

/**
 * Text parts the feed never shows: the synthetic attachment manifest, the auto-resume continuation
 * prompt, and opencode's synthetic `Called the Read tool...` text added for `file:` inline parts.
 * They all arrive as `synthetic: true`.
 *
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
export function isHiddenSyntheticTextPart(part) {
  if (!isRecord(part)) return false;
  if (part.type !== "text" && partData(part).type !== "text") return false;
  if (isAttachmentManifestPart(part) || isResumeSyntheticPart(part)) return true;
  if (!isSyntheticPart(part)) return false;
  const text = partText(part);
  return text === undefined || text.startsWith(SYNTHETIC_READ_PREFIX) || text.length === 0;
}

/**
 * @param {unknown} value
 * @returns {"image" | "video" | "pdf" | "file"}
 */
export function attachmentKindForMime(value) {
  const mime = typeof value === "string" ? value.toLowerCase() : "";
  if (
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/gif" ||
    mime === "image/webp"
  ) {
    return "image";
  }
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  return "file";
}

/**
 * Normalize one server attachment view (or a local optimistic clone). Invalid ids are dropped.
 *
 * @param {unknown} value
 * @returns {AttachmentView | null}
 */
export function normalizeAttachment(value) {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  if (id === undefined || id.length === 0) return null;
  const kind = ATTACHMENT_KINDS.has(value.kind) ? value.kind : attachmentKindForMime(value.mime);
  const mode = ATTACHMENT_MODES.has(value.mode) ? value.mode : "auto";
  const state = ATTACHMENT_STATES.has(value.state) ? value.state : "draft";
  const mime = asString(value.mime) ?? "";
  const caption = asString(value.caption);
  const origin = value.origin === "agent" ? "agent" : undefined;
  return {
    id,
    name: asString(value.name) ?? "",
    mime,
    size: typeof value.size === "number" && Number.isFinite(value.size)
      ? Math.max(0, value.size)
      : 0,
    kind,
    mode,
    state,
    downloadURL: asString(value.downloadURL) ?? "",
    inline: value.inline === true,
    ...(caption === undefined ? {} : { caption }),
    ...(origin === undefined ? {} : { origin }),
  };
}

/**
 * @param {unknown} value
 * @returns {AttachmentView[]}
 */
export function normalizeAttachments(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    const attachment = normalizeAttachment(raw);
    if (attachment === null || seen.has(attachment.id)) continue;
    seen.add(attachment.id);
    out.push(attachment);
  }
  return out;
}

/**
 * Pending-send rows carry only `[{id, mode?}]`, not a full view.
 *
 * @param {unknown} value
 * @returns {Array<{ id: string, mode?: "auto" | "inline" | "file" }>}
 */
export function normalizeAttachmentRefs(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    const id = typeof raw === "string" ? raw : isRecord(raw) ? asString(raw.id) : undefined;
    if (id === undefined || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    const mode = isRecord(raw) && ATTACHMENT_MODES.has(raw.mode) ? raw.mode : undefined;
    out.push(mode === undefined ? { id } : { id, mode });
  }
  return out;
}

/**
 * A draft attachment is mutable (remove/PATCH) only while nothing has been delivered.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function attachmentIsMutable(value) {
  return isRecord(value) && value.state === "draft";
}

/**
 * @param {unknown} value Chips or attachment views.
 * @returns {boolean}
 */
export function attachmentsUploading(value) {
  if (!Array.isArray(value)) return false;
  return value.some(
    (item) => isRecord(item) && (item.status === "uploading" || item.state === "in_flight"),
  );
}

/**
 * Only image/video/PDF attachments may be sent to the model inline.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function attachmentSupportsInlineMode(kind) {
  return INLINE_ATTACHMENT_KINDS.has(kind);
}

/**
 * Composer mode choices. Empty for file-only kinds, which show a static "File only" badge.
 *
 * @param {unknown} kind
 * @returns {Array<{ value: "auto" | "inline" | "file", label: string }>}
 */
export function attachmentModeOptions(kind, t) {
  if (!attachmentSupportsInlineMode(kind)) return [];
  return [
    { value: "auto", label: localize(t, "chat.attachments.auto", "Auto") },
    { value: "inline", label: localize(t, "chat.attachments.sendToModel", "Send to model") },
    { value: "file", label: localize(t, "chat.attachments.fileOnly", "File only") },
  ];
}

/**
 * Resolve a control value to a legal mode for the attachment kind.
 *
 * @param {unknown} kind
 * @param {unknown} value
 * @returns {"auto" | "inline" | "file"}
 */
export function attachmentModeValue(kind, value) {
  if (!attachmentSupportsInlineMode(kind)) return "file";
  if (value === "inline" || value === "file") return value;
  return "auto";
}

/**
 * @param {unknown} kind
 * @param {unknown} mode
 * @returns {string}
 */
export function attachmentModeLabel(kind, mode, t) {
  if (!attachmentSupportsInlineMode(kind)) return localize(t, "chat.attachments.fileOnly", "File only");
  if (mode === "inline") return localize(t, "chat.attachments.inline", "Inline");
  if (mode === "file") return localize(t, "chat.attachments.fileOnly", "File only");
  return localize(t, "chat.attachments.auto", "Auto");
}

/**
 * Send payload: ready ids plus their per-delivery mode. Auto omits `mode`; file-only kinds are
 * forced to `file`. Never sends paths or parts.
 *
 * @param {unknown} value
 * @returns {Array<{ id: string, mode?: "inline" | "file" }>}
 */
export function attachmentSendPayload(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id);
    if (id === undefined || id.length === 0 || seen.has(id)) continue;
    if (raw.status !== undefined && raw.status !== "ready") continue;
    seen.add(id);
    let mode = ATTACHMENT_MODES.has(raw.mode) ? raw.mode : undefined;
    if (raw.kind !== undefined && !attachmentSupportsInlineMode(raw.kind)) mode = "file";
    if (mode === "auto") mode = undefined;
    out.push(mode === undefined ? { id } : { id, mode });
  }
  return out;
}

/**
 * Normalize the send response's warning codes into visible, non-blocking messages.
 *
 * @param {unknown} value
 * @returns {Array<{ code: string, message: string, downgrade: boolean }>}
 */
export function normalizeAttachmentWarnings(value, t) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    const code = typeof raw === "string" ? raw : isRecord(raw) ? asString(raw.code) : undefined;
    if (code === undefined || code.length === 0 || seen.has(code)) continue;
    seen.add(code);
    const supplied =
      isRecord(raw) && typeof raw.message === "string" ? raw.message.trim() : "";
    const fallbackWarning = ATTACHMENT_WARNING_TEXT[code];
    const message =
      supplied.length > 0
        ? supplied
        : fallbackWarning !== undefined
          ? localize(t, `chat.attachments.warnings.${code}`, fallbackWarning)
          : localize(t, "chat.attachments.warningFallback", `Attachment warning: ${code}.`, {
              code,
            });
    const downgrade =
      (isRecord(raw) && raw.downgrade === true) || ATTACHMENT_DOWNGRADE_CODES.has(code);
    out.push({ code, message, downgrade });
  }
  return out;
}

/**
 * Map one projected inline `file` part to the attachment-card view. Returns null for parts without
 * trusted attachment metadata or with a data/unknown URL, so raw base64 is never rendered.
 *
 * @param {unknown} value
 * @returns {AttachmentView | null}
 */
export function attachmentViewFromFilePart(value) {
  if (!isRecord(value)) return null;
  const data = partData(value);
  if (value.type !== "file" && data.type !== "file") return null;
  const metadata = isRecord(data.attachment) ? data.attachment : null;
  if (metadata === null) return null;
  const id = asString(metadata.id);
  if (id === undefined || id.length === 0) return null;
  const downloadURL =
    safeAttachmentUrl(data.url) ?? safeAttachmentUrl(metadata.downloadURL) ?? null;
  if (downloadURL === null) return null;
  const mime = asString(data.mime) ?? asString(metadata.mime) ?? "";
  const name =
    asString(data.filename) ?? asString(data.name) ?? asString(metadata.name) ?? "";
  const kind =
    metadata.origin === "agent" && ATTACHMENT_KINDS.has(metadata.kind)
      ? metadata.kind
      : mime.length > 0
        ? attachmentKindForMime(mime)
        : ATTACHMENT_KINDS.has(metadata.kind)
          ? metadata.kind
          : "file";
  const inline = metadata.inline === undefined ? true : metadata.inline === true;
  return normalizeAttachment({
    id,
    name,
    mime,
    size: metadata.size,
    kind,
    mode: metadata.mode,
    state: metadata.state ?? "sent",
    downloadURL,
    inline,
    caption: metadata.caption,
    origin: metadata.origin,
  });
}

/**
 * @param {unknown} value
 * @returns {{ code: string, message: string, limit: boolean, sessionID?: string } | null}
 */
export function normalizeStreamWarning(value, t) {
  if (!isRecord(value)) return null;
  const code = asString(value.code);
  if (code === undefined || code.length === 0) return null;
  const supplied = asString(value.message);
  const fallbackWarning = STREAM_WARNING_TEXT[code];
  const message =
    supplied !== undefined && supplied.trim().length > 0
      ? supplied.trim()
      : fallbackWarning !== undefined
        ? localize(t, `chat.stream.warnings.${code}`, fallbackWarning)
        : localize(
            t,
            "chat.stream.streamWarningFallback",
            "Live updates were interrupted; refreshing from history.",
          );
  const sessionID = asString(value.sessionID);
  return {
    code,
    message,
    limit: code === "stream_limit",
    ...(sessionID === undefined ? {} : { sessionID }),
  };
}

/**
 * Normalize and apply one `message.part.omitted` event to a record. The placeholder is partial and
 * omitted; a later history snapshot replaces it with the projected part.
 *
 * @param {Record<string, unknown>} record
 * @param {unknown} value
 * @returns {{ part: Record<string, unknown>, created: boolean } | null}
 */
export function applyOmittedPart(record, value) {
  if (!isRecord(record) || !isRecord(value)) return null;
  const messageID = asString(value.messageID);
  const partID = asString(value.partID);
  if (messageID === undefined || partID === undefined) return null;
  const partType = asString(value.partType) ?? "text";
  if (!(record.parts instanceof Map)) record.parts = new Map();
  if (!Array.isArray(record.partOrder)) record.partOrder = [];
  let part = record.parts.get(partID);
  let created = false;
  if (part === undefined || !isRecord(part)) {
    part = {
      id: partID,
      type: partType,
      data: {
        id: partID,
        type: partType,
        text: "",
        provisional: partType === "text",
      },
      provisional: partType === "text",
      partial: true,
      omitted: true,
      sealed: false,
      version: 1,
    };
    record.parts.set(partID, part);
    if (!record.partOrder.includes(partID)) record.partOrder.push(partID);
    created = true;
  } else {
    part.partial = true;
    part.omitted = true;
    part.version = (asNumber(part.version) ?? 1) + 1;
  }
  return { part, created };
}

/**
 * Only same-origin paths and http(s) URLs may reach an href/src. Rejects `data:` and scripts.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function safeAttachmentUrl(value) {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (url.length === 0) return null;
  const lower = url.toLowerCase();
  if (lower.startsWith("data:") || lower.startsWith("javascript:") || lower.startsWith("blob:")) {
    return null;
  }
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  if (lower.startsWith("https://") || lower.startsWith("http://")) return url;
  return null;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function formatAttachmentSize(value, locale) {
  const bytes = typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
  const number = (amount, digits) =>
    typeof locale === "string"
      ? new Intl.NumberFormat(locale, {
          maximumFractionDigits: digits,
          useGrouping: false,
        }).format(amount)
      : String(amount);
  if (bytes < 1024) return `${number(bytes, 0)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const rounded = size >= 10 ? Math.round(size) : Math.round(size * 10) / 10;
  return `${number(rounded, 1)} ${units[index]}`;
}

/**
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
function isTextPart(part) {
  return part.type === "text" && typeof partText(part) === "string";
}

/**
 * @param {unknown} message
 * @returns {Array<Record<string, unknown>>}
 */
function messageParts(message) {
  if (!isRecord(message)) {
    return [];
  }
  const parts = message.parts;
  if (parts instanceof Map) {
    return Array.from(parts.values()).filter(isRecord);
  }
  if (Array.isArray(parts)) {
    return parts.filter(isRecord);
  }
  const info = message.info;
  if (isRecord(info) && Array.isArray(info.parts)) {
    return info.parts.filter(isRecord);
  }
  return [];
}

/**
 * @param {unknown} message
 * @returns {string | undefined}
 */
function messageRole(message) {
  if (!isRecord(message)) {
    return undefined;
  }
  const role = message.role;
  if (typeof role === "string") {
    return role;
  }
  const info = message.info;
  if (isRecord(info)) {
    return asString(info.role);
  }
  return undefined;
}

/**
 * @param {Record<string, unknown>} part
 * @returns {boolean}
 */
function isVisiblePart(part) {
  if (part.type === "text") {
    if (isIgnoredPart(part)) {
      return false;
    }
    const text = partText(part);
    return typeof text === "string" && text.trim().length > 0;
  }
  return typeof part.type === "string" && VISIBLE_NON_TEXT_TYPES.has(part.type);
}

/**
 * @param {MessageRecord} record
 * @returns {boolean}
 */
function hasVisiblePart(record) {
  const seen = new Set();
  const order = Array.isArray(record.partOrder) ? record.partOrder : [];
  for (const id of order) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const part = record.parts instanceof Map ? record.parts.get(id) : undefined;
    if (part !== undefined && isVisiblePart(part)) {
      return true;
    }
  }
  if (record.parts instanceof Map) {
    for (const part of record.parts.values()) {
      if (isVisiblePart(part)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * @param {string} text
 * @returns {{ headers: string[], bodyStart: number, tagConsumed: boolean }}
 */
function extractOmoHeaders(text) {
  const lines = text.split("\n");
  let cursor = 0;
  while (cursor < lines.length && (lines[cursor] ?? "").trim() === "") {
    cursor++;
  }
  if (cursor >= lines.length) {
    return { headers: [], bodyStart: 0, tagConsumed: false };
  }
  let tagConsumed = false;
  if ((lines[cursor] ?? "").trim().toLowerCase() === "<system-reminder>") {
    cursor++;
    tagConsumed = true;
  }
  if (cursor >= lines.length) {
    return { headers: [], bodyStart: cursor, tagConsumed };
  }
  const firstContent = (lines[cursor] ?? "").trim();
  if (/^BOULDER COMPLETE/i.test(firstContent)) {
    return { headers: [firstContent], bodyStart: cursor + 1, tagConsumed };
  }
  const headers = [];
  while (cursor < lines.length) {
    const line = (lines[cursor] ?? "").trim();
    if (
      line === "" ||
      line.toLowerCase() === "</system-reminder>" ||
      !/^\[[^\]]+\]$/.test(line)
    ) {
      break;
    }
    headers.push(line);
    cursor++;
  }
  const bodyStart = headers.length > 0 || tagConsumed ? cursor : 0;
  return { headers, bodyStart, tagConsumed };
}

/**
 * @param {string} header
 * @returns {{ kind: OmoKind, tone: OmoSystemMeta["tone"] } | null}
 */
function kindForHeader(header) {
  const upper = header.trim().toUpperCase();
  if (upper.startsWith("BOULDER COMPLETE")) {
    return CONTINUATION;
  }
  if (
    upper === "[BACKGROUND TASK RESULT READY]" ||
    upper === "[BACKGROUND TASK COMPLETED]" ||
    upper === "[ALL BACKGROUND TASKS COMPLETE]"
  ) {
    return TASK_SUCCESS;
  }
  if (
    upper === "[BACKGROUND TASK ERROR]" ||
    (upper.startsWith("[ALL BACKGROUND TASKS FINISHED") && upper.endsWith("]"))
  ) {
    return TASK_ERROR;
  }
  if (
    upper === "[BACKGROUND TASK CANCELLED]" ||
    upper === "[BACKGROUND TASK INTERRUPTED]" ||
    upper === "[BACKGROUND TASK RETRYING]"
  ) {
    return BACKGROUND_WARNING;
  }
  if (upper.startsWith("[SYSTEM DIRECTIVE: OH-MY-OPENCODE")) {
    if (
      upper.includes("TODO CONTINUATION") ||
      upper.includes("BOULDER CONTINUATION") ||
      upper.includes("RALPH LOOP") ||
      upper.includes("ULTRAWORK")
    ) {
      return CONTINUATION;
    }
    return SYSTEM_REMINDER;
  }
  if (upper.startsWith("[SYSTEM REMINDER")) {
    return SYSTEM_REMINDER;
  }
  if (upper.startsWith("[BACKGROUND TASK ") && upper.endsWith("]")) {
    return BACKGROUND_INFO;
  }
  if (upper.includes("RALPH LOOP") || upper.includes("ULTRAWORK")) {
    return CONTINUATION;
  }
  return null;
}

/**
 * Classify an OMO-injected operator-role message. Mirrors OMO's
 * `isSyntheticOrInternalUserMessage` plus the header/tone table from the design.
 *
 * @param {unknown} message Upstream `{info, parts}` or a chat-core MessageRecord.
 * @returns {OmoSystemMeta | null}
 */
export function classifyOmo(message) {
  if (messageRole(message) !== "user") {
    return null;
  }
  const parts = messageParts(message);
  if (parts.some((part) => isResumeSyntheticPart(part))) {
    return null;
  }
  const textParts = parts
    .filter(isTextPart)
    .filter((part) => !isAttachmentManifestPart(part));
  if (textParts.length === 0) {
    return null;
  }
  const synthetic = textParts.every((part) => {
    if (isSyntheticPart(part)) {
      return true;
    }
    const text = partText(part);
    return typeof text === "string" && INITIATOR_DETECT.test(text);
  });
  if (!synthetic) {
    return null;
  }

  const rendered = textParts
    .filter((part) => !isIgnoredPart(part))
    .map((part) => (partText(part) ?? "").replace(INITIATOR_STRIP, "").replace(NOREPLY_STRIP, ""))
    .join("\n");

  const extracted = extractOmoHeaders(rendered);
  const bodySource =
    extracted.headers.length > 0 || extracted.tagConsumed
      ? rendered.split("\n").slice(extracted.bodyStart).join("\n")
      : rendered;
  const body = bodySource.replace(SYSTEM_REMINDER_TAG, "").trim();

  let classification = null;
  for (const header of extracted.headers) {
    const found = kindForHeader(header);
    if (found !== null) {
      classification = found;
      break;
    }
  }
  if (classification === null) {
    const firstBodyLine =
      body
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? "";
    if (/^(RALPH LOOP|ULTRAWORK)\b/i.test(firstBodyLine)) {
      classification = CONTINUATION;
    } else {
      classification = SYSTEM;
    }
  }

  const titleSource = extracted.headers.length > 0 ? extracted.headers.join(" · ") : classification.kind;
  return {
    kind: classification.kind,
    tone: classification.tone,
    headers: extracted.headers,
    title: titleSource.slice(0, OMO_TITLE_LIMIT),
    body,
  };
}

/**
 * Derive the active/queued prompt boundary from feed order, `parentID`, and turn state.
 *
 * @param {ThreadStore} store
 * @param {{ sessionStatusType?: string, allowPromotion?: boolean }} [status]
 * @returns {{
 *   activeID: string | null,
 *   queuedIDs: string[],
 *   turnContinues: boolean,
 *   nextActivePromptID: string | null
 * }}
 */
export function deriveQueue(store, status = {}) {
  const order = Array.isArray(store?.order) ? store.order : [];
  const messages = store?.messages instanceof Map ? store.messages : new Map();
  const sessionStatusType = asString(status?.sessionStatusType);

  let lastVisible = null;
  let lastVisibleIndex = -1;
  for (let index = 0; index < order.length; index++) {
    const record = messages.get(order[index]);
    if (record !== undefined && record.role === "assistant" && hasVisiblePart(record)) {
      lastVisible = record;
      lastVisibleIndex = index;
    }
  }

  let boundary = -1;
  if (lastVisible !== null) {
    boundary = lastVisibleIndex;
    const parentID = asString(lastVisible.parentID);
    if (parentID !== undefined && parentID.length > 0) {
      const parentIndex = order.indexOf(parentID);
      const parent = parentIndex >= 0 ? messages.get(parentID) : undefined;
      if (
        parentIndex >= 0 &&
        parent !== undefined &&
        parent.role === "user" &&
        (parent.system === undefined || parent.system === null) &&
        (parent.handoff === undefined || parent.handoff === null)
      ) {
        boundary = parentIndex;
      }
    }
  }

  const pending = [];
  for (let index = boundary + 1; index < order.length; index++) {
    const record = messages.get(order[index]);
    if (record === undefined || record.role !== "user") {
      continue;
    }
    if (record.system !== undefined && record.system !== null) {
      continue;
    }
    if (record.handoff !== undefined && record.handoff !== null) {
      continue;
    }
    if (record.classificationPending === true) {
      continue;
    }
    if (record.optimistic === "failed") {
      continue;
    }
    pending.push(record.id);
  }

  const turnContinues =
    lastVisible !== null &&
    (lastVisible.time?.completed === undefined ||
      lastVisible.time?.completed === null ||
      lastVisible.finish === "tool-calls") &&
    sessionStatusType !== "idle";

  if (turnContinues) {
    return {
      activeID: null,
      queuedIDs: pending,
      turnContinues: true,
      nextActivePromptID: null,
    };
  }

  if (pending.length === 0) {
    return {
      activeID: null,
      queuedIDs: [],
      turnContinues: false,
      nextActivePromptID: null,
    };
  }

  if (status?.allowPromotion === false) {
    return {
      activeID: null,
      queuedIDs: pending,
      turnContinues: false,
      nextActivePromptID: null,
    };
  }

  const tracked = asString(store?.activePromptID);
  let activeID;
  if (tracked !== undefined && pending.includes(tracked)) {
    activeID = tracked;
  } else {
    activeID = pending[0];
  }

  return {
    activeID,
    queuedIDs: pending.slice(pending.indexOf(activeID) + 1),
    turnContinues: false,
    nextActivePromptID: activeID,
  };
}

/**
 * Normalize a timestamp to epoch milliseconds. Numbers below 1e12 are treated as seconds
 * (opencode message times); ISO strings are parsed. Invalid values sort first.
 *
 * @param {unknown} value
 * @returns {number}
 */
function timestampValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 0 && value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/**
 * @param {MessageRecord | Record<string, unknown> | undefined} record
 * @returns {number}
 */
export function messageCreatedAt(record) {
  if (!isRecord(record)) return 0;
  const time = isRecord(record.time) ? record.time : undefined;
  return timestampValue(time?.created);
}

/**
 * @param {{ createdAt?: unknown } | Record<string, unknown> | undefined} notice
 * @returns {number}
 */
export function noticeCreatedAt(notice) {
  if (!isRecord(notice)) return 0;
  return timestampValue(notice.createdAt);
}

/**
 * Merge the message store order with persisted notices into one chronological feed order.
 *
 * The result is used for rendering/sorting, scroll anchors, and empty-feed detection only; the
 * message count still comes from the message order. Ties break deterministically by id, then kind.
 *
 * @param {unknown} messageOrder
 * @param {unknown} messages
 * @param {unknown} notices
 * @returns {Array<{ type: "message" | "notice", id: string, createdAt: number }>}
 */
export function mergeFeedOrder(messageOrder, messages, notices) {
  const order = Array.isArray(messageOrder) ? messageOrder : [];
  const store = messages instanceof Map ? messages : new Map();
  const noticeList =
    notices instanceof Map
      ? Array.from(notices.values())
      : Array.isArray(notices)
        ? notices
        : [];
  const items = [];
  const seen = new Set();
  for (const id of order) {
    if (typeof id !== "string" || seen.has(id)) continue;
    seen.add(id);
    items.push({
      type: "message",
      id,
      createdAt: messageCreatedAt(store.get(id)),
    });
  }
  for (const notice of noticeList) {
    if (!isRecord(notice)) continue;
    const id = asString(notice.id);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    items.push({ type: "notice", id, createdAt: noticeCreatedAt(notice) });
  }
  const compare = (left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    return left.type === right.type ? 0 : left.type < right.type ? -1 : 1;
  };
  let sorted = true;
  for (let index = 1; index < items.length; index += 1) {
    if (compare(items[index - 1], items[index]) > 0) {
      sorted = false;
      break;
    }
  }
  if (!sorted) {
    items.sort(compare);
  }
  return items;
}

/**
 * The message-count label counts messages only, independent of interleaved notices.
 *
 * @param {number} count
 * @param {boolean} historyComplete True when no older message page remains.
 * @returns {string}
 */
export function messageCountLabel(count, historyComplete, t) {
  const value = typeof count === "number" && Number.isFinite(count) && count > 0
    ? Math.floor(count)
    : 0;
  const suffix = historyComplete === false ? "+" : "";
  const fallback = `${value}${suffix} ${value === 1 ? "message" : "messages"}`;
  return localize(
    t,
    "chat.process.messageCount",
    fallback,
    { count: value, plus: suffix },
    value,
  );
}

const NOTICE_LABELS = Object.freeze({
  agent_stopped: "Agent was restarted here",
  subagent_interrupted: "Subagent interrupted",
  resume_started: "Agent resumed here",
  resume_failed: "Agent could not resume",
  resume_completed: "Agent resumed and finished",
  resume_unavailable: "Agent resume unavailable",
});

const NOTICE_REASONS = Object.freeze({
  process_exit: "Process exited",
  operator_restart: "Operator restart",
  operator_stop: "Operator stop",
  auto_stop: "Stopped automatically after inactivity",
  auto_update: "Restarted automatically to apply an image update",
  deletion: "Application deleted",
  deployment: "Deployment",
  unknown_restart: "Restart detected",
  operator_abort: "Operator stop",
  subagent_abort: "Subagent stop",
  unknown: "Unknown reason",
});

/**
 * Short human label for a notice break row, plus an optional bounded reason.
 *
 * @param {{ kind?: unknown, reason?: unknown } | Record<string, unknown> | undefined} notice
 * @returns {{ label: string, reason: string }}
 */
const NOTICE_LABEL_KEYS = Object.freeze({
  agent_stopped: "agentStopped",
  subagent_interrupted: "subagentInterrupted",
  resume_started: "resumeStarted",
  resume_failed: "resumeFailed",
  resume_completed: "resumeCompleted",
  resume_unavailable: "resumeUnavailable",
});

const NOTICE_REASON_KEYS = Object.freeze({
  process_exit: "processExit",
  operator_restart: "operatorRestart",
  operator_stop: "operatorStop",
  auto_stop: "autoStop",
  auto_update: "autoUpdate",
  deletion: "deletion",
  deployment: "deployment",
  unknown_restart: "unknownRestart",
  operator_abort: "operatorAbort",
  subagent_abort: "subagentAbort",
  unknown: "unknown",
});

export function noticeLabel(notice, t) {
  if (!isRecord(notice)) {
    return { label: localize(t, "chat.notice.agentNotice", "Agent notice"), reason: "" };
  }
  const kind = asString(notice.kind) ?? "";
  const rawReason = asString(notice.reason) ?? "";
  if (kind === "resume_failed" && rawReason === "ambiguous") {
    return {
      label: localize(
        t,
        "chat.notice.agentResumeUnconfirmed",
        "Agent resume unconfirmed",
      ),
      reason: localize(t, "chat.notice.outcomeUnknown", "Outcome unknown"),
    };
  }
  const labelKey = NOTICE_LABEL_KEYS[kind];
  const label =
    labelKey === undefined
      ? localize(t, "chat.notice.agentNotice", "Agent notice")
      : localize(t, `chat.notice.label.${labelKey}`, NOTICE_LABELS[kind]);
  const reasonKey = NOTICE_REASON_KEYS[rawReason];
  const reason =
    reasonKey === undefined
      ? rawReason.replaceAll("_", " ").trim()
      : localize(t, `chat.notice.reason.${reasonKey}`, NOTICE_REASONS[rawReason]);
  return { label, reason };
}

/**
 * A session has history when it has at least one persisted message or notice. Optimistic rows that
 * never reached the server do not count for draft/delete-if-empty purposes.
 *
 * @param {{ order?: unknown, messages?: unknown, notices?: unknown }} store
 * @returns {boolean}
 */
export function sessionHasHistory(store) {
  const order = Array.isArray(store?.order) ? store.order : [];
  const messages = store?.messages instanceof Map ? store.messages : new Map();
  for (const id of order) {
    const record = messages.get(id);
    if (!isRecord(record)) continue;
    if (record.role !== "user" && record.role !== "assistant") continue;
    if (
      record.optimistic === "sending" ||
      record.optimistic === "unknown" ||
      record.optimistic === "failed"
    ) {
      continue;
    }
    return true;
  }
  const notices =
    store?.notices instanceof Map
      ? Array.from(store.notices.values())
      : Array.isArray(store?.notices)
        ? store.notices
        : [];
  return notices.some((notice) => isRecord(notice) && typeof notice.id === "string");
}

/**
 * @param {unknown} value
 * @returns {PartRecord | null}
 */
function clonePart(value) {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  const type = asString(value.type);
  if (id === undefined || type === undefined) {
    return null;
  }
  const data = isRecord(value.data) ? { ...value.data } : { ...value };
  const cloned = {
    id,
    type,
    data,
    provisional: value.provisional === true,
    partial: value.partial === true,
    sealed: value.sealed === true,
    version: asNumber(value.version) ?? 1,
    bodyOmitted: value.bodyOmitted === true,
    bodyLoaded: value.bodyLoaded === true,
    bodyPending: value.bodyPending === true,
  };
  if (typeof value.bodyError === "string") {
    cloned.bodyError = value.bodyError;
  }
  return cloned;
}

/**
 * @param {unknown} value
 * @returns {MessageRecord | null}
 */
function cloneMessage(value) {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  const role = asString(value.role);
  if (id === undefined || (role !== "user" && role !== "assistant")) {
    return null;
  }
  const parts = new Map();
  if (value.parts instanceof Map) {
    for (const [key, part] of value.parts) {
      const cloned = clonePart(part);
      if (cloned !== null) {
        parts.set(typeof key === "string" ? key : cloned.id, cloned);
      }
    }
  } else if (Array.isArray(value.parts)) {
    for (const part of value.parts) {
      const cloned = clonePart(part);
      if (cloned !== null) {
        parts.set(cloned.id, cloned);
      }
    }
  }
  const partOrder = Array.isArray(value.partOrder)
    ? value.partOrder.filter((partID) => typeof partID === "string")
    : [];
  const attachments = Array.isArray(value.attachments)
    ? normalizeAttachments(value.attachments)
    : undefined;
  return {
    id,
    role,
    origin: value.origin === "local" ? "local" : "server",
    parentID: asString(value.parentID),
    finish: asString(value.finish),
    time: isRecord(value.time)
      ? {
          created: asNumber(value.time.created),
          completed: asNumber(value.time.completed),
        }
      : undefined,
    optimistic: asString(value.optimistic),
    system: isRecord(value.system) ? value.system : undefined,
    ...(value.summary === true ? { summary: true } : {}),
    ...(attachments === undefined ? {} : { attachments }),
    partOrder,
    parts,
    classificationPending: value.classificationPending === true ? true : undefined,
    needsReconcile: value.needsReconcile === true ? true : undefined,
    version: asNumber(value.version) ?? 1,
  };
}

/**
 * @param {string} id
 * @param {MessageRecord} record
 * @returns {boolean}
 */
function isLocalOptimistic(id, record) {
  return (
    record.origin === "local" ||
    (typeof record.optimistic === "string" && record.optimistic.length > 0) ||
    id.startsWith("local_")
  );
}

/**
 * A row that exists only in the client until the server confirms it. Accepted/queued server-backed
 * rows are normal history and keep their chronological position when they are absent from a page.
 *
 * @param {string} id
 * @param {MessageRecord} record
 * @returns {boolean}
 */
function isTransientLocal(id, record) {
  return (
    record.origin === "local" ||
    id.startsWith("local_") ||
    record.optimistic === "sending" ||
    record.optimistic === "unknown" ||
    record.optimistic === "failed"
  );
}

/**
 * Merge a server row with the matching local optimistic row. Server data wins; local in-flight
 * acceptance is preserved.
 *
 * @param {MessageRecord} server
 * @param {MessageRecord} local
 * @returns {MessageRecord}
 */
function mergeOptimisticRecord(server, local) {
  const merged = cloneMessage(server) ?? server;
  merged.origin = "server";
  if (local.optimistic === "sending" || local.optimistic === "unknown") {
    merged.optimistic = local.optimistic;
  } else {
    merged.optimistic = local.optimistic;
  }

  const serverAttachments = Array.isArray(server.attachments) ? server.attachments : undefined;
  const localAttachments = Array.isArray(local.attachments) ? local.attachments : undefined;
  const attachments =
    serverAttachments !== undefined && serverAttachments.length > 0
      ? serverAttachments
      : localAttachments !== undefined && localAttachments.length > 0
        ? localAttachments
        : serverAttachments;
  if (attachments !== undefined) merged.attachments = normalizeAttachments(attachments);
  else delete merged.attachments;

  const serverHasText = Array.from(server.parts.values()).some((part) => part.type === "text");
  const orderedIDs = [];
  const seen = new Set();
  for (const id of local.partOrder) {
    const part = local.parts.get(id);
    if (part === undefined) {
      continue;
    }
    if (part.type === "text" && part.provisional === true && serverHasText) {
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      orderedIDs.push(id);
    }
  }
  for (const id of server.partOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIDs.push(id);
    }
  }
  const parts = new Map();
  for (const id of orderedIDs) {
    const part = server.parts.get(id) ?? local.parts.get(id);
    const cloned = clonePart(part);
    if (cloned !== null) {
      parts.set(id, cloned);
    }
  }
  merged.partOrder = orderedIDs;
  merged.parts = parts;
  merged.version = Math.max(server.version, local.version) + 1;
  return merged;
}

/**
 * Handoff metadata projected by the coordinator onto either `info.hanse.handoff` (history) or a
 * typed `message.updated` frame. The dispatcher sends these as ordinary user prompts, so the chat
 * uses this marker to render them as messages from the sending agent instead of the operator.
 *
 * @typedef {Object} HandoffMessageMeta
 * @property {string} id
 * @property {"request" | "reply"} direction
 * @property {string} agent Sending application key.
 * @property {string} from
 * @property {string} to
 * @property {string} [state]
 * @property {string} summary
 * @property {string} [body] Full spec/result on history projections.
 * @property {"completed" | "blocked" | "failed" | null} [outcome]
 * @property {string} [replyState]
 * @property {"agent" | "operator"} [origin]
 * @property {string | null} [operatorNote]
 * @property {"thread"} [mode]
 * @property {"request" | "message" | "reply"} [kind]
 * @property {"source" | "target"} [authorSide]
 * @property {number} [messageId]
 * @property {number} [seq]
 */

const HANDOFF_KEY_MAX = 200;
const HANDOFF_SUMMARY_MAX = 500;
const HANDOFF_BODY_MAX = 64 * 1024;
const HANDOFF_NOTE_MAX = 4 * 1024;

function boundedString(value, limit) {
  return typeof value === "string" ? value.slice(0, limit) : undefined;
}

function boundedNullableString(value, limit) {
  if (value === null) return null;
  return boundedString(value, limit);
}

/**
 * Validate and bound one handoff metadata object. Returns null for malformed input.
 *
 * @param {unknown} value
 * @returns {HandoffMessageMeta | null}
 */
export function normalizeHandoffMeta(value) {
  if (!isRecord(value)) return null;
  const direction = value.direction === "request" || value.direction === "reply" ? value.direction : null;
  const id = boundedString(value.id, HANDOFF_KEY_MAX);
  const agent = boundedString(value.agent, HANDOFF_KEY_MAX);
  const from = boundedString(value.from, HANDOFF_KEY_MAX);
  const to = boundedString(value.to, HANDOFF_KEY_MAX);
  const summary = boundedString(value.summary, HANDOFF_SUMMARY_MAX);
  if (direction === null || !id || !agent || !from || !to || summary === undefined) return null;
  const meta = { id, direction, agent, from, to, summary };
  const state = boundedString(value.state, 40);
  if (state !== undefined) meta.state = state;
  const body = boundedString(value.body, HANDOFF_BODY_MAX);
  if (body !== undefined) meta.body = body;
  if (value.outcome === "completed" || value.outcome === "blocked" || value.outcome === "failed") {
    meta.outcome = value.outcome;
  } else if (value.outcome === null) {
    meta.outcome = null;
  }
  const replyState = boundedString(value.replyState, 40);
  if (replyState !== undefined) meta.replyState = replyState;
  if (value.origin === "agent" || value.origin === "operator") meta.origin = value.origin;
  const operatorNote = boundedNullableString(value.operatorNote, HANDOFF_NOTE_MAX);
  if (operatorNote !== undefined) meta.operatorNote = operatorNote;
  if (value.mode === "thread") meta.mode = "thread";
  if (value.kind === "request" || value.kind === "message" || value.kind === "reply") {
    meta.kind = value.kind;
  }
  if (value.authorSide === "source" || value.authorSide === "target") {
    meta.authorSide = value.authorSide;
  }
  if (Number.isInteger(value.messageId) && value.messageId > 0) meta.messageId = value.messageId;
  if (Number.isInteger(value.seq) && value.seq > 0) meta.seq = value.seq;
  return meta;
}

/**
 * Read handoff metadata from a history message `info.hanse.handoff`.
 *
 * @param {unknown} info
 * @returns {HandoffMessageMeta | null}
 */
export function handoffFromInfo(info) {
  if (!isRecord(info)) return null;
  const hanse = isRecord(info.hanse) ? info.hanse : null;
  if (hanse === null) return null;
  return normalizeHandoffMeta(hanse.handoff);
}

const THREAD_START_MARKER = "[Hanse handoff thread start]";
const THREAD_MESSAGE_MARKER = "[Hanse handoff thread message]";
const THREAD_REPLY_MARKER = "[Hanse handoff thread reply]";
const THREAD_FENCE_BEGIN = /^UNTRUSTED CONTENT BEGIN \S+$/;
const THREAD_FENCE_END = /^UNTRUSTED CONTENT END \S+$/;

function firstNonEmptyLine(source) {
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

function threadFenceLines(source) {
  const lines = source.split("\n");
  let begin = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (begin < 0) {
      if (THREAD_FENCE_BEGIN.test(lines[index])) begin = index;
      continue;
    }
    if (THREAD_FENCE_END.test(lines[index])) {
      return lines.slice(begin + 1, index);
    }
  }
  return null;
}

function dropThreadSummary(lines) {
  let index = 0;
  while (index < lines.length && lines[index].trim().length === 0) index += 1;
  if (index >= lines.length || !lines[index].startsWith("Summary:")) return lines;
  index += 1;
  while (index < lines.length && lines[index].trim().length !== 0) index += 1;
  while (index < lines.length && lines[index].trim().length === 0) index += 1;
  return lines.slice(index);
}

/**
 * Extract the human body from a dispatcher-generated handoff prompt. The envelopes are stable
 * (`[Hanse handoff request]` / `[Hanse handoff reply]` / the thread markers); this is the
 * live-event fallback because typed events carry only lightweight handoff metadata.
 *
 * @param {string} text
 * @param {"request" | "reply"} direction
 * @returns {string}
 */
export function handoffBodyFromText(text, direction) {
  const source = typeof text === "string" ? text.replace(/\r\n?/g, "\n") : "";
  if (source.length === 0) return "";
  const firstLine = firstNonEmptyLine(source);
  if (
    firstLine === THREAD_START_MARKER ||
    firstLine === THREAD_MESSAGE_MARKER ||
    firstLine === THREAD_REPLY_MARKER
  ) {
    const fenced = threadFenceLines(source);
    if (fenced === null) return "";
    const lines = firstLine === THREAD_MESSAGE_MARKER ? fenced : dropThreadSummary(fenced);
    return lines.join("\n").trim();
  }
  if (direction === "request") {
    const marker = "\nSpecification:\n";
    const start = source.indexOf(marker);
    if (start < 0) return "";
    const from = start + marker.length;
    const end = source.indexOf("\n\nWhen the work is finished", from);
    return (end < 0 ? source.slice(from) : source.slice(from, end)).trim();
  }
  const marker = "\nResult:\n";
  const start = source.indexOf(marker);
  if (start < 0) return "";
  const from = start + marker.length;
  let end = source.length;
  for (const stop of [
    "\n\nOperator note (trusted):\n",
    "\n\nContinue your work with this reply in mind.",
  ]) {
    const index = source.indexOf(stop, from);
    if (index >= 0) end = Math.min(end, index);
  }
  return source.slice(from, end).trim();
}

/** Operator note embedded in a relaunched reply prompt, when the live event omits it. */
export function handoffNoteFromText(text) {
  const source = typeof text === "string" ? text.replace(/\r\n?/g, "\n") : "";
  const marker = "\nOperator note (trusted):\n";
  const start = source.indexOf(marker);
  if (start < 0) return "";
  const from = start + marker.length;
  const end = source.indexOf("\n\nContinue your work with this reply in mind.", from);
  return (end < 0 ? source.slice(from) : source.slice(from, end)).trim();
}

/** Same initials rules as the server-rendered `initials()` helper. */
export function agentInitials(name) {
  const words = String(name ?? "")
    .split(/[\s._-]+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  if (words.length === 0) return "AG";
  if (words.length === 1) return (words[0] ?? "AG").slice(0, 2).toUpperCase();
  return `${(words[0] ?? "").slice(0, 1)}${(words[1] ?? "").slice(0, 1)}`.toUpperCase();
}

/**
 * History snapshots carry file-only attachments on `info.hanse.attachments`.
 *
 * @param {unknown} info
 * @returns {AttachmentView[] | undefined}
 */
function attachmentsFromInfo(info) {
  if (!isRecord(info)) return undefined;
  const hanse = isRecord(info.hanse) ? info.hanse : undefined;
  if (hanse !== undefined && Array.isArray(hanse.attachments)) {
    return normalizeAttachments(hanse.attachments);
  }
  if (Array.isArray(info.attachments)) return normalizeAttachments(info.attachments);
  return undefined;
}

/**
 * @param {Array<Record<string, unknown>>} snapshotMessages
 * @param {Map<string, MessageRecord>} currentMessages
 * @returns {{
 *   order: string[],
 *   messages: Map<string, MessageRecord>,
 *   snapshotIDs: Set<string>,
 *   snapshotPartIDs: Set<string>
 * }}
 */
function buildSnapshotMessages(snapshotMessages, currentMessages) {
  const order = [];
  const messages = new Map();
  const snapshotIDs = new Set();
  const snapshotPartIDs = new Set();
  for (const entry of snapshotMessages) {
    if (!isRecord(entry)) {
      continue;
    }
    const info = isRecord(entry.info) ? entry.info : entry;
    const id = asString(info.id);
    if (id === undefined) {
      continue;
    }
    const role = asString(info.role);
    if (role !== "user" && role !== "assistant") {
      continue;
    }
    if (snapshotIDs.has(id)) {
      continue;
    }
    const previous = currentMessages.get(id);
    const sourceParts = messageParts(entry);
    const partOrder = [];
    const parts = new Map();
    sourceParts.forEach((sourcePart, index) => {
      const partID = asString(sourcePart.id) ?? `${id}:part:${index}`;
      const type = asString(sourcePart.type) ?? "text";
      const data = isRecord(sourcePart.data) ? { ...sourcePart.data } : { ...sourcePart };
      const bodyOmitted = data.bodyOmitted === true;
      const record = {
        id: partID,
        type,
        data,
        provisional: sourcePart.provisional === true || data.provisional === true,
        partial: sourcePart.partial === true || data.partial === true,
        sealed: false,
        version: (asNumber(previous?.parts.get(partID)?.version) ?? 0) + 1,
        bodyOmitted,
        bodyLoaded: !bodyOmitted,
        bodyPending: false,
      };
      if (!parts.has(partID)) {
        partOrder.push(partID);
      }
      parts.set(partID, record);
      snapshotPartIDs.add(partID);
    });
    const parentID = asString(info.parentID);
    const finish = asString(info.finish);
    const time = isRecord(info.time)
      ? {
          created: asNumber(info.time.created),
          completed: asNumber(info.time.completed),
        }
      : undefined;
    const record = {
      id,
      role,
      origin: "server",
      parentID,
      finish,
      time,
      ...(info.summary === true ? { summary: true } : {}),
      partOrder,
      parts,
      version: (asNumber(previous?.version) ?? 0) + 1,
    };
    if (role === "user") {
      const handoff = handoffFromInfo(info);
      if (handoff !== null) {
        record.handoff = handoff;
      } else {
        const system = classifyOmo(entry);
        if (system !== null) {
          record.system = system;
        }
      }
      const attachments = attachmentsFromInfo(info);
      if (attachments !== undefined) record.attachments = attachments;
    }
    messages.set(id, record);
    snapshotIDs.add(id);
    order.push(id);
  }
  return { order, messages, snapshotIDs, snapshotPartIDs };
}

/**
 * @param {string[]} order
 * @param {Map<string, MessageRecord>} messages
 * @param {Set<string>} snapshotIDs
 */
function applySnapshotSealing(order, messages, snapshotIDs) {
  let lastAssistantID = null;
  let lastUncompletedAssistantID = null;
  for (const id of order) {
    const record = messages.get(id);
    if (record === undefined || record.role !== "assistant") {
      continue;
    }
    lastAssistantID = id;
    if (record.time?.completed === undefined || record.time?.completed === null) {
      lastUncompletedAssistantID = id;
    }
  }
  let runningTool = false;
  for (const id of snapshotIDs) {
    const record = messages.get(id);
    if (record === undefined) {
      continue;
    }
    for (const part of record.parts.values()) {
      if (part.type === "tool" && partData(part).state?.status === "running") {
        runningTool = true;
      }
    }
  }
  const lastAssistant = lastAssistantID === null ? undefined : messages.get(lastAssistantID);
  const sealAll =
    lastAssistant !== undefined &&
    lastAssistant.time?.completed !== undefined &&
    lastAssistant.time?.completed !== null &&
    !runningTool;

  for (const id of snapshotIDs) {
    const record = messages.get(id);
    if (record === undefined) {
      continue;
    }
    for (const part of record.parts.values()) {
      if (part.type === "text" || part.type === "reasoning") {
        if (sealAll || id !== lastUncompletedAssistantID) {
          part.sealed = true;
        } else {
          part.sealed = false;
        }
      } else if (part.type === "tool") {
        const status = partData(part).state?.status;
        part.sealed = sealAll || (status !== "running" && status !== "pending");
      } else if (sealAll) {
        part.sealed = true;
      }
    }
  }
}

/**
 * Seal a preserved record that predates the newest snapshot message. Tool parts keep their own
 * running/pending state; every other record part is terminal.
 *
 * @param {MessageRecord} record
 */
function sealPreservedRecord(record) {
  for (const part of record.parts.values()) {
    if (
      part.type === "text" ||
      part.type === "reasoning" ||
      part.type === "patch" ||
      part.type === "file" ||
      part.type === "subtask"
    ) {
      part.sealed = true;
    } else if (part.type === "tool") {
      const status = partData(part).state?.status;
      part.sealed = status !== "running" && status !== "pending";
    }
  }
}

/**
 * @param {ThreadStore} base
 * @param {string[]} order
 * @param {Map<string, MessageRecord>} messages
 * @param {Set<string>} currentOpenParts
 * @returns {Set<string>}
 */
function preservedOpenParts(base, order, messages, currentOpenParts) {
  const known = new Set();
  for (const id of order) {
    const record = messages.get(id);
    if (record === undefined) {
      continue;
    }
    for (const partID of record.parts.keys()) {
      known.add(partID);
    }
  }
  const preserved = new Set();
  for (const partID of currentOpenParts) {
    if (known.has(partID)) {
      preserved.add(partID);
    }
  }
  return preserved;
}

/**
 * @param {ThreadStore} store
 * @param {string} id
 * @param {{ activeID: string | null, queuedIDs: string[] }} derived
 * @param {boolean} [preserveInFlight]
 * @returns {"sending" | "queued" | "accepted" | "unknown" | "failed"}
 */
function presentationState(store, id, derived, preserveInFlight = true) {
  const record = store.messages.get(id);
  const current = record?.optimistic;
  if (current === "failed") {
    return current;
  }
  if (preserveInFlight && (current === "sending" || current === "unknown")) {
    return current;
  }
  if (derived.activeID === id) {
    return "accepted";
  }
  if (derived.queuedIDs.includes(id)) {
    return "queued";
  }
  return "accepted";
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const id = asString(entry);
    if (id !== undefined && id.length > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Apply the authoritative turn queue to every server-backed row.
 *
 * @param {Map<string, MessageRecord>} messages
 * @param {string[]} order
 * @param {string[]} queuedPromptIDs
 * @param {string | undefined} runningPromptID
 */
function applyTurnPresentation(messages, order, queuedPromptIDs, runningPromptID) {
  const queued = new Set(queuedPromptIDs);
  for (const id of order) {
    const record = messages.get(id);
    if (record === undefined || record.origin === "local") continue;
    if (
      record.optimistic === "sending" ||
      record.optimistic === "unknown" ||
      record.optimistic === "failed"
    ) {
      continue;
    }
    if (queued.has(id) && id !== runningPromptID) {
      record.optimistic = "queued";
    } else if (record.optimistic === "queued" || record.optimistic === "accepted") {
      record.optimistic = "accepted";
    }
  }
}

/**
 * Apply a complete message snapshot atomically.
 *
 * @param {ThreadStore} currentStore
 * @param {Array<Record<string, unknown>>} snapshotMessages
 * @param {{
 *   capturedTurnGeneration?: number,
 *   turnGeneration?: number,
 *   sessionStatusType?: string,
 *   contentDiscarded?: boolean,
 *   discardedContent?: boolean,
 *   sessionID?: string,
 *   position?: "replace" | "tail" | "older",
 *   keepOptimistic?: "all" | "transient",
 *   allowPromotion?: boolean,
 *   turn?: { queuedPromptIDs?: string[], runningPromptID?: string | null, activePromptID?: string | null }
 * }} [options]
 * @returns {{ store: ThreadStore, contentDiscarded: boolean, turnChanged: boolean, disjoint: boolean }}
 */
export function applySnapshot(currentStore, snapshotMessages, options = {}) {
  const base = currentStore;
  const turn = isRecord(options?.turn) ? options.turn : null;
  const snapshotSource = Array.isArray(snapshotMessages)
    ? snapshotMessages
    : isRecord(snapshotMessages) && Array.isArray(snapshotMessages.messages)
      ? snapshotMessages.messages
      : [];
  const currentOrder = Array.isArray(base?.order) ? base.order : [];
  const currentMessages = base?.messages instanceof Map ? base.messages : new Map();
  const requestedPosition =
    options?.position === "tail" || options?.position === "older" ? options.position : "replace";
  const built = buildSnapshotMessages(snapshotSource, currentMessages);
  const snapshotIDs = built.snapshotIDs;
  const snapshotPartIDs = built.snapshotPartIDs;
  const adoptedIDs = new Set();
  const disjoint =
    requestedPosition === "tail" &&
    currentOrder.length > 0 &&
    built.order.length > 0 &&
    !built.order.some((id) => currentOrder.includes(id));
  const position = disjoint ? "replace" : requestedPosition;
  const emptyPage =
    built.order.length === 0 && (position === "tail" || position === "older");

  let order;
  let messages;
  if (emptyPage) {
    order = [...currentOrder];
    messages = new Map();
    for (const [id, record] of currentMessages) {
      const cloned = cloneMessage(record);
      if (cloned !== null) {
        messages.set(id, cloned);
      }
    }
  } else if (position === "tail") {
    const currentIndex = new Map();
    for (let index = 0; index < currentOrder.length; index++) {
      currentIndex.set(currentOrder[index], index);
    }
    let anchor = -1;
    for (const id of built.order) {
      const index = currentIndex.get(id);
      if (index !== undefined) {
        anchor = index;
        break;
      }
    }
    const prefixEnd = anchor < 0 ? currentOrder.length : anchor;
    const seen = new Set();
    const prefixIDs = [];
    for (let index = 0; index < prefixEnd; index++) {
      const id = currentOrder[index];
      if (seen.has(id) || snapshotIDs.has(id)) {
        continue;
      }
      const record = currentMessages.get(id);
      if (record === undefined || isTransientLocal(id, record)) {
        continue;
      }
      seen.add(id);
      prefixIDs.push(id);
    }
    const suffixIDs = [];
    if (anchor >= 0) {
      for (let index = anchor + 1; index < currentOrder.length; index++) {
        const id = currentOrder[index];
        if (seen.has(id) || snapshotIDs.has(id)) {
          continue;
        }
        const record = currentMessages.get(id);
        if (record === undefined || isTransientLocal(id, record)) {
          continue;
        }
        seen.add(id);
        suffixIDs.push(id);
      }
    }
    order = [];
    messages = new Map(built.messages);
    for (const id of prefixIDs) {
      const cloned = cloneMessage(currentMessages.get(id));
      if (cloned === null) {
        continue;
      }
      sealPreservedRecord(cloned);
      messages.set(id, cloned);
      order.push(id);
    }
    for (const id of built.order) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      order.push(id);
    }
    for (const id of suffixIDs) {
      const cloned = cloneMessage(currentMessages.get(id));
      if (cloned === null) {
        continue;
      }
      messages.set(id, cloned);
      order.push(id);
    }
  } else if (position === "older") {
    const seen = new Set();
    order = [];
    messages = new Map(built.messages);
    for (const id of built.order) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      order.push(id);
    }
    for (const id of currentOrder) {
      if (seen.has(id) || snapshotIDs.has(id)) {
        continue;
      }
      const record = currentMessages.get(id);
      if (record === undefined || isTransientLocal(id, record)) {
        continue;
      }
      const cloned = cloneMessage(record);
      if (cloned === null) {
        continue;
      }
      seen.add(id);
      messages.set(id, cloned);
      order.push(id);
    }
  } else {
    order = [...built.order];
    messages = new Map(built.messages);
  }

  if (!emptyPage) {
    const keepTransientOnly =
      disjoint || position !== "replace" || options?.keepOptimistic === "transient";
    for (const id of currentOrder) {
      const local = currentMessages.get(id);
      if (local === undefined) {
        continue;
      }
      if (keepTransientOnly) {
        if (!isTransientLocal(id, local)) {
          continue;
        }
      } else if (!isLocalOptimistic(id, local)) {
        continue;
      }
      const server = messages.get(id);
      if (server !== undefined) {
        messages.set(id, mergeOptimisticRecord(server, local));
        adoptedIDs.add(id);
        continue;
      }
      const cloned = cloneMessage(local);
      if (cloned === null) {
        continue;
      }
      if (position !== "replace" && order.includes(id)) {
        continue;
      }
      messages.set(id, cloned);
      order.push(id);
    }
  }

  applySnapshotSealing(order, messages, snapshotIDs);

  let contentDiscarded = options?.contentDiscarded === true || options?.discardedContent === true;
  let nextPendingDeltas = new Map();
  if (base?.pendingDeltas instanceof Map) {
    const partIDs = new Set();
    for (const record of messages.values()) {
      for (const partID of record.parts.keys()) {
        partIDs.add(partID);
      }
    }
    for (const [partID, text] of base.pendingDeltas) {
      if (snapshotPartIDs.has(partID) || !partIDs.has(partID)) {
        contentDiscarded = true;
        continue;
      }
      nextPendingDeltas.set(partID, text);
    }
  } else {
    nextPendingDeltas = new Map();
  }

  const openParts = preservedOpenParts(
    base,
    order,
    messages,
    base?.openParts instanceof Set ? base.openParts : new Set(),
  );

  const sessionID = asString(options?.sessionID) ?? base?.sessionID ?? null;
  const capturedTurnGeneration = asNumber(
    options?.capturedTurnGeneration ?? options?.turnGeneration,
  );
  const turnChanged =
    capturedTurnGeneration !== undefined &&
    capturedTurnGeneration !== (asNumber(base?.turnGeneration) ?? 0);

  const generation = (asNumber(base?.generation) ?? 0) + 1;
  const queuedFromTurn = turn === null ? null : normalizeStringList(turn.queuedPromptIDs);
  const store = {
    sessionID,
    generation,
    turnGeneration: asNumber(base?.turnGeneration) ?? 0,
    order,
    messages,
    activePromptID: turn === null ? (base?.activePromptID ?? null) : asString(turn.activePromptID) ?? null,
    queue: queuedFromTurn === null
      ? (Array.isArray(base?.queue) ? [...base.queue] : [])
      : [...queuedFromTurn],
    openParts,
    lastSeqByStream:
      base?.lastSeqByStream instanceof Map ? new Map(base.lastSeqByStream) : new Map(),
    currentStreamID: base?.currentStreamID ?? null,
    pendingDeltas: nextPendingDeltas,
    agentStatus: base?.agentStatus ?? null,
    connection: base?.connection ?? "live",
  };

  if (turn === null) {
    const sessionStatusType =
      asString(options?.sessionStatusType) ?? asString(store.agentStatus?.type);
    const derived = deriveQueue(store, {
      sessionStatusType,
      allowPromotion: options?.allowPromotion,
    });
    store.queue = [...derived.queuedIDs];
    store.activePromptID = derived.nextActivePromptID;
    for (const id of order) {
      const record = messages.get(id);
      if (record === undefined || record.optimistic === undefined) {
        continue;
      }
      record.optimistic = presentationState(store, id, derived, !adoptedIDs.has(id));
    }
  } else {
    applyTurnPresentation(messages, order, queuedFromTurn ?? [], asString(turn.runningPromptID));
  }

  return { store, contentDiscarded, turnChanged, disjoint };
}

/**
 * @param {Record<string, unknown>} record
 * @returns {string | null}
 */
function placeholderPartID(record) {
  for (const id of record.partOrder) {
    const part = record.parts.get(id);
    if (part === undefined || part.type !== "text") {
      continue;
    }
    const data = partData(part);
    if (part.provisional === true || data.provisional === true || data.placeholder === true) {
      return id;
    }
  }
  return null;
}

/**
 * @param {Record<string, unknown>} event
 * @returns {string | undefined}
 */
function bufferedEventMessageID(event) {
  if (!isRecord(event)) {
    return undefined;
  }
  const direct = asString(event.messageID);
  if (direct !== undefined) {
    return direct;
  }
  const properties = isRecord(event.properties) ? event.properties : undefined;
  if (properties === undefined) {
    return undefined;
  }
  const info = isRecord(properties.info) ? properties.info : undefined;
  if (info !== undefined) {
    const id = asString(info.id);
    if (id !== undefined) {
      return id;
    }
  }
  const part = isRecord(properties.part) ? properties.part : undefined;
  if (part !== undefined) {
    const messageID = asString(part.messageID);
    if (messageID !== undefined) {
      return messageID;
    }
  }
  return asString(properties.messageID);
}

/**
 * @param {Record<string, unknown>} event
 * @returns {Record<string, unknown> | undefined}
 */
function bufferedEventInfo(event) {
  const properties = isRecord(event.properties) ? event.properties : undefined;
  if (properties !== undefined && isRecord(properties.info)) {
    return properties.info;
  }
  if (isRecord(event.info)) {
    return event.info;
  }
  if (isRecord(event.message)) {
    return event.message;
  }
  if (asString(event.messageID) !== undefined) {
    return event;
  }
  return undefined;
}

/**
 * @param {Record<string, unknown>} event
 * @returns {Record<string, unknown> | undefined}
 */
function bufferedEventPart(event) {
  const properties = isRecord(event.properties) ? event.properties : undefined;
  if (properties !== undefined && isRecord(properties.part)) {
    return properties.part;
  }
  return isRecord(event.part) ? event.part : undefined;
}

/**
 * @param {MessageRecord} record
 * @param {Record<string, unknown>} event
 * @param {string | null} placeholderID
 * @returns {string | null}
 */
function applyBufferedEvent(record, event, placeholderID) {
  const type = asString(event.type);
  if (type === "message.updated") {
    const info = bufferedEventInfo(event);
    if (info === undefined) {
      return placeholderID;
    }
    const role = asString(info.role);
    if (role === "user" || role === "assistant") {
      record.role = role;
    }
    const parentID = asString(info.parentID);
    if (parentID !== undefined) {
      record.parentID = parentID;
    }
    const finish = asString(info.finish);
    if (finish !== undefined) {
      record.finish = finish;
    }
    if (isRecord(info.time)) {
      record.time = {
        created: asNumber(info.time.created),
        completed: asNumber(info.time.completed),
      };
    }
    if (Array.isArray(info.attachments) && info.attachments.length > 0) {
      record.attachments = normalizeAttachments(info.attachments);
    }
    return placeholderID;
  }
  if (type !== "message.part.updated" && type !== "message.part.delta") {
    return placeholderID;
  }

  const part = bufferedEventPart(event);
  if (part === undefined) {
    return placeholderID;
  }
  const partID = asString(part.id) ?? asString(event.partID) ?? placeholderID;
  if (partID === null || partID === undefined) {
    return placeholderID;
  }
  const partType = asString(part.type) ?? asString(event.partType) ?? "text";

  if (partType === "text" && placeholderID !== null) {
    const oldIndex = record.partOrder.indexOf(placeholderID);
    const placeholder = record.parts.get(placeholderID);
    record.parts.delete(placeholderID);
    record.partOrder = record.partOrder.filter((id) => id !== placeholderID);
    const data = isRecord(part.data) ? { ...part.data } : { ...part };
    const replacement = {
      id: partID,
      type: partType,
      data,
      provisional: false,
      partial: part.partial === true,
      sealed: placeholder?.sealed === true,
      version: (placeholder?.version ?? 0) + 1,
    };
    record.parts.delete(partID);
    record.parts.set(partID, replacement);
    const insertAt = oldIndex < 0 ? record.partOrder.length : oldIndex;
    record.partOrder.splice(insertAt, 0, partID);
    return null;
  }

  const existing = record.parts.get(partID);
  const data = isRecord(part.data) ? { ...part.data } : { ...part };
  if (partType === "text" && type === "message.part.delta") {
    const previousText = existing === undefined ? "" : (partText(existing) ?? "");
    data.text = `${previousText}${asString(part.delta) ?? ""}`;
  }
  record.parts.set(partID, {
    id: partID,
    type: partType,
    data,
    provisional: part.provisional === true,
    partial: part.partial === true,
    sealed: existing?.sealed === true,
    version: (existing?.version ?? 0) + 1,
  });
  if (!record.partOrder.includes(partID)) {
    record.partOrder.push(partID);
  }
  return placeholderID === partID ? null : placeholderID;
}

/**
 * Rekey a local optimistic user row to its server message ID in one store mutation.
 *
 * @param {ThreadStore} store
 * @param {{
 *   tempID: string,
 *   serverID: string,
 *   bufferedEvents?: Array<Record<string, unknown>>,
 *   sessionStatusType?: string,
 *   allowPromotion?: boolean,
 *   turn?: { queuedPromptIDs?: string[], runningPromptID?: string | null, activePromptID?: string | null }
 * }} options
 * @returns {{ store: ThreadStore, consumed: boolean }}
 */
export function rekeyOptimistic(store, options) {
  const turn = isRecord(options?.turn) ? options.turn : null;
  const tempID = asString(options?.tempID);
  const serverID = asString(options?.serverID);
  if (tempID === undefined || serverID === undefined) {
    return { store, consumed: false };
  }
  const currentMessages = store?.messages instanceof Map ? store.messages : new Map();
  const temp = currentMessages.get(tempID);
  if (temp === undefined) {
    return { store, consumed: false };
  }
  if (tempID === serverID) {
    return { store, consumed: false };
  }

  const currentOrder = Array.isArray(store?.order) ? store.order : [];
  const existing = currentMessages.get(serverID);
  let merged;
  if (existing !== undefined) {
    merged = mergeOptimisticRecord(existing, temp);
    merged.id = serverID;
  } else {
    merged = cloneMessage(temp);
    if (merged === null) {
      return { store, consumed: false };
    }
    merged.id = serverID;
  }
  merged.version = Math.max(temp.version, existing?.version ?? 0) + 1;
  merged.origin = "server";

  let placeholderID = placeholderPartID(merged);
  if (Array.isArray(options?.bufferedEvents)) {
    for (const event of options.bufferedEvents) {
      if (bufferedEventMessageID(event) !== serverID) {
        continue;
      }
      placeholderID = applyBufferedEvent(merged, event, placeholderID);
    }
  }

  const tempIndex = currentOrder.indexOf(tempID);
  const remaining = currentOrder.filter((id) => id !== tempID && id !== serverID);
  const insertAt =
    tempIndex < 0
      ? remaining.length
      : currentOrder.slice(0, tempIndex).filter((id) => id !== serverID).length;
  remaining.splice(Math.min(insertAt, remaining.length), 0, serverID);

  const messages = new Map(currentMessages);
  messages.delete(tempID);
  messages.set(serverID, merged);

  const queuedFromTurn = turn === null ? null : normalizeStringList(turn.queuedPromptIDs);
  const nextStore = {
    sessionID: store?.sessionID ?? null,
    generation: asNumber(store?.generation) ?? 0,
    turnGeneration: asNumber(store?.turnGeneration) ?? 0,
    order: remaining,
    messages,
    activePromptID:
      turn === null ? (store?.activePromptID ?? null) : (asString(turn.activePromptID) ?? null),
    queue:
      queuedFromTurn === null
        ? Array.isArray(store?.queue)
          ? [...store.queue]
          : []
        : [...queuedFromTurn],
    openParts: store?.openParts instanceof Set ? new Set(store.openParts) : new Set(),
    lastSeqByStream:
      store?.lastSeqByStream instanceof Map ? new Map(store.lastSeqByStream) : new Map(),
    currentStreamID: store?.currentStreamID ?? null,
    pendingDeltas:
      store?.pendingDeltas instanceof Map ? new Map(store.pendingDeltas) : new Map(),
    agentStatus: store?.agentStatus ?? null,
    connection: store?.connection ?? "live",
  };

  const serverIndex = remaining.indexOf(serverID);
  let consumed = false;
  for (const record of messages.values()) {
    if (record.role !== "assistant" || typeof record.parentID !== "string") {
      continue;
    }
    if (!hasVisiblePart(record)) {
      continue;
    }
    const parentIndex = remaining.indexOf(record.parentID);
    if (parentIndex >= 0 && parentIndex >= serverIndex) {
      consumed = true;
      break;
    }
  }

  if (turn === null) {
    const sessionStatusType =
      asString(options?.sessionStatusType) ?? asString(nextStore.agentStatus?.type);
    const derived = deriveQueue(nextStore, {
      sessionStatusType,
      allowPromotion: options?.allowPromotion,
    });
    nextStore.queue = [...derived.queuedIDs];
    nextStore.activePromptID = derived.nextActivePromptID;
    if (merged.optimistic === "unknown") {
      merged.optimistic = "unknown";
    } else if (consumed || derived.activeID === serverID) {
      merged.optimistic = "accepted";
    } else if (derived.queuedIDs.includes(serverID)) {
      merged.optimistic = "queued";
    } else {
      merged.optimistic = "accepted";
    }
  } else {
    const queued = queuedFromTurn ?? [];
    const runningPromptID = asString(turn.runningPromptID);
    if (merged.optimistic === "unknown" || merged.optimistic === "sending") {
      // Preserve an in-flight delivery state until the snapshot or user resolves it.
    } else if (queued.includes(serverID) && serverID !== runningPromptID) {
      merged.optimistic = "queued";
    } else {
      merged.optimistic = "accepted";
    }
  }
  return { store: nextStore, consumed };
}

/**
 * @param {string} line
 * @returns {{
 *   cells: string[],
 *   sawSeparator: boolean
 * }}
 */
function splitTableCells(line) {
  const cells = [];
  let current = "";
  let inCode = false;
  let codeRun = 0;
  let sawSeparator = false;
  let index = 0;
  while (index < line.length) {
    const char = line[index];
    if (char === "`") {
      let run = 1;
      while (line[index + run] === "`") {
        run++;
      }
      if (inCode && run === codeRun) {
        inCode = false;
        codeRun = 0;
      } else if (!inCode) {
        inCode = true;
        codeRun = run;
      }
      current += "`".repeat(run);
      index += run;
      continue;
    }
    if (char === "\\" && line[index + 1] === "|" && !inCode) {
      current += "|";
      index += 2;
      continue;
    }
    if (char === "|" && !inCode) {
      sawSeparator = true;
      cells.push(current);
      current = "";
      index++;
      continue;
    }
    current += char;
    index++;
  }
  cells.push(current);

  const trimmedStart = line.trimStart();
  const trimmedEnd = line.trimEnd();
  let start = 0;
  let end = cells.length;
  if (trimmedStart.startsWith("|") && end - start >= 2 && (cells[start] ?? "").trim() === "") {
    start++;
  }
  if (
    trimmedEnd.endsWith("|") &&
    end - start >= 2 &&
    (cells[end - 1] ?? "").trim() === ""
  ) {
    end--;
  }
  return {
    cells: cells.slice(start, end).map((cell) => cell.trim()),
    sawSeparator,
  };
}

/**
 * @param {string} cell
 * @returns {"left" | "center" | "right"}
 */
function alignmentFor(cell) {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) {
    return "center";
  }
  if (right) {
    return "right";
  }
  return "left";
}

/**
 * @param {string} cell
 * @returns {string}
 */
function boundedCell(cell) {
  return cell.slice(0, TABLE_MAX_CELL_CHARS);
}

/**
 * Parse a GFM pipe table starting at `startIndex`.
 *
 * Delimiters use GFM `-+` with optional alignment colons. Header/delimiter cell counts must match;
 * escaped pipes and pipes inside backtick code spans do not split cells. Outer leading/trailing
 * pipes are optional. The parser ignores a prose line with a pipe when the following delimiter line
 * has a different cell count. Caps: 16 columns (not a table), 200 body rows (`truncated`), and
 * 2,000 characters per cell. An unmarked delimiter defaults to left alignment.
 *
 * @param {string[]} lines
 * @param {number} startIndex
 * @returns {{
 *   headers: Array<{ text: string, align: "left" | "center" | "right" }>,
 *   rows: string[][],
 *   truncated: boolean,
 *   nextIndex: number
 * } | null}
 */
export function parseMarkdownTable(lines, startIndex) {
  if (!Array.isArray(lines) || !Number.isInteger(startIndex) || startIndex < 0) {
    return null;
  }
  const headerLine = lines[startIndex];
  const delimiterLine = lines[startIndex + 1];
  if (typeof headerLine !== "string" || typeof delimiterLine !== "string") {
    return null;
  }

  const header = splitTableCells(headerLine);
  if (!header.sawSeparator) {
    return null;
  }
  const delimiter = splitTableCells(delimiterLine);
  if (delimiter.cells.length !== header.cells.length) {
    return null;
  }
  if (header.cells.length === 1 && (!header.sawSeparator || !delimiter.sawSeparator)) {
    return null;
  }
  if (header.cells.length > TABLE_MAX_COLUMNS) {
    return null;
  }
  const aligns = [];
  for (const cell of delimiter.cells) {
    if (!/^:?-+:?$/.test(cell)) {
      return null;
    }
    aligns.push(alignmentFor(cell));
  }

  const headers = header.cells.map((text, index) => ({
    text: boundedCell(text),
    align: aligns[index],
  }));

  const rows = [];
  let index = startIndex + 2;
  let truncated = false;
  while (index < lines.length) {
    const line = lines[index];
    if (typeof line !== "string") {
      break;
    }
    const split = splitTableCells(line);
    if (line.trim() === "" || !split.sawSeparator) {
      break;
    }
    if (rows.length < TABLE_MAX_ROWS) {
      const row = [];
      for (let column = 0; column < headers.length; column++) {
        row.push(boundedCell(split.cells[column] ?? ""));
      }
      rows.push(row);
    } else {
      truncated = true;
    }
    index++;
  }

  return { headers, rows, truncated, nextIndex: index };
}

function unknownChip(t) {
  return {
    state: "cancelled",
    icon: "slash",
    label: localize(t, "chat.tool.status.unknown", "Unknown"),
  };
}

export function runtimeChip(state, t) {
  switch (state === "failed" ? "error" : state) {
    case "starting":
      return {
        state: "dispatching",
        icon: "loader",
        label: localize(t, "chat.tool.status.starting", "Starting"),
      };
    case "running":
      return {
        state: "in_progress",
        icon: "activity",
        label: localize(t, "chat.tool.status.running", "Running"),
      };
    case "stopped":
      return {
        state: "queued",
        icon: "clock",
        label: localize(t, "chat.tool.status.stopped", "Stopped"),
      };
    case "error":
      return {
        state: "failed",
        icon: "alert-triangle",
        label: localize(t, "chat.tool.status.error", "Error"),
      };
    default:
      return unknownChip(t);
  }
}

/**
 * Built-in coordinator MCP tools reach opencode as `hanse_<name>`; managed web tools as
 * `hanse_web_<name>`. Rendering keys off the normalized name so one renderer covers both the
 * prefixed runtime id and any unprefixed fixture.
 */
export function normalizeToolName(tool) {
  const value = String(tool ?? "");
  return value.startsWith("hanse_") ? value.slice("hanse_".length) : value;
}

export function isHanseTool(tool) {
  return String(tool ?? "").startsWith("hanse_");
}

const HANSE_TOOL_LABELS = {
  show_image: "Show image",
  send_file: "Send file",
  ssh_exec: "SSH exec",
  ssh_upload: "SSH upload",
  ssh_download: "SSH download",
  ssh_list_hosts: "SSH hosts",
  request_sibling_change: "Handoff request",
  list_apps: "Apps",
  handoff_status: "Handoff status",
  deliver_handoff: "Handoff reply",
  create_skill: "Create skill",
  list_skills: "Skills",
  get_skill: "Skill",
  update_skill: "Update skill",
  set_skill_enabled: "Toggle skill",
  override_skill: "Override skill",
  preview_open: "Preview",
  preview_close: "Preview close",
  preview_list: "Previews",
  web_search: "Web search",
  web_fetch: "Web fetch",
  list_projects: "Projects",
  get_app: "App",
  get_settings: "Settings",
  set_setting: "Set setting",
  inherit_setting: "Inherit setting",
  start_app: "Start app",
  restart_app: "Restart app",
  create_project: "Create project",
  add_app: "Add app",
  list_dir: "List directory",
  read_file: "Read file",
  write_file: "Write file",
};

export function toolDisplayName(tool, t) {
  const raw = String(tool ?? "tool");
  if (!isHanseTool(raw)) return raw;
  const name = normalizeToolName(raw);
  const label = HANSE_TOOL_LABELS[name];
  return label !== undefined
    ? localize(t, `chat.tool.display.${name}`, label)
    : name.replaceAll("_", " ");
}

export function parseToolJsonOutput(output) {
  if (typeof output !== "string") return null;
  const trimmed = output.trim();
  if (trimmed.length === 0 || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    const value = JSON.parse(trimmed);
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

export function toolFailure(value) {
  if (!isRecord(value) || value.ok !== false) return null;
  const code = typeof value.code === "string" ? value.code : "";
  const message = typeof value.message === "string" ? value.message : "";
  if (code.length === 0 && message.length === 0) return null;
  return { code, message };
}

export function formatByteCount(value, locale) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "";
  const number = (amount, digits) =>
    typeof locale === "string"
      ? new Intl.NumberFormat(locale, {
          maximumFractionDigits: digits,
          useGrouping: false,
        }).format(amount)
      : String(amount);
  if (value < 1024) return `${number(Math.round(value), 0)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let amount = value / 1024;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  const rounded = amount >= 10 ? Math.round(amount) : Math.round(amount * 10) / 10;
  return `${number(rounded, 1)} ${units[index]}`;
}

export function shortIdentifier(value, length = 8) {
  const text = String(value ?? "");
  return text.length <= length ? text : text.slice(0, length);
}

function inputString(input, key) {
  return isRecord(input) && typeof input[key] === "string" ? input[key] : "";
}

function outputArray(value, key) {
  return isRecord(value) && Array.isArray(value[key]) ? value[key] : null;
}

export function toolSummaryText(tool, input, output, t) {
  const name = normalizeToolName(tool);
  const out = isRecord(output) ? output : null;
  const skill = out !== null && isRecord(out.skill) ? out.skill : null;
  const host = inputString(input, "host_id");
  const withHost = (value) => (host.length > 0 ? `${value} @ ${host}` : value);
  switch (name) {
    case "ssh_exec": {
      const command = inputString(input, "command");
      return command.length > 0
        ? withHost(command)
        : host.length > 0
          ? localize(t, "chat.tool.summary.onHost", `on ${host}`, { host })
          : null;
    }
    case "ssh_upload": {
      const local = inputString(input, "local_path");
      const remote = inputString(input, "remote_path");
      if (local.length === 0 && remote.length === 0) return null;
      return withHost(`${local || "?"} → ${remote || "?"}`);
    }
    case "ssh_download": {
      const local = inputString(input, "local_path");
      const remote = inputString(input, "remote_path");
      if (local.length === 0 && remote.length === 0) return null;
      return withHost(`${remote || "?"} → ${local || "?"}`);
    }
    case "ssh_list_hosts": {
      if (Array.isArray(output)) {
        const count = output.length;
        return localize(
          t,
          "chat.tool.summary.hosts",
          `${count} host${count === 1 ? "" : "s"}`,
          { count },
          count,
        );
      }
      return localize(t, "chat.tool.summary.sshHosts", "SSH hosts");
    }
    case "request_sibling_change": {
      const to = inputString(input, "to");
      const summary = inputString(input, "summary");
      if (to.length === 0 && summary.length === 0) return null;
      return [to, summary].filter((part) => part.length > 0).join(": ");
    }
    case "list_apps": {
      const apps = out === null ? null : outputArray(out, "apps");
      if (apps === null) {
        return localize(t, "chat.tool.summary.applicationsTitle", "Applications");
      }
      const count = apps.length;
      return localize(
        t,
        "chat.tool.summary.applications",
        `${count} application${count === 1 ? "" : "s"}`,
        { count },
        count,
      );
    }
    case "handoff_status": {
      const handoff = out !== null && isRecord(out.handoff) ? out.handoff : null;
      const id = handoff !== null && typeof handoff.id === "string" ? handoff.id : inputString(input, "id");
      return id.length > 0 ? `#${shortIdentifier(id)}` : null;
    }
    case "deliver_handoff": {
      const id = inputString(input, "id");
      const outcome = inputString(input, "outcome");
      return id.length > 0
        ? `#${shortIdentifier(id)}${outcome.length > 0 ? ` · ${outcome}` : ""}`
        : null;
    }
    case "create_skill":
      return inputString(input, "name") || (skill !== null && typeof skill.name === "string" ? skill.name : null);
    case "get_skill":
    case "update_skill":
    case "set_skill_enabled":
    case "override_skill": {
      if (skill !== null && typeof skill.name === "string" && skill.name.length > 0) return skill.name;
      const id = inputString(input, "skill_id") || inputString(input, "source_skill_id");
      return id.length > 0
        ? localize(t, "chat.tool.summary.skillId", `skill #${id}`, { id })
        : null;
    }
    case "list_skills": {
      const effective = out === null ? null : outputArray(out, "effective");
      if (effective === null) {
        return localize(t, "chat.tool.summary.skillsTitle", "Skills");
      }
      const count = effective.length;
      return localize(
        t,
        "chat.tool.summary.skills",
        `${count} skill${count === 1 ? "" : "s"}`,
        { count },
        count,
      );
    }
    case "preview_list": {
      const previews = out === null ? null : outputArray(out, "previews");
      if (previews === null) {
        return localize(t, "chat.tool.summary.previewsTitle", "Previews");
      }
      const count = previews.length;
      return localize(
        t,
        "chat.tool.summary.previews",
        `${count} preview${count === 1 ? "" : "s"}`,
        { count },
        count,
      );
    }
    case "web_search":
      return (out !== null && typeof out.query === "string" ? out.query : "") || inputString(input, "query") || null;
    case "web_fetch":
      return (out !== null && typeof out.url === "string" ? out.url : "") || inputString(input, "url") || null;
    case "list_projects": {
      const projects = out === null ? null : outputArray(out, "projects");
      if (projects === null) {
        return localize(t, "chat.tool.summary.projectsTitle", "Projects");
      }
      const count = projects.length;
      return localize(
        t,
        "chat.tool.summary.projects",
        `${count} project${count === 1 ? "" : "s"}`,
        { count },
        count,
      );
    }
    case "get_app": {
      const app = out !== null && isRecord(out.app) ? out.app : null;
      return app !== null && typeof app.appKey === "string"
        ? app.appKey
        : inputString(input, "app_key") || inputString(input, "project_id") || null;
    }
    case "get_settings":
      return (
        inputString(input, "app_key") ||
        inputString(input, "project_id") ||
        localize(t, "chat.tool.summary.settings", "Settings")
      );
    case "set_setting":
    case "inherit_setting":
      return inputString(input, "key") || null;
    case "start_app":
    case "restart_app":
      return inputString(input, "app_key") || inputString(input, "project_id") || null;
    case "create_project": {
      const project = out !== null && isRecord(out.project) ? out.project : null;
      return project !== null && typeof project.name === "string"
        ? project.name
        : inputString(input, "name") || null;
    }
    case "add_app": {
      const app = out !== null && isRecord(out.app) ? out.app : null;
      return app !== null && typeof app.appKey === "string"
        ? app.appKey
        : inputString(input, "app_key") || inputString(input, "name") || null;
    }
    case "list_dir":
      return (
        inputString(input, "path") ||
        localize(t, "chat.tool.summary.workspace", "workspace")
      );
    case "read_file":
    case "write_file":
      return inputString(input, "path") || null;
    default:
      return null;
  }
}

export function toolStatusChip(status, t) {
  switch (status) {
    case "running":
      return {
        state: "in_progress",
        icon: "activity",
        label: localize(t, "chat.tool.status.running", "Running"),
      };
    case "completed":
      return {
        state: "delivered",
        icon: "check",
        label: localize(t, "chat.tool.status.completed", "Completed"),
      };
    case "error":
      return {
        state: "failed",
        icon: "alert-triangle",
        label: localize(t, "chat.tool.status.error", "Error"),
      };
    case "pending":
      return {
        state: "queued",
        icon: "clock",
        label: localize(t, "chat.tool.status.pending", "Pending"),
      };
    default:
      return unknownChip(t);
  }
}

/**
 * The truthful generation-row label. Returns `null` when the row must not exist.
 *
 * `queuedCount` is the T13 display count (a running prompt excluded, an idle head included).
 * `Waiting for you` and `Paused` never create the row; `Ready` alone is never rendered.
 *
 * @param {{
 *   waiting?: boolean,
 *   sending?: boolean,
 *   unknown?: boolean,
 *   paused?: boolean,
 *   statusType?: string | null,
 *   runningTool?: string | null,
 *   unsealedReasoning?: boolean,
 *   unsealedText?: boolean,
 *   queuedCount?: number,
 *   queuedTruncated?: boolean,
 *   settling?: boolean,
 *   subagent?: string | null
 * }} [input]
 * @returns {string | null}
 */
export function generationLabel(input, t) {
  const state = input === null || typeof input !== "object" ? {} : input;
  if (state.waiting === true || state.paused === true) return null;
  if (state.sending === true) {
    return localize(t, "chat.generation.sending", "Sending");
  }
  if (state.unknown === true) {
    return localize(t, "chat.generation.deliveryUnknown", "Delivery unknown");
  }
  const count =
    typeof state.queuedCount === "number" && Number.isFinite(state.queuedCount)
      ? Math.max(0, Math.floor(state.queuedCount))
      : 0;
  const plus = state.queuedTruncated === true ? "+" : "";
  const suffix = count > 0 ? ` · ${count}${plus} queued` : "";
  const withQueue = (label) =>
    count > 0
      ? localize(
          t,
          "chat.generation.withQueue",
          `${label}${suffix}`,
          { label, count, plus },
          count,
        )
      : label;
  if (state.statusType === "retry") {
    return withQueue(localize(t, "chat.generation.retrying", "Retrying"));
  }
  if (
    state.statusType === "busy" &&
    typeof state.runningTool === "string" &&
    state.runningTool.length > 0
  ) {
    return withQueue(
      localize(
        t,
        "chat.generation.runningTool",
        `Running ${state.runningTool}`,
        { tool: state.runningTool },
      ),
    );
  }
  if (state.statusType === "busy") {
    if (state.unsealedReasoning === true) {
      return withQueue(localize(t, "chat.generation.thinking", "Thinking"));
    }
    if (state.unsealedText === true) {
      return withQueue(localize(t, "chat.generation.working", "Working"));
    }
    return withQueue(localize(t, "chat.generation.thinking", "Thinking"));
  }
  if (state.statusType === "idle" && state.settling !== true) {
    if (typeof state.subagent === "string" && state.subagent.length > 0) {
      return withQueue(state.subagent);
    }
    return count > 0 ? withQueue(localize(t, "chat.generation.ready", "Ready")) : null;
  }
  return null;
}

/* ------------------------------------------------------------------------- */
/* Chat interaction helpers                                                  */
/* ------------------------------------------------------------------------- */

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeEpochMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value < 1e12 ? value * 1000 : value;
}

/**
 * Primary composer button mode and disabled state.
 *
 * @param {{
 *   turnActive?: boolean,
 *   hasDraft?: boolean,
 *   hasAttachments?: boolean,
 *   attachmentCount?: number,
 *   sessionId?: string | null,
 *   acceptanceBusy?: boolean,
 *   promptsWaiting?: boolean,
 *   abortPending?: boolean
 * }} [input]
 * @returns {{ mode: "stop" | "send", disabled: boolean }}
 */
export function composerAction(input) {
  const state = input === null || typeof input !== "object" ? {} : input;
  const hasAttachments =
    state.hasAttachments === true ||
    (typeof state.attachmentCount === "number" && state.attachmentCount > 0);
  const hasDraft = state.hasDraft === true || hasAttachments;
  const stop =
    state.turnActive === true &&
    hasDraft === false &&
    state.sessionId !== null &&
    state.acceptanceBusy === false;
  const disabled = stop
    ? state.abortPending === true
    : state.acceptanceBusy === true || state.promptsWaiting === true;
  return { mode: stop ? "stop" : "send", disabled };
}

const SLASH_COMMAND_ONLY = /^\/(?!\/)\S*$/;

/**
 * A draft that is only a slash-command token (or a bare `/`) never creates a session or a server
 * draft. A later argument (`/help x`) is ordinary input.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSlashCommandOnly(text) {
  if (typeof text !== "string") return false;
  return SLASH_COMMAND_ONLY.test(text.trim());
}

/**
 * Whitespace-only text is persisted as an empty draft so clearing the composer removes the row.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function draftTextForSave(text) {
  if (typeof text !== "string") return "";
  return text.trim().length === 0 ? "" : text;
}

/**
 * Stage A emptiness: no text and no attachments (attachments arrive in Stage B).
 *
 * @param {{ text?: unknown, attachmentCount?: unknown }} [input]
 * @returns {boolean}
 */
export function draftIsEmpty(input) {
  const state = input === null || typeof input !== "object" ? {} : input;
  const text = typeof state.text === "string" ? state.text.trim() : "";
  const count =
    typeof state.attachmentCount === "number" && Number.isFinite(state.attachmentCount)
      ? Math.max(0, state.attachmentCount)
      : 0;
  return text.length === 0 && count === 0;
}

/**
 * The send guard is `empty text && no attachments`, not empty text alone.
 *
 * @param {{ text?: unknown, attachmentCount?: unknown }} [input]
 * @returns {boolean}
 */
export function canSendDraft(input) {
  return !draftIsEmpty(input);
}

/**
 * The coordinator's UTF-8 cap for both a saved draft and one prompt. Keep this equal to
 * `MAX_DRAFT_BYTES` in `src/chat/state.ts`; `test/chat-limits.test.ts` guards the pair.
 */
export const MAX_CHAT_TEXT_BYTES = 32 * 1024;

/**
 * UTF-8 byte length, matching the server's `Buffer.byteLength(text, "utf8")` check.
 *
 * @param {unknown} text
 * @returns {number}
 */
export function textByteLength(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  return new TextEncoder().encode(text).length;
}

/**
 * True when the text cannot be saved as a draft or sent as a message.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function chatTextTooLarge(text) {
  return textByteLength(text) > MAX_CHAT_TEXT_BYTES;
}

/**
 * Rail/composer badge for the sessions-list augmentation.
 * `emptyDraft` means session_state.has_messages=0 and a draft exists.
 *
 * @param {{ hasText?: unknown, attachmentCount?: unknown, emptyDraft?: unknown } | null} draft
 * @returns {{ label: string, dot: boolean }}
 */
export function sessionDraftBadge(draft, t) {
  if (draft === null || typeof draft !== "object") return { label: "", dot: false };
  const hasText = draft.hasText === true;
  const hasAttachments =
    typeof draft.attachmentCount === "number" && draft.attachmentCount > 0;
  const present = hasText || hasAttachments;
  return {
    label:
      present && draft.emptyDraft === true
        ? localize(t, "chat.composer.draft", "Draft")
        : "",
    dot: present,
  };
}

/**
 * Normalize the GET /draft `pendingSends` array. Unknown entries and unknown states are dropped or
 * treated as `sending`; Stage A only needs id/text/state.
 *
 * @param {unknown} value
 * @returns {Array<{ id: string, messageID: string | null, text: string, attachments: Array<{ id: string, mode?: "auto" | "inline" | "file" }>, attachmentIDs: string[], state: "sending" | "failed" | "unknown", updatedAt: unknown }>}
 */
export function normalizePendingSends(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : null;
    if (id === null) continue;
    const state =
      raw.state === "failed" || raw.state === "unknown" ? raw.state : "sending";
    const attachments = normalizeAttachmentRefs(
      Array.isArray(raw.attachments) ? raw.attachments : raw.attachmentIDs,
    );
    out.push({
      id,
      messageID: typeof raw.messageID === "string" ? raw.messageID : null,
      text: typeof raw.text === "string" ? raw.text : "",
      attachments,
      attachmentIDs: attachments.map((attachment) => attachment.id),
      state,
      updatedAt: raw.updatedAt ?? null,
    });
  }
  return out;
}

/**
 * Per-state pending-send actions. `sending` is read-only; `failed` can be retried directly;
 * `unknown` retries with `{force:true}` after the explicit "Retry anyway" choice.
 *
 * @param {unknown} state
 * @returns {{ readOnly: boolean, canRetry: boolean, canRestore: boolean, retryLabel: string, force: boolean }}
 */
export function pendingSendActions(state, t) {
  if (state === "failed") {
    return {
      readOnly: false,
      canRetry: true,
      canRestore: true,
      retryLabel: localize(t, "common.retry", "Retry"),
      force: false,
    };
  }
  if (state === "unknown") {
    return {
      readOnly: false,
      canRetry: true,
      canRestore: false,
      retryLabel: localize(t, "chat.composer.retryAnyway", "Retry anyway"),
      force: true,
    };
  }
  return {
    readOnly: true,
    canRetry: false,
    canRestore: false,
    retryLabel: "",
    force: false,
  };
}

/**
 * One-line banner label for a pending send.
 *
 * @param {{ state?: unknown, text?: unknown } | null} entry
 * @returns {string}
 */
export function pendingSendLabel(entry, t) {
  const state = entry === null || typeof entry !== "object" ? "sending" : entry.state;
  const raw = entry !== null && typeof entry === "object" && typeof entry.text === "string"
    ? entry.text.trim().replace(/\s+/g, " ")
    : "";
  const count =
    entry !== null &&
    typeof entry === "object" &&
    Array.isArray(entry.attachments) &&
    entry.attachments.length > 0
      ? entry.attachments.length
      : entry !== null &&
          typeof entry === "object" &&
          Array.isArray(entry.attachmentIDs) &&
          entry.attachmentIDs.length > 0
        ? entry.attachmentIDs.length
        : 0;
  let preview = raw.length === 0 ? "" : `: ${raw.slice(0, 120)}`;
  if (preview.length === 0 && count > 0) {
    preview = `: ${localize(
      t,
      "chat.composer.attachmentsCount",
      `${count} ${count === 1 ? "attachment" : "attachments"}`,
      { count },
      count,
    )}`;
  }
  if (state === "failed") {
    return localize(t, "chat.composer.failedToSend", `Failed to send${preview}`, { preview });
  }
  if (state === "unknown") {
    return localize(
      t,
      "chat.composer.deliveryUnknownPreview",
      `Delivery unknown${preview}`,
      { preview },
    );
  }
  return localize(t, "chat.composer.sendingPreview", `Sending${preview}`, { preview });
}

/**
 * Client-side pre-check before POST delete-if-empty. The server re-checks everything; this only
 * avoids a pointless request and never treats a failed read as deletable.
 *
 * @param {{
 *   text?: unknown,
 *   attachmentCount?: unknown,
 *   hasPending?: boolean,
 *   acceptanceBusy?: boolean,
 *   draftLoaded?: boolean,
 *   hasHistory?: boolean
 * }} [input]
 * @returns {boolean}
 */
export function draftAutoDeleteEligible(input) {
  const state = input === null || typeof input !== "object" ? {} : input;
  return (
    draftIsEmpty(state) &&
    state.hasPending !== true &&
    state.acceptanceBusy !== true &&
    state.draftLoaded === true &&
    state.hasHistory !== true
  );
}

/**
 * A keepalive fetch is safe under the browser's ~64 KiB request cap; larger drafts use a normal
 * fetch while the page is alive.
 *
 * @param {unknown} payloadBytes
 * @param {number} [limitBytes]
 * @returns {"keepalive" | "fetch"}
 */
export function flushDraftTransport(payloadBytes, limitBytes = 64 * 1024) {
  if (typeof payloadBytes !== "number" || !Number.isFinite(payloadBytes)) return "fetch";
  return payloadBytes <= limitBytes ? "keepalive" : "fetch";
}

/**
 * Real turn-start time in ms: assistant creation first, activation fallback.
 *
 * @param {unknown} assistantCreated
 * @param {unknown} activated
 * @returns {number | null}
 */
export function elapsedSeed(assistantCreated, activated) {
  return normalizeEpochMs(assistantCreated) ?? normalizeEpochMs(activated);
}

/**
 * @param {unknown} partType
 * @returns {"text" | "reasoning" | null}
 */
export function provisionalPartType(partType) {
  return partType === "text" || partType === "reasoning" ? partType : null;
}

/**
 * Elapsed reasoning time in ms, or null without a finite start.
 *
 * @param {unknown} start
 * @param {unknown} end
 * @param {number} [now]
 * @returns {number | null}
 */
export function reasoningElapsedMs(start, end, now = Date.now()) {
  const startMs = normalizeEpochMs(start);
  if (startMs === null) return null;
  const endMs = normalizeEpochMs(end) ?? (Number.isFinite(now) ? now : Date.now());
  return Math.max(0, endMs - startMs);
}

/**
 * Follow the live bottom unless the frame is a prepend or the feed is unpinned.
 *
 * @param {{ prepend?: boolean, forceBottom?: boolean, pinned?: boolean }} [input]
 * @returns {boolean}
 */
export function autoscrollFollow(input) {
  const state = input === null || typeof input !== "object" ? {} : input;
  return state.prepend !== true && (state.forceBottom === true || state.pinned === true);
}

/**
 * One eased scroll step toward the target, never overshooting it.
 *
 * @param {number} current
 * @param {number} target
 * @param {number} [ease]
 * @returns {number}
 */
export function autoscrollStep(current, target, ease = 0.25) {
  const nextTarget = Number.isFinite(target) ? target : 0;
  const position = Number.isFinite(current) ? current : nextTarget;
  const ratio = Number.isFinite(ease) ? ease : 0.25;
  if (nextTarget - position <= 0.5) return nextTarget;
  return Math.min(nextTarget, position + Math.max(1, (nextTarget - position) * ratio));
}

/**
 * Whether a returning page must replace the app event stream.
 *
 * EventSource cannot prove a socket survived a suspended tab. A missing or CLOSED source is
 * always replaced. A source that stayed hidden long enough may be half-open, so it is replaced
 * too; a short hide leaves an OPEN source alone. A source still CONNECTING after the grace period
 * is replaced because the browser may have stopped retrying it.
 *
 * @param {{ hasSource?: boolean, readyState?: number | null, hiddenMs?: number,
 *   hiddenReconnectMs?: number, connectingReconnectMs?: number }} [input]
 * @returns {boolean}
 */
export function shouldResubscribe(input) {
  const state = input === null || typeof input !== "object" ? {} : input;
  if (state.hasSource !== true) return true;
  if (state.readyState === 2) return true; // EventSource.CLOSED
  const hiddenMs =
    typeof state.hiddenMs === "number" && Number.isFinite(state.hiddenMs)
      ? Math.max(0, state.hiddenMs)
      : 0;
  const hiddenReconnectMs =
    typeof state.hiddenReconnectMs === "number" && Number.isFinite(state.hiddenReconnectMs)
      ? state.hiddenReconnectMs
      : 30000;
  const connectingReconnectMs =
    typeof state.connectingReconnectMs === "number" &&
    Number.isFinite(state.connectingReconnectMs)
      ? state.connectingReconnectMs
      : 5000;
  if (hiddenMs >= hiddenReconnectMs) return true;
  return state.readyState === 0 && hiddenMs >= connectingReconnectMs; // EventSource.CONNECTING
}

/* ------------------------------------------------------------------------- */
/* Context usage                                                             */
/* ------------------------------------------------------------------------- */

/**
 * @typedef {Object} ContextModel
 * @property {string} [providerID]
 * @property {string} [modelID]
 */

/**
 * @typedef {Object} ContextAutoCompact
 * @property {boolean} [enabled]
 * @property {number} [percent]
 * @property {string} [source]
 * @property {string} [percentSource]
 */

/**
 * Design D4 snapshot, read defensively so a missing or partial payload renders as unknown.
 *
 * @typedef {Object} ContextSnapshot
 * @property {"ready" | "unknown" | "compacting" | string} [state]
 * @property {number | null} [used]
 * @property {number | null} [limit]
 * @property {number | null} [percent]
 * @property {ContextModel | null} [model]
 * @property {ContextAutoCompact | null} [autoCompact]
 * @property {string | null} [lastError]
 */

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * @param {unknown} snapshot
 * @returns {ContextSnapshot}
 */
function asSnapshot(snapshot) {
  return snapshot !== null && typeof snapshot === "object" ? snapshot : {};
}

/**
 * True when the snapshot carries a usable percentage, computed from used/limit when the
 * server omitted it. May exceed 100; callers clamp only the meter.
 *
 * @param {ContextSnapshot} snapshot
 * @returns {number | null}
 */
function snapshotPercent(snapshot) {
  if (isFiniteNumber(snapshot.percent)) return snapshot.percent;
  if (
    isFiniteNumber(snapshot.used) &&
    isFiniteNumber(snapshot.limit) &&
    snapshot.limit > 0
  ) {
    return Math.round((snapshot.used / snapshot.limit) * 100);
  }
  return null;
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatScaled(value, locale) {
  if (value < 10) {
    if (typeof locale === "string") {
      return new Intl.NumberFormat(locale, {
        maximumFractionDigits: 1,
        useGrouping: false,
      }).format(value);
    }
    return value.toFixed(1).replace(/\.0$/, "");
  }
  return String(Math.round(value));
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatFullNumber(value, locale) {
  const rounded = Math.round(value);
  if (typeof locale === "string") {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(rounded);
  }
  const sign = rounded < 0 ? "-" : "";
  return `${sign}${String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

/**
 * @param {ContextModel | null | undefined} model
 * @returns {string | null}
 */
function contextModelLabel(model) {
  if (model === null || model === undefined || typeof model !== "object") return null;
  const provider = typeof model.providerID === "string" ? model.providerID.trim() : "";
  const id = typeof model.modelID === "string" ? model.modelID.trim() : "";
  if (provider.length === 0 && id.length === 0) return null;
  if (provider.length === 0) return id;
  if (id.length === 0) return provider;
  return `${provider}/${id}`;
}

/**
 * Compact token text: `0`, `999`, `1.2k`, `124k`, `1.2m`. Missing values render as an em dash.
 *
 * @param {number | null | undefined} value
 * @returns {string}
 */
export function formatTokenCount(value, locale) {
  if (!isFiniteNumber(value) || value < 0) return "—";
  const rounded = Math.round(value);
  if (rounded < 1000) {
    if (typeof locale === "string") {
      return new Intl.NumberFormat(locale, {
        maximumFractionDigits: 0,
        useGrouping: false,
      }).format(rounded);
    }
    return String(rounded);
  }
  if (rounded < 1_000_000) {
    const thousands = rounded / 1000;
    if (thousands < 999.5) return `${formatScaled(thousands, locale)}k`;
  }
  return `${formatScaled(rounded / 1_000_000, locale)}m`;
}

/**
 * Meter width clamped to an integer 0..100. Unknown usage renders as 0.
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {number}
 */
export function contextMeterPercent(snapshot) {
  const percent = snapshotPercent(asSnapshot(snapshot));
  if (percent === null) return 0;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

/**
 * Chip label: `Context 62%`, `Context 124k` when the limit is unknown, `Context —` without usage,
 * or `Compacting` while a summarization is in flight.
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {string}
 */
export function contextChipLabel(snapshot, t, locale) {
  const value = asSnapshot(snapshot);
  if (value.state === "compacting") {
    return localize(t, "chat.context.chip.compacting", "Compacting");
  }
  if (value.state === "unknown") {
    return localize(t, "chat.context.chip.none", "Context —");
  }
  const percent = snapshotPercent(value);
  if (percent !== null) {
    return localize(
      t,
      "chat.context.chip.percent",
      `Context ${Math.round(percent)}%`,
      { percent: Math.round(percent) },
    );
  }
  if (isFiniteNumber(value.used)) {
    const tokens = formatTokenCount(value.used, locale);
    return localize(t, "chat.context.chip.tokens", `Context ${tokens}`, { tokens });
  }
  return localize(t, "chat.context.chip.none", "Context —");
}

/**
 * State token used for meter/chip styling: `ok`, `warning` (>=70), `danger` (>=90),
 * `compacting`, or `unknown`.
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {"ok" | "warning" | "danger" | "compacting" | "unknown"}
 */
export function contextStateClass(snapshot) {
  const value = asSnapshot(snapshot);
  if (value.state === "compacting") return "compacting";
  if (value.state === "unknown") return "unknown";
  const percent = snapshotPercent(value);
  if (percent === null) return "unknown";
  if (percent >= 90) return "danger";
  if (percent >= 70) return "warning";
  return "ok";
}

/**
 * Rail summary: `62% of 200k`, `124k tokens` when the limit is unknown, or an em dash.
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {string}
 */
export function contextSummary(snapshot, t, locale) {
  const value = asSnapshot(snapshot);
  if (value.state === "unknown") return "—";
  const percent = snapshotPercent(value);
  if (percent !== null && isFiniteNumber(value.limit) && value.limit > 0) {
    const rounded = Math.round(percent);
    const limit = formatTokenCount(value.limit, locale);
    return localize(
      t,
      "chat.context.chip.summaryPercent",
      `${rounded}% of ${limit}`,
      { percent: rounded, limit },
    );
  }
  if (isFiniteNumber(value.used)) {
    const tokens = formatTokenCount(value.used, locale);
    return localize(t, "chat.context.chip.summaryTokens", `${tokens} tokens`, { tokens });
  }
  return "—";
}

/**
 * Detail line: `124,000 / 200,000 tokens · provider/model` (tokens only without a limit).
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {string}
 */
export function contextDetail(snapshot, t, locale) {
  const value = asSnapshot(snapshot);
  if (value.state === "unknown" || !isFiniteNumber(value.used)) return "—";
  const used = formatFullNumber(value.used, locale);
  let tokens = localize(t, "chat.context.chip.detailSingle", `${used} tokens`, { used });
  if (isFiniteNumber(value.limit) && value.limit > 0) {
    const limit = formatFullNumber(value.limit, locale);
    tokens = localize(
      t,
      "chat.context.chip.detailTokens",
      `${used} / ${limit} tokens`,
      { used, limit },
    );
  }
  const model = contextModelLabel(value.model);
  return model === null ? tokens : `${tokens} · ${model}`;
}

/**
 * Auto-compaction line: `Auto-compact at 80%` or `Auto-compact off`.
 *
 * @param {ContextSnapshot | null | undefined} snapshot
 * @returns {string}
 */
export function autoCompactText(snapshot, t) {
  const value = asSnapshot(snapshot);
  const auto = value.autoCompact;
  if (auto === null || auto === undefined || typeof auto !== "object" || auto.enabled !== true) {
    return localize(t, "chat.context.chip.autoOff", "Auto-compact off");
  }
  if (isFiniteNumber(auto.percent)) {
    const percent = Math.round(auto.percent);
    return localize(
      t,
      "chat.context.chip.autoAt",
      `Auto-compact at ${percent}%`,
      { percent },
    );
  }
  return localize(t, "chat.context.chip.autoOn", "Auto-compact on");
}

const CONTEXT_ERROR_TEXT = {
  compaction_failed: "Compaction failed. Try again.",
  compaction_timeout: "Compaction timed out. Try again.",
  compaction_unavailable: "Compaction unavailable for this session.",
};

/**
 * Map a fixed `lastError` code to human text.
 *
 * @param {string | null | undefined} code
 * @returns {string}
 */
const CONTEXT_ERROR_KEYS = {
  compaction_failed: "errorFailed",
  compaction_timeout: "errorTimeout",
  compaction_unavailable: "errorUnavailable",
};

export function contextErrorText(code, t) {
  if (typeof code === "string" && Object.hasOwn(CONTEXT_ERROR_TEXT, code)) {
    return localize(t, `chat.context.chip.${CONTEXT_ERROR_KEYS[code]}`, CONTEXT_ERROR_TEXT[code]);
  }
  return localize(t, "chat.context.chip.errorFallback", "Compaction failed.");
}

/**
 * One session row as the sessions rail consumes it. Extra fields are preserved untouched.
 *
 * @typedef {Object} TreeSession
 * @property {string} id
 * @property {string} [parentID]
 * @property {string} [title]
 * @property {{ created?: number, updated?: number }} [time]
 */

/**
 * @typedef {Object} SessionTree
 * @property {Map<string, TreeSession>} nodes First occurrence per valid string id.
 * @property {Map<string, string[]>} childrenByParent Child ids per parent id, in upstream order.
 * @property {string[]} roots Top-level ids in upstream order; cycle nodes are promoted.
 */

/**
 * A parent link is usable only when it is a non-blank string that is not the node's own id.
 *
 * @param {unknown} value
 * @param {string} id
 * @returns {string | undefined}
 */
function usableParentID(value, id) {
  if (!isRecord(value)) return undefined;
  const parentID = asString(value.parentID);
  if (parentID === undefined || parentID.trim().length === 0 || parentID === id) return undefined;
  return parentID;
}

/**
 * Group a flat session list into a parent/child tree.
 *
 * Invalid ids are skipped and the first occurrence of a duplicate id wins. A node is a root when
 * its `parentID` is missing, blank, not a string, points at itself, or points at an unknown id.
 * Cycles are promoted at the first unreachable node in upstream order, so every valid node is
 * reachable from `roots` and no node is visited twice.
 *
 * @param {unknown} sessions
 * @returns {SessionTree}
 */
export function buildSessionTree(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const nodes = new Map();
  const order = [];
  for (const session of list) {
    if (!isRecord(session)) continue;
    const id = asString(session.id);
    if (id === undefined || id.length === 0 || nodes.has(id)) continue;
    nodes.set(id, session);
    order.push(id);
  }

  const childrenByParent = new Map();
  const rootIDs = new Set();
  for (const id of order) {
    const parentID = usableParentID(nodes.get(id), id);
    if (parentID === undefined || !nodes.has(parentID)) {
      rootIDs.add(id);
      continue;
    }
    const children = childrenByParent.get(parentID);
    if (children === undefined) childrenByParent.set(parentID, [id]);
    else children.push(id);
  }

  const visited = new Set();
  const walk = (start) => {
    const stack = [start];
    while (stack.length > 0) {
      const current = stack.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      const children = childrenByParent.get(current);
      if (!Array.isArray(children)) continue;
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push(children[index]);
      }
    }
  };

  for (const id of order) {
    if (rootIDs.has(id)) walk(id);
  }
  for (const id of order) {
    if (visited.has(id)) continue;
    rootIDs.add(id);
    walk(id);
  }

  return {
    nodes,
    childrenByParent,
    roots: order.filter((id) => rootIDs.has(id)),
  };
}

/**
 * The first root in upstream order, or null for an empty or malformed tree.
 *
 * @param {SessionTree | null | undefined} tree
 * @returns {string | null}
 */
export function firstRootId(tree) {
  const roots = tree?.roots;
  if (!Array.isArray(roots) || roots.length === 0) return null;
  return asString(roots[0]) ?? null;
}

/**
 * Ancestor ids of a session, ordered root -> immediate parent. Empty when the id is unknown.
 *
 * @param {SessionTree | null | undefined} tree
 * @param {unknown} id
 * @returns {string[]}
 */
export function ancestorIds(tree, id) {
  const nodes = tree?.nodes instanceof Map ? tree.nodes : new Map();
  const nodeID = asString(id);
  if (nodeID === undefined || nodeID.length === 0 || !nodes.has(nodeID)) return [];
  const ancestors = [];
  const seen = new Set([nodeID]);
  let current = nodeID;
  while (true) {
    const parentID = usableParentID(nodes.get(current), current);
    if (parentID === undefined || !nodes.has(parentID) || seen.has(parentID)) break;
    ancestors.push(parentID);
    seen.add(parentID);
    current = parentID;
  }
  return ancestors.reverse();
}

/**
 * A session id followed by its descendants in upstream order, cycle-safe. The id is always first,
 * even when it is absent from the tree.
 *
 * @param {SessionTree | null | undefined} tree
 * @param {unknown} id
 * @returns {string[]}
 */
export function collectSubtreeIds(tree, id) {
  const nodeID = asString(id);
  if (nodeID === undefined || nodeID.length === 0) return [];
  const childrenByParent = tree?.childrenByParent instanceof Map ? tree.childrenByParent : new Map();
  const collected = [];
  const seen = new Set();
  const stack = [nodeID];
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    collected.push(current);
    const children = childrenByParent.get(current);
    if (!Array.isArray(children)) continue;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index]);
    }
  }
  return collected;
}

/**
 * Active `busy`/`retry` descendants of a session, derived client-side from the session tree and the
 * live per-session status map. The session itself is excluded; ordering follows upstream tree order.
 *
 * @param {SessionTree | null | undefined} tree
 * @param {ReadonlyMap<string, { type?: string }> | null | undefined} statusBySession
 * @param {unknown} sessionId
 * @returns {{ count: number, firstId: string | null, firstTitle: string | null }}
 */
export function activeSubagents(tree, statusBySession, sessionId) {
  const empty = { count: 0, firstId: null, firstTitle: null };
  const ids = collectSubtreeIds(tree, sessionId);
  if (ids.length <= 1) return empty;
  const statuses =
    statusBySession !== null &&
    typeof statusBySession === "object" &&
    typeof statusBySession.get === "function"
      ? statusBySession
      : null;
  if (statuses === null) return empty;
  const nodes = tree?.nodes instanceof Map ? tree.nodes : null;
  let count = 0;
  let firstId = null;
  for (let index = 1; index < ids.length; index += 1) {
    const id = ids[index];
    const type = statuses.get(id)?.type;
    if (type !== "busy" && type !== "retry") continue;
    count += 1;
    if (firstId === null) firstId = id;
  }
  if (firstId === null) return empty;
  const title = nodes?.get(firstId)?.title;
  const firstTitle =
    typeof title === "string" && title.trim().length > 0 ? title.trim() : firstId.slice(0, 8);
  return { count, firstId, firstTitle };
}

/**
 * A single-line rail/thread label for active subagents, or `null` when there are none.
 *
 * @param {{ count?: number, firstTitle?: string | null } | null | undefined} summary
 * @returns {string | null}
 */
export function subagentStatusLabel(summary, t) {
  const count =
    typeof summary?.count === "number" && Number.isFinite(summary.count)
      ? Math.max(0, Math.floor(summary.count))
      : 0;
  if (count <= 0) return null;
  const raw =
    typeof summary.firstTitle === "string" && summary.firstTitle.trim().length > 0
      ? summary.firstTitle.trim()
      : "agent";
  const title = raw.length > 32 ? `${raw.slice(0, 32)}…` : raw;
  if (count > 1) {
    return localize(
      t,
      "chat.generation.subagentPlus",
      `Subagent: ${title} +${count - 1}`,
      { title, extra: count - 1 },
    );
  }
  return localize(t, "chat.generation.subagent", `Subagent: ${title}`, { title });
}

/* ------------------------------------------------------------------------------------------------
 * Agent image presentation
 *
 * Pure helpers over the HTTP `GET /api/apps/:app/image` view. The server derives one shared state
 * (D5); these helpers only choose what the chat shows, so the card, the banner, and the typed
 * errors cannot disagree about precedence.
 * ---------------------------------------------------------------------------------------------- */

/**
 * @typedef {"current" | "restart_required" | "rebuild_required" | "building" | "build_error" |
 *   "not_ready" | "unknown"} ImageStateName
 */

/**
 * The subset of the image state view the chat needs. Every field is optional so a malformed or
 * partial fetch degrades to `unknown` instead of throwing.
 *
 * @typedef {Object} ImageStateView
 * @property {boolean} [buildConfigured]
 * @property {ImageStateName | string} [state]
 * @property {boolean} [running]
 * @property {string | null} [usableImageRef]
 * @property {string | null} [targetImageId]
 * @property {string | null} [imageBuildId]
 * @property {string | null} [error]
 */

/**
 * @typedef {"none" | "build_start"} ImageGateAction
 * @typedef {"none" | "restart" | "rebuild_restart" | "rebuild"} ImageWarningAction
 * @typedef {"info" | "warning" | "error"} ImageWarningTone
 */

/**
 * @typedef {Object} ImageGate
 * @property {boolean} blocked
 * @property {ImageStateName | string} state
 * @property {ImageGateAction} action
 */

/**
 * @typedef {Object} ImageCard
 * @property {string} title
 * @property {string} body
 * @property {ImageGateAction} action
 * @property {string} actionLabel
 */

/**
 * @typedef {Object} ImageWarning
 * @property {ImageWarningTone} tone
 * @property {string} title
 * @property {string} body
 * @property {ImageWarningAction} action
 * @property {ImageWarningAction} [secondaryAction]
 */

const IMAGE_POLL_INTERVAL_MS = 2000;
const IMAGE_POLL_LIMIT_MS = 30 * 60 * 1000;
const IMAGE_ERROR_MAX_CHARS = 400;

/** @param {unknown} value @returns {string} */
function imageStateOf(value) {
  return isRecord(value) && typeof value.state === "string" ? value.state : "unknown";
}

/** @param {unknown} value @returns {string | null} */
function boundedImageError(value) {
  if (typeof value !== "string") return null;
  const error = value.trim();
  if (error.length === 0) return null;
  return error.length > IMAGE_ERROR_MAX_CHARS ? error.slice(0, IMAGE_ERROR_MAX_CHARS) : error;
}

/**
 * The cold-start gate (D5): a build-configured app with no usable image and not running. Running
 * apps keep the chat and use `imageWarningFromView` instead.
 *
 * @param {ImageStateView | null | undefined} view
 * @returns {ImageGate}
 */
export function imageGateFromView(view) {
  const state = imageStateOf(view);
  const blocked =
    isRecord(view) &&
    view.buildConfigured === true &&
    view.usableImageRef === null &&
    view.running !== true &&
    (state === "not_ready" || state === "building" || state === "build_error");
  return {
    blocked,
    state,
    action: blocked && state !== "building" ? "build_start" : "none",
  };
}

/**
 * The blocked card shown in the thread area. `null` unless the cold-start gate is blocked.
 *
 * @param {ImageStateView | null | undefined} view
 * @returns {ImageCard | null}
 */
export function imageCardFromView(view, t) {
  const gate = imageGateFromView(view);
  if (!gate.blocked) return null;
  switch (gate.state) {
    case "not_ready":
      return {
        title: localize(t, "chat.image.notBuiltTitle", "Image not built"),
        body: localize(t, "chat.image.notBuiltBody", "Build the image to start the agent."),
        action: "build_start",
        actionLabel: imageActionLabel("build_start", t),
      };
    case "building":
      return {
        title: localize(t, "chat.image.buildingTitle", "Building image"),
        body: localize(
          t,
          "chat.image.buildingBody",
          "The image is being built. This page updates when the build finishes.",
        ),
        action: "none",
        actionLabel: "",
      };
    case "build_error":
      return {
        title: localize(t, "chat.image.buildFailedTitle", "Image build failed"),
        body:
          boundedImageError(view?.error) ??
          localize(
            t,
            "chat.image.buildFailedFallback",
            "The image build failed. Retry to build again.",
          ),
        action: "build_start",
        actionLabel: localize(t, "chat.image.retryBuildStart", "Retry build and start"),
      };
    default:
      return null;
  }
}

/**
 * The app-level banner for a running app. Precedence is building > build_error > not_ready >
 * rebuild_required > restart_required; a stopped app never gets the stale-image warnings. A
 * default-image app with no resolvable target shows the separate no-build unavailable banner for
 * the 503 path.
 *
 * @param {ImageStateView | null | undefined} view
 * @returns {ImageWarning | null}
 */
export function imageWarningFromView(view, t) {
  if (!isRecord(view)) return null;
  const state = imageStateOf(view);
  if (view.running === true) {
    switch (state) {
      case "restart_required":
        return {
          tone: "warning",
          title: localize(t, "chat.image.updatedTitle", "Image updated"),
          body: localize(
            t,
            "chat.image.updatedBody",
            "Restart the agent to use the new image.",
          ),
          action: "restart",
        };
      case "rebuild_required":
        return {
          tone: "warning",
          title: localize(t, "chat.image.outOfDateTitle", "Image out of date"),
          body: localize(
            t,
            "chat.image.outOfDateBody",
            "Rebuild and restart, or rebuild only to apply later.",
          ),
          action: "rebuild_restart",
          secondaryAction: "rebuild",
        };
      case "not_ready":
        return {
          tone: "error",
          title: localize(t, "chat.image.missingTitle", "Image missing"),
          body: localize(
            t,
            "chat.image.missingBody",
            "Rebuild the image and restart the agent.",
          ),
          action: "rebuild_restart",
        };
      case "build_error":
        return {
          tone: "error",
          title: localize(t, "chat.image.buildFailedTitle", "Image build failed"),
          body: localize(
            t,
            "chat.image.lastBuildFailedBody",
            "The last build failed. Retry to rebuild and restart the agent.",
          ),
          action: "rebuild_restart",
        };
      case "building":
        return {
          tone: "info",
          title: localize(t, "chat.image.buildingTitle", "Building image"),
          body: localize(
            t,
            "chat.image.buildingRunningBody",
            "The running agent keeps its current image.",
          ),
          action: "none",
        };
      default:
        break;
    }
  }
  if (view.buildConfigured !== true && view.targetImageId === null && state === "unknown") {
    return {
      tone: "error",
      title: localize(t, "chat.image.defaultUnavailableTitle", "Default image unavailable"),
      body: localize(
        t,
        "chat.image.defaultUnavailableBody",
        "Pull the default agent image and restart the coordinator.",
      ),
      action: "none",
    };
  }
  return null;
}

/**
 * The 409 attach predicate: an active durable build observed by `GET /image`. `null` means no
 * build to attach to (the retry belongs to another build) and `undefined` is treated the same.
 *
 * @param {ImageStateView | null | undefined} view
 * @returns {boolean}
 */
export function imageBuildAttach(view) {
  return (
    isRecord(view) &&
    view.imageBuildId !== null &&
    view.imageBuildId !== undefined &&
    view.state === "building"
  );
}

/**
 * Poll cadence for an in-flight image build: every 2 s until the runner's 30 min bound, then stop.
 * Invalid or negative elapsed values also stop.
 *
 * @param {unknown} elapsedMs
 * @returns {number}
 */
export function imagePollDelay(elapsedMs) {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs)) return 0;
  if (elapsedMs < 0 || elapsedMs >= IMAGE_POLL_LIMIT_MS) return 0;
  return IMAGE_POLL_INTERVAL_MS;
}

/**
 * Bounded action labels shared by the card and the banner.
 *
 * @param {ImageGateAction | ImageWarningAction | string} action
 * @returns {string}
 */
export function imageActionLabel(action, t) {
  switch (action) {
    case "build_start":
      return localize(t, "chat.image.actionBuildStart", "Build and start");
    case "rebuild_restart":
      return localize(t, "chat.image.actionRebuildRestart", "Rebuild & restart");
    case "rebuild":
      return localize(t, "chat.image.actionRebuild", "Rebuild only");
    case "restart":
      return localize(t, "chat.image.actionRestart", "Restart");
    default:
      return "";
  }
}
