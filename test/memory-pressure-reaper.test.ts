import { describe, expect, it, vi } from "vitest";
import type { HostMemoryView } from "../src/coordinator/host-memory.js";
import { MemoryPressureReaper } from "../src/coordinator/memory-pressure-reaper.js";
import type { Logger } from "../src/logging/logger.js";
import { openDatabase, runMigrations } from "../src/store/index.js";

const T0 = Date.parse("2026-12-19T00:00:00.000Z");
const MIB = 1024 * 1024;

function criticalView(sampledAt = "2026-12-19T00:00:00.000Z"): HostMemoryView {
  return {
    level: "critical",
    availableBytes: 500 * MIB,
    totalBytes: 8192 * MIB,
    swapTotalBytes: 0,
    swapFreeBytes: 0,
    thresholdBytes: 768 * MIB,
    sampledAt,
  };
}

function fixture() {
  const db = openDatabase(":memory:");
  runMigrations(db);
  for (const [id, name, root] of [
    ["p", "P", "/tmp/p"],
    ["hanse-master", "Hanse master", "/tmp/master"],
  ]) {
    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES (?,?,'main',?,?,?)",
    ).run(id, name, root, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  }
  let now = T0;
  let view: HostMemoryView | null = criticalView();
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const active = new Set<string>();
  const terminal = new Set<string>();
  const stops: Array<{ appId: string; options: unknown }> = [];
  const cooldownErrors = new Set<string>();
  const manager = {
    isRestarting: () => false,
    isLaunching: () => false,
    isBuilding: async () => false,
    stopApp: vi.fn(async (appId: string, options: { guard?: () => Promise<boolean> } = {}) => {
      stops.push({ appId, options });
      if (cooldownErrors.has(appId)) throw new Error("boom");
      if (options.guard !== undefined && !(await options.guard())) return false;
      db.prepare(
        "UPDATE instances SET state = 'stopped', runtime_state = 'stopped', process_phase = 'stopped' WHERE app_id = ?",
      ).run(appId);
      return true;
    }),
  };
  const activity = { isActive: vi.fn(async (appId: string) => active.has(appId)) };
  const terminalSessions = { isActive: (appId: string) => terminal.has(appId) };
  const hostMemory = { view: () => view };
  const reaper = new MemoryPressureReaper({
    db,
    manager,
    activity,
    terminalSessions,
    drain: { isDraining: () => false, isShuttingDown: () => false },
    hostMemory,
    logger,
    intervalMs: 30_000,
    now: () => now,
  });
  function addApp(input: {
    id: string;
    projectId?: string;
    key: string;
    createdAt: string;
    lastActivityAt?: string | null;
    startedAt?: string | null;
  }): void {
    const projectId = input.projectId ?? "p";
    db.prepare(
      "INSERT INTO apps (id,project_id,app_key,path,contract,created_at,last_agent_activity_at) VALUES (?,?,?,?, 'AGENTS.md', ?, ?)",
    ).run(
      input.id,
      projectId,
      input.key,
      `apps/${input.key}`,
      input.createdAt,
      input.lastActivityAt ?? null,
    );
    db.prepare(
      "INSERT INTO instances (id,app_id,state,runtime_state,started_at,process_phase,updated_at) VALUES (?, ?, 'running', 'running', ?, 'ready', ?)",
    ).run(input.id, input.id, input.startedAt ?? null, input.createdAt);
  }
  return {
    db,
    reaper,
    manager,
    activity,
    terminalSessions,
    stops,
    active,
    terminal,
    cooldownErrors,
    addApp,
    setView: (next: HostMemoryView | null) => {
      view = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("MemoryPressureReaper", () => {
  it("does nothing unless the fresh view is critical", async () => {
    const f = fixture();
    f.addApp({ id: "p:a", key: "a", createdAt: "2026-01-01T00:00:00.000Z" });
    f.setView({ ...criticalView(), level: "warning" });
    expect((await f.reaper.runOnce()).stopped).toBeNull();
    f.setView(null);
    expect((await f.reaper.runOnce()).stopped).toBeNull();
    expect(f.stops).toEqual([]);
  });

  it("stops the oldest app including master and records one event per transition", async () => {
    const f = fixture();
    f.addApp({
      id: "p:null-old",
      key: "null-old",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastActivityAt: null,
      startedAt: null,
    });
    f.addApp({
      id: "hanse-master:master",
      projectId: "hanse-master",
      key: "master",
      createdAt: "2026-01-02T00:00:00.000Z",
      lastActivityAt: "2026-01-02T00:00:00.000Z",
    });
    f.addApp({
      id: "p:new",
      key: "new",
      createdAt: "2026-01-03T00:00:00.000Z",
      lastActivityAt: "2026-01-03T00:00:00.000Z",
    });

    const first = await f.reaper.runOnce();
    expect(first.stopped).toBe("p:null-old");
    expect(f.stops[0]?.appId).toBe("p:null-old");
    expect(f.stops[0]?.options).toMatchObject({
      source: "system",
      reason: "memory_pressure",
      rejectIfBusy: true,
    });
    const event = f.db
      .prepare("SELECT scope, type, payload FROM events ORDER BY id DESC LIMIT 1")
      .get() as { scope: string; type: string; payload: string };
    expect(event.scope).toBe("p:null-old");
    expect(event.type).toBe("app.memory_pressure_stopped");
    expect(JSON.parse(event.payload)).toMatchObject({
      appId: "p:null-old",
      level: "critical",
      thresholdBytes: 768 * MIB,
      reason: "memory_pressure",
      sampledAt: "2026-12-19T00:00:00.000Z",
    });

    const same = await f.reaper.runOnce();
    expect(same.stopped).toBeNull();
    expect(f.stops).toHaveLength(1);

    f.setView(criticalView("2026-12-19T00:00:30.000Z"));
    const second = await f.reaper.runOnce();
    expect(second.stopped).toBe("hanse-master:master");
  });

  it("skips active, terminal, and transitioning apps and aborts in the guard", async () => {
    const f = fixture();
    f.addApp({ id: "p:active", key: "active", createdAt: "2026-01-01T00:00:00.000Z" });
    f.addApp({ id: "p:terminal", key: "terminal", createdAt: "2026-01-02T00:00:00.000Z" });
    f.addApp({ id: "p:guard", key: "guard", createdAt: "2026-01-03T00:00:00.000Z" });
    f.addApp({ id: "p:next", key: "next", createdAt: "2026-01-04T00:00:00.000Z" });
    f.active.add("p:active");
    f.terminal.add("p:terminal");
    f.activity.isActive.mockImplementation(async (appId: string) => appId === "p:active");

    const report = await f.reaper.runOnce();
    expect(report.stopped).toBe("p:guard");
    expect(f.stops.map((entry) => entry.appId)).toEqual(["p:guard"]);
    expect(report.skipped.map((entry) => entry.reason)).toEqual(["active", "terminal"]);
  });

  it("honors the guard and cooldowns errors", async () => {
    const f = fixture();
    f.addApp({ id: "p:a", key: "a", createdAt: "2026-01-01T00:00:00.000Z" });
    let activityCalls = 0;
    f.activity.isActive.mockImplementation(async () => {
      activityCalls += 1;
      return activityCalls >= 2;
    });
    const aborted = await f.reaper.runOnce();
    expect(aborted.stopped).toBeNull();
    expect(aborted.skipped.some((entry) => entry.reason === "guard")).toBe(true);

    f.activity.isActive.mockImplementation(async () => false);
    f.cooldownErrors.add("p:a");
    f.setView(criticalView("2026-12-19T00:00:30.000Z"));
    const failed = await f.reaper.runOnce();
    expect(failed.stopped).toBeNull();
    f.advance(60_000);
    f.setView(criticalView("2026-12-19T00:01:00.000Z"));
    const cooled = await f.reaper.runOnce();
    expect(cooled.skipped.some((entry) => entry.reason === "cooldown")).toBe(true);
  });

  it("stop waits for an in-flight stop before resolving", async () => {
    const f = fixture();
    f.addApp({ id: "p:a", key: "a", createdAt: "2026-01-01T00:00:00.000Z" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.manager.stopApp.getMockImplementation();
    f.manager.stopApp.mockImplementationOnce(async (appId, options) => {
      await gate;
      return original?.(appId, options) ?? true;
    });
    const running = f.reaper.runOnce();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    let stopped = false;
    const stopping = f.reaper.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    await running;
    expect(stopped).toBe(true);
  });
});
