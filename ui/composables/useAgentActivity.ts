import { type ComputedRef, computed, onUnmounted, ref, watch } from "vue";
import { type ActivityAttempt, projectActivity } from "../activity.js";
import { apiQuery } from "../api.js";
import { translate } from "../i18n/index.js";
import type { ProcessEvent, ProcessResponse } from "../process/types.js";
import type { UseAgentProcess } from "./useAgentProcess.js";

const PAGE_LIMIT = 100;
const MAX_PAGES_PER_CLICK = 5;
const MAX_EVENTS_PER_CLICK = 500;
const LOAD_BATCH = 5;
const TICK_MS = 10_000;

export interface UseAgentActivityOptions {
  readonly appKey: () => string;
  readonly project: () => string;
  readonly enabled: ComputedRef<boolean>;
  readonly process: UseAgentProcess;
}

export interface UseAgentActivity {
  readonly attempts: ComputedRef<readonly ActivityAttempt[]>;
  readonly attemptCount: ComputedRef<number>;
  readonly loading: ComputedRef<boolean>;
  readonly error: ComputedRef<string | null>;
  readonly hasMore: ComputedRef<boolean>;
  readonly remainingLoaded: ComputedRef<number>;
  readonly loaded: ComputedRef<boolean>;
  readonly loadOlder: () => Promise<void>;
  readonly retry: () => Promise<void>;
}

function historyPath(appKey: string, project: string, before: string | null): string {
  const query = new URLSearchParams({ limit: String(PAGE_LIMIT), project });
  if (before !== null) query.set("before", before);
  return `/api/apps/${encodeURIComponent(appKey)}/process?${query.toString()}`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

export function useAgentActivity(options: UseAgentActivityOptions): UseAgentActivity {
  const rawEvents = ref<ProcessEvent[]>([]);
  const cursor = ref<string | null>(null);
  const seeded = ref(false);
  const loadingMore = ref(false);
  const loadError = ref<string | null>(null);
  const visibleCount = ref(1);
  const nowMs = ref(Date.now());
  const serverAttemptCount = ref(0);
  let generation = 0;

  const enabled = computed(() => options.enabled.value);
  const process = options.process;

  function mergeEvents(incoming: readonly ProcessEvent[], replace = false): number {
    const map = new Map<number, ProcessEvent>();
    if (!replace) {
      for (const event of rawEvents.value) map.set(event.id, event);
    }
    const before = map.size;
    for (const event of incoming) map.set(event.id, event);
    rawEvents.value = [...map.values()].sort((left, right) => right.id - left.id);
    return map.size - before;
  }

  watch(
    () => [options.project(), options.appKey()] as const,
    () => {
      generation += 1;
      rawEvents.value = [];
      cursor.value = null;
      seeded.value = false;
      loadingMore.value = false;
      loadError.value = null;
      visibleCount.value = 1;
      serverAttemptCount.value = 0;
    },
    { immediate: true },
  );

  watch(
    () => process.historyError.value,
    (error) => {
      if (!enabled.value) return;
      if (error !== null && !loadError.value) {
        loadError.value =
          error.message.length > 0 ? error.message : translate("app.activity.loadError");
      }
    },
    { immediate: true },
  );

  watch(
    () => process.attemptCount.value,
    (count) => {
      if (count !== undefined) serverAttemptCount.value = Math.max(serverAttemptCount.value, count);
    },
    { immediate: true },
  );

  const projection = computed(() =>
    projectActivity(
      enabled.value ? rawEvents.value : [],
      enabled.value ? process.current.value : null,
      { nowMs: nowMs.value },
    ),
  );

  const oldestAttemptId = computed(() => {
    const events = rawEvents.value;
    return events.length > 0 ? (events[events.length - 1]?.attemptId ?? null) : null;
  });

  const completeAttempts = computed(() => {
    const attempts = projection.value.attempts;
    if (cursor.value !== null && oldestAttemptId.value !== null) {
      return attempts.filter((attempt) => attempt.id !== oldestAttemptId.value);
    }
    return attempts;
  });

  const attempts = computed(() => completeAttempts.value.slice(0, visibleCount.value));
  const attemptCount = computed(() =>
    Math.max(serverAttemptCount.value, projection.value.attempts.length),
  );
  const loaded = computed(() => enabled.value && seeded.value);
  const loading = computed(() => enabled.value && (!seeded.value || loadingMore.value));
  const remainingLoaded = computed(() =>
    Math.max(0, completeAttempts.value.length - visibleCount.value),
  );
  const hasMore = computed(
    () => remainingLoaded.value > 0 || (enabled.value && cursor.value !== null),
  );
  const error = computed(() => loadError.value);

  watch(
    () => [enabled.value, process.historyEvents.value] as const,
    ([active, events]) => {
      if (!active || events === undefined) return;
      if (!seeded.value) {
        mergeEvents(events, true);
        cursor.value = process.historyNextCursor.value ?? null;
        serverAttemptCount.value = process.attemptCount.value ?? 0;
        seeded.value = true;
        loadError.value = null;
        if (completeAttempts.value.length === 0 && cursor.value !== null) {
          void fetchOlderPages(1, generation);
        }
      } else {
        mergeEvents(events, false);
        if (process.attemptCount.value !== undefined) {
          serverAttemptCount.value = Math.max(serverAttemptCount.value, process.attemptCount.value);
        }
      }
    },
    { immediate: true },
  );

  async function fetchOlderPages(targetComplete: number, token: number): Promise<void> {
    if (loadingMore.value || cursor.value === null || !enabled.value) return;
    loadingMore.value = true;
    loadError.value = null;
    let pages = 0;
    let addedEvents = 0;
    try {
      while (
        cursor.value !== null &&
        completeAttempts.value.length < targetComplete &&
        pages < MAX_PAGES_PER_CLICK &&
        addedEvents < MAX_EVENTS_PER_CLICK
      ) {
        const before: string = cursor.value;
        const page: ProcessResponse = await apiQuery<ProcessResponse>(
          historyPath(options.appKey(), options.project(), before),
        );
        if (token !== generation) return;
        const added = mergeEvents(page.events, false);
        addedEvents += Math.max(0, added);
        pages += 1;
        if (page.attemptCount !== undefined) {
          serverAttemptCount.value = Math.max(serverAttemptCount.value, page.attemptCount);
        }
        const next: string | null = page.nextCursor;
        if (next === null || next === before) {
          cursor.value = null;
          break;
        }
        cursor.value = next;
        if (added === 0 && page.events.length === 0) {
          // A short/empty page must still advance; if it did not, stop to avoid a loop.
          if (next === before) break;
        }
      }
    } catch (caught) {
      if (token === generation) {
        loadError.value = errorMessage(caught, translate("app.activity.loadError"));
      }
    } finally {
      if (token === generation) loadingMore.value = false;
    }
  }

  async function loadOlder(): Promise<void> {
    if (loadingMore.value) return;
    const target = visibleCount.value + LOAD_BATCH;
    if (completeAttempts.value.length < target && cursor.value !== null) {
      await fetchOlderPages(target, generation);
    }
    const available = completeAttempts.value.length;
    if (available > visibleCount.value) {
      visibleCount.value = Math.min(target, available);
    }
  }

  async function retry(): Promise<void> {
    loadError.value = null;
    try {
      await process.refetch();
      if (process.historyError.value !== null) {
        throw process.historyError.value;
      }
      if (!seeded.value && process.historyEvents.value !== undefined) {
        mergeEvents(process.historyEvents.value, true);
        cursor.value = process.historyNextCursor.value ?? null;
        seeded.value = true;
      } else if (cursor.value !== null) {
        await fetchOlderPages(visibleCount.value + LOAD_BATCH, generation);
      }
    } catch (caught) {
      loadError.value = errorMessage(caught, translate("app.activity.loadError"));
    }
  }

  const unsubscribe = process.subscribeTransition((event) => {
    if (!enabled.value) return;
    if (rawEvents.value.some((existing) => existing.id === event.id)) return;
    const hadAttempt = rawEvents.value.some((existing) => existing.attemptId === event.attemptId);
    mergeEvents([event], false);
    if (!hadAttempt) visibleCount.value += 1;
  });

  const ticker = setInterval(() => {
    if (enabled.value) nowMs.value = Date.now();
  }, TICK_MS);
  onUnmounted(() => {
    clearInterval(ticker);
    unsubscribe();
  });

  return {
    attempts,
    attemptCount,
    loading,
    error,
    hasMore,
    remainingLoaded,
    loaded,
    loadOlder,
    retry,
  };
}
