import { execFile, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { access, realpath } from "node:fs/promises";
import path from "node:path";
import {
  GitEnvError,
  gitChildEnv,
  gitConfigArgs,
  isSafeRemoteName,
  redactUserinfo,
  shellQuote,
  validateRemoteUrl,
} from "./env.js";
import { GitError, type GitErrorCode } from "./errors.js";
import type { GitTestRequest, GitTestResult } from "./request.js";
import { RunnerGitClient, type RunnerGitClientOptions } from "./runner-client.js";
import { createRuntimeDir } from "./temp-dir.js";

export { gitChildEnv, redactUserinfo, validateRemoteUrl } from "./env.js";
export type { GitErrorCode } from "./errors.js";
export { GitError } from "./errors.js";

export type GitRepoState = "ok" | "not_git" | "not_root" | "missing";
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";
export type FileGroup = "staged" | "unstaged" | "untracked" | "conflicted";

export interface GitFile {
  path: string;
  oldPath?: string;
  code: string;
  group: FileGroup;
}

export type GitBranch = string;

export interface GitUpstream {
  name: string;
  ahead: number;
  behind: number;
}

export interface GitRemote {
  name: string;
  url: string;
}

export interface GitLastCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  committedAt: string;
}

export interface GitStatus {
  state: GitRepoState;
  root?: string;
  message?: string;
  branch?: { name: string | null; detached: boolean; head: string | null };
  upstream?: GitUpstream | null;
  clean?: boolean;
  files?: GitFile[];
  branches?: GitBranch[];
  remotes?: GitRemote[];
  lastCommit?: GitLastCommit | null;
  operation?: GitOperation | null;
  conflicted?: boolean;
  identity?: { configured: boolean };
}

export interface ResolvedRepository {
  root: string;
  appDir: string;
  /** Present when the coordinator routes operations through the B1 runner. */
  appId?: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
}

/** Result returned by every mutating operation. The HTTP layer maps this to its response shape. */
export interface GitActionResult {
  status: GitStatus | null;
  message: string;
  warning?: string;
  commit?: GitCommitInfo;
}

export interface GitCommand {
  bin: string;
  args: string[];
  cwd: string;
  timeout: number;
  env: NodeJS.ProcessEnv;
  maxBuffer: number;
  killSignal: NodeJS.Signals | number;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Injectable command seam; must never use a shell. */
export type GitRunner = (command: GitCommand) => Promise<GitCommandResult>;

export interface GitTimeouts {
  status: number;
  mutation: number;
  fetch: number;
  update: number;
  push: number;
}

export interface GitServiceOptions {
  workspaceRoot: string;
  gitBin?: string;
  runner?: GitRunner;
  timeouts?: Partial<GitTimeouts>;
  /**
   * Source for the allowlisted child environment. Defaults to `process.env`; tests may inject a
   * synthetic environment instead of mutating the coordinator's process.
   */
  env?: NodeJS.ProcessEnv;
  /**
   * Route operations through the B1 runner. When set, no git command runs in the coordinator
   * process; repository-controlled hooks, fsmonitor, sshCommand, and credential helpers stay inside
   * the runner's one-shot sandbox container.
   */
  remote?: RunnerGitClientOptions;
}

const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_ERROR_OUTPUT = 4000;

const DEFAULT_TIMEOUTS: GitTimeouts = {
  status: 30_000,
  mutation: 30_000,
  fetch: 120_000,
  update: 120_000,
  push: 180_000,
};

const TEST_LS_REMOTE_TIMEOUT = 45_000;
const HOST_KEY_TOFU_WARNING =
  "No known_hosts was supplied; a new host key is trusted on first use. Add known_hosts to pin it.";
const MAX_TEST_WARNINGS = 20;

interface GitRuntime {
  env: NodeJS.ProcessEnv;
  sshCommand: string;
  askpass?: string;
}

function hasControlChars(value: string, allowNewlineAndTab: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (allowNewlineAndTab && (code === 0x09 || code === 0x0a)) {
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function redactAndTruncate(value: string): string {
  return redactUserinfo(value).slice(0, MAX_ERROR_OUTPUT);
}

const defaultRunner: GitRunner = (command) =>
  new Promise((resolve, reject) => {
    execFile(
      command.bin,
      command.args,
      {
        cwd: command.cwd,
        env: command.env,
        timeout: command.timeout,
        maxBuffer: command.maxBuffer,
        killSignal: command.killSignal,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ stdout: String(stdout), stderr: String(stderr), code: 0 });
          return;
        }
        if (typeof error.code === "number") {
          resolve({ stdout: String(stdout), stderr: String(stderr), code: error.code });
          return;
        }
        reject(error);
      },
    );
  });

function runnerFailure(error: unknown): GitError {
  const record =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const code = record.code;
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return new GitError("output_too_large", "Git output exceeded the 8 MiB limit.");
  }
  if (code === "ETIMEDOUT" || record.killed === true) {
    return new GitError("timeout", "Git command timed out.");
  }
  const message = error instanceof Error ? error.message : String(error);
  return new GitError("git_failed", redactAndTruncate(message));
}

function isContained(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resultText(result: GitCommandResult): string {
  return `${result.stdout}\n${result.stderr}`;
}

function looksLikeAuthFailure(result: GitCommandResult): boolean {
  return /authentication failed|could not read username|could not read password|permission denied|host key verification failed|terminal prompts disabled|invalid username or password|access denied/i.test(
    resultText(result),
  );
}

function failureFromResult(code: GitErrorCode, result: GitCommandResult): GitError {
  const text =
    result.stderr.trim() || result.stdout.trim() || `git exited with code ${result.code}`;
  const message = redactAndTruncate(text);
  return new GitError(code, message, { stderr: message });
}

function takeFields(record: string, count: number): { fields: string[]; rest: string } | undefined {
  const fields: string[] = [];
  let index = 0;
  for (let field = 0; field < count; field += 1) {
    const space = record.indexOf(" ", index);
    if (space < 0) {
      return undefined;
    }
    fields.push(record.slice(index, space));
    index = space + 1;
  }
  return { fields, rest: record.slice(index) };
}

export interface PorcelainStatus {
  branch: { name: string | null; detached: boolean; head: string | null };
  upstream: GitUpstream | null;
  files: GitFile[];
}

/**
 * Parse `git status --porcelain=v2 --branch --untracked-files=all -z` output.
 *
 * With `-z` every record (including `# branch.*` headers) is NUL-terminated, and rename/copy
 * records carry the original path in the following NUL field. Paths therefore contain spaces,
 * newlines, and non-ASCII bytes verbatim; never split records on whitespace.
 */
export function parsePorcelainV2(raw: string): PorcelainStatus {
  let head: string | null = null;
  let name: string | null = null;
  let detached = false;
  let upstreamName: string | undefined;
  let ahead = 0;
  let behind = 0;
  const files: GitFile[] = [];
  const records = raw.split("\0");

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined || record.length === 0) {
      continue;
    }

    if (record.startsWith("# ")) {
      if (record.startsWith("# branch.oid ")) {
        const value = record.slice("# branch.oid ".length);
        head = value === "(initial)" ? null : value;
      } else if (record.startsWith("# branch.head ")) {
        const value = record.slice("# branch.head ".length);
        if (value === "(detached)") {
          detached = true;
          name = null;
        } else {
          detached = false;
          name = value;
        }
      } else if (record.startsWith("# branch.upstream ")) {
        upstreamName = record.slice("# branch.upstream ".length);
      } else if (record.startsWith("# branch.ab ")) {
        const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
        if (match !== null) {
          ahead = Number.parseInt(match[1] ?? "0", 10);
          behind = Number.parseInt(match[2] ?? "0", 10);
        }
      }
      continue;
    }

    const kind = record[0];
    if (kind === "1") {
      const parsed = takeFields(record, 8);
      if (parsed === undefined) {
        continue;
      }
      appendXY(files, parsed.fields[1] ?? "..", parsed.rest);
    } else if (kind === "2") {
      const parsed = takeFields(record, 9);
      if (parsed === undefined) {
        continue;
      }
      const oldPath = records[index + 1];
      index += 1;
      appendXY(files, parsed.fields[1] ?? "..", parsed.rest, oldPath);
    } else if (kind === "u") {
      const parsed = takeFields(record, 10);
      if (parsed === undefined) {
        continue;
      }
      // Preserve the XY pair (e.g. UU, AA, DD) for accessible conflict display.
      files.push({ path: parsed.rest, code: parsed.fields[1] ?? "U", group: "conflicted" });
    } else if (kind === "?") {
      files.push({ path: record.slice(2), code: "?", group: "untracked" });
    }
  }

  return {
    branch: { name, detached, head },
    upstream: upstreamName === undefined ? null : { name: upstreamName, ahead, behind },
    files,
  };
}

function appendXY(files: GitFile[], xy: string, filePath: string, oldPath?: string): void {
  const indexState = xy[0] ?? ".";
  const worktreeState = xy[1] ?? ".";
  if (indexState !== ".") {
    files.push({
      path: filePath,
      ...(oldPath === undefined ? {} : { oldPath }),
      code: indexState,
      group: "staged",
    });
  }
  if (worktreeState !== ".") {
    files.push({
      path: filePath,
      ...(oldPath === undefined ? {} : { oldPath }),
      code: worktreeState,
      group: "unstaged",
    });
  }
}

function parseRemotes(output: string): GitRemote[] {
  const remotes = new Map<string, { fetch?: string; push?: string }>();
  for (const line of output.split("\n")) {
    const match = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line);
    if (match === null) {
      continue;
    }
    const name = match[1] ?? "";
    const url = match[2] ?? "";
    const kind = match[3];
    const entry = remotes.get(name) ?? {};
    if (kind === "fetch") {
      entry.fetch = url;
    } else {
      entry.push = url;
    }
    remotes.set(name, entry);
  }
  return [...remotes.entries()].map(([name, entry]) => ({
    name,
    url: redactUserinfo(entry.fetch ?? entry.push ?? ""),
  }));
}

function operationFromPaths(root: string, output: string): Promise<GitOperation | null> {
  const paths = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const markers: Array<{ operation: GitOperation; indexes: number[] }> = [
    { operation: "merge", indexes: [0] },
    { operation: "cherry-pick", indexes: [1] },
    { operation: "revert", indexes: [2] },
    { operation: "rebase", indexes: [3, 4] },
  ];

  return (async () => {
    for (const marker of markers) {
      for (const index of marker.indexes) {
        const relative = paths[index];
        if (relative === undefined) {
          continue;
        }
        try {
          await access(path.isAbsolute(relative) ? relative : path.resolve(root, relative));
          return marker.operation;
        } catch {
          // Marker is absent.
        }
      }
    }
    return null;
  })();
}

/** Read-only and mutating git operations for a single application repository. */
export class GitService {
  readonly #workspaceRoot: string;
  readonly #gitBin: string;
  readonly #runner: GitRunner;
  readonly #sourceEnv: NodeJS.ProcessEnv;
  readonly #timeouts: GitTimeouts;
  readonly #mutationLocks = new Set<string>();
  readonly #remote: RunnerGitClient | undefined;
  #runtime?: GitRuntime;

  constructor(options: GitServiceOptions) {
    this.#workspaceRoot = options.workspaceRoot;
    this.#gitBin = options.gitBin ?? "git";
    this.#runner = options.runner ?? defaultRunner;
    this.#sourceEnv = options.env ?? process.env;
    this.#timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
    this.#remote = options.remote === undefined ? undefined : new RunnerGitClient(options.remote);
  }

  async resolveRepository(
    projectRoot: string,
    appPath: string,
    appId?: string,
  ): Promise<ResolvedRepository> {
    const candidate = path.isAbsolute(appPath) ? appPath : path.resolve(projectRoot, appPath);
    let appReal: string;
    try {
      appReal = await realpath(candidate);
    } catch {
      throw new GitError("missing_path", `application path not found: ${candidate}`);
    }

    let workspaceReal: string;
    try {
      workspaceReal = await realpath(this.#workspaceRoot);
    } catch {
      throw new GitError("missing_path", `workspace root not found: ${this.#workspaceRoot}`);
    }

    if (!isContained(workspaceReal, appReal)) {
      throw new GitError("outside_workspace", "application path is outside the workspace");
    }

    if (this.#remote !== undefined) {
      if (appId === undefined || appId.length === 0) {
        throw new GitError("invalid_input", "app id is required for runner-backed git");
      }
      return { root: appReal, appDir: appReal, appId };
    }

    const inside = await this.#run(
      appReal,
      ["rev-parse", "--is-inside-work-tree"],
      this.#timeouts.status,
    );
    if (inside.code !== 0 || inside.stdout.trim() !== "true") {
      throw new GitError("not_git", "application path is not a git working tree", {
        root: appReal,
      });
    }

    const toplevel = await this.#run(
      appReal,
      ["rev-parse", "--show-toplevel"],
      this.#timeouts.status,
    );
    if (toplevel.code !== 0) {
      throw new GitError("not_git", "application path is not a git working tree", {
        root: appReal,
      });
    }
    const toplevelPath = toplevel.stdout.replace(/\r?\n$/, "");
    let toplevelReal: string;
    try {
      toplevelReal = await realpath(toplevelPath);
    } catch {
      throw new GitError("not_git", "repository root cannot be resolved");
    }

    // Re-check containment after git reports its root so a symlinked or nested repo cannot escape.
    if (!isContained(workspaceReal, toplevelReal)) {
      throw new GitError("outside_workspace", "repository root is outside the workspace");
    }
    if (toplevelReal !== appReal) {
      throw new GitError("not_root", "application directory is not the repository root", {
        root: toplevelReal,
      });
    }

    return { root: toplevelReal, appDir: appReal };
  }

  /** Status for a registered application path; maps resolution failures to non-ok states. */
  async statusFor(projectRoot: string, appPath: string, appId?: string): Promise<GitStatus> {
    try {
      const resolved = await this.resolveRepository(projectRoot, appPath, appId);
      return await this.status(resolved);
    } catch (error) {
      if (error instanceof GitError) {
        if (error.code === "missing_path") {
          return { state: "missing", message: error.message };
        }
        if (error.code === "not_git") {
          return { state: "not_git", root: error.root, message: error.message };
        }
        if (error.code === "not_root") {
          return { state: "not_root", root: error.root, message: error.message };
        }
      }
      throw error;
    }
  }

  async status(resolved: ResolvedRepository): Promise<GitStatus> {
    if (this.#remote !== undefined) {
      const status = await this.#remote.status(resolved);
      if (status.state !== "ok") {
        throw new GitError(
          status.state === "not_git" || status.state === "not_root" ? status.state : "git_failed",
          status.message ?? "Repository status is unavailable.",
          { root: status.root ?? resolved.root },
        );
      }
      return status;
    }
    const root = resolved.root;
    const porcelain = await this.#run(
      root,
      [
        "-c",
        "core.quotePath=false",
        "status",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=all",
        "-z",
      ],
      this.#timeouts.status,
    );
    if (porcelain.code !== 0) {
      throw failureFromResult("git_failed", porcelain);
    }
    const parsed = parsePorcelainV2(porcelain.stdout);

    const branchOutput = await this.#run(
      root,
      ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
      this.#timeouts.status,
    );
    if (branchOutput.code !== 0) {
      throw failureFromResult("git_failed", branchOutput);
    }
    const names = branchOutput.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const current = parsed.branch.detached ? null : parsed.branch.name;
    const branches: GitBranch[] = [...names];
    if (current !== null && !names.includes(current)) {
      // An unborn branch is not listed by for-each-ref yet.
      branches.push(current);
    }

    const remotes = await this.#readRemotes(root, resolved.appDir);

    const lastCommit = await this.#readLastCommit(root);

    const operationOutput = await this.#run(
      root,
      [
        "rev-parse",
        "--git-path",
        "MERGE_HEAD",
        "--git-path",
        "CHERRY_PICK_HEAD",
        "--git-path",
        "REVERT_HEAD",
        "--git-path",
        "rebase-merge",
        "--git-path",
        "rebase-apply",
      ],
      this.#timeouts.status,
    );
    const operation =
      operationOutput.code === 0 ? await operationFromPaths(root, operationOutput.stdout) : null;

    const identityOutput = await this.#run(
      root,
      ["var", "GIT_AUTHOR_IDENT"],
      this.#timeouts.status,
    );
    const identity = { configured: identityOutput.code === 0 };

    return {
      state: "ok",
      root,
      branch: parsed.branch,
      upstream: parsed.upstream,
      clean: parsed.files.length === 0,
      files: parsed.files,
      branches,
      remotes,
      lastCommit,
      operation,
      conflicted: parsed.files.some((file) => file.group === "conflicted"),
      identity,
    };
  }

  async fetch(resolved: ResolvedRepository): Promise<GitActionResult> {
    const remote = this.#remote;
    if (remote !== undefined) {
      return this.#mutate(resolved, () => remote.fetch(resolved));
    }
    return this.#mutate(resolved, async () => {
      const remotes = await this.#safeRemoteNames(resolved);
      if (remotes.length === 0) {
        const result = await this.#run(
          resolved.root,
          ["fetch", "--all", "--prune"],
          this.#timeouts.fetch,
          remotes,
        );
        if (result.code !== 0) {
          throw remoteFailure("git_failed", result);
        }
        return this.#finish(resolved, () => "Fetched all remotes.");
      }
      let failure: GitCommandResult | undefined;
      for (const name of remotes) {
        const result = await this.#run(
          resolved.root,
          ["fetch", "--prune", "--upload-pack=git-upload-pack", name],
          this.#timeouts.fetch,
          remotes,
        );
        if (result.code !== 0 && failure === undefined) {
          failure = result;
        }
      }
      if (failure !== undefined) {
        throw remoteFailure("git_failed", failure);
      }
      return this.#finish(resolved, () => "Fetched all remotes.");
    });
  }

  async update(resolved: ResolvedRepository): Promise<GitActionResult> {
    const remote = this.#remote;
    if (remote !== undefined) {
      return this.#mutate(resolved, () => remote.update(resolved));
    }
    return this.#mutate(resolved, async () => {
      const before = await this.status(resolved);
      this.#guardOperation(before);
      if (before.branch?.detached === true) {
        throw new GitError("detached", "Detached HEAD. Switch to a branch before updating.");
      }
      if (before.upstream === null || before.upstream === undefined) {
        throw new GitError("no_upstream", "The current branch has no upstream.");
      }

      const remotes = await this.#safeRemoteNames(resolved);
      const result = await this.#run(
        resolved.root,
        ["pull", "--ff-only", "--upload-pack=git-upload-pack"],
        this.#timeouts.update,
        remotes,
      );
      if (result.code !== 0) {
        throw updateFailure(result);
      }
      return this.#finish(resolved, (status) => {
        const shortHash = status?.lastCommit?.shortHash;
        return shortHash === undefined ? "Branch updated." : `Branch updated to ${shortHash}.`;
      });
    });
  }

  async switchBranch(resolved: ResolvedRepository, branch: string): Promise<GitActionResult> {
    this.#validateBranchName(branch);
    const remote = this.#remote;
    if (remote !== undefined) {
      return this.#mutate(resolved, () => remote.switchBranch(resolved, branch));
    }
    return this.#mutate(resolved, async () => {
      const before = await this.status(resolved);
      this.#guardOperation(before);
      this.#validateBranchName(branch);

      const branches = await this.#localBranches(resolved.root);
      if (!branches.includes(branch)) {
        throw new GitError("branch_not_found", `Branch not found: ${branch}`);
      }

      const result = await this.#run(
        resolved.root,
        ["switch", "--", branch],
        this.#timeouts.mutation,
      );
      if (result.code !== 0) {
        if (/invalid reference|did not match any|no such branch/i.test(resultText(result))) {
          throw failureFromResult("branch_not_found", result);
        }
        throw failureFromResult("git_failed", result);
      }
      return this.#finish(resolved, () => `Switched to ${branch}.`);
    });
  }

  async commitAll(resolved: ResolvedRepository, message: string): Promise<GitActionResult> {
    const trimmed = this.#validateCommitMessage(message);
    const remote = this.#remote;
    if (remote !== undefined) {
      return this.#mutate(resolved, () => remote.commitAll(resolved, trimmed));
    }
    return this.#mutate(resolved, async () => {
      const before = await this.status(resolved);
      this.#guardOperation(before);
      if (before.branch?.detached === true) {
        throw new GitError("detached", "Detached HEAD. Switch to a branch before committing.");
      }
      if (before.identity?.configured !== true) {
        throw new GitError(
          "git_failed",
          "Set user.name and user.email in the repository or host git config before committing.",
        );
      }
      const files = before.files ?? [];
      const hasStaged = files.some((file) => file.group === "staged");
      const hasUntracked = files.some((file) => file.group === "untracked");
      if (!hasStaged && !hasUntracked) {
        throw new GitError("nothing_to_commit", "Nothing to commit.");
      }
      await this.#assertSigningDisabled(resolved.root);

      if (hasUntracked) {
        const listed = await this.#run(
          resolved.root,
          ["ls-files", "--others", "--exclude-standard", "-z"],
          this.#timeouts.status,
        );
        if (listed.code !== 0) {
          throw failureFromResult("git_failed", listed);
        }
        const untracked = listed.stdout.split("\0").filter((entry) => entry.length > 0);
        const batchSize = 100;
        for (let index = 0; index < untracked.length; index += batchSize) {
          const batch = untracked.slice(index, index + batchSize);
          const staged = await this.#run(
            resolved.root,
            ["--literal-pathspecs", "add", "--", ...batch],
            this.#timeouts.mutation,
          );
          if (staged.code !== 0) {
            const detail = staged.stderr.trim() || staged.stdout.trim();
            throw new GitError(
              "git_failed",
              redactAndTruncate(
                `Staging untracked files failed; untracked changes may remain staged.${detail.length > 0 ? ` ${detail}` : ""}`,
              ),
              { stderr: redactAndTruncate(detail) },
            );
          }
        }
      }

      const committed = await this.#run(
        resolved.root,
        ["commit", "-m", trimmed],
        this.#timeouts.mutation,
      );
      if (committed.code !== 0) {
        const text = resultText(committed);
        if (/nothing to commit|no changes added to commit|nothing added to commit/i.test(text)) {
          throw new GitError("nothing_to_commit", "Nothing to commit.");
        }
        const detail = committed.stderr.trim() || committed.stdout.trim();
        throw new GitError(
          "git_failed",
          redactAndTruncate(
            `Commit failed; changes remain staged.${detail.length > 0 ? ` ${detail}` : ""}`,
          ),
          { stderr: redactAndTruncate(detail) },
        );
      }

      // The commit already succeeded; never report an error that invites a duplicate commit.
      const commitInfo =
        (await this.#readCommitInfo(resolved.root)) ?? commitFromOutput(committed.stdout, trimmed);

      const result = await this.#finish(resolved, (status) => {
        const shortHash = status?.lastCommit?.shortHash ?? commitInfo.shortHash;
        return shortHash.length > 0 ? `Committed as ${shortHash}.` : "Commit created.";
      });
      return { ...result, commit: commitInfo };
    });
  }

  async push(resolved: ResolvedRepository): Promise<GitActionResult> {
    const remote = this.#remote;
    if (remote !== undefined) {
      return this.#mutate(resolved, () => remote.push(resolved));
    }
    return this.#mutate(resolved, async () => {
      const before = await this.status(resolved);
      const branch = before.branch;
      if (branch === undefined || branch.detached || branch.name === null) {
        throw new GitError("detached", "Detached HEAD. Switch to a branch before pushing.");
      }

      let args: string[];
      let upstreamName: string;
      if (before.upstream === null || before.upstream === undefined) {
        if (!(before.remotes ?? []).some((remote) => remote.name === "origin")) {
          throw new GitError("no_upstream", "The current branch has no upstream.");
        }
        args = ["push", "--receive-pack=git-receive-pack", "-u", "origin", branch.name];
        upstreamName = `origin/${branch.name}`;
      } else {
        args = ["push", "--receive-pack=git-receive-pack"];
        upstreamName = before.upstream.name;
      }

      const remotes = await this.#safeRemoteNames(resolved);
      const result = await this.#run(resolved.root, args, this.#timeouts.push, remotes);
      if (result.code !== 0) {
        throw remoteFailure("git_failed", result, "push_rejected");
      }
      return this.#finish(resolved, () => `Pushed to ${upstreamName}.`);
    });
  }

  async testConnection(
    resolved: ResolvedRepository,
    request: Pick<GitTestRequest, "kind" | "remote">,
  ): Promise<GitTestResult> {
    if (this.#remote !== undefined) {
      return this.#remote.test(resolved, request);
    }
    return this.#testConnectionLocal(resolved, request);
  }

  async #testConnectionLocal(
    resolved: ResolvedRepository,
    request: Pick<GitTestRequest, "kind" | "remote">,
  ): Promise<GitTestResult> {
    let remote = request.remote;
    if (remote === undefined) {
      const result = await this.#run(
        resolved.root,
        ["remote", "get-url", "origin"],
        this.#timeouts.status,
      );
      remote = result.stdout.trim();
      if (result.code !== 0 || remote.length === 0) {
        throw new GitError("missing_remote", "No remote is configured and no remote was given.");
      }
    }
    await validateRemoteUrl(remote, resolved.appDir);
    if (!remoteMatchesKind(remote, request.kind)) {
      throw new GitError(
        "credential_scheme_mismatch",
        "The remote scheme does not match the selected credential type.",
      );
    }
    const result = await this.#run(resolved.root, ["ls-remote", remote], TEST_LS_REMOTE_TIMEOUT);
    if (result.code !== 0) {
      throw remoteFailure("git_failed", result);
    }
    const parsed = parseLsRemote(result.stdout);
    const warnings = this.#testWarnings(request.kind);
    return {
      ok: true,
      kind: request.kind,
      remote: redactUserinfo(remote),
      refs: parsed.refs,
      ...(parsed.head === undefined ? {} : { head: parsed.head }),
      warnings,
    };
  }

  #testWarnings(kind: GitTestRequest["kind"]): string[] {
    if (kind !== "ssh") {
      return [];
    }
    const warnings: string[] = [];
    const credentialsDir = this.#sourceEnv.HANSE_CREDENTIALS_DIR?.trim();
    const knownHosts =
      credentialsDir === undefined ? undefined : path.join(credentialsDir, "known_hosts");
    const configured =
      knownHosts !== undefined && existsSync(knownHosts) && statSync(knownHosts).size > 0;
    if (!configured) {
      warnings.push(HOST_KEY_TOFU_WARNING);
    }
    const tmpdirPath = this.#sourceEnv.TMPDIR?.trim() || "/tmp";
    const learned = path.join(tmpdirPath, "hanse-known_hosts");
    if (!existsSync(learned)) {
      return warnings;
    }
    const fingerprints = spawnSync("ssh-keygen", ["-lf", learned], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: this.#sourceEnv.PATH ?? process.env.PATH ?? "/usr/bin:/bin" },
    });
    if (fingerprints.status !== 0) {
      return warnings;
    }
    for (const line of fingerprints.stdout.split("\n")) {
      const fingerprint = line.trim();
      if (fingerprint.length === 0) {
        continue;
      }
      warnings.push(fingerprint.slice(0, 300));
      if (warnings.length >= MAX_TEST_WARNINGS) {
        break;
      }
    }
    return warnings;
  }

  async #readRemotes(root: string, appDir: string): Promise<GitRemote[]> {
    const result = await this.#run(root, ["remote", "-v"], this.#timeouts.status);
    if (result.code !== 0) {
      throw failureFromResult("git_failed", result);
    }
    for (const line of result.stdout.split("\n")) {
      if (line.length === 0) {
        continue;
      }
      const match = /^(\S+)\t(.+) \((?:fetch|push)\)$/.exec(line);
      if (match === null) {
        throw new GitError(
          "invalid_remote",
          `Unparseable git remote entry: ${redactAndTruncate(line)}`,
        );
      }
      const name = match[1] ?? "";
      const url = match[2] ?? "";
      if (!isSafeRemoteName(name)) {
        throw new GitError("invalid_remote", `Unsafe git remote name: ${redactAndTruncate(name)}`);
      }
      await validateRemoteUrl(url, appDir);
    }
    return parseRemotes(result.stdout);
  }

  async #remoteNames(root: string): Promise<string[]> {
    const result = await this.#run(root, ["remote"], this.#timeouts.status);
    if (result.code !== 0) {
      throw failureFromResult("git_failed", result);
    }
    const names = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (const name of names) {
      if (!isSafeRemoteName(name)) {
        throw new GitError("invalid_remote", `Unsafe git remote name: ${redactAndTruncate(name)}`);
      }
    }
    return names;
  }

  async #safeRemoteNames(resolved: ResolvedRepository): Promise<string[]> {
    await this.#readRemotes(resolved.root, resolved.appDir);
    return this.#remoteNames(resolved.root);
  }

  #gitRuntime(): GitRuntime {
    if (this.#runtime !== undefined) {
      return this.#runtime;
    }
    const runtimeDir = createRuntimeDir("hanse-git-");
    const home = path.join(runtimeDir, "home");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    chmodSync(home, 0o700);

    const credentialsDir = this.#sourceEnv.HANSE_CREDENTIALS_DIR?.trim();
    if (credentialsDir !== undefined && credentialsDir.length > 0) {
      if (!path.isAbsolute(credentialsDir)) {
        throw new GitEnvError("HANSE_CREDENTIALS_DIR must be an absolute path.");
      }
      const sshCommand = shellQuote(path.join(credentialsDir, "ssh"));
      const askpass = path.join(credentialsDir, "askpass");
      const env = gitChildEnv({ source: this.#sourceEnv, home, sshCommand, askpass });
      env.GIT_CONFIG_GLOBAL = path.join(credentialsDir, "config");
      env.GIT_ASKPASS_REQUIRE = "force";
      env.HANSE_CREDENTIALS_DIR = credentialsDir;
      this.#runtime = { env, sshCommand, askpass };
      return this.#runtime;
    }

    // Fail closed without managed credentials: no ambient askpass or global config.
    const env = gitChildEnv({ source: this.#sourceEnv, home, sshCommand: "ssh", askpass: "" });
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_ASKPASS = "";
    this.#runtime = { env, sshCommand: "ssh", askpass: "" };
    return this.#runtime;
  }

  async #run(
    root: string,
    args: string[],
    timeout: number,
    remotes?: readonly string[],
  ): Promise<GitCommandResult> {
    let command: GitCommand;
    try {
      const runtime = this.#gitRuntime();
      command = {
        bin: this.#gitBin,
        args: [
          ...gitConfigArgs({
            sshCommand: runtime.sshCommand,
            askpass: runtime.askpass,
            remotes,
          }),
          ...args,
        ],
        cwd: root,
        timeout,
        env: { ...runtime.env },
        maxBuffer: MAX_BUFFER,
        killSignal: "SIGKILL",
      };
    } catch (error) {
      if (error instanceof GitEnvError) {
        throw new GitError("invalid_input", error.message);
      }
      throw runnerFailure(error);
    }
    try {
      return await this.#runner(command);
    } catch (error) {
      throw runnerFailure(error);
    }
  }

  async #mutate<T>(resolved: ResolvedRepository, action: () => Promise<T>): Promise<T> {
    const key = resolved.root;
    if (this.#mutationLocks.has(key)) {
      throw new GitError("busy", "Another git operation is already running for this repository.");
    }
    this.#mutationLocks.add(key);
    try {
      if (this.#remote === undefined) {
        await this.#assertNoIndexLock(resolved.root);
      }
      return await action();
    } finally {
      this.#mutationLocks.delete(key);
    }
  }

  async #assertNoIndexLock(root: string): Promise<void> {
    const lockPath = await this.#gitPath(root, "index.lock");
    try {
      await access(lockPath);
    } catch {
      return;
    }
    throw new GitError("git_locked", "Another git process is using this repository.");
  }

  async #gitPath(root: string, name: string): Promise<string> {
    const result = await this.#run(root, ["rev-parse", "--git-path", name], this.#timeouts.status);
    if (result.code !== 0) {
      throw failureFromResult("git_failed", result);
    }
    const value = result.stdout.replace(/\r?\n$/, "");
    return path.isAbsolute(value) ? value : path.resolve(root, value);
  }

  async #readLastCommit(root: string): Promise<GitLastCommit | null> {
    const result = await this.#run(
      root,
      ["log", "-1", "--format=%H%x00%h%x00%s%x00%an%x00%cI"],
      this.#timeouts.status,
    );
    if (result.code !== 0) {
      const text = resultText(result);
      if (
        result.code === 128 &&
        /does not have any commits yet|unknown revision|bad revision|needed a single revision/i.test(
          text,
        )
      ) {
        return null;
      }
      throw failureFromResult("git_failed", result);
    }
    const fields = result.stdout.replace(/\r?\n$/, "").split("\0");
    if (fields.length !== 5) {
      throw new GitError("git_failed", "Unexpected git log output.");
    }
    const [hash, shortHash, subject, author, committedAt] = fields;
    if (
      hash === undefined ||
      shortHash === undefined ||
      subject === undefined ||
      author === undefined ||
      committedAt === undefined
    ) {
      throw new GitError("git_failed", "Unexpected git log output.");
    }
    return { hash, shortHash, subject, author, committedAt };
  }

  async #readCommitInfo(root: string): Promise<GitCommitInfo | null> {
    const result = await this.#run(
      root,
      ["log", "-1", "--format=%H%x00%h%x00%s"],
      this.#timeouts.mutation,
    );
    if (result.code !== 0) {
      return null;
    }
    const fields = result.stdout.replace(/\r?\n$/, "").split("\0");
    if (fields.length !== 3) {
      return null;
    }
    const [hash, shortHash, subject] = fields;
    if (hash === undefined || shortHash === undefined || subject === undefined) {
      return null;
    }
    return { hash, shortHash, subject };
  }

  async #localBranches(root: string): Promise<string[]> {
    const result = await this.#run(
      root,
      ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
      this.#timeouts.status,
    );
    if (result.code !== 0) {
      throw failureFromResult("git_failed", result);
    }
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  async #assertSigningDisabled(root: string): Promise<void> {
    const result = await this.#run(
      root,
      ["config", "--bool", "commit.gpgsign"],
      this.#timeouts.status,
    );
    if (result.code === 0 && result.stdout.trim() === "true") {
      throw new GitError("git_failed", "Commit signing is enabled; commit from the IDE.");
    }
  }

  #validateBranchName(branch: string): void {
    if (branch.length === 0 || branch.startsWith("-") || hasControlChars(branch, false)) {
      throw new GitError("branch_not_found", "Invalid branch name.");
    }
  }

  #validateCommitMessage(message: string): string {
    const trimmed = message.trim();
    if (trimmed.length === 0 || Array.from(trimmed).length > 4000) {
      throw new GitError("invalid_input", "Commit message must be 1-4000 characters.");
    }
    if (hasControlChars(trimmed, true)) {
      throw new GitError("invalid_input", "Commit message contains control characters.");
    }
    return trimmed;
  }

  #guardOperation(status: GitStatus): void {
    if (status.operation !== null && status.operation !== undefined) {
      throw new GitError(
        "operation_in_progress",
        "Finish or abort the in-progress git operation in the IDE.",
      );
    }
    if (status.conflicted === true) {
      throw new GitError("conflicts", "Resolve conflicts in the IDE before continuing.");
    }
  }

  async #finish(
    resolved: ResolvedRepository,
    buildMessage: (status: GitStatus | null) => string,
  ): Promise<GitActionResult> {
    let status: GitStatus | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        status = await this.status(resolved);
        break;
      } catch {
        status = null;
      }
    }
    const message = buildMessage(status);
    if (status !== null) {
      return { status, message };
    }
    return { status: null, message, warning: "Action completed; refresh status." };
  }
}

function commitFromOutput(output: string, message: string): GitCommitInfo {
  const summary = output.split("\n").find((line) => line.startsWith("["));
  const match = summary === undefined ? null : /\[[^\]]*?([0-9a-f]{7,40})\]/.exec(summary);
  const shortHash = match?.[1] ?? "";
  return { hash: shortHash, shortHash, subject: message.split("\n")[0] ?? "" };
}

const SCP_LIKE_REMOTE = /^[^@\s:/]+@[^:\s/]+:\S+$/;

function remoteMatchesKind(remote: string, kind: GitTestRequest["kind"]): boolean {
  const lower = remote.toLowerCase();
  if (kind === "https") {
    return lower.startsWith("https://");
  }
  return lower.startsWith("ssh://") || SCP_LIKE_REMOTE.test(remote);
}

function parseLsRemote(output: string): { refs: number; head?: string } {
  let refs = 0;
  let head: string | undefined;
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    refs += 1;
    const tab = trimmed.indexOf("\t");
    if (tab > 0 && trimmed.slice(tab + 1) === "HEAD") {
      head = trimmed.slice(0, tab);
    }
  }
  return { refs, ...(head === undefined ? {} : { head }) };
}

function remoteFailure(
  fallback: GitErrorCode,
  result: GitCommandResult,
  rejectedCode?: GitErrorCode,
): GitError {
  if (looksLikeAuthFailure(result)) {
    return failureFromResult("auth_failed", result);
  }
  if (
    rejectedCode !== undefined &&
    /rejected|non-fast-forward|fetch first|failed to push/i.test(resultText(result))
  ) {
    return failureFromResult(rejectedCode, result);
  }
  return failureFromResult(fallback, result);
}

function updateFailure(result: GitCommandResult): GitError {
  if (looksLikeAuthFailure(result)) {
    return failureFromResult("auth_failed", result);
  }
  if (
    /would be overwritten|please commit your changes or stash them|local changes/i.test(
      resultText(result),
    )
  ) {
    return failureFromResult("worktree_dirty", result);
  }
  if (/not possible to fast-forward|divergent branches|have diverged/i.test(resultText(result))) {
    return failureFromResult("diverged", result);
  }
  return failureFromResult("git_failed", result);
}
