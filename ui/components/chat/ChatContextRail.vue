<script setup lang="ts">
/**
 * Context rail: application, previews, context/compact, plan/todo, saved permissions, handoffs,
 * restart pending, and policy warnings. It owns no polling or network reads; every action is emitted
 * to `ChatPage`, which already owns those stores. SSH approval cards live inline in the thread.
 */
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  autoCompactText,
  contextChipLabel,
  contextDetail,
  contextErrorText,
  contextMeterPercent,
  contextStateClass,
  contextSummary,
} from "../../../assets/chat-core.js";
import type { ContextSnapshot } from "../../../src/opencode/context.js";
import type { NormalizedSavedPermission, NormalizedTodo } from "../../../src/opencode/prompts.js";
import type { PreviewView } from "../../../src/preview/types.js";
import { type ChatCapabilities, supports } from "../../../src/shared/chat-contract.js";
import type { ChatResponse } from "../../chat/types.js";
import { currentUiLocale, translate } from "../../i18n/index.js";
import AppIcon from "../AppIcon.vue";

const props = defineProps<{
  view: ChatResponse;
  sessionId: string | null;
  snapshot: ContextSnapshot | null;
  todos: readonly NormalizedTodo[];
  todosTruncated?: boolean;
  previews: readonly PreviewView[];
  savedPermissions: readonly NormalizedSavedPermission[];
  policyWarnings: readonly string[];
  compactBusy: boolean;
  compactError: string | null;
  deletionPending: boolean;
  capabilities?: ChatCapabilities;
}>();

const { t } = useI18n({ useScope: "global" });
function can(id: string): boolean {
  return props.capabilities === undefined || supports(props.capabilities, id);
}
const canAppIdentity = computed(
  () => can("target.settings") || can("target.ide") || can("target.processLifecycle"),
);
const canIde = computed(() => can("target.ide"));
const canSettings = computed(() => can("target.settings"));
const canProcess = computed(() => can("target.processLifecycle"));
const canPreviews = computed(() => can("target.previews"));
const canContext = computed(() => can("context.usage") || can("context.compaction"));
const canContextUsage = computed(() => can("context.usage"));
const canCompact = computed(() => can("context.compaction"));
const canTodo = computed(() => can("context.todo"));
const canSaved = computed(() => can("interactions.savedPermissions"));
const canHandoffs = computed(() => can("target.handoffs"));
const emit = defineEmits<{
  close: [];
  collapse: [];
  compact: [];
  restart: [];
  "close-preview": [key: string];
  "revoke-saved": [id: string];
  "dismiss-policy": [warning: string];
}>();

const confirmCompact = ref(false);
const revokeConfirm = ref<string | null>(null);

const percent = computed(() => contextMeterPercent(props.snapshot));
const contextState = computed(() => contextStateClass(props.snapshot));
const summary = computed(() => contextSummary(props.snapshot, translate, currentUiLocale()));
const detail = computed(() => contextDetail(props.snapshot, translate, currentUiLocale()));
const chipLabel = computed(() => contextChipLabel(props.snapshot, translate, currentUiLocale()));
const autoText = computed(() => autoCompactText(props.snapshot, translate));
const contextError = computed(() =>
  props.snapshot?.lastError === null || props.snapshot?.lastError === undefined
    ? null
    : contextErrorText(props.snapshot.lastError, translate),
);

const lastHandoff = computed(() => props.view.handoffs[0] ?? null);

const RUNTIME_STATE_KEYS: Readonly<Record<string, string>> = {
  starting: "common.status.starting",
  running: "common.status.running",
  stopped: "common.status.stopped",
  error: "common.status.error",
};
const HANDOFF_STATE_KEYS: Readonly<Record<string, string>> = {
  queued: "common.status.queued",
  awaiting_approval: "common.status.awaitingApproval",
  dispatching: "common.status.dispatching",
  in_progress: "common.status.inProgress",
  delivered: "common.status.delivered",
  rejected: "common.status.rejected",
  failed: "common.status.failed",
  expired: "common.status.expired",
  cancelled: "common.status.cancelled",
  waiting: "chat.context.handoffWaiting",
};

function stateLabel(state: string | undefined, keys: Readonly<Record<string, string>>): string {
  if (state === undefined || state.length === 0) return "";
  const key = keys[state];
  return key === undefined ? state : t(key);
}

const todoCounts = computed(() => {
  const counts = { completed: 0, total: 0, active: 0 };
  for (const todo of props.todos) {
    if (todo.status === "cancelled") continue;
    counts.total += 1;
    if (todo.status === "completed") counts.completed += 1;
    else if (todo.status === "in_progress") counts.active += 1;
  }
  return counts;
});

const compactReason = computed<string | null>(() => {
  if (props.sessionId === null) return t("chat.context.compact.startSession");
  if (props.compactBusy) return t("chat.context.compact.starting");
  if (props.snapshot === null) return t("chat.context.compact.loading");
  if (props.snapshot.state === "compacting") return t("chat.context.compact.inProgress");
  if (props.snapshot.topLevel === false) return t("chat.context.compact.topLevelOnly");
  if (props.snapshot.status === "busy") return t("chat.context.compact.waitFinish");
  if (props.snapshot.status === "retry") return t("chat.context.compact.waitRetry");
  if (props.snapshot.activeChildren === true) return t("chat.context.compact.waitChildren");
  if (props.snapshot.pendingTask === true) return t("chat.context.compact.waitTask");
  if (props.snapshot.model === null) return t("chat.context.compact.noModel");
  if (props.deletionPending) return t("chat.context.compact.deletionPending");
  return null;
});

const compactDisabled = computed(() => compactReason.value !== null);

function todoStatus(status: string): { icon: string; label: string } {
  switch (status) {
    case "completed":
      return { icon: "check", label: t("chat.context.todo.done") };
    case "in_progress":
      return { icon: "activity", label: t("chat.context.todo.now") };
    case "cancelled":
      return { icon: "slash", label: t("chat.context.todo.dropped") };
    default:
      return { icon: "clock", label: t("chat.context.todo.pending") };
  }
}

function startCompact(): void {
  if (compactDisabled.value) return;
  confirmCompact.value = true;
}

function applyCompact(): void {
  confirmCompact.value = false;
  emit("compact");
}

function requestRevoke(id: string): void {
  if (props.deletionPending) return;
  if (revokeConfirm.value === id) {
    revokeConfirm.value = null;
    emit("revoke-saved", id);
    return;
  }
  revokeConfirm.value = id;
}
</script>

<template>
  <aside
    class="chat-context"
    id="chat-context"
    data-chat-context-rail
    :aria-label="t('chat.context.title')"
  >
    <div class="chat-pane-head">
      <span class="overline">{{ t("chat.context.title") }}</span>
      <div class="cluster">
        <button
          class="btn btn-ghost btn-icon btn-sm chat-context-collapse"
          type="button"
          data-chat-context-collapse
          :aria-label="t('chat.context.hide')"
          :title="t('chat.context.hide')"
          aria-controls="chat-context"
          aria-expanded="true"
          @click="emit('collapse')"
        >
          <AppIcon name="panel-left" />
        </button>
        <button
          class="btn btn-ghost btn-icon btn-sm chat-context-close"
          type="button"
          data-chat-context-close
          :aria-label="t('chat.context.close')"
          @click="emit('close')"
        >
          <AppIcon name="x" />
        </button>
      </div>
    </div>

    <div class="chat-context__body">
      <section
        v-if="canAppIdentity"
        class="chat-context__section"
        aria-labelledby="context-app-title"
      >
        <div class="summary-row">
          <p class="overline">{{ t("chat.context.application") }}</p>
          <span class="status" :data-state="view.runtime.state">
            {{ stateLabel(view.runtime.state, RUNTIME_STATE_KEYS) }}
          </span>
        </div>
        <h2 class="h3" id="context-app-title">
          <a :href="`/projects/${encodeURIComponent(view.app.projectId)}`">{{
            view.app.projectName
          }}</a>
          / {{ view.app.appKey }}
        </h2>
        <div class="cluster">
          <a
            v-if="canIde"
            class="btn btn-secondary btn-sm"
            :href="view.links.ide"
            target="_blank"
            rel="noreferrer"
          >
            <AppIcon name="external" />{{ t("chat.context.openIde") }}
          </a>
          <a v-if="canSettings" class="btn btn-ghost btn-sm" :href="view.links.app">{{
            t("chat.context.application")
          }}</a>
          <a
            v-if="canSettings"
            class="btn btn-ghost btn-sm"
            :href="
              view.pendingRestart ? `${view.links.settings}#settings-restart` : view.links.settings
            "
          >
            <AppIcon name="settings" />{{ t("chat.context.settings") }}
          </a>
        </div>

        <div
          v-if="canProcess && view.pendingRestart"
          class="stack--tight"
          data-chat-restart-pending
        >
          <div class="cluster">
            <span class="badge badge-warning">{{ t("chat.context.restartRequired") }}</span>
            <span class="small">{{ t("chat.context.settingsChanged") }}</span>
          </div>
          <p class="hint">{{ t("chat.context.restartHint") }}</p>
          <button
            class="btn btn-primary btn-sm"
            type="button"
            data-chat-restart
            :disabled="deletionPending"
            @click="emit('restart')"
          >
            <AppIcon name="refresh" />{{ t("chat.context.restartAgent") }}
          </button>
        </div>
      </section>

      <section
        v-if="policyWarnings.length > 0"
        class="chat-context__section policy-warning"
        id="chat-policy-warning"
        role="status"
        data-chat-policy-warning
      >
        <div class="policy-warning__lead">
          <span class="policy-warning__mark"><AppIcon name="alert-triangle" /></span>
          <span class="policy-warning__label">{{ t("chat.context.policyWarning") }}</span>
        </div>
        <ul class="policy-warning__list">
          <li v-for="warning in policyWarnings" :key="warning">
            <span>{{ warning }}</span>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              data-policy-dismiss
              :aria-label="t('chat.context.dismissPolicy')"
              @click="emit('dismiss-policy', warning)"
            >
              {{ t("chat.context.dismiss") }}
            </button>
          </li>
        </ul>
      </section>

      <div v-if="canPreviews && previews.length > 0" class="chat-context__group" id="chat-previews">
        <hr class="rule">
        <section class="chat-context__section" aria-labelledby="context-previews-title">
          <div class="cluster summary-row">
            <h2 class="overline" id="context-previews-title">{{ t("chat.context.previews") }}</h2>
            <span class="caption">{{
              t("chat.context.previewsActive", { count: previews.length })
            }}</span>
          </div>
          <p class="hint">{{ t("chat.context.demoOnly") }}</p>
          <ul class="chat-previews">
            <li
              v-for="preview in previews"
              :key="preview.key"
              class="chat-preview"
              :data-preview-key="preview.key"
            >
              <a
                class="chat-preview__link"
                :href="preview.url"
                target="_blank"
                rel="noopener noreferrer"
                :title="preview.name"
              >
                <span class="chat-preview__name">{{ preview.name }}</span>
                <span class="chat-preview__key mono" :title="preview.key">{{ preview.key }}</span>
                <AppIcon name="external" />
                <span class="sr-only">{{ t("chat.context.opensNewTab") }}</span>
              </a>
              <button
                class="btn btn-ghost btn-icon btn-sm chat-preview__close"
                type="button"
                :aria-label="t('chat.context.closePreview', { name: preview.name })"
                :disabled="deletionPending"
                @click="emit('close-preview', preview.key)"
              >
                <AppIcon name="x" />
              </button>
            </li>
          </ul>
        </section>
      </div>

      <section
        v-if="canContext"
        class="chat-context__section chat-context-usage"
        id="chat-context-usage"
        :data-state="contextState"
        aria-labelledby="context-usage-title"
      >
        <div class="cluster summary-row">
          <h2 class="overline" id="context-usage-title" tabindex="-1">
            {{ t("chat.context.usageTitle") }}
          </h2>
          <span class="caption" data-chat-context-summary>{{ summary }}</span>
        </div>
        <!-- biome-ignore lint/a11y/useSemanticElements: keep the legacy meter markup and classes -->
        <div
          class="chat-context-usage__meter"
          role="meter"
          :aria-label="t('chat.context.usageMeter')"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent"
          :aria-valuetext="chipLabel"
        >
          <span
            class="chat-context-usage__fill"
            :style="{ width: `${percent}%` }"
            aria-hidden="true"
          />
        </div>
        <p class="caption" data-chat-context-detail>{{ detail }}</p>
        <div v-if="canContextUsage || canSettings" class="cluster summary-row">
          <p v-if="canContextUsage" class="hint">{{ autoText }}</p>
          <a v-if="canSettings" class="btn btn-ghost btn-sm" :href="view.links.settings">
            <AppIcon name="settings" />{{ t("chat.context.settings") }}
          </a>
        </div>
        <div v-if="canCompact" class="cluster">
          <button
            class="btn btn-secondary btn-sm"
            type="button"
            data-chat-compact
            :disabled="compactDisabled"
            :aria-busy="compactBusy"
            @click="startCompact"
          >
            {{ t("chat.context.compactNow") }}
          </button>
        </div>
        <p v-if="compactReason !== null" class="hint" data-chat-compact-reason>
          {{ compactReason }}
        </p>
        <div v-if="confirmCompact" class="chat-context-usage__confirm" data-chat-compact-confirm>
          <p class="caption">{{ t("chat.context.compactNote") }}</p>
          <div class="cluster">
            <button
              class="btn btn-danger btn-sm"
              type="button"
              data-chat-compact-apply
              @click="applyCompact"
            >
              {{ t("chat.context.compactNow") }}
            </button>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              data-chat-compact-cancel
              @click="confirmCompact = false"
            >
              {{ t("common.cancel") }}
            </button>
          </div>
        </div>
        <p v-if="compactError !== null" class="field-error" role="alert" data-chat-compact-error>
          {{ compactError }}
        </p>
        <p v-if="contextError !== null" class="field-error" role="alert">
          {{ contextError }}
        </p>
      </section>

      <div v-if="canTodo && todos.length > 0" class="chat-context__group">
        <hr class="rule">
        <section
          class="chat-context__section chat-plan-section"
          id="chat-plan-section"
          data-chat-plan-section
          aria-labelledby="context-plan-title"
        >
          <div class="cluster summary-row">
            <h2 class="overline" id="context-plan-title" tabindex="-1">
              {{ t("chat.context.plan") }}
            </h2>
            <span class="caption" data-chat-plan-summary>
              {{
                t("chat.context.planDone", {
                  completed: todoCounts.completed,
                  total: todoCounts.total,
                })
              }}
            </span>
          </div>
          <ul class="chat-plan__list">
            <li
              v-for="(todo, index) in todos"
              :key="`${index}-${todo.content}`"
              class="chat-plan__item"
              :data-status="todo.status"
            >
              <span class="chat-plan__status">
                <AppIcon :name="todoStatus(todo.status).icon" />
                {{ todoStatus(todo.status).label }}
              </span>
              <span class="chat-plan__content">{{ todo.content }}</span>
            </li>
          </ul>
          <p v-if="todosTruncated" class="hint">{{ t("chat.context.planTruncated") }}</p>
        </section>
      </div>

      <div v-if="canSaved && savedPermissions.length > 0" class="chat-context__group">
        <hr class="rule">
        <section
          class="chat-context__section"
          id="chat-saved-section"
          data-chat-saved-section
          aria-labelledby="context-saved-title"
        >
          <div class="cluster summary-row">
            <h2 class="overline" id="context-saved-title">
              {{ t("chat.context.savedPermissions") }}
            </h2>
            <span class="badge">{{ savedPermissions.length }}</span>
          </div>
          <p class="caption">{{ t("chat.context.savedPermissionsHint") }}</p>
          <div class="chat-saved">
            <div
              v-for="permission in savedPermissions"
              :key="permission.id"
              class="chat-saved__row"
              :data-saved-permission="permission.id"
            >
              <div class="chat-saved__meta">
                <span class="chat-saved__action mono">{{
                  permission.action || t("chat.context.permissionFallback")
                }}</span>
                <span class="chat-saved__resource mono">{{ permission.resource || "*" }}</span>
                <span class="chat-saved__project mono">
                  {{
                    permission.projectID.length > 0
                      ? t("chat.context.projectId", { id: permission.projectID })
                      : t("chat.context.projectUnknown")
                  }}
                </span>
              </div>
              <div class="chat-saved__actions">
                <button
                  class="btn btn-ghost btn-sm"
                  type="button"
                  data-saved-revoke
                  :aria-label="
                    t('chat.context.revokeNamed', {
                      name: permission.action || t('chat.context.savedPermissions'),
                    })
                  "
                  :disabled="deletionPending"
                  @click="requestRevoke(permission.id)"
                >
                  {{
                    revokeConfirm === permission.id
                      ? t("chat.context.confirmRevoke")
                      : t("chat.context.revoke")
                  }}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div v-if="canHandoffs && lastHandoff !== null" class="chat-context__group">
        <hr class="rule">
        <section class="chat-context__section" aria-labelledby="context-handoffs-title">
          <div class="cluster summary-row">
            <h2 class="overline" id="context-handoffs-title">
              {{ t("chat.context.lastHandoff") }}
            </h2>
            <a class="btn btn-ghost btn-sm" :href="view.links.handoffs">{{
              t("chat.context.openInbox")
            }}</a>
          </div>
          <div class="stack--tight" data-chat-handoffs>
            <a class="context-handoff" :href="lastHandoff.href">
              <span class="context-handoff__head">
                <span class="mono table__nowrap">{{ lastHandoff.shortId }}</span>
                <span class="status" :data-state="lastHandoff.state">{{
                  stateLabel(lastHandoff.state, HANDOFF_STATE_KEYS)
                }}</span>
              </span>
              <span class="context-handoff__summary">{{ lastHandoff.summary }}</span>
            </a>
          </div>
        </section>
      </div>
    </div>
  </aside>
</template>
