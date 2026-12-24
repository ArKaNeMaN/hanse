<script setup lang="ts">
import { useI18n } from "vue-i18n";

defineProps<{ open: boolean }>();
const { t } = useI18n({ useScope: "global" });
const emit = defineEmits<{ close: [] }>();
</script>

<template>
  <button
    v-if="open"
    class="chat-scrim is-open"
    type="button"
    :aria-label="t('chat.session.closeDrawer')"
    data-chat-scrim
    @click="emit('close')"
  ></button>
</template>
