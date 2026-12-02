import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/agent-media/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent-media/paths.js")>();
  const { truncateSync } = await import("node:fs");
  return {
    ...actual,
    renameAgentMedia: (tempPath: string, finalPath: string) => {
      actual.renameAgentMedia(tempPath, finalPath);
      // Force the final file to differ from the reserved size after the rename.
      truncateSync(finalPath, 1);
    },
  };
});

import { agentFileAdmission } from "../src/agent-media/active.js";
import {
  agentMediaRoot,
  agentMediaTempDir,
  ensureAgentMediaRoot,
} from "../src/agent-media/paths.js";
import { AgentMediaService } from "../src/agent-media/service.js";
import type { AgentMediaTarget } from "../src/agent-media/types.js";
import { appStateRoot } from "../src/attachments/paths.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];

afterEach(() => {
  agentFileAdmission.resetForTests();
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): {
  db: SqliteDatabase;
  target: AgentMediaTarget;
  appDir: string;
  appRoot: string;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-agent-file-mismatch-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  const appDir = path.join(dir, "workspace", "app");
  mkdirSync(appDir, { recursive: true });
  const appRoot = appStateRoot(path.join(dir, "agents"), "p", "a");
  mkdirSync(path.join(appRoot, "tmp"), { recursive: true });
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(dir, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','workspace/app','AGENTS.md',?)",
  ).run(now);
  return {
    db,
    appDir,
    appRoot,
    target: {
      appId: "p:a",
      projectId: "p",
      appKey: "a",
      appDir,
      appRoot,
      workspaceRoot: path.join(dir, "workspace"),
      pathMode: "supervisor",
    },
  };
}

describe("agent file size mismatch", () => {
  it("removes the row, temp file, and final file when the copied size differs", async () => {
    const { db, target, appDir, appRoot } = fixture();
    writeFileSync(
      path.join(appDir, "report.pdf"),
      Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(600, 1)]),
    );
    ensureAgentMediaRoot(appRoot);
    const service = new AgentMediaService(db, target);

    expect(await service.sendFile({ path: "report.pdf" })).toMatchObject({
      ok: false,
      code: "file_size_mismatch",
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
    expect(readdirSync(agentMediaTempDir(appRoot))).toEqual([]);
    const finals = readdirSync(agentMediaRoot(appRoot)).filter((entry) => entry !== ".tmp");
    expect(finals).toEqual([]);
  });
});
