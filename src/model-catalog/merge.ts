import type { ModelProvider, ModelProviderModel } from "../model-providers/types.js";
import { compareCatalogIds, normalizeCatalogName } from "./normalize.js";
import type { CatalogModel, CatalogProvider, MergedProvider } from "./types.js";

function toCatalogModel(model: ModelProviderModel): CatalogModel {
  return {
    id: model.id,
    name: normalizeCatalogName(model.name, model.id),
    context: model.limit.context,
    output: model.limit.output,
    attachment: model.attachment === true,
    reasoning: model.reasoning === true,
    toolCall: model.toolCall ?? true,
  };
}

function copyProvider(provider: CatalogProvider, source: MergedProvider["source"]): MergedProvider {
  return {
    id: provider.id,
    name: provider.name,
    source,
    models: provider.models.map((model) => ({ ...model })).sort(compareCatalogIds),
  };
}

/**
 * Merge the normalized catalog with Hanse's custom providers.
 *
 * Custom providers shadow catalog providers by id (name and models authoritative); catalog-only
 * providers remain. Neither input is mutated and both providers and models are id-sorted.
 */
export function mergeProviders(
  catalog: readonly CatalogProvider[],
  custom: readonly ModelProvider[],
): MergedProvider[] {
  const byId = new Map<string, MergedProvider>();
  for (const provider of catalog) {
    byId.set(provider.id, copyProvider(provider, "catalog"));
  }
  for (const provider of custom) {
    byId.set(provider.id, {
      id: provider.id,
      name: normalizeCatalogName(provider.name, provider.id),
      source: "custom",
      models: provider.models.map(toCatalogModel).sort(compareCatalogIds),
    });
  }
  return [...byId.values()].sort(compareCatalogIds);
}
