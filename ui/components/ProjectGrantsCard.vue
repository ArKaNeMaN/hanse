<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { projectInitials } from "../project-initials.js";
import type { ProjectGrantsProps } from "../project-types.js";
import type { SelectorOption } from "../selector-types.js";
import { useToastStore } from "../stores/toasts.js";
import TargetSelector from "./TargetSelector.vue";

type GrantMode = "auto" | "approve";

const props = defineProps<{
  projectId: string;
  grants: ProjectGrantsProps;
  returnTo: string;
}>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const fromKey = ref("*");
const targetProjectId = ref(props.grants.targetProjects[0]?.id ?? "");
const toKey = ref("*");
const dispatchMode = ref<GrantMode>("auto");
const replyMode = ref<GrantMode>("auto");
const busy = ref(false);

const base = computed(() => `/api/projects/${encodeURIComponent(props.projectId)}/handoff-grants`);
const fromOptions = computed(() => [
  props.grants.wildcard,
  ...props.grants.fromOptions.filter((key) => key !== props.grants.wildcard),
]);
const selectedTarget = computed(() =>
  props.grants.targetProjects.find((project) => project.id === targetProjectId.value),
);
const toOptions = computed(() => [props.grants.wildcard, ...(selectedTarget.value?.appKeys ?? [])]);
const hasTargets = computed(() => props.grants.targetProjects.length > 0);

watch(
  () => props.grants.targetProjects,
  (projects) => {
    if (!projects.some((project) => project.id === targetProjectId.value)) {
      targetProjectId.value = projects[0]?.id ?? "";
      toKey.value = props.grants.wildcard;
    }
  },
);
watch(targetProjectId, () => {
  toKey.value = props.grants.wildcard;
});

function label(value: string): string {
  return value === props.grants.wildcard ? t("project.common.anyApplication") : value;
}

function modeLabel(mode: string): string {
  if (mode === "auto") return t("project.common.modes.auto");
  if (mode === "approve") return t("project.common.modes.approve");
  if (mode === "deny") return t("project.common.modes.deny");
  return mode;
}

function appOption(value: string): SelectorOption {
  return {
    value,
    label: label(value),
    initials: value === props.grants.wildcard ? null : projectInitials(value),
    icon: value === props.grants.wildcard ? "layers" : "dashboard",
  };
}

const fromSelectOptions = computed<readonly SelectorOption[]>(() =>
  fromOptions.value.map(appOption),
);
const targetProjectSelectOptions = computed<readonly SelectorOption[]>(() =>
  props.grants.targetProjects.map((project) => ({
    value: project.id,
    label: project.name,
    initials: projectInitials(project.name),
    icon: "folder",
  })),
);
const toSelectOptions = computed<readonly SelectorOption[]>(() => toOptions.value.map(appOption));
const dispatchSelectOptions = computed<readonly SelectorOption[]>(() =>
  props.grants.dispatchModes.map((mode) => ({ value: mode, label: modeLabel(mode) })),
);
const replySelectOptions = computed<readonly SelectorOption[]>(() =>
  props.grants.replyModes.map((mode) => ({ value: mode, label: modeLabel(mode) })),
);

function onFromSelect(value: string): void {
  fromKey.value = value;
}

function onTargetProjectSelect(value: string): void {
  targetProjectId.value = value;
}

function onToSelect(value: string): void {
  toKey.value = value;
}

function onDispatchSelect(value: string): void {
  const mode = props.grants.dispatchModes.find((candidate) => candidate === value);
  if (mode !== undefined) {
    dispatchMode.value = mode;
  }
}

function onReplySelect(value: string): void {
  const mode = props.grants.replyModes.find((candidate) => candidate === value);
  if (mode !== undefined) {
    replyMode.value = mode;
  }
}

function failure(error: unknown, fallback: string): void {
  const message = error instanceof ApiError || error instanceof Error ? error.message : fallback;
  toasts.push(message, "error");
}

async function saveGrant(): Promise<void> {
  if (busy.value || !hasTargets.value) return;
  busy.value = true;
  try {
    await apiMutation(base.value, {
      form: {
        from: fromKey.value,
        target_project: targetProjectId.value,
        to: toKey.value,
        dispatch_mode: dispatchMode.value,
        reply_mode: replyMode.value,
        return_to: props.returnTo,
      },
    });
    toasts.push(t("project.grants.toasts.saved"), "success");
    emit("changed");
  } catch (error) {
    failure(error, t("project.grants.errors.save"));
  } finally {
    busy.value = false;
  }
}

async function revokeGrant(from: string, targetProject: string, to: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await apiMutation(`${base.value}/delete`, {
      form: {
        from,
        target_project: targetProject,
        to,
        return_to: props.returnTo,
      },
    });
    toasts.push(t("project.grants.toasts.revoked"), "success");
    emit("changed");
  } catch (error) {
    failure(error, t("project.grants.errors.revoke"));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card" aria-labelledby="handoff-grants-title">
    <div class="card__head">
      <h2 class="card__title" id="handoff-grants-title">{{ t("project.grants.title") }}</h2>
      <span class="badge">{{
        t("project.grants.grantCount", { count: grants.outbound.length }, grants.outbound.length)
      }}</span>
    </div>
    <div class="card__body stack--tight">
      <p class="small">
        {{ t("project.grants.description") }}
      </p>

      <p v-if="grants.outbound.length === 0" class="small">
        {{ t("project.grants.outboundEmpty") }}
      </p>
      <div v-else class="table-wrap">
        <table class="table table--stack">
          <thead>
            <tr>
              <th scope="col">{{ t("project.common.colFrom") }}</th>
              <th scope="col">{{ t("project.grants.colTargetProject") }}</th>
              <th scope="col">{{ t("project.common.colTo") }}</th>
              <th scope="col">{{ t("project.common.colDispatch") }}</th>
              <th scope="col">{{ t("project.common.colReply") }}</th>
              <th scope="col"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="grant in grants.outbound" :key="grant.id">
              <td :data-label="t('project.common.colFrom')">
                <span class="mono">{{ label(grant.fromAppKey) }}</span>
              </td>
              <td :data-label="t('project.grants.colTargetProject')">
                <span class="mono" :title="grant.targetProjectId">
                  {{ grant.targetProjectName }}
                </span>
              </td>
              <td :data-label="t('project.common.colTo')">
                <span class="mono">{{ label(grant.toAppKey) }}</span>
              </td>
              <td :data-label="t('project.common.colDispatch')">
                <span class="mono">{{ grant.dispatchMode }}</span>
              </td>
              <td :data-label="t('project.common.colReply')">
                <span class="mono">{{ grant.replyMode }}</span>
              </td>
              <td data-label="" class="table__actions">
                <button
                  class="btn btn-ghost btn-sm"
                  type="button"
                  :disabled="busy"
                  @click="revokeGrant(grant.fromAppKey, grant.targetProjectId, grant.toAppKey)"
                >
                  {{ t("project.grants.revoke") }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <form class="stack--tight" method="post" :action="base" @submit.prevent="saveGrant">
        <p class="overline">{{ t("project.grants.newTitle") }}</p>
        <div class="cluster">
          <div class="field">
            <label class="label" for="handoff-grant-from">{{ t("project.common.colFrom") }}</label>
            <TargetSelector
              id="handoff-grant-from"
              :options="fromSelectOptions"
              :value="fromKey"
              :disabled="busy"
              full-width
              @select="onFromSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-grant-target-project">{{
              t("project.grants.colTargetProject")
            }}</label>
            <TargetSelector
              id="handoff-grant-target-project"
              :options="targetProjectSelectOptions"
              :value="targetProjectId"
              :placeholder="t('project.grants.noTargets')"
              :disabled="busy || !hasTargets"
              full-width
              @select="onTargetProjectSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-grant-to">{{ t("project.common.colTo") }}</label>
            <TargetSelector
              id="handoff-grant-to"
              :options="toSelectOptions"
              :value="toKey"
              :disabled="busy || !hasTargets"
              full-width
              @select="onToSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-grant-dispatch">{{
              t("project.common.colDispatch")
            }}</label>
            <TargetSelector
              id="handoff-grant-dispatch"
              :options="dispatchSelectOptions"
              :value="dispatchMode"
              :disabled="busy"
              full-width
              @select="onDispatchSelect"
            />
          </div>
          <div class="field">
            <label class="label" for="handoff-grant-reply">{{
              t("project.common.colReply")
            }}</label>
            <TargetSelector
              id="handoff-grant-reply"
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
          <button class="btn btn-secondary btn-sm" type="submit" :disabled="busy || !hasTargets">
            {{ t("project.grants.save") }}
          </button>
        </div>
      </form>

      <div class="stack--tight">
        <p class="overline">{{ t("project.grants.inboundTitle") }}</p>
        <p class="small">
          {{ t("project.grants.inboundDescription") }}
        </p>
        <p v-if="grants.inbound.length === 0" class="small">
          {{ t("project.grants.inboundEmpty") }}
        </p>
        <div v-else class="table-wrap">
          <table class="table table--stack">
            <thead>
              <tr>
                <th scope="col">{{ t("project.grants.colSourceProject") }}</th>
                <th scope="col">{{ t("project.common.colFrom") }}</th>
                <th scope="col">{{ t("project.common.colTo") }}</th>
                <th scope="col">{{ t("project.common.colDispatch") }}</th>
                <th scope="col">{{ t("project.common.colReply") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="grant in grants.inbound" :key="grant.id">
                <td :data-label="t('project.grants.colSourceProject')">
                  <span class="mono" :title="grant.sourceProjectId">
                    {{ grant.sourceProjectName }}
                  </span>
                </td>
                <td :data-label="t('project.common.colFrom')">
                  <span class="mono">{{ label(grant.fromAppKey) }}</span>
                </td>
                <td :data-label="t('project.common.colTo')">
                  <span class="mono">{{ label(grant.toAppKey) }}</span>
                </td>
                <td :data-label="t('project.common.colDispatch')">
                  <span class="mono">{{ grant.dispatchMode }}</span>
                </td>
                <td :data-label="t('project.common.colReply')">
                  <span class="mono">{{ grant.replyMode }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </section>
</template>
