/**
 * Client mirror of the git JSON contract in `src/git/service.ts` plus the pure presentation rules
 * ported from `assets/git.js`.
 *
 * Nothing here imports server code: the status endpoint is the only source of the full repository
 * state (files, branches, remotes, identity), while `/api/ui/apps/:app` carries a read-only summary.
 */

import type { AppGitSummaryProps } from "./app-types.js";
import { translate } from "./i18n/index.js";

export type GitRepoState = "ok" | "not_git" | "not_root" | "missing";
export type GitFileGroup = "staged" | "unstaged" | "untracked" | "conflicted";
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";

export interface GitFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly code: string;
  readonly group: GitFileGroup;
}

export interface GitBranchState {
  readonly name: string | null;
  readonly detached: boolean;
  readonly head: string | null;
}

export interface GitUpstreamState {
  readonly name: string;
  readonly ahead: number;
  readonly behind: number;
}

export interface GitRemoteState {
  readonly name: string;
  readonly url: string;
}

export interface GitLastCommitState {
  readonly hash: string;
  readonly shortHash: string;
  readonly subject: string;
  readonly author: string;
  readonly committedAt: string;
}

export interface GitIdentityState {
  readonly configured: boolean;
}

export interface GitStatus {
  readonly state: GitRepoState;
  readonly root?: string;
  readonly message?: string;
  readonly branch?: GitBranchState;
  readonly upstream?: GitUpstreamState | null;
  readonly clean?: boolean;
  readonly files?: readonly GitFile[];
  readonly branches?: readonly string[];
  readonly remotes?: readonly GitRemoteState[];
  readonly lastCommit?: GitLastCommitState | null;
  readonly operation?: GitOperation | null;
  readonly conflicted?: boolean;
  readonly identity?: GitIdentityState;
}

export interface GitCommitInfo {
  readonly hash: string;
  readonly shortHash: string;
  readonly subject: string;
}

export interface GitActionResult {
  readonly status: GitStatus | null;
  readonly message: string;
  readonly warning?: string;
  readonly commit?: GitCommitInfo;
}

export interface GitStatusResponse {
  readonly status: GitStatus;
}

export type GitMutation = "fetch" | "update" | "push" | "commit" | "switch";

export interface GitControlRules {
  readonly detached: boolean;
  readonly unborn: boolean;
  readonly upstream: GitUpstreamState | null;
  readonly hasOrigin: boolean;
  readonly noRemote: boolean;
  readonly conflicts: boolean;
  readonly operation: boolean;
  readonly identity: boolean;
  readonly commitReason: string | null;
  readonly fetch: boolean;
  readonly update: boolean;
  readonly push: boolean;
  readonly switch: boolean;
  readonly commit: boolean;
}

export const GIT_FILE_GROUPS: readonly GitFileGroup[] = [
  "staged",
  "unstaged",
  "untracked",
  "conflicted",
];

export const GIT_GROUP_LABEL: Record<GitFileGroup, string> = {
  get staged() {
    return translate("app.git.groups.staged");
  },
  get unstaged() {
    return translate("app.git.groups.unstaged");
  },
  get untracked() {
    return translate("app.git.groups.untracked");
  },
  get conflicted() {
    return translate("app.git.groups.conflicted");
  },
};

/** Mirror of `appGitSummary` in `src/http/props/app.ts`. */
export function summaryFromStatus(status: GitStatus): AppGitSummaryProps {
  const files = status.files ?? [];
  const counts = {
    staged: files.filter((file) => file.group === "staged").length,
    unstaged: files.filter((file) => file.group === "unstaged").length,
    untracked: files.filter((file) => file.group === "untracked").length,
    conflicted: files.filter((file) => file.group === "conflicted").length,
  };
  const clean = status.clean ?? files.length === 0;
  const branch = status.branch ?? null;
  const upstream = status.upstream ?? null;
  return {
    loaded: true,
    state: status.state,
    message: status.message ?? null,
    branch,
    detached: branch?.detached === true,
    dirty: !clean,
    clean,
    conflicted: status.conflicted === true || counts.conflicted > 0,
    upstream,
    ahead: upstream?.ahead ?? 0,
    behind: upstream?.behind ?? 0,
    operation: status.operation ?? null,
    counts,
    lastCommit: status.lastCommit ?? null,
  };
}

/** Port of `controlState` from `assets/git.js`. Every `true` flag disables that control. */
export function gitControlRules(status: GitStatus | null): GitControlRules {
  if (status === null || status.state !== "ok") {
    return {
      detached: false,
      unborn: false,
      upstream: null,
      hasOrigin: false,
      noRemote: true,
      conflicts: false,
      operation: false,
      identity: false,
      commitReason: null,
      fetch: true,
      update: true,
      push: true,
      switch: true,
      commit: true,
    };
  }

  const branch = status.branch ?? { name: null, detached: false, head: null };
  const detached = branch.detached === true;
  const unborn = !detached && (branch.head === null || branch.head === undefined);
  const upstream =
    status.upstream !== null && typeof status.upstream?.name === "string" ? status.upstream : null;
  const remotes = status.remotes ?? [];
  const hasOrigin = remotes.some((remote) => remote.name === "origin");
  const noRemote = remotes.length === 0;
  const conflicts = status.conflicted === true;
  const operation = typeof status.operation === "string" && status.operation.length > 0;
  const identity = status.identity?.configured === true;
  const commitReason = conflicts
    ? translate("app.git.commitReasons.conflicts")
    : operation
      ? translate("app.git.commitReasons.operation", { operation: status.operation ?? "git" })
      : detached
        ? translate("app.git.commitReasons.detached")
        : !identity
          ? translate("app.git.commitReasons.identity")
          : null;
  return {
    detached,
    unborn,
    upstream,
    hasOrigin,
    noRemote,
    conflicts,
    operation,
    identity,
    commitReason,
    fetch: noRemote,
    update: detached || noRemote || unborn || upstream === null || conflicts || operation,
    push: detached || noRemote || unborn || (upstream === null && !hasOrigin),
    switch: conflicts || operation,
    commit: commitReason !== null,
  };
}

/** Port of `actionsHint`; the disabled-action reason shown under the action row. */
export function actionsHint(status: GitStatus, rules: GitControlRules): string {
  if (rules.noRemote) {
    return translate("app.git.hints.noRemotes");
  }
  if (rules.detached) {
    return translate("app.git.commitReasons.detached");
  }
  if (rules.conflicts) {
    return translate("app.git.commitReasons.conflicts");
  }
  if (rules.operation) {
    return translate("app.git.hints.operation");
  }
  if (rules.unborn) {
    return translate("app.git.hints.unborn");
  }
  if (rules.upstream === null && rules.hasOrigin) {
    const branch = status.branch?.name ?? translate("app.git.labels.theBranch");
    return translate("app.git.hints.pushSetsUpstream", { branch });
  }
  if (rules.upstream === null) {
    return translate("app.git.hints.noUpstream");
  }
  return translate("app.git.hints.default");
}

export function pushLabel(rules: GitControlRules): string {
  return !rules.unborn && rules.upstream === null && rules.hasOrigin
    ? translate("app.git.actions.pushSetUpstream")
    : translate("app.git.actions.push");
}

export function gitActionPath(action: GitMutation): string {
  return action === "switch" ? "branches/switch" : action;
}

/** Port of `fallbackMessage`: used when the server response has no `message`. */
export function fallbackGitMessage(
  action: GitMutation,
  data: GitActionResult,
  body: Readonly<Record<string, string>>,
  previous: GitStatus | null,
): string {
  const next = data.status ?? previous;
  if (action === "fetch") {
    return translate("app.git.messages.fetched");
  }
  if (action === "update") {
    const head = next?.branch?.head ?? "";
    return head.length >= 7
      ? translate("app.git.messages.updatedHash", { hash: head.slice(0, 7) })
      : translate("app.git.messages.updated");
  }
  if (action === "push") {
    const upstream =
      next?.upstream?.name ?? next?.branch?.name ?? translate("app.git.labels.theRemote");
    return translate("app.git.messages.pushed", { upstream });
  }
  if (action === "commit") {
    const hash = data.commit?.shortHash ?? next?.lastCommit?.shortHash ?? "";
    return hash.length > 0
      ? translate("app.git.messages.committedHash", { hash })
      : translate("app.git.messages.committed");
  }
  if (action === "switch") {
    return translate("app.git.messages.switched", {
      branch: body.branch ?? translate("app.git.labels.theBranch"),
    });
  }
  return translate("app.git.messages.actionCompleted");
}

export interface GitErrorDetail {
  readonly title: string;
  readonly message: string;
}

/** Port of `describeError`: maps a coordinator code to the legacy title/message pair. */
export function gitErrorDetail(
  code: string | undefined,
  server: string,
  action: GitMutation,
): GitErrorDetail {
  const codes: readonly string[] = [
    "busy",
    "git_locked",
    "no_upstream",
    "detached",
    "conflicts",
    "operation_in_progress",
    "nothing_to_commit",
    "branch_not_found",
    "diverged",
    "worktree_dirty",
    "push_rejected",
    "timeout",
    "output_too_large",
    "outside_workspace",
    "network",
    "runner_outdated",
  ];
  if (code !== undefined && codes.includes(code)) {
    return {
      title: translate(`app.git.errors.${code}.title`),
      message: translate(`app.git.errors.${code}.message`),
    };
  }
  if (code === "auth_failed") {
    return {
      title: translate("app.git.errors.auth_failed.title"),
      message: server.length > 0 ? server : translate("app.git.errors.auth_failed.message"),
    };
  }
  if (code === "invalid_input") {
    return {
      title: translate("app.git.errors.invalid_input.title"),
      message: server.length > 0 ? server : translate("app.git.errors.invalid_input.message"),
    };
  }
  const title =
    action === "commit"
      ? translate("app.git.errors.commitFailedTitle")
      : action === "switch"
        ? translate("app.git.errors.switchFailedTitle")
        : translate("app.git.errors.actionFailedTitle");
  return {
    title,
    message: server.length > 0 ? server : translate("app.git.errors.actionFailedMessage"),
  };
}

/** Port of the repository-body empty states for non-`ok` statuses. */
export interface GitRepoEmptyState {
  readonly icon: string;
  readonly title: string;
  readonly body: string;
  readonly detail: string | null;
  readonly action: "ide" | "project" | null;
}

export function gitRepoEmptyState(status: GitStatus): GitRepoEmptyState | null {
  if (status.state === "not_git") {
    return {
      icon: "branch",
      title: translate("app.git.empty.notGit.title"),
      body: translate("app.git.empty.notGit.body"),
      detail: null,
      action: "ide",
    };
  }
  if (status.state === "not_root") {
    return {
      icon: "folder",
      title: translate("app.git.empty.notRoot.title"),
      body: translate("app.git.empty.notRoot.body"),
      detail: typeof status.root === "string" ? status.root : null,
      action: "ide",
    };
  }
  if (status.state === "missing") {
    return {
      icon: "folder",
      title: translate("app.git.empty.missing.title"),
      body: translate("app.git.empty.missing.body"),
      detail: null,
      action: "project",
    };
  }
  return status.message !== undefined && status.message.length > 0
    ? {
        icon: "alert-triangle",
        title: translate("app.git.empty.unavailable.title"),
        body: status.message,
        detail: null,
        action: null,
      }
    : null;
}

/** Port of `changeLabel` for the screen-reader file status text. */
export function changeCodeLabel(code: string | undefined): string {
  const value = typeof code === "string" ? code.toUpperCase() : "";
  if (value === "M") return translate("app.git.changeCodes.modified");
  if (value === "A") return translate("app.git.changeCodes.added");
  if (value === "D") return translate("app.git.changeCodes.deleted");
  if (value === "R") return translate("app.git.changeCodes.renamed");
  if (value === "C") return translate("app.git.changeCodes.copied");
  if (value === "T") return translate("app.git.changeCodes.typeChanged");
  if (value === "UU") return translate("app.git.changeCodes.unmerged");
  if (value === "AA") return translate("app.git.changeCodes.bothAdded");
  if (value === "DD") return translate("app.git.changeCodes.bothDeleted");
  if (value.includes("U")) return translate("app.git.changeCodes.unmerged");
  if (value === "U") return translate("app.git.changeCodes.unmerged");
  if (value === "?") return translate("app.git.changeCodes.untracked");
  return translate("app.git.changeCodes.changed");
}
