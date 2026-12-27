import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import type { ChatCapabilities, ChatTargetDescriptor } from "../../src/shared/chat-contract.js";
import { routeKey } from "../../src/shared/routes.js";
import type { BootPayload, ChromeData } from "../../ui/boot.js";
import type { TurnSnapshot } from "../../ui/chat/turn-state.js";
import type { ChatResponse, LocalTargetGroupView } from "../../ui/chat/types.js";
import ChatPage from "../../ui/pages/ChatPage.vue";
import { FakeEventSource } from "./chat-support.js";

export const LOCAL_CAPABILITIES: ChatCapabilities = {
  "sessions.list": true,
  "sessions.create": true,
  "sessions.delete": false,
  "sessions.tree": true,
  "sessions.status": true,
  "messages.read": true,
  "messages.send": true,
  "messages.pagination": true,
  "events.stream": true,
  "turn.snapshot": true,
  "turn.abort": true,
  "turn.queue": true,
  "parts.reasoning": true,
  "parts.tools": true,
  "parts.diffs": true,
  "parts.files": true,
  "parts.plan": false,
  "attachments.upload": false,
  "interactions.questions": true,
  "interactions.permissions": true,
  "interactions.savedPermissions": false,
  "commands.list": false,
  "commands.run": false,
  "context.usage": false,
  "context.compaction": false,
  "context.todo": false,
  "target.processLifecycle": false,
  "target.image": false,
  "target.previews": false,
  "target.sshApprovals": false,
  "target.handoffs": false,
  "target.notices": false,
  "target.ide": false,
  "target.settings": false,
  "target.terminal": false,
  "target.master": false,
};

export const LOCAL_MESSAGES = [
  {
    info: {
      id: "msg_user",
      sessionID: "s1",
      role: "user",
      time: { created: 1_760_000_001_000 },
    },
    parts: [
      {
        id: "prt_user",
        sessionID: "s1",
        messageID: "msg_user",
        type: "text",
        text: "Local user message.",
      },
    ],
  },
  {
    info: {
      id: "msg_assistant",
      sessionID: "s1",
      role: "assistant",
      parentID: "msg_user",
      finish: "stop",
      time: { created: 1_760_000_002_000, completed: 1_760_000_003_000 },
    },
    parts: [
      {
        id: "prt_assistant",
        sessionID: "s1",
        messageID: "msg_assistant",
        type: "text",
        text: "Local assistant reply.",
      },
    ],
  },
];

export function localTarget(
  overrides: Partial<ChatTargetDescriptor> & Pick<ChatTargetDescriptor, "id"> = { id: "lt_a" },
): ChatTargetDescriptor {
  return {
    id: "lt_a",
    kind: "local",
    harness: { id: "opencode", version: "1.19.3" },
    label: "alpha",
    machine: "laptop",
    project: { id: "prj_1", name: "alpha", directory: "/work/alpha" },
    contractVersion: 1,
    capabilities: LOCAL_CAPABILITIES,
    online: true,
    connectedAt: "2026-12-27T10:00:00.000Z",
    lastSeenAt: "2026-12-27T10:00:00.000Z",
    ...overrides,
  };
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function targetGroups(
  targets: readonly ChatTargetDescriptor[],
  selectedId: string | undefined,
): LocalTargetGroupView[] {
  const groups = new Map<
    string,
    LocalTargetGroupView["targets"] extends readonly (infer T)[] ? T[] : never
  >();
  for (const target of targets) {
    let entries = groups.get(target.machine);
    if (entries === undefined) {
      entries = [];
      groups.set(target.machine, entries);
    }
    entries.push({
      id: target.id,
      value: target.id,
      label: target.label,
      machine: target.machine,
      ...(target.project?.name === undefined ? {} : { projectName: target.project.name }),
      online: target.online,
      selected: target.id === selectedId,
      harness: target.harness,
    });
  }
  return [...groups.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([machine, entries]) => ({
      machine,
      targets: [...entries].sort(
        (left, right) => compare(left.label, right.label) || compare(left.id, right.id),
      ),
    }));
}

function sortedTargets(targets: readonly ChatTargetDescriptor[]): ChatTargetDescriptor[] {
  return [...targets].sort(
    (left, right) =>
      compare(left.machine, right.machine) ||
      compare(left.label, right.label) ||
      compare(left.id, right.id),
  );
}

export function localChrome(title: string, breadcrumb: ChromeData["breadcrumb"]): ChromeData {
  return {
    title,
    active: "local",
    breadcrumb,
    projects: [],
    masterHref: "/chat?app=master&project=hanse-master",
    pendingCount: 0,
    sshPendingCount: 0,
  };
}

export function localPropsResponse(
  targets: readonly ChatTargetDescriptor[],
  requestedId?: string,
): ChatResponse | undefined {
  const sorted = sortedTargets(targets);
  let target: ChatTargetDescriptor | null;
  if (requestedId !== undefined && requestedId.length > 0) {
    target = sorted.find((candidate) => candidate.id === requestedId) ?? null;
    if (target === null) return undefined;
  } else {
    target = sorted.find((candidate) => candidate.online) ?? sorted[0] ?? null;
  }
  const targetOptions = targetGroups(sorted, target?.id);
  const breadcrumb = target
    ? [{ label: "Local", href: "/local" }, { label: target.label }]
    : [{ label: "Local" }];
  const title = target ? `Local chat · ${target.label}` : "Local chat";
  const chrome = localChrome(title, breadcrumb);
  return {
    app: {
      id: "",
      projectId: "",
      projectName: "",
      appKey: "",
      href: "",
      folder: "",
      master: false,
    },
    links: { app: "", ide: "", settings: "", skills: "", terminal: "", handoffs: "" },
    runtime: {
      state: "stopped",
      runtimeUrl: "",
      process: {
        state: "stopped",
        phase: null,
        attemptId: null,
        startedAt: null,
        updatedAt: null,
        error: null,
        lastEventId: 0,
      },
    },
    appOptions: [],
    pendingRestart: false,
    handoffs: [],
    previews: [],
    deleting: { app: false, project: false, pending: false },
    breadcrumb,
    title,
    topbar: {
      ideHref: "",
      needsInputCount: 0,
      policyVisible: false,
      contextToggle: false,
    },
    chrome,
    local: true,
    target,
    targets: sorted,
    targetOptions,
    targetGroups: targetOptions,
  };
}

export const LOCAL_TARGETS: readonly ChatTargetDescriptor[] = [
  localTarget({ id: "lt_a", label: "alpha", machine: "laptop" }),
  localTarget({
    id: "lt_b",
    label: "beta",
    machine: "desktop",
    project: { id: "prj_2", name: "beta", directory: "/work/beta" },
    harness: { id: "opencode", version: "1.18.35" },
  }),
];

export interface LocalFixture {
  readonly targets?: readonly ChatTargetDescriptor[];
  readonly sessions?: Readonly<Record<string, readonly unknown[]>>;
  readonly messages?: Readonly<Record<string, readonly unknown[]>>;
  readonly olderMessages?: readonly unknown[];
  readonly nextCursor?: string | null;
  readonly drafts?: Readonly<Record<string, string>>;
  readonly questions?: readonly unknown[];
  readonly permissions?: readonly unknown[];
  readonly turn?: Partial<TurnSnapshot>;
  readonly turnBySession?: Readonly<Record<string, Partial<TurnSnapshot>>>;
  readonly online?: boolean;
  readonly createSessionID?: string;
  readonly sentMessageID?: string;
  readonly deleteIfEmptyBody?: unknown;
  readonly custom?: (request: {
    readonly method: string;
    readonly url: string;
    readonly body: string | undefined;
  }) => { readonly status: number; readonly body: unknown } | undefined;
}

export function defaultLocalTurn(sessionID: string): TurnSnapshot {
  return {
    sessionID,
    status: { type: "idle" },
    turnContinues: false,
    runningPromptID: null,
    activePromptID: null,
    queuedPromptIDs: [],
    queuedTruncated: false,
    settling: false,
    revision: "rev-idle",
  };
}

export interface InstalledLocalFetch {
  readonly requests: Array<{
    method: string;
    url: string;
    body?: string;
    keepalive?: boolean;
    headers: Record<string, string>;
  }>;
  readonly setOnline: (targetId: string, online: boolean) => void;
  readonly setTargets: (targets: readonly ChatTargetDescriptor[]) => void;
  readonly targets: () => readonly ChatTargetDescriptor[];
  readonly drafts: Map<string, string>;
}

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (headers === undefined) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...headers };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function installLocalFetch(fixture: LocalFixture = {}): InstalledLocalFetch {
  FakeEventSource.instances = [];
  const baseTargets = fixture.targets ?? LOCAL_TARGETS;
  let targets: ChatTargetDescriptor[] = baseTargets.map((target) => ({
    ...target,
    online: fixture.online === undefined ? target.online : fixture.online,
  }));
  const requests: InstalledLocalFetch["requests"] = [];
  const sessionsByTarget = new Map<string, Array<Record<string, unknown>>>(
    Object.entries(
      fixture.sessions ?? {
        lt_a: [{ id: "s1", title: "Session one" }],
        lt_b: [{ id: "s1", title: "Beta session" }],
      },
    ).map(([targetId, list]) => [targetId, list.map((item) => ({ ...(item as object) }))]),
  );
  const drafts = new Map<string, string>(
    Object.entries(fixture.drafts ?? { s1: "" }).map(([session, text]) => [
      `${targets[0]?.id ?? "lt_a"}:${session}`,
      text,
    ]),
  );
  const draftKey = (targetId: string, sessionID: string): string => `${targetId}:${sessionID}`;
  const findTarget = (id: string): ChatTargetDescriptor | undefined =>
    targets.find((target) => target.id === id);

  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    requests.push({
      method,
      url,
      ...(bodyText === undefined ? {} : { body: bodyText }),
      ...(init?.keepalive === true ? { keepalive: true } : {}),
      headers: headerRecord(init?.headers),
    });
    const custom = fixture.custom?.({ method, url, body: bodyText });
    if (custom !== undefined) {
      return json(custom.status, custom.body);
    }
    if (url === "/api/ui/local" || url.startsWith("/api/ui/local?")) {
      const parsed = new URL(url, "http://localhost");
      const requested = parsed.searchParams.get("target") ?? undefined;
      const props = localPropsResponse(targets, requested);
      return props === undefined ? json(404, { error: "not found" }) : json(200, props);
    }
    const targetMatch = /^\/api\/local\/targets\/([^/?]+)(.*)$/.exec(url);
    if (targetMatch === null) {
      return json(404, { error: `no local fixture for ${url}` });
    }
    const targetId = decode(targetMatch[1] ?? "");
    const rest = (targetMatch[2] ?? "").split("?")[0] ?? "";
    const target = findTarget(targetId);
    if (target === undefined)
      return json(404, { error: "target not found", code: "target_not_found" });
    if (!target.online) {
      return json(503, { error: "local target is offline", code: "target_offline" });
    }
    const parsedUrl = new URL(url, "http://localhost");
    if (rest === "/sessions") {
      if (method === "POST") {
        const parsed = bodyText === undefined ? {} : JSON.parse(bodyText);
        const created = {
          id: fixture.createSessionID ?? "s_new",
          title: typeof parsed.title === "string" ? parsed.title : "New session",
          time: { created: 1_760_000_010_000, updated: 1_760_000_010_000 },
        };
        const list = sessionsByTarget.get(targetId) ?? [];
        sessionsByTarget.set(targetId, [...list, created]);
        return json(200, created);
      }
      return json(200, { sessions: sessionsByTarget.get(targetId) ?? [{ id: "s1" }] });
    }
    if (rest === "/prompts" && method === "GET") {
      return json(200, {
        questions: fixture.questions ?? [],
        permissions: fixture.permissions ?? [],
        truncated: false,
      });
    }
    const sessionMatch = /^\/sessions\/([^/]+)(\/.*)$/.exec(rest);
    if (sessionMatch === null) {
      return json(404, { error: `no local fixture for ${url}` });
    }
    const sessionID = decode(sessionMatch[1] ?? "");
    const suffix = sessionMatch[2] ?? "";
    if (suffix === "/messages" && method === "GET") {
      const before = parsedUrl.searchParams.get("before");
      if (before !== null) {
        return json(200, {
          messages: fixture.olderMessages ?? [],
          nextCursor: fixture.nextCursor ?? null,
        });
      }
      const messages = fixture.messages?.[sessionID] ?? (sessionID === "s1" ? LOCAL_MESSAGES : []);
      return json(200, { messages, nextCursor: fixture.nextCursor ?? null });
    }
    if (suffix === "/messages" && method === "POST") {
      const messageID = fixture.sentMessageID ?? "msg_sent_1";
      return json(202, {
        accepted: true,
        messageID,
        userMessageID: messageID,
        sessionID,
      });
    }
    if (suffix === "/turn" && method === "GET") {
      return json(200, {
        ...defaultLocalTurn(sessionID),
        ...(fixture.turn ?? {}),
        ...(fixture.turnBySession?.[sessionID] ?? {}),
        sessionID,
      });
    }
    if (suffix === "/abort" && method === "POST") {
      return json(200, { aborted: true });
    }
    if (suffix === "/draft") {
      const key = draftKey(targetId, sessionID);
      if (method === "PUT") {
        const parsed = bodyText === undefined ? {} : (JSON.parse(bodyText) as { text?: unknown });
        const text = typeof parsed.text === "string" ? parsed.text : "";
        if (text.length === 0) drafts.delete(key);
        else drafts.set(key, text);
        return json(200, { text, updatedAt: "2026-12-27T00:00:00.000Z" });
      }
      return json(200, {
        text: drafts.get(key) ?? "",
        attachments: [],
        pendingSends: [],
        quota: { percent: 0 },
        updatedAt: null,
      });
    }
    if (suffix === "/delete-if-empty" && method === "POST") {
      return json(200, fixture.deleteIfEmptyBody ?? { deleted: false });
    }
    if (suffix === "/touch" && method === "POST") {
      return json(200, { ok: true });
    }
    const promptReply = /^\/(questions|permissions)\/([^/]+)\/(reply|reject)$/.exec(suffix);
    if (promptReply !== null && method === "POST") {
      return json(200, { ok: true });
    }
    return json(404, { error: `no local fixture for ${url}` });
  });
  vi.stubGlobal("fetch", mock);
  (window as unknown as { EventSource: typeof FakeEventSource }).EventSource = FakeEventSource;
  return {
    requests,
    setOnline(targetId, online) {
      targets = targets.map((target) => (target.id === targetId ? { ...target, online } : target));
    },
    setTargets(next) {
      targets = [...next];
    },
    targets: () => targets,
    drafts,
  };
}

export function localChatEventSource(): FakeEventSource | undefined {
  return FakeEventSource.instances.find((instance) => instance.url.includes("/events"));
}

export function localBoot(
  targets: readonly ChatTargetDescriptor[],
  targetId?: string,
): BootPayload {
  const props = localPropsResponse(targets, targetId) ?? localPropsResponse([], undefined);
  if (props === undefined) throw new Error("local props unavailable");
  const breadcrumb = props.breadcrumb;
  const chrome = localChrome(props.title, breadcrumb);
  return {
    route: { id: "local", params: {} },
    props,
    chrome,
    routeKey: routeKey("local", {}, targetId === undefined ? {} : { target: targetId }),
    topbar: props.topbar ?? { ideHref: "", contextToggle: false },
  };
}

export async function mountLocalChat(
  path = "/local?target=lt_a&session=s1",
  fixture: LocalFixture = {},
  options: { readonly queryClient?: QueryClient } = {},
) {
  document.body.innerHTML =
    '<meta name="viewport" content="width=device-width, initial-scale=1" /><main id="main" class="page" tabindex="-1"></main>';
  const fetchState = installLocalFetch(fixture);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/local",
        name: "local",
        component: ChatPage,
        meta: { workspace: "chat" },
      },
      { path: "/projects", name: "projects", component: { template: "<div />" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  const selected =
    typeof router.currentRoute.value.query.target === "string"
      ? router.currentRoute.value.query.target
      : undefined;
  const boot = localBoot(fetchState.targets(), selected);
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pinia = createPinia();
  const wrapper = mount(ChatPage, {
    props: { boot },
    attachTo: document.getElementById("main") ?? document.body,
    global: { plugins: [pinia, [VueQueryPlugin, { queryClient }], router] },
  });
  await flushPromises();
  return { wrapper, router, fetchState, queryClient, pinia, boot };
}
