<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { fullDocumentNavigate } from "../navigation.js";
import type { ProjectDeletion } from "../project-types.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";

interface DeleteResult {
  readonly deleted: true;
  readonly kind: "project" | "app";
  readonly projectId: string;
  readonly warnings: readonly string[];
}

const props = defineProps<{ deletion: ProjectDeletion }>();
const emit = defineEmits<{ deleted: [] }>();

const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const confirmInput = ref("");
const deleteFiles = ref(false);
const deleting = ref(false);
const dialog = ref<HTMLDialogElement | null>(null);

const matches = computed(() => confirmInput.value === props.deletion.confirmName);
const retrying = computed(() => props.deletion.deleting);

function open(): void {
  confirmInput.value = "";
  deleteFiles.value = false;
  if (dialog.value !== null && !dialog.value.open) {
    dialog.value.showModal();
  }
}

function close(): void {
  if (!deleting.value) {
    dialog.value?.close();
  }
}

function onClose(): void {
  if (!deleting.value) {
    confirmInput.value = "";
    deleteFiles.value = false;
  }
}

async function deleteProject(): Promise<void> {
  if (!matches.value || deleting.value) {
    return;
  }
  deleting.value = true;
  try {
    const result = await apiMutation<DeleteResult>(props.deletion.action, {
      form: {
        confirm: confirmInput.value,
        ...(deleteFiles.value ? { deleteFiles: "true" } : {}),
        return_to: props.deletion.returnTo,
      },
    });
    const warningCount = result.warnings.length;
    const message =
      warningCount === 0
        ? t("project.delete.success")
        : t("project.delete.successWithWarnings", { count: warningCount }, warningCount);
    const params = new URLSearchParams({
      notice: message,
      tone: warningCount === 0 ? "success" : "error",
    });
    emit("deleted");
    fullDocumentNavigate(`/projects?${params.toString()}`);
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("project.delete.errors.failed");
    toasts.push(message, "error");
  } finally {
    deleting.value = false;
  }
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog"
    id="project-delete-dialog"
    aria-labelledby="project-delete-title"
    @close="onClose"
  >
    <div class="dialog__frame">
      <header class="dialog__head">
        <h2 class="dialog__title" id="project-delete-title">
          {{ retrying ? t("project.delete.retryTitle") : t("project.delete.title") }}
        </h2>
        <p class="dialog__meta">
          {{ deletion.projectName }} /
          {{ t("project.delete.appCount", { count: deletion.appCount }, deletion.appCount) }}
        </p>
      </header>
      <form
        class="dialog__form"
        method="post"
        :action="deletion.action"
        @submit.prevent="deleteProject"
      >
        <div class="dialog__body">
          <i18n-t keypath="project.delete.body" tag="p" class="body">
            <template #label><strong>{{ t("project.delete.deleteFilesLabel") }}</strong></template>
          </i18n-t>
          <div class="field">
            <label class="label" for="project-delete-confirm">
              {{ t("project.delete.confirmLabel", { name: deletion.confirmName }) }}
            </label>
            <input
              id="project-delete-confirm"
              v-model="confirmInput"
              class="input"
              name="confirm"
              required
              autocomplete="off"
              spellcheck="false"
              aria-describedby="project-delete-confirm-hint"
              :disabled="deleting"
            >
            <p class="hint" id="project-delete-confirm-hint">
              {{ t("project.delete.confirmHint") }}
            </p>
          </div>
          <label class="check">
            <input
              v-model="deleteFiles"
              class="checkbox"
              type="checkbox"
              name="deleteFiles"
              value="true"
              :disabled="deleting"
            >
            <span>{{ t("project.delete.deleteFilesLabel") }}</span>
          </label>
          <input type="hidden" name="return_to" :value="deletion.returnTo">
        </div>
        <footer class="dialog__foot">
          <button
            class="btn btn-ghost"
            type="button"
            data-dialog-close
            :disabled="deleting"
            @click="close"
          >
            {{ t("common.cancel") }}
          </button>
          <button
            class="btn btn-danger"
            type="submit"
            :disabled="!matches || deleting"
            :aria-busy="deleting ? 'true' : undefined"
          >
            <AppIcon name="trash" />
            {{
              deleting
                ? t("project.delete.deleting")
                : retrying
                  ? t("project.delete.retryAction")
                  : t("project.delete.action")
            }}
          </button>
        </footer>
      </form>
    </div>
  </dialog>
</template>
