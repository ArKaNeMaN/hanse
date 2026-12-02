<script setup lang="ts">
/** Generation row mirroring the active status label; the queued suffix opens the queue modal. */
import { computed } from "vue";

const props = defineProps<{
  label: string;
  elapsed?: string;
  queuedText?: string;
  queueLabel?: string;
}>();
const emit = defineEmits<{ "open-queue": [] }>();

const queueText = computed(() => (props.queuedText ?? "").trim());
</script>

<template>
  <div
    class="chat-generating"
    data-chat-generating
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    <span class="chat-generating__dots" aria-hidden="true">
      <span></span><span></span><span></span>
    </span>
    <span class="chat-generating__label" data-chat-generating-label>
      {{ label
      }}<button
        v-if="queueText.length > 0"
        class="chat-generating__queue"
        type="button"
        data-chat-queue-open
        :aria-label="queueLabel"
        aria-haspopup="dialog"
        aria-controls="chat-queue-dialog"
        @click="emit('open-queue')"
      >
        {{ ` ${queueText}` }}
      </button>
    </span>
    <span v-if="elapsed" class="chat-generating__elapsed">{{ elapsed }}</span>
  </div>
</template>
