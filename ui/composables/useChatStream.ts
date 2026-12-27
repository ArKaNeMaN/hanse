import { onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";
import {
  type ChatStream,
  type ChatStreamDeps,
  type ChatStreamOptions,
  type ChatStreamStatusKind,
  createChatStream,
} from "../chat/stream.js";

export interface UseChatStreamOptions {
  /** Static URL or a reactive getter; a changed URL recreates the stream connection. */
  readonly url: string | (() => string);
  /** Optional reactive gate; while false the stream does not open (local offline/empty targets). */
  readonly enabled?: () => boolean;
  readonly onEvent?: ChatStreamOptions["onEvent"];
  readonly onReady?: ChatStreamOptions["onReady"];
  readonly onResync?: ChatStreamOptions["onResync"];
  readonly onLimit?: ChatStreamOptions["onLimit"];
  readonly onAuthExpired?: ChatStreamOptions["onAuthExpired"];
  readonly onVisible?: () => void;
  readonly deps?: ChatStreamDeps;
}

export interface UseChatStream {
  readonly status: Ref<ChatStreamStatusKind>;
  readonly detail: Ref<string | undefined>;
  readonly stream: ChatStream;
  connect(manual?: boolean): void;
  disconnect(): void;
  dispose(): void;
}

/**
 * Page lifecycle wrapper for the chat stream. It owns exactly one adapter and one connection:
 * mount connects, pagehide closes for bfcache, pageshow reconnects once when visible, and unmount
 * disposes every handler/timer/listener. If the URL getter yields a new URL (for example a local
 * target switch), the old stream is disposed before a new connection is opened. An optional
 * reactive `enabled` gate keeps local empty or offline targets from opening an SSE connection.
 */
export function useChatStream(options: UseChatStreamOptions): UseChatStream {
  const status = ref<ChatStreamStatusKind>("connecting");
  const detail = ref<string | undefined>(undefined);

  const resolveUrl = (): string =>
    typeof options.url === "function" ? options.url() : options.url;
  let disposed = false;
  let active: ChatStream | null = null;
  let activeUrl = "";

  function build(url: string): ChatStream {
    return createChatStream({
      url,
      onEvent: (event) => options.onEvent?.(event),
      onReady: (event) => options.onReady?.(event),
      onResync: (reason) => options.onResync?.(reason),
      onLimit: (message) => options.onLimit?.(message),
      onAuthExpired: () => options.onAuthExpired?.(),
      ...(options.deps === undefined ? {} : { deps: options.deps }),
      onStatus: (kind, nextDetail) => {
        status.value = kind;
        detail.value = nextDetail;
      },
    });
  }

  function ensureStream(): ChatStream {
    const url = resolveUrl();
    if (active !== null && activeUrl === url) {
      return active;
    }
    active?.dispose();
    activeUrl = url;
    status.value = "connecting";
    detail.value = undefined;
    active = build(url);
    return active;
  }

  const stream: ChatStream = {
    connect(manual = false) {
      if (disposed) return;
      ensureStream().connect(manual);
    },
    disconnect() {
      active?.disconnect();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active?.dispose();
      active = null;
    },
    status() {
      return active?.status() ?? "connecting";
    },
    failures() {
      return active?.failures() ?? 0;
    },
    streamID() {
      return active?.streamID() ?? null;
    },
    lastSeq(streamID: string) {
      return active?.lastSeq(streamID) ?? 0;
    },
  };

  const enabled = (): boolean => options.enabled?.() ?? true;
  let mounted = false;
  let suspended = false;
  const win =
    options.deps?.document?.defaultView ?? (typeof window === "undefined" ? undefined : window);
  const doc = options.deps?.document ?? (typeof document === "undefined" ? undefined : document);

  const onPageHide = (): void => {
    suspended = true;
    active?.disconnect();
  };
  const onPageShow = (): void => {
    if (!suspended) {
      return;
    }
    suspended = false;
    if (!enabled() || doc?.visibilityState === "hidden") {
      return;
    }
    options.onVisible?.();
    stream.connect(false);
  };
  const onBeforeUnload = (): void => {
    active?.disconnect();
  };
  const shouldReconnect = (): boolean => {
    const kind = active?.status() ?? "connecting";
    return kind !== "live" && kind !== "paused";
  };
  const onVisibility = (): void => {
    if (doc?.visibilityState !== "visible" || suspended || !enabled()) {
      return;
    }
    options.onVisible?.();
    if (shouldReconnect()) {
      stream.connect(false);
    }
  };
  const onOnline = (): void => {
    if (suspended || doc?.visibilityState === "hidden" || !enabled()) {
      return;
    }
    if (shouldReconnect()) {
      stream.connect(false);
    }
  };

  watch(
    () => [resolveUrl(), enabled()] as const,
    ([url, activeEnabled], previous) => {
      if (!mounted || previous === undefined) {
        return;
      }
      const urlChanged = url !== previous[0];
      const enabledChanged = activeEnabled !== previous[1];
      if (!urlChanged && !enabledChanged) {
        return;
      }
      if (!activeEnabled) {
        if (urlChanged) {
          active?.dispose();
          active = null;
          activeUrl = "";
        } else {
          active?.disconnect();
        }
        return;
      }
      if (urlChanged) {
        active?.dispose();
        active = null;
        activeUrl = "";
        status.value = "connecting";
        detail.value = undefined;
      } else {
        active?.disconnect();
      }
      options.onVisible?.();
      stream.connect(false);
    },
  );

  onMounted(() => {
    mounted = true;
    win?.addEventListener("pagehide", onPageHide);
    win?.addEventListener("pageshow", onPageShow);
    win?.addEventListener("beforeunload", onBeforeUnload);
    win?.addEventListener("online", onOnline);
    doc?.addEventListener("visibilitychange", onVisibility);
    if (enabled()) {
      stream.connect(false);
    }
  });

  onBeforeUnmount(() => {
    mounted = false;
    win?.removeEventListener("pagehide", onPageHide);
    win?.removeEventListener("pageshow", onPageShow);
    win?.removeEventListener("beforeunload", onBeforeUnload);
    win?.removeEventListener("online", onOnline);
    doc?.removeEventListener("visibilitychange", onVisibility);
    stream.dispose();
  });

  return {
    status,
    detail,
    stream,
    connect: (manual = false) => stream.connect(manual),
    disconnect: () => stream.disconnect(),
    dispose: () => stream.dispose(),
  };
}
