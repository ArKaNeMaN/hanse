import type { AttachmentKind, AttachmentView } from "../attachments/types.js";

export const MAX_AGENT_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_CONCURRENT_AGENT_IMAGES_PER_APP = 2;
export const MAX_GLOBAL_INFLIGHT_AGENT_IMAGE_BYTES = 64 * 1024 * 1024;
export const MAX_AGENT_FILE_BYTES = 500 * 1024 * 1024;
export const MAX_CONCURRENT_AGENT_FILES_PER_APP = 1;
export const MAX_GLOBAL_INFLIGHT_AGENT_FILE_BYTES = 1024 * 1024 * 1024;
export const AGENT_FILE_STAGED_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_AGENT_MEDIA_CAPTION = 200;
export const MAX_AGENT_MEDIA_PATH = 2048;
export const MAX_AGENT_IMAGE_CAPTION = MAX_AGENT_MEDIA_CAPTION;
export const MAX_AGENT_IMAGE_PATH = MAX_AGENT_MEDIA_PATH;
export const AGENT_MEDIA_STALE_RESERVATION_MS = 15 * 60 * 1000;
export const AGENT_MEDIA_ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

export type AgentMediaState = "staged" | "attached" | "missing";
export type AgentMediaTool = "show_image" | "send_file";

export interface AgentMediaRow {
  id: string;
  appId: string;
  sessionId: string | null;
  messageId: string | null;
  partId: string | null;
  originalName: string;
  storedName: string;
  relPath: string;
  mime: string;
  size: number;
  caption: string | null;
  state: AgentMediaState;
  kind: AttachmentKind;
  tool: AgentMediaTool;
  createdAt: string;
  updatedAt: string;
}

export interface AgentMediaTarget {
  appId: string;
  projectId: string;
  appKey: string;
  appDir: string;
  appRoot: string;
  workspaceRoot: string;
  pathMode: "runner" | "supervisor";
}

export type AgentMediaErrorCode =
  | "image_unavailable"
  | "image_unreadable"
  | "image_unsupported"
  | "image_empty_file"
  | "image_too_large"
  | "image_size_mismatch"
  | "image_quota_exceeded"
  | "image_busy"
  | "image_storage_error"
  | "file_unavailable"
  | "file_unreadable"
  | "file_empty_file"
  | "file_too_large"
  | "file_size_mismatch"
  | "file_quota_exceeded"
  | "file_busy"
  | "file_storage_error"
  | "invalid_path"
  | "invalid_caption"
  | "path_outside_app";

export type AgentMediaResult =
  | { ok: true; id: string; name: string; mime: string; size: number }
  | { ok: false; code: AgentMediaErrorCode; message: string };

export type AgentMediaAttachResult =
  | { status: "attached"; view: AttachmentView }
  | { status: "missing"; view: AttachmentView }
  | { status: "conflict" }
  | { status: "unknown" };
