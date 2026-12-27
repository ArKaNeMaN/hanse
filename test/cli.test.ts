import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CliIo, runCli } from "../src/cli/cli.js";
import { serveCommand } from "../src/cli/commands.js";
import type { ImageServiceOptions } from "../src/images/service.js";
import { hashPluginToken } from "../src/local/tokens.js";
import { ModelCatalogService } from "../src/model-catalog/index.js";
import { coordinatorDbPath, coordinatorStateDir } from "../src/runtime/paths.js";
import {
  claimPersistedRestart,
  openCoordinatorDatabase,
  openDatabase,
} from "../src/store/index.js";

const cliEvents = vi.hoisted(() => ({
  events: [] as string[],
  images: undefined as { warmCache(): Promise<void> } | undefined,
  managerImages: undefined as unknown,
  httpDeps: undefined as
    | { modelCatalog?: { snapshot(): Promise<unknown>; stop(): void } }
    | undefined,
}));

vi.mock("../src/images/service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/images/service.js")>();
  class RecordingImageService extends actual.ImageService {
    constructor(options: ImageServiceOptions) {
      super(options);
      cliEvents.events.push("image-service");
      cliEvents.images = this;
    }

    override async warmCache(): Promise<void> {
      cliEvents.events.push("warm");
    }

    override async adoptBuilds(): Promise<void> {
      cliEvents.events.push("adopt");
    }
  }
  return { ...actual, ImageService: RecordingImageService };
});

vi.mock("../src/coordinator/agent-maintenance.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/coordinator/agent-maintenance.js")>();
  class RecordingMaintenanceScheduler extends actual.AgentMaintenanceScheduler {
    override start(): void {
      cliEvents.events.push("scheduler-start");
      super.start();
    }

    override stop(): void {
      cliEvents.events.push("scheduler-stop");
      super.stop();
    }
  }
  return { ...actual, AgentMaintenanceScheduler: RecordingMaintenanceScheduler };
});

vi.mock("../src/opencode/manager.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/opencode/manager.js")>();
  class RecordingManager extends actual.InstanceManager {
    constructor(
      db: ConstructorParameters<typeof actual.InstanceManager>[0],
      root: ConstructorParameters<typeof actual.InstanceManager>[1],
      options: ConstructorParameters<typeof actual.InstanceManager>[2],
    ) {
      super(db, root, options);
      cliEvents.events.push("manager");
      cliEvents.managerImages = options.images;
    }

    override startStatusReconciler(): void {
      cliEvents.events.push("reconciler");
    }

    override async resumeRunning(): Promise<void> {}

    override async ensure(
      app: Parameters<actual.InstanceManager["ensure"]>[0],
      options?: Parameters<actual.InstanceManager["ensure"]>[1],
    ): Promise<string> {
      if (options?.reason === "restart_recovery") {
        cliEvents.events.push("recovery");
        return "http://recovered";
      }
      return super.ensure(app, options);
    }

    override detach(): void {}
  }
  return { ...actual, InstanceManager: RecordingManager };
});

vi.mock("../src/http/server.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/http/server.js")>();
  return {
    ...actual,
    createHttpServer: (
      deps: Parameters<typeof actual.createHttpServer>[0],
    ): ReturnType<typeof actual.createHttpServer> => {
      cliEvents.events.push("http");
      cliEvents.httpDeps = deps;
      return {
        listen: (_port: number, _host: string, callback: () => void) => {
          callback();
        },
        close: (callback: () => void) => {
          callback();
        },
      } as unknown as ReturnType<typeof actual.createHttpServer>;
    },
  };
});

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  cliEvents.events.length = 0;
  cliEvents.images = undefined;
  cliEvents.managerImages = undefined;
  cliEvents.httpDeps = undefined;
});

function collector(): { lines: string[]; io: CliIo } {
  const lines: string[] = [];
  return {
    lines,
    io: {
      stdout: (line: string) => lines.push(line),
      stderr: (line: string) => lines.push(line),
    },
  };
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("runCli", () => {
  it("prints the version and exits 0", async () => {
    const { lines, io } = collector();
    const code = await runCli(["--version"], io);
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("hanse");
  });

  it("prints help and exits 0", async () => {
    const { lines, io } = collector();
    const code = await runCli(["--help"], io);
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("Usage:");
  });

  it("prints help when no arguments are given", async () => {
    const { lines, io } = collector();
    const code = await runCli([], io);
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("Usage:");
  });

  it("rejects unknown commands with exit code 2", async () => {
    const { lines, io } = collector();
    const code = await runCli(["frobnicate"], io);
    expect(code).toBe(2);
    expect(lines.join("\n")).toContain("Unknown command");
  });

  it("requires --spec for agent-host", async () => {
    const { lines, io } = collector();
    const code = await runCli(["agent-host"], io);
    expect(code).toBe(2);
    expect(lines.join("\n")).toContain("--spec");
  });

  it("reports an unreadable agent-host spec without starting anything", async () => {
    const { lines, io } = collector();
    const code = await runCli(["agent-host", "--spec", "/nonexistent/spec.json"], io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("agent-host:");
  });

  it("refuses to start the supervisor without HANSE_RUNTIME_TOKEN", async () => {
    const previous = process.env.HANSE_RUNTIME_TOKEN;
    delete process.env.HANSE_RUNTIME_TOKEN;
    try {
      const { lines, io } = collector();
      const code = await runCli(["agent-supervisor"], io);
      expect(code).toBe(2);
      expect(lines.join("\n")).toContain("HANSE_RUNTIME_TOKEN");
    } finally {
      if (previous === undefined) delete process.env.HANSE_RUNTIME_TOKEN;
      else process.env.HANSE_RUNTIME_TOKEN = previous;
    }
  });

  it("rejects an invalid supervisor port before listening", async () => {
    const previous = process.env.HANSE_RUNTIME_TOKEN;
    process.env.HANSE_RUNTIME_TOKEN = "test-token";
    try {
      const { lines, io } = collector();
      const code = await runCli(["agent-supervisor", "--port", "70000"], io);
      expect(code).toBe(2);
      expect(lines.join("\n")).toContain("--port");
    } finally {
      if (previous === undefined) delete process.env.HANSE_RUNTIME_TOKEN;
      else process.env.HANSE_RUNTIME_TOKEN = previous;
    }
  });
});

describe("serve startup order", () => {
  it("constructs images before the manager and warms/adopts before HTTP", async () => {
    const workspace = tempDir("hanse-cli-workspace-");
    const stateHome = tempDir("hanse-cli-state-");
    const hostWorkspace = tempDir("hanse-cli-host-workspace-");
    const hostAgents = tempDir("hanse-cli-host-agents-");
    const hostMounts = tempDir("hanse-cli-host-mounts-");
    const { lines, io } = collector();
    const variables = {
      HANSE_RUNNER_URL: process.env.HANSE_RUNNER_URL,
      HANSE_RUNTIME_TOKEN: process.env.HANSE_RUNTIME_TOKEN,
      HANSE_HOST_WORKSPACE: process.env.HANSE_HOST_WORKSPACE,
      HANSE_HOST_AGENTS: process.env.HANSE_HOST_AGENTS,
      HANSE_HOST_MOUNTS: process.env.HANSE_HOST_MOUNTS,
      HANSE_IDE: process.env.HANSE_IDE,
    };
    process.env.HANSE_RUNNER_URL = "http://127.0.0.1:9";
    process.env.HANSE_RUNTIME_TOKEN = "test-runtime-token";
    process.env.HANSE_HOST_WORKSPACE = hostWorkspace;
    process.env.HANSE_HOST_AGENTS = hostAgents;
    process.env.HANSE_HOST_MOUNTS = hostMounts;
    process.env.HANSE_IDE = "0";
    const priorListeners = process.listeners("SIGTERM");
    try {
      const pending = serveCommand(
        { workspace, hostname: "127.0.0.1", port: 0 },
        { cwd: workspace, stateHome, io },
      );
      while (!lines.some((line) => line.includes("serving"))) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (lines.some((line) => line.includes("serve:"))) break;
      }
      process.emit("SIGTERM");
      await expect(pending).resolves.toBe(0);
    } finally {
      for (const listener of process.listeners("SIGTERM")) {
        if (!priorListeners.includes(listener)) {
          process.removeListener("SIGTERM", listener);
        }
      }
      for (const [key, value] of Object.entries(variables)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    expect(cliEvents.events).toEqual([
      "image-service",
      "manager",
      "warm",
      "adopt",
      "reconciler",
      "http",
      "scheduler-start",
      "scheduler-stop",
      "scheduler-stop",
    ]);
    expect(cliEvents.managerImages).toBe(cliEvents.images);
    expect(cliEvents.images).toBeDefined();
  });

  it("finishes restart-claim recovery before starting the maintenance scheduler", async () => {
    const workspace = tempDir("hanse-cli-workspace-");
    const stateHome = tempDir("hanse-cli-state-");
    const hostWorkspace = tempDir("hanse-cli-host-workspace-");
    const hostAgents = tempDir("hanse-cli-host-agents-");
    const hostMounts = tempDir("hanse-cli-host-mounts-");
    const seeded = openCoordinatorDatabase(stateHome);
    try {
      const now = new Date().toISOString();
      seeded
        .prepare(
          "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
        )
        .run(workspace, now, now);
      seeded
        .prepare(
          "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','apps/a','AGENTS.md',?)",
        )
        .run(now);
      claimPersistedRestart(seeded, "p:a", "restart");
    } finally {
      seeded.close();
    }
    const { lines, io } = collector();
    const variables = {
      HANSE_RUNNER_URL: process.env.HANSE_RUNNER_URL,
      HANSE_RUNTIME_TOKEN: process.env.HANSE_RUNTIME_TOKEN,
      HANSE_HOST_WORKSPACE: process.env.HANSE_HOST_WORKSPACE,
      HANSE_HOST_AGENTS: process.env.HANSE_HOST_AGENTS,
      HANSE_HOST_MOUNTS: process.env.HANSE_HOST_MOUNTS,
      HANSE_IDE: process.env.HANSE_IDE,
    };
    process.env.HANSE_RUNNER_URL = "http://127.0.0.1:9";
    process.env.HANSE_RUNTIME_TOKEN = "test-runtime-token";
    process.env.HANSE_HOST_WORKSPACE = hostWorkspace;
    process.env.HANSE_HOST_AGENTS = hostAgents;
    process.env.HANSE_HOST_MOUNTS = hostMounts;
    process.env.HANSE_IDE = "0";
    const priorListeners = process.listeners("SIGTERM");
    try {
      const pending = serveCommand(
        { workspace, hostname: "127.0.0.1", port: 0 },
        { cwd: workspace, stateHome, io },
      );
      while (!lines.some((line) => line.includes("serving"))) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (lines.some((line) => line.includes("serve:"))) break;
      }
      process.emit("SIGTERM");
      await expect(pending).resolves.toBe(0);
    } finally {
      for (const listener of process.listeners("SIGTERM")) {
        if (!priorListeners.includes(listener)) {
          process.removeListener("SIGTERM", listener);
        }
      }
      for (const [key, value] of Object.entries(variables)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    const recovery = cliEvents.events.indexOf("recovery");
    const schedulerStart = cliEvents.events.indexOf("scheduler-start");
    expect(recovery).toBeGreaterThanOrEqual(0);
    expect(schedulerStart).toBeGreaterThan(recovery);
    expect(coordinatorDbPath(stateHome)).toContain("coordinator.db");
  });

  it("continues serving when the legacy and mounts attachments trees conflict", async () => {
    const workspace = tempDir("hanse-cli-workspace-");
    const stateHome = tempDir("hanse-cli-state-");
    const hostWorkspace = tempDir("hanse-cli-host-workspace-");
    const hostAgents = tempDir("hanse-cli-host-agents-");
    const hostMounts = tempDir("hanse-cli-host-mounts-");
    // The importer reads agentsHome() = HANSE_AGENTS_HOME, not HANSE_HOST_AGENTS.
    const agentsHome = tempDir("hanse-cli-agents-home-");
    const now = new Date().toISOString();
    // Without this apps row the importer iterates zero apps and the test is a false green.
    const seeded = openCoordinatorDatabase(stateHome);
    try {
      seeded
        .prepare(
          "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
        )
        .run(workspace, now, now);
      seeded
        .prepare(
          "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','apps/a','AGENTS.md',?)",
        )
        .run(now);
    } finally {
      seeded.close();
    }
    const legacyFile = path.join(agentsHome, "p", "a", "attachments", "ses_1", "file.txt");
    mkdirSync(path.dirname(legacyFile), { recursive: true });
    writeFileSync(legacyFile, "legacy-attachment");
    const mountsFile = path.join(hostMounts, "p", "a", "attachments", "ses_1", "file.txt");
    mkdirSync(path.dirname(mountsFile), { recursive: true });
    writeFileSync(mountsFile, "mounts-attachment");

    const { lines, io } = collector();
    const variables = {
      HANSE_RUNNER_URL: process.env.HANSE_RUNNER_URL,
      HANSE_RUNTIME_TOKEN: process.env.HANSE_RUNTIME_TOKEN,
      HANSE_HOST_WORKSPACE: process.env.HANSE_HOST_WORKSPACE,
      HANSE_HOST_AGENTS: process.env.HANSE_HOST_AGENTS,
      HANSE_HOST_MOUNTS: process.env.HANSE_HOST_MOUNTS,
      HANSE_AGENTS_HOME: process.env.HANSE_AGENTS_HOME,
      HANSE_IDE: process.env.HANSE_IDE,
    };
    process.env.HANSE_RUNNER_URL = "http://127.0.0.1:9";
    process.env.HANSE_RUNTIME_TOKEN = "test-runtime-token";
    process.env.HANSE_HOST_WORKSPACE = hostWorkspace;
    process.env.HANSE_HOST_AGENTS = hostAgents;
    process.env.HANSE_HOST_MOUNTS = hostMounts;
    process.env.HANSE_AGENTS_HOME = agentsHome;
    process.env.HANSE_IDE = "0";
    const priorListeners = process.listeners("SIGTERM");
    try {
      const pending = serveCommand(
        { workspace, hostname: "127.0.0.1", port: 0 },
        { cwd: workspace, stateHome, io },
      );
      while (!lines.some((line) => line.includes("serving"))) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        // A non-migration `serve:` line is a real startup failure (the migration info line is not).
        if (
          lines.some(
            (line) => line.includes("serve:") && !line.includes("migrated runner mount layout"),
          )
        ) {
          break;
        }
      }
      process.emit("SIGTERM");
      await expect(pending).resolves.toBe(0);
    } finally {
      for (const listener of process.listeners("SIGTERM")) {
        if (!priorListeners.includes(listener)) {
          process.removeListener("SIGTERM", listener);
        }
      }
      for (const [key, value] of Object.entries(variables)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    // Reached listening instead of the old `return 1` abort on runner_layout_conflict.
    expect(lines.some((line) => line.includes("serving"))).toBe(true);
    expect(readFileSync(mountsFile, "utf8")).toBe("mounts-attachment");
    const marker = JSON.parse(
      readFileSync(path.join(coordinatorStateDir(stateHome), "runner-layout.json"), "utf8"),
    ) as { apps: Array<{ projectId: string; appKey: string }> };
    expect(marker.apps).toContainEqual(expect.objectContaining({ projectId: "p", appKey: "a" }));
  });

  it("passes a lazy model catalog to HTTP and stops it during shutdown", async () => {
    const workspace = tempDir("hanse-cli-workspace-");
    const stateHome = tempDir("hanse-cli-state-");
    const hostWorkspace = tempDir("hanse-cli-host-workspace-");
    const hostAgents = tempDir("hanse-cli-host-agents-");
    const hostMounts = tempDir("hanse-cli-host-mounts-");
    const { lines, io } = collector();
    const variables = {
      HANSE_RUNNER_URL: process.env.HANSE_RUNNER_URL,
      HANSE_RUNTIME_TOKEN: process.env.HANSE_RUNTIME_TOKEN,
      HANSE_HOST_WORKSPACE: process.env.HANSE_HOST_WORKSPACE,
      HANSE_HOST_AGENTS: process.env.HANSE_HOST_AGENTS,
      HANSE_HOST_MOUNTS: process.env.HANSE_HOST_MOUNTS,
      HANSE_MODEL_CATALOG_URL: process.env.HANSE_MODEL_CATALOG_URL,
      HANSE_IDE: process.env.HANSE_IDE,
    };
    process.env.HANSE_RUNNER_URL = "http://127.0.0.1:9";
    process.env.HANSE_RUNTIME_TOKEN = "test-runtime-token";
    process.env.HANSE_HOST_WORKSPACE = hostWorkspace;
    process.env.HANSE_HOST_AGENTS = hostAgents;
    process.env.HANSE_HOST_MOUNTS = hostMounts;
    process.env.HANSE_MODEL_CATALOG_URL = "https://catalog.example/api.json";
    process.env.HANSE_IDE = "0";
    const priorListeners = process.listeners("SIGTERM");
    const stopSpy = vi.spyOn(ModelCatalogService.prototype, "stop");
    const snapshotSpy = vi.spyOn(ModelCatalogService.prototype, "snapshot");
    try {
      const pending = serveCommand(
        { workspace, hostname: "127.0.0.1", port: 0 },
        { cwd: workspace, stateHome, io },
      );
      while (!lines.some((line) => line.includes("serving"))) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (lines.some((line) => line.includes("serve:"))) break;
      }
      const modelCatalog = cliEvents.httpDeps?.modelCatalog;
      expect(modelCatalog).toBeInstanceOf(ModelCatalogService);
      expect(snapshotSpy).not.toHaveBeenCalled();
      expect(stopSpy).not.toHaveBeenCalled();
      expect(existsSync(path.join(coordinatorStateDir(stateHome), "model-catalog.json"))).toBe(
        false,
      );

      process.emit("SIGTERM");
      await expect(pending).resolves.toBe(0);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    } finally {
      for (const listener of process.listeners("SIGTERM")) {
        if (!priorListeners.includes(listener)) {
          process.removeListener("SIGTERM", listener);
        }
      }
      for (const [key, value] of Object.entries(variables)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      stopSpy.mockRestore();
      snapshotSpy.mockRestore();
    }
  });
});

describe("plugin-token CLI", () => {
  it("creates a token once, lists metadata only, and revokes idempotently with cascade", async () => {
    const stateHome = tempDir("hanse-cli-plugin-token-");
    const created = collector();
    const createCode = await runCli(
      ["plugin-token", "create", "--name", "laptop", "--state-home", stateHome],
      created.io,
    );
    expect(createCode).toBe(0);
    const createdText = created.lines.join("\n");
    const id = /^id: (.+)$/m.exec(createdText)?.[1];
    const token = /^token: (.+)$/m.exec(createdText)?.[1];
    expect(id).toBeTruthy();
    expect(createdText).toContain("name: laptop");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.lines.filter((line) => line.includes(token ?? "missing"))).toHaveLength(1);
    const tokenHash = hashPluginToken(token ?? "");

    const db = openDatabase(coordinatorDbPath(stateHome));
    try {
      const row = db
        .prepare("SELECT id, name, token_hash, revoked_at FROM local_plugin_tokens WHERE id = ?")
        .get(id) as {
        id: string;
        name: string;
        token_hash: string;
        revoked_at: string | null;
      };
      expect(row).toEqual({ id, name: "laptop", token_hash: tokenHash, revoked_at: null });
      expect(JSON.stringify(row)).not.toContain(token);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO local_targets (
           id, token_id, instance_key, harness, harness_version, plugin_version, label,
           capabilities_json, created_at, updated_at
         ) VALUES ('lt_1', ?, 'instance-1', 'opencode', '1.19.3', '0.1.0', 'repo', '{}', ?, ?)`,
      ).run(id, now, now);
      db.prepare(
        "INSERT INTO local_drafts (target_id, session_id, text, updated_at) VALUES ('lt_1', 'ses_1', 'draft', ?)",
      ).run(now);
    } finally {
      db.close();
    }

    const list = collector();
    expect(await runCli(["plugin-token", "list", "--state-home", stateHome], list.io)).toBe(0);
    const listText = list.lines.join("\n");
    expect(listText).toContain(String(id));
    expect(listText).toContain("name=laptop");
    expect(listText).toContain("last_used=never");
    expect(listText).toContain("revoked=no");
    expect(listText).not.toContain(token);
    expect(listText).not.toContain(tokenHash);

    const duplicate = collector();
    expect(
      await runCli(
        ["plugin-token", "create", "--name", "laptop", "--state-home", stateHome],
        duplicate.io,
      ),
    ).toBe(1);
    expect(duplicate.lines.join("\n")).toContain("already active");

    const revoke = collector();
    expect(
      await runCli(
        ["plugin-token", "revoke", "--name", "laptop", "--state-home", stateHome],
        revoke.io,
      ),
    ).toBe(0);
    expect(revoke.lines.join("\n")).toContain(`Revoked plugin token laptop (${id})`);

    const verifyDb = openDatabase(coordinatorDbPath(stateHome));
    try {
      const row = verifyDb
        .prepare("SELECT revoked_at FROM local_plugin_tokens WHERE id = ?")
        .get(id) as { revoked_at: string | null };
      expect(row.revoked_at).not.toBeNull();
      expect(verifyDb.prepare("SELECT COUNT(*) AS count FROM local_targets").get()).toEqual({
        count: 0,
      });
      expect(verifyDb.prepare("SELECT COUNT(*) AS count FROM local_drafts").get()).toEqual({
        count: 0,
      });
    } finally {
      verifyDb.close();
    }

    const again = collector();
    expect(
      await runCli(
        ["plugin-token", "revoke", "--name", "laptop", "--state-home", stateHome],
        again.io,
      ),
    ).toBe(0);
    expect(again.lines.join("\n")).toContain("was already revoked");

    const listRevoked = collector();
    expect(await runCli(["plugin-token", "list", "--state-home", stateHome], listRevoked.io)).toBe(
      0,
    );
    expect(listRevoked.lines.join("\n")).not.toContain("revoked=no");

    const recreated = collector();
    expect(
      await runCli(
        ["plugin-token", "create", "--name", "laptop", "--state-home", stateHome],
        recreated.io,
      ),
    ).toBe(0);
    const newToken = /^token: (.+)$/m.exec(recreated.lines.join("\n"))?.[1];
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(token);
  });

  it("validates plugin-token usage and lists the command in help", async () => {
    const stateHome = tempDir("hanse-cli-plugin-token-usage-");
    const help = collector();
    expect(await runCli(["--help"], help.io)).toBe(0);
    expect(help.lines.join("\n")).toContain("plugin-token");

    const missingAction = collector();
    expect(await runCli(["plugin-token", "--state-home", stateHome], missingAction.io)).toBe(2);
    expect(missingAction.lines.join("\n")).toContain("plugin-token: unknown action");

    const missingName = collector();
    expect(
      await runCli(["plugin-token", "create", "--state-home", stateHome], missingName.io),
    ).toBe(2);
    expect(missingName.lines.join("\n")).toContain("--name <machine> is required");

    const unknownAction = collector();
    expect(
      await runCli(["plugin-token", "frobnicate", "--state-home", stateHome], unknownAction.io),
    ).toBe(2);
    expect(unknownAction.lines.join("\n")).toContain("unknown action: frobnicate");
  });
});
