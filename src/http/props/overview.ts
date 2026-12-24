import type { Handoff, HandoffReplyState, HandoffState } from "../../coordinator/handoff.js";
import type { HostMemoryView } from "../../coordinator/host-memory.js";
import { operatorProjects, type SiteModel } from "../dashboard.js";
import type { OverviewChatSessionProps } from "../recent-sessions.js";
import {
  appKeyFor,
  handoffCounts,
  type LocaleOptions,
  projectLastActivity,
  reviewHref,
} from "./shared.js";

const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const REASON_MAX = 300;

export interface OverviewCountsProps {
  readonly projects: number;
  readonly applications: number;
  readonly running: number;
  readonly starting: number;
  readonly stopped: number;
  readonly error: number;
  readonly handoffsWaiting: number;
  readonly handoffsTotal: number;
}

export interface OverviewProjectRowProps {
  readonly id: string;
  readonly name: string;
  readonly rootPath: string;
  readonly appCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly lastActivity: string;
  readonly deleting: boolean;
}

export interface OverviewInlineDecisionProps {
  readonly action: string;
  readonly approvalKind: "dispatch" | "reply";
  readonly returnTo: string;
}

export interface OverviewAttentionRowProps {
  readonly id: string;
  readonly fromAppId: string;
  readonly toAppId: string;
  readonly fromAppKey: string;
  readonly toAppKey: string;
  readonly summary: string;
  readonly state: HandoffState;
  readonly replyState: HandoffReplyState;
  readonly displayState: HandoffState;
  readonly failureKind: "dispatch" | "reply" | null;
  readonly reason: string | null;
  readonly updatedAt: string;
  readonly reviewHref: string;
  readonly inlineDecision: OverviewInlineDecisionProps | null;
}

export interface OverviewAttentionProps {
  readonly pending: readonly OverviewAttentionRowProps[];
  readonly failed: readonly OverviewAttentionRowProps[];
}

export interface OverviewProps {
  readonly counts: OverviewCountsProps;
  readonly projects: readonly OverviewProjectRowProps[];
  readonly recentSessions: readonly OverviewChatSessionProps[];
  readonly chatsActive: number;
  readonly attention: OverviewAttentionProps;
  readonly hostMemory: HostMemoryView | null;
}

export interface OverviewPropsOptions extends LocaleOptions {
  readonly recentSessions?: readonly OverviewChatSessionProps[];
  readonly chatsActive?: number;
  readonly hostMemory?: HostMemoryView | null;
  readonly now?: Date;
}

function encoded(value: string): string {
  return encodeURIComponent(value);
}

function isPending(handoff: Handoff): boolean {
  return handoff.state === "awaiting_approval" || handoff.replyState === "awaiting_approval";
}

function isFailed(handoff: Handoff): boolean {
  return handoff.state === "failed" || handoff.replyState === "failed";
}

function capReason(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.length > REASON_MAX ? `${trimmed.slice(0, REASON_MAX)}…` : trimmed;
}

function updatedAtMs(updatedAt: string): number {
  const parsed = Date.parse(updatedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function attentionRow(
  site: SiteModel,
  handoff: Handoff,
  pending: boolean,
): OverviewAttentionRowProps {
  const replyApproval = handoff.replyState === "awaiting_approval";
  return {
    id: handoff.id,
    fromAppId: handoff.fromAppId,
    toAppId: handoff.toAppId,
    fromAppKey: appKeyFor(site, handoff.fromAppId),
    toAppKey: appKeyFor(site, handoff.toAppId),
    summary: handoff.summary,
    state: handoff.state,
    replyState: handoff.replyState,
    displayState: pending ? "awaiting_approval" : "failed",
    failureKind: pending ? null : handoff.replyState === "failed" ? "reply" : "dispatch",
    reason: pending
      ? null
      : capReason(handoff.replyState === "failed" ? handoff.replyError : handoff.error),
    updatedAt: handoff.updatedAt,
    reviewHref: pending ? reviewHref(handoff, "waiting") : reviewHref(handoff),
    inlineDecision: pending
      ? {
          action: `/api/handoffs/${encoded(handoff.id)}/decision`,
          approvalKind: replyApproval ? "reply" : "dispatch",
          returnTo: "/",
        }
      : null,
  };
}

function buildAttention(site: SiteModel, now: Date): OverviewAttentionProps {
  const seen = new Set<string>();
  const pending: OverviewAttentionRowProps[] = [];
  const failed: OverviewAttentionRowProps[] = [];
  const cutoff = now.getTime() - FAILURE_WINDOW_MS;
  for (const project of operatorProjects(site)) {
    for (const handoff of project.handoffs) {
      if (seen.has(handoff.id)) continue;
      seen.add(handoff.id);
      if (isPending(handoff)) {
        pending.push(attentionRow(site, handoff, true));
        continue;
      }
      if (!isFailed(handoff)) continue;
      const at = updatedAtMs(handoff.updatedAt);
      if (at === 0 || at < cutoff) continue;
      failed.push(attentionRow(site, handoff, false));
    }
  }
  pending.sort((a, b) => updatedAtMs(b.updatedAt) - updatedAtMs(a.updatedAt));
  failed.sort((a, b) => updatedAtMs(b.updatedAt) - updatedAtMs(a.updatedAt));
  return { pending, failed };
}

export function buildOverviewProps(
  site: SiteModel,
  options: OverviewPropsOptions = {},
): OverviewProps {
  const now = options.now ?? new Date();
  const attention = buildAttention(site, now);
  const projects = [...operatorProjects(site)].sort((a, b) =>
    projectLastActivity(b).localeCompare(projectLastActivity(a)),
  );
  return {
    counts: {
      projects: projects.length,
      applications: site.appCount,
      running: site.runningCount,
      starting: site.startingCount,
      stopped: site.stoppedCount,
      error: site.errorCount,
      handoffsWaiting: attention.pending.length,
      handoffsTotal: site.handoffCount,
    },
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      rootPath: project.rootPath,
      appCount: project.apps.length,
      runningCount: project.apps.filter(
        (app) => (site.runtime.get(app.id) ?? "stopped") === "running",
      ).length,
      waitingCount: handoffCounts(project.handoffs).waiting,
      lastActivity: projectLastActivity(project),
      deleting: project.deleting,
    })),
    recentSessions: options.recentSessions ?? [],
    chatsActive: options.chatsActive ?? 0,
    attention,
    hostMemory: options.hostMemory ?? null,
  };
}
