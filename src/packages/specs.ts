import { createHash } from "node:crypto";
import {
  type BuildWarning,
  type LockEntrySummary,
  type PackageLock,
  type PackageLockSummary,
  type PackageManagerName,
  type PackagePlan,
  PackageSpecError,
  type ParsedRequirement,
} from "./types.js";

export const MAX_REQUIREMENTS_PER_MANAGER = 200;
export const MAX_REQUIREMENT_LENGTH = 2048;
export const MAX_PLAN_BYTES = 32 * 1024;
export const MAX_LOCK_BYTES_PER_MANAGER = 1024 * 1024;

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const PIP_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
function hasControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
const NPM_SPEC_FORBIDDEN = /^(?:git\+|https?:|file:|link:|github:|gitlab:|bitbucket:)/i;

/** True for a stable, length-prefixed SHA-256 hex digest. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function assertText(value: string, field: string): void {
  if (hasControl(value)) {
    throw new PackageSpecError(
      "INVALID_PACKAGE_REQUIREMENT",
      `${field} contains control characters`,
    );
  }
}

function validateHttpsGitUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PackageSpecError("INVALID_GIT_URL", `invalid git URL: ${raw}`);
  }
  if (url.protocol !== "https:" || url.username.length > 0 || url.password.length > 0) {
    throw new PackageSpecError(
      "INVALID_GIT_URL",
      "git sources require public HTTPS URLs without embedded credentials",
    );
  }
  if (url.hostname.length === 0 || url.pathname.length <= 1) {
    throw new PackageSpecError(
      "INVALID_GIT_URL",
      `git URL must include a host and repository path`,
    );
  }
  return raw;
}

function splitPipDirect(raw: string): {
  name: string;
  extras: string | undefined;
  url: string;
  ref: string | undefined;
  subdirectory: string | undefined;
} {
  let body = raw;
  let subdirectory: string | undefined;
  const hashAt = body.indexOf("#subdirectory=");
  if (hashAt >= 0) {
    subdirectory = body.slice(hashAt + "#subdirectory=".length);
    body = body.slice(0, hashAt);
    if (!/^[A-Za-z0-9._/-]+$/.test(subdirectory) || subdirectory.split("/").includes("..")) {
      throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "invalid pip subdirectory");
    }
  }
  const compactAt = body.indexOf("@");
  if (compactAt <= 0) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "invalid pip direct reference");
  }
  const left = body.slice(0, compactAt).trim();
  const right = body.slice(compactAt + 1).trim();
  const nameMatch = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[A-Za-z0-9._,-]+\])?$/.exec(left);
  if (nameMatch === null) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", `invalid pip package name: ${left}`);
  }
  if (!right.startsWith("git+")) {
    throw new PackageSpecError("INVALID_GIT_URL", "pip direct references must use git+https://");
  }
  const withoutGit = right.slice(4);
  const schemeEnd = withoutGit.indexOf("://");
  if (schemeEnd < 0 || withoutGit.slice(0, schemeEnd).toLowerCase() !== "https") {
    throw new PackageSpecError("INVALID_GIT_URL", "git sources require HTTPS only");
  }
  const afterScheme = withoutGit.slice(schemeEnd + 3);
  const lastAt = afterScheme.lastIndexOf("@");
  const hasRef = lastAt > afterScheme.indexOf("/") && lastAt >= 0;
  const url = hasRef ? withoutGit.slice(0, schemeEnd + 3 + lastAt) : withoutGit;
  const ref = hasRef ? afterScheme.slice(lastAt + 1) : undefined;
  validateHttpsGitUrl(url);
  if (ref !== undefined && (ref.length === 0 || hasControl(ref) || /^semver:/i.test(ref))) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "invalid pip git ref");
  }
  return {
    name: nameMatch[1] as string,
    extras: nameMatch[2],
    url,
    ref,
    subdirectory,
  };
}

function parseNpm(raw: string): ParsedRequirement {
  const gitAt = raw.indexOf("@git+");
  if (gitAt > 0) {
    const name = raw.slice(0, gitAt);
    if (!NPM_NAME.test(name)) {
      throw new PackageSpecError(
        "INVALID_PACKAGE_REQUIREMENT",
        `invalid npm package name: ${name}`,
      );
    }
    const rest = raw.slice(gitAt + 1);
    if (!rest.startsWith("git+https://")) {
      throw new PackageSpecError("INVALID_GIT_URL", "npm git sources require HTTPS only");
    }
    const withoutGit = rest.slice(4);
    const hash = withoutGit.indexOf("#");
    const url = hash < 0 ? withoutGit : withoutGit.slice(0, hash);
    const ref = hash < 0 ? undefined : withoutGit.slice(hash + 1);
    validateHttpsGitUrl(url);
    if (ref !== undefined && (ref.length === 0 || hasControl(ref) || /^semver:/i.test(ref))) {
      throw new PackageSpecError(
        "INVALID_PACKAGE_REQUIREMENT",
        "npm git refs must be a branch, tag, or commit without #semver ranges",
      );
    }
    return {
      manager: "npm",
      name,
      requested: `git+${url}${ref === undefined ? "" : `#${ref}`}`,
      source: "git",
      gitUrl: url,
      ...(ref === undefined ? {} : { gitRef: ref }),
    };
  }
  const scopeSlash = raw.startsWith("@") ? raw.indexOf("/") : -1;
  const at = raw.indexOf("@", scopeSlash >= 0 ? scopeSlash + 1 : 0);
  const name = at < 0 ? raw : raw.slice(0, at);
  const spec = at < 0 ? "" : raw.slice(at + 1);
  if (!NPM_NAME.test(name)) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", `invalid npm package name: ${name}`);
  }
  if (at >= 0 && spec.length === 0) {
    throw new PackageSpecError(
      "INVALID_PACKAGE_REQUIREMENT",
      `empty npm version range for ${name}`,
    );
  }
  if (
    spec.length > 0 &&
    (NPM_SPEC_FORBIDDEN.test(spec) || (/\s/.test(spec) && !/^[<>=~^| -]+$/.test(spec)))
  ) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", `invalid npm requirement: ${raw}`);
  }
  return {
    manager: "npm",
    name,
    requested: raw,
    source: "registry",
    ...(spec.length === 0 ? {} : { spec }),
  };
}

function parsePip(raw: string): ParsedRequirement {
  if (/\s@\s?git\+|^[^#\s]+@git\+|@git\+/.test(raw)) {
    const direct = splitPipDirect(raw);
    return {
      manager: "pip",
      name: direct.name,
      requested: raw,
      source: "git",
      gitUrl: direct.url,
      ...(direct.ref === undefined ? {} : { gitRef: direct.ref }),
      ...(direct.extras === undefined ? {} : { extras: direct.extras }),
      ...(direct.subdirectory === undefined ? {} : { subdirectory: direct.subdirectory }),
    };
  }
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[A-Za-z0-9._,-]+\])?([<>=!~].*)?$/.exec(
    raw.trim(),
  );
  if (match === null) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", `invalid pip requirement: ${raw}`);
  }
  const name = match[1] as string;
  const extras = match[2];
  const spec = match[3] ?? "";
  if (!PIP_NAME.test(name)) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", `invalid pip package name: ${name}`);
  }
  if (
    spec.length > 0 &&
    !/^[<>=!~]=?\s*[A-Za-z0-9.*+!_-]+(?:\s*,\s*[<>=!~]=?\s*[A-Za-z0-9.*+!_-]+)*$/.test(spec)
  ) {
    throw new PackageSpecError(
      "INVALID_PACKAGE_REQUIREMENT",
      `invalid pip version specifier: ${raw}`,
    );
  }
  return {
    manager: "pip",
    name,
    requested: raw,
    source: "registry",
    ...(spec.length === 0 ? {} : { spec: spec.trim() }),
    ...(extras === undefined ? {} : { extras }),
  };
}

export function parseRequirement(manager: PackageManagerName, raw: string): ParsedRequirement {
  const value = raw.trim();
  if (value.length === 0) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "package requirement is empty");
  }
  if (value.length > MAX_REQUIREMENT_LENGTH) {
    throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "package requirement is too long");
  }
  assertText(value, "package requirement");
  return manager === "npm" ? parseNpm(value) : parsePip(value);
}

function nameKey(manager: PackageManagerName, name: string): string {
  return manager === "npm" ? name.toLowerCase() : name.toLowerCase().replace(/[._-]+/g, "-");
}

export interface NormalizedPackageResult {
  plan: PackagePlan;
  warnings: BuildWarning[];
  parsed: Record<PackageManagerName, ParsedRequirement[]>;
}

/** Validate/normalize the manifest package map; unknown manager keys become warnings. */
export function normalizePackagePlan(
  raw: Record<string, readonly string[]> | undefined,
): NormalizedPackageResult {
  const plan: PackagePlan = {};
  const warnings: BuildWarning[] = [];
  const parsed: Record<PackageManagerName, ParsedRequirement[]> = { npm: [], pip: [] };
  if (raw === undefined) return { plan, warnings, parsed };
  for (const [managerKey, entries] of Object.entries(raw)) {
    if (managerKey !== "npm" && managerKey !== "pip") {
      warnings.push({
        code: "UNKNOWN_PACKAGE_MANAGER",
        message: `Unknown package manager "${managerKey}" ignored; supported managers: npm, pip.`,
      });
      continue;
    }
    const manager = managerKey as PackageManagerName;
    if (entries.length > MAX_REQUIREMENTS_PER_MANAGER) {
      throw new PackageSpecError(
        "TOO_MANY_REQUIREMENTS",
        `${manager} has more than ${MAX_REQUIREMENTS_PER_MANAGER} requirements`,
      );
    }
    const seenExact = new Set<string>();
    const seenNames = new Map<string, string>();
    const normalized: string[] = [];
    for (const rawEntry of entries) {
      const entry = rawEntry.trim();
      if (entry.length === 0) {
        throw new PackageSpecError("INVALID_PACKAGE_REQUIREMENT", "package requirement is empty");
      }
      if (seenExact.has(entry)) continue;
      const requirement = parseRequirement(manager, entry);
      const key = nameKey(manager, requirement.name);
      const prior = seenNames.get(key);
      if (prior !== undefined) {
        throw new PackageSpecError(
          "DUPLICATE_PACKAGE_REQUIREMENT",
          `${manager} package ${requirement.name} is declared more than once with different requirements`,
        );
      }
      seenExact.add(entry);
      seenNames.set(key, entry);
      normalized.push(entry);
      parsed[manager].push(requirement);
    }
    normalized.sort(compareStrings);
    if (normalized.length > 0) {
      plan[manager] = normalized;
      parsed[manager] = parsed[manager]
        .slice()
        .sort((left, right) => compareStrings(left.requested, right.requested));
    }
  }
  if (Buffer.byteLength(JSON.stringify(plan), "utf8") > MAX_PLAN_BYTES) {
    throw new PackageSpecError("PACKAGES_TOO_LARGE", "normalized package plan exceeds 32 KiB");
  }
  return { plan, warnings, parsed };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Deterministic JSON with sorted object keys (lock/canonical hashing). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareStrings);
  return `{${keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function normalizePipLock(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/g, ""))
    .join("\n")
    .replace(/\n+$/g, "");
}

/** Validate and normalize a resolver lock. */
export function normalizePackageLock(value: unknown): PackageLock {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PackageSpecError("INVALID_PACKAGE_LOCK", "package lock must be an object");
  }
  const record = value as Record<string, unknown>;
  const lock: PackageLock = {};
  for (const key of Object.keys(record)) {
    if (key !== "npm" && key !== "pip") {
      throw new PackageSpecError("INVALID_PACKAGE_LOCK", `unknown package lock manager: ${key}`);
    }
  }
  if (record.npm !== undefined) {
    if (typeof record.npm !== "object" || record.npm === null || Array.isArray(record.npm)) {
      throw new PackageSpecError("INVALID_PACKAGE_LOCK", "npm lock must be an object");
    }
    const bytes = Buffer.byteLength(canonicalJson(record.npm), "utf8");
    if (bytes > MAX_LOCK_BYTES_PER_MANAGER) {
      throw new PackageSpecError("PACKAGE_LOCK_TOO_LARGE", "npm lock exceeds 1 MiB");
    }
    lock.npm = record.npm as Record<string, unknown>;
  }
  if (record.pip !== undefined) {
    if (typeof record.pip !== "string") {
      throw new PackageSpecError("INVALID_PACKAGE_LOCK", "pip lock must be text");
    }
    const text = normalizePipLock(record.pip);
    if (Buffer.byteLength(text, "utf8") > MAX_LOCK_BYTES_PER_MANAGER) {
      throw new PackageSpecError("PACKAGE_LOCK_TOO_LARGE", "pip lock exceeds 1 MiB");
    }
    lock.pip = text;
  }
  return lock;
}

function appendField(hash: ReturnType<typeof createHash>, label: string, value: Buffer): void {
  const labelBytes = Buffer.from(label, "utf8");
  hash.update(`${labelBytes.length}:`);
  hash.update(labelBytes);
  hash.update(`${value.length}:`);
  hash.update(value);
}

export function computeLockDigest(lock: PackageLock): string {
  const normalized = normalizePackageLock(lock);
  const hash = createHash("sha256");
  hash.update("hanse-package-lock-v1\n");
  appendField(
    hash,
    "npm-format",
    Buffer.from(normalized.npm === undefined ? "" : "npm-lockfile-v3"),
  );
  appendField(
    hash,
    "npm",
    Buffer.from(normalized.npm === undefined ? "" : canonicalJson(normalized.npm)),
  );
  appendField(
    hash,
    "pip-format",
    Buffer.from(normalized.pip === undefined ? "" : "pip-compile-hashes-v1"),
  );
  appendField(hash, "pip", Buffer.from(normalized.pip ?? ""));
  return hash.digest("hex");
}

export interface ArtifactKeyInput {
  recipeVersion: string;
  baseIdentityKind: "manifest" | "image";
  baseIdentityValue: string;
  lockDigest: string;
}

export function computeArtifactKey(input: ArtifactKeyInput): string {
  const hash = createHash("sha256");
  hash.update("hanse-packages-artifact-v1\n");
  appendField(hash, "recipe-version", Buffer.from(input.recipeVersion, "utf8"));
  appendField(hash, "base-identity-kind", Buffer.from(input.baseIdentityKind, "utf8"));
  appendField(hash, "base-identity-value", Buffer.from(input.baseIdentityValue, "utf8"));
  appendField(hash, "lock-digest", Buffer.from(input.lockDigest, "utf8"));
  return hash.digest("hex");
}

export function artifactImageRef(artifactKey: string): string {
  if (!/^[a-f0-9]{64}$/.test(artifactKey)) {
    throw new PackageSpecError("INVALID_ARTIFACT_KEY", "artifact key must be a 64-char sha256 hex");
  }
  return `hanse-artifact-${artifactKey}`;
}

export function artifactKeyFromRef(ref: string): string | null {
  return ref.startsWith("hanse-artifact-") ? ref.slice("hanse-artifact-".length) : null;
}

/** Build the top-level resolved summary from a plan and its lock. */
export function summarizePackageLock(lock: PackageLock, plan: PackagePlan): PackageLockSummary {
  const entries: LockEntrySummary[] = [];
  const parsedNpm = (plan.npm ?? []).map((raw) => parseRequirement("npm", raw));
  const parsedPip = (plan.pip ?? []).map((raw) => parseRequirement("pip", raw));
  const npmPackages = (
    lock.npm as
      | {
          packages?: Record<string, { version?: unknown; resolved?: unknown; link?: unknown }>;
        }
      | undefined
  )?.packages;
  const npmTransitive = new Set<string>();
  if (lock.npm !== undefined && npmPackages !== undefined) {
    for (const [pathKey, meta] of Object.entries(npmPackages)) {
      if (!pathKey.startsWith("node_modules/") && !pathKey.includes("/node_modules/")) continue;
      if (typeof meta?.version === "string" || typeof meta?.resolved === "string") {
        npmTransitive.add(pathKey);
      }
    }
  }
  for (const requirement of parsedNpm) {
    const meta = npmPackages?.[`node_modules/${requirement.name}`];
    const version = typeof meta?.version === "string" ? meta.version : null;
    const resolved = typeof meta?.resolved === "string" ? meta.resolved : undefined;
    const commit = requirement.source === "git" ? commitFromResolved(resolved) : undefined;
    entries.push({
      manager: "npm",
      name: requirement.name,
      requested: requirement.requested,
      version,
      source: requirement.source,
      ...(commit === undefined ? {} : { commit }),
    });
    if (meta !== undefined) npmTransitive.delete(`node_modules/${requirement.name}`);
  }
  const pipLines = (lock.pip ?? "").split("\n");
  const pipPackages = new Map<string, { version: string | null; line: string }>();
  for (const line of pipLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("-")) continue;
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]+\])?==([^\s\\;]+)/.exec(trimmed);
    if (match !== null) {
      pipPackages.set(normalizePipName(match[1] as string), {
        version: match[2] as string,
        line: trimmed,
      });
      continue;
    }
    const direct = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]+\])?\s*@\s*(git\+https:\/\/\S+)/.exec(
      trimmed,
    );
    if (direct !== null) {
      pipPackages.set(normalizePipName(direct[1] as string), {
        version: null,
        line: direct[2] as string,
      });
    }
  }
  for (const requirement of parsedPip) {
    const entry = pipPackages.get(normalizePipName(requirement.name));
    const commit =
      requirement.source === "git" ? (commitFromUrl(entry?.line) ?? requirement.gitRef) : undefined;
    entries.push({
      manager: "pip",
      name: requirement.name,
      requested: requirement.requested,
      version: entry?.version ?? null,
      source: requirement.source,
      ...(commit === undefined ? {} : { commit }),
      ...(requirement.subdirectory === undefined ? {} : { subdirectory: requirement.subdirectory }),
    });
    pipPackages.delete(normalizePipName(requirement.name));
  }
  const transitive = Math.max(
    0,
    npmTransitive.size + [...pipPackages.values()].filter((entry) => entry.version !== null).length,
  );
  return {
    entries,
    direct: parsedNpm.length + parsedPip.length,
    transitive,
  };
}

function normalizePipName(name: string): string {
  return name.toLowerCase().replace(/[._-]+/g, "-");
}

function commitFromResolved(resolved: string | undefined): string | undefined {
  if (resolved === undefined) return undefined;
  const match = /#([a-f0-9]{7,40})$/i.exec(resolved) ?? /@([a-f0-9]{7,40})$/i.exec(resolved);
  return match?.[1];
}

function commitFromUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const match = /@([a-f0-9]{7,40})(?:#|$)/i.exec(url);
  return match?.[1];
}

export interface CanonicalBaseIdentity {
  kind: "manifest" | "image";
  value: string;
  imageId: string;
  digest: string | null;
}

const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/;

/**
 * Resolve the canonical immutable base identity from a runner inspect result.
 * Prefers the resolved manifest digest when available; otherwise uses the local Docker image ID.
 */
export function resolveCanonicalBaseIdentity(input: {
  imageId: string | null;
  repoDigests?: readonly string[] | null;
  resolvedDigest?: string | null;
  reference?: string;
}): CanonicalBaseIdentity | null {
  if (typeof input.imageId !== "string" || !SHA256_DIGEST.test(input.imageId)) return null;
  const digest =
    typeof input.resolvedDigest === "string" && SHA256_DIGEST.test(input.resolvedDigest)
      ? input.resolvedDigest
      : null;
  if (digest !== null) {
    return { kind: "manifest", value: digest, imageId: input.imageId, digest };
  }
  if (input.repoDigests !== undefined && input.repoDigests !== null) {
    const matches = new Set<string>();
    for (const entry of input.repoDigests) {
      const at = entry.indexOf("@");
      if (at <= 0) continue;
      const d = entry.slice(at + 1);
      if (SHA256_DIGEST.test(d)) matches.add(d);
    }
    if (matches.size === 1) {
      const only = [...matches][0] as string;
      return { kind: "manifest", value: only, imageId: input.imageId, digest: only };
    }
  }
  return { kind: "image", value: input.imageId, imageId: input.imageId, digest: null };
}
