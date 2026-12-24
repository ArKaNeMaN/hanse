/**
 * Client-side status vocabulary.
 *
 * Mirrors the `statusPill`/`replyPill`/`runtimePill` primitives in `src/http/ui.ts` without
 * importing server code. The shapes are structural so page props typed on the server can be passed
 * straight through.
 */

import { translate } from "./i18n/index.js";
import type { ProcessPhase } from "./process/types.js";

export type HandoffState =
  | "queued"
  | "awaiting_approval"
  | "dispatching"
  | "in_progress"
  | "delivered"
  | "rejected"
  | "failed"
  | "expired"
  | "cancelled";

export type HandoffReplyState =
  | "none"
  | "pending"
  | "awaiting_approval"
  | "delivered"
  | "waiting_operator"
  | "failed"
  | "cancelled";

export type RuntimeState = "starting" | "running" | "stopped" | "error";

export interface PillSpec {
  readonly variant: "status" | "badge";
  /** `data-state` value for `.status` pills; absent for `.badge` reply pills. */
  readonly dataState?: string;
  readonly icon: string;
  readonly label: string;
}

interface StatusEntry {
  readonly variant: "status" | "badge";
  readonly dataState?: string;
  readonly icon: string;
  readonly key: string;
}

function pill(entry: StatusEntry): PillSpec {
  return {
    variant: entry.variant,
    ...(entry.dataState === undefined ? {} : { dataState: entry.dataState }),
    icon: entry.icon,
    label: translate(entry.key),
  };
}

const STATUS: Record<HandoffState, StatusEntry> = {
  queued: { variant: "status", dataState: "queued", icon: "clock", key: "common.status.queued" },
  awaiting_approval: {
    variant: "status",
    dataState: "awaiting_approval",
    icon: "stamp",
    key: "common.status.awaitingApproval",
  },
  dispatching: {
    variant: "status",
    dataState: "dispatching",
    icon: "send",
    key: "common.status.dispatching",
  },
  in_progress: {
    variant: "status",
    dataState: "in_progress",
    icon: "activity",
    key: "common.status.inProgress",
  },
  delivered: {
    variant: "status",
    dataState: "delivered",
    icon: "check",
    key: "common.status.delivered",
  },
  rejected: {
    variant: "status",
    dataState: "rejected",
    icon: "x",
    key: "common.status.rejected",
  },
  failed: {
    variant: "status",
    dataState: "failed",
    icon: "alert-triangle",
    key: "common.status.failed",
  },
  expired: {
    variant: "status",
    dataState: "expired",
    icon: "hourglass",
    key: "common.status.expired",
  },
  cancelled: {
    variant: "status",
    dataState: "cancelled",
    icon: "slash",
    key: "common.status.cancelled",
  },
};

const REPLY_STATUS: Record<HandoffReplyState, StatusEntry | null> = {
  none: null,
  pending: { variant: "badge", icon: "clock", key: "common.status.replyQueued" },
  awaiting_approval: { variant: "badge", icon: "stamp", key: "common.status.replyApproval" },
  delivered: { variant: "badge", icon: "check", key: "common.status.replyDelivered" },
  waiting_operator: { variant: "badge", icon: "inbox", key: "common.status.replyWaiting" },
  failed: { variant: "badge", icon: "alert-triangle", key: "common.status.replyFailed" },
  cancelled: { variant: "badge", icon: "slash", key: "common.status.replyCancelled" },
};

export function statusPill(state: HandoffState): PillSpec {
  return pill(STATUS[state]);
}

export function replyPill(state: HandoffReplyState): PillSpec | undefined {
  const entry = REPLY_STATUS[state];
  return entry === null ? undefined : pill(entry);
}

export function runtimePill(state: RuntimeState): PillSpec {
  if (state === "starting") {
    return {
      variant: "status",
      dataState: "dispatching",
      icon: "loader",
      label: translate("common.status.starting"),
    };
  }
  if (state === "running") {
    return {
      variant: "status",
      dataState: "in_progress",
      icon: "activity",
      label: translate("common.status.running"),
    };
  }
  if (state === "error") {
    return {
      variant: "status",
      dataState: "failed",
      icon: "alert-triangle",
      label: translate("common.status.error"),
    };
  }
  return {
    variant: "status",
    dataState: "queued",
    icon: "clock",
    label: translate("common.status.stopped"),
  };
}

/**
 * Phase vocabulary for the process panels. The coarse runtime states stay `starting | running |
 * stopped | error`; the phase only labels what the attempt is doing inside them.
 */
const PROCESS_PHASE: Record<
  ProcessPhase,
  { readonly key: string; readonly dataState: string; readonly icon: string }
> = {
  requested: { key: "common.status.requested", dataState: "queued", icon: "clock" },
  preparing: { key: "common.status.preparing", dataState: "dispatching", icon: "loader" },
  creating: { key: "common.status.creating", dataState: "dispatching", icon: "loader" },
  waiting_ready: { key: "common.status.waitingReady", dataState: "dispatching", icon: "loader" },
  ready: { key: "common.status.ready", dataState: "in_progress", icon: "activity" },
  stopping: { key: "common.status.stopping", dataState: "dispatching", icon: "loader" },
  stopped: { key: "common.status.stopped", dataState: "queued", icon: "clock" },
  failed: { key: "common.status.failed", dataState: "failed", icon: "alert-triangle" },
  interrupted: { key: "common.status.interrupted", dataState: "failed", icon: "alert-triangle" },
};

export function processPhaseLabel(phase: ProcessPhase | null | undefined): string {
  if (phase === null || phase === undefined) {
    return translate("common.status.starting");
  }
  return translate(PROCESS_PHASE[phase].key);
}

/** Phase pill, or `undefined` when the server did not persist a phase (legacy rows). */
export function processPhasePill(phase: ProcessPhase | null | undefined): PillSpec | undefined {
  if (phase === null || phase === undefined) {
    return undefined;
  }
  const spec = PROCESS_PHASE[phase];
  return {
    variant: "status",
    dataState: spec.dataState,
    icon: spec.icon,
    label: translate(spec.key),
  };
}

/** Status pill for a process snapshot, preferring the phase over the coarse runtime state. */
export function processPill(
  state: RuntimeState,
  phase?: ProcessPhase | null,
  errorCode?: string | null,
  reason?: string | null,
): PillSpec {
  if (errorCode === "oom_killed" || reason === "oom_killed") {
    return {
      variant: "status",
      dataState: "failed",
      icon: "alert-triangle",
      label: translate("common.status.outOfMemory"),
    };
  }
  return processPhasePill(phase ?? null) ?? runtimePill(state);
}
