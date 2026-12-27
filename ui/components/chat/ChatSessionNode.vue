<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import {
  activeSubagents,
  type SessionTree,
  subagentStatusLabel,
} from "../../../assets/chat-core.js";
import type { HanseSessionStatus } from "../../../src/opencode/events.js";
import { translate } from "../../i18n/index.js";
import { type ChatSessionSummary, chatSessionLabel } from "../../stores/chat-session.js";
import AppIcon from "../AppIcon.vue";

defineOptions({ name: "ChatSessionNode" });
const { t } = useI18n({ useScope: "global" });

const props = withDefaults(
  defineProps<{
    tree: SessionTree;
    nodeId: string;
    depth: number;
    visible: ReadonlySet<string>;
    expanded: ReadonlySet<string>;
    forcedOpen: boolean;
    activeSession: string | null;
    deleting: ReadonlySet<string>;
    waitingTotals: ReadonlyMap<string, number>;
    statusBySession: ReadonlyMap<string, HanseSessionStatus>;
    canDelete?: boolean;
  }>(),
  { canDelete: true },
);

const emit = defineEmits<{
  select: [sessionID: string];
  toggle: [sessionID: string];
  delete: [sessionID: string];
}>();

const session = computed<ChatSessionSummary | undefined>(() => {
  const value = props.tree.nodes.get(props.nodeId);
  return value === undefined ? undefined : (value as ChatSessionSummary);
});
const label = computed(() => chatSessionLabel(session.value));
const active = computed(() => props.nodeId === props.activeSession);
const children = computed(() =>
  (props.tree.childrenByParent.get(props.nodeId) ?? []).filter(
    (id) => props.visible.has(id) && props.tree.nodes.has(id),
  ),
);
const hasChildren = computed(() => children.value.length > 0);
const isExpanded = computed(
  () => hasChildren.value && (props.forcedOpen || props.expanded.has(props.nodeId)),
);
const childrenID = computed(() => `session-children-${props.nodeId}`);
const waiting = computed(() => props.waitingTotals.get(props.nodeId) ?? 0);
const ownStatus = computed(() => props.statusBySession.get(props.nodeId) ?? null);
const statusText = computed(() => {
  if (waiting.value > 0) {
    return null;
  }
  if (ownStatus.value?.type === "busy") {
    return t("chat.session.working");
  }
  if (ownStatus.value?.type === "retry") {
    return t("chat.session.retrying");
  }
  if (ownStatus.value === null || ownStatus.value.type === "idle") {
    return subagentStatusLabel(
      activeSubagents(props.tree, props.statusBySession, props.nodeId),
      translate,
    );
  }
  return null;
});
const isDeleting = computed(() => props.deleting.has(props.nodeId));
const depth = computed(() => Math.min(props.depth, 5));
</script>

<template>
  <div
    class="session-node"
    :data-session-id="nodeId"
    :data-depth="depth"
    :style="{ '--session-depth': String(depth) }"
  >
    <div class="session-row">
      <button
        v-if="hasChildren"
        class="session-chevron"
        type="button"
        :aria-label="t('chat.session.subagentSessionsFor', { name: label })"
        :aria-expanded="isExpanded ? 'true' : 'false'"
        :aria-controls="childrenID"
        :aria-disabled="forcedOpen ? 'true' : undefined"
        @click="emit('toggle', nodeId)"
      >
        <AppIcon :name="isExpanded ? 'chevron-down' : 'chevron-right'" class-name="icon--sm" />
      </button>
      <span v-else class="session-chevron__spacer" aria-hidden="true"></span>
      <button
        class="session-item"
        type="button"
        :class="{ 'is-active': active }"
        :aria-current="active ? 'true' : undefined"
        :data-session-id="nodeId"
        :title="label"
        @click="emit('select', nodeId)"
      >
        <span class="session-item__top">
          <span class="session-item__title">{{ label }}</span>
        </span>
        <span v-if="waiting > 0 || statusText !== null" class="session-item__meta">
          <span
            v-if="waiting > 0"
            class="session-item__flag"
            :aria-label="translate('chat.session.waitingAria', { count: waiting }, waiting)"
            >{{
              translate("chat.session.waiting", { count: waiting }, waiting)
            }}</span
          >
          <span v-else-if="statusText !== null" class="session-item__status">
            <span class="session-item__status-dot" aria-hidden="true"></span>
            <span class="session-item__status-text">{{ statusText }}</span>
          </span>
        </span>
      </button>
      <button
        v-if="canDelete"
        class="session-delete"
        type="button"
        :data-session-delete="nodeId"
        :title="t('chat.session.deleteNamed', { name: label })"
        :aria-label="t('chat.session.deleteNamed', { name: label })"
        :disabled="isDeleting"
        @click="emit('delete', nodeId)"
      >
        <AppIcon name="trash" class-name="icon--sm" />
      </button>
    </div>
    <fieldset
      v-if="hasChildren"
      :id="childrenID"
      class="session-children"
      :aria-label="t('chat.session.subagentSessionsOf', { name: label })"
      :hidden="!isExpanded"
    >
      <ChatSessionNode
        v-for="childID in children"
        :key="childID"
        :tree="tree"
        :node-id="childID"
        :depth="depth + 1"
        :visible="visible"
        :expanded="expanded"
        :forced-open="forcedOpen"
        :active-session="activeSession"
        :deleting="deleting"
        :waiting-totals="waitingTotals"
        :status-by-session="statusBySession"
        :can-delete="canDelete"
        @select="emit('select', $event)"
        @toggle="emit('toggle', $event)"
        @delete="emit('delete', $event)"
      />
    </fieldset>
  </div>
</template>
