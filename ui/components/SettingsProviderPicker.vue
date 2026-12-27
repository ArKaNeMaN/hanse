<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiQuery } from "../api.js";
import {
  type CatalogPickerProvider,
  MODEL_CATALOG_PROVIDERS_PATH,
  type ModelCatalogProvidersResponse,
} from "../model-catalog.js";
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

const props = defineProps<{
  open: boolean;
  labels: SettingsLabelsProps["pickers"];
  existingProviderIds: readonly string[];
}>();

const emit = defineEmits<{
  select: [providerId: string];
  close: [];
}>();

const { t } = useI18n({ useScope: "global" });

const uid = nextPickerId("provider-picker");
const dialogId = `${uid}-dialog`;
const titleId = `${uid}-title`;
const searchId = `${uid}-search`;
const listboxId = `${uid}-listbox`;
const listboxLabel = computed(() => props.labels.searchProviders);

const dialogEl = ref<HTMLDialogElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const query = ref("");
const activeIndex = ref(-1);

let previousFocus: HTMLElement | null = null;
let restoreFocus = true;
let closing = false;

const catalogQuery = useQuery<ModelCatalogProvidersResponse>({
  queryKey: ["model-catalog", "providers"],
  queryFn: () => apiQuery<ModelCatalogProvidersResponse>(MODEL_CATALOG_PROVIDERS_PATH),
  enabled: computed(() => props.open),
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
});

const data = computed<ModelCatalogProvidersResponse | null>(() => catalogQuery.data.value ?? null);
const loading = computed(
  () =>
    props.open &&
    catalogQuery.isPending.value &&
    data.value === null &&
    !catalogQuery.isError.value,
);
const failed = computed(() => catalogQuery.isError.value);
const failure = computed(() =>
  failureMessage(catalogQuery.error.value, t("settings.providerPicker.loadProvidersError")),
);
const fetching = computed(() => catalogQuery.isFetching.value);

const mergedProviders = computed<readonly CatalogPickerProvider[]>(() => {
  const seen = new Set<string>();
  const providers: CatalogPickerProvider[] = [];
  for (const provider of data.value?.providers ?? []) {
    if (seen.has(provider.id)) {
      continue;
    }
    seen.add(provider.id);
    providers.push(provider);
  }
  for (const id of props.existingProviderIds) {
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    providers.push({ id, name: id, source: "catalog" });
  }
  return providers;
});
const filteredProviders = computed<readonly CatalogPickerProvider[]>(() =>
  mergedProviders.value.filter((provider) =>
    pickerMatches(query.value, provider.name, provider.id),
  ),
);
const listboxVisible = computed(
  () => !loading.value && !failed.value && data.value !== null && mergedProviders.value.length > 0,
);
const activeDescendant = computed(() => {
  const index = activeIndex.value;
  if (!listboxVisible.value || index < 0 || index >= filteredProviders.value.length) {
    return undefined;
  }
  return pickerOptionId(uid, index);
});
const unavailable = computed(() => data.value?.status === "unavailable");

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message.length > 0
      ? error.message
      : fallback
    : fallback;
}

watch(filteredProviders, (list) => {
  if (!props.open) {
    return;
  }
  activeIndex.value = clampPickerActive(activeIndex.value, list.length);
});

watch(query, () => {
  if (!props.open) {
    return;
  }
  activeIndex.value = filteredProviders.value.length > 0 ? 0 : -1;
});

function chooseProvider(provider: CatalogPickerProvider): void {
  restoreFocus = false;
  emit("select", provider.id);
}

function onSearchKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      activeIndex.value = movePickerActive(activeIndex.value, filteredProviders.value.length, 1);
      return;
    case "ArrowUp":
      event.preventDefault();
      activeIndex.value = movePickerActive(activeIndex.value, filteredProviders.value.length, -1);
      return;
    case "Home":
      event.preventDefault();
      activeIndex.value = filteredProviders.value.length === 0 ? -1 : 0;
      return;
    case "End":
      event.preventDefault();
      activeIndex.value = filteredProviders.value.length - 1;
      return;
    case "Enter": {
      event.preventDefault();
      const provider = filteredProviders.value[activeIndex.value];
      if (provider !== undefined) {
        chooseProvider(provider);
      }
      return;
    }
    case "Escape":
      event.preventDefault();
      requestClose();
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

function requestClose(): void {
  if (closing) {
    return;
  }
  closing = true;
  const dialog = dialogEl.value;
  if (dialog?.open === true) {
    dialog.close();
  }
  restorePreviousFocus();
  emit("close");
}

function onDialogClick(event: MouseEvent): void {
  if (event.target === dialogEl.value) {
    requestClose();
  }
}

function onNativeClose(): void {
  if (!closing && props.open) {
    requestClose();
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
    @cancel.prevent="requestClose"
    @close="onNativeClose"
    @click="onDialogClick"
    @keydown.esc.prevent="requestClose"
  >
    <div class="dialog__frame target-dialog__frame">
      <header class="dialog__head">
        <h2 :id="titleId" class="dialog__title">{{ props.labels.providerDialogTitle }}</h2>
      </header>

      <p v-if="unavailable" class="target-current" role="status">
        <AppIcon name="alert-triangle" />
        {{ props.labels.unavailable }}
      </p>

      <div class="target-search">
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

      <p v-if="loading" class="target-empty" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        {{ props.labels.loading }}
      </p>

      <div v-else-if="failed" class="target-empty target-empty--error" role="alert">
        <p class="target-empty__message">{{ failure }}</p>
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          :disabled="fetching"
          @click="catalogQuery.refetch()"
        >
          <AppIcon name="refresh" />
          {{ props.labels.retry }}
        </button>
      </div>

      <template v-else>
        <p
          v-if="mergedProviders.length === 0"
          class="empty-state"
          role="status"
          data-provider-picker-empty
        >
          <span class="empty-state__body">{{ props.labels.noProviders }}</span>
        </p>
        <template v-else>
          <p
            v-if="filteredProviders.length === 0"
            class="target-empty"
            role="status"
            data-provider-picker-empty
          >
            {{ props.labels.noProviders }}
          </p>
          <!-- biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: required listbox -->
          <ul :id="listboxId" class="target-list" role="listbox" :aria-label="listboxLabel">
            <li
              v-for="(provider, index) in filteredProviders"
              :key="provider.id"
              role="presentation"
            >
              <button
                :id="pickerOptionId(uid, index)"
                class="target-option"
                type="button"
                role="option"
                :aria-selected="index === activeIndex ? 'true' : 'false'"
                @click="chooseProvider(provider)"
              >
                <span class="target-option__body">
                  <span class="target-option__label">{{ provider.name }}</span>
                  <span class="target-option__subtitle mono">{{ provider.id }}</span>
                </span>
                <span v-if="provider.source === 'custom'" class="badge">
                  {{ props.labels.customBadge }}
                </span>
              </button>
            </li>
          </ul>
        </template>
      </template>

      <footer class="dialog__foot">
        <button class="btn btn-ghost btn-sm" type="button" @click="requestClose">
          {{ props.labels.close }}
        </button>
      </footer>
    </div>
  </dialog>
</template>
