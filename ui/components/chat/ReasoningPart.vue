<script setup lang="ts">
/** Reasoning details with the legacy elapsed-time affordance and a text-only body. */
import { computed, inject, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { reasoningElapsedMs } from "../../../assets/chat-core.js";
import { TRANSCRIPT_PART_BODY, type TranscriptPartBody } from "../../chat/part-body.js";
import {
  TRANSCRIPT_DETAIL_SCOPE,
  type TranscriptDetailScope,
} from "../../chat/transcript-memory.js";
import type { ChatMessagePartView } from "../../chat/types.js";
import AppIcon from "../AppIcon.vue";

const props = defineProps<{ part: ChatMessagePartView }>();
const { t } = useI18n({ useScope: "global" });
const scope = inject<TranscriptDetailScope | null>(TRANSCRIPT_DETAIL_SCOPE, null);
const body = inject<TranscriptPartBody | null>(TRANSCRIPT_PART_BODY, null);
const open = ref(scope?.isOpen(props.part.id) === true);
if (open.value) body?.setOpen(props.part.id, true);
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;

function setOpen(value: boolean): void {
  open.value = value;
  scope?.setOpen(props.part.id, value);
  body?.setOpen(props.part.id, value);
}

watch(
  [open, () => props.part.bodyOmitted, () => props.part.bodyLoaded, () => props.part.bodyPending],
  () => {
    if (
      open.value &&
      props.part.bodyOmitted &&
      !props.part.bodyLoaded &&
      !props.part.bodyPending &&
      props.part.bodyError === null
    ) {
      void body?.load(props.part.messageID, props.part.id);
    }
  },
  { immediate: true },
);

function retryBody(): void {
  void body?.load(props.part.messageID, props.part.id);
}

function showFullBody(): void {
  void body?.load(props.part.messageID, props.part.id, { full: true });
}

function onToggle(event: Event): void {
  setOpen((event.target as HTMLDetailsElement).open === true);
}

function epochMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatElapsed(ms: number | null): string {
  if (ms === null) return "";
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 1) return "";
  if (total < 60) return t("chat.process.elapsedSeconds", { seconds: total });
  return t("chat.process.elapsedMinutesSeconds", {
    minutes: Math.floor(total / 60),
    seconds: String(total % 60).padStart(2, "0"),
  });
}

const start = computed(() =>
  epochMs(props.part.data.time && (props.part.data.time as Record<string, unknown>).start),
);
const end = computed(() =>
  epochMs(props.part.data.time && (props.part.data.time as Record<string, unknown>).end),
);
const elapsed = computed(() =>
  formatElapsed(reasoningElapsedMs(start.value, end.value, now.value)),
);

function syncTimer(): void {
  const live = start.value !== null && end.value === null;
  if (live && timer === undefined) {
    timer = setInterval(() => {
      now.value = Date.now();
    }, 1000);
  } else if (!live && timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

watch([start, end], syncTimer, { immediate: true });
onBeforeUnmount(() => {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
});
</script>

<template>
  <details
    class="tool-call chat-reasoning"
    :data-part-id="part.id"
    data-part-type="reasoning"
    :open="open"
    @toggle="onToggle"
  >
    <summary>
      <AppIcon name="activity" />
      <span class="mono">{{ t("chat.message.thinking") }}</span>
      <span v-if="elapsed.length > 0" class="tool-call__elapsed mono">{{ elapsed }}</span>
    </summary>
    <template v-if="open">
      <p v-if="part.bodyPending" class="hint" data-reasoning-body-loading>
        {{ t("chat.tool.loading") }}
      </p>
      <div v-else-if="part.bodyError" class="tool-error" data-reasoning-body-error>
        <p class="tool-error__message">{{ part.bodyError }}</p>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          data-reasoning-body-retry
          @click="retryBody"
        >
          {{ t("chat.tool.retry") }}
        </button>
      </div>
      <template v-else>
        <pre class="chat-reasoning__text">{{
          part.text.length > 0 ? part.text : t("chat.message.reasoning")
        }}</pre>
        <button
          v-if="part.truncation !== undefined"
          type="button"
          class="btn btn-ghost btn-sm"
          data-reasoning-show-full
          @click="showFullBody"
        >
          {{ t("chat.tool.showFull") }}
        </button>
      </template>
    </template>
  </details>
</template>
