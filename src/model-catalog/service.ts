import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import type { Logger } from "../logging/logger.js";
import { normalizeCatalog, normalizeEtag, parseStoredCatalog } from "./normalize.js";
import {
  CATALOG_CACHE_VERSION,
  CATALOG_MAX_BYTES,
  CATALOG_RETRY_MS,
  CATALOG_TIMEOUT_MS,
  CATALOG_TTL_MS,
  type CatalogProvider,
  type CatalogView,
  type ModelCatalogSource,
  type StoredCatalog,
} from "./types.js";

export interface ModelCatalogServiceOptions {
  cacheFile: string;
  url: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: Pick<Logger, "warn">;
}

interface Snapshot {
  readonly source: string;
  readonly etag: string | null;
  readonly fetchedAt: string;
  readonly checkedAt: string;
  readonly checkedAtMs: number;
  readonly providers: CatalogProvider[];
}

type CacheReadResult =
  | { kind: "missing" }
  | { kind: "invalid"; reason: string }
  | { kind: "ok"; bytes: Uint8Array };

class CatalogFetchFailure extends Error {
  readonly kind: string;

  constructor(kind: string) {
    super(kind);
    this.name = "CatalogFetchFailure";
    this.kind = kind;
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
  );
}

function failureKind(error: unknown): string {
  if (error instanceof CatalogFetchFailure) return error.kind;
  if (typeof error === "object" && error !== null) {
    const name = (error as { name?: unknown }).name;
    if (name === "TimeoutError") return "timeout";
    if (name === "AbortError") return "aborted";
  }
  return "network";
}

function abortKind(signal: AbortSignal): string {
  const reason = signal.reason;
  if (typeof reason === "object" && reason !== null) {
    const name = (reason as { name?: unknown }).name;
    if (name === "TimeoutError") return "timeout";
  }
  return "aborted";
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readBoundedBody(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  const body = response.body;
  if (body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > CATALOG_MAX_BYTES) {
      throw new CatalogFetchFailure("response_too_large");
    }
    return bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cancelled = false;
  const cancel = async (): Promise<void> => {
    if (cancelled) return;
    cancelled = true;
    try {
      await reader.cancel();
    } catch {
      // The response body is already closed or errored; nothing else to release.
    }
  };

  try {
    for (;;) {
      if (signal.aborted) {
        await cancel();
        throw new CatalogFetchFailure(abortKind(signal));
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > CATALOG_MAX_BYTES) {
        await cancel();
        throw new CatalogFetchFailure("response_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    await cancel();
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released after cancel; ignore.
    }
  }
  return concatChunks(chunks, total);
}

async function discardResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort release of an unread response body.
  }
}

function readCacheFile(file: string): CacheReadResult {
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    return isMissing(error) ? { kind: "missing" } : { kind: "invalid", reason: "read_failed" };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { kind: "invalid", reason: "not_file" };
    if (stat.size > CATALOG_MAX_BYTES) return { kind: "invalid", reason: "oversized" };
    const chunks: Uint8Array[] = [];
    const buffer = new Uint8Array(64 * 1024);
    let total = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += read;
      if (total > CATALOG_MAX_BYTES) return { kind: "invalid", reason: "oversized" };
      chunks.push(buffer.slice(0, read));
    }
    return { kind: "ok", bytes: concatChunks(chunks, total) };
  } catch {
    return { kind: "invalid", reason: "read_failed" };
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Descriptor already closed; ignore.
    }
  }
}

function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    if (written <= 0) throw new Error("short cache write");
    offset += written;
  }
}

function writeCacheAtomic(cacheFile: string, stored: StoredCatalog): void {
  const directory = path.dirname(cacheFile);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const payload = new TextEncoder().encode(JSON.stringify(stored));
  if (payload.byteLength > CATALOG_MAX_BYTES) {
    throw new Error("catalog cache payload exceeds the size limit");
  }
  const tempFile = path.join(directory, `.model-catalog.${process.pid}.${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tempFile, "wx", 0o600);
    writeAll(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tempFile, cacheFile);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Descriptor already closed; ignore.
      }
    }
    try {
      rmSync(tempFile, { force: true });
    } catch {
      // Best-effort temp cleanup; the next write uses a fresh name.
    }
    throw error;
  }
  try {
    const dirFd = openSync(directory, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    // Directory fsync is best-effort on filesystems that reject it.
  }
}

function toStored(snapshot: Snapshot): StoredCatalog {
  return {
    version: CATALOG_CACHE_VERSION,
    source: snapshot.source,
    etag: snapshot.etag,
    fetchedAt: snapshot.fetchedAt,
    checkedAt: snapshot.checkedAt,
    providers: snapshot.providers,
  };
}

function unavailableView(): CatalogView {
  return { status: "unavailable", updatedAt: null, providers: [] };
}

/**
 * Lazily cached upstream model catalog with a durable on-disk snapshot.
 *
 * No I/O or timers run in the constructor: the first `snapshot()` loads the cache and may await
 * one bounded refresh. Expected fetch, parse, cache, and backoff failures resolve to a documented
 * `CatalogView` and never reject through `snapshot()`.
 */
export class ModelCatalogService implements ModelCatalogSource {
  readonly #cacheFile: string;
  readonly #url: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #logger: Pick<Logger, "warn"> | undefined;
  readonly #stopController = new AbortController();
  #stopped = false;
  #cacheLoaded = false;
  #snapshot: Snapshot | null = null;
  #nextAttemptAt: number | null = null;
  #pending: Promise<void> | null = null;

  constructor(options: ModelCatalogServiceOptions) {
    this.#cacheFile = options.cacheFile;
    this.#url = options.url;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#logger = options.logger;
  }

  async snapshot(): Promise<CatalogView> {
    try {
      this.#ensureCacheLoaded();
      const now = this.#now();
      const snapshot = this.#snapshot;
      if (snapshot !== null) {
        if (now - snapshot.checkedAtMs < CATALOG_TTL_MS) {
          return {
            status: "fresh",
            updatedAt: snapshot.fetchedAt,
            providers: snapshot.providers,
          };
        }
        const view: CatalogView = {
          status: "stale",
          updatedAt: snapshot.fetchedAt,
          providers: snapshot.providers,
        };
        if (!this.#stopped && (this.#nextAttemptAt === null || now >= this.#nextAttemptAt)) {
          void this.#startRefresh();
        }
        return view;
      }
      if (this.#stopped) return unavailableView();
      if (this.#nextAttemptAt !== null && now < this.#nextAttemptAt) {
        return unavailableView();
      }
      await this.#startRefresh();
      const after = this.#snapshot;
      if (after === null) return unavailableView();
      const afterNow = this.#now();
      return {
        status: afterNow - after.checkedAtMs < CATALOG_TTL_MS ? "fresh" : "stale",
        updatedAt: after.fetchedAt,
        providers: after.providers,
      };
    } catch {
      return unavailableView();
    }
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#stopController.abort();
  }

  #warn(event: string, fields: Record<string, unknown>): void {
    try {
      this.#logger?.warn(event, fields);
    } catch {
      // Logging must never turn a catalog failure into a rejected snapshot.
    }
  }

  #warnCacheInvalid(reason: string): void {
    this.#warn("model_catalog_cache_invalid", { reason });
  }

  #ensureCacheLoaded(): void {
    if (this.#cacheLoaded) return;
    this.#cacheLoaded = true;
    try {
      this.#loadCache();
    } catch {
      this.#warnCacheInvalid("read_failed");
    }
  }

  #loadCache(): void {
    const result = readCacheFile(this.#cacheFile);
    if (result.kind === "missing") return;
    if (result.kind === "invalid") {
      this.#warnCacheInvalid(result.reason);
      return;
    }
    let raw: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(result.bytes);
      raw = JSON.parse(text) as unknown;
    } catch {
      this.#warnCacheInvalid("parse_failed");
      return;
    }
    const stored = parseStoredCatalog(raw, this.#url, this.#now());
    if (stored === undefined) {
      this.#warnCacheInvalid("schema_invalid");
      return;
    }
    this.#snapshot = {
      source: stored.source,
      etag: stored.etag,
      fetchedAt: stored.fetchedAt,
      checkedAt: stored.checkedAt,
      checkedAtMs: Date.parse(stored.checkedAt),
      providers: stored.providers,
    };
  }

  #startRefresh(): Promise<void> {
    const existing = this.#pending;
    if (existing !== null) return existing;
    if (this.#stopped) return Promise.resolve();
    let pending: Promise<void> | null = null;
    const clear = (): void => {
      if (pending !== null && this.#pending === pending) this.#pending = null;
    };
    pending = this.#refresh().then(clear, clear);
    this.#pending = pending;
    return pending;
  }

  #fail(fields: Record<string, unknown>): void {
    this.#nextAttemptAt = this.#now() + CATALOG_RETRY_MS;
    this.#warn("model_catalog_fetch_failed", fields);
  }

  #persist(snapshot: Snapshot): void {
    try {
      writeCacheAtomic(this.#cacheFile, toStored(snapshot));
    } catch {
      this.#warn("model_catalog_cache_write_failed", { url: this.#url });
    }
  }

  async #refresh(): Promise<void> {
    try {
      const signal = AbortSignal.any([
        AbortSignal.timeout(CATALOG_TIMEOUT_MS),
        this.#stopController.signal,
      ]);
      const headers: Record<string, string> = { Accept: "application/json" };
      const current = this.#snapshot;
      if (current !== null && current.etag !== null) {
        headers["If-None-Match"] = current.etag;
      }
      const response = await this.#fetch(this.#url, {
        method: "GET",
        headers,
        redirect: "error",
        signal,
      });
      if (this.#stopped) {
        await discardResponse(response);
        return;
      }
      if (response.status === 304) {
        await discardResponse(response);
        if (this.#stopped) return;
        const snapshot = this.#snapshot;
        if (snapshot === null) {
          this.#fail({ url: this.#url, status: 304 });
          return;
        }
        const nowMs = this.#now();
        const checkedAt = new Date(nowMs).toISOString();
        const next: Snapshot = { ...snapshot, checkedAt, checkedAtMs: nowMs };
        this.#snapshot = next;
        this.#nextAttemptAt = null;
        this.#persist(next);
        return;
      }
      if (response.status !== 200) {
        await discardResponse(response);
        if (this.#stopped) return;
        this.#fail({ url: this.#url, status: response.status });
        return;
      }

      const bytes = await readBoundedBody(response, signal);
      if (this.#stopped) return;
      let raw: unknown;
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        raw = JSON.parse(text) as unknown;
      } catch {
        this.#fail({ url: this.#url, status: 200, error: "invalid_json" });
        return;
      }
      let normalized: ReturnType<typeof normalizeCatalog>;
      try {
        normalized = normalizeCatalog(raw);
      } catch {
        this.#fail({ url: this.#url, status: 200, error: "invalid_catalog" });
        return;
      }
      if (this.#stopped) return;
      if (normalized.skippedProviders > 0 || normalized.skippedModels > 0) {
        this.#warn("model_catalog_invalid", {
          skippedProviders: normalized.skippedProviders,
          skippedModels: normalized.skippedModels,
        });
      }
      const nowMs = this.#now();
      const timestamp = new Date(nowMs).toISOString();
      const next: Snapshot = {
        source: this.#url,
        etag: normalizeEtag(response.headers.get("etag")),
        fetchedAt: timestamp,
        checkedAt: timestamp,
        checkedAtMs: nowMs,
        providers: normalized.providers,
      };
      this.#snapshot = next;
      this.#nextAttemptAt = null;
      this.#persist(next);
    } catch (error) {
      if (this.#stopped) return;
      this.#fail({ url: this.#url, error: failureKind(error) });
    }
  }
}
