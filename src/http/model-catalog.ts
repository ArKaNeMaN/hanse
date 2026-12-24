import {
  type CatalogView,
  type ModelCatalogSource,
  mergeProviders,
} from "../model-catalog/index.js";
import { type ResolvedSettings, SettingsValidationError } from "../settings/index.js";
import { buildSite } from "./dashboard.js";
import { httpTranslator } from "./errors.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "./handler.js";
import { parseSettingsTarget, providerConfigured, settingsPageEntities } from "./props/settings.js";
import { authorizeUiRead, jsonResponse } from "./ui-api.js";
import { requireUiVersion } from "./ui-version.js";

export const MODEL_CATALOG_UI_PATHS = [
  "/api/ui/model-catalog/providers",
  "/api/ui/model-picker",
  "/api/ui/model-picker/models",
] as const;

const MODEL_CATALOG_UI_PATH_SET: ReadonlySet<string> = new Set(MODEL_CATALOG_UI_PATHS);

const NO_STORE = { "cache-control": "no-store" } as const;

export function isModelCatalogUiPath(pathname: string): boolean {
  return MODEL_CATALOG_UI_PATH_SET.has(pathname);
}

function unavailableSnapshot(): {
  status: "unavailable";
  updatedAt: null;
  providers: [];
} {
  return { status: "unavailable", updatedAt: null, providers: [] };
}

async function readCatalog(modelCatalog: ModelCatalogSource | undefined): Promise<CatalogView> {
  if (modelCatalog === undefined) {
    return unavailableSnapshot();
  }
  try {
    return await modelCatalog.snapshot();
  } catch {
    return unavailableSnapshot();
  }
}

async function mergedCatalog(deps: HttpDeps) {
  const snapshot = await readCatalog(deps.modelCatalog);
  const custom = deps.modelProviders?.list() ?? [];
  return {
    status: snapshot.status,
    updatedAt: snapshot.updatedAt,
    providers: mergeProviders(snapshot.providers, custom),
  };
}

function configuredProviderIds(resolved: ResolvedSettings): Set<string> {
  const ids = new Set<string>();
  for (const [id, status] of Object.entries(resolved.providerKeys)) {
    if (providerConfigured(status)) {
      ids.add(id);
    }
  }
  return ids;
}

type PickerTarget = { readonly resolved: ResolvedSettings } | { readonly response: HttpResponse };

function resolvePickerTarget(deps: HttpDeps, request: HttpRequest): PickerTarget {
  const tr = httpTranslator(deps.settings);
  if (deps.settings === undefined) {
    return {
      response: jsonResponse(503, { error: tr("errors.settings.notConfigured") }, NO_STORE),
    };
  }
  let scope: ReturnType<typeof parseSettingsTarget>["scope"];
  let target: ReturnType<typeof parseSettingsTarget>["target"];
  try {
    ({ scope, target } = parseSettingsTarget(request.query ?? {}));
  } catch (error) {
    if (error instanceof SettingsValidationError) {
      return { response: jsonResponse(400, { error: error.message }, NO_STORE) };
    }
    throw error;
  }
  const site = buildSite(deps);
  if (settingsPageEntities(site, scope, target) === undefined) {
    return {
      response: jsonResponse(404, { error: tr("errors.api.notFound") }, NO_STORE),
    };
  }
  return { resolved: deps.settings.resolve(target) };
}

async function handleProviders(deps: HttpDeps): Promise<HttpResponse> {
  const { status, updatedAt, providers } = await mergedCatalog(deps);
  return jsonResponse(
    200,
    {
      status,
      updatedAt,
      providers: providers.map(({ id, name, source }) => ({ id, name, source })),
    },
    NO_STORE,
  );
}

async function handlePicker(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const target = resolvePickerTarget(deps, request);
  if ("response" in target) {
    return target.response;
  }
  const { status, updatedAt, providers } = await mergedCatalog(deps);
  const configured = configuredProviderIds(target.resolved);
  return jsonResponse(
    200,
    {
      status,
      updatedAt,
      providers: providers
        .filter((provider) => configured.has(provider.id) && provider.models.length > 0)
        .map(({ id, name, source }) => ({ id, name, source })),
    },
    NO_STORE,
  );
}

async function handlePickerModels(deps: HttpDeps, request: HttpRequest): Promise<HttpResponse> {
  const tr = httpTranslator(deps.settings);
  const target = resolvePickerTarget(deps, request);
  if ("response" in target) {
    return target.response;
  }
  const rawProvider = (request.query as Record<string, unknown> | undefined)?.provider;
  if (typeof rawProvider !== "string" || rawProvider.trim().length === 0) {
    return jsonResponse(400, { error: tr("errors.modelCatalog.providerRequired") }, NO_STORE);
  }
  const providerId = rawProvider.trim();
  const { status, updatedAt, providers } = await mergedCatalog(deps);
  const provider = providers.find((candidate) => candidate.id === providerId);
  const keyStatus = target.resolved.providerKeys[providerId];
  if (
    keyStatus === undefined ||
    !providerConfigured(keyStatus) ||
    provider === undefined ||
    provider.models.length === 0
  ) {
    return jsonResponse(404, { error: tr("errors.api.notFound") }, NO_STORE);
  }
  return jsonResponse(
    200,
    {
      status,
      updatedAt,
      provider: { id: provider.id, name: provider.name, source: provider.source },
      models: provider.models,
    },
    NO_STORE,
  );
}

/**
 * Cookie-only `/api/ui/*` model catalog and credential-aware picker endpoints.
 *
 * Returns `undefined` for non-GET or unknown paths so the caller can keep the existing
 * `/api/ui/*` dispatch and fallthrough. Catalog failures degrade to `status: "unavailable"`
 * and never reject.
 */
export async function handleModelCatalogUiApi(
  deps: HttpDeps,
  request: HttpRequest,
): Promise<HttpResponse | undefined> {
  if (request.method !== "GET" || !isModelCatalogUiPath(request.path)) {
    return undefined;
  }
  const authFailure = authorizeUiRead(deps, request);
  if (authFailure !== undefined) {
    return authFailure;
  }
  const versionFailure = requireUiVersion(request, httpTranslator(deps.settings));
  if (versionFailure !== undefined) {
    return versionFailure;
  }
  if (request.path === "/api/ui/model-catalog/providers") {
    return handleProviders(deps);
  }
  if (request.path === "/api/ui/model-picker") {
    return handlePicker(deps, request);
  }
  return handlePickerModels(deps, request);
}
