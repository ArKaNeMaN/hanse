export const DEFAULT_METRICS_RETENTION_HOURS = 168;
export const MIN_METRICS_RETENTION_HOURS = 1;
export const MAX_METRICS_RETENTION_HOURS = 720;
export const DEFAULT_APP_PROCESS_INTERVAL_MS = 300_000;
export const MIN_APP_PROCESS_INTERVAL_MS = 60_000;

export interface MetricsConfig {
  /** Raw observation retention in milliseconds for app/process/host/service samples. */
  retentionMs: number;
  /** Process-group snapshot interval in milliseconds. */
  processIntervalMs: number;
}

type ConfigWarn = (message: string, fields?: Record<string, unknown>) => void;

function defaultWarn(message: string, fields?: Record<string, unknown>): void {
  const suffix = fields === undefined ? "" : ` ${JSON.stringify(fields)}`;
  console.warn(`[metrics] ${message}${suffix}`);
}

function integerEnv(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  min: number,
  max: number,
  warn: ConfigWarn,
): number {
  const raw = env[variable]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    warn("metrics_invalid_config", { variable, value: raw, min, max, fallback });
    return fallback;
  }
  return parsed;
}

export function resolveMetricsConfig(
  env: NodeJS.ProcessEnv = process.env,
  warn: ConfigWarn = defaultWarn,
): MetricsConfig {
  const retentionHours = integerEnv(
    env,
    "HANSE_METRICS_RETENTION_HOURS",
    DEFAULT_METRICS_RETENTION_HOURS,
    MIN_METRICS_RETENTION_HOURS,
    MAX_METRICS_RETENTION_HOURS,
    warn,
  );
  const processIntervalMs = integerEnv(
    env,
    "HANSE_APP_PROCESS_INTERVAL_MS",
    DEFAULT_APP_PROCESS_INTERVAL_MS,
    MIN_APP_PROCESS_INTERVAL_MS,
    Number.MAX_SAFE_INTEGER,
    warn,
  );
  return {
    retentionMs: retentionHours * 60 * 60 * 1_000,
    processIntervalMs,
  };
}
