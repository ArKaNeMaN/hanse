<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  commandBlockedByPending,
  commandLine,
  hanseFallbackEntries,
  parseComposerCommand,
  resolveComposerCommand,
  shellRequiresConfirmation,
} from "../../assets/chat-commands.js";
import {
  type AttachmentView,
  activeSubagents,
  generationLabel,
  handoffBodyFromText,
  handoffNoteFromText,
  imageGateFromView,
  imagePollDelay,
  isHiddenSyntheticTextPart,
  normalizeAttachments,
  normalizeHandoffMeta,
  safeAttachmentUrl,
  subagentStatusLabel,
} from "../../assets/chat-core.js";
import type {
  FeedMessageRecord,
  FeedPartRecord as PartRecord,
} from "../../assets/chat-feed-store.js";
import { disposeHighlightController } from "../../assets/chat-highlight.js";
import type { RuntimeState } from "../../src/http/ui.js";
import type { CommandEntry } from "../../src/opencode/commands.js";
import type { ContextSnapshot } from "../../src/opencode/context.js";
import type { NormalizedTodo } from "../../src/opencode/prompts.js";
import type { PreviewView } from "../../src/preview/types.js";
import {
  type ChatCapabilities,
  type ChatTargetDescriptor,
  supports,
} from "../../src/shared/chat-contract.js";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type { BootPayload } from "../boot.js";
import type { InboundChatEvent } from "../chat/event-reducer.js";
import { reduceEvent } from "../chat/event-reducer.js";
import { buildNoticeTimeline } from "../chat/notice-groups.js";
import { TRANSCRIPT_PART_BODY, type TranscriptPartBody } from "../chat/part-body.js";
import {
  isQuestionToolPart,
  partAnswers,
  partCorrelationKey,
  partQuestions,
  partTerminal,
} from "../chat/prompt-utils.js";
import { queueRowsFromIDs } from "../chat/queue.js";
import { commandListUrl, commandSendUrl, isPendingResolved, localMessageID } from "../chat/send.js";
import { clearChatSessionState, clearChatWorkspaceState } from "../chat/session-storage.js";
import { applyChatActions, type RenderIntent } from "../chat/state-actions.js";
import {
  type ChatTargetScope,
  chatScopeQueryKey,
  localChatScope,
  managedChatScope,
} from "../chat/target.js";
import { useChatTurnStore } from "../chat/turn-state.js";
import type {
  ChatCommandsResponse,
  ChatHandoffView,
  ChatMessagePartView,
  ChatMessagesResponse,
  ChatMessageView,
  ChatNoticesResponse,
  ChatPartSupport,
  ChatPromptsResponse,
  ChatResponse,
  ChatRuntimeResponse,
  ChatSavedPermissionsResponse,
  ChatSessionsResponse,
  ChatThreadItem,
  ChatTodoResponse,
  CommandConfirmRequest,
  CommandPaletteStatus,
  InlineQuestionView,
  QuestionOutcome,
} from "../chat/types.js";
import { normalizeChatQuery, useChatRouteState } from "../chat/useChatRouteState.js";
import { buildWorkTimeline } from "../chat/work-groups.js";
import AppIcon from "../components/AppIcon.vue";
import ChatAttachments from "../components/chat/ChatAttachments.vue";
import ChatCommandPalette from "../components/chat/ChatCommandPalette.vue";
import ChatComposer from "../components/chat/ChatComposer.vue";
import ChatContextRail from "../components/chat/ChatContextRail.vue";
import ChatImageGate from "../components/chat/ChatImageGate.vue";
import ChatImageLightbox from "../components/chat/ChatImageLightbox.vue";
import ChatImageWarning from "../components/chat/ChatImageWarning.vue";
import ChatPromptDock from "../components/chat/ChatPromptDock.vue";
import ChatQueueDialog from "../components/chat/ChatQueueDialog.vue";
import ChatRailResizeHandle from "../components/chat/ChatRailResizeHandle.vue";
import ChatScrim from "../components/chat/ChatScrim.vue";
import ChatSessionsRail from "../components/chat/ChatSessionsRail.vue";
import ChatSshApprovals from "../components/chat/ChatSshApprovals.vue";
import ChatThread from "../components/chat/ChatThread.vue";
import TargetSelector from "../components/TargetSelector.vue";
import { useAgentProcess } from "../composables/useAgentProcess.js";
import { useChatComposer } from "../composables/useChatComposer.js";
import { useChatKeyboard } from "../composables/useChatKeyboard.js";
import { useChatStream } from "../composables/useChatStream.js";
import { usePageChrome } from "../composables/usePageChrome.js";
import { useWorkspaceShell } from "../composables/useWorkspaceShell.js";
import { translate } from "../i18n/index.js";
import type { ProcessError, ProcessPhase, ProcessState } from "../process/types.js";
import { projectInitials } from "../project-initials.js";
import type { SelectorOption } from "../selector-types.js";
import { useChatContextStore } from "../stores/chat-context.js";
import { useChatFeedStore } from "../stores/chat-feed.js";
import { useChatLayoutStore } from "../stores/chat-layout.js";
import { type PromptEntry, useChatPromptsStore } from "../stores/chat-prompts.js";
import { chatSessionLabel, useChatSessionStore } from "../stores/chat-session.js";
import { useChatUiStore } from "../stores/chat-ui.js";
import { useToastStore } from "../stores/toasts.js";
import ChatNoAppsPage from "./ChatNoAppsPage.vue";

const props = defineProps<{ boot: BootPayload }>();
const route = useRoute();
const { t } = useI18n({ useScope: "global" });
const router = useRouter();
let composerApi: ReturnType<typeof useChatComposer> | undefined;
const routeState = useChatRouteState(router, route, {
  onBeforeSessionChange: (previous, next) => {
    if (previous !== null && previous !== next) {
      composerApi?.flushForSwitch(previous);
    }
  },
  onBeforeAppSwitch: () => {
    composerApi?.flushForSwitch();
    if (route.name === "local") {
      const target = typeof route.query.target === "string" ? route.query.target.trim() : "";
      if (target.length > 0) {
        clearChatWorkspaceState({ key: `local:${target}` });
      }
      return;
    }
    const previous = normalizeChatQuery(route.query as Record<string, unknown>);
    if (previous.app.length > 0) {
      clearChatWorkspaceState({ app: previous.app, project: previous.project });
    }
  },
});
const isLocal = computed(() => routeState.kind.value === "local");
useWorkspaceShell(
  "page--chat",
  "width=device-width, initial-scale=1, interactive-widget=resizes-content",
);
useChatKeyboard();

const feed = useChatFeedStore();
const turn = useChatTurnStore();
const sessionStore = useChatSessionStore();
const contextStore = useChatContextStore();
const promptsStore = useChatPromptsStore();
const chatUi = useChatUiStore();
const chatLayout = useChatLayoutStore();
const toasts = useToastStore();
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null);
const previewsView = ref<readonly PreviewView[]>([]);
const sshApprovalCount = ref(0);
const compactBusy = ref(false);
const compactError = ref<string | null>(null);
const startingAgent = ref(false);

if (sessionStore.bindWorkspace(routeState.workspaceKey.value)) {
  feed.reset(null);
}
// A keyed remount can arrive with a deep-linked session before any store data exists; mirror it so
// the next `setSessions` still expands the target's ancestors.
sessionStore.setActive(routeState.session.value);

function encoded(value: string): string {
  return encodeURIComponent(value);
}

const chatShellStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (chatLayout.sessionsWidth !== null) {
    style["--chat-sessions-w"] = `${chatLayout.sessionsWidth}px`;
  }
  if (chatLayout.contextWidth !== null) {
    style["--chat-context-w"] = `${chatLayout.contextWidth}px`;
  }
  return style;
});

function collapseSessions(): void {
  chatLayout.setCollapsed("sessions", true);
  void nextTick().then(() => {
    document.querySelector<HTMLElement>("[data-chat-sessions-expand]")?.focus();
  });
}

function expandSessions(): void {
  chatLayout.setCollapsed("sessions", false);
  void nextTick().then(() => {
    document.querySelector<HTMLElement>("[data-chat-sessions-collapse]")?.focus();
  });
}

function collapseContext(): void {
  chatLayout.setCollapsed("context", true);
  void nextTick().then(() => {
    document.querySelector<HTMLElement>("[data-chat-context-expand]")?.focus();
  });
}

const noApps = computed(() => {
  const value = props.boot.props;
  return (
    props.boot.route.id === "chat" &&
    routeState.app.value.length === 0 &&
    typeof value === "object" &&
    value !== null &&
    (value as { noApps?: unknown }).noApps === true
  );
});

const bootProps = computed<ChatResponse | undefined>(() => {
  const value = props.boot.props;
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const candidate = value as ChatResponse;
  if (isLocal.value) {
    if (props.boot.route.id !== "local" || candidate.local !== true) {
      return undefined;
    }
    const requested = routeState.target.value.trim();
    if (requested.length > 0 && candidate.target?.id !== requested) {
      return undefined;
    }
    return candidate;
  }
  if (props.boot.route.id !== "chat") {
    return undefined;
  }
  if (
    candidate.app?.projectId !== routeState.project.value ||
    candidate.app?.appKey !== routeState.app.value
  ) {
    return undefined;
  }
  return candidate;
});

const bootLocalProps = computed<ChatResponse | undefined>(() => {
  if (props.boot.route.id !== "local") return undefined;
  const value = props.boot.props;
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as ChatResponse;
  return candidate.local === true ? candidate : undefined;
});
const bootLocalTargets = computed<readonly ChatTargetDescriptor[]>(() => {
  const local = bootLocalProps.value;
  if (local === undefined) return [];
  if (Array.isArray(local.targets)) return local.targets;
  return local.target ? [local.target] : [];
});
const liveLocalProps = ref<ChatResponse | undefined>(undefined);
const localTargetDescriptor = computed<ChatTargetDescriptor | null>(() => {
  if (!isLocal.value) return null;
  const requested = routeState.target.value.trim();
  const live = liveLocalProps.value;
  const liveTargets = live?.targets ?? [];
  const liveTarget = live?.target ?? null;
  const bootTargets = bootLocalTargets.value;
  const bootTarget = bootLocalProps.value?.target ?? null;
  if (requested.length > 0) {
    const liveMatch =
      liveTargets.find((target) => target.id === requested) ??
      (liveTarget?.id === requested ? liveTarget : undefined);
    if (liveMatch !== undefined) return liveMatch;
    return (
      bootTargets.find((target) => target.id === requested) ??
      (bootTarget?.id === requested ? bootTarget : undefined) ??
      null
    );
  }
  return liveTarget ?? bootTarget ?? liveTargets[0] ?? bootTargets[0] ?? null;
});
const scope = computed<ChatTargetScope>(() => {
  if (isLocal.value) {
    return localChatScope(localTargetDescriptor.value, routeState.target.value);
  }
  return managedChatScope({ app: routeState.app.value, project: routeState.project.value });
});
const capabilities = computed<ChatCapabilities>(() => scope.value.capabilities);
const canSessionsList = computed(() => supports(capabilities.value, "sessions.list"));
const canCreateSessions = computed(() => supports(capabilities.value, "sessions.create"));
const canDeleteSessions = computed(() => supports(capabilities.value, "sessions.delete"));
const canReadMessages = computed(() => supports(capabilities.value, "messages.read"));
const canPagination = computed(() => supports(capabilities.value, "messages.pagination"));
const canEvents = computed(() => supports(capabilities.value, "events.stream"));
const canTurnSnapshot = computed(() => supports(capabilities.value, "turn.snapshot"));
const canTurnQueue = computed(() => supports(capabilities.value, "turn.queue"));
const canQuestions = computed(() => supports(capabilities.value, "interactions.questions"));
const canPermissions = computed(() => supports(capabilities.value, "interactions.permissions"));
const canPrompts = computed(() => canQuestions.value || canPermissions.value);
const canSavedPermissions = computed(() =>
  supports(capabilities.value, "interactions.savedPermissions"),
);
const canCommandsList = computed(() => supports(capabilities.value, "commands.list"));
const canCommandsRun = computed(() => supports(capabilities.value, "commands.run"));
const canCommands = computed(() => canCommandsList.value && canCommandsRun.value);
const canContextUsage = computed(() => supports(capabilities.value, "context.usage"));
const canContextCompaction = computed(() => supports(capabilities.value, "context.compaction"));
const canContext = computed(() => canContextUsage.value || canContextCompaction.value);
const canTodo = computed(() => supports(capabilities.value, "context.todo"));
const canPlan = computed(() => supports(capabilities.value, "parts.plan"));
const canReasoning = computed(() => supports(capabilities.value, "parts.reasoning"));
const canTools = computed(() => supports(capabilities.value, "parts.tools"));
const canDiffs = computed(() => supports(capabilities.value, "parts.diffs"));
const canFiles = computed(() => supports(capabilities.value, "parts.files"));
const canAttachments = computed(() => supports(capabilities.value, "attachments.upload"));
const canNotices = computed(() => supports(capabilities.value, "target.notices"));
const canProcess = computed(() => supports(capabilities.value, "target.processLifecycle"));
const canImage = computed(() => supports(capabilities.value, "target.image"));
const canPreviews = computed(() => supports(capabilities.value, "target.previews"));
const canSsh = computed(() => supports(capabilities.value, "target.sshApprovals"));
const canHandoffs = computed(() => supports(capabilities.value, "target.handoffs"));
const canIde = computed(() => supports(capabilities.value, "target.ide"));
const canSettings = computed(() => supports(capabilities.value, "target.settings"));
const partSupport = computed<ChatPartSupport>(() => ({
  reasoning: canReasoning.value,
  tools: canTools.value,
  diffs: canDiffs.value,
  files: canFiles.value,
  plan: canPlan.value,
}));
const workspaceReady = computed(() =>
  isLocal.value ? scope.value.id.length > 0 && scope.value.online : routeState.app.value.length > 0,
);
const localTargetCount = computed(
  () => (liveLocalProps.value?.targets ?? bootLocalTargets.value).length,
);
const localEmpty = computed(
  () => isLocal.value && localTargetDescriptor.value === null && localTargetCount.value === 0,
);
const localOffline = computed(
  () => isLocal.value && localTargetDescriptor.value !== null && !scope.value.online,
);
const showContextRail = computed(
  () =>
    canContext.value ||
    canPreviews.value ||
    canTodo.value ||
    canSavedPermissions.value ||
    canHandoffs.value ||
    canIde.value ||
    canSettings.value ||
    canProcess.value,
);
const workspaceRouteName = computed<"chat" | "local">(() => (isLocal.value ? "local" : "chat"));
function workspaceQuery(): Record<string, string> {
  if (isLocal.value) {
    const target = routeState.target.value.trim() || scope.value.id;
    return target.length === 0 ? {} : { target };
  }
  return {
    app: routeState.app.value,
    ...(routeState.project.value.length === 0 ? {} : { project: routeState.project.value }),
  };
}

const apiBase = computed(() => scope.value.apiBase);
const projectQuery = computed(() => scope.value.query);
const withProject = (path: string): string => `${path}${projectQuery.value}`;

function projectSuffix(path: string): string {
  const query = projectQuery.value;
  if (query.length === 0) return path;
  const raw = query.replace(/^\?/, "");
  return `${path}${path.includes("?") ? "&" : "?"}${raw}`;
}

interface ChatPartBodyResponse {
  readonly part: Record<string, unknown>;
  readonly truncated?: unknown;
}

const partBodyRequests = new Map<string, Promise<void>>();

async function loadPartBody(
  messageID: string,
  partID: string,
  options: { full?: boolean } = {},
): Promise<void> {
  const full = options.full === true;
  const key = `${messageID}:${partID}:${full ? 1 : 0}`;
  const inflight = partBodyRequests.get(key);
  if (inflight !== undefined) {
    return inflight;
  }
  if (!canAttachments.value) {
    return;
  }
  const sessionID = routeState.session.value;
  if (sessionID === null || scope.value.apiBase.length === 0 || !workspaceReady.value) {
    return;
  }
  feed.setPartBodyPending(partID, true);
  const request = (async () => {
    try {
      const query = projectQuery.value;
      const fullQuery = full ? `${query.length === 0 ? "?" : "&"}full=1` : "";
      const path = `${apiBase.value}/sessions/${encoded(sessionID)}/messages/${encoded(messageID)}/parts/${encoded(partID)}${query}${fullQuery}`;
      const data = await apiQuery<ChatPartBodyResponse>(path);
      if (!feed.isPartOpen(partID)) {
        return;
      }
      feed.mergePartBody(messageID, partID, data.part, data.truncated);
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : translate("chat.page.loadContentError");
      feed.setPartBodyError(partID, message);
    } finally {
      feed.setPartBodyPending(partID, false);
      partBodyRequests.delete(key);
    }
  })();
  partBodyRequests.set(key, request);
  return request;
}

provide(TRANSCRIPT_PART_BODY, {
  isOpen: (id: string) => feed.isPartOpen(id),
  setOpen: (id: string, open: boolean) => feed.setPartOpen(id, open),
  load: loadPartBody,
} satisfies TranscriptPartBody);

function refreshTurn(reason: string): void {
  turn.bindScope(scope.value);
  const sessionID = routeState.session.value;
  if (sessionID === null || !workspaceReady.value || !canTurnSnapshot.value) {
    return;
  }
  turn.refresh(sessionID, reason);
}

const turnProjection = computed(() => ({
  statusType: turn.status?.type ?? null,
  turnContinues: turn.turnContinues,
  runningPromptID: turn.runningPromptID,
  activePromptID: turn.activePromptID,
  queuedPromptIDs: turn.queuedPromptIDs,
}));

watch(
  turnProjection,
  (projection) => {
    feed.applyTurnState(projection);
    const activeId = routeState.session.value;
    const type = projection.statusType;
    if (
      activeId !== null &&
      (type === "idle" || type === "busy" || type === "retry") &&
      sessionStore.agentStatusFor(activeId)?.type !== type
    ) {
      sessionStore.setAgentStatus(activeId, { type });
    }
  },
  { immediate: true, deep: true },
);

let previewRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let contextPollTimer: ReturnType<typeof setInterval> | undefined;
let contextPollStartedAt = 0;
const CONTEXT_POLL_MS = 2_000;
const CONTEXT_POLL_MAX_MS = 10 * 60_000;
// The context rail reads the latest handoff from this page payload. Poll it so a handoff created,
// moved, or answered by another application appears without a reload.
const CHAT_PROPS_POLL_MS = 5_000;

function stopContextPolling(): void {
  if (contextPollTimer !== undefined) {
    clearInterval(contextPollTimer);
    contextPollTimer = undefined;
  }
  contextPollStartedAt = 0;
}

function stopPreviewRefresh(): void {
  if (previewRefreshTimer !== undefined) {
    clearTimeout(previewRefreshTimer);
    previewRefreshTimer = undefined;
  }
}

const COMMANDS_CACHE_MS = 30_000;
const shellConfirmBody = (): string => t("chat.commands.shellConfirmBody");
const commandEntries = ref<readonly CommandEntry[]>([]);
const commandStatus = ref<CommandPaletteStatus>("loading");
const commandWarning = ref<string | null>(null);
const commandShadowed = ref<readonly string[]>([]);
let commandFetchedAt = 0;
const paletteOpen = ref(false);
const paletteFilter = ref("");
const commandConfirm = ref<CommandConfirmRequest | null>(null);
let commandConfirmResolver: ((accepted: boolean) => void) | null = null;

function commandScope(): ChatTargetScope {
  return scope.value;
}

function commandWarningsFrom(value: unknown): { warning: string | null; shadowed: string[] } {
  const shadowed: string[] = [];
  let warning: string | null = null;
  if (!Array.isArray(value)) return { warning, shadowed };
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const code = typeof entry.code === "string" ? entry.code : "";
    const message = typeof entry.message === "string" ? entry.message.trim() : "";
    if (code === "command_shadowed" && typeof entry.command === "string") {
      shadowed.push(entry.command);
      continue;
    }
    if (warning === null && message.length > 0) warning = message;
  }
  return { warning, shadowed };
}

async function loadCommands(force = false): Promise<void> {
  if (!canCommands.value || !workspaceReady.value) return;
  if (
    !force &&
    commandEntries.value.length > 0 &&
    Date.now() - commandFetchedAt < COMMANDS_CACHE_MS
  ) {
    return;
  }
  try {
    const data = await apiQuery<ChatCommandsResponse>(commandListUrl(commandScope()));
    const commands = Array.isArray(data.commands) ? (data.commands as CommandEntry[]) : [];
    const sources =
      typeof data.sources === "object" && data.sources !== null
        ? (data.sources as Record<string, unknown>)
        : {};
    const opencode = typeof sources.opencode === "string" ? sources.opencode : "unavailable";
    commandStatus.value =
      opencode === "ok"
        ? "ready"
        : opencode === "stopped"
          ? "stopped"
          : opencode === "unconfigured"
            ? "unconfigured"
            : "unavailable";
    commandEntries.value = commands;
    const mapped = commandWarningsFrom(data.warnings);
    commandWarning.value = mapped.warning;
    commandShadowed.value = mapped.shadowed;
    commandFetchedAt = Date.now();
  } catch {
    commandEntries.value = hanseFallbackEntries(view.value?.app.master === true, translate);
    commandStatus.value = "unavailable";
    commandWarning.value = translate("chat.commands.loadUnavailable");
    commandShadowed.value = [];
    commandFetchedAt = Date.now();
  }
}

function openCommands(): void {
  if (!canCommands.value) return;
  paletteOpen.value = true;
  const parsed = parseComposerCommand(composerDraft.value);
  paletteFilter.value = parsed.kind === "command" ? parsed.token : "";
  void loadCommands();
}

function closeCommands(): void {
  paletteOpen.value = false;
  paletteFilter.value = "";
}

function selectCommand(entry: CommandEntry): void {
  composerHandleInput(commandLine(entry.name));
  closeCommands();
  focusComposer();
}

function askCommandConfirm(request: CommandConfirmRequest): Promise<boolean> {
  if (commandConfirmResolver !== null) {
    commandConfirmResolver(false);
    commandConfirmResolver = null;
  }
  commandConfirm.value = request;
  return new Promise<boolean>((resolve) => {
    commandConfirmResolver = resolve;
  });
}

function resolveCommandConfirm(accepted: boolean): void {
  const resolve = commandConfirmResolver;
  commandConfirmResolver = null;
  commandConfirm.value = null;
  resolve?.(accepted);
  focusComposer();
}

function openNewTab(url: string): void {
  if (url.length === 0) {
    toasts.push(translate("chat.commands.noLink"), "error");
    return;
  }
  let opened: Window | null = null;
  try {
    opened = window.open(url, "_blank");
  } catch {
    opened = null;
  }
  if (opened === null) {
    toasts.push(translate("chat.commands.popupBlocked"), "success");
    window.location.assign(url);
    return;
  }
  try {
    opened.opener = null;
  } catch {
    // Cross-origin handle; the tab is already open.
  }
}

async function ensureCommandSession(title?: string): Promise<string | null> {
  if (routeState.session.value !== null) return routeState.session.value;
  return composerCreateSession(title === undefined ? {} : { title });
}

async function sendServerCommand(entry: CommandEntry, args: string): Promise<void> {
  if (!canCommandsRun.value) return;
  const session = await ensureCommandSession();
  if (session === null) return;
  let confirmShell = shellRequiresConfirmation(entry.shell);
  if (confirmShell) {
    const accepted = await askCommandConfirm({
      title: translate("chat.commands.runTitle", { name: entry.name }),
      body: shellConfirmBody(),
      confirmLabel: translate("chat.commands.runConfirm"),
      cancelLabel: translate("common.cancel"),
    });
    if (!accepted) return;
  }
  const originalDraft = composerDraft.value;
  const lineText = commandLine(entry.name, args).trim();
  const tempID = localMessageID();
  composerHandleInput("");
  feed.insertOptimisticMessage({ id: tempID, text: lineText, attachments: [] });
  let retried = false;
  for (;;) {
    try {
      const response = await apiMutation<{ messageID?: unknown }>(
        commandSendUrl(commandScope(), session),
        { json: { name: entry.name, arguments: args, confirmShell } },
      );
      const serverID =
        typeof response === "object" &&
        response !== null &&
        typeof (response as { messageID?: unknown }).messageID === "string" &&
        (response as { messageID: string }).messageID.length > 0
          ? (response as { messageID: string }).messageID
          : null;
      if (serverID === null) {
        throw Object.assign(new TypeError(translate("chat.commands.deliveryUnknown")), {
          outcome: "unknown",
        });
      }
      feed.rekeyOptimistic({ tempID, serverID });
      feed.clearOptimisticState(serverID);
      toasts.push(translate("chat.commands.accepted"), "success");
      refreshTurn("command-accepted");
      void sessionsQuery.refetch();
      return;
    } catch (caught) {
      if (
        !retried &&
        caught instanceof ApiError &&
        caught.status === 400 &&
        caught.code === "shell_confirmation_required"
      ) {
        const accepted = await askCommandConfirm({
          title: translate("chat.commands.runTitle", { name: entry.name }),
          body: shellConfirmBody(),
          confirmLabel: translate("chat.commands.runConfirm"),
          cancelLabel: translate("common.cancel"),
        });
        if (accepted) {
          retried = true;
          confirmShell = true;
          continue;
        }
      }
      feed.removeMessage(tempID);
      composerHandleInput(originalDraft);
      const message =
        caught instanceof ApiError && caught.code === "command_not_found"
          ? translate("chat.commands.notFound")
          : errorText(caught, translate("chat.commands.runError"));
      toasts.push(message, "error");
      if (caught instanceof ApiError && caught.code === "command_not_found") {
        void loadCommands(true);
      }
      return;
    }
  }
}

async function runHanseAction(entry: CommandEntry, args: string): Promise<void> {
  switch (entry.action) {
    case "new":
      composerHandleInput("");
      await createSession();
      focusComposer();
      return;
    case "help": {
      const filter = args.trim().length === 0 ? "" : (args.trim().split(/\s+/)[0] ?? "");
      composerHandleInput("");
      paletteOpen.value = true;
      paletteFilter.value = filter;
      void loadCommands();
      focusComposer();
      return;
    }
    case "editor":
      composerHandleInput("");
      openNewTab(view.value?.links.ide ?? "");
      return;
    case "diff":
      composerHandleInput("");
      openNewTab(view.value === undefined ? "" : `${view.value.links.app}#panel-workspace`);
      return;
    case "compact":
      composerHandleInput("");
      await compactSession();
      return;
    case "restart": {
      const accepted = await askCommandConfirm({
        title: translate("chat.commands.restartTitle", { app: appKey.value }),
        body: translate("chat.commands.restartBody"),
        confirmLabel: translate("chat.commands.restartConfirm"),
        cancelLabel: translate("common.cancel"),
      });
      if (!accepted) return;
      composerHandleInput("");
      await restartAgent();
      return;
    }
    default:
      toasts.push(translate("chat.commands.notAvailableBuild", { name: entry.name }), "error");
  }
}

async function runComposerCommand(parsed: { token: string; args: string }): Promise<void> {
  if (!canCommands.value) {
    await composerSend();
    return;
  }
  if (composerAttachments.value.length > 0) {
    toasts.push(translate("chat.commands.removeAttachmentsFirst"), "error");
    return;
  }
  if (commandEntries.value.length === 0) {
    await loadCommands(true);
  }
  const listAvailable = commandEntries.value.length > 0;
  const resolved = resolveComposerCommand(listAvailable ? commandEntries.value : [], parsed.token, {
    listAvailable,
    master: view.value?.app.master === true,
    t: translate,
  });
  if (resolved.kind === "unknown") {
    const accepted = await askCommandConfirm({
      title: translate("chat.commands.unknownTitle"),
      body: translate("chat.commands.unknownBody", { token: parsed.token }),
      confirmLabel: translate("chat.commands.sendMessage"),
      cancelLabel: translate("common.cancel"),
    });
    if (accepted) {
      await composerSend();
    }
    return;
  }
  if (resolved.kind === "disabled") {
    toasts.push(resolved.reason, "error");
    return;
  }
  if (
    commandBlockedByPending(
      resolved.entry,
      promptsStore.dockEntriesForSession(routeState.session.value).length > 0,
    )
  ) {
    toasts.push(translate("chat.commands.answerPendingFirst"), "error");
    focusComposer();
    return;
  }
  if (resolved.kind === "opencode") {
    if (resolved.shadowed) {
      toasts.push(translate("chat.commands.providedByApp", { token: parsed.token }), "error");
    }
    await sendServerCommand(resolved.entry, parsed.args);
    return;
  }
  if (resolved.action !== "help" && parsed.args.trim().length > 0) {
    toasts.push(translate("chat.commands.noArguments", { name: resolved.entry.name }), "error");
    return;
  }
  await runHanseAction(resolved.entry, parsed.args);
}

async function submitComposer(): Promise<void> {
  if (!canCommands.value) {
    await composerSend();
    return;
  }
  const parsed = parseComposerCommand(composerDraft.value);
  if (parsed.kind !== "command") {
    await composerSend();
    return;
  }
  await runComposerCommand(parsed);
}

function onAppSelect(value: string): void {
  for (const group of view.value?.appOptions ?? []) {
    const option = group.apps.find((app) => app.value === value);
    if (option === undefined) {
      continue;
    }
    if (option.appKey === routeState.app.value && option.projectId === routeState.project.value) {
      return;
    }
    routeState.switchApp(option.appKey, option.projectId);
    return;
  }
}

async function loadPrompts(signal?: AbortSignal): Promise<void> {
  if (!workspaceReady.value || !canPrompts.value) return;
  try {
    const data = await apiQuery<ChatPromptsResponse>(
      withProject(`${apiBase.value}/prompts`),
      signal === undefined ? {} : { signal },
    );
    promptsStore.hydrate(
      canQuestions.value ? (data.questions ?? []) : [],
      canPermissions.value ? (data.permissions ?? []) : [],
    );
    chatUi.setPolicyWarnings(data.warnings ?? []);
  } catch {
    // Keep the last prompt state; a stopped agent or a transient read must not clear the dock.
  }
}

async function loadSavedPermissions(signal?: AbortSignal): Promise<void> {
  if (!workspaceReady.value || !canSavedPermissions.value) return;
  try {
    const data = await apiQuery<ChatSavedPermissionsResponse>(
      withProject(`${apiBase.value}/permissions/saved`),
      signal === undefined ? {} : { signal },
    );
    promptsStore.setSavedPermissions(data.permissions ?? []);
  } catch {
    // Saved permissions are optional in the rail.
  }
}

async function loadPreviews(): Promise<void> {
  if (!workspaceReady.value || !canPreviews.value) return;
  if (!isLocal.value && routeState.project.value.length === 0) return;
  try {
    const data = await apiQuery<{ previews?: readonly PreviewView[] }>(
      projectSuffix(`${apiBase.value}/previews`),
    );
    previewsView.value = data.previews ?? [];
  } catch {
    // Preview listing is optional (runner-only).
  }
}

function schedulePreviewRefresh(): void {
  if (!canPreviews.value) return;
  if (previewRefreshTimer !== undefined) return;
  previewRefreshTimer = setTimeout(() => {
    previewRefreshTimer = undefined;
    void loadPreviews();
  }, 50);
}

async function refreshContext(sessionID: string): Promise<void> {
  if (!workspaceReady.value || !canContext.value) return;
  try {
    const snapshot = await apiQuery<ContextSnapshot>(
      `${apiBase.value}/sessions/${encoded(sessionID)}/context${projectQuery.value}`,
    );
    if (routeState.session.value === sessionID) {
      contextStore.setSnapshot(sessionID, snapshot, true);
      if (snapshot.state !== "compacting") stopContextPolling();
    }
  } catch {
    // Context is optional; stream/status refreshes retry it.
  }
}

function startContextPolling(sessionID: string): void {
  stopContextPolling();
  if (!canContext.value) return;
  contextPollStartedAt = Date.now();
  contextPollTimer = setInterval(() => {
    if (Date.now() - contextPollStartedAt >= CONTEXT_POLL_MAX_MS) {
      stopContextPolling();
      return;
    }
    if (typeof document !== "undefined" && document.hidden) return;
    if (routeState.session.value !== sessionID) {
      stopContextPolling();
      return;
    }
    void refreshContext(sessionID);
  }, CONTEXT_POLL_MS);
}

function contextErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return t("chat.compact.failed");
  if (error.status === 401) return t("chat.compact.auth");
  if (error.status === 403) return t("chat.compact.forbidden");
  if (error.status === 404) return t("chat.compact.sessionNotFound");
  if (error.status === 409) {
    if (error.code === "not_top_level") return t("chat.compact.topLevelOnly");
    if (error.code === "session_busy") return t("chat.compact.sessionBusy");
    if (error.code === "compact_in_progress") return t("chat.compact.inProgress");
    if (error.code === "model_unavailable") return t("chat.compact.modelUnavailable");
    return t("chat.compact.unavailable");
  }
  if (error.status === 502) return t("chat.compact.failed");
  if (error.status === 503) return t("chat.compact.contextUnavailable");
  return t("chat.compact.failed");
}

async function compactSession(): Promise<void> {
  if (!canContextCompaction.value) return;
  const sessionID = routeState.session.value;
  if (sessionID === null || compactBusy.value) return;
  compactBusy.value = true;
  compactError.value = null;
  try {
    const result = await apiMutation<{ accepted?: boolean }>(
      `${apiBase.value}/sessions/${encoded(sessionID)}/compact${projectQuery.value}`,
      { json: {} },
    );
    if (result.accepted !== true) {
      throw new Error(t("chat.compact.notAccepted"));
    }
    contextStore.setCompacting(sessionID);
    startContextPolling(sessionID);
    toasts.push(t("chat.compact.started"), "success");
    await refreshContext(sessionID);
  } catch (error) {
    const message = contextErrorMessage(error);
    compactError.value = message;
    toasts.push(message, "error");
  } finally {
    compactBusy.value = false;
  }
}

async function startAgent(): Promise<void> {
  if (!canProcess.value) return;
  if (startingAgent.value || processBusy.value) {
    return;
  }
  startingAgent.value = true;
  try {
    await apiMutation<unknown>(withProject(`${apiBase.value}/start`), { json: {} });
    await Promise.all([chatQuery.refetch(), sessionsQuery.refetch(), agentProcess.refetch()]);
    const sessionID = routeState.session.value;
    if (sessionID !== null) {
      await loadMessages(sessionID, true);
    }
    if (processState.value === "starting") {
      toasts.push(t("chat.page.agentStarting"), "success");
    }
  } catch (error) {
    await agentProcess.refetch();
    toasts.push(errorText(error, t("chat.page.startAgentError")), "error");
  } finally {
    startingAgent.value = false;
  }
}

async function restartAgent(): Promise<void> {
  if (!canProcess.value) return;
  try {
    await apiMutation<unknown>(withProject(`${apiBase.value}/restart`), { json: {} });
    await Promise.all([chatQuery.refetch(), sessionsQuery.refetch(), agentProcess.refetch()]);
    toasts.push(t("chat.page.agentRestartRequested"), "success");
  } catch (error) {
    toasts.push(errorText(error, t("chat.page.restartAgentError")), "error");
  }
}

async function closePreview(key: string): Promise<void> {
  if (!canPreviews.value) return;
  try {
    await apiMutation<unknown>(projectSuffix(`${apiBase.value}/previews/${encoded(key)}/close`), {
      json: {},
    });
    previewsView.value = previewsView.value.filter((preview) => preview.key !== key);
  } catch (error) {
    toasts.push(errorText(error, t("chat.page.closePreviewError")), "error");
  }
}

async function revokeSavedPermission(id: string): Promise<void> {
  if (!canSavedPermissions.value) return;
  try {
    await apiMutation<unknown>(
      withProject(`${apiBase.value}/permissions/saved/${encoded(id)}`),
      { json: {} },
      { method: "DELETE" },
    );
    promptsStore.removeSavedPermission(id);
    toasts.push(t("chat.page.savedPermissionRevoked"), "success");
  } catch (error) {
    toasts.push(errorText(error, t("chat.page.revokePermissionError")), "error");
  }
}

function focusComposer(): void {
  void nextTick().then(() => composerRef.value?.focus());
}

async function submitQuestion(entry: PromptEntry, answers: string[][]): Promise<void> {
  if (entry.kind !== "question" || !canQuestions.value) return;
  const request = entry.request;
  promptsStore.markBusy(request.key, true);
  promptsStore.setError(request.key, null);
  try {
    await apiMutation<unknown>(
      withProject(`${apiBase.value}/questions/${encoded(request.id)}/reply`),
      { json: { source: request.source, answers } },
    );
    promptsStore.resolveQuestion(request.id, request.source, "answered", {
      answers,
      questions: request.questions,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      promptsStore.resolveQuestion(request.id, request.source, "expired", {
        reason: t("chat.page.requestResolvedFallback"),
        questions: request.questions,
      });
      toasts.push(t("chat.page.answeredOrExpired"), "error");
    } else {
      promptsStore.setError(request.key, errorText(error, t("chat.page.answerError")));
    }
  } finally {
    promptsStore.markBusy(request.key, false);
    focusComposer();
  }
}

async function rejectQuestion(entry: PromptEntry): Promise<void> {
  if (entry.kind !== "question" || !canQuestions.value) return;
  const request = entry.request;
  promptsStore.markBusy(request.key, true);
  promptsStore.setError(request.key, null);
  try {
    await apiMutation<unknown>(
      withProject(`${apiBase.value}/questions/${encoded(request.id)}/reject`),
      { json: { source: request.source } },
    );
    promptsStore.resolveQuestion(request.id, request.source, "dismissed", {
      questions: request.questions,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      promptsStore.resolveQuestion(request.id, request.source, "expired", {
        reason: t("chat.page.requestResolvedFallback"),
        questions: request.questions,
      });
      toasts.push(t("chat.page.answeredOrExpired"), "error");
    } else {
      promptsStore.setError(request.key, errorText(error, t("chat.page.dismissQuestionError")));
    }
  } finally {
    promptsStore.markBusy(request.key, false);
    focusComposer();
  }
}

async function replyPermission(
  entry: PromptEntry,
  reply: "once" | "always" | "reject",
  message?: string,
): Promise<void> {
  if (entry.kind !== "permission" || !canPermissions.value) return;
  const request = entry.request;
  promptsStore.markBusy(request.key, true);
  promptsStore.setError(request.key, null);
  try {
    const body: Record<string, unknown> = { source: request.source, reply };
    if (typeof message === "string" && message.length > 0) body.message = message;
    await apiMutation<unknown>(
      withProject(`${apiBase.value}/permissions/${encoded(request.id)}/reply`),
      { json: body },
    );
    promptsStore.resolvePermission(request.id, request.source);
    if (reply === "always") {
      if (canSavedPermissions.value) await loadSavedPermissions();
      if (request.source === "v2") void loadPrompts();
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      promptsStore.resolvePermission(request.id, request.source);
      toasts.push(t("chat.page.answeredOrExpired"), "error");
    } else {
      promptsStore.setError(request.key, errorText(error, t("chat.page.replyRequestError")));
    }
  } finally {
    promptsStore.markBusy(request.key, false);
    focusComposer();
  }
}

function outcomeLabel(outcome: QuestionOutcome): string {
  if (outcome.kind === "answered") {
    return outcome.elsewhere === true ? t("chat.page.answeredElsewhere") : t("chat.page.answered");
  }
  if (outcome.kind === "dismissed") return t("chat.page.dismissed");
  return outcome.reason ?? t("chat.page.requestNoLongerPending");
}

function inlineQuestionView(
  part: ChatMessagePartView,
  messageID: string,
): InlineQuestionView | null {
  if (!canQuestions.value || !isQuestionToolPart(part)) return null;
  const partKey = partCorrelationKey(part, routeState.session.value, messageID);
  if (partKey === null) return null;
  const data = part.data;
  const toolMessageID = typeof data.messageID === "string" ? data.messageID : "";
  const toolCallID =
    typeof data.callID === "string" && data.callID.length > 0 ? data.callID : part.id;
  const entry =
    promptsStore.questionByCorrelation(partKey) ??
    promptsStore.questionByToolRef(toolMessageID, toolCallID);
  const correlationKey =
    entry === undefined ? partKey : (promptsStore.promptCorrelationKey(entry) ?? partKey);
  const outcome =
    entry === undefined
      ? (promptsStore.outcomeForCorrelation(correlationKey) ??
        promptsStore.outcomeForToolRef(toolMessageID, toolCallID))
      : promptsStore.outcomeFor(entry.key);
  if (entry === undefined && outcome === undefined) {
    if (!partTerminal(part)) return null;
    return {
      key: correlationKey,
      correlationKey,
      questions: partQuestions(part),
      state: "answered",
      stateLabel: t("chat.page.answered"),
      answers: partAnswers(part),
      busy: false,
      tooLarge: false,
      readOnly: true,
    };
  }
  if (entry !== undefined) {
    const error = promptsStore.errorFor(entry.key);
    return {
      key: entry.key,
      correlationKey,
      questions: entry.questions,
      state: entry.tooLarge ? "tooLarge" : "pending",
      stateLabel: entry.tooLarge ? t("chat.page.tooLargeState") : "",
      ...(entry.tooLarge && entry.tooLargeReason !== undefined
        ? { tooLargeReason: entry.tooLargeReason }
        : {}),
      answers: null,
      busy: promptsStore.isBusy(entry.key),
      ...(error === undefined ? {} : { error }),
      tooLarge: entry.tooLarge,
      readOnly: false,
    };
  }
  const resolved = outcome as QuestionOutcome;
  return {
    key: promptsStore.questionKeyForCorrelation(correlationKey) ?? correlationKey,
    correlationKey,
    questions: resolved.questions ?? partQuestions(part),
    state: resolved.kind === "answered" ? "answered" : resolved.kind,
    stateLabel: outcomeLabel(resolved),
    answers: resolved.answers ?? partAnswers(part),
    busy: false,
    tooLarge: false,
    readOnly: true,
  };
}

function submitInlineQuestion(view: InlineQuestionView, answers: string[][]): void {
  const entry = promptsStore.questions.find((request) => request.key === view.key);
  if (entry === undefined) return;
  void submitQuestion({ kind: "question", request: entry }, answers);
}

function rejectInlineQuestion(view: InlineQuestionView): void {
  const entry = promptsStore.questions.find((request) => request.key === view.key);
  if (entry === undefined) return;
  void rejectQuestion({ kind: "question", request: entry });
}

const dockEntries = computed(() => {
  promptsStore.revision;
  return promptsStore
    .dockEntriesForSession(routeState.session.value)
    .filter((entry) => (entry.kind === "question" ? canQuestions.value : canPermissions.value));
});
const composerEmpty = computed(() => composerDraft.value.trim().length === 0);

watch(
  [() => promptsStore.revision, () => routeState.session.value],
  () => {
    chatUi.setNeedsInput(promptsStore.needsInputCount(routeState.session.value));
  },
  { immediate: true },
);

const chatPath = computed(() => {
  if (isLocal.value) {
    const target = routeState.target.value.trim() || scope.value.id;
    return target.length === 0 ? "/api/ui/local" : `/api/ui/local?target=${encoded(target)}`;
  }
  const params = new URLSearchParams({ app: routeState.app.value });
  if (routeState.project.value.length > 0) {
    params.set("project", routeState.project.value);
  }
  return `/api/ui/chat?${params.toString()}`;
});

const chatQuery = useQuery<ChatResponse>({
  queryKey: computed(() => chatScopeQueryKey("chat", scope.value)),
  queryFn: () => apiQuery<ChatResponse>(chatPath.value),
  initialData: () => bootProps.value,
  initialDataUpdatedAt: 0,
  staleTime: 30_000,
  refetchInterval: CHAT_PROPS_POLL_MS,
  refetchOnWindowFocus: false,
  retry: false,
  enabled: computed(() => (isLocal.value ? true : routeState.app.value.length > 0)),
});

usePageChrome(chatQuery, props.boot);

const view = computed(() => chatQuery.data.value);
watch(
  () => chatQuery.data.value,
  (data) => {
    liveLocalProps.value = isLocal.value && data?.local === true ? data : undefined;
  },
  { immediate: true },
);
const chatAppValue = computed(() => `${routeState.project.value}:${routeState.app.value}`);
const chatAppOptions = computed<readonly SelectorOption[]>(() =>
  (view.value?.appOptions ?? []).flatMap((group) =>
    group.apps.map((option) => ({
      value: option.value,
      label: `${group.projectName} / ${option.appKey}`,
      group: group.projectName,
      initials: projectInitials(option.appKey),
      icon: "dashboard",
      keywords: `${option.appKey} ${group.projectName} ${option.projectId}`,
    })),
  ),
);

const localTargetOptions = computed<readonly SelectorOption[]>(() => {
  if (!isLocal.value) return [];
  const local = liveLocalProps.value ?? bootLocalProps.value;
  if (local === undefined) return [];
  const groups = local.targetOptions ?? local.targetGroups ?? [];
  const out: SelectorOption[] = [];
  for (const group of groups) {
    for (const target of group.targets) {
      out.push({
        value: target.id,
        label: target.label,
        subtitle: target.online
          ? target.projectName !== undefined && target.projectName !== target.label
            ? target.projectName
            : null
          : t("chat.local.offlineShort"),
        group: group.machine,
        icon: "message",
        keywords: `${group.machine} ${target.projectName ?? ""} ${target.harness.id} ${target.harness.version}`,
      });
    }
  }
  return out;
});
const localTargetValue = computed(() => localTargetDescriptor.value?.id ?? routeState.target.value);
function onLocalTargetSelect(value: string): void {
  routeState.switchTarget(value);
}

const agentProcess = useAgentProcess({
  appKey: () => (isLocal.value ? "" : routeState.app.value),
  project: () => (isLocal.value ? "" : routeState.project.value),
  initial: () =>
    isLocal.value
      ? null
      : view.value?.app.appKey === routeState.app.value
        ? (view.value?.runtime.process ?? null)
        : null,
});

watch(
  () => view.value?.topbar,
  (topbar) => {
    if (topbar !== undefined) {
      chatUi.activate(topbar);
    }
  },
  { immediate: true },
);

watch(
  () => view.value?.runtime.state,
  (state) => {
    if (isLocal.value) {
      contextStore.setRuntime(null);
      return;
    }
    contextStore.setRuntime(state === undefined ? null : state);
  },
  { immediate: true },
);

watch(
  () => view.value?.previews,
  (previews) => {
    if (previews !== undefined) {
      previewsView.value = previews;
    }
  },
  { immediate: true },
);

const imageQuery = useQuery<Record<string, unknown>>({
  queryKey: computed(() => chatScopeQueryKey("chat-image", scope.value)),
  queryFn: () => apiQuery<Record<string, unknown>>(withProject(`${apiBase.value}/image`)),
  staleTime: 5_000,
  retry: false,
  enabled: computed(
    () =>
      canImage.value &&
      (isLocal.value
        ? scope.value.id.length > 0 && scope.value.online
        : routeState.app.value.length > 0),
  ),
});
const imageView = computed<unknown>(() => imageQuery.data.value ?? null);
const imageGate = computed(() => imageGateFromView(imageView.value));
const imageBlocked = computed(() => imageGate.value.blocked);
const imageActionBusy = ref(false);
let imagePollTimer: ReturnType<typeof setTimeout> | undefined;
type ImagePollMode = "build_start" | "rebuild_restart" | "rebuild";
let imagePollMode: ImagePollMode | null = null;
let imagePollStartedAt = 0;

function stopImagePolling(): void {
  if (imagePollTimer !== undefined) {
    clearTimeout(imagePollTimer);
    imagePollTimer = undefined;
  }
  imagePollMode = null;
}

async function continueImageAction(mode: "build_start" | "rebuild_restart"): Promise<void> {
  if (!canImage.value) return;
  await apiMutation<unknown>(
    withProject(`${apiBase.value}/${mode === "rebuild_restart" ? "restart" : "start"}`),
    {
      json: {},
    },
  );
  await imageQuery.refetch();
}

function scheduleImagePoll(): void {
  if (imagePollMode === null) {
    return;
  }
  const delay = imagePollDelay(Date.now() - imagePollStartedAt);
  if (delay <= 0) {
    stopImagePolling();
    return;
  }
  imagePollTimer = setTimeout(() => {
    imagePollTimer = undefined;
    void pollImageBuild();
  }, delay);
}

async function pollImageBuild(): Promise<void> {
  if (!canImage.value) return;
  const mode = imagePollMode;
  if (mode === null) {
    return;
  }
  const result = await imageQuery.refetch();
  const view = result.data;
  if (view?.state === "building") {
    scheduleImagePoll();
    return;
  }
  stopImagePolling();
  const state = typeof view?.state === "string" ? view.state : "unknown";
  if (state !== "restart_required" && state !== "current") {
    return;
  }
  if (mode === "rebuild") {
    if (state === "restart_required") {
      toasts.push(t("chat.image.builtToast"), "success");
    }
    return;
  }
  try {
    await continueImageAction(mode);
  } catch (error) {
    toasts.push(errorText(error, t("chat.image.actionFailed")), "error");
  }
}

async function runImageAction(action: string): Promise<void> {
  if (!canImage.value || imageActionBusy.value || action === "none") {
    return;
  }
  imageActionBusy.value = true;
  try {
    if (action === "build_start" || action === "rebuild_restart" || action === "rebuild") {
      stopImagePolling();
      imagePollMode = action;
      imagePollStartedAt = Date.now();
      await apiMutation<unknown>(withProject(`${apiBase.value}/build`), { json: {} });
      await imageQuery.refetch();
      if (imageQuery.data.value?.state === "building") {
        scheduleImagePoll();
      } else {
        await pollImageBuild();
      }
    } else if (action === "restart") {
      await apiMutation<unknown>(withProject(`${apiBase.value}/restart`), { json: {} });
      await imageQuery.refetch();
    } else {
      // A fixed client switch: unknown actions are ignored, never mapped to a request.
      return;
    }
  } catch (error) {
    stopImagePolling();
    toasts.push(errorText(error, t("chat.image.actionFailed")), "error");
  } finally {
    imageActionBusy.value = false;
  }
}

const sessionsQuery = useQuery<ChatSessionsResponse>({
  queryKey: computed(() => chatScopeQueryKey("chat-sessions", scope.value)),
  queryFn: () => apiQuery<ChatSessionsResponse>(withProject(`${apiBase.value}/sessions`)),
  staleTime: 15_000,
  retry: false,
  enabled: computed(
    () =>
      canSessionsList.value &&
      (isLocal.value
        ? scope.value.id.length > 0 && scope.value.online
        : routeState.app.value.length > 0),
  ),
});

const legacyProcess = computed<{
  readonly state: ProcessState;
  readonly phase: ProcessPhase | null;
  readonly error: ProcessError | null;
} | null>(() => {
  if (isLocal.value) return null;
  const error = sessionsQuery.error.value;
  if (error instanceof ApiError && error.status === 503) {
    if (error.code === "agent_stopped") {
      return { state: "stopped", phase: "stopped", error: null };
    }
    if (error.code === "agent_starting") {
      return { state: "starting", phase: "waiting_ready", error: null };
    }
    if (error.code === "agent_unavailable" || error.code === "default_image_unavailable") {
      return {
        state: "error",
        phase: "failed",
        error: { code: error.code, message: error.message, at: null },
      };
    }
    return null;
  }
  const runtime = view.value?.runtime.state;
  if (runtime === "stopped") {
    return { state: "stopped", phase: "stopped", error: null };
  }
  if (runtime === "starting") {
    return { state: "starting", phase: "requested", error: null };
  }
  if (runtime === "error") {
    return { state: "error", phase: "failed", error: null };
  }
  return null;
});

const activeProcess = computed(() =>
  isLocal.value ? null : (agentProcess.current.value ?? view.value?.runtime.process ?? null),
);
const processState = computed<ProcessState | null>(() =>
  isLocal.value ? null : (activeProcess.value?.state ?? legacyProcess.value?.state ?? null),
);
const processPhase = computed<ProcessPhase | null>(() =>
  isLocal.value ? null : (activeProcess.value?.phase ?? legacyProcess.value?.phase ?? null),
);
const processError = computed<ProcessError | null>(() =>
  isLocal.value ? null : (activeProcess.value?.error ?? legacyProcess.value?.error ?? null),
);
const processBusy = computed(() => !isLocal.value && processState.value === "starting");
const processElapsed = computed(() => (isLocal.value ? "" : agentProcess.elapsed.value));
const processHistoryHref = computed(() =>
  isLocal.value || view.value === undefined
    ? undefined
    : `${view.value.links.app}?tab=agent#b-activity-title`,
);
const stopped = computed(() => processState.value !== null && processState.value !== "running");

// `immediate` matters after a client-side remount: TanStack reuses a still-fresh cached session
// list, so `data` is already set before this watcher is registered. Without the immediate run the
// store is never hydrated and a URL without `session` never canonicalizes, which looks like a chat
// that silently failed to load.
watch(
  () => sessionsQuery.data.value,
  (data) => {
    if (data === undefined) {
      return;
    }
    sessionStore.setSessions(data.sessions);
    routeState.canonicalize(data.sessions, { stopped: stopped.value });
  },
  { immediate: true },
);

const sessionsLoading = computed(
  () => sessionsQuery.isPending.value && (isLocal.value ? workspaceReady.value : true),
);
const sessionsError = computed(() => {
  if (stopped.value || sessionsQuery.error.value === null) {
    return null;
  }
  return sessionsQuery.error.value instanceof Error
    ? sessionsQuery.error.value.message
    : t("chat.page.sessionsError");
});

const appEmpty = computed(() =>
  isLocal.value ? scope.value.id.length === 0 : routeState.app.value.length === 0,
);
const viewError = computed(() => {
  const error = chatQuery.error.value;
  if (error === null) {
    return null;
  }
  if (error instanceof ApiError && error.status === 404) {
    return t(isLocal.value ? "chat.local.missing" : "chat.page.chatMissing");
  }
  return error instanceof Error
    ? error.message
    : t(isLocal.value ? "chat.local.loadError" : "chat.page.chatLoadError");
});

const deletionPending = computed(
  () =>
    view.value?.deleting.pending === true ||
    (sessionsQuery.error.value instanceof ApiError &&
      sessionsQuery.error.value.code === "deletion_pending"),
);

function dropActiveSession(sessionID: string): void {
  sessionStore.removeSessions([sessionID]);
  clearChatSessionState(chatStorageScope(), sessionID);
  void (async () => {
    await sessionsQuery.refetch();
    await nextTick();
    if (routeState.session.value !== sessionID) {
      return;
    }
    const next = sessionStore.firstRoot() ?? sessionStore.sessions[0]?.id ?? null;
    if (next !== null) {
      routeState.selectSession(next);
      return;
    }
    await router.replace({
      name: workspaceRouteName.value,
      query: workspaceQuery(),
    });
  })();
}

turn.setSessionGoneHandler((sessionID) => dropActiveSession(sessionID));

const localUnavailable = computed(
  () => isLocal.value && (localTargetDescriptor.value === null || !scope.value.online),
);
const composerStopped = computed(() => stopped.value || localUnavailable.value);
const composerDisabled = computed(
  () => composerStopped.value || deletionPending.value || imageBlocked.value,
);

composerApi = useChatComposer({
  app: routeState.app,
  project: routeState.project,
  scope,
  sessionID: routeState.session,
  stopped: composerStopped,
  deletionPending,
  selectSession: routeState.selectSession,
  hasHistory: () => feed.thread.order.length > 0,
  refreshMessages: (sessionID) => loadMessages(sessionID, false),
  onSessionGone: (sessionID) => dropActiveSession(sessionID),
  onSessionDeleted: (sessionID) => dropActiveSession(sessionID),
  onToast: (message, tone) => toasts.push(message, tone),
  onSent: () => {
    refreshTurn("send-accepted");
    void sessionsQuery.refetch();
  },
});
const composer = composerApi;
const {
  draft: composerDraft,
  error: composerError,
  delivery: composerDelivery,
  pendingSends: composerPendingSends,
  abortPending: composerAbortPending,
  mode: composerMode,
  sendDisabled: composerSendDisabled,
  stopDisabled: composerStopDisabled,
  showRecovery: composerShowRecovery,
  handleInput: composerHandleInput,
  send: composerSend,
  stop: composerStop,
  checkAgain: composerCheckAgain,
  removeUnknown: composerRemoveUnknown,
  retryPending: composerRetryPending,
  dismissPending: composerDismissPending,
  restorePending: composerRestorePending,
  shouldSuppressAbort: composerShouldSuppressAbort,
  noteAgentStatus: composerNoteAgentStatus,
  attachments: composerAttachments,
  attachmentQuota: composerAttachmentQuota,
  createSession: composerCreateSession,
  addFiles: composerAddFiles,
  retryAttachment: composerRetryAttachment,
  removeAttachment: composerRemoveAttachment,
  cancelUpload: composerCancelUpload,
  setAttachmentMode: composerSetAttachmentMode,
} = composer;

watch(
  composerDraft,
  (value) => {
    if (!canCommands.value) {
      if (paletteOpen.value) closeCommands();
      return;
    }
    const tokenDraft = /^\/(?!\/)\S*$/.test(value) ? value.slice(1) : null;
    if (tokenDraft !== null) {
      paletteOpen.value = true;
      paletteFilter.value = tokenDraft;
      if (commandEntries.value.length === 0) void loadCommands();
      return;
    }
    if (paletteOpen.value) closeCommands();
  },
  { immediate: true },
);

const composerPendingRows = computed(() => {
  feed.revision;
  return composerPendingSends.value.filter(
    (entry) => !isPendingResolved(entry, (id) => feed.thread.messages.has(id)),
  );
});

const queueRows = computed(() => {
  feed.revision;
  turn.turnRevision;
  if (turn.hidden) {
    return [];
  }
  return queueRowsFromIDs(feed.thread, turn.queuedPromptIDs, turn.runningPromptID);
});

const turnQueuedCount = computed(() => turn.displayCount());
const turnQueuedTruncated = computed(() => turn.queuedTruncated);

const deleting = ref<ReadonlySet<string>>(new Set<string>());
const creatingSession = ref(false);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

function chatStorageScope(): { key: string } {
  return { key: scope.value.storageKey };
}

function selectSessionFromRail(sessionID: string): void {
  routeState.selectSession(sessionID);
  chatUi.setSessionsOpen(false);
}

async function createSession(): Promise<void> {
  if (
    creatingSession.value ||
    !canCreateSessions.value ||
    !workspaceReady.value ||
    appEmpty.value
  ) {
    return;
  }
  creatingSession.value = true;
  try {
    const created = await apiMutation<{ id?: unknown }>(withProject(`${apiBase.value}/sessions`), {
      json: {},
    });
    const createdID = typeof created.id === "string" && created.id.length > 0 ? created.id : null;
    await sessionsQuery.refetch();
    await nextTick();
    if (createdID !== null) {
      routeState.selectSession(createdID);
      chatUi.setSessionsOpen(false);
    }
  } catch (error) {
    toasts.push(errorText(error, t("chat.page.createSessionError")), "error");
  } finally {
    creatingSession.value = false;
  }
}

async function deleteSession(sessionID: string): Promise<void> {
  if (!canDeleteSessions.value) return;
  const removed = sessionStore.subtreeIDs(sessionID);
  const targets = removed.length === 0 ? [sessionID] : removed;
  if (deleting.value.has(sessionID)) {
    return;
  }
  const nextDeleting = new Set(deleting.value);
  for (const id of targets) {
    nextDeleting.add(id);
  }
  deleting.value = nextDeleting;
  try {
    await apiMutation<{ deleted?: boolean }>(
      withProject(`${apiBase.value}/sessions/${encoded(sessionID)}`),
      { form: {} },
      { method: "DELETE" },
    );
    sessionStore.removeSessions(targets);
    const storageScope = chatStorageScope();
    for (const id of targets) {
      clearChatSessionState(storageScope, id);
    }
    const activeRemoved =
      routeState.session.value !== null && targets.includes(routeState.session.value);
    await sessionsQuery.refetch();
    await nextTick();
    if (activeRemoved) {
      const next = sessionStore.firstRoot() ?? sessionStore.sessions[0]?.id ?? null;
      if (next !== null) {
        routeState.selectSession(next);
      } else {
        await router.replace({
          name: workspaceRouteName.value,
          query: workspaceQuery(),
        });
      }
    }
  } catch (error) {
    toasts.push(errorText(error, t("chat.page.deleteSessionError")), "error");
  } finally {
    const remaining = new Set(deleting.value);
    for (const id of targets) {
      remaining.delete(id);
    }
    deleting.value = remaining;
  }
}

const loadingMessages = ref(false);
const messagesError = ref<string | null>(null);
const loadingEarlier = ref(false);
const historyError = ref<string | null>(null);
const historyCursor = ref<string | null>(null);
const historyExhausted = ref(false);
const messageCount = ref(0);
interface LightboxImage {
  readonly src: string;
  readonly name: string;
  readonly downloadURL: string;
  readonly caption?: string;
}

const threadRef = ref<InstanceType<typeof ChatThread> | null>(null);
const lightboxImage = ref<LightboxImage | null>(null);
let loadGeneration = 0;
let disposed = false;
let messageRetryTimer: ReturnType<typeof setTimeout> | undefined;
let messageAbort: AbortController | undefined;
let historyAbort: AbortController | undefined;
let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
let noticeSequence = 0;
const SESSION_DISCOVERY_REFETCH_MS = 5_000;
let lastSessionDiscoveryRefetch = 0;

function messagePath(sessionID: string, before?: string): string {
  const params = new URLSearchParams();
  if (routeState.project.value.length > 0) {
    params.set("project", routeState.project.value);
  }
  params.set("limit", "30");
  if (before !== undefined) {
    params.set("before", before);
  }
  return `${apiBase.value}/sessions/${encoded(sessionID)}/messages?${params.toString()}`;
}

function classifyUserMessages(): void {
  for (const id of feed.thread.order) {
    const record = feed.thread.messages.get(id);
    if (record?.role === "user") {
      feed.classifyUserMessage(id);
    }
  }
}

function abortLoads(): void {
  messageAbort?.abort();
  messageAbort = undefined;
  historyAbort?.abort();
  historyAbort = undefined;
}

async function loadSidecars(sessionID: string, generation: number): Promise<void> {
  const signal = messageAbort?.signal;
  const path = (suffix: string): string =>
    `${apiBase.value}/sessions/${encoded(sessionID)}/${suffix}${projectQuery.value}`;
  if (canNotices.value) {
    try {
      const notices = await apiQuery<ChatNoticesResponse>(
        `${path("notices")}${projectQuery.value.length === 0 ? "?" : "&"}limit=50`,
        { ...(signal === undefined ? {} : { signal }) },
      );
      if (generation === loadGeneration && routeState.session.value === sessionID) {
        for (const notice of notices.notices) {
          feed.upsertNotice({ ...notice });
        }
      }
    } catch {
      // Notices are best effort; the message feed and notices stream still drive the surface.
    }
  }

  if (canContext.value) {
    try {
      const snapshot = await apiQuery<ContextSnapshot>(path("context"), {
        ...(signal === undefined ? {} : { signal }),
      });
      if (generation === loadGeneration && routeState.session.value === sessionID) {
        contextStore.setSnapshot(sessionID, snapshot, true);
      }
    } catch {
      // Context is optional in the read-only shell.
    }
  }

  if (canTodo.value || canPlan.value) {
    try {
      const todoData = await apiQuery<ChatTodoResponse | readonly NormalizedTodo[]>(path("todo"), {
        ...(signal === undefined ? {} : { signal }),
      });
      const normalized = Array.isArray(todoData)
        ? { todos: todoData, truncated: false }
        : (todoData as ChatTodoResponse);
      const todos = normalized.todos ?? [];
      const truncated = normalized.truncated === true;
      if (generation === loadGeneration && routeState.session.value === sessionID) {
        contextStore.setTodos(sessionID, todos, truncated, true);
      }
    } catch {
      // Todo/plan is optional in the read-only shell.
    }
  }

  if (canProcess.value) {
    try {
      const runtime = await apiQuery<ChatRuntimeResponse>(withProject(`${apiBase.value}/runtime`), {
        ...(signal === undefined ? {} : { signal }),
      });
      if (generation === loadGeneration) {
        contextStore.setRuntime(runtime.state as RuntimeState);
      }
    } catch {
      // Runtime state also comes from the boot props and stream ready refresh.
    }
  }

  if (generation === loadGeneration && canCommands.value) {
    void loadCommands();
  }
}

async function loadMessages(sessionID: string, reset: boolean, attempt = 0): Promise<void> {
  if (
    sessionID.length === 0 ||
    !workspaceReady.value ||
    !canReadMessages.value ||
    scope.value.apiBase.length === 0
  ) {
    return;
  }
  const generation = ++loadGeneration;
  if (messageRetryTimer !== undefined) {
    clearTimeout(messageRetryTimer);
    messageRetryTimer = undefined;
  }
  abortLoads();
  const controller = new AbortController();
  messageAbort = controller;
  // Only opening a conversation shows the thread spinner. Live tail refreshes (stream ready,
  // reconnects, reconciles, post-send) update the already-open conversation in place.
  if (reset) {
    loadingMessages.value = true;
  }
  messagesError.value = null;
  historyError.value = null;
  const previousCursor = historyCursor.value;
  if (reset) {
    historyCursor.value = null;
    historyExhausted.value = false;
    loadingEarlier.value = false;
    feed.reset(sessionID);
    messageCount.value = 0;
  }
  try {
    const data = await apiQuery<ChatMessagesResponse>(messagePath(sessionID), {
      signal: controller.signal,
    });
    if (generation !== loadGeneration || routeState.session.value !== sessionID) {
      return;
    }
    const applied = feed.applySnapshot(data.messages, {
      position: reset ? "replace" : "tail",
      sessionID,
    });
    // A tail refresh must not rewind paging to a cursor inside the already-loaded older prefix.
    if (reset || applied.disjoint) {
      historyCursor.value = data.nextCursor ?? null;
      historyExhausted.value = historyCursor.value === null;
    } else if (!historyExhausted.value && previousCursor === null) {
      historyCursor.value = data.nextCursor ?? null;
      historyExhausted.value = historyCursor.value === null;
    } else {
      historyCursor.value = previousCursor;
    }
    messageCount.value = feed.thread.order.length;
    classifyUserMessages();
    await loadSidecars(sessionID, generation);
  } catch (error) {
    if (generation !== loadGeneration || routeState.session.value !== sessionID) {
      return;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      if (!disposed && attempt === 0) {
        if (messageRetryTimer !== undefined) clearTimeout(messageRetryTimer);
        messageRetryTimer = setTimeout(() => {
          messageRetryTimer = undefined;
          if (!disposed && routeState.session.value === sessionID) {
            void loadMessages(sessionID, reset, 1);
          }
        }, 120);
      }
      return;
    }
    messagesError.value =
      error instanceof Error ? error.message : t("chat.page.loadConversationError");
  } finally {
    if (generation === loadGeneration) {
      loadingMessages.value = false;
    }
  }
}

async function loadEarlier(): Promise<void> {
  const sessionID = routeState.session.value;
  const cursor = historyCursor.value;
  if (
    sessionID === null ||
    cursor === null ||
    loadingEarlier.value ||
    !canPagination.value ||
    !workspaceReady.value
  ) {
    return;
  }
  const generation = loadGeneration;
  historyAbort?.abort();
  const controller = new AbortController();
  historyAbort = controller;
  loadingEarlier.value = true;
  historyError.value = null;
  const anchor = threadRef.value?.captureAnchor() ?? null;
  try {
    const data = await apiQuery<ChatMessagesResponse>(messagePath(sessionID, cursor), {
      signal: controller.signal,
    });
    if (generation !== loadGeneration || routeState.session.value !== sessionID) {
      return;
    }
    feed.applySnapshot(data.messages, { position: "older", sessionID });
    historyCursor.value = data.nextCursor ?? null;
    historyExhausted.value = historyCursor.value === null;
    messageCount.value = feed.thread.order.length;
    classifyUserMessages();
    await nextTick();
    threadRef.value?.restoreAnchor(anchor);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return;
    }
    historyError.value =
      error instanceof ApiError && error.status === 400
        ? t("chat.page.loadEarlierRefresh")
        : error instanceof Error
          ? error.message
          : t("chat.page.loadEarlierError");
  } finally {
    if (generation === loadGeneration) {
      loadingEarlier.value = false;
    }
  }
}

function scheduleReconcile(reason: string, delayMs: number): void {
  if (reconcileTimer !== undefined) {
    clearTimeout(reconcileTimer);
  }
  reconcileTimer = setTimeout(() => {
    reconcileTimer = undefined;
    const sessionID = routeState.session.value;
    if (sessionID !== null && reason.length > 0) {
      void loadMessages(sessionID, false);
      refreshTurn(reason);
      if (
        isLocal.value &&
        (reason === "stream-gap" ||
          reason === "stream-warning" ||
          reason === "stream-reconnect" ||
          reason === "stream-id")
      ) {
        sessionStore.clearAgentStatuses();
        void loadPrompts();
        void sessionsQuery.refetch();
      }
    }
  }, delayMs);
}

function handleIntents(intents: readonly RenderIntent[]): void {
  for (const intent of intents) {
    if (intent.type === "toast") {
      toasts.push(intent.message, intent.tone);
    } else if (intent.type === "notice") {
      noticeSequence += 1;
      feed.upsertNotice({
        id: `intent-notice-${noticeSequence}`,
        kind: intent.tone,
        reason: intent.message,
        createdAt: new Date().toISOString(),
      });
    } else if (intent.type === "reconcile") {
      scheduleReconcile(intent.reason, intent.delayMs);
    } else if (intent.type === "turn-refresh") {
      refreshTurn(intent.reason);
    } else if (intent.type === "refresh") {
      const sessionID = routeState.session.value;
      if (sessionID !== null) {
        const generation = loadGeneration;
        if (intent.targets.includes("messages")) {
          void loadMessages(sessionID, false);
        }
        const sidecars = intent.targets.some((target) => target !== "messages");
        if (sidecars) {
          void loadSidecars(sessionID, generation);
        }
      }
    } else if (intent.type === "stream-paused") {
      feed.setStreamPaused(intent.message !== null);
    } else if (intent.type === "prompt-upsert") {
      if (intent.kind === "question") {
        if (canQuestions.value) promptsStore.upsert("question", intent.request as never);
      } else if (canPermissions.value) {
        promptsStore.upsert("permission", intent.request as never);
      }
    } else if (intent.type === "prompt-resolve") {
      if (intent.kind === "question") {
        if (!canQuestions.value) continue;
        const outcome =
          intent.outcome === "dismissed"
            ? "dismissed"
            : intent.outcome === "answered"
              ? "answered"
              : "expired";
        promptsStore.resolveQuestion(intent.requestID, intent.source, outcome);
      } else {
        if (!canPermissions.value) continue;
        promptsStore.resolvePermission(intent.requestID, intent.source);
      }
    }
  }
}

function eventTouchesPreviews(event: InboundChatEvent): boolean {
  if (event.type !== "message.part.updated") return false;
  const tool = event.part?.tool;
  return (
    tool === "preview_open" ||
    tool === "preview_close" ||
    tool === "hanse_preview_open" ||
    tool === "hanse_preview_close"
  );
}

function handleEvent(event: InboundChatEvent): void {
  if (canPreviews.value && eventTouchesPreviews(event)) {
    schedulePreviewRefresh();
  }
  if (event.type === "session.error" && composerShouldSuppressAbort(event)) {
    feed.setAgentStatus({ type: "idle" });
    feed.settleIdle();
    if (typeof event.sessionID === "string") {
      turn.applySseStatus(event.sessionID, { type: "idle" });
      sessionStore.setAgentStatus(event.sessionID, { type: "idle" });
    }
    refreshTurn("session-error");
    return;
  }
  if (event.type === "session.status") {
    composerNoteAgentStatus(event.sessionID, event.status?.type);
    const statusSessionID = event.sessionID;
    if (
      typeof statusSessionID === "string" &&
      !sessionStore.sessions.some((session) => session.id === statusSessionID)
    ) {
      const now = Date.now();
      if (now - lastSessionDiscoveryRefetch >= SESSION_DISCOVERY_REFETCH_MS) {
        lastSessionDiscoveryRefetch = now;
        void sessionsQuery.refetch();
      }
    }
  }
  const result = reduceEvent(event, { sessionID: routeState.session.value });
  if (!result.accepted) {
    return;
  }
  handleIntents(applyChatActions(result.actions));
}

const chatStream = useChatStream({
  url: () => withProject(`${apiBase.value}/events`),
  enabled: () =>
    isLocal.value ? canEvents.value && scope.value.id.length > 0 && scope.value.online : true,
  onEvent: handleEvent,
  onReady: () => {
    const sessionID = routeState.session.value;
    feed.setStreamReady(chatStream.stream.streamID(), true);
    if (sessionID !== null) {
      void loadMessages(sessionID, false);
    }
    refreshTurn("stream-ready");
    void loadPrompts();
    void loadSavedPermissions();
    void loadPreviews();
    void loadCommands(true);
    if (isLocal.value) {
      void sessionsQuery.refetch();
    }
  },
  onResync: (reason) => {
    const message = reason === "gap" ? t("chat.page.streamGap") : t("chat.page.streamReconnect");
    feed.setStreamWarning(message);
    scheduleReconcile(reason, 0);
    refreshTurn(`stream-${reason}`);
    sessionStore.clearAgentStatuses();
    void sessionsQuery.refetch();
    if (isLocal.value) {
      void loadPrompts();
    }
  },
  onLimit: (message) => {
    feed.setStreamWarning(message);
    feed.setStreamPaused(true);
    refreshTurn("stream-limit");
  },
  onVisible: () => {
    const sessionID = routeState.session.value;
    if (sessionID !== null) {
      void loadMessages(sessionID, false);
    }
    refreshTurn("visibility");
    if (isLocal.value) {
      void loadPrompts();
      void sessionsQuery.refetch();
    }
  },
});

watch(
  () => chatStream.status.value,
  (status, detail) => {
    chatUi.setStreamStatus(status, detail);
  },
  { immediate: true },
);

// The `/sessions` read fails with `agent_stopped` while the agent is stopped and does not retry, so
// a recovery must reload it. Process state is authoritative and also covers starts initiated from
// another surface; the stream may have paused after repeated 503s and needs a manual reconnect.
watch(stopped, (isStopped, wasStopped) => {
  if (!isStopped && wasStopped === true) {
    chatStream.connect(true);
    void sessionsQuery.refetch();
  }
});

watch(
  () => chatUi.queueOpen,
  (open) => {
    if (open) {
      refreshTurn("dialog-open");
    }
  },
);

watch(
  () =>
    [
      routeState.kind.value,
      routeState.app.value,
      routeState.project.value,
      routeState.target.value,
      routeState.session.value,
    ] as const,
  ([kind, appKey, projectID, targetID, sessionID], previous) => {
    if (
      previous !== undefined &&
      (previous[0] !== kind ||
        previous[1] !== appKey ||
        previous[2] !== projectID ||
        previous[3] !== targetID ||
        previous[4] !== sessionID)
    ) {
      abortLoads();
    }
    turn.bindScope(scope.value);
    turn.open(sessionID);
    const workspaceChanged =
      previous === undefined ||
      previous[0] !== kind ||
      previous[1] !== appKey ||
      previous[2] !== projectID ||
      previous[3] !== targetID;
    if (workspaceChanged) {
      promptsStore.clear();
      chatUi.setPolicyWarnings([]);
      previewsView.value = [];
      sshApprovalCount.value = 0;
      stopContextPolling();
      compactError.value = null;
      contextStore.clear();
    }
    if (!workspaceReady.value) {
      feed.reset(null);
      feed.applyTurnState(turnProjection.value);
      messageCount.value = 0;
      return;
    }
    if (workspaceChanged) {
      void loadPrompts();
      void loadSavedPermissions();
      void loadPreviews();
      void loadCommands(true);
    }
    if (sessionID === null) {
      feed.reset(null);
      feed.applyTurnState(turnProjection.value);
      messageCount.value = 0;
      return;
    }
    feed.applyTurnState(turnProjection.value);
    void loadMessages(sessionID, true);
    refreshTurn("session-open");
  },
  { immediate: true },
);

function partView(
  record: FeedMessageRecord,
  part: PartRecord,
  pendingDelta: string,
): ChatMessagePartView {
  const base = typeof part.data.text === "string" ? part.data.text : "";
  const text = pendingDelta.length === 0 ? base : `${base}${pendingDelta}`;
  const tool = typeof part.data.tool === "string" ? part.data.tool : "";
  const title = tool.length > 0 ? tool : part.type;
  const state = part.data.state;
  const status =
    typeof state === "object" &&
    state !== null &&
    typeof (state as Record<string, unknown>).status === "string"
      ? ((state as Record<string, unknown>).status as string)
      : typeof part.data.status === "string"
        ? part.data.status
        : "";
  return {
    id: part.id,
    messageID: record.id,
    type: part.type,
    text,
    title,
    status,
    data: part.data,
    provisional: part.provisional === true,
    partial: part.partial === true,
    sealed: part.sealed === true,
    omitted: part.omitted === true,
    bodyOmitted: part.bodyOmitted === true,
    bodyLoaded: part.bodyLoaded === true,
    bodyPending: part.bodyPending === true,
    bodyError: part.bodyError ?? null,
    ...(part.truncation === undefined ? {} : { truncation: part.truncation }),
  };
}

function recordTextContent(record: FeedMessageRecord): string {
  const chunks: string[] = [];
  for (const partID of record.partOrder) {
    const part = record.parts.get(partID);
    if (part === undefined || part.type !== "text") {
      continue;
    }
    const text = typeof part.data.text === "string" ? part.data.text : "";
    if (text.length > 0) {
      chunks.push(text);
    }
  }
  return chunks.join("\n");
}

function normalizeHandoffMetadata(record: FeedMessageRecord): ChatHandoffView | null {
  const normalized = normalizeHandoffMeta(record.handoff);
  if (normalized === null) {
    return null;
  }
  const direction = normalized.direction === "request" ? "request" : "reply";
  const raw = recordTextContent(record);
  const body =
    typeof normalized.body === "string" && normalized.body.length > 0
      ? normalized.body
      : handoffBodyFromText(raw, direction);
  const mode = normalized.mode === "thread" ? "thread" : undefined;
  const note =
    mode === "thread"
      ? ""
      : typeof normalized.operatorNote === "string" && normalized.operatorNote.length > 0
        ? normalized.operatorNote
        : direction === "reply"
          ? handoffNoteFromText(raw)
          : "";
  const kind =
    normalized.kind === "request" || normalized.kind === "message" || normalized.kind === "reply"
      ? normalized.kind
      : undefined;
  const authorSide =
    normalized.authorSide === "source" || normalized.authorSide === "target"
      ? normalized.authorSide
      : undefined;
  const messageId =
    typeof normalized.messageId === "number" &&
    Number.isInteger(normalized.messageId) &&
    normalized.messageId > 0
      ? normalized.messageId
      : undefined;
  const seq =
    typeof normalized.seq === "number" && Number.isInteger(normalized.seq) && normalized.seq > 0
      ? normalized.seq
      : undefined;
  return {
    id: String(normalized.id),
    direction: direction as "request" | "reply",
    agent: String(normalized.agent),
    from: String(normalized.from),
    to: String(normalized.to),
    state: typeof normalized.state === "string" ? normalized.state : undefined,
    summary: String(normalized.summary),
    body,
    note,
    outcome:
      normalized.outcome === "completed" ||
      normalized.outcome === "blocked" ||
      normalized.outcome === "failed"
        ? (normalized.outcome as "completed" | "blocked" | "failed")
        : normalized.outcome === null
          ? null
          : undefined,
    replyState: typeof normalized.replyState === "string" ? normalized.replyState : undefined,
    ...(mode === undefined ? {} : { mode }),
    ...(kind === undefined ? {} : { kind }),
    ...(authorSide === undefined ? {} : { authorSide }),
    ...(messageId === undefined ? {} : { messageId }),
    ...(seq === undefined ? {} : { seq }),
  };
}

interface MessageViewCacheEntry {
  readonly version: number;
  readonly view: ChatMessageView;
}

const messageViewCaches = new WeakMap<object, Map<string, MessageViewCacheEntry>>();

function projectMessage(record: FeedMessageRecord): ChatMessageView {
  const parts: ChatMessagePartView[] = [];
  for (const partID of record.partOrder) {
    const part = record.parts.get(partID);
    if (part === undefined) {
      continue;
    }
    const view = partView(record, part, feed.thread.pendingDeltas.get(partID) ?? "");
    if (view.type === "reasoning" && !canReasoning.value) continue;
    if (view.type === "tool" && !canTools.value && !isQuestionToolPart(view)) continue;
    if (view.type === "file" && !canFiles.value) continue;
    parts.push(view);
  }
  const system = record.system;
  const handoff = record.handoff === undefined ? null : normalizeHandoffMetadata(record);
  const attachments = normalizeAttachments(record.attachments);
  return {
    id: record.id,
    role: record.role,
    ...(record.optimistic === undefined ? {} : { optimistic: record.optimistic }),
    ...(record.time === undefined ? {} : { time: record.time }),
    ...(record.finish === undefined ? {} : { finish: record.finish }),
    ...(record.summary === true ? { summary: true } : {}),
    omo:
      system === undefined
        ? null
        : {
            kind: typeof system.kind === "string" ? system.kind : "system",
            tone: typeof system.tone === "string" ? system.tone : "neutral",
            title:
              typeof system.title === "string"
                ? system.title
                : translate("chat.omo.kind.systemReminder"),
            body: typeof system.body === "string" ? system.body : "",
            ...(Array.isArray(system.headers)
              ? { headers: system.headers.filter((value) => typeof value === "string") }
              : {}),
          },
    handoff,
    ...(attachments.length === 0 ? {} : { attachments }),
    parts,
  };
}

const threadMessages = computed<ChatMessageView[]>(() => {
  // The feed thread is a shallowRef with mutable maps; `revision` is the invalidation signal.
  // Only messages whose `viewVersion` changed are re-projected, so a stream delta rebuilds one.
  feed.revision;
  const thread = feed.thread;
  let cache = messageViewCaches.get(thread);
  if (cache === undefined) {
    cache = new Map();
    messageViewCaches.set(thread, cache);
  }
  const out: ChatMessageView[] = [];
  const live = new Set<string>();
  for (const id of thread.order) {
    const record = thread.messages.get(id);
    if (record === undefined) {
      continue;
    }
    live.add(id);
    const version = record.viewVersion ?? 0;
    const cached = cache.get(id);
    if (cached !== undefined && cached.version === version) {
      out.push(cached.view);
      continue;
    }
    const view = projectMessage(record);
    cache.set(id, { version, view });
    out.push(view);
  }
  if (cache.size > live.size) {
    for (const id of cache.keys()) {
      if (!live.has(id)) {
        cache.delete(id);
      }
    }
  }
  return out;
});
const messageNodes = computed(() => {
  messageCount.value;
  return threadMessages.value;
});
const notices = computed(() => {
  feed.revision;
  return feed.notices;
});
const threadItems = computed<ChatThreadItem[]>(() => {
  feed.revision;
  const messagesByID = new Map(threadMessages.value.map((message) => [message.id, message]));
  const noticesByID = new Map(notices.value.map((notice) => [notice.id, notice]));
  const items: ChatThreadItem[] = [];
  for (const entry of feed.feedOrder) {
    if (entry.type === "message") {
      const message = messagesByID.get(entry.id);
      if (message !== undefined) {
        items.push({ type: "message", message });
      }
    } else {
      const notice = noticesByID.get(entry.id);
      if (notice !== undefined) {
        items.push({ type: "notice", notice });
      }
    }
  }
  return buildWorkTimeline(
    buildNoticeTimeline(items, { historyComplete: historyCursor.value === null }),
    { reasoning: canReasoning.value, tools: canTools.value },
  );
});
const activeSession = computed(() => {
  const sessionID = routeState.session.value;
  if (sessionID === null) return undefined;
  return sessionStore.sessions.find((session) => session.id === sessionID);
});
const sessionTitle = computed(() => {
  const sessionID = routeState.session.value;
  if (sessionID === null) return t("chat.page.sessionFallback");
  const session = activeSession.value;
  return session === undefined
    ? t("chat.page.sessionFallbackId", { id: sessionID.slice(0, 8) })
    : chatSessionLabel(session);
});
function openImage(attachment: AttachmentView): void {
  const src = safeAttachmentUrl(attachment.downloadURL);
  if (src === null) return;
  lightboxImage.value = {
    src,
    downloadURL: src,
    name: attachment.name || t("chat.page.imageName"),
    ...(attachment.caption === undefined ? {} : { caption: attachment.caption }),
  };
}

function closeImage(): void {
  lightboxImage.value = null;
}

function liveTurnParts(): {
  unsealedText: boolean;
  unsealedReasoning: boolean;
  runningTool: string | null;
} {
  let unsealedText = false;
  let unsealedReasoning = false;
  let runningTool: string | null = null;
  for (const id of feed.thread.order) {
    const record = feed.thread.messages.get(id);
    if (record === undefined || record.role !== "assistant") {
      continue;
    }
    for (const partID of record.partOrder) {
      const part = record.parts.get(partID);
      if (part === undefined) {
        continue;
      }
      if (part.type === "text" && part.sealed !== true) {
        if (isHiddenSyntheticTextPart(part)) {
          continue;
        }
        const text = typeof part.data.text === "string" ? part.data.text : "";
        if (text.trim().length > 0) {
          unsealedText = true;
        }
      } else if (part.type === "reasoning" && part.sealed !== true) {
        const text = typeof part.data.text === "string" ? part.data.text : "";
        if (text.trim().length > 0) {
          unsealedReasoning = true;
        }
      } else if (part.type === "tool" && runningTool === null) {
        const state = part.data.state;
        const status =
          typeof state === "object" &&
          state !== null &&
          typeof (state as Record<string, unknown>).status === "string"
            ? ((state as Record<string, unknown>).status as string)
            : "";
        if (status === "running") {
          runningTool =
            typeof part.data.tool === "string" && part.data.tool.length > 0
              ? part.data.tool
              : part.type;
        }
      }
    }
  }
  return { unsealedText, unsealedReasoning, runningTool };
}

const subagentLabel = computed(() => {
  const sessionID = routeState.session.value;
  if (sessionID === null) {
    return null;
  }
  return subagentStatusLabel(
    activeSubagents(sessionStore.tree, sessionStore.statusBySession, sessionID),
    translate,
  );
});

const generatingLabel = computed(() => {
  feed.revision;
  turn.turnRevision;
  if (turn.hidden) {
    return null;
  }
  const live = liveTurnParts();
  return generationLabel(
    {
      statusType: turn.status?.type ?? null,
      unsealedText: live.unsealedText,
      unsealedReasoning: live.unsealedReasoning,
      runningTool: live.runningTool,
      sending: composerDelivery.value === "sending",
      unknown: composerDelivery.value === "unknown",
      queuedCount: turn.displayCount(),
      queuedTruncated: turn.queuedTruncated,
      settling: turn.settling,
      subagent: subagentLabel.value,
    },
    translate,
  );
});

// Session discovery is part of loading the conversation: before the first session is selected the
// thread has nothing to render, so it must not look like an empty chat with the load already done.
const awaitingSession = computed(
  () => workspaceReady.value && routeState.session.value === null && sessionsQuery.isPending.value,
);
const threadLoading = computed(() => loadingMessages.value || awaitingSession.value);

const empty = computed(
  () =>
    !threadLoading.value &&
    messagesError.value === null &&
    !stopped.value &&
    !localOffline.value &&
    !localEmpty.value &&
    messageNodes.value.length === 0,
);

const title = computed(
  () => view.value?.title ?? t(isLocal.value ? "route.local.title" : "chat.page.title"),
);
const appKey = computed(() => view.value?.app.appKey ?? routeState.app.value);
const targetLabel = computed(() =>
  isLocal.value ? (localTargetDescriptor.value?.label ?? scope.value.label) : appKey.value,
);
const pageHeading = computed(() => {
  if (isLocal.value) {
    return targetLabel.value.length > 0
      ? t("chat.local.headingWithTarget", { target: targetLabel.value })
      : t("route.local.title");
  }
  return appEmpty.value
    ? t("chat.page.heading")
    : t("chat.page.headingWithApp", { app: appKey.value });
});
const composerPlaceholder = computed(() =>
  isLocal.value
    ? t("chat.local.placeholder", { target: targetLabel.value })
    : t("chat.page.placeholder", { app: appKey.value }),
);

function isPrintableKey(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.isComposing
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  ) {
    return true;
  }
  return target.closest("[data-chat-type-to-focus-ignore]") !== null;
}

function isKeyboardActivatable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('button, a, summary, [role="button"], [role="link"]') !== null
  );
}

function hasBlockingDialog(): boolean {
  return (
    document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not(dialog)') !== null
  );
}

function isChatWindowTarget(target: EventTarget | null): boolean {
  // Clicking non-focusable chat content focuses the shell's `<main tabindex="-1">`, not `body`.
  if (target instanceof Element && target.closest("#chat-shell, #main") !== null) {
    return true;
  }
  const active = document.activeElement;
  return active === document.body || active === document.documentElement;
}

function focusComposerForTyping(event: KeyboardEvent): void {
  if (!isPrintableKey(event)) return;
  if (composerDisabled.value) return;
  if (hasBlockingDialog()) return;
  if (!isChatWindowTarget(event.target)) return;
  if (isEditableTarget(event.target)) return;
  if (event.key === " " && isKeyboardActivatable(event.target)) return;
  composerRef.value?.focus();
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (chatUi.queueOpen) {
      event.preventDefault();
      chatUi.setQueueOpen(false);
      return;
    }
    if (chatUi.sessionsOpen) {
      event.preventDefault();
      chatUi.setSessionsOpen(false);
      return;
    }
    if (chatUi.contextOpen) {
      event.preventDefault();
      chatUi.setContextOpen(false);
    }
    return;
  }
  focusComposerForTyping(event);
}

function closeChatPanelsForGlobalNav(): void {
  chatUi.setSessionsOpen(false);
  chatUi.setContextOpen(false);
  chatUi.setQueueOpen(false);
}

let globalNavObserver: MutationObserver | undefined;

onMounted(() => {
  document.addEventListener("keydown", onGlobalKeydown);
  const shell = document.getElementById("shell");
  if (shell !== null) {
    globalNavObserver = new MutationObserver(() => {
      if (shell.dataset.nav === "open") {
        closeChatPanelsForGlobalNav();
      }
    });
    globalNavObserver.observe(shell, { attributes: true, attributeFilter: ["data-nav"] });
  }
});

onBeforeUnmount(() => {
  disposed = true;
  if (messageRetryTimer !== undefined) {
    clearTimeout(messageRetryTimer);
    messageRetryTimer = undefined;
  }
  globalNavObserver?.disconnect();
  globalNavObserver = undefined;
  document.removeEventListener("keydown", onGlobalKeydown);
  if (commandConfirmResolver !== null) {
    const resolve = commandConfirmResolver;
    commandConfirmResolver = null;
    commandConfirm.value = null;
    resolve(false);
  }
  abortLoads();
  stopImagePolling();
  stopContextPolling();
  stopPreviewRefresh();
  promptsStore.clear();
  turn.reset();
  if (isLocal.value) {
    contextStore.clear();
    feed.reset(null);
  }
  disposeHighlightController();
  if (reconcileTimer !== undefined) {
    clearTimeout(reconcileTimer);
    reconcileTimer = undefined;
  }
  const storageScope = chatStorageScope();
  if (storageScope.key.length > 0) {
    if (routeState.session.value !== null) {
      clearChatSessionState(storageScope, routeState.session.value);
    } else {
      clearChatWorkspaceState(storageScope);
    }
  }
  chatUi.reset();
});
</script>

<template>
  <ChatNoAppsPage v-if="noApps" :boot="boot" />
  <div v-else class="page__body page__body--chat" :data-local="isLocal ? 'true' : undefined">
    <h1 class="sr-only">
      {{ pageHeading }}
    </h1>

    <section
      v-if="localEmpty"
      class="card section"
      aria-labelledby="local-empty-title"
      data-local-empty
    >
      <div class="card__head">
        <h2 class="card__title" id="local-empty-title">{{ t("chat.local.emptyTitle") }}</h2>
      </div>
      <div class="card__body stack--tight">
        <p>{{ t("chat.local.emptyBody") }}</p>
        <p class="hint">{{ t("chat.local.emptyHint") }}</p>
      </div>
    </section>

    <section
      v-else-if="viewError !== null"
      class="card section"
      aria-labelledby="chat-error-title"
      data-chat-error
    >
      <div class="card__head">
        <h2 class="card__title" id="chat-error-title">
          {{ t(isLocal ? "chat.local.loadErrorTitle" : "chat.page.loadErrorTitle") }}
        </h2>
      </div>
      <div class="card__body stack--tight">
        <p class="form-error" role="alert">{{ viewError }}</p>
        <button class="btn btn-secondary btn-sm" type="button" @click="chatQuery.refetch()">
          <AppIcon name="refresh" />{{ t("common.retry") }}
        </button>
      </div>
    </section>

    <section
      v-else
      class="chat-shell chat-shell--workspace"
      id="chat-shell"
      :style="chatShellStyle"
      :data-app-key="routeState.app.value"
      :data-project-id="routeState.project.value"
      :data-local-target="isLocal ? scope.id : undefined"
      :data-local-offline="localOffline ? 'true' : undefined"
      :data-chat-sessions="chatUi.sessionsOpen ? 'open' : 'closed'"
      :data-chat-context="chatUi.contextOpen ? 'open' : 'closed'"
      :data-chat-sessions-collapsed="chatLayout.sessionsCollapsed ? 'true' : 'false'"
      :data-chat-context-collapsed="chatLayout.contextCollapsed ? 'true' : 'false'"
      :data-chat-stream="chatStream.status.value"
      :aria-label="title"
    >
      <ChatSessionsRail
        :sessions="sessionStore.sessions"
        :tree="sessionStore.tree"
        :active-session="routeState.session.value"
        :expanded="sessionStore.expanded"
        :waiting-counts="sessionStore.waitingCountBySession"
        :status-by-session="sessionStore.statusBySession"
        :loading="sessionsLoading"
        :error="sessionsError"
        :stopped="stopped"
        :deleting="deleting"
        :can-create="canCreateSessions"
        :can-delete="canDeleteSessions"
        :new-disabled="localUnavailable || localEmpty"
        @select="selectSessionFromRail"
        @toggle="sessionStore.toggleExpanded"
        @delete="deleteSession"
        @new="createSession"
        @close="chatUi.setSessionsOpen(false)"
        @collapse="collapseSessions"
      />

      <div class="chat-main">
        <div class="chat-pane-head">
          <button
            class="btn btn-ghost btn-icon btn-sm chat-sessions-toggle"
            type="button"
            :aria-label="t('chat.page.openSessions')"
            @click="chatUi.setSessionsOpen(true)"
          >
            <AppIcon name="menu" />
          </button>
          <button
            class="btn btn-ghost btn-icon btn-sm chat-sessions-expand"
            type="button"
            data-chat-sessions-expand
            :aria-label="t('chat.page.showSessions')"
            :title="t('chat.page.showSessions')"
            aria-controls="chat-sessions"
            aria-expanded="false"
            @click="expandSessions"
          >
            <AppIcon name="panel-left" />
          </button>
          <label v-if="!isLocal" class="sr-only" for="chat-app-select">{{
            t("chat.page.application")
          }}</label>
          <label v-else class="sr-only" for="chat-target-select">{{
            t("chat.local.targetLabel")
          }}</label>
          <div v-if="isLocal && localTargetOptions.length > 0" class="chat-app-select">
            <TargetSelector
              id="chat-target-select"
              data-chat-target-select
              data-local-target-select
              :options="localTargetOptions"
              :value="localTargetValue"
              icon="message"
              full-width
              :dialog-label="t('chat.local.selectorTitle')"
              :search-label="t('chat.local.selectorSearch')"
              :listbox-label="t('chat.local.selectorList')"
              :empty-label="t('chat.local.selectorEmpty')"
              :no-results-label="t('chat.local.selectorNoResults')"
              @select="onLocalTargetSelect"
            />
          </div>
          <div
            v-else-if="!isLocal && view !== undefined && view.appOptions.length > 0"
            class="chat-app-select"
          >
            <TargetSelector
              id="chat-app-select"
              data-chat-app-select
              :options="chatAppOptions"
              :value="chatAppValue"
              icon="dashboard"
              full-width
              @select="onAppSelect"
            />
          </div>
          <span v-if="localOffline" class="badge badge-warning" data-local-offline-label>{{
            t("chat.local.offlineShort")
          }}</span>
          <span v-if="view === undefined" class="chat-pane-head__title">{{ title }}</span>
          <button
            v-if="canCreateSessions"
            class="btn btn-ghost btn-icon btn-sm chat-pane-head__new"
            type="button"
            :aria-label="t('chat.page.newSession')"
            :title="t('chat.page.newSession')"
            data-chat-new-session-head
            :disabled="composerStopped || creatingSession"
            @click="createSession"
          >
            <AppIcon name="plus" />
          </button>
        </div>
        <ChatThread
          ref="threadRef"
          :items="threadItems"
          :loaded-message-count="feed.thread.order.length"
          :app-key="appKey"
          :session-id="routeState.session.value"
          :workspace-key="routeState.workspaceKey.value"
          :revision="feed.revision"
          :loading="threadLoading"
          :loading-earlier="loadingEarlier"
          :error="stopped ? null : (messagesError ?? historyError)"
          :empty="empty"
          :stopped="stopped"
          :process-state="processState"
          :process-phase="processPhase"
          :process-elapsed="processElapsed"
          :process-error="processError"
          :process-history-href="processHistoryHref"
          :process-busy="processBusy"
          :load-earlier-enabled="canPagination && historyCursor !== null"
          :generating-label="generatingLabel"
          :queued-count="canTurnQueue ? turnQueuedCount : 0"
          :queued-truncated="canTurnQueue ? turnQueuedTruncated : false"
          :starting-agent="isLocal ? false : startingAgent"
          :session-title="sessionTitle"
          :approval-count="canSsh ? sshApprovalCount : 0"
          :part-support="partSupport"
          :question-view-for-part="inlineQuestionView"
          @load-earlier="loadEarlier"
          @question-submit="submitInlineQuestion"
          @question-reject="rejectInlineQuestion"
          @open-queue="chatUi.setQueueOpen(true)"
          @open-image="openImage"
          @start="startAgent"
        >
          <template #image-gate>
            <ChatImageGate
              v-if="canImage"
              :view="imageView"
              :busy="imageActionBusy"
              @action="runImageAction"
            />
          </template>
          <template #image-warning>
            <ChatImageWarning
              v-if="canImage"
              :view="imageView"
              :blocked="imageBlocked"
              :busy="imageActionBusy"
              @action="runImageAction"
            />
          </template>
          <template #approvals>
            <ChatSshApprovals
              v-if="canSsh && view !== undefined && !stopped"
              class="ssh-approval-slot"
              :app-key="view.app.appKey"
              :project="view.app.projectId"
              :disabled="deletionPending"
              @update:count="sshApprovalCount = $event"
            />
          </template>
          <template #session-notice>
            <div v-if="localOffline" class="chat-session-notice" role="status" data-local-offline>
              {{ t("chat.local.offlineMessage", { target: targetLabel }) }}
            </div>
            <div
              v-else-if="deletionPending"
              class="chat-session-notice"
              role="status"
              data-chat-deletion-pending
            >
              {{ t("chat.page.deletionPending") }}
            </div>
          </template>
          <template #prompt-dock>
            <ChatPromptDock
              v-if="canPrompts && !stopped && !localOffline && !appEmpty"
              :entries="dockEntries"
              :busy-for="(key: string) => promptsStore.isBusy(key)"
              :error-for="(key: string) => promptsStore.errorFor(key)"
              :auto-focus="composerEmpty"
              :disabled="deletionPending || localOffline"
              @question-submit="submitQuestion"
              @question-reject="rejectQuestion"
              @permission-once="(entry: PromptEntry) => replyPermission(entry, 'once')"
              @permission-always="(entry: PromptEntry) => replyPermission(entry, 'always')"
              @permission-deny="
                (entry: PromptEntry, message: string) => replyPermission(entry, 'reject', message)
              "
              @open-saved="chatUi.setContextOpen(true)"
            />
          </template>
          <template #command-palette>
            <ChatCommandPalette
              v-if="canCommands"
              :open="paletteOpen"
              :filter="paletteFilter"
              :commands="commandEntries"
              :status="commandStatus"
              :warning="commandWarning"
              :shadowed="commandShadowed"
              :confirm="commandConfirm"
              :master="view?.app.master === true"
              @select="selectCommand"
              @close="closeCommands"
              @confirm-result="resolveCommandConfirm"
            />
          </template>
          <template #composer>
            <ChatComposer
              ref="composerRef"
              :draft="composerDraft"
              :delivery="composerDelivery"
              :error="composerError"
              :pending="composerPendingRows"
              :mode="composerMode"
              :disabled="composerDisabled"
              :send-disabled="composerSendDisabled"
              :stop-disabled="composerStopDisabled"
              :show-recovery="composerShowRecovery"
              :aria-busy="composerAbortPending"
              :command-active="
                canCommands &&
                (paletteOpen || parseComposerCommand(composerDraft).kind === 'command')
              "
              :attachments-enabled="canAttachments"
              :commands-enabled="canCommands"
              :placeholder="composerPlaceholder"
              @update:draft="composerHandleInput"
              @send="submitComposer"
              @stop="composerStop"
              @check-unknown="composerCheckAgain"
              @remove-unknown="composerRemoveUnknown"
              @retry-pending="composerRetryPending"
              @dismiss-pending="composerDismissPending"
              @restore-pending="composerRestorePending"
              @attach-files="composerAddFiles"
              @open-commands="openCommands"
              @escape="
                closeCommands();
                chatUi.setQueueOpen(false);
                chatUi.setSessionsOpen(false);
                chatUi.setContextOpen(false);
              "
            >
              <template #attachments>
                <ChatAttachments
                  v-if="canAttachments"
                  :attachments="composerAttachments"
                  :quota-percent="composerAttachmentQuota"
                  :disabled="composerDisabled"
                  :command-active="
                    canCommands &&
                    (paletteOpen || parseComposerCommand(composerDraft).kind === 'command')
                  "
                  @add-files="composerAddFiles"
                  @retry="composerRetryAttachment"
                  @remove="composerRemoveAttachment"
                  @cancel="composerCancelUpload"
                  @mode="composerSetAttachmentMode"
                />
              </template>
            </ChatComposer>
          </template>
        </ChatThread>
      </div>

      <ChatImageLightbox :image="lightboxImage" @close="closeImage" />

      <ChatContextRail
        v-if="showContextRail && view !== undefined"
        :view="view"
        :capabilities="scope.capabilities"
        :session-id="routeState.session.value"
        :snapshot="contextStore.snapshot"
        :todos="contextStore.todos"
        :todos-truncated="contextStore.todosTruncated"
        :previews="previewsView"
        :saved-permissions="promptsStore.savedPermissions"
        :policy-warnings="chatUi.policyWarnings"
        :compact-busy="compactBusy"
        :compact-error="compactError"
        :deletion-pending="deletionPending"
        @close="chatUi.setContextOpen(false)"
        @collapse="collapseContext"
        @compact="compactSession"
        @restart="restartAgent"
        @close-preview="closePreview"
        @revoke-saved="revokeSavedPermission"
        @dismiss-policy="chatUi.dismissPolicyWarning"
      />

      <ChatRailResizeHandle rail="sessions" />
      <ChatRailResizeHandle v-if="showContextRail" rail="context" />

      <ChatQueueDialog
        v-if="canTurnQueue"
        :open="chatUi.queueOpen"
        :rows="queueRows"
        :running-id="turn.runningPromptID"
        :failed="turn.stale"
        @close="chatUi.setQueueOpen(false)"
      />
      <ChatScrim :open="chatUi.sessionsOpen" @close="chatUi.setSessionsOpen(false)" />
    </section>
  </div>
</template>
