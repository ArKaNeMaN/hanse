import { describe, expect, it, vi } from "vitest";
import { RuntimeClientError } from "../src/agent/client.js";
import {
  DEFAULT_IDE_IDLE_STOP_MS,
  type IdeConfig,
  IdeController,
  resolveIdeConfig,
} from "../src/coordinator/ide-controller.js";

const T0 = Date.parse("2026-12-19T00:00:00.000Z");

function baseConfig(overrides: Partial<IdeConfig> = {}): IdeConfig {
  return {
    idleStopMs: DEFAULT_IDE_IDLE_STOP_MS,
    readyTimeoutMs: 1_000,
    pollIntervalMs: 10,
    idleCheckIntervalMs: 0,
    ...overrides,
  };
}

function fixture(
  options: { status?: "running" | "stopped" | "missing" | undefined; probe?: boolean } = {},
) {
  let now = T0;
  let status = options.status === undefined ? "stopped" : options.status;
  const calls = { start: 0, stop: 0 };
  const runtime = {
    ideStatus: vi.fn(async () =>
      status === undefined ? undefined : { state: status as "running" | "stopped" | "missing" },
    ),
    ideStart: vi.fn(async () => {
      calls.start += 1;
      if (status === "missing") {
        throw new RuntimeClientError(409, "IDE container is missing", "ide_missing");
      }
      status = "running";
      return { state: "running" as const };
    }),
    ideStop: vi.fn(async () => {
      calls.stop += 1;
      status = "stopped";
      return { state: "stopped" as const };
    }),
  };
  let ready = options.probe ?? true;
  const probeReady = vi.fn(async () => ready);
  let resolveProbe: ((value: boolean) => void) | undefined;
  let holdProbe = false;
  const sleep = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const controller = new IdeController({
    runtime,
    probeReady: async () => {
      if (holdProbe) {
        return new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        });
      }
      return probeReady();
    },
    drain: { isDraining: () => false, isShuttingDown: () => false },
    config: baseConfig(),
    now: () => now,
    sleep,
  });
  return {
    controller,
    runtime,
    calls,
    probeReady,
    sleep,
    get now() {
      return now;
    },
    advance: (ms: number) => {
      now += ms;
    },
    setReady: (value: boolean) => {
      ready = value;
    },
    setStatus: (value: "running" | "stopped" | "missing" | undefined) => {
      status = value;
    },
    holdProbe: (value: boolean) => {
      holdProbe = value;
    },
    resolveProbe: (value: boolean) => resolveProbe?.(value),
  };
}

describe("resolveIdeConfig", () => {
  it("uses defaults and validates overrides", () => {
    const warn = vi.fn();
    expect(resolveIdeConfig({}, warn)).toMatchObject({
      idleStopMs: DEFAULT_IDE_IDLE_STOP_MS,
      readyTimeoutMs: 30_000,
      pollIntervalMs: 500,
    });
    expect(resolveIdeConfig({ HANSE_IDE_IDLE_STOP_MS: "0" }, warn).idleStopMs).toBe(0);
    expect(resolveIdeConfig({ HANSE_IDE_IDLE_STOP_MS: "60000" }, warn).idleStopMs).toBe(60_000);
    expect(resolveIdeConfig({ HANSE_IDE_IDLE_STOP_MS: "-1" }, warn).idleStopMs).toBe(
      DEFAULT_IDE_IDLE_STOP_MS,
    );
    expect(warn).toHaveBeenCalled();
  });
});

describe("IdeController", () => {
  it("starts on access, reports real phases, and becomes ready", async () => {
    const f = fixture({ status: "stopped", probe: true });
    const first = f.controller.ensureAccess();
    expect(first.state).toBe("starting");
    expect(first.phase).toBe("starting_container");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await vi.waitFor(() => expect(f.controller.status().state).toBe("ready"));
    expect(f.runtime.ideStart).toHaveBeenCalledTimes(1);
    expect(f.calls.start).toBe(1);
    expect(f.controller.status()).toMatchObject({ state: "ready", phase: "ready", error: null });
    const second = f.controller.ensureAccess();
    expect(second.state).toBe("ready");
    expect(f.runtime.ideStart).toHaveBeenCalledTimes(1);
  });

  it("does not start an already running container and waits until ready", async () => {
    const f = fixture({ status: "running", probe: false });
    const started = f.controller.ensureAccess();
    expect(started.state).toBe("starting");
    await vi.waitFor(() => expect(f.controller.status().phase).toBe("waiting_ready"));
    expect(f.runtime.ideStart).not.toHaveBeenCalled();
    f.setReady(true);
    await vi.waitFor(() => expect(f.controller.status().state).toBe("ready"));
  });

  it("maps a missing container and deployment lock to clear errors and retries", async () => {
    const f = fixture({ status: "missing" });
    const missing = f.controller.ensureAccess();
    expect(missing.state).toBe("starting");
    await vi.waitFor(() => expect(f.controller.status().state).toBe("error"));
    expect(f.controller.status().error?.code).toBe("ide_missing");

    let locked = true;
    const g = fixture({ status: "stopped" });
    const lockedController = new IdeController({
      runtime: g.runtime,
      probeReady: g.probeReady,
      deploymentLock: { isActive: () => locked },
      drain: { isDraining: () => false, isShuttingDown: () => false },
      config: baseConfig(),
      now: () => g.now,
      sleep: g.sleep,
    });
    expect(lockedController.ensureAccess().error?.code).toBe("deployment_locked");
    locked = false;
    const start = lockedController.ensureAccess();
    expect(start.state).toBe("starting");
    await vi.waitFor(() => expect(lockedController.status().state).toBe("ready"));
  });

  it("times out when the editor never answers", async () => {
    const f = fixture({ status: "running", probe: false });
    const controller = new IdeController({
      runtime: f.runtime,
      probeReady: f.probeReady,
      drain: { isDraining: () => false, isShuttingDown: () => false },
      config: baseConfig({ readyTimeoutMs: 15, pollIntervalMs: 5 }),
      now: () => f.now,
      sleep: async (ms) => {
        f.advance(ms);
        await f.sleep(ms);
      },
    });
    controller.ensureAccess();
    await vi.waitFor(() => expect(controller.status().state).toBe("error"));
    expect(controller.status().error?.code).toBe("ready_timeout");
  });

  it("idles out after the configured timeout, skips while a WebSocket is open, and ignores activity polls", async () => {
    const f = fixture({ status: "running", probe: true });
    f.controller.ensureAccess();
    await vi.waitFor(() => expect(f.controller.status().state).toBe("ready"));
    f.advance(20 * 60 * 1000);
    await f.controller.checkIdle();
    expect(f.runtime.ideStop).not.toHaveBeenCalled();
    const release = f.controller.trackWebSocket();
    f.controller.touch();
    f.advance(2 * 60 * 60 * 1000);
    await f.controller.checkIdle();
    expect(f.runtime.ideStop).not.toHaveBeenCalled();
    release();
    f.advance(60 * 60 * 1000);
    await f.controller.checkIdle();
    expect(f.runtime.ideStop).toHaveBeenCalledTimes(1);
    expect(f.controller.status()).toMatchObject({ state: "stopped", phase: "stopped" });
  });

  it("falls back to the legacy proxy when the runner has no IDE endpoints", async () => {
    const f = fixture({ status: "running" });
    const legacy = new IdeController({
      runtime: {},
      probeReady: async () => false,
      drain: { isDraining: () => false, isShuttingDown: () => false },
      config: baseConfig(),
      now: () => f.now,
    });
    expect(legacy.ensureAccess().state).toBe("ready");
  });

  it("stop aborts an in-flight startup without late writes", async () => {
    const f = fixture({ status: "running" });
    f.holdProbe(true);
    f.controller.ensureAccess();
    await vi.waitFor(() => expect(f.controller.status().phase).toBe("waiting_ready"));
    const stopping = f.controller.stop();
    f.resolveProbe(true);
    await stopping;
    expect(f.controller.status().state).toBe("starting");
  });
});
