<script setup lang="ts">
import { computed, ref } from "vue";
import { I18nT, useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { ProjectHandoff } from "../project-types.js";
import { replyPill, statusPill } from "../status.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import SafeMarkdown from "./SafeMarkdown.vue";
import StatusPill from "./StatusPill.vue";

interface DecisionResponse {
  readonly ok: true;
  readonly decision: "approved" | "rejected";
}

const props = defineProps<{ handoff: ProjectHandoff }>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const reasonInput = ref("");
const noteInput = ref("");
const busy = ref(false);
const dialog = ref<HTMLDialogElement | null>(null);

const dialogId = computed(() => `h-${props.handoff.id}`);
const statePill = computed(() => statusPill(props.handoff.displayState));
const reply = computed(() => replyPill(props.handoff.replyState));
const title = computed(() =>
  props.handoff.approvalKind === "reply"
    ? t("handoffs.dialog.titleReviewReply")
    : props.handoff.approvalKind === "dispatch"
      ? t("handoffs.dialog.titleReviewHandoff")
      : t("handoffs.dialog.titleDetail"),
);

function shortSession(id: string | null, empty: string): string {
  return id === null ? empty : id.slice(0, 8);
}

function open(): void {
  reasonInput.value = "";
  noteInput.value = "";
  if (dialog.value !== null && !dialog.value.open) {
    dialog.value.showModal();
  }
}

function close(): void {
  if (!busy.value) {
    dialog.value?.close();
  }
}

function done(message: string): void {
  toasts.push(message, "success");
  emit("changed");
  dialog.value?.close();
}

function failed(error: unknown, fallback: string): void {
  const message = error instanceof ApiError || error instanceof Error ? error.message : fallback;
  toasts.push(message, "error");
}

async function decide(decision: "approved" | "rejected"): Promise<void> {
  const kind = props.handoff.approvalKind;
  if (kind === null || busy.value) {
    return;
  }
  busy.value = true;
  try {
    await apiMutation<DecisionResponse>(
      `/api/handoffs/${encodeURIComponent(props.handoff.id)}/decision`,
      {
        form: {
          decision,
          approval_kind: kind,
          reason: reasonInput.value,
          return_to: props.handoff.returnTo,
        },
      },
    );
    done(
      kind === "reply"
        ? decision === "approved"
          ? t("handoffs.messages.replyApproved")
          : t("handoffs.messages.replyRejected")
        : decision === "approved"
          ? t("handoffs.messages.handoffApproved")
          : t("handoffs.messages.handoffRejected"),
    );
  } catch (error) {
    failed(error, t("handoffs.messages.decisionFailed"));
  } finally {
    busy.value = false;
  }
}

async function act(
  path: string,
  message: string,
  extra: Record<string, string> = {},
): Promise<void> {
  if (busy.value) {
    return;
  }
  busy.value = true;
  try {
    await apiMutation<{ ok: true }>(path, {
      form: { return_to: props.handoff.returnTo, ...extra },
    });
    done(message);
  } catch (error) {
    failed(error, t("handoffs.messages.actionFailed"));
  } finally {
    busy.value = false;
  }
}

function relaunch(): void {
  void act(
    `/api/handoffs/${encodeURIComponent(props.handoff.id)}/reply/relaunch`,
    t("handoffs.messages.relaunchStarted"),
    noteInput.value.trim().length === 0 ? {} : { note: noteInput.value.trim() },
  );
}

function retryReply(): void {
  void act(
    `/api/handoffs/${encodeURIComponent(props.handoff.id)}/reply/deliver`,
    t("handoffs.messages.retryQueued"),
  );
}

function cancelReply(): void {
  void act(
    `/api/handoffs/${encodeURIComponent(props.handoff.id)}/reply/cancel`,
    t("handoffs.messages.replyCancelled"),
  );
}

function cancelHandoff(): void {
  void act(
    `/api/handoffs/${encodeURIComponent(props.handoff.id)}/cancel`,
    t("handoffs.messages.handoffCancelled"),
  );
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog dialog--wide handoff-dialog"
    :id="dialogId"
    :aria-labelledby="`${dialogId}-title`"
  >
    <div class="dialog__frame">
      <header class="dialog__head">
        <h2 class="dialog__title" :id="`${dialogId}-title`">{{ title }}</h2>
        <p class="dialog__meta">
          {{
            t("handoffs.dialog.metaRoute", {
              id: handoff.id,
              from: handoff.fromAppKey,
              to: handoff.toAppKey,
            })
          }}
        </p>
        <p v-if="handoff.crossProject" class="dialog__meta">
          <span class="badge badge-sm">{{ t("handoffs.badge.crossProject") }}</span>
          <span class="mono" :title="`${handoff.fromProjectId} → ${handoff.toProjectId}`">
            {{ handoff.fromProjectName }}
            → {{ handoff.toProjectName }}
          </span>
        </p>
      </header>

      <form
        v-if="handoff.approvalKind !== null"
        class="dialog__form"
        method="post"
        :action="`/api/handoffs/${encodeURIComponent(handoff.id)}/decision`"
        @submit.prevent
      >
        <div class="dialog__body">
          <div class="route-card" :data-state="handoff.displayState">
            <div class="route-card__head">
              <span class="mono table__nowrap">{{ handoff.id.slice(0, 8) }}</span>
              <StatusPill :pill="statePill" />
            </div>
            <p class="route-card__summary">{{ handoff.summary }}</p>
            <div class="route-card__foot">
              <span class="mono table__nowrap">{{ timeAgo(handoff.updatedAt) }}</span>
            </div>
          </div>

          <div class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.specification") }}</p>
            <SafeMarkdown class="prose handoff-md" :text="handoff.spec" />
          </div>

          <div class="field">
            <label class="label" :for="`${dialogId}-reason`">
              {{ t("handoffs.dialog.reasonOptional") }}
            </label>
            <textarea
              :id="`${dialogId}-reason`"
              v-model="reasonInput"
              class="textarea"
              name="reason"
              :placeholder="t('handoffs.dialog.reasonPlaceholder')"
              :aria-describedby="`${dialogId}-reason-hint`"
              :disabled="busy"
            ></textarea>
            <p class="hint" :id="`${dialogId}-reason-hint`">
              {{ t("handoffs.dialog.reasonHint") }}
            </p>
          </div>
          <input type="hidden" name="approval_kind" :value="handoff.approvalKind">
          <input type="hidden" name="return_to" :value="handoff.returnTo">
        </div>
        <footer class="dialog__foot">
          <button
            class="btn btn-ghost"
            type="button"
            data-dialog-close
            :disabled="busy"
            @click="close"
          >
            {{ t("common.cancel") }}
          </button>
          <button
            class="btn btn-primary"
            type="button"
            :disabled="busy"
            @click="decide('approved')"
          >
            <AppIcon name="check" />
            {{
              handoff.approvalKind === "reply"
                ? t("handoffs.dialog.approveReply")
                : t("handoffs.dialog.approveHandoff")
            }}
          </button>
          <button class="btn btn-danger" type="button" :disabled="busy" @click="decide('rejected')">
            <AppIcon name="x" />
            {{
              handoff.approvalKind === "reply"
                ? t("handoffs.dialog.rejectReply")
                : t("handoffs.dialog.rejectHandoff")
            }}
          </button>
        </footer>
      </form>

      <template v-else>
        <div class="dialog__body">
          <div class="route-card" :data-state="handoff.displayState">
            <div class="route-card__head">
              <span class="mono table__nowrap">{{ handoff.id.slice(0, 8) }}</span>
              <StatusPill :pill="statePill" />
            </div>
            <p class="route-card__summary">{{ handoff.summary }}</p>
            <div class="route-card__foot">
              <span class="mono table__nowrap">{{ timeAgo(handoff.updatedAt) }}</span>
            </div>
          </div>

          <div class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.policy") }}</p>
            <I18nT keypath="handoffs.dialog.policyLine" tag="p" class="small">
              <template #dispatch>
                <span class="mono">{{ handoff.policyDispatchMode }}</span>
              </template>
              <template #reply>
                <span class="mono">{{ handoff.policyReplyMode }}</span>
              </template>
              <template #origin>
                <span class="mono">{{ handoff.origin }}</span>
              </template>
            </I18nT>
          </div>

          <div class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.sessions") }}</p>
            <p class="small">
              {{ t("handoffs.dialog.source") }}:
              <a
                v-if="handoff.sourceSessionHref !== null"
                class="mono"
                :href="handoff.sourceSessionHref"
              >
                {{ shortSession(handoff.sourceSessionId, t("handoffs.dialog.sessionNone")) }}
              </a>
              <span v-else-if="handoff.sourceSessionId !== null" class="mono">
                {{ shortSession(handoff.sourceSessionId, t("handoffs.dialog.sessionNone")) }}
              </span>
              <span v-else class="small">
                {{
                  handoff.origin === "operator"
                    ? t("handoffs.dialog.operatorCreated")
                    : t("handoffs.dialog.notBound")
                }}
              </span>
            </p>
            <p class="small">
              {{ t("handoffs.dialog.target") }}:
              <a
                v-if="handoff.targetSessionHref !== null"
                class="mono"
                :href="handoff.targetSessionHref"
              >
                {{ shortSession(handoff.targetSessionId, t("handoffs.dialog.sessionNone")) }}
              </a>
              <span v-else-if="handoff.targetSessionId !== null" class="mono">
                {{ shortSession(handoff.targetSessionId, t("handoffs.dialog.sessionNone")) }}
              </span>
              <span v-else class="small">{{ t("handoffs.dialog.notDispatched") }}</span>
            </p>
            <p v-if="handoff.sourceSessionDeleted" class="field-error">
              <AppIcon name="alert-circle" />{{ t("handoffs.dialog.sourceDeleted") }}
            </p>
          </div>

          <div class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.specification") }}</p>
            <SafeMarkdown class="prose handoff-md" :text="handoff.spec" />
          </div>

          <div class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.attempts") }}</p>
            <p class="mono">{{ handoff.attempts }}</p>
            <p class="mono">
              {{ t("handoffs.dialog.created", { time: absoluteTime(handoff.createdAt) }) }}
            </p>
            <p class="mono">
              {{ t("handoffs.dialog.updated", { time: absoluteTime(handoff.updatedAt) }) }}
            </p>
          </div>

          <div
            v-if="handoff.error !== null && handoff.error.length > 0"
            class="error-state"
            role="alert"
          >
            <span class="error-state__mark"><AppIcon name="alert-triangle" /></span>
            <div>
              <h3 class="error-state__title">{{ t("handoffs.dialog.requestFailed") }}</h3>
              <p class="error-state__body">{{ handoff.error }}</p>
            </div>
          </div>

          <div v-if="handoff.result !== null && handoff.result.length > 0" class="stack--tight">
            <p class="overline">
              {{
                handoff.outcome === null
                  ? t("handoffs.dialog.result")
                  : t("handoffs.dialog.resultWithOutcome", { outcome: handoff.outcome })
              }}
            </p>
            <SafeMarkdown class="prose handoff-md" :text="handoff.result" />
          </div>

          <div v-if="handoff.replyState !== 'none'" class="stack--tight">
            <p class="overline">{{ t("handoffs.dialog.reply") }}</p>
            <div class="cluster">
              <StatusPill v-if="reply !== undefined" :pill="reply" />
              <span v-if="handoff.deliveredVia !== null" class="mono">
                {{ t("handoffs.dialog.via", { via: handoff.deliveredVia }) }}
              </span>
            </div>
            <p
              v-if="handoff.replyError !== null && handoff.replyError.length > 0"
              class="field-error"
            >
              <AppIcon name="alert-circle" />{{ handoff.replyError }}
            </p>
            <I18nT
              v-if="handoff.replyDeliveredAt !== null"
              keypath="handoffs.dialog.delivered"
              tag="p"
              class="small"
            >
              <template #time>{{ absoluteTime(handoff.replyDeliveredAt) }}</template>
              <template #session>
                <a
                  v-if="handoff.replyDeliveredHref !== null"
                  class="mono"
                  :href="handoff.replyDeliveredHref"
                >
                  {{
                    shortSession(
                      handoff.replyDeliveredSessionId,
                      t("handoffs.dialog.sessionFallback"),
                    )
                  }}
                </a>
                <span v-else class="mono">
                  {{
                    shortSession(
                      handoff.replyDeliveredSessionId,
                      t("handoffs.dialog.sessionFallback"),
                    )
                  }}
                </span>
              </template>
            </I18nT>
            <div
              v-if="handoff.operatorNote !== null && handoff.operatorNote.length > 0"
              class="stack--tight"
            >
              <p class="overline">{{ t("handoffs.dialog.operatorNote") }}</p>
              <SafeMarkdown class="prose handoff-md" :text="handoff.operatorNote" />
            </div>
          </div>

          <div v-if="handoff.canRelaunch" class="stack--tight">
            <div class="field">
              <label class="label" :for="`${dialogId}-note`">
                {{ t("handoffs.dialog.operatorNoteOptional") }}
              </label>
              <textarea
                :id="`${dialogId}-note`"
                v-model="noteInput"
                class="textarea"
                name="note"
                :placeholder="t('handoffs.dialog.operatorNotePlaceholder')"
                :disabled="busy"
              ></textarea>
              <p class="hint">
                {{ t("handoffs.dialog.relaunchHint", { app: handoff.fromAppKey }) }}
              </p>
            </div>
            <div class="cluster">
              <button class="btn btn-primary" type="button" :disabled="busy" @click="relaunch">
                {{ t("handoffs.dialog.startNewSession") }}
              </button>
            </div>
          </div>

          <div
            v-if="handoff.canRetryReply || handoff.canCancelReply || handoff.canCancel"
            class="cluster"
          >
            <button
              v-if="handoff.canRetryReply"
              class="btn btn-secondary btn-sm"
              type="button"
              :disabled="busy"
              @click="retryReply"
            >
              {{ t("handoffs.dialog.retryReply") }}
            </button>
            <button
              v-if="handoff.canCancelReply"
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="busy"
              @click="cancelReply"
            >
              {{ t("handoffs.dialog.cancelReply") }}
            </button>
            <button
              v-if="handoff.canCancel"
              class="btn btn-danger btn-sm"
              type="button"
              :disabled="busy"
              @click="cancelHandoff"
            >
              {{ t("handoffs.dialog.cancelHandoff") }}
            </button>
          </div>
        </div>
        <footer class="dialog__foot">
          <button
            class="btn btn-ghost"
            type="button"
            data-dialog-close
            :disabled="busy"
            @click="close"
          >
            {{ t("common.close") }}
          </button>
        </footer>
      </template>
    </div>
  </dialog>
</template>
