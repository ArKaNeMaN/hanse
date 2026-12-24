<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type {
  OverviewAttentionRowProps,
  OverviewChatSessionProps,
  OverviewProps,
} from "../app-types.js";
import type { BootPayload, ChromeData } from "../boot.js";
import AppIcon from "../components/AppIcon.vue";
import NewProjectDialog from "../components/NewProjectDialog.vue";
import OverviewChatRow from "../components/OverviewChatRow.vue";
import SmartLink from "../components/SmartLink.vue";
import { usePageChrome } from "../composables/usePageChrome.js";
import { absoluteTime, timeAgo } from "../format.js";
import { useToastStore } from "../stores/toasts.js";

type ChatFilter = "all" | "working" | "waiting";

interface OverviewResponse extends OverviewProps {
  readonly chrome?: ChromeData;
}

const EMPTY: OverviewProps = {
  counts: {
    projects: 0,
    applications: 0,
    running: 0,
    starting: 0,
    stopped: 0,
    error: 0,
    handoffsWaiting: 0,
    handoffsTotal: 0,
  },
  projects: [],
  recentSessions: [],
  chatsActive: 0,
  attention: { pending: [], failed: [] },
  hostMemory: null,
};

const props = defineProps<{ boot: BootPayload }>();
const { t, locale } = useI18n({ useScope: "global" });

const bootProps =
  props.boot.route.id === "overview" ? (props.boot.props as OverviewProps) : undefined;

const overviewQuery = useQuery<OverviewResponse>({
  queryKey: ["overview"],
  queryFn: () => apiQuery<OverviewResponse>("/api/ui/overview"),
  initialData: () => bootProps,
  staleTime: 30_000,
  retry: false,
  refetchOnWindowFocus: false,
});

const { refreshing: visibilityRefreshing } = usePageChrome(overviewQuery, props.boot);

const view = computed<OverviewProps>(() => overviewQuery.data.value ?? bootProps ?? EMPTY);
const hasData = computed(() => overviewQuery.data.value !== undefined || bootProps !== undefined);
const loading = computed(() => overviewQuery.isFetching.value);
const failed = computed(() => overviewQuery.isError.value);
const failure = computed(() => {
  const error = overviewQuery.error.value;
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("overview.loadError");
});

const hasProjects = computed(() => view.value.counts.projects > 0);
const attentionTotal = computed(
  () => view.value.attention.pending.length + view.value.attention.failed.length,
);

const filter = ref<ChatFilter>("all");
const toasts = useToastStore();
const approving = ref<ReadonlySet<string>>(new Set());

function sessionKey(session: OverviewChatSessionProps): string {
  return `${session.projectId}:${session.appKey}:${session.id}`;
}

const filteredSessions = computed(() => {
  const sessions = view.value.recentSessions;
  if (filter.value === "working") {
    return sessions.filter((session) => session.status === "busy" || session.status === "retry");
  }
  if (filter.value === "waiting") {
    return sessions.filter((session) => session.waitingCount > 0);
  }
  return sessions;
});

const appCount = computed(
  () =>
    new Set(filteredSessions.value.map((session) => `${session.projectId}:${session.appKey}`)).size,
);

const featured = computed<OverviewChatSessionProps | undefined>(() => {
  const sessions = filteredSessions.value;
  if (sessions.length === 0) {
    return undefined;
  }
  return (
    sessions.find(
      (session) =>
        session.status === "busy" || session.status === "retry" || session.waitingCount > 0,
    ) ?? sessions[0]
  );
});

const restSessions = computed(() => {
  const featuredKey = featured.value === undefined ? undefined : sessionKey(featured.value);
  return filteredSessions.value.filter((session) => sessionKey(session) !== featuredKey);
});

const dayGroups = computed(() => groupSessionsByDay(restSessions.value));

function groupSessionsByDay(
  sessions: readonly OverviewChatSessionProps[],
): Array<{ label: string; items: OverviewChatSessionProps[] }> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const groups = new Map<string, OverviewChatSessionProps[]>();
  for (const session of sessions) {
    const at = new Date(session.updatedAt).getTime();
    const label =
      at >= startOfToday
        ? t("overview.day.today")
        : at >= startOfYesterday
          ? t("overview.day.yesterday")
          : t("overview.day.earlier");
    const items = groups.get(label) ?? [];
    items.push(session);
    groups.set(label, items);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}

function isApproving(id: string): boolean {
  return approving.value.has(id);
}

async function approve(row: OverviewAttentionRowProps): Promise<void> {
  const decision = row.inlineDecision;
  if (decision === null || approving.value.has(row.id)) {
    return;
  }
  const next = new Set(approving.value);
  next.add(row.id);
  approving.value = next;
  try {
    await apiMutation(decision.action, {
      form: {
        decision: "approved",
        approval_kind: decision.approvalKind,
        return_to: decision.returnTo,
      },
    });
    toasts.push(
      decision.approvalKind === "reply"
        ? t("overview.approve.replyApproved")
        : t("overview.approve.handoffApproved"),
      "success",
    );
    await overviewQuery.refetch();
  } catch (error) {
    toasts.push(
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("overview.approve.error"),
      "error",
    );
  } finally {
    const done = new Set(approving.value);
    done.delete(row.id);
    approving.value = done;
  }
}

const newProjectDialog = ref<InstanceType<typeof NewProjectDialog> | null>(null);

function openNewProject(): void {
  newProjectDialog.value?.open();
}

function projectHref(project: { readonly id: string }): string {
  return `/projects/${encodeURIComponent(project.id)}`;
}

function memoryBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  if (mib >= 1024) {
    const formatted = new Intl.NumberFormat(locale.value, {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    }).format(mib / 1024);
    return `${formatted} GiB`;
  }
  return `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }).format(Math.round(mib))} MiB`;
}

const hostWarning = computed(() => {
  const memory = view.value.hostMemory;
  return memory !== null && memory.level !== "ok" ? memory : null;
});
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("route.workbench") }}</p>
      <h1 class="page-title">{{ t("route.overview.label") }}</h1>
      <p class="page-description">{{ t("overview.description") }}</p>
      <div class="overview-stats">
        <span class="overview-stat">
          <span class="overview-stat__value">{{ view.chatsActive }}</span>
          <span class="overview-stat__label">{{ t("overview.stats.chatsWorking") }}</span>
        </span>
        <span class="overview-stat overview-stat--await">
          <span class="overview-stat__value">{{ view.attention.pending.length }}</span>
          <span class="overview-stat__label">{{ t("overview.stats.waitingApproval") }}</span>
        </span>
        <span class="overview-stat overview-stat--error">
          <span class="overview-stat__value">{{ view.attention.failed.length }}</span>
          <span class="overview-stat__label">{{ t("overview.stats.failed7d") }}</span>
        </span>
        <span class="overview-stat">
          <span class="overview-stat__value"
            >{{ view.counts.running }}/{{ view.counts.applications }}</span
          >
          <span class="overview-stat__label">{{ t("overview.stats.agentsRunning") }}</span>
        </span>
      </div>
    </div>
    <div v-if="hasProjects" class="page-header__actions">
      <button
        class="btn btn-primary"
        type="button"
        data-dialog-open="new-project"
        @click="openNewProject"
      >
        <AppIcon name="plus" />{{ t("common.newProject") }}
      </button>
      <SmartLink class="btn btn-secondary" to="/projects">{{
        t("route.projects.label")
      }}</SmartLink>
    </div>
  </header>

  <div class="page__body">
    <section
      v-if="hostWarning !== null"
      class="card section"
      id="host-memory-warning"
      role="alert"
      aria-labelledby="host-memory-warning-title"
    >
      <div class="card__head">
        <h2 class="card__title" id="host-memory-warning-title">
          <AppIcon name="alert-triangle" />
          {{
            hostWarning.level === "critical"
              ? t("overview.hostMemory.titleCritical")
              : t("overview.hostMemory.titleLow")
          }}
        </h2>
        <span class="badge badge-warning">{{
          hostWarning.level === "critical"
            ? t("overview.hostMemory.levelCritical")
            : t("overview.hostMemory.levelLow")
        }}</span>
      </div>
      <div class="card__body stack--tight">
        <i18n-t
          v-if="hostWarning.thresholdBytes !== null"
          keypath="overview.hostMemory.availableWithThreshold"
          tag="p"
          class="small"
        >
          <template #available
            ><span class="mono">{{ memoryBytes(hostWarning.availableBytes) }}</span></template
          >
          <template #total
            ><span class="mono">{{ memoryBytes(hostWarning.totalBytes) }}</span></template
          >
          <template #threshold
            ><span class="mono">{{ memoryBytes(hostWarning.thresholdBytes) }}</span></template
          >
        </i18n-t>
        <i18n-t v-else keypath="overview.hostMemory.available" tag="p" class="small">
          <template #available
            ><span class="mono">{{ memoryBytes(hostWarning.availableBytes) }}</span></template
          >
          <template #total
            ><span class="mono">{{ memoryBytes(hostWarning.totalBytes) }}</span></template
          >
        </i18n-t>
        <i18n-t keypath="overview.hostMemory.sampled" tag="p" class="hint">
          <template #time>
            <time :datetime="hostWarning.sampledAt" :title="absoluteTime(hostWarning.sampledAt)">
              {{ timeAgo(hostWarning.sampledAt) }}
            </time>
          </template>
        </i18n-t>
      </div>
    </section>
    <p
      v-if="loading && hasData && !visibilityRefreshing"
      class="hint"
      role="status"
      aria-live="polite"
    >
      {{ t("overview.updating") }}
    </p>

    <section v-if="failed" class="card" aria-labelledby="overview-error-title">
      <div class="card__head">
        <h2 class="card__title" id="overview-error-title">{{ t("overview.errorTitle") }}</h2>
      </div>
      <div class="card__body stack--tight">
        <p class="form-error" role="alert">{{ failure }}</p>
        <div class="cluster">
          <button class="btn btn-secondary btn-sm" type="button" @click="overviewQuery.refetch()">
            <AppIcon name="refresh" />{{ t("common.retry") }}
          </button>
        </div>
      </div>
    </section>

    <p v-else-if="!hasData" class="hint" role="status" aria-live="polite">
      {{ t("overview.loading") }}
    </p>

    <template v-else-if="!hasProjects">
      <div class="empty-state">
        <span class="empty-state__mark"><AppIcon name="folder" class-name="icon--lg" /></span>
        <h3 class="empty-state__title">{{ t("projects.emptyTitle") }}</h3>
        <p class="empty-state__body">{{ t("projects.emptyBody") }}</p>
        <div class="cluster">
          <button class="btn btn-primary btn-sm" type="button" @click="openNewProject">
            <AppIcon name="plus" />{{ t("common.newProject") }}
          </button>
        </div>
      </div>
      <p class="hint">{{ t("overview.emptyHint") }}</p>
    </template>

    <div v-else class="overview-layout">
      <div class="overview-main">
        <section
          v-if="featured !== undefined"
          class="overview-resume"
          :aria-label="t('overview.resume.aria')"
        >
          <p class="overview-resume__label">
            <AppIcon name="activity" class-name="icon--sm" />{{ t("overview.resume.label") }}
          </p>
          <OverviewChatRow :session="featured" featured />
        </section>

        <section class="section" aria-labelledby="recent-chats-title">
          <div class="overview-section__head">
            <h2 class="overview-section__title" id="recent-chats-title">
              {{ t("overview.recent.title") }}
            </h2>
            <span class="mono"
              >{{
                t("overview.recent.sessions", { count: restSessions.length }, restSessions.length)
              }}
              ·
              {{ t("overview.recent.apps", { count: appCount }, appCount) }}</span
            >
            <div class="overview-section__actions">
              <!-- biome-ignore lint/a11y/useSemanticElements: keep the legacy segmented control markup -->
              <div class="segmented" role="group" :aria-label="t('overview.filter.aria')">
                <button
                  class="segmented__item"
                  type="button"
                  :aria-pressed="filter === 'all'"
                  @click="filter = 'all'"
                >
                  {{ t("overview.filter.all") }}
                </button>
                <button
                  class="segmented__item"
                  type="button"
                  :aria-pressed="filter === 'working'"
                  @click="filter = 'working'"
                >
                  {{ t("overview.filter.working") }}
                </button>
                <button
                  class="segmented__item"
                  type="button"
                  :aria-pressed="filter === 'waiting'"
                  @click="filter = 'waiting'"
                >
                  {{ t("overview.filter.waiting") }}
                </button>
              </div>
            </div>
          </div>
          <p v-if="filteredSessions.length === 0" class="hint">{{ t("overview.noFiltered") }}</p>
          <p v-else-if="restSessions.length === 0" class="hint">{{ t("overview.noOther") }}</p>
          <div v-else class="chat-ledger">
            <div v-for="group in dayGroups" :key="group.label" class="chat-day">
              <p class="chat-day__label">{{ group.label }}</p>
              <OverviewChatRow
                v-for="session in group.items"
                :key="sessionKey(session)"
                :session="session"
              />
            </div>
          </div>
        </section>

        <section class="section" aria-labelledby="project-ledger-title">
          <div class="overview-section__head">
            <h2 class="overview-section__title" id="project-ledger-title">
              {{ t("route.projects.label") }}
            </h2>
            <span class="mono"
              >{{
                t(
                  "overview.projectsMeta.projects",
                  { count: view.counts.projects },
                  view.counts.projects,
                )
              }}
              ·
              {{
                t(
                  "overview.projectsMeta.apps",
                  { count: view.counts.applications },
                  view.counts.applications,
                )
              }}</span
            >
            <div class="overview-section__actions">
              <SmartLink class="btn btn-ghost btn-sm" to="/projects">
                {{ t("common.shell.allProjects") }} <AppIcon name="arrow-right" />
              </SmartLink>
            </div>
          </div>
          <div class="table-wrap">
            <table class="table table--stack">
              <thead>
                <tr>
                  <th scope="col">{{ t("overview.table.project") }}</th>
                  <th scope="col">{{ t("overview.table.rootPath") }}</th>
                  <th scope="col">{{ t("overview.table.apps") }}</th>
                  <th scope="col">{{ t("overview.table.running") }}</th>
                  <th scope="col">{{ t("overview.table.waiting") }}</th>
                  <th scope="col">{{ t("overview.table.lastActivity") }}</th>
                  <th scope="col"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="project in view.projects" :key="project.id">
                  <td :data-label="t('overview.table.project')">
                    <div class="cluster">
                      <SmartLink class="table__primary" :to="projectHref(project)">
                        {{ project.name }}
                      </SmartLink>
                      <span v-if="project.deleting" class="status" data-state="failed">
                        <AppIcon name="alert-triangle" />{{ t("common.deletionIncomplete") }}
                      </span>
                    </div>
                  </td>
                  <td :data-label="t('overview.table.rootPath')">
                    <span class="mono">{{ project.rootPath }}</span>
                  </td>
                  <td :data-label="t('overview.table.apps')" class="table__num">
                    {{ project.appCount }}
                  </td>
                  <td :data-label="t('overview.table.running')" class="table__num">
                    {{ project.runningCount }}
                  </td>
                  <td :data-label="t('overview.table.waiting')" class="table__num">
                    {{ project.waitingCount }}
                  </td>
                  <td :data-label="t('overview.table.lastActivity')">
                    <span class="mono table__nowrap">
                      <time
                        :datetime="project.lastActivity"
                        :title="absoluteTime(project.lastActivity)"
                      >
                        {{ timeAgo(project.lastActivity) }}
                      </time>
                    </span>
                  </td>
                  <td data-label="" class="table__actions">
                    <SmartLink
                      class="btn btn-ghost btn-icon btn-sm"
                      :to="projectHref(project)"
                      :aria-label="t('common.openNamed', { name: project.name })"
                    >
                      <AppIcon name="chevron-right" />
                    </SmartLink>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <aside class="overview-rail" :aria-label="t('overview.attention.aria')">
        <section class="card" aria-labelledby="overview-attention-title">
          <div class="card__head">
            <h2 class="card__title" id="overview-attention-title">
              {{ t("overview.attention.title") }}
            </h2>
            <span class="mono">{{
              t("overview.attention.items", { count: attentionTotal }, attentionTotal)
            }}</span>
          </div>
          <div class="card__body attention-rail">
            <div class="attention-group">
              <p class="attention-group__head attention-group__head--await">
                <AppIcon name="stamp" />{{ t("common.status.awaitingApproval") }}
                <span class="attention-group__count">{{ view.attention.pending.length }}</span>
              </p>
              <p v-if="view.attention.pending.length === 0" class="hint">
                {{ t("overview.attention.noPending") }}
              </p>
              <article
                v-for="row in view.attention.pending"
                :key="row.id"
                class="attention-item"
                :data-state="row.displayState"
              >
                <div class="attention-item__route">
                  <span class="attention-item__app">{{ row.fromAppKey }}</span>
                  <AppIcon name="arrow-right" class-name="icon--sm" />
                  <span class="attention-item__app">{{ row.toAppKey }}</span>
                </div>
                <p class="attention-item__summary">{{ row.summary }}</p>
                <div class="attention-item__foot">
                  <time
                    class="mono attention-item__time"
                    :datetime="row.updatedAt"
                    :title="absoluteTime(row.updatedAt)"
                  >
                    {{ timeAgo(row.updatedAt) }}
                  </time>
                  <button
                    v-if="row.inlineDecision !== null"
                    class="btn btn-primary btn-sm"
                    type="button"
                    :disabled="isApproving(row.id)"
                    @click="approve(row)"
                  >
                    {{
                      isApproving(row.id)
                        ? t("overview.approve.approving")
                        : t("overview.approve.approve")
                    }}
                  </button>
                  <SmartLink class="btn btn-ghost btn-sm" :to="row.reviewHref">
                    {{ t("common.review") }} <AppIcon name="arrow-right" />
                  </SmartLink>
                </div>
              </article>
            </div>

            <div class="attention-group">
              <p class="attention-group__head attention-group__head--failed">
                <AppIcon name="alert-triangle" />{{ t("overview.attention.failedGroup") }}
                <span class="attention-group__count">{{ view.attention.failed.length }}</span>
              </p>
              <p v-if="view.attention.failed.length === 0" class="hint">
                {{ t("overview.attention.noFailed") }}
              </p>
              <article
                v-for="row in view.attention.failed"
                :key="row.id"
                class="attention-item"
                :data-state="row.displayState"
              >
                <div class="attention-item__route">
                  <span class="attention-item__app">{{ row.fromAppKey }}</span>
                  <AppIcon name="arrow-right" class-name="icon--sm" />
                  <span class="attention-item__app">{{ row.toAppKey }}</span>
                </div>
                <p class="attention-item__summary">{{ row.summary }}</p>
                <p v-if="row.reason !== null" class="attention-item__reason">
                  <AppIcon name="alert-triangle" />{{ row.reason }}
                </p>
                <div class="attention-item__foot">
                  <time
                    class="mono attention-item__time"
                    :datetime="row.updatedAt"
                    :title="absoluteTime(row.updatedAt)"
                  >
                    {{ timeAgo(row.updatedAt) }}
                  </time>
                  <SmartLink class="btn btn-ghost btn-sm" :to="row.reviewHref">
                    {{ t("common.review") }} <AppIcon name="arrow-right" />
                  </SmartLink>
                </div>
              </article>
            </div>
          </div>
          <div class="card__foot">
            <SmartLink class="btn btn-ghost btn-sm" to="/handoffs?filter=waiting">
              {{ t("overview.attention.openInbox") }} <AppIcon name="arrow-right" />
            </SmartLink>
          </div>
        </section>
      </aside>
    </div>
  </div>

  <NewProjectDialog ref="newProjectDialog" />
</template>
