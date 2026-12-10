import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentFileAdmission, agentMediaAdmission } from "../src/agent-media/active.js";
import {
  agentMediaRoot,
  agentMediaTempDir,
  ensureAgentMediaRoot,
} from "../src/agent-media/paths.js";
import { AgentMediaService } from "../src/agent-media/service.js";
import { insertStagedAgentMedia, readAgentMedia } from "../src/agent-media/store.js";
import {
  type AgentMediaRow,
  type AgentMediaTarget,
  MAX_AGENT_FILE_BYTES,
  MAX_AGENT_IMAGE_BYTES,
} from "../src/agent-media/types.js";
import { appStateRoot } from "../src/attachments/paths.js";
import { ATTACHMENT_QUOTA_BYTES, MAX_FILE_BYTES } from "../src/attachments/types.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];

afterEach(() => {
  agentFileAdmission.resetForTests();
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

function png(size = 600): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(Math.max(0, size - 8), 7),
  ]);
}

function pdf(): Buffer {
  return Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(600, 3)]);
}

function mp4(): Buffer {
  const buffer = Buffer.alloc(612, 0);
  buffer.write("ftyp", 4, "latin1");
  return buffer;
}

interface Fixture {
  db: SqliteDatabase;
  target: AgentMediaTarget;
  appRoot: string;
  appDir: string;
}

function fixture(): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-agent-file-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  const appDir = path.join(dir, "workspace", "app");
  mkdirSync(appDir, { recursive: true });
  const agentsHome = path.join(dir, "agents");
  const appRoot = appStateRoot(agentsHome, "p", "a");
  mkdirSync(path.join(appRoot, "tmp"), { recursive: true });
  mkdirSync(path.join(appRoot, "attachments"), { recursive: true });
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(dir, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','workspace/app','AGENTS.md',?)",
  ).run(now);
  return {
    db,
    appRoot,
    appDir,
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

function rowFor(db: SqliteDatabase, id: string): AgentMediaRow {
  const row = readAgentMedia(db, "p:a", id);
  if (row === undefined) throw new Error(`missing agent media row ${id}`);
  return row;
}

describe("agent file service", () => {
  it("accepts any MIME, records the sniffed kind and send_file tool", async () => {
    const { db, target, appDir } = fixture();
    writeFileSync(path.join(appDir, "report.pdf"), pdf());
    writeFileSync(path.join(appDir, "clip.mp4"), mp4());
    writeFileSync(path.join(appDir, "blob.bin"), Buffer.alloc(600, 0x42));
    const service = new AgentMediaService(db, target);

    const cases = [
      { name: "report.pdf", mime: "application/pdf", kind: "pdf" },
      { name: "clip.mp4", mime: "video/mp4", kind: "video" },
      { name: "blob.bin", mime: "application/octet-stream", kind: "file" },
    ] as const;
    for (const expected of cases) {
      const result = await service.sendFile({ path: expected.name });
      expect(result).toMatchObject({ ok: true, mime: expected.mime, name: expected.name });
      if (!result.ok) continue;
      expect(rowFor(db, result.id)).toMatchObject({
        kind: expected.kind,
        tool: "send_file",
        mime: expected.mime,
      });
    }
  });

  it("keeps show_image rows as image/show_image", async () => {
    const { db, target, appDir } = fixture();
    writeFileSync(path.join(appDir, "ui.png"), png());
    const service = new AgentMediaService(db, target);
    const result = await service.showImage({ path: "ui.png" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rowFor(db, result.id)).toMatchObject({ kind: "image", tool: "show_image" });
  });

  it("rejects a file over the 500 MiB cap before any copy", async () => {
    const { db, target, appDir, appRoot } = fixture();
    const source = path.join(appDir, "huge.bin");
    writeFileSync(source, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    truncateSync(source, MAX_AGENT_FILE_BYTES + 1);
    const service = new AgentMediaService(db, target);

    expect(await service.sendFile({ path: "huge.bin" })).toMatchObject({
      ok: false,
      code: "file_too_large",
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
    expect(tempFiles(appRoot)).toEqual([]);
  });

  it("rejects empty, directory, unreadable, and outside-root paths", async () => {
    const { db, target, appDir, appRoot } = fixture();
    writeFileSync(path.join(appDir, "empty.bin"), Buffer.alloc(0));
    mkdirSync(path.join(appDir, "dir.bin"));
    writeFileSync(path.join(appDir, "locked.bin"), Buffer.from("secret"));
    chmodSync(path.join(appDir, "locked.bin"), 0o000);
    mkdirSync(path.join(appRoot, "home"), { recursive: true });
    writeFileSync(path.join(appRoot, "home", "secret.bin"), Buffer.from("secret"));
    const service = new AgentMediaService(db, target);

    expect(await service.sendFile({ path: "empty.bin" })).toMatchObject({
      ok: false,
      code: "file_empty_file",
    });
    expect(await service.sendFile({ path: "dir.bin" })).toMatchObject({
      ok: false,
      code: "file_unreadable",
    });
    expect(await service.sendFile({ path: "locked.bin" })).toMatchObject({
      ok: false,
      code: "file_unreadable",
    });
    expect(
      await service.sendFile({ path: path.join(appRoot, "home", "secret.bin") }),
    ).toMatchObject({ ok: false, code: "path_outside_app" });
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
  });

  it("rejects the mounts attachments root in runner mode", async () => {
    const { db, target } = fixture();
    const service = new AgentMediaService(db, { ...target, pathMode: "runner" });
    expect(
      await service.sendFile({ path: "/run/hanse/attachments/ses_1/report.pdf" }),
    ).toMatchObject({
      ok: false,
      code: "path_outside_app",
    });
  });

  it("accepts an in-root symlink and rejects a symlink escape", async () => {
    const { db, target, appDir, appRoot } = fixture();
    writeFileSync(path.join(appDir, "target.pdf"), pdf());
    symlinkSync(path.join(appDir, "target.pdf"), path.join(appDir, "inside.pdf"));
    mkdirSync(path.join(appRoot, "home"), { recursive: true });
    writeFileSync(path.join(appRoot, "home", "secret.pdf"), pdf());
    symlinkSync(path.join(appRoot, "home", "secret.pdf"), path.join(appDir, "escape.pdf"));
    const service = new AgentMediaService(db, target);

    const accepted = await service.sendFile({ path: "inside.pdf" });
    expect(accepted).toMatchObject({ ok: true, mime: "application/pdf" });
    expect(await service.sendFile({ path: "escape.pdf" })).toMatchObject({
      ok: false,
      code: "path_outside_app",
    });
  });

  it("returns file_busy without a temp or final file when admission is full", async () => {
    const { db, target, appDir, appRoot } = fixture();
    writeFileSync(path.join(appDir, "report.pdf"), pdf());
    const service = new AgentMediaService(db, target);
    expect(agentFileAdmission.reserve("p:a", 1)).toBe(true);
    try {
      expect(await service.sendFile({ path: "report.pdf" })).toMatchObject({
        ok: false,
        code: "file_busy",
      });
    } finally {
      agentFileAdmission.release("p:a", 1);
    }
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
    expect(tempFiles(appRoot)).toEqual([]);
    const finals = existsSync(agentMediaRoot(appRoot))
      ? readdirSync(agentMediaRoot(appRoot)).filter((entry) => entry !== ".tmp")
      : [];
    expect(finals).toEqual([]);
  });

  it("shares the 5 GiB quota with concurrent operator upload reservations", async () => {
    const { db, target, appDir, appRoot } = fixture();
    writeFileSync(path.join(appDir, "report.pdf"), pdf());
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO app_attachments
         (id, app_id, session_id, original_name, state, declared_size, created_at, updated_at)
       VALUES (?, 'p:a', 'ses_1', 'upload.bin', 'uploading', ?, ?, ?)`,
    );
    const uploads = Math.ceil(ATTACHMENT_QUOTA_BYTES / MAX_FILE_BYTES) + 1;
    for (let index = 0; index < uploads; index += 1) {
      insert.run(`att${index}`, MAX_FILE_BYTES, now, now);
    }
    const service = new AgentMediaService(db, target);

    expect(await service.sendFile({ path: "report.pdf" })).toMatchObject({
      ok: false,
      code: "file_quota_exceeded",
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_media").get()).toEqual({ count: 0 });
    expect(tempFiles(appRoot)).toEqual([]);
  });

  it("applies the effective kind rule at the 20 MiB boundary", () => {
    const { db, target, appRoot } = fixture();
    ensureAgentMediaRoot(appRoot);
    const now = new Date().toISOString();
    const base = {
      appId: "p:a",
      originalName: "image.png",
      mime: "image/png",
      caption: null,
      kind: "image" as const,
      tool: "show_image" as const,
      now,
    };
    insertStagedAgentMedia(db, {
      ...base,
      id: "amed_at_cap",
      storedName: "amed_at_cap-image.png",
      relPath: "agent-media/amed_at_cap-image.png",
      size: MAX_AGENT_IMAGE_BYTES,
    });
    insertStagedAgentMedia(db, {
      ...base,
      id: "amed_over_cap",
      storedName: "amed_over_cap-image.png",
      relPath: "agent-media/amed_over_cap-image.png",
      size: MAX_AGENT_IMAGE_BYTES + 1,
    });
    const service = new AgentMediaService(db, target);

    expect(service.view(rowFor(db, "amed_at_cap"))).toMatchObject({
      kind: "image",
      mode: "inline",
      inline: true,
    });
    expect(service.view(rowFor(db, "amed_over_cap"))).toMatchObject({
      kind: "file",
      mode: "file",
      inline: false,
    });
  });
});

function tempFiles(appRoot: string): string[] {
  try {
    return readdirSync(agentMediaTempDir(appRoot));
  } catch {
    return [];
  }
}
