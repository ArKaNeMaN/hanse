<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiQuery } from "../api.js";
import type {
  CatalogPickerModel,
  CatalogPickerProvider,
  ModelPickerModelsResponse,
  ModelPickerProvidersResponse,
  ModelPickerTarget,
} from "../model-catalog.js";
import { modelPickerModelsPath, modelPickerProvidersPath } from "../model-catalog.js";
import type { SelectorOption } from "../selector-types.js";
import type { SettingsLabelsProps } from "../settings-types.js";
import AppIcon from "./AppIcon.vue";
import {
  clampPickerActive,
  movePickerActive,
  nextPickerId,
  openPickerDialog,
  pickerMatches,
  pickerOptionId,
  shouldAutofocusPickerSearch,
} from "./picker-list.js";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{
  open: boolean;
  target: ModelPickerTarget;
  labels: SettingsLabelsProps["pickers"];
  currentValue: string;
}>();

const emit = defineEmits<{
  select: [value: string];
  manual: [];
  close: [];
}>();

const { t } = useI18n({ useScope: "global" });

const uid = nextPickerId("model-picker");
const dialogId = `${uid}-dialog`;
const titleId = `${uid}-title`;
const providerSelectId = `${uid}-provider`;
const searchId = `${uid}-search`;
const listboxId = `${uid}-listbox`;
const listboxLabel = computed(() => props.labels.searchModels);

const dialogEl = ref<HTMLDialogElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const query = ref("");
const activeIndex = ref(-1);
const selectedProviderId = ref("");

let previousFocus: HTMLElement | null = null;
let restoreFocus = true;
let closing = false;

const providersQuery = useQuery<ModelPickerProvidersResponse>({
  queryKey: computed(() => [
    "model-picker",
    "providers",
    props.target.scope,
    props.target.projectId ?? "",
    props.target.appKey ?? "",
  ]),
  queryFn: () => apiQuery<ModelPickerProvidersResponse>(modelPickerProvidersPath(props.target)),
  enabled: computed(() => props.open),
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
});

const providersData = computed<ModelPickerProvidersResponse | null>(
  () => providersQuery.data.value ?? null,
);
const providers = computed<readonly CatalogPickerProvider[]>(
  () => providersData.value?.providers ?? [],
);
const hasProviders = computed(() => providers.value.length > 0);
const providersLoading = computed(
  () =>
    props.open &&
    providersQuery.isPending.value &&
    providersData.value === null &&
    !providersQuery.isError.value,
);
const providersFailed = computed(() => providersQuery.isError.value);
const providersFetching = computed(() => providersQuery.isFetching.value);
const providersFailure = computed(() =>
  failureMessage(providersQuery.error.value, t("settings.modelPicker.loadProvidersError")),
);

const selectedProvider = computed<CatalogPickerProvider | null>(
  () => providers.value.find((provider) => provider.id === selectedProviderId.value) ?? null,
);

const modelsQuery = useQuery<ModelPickerModelsResponse>({
  queryKey: computed(() => [
    "model-picker",
    "models",
    props.target.scope,
    props.target.projectId ?? "",
    props.target.appKey ?? "",
    selectedProviderId.value,
  ]),
  queryFn: () =>
    apiQuery<ModelPickerModelsResponse>(
      modelPickerModelsPath(props.target, selectedProviderId.value),
    ),
  enabled: computed(() => props.open && selectedProviderId.value.length > 0),
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
});

const modelsData = computed<ModelPickerModelsResponse | null>(() => {
  const data = modelsQuery.data.value;
  if (data === undefined || selectedProviderId.value.length === 0) {
    return null;
  }
  return data.provider.id === selectedProviderId.value ? data : null;
});
const models = computed<readonly CatalogPickerModel[]>(() => modelsData.value?.models ?? []);
const modelsLoading = computed(
  () =>
    props.open &&
    selectedProviderId.value.length > 0 &&
    modelsData.value === null &&
    modelsQuery.isPending.value &&
    !modelsQuery.isError.value,
);
const modelsFailed = computed(
  () => modelsQuery.isError.value && selectedProviderId.value.length > 0,
);
const modelsFetching = computed(() => modelsQuery.isFetching.value);
const modelsFailure = computed(() =>
  failureMessage(modelsQuery.error.value, t("settings.modelPicker.loadModelsError")),
);

const filteredModels = computed<readonly CatalogPickerModel[]>(() =>
  models.value.filter((model) => pickerMatches(query.value, model.name, model.id)),
);
const listboxVisible = computed(() => !modelsFailed.value && modelsData.value !== null);
const activeDescendant = computed(() => {
  const index = activeIndex.value;
  if (!listboxVisible.value || index < 0 || index >= filteredModels.value.length) {
    return undefined;
  }
  return pickerOptionId(uid, index);
});
const unavailable = computed(
  () => providersData.value?.status === "unavailable" || modelsData.value?.status === "unavailable",
);

function providerIdFromValue(value: string): string {
  const separator = value.indexOf("/");
  return separator > 0 ? value.slice(0, separator) : "";
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message.length > 0
      ? error.message
      : fallback
    : fallback;
}

watch(
  [providers, providersData],
  ([list, data]) => {
    if (data === null) {
      return;
    }
    if (list.length === 0) {
      selectedProviderId.value = "";
      return;
    }
    if (list.some((provider) => provider.id === selectedProviderId.value)) {
      return;
    }
    const currentProvider = providerIdFromValue(props.currentValue);
    const currentPresent =
      currentProvider.length > 0 && list.some((provider) => provider.id === currentProvider);
    selectedProviderId.value = currentPresent ? currentProvider : (list[0]?.id ?? "");
  },
  { immediate: true },
);

watch(filteredModels, (list) => {
  if (!props.open) {
    return;
  }
  activeIndex.value = clampPickerActive(activeIndex.value, list.length);
});

watch(query, () => {
  if (!props.open) {
    return;
  }
  activeIndex.value = filteredModels.value.length > 0 ? 0 : -1;
});

const providerSelectOptions = computed<readonly SelectorOption[]>(() =>
  providers.value.map((provider) => ({
    value: provider.id,
    label: provider.name,
    keywords: provider.id,
  })),
);

function onProviderSelect(value: string): void {
  selectedProviderId.value = value;
  onProviderChange();
}

function onProviderChange(): void {
  query.value = "";
  activeIndex.value = -1;
}

function selectModel(model: CatalogPickerModel): void {
  const provider = selectedProvider.value ?? modelsData.value?.provider ?? null;
  if (provider === null) {
    return;
  }
  emit("select", `${provider.id}/${model.id}`);
}

function onSearchKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      activeIndex.value = movePickerActive(activeIndex.value, filteredModels.value.length, 1);
      return;
    case "ArrowUp":
      event.preventDefault();
      activeIndex.value = movePickerActive(activeIndex.value, filteredModels.value.length, -1);
      return;
    case "Home":
      event.preventDefault();
      activeIndex.value = filteredModels.value.length === 0 ? -1 : 0;
      return;
    case "End":
      event.preventDefault();
      activeIndex.value = filteredModels.value.length - 1;
      return;
    case "Enter": {
      event.preventDefault();
      const model = filteredModels.value[activeIndex.value];
      if (model !== undefined) {
        selectModel(model);
      }
      return;
    }
    case "Escape":
      event.preventDefault();
      requestClose(false);
      return;
    default:
      return;
  }
}

function captureFocus(): void {
  if (document.activeElement instanceof HTMLElement) {
    previousFocus = document.activeElement;
  }
}

function restorePreviousFocus(): void {
  if (!restoreFocus) {
    return;
  }
  const target = previousFocus;
  previousFocus = null;
  if (target?.isConnected) {
    target.focus();
  }
}

async function openDialog(): Promise<void> {
  const dialog = dialogEl.value;
  if (dialog === null) {
    return;
  }
  closing = false;
  restoreFocus = true;
  captureFocus();
  await nextTick();
  if (!dialog.open) {
    openPickerDialog(dialog);
  }
  await nextTick();
  if (shouldAutofocusPickerSearch()) {
    searchEl.value?.focus();
  }
}

function closeDialog(): void {
  const dialog = dialogEl.value;
  if (dialog?.open === true) {
    closing = true;
    dialog.close();
  }
  restorePreviousFocus();
}

function requestClose(manualEntry: boolean): void {
  if (closing) {
    return;
  }
  closing = true;
  if (manualEntry) {
    restoreFocus = false;
  }
  const dialog = dialogEl.value;
  if (dialog?.open === true) {
    dialog.close();
  }
  restorePreviousFocus();
  if (manualEntry) {
    emit("manual");
  } else {
    emit("close");
  }
}

function onDialogClick(event: MouseEvent): void {
  if (event.target === dialogEl.value) {
    requestClose(false);
  }
}

function onNativeClose(): void {
  if (!closing && props.open) {
    requestClose(false);
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      void openDialog();
    } else {
      closeDialog();
    }
  },
);

onMounted(() => {
  if (props.open) {
    void openDialog();
  }
});

onBeforeUnmount(() => {
  const dialog = dialogEl.value;
  if (dialog?.open === true) {
    closing = true;
    dialog.close();
  }
  restorePreviousFocus();
});
</script>

<template>
  <dialog
    :id="dialogId"
    ref="dialogEl"
    class="dialog target-dialog picker-dialog"
    aria-modal="true"
    :aria-labelledby="titleId"
    @cancel.prevent="requestClose(false)"
    @close="onNativeClose"
    @click="onDialogClick"
    @keydown.esc.prevent="requestClose(false)"
  >
    <div class="dialog__frame target-dialog__frame">
      <header class="dialog__head">
        <h2 :id="titleId" class="dialog__title">{{ props.labels.modelDialogTitle }}</h2>
        <p v-if="props.currentValue.length > 0" class="dialog__meta">
          {{ props.currentValue }}
        </p>
      </header>

      <p v-if="unavailable" class="target-current" role="status">
        <AppIcon name="alert-triangle" />
        {{ props.labels.unavailable }}
      </p>

      <p v-if="providersLoading" class="target-empty" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        {{ props.labels.loading }}
      </p>

      <div v-else-if="providersFailed" class="target-empty target-empty--error" role="alert">
        <p class="target-empty__message">{{ providersFailure }}</p>
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          :disabled="providersFetching"
          @click="providersQuery.refetch()"
        >
          <AppIcon name="refresh" />
          {{ props.labels.retry }}
        </button>
      </div>

      <template v-else>
        <div v-if="hasProviders" class="field">
          <label class="label" :for="providerSelectId">{{ props.labels.providerLabel }}</label>
          <TargetSelector
            :id="providerSelectId"
            :options="providerSelectOptions"
            :value="selectedProviderId"
            full-width
            @select="onProviderSelect"
          />
        </div>

        <div v-if="hasProviders" class="target-search">
          <AppIcon name="search" class-name="target-search__icon" />
          <input
            :id="searchId"
            ref="searchEl"
            v-model="query"
            class="target-search__input"
            type="text"
            role="combobox"
            autocomplete="off"
            spellcheck="false"
            :aria-label="listboxLabel"
            :placeholder="listboxLabel"
            aria-autocomplete="list"
            :aria-expanded="listboxVisible ? 'true' : 'false'"
            :aria-controls="listboxId"
            :aria-activedescendant="activeDescendant"
            @keydown="onSearchKeydown"
          >
        </div>

        <p v-if="!hasProviders" class="empty-state" data-model-picker-empty>
          <span class="empty-state__body">{{ props.labels.noProviders }}</span>
        </p>

        <template v-else>
          <p v-if="modelsLoading" class="target-empty" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            {{ props.labels.loading }}
          </p>

          <div v-else-if="modelsFailed" class="target-empty target-empty--error" role="alert">
            <p class="target-empty__message">{{ modelsFailure }}</p>
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              :disabled="modelsFetching"
              @click="modelsQuery.refetch()"
            >
              <AppIcon name="refresh" />
              {{ props.labels.retry }}
            </button>
          </div>

          <template v-else-if="modelsData !== null">
            <p
              v-if="filteredModels.length === 0"
              class="target-empty"
              role="status"
              data-model-picker-empty
            >
              {{ props.labels.noModels }}
            </p>
            <!-- biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: required listbox -->
            <ul :id="listboxId" class="target-list" role="listbox" :aria-label="listboxLabel">
              <li v-for="(model, index) in filteredModels" :key="model.id" role="presentation">
                <button
                  :id="pickerOptionId(uid, index)"
                  class="target-option picker-option"
                  type="button"
                  role="option"
                  :aria-selected="index === activeIndex ? 'true' : 'false'"
                  @click="selectModel(model)"
                >
                  <span class="target-option__body">
                    <span class="target-option__label">{{ model.name }}</span>
                    <span v-if="model.name !== model.id" class="target-option__subtitle mono">
                      {{ model.id }}
                    </span>
                    <span class="picker-option__meta">
                      <span class="picker-option__context">
                        {{ props.labels.contextWindow }} {{ model.context }}
                      </span>
                      <span v-if="model.attachment" class="badge">
                        {{ props.labels.attachments }}
                      </span>
                      <span v-if="model.toolCall" class="badge">
                        {{ props.labels.tools }}
                      </span>
                      <span v-if="model.reasoning" class="badge">
                        {{ props.labels.reasoning }}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            </ul>
          </template>
        </template>
      </template>

      <footer class="dialog__foot">
        <button class="btn btn-ghost btn-sm" type="button" @click="requestClose(false)">
          {{ props.labels.close }}
        </button>
        <button class="btn btn-secondary btn-sm" type="button" @click="requestClose(true)">
          {{ props.labels.manualEntry }}
        </button>
      </footer>
    </div>
  </dialog>
</template>
