/**
 * Client-side chat target scope.
 *
 * Managed applications and local OpenCode targets share the chat UI, but every request, storage
 * key, cache key, and stream URL is derived from one scope object so two targets can never share
 * state or accidentally call another target's API namespace.
 */

import {
  type ChatCapabilities,
  type ChatTargetDescriptor,
  supports,
} from "../../src/shared/chat-contract.js";

export type ChatTargetKind = "app" | "local";

export interface ChatTargetScope {
  /** Workspace/view identity: `app:project` for managed apps, `local:<target>` for local targets. */
  readonly key: string;
  /** Storage namespace preserving the historical `project:app` managed key. */
  readonly storageKey: string;
  readonly kind: ChatTargetKind;
  /** App key for managed apps, local target id for local targets. */
  readonly id: string;
  readonly apiBase: string;
  readonly query: string;
  readonly capabilities: ChatCapabilities;
  readonly label: string;
  readonly online: boolean;
  readonly harness: ChatTargetDescriptor["harness"] | null;
  readonly target: ChatTargetDescriptor | null;
  readonly app: string;
  readonly project: string;
}

const ALL_CAPABILITY_IDS = [
  "sessions.list",
  "sessions.create",
  "sessions.delete",
  "sessions.tree",
  "sessions.status",
  "messages.read",
  "messages.send",
  "messages.pagination",
  "events.stream",
  "turn.snapshot",
  "turn.abort",
  "turn.queue",
  "parts.reasoning",
  "parts.tools",
  "parts.diffs",
  "parts.files",
  "parts.plan",
  "attachments.upload",
  "interactions.questions",
  "interactions.permissions",
  "interactions.savedPermissions",
  "commands.list",
  "commands.run",
  "context.usage",
  "context.compaction",
  "context.todo",
  "target.processLifecycle",
  "target.image",
  "target.previews",
  "target.sshApprovals",
  "target.handoffs",
  "target.notices",
  "target.ide",
  "target.settings",
  "target.terminal",
  "target.master",
] as const;

const MANAGED_APP_CAPABILITIES: ChatCapabilities = Object.freeze(
  Object.fromEntries(ALL_CAPABILITY_IDS.map((id) => [id, true])),
);

const EMPTY_CAPABILITIES: ChatCapabilities = Object.freeze({});

function encoded(value: string): string {
  return encodeURIComponent(value);
}

export function managedChatScope(input: {
  readonly app: string;
  readonly project: string;
}): ChatTargetScope {
  const app = input.app.trim();
  const project = input.project.trim();
  return {
    key: `${app}:${project}`,
    storageKey: `${project}:${app}`,
    kind: "app",
    id: app,
    apiBase: app.length === 0 ? "" : `/api/apps/${encoded(app)}`,
    query: project.length === 0 ? "" : `?project=${encoded(project)}`,
    capabilities: MANAGED_APP_CAPABILITIES,
    label: app,
    online: true,
    harness: null,
    target: null,
    app,
    project,
  };
}

export function localChatScope(
  target: ChatTargetDescriptor | null,
  fallbackId = "",
): ChatTargetScope {
  const id = (target?.id ?? fallbackId).trim();
  const key = `local:${id}`;
  return {
    key,
    storageKey: key,
    kind: "local",
    id,
    apiBase: id.length === 0 ? "" : `/api/local/targets/${encoded(id)}`,
    query: "",
    capabilities: target?.capabilities ?? EMPTY_CAPABILITIES,
    label: target?.label ?? "",
    online: target?.online === true,
    harness: target?.harness ?? null,
    target,
    app: "",
    project: "",
  };
}

export function chatScopeSupports(
  scope: ChatTargetScope,
  id: Parameters<typeof supports>[1],
): boolean {
  return supports(scope.capabilities, id);
}

export function queryWithScope(path: string, scope: ChatTargetScope): string {
  if (scope.query.length === 0) return path;
  const query = scope.query.replace(/^\?/, "");
  return `${path}${path.includes("?") ? "&" : "?"}${query}`;
}

/** Scope-aware Vue Query key that preserves the historical managed-app key layout. */
export function chatScopeQueryKey(
  base: string,
  scope: ChatTargetScope,
): readonly [string, ...string[]] {
  if (scope.kind === "local") {
    return [base, "local", scope.id];
  }
  return [base, scope.project, scope.id];
}
