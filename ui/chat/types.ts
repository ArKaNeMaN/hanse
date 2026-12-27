import type { AttachmentView } from "../../assets/chat-core.js";
import type { ChatProps } from "../../src/http/props/chat.js";
import type {
  NormalizedPermissionRequest,
  NormalizedQuestion,
  NormalizedQuestionRequest,
  NormalizedSavedPermission,
  NormalizedTodo,
} from "../../src/opencode/prompts.js";
import type { ChatTargetDescriptor } from "../../src/shared/chat-contract.js";
import type { SshApprovalView } from "../../src/ssh/types.js";
import type { ChromeData } from "../boot.js";
import type { NoticeView } from "../stores/chat-feed.js";
import type { ChatSessionSummary } from "../stores/chat-session.js";

export interface LocalTargetOptionView {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly machine: string;
  readonly projectName?: string;
  readonly online: boolean;
  readonly selected: boolean;
  readonly harness: ChatTargetDescriptor["harness"];
}

export interface LocalTargetGroupView {
  readonly machine: string;
  readonly targets: readonly LocalTargetOptionView[];
}

export interface ChatResponse extends ChatProps {
  readonly chrome: ChromeData;
  readonly local?: boolean;
  readonly target?: ChatTargetDescriptor | null;
  readonly targets?: readonly ChatTargetDescriptor[];
  readonly targetOptions?: readonly LocalTargetGroupView[];
  readonly targetGroups?: readonly LocalTargetGroupView[];
}

export interface ChatSessionsResponse {
  readonly sessions: readonly ChatSessionSummary[];
}

export interface ChatMessagesResponse {
  readonly messages: readonly unknown[];
  readonly nextCursor?: string | null;
}

export interface ChatNoticesResponse {
  readonly notices: readonly NoticeView[];
  readonly nextCursor?: string | null;
}

export interface ChatRuntimeResponse {
  readonly state: string;
  readonly endpoint?: string | null;
}

export interface ChatCommandsResponse {
  readonly commands?: readonly unknown[];
  readonly warnings?: readonly unknown[];
  [key: string]: unknown;
}

export interface ChatMessagePartView {
  readonly id: string;
  /** Owning message id, needed to fetch an omitted body from the part endpoint. */
  readonly messageID: string;
  readonly type: string;
  readonly text: string;
  readonly title: string;
  readonly status: string;
  /** Raw part payload. Rendering reads structured fields from here; it is never assigned as HTML. */
  readonly data: Readonly<Record<string, unknown>>;
  readonly provisional: boolean;
  readonly partial: boolean;
  readonly sealed: boolean;
  readonly omitted: boolean;
  /** True when the server omitted this history part's body and it must be fetched on demand. */
  readonly bodyOmitted: boolean;
  /** True once the body has been fetched (or was never omitted). */
  readonly bodyLoaded: boolean;
  /** True while a body fetch for this part is in flight. */
  readonly bodyPending: boolean;
  /** Last body fetch error, or null. */
  readonly bodyError: string | null;
  readonly truncation?: unknown;
}

export interface ChatOmoView {
  readonly kind: string;
  readonly tone: string;
  readonly title: string;
  readonly body: string;
  readonly headers?: readonly string[];
}

export interface ChatHandoffView {
  readonly id: string;
  readonly direction: "request" | "reply";
  readonly agent: string;
  readonly from: string;
  readonly to: string;
  readonly state?: string;
  readonly summary: string;
  readonly body: string;
  readonly note: string;
  readonly outcome?: "completed" | "blocked" | "failed" | null;
  readonly replyState?: string;
  readonly mode?: "thread";
  readonly kind?: "request" | "message" | "reply";
  readonly authorSide?: "source" | "target";
  readonly messageId?: number;
  readonly seq?: number;
}

export interface ChatPartSupport {
  readonly reasoning: boolean;
  readonly tools: boolean;
  readonly diffs: boolean;
  readonly files: boolean;
  readonly plan: boolean;
}

export interface ChatMessageView {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly optimistic?: "sending" | "queued" | "accepted" | "unknown" | "failed";
  readonly omo: ChatOmoView | null;
  readonly handoff?: ChatHandoffView | null;
  readonly time?: { readonly created?: number; readonly completed?: number };
  /** Message completion reason; `"tool-calls"` continues the turn into the next message. */
  readonly finish?: string;
  /** When `false`, suppress the sender/time meta row (used by later slices of a split message). */
  readonly showMeta?: boolean;
  /** True for an opencode compaction summary message; rendered as a collapsed block. */
  readonly summary?: boolean;
  /** File-only attachment strip projected from `info.hanse.attachments`. */
  readonly attachments?: readonly AttachmentView[];
  readonly parts: readonly ChatMessagePartView[];
}

export interface ChatNoticeGroupView {
  readonly id: string;
  readonly notices: readonly NoticeView[];
  readonly reason: string;
  readonly reasonLabel: string;
  readonly count: number;
  readonly kindBreakdown: readonly { readonly label: string; readonly count: number }[];
  readonly subagentCount: number;
  readonly restartCount: number;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly metricsText: string;
  readonly breakdownText: string;
  readonly timeText: string;
  readonly timeTitle: string;
}

export interface ChatWorkGroupView {
  readonly id: string;
  readonly parts: readonly ChatMessagePartView[];
  readonly toolCount: number;
  readonly reasoningCount: number;
  readonly hasError: boolean;
  readonly metricsText: string;
}

export type ChatThreadItem =
  | { readonly type: "message"; readonly message: ChatMessageView; readonly sliceKey?: string }
  | { readonly type: "notice"; readonly notice: NoticeView }
  | { readonly type: "notice-group"; readonly group: ChatNoticeGroupView }
  | { readonly type: "work-group"; readonly group: ChatWorkGroupView };

export interface ChatPromptsResponse {
  readonly questions?: readonly NormalizedQuestionRequest[];
  readonly permissions?: readonly NormalizedPermissionRequest[];
  readonly warnings?: readonly string[];
  readonly truncated?: boolean;
}

export interface ChatSavedPermissionsResponse {
  readonly permissions?: readonly NormalizedSavedPermission[];
}

export interface ChatTodoResponse {
  readonly todos?: readonly NormalizedTodo[];
  readonly truncated?: boolean;
}

export interface ChatSshApprovalsResponse {
  readonly approvals?: readonly SshApprovalView[];
}

export type ChatPromptKind = "question" | "permission";

export type QuestionOutcomeKind = "answered" | "dismissed" | "expired";

export interface QuestionOutcome {
  readonly kind: QuestionOutcomeKind;
  readonly at: number;
  readonly answers?: readonly (readonly string[])[] | null;
  readonly questions?: readonly NormalizedQuestion[];
  readonly reason?: string;
  readonly elsewhere?: boolean;
}

export interface InlineQuestionView {
  readonly key: string;
  readonly correlationKey: string;
  readonly questions: readonly NormalizedQuestion[];
  readonly state: "pending" | "answered" | "dismissed" | "expired" | "tooLarge" | "preparing";
  readonly stateLabel: string;
  readonly answers?: readonly (readonly string[])[] | null;
  readonly busy: boolean;
  readonly error?: string;
  readonly tooLarge: boolean;
  readonly tooLargeReason?: string;
  readonly readOnly: boolean;
}

export type CommandPaletteStatus = "loading" | "ready" | "stopped" | "unavailable" | "unconfigured";

export interface CommandConfirmRequest {
  readonly title: string;
  readonly body: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
}
