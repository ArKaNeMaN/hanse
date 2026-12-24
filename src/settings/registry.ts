import { z } from "zod";
import { defaultAppMemoryMb } from "../config/app-resources.js";
import {
  CODE_FONTS,
  DEFAULT_CODE_FONT,
  DEFAULT_CODE_LIGATURES,
  DEFAULT_INTERFACE_FONT,
  INTERFACE_FONTS,
} from "../shared/fonts.js";
import { DEFAULT_UI_LOCALE, SUPPORTED_LOCALES, type UiLocale } from "../shared/i18n/locale.js";
import type { WebToolConfig } from "../web/types.js";
import { apiBaseUrlSchema, chatIdSchema, publicBaseUrlSchema } from "./telegram.js";
import type { EffectiveValue, MergeStrategy, NotificationMode, SettingsScope } from "./types.js";

/** Default model preserves the image-baked OMO baseline. */
export const DEFAULT_LLM_MODEL = "deepseek/deepseek-flash";

/** Default web driver preserves the existing built-in tools. */
export const DEFAULT_WEB_TOOL_CONFIG: WebToolConfig = { driver: "builtin" };

export const DEFAULT_TELEGRAM_API_BASE_URL = "https://api.telegram.org";

export interface SettingsKeyDefinition<T = unknown> {
  /** Stable key used in the database and the settings API. */
  key: string;
  /** Validates a stored or submitted value; a null tombstone is handled before this schema. */
  schema: z.ZodType<T> | z.ZodType<NonNullable<T>>;
  /** How values from wider scopes combine with narrower scopes. */
  merge: MergeStrategy;
  /** Whether an explicit `null` (clear) row is allowed for this key. */
  clearable: boolean;
  /** Effective value when no scope contributes; a function is evaluated per resolve. */
  defaultValue: T | (() => T);
  /** Optional allowed scopes; absent means all scopes. */
  scopes?: readonly SettingsScope[];
}

export const llmModelSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^/\s]+\/\S+$/, "model must be provider/model");

export const deepSeekOptionsSchema = z
  .object({
    provider: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((value) => !/[\s/]/.test(value), "provider must not contain whitespace or '/'"),
    count: z.number().int().min(1).max(20).optional(),
    needContent: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
    maxContentChars: z.number().int().min(1024).max(1048576).optional(),
  })
  .strict();

export const webToolConfigSchema: z.ZodType<WebToolConfig> = z.discriminatedUnion("driver", [
  z.object({ driver: z.literal("builtin") }).strict(),
  z
    .object({
      driver: z.literal("deepseek"),
      options: deepSeekOptionsSchema,
    })
    .strict(),
]);

export const llmModelDefinition: SettingsKeyDefinition<string> = {
  key: "llm.model",
  schema: llmModelSchema,
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_LLM_MODEL,
};

export const webSearchDefinition: SettingsKeyDefinition<WebToolConfig> = {
  key: "web.search",
  schema: webToolConfigSchema,
  merge: "replace",
  clearable: true,
  defaultValue: DEFAULT_WEB_TOOL_CONFIG,
};

export const webFetchDefinition: SettingsKeyDefinition<WebToolConfig> = {
  key: "web.fetch",
  schema: webToolConfigSchema,
  merge: "replace",
  clearable: true,
  defaultValue: DEFAULT_WEB_TOOL_CONFIG,
};

/** Live context auto-compaction switch; a default boolean always exists. */
export const contextAutoCompactEnabledDefinition: SettingsKeyDefinition<boolean> = {
  key: "context.auto_compact.enabled",
  schema: z.boolean(),
  merge: "replace",
  clearable: false,
  defaultValue: false,
};

/** Live auto-compaction threshold as a percentage of the model context window. */
export const contextAutoCompactPercentDefinition: SettingsKeyDefinition<number> = {
  key: "context.auto_compact.percent",
  schema: z.number().int().min(1).max(99),
  merge: "replace",
  clearable: false,
  defaultValue: 80,
};

/** Container memory cap in MB; the default is environment-derived and dynamic per resolve. */
export const runtimeMemoryMbDefinition: SettingsKeyDefinition<number> = {
  key: "runtime.memory_mb",
  schema: z.number().int().min(128).max(65536),
  merge: "replace",
  clearable: false,
  defaultValue: () => defaultAppMemoryMb(),
};

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export const gitUserNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !hasControlCharacters(value), "name must not contain control characters");

export const gitUserEmailSchema = z
  .string()
  .trim()
  .min(3)
  .max(320)
  .refine((value) => !hasControlCharacters(value), "email must not contain control characters")
  .refine(
    (value) => /^[^@\s]+@[^@\s]+$/.test(value),
    "email must contain exactly one @ and no whitespace",
  );

export const gitUserNameDefinition: SettingsKeyDefinition<string | null> = {
  key: "git.user.name",
  schema: gitUserNameSchema,
  merge: "replace",
  clearable: true,
  defaultValue: null,
};

export const gitUserEmailDefinition: SettingsKeyDefinition<string | null> = {
  key: "git.user.email",
  schema: gitUserEmailSchema,
  merge: "replace",
  clearable: true,
  defaultValue: null,
};

export const notificationsModeDefinition: SettingsKeyDefinition<NotificationMode> = {
  key: "notifications.mode",
  schema: z.enum(["off", "attention", "all"]),
  merge: "replace",
  clearable: true,
  defaultValue: "all",
};

export const notificationsTelegramEnabledDefinition: SettingsKeyDefinition<boolean> = {
  key: "notifications.telegram.enabled",
  schema: z.boolean(),
  merge: "replace",
  clearable: true,
  defaultValue: false,
};

export const notificationsTelegramChatIdDefinition: SettingsKeyDefinition<string | null> = {
  key: "notifications.telegram.chat_id",
  schema: chatIdSchema,
  merge: "replace",
  clearable: true,
  defaultValue: null,
};

export const notificationsPublicBaseUrlDefinition: SettingsKeyDefinition<string | null> = {
  key: "notifications.public_base_url",
  schema: publicBaseUrlSchema,
  merge: "replace",
  clearable: true,
  defaultValue: null,
};

export const notificationsTelegramApiBaseUrlDefinition: SettingsKeyDefinition<string | null> = {
  key: "notifications.telegram.api_base_url",
  schema: apiBaseUrlSchema,
  merge: "replace",
  clearable: true,
  defaultValue: DEFAULT_TELEGRAM_API_BASE_URL,
};

export const notificationsIncludeAnswerDefinition: SettingsKeyDefinition<boolean> = {
  key: "notifications.include_answer",
  schema: z.boolean(),
  merge: "replace",
  clearable: true,
  defaultValue: true,
};

const uiLocaleSchema = z.enum(SUPPORTED_LOCALES as unknown as [UiLocale, ...UiLocale[]]);

export const uiLocaleDefinition: SettingsKeyDefinition<UiLocale> = {
  key: "ui.locale",
  schema: uiLocaleSchema,
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_UI_LOCALE,
  scopes: ["global"],
};

export const uiFallbackLocaleDefinition: SettingsKeyDefinition<UiLocale> = {
  key: "ui.fallback_locale",
  schema: uiLocaleSchema,
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_UI_LOCALE,
  scopes: ["global"],
};

export const uiFontInterfaceDefinition: SettingsKeyDefinition<string> = {
  key: "ui.font_interface",
  schema: z.enum(INTERFACE_FONTS as unknown as [string, ...string[]]),
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_INTERFACE_FONT,
  scopes: ["global"],
};

export const uiFontCodeDefinition: SettingsKeyDefinition<string> = {
  key: "ui.font_code",
  schema: z.enum(CODE_FONTS as unknown as [string, ...string[]]),
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_CODE_FONT,
  scopes: ["global"],
};

export const uiCodeLigaturesDefinition: SettingsKeyDefinition<boolean> = {
  key: "ui.code_ligatures",
  schema: z.boolean(),
  merge: "replace",
  clearable: false,
  defaultValue: DEFAULT_CODE_LIGATURES,
  scopes: ["global"],
};

export const notificationsTelegramLocaleDefinition: SettingsKeyDefinition<UiLocale> = {
  key: "notifications.telegram.locale",
  schema: uiLocaleSchema,
  merge: "replace",
  clearable: true,
  defaultValue: DEFAULT_UI_LOCALE,
};

/** Production key registry. */
export const KEY_DEFINITIONS: readonly SettingsKeyDefinition[] = [
  llmModelDefinition,
  webSearchDefinition,
  webFetchDefinition,
  contextAutoCompactEnabledDefinition,
  contextAutoCompactPercentDefinition,
  runtimeMemoryMbDefinition,
  gitUserNameDefinition,
  gitUserEmailDefinition,
  notificationsModeDefinition,
  notificationsTelegramEnabledDefinition,
  notificationsTelegramChatIdDefinition,
  notificationsTelegramLocaleDefinition,
  notificationsPublicBaseUrlDefinition,
  notificationsTelegramApiBaseUrlDefinition,
  notificationsIncludeAnswerDefinition,
  uiLocaleDefinition,
  uiFallbackLocaleDefinition,
  uiFontInterfaceDefinition,
  uiFontCodeDefinition,
  uiCodeLigaturesDefinition,
];

const DEFINITIONS_BY_KEY = new Map(
  KEY_DEFINITIONS.map((definition) => [definition.key, definition]),
);

export function findKeyDefinition(key: string): SettingsKeyDefinition | undefined {
  return DEFINITIONS_BY_KEY.get(key);
}

export function listKeyDefinitions(): readonly SettingsKeyDefinition[] {
  return KEY_DEFINITIONS;
}

/** A raw parsed row at one scope; absent scopes are omitted from the input. */
export interface ResolverRow {
  scope: SettingsScope;
  value: unknown;
}

function resolvedDefault<T>(definition: SettingsKeyDefinition<T>): T {
  const declared = definition.defaultValue;
  const value = typeof declared === "function" ? (declared as () => T)() : declared;
  return structuredClone(value);
}

function invalidWarning(key: string, scope: SettingsScope): string {
  return `invalid stored value for "${key}" at ${scope} scope; ignoring it`;
}

function notClearableWarning(key: string, scope: SettingsScope): string {
  return `"${key}" is not clearable; ignoring the null value at ${scope} scope`;
}

function resolveReplace<T>(
  definition: SettingsKeyDefinition<T>,
  rows: readonly ResolverRow[],
  warnings: string[],
): EffectiveValue<T> {
  let value: T | undefined;
  let source: SettingsScope | undefined;

  for (const row of rows) {
    if (row.value === null) {
      if (!definition.clearable) {
        warnings.push(notClearableWarning(definition.key, row.scope));
        continue;
      }
      value = undefined;
      source = row.scope;
      continue;
    }
    const parsed = definition.schema.safeParse(row.value);
    if (!parsed.success) {
      warnings.push(invalidWarning(definition.key, row.scope));
      continue;
    }
    value = parsed.data;
    source = row.scope;
  }

  if (source === undefined) {
    return {
      value: resolvedDefault(definition),
      state: "default",
      source: "default",
      sources: ["default"],
    };
  }
  if (value === undefined) {
    return { value: null, state: "cleared", source, sources: [source] };
  }
  return { value, state: "set", source, sources: [source] };
}

function resolveAppend<T>(
  definition: SettingsKeyDefinition<T>,
  rows: readonly ResolverRow[],
  warnings: string[],
): EffectiveValue<T> {
  let accumulated: unknown[] | undefined;
  let clearedAt: SettingsScope | undefined;
  const contributors: SettingsScope[] = [];

  for (const row of rows) {
    if (row.value === null) {
      if (!definition.clearable) {
        warnings.push(notClearableWarning(definition.key, row.scope));
        continue;
      }
      accumulated = [];
      contributors.length = 0;
      clearedAt = row.scope;
      continue;
    }
    const parsed = definition.schema.safeParse(row.value);
    if (!parsed.success || !Array.isArray(parsed.data)) {
      warnings.push(invalidWarning(definition.key, row.scope));
      continue;
    }
    accumulated = [...(accumulated ?? []), ...parsed.data];
    contributors.push(row.scope);
    clearedAt = undefined;
  }

  if (accumulated === undefined) {
    return {
      value: resolvedDefault(definition),
      state: "default",
      source: "default",
      sources: ["default"],
    };
  }
  if (contributors.length === 0) {
    const source = clearedAt ?? "default";
    return { value: null, state: "cleared", source, sources: [source] };
  }
  const source = contributors[contributors.length - 1];
  if (source === undefined) {
    return {
      value: resolvedDefault(definition),
      state: "default",
      source: "default",
      sources: ["default"],
    };
  }
  return { value: accumulated as T, state: "set", source, sources: [...contributors] };
}

/**
 * Resolve one key from raw rows supplied wide-to-narrow. This is the pure
 * resolver hook used by tests to exercise `append` without registering a
 * production key.
 */
export function resolveEffectiveValue<T>(
  definition: SettingsKeyDefinition<T>,
  rows: readonly ResolverRow[],
  warnings: string[] = [],
): EffectiveValue<T> {
  if (definition.merge === "append") {
    return resolveAppend(definition, rows, warnings);
  }
  return resolveReplace(definition, rows, warnings);
}
