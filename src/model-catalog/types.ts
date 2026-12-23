export const MODELS_DEV_URL = "https://models.dev/api.json";
export const CATALOG_TTL_MS = 86_400_000;
export const CATALOG_RETRY_MS = 900_000;
export const CATALOG_TIMEOUT_MS = 15_000;
export const CATALOG_MAX_BYTES = 16 * 1024 * 1024;
export const CATALOG_MAX_PROVIDERS = 1000;
export const CATALOG_MAX_MODELS = 50_000;
export const CATALOG_MAX_MODELS_PER_PROVIDER = 2000;
export const CATALOG_CACHE_VERSION = 1;

export interface CatalogModel {
  id: string;
  name: string;
  context: number;
  output: number;
  attachment: boolean;
  reasoning: boolean;
  toolCall: boolean;
}

export interface CatalogProvider {
  id: string;
  name: string;
  models: CatalogModel[];
}

export type CatalogProviderSource = "catalog" | "custom";

export interface CatalogProviderSummary {
  id: string;
  name: string;
  source: CatalogProviderSource;
}

export type CatalogStatus = "fresh" | "stale" | "unavailable";

export interface CatalogView {
  status: CatalogStatus;
  updatedAt: string | null;
  providers: readonly CatalogProvider[];
}

export interface ModelCatalogSource {
  snapshot(): Promise<CatalogView>;
}

export interface MergedProvider extends CatalogProvider {
  source: CatalogProviderSource;
}

export interface StoredCatalog {
  version: typeof CATALOG_CACHE_VERSION;
  source: string;
  etag: string | null;
  fetchedAt: string;
  checkedAt: string;
  providers: CatalogProvider[];
}

/** A malformed upstream catalog snapshot; never thrown for per-entry skips. */
export class ModelCatalogValidationError extends Error {
  readonly code = "invalid_catalog";

  constructor(message: string) {
    super(message);
    this.name = "ModelCatalogValidationError";
  }
}
