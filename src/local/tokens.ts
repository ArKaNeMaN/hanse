import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../store/index.js";

export const MAX_PLUGIN_TOKEN_NAME_LENGTH = 128;

export interface CreatedPluginToken {
  id: string;
  name: string;
  token: string;
}

export interface PluginTokenMetadata {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface PluginTokenIdentity {
  id: string;
  name: string;
}

export interface RevokedPluginToken {
  id: string;
  name: string;
  revokedAt: string;
  alreadyRevoked: boolean;
  removedTargets: number;
}

export type PluginTokenErrorCode = "invalid_name" | "duplicate_name";

export class PluginTokenError extends Error {
  readonly code: PluginTokenErrorCode;

  constructor(code: PluginTokenErrorCode, message: string) {
    super(message);
    this.name = "PluginTokenError";
    this.code = code;
  }
}

interface PluginTokenRow {
  id: string;
  name: string;
  token_hash: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface PluginTokenLookupRow {
  id: string;
  name: string;
  revoked_at: string | null;
}

/** SHA-256 hex hash stored in `local_plugin_tokens.token_hash`; the plaintext is never stored. */
export function hashPluginToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function validateTokenName(name: string): void {
  if (typeof name !== "string" || name.length < 1 || name.length > MAX_PLUGIN_TOKEN_NAME_LENGTH) {
    throw new PluginTokenError(
      "invalid_name",
      `plugin token name must be 1..${MAX_PLUGIN_TOKEN_NAME_LENGTH} characters`,
    );
  }
}

/** Create one named plugin token and return the plaintext token once. */
export function createPluginToken(db: SqliteDatabase, name: string): CreatedPluginToken {
  validateTokenName(name);
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashPluginToken(token);
  const createdAt = new Date().toISOString();
  try {
    db.transaction(() => {
      const existing = db
        .prepare(
          "SELECT 1 AS present FROM local_plugin_tokens WHERE name = ? AND revoked_at IS NULL",
        )
        .get(name);
      if (existing !== undefined) {
        throw new PluginTokenError(
          "duplicate_name",
          `plugin token name "${name}" is already active`,
        );
      }
      db.prepare(
        `INSERT INTO local_plugin_tokens
           (id, name, token_hash, created_at, revoked_at, last_used_at)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
      ).run(id, name, tokenHash, createdAt);
    })();
  } catch (error) {
    if (error instanceof PluginTokenError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes("local_plugin_tokens.name") ||
      (error as { code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE"
    ) {
      throw new PluginTokenError("duplicate_name", `plugin token name "${name}" is already active`);
    }
    throw error;
  }
  return { id, name, token };
}

function metadataFromRow(row: PluginTokenRow): PluginTokenMetadata {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

/** List plugin-token metadata only; never returns plaintext tokens or hashes. */
export function listPluginTokens(db: SqliteDatabase): PluginTokenMetadata[] {
  const rows = db
    .prepare(
      `SELECT id, name, token_hash, created_at, revoked_at, last_used_at
       FROM local_plugin_tokens
       ORDER BY created_at, id`,
    )
    .all() as PluginTokenRow[];
  return rows.map(metadataFromRow);
}

/**
 * Revoke a token by id or name in one transaction: set `revoked_at` and remove its targets
 * (drafts cascade). Repeat revocation is idempotent; unknown input is a no-op.
 */
export function revokePluginToken(
  db: SqliteDatabase,
  nameOrId: string,
): RevokedPluginToken | undefined {
  if (typeof nameOrId !== "string" || nameOrId.length === 0) {
    return undefined;
  }
  return db.transaction((): RevokedPluginToken | undefined => {
    let row = db
      .prepare("SELECT id, name, revoked_at FROM local_plugin_tokens WHERE id = ?")
      .get(nameOrId) as PluginTokenLookupRow | undefined;
    if (row === undefined) {
      row = db
        .prepare(
          "SELECT id, name, revoked_at FROM local_plugin_tokens WHERE name = ? AND revoked_at IS NULL",
        )
        .get(nameOrId) as PluginTokenLookupRow | undefined;
    }
    if (row === undefined) {
      row = db
        .prepare(
          `SELECT id, name, revoked_at FROM local_plugin_tokens
           WHERE name = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
        )
        .get(nameOrId) as PluginTokenLookupRow | undefined;
    }
    if (row === undefined) {
      return undefined;
    }
    const now = new Date().toISOString();
    const alreadyRevoked = row.revoked_at !== null;
    const revokedAt = row.revoked_at ?? now;
    if (!alreadyRevoked) {
      db.prepare(
        "UPDATE local_plugin_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
      ).run(now, row.id);
    }
    db.prepare(
      "DELETE FROM local_drafts WHERE target_id IN (SELECT id FROM local_targets WHERE token_id = ?)",
    ).run(row.id);
    const removedTargets = db
      .prepare("DELETE FROM local_targets WHERE token_id = ?")
      .run(row.id).changes;
    return {
      id: row.id,
      name: row.name,
      revokedAt,
      alreadyRevoked,
      removedTargets,
    };
  })();
}

/** Resolve a plaintext plugin token to its active token identity (none when missing/revoked). */
export function verifyPluginToken(
  db: SqliteDatabase,
  token: string,
): PluginTokenIdentity | undefined {
  if (typeof token !== "string" || token.length === 0) {
    return undefined;
  }
  const row = db
    .prepare("SELECT id, name FROM local_plugin_tokens WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hashPluginToken(token)) as PluginTokenIdentity | undefined;
  return row === undefined ? undefined : { id: row.id, name: row.name };
}
