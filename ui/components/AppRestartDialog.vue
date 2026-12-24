<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import type { AppRestartProps } from "../app-types.js";
import AppIcon from "./AppIcon.vue";

defineProps<{ restart: AppRestartProps; busy: boolean }>();
const emit = defineEmits<{ confirm: [] }>();

const { t } = useI18n({ useScope: "global" });
const dialog = ref<HTMLDialogElement | null>(null);

function open(): void {
  if (dialog.value !== null && !dialog.value.open) {
    dialog.value.showModal();
  }
}

function close(): void {
  dialog.value?.close();
}

defineExpose({ open, close });
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog"
    id="app-restart-dialog"
    aria-labelledby="app-restart-dialog-title"
  >
    <div class="dialog__frame">
      <header class="dialog__head">
        <h2 class="dialog__title" id="app-restart-dialog-title">
          {{ restart.dialogTitle }}
        </h2>
      </header>
      <div class="dialog__body">
        <p class="body">{{ restart.dialogBody }}</p>
      </div>
      <footer class="dialog__foot">
        <button class="btn btn-ghost" type="button" :disabled="busy" @click="close">
          {{ t("common.cancel") }}
        </button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="emit('confirm')">
          <AppIcon name="refresh" />
          {{ busy ? t("app.actions.restarting") : t("app.actions.restartAgent") }}
        </button>
      </footer>
    </div>
  </dialog>
</template>
