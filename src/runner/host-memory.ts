import { readFileSync } from "node:fs";
import type { RuntimeHostStats } from "../agent/protocol.js";

const TRACKED_KEYS = new Set([
  "MemTotal",
  "MemAvailable",
  "MemFree",
  "Buffers",
  "Cached",
  "SReclaimable",
  "Shmem",
  "SwapTotal",
  "SwapFree",
]);

function parseKib(value: string): number | undefined {
  const match = /^\s*([0-9]+)\s+kB\s*$/.exec(value);
  if (match === null) return undefined;
  const kib = Number(match[1]);
  if (!Number.isSafeInteger(kib) || kib < 0) return undefined;
  const bytes = kib * 1024;
  return Number.isSafeInteger(bytes) ? bytes : undefined;
}

/** Parse Linux `/proc/meminfo` into host totals; missing or malformed required fields yield undefined. */
export function parseHostMeminfo(text: string): RuntimeHostStats | undefined {
  const fields = new Map<string, number>();
  for (const line of text.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!TRACKED_KEYS.has(key)) continue;
    if (fields.has(key)) return undefined;
    const bytes = parseKib(line.slice(separator + 1));
    if (bytes === undefined) return undefined;
    fields.set(key, bytes);
  }

  const totalBytes = fields.get("MemTotal");
  if (totalBytes === undefined || totalBytes <= 0) return undefined;

  let availableBytes = fields.get("MemAvailable");
  if (availableBytes === undefined) {
    const memFree = fields.get("MemFree");
    const buffers = fields.get("Buffers");
    const cached = fields.get("Cached");
    const reclaimable = fields.get("SReclaimable");
    const shmem = fields.get("Shmem");
    if (
      memFree === undefined ||
      buffers === undefined ||
      cached === undefined ||
      reclaimable === undefined ||
      shmem === undefined
    ) {
      return undefined;
    }
    availableBytes = Math.max(0, memFree + buffers + cached + reclaimable - shmem);
  }
  availableBytes = Math.min(availableBytes, totalBytes);

  const swapTotal = fields.get("SwapTotal");
  const swapFree = fields.get("SwapFree");
  let swapTotalBytes = 0;
  let swapFreeBytes = 0;
  if (swapTotal !== undefined || swapFree !== undefined) {
    if (swapTotal === undefined || swapFree === undefined) return undefined;
    swapTotalBytes = swapTotal;
    swapFreeBytes = Math.min(swapFree, swapTotalBytes);
  }

  const freeBytes = fields.get("MemFree");
  const buffersBytes = fields.get("Buffers");
  const cachedBytes = fields.get("Cached");
  const reclaimableBytes = fields.get("SReclaimable");
  const shmemBytes = fields.get("Shmem");
  return {
    totalBytes,
    availableBytes,
    swapTotalBytes,
    swapFreeBytes,
    ...(freeBytes === undefined ? {} : { freeBytes }),
    ...(buffersBytes === undefined ? {} : { buffersBytes }),
    ...(cachedBytes === undefined ? {} : { cachedBytes }),
    ...(reclaimableBytes === undefined ? {} : { reclaimableBytes }),
    ...(shmemBytes === undefined ? {} : { shmemBytes }),
  };
}

/** Read and parse a meminfo file; any read or parse failure is unavailable (undefined). */
export function readHostMeminfo(filePath: string): RuntimeHostStats | undefined {
  try {
    return parseHostMeminfo(readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}
