import { canonicalJson, normalizePackageLock } from "./specs.js";
import type { PackageLock } from "./types.js";

/** Version of the generated resolver/install recipe; bump when recipe semantics change. */
export const PACKAGES_RECIPE_VERSION = "packages-v2" as const;
export const RESOLVE_RESULT_PREFIX = "HANSE_RESOLVE_RESULT:";
export const RESOLVE_ERROR_PREFIX = "HANSE_RESOLVE_ERROR:";
export const MAX_RECIPE_LOCK_BYTES = 2 * 1024 * 1024;

export interface InstallContext {
  readonly dockerfile: string;
  readonly files: Record<string, string>;
}

export function assertSupportedRecipeVersion(version: unknown): void {
  if (version !== PACKAGES_RECIPE_VERSION) {
    throw new Error(
      `unsupported package recipe version: ${String(version)} (expected ${PACKAGES_RECIPE_VERSION})`,
    );
  }
}

/** Build the deterministic synthetic context installed on top of the pinned base image. */
export function buildInstallContext(rawLock: PackageLock, recipeVersion: string): InstallContext {
  assertSupportedRecipeVersion(recipeVersion);
  const lock = normalizePackageLock(rawLock);
  if (lock.npm === undefined && lock.pip === undefined) {
    throw new Error("package lock contains no managed packages");
  }
  const files: Record<string, string> = {};
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is intentional
  const lines: string[] = ["ARG HANSE_BASE", "FROM ${HANSE_BASE}", "USER root"];
  if (lock.npm !== undefined) {
    const npmLock = lock.npm as {
      packages?: Record<
        string,
        { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
      >;
      dependencies?: Record<string, unknown>;
    };
    const root = npmLock.packages?.[""];
    const dependencies = root?.dependencies ?? {};
    if (Object.keys(dependencies).length === 0) {
      throw new Error("npm lock has no root dependencies");
    }
    const packageJson = {
      name: "hanse-packages",
      version: "1.0.0",
      private: true,
      dependencies,
    };
    files["package.json"] = `${canonicalJson(packageJson)}\n`;
    files["package-lock.json"] = `${canonicalJson(lock.npm)}\n`;
    lines.push("COPY package.json package-lock.json /opt/hanse/packages/npm/");
    lines.push("RUN cd /opt/hanse/packages/npm && npm ci --omit=dev --no-audit --no-fund");
  }
  if (lock.pip !== undefined) {
    files["requirements.txt"] = `${lock.pip}\n`;
    lines.push("COPY requirements.txt /opt/hanse/packages/pip/requirements.txt");
    lines.push(
      "RUN uv pip install --system --require-hashes --no-cache -r /opt/hanse/packages/pip/requirements.txt",
    );
  }
  if (lock.npm !== undefined) {
    lines.push("ENV PATH=$PATH:/opt/hanse/packages/npm/node_modules/.bin");
    lines.push("ENV NODE_PATH=/opt/hanse/packages/npm/node_modules");
  }
  lines.push("USER 1000:1000");
  return { dockerfile: `${lines.join("\n")}\n`, files };
}

/** Environment passed to the resolver container (base64 JSON request). */
export function resolverRequestEnv(
  packages: { npm?: string[]; pip?: string[] },
  recipeVersion: string,
): Record<string, string> {
  assertSupportedRecipeVersion(recipeVersion);
  return {
    HANSE_PACKAGE_REQUEST_B64: Buffer.from(
      JSON.stringify({ recipeVersion, packages }),
      "utf8",
    ).toString("base64"),
  };
}

/**
 * Shell entrypoint for the one-shot resolver container. The container runs on the pinned default
 * base image as uid 1000 with a writable /tmp tmpfs, no host binds, and the configured build
 * network. Lifecycle scripts are disabled during resolution.
 */
export const RESOLVER_SHELL_SCRIPT = String.raw`set -eu
BASE=/tmp/hanse-resolve
mkdir -p "$BASE/home" "$BASE/work"
export HOME="$BASE/home"
export TMPDIR="$BASE/work"
export XDG_CACHE_HOME="$BASE/home/.cache"
export XDG_CONFIG_HOME="$BASE/home/.config"
export npm_config_cache="$BASE/home/.npm"
export npm_config_update_notifier=false
export UV_CACHE_DIR="$BASE/home/.uv"
cd "$BASE/work"
cat > "$BASE/resolve.cjs" <<'HANSE_RESOLVE_NODE'
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const REQUEST = JSON.parse(
  Buffer.from(process.env.HANSE_PACKAGE_REQUEST_B64 || "", "base64").toString("utf8"),
);
const work = "/tmp/hanse-resolve/work";
function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, {
      cwd,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 90000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const detail = (error && (error.stderr || error.message)) || String(error);
    throw new Error(cmd + " failed: " + String(detail).slice(-1200));
  }
}
function resolveGit(url, ref) {
  if (ref && /^[a-f0-9]{40}$/i.test(ref)) return ref.toLowerCase();
  const out = run("git", ["ls-remote", url], work);
  const wanted = ref && ref !== "HEAD" ? ref : "HEAD";
  const lines = out.split("\n").filter(Boolean).map((line) => {
    const parts = line.split(/\s+/);
    return { sha: parts[0], name: parts[1] || "" };
  });
  if (ref && /^[a-f0-9]{7,40}$/i.test(ref)) {
    const found = lines.find((line) => line.sha.toLowerCase().startsWith(ref.toLowerCase()));
    if (found) return found.sha.toLowerCase();
  }
  const candidates = [
    wanted,
    "refs/heads/" + wanted,
    "refs/tags/" + wanted,
    "refs/tags/" + wanted + "^{}",
  ];
  for (const candidate of candidates) {
    const found = lines.find((line) => line.name === candidate);
    if (found) return found.sha.toLowerCase();
    const suffixed = lines.find((line) => line.name === candidate + "^{}");
    if (suffixed) return suffixed.sha.toLowerCase();
  }
  if (!ref || ref === "HEAD") {
    const head = lines.find((line) => line.name === "HEAD");
    if (head) return head.sha.toLowerCase();
  }
  throw new Error("cannot resolve git ref " + (ref || "HEAD") + " for " + url);
}
function npmRequirement(raw) {
  const gitAt = raw.indexOf("@git+");
  if (gitAt > 0) {
    const name = raw.slice(0, gitAt);
    const after = raw.slice(gitAt + 1);
    const withoutGit = after.slice(4);
    const hash = withoutGit.indexOf("#");
    const url = hash < 0 ? withoutGit : withoutGit.slice(0, hash);
    const ref = hash < 0 ? undefined : withoutGit.slice(hash + 1);
    const sha = resolveGit(url, ref);
    return { name, spec: "git+" + url + "#" + sha };
  }
  const scopeSlash = raw.startsWith("@") ? raw.indexOf("/") : -1;
  const at = raw.indexOf("@", scopeSlash >= 0 ? scopeSlash + 1 : 0);
  const name = at < 0 ? raw : raw.slice(0, at);
  const spec = at < 0 ? "*" : raw.slice(at + 1);
  return { name, spec };
}
function pipRequirement(raw) {
  const hashAt = raw.indexOf("#subdirectory=");
  const subdirectory = hashAt < 0 ? "" : raw.slice(hashAt);
  const main = hashAt < 0 ? raw : raw.slice(0, hashAt);
  const gitAt = main.indexOf("git+https://");
  if (gitAt < 0) return raw;
  const atSep = main.indexOf("@");
  if (atSep < 0) return raw;
  const left = main.slice(0, atSep).trim();
  const urlWithScheme = main.slice(gitAt + 4);
  const afterScheme = urlWithScheme.slice("https://".length);
  const refAt = afterScheme.lastIndexOf("@");
  const url = refAt < 0 ? urlWithScheme : urlWithScheme.slice(0, "https://".length + refAt);
  const ref = refAt < 0 ? undefined : afterScheme.slice(refAt + 1);
  const sha = resolveGit(url, ref);
  return left + " @ git+" + url + "@" + sha + subdirectory;
}
const lock = {};
const packages = REQUEST.packages || {};
if (Array.isArray(packages.npm) && packages.npm.length > 0) {
  const npmDir = path.join(work, "npm");
  fs.mkdirSync(npmDir, { recursive: true });
  const dependencies = {};
  for (const raw of packages.npm) {
    const parsed = npmRequirement(raw);
    dependencies[parsed.name] = parsed.spec;
  }
  fs.writeFileSync(
    path.join(npmDir, "package.json"),
    JSON.stringify({ name: "hanse-resolve", version: "1.0.0", private: true, dependencies }),
    "utf8",
  );
  run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev"], npmDir);
  lock.npm = JSON.parse(fs.readFileSync(path.join(npmDir, "package-lock.json"), "utf8"));
}
if (Array.isArray(packages.pip) && packages.pip.length > 0) {
  const pipDir = path.join(work, "pip");
  fs.mkdirSync(pipDir, { recursive: true });
  const lines = packages.pip.map(pipRequirement);
  fs.writeFileSync(path.join(pipDir, "requirements.in"), lines.join("\n") + "\n", "utf8");
  run("uv", ["pip", "compile", "requirements.in", "--generate-hashes", "--no-header", "--quiet", "--output-file", "requirements.txt"], pipDir);
  lock.pip = fs.readFileSync(path.join(pipDir, "requirements.txt"), "utf8");
}
process.stdout.write("HANSE_RESOLVE_RESULT:" + Buffer.from(JSON.stringify({ lock }), "utf8").toString("base64") + "\n");
HANSE_RESOLVE_NODE
exec node "$BASE/resolve.cjs"
`;
