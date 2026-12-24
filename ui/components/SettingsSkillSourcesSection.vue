<script setup lang="ts">
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import { absoluteTime, timeAgo } from "../format.js";
import { currentUiLocale } from "../i18n/index.js";
import type {
  CheckResult,
  SkillSourceAction,
  SkillSourceDialogPayload,
  SkillSourcesResponse,
  SkillSourceView,
  SyncResult,
} from "../skill-sources-types.js";
import { markSkillsMutated } from "../skills-mutation.js";
import type { PillSpec } from "../status.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import SkillSourceDeleteDialog from "./SkillSourceDeleteDialog.vue";
import SkillSourceDialog from "./SkillSourceDialog.vue";
import SkillSourceDrawer from "./SkillSourceDrawer.vue";
import SkillSourceTokenDialog from "./SkillSourceTokenDialog.vue";
import StatusPill from "./StatusPill.vue";

const props = withDefaults(defineProps<{ showIntro?: boolean }>(), { showIntro: true });
const queryClient = useQueryClient();
const toasts = useToastStore();
const { t } = useI18n({ useScope: "global" });

const query = useQuery<SkillSourcesResponse>({
  queryKey: ["skill-sources"],
  queryFn: () => apiQuery<SkillSourcesResponse>("/api/skill-sources"),
  retry: false,
  refetchOnWindowFocus: true,
});

const sources = computed<readonly SkillSourceView[]>(() => query.data.value?.sources ?? []);
const loading = computed(() => query.isPending.value && query.data.value === undefined);
const failed = computed(() => query.isError.value);
const failure = computed(() => {
  const error = query.error.value;
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("settings.skillSources.loadError");
});

const busy = ref<string | null>(null);
const localSyncing = ref<ReadonlySet<string>>(new Set());
const unverified = ref<ReadonlySet<string>>(new Set());
const checkResults = ref<Record<string, CheckResult>>({});
const liveMessage = ref("");

const editorOpen = ref(false);
const editorTarget = ref<SkillSourceView | null>(null);
const tokenTarget = ref<{ source: SkillSourceView; mode: "replace" | "clear" } | null>(null);
const deleteTarget = ref<SkillSourceView | null>(null);
const disableTarget = ref<SkillSourceView | null>(null);
const forceTarget = ref<SkillSourceView | null>(null);
const drawerSource = ref<SkillSourceView | null>(null);

const drawerOpen = computed(() => drawerSource.value !== null);

function statusPill(value: SkillSourceView): PillSpec {
  if (localSyncing.value.has(value.id) || value.state === "syncing") {
    return {
      variant: "status",
      dataState: "in_progress",
      icon: "loader",
      label: t("settings.skillSources.pillSyncing"),
    };
  }
  switch (value.state) {
    case "never_synced":
      return {
        variant: "status",
        dataState: "queued",
        icon: "clock",
        label: t("settings.skillSources.pillNeverSynced"),
      };
    case "ready":
      return {
        variant: "status",
        dataState: "delivered",
        icon: "check",
        label: t("settings.skillSources.pillReady"),
      };
    case "degraded":
      return {
        variant: "status",
        dataState: "awaiting_approval",
        icon: "alert-triangle",
        label: t("settings.skillSources.pillDegraded"),
      };
    case "error":
      return {
        variant: "status",
        dataState: "failed",
        icon: "alert-triangle",
        label: t("settings.skillSources.pillError"),
      };
    case "disabled":
      return {
        variant: "status",
        dataState: "cancelled",
        icon: "slash",
        label: t("settings.skillSources.pillDisabled"),
      };
    default:
      return {
        variant: "status",
        dataState: "queued",
        icon: "clock",
        label: t("settings.skillSources.pillUnknown"),
      };
  }
}

interface PrimaryAction {
  readonly label: string;
  readonly kind: "sync" | "enable" | "review" | "unpin";
  readonly disabled: boolean;
}

function primaryAction(value: SkillSourceView): PrimaryAction {
  if (localSyncing.value.has(value.id) || value.state === "syncing") {
    return { label: t("settings.skillSources.actionSyncNow"), kind: "sync", disabled: true };
  }
  if (value.state === "error") {
    return { label: t("settings.skillSources.actionRetrySync"), kind: "sync", disabled: false };
  }
  if (value.state === "disabled") {
    return { label: t("settings.skillSources.actionEnable"), kind: "enable", disabled: false };
  }
  if (unverified.value.has(value.id)) {
    return { label: t("settings.skillSources.actionSyncNow"), kind: "sync", disabled: false };
  }
  if (value.state === "degraded") {
    return {
      label: t("settings.skillSources.actionReviewSkills"),
      kind: "review",
      disabled: false,
    };
  }
  if (value.mode === "pinned" && value.state === "ready") {
    return { label: t("settings.skillSources.actionUnpin"), kind: "unpin", disabled: false };
  }
  return { label: t("settings.skillSources.actionSyncNow"), kind: "sync", disabled: false };
}

function formatInteger(value: number): string {
  return new Intl.NumberFormat(currentUiLocale()).format(value);
}

function formatDecimal(value: number): string {
  return new Intl.NumberFormat(currentUiLocale(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${formatInteger(bytes)} ${t("settings.units.byte")}`;
  }
  if (bytes < 1024 * 1024) {
    return `${formatDecimal(bytes / 1024)} ${t("settings.units.kb")}`;
  }
  return `${formatDecimal(bytes / (1024 * 1024))} ${t("settings.units.mb")}`;
}

function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) {
    return `${formatInteger(seconds / 3600)}${t("settings.units.hourShort")}`;
  }
  if (seconds % 60 === 0) {
    return `${formatInteger(seconds / 60)}${t("settings.units.minuteShort")}`;
  }
  return `${formatInteger(seconds)}${t("settings.units.secondShort")}`;
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

function middleTruncate(value: string, maximum = 28): string {
  if (value.length <= maximum) {
    return value;
  }
  const keep = maximum - 1;
  const start = Math.ceil(keep / 2);
  const end = Math.floor(keep / 2);
  return `${value.slice(0, start)}…${value.slice(value.length - end)}`;
}

function shortRevision(revision: string | null): string {
  return revision === null ? "—" : revision.slice(0, 7);
}

function lastSuccessTitle(value: string | null): string | undefined {
  return value === null ? undefined : absoluteTime(value);
}

function setSyncing(id: string, syncing: boolean): void {
  const next = new Set(localSyncing.value);
  if (syncing) {
    next.add(id);
  } else {
    next.delete(id);
  }
  localSyncing.value = next;
}

function markUnverified(id: string, value: boolean): void {
  const next = new Set(unverified.value);
  if (value) {
    next.add(id);
  } else {
    next.delete(id);
  }
  unverified.value = next;
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error ? error.message : fallback;
}

async function invalidateSource(id: string | null): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ["skill-sources"] });
  if (id !== null) {
    await queryClient.invalidateQueries({ queryKey: ["skill-source-skills", id] });
  }
}

function invalidateSkills(): void {
  markSkillsMutated();
  void queryClient.invalidateQueries({ queryKey: ["skills-inventory"] });
}

class SyncTimeoutError extends Error {
  constructor() {
    super("sync timed out");
    this.name = "SyncTimeoutError";
  }
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SyncTimeoutError()), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function syncToast(result: SyncResult): string {
  if (!result.changed) {
    return t("settings.skillSources.syncUpToDate");
  }
  return result.state === "degraded"
    ? t("settings.skillSources.syncWarnings")
    : t(
        "settings.skillSources.syncDone",
        { count: result.skillCount, size: formatBytes(result.totalBytes) },
        result.skillCount,
      );
}

async function syncSource(value: SkillSourceView, force = false): Promise<void> {
  if (busy.value !== null) {
    return;
  }
  busy.value = `sync:${value.id}`;
  setSyncing(value.id, true);
  try {
    const response = await withTimeout(
      apiMutation<{ result: SyncResult }>(
        `/api/skill-sources/${encodeURIComponent(value.id)}/sync`,
        { json: force ? { force: true } : {} },
      ),
      Math.max(value.requestTimeoutMs, 1000) + 5000,
    );
    delete checkResults.value[value.id];
    markUnverified(value.id, false);
    if (response.result.changed) {
      invalidateSkills();
    }
    liveMessage.value = syncToast(response.result);
    toasts.push(liveMessage.value, "success");
    await invalidateSource(value.id);
  } catch (error) {
    if (error instanceof SyncTimeoutError) {
      await query.refetch().catch(() => undefined);
      await invalidateSource(value.id).catch(() => undefined);
      const message = t("settings.skillSources.syncTimeout");
      liveMessage.value = message;
      toasts.push(message, "error");
    } else {
      const message = failureMessage(error, t("settings.skillSources.syncError"));
      liveMessage.value = message;
      toasts.push(message, "error");
      await invalidateSource(value.id).catch(() => undefined);
    }
  } finally {
    setSyncing(value.id, false);
    busy.value = null;
  }
}

async function checkSource(value: SkillSourceView): Promise<void> {
  if (busy.value !== null) {
    return;
  }
  busy.value = `check:${value.id}`;
  try {
    const response = await apiMutation<{ result: CheckResult }>(
      `/api/skill-sources/${encodeURIComponent(value.id)}/check`,
      { json: {} },
    );
    checkResults.value = { ...checkResults.value, [value.id]: response.result };
    liveMessage.value = response.result.changed
      ? t("settings.skillSources.checkUpdateAvailable", { revision: response.result.revision })
      : t("settings.skillSources.checkUpToDate", { revision: response.result.revision });
    await invalidateSource(value.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.checkError")), "error");
  } finally {
    busy.value = null;
  }
}

async function pinSource(value: SkillSourceView): Promise<void> {
  if (busy.value !== null) {
    return;
  }
  const action = value.mode === "pinned" ? "unpin" : "pin";
  busy.value = `${action}:${value.id}`;
  try {
    await apiMutation(`/api/skill-sources/${encodeURIComponent(value.id)}/${action}`, {
      json: {},
    });
    const message =
      action === "pin" ? t("settings.skillSources.pinDone") : t("settings.skillSources.unpinDone");
    liveMessage.value = message;
    toasts.push(message, "success");
    await invalidateSource(value.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.pinError")), "error");
  } finally {
    busy.value = null;
  }
}

async function enableSource(value: SkillSourceView): Promise<void> {
  if (busy.value !== null) {
    return;
  }
  busy.value = `enable:${value.id}`;
  try {
    await apiMutation("/api/skill-sources", { json: { action: "enable", id: value.id } });
    liveMessage.value = t("settings.skillSources.enablePending");
    toasts.push(liveMessage.value, "success");
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.enableError")), "error");
    busy.value = null;
    return;
  }
  busy.value = null;
  await invalidateSource(value.id);
  await syncSource(value);
}

async function confirmDisable(): Promise<void> {
  const value = disableTarget.value;
  if (value === null || busy.value !== null) {
    return;
  }
  busy.value = `disable:${value.id}`;
  try {
    await apiMutation("/api/skill-sources", { json: { action: "disable", id: value.id } });
    disableTarget.value = null;
    liveMessage.value = t("settings.skillSources.disableDone");
    toasts.push(liveMessage.value, "success");
    await invalidateSource(value.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.disableError")), "error");
  } finally {
    busy.value = null;
  }
}

async function createSource(payload: SkillSourceDialogPayload): Promise<void> {
  if (busy.value !== null) {
    return;
  }
  busy.value = "create";
  let created: SkillSourceView | null = null;
  try {
    const response = await apiMutation<{ source: SkillSourceView }>("/api/skill-sources", {
      json: {
        action: "create",
        name: payload.name,
        slug: payload.slug,
        endpoint: payload.endpoint,
        config: { buckets: payload.buckets, allowInsecureHttp: payload.allowInsecureHttp },
        priority: payload.priority,
        syncIntervalSec: payload.syncIntervalSec,
        staleAfterSec: payload.staleAfterSec,
        requestTimeoutMs: payload.requestTimeoutMs,
        ...(payload.token === null ? {} : { token: payload.token }),
      },
    });
    created = response.source;
    editorOpen.value = false;
    toasts.push(t("settings.skillSources.createPending"), "success");
    await invalidateSource(created.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.createError")), "error");
  } finally {
    busy.value = null;
  }
  if (created !== null) {
    await syncSource(created);
  }
}

async function updateSource(payload: SkillSourceDialogPayload): Promise<void> {
  const value = editorTarget.value;
  if (value === null || busy.value !== null) {
    return;
  }
  busy.value = "edit";
  try {
    await apiMutation("/api/skill-sources", {
      json: {
        action: "update",
        id: value.id,
        name: payload.name,
        endpoint: payload.endpoint,
        config: { buckets: payload.buckets, allowInsecureHttp: payload.allowInsecureHttp },
        priority: payload.priority,
        syncIntervalSec: payload.syncIntervalSec,
        staleAfterSec: payload.staleAfterSec,
        requestTimeoutMs: payload.requestTimeoutMs,
      },
    });
    const endpointChanged = payload.endpoint !== value.endpoint;
    const bucketsChanged = payload.buckets.join(",") !== value.config.buckets.join(",");
    if (endpointChanged || bucketsChanged) {
      markUnverified(value.id, true);
    }
    editorOpen.value = false;
    toasts.push(t("settings.skillSources.updateDone"), "success");
    await invalidateSource(value.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.updateError")), "error");
  } finally {
    busy.value = null;
  }
}

async function submitToken(token: string): Promise<void> {
  const target = tokenTarget.value;
  if (target === null || busy.value !== null) {
    return;
  }
  busy.value = "token";
  try {
    if (target.mode === "replace") {
      await apiMutation(`/api/skill-sources/${encodeURIComponent(target.source.id)}/secret`, {
        json: { token },
      });
      toasts.push(t("settings.skillSources.tokenReplaced"), "success");
    } else {
      await apiMutation(`/api/skill-sources/${encodeURIComponent(target.source.id)}/secret/clear`, {
        json: {},
      });
      toasts.push(t("settings.skillSources.tokenCleared"), "success");
    }
    tokenTarget.value = null;
    await invalidateSource(target.source.id);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.tokenError")), "error");
  } finally {
    busy.value = null;
  }
}

async function confirmDelete(): Promise<void> {
  const value = deleteTarget.value;
  if (value === null || busy.value !== null) {
    return;
  }
  busy.value = "delete";
  try {
    await apiMutation(`/api/skill-sources/${encodeURIComponent(value.id)}/delete`, {
      json: { hard: true },
    });
    deleteTarget.value = null;
    if (drawerSource.value?.id === value.id) {
      drawerSource.value = null;
    }
    queryClient.removeQueries({ queryKey: ["skill-source-skills", value.id] });
    invalidateSkills();
    toasts.push(t("settings.skillSources.deleteDone"), "success");
    await invalidateSource(null);
  } catch (error) {
    toasts.push(failureMessage(error, t("settings.skillSources.deleteError")), "error");
  } finally {
    busy.value = null;
  }
}

async function confirmForceSync(): Promise<void> {
  const value = forceTarget.value;
  if (value === null || busy.value !== null) {
    return;
  }
  forceTarget.value = null;
  await syncSource(value, true);
}

function openEditor(value: SkillSourceView | null): void {
  editorTarget.value = value;
  editorOpen.value = true;
}

function openDrawer(value: SkillSourceView): void {
  drawerSource.value = value;
}

function onPrimary(value: SkillSourceView): void {
  const action = primaryAction(value);
  if (action.disabled || busy.value !== null) {
    return;
  }
  switch (action.kind) {
    case "enable":
      void enableSource(value);
      return;
    case "review":
      openDrawer(value);
      return;
    case "unpin":
      void pinSource(value);
      return;
    default:
      void syncSource(value);
  }
}

function onDrawerAction(action: SkillSourceAction, value: SkillSourceView): void {
  switch (action) {
    case "sync":
      void syncSource(value);
      return;
    case "check":
      void checkSource(value);
      return;
    case "pin":
    case "unpin":
      void pinSource(value);
      return;
    case "disable":
      disableTarget.value = value;
      return;
    case "enable":
      void enableSource(value);
      return;
    case "edit":
      openEditor(value);
      return;
    case "delete":
      deleteTarget.value = value;
      return;
    case "replace-token":
      tokenTarget.value = { source: value, mode: "replace" };
      return;
    case "clear-token":
      tokenTarget.value = { source: value, mode: "clear" };
      return;
  }
}

function checkedResult(value: SkillSourceView): CheckResult | undefined {
  return checkResults.value[value.id];
}

const disableDialog = ref<HTMLDialogElement | null>(null);
watch(disableTarget, (value) => {
  const dialog = disableDialog.value;
  if (dialog === null) {
    return;
  }
  if (value !== null && !dialog.open) {
    dialog.showModal();
  } else if (value === null && dialog.open) {
    dialog.close();
  }
});

const forceDialog = ref<HTMLDialogElement | null>(null);
watch(forceTarget, (value) => {
  const dialog = forceDialog.value;
  if (dialog === null) {
    return;
  }
  if (value !== null && !dialog.open) {
    dialog.showModal();
  } else if (value === null && dialog.open) {
    dialog.close();
  }
});
</script>

<template>
  <div class="skill-sources">
    <p class="sr-only" role="status" aria-live="polite">{{ liveMessage }}</p>

    <div
      class="skill-sources__toolbar"
      :class="{ 'skill-sources__toolbar--actions': !props.showIntro }"
    >
      <p v-if="props.showIntro" class="hint">{{ t("settings.skillSources.intro") }}</p>
      <button class="btn btn-primary btn-sm" type="button" @click="openEditor(null)">
        <AppIcon name="plus" />{{ t("settings.skillSources.addSource") }}
      </button>
    </div>

    <div v-if="loading" class="skeleton-stack skill-sources__skeleton" aria-hidden="true">
      <span class="skeleton skeleton--title"></span>
      <span class="skeleton"></span>
      <span class="skeleton skeleton--short"></span>
      <span class="skeleton"></span>
    </div>

    <div v-else-if="failed && sources.length === 0" class="error-state" role="alert">
      <span class="error-state__mark"><AppIcon name="alert-triangle" /></span>
      <div>
        <h3 class="error-state__title">{{ t("settings.skillSources.loadFailed") }}</h3>
        <p class="error-state__body">{{ failure }}</p>
        <button class="btn btn-secondary btn-sm" type="button" @click="query.refetch()">
          <AppIcon name="refresh" />{{ t("settings.skillSources.retry") }}
        </button>
      </div>
    </div>

    <template v-else>
      <div v-if="failed" class="error-state" role="alert">
        <span class="error-state__mark"><AppIcon name="alert-triangle" /></span>
        <div>
          <h3 class="error-state__title">{{ t("settings.skillSources.refreshFailed") }}</h3>
          <p class="error-state__body">{{ failure }}</p>
          <button class="btn btn-secondary btn-sm" type="button" @click="query.refetch()">
            <AppIcon name="refresh" />{{ t("settings.skillSources.retry") }}
          </button>
        </div>
      </div>

      <div v-if="sources.length === 0" class="empty-state">
        <div class="empty-state__icon"><AppIcon name="layers" /></div>
        <h3 class="empty-state__title">{{ t("settings.skillSources.empty") }}</h3>
        <p class="empty-state__body">{{ t("settings.skillSources.intro") }}</p>
        <button class="btn btn-primary btn-sm" type="button" @click="openEditor(null)">
          <AppIcon name="plus" />{{ t("settings.skillSources.addSource") }}
        </button>
      </div>

      <div v-else class="table-wrap card skill-sources__ledger">
        <table class="table table--stack skill-source-table">
          <thead>
            <tr>
              <th scope="col">{{ t("settings.skillSources.columnStatus") }}</th>
              <th scope="col">{{ t("settings.skillSources.columnSource") }}</th>
              <th scope="col">{{ t("settings.skillSources.columnSync") }}</th>
              <th scope="col">{{ t("settings.skillSources.columnRevision") }}</th>
              <th scope="col">{{ t("settings.skillSources.columnSkills") }}</th>
              <th scope="col">
                <span class="sr-only">{{ t("settings.skillSources.columnActions") }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="source in sources" :key="source.id" :data-skill-source="source.slug">
              <td :data-label="t('settings.skillSources.columnStatus')">
                <span class="skill-source-status">
                  <StatusPill :pill="statusPill(source)" />
                  <span v-if="source.stale" class="badge badge-warning">
                    <AppIcon name="hourglass" />{{ t("settings.skillSources.stale") }}
                  </span>
                  <span v-if="source.mode === 'pinned'" class="badge">
                    <AppIcon name="lock" />{{ t("settings.skillSources.pinned") }}
                  </span>
                  <span v-if="unverified.has(source.id)" class="badge badge-warning">
                    {{ t("settings.skillSources.unverified") }}
                  </span>
                </span>
              </td>
              <td class="table__primary" :data-label="t('settings.skillSources.columnSource')">
                <button
                  class="link-button skill-source-name"
                  type="button"
                  @click="openDrawer(source)"
                >
                  {{ source.name }}
                </button>
                <p class="mono small">{{ source.slug }}</p>
                <p class="mono small skill-source-host" :title="source.endpoint">
                  {{ middleTruncate(hostOf(source.endpoint)) }}
                </p>
                <p v-if="source.lastErrorMessage !== null" class="field-error skill-source-error">
                  <AppIcon name="alert-triangle" />{{ source.lastErrorMessage }}
                </p>
                <p
                  v-if="checkedResult(source) !== undefined"
                  class="hint skill-source-check"
                  role="status"
                >
                  <template v-if="checkedResult(source)?.changed">
                    {{ t("settings.skillSources.checkUpdateLabel") }}
                    ·
                    <span class="mono">{{ checkedResult(source)?.revision }}</span>
                    <button
                      class="btn btn-secondary btn-xs"
                      type="button"
                      :disabled="busy !== null"
                      @click="syncSource(source)"
                    >
                      {{ t("settings.skillSources.actionSyncNow") }}
                    </button>
                  </template>
                  <template v-else>
                    {{ t("settings.skillSources.checkUpToDateLabel") }}
                    ·
                    <span class="mono">{{ checkedResult(source)?.revision }}</span>
                  </template>
                </p>
              </td>
              <td :data-label="t('settings.skillSources.columnSync')">
                <span v-if="source.lastSuccessAt === null" class="hint">
                  {{ t("settings.skillSources.neverSynced") }}
                </span>
                <time
                  v-else
                  :datetime="source.lastSuccessAt"
                  :title="lastSuccessTitle(source.lastSuccessAt)"
                >
                  {{ timeAgo(source.lastSuccessAt) }}
                  · {{ absoluteTime(source.lastSuccessAt) }}
                </time>
                <span class="hint"> · {{ formatInterval(source.syncIntervalSec) }}</span>
              </td>
              <td :data-label="t('settings.skillSources.columnRevision')">
                <span class="cluster">
                  <span class="mono">{{ shortRevision(source.revision) }}</span>
                  <AppIcon v-if="source.mode === 'pinned'" name="lock" />
                </span>
              </td>
              <td :data-label="t('settings.skillSources.columnSkills')">
                <span class="mono"
                  >{{ source.skillCount }}
                  · {{ formatBytes(source.totalBytes) }}</span
                >
              </td>
              <td class="table__actions">
                <div class="skill-source-actions">
                  <button
                    class="btn btn-secondary btn-sm"
                    type="button"
                    :disabled="primaryAction(source).disabled || busy !== null"
                    @click="onPrimary(source)"
                  >
                    <AppIcon name="refresh" />{{ primaryAction(source).label }}
                  </button>
                  <button class="btn btn-ghost btn-sm" type="button" @click="openDrawer(source)">
                    {{ t("settings.skillSources.actionViewSkills") }}
                  </button>
                  <details class="disclosure skill-source-menu">
                    <summary class="btn btn-ghost btn-sm skill-source-menu__summary">
                      {{ t("settings.skillSources.columnActions")
                      }}<AppIcon name="chevron-down" class-name="disclosure__chevron" />
                    </summary>
                    <div class="skill-source-menu__panel">
                      <button
                        class="skill-source-menu__item"
                        type="button"
                        :disabled="busy !== null"
                        @click="checkSource(source)"
                      >
                        {{ t("settings.skillSources.actionCheckUpdates") }}
                      </button>
                      <button
                        v-if="source.activeSnapshotId !== null"
                        class="skill-source-menu__item"
                        type="button"
                        :disabled="busy !== null"
                        @click="pinSource(source)"
                      >
                        {{
                          source.mode === "pinned"
                            ? t("settings.skillSources.actionUnpin")
                            : t("settings.skillSources.actionPin")
                        }}
                      </button>
                      <button
                        class="skill-source-menu__item"
                        type="button"
                        :disabled="busy !== null"
                        @click="source.enabled ? (disableTarget = source) : enableSource(source)"
                      >
                        {{
                          source.enabled
                            ? t("settings.skillSources.actionDisable")
                            : t("settings.skillSources.actionEnable")
                        }}
                      </button>
                      <button
                        class="skill-source-menu__item"
                        type="button"
                        :disabled="busy !== null"
                        @click="openEditor(source)"
                      >
                        {{ t("settings.skillSources.actionEdit") }}
                      </button>
                      <button
                        v-if="source.lastErrorCode === 'deletion_guard'"
                        class="skill-source-menu__item"
                        type="button"
                        :disabled="busy !== null"
                        @click="forceTarget = source"
                      >
                        {{ t("settings.skillSources.actionForceSync") }}
                      </button>
                      <div class="skill-source-menu__rule"></div>
                      <button
                        class="skill-source-menu__item skill-source-menu__item--danger"
                        type="button"
                        :disabled="busy !== null"
                        @click="deleteTarget = source"
                      >
                        {{ t("settings.skillSources.actionDelete") }}
                      </button>
                    </div>
                  </details>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <SkillSourceDialog
      :open="editorOpen"
      :mode="editorTarget === null ? 'create' : 'edit'"
      :source="editorTarget"
      :busy="busy === 'create' || busy === 'edit'"
      @submit="editorTarget === null ? createSource($event) : updateSource($event)"
      @cancel="editorOpen = false"
    />

    <SkillSourceTokenDialog
      :open="tokenTarget !== null"
      :mode="tokenTarget?.mode ?? 'replace'"
      :source-name="tokenTarget?.source.name ?? ''"
      :busy="busy === 'token'"
      @submit="submitToken"
      @cancel="tokenTarget = null"
    />

    <SkillSourceDeleteDialog
      :open="deleteTarget !== null"
      :source="deleteTarget"
      :busy="busy === 'delete'"
      @confirm="confirmDelete"
      @cancel="deleteTarget = null"
    />

    <SkillSourceDrawer
      :open="drawerOpen"
      :source-id="drawerSource?.id ?? null"
      :fallback-source="drawerSource"
      :busy="busy !== null"
      :syncing="drawerSource !== null && localSyncing.has(drawerSource.id)"
      @close="drawerSource = null"
      @action="onDrawerAction"
    />

    <dialog
      ref="disableDialog"
      class="dialog"
      aria-labelledby="skill-source-disable-title"
      @cancel.prevent="disableTarget = null"
    >
      <div class="dialog__frame">
        <form class="dialog__form" @submit.prevent="confirmDisable">
          <div class="dialog__head">
            <h2 class="dialog__title" id="skill-source-disable-title">
              {{ t("settings.skillSources.disableTitle") }}
            </h2>
            <p v-if="disableTarget !== null" class="dialog__meta mono">{{ disableTarget.name }}</p>
          </div>
          <div class="dialog__body">
            <p>{{ t("settings.skillSources.disableBody") }}</p>
            <p v-if="disableTarget?.mode === 'pinned'" class="hint">
              {{ t("settings.skillSources.disablePinnedNote") }}
            </p>
          </div>
          <div class="dialog__foot">
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="busy !== null"
              @click="disableTarget = null"
            >
              {{ t("settings.skillSources.cancel") }}
            </button>
            <button class="btn btn-danger" type="submit" :disabled="busy !== null">
              {{ t("settings.skillSources.actionDisable") }}
            </button>
          </div>
        </form>
      </div>
    </dialog>

    <dialog
      ref="forceDialog"
      class="dialog"
      aria-labelledby="skill-source-force-title"
      @cancel.prevent="forceTarget = null"
    >
      <div class="dialog__frame">
        <form class="dialog__form" @submit.prevent="confirmForceSync">
          <div class="dialog__head">
            <h2 class="dialog__title" id="skill-source-force-title">
              {{ t("settings.skillSources.forceTitle") }}
            </h2>
            <p v-if="forceTarget !== null" class="dialog__meta mono">{{ forceTarget.name }}</p>
          </div>
          <div class="dialog__body">
            <p>{{ t("settings.skillSources.forceBody") }}</p>
          </div>
          <div class="dialog__foot">
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="busy !== null"
              @click="forceTarget = null"
            >
              {{ t("settings.skillSources.cancel") }}
            </button>
            <button class="btn btn-danger" type="submit" :disabled="busy !== null">
              {{ t("settings.skillSources.actionForceSync") }}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  </div>
</template>
