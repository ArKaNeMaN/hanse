<script setup lang="ts">
import { computed } from "vue";
import type { OverviewChatSessionProps } from "../app-types.js";
import { timeAgo } from "../format.js";
import SmartLink from "./SmartLink.vue";

const props = defineProps<{ session: OverviewChatSessionProps; featured?: boolean }>();

const monogram = computed(() => props.session.appKey.slice(0, 2).toUpperCase());
const statusText = computed(() => {
  if (props.session.waitingCount > 0) {
    return null;
  }
  if (props.session.status === "busy") {
    return "Working";
  }
  if (props.session.status === "retry") {
    return "Retrying";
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
    :title="`Open ${session.appKey} chat: ${session.title}`"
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
        :aria-label="`${session.waitingCount} requests need input`"
        >{{ session.waitingCount }}
        waiting</span
      >
      <span v-else-if="statusText !== null" class="session-item__status">
        <span class="session-item__status-dot" aria-hidden="true"></span>
        <span class="session-item__status-text">{{ statusText }}</span>
      </span>
      <span class="chat-row__time">{{ timeAgo(session.updatedAt) }}</span>
    </span>
  </SmartLink>
</template>
