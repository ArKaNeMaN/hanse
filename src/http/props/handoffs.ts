/**
 * Page props for the handoffs inbox (`/handoffs`).
 *
 * `buildHandoffsProps` is the single assembly used by the legacy `renderHandoffs` and by
 * `GET /api/ui/handoffs`, so the two renderers cannot drift. The `SiteModel` import is type-only,
 * keeping the runtime dependency graph acyclic.
 *
 * No settings, credentials, provider keys, or MCP tokens are read here: the payload is handoff
 * rows, filter state, and the dialog data needed by the SPA decision/reply actions.
 */

import type { Handoff, HandoffReplyState, HandoffState } from "../../coordinator/handoff.js";
import { t as serverT } from "../../i18n/server.js";
import type { UiLocale } from "../../shared/i18n/locale.js";
import type { SiteModel } from "../dashboard.js";
import { buildProjectHandoffProps, type ProjectHandoffProps } from "./project.js";
import {
  ACTIVE_HANDOFF_STATES,
  allHandoffs,
  appKeyFor,
  CLOSED_HANDOFF_STATES,
  crossProject,
  displayState,
  filterHref,
  type HandoffCounts,
  type HandoffFilter,
  handoffCounts,
  matchesQuery,
  parseHandoffFilter,
  projectNameFor,
  shortId,
  sortedHandoffs,
} from "./shared.js";

export interface HandoffFilterProps {
  readonly value: HandoffFilter;
  readonly label: string;
  readonly href: string;
  readonly count: number;
  readonly current: boolean;
}

export interface HandoffInlineDecisionProps {
  readonly action: string;
  readonly approvalKind: "dispatch" | "reply";
  readonly returnTo: string;
}

export interface HandoffRowProps {
  readonly id: string;
  readonly shortId: string;
  readonly fromAppId: string;
  readonly toAppId: string;
  readonly fromAppKey: string;
  readonly toAppKey: string;
  readonly crossProject: boolean;
  readonly fromProjectId: string;
  readonly toProjectId: string;
  readonly fromProjectName: string;
  readonly toProjectName: string;
  readonly summary: string;
  readonly state: HandoffState;
  readonly replyState: HandoffReplyState;
  readonly displayState: HandoffState;
  readonly updatedAt: string;
  readonly inlineDecision: HandoffInlineDecisionProps | null;
  readonly dialog: ProjectHandoffProps;
}

export interface HandoffsSearchProps {
  readonly action: string;
  readonly filter: HandoffFilter;
  readonly query: string;
  readonly hiddenFilter: HandoffFilter | null;
  readonly placeholder: string;
  readonly clearHref: string | null;
}

export interface HandoffsEmptyStateProps {
  readonly iconName: "branch" | "search";
  readonly title: string;
  readonly body: string;
  readonly actionLabel: string;
  readonly actionHref: string;
}

export interface HandoffsProps {
  readonly counts: HandoffCounts;
  readonly filter: HandoffFilter;
  readonly query: string;
  readonly filters: readonly HandoffFilterProps[];
  readonly search: HandoffsSearchProps;
  /** Clear-search URL used by inline decisions and dialogs. */
  readonly returnTo: string;
  readonly tableTitle: string;
  readonly rows: readonly HandoffRowProps[];
  readonly emptyState: HandoffsEmptyStateProps | null;
}

export interface HandoffsBuildOptions {
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
}

type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string;

const FILTER_KEYS: ReadonlyArray<{ value: HandoffFilter; key: string }> = [
  { value: "all", key: "handoffs.filters.all" },
  { value: "waiting", key: "handoffs.filters.waiting" },
  { value: "active", key: "handoffs.filters.active" },
  { value: "closed", key: "handoffs.filters.closed" },
  { value: "replies", key: "handoffs.filters.replies" },
  { value: "cross", key: "handoffs.filters.cross" },
];

function filterMatches(filter: HandoffFilter, handoff: Handoff): boolean {
  if (filter === "cross" && !crossProject(handoff)) {
    return false;
  }
  if (
    filter === "waiting" &&
    handoff.state !== "awaiting_approval" &&
    handoff.replyState !== "awaiting_approval"
  ) {
    return false;
  }
  if (filter === "active" && !ACTIVE_HANDOFF_STATES.includes(handoff.state)) {
    return false;
  }
  if (filter === "closed" && !CLOSED_HANDOFF_STATES.includes(handoff.state)) {
    return false;
  }
  if (
    filter === "replies" &&
    handoff.replyState !== "waiting_operator" &&
    handoff.replyState !== "failed" &&
    handoff.replyState !== "awaiting_approval"
  ) {
    return false;
  }
  return true;
}

function emptyStateFor(
  filter: HandoffFilter,
  query: string,
  counts: HandoffCounts,
  tr: Translate,
): HandoffsEmptyStateProps {
  const allEmpty = counts.all === 0;
  const title = allEmpty
    ? tr("handoffs.empty.titles.all")
    : query.length > 0
      ? tr("handoffs.empty.titles.matching")
      : filter === "waiting"
        ? tr("handoffs.empty.titles.waiting")
        : filter === "active"
          ? tr("handoffs.empty.titles.active")
          : filter === "replies"
            ? tr("handoffs.empty.titles.replies")
            : filter === "cross"
              ? tr("handoffs.empty.titles.cross")
              : tr("handoffs.empty.titles.closed");
  const body = allEmpty
    ? tr("handoffs.empty.bodies.all")
    : query.length > 0
      ? tr("handoffs.empty.bodies.matching", { query })
      : filter === "waiting"
        ? tr("handoffs.empty.bodies.waiting")
        : filter === "active"
          ? tr("handoffs.empty.bodies.active")
          : filter === "replies"
            ? tr("handoffs.empty.bodies.replies")
            : filter === "cross"
              ? tr("handoffs.empty.bodies.cross")
              : tr("handoffs.empty.bodies.closed");
  if (allEmpty) {
    return {
      iconName: "branch",
      title,
      body,
      actionLabel: tr("handoffs.empty.actions.openProject"),
      actionHref: "/projects",
    };
  }
  if (query.length > 0) {
    return {
      iconName: "search",
      title,
      body,
      actionLabel: tr("handoffs.empty.actions.clearSearch"),
      actionHref: filterHref(filter, ""),
    };
  }
  return {
    iconName: "search",
    title,
    body,
    actionLabel: tr("handoffs.empty.actions.showAll"),
    actionHref: "/handoffs",
  };
}

function tableTitleFor(filter: HandoffFilter, tr: Translate): string {
  return filter === "all"
    ? tr("handoffs.titles.all")
    : filter === "waiting"
      ? tr("handoffs.titles.waiting")
      : filter === "active"
        ? tr("handoffs.titles.active")
        : filter === "cross"
          ? tr("handoffs.titles.cross")
          : tr("handoffs.titles.closed");
}

export function buildHandoffsProps(
  site: SiteModel,
  filterValue?: string,
  q?: string,
  optionsOrLocale: HandoffsBuildOptions | UiLocale = {},
  fallbackLocaleArg?: UiLocale,
): HandoffsProps {
  const options: HandoffsBuildOptions =
    typeof optionsOrLocale === "string"
      ? {
          locale: optionsOrLocale,
          ...(fallbackLocaleArg === undefined ? {} : { fallbackLocale: fallbackLocaleArg }),
        }
      : optionsOrLocale;
  const locale = options.locale ?? "en";
  const fallbackLocale = options.fallbackLocale ?? "en";
  const tr: Translate = (key, params) => serverT(locale, key, params, undefined, fallbackLocale);
  const filter = parseHandoffFilter(filterValue);
  const query = (q ?? "").trim();
  const needle = query.toLowerCase();
  const counts = handoffCounts(allHandoffs(site));
  const returnTo = filterHref(filter, "");
  const filtered = sortedHandoffs(
    allHandoffs(site).filter(
      (handoff) => filterMatches(filter, handoff) && matchesQuery(site, handoff, needle),
    ),
  );

  const rows: HandoffRowProps[] = filtered.map((handoff) => {
    const inlineDecision =
      handoff.state === "awaiting_approval" || handoff.replyState === "awaiting_approval"
        ? {
            action: `/api/handoffs/${encodeURIComponent(handoff.id)}/decision`,
            approvalKind:
              handoff.replyState === "awaiting_approval"
                ? ("reply" as const)
                : ("dispatch" as const),
            returnTo,
          }
        : null;
    return {
      id: handoff.id,
      shortId: shortId(handoff.id),
      fromAppId: handoff.fromAppId,
      toAppId: handoff.toAppId,
      fromAppKey: appKeyFor(site, handoff.fromAppId),
      toAppKey: appKeyFor(site, handoff.toAppId),
      crossProject: crossProject(handoff),
      fromProjectId: handoff.projectId,
      toProjectId: handoff.targetProjectId ?? handoff.projectId,
      fromProjectName: projectNameFor(site, handoff.projectId),
      toProjectName: projectNameFor(site, handoff.targetProjectId ?? handoff.projectId),
      summary: handoff.summary,
      state: handoff.state,
      replyState: handoff.replyState,
      displayState: displayState(handoff),
      updatedAt: handoff.updatedAt,
      inlineDecision,
      dialog: buildProjectHandoffProps(site, handoff, returnTo),
    };
  });

  const filters = FILTER_KEYS.map(({ value, key }) => ({
    value,
    label: tr(key),
    href: filterHref(value, query),
    count: counts[value],
    current: filter === value,
  }));

  return {
    counts,
    filter,
    query,
    filters,
    search: {
      action: "/handoffs",
      filter,
      query,
      hiddenFilter: filter === "all" ? null : filter,
      placeholder: tr("handoffs.search.placeholder"),
      clearHref: query.length > 0 ? filterHref(filter, "") : null,
    },
    returnTo,
    tableTitle: tableTitleFor(filter, tr),
    rows,
    emptyState: rows.length === 0 ? emptyStateFor(filter, query, counts, tr) : null,
  };
}
