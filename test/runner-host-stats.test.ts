import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DockerRuntime } from "../src/runner/docker.js";
import { parseHostMeminfo, readHostMeminfo } from "../src/runner/host-memory.js";
import { RunnerService } from "../src/runner/server.js";
import { loadRunnerEnvironment } from "../src/runner/validate.js";

const servers: Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const MEMINFO = `MemTotal:        16384000 kB
MemFree:          1000000 kB
MemAvailable:     3145728 kB
Buffers:           200000 kB
Cached:           2500000 kB
SwapCached:        100000 kB
SReclaimable:      150000 kB
Shmem:             500000 kB
SwapTotal:       10240000 kB
SwapFree:         9000000 kB
`;

describe("parseHostMeminfo", () => {
  it("parses KiB fields into bytes and clamps nonsense", () => {
    expect(parseHostMeminfo(MEMINFO)).toEqual({
      totalBytes: 16384000 * 1024,
      availableBytes: 3145728 * 1024,
      swapTotalBytes: 10240000 * 1024,
      swapFreeBytes: 9000000 * 1024,
      freeBytes: 1000000 * 1024,
      buffersBytes: 200000 * 1024,
      cachedBytes: 2500000 * 1024,
      reclaimableBytes: 150000 * 1024,
      shmemBytes: 500000 * 1024,
    });
    const clamped = parseHostMeminfo(
      "MemTotal: 100 kB\nMemAvailable: 500 kB\nSwapTotal: 10 kB\nSwapFree: 20 kB\n",
    );
    expect(clamped).toEqual({
      totalBytes: 100 * 1024,
      availableBytes: 100 * 1024,
      swapTotalBytes: 10 * 1024,
      swapFreeBytes: 10 * 1024,
    });
  });

  it("derives MemAvailable from the fallback fields when absent", () => {
    const fallback = [
      "MemTotal: 1000 kB",
      "MemFree: 100 kB",
      "Buffers: 50 kB",
      "Cached: 200 kB",
      "SReclaimable: 100 kB",
      "Shmem: 40 kB",
      "SwapTotal: 0 kB",
      "SwapFree: 0 kB",
    ].join("\n");
    expect(parseHostMeminfo(fallback)?.availableBytes).toBe((100 + 50 + 200 + 100 - 40) * 1024);
  });

  it("treats missing swap as zero and rejects malformed or incomplete input", () => {
    expect(parseHostMeminfo("MemTotal: 1000 kB\nMemAvailable: 200 kB\n")).toEqual({
      totalBytes: 1000 * 1024,
      availableBytes: 200 * 1024,
      swapTotalBytes: 0,
      swapFreeBytes: 0,
    });
    expect(parseHostMeminfo("MemTotal: 0 kB\nMemAvailable: 0 kB\n")).toBeUndefined();
    expect(parseHostMeminfo("MemTotal: 1000 kB\n")).toBeUndefined();
    expect(
      parseHostMeminfo("MemTotal: 1000 kB\nMemAvailable: 200 kB\nSwapTotal: 1 kB\n"),
    ).toBeUndefined();
    expect(
      parseHostMeminfo("MemTotal: 10 kB\nMemTotal: 20 kB\nMemAvailable: 5 kB\n"),
    ).toBeUndefined();
    expect(parseHostMeminfo("MemTotal: -1 kB\nMemAvailable: 0 kB\n")).toBeUndefined();
    expect(
      parseHostMeminfo(
        "MemTotal: 1000 kB\nMemFree: 1 kB\nBuffers: 1 kB\nCached: 1 kB\nSReclaimable: 1 kB\n",
      ),
    ).toBeUndefined();
  });

  it("reads from disk and returns undefined on missing files", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-meminfo-"));
    dirs.push(dir);
    const file = path.join(dir, "meminfo");
    writeFileSync(file, MEMINFO);
    expect(readHostMeminfo(file)?.totalBytes).toBe(16384000 * 1024);
    expect(readHostMeminfo(path.join(dir, "missing"))).toBeUndefined();
  });

  it("validates the optional meminfo path config", () => {
    expect(loadRunnerEnvironment({}).hostMeminfoPath).toBe("/proc/meminfo");
    expect(
      loadRunnerEnvironment({ HANSE_HOST_MEMINFO_PATH: "/host/proc/meminfo" }).hostMeminfoPath,
    ).toBe("/host/proc/meminfo");
    expect(() => loadRunnerEnvironment({ HANSE_HOST_MEMINFO_PATH: "relative/meminfo" })).toThrow();
  });
});

describe("runner host stats route", () => {
  function start(configPath: string): Promise<{ port: number; server: Server }> {
    const service = new RunnerService({
      config: {
        token: "runtime-token",
        hostWorkspace: "/tmp/workspace",
        hostAgents: "/tmp/agents",
        allowedImages: new Set(["agent-default:test"]),
        coordinatorContainer: "hanse",
        dockerSocket: "/var/run/docker.sock",
        dockerApiVersion: "v1.41",
        hostRunnerTmp: "/tmp/runner-tmp",
        hostMeminfoPath: configPath,
      },
      docker: {} as DockerRuntime,
    });
    const server = service.createServer();
    servers.push(server);
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resolve({ port, server });
      });
    });
  }

  it("returns host stats, enforces auth/method, and maps unreadable files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-meminfo-route-"));
    dirs.push(dir);
    const file = path.join(dir, "meminfo");
    writeFileSync(file, MEMINFO);
    const ok = await start(file);

    const unauthorized = await fetch(`http://127.0.0.1:${ok.port}/v1/host-stats`);
    expect(unauthorized.status).toBe(401);
    const stats = await fetch(`http://127.0.0.1:${ok.port}/v1/host-stats`, {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(stats.status).toBe(200);
    expect(await stats.json()).toEqual({
      totalBytes: 16384000 * 1024,
      availableBytes: 3145728 * 1024,
      swapTotalBytes: 10240000 * 1024,
      swapFreeBytes: 9000000 * 1024,
      freeBytes: 1000000 * 1024,
      buffersBytes: 200000 * 1024,
      cachedBytes: 2500000 * 1024,
      reclaimableBytes: 150000 * 1024,
      shmemBytes: 500000 * 1024,
    });
    const wrongMethod = await fetch(`http://127.0.0.1:${ok.port}/v1/host-stats`, {
      method: "POST",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(wrongMethod.status).toBe(405);

    const missing = await start(path.join(dir, "missing"));
    const failed = await fetch(`http://127.0.0.1:${missing.port}/v1/host-stats`, {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error: "host memory statistics are unavailable",
      code: "host_stats_unavailable",
    });
  });
});
