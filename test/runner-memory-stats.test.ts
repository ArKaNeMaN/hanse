import { Buffer } from "node:buffer";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DockerContainerCreateOptions,
  DockerContainerInspect,
  DockerContainerStats,
  DockerContainerSummary,
  DockerContainerTop,
  DockerLogs,
  DockerNetworkSpec,
  DockerResponse,
  DockerRuntime,
  DockerStreamOptions,
  DockerTransport,
} from "../src/runner/docker.js";
import { DockerClient, DockerError } from "../src/runner/docker.js";
import { RunnerService } from "../src/runner/server.js";
import type { RunnerConfig } from "../src/runner/validate.js";

const servers: Server[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

function json(status: number, body: unknown): DockerResponse {
  return { status, body: Buffer.from(JSON.stringify(body), "utf8") };
}

function dockerClient(handler: () => DockerResponse): {
  client: DockerClient;
  paths: string[];
} {
  const paths: string[] = [];
  const transport: DockerTransport = {
    async request(_method, path) {
      paths.push(path);
      return handler();
    },
  };
  return { client: new DockerClient(transport), paths };
}

const stat: DockerContainerStats = {
  usageBytes: 1_000,
  workingSetBytes: 700,
  limitBytes: 2_000,
  anonBytes: 500,
  fileBytes: 200,
};

function summary(
  id: string,
  appId: string | undefined,
  created: number,
  state = "running",
): DockerContainerSummary {
  return {
    Id: id,
    Names: [`/${id}`],
    Image: "agent-default:test",
    Created: created,
    State: state,
    Status: state,
    Labels: {
      "hanse.managed": "true",
      ...(appId === undefined ? {} : { "hanse.app.id": appId }),
    },
  };
}

class StatsDocker implements DockerRuntime {
  readonly containers: DockerContainerSummary[] = [];
  readonly stats = new Map<string, DockerContainerStats | Error>();
  readonly statsCalls: string[] = [];
  readonly tops = new Map<string, DockerContainerTop | Error>();
  readonly topCalls: string[] = [];
  readonly topHanging = new Set<string>();
  readonly hanging = new Set<string>();
  listError: Error | undefined;

  async version(): Promise<string> {
    return "1.44";
  }

  async ensureNetwork(_spec: DockerNetworkSpec): Promise<void> {}

  async removeNetwork(_name: string): Promise<void> {}

  async connectNetwork(_network: string, _container: string, _aliases: string[]): Promise<void> {}

  async disconnectNetwork(_network: string, _container: string): Promise<void> {}

  async createContainer(_options: DockerContainerCreateOptions): Promise<string> {
    throw new Error("not used");
  }

  async startContainer(_id: string): Promise<void> {}

  async stopContainer(_id: string): Promise<void> {}

  async removeContainer(_id: string): Promise<void> {}

  async inspectContainer(_idOrName: string): Promise<DockerContainerInspect | undefined> {
    return undefined;
  }

  async listContainers(_label?: string): Promise<DockerContainerSummary[]> {
    if (this.listError !== undefined) throw this.listError;
    return this.containers;
  }

  async logs(_id: string): Promise<DockerLogs> {
    return { logs: "", truncated: false };
  }

  async waitContainer(_id: string): Promise<{ StatusCode?: number }> {
    return { StatusCode: 0 };
  }

  async containerStats(id: string): Promise<DockerContainerStats> {
    this.statsCalls.push(id);
    if (this.hanging.has(id)) return new Promise<DockerContainerStats>(() => {});
    const value = this.stats.get(id);
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error(`no stats for ${id}`);
    return value;
  }

  async containerTop(id: string): Promise<DockerContainerTop> {
    this.topCalls.push(id);
    if (this.topHanging.has(id)) return new Promise<DockerContainerTop>(() => {});
    const value = this.tops.get(id);
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error(`no top for ${id}`);
    return value;
  }
}

function config(): RunnerConfig {
  return {
    token: "runtime-token",
    hostWorkspace: "/tmp/workspace",
    hostAgents: "/tmp/agents",
    hostMounts: "/tmp/mounts",
    allowedImages: new Set(["agent-default:test"]),
    coordinatorContainer: "hanse",
    dockerSocket: "/var/run/docker.sock",
    dockerApiVersion: "v1.41",
  };
}

function serviceWith(docker: StatsDocker): RunnerService {
  return new RunnerService({ config: config(), docker });
}

describe("DockerClient.containerStats", () => {
  it("requests a one-shot sample and parses cgroup v2 inactive_file", async () => {
    const f = dockerClient(() =>
      json(200, {
        memory_stats: {
          usage: 1_000,
          limit: 2_000,
          stats: { inactive_file: 300, anon: 500, file: 200 },
        },
      }),
    );

    await expect(f.client.containerStats("abc")).resolves.toEqual({
      usageBytes: 1_000,
      workingSetBytes: 700,
      limitBytes: 2_000,
      anonBytes: 500,
      fileBytes: 200,
      inactiveFileBytes: 300,
    });
    expect(f.paths).toEqual(["/containers/abc/stats?stream=false&one-shot=true"]);
  });

  it("parses cgroup v1 total_inactive_file and clamps the working set at zero", async () => {
    const f = dockerClient(() =>
      json(200, {
        memory_stats: { usage: 100, limit: 2_000, stats: { total_inactive_file: 300 } },
      }),
    );

    await expect(f.client.containerStats("v1")).resolves.toEqual({
      usageBytes: 100,
      workingSetBytes: 0,
      limitBytes: 2_000,
      anonBytes: null,
      fileBytes: null,
      inactiveFileBytes: 300,
    });
  });

  it("parses extended memory breakdown, CPU cumulative use, and PID count", async () => {
    const f = dockerClient(() =>
      json(200, {
        memory_stats: {
          usage: 10_000,
          limit: 20_000,
          stats: {
            inactive_file: 2_000,
            active_file: 1_000,
            anon: 5_000,
            file: 3_000,
            shmem: 400,
            kernel_stack: 120,
            slab: 300,
            sock: 50,
            pgfault: 12_345,
            pgmajfault: 12,
          },
        },
        cpu_stats: { cpu_usage: { total_usage: 9_876_543 } },
        pids_stats: { current: 36 },
      }),
    );

    await expect(f.client.containerStats("rich")).resolves.toEqual({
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
    });
  });

  it("requests and parses Docker top with executable names and RSS", async () => {
    const f = dockerClient(() =>
      json(200, {
        Titles: ["RSS", "COMMAND"],
        Processes: [
          ["1200", "opencode"],
          ["300", "node"],
          ["50", "sh", "-c"],
        ],
      }),
    );

    await expect(f.client.containerTop("abc")).resolves.toEqual({
      processes: [
        { name: "opencode", rssBytes: 1200 * 1024 },
        { name: "node", rssBytes: 300 * 1024 },
        { name: "sh -c", rssBytes: 50 * 1024 },
      ],
    });
    expect(f.paths).toEqual([`/containers/abc/top?ps_args=${encodeURIComponent("-eo rss,comm")}`]);
  });

  it("rejects malformed top payloads", async () => {
    const f = dockerClient(() => json(200, { Titles: ["RSS", "COMMAND"], Processes: "nope" }));
    await expect(f.client.containerTop("bad")).rejects.toBeInstanceOf(DockerError);
  });

  it("encodes the event filter and disables the idle timeout", async () => {
    const paths: string[] = [];
    const options: (DockerStreamOptions | undefined)[] = [];
    const transport: DockerTransport = {
      async request() {
        throw new Error("not used");
      },
      stream(_method, path, _body, streamOptions) {
        paths.push(path);
        options.push(streamOptions);
        return (async function* () {})();
      },
    };
    const client = new DockerClient(transport);
    const signal = new AbortController().signal;
    const filter = { type: ["container"], event: ["oom"], label: ["hanse.managed=true"] };

    await client.streamEvents(filter, signal)[Symbol.asyncIterator]().next();

    expect(paths).toEqual([`/events?filters=${encodeURIComponent(JSON.stringify(filter))}`]);
    expect(options[0]?.timeoutMs).toBe(0);
    expect(options[0]?.signal).toBe(signal);
  });

  it("rejects an invalid payload instead of guessing values", async () => {
    const f = dockerClient(() => json(200, { memory_stats: { usage: -1, limit: 2_000 } }));

    await expect(f.client.containerStats("bad")).rejects.toBeInstanceOf(DockerError);
  });
});

describe("GET /v1/app-stats", () => {
  it("returns running managed containers deduped by app id, newest Created wins, sorted", async () => {
    const docker = new StatsDocker();
    docker.containers.push(
      summary("b-old", "project:b", 100),
      summary("b-new", "project:b", 200),
      summary("a", "project:a", 50),
      summary("stopped", "project:c", 999, "exited"),
      summary("unlabelled", undefined, 999),
    );
    docker.stats.set("b-new", { ...stat, usageBytes: 2_000, workingSetBytes: 2_000 });
    docker.stats.set("a", { ...stat, usageBytes: 1_000, workingSetBytes: 1_000 });

    const result = await serviceWith(docker).appStats();

    expect(docker.statsCalls).toEqual(["a", "b-new"]);
    expect(result).toEqual({
      apps: [
        { appId: "project:a", ...docker.stats.get("a") },
        { appId: "project:b", ...docker.stats.get("b-new") },
      ],
    });
  });

  it("isolates a failed container and logs the omission count", async () => {
    const docker = new StatsDocker();
    docker.containers.push(summary("a", "project:a", 1), summary("b", "project:b", 1));
    docker.stats.set("a", new DockerError(500, "stats failed"));
    docker.stats.set("b", stat);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await serviceWith(docker).appStats();

    expect(result).toEqual({ apps: [{ appId: "project:b", ...stat }] });
    expect(warn).toHaveBeenCalledWith("[runner] app-stats omitted 1 container(s)");
  });

  it("enforces the per-call timeout", async () => {
    vi.useFakeTimers();
    const docker = new StatsDocker();
    docker.containers.push(summary("a", "project:a", 1));
    docker.hanging.add("a");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const service = serviceWith(docker);

    const pending = service.appStats();
    await vi.advanceTimersByTimeAsync(5_001);

    await expect(pending).resolves.toEqual({ apps: [] });
    expect(warn).toHaveBeenCalledWith("[runner] app-stats omitted 1 container(s)");
  });

  it("stops scheduling calls at the batch deadline", async () => {
    vi.useFakeTimers();
    const docker = new StatsDocker();
    for (let index = 0; index < 10; index += 1) {
      const id = `c${index}`;
      docker.containers.push(summary(id, `project:${index}`, index));
      docker.hanging.add(id);
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const service = serviceWith(docker);

    const pending = service.appStats();
    await vi.advanceTimersByTimeAsync(15_001);

    await expect(pending).resolves.toEqual({ apps: [] });
    expect(docker.statsCalls).toHaveLength(10);
    expect(warn).toHaveBeenCalledWith("[runner] app-stats omitted 10 container(s)");
  });

  it("serves the authenticated endpoint and rejects other methods", async () => {
    const docker = new StatsDocker();
    docker.containers.push(summary("a", "project:a", 1));
    docker.stats.set("a", stat);
    const service = serviceWith(docker);
    const server = service.createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    const base = `http://127.0.0.1:${address.port}`;

    const unauthorized = await fetch(`${base}/v1/app-stats`);
    expect(unauthorized.status).toBe(401);

    const response = await fetch(`${base}/v1/app-stats`, {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ apps: [{ appId: "project:a", ...stat }] });

    const wrongMethod = await fetch(`${base}/v1/app-stats`, {
      method: "POST",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(wrongMethod.status).toBe(405);
  });
});

describe("GET /v1/app-processes", () => {
  it("aggregates top process groups, includes (other), and omits failed containers", async () => {
    const docker = new StatsDocker();
    docker.containers.push(
      summary("a", "project:a", 1),
      summary("b", "project:b", 1),
      summary("stopped", "project:c", 1, "exited"),
    );
    const many = Array.from({ length: 14 }, (_, index) => ({
      name: `proc-${String(index).padStart(2, "0")}`,
      rssBytes: (20 - index) * 1024,
    }));
    many.push({ name: "opencode", rssBytes: 500 * 1024 });
    many.push({ name: "opencode", rssBytes: 200 * 1024 });
    many.push({ name: "node\nchild", rssBytes: 100 * 1024 });
    docker.tops.set("a", { processes: many });
    docker.tops.set("b", new Error("top failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await serviceWith(docker).appProcesses();

    expect(result.apps).toHaveLength(1);
    const app = result.apps[0];
    expect(app?.appId).toBe("project:a");
    expect(app?.processes[0]).toEqual({
      name: "opencode",
      processCount: 2,
      rssBytes: 700 * 1024,
    });
    expect(app?.processes).toHaveLength(13);
    expect(app?.processes.at(-1)?.name).toBe("(other)");
    expect(app?.processes.some((group) => group.name === "node child")).toBe(true);
    expect(warn).toHaveBeenCalledWith("[runner] app-processes omitted 1 container(s)");
  });

  it("serves the authenticated app-processes endpoint and rejects wrong methods", async () => {
    const docker = new StatsDocker();
    docker.containers.push(summary("a", "project:a", 1));
    docker.tops.set("a", { processes: [{ name: "opencode", rssBytes: 1024 }] });
    const server = serviceWith(docker).createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    const base = `http://127.0.0.1:${address.port}`;
    expect((await fetch(`${base}/v1/app-processes`)).status).toBe(401);
    const ok = await fetch(`${base}/v1/app-processes`, {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      apps: [
        {
          appId: "project:a",
          processes: [{ name: "opencode", processCount: 1, rssBytes: 1024 }],
        },
      ],
    });
    expect(
      (
        await fetch(`${base}/v1/app-processes`, {
          method: "POST",
          headers: { authorization: "Bearer runtime-token" },
        })
      ).status,
    ).toBe(405);
  });
});

describe("GET /v1/service-stats", () => {
  it("selects coordinator, runner, and labelled IDE running containers", async () => {
    const docker = new StatsDocker();
    const coordinator = {
      ...summary("coord", undefined, 1),
      Names: ["/hanse"],
      Labels: { "com.docker.compose.service": "hanse" },
    };
    const runner = {
      ...summary("run", undefined, 2),
      Names: ["/hanse-runner"],
      Labels: {},
    };
    const ide = {
      ...summary("ide", undefined, 3),
      Names: ["/hanse-ide"],
      Labels: { "hanse.ide": "true" },
    };
    docker.containers.push(coordinator, runner, ide);
    docker.stats.set("coord", { ...stat, usageBytes: 100, workingSetBytes: 90 });
    docker.stats.set("run", { ...stat, usageBytes: 200, workingSetBytes: 190 });
    docker.stats.set("ide", { ...stat, usageBytes: 300, workingSetBytes: 290 });
    const service = new RunnerService({
      config: { ...config(), runnerContainer: "hanse-runner" },
      docker,
    });

    const result = await service.serviceStats();

    expect(result.services.map((entry) => entry.service)).toEqual(["coordinator", "runner", "ide"]);
    expect(result.services[0]).toMatchObject({ service: "coordinator", usageBytes: 100 });
    expect(result.services[2]).toMatchObject({ service: "ide", usageBytes: 300 });
  });

  it("omits missing services and serves the authenticated endpoint", async () => {
    const docker = new StatsDocker();
    docker.containers.push({ ...summary("ide", undefined, 1), Labels: { "hanse.ide": "true" } });
    docker.stats.set("ide", stat);
    const server = serviceWith(docker).createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    const base = `http://127.0.0.1:${address.port}`;
    expect((await fetch(`${base}/v1/service-stats`)).status).toBe(401);
    const ok = await fetch(`${base}/v1/service-stats`, {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { services: Array<{ service: string }> };
    expect(body.services.map((entry) => entry.service)).toEqual(["ide"]);
    expect(
      (
        await fetch(`${base}/v1/service-stats`, {
          method: "POST",
          headers: { authorization: "Bearer runtime-token" },
        })
      ).status,
    ).toBe(405);
  });
});
