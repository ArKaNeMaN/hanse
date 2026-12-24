<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import type { SelectorOption } from "../selector-types.js";
import type { SettingsInterfaceProps } from "../settings-types.js";
import { useToastStore } from "../stores/toasts.js";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{ settings: SettingsInterfaceProps }>();
const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const busy = ref(false);

const form = reactive({
  locale: props.settings.locale,
  fallbackLocale: props.settings.fallbackLocale,
  fontInterface: props.settings.fontInterface,
  fontCode: props.settings.fontCode,
  codeLigatures: props.settings.codeLigatures,
});

const LOCALES = ["en", "ru"] as const;
const INTERFACE_FONTS = ["current", "system-ui"] as const;
const CODE_FONTS = ["current", "fira-code"] as const;

function localeLabel(value: string): string {
  return value === "ru" ? t("settings.languageNames.ru") : t("settings.languageNames.en");
}

function interfaceFontLabel(value: string): string {
  return value === "system-ui" ? t("settings.fonts.systemUi") : t("settings.fonts.current");
}

function codeFontLabel(value: string): string {
  return value === "fira-code" ? t("settings.fonts.firaCode") : t("settings.fonts.current");
}

const localeOptions = computed<readonly SelectorOption[]>(() =>
  LOCALES.map((value) => ({ value, label: localeLabel(value) })),
);
const interfaceFontOptions = computed<readonly SelectorOption[]>(() =>
  INTERFACE_FONTS.map((value) => ({ value, label: interfaceFontLabel(value) })),
);
const codeFontOptions = computed<readonly SelectorOption[]>(() =>
  CODE_FONTS.map((value) => ({ value, label: codeFontLabel(value) })),
);

async function save(): Promise<void> {
  if (busy.value) {
    return;
  }
  busy.value = true;
  try {
    const updates: Array<readonly [string, unknown]> = [];
    if (form.locale !== props.settings.locale) updates.push(["ui.locale", form.locale]);
    if (form.fallbackLocale !== props.settings.fallbackLocale) {
      updates.push(["ui.fallback_locale", form.fallbackLocale]);
    }
    if (form.fontInterface !== props.settings.fontInterface) {
      updates.push(["ui.font_interface", form.fontInterface]);
    }
    if (form.fontCode !== props.settings.fontCode) updates.push(["ui.font_code", form.fontCode]);
    if (form.codeLigatures !== props.settings.codeLigatures) {
      updates.push(["ui.code_ligatures", form.codeLigatures]);
    }
    if (updates.length === 0) {
      toasts.push(t("settings.interface.saved"), "success");
      return;
    }
    for (const [key, value] of updates) {
      await apiMutation("/api/settings", {
        json: { scope: "global", key, action: "set", value },
      });
    }
    window.location.assign("/settings#settings-interface");
    window.location.reload();
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("settings.interface.saveError");
    toasts.push(message, "error");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="stack" @submit.prevent="save">
    <div class="field">
      <label class="label" for="interface-locale">{{ t("settings.interface.locale") }}</label>
      <TargetSelector
        id="interface-locale"
        :options="localeOptions"
        :value="form.locale"
        full-width
        @select="(value) => (form.locale = value)"
      />
    </div>

    <div class="field">
      <label class="label" for="interface-fallback">
        {{ t("settings.interface.fallbackLocale") }}
      </label>
      <TargetSelector
        id="interface-fallback"
        :options="localeOptions"
        :value="form.fallbackLocale"
        full-width
        @select="(value) => (form.fallbackLocale = value)"
      />
    </div>

    <div class="field">
      <label class="label" for="interface-font">{{ t("settings.interface.fontInterface") }}</label>
      <TargetSelector
        id="interface-font"
        :options="interfaceFontOptions"
        :value="form.fontInterface"
        full-width
        @select="(value) => (form.fontInterface = value)"
      />
    </div>

    <div class="field">
      <label class="label" for="interface-code-font">{{ t("settings.interface.fontCode") }}</label>
      <TargetSelector
        id="interface-code-font"
        :options="codeFontOptions"
        :value="form.fontCode"
        full-width
        @select="(value) => (form.fontCode = value)"
      />
    </div>

    <label class="cluster">
      <input
        v-model="form.codeLigatures"
        class="checkbox"
        type="checkbox"
        name="code_ligatures"
        :disabled="form.fontCode !== 'fira-code'"
      >
      <span class="small">{{ t("settings.interface.codeLigatures") }}</span>
    </label>

    <div class="cluster">
      <button class="btn btn-primary" type="submit" :disabled="busy">
        {{ busy ? t("settings.interface.saving") : t("settings.interface.save") }}
      </button>
    </div>
  </form>
</template>
