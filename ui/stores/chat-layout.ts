/**
 * Durable desktop chat rail layout state: resized widths and collapsed flags.
 *
 * This is separate from `chat-ui` because `chat-ui.reset()` runs on route leave and clears
 * narrow-width drawer state; desktop rail layout persists across sessions and reloads.
 */

import { defineStore } from "pinia";
import { ref } from "vue";
import {
  CHAT_RAIL_BREAKPOINT_WIDE,
  CHAT_RAIL_STORAGE_KEY,
  type ChatRail,
  type ChatRailLayout,
  clampRailWidth,
  parseChatRailLayout,
} from "../chat/rail-layout.js";

function readLayout(): ChatRailLayout {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    return parseChatRailLayout(window.localStorage.getItem(CHAT_RAIL_STORAGE_KEY));
  } catch {
    return {};
  }
}

export const useChatLayoutStore = defineStore("chat-layout", () => {
  const initial = readLayout();
  const sessionsWidth = ref<number | null>(initial.sessionsWidth ?? null);
  const contextWidth = ref<number | null>(initial.contextWidth ?? null);
  const sessionsCollapsed = ref(initial.sessionsCollapsed === true);
  const contextCollapsed = ref(initial.contextCollapsed === true);

  function persist(): void {
    if (typeof window === "undefined") {
      return;
    }
    const payload: ChatRailLayout = {};
    if (sessionsWidth.value !== null) {
      payload.sessionsWidth = sessionsWidth.value;
    }
    if (contextWidth.value !== null) {
      payload.contextWidth = contextWidth.value;
    }
    if (sessionsCollapsed.value) {
      payload.sessionsCollapsed = true;
    }
    if (contextCollapsed.value) {
      payload.contextCollapsed = true;
    }
    try {
      window.localStorage.setItem(CHAT_RAIL_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Quota or security errors leave the in-memory layout as the source of truth.
    }
  }

  function setRailWidth(
    rail: ChatRail,
    px: number,
    options: { readonly persist?: boolean } = {},
  ): void {
    const clamped = clampRailWidth(rail, px, CHAT_RAIL_BREAKPOINT_WIDE);
    if (rail === "sessions") {
      sessionsWidth.value = clamped;
    } else {
      contextWidth.value = clamped;
    }
    if (options.persist !== false) {
      persist();
    }
  }

  function setCollapsed(rail: ChatRail, collapsed: boolean): void {
    if (rail === "sessions") {
      sessionsCollapsed.value = collapsed;
    } else {
      contextCollapsed.value = collapsed;
    }
    persist();
  }

  function toggleCollapsed(rail: ChatRail): void {
    const current = rail === "sessions" ? sessionsCollapsed.value : contextCollapsed.value;
    setCollapsed(rail, !current);
  }

  return {
    sessionsWidth,
    contextWidth,
    sessionsCollapsed,
    contextCollapsed,
    setRailWidth,
    setCollapsed,
    toggleCollapsed,
    persist,
  };
});
