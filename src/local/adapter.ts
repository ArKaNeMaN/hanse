/**
 * Harness-neutral local adapter boundary.
 *
 * The coordinator service and HTTP layer depend only on this interface and canonical DTOs from
 * `src/shared/chat-contract.ts`. Harness-specific raw types, event projection, and RPC method
 * mapping stay inside the adapter implementation (for this stage `opencode-adapter.ts`).
 */

import type {
  ChatCapabilities,
  ChatEvent,
  ChatMessagePage,
  ChatPromptsResult,
  ChatSessionStatus,
  ChatSessionSummary,
} from "../shared/chat-contract.js";

/** Transport RPC interface between the adapter and the coordinator's WebSocket link. */
export interface LocalRpcTransport {
  request<R = unknown>(method: string, params?: Record<string, unknown>): Promise<R>;
}

export interface CanonicalSessions {
  readonly sessions: ChatSessionSummary[];
}

export interface CreateSessionInput {
  readonly title?: string;
}

export interface ListMessagesOptions {
  readonly limit?: number;
  readonly before?: string;
}

export interface SendPromptInput {
  readonly sessionId: string;
  readonly text: string;
  readonly messageID: string;
}

export interface LocalHarnessAdapter {
  readonly harnessId: string;
  readonly capabilities: ChatCapabilities;
  listSessions(): Promise<CanonicalSessions>;
  listStatuses(): Promise<Record<string, ChatSessionStatus>>;
  createSession(input: CreateSessionInput): Promise<ChatSessionSummary>;
  listMessages(sessionId: string, opts: ListMessagesOptions): Promise<ChatMessagePage>;
  sendPrompt(input: SendPromptInput): Promise<void>;
  abortSession(sessionId: string): Promise<void>;
  listPrompts(): Promise<ChatPromptsResult>;
  replyQuestion(requestId: string, answers: string[][]): Promise<void>;
  rejectQuestion(requestId: string): Promise<void>;
  replyPermission(requestId: string, reply: string, message?: string): Promise<void>;
  /** Stateful per-connection projector; returns canonical events only. */
  projectEvent(raw: unknown): ChatEvent[];
}

export class LocalAdapterError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "LocalAdapterError";
    this.code = code;
    this.status = status;
  }
}
