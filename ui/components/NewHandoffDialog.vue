<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { projectInitials } from "../project-initials.js";
import type { NewHandoffDialogProps } from "../project-types.js";
import type { SelectorOption } from "../selector-types.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import TargetSelector from "./TargetSelector.vue";

interface HandoffCreateResponse {
  readonly ok: true;
  readonly handoffId: string;
  readonly status: "queued" | "awaiting_approval";
  readonly state: string;
}

const props = defineProps<{ dialog: NewHandoffDialogProps }>();
const emit = defineEmits<{ saved: [] }>();

const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const summaryInput = ref("");
const specInput = ref("");
const fromKey = ref<string | null>(null);
const toKey = ref<string | null>(null);
const requiresApproval = ref(true);
const creating = ref(false);
const dialogEl = ref<HTMLDialogElement | null>(null);

const appSelectOptions = computed<readonly SelectorOption[]>(() =>
  props.dialog.appOptions.map((appKey) => ({
    value: appKey,
    label: appKey,
    initials: projectInitials(appKey),
    icon: "dashboard",
  })),
);
const appSelectPlaceholder = computed(() =>
  props.dialog.appOptions.length === 0
    ? t("project.newHandoff.noApps")
    : t("project.newHandoff.chooseApp"),
);

function onFromSelect(value: string): void {
  fromKey.value = value;
}

function onToSelect(value: string): void {
  toKey.value = value;
}

function open(): void {
  summaryInput.value = "";
  specInput.value = "";
  fromKey.value = props.dialog.fromKey;
  toKey.value = props.dialog.toKey;
  requiresApproval.value = true;
  if (dialogEl.value !== null && !dialogEl.value.open) {
    dialogEl.value.showModal();
  }
}

function close(): void {
  if (!creating.value) {
    dialogEl.value?.close();
  }
}

function onClose(): void {
  if (!creating.value) {
    summaryInput.value = "";
    specInput.value = "";
  }
}

function createHandoff(): void {
  const summary = summaryInput.value.trim();
  if (
    summary.length === 0 ||
    creating.value ||
    props.dialog.disabled ||
    fromKey.value === null ||
    toKey.value === null
  ) {
    return;
  }
  creating.value = true;
  void apiMutation<HandoffCreateResponse>(props.dialog.action, {
    form: {
      summary,
      from: fromKey.value,
      to: toKey.value,
      spec: specInput.value,
      ...(requiresApproval.value ? { requires_approval: "1" } : {}),
      project: props.dialog.projectId,
      return_to: props.dialog.returnTo,
    },
  })
    .then((result) => {
      toasts.push(
        result.status === "awaiting_approval"
          ? t("project.newHandoff.toasts.awaitingApproval")
          : t("project.newHandoff.toasts.created"),
        "success",
      );
      emit("saved");
      dialogEl.value?.close();
    })
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "handoff_exists") {
        toasts.push(t("project.newHandoff.toasts.exists"), "success");
        emit("saved");
        dialogEl.value?.close();
        return;
      }
      const message =
        error instanceof ApiError || error instanceof Error
          ? error.message
          : t("project.newHandoff.errors.create");
      toasts.push(message, "error");
    })
    .finally(() => {
      creating.value = false;
    });
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialogEl"
    class="dialog"
    id="new-handoff"
    aria-labelledby="new-handoff-title"
    @close="onClose"
  >
    <div class="dialog__frame">
      <header class="dialog__head">
        <h2 class="dialog__title" id="new-handoff-title">{{ t("project.newHandoff.title") }}</h2>
        <p class="dialog__meta">
          {{ dialog.projectName }} /
          {{
            t(
              "project.newHandoff.appCount",
              { count: dialog.appOptions.length },
              dialog.appOptions.length,
            )
          }}
        </p>
      </header>
      <form
        class="dialog__form"
        method="post"
        :action="dialog.action"
        @submit.prevent="createHandoff"
      >
        <div class="dialog__body">
          <div class="field">
            <label class="label" for="handoff-summary">{{
              t("project.newHandoff.summaryLabel")
            }}</label>
            <input
              id="handoff-summary"
              v-model="summaryInput"
              class="input"
              name="summary"
              required
              autocomplete="off"
              :placeholder="t('project.newHandoff.summaryPlaceholder')"
              aria-describedby="handoff-summary-hint"
              :disabled="creating"
            >
            <p class="hint" id="handoff-summary-hint">
              {{ t("project.newHandoff.summaryHint") }}
            </p>
          </div>
          <div class="field">
            <label class="label" for="handoff-from">{{ t("project.newHandoff.fromLabel") }}</label>
            <TargetSelector
              id="handoff-from"
              :options="appSelectOptions"
              :value="fromKey ?? ''"
              :placeholder="appSelectPlaceholder"
              :disabled="dialog.disabled || creating"
              full-width
              @select="onFromSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-to">{{ t("project.newHandoff.toLabel") }}</label>
            <TargetSelector
              id="handoff-to"
              :options="appSelectOptions"
              :value="toKey ?? ''"
              :placeholder="appSelectPlaceholder"
              :disabled="dialog.disabled || creating"
              full-width
              @select="onToSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-spec">{{ t("project.newHandoff.specLabel") }}</label>
            <textarea
              id="handoff-spec"
              v-model="specInput"
              class="textarea"
              name="spec"
              :placeholder="t('project.newHandoff.specPlaceholder')"
              aria-describedby="handoff-spec-hint"
              :disabled="creating"
            ></textarea>
            <p class="hint" id="handoff-spec-hint">
              {{ t("project.newHandoff.specHint") }}
            </p>
          </div>
          <label class="check">
            <input
              v-model="requiresApproval"
              class="checkbox"
              type="checkbox"
              name="requires_approval"
              value="1"
              :disabled="creating"
            >
            <span>{{ t("project.newHandoff.requiresApproval") }}</span>
          </label>
          <p v-if="dialog.disabled" class="hint">
            {{ t("project.newHandoff.disabledHint") }}
          </p>
          <input type="hidden" name="project" :value="dialog.projectId">
          <input type="hidden" name="return_to" :value="dialog.returnTo">
        </div>
        <footer class="dialog__foot">
          <button
            class="btn btn-ghost"
            type="button"
            data-dialog-close
            :disabled="creating"
            @click="close"
          >
            {{ t("common.cancel") }}
          </button>
          <button
            class="btn btn-primary"
            type="submit"
            :disabled="dialog.disabled || creating"
            :aria-busy="creating ? 'true' : undefined"
          >
            <AppIcon name="branch" />
            {{ creating ? t("project.newHandoff.creating") : t("project.newHandoff.submit") }}
          </button>
        </footer>
      </form>
    </div>
  </dialog>
</template>
