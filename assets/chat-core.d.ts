/**
 * Focused types for the shared pure `assets/chat-core.js` helpers consumed by the SPA chat data
 * layer. The implementation is shared with the frozen legacy client and is not changed here.
 */

import type { FeedMessageRecord, FeedPartRecord, ThreadStore } from "./chat-feed-store.js";
import type { PartType } from "../src/opencode/events.js";

export type ChatTranslator = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
) => string;

export interface SnapshotOptions {
  capturedTurnGeneration?: number;
  turnGeneration?: number;
  sessionStatusType?: string;
  contentDiscarded?: boolean;
  discardedContent?: boolean;
  sessionID?: string;
  position?: "replace" | "tail" | "older";
  keepOptimistic?: "all" | "transient";
  allowPromotion?: boolean;
  turn?: TurnPresentation;
}

export interface TurnPresentation {
  queuedPromptIDs?: readonly string[];
  runningPromptID?: string | null;
  activePromptID?: string | null;
}

export interface SnapshotResult {
  store: ThreadStore;
  contentDiscarded: boolean;
  turnChanged: boolean;
  disjoint: boolean;
}

export interface QueueDerivation {
  activeID: string | null;
  queuedIDs: string[];
  turnContinues: boolean;
  nextActivePromptID: string | null;
}

export interface RekeyOptions {
  tempID?: string;
  serverID?: string;
  sessionStatusType?: string;
  allowPromotion?: boolean;
  bufferedEvents?: readonly unknown[];
  turn?: TurnPresentation;
}

export interface RekeyResult {
  store: ThreadStore;
  consumed: boolean;
}

export interface FeedOrderItem {
  type: "message" | "notice";
  id: string;
  createdAt: number;
}

export interface SessionTree {
  nodes: Map<string, Record<string, unknown>>;
  childrenByParent: Map<string, string[]>;
  roots: string[];
}

export interface OmoSystemMeta {
  kind: string;
  tone: string;
  headers: string[];
  title: string;
  body: string;
}

export function applySnapshot(
  currentStore: ThreadStore,
  snapshotMessages: unknown,
  options?: SnapshotOptions,
): SnapshotResult;

export function deriveQueue(store: ThreadStore, status?: {
  sessionStatusType?: string;
  allowPromotion?: boolean;
}): QueueDerivation;

export function rekeyOptimistic(store: ThreadStore, options?: RekeyOptions): RekeyResult;

export function mergeFeedOrder(
  messageOrder: readonly string[],
  messages: Map<string, FeedMessageRecord>,
  notices: Map<string, Record<string, unknown>> | readonly Record<string, unknown>[],
): FeedOrderItem[];

export function buildSessionTree(sessions: readonly unknown[]): SessionTree;
export function firstRootId(tree: SessionTree | null | undefined): string | null;
export function ancestorIds(tree: SessionTree | null | undefined, id: unknown): string[];
export function collectSubtreeIds(tree: SessionTree | null | undefined, id: unknown): string[];

export interface ActiveSubagentSummary {
  count: number;
  firstId: string | null;
  firstTitle: string | null;
}

export function activeSubagents(
  tree: SessionTree | null | undefined,
  statusBySession: ReadonlyMap<string, { type?: string }> | null | undefined,
  sessionId: unknown,
): ActiveSubagentSummary;

export function subagentStatusLabel(
  summary: { count?: number; firstTitle?: string | null } | null | undefined,
  t?: ChatTranslator,
): string | null;
export function classifyOmo(message: unknown): OmoSystemMeta | null;
export function isAttachmentManifestPart(value: unknown): boolean;
export function isResumeSyntheticPart(value: unknown): boolean;
export function isHiddenSyntheticTextPart(value: unknown): boolean;

export function applyOmittedPart(
  record: FeedMessageRecord,
  value: unknown,
): { part: FeedPartRecord; created: boolean } | null;

export interface ComposerActionInput {
  turnActive?: boolean;
  hasDraft?: boolean;
  hasAttachments?: boolean;
  attachmentCount?: number;
  sessionId?: string | null;
  acceptanceBusy?: boolean;
  promptsWaiting?: boolean;
  abortPending?: boolean;
}

export function composerAction(input?: ComposerActionInput): {
  mode: "stop" | "send";
  disabled: boolean;
};

export function isSlashCommandOnly(text: unknown): boolean;
export function draftTextForSave(text: unknown): string;
export function draftIsEmpty(input?: { text?: unknown; attachmentCount?: unknown }): boolean;
export function canSendDraft(input?: { text?: unknown; attachmentCount?: unknown }): boolean;
export const MAX_CHAT_TEXT_BYTES: number;
export function textByteLength(text?: unknown): number;
export function chatTextTooLarge(text?: unknown): boolean;

export interface PendingSendView {
  id: string;
  messageID: string | null;
  text: string;
  attachments: readonly Record<string, unknown>[];
  attachmentIDs: string[];
  state: "sending" | "failed" | "unknown";
  updatedAt: unknown;
}

export interface PendingSendActions {
  readOnly: boolean;
  canRetry: boolean;
  canRestore: boolean;
  retryLabel: string;
  force: boolean;
}

export function normalizePendingSends(value: unknown): PendingSendView[];
export function pendingSendActions(state: unknown, t?: ChatTranslator): PendingSendActions;
export function pendingSendLabel(entry: unknown, t?: ChatTranslator): string;
export function draftAutoDeleteEligible(input?: {
  text?: unknown;
  attachmentCount?: unknown;
  hasPending?: unknown;
  acceptanceBusy?: unknown;
  draftLoaded?: unknown;
  hasHistory?: unknown;
}): boolean;

export type AttachmentKind = "image" | "video" | "pdf" | "file";
export type AttachmentMode = "auto" | "inline" | "file";
export type AttachmentState = "draft" | "in_flight" | "sent" | "missing";

export interface AttachmentView {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  mode: AttachmentMode;
  state: AttachmentState;
  downloadURL: string;
  inline: boolean;
  caption?: string;
  origin?: "agent";
}

export function normalizeAttachment(value: unknown): AttachmentView | null;
export function normalizeAttachments(value: unknown): AttachmentView[];
export function attachmentsUploading(value: unknown): boolean;
export function attachmentKindForMime(value: unknown): AttachmentKind;
export function attachmentIsMutable(value: unknown): boolean;
export function attachmentSupportsInlineMode(kind: unknown): boolean;
export function attachmentModeOptions(
  kind: unknown,
  t?: ChatTranslator,
): Array<{ value: AttachmentMode; label: string }>;
export function attachmentModeValue(kind: unknown, value: unknown): AttachmentMode;
export function attachmentModeLabel(kind: unknown, mode: unknown, t?: ChatTranslator): string;
export function attachmentSendPayload(
  value: unknown,
): Array<{ id: string; mode?: "inline" | "file" }>;
export function normalizeAttachmentWarnings(
  value: unknown,
  t?: ChatTranslator,
): Array<{ code: string; message: string; downgrade: boolean }>;
export function attachmentViewFromFilePart(value: unknown): AttachmentView | null;
export function safeAttachmentUrl(value: unknown): string | null;
export function formatAttachmentSize(value: unknown, locale?: string): string;
export function normalizeHandoffMeta(value: unknown): Record<string, unknown> | null;
export function normalizeStreamWarning(
  value: unknown,
  t?: ChatTranslator,
): {
  code: string;
  message: string;
  limit: boolean;
  sessionID?: string;
} | null;
export function provisionalPartType(value: unknown): PartType | null;

export interface ImageGateView {
  blocked: boolean;
  state: string;
  action: "build_start" | "none" | string;
}

export interface ImageCardView {
  title: string;
  body: string;
  action: string;
  actionLabel: string;
}

export interface ImageWarningView {
  tone: "info" | "warning" | "error" | string;
  title: string;
  body: string;
  action: string;
  secondaryAction?: string;
}

export function imageGateFromView(view: unknown): ImageGateView;
export function imageCardFromView(view: unknown, t?: ChatTranslator): ImageCardView | null;
export function imageWarningFromView(view: unknown, t?: ChatTranslator): ImageWarningView | null;
export function imageActionLabel(action: unknown, t?: ChatTranslator): string;
export function imagePollDelay(elapsedMs: unknown): number;

export function noticeLabel(
  notice: unknown,
  t?: ChatTranslator,
): { label: string; reason: string };
export function messageCountLabel(count: number, historyComplete: boolean, t?: ChatTranslator): string;

export function toolDisplayName(tool: string, t?: ChatTranslator): string;
export function normalizeToolName(tool: string): string;
export function isHanseTool(tool: string): boolean;
export function parseToolJsonOutput(output: unknown): Record<string, unknown> | unknown[] | null;
export function toolFailure(value: unknown): { code: string; message: string } | null;
export function toolStatusChip(
  status: string,
  t?: ChatTranslator,
): { state: string; icon: string; label: string };
export function toolSummaryText(
  tool: string,
  input: Record<string, unknown>,
  output: unknown,
  t?: ChatTranslator,
): string | null;
export function formatByteCount(value: unknown, locale?: string): string;
export function shortIdentifier(value: unknown, length?: number): string;

export function handoffBodyFromText(text: string, direction: "request" | "reply"): string;
export function handoffNoteFromText(text: string): string;
export function agentInitials(name: string): string;
export function reasoningElapsedMs(start: unknown, end: unknown, now?: number): number | null;

export function generationLabel(input?: {
  waiting?: boolean;
  sending?: boolean;
  unknown?: boolean;
  paused?: boolean;
  statusType?: string | null;
  runningTool?: string | null;
  unsealedReasoning?: boolean;
  unsealedText?: boolean;
  queuedCount?: number;
  queuedTruncated?: boolean;
  settling?: boolean;
  subagent?: string | null;
}, t?: ChatTranslator): string | null;

export function formatTokenCount(value: number | null | undefined, locale?: string): string;
export function contextMeterPercent(snapshot: unknown): number;
export function contextChipLabel(
  snapshot: unknown,
  t?: ChatTranslator,
  locale?: string,
): string;
export function contextStateClass(snapshot: unknown): "ok" | "warning" | "danger" | "compacting" | "unknown";
export function contextSummary(
  snapshot: unknown,
  t?: ChatTranslator,
  locale?: string,
): string;
export function contextDetail(
  snapshot: unknown,
  t?: ChatTranslator,
  locale?: string,
): string;
export function autoCompactText(snapshot: unknown, t?: ChatTranslator): string;
export function contextErrorText(
  code: string | null | undefined,
  t?: ChatTranslator,
): string;
