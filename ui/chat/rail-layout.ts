export type ChatRail = "sessions" | "context";

export const CHAT_RAIL_STORAGE_KEY = "hanse:ui:chat-rails";
export const CHAT_RAIL_BREAKPOINT_WIDE = 1536;
export const CHAT_RAIL_LIMITS: Record<ChatRail, { min: number; max: number; maxWide: number }> = {
  sessions: { min: 224, max: 416, maxWide: 480 },
  context: { min: 256, max: 352, maxWide: 384 },
};
export const CHAT_RAIL_STEP_PX = 16;
export const CHAT_RAIL_STEP_LARGE_PX = 64;

export interface ChatRailLayout {
  sessionsWidth?: number;
  contextWidth?: number;
  sessionsCollapsed?: boolean;
  contextCollapsed?: boolean;
}

export function railBounds(rail: ChatRail, viewportWidth: number): { min: number; max: number } {
  const limits = CHAT_RAIL_LIMITS[rail];
  return {
    min: limits.min,
    max: viewportWidth >= CHAT_RAIL_BREAKPOINT_WIDE ? limits.maxWide : limits.max,
  };
}

export function clampRailWidth(rail: ChatRail, value: number, viewportWidth: number): number {
  const bounds = railBounds(rail, viewportWidth);
  if (!Number.isFinite(value)) return bounds.min;
  const clamped = Math.min(bounds.max, Math.max(bounds.min, value));
  return Math.round(clamped);
}

export function defaultRailWidth(rail: ChatRail, viewportWidth: number): number {
  if (rail === "context") return 320;
  return viewportWidth >= CHAT_RAIL_BREAKPOINT_WIDE ? 408 : 272;
}

export function parseChatRailLayout(raw: string | null): ChatRailLayout {
  if (typeof raw !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const record = parsed as Record<string, unknown>;
  const layout: ChatRailLayout = {};

  if (typeof record.sessionsWidth === "number" && Number.isFinite(record.sessionsWidth)) {
    layout.sessionsWidth = clampRailWidth(
      "sessions",
      record.sessionsWidth,
      CHAT_RAIL_BREAKPOINT_WIDE,
    );
  }
  if (typeof record.contextWidth === "number" && Number.isFinite(record.contextWidth)) {
    layout.contextWidth = clampRailWidth("context", record.contextWidth, CHAT_RAIL_BREAKPOINT_WIDE);
  }
  if (typeof record.sessionsCollapsed === "boolean") {
    layout.sessionsCollapsed = record.sessionsCollapsed;
  }
  if (typeof record.contextCollapsed === "boolean") {
    layout.contextCollapsed = record.contextCollapsed;
  }

  return layout;
}
