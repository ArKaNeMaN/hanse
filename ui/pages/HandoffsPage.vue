<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type { BootPayload } from "../boot.js";
import AppIcon from "../components/AppIcon.vue";
import HandoffReviewDialog from "../components/HandoffReviewDialog.vue";
import RouteText from "../components/RouteText.vue";
import SmartLink from "../components/SmartLink.vue";
import StatusPill from "../components/StatusPill.vue";
import { usePageChrome } from "../composables/usePageChrome.js";
import { absoluteTime, timeAgo } from "../format.js";
import type {
  HandoffFilter,
  HandoffRow,
  HandoffsProps,
  HandoffsResponse,
} from "../handoff-types.js";
import type { ProjectHandoff } from "../project-types.js";
import { replyPill, statusPill } from "../status.js";
import { useToastStore } from "../stores/toasts.js";

const FILTERS: readonly HandoffFilter[] = [
  "all",
  "waiting",
  "active",
  "closed",
  "replies",
  "cross",
];
const EMPTY_COUNTS = { all: 0, waiting: 0, active: 0, closed: 0, replies: 0, cross: 0 } as const;

const props = defineProps<{ boot: BootPayload }>();
const route = useRoute();
const router = useRouter();
const toasts = useToastStore();
const { t } = useI18n({ useScope: "global" });

function queryString(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : "";
}

const routeFilter = computed<HandoffFilter>(() => {
  const raw = queryString(route.query.filter);
  return FILTERS.includes(raw as HandoffFilter) ? (raw as HandoffFilter) : "all";
});
const routeQuery = computed(() => queryString(route.query.q).trim());

// A client navigation keeps the first document's boot payload. Use it only when both the route id
// and the filter/query match the current URL; otherwise fetch `/api/ui/handoffs`.
const bootProps = computed<HandoffsProps | undefined>(() => {
  if (props.boot.route.id !== "handoffs") {
    return undefined;
  }
  const value = props.boot.props;
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const candidate = value as HandoffsProps;
  return candidate.filter === routeFilter.value && candidate.query === routeQuery.value
    ? candidate
    : undefined;
});

const inboxQuery = useQuery<HandoffsResponse>({
  queryKey: computed(() => ["handoffs", routeFilter.value, routeQuery.value]),
  queryFn: () =>
    apiQuery<HandoffsResponse>(
      `/api/ui/handoffs?filter=${encodeURIComponent(routeFilter.value)}&q=${encodeURIComponent(routeQuery.value)}`,
    ),
  initialData: () => bootProps.value,
  staleTime: 30_000,
  retry: false,
  refetchOnWindowFocus: false,
});

const { refreshing: visibilityRefreshing } = usePageChrome(inboxQuery, props.boot);

const view = computed<HandoffsProps | undefined>(() => inboxQuery.data.value ?? bootProps.value);
const hasData = computed(() => view.value !== undefined);
const loading = computed(() => inboxQuery.isFetching.value);
const failed = computed(() => inboxQuery.isError.value);
const notFound = computed(() => {
  const error = inboxQuery.error.value;
  return error instanceof ApiError && error.status === 404;
});
const failure = computed(() => {
  const error = inboxQuery.error.value;
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("handoffs.page.loadError");
});
const counts = computed(() => view.value?.counts ?? EMPTY_COUNTS);
const rows = computed(() =>
  (view.value?.rows ?? []).map((row) => ({
    ...row,
    statePill: statusPill(row.state),
    reply: replyPill(row.replyState),
  })),
);

const searchInput = ref(routeQuery.value);
watch(routeQuery, (value) => {
  searchInput.value = value;
});

const pendingDecision = ref<{ id: string; decision: "approved" | "rejected" } | null>(null);
const selectedHandoff = ref<ProjectHandoff | null>(null);
const reviewDialog = ref<InstanceType<typeof HandoffReviewDialog> | null>(null);

function pending(row: HandoffRow): boolean {
  return pendingDecision.value?.id === row.id;
}

function submitSearch(): void {
  const params = new URLSearchParams();
  if (routeFilter.value !== "all") {
    params.set("filter", routeFilter.value);
  }
  const needle = searchInput.value.trim();
  if (needle.length > 0) {
    params.set("q", needle);
  }
  const query = params.toString();
  void router.push(query.length === 0 ? "/handoffs" : `/handoffs?${query}`);
}

async function refreshInbox(): Promise<void> {
  await inboxQuery.refetch();
}

function messageFor(kind: "dispatch" | "reply", decision: "approved" | "rejected"): string {
  if (kind === "reply") {
    return decision === "approved"
      ? t("handoffs.messages.replyApproved")
      : t("handoffs.messages.replyRejected");
  }
  return decision === "approved"
    ? t("handoffs.messages.handoffApproved")
    : t("handoffs.messages.handoffRejected");
}

async function decideInline(row: HandoffRow, decision: "approved" | "rejected"): Promise<void> {
  const inline = row.inlineDecision;
  if (inline === null || pendingDecision.value !== null) {
    return;
  }
  pendingDecision.value = { id: row.id, decision };
  try {
    await apiMutation<{ ok: true; decision: "approved" | "rejected" }>(inline.action, {
      form: {
        decision,
        approval_kind: inline.approvalKind,
        return_to: inline.returnTo,
      },
    });
    toasts.push(messageFor(inline.approvalKind, decision), "success");
    await refreshInbox();
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("handoffs.messages.decisionFailed");
    toasts.push(message, "error");
  } finally {
    pendingDecision.value = null;
  }
}

async function openReview(row: HandoffRow): Promise<void> {
  selectedHandoff.value = row.dialog;
  await nextTick();
  reviewDialog.value?.open();
}
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("handoffs.page.overline") }}</p>
      <h1 class="page-title">{{ t("handoffs.page.title") }}</h1>
      <p class="page-description">
        {{ t("handoffs.page.description") }}
      </p>
      <div class="page-meta">
        <span class="mono">{{ t("handoffs.page.total", { count: counts.all }) }}</span>
        <span class="mono">{{ t("handoffs.page.waiting", { count: counts.waiting }) }}</span>
        <span class="mono">{{ t("handoffs.page.active", { count: counts.active }) }}</span>
        <span class="mono">
          {{ t("handoffs.page.repliesWaiting", { count: counts.replies }) }}
        </span>
      </div>
    </div>
  </header>

  <div class="page__body">
    <p
      v-if="loading && hasData && !visibilityRefreshing"
      class="hint"
      role="status"
      aria-live="polite"
    >
      {{ t("handoffs.page.updating") }}
    </p>

    <section v-if="failed" class="card" aria-labelledby="handoffs-error-title">
      <div class="card__head">
        <h2 class="card__title" id="handoffs-error-title">
          {{ notFound ? t("handoffs.page.notFoundTitle") : t("handoffs.page.errorTitle") }}
        </h2>
      </div>
      <div class="card__body stack--tight">
        <p class="form-error" role="alert">{{ failure }}</p>
        <div class="cluster">
          <button class="btn btn-secondary btn-sm" type="button" @click="inboxQuery.refetch()">
            <AppIcon name="refresh" />{{ t("common.retry") }}
          </button>
        </div>
      </div>
    </section>

    <p v-else-if="view === undefined" class="hint" role="status" aria-live="polite">
      {{ t("handoffs.page.loading") }}
    </p>

    <template v-else>
      <div class="toolbar">
        <!-- biome-ignore lint/a11y/useSemanticElements: keep the legacy segmented control markup -->
        <div class="segmented" role="group" :aria-label="t('handoffs.filters.ariaLabel')">
          <SmartLink
            v-for="entry in view.filters"
            :key="entry.value"
            class="segmented__item"
            :to="entry.href"
            :aria-current="entry.current ? 'page' : undefined"
          >
            {{ entry.label }} <span class="mono">{{ entry.count }}</span>
          </SmartLink>
        </div>
        <!-- biome-ignore lint/a11y/useSemanticElements: keep the legacy search form contract -->
        <form
          class="cluster"
          method="get"
          :action="view.search.action"
          role="search"
          @submit.prevent="submitSearch"
        >
          <input
            v-if="view.search.hiddenFilter !== null"
            type="hidden"
            name="filter"
            :value="view.search.hiddenFilter"
          >
          <label class="sr-only" for="handoff-search">{{ t("handoffs.search.label") }}</label>
          <input
            id="handoff-search"
            v-model="searchInput"
            class="input search-input"
            name="q"
            :placeholder="view.search.placeholder"
            autocomplete="off"
          >
          <button class="btn btn-secondary" type="submit">
            <AppIcon name="search" />{{ t("handoffs.search.submit") }}
          </button>
          <SmartLink
            v-if="view.search.clearHref !== null"
            class="btn btn-ghost"
            :to="view.search.clearHref"
          >
            {{ t("handoffs.search.clear") }}
          </SmartLink>
        </form>
      </div>

      <div v-if="view.emptyState !== null" class="empty-state">
        <span class="empty-state__mark">
          <AppIcon :name="view.emptyState.iconName" class-name="icon--lg" />
        </span>
        <h3 class="empty-state__title">{{ view.emptyState.title }}</h3>
        <p class="empty-state__body">{{ view.emptyState.body }}</p>
        <div class="cluster">
          <SmartLink class="btn btn-secondary btn-sm" :to="view.emptyState.actionHref">
            {{ view.emptyState.actionLabel }}
          </SmartLink>
        </div>
      </div>

      <section v-else class="card" aria-labelledby="handoffs-table-title">
        <div class="card__head">
          <h2 class="card__title" id="handoffs-table-title">{{ view.tableTitle }}</h2>
          <span class="mono">{{ view.rows.length }}</span>
        </div>
        <div class="card__body card__body--flush">
          <div class="table-wrap">
            <table class="table table--stack table--handoffs table--inbox">
              <thead>
                <tr>
                  <th scope="col">{{ t("handoffs.table.id") }}</th>
                  <th scope="col">{{ t("handoffs.table.route") }}</th>
                  <th scope="col">{{ t("handoffs.table.state") }}</th>
                  <th scope="col">{{ t("handoffs.table.summary") }}</th>
                  <th scope="col">{{ t("handoffs.table.updated") }}</th>
                  <th scope="col"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :id="`handoff-${row.id}`" :key="row.id">
                  <td :data-label="t('handoffs.table.id')">
                    <span class="mono table__nowrap">{{ row.shortId }}</span>
                  </td>
                  <td :data-label="t('handoffs.table.route')">
                    <RouteText :from="row.fromAppKey" :to="row.toAppKey" />
                    <span v-if="row.crossProject" class="badge badge-sm">
                      {{ t("handoffs.badge.crossProject") }}
                    </span>
                  </td>
                  <td :data-label="t('handoffs.table.state')">
                    <div class="cluster">
                      <StatusPill :pill="row.statePill" />
                      <StatusPill v-if="row.reply !== undefined" :pill="row.reply" />
                    </div>
                  </td>
                  <td :data-label="t('handoffs.table.summary')">
                    <span class="table__primary">{{ row.summary }}</span>
                  </td>
                  <td :data-label="t('handoffs.table.updated')">
                    <span class="mono table__nowrap">
                      <time :datetime="row.updatedAt" :title="absoluteTime(row.updatedAt)">
                        {{ timeAgo(row.updatedAt) }}
                      </time>
                    </span>
                  </td>
                  <td :data-label="t('handoffs.table.actions')" class="table__actions">
                    <div class="table__action-group">
                      <form
                        v-if="row.inlineDecision !== null"
                        class="table__inline-form"
                        method="post"
                        :action="row.inlineDecision.action"
                        :aria-busy="pending(row)"
                        @submit.prevent
                      >
                        <input
                          type="hidden"
                          name="approval_kind"
                          :value="row.inlineDecision.approvalKind"
                        >
                        <input type="hidden" name="return_to" :value="row.inlineDecision.returnTo">
                        <button
                          class="btn btn-danger btn-sm"
                          type="button"
                          :disabled="pending(row)"
                          @click="decideInline(row, 'rejected')"
                        >
                          {{ t("handoffs.table.reject") }}
                        </button>
                        <button
                          class="btn btn-primary btn-sm"
                          type="button"
                          :disabled="pending(row)"
                          @click="decideInline(row, 'approved')"
                        >
                          {{ t("handoffs.table.approve") }}
                        </button>
                      </form>
                      <button class="btn btn-ghost btn-sm" type="button" @click="openReview(row)">
                        {{ t("handoffs.table.review") }}
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <HandoffReviewDialog
        v-if="selectedHandoff !== null"
        ref="reviewDialog"
        :handoff="selectedHandoff"
        @changed="refreshInbox"
      />
    </template>
  </div>
</template>
