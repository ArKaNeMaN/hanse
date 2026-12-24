<script setup lang="ts">
/**
 * Dispatcher handoff card. All copy is rendered through text interpolation or the safe Markdown
 * builder; the handoff id only ever becomes an internal inbox link.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { agentInitials } from "../../../assets/chat-core.js";
import type { ChatHandoffView } from "../../chat/types.js";
import MarkdownBlock from "./MarkdownBlock.vue";

const HANDOFF_CARD_DETAIL_CHARS = 900;
const HANDOFF_CARD_DETAIL_LINES = 14;

const props = defineProps<{ handoff: ChatHandoffView }>();
const { t } = useI18n({ useScope: "global" });

function tone(outcome: string | null | undefined): string {
  if (outcome === "completed") return "success";
  if (outcome === "blocked") return "warning";
  if (outcome === "failed") return "error";
  return "neutral";
}

const initials = computed(() => agentInitials(props.handoff.agent));
const kindLabel = computed(() => {
  switch (props.handoff.kind) {
    case "request":
      return t("chat.handoff.request");
    case "message":
      return t("chat.handoff.message");
    case "reply":
      return t("chat.handoff.reply");
    default:
      return props.handoff.direction === "request"
        ? t("chat.handoff.request")
        : t("chat.handoff.reply");
  }
});
const needsDetails = computed(
  () =>
    props.handoff.body.length > HANDOFF_CARD_DETAIL_CHARS ||
    props.handoff.body.split("\n").length > HANDOFF_CARD_DETAIL_LINES,
);
const preview = computed(() => {
  const firstLine = props.handoff.body.split("\n").find((line) => line.trim().length > 0) ?? "";
  return firstLine
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
});
</script>

<template>
  <!-- biome-ignore lint/a11y/useSemanticElements: the thread card is a labelled group, not a form -->
  <div
    v-if="handoff.mode === 'thread'"
    class="handoff-card"
    data-handoff-card
    data-mode="thread"
    :data-direction="handoff.direction"
    :data-kind="handoff.kind"
    :data-seq="handoff.seq"
    :data-outcome="handoff.kind === 'reply' ? (handoff.outcome ?? undefined) : undefined"
    role="group"
    :aria-label="
      t('chat.handoff.ariaMessage', {
        agent: handoff.agent,
        thread: handoff.id.slice(0, 8),
      })
    "
  >
    <div class="handoff-card__head">
      <span class="avatar avatar--sm" aria-hidden="true">{{ initials }}</span>
      <span class="badge badge--mono" data-thread-chip>{{ t("chat.handoff.thread") }}</span>
      <span class="handoff-card__author mono" data-thread-author>{{ handoff.agent }}</span>
      <span class="handoff-card__kind" data-thread-kind>{{ kindLabel }}</span>
      <span class="handoff-card__seq mono" data-thread-seq>#{{ handoff.seq }}</span>
      <span class="handoff-card__route">
        <span class="mono">{{ handoff.from }}</span>
        <span aria-hidden="true">→</span>
        <span class="mono">{{ handoff.to }}</span>
      </span>
      <span
        v-if="handoff.kind === 'reply' && handoff.outcome != null"
        class="handoff-card__outcome"
        :data-tone="tone(handoff.outcome)"
      >
        {{ handoff.outcome }}
      </span>
      <a
        class="handoff-card__link mono"
        :href="`/handoffs?q=${encodeURIComponent(handoff.id)}`"
        target="_blank"
        rel="noreferrer noopener"
        :title="t('chat.handoff.openHandoff', { id: handoff.id })"
      >
        #{{ handoff.id.slice(0, 8) }}
      </a>
    </div>
    <p class="handoff-card__summary">{{ handoff.summary }}</p>
    <details v-if="needsDetails" class="handoff-card__details">
      <summary class="handoff-card__preview">
        {{
          preview ||
          (handoff.direction === "request"
            ? t("chat.handoff.requestBody")
            : t("chat.handoff.replyBody"))
        }}
      </summary>
      <MarkdownBlock
        v-if="handoff.body.length > 0"
        :text="handoff.body"
        class="message__body handoff-card__body"
        sealed
      />
      <p v-else class="hint">{{ t("chat.handoff.noBody") }}</p>
    </details>
    <MarkdownBlock
      v-else-if="handoff.body.length > 0"
      :text="handoff.body"
      class="message__body handoff-card__body"
      sealed
    />
    <p v-else class="hint">{{ t("chat.handoff.noBody") }}</p>
  </div>
  <div
    v-else
    class="handoff-card"
    data-handoff-card
    :data-direction="handoff.direction"
    :data-outcome="handoff.outcome ?? undefined"
  >
    <div class="handoff-card__head">
      <span class="avatar avatar--sm" aria-hidden="true">{{ initials }}</span>
      <span class="handoff-card__route">
        <span class="mono">{{ handoff.from }}</span>
        <span aria-hidden="true">→</span>
        <span class="mono">{{ handoff.to }}</span>
      </span>
      <span class="handoff-card__kind">
        {{ handoff.direction === "request" ? t("chat.handoff.request") : t("chat.handoff.reply") }}
      </span>
      <span
        v-if="handoff.direction === 'reply' && handoff.outcome != null"
        class="handoff-card__outcome"
        :data-tone="tone(handoff.outcome)"
      >
        {{ handoff.outcome }}
      </span>
      <a
        class="handoff-card__link mono"
        :href="`/handoffs?q=${encodeURIComponent(handoff.id)}`"
        target="_blank"
        rel="noreferrer noopener"
        :title="t('chat.handoff.openHandoff', { id: handoff.id })"
      >
        #{{ handoff.id.slice(0, 8) }}
      </a>
    </div>
    <p class="handoff-card__summary">{{ handoff.summary }}</p>
    <details v-if="needsDetails" class="handoff-card__details">
      <summary class="handoff-card__preview">
        {{
          preview ||
          (handoff.direction === "request"
            ? t("chat.handoff.requestBody")
            : t("chat.handoff.replyBody"))
        }}
      </summary>
      <MarkdownBlock
        v-if="handoff.body.length > 0"
        :text="handoff.body"
        class="message__body handoff-card__body"
        sealed
      />
      <p v-else class="hint">{{ t("chat.handoff.noBody") }}</p>
    </details>
    <MarkdownBlock
      v-else-if="handoff.body.length > 0"
      :text="handoff.body"
      class="message__body handoff-card__body"
      sealed
    />
    <p v-else class="hint">{{ t("chat.handoff.noBody") }}</p>
    <div v-if="handoff.note.length > 0" class="handoff-card__note">
      <p class="overline">{{ t("chat.handoff.operatorNote") }}</p>
      <MarkdownBlock :text="handoff.note" class="message__body" sealed />
    </div>
  </div>
</template>
