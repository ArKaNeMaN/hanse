import type { SqliteDatabase } from "./database.js";
import {
  MEMORY_SAMPLE_PRUNE_BATCH,
  MEMORY_SAMPLE_RETENTION_MS,
  pruneMemorySamples,
} from "./memory-samples.js";

/** Stable keys for the shared coordinator services whose containers are sampled. */
export type ServiceContainerKey = "coordinator" | "runner" | "ide";

/** Richer container metric fields shared by app and service samples. */
export interface ContainerMetricDetails {
  usageBytes: number;
  workingSetBytes: number;
  limitBytes: number;
  anonBytes?: number | null;
  fileBytes?: number | null;
  activeFileBytes?: number | null;
  inactiveFileBytes?: number | null;
  shmemBytes?: number | null;
  kernelStackBytes?: number | null;
  slabBytes?: number | null;
  sockBytes?: number | null;
  pgfault?: number | null;
  pgmajfault?: number | null;
  cpuUsageUsec?: number | null;
  pids?: number | null;
}

export interface AppProcessGroupInput {
  name: string;
  processCount: number;
  rssBytes: number;
}

export interface AppProcessSampleBatch {
  appId: string;
  processes: ReadonlyArray<AppProcessGroupInput>;
}

export interface AppProcessSampleRow extends AppProcessGroupInput {
  appId: string;
  sampledAt: string;
}

export interface HostMemorySampleInput {
  totalBytes: number;
  availableBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
  freeBytes?: number | null;
  buffersBytes?: number | null;
  cachedBytes?: number | null;
  reclaimableBytes?: number | null;
  shmemBytes?: number | null;
}

export interface HostMemorySampleRow extends HostMemorySampleInput {
  sampledAt: string;
}

export interface ServiceMemorySampleInput extends ContainerMetricDetails {
  service: ServiceContainerKey;
}

export interface ServiceMemorySampleRow extends ServiceMemorySampleInput {
  sampledAt: string;
}

export interface BatchInsertResult {
  inserted: number;
  skipped: number;
}

const PROCESS_INSERT_SQL = `INSERT INTO app_process_samples
  (app_id, sampled_at, name, process_count, rss_bytes)
  SELECT @appId, @sampledAt, @name, @processCount, @rssBytes
  WHERE EXISTS (SELECT 1 FROM apps WHERE id = @appId)
  ON CONFLICT(app_id, sampled_at, name) DO NOTHING`;

/** Insert process-group snapshots for one coordinator timestamp; unknown/deleted apps are skipped. */
export function insertAppProcessSamples(
  db: SqliteDatabase,
  samples: ReadonlyArray<AppProcessSampleBatch>,
  sampledAt: string,
): BatchInsertResult {
  if (samples.length === 0) return { inserted: 0, skipped: 0 };
  const exists = db.prepare("SELECT 1 AS present FROM apps WHERE id = ?");
  const insert = db.prepare(PROCESS_INSERT_SQL);
  let inserted = 0;
  let skipped = 0;
  const loggedUnknown = new Set<string>();
  const run = db.transaction(() => {
    for (const sample of samples) {
      if (exists.get(sample.appId) === undefined) {
        skipped += 1;
        if (!loggedUnknown.has(sample.appId)) {
          loggedUnknown.add(sample.appId);
          console.warn(`[store] process_sample_unknown_app app=${sample.appId}`);
        }
        continue;
      }
      for (const group of sample.processes) {
        const result = insert.run({
          appId: sample.appId,
          sampledAt,
          name: group.name,
          processCount: group.processCount,
          rssBytes: group.rssBytes,
        });
        inserted += result.changes;
      }
    }
  });
  run();
  return { inserted, skipped };
}

export function insertHostMemorySample(
  db: SqliteDatabase,
  sample: HostMemorySampleInput,
  sampledAt: string,
): boolean {
  const result = db
    .prepare(
      `INSERT INTO host_memory_samples
         (sampled_at, total_bytes, available_bytes, swap_total_bytes, swap_free_bytes,
          free_bytes, buffers_bytes, cached_bytes, reclaimable_bytes, shmem_bytes)
       VALUES
         (@sampledAt, @totalBytes, @availableBytes, @swapTotalBytes, @swapFreeBytes,
          @freeBytes, @buffersBytes, @cachedBytes, @reclaimableBytes, @shmemBytes)
       ON CONFLICT(sampled_at) DO NOTHING`,
    )
    .run({
      sampledAt,
      totalBytes: sample.totalBytes,
      availableBytes: sample.availableBytes,
      swapTotalBytes: sample.swapTotalBytes,
      swapFreeBytes: sample.swapFreeBytes,
      freeBytes: sample.freeBytes ?? null,
      buffersBytes: sample.buffersBytes ?? null,
      cachedBytes: sample.cachedBytes ?? null,
      reclaimableBytes: sample.reclaimableBytes ?? null,
      shmemBytes: sample.shmemBytes ?? null,
    });
  return result.changes > 0;
}

export function insertServiceMemorySamples(
  db: SqliteDatabase,
  samples: ReadonlyArray<ServiceMemorySampleInput>,
  sampledAt: string,
): BatchInsertResult {
  if (samples.length === 0) return { inserted: 0, skipped: 0 };
  const insert = db.prepare(
    `INSERT INTO service_memory_samples
       (service, sampled_at, usage_bytes, working_set_bytes, limit_bytes, anon_bytes, file_bytes,
        active_file_bytes, inactive_file_bytes, shmem_bytes, kernel_stack_bytes, slab_bytes,
        sock_bytes, pgfault, pgmajfault, cpu_usage_usec, pids)
     VALUES
       (@service, @sampledAt, @usageBytes, @workingSetBytes, @limitBytes, @anonBytes, @fileBytes,
        @activeFileBytes, @inactiveFileBytes, @shmemBytes, @kernelStackBytes, @slabBytes,
        @sockBytes, @pgfault, @pgmajfault, @cpuUsageUsec, @pids)
     ON CONFLICT(service, sampled_at) DO NOTHING`,
  );
  let inserted = 0;
  const run = db.transaction(() => {
    for (const sample of samples) {
      const result = insert.run({
        service: sample.service,
        sampledAt,
        usageBytes: sample.usageBytes,
        workingSetBytes: sample.workingSetBytes,
        limitBytes: sample.limitBytes,
        anonBytes: sample.anonBytes ?? null,
        fileBytes: sample.fileBytes ?? null,
        activeFileBytes: sample.activeFileBytes ?? null,
        inactiveFileBytes: sample.inactiveFileBytes ?? null,
        shmemBytes: sample.shmemBytes ?? null,
        kernelStackBytes: sample.kernelStackBytes ?? null,
        slabBytes: sample.slabBytes ?? null,
        sockBytes: sample.sockBytes ?? null,
        pgfault: sample.pgfault ?? null,
        pgmajfault: sample.pgmajfault ?? null,
        cpuUsageUsec: sample.cpuUsageUsec ?? null,
        pids: sample.pids ?? null,
      });
      inserted += result.changes;
    }
  });
  run();
  return { inserted, skipped: 0 };
}

function pruneTableBatches(db: SqliteDatabase, table: string, cutoff: string): number {
  const statement = db.prepare(
    `DELETE FROM ${table}
     WHERE rowid IN (
       SELECT rowid FROM ${table}
       WHERE sampled_at < ?
       ORDER BY sampled_at ASC
       LIMIT ?
     )`,
  );
  let removed = 0;
  while (true) {
    const result = statement.run(cutoff, MEMORY_SAMPLE_PRUNE_BATCH);
    removed += result.changes;
    if (result.changes < MEMORY_SAMPLE_PRUNE_BATCH) return removed;
  }
}

function retentionCutoff(now: string, retentionMs: number): string {
  return new Date(Date.parse(now) - retentionMs).toISOString();
}

export function pruneAppProcessSamples(
  db: SqliteDatabase,
  now: string,
  retentionMs = MEMORY_SAMPLE_RETENTION_MS,
): number {
  return pruneTableBatches(db, "app_process_samples", retentionCutoff(now, retentionMs));
}

export function pruneHostMemorySamples(
  db: SqliteDatabase,
  now: string,
  retentionMs = MEMORY_SAMPLE_RETENTION_MS,
): number {
  return pruneTableBatches(db, "host_memory_samples", retentionCutoff(now, retentionMs));
}

export function pruneServiceMemorySamples(
  db: SqliteDatabase,
  now: string,
  retentionMs = MEMORY_SAMPLE_RETENTION_MS,
): number {
  return pruneTableBatches(db, "service_memory_samples", retentionCutoff(now, retentionMs));
}

export function pruneMemoryDiagnostics(
  db: SqliteDatabase,
  now: string,
  retentionMs = MEMORY_SAMPLE_RETENTION_MS,
): {
  app: number;
  process: number;
  host: number;
  service: number;
} {
  return {
    app: pruneMemorySamples(db, now, retentionMs),
    process: pruneAppProcessSamples(db, now, retentionMs),
    host: pruneHostMemorySamples(db, now, retentionMs),
    service: pruneServiceMemorySamples(db, now, retentionMs),
  };
}
