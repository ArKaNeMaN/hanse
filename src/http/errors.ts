import { DeploymentInProgressError } from "../coordinator/deployment-lock.js";
import { resolveUiPreferences, t as serverT, type UiPreferencesSource } from "../i18n/server.js";
import { DefaultImageUnavailableError, ImageNotReadyError } from "../images/service.js";
import {
  AgentStartingError,
  AgentTokenReconcileError,
  AgentTransitioningError,
  RestartInProgressError,
} from "../opencode/manager.js";
import { DEFAULT_UI_LOCALE, normalizeUiLocale, type UiLocale } from "../shared/i18n/locale.js";
import type { UiPreferences } from "../shared/i18n/preferences.js";
import type { HttpResponse } from "./handler.js";

export type ServerTranslator = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
  count?: number,
) => string;

export interface HttpLocaleContext {
  readonly locale: UiLocale;
  readonly fallbackLocale: UiLocale;
  readonly preferences: UiPreferences;
  readonly tr: ServerTranslator;
}

/**
 * Resolve the effective UI locale for a coordinator request from the settings service.
 *
 * Missing or unreadable settings fall back to en/en so error surfaces never fail while reporting
 * an error. The translator follows the configured locale chain and returns the key as a last resort.
 */
export function httpLocale(settings?: UiPreferencesSource): HttpLocaleContext {
  const preferences = resolveUiPreferences(settings);
  const locale = normalizeUiLocale(preferences.locale, DEFAULT_UI_LOCALE);
  const fallbackLocale = normalizeUiLocale(preferences.fallbackLocale, DEFAULT_UI_LOCALE);
  const tr: ServerTranslator = (key, params, count) =>
    serverT(locale, key, params, count, fallbackLocale);
  return { locale, fallbackLocale, preferences, tr };
}

export function httpTranslator(settings?: UiPreferencesSource): ServerTranslator {
  return httpLocale(settings).tr;
}

export interface LifecycleLocaleOptions {
  readonly tr?: ServerTranslator;
  readonly locale?: UiLocale;
  readonly fallbackLocale?: UiLocale;
  readonly preferences?: UiPreferences;
}

export type LifecycleLocale = ServerTranslator | LifecycleLocaleOptions;

function lifecycleTranslator(locale?: LifecycleLocale): ServerTranslator {
  if (typeof locale === "function") {
    return locale;
  }
  if (locale?.tr !== undefined) {
    return locale.tr;
  }
  const selectedLocale = normalizeUiLocale(
    locale?.locale ?? locale?.preferences?.locale,
    DEFAULT_UI_LOCALE,
  );
  const fallbackLocale = normalizeUiLocale(
    locale?.fallbackLocale ?? locale?.preferences?.fallbackLocale,
    DEFAULT_UI_LOCALE,
  );
  return (key, params, count) => serverT(selectedLocale, key, params, count, fallbackLocale);
}

export interface MappedHttpError {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

/**
 * Map a typed deployment/lifecycle error to its exact HTTP contract.
 *
 * Returns `undefined` for errors the caller should handle itself. Every route that can reach a
 * deployment guard, a restart claim, or token reconciliation uses this helper so the bodies and
 * `Retry-After` header stay identical across JSON and browser form posts.
 */
export function mapLifecycleHttpError(
  error: unknown,
  locale?: LifecycleLocale,
): MappedHttpError | undefined {
  const tr = lifecycleTranslator(locale);
  if (error instanceof DeploymentInProgressError) {
    return {
      status: 409,
      body: {
        error: "deployment_in_progress",
        message: tr("errors.lifecycle.deploymentInProgress", {
          detail: error.phase ?? error.operation,
        }),
        retryAfter: 30,
      },
      headers: { "retry-after": "30" },
    };
  }
  if (error instanceof AgentTransitioningError) {
    return {
      status: 409,
      body: {
        error: tr("errors.lifecycle.agentTransitioning"),
        code: "agent_transitioning",
      },
      headers: { "retry-after": "5" },
    };
  }
  if (error instanceof RestartInProgressError) {
    return { status: 409, body: { error: "restart_in_progress" } };
  }
  if (error instanceof AgentStartingError) {
    return {
      status: 503,
      body: {
        error: tr("errors.lifecycle.agentStarting"),
        code: "agent_starting",
      },
      headers: { "retry-after": "5" },
    };
  }
  if (error instanceof AgentTokenReconcileError) {
    return { status: 500, body: { error: "agent_token_reconcile_failed" } };
  }
  if (error instanceof ImageNotReadyError) {
    return {
      status: 409,
      body: {
        error: "image_not_ready",
        code: "image_not_ready",
        message: error.message,
        appId: error.appId,
        state: error.state,
        imageStatus: error.imageStatus,
        buildConfigured: error.buildConfigured,
      },
    };
  }
  if (error instanceof DefaultImageUnavailableError) {
    return {
      status: 503,
      body: {
        error: "default_image_unavailable",
        code: "default_image_unavailable",
        message: error.message,
        appId: error.appId,
        state: error.state,
      },
    };
  }
  return undefined;
}

/** Convert a typed lifecycle error to a ready HTTP response, or `undefined` when unmapped. */
export function lifecycleErrorResponse(
  error: unknown,
  locale?: LifecycleLocale,
): HttpResponse | undefined {
  const mapped = mapLifecycleHttpError(error, locale);
  if (mapped === undefined) {
    return undefined;
  }
  return {
    status: mapped.status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(mapped.body),
    ...(mapped.headers === undefined ? {} : { headers: mapped.headers }),
  };
}
