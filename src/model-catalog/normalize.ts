import {
  CATALOG_CACHE_VERSION,
  CATALOG_MAX_MODELS,
  CATALOG_MAX_MODELS_PER_PROVIDER,
  CATALOG_MAX_PROVIDERS,
  type CatalogModel,
  type CatalogProvider,
  ModelCatalogValidationError,
  type StoredCatalog,
} from "./types.js";

export const MAX_PROVIDER_ID = 128;
export const MAX_MODEL_ID = 256;
export const MAX_COMPOSED_ID = 256;
export const MAX_CATALOG_NAME = 200;
export const MAX_ETAG_CHARS = 1024;
export const MAX_LIMIT = 1_000_000_000;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasC0OrDel(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function compareCatalogIds(left: { id: string }, right: { id: string }): number {
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function normalizeProviderId(raw: string): string | null {
  const id = raw.trim();
  if (id.length < 1 || id.length > MAX_PROVIDER_ID) return null;
  if (id.includes("/") || /\s/.test(id)) return null;
  if (PROTOTYPE_KEYS.has(id) || hasC0OrDel(id)) return null;
  return id;
}

function normalizeModelId(raw: string, providerId: string): string | null {
  const id = raw.trim();
  if (id.length < 1 || id.length > MAX_MODEL_ID) return null;
  if (/\s/.test(id)) return null;
  if (PROTOTYPE_KEYS.has(id) || hasC0OrDel(id)) return null;
  if (`${providerId}/${id}`.length > MAX_COMPOSED_ID) return null;
  return id;
}

export function normalizeCatalogName(value: unknown, fallback: string): string {
  const fallbackName = fallback.slice(0, MAX_CATALOG_NAME);
  if (typeof value !== "string") return fallbackName;
  const trimmed = value.trim();
  if (trimmed.length === 0 || hasControlCharacters(trimmed)) return fallbackName;
  return trimmed.slice(0, MAX_CATALOG_NAME);
}

function validStoredName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < 1 || value.length > MAX_CATALOG_NAME) return false;
  if (value !== value.trim()) return false;
  return !hasControlCharacters(value);
}

function normalizeLimit(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 1 || value > MAX_LIMIT) return null;
  return value;
}

export interface NormalizeCatalogResult {
  providers: CatalogProvider[];
  skippedProviders: number;
  skippedModels: number;
}

/**
 * Normalize the models.dev v1 provider map into a bounded, UI-facing shape.
 *
 * Malformed providers/models below the caps are skipped and counted; an invalid top-level shape,
 * zero valid providers, or any count cap overflow rejects the entire snapshot.
 */
export function normalizeCatalog(raw: unknown): NormalizeCatalogResult {
  if (!isRecord(raw)) {
    throw new ModelCatalogValidationError("catalog must be an object map");
  }
  const providerEntries = Object.entries(raw);
  if (providerEntries.length > CATALOG_MAX_PROVIDERS) {
    throw new ModelCatalogValidationError(
      `catalog has more than ${CATALOG_MAX_PROVIDERS} providers`,
    );
  }

  let skippedProviders = 0;
  let skippedModels = 0;
  let totalModelEntries = 0;
  const seenProviderIds = new Set<string>();
  const providers: CatalogProvider[] = [];

  for (const [rawProviderId, rawProvider] of providerEntries) {
    if (!isRecord(rawProvider) || !isRecord(rawProvider.models)) {
      skippedProviders += 1;
      continue;
    }
    const modelEntries = Object.entries(rawProvider.models);
    if (modelEntries.length > CATALOG_MAX_MODELS_PER_PROVIDER) {
      throw new ModelCatalogValidationError(
        `catalog provider has more than ${CATALOG_MAX_MODELS_PER_PROVIDER} models`,
      );
    }
    totalModelEntries += modelEntries.length;
    if (totalModelEntries > CATALOG_MAX_MODELS) {
      throw new ModelCatalogValidationError(`catalog has more than ${CATALOG_MAX_MODELS} models`);
    }

    const providerId = normalizeProviderId(rawProviderId);
    if (providerId === null || seenProviderIds.has(providerId)) {
      skippedProviders += 1;
      continue;
    }
    seenProviderIds.add(providerId);

    const models: CatalogModel[] = [];
    const seenModelIds = new Set<string>();
    for (const [rawModelId, rawModel] of modelEntries) {
      const modelId = normalizeModelId(rawModelId, providerId);
      if (modelId === null) {
        skippedModels += 1;
        continue;
      }
      if (seenModelIds.has(modelId)) continue;
      if (!isRecord(rawModel) || !isRecord(rawModel.limit)) {
        skippedModels += 1;
        continue;
      }
      const context = normalizeLimit(rawModel.limit.context);
      const output = normalizeLimit(rawModel.limit.output);
      if (context === null || output === null) {
        skippedModels += 1;
        continue;
      }
      seenModelIds.add(modelId);
      models.push({
        id: modelId,
        name: normalizeCatalogName(rawModel.name, modelId),
        context,
        output,
        attachment: rawModel.attachment === true,
        reasoning: rawModel.reasoning === true,
        toolCall: rawModel.tool_call === true,
      });
    }
    models.sort(compareCatalogIds);
    providers.push({
      id: providerId,
      name: normalizeCatalogName(rawProvider.name, providerId),
      models,
    });
  }

  if (providers.length === 0) {
    throw new ModelCatalogValidationError("catalog has no valid providers");
  }
  providers.sort(compareCatalogIds);
  return { providers, skippedProviders, skippedModels };
}

export function validEtag(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < 1 || value.length > MAX_ETAG_CHARS) return false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

export function normalizeEtag(value: string | null | undefined): string | null {
  return validEtag(value) ? value : null;
}

function parseIsoTimestamp(value: unknown): { raw: string; ms: number } | null {
  if (typeof value !== "string" || !ISO_TIMESTAMP_RE.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return { raw: value, ms };
}

function parseStoredProviders(value: unknown): CatalogProvider[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length < 1 || value.length > CATALOG_MAX_PROVIDERS) return undefined;

  const seenProviders = new Set<string>();
  const providers: CatalogProvider[] = [];
  let totalModels = 0;

  for (const rawProvider of value) {
    if (!isRecord(rawProvider)) return undefined;
    if (typeof rawProvider.id !== "string" || typeof rawProvider.name !== "string") {
      return undefined;
    }
    const providerId = normalizeProviderId(rawProvider.id);
    if (providerId === null || providerId !== rawProvider.id) return undefined;
    if (seenProviders.has(providerId) || !validStoredName(rawProvider.name)) return undefined;
    if (!Array.isArray(rawProvider.models)) return undefined;
    if (rawProvider.models.length > CATALOG_MAX_MODELS_PER_PROVIDER) return undefined;
    totalModels += rawProvider.models.length;
    if (totalModels > CATALOG_MAX_MODELS) return undefined;

    const seenModels = new Set<string>();
    const models: CatalogModel[] = [];
    for (const rawModel of rawProvider.models) {
      if (!isRecord(rawModel)) return undefined;
      if (typeof rawModel.id !== "string" || typeof rawModel.name !== "string") {
        return undefined;
      }
      const modelId = normalizeModelId(rawModel.id, providerId);
      if (modelId === null || modelId !== rawModel.id) return undefined;
      if (seenModels.has(modelId) || !validStoredName(rawModel.name)) return undefined;
      const context = normalizeLimit(rawModel.context);
      const output = normalizeLimit(rawModel.output);
      if (context === null || output === null) return undefined;
      if (
        typeof rawModel.attachment !== "boolean" ||
        typeof rawModel.reasoning !== "boolean" ||
        typeof rawModel.toolCall !== "boolean"
      ) {
        return undefined;
      }
      seenModels.add(modelId);
      models.push({
        id: modelId,
        name: rawModel.name,
        context,
        output,
        attachment: rawModel.attachment,
        reasoning: rawModel.reasoning,
        toolCall: rawModel.toolCall,
      });
    }
    models.sort(compareCatalogIds);
    seenProviders.add(providerId);
    providers.push({ id: providerId, name: rawProvider.name, models });
  }

  providers.sort(compareCatalogIds);
  return providers;
}

/**
 * Validate a persisted cache snapshot. Returns `undefined` for any invalid, mismatched, or
 * over-cap cache so the service can ignore it; a future `checkedAt` is clamped to `nowMs`.
 */
export function parseStoredCatalog(
  raw: unknown,
  expectedSource: string,
  nowMs: number = Date.now(),
): StoredCatalog | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.version !== CATALOG_CACHE_VERSION) return undefined;
  if (typeof raw.source !== "string" || raw.source !== expectedSource) return undefined;
  const etag = raw.etag === null ? null : validEtag(raw.etag) ? raw.etag : undefined;
  if (etag === undefined) return undefined;
  const fetchedAt = parseIsoTimestamp(raw.fetchedAt);
  const checkedAt = parseIsoTimestamp(raw.checkedAt);
  if (fetchedAt === null || checkedAt === null) return undefined;
  const providers = parseStoredProviders(raw.providers);
  if (providers === undefined) return undefined;
  const checkedAtValue = checkedAt.ms > nowMs ? new Date(nowMs).toISOString() : checkedAt.raw;
  return {
    version: CATALOG_CACHE_VERSION,
    source: expectedSource,
    etag,
    fetchedAt: fetchedAt.raw,
    checkedAt: checkedAtValue,
    providers,
  };
}
