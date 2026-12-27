<script setup lang="ts">
import { computed, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import type { BootTopbar } from "../boot.js";
import { useChatLayoutStore } from "../stores/chat-layout.js";
import { useChatUiStore } from "../stores/chat-ui.js";
import AppIcon from "./AppIcon.vue";

/**
 * The single App-level topbar owner. `ui/main.ts` clears the server fallback once before mount;
 * this component teleports into the same `.topbar__actions` container and renders the chat policy
 * chip and context toggle while a chat is active.
 */
const props = defineProps<{
  topbar: BootTopbar;
  workspace?: "chat" | "terminal";
}>();

const chatUi = useChatUiStore();
const layout = useChatLayoutStore();
const { t } = useI18n({ useScope: "global" });

const chat = computed(() => props.workspace === "chat" || chatUi.active);
const contextVisible = computed(() =>
  chatUi.active ? chatUi.contextToggle : props.topbar.contextToggle !== false,
);
const chatActionsVisible = computed(() => chat.value && contextVisible.value);
const policyVisible = computed(() =>
  chatActionsVisible.value
    ? chatUi.active
      ? chatUi.policyVisible
      : props.topbar.policyVisible === true
    : false,
);

function openPolicy(): void {
  chatUi.setContextOpen(true);
}

function toggleContext(): void {
  chatUi.setContextOpen(!chatUi.contextOpen);
}

function expandContext(): void {
  layout.setCollapsed("context", false);
  void nextTick().then(() => {
    document.querySelector<HTMLElement>("[data-chat-context-collapse]")?.focus();
  });
}
</script>

<template>
  <Teleport to=".topbar__actions">
    <template v-if="chatActionsVisible">
      <button
        class="btn btn-ghost btn-sm policy-chip"
        id="chat-policy-chip"
        type="button"
        aria-controls="chat-policy-warning"
        :aria-expanded="chatUi.contextOpen ? 'true' : 'false'"
        :hidden="!policyVisible"
        @click="openPolicy"
      >
        <AppIcon name="alert-triangle" />
        <span id="chat-policy-chip-label">{{ t("common.topbar.policyWarning") }}</span>
      </button>
      <button
        v-if="layout.contextCollapsed"
        class="btn btn-ghost btn-icon chat-context-expand"
        type="button"
        data-chat-context-expand
        :aria-label="t('common.topbar.showContext')"
        :title="t('common.topbar.showContext')"
        aria-controls="chat-context"
        aria-expanded="false"
        @click="expandContext"
      >
        <AppIcon name="panel-right" />
      </button>
      <button
        class="btn btn-ghost btn-icon chat-context-toggle"
        type="button"
        data-chat-context-toggle
        aria-controls="chat-context"
        :aria-expanded="chatUi.contextOpen ? 'true' : 'false'"
        :aria-label="t('common.topbar.openContextPanel')"
        :title="t('common.topbar.contextPanel')"
        @click="toggleContext"
      >
        <AppIcon name="panel-right" />
      </button>
    </template>
  </Teleport>
</template>
