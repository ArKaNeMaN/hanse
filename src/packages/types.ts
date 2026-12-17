/** Shared package-plan, lock, and artifact contracts for declarative app packages. */

export type PackageManagerName = "npm" | "pip";

export interface PackagePlan {
  npm?: string[];
  pip?: string[];
}

export interface BuildWarning {
  code: "PACKAGES_IGNORED_BY_DOCKERFILE" | "UNKNOWN_PACKAGE_MANAGER";
  message: string;
}

export type BuildMode = "none" | "dockerfile" | "packages";

export type LockSource = "registry" | "git";

export interface LockEntrySummary {
  manager: PackageManagerName;
  name: string;
  requested: string;
  version: string | null;
  source: LockSource;
  commit?: string;
  subdirectory?: string;
  managers?: PackageManagerName[];
}

export interface PackageLock {
  npm?: Record<string, unknown>;
  pip?: string;
}

export interface PackageLockSummary {
  entries: LockEntrySummary[];
  direct: number;
  transitive: number;
}

export interface ParsedRequirement {
  manager: PackageManagerName;
  name: string;
  requested: string;
  source: LockSource;
  /** Registry version range/specifier, for registry requirements. */
  spec?: string;
  /** Git HTTPS URL without the `git+` prefix. */
  gitUrl?: string;
  /** Requested git committish (branch, tag, or commit), when present. */
  gitRef?: string;
  /** pip PEP 508 subdirectory fragment. */
  subdirectory?: string;
  /** pip extras suffix, including brackets. */
  extras?: string;
}

export class PackageSpecError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PackageSpecError";
    this.code = code;
  }
}
