import { describe, expect, it, vi } from "vitest";
import type { DockerContainerSummary, DockerRuntime } from "../src/runner/docker.js";
import { RunnerService } from "../src/runner/server.js";
import type { RunnerConfig } from "../src/runner/validate.js";

function config(): RunnerConfig {
  return {
    token: "runtime-token",
    hostWorkspace: "/tmp/workspace",
    hostAgents: "/tmp/agents",
    allowedImages: new Set(["agent-default:test"]),
    coordinatorContainer: "hanse",
    dockerSocket: "/var/run/docker.sock",
    dockerApiVersion: "v1.41",
    hostRunnerTmp: "/tmp/runner-tmp",
  };
}

function fixture(state: "running" | "stopped" | "missing" = "stopped") {
  const containers: DockerContainerSummary[] =
    state === "missing"
      ? []
      : [
          {
            Id: "ide-container",
            Names: ["/hanse-ide"],
            Image: "agent-ide:test",
            Created: 1,
            State: state,
            Status: state,
            Labels: { "hanse.ide": "true" },
          },
        ];
  const start = vi.fn(async (id: string) => {
    const found = containers.find((container) => container.Id === id);
    if (found !== undefined) found.State = "running";
  });
  const stop = vi.fn(async (id: string) => {
    const found = containers.find((container) => container.Id === id);
    if (found !== undefined) found.State = "stopped";
  });
  const docker = {
    listContainers: vi.fn(async (label?: string) => {
      if (label !== undefined && label !== "hanse.ide=true") return [];
      return containers.filter((container) => container.Labels?.["hanse.ide"] === "true");
    }),
    startContainer: start,
    stopContainer: stop,
  } as unknown as DockerRuntime;
  return { service: new RunnerService({ config: config(), docker }), containers, start, stop };
}

describe("runner IDE lifecycle endpoints", () => {
  it("reports status and starts/stops the labelled container idempotently", async () => {
    const f = fixture("stopped");
    await expect(f.service.ideStatus()).resolves.toEqual({ state: "stopped" });
    await expect(f.service.ideStart()).resolves.toEqual({ state: "running" });
    expect(f.start).toHaveBeenCalledWith("ide-container");
    await expect(f.service.ideStart()).resolves.toEqual({ state: "running" });
    expect(f.start).toHaveBeenCalledTimes(1);
    await expect(f.service.ideStatus()).resolves.toEqual({ state: "running" });
    await expect(f.service.ideStop()).resolves.toEqual({ state: "stopped" });
    expect(f.stop).toHaveBeenCalledWith("ide-container", 10);
    await expect(f.service.ideStop()).resolves.toEqual({ state: "stopped" });
    expect(f.stop).toHaveBeenCalledTimes(1);
  });

  it("handles missing containers without starting anything", async () => {
    const f = fixture("missing");
    await expect(f.service.ideStatus()).resolves.toEqual({ state: "missing" });
    await expect(f.service.ideStop()).resolves.toEqual({ state: "missing" });
    await expect(f.service.ideStart()).rejects.toMatchObject({
      status: 409,
      code: "ide_missing",
    });
    expect(f.start).not.toHaveBeenCalled();
  });
});
