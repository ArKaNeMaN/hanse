import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  MIGRATIONS,
  openDatabase,
  runMigrations,
  type SqliteDatabase,
} from "../src/store/index.js";
import {
  insertAppProcessSamples,
  insertHostMemorySample,
  insertServiceMemorySamples,
  pruneMemoryDiagnostics,
  type ServiceMemorySampleInput,
} from "../src/store/memory-diagnostics.js";
import { insertMemorySamples } from "../src/store/memory-samples.js";

const NOW = "2026-12-20T12:00:00.000Z";

function seedApp(db: SqliteDatabase, appId = "p:a"): void {
  const projectId = appId.split(":")[0] ?? "p";
  db.prepare(
    "INSERT OR IGNORE INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES (?,?,'main','/tmp',?,?)",
  ).run(projectId, projectId, NOW, NOW);
  db.prepare(
    "INSERT OR IGNORE INTO apps (id,project_id,app_key,path,contract,created_at) VALUES (?,?,?, 'apps/x', 'AGENTS.md', ?)",
  ).run(appId, projectId, appId, NOW);
}

const extendedSample = {
  appId: "p:a",
  usageBytes: 10_000,
  workingSetBytes: 8_000,
  limitBytes: 20_000,
  anonBytes: 5_000,
  fileBytes: 3_000,
  activeFileBytes: 1_000,
  inactiveFileBytes: 2_000,
  shmemBytes: 400,
  kernelStackBytes: 120,
  slabBytes: 300,
  sockBytes: 50,
  pgfault: 12_345,
  pgmajfault: 12,
  cpuUsageUsec: 9_876_543,
  pids: 36,
};

function serviceSample(service: "coordinator" | "runner" | "ide" = "coordinator") {
  return {
    service,
    usageBytes: 1_000,
    workingSetBytes: 800,
    limitBytes: 2_000,
    anonBytes: 500,
    fileBytes: 200,
    activeFileBytes: 100,
    inactiveFileBytes: 150,
    shmemBytes: 20,
    kernelStackBytes: 10,
    slabBytes: 30,
    sockBytes: 4,
    pgfault: 10,
    pgmajfault: 1,
    cpuUsageUsec: 50_000,
    pids: 7,
  } satisfies ServiceMemorySampleInput;
}

describe("migration v33 memory consumption diagnostics", () => {
  it("applies online from v32, preserves existing samples, and adds nullable diagnostics", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 32)) {
      db.exec(migration.sql);
      record.run(
        migration.version,
        migration.name,
        createHash("sha256").update(migration.sql).digest("hex"),
        NOW,
      );
    }
    seedApp(db);
    db.prepare(
      `INSERT INTO app_memory_samples
         (app_id, sampled_at, usage_bytes, working_set_bytes, limit_bytes)
       VALUES ('p:a', ?, 1_000, 700, 2_048)`,
    ).run("2026-12-19T12:00:00.000Z");

    expect(runMigrations(db)).toBe(1);
    expect(runMigrations(db)).toBe(0);

    expect(MIGRATIONS.find((migration) => migration.version === 33)).toMatchObject({
      name: "memory-consumption-diagnostics",
      backwardCompatible: true,
      requiresExclusive: false,
    });
    const old = db
      .prepare(
        `SELECT working_set_bytes AS workingSetBytes, active_file_bytes AS activeFileBytes,
                cpu_usage_usec AS cpuUsageUsec, pids AS pids
         FROM app_memory_samples WHERE app_id = 'p:a'`,
      )
      .get();
    expect(old).toEqual({
      workingSetBytes: 700,
      activeFileBytes: null,
      cpuUsageUsec: null,
      pids: null,
    });
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('app_process_samples','host_memory_samples','service_memory_samples') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(tables).toEqual([
      "app_process_samples",
      "host_memory_samples",
      "service_memory_samples",
    ]);
    db.close();
  });

  it("stores extended app sample fields and enforces non-negative diagnostics", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    seedApp(db);
    expect(insertMemorySamples(db, [extendedSample], NOW)).toEqual({ inserted: 1, skipped: 0 });
    expect(
      db
        .prepare(
          `SELECT active_file_bytes AS activeFileBytes, inactive_file_bytes AS inactiveFileBytes,
                  shmem_bytes AS shmemBytes, kernel_stack_bytes AS kernelStackBytes,
                  slab_bytes AS slabBytes, sock_bytes AS sockBytes, pgfault AS pgfault,
                  pgmajfault AS pgmajfault, cpu_usage_usec AS cpuUsageUsec, pids AS pids
           FROM app_memory_samples`,
        )
        .get(),
    ).toEqual({
      activeFileBytes: 1_000,
      inactiveFileBytes: 2_000,
      shmemBytes: 400,
      kernelStackBytes: 120,
      slabBytes: 300,
      sockBytes: 50,
      pgfault: 12_345,
      pgmajfault: 12,
      cpuUsageUsec: 9_876_543,
      pids: 36,
    });
    expect(() =>
      insertMemorySamples(db, [{ ...extendedSample, pids: -1 }], "2026-12-20T12:00:30.000Z"),
    ).toThrow();
    db.close();
  });
});

describe("process, host, and service observation stores", () => {
  it("inserts process groups idempotently, skips unknown apps, and cascades deletes", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    seedApp(db);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const batch = [
        {
          appId: "p:a",
          processes: [
            { name: "opencode", processCount: 2, rssBytes: 1_000 },
            { name: "node", processCount: 1, rssBytes: 500 },
          ],
        },
        {
          appId: "p:ghost",
          processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }],
        },
      ];
      expect(insertAppProcessSamples(db, batch, NOW)).toEqual({ inserted: 2, skipped: 1 });
      expect(insertAppProcessSamples(db, batch, NOW)).toEqual({ inserted: 0, skipped: 1 });
      expect(warn).toHaveBeenCalledWith("[store] process_sample_unknown_app app=p:ghost");
      expect(
        db
          .prepare(
            "SELECT name, process_count AS processCount, rss_bytes AS rssBytes FROM app_process_samples ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "node", processCount: 1, rssBytes: 500 },
        { name: "opencode", processCount: 2, rssBytes: 1_000 },
      ]);
      expect(() =>
        insertAppProcessSamples(
          db,
          [{ appId: "p:a", processes: [{ name: "", processCount: 1, rssBytes: 1 }] }],
          "2026-12-20T12:00:30.000Z",
        ),
      ).toThrow();
      db.prepare("DELETE FROM apps WHERE id = 'p:a'").run();
      expect(db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
        count: 0,
      });
    } finally {
      warn.mockRestore();
    }
    db.close();
  });

  it("stores host samples idempotently and validates totals", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    const sample = {
      totalBytes: 8_000,
      availableBytes: 3_000,
      swapTotalBytes: 1_000,
      swapFreeBytes: 900,
      freeBytes: 2_000,
      buffersBytes: 200,
      cachedBytes: 800,
      reclaimableBytes: 100,
      shmemBytes: 50,
    };
    expect(insertHostMemorySample(db, sample, NOW)).toBe(true);
    expect(insertHostMemorySample(db, sample, NOW)).toBe(false);
    expect(
      db
        .prepare(
          `SELECT total_bytes AS totalBytes, available_bytes AS availableBytes,
                  free_bytes AS freeBytes, buffers_bytes AS buffersBytes,
                  cached_bytes AS cachedBytes, reclaimable_bytes AS reclaimableBytes,
                  shmem_bytes AS shmemBytes
           FROM host_memory_samples`,
        )
        .get(),
    ).toEqual({
      totalBytes: 8_000,
      availableBytes: 3_000,
      freeBytes: 2_000,
      buffersBytes: 200,
      cachedBytes: 800,
      reclaimableBytes: 100,
      shmemBytes: 50,
    });
    expect(() =>
      insertHostMemorySample(db, { ...sample, availableBytes: 9_000 }, "2026-12-20T12:00:30.000Z"),
    ).toThrow();
    db.close();
  });

  it("stores service samples idempotently and rejects unknown service keys", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    expect(
      insertServiceMemorySamples(db, [serviceSample("coordinator"), serviceSample("runner")], NOW),
    ).toEqual({ inserted: 2, skipped: 0 });
    expect(insertServiceMemorySamples(db, [serviceSample("coordinator")], NOW)).toEqual({
      inserted: 0,
      skipped: 0,
    });
    expect(
      db
        .prepare(
          "SELECT service, usage_bytes AS usageBytes, cpu_usage_usec AS cpuUsageUsec FROM service_memory_samples ORDER BY service",
        )
        .all(),
    ).toEqual([
      { service: "coordinator", usageBytes: 1_000, cpuUsageUsec: 50_000 },
      { service: "runner", usageBytes: 1_000, cpuUsageUsec: 50_000 },
    ]);
    expect(() =>
      insertServiceMemorySamples(
        db,
        [{ ...serviceSample(), service: "database" as "coordinator" }],
        "2026-12-20T12:00:30.000Z",
      ),
    ).toThrow();
    db.close();
  });

  it("prunes all observation tables in a custom retention window", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    seedApp(db);
    const pruneNow = "2026-12-20T12:00:00.000Z";
    const cutoff = "2026-12-20T11:00:00.000Z";
    const retentionMs = 60 * 60 * 1_000;
    const oldAt = "2026-12-20T10:59:59.000Z";
    const newAt = "2026-12-20T11:30:00.000Z";
    insertMemorySamples(db, [extendedSample], oldAt);
    insertMemorySamples(db, [extendedSample], cutoff);
    insertMemorySamples(db, [extendedSample], newAt);
    insertAppProcessSamples(
      db,
      [{ appId: "p:a", processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }] }],
      oldAt,
    );
    insertAppProcessSamples(
      db,
      [{ appId: "p:a", processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }] }],
      newAt,
    );
    insertHostMemorySample(
      db,
      { totalBytes: 8, availableBytes: 4, swapTotalBytes: 0, swapFreeBytes: 0 },
      oldAt,
    );
    insertHostMemorySample(
      db,
      { totalBytes: 8, availableBytes: 4, swapTotalBytes: 0, swapFreeBytes: 0 },
      newAt,
    );
    insertServiceMemorySamples(db, [serviceSample()], oldAt);
    insertServiceMemorySamples(db, [serviceSample()], newAt);

    expect(pruneMemoryDiagnostics(db, pruneNow, retentionMs)).toEqual({
      app: 1,
      process: 1,
      host: 1,
      service: 1,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_memory_samples").get()).toEqual({
      count: 2,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 1,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM host_memory_samples").get()).toEqual({
      count: 1,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM service_memory_samples").get()).toEqual({
      count: 1,
    });
    db.close();
  });
});
