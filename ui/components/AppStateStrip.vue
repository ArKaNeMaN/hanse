<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AppSettingsProps } from "../app-types.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { ProcessError, ProcessEvent, ProcessPhase } from "../process/types.js";
import { type PillSpec, processPhaseLabel, processPill, type RuntimeState } from "../status.js";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = withDefaults(
  defineProps<{
    runtimeState: RuntimeState;
    settings: AppSettingsProps;
    canRestart: boolean;
    canStart?: boolean;
    canStop?: boolean;
    actionsBusy?: boolean;
    runtimeError: string | null;
    processPhase?: ProcessPhase | null;
    processElapsed?: string;
    processError?: ProcessError | null;
    historyEvents?: readonly ProcessEvent[];
    historyLoading?: boolean;
    historyError?: string | null;
    historyHasMore?: boolean;
  }>(),
  {
    canStart: false,
    canStop: false,
    actionsBusy: false,
    processPhase: null,
    processElapsed: "",
    processError: null,
    historyEvents: () => [],
    historyLoading: false,
    historyError: null,
    historyHasMore: false,
  },
);

const { t } = useI18n({ useScope: "global" });

const emit = defineEmits<{
  restart: [];
  stop: [];
  start: [];
  "load-history": [];
  "load-older": [];
}>();

const runtime = computed<PillSpec>(() =>
  processPill(props.runtimeState, props.processPhase, props.processError?.code ?? null, null),
);

const activity = computed<"starting" | "stopping" | null>(() => {
  if (props.processPhase === "stopping") return "stopping";
  if (props.runtimeState === "starting") return "starting";
  return null;
});

const activityLabel = computed(() => {
  if (activity.value === "stopping") return t("app.actions.stopping");
  if (activity.value === "starting") return t("app.actions.starting");
  return "";
});

const phaseDetail = computed(() => {
  if (activity.value === null) return "";
  const phase = props.processPhase;
  if (phase === null || phase === undefined) return "";
  const label = processPhaseLabel(phase);
  if (activity.value === "stopping" && phase === "stopping") return "";
  return label;
});

const errorMessage = computed<string | null>(() => {
  const message = props.processError?.message;
  if (typeof message === "string" && message.trim().length > 0) return message;
  if (props.runtimeState === "error") {
    return t("app.state.errors.failedToStart");
  }
  return null;
});

const errorTitle = computed<string | null>(() =>
  props.processError?.code === "oom_killed" ? t("app.state.errors.oomTitle") : null,
);

const errorAt = computed<string | null>(() => {
  if (errorMessage.value === null) return null;
  return props.processError?.at ?? null;
});

const settingsPill = computed<PillSpec>(() => ({
  variant: "status",
  dataState: props.settings.tone,
  icon: props.settings.glyph,
  label: props.settings.label,
}));

function onHistoryToggle(event: Event): void {
  const target = event.currentTarget;
  if (target instanceof HTMLDetailsElement && target.open) emit("load-history");
}
</script>

<template>
  <section class="state-strip" id="app-state" :aria-label="t('app.state.ariaLabel')">
    <div class="state-strip__cell" id="runtime-state">
      <span class="state-strip__label">{{ t("app.state.runtime") }}</span>
      <div class="state-strip__value"><StatusPill :pill="runtime" /></div>
      <p
        v-if="activity !== null"
        class="small"
        id="process-activity"
        role="status"
        aria-live="polite"
      >
        {{ activityLabel }}<template v-if="phaseDetail"> · {{ phaseDetail }}</template
        ><template v-if="processElapsed">
          · <span class="mono">{{ processElapsed }}</span></template
        >
      </p>
      <p v-if="errorMessage !== null" class="field-error" id="process-error" role="alert">
        <strong v-if="errorTitle !== null">{{ errorTitle }} · </strong>{{ errorMessage }}
        <time
          v-if="errorAt !== null"
          class="caption"
          :datetime="errorAt"
          :title="absoluteTime(errorAt)"
        >
          · {{ timeAgo(errorAt) }}
        </time>
      </p>
      <div class="state-strip__actions" id="runtime-actions">
        <button
          v-if="canRestart"
          class="btn btn-secondary btn-sm"
          id="app-restart"
          type="button"
          :disabled="actionsBusy"
          @click="emit('restart')"
        >
          <AppIcon name="refresh" />{{ t("app.actions.restartAgent") }}
        </button>
        <button
          v-if="canStop"
          class="btn btn-secondary btn-sm"
          id="app-stop"
          type="button"
          :disabled="actionsBusy"
          @click="emit('stop')"
        >
          <AppIcon name="stop" />{{ t("app.actions.stopAgent") }}
        </button>
        <button
          v-if="canStart"
          class="btn btn-secondary btn-sm"
          id="app-start"
          type="button"
          :disabled="actionsBusy"
          @click="emit('start')"
        >
          <AppIcon name="activity" />{{ t("app.actions.startAgent") }}
        </button>
      </div>
      <p v-if="runtimeError !== null" class="hint">{{ runtimeError }}</p>
      <details class="disclosure" id="process-history" @toggle="onHistoryToggle">
        <summary>
          {{ t("app.state.history.title")
          }}<AppIcon name="chevron-down" class-name="disclosure__chevron" />
        </summary>
        <div class="stack--tight">
          <p v-if="historyError !== null" class="field-error" role="alert">{{ historyError }}</p>
          <p v-else-if="historyLoading && historyEvents.length === 0" class="hint" role="status">
            {{ t("app.state.history.loading") }}
          </p>
          <p v-else-if="historyEvents.length === 0" class="hint">
            {{ t("app.state.history.empty") }}
          </p>
          <ol v-else class="stack--tight" id="process-history-events">
            <li v-for="event in historyEvents" :key="event.id" class="cluster" data-process-event>
              <span class="mono">
                <time :datetime="event.createdAt" :title="absoluteTime(event.createdAt)">{{
                  timeAgo(event.createdAt)
                }}</time>
              </span>
              <StatusPill
                :pill="processPill(event.state, event.phase, event.errorCode, event.reason)"
              />
              <span class="badge badge--mono">{{ event.source }}</span>
              <span v-if="event.reason !== null" class="small">{{ event.reason }}</span>
              <span v-if="event.message !== null" class="small">{{ event.message }}</span>
            </li>
          </ol>
          <button
            v-if="historyHasMore"
            class="btn btn-ghost btn-sm"
            id="process-history-load-older"
            type="button"
            :disabled="historyLoading"
            @click="emit('load-older')"
          >
            {{ t("app.state.history.loadOlder") }}
          </button>
        </div>
      </details>
    </div>
    <div class="state-strip__cell" id="settings-state">
      <span class="state-strip__label">{{ t("app.state.settingsLabel") }}</span>
      <div class="state-strip__value"><StatusPill :pill="settingsPill" /></div>
      <p class="small">{{ settings.copy }}</p>
      <div v-if="settings.actionLabel !== null" class="state-strip__actions">
        <a class="btn btn-ghost btn-sm" :href="settings.href">{{ settings.actionLabel }}</a>
      </div>
    </div>
  </section>
</template>
