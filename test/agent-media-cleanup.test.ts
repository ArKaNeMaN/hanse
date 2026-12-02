import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentMediaAdmission } from "../src/agent-media/active.js";
import {
  agentMediaFinalPath,
  agentMediaTempPath,
  ensureAgentMediaRoot,
} from "../src/agent-media/paths.js";
import { reconcileAgentMedia } from "../src/agent-media/reconcile.js";
import { AgentMediaService } from "../src/agent-media/service.js";
import {
  deleteSessionAgentMedia,
  insertStagedAgentMedia,
  readAgentMedia,
} from "../src/agent-media/store.js";
import { appStateRoot } from "../src/attachments/paths.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];

afterEach(() => {
  agentMediaAdmission.resetForTests();
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function png(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(600, 2),
  ]);
}

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-agent-media-cleanup-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  const appRoot = appStateRoot(path.join(dir, "agents"), "p", "a");
  mkdirSync(appRoot, { recursive: true });
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(dir, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','app','AGENTS.md',?)",
  ).run(now);
  return { db, appRoot, agentsHome: path.join(dir, "agents") };
}

function stageStaged(
  db: SqliteDatabase,
  appRoot: string,
  input: {
    id: string;
    tool: "show_image" | "send_file";
    kind: "image" | "video" | "pdf" | "file";
    mime: string;
    ageMs: number;
  },
): string {
  const size = 4;
  const storedName = `${input.id}-f.bin`;
  insertStagedAgentMedia(db, {
    id: input.id,
    appId: "p:a",
    originalName: "f.bin",
    storedName,
    relPath: `agent-media/${storedName}`,
    mime: input.mime,
    size,
    caption: null,
    kind: input.kind,
    tool: input.tool,
    now: new Date(Date.now() - input.ageMs).toISOString(),
  });
  const final = agentMediaFinalPath(appRoot, storedName);
  writeFileSync(final, Buffer.alloc(size, 1));
  return final;
}

describe("agent media reconcile", () => {
  it("keeps a valid staged file, removes temp-only reservations, and marks missing attachments", async () => {
    const { db, appRoot, agentsHome } = fixture();
    const appDir = path.join(agentsHome, "..", "workspace");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, "ui.png"), png());
    const service = new AgentMediaService(db, {
      appId: "p:a",
      projectId: "p",
      appKey: "a",
      appDir,
      appRoot,
      workspaceRoot: appDir,
      pathMode: "supervisor",
    });
    const staged = await service.showImage({ path: "ui.png" });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;

    ensureAgentMediaRoot(appRoot);
    const tempId = "amed_temp_123456";
    insertStagedAgentMedia(db, {
      id: tempId,
      appId: "p:a",
      originalName: "temp.png",
      storedName: `${tempId}-temp.png`,
      relPath: `agent-media/${tempId}-temp.png`,
      mime: "image/png",
      size: 3,
      caption: null,
      kind: "image",
      tool: "show_image",
      now: new Date(Date.now() - 20 * 60_000).toISOString(),
    });
    writeFileSync(agentMediaTempPath(appRoot, tempId), png());

    const attached = await service.showImage({ path: "ui.png" });
    if (!attached.ok) return;
    service.attach("p:a", attached.id, "ses_1", "msg_1", "prt_1");
    const attachedRow = readAgentMedia(db, "p:a", attached.id);
    if (attachedRow !== null) {
      rmSync(agentMediaFinalPath(appRoot, attachedRow.storedName), { force: true });
    }

    const result = reconcileAgentMedia({ db, agentsHome, startup: false, now: Date.now() });
    expect(readAgentMedia(db, "p:a", staged.id)?.state).toBe("staged");
    expect(readAgentMedia(db, "p:a", tempId)).toBeUndefined();
    expect(readAgentMedia(db, "p:a", attached.id)?.state).toBe("missing");
    expect(result.repaired).toBe(1);
    expect(result.missing).toBe(1);
  });

  it("removes send_file rows and files when the sending session is deleted", async () => {
    const { db, appRoot, agentsHome } = fixture();
    const appDir = path.join(agentsHome, "..", "workspace");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, "report.pdf"), Buffer.from("%PDF-1.7\nbody"));
    const service = new AgentMediaService(db, {
      appId: "p:a",
      projectId: "p",
      appKey: "a",
      appDir,
      appRoot,
      workspaceRoot: appDir,
      pathMode: "supervisor",
    });
    const result = await service.sendFile({ path: "report.pdf" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    service.attach("p:a", result.id, "ses_file", "msg_1", "prt_1");
    const row = readAgentMedia(db, "p:a", result.id);
    expect(row).toMatchObject({ tool: "send_file", kind: "pdf" });
    const final = agentMediaFinalPath(appRoot, row?.storedName ?? "");
    expect(existsSync(final)).toBe(true);

    expect(deleteSessionAgentMedia(db, appRoot, "p:a", "ses_file")).toBe(1);
    expect(readAgentMedia(db, "p:a", result.id)).toBeUndefined();
    expect(existsSync(final)).toBe(false);
  });

  it("expires only a staged send_file older than 24h", () => {
    const { db, appRoot, agentsHome } = fixture();
    ensureAgentMediaRoot(appRoot);
    const oldSendFinal = stageStaged(db, appRoot, {
      id: "amed_old_send",
      tool: "send_file",
      kind: "pdf",
      mime: "application/pdf",
      ageMs: 25 * 60 * 60 * 1000,
    });
    const oldImageFinal = stageStaged(db, appRoot, {
      id: "amed_old_image",
      tool: "show_image",
      kind: "image",
      mime: "image/png",
      ageMs: 25 * 60 * 60 * 1000,
    });
    const freshSendFinal = stageStaged(db, appRoot, {
      id: "amed_fresh_send",
      tool: "send_file",
      kind: "pdf",
      mime: "application/pdf",
      ageMs: 0,
    });

    const result = reconcileAgentMedia({ db, agentsHome, startup: false, now: Date.now() });

    expect(readAgentMedia(db, "p:a", "amed_old_send")).toBeUndefined();
    expect(existsSync(oldSendFinal)).toBe(false);
    expect(readAgentMedia(db, "p:a", "amed_old_image")?.state).toBe("staged");
    expect(existsSync(oldImageFinal)).toBe(true);
    expect(readAgentMedia(db, "p:a", "amed_fresh_send")?.state).toBe("staged");
    expect(existsSync(freshSendFinal)).toBe(true);
    expect(result.repaired).toBe(1);
  });

  it("cascades send_file rows when the app is removed", () => {
    const { db } = fixture();
    insertStagedAgentMedia(db, {
      id: "amed_cascade",
      appId: "p:a",
      originalName: "report.pdf",
      storedName: "amed_cascade-report.pdf",
      relPath: "agent-media/amed_cascade-report.pdf",
      mime: "application/pdf",
      size: 4,
      caption: null,
      kind: "pdf",
      tool: "send_file",
      now: new Date().toISOString(),
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 1 });
    db.prepare("DELETE FROM apps WHERE id = 'p:a'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
  });

  it("removes old orphan files", () => {
    const { db, appRoot, agentsHome } = fixture();
    ensureAgentMediaRoot(appRoot);
    const orphan = path.join(appRoot, "agent-media", "orphan.png");
    writeFileSync(orphan, png());
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(orphan, old, old);
    const result = reconcileAgentMedia({ db, agentsHome, startup: false, now: Date.now() });
    expect(result.orphans).toBe(1);
    expect(() => readAgentMedia(db, "p:a", "orphan")).not.toThrow();
  });
});
