/**
 * Page props for the three settings scopes (`/settings`, project settings, application settings).
 *
 * `buildSettingsProps` is the single assembly used by the legacy settings renderer and by
 * `GET /api/ui/settings`, so the two renderers cannot drift. It returns `undefined` when the
 * requested project/app target does not exist.
 *
 * Secrets are write-only. This module never reads provider key plaintext or git credential
 * private material: provider rows carry only the status metadata from `ResolvedSettings`, and git
 * rows carry only public metadata (public key/fingerprint/allowed hosts/username) already rendered
 * by the legacy page. Masked values are markers such as "Not shown", never the stored secret.
 */

import { DEFAULT_APP_MEMORY_MB } from "../../config/app-resources.js";
import { t as serverT } from "../../i18n/server.js";
import type { ModelProvider, ModelProviderModel } from "../../model-providers/index.js";
import { collisionWarnings, providerBaseUrlWarnings } from "../../model-providers/index.js";
import type { RegisteredApp } from "../../registry/index.js";
import {
  type EffectiveValue,
  type GitAuthKind,
  type GitAuthScoped,
  type GitAuthScopedState,
  type GitAuthStatus,
  type NotificationMode,
  type PendingRestart,
  type ProviderKeyStatus,
  type ResolvedSettings,
  type ScopedValue,
  type SecretStatus,
  type SettingsScope,
  type SettingsTarget,
  SettingsValidationError,
} from "../../settings/index.js";
import type { CodeFont, InterfaceFont } from "../../shared/fonts.js";
import { normalizeUiLocale, type UiLocale } from "../../shared/i18n/locale.js";
import { DEEPSEEK_FIELDS, webDriverDefinitions } from "../../web/registry.js";
import type { ProjectView, SiteModel } from "../dashboard.js";
import type { HttpDeps } from "../handler.js";
import type { Notice } from "../ui.js";

type Translate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
) => string;

export const SETTINGS_SECTION_KEYS = [
  "agent",
  "web",
  "context",
  "notifications",
  "git",
  "restart",
  "warnings",
  "sources",
] as const;
export type SettingsSectionKey = (typeof SETTINGS_SECTION_KEYS)[number];

export type SettingsScopeState = ScopedValue<unknown>["state"];

export interface SettingsScopeOptionProps {
  readonly value: string;
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
}

export interface SettingsAppOptionProps extends SettingsScopeOptionProps {
  readonly appKey: string;
}

export interface SettingsProjectOptionProps extends SettingsScopeOptionProps {
  readonly projectId: string;
  readonly apps: readonly SettingsAppOptionProps[];
}

export interface SettingsScopeHrefProps {
  readonly global: string;
  readonly project: string | null;
  readonly app: string | null;
}

export interface SettingsScopeProps {
  readonly scope: SettingsScope;
  readonly scopeLabel: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly appKey: string | null;
  readonly appId: string | null;
  readonly href: string;
  readonly settingsHref: string;
  readonly skillsHref: string;
  readonly title: string;
  readonly description: string;
  readonly breadcrumb: readonly { readonly label: string; readonly href?: string }[];
  readonly nav: {
    readonly globalHref: string;
    readonly projectHref: string | null;
    readonly appHref: string | null;
    readonly projectCurrent: boolean;
    readonly appCurrent: boolean;
    readonly projectShortLabel: string;
    readonly appShortLabel: string;
  };
  readonly hrefs: SettingsScopeHrefProps;
  readonly projects: readonly SettingsProjectOptionProps[];
}

export interface SettingsEffectiveProps {
  readonly value: unknown;
  readonly state: EffectiveValue<unknown>["state"];
  readonly source: SettingsScope | "default";
  readonly sources: readonly (SettingsScope | "default")[];
  readonly text: string;
  readonly sourceLine: string;
}

export interface SettingsScopeDetailProps {
  readonly scope: SettingsScope;
  readonly label: string;
  readonly state: SettingsScopeState;
  readonly stateLabel: string;
  readonly valueText: string | null;
}

export interface SettingsRowActionProps {
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly label: string;
  readonly confirmLabel: string | null;
  readonly reason: string | null;
  readonly warning: string | null;
}

export interface SettingsRowActionsProps {
  readonly save: SettingsRowActionProps;
  readonly inherit: SettingsRowActionProps | null;
  readonly clear: SettingsRowActionProps | null;
}

export interface SettingsFormProps {
  readonly action: string;
  readonly method: "post";
  readonly successNotice: string;
  readonly returnTo: string;
  readonly hidden: {
    readonly scope: SettingsScope;
    readonly projectId: string | null;
    readonly appKey: string | null;
    readonly returnTo: string;
  };
}

export interface SettingsSelectOptionProps {
  readonly value: string;
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
}

export interface SettingsDriverFieldProps {
  readonly name: string;
  readonly label: string;
  readonly type: "text" | "number" | "checkbox";
  readonly min: number | null;
  readonly max: number | null;
  readonly placeholder: string | null;
  readonly value: string;
  readonly checked: boolean;
  readonly required: boolean;
}

export interface SettingsDriverControlProps {
  readonly options: readonly SettingsSelectOptionProps[];
  readonly placeholder: SettingsSelectOptionProps | null;
  readonly fields: readonly SettingsDriverFieldProps[];
  readonly showFields: boolean;
}

export interface SettingsNumberControlProps {
  readonly value: string;
  readonly placeholder: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly required: boolean;
}

export interface SettingsSelectControlProps {
  readonly options: readonly SettingsSelectOptionProps[];
  readonly placeholder: SettingsSelectOptionProps | null;
}

export interface SettingsTextControlProps {
  readonly value: string;
  readonly placeholder: string;
  readonly required: boolean;
  readonly autocomplete: string | null;
  readonly listId: string | null;
  readonly options: readonly string[];
}

export type SettingsRowKind =
  | "model"
  | "web"
  | "context-enabled"
  | "context-percent"
  | "runtime-memory"
  | "git-identity"
  | "notification-mode"
  | "notification-enabled"
  | "notification-text"
  | "notification-include-answer";

export interface SettingsRowProps {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly hint: string | null;
  readonly kind: SettingsRowKind;
  readonly effective: SettingsEffectiveProps;
  readonly effectiveText: string;
  readonly sourceLine: string;
  readonly own: ScopedValue<unknown>;
  readonly warnings: readonly string[];
  readonly scopeDetails: readonly SettingsScopeDetailProps[];
  readonly actions: SettingsRowActionsProps;
  readonly form: SettingsFormProps;
  readonly text: SettingsTextControlProps | null;
  readonly select: SettingsSelectControlProps | null;
  readonly number: SettingsNumberControlProps | null;
  readonly driver: SettingsDriverControlProps | null;
  readonly inheritedNote: string | null;
  readonly errorSlotId: string;
}

export interface SettingsProviderRowProps {
  readonly provider: string;
  readonly status: ProviderKeyStatus;
  readonly state: "set" | "cleared" | "missing" | "host" | "error";
  readonly configured: boolean;
  readonly usable: boolean;
  readonly masked: string;
  readonly effectiveText: string;
  readonly sourceLine: string;
  readonly warning: string | null;
  readonly rowId: string;
  readonly errorSlotId: string;
  readonly actions: SettingsRowActionsProps;
  readonly form: SettingsFormProps;
}

export interface SettingsModelProviderRowProps {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly models: readonly ModelProviderModel[];
  readonly warnings: readonly string[];
  readonly key: {
    readonly status: ProviderKeyStatus;
    readonly state: "set" | "cleared" | "missing" | "host" | "error";
    readonly label: string;
    readonly masked: string;
  };
  readonly rowId: string;
  readonly nameInputId: string;
  readonly urlInputId: string;
  readonly errorId: string;
  readonly actions: {
    readonly update: string;
    readonly delete: string;
    readonly returnTo: string;
  };
}

export interface SettingsModelProvidersProps {
  readonly providers: readonly SettingsModelProviderRowProps[];
  readonly count: number;
  readonly add: {
    readonly action: string;
    readonly returnTo: string;
    readonly errorId: string;
  };
  readonly manageHref: string;
}

export interface SettingsGitCredentialProps {
  readonly kind: GitAuthKind;
  readonly title: string;
  readonly status: GitAuthStatus;
  readonly state: "set" | "cleared" | "missing" | "error";
  readonly configured: boolean;
  readonly hasSecret: boolean;
  readonly masked: string;
  readonly effectiveText: string;
  readonly sourceLine: string;
  readonly scopedState: GitAuthScopedState;
  readonly scoped: Record<SettingsScope, GitAuthScopedState>;
  readonly scopeDetails: readonly SettingsScopeDetailProps[];
  readonly allowTest: boolean;
  readonly inheritReason: string | null;
  readonly clearReason: string | null;
  readonly details: {
    readonly publicKey: string | null;
    readonly fingerprint: string | null;
    readonly hasKnownHosts: boolean | null;
    readonly hosts: readonly string[] | null;
    readonly username: string | null;
    readonly error: string | null;
  };
  readonly actions: {
    readonly action: string;
    readonly test: string | null;
    readonly allowTest: boolean;
  };
  readonly form: SettingsFormProps;
}

export interface SettingsGitProps {
  readonly identity: readonly SettingsRowProps[];
  readonly ssh: SettingsGitCredentialProps;
  readonly https: SettingsGitCredentialProps;
  readonly testAppPath: string | null;
  readonly testCheck: {
    readonly hint: string;
    readonly href: string | null;
  };
  readonly securityNotes: string;
}

export interface SettingsTelegramSecretProps {
  readonly field: "bot_token" | "proxy_url";
  readonly label: string;
  readonly status: SecretStatus;
  readonly state: "set" | "cleared" | "missing";
  readonly configured: boolean;
  readonly masked: string;
  readonly effectiveText: string;
  readonly sourceLine: string;
  readonly actions: SettingsRowActionsProps;
  readonly form: SettingsFormProps;
}

export interface SettingsNotificationsProps {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly warning: string | null;
  readonly locale?: { readonly value: UiLocale };
  readonly rows: {
    readonly mode: SettingsRowProps;
    readonly telegramEnabled: SettingsRowProps;
    readonly chatId: SettingsRowProps;
    readonly publicBaseUrl: SettingsRowProps;
    readonly apiBaseUrl: SettingsRowProps;
    readonly includeAnswer: SettingsRowProps;
  };
  readonly secrets: {
    readonly botToken: SettingsTelegramSecretProps;
    readonly proxyUrl: SettingsTelegramSecretProps;
  };
  readonly test: {
    readonly action: string;
    readonly returnTo: string;
    readonly errorId: string;
    readonly label: string;
    readonly hint: string;
  };
}

export interface SettingsPendingRowProps {
  readonly appId: string;
  readonly appKey: string;
  readonly projectId: string;
  readonly reasons: readonly string[];
  readonly reasonLabels: readonly string[];
  readonly href: string;
  readonly restartAction: string;
  readonly returnTo: string;
}

export interface SettingsRestartProps {
  readonly pending: readonly SettingsPendingRowProps[];
  readonly restartRequired: boolean;
  readonly profileWarnings: readonly string[];
  readonly returnTo: string;
  readonly hint: string;
}

export interface SettingsLabelsProps {
  readonly nav: {
    readonly ariaLabel: string;
    readonly scopeLabel: string;
    readonly sectionsLabel: string;
    readonly scopes: Readonly<Record<SettingsScope | "applicationShort", string>>;
    readonly sections: {
      readonly agent: string;
      readonly web: string;
      readonly context: string;
      readonly notifications: string;
      readonly git: string;
      readonly restart: string;
      readonly sources: string;
      readonly interface?: string;
    };
  };
  readonly sections: {
    readonly agent: string;
    readonly web: string;
    readonly context: string;
    readonly notifications: string;
    readonly git: string;
    readonly restart: string;
    readonly sources: string;
    readonly interface?: string;
  };
  readonly actions: {
    readonly save: string;
    readonly inherit: string;
    readonly clear: string;
    readonly clearTitle: string;
    readonly clearBody: string;
    readonly clearConfirm: string;
    readonly cancel: string;
    readonly restartAgent: string;
    readonly testConnection: string;
  };
  readonly providers: {
    readonly title: string;
    readonly hint: string;
    readonly empty: string;
    readonly addTitle: string;
    readonly keyLabel: string;
    readonly providerLabel: string;
    readonly providerPlaceholder: string;
    readonly changeKey: string;
    readonly masked: string;
  };
  readonly pickers: {
    readonly chooseModel: string;
    readonly modelDialogTitle: string;
    readonly providerLabel: string;
    readonly searchProviders: string;
    readonly searchModels: string;
    readonly manualEntry: string;
    readonly noProviders: string;
    readonly noModels: string;
    readonly unavailable: string;
    readonly loading: string;
    readonly retry: string;
    readonly browseProviders: string;
    readonly providerDialogTitle: string;
    readonly customBadge: string;
    readonly contextWindow: string;
    readonly attachments: string;
    readonly tools: string;
    readonly reasoning: string;
    readonly close: string;
  };
  readonly modelProviders: {
    readonly title: string;
    readonly hint: string;
    readonly empty: string;
    readonly addTitle: string;
    readonly globalHint: string;
    readonly manage: string;
    readonly name: string;
    readonly baseUrl: string;
    readonly models: string;
    readonly modelsHint: string;
    readonly providerId: string;
    readonly providerIdPlaceholder: string;
    readonly namePlaceholder: string;
    readonly baseUrlPlaceholder: string;
    readonly deleteConfirmPrefix: string;
    readonly modelsCount: string;
    readonly modelRow: string;
    readonly modelId: string;
    readonly modelName: string;
    readonly contextWindow: string;
    readonly outputLimit: string;
    readonly inputLimit: string;
    readonly capabilities: string;
    readonly attachments: string;
    readonly reasoning: string;
    readonly toolCalls: string;
    readonly temperature: string;
    readonly cost: string;
    readonly costInput: string;
    readonly costOutput: string;
    readonly addModel: string;
    readonly removeModel: string;
    readonly modelIdPlaceholder: string;
    readonly modelNamePlaceholder: string;
    readonly contextWindowPlaceholder: string;
    readonly outputLimitPlaceholder: string;
    readonly inputLimitPlaceholder: string;
    readonly costPlaceholder: string;
  };
  readonly git: {
    readonly title: string;
    readonly badge: string;
    readonly noscript: string;
    readonly user: string;
    readonly email: string;
    readonly ssh: string;
    readonly https: string;
    readonly key: {
      readonly overline: string;
      readonly fingerprint: string;
      readonly knownHosts: string;
      readonly knownHostsSet: string;
      readonly knownHostsUnset: string;
      readonly allowedHosts: string;
      readonly username: string;
      readonly cleared: string;
      readonly missing: string;
    };
    readonly testApp: string;
    readonly credentialCheck: string;
    readonly credentialCheckHint: string;
    readonly appSettings: string;
    readonly testHint: string;
    readonly securityNotes: string;
  };
  readonly notifications: {
    readonly title: string;
    readonly hint: string;
    readonly mode: string;
    readonly enabled: string;
    readonly chatId: string;
    readonly publicBaseUrl: string;
    readonly apiBaseUrl: string;
    readonly includeAnswer: string;
    readonly botToken: string;
    readonly proxyUrl: string;
    readonly secretHint: string;
    readonly test: string;
    readonly testHint: string;
    readonly unconfigured: string;
  };
  readonly restart: {
    readonly title: string;
    readonly badge: string;
    readonly hint: string;
    readonly empty: string;
    readonly profileWarnings: string;
  };
  readonly warnings: string;
}

export interface SettingsDialogsProps {
  readonly clear: {
    readonly id: string;
    readonly titleId: string;
    readonly metaId: string;
    readonly bodyId: string;
    readonly formId: string;
    readonly action: string;
    readonly title: string;
    readonly body: string;
    readonly fieldError: string;
    readonly cancel: string;
    readonly submit: string;
  };
}

export interface SettingsInterfaceProps {
  readonly locale: UiLocale;
  readonly fallbackLocale: UiLocale;
  readonly fontInterface: InterfaceFont;
  readonly fontCode: CodeFont;
  readonly codeLigatures: boolean;
}

export interface SettingsProps {
  readonly scope: SettingsScopeProps;
  readonly effective: ResolvedSettings["effective"];
  readonly interface?: SettingsInterfaceProps;
  readonly scoped: Record<string, ScopedValue<unknown>>;
  readonly providerKeys: Record<string, ProviderKeyStatus>;
  readonly gitAuth: ResolvedSettings["gitAuth"];
  readonly gitAuthScoped: GitAuthScoped;
  readonly telegram: ResolvedSettings["telegram"];
  readonly warnings: readonly string[];
  readonly pendingRestart: readonly PendingRestart[];
  readonly notice: Notice | null;
  readonly rows: {
    readonly model: SettingsRowProps;
    readonly webSearch: SettingsRowProps;
    readonly webFetch: SettingsRowProps;
    readonly contextEnabled: SettingsRowProps;
    readonly contextPercent: SettingsRowProps;
    readonly runtimeMemory: SettingsRowProps;
    readonly gitName: SettingsRowProps;
    readonly gitEmail: SettingsRowProps;
  };
  readonly providers: readonly SettingsProviderRowProps[];
  readonly modelProviders: SettingsModelProvidersProps;
  readonly git: SettingsGitProps;
  readonly notifications: SettingsNotificationsProps;
  readonly restart: SettingsRestartProps;
  readonly labels: SettingsLabelsProps;
  readonly dialogs: SettingsDialogsProps;
  /** Client-owned unsaved-form state; server-provided props always start clean. */
  readonly dirty: boolean;
  readonly restartRequired: boolean;
}

/* ------------------------------------------------------------------------- */
/* Target and scope helpers                                                 */
/* ------------------------------------------------------------------------- */

function scopeLabel(scope: SettingsScope, tr: Translate): string {
  const key =
    scope === "global"
      ? "settings.scope.global"
      : scope === "project"
        ? "settings.scope.project"
        : "settings.scope.app";
  return tr(key);
}

export function settingsScopeLabel(
  scope: SettingsScope,
  locale: UiLocale = "en",
  fallbackLocale: UiLocale = "en",
): string {
  return scopeLabel(scope, (key, params, count) =>
    serverT(locale, key, params, count, fallbackLocale),
  );
}

export function applicableSettingsScopes(scope: SettingsScope): SettingsScope[] {
  if (scope === "global") {
    return ["global"];
  }
  return scope === "project" ? ["global", "project"] : ["global", "project", "app"];
}

function scopeValue(value: unknown, tr: Translate): SettingsScope {
  if (value === "global" || value === "project" || value === "app") {
    return value;
  }
  throw new SettingsValidationError(tr("settings.errors.scopeInvalid"));
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function targetFrom(
  source: Record<string, unknown>,
  scope: SettingsScope,
  tr: Translate,
): SettingsTarget {
  const projectId = stringValue(source.projectId ?? source.project);
  const appKey = stringValue(source.appKey ?? source.app);
  if (scope === "global") {
    return {};
  }
  if (scope === "project") {
    if (projectId === undefined || projectId.length === 0) {
      throw new SettingsValidationError(tr("settings.errors.projectIdRequired"));
    }
    return { projectId };
  }
  if (projectId === undefined || projectId.length === 0) {
    throw new SettingsValidationError(tr("settings.errors.appProjectIdRequired"));
  }
  if (appKey === undefined || appKey.length === 0) {
    throw new SettingsValidationError(tr("settings.errors.appKeyRequired"));
  }
  return { projectId, appKey };
}

/** Parse `scope` plus target fields exactly like the legacy settings API. */
export function parseSettingsTarget(
  source: Record<string, unknown>,
  locale: UiLocale = "en",
  fallbackLocale: UiLocale = "en",
): {
  scope: SettingsScope;
  target: SettingsTarget;
} {
  const tr: Translate = (key, params, count) => serverT(locale, key, params, count, fallbackLocale);
  const scope = scopeValue(source.scope, tr);
  return { scope, target: targetFrom(source, scope, tr) };
}

export function settingsPagePath(scope: SettingsScope, target: SettingsTarget): string {
  if (scope === "global") {
    return "/settings";
  }
  if (scope === "project") {
    return `/projects/${encodeURIComponent(target.projectId ?? "")}/settings`;
  }
  return `/projects/${encodeURIComponent(target.projectId ?? "")}/apps/${encodeURIComponent(
    target.appKey ?? "",
  )}/settings`;
}

export function firstAppSettingsPath(site: SiteModel, projectId?: string): string | undefined {
  const project =
    projectId === undefined
      ? site.projects.find((entry) => entry.apps.length > 0)
      : site.projects.find((entry) => entry.id === projectId);
  const app = project?.apps[0];
  if (project === undefined || app === undefined) {
    return undefined;
  }
  return `/projects/${encodeURIComponent(project.id)}/apps/${encodeURIComponent(app.appKey)}/settings`;
}

interface SettingsPageEntities {
  readonly project?: ProjectView;
  readonly app?: RegisteredApp;
}

export function settingsPageEntities(
  site: SiteModel,
  scope: SettingsScope,
  target: SettingsTarget,
): SettingsPageEntities | undefined {
  if (scope === "global") {
    return {};
  }
  const project =
    target.projectId === undefined
      ? undefined
      : site.projects.find((entry) => entry.id === target.projectId);
  if (project === undefined) {
    return undefined;
  }
  if (scope === "project") {
    return { project };
  }
  const app = project.apps.find((entry) => entry.appKey === target.appKey);
  if (app === undefined) {
    return undefined;
  }
  return { project, app };
}

function pendingFor(
  deps: HttpDeps,
  scope: SettingsScope,
  target: SettingsTarget,
): PendingRestart[] {
  const manager = deps.manager;
  if (manager === undefined) {
    return [];
  }
  const pending: PendingRestart[] = [];
  for (const project of deps.getProjects()) {
    if (scope !== "global" && target.projectId !== project.id) {
      continue;
    }
    for (const app of project.service.listApps()) {
      if (scope === "app" && app.appKey !== target.appKey) {
        continue;
      }
      const state = manager.pendingRestart(app.id);
      if (state.pending) {
        pending.push({
          appId: app.id,
          appKey: app.appKey,
          projectId: project.id,
          reasons: state.reasons,
        });
      }
    }
  }
  return pending;
}

const RESTART_REASON_KEYS: Readonly<Record<string, string>> = {
  settings_changed: "settings.restartReasons.settings_changed",
  profile_not_applied: "settings.restartReasons.profile_not_applied",
  applied_state_unknown: "settings.restartReasons.applied_state_unknown",
};

function restartReasonLabel(reason: string, tr: Translate): string {
  const key = RESTART_REASON_KEYS[reason];
  return key === undefined ? reason : tr(key);
}

export function settingsRestartReason(
  reason: string,
  locale: UiLocale = "en",
  fallbackLocale: UiLocale = "en",
): string {
  return restartReasonLabel(reason, (key, params, count) =>
    serverT(locale, key, params, count, fallbackLocale),
  );
}

/* ------------------------------------------------------------------------- */
/* Presentation helpers                                                     */
/* ------------------------------------------------------------------------- */

function formatValue(value: unknown, tr: Translate): string {
  if (value === null || value === undefined) {
    return tr("settings.values.cleared");
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value);
}

function effectiveText(effective: EffectiveValue<unknown>, tr: Translate): string {
  if (effective.state === "default") {
    return effective.value === null
      ? tr("settings.values.notSet")
      : formatValue(effective.value, tr);
  }
  if (effective.state === "cleared") {
    return tr("settings.values.cleared");
  }
  return formatValue(effective.value, tr);
}

function sourceName(source: SettingsScope | "default", tr: Translate): string {
  return source === "default" ? tr("settings.source.default") : scopeLabel(source, tr);
}

function sourceLine(effective: EffectiveValue<unknown>, tr: Translate): string {
  if (effective.state === "cleared" && effective.source !== "default") {
    return tr("settings.source.clearedAt", { scope: scopeLabel(effective.source, tr) });
  }
  if (effective.source === "default") {
    return tr("settings.source.default");
  }
  return tr("settings.source.from", { scope: scopeLabel(effective.source, tr) });
}

function ownValue(
  resolved: ResolvedSettings,
  scope: SettingsScope,
  key: string,
): ScopedValue<unknown> {
  return resolved.scoped[`${scope}:${key}`] ?? { state: "absent", value: null };
}

function stringPrefill(
  scope: SettingsScope,
  own: ScopedValue<unknown>,
  effective: EffectiveValue<unknown>,
  tr: Translate,
): { value: string; placeholder: string } {
  if (own.state === "set" && typeof own.value === "string") {
    return { value: own.value, placeholder: "" };
  }
  const fallback =
    effective.state === "cleared"
      ? tr("settings.values.cleared")
      : effective.value === null
        ? tr("settings.values.notSet")
        : String(effective.value);
  const key =
    scope === "global" ? "settings.placeholder.default" : "settings.placeholder.inherited";
  return { value: "", placeholder: tr(key, { value: fallback }) };
}

export function isWebToolConfig(value: unknown): value is { driver: "builtin" | "deepseek" } {
  if (typeof value !== "object" || value === null || !("driver" in value)) {
    return false;
  }
  const driver = (value as { driver?: unknown }).driver;
  return driver === "builtin" || driver === "deepseek";
}

function ownWebValue(
  resolved: ResolvedSettings,
  scope: SettingsScope,
  key: string,
): { driver: "builtin" | "deepseek"; options?: Record<string, unknown> } | null {
  const own = ownValue(resolved, scope, key);
  return own.state === "set" && isWebToolConfig(own.value)
    ? (own.value as { driver: "builtin" | "deepseek"; options?: Record<string, unknown> })
    : null;
}

function scopeStateLabel(state: SettingsScopeState, tr: Translate): string {
  if (state === "set") {
    return tr("settings.states.set");
  }
  return state === "cleared" ? tr("settings.states.cleared") : tr("settings.states.inherited");
}

function scopeDetailsFor(
  resolved: ResolvedSettings,
  scope: SettingsScope,
  key: string,
  tr: Translate,
): SettingsScopeDetailProps[] {
  if (scope === "global") {
    return [];
  }
  return applicableSettingsScopes(scope).map((entry) => {
    const row = resolved.scoped[`${entry}:${key}`] ?? { state: "absent", value: null };
    return {
      scope: entry,
      label: scopeLabel(entry, tr),
      state: row.state,
      stateLabel: scopeStateLabel(row.state, tr),
      valueText: row.state === "set" ? formatValue(row.value, tr) : null,
    };
  });
}

function inheritAction(options: {
  scope: SettingsScope;
  ownState: SettingsScopeState;
  effective: EffectiveValue<unknown>;
  tr: Translate;
}): SettingsRowActionProps | null {
  if (options.scope === "global") {
    return null;
  }
  if (options.ownState !== "absent") {
    return {
      visible: true,
      enabled: true,
      label: options.tr("settings.rowActions.inherit"),
      confirmLabel: null,
      reason: null,
      warning: null,
    };
  }
  const inherited =
    options.effective.source !== "default" &&
    (options.effective.state === "set" || options.effective.state === "cleared");
  const reason = inherited
    ? options.tr("settings.rowActions.inheritReason", {
        scope: scopeLabel(options.effective.source as SettingsScope, options.tr),
      })
    : options.tr("settings.rowActions.inheritDefault");
  return {
    visible: true,
    enabled: false,
    label: options.tr("settings.rowActions.inherit"),
    confirmLabel: null,
    reason,
    warning: null,
  };
}

function clearAction(options: {
  scope: SettingsScope;
  ownState: SettingsScopeState;
  label: string;
  globalWarning: boolean;
  tr: Translate;
}): SettingsRowActionProps {
  const warning =
    options.scope === "global" && options.globalWarning
      ? options.tr("settings.rowActions.globalClearWarning")
      : null;
  if (options.ownState === "cleared") {
    return {
      visible: true,
      enabled: false,
      label: options.tr("settings.rowActions.clear"),
      confirmLabel: options.label,
      reason: options.tr("settings.rowActions.clearReason"),
      warning,
    };
  }
  return {
    visible: true,
    enabled: true,
    label: options.tr("settings.rowActions.clear"),
    confirmLabel: options.label,
    reason: null,
    warning,
  };
}

function rowActions(options: {
  scope: SettingsScope;
  ownState: SettingsScopeState;
  effective: EffectiveValue<unknown>;
  label: string;
  clearable: boolean;
  globalWarning?: boolean;
  tr: Translate;
}): SettingsRowActionsProps {
  return {
    save: {
      visible: true,
      enabled: true,
      label: options.tr("settings.rowActions.save"),
      confirmLabel: null,
      reason: null,
      warning: null,
    },
    inherit: inheritAction({
      scope: options.scope,
      ownState: options.ownState,
      effective: options.effective,
      tr: options.tr,
    }),
    clear: options.clearable
      ? clearAction({
          scope: options.scope,
          ownState: options.ownState,
          label: options.label,
          globalWarning: options.globalWarning === true,
          tr: options.tr,
        })
      : null,
  };
}

function formProps(
  scope: SettingsScope,
  target: SettingsTarget,
  returnTo: string,
  action: string,
  successNotice: string,
): SettingsFormProps {
  return {
    action,
    method: "post",
    successNotice,
    returnTo,
    hidden: {
      scope,
      projectId: scope === "global" ? null : (target.projectId ?? ""),
      appKey: scope === "app" ? (target.appKey ?? "") : null,
      returnTo,
    },
  };
}

function selectOption(
  value: string,
  label: string,
  selected: boolean,
  disabled = false,
): SettingsSelectOptionProps {
  return { value, label, selected, disabled };
}

function modelProviderWarning(resolved: ResolvedSettings, tr: Translate): string | undefined {
  const model = resolved.effective.llm.model.value;
  if (model === null) {
    return undefined;
  }
  const provider = model.split("/")[0] ?? "";
  const status = resolved.providerKeys[provider];
  if (status === undefined || status.state === "missing") {
    return tr("settings.provider.warningModelMissing", { provider });
  }
  if (status.state === "cleared") {
    return tr("settings.provider.warningModelCleared", { provider });
  }
  if (status.state === "host" && status.authType !== "api") {
    return tr("settings.provider.warningModelHost", { provider, authType: status.authType });
  }
  if (status.state === "error") {
    return tr("settings.provider.warningUnusable", { provider, message: status.message });
  }
  return undefined;
}

function webToolWarning(
  key: string,
  effective: EffectiveValue<{ driver: "builtin" | "deepseek"; options?: { provider?: string } }>,
  resolved: ResolvedSettings,
  tr: Translate,
): string | undefined {
  const value = effective.value;
  if (value === null) {
    return undefined;
  }
  if (value.driver === "builtin") {
    if (key === "web.search" && (process.env.HANSE_OMO_PLUGIN ?? "").trim().length === 0) {
      return tr("settings.provider.warningBuiltinSearch");
    }
    return undefined;
  }
  const provider = value.options?.provider ?? "";
  const status = resolved.providerKeys[provider];
  if (status === undefined || status.state === "missing") {
    return tr("settings.provider.warningWebMissing", { provider });
  }
  if (status.state === "cleared") {
    return tr("settings.provider.warningWebCleared", { provider });
  }
  if (status.state === "host" && status.authType !== "api") {
    return tr("settings.provider.warningWebHost", { provider, authType: status.authType });
  }
  if (status.state === "error") {
    return tr("settings.provider.warningUnusable", { provider, message: status.message });
  }
  return undefined;
}

function providerStatusLabel(status: ProviderKeyStatus, tr: Translate): string {
  switch (status.state) {
    case "set":
      return tr("settings.source.setAt", { scope: scopeLabel(status.source, tr) });
    case "cleared":
      return tr("settings.source.clearedAt", { scope: scopeLabel(status.source, tr) });
    case "host":
      return tr("settings.source.hostAuth", { authType: status.authType });
    case "error":
      return tr("settings.source.errorWithMessage", { message: status.message });
    default:
      return tr("settings.source.missing");
  }
}

function providerSourceLine(status: ProviderKeyStatus, tr: Translate): string {
  if (status.state === "set") {
    return tr("settings.source.from", { scope: scopeLabel(status.source, tr) });
  }
  if (status.state === "cleared") {
    return tr("settings.source.clearedAt", { scope: scopeLabel(status.source, tr) });
  }
  if (status.state === "host") {
    return tr("settings.source.fromHostAuth");
  }
  if (status.state === "error") {
    return tr("settings.source.error");
  }
  return tr("settings.source.default");
}

function providerState(status: ProviderKeyStatus): SettingsProviderRowProps["state"] {
  return status.state;
}

export function providerConfigured(status: ProviderKeyStatus): boolean {
  return status.state === "set" || status.state === "host";
}

function providerUsable(status: ProviderKeyStatus): boolean {
  return status.state === "set" || (status.state === "host" && status.authType === "api");
}

function providerActions(
  status: ProviderKeyStatus,
  scope: SettingsScope,
  provider: string,
  tr: Translate,
): SettingsRowActionsProps {
  const inherit: SettingsRowActionProps | null =
    scope === "global"
      ? null
      : (status.state === "set" || status.state === "cleared") && status.source === scope
        ? {
            visible: true,
            enabled: true,
            label: tr("settings.rowActions.inherit"),
            confirmLabel: null,
            reason: null,
            warning: null,
          }
        : {
            visible: true,
            enabled: false,
            label: tr("settings.rowActions.inherit"),
            confirmLabel: null,
            reason: tr("settings.rowActions.inheritReason", {
              scope:
                status.state === "set" || status.state === "cleared"
                  ? scopeLabel(status.source, tr)
                  : status.state === "host"
                    ? tr("settings.source.hostAuthSource")
                    : tr("settings.source.default"),
            }),
            warning: null,
          };
  const clear: SettingsRowActionProps =
    status.state === "cleared" && status.source === scope
      ? {
          visible: true,
          enabled: false,
          label: tr("settings.rowActions.clear"),
          confirmLabel: tr("settings.rowActions.clearProviderKey", { provider }),
          reason: tr("settings.rowActions.clearReason"),
          warning: null,
        }
      : {
          visible: true,
          enabled: true,
          label: tr("settings.rowActions.clear"),
          confirmLabel: tr("settings.rowActions.clearProviderKey", { provider }),
          reason: null,
          warning: null,
        };
  return {
    save: {
      visible: true,
      enabled: true,
      label: tr("settings.rowActions.save"),
      confirmLabel: null,
      reason: null,
      warning: null,
    },
    inherit,
    clear,
  };
}

function gitAuthPillState(status: GitAuthStatus): SettingsGitCredentialProps["state"] {
  return status.state;
}

function gitAuthSourceLine(status: GitAuthStatus, tr: Translate): string {
  if (status.state === "set") {
    return tr("settings.source.from", { scope: scopeLabel(status.source, tr) });
  }
  if (status.state === "cleared") {
    return tr("settings.source.clearedAt", { scope: scopeLabel(status.source, tr) });
  }
  return tr("settings.source.default");
}

function gitAuthMetadata(status: GitAuthStatus, tr: Translate): string {
  if (status.state === "set" && status.kind === "ssh") {
    return status.publicKey;
  }
  if (status.state === "set" && status.kind === "https") {
    return status.hosts.join(", ");
  }
  if (status.state === "cleared") {
    return tr("settings.values.cleared");
  }
  if (status.state === "error") {
    return tr("settings.values.error");
  }
  return tr("settings.values.notSet");
}

function gitAuthScopeDetails(
  scoped: Record<SettingsScope, GitAuthScopedState>,
  scope: SettingsScope,
  tr: Translate,
): SettingsScopeDetailProps[] {
  if (scope === "global") {
    return [];
  }
  return applicableSettingsScopes(scope).map((entry) => {
    const state = scoped[entry] ?? "absent";
    return {
      scope: entry,
      label: scopeLabel(entry, tr),
      state: state === "absent" ? "absent" : state,
      stateLabel:
        state === "absent"
          ? tr("settings.states.inherited")
          : state === "cleared"
            ? tr("settings.states.cleared")
            : tr("settings.states.set"),
      valueText: null,
    };
  });
}

function providerRowId(provider: string): string {
  return `provider-${encodeURIComponent(provider)}`;
}

/* ------------------------------------------------------------------------- */
/* Labels                                                                   */
/* ------------------------------------------------------------------------- */

function labelsFor(tr: Translate): SettingsLabelsProps {
  const l = (path: string): string => tr(`settings.labels.${path}`);
  return {
    nav: {
      ariaLabel: l("nav.ariaLabel"),
      scopeLabel: l("nav.scopeLabel"),
      sectionsLabel: l("nav.sectionsLabel"),
      scopes: {
        global: tr("settings.scope.global"),
        project: tr("settings.scope.project"),
        app: tr("settings.scope.app"),
        applicationShort: tr("settings.scope.appShort"),
      },
      sections: {
        agent: tr("settings.sections.agent"),
        web: tr("settings.sections.web"),
        context: tr("settings.sections.context"),
        notifications: tr("settings.sections.notifications"),
        git: tr("settings.sections.git"),
        restart: tr("settings.sections.restart"),
        sources: tr("settings.sections.sources"),
        interface: tr("settings.sections.interface"),
      },
    },
    sections: {
      agent: tr("settings.sections.agent"),
      web: tr("settings.sections.web"),
      context: tr("settings.sections.context"),
      notifications: tr("settings.sections.notifications"),
      git: tr("settings.sections.git"),
      restart: tr("settings.sections.restartPending"),
      sources: tr("settings.sections.sources"),
      interface: tr("settings.sections.interface"),
    },
    actions: {
      save: l("actions.save"),
      inherit: l("actions.inherit"),
      clear: l("actions.clear"),
      clearTitle: l("actions.clearTitle"),
      clearBody: l("actions.clearBody"),
      clearConfirm: l("actions.clearConfirm"),
      cancel: l("actions.cancel"),
      restartAgent: l("actions.restartAgent"),
      testConnection: l("actions.testConnection"),
    },
    providers: {
      title: l("providers.title"),
      hint: l("providers.hint"),
      empty: l("providers.empty"),
      addTitle: l("providers.addTitle"),
      keyLabel: l("providers.keyLabel"),
      providerLabel: l("providers.providerLabel"),
      providerPlaceholder: l("providers.providerPlaceholder"),
      changeKey: l("providers.changeKey"),
      masked: l("providers.masked"),
    },
    pickers: {
      chooseModel: l("pickers.chooseModel"),
      modelDialogTitle: l("pickers.modelDialogTitle"),
      providerLabel: l("pickers.providerLabel"),
      searchProviders: l("pickers.searchProviders"),
      searchModels: l("pickers.searchModels"),
      manualEntry: l("pickers.manualEntry"),
      noProviders: l("pickers.noProviders"),
      noModels: l("pickers.noModels"),
      unavailable: l("pickers.unavailable"),
      loading: l("pickers.loading"),
      retry: l("pickers.retry"),
      browseProviders: l("pickers.browseProviders"),
      providerDialogTitle: l("pickers.providerDialogTitle"),
      customBadge: l("pickers.customBadge"),
      contextWindow: l("pickers.contextWindow"),
      attachments: l("pickers.attachments"),
      tools: l("pickers.tools"),
      reasoning: l("pickers.reasoning"),
      close: l("pickers.close"),
    },
    modelProviders: {
      title: l("modelProviders.title"),
      hint: l("modelProviders.hint"),
      empty: l("modelProviders.empty"),
      addTitle: l("modelProviders.addTitle"),
      globalHint: l("modelProviders.globalHint"),
      manage: l("modelProviders.manage"),
      name: l("modelProviders.name"),
      baseUrl: l("modelProviders.baseUrl"),
      models: l("modelProviders.models"),
      modelsHint: l("modelProviders.modelsHint"),
      providerId: l("modelProviders.providerId"),
      providerIdPlaceholder: l("modelProviders.providerIdPlaceholder"),
      namePlaceholder: l("modelProviders.namePlaceholder"),
      baseUrlPlaceholder: l("modelProviders.baseUrlPlaceholder"),
      deleteConfirmPrefix: l("modelProviders.deleteConfirmPrefix"),
      modelsCount: l("modelProviders.modelsCount"),
      modelRow: l("modelProviders.modelRow"),
      modelId: l("modelProviders.modelId"),
      modelName: l("modelProviders.modelName"),
      contextWindow: l("modelProviders.contextWindow"),
      outputLimit: l("modelProviders.outputLimit"),
      inputLimit: l("modelProviders.inputLimit"),
      capabilities: l("modelProviders.capabilities"),
      attachments: l("modelProviders.attachments"),
      reasoning: l("modelProviders.reasoning"),
      toolCalls: l("modelProviders.toolCalls"),
      temperature: l("modelProviders.temperature"),
      cost: l("modelProviders.cost"),
      costInput: l("modelProviders.costInput"),
      costOutput: l("modelProviders.costOutput"),
      addModel: l("modelProviders.addModel"),
      removeModel: l("modelProviders.removeModel"),
      modelIdPlaceholder: l("modelProviders.modelIdPlaceholder"),
      modelNamePlaceholder: l("modelProviders.modelNamePlaceholder"),
      contextWindowPlaceholder: l("modelProviders.contextWindowPlaceholder"),
      outputLimitPlaceholder: l("modelProviders.outputLimitPlaceholder"),
      inputLimitPlaceholder: l("modelProviders.inputLimitPlaceholder"),
      costPlaceholder: l("modelProviders.costPlaceholder"),
    },
    git: {
      title: l("git.title"),
      badge: l("git.badge"),
      noscript: l("git.noscript"),
      user: l("git.user"),
      email: l("git.email"),
      ssh: l("git.ssh"),
      https: l("git.https"),
      key: {
        overline: l("git.key.overline"),
        fingerprint: l("git.key.fingerprint"),
        knownHosts: l("git.key.knownHosts"),
        knownHostsSet: l("git.key.knownHostsSet"),
        knownHostsUnset: l("git.key.knownHostsUnset"),
        allowedHosts: l("git.key.allowedHosts"),
        username: l("git.key.username"),
        cleared: l("git.key.cleared"),
        missing: l("git.key.missing"),
      },
      testApp: l("git.testApp"),
      credentialCheck: l("git.credentialCheck"),
      credentialCheckHint: l("git.credentialCheckHint"),
      appSettings: l("git.appSettings"),
      testHint: l("git.testHint"),
      securityNotes: l("git.securityNotes"),
    },
    notifications: {
      title: l("notifications.title"),
      hint: l("notifications.hint"),
      mode: l("notifications.mode"),
      enabled: l("notifications.enabled"),
      chatId: l("notifications.chatId"),
      publicBaseUrl: l("notifications.publicBaseUrl"),
      apiBaseUrl: l("notifications.apiBaseUrl"),
      includeAnswer: l("notifications.includeAnswer"),
      botToken: l("notifications.botToken"),
      proxyUrl: l("notifications.proxyUrl"),
      secretHint: l("notifications.secretHint"),
      test: l("notifications.test"),
      testHint: l("notifications.testHint"),
      unconfigured: l("notifications.unconfigured"),
    },
    restart: {
      title: l("restart.title"),
      badge: l("restart.badge"),
      hint: l("restart.hint"),
      empty: l("restart.empty"),
      profileWarnings: l("restart.profileWarnings"),
    },
    warnings: l("warnings"),
  };
}

/* ------------------------------------------------------------------------- */
/* Assembly                                                                 */
/* ------------------------------------------------------------------------- */

export interface SettingsBuildInput {
  readonly deps: HttpDeps;
  readonly site: SiteModel;
  readonly scope: SettingsScope;
  readonly target: SettingsTarget;
  readonly notice?: Notice | null;
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
}

export function buildSettingsProps(input: SettingsBuildInput): SettingsProps | undefined {
  const settings = input.deps.settings;
  if (settings === undefined) {
    return undefined;
  }
  const locale = input.locale ?? "en";
  const fallbackLocale = input.fallbackLocale ?? "en";
  const tr: Translate = (key, params, count) => serverT(locale, key, params, count, fallbackLocale);
  const labels = labelsFor(tr);
  const { scope, target, site } = input;
  const entities = settingsPageEntities(site, scope, target);
  if (entities === undefined) {
    return undefined;
  }
  const project = entities.project;
  const app = entities.app;
  const resolved: ResolvedSettings & { pendingRestart: PendingRestart[] } = {
    ...settings.resolve(target),
    pendingRestart: pendingFor(input.deps, scope, target),
  };
  const returnTo = settingsPagePath(scope, target);
  const customProviders: readonly ModelProvider[] = input.deps.modelProviders?.list() ?? [];
  const providerKeyIds = new Set(settings.allProviderIds());

  const title =
    scope === "global"
      ? tr("settings.page.title")
      : scope === "project" && project !== undefined
        ? tr("settings.page.projectTitle", { name: project.name })
        : tr("settings.page.appTitle", { app: app?.appKey ?? "" });
  const description =
    scope === "global"
      ? tr("settings.page.globalDescription")
      : scope === "project"
        ? tr("settings.page.projectDescription", { name: project?.name ?? "" })
        : tr("settings.page.appDescription", { app: app?.appKey ?? "" });
  const breadcrumb =
    scope === "global"
      ? [
          { label: tr("settings.page.breadcrumbWorkbench"), href: "/" },
          { label: tr("settings.page.breadcrumbSettings") },
        ]
      : scope === "project"
        ? [
            { label: tr("settings.page.breadcrumbProjects"), href: "/projects" },
            {
              label: project?.name ?? "",
              href: `/projects/${encodeURIComponent(project?.id ?? "")}`,
            },
            { label: tr("settings.page.breadcrumbSettings") },
          ]
        : [
            { label: tr("settings.page.breadcrumbProjects"), href: "/projects" },
            {
              label: project?.name ?? "",
              href: `/projects/${encodeURIComponent(project?.id ?? "")}`,
            },
            {
              label: app?.appKey ?? "",
              href: `/projects/${encodeURIComponent(project?.id ?? "")}/apps/${encodeURIComponent(app?.appKey ?? "")}`,
            },
            { label: tr("settings.page.breadcrumbSettings") },
          ];

  const projectHref =
    target.projectId === undefined
      ? null
      : `/projects/${encodeURIComponent(target.projectId)}/settings`;
  const appHref =
    target.projectId === undefined || target.appKey === undefined
      ? null
      : `/projects/${encodeURIComponent(target.projectId)}/apps/${encodeURIComponent(target.appKey)}/settings`;
  const skillsHref =
    scope === "global"
      ? "/skills"
      : scope === "project"
        ? `/projects/${encodeURIComponent(target.projectId ?? "")}/skills`
        : `/projects/${encodeURIComponent(target.projectId ?? "")}/apps/${encodeURIComponent(target.appKey ?? "")}/skills`;

  const projects: SettingsProjectOptionProps[] = site.projects.map((entry) => ({
    value: entry.id,
    label: entry.name,
    href: `/projects/${encodeURIComponent(entry.id)}/settings`,
    current: scope === "project" && target.projectId === entry.id,
    projectId: entry.id,
    apps: entry.apps.map((candidate) => ({
      value: `${entry.id}:${candidate.appKey}`,
      label: `${entry.name} / ${candidate.appKey}`,
      href: `/projects/${encodeURIComponent(entry.id)}/apps/${encodeURIComponent(candidate.appKey)}/settings`,
      current:
        scope === "app" && target.projectId === entry.id && target.appKey === candidate.appKey,
      appKey: candidate.appKey,
    })),
  }));

  const scopeProps: SettingsScopeProps = {
    scope,
    scopeLabel: scopeLabel(scope, tr),
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    appKey: app?.appKey ?? null,
    appId: app?.id ?? null,
    href: returnTo,
    settingsHref: returnTo,
    skillsHref,
    title,
    description,
    breadcrumb,
    nav: {
      globalHref: "/settings",
      projectHref,
      appHref,
      projectCurrent: scope === "project",
      appCurrent: scope === "app",
      projectShortLabel: tr("settings.scope.project"),
      appShortLabel: tr("settings.scope.app"),
    },
    hrefs: {
      global: "/settings",
      project: projectHref,
      app: appHref,
    },
    projects,
  };

  const modelEffective = resolved.effective.llm.model;
  const searchEffective = resolved.effective.web.search;
  const fetchEffective = resolved.effective.web.fetch;
  const enabledEffective = resolved.effective.context.autoCompact.enabled;
  const percentEffective = resolved.effective.context.autoCompact.percent;
  const gitNameEffective = resolved.effective.git.user.name;
  const gitEmailEffective = resolved.effective.git.user.email;
  const modelWarning = modelProviderWarning(resolved, tr);

  const modelRow = buildRow({
    id: "setting-llm-model",
    key: "llm.model",
    title: tr("settings.rows.model.title"),
    hint: tr("settings.rows.model.hint"),
    kind: "model",
    scope,
    target,
    resolved,
    effective: modelEffective,
    warnings: modelWarning === undefined ? [] : [modelWarning],
    effectiveText: effectiveText(modelEffective, tr),
    clearable: false,
    text: {
      value: stringPrefill(scope, ownValue(resolved, scope, "llm.model"), modelEffective, tr).value,
      placeholder: stringPrefill(scope, ownValue(resolved, scope, "llm.model"), modelEffective, tr)
        .placeholder,
      required: true,
      autocomplete: "off",
      listId: modelOptions(customProviders).length === 0 ? null : "model-options",
      options: modelOptions(customProviders),
    },
    returnTo: `${returnTo}#setting-llm-model`,
    errorSlotId: "setting-llm-model-error",
    tr,
  });

  const searchRow = buildWebRow({
    id: "setting-web-search",
    key: "web.search",
    title: tr("settings.rows.webSearch.title"),
    hint: tr("settings.rows.webSearch.hint"),
    effective: searchEffective as EffectiveValue<{
      driver: "builtin" | "deepseek";
      options?: Record<string, unknown>;
    }>,
    resolved,
    scope,
    target,
    returnTo,
    warning: webToolWarning(
      "web.search",
      searchEffective as EffectiveValue<{
        driver: "builtin" | "deepseek";
        options?: { provider?: string };
      }>,
      resolved,
      tr,
    ),
    tr,
  });

  const fetchRow = buildWebRow({
    id: "setting-web-fetch",
    key: "web.fetch",
    title: tr("settings.rows.webFetch.title"),
    hint: tr("settings.rows.webFetch.hint"),
    effective: fetchEffective as EffectiveValue<{
      driver: "builtin" | "deepseek";
      options?: Record<string, unknown>;
    }>,
    resolved,
    scope,
    target,
    returnTo,
    warning: webToolWarning(
      "web.fetch",
      fetchEffective as EffectiveValue<{
        driver: "builtin" | "deepseek";
        options?: { provider?: string };
      }>,
      resolved,
      tr,
    ),
    tr,
  });

  const enabledRow = buildEnabledRow({
    scope,
    target,
    resolved,
    effective: enabledEffective,
    returnTo,
    tr,
  });
  const percentRow = buildPercentRow({
    scope,
    target,
    resolved,
    effective: percentEffective,
    returnTo,
    tr,
  });
  const runtimeMemoryRow = buildRuntimeMemoryRow({
    scope,
    target,
    resolved,
    effective: resolved.effective.runtime.memoryMb,
    returnTo,
    tr,
  });
  const gitNameRow = buildIdentityRow({
    key: "git.user.name",
    id: "setting-git-user-name",
    rowId: "git-identity-name",
    inputId: "git-user-name",
    title: tr("settings.rows.gitName.title"),
    scope,
    target,
    resolved,
    effective: gitNameEffective,
    returnTo,
    tr,
  });
  const gitEmailRow = buildIdentityRow({
    key: "git.user.email",
    id: "setting-git-user-email",
    rowId: "git-identity-email",
    inputId: "git-user-email",
    title: tr("settings.rows.gitEmail.title"),
    scope,
    target,
    resolved,
    effective: gitEmailEffective,
    returnTo,
    tr,
  });

  const providerEntries = Object.entries(resolved.providerKeys).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const providers: SettingsProviderRowProps[] = providerEntries.map(
    ([provider, status], index) => ({
      provider,
      status,
      state: providerState(status),
      configured: providerConfigured(status),
      usable: providerUsable(status),
      masked: labels.providers.masked,
      effectiveText: providerStatusLabel(status, tr),
      sourceLine: providerSourceLine(status, tr),
      warning: status.state === "error" ? status.message : null,
      rowId: providerRowId(provider),
      errorSlotId: `provider-error-${index}`,
      actions: providerActions(status, scope, provider, tr),
      form: formProps(
        scope,
        target,
        `${returnTo}#providers`,
        "/api/settings/provider",
        tr("settings.notices.providerKeyUpdated"),
      ),
    }),
  );

  const modelProviders: SettingsModelProvidersProps = {
    providers: customProviders.map((provider, index) => {
      const keyStatus = resolved.providerKeys[provider.id] ?? ({ state: "missing" } as const);
      return {
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        models: provider.models,
        warnings: [
          ...collisionWarnings(provider.id, providerKeyIds),
          ...providerBaseUrlWarnings(provider.baseUrl),
        ],
        key: {
          status: keyStatus,
          state: providerState(keyStatus),
          label: providerStatusLabel(keyStatus, tr),
          masked: labels.providers.masked,
        },
        rowId: `custom-provider-${encodeURIComponent(provider.id)}`,
        nameInputId: `custom-provider-name-${index}`,
        urlInputId: `custom-provider-url-${index}`,
        errorId: `custom-provider-error-${index}`,
        actions: {
          update: "/api/settings/model-providers",
          delete: "/api/settings/model-providers",
          returnTo: "/settings#custom-providers",
        },
      };
    }),
    count: customProviders.length,
    add: {
      action: "/api/settings/model-providers",
      returnTo: "/settings#custom-providers",
      errorId: "custom-provider-add-error",
    },
    manageHref: "/settings#custom-providers",
  };

  const git = buildGitProps({
    scope,
    target,
    resolved,
    returnTo,
    testAppPath: scope === "app" ? null : (firstAppSettingsPath(site, project?.id) ?? null),
    labels,
    tr,
  });

  const notifications = buildNotificationsProps({
    scope,
    target,
    resolved,
    returnTo,
    labels,
    tr,
  });
  const preferences = settings.uiPreferences();

  const profileWarnings =
    scope === "app" && app !== undefined ? (input.deps.manager?.profileWarnings(app.id) ?? []) : [];
  const restart: SettingsRestartProps = {
    pending: resolved.pendingRestart.map((entry) => ({
      appId: entry.appId,
      appKey: entry.appKey,
      projectId: entry.projectId,
      reasons: entry.reasons,
      reasonLabels: entry.reasons.map((reason) => restartReasonLabel(reason, tr)),
      href: `/projects/${encodeURIComponent(entry.projectId)}/apps/${encodeURIComponent(entry.appKey)}`,
      restartAction: `/api/apps/${encodeURIComponent(entry.appKey)}/restart?project=${encodeURIComponent(entry.projectId)}`,
      returnTo,
    })),
    restartRequired: resolved.pendingRestart.length > 0,
    profileWarnings,
    returnTo,
    hint: labels.restart.hint,
  };

  return {
    scope: scopeProps,
    effective: resolved.effective,
    ...(scope === "global"
      ? {
          interface: {
            locale: preferences.locale,
            fallbackLocale: preferences.fallbackLocale,
            fontInterface: preferences.fontInterface,
            fontCode: preferences.fontCode,
            codeLigatures: preferences.codeLigatures,
          },
        }
      : {}),
    scoped: resolved.scoped,
    providerKeys: resolved.providerKeys,
    gitAuth: resolved.gitAuth,
    gitAuthScoped: resolved.gitAuthScoped,
    telegram: resolved.telegram,
    warnings: resolved.warnings,
    pendingRestart: resolved.pendingRestart,
    notice: input.notice ?? null,
    rows: {
      model: modelRow,
      webSearch: searchRow,
      webFetch: fetchRow,
      contextEnabled: enabledRow,
      contextPercent: percentRow,
      runtimeMemory: runtimeMemoryRow,
      gitName: gitNameRow,
      gitEmail: gitEmailRow,
    },
    providers,
    modelProviders,
    git,
    notifications,
    restart,
    labels,
    dialogs: {
      clear: {
        id: "settings-clear-dialog",
        titleId: "settings-clear-title",
        metaId: "settings-clear-meta",
        bodyId: "settings-clear-body",
        formId: "settings-clear-form",
        action: "/api/settings",
        title: labels.actions.clearTitle,
        body: labels.actions.clearBody,
        fieldError: "field-error",
        cancel: labels.actions.cancel,
        submit: labels.actions.clearConfirm,
      },
    },
    dirty: false,
    restartRequired: resolved.pendingRestart.length > 0,
  };
}

function modelOptions(providers: readonly ModelProvider[]): string[] {
  return [
    ...new Set(
      providers.flatMap((provider) => provider.models.map((model) => `${provider.id}/${model.id}`)),
    ),
  ].sort();
}

function prefixedPlaceholder(scope: SettingsScope, value: string, tr: Translate): string {
  const key =
    scope === "global" ? "settings.placeholder.default" : "settings.placeholder.inherited";
  return tr(key, { value });
}

function driverLabel(id: string, fallback: string, tr: Translate): string {
  if (id === "builtin") {
    return tr("settings.web.driver.builtin");
  }
  if (id === "deepseek") {
    return tr("settings.web.driver.deepseek");
  }
  return fallback;
}

function driverFieldLabel(name: string, fallback: string, tr: Translate): string {
  switch (name) {
    case "provider":
      return tr("settings.web.field.provider");
    case "count":
      return tr("settings.web.field.count");
    case "needContent":
      return tr("settings.web.field.needContent");
    case "timeoutMs":
      return tr("settings.web.field.timeoutMs");
    case "maxContentChars":
      return tr("settings.web.field.maxContentChars");
    default:
      return fallback;
  }
}

function buildRow(options: {
  id: string;
  key: string;
  title: string;
  hint: string | null;
  kind: SettingsRowKind;
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<unknown>;
  warnings: readonly string[];
  effectiveText: string;
  clearable: boolean;
  globalWarning?: boolean;
  text?: SettingsTextControlProps;
  select?: SettingsSelectControlProps;
  number?: SettingsNumberControlProps;
  driver?: SettingsDriverControlProps;
  inheritedNote?: string | null;
  returnTo: string;
  errorSlotId: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, options.key);
  const line = sourceLine(options.effective, options.tr);
  return {
    id: options.id,
    key: options.key,
    title: options.title,
    hint: options.hint,
    kind: options.kind,
    effective: {
      value: options.effective.value,
      state: options.effective.state,
      source: options.effective.source,
      sources: options.effective.sources,
      text: options.effectiveText,
      sourceLine: line,
    },
    effectiveText: options.effectiveText,
    sourceLine: line,
    own,
    warnings: options.warnings,
    scopeDetails: scopeDetailsFor(options.resolved, options.scope, options.key, options.tr),
    actions: rowActions({
      scope: options.scope,
      ownState: own.state,
      effective: options.effective,
      label: options.title,
      clearable: options.clearable,
      globalWarning: options.globalWarning === true,
      tr: options.tr,
    }),
    form: formProps(
      options.scope,
      options.target,
      options.returnTo,
      "/api/settings",
      options.tr("settings.notices.saved"),
    ),
    text: options.text ?? null,
    select: options.select ?? null,
    number: options.number ?? null,
    driver: options.driver ?? null,
    inheritedNote: options.inheritedNote ?? null,
    errorSlotId: options.errorSlotId,
  };
}

function buildWebRow(options: {
  id: string;
  key: string;
  title: string;
  hint: string;
  effective: EffectiveValue<{ driver: "builtin" | "deepseek"; options?: Record<string, unknown> }>;
  resolved: ResolvedSettings;
  scope: SettingsScope;
  target: SettingsTarget;
  returnTo: string;
  warning: string | undefined;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, options.key);
  const current = ownWebValue(options.resolved, options.scope, options.key);
  const driver = current?.driver;
  const placeholder =
    driver === undefined
      ? selectOption("", options.tr("settings.web.chooseDriver"), true, true)
      : null;
  const choices = webDriverDefinitions.map((definition) =>
    selectOption(
      definition.id,
      driverLabel(definition.id, definition.label, options.tr),
      driver === definition.id,
    ),
  );
  const options_ =
    (current as { driver: "builtin" | "deepseek"; options?: Record<string, unknown> } | null)
      ?.options ?? {};
  const deepseekVisible = driver === "deepseek";
  const fields: SettingsDriverFieldProps[] = DEEPSEEK_FIELDS.map((field) => {
    const raw = options_[field.name];
    return {
      name: field.name,
      label: driverFieldLabel(field.name, field.label, options.tr),
      type: field.type === "checkbox" ? "checkbox" : field.type === "number" ? "number" : "text",
      min: field.min ?? null,
      max: field.max ?? null,
      placeholder: field.placeholder ?? null,
      value: field.type === "checkbox" ? "1" : raw === undefined ? "" : String(raw),
      checked: field.type === "checkbox" && raw === true,
      required: field.required === true && deepseekVisible,
    };
  });
  const effectiveValue = options.effective.value;
  const effectiveTextValue =
    effectiveValue === null ? effectiveText(options.effective, options.tr) : effectiveValue.driver;
  const inheritedNote =
    options.scope !== "global" && own.state === "absent" && options.effective.value !== null
      ? options.tr("settings.web.inheritedNote", {
          driver: options.effective.value.driver,
          source: sourceName(options.effective.source, options.tr),
        })
      : null;
  return buildRow({
    id: options.id,
    key: options.key,
    title: options.title,
    hint: options.hint,
    kind: "web",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: options.warning === undefined ? [] : [options.warning],
    effectiveText: effectiveTextValue,
    clearable: true,
    globalWarning: true,
    driver: {
      options: choices,
      placeholder,
      fields,
      showFields: deepseekVisible,
    },
    inheritedNote,
    returnTo: `${options.returnTo}#${options.key.replace(/\./g, "-")}`,
    errorSlotId: `${options.id}-error`,
    tr: options.tr,
  });
}

function buildEnabledRow(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<boolean>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, "context.auto_compact.enabled");
  const prefill =
    own.state === "set" && typeof own.value === "boolean" ? (own.value ? "true" : "false") : "";
  const onLabel = options.tr("settings.values.on");
  const offLabel = options.tr("settings.values.off");
  const placeholder =
    prefill.length > 0
      ? null
      : selectOption(
          "",
          prefixedPlaceholder(
            options.scope,
            options.effective.value === true ? onLabel : offLabel,
            options.tr,
          ),
          true,
          true,
        );
  return buildRow({
    id: "setting-context-auto-compact",
    key: "context.auto_compact.enabled",
    title: options.tr("settings.rows.contextEnabled.title"),
    hint: options.tr("settings.rows.contextEnabled.hint"),
    kind: "context-enabled",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText: options.effective.value === true ? onLabel : offLabel,
    clearable: false,
    select: {
      options: [
        selectOption("true", onLabel, prefill === "true"),
        selectOption("false", offLabel, prefill === "false"),
      ],
      placeholder,
    },
    returnTo: `${options.returnTo}#setting-context-auto-compact`,
    errorSlotId: "setting-context-auto-compact-error",
    tr: options.tr,
  });
}

function buildPercentRow(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<number>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, "context.auto_compact.percent");
  const value = own.state === "set" && typeof own.value === "number" ? String(own.value) : "";
  const effectivePercent = options.effective.value ?? 80;
  const placeholder =
    value.length > 0 ? "" : prefixedPlaceholder(options.scope, `${effectivePercent}%`, options.tr);
  return buildRow({
    id: "setting-context-auto-compact-percent",
    key: "context.auto_compact.percent",
    title: options.tr("settings.rows.contextPercent.title"),
    hint: options.tr("settings.rows.contextPercent.hint"),
    kind: "context-percent",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText:
      options.effective.value === null
        ? effectiveText(options.effective, options.tr)
        : `${options.effective.value}%`,
    clearable: false,
    number: { value, placeholder, min: 1, max: 99, step: 1, required: true },
    returnTo: `${options.returnTo}#setting-context-auto-compact-percent`,
    errorSlotId: "setting-context-auto-compact-percent-error",
    tr: options.tr,
  });
}

function buildRuntimeMemoryRow(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<number>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, "runtime.memory_mb");
  const value = own.state === "set" && typeof own.value === "number" ? String(own.value) : "";
  const effectiveMb = options.effective.value ?? DEFAULT_APP_MEMORY_MB;
  const unit = options.tr("settings.units.mb");
  const placeholder =
    value.length > 0
      ? ""
      : prefixedPlaceholder(options.scope, `${effectiveMb} ${unit}`, options.tr);
  return buildRow({
    id: "setting-runtime-memory",
    key: "runtime.memory_mb",
    title: options.tr("settings.rows.runtimeMemory.title"),
    hint: options.tr("settings.rows.runtimeMemory.hint"),
    kind: "runtime-memory",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText:
      options.effective.value === null
        ? effectiveText(options.effective, options.tr)
        : `${options.effective.value} ${unit}`,
    clearable: false,
    number: { value, placeholder, min: 128, max: 65536, step: 1, required: true },
    returnTo: `${options.returnTo}#setting-runtime-memory`,
    errorSlotId: "setting-runtime-memory-error",
    tr: options.tr,
  });
}

function buildIdentityRow(options: {
  key: "git.user.name" | "git.user.email";
  id: string;
  rowId: string;
  inputId: string;
  title: string;
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<string | null>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, options.key);
  const prefill = stringPrefill(options.scope, own, options.effective, options.tr);
  return {
    ...buildRow({
      id: options.id,
      key: options.key,
      title: options.title,
      hint: null,
      kind: "git-identity",
      scope: options.scope,
      target: options.target,
      resolved: options.resolved,
      effective: options.effective,
      warnings: [],
      effectiveText: effectiveText(options.effective, options.tr),
      clearable: true,
      text: {
        value: prefill.value,
        placeholder: prefill.placeholder,
        required: false,
        autocomplete: "off",
        listId: null,
        options: [],
      },
      returnTo: `${options.returnTo}#${options.rowId}`,
      errorSlotId: `${options.rowId}-error`,
      tr: options.tr,
    }),
    id: options.id,
  };
}

function notificationModeLabel(value: NotificationMode | null, tr: Translate): string {
  if (value === "off") {
    return tr("settings.notificationRows.modes.off");
  }
  return value === "attention"
    ? tr("settings.notificationRows.modes.attention")
    : tr("settings.notificationRows.modes.all");
}

function telegramSecretText(status: SecretStatus, tr: Translate): string {
  if (status.state === "set") {
    return tr("settings.source.setAt", { scope: scopeLabel(status.source, tr) });
  }
  if (status.state === "cleared") {
    return tr("settings.source.clearedAt", { scope: scopeLabel(status.source, tr) });
  }
  return tr("settings.values.notSet");
}

function telegramSecretSourceLine(status: SecretStatus, tr: Translate): string {
  if (status.state === "set") {
    return tr("settings.source.from", { scope: scopeLabel(status.source, tr) });
  }
  if (status.state === "cleared") {
    return tr("settings.source.clearedAt", { scope: scopeLabel(status.source, tr) });
  }
  return tr("settings.values.notSet");
}

function buildNotificationModeRow(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<NotificationMode>;
  returnTo: string;
  labels: SettingsLabelsProps;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, "notifications.mode");
  const current = own.state === "set" && typeof own.value === "string" ? own.value : undefined;
  const offLabel = options.tr("settings.notificationRows.modes.off");
  const attentionLabel = options.tr("settings.notificationRows.modes.attention");
  const allLabel = options.tr("settings.notificationRows.modes.all");
  const placeholder =
    current === undefined
      ? selectOption(
          "",
          prefixedPlaceholder(
            options.scope,
            notificationModeLabel(options.effective.value, options.tr),
            options.tr,
          ),
          true,
          true,
        )
      : null;
  return buildRow({
    id: "setting-notifications-mode",
    key: "notifications.mode",
    title: options.labels.notifications.mode,
    hint: options.tr("settings.notificationRows.modeHint"),
    kind: "notification-mode",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText: notificationModeLabel(options.effective.value, options.tr),
    clearable: true,
    select: {
      options: [
        selectOption("off", offLabel, current === "off"),
        selectOption("attention", attentionLabel, current === "attention"),
        selectOption("all", allLabel, current === "all"),
      ],
      placeholder,
    },
    returnTo: `${options.returnTo}#setting-notifications-mode`,
    errorSlotId: "setting-notifications-mode-error",
    tr: options.tr,
  });
}

function buildNotificationBooleanRow(options: {
  key: string;
  id: string;
  title: string;
  hint: string;
  kind: "notification-enabled" | "notification-include-answer";
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<boolean>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, options.key);
  const prefill =
    own.state === "set" && typeof own.value === "boolean" ? (own.value ? "true" : "false") : "";
  const enabled = options.effective.value === true;
  const onLabel = options.tr("settings.values.on");
  const offLabel = options.tr("settings.values.off");
  const placeholder =
    prefill.length > 0
      ? null
      : selectOption(
          "",
          prefixedPlaceholder(options.scope, enabled ? onLabel : offLabel, options.tr),
          true,
          true,
        );
  return buildRow({
    id: options.id,
    key: options.key,
    title: options.title,
    hint: options.hint,
    kind: options.kind,
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText: enabled ? onLabel : offLabel,
    clearable: true,
    select: {
      options: [
        selectOption("true", onLabel, prefill === "true"),
        selectOption("false", offLabel, prefill === "false"),
      ],
      placeholder,
    },
    returnTo: `${options.returnTo}#${options.id}`,
    errorSlotId: `${options.id}-error`,
    tr: options.tr,
  });
}

function buildNotificationTextRow(options: {
  key: string;
  id: string;
  title: string;
  hint: string;
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  effective: EffectiveValue<string>;
  returnTo: string;
  tr: Translate;
}): SettingsRowProps {
  const own = ownValue(options.resolved, options.scope, options.key);
  const prefill = stringPrefill(options.scope, own, options.effective, options.tr);
  return buildRow({
    id: options.id,
    key: options.key,
    title: options.title,
    hint: options.hint,
    kind: "notification-text",
    scope: options.scope,
    target: options.target,
    resolved: options.resolved,
    effective: options.effective,
    warnings: [],
    effectiveText: effectiveText(options.effective, options.tr),
    clearable: true,
    text: {
      value: prefill.value,
      placeholder: prefill.placeholder,
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
    returnTo: `${options.returnTo}#${options.id}`,
    errorSlotId: `${options.id}-error`,
    tr: options.tr,
  });
}

function telegramSecretProps(options: {
  field: "bot_token" | "proxy_url";
  label: string;
  status: SecretStatus;
  scope: SettingsScope;
  target: SettingsTarget;
  returnTo: string;
  labels: SettingsLabelsProps;
  tr: Translate;
}): SettingsTelegramSecretProps {
  return {
    field: options.field,
    label: options.label,
    status: options.status,
    state: options.status.state,
    configured: options.status.state === "set",
    masked: options.labels.providers.masked,
    effectiveText: telegramSecretText(options.status, options.tr),
    sourceLine: telegramSecretSourceLine(options.status, options.tr),
    actions: providerActions(options.status, options.scope, options.label, options.tr),
    form: formProps(
      options.scope,
      options.target,
      `${options.returnTo}#telegram-${options.field}`,
      "/api/settings/telegram",
      options.tr("settings.notices.telegramSecretUpdated"),
    ),
  };
}

function buildNotificationsProps(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  returnTo: string;
  labels: SettingsLabelsProps;
  tr: Translate;
}): SettingsNotificationsProps {
  const effective = options.resolved.effective.notifications;
  const enabled = effective.telegram.enabled.value === true;
  const chatId = effective.telegram.chatId.value;
  const configured =
    options.resolved.telegram.botToken.state === "set" && chatId !== null && chatId.length > 0;
  return {
    enabled,
    configured,
    warning: enabled && !configured ? options.labels.notifications.unconfigured : null,
    locale: {
      value: normalizeUiLocale(effective.telegram.locale.value ?? "en"),
    },
    rows: {
      mode: buildNotificationModeRow({
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.mode,
        returnTo: options.returnTo,
        labels: options.labels,
        tr: options.tr,
      }),
      telegramEnabled: buildNotificationBooleanRow({
        key: "notifications.telegram.enabled",
        id: "setting-notifications-telegram-enabled",
        title: options.labels.notifications.enabled,
        hint: options.tr("settings.notificationRows.telegramEnabledHint"),
        kind: "notification-enabled",
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.telegram.enabled,
        returnTo: options.returnTo,
        tr: options.tr,
      }),
      chatId: buildNotificationTextRow({
        key: "notifications.telegram.chat_id",
        id: "setting-notifications-chat-id",
        title: options.labels.notifications.chatId,
        hint: options.tr("settings.notificationRows.chatIdHint"),
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.telegram.chatId,
        returnTo: options.returnTo,
        tr: options.tr,
      }),
      publicBaseUrl: buildNotificationTextRow({
        key: "notifications.public_base_url",
        id: "setting-notifications-public-base-url",
        title: options.labels.notifications.publicBaseUrl,
        hint: options.tr("settings.notificationRows.publicBaseUrlHint"),
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.publicBaseUrl,
        returnTo: options.returnTo,
        tr: options.tr,
      }),
      apiBaseUrl: buildNotificationTextRow({
        key: "notifications.telegram.api_base_url",
        id: "setting-notifications-api-base-url",
        title: options.labels.notifications.apiBaseUrl,
        hint: options.tr("settings.notificationRows.apiBaseUrlHint"),
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.telegram.apiBaseUrl,
        returnTo: options.returnTo,
        tr: options.tr,
      }),
      includeAnswer: buildNotificationBooleanRow({
        key: "notifications.include_answer",
        id: "setting-notifications-include-answer",
        title: options.labels.notifications.includeAnswer,
        hint: options.tr("settings.notificationRows.includeAnswerHint"),
        kind: "notification-include-answer",
        scope: options.scope,
        target: options.target,
        resolved: options.resolved,
        effective: effective.includeAnswer,
        returnTo: options.returnTo,
        tr: options.tr,
      }),
    },
    secrets: {
      botToken: telegramSecretProps({
        field: "bot_token",
        label: options.labels.notifications.botToken,
        status: options.resolved.telegram.botToken,
        scope: options.scope,
        target: options.target,
        returnTo: options.returnTo,
        labels: options.labels,
        tr: options.tr,
      }),
      proxyUrl: telegramSecretProps({
        field: "proxy_url",
        label: options.labels.notifications.proxyUrl,
        status: options.resolved.telegram.proxyUrl,
        scope: options.scope,
        target: options.target,
        returnTo: options.returnTo,
        labels: options.labels,
        tr: options.tr,
      }),
    },
    test: {
      action: "/api/settings/telegram/test",
      returnTo: options.returnTo,
      errorId: "telegram-test-error",
      label: options.labels.notifications.test,
      hint: options.labels.notifications.testHint,
    },
  };
}

function buildGitProps(options: {
  scope: SettingsScope;
  target: SettingsTarget;
  resolved: ResolvedSettings;
  returnTo: string;
  testAppPath: string | null;
  labels: SettingsLabelsProps;
  tr: Translate;
}): SettingsGitProps {
  const credential = (kind: GitAuthKind, title: string): SettingsGitCredentialProps => {
    const status = options.resolved.gitAuth[kind];
    const scoped = options.resolved.gitAuthScoped[kind];
    const scopedState = scoped[options.scope] ?? "absent";
    const inheritReason =
      options.scope === "global" || scopedState !== "absent"
        ? null
        : status.state === "set" || status.state === "cleared"
          ? options.tr("settings.rowActions.inheritReason", {
              scope: scopeLabel(status.source, options.tr),
            })
          : options.tr("settings.rowActions.noCredential");
    const clearReason =
      scopedState === "cleared" ? options.tr("settings.rowActions.clearReason") : null;
    const allowTest = options.scope === "app";
    return {
      kind,
      title,
      status,
      state: gitAuthPillState(status),
      configured: status.state === "set",
      hasSecret: status.state === "set",
      masked: options.labels.providers.masked,
      effectiveText: gitAuthMetadata(status, options.tr),
      sourceLine: gitAuthSourceLine(status, options.tr),
      scopedState,
      scoped,
      scopeDetails: gitAuthScopeDetails(scoped, options.scope, options.tr),
      allowTest,
      inheritReason,
      clearReason,
      details: {
        publicKey: status.state === "set" && status.kind === "ssh" ? status.publicKey : null,
        fingerprint: status.state === "set" && status.kind === "ssh" ? status.fingerprint : null,
        hasKnownHosts:
          status.state === "set" && status.kind === "ssh" ? status.hasKnownHosts : null,
        hosts: status.state === "set" && status.kind === "https" ? status.hosts : null,
        username: status.state === "set" && status.kind === "https" ? status.username : null,
        error: status.state === "error" ? status.message : null,
      },
      actions: {
        action: "/api/settings/git",
        test: allowTest ? "/api/settings/git" : null,
        allowTest,
      },
      form: formProps(
        options.scope,
        options.target,
        `${options.returnTo}#setting-git-${kind}`,
        "/api/settings/git",
        options.tr("settings.notices.saved"),
      ),
    };
  };
  return {
    identity: [],
    ssh: credential("ssh", options.labels.git.ssh),
    https: credential("https", options.labels.git.https),
    testAppPath: options.testAppPath,
    testCheck: {
      hint:
        options.scope === "app"
          ? options.labels.git.testHint
          : options.labels.git.credentialCheckHint,
      href: options.scope === "app" ? null : options.testAppPath,
    },
    securityNotes: options.labels.git.securityNotes,
  };
}
