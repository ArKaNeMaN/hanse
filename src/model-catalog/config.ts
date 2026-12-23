import { MODELS_DEV_URL } from "./types.js";

export { MODELS_DEV_URL } from "./types.js";

export interface ModelCatalogConfig {
  url: string;
}

type ConfigWarn = (message: string, fields?: Record<string, unknown>) => void;

function defaultWarn(message: string, fields?: Record<string, unknown>): void {
  const suffix = fields === undefined ? "" : ` ${JSON.stringify(fields)}`;
  console.warn(`[model-catalog] ${message}${suffix}`);
}

function validCatalogUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  if (parsed.hostname.length === 0) return null;
  return raw;
}

/**
 * Resolve the upstream models.dev catalog URL from `HANSE_MODEL_CATALOG_URL`.
 *
 * Invalid overrides fall back to the default and emit one bounded warning.
 */
export function resolveModelCatalogConfig(
  env: NodeJS.ProcessEnv = process.env,
  warn: ConfigWarn = defaultWarn,
): ModelCatalogConfig {
  const raw = env.HANSE_MODEL_CATALOG_URL?.trim();
  if (raw === undefined || raw.length === 0) {
    return { url: MODELS_DEV_URL };
  }
  const url = validCatalogUrl(raw);
  if (url === null) {
    warn("model_catalog_config_invalid", {
      variable: "HANSE_MODEL_CATALOG_URL",
      fallback: MODELS_DEV_URL,
    });
    return { url: MODELS_DEV_URL };
  }
  return { url };
}
