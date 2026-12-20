import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { HttpAgentRuntimeClient } from "../src/agent/client.js";
import type { RuntimeHostStats } from "../src/agent/protocol.js";
import {
  DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
  DEFAULT_HOST_MEMORY_RECLAIM_MB,
  DEFAULT_HOST_MEMORY_WARN_MB,
  HOST_MEMORY_LEVEL_META_KEY,
  HostMemoryMonitor,
  nextHostMemoryLevel,
  resolveHostMemoryConfig,
} from "../src/coordinator/host-memory.js";
import { enqueueHostMemoryAlert } from "../src/notifications/host-memory.js";
import { SettingsService } from "../src/settings/index.js";
import { openDatabase, runMigrations } from "../src/store/index.js";
import { getNotificationMeta } from "../src/store/notifications.js";

const MIB = 1024 * 1024;
const T0 = Date.parse("2026-12-19T00:00:00.000Z");

function fixture(options: { enabled?: boolean; mode?: "all" | "attention" | "off" } = {}) {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const settings = new SettingsService({ db, secretKey: randomBytes(32) });
  settings.set("global", {}, "notifications.telegram.enabled", options.enabled ?? true, "test");
  settings.set("global", {}, "notifications.mode", options.mode ?? "all", "test");
  let now = T0;
  const samples: Array<RuntimeHostStats | Error | undefined> = [];
  const runtime = {
    hostStats: vi.fn(async () => {
      const next = samples.shift();
      if (next instanceof Error) throw next;
      return next;
    }),
  };
  const monitor = new HostMemoryMonitor({
    db,
    runtime,
    settings,
    config: {
      warnMb: DEFAULT_HOST_MEMORY_WARN_MB,
      reclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
      hysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
      intervalMs: 30_000,
    },
    now: () => now,
  });
  return {
    db,
    settings,
    runtime,
    monitor,
    samples,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function stat(availableMb: number, totalMb = 8192): RuntimeHostStats {
  return {
    totalBytes: totalMb * MIB,
    availableBytes: availableMb * MIB,
    swapTotalBytes: 1024 * MIB,
    swapFreeBytes: 512 * MIB,
  };
}

describe("host memory config and hysteresis", () => {
  it("uses commented defaults and validates env", () => {
    const warn = vi.fn();
    expect(resolveHostMemoryConfig({}, warn)).toEqual({
      warnMb: DEFAULT_HOST_MEMORY_WARN_MB,
      reclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
      hysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
      intervalMs: 30_000,
    });
    expect(
      resolveHostMemoryConfig(
        {
          HANSE_HOST_MEMORY_WARN_MB: "2048",
          HANSE_HOST_MEMORY_RECLAIM_MB: "512",
          HANSE_HOST_MEMORY_HYSTERESIS_MB: "0",
          HANSE_HOST_MEMORY_INTERVAL_MS: "5000",
        },
        warn,
      ),
    ).toEqual({ warnMb: 2048, reclaimMb: 512, hysteresisMb: 0, intervalMs: 5000 });
    expect(
      resolveHostMemoryConfig(
        {
          HANSE_HOST_MEMORY_WARN_MB: "1000",
          HANSE_HOST_MEMORY_RECLAIM_MB: "1000",
          HANSE_HOST_MEMORY_HYSTERESIS_MB: "64",
        },
        warn,
      ),
    ).toEqual({
      warnMb: DEFAULT_HOST_MEMORY_WARN_MB,
      reclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
      hysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
      intervalMs: 30_000,
    });
    expect(warn).toHaveBeenCalled();
    expect(resolveHostMemoryConfig({ HANSE_HOST_MEMORY_INTERVAL_MS: "10" }, warn).intervalMs).toBe(
      30_000,
    );
  });

  it("applies hysteresis on entry and clear", () => {
    const config = { warnMb: 1536, reclaimMb: 768, hysteresisMb: 256 };
    expect(nextHostMemoryLevel(undefined, 1800 * MIB, config)).toBe("ok");
    expect(nextHostMemoryLevel(undefined, 1536 * MIB, config)).toBe("warning");
    expect(nextHostMemoryLevel(undefined, 768 * MIB, config)).toBe("critical");
    expect(nextHostMemoryLevel("warning", 768 * MIB, config)).toBe("critical");
    expect(nextHostMemoryLevel("warning", 1537 * MIB, config)).toBe("warning");
    expect(nextHostMemoryLevel("warning", 1792 * MIB, config)).toBe("warning");
    expect(nextHostMemoryLevel("warning", 1793 * MIB, config)).toBe("ok");
    expect(nextHostMemoryLevel("critical", 1024 * MIB, config)).toBe("critical");
    expect(nextHostMemoryLevel("critical", 1025 * MIB, config)).toBe("warning");
    expect(nextHostMemoryLevel("critical", 1793 * MIB, config)).toBe("ok");
  });
});

describe("HostMemoryMonitor", () => {
  it("writes one event/alert per transition, persists meta, and avoids initial-ok noise", async () => {
    const f = fixture();
    f.samples.push(stat(2048));
    await f.monitor.runOnce();
    expect(getNotificationMeta(f.db, HOST_MEMORY_LEVEL_META_KEY)).toBe("ok");
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 0 });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 0,
    });
    expect(f.monitor.view()).toMatchObject({ level: "ok", thresholdBytes: null });

    f.advance(30_000);
    f.samples.push(stat(1200));
    await f.monitor.runOnce();
    expect(getNotificationMeta(f.db, HOST_MEMORY_LEVEL_META_KEY)).toBe("warning");
    expect(f.monitor.view()).toMatchObject({
      level: "warning",
      availableBytes: 1200 * MIB,
      totalBytes: 8192 * MIB,
      thresholdBytes: 1536 * MIB,
    });
    const events = f.db.prepare("SELECT scope, type, payload FROM events").all() as Array<{
      scope: string;
      type: string;
      payload: string;
    }>;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ scope: "host", type: "host.memory_level_changed" });
    expect(JSON.parse(events[0]?.payload ?? "{}")).toMatchObject({
      from: "ok",
      to: "warning",
      availableBytes: 1200 * MIB,
    });
    const outbox = f.db
      .prepare("SELECT kind, scope, project_id, app_id, session_id FROM notification_outbox")
      .all() as Array<{
      kind: string;
      scope: string;
      project_id: string | null;
      app_id: string | null;
      session_id: string | null;
    }>;
    expect(outbox).toEqual([
      { kind: "host_memory", scope: "global", project_id: null, app_id: null, session_id: null },
    ]);

    f.advance(30_000);
    f.samples.push(stat(1200));
    await f.monitor.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 1 });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 1,
    });

    f.advance(30_000);
    f.samples.push(stat(600));
    await f.monitor.runOnce();
    expect(f.monitor.view()).toMatchObject({ level: "critical", thresholdBytes: 768 * MIB });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 2 });

    f.advance(30_000);
    f.samples.push(stat(2000));
    await f.monitor.runOnce();
    expect(f.monitor.view()).toMatchObject({ level: "ok", thresholdBytes: null });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 3 });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 3,
    });
  });

  it("restarts without re-sending an unchanged level and supports initial low", async () => {
    const f = fixture();
    f.samples.push(stat(1000));
    await f.monitor.runOnce();
    expect(f.monitor.view()?.level).toBe("warning");
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 1 });

    const second = new HostMemoryMonitor({
      db: f.db,
      runtime: { hostStats: async () => stat(1000) },
      settings: f.settings,
      config: {
        warnMb: DEFAULT_HOST_MEMORY_WARN_MB,
        reclaimMb: DEFAULT_HOST_MEMORY_RECLAIM_MB,
        hysteresisMb: DEFAULT_HOST_MEMORY_HYSTERESIS_MB,
        intervalMs: 30_000,
      },
      now: () => T0 + 30_000,
    });
    await second.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 1 });
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 1,
    });
  });

  it("goes unavailable on failure, stays stale-free, and does not enqueue when notifications are off", async () => {
    const warning = await fixture();
    warning.samples.push(stat(1000));
    await warning.monitor.runOnce();
    warning.advance(200_000);
    expect(warning.monitor.view()).toBeNull();
    warning.samples.push(new Error("runner down"));
    await warning.monitor.runOnce();
    expect(warning.monitor.view()).toBeNull();

    const disabled = fixture({ enabled: false });
    disabled.samples.push(stat(1000));
    await disabled.monitor.runOnce();
    expect(disabled.monitor.view()?.level).toBe("warning");
    expect(disabled.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 0,
    });
    disabled.settings.set("global", {}, "notifications.telegram.enabled", true, "test");
    disabled.advance(30_000);
    disabled.samples.push(stat(1000));
    await disabled.monitor.runOnce();
    expect(disabled.db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 0,
    });
  });

  it("formats and chunks a host_memory notification with a public link", async () => {
    const f = fixture();
    f.settings.set("global", {}, "notifications.public_base_url", "https://hanse.example", "test");
    const inserted = enqueueHostMemoryAlert({
      db: f.db,
      settings: f.settings,
      transition: {
        from: "ok",
        to: "warning",
        availableBytes: 1000 * MIB,
        totalBytes: 8192 * MIB,
        swapTotalBytes: 0,
        swapFreeBytes: 0,
        warnThresholdBytes: 1536 * MIB,
        reclaimThresholdBytes: 768 * MIB,
        sampledAt: "2026-12-19T00:00:00.000Z",
      },
    });
    expect(inserted).toBe(true);
    const row = f.db
      .prepare(
        "SELECT kind, payload_json FROM notification_outbox WHERE chunk_index = (SELECT MAX(chunk_index) FROM notification_outbox)",
      )
      .get() as { kind: string; payload_json: string };
    expect(row.kind).toBe("host_memory");
    const payload = JSON.parse(row.payload_json) as { text: string; link?: { url: string } };
    expect(payload.text).toContain("Host memory low");
    expect(payload.text).toContain("1000 MiB");
    expect(payload.link?.url).toBe("https://hanse.example/");
  });

  it("persists host samples with optional meminfo breakdown and skips failed polls", async () => {
    const f = fixture();
    f.samples.push({
      ...stat(2048),
      freeBytes: 1000 * MIB,
      buffersBytes: 100 * MIB,
      cachedBytes: 800 * MIB,
      reclaimableBytes: 50 * MIB,
      shmemBytes: 20 * MIB,
    });
    await f.monitor.runOnce();
    expect(
      f.db
        .prepare(
          `SELECT total_bytes AS totalBytes, available_bytes AS availableBytes,
                  swap_total_bytes AS swapTotalBytes, swap_free_bytes AS swapFreeBytes,
                  free_bytes AS freeBytes, buffers_bytes AS buffersBytes,
                  cached_bytes AS cachedBytes, reclaimable_bytes AS reclaimableBytes,
                  shmem_bytes AS shmemBytes
           FROM host_memory_samples`,
        )
        .get(),
    ).toEqual({
      totalBytes: 8192 * MIB,
      availableBytes: 2048 * MIB,
      swapTotalBytes: 1024 * MIB,
      swapFreeBytes: 512 * MIB,
      freeBytes: 1000 * MIB,
      buffersBytes: 100 * MIB,
      cachedBytes: 800 * MIB,
      reclaimableBytes: 50 * MIB,
      shmemBytes: 20 * MIB,
    });
    f.advance(30_000);
    f.samples.push(new Error("runner down"));
    await f.monitor.runOnce();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM host_memory_samples").get()).toEqual({
      count: 1,
    });
  });

  it("uses only the host memory view when the runtime client lacks hostStats", async () => {
    const client = new HttpAgentRuntimeClient({
      baseUrl: "http://127.0.0.1:1",
      token: "token",
      fetchImpl: async () => {
        throw new Error("connection refused");
      },
    });
    await expect(client.hostStats?.()).resolves.toBeUndefined();
  });
});
