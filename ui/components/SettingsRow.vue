<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { SelectorOption } from "../selector-types.js";
import type { SettingsProps, SettingsRowActionProps, SettingsRowProps } from "../settings-types.js";
import { rowTrace as buildRowTrace, showsRestartMarker } from "../settings-view.js";
import AppIcon from "./AppIcon.vue";
import SettingsModelPicker from "./SettingsModelPicker.vue";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{
  row: SettingsRowProps;
  settings: SettingsProps;
  busy: boolean;
  saveLabel: string;
  inheritLabel: string;
  clearLabel: string;
}>();

const emit = defineEmits<{
  set: [row: SettingsRowProps, value: unknown];
  inherit: [row: SettingsRowProps];
  clear: [row: SettingsRowProps];
  dirty: [row: SettingsRowProps];
}>();

const { t } = useI18n({ useScope: "global" });

const textValue = ref("");
const selectValue = ref("");
const numberValue = ref("");
const driverValue = ref("");
const driverValues = reactive<Record<string, string>>({});
const driverChecks = reactive<Record<string, boolean>>({});
const error = ref<string | null>(null);
const modelPickerOpen = ref(false);
const manualMode = ref(false);
const textInputEl = ref<HTMLInputElement | null>(null);

const isModelRow = computed(() => props.row.kind === "model" && props.row.text !== null);
const trace = computed(() => buildRowTrace(props.row, props.settings.scope.scope));
const restartMarker = computed(() => showsRestartMarker(props.settings, props.row));

const driverSelectOptions = computed<readonly SelectorOption[]>(() => {
  const driver = props.row.driver;
  if (driver === null) {
    return [];
  }
  const options: SelectorOption[] = [];
  if (driver.placeholder !== null) {
    options.push({
      value: driver.placeholder.value,
      label: driver.placeholder.label,
      disabled: driver.placeholder.disabled,
    });
  }
  for (const option of driver.options) {
    options.push({ value: option.value, label: option.label, disabled: option.disabled });
  }
  return options;
});

const selectSelectOptions = computed<readonly SelectorOption[]>(() => {
  const select = props.row.select;
  if (select === null) {
    return [];
  }
  const options: SelectorOption[] = [];
  if (select.placeholder !== null) {
    options.push({
      value: select.placeholder.value,
      label: select.placeholder.label,
      disabled: select.placeholder.disabled,
    });
  }
  for (const option of select.options) {
    options.push({ value: option.value, label: option.label, disabled: option.disabled });
  }
  return options;
});

function onDriverSelect(value: string): void {
  driverValue.value = value;
  emit("dirty", props.row);
}

function onSelectChange(value: string): void {
  selectValue.value = value;
  emit("dirty", props.row);
}

function selectedOption(row: SettingsRowProps): string {
  const driver = row.driver;
  if (driver === null) {
    return "";
  }
  return driver.options.find((option) => option.selected)?.value ?? "";
}

function resync(): void {
  const row = props.row;
  textValue.value = row.text?.value ?? "";
  numberValue.value = row.number?.value ?? "";
  driverValue.value = selectedOption(row);
  selectValue.value = row.select?.options.find((option) => option.selected)?.value ?? "";
  for (const key of Object.keys(driverValues)) {
    delete driverValues[key];
  }
  for (const key of Object.keys(driverChecks)) {
    delete driverChecks[key];
  }
  for (const field of row.driver?.fields ?? []) {
    driverValues[field.name] = field.value;
    driverChecks[field.name] = field.checked;
  }
  error.value = null;
}

watch(
  () => [
    props.row,
    props.row.own.state,
    props.row.effectiveText,
    props.row.sourceLine,
    props.row.text?.value,
    props.row.number?.value,
    Boolean(props.row.driver?.showFields),
  ],
  resync,
  { immediate: true },
);

function openModelPicker(): void {
  modelPickerOpen.value = true;
}

function onModelSelected(value: string): void {
  textValue.value = value;
  modelPickerOpen.value = false;
  emit("dirty", props.row);
}

function showManualEntry(): void {
  modelPickerOpen.value = false;
  manualMode.value = true;
  void nextTick().then(() => textInputEl.value?.focus());
}

function toggleManualEntry(): void {
  if (manualMode.value) {
    manualMode.value = false;
    return;
  }
  showManualEntry();
}

function actionHint(action: SettingsRowActionProps | null): string | null {
  if (action === null) {
    return null;
  }
  return action.reason ?? action.warning ?? null;
}

function submitSet(): void {
  if (props.busy) {
    return;
  }
  error.value = null;
  const row = props.row;
  if (row.driver !== null) {
    if (driverValue.value === "builtin") {
      emit("set", row, { driver: "builtin" });
      return;
    }
    if (driverValue.value !== "deepseek") {
      error.value = t("settings.row.chooseDriver");
      return;
    }
    const options: Record<string, unknown> = {};
    for (const field of row.driver.fields) {
      if (field.type === "checkbox") {
        if (driverChecks[field.name] === true) {
          options[field.name] = true;
        }
        continue;
      }
      const raw = String(driverValues[field.name] ?? "").trim();
      if (raw.length === 0) {
        if (field.required) {
          error.value = t("settings.row.fieldRequired", { label: field.label });
          return;
        }
        continue;
      }
      if (field.type === "number") {
        const numeric = Number(raw);
        if (!Number.isFinite(numeric)) {
          error.value = t("settings.row.fieldMustBeNumber", { label: field.label });
          return;
        }
        options[field.name] = numeric;
      } else {
        options[field.name] = raw;
      }
    }
    emit("set", row, { driver: "deepseek", options });
    return;
  }
  if (row.select !== null) {
    if (selectValue.value !== "true" && selectValue.value !== "false") {
      error.value = t("settings.row.chooseValue");
      return;
    }
    emit("set", row, selectValue.value === "true");
    return;
  }
  if (row.number !== null) {
    const raw = String(numberValue.value ?? "").trim();
    if (raw.length === 0) {
      error.value = t("settings.row.enterValue");
      return;
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric < row.number.min || numeric > row.number.max) {
      error.value = t("settings.row.numberRange", {
        min: row.number.min,
        max: row.number.max,
      });
      return;
    }
    emit("set", row, numeric);
    return;
  }
  if (row.text !== null) {
    const value = textValue.value;
    if (row.text.required && value.trim().length === 0) {
      error.value = t("settings.row.enterValue");
      return;
    }
    emit("set", row, value);
  }
}

const showInherit = computed(
  () => props.row.actions.inherit !== null && props.row.own.state === "set",
);
</script>

<template>
  <details class="setting-row setting-row--console" :id="row.id">
    <summary class="setting-row__summary">
      <span class="setting-row__main">
        <span class="setting-row__title">{{ row.title }}</span>
        <span v-if="row.hint !== null" class="hint setting-row__hint">{{ row.hint }}</span>
      </span>
      <span class="setting-row__effective setting-row__effective--stack">
        <span class="mono">{{ row.effectiveText }}</span>
        <span class="row-meta">
          <span class="row-prov">{{ row.sourceLine }}</span>
          <span class="row-trace" aria-hidden="true">
            <span
              v-for="step in trace.steps"
              :key="step.scope"
              class="trace-step"
              :class="{
                'is-set': step.state === 'filled',
                'is-cleared': step.state === 'cleared',
                'is-win': step.winning,
              }"
            >
              {{ step.letter }}
            </span>
          </span>
          <span v-if="restartMarker" class="row-pending" :title="t('settings.row.restartRequired')">
            <AppIcon name="refresh" />
            <span class="sr-only">{{ t("settings.row.restartRequired") }}</span>
          </span>
          <span class="sr-only">{{ trace.text }}</span>
        </span>
      </span>
      <span class="setting-row__chevron"><AppIcon name="chevron-down" /></span>
    </summary>
    <div class="setting-row__body">
      <p v-for="warning in row.warnings" :key="warning" class="field-error" role="alert">
        <AppIcon name="alert-triangle" />{{ warning }}
      </p>
      <p v-if="row.inheritedNote !== null" class="hint">{{ row.inheritedNote }}</p>

      <form
        class="setting-row__form"
        @submit.prevent="submitSet"
        @input="emit('dirty', row)"
        @change="emit('dirty', row)"
      >
        <template v-if="row.text !== null">
          <div v-if="isModelRow" class="field">
            <label class="label" :for="`${row.id}-value`">{{ row.title }}</label>
            <div class="cluster">
              <button class="btn btn-secondary btn-sm" type="button" @click="openModelPicker">
                {{ settings.labels.pickers.chooseModel }}
              </button>
              <button
                class="btn btn-ghost btn-sm"
                type="button"
                :aria-expanded="manualMode ? 'true' : 'false'"
                @click="toggleManualEntry"
              >
                {{ settings.labels.pickers.manualEntry }}
              </button>
            </div>
            <p v-if="!manualMode" class="hint">
              <span class="mono">{{ textValue.length > 0 ? textValue : row.effectiveText }}</span>
            </p>
            <template v-if="manualMode">
              <input
                :id="`${row.id}-value`"
                ref="textInputEl"
                v-model="textValue"
                class="input"
                name="value"
                type="text"
                :list="row.text.listId ?? undefined"
                :placeholder="row.text.placeholder"
                :required="row.text.required"
                :autocomplete="row.text.autocomplete ?? 'off'"
              >
              <datalist v-if="row.text.listId !== null" :id="row.text.listId">
                <option v-for="option in row.text.options" :key="option" :value="option"></option>
              </datalist>
            </template>
          </div>
          <div v-else class="field">
            <label class="label" :for="`${row.id}-value`">{{ row.title }}</label>
            <input
              :id="`${row.id}-value`"
              v-model="textValue"
              class="input"
              name="value"
              type="text"
              :list="row.text.listId ?? undefined"
              :placeholder="row.text.placeholder"
              :required="row.text.required"
              :autocomplete="row.text.autocomplete ?? 'off'"
            >
            <datalist v-if="row.text.listId !== null" :id="row.text.listId">
              <option v-for="option in row.text.options" :key="option" :value="option"></option>
            </datalist>
          </div>
        </template>

        <template v-else-if="row.driver !== null">
          <div class="field">
            <label class="label" :for="`${row.id}-driver`">{{
              t("settings.row.driverLabel")
            }}</label>
            <TargetSelector
              :id="`${row.id}-driver`"
              :options="driverSelectOptions"
              :value="driverValue"
              full-width
              @select="onDriverSelect"
            />
          </div>
          <div v-if="driverValue === 'deepseek'" class="stack--tight">
            <div v-for="field in row.driver.fields" :key="field.name" class="field">
              <label
                v-if="field.type !== 'checkbox'"
                class="label"
                :for="`${row.id}-${field.name}`"
              >
                {{ field.label }}
              </label>
              <input
                v-if="field.type === 'checkbox'"
                :id="`${row.id}-${field.name}`"
                v-model="driverChecks[field.name]"
                class="checkbox"
                type="checkbox"
                :name="field.name"
              >
              <input
                v-else
                :id="`${row.id}-${field.name}`"
                v-model="driverValues[field.name]"
                class="input"
                :name="field.name"
                :type="field.type"
                :min="field.min ?? undefined"
                :max="field.max ?? undefined"
                :placeholder="field.placeholder ?? undefined"
                :required="field.required"
              >
              <span v-if="field.type === 'checkbox'" class="small">{{ field.label }}</span>
            </div>
          </div>
        </template>

        <template v-else-if="row.select !== null">
          <div class="field">
            <label class="label" :for="`${row.id}-value`">{{ row.title }}</label>
            <TargetSelector
              :id="`${row.id}-value`"
              :options="selectSelectOptions"
              :value="selectValue"
              :data-selected-value="selectValue"
              full-width
              @select="onSelectChange"
            />
          </div>
        </template>

        <template v-else-if="row.number !== null">
          <div class="field">
            <label class="label" :for="`${row.id}-value`">{{ row.title }}</label>
            <input
              :id="`${row.id}-value`"
              v-model="numberValue"
              class="input"
              name="value"
              type="number"
              :min="row.number.min"
              :max="row.number.max"
              :step="row.number.step"
              :placeholder="row.number.placeholder"
              :required="row.number.required"
            >
          </div>
        </template>

        <p v-if="error !== null" class="field-error" role="alert">{{ error }}</p>

        <div class="setting-row__actions">
          <button
            v-if="showInherit && row.actions.inherit !== null"
            class="btn btn-secondary btn-sm"
            type="button"
            :disabled="busy || !row.actions.inherit.enabled"
            :title="row.actions.inherit.reason ?? t('settings.row.inheritTitle')"
            @click="emit('inherit', row)"
          >
            {{ inheritLabel }}
          </button>
          <button
            v-if="row.actions.clear !== null"
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="busy || !row.actions.clear.enabled"
            :title="row.actions.clear.reason ?? t('settings.row.clearTitle')"
            @click="emit('clear', row)"
          >
            {{ clearLabel }}
          </button>
          <button class="btn btn-primary btn-sm" type="submit" :disabled="busy">
            {{ saveLabel }}
          </button>
        </div>
        <p
          v-if="showInherit && actionHint(row.actions.inherit) !== null"
          class="hint setting-row__reason"
        >
          {{ actionHint(row.actions.inherit) }}
        </p>
        <p v-if="actionHint(row.actions.clear) !== null" class="hint setting-row__reason">
          {{ actionHint(row.actions.clear) }}
        </p>
      </form>
      <SettingsModelPicker
        v-if="modelPickerOpen"
        :open="true"
        :target="settings.scope"
        :labels="settings.labels.pickers"
        :current-value="textValue"
        @select="onModelSelected"
        @manual="showManualEntry"
        @close="modelPickerOpen = false"
      />
    </div>
  </details>
</template>
