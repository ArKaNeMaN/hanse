<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type { AppDeleteResult, AppProps, AppResponse, AppRuntimeLive } from "../app-types.js";
import type { BootPayload } from "../boot.js";
import AppDeleteDialog from "../components/AppDeleteDialog.vue";
import AppGitPanel from "../components/AppGitPanel.vue";
import AppGitRemotes from "../components/AppGitRemotes.vue";
import AppGroup from "../components/AppGroup.vue";
import AppIcon from "../components/AppIcon.vue";
import AppImagePanel from "../components/AppImagePanel.vue";
import AppMemoryPanel from "../components/AppMemoryPanel.vue";
import AppRestartDialog from "../components/AppRestartDialog.vue";
import AppSshPanel from "../components/AppSshPanel.vue";
import AppStateStrip from "../components/AppStateStrip.vue";
import AppStopDialog from "../components/AppStopDialog.vue";
import SmartLink from "../components/SmartLink.vue";
import { useAgentProcess } from "../composables/useAgentProcess.js";
import { useAppGit } from "../composables/useAppGit.js";
import { useAppGroups } from "../composables/useAppGroups.js";
import { useAppImage } from "../composables/useAppImage.js";
import { usePageChrome } from "../composables/usePageChrome.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { ProcessEvent, ProcessResponse, ProcessSnapshot } from "../process/types.js";
import type { RuntimeState } from "../status.js";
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
  requestSwitch: requestGitSwitch,
} = useAppGit(
  computed(() => view.value?.git),
  {
    onChanged: () => {
      void refreshApp();
    },
  },
);

const gitUnavailable = computed(
  () => gitFailure.value !== null || (gitStatus.value !== null && gitStatus.value.state !== "ok"),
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
});

const processState = computed<RuntimeState>(() => agentProcess.state.value ?? runtimeState.value);
const processPhase = computed(() => agentProcess.phase.value);
const processElapsed = computed(() => agentProcess.elapsed.value);
const processError = computed(() => agentProcess.error.value);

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

onMounted(() => {
  runtimeTimer = setInterval(() => {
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

const lastCommit = computed(() => gitSummary.value.lastCommit ?? null);
const deletionPending = computed(() => view.value?.delete.pending === true);
const deletionBanner = computed(() => view.value?.delete.banner ?? null);

const { isOpen: isGroupOpen, setOpen: setGroupOpen } = useAppGroups(projectId, appKey);

function imageGroupLabel(status: string | undefined): string {
  if (status === "missing") return t("app.image.stateLabels.missing");
  if (status === "building") return t("app.image.stateLabels.building");
  if (status === "ready") return t("app.image.stateLabels.ready");
  if (status === "stale") return t("app.image.stateLabels.stale");
  if (status === "error") return t("app.image.stateLabels.error");
  if (status === "default") return t("app.image.stateLabels.default");
  return t("app.image.title");
}

const gitGroupSummary = computed(() => {
  const summary = gitSummary.value;
  if (!summary.loaded) return t("app.git.pill.unavailable");
  const branch = summary.detached
    ? t("app.git.labels.detachedHead")
    : (summary.branch?.name ?? t("app.git.labels.unknownBranch"));
  let state: string;
  if (summary.conflicted) {
    state = t("app.git.pill.conflicts");
  } else if (summary.operation !== null && summary.operation.length > 0) {
    state = t("app.git.pill.inProgress");
  } else if (summary.clean) {
    state = t("app.git.pill.clean");
  } else {
    const { staged, unstaged, untracked, conflicted } = summary.counts;
    const total = staged + unstaged + untracked + conflicted;
    state = t("app.git.summary.changeCount", { count: total }, total);
  }
  return t("app.git.summary.branchState", { branch, state });
});

const imageGroupSummary = computed(() => {
  const liveStatus = imageLive.value?.status;
  return imageGroupLabel(liveStatus ?? view.value?.image.status);
});

const sshGroupSummary = computed(() => {
  const ssh = view.value?.ssh;
  if (ssh === undefined || !ssh.available) return t("app.ssh.summary.unavailable");
  const hosts = t("app.ssh.summary.hostCount", { count: ssh.hosts }, ssh.hosts);
  if (ssh.pendingApprovals <= 0) return hosts;
  const pending = t(
    "app.ssh.summary.pendingCount",
    { count: ssh.pendingApprovals },
    ssh.pendingApprovals,
  );
  return t("app.ssh.summary.hostsPending", { hosts, pending });
});

const dangerGroupSummary = computed(() => view.value?.delete.statusLabel ?? t("app.delete.badge"));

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
        <template v-if="view.header.showChatTerminal">
          <SmartLink class="btn btn-secondary" :to="view.links.chat">
            <AppIcon name="message" />{{ t("app.page.openChat") }}
          </SmartLink>
          <SmartLink class="btn btn-secondary" :to="view.links.terminal">
            <AppIcon name="terminal" />{{ t("app.page.terminal") }}
          </SmartLink>
        </template>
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

      <AppGroup
        group-id="git"
        :title="t('app.page.groups.git')"
        icon="branch"
        :open="isGroupOpen('git')"
        :summary="gitGroupSummary"
        @update:open="setGroupOpen('git', $event)"
      >
        <div id="git-panel">
          <div class="workbench-grid workbench-grid--detail">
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
              @switch="requestGitSwitch"
            />
            <aside class="rail-stack" :aria-label="t('app.page.applicationDetails')">
              <AppGitRemotes
                :status="gitStatus"
                :failure="gitFailure !== null"
                :loaded="gitSummary.loaded"
              />
              <section class="card" id="last-commit-card" aria-labelledby="last-commit-title">
                <div class="card__head">
                  <h2 class="card__title" id="last-commit-title">
                    {{ t("app.page.lastCommit.title") }}
                  </h2>
                </div>
                <div class="card__body stack--tight">
                  <p v-if="gitUnavailable || !gitSummary.loaded" class="hint">
                    {{ t("app.page.lastCommit.unavailable") }}
                  </p>
                  <div v-else-if="lastCommit === null" class="empty-state">
                    <span class="empty-state__mark">
                      <AppIcon name="branch" class-name="icon--lg" />
                    </span>
                    <h3 class="empty-state__title">{{ t("app.page.lastCommit.emptyTitle") }}</h3>
                    <p class="empty-state__body">{{ t("app.page.lastCommit.emptyBody") }}</p>
                  </div>
                  <template v-else>
                    <p class="body">{{ lastCommit.subject }}</p>
                    <div class="cluster">
                      <span class="mono" :title="lastCommit.hash">{{ lastCommit.shortHash }}</span>
                      <span class="caption">{{ lastCommit.author }}</span>
                      <time
                        class="caption"
                        :datetime="lastCommit.committedAt"
                        :title="absoluteTime(lastCommit.committedAt)"
                      >
                        {{ timeAgo(lastCommit.committedAt) }}
                      </time>
                    </div>
                  </template>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </AppGroup>

      <AppGroup
        group-id="image"
        :title="t('app.page.groups.image')"
        icon="layers"
        :open="isGroupOpen('image')"
        :summary="imageGroupSummary"
        @update:open="setGroupOpen('image', $event)"
      >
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
      </AppGroup>

      <AppGroup
        group-id="ssh"
        :title="t('app.page.groups.ssh')"
        icon="terminal"
        :open="isGroupOpen('ssh')"
        :summary="sshGroupSummary"
        @update:open="setGroupOpen('ssh', $event)"
      >
        <AppSshPanel
          :ssh="view.ssh"
          :project-id="view.identity.projectId"
          :app-key="view.identity.appKey"
          :disabled="deletionPending"
          @changed="refreshApp"
        />
      </AppGroup>

      <AppGroup
        group-id="danger"
        :title="t('app.page.groups.danger')"
        icon="trash"
        :open="isGroupOpen('danger')"
        :summary="dangerGroupSummary"
        @update:open="setGroupOpen('danger', $event)"
      >
        <section class="card section" id="danger-zone" aria-labelledby="danger-zone-title">
          <div class="card__head">
            <h2 class="card__title" id="danger-zone-title">{{ t("app.page.groups.danger") }}</h2>
            <span v-if="view.delete.statusLabel !== null" class="badge">
              {{ view.delete.statusLabel }}
            </span>
            <span v-else class="badge">{{ t("app.delete.badge") }}</span>
          </div>
          <div class="card__body stack--tight">
            <p class="small">
              {{ t("app.delete.description") }}
            </p>
          </div>
          <div class="card__foot">
            <button
              class="btn btn-danger"
              id="app-delete"
              type="button"
              @click="appDeleteDialog?.open()"
            >
              <AppIcon name="trash" />
              {{ view.delete.pending ? t("app.delete.retryAction") : t("app.delete.action") }}
            </button>
          </div>
        </section>
      </AppGroup>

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
