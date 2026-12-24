<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { SkillSourceView } from "../skill-sources-types.js";

const props = defineProps<{
  open: boolean;
  source: SkillSourceView | null;
  busy?: boolean;
}>();

const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n({ useScope: "global" });

const dialogEl = ref<HTMLDialogElement | null>(null);
const typed = ref("");

const matches = computed(() => props.source !== null && typed.value.trim() === props.source.slug);

function syncOpenState(open: boolean): void {
  const dialog = dialogEl.value;
  if (dialog === null) {
    return;
  }
  if (open) {
    typed.value = "";
    if (!dialog.open) {
      dialog.showModal();
    }
  } else if (dialog.open) {
    dialog.close();
  }
}

watch(() => props.open, syncOpenState);
onMounted(() => syncOpenState(props.open));

function confirm(): void {
  if (!matches.value || props.busy === true) {
    return;
  }
  emit("confirm");
}

function cancel(): void {
  if (props.busy === true) {
    return;
  }
  emit("cancel");
}
</script>

<template>
  <dialog
    ref="dialogEl"
    class="dialog skill-source-delete-dialog"
    aria-labelledby="skill-source-delete-title"
    @cancel.prevent="cancel"
  >
    <div class="dialog__frame">
      <form class="dialog__form" @submit.prevent="confirm">
        <div class="dialog__head">
          <h2 class="dialog__title" id="skill-source-delete-title">
            {{ t("skills.ui.sourceDelete.title") }}
          </h2>
          <p v-if="source !== null" class="dialog__meta mono">{{ source.name }}</p>
        </div>

        <div class="dialog__body">
          <ul class="skill-source-consequences">
            <li>{{ t("skills.ui.sourceDelete.removes") }}</li>
            <li>
              {{ t("skills.ui.sourceDelete.retained") }}
            </li>
            <li>
              {{
                t(
                  "skills.ui.sourceDelete.skillsStop",
                  { count: source?.skillCount ?? 0 },
                  source?.skillCount ?? 0,
                )
              }}
            </li>
            <li>{{ t("skills.ui.sourceDelete.localKept") }}</li>
          </ul>
          <p class="hint">
            {{ t("skills.ui.sourceDelete.disableHint") }}
          </p>
          <div class="field">
            <label class="label" for="skill-source-delete-slug">
              <i18n-t keypath="skills.ui.sourceDelete.confirmLabel" tag="span">
                <template #slug>
                  <span class="mono">{{ source?.slug }}</span>
                </template>
              </i18n-t>
            </label>
            <input
              id="skill-source-delete-slug"
              v-model="typed"
              class="input mono"
              name="slug"
              type="text"
              autocomplete="off"
              aria-describedby="skill-source-delete-hint"
            >
            <p class="hint" id="skill-source-delete-hint">
              {{ t("skills.ui.sourceDelete.confirmHint") }}
            </p>
          </div>
        </div>

        <div class="dialog__foot">
          <button class="btn btn-ghost" type="button" :disabled="busy" @click="cancel">
            {{ t("common.cancel") }}
          </button>
          <button class="btn btn-danger" type="submit" :disabled="busy || !matches">
            {{ t("skills.ui.sourceDelete.submit") }}
          </button>
        </div>
      </form>
    </div>
  </dialog>
</template>
