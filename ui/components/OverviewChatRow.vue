<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { OverviewChatSessionProps } from "../app-types.js";
import { timeAgo } from "../format.js";
import SmartLink from "./SmartLink.vue";

const props = defineProps<{ session: OverviewChatSessionProps; featured?: boolean }>();
const { t } = useI18n({ useScope: "global" });

const monogram = computed(() => props.session.appKey.slice(0, 2).toUpperCase());
const statusText = computed(() => {
  if (props.session.waitingCount > 0) {
    return null;
  }
  if (props.session.status === "busy") {
    return t("overview.chat.status.working");
  }
  if (props.session.status === "retry") {
    return t("overview.chat.status.retrying");
  }
  return null;
});
const badgeState = computed(() => {
  if (props.session.waitingCount > 0) {
    return "awaiting";
  }
  if (props.session.status === "busy" || props.session.status === "retry") {
    return "busy";
  }
  if (props.session.runtime === "error") {
    return "error";
  }
  if (props.session.runtime === "running") {
    return "running";
  }
  return "idle";
});
</script>

<template>
  <SmartLink
    :class="['chat-row', { 'chat-row--featured': featured === true }]"
    :to="session.chatHref"
    :title="t('overview.chat.openTitle', { app: session.appKey, title: session.title })"
  >
    <span class="chat-row__avatar" :data-runtime="session.runtime">
      {{ monogram }}
      <span class="chat-row__badge" :data-state="badgeState"></span>
    </span>
    <span class="chat-row__body">
      <span class="chat-row__title">{{ session.title }}</span>
      <span class="chat-row__line">
        <span class="chat-row__app">{{ session.appKey }}</span>
        <span class="chat-row__project">{{ session.projectName }}</span>
      </span>
    </span>
    <span class="chat-row__side">
      <span
        v-if="session.waitingCount > 0"
        class="session-item__flag"
        :aria-label="
          t('overview.chat.waitingAria', { count: session.waitingCount }, session.waitingCount)
        "
        >{{
          t("overview.chat.waiting", { count: session.waitingCount }, session.waitingCount)
        }}</span
      >
      <span v-else-if="statusText !== null" class="session-item__status">
        <span class="session-item__status-dot" aria-hidden="true"></span>
        <span class="session-item__status-text">{{ statusText }}</span>
      </span>
      <span class="chat-row__time">{{ timeAgo(session.updatedAt) }}</span>
    </span>
  </SmartLink>
</template>
