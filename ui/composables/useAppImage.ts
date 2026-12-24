import { type ComputedRef, computed, onUnmounted, ref, watch } from "vue";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type {
  AppImageHistoryRecord,
  AppImageHistoryView,
  AppImageLive,
  AppImageProps,
} from "../app-types.js";
import { translate } from "../i18n/index.js";
import { useToastStore } from "../stores/toasts.js";

export type AppImageAction = "build" | "rollback" | "check";

const POLL_MS = 3_000;

interface ImageCheckResult {
  readonly notice?: string;
  readonly tone?: "success" | "error";
}

interface ImageRollbackResult {
  readonly restarted?: boolean;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message.length > 0
      ? error.message
      : fallback
    : fallback;
}

/**
 * Port of `assets/images.js` for the SPA image rail.
 *
 * Status/live image reads, build/rollback/check writes, and the 3 s poll while a build is active
 * all use the existing `/api/apps/:app/*` handlers. Logs are fetched only when the disclosure is
 * open, matching the legacy script.
 */
export function useAppImage(
  image: ComputedRef<AppImageProps | undefined>,
  options: { readonly onChanged: () => void | Promise<void> },
) {
  const toasts = useToastStore();
  const live = ref<AppImageLive | null>(null);
  const liveError = ref<string | null>(null);
  const logs = ref("");
  const logsError = ref<string | null>(null);
  const logsOpen = ref(false);
  const busy = ref<AppImageAction | null>(null);
  const history = ref<AppImageHistoryView | null>(null);
  const historyLoading = ref(false);
  const historyError = ref<string | null>(null);
  const historyLogText = ref("");
  const historyLogLoading = ref(false);
  const historyLogError = ref<string | null>(null);

  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let statusBusy = false;
  let logsBusy = false;

  const building = computed(() => {
    const current = live.value;
    if (current !== null) {
      return current.state === "building" || current.status === "building";
    }
    return image.value?.building === true;
  });

  function imageHref(): string {
    return image.value?.hrefs.image ?? "";
  }

  function stopPoll(): void {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function schedulePoll(): void {
    if (pollTimer !== undefined) return;
    pollTimer = setTimeout(async () => {
      pollTimer = undefined;
      await refreshStatus();
      if (building.value) {
        if (logsOpen.value) await refreshLogs();
        schedulePoll();
      }
    }, POLL_MS);
  }

  async function refreshStatus(): Promise<void> {
    const href = imageHref();
    if (href.length === 0 || statusBusy) return;
    statusBusy = true;
    const wasBuilding = building.value;
    try {
      live.value = await apiQuery<AppImageLive>(href);
      liveError.value = null;
      if (building.value) {
        schedulePoll();
      } else {
        stopPoll();
        if (wasBuilding) {
          await options.onChanged();
          if (logsOpen.value) await refreshLogs();
        }
      }
    } catch (error) {
      liveError.value = errorMessage(error, translate("app.image.errors.refreshStatus"));
      if (building.value) {
        schedulePoll();
      } else {
        stopPoll();
      }
    } finally {
      statusBusy = false;
    }
  }

  async function refreshLogs(): Promise<void> {
    const href = image.value?.hrefs.logs ?? "";
    if (href.length === 0 || logsBusy) return;
    logsBusy = true;
    try {
      const data = await apiQuery<{ logs?: string }>(href);
      logs.value = typeof data.logs === "string" ? data.logs : "";
      logsError.value = null;
    } catch (error) {
      logsError.value = errorMessage(error, translate("app.image.errors.refreshLogs"));
    } finally {
      logsBusy = false;
    }
  }

  async function runAction(action: AppImageAction): Promise<void> {
    const current = image.value;
    if (current === undefined || busy.value !== null) return;
    busy.value = action;
    try {
      if (action === "build") {
        await apiMutation(current.hrefs.build, { json: {} });
        toasts.push(translate("app.image.toasts.buildStarted"), "success");
      } else if (action === "rollback") {
        const result = await apiMutation<ImageRollbackResult>(current.hrefs.rollback, { json: {} });
        toasts.push(
          result.restarted === true
            ? translate("app.image.toasts.rollbackRestarted")
            : translate("app.image.toasts.rollback"),
          "success",
        );
      } else {
        const result = await apiMutation<ImageCheckResult>(current.hrefs.check, { json: {} });
        toasts.push(
          result.notice ?? translate("app.image.toasts.checkComplete"),
          result.tone ?? "success",
        );
      }
      await options.onChanged();
      await refreshStatus();
    } catch (error) {
      const fallback =
        action === "build"
          ? translate("app.image.errors.startBuild")
          : action === "rollback"
            ? translate("app.image.errors.rollback")
            : translate("app.image.errors.check");
      toasts.push(errorMessage(error, fallback), "error");
    } finally {
      busy.value = null;
    }
  }

  async function refreshHistory(): Promise<void> {
    const href = image.value?.hrefs.history ?? "";
    if (href.length === 0) {
      history.value = null;
      return;
    }
    if (historyLoading.value) return;
    historyLoading.value = true;
    try {
      history.value = await apiQuery<AppImageHistoryView>(href);
      historyError.value = null;
    } catch (error) {
      historyError.value = errorMessage(error, translate("app.image.errors.loadHistory"));
    } finally {
      historyLoading.value = false;
    }
  }

  async function loadHistoryLog(record: AppImageHistoryRecord): Promise<string> {
    const base = image.value?.hrefs.history ?? "";
    if (base.length === 0) {
      historyLogError.value = translate("app.image.errors.historyUnavailable");
      return "";
    }
    const queryStart = base.indexOf("?");
    const pathPart = queryStart < 0 ? base : base.slice(0, queryStart);
    const queryPart = queryStart < 0 ? "" : base.slice(queryStart);
    const url = `${pathPart}/${encodeURIComponent(record.id)}/log${queryPart}`;
    historyLogLoading.value = true;
    historyLogError.value = null;
    try {
      const result = await apiQuery<{ log?: string }>(url);
      const text = typeof result.log === "string" ? result.log : "";
      historyLogText.value = text;
      return text;
    } catch (error) {
      historyLogError.value = errorMessage(error, translate("app.image.errors.loadLog"));
      return "";
    } finally {
      historyLogLoading.value = false;
    }
  }

  function setLogsOpen(open: boolean): void {
    logsOpen.value = open;
    if (open) void refreshLogs();
  }

  watch(
    () => image.value?.hrefs.image,
    (href) => {
      if (href !== undefined && href.length > 0) void refreshStatus();
    },
    { immediate: true },
  );

  watch(building, (value) => {
    if (value) {
      logsOpen.value = true;
      void refreshLogs();
    }
  });

  onUnmounted(stopPoll);

  return {
    live,
    liveError,
    logs,
    logsError,
    logsOpen,
    busy,
    building,
    refreshStatus,
    refreshLogs,
    refreshHistory,
    loadHistoryLog,
    history,
    historyLoading,
    historyError,
    historyLogText,
    historyLogLoading,
    historyLogError,
    setLogsOpen,
    build: () => runAction("build"),
    rollback: () => runAction("rollback"),
    check: () => runAction("check"),
  };
}
