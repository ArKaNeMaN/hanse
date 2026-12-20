import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimeClient } from "../src/agent/client.js";
import type {
  RuntimeAppMemoryStat,
  RuntimeAppProcesses,
  RuntimeServiceStats,
} from "../src/agent/protocol.js";
import {
  DEFAULT_APP_PROCESS_INTERVAL_MS,
  DEFAULT_METRICS_RETENTION_HOURS,
  MAX_METRICS_RETENTION_HOURS,
  resolveMetricsConfig,
} from "../src/coordinator/metrics-config.js";
import type { Logger } from "../src/logging/logger.js";
import { AppMemorySampler } from "../src/opencode/memory-sampler.js";
import { AppProcessSampler } from "../src/opencode/process-sampler.js";
import { ServiceMemorySampler } from "../src/opencode/service-sampler.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";
import {
  insertAppProcessSamples,
  type ServiceMemorySampleInput,
} from "../src/store/memory-diagnostics.js";

const NOW = "2026-12-20T12:00:00.000Z";
const dirs: string[] = [];
const databases: SqliteDatabase[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function loggerStub(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;
}

function fixture(appIds: string[] = ["p:a"]): { db: SqliteDatabase; logger: Logger } {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-metrics-sampler-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main','/tmp',?,?)",
  ).run(NOW, NOW);
  for (const appId of appIds) {
    db.prepare(
      "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES (?, 'p', ?, 'apps/x', 'AGENTS.md', ?)",
    ).run(appId, appId, NOW);
  }
  return { db, logger: loggerStub() };
}

describe("resolveMetricsConfig", () => {
  it("uses seven-day retention and five-minute process snapshots by default", () => {
    const warn = vi.fn();
    expect(resolveMetricsConfig({}, warn)).toEqual({
      retentionMs: DEFAULT_METRICS_RETENTION_HOURS * 60 * 60 * 1_000,
      processIntervalMs: DEFAULT_APP_PROCESS_INTERVAL_MS,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(
      resolveMetricsConfig(
        {
          HANSE_METRICS_RETENTION_HOURS: "24",
          HANSE_APP_PROCESS_INTERVAL_MS: "120000",
        },
        warn,
      ),
    ).toEqual({ retentionMs: 24 * 60 * 60 * 1_000, processIntervalMs: 120_000 });
  });

  it("warns and falls back for invalid retention and process interval values", () => {
    const warn = vi.fn();
    expect(
      resolveMetricsConfig(
        {
          HANSE_METRICS_RETENTION_HOURS: String(MAX_METRICS_RETENTION_HOURS + 1),
          HANSE_APP_PROCESS_INTERVAL_MS: "59999",
        },
        warn,
      ),
    ).toEqual({
      retentionMs: DEFAULT_METRICS_RETENTION_HOURS * 60 * 60 * 1_000,
      processIntervalMs: DEFAULT_APP_PROCESS_INTERVAL_MS,
    });
    expect(warn).toHaveBeenCalledWith(
      "metrics_invalid_config",
      expect.objectContaining({ variable: "HANSE_METRICS_RETENTION_HOURS" }),
    );
    expect(warn).toHaveBeenCalledWith(
      "metrics_invalid_config",
      expect.objectContaining({ variable: "HANSE_APP_PROCESS_INTERVAL_MS" }),
    );
  });
});

describe("extended AppMemorySampler", () => {
  it("persists extended CPU, PID, and memory-breakdown fields", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture();
    const stat: RuntimeAppMemoryStat = {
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
    const runtime = {
      appStats: vi.fn(async () => ({ apps: [stat] })),
    } as unknown as AgentRuntimeClient;
    const sampler = new AppMemorySampler({ db: f.db, runtime, logger: f.logger });
    await sampler.runOnce();
    await sampler.stop();
    expect(
      f.db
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
  });
});

describe("AppProcessSampler", () => {
  it("writes process groups, backs off on unavailable runner, and recovers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture();
    let next: RuntimeAppProcesses | undefined;
    const appProcesses = vi.fn(async () => next);
    const runtime = { appProcesses } as unknown as AgentRuntimeClient;
    const sampler = new AppProcessSampler({
      db: f.db,
      runtime,
      logger: f.logger,
      intervalMs: 30_000,
    });

    next = {
      apps: [
        {
          appId: "p:a",
          processes: [{ name: "opencode", processCount: 2, rssBytes: 1_500 }],
        },
      ],
    };
    sampler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 1,
    });

    next = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.logger.warn).toHaveBeenCalledWith(
      "app_process_sampler_unavailable",
      expect.objectContaining({ error: expect.any(String) }),
    );
    expect(appProcesses).toHaveBeenCalledTimes(2);

    next = { apps: [] };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(appProcesses).toHaveBeenCalledTimes(3);
    expect(f.logger.info).toHaveBeenCalledWith("app_process_sampler_recovered");
    await sampler.stop();
  });

  it("drops a response that arrives after stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture();
    let resolveStats: ((value: RuntimeAppProcesses) => void) | undefined;
    const appProcesses = vi.fn(
      () =>
        new Promise<RuntimeAppProcesses>((resolve) => {
          resolveStats = resolve;
        }),
    );
    const sampler = new AppProcessSampler({
      db: f.db,
      runtime: { appProcesses } as unknown as AgentRuntimeClient,
      logger: f.logger,
    });
    const tick = sampler.runOnce();
    await Promise.resolve();
    const stopped = sampler.stop();
    resolveStats?.({
      apps: [{ appId: "p:a", processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }] }],
    });
    await stopped;
    await tick;
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 0,
    });
    f.db.close();
  });

  it("prunes process rows older than the configured retention once per hour", async () => {
    vi.useFakeTimers();
    const start = Date.parse(NOW);
    let now = start;
    const f = fixture();
    const runtime = {
      appProcesses: vi.fn(async () => ({ apps: [] })),
    } as unknown as AgentRuntimeClient;
    const sampler = new AppProcessSampler({
      db: f.db,
      runtime,
      logger: f.logger,
      now: () => now,
      retentionMs: 60 * 60 * 1_000,
    });
    insertAppProcessSamples(
      f.db,
      [{ appId: "p:a", processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }] }],
      new Date(start - 2 * 60 * 60 * 1_000).toISOString(),
    );
    await sampler.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 0,
    });
    insertAppProcessSamples(
      f.db,
      [{ appId: "p:a", processes: [{ name: "opencode", processCount: 1, rssBytes: 1 }] }],
      new Date(start - 2 * 60 * 60 * 1_000).toISOString(),
    );
    await sampler.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 1,
    });
    now = start + 60 * 60 * 1_000;
    await sampler.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM app_process_samples").get()).toEqual({
      count: 0,
    });
  });
});

describe("ServiceMemorySampler", () => {
  const service = (key: "coordinator" | "runner" | "ide"): ServiceMemorySampleInput => ({
    service: key,
    usageBytes: 1_000,
    workingSetBytes: 800,
    limitBytes: 2_000,
    anonBytes: 500,
    fileBytes: 200,
    pids: 5,
  });

  it("persists returned services, ignores unknown keys, and handles unavailable data", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture([]);
    let next: RuntimeServiceStats | undefined = {
      services: [
        service("coordinator"),
        service("ide"),
        { ...service("runner"), service: "database" as "runner" },
      ],
    };
    const serviceStats = vi.fn(async () => next);
    const sampler = new ServiceMemorySampler({
      db: f.db,
      runtime: { serviceStats } as unknown as AgentRuntimeClient,
      logger: f.logger,
    });
    sampler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      f.db.prepare("SELECT service FROM service_memory_samples ORDER BY service").all(),
    ).toEqual([{ service: "coordinator" }, { service: "ide" }]);

    next = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.logger.warn).toHaveBeenCalledWith(
      "service_memory_sampler_unavailable",
      expect.objectContaining({ error: expect.any(String) }),
    );
    next = { services: [service("runner")] };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.logger.info).toHaveBeenCalledWith("service_memory_sampler_recovered");
    expect(
      f.db.prepare("SELECT service FROM service_memory_samples ORDER BY service").all(),
    ).toContainEqual({ service: "runner" });
    await sampler.stop();
  });
});
