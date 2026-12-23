/**
 * Client-side DTOs and URL builder for the model catalog and picker endpoints.
 *
 * The server responses are public catalog metadata plus provider ids/names/sources; no provider
 * keys or host-auth values are part of these shapes. Query keys match `/api/ui/settings`
 * (`scope`, `project`, `app`).
 */

export type ModelCatalogStatus = "fresh" | "stale" | "unavailable";
export type ModelCatalogSource = "catalog" | "custom";

export interface ModelPickerTarget {
  readonly scope: "global" | "project" | "app";
  readonly projectId: string | null;
  readonly appKey: string | null;
}

export interface CatalogPickerProvider {
  readonly id: string;
  readonly name: string;
  readonly source: ModelCatalogSource;
}

export interface CatalogPickerModel {
  readonly id: string;
  readonly name: string;
  readonly context: number;
  readonly output: number;
  readonly attachment: boolean;
  readonly reasoning: boolean;
  readonly toolCall: boolean;
}

export interface ModelPickerProvidersResponse {
  readonly status: ModelCatalogStatus;
  readonly updatedAt: string | null;
  readonly providers: readonly CatalogPickerProvider[];
}

export interface ModelPickerModelsResponse {
  readonly status: ModelCatalogStatus;
  readonly updatedAt: string | null;
  readonly provider: CatalogPickerProvider;
  readonly models: readonly CatalogPickerModel[];
}

export interface ModelCatalogProvidersResponse {
  readonly status: ModelCatalogStatus;
  readonly updatedAt: string | null;
  readonly providers: readonly CatalogPickerProvider[];
}

export const MODEL_CATALOG_PROVIDERS_PATH = "/api/ui/model-catalog/providers";

export function scopeQuery(target: ModelPickerTarget): string {
  const params = new URLSearchParams();
  params.set("scope", target.scope);
  if (target.scope !== "global") {
    params.set("project", target.projectId ?? "");
  }
  if (target.scope === "app") {
    params.set("app", target.appKey ?? "");
  }
  return params.toString();
}

export function modelPickerProvidersPath(target: ModelPickerTarget): string {
  return `/api/ui/model-picker?${scopeQuery(target)}`;
}

export function modelPickerModelsPath(target: ModelPickerTarget, providerId: string): string {
  const params = new URLSearchParams(scopeQuery(target));
  params.set("provider", providerId);
  return `/api/ui/model-picker/models?${params.toString()}`;
}
