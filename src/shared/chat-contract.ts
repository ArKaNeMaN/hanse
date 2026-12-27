/**
 * Browser-safe canonical chat contract shared by the coordinator, harness adapters, and UI.
 *
 * This module must stay pure: no `node:*` imports, no OpenCode imports, and no runtime side
 * effects. OpenCode/UI modules re-export compatible type aliases from here.
 */

export const CHAT_CONTRACT_VERSION = 1;

export type ChatCapabilityId =
  | "sessions.list"
  | "sessions.create"
  | "sessions.delete"
  | "sessions.tree"
  | "sessions.status"
  | "messages.read"
  | "messages.send"
  | "messages.pagination"
  | "events.stream"
  | "turn.snapshot"
  | "turn.abort"
  | "turn.queue"
  | "parts.reasoning"
  | "parts.tools"
  | "parts.diffs"
  | "parts.files"
  | "parts.plan"
  | "attachments.upload"
  | "interactions.questions"
  | "interactions.permissions"
  | "interactions.savedPermissions"
  | "commands.list"
  | "commands.run"
  | "context.usage"
  | "context.compaction"
  | "context.todo"
  | "target.processLifecycle"
  | "target.image"
  | "target.previews"
  | "target.sshApprovals"
  | "target.handoffs"
  | "target.notices"
  | "target.ide"
  | "target.settings"
  | "target.terminal"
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

/** Session status vocabulary shared by canonical sessions, turns, and status events. */
export interface ChatSessionStatus {
  type: "idle" | "busy" | "retry";
  attempt?: number;
  message?: string;
  next?: number;
  action?: unknown;
}

export interface ChatSessionSummary {
  id: string;
  title?: string;
  parentID?: string;
  time?: { created?: number; updated?: number };
  status?: ChatSessionStatus;
  [key: string]: unknown;
}

/** Projected message part carried by canonical message records. */
export interface ChatMessagePart {
  type: string;
  [key: string]: unknown;
}

export interface ChatMessageInfo {
  id: string;
  role: "user" | "assistant";
  [key: string]: unknown;
}

/** Canonical message record matching the existing chat message wire shape. */
export interface ChatMessageRecord {
  info: ChatMessageInfo;
  parts: ChatMessagePart[];
}

export interface ChatMessagePage {
  messages: ChatMessageRecord[];
  nextCursor?: string;
}

export type ChatPromptSource = "v1" | "v2";

export interface ChatQuestionOption {
  label: string;
  description: string;
}

export interface ChatQuestion {
  header: string;
  question: string;
  options: ChatQuestionOption[];
  multiple: boolean;
  custom: boolean;
}

export interface ChatQuestionRequest {
  key: string;
  id: string;
  sessionID: string;
  questions: ChatQuestion[];
  source: ChatPromptSource;
  tool?: Record<string, unknown>;
  tooLarge: boolean;
  tooLargeReason?: string;
  summary?: string;
}

export type ChatMetadataValue =
  | string
  | number
  | boolean
  | null
  | ChatMetadataValue[]
  | { [key: string]: ChatMetadataValue };

export interface ChatPermissionRequest {
  key: string;
  id: string;
  sessionID: string;
  permission: string;
  patterns: string[];
  metadata: Record<string, ChatMetadataValue>;
  always: string[];
  source: ChatPromptSource;
  tool?: Record<string, unknown>;
  tooLarge?: boolean;
  tooLargeReason?: string;
  summary?: string;
}

export interface ChatPromptsResult {
  questions: ChatQuestionRequest[];
  permissions: ChatPermissionRequest[];
  truncated: boolean;
  warnings?: string[];
  failed?: number;
}

export type ChatTurnStatusType = "idle" | "busy" | "retry" | "unknown";

export interface ChatTurnStatus {
  type: ChatTurnStatusType;
  attempt?: number;
  message?: string;
  next?: number;
}

/** Authoritative server-computed turn snapshot. */
export interface ChatTurnSnapshot {
  sessionID: string;
  status: ChatTurnStatus;
  turnContinues: boolean;
  runningPromptID: string | null;
  activePromptID: string | null;
  queuedPromptIDs: string[];
  queuedTruncated: boolean;
  settling: boolean;
  revision: string;
}

export type ChatTodoStatus = "pending" | "in_progress" | "completed" | "cancelled" | "unknown";
export type ChatTodoPriority = "high" | "medium" | "low" | "unknown";

export interface ChatTodo {
  content: string;
  status: ChatTodoStatus;
  priority: ChatTodoPriority;
}

export type ChatPartType =
  | "text"
  | "reasoning"
  | "tool"
  | "step-start"
  | "step-finish"
  | "patch"
  | "file"
  | "subtask"
  | "retry"
  | "compaction"
  | "snapshot"
  | "agent";

export type ChatTruncationLimit = "per-file" | "total" | "content" | "patch" | "output" | "files";

export interface ChatTruncation {
  fields: string[];
  omittedBytes: number;
  limit?: ChatTruncationLimit;
}

export type ChatStreamWarningCode =
  | "frame_too_large"
  | "stream_budget"
  | "invalid_json"
  | "delta_too_large";

export type ChatActivityCause = "message" | "status" | "removed" | "unknown";

export interface ChatMessageUsage {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ChatModelRef {
  providerID: string;
  modelID: string;
}

export interface ChatAttachmentView {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "video" | "pdf" | "file";
  mode: "auto" | "inline" | "file";
  state: "draft" | "in_flight" | "sent" | "missing";
  downloadURL: string;
  inline: boolean;
  caption?: string;
  origin?: "agent";
}

export type ChatHandoffState =
  | "queued"
  | "awaiting_approval"
  | "dispatching"
  | "in_progress"
  | "delivered"
  | "rejected"
  | "failed"
  | "expired"
  | "cancelled";

export type ChatHandoffOutcome = "completed" | "blocked" | "failed";

export type ChatHandoffReplyState =
  | "none"
  | "pending"
  | "awaiting_approval"
  | "delivered"
  | "waiting_operator"
  | "failed"
  | "cancelled";

export type ChatHandoffOrigin = "agent" | "operator";

export interface ChatHandoffMeta {
  id: string;
  direction: "request" | "reply";
  agent: string;
  from: string;
  to: string;
  state: ChatHandoffState;
  summary: string;
  body?: string;
  outcome: ChatHandoffOutcome | null;
  replyState: ChatHandoffReplyState;
  origin: ChatHandoffOrigin;
  operatorNote?: string | null;
  mode?: "thread";
  kind?: "request" | "message" | "reply";
  authorSide?: "source" | "target";
  messageId?: number;
  seq?: number;
}

export type ChatContextState = "unknown" | "ready" | "compacting";
export type ChatContextSessionStatus = "idle" | "busy" | "retry" | "unknown";
export type ChatCompactionErrorCode =
  | "compaction_failed"
  | "compaction_timeout"
  | "compaction_unavailable";

export interface ChatContextSnapshot {
  sessionID: string;
  state: ChatContextState;
  used: number | null;
  limit: number | null;
  percent: number | null;
  model: ChatModelRef | null;
  status: ChatContextSessionStatus;
  topLevel: boolean;
  activeChildren: boolean;
  pendingTask: boolean;
  updatedAt: string;
  lastCompactedAt: string | null;
  lastError: ChatCompactionErrorCode | null;
  autoCompact: {
    enabled: boolean;
    percent: number;
    source: "global" | "project" | "app" | "default";
    percentSource: "global" | "project" | "app" | "default";
  };
}

export type ChatSessionNoticeKind =
  | "agent_stopped"
  | "subagent_interrupted"
  | "resume_started"
  | "resume_failed"
  | "resume_completed"
  | "resume_unavailable";

export interface ChatSessionNotice {
  id: string;
  appId: string;
  sessionId: string;
  parentSessionId?: string;
  kind: ChatSessionNoticeKind;
  reason?: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** Canonical harness-neutral stream event (v1 wire shape). */
export type ChatEvent =
  | { type: "stream.ready" }
  | { type: "question.asked"; request: ChatQuestionRequest }
  | {
      type: "question.replied";
      sessionID: string;
      requestID: string;
      source: ChatPromptSource;
    }
  | {
      type: "question.rejected";
      sessionID: string;
      requestID: string;
      source: ChatPromptSource;
    }
  | { type: "permission.asked"; request: ChatPermissionRequest }
  | {
      type: "permission.replied";
      sessionID: string;
      requestID: string;
      reply: string;
      source: ChatPromptSource;
    }
  | {
      type: "todo.updated";
      sessionID: string;
      todos: ChatTodo[];
      truncated: boolean;
    }
  | {
      type: "message.updated";
      sessionID: string;
      messageID: string;
      role: "user" | "assistant";
      parentID?: string;
      finish?: string;
      time?: { created?: number; completed?: number };
      usage?: ChatMessageUsage;
      model?: ChatModelRef;
      summary?: boolean;
      attachments?: ChatAttachmentView[];
      handoff?: ChatHandoffMeta;
    }
  | {
      type: "message.part.updated";
      sessionID: string;
      messageID: string;
      partID: string;
      partType: ChatPartType;
      part: Record<string, unknown>;
      truncated?: ChatTruncation;
    }
  | {
      type: "message.part.delta";
      sessionID: string;
      messageID: string;
      partID: string;
      field: "text";
      delta: string;
      partType?: "text" | "reasoning";
    }
  | {
      type: "message.part.omitted";
      sessionID: string;
      messageID: string;
      partID: string;
      partType?: ChatPartType;
      reason: "too_large";
    }
  | {
      type: "session.status";
      sessionID: string;
      status: ChatSessionStatus;
      truncated?: ChatTruncation;
    }
  | {
      type: "session.error";
      sessionID: string;
      name?: string;
      message: string;
    }
  | { type: "session.compacted"; sessionID: string }
  | { type: "notice.created"; notice: ChatSessionNotice }
  | { type: "context.updated"; sessionID: string; context: ChatContextSnapshot }
  | { type: "session.activity"; sessionID: string; cause?: ChatActivityCause }
  | {
      type: "stream.warning";
      code: ChatStreamWarningCode;
      message?: string;
      sessionID?: string;
    };

/** Enveloped stream event carrying per-connection sequence and stream identity. */
export type ChatEnvelopedEvent = ChatEvent & { seq: number; streamID: string };
