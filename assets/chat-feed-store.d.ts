/**
 * Types for the copy-first chat feed store. The implementation stays a plain browser ESM module so
 * its shape matches the frozen legacy `createThreadStore` exactly.
 */

import type { AttachmentView } from "./chat-core.js";
import type { PartType } from "../src/opencode/events.js";

export interface FeedPartRecord {
  id: string;
  type: PartType | string;
  data: Record<string, unknown>;
  provisional?: boolean;
  partial?: boolean;
  sealed?: boolean;
  omitted?: boolean;
  bodyOmitted?: boolean;
  bodyLoaded?: boolean;
  bodyPending?: boolean;
  bodyError?: string;
  truncation?: unknown;
  version: number;
}

export interface FeedMessageRecord {
  id: string;
  role: "user" | "assistant";
  origin?: "server" | "local";
  parentID?: string;
  finish?: string;
  optimistic?: "sending" | "queued" | "accepted" | "unknown" | "failed";
  time?: { created?: number; completed?: number };
  usage?: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };
  model?: { providerID: string; modelID: string };
  summary?: boolean;
  attachments?: readonly AttachmentView[];
  handoff?: Record<string, unknown>;
  system?: Record<string, unknown>;
  classificationPending?: boolean;
  needsReconcile?: boolean;
  partOrder: string[];
  parts: Map<string, FeedPartRecord>;
  version: number;
  /** Internal projection cache key; changes whenever any rendered field changes. */
  viewVersion?: number;
}

export interface ThreadStore {
  sessionID: string | null;
  generation: number;
  turnGeneration: number;
  order: string[];
  messages: Map<string, FeedMessageRecord>;
  activePromptID: string | null;
  queue: string[];
  openParts: Set<string>;
  lastSeqByStream: Map<string, number>;
  currentStreamID: string | null;
  pendingDeltas: Map<string, string>;
  agentStatus: { type?: string } | null;
}

export function createThreadStore(id: string | null): ThreadStore;
