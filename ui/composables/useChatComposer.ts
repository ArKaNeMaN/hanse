/**
 * Composer lifecycle: draft persistence, optimistic send/delivery, pending recovery, and abort.
 *
 * Exactly one instance exists per ChatPage mount. It is the only owner of the draft timers,
 * keepalive flushes, send/abort generations, the intentional-abort window, the bounded
 * `sending -> unknown` transition, and draft/send persistence.
 */

import { type ComputedRef, computed, isRef, nextTick, onBeforeUnmount, watch } from "vue";
import {
  type AttachmentView,
  attachmentKindForMime,
  attachmentModeValue,
  attachmentSendPayload,
  canSendDraft,
  chatTextTooLarge,
  composerAction,
  draftAutoDeleteEligible,
  draftIsEmpty,
  draftTextForSave,
  isSlashCommandOnly,
  MAX_CHAT_TEXT_BYTES,
  normalizeAttachment,
  normalizeAttachments,
  normalizePendingSends,
  type PendingSendView,
} from "../../assets/chat-core.js";
import { supports } from "../../src/shared/chat-contract.js";
import {
  type ApiRequestOptions,
  apiMutation,
  apiQuery,
  reloadForUiVersion,
  responseRequiresUiReload,
  UI_VERSION,
  UI_VERSION_HEADER,
} from "../api.js";
import {
  type AttachmentChip,
  attachmentErrorMessage,
  chipFromFile,
  chipFromView,
  contentDispositionFor,
  localAttachmentKey,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_CONCURRENT_UPLOADS,
} from "../chat/attachments.js";
import {
  abortUrl,
  attachmentsUrl,
  attachmentUrl,
  classifySendError,
  deleteIfEmptyUrl,
  draftUrl,
  isAsyncUnavailable,
  isIntentionalAbortEvent,
  isSessionGone,
  localMessageID,
  messagesUrl,
  parseAcceptedMessageID,
  pendingRetryUrl,
  pendingUrl,
  postPrompt,
  sendFailureMessage,
  sessionsUrl,
} from "../chat/send.js";
import { type ChatTargetScope, managedChatScope } from "../chat/target.js";
import { useChatTurnStore } from "../chat/turn-state.js";
import { translate } from "../i18n/index.js";
import { useChatComposerStore } from "../stores/chat-composer.js";
import { useChatFeedStore } from "../stores/chat-feed.js";

const DRAFT_SAVE_DEBOUNCE_MS = 500;
const UNKNOWN_GRACE_MS = 1_500;
const SEND_UNKNOWN_TIMEOUT_MS = 15_000;
const DELETE_IF_EMPTY_DEBOUNCE_MS = 1_000;
const ABORT_SETTLE_INTERVAL_MS = 400;
const ABORT_SETTLE_MAX_TICKS = 12;
const ABORT_SUPPRESS_MS = 5_000;
const SESSION_WAIT_MS = 300;

interface DraftResponse {
  readonly text?: unknown;
  readonly attachments?: unknown;
  readonly pendingSends?: unknown;
  readonly quota?: { readonly percent?: unknown };
  readonly updatedAt?: unknown;
}

export interface UseChatComposerOptions {
  readonly app: ComputedRef<string> | { readonly value: string };
  readonly project: ComputedRef<string> | { readonly value: string };
  /** Target scope; when omitted the managed app/project scope is derived. */
  readonly scope?: ComputedRef<ChatTargetScope> | ChatTargetScope;
  readonly sessionID: ComputedRef<string | null> | { readonly value: string | null };
  readonly stopped: ComputedRef<boolean> | { readonly value: boolean };
  readonly deletionPending: ComputedRef<boolean> | { readonly value: boolean };
  readonly selectSession: (sessionID: string) => void;
  readonly hasHistory: () => boolean;
  readonly refreshMessages: (sessionID: string) => Promise<void> | void;
  readonly onSessionGone: (sessionID: string) => void;
  readonly onSessionDeleted: (sessionID: string) => void;
  readonly onToast?: (message: string, tone: "success" | "error") => void;
  readonly onSent?: (sessionID: string) => void;
  readonly onUnauthorized?: (nextPath: string) => void;
}

type Timer = ReturnType<typeof setTimeout>;

export function useChatComposer(options: UseChatComposerOptions) {
  const store = useChatComposerStore();
  const feed = useChatFeedStore();
  const turn = useChatTurnStore();
  const draft = computed(() => store.draft);
  const error = computed(() => store.error);
  const delivery = computed(() => store.delivery);
  const pendingSends = computed(() => store.pendingSends);
  const abortPending = computed(() => store.abortPending);
  const acceptance = computed(() => store.acceptance);
  const attachments = computed(() => store.attachments);
  const attachmentQuota = computed(() => store.attachmentQuota);
  const attachmentsBusy = computed(() =>
    store.attachments.some((chip) => chip.status === "uploading"),
  );
  const attachmentsFailed = computed(() =>
    store.attachments.some((chip) => chip.status === "error"),
  );
  const readyAttachments = computed(() =>
    canAttachments.value
      ? store.attachments.filter((chip) => chip.status === "ready" && chip.id.length > 0)
      : [],
  );

  function currentScope(): ChatTargetScope {
    const option = options.scope;
    if (option === undefined) {
      return managedChatScope({
        app: options.app.value,
        project: options.project.value,
      });
    }
    return isRef(option) ? option.value : option;
  }
  const capabilities = computed(() => currentScope().capabilities);
  const canAttachments = computed(() => supports(capabilities.value, "attachments.upload"));
  const canAbort = computed(() => supports(capabilities.value, "turn.abort"));
  const canCreateSessions = computed(() => supports(capabilities.value, "sessions.create"));
  const scopeUnavailable = computed(() => {
    const scope = currentScope();
    return scope.kind === "local" && (!scope.online || scope.id.length === 0);
  });
  store.bindWorkspace(currentScope().key);
  let activeSession = options.sessionID.value;
  store.setSession(activeSession);
  let actionSeq = 0;
  let editSeq = 0;
  let draftTimer: Timer | undefined;
  let unknownGraceTimer: Timer | undefined;
  let sendTimeoutTimer: Timer | undefined;
  let deleteEmptyTimer: Timer | undefined;
  let pendingPollTimer: Timer | undefined;
  let pendingPollAttempts = 0;
  let abortSettleTimer: ReturnType<typeof setInterval> | undefined;
  let abortSettleTicks = 0;
  let loadSeq = 0;
  let saveChain: Promise<void> = Promise.resolve();
  let disposed = false;
  let activeUploads = 0;
  let preserveAttachmentsOnSwitch = false;
  let preserveDraftForSession: string | null = null;
  let preserveDraftOnNextSwitch = false;
  const sessionScopes = new Map<string, ChatTargetScope>();
  const xhrByKey = new Map<string, XMLHttpRequest>();
  const cancelledUploads = new Set<string>();
  const suppressAbortUntil = new Map<string, number>();
  const cleanup: Array<() => void> = [];

  function scope(): ChatTargetScope {
    return currentScope();
  }

  function authOptions(): ApiRequestOptions {
    return options.onUnauthorized === undefined ? {} : { onUnauthorized: options.onUnauthorized };
  }

  function currentStatusType(): string | undefined {
    const status = feed.thread.agentStatus;
    return status !== null && typeof status.type === "string" ? status.type : undefined;
  }

  const turnActive = computed(() => {
    feed.revision;
    const type = currentStatusType();
    return type === "busy" || type === "retry";
  });

  const hasDraft = computed(() =>
    canSendDraft({ text: store.draft, attachmentCount: readyAttachments.value.length }),
  );
  const action = computed(() =>
    composerAction({
      turnActive: turnActive.value,
      hasDraft: hasDraft.value,
      sessionId: options.sessionID.value,
      acceptanceBusy: store.delivery === "sending" || store.delivery === "unknown",
      abortPending: store.abortPending,
    }),
  );
  const mode = computed<"send" | "stop">(() => action.value.mode);
  const composedDisabled = computed(
    () => options.stopped.value || options.deletionPending.value || scopeUnavailable.value,
  );
  const sendDisabled = computed(
    () =>
      composedDisabled.value ||
      store.delivery === "sending" ||
      store.delivery === "unknown" ||
      attachmentsBusy.value ||
      attachmentsFailed.value ||
      !hasDraft.value,
  );
  const stopDisabled = computed(
    () => composedDisabled.value || store.abortPending || !canAbort.value,
  );
  const showRecovery = computed(
    () =>
      store.delivery === "unknown" && store.acceptance !== null && store.acceptance.exposeRecovery,
  );

  function cancelDraftTimer(): void {
    if (draftTimer !== undefined) {
      clearTimeout(draftTimer);
      draftTimer = undefined;
    }
  }

  function cancelUnknownGrace(): void {
    if (unknownGraceTimer !== undefined) {
      clearTimeout(unknownGraceTimer);
      unknownGraceTimer = undefined;
    }
  }

  function cancelSendTimeout(): void {
    if (sendTimeoutTimer !== undefined) {
      clearTimeout(sendTimeoutTimer);
      sendTimeoutTimer = undefined;
    }
  }

  function scheduleSendTimeout(session: string, seq: number, tempID: string): void {
    cancelSendTimeout();
    sendTimeoutTimer = setTimeout(() => {
      sendTimeoutTimer = undefined;
      if (disposed || seq !== actionSeq || options.sessionID.value !== session) {
        return;
      }
      if (store.delivery !== "sending") {
        return;
      }
      feed.setOptimisticState(tempID, "unknown");
      store.markUnknown(null);
      scheduleUnknownGrace(session);
      void loadDraft(session, { applyText: false });
      void options.refreshMessages(session);
    }, SEND_UNKNOWN_TIMEOUT_MS);
  }

  function cancelDeleteEmpty(): void {
    if (deleteEmptyTimer !== undefined) {
      clearTimeout(deleteEmptyTimer);
      deleteEmptyTimer = undefined;
    }
  }

  function cancelPendingPoll(): void {
    if (pendingPollTimer !== undefined) {
      clearTimeout(pendingPollTimer);
      pendingPollTimer = undefined;
    }
  }

  function stopAbortSettle(): void {
    if (abortSettleTimer !== undefined) {
      clearInterval(abortSettleTimer);
      abortSettleTimer = undefined;
    }
    abortSettleTicks = 0;
  }

  async function saveNow(
    session: string,
    text: string,
    settings: { readonly keepalive?: boolean; readonly force?: boolean } = {},
    targetScope?: ChatTargetScope,
  ): Promise<void> {
    const body = draftTextForSave(text);
    if (chatTextTooLarge(body)) {
      return;
    }
    const last = store.lastSavedFor(session);
    if (settings.force !== true && last === body) {
      return;
    }
    if (settings.force !== true && body.length === 0 && last === undefined) {
      return;
    }
    const draftScope = targetScope ?? scope();
    if (settings.keepalive === true) {
      if (typeof fetch !== "function") {
        return;
      }
      try {
        const response = await fetch(draftUrl(draftScope, session), {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-hanse-client": "spa",
            [UI_VERSION_HEADER]: UI_VERSION,
          },
          body: JSON.stringify({ text: body }),
          credentials: "same-origin",
          cache: "no-store",
          keepalive: true,
        });
        if (!response.ok) {
          if (await responseRequiresUiReload(response)) {
            reloadForUiVersion();
          }
          return;
        }
        store.setLastSaved(session, body);
      } catch {
        // Keepalive is best effort during hide/unload.
      }
      return;
    }
    try {
      await apiMutation<{ text?: unknown }>(
        draftUrl(draftScope, session),
        { json: { text: body } },
        { method: "PUT", ...authOptions() },
      );
      store.setLastSaved(session, body);
    } catch (caught) {
      if (isSessionGone(caught)) {
        options.onSessionGone(session);
      }
    }
  }

  function queueSave(
    session: string,
    text: string,
    settings: { readonly keepalive?: boolean; readonly force?: boolean } = {},
    targetScope?: ChatTargetScope,
  ): Promise<void> {
    const run = (): Promise<void> => saveNow(session, text, settings, targetScope);
    saveChain = saveChain.then(run, run);
    return saveChain;
  }

  function scheduleDraftSave(session: string, text: string): void {
    cancelDraftTimer();
    draftTimer = setTimeout(() => {
      draftTimer = undefined;
      if (disposed) {
        return;
      }
      void queueSave(session, text);
    }, DRAFT_SAVE_DEBOUNCE_MS);
  }

  async function maybeDeleteEmpty(session: string): Promise<void> {
    if (
      !draftAutoDeleteEligible({
        text: store.draft,
        attachmentCount: store.attachments.length,
        hasPending: store.pendingSends.length > 0,
        acceptanceBusy: store.delivery === "sending" || store.delivery === "unknown",
        draftLoaded: true,
        hasHistory: options.hasHistory(),
      })
    ) {
      cancelDeleteEmpty();
      return;
    }
    cancelDeleteEmpty();
    deleteEmptyTimer = setTimeout(() => {
      deleteEmptyTimer = undefined;
      void (async () => {
        try {
          const result = await apiMutation<{ deleted?: unknown }>(
            deleteIfEmptyUrl(scope(), session),
            { json: {} },
            authOptions(),
          );
          if (result !== null && typeof result === "object" && result.deleted === true) {
            store.setLastSaved(session, "");
            options.onSessionDeleted(session);
          }
        } catch (caught) {
          if (isSessionGone(caught)) {
            options.onSessionGone(session);
          }
        }
      })();
    }, DELETE_IF_EMPTY_DEBOUNCE_MS);
  }

  function handleInput(text: string): void {
    if (disposed) {
      return;
    }
    store.setDraft(text);
    store.setError(null);
    editSeq += 1;
    const session = options.sessionID.value;
    if (session === null) {
      cancelDraftTimer();
      return;
    }
    if (isSlashCommandOnly(text)) {
      cancelDraftTimer();
      return;
    }
    if (draftIsEmpty({ text, attachmentCount: store.attachments.length })) {
      cancelDraftTimer();
      cancelDeleteEmpty();
      void queueSave(session, "").then(() => maybeDeleteEmpty(session));
      return;
    }
    cancelDeleteEmpty();
    scheduleDraftSave(session, text);
  }

  function flushForSwitch(session = store.sessionID ?? options.sessionID.value): void {
    if (session === null) {
      return;
    }
    cancelDraftTimer();
    const text = store.draft;
    const targetScope = sessionScopes.get(session) ?? scope();
    void queueSave(session, text, {}, targetScope);
  }

  function applyDraftQuota(quota: { readonly percent?: unknown } | undefined): void {
    const percent = quota === undefined ? undefined : quota.percent;
    store.setAttachmentQuota(
      typeof percent === "number" && Number.isFinite(percent) ? percent : null,
    );
  }

  function applyDraftAttachments(views: readonly AttachmentView[]): void {
    if (!canAttachments.value) {
      store.setAttachments([]);
      return;
    }
    const preserved = store.attachments.filter(
      (chip) => chip.status === "uploading" || chip.status === "error",
    );
    const next: AttachmentChip[] = views.map((view) => chipFromView(view));
    for (const chip of preserved) {
      if (!next.some((candidate) => candidate.id.length > 0 && candidate.id === chip.id)) {
        next.push(chip);
      }
    }
    store.setAttachments(next);
  }

  function startPendingUploads(): void {
    const pending = store.attachments.filter(
      (chip) => chip.status === "uploading" && !chip.started,
    );
    for (const chip of pending) {
      if (activeUploads >= MAX_CONCURRENT_UPLOADS) break;
      store.updateAttachment(chip.key, { started: true });
      activeUploads += 1;
      void uploadAttachment(chip.key);
    }
  }

  function uploadRequest(key: string, file: File, session: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", attachmentsUrl(scope(), session));
      xhr.setRequestHeader("Content-Disposition", contentDispositionFor(file.name));
      if (file.type.length > 0) xhr.setRequestHeader("Content-Type", file.type);
      xhrByKey.set(key, xhr);
      xhr.upload.addEventListener("progress", (event) => {
        if (!event.lengthComputable) return;
        const progress = Math.min(99, Math.max(0, Math.round((event.loaded / event.total) * 100)));
        store.updateAttachment(key, { progress });
      });
      xhr.addEventListener("load", () => {
        xhrByKey.delete(key);
        let parsed: unknown;
        try {
          parsed = JSON.parse(xhr.responseText) as unknown;
        } catch {
          parsed = undefined;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed);
          return;
        }
        const body =
          typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
        const failure = new Error(
          typeof body.error === "string" && body.error.length > 0
            ? body.error
            : translate("chat.composer.uploadFailedStatus", { status: xhr.status }),
        ) as Error & { status?: number; code?: string };
        failure.status = xhr.status;
        if (typeof body.code === "string") failure.code = body.code;
        reject(failure);
      });
      xhr.addEventListener("error", () => {
        xhrByKey.delete(key);
        reject(new Error(translate("chat.composer.uploadFailed")));
      });
      xhr.addEventListener("abort", () => {
        xhrByKey.delete(key);
        reject(new Error(translate("chat.composer.uploadCancelled")));
      });
      xhr.send(file);
    });
  }

  async function uploadAttachment(key: string): Promise<void> {
    if (!canAttachments.value) return;
    const chip = store.attachments.find((candidate) => candidate.key === key);
    if (chip === undefined || chip.file === null) {
      activeUploads = Math.max(0, activeUploads - 1);
      return;
    }
    try {
      let session = options.sessionID.value;
      if (session === null) {
        session = await createSession({
          title:
            store.draft.trim().length === 0
              ? translate("chat.composer.attachmentLabel")
              : undefined,
          preserveAttachments: true,
        });
        if (session === null) throw new Error(translate("chat.composer.sessionCreate"));
      }
      if (!store.attachments.some((candidate) => candidate.key === key)) return;
      store.updateAttachment(key, { sessionID: session });
      const data = await uploadRequest(key, chip.file, session);
      if (!store.attachments.some((candidate) => candidate.key === key)) return;
      const body =
        typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
      const view = normalizeAttachment(body.attachment);
      if (view === null) throw new Error(translate("chat.composer.uploadResponseInvalid"));
      const quota =
        typeof body.quota === "object" && body.quota !== null
          ? (body.quota as { percent?: unknown })
          : undefined;
      const percent = quota === undefined ? undefined : quota.percent;
      if (typeof percent === "number" && Number.isFinite(percent)) {
        store.setAttachmentQuota(percent);
      }
      store.updateAttachment(key, {
        ...view,
        key,
        status: "ready",
        progress: 100,
        error: null,
        errorCode: null,
        started: true,
        sessionID: session,
        file: null,
      });
      store.setError(null);
    } catch (caught) {
      if (!store.attachments.some((candidate) => candidate.key === key)) return;
      if (cancelledUploads.has(key)) {
        cancelledUploads.delete(key);
        store.removeAttachment(key);
        return;
      }
      const errorCode =
        typeof caught === "object" &&
        caught !== null &&
        typeof (caught as { code?: unknown }).code === "string"
          ? (caught as { code: string }).code
          : null;
      store.updateAttachment(key, {
        status: "error",
        progress: 0,
        error: attachmentErrorMessage(caught),
        errorCode,
        started: true,
      });
    } finally {
      activeUploads = Math.max(0, activeUploads - 1);
      if (!disposed) startPendingUploads();
    }
  }

  async function addFiles(files: readonly File[]): Promise<void> {
    if (disposed || !canAttachments.value) return;
    const selected = files.filter((file) => file instanceof File);
    if (selected.length === 0) return;
    const accepted: File[] = [];
    for (const file of selected) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        options.onToast?.(translate("chat.composer.uploadTooLarge", { name: file.name }), "error");
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length === 0) return;
    if (store.attachments.length + accepted.length > MAX_ATTACHMENTS) {
      store.setError(translate("chat.composer.attachAtMost", { max: MAX_ATTACHMENTS }));
      return;
    }
    const chips = accepted.map((file) => {
      const chip = chipFromFile(file, localAttachmentKey());
      return { ...chip, kind: attachmentKindForMime(file.type) };
    });
    store.setAttachments([...store.attachments, ...chips]);
    store.setError(null);
    startPendingUploads();
  }

  function cancelUpload(key: string): void {
    const xhr = xhrByKey.get(key);
    cancelledUploads.add(key);
    xhrByKey.delete(key);
    if (xhr !== undefined) xhr.abort();
    store.removeAttachment(key);
    startPendingUploads();
  }

  async function retryAttachment(key: string): Promise<void> {
    const chip = store.attachments.find((candidate) => candidate.key === key);
    if (chip === undefined || chip.status !== "error") return;
    store.updateAttachment(key, {
      status: "uploading",
      progress: 0,
      error: null,
      errorCode: null,
      started: false,
    });
    startPendingUploads();
  }

  async function removeAttachment(key: string): Promise<void> {
    const chip = store.attachments.find((candidate) => candidate.key === key);
    if (chip === undefined) return;
    if (chip.status === "uploading") {
      cancelUpload(key);
      return;
    }
    if (chip.id.length > 0) {
      try {
        await apiMutation<unknown>(
          attachmentUrl(scope(), chip.id),
          { json: {} },
          { method: "DELETE", ...authOptions() },
        );
      } catch (caught) {
        options.onToast?.(attachmentErrorMessage(caught), "error");
        await loadDraft(store.sessionID ?? options.sessionID.value ?? "", {
          applyText: false,
          preserveAttachments: false,
        });
        return;
      }
    }
    store.removeAttachment(key);
    const session = options.sessionID.value;
    if (session !== null) {
      if (draftIsEmpty({ text: store.draft, attachmentCount: store.attachments.length })) {
        void queueSave(session, "").then(() => maybeDeleteEmpty(session));
      } else {
        scheduleDraftSave(session, store.draft);
      }
    }
  }

  async function setAttachmentMode(key: string, mode: "auto" | "inline" | "file"): Promise<void> {
    const chip = store.attachments.find((candidate) => candidate.key === key);
    if (chip === undefined || chip.status !== "ready" || chip.id.length === 0) return;
    const resolved = attachmentModeValue(chip.kind, mode);
    try {
      const data = await apiMutation<unknown>(
        attachmentUrl(scope(), chip.id),
        { json: { mode: resolved } },
        { method: "PATCH", ...authOptions() },
      );
      const body =
        typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
      const view = normalizeAttachment(body.attachment ?? data);
      if (view === null) throw new Error(translate("chat.composer.attachmentResponseInvalid"));
      store.updateAttachment(key, {
        ...view,
        key,
        status: "ready",
        progress: 100,
        error: null,
        errorCode: null,
        started: true,
        file: null,
      });
    } catch (caught) {
      options.onToast?.(attachmentErrorMessage(caught), "error");
    }
  }

  async function loadDraft(
    session: string,
    settings: { readonly applyText?: boolean; readonly preserveAttachments?: boolean } = {},
  ): Promise<DraftResponse | null> {
    if (session.length === 0 || options.stopped.value) {
      return null;
    }
    const seq = ++loadSeq;
    store.setSession(session);
    const requestScope = scope();
    sessionScopes.set(session, requestScope);
    const expectedEdit = editSeq;
    try {
      const data = await apiQuery<DraftResponse>(draftUrl(requestScope, session), authOptions());
      if (disposed || seq !== loadSeq || options.sessionID.value !== session) {
        return null;
      }
      const pending =
        currentScope().kind === "local" ? [] : normalizePendingSends(data.pendingSends);
      store.setPending(pending);
      if (settings.preserveAttachments !== true) {
        applyDraftAttachments(canAttachments.value ? normalizeAttachments(data.attachments) : []);
      }
      applyDraftQuota(data.quota);
      const text = typeof data.text === "string" ? data.text : "";
      store.setLastSaved(session, draftTextForSave(text));
      if (settings.applyText !== false && expectedEdit === editSeq) {
        store.setDraft(text);
      }
      schedulePendingPoll(session);
      return data;
    } catch (caught) {
      if (isSessionGone(caught)) {
        options.onSessionGone(session);
      }
      return null;
    }
  }

  function schedulePendingPoll(session: string): void {
    const unresolved = store.pendingSends.some(
      (entry) => entry.state === "sending" || entry.state === "unknown",
    );
    if (!unresolved) {
      cancelPendingPoll();
      pendingPollAttempts = 0;
      return;
    }
    if (pendingPollTimer !== undefined || pendingPollAttempts >= 8) {
      return;
    }
    pendingPollTimer = setTimeout(() => {
      pendingPollTimer = undefined;
      pendingPollAttempts += 1;
      if (options.sessionID.value === session) {
        void loadDraft(session, { applyText: false });
      }
    }, 2_000);
  }

  function resetTransientState(preserveSendState = false): void {
    if (!preserveSendState) {
      store.setError(null);
      store.clearAcceptance();
    }
    store.setPending([]);
    store.setAbortPending(false);
  }

  async function handleSessionChange(previous: string | null, next: string | null): Promise<void> {
    const preserveAttachments = preserveAttachmentsOnSwitch;
    preserveAttachmentsOnSwitch = false;
    const preserveDraft =
      preserveDraftOnNextSwitch ||
      (preserveDraftForSession !== null && preserveDraftForSession === next);
    if (preserveDraftOnNextSwitch) {
      preserveDraftOnNextSwitch = false;
    }
    if (preserveDraftForSession !== null && preserveDraftForSession === next) {
      preserveDraftForSession = null;
    }
    if (!preserveDraft) {
      actionSeq += 1;
      cancelUnknownGrace();
      cancelSendTimeout();
    }
    cancelDraftTimer();
    cancelDeleteEmpty();
    cancelPendingPoll();
    stopAbortSettle();
    pendingPollAttempts = 0;
    if (previous !== null && previous !== next) {
      flushForSwitch(previous);
    }
    store.setSession(next);
    resetTransientState(preserveDraft);
    editSeq += 1;
    if (!preserveDraft) {
      store.setDraft("");
    }
    if (next === null) {
      store.setAttachments([]);
      store.setAttachmentQuota(null);
      return;
    }
    if (!preserveAttachments) {
      store.setAttachments([]);
      store.setAttachmentQuota(null);
    }
    await loadDraft(next, {
      ...(preserveDraft ? { applyText: false } : {}),
      ...(preserveAttachments ? { preserveAttachments: true } : {}),
    });
  }

  function scheduleUnknownGrace(session: string): void {
    cancelUnknownGrace();
    unknownGraceTimer = setTimeout(() => {
      unknownGraceTimer = undefined;
      if (
        !disposed &&
        options.sessionID.value === session &&
        store.delivery === "unknown" &&
        store.acceptance !== null
      ) {
        store.exposeRecovery(true);
      }
    }, UNKNOWN_GRACE_MS);
  }

  async function waitForSession(sessionID: string): Promise<boolean> {
    const started = Date.now();
    for (;;) {
      if (options.sessionID.value === sessionID && feed.thread.sessionID === sessionID) {
        return true;
      }
      if (Date.now() - started > SESSION_WAIT_MS) {
        return options.sessionID.value === sessionID;
      }
      await nextTick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async function createSession(
    settings: {
      readonly title?: string;
      readonly preserveAttachments?: boolean;
      readonly preserveDraft?: boolean;
    } = {},
  ): Promise<string | null> {
    if (!canCreateSessions.value || scopeUnavailable.value) {
      store.setError(translate("chat.composer.sessionCreate"));
      return null;
    }
    try {
      const body =
        typeof settings.title === "string" && settings.title.length > 0
          ? { title: settings.title }
          : {};
      const created = await apiMutation<{ id?: unknown }>(
        sessionsUrl(scope()),
        { json: body },
        authOptions(),
      );
      const id = typeof created.id === "string" && created.id.length > 0 ? created.id : null;
      if (id === null) {
        return null;
      }
      sessionScopes.set(id, scope());
      preserveAttachmentsOnSwitch = settings.preserveAttachments === true;
      preserveDraftForSession = settings.preserveDraft === true ? id : null;
      options.selectSession(id);
      await waitForSession(id);
      return id;
    } catch (caught) {
      store.setError(sendFailureMessage(caught));
      return null;
    }
  }

  function clearSentDraft(session: string, sentText: string): void {
    if (store.draft !== sentText) {
      return;
    }
    store.setDraft("");
    store.setLastSaved(session, "");
  }

  async function send(): Promise<boolean> {
    if (
      disposed ||
      options.stopped.value ||
      options.deletionPending.value ||
      scopeUnavailable.value
    ) {
      return false;
    }
    if (store.inFlight) {
      return false;
    }
    const text = store.draft;
    const sentChips = readyAttachments.value;
    if (!canSendDraft({ text, attachmentCount: sentChips.length })) {
      return false;
    }
    if (chatTextTooLarge(text)) {
      store.setError(
        translate("chat.composer.messageTooLarge", { kib: MAX_CHAT_TEXT_BYTES / 1024 }),
      );
      return false;
    }
    if (attachmentsBusy.value) {
      store.setError(translate("chat.composer.attachmentsBusy"));
      return false;
    }
    if (attachmentsFailed.value) {
      store.setError(translate("chat.composer.attachmentsFailed"));
      return false;
    }
    const sentViews = sentChips
      .map((chip) => normalizeAttachment(chip))
      .filter((view): view is AttachmentView => view !== null);
    const sentPayload = attachmentSendPayload(sentViews);
    const seq = ++actionSeq;
    cancelUnknownGrace();
    cancelDraftTimer();
    cancelDeleteEmpty();
    store.setAbortPending(false);
    stopAbortSettle();
    store.setDelivery("sending");
    store.setError(null);
    const restore = text;
    let session = options.sessionID.value;
    let tempID: string | null = null;
    try {
      if (session === null) {
        session = await createSession({ preserveAttachments: true, preserveDraft: true });
        if (session === null || seq !== actionSeq) {
          store.clearAcceptance();
          if (store.draft.length === 0) {
            store.setDraft(restore);
          }
          return false;
        }
      }
      await queueSave(session, text);
      if (seq !== actionSeq || options.sessionID.value !== session) {
        store.clearAcceptance();
        return false;
      }
      const ready = await waitForSession(session);
      if (!ready || seq !== actionSeq) {
        store.clearAcceptance();
        return false;
      }
      tempID = localMessageID();
      feed.insertOptimisticMessage({ id: tempID, text, attachments: sentViews });
      store.beginAcceptance({ tempID, text, sessionID: session });
      store.setLastSaved(session, "");
      scheduleSendTimeout(session, seq, tempID);
      let response: unknown;
      try {
        response = await postPrompt(
          messagesUrl(scope(), session, true),
          text,
          authOptions(),
          sentPayload,
        );
      } catch (caught) {
        if (isAsyncUnavailable(caught)) {
          response = await postPrompt(
            messagesUrl(scope(), session, false),
            text,
            authOptions(),
            sentPayload,
          );
        } else {
          throw caught;
        }
      } finally {
        cancelSendTimeout();
      }
      if (seq !== actionSeq || options.sessionID.value !== session) {
        return false;
      }
      const serverID = parseAcceptedMessageID(response);
      if (serverID === null) {
        const unknown = new TypeError(translate("chat.composer.deliveryUnknownChecking"));
        throw unknown;
      }
      store.setServerID(serverID);
      feed.rekeyOptimistic({ tempID, serverID });
      store.setAcceptanceState("accepted");
      feed.clearOptimisticState(serverID);
      clearSentDraft(session, text);
      const sentKeys = new Set(sentChips.map((chip) => chip.key));
      if (store.attachments.some((chip) => sentKeys.has(chip.key))) {
        store.setAttachments(store.attachments.filter((chip) => !sentKeys.has(chip.key)));
      }
      forwardSent(session);
      return true;
    } catch (caught) {
      if (seq !== actionSeq) {
        return false;
      }
      const failure = classifySendError(caught);
      if (failure.kind === "auth") {
        return false;
      }
      if (failure.kind === "session_gone") {
        if (tempID !== null) {
          feed.removeMessage(tempID);
        }
        store.clearAcceptance();
        preserveDraftOnNextSwitch = true;
        options.onSessionGone(session ?? "");
        return false;
      }
      if (failure.kind === "unknown") {
        if (tempID !== null && failure.messageID !== null) {
          feed.rekeyOptimistic({ tempID, serverID: failure.messageID });
          feed.setOptimisticState(failure.messageID, "unknown");
        } else if (tempID !== null) {
          feed.setOptimisticState(tempID, "unknown");
        }
        store.markUnknown(failure.messageID);
        if (session !== null) {
          scheduleUnknownGrace(session);
          void loadDraft(session, { applyText: false });
          void options.refreshMessages(session);
        }
        return true;
      }
      if (tempID !== null) {
        feed.removeMessage(tempID);
      }
      store.clearAcceptance();
      store.setDelivery("failed");
      store.setError(failure.message);
      return false;
    }
  }

  function forwardSent(session: string): void {
    options.onSent?.(session);
  }

  async function checkAgain(): Promise<void> {
    const session = options.sessionID.value;
    const current = store.acceptance;
    if (session === null || current === null || current.state !== "unknown") {
      return;
    }
    cancelUnknownGrace();
    store.exposeRecovery(false);
    await options.refreshMessages(session);
    await loadDraft(session, { applyText: false });
    if (disposed || options.sessionID.value !== session) {
      return;
    }
    const target = current.serverID ?? current.tempID;
    const record = target === null ? undefined : feed.thread.messages.get(target);
    if (target !== null && record !== undefined && record.optimistic === undefined) {
      store.setServerID(target);
      store.setAcceptanceState("accepted");
      store.setError(null);
      clearSentDraft(session, current.text);
      return;
    }
    if (target !== null && record !== undefined && record.optimistic === "accepted") {
      feed.clearOptimisticState(target);
      store.setServerID(target);
      store.setAcceptanceState("accepted");
      store.setError(null);
      clearSentDraft(session, current.text);
      return;
    }
    store.exposeRecovery(true);
    store.setError(translate("chat.composer.deliveryStillUnknown"));
  }

  function removeUnknown(): void {
    const current = store.acceptance;
    if (current === null) {
      return;
    }
    const target = current.serverID ?? current.tempID;
    if (target !== null) {
      feed.removeMessage(target);
    }
    const pending = store.pendingSends.find(
      (entry) => entry.messageID !== null && entry.messageID === current.serverID,
    );
    if (pending !== undefined) {
      void dismissPending(pending, { silent: true });
    }
    cancelUnknownGrace();
    store.clearAcceptance();
    store.setError(null);
  }

  async function retryPending(entry: PendingSendView): Promise<void> {
    const session = options.sessionID.value;
    if (session === null || store.inFlight || currentScope().kind === "local") {
      return;
    }
    store.setError(null);
    try {
      const result = await apiMutation<{
        rechecking?: unknown;
        confirmed?: unknown;
        retried?: unknown;
      }>(
        pendingRetryUrl(scope(), session, entry.id),
        { json: entry.state === "unknown" ? { force: true } : {} },
        authOptions(),
      );
      if (result !== null && typeof result === "object" && result.rechecking === true) {
        schedulePendingPoll(session);
        options.onToast?.(translate("chat.composer.checkingDelivery"), "success");
        return;
      }
      options.onToast?.(
        result !== null && typeof result === "object" && result.confirmed === true
          ? translate("chat.composer.originalDelivered")
          : translate("chat.composer.messageRetried"),
        "success",
      );
      await options.refreshMessages(session);
      await loadDraft(session, { applyText: false });
    } catch (caught) {
      store.setError(sendFailureMessage(caught));
      options.onToast?.(sendFailureMessage(caught), "error");
    }
  }

  async function dismissPending(
    entry: PendingSendView,
    settings: { readonly silent?: boolean } = {},
  ): Promise<void> {
    const session = options.sessionID.value;
    if (session === null || currentScope().kind === "local") {
      return;
    }
    try {
      await apiMutation(
        pendingUrl(scope(), session, entry.id),
        { json: entry.state === "unknown" ? { force: true } : {} },
        { method: "DELETE", ...authOptions() },
      );
      store.removePending(entry.id);
      if (settings.silent !== true) {
        options.onToast?.(translate("chat.composer.pendingDismissed"), "success");
      }
      await loadDraft(session, { applyText: false });
    } catch (caught) {
      store.setError(sendFailureMessage(caught));
      if (settings.silent !== true) {
        options.onToast?.(sendFailureMessage(caught), "error");
      }
    }
  }

  async function restorePending(entry: PendingSendView): Promise<void> {
    handleInput(entry.text);
    await dismissPending(entry, { silent: true });
    options.onToast?.(translate("chat.composer.failedRestored"), "success");
  }

  function settleAbort(session: string): void {
    stopAbortSettle();
    if (options.sessionID.value === session) {
      store.setAbortPending(false);
      turn.finishAbortSettle(session);
      feed.setAgentStatus({ type: "idle" });
      feed.settleIdle();
    }
  }

  function startAbortSettle(session: string, seq: number): void {
    stopAbortSettle();
    abortSettleTimer = setInterval(() => {
      if (disposed || seq !== actionSeq || options.sessionID.value !== session) {
        stopAbortSettle();
        return;
      }
      abortSettleTicks += 1;
      const type = currentStatusType();
      if (type !== "busy" && type !== "retry") {
        settleAbort(session);
        return;
      }
      if (abortSettleTicks >= ABORT_SETTLE_MAX_TICKS) {
        settleAbort(session);
        store.setError(translate("chat.composer.stoppedReconciling"));
      }
    }, ABORT_SETTLE_INTERVAL_MS);
  }

  async function stop(): Promise<void> {
    const session = options.sessionID.value;
    if (disposed || session === null || store.abortPending || !canAbort.value) {
      return;
    }
    const seq = ++actionSeq;
    cancelUnknownGrace();
    cancelSendTimeout();
    const sending = store.acceptance;
    store.setAbortPending(true);
    store.setError(null);
    suppressAbortUntil.set(session, Date.now() + ABORT_SUPPRESS_MS);
    try {
      const result = await apiMutation<{ aborted?: unknown }>(
        abortUrl(scope(), session),
        { json: {} },
        authOptions(),
      );
      if (seq !== actionSeq) {
        return;
      }
      if (result !== null && typeof result === "object" && result.aborted === true) {
        turn.startAbortSettle(session);
        if (sending !== null && sending.state === "sending" && sending.sessionID === session) {
          const target = sending.serverID ?? sending.tempID;
          if (target !== null) {
            feed.removeMessage(target);
          }
          store.setDraft(sending.text);
          scheduleDraftSave(session, sending.text);
        }
        store.clearAcceptance();
        startAbortSettle(session, seq);
        return;
      }
      store.setAbortPending(false);
      suppressAbortUntil.delete(session);
      store.setError(translate("chat.composer.alreadyIdle"));
    } catch (caught) {
      if (seq !== actionSeq) {
        return;
      }
      store.setAbortPending(false);
      suppressAbortUntil.delete(session);
      store.setError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : translate("chat.composer.couldNotStop"),
      );
    }
  }

  function shouldSuppressAbort(event: {
    name?: unknown;
    message?: unknown;
    sessionID?: unknown;
  }): boolean {
    if (typeof event.sessionID !== "string") {
      return false;
    }
    const until = suppressAbortUntil.get(event.sessionID);
    if (until !== undefined && Date.now() <= until) {
      return true;
    }
    return isIntentionalAbortEvent(event);
  }

  function noteAgentStatus(sessionID: string, type: string | undefined): void {
    if (sessionID !== options.sessionID.value) {
      return;
    }
    if (type === "idle") {
      store.setAbortPending(false);
      stopAbortSettle();
      return;
    }
    if ((type === "busy" || type === "retry") && !store.abortPending) {
      suppressAbortUntil.delete(sessionID);
      stopAbortSettle();
    }
  }

  function keepaliveFlush(deleteEmpty: boolean): void {
    const session = options.sessionID.value;
    if (session === null) {
      return;
    }
    cancelDraftTimer();
    void saveNow(session, store.draft, { keepalive: true });
    if (
      deleteEmpty &&
      draftAutoDeleteEligible({
        text: store.draft,
        attachmentCount: store.attachments.length,
        hasPending: store.pendingSends.length > 0,
        acceptanceBusy: store.delivery === "sending" || store.delivery === "unknown",
        draftLoaded: true,
        hasHistory: options.hasHistory(),
      })
    ) {
      void fetch(deleteIfEmptyUrl(scope(), session), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hanse-client": "spa",
          [UI_VERSION_HEADER]: UI_VERSION,
        },
        body: "{}",
        credentials: "same-origin",
        cache: "no-store",
        keepalive: true,
      })
        .then(async (response) => {
          if (!response.ok && (await responseRequiresUiReload(response))) {
            reloadForUiVersion();
          }
        })
        .catch(() => {
          // Best effort during unload.
        });
    }
  }

  function onPageHide(): void {
    keepaliveFlush(true);
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      keepaliveFlush(false);
    }
  }

  function addListener(target: Window | Document, event: string, listener: EventListener): void {
    if (typeof target.addEventListener !== "function") {
      return;
    }
    target.addEventListener(event, listener);
    cleanup.push(() => target.removeEventListener(event, listener));
  }

  if (typeof window !== "undefined") {
    addListener(window, "pagehide", onPageHide);
    addListener(document, "visibilitychange", onVisibilityChange);
  }

  watch(
    () => options.sessionID.value,
    (next) => {
      if (next === activeSession) {
        return;
      }
      const previous = activeSession;
      activeSession = next;
      void handleSessionChange(previous, next);
    },
  );
  watch(
    () => currentScope().key,
    (nextKey, previousKey) => {
      if (previousKey === undefined || previousKey === nextKey) {
        return;
      }
      actionSeq += 1;
      cancelUnknownGrace();
      cancelSendTimeout();
      cancelDraftTimer();
      cancelDeleteEmpty();
      cancelPendingPoll();
      stopAbortSettle();
      for (const xhr of xhrByKey.values()) {
        try {
          xhr.abort();
        } catch {
          // The upload may already be finished.
        }
      }
      xhrByKey.clear();
      activeUploads = 0;
      store.bindWorkspace(nextKey);
      activeSession = options.sessionID.value;
      store.setSession(activeSession);
      editSeq += 1;
      if (activeSession !== null) {
        void loadDraft(activeSession);
      }
    },
  );
  if (activeSession !== null) {
    void loadDraft(activeSession);
  }

  onBeforeUnmount(() => {
    disposed = true;
    flushForSwitch();
    cancelDraftTimer();
    cancelUnknownGrace();
    cancelSendTimeout();
    cancelDeleteEmpty();
    cancelPendingPoll();
    stopAbortSettle();
    for (const xhr of xhrByKey.values()) {
      try {
        xhr.abort();
      } catch {
        // The upload may already be finished.
      }
    }
    xhrByKey.clear();
    for (const remove of cleanup.splice(0)) {
      remove();
    }
    store.reset();
  });

  return {
    draft,
    error,
    delivery,
    pendingSends,
    abortPending,
    acceptance,
    attachments,
    attachmentQuota,
    attachmentsBusy,
    attachmentsFailed,
    readyAttachments,
    turnActive,
    mode,
    sendDisabled,
    stopDisabled,
    showRecovery,
    handleInput,
    flushForSwitch,
    send,
    stop,
    checkAgain,
    removeUnknown,
    retryPending,
    dismissPending,
    restorePending,
    shouldSuppressAbort,
    noteAgentStatus,
    createSession,
    addFiles,
    retryAttachment,
    removeAttachment,
    cancelUpload,
    setAttachmentMode,
    reloadDraft: loadDraft,
  };
}
