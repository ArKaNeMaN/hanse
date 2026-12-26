import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BYTES = 64 * 1024;

export interface BoundedFilePreview {
  readonly content: string;
  readonly truncated: boolean;
}

function readAll(fd: number, maxBytes: number): Buffer | null {
  const buffer = Buffer.alloc(maxBytes + 1);
  let total = 0;
  while (total < buffer.length) {
    let read: number;
    try {
      read = readSync(fd, buffer, total, buffer.length - total, null);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EINTR") continue;
      return null;
    }
    if (read <= 0) break;
    total += read;
  }
  return buffer.subarray(0, total);
}

/**
 * Read a bounded regular file inside an application directory without following symlinks at any
 * path component. Returns null on any failure or unsupported platform primitive.
 */
export function readBoundedAppFile(
  appRoot: string,
  candidatePath: string,
  maxBytes = DEFAULT_MAX_BYTES,
): BoundedFilePreview | null {
  if (
    typeof constants.O_NOFOLLOW !== "number" ||
    typeof constants.O_DIRECTORY !== "number" ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 0
  ) {
    return null;
  }
  let rootReal: string;
  let candidateReal: string;
  try {
    rootReal = realpathSync(appRoot);
    candidateReal = realpathSync(candidatePath);
  } catch {
    return null;
  }
  const relative = path.relative(rootReal, candidateReal);
  if (
    relative.length === 0 ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null;
  }
  const components = relative.split(path.sep).filter((part) => part.length > 0);
  if (components.length === 0 || components.some((part) => part === "." || part === "..")) {
    return null;
  }

  let dirFd: number | undefined;
  let fileFd: number | undefined;
  try {
    dirFd = openSync(rootReal, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    for (let index = 0; index < components.length; index += 1) {
      const part = components[index];
      if (part === undefined || part.length === 0) return null;
      const last = index === components.length - 1;
      let nextFd: number;
      try {
        nextFd = openSync(
          `/proc/self/fd/${dirFd}/${part}`,
          constants.O_RDONLY | (last ? 0 : constants.O_DIRECTORY) | constants.O_NOFOLLOW,
        );
      } catch {
        return null;
      }
      if (last) {
        fileFd = nextFd;
      } else {
        closeSync(dirFd);
        dirFd = nextFd;
      }
    }
    if (fileFd === undefined) return null;
    const stat = fstatSync(fileFd);
    if (!stat.isFile()) return null;
    const bytes = readAll(fileFd, maxBytes);
    if (bytes === null) return null;
    const truncated = bytes.length > maxBytes;
    const content = new TextDecoder("utf-8", { fatal: false }).decode(
      bytes.subarray(0, Math.min(bytes.length, maxBytes)),
    );
    return { content, truncated };
  } catch {
    return null;
  } finally {
    if (fileFd !== undefined) {
      try {
        closeSync(fileFd);
      } catch {
        // best effort
      }
    }
    if (dirFd !== undefined) {
      try {
        closeSync(dirFd);
      } catch {
        // best effort
      }
    }
  }
}
