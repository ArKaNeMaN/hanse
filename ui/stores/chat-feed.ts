/**
 * Keyed chat feed state: messages, parts, order, stream identity/sequence, notices, and dirty flags.
 *
 * Large maps stay `shallowRef` + `markRaw`; all mutation flows through these actions. The store has
 * no URL/router/storage writer and no network call.
 */

import { defineStore } from "pinia";
import { computed, markRaw, ref, shallowRef } from "vue";
import {
  applyOmittedPart,
  applySnapshot as applySnapshotCore,
  classifyOmo,
  deriveQueue,
  type FeedOrderItem,
  mergeFeedOrder,
  normalizeAttachments,
  normalizeHandoffMeta,
  type OmoSystemMeta,
  provisionalPartType,
  rekeyOptimistic as rekeyOptimisticCore,
  type SnapshotOptions,
  type SnapshotResult,
} from "../../assets/chat-core.js";
import type {
  FeedMessageRecord,
  FeedPartRecord,
  ThreadStore,
} from "../../assets/chat-feed-store.js";
import type { HanseSessionStatus } from "../../src/opencode/events.js";
import type {
  MessageUpsertAction,
  PartDeltaAction,
  PartOmitAction,
  PartUpsertAction,
  SessionErrorAction,
} from "../chat/event-reducer.js";
import { createThreadStore, isOptimisticMessage } from "../chat/feed-store.js";
import { translate } from "../i18n/index.js";

export interface NoticeView {
  id: string;
  sessionId?: string;
  parentSessionId?: string;
  kind?: string;
  reason?: string;
  payload?: Record<string, unknown>;
  createdAt?: string;
  [key: string]: unknown;
}

export interface RecomputeResult {
  activeID: string | null;
  queuedIDs: string[];
  turnContinues: boolean;
  nextActivePromptID: string | null;
}

export interface TurnProjection {
  readonly statusType: "idle" | "busy" | "retry" | "unknown" | null;
  readonly turnContinues: boolean;
  readonly runningPromptID: string | null;
  readonly activePromptID: string | null;
  readonly queuedPromptIDs: readonly string[];
}

function noticeSessionMatches(notice: NoticeView, sessionID: string | null): boolean {
  return typeof notice.sessionId !== "string" || notice.sessionId === sessionID;
}

function noticeSignature(notice: NoticeView): string {
  return JSON.stringify([
    notice.id,
    notice.sessionId ?? null,
    notice.kind ?? null,
    notice.reason ?? null,
    notice.createdAt ?? null,
    notice.payload ?? null,
  ]);
}

function noticeTime(notice: NoticeView | undefined): number {
  const raw = notice?.createdAt;
  if (typeof raw !== "string" || raw.length === 0) {
    return 0;
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function hasPlaceholderPart(record: FeedMessageRecord): string | null {
  for (const partID of record.partOrder) {
    const part = record.parts.get(partID);
    if (part === undefined || part.type !== "text") {
      continue;
    }
    if (
      part.provisional === true ||
      part.data.provisional === true ||
      part.data.placeholder === true
    ) {
      return partID;
    }
  }
  return null;
}

export const useChatFeedStore = defineStore("chat-feed", () => {
  const thread = shallowRef<ThreadStore>(markRaw(createThreadStore(null)));
  const notices = shallowRef<readonly NoticeView[]>(markRaw([]));
  const dirtyMessages = shallowRef<ReadonlySet<string>>(markRaw(new Set<string>()));
  const dirtyParts = shallowRef<ReadonlySet<string>>(markRaw(new Set<string>()));
  const streamWarning = ref<string | null>(null);
  const streamPaused = ref(false);
  const revision = ref(0);
  const structureRevision = ref(0);
  let turnProjection: TurnProjection | null = null;

  function touch(): void {
    revision.value += 1;
  }

  /** Bump only when message order, timestamps, or notices change, not on part content. */
  function touchStructure(): void {
    structureRevision.value += 1;
    touch();
  }

  function markMessageDirty(id: string): void {
    const record = thread.value.messages.get(id);
    if (record !== undefined) {
      record.viewVersion = (record.viewVersion ?? 0) + 1;
    }
    const next = new Set(dirtyMessages.value);
    next.add(id);
    dirtyMessages.value = markRaw(next);
  }

  function markPartDirty(id: string): void {
    const next = new Set(dirtyParts.value);
    next.add(id);
    dirtyParts.value = markRaw(next);
  }

  function clearDirty(): void {
    dirtyMessages.value = markRaw(new Set<string>());
    dirtyParts.value = markRaw(new Set<string>());
  }

  function reset(sessionID: string | null): void {
    thread.value = markRaw(createThreadStore(sessionID));
    notices.value = markRaw([]);
    clearDirty();
    streamWarning.value = null;
    streamPaused.value = false;
    turnProjection = {
      statusType: null,
      turnContinues: false,
      runningPromptID: null,
      activePromptID: null,
      queuedPromptIDs: [],
    };
    touchStructure();
  }

  function replaceThread(next: ThreadStore): void {
    thread.value = markRaw(next);
    touchStructure();
  }

  function message(id: string): FeedMessageRecord | undefined {
    return thread.value.messages.get(id);
  }

  function part(messageID: string, partID: string): FeedPartRecord | undefined {
    return thread.value.messages.get(messageID)?.parts.get(partID);
  }

  function findPart(
    partID: string,
  ): { record: FeedMessageRecord; part: FeedPartRecord } | undefined {
    for (const record of thread.value.messages.values()) {
      const found = record.parts.get(partID);
      if (found !== undefined) {
        return { record, part: found };
      }
    }
    return undefined;
  }

  function isPartOpen(id: string): boolean {
    return thread.value.openParts.has(id);
  }

  function dropPartBody(part: FeedPartRecord): void {
    if (part.type !== "tool" && part.type !== "reasoning") return;
    const data: Record<string, unknown> = { ...part.data };
    if (part.type === "reasoning") {
      delete data.text;
    } else {
      const state = data.state;
      if (state !== null && typeof state === "object" && !Array.isArray(state)) {
        const stateRecord: Record<string, unknown> = { ...(state as Record<string, unknown>) };
        delete stateRecord.output;
        const metadata = stateRecord.metadata;
        if (metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)) {
          const metadataRecord: Record<string, unknown> = {
            ...(metadata as Record<string, unknown>),
          };
          delete metadataRecord.output;
          delete metadataRecord.files;
          delete metadataRecord.diff;
          delete metadataRecord.filediff;
          stateRecord.metadata = metadataRecord;
        }
        data.state = stateRecord;
      }
    }
    part.data = data;
    part.bodyOmitted = true;
    part.bodyLoaded = false;
    part.bodyPending = false;
    delete part.bodyError;
    delete part.truncation;
    thread.value.pendingDeltas.delete(part.id);
  }

  // A running tool part is still being streamed and may not be persisted upstream yet, so a
  // dropped body could not be re-fetched. Keep it inline until the part reaches a terminal status.
  function partIsStreaming(part: FeedPartRecord): boolean {
    if (part.type !== "tool") return false;
    const state = part.data.state;
    const stateRecord =
      state !== null && typeof state === "object" && !Array.isArray(state)
        ? (state as Record<string, unknown>)
        : {};
    const status =
      typeof stateRecord.status === "string"
        ? stateRecord.status
        : typeof part.data.status === "string"
          ? part.data.status
          : "";
    return status === "running" || status === "pending";
  }

  function setPartOpen(id: string, open: boolean): void {
    if (thread.value.openParts.has(id) === open) {
      return;
    }
    if (open) {
      thread.value.openParts.add(id);
    } else {
      thread.value.openParts.delete(id);
    }
    const found = findPart(id);
    if (found !== undefined) {
      if (!open) {
        dropPartBody(found.part);
      }
      markMessageDirty(found.record.id);
    }
    markPartDirty(id);
    touch();
  }

  function setPartBodyPending(partID: string, pending: boolean): void {
    const found = findPart(partID);
    if (found === undefined) {
      return;
    }
    if (Boolean(found.part.bodyPending) === pending) {
      return;
    }
    found.part.bodyPending = pending;
    markMessageDirty(found.record.id);
    markPartDirty(partID);
    touch();
  }

  function setPartBodyError(partID: string, message: string | null): void {
    const found = findPart(partID);
    if (found === undefined) {
      return;
    }
    if ((found.part.bodyError ?? null) === message) {
      return;
    }
    if (message === null) {
      delete found.part.bodyError;
    } else {
      found.part.bodyError = message;
    }
    markMessageDirty(found.record.id);
    markPartDirty(partID);
    touch();
  }

  function mergePartBody(
    messageID: string,
    partID: string,
    data: Record<string, unknown>,
    truncated: unknown,
  ): void {
    const found = findPart(partID);
    if (found === undefined || found.record.id !== messageID) {
      return;
    }
    const target = found.part;
    target.data = { ...data };
    delete target.data.bodyOmitted;
    target.bodyOmitted = false;
    target.bodyLoaded = true;
    target.bodyPending = false;
    delete target.bodyError;
    target.version += 1;
    if (truncated === undefined) {
      delete target.truncation;
    } else {
      target.truncation = truncated;
    }
    markMessageDirty(messageID);
    markPartDirty(partID);
    touch();
  }

  function ensureLiveMessage(
    id: string,
    role: "user" | "assistant",
  ): { record: FeedMessageRecord; created: boolean } {
    let record = thread.value.messages.get(id);
    let created = false;
    if (record === undefined) {
      record = {
        id,
        role,
        origin: "server",
        partOrder: [],
        parts: new Map<string, FeedPartRecord>(),
        version: 1,
      };
      thread.value.messages.set(id, record);
      thread.value.order.push(id);
      created = true;
      touchStructure();
    } else if (record.role !== role) {
      record.role = role;
      record.version += 1;
    }
    markMessageDirty(id);
    return { record, created };
  }

  function ensurePartMessage(id: string): FeedMessageRecord {
    const existing = thread.value.messages.get(id);
    if (existing !== undefined) {
      markMessageDirty(id);
      return existing;
    }
    return ensureLiveMessage(id, "assistant").record;
  }

  function markOptimisticOperator(record: FeedMessageRecord): void {
    delete record.classificationPending;
    delete record.system;
  }

  function insertOptimisticMessage(input: {
    id: string;
    text: string;
    attachments?: readonly import("../../assets/chat-core.js").AttachmentView[];
  }): FeedMessageRecord {
    const partID = `${input.id}:part:text`;
    const part: FeedPartRecord = {
      id: partID,
      type: "text",
      data: { id: partID, type: "text", text: input.text, provisional: true, placeholder: true },
      provisional: true,
      partial: false,
      sealed: false,
      version: 1,
    };
    const record: FeedMessageRecord = {
      id: input.id,
      role: "user",
      origin: "local",
      optimistic: "sending",
      partOrder: [partID],
      parts: new Map([[partID, part]]),
      ...(input.attachments === undefined || input.attachments.length === 0
        ? {}
        : { attachments: markRaw(input.attachments) }),
      version: 1,
    };
    thread.value.messages.set(input.id, record);
    thread.value.order.push(input.id);
    markOptimisticOperator(record);
    markMessageDirty(input.id);
    recomputeQueue();
    touchStructure();
    return record;
  }

  function removeMessage(id: string): boolean {
    if (!thread.value.messages.has(id)) {
      return false;
    }
    thread.value.messages.delete(id);
    thread.value.order = thread.value.order.filter((entry) => entry !== id);
    recomputeQueue();
    touchStructure();
    return true;
  }

  function setOptimisticState(
    id: string,
    state: NonNullable<FeedMessageRecord["optimistic"]>,
  ): boolean {
    const record = thread.value.messages.get(id);
    if (record === undefined) {
      return false;
    }
    record.optimistic = state;
    record.version += 1;
    markMessageDirty(id);
    recomputeQueue();
    touch();
    return true;
  }

  function clearOptimisticState(id: string): boolean {
    const record = thread.value.messages.get(id);
    if (record === undefined) {
      return false;
    }
    delete record.optimistic;
    record.version += 1;
    markMessageDirty(id);
    recomputeQueue();
    touch();
    return true;
  }

  function projectTurn(): RecomputeResult {
    const current = thread.value;
    const projection = turnProjection;
    if (projection === null) {
      const statusType = current.agentStatus?.type;
      const derived = deriveQueue(current, { sessionStatusType: statusType });
      current.queue = [...derived.queuedIDs];
      current.activePromptID = derived.nextActivePromptID;
      return derived;
    }
    const queued = [...projection.queuedPromptIDs];
    current.queue = queued;
    current.activePromptID = projection.activePromptID;
    const queuedSet = new Set(queued);
    for (const id of current.order) {
      const record = current.messages.get(id);
      if (record === undefined || record.origin === "local") {
        continue;
      }
      if (
        record.optimistic === "sending" ||
        record.optimistic === "unknown" ||
        record.optimistic === "failed"
      ) {
        continue;
      }
      if (queuedSet.has(id) && id !== projection.runningPromptID) {
        if (record.optimistic !== "queued") {
          record.optimistic = "queued";
          markMessageDirty(id);
        }
      } else if (record.optimistic === "queued" || record.optimistic === "accepted") {
        if (record.optimistic !== "accepted") {
          record.optimistic = "accepted";
          markMessageDirty(id);
        }
      }
    }
    return {
      activeID: projection.runningPromptID ?? projection.activePromptID,
      queuedIDs: queued,
      turnContinues: projection.turnContinues,
      nextActivePromptID: projection.activePromptID,
    };
  }

  function recomputeQueue(): RecomputeResult {
    const result = projectTurn();
    touch();
    return result;
  }

  /**
   * Apply the authoritative server turn to the feed status, queue, and row presentation.
   * Local (client-only) rows are never part of the queue or its count.
   */
  function applyTurnState(projection: TurnProjection): void {
    turnProjection = projection;
    if (
      projection.statusType === "idle" ||
      projection.statusType === "busy" ||
      projection.statusType === "retry"
    ) {
      setAgentStatus({ type: projection.statusType });
    }
    projectTurn();
    touch();
  }

  function upsertMessage(action: MessageUpsertAction): FeedMessageRecord {
    const existing = thread.value.messages.get(action.messageID);
    const wasUser = existing?.role === "user";
    const { record } = ensureLiveMessage(action.messageID, action.role);
    record.role = action.role;

    if (action.handoff !== undefined && action.handoff !== null) {
      const normalized = normalizeHandoffMeta(action.handoff);
      const handoff = (normalized ?? { ...action.handoff }) as Record<string, unknown>;
      const previous = record.handoff;
      if (
        previous !== undefined &&
        previous !== null &&
        previous.id === handoff.id &&
        handoff.body === undefined &&
        previous.body !== undefined
      ) {
        handoff.body = previous.body;
      }
      if (
        previous !== undefined &&
        previous !== null &&
        previous.id === handoff.id &&
        handoff.operatorNote === undefined &&
        previous.operatorNote !== undefined
      ) {
        handoff.operatorNote = previous.operatorNote;
      }
      record.handoff = handoff;
      delete record.system;
    }

    if (action.role === "user") {
      if (isOptimisticMessage(record)) {
        markOptimisticOperator(record);
      } else if (
        (record.handoff === undefined || record.handoff === null) &&
        (existing === undefined || !wasUser)
      ) {
        record.classificationPending = true;
      }
    }

    if (typeof action.parentID === "string") {
      record.parentID = action.parentID;
    }
    if (typeof action.finish === "string") {
      record.finish = action.finish;
    }
    if (action.time !== undefined && action.time !== null) {
      record.time = action.time;
    }
    if (Array.isArray(action.attachments) && action.attachments.length > 0) {
      record.attachments = markRaw(
        normalizeAttachments(action.attachments),
      ) as FeedMessageRecord["attachments"];
    }
    if (action.usage !== undefined) {
      record.usage = action.usage;
    }
    if (action.model !== undefined) {
      record.model = action.model;
    }
    if (action.summary !== undefined) {
      record.summary = action.summary;
    }

    record.version += 1;
    recomputeQueue();
    markMessageDirty(record.id);
    touchStructure();
    return record;
  }

  function upsertPart(action: PartUpsertAction): {
    record: FeedMessageRecord;
    part: FeedPartRecord;
    created: boolean;
  } {
    const record = ensurePartMessage(action.messageID);
    if (record.role === "user" && action.partType === "text") {
      const placeholder = hasPlaceholderPart(record);
      if (placeholder !== null && placeholder !== action.partID) {
        const replacement = record.parts.get(placeholder);
        if (replacement !== undefined) {
          record.parts.delete(placeholder);
          record.parts.set(action.partID, replacement);
          record.partOrder = record.partOrder.map((partID) =>
            partID === placeholder ? action.partID : partID,
          );
        }
      }
    }

    const data: Record<string, unknown> = { ...action.part };
    data.id = action.partID;
    data.type = action.partType;

    let part = record.parts.get(action.partID);
    let created = false;
    if (part === undefined) {
      part = {
        id: action.partID,
        type: action.partType,
        data,
        provisional: false,
        partial: action.truncated !== undefined,
        sealed: false,
        version: 1,
      };
      record.parts.set(action.partID, part);
      record.partOrder.push(action.partID);
      created = true;
      touch();
    } else {
      part.id = action.partID;
      part.type = action.partType;
      part.data = data;
      part.version += 1;
      part.provisional = false;
    }
    if (action.truncated !== undefined) {
      part.partial = true;
      part.truncation = action.truncated;
    } else {
      delete part.truncation;
    }
    part.omitted = false;
    const omitted = data.bodyOmitted === true;
    if (omitted) {
      part.bodyOmitted = true;
      part.bodyLoaded = false;
      part.bodyPending = false;
    } else if (
      (part.type === "tool" || part.type === "reasoning") &&
      !isPartOpen(action.partID) &&
      !partIsStreaming(part)
    ) {
      dropPartBody(part);
    } else {
      part.bodyOmitted = false;
      part.bodyLoaded = true;
      part.bodyPending = false;
    }
    thread.value.pendingDeltas.delete(action.partID);
    if (!action.known) {
      record.needsReconcile = true;
    }
    if (record.role === "user" && record.handoff === undefined && !isOptimisticMessage(record)) {
      record.classificationPending = true;
    }
    markMessageDirty(record.id);
    markPartDirty(action.partID);
    recomputeQueue();
    return { record, part, created };
  }

  function appendDelta(action: PartDeltaAction): boolean {
    const record = ensurePartMessage(action.messageID);
    if (record.role === "user" && hasPlaceholderPart(record) !== null) {
      return false;
    }
    let part = record.parts.get(action.partID);
    if (part === undefined) {
      const type = provisionalPartType(action.partType);
      if (type === null) {
        return false;
      }
      part = {
        id: action.partID,
        type,
        data: { id: action.partID, type, text: "", provisional: true },
        provisional: true,
        partial: false,
        sealed: false,
        version: 1,
      };
      record.parts.set(action.partID, part);
      record.partOrder.push(action.partID);
      touch();
    }
    if (part.sealed === true) {
      return false;
    }
    if (record.role === "user" && part.provisional === true) {
      return false;
    }
    if (part.type === "reasoning" && !isPartOpen(action.partID)) {
      part.bodyOmitted = true;
      part.bodyLoaded = false;
      part.bodyPending = false;
      if (typeof part.data.text === "string" && part.data.text.length > 0) {
        part.data = { ...part.data };
        delete part.data.text;
      }
      markMessageDirty(record.id);
      markPartDirty(action.partID);
      touch();
      return true;
    }
    const queued = thread.value.pendingDeltas.get(action.partID) ?? "";
    thread.value.pendingDeltas.set(action.partID, queued + action.delta);
    markMessageDirty(record.id);
    markPartDirty(action.partID);
    touch();
    return true;
  }

  function markPartOmitted(action: PartOmitAction): { created: boolean } | null {
    const record = ensurePartMessage(action.messageID);
    const applied = applyOmittedPart(record, action);
    if (applied === null) {
      return null;
    }
    record.needsReconcile = true;
    markMessageDirty(record.id);
    markPartDirty(action.partID);
    touch();
    return { created: applied.created };
  }

  function applySnapshot(snapshotMessages: unknown, options: SnapshotOptions = {}): SnapshotResult {
    const result = applySnapshotCore(thread.value, snapshotMessages, {
      ...options,
      ...(turnProjection === null ? {} : { turn: turnProjection }),
    });
    thread.value = markRaw(result.store);
    for (const id of thread.value.order) {
      markMessageDirty(id);
    }
    touchStructure();
    return result;
  }

  function rekeyOptimistic(options: {
    tempID?: string;
    serverID?: string;
    sessionStatusType?: string;
    allowPromotion?: boolean;
    bufferedEvents?: readonly unknown[];
  }): { consumed: boolean } {
    const result = rekeyOptimisticCore(thread.value, {
      ...options,
      ...(turnProjection === null ? {} : { turn: turnProjection }),
    });
    thread.value = markRaw(result.store);
    if (options.serverID !== undefined) {
      const record = thread.value.messages.get(options.serverID);
      if (record !== undefined && record.role === "user") {
        markOptimisticOperator(record);
        record.version += 1;
      }
    }
    for (const id of thread.value.order) {
      markMessageDirty(id);
    }
    touchStructure();
    return { consumed: result.consumed };
  }

  function setAgentStatus(status: HanseSessionStatus | null): void {
    const current = thread.value;
    const previous =
      current.agentStatus !== null && typeof current.agentStatus.type === "string"
        ? current.agentStatus.type
        : undefined;
    const next = status !== null && typeof status.type === "string" ? status.type : undefined;
    if (next !== previous && (next === "busy" || next === "idle")) {
      current.turnGeneration += 1;
    }
    current.agentStatus = status;
    if (next === "idle") {
      settleIdle();
    }
    touch();
  }

  function settleIdle(): void {
    const current = thread.value;
    for (const id of current.order) {
      const record = current.messages.get(id);
      if (record === undefined) {
        continue;
      }
      for (const partID of record.partOrder) {
        const part = record.parts.get(partID);
        if (part === undefined) {
          continue;
        }
        part.sealed = true;
        markPartDirty(partID);
        markMessageDirty(id);
      }
    }
    touch();
  }

  function failPendingOptimistic(): string[] {
    const failed: string[] = [];
    for (const id of thread.value.order) {
      const record = thread.value.messages.get(id);
      if (record === undefined || record.role !== "user") {
        continue;
      }
      if (record.optimistic === "sending" || record.optimistic === "unknown") {
        record.optimistic = "failed";
        record.version += 1;
        markMessageDirty(id);
        failed.push(id);
      }
    }
    return failed;
  }

  function appendErrorRow(action: SessionErrorAction): string {
    const errorID = action.errorID;
    if (!thread.value.messages.has(errorID)) {
      const partID = `${errorID}:part:text`;
      const part: FeedPartRecord = {
        id: partID,
        type: "text",
        data: {
          id: partID,
          type: "text",
          text: translate("chat.message.agentErrorMarkdown", { message: action.message }),
        },
        provisional: false,
        partial: false,
        sealed: true,
        version: 1,
      };
      const record: FeedMessageRecord = {
        id: errorID,
        role: "assistant",
        time: { created: Date.now() },
        partOrder: [partID],
        parts: new Map([[partID, part]]),
        version: 1,
      };
      thread.value.messages.set(errorID, record);
      thread.value.order.push(errorID);
      markMessageDirty(errorID);
      touchStructure();
    }
    setAgentStatus({ type: "idle" });
    return errorID;
  }

  function upsertNotice(notice: NoticeView): boolean {
    if (!noticeSessionMatches(notice, thread.value.sessionID)) {
      return false;
    }
    const existing = notices.value.find((candidate) => candidate.id === notice.id);
    if (existing !== undefined && noticeSignature(existing) === noticeSignature(notice)) {
      return false;
    }
    const next = notices.value.filter((candidate) => candidate.id !== notice.id);
    next.push(notice);
    next.sort((left, right) => {
      const diff = noticeTime(left) - noticeTime(right);
      if (diff !== 0) {
        return diff;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    notices.value = markRaw(next);
    touchStructure();
    return true;
  }

  function setStreamReady(streamID: string | null, reset: boolean): void {
    if (streamID !== null) {
      thread.value.currentStreamID = streamID;
      if (reset) {
        thread.value.lastSeqByStream = new Map([[streamID, 0]]);
      }
    }
    streamWarning.value = null;
    streamPaused.value = false;
    touch();
  }

  function applyStreamSeq(streamID: string, seq: number, reset: boolean): void {
    if (reset) {
      thread.value.currentStreamID = streamID;
      thread.value.lastSeqByStream = new Map([[streamID, 0]]);
    } else if (thread.value.currentStreamID !== streamID) {
      thread.value.currentStreamID = streamID;
    }
    thread.value.lastSeqByStream.set(streamID, seq);
    touch();
  }

  function setStreamWarning(message: string | null): void {
    streamWarning.value = message;
  }

  function setStreamPaused(paused: boolean): void {
    streamPaused.value = paused;
  }

  function classifyUserMessage(messageID: string): OmoSystemMeta | null {
    const record = thread.value.messages.get(messageID);
    if (record === undefined || record.role !== "user") {
      return null;
    }
    const parts: Array<Record<string, unknown>> = [];
    for (const partID of record.partOrder) {
      const part = record.parts.get(partID);
      if (part !== undefined) {
        parts.push({ ...part.data, id: part.id, type: part.type });
      }
    }
    const system = classifyOmo({ info: { id: record.id, role: "user" }, parts });
    if (system === null) {
      delete record.system;
    } else {
      record.system = system as unknown as Record<string, unknown>;
    }
    delete record.classificationPending;
    record.version += 1;
    markMessageDirty(record.id);
    recomputeQueue();
    return system;
  }

  const feedOrder = computed<readonly FeedOrderItem[]>(() => {
    structureRevision.value;
    return mergeFeedOrder(
      thread.value.order,
      thread.value.messages,
      notices.value as unknown as readonly Record<string, unknown>[],
    );
  });

  return {
    thread,
    notices,
    dirtyMessages,
    dirtyParts,
    streamWarning,
    streamPaused,
    revision,
    feedOrder,
    reset,
    replaceThread,
    message,
    part,
    isPartOpen,
    setPartOpen,
    setPartBodyPending,
    setPartBodyError,
    mergePartBody,
    ensureLiveMessage,
    ensurePartMessage,
    upsertMessage,
    insertOptimisticMessage,
    removeMessage,
    setOptimisticState,
    clearOptimisticState,
    applyTurnState,
    upsertPart,
    appendDelta,
    markPartOmitted,
    applySnapshot,
    rekeyOptimistic,
    recomputeQueue,
    setAgentStatus,
    settleIdle,
    failPendingOptimistic,
    appendErrorRow,
    upsertNotice,
    setStreamReady,
    applyStreamSeq,
    setStreamWarning,
    setStreamPaused,
    classifyUserMessage,
    markMessageDirty,
    markPartDirty,
    clearDirty,
  };
});
