import { describe, expect, it } from "vitest";
import {
  createPluginToken,
  hashPluginToken,
  listPluginTokens,
  MAX_PLUGIN_TOKEN_NAME_LENGTH,
  PluginTokenError,
  revokePluginToken,
  verifyPluginToken,
} from "../src/local/tokens.js";
import { openDatabase, runMigrations } from "../src/store/index.js";

const now = "2026-12-27T00:00:00.000Z";

function migratedDb(): ReturnType<typeof openDatabase> {
  const db = openDatabase(":memory:");
  runMigrations(db);
  return db;
}

function insertTarget(db: ReturnType<typeof openDatabase>, id: string, tokenId: string): void {
  db.prepare(
    `INSERT INTO local_targets (
       id, token_id, instance_key, harness, harness_version, plugin_version, label,
       capabilities_json, created_at, updated_at
     ) VALUES (?, ?, ?, 'opencode', '1.19.3', '0.1.0', 'repo', '{}', ?, ?)`,
  ).run(id, tokenId, `instance-${id}`, now, now);
}

function insertDraft(
  db: ReturnType<typeof openDatabase>,
  targetId: string,
  sessionId: string,
): void {
  db.prepare(
    "INSERT INTO local_drafts (target_id, session_id, text, updated_at) VALUES (?, ?, 'draft', ?)",
  ).run(targetId, sessionId, now);
}

describe("plugin tokens", () => {
  it("hashes tokens as lowercase SHA-256 hex", () => {
    const hash = hashPluginToken("secret-token");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashPluginToken("secret-token"));
    expect(hash).not.toBe(hashPluginToken("other-token"));
  });

  it("creates a named token returning plaintext once and storing only its hash", () => {
    const db = migratedDb();
    const created = createPluginToken(db, "laptop");
    expect(created.name).toBe("laptop");
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const row = db
      .prepare(
        "SELECT id, name, token_hash, created_at, revoked_at, last_used_at FROM local_plugin_tokens WHERE id = ?",
      )
      .get(created.id) as {
      id: string;
      name: string;
      token_hash: string;
      created_at: string;
      revoked_at: string | null;
      last_used_at: string | null;
    };
    expect(row.name).toBe("laptop");
    expect(row.token_hash).toBe(hashPluginToken(created.token));
    expect(row.token_hash).not.toBe(created.token);
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(row.revoked_at).toBeNull();
    expect(row.last_used_at).toBeNull();
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(created.token);
    expect(verifyPluginToken(db, created.token)).toEqual({ id: created.id, name: "laptop" });
    expect(verifyPluginToken(db, "wrong-token")).toBeUndefined();
    expect(verifyPluginToken(db, "")).toBeUndefined();
    db.close();
  });

  it("lists metadata only and rejects duplicate active names", () => {
    const db = migratedDb();
    const first = createPluginToken(db, "machine-a");
    const second = createPluginToken(db, "machine-b");
    db.prepare("UPDATE local_plugin_tokens SET last_used_at = ? WHERE id = ?").run(now, second.id);

    const listed = listPluginTokens(db);
    expect(listed.map((token) => token.name).sort()).toEqual(["machine-a", "machine-b"]);
    const listedFirst = listed.find((token) => token.name === "machine-a");
    const listedSecond = listed.find((token) => token.name === "machine-b");
    expect(listedFirst).toEqual({
      id: first.id,
      name: "machine-a",
      createdAt: expect.any(String),
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(listedSecond?.lastUsedAt).toBe(now);
    expect(Object.keys(listedFirst ?? {}).sort()).toEqual([
      "createdAt",
      "id",
      "lastUsedAt",
      "name",
      "revokedAt",
    ]);
    const listedText = JSON.stringify(listed);
    expect(listedText).not.toContain(first.token);
    expect(listedText).not.toContain(second.token);
    expect(listedText).not.toContain(hashPluginToken(first.token));

    expect(() => createPluginToken(db, "machine-a")).toThrowError(PluginTokenError);
    try {
      createPluginToken(db, "machine-a");
    } catch (error) {
      expect(error).toMatchObject({ code: "duplicate_name" });
      expect((error as Error).message).toContain("machine-a");
    }
    expect(listPluginTokens(db)).toHaveLength(2);

    expect(() => createPluginToken(db, "")).toThrowError(PluginTokenError);
    expect(() => createPluginToken(db, "x".repeat(MAX_PLUGIN_TOKEN_NAME_LENGTH + 1))).toThrowError(
      PluginTokenError,
    );
    expect(() => createPluginToken(db, "x".repeat(MAX_PLUGIN_TOKEN_NAME_LENGTH))).not.toThrow();
    db.close();
  });

  it("revokes idempotently by name or id and cascades targets and drafts", () => {
    const db = migratedDb();
    const created = createPluginToken(db, "laptop");
    insertTarget(db, "lt_1", created.id);
    insertTarget(db, "lt_2", created.id);
    insertDraft(db, "lt_1", "ses_1");
    insertDraft(db, "lt_2", "ses_2");
    const other = createPluginToken(db, "desktop");
    insertTarget(db, "lt_other", other.id);
    insertDraft(db, "lt_other", "ses_other");

    const revoked = revokePluginToken(db, "laptop");
    expect(revoked).toMatchObject({
      id: created.id,
      name: "laptop",
      alreadyRevoked: false,
      removedTargets: 2,
    });
    expect(revoked?.revokedAt).toBeTruthy();
    const tokenRow = db
      .prepare("SELECT revoked_at FROM local_plugin_tokens WHERE id = ?")
      .get(created.id) as { revoked_at: string | null };
    expect(tokenRow.revoked_at).toBe(revoked?.revokedAt);
    expect(verifyPluginToken(db, created.token)).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_targets").get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_drafts").get()).toEqual({ count: 1 });
    expect(listPluginTokens(db).find((token) => token.id === created.id)?.revokedAt).toBe(
      revoked?.revokedAt,
    );

    const again = revokePluginToken(db, "laptop");
    expect(again).toMatchObject({
      id: created.id,
      name: "laptop",
      alreadyRevoked: true,
      removedTargets: 0,
      revokedAt: revoked?.revokedAt,
    });

    const second = createPluginToken(db, "laptop");
    expect(second.id).not.toBe(created.id);
    expect(revokePluginToken(db, second.id)).toMatchObject({
      id: second.id,
      name: "laptop",
      alreadyRevoked: false,
    });
    expect(revokePluginToken(db, "missing-token")).toBeUndefined();
    expect(revokePluginToken(db, "")).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_targets").get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM local_drafts").get()).toEqual({ count: 1 });
    expect(verifyPluginToken(db, other.token)).toEqual({ id: other.id, name: "desktop" });
    db.close();
  });
});
