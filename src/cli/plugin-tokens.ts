import {
  createPluginToken,
  listPluginTokens,
  MAX_PLUGIN_TOKEN_NAME_LENGTH,
  PluginTokenError,
  revokePluginToken,
} from "../local/tokens.js";
import { coordinatorDbPath } from "../runtime/paths.js";
import { openDatabase, runMigrations } from "../store/index.js";
import type { CommandContext } from "./commands.js";

export interface PluginTokenCommandOptions {
  action: string | undefined;
  name?: string;
}

function validName(name: string | undefined): name is string {
  return (
    typeof name === "string" && name.length >= 1 && name.length <= MAX_PLUGIN_TOKEN_NAME_LENGTH
  );
}

/** `hanse plugin-token create --name <machine> | list | revoke --name <machine>`. */
export async function pluginTokenCommand(
  options: PluginTokenCommandOptions,
  ctx: CommandContext,
): Promise<number> {
  const action = options.action;
  if (action !== "create" && action !== "list" && action !== "revoke") {
    const unknown = action === undefined ? "" : `: ${action}`;
    ctx.io.stderr(`plugin-token: unknown action${unknown}`);
    ctx.io.stderr(
      "usage: hanse plugin-token create --name <machine> | list | revoke --name <machine>",
    );
    return 2;
  }
  if ((action === "create" || action === "revoke") && !validName(options.name)) {
    ctx.io.stderr(`plugin-token ${action}: --name <machine> is required`);
    return 2;
  }

  const dbPath = coordinatorDbPath(ctx.stateHome);
  let db: ReturnType<typeof openDatabase>;
  try {
    db = openDatabase(dbPath);
  } catch (error) {
    ctx.io.stderr(
      `plugin-token ${action}: cannot open ${dbPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  try {
    runMigrations(db);
    if (action === "create") {
      const created = createPluginToken(db, options.name as string);
      ctx.io.stdout(`id: ${created.id}`);
      ctx.io.stdout(`name: ${created.name}`);
      ctx.io.stdout(`token: ${created.token}`);
      return 0;
    }
    if (action === "list") {
      const tokens = listPluginTokens(db);
      if (tokens.length === 0) {
        ctx.io.stdout("No plugin tokens.");
        return 0;
      }
      for (const token of tokens) {
        ctx.io.stdout(
          `id=${token.id} name=${token.name} created=${token.createdAt} last_used=${token.lastUsedAt ?? "never"} revoked=${token.revokedAt ?? "no"}`,
        );
      }
      return 0;
    }
    const revoked = revokePluginToken(db, options.name as string);
    if (revoked === undefined) {
      ctx.io.stdout(`No plugin token named ${options.name}.`);
    } else if (revoked.alreadyRevoked) {
      ctx.io.stdout(`Plugin token ${revoked.name} (${revoked.id}) was already revoked.`);
    } else {
      ctx.io.stdout(`Revoked plugin token ${revoked.name} (${revoked.id}).`);
    }
    return 0;
  } catch (error) {
    if (error instanceof PluginTokenError) {
      ctx.io.stderr(`plugin-token ${action}: ${error.message}`);
      return error.code === "invalid_name" ? 2 : 1;
    }
    ctx.io.stderr(
      `plugin-token ${action}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  } finally {
    db.close();
  }
}
