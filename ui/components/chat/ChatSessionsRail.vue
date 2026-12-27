<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { collectSubtreeIds, type SessionTree } from "../../../assets/chat-core.js";
import type { HanseSessionStatus } from "../../../src/opencode/events.js";
import { translate } from "../../i18n/index.js";
import { type ChatSessionSummary, chatSessionLabel } from "../../stores/chat-session.js";
import AppIcon from "../AppIcon.vue";
import ChatSessionNode from "./ChatSessionNode.vue";

const props = withDefaults(
  defineProps<{
    sessions: readonly ChatSessionSummary[];
    tree: SessionTree | null;
    activeSession: string | null;
    expanded: ReadonlySet<string>;
    loading: boolean;
    error: string | null;
    stopped: boolean;
    deleting: ReadonlySet<string>;
    waitingCounts: ReadonlyMap<string, number>;
    statusBySession: ReadonlyMap<string, HanseSessionStatus>;
    canCreate?: boolean;
    canDelete?: boolean;
    newDisabled?: boolean;
  }>(),
  { canCreate: true, canDelete: true, newDisabled: false },
);

const { t } = useI18n({ useScope: "global" });
const emit = defineEmits<{
  select: [sessionID: string];
  toggle: [sessionID: string];
  delete: [sessionID: string];
  new: [];
  close: [];
  collapse: [];
}>();

const search = ref("");
const needle = computed(() => search.value.trim().toLowerCase());
const empty = computed(() => !props.loading && props.error === null && props.sessions.length === 0);

function label(session: ChatSessionSummary): string {
  return chatSessionLabel(session);
}

const visible = computed<ReadonlySet<string>>(() => {
  const tree = props.tree;
  if (tree === null) {
    return new Set<string>();
  }
  const query = needle.value;
  if (query.length === 0) {
    return new Set(tree.nodes.keys());
  }
  const result = new Set<string>();
  for (const [id, session] of tree.nodes) {
    const matches =
      label(session as ChatSessionSummary)
        .toLowerCase()
        .includes(query) || id.toLowerCase().includes(query);
    if (!matches) {
      continue;
    }
    result.add(id);
    for (const ancestor of ancestorIDs(tree, id)) {
      result.add(ancestor);
    }
  }
  return result;
});

function ancestorIDs(tree: SessionTree, id: string): string[] {
  const nodes = tree.nodes;
  const out: string[] = [];
  const seen = new Set([id]);
  let current = id;
  while (true) {
    const record = nodes.get(current);
    const raw = record === undefined ? undefined : (record as { parentID?: unknown }).parentID;
    const parentID = typeof raw === "string" && raw.length > 0 ? raw : undefined;
    if (parentID === undefined || !nodes.has(parentID) || seen.has(parentID)) {
      break;
    }
    out.push(parentID);
    seen.add(parentID);
    current = parentID;
  }
  return out.reverse();
}

const noMatches = computed(
  () => !props.loading && !empty.value && needle.value.length > 0 && visible.value.size === 0,
);

const waitingTotals = computed<ReadonlyMap<string, number>>(() => {
  const tree = props.tree;
  const totals = new Map<string, number>();
  if (tree === null) {
    return totals;
  }
  for (const id of tree.nodes.keys()) {
    let total = 0;
    for (const member of collectSubtreeIds(tree, id)) {
      if (member === props.activeSession) {
        continue;
      }
      total += props.waitingCounts.get(member) ?? 0;
    }
    if (total > 0) {
      totals.set(id, total);
    }
  }
  return totals;
});

function requestDelete(sessionID: string): void {
  if (props.canDelete !== true) return;
  const tree = props.tree;
  const session = tree?.nodes.get(sessionID) as ChatSessionSummary | undefined;
  const subtree = tree === null ? [sessionID] : collectSubtreeIds(tree, sessionID);
  const labelText =
    session === undefined
      ? translate("chat.page.sessionFallbackId", { id: sessionID.slice(0, 8) })
      : label(session);
  const descendants = Math.max(subtree.length - 1, 0);
  const prompt =
    descendants > 0
      ? translate(
          "chat.session.deletePromptWithChildren",
          { name: labelText, count: descendants },
          descendants,
        )
      : translate("chat.session.deletePrompt", { name: labelText });
  const confirmFn = typeof window === "undefined" ? undefined : window.confirm;
  if (typeof confirmFn !== "function" || !confirmFn(prompt)) {
    return;
  }
  emit("delete", sessionID);
}
</script>

<template>
  <aside
    class="chat-sessions"
    id="chat-sessions"
    :aria-label="t('chat.session.label')"
    data-chat-sessions-rail
  >
    <div class="chat-pane-head">
      <p class="overline">{{ t("chat.session.label") }}</p>
      <div class="cluster">
        <button
          class="btn btn-ghost btn-icon btn-sm chat-sessions-collapse"
          type="button"
          data-chat-sessions-collapse
          :aria-label="t('chat.session.hide')"
          :title="t('chat.session.hide')"
          aria-controls="chat-sessions"
          aria-expanded="true"
          @click="emit('collapse')"
        >
          <AppIcon name="panel-left" />
        </button>
        <button
          v-if="canCreate"
          class="btn btn-ghost btn-icon btn-sm"
          type="button"
          data-chat-new-session
          :aria-label="t('chat.session.new')"
          :title="t('chat.session.new')"
          :disabled="stopped || newDisabled"
          @click="emit('new')"
        >
          <AppIcon name="plus" />
        </button>
        <button
          class="btn btn-ghost btn-icon btn-sm chat-sessions-close"
          type="button"
          :aria-label="t('chat.session.close')"
          @click="emit('close')"
        >
          <AppIcon name="x" />
        </button>
      </div>
    </div>
    <div class="chat-sessions__tools">
      <label class="sr-only" for="session-search">{{ t("chat.session.search") }}</label>
      <input
        id="session-search"
        v-model="search"
        class="input"
        type="search"
        :placeholder="t('chat.session.filterPlaceholder')"
        autocomplete="off"
        data-chat-session-search
      >
    </div>
    <div class="chat-sessions__list">
      <div v-if="loading" class="skeleton-stack chat-sessions__skeleton" role="status">
        <span class="skeleton skeleton--line"></span>
        <span class="skeleton skeleton--line"></span>
      </div>
      <p v-else-if="error !== null" class="form-error chat-sessions__error" role="alert">
        {{ error }}
      </p>
      <p v-else-if="empty" class="chat-empty">
        {{ stopped ? t("chat.session.stoppedEmpty") : t("chat.session.empty") }}
      </p>
      <p v-else-if="noMatches" class="chat-empty">{{ t("chat.session.noMatches") }}</p>
      <template v-else-if="tree !== null">
        <ChatSessionNode
          v-for="rootID in tree.roots.filter((id) => visible.has(id))"
          :key="rootID"
          :tree="tree"
          :node-id="rootID"
          :depth="0"
          :visible="visible"
          :expanded="expanded"
          :forced-open="needle.length > 0"
          :active-session="activeSession"
          :deleting="deleting"
          :waiting-totals="waitingTotals"
          :status-by-session="statusBySession"
          :can-delete="canDelete"
          @select="emit('select', $event)"
          @toggle="emit('toggle', $event)"
          @delete="requestDelete"
        />
      </template>
    </div>
  </aside>
</template>
