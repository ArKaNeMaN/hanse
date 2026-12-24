<script setup lang="ts">
import { useI18n } from "vue-i18n";
import AppIcon from "./AppIcon.vue";

defineProps<{ chatHref: string }>();
defineEmits<{ reconnect: [] }>();

const { t } = useI18n({ useScope: "global" });
</script>

<template>
  <div class="empty-state terminal-empty">
    <span class="empty-state__mark">
      <AppIcon name="terminal" class-name="icon--lg" />
    </span>
    <h3 class="empty-state__title">{{ t("terminal.stopped.title") }}</h3>
    <p class="empty-state__body">
      {{ t("terminal.stopped.body") }}
    </p>
    <div class="cluster">
      <a class="btn btn-secondary" data-terminal-chat :href="chatHref">
        {{ t("terminal.stopped.openChat") }}
      </a>
      <button class="btn btn-ghost" type="button" data-terminal-retry @click="$emit('reconnect')">
        {{ t("terminal.toolbar.reconnect") }}
      </button>
    </div>
  </div>
</template>
