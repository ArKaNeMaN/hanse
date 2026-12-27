<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { projectInitials } from "../project-initials.js";
import type { HandoffDispatchMode, HandoffReplyMode, ProjectPolicy } from "../project-types.js";
import type { SelectorOption } from "../selector-types.js";
import { useToastStore } from "../stores/toasts.js";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{
  projectId: string;
  policy: ProjectPolicy;
  returnTo: string;
}>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const fromKey = ref("*");
const toKey = ref("*");
const dispatchMode = ref<HandoffDispatchMode>("auto");
const replyMode = ref<HandoffReplyMode>("auto");
const busy = ref(false);

const base = computed(() => `/api/projects/${encodeURIComponent(props.projectId)}/handoff-policy`);
const label = (value: string): string =>
  value === "*" ? t("project.common.anyApplication") : value;

function modeLabel(mode: string): string {
  if (mode === "auto") return t("project.common.modes.auto");
  if (mode === "approve") return t("project.common.modes.approve");
  if (mode === "deny") return t("project.common.modes.deny");
  return mode;
}

const appSelectOptions = computed<readonly SelectorOption[]>(() => [
  { value: "*", label: t("project.common.anyApplication"), icon: "layers" },
  ...props.policy.appOptions.map((appKey) => ({
    value: appKey,
    label: appKey,
    initials: projectInitials(appKey),
    icon: "dashboard",
  })),
]);
const dispatchSelectOptions = computed<readonly SelectorOption[]>(() =>
  props.policy.dispatchModes.map((mode) => ({ value: mode, label: modeLabel(mode) })),
);
const replySelectOptions = computed<readonly SelectorOption[]>(() =>
  props.policy.replyModes.map((mode) => ({ value: mode, label: modeLabel(mode) })),
);

function onFromSelect(value: string): void {
  fromKey.value = value;
}

function onToSelect(value: string): void {
  toKey.value = value;
}

function onDispatchSelect(value: string): void {
  const mode = props.policy.dispatchModes.find((candidate) => candidate === value);
  if (mode !== undefined) {
    dispatchMode.value = mode;
  }
}

function onReplySelect(value: string): void {
  const mode = props.policy.replyModes.find((candidate) => candidate === value);
  if (mode !== undefined) {
    replyMode.value = mode;
  }
}

function failure(error: unknown, fallback: string): void {
  const message = error instanceof ApiError || error instanceof Error ? error.message : fallback;
  toasts.push(message, "error");
}

async function saveRule(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await apiMutation(base.value, {
      form: {
        from: fromKey.value,
        to: toKey.value,
        dispatch_mode: dispatchMode.value,
        reply_mode: replyMode.value,
        return_to: props.returnTo,
      },
    });
    toasts.push(t("project.policy.toasts.saved"), "success");
    emit("changed");
  } catch (error) {
    failure(error, t("project.policy.errors.save"));
  } finally {
    busy.value = false;
  }
}

async function deleteRule(from: string, to: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await apiMutation(`${base.value}/delete`, {
      form: { from, to, return_to: props.returnTo },
    });
    toasts.push(t("project.policy.toasts.deleted"), "success");
    emit("changed");
  } catch (error) {
    failure(error, t("project.policy.errors.delete"));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card" aria-labelledby="handoff-policy-title">
    <div class="card__head">
      <h2 class="card__title" id="handoff-policy-title">{{ t("project.policy.title") }}</h2>
      <span class="badge">{{
        t("project.policy.ruleCount", { count: policy.rules.length }, policy.rules.length)
      }}</span>
    </div>
    <div class="card__body stack--tight">
      <i18n-t keypath="project.policy.description" tag="p" class="small">
        <template #dispatch><span class="mono">{{ t("project.policy.autoValue") }}</span></template>
        <template #reply><span class="mono">{{ t("project.policy.autoValue") }}</span></template>
      </i18n-t>

      <p v-if="policy.rules.length === 0" class="small">
        {{ t("project.policy.empty") }}
      </p>
      <div v-else class="table-wrap">
        <table class="table table--stack">
          <thead>
            <tr>
              <th scope="col">{{ t("project.common.colFrom") }}</th>
              <th scope="col">{{ t("project.common.colTo") }}</th>
              <th scope="col">{{ t("project.common.colDispatch") }}</th>
              <th scope="col">{{ t("project.common.colReply") }}</th>
              <th scope="col"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="rule in policy.rules" :key="rule.id">
              <td :data-label="t('project.common.colFrom')">
                <span class="mono">{{ label(rule.fromAppKey) }}</span>
              </td>
              <td :data-label="t('project.common.colTo')">
                <span class="mono">{{ label(rule.toAppKey) }}</span>
              </td>
              <td :data-label="t('project.common.colDispatch')">
                <span class="mono">{{ rule.dispatchMode }}</span>
              </td>
              <td :data-label="t('project.common.colReply')">
                <span class="mono">{{ rule.replyMode }}</span>
              </td>
              <td data-label="" class="table__actions">
                <button
                  class="btn btn-ghost btn-sm"
                  type="button"
                  :disabled="busy"
                  @click="deleteRule(rule.fromAppKey, rule.toAppKey)"
                >
                  {{ t("project.policy.delete") }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <form class="stack--tight" method="post" :action="base" @submit.prevent="saveRule">
        <div class="cluster">
          <div class="field">
            <label class="label" for="handoff-policy-from">{{ t("project.common.colFrom") }}</label>
            <TargetSelector
              id="handoff-policy-from"
              :options="appSelectOptions"
              :value="fromKey"
              :disabled="busy"
              full-width
              @select="onFromSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-policy-to">{{ t("project.common.colTo") }}</label>
            <TargetSelector
              id="handoff-policy-to"
              :options="appSelectOptions"
              :value="toKey"
              :disabled="busy"
              full-width
              @select="onToSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-policy-dispatch">{{
              t("project.common.colDispatch")
            }}</label>
            <TargetSelector
              id="handoff-policy-dispatch"
              :options="dispatchSelectOptions"
              :value="dispatchMode"
              :disabled="busy"
              full-width
              @select="onDispatchSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-policy-reply">{{
              t("project.common.colReply")
            }}</label>
            <TargetSelector
              id="handoff-policy-reply"
              :options="replySelectOptions"
              :value="replyMode"
              :disabled="busy"
              full-width
              @select="onReplySelect"
            />
          </div>
        </div>
        <input type="hidden" name="return_to" :value="returnTo">
        <div class="cluster">
          <button class="btn btn-secondary btn-sm" type="submit" :disabled="busy">
            {{ t("project.policy.save") }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>
