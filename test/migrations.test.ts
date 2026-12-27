import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readAgentMedia } from "../src/agent-media/store.js";
import {
  openDatabase,
  runMigrations,
  SchemaTooNewError,
  UnknownMigrationError,
} from "../src/store/index.js";
import { MIGRATIONS } from "../src/store/migrations.js";

const IMAGE_COLUMNS = [
  "image_ref",
  "image_status",
  "image_hash",
  "image_base_digest",
  "image_built_at",
  "image_error",
];

const now = "2026-10-21T00:00:00.000Z";

function migrationChecksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

function appColumns(db: ReturnType<typeof openDatabase>): string[] {
  return (
    db.prepare("PRAGMA table_info(apps)").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

function projectColumns(db: ReturnType<typeof openDatabase>): string[] {
  return (
    db.prepare("PRAGMA table_info(projects)").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

function insertProjectAndApp(db: ReturnType<typeof openDatabase>): void {
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main','/tmp',?,?)",
  ).run(now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('a1','p','a','apps/a','AGENTS.md',?)",
  ).run(now);
}

describe("migration v6 app-images", () => {
  it("applies fresh migrations and defaults existing app inserts to missing", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const versions = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
      version: number;
    }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    const secretTables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('setting_secrets', 'secrets') ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(secretTables).toEqual(["setting_secrets"]);

    const sshTables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'ssh_%' OR name = 'app_ssh_hosts') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(sshTables).toEqual(
      [
        "ssh_approvals",
        "ssh_audit",
        "ssh_grants",
        "ssh_host_credentials",
        "ssh_hosts",
        "app_ssh_hosts",
      ].sort(),
    );

    const columns = appColumns(db);
    for (const column of IMAGE_COLUMNS) {
      expect(columns).toContain(column);
    }
    for (const column of [
      "build_configured",
      "image_base_ref",
      "image_base_kind",
      "image_hash_version",
      "image_build_id",
      "image_build_ref",
      "image_build_started_at",
      "image_build_rejected_ref",
    ]) {
      expect(columns).toContain(column);
    }
    expect(columns).toContain("deleting");
    expect(projectColumns(db)).toContain("deleting");
    expect(
      (
        db.prepare("PRAGMA table_info(app_image_versions)").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name),
    ).toEqual([
      "id",
      "app_id",
      "image_ref",
      "image_id",
      "spec_hash",
      "base_digest",
      "built_at",
      "created_at",
      "base_ref",
      "base_kind",
      "hash_version",
      "artifact_key",
      "build_mode",
      "base_identity_kind",
      "base_identity_value",
      "base_image_id",
    ]);
    const instanceColumns = (
      db.prepare("PRAGMA table_info(instances)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(instanceColumns).toContain("image_ref");
    expect(instanceColumns).toContain("applied_settings_hash");
    expect(instanceColumns).toContain("applied_profile");
    expect(instanceColumns).toContain("applied_image_id");

    const skillColumns = (
      db.prepare("PRAGMA table_info(skills)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(skillColumns).toEqual([
      "id",
      "scope",
      "project_id",
      "app_key",
      "name",
      "description",
      "content",
      "enabled",
      "created_at",
      "updated_at",
      "updated_by",
      "license",
      "compatibility",
      "metadata_json",
      "origin",
      "forked_from_source_id",
      "forked_from_name",
      "forked_from_revision",
    ]);
    const referenceColumns = (
      db.prepare("PRAGMA table_info(skill_references)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(referenceColumns).toEqual(["skill_id", "path", "content"]);
    const skillsSql = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'skills'")
        .get() as { sql: string }
    ).sql;
    expect(skillsSql).toContain("UNIQUE (scope, project_id, app_key, name)");
    expect(skillsSql).toContain("scope IN ('global', 'project', 'app')");
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'skills_scope'")
        .get(),
    ).toEqual({ name: "skills_scope" });

    insertProjectAndApp(db);
    const row = db
      .prepare(
        "SELECT image_status, image_ref, image_hash, image_base_digest, image_built_at, image_error FROM apps WHERE id = 'a1'",
      )
      .get() as {
      image_status: string;
      image_ref: string | null;
      image_hash: string | null;
      image_base_digest: string | null;
      image_built_at: string | null;
      image_error: string | null;
    };
    expect(row).toEqual({
      image_status: "missing",
      image_ref: null,
      image_hash: null,
      image_base_digest: null,
      image_built_at: null,
      image_error: null,
    });

    expect(() =>
      db.prepare("UPDATE apps SET image_status = 'bogus' WHERE id = 'a1'").run(),
    ).toThrow();
    for (const status of ["building", "ready", "stale", "error"]) {
      db.prepare("UPDATE apps SET image_status = ? WHERE id = 'a1'").run(status);
    }
    db.close();
  });

  it("upgrades a v5 database and preserves existing app rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 5)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(appColumns(db)).not.toContain("image_status");

    expect(runMigrations(db)).toBe(29);

    const row = db.prepare("SELECT image_status, image_error FROM apps WHERE id = 'a1'").get() as {
      image_status: string;
      image_error: string | null;
    };
    expect(row).toEqual({ image_status: "missing", image_error: null });
    db.close();
  });

  it("upgrades a v9 database through v11 without losing instance state", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 9)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      "INSERT INTO instances (id, app_id, state, runtime_state, updated_at) VALUES ('a1','a1','running','running',?)",
    ).run(now);

    expect(runMigrations(db)).toBe(25);

    const row = db
      .prepare(
        "SELECT state, applied_settings_hash, applied_profile FROM instances WHERE app_id = 'a1'",
      )
      .get() as {
      state: string;
      applied_settings_hash: string | null;
      applied_profile: number | null;
    };
    expect(row).toEqual({ state: "running", applied_settings_hash: null, applied_profile: null });
    db.close();
  });

  it("upgrades a v10 database to v11 and defaults existing rows to not deleting", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 10)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(appColumns(db)).not.toContain("deleting");
    expect(projectColumns(db)).not.toContain("deleting");

    expect(runMigrations(db)).toBe(24);

    const app = db.prepare("SELECT deleting FROM apps WHERE id = 'a1'").get() as {
      deleting: number;
    };
    const project = db.prepare("SELECT deleting FROM projects WHERE id = 'p'").get() as {
      deleting: number;
    };
    expect(app).toEqual({ deleting: 0 });
    expect(project).toEqual({ deleting: 0 });
    expect(() => db.prepare("UPDATE apps SET deleting = 2 WHERE id = 'a1'").run()).toThrow();
    expect(() => db.prepare("UPDATE projects SET deleting = 2 WHERE id = 'p'").run()).toThrow();
    db.close();
  });

  it("upgrades a v11 database to v13 and is idempotent", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 11)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(() => db.prepare("SELECT 1 FROM skills").get()).toThrow();

    expect(runMigrations(db)).toBe(23);
    expect(runMigrations(db)).toBe(0);

    const columns = (db.prepare("PRAGMA table_info(skills)").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    expect(columns).toEqual([
      "id",
      "scope",
      "project_id",
      "app_key",
      "name",
      "description",
      "content",
      "enabled",
      "created_at",
      "updated_at",
      "updated_by",
      "license",
      "compatibility",
      "metadata_json",
      "origin",
      "forked_from_source_id",
      "forked_from_name",
      "forked_from_revision",
    ]);
    const insert = db.prepare(
      `INSERT INTO skills
         (scope, project_id, app_key, name, description, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run("global", "", "", "review-code", "Review code", "Body", now, now);
    expect(() =>
      insert.run("global", "", "", "Review-Code", "Review code", "Body", now, now),
    ).toThrow();
    expect(() =>
      insert.run("global", "p", "", "second", "Review code", "Body", now, now),
    ).toThrow();
    db.close();
  });

  it("rejects a newer applied schema before applying anything", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    ).run(35, "future", "future-checksum", now);

    expect(() => runMigrations(db)).toThrowError(SchemaTooNewError);
    try {
      runMigrations(db);
    } catch (error) {
      expect(error).toMatchObject({
        code: "schema_too_new",
        applied: 35,
        known: 34,
      });
      expect((error as Error).message).toContain("35");
      expect((error as Error).message).toContain("34");
    }
    expect(() => db.prepare("SELECT 1 FROM skills").get()).toThrow();
    db.close();
  });

  it("does not apply pending migrations when the database is newer", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 11)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    record.run(35, "future", "future-checksum", now);

    expect(() => runMigrations(db)).toThrowError(SchemaTooNewError);
    expect(() => db.prepare("SELECT 1 FROM skills").get()).toThrow();
    const count = db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as {
      count: number;
    };
    expect(count.count).toBe(12);
    db.close();
  });

  it("rejects an applied version this binary does not know", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    ).run(0, "unknown", "unknown-checksum", now);

    expect(() => runMigrations(db)).toThrowError(UnknownMigrationError);
    try {
      runMigrations(db);
    } catch (error) {
      expect(error).toMatchObject({ code: "unknown_migration", version: 0, knownMax: 34 });
    }
    db.close();
  });

  it("warns and continues on a checksum mismatch", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    db.prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 12").run();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(runMigrations(db)).toBe(0);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("schema_checksum_mismatch version=12"),
      );
    } finally {
      warn.mockRestore();
    }
    db.close();
  });

  it("upgrades a real v12 database to v13 and preserves existing skills", {
    timeout: 15_000,
  }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-v12-"));
    const file = path.join(dir, "coordinator.db");
    try {
      const first = openDatabase(file);
      first.exec(
        "CREATE TABLE schema_migrations (" +
          "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
      );
      const record = first.prepare(
        "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
      );
      for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 12)) {
        first.exec(migration.sql);
        record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
      }
      first
        .prepare(
          "INSERT INTO skills (scope, project_id, app_key, name, description, content, created_at, updated_at) VALUES ('global','','','review','Review','Body',?,?)",
        )
        .run(now, now);
      first.close();

      const reopened = openDatabase(file);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        expect(runMigrations(reopened)).toBe(22);
        expect(runMigrations(reopened)).toBe(0);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
      const max = reopened
        .prepare("SELECT MAX(version) AS version FROM schema_migrations")
        .get() as { version: number };
      expect(max.version).toBe(34);
      const skill = reopened
        .prepare("SELECT license, compatibility, metadata_json FROM skills WHERE name = 'review'")
        .get() as { license: string | null; compatibility: string | null; metadata_json: string };
      expect(skill).toEqual({ license: null, compatibility: null, metadata_json: "{}" });
      const references = reopened
        .prepare("SELECT COUNT(*) AS count FROM skill_references")
        .get() as { count: number };
      expect(references.count).toBe(0);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces v13 bundle constraints and cascades reference rows", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    const insertSkill = db.prepare(
      `INSERT INTO skills
         (scope, project_id, app_key, name, description, content, created_at, updated_at)
       VALUES ('global', '', '', 'review', 'Review', 'Body', ?, ?)`,
    );
    insertSkill.run(now, now);
    const id = Number(
      (db.prepare("SELECT id FROM skills WHERE name = 'review'").get() as { id: number }).id,
    );

    expect(() =>
      db.prepare("UPDATE skills SET metadata_json = 'not-json' WHERE id = ?").run(id),
    ).toThrow();
    expect(() => db.prepare("UPDATE skills SET license = '' WHERE id = ?").run(id)).toThrow();
    expect(() =>
      db.prepare("UPDATE skills SET compatibility = ? WHERE id = ?").run("x".repeat(513), id),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE skills SET license = ? WHERE id = ?").run("x".repeat(257), id),
    ).toThrow();
    expect(() => db.prepare("UPDATE skills SET compatibility = '' WHERE id = ?").run(id)).toThrow();

    const insertReference = db.prepare(
      "INSERT INTO skill_references (skill_id, path, content) VALUES (?, ?, ?)",
    );
    expect(() => insertReference.run(id, "references/a.md", "")).toThrow();
    expect(() => insertReference.run(id, "references/../a.md", "Body")).toThrow();
    expect(() => insertReference.run(id, "references/nested/a.md", "Body")).toThrow();
    expect(() => insertReference.run(id, "references/A.md", "Body")).not.toThrow();
    db.prepare("DELETE FROM skill_references WHERE skill_id = ?").run(id);
    insertReference.run(id, "references/a.md", "Body");
    expect(() => insertReference.run(id, "references/a.md", "Other")).toThrow();
    db.prepare("DELETE FROM skills WHERE id = ?").run(id);
    const count = db
      .prepare("SELECT COUNT(*) AS count FROM skill_references WHERE skill_id = ?")
      .get(id) as { count: number };
    expect(count.count).toBe(0);
    db.close();
  });

  it("starts a real v13 database unchanged", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hanse-v13-"));
    const file = path.join(dir, "coordinator.db");
    try {
      const first = openDatabase(file);
      expect(runMigrations(first)).toBe(34);
      first.close();

      const reopened = openDatabase(file);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        expect(runMigrations(reopened)).toBe(0);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
      const max = reopened
        .prepare("SELECT MAX(version) AS version FROM schema_migrations")
        .get() as { version: number };
      expect(max.version).toBe(34);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("migration v19 custom model providers", () => {
  it("adds the model_providers table with JSON and npm checks", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(tableColumns(db, "model_providers")).toEqual([
      "id",
      "name",
      "npm",
      "base_url",
      "models_json",
      "created_at",
      "updated_at",
    ]);
    const insert = db.prepare(
      "INSERT INTO model_providers (id,name,npm,base_url,models_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    );
    expect(() =>
      insert.run(
        "llm-lan",
        "LLM LAN",
        "@ai-sdk/openai-compatible",
        "http://host:4000/v1",
        "not json",
        now,
        now,
      ),
    ).toThrow();
    expect(() =>
      insert.run("llm-lan", "LLM LAN", "other", "http://host:4000/v1", "[]", now, now),
    ).toThrow();
    expect(() =>
      insert.run(
        "llm-lan",
        "LLM LAN",
        "@ai-sdk/openai-compatible",
        "http://host:4000/v1",
        "[]",
        now,
        now,
      ),
    ).not.toThrow();
    db.close();
  });

  it("upgrades a v18 database through v19 and v20", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 18)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    expect(runMigrations(db)).toBe(16);
    expect(tableColumns(db, "model_providers")).toContain("id");
    db.close();
  });
});

function tableColumns(db: ReturnType<typeof openDatabase>, table: string): string[] {
  return (
    db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

function namedIndexes(db: ReturnType<typeof openDatabase>): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%' " +
          "AND tbl_name IN ('message_drafts', 'session_state', 'pending_sends') ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

describe("migration v15 chat drafts and pending sends", () => {
  it("applies from an empty database with tables, indexes, defaults, and constraints", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' " +
            "AND name IN ('message_drafts', 'session_state', 'pending_sends') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(tables).toEqual(["message_drafts", "pending_sends", "session_state"]);

    expect(tableColumns(db, "message_drafts")).toEqual([
      "app_id",
      "session_id",
      "text",
      "updated_at",
    ]);
    expect(tableColumns(db, "session_state")).toEqual([
      "app_id",
      "session_id",
      "has_messages",
      "last_activity_at",
      "created_at",
      "updated_at",
    ]);
    expect(tableColumns(db, "pending_sends")).toEqual([
      "id",
      "app_id",
      "session_id",
      "message_id",
      "text",
      "attachments_json",
      "state",
      "error_code",
      "created_at",
      "updated_at",
    ]);

    expect(namedIndexes(db)).toEqual(["pending_sends_session_state", "session_state_activity"]);

    insertProjectAndApp(db);
    const insertDraft = db.prepare(
      "INSERT INTO message_drafts (app_id, session_id, updated_at) VALUES (?, ?, ?)",
    );
    insertDraft.run("a1", "ses_1", now);
    expect(db.prepare("SELECT text FROM message_drafts WHERE app_id = 'a1'").get()).toEqual({
      text: "",
    });

    const insertState = db.prepare(
      "INSERT INTO session_state (app_id, session_id, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    insertState.run("a1", "ses_1", now, now, now);
    expect(db.prepare("SELECT has_messages FROM session_state WHERE app_id = 'a1'").get()).toEqual({
      has_messages: 0,
    });
    expect(() =>
      db.prepare("UPDATE session_state SET has_messages = 2 WHERE app_id = 'a1'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE session_state SET has_messages = -1 WHERE app_id = 'a1'").run(),
    ).toThrow();

    const insertPending = db.prepare(
      "INSERT INTO pending_sends (id, app_id, session_id, message_id, state, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    insertPending.run("ps1", "a1", "ses_1", "msg_1", "sending", now, now);
    expect(
      db.prepare("SELECT text, attachments_json FROM pending_sends WHERE id = 'ps1'").get(),
    ).toEqual({ text: "", attachments_json: "[]" });
    expect(() => insertPending.run("ps2", "a1", "ses_1", "msg_1", "sending", now, now)).toThrow();
    expect(() => insertPending.run("ps3", "a1", "ses_1", "msg_2", "sent", now, now)).toThrow();
    expect(() =>
      db.prepare("UPDATE pending_sends SET state = 'sent' WHERE id = 'ps1'").run(),
    ).toThrow();
    for (const state of ["sending", "unknown", "failed"]) {
      db.prepare("UPDATE pending_sends SET state = ? WHERE id = 'ps1'").run(state);
    }

    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM message_drafts").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_state").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM pending_sends").get()).toEqual({ count: 0 });
    db.close();
  });

  it("upgrades a v14 database and preserves existing rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 14)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      "INSERT INTO handoffs (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key, created_at, updated_at) " +
        "VALUES ('h1', 'p', 'a1', 'a1', 'queued', 's', 'spec', 'idem', ?, ?)",
    ).run(now, now);

    expect(() => db.prepare("SELECT 1 FROM message_drafts").get()).toThrow();

    expect(runMigrations(db)).toBe(20);
    expect(runMigrations(db)).toBe(0);

    const max = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
      version: number;
    };
    expect(max.version).toBe(34);
    expect(namedIndexes(db)).toEqual(["pending_sends_session_state", "session_state_activity"]);
    expect(db.prepare("SELECT id FROM handoffs WHERE id = 'h1'").get()).toEqual({ id: "h1" });
    expect(db.prepare("SELECT id FROM apps WHERE id = 'a1'").get()).toEqual({ id: "a1" });
    db.close();
  });
});

function indexDetails(
  db: ReturnType<typeof openDatabase>,
  table: string,
): Array<{ name: string; unique: number; partial: number }> {
  return (
    db.prepare(`PRAGMA index_list(${table})`).all() as Array<{
      name: string;
      unique: number;
      partial: number;
    }>
  )
    .filter((row) => !row.name.startsWith("sqlite_autoindex_"))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function indexColumns(db: ReturnType<typeof openDatabase>, name: string): string[] {
  return (
    db.prepare(`PRAGMA index_info(${name})`).all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

describe("migration v16 chat attachments and deliveries", () => {
  it("applies from an empty database with tables, columns, and indexes", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' " +
            "AND name IN ('app_attachments', 'attachment_deliveries') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(tables).toEqual(["app_attachments", "attachment_deliveries"]);

    expect(tableColumns(db, "app_attachments")).toEqual([
      "id",
      "app_id",
      "session_id",
      "original_name",
      "stored_name",
      "rel_path",
      "temp_rel_path",
      "mime",
      "size",
      "declared_size",
      "kind",
      "mode",
      "state",
      "created_at",
      "updated_at",
    ]);
    expect(tableColumns(db, "attachment_deliveries")).toEqual([
      "id",
      "attachment_id",
      "app_id",
      "session_id",
      "part_id",
      "message_id",
      "state",
      "error_code",
      "created_at",
      "updated_at",
    ]);

    const attachmentIndexes = indexDetails(db, "app_attachments");
    expect(attachmentIndexes.map((row) => [row.name, row.unique, row.partial])).toEqual([
      ["app_attachments_app_session", 0, 0],
      ["app_attachments_app_state", 0, 0],
      ["app_attachments_rel_path", 1, 0],
      ["app_attachments_temp_rel_path", 1, 1],
    ]);
    expect(indexColumns(db, "app_attachments_app_session")).toEqual(["app_id", "session_id"]);
    expect(indexColumns(db, "app_attachments_app_state")).toEqual(["app_id", "state"]);
    expect(indexColumns(db, "app_attachments_rel_path")).toEqual(["rel_path"]);
    expect(indexColumns(db, "app_attachments_temp_rel_path")).toEqual(["app_id", "temp_rel_path"]);
    expect(attachmentIndexes[3]?.partial).toBe(1);

    const deliveryIndexes = indexDetails(db, "attachment_deliveries");
    expect(deliveryIndexes.map((row) => [row.name, row.unique, row.partial])).toEqual([
      ["attachment_deliveries_app_attachment", 0, 0],
      ["attachment_deliveries_app_message", 0, 0],
      ["attachment_deliveries_part_id", 1, 0],
      ["attachment_deliveries_session_state", 0, 0],
    ]);
    expect(indexColumns(db, "attachment_deliveries_part_id")).toEqual(["app_id", "part_id"]);
    expect(indexColumns(db, "attachment_deliveries_app_message")).toEqual(["app_id", "message_id"]);
    expect(indexColumns(db, "attachment_deliveries_app_attachment")).toEqual([
      "app_id",
      "attachment_id",
    ]);
    expect(indexColumns(db, "attachment_deliveries_session_state")).toEqual([
      "app_id",
      "session_id",
      "state",
    ]);

    insertProjectAndApp(db);
    db.prepare(
      "INSERT INTO app_attachments (id, app_id, session_id, original_name, state, created_at, updated_at) " +
        "VALUES ('att1', 'a1', 'ses_1', 'report.pdf', 'available', ?, ?)",
    ).run(now, now);
    expect(
      db
        .prepare("SELECT mode, stored_name, rel_path, size FROM app_attachments WHERE id = 'att1'")
        .get(),
    ).toEqual({ mode: "auto", stored_name: null, rel_path: null, size: null });
    db.close();
  });

  it("upgrades a v15 database and preserves existing app rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 15)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      "INSERT INTO message_drafts (app_id, session_id, text, updated_at) VALUES ('a1', 'ses_1', 'draft', ?)",
    ).run(now);
    expect(() => db.prepare("SELECT 1 FROM app_attachments").get()).toThrow();

    expect(runMigrations(db)).toBe(19);
    expect(runMigrations(db)).toBe(0);

    const max = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
      version: number;
    };
    expect(max.version).toBe(34);
    expect(db.prepare("SELECT id FROM apps WHERE id = 'a1'").get()).toEqual({ id: "a1" });
    expect(db.prepare("SELECT text FROM message_drafts WHERE app_id = 'a1'").get()).toEqual({
      text: "draft",
    });
    expect(tableColumns(db, "app_attachments")).toContain("declared_size");
    expect(tableColumns(db, "attachment_deliveries")).toContain("part_id");
    db.close();
  });

  it("rejects invalid state, kind, mode, sizes, and empty names", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    const insert = db.prepare(
      "INSERT INTO app_attachments (id, app_id, session_id, original_name, state, created_at, updated_at) " +
        "VALUES (?, 'a1', 'ses_1', ?, 'available', ?, ?)",
    );
    insert.run("att1", "report.pdf", now, now);

    for (const state of ["uploading", "available", "missing"]) {
      db.prepare("UPDATE app_attachments SET state = ? WHERE id = 'att1'").run(state);
    }
    expect(() =>
      db.prepare("UPDATE app_attachments SET state = 'sent' WHERE id = 'att1'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE app_attachments SET state = '' WHERE id = 'att1'").run(),
    ).toThrow();

    for (const kind of ["image", "video", "pdf", "file"]) {
      db.prepare("UPDATE app_attachments SET kind = ? WHERE id = 'att1'").run(kind);
    }
    db.prepare("UPDATE app_attachments SET kind = NULL WHERE id = 'att1'").run();
    expect(() =>
      db.prepare("UPDATE app_attachments SET kind = 'audio' WHERE id = 'att1'").run(),
    ).toThrow();

    for (const mode of ["auto", "inline", "file"]) {
      db.prepare("UPDATE app_attachments SET mode = ? WHERE id = 'att1'").run(mode);
    }
    expect(() =>
      db.prepare("UPDATE app_attachments SET mode = 'embed' WHERE id = 'att1'").run(),
    ).toThrow();

    for (const size of [0, 1, 1024]) {
      db.prepare("UPDATE app_attachments SET size = ?, declared_size = ? WHERE id = 'att1'").run(
        size,
        size,
      );
    }
    db.prepare(
      "UPDATE app_attachments SET size = NULL, declared_size = NULL WHERE id = 'att1'",
    ).run();
    expect(() =>
      db.prepare("UPDATE app_attachments SET size = -1 WHERE id = 'att1'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE app_attachments SET declared_size = -1 WHERE id = 'att1'").run(),
    ).toThrow();

    expect(() => insert.run("att2", "", now, now)).toThrow();
    expect(() => insert.run("att3", "x", now, now)).not.toThrow();
    db.close();
  });

  it("enforces rel_path, partial temp path, and delivery part id uniqueness", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p2','P2','main','/tmp',?,?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('a2','p2','a2','apps/a2','AGENTS.md',?)",
    ).run(now);

    const insert = db.prepare(
      "INSERT INTO app_attachments " +
        "(id, app_id, session_id, original_name, rel_path, temp_rel_path, state, created_at, updated_at) " +
        "VALUES (?, ?, 'ses_1', ?, ?, ?, 'available', ?, ?)",
    );
    insert.run("att1", "a1", "one.pdf", "attachments/ses_1/att1-one.pdf", null, now, now);
    expect(() =>
      insert.run("att2", "a1", "two.pdf", "attachments/ses_1/att1-one.pdf", null, now, now),
    ).toThrow();
    expect(() =>
      insert.run("att3", "a2", "three.pdf", "attachments/ses_1/att1-one.pdf", null, now, now),
    ).toThrow();

    insert.run("att4", "a1", "four.pdf", null, null, now, now);
    insert.run("att5", "a1", "five.pdf", null, null, now, now);

    insert.run(
      "att6",
      "a1",
      "six.pdf",
      "attachments/ses_1/att6-six.pdf",
      ".tmp/att6.part",
      now,
      now,
    );
    expect(() =>
      insert.run(
        "att7",
        "a1",
        "seven.pdf",
        "attachments/ses_1/att7-seven.pdf",
        ".tmp/att6.part",
        now,
        now,
      ),
    ).toThrow();
    expect(() =>
      insert.run(
        "att8",
        "a2",
        "eight.pdf",
        "attachments/ses_1/att8-eight.pdf",
        ".tmp/att6.part",
        now,
        now,
      ),
    ).not.toThrow();

    const insertDelivery = db.prepare(
      "INSERT INTO attachment_deliveries " +
        "(id, attachment_id, app_id, session_id, part_id, message_id, state, created_at, updated_at) " +
        "VALUES (?, 'att1', ?, 'ses_1', ?, ?, 'sending', ?, ?)",
    );
    insertDelivery.run("d1", "a1", "prt_1", "msg_1", now, now);
    insertDelivery.run("d2", "a1", null, "msg_2", now, now);
    insertDelivery.run("d3", "a1", null, "msg_3", now, now);
    expect(() => insertDelivery.run("d4", "a1", "prt_1", "msg_4", now, now)).toThrow();
    expect(() => insertDelivery.run("d5", "a2", "prt_1", "msg_5", now, now)).not.toThrow();
    db.close();
  });

  it("cascades deliveries from attachments and both from apps", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    const insertAttachment = db.prepare(
      "INSERT INTO app_attachments (id, app_id, session_id, original_name, state, created_at, updated_at) " +
        "VALUES (?, 'a1', 'ses_1', ?, 'available', ?, ?)",
    );
    const insertDelivery = db.prepare(
      "INSERT INTO attachment_deliveries " +
        "(id, attachment_id, app_id, session_id, part_id, message_id, state, created_at, updated_at) " +
        "VALUES (?, ?, 'a1', 'ses_1', ?, ?, 'sending', ?, ?)",
    );
    insertAttachment.run("att1", "one.pdf", now, now);
    insertDelivery.run("d1", "att1", "prt_1", "msg_1", now, now);

    db.prepare("DELETE FROM app_attachments WHERE id = 'att1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM attachment_deliveries").get()).toEqual({
      count: 0,
    });

    insertAttachment.run("att2", "two.pdf", now, now);
    insertDelivery.run("d2", "att2", "prt_2", "msg_2", now, now);
    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_attachments").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM attachment_deliveries").get()).toEqual({
      count: 0,
    });
    db.close();
  });
});

describe("migration v18 agent image validity", () => {
  it("adds durable build identity columns with defaults and constraints", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    insertProjectAndApp(db);

    const app = db
      .prepare(
        `SELECT build_configured, image_base_ref, image_base_kind, image_hash_version,
                image_build_id, image_build_ref, image_build_started_at, image_build_rejected_ref
         FROM apps WHERE id = 'a1'`,
      )
      .get();
    expect(app).toEqual({
      build_configured: 0,
      image_base_ref: null,
      image_base_kind: null,
      image_hash_version: 1,
      image_build_id: null,
      image_build_ref: null,
      image_build_started_at: null,
      image_build_rejected_ref: null,
    });

    db.prepare(
      "INSERT INTO app_image_versions (app_id, image_ref, created_at) VALUES ('a1', 'ref', ?)",
    ).run(now);
    expect(
      db
        .prepare(
          "SELECT base_ref, base_kind, hash_version FROM app_image_versions WHERE app_id = 'a1'",
        )
        .get(),
    ).toEqual({ base_ref: null, base_kind: null, hash_version: 1 });

    db.prepare(
      "INSERT INTO instances (id, app_id, state, updated_at) VALUES ('i1', 'a1', 'stopped', ?)",
    ).run(now);
    expect(db.prepare("SELECT applied_image_id FROM instances WHERE id = 'i1'").get()).toEqual({
      applied_image_id: null,
    });

    for (const value of [0, 1]) {
      db.prepare("UPDATE apps SET build_configured = ? WHERE id = 'a1'").run(value);
    }
    for (const value of [2, -1]) {
      expect(() =>
        db.prepare("UPDATE apps SET build_configured = ? WHERE id = 'a1'").run(value),
      ).toThrow();
    }

    for (const kind of [null, "default", "base", "explicit", "unknown"]) {
      db.prepare("UPDATE apps SET image_base_kind = ? WHERE id = 'a1'").run(kind);
      db.prepare("UPDATE app_image_versions SET base_kind = ? WHERE app_id = 'a1'").run(kind);
    }
    expect(() =>
      db.prepare("UPDATE apps SET image_base_kind = 'bogus' WHERE id = 'a1'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE app_image_versions SET base_kind = 'bogus' WHERE app_id = 'a1'").run(),
    ).toThrow();

    db.prepare("UPDATE apps SET image_hash_version = 2 WHERE id = 'a1'").run();
    db.prepare("UPDATE app_image_versions SET hash_version = 2 WHERE app_id = 'a1'").run();
    expect(() =>
      db.prepare("UPDATE apps SET image_hash_version = 0 WHERE id = 'a1'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE app_image_versions SET hash_version = 0 WHERE app_id = 'a1'").run(),
    ).toThrow();

    db.close();
  });

  it("upgrades a populated v17 database without losing existing rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 17)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      `UPDATE apps SET image_ref = 'old-ref', image_status = 'ready', image_hash = 'old-hash',
         image_base_digest = 'sha256:old', image_built_at = ? WHERE id = 'a1'`,
    ).run(now);
    db.prepare(
      `INSERT INTO app_image_versions
         (app_id, image_ref, image_id, spec_hash, base_digest, built_at, created_at)
       VALUES ('a1', 'old-ref', 'sha256:old', 'old-hash', 'sha256:old', ?, ?)`,
    ).run(now, now);
    db.prepare(
      "INSERT INTO instances (id, app_id, state, image_ref, updated_at) VALUES ('i1', 'a1', 'running', 'old-ref', ?)",
    ).run(now);
    expect(appColumns(db)).not.toContain("build_configured");
    expect(tableColumns(db, "app_image_versions")).not.toContain("hash_version");

    expect(runMigrations(db)).toBe(17);
    expect(runMigrations(db)).toBe(0);

    expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
      version: 34,
    });
    expect(
      db
        .prepare(
          `SELECT image_ref, image_status, image_hash, image_base_digest, image_built_at,
                  build_configured, image_base_ref, image_base_kind, image_hash_version,
                  image_build_id, image_build_ref, image_build_started_at, image_build_rejected_ref
           FROM apps WHERE id = 'a1'`,
        )
        .get(),
    ).toEqual({
      image_ref: "old-ref",
      image_status: "ready",
      image_hash: "old-hash",
      image_base_digest: "sha256:old",
      image_built_at: now,
      build_configured: 0,
      image_base_ref: null,
      image_base_kind: null,
      image_hash_version: 1,
      image_build_id: null,
      image_build_ref: null,
      image_build_started_at: null,
      image_build_rejected_ref: null,
    });
    expect(
      db
        .prepare(
          `SELECT image_ref, image_id, spec_hash, base_digest, base_ref, base_kind, hash_version
           FROM app_image_versions WHERE app_id = 'a1'`,
        )
        .get(),
    ).toEqual({
      image_ref: "old-ref",
      image_id: "sha256:old",
      spec_hash: "old-hash",
      base_digest: "sha256:old",
      base_ref: null,
      base_kind: null,
      hash_version: 1,
    });
    expect(
      db.prepare("SELECT image_ref, applied_image_id FROM instances WHERE id = 'i1'").get(),
    ).toEqual({ image_ref: "old-ref", applied_image_id: null });
    db.close();
  });
});

describe("migration v20 agent process protection", () => {
  it("adds instances columns, session tables, indexes, and constraints", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const instanceColumns = tableColumns(db, "instances");
    for (const column of [
      "applied_rule_hash",
      "runtime_started_at",
      "runtime_restart_count",
      "last_exit_code",
      "last_oom_killed",
      "last_stop_reason",
      "last_stop_at",
    ]) {
      expect(instanceColumns).toContain(column);
    }

    expect(tableColumns(db, "session_resume")).toEqual([
      "app_id",
      "session_id",
      "parent_session_id",
      "observed_status",
      "observed_at",
      "last_busy_seen_at",
      "interrupted_at",
      "interruption_epoch",
      "interruption_key",
      "reason",
      "runtime_started_at",
      "runtime_restart_count",
      "resume_state",
      "defer_reason",
      "dispatch_state",
      "auto_dispatch_retries",
      "auto_attempts",
      "last_attempt_at",
      "resume_message_id",
      "last_error",
      "created_at",
      "updated_at",
    ]);
    expect(tableColumns(db, "session_notices")).toEqual([
      "id",
      "app_id",
      "session_id",
      "parent_session_id",
      "dedupe_key",
      "kind",
      "reason",
      "payload_json",
      "created_at",
    ]);
    expect(tableColumns(db, "session_notice_dedupe")).toEqual([
      "app_id",
      "session_id",
      "dedupe_key",
      "created_at",
    ]);

    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('session_resume_due', 'session_notices_page') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(indexes).toEqual(["session_notices_page", "session_resume_due"]);

    insertProjectAndApp(db);
    const insertResume = db.prepare(
      `INSERT INTO session_resume
         (app_id, session_id, observed_status, observed_at, last_busy_seen_at, created_at, updated_at)
       VALUES ('a1', 'ses_1', ?, ?, ?, ?, ?)`,
    );
    expect(() => insertResume.run("idle", now, now, now, now)).toThrow();
    expect(() => insertResume.run("busy", now, now, now, now)).not.toThrow();
    expect(
      db.prepare("SELECT resume_state, dispatch_state, auto_attempts FROM session_resume").get(),
    ).toEqual({ resume_state: "observing", dispatch_state: "none", auto_attempts: 0 });
    expect(() => db.prepare("UPDATE session_resume SET resume_state = 'bogus'").run()).toThrow();
    expect(() => db.prepare("UPDATE session_resume SET dispatch_state = 'bogus'").run()).toThrow();

    const insertNotice = db.prepare(
      `INSERT INTO session_notices
         (id, app_id, session_id, dedupe_key, kind, payload_json, created_at)
       VALUES (?, 'a1', 'ses_1', ?, ?, ?, ?)`,
    );
    expect(() => insertNotice.run("notice_1", "k1", "bogus", "{}", now)).toThrow();
    expect(() => insertNotice.run("notice_2", "k2", "agent_stopped", "not json", now)).toThrow();
    expect(() =>
      insertNotice.run("notice_3", "k3", "agent_stopped", JSON.stringify("x".repeat(4096)), now),
    ).toThrow();
    expect(() => insertNotice.run("notice_4", "k4", "agent_stopped", "{}", now)).not.toThrow();
    expect(() => insertNotice.run("notice_5", "k4", "agent_stopped", "{}", now)).toThrow();

    expect(() =>
      db
        .prepare(
          "INSERT INTO session_notice_dedupe (app_id, session_id, dedupe_key, created_at) VALUES ('a1', 'ses_1', 'k4', ?)",
        )
        .run(now),
    ).not.toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO session_notice_dedupe (app_id, session_id, dedupe_key, created_at) VALUES ('a1', 'ses_1', 'k4', ?)",
        )
        .run(now),
    ).toThrow();

    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_resume").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_notices").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_notice_dedupe").get()).toEqual({
      count: 0,
    });
    db.close();
  });

  it("upgrades a populated v19 database additively without rewriting rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 19)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO instances
         (id, app_id, endpoint, state, runtime_state, started_at, updated_at, applied_settings_hash)
       VALUES ('i1', 'a1', 'http://127.0.0.1:4100', 'running', 'running', ?, ?, 'old-hash')`,
    ).run(now, now);
    expect(tableColumns(db, "instances")).not.toContain("applied_rule_hash");
    expect(() => db.prepare("SELECT 1 FROM session_resume").get()).toThrow();

    expect(runMigrations(db)).toBe(15);
    expect(runMigrations(db)).toBe(0);

    expect(
      db
        .prepare(
          `SELECT endpoint, state, runtime_state, started_at, applied_settings_hash,
                  applied_rule_hash, runtime_started_at, runtime_restart_count,
                  last_exit_code, last_oom_killed, last_stop_reason, last_stop_at
           FROM instances WHERE id = 'i1'`,
        )
        .get(),
    ).toEqual({
      endpoint: "http://127.0.0.1:4100",
      state: "running",
      runtime_state: "running",
      started_at: now,
      applied_settings_hash: "old-hash",
      applied_rule_hash: null,
      runtime_started_at: null,
      runtime_restart_count: null,
      last_exit_code: null,
      last_oom_killed: null,
      last_stop_reason: null,
      last_stop_at: null,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_resume").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM session_notices").get()).toEqual({ count: 0 });
    db.close();
  });
});

describe("migration v22 handoff threads", () => {
  it("adds the handoff header columns and message defaults", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const handoffColumns = tableColumns(db, "handoffs");
    for (const column of [
      "mode",
      "message_seq",
      "message_count",
      "last_message_at",
      "thread_idle_expires_at",
      "source_invoking_session_id",
    ]) {
      expect(handoffColumns).toContain(column);
    }

    const messageColumns = tableColumns(db, "handoff_messages");
    for (const column of [
      "seq",
      "author_app_id",
      "author_side",
      "state",
      "outcome",
      "delivery_session_id",
      "delivery_message_id",
      "delivered_at",
      "claimed_at",
      "client_message_id",
      "binding_nonce",
      "bound_session_id",
      "bound_at",
      "invoking_session_id",
      "reply_to_message_id",
      "error_code",
      "updated_at",
    ]) {
      expect(messageColumns).toContain(column);
    }

    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at)
       VALUES ('h1', 'p', 'a1', 'a1', 'queued', 's', 'spec', 'idem-1', ?, ?)`,
    ).run(now, now);
    expect(
      db
        .prepare(
          `SELECT mode, message_seq, message_count, last_message_at, thread_idle_expires_at,
                  source_invoking_session_id
           FROM handoffs WHERE id = 'h1'`,
        )
        .get(),
    ).toEqual({
      mode: "one_shot",
      message_seq: 0,
      message_count: 0,
      last_message_at: null,
      thread_idle_expires_at: null,
      source_invoking_session_id: null,
    });

    db.prepare(
      "INSERT INTO handoff_messages (handoff_id, seq, kind, body, created_at) VALUES ('h1', 1, 'request', 'body', ?)",
    ).run(now);
    expect(
      db
        .prepare(
          "SELECT state, author_side, outcome, delivery_session_id, reply_to_message_id FROM handoff_messages WHERE handoff_id = 'h1'",
        )
        .get(),
    ).toEqual({
      state: "binding",
      author_side: "system",
      outcome: null,
      delivery_session_id: null,
      reply_to_message_id: null,
    });
    db.close();
  });

  it("enforces seq, dispatch-session, reply_to, and body triggers", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at)
       VALUES ('h1', 'p', 'a1', 'a1', 'queued', 's', 'spec', 'idem-1', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at)
       VALUES ('h2', 'p', 'a1', 'a1', 'queued', 's', 'spec', 'idem-2', ?, ?)`,
    ).run(now, now);

    const insert = db.prepare(
      "INSERT INTO handoff_messages (handoff_id, seq, kind, body, author_side, state, delivery_session_id, reply_to_message_id, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );

    expect(() =>
      insert.run("h1", 0, "request", "body", "source", "binding", null, null, now),
    ).toThrow();
    expect(() =>
      insert.run("h1", -1, "request", "body", "source", "binding", null, null, now),
    ).toThrow();
    insert.run("h1", 1, "request", "body", "source", "binding", null, null, now);
    expect(() =>
      db.prepare("UPDATE handoff_messages SET seq = 2 WHERE handoff_id = 'h1' AND seq = 1").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE handoff_messages SET seq = 1 WHERE handoff_id = 'h1' AND seq = 1").run(),
    ).not.toThrow();

    expect(() =>
      insert.run("h1", 2, "request", "body", "source", "dispatching", null, null, now),
    ).toThrow();
    insert.run("h1", 2, "request", "body", "source", "dispatching", "ses-target", null, now);
    insert.run("h1", 3, "request", "body", "source", "queued", null, null, now);
    expect(() =>
      db
        .prepare(
          "UPDATE handoff_messages SET state = 'dispatching' WHERE handoff_id = 'h1' AND seq = 3",
        )
        .run(),
    ).toThrow();
    db.prepare(
      "UPDATE handoff_messages SET state = 'dispatching', delivery_session_id = 'ses-target-2' WHERE handoff_id = 'h1' AND seq = 3",
    ).run();

    insert.run("h1", 4, "reply", "body", "target", "delivered", "ses-source", 2, now);
    insert.run("h1", 5, "request", "body", "source", "queued", null, null, now);
    expect(() => insert.run("h1", 6, "reply", "body", "target", "binding", null, 5, now)).toThrow();
    insert.run("h1", 7, "reply", "body", "target", "delivered", null, null, now);
    expect(() => insert.run("h1", 8, "reply", "body", "target", "binding", null, 7, now)).toThrow();
    insert.run("h2", 1, "request", "body", "source", "delivered", null, null, now);
    const otherThreadParent = Number(
      (
        db.prepare("SELECT id FROM handoff_messages WHERE handoff_id = 'h2' AND seq = 1").get() as {
          id: number;
        }
      ).id,
    );
    expect(() =>
      insert.run("h1", 9, "reply", "body", "target", "binding", null, otherThreadParent, now),
    ).toThrow();

    insert.run("h1", 10, "request", "x".repeat(32768), "source", "binding", null, null, now);
    expect(() =>
      insert.run("h1", 11, "request", "x".repeat(32769), "source", "binding", null, null, now),
    ).toThrow();
    expect(() =>
      db
        .prepare("UPDATE handoff_messages SET body = ? WHERE handoff_id = 'h1' AND seq = 10")
        .run("x".repeat(32769)),
    ).toThrow();
    db.close();
  });

  it("creates all v22 indexes", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    const expected = [
      "events_scope_type_created",
      "handoff_messages_author_created",
      "handoff_messages_client",
      "handoff_messages_delivery_message",
      "handoff_messages_delivery_session",
      "handoff_messages_due",
      "handoff_messages_one_dispatch_per_session",
      "handoff_messages_reply_once",
      "handoff_messages_reply_to",
      "handoff_messages_thread_seq",
      "handoffs_active_thread_pair",
      "handoffs_deadline",
      "handoffs_thread_gc",
      "handoffs_thread_idle",
      "handoffs_thread_source_app",
      "handoffs_thread_target_app",
    ];
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND name IN (${expected.map(() => "?").join(", ")})
         ORDER BY name`,
      )
      .all(...expected) as Array<{ name: string }>;
    expect(rows.map((row) => row.name)).toEqual([...expected].sort());
    db.close();
  });

  it("upgrades a v21 database without rebuilding and preserves one-shot rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 21)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at, source_session_id, target_session_id)
       VALUES ('h1', 'p', 'a1', 'a1', 'in_progress', 's', 'spec', 'idem-1', ?, ?, 'ses-src', 'ses-tgt')`,
    ).run(now, now);
    expect(tableColumns(db, "handoffs")).not.toContain("mode");
    expect(db.prepare("SELECT COUNT(*) AS count FROM handoff_messages").get()).toEqual({
      count: 0,
    });

    expect(runMigrations(db)).toBe(13);
    expect(runMigrations(db)).toBe(0);

    expect(tableColumns(db, "handoffs")).toContain("mode");
    expect(db.prepare("SELECT COUNT(*) AS count FROM handoff_messages").get()).toEqual({
      count: 0,
    });
    expect(
      db
        .prepare(
          `SELECT id, state, source_session_id, target_session_id, mode, message_seq,
                  message_count, last_message_at, thread_idle_expires_at,
                  source_invoking_session_id
           FROM handoffs WHERE id = 'h1'`,
        )
        .get(),
    ).toEqual({
      id: "h1",
      state: "in_progress",
      source_session_id: "ses-src",
      target_session_id: "ses-tgt",
      mode: "one_shot",
      message_seq: 0,
      message_count: 0,
      last_message_at: null,
      thread_idle_expires_at: null,
      source_invoking_session_id: null,
    });
    db.close();
  });

  it("sets author_app_id and reply_to_message_id to null on delete", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    for (const [id, key] of [
      ["a2", "b"],
      ["a3", "c"],
      ["a4", "d"],
    ]) {
      db.prepare(
        "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES (?, 'p', ?, 'apps/x', 'AGENTS.md', ?)",
      ).run(id, key, now);
    }
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at)
       VALUES ('h1', 'p', 'a1', 'a2', 'queued', 's', 'spec', 'idem-1', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO handoff_messages
         (handoff_id, seq, kind, body, author_side, author_app_id, state, delivery_session_id,
          created_at)
       VALUES ('h1', 1, 'request', 'body', 'source', 'a3', 'dispatching', 'ses-target', ?)`,
    ).run(now);
    const parentId = Number(
      (
        db.prepare("SELECT id FROM handoff_messages WHERE handoff_id = 'h1' AND seq = 1").get() as {
          id: number;
        }
      ).id,
    );
    db.prepare(
      `INSERT INTO handoff_messages
         (handoff_id, seq, kind, body, author_side, author_app_id, state, reply_to_message_id,
          created_at)
       VALUES ('h1', 2, 'reply', 'reply', 'target', 'a4', 'delivered', ?, ?)`,
    ).run(parentId, now);

    db.prepare("DELETE FROM apps WHERE id = 'a3'").run();
    expect(db.prepare("SELECT author_app_id FROM handoff_messages WHERE seq = 1").get()).toEqual({
      author_app_id: null,
    });
    db.prepare("DELETE FROM apps WHERE id = 'a4'").run();
    expect(db.prepare("SELECT author_app_id FROM handoff_messages WHERE seq = 2").get()).toEqual({
      author_app_id: null,
    });
    db.prepare("DELETE FROM handoff_messages WHERE id = ?").run(parentId);
    expect(
      db.prepare("SELECT reply_to_message_id FROM handoff_messages WHERE seq = 2").get(),
    ).toEqual({ reply_to_message_id: null });
    db.close();
  });

  it("keeps the active-pair index inert for distinct fresh targets", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    insertProjectAndApp(db);
    const insert = db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          source_session_id, target_session_id, mode, created_at, updated_at)
       VALUES (?, 'p', 'a1', 'a1', 'in_progress', 's', 'spec', ?, 'ses-src', ?, 'thread', ?, ?)`,
    );
    insert.run("h1", "idem-1", "ses-tgt-1", now, now);
    insert.run("h2", "idem-2", "ses-tgt-2", now, now);
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM handoffs WHERE mode = 'thread'").get(),
    ).toEqual({ count: 2 });

    const index = indexDetails(db, "handoffs").find(
      (row) => row.name === "handoffs_active_thread_pair",
    );
    expect(index).toMatchObject({ name: "handoffs_active_thread_pair", unique: 1, partial: 1 });
    db.close();
  });
});

describe("migration v23 agent process status", () => {
  it("adds the process columns, history table, indexes, and CHECKs", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    const instanceColumns = tableColumns(db, "instances");
    for (const column of [
      "process_attempt_id",
      "process_phase",
      "process_started_at",
      "process_error_code",
      "process_error_message",
      "process_error_at",
      "process_updated_at",
    ]) {
      expect(instanceColumns).toContain(column);
    }

    expect(tableColumns(db, "agent_run_events")).toEqual([
      "id",
      "app_id",
      "attempt_id",
      "seq",
      "state",
      "phase",
      "source",
      "reason",
      "error_code",
      "message",
      "created_at",
    ]);

    const indexes = indexDetails(db, "agent_run_events");
    expect(indexes.map((row) => [row.name, row.unique, row.partial])).toEqual([
      ["agent_run_events_app_id", 0, 0],
      ["agent_run_events_attempt_seq", 1, 0],
      ["agent_run_events_created", 0, 0],
    ]);
    expect(indexColumns(db, "agent_run_events_attempt_seq")).toEqual([
      "app_id",
      "attempt_id",
      "seq",
    ]);
    expect(indexColumns(db, "agent_run_events_app_id")).toEqual(["app_id", "id"]);
    expect(indexColumns(db, "agent_run_events_created")).toEqual(["created_at"]);
    const appIdIndex = (
      db.prepare("PRAGMA index_xinfo(agent_run_events_app_id)").all() as Array<{
        name: string | null;
        desc: number;
      }>
    ).filter((row) => row.name !== null);
    expect(appIdIndex.map((row) => [row.name, row.desc])).toEqual([
      ["app_id", 0],
      ["id", 1],
    ]);

    insertProjectAndApp(db);
    const insert = db.prepare(
      `INSERT INTO agent_run_events
         (app_id, attempt_id, seq, state, phase, source, reason, error_code, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const first = insert.run(
      "a1",
      "att-1",
      1,
      "starting",
      "requested",
      "system",
      null,
      null,
      null,
      now,
    );
    const id = Number(first.lastInsertRowid);

    expect(() =>
      insert.run("a1", "", 2, "starting", "requested", "system", null, null, null, now),
    ).toThrow();
    expect(() =>
      insert.run(
        "a1",
        "x".repeat(129),
        2,
        "starting",
        "requested",
        "system",
        null,
        null,
        null,
        now,
      ),
    ).toThrow();
    expect(() =>
      insert.run("a1", "att-2", 0, "starting", "requested", "system", null, null, null, now),
    ).toThrow();
    expect(() =>
      insert.run("a1", "att-2", 1, "failed", "failed", "system", null, null, null, now),
    ).toThrow();
    expect(() =>
      insert.run("a1", "att-2", 1, "starting", "bogus", "system", null, null, null, now),
    ).toThrow();
    expect(() =>
      insert.run("a1", "att-2", 1, "starting", "requested", "bogus", null, null, null, now),
    ).toThrow();
    expect(() =>
      insert.run(
        "a1",
        "att-2",
        1,
        "starting",
        "requested",
        "system",
        "x".repeat(201),
        null,
        null,
        now,
      ),
    ).toThrow();
    expect(() =>
      insert.run(
        "a1",
        "att-2",
        1,
        "starting",
        "requested",
        "system",
        null,
        "x".repeat(201),
        null,
        now,
      ),
    ).toThrow();
    expect(() =>
      insert.run(
        "a1",
        "att-2",
        1,
        "starting",
        "requested",
        "system",
        null,
        null,
        "x".repeat(2001),
        now,
      ),
    ).toThrow();
    insert.run(
      "a1",
      "att-2",
      1,
      "running",
      "ready",
      "operator",
      "x".repeat(200),
      "x".repeat(200),
      "x".repeat(2000),
      now,
    );
    expect(() =>
      insert.run("a1", "att-2", 1, "starting", "requested", "system", null, null, null, now),
    ).toThrow();

    for (const phase of [
      "requested",
      "preparing",
      "creating",
      "waiting_ready",
      "ready",
      "stopping",
      "stopped",
      "failed",
      "interrupted",
    ]) {
      db.prepare("UPDATE agent_run_events SET phase = ? WHERE id = ?").run(phase, id);
    }
    for (const state of ["starting", "running", "stopped", "error"]) {
      db.prepare("UPDATE agent_run_events SET state = ? WHERE id = ?").run(state, id);
    }
    for (const source of ["operator", "runtime", "reconciler", "system"]) {
      db.prepare("UPDATE agent_run_events SET source = ? WHERE id = ?").run(source, id);
    }
    expect(() =>
      db.prepare("UPDATE agent_run_events SET phase = 'bogus' WHERE id = ?").run(id),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE agent_run_events SET state = 'failed' WHERE id = ?").run(id),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE agent_run_events SET source = 'bogus' WHERE id = ?").run(id),
    ).toThrow();

    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_run_events").get()).toEqual({
      count: 0,
    });
    db.close();
  });

  it("upgrades a populated v22 database and backfills every coarse state", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 22)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    const appStates: Array<[string, string]> = [
      ["a1", "running"],
      ["a2", "starting"],
      ["a3", "stopped"],
      ["a4", "error"],
      ["a5", "failed"],
    ];
    for (const [appId] of appStates.slice(1)) {
      db.prepare(
        "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES (?, 'p', ?, 'apps/x', 'AGENTS.md', ?)",
      ).run(appId, appId, now);
    }
    for (const [appId, state] of appStates) {
      db.prepare(
        `INSERT INTO instances (id, app_id, endpoint, state, runtime_state, started_at, updated_at)
         VALUES (?, ?, 'http://127.0.0.1:4100', ?, NULL, ?, ?)`,
      ).run(`i-${appId}`, appId, state, now, `${now}-${appId}`);
    }
    expect(tableColumns(db, "instances")).not.toContain("process_phase");

    expect(runMigrations(db)).toBe(12);
    expect(runMigrations(db)).toBe(0);

    const rows = db
      .prepare(
        `SELECT app_id AS appId, state, runtime_state AS runtimeState, endpoint,
                process_phase AS phase, process_updated_at AS updatedAt,
                process_attempt_id AS attemptId, process_started_at AS startedAt,
                process_error_code AS errorCode, process_error_message AS errorMessage,
                process_error_at AS errorAt
         FROM instances ORDER BY app_id`,
      )
      .all() as Array<{
      appId: string;
      state: string;
      runtimeState: string | null;
      endpoint: string;
      phase: string | null;
      updatedAt: string;
      attemptId: string | null;
      startedAt: string | null;
      errorCode: string | null;
      errorMessage: string | null;
      errorAt: string | null;
    }>;

    expect(
      rows.map((row) => [row.appId, row.state, row.runtimeState, row.phase, row.updatedAt]),
    ).toEqual([
      ["a1", "running", null, "ready", `${now}-a1`],
      ["a2", "starting", null, "requested", `${now}-a2`],
      ["a3", "stopped", null, "stopped", `${now}-a3`],
      ["a4", "error", null, "failed", `${now}-a4`],
      ["a5", "failed", null, "failed", `${now}-a5`],
    ]);
    for (const row of rows) {
      expect(row.endpoint).toBe("http://127.0.0.1:4100");
      expect(row.attemptId).toBeNull();
      expect(row.startedAt).toBeNull();
      expect(row.errorCode).toBeNull();
      expect(row.errorMessage).toBeNull();
      expect(row.errorAt).toBeNull();
    }
    db.close();
  });
});

describe("migration v26 telegram notification outbox", () => {
  type OutboxInsert = {
    id?: string;
    groupId?: string;
    chunkIndex?: number;
    chunkCount?: number;
    dedupeKey?: string;
    kind?: string;
    format?: string;
    scope?: string;
    projectId?: string | null;
    appKey?: string | null;
    appId?: string | null;
    sessionId?: string | null;
    payloadJson?: string;
    state?: string;
    nextAttemptAt?: string;
    createdAt?: string;
    updatedAt?: string;
  };

  function insertOutbox(db: ReturnType<typeof openDatabase>, row: OutboxInsert = {}): void {
    db.prepare(
      `INSERT INTO notification_outbox (
         id, group_id, chunk_index, chunk_count, dedupe_key, kind, format, scope,
         project_id, app_key, app_id, session_id, payload_json, state, attempts,
         next_attempt_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      row.id ?? "o1",
      row.groupId ?? "g1",
      row.chunkIndex ?? 0,
      row.chunkCount ?? 1,
      row.dedupeKey ?? "d1",
      row.kind ?? "turn_completed",
      row.format ?? "rich",
      row.scope ?? "app",
      row.projectId === undefined ? "p" : row.projectId,
      row.appKey === undefined ? "a" : row.appKey,
      row.appId === undefined ? "a1" : row.appId,
      row.sessionId === undefined ? "ses_1" : row.sessionId,
      row.payloadJson ?? '{"text":"hi"}',
      row.state ?? "pending",
      row.nextAttemptAt ?? now,
      row.createdAt ?? now,
      row.updatedAt ?? now,
    );
  }

  it("upgrades a populated v25 database with tables, checks, indexes, and cascades", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 25)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(() => db.prepare("SELECT 1 FROM notification_outbox").get()).toThrow();

    expect(runMigrations(db)).toBe(9);
    expect(runMigrations(db)).toBe(0);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' " +
            "AND name IN ('notification_outbox','notification_watermarks','notification_meta'," +
            "'notification_channel_state') ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(tables).toEqual([
      "notification_channel_state",
      "notification_meta",
      "notification_outbox",
      "notification_watermarks",
    ]);

    expect(tableColumns(db, "notification_outbox")).toEqual([
      "id",
      "group_id",
      "chunk_index",
      "chunk_count",
      "dedupe_key",
      "kind",
      "format",
      "scope",
      "project_id",
      "app_key",
      "app_id",
      "session_id",
      "payload_json",
      "state",
      "attempts",
      "next_attempt_at",
      "error_code",
      "last_error",
      "created_at",
      "updated_at",
      "sent_at",
    ]);
    expect(tableColumns(db, "notification_watermarks")).toEqual([
      "app_id",
      "session_id",
      "last_notified_message_id",
      "initialized_at",
      "updated_at",
    ]);
    expect(tableColumns(db, "notification_meta")).toEqual(["key", "value", "updated_at"]);
    expect(tableColumns(db, "notification_channel_state")).toEqual([
      "channel",
      "state",
      "last_error",
      "updated_at",
    ]);

    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notification_outbox' " +
            "AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(indexes).toEqual([
      "notification_outbox_app",
      "notification_outbox_due",
      "notification_outbox_group_chunk",
      "notification_outbox_session",
    ]);

    insertOutbox(db);
    expect(() => insertOutbox(db, { id: "o2", dedupeKey: "d2" })).toThrow();
    const constraint = { id: "o2", groupId: "g2", dedupeKey: "d2" };
    expect(() => insertOutbox(db, { ...constraint, state: "failed" })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, kind: "failed" })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, format: "markdown" })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, scope: "team" })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, chunkIndex: -1 })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, chunkCount: 0 })).toThrow();
    expect(() => insertOutbox(db, { ...constraint, payloadJson: "{not json}" })).toThrow();
    expect(() =>
      insertOutbox(db, {
        ...constraint,
        payloadJson: JSON.stringify({ text: "x".repeat(1048576) }),
      }),
    ).toThrow();

    db.prepare(
      "INSERT INTO notification_watermarks (app_id, session_id, initialized_at, updated_at) VALUES ('a1','ses_1',?,?)",
    ).run(now, now);
    insertOutbox(db, { id: "o3", groupId: "g3", dedupeKey: "d3" });

    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 0,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM notification_watermarks").get()).toEqual({
      count: 0,
    });

    insertOutbox(db, {
      id: "o4",
      groupId: "g4",
      dedupeKey: "d4",
      scope: "project",
      appId: null,
      appKey: null,
      sessionId: null,
    });
    db.prepare("DELETE FROM projects WHERE id = 'p'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM notification_outbox").get()).toEqual({
      count: 0,
    });
    db.close();
  });
});

describe("migration v27 idle agent maintenance", () => {
  const created = "2026-10-20T00:00:00.000Z";
  const startedAt = "2026-10-22T00:00:00.000Z";
  const sessionActivity = "2026-10-23T00:00:00.000Z";
  const busyObservation = "2026-10-24T00:00:00.000Z";
  const handoffActivity = "2026-10-26T00:00:00.000Z";

  function applyThroughV26(db: ReturnType<typeof openDatabase>): void {
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 26)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
  }

  it("backfills the clock from the greatest real signal including handoff activity", () => {
    const db = openDatabase(":memory:");
    applyThroughV26(db);
    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main','/tmp',?,?)",
    ).run(created, created);
    const insertApp = db.prepare(
      "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES (?, 'p', ?, 'apps/x', 'AGENTS.md', ?)",
    );
    insertApp.run("a1", "a1", created);
    insertApp.run("a2", "a2", created);
    db.prepare(
      "INSERT INTO instances (id, app_id, state, started_at, updated_at) VALUES ('i1', 'a1', 'running', ?, ?)",
    ).run(startedAt, startedAt);
    db.prepare(
      `INSERT INTO session_state
         (app_id, session_id, has_messages, last_activity_at, created_at, updated_at)
       VALUES ('a1', 'ses_1', 1, ?, ?, ?)`,
    ).run(sessionActivity, created, sessionActivity);
    db.prepare(
      `INSERT INTO session_resume
         (app_id, session_id, observed_status, observed_at, last_busy_seen_at, created_at, updated_at)
       VALUES ('a1', 'ses_1', 'busy', ?, ?, ?, ?)`,
    ).run(busyObservation, busyObservation, busyObservation, busyObservation);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          last_message_at, created_at, updated_at)
       VALUES ('h1', 'p', 'a1', 'a2', 'completed', 's', 'spec', 'idem-1', ?, ?, ?)`,
    ).run(handoffActivity, created, handoffActivity);

    expect(runMigrations(db)).toBe(8);

    const rows = db
      .prepare("SELECT id, last_agent_activity_at AS lastAgentActivityAt FROM apps ORDER BY id")
      .all() as Array<{ id: string; lastAgentActivityAt: string | null }>;
    expect(rows).toEqual([
      { id: "a1", lastAgentActivityAt: handoffActivity },
      { id: "a2", lastAgentActivityAt: handoffActivity },
    ]);
    db.close();
  });

  it("enforces the canonical shape, adds the handoff index, and leaves the launch hash nullable", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    insertProjectAndApp(db);

    expect(() =>
      db
        .prepare("UPDATE apps SET last_agent_activity_at = '2026-10-21 00:00:00' WHERE id = 'a1'")
        .run(),
    ).toThrow();
    expect(() =>
      db
        .prepare("UPDATE apps SET last_agent_activity_at = '2026-10-21T00:00:00Z' WHERE id = 'a1'")
        .run(),
    ).toThrow();
    expect(() =>
      db
        .prepare("UPDATE apps SET last_agent_activity_at = ? WHERE id = 'a1'")
        .run("2026-10-21T00:00:00.000Z"),
    ).not.toThrow();

    expect(
      indexDetails(db, "handoffs").find((row) => row.name === "handoffs_from_app_state"),
    ).toMatchObject({ name: "handoffs_from_app_state", unique: 0, partial: 0 });
    expect(indexColumns(db, "handoffs_from_app_state")).toEqual(["from_app_id", "state"]);

    db.prepare(
      "INSERT INTO instances (id, app_id, state, updated_at) VALUES ('i1', 'a1', 'stopped', ?)",
    ).run(now);
    expect(
      db.prepare("SELECT applied_launch_hash FROM instances WHERE app_id = 'a1'").get(),
    ).toEqual({ applied_launch_hash: null });

    const migration = MIGRATIONS.find((candidate) => candidate.version === 27);
    expect(migration).toMatchObject({
      name: "idle-agent-maintenance",
      backwardCompatible: true,
      requiresExclusive: true,
      estimatedMs: 500,
    });
    db.close();
  });
});

describe("migration v28 cross-project handoff grants", () => {
  it("adds the grant table, indexes, target columns, backfill, and cascades", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 27)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO handoffs
         (id, project_id, from_app_id, to_app_id, state, summary, spec, idempotency_key,
          created_at, updated_at)
       VALUES ('h1', 'p', 'a1', 'a1', 'queued', 's', 'spec', 'idem-1', ?, ?)`,
    ).run(now, now);
    expect(() => db.prepare("SELECT 1 FROM handoff_grants").get()).toThrow();

    expect(runMigrations(db)).toBe(7);
    expect(runMigrations(db)).toBe(0);

    expect(MIGRATIONS.find((migration) => migration.version === 28)?.backwardCompatible).toBe(true);

    expect(tableColumns(db, "handoff_grants")).toEqual([
      "id",
      "project_id",
      "from_app_key",
      "target_project_id",
      "to_app_key",
      "dispatch_mode",
      "reply_mode",
      "created_at",
      "created_by",
      "updated_at",
      "updated_by",
    ]);
    const grantsSql = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'handoff_grants'")
        .get() as { sql: string }
    ).sql;
    expect(grantsSql).toContain("UNIQUE (project_id, from_app_key, target_project_id, to_app_key)");
    expect(grantsSql).toContain("CHECK (project_id <> target_project_id)");
    expect(grantsSql).toContain("dispatch_mode IN ('auto','approve')");
    expect(grantsSql).toContain("reply_mode IN ('auto','approve')");

    const foreignKeys = db.prepare("PRAGMA foreign_key_list(handoff_grants)").all() as Array<{
      table: string;
      from: string;
      on_delete: string;
    }>;
    expect(foreignKeys).toHaveLength(2);
    for (const foreignKey of foreignKeys) {
      expect(foreignKey.table).toBe("projects");
      expect(foreignKey.on_delete).toBe("CASCADE");
    }
    expect(foreignKeys.map((foreignKey) => foreignKey.from).sort()).toEqual([
      "project_id",
      "target_project_id",
    ]);

    const grantIndexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'handoff_grants' " +
            "AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(grantIndexes).toEqual(["handoff_grants_target"]);
    expect(grantIndexes).not.toContain("handoff_grants_source");
    expect(indexColumns(db, "handoff_grants_target")).toEqual(["target_project_id", "to_app_key"]);

    const handoffColumns = db.prepare("PRAGMA table_info(handoffs)").all() as Array<{
      name: string;
      notnull: number;
    }>;
    const targetColumn = handoffColumns.find((column) => column.name === "target_project_id");
    const grantColumn = handoffColumns.find((column) => column.name === "grant_id");
    expect(targetColumn).toMatchObject({ notnull: 0 });
    expect(grantColumn).toMatchObject({ notnull: 0 });
    expect(
      db.prepare("SELECT target_project_id, grant_id FROM handoffs WHERE id = 'h1'").get(),
    ).toEqual({ target_project_id: "p", grant_id: null });

    const targetIndex = indexDetails(db, "handoffs").find(
      (row) => row.name === "handoffs_target_project",
    );
    expect(targetIndex).toMatchObject({ name: "handoffs_target_project", unique: 0 });
    expect(indexColumns(db, "handoffs_target_project")).toEqual(["target_project_id", "state"]);

    const insertGrant = db.prepare(
      `INSERT INTO handoff_grants
         (project_id, from_app_key, target_project_id, to_app_key, dispatch_mode, reply_mode,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    expect(() => insertGrant.run("p", "*", "p", "*", "auto", "auto", now, now)).toThrow();

    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p2','P2','main','/tmp/p2',?,?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p3','P3','main','/tmp/p3',?,?)",
    ).run(now, now);
    insertGrant.run("p", "*", "p2", "*", "auto", "approve", now, now);
    insertGrant.run("p2", "a", "p3", "b", "approve", "auto", now, now);
    expect(
      db
        .prepare(
          "SELECT project_id, from_app_key, target_project_id, to_app_key, dispatch_mode, reply_mode " +
            "FROM handoff_grants ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        project_id: "p",
        from_app_key: "*",
        target_project_id: "p2",
        to_app_key: "*",
        dispatch_mode: "auto",
        reply_mode: "approve",
      },
      {
        project_id: "p2",
        from_app_key: "a",
        target_project_id: "p3",
        to_app_key: "b",
        dispatch_mode: "approve",
        reply_mode: "auto",
      },
    ]);

    db.prepare("DELETE FROM projects WHERE id = 'p2'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM handoff_grants").get()).toEqual({ count: 0 });
    db.close();
  });
});

describe("migration v30 agent-file-delivery", () => {
  it("adds kind and tool columns with defaults, CHECKs, and v29-style flags", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    insertProjectAndApp(db);

    db.prepare(
      `INSERT INTO agent_media
         (id, app_id, original_name, stored_name, rel_path, mime, size, state, created_at, updated_at)
       VALUES ('amed_a', 'a1', 'a.png', 'a.png', 'agent-media/a.png', 'image/png', 1, 'staged', ?, ?)`,
    ).run(now, now);
    expect(db.prepare("SELECT kind, tool FROM agent_media WHERE id = 'amed_a'").get()).toEqual({
      kind: "image",
      tool: "show_image",
    });

    for (const kind of ["image", "video", "pdf", "file"]) {
      db.prepare("UPDATE agent_media SET kind = ? WHERE id = 'amed_a'").run(kind);
    }
    expect(() =>
      db.prepare("UPDATE agent_media SET kind = 'audio' WHERE id = 'amed_a'").run(),
    ).toThrow();
    for (const tool of ["show_image", "send_file"]) {
      db.prepare("UPDATE agent_media SET tool = ? WHERE id = 'amed_a'").run(tool);
    }
    expect(() =>
      db.prepare("UPDATE agent_media SET tool = 'send_image' WHERE id = 'amed_a'").run(),
    ).toThrow();

    expect(MIGRATIONS.find((migration) => migration.version === 30)).toMatchObject({
      name: "agent-file-delivery",
      backwardCompatible: true,
      requiresExclusive: false,
    });
    db.close();
  });

  it("backfills a populated v29 database and the shared column projection round-trips", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 29)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(tableColumns(db, "agent_media")).not.toContain("kind");
    db.prepare(
      `INSERT INTO agent_media
         (id, app_id, original_name, stored_name, rel_path, mime, size, state, created_at, updated_at)
       VALUES ('amed_old', 'a1', 'old.png', 'old.png', 'agent-media/old.png', 'image/png', 5, 'staged', ?, ?)`,
    ).run(now, now);

    expect(runMigrations(db)).toBe(5);

    expect(db.prepare("SELECT kind, tool FROM agent_media WHERE id = 'amed_old'").get()).toEqual({
      kind: "image",
      tool: "show_image",
    });
    const row = readAgentMedia(db, "a1", "amed_old");
    expect(row).toMatchObject({
      kind: "image",
      tool: "show_image",
      relPath: "agent-media/old.png",
    });
    db.close();
  });
});

describe("migration v32 host-memory notification kind", () => {
  it("rebuilds the outbox preserving rows and indexes, then allows host_memory rows", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 31)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    db.prepare(
      `INSERT INTO notification_outbox (
         id, group_id, chunk_index, chunk_count, dedupe_key, kind, format, scope,
         project_id, app_key, app_id, session_id, payload_json, state, attempts,
         next_attempt_at, created_at, updated_at, sent_at
       ) VALUES ('old1','g1',0,1,'old:0','turn_completed','rich','app','p','a','a1','ses_1',
         '{"text":"hi"}','sent',0,?,?,?,?)`,
    ).run(now, now, now, now);

    expect(runMigrations(db)).toBe(3);
    expect(runMigrations(db)).toBe(0);

    const old = db
      .prepare(
        "SELECT kind, state, payload_json, sent_at FROM notification_outbox WHERE id = 'old1'",
      )
      .get();
    expect(old).toEqual({
      kind: "turn_completed",
      state: "sent",
      payload_json: '{"text":"hi"}',
      sent_at: now,
    });
    db.prepare(
      `INSERT INTO notification_outbox (
         id, group_id, chunk_index, chunk_count, dedupe_key, kind, format, scope,
         payload_json, state, attempts, next_attempt_at, created_at, updated_at
       ) VALUES ('new1','g2',0,1,'host:0','host_memory','rich','global','{"text":"low"}',
         'pending',0,?,?,?)`,
    ).run(now, now, now);
    expect(() =>
      db
        .prepare(
          `INSERT INTO notification_outbox (
           id, group_id, chunk_index, chunk_count, dedupe_key, kind, format, scope,
           payload_json, state, attempts, next_attempt_at, created_at, updated_at
         ) VALUES ('bad1','g3',0,1,'bad:0','unknown_kind','rich','global','{"text":"x"}',
           'pending',0,?,?,?)`,
        )
        .run(now, now, now),
    ).toThrow();

    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notification_outbox' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(indexes).toEqual([
      "notification_outbox_app",
      "notification_outbox_due",
      "notification_outbox_group_chunk",
      "notification_outbox_session",
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    db.prepare("DELETE FROM apps WHERE id = 'a1'").run();
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM notification_outbox WHERE id = 'old1'").get(),
    ).toEqual({ count: 0 });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM notification_outbox WHERE id = 'new1'").get(),
    ).toEqual({ count: 1 });
    db.close();
  });
});

describe("migration v34 local opencode instances", () => {
  const validHash = "a".repeat(64);

  function insertToken(
    db: ReturnType<typeof openDatabase>,
    id = "tok_1",
    name = "laptop",
    tokenHash = validHash,
  ): void {
    db.prepare(
      `INSERT INTO local_plugin_tokens (id, name, token_hash, created_at, revoked_at, last_used_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    ).run(id, name, tokenHash, now);
  }

  function insertTarget(
    db: ReturnType<typeof openDatabase>,
    id = "lt_1",
    tokenId = "tok_1",
    instanceKey = "instance-1",
  ): void {
    db.prepare(
      `INSERT INTO local_targets (
         id, token_id, instance_key, harness, harness_version, plugin_version, label,
         project_id, project_name, directory, worktree, capabilities_json,
         connected_at, last_seen_at, disconnected_at, created_at, updated_at
       ) VALUES (?, ?, ?, 'opencode', '1.19.3', '0.1.0', 'repo', 'prj_1', 'repo',
         '/home/operator/repo', '/home/operator/repo', '{"sessions.list":true}',
         ?, ?, NULL, ?, ?)`,
    ).run(id, tokenId, instanceKey, now, now, now, now);
  }

  function insertDraft(
    db: ReturnType<typeof openDatabase>,
    targetId = "lt_1",
    sessionId = "ses_1",
    text = "draft",
  ): void {
    db.prepare(
      "INSERT INTO local_drafts (target_id, session_id, text, updated_at) VALUES (?, ?, ?, ?)",
    ).run(targetId, sessionId, text, now);
  }

  it("applies fresh with the canonical tables, indexes, and checks", () => {
    const db = openDatabase(":memory:");
    expect(runMigrations(db)).toBe(34);
    expect(runMigrations(db)).toBe(0);

    expect(MIGRATIONS.find((migration) => migration.version === 34)).toMatchObject({
      name: "local-opencode-instances",
      backwardCompatible: true,
      requiresExclusive: false,
      estimatedMs: 100,
    });
    expect(tableColumns(db, "local_plugin_tokens")).toEqual([
      "id",
      "name",
      "token_hash",
      "created_at",
      "revoked_at",
      "last_used_at",
    ]);
    expect(tableColumns(db, "local_targets")).toEqual([
      "id",
      "token_id",
      "instance_key",
      "harness",
      "harness_version",
      "plugin_version",
      "label",
      "project_id",
      "project_name",
      "directory",
      "worktree",
      "capabilities_json",
      "online",
      "connected_at",
      "last_seen_at",
      "disconnected_at",
      "created_at",
      "updated_at",
    ]);
    expect(tableColumns(db, "local_drafts")).toEqual([
      "target_id",
      "session_id",
      "text",
      "updated_at",
    ]);

    const summaries = (
      table: string,
    ): Array<{
      name: string;
      unique: number;
      partial: number;
    }> => indexDetails(db, table).map(({ name, unique, partial }) => ({ name, unique, partial }));
    expect(summaries("local_plugin_tokens")).toEqual([
      { name: "local_plugin_tokens_active_name", unique: 1, partial: 1 },
    ]);
    expect(indexColumns(db, "local_plugin_tokens_active_name")).toEqual(["name"]);
    expect(summaries("local_targets")).toEqual([
      { name: "local_targets_online", unique: 0, partial: 0 },
      { name: "local_targets_token_online", unique: 0, partial: 0 },
    ]);
    expect(indexColumns(db, "local_targets_token_online")).toEqual(["token_id", "online"]);

    insertToken(db);
    expect(() => insertToken(db, "tok_empty", "")).toThrow();
    expect(() => insertToken(db, "tok_long", "x".repeat(129))).toThrow();
    expect(() => insertToken(db, "tok_short", "laptop-2", "abc")).toThrow();
    expect(() => insertToken(db, "tok_upper", "laptop-3", "A".repeat(64))).toThrow();
    expect(() => insertToken(db, "tok_dup", "laptop")).toThrow();
    db.prepare("UPDATE local_plugin_tokens SET revoked_at = ? WHERE id = 'tok_1'").run(now);
    expect(() => insertToken(db, "tok_reused", "laptop", "b".repeat(64))).not.toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO local_plugin_tokens (id, name, token_hash, created_at, revoked_at, last_used_at)
           VALUES ('tok_bad_ts', 'ts', ?, '2026-10-21 00:00:00', NULL, NULL)`,
        )
        .run("c".repeat(64)),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO local_plugin_tokens (id, name, token_hash, created_at, revoked_at, last_used_at)
           VALUES ('tok_bad_used', 'used', ?, ?, NULL, 'not-a-time')`,
        )
        .run("d".repeat(64), now),
    ).toThrow();

    insertTarget(db);
    const target = db
      .prepare(
        `SELECT online, harness, harness_version, plugin_version, capabilities_json
         FROM local_targets WHERE id = 'lt_1'`,
      )
      .get() as {
      online: number;
      harness: string;
      harness_version: string;
      plugin_version: string;
      capabilities_json: string;
    };
    expect(target).toEqual({
      online: 0,
      harness: "opencode",
      harness_version: "1.19.3",
      plugin_version: "0.1.0",
      capabilities_json: '{"sessions.list":true}',
    });
    expect(() =>
      db.prepare("UPDATE local_targets SET online = 2 WHERE id = 'lt_1'").run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO local_targets (
             id, token_id, instance_key, harness, harness_version, plugin_version, label,
             capabilities_json, created_at, updated_at
           ) VALUES ('lt_bad_json', 'tok_reused', 'k', 'opencode', '1.19.3', '0.1.0', 'r',
             'not-json', ?, ?)`,
        )
        .run(now, now),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO local_targets (
             id, token_id, instance_key, harness, harness_version, plugin_version, label,
             capabilities_json, created_at, updated_at
           ) VALUES ('lt_long', 'tok_reused', 'k2', 'opencode', '1.19.3', '0.1.0', ?,
             '{}', ?, ?)`,
        )
        .run("x".repeat(257), now, now),
    ).toThrow();
    expect(() => insertTarget(db, "lt_dup", "tok_1", "instance-1")).toThrow();
    expect(() => insertTarget(db, "lt_bad_fk", "missing-token", "instance-2")).toThrow();

    insertDraft(db);
    insertDraft(db, "lt_1", "ses_2", "x".repeat(32_768));
    expect(() => insertDraft(db, "lt_1", "ses_big", "x".repeat(32_769))).toThrow();
    expect(() => insertDraft(db, "lt_1", "ses_1", "duplicate")).toThrow();
    expect(() => insertDraft(db, "lt_1", "")).toThrow();
    expect(() => insertDraft(db, "missing-target")).toThrow();

    db.prepare("DELETE FROM local_targets WHERE id = 'lt_1'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_drafts").get()).toEqual({ count: 0 });

    insertTarget(db, "lt_2", "tok_reused", "instance-2");
    insertDraft(db, "lt_2", "ses_3", "draft");
    db.prepare("DELETE FROM local_plugin_tokens WHERE id = 'tok_reused'").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_targets").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_drafts").get()).toEqual({ count: 0 });
    db.close();
  });

  it("upgrades a v33 database to v34 and preserves existing data", () => {
    const db = openDatabase(":memory:");
    db.exec(
      "CREATE TABLE schema_migrations (" +
        "version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    const record = db.prepare(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
    );
    for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= 33)) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, migrationChecksum(migration.sql), now);
    }
    insertProjectAndApp(db);
    expect(() => db.prepare("SELECT 1 FROM local_plugin_tokens").get()).toThrow();

    expect(runMigrations(db)).toBe(1);
    expect(runMigrations(db)).toBe(0);
    const max = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
      version: number;
    };
    expect(max.version).toBe(34);
    expect(db.prepare("SELECT id FROM apps WHERE id = 'a1'").get()).toEqual({ id: "a1" });
    expect(tableColumns(db, "local_plugin_tokens")).toContain("token_hash");
    expect(tableColumns(db, "local_targets")).toContain("capabilities_json");
    expect(tableColumns(db, "local_drafts")).toContain("text");
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.close();
  });
});
