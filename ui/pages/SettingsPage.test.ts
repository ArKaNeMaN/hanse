import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { chooseTargetOption, openTargetSelector } from "../../test/ui/target-selector.js";
import { ApiError } from "../api.js";
import type { BootPayload } from "../boot.js";
import type {
  SettingsGitCredentialProps,
  SettingsLabelsProps,
  SettingsProps,
  SettingsRowProps,
  SettingsScope,
  SettingsScopeProps,
  SettingsTelegramSecretProps,
} from "../settings-types.js";
import { useToastStore } from "../stores/toasts.js";
import SettingsPage from "./SettingsPage.vue";

const mocks = vi.hoisted(() => ({
  apiQuery: vi.fn(),
  apiMutation: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiQuery: mocks.apiQuery, apiMutation: mocks.apiMutation };
});

const PUBLIC_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEUyRUZpeHR1cmU e2e@example.test";
const PROVIDER_SECRET = "sentinel-provider-secret";
const HTTPS_TOKEN = "sentinel-https-token";
const PRIVATE_KEY = "sentinel-private-key";

const LABELS: SettingsLabelsProps = {
  nav: {
    ariaLabel: "Settings",
    scopeLabel: "Settings scope",
    sectionsLabel: "Settings sections",
    scopes: { global: "Global", project: "Project", app: "Application", applicationShort: "App" },
    sections: {
      agent: "Agent",
      web: "Web tools",
      context: "Context",
      notifications: "Notifications",
      git: "Git",
      sources: "Skill sources",
      restart: "Restart",
    },
  },
  sections: {
    agent: "Agent",
    web: "Web tools",
    context: "Context",
    notifications: "Notifications",
    git: "Git",
    sources: "Skill sources",
    restart: "Restart & pending",
  },
  actions: {
    save: "Save override",
    inherit: "Use inherited",
    clear: "Clear at this scope",
    clearTitle: "Clear setting at this scope?",
    clearBody: "Wider scopes will no longer apply.",
    clearConfirm: "Clear setting",
    cancel: "Cancel",
    restartAgent: "Restart agent",
    testConnection: "Test connection",
  },
  providers: {
    title: "Providers",
    hint: "Keys are encrypted at rest and never shown again.",
    empty: "No providers are referenced.",
    addTitle: "Add provider key",
    keyLabel: "API key",
    providerLabel: "Provider",
    providerPlaceholder: "deepseek",
    changeKey: "Change key",
    masked: "Not shown",
  },
  pickers: {
    chooseModel: "Choose model",
    modelDialogTitle: "Choose a model",
    providerLabel: "Provider",
    searchProviders: "Search providers",
    searchModels: "Search models",
    manualEntry: "Enter manually",
    noProviders:
      "No providers have a configured credential at this scope. Add a provider key below or enter the model manually.",
    noModels: "No models found for this provider.",
    unavailable: "The model catalog is unavailable. Only custom providers are shown.",
    loading: "Loading...",
    retry: "Retry",
    browseProviders: "Browse providers",
    providerDialogTitle: "Choose a provider",
    customBadge: "Custom",
    contextWindow: "Context",
    attachments: "Attachments",
    tools: "Tools",
    reasoning: "Reasoning",
    close: "Close",
  },
  modelProviders: {
    title: "Custom model providers",
    hint: "Global OpenAI-compatible endpoints.",
    empty: "No custom providers yet.",
    addTitle: "Add custom provider",
    globalHint: "Custom model providers are global.",
    manage: "Manage in Global settings",
    name: "Name",
    baseUrl: "Base URL",
    models: "Models",
    modelsHint: "One row per model. Context and max output are required token limits.",
    providerId: "Provider id",
    providerIdPlaceholder: "llm-lan",
    namePlaceholder: "LLM LAN",
    baseUrlPlaceholder: "http://gateway.example:4000/v1",
    deleteConfirmPrefix: "Delete provider",
    modelsCount: "models",
    modelRow: "Model",
    modelId: "Model id",
    modelName: "Display name",
    contextWindow: "Context window (tokens)",
    outputLimit: "Max output (tokens)",
    inputLimit: "Max input (tokens)",
    capabilities: "Capabilities",
    attachments: "Attachments (image, PDF, video)",
    reasoning: "Reasoning output",
    toolCalls: "Tool calls",
    temperature: "Temperature parameter",
    cost: "Cost (USD per 1M tokens)",
    costInput: "Input cost",
    costOutput: "Output cost",
    addModel: "Add model",
    removeModel: "Remove model",
    modelIdPlaceholder: "deepseek-chat",
    modelNamePlaceholder: "DeepSeek Chat",
    contextWindowPlaceholder: "1000000",
    outputLimitPlaceholder: "64000",
    inputLimitPlaceholder: "Optional",
    costPlaceholder: "0.00",
  },
  git: {
    title: "Git",
    badge: "Identity and credentials",
    noscript: "Git credential changes require JavaScript.",
    user: "User name",
    email: "User email",
    ssh: "SSH credential",
    https: "HTTPS credential",
    key: {
      overline: "Public key",
      fingerprint: "Fingerprint",
      knownHosts: "known_hosts",
      knownHostsSet: "Set — strict host checking.",
      knownHostsUnset: "Not set — accept-new (TOFU) on first connection.",
      allowedHosts: "Allowed hosts",
      username: "Username",
      cleared: "A tombstone at this scope suppresses wider credentials.",
      missing: "No credential is set or inherited.",
    },
    testApp: "Test connection checks the draft values.",
    credentialCheck: "Credential check",
    credentialCheckHint: "Run the remote check from an application settings page.",
    appSettings: "Application settings",
    testHint: "Test connection checks the draft values against the remote.",
    securityNotes: "Use scoped deploy keys.",
  },
  restart: {
    title: "Restart & pending",
    badge: "Restart",
    hint: "Settings changes apply only on an explicit restart.",
    empty: "No running agents are waiting for a restart.",
    profileWarnings: "OMO profile warnings",
  },
  notifications: {
    title: "Notifications",
    hint: "Telegram delivery for turn completion and attention events.",
    mode: "Notification mode",
    enabled: "Telegram delivery",
    chatId: "Chat id",
    publicBaseUrl: "Public base URL",
    apiBaseUrl: "API base URL",
    includeAnswer: "Include full answer",
    botToken: "Bot token",
    proxyUrl: "Proxy URL",
    secretHint: "A cleared secret suppresses wider scopes.",
    test: "Send test message",
    testHint: "Sends a fixed test message through the effective bot.",
    unconfigured:
      "Telegram notifications are enabled, but the bot token or chat id is not configured.",
  },
  warnings: "Warnings",
};

function action(label: string, overrides: Partial<SettingsRowProps["actions"]["save"]> = {}) {
  return {
    visible: true,
    enabled: true,
    label,
    confirmLabel: null,
    reason: null,
    warning: null,
    ...overrides,
  };
}

function formFor(scope: SettingsScope, returnTo: string): SettingsRowProps["form"] {
  return {
    action: "/api/settings",
    method: "post",
    successNotice: "Settings saved.",
    returnTo,
    hidden: {
      scope,
      projectId: scope === "global" ? null : "p",
      appKey: scope === "app" ? "a" : null,
      returnTo,
    },
  };
}

function row(
  options: {
    id: string;
    key: string;
    title: string;
    kind: SettingsRowProps["kind"];
    scope: SettingsScope;
    own?: SettingsRowProps["own"];
    effectiveText?: string;
    sourceLine?: string;
    clearable?: boolean;
    text?: SettingsRowProps["text"];
    select?: SettingsRowProps["select"];
    number?: SettingsRowProps["number"];
    driver?: SettingsRowProps["driver"];
    inheritedNote?: string | null;
  } & Partial<SettingsRowProps>,
): SettingsRowProps {
  const own = options.own ?? { state: "set", value: options.text?.value ?? null };
  const base: SettingsRowProps = {
    id: options.id,
    key: options.key,
    title: options.title,
    hint: null,
    kind: options.kind,
    effective: {
      value: null,
      state: "set",
      source: options.scope === "global" ? "global" : "global",
      sources: ["global"],
      text: options.effectiveText ?? "",
      sourceLine: options.sourceLine ?? "from Global",
    },
    effectiveText: options.effectiveText ?? "",
    sourceLine: options.sourceLine ?? "from Global",
    own,
    warnings: [],
    scopeDetails:
      options.scope === "global"
        ? []
        : [
            {
              scope: "global",
              label: "Global",
              state: "set",
              stateLabel: "Set",
              valueText: options.effectiveText ?? "",
            },
            ...(options.scope === "app"
              ? [
                  {
                    scope: "project" as const,
                    label: "Project",
                    state: "absent" as const,
                    stateLabel: "Inherited",
                    valueText: null,
                  },
                ]
              : []),
          ],
    actions: {
      save: action("Save override"),
      inherit:
        options.scope === "global"
          ? null
          : action(
              "Use inherited",
              own.state === "absent" ? { enabled: false, reason: "Already inherited." } : {},
            ),
      clear:
        options.clearable === false
          ? null
          : action("Clear at this scope", { confirmLabel: options.title }),
    },
    form: formFor(options.scope, options.scope === "global" ? "/settings" : "/projects/p/settings"),
    text: options.text ?? null,
    select: options.select ?? null,
    number: options.number ?? null,
    driver: options.driver ?? null,
    inheritedNote: options.inheritedNote ?? null,
    errorSlotId: `${options.id}-error`,
  };
  return { ...base, ...options };
}

function rowsFor(scope: SettingsScope): SettingsProps["rows"] {
  const model = row({
    id: "setting-llm-model",
    key: "llm.model",
    title: "Model",
    kind: "model",
    scope,
    effectiveText: "test-provider/test-model",
    text: {
      value: scope === "global" ? "test-provider/test-model" : "",
      placeholder: "Inherited: test-provider/test-model",
      required: true,
      autocomplete: "off",
      listId: "model-options",
      options: ["test-provider/test-model"],
    },
  });
  const webSearch = row({
    id: "setting-web-search",
    key: "web.search",
    title: "Web search",
    kind: "web",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "builtin",
    driver: {
      options: [
        { value: "builtin", label: "Built-in", selected: false, disabled: false },
        { value: "deepseek", label: "DeepSeek", selected: false, disabled: false },
      ],
      placeholder: { value: "", label: "Choose a driver", selected: true, disabled: true },
      fields: [
        {
          name: "provider",
          label: "Provider",
          type: "text",
          min: null,
          max: null,
          placeholder: "deepseek",
          value: "",
          checked: false,
          required: true,
        },
      ],
      showFields: false,
    },
    inheritedNote:
      scope === "global"
        ? null
        : "This scope inherits builtin from Global. Saving creates an override.",
  });
  const webFetch = row({
    id: "setting-web-fetch",
    key: "web.fetch",
    title: "Web fetch",
    kind: "web",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "builtin",
    driver: {
      options: [
        { value: "builtin", label: "Built-in", selected: true, disabled: false },
        { value: "deepseek", label: "DeepSeek", selected: false, disabled: false },
      ],
      placeholder: null,
      fields: [],
      showFields: false,
    },
  });
  const contextEnabled = row({
    id: "setting-context-auto-compact",
    key: "context.auto_compact.enabled",
    title: "Auto-compaction",
    kind: "context-enabled",
    scope,
    effectiveText: "On",
    select: {
      options: [
        { value: "true", label: "On", selected: false, disabled: false },
        { value: "false", label: "Off", selected: false, disabled: false },
      ],
      placeholder: { value: "", label: "Inherited: On", selected: true, disabled: true },
    },
  });
  const contextPercent = row({
    id: "setting-context-auto-compact-percent",
    key: "context.auto_compact.percent",
    title: "Auto-compaction threshold",
    kind: "context-percent",
    scope,
    effectiveText: "75%",
    number: { value: "", placeholder: "Inherited: 75%", min: 1, max: 99, step: 1, required: true },
  });
  const runtimeMemory = row({
    id: "setting-runtime-memory",
    key: "runtime.memory_mb",
    title: "Memory limit",
    kind: "runtime-memory",
    scope,
    effectiveText: "2048 MB",
    number: {
      value: "",
      placeholder: scope === "global" ? "Default: 2048 MB" : "Inherited: 2048 MB",
      min: 128,
      max: 65536,
      step: 1,
      required: true,
    },
  });
  const gitName = row({
    id: "setting-git-user-name",
    key: "git.user.name",
    title: "User name",
    kind: "git-identity",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "E2E Operator",
    text: {
      value: "",
      placeholder: "Inherited: E2E Operator",
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
  });
  const gitEmail = row({
    id: "setting-git-user-email",
    key: "git.user.email",
    title: "User email",
    kind: "git-identity",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "e2e@example.test",
    text: {
      value: "",
      placeholder: "Inherited: e2e@example.test",
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
  });
  return {
    model,
    webSearch,
    webFetch,
    contextEnabled,
    contextPercent,
    runtimeMemory,
    gitName,
    gitEmail,
  };
}

function scopeProps(scope: SettingsScope): SettingsScopeProps {
  const href =
    scope === "global"
      ? "/settings"
      : scope === "project"
        ? "/projects/p/settings"
        : "/projects/p/apps/a/settings";
  const projectHref = "/projects/p/settings";
  const appHref = "/projects/p/apps/a/settings";
  return {
    scope,
    scopeLabel: scope === "global" ? "Global" : scope === "project" ? "Project" : "Application",
    projectId: scope === "global" ? null : "p",
    projectName: scope === "global" ? null : "Alpha",
    appKey: scope === "app" ? "a" : null,
    appId: scope === "app" ? "p:a" : null,
    href,
    settingsHref: href,
    skillsHref:
      scope === "global"
        ? "/skills"
        : scope === "project"
          ? "/projects/p/skills"
          : "/projects/p/apps/a/skills",
    title: scope === "global" ? "Settings" : scope === "project" ? "Alpha settings" : "a settings",
    description: "Coordinator settings.",
    breadcrumb: [],
    nav: {
      globalHref: "/settings",
      projectHref: scope === "global" ? null : projectHref,
      appHref: scope === "app" ? appHref : null,
      projectCurrent: scope === "project",
      appCurrent: scope === "app",
      projectShortLabel: "Project",
      appShortLabel: "Application",
    },
    hrefs: {
      global: "/settings",
      project: scope === "global" ? null : projectHref,
      app: scope === "app" ? appHref : null,
    },
    projects: [
      {
        value: "p",
        label: "Alpha",
        href: projectHref,
        current: scope === "project",
        projectId: "p",
        apps: [
          {
            value: "p:a",
            label: "Alpha / a",
            href: appHref,
            current: scope === "app",
            appKey: "a",
          },
        ],
      },
    ],
  };
}

function gitCredential(kind: "ssh" | "https"): SettingsGitCredentialProps {
  const allowTest = true;
  if (kind === "ssh") {
    return {
      kind,
      title: "SSH credential",
      status: {
        state: "set",
        kind: "ssh",
        source: "app",
        publicKey: PUBLIC_KEY,
        fingerprint: "SHA256:fixture",
        hasKnownHosts: true,
      },
      state: "set",
      configured: true,
      hasSecret: true,
      masked: "Not shown",
      effectiveText: PUBLIC_KEY,
      sourceLine: "from Application",
      scopedState: "set",
      scoped: { global: "absent", project: "absent", app: "set" },
      scopeDetails: [],
      allowTest,
      inheritReason: null,
      clearReason: null,
      details: {
        publicKey: PUBLIC_KEY,
        fingerprint: "SHA256:fixture",
        hasKnownHosts: true,
        hosts: null,
        username: null,
        error: null,
      },
      actions: { action: "/api/settings/git", test: "/api/settings/git", allowTest },
      form: formFor("app", "/projects/p/apps/a/settings"),
    };
  }
  return {
    kind,
    title: "HTTPS credential",
    status: {
      state: "set",
      kind: "https",
      source: "app",
      hosts: ["git.example.test"],
      username: "x-access-token",
    },
    state: "set",
    configured: true,
    hasSecret: true,
    masked: "Not shown",
    effectiveText: "git.example.test",
    sourceLine: "from Application",
    scopedState: "set",
    scoped: { global: "absent", project: "absent", app: "set" },
    scopeDetails: [],
    allowTest,
    inheritReason: null,
    clearReason: null,
    details: {
      publicKey: null,
      fingerprint: null,
      hasKnownHosts: null,
      hosts: ["git.example.test"],
      username: "x-access-token",
      error: null,
    },
    actions: { action: "/api/settings/git", test: "/api/settings/git", allowTest },
    form: formFor("app", "/projects/p/apps/a/settings"),
  };
}

function telegramSecret(
  field: "bot_token" | "proxy_url",
  scope: SettingsScope,
): SettingsTelegramSecretProps {
  const label =
    field === "bot_token" ? LABELS.notifications.botToken : LABELS.notifications.proxyUrl;
  return {
    field,
    label,
    status: { state: "set", source: "global" },
    state: "set",
    configured: true,
    masked: "Not shown",
    effectiveText: "Set at Global",
    sourceLine: "from Global",
    actions: {
      save: action("Save override"),
      inherit: scope === "global" ? null : action("Use inherited"),
      clear: action("Clear at this scope", { confirmLabel: label }),
    },
    form: {
      ...formFor(scope, scopeProps(scope).href),
      action: "/api/settings/telegram",
      returnTo: `${scopeProps(scope).href}#telegram-${field}`,
    },
  };
}

function notificationsFor(scope: SettingsScope): SettingsProps["notifications"] {
  const mode = row({
    id: "setting-notifications-mode",
    key: "notifications.mode",
    title: LABELS.notifications.mode,
    kind: "notification-mode",
    scope,
    effectiveText: "All",
    select: {
      options: [
        { value: "off", label: "Off", selected: false, disabled: false },
        { value: "attention", label: "Attention only", selected: false, disabled: false },
        { value: "all", label: "All", selected: false, disabled: false },
      ],
      placeholder: { value: "", label: "Inherited: All", selected: true, disabled: true },
    },
  });
  const telegramEnabled = row({
    id: "setting-notifications-telegram-enabled",
    key: "notifications.telegram.enabled",
    title: LABELS.notifications.enabled,
    kind: "notification-enabled",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "Off",
    select: {
      options: [
        { value: "true", label: "On", selected: false, disabled: false },
        { value: "false", label: "Off", selected: false, disabled: false },
      ],
      placeholder: { value: "", label: "Inherited: Off", selected: true, disabled: true },
    },
  });
  const chatId = row({
    id: "setting-notifications-chat-id",
    key: "notifications.telegram.chat_id",
    title: LABELS.notifications.chatId,
    kind: "notification-text",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "Not set",
    text: {
      value: "",
      placeholder: "Inherited: Not set",
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
  });
  const publicBaseUrl = row({
    id: "setting-notifications-public-base-url",
    key: "notifications.public_base_url",
    title: LABELS.notifications.publicBaseUrl,
    kind: "notification-text",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "Not set",
    text: {
      value: "",
      placeholder: "Inherited: Not set",
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
  });
  const apiBaseUrl = row({
    id: "setting-notifications-api-base-url",
    key: "notifications.telegram.api_base_url",
    title: LABELS.notifications.apiBaseUrl,
    kind: "notification-text",
    scope,
    own: { state: "absent", value: null },
    effectiveText: "https://api.telegram.org",
    text: {
      value: "",
      placeholder: "Inherited: https://api.telegram.org",
      required: false,
      autocomplete: "off",
      listId: null,
      options: [],
    },
  });
  const includeAnswer = row({
    id: "setting-notifications-include-answer",
    key: "notifications.include_answer",
    title: LABELS.notifications.includeAnswer,
    kind: "notification-include-answer",
    scope,
    effectiveText: "On",
    select: {
      options: [
        { value: "true", label: "On", selected: false, disabled: false },
        { value: "false", label: "Off", selected: false, disabled: false },
      ],
      placeholder: null,
    },
  });
  return {
    enabled: false,
    configured: true,
    warning: null,
    rows: { mode, telegramEnabled, chatId, publicBaseUrl, apiBaseUrl, includeAnswer },
    secrets: {
      botToken: telegramSecret("bot_token", scope),
      proxyUrl: telegramSecret("proxy_url", scope),
    },
    test: {
      action: "/api/settings/telegram/test",
      returnTo: scopeProps(scope).href,
      errorId: "telegram-test-error",
      label: LABELS.notifications.test,
      hint: LABELS.notifications.testHint,
    },
  };
}

function props(scope: SettingsScope = "global"): SettingsProps {
  return {
    scope: scopeProps(scope),
    effective: {},
    scoped: {},
    providerKeys: {},
    gitAuth: { ssh: gitCredential("ssh").status, https: gitCredential("https").status },
    gitAuthScoped: {
      ssh: { global: "absent", project: "absent", app: "set" },
      https: { global: "absent", project: "absent", app: "set" },
    },
    telegram: {
      botToken: { state: "set", source: "global" },
      proxyUrl: { state: "missing" },
    },
    warnings: [],
    pendingRestart: [],
    notice: null,
    rows: rowsFor(scope),
    providers: [
      {
        provider: "deepseek",
        status: { state: "set", source: "global" },
        state: "set",
        configured: true,
        usable: true,
        masked: "Not shown",
        effectiveText: "Set at global",
        sourceLine: "from Global",
        warning: null,
        rowId: "provider-deepseek",
        errorSlotId: "provider-error-0",
        actions: {
          save: action("Save override"),
          inherit: scope === "global" ? null : action("Use inherited", { enabled: false }),
          clear: action("Clear at this scope", { confirmLabel: "deepseek key" }),
        },
        form: formFor(scope, "/settings#providers"),
      },
    ],
    modelProviders: {
      providers: [
        {
          id: "e2e-llm",
          name: "E2E LLM",
          baseUrl: "http://llm.example.test/v1",
          models: [
            {
              id: "e2e-model",
              name: "E2E Model",
              limit: { context: 1000, output: 256 },
              attachment: true,
              reasoning: true,
              toolCall: false,
              temperature: true,
              cost: { input: 0.5, output: 1.5, cacheRead: 0.1, cacheWrite: 0.2 },
            },
          ],
          warnings: [],
          key: {
            status: { state: "missing" },
            state: "missing",
            label: "Missing",
            masked: "Not shown",
          },
          rowId: "custom-provider-e2e-llm",
          nameInputId: "custom-provider-name-0",
          urlInputId: "custom-provider-url-0",
          errorId: "custom-provider-error-0",
          actions: {
            update: "/api/settings/model-providers",
            delete: "/api/settings/model-providers",
            returnTo: "/settings#custom-providers",
          },
        },
      ],
      count: 1,
      add: {
        action: "/api/settings/model-providers",
        returnTo: "/settings#custom-providers",
        errorId: "custom-provider-add-error",
      },
      manageHref: "/settings#custom-providers",
    },
    git: {
      identity: [],
      ssh: gitCredential("ssh"),
      https: gitCredential("https"),
      testAppPath: null,
      testCheck: {
        hint: scope === "app" ? LABELS.git.testHint : LABELS.git.credentialCheckHint,
        href: scope === "app" ? null : "/projects/p/apps/a/settings",
      },
      securityNotes: LABELS.git.securityNotes,
    },
    notifications: notificationsFor(scope),
    restart: {
      pending:
        scope === "global"
          ? [
              {
                appId: "p:a",
                appKey: "a",
                projectId: "p",
                reasons: ["settings_changed"],
                reasonLabels: ["Settings changed"],
                href: "/projects/p/apps/a",
                restartAction: "/api/apps/a/restart?project=p",
                returnTo: scopeProps(scope).href,
              },
            ]
          : [],
      restartRequired: scope === "global",
      profileWarnings: [],
      returnTo: scopeProps(scope).href,
      hint: LABELS.restart.hint,
    },
    labels: LABELS,
    dialogs: {
      clear: {
        id: "settings-clear-dialog",
        titleId: "settings-clear-title",
        metaId: "settings-clear-meta",
        bodyId: "settings-clear-body",
        formId: "settings-clear-form",
        action: "/api/settings",
        title: LABELS.actions.clearTitle,
        body: LABELS.actions.clearBody,
        fieldError: "field-error",
        cancel: "Cancel",
        submit: LABELS.actions.clearConfirm,
      },
    },
    dirty: false,
    restartRequired: scope === "global",
  };
}

function boot(
  payload: SettingsProps | null,
  routeId: BootPayload["route"]["id"] = "settings-global",
  params: Record<string, string> = {},
): BootPayload {
  return {
    route: { id: routeId, params },
    props: payload,
    topbar: { ideHref: "/ide/" },
    chrome: {
      title: "Settings",
      active: "settings",
      breadcrumb: [],
      projects: [],
      masterHref: "/chat?app=master&project=hanse-master",
      pendingCount: 0,
      sshPendingCount: 0,
    },
    routeKey: JSON.stringify([routeId, Object.entries(params).sort(), []]),
  };
}

function testRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/settings", name: "settings-global", component: { template: "<div />" } },
      {
        path: "/projects/:id/settings",
        name: "settings-project",
        component: { template: "<div />" },
      },
      {
        path: "/projects/:id/apps/:app/settings",
        name: "settings-app",
        component: { template: "<div />" },
      },
      { path: "/projects/:id", name: "project", component: { template: "<div />" } },
      { path: "/", component: { template: "<div />" } },
    ],
  });
}

async function mountPage(
  payload: BootPayload,
  path = "/settings",
  router = testRouter(),
  attachTo?: HTMLElement,
): Promise<VueWrapper> {
  await router.push(path);
  await router.isReady();

  const pinia = createPinia();
  setActivePinia(pinia);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return mount(SettingsPage, {
    props: { boot: payload },
    global: { plugins: [pinia, router, [VueQueryPlugin, { queryClient }]] },
    ...(attachTo === undefined ? {} : { attachTo }),
  });
}

async function flushPickers(): Promise<void> {
  await flushPromises();
  await flushPromises();
  await flushPromises();
  await flushPromises();
}

function toasts() {
  return useToastStore().toasts;
}

function button(wrapper: VueWrapper, selector: string, label: string) {
  return wrapper
    .get(selector)
    .findAll("button")
    .find((entry) => entry.text().includes(label));
}

function openDialog(wrapper: VueWrapper) {
  const dialog = wrapper
    .findAll("dialog.dialog")
    .find((entry) => entry.attributes("open") !== undefined);
  if (dialog === undefined) {
    throw new Error("no open dialog");
  }
  return dialog;
}

describe("SettingsPage", () => {
  beforeEach(() => {
    mocks.apiQuery.mockReset();
    mocks.apiMutation.mockReset();
    window.history.replaceState(null, "", window.location.pathname);
  });

  it("renders the global boot payload without fetching and without secrets", async () => {
    const wrapper = await mountPage(boot(props("global")));

    expect(wrapper.get("h1").text()).toBe("Settings");
    expect(wrapper.get("#settings-agent").text()).toContain("Model");
    expect(wrapper.get("#setting-llm-model").text()).toContain("test-provider/test-model");
    const memory = wrapper.get("#settings-agent #setting-runtime-memory");
    expect(memory.text()).toContain("Memory limit");
    expect(memory.get("input[name='value']").attributes("placeholder")).toBe("Default: 2048 MB");
    expect(wrapper.get("#provider-deepseek").text()).toContain("Not shown");
    expect(wrapper.get("#custom-provider-e2e-llm").text()).toContain("E2E LLM");
    expect(wrapper.get("#settings-git").text()).toContain("SSH credential");
    expect(wrapper.text()).toContain("Restart required");
    expect(wrapper.text()).toContain("Settings changed");
    expect(wrapper.find("style").exists()).toBe(false);
    expect(wrapper.html()).not.toContain(PROVIDER_SECRET);
    expect(wrapper.html()).not.toContain(HTTPS_TOKEN);
    expect(wrapper.html()).not.toContain(PRIVATE_KEY);
    expect(mocks.apiQuery).not.toHaveBeenCalled();
  });

  it("hides the target selector at global scope", async () => {
    const wrapper = await mountPage(boot(props("global")));

    expect(wrapper.find("#settings-target").exists()).toBe(false);
    expect(wrapper.get(".page-header").text()).toContain("Global");
  });

  it("selects the current application target", async () => {
    const wrapper = await mountPage(
      boot(props("app"), "settings-app", { id: "p", app: "a" }),
      "/projects/p/apps/a/settings",
    );
    const trigger = wrapper.get("#settings-target");
    expect(trigger.element.tagName).toBe("BUTTON");
    expect(trigger.get(".target-trigger__label").text()).toBe("Alpha / a");
    const dialog = await openTargetSelector(wrapper, "#settings-target");
    const selected = dialog
      .findAll('[role="option"]')
      .find((option) => option.attributes("aria-selected") === "true");
    expect(selected?.find(".target-option__label").text()).toBe("Alpha / a");
  });

  it("marks the first section current and switches sections from the rail", async () => {
    const wrapper = await mountPage(boot(props("global")));
    const items = wrapper.findAll(".settings-console__rail-item");

    expect(items).toHaveLength(7);
    expect(items[0]?.attributes("aria-current")).toBe("page");
    expect(items[0]?.text()).toContain("Agent");
    expect(wrapper.get("#settings-agent").attributes("hidden")).toBeUndefined();
    expect(wrapper.get("#settings-git").attributes("hidden")).toBeDefined();

    await items[4]?.trigger("click");

    expect(items[0]?.attributes("aria-current")).toBeUndefined();
    expect(items[4]?.attributes("aria-current")).toBe("page");
    expect(items[4]?.text()).toContain("Git");
    expect(wrapper.get("#settings-git").attributes("hidden")).toBeUndefined();
    expect(window.location.hash).toBe("#settings-git");
  });

  it("renders the notifications rail item and section", async () => {
    const wrapper = await mountPage(boot(props("global")));
    const notifications = wrapper
      .findAll(".settings-console__rail-item")
      .find((item) => item.attributes("data-section") === "notifications");

    expect(notifications?.text()).toContain("Notifications");
    await notifications?.trigger("click");
    expect(wrapper.get("#settings-notifications").attributes("hidden")).toBeUndefined();
    expect(wrapper.get("#settings-notifications").text()).toContain("Notification mode");
    expect(wrapper.get("#settings-notifications").text()).toContain("Bot token");
    expect(wrapper.get("#settings-notifications").text()).toContain("Send test message");
    expect(wrapper.find("style").exists()).toBe(false);
  });

  it("renders the global skill sources pane from the console rail", async () => {
    mocks.apiQuery.mockResolvedValue({ sources: [] });
    const wrapper = await mountPage(boot(props("global")));
    const sourcesItem = wrapper
      .findAll(".settings-console__rail-item")
      .find((item) => item.attributes("data-section") === "sources");

    expect(sourcesItem?.text()).toContain("Skill sources");
    await sourcesItem?.trigger("click");
    await flushPromises();

    expect(wrapper.get("#settings-sources").attributes("hidden")).toBeUndefined();
    expect(wrapper.get("#settings-sources").text()).toContain("No skill sources");
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/skill-sources");
  });

  it("shows the global guard in the sources pane at project scope", async () => {
    const wrapper = await mountPage(
      boot(props("project"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );
    const sourcesItem = wrapper
      .findAll(".settings-console__rail-item")
      .find((item) => item.attributes("data-section") === "sources");

    await sourcesItem?.trigger("click");
    await flushPromises();

    expect(wrapper.get("#settings-sources").text()).toContain("Skill sources are global");
    expect(wrapper.get("#settings-sources a").attributes("href")).toBe(
      "/settings#settings-sources",
    );
    expect(mocks.apiQuery).not.toHaveBeenCalledWith("/api/skill-sources");
  });

  it("opens the sources pane from the canonical and legacy hashes", async () => {
    mocks.apiQuery.mockResolvedValue({ sources: [] });
    const wrapper = await mountPage(boot(props("global")), "/settings#settings-sources");
    await flushPromises();

    expect(
      wrapper
        .findAll(".settings-console__rail-item")
        .find((item) => item.attributes("data-section") === "sources")
        ?.attributes("aria-current"),
    ).toBe("page");
    expect(wrapper.get("#settings-sources").attributes("hidden")).toBeUndefined();

    const legacy = await mountPage(boot(props("global")), "/settings#settings-skill-sources");
    await flushPromises();
    expect(
      legacy
        .findAll(".settings-console__rail-item")
        .find((item) => item.attributes("data-section") === "sources")
        ?.attributes("aria-current"),
    ).toBe("page");
  });

  it("saves a notification row and refreshes the page", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockResolvedValue(props("global"));

    await chooseTargetOption(wrapper, "#setting-notifications-mode-value", "Attention only");
    await wrapper.get("#setting-notifications-mode form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "global",
        key: "notifications.mode",
        action: "set",
        value: "attention",
      }),
    });
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/settings?scope=global");
    expect(toasts()).toContainEqual(
      expect.objectContaining({ message: "Settings saved.", tone: "success" }),
    );
  });

  it("renders inherited project rows with a scope trace", async () => {
    const wrapper = await mountPage(
      boot(props("project"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );

    expect(wrapper.get("h1").text()).toBe("Alpha settings");
    expect(wrapper.find("#settings-target").exists()).toBe(true);
    expect(wrapper.get("#setting-web-search").text()).toContain("Scope trace");
    expect(wrapper.get("#setting-web-search").text()).toContain("Global");
    expect(wrapper.get(".settings-scope__node.is-current").text()).toContain("Project");
    expect(wrapper.find(".settings-nav").exists()).toBe(false);
    expect(mocks.apiQuery).not.toHaveBeenCalled();
  });

  it("renders app git credentials masked with public metadata only", async () => {
    const wrapper = await mountPage(
      boot(props("app"), "settings-app", { id: "p", app: "a" }),
      "/projects/p/apps/a/settings",
    );

    expect(wrapper.get("#git-ssh-public-key").text()).toBe(PUBLIC_KEY);
    expect(wrapper.get("#git-ssh-fingerprint").text()).toBe("SHA256:fixture");
    expect(wrapper.get("#git-https-allowed-hosts").text()).toBe("git.example.test");
    expect(wrapper.get("#git-https-username-value").text()).toBe("x-access-token");
    expect(wrapper.html()).not.toContain(PRIVATE_KEY);
    expect(wrapper.html()).not.toContain(HTTPS_TOKEN);
    expect(wrapper.get("#setting-git-ssh").text()).toContain("Not shown");
  });

  it("switches the target through the router and refetches props", async () => {
    const router = testRouter();
    const wrapper = await mountPage(
      boot(props("app"), "settings-app", { id: "p", app: "a" }),
      "/projects/p/apps/a/settings",
      router,
    );
    mocks.apiQuery.mockResolvedValue(props("project"));

    await chooseTargetOption(wrapper, "#settings-target", "Alpha (project)");
    await flushPromises();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/projects/p/settings");
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/settings?scope=project&project=p");
    expect(wrapper.get("h1").text()).toBe("Alpha settings");
  });

  it("saves a setting and refreshes props plus chrome", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockResolvedValue({ ok: true });
    const refreshed = { ...props("global"), chrome: { ...boot(null).chrome } };
    mocks.apiQuery.mockResolvedValue(refreshed);

    await wrapper.get("#setting-llm-model > summary").trigger("click");
    await button(wrapper, "#setting-llm-model", LABELS.pickers.manualEntry)?.trigger("click");
    await flushPromises();
    await wrapper.get("#setting-llm-model input[name='value']").setValue("next/model");
    await wrapper.get("#setting-llm-model form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "global",
        key: "llm.model",
        action: "set",
        value: "next/model",
      }),
    });
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/settings?scope=global");
    expect(toasts()).toContainEqual(
      expect.objectContaining({ message: "Settings saved.", tone: "success" }),
    );
  });

  it("reports a setting save error as an error toast", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockRejectedValue(new ApiError("Model is not allowed.", 400));

    await wrapper.get("#setting-llm-model > summary").trigger("click");
    await button(wrapper, "#setting-llm-model", LABELS.pickers.manualEntry)?.trigger("click");
    await flushPromises();
    await wrapper.get("#setting-llm-model input[name='value']").setValue("bad/model");
    await wrapper.get("#setting-llm-model form").trigger("submit");
    await flushPromises();

    expect(toasts()).toContainEqual(
      expect.objectContaining({ message: "Model is not allowed.", tone: "error" }),
    );
  });

  it("submits web-driver and numeric setting payloads", async () => {
    const wrapper = await mountPage(
      boot(props("project"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockResolvedValue({ ...props("project") });

    await wrapper.get("#setting-web-search > summary").trigger("click");
    await chooseTargetOption(wrapper, "#setting-web-search-driver", "DeepSeek");
    await wrapper.get("#setting-web-search input[name='provider']").setValue("deepseek");
    await wrapper.get("#setting-web-search form").trigger("submit");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        key: "web.search",
        action: "set",
        value: { driver: "deepseek", options: { provider: "deepseek" } },
      }),
    });

    await wrapper.get("#setting-context-auto-compact-percent > summary").trigger("click");
    await wrapper.get("#setting-context-auto-compact-percent input[name='value']").setValue("55");
    await wrapper.get("#setting-context-auto-compact-percent form").trigger("submit");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        key: "context.auto_compact.percent",
        action: "set",
        value: 55,
      }),
    });

    await wrapper.get("#setting-runtime-memory > summary").trigger("click");
    await wrapper.get("#setting-runtime-memory input[name='value']").setValue("4096");
    await wrapper.get("#setting-runtime-memory form").trigger("submit");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        key: "runtime.memory_mb",
        action: "set",
        value: 4096,
      }),
    });
  });

  it("inherits and clears a setting after confirmation", async () => {
    const wrapper = await mountPage(
      boot(props("project"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockResolvedValue({ ...props("project") });

    await wrapper.get("#setting-context-auto-compact-percent > summary").trigger("click");
    await button(wrapper, "#setting-context-auto-compact-percent", "Use inherited")?.trigger(
      "click",
    );
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        key: "context.auto_compact.percent",
        action: "inherit",
      }),
    });

    await button(wrapper, "#setting-context-auto-compact-percent", "Clear at this scope")?.trigger(
      "click",
    );
    await flushPromises();
    const dialog = openDialog(wrapper);
    await dialog.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        key: "context.auto_compact.percent",
        action: "clear",
      }),
    });
  });

  it("saves a provider key without leaving the key in the DOM", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockResolvedValue(props("global"));

    await wrapper.get("#provider-deepseek > summary").trigger("click");
    await wrapper.get("#provider-key-deepseek").setValue("new-provider-secret");
    await wrapper.get("#provider-deepseek form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings/provider", {
      json: expect.objectContaining({
        provider: "deepseek",
        action: "set",
        key: "new-provider-secret",
      }),
    });
    expect(wrapper.html()).not.toContain("new-provider-secret");
    expect(toasts()).toContainEqual(
      expect.objectContaining({ message: "Provider key updated.", tone: "success" }),
    );

    await wrapper.get("#provider-deepseek form button.btn-danger").trigger("click");
    await flushPromises();
    await openDialog(wrapper).get("form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings/provider", {
      json: expect.objectContaining({ provider: "deepseek", action: "clear" }),
    });
  });

  it("updates, deletes, and creates custom model providers", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockResolvedValue(props("global"));

    await wrapper.get("#custom-provider-e2e-llm > summary").trigger("click");
    await wrapper.get("#custom-provider-name-0").setValue("Renamed LLM");
    await wrapper.get("#custom-provider-model-0-0-context").setValue("2048");
    await wrapper.get("#custom-provider-e2e-llm form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings/model-providers", {
      json: expect.objectContaining({
        action: "update",
        id: "e2e-llm",
        name: "Renamed LLM",
        models: [
          expect.objectContaining({
            id: "e2e-model",
            limit: { context: 2048, output: 256 },
            attachment: true,
            reasoning: true,
            toolCall: false,
            temperature: true,
          }),
        ],
      }),
    });

    await wrapper.get("#custom-provider-e2e-llm form button.btn-danger").trigger("click");
    await flushPromises();
    await openDialog(wrapper).get("form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings/model-providers", {
      json: { action: "delete", id: "e2e-llm" },
    });

    const add = wrapper.get("#custom-providers details.provider-add");
    await add.get("input[name='id']").setValue("e2e-new");
    await add.get("input[name='baseUrl']").setValue("http://new.example.test/v1");
    await add.get("#custom-provider-model-new-0-id").setValue("m");
    await add.get("#custom-provider-model-new-0-context").setValue("1000");
    await add.get("#custom-provider-model-new-0-output").setValue("100");
    await add.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings/model-providers", {
      json: expect.objectContaining({
        action: "create",
        id: "e2e-new",
        models: [expect.objectContaining({ id: "m", limit: { context: 1000, output: 100 } })],
      }),
    });
  });

  it("saves and tests a git credential without leaving secret text", async () => {
    const wrapper = await mountPage(
      boot(props("app"), "settings-app", { id: "p", app: "a" }),
      "/projects/p/apps/a/settings",
    );
    mocks.apiMutation.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({
      ok: true,
      kind: "https",
      remote: "origin",
      refs: 2,
      head: "main",
      warnings: ["Host key is not pinned."],
    });
    mocks.apiQuery.mockResolvedValue(props("app"));

    await wrapper.get("#setting-git-https > summary").trigger("click");
    await wrapper.get("#git-https-hosts").setValue("git.example.test");
    await wrapper.get("#git-https-username").setValue("token-user");
    await wrapper.get("#git-https-token").setValue("new-https-token");
    await wrapper.get("#setting-git-https form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings/git", {
      json: expect.objectContaining({
        kind: "https",
        action: "set",
        value: expect.objectContaining({ token: "new-https-token" }),
      }),
    });
    expect(wrapper.html()).not.toContain("new-https-token");

    await wrapper.get("#git-https-token").setValue("draft-token");
    await button(wrapper, "#setting-git-https", "Test connection")?.trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/projects/p/apps/a/git/test", {
      json: expect.objectContaining({ kind: "https" }),
    });
    expect(wrapper.get("#setting-git-https").text()).toContain("Connected: 2 refs");
    expect(wrapper.get("#setting-git-https").text()).toContain("git.example.test");
    expect(wrapper.html()).not.toContain("draft-token");

    await button(wrapper, "#setting-git-https", "Clear at this scope")?.trigger("click");
    await flushPromises();
    await openDialog(wrapper).get("form").trigger("submit");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings/git", {
      json: expect.objectContaining({ kind: "https", action: "clear" }),
    });
  });

  it("restarts a pending agent", async () => {
    const wrapper = await mountPage(boot(props("global")));
    mocks.apiMutation.mockResolvedValue({ restarted: true });
    mocks.apiQuery.mockResolvedValue(props("global"));

    await wrapper
      .findAll("button")
      .find((entry) => entry.text().includes("Restart agent"))
      ?.trigger("click");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/apps/a/restart?project=p", { json: {} });
    expect(toasts()).toContainEqual(
      expect.objectContaining({ message: "Agent restarted.", tone: "success" }),
    );
  });

  it("renders empty provider, model-provider, and restart sections plus a cleared row", async () => {
    const base = props("global");
    const cleared = {
      ...base.rows.webSearch,
      own: { state: "cleared" as const, value: null },
      effectiveText: "Cleared",
      sourceLine: "Cleared at Global",
    };
    const wrapper = await mountPage(
      boot({
        ...base,
        providers: [],
        modelProviders: { ...base.modelProviders, providers: [], count: 0 },
        restart: { ...base.restart, pending: [], restartRequired: false },
        restartRequired: false,
        rows: { ...base.rows, webSearch: cleared },
      }),
    );

    expect(wrapper.text()).toContain(LABELS.providers.empty);
    expect(wrapper.text()).toContain(LABELS.modelProviders.empty);
    expect(wrapper.text()).toContain(LABELS.restart.empty);
    expect(wrapper.get("#setting-web-search").text()).toContain("Cleared");
  });

  it("fetches when boot belongs to another route, then shows loading", async () => {
    let resolve: ((value: unknown) => void) | undefined;
    mocks.apiQuery.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const wrapper = await mountPage(
      boot(props("global"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );

    expect(wrapper.text()).toContain("Loading settings…");
    expect(wrapper.text()).not.toContain("test-provider/test-model");

    resolve?.(props("project"));
    await flushPromises();
    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("Alpha settings");
  });

  it("renders a not-found state and a generic error with retry", async () => {
    mocks.apiQuery.mockRejectedValueOnce(new ApiError("not found", 404));
    const wrapper = await mountPage(
      boot(null, "settings-project", { id: "missing" }),
      "/projects/missing/settings",
    );
    await flushPromises();

    expect(wrapper.text()).toContain("Settings not found");

    mocks.apiQuery.mockRejectedValueOnce(new ApiError("Settings are unavailable.", 503));
    const second = await mountPage(
      boot(null, "settings-project", { id: "p" }),
      "/projects/p/settings",
    );
    await flushPromises();
    expect(second.text()).toContain("Settings could not be loaded");
    expect(second.text()).toContain("Settings are unavailable.");

    mocks.apiQuery.mockResolvedValue(props("project"));
    await second.get("section[aria-labelledby='settings-error-title'] button").trigger("click");
    await flushPromises();
    await flushPromises();
    expect(second.get("h1").text()).toBe("Alpha settings");
  });

  it("picks a keyed model at project scope, marks the row dirty, and saves the exact llm.model value", async () => {
    const wrapper = await mountPage(
      boot(props("project"), "settings-project", { id: "p" }),
      "/projects/p/settings",
    );
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path === "/api/ui/model-picker?scope=project&project=p") {
        return Promise.resolve({
          status: "fresh",
          updatedAt: null,
          providers: [{ id: "deepseek", name: "DeepSeek", source: "catalog" }],
        });
      }
      if (path === "/api/ui/model-picker/models?scope=project&project=p&provider=deepseek") {
        return Promise.resolve({
          status: "fresh",
          updatedAt: null,
          provider: { id: "deepseek", name: "DeepSeek", source: "catalog" },
          models: [
            {
              id: "deepseek-chat",
              name: "DeepSeek Chat",
              context: 128000,
              output: 8192,
              attachment: false,
              reasoning: true,
              toolCall: true,
            },
          ],
        });
      }
      if (path === "/api/ui/settings?scope=project&project=p") {
        return Promise.resolve(props("project"));
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    await wrapper.get("#setting-llm-model > summary").trigger("click");
    await button(wrapper, "#setting-llm-model", LABELS.pickers.chooseModel)?.trigger("click");
    await flushPickers();

    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/model-picker?scope=project&project=p");
    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=project&project=p&provider=deepseek",
    );
    expect(wrapper.get("#setting-llm-model").text()).not.toContain("Unsaved changes");

    const dialog = openDialog(wrapper);
    expect(dialog.text()).toContain("DeepSeek Chat");
    await dialog.get('[role="option"]').trigger("click");
    await flushPromises();

    expect(wrapper.find("#setting-llm-model dialog").exists()).toBe(false);
    expect(wrapper.get("#setting-llm-model").text()).toContain("deepseek/deepseek-chat");
    expect(wrapper.text()).toContain("Unsaved changes");

    await wrapper.get("#setting-llm-model form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "project",
        projectId: "p",
        key: "llm.model",
        action: "set",
        value: "deepseek/deepseek-chat",
      }),
    });
  });

  it("preserves a current unknown value without selection and supports picker and manual entry", async () => {
    const wrapper = await mountPage(
      boot(props("global")),
      "/settings",
      testRouter(),
      document.body,
    );
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path === "/api/ui/model-picker?scope=global") {
        return Promise.resolve({
          status: "fresh",
          updatedAt: null,
          providers: [{ id: "deepseek", name: "DeepSeek", source: "catalog" }],
        });
      }
      if (path === "/api/ui/model-picker/models?scope=global&provider=deepseek") {
        return Promise.resolve({
          status: "fresh",
          updatedAt: null,
          provider: { id: "deepseek", name: "DeepSeek", source: "catalog" },
          models: [
            {
              id: "deepseek-chat",
              name: "DeepSeek Chat",
              context: 128000,
              output: 8192,
              attachment: false,
              reasoning: false,
              toolCall: true,
            },
          ],
        });
      }
      if (path === "/api/ui/settings?scope=global") {
        return Promise.resolve(props("global"));
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    await wrapper.get("#setting-llm-model > summary").trigger("click");
    await button(wrapper, "#setting-llm-model", LABELS.pickers.chooseModel)?.trigger("click");
    await flushPickers();

    const firstDialog = openDialog(wrapper);
    expect(firstDialog.text()).toContain("test-provider/test-model");
    expect(firstDialog.get(".field .target-trigger .target-trigger__label").text()).toBe(
      "DeepSeek",
    );
    await firstDialog.get('[role="combobox"]').trigger("keydown", { key: "Escape" });
    await flushPromises();

    expect(wrapper.find("#setting-llm-model dialog").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Unsaved changes");
    expect(wrapper.get("#setting-llm-model").text()).toContain("test-provider/test-model");

    await button(wrapper, "#setting-llm-model", LABELS.pickers.chooseModel)?.trigger("click");
    await flushPickers();
    const secondDialog = openDialog(wrapper);
    await secondDialog
      .findAll("button")
      .find((entry) => entry.text().includes(LABELS.pickers.manualEntry))
      ?.trigger("click");
    await flushPromises();

    const input = wrapper.get("#setting-llm-model input[name='value']");
    expect((input.element as HTMLInputElement).value).toBe("test-provider/test-model");
    expect(document.activeElement).toBe(input.element);
    await input.setValue("manual/custom-model");
    await wrapper.get("#setting-llm-model form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: expect.objectContaining({
        scope: "global",
        key: "llm.model",
        action: "set",
        value: "manual/custom-model",
      }),
    });
    wrapper.unmount();
  });

  it("shows model picker error, retry, unavailable notice, and empty manual fallback", async () => {
    let providerAttempt = 0;
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path === "/api/ui/model-picker?scope=global") {
        providerAttempt += 1;
        if (providerAttempt === 1) {
          return Promise.reject(new ApiError("Catalog unavailable", 503));
        }
        return Promise.resolve({
          status: "unavailable",
          updatedAt: null,
          providers: [{ id: "e2e-llm", name: "E2E LLM", source: "custom" }],
        });
      }
      if (path === "/api/ui/model-picker/models?scope=global&provider=e2e-llm") {
        return Promise.resolve({
          status: "unavailable",
          updatedAt: null,
          provider: { id: "e2e-llm", name: "E2E LLM", source: "custom" },
          models: [
            {
              id: "e2e-model",
              name: "E2E Model",
              context: 1000,
              output: 256,
              attachment: true,
              reasoning: false,
              toolCall: true,
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    const wrapper = await mountPage(boot(props("global")));
    await wrapper.get("#setting-llm-model > summary").trigger("click");
    await button(wrapper, "#setting-llm-model", LABELS.pickers.chooseModel)?.trigger("click");
    await flushPickers();

    expect(openDialog(wrapper).get('[role="alert"]').text()).toContain("Catalog unavailable");
    await openDialog(wrapper).get('[role="alert"] button').trigger("click");
    await flushPickers();
    expect(wrapper.text()).toContain(LABELS.pickers.unavailable);
    expect(openDialog(wrapper).get('[role="option"]').text()).toContain("E2E Model");
    await openDialog(wrapper)
      .findAll("button")
      .find((entry) => entry.text().includes(LABELS.pickers.close))
      ?.trigger("click");
    await flushPromises();

    mocks.apiQuery.mockImplementation((path: string) => {
      if (path === "/api/ui/model-picker?scope=global") {
        return Promise.resolve({ status: "fresh", updatedAt: null, providers: [] });
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
    const empty = await mountPage(boot(props("global")));
    await empty.get("#setting-llm-model > summary").trigger("click");
    await button(empty, "#setting-llm-model", LABELS.pickers.chooseModel)?.trigger("click");
    await flushPickers();

    expect(openDialog(empty).text()).toContain(LABELS.pickers.noProviders);
    await openDialog(empty)
      .findAll("button")
      .find((entry) => entry.text().includes(LABELS.pickers.manualEntry))
      ?.trigger("click");
    await flushPromises();
    expect(empty.find("#setting-llm-model input[name='value']").exists()).toBe(true);
  });

  it("browses providers, fills the provider input without submitting, focuses the key field, and saves it", async () => {
    mocks.apiMutation.mockResolvedValue({ ok: true });
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path === "/api/ui/model-catalog/providers") {
        return Promise.resolve({
          status: "fresh",
          updatedAt: null,
          providers: [
            { id: "deepseek", name: "DeepSeek", source: "catalog" },
            { id: "e2e-llm", name: "E2E LLM", source: "custom" },
          ],
        });
      }
      if (path === "/api/ui/settings?scope=global") {
        return Promise.resolve(props("global"));
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
    const wrapper = await mountPage(
      boot(props("global")),
      "/settings",
      testRouter(),
      document.body,
    );
    const add = wrapper.get("#providers details.provider-add");

    await add
      .findAll("button")
      .find((entry) => entry.text().includes(LABELS.pickers.browseProviders))
      ?.trigger("click");
    await flushPickers();

    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/model-catalog/providers");
    expect(mocks.apiMutation).not.toHaveBeenCalled();
    const dialog = openDialog(wrapper);
    const options = dialog.findAll('[role="option"]');
    expect(options).toHaveLength(2);
    const custom = options.find((option) => option.text().includes("E2E LLM"));
    expect(custom?.text()).toContain(LABELS.pickers.customBadge);

    await custom?.trigger("click");
    await flushPromises();

    expect(wrapper.find("#providers dialog.picker-dialog").exists()).toBe(false);
    expect((add.get("#provider-new").element as HTMLInputElement).value).toBe("e2e-llm");
    expect(document.activeElement).toBe(add.get("#provider-new-key").element);
    expect(mocks.apiMutation).not.toHaveBeenCalled();

    await add.get("#provider-new-key").setValue("browsed-secret");
    await add.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings/provider", {
      json: expect.objectContaining({
        scope: "global",
        provider: "e2e-llm",
        action: "set",
        key: "browsed-secret",
      }),
    });
    expect(wrapper.html()).not.toContain("browsed-secret");

    await add.get("#provider-new").setValue("typed-custom");
    await add.get("#provider-new-key").setValue("typed-secret");
    await add.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenLastCalledWith("/api/settings/provider", {
      json: expect.objectContaining({
        scope: "global",
        provider: "typed-custom",
        action: "set",
        key: "typed-secret",
      }),
    });
    expect(wrapper.html()).not.toContain("typed-secret");
    wrapper.unmount();
  });
});
