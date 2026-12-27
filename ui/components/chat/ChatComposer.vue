<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  type PendingSendView,
  pendingSendActions,
  pendingSendLabel,
} from "../../../assets/chat-core.js";
import type { SendDelivery } from "../../chat/send.js";
import { translate } from "../../i18n/index.js";
import AppIcon from "../AppIcon.vue";

const props = withDefaults(
  defineProps<{
    draft: string;
    delivery: SendDelivery;
    error: string | null;
    pending: readonly PendingSendView[];
    mode: "send" | "stop";
    disabled: boolean;
    sendDisabled: boolean;
    stopDisabled: boolean;
    showRecovery: boolean;
    placeholder: string;
    commandActive?: boolean;
    attachmentsEnabled?: boolean;
    commandsEnabled?: boolean;
  }>(),
  { attachmentsEnabled: true, commandsEnabled: true },
);

const { t } = useI18n({ useScope: "global" });
const emit = defineEmits<{
  "update:draft": [value: string];
  send: [];
  stop: [];
  "check-unknown": [];
  "remove-unknown": [];
  "retry-pending": [entry: PendingSendView];
  "dismiss-pending": [entry: PendingSendView];
  "restore-pending": [entry: PendingSendView];
  escape: [];
  "attach-files": [files: File[]];
  "open-commands": [];
}>();

const input = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);
let dragDepth = 0;

function resize(): void {
  const node = input.value;
  if (node === null) {
    return;
  }
  node.style.height = "auto";
  const height = Math.min(Math.max(node.scrollHeight, 44), 160);
  node.style.height = `${height}px`;
}

function focus(): void {
  input.value?.focus();
}

function chooseFiles(): void {
  if (props.disabled || props.commandActive === true || props.attachmentsEnabled !== true) {
    return;
  }
  fileInput.value?.click();
}

function onFileChange(): void {
  const node = fileInput.value;
  if (node === null || node.files === null) {
    return;
  }
  const files = Array.from(node.files);
  node.value = "";
  if (files.length > 0) {
    emit("attach-files", files);
  }
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

function submitSend(): void {
  if (props.disabled || props.sendDisabled) {
    return;
  }
  emit("send");
  void nextTick(focus);
}

function primary(): void {
  if (props.mode === "stop") {
    if (!props.stopDisabled) {
      emit("stop");
    }
    return;
  }
  submitSend();
}

function onInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement) {
    emit("update:draft", target.value);
    resize();
  }
}

function clipboardFiles(event: ClipboardEvent): File[] {
  const transfer = event.clipboardData;
  if (transfer === null) return [];
  const files: File[] = [];
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file !== null) files.push(file);
  }
  return files;
}

function onPaste(event: ClipboardEvent): void {
  if (props.disabled || props.attachmentsEnabled !== true) return;
  const files = clipboardFiles(event);
  if (files.length === 0) return;
  event.preventDefault();
  emit("attach-files", files);
}

function hasFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return types === undefined ? false : Array.from(types).includes("Files");
}

function onDragEnter(event: DragEvent): void {
  if (props.disabled || props.attachmentsEnabled !== true || !hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  dragging.value = true;
}

function onDragOver(event: DragEvent): void {
  if (props.disabled || props.attachmentsEnabled !== true || !hasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy";
}

function onDragLeave(event: DragEvent): void {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragging.value = false;
}

function onDrop(event: DragEvent): void {
  if (props.disabled || props.attachmentsEnabled !== true || !hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (files !== undefined && files.length > 0) emit("attach-files", Array.from(files));
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) {
    return;
  }
  if (event.key === "Escape") {
    emit("escape");
    return;
  }
  if (event.key !== "Enter") {
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    event.preventDefault();
    submitSend();
    return;
  }
  if (isCoarsePointer()) {
    return;
  }
  if (event.shiftKey) {
    return;
  }
  event.preventDefault();
  submitSend();
}

watch(
  () => props.draft,
  () => {
    void nextTick(resize);
  },
);

defineExpose({ focus, resize });
</script>

<template>
  <form
    class="composer chat-composer"
    :class="{ 'is-drop-target': dragging }"
    data-chat-composer
    :data-drop-target="dragging ? 'true' : undefined"
    @submit.prevent="primary"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <slot name="attachments" />
    <div class="composer__row">
      <input
        v-if="attachmentsEnabled"
        ref="fileInput"
        class="chat-attach__input"
        type="file"
        multiple
        hidden
        tabindex="-1"
        data-chat-attach-input
        @change="onFileChange"
      >
      <button
        v-if="attachmentsEnabled"
        class="btn btn-ghost btn-icon chat-attach"
        type="button"
        :aria-label="t('chat.composer.attachFiles')"
        :title="t('chat.composer.attachFiles')"
        data-chat-attach
        :disabled="disabled || commandActive === true"
        @click="chooseFiles"
      >
        <AppIcon name="paperclip" />
      </button>
      <button
        v-if="commandsEnabled"
        class="btn btn-ghost btn-icon chat-commands-button"
        type="button"
        :aria-label="t('chat.composer.commands')"
        :title="t('chat.composer.commands')"
        data-chat-commands-button
        @click="emit('open-commands')"
      >
        <AppIcon name="slash" />
      </button>
      <label class="sr-only" for="chat-composer-input">{{ t("chat.composer.messageLabel") }}</label>
      <textarea
        id="chat-composer-input"
        ref="input"
        class="textarea"
        name="prompt"
        rows="1"
        enterkeyhint="enter"
        :value="draft"
        :disabled="disabled"
        :placeholder="placeholder"
        :aria-busy="delivery === 'sending' || delivery === 'unknown'"
        aria-describedby="chat-composer-hint"
        data-chat-composer-input
        @input="onInput"
        @keydown="onKeydown"
        @paste="onPaste"
      ></textarea>
      <button
        class="btn chat-send-button"
        :class="mode === 'stop' ? 'btn-danger' : 'btn-primary'"
        type="button"
        :aria-label="mode === 'stop' ? t('chat.composer.stop') : t('chat.composer.send')"
        :data-chat-send="mode === 'send' ? 'true' : undefined"
        :data-chat-abort="mode === 'stop' ? 'true' : undefined"
        :disabled="mode === 'stop' ? stopDisabled : sendDisabled"
        @click="primary"
      >
        <AppIcon :name="mode === 'stop' ? 'stop' : 'send'" />
        <span class="btn__label">{{
          mode === "stop" ? t("chat.composer.stop") : t("chat.composer.send")
        }}</span>
      </button>
    </div>
    <div class="composer__hint" id="chat-composer-hint">
      <span>{{ t("chat.composer.hint") }}</span>
      <span v-if="delivery === 'sending'">{{ t("chat.composer.sending") }}</span>
      <span v-else-if="delivery === 'unknown'">{{ t("chat.composer.deliveryUnknown") }}</span>
      <span v-else-if="delivery === 'queued'">{{ t("chat.composer.queued") }}</span>
    </div>
    <p v-if="error !== null" class="field-error" role="alert" data-chat-send-error>
      {{ error }}
    </p>
    <div v-if="showRecovery" class="chat-send-recovery" role="status" data-chat-send-recovery>
      <span>{{ t("chat.composer.deliveryUnknownChecking") }}</span>
      <button
        class="btn btn-secondary btn-sm"
        type="button"
        data-chat-send-check
        @click="emit('check-unknown')"
      >
        {{ t("chat.composer.checkAgain") }}
      </button>
      <button
        class="btn btn-ghost btn-sm"
        type="button"
        data-chat-send-remove
        @click="emit('remove-unknown')"
      >
        {{ t("chat.composer.remove") }}
      </button>
    </div>
    <div
      v-for="entry in pending"
      :key="entry.id"
      class="chat-send-recovery"
      role="status"
      :data-pending-id="entry.id"
      :data-state="entry.state"
    >
      <span>{{ pendingSendLabel(entry, translate) }}</span>
      <button
        v-if="pendingSendActions(entry.state, translate).canRestore"
        class="btn btn-secondary btn-sm"
        type="button"
        data-pending-restore
        @click="emit('restore-pending', entry)"
      >
        {{ t("chat.composer.restore") }}
      </button>
      <button
        v-if="pendingSendActions(entry.state, translate).canRetry"
        class="btn btn-secondary btn-sm"
        type="button"
        data-pending-retry
        @click="emit('retry-pending', entry)"
      >
        {{ pendingSendActions(entry.state, translate).retryLabel }}
      </button>
      <button
        v-if="!pendingSendActions(entry.state, translate).readOnly"
        class="btn btn-ghost btn-sm"
        type="button"
        data-pending-dismiss
        @click="emit('dismiss-pending', entry)"
      >
        {{ t("chat.composer.dismiss") }}
      </button>
    </div>
  </form>
</template>
