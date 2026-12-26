<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type { AppDeleteResult, AppProps, AppResponse, AppRuntimeLive } from "../app-types.js";
import type { BootPayload } from "../boot.js";
import AppActivity from "../components/AppActivity.vue";
import AppDeleteDialog from "../components/AppDeleteDialog.vue";
import AppGitPanel from "../components/AppGitPanel.vue";
import AppIcon from "../components/AppIcon.vue";
import AppImagePanel from "../components/AppImagePanel.vue";
import AppMemoryPanel from "../components/AppMemoryPanel.vue";
import AppRestartDialog from "../components/AppRestartDialog.vue";
import AppSshPanel from "../components/AppSshPanel.vue";
import AppStateStrip from "../components/AppStateStrip.vue";
import AppStopDialog from "../components/AppStopDialog.vue";
import SmartLink from "../components/SmartLink.vue";
import StatusPill from "../components/StatusPill.vue";
import { useAgentActivity } from "../composables/useAgentActivity.js";
import { formatElapsed, useAgentProcess } from "../composables/useAgentProcess.js";
import { useAppGit } from "../composables/useAppGit.js";
import { useAppImage } from "../composables/useAppImage.js";
import { usePageChrome } from "../composables/usePageChrome.js";
import { timeAgo } from "../format.js";
import type { ProcessEvent, ProcessResponse, ProcessSnapshot } from "../process/types.js";
import type { PillSpec, RuntimeState } from "../status.js";
import { processPhaseLabel, processPill } from "../status.js";
import { useToastStore } from "../stores/toasts.js";

const RUNTIME_POLL_MS = 10_000;

const props = defineProps<{ boot: BootPayload }>();
const route = useRoute();
const router = useRouter();
const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();

function queryString(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : "";
}

const projectId = computed(() => queryString(route.params.id));
const appKey = computed(() => queryString(route.params.app));

// A route reached by client navigation still receives the first document's boot payload. Trust it
// only for this exact application; otherwise fetch `/api/ui/apps/:app?project=`.
const bootProps = computed<AppProps | undefined>(() => {
  if (props.boot.route.id !== "app") return undefined;
  if (props.boot.route.params.id !== projectId.value) return undefined;
  if (props.boot.route.params.app !== appKey.value) return undefined;
  const value = props.boot.props;
  return typeof value === "object" && value !== null ? (value as AppProps) : undefined;
});

const apiPath = computed(
  () =>
    `/api/ui/apps/${encodeURIComponent(appKey.value)}?project=${encodeURIComponent(projectId.value)}`,
);

const appQuery = useQuery<AppResponse>({
  queryKey: computed(() => ["app", projectId.value, appKey.value]),
  queryFn: () => apiQuery<AppResponse>(apiPath.value),
  initialData: () => bootProps.value,
  initialDataUpdatedAt: 0,
  // Boot props never carry the git read summary; refetch on mount so the workbench fills in.
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: false,
  retry: false,
});

const { refreshing: visibilityRefreshing } = usePageChrome(appQuery, props.boot);

const view = computed<AppProps | undefined>(() => appQuery.data.value ?? bootProps.value);
const hasData = computed(() => view.value !== undefined);
const loading = computed(() => appQuery.isFetching.value);
const failed = computed(() => appQuery.isError.value);
const notFound = computed(() => {
  const error = appQuery.error.value;
  return error instanceof ApiError && error.status === 404;
});
const failure = computed(() => {
  const error = appQuery.error.value;
  if (notFound.value) {
    return t("app.page.errors.notFound");
  }
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("app.page.errors.load");
});

const projectHref = computed(() =>
  view.value === undefined ? "" : `/projects/${encodeURIComponent(view.value.identity.projectId)}`,
);

const {
  gitStatus,
  summary: gitSummary,
  rules: gitRules,
  hint: gitHint,
  loading: gitLoading,
  busyAction: gitBusyAction,
  failure: gitFailure,
  notice: gitNotice,
  commitDraft: gitCommitDraft,
  commitError: gitCommitError,
  needsRefresh: gitNeedsRefresh,
  liveMessage: gitLiveMessage,
  refreshedLabel: gitRefreshedLabel,
  loadStatus: refreshGit,
  runAction: runGitAction,
  submitCommit: submitGitCommit,
} = useAppGit(
  computed(() => view.value?.git),
  {
    onChanged: () => {
      void refreshApp();
    },
  },
);

function isRuntimeState(value: unknown): value is RuntimeState {
  return value === "starting" || value === "running" || value === "stopped" || value === "error";
}

// Runtime is polled; image status polls only while a build is active (inside useAppImage). The page
// shows boot props immediately; these reads keep the strip and the rail truthful after a restart or
// a build started in another tab.
const runtimeState = ref<RuntimeState>("stopped");
const runtimeImageRef = ref<string | null>(null);
const runtimeError = ref<string | null>(null);
let runtimeTimer: ReturnType<typeof setInterval> | undefined;

watch(
  () => view.value?.runtime.state,
  (state) => {
    if (isRuntimeState(state)) {
      runtimeState.value = state;
    }
  },
  { immediate: true },
);

const processFallback = ref<ProcessSnapshot | null>(null);

watch(
  () => view.value?.runtime.process,
  (process) => {
    if (process !== undefined) {
      processFallback.value = process;
    }
  },
  { immediate: true },
);

const agentProcess = useAgentProcess({
  appKey: () => appKey.value,
  project: () => projectId.value,
  initial: () => processFallback.value,
  historyLimit: 100,
});

const processState = computed<RuntimeState>(() => agentProcess.state.value ?? runtimeState.value);
const processPhase = computed(() => agentProcess.phase.value);
const processElapsed = computed(() => agentProcess.elapsed.value);
const processError = computed(() => agentProcess.error.value);

const activityEnabled = computed(() => view.value !== undefined && !view.value.master);
const activity = useAgentActivity({
  appKey: () => appKey.value,
  project: () => projectId.value,
  enabled: activityEnabled,
  process: agentProcess,
});
const {
  attempts: activityAttempts,
  attemptCount: activityAttemptCount,
  loading: activityLoading,
  error: activityError,
  hasMore: activityHasMore,
  remainingLoaded: activityRemainingLoaded,
  loadOlder: loadOlderActivity,
  retry: retryActivity,
} = activity;

const historyEvents = ref<ProcessEvent[]>([]);
const historyCursor = ref<string | null>(null);
const historyLoading = ref(false);
const historyLoaded = ref(false);
const historyError = ref<string | null>(null);
const historyMerging = ref(false);
const historyHasMore = computed(() => historyCursor.value !== null);

const newestHistoryId = computed(() => {
  let newest = 0;
  for (const event of historyEvents.value) {
    if (event.id > newest) newest = event.id;
  }
  return newest;
});

watch([projectId, appKey], () => {
  historyEvents.value = [];
  historyCursor.value = null;
  historyLoading.value = false;
  historyLoaded.value = false;
  historyError.value = null;
});

function processHistoryPath(before: string | null): string {
  const query = new URLSearchParams({ limit: "50", project: projectId.value });
  if (before !== null) {
    query.set("before", before);
  }
  return `/api/apps/${encodeURIComponent(appKey.value)}/process?${query.toString()}`;
}

async function loadProcessHistory(mode: "initial" | "older"): Promise<void> {
  if (historyLoading.value) return;
  if (mode === "initial" && historyLoaded.value) return;
  if (mode === "older" && historyCursor.value === null) return;
  historyLoading.value = true;
  historyError.value = null;
  try {
    const before = mode === "older" ? historyCursor.value : null;
    const page = await apiQuery<ProcessResponse>(processHistoryPath(before));
    if (mode === "older") {
      const known = new Set(historyEvents.value.map((event) => event.id));
      historyEvents.value = [
        ...historyEvents.value,
        ...page.events.filter((event) => !known.has(event.id)),
      ];
    } else {
      historyEvents.value = [...page.events];
    }
    historyLoaded.value = true;
    historyCursor.value = page.nextCursor;
  } catch (error) {
    historyError.value =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("app.page.errors.historyUnavailable");
  } finally {
    historyLoading.value = false;
  }
  // A live event that arrived while the first page was loading would otherwise be missed until the
  // next transition; catch up once now that the list exists.
  if (
    mode === "initial" &&
    historyLoaded.value &&
    agentProcess.lastEventId.value > newestHistoryId.value
  ) {
    void mergeProcessHistory();
  }
}

/**
 * Union the newest history page into the open list without touching the cursor.
 *
 * The list is only merged while it has been opened and no load/merge is in flight; a transient
 * failure keeps the existing rows and any prior `historyError`. At most one retry runs if the
 * live id advances again during the merge, so a not-yet-persisted event cannot spin.
 */
async function mergeProcessHistory(allowRetry = true): Promise<void> {
  if (!historyLoaded.value || historyLoading.value || historyMerging.value) return;
  const liveId = agentProcess.lastEventId.value;
  if (liveId <= newestHistoryId.value) return;
  historyMerging.value = true;
  try {
    const page = await apiQuery<ProcessResponse>(processHistoryPath(null));
    const known = new Set(historyEvents.value.map((event) => event.id));
    const merged = [...historyEvents.value, ...page.events.filter((event) => !known.has(event.id))];
    merged.sort((left, right) => right.id - left.id);
    historyEvents.value = merged;
  } catch {
    // Keep the loaded rows and the existing error state; the next transition retries.
  } finally {
    historyMerging.value = false;
    if (allowRetry && agentProcess.lastEventId.value > liveId) {
      void mergeProcessHistory(false);
    }
  }
}

watch(
  () => agentProcess.lastEventId.value,
  (id) => {
    if (!historyLoaded.value || historyLoading.value || historyMerging.value) return;
    if (id <= newestHistoryId.value) return;
    void mergeProcessHistory();
  },
);

const runtimeHref = computed(() => view.value?.image.hrefs.runtime ?? "");

async function refreshRuntime(): Promise<void> {
  const href = runtimeHref.value;
  if (href.length === 0) return;
  try {
    const data = await apiQuery<AppRuntimeLive>(href);
    if (isRuntimeState(data.state)) {
      runtimeState.value = data.state;
    }
    runtimeImageRef.value =
      typeof data.imageRef === "string" && data.imageRef.length > 0 ? data.imageRef : null;
    if (data.process !== undefined) {
      const live = data.process;
      processFallback.value = {
        state: isRuntimeState(live.state)
          ? live.state
          : isRuntimeState(data.state)
            ? data.state
            : runtimeState.value,
        phase: live.phase ?? null,
        attemptId: live.attemptId ?? null,
        startedAt: live.startedAt ?? null,
        updatedAt: live.updatedAt ?? null,
        error: live.error ?? null,
        lastEventId: typeof live.lastEventId === "number" ? live.lastEventId : 0,
      };
    }
    runtimeError.value = null;
  } catch (error) {
    // Runtime is secondary here; keep the last known state and surface the read failure.
    runtimeError.value =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("app.page.errors.runtimeUnavailable");
  }
}

const {
  live: imageLive,
  liveError: imageLiveError,
  logs: imageLogs,
  logsError: imageLogsError,
  logsOpen: imageLogsOpen,
  busy: imageBusy,
  refreshStatus: refreshImage,
  refreshLogs: refreshImageLogs,
  setLogsOpen: setImageLogsOpen,
  build: buildImage,
  rollback: rollbackImage,
  check: checkImage,
} = useAppImage(
  computed(() => view.value?.image),
  {
    onChanged: () => refreshApp(),
  },
);

watch(
  runtimeHref,
  (href) => {
    if (href.length > 0) void refreshRuntime();
  },
  { immediate: true },
);

const ribbonNow = ref(Date.now());

onMounted(() => {
  ribbonNow.value = Date.now();
  runtimeTimer = setInterval(() => {
    ribbonNow.value = Date.now();
    void refreshRuntime();
  }, RUNTIME_POLL_MS);
});

onUnmounted(() => {
  if (runtimeTimer !== undefined) {
    clearInterval(runtimeTimer);
  }
});

const canRestart = computed(() => {
  const current = view.value;
  if (current === undefined) return false;
  if (current.delete.pending) return false;
  if (processPhase.value === "stopping") return false;
  return processState.value === "running" || processState.value === "starting";
});

const canStop = computed(() => {
  const current = view.value;
  if (current === undefined) return false;
  if (current.delete.pending) return false;
  if (processPhase.value === "stopping") return false;
  return (
    processState.value === "running" ||
    processState.value === "starting" ||
    processState.value === "error"
  );
});

const canStart = computed(() => {
  const current = view.value;
  if (current === undefined) return false;
  if (current.delete.pending) return false;
  if (processPhase.value === "stopping") return false;
  return processState.value === "stopped" || processState.value === "error";
});

const deletionPending = computed(() => view.value?.delete.pending === true);
const deletionBanner = computed(() => view.value?.delete.banner ?? null);

const TAB_IDS = ["workspace", "agent", "access"] as const;
type TabId = (typeof TAB_IDS)[number];

function tabFromRoute(): TabId {
  const value = queryString(route.query.tab);
  return (TAB_IDS as readonly string[]).includes(value) ? (value as TabId) : "workspace";
}

const activeTab = ref<TabId>(tabFromRoute());

watch(
  () => route.query.tab,
  () => {
    const next = tabFromRoute();
    if (next !== activeTab.value) activeTab.value = next;
  },
);

function syncTabQuery(tab: TabId): void {
  const query = { ...route.query };
  if (tab === "workspace") delete query.tab;
  else query.tab = tab;
  void router.replace({ query });
}

function focusTab(tab: TabId): void {
  void nextTick().then(() => {
    const element = document.getElementById(`tab-${tab}`);
    if (element instanceof HTMLElement) element.focus({ preventScroll: true });
  });
}

function selectTab(tab: TabId, focus = false): void {
  if ((TAB_IDS as readonly string[]).includes(tab) !== true) return;
  activeTab.value = tab;
  syncTabQuery(tab);
  if (focus) focusTab(tab);
}

function jumpToTab(tab: TabId): void {
  selectTab(tab);
  if (tab === "agent") {
    void nextTick().then(() => {
      const card = document.getElementById("b-activity-title");
      if (card instanceof HTMLElement) {
        card.scrollIntoView({ block: "start", behavior: "smooth" });
        card.focus({ preventScroll: true });
      }
    });
  } else if (tab === "access") {
    focusTab(tab);
  }
}

function onTabKeydown(event: KeyboardEvent): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const current = TAB_IDS.indexOf(activeTab.value);
  let next = current;
  if (event.key === "ArrowRight") next = (current + 1) % TAB_IDS.length;
  else if (event.key === "ArrowLeft") next = (current - 1 + TAB_IDS.length) % TAB_IDS.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = TAB_IDS.length - 1;
  else return;
  event.preventDefault();
  const tab = TAB_IDS[next];
  if (tab !== undefined) selectTab(tab, true);
}

const TAB_ICONS: Record<TabId, string> = {
  workspace: "branch",
  agent: "activity",
  access: "terminal",
};

const workspaceBadge = computed(() => {
  if (!gitSummary.value.loaded) return null;
  const counts = gitSummary.value.counts;
  const total = counts.staged + counts.unstaged + counts.untracked + counts.conflicted;
  return total > 0 ? total : null;
});
const accessBadge = computed(() => {
  const pending = view.value?.ssh.pendingApprovals ?? 0;
  return pending > 0 ? pending : null;
});
const agentErrorBadge = computed(() => processState.value === "error");

const ribbonPill = computed<PillSpec>(() =>
  processPill(processState.value, processPhase.value, processError.value?.code ?? null, null),
);

const settingsPillSpec = computed<PillSpec | null>(() => {
  const settings = view.value?.settings;
  if (settings === undefined) return null;
  return {
    variant: "status",
    dataState: settings.tone,
    icon: settings.glyph,
    label: settings.label,
  };
});

const restartRequired = computed(() => view.value?.settings.state === "restart_required");

const ribbonUptime = computed(() => {
  const startedAt = agentProcess.startedAt.value;
  if (
    startedAt === null ||
    (processState.value !== "running" && processState.value !== "starting")
  ) {
    return "";
  }
  const started = Date.parse(startedAt);
  return Number.isFinite(started) ? formatElapsed(Math.max(0, ribbonNow.value - started)) : "";
});

const ribbonUptimeLabel = computed(() => {
  if (processPhase.value === "stopping") return t("app.actions.stopping");
  return processState.value === "starting" ? t("app.actions.starting") : t("app.ribbon.uptime");
});

const lastTransitionLabel = computed(() => {
  if (agentProcess.updatedAt.value === null) return "";
  if (processError.value?.code === "oom_killed") return t("common.status.outOfMemory");
  if (processPhase.value !== null) return processPhaseLabel(processPhase.value);
  if (processState.value === "running") return t("common.status.ready");
  if (processState.value === "starting") return t("common.status.starting");
  if (processState.value === "error") return t("common.status.error");
  return t("common.status.stopped");
});

const lastTransitionTime = computed(() => {
  const at = agentProcess.updatedAt.value;
  return at === null ? "" : timeAgo(at);
});

const agentRuntimeError = computed(() => {
  const message = processError.value?.message;
  if (typeof message === "string" && message.trim().length > 0) return message;
  if (processError.value?.code === "oom_killed") return t("app.state.errors.oomTitle");
  if (runtimeError.value !== null) return runtimeError.value;
  if (processState.value === "error") return t("app.state.errors.failedToStart");
  return "";
});

const agentRuntimeErrorTitle = computed(() =>
  processError.value?.code === "oom_killed" ? t("app.state.errors.oomTitle") : "",
);

const agentRuntimeErrorAt = computed(() => processError.value?.at ?? null);

async function refreshApp(): Promise<void> {
  await appQuery.refetch();
  void refreshRuntime();
  void refreshImage();
}

const appDeleteDialog = ref<InstanceType<typeof AppDeleteDialog> | null>(null);

function onDeleted(result: AppDeleteResult): void {
  const warningCount = result.warnings.length;
  const base =
    result.kind === "project"
      ? t("app.page.delete.projectDeleted")
      : t("app.page.delete.applicationDeleted");
  const message =
    warningCount === 0
      ? base
      : t("app.page.delete.completedWithWarnings", { base, count: warningCount }, warningCount);
  toasts.push(message, warningCount === 0 ? "success" : "error");
  if (result.kind === "project") {
    void router.push("/projects");
  } else {
    void router.push(`/projects/${encodeURIComponent(result.projectId)}`);
  }
}

const restartDialog = ref<InstanceType<typeof AppRestartDialog> | null>(null);
const stopDialog = ref<InstanceType<typeof AppStopDialog> | null>(null);
const restartBusy = ref(false);
const stopBusy = ref(false);
const startBusy = ref(false);
const runtimeActionsBusy = computed(() => restartBusy.value || stopBusy.value || startBusy.value);

async function restartAgent(): Promise<void> {
  const current = view.value;
  if (current === undefined || runtimeActionsBusy.value) return;
  restartBusy.value = true;
  try {
    const result = await apiMutation<{ restarted: boolean; reason?: string }>(
      current.restart.action,
      { json: {} },
    );
    const message = result.restarted
      ? t("app.page.toasts.restarted")
      : t("app.page.toasts.restartDeferred");
    toasts.push(message, "success");
    restartDialog.value?.close();
    await refreshApp();
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("app.page.errors.restart");
    toasts.push(message, "error");
  } finally {
    restartBusy.value = false;
  }
}

async function stopAgent(): Promise<void> {
  const current = view.value;
  if (current === undefined || runtimeActionsBusy.value) return;
  stopBusy.value = true;
  try {
    const result = await apiMutation<{ stopped: boolean; reason?: string }>(current.stop.action, {
      json: {},
    });
    toasts.push(
      result.stopped ? t("app.page.toasts.stopped") : t("app.page.toasts.notRunning"),
      "success",
    );
    stopDialog.value?.close();
    await refreshApp();
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("app.page.errors.stop");
    toasts.push(message, "error");
  } finally {
    stopBusy.value = false;
  }
}

async function startAgent(): Promise<void> {
  const current = view.value;
  if (current === undefined || runtimeActionsBusy.value) return;
  startBusy.value = true;
  try {
    await apiMutation<unknown>(current.start.action, { json: {} });
    toasts.push(t("app.page.toasts.started"), "success");
    await refreshApp();
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("app.page.errors.start");
    toasts.push(message, "error");
  } finally {
    startBusy.value = false;
  }
}
</script>

<template>
  <template v-if="failed">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("app.page.overline") }}</p>
        <h1 class="page-title">{{ t("app.page.title") }}</h1>
      </div>
    </header>
    <div class="page__body">
      <section class="card" aria-labelledby="app-error-title">
        <div class="card__head">
          <h2 class="card__title" id="app-error-title">
            {{ notFound ? t("app.page.errors.notFoundTitle") : t("app.page.errors.loadTitle") }}
          </h2>
        </div>
        <div class="card__body stack--tight">
          <p class="form-error" role="alert">{{ failure }}</p>
          <div class="cluster">
            <button class="btn btn-secondary btn-sm" type="button" @click="appQuery.refetch()">
              <AppIcon name="refresh" />{{ t("common.retry") }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </template>

  <template v-else-if="view === undefined">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("app.page.overline") }}</p>
        <h1 class="page-title">{{ t("app.page.title") }}</h1>
      </div>
    </header>
    <div class="page__body">
      <p class="hint" role="status" aria-live="polite">{{ t("app.page.loading") }}</p>
    </div>
  </template>

  <template v-else-if="view.master">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ view.header.overline }}</p>
        <h1 class="page-title">{{ view.header.title }}</h1>
        <p class="page-description">{{ view.header.description }}</p>
        <div class="page-meta">
          <span v-for="item in view.header.meta" :key="item" class="mono">{{ item }}</span>
        </div>
      </div>
      <div class="page-header__actions">
        <SmartLink class="btn btn-secondary" :to="view.links.chat">
          <AppIcon name="message" />{{ t("app.page.openChat") }}
        </SmartLink>
        <SmartLink class="btn btn-secondary" :to="view.links.terminal">
          <AppIcon name="terminal" />{{ t("app.page.terminal") }}
        </SmartLink>
        <a class="btn btn-secondary" :href="view.links.settings">
          <AppIcon name="settings" />{{ t("app.page.settings") }}
        </a>
        <a class="btn btn-ghost" :href="view.links.skills"
          ><AppIcon name="code" />{{ t("app.page.skills") }}</a
        >
        <a class="btn btn-ghost" :href="view.links.ide" target="_blank" rel="noreferrer">
          <AppIcon name="external" />{{ t("app.page.openIde") }}
        </a>
      </div>
    </header>

    <div class="page__body">
      <p
        v-if="loading && hasData && !visibilityRefreshing"
        class="hint"
        role="status"
        aria-live="polite"
      >
        {{ t("app.page.updating") }}
      </p>
      <AppStateStrip
        :runtime-state="processState"
        :settings="view.settings"
        :can-restart="canRestart"
        :can-start="canStart"
        :can-stop="canStop"
        :actions-busy="runtimeActionsBusy"
        :runtime-error="runtimeError"
        :process-phase="processPhase"
        :process-elapsed="processElapsed"
        :process-error="processError"
        :history-events="historyEvents"
        :history-loading="historyLoading"
        :history-error="historyError"
        :history-has-more="historyHasMore"
        @restart="restartDialog?.open()"
        @stop="stopDialog?.open()"
        @start="startAgent"
        @load-history="loadProcessHistory('initial')"
        @load-older="loadProcessHistory('older')"
      />
      <AppMemoryPanel
        :project-id="view.identity.projectId"
        :app-key="view.identity.appKey"
        :runtime-state="processState"
      />
      <section class="card section" id="master-panel" aria-labelledby="master-panel-title">
        <div class="card__head">
          <h2 class="card__title" id="master-panel-title">{{ t("app.page.master.title") }}</h2>
          <span class="badge badge--mono">{{ t("app.page.master.badge") }}</span>
        </div>
        <div class="card__body stack--tight">
          <div class="stack--tight">
            <span class="overline">{{ t("app.page.master.directory") }}</span>
            <span class="mono">{{ view.identity.folder }}</span>
          </div>
          <p class="small">
            {{ t("app.page.master.paragraph1") }}
          </p>
          <p class="small">
            {{ t("app.page.master.paragraph2") }}
          </p>
        </div>
        <div class="card__foot">
          <a class="btn btn-secondary btn-sm" :href="view.links.settings">
            <AppIcon name="settings" />{{ t("app.page.master.applicationSettings") }}
          </a>
          <a class="btn btn-ghost btn-sm" :href="view.links.skills">
            <AppIcon name="code" />{{ t("app.page.skills") }}
          </a>
        </div>
      </section>
      <AppRestartDialog
        v-if="canRestart"
        ref="restartDialog"
        :restart="view.restart"
        :busy="restartBusy"
        @confirm="restartAgent"
      />
      <AppStopDialog
        v-if="canStop"
        ref="stopDialog"
        :stop="view.stop"
        :busy="stopBusy"
        @confirm="stopAgent"
      />
    </div>
  </template>

  <template v-else>
    <header class="page-header app-page-header">
      <div class="page-header__main app-page-header__main">
        <div class="app-page-header__titleline">
          <h1 class="page-title">{{ view.header.title }}</h1>
          <span class="badge">{{ view.identity.kind }}</span>
        </div>
        <div class="page-meta app-page-header__meta">
          <span class="mono">{{ view.identity.path }}</span>
        </div>
      </div>
      <div class="page-header__actions app-page-header__actions">
        <template v-if="view.header.showChatTerminal">
          <SmartLink class="btn btn-primary" :to="view.links.chat">
            <AppIcon name="message" />{{ t("app.page.openChat") }}
          </SmartLink>
          <SmartLink class="btn btn-secondary" :to="view.links.terminal">
            <AppIcon name="terminal" />{{ t("app.page.terminal") }}
          </SmartLink>
        </template>
        <a class="btn btn-secondary" :href="view.links.settings">
          <AppIcon name="settings" />{{ t("app.page.settings") }}
        </a>
        <details class="menu app-more-actions">
          <summary :aria-label="t('app.page.moreActions')" :title="t('app.page.moreActions')">
            <AppIcon name="more" />
          </summary>
          <div class="menu__panel app-more-actions__panel">
            <a class="menu__item" :href="view.links.skills">
              <AppIcon name="code" />{{ t("app.page.skills") }}
            </a>
            <a class="menu__item" :href="view.links.ide" target="_blank" rel="noreferrer">
              <AppIcon name="external" />{{ t("app.page.openIde") }}
            </a>
            <div class="app-menu-sep"></div>
            <button
              class="menu__item app-menu-danger"
              id="app-delete-menu"
              type="button"
              @click="appDeleteDialog?.open()"
            >
              <AppIcon name="trash" />{{ t("app.delete.action") }}
            </button>
          </div>
        </details>
      </div>
    </header>

    <div class="page__body app-page__body">
      <p
        v-if="loading && hasData && !visibilityRefreshing"
        class="hint"
        role="status"
        aria-live="polite"
      >
        {{ t("app.page.updating") }}
      </p>

      <div v-if="deletionPending" class="error-state section" id="deletion-banner" role="alert">
        <span class="error-state__mark">
          <AppIcon name="alert-triangle" class-name="icon--lg" />
        </span>
        <div>
          <h3 class="error-state__title">
            {{ deletionBanner?.title ?? t("app.delete.incompleteTitle") }}
          </h3>
          <p class="error-state__body">
            {{ deletionBanner?.body ?? t("app.delete.incompleteBody") }}
          </p>
        </div>
      </div>

      <section class="app-ribbon" :aria-label="t('app.ribbon.aria')">
        <div class="app-ribbon__status">
          <StatusPill :pill="ribbonPill" />
          <span v-if="ribbonUptime !== ''" class="app-ribbon__uptime">
            <strong>{{ ribbonUptime }}</strong>
            <span>{{ ribbonUptimeLabel }}</span>
          </span>
          <span v-if="lastTransitionLabel !== ''" class="app-ribbon__last">
            <span>{{ t("app.ribbon.lastEvent") }}</span>
            <strong>{{ lastTransitionLabel }}</strong>
            <time>{{ lastTransitionTime }}</time>
          </span>
          <span v-else class="app-ribbon__last">{{ t("app.ribbon.noEvents") }}</span>
        </div>

        <div v-if="restartRequired" class="app-ribbon__notice">
          <StatusPill v-if="settingsPillSpec !== null" :pill="settingsPillSpec" />
          <span>{{ view.settings.copy }}</span>
          <button
            v-if="canRestart"
            class="btn btn-secondary btn-sm"
            id="ribbon-restart-apply"
            type="button"
            :disabled="runtimeActionsBusy"
            @click="restartDialog?.open()"
          >
            <AppIcon name="refresh" />{{ t("app.ribbon.restartToApply") }}
          </button>
        </div>
        <span v-else-if="settingsPillSpec !== null" class="app-ribbon__settings">
          <span class="caption">{{ t("app.page.settings") }}</span>
          <StatusPill :pill="settingsPillSpec" />
        </span>

        <button
          v-if="view.ssh.pendingApprovals > 0"
          class="btn btn-ghost btn-sm app-ribbon__ssh"
          id="ribbon-ssh"
          type="button"
          @click="jumpToTab('access')"
        >
          <AppIcon name="stamp" />
          {{
            t(
              "app.ribbon.sshApprovals",
              { count: view.ssh.pendingApprovals },
              view.ssh.pendingApprovals,
            )
          }}
        </button>

        <div class="app-ribbon__end">
          <button
            class="btn btn-secondary btn-sm"
            id="ribbon-activity"
            type="button"
            @click="jumpToTab('agent')"
          >
            <AppIcon name="activity" />{{ t("app.ribbon.activity") }}
            <span class="badge badge--mono">{{ activityAttemptCount }}</span>
          </button>
          <button
            v-if="!restartRequired && canRestart"
            class="btn btn-secondary btn-sm"
            id="ribbon-restart"
            type="button"
            :disabled="runtimeActionsBusy"
            @click="restartDialog?.open()"
          >
            <AppIcon name="refresh" />{{ t("app.runtime.restart") }}
          </button>
          <button
            v-else-if="!restartRequired && canStart"
            class="btn btn-secondary btn-sm"
            id="ribbon-start"
            type="button"
            :disabled="runtimeActionsBusy"
            @click="startAgent"
          >
            <AppIcon name="activity" />{{ t("app.runtime.start") }}
          </button>
        </div>
      </section>

      <div class="app-tabs" role="tablist" :aria-label="t('app.tabs.aria')" @keydown="onTabKeydown">
        <button
          v-for="tab in TAB_IDS"
          :key="tab"
          :id="`tab-${tab}`"
          class="app-tab"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab ? 'true' : 'false'"
          :aria-controls="`panel-${tab}`"
          :tabindex="activeTab === tab ? 0 : -1"
          :data-tab="tab"
          @click="selectTab(tab, true)"
        >
          <AppIcon :name="TAB_ICONS[tab]" />
          <span>{{ t(`app.tabs.${tab}`) }}</span>
          <span v-if="tab === 'workspace' && workspaceBadge !== null" class="app-tab__count">
            <AppIcon name="branch" />{{ workspaceBadge }}
          </span>
          <span
            v-if="tab === 'agent' && agentErrorBadge"
            class="app-tab__count app-tab__count--error"
          >
            <AppIcon name="alert-triangle" />{{ t("common.status.error") }}
          </span>
          <span
            v-if="tab === 'access' && accessBadge !== null"
            class="app-tab__count app-tab__count--attention"
          >
            <AppIcon name="stamp" />{{ accessBadge }}
          </span>
        </button>
      </div>

      <section
        v-show="activeTab === 'workspace'"
        class="app-panel"
        id="panel-workspace"
        role="tabpanel"
        aria-labelledby="tab-workspace"
      >
        <div class="app-workspace">
          <AppGitPanel
            v-model:commit-draft="gitCommitDraft"
            :summary="gitSummary"
            :status="gitStatus"
            :rules="gitRules"
            :hint="gitHint"
            :loading="gitLoading"
            :busy-action="gitBusyAction"
            :failure="gitFailure"
            :notice="gitNotice"
            :commit-error="gitCommitError"
            :needs-refresh="gitNeedsRefresh"
            :refreshed-label="gitRefreshedLabel"
            :ide-href="view.links.ide"
            :project-href="projectHref"
            :live-message="gitLiveMessage"
            @refresh="refreshGit"
            @action="runGitAction"
            @commit="submitGitCommit"
          />
          <AppMemoryPanel
            :project-id="view.identity.projectId"
            :app-key="view.identity.appKey"
            :runtime-state="processState"
          />
        </div>
      </section>

      <section
        v-show="activeTab === 'agent'"
        class="app-panel"
        id="panel-agent"
        role="tabpanel"
        aria-labelledby="tab-agent"
      >
        <div class="app-agent">
          <section class="card app-activity-card" aria-labelledby="b-activity-title">
            <div class="card__head">
              <h2 class="card__title" id="b-activity-title" tabindex="-1">
                {{ t("app.activity.title") }}
              </h2>
              <span class="caption">{{ t("app.activity.subtitle") }}</span>
            </div>
            <div class="card__body" id="b-activity">
              <AppActivity
                :attempts="activityAttempts"
                :loading="activityLoading"
                :error="activityError"
                :has-more="activityHasMore"
                :remaining-loaded="activityRemainingLoaded"
                @load-older="loadOlderActivity"
                @retry="retryActivity"
              />
            </div>
          </section>

          <div class="app-agent__side">
            <section class="card" aria-labelledby="agent-runtime-title">
              <div class="card__head">
                <h2 class="card__title" id="agent-runtime-title">
                  {{ t("app.runtime.title") }}
                </h2>
                <StatusPill :pill="ribbonPill" />
              </div>
              <div class="app-runtime-body">
                <div class="app-runtime__status">
                  <span v-if="ribbonUptime !== ''" class="app-runtime__uptime">
                    <strong>{{ ribbonUptime }}</strong>
                    <span>{{ ribbonUptimeLabel }}</span>
                  </span>
                  <span v-if="lastTransitionLabel !== ''" class="app-runtime__last">
                    <span>{{ t("app.ribbon.lastEvent") }}</span>
                    <strong>{{ lastTransitionLabel }}</strong>
                    <time>{{ lastTransitionTime }}</time>
                  </span>
                  <span v-else class="app-runtime__last">{{ t("app.ribbon.noEvents") }}</span>
                </div>

                <p
                  v-if="agentRuntimeError !== ''"
                  class="field-error"
                  role="alert"
                  id="process-error"
                >
                  <strong v-if="agentRuntimeErrorTitle !== ''"
                    >{{ agentRuntimeErrorTitle }}
                    ·
                  </strong>{{ agentRuntimeError }}
                  <time v-if="agentRuntimeErrorAt !== null" :datetime="agentRuntimeErrorAt"
                    >· {{ timeAgo(agentRuntimeErrorAt) }}</time
                  >
                </p>

                <div v-if="restartRequired" class="app-runtime__notice">
                  <StatusPill v-if="settingsPillSpec !== null" :pill="settingsPillSpec" />
                  <span>{{ view.settings.copy }}</span>
                </div>
                <div v-else-if="settingsPillSpec !== null" class="app-runtime__settings">
                  <span class="caption">{{ t("app.page.settings") }}</span>
                  <StatusPill :pill="settingsPillSpec" />
                </div>

                <div class="app-runtime__actions">
                  <button
                    v-if="canRestart"
                    class="btn btn-primary"
                    id="app-restart"
                    type="button"
                    :disabled="runtimeActionsBusy"
                    @click="restartDialog?.open()"
                  >
                    <AppIcon name="refresh" />{{ t("app.runtime.restart") }}
                  </button>
                  <button
                    v-if="canStop"
                    class="btn btn-danger"
                    id="app-stop"
                    type="button"
                    :disabled="runtimeActionsBusy"
                    @click="stopDialog?.open()"
                  >
                    <AppIcon name="stop" />{{ t("app.runtime.stop") }}
                  </button>
                  <button
                    v-if="canStart"
                    class="btn btn-primary"
                    id="app-start"
                    type="button"
                    :disabled="runtimeActionsBusy"
                    @click="startAgent"
                  >
                    <AppIcon name="activity" />{{ t("app.runtime.start") }}
                  </button>
                </div>
              </div>
            </section>

            <AppImagePanel
              :logs-open="imageLogsOpen"
              :image="view.image"
              :live="imageLive"
              :live-error="imageLiveError"
              :logs="imageLogs"
              :logs-error="imageLogsError"
              :busy-action="imageBusy"
              :runtime-active="runtimeState === 'running' || runtimeState === 'starting'"
              :runtime-image-ref="runtimeImageRef"
              :ide-href="view.links.ide"
              @build="buildImage"
              @rollback="rollbackImage"
              @check="checkImage"
              @refresh="refreshImage"
              @refresh-logs="refreshImageLogs"
              @update:logs-open="setImageLogsOpen"
            />
          </div>
        </div>
      </section>

      <section
        v-show="activeTab === 'access'"
        class="app-panel"
        id="panel-access"
        role="tabpanel"
        aria-labelledby="tab-access"
      >
        <AppSshPanel
          :ssh="view.ssh"
          :project-id="view.identity.projectId"
          :app-key="view.identity.appKey"
          :disabled="deletionPending"
          :active="activeTab === 'access'"
          @changed="refreshApp"
        />
      </section>

      <footer class="app-page-footer">
        <span class="caption app-page-footer__note">
          <span class="mono"
            >{{ view.identity.appKey }}
            · {{ view.identity.path }} ·
            {{ view.identity.projectName }}</span
          >
        </span>
        <button
          class="btn btn-ghost btn-sm app-footer-danger"
          id="app-delete"
          type="button"
          @click="appDeleteDialog?.open()"
        >
          <AppIcon name="trash" />{{ t("app.delete.action") }}
        </button>
      </footer>

      <AppDeleteDialog ref="appDeleteDialog" :deletion="view.delete" @deleted="onDeleted" />

      <AppRestartDialog
        v-if="canRestart"
        ref="restartDialog"
        :restart="view.restart"
        :busy="restartBusy"
        @confirm="restartAgent"
      />
      <AppStopDialog
        v-if="canStop"
        ref="stopDialog"
        :stop="view.stop"
        :busy="stopBusy"
        @confirm="stopAgent"
      />
    </div>
  </template>
</template>
