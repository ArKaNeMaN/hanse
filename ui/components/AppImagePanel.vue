<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiQuery } from "../api.js";
import type {
  AppImageHistoryRecord,
  AppImageHistoryView,
  AppImageLive,
  AppImageProps,
  AppImageState,
  AppImageWarningView,
} from "../app-types.js";
import type { AppImageAction } from "../composables/useAppImage.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { PillSpec } from "../status.js";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  image: AppImageProps;
  live?: AppImageLive | null;
  liveError?: string | null;
  logs?: string;
  logsError?: string | null;
  logsOpen?: boolean;
  busyAction?: AppImageAction | null;
  runtimeActive?: boolean;
  runtimeImageRef?: string | null;
  ideHref?: string;
}>();

const emit = defineEmits<{
  build: [];
  rollback: [];
  check: [];
  refresh: [];
  refreshLogs: [];
  "update:logsOpen": [value: boolean];
}>();

const { t } = useI18n({ useScope: "global" });

type DerivedState =
  | "default"
  | "current"
  | "restart_required"
  | "rebuild_required"
  | "building"
  | "build_error"
  | "not_ready"
  | "unknown";

interface ImageMeta {
  readonly label: string;
  readonly tone: string;
  readonly glyph: string;
  readonly hint: string;
  readonly action?: string;
}

const DERIVED_STATES = new Set<DerivedState>([
  "current",
  "restart_required",
  "rebuild_required",
  "building",
  "build_error",
  "not_ready",
  "unknown",
]);
const BUILD_STATES = new Set<DerivedState>([
  "building",
  "build_error",
  "not_ready",
  "rebuild_required",
]);
const RAW_STATE: Record<AppImageState, DerivedState> = {
  default: "unknown",
  missing: "not_ready",
  building: "building",
  ready: "current",
  stale: "rebuild_required",
  error: "build_error",
};

const CUSTOM_STATES: Record<DerivedState, ImageMeta> = {
  default: {
    label: t("app.image.stateLabels.default"),
    tone: "cancelled",
    glyph: "layers",
    hint: t("app.image.hints.default"),
  },
  current: {
    label: t("app.image.stateLabels.ready"),
    tone: "delivered",
    glyph: "check",
    action: t("app.image.actions.rebuild"),
    hint: t("app.image.hints.current"),
  },
  restart_required: {
    label: t("app.image.stateLabels.restart_required"),
    tone: "awaiting_approval",
    glyph: "refresh",
    action: t("app.image.actions.rebuild"),
    hint: t("app.image.hints.restartRequired"),
  },
  rebuild_required: {
    label: t("app.image.stateLabels.stale"),
    tone: "expired",
    glyph: "hourglass",
    action: t("app.image.actions.rebuild"),
    hint: t("app.image.hints.rebuildRequired"),
  },
  building: {
    label: t("app.image.stateLabels.building"),
    tone: "in_progress",
    glyph: "loader",
    action: t("app.image.actions.building"),
    hint: t("app.image.hints.building"),
  },
  build_error: {
    label: t("app.image.stateLabels.error"),
    tone: "failed",
    glyph: "alert-triangle",
    action: t("app.image.actions.retryBuild"),
    hint: t("app.image.hints.error"),
  },
  not_ready: {
    label: t("app.image.stateLabels.missing"),
    tone: "queued",
    glyph: "clock",
    action: t("app.image.actions.build"),
    hint: t("app.image.hints.missing"),
  },
  unknown: {
    label: t("app.image.stateLabels.unknown"),
    tone: "queued",
    glyph: "clock",
    action: t("app.image.actions.rebuild"),
    hint: t("app.image.hints.unknown"),
  },
};

const DEFAULT_STATES: Partial<Record<DerivedState, ImageMeta>> = {
  current: {
    label: t("app.image.defaultStateLabels.current"),
    tone: "delivered",
    glyph: "check",
    hint: t("app.image.hints.defaultCurrent"),
  },
  restart_required: {
    label: t("app.image.stateLabels.restart_required"),
    tone: "awaiting_approval",
    glyph: "refresh",
    hint: t("app.image.hints.defaultRestart"),
  },
  unknown: {
    label: t("app.image.stateLabels.unknown"),
    tone: "queued",
    glyph: "clock",
    hint: t("app.image.hints.defaultUnknown"),
  },
};

const BASE_KIND_LABELS: Record<string, string> = {
  default: t("app.image.baseKinds.default"),
  base: t("app.image.baseKinds.base"),
  explicit: t("app.image.baseKinds.explicit"),
  unknown: t("app.image.baseKinds.unknown"),
};

const configured = computed(() => props.image.configured);

function pick<T>(liveValue: T | undefined, fallback: T): T {
  return liveValue !== undefined ? liveValue : fallback;
}

const state = computed<DerivedState>(() => {
  const rawStatus = props.live?.status ?? props.image.status;
  if (props.live !== null && props.live !== undefined) {
    const liveState = props.live.state;
    if (typeof liveState === "string" && DERIVED_STATES.has(liveState as DerivedState)) {
      return liveState as DerivedState;
    }
    return RAW_STATE[rawStatus as AppImageState] ?? "unknown";
  }
  if (!configured.value) return "unknown";
  return RAW_STATE[rawStatus as AppImageState] ?? "unknown";
});

const meta = computed<ImageMeta>(() => {
  const current = state.value;
  if (!configured.value) {
    if (props.live === null || props.live === undefined) {
      return {
        label: props.image.label,
        tone: props.image.state,
        glyph: props.image.glyph,
        hint: props.image.hint,
      };
    }
    const safe = BUILD_STATES.has(current) ? "unknown" : current;
    return DEFAULT_STATES[safe] ?? DEFAULT_STATES.unknown ?? CUSTOM_STATES.unknown;
  }
  return CUSTOM_STATES[current] ?? CUSTOM_STATES.unknown;
});

const status = computed(() =>
  configured.value ? pick(props.live?.status, props.image.status) : "default",
);
const imageRef = computed(() =>
  configured.value ? pick(props.live?.imageRef, props.image.ref) : null,
);
const hash = computed(() => pick(props.live?.hash, props.image.hash));
const builtAt = computed(() => pick(props.live?.builtAt, props.image.builtAt));
const baseKind = computed(() => pick(props.live?.baseKind, props.image.base.kind));
const baseRef = computed(() => pick(props.live?.baseRef, props.image.base.ref));
const baseDigest = computed(() => {
  const stored = pick(props.live?.baseDigest, props.image.base.digest);
  const current = props.live?.currentBaseDigest ?? null;
  return stored !== null && current !== null && stored !== current
    ? `${stored} → ${current}`
    : (stored ?? current);
});
const blocked = computed(() => props.image.blocked === true);
const usable = computed(() =>
  props.live !== null && props.live !== undefined && props.live.usableImageRef !== undefined
    ? props.live.usableImageRef !== null
    : props.image.usable,
);
const drift = computed(() => {
  if (props.live === null || props.live === undefined) return props.image.drift;
  return (
    pick(props.live.baseDrift, false) === true ||
    pick(props.live.hashDrift, false) === true ||
    state.value === "rebuild_required"
  );
});
const imageError = computed(() =>
  configured.value ? pick(props.live?.error, props.image.error) : null,
);
const rollbackAvailable = computed(() =>
  props.live !== null && props.live !== undefined && props.live.previousImageRef !== undefined
    ? props.live.previousImageRef !== null
    : props.image.rollback.available,
);
const rollbackRef = computed(() => pick(props.live?.previousImageRef, props.image.rollback.ref));
const runtimeActive = computed(() => props.runtimeActive === true || props.image.rollback.restart);
const isBuilding = computed(() => state.value === "building");
const busy = computed(() => props.busyAction ?? null);
const buildLabel = computed(() => {
  if (busy.value === "build" && !isBuilding.value) return t("app.image.actions.startingBuild");
  return meta.value.action ?? t("app.image.actions.rebuild");
});
const buildDisabled = computed(
  () => !configured.value || blocked.value || isBuilding.value || busy.value !== null,
);
const checkDisabled = computed(() => blocked.value || busy.value !== null);
const restartNotice = computed(
  () =>
    runtimeActive.value &&
    imageRef.value !== null &&
    props.runtimeImageRef !== null &&
    props.runtimeImageRef !== undefined &&
    props.runtimeImageRef.length > 0 &&
    props.runtimeImageRef !== imageRef.value,
);

const mode = computed<"none" | "dockerfile" | "packages">(
  () => props.live?.mode ?? props.image.mode ?? (configured.value ? "dockerfile" : "none"),
);
const modeLabel = computed(() =>
  mode.value === "packages"
    ? t("app.image.modes.packages")
    : mode.value === "dockerfile"
      ? t("app.image.modes.dockerfile")
      : t("app.image.modes.default"),
);
const warnings = computed<readonly AppImageWarningView[]>(
  () => props.live?.warnings ?? props.image.warnings ?? [],
);
const packages = computed(() => props.live?.packages ?? props.image.packages ?? null);
const lock = computed(() => props.live?.lock ?? props.image.lock ?? null);
const artifact = computed(() => props.live?.artifact ?? props.image.artifact ?? null);
const pendingLock = computed(() => props.live?.pendingLock ?? props.image.pendingLock ?? null);
const driftReasons = computed<readonly string[]>(
  () => props.live?.driftReasons ?? props.image.driftReasons ?? [],
);
const stages = computed(() => props.live?.stages ?? props.image.stages ?? []);

const pill = computed<PillSpec>(() => ({
  variant: "status",
  dataState: meta.value.tone,
  icon: meta.value.glyph,
  label: meta.value.label,
}));

const refLabel = computed(() =>
  configured.value
    ? (imageRef.value ?? t("app.image.ref.notBuilt"))
    : t("app.image.ref.defaultAgent"),
);

interface LockGroupRow {
  readonly manager: string;
  readonly name: string;
  readonly requested: string;
  readonly locked: string;
  readonly source: string;
  readonly sourceKind: "registry" | "git";
}

interface LockGroup {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly LockGroupRow[];
}

function groupLabel(manager: string, sourceKind: "registry" | "git"): string {
  return `${manager} · ${sourceKind === "git" ? "git" : "registry"}`;
}

const lockGroups = computed<readonly LockGroup[]>(() => {
  const entries = lock.value?.summary?.entries ?? [];
  const grouped = new Map<string, LockGroupRow[]>();
  const add = (row: LockGroupRow) => {
    const key = groupLabel(row.manager, row.sourceKind);
    const rows = grouped.get(key) ?? [];
    rows.push(row);
    grouped.set(key, rows);
  };
  if (entries.length > 0) {
    for (const entry of entries) {
      add({
        manager: entry.manager,
        name: entry.name,
        requested: entry.requested,
        locked:
          entry.version !== null
            ? `${entry.version}${entry.commit ? ` · ${entry.commit}` : ""}`
            : (entry.commit ?? "—"),
        source:
          entry.source === "git"
            ? `git${entry.subdirectory ? ` · ${entry.subdirectory}` : ""}`
            : "registry",
        sourceKind: entry.source,
      });
    }
  } else if (packages.value !== null && packages.value !== undefined) {
    for (const [manager, items] of [
      ["npm", packages.value.npm ?? []],
      ["pip", packages.value.pip ?? []],
    ] as const) {
      for (const requested of items) {
        const sourceKind = requested.includes("git+https://") ? "git" : "registry";
        const name = requested.split("@")[0]?.replace(/^@([^/]+)\/.*/, "@$1") ?? requested;
        add({
          manager,
          name,
          requested,
          locked: t("app.image.packageLock.notResolved"),
          source: sourceKind === "git" ? "git" : "registry",
          sourceKind,
        });
      }
    }
  }
  return [...grouped.entries()].map(([key, rows]) => ({ key, label: key.toUpperCase(), rows }));
});

const historyDialog = ref<HTMLDialogElement | null>(null);
const logDialog = ref<HTMLDialogElement | null>(null);
const rollbackDialog = ref<HTMLDialogElement | null>(null);
const detailsDialog = ref<HTMLDialogElement | null>(null);
const detailsOpen = ref(false);
const dockerfileText = computed(() => props.image.dockerfile ?? null);
const dockerfileTruncated = computed(() => props.image.dockerfileTruncated === true);
const liveLoaded = computed(() => props.live !== undefined && props.live !== null);
const packageDataAvailable = computed(
  () =>
    lock.value !== null ||
    lockGroups.value.length > 0 ||
    packages.value !== null ||
    liveLoaded.value,
);
const packageDetailsStatus = computed<"default" | "loading" | "error" | "ready">(() => {
  if (!configured.value) return "default";
  if (liveLoaded.value) return "ready";
  if ((props.liveError ?? null) !== null) return "error";
  if (props.live === undefined) return "loading";
  return "loading";
});
const dockerfileStatus = computed<"packages" | "loading" | "ready" | "empty" | "unavailable">(
  () => {
    if (mode.value === "packages") return "packages";
    if (props.live === undefined && dockerfileText.value === null) return "loading";
    if (dockerfileText.value === null) return "unavailable";
    return dockerfileText.value.length === 0 ? "empty" : "ready";
  },
);
const history = ref<AppImageHistoryView | null>(null);
const historyLoading = ref(false);
const historyError = ref<string | null>(null);
const logTitle = ref(t("app.image.log.title"));
const logSubtitle = ref("");
const logFacts = ref<string[]>([]);
const logContent = ref("");
const logLoading = ref(false);
const logError = ref<string | null>(null);
const liveLogOpen = ref(false);

function showDialog(dialog: HTMLDialogElement | null): void {
  if (dialog !== null && !dialog.open) dialog.showModal();
}

function closeDialog(dialog: HTMLDialogElement | null): void {
  if (dialog?.open) dialog.close();
}

function openDetails(): void {
  detailsOpen.value = true;
  showDialog(detailsDialog.value);
}

function closeDetails(): void {
  detailsOpen.value = false;
  closeDialog(detailsDialog.value);
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message.length > 0
      ? error.message
      : fallback
    : fallback;
}

async function refreshHistory(): Promise<void> {
  const href = props.image.hrefs.history ?? "";
  if (href.length === 0) {
    history.value = null;
    historyError.value = t("app.image.errors.historyUnavailable");
    return;
  }
  historyLoading.value = true;
  try {
    history.value = await apiQuery<AppImageHistoryView>(href);
    historyError.value = null;
  } catch (error) {
    historyError.value = errorText(error, t("app.image.errors.loadHistory"));
  } finally {
    historyLoading.value = false;
  }
}

function openHistory(): void {
  showDialog(historyDialog.value);
  void refreshHistory();
}

function historyLogUrl(recordId: string): string {
  const base = props.image.hrefs.history ?? "";
  if (base.length === 0) return "";
  const queryStart = base.indexOf("?");
  const pathPart = queryStart < 0 ? base : base.slice(0, queryStart);
  const queryPart = queryStart < 0 ? "" : base.slice(queryStart);
  return `${pathPart}/${encodeURIComponent(recordId)}/log${queryPart}`;
}

async function openRecordLog(record: AppImageHistoryRecord): Promise<void> {
  liveLogOpen.value = false;
  logTitle.value = t("app.image.log.title");
  logSubtitle.value = [
    record.trigger,
    record.reason ?? "",
    record.startedAt ? timeAgo(record.startedAt) : "",
    record.runnerBuildId
      ? t("app.image.log.buildId", { id: record.runnerBuildId })
      : t("app.image.log.reused"),
  ]
    .filter((entry) => entry.length > 0)
    .join(" · ");
  logFacts.value = [
    t("app.image.log.factResult", { value: record.result ?? record.status }),
    t("app.image.log.factArtifact", { value: record.imageRef ?? "—" }),
    t("app.image.log.factLock", { value: record.lockDigest ?? "—" }),
    t("app.image.log.factBase", { value: record.baseDigest ?? "—" }),
  ];
  logContent.value = "";
  logError.value = null;
  showDialog(logDialog.value);
  const url = historyLogUrl(record.id);
  if (url.length === 0) {
    logError.value = t("app.image.errors.logUnavailable");
    return;
  }
  logLoading.value = true;
  try {
    const result = await apiQuery<{ log?: string }>(url);
    logContent.value = typeof result.log === "string" ? result.log : "";
  } catch (error) {
    logError.value = errorText(error, t("app.image.errors.loadLog"));
  } finally {
    logLoading.value = false;
  }
}

function openLiveLog(): void {
  liveLogOpen.value = true;
  logTitle.value = t("app.image.log.title");
  logSubtitle.value = props.live?.buildId
    ? t("app.image.log.liveSubtitleWithBuild", { ref: refLabel.value, id: props.live.buildId })
    : refLabel.value;
  logFacts.value = [
    t("app.image.log.factState", { value: meta.value.label }),
    t("app.image.log.factArtifact", { value: imageRef.value ?? "—" }),
    t("app.image.log.factLock", { value: lock.value?.digest ?? "—" }),
    t("app.image.log.factBase", { value: baseDigest.value ?? "—" }),
  ];
  logContent.value = props.logs ?? "";
  logError.value = props.logsError ?? null;
  logLoading.value = false;
  showDialog(logDialog.value);
  emit("refreshLogs");
}

function openRollbackFromHistory(): void {
  closeDialog(historyDialog.value);
  showDialog(rollbackDialog.value);
}

function confirmRollback(): void {
  closeDialog(rollbackDialog.value);
  emit("rollback");
}

function retryBuild(): void {
  closeDialog(historyDialog.value);
  emit("build");
}

function onDialogBackdrop(event: MouseEvent): void {
  const target = event.currentTarget as HTMLDialogElement | null;
  if (target !== null && event.target === target) target.close();
}

function statusTone(record: AppImageHistoryRecord): string {
  if (record.status === "ready") return "delivered";
  if (record.status === "failed") return "failed";
  if (record.status === "cancelled") return "cancelled";
  return "in_progress";
}

function displayRecordState(record: AppImageHistoryRecord): string {
  if (record.status === "ready" && record.result === "reused" && record.reason === "coalesced") {
    return t("app.image.history.states.coalesced");
  }
  if (record.status === "ready") return t("app.image.history.states.ready");
  if (record.status === "failed") return t("app.image.history.states.failed");
  if (record.status === "cancelled") return t("app.image.history.states.cancelled");
  return t("app.image.history.states.building");
}

function stageLabel(id: string): string {
  if (id === "inputs") return t("app.image.stages.inputs");
  if (id === "resolve") return t("app.image.stages.resolve");
  if (id === "build") return t("app.image.stages.build");
  if (id === "validate") return t("app.image.stages.validate");
  if (id === "apply") return t("app.image.stages.apply");
  return id;
}

function driftReasonLabel(reason: string): string {
  if (reason === "manifest") return t("app.image.driftReasons.manifest");
  if (reason === "dockerfile") return t("app.image.driftReasons.dockerfile");
  return reason;
}

function canRollbackRecord(record: AppImageHistoryRecord): boolean {
  return (
    rollbackAvailable.value &&
    record.status === "ready" &&
    record.result !== "failed" &&
    record.imageRef !== null &&
    record.imageRef !== imageRef.value
  );
}

function emitRefresh(): void {
  emit("refresh");
}

watch(
  () => [props.logs, props.logsError] as const,
  ([logs, logsError]) => {
    if (!liveLogOpen.value || logDialog.value?.open !== true) return;
    logContent.value = logs ?? "";
    logError.value = logsError ?? null;
  },
);

watch(
  isBuilding,
  (value) => {
    if (value) emit("update:logsOpen", true);
  },
  { flush: "post" },
);

onMounted(() => {
  if (isBuilding.value) emit("update:logsOpen", true);
});
</script>

<template>
  <section
    class="card image-panel"
    id="image-panel"
    :data-status="status"
    aria-labelledby="image-title"
  >
    <div class="card__head">
      <div class="cluster">
        <h2 class="card__title" id="image-title">{{ t("app.image.title") }}</h2>
        <StatusPill id="image-status" :pill="pill" />
        <span class="badge badge--mono" id="image-mode">{{ modeLabel }}</span>
      </div>
      <div class="cluster">
        <button
          v-if="configured"
          class="btn btn-ghost btn-sm"
          id="image-details-button"
          type="button"
          :disabled="blocked"
          @click="openDetails"
        >
          <AppIcon name="code" />
          <span class="btn__label">{{ t("app.image.buttons.details") }}</span>
        </button>
        <button
          v-if="configured"
          class="btn btn-secondary btn-sm"
          id="image-history-button"
          type="button"
          :disabled="blocked"
          @click="openHistory"
        >
          <AppIcon name="clock" />
          <span class="btn__label">{{ t("app.image.buttons.history") }}</span>
        </button>
        <button
          v-if="configured"
          class="btn btn-ghost btn-sm"
          id="image-full-log"
          type="button"
          :disabled="blocked"
          @click="openLiveLog"
        >
          <AppIcon name="terminal" />
          <span class="btn__label">{{ t("app.image.buttons.fullLog") }}</span>
        </button>
        <button
          v-if="configured"
          class="btn btn-ghost btn-icon btn-sm"
          id="image-refresh"
          type="button"
          :aria-label="t('app.image.buttons.refreshStatus')"
          :title="t('app.image.buttons.refreshStatus')"
          :disabled="busy !== null"
          @click="emitRefresh"
        >
          <AppIcon name="refresh" />
        </button>
      </div>
    </div>

    <div class="card__body stack--tight">
      <p class="sr-only" id="image-live" role="status" aria-live="polite" aria-atomic="true">
        {{ meta.label }}. {{ imageError ?? meta.hint }}
      </p>

      <ul v-if="warnings.length > 0" class="image-warnings" id="image-warnings">
        <li v-for="warning in warnings" :key="warning.code + warning.message" class="image-warning">
          <AppIcon name="alert-triangle" />
          <span>{{ warning.message }}</span>
        </li>
      </ul>

      <template v-if="!configured">
        <div class="image-default">
          <div class="image-default__copy">
            <p class="mono" id="image-ref">{{ t("app.image.ref.defaultAgent") }}</p>
            <p class="small" id="image-hint">{{ meta.hint }}</p>
            <i18n-t keypath="app.image.default.declare" tag="p" class="small">
              <template #packages><code>{{ t("app.image.default.packagesCode") }}</code></template>
              <template #path><code>{{ t("app.image.default.hansePath") }}</code></template>
            </i18n-t>
          </div>
          <div class="cluster" id="image-default-actions">
            <button
              class="btn btn-secondary btn-sm"
              id="image-check"
              type="button"
              :disabled="checkDisabled"
              :aria-busy="busy === 'check' ? 'true' : undefined"
              @click="emit('check')"
            >
              <AppIcon name="refresh" />
              <span class="btn__label">{{
                busy === "check"
                  ? t("app.image.actions.checking")
                  : t("app.image.actions.checkForChanges")
              }}</span>
            </button>
            <a
              v-if="ideHref !== undefined && ideHref.length > 0"
              class="btn btn-ghost btn-sm"
              :href="ideHref"
              target="_blank"
              rel="noreferrer"
            >
              <AppIcon name="external" />{{ t("app.image.links.openFolder") }}
            </a>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="image-sheet">
          <section class="image-summary">
            <div class="image-summary__head">
              <div>
                <span class="overline">{{ t("app.image.overlines.artifact") }}</span>
                <p class="mono image-summary__ref" id="image-ref">{{ refLabel }}</p>
              </div>
              <span v-if="artifact !== null" class="badge badge--mono" id="image-shared">
                {{ t("app.image.sharedBadge", { count: artifact.sharedBy }) }}
              </span>
            </div>
            <p class="small" id="image-hint">{{ meta.hint }}</p>
            <p v-if="restartNotice" class="small" id="image-notice">
              {{ t("app.image.restartNotice") }}
            </p>
            <p v-if="imageError !== null" class="field-error" id="image-error" role="alert">
              {{ imageError }}
            </p>
            <p v-if="blocked" class="hint" id="image-blocked-reason">
              {{ t("app.image.blockedHint") }}
            </p>
            <p v-if="liveError !== null && liveError !== undefined" class="hint">{{ liveError }}</p>

            <dl class="image-facts">
              <div>
                <dt>{{ t("app.image.facts.artifactKey") }}</dt>
                <dd class="mono">{{ artifact?.key ?? "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("app.image.facts.base") }}</dt>
                <dd>
                  {{
                    baseKind === null
                      ? t("app.image.baseKinds.unknown")
                      : (BASE_KIND_LABELS[baseKind] ?? t("app.image.baseKinds.unknown"))
                  }}
                </dd>
              </div>
              <div>
                <dt>{{ t("app.image.facts.baseDigest") }}</dt>
                <dd class="mono">{{ baseDigest ?? "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("app.image.facts.lock") }}</dt>
                <dd class="mono">{{ lock?.digest ?? "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("app.image.facts.built") }}</dt>
                <dd>
                  <time v-if="builtAt !== null" :datetime="builtAt" :title="absoluteTime(builtAt)">
                    {{ absoluteTime(builtAt) }}
                  </time>
                  <span v-else>{{ t("app.image.facts.never") }}</span>
                </dd>
              </div>
            </dl>

            <div v-if="driftReasons.length > 0" class="cluster" id="image-drift-reasons">
              <span v-for="reason in driftReasons" :key="reason" class="badge badge-warning">
                {{ driftReasonLabel(reason) }}
              </span>
            </div>

            <div class="cluster image-actions">
              <button
                class="btn btn-secondary btn-sm"
                id="image-build"
                type="button"
                :data-action-label="buildLabel"
                :disabled="buildDisabled"
                :aria-busy="busy === 'build' || isBuilding ? 'true' : undefined"
                @click="emit('build')"
              >
                <AppIcon name="layers" /><span class="btn__label">{{ buildLabel }}</span>
              </button>
              <button
                class="btn btn-ghost btn-sm"
                id="image-check"
                type="button"
                :disabled="checkDisabled"
                :aria-busy="busy === 'check' ? 'true' : undefined"
                @click="emit('check')"
              >
                <AppIcon name="refresh" />
                <span class="btn__label">{{
                  busy === "check" ? t("app.image.actions.checking") : t("app.image.actions.check")
                }}</span>
              </button>
              <span v-if="drift" class="badge badge--mono">{{ t("app.image.badges.drift") }}</span>
              <span class="badge badge--mono">{{
                usable ? t("app.image.badges.usable") : t("app.image.badges.noUsable")
              }}</span>
              <span v-if="blocked" class="badge">{{ t("app.image.badges.blocked") }}</span>
              <span class="badge badge--mono">{{
                rollbackAvailable
                  ? t("app.image.badges.rollbackAvailable")
                  : t("app.image.badges.noRollback")
              }}</span>
            </div>
          </section>

          <section class="image-sheet__main">
            <div class="image-sheet__head">
              <span class="overline">{{ t("app.image.sheet.overline") }}</span>
              <span v-if="pendingLock !== null" class="badge badge-warning">
                {{
                  t("app.image.sheet.updateAvailable", {
                    digest: pendingLock.digest.slice(0, 8),
                  })
                }}
              </span>
            </div>
            <ol v-if="stages.length > 0" class="image-stages" id="image-stages">
              <li
                v-for="stage in stages"
                :key="stage.id"
                class="image-stage"
                :data-stage="stage.id"
                :data-state="stage.state"
              >
                <span class="image-stage__mark" :class="`image-stage__mark--${stage.state}`">
                  <AppIcon
                    :name="
                      stage.state === 'done'
                        ? 'check'
                        : stage.state === 'failed'
                          ? 'alert-triangle'
                          : 'clock'
                    "
                  />
                </span>
                <span class="image-stage__body">
                  <strong>{{ stageLabel(stage.id) }}</strong>
                  <span class="small">{{ stage.detail }}</span>
                </span>
              </li>
            </ol>
            <p v-else class="small" id="image-sheet-hint">
              {{ pendingLock !== null ? t("app.image.sheet.pendingLockHint") : meta.hint }}
            </p>
            <details class="disclosure" id="image-details">
              <summary>
                {{ t("app.image.details.title")
                }}<AppIcon name="chevron-down" class-name="disclosure__chevron" />
              </summary>
              <div class="stack--tight">
                <div class="summary-row">
                  <span class="overline">{{ t("app.image.facts.hash") }}</span>
                  <span class="mono">{{ hash ?? "—" }}</span>
                </div>
                <div class="summary-row">
                  <span class="overline">{{ t("app.image.facts.baseRef") }}</span>
                  <span class="mono">{{ baseRef ?? "—" }}</span>
                </div>
                <div class="summary-row">
                  <span class="overline">{{ t("app.image.facts.pendingLock") }}</span>
                  <span class="mono">{{ pendingLock?.digest ?? "—" }}</span>
                </div>
                <div class="summary-row">
                  <span class="overline">{{ t("app.image.facts.previousImage") }}</span>
                  <span class="mono">{{ rollbackRef ?? "—" }}</span>
                </div>
              </div>
            </details>
          </section>
        </div>

        <section v-if="mode === 'packages'" class="image-lock" id="image-lock">
          <div class="image-lock__head">
            <div class="cluster">
              <span class="overline">{{ t("app.image.packageLock.title") }}</span>
              <span v-if="lock !== null" class="badge badge--mono">{{
                t("app.image.packageLock.lockBadge", { digest: lock.digest.slice(0, 8) })
              }}</span>
              <span v-if="lock?.summary" class="badge">
                {{
                  t("app.image.packageLock.summary", {
                    direct: lock.summary.direct,
                    transitive: lock.summary.transitive,
                  })
                }}
              </span>
            </div>
            <span v-if="packages !== null && packages !== undefined" class="badge badge--mono">
              {{
                t("app.image.packageLock.requested", {
                  count: (packages.npm?.length ?? 0) + (packages.pip?.length ?? 0),
                })
              }}
            </span>
          </div>
          <div v-if="lockGroups.length > 0" class="image-lock__table-wrap">
            <table class="table image-lock__table">
              <thead>
                <tr>
                  <th>{{ t("app.image.packageLock.colPackage") }}</th>
                  <th>{{ t("app.image.packageLock.colRequested") }}</th>
                  <th>{{ t("app.image.packageLock.colLocked") }}</th>
                  <th>{{ t("app.image.packageLock.colSource") }}</th>
                </tr>
              </thead>
              <tbody v-for="group in lockGroups" :key="group.key">
                <tr class="image-lock__group">
                  <td colspan="4">{{ group.label }} · {{ group.rows.length }}</td>
                </tr>
                <tr v-for="row in group.rows" :key="row.manager + row.name + row.requested">
                  <td class="mono">
                    {{ row.name }}<span class="small"> · {{ row.manager }}</span>
                  </td>
                  <td class="mono">{{ row.requested }}</td>
                  <td class="mono">{{ row.locked }}</td>
                  <td class="mono">{{ row.source }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="small">{{ t("app.image.packageLock.empty") }}</p>
        </section>
      </template>
    </div>

    <dialog
      ref="historyDialog"
      class="dialog dialog--wide"
      id="image-history-dialog"
      aria-labelledby="image-history-title"
      @cancel.prevent="closeDialog(historyDialog)"
      @keydown.esc="closeDialog(historyDialog)"
      @click="onDialogBackdrop"
    >
      <div class="dialog__frame image-dialog">
        <div class="dialog__head">
          <div>
            <h2 class="dialog__title" id="image-history-title">
              {{ t("app.image.history.title") }}
            </h2>
            <p class="dialog__meta">
              {{ t("app.image.history.meta") }}
            </p>
          </div>
          <button
            class="dialog-close"
            type="button"
            :aria-label="t('common.close')"
            @click="closeDialog(historyDialog)"
          >
            {{ t("common.close") }}
          </button>
        </div>
        <div class="dialog__body image-dialog__body">
          <p v-if="historyError !== null" class="field-error" role="alert">{{ historyError }}</p>
          <p v-else-if="historyLoading && history === null" class="small">
            {{ t("app.image.history.loading") }}
          </p>
          <p v-else-if="history !== null && history.records.length === 0" class="small">
            {{ t("app.image.history.empty") }}
          </p>
          <ul v-else-if="history !== null" class="image-history">
            <li v-for="record in history.records" :key="record.id" class="image-history__row">
              <div class="image-history__head">
                <span class="status" :data-state="statusTone(record)">
                  {{ displayRecordState(record) }}
                </span>
                <span class="small">{{ timeAgo(record.startedAt) }}</span>
                <span class="badge badge--mono">{{ record.mode }}</span>
                <span class="small image-history__reason">
                  {{ record.trigger
                  }}<template v-if="record.reason"> · {{ record.reason }}</template>
                </span>
              </div>
              <p class="small">
                {{ record.imageRef ?? t("app.image.history.noImage") }}
                <template v-if="record.lockDigest">
                  ·
                  {{
                    t("app.image.packageLock.lockBadge", { digest: record.lockDigest.slice(0, 8) })
                  }}</template
                >
                <template v-if="record.baseDigest">
                  ·
                  {{
                    t("app.image.history.baseBadge", { digest: record.baseDigest.slice(0, 16) })
                  }}</template
                >
              </p>
              <p v-if="record.error !== null" class="field-error">{{ record.error }}</p>
              <div class="cluster">
                <button class="btn btn-ghost btn-sm" type="button" @click="openRecordLog(record)">
                  <AppIcon name="terminal" />{{ t("app.image.actions.viewLog") }}
                </button>
                <button
                  v-if="canRollbackRecord(record)"
                  class="btn btn-secondary btn-sm"
                  type="button"
                  @click="openRollbackFromHistory"
                >
                  <AppIcon name="refresh" />{{ t("app.image.actions.rollBackToBuild") }}
                </button>
                <button
                  v-if="record.status === 'failed'"
                  class="btn btn-secondary btn-sm"
                  type="button"
                  @click="retryBuild"
                >
                  {{ t("app.image.actions.retryBuild") }}
                </button>
              </div>
            </li>
          </ul>
        </div>
        <div class="dialog__foot">
          <span class="small">{{ t("app.image.history.footNote") }}</span>
          <button class="btn btn-ghost btn-sm" type="button" @click="closeDialog(historyDialog)">
            {{ t("common.close") }}
          </button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="logDialog"
      class="dialog dialog--wide"
      id="image-log-dialog"
      aria-labelledby="image-log-title"
      @cancel.prevent="closeDialog(logDialog)"
      @keydown.esc="closeDialog(logDialog)"
      @click="onDialogBackdrop"
    >
      <div class="dialog__frame image-dialog">
        <div class="dialog__head">
          <div>
            <h2 class="dialog__title" id="image-log-title">{{ logTitle }}</h2>
            <p class="dialog__meta">{{ logSubtitle }}</p>
          </div>
          <button
            class="dialog-close"
            type="button"
            :aria-label="t('common.close')"
            @click="closeDialog(logDialog)"
          >
            {{ t("common.close") }}
          </button>
        </div>
        <div class="dialog__body image-dialog__body">
          <ul class="image-log-facts">
            <li v-for="fact in logFacts" :key="fact" class="badge badge--mono">{{ fact }}</li>
          </ul>
          <p v-if="logError !== null" class="field-error" role="alert">{{ logError }}</p>
          <p v-else-if="logLoading" class="small">{{ t("app.image.log.loading") }}</p>
          <pre
            v-else
            class="image-logs"
            id="image-log-dialog-content"
          >{{ logContent || t("app.image.log.empty") }}</pre>
        </div>
        <div class="dialog__foot">
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            @click="
              closeDialog(logDialog);
              openHistory();
            "
          >
            {{ t("app.image.buttons.history") }}
          </button>
          <button class="btn btn-secondary btn-sm" type="button" @click="closeDialog(logDialog)">
            {{ t("common.close") }}
          </button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="rollbackDialog"
      class="dialog"
      id="image-rollback-dialog"
      aria-labelledby="image-rollback-title"
      @cancel.prevent="closeDialog(rollbackDialog)"
      @keydown.esc="closeDialog(rollbackDialog)"
      @click="onDialogBackdrop"
    >
      <div class="dialog__frame">
        <div class="dialog__head">
          <h2 class="dialog__title" id="image-rollback-title">
            {{ t("app.image.rollback.title") }}
          </h2>
        </div>
        <div class="dialog__body stack--tight">
          <p class="small">
            {{
              rollbackRef
                ? t("app.image.rollback.bodyWithRef", { ref: rollbackRef })
                : t("app.image.rollback.body")
            }}
          </p>
          <p v-if="runtimeActive && rollbackAvailable" class="small">
            {{ t("app.image.rollback.restartNote") }}
          </p>
        </div>
        <div class="dialog__foot">
          <button class="btn btn-ghost btn-sm" type="button" @click="closeDialog(rollbackDialog)">
            {{ t("common.cancel") }}
          </button>
          <button
            class="btn btn-primary btn-sm"
            id="image-rollback-confirm"
            type="button"
            @click="confirmRollback"
          >
            <AppIcon name="refresh" />
            <span class="btn__label">{{
              runtimeActive
                ? t("app.image.actions.rollBackRestart")
                : t("app.image.actions.rollBack")
            }}</span>
          </button>
        </div>
      </div>
    </dialog>

    <dialog
      ref="detailsDialog"
      class="dialog dialog--wide"
      id="image-details-dialog"
      aria-labelledby="image-details-title"
      @cancel.prevent="closeDetails"
      @keydown.esc="closeDetails"
      @click="(event) => event.target === detailsDialog && closeDetails()"
    >
      <div class="dialog__frame image-dialog">
        <div class="dialog__head">
          <div>
            <h2 class="dialog__title" id="image-details-title">
              {{ t("app.image.details.title") }}
            </h2>
            <p class="dialog__meta">{{ refLabel }} · {{ modeLabel }}</p>
          </div>
          <button
            class="dialog-close"
            type="button"
            :aria-label="t('common.close')"
            @click="closeDetails"
          >
            {{ t("common.close") }}
          </button>
        </div>
        <div class="dialog__body image-dialog__body">
          <dl class="image-facts">
            <div>
              <dt>{{ t("app.image.facts.hash") }}</dt>
              <dd class="mono">{{ hash ?? "—" }}</dd>
            </div>
            <div>
              <dt>{{ t("app.image.facts.base") }}</dt>
              <dd>
                {{
                  baseKind === null
                    ? t("app.image.baseKinds.unknown")
                    : (BASE_KIND_LABELS[baseKind] ?? t("app.image.baseKinds.unknown"))
                }}
              </dd>
            </div>
            <div>
              <dt>{{ t("app.image.facts.baseDigest") }}</dt>
              <dd class="mono">{{ baseDigest ?? "—" }}</dd>
            </div>
            <div>
              <dt>{{ t("app.image.facts.lock") }}</dt>
              <dd class="mono">{{ lock?.digest ?? "—" }}</dd>
            </div>
            <div>
              <dt>{{ t("app.image.facts.built") }}</dt>
              <dd>
                <time v-if="builtAt !== null" :datetime="builtAt" :title="absoluteTime(builtAt)">{{
                  absoluteTime(builtAt)
                }}</time>
                <span v-else>{{ t("app.image.facts.never") }}</span>
              </dd>
            </div>
            <div>
              <dt>{{ t("app.image.facts.previousImage") }}</dt>
              <dd class="mono">{{ rollbackRef ?? "—" }}</dd>
            </div>
          </dl>

          <section class="image-details-section" aria-labelledby="image-details-packages-title">
            <h3 class="overline" id="image-details-packages-title">
              {{ t("app.image.details.packagesTitle") }}
            </h3>
            <p v-if="packageDetailsStatus === 'loading'" class="hint" role="status">
              {{ t("app.image.details.loadingPackages") }}
            </p>
            <p v-else-if="packageDetailsStatus === 'error'" class="field-error" role="alert">
              {{ liveError ?? t("app.image.details.packagesUnavailable") }}
            </p>
            <p v-else-if="packageDetailsStatus === 'default'" class="hint">
              {{ t("app.image.details.noPackages") }}
            </p>
            <p
              v-else-if="packageDetailsStatus === 'ready' && lockGroups.length === 0"
              class="hint"
              id="image-details-packages-empty"
            >
              {{ t("app.image.details.noPackages") }}
            </p>
            <div v-else-if="lockGroups.length > 0" class="image-lock__table-wrap">
              <table class="table image-lock__table" aria-labelledby="image-details-packages-title">
                <thead>
                  <tr>
                    <th>{{ t("app.image.packageLock.colPackage") }}</th>
                    <th>{{ t("app.image.packageLock.colRequested") }}</th>
                    <th>{{ t("app.image.packageLock.colLocked") }}</th>
                    <th>{{ t("app.image.packageLock.colSource") }}</th>
                  </tr>
                </thead>
                <tbody v-for="group in lockGroups" :key="group.key">
                  <tr class="image-lock__group">
                    <td colspan="4">{{ group.label }} · {{ group.rows.length }}</td>
                  </tr>
                  <tr v-for="row in group.rows" :key="row.manager + row.name + row.requested">
                    <td class="mono">
                      {{ row.name }}<span class="small"> · {{ row.manager }}</span>
                    </td>
                    <td class="mono">{{ row.requested }}</td>
                    <td class="mono">{{ row.locked }}</td>
                    <td class="mono">{{ row.source }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="image-details-section" aria-labelledby="image-details-dockerfile-title">
            <h3 class="overline" id="image-details-dockerfile-title">
              {{ t("app.image.details.dockerfileTitle") }}
            </h3>
            <p v-if="dockerfileStatus === 'packages'" class="hint">
              {{ t("app.image.details.dockerfilePackages") }}
            </p>
            <p v-else-if="dockerfileStatus === 'loading'" class="hint" role="status">
              {{ t("app.image.details.loadingDockerfile") }}
            </p>
            <p v-else-if="dockerfileStatus === 'unavailable'" class="hint">
              {{ t("app.image.details.dockerfileUnavailable") }}
            </p>
            <p v-else-if="dockerfileStatus === 'empty'" class="hint">
              {{ t("app.image.details.dockerfileEmpty") }}
            </p>
            <template v-else>
              <pre class="image-logs" id="image-details-dockerfile">{{
                dockerfileText
              }}</pre>
              <p v-if="dockerfileTruncated" class="hint" id="image-details-dockerfile-truncated">
                {{ t("app.image.details.dockerfileTruncated") }}
              </p>
            </template>
          </section>
          <p
            v-if="packageDataAvailable === false && packageDetailsStatus === 'loading'"
            class="hint"
          >
            {{ t("app.image.details.loadingPackages") }}
          </p>
        </div>
        <div class="dialog__foot">
          <button class="btn btn-secondary btn-sm" type="button" @click="closeDetails">
            {{ t("common.close") }}
          </button>
        </div>
      </div>
    </dialog>
  </section>
</template>
