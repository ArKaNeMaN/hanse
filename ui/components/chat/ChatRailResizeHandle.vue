<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  CHAT_RAIL_STEP_LARGE_PX,
  CHAT_RAIL_STEP_PX,
  type ChatRail,
  clampRailWidth,
  defaultRailWidth,
  railBounds,
} from "../../chat/rail-layout.js";
import { currentUiLocale, translate } from "../../i18n/index.js";
import { useChatLayoutStore } from "../../stores/chat-layout.js";

const props = defineProps<{ rail: ChatRail }>();

const layout = useChatLayoutStore();
const { t } = useI18n({ useScope: "global" });
const viewportWidth = ref(typeof window === "undefined" ? 0 : window.innerWidth);

const bounds = computed(() => railBounds(props.rail, viewportWidth.value));

const currentWidth = computed(() => {
  const stored = props.rail === "sessions" ? layout.sessionsWidth : layout.contextWidth;
  if (stored !== null) {
    return clampRailWidth(props.rail, stored, viewportWidth.value);
  }
  return defaultRailWidth(props.rail, viewportWidth.value);
});

function railRectWidth(): number {
  if (typeof document !== "undefined") {
    const shell = document.getElementById("chat-shell");
    const selector = props.rail === "sessions" ? ".chat-sessions" : ".chat-context";
    const rail = shell?.querySelector<HTMLElement>(selector) ?? null;
    const measured = rail?.getBoundingClientRect().width ?? 0;
    if (measured > 0) {
      return Math.round(measured);
    }
  }
  return currentWidth.value;
}

let activeDrag: (() => void) | null = null;

function stopActiveDrag(): void {
  if (activeDrag === null) {
    return;
  }
  const stop = activeDrag;
  activeDrag = null;
  stop();
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  stopActiveDrag();

  const startX = event.clientX;
  const startWidth = railRectWidth();
  const shell = typeof document === "undefined" ? null : document.getElementById("chat-shell");
  if (shell !== null) {
    shell.dataset.resizing = props.rail;
  }

  function onMove(moveEvent: PointerEvent): void {
    const direction = props.rail === "sessions" ? 1 : -1;
    const next = startWidth + direction * (moveEvent.clientX - startX);
    const active = railBounds(props.rail, window.innerWidth);
    layout.setRailWidth(props.rail, Math.min(active.max, Math.max(active.min, next)), {
      persist: false,
    });
  }

  function finish(): void {
    if (activeDrag !== cleanup) {
      return;
    }
    activeDrag = null;
    cleanup();
    layout.persist();
  }

  function cleanup(): void {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    if (shell !== null && shell.dataset.resizing === props.rail) {
      delete shell.dataset.resizing;
    }
  }

  activeDrag = cleanup;
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
}

function onKeyDown(event: KeyboardEvent): void {
  const active = bounds.value;
  const step = event.shiftKey ? CHAT_RAIL_STEP_LARGE_PX : CHAT_RAIL_STEP_PX;
  let next: number;
  switch (event.key) {
    case "ArrowLeft":
      next = currentWidth.value + (props.rail === "sessions" ? -step : step);
      break;
    case "ArrowRight":
      next = currentWidth.value + (props.rail === "sessions" ? step : -step);
      break;
    case "Home":
      next = active.min;
      break;
    case "End":
      next = active.max;
      break;
    default:
      return;
  }
  event.preventDefault();
  layout.setRailWidth(props.rail, Math.min(active.max, Math.max(active.min, next)));
}

function onWindowResize(): void {
  viewportWidth.value = window.innerWidth;
}

onMounted(() => {
  onWindowResize();
  window.addEventListener("resize", onWindowResize);
});

onBeforeUnmount(() => {
  stopActiveDrag();
  window.removeEventListener("resize", onWindowResize);
});
</script>

<template>
  <!-- biome-ignore lint/a11y/useSemanticElements: focusable aria separator with keyboard resize; hr is not interactive -->
  <div
    class="chat-rail-resize"
    :class="`chat-rail-resize--${rail}`"
    :data-chat-resize-handle="rail"
    role="separator"
    aria-orientation="vertical"
    :aria-label="rail === 'sessions' ? t('chat.session.resize') : t('chat.context.resize')"
    :aria-controls="rail === 'sessions' ? 'chat-sessions' : 'chat-context'"
    :aria-valuemin="bounds.min"
    :aria-valuemax="bounds.max"
    :aria-valuenow="currentWidth"
    :aria-valuetext="
      translate('chat.session.pixels', {
        value: new Intl.NumberFormat(currentUiLocale()).format(currentWidth),
      })
    "
    tabindex="0"
    @pointerdown="onPointerDown"
    @keydown="onKeyDown"
  />
</template>
