/**
 * Page props for the local target workspace.
 *
 * Mirrors the `ChatProps` delivery shape so the existing chat UI can be reused, adds the selected
 * local target descriptor and machine-grouped target selector options, and fills the app-only
 * fields with safe empty values. No secret (plugin token, password, provider key) is exposed.
 */

import { t as serverT } from "../../i18n/server.js";
import type { PreviewView } from "../../preview/types.js";
import type { ChatTargetDescriptor } from "../../shared/chat-contract.js";
import type { UiLocale } from "../../shared/i18n/locale.js";
import type { ProcessDetail } from "../dashboard.js";
import type { Crumb } from "../ui.js";
import type {
  ChatAppGroupProps,
  ChatAppIdentityProps,
  ChatDeletingProps,
  ChatHandoffProps,
  ChatLinksProps,
  ChatProps,
  ChatRuntimeProps,
  ChatTopbarProps,
} from "./chat.js";

export interface LocalTargetOptionProps {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly machine: string;
  readonly projectName?: string;
  readonly online: boolean;
  readonly selected: boolean;
  readonly harness: ChatTargetDescriptor["harness"];
}

export interface LocalTargetGroupProps {
  readonly machine: string;
  readonly targets: readonly LocalTargetOptionProps[];
}

export interface LocalChatProps extends ChatProps {
  readonly local: true;
  readonly target: ChatTargetDescriptor | null;
  readonly targets: readonly ChatTargetDescriptor[];
  readonly targetOptions: readonly LocalTargetGroupProps[];
  /** Alias for selector consumers that use grouped target options. */
  readonly targetGroups: readonly LocalTargetGroupProps[];
}

export interface BuildLocalPropsInput {
  readonly targets: readonly ChatTargetDescriptor[];
  readonly targetId?: string;
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
}

const EMPTY_APP: ChatAppIdentityProps = {
  id: "",
  projectId: "",
  projectName: "",
  appKey: "",
  href: "",
  folder: "",
  master: false,
};

const EMPTY_LINKS: ChatLinksProps = {
  app: "",
  ide: "",
  settings: "",
  skills: "",
  terminal: "",
  handoffs: "",
};

const EMPTY_PROCESS: ProcessDetail = {
  state: "stopped",
  phase: null,
  attemptId: null,
  startedAt: null,
  updatedAt: null,
  error: null,
  lastEventId: 0,
};

const EMPTY_RUNTIME: ChatRuntimeProps = {
  state: "stopped",
  runtimeUrl: "",
  process: EMPTY_PROCESS,
};

const EMPTY_DELETING: ChatDeletingProps = {
  app: false,
  project: false,
  pending: false,
};

const EMPTY_APP_OPTIONS: readonly ChatAppGroupProps[] = [];
const EMPTY_HANDOFFS: readonly ChatHandoffProps[] = [];
const EMPTY_PREVIEWS: readonly PreviewView[] = [];
const EMPTY_TOPBAR: ChatTopbarProps = {
  ideHref: "",
  needsInputCount: 0,
  policyVisible: false,
  contextToggle: false,
};

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortedTargets(targets: readonly ChatTargetDescriptor[]): ChatTargetDescriptor[] {
  return [...targets].sort(
    (left, right) =>
      compareStrings(left.machine, right.machine) ||
      compareStrings(left.label, right.label) ||
      compareStrings(left.id, right.id),
  );
}

function targetGroups(
  targets: readonly ChatTargetDescriptor[],
  selectedId: string | undefined,
): LocalTargetGroupProps[] {
  const groups = new Map<string, LocalTargetOptionProps[]>();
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
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([machine, entries]) => ({
      machine,
      targets: [...entries].sort(
        (left, right) =>
          compareStrings(left.label, right.label) || compareStrings(left.id, right.id),
      ),
    }));
}

export function buildLocalProps(input: BuildLocalPropsInput): LocalChatProps | undefined {
  const targets = sortedTargets(input.targets);
  const requested = input.targetId?.trim();
  let target: ChatTargetDescriptor | null;
  if (requested === undefined || requested.length === 0) {
    target = targets.find((candidate) => candidate.online) ?? targets[0] ?? null;
  } else {
    const found = targets.find((candidate) => candidate.id === requested);
    if (found === undefined) return undefined;
    target = found;
  }
  const locale = input.locale ?? "en";
  const fallbackLocale = input.fallbackLocale ?? "en";
  const tr = (key: string, params?: Readonly<Record<string, unknown>>): string =>
    serverT(locale, key, params, undefined, fallbackLocale);
  const breadcrumb: Crumb[] =
    target === null
      ? [{ label: tr("route.local.label") }]
      : [{ label: tr("route.local.label"), href: "/local" }, { label: target.label }];
  const targetOptions = targetGroups(targets, target?.id);
  return {
    app: EMPTY_APP,
    links: EMPTY_LINKS,
    runtime: EMPTY_RUNTIME,
    appOptions: EMPTY_APP_OPTIONS,
    pendingRestart: false,
    handoffs: EMPTY_HANDOFFS,
    previews: EMPTY_PREVIEWS,
    deleting: EMPTY_DELETING,
    breadcrumb,
    title:
      target === null ? tr("route.local.title") : tr("chat.local.title", { target: target.label }),
    topbar: EMPTY_TOPBAR,
    local: true,
    target,
    targets,
    targetOptions,
    targetGroups: targetOptions,
  };
}
