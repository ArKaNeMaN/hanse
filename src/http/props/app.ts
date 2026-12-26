/**
 * Page props for application detail (`/projects/:id/apps/:app`).
 *
 * `buildAppProps` is the single assembly used by the legacy `renderApplication` and by
 * `GET /api/ui/apps/:app`, so the two renderers cannot drift. It reads application identity,
 * runtime/settings state, image read state, the git read summary, and the app-scoped SSH summary
 * from the same `SiteModel` and service objects the legacy page uses.
 *
 * The image rail and SSH panel are read-only here. No private keys, git credentials, provider
 * keys, MCP tokens, or runtime passwords are read: SSH grants/approvals/audit expose only the
 * metadata the app page and the SSH console display, never key material.
 */

import type { GitOperation, GitRepoState, GitStatus } from "../../git/service.js";
import { t as serverT } from "../../i18n/server.js";
import { isMasterApp } from "../../master/constants.js";
import type { AppImageBaseKind, AppImageStatus, RegisteredApp } from "../../registry/index.js";
import { normalizeUiLocale, type UiLocale } from "../../shared/i18n/locale.js";
import type {
  SshApprovalStatus,
  SshApprovalView,
  SshAuditEntry,
  SshGrant,
} from "../../ssh/types.js";
import { appDir } from "../apps.js";
import type { ProcessDetail, SiteModel } from "../dashboard.js";
import { type IconName, ideFolderUrl, type RuntimeState } from "../ui.js";
import { readBoundedAppFile } from "./dockerfile.js";

export type AppImageState = "default" | "missing" | "building" | "ready" | "stale" | "error";

export interface AppIdentityProps {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly rootPath: string;
  readonly appKey: string;
  readonly kind: string;
  readonly path: string;
  readonly folder: string;
  readonly href: string;
  readonly master: boolean;
}

export interface AppRuntimeProps {
  readonly state: RuntimeState;
  readonly process: ProcessDetail;
  readonly label: string;
  readonly glyph: IconName;
  /** Value of the status pill `data-state` attribute. */
  readonly tone: string;
  readonly configured: boolean;
  readonly pendingRestart: boolean;
  readonly pendingRestartReasons: readonly string[];
  readonly canRestart: boolean;
}

export type AppSettingsState = "restart_required" | "unavailable" | "saved" | "applied";

export interface AppSettingsProps {
  readonly state: AppSettingsState;
  readonly pending: boolean;
  readonly appliedStateUnknown: boolean;
  readonly runtimeConfigured: boolean;
  readonly label: string;
  readonly glyph: IconName;
  readonly tone: string;
  readonly copy: string;
  readonly href: string;
  readonly actionLabel: string | null;
}

export interface AppImageBaseProps {
  readonly kind: AppImageBaseKind | null;
  readonly kindLabel: string;
  readonly ref: string | null;
  readonly digest: string | null;
}

export interface AppImageRollbackProps {
  readonly available: boolean;
  readonly ref: string | null;
  readonly builtAt: string | null;
  readonly action: string;
  readonly restart: boolean;
}

export interface AppImageHrefsProps {
  readonly app: string;
  readonly build: string;
  readonly rollback: string;
  readonly check: string;
  readonly image: string;
  readonly logs: string;
  readonly history?: string;
  readonly runtime: string;
}

export interface PackageLockSummaryView {
  readonly entries: readonly {
    readonly manager: "npm" | "pip";
    readonly name: string;
    readonly requested: string;
    readonly version: string | null;
    readonly source: "registry" | "git";
    readonly commit?: string;
    readonly subdirectory?: string;
  }[];
  readonly direct: number;
  readonly transitive: number;
}

export interface AppImageLockView {
  readonly digest: string;
  readonly summary: PackageLockSummaryView | null;
}

export interface AppImageArtifactView {
  readonly key: string;
  readonly ref: string;
  readonly sharedBy: number;
  readonly reused: boolean;
}

export interface AppImagePendingLockView {
  readonly digest: string;
  readonly summary: PackageLockSummaryView | null;
  readonly checkedAt: string | null;
}

export interface AppImageStageView {
  readonly id: "inputs" | "resolve" | "build" | "validate" | "apply";
  readonly state: "done" | "active" | "pending" | "failed";
  readonly detail: string;
}

export interface AppImageWarningView {
  readonly code: string;
  readonly message: string;
}

export interface AppImagePackagePlanView {
  readonly npm?: readonly string[];
  readonly pip?: readonly string[];
}

export interface AppImageProps {
  readonly configured: boolean;
  readonly status: AppImageState;
  readonly state: string;
  readonly label: string;
  readonly glyph: IconName;
  readonly action: string;
  readonly hint: string;
  readonly ref: string | null;
  readonly hash: string | null;
  readonly builtAt: string | null;
  readonly base: AppImageBaseProps;
  /** True when the built image no longer matches the Dockerfile or base. */
  readonly drift: boolean;
  /** True when actions are unavailable because deletion is pending. */
  readonly blocked: boolean;
  /** True when a current image exists for this app (including a building replacement). */
  readonly usable: boolean;
  readonly rollback: AppImageRollbackProps;
  readonly error: string | null;
  readonly building: boolean;
  readonly buildDisabled: boolean;
  readonly rollbackDisabled: boolean;
  readonly projectId: string;
  readonly appKey: string;
  readonly hrefs: AppImageHrefsProps;
  readonly mode?: "none" | "dockerfile" | "packages";
  readonly warnings?: readonly AppImageWarningView[];
  readonly packages?: AppImagePackagePlanView | null;
  readonly lock?: AppImageLockView | null;
  readonly artifact?: AppImageArtifactView | null;
  readonly pendingLock?: AppImagePendingLockView | null;
  readonly driftReasons?: readonly string[];
  readonly stages?: readonly AppImageStageView[];
  readonly dockerfile?: string | null;
  readonly dockerfileTruncated?: boolean;
}

export interface AppGitBranchProps {
  readonly name: string | null;
  readonly detached: boolean;
  readonly head: string | null;
}

export interface AppGitUpstreamProps {
  readonly name: string;
  readonly ahead: number;
  readonly behind: number;
}

export interface AppGitLastCommitProps {
  readonly hash: string;
  readonly shortHash: string;
  readonly subject: string;
  readonly author: string;
  readonly committedAt: string;
}

export interface AppGitCountsProps {
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly conflicted: number;
}

export interface AppGitSummaryProps {
  readonly loaded: boolean;
  readonly state: GitRepoState | "unavailable";
  readonly message: string | null;
  readonly branch: AppGitBranchProps | null;
  readonly detached: boolean;
  readonly dirty: boolean;
  readonly clean: boolean;
  readonly conflicted: boolean;
  readonly upstream: AppGitUpstreamProps | null;
  readonly ahead: number;
  readonly behind: number;
  readonly operation: GitOperation | null;
  readonly counts: AppGitCountsProps;
  readonly lastCommit: AppGitLastCommitProps | null;
}

export interface AppGitProps {
  readonly apiBase: string;
  readonly statusHref: string;
  readonly refreshLabel: string;
  readonly summary: AppGitSummaryProps;
}

export type AppSshGrantState = "active" | "expired" | "revoked";

export interface AppSshGrantProps {
  readonly id: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly approvalId: string;
  readonly grantedBy: string;
  readonly grantedAt: string;
  readonly lastUsedAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt: string | null;
  readonly state: AppSshGrantState;
}

export interface AppSshApprovalProps {
  readonly id: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly action: string;
  readonly commandPreview: string;
  readonly status: SshApprovalStatus;
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly grantId: string | null;
}

export type AppSshAuditOutcome = "running" | "error" | "ok" | "exit" | "recorded";

export interface AppSshAuditProps {
  readonly id: number;
  readonly hostId: string;
  readonly hostName: string;
  readonly action: string;
  readonly commandPreview: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly exitCode: number | null;
  readonly errorCode: string | null;
  readonly outcome: AppSshAuditOutcome;
}

export interface AppSshProps {
  readonly href: string;
  readonly available: boolean;
  readonly hosts: number;
  readonly pendingApprovals: number;
  readonly grants: readonly AppSshGrantProps[];
  readonly approvals: readonly AppSshApprovalProps[];
  readonly audit: readonly AppSshAuditProps[];
}

export interface AppLinksProps {
  readonly chat: string;
  readonly terminal: string;
  readonly ide: string;
  readonly settings: string;
  readonly skills: string;
  readonly ssh: string;
}

export interface AppRestartProps {
  readonly available: boolean;
  readonly action: string;
  readonly returnTo: string;
  readonly label: string;
  readonly dialogTitle: string;
  readonly dialogBody: string;
}

export interface AppStartProps {
  readonly action: string;
}

export interface AppStopProps {
  readonly action: string;
  readonly dialogTitle: string;
  readonly dialogBody: string;
}

export interface AppDeleteBannerProps {
  readonly title: string;
  readonly body: string;
}

export interface AppDeleteProps {
  readonly deleting: boolean;
  readonly projectDeleting: boolean;
  readonly pending: boolean;
  readonly action: string;
  readonly returnTo: string;
  readonly confirmName: string;
  readonly dialog: "application" | "project";
  readonly retrying: boolean;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly statusLabel: string | null;
  readonly banner: AppDeleteBannerProps | null;
}

export interface AppHeaderProps {
  readonly overline: string;
  readonly title: string;
  readonly description: string;
  readonly meta: readonly string[];
  readonly showChatTerminal: boolean;
}

export interface AppProps {
  readonly identity: AppIdentityProps;
  readonly header: AppHeaderProps;
  readonly runtime: AppRuntimeProps;
  readonly settings: AppSettingsProps;
  readonly image: AppImageProps;
  readonly git: AppGitProps;
  readonly ssh: AppSshProps;
  readonly links: AppLinksProps;
  readonly restart: AppRestartProps;
  readonly start: AppStartProps;
  readonly stop: AppStopProps;
  readonly delete: AppDeleteProps;
  readonly master: boolean;
  readonly profileWarnings: readonly string[];
}

export interface AppSshSource {
  listGrants(appId: string): SshGrant[];
  listPending(appId?: string): SshApprovalView[];
  listAudit(appId?: string, limit?: number, before?: number): SshAuditEntry[];
  listAllHosts(): ReadonlyArray<{ readonly host: { readonly id: string; readonly name: string } }>;
}

export interface BuildAppPropsInput {
  readonly site: SiteModel;
  readonly projectId: string;
  readonly appKey: string;
  /** True when an instance manager is wired; mirrors the legacy renderer's runtime availability. */
  readonly runtimeConfigured?: boolean;
  /** Optional app-scoped SSH read source; when omitted only the site summary counts are returned. */
  readonly ssh?: AppSshSource;
  /** Optional live git read status; the endpoint loads it, the legacy renderer does not. */
  readonly gitStatus?: GitStatus | null;
  readonly gitError?: string | null;
  readonly profileWarnings?: readonly string[];
  readonly now?: Date;
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
}

type Translate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
) => string;

function translator(locale: UiLocale, fallbackLocale: UiLocale): Translate {
  return (key, params, count) => serverT(locale, key, params, count, fallbackLocale);
}

const IMAGE_STATE_KEYS: Record<
  AppImageStatus,
  { readonly label: string; readonly action: string; readonly hint: string }
> = {
  missing: {
    label: "app.image.stateLabels.missing",
    action: "app.image.actions.build",
    hint: "app.image.hints.missing",
  },
  building: {
    label: "app.image.stateLabels.building",
    action: "app.image.actions.building",
    hint: "app.image.hints.building",
  },
  ready: {
    label: "app.image.stateLabels.ready",
    action: "app.image.actions.rebuild",
    hint: "app.image.hints.ready",
  },
  stale: {
    label: "app.image.stateLabels.stale",
    action: "app.image.actions.rebuild",
    hint: "app.image.hints.stale",
  },
  error: {
    label: "app.image.stateLabels.error",
    action: "app.image.actions.retryBuild",
    hint: "app.image.hints.error",
  },
};

const IMAGE_TONES: Record<AppImageStatus, string> = {
  missing: "queued",
  building: "in_progress",
  ready: "delivered",
  stale: "expired",
  error: "failed",
};

const BASE_KIND_KEYS: Record<AppImageBaseKind, string> = {
  default: "app.image.baseKinds.default",
  base: "app.image.baseKinds.base",
  explicit: "app.image.baseKinds.explicit",
  unknown: "app.image.baseKinds.unknown",
};

const RUNTIME_META: Record<
  RuntimeState,
  { readonly labelKey: string; readonly glyph: IconName; readonly tone: string }
> = {
  starting: { labelKey: "app.props.runtime.starting", glyph: "loader", tone: "dispatching" },
  running: { labelKey: "app.props.runtime.running", glyph: "activity", tone: "in_progress" },
  error: { labelKey: "app.props.runtime.error", glyph: "alert-triangle", tone: "failed" },
  stopped: { labelKey: "app.props.runtime.stopped", glyph: "clock", tone: "queued" },
};

const SSH_AUDIT_LIMIT = 30;

function encoded(value: string): string {
  return encodeURIComponent(value);
}

function imageHrefs(projectId: string, appKey: string): AppImageHrefsProps {
  const key = encoded(appKey);
  const project = encoded(projectId);
  return {
    app: `/projects/${project}/apps/${key}`,
    build: `/api/apps/${key}/build?project=${project}`,
    rollback: `/api/apps/${key}/image/rollback?project=${project}`,
    check: `/api/apps/${key}/image/check?project=${project}`,
    image: `/api/apps/${key}/image?project=${project}`,
    logs: `/api/apps/${key}/image/logs?project=${project}`,
    history: `/api/apps/${key}/image/history?project=${project}`,
    runtime: `/api/apps/${key}/runtime?project=${project}`,
  };
}

function settingsProps(
  pending: boolean,
  reasons: readonly string[],
  runtimeConfigured: boolean,
  runtime: RuntimeState,
  href: string,
  t: Translate,
): AppSettingsProps {
  if (pending) {
    const unknown = reasons.includes("applied_state_unknown");
    return {
      state: "restart_required",
      pending,
      appliedStateUnknown: unknown,
      runtimeConfigured,
      label: t("app.props.settings.restartRequired"),
      glyph: "stamp",
      tone: "awaiting_approval",
      copy: unknown
        ? t("app.props.settings.restartUnknownCopy")
        : t("app.props.settings.restartOlderCopy"),
      href,
      actionLabel: null,
    };
  }
  if (!runtimeConfigured) {
    return {
      state: "unavailable",
      pending,
      appliedStateUnknown: false,
      runtimeConfigured,
      label: t("app.props.settings.unavailable"),
      glyph: "slash",
      tone: "cancelled",
      copy: t("app.props.settings.unavailableCopy"),
      href,
      actionLabel: t("app.props.settings.reviewSettings"),
    };
  }
  if (runtime === "stopped" || runtime === "error") {
    return {
      state: "saved",
      pending,
      appliedStateUnknown: false,
      runtimeConfigured,
      label: t("app.props.settings.saved"),
      glyph: "clock",
      tone: "queued",
      copy: t("app.props.settings.savedCopy"),
      href,
      actionLabel: t("app.props.settings.reviewSettings"),
    };
  }
  return {
    state: "applied",
    pending,
    appliedStateUnknown: false,
    runtimeConfigured,
    label: t("app.props.settings.applied"),
    glyph: "check",
    tone: "delivered",
    copy: t("app.props.settings.appliedCopy"),
    href,
    actionLabel: t("app.props.settings.reviewSettings"),
  };
}

function imageProps(
  projectId: string,
  app: RegisteredApp,
  appRoot: string,
  runtime: RuntimeState,
  deletionPending: boolean,
  t: Translate,
): AppImageProps {
  const hrefs = imageHrefs(projectId, app.appKey);
  const building = app.imageStatus === "building";
  const dockerfile =
    app.buildMode === "dockerfile" && app.buildDockerfile !== null
      ? readBoundedAppFile(appRoot, app.buildDockerfile)
      : null;
  if (!app.buildConfigured) {
    return {
      configured: false,
      status: "default",
      state: "cancelled",
      label: t("app.image.stateLabels.default"),
      glyph: "layers",
      action: "",
      hint: t("app.image.hints.default"),
      ref: null,
      hash: null,
      builtAt: null,
      base: { kind: null, kindLabel: t("app.image.baseKinds.unknown"), ref: null, digest: null },
      drift: false,
      blocked: deletionPending,
      usable: false,
      rollback: {
        available: false,
        ref: null,
        builtAt: null,
        action: t("app.image.actions.rollBack"),
        restart: false,
      },
      error: null,
      building: false,
      buildDisabled: deletionPending,
      rollbackDisabled: deletionPending,
      projectId,
      appKey: app.appKey,
      hrefs,
      mode: app.buildMode,
      warnings: app.imageWarnings,
      packages: null,
      lock: null,
      artifact: null,
      pendingLock: null,
      driftReasons: [],
      stages: [],
      dockerfile: null,
      dockerfileTruncated: false,
    };
  }

  const meta = IMAGE_STATE_KEYS[app.imageStatus] ?? IMAGE_STATE_KEYS.missing;
  const metaState: AppImageState = app.imageStatus;
  const metaGlyph: IconName =
    metaState === "building"
      ? "loader"
      : metaState === "ready"
        ? "check"
        : metaState === "stale"
          ? "hourglass"
          : metaState === "error"
            ? "alert-triangle"
            : "clock";
  const rollbackRef = app.imageRollbackRef ?? null;
  const activeRuntime = runtime === "running" || runtime === "starting";
  const rollbackAction = activeRuntime
    ? t("app.image.actions.rollBackRestart")
    : t("app.image.actions.rollBack");
  return {
    configured: true,
    status: app.imageStatus,
    state: IMAGE_TONES[app.imageStatus] ?? "queued",
    label: t(meta.label),
    glyph: metaGlyph,
    action: t(meta.action),
    hint: t(meta.hint),
    ref: app.imageRef,
    hash: app.imageHash,
    builtAt: app.imageBuiltAt,
    drift: app.imageStatus === "stale",
    blocked: deletionPending,
    usable: app.imageRef !== null && app.imageStatus !== "error",
    base: {
      kind: app.imageBaseKind,
      kindLabel:
        app.imageBaseKind === null
          ? t("app.image.baseKinds.unknown")
          : t(BASE_KIND_KEYS[app.imageBaseKind]),
      ref: app.imageBaseRef,
      digest: app.imageBaseDigest,
    },
    rollback: {
      available: rollbackRef !== null,
      ref: rollbackRef,
      builtAt: app.imageRollbackBuiltAt ?? null,
      action: rollbackAction,
      restart: activeRuntime,
    },
    error: app.imageError,
    building,
    buildDisabled: building || deletionPending,
    rollbackDisabled: building || deletionPending,
    projectId,
    appKey: app.appKey,
    hrefs,
    mode: app.buildMode,
    warnings: app.imageWarnings,
    packages: null,
    lock: app.imageLockDigest === null ? null : { digest: app.imageLockDigest, summary: null },
    artifact:
      app.imageArtifactKey === null || app.imageRef === null
        ? null
        : { key: app.imageArtifactKey, ref: app.imageRef, sharedBy: 1, reused: false },
    pendingLock:
      app.imagePendingLockDigest === null
        ? null
        : {
            digest: app.imagePendingLockDigest,
            summary: null,
            checkedAt: app.imagePendingLockCheckedAt,
          },
    driftReasons:
      app.imageStatus === "stale"
        ? [
            app.buildMode === "packages"
              ? t("app.image.driftReasons.manifest")
              : t("app.image.driftReasons.dockerfile"),
          ]
        : [],
    stages: [],
    dockerfile: dockerfile?.content ?? null,
    dockerfileTruncated: dockerfile?.truncated ?? false,
  };
}

/** Pure mapping from a `GitStatus` to the read-only summary embedded in `AppProps`. */
export function appGitSummary(
  status: GitStatus | null,
  error: string | null = null,
): AppGitSummaryProps {
  if (status === null) {
    return {
      loaded: false,
      state: "unavailable",
      message: error,
      branch: null,
      detached: false,
      dirty: false,
      clean: false,
      conflicted: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      operation: null,
      counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
      lastCommit: null,
    };
  }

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

function grantState(grant: SshGrant, nowMs: number): AppSshGrantState {
  if (grant.revokedAt !== null) {
    return "revoked";
  }
  if (Date.parse(grant.idleExpiresAt) <= nowMs || Date.parse(grant.absoluteExpiresAt) <= nowMs) {
    return "expired";
  }
  return "active";
}

function auditOutcome(entry: SshAuditEntry): AppSshAuditOutcome {
  if (entry.finishedAt === null) return "running";
  if (entry.errorCode !== null) return "error";
  if (entry.exitCode === 0) return "ok";
  if (entry.exitCode !== null) return "exit";
  return "recorded";
}

function sshProps(input: BuildAppPropsInput, appId: string, href: string, now: Date): AppSshProps {
  const hosts = input.site.sshHostsByApp.get(appId) ?? 0;
  const pendingApprovals = input.site.sshPendingByApp.get(appId) ?? 0;
  if (input.ssh === undefined) {
    return {
      href,
      available: false,
      hosts,
      pendingApprovals,
      grants: [],
      approvals: [],
      audit: [],
    };
  }

  let available = true;
  let hostNames = new Map<string, string>();
  let grants: AppSshGrantProps[] = [];
  let approvals: AppSshApprovalProps[] = [];
  let audit: AppSshAuditProps[] = [];
  try {
    hostNames = new Map(
      input.ssh.listAllHosts().map((entry) => [entry.host.id, entry.host.name] as const),
    );
    const nowMs = now.getTime();
    grants = input.ssh.listGrants(appId).map((grant) => ({
      id: grant.id,
      hostId: grant.hostId,
      hostName: hostNames.get(grant.hostId) ?? grant.hostId,
      approvalId: grant.approvalId,
      grantedBy: grant.grantedBy,
      grantedAt: grant.grantedAt,
      lastUsedAt: grant.lastUsedAt,
      idleExpiresAt: grant.idleExpiresAt,
      absoluteExpiresAt: grant.absoluteExpiresAt,
      revokedAt: grant.revokedAt,
      state: grantState(grant, nowMs),
    }));
    approvals = input.ssh.listPending(appId).map((approval) => ({
      id: approval.id,
      hostId: approval.hostId,
      hostName: approval.hostName,
      action: approval.action,
      commandPreview: approval.commandPreview,
      status: approval.status,
      requestedAt: approval.requestedAt,
      expiresAt: approval.expiresAt,
      decidedAt: approval.decidedAt,
      grantId: approval.grantId,
    }));
    audit = input.ssh.listAudit(appId, SSH_AUDIT_LIMIT).map((entry) => ({
      id: entry.id,
      hostId: entry.hostId,
      hostName: entry.hostName,
      action: entry.action,
      commandPreview: entry.commandPreview,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      exitCode: entry.exitCode,
      errorCode: entry.errorCode,
      outcome: auditOutcome(entry),
    }));
  } catch {
    available = false;
    grants = [];
    approvals = [];
    audit = [];
  }

  return { href, available, hosts, pendingApprovals, grants, approvals, audit };
}

function deleteProps(
  project: { id: string; name: string; deleting: boolean },
  app: RegisteredApp,
  appHref: string,
  t: Translate,
): AppDeleteProps {
  const projectDeleting = project.deleting;
  const appDeleting = app.deleting;
  const pending = appDeleting || projectDeleting;
  const retrying = appDeleting && !projectDeleting;
  const statusLabel = projectDeleting
    ? t("app.props.delete.statusProjectIncomplete")
    : appDeleting
      ? t("app.props.delete.statusIncomplete")
      : null;
  const banner = projectDeleting
    ? {
        title: t("app.props.delete.bannerProjectTitle"),
        body: t("app.props.delete.bannerProjectBody"),
      }
    : appDeleting
      ? {
          title: t("app.props.delete.bannerAppTitle"),
          body: t("app.props.delete.bannerAppBody"),
        }
      : null;
  return {
    deleting: appDeleting,
    projectDeleting,
    pending,
    action: projectDeleting
      ? `/api/projects/${encoded(project.id)}/delete`
      : `/api/projects/${encoded(project.id)}/apps/${encoded(app.appKey)}/delete`,
    returnTo: appHref,
    confirmName: projectDeleting ? project.name : app.appKey,
    dialog: projectDeleting ? "project" : "application",
    retrying,
    title: projectDeleting
      ? t("app.props.delete.dialogProjectRetry")
      : appDeleting
        ? t("app.props.delete.dialogAppRetry")
        : t("app.props.delete.dialogApp"),
    description: projectDeleting
      ? t("app.props.delete.descriptionProject")
      : t("app.props.delete.descriptionApp"),
    actionLabel:
      projectDeleting || appDeleting
        ? t("app.props.delete.retryAction")
        : t("app.props.delete.deleteAction"),
    statusLabel,
    banner,
  };
}

/**
 * Assemble the application detail props. Returns `undefined` for an unknown project or app so the
 * legacy renderer serves 404 and the endpoint answers 404.
 */
export function buildAppProps(input: BuildAppPropsInput): AppProps | undefined {
  const project = input.site.projects.find((candidate) => candidate.id === input.projectId);
  if (project === undefined) {
    return undefined;
  }
  const app = project.apps.find((candidate) => candidate.appKey === input.appKey);
  if (app === undefined) {
    return undefined;
  }

  const now = input.now ?? new Date();
  const locale = normalizeUiLocale(input.locale);
  const fallbackLocale = normalizeUiLocale(input.fallbackLocale);
  const t = translator(locale, fallbackLocale);
  const master = isMasterApp(project.id, app.appKey);
  const runtime = input.site.runtime.get(app.id) ?? "stopped";
  const process = input.site.process.get(app.id) ?? {
    state: runtime,
    phase: null,
    attemptId: null,
    startedAt: null,
    updatedAt: null,
    error: null,
    lastEventId: 0,
  };
  const runtimeConfigured = input.runtimeConfigured ?? false;
  const deletionPending = app.deleting || project.deleting;
  const pendingRestart = input.site.pendingRestart.get(app.id) ?? false;
  const pendingRestartReasons = input.site.pendingRestartReasons.get(app.id) ?? [];
  const folder = appDir(project, app);
  const appHref = `/projects/${encoded(project.id)}/apps/${encoded(app.appKey)}`;
  const links: AppLinksProps = {
    chat: `/chat?app=${encoded(app.appKey)}&project=${encoded(project.id)}`,
    terminal: `/terminal?app=${encoded(app.appKey)}&project=${encoded(project.id)}`,
    ide: ideFolderUrl(folder),
    settings: `${appHref}/settings`,
    skills: `${appHref}/skills`,
    ssh: `/ssh?project=${encoded(project.id)}&app=${encoded(app.appKey)}`,
  };
  const canRestart = !deletionPending && (runtime === "running" || runtime === "starting");
  const apiBase = `/api/projects/${encoded(project.id)}/apps/${encoded(app.appKey)}/git`;

  return {
    identity: {
      id: app.id,
      projectId: project.id,
      projectName: project.name,
      rootPath: project.rootPath,
      appKey: app.appKey,
      kind: app.kind ?? "app",
      path: app.path,
      folder,
      href: appHref,
      master,
    },
    header: {
      overline: t("app.props.header.overline"),
      title: app.appKey,
      description: master
        ? t("app.props.header.descriptionMaster")
        : t("app.props.header.descriptionApp"),
      meta: [project.name, app.kind ?? "app", master ? folder : app.path],
      showChatTerminal: !deletionPending,
    },
    runtime: {
      state: runtime,
      process,
      label: t(RUNTIME_META[runtime].labelKey),
      glyph: RUNTIME_META[runtime].glyph,
      tone: RUNTIME_META[runtime].tone,
      configured: runtimeConfigured,
      pendingRestart,
      pendingRestartReasons,
      canRestart,
    },
    settings: settingsProps(
      pendingRestart,
      pendingRestartReasons,
      runtimeConfigured,
      runtime,
      links.settings,
      t,
    ),
    image: imageProps(project.id, app, folder, runtime, deletionPending, t),
    git: {
      apiBase,
      statusHref: `${apiBase}/status`,
      refreshLabel: t("app.props.git.refreshLabel"),
      summary: appGitSummary(input.gitStatus ?? null, input.gitError ?? null),
    },
    ssh: sshProps(input, app.id, links.ssh, now),
    links,
    restart: {
      available: canRestart,
      action: `/api/apps/${encoded(app.appKey)}/restart?project=${encoded(project.id)}`,
      returnTo: appHref,
      label: t("app.actions.restartAgent"),
      dialogTitle: t("app.props.restart.dialogTitle", { app: app.appKey }),
      dialogBody: t("app.props.restart.dialogBody"),
    },
    start: {
      action: `/api/apps/${encoded(app.appKey)}/start?project=${encoded(project.id)}`,
    },
    stop: {
      action: `/api/apps/${encoded(app.appKey)}/stop?project=${encoded(project.id)}`,
      dialogTitle: t("app.props.stop.dialogTitle", { app: app.appKey }),
      dialogBody: t("app.props.stop.dialogBody"),
    },
    delete: deleteProps(project, app, appHref, t),
    master,
    profileWarnings: input.profileWarnings ?? [],
  };
}
