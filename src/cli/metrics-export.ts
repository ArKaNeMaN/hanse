import path from "node:path";
import { coordinatorDbPath } from "../runtime/paths.js";
import { openDatabaseReadOnly, type SqliteDatabase } from "../store/index.js";
import type { CommandContext } from "./commands.js";

export const DEFAULT_METRICS_EXPORT_WINDOW = "7d";
export const MAX_METRICS_EXPORT_HOURS = 720;

export interface MetricsExportOptions {
  /** `<positive integer>h|d`; defaults to 7d. */
  window?: string;
  /** Optional database path; defaults to the coordinator state database. */
  db?: string;
}

/** Parse an export window duration into milliseconds, bounded to 30 days. */
export function parseMetricsWindow(
  value: string | undefined,
  now = Date.now(),
): {
  label: string;
  ms: number;
  from: string;
  to: string;
} {
  const label = (value ?? DEFAULT_METRICS_EXPORT_WINDOW).trim();
  const match = /^([1-9][0-9]*)([hd])$/.exec(label);
  if (match === null) {
    throw new Error(
      "window must look like <positive integer>h or <positive integer>d (for example 24h or 7d)",
    );
  }
  const amount = Number(match[1]);
  const hours = match[2] === "d" ? amount * 24 : amount;
  if (
    !Number.isSafeInteger(amount) ||
    !Number.isSafeInteger(hours) ||
    hours > MAX_METRICS_EXPORT_HOURS
  ) {
    throw new Error(`window must be at most ${MAX_METRICS_EXPORT_HOURS} hours (30 days)`);
  }
  const ms = hours * 60 * 60 * 1_000;
  return {
    label,
    ms,
    from: new Date(now - ms).toISOString(),
    to: new Date(now).toISOString(),
  };
}

type Row = Record<string, unknown>;

function emitLine(ctx: CommandContext, record: Row): void {
  ctx.io.stdout(JSON.stringify(record));
}

function count(db: SqliteDatabase, sql: string, from: string, to: string): number {
  const row = db.prepare(sql).get(from, to) as { count?: unknown };
  return typeof row?.count === "number" ? row.count : 0;
}

/**
 * `hanse metrics export` - stream memory-diagnostics observations as NDJSON.
 *
 * Uses a read-only connection and emits one JSON object per line so an operator can redirect and
 * compress a multi-day capture without loading it into memory. No argv/env/credentials are read.
 */
export async function metricsExportCommand(
  options: MetricsExportOptions,
  ctx: CommandContext,
): Promise<number> {
  let window: ReturnType<typeof parseMetricsWindow>;
  try {
    window = parseMetricsWindow(options.window);
  } catch (error) {
    ctx.io.stderr(`metrics export: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const dbPath =
    options.db === undefined ? coordinatorDbPath(ctx.stateHome) : path.resolve(ctx.cwd, options.db);
  let db: ReturnType<typeof openDatabaseReadOnly>;
  try {
    db = openDatabaseReadOnly(dbPath);
  } catch (error) {
    ctx.io.stderr(
      `metrics export: cannot open ${dbPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  try {
    const generatedAt = window.to;
    const appSamplesCount = count(
      db,
      "SELECT COUNT(*) AS count FROM app_memory_samples WHERE sampled_at >= ? AND sampled_at < ?",
      window.from,
      window.to,
    );
    const processSamplesCount = count(
      db,
      "SELECT COUNT(*) AS count FROM app_process_samples WHERE sampled_at >= ? AND sampled_at < ?",
      window.from,
      window.to,
    );
    const hostSamplesCount = count(
      db,
      "SELECT COUNT(*) AS count FROM host_memory_samples WHERE sampled_at >= ? AND sampled_at < ?",
      window.from,
      window.to,
    );
    const serviceSamplesCount = count(
      db,
      "SELECT COUNT(*) AS count FROM service_memory_samples WHERE sampled_at >= ? AND sampled_at < ?",
      window.from,
      window.to,
    );
    const oomEventsCount = count(
      db,
      `SELECT COUNT(*) AS count FROM agent_run_events
       WHERE created_at >= ? AND created_at < ?
         AND (reason = 'oom_killed' OR error_code = 'oom_killed')`,
      window.from,
      window.to,
    );
    const apps = db
      .prepare(
        `SELECT a.id AS id, a.project_id AS projectId, p.name AS projectName,
                a.app_key AS appKey, a.path AS path
         FROM apps a JOIN projects p ON p.id = a.project_id
         ORDER BY a.id`,
      )
      .all() as Row[];

    emitLine(ctx, {
      type: "meta",
      schemaVersion: 1,
      generatedAt,
      window: { from: window.from, to: window.to, label: window.label },
      counts: {
        apps: apps.length,
        appSamples: appSamplesCount,
        appProcessSamples: processSamplesCount,
        hostSamples: hostSamplesCount,
        serviceSamples: serviceSamplesCount,
        oomEvents: oomEventsCount,
      },
    });
    for (const app of apps) {
      emitLine(ctx, { type: "app", ...app });
    }

    const appSamples = db
      .prepare(
        `SELECT app_id AS appId, sampled_at AS sampledAt,
                usage_bytes AS usageBytes, working_set_bytes AS workingSetBytes,
                limit_bytes AS limitBytes, anon_bytes AS anonBytes, file_bytes AS fileBytes,
                active_file_bytes AS activeFileBytes, inactive_file_bytes AS inactiveFileBytes,
                shmem_bytes AS shmemBytes, kernel_stack_bytes AS kernelStackBytes,
                slab_bytes AS slabBytes, sock_bytes AS sockBytes, pgfault AS pgfault,
                pgmajfault AS pgmajfault, cpu_usage_usec AS cpuUsageUsec, pids AS pids
         FROM app_memory_samples
         WHERE sampled_at >= ? AND sampled_at < ?
         ORDER BY sampled_at, app_id`,
      )
      .iterate(window.from, window.to) as Iterable<Row>;
    for (const row of appSamples) emitLine(ctx, { type: "app_sample", ...row });

    const processSamples = db
      .prepare(
        `SELECT app_id AS appId, sampled_at AS sampledAt, name AS name,
                process_count AS processCount, rss_bytes AS rssBytes
         FROM app_process_samples
         WHERE sampled_at >= ? AND sampled_at < ?
         ORDER BY sampled_at, app_id, name`,
      )
      .iterate(window.from, window.to) as Iterable<Row>;
    for (const row of processSamples) emitLine(ctx, { type: "app_process_sample", ...row });

    const hostSamples = db
      .prepare(
        `SELECT sampled_at AS sampledAt, total_bytes AS totalBytes,
                available_bytes AS availableBytes, swap_total_bytes AS swapTotalBytes,
                swap_free_bytes AS swapFreeBytes, free_bytes AS freeBytes,
                buffers_bytes AS buffersBytes, cached_bytes AS cachedBytes,
                reclaimable_bytes AS reclaimableBytes, shmem_bytes AS shmemBytes
         FROM host_memory_samples
         WHERE sampled_at >= ? AND sampled_at < ?
         ORDER BY sampled_at`,
      )
      .iterate(window.from, window.to) as Iterable<Row>;
    for (const row of hostSamples) emitLine(ctx, { type: "host_sample", ...row });

    const serviceSamples = db
      .prepare(
        `SELECT service AS service, sampled_at AS sampledAt,
                usage_bytes AS usageBytes, working_set_bytes AS workingSetBytes,
                limit_bytes AS limitBytes, anon_bytes AS anonBytes, file_bytes AS fileBytes,
                active_file_bytes AS activeFileBytes, inactive_file_bytes AS inactiveFileBytes,
                shmem_bytes AS shmemBytes, kernel_stack_bytes AS kernelStackBytes,
                slab_bytes AS slabBytes, sock_bytes AS sockBytes, pgfault AS pgfault,
                pgmajfault AS pgmajfault, cpu_usage_usec AS cpuUsageUsec, pids AS pids
         FROM service_memory_samples
         WHERE sampled_at >= ? AND sampled_at < ?
         ORDER BY sampled_at, service`,
      )
      .iterate(window.from, window.to) as Iterable<Row>;
    for (const row of serviceSamples) emitLine(ctx, { type: "service_sample", ...row });

    const oomEvents = db
      .prepare(
        `SELECT app_id AS appId, attempt_id AS attemptId, state AS state, phase AS phase,
                reason AS reason, error_code AS errorCode, message AS message,
                created_at AS createdAt
         FROM agent_run_events
         WHERE created_at >= ? AND created_at < ?
           AND (reason = 'oom_killed' OR error_code = 'oom_killed')
         ORDER BY created_at, id`,
      )
      .iterate(window.from, window.to) as Iterable<Row>;
    for (const row of oomEvents) emitLine(ctx, { type: "oom_event", ...row });
    return 0;
  } catch (error) {
    ctx.io.stderr(`metrics export: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    db.close();
  }
}
