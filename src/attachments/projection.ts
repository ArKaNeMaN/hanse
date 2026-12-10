import {
  isAgentMediaTool,
  parseAgentMediaEnvelope,
  redactAgentMediaPath,
  stripNestedToolDataUrls,
  syntheticAgentMediaPart,
} from "../agent-media/projection.js";
import type { AgentMediaAttachResult } from "../agent-media/types.js";
import type { SqliteDatabase } from "../store/index.js";
import { inlineImagePart } from "./inline-media.js";
import { readAttachment, readDeliveriesForMessages, readDeliveryByPartId } from "./store.js";
import type { AttachmentRow, AttachmentView, DeliveryRow } from "./types.js";
import { attachmentView, attachmentViewsForMessages, downloadUrl } from "./views.js";

/** Minimal structural view of an opencode message; avoids importing the HTTP client here. */
export interface ProjectablePart {
  type: string;
  url?: unknown;
  truncated?: unknown;
  [key: string]: unknown;
}

export interface ProjectableMessage {
  info: { id: string; [key: string]: unknown };
  parts: ProjectablePart[];
}

export type MessageProjector = (messages: ProjectableMessage[]) => void;

export interface AgentMediaProjector {
  attach(
    appId: string,
    id: string,
    sessionId: string,
    messageId: string,
    partId: string,
  ): AgentMediaAttachResult;
}

export interface ProjectionTarget {
  db: SqliteDatabase;
  appId: string;
  appKey: string;
  projectId: string;
  /** Explicit session for history inline media; never read from `message.info.sessionID`. */
  sessionID?: string;
  agentMedia?: AgentMediaProjector;
}

function isDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:");
}

/** A URL that must never reach the client: inline data or a host filesystem path. */
function isStrippedUrl(value: unknown): value is string {
  return typeof value === "string" && (value.startsWith("data:") || value.startsWith("file:"));
}

function partId(part: ProjectablePart): string | undefined {
  return typeof part.id === "string" && part.id.length > 0 ? part.id : undefined;
}

/** Replace every `data:` URL with an empty URL plus a truncated marker before any bounding. */
export function stripDataUrlParts(messages: ProjectableMessage[]): void {
  for (const message of messages) {
    for (const part of message.parts) {
      if (isDataUrl(part.url)) {
        part.url = "";
        part.truncated = true;
      }
    }
  }
}

function deleteOwn(record: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(record, key)) return false;
  delete record[key];
  return true;
}

/**
 * Replace heavy tool/reasoning payloads with a `bodyOmitted` summary so a history response carries
 * only headers. The full body is fetched per part on demand; text/file/subtask parts are untouched.
 */
export function omitPartBodies(messages: ProjectableMessage[]): void {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "reasoning") {
        if (typeof part.text === "string") {
          delete part.text;
          part.bodyOmitted = true;
        }
        continue;
      }
      if (part.type !== "tool") continue;
      const state = asRecord(part.state);
      if (state === undefined) continue;
      let omitted = false;
      if (deleteOwn(state, "output")) omitted = true;
      const metadata = asRecord(state.metadata);
      if (metadata !== undefined) {
        if (deleteOwn(metadata, "output")) omitted = true;
        if (deleteOwn(metadata, "files")) omitted = true;
        if (deleteOwn(metadata, "diff")) omitted = true;
        if (deleteOwn(metadata, "filediff")) omitted = true;
      }
      if (omitted) part.bodyOmitted = true;
    }
  }
}

function projectedFilePart(
  part: ProjectablePart,
  row: AttachmentRow,
  target: { appKey: string; projectId: string },
): ProjectablePart {
  const view: AttachmentView = attachmentView(row, {
    appKey: target.appKey,
    projectId: target.projectId,
    inline: true,
  });
  const projected: ProjectablePart = {
    ...part,
    type: "file",
    mime: row.mime ?? "application/octet-stream",
    filename: row.originalName,
    url: downloadUrl(target.appKey, target.projectId, row.id),
    attachment: { id: row.id, size: view.size, mode: "inline", kind: view.kind, inline: true },
  };
  delete projected.truncated;
  return projected;
}

/**
 * History projector: rewrite delivery-owned file parts to the short download route, strip every
 * other data URL, and attach `info.hanse.attachments` for all deliveries of each message.
 */
export function createMessageProjector(target: ProjectionTarget): MessageProjector {
  return (messages) => {
    const deliveries = readDeliveriesForMessages(
      target.db,
      target.appId,
      messages.map((message) => message.info.id),
    );
    const byPartId = new Map<string, DeliveryRow>();
    for (const delivery of deliveries) {
      if (delivery.partId !== null) byPartId.set(delivery.partId, delivery);
    }
    const rows = new Map<string, AttachmentRow>();
    for (const delivery of deliveries) {
      if (rows.has(delivery.attachmentId)) continue;
      const row = readAttachment(target.db, target.appId, delivery.attachmentId);
      if (row !== undefined) rows.set(delivery.attachmentId, row);
    }
    for (const message of messages) {
      const projectedParts: ProjectablePart[] = [];
      const originalPartIds = new Set(
        message.parts.map(partId).filter((id): id is string => id !== undefined),
      );
      for (let index = 0; index < message.parts.length; index += 1) {
        const part = message.parts[index];
        if (part === undefined) continue;
        stripNestedToolDataUrls(part);
        redactAgentMediaPath(part);
        let projected = part;
        if (part.type === "file") {
          const id = partId(part);
          const delivery = id === undefined ? undefined : byPartId.get(id);
          const row = delivery === undefined ? undefined : rows.get(delivery.attachmentId);
          if (row !== undefined) {
            projected = projectedFilePart(part, row, target);
          } else {
            const inline =
              target.sessionID === undefined
                ? null
                : inlineImagePart(
                    part as Record<string, unknown>,
                    {
                      sessionID: target.sessionID,
                      messageID: message.info.id,
                      partID: id ?? "",
                    },
                    target,
                  );
            if (inline !== null) {
              projected = inline as ProjectablePart;
            } else if (isStrippedUrl(part.url)) {
              part.url = "";
              part.truncated = true;
            }
          }
        }
        projectedParts.push(projected);
        const state = asRecord(part.state);
        if (
          target.agentMedia === undefined ||
          part.type !== "tool" ||
          !isAgentMediaTool(typeof part.tool === "string" ? part.tool : undefined) ||
          state?.status !== "completed"
        ) {
          continue;
        }
        const parsed = parseAgentMediaEnvelope(state.output);
        if (parsed === undefined) continue;
        const sessionID =
          typeof part.sessionID === "string" ? part.sessionID : message.info.sessionID;
        const partID = partId(part);
        if (typeof sessionID !== "string" || partID === undefined) continue;
        const result = target.agentMedia.attach(
          target.appId,
          parsed.id,
          sessionID,
          message.info.id,
          partID,
        );
        if (result.status !== "attached" && result.status !== "missing") continue;
        const synthetic = syntheticAgentMediaPart({
          sessionID,
          messageID: message.info.id,
          view: result.view,
          url: result.view.downloadURL,
        });
        if (
          !originalPartIds.has(synthetic.partID) &&
          !projectedParts.some((candidate) => candidate.id === synthetic.partID)
        ) {
          projectedParts.push(synthetic.part as ProjectablePart);
        }
      }
      message.parts = projectedParts;
      const attachments = attachmentViewsForMessages(
        target.db,
        target.appId,
        [message],
        target,
      ).get(message.info.id);
      if (attachments === undefined || attachments.length === 0) continue;
      const info = message.info;
      const hanse =
        typeof info.hanse === "object" && info.hanse !== null && !Array.isArray(info.hanse)
          ? (info.hanse as Record<string, unknown>)
          : {};
      info.hanse = { ...hanse, attachments };
    }
  };
}

/** Default projector for internal readers: no attachment metadata, but never a data URL. */
export const defaultMessageProjector: MessageProjector = stripDataUrlParts;

export interface EventAttachmentResolver {
  /** Project one raw `message.part.updated` file part before bounding. */
  projectFilePart(
    part: Record<string, unknown>,
    sessionID?: string,
    messageID?: string,
  ): Record<string, unknown>;
  /** Top-level attachment metadata for a typed `message.updated`. */
  attachmentsForMessage(messageId: string): AttachmentView[] | undefined;
}

const RESOLVER_CACHE_LIMIT = 1_000;

/** DB-backed resolver used by the typed and legacy SSE projectors (sync, snapshot-cached). */
export function createEventAttachmentResolver(target: ProjectionTarget): EventAttachmentResolver {
  const messages = new Map<string, AttachmentView[]>();
  const remember = <K, V>(map: Map<K, V>, key: K, value: V): V => {
    map.set(key, value);
    if (map.size > RESOLVER_CACHE_LIMIT) {
      const oldest = map.keys().next();
      if (!oldest.done) map.delete(oldest.value);
    }
    return value;
  };
  return {
    projectFilePart(part, sessionID, messageID) {
      const id = typeof part.id === "string" && part.id.length > 0 ? part.id : undefined;
      let projected: Record<string, unknown> | undefined;
      if (id !== undefined) {
        const delivery = readDeliveryByPartId(target.db, target.appId, id);
        const row =
          delivery === undefined
            ? undefined
            : readAttachment(target.db, target.appId, delivery.attachmentId);
        if (row !== undefined) {
          projected = projectedFilePart(part as ProjectablePart, row, target) as Record<
            string,
            unknown
          >;
        }
      }
      if (projected === undefined && sessionID !== undefined && messageID !== undefined) {
        const inline = inlineImagePart(part, { sessionID, messageID, partID: id ?? "" }, target);
        if (inline !== null) projected = inline;
      }
      if (projected === undefined) {
        projected = { ...part };
        if (isStrippedUrl(projected.url)) {
          projected.url = "";
          projected.truncated = true;
        }
      }
      return { ...projected };
    },
    attachmentsForMessage(messageId) {
      if (messageId.length === 0) return undefined;
      const cached = messages.get(messageId);
      if (cached !== undefined) return cached;
      const views = attachmentViewsForMessages(
        target.db,
        target.appId,
        [{ info: { id: messageId } }],
        target,
      ).get(messageId);
      return views === undefined ? undefined : remember(messages, messageId, views);
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
