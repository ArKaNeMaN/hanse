import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliIo } from "../src/cli/cli.js";
import { runCli } from "../src/cli/cli.js";
import type { CommandContext } from "../src/cli/commands.js";
import {
  DEFAULT_METRICS_EXPORT_WINDOW,
  MAX_METRICS_EXPORT_HOURS,
  metricsExportCommand,
  parseMetricsWindow,
} from "../src/cli/metrics-export.js";
import { openDatabase, runMigrations } from "../src/store/index.js";
import {
  insertAppProcessSamples,
  insertHostMemorySample,
  insertServiceMemorySamples,
} from "../src/store/memory-diagnostics.js";
import { insertMemorySamples } from "../src/store/memory-samples.js";

const NOW = "2026-12-20T12:00:00.000Z";
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): { ctx: CommandContext; lines: string[]; dbPath: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-metrics-export-"));
  dirs.push(dir);
  const stateHome = path.join(dir, "state");
  const stateDir = path.join(stateHome, "hanse");
  const dbPath = path.join(stateDir, "coordinator.db");
  mkdirSync(stateDir, { recursive: true });
  const db = openDatabase(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','Alpha','main','/workspace/p',?,?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:web','p','web','apps/web','AGENTS.md',?)",
  ).run(NOW);
  const sample = {
    appId: "p:web",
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
  insertMemorySamples(db, [sample], "2026-12-20T11:30:00.000Z");
  insertMemorySamples(db, [sample], "2026-12-19T10:00:00.000Z");
  insertAppProcessSamples(
    db,
    [
      {
        appId: "p:web",
        processes: [{ name: "opencode", processCount: 2, rssBytes: 1_500 }],
      },
    ],
    "2026-12-20T11:00:00.000Z",
  );
  insertHostMemorySample(
    db,
    {
      totalBytes: 8_000,
      availableBytes: 3_000,
      swapTotalBytes: 1_000,
      swapFreeBytes: 900,
      freeBytes: 2_000,
      buffersBytes: 200,
      cachedBytes: 800,
      reclaimableBytes: 100,
      shmemBytes: 50,
    },
    "2026-12-20T11:30:00.000Z",
  );
  insertServiceMemorySamples(
    db,
    [
      {
        service: "coordinator",
        usageBytes: sample.usageBytes,
        workingSetBytes: sample.workingSetBytes,
        limitBytes: sample.limitBytes,
        anonBytes: sample.anonBytes,
        fileBytes: sample.fileBytes,
        activeFileBytes: sample.activeFileBytes,
        inactiveFileBytes: sample.inactiveFileBytes,
        shmemBytes: sample.shmemBytes,
        kernelStackBytes: sample.kernelStackBytes,
        slabBytes: sample.slabBytes,
        sockBytes: sample.sockBytes,
        pgfault: sample.pgfault,
        pgmajfault: sample.pgmajfault,
        cpuUsageUsec: sample.cpuUsageUsec,
        pids: sample.pids,
      },
    ],
    "2026-12-20T11:30:00.000Z",
  );
  db.prepare(
    `INSERT INTO agent_run_events
       (app_id, attempt_id, seq, state, phase, source, reason, error_code, message, created_at)
     VALUES ('p:web', 'a1', 1, 'error', 'failed', 'runtime', 'oom_killed', 'oom_killed', 'old oom', ?)`,
  ).run("2026-12-20T11:10:00.000Z");
  db.prepare(
    `INSERT INTO agent_run_events
       (app_id, attempt_id, seq, state, phase, source, reason, error_code, message, created_at)
     VALUES ('p:web', 'a1', 2, 'error', 'failed', 'runtime', 'crashed', 'runtime_unavailable', 'no', ?)`,
  ).run("2026-12-20T11:20:00.000Z");
  db.close();
  const lines: string[] = [];
  const io: CliIo = {
    stdout: (line) => lines.push(line),
    stderr: (line) => lines.push(line),
  };
  return { ctx: { cwd: dir, stateHome, io }, lines, dbPath };
}

describe("metrics export CLI", () => {
  it("parses bounded windows", () => {
    const now = Date.parse(NOW);
    expect(parseMetricsWindow(undefined, now)).toMatchObject({
      label: DEFAULT_METRICS_EXPORT_WINDOW,
      ms: 7 * 24 * 60 * 60 * 1_000,
      to: NOW,
      from: "2026-12-13T12:00:00.000Z",
    });
    expect(parseMetricsWindow("24h", now).from).toBe("2026-12-19T12:00:00.000Z");
    expect(parseMetricsWindow("2d", now).ms).toBe(48 * 60 * 60 * 1_000);
    expect(() => parseMetricsWindow("0h", now)).toThrow();
    expect(() => parseMetricsWindow("14", now)).toThrow();
    expect(() => parseMetricsWindow(`${MAX_METRICS_EXPORT_HOURS + 1}h`, now)).toThrow();
  });

  it("streams metadata, observations, and OOM events inside the window as NDJSON", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture();
    expect(await metricsExportCommand({ window: "24h" }, f.ctx)).toBe(0);
    const records = f.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toMatchObject({
      type: "meta",
      schemaVersion: 1,
      generatedAt: NOW,
      window: { from: "2026-12-19T12:00:00.000Z", to: NOW, label: "24h" },
      counts: {
        apps: 1,
        appSamples: 1,
        appProcessSamples: 1,
        hostSamples: 1,
        serviceSamples: 1,
        oomEvents: 1,
      },
    });
    expect(records[1]).toMatchObject({
      type: "app",
      id: "p:web",
      projectId: "p",
      projectName: "Alpha",
      appKey: "web",
      path: "apps/web",
    });
    const sample = records.find((record) => record.type === "app_sample");
    expect(sample).toMatchObject({
      sampledAt: "2026-12-20T11:30:00.000Z",
      workingSetBytes: 8_000,
      activeFileBytes: 1_000,
      cpuUsageUsec: 9_876_543,
      pids: 36,
    });
    expect(records.find((record) => record.type === "app_process_sample")).toMatchObject({
      appId: "p:web",
      name: "opencode",
      processCount: 2,
      rssBytes: 1_500,
    });
    expect(records.find((record) => record.type === "host_sample")).toMatchObject({
      availableBytes: 3_000,
      cachedBytes: 800,
    });
    expect(records.find((record) => record.type === "service_sample")).toMatchObject({
      service: "coordinator",
      cpuUsageUsec: 9_876_543,
    });
    const oom = records.filter((record) => record.type === "oom_event");
    expect(oom).toEqual([
      expect.objectContaining({
        appId: "p:web",
        attemptId: "a1",
        reason: "oom_killed",
        createdAt: "2026-12-20T11:10:00.000Z",
      }),
    ]);
    expect(records.some((record) => JSON.stringify(record).includes("old sample"))).toBe(false);
  });

  it("validates CLI action and window errors and missing database", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const f = fixture();
    const badWindow = await metricsExportCommand({ window: "14" }, f.ctx);
    expect(badWindow).toBe(2);
    expect(f.lines.join("\n")).toContain("metrics export: window must look like");
    expect(await runCli(["metrics"], f.ctx.io)).toBe(2);
    expect(await runCli(["metrics", "bogus"], f.ctx.io)).toBe(2);
    const missingLines: string[] = [];
    const missingIo: CliIo = {
      stdout: (line) => missingLines.push(line),
      stderr: (line) => missingLines.push(line),
    };
    expect(
      await runCli(["metrics", "export", "--db", path.join(f.ctx.cwd, "missing.db")], missingIo),
    ).toBe(1);
    expect(missingLines.join("\n")).toContain("metrics export: cannot open");
  });
});
