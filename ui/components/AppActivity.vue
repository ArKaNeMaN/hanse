<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  type ActivityAttempt,
  eventLabel,
  formatActivityClock,
  formatActivityDate,
  formatActivityDuration,
  launchDurationMs,
  reasonLabel,
  sourceLabel,
} from "../activity.js";
import type { ProcessEvent } from "../process/types.js";
import type { PillSpec } from "../status.js";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  attempts: readonly ActivityAttempt[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  remainingLoaded: number;
}>();

const emit = defineEmits<{ loadOlder: []; retry: [] }>();
const { t } = useI18n({ useScope: "global" });
const openSetup = ref<Record<string, boolean>>({});

function setupOpen(id: string): boolean {
  return openSetup.value[id] === true;
}

function toggleSetup(id: string): void {
  openSetup.value = { ...openSetup.value, [id]: !setupOpen(id) };
}

function attemptTone(attempt: ActivityAttempt): string {
  if (attempt.isLive) return attempt.liveKind === "stopping" ? "warning" : "running";
  if (attempt.outcome?.state === "failed") return "error";
  return "muted";
}

function attemptIcon(attempt: ActivityAttempt): string {
  if (attempt.isLive) return attempt.liveKind === "running" ? "activity" : "loader";
  return attempt.outcome?.icon ?? "clock";
}

function liveLabel(attempt: ActivityAttempt): string {
  if (attempt.liveKind === "starting") return t("app.activity.live.starting");
  if (attempt.liveKind === "stopping") return t("app.activity.live.stopping");
  return t("app.activity.live.running");
}

function outcomePill(attempt: ActivityAttempt): PillSpec {
  const outcome = attempt.outcome;
  if (outcome === null) {
    return {
      variant: "status",
      dataState: "queued",
      icon: "clock",
      label: t("common.status.stopped"),
    };
  }
  return {
    variant: "status",
    dataState: outcome.state,
    icon: outcome.icon,
    label: outcome.label,
  };
}

function eventTone(event: ProcessEvent): string {
  if (
    event.errorCode === "oom_killed" ||
    event.reason === "oom_killed" ||
    event.state === "error"
  ) {
    return "error";
  }
  if (event.phase === "ready") return "ready";
  if (event.phase === "stopping") return "warning";
  return "neutral";
}

function eventIcon(event: ProcessEvent): string {
  if (
    event.errorCode === "oom_killed" ||
    event.reason === "oom_killed" ||
    event.state === "error"
  ) {
    return "alert-triangle";
  }
  if (event.phase === "ready") return "activity";
  if (event.phase === "stopping" || event.phase === "waiting_ready") return "loader";
  return "clock";
}

function eventDetail(event: ProcessEvent): string {
  if (event.message !== null && event.message.length > 0) return event.message;
  if (event.reason === null) return "";
  if (
    ["start", "restart", "reconnect", "lazy_start", "runtime_running", "ready"].includes(
      event.reason,
    )
  ) {
    return "";
  }
  return reasonLabel(event.reason) ?? "";
}

function isReadyEvent(event: ProcessEvent): boolean {
  return (
    event.phase === "ready" && event.reason !== "oom_killed" && event.errorCode !== "oom_killed"
  );
}

function latencyFor(attempt: ActivityAttempt, event: ProcessEvent): string {
  if (!isReadyEvent(event)) return "";
  const delay = launchDurationMs(attempt);
  return delay === null ? "" : formatActivityDuration(delay);
}

function eventTime(event: ProcessEvent): string {
  return formatActivityClock(event.createdAt, true);
}

const showEmpty = computed(
  () => !props.loading && props.error === null && props.attempts.length === 0,
);
const showLoading = computed(() => props.loading && props.attempts.length === 0);
const showError = computed(
  () => !showLoading.value && props.error !== null && props.attempts.length === 0,
);
</script>

<template>
  <div class="proto-activity proto-activity--stream" tabindex="-1">
    <div v-if="showLoading" class="proto-activity__empty" role="status" aria-live="polite">
      {{ t("app.activity.loading") }}
    </div>
    <div v-else-if="showError" class="proto-activity__empty" role="alert">
      <strong>{{ t("app.activity.loadError") }}</strong>
      <span>{{ error }}</span>
      <button class="btn btn-secondary btn-sm" type="button" @click="emit('retry')">
        {{ t("common.retry") }}
      </button>
    </div>
    <div v-else-if="showEmpty" class="proto-activity__empty" role="status">
      <strong>{{ t("app.activity.emptyTitle") }}</strong>
      <span>{{ t("app.activity.emptyBody") }}</span>
    </div>
    <template v-else>
      <p v-if="error !== null" class="field-error" role="alert">{{ error }}</p>
      <ol class="tl tl--stream">
        <li
          v-for="attempt in attempts"
          :key="attempt.id"
          class="tl-stream__attempt"
          :data-attempt-id="attempt.id"
          :data-tone="attemptTone(attempt)"
        >
          <div class="tl-stream__head">
            <div class="tl-when">
              <span class="tl-when__date">{{ formatActivityDate(attempt.startAt) }}</span>
              <time class="tl-when__clock" :datetime="attempt.startAt" :title="attempt.startAt">
                {{ formatActivityClock(attempt.startAt, true) }}
              </time>
              <span class="tl-when__duration">{{
                formatActivityDuration(attempt.durationMs)
              }}</span>
            </div>
            <span class="tl-node" :class="{ 'tl-node--live': attempt.isLive }" aria-hidden="true">
              <AppIcon :name="attemptIcon(attempt)" />
            </span>
            <div class="tl-stream__content">
              <div class="tl-attempt-top">
                <div class="tl-attempt-title">
                  <span v-if="attempt.isLive" class="tl-live-state">
                    <span class="tl-live-state__dot" aria-hidden="true" />{{ liveLabel(attempt) }}
                  </span>
                  <StatusPill v-else :pill="outcomePill(attempt)" />
                  <span class="badge badge--mono" :title="attempt.id">{{ attempt.id }}</span>
                </div>
                <span class="tl-source">{{ sourceLabel(attempt.source) }}</span>
              </div>
              <p
                v-if="attempt.errorMessage !== null && attempt.outcome?.state === 'failed'"
                class="tl-error"
              >
                <strong>{{ attempt.outcome.label }}</strong>
                <template v-if="attempt.errorMessage.length > 0">
                  — {{ attempt.errorMessage }}</template
                >
              </p>
              <div v-if="attempt.setup.length > 0" class="tl-setup">
                <button
                  class="proto-setup-toggle"
                  type="button"
                  :aria-expanded="setupOpen(attempt.id) ? 'true' : 'false'"
                  :aria-controls="`setup-${attempt.id}`"
                  @click="toggleSetup(attempt.id)"
                >
                  <AppIcon name="chevron-down" />
                  {{
                    setupOpen(attempt.id)
                      ? t("app.activity.hideSetup")
                      : t("app.activity.showSetup", { count: attempt.setup.length })
                  }}
                </button>
                <ol
                  v-if="setupOpen(attempt.id)"
                  :id="`setup-${attempt.id}`"
                  class="proto-setup-steps"
                >
                  <li v-for="step in attempt.setup" :key="step.id" class="proto-setup-step">
                    <span
                      ><strong>{{ eventLabel(step) }}</strong>
                      · {{ sourceLabel(step.source) }}</span
                    >
                    <time :datetime="step.createdAt" :title="step.createdAt">{{
                      eventTime(step)
                    }}</time>
                  </li>
                </ol>
              </div>
            </div>
          </div>
          <ol v-if="attempt.events.length > 0" class="tl-stream__events">
            <li
              v-for="event in attempt.events"
              :key="event.id"
              class="tl-stream__event"
              :data-tone="eventTone(event)"
              data-activity-event
            >
              <time class="tl-stream__event-time" :datetime="event.createdAt">{{
                eventTime(event)
              }}</time>
              <span class="tl-stream__event-dot" aria-hidden="true">
                <AppIcon :name="eventIcon(event)" />
              </span>
              <div class="tl-stream__event-body">
                <span class="tl-event__label">
                  {{ eventLabel(event) }}
                  <span class="tl-event__source">{{ sourceLabel(event.source) }}</span>
                  <span
                    v-if="latencyFor(attempt, event) !== ''"
                    class="tl-event__latency"
                    :title="t('app.activity.launchDurationTitle')"
                    >{{
                      latencyFor(attempt, event)
                    }}</span
                  >
                </span>
                <p v-if="eventDetail(event) !== ''" class="tl-event__msg">
                  {{ eventDetail(event) }}
                </p>
              </div>
            </li>
          </ol>
          <div v-if="attempt.launch !== null" class="tl-stream__event" data-tone="neutral">
            <time class="tl-stream__event-time" :datetime="attempt.launch.createdAt">{{
              formatActivityClock(attempt.launch.createdAt, true)
            }}</time>
            <span class="tl-stream__event-dot" aria-hidden="true">
              <AppIcon name="clock" />
            </span>
            <div class="tl-stream__event-body">
              <span class="tl-event__label">
                {{ eventLabel(attempt.launch) }}
                <span class="tl-event__source">{{ sourceLabel(attempt.launch.source) }}</span>
              </span>
            </div>
          </div>
        </li>
      </ol>
      <div v-if="hasMore" class="proto-activity__more-row">
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          :disabled="loading"
          :aria-busy="loading ? 'true' : undefined"
          @click="emit('loadOlder')"
        >
          <AppIcon name="chevron-down" />{{ t("app.activity.loadOlder") }}
        </button>
        <span class="caption">{{
          remainingLoaded > 0
            ? t("app.activity.moreLoaded", { count: remainingLoaded }, remainingLoaded)
            : t("app.activity.perLoad")
        }}</span>
      </div>
    </template>
  </div>
</template>
