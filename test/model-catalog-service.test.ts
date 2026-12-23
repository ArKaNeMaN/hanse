import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_MAX_BYTES,
  CATALOG_RETRY_MS,
  CATALOG_TTL_MS,
  type CatalogProvider,
  type CatalogView,
  MODELS_DEV_URL,
  ModelCatalogService,
  resolveModelCatalogConfig,
  type StoredCatalog,
} from "../src/model-catalog/index.js";

const CATALOG_URL = "https://catalog.example.test/api.json";
const T0 = Date.parse("2026-12-23T12:00:00.000Z");

interface RecordedFetch {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response> | Response,
): { calls: RecordedFetch[]; fetchImpl: typeof fetch } {
  const calls: RecordedFetch[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, fetchImpl };
}

function modelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Model",
    limit: { context: 1000, output: 500 },
    ...overrides,
  };
}

function catalogJson(): Record<string, unknown> {
  return {
    test: {
      name: "Test Provider",
      models: { m: modelJson({ name: "Test Model" }) },
    },
  };
}

function jsonResponse(body: unknown, options: { status?: number; etag?: string } = {}): Response {
  const headers = new Headers();
  if (options.etag !== undefined) headers.set("etag", options.etag);
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  });
}

function storedProvider(overrides: Record<string, unknown> = {}): CatalogProvider {
  return {
    id: "cached",
    name: "Cached Provider",
    models: [
      {
        id: "cached-model",
        name: "Cached Model",
        context: 1000,
        output: 500,
        attachment: false,
        reasoning: false,
        toolCall: false,
      },
    ],
    ...overrides,
  } as CatalogProvider;
}

function storedCatalog(overrides: Partial<StoredCatalog> = {}): StoredCatalog {
  return {
    version: 1,
    source: CATALOG_URL,
    etag: 'W/"cached"',
    fetchedAt: new Date(T0 - 1000).toISOString(),
    checkedAt: new Date(T0).toISOString(),
    providers: [storedProvider()],
    ...overrides,
  };
}

function cacheJson(file: string): StoredCatalog {
  return JSON.parse(readFileSync(file, "utf8")) as StoredCatalog;
}

function writeCache(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

function headerValue(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function expectUnavailable(view: CatalogView): void {
  expect(view).toEqual({ status: "unavailable", updatedAt: null, providers: [] });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("resolveModelCatalogConfig", () => {
  it("defaults when the environment value is absent or empty", () => {
    const warn = vi.fn();
    expect(resolveModelCatalogConfig({}, warn)).toEqual({ url: MODELS_DEV_URL });
    expect(resolveModelCatalogConfig({ HANSE_MODEL_CATALOG_URL: "   " }, warn)).toEqual({
      url: MODELS_DEV_URL,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts absolute http/https overrides without credentials", () => {
    const warn = vi.fn();
    for (const value of [
      "https://catalog.example.test/api.json",
      "http://127.0.0.1:8080/catalog.json",
      "  https://catalog.example.test/v2/api.json  ",
    ]) {
      expect(resolveModelCatalogConfig({ HANSE_MODEL_CATALOG_URL: value }, warn)).toEqual({
        url: value.trim(),
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns and falls back for invalid overrides", () => {
    const invalid = [
      "not-a-url",
      "/relative/api.json",
      "ftp://catalog.example.test/api.json",
      "file:///tmp/catalog.json",
      "https://user:pass@catalog.example.test/api.json",
      "https://user@catalog.example.test/api.json",
      "https://",
    ];
    for (const value of invalid) {
      const warn = vi.fn();
      expect(resolveModelCatalogConfig({ HANSE_MODEL_CATALOG_URL: value }, warn)).toEqual({
        url: MODELS_DEV_URL,
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("model_catalog_config_invalid", {
        variable: "HANSE_MODEL_CATALOG_URL",
        fallback: MODELS_DEV_URL,
      });
    }
  });
});

describe("ModelCatalogService", () => {
  let tempDir: string;
  let cacheFile: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "hanse-model-catalog-"));
    cacheFile = path.join(tempDir, "state", "hanse", "model-catalog.json");
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("does not perform I/O or fetch in the constructor", () => {
    const { calls, fetchImpl } = fakeFetch(() => {
      throw new Error("unexpected fetch");
    });
    const logger = { warn: vi.fn() };
    new ModelCatalogService({
      cacheFile: path.join(tempDir, "missing", "cache.json"),
      url: CATALOG_URL,
      fetchImpl,
      logger,
    });
    expect(calls).toHaveLength(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("serves a fresh cache without network and revalidates at the exact TTL boundary", async () => {
    writeCache(cacheFile, storedCatalog());
    let clock = T0 + CATALOG_TTL_MS - 1;
    const deferred = new Promise<Response>(() => {});
    const { calls, fetchImpl } = fakeFetch(() => deferred);
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    const fresh = await service.snapshot();
    expect(fresh).toEqual({
      status: "fresh",
      updatedAt: storedCatalog().fetchedAt,
      providers: storedCatalog().providers,
    });
    expect(calls).toHaveLength(0);
    expect(logger.warn).not.toHaveBeenCalled();

    clock = T0 + CATALOG_TTL_MS;
    const stale = await service.snapshot();
    expect(stale.status).toBe("stale");
    expect(stale.updatedAt).toBe(storedCatalog().fetchedAt);
    expect(stale.providers).toEqual(storedCatalog().providers);
    expect(calls).toHaveLength(1);
  });

  it("returns stale immediately, single-flights background refresh, and replaces on 200", async () => {
    writeCache(
      cacheFile,
      storedCatalog({
        checkedAt: new Date(T0 - CATALOG_TTL_MS).toISOString(),
      }),
    );
    const clock = T0;
    let resolveFetch: ((response: Response) => void) | undefined;
    const deferred = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const { calls, fetchImpl } = fakeFetch(() => deferred);
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    const first = await service.snapshot();
    expect(first.status).toBe("stale");
    expect(first.providers).toEqual(storedCatalog().providers);
    expect(calls).toHaveLength(1);
    const second = await service.snapshot();
    expect(second.status).toBe("stale");
    expect(calls).toHaveLength(1);

    const init = calls[0]?.init;
    expect(calls[0]?.url).toBe(CATALOG_URL);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(headerValue(init, "accept")).toBe("application/json");
    expect(headerValue(init, "if-none-match")).toBe('W/"cached"');

    expect(resolveFetch).toBeDefined();
    resolveFetch?.(jsonResponse(catalogJson(), { etag: '"next"' }));
    await flush();

    const refreshed = await service.snapshot();
    expect(refreshed).toEqual({
      status: "fresh",
      updatedAt: new Date(clock).toISOString(),
      providers: [
        {
          id: "test",
          name: "Test Provider",
          models: [
            {
              id: "m",
              name: "Test Model",
              context: 1000,
              output: 500,
              attachment: false,
              reasoning: false,
              toolCall: false,
            },
          ],
        },
      ],
    });
    expect(logger.warn).not.toHaveBeenCalled();
    const persisted = cacheJson(cacheFile);
    expect(persisted).toMatchObject({
      version: 1,
      source: CATALOG_URL,
      etag: '"next"',
      fetchedAt: new Date(clock).toISOString(),
      checkedAt: new Date(clock).toISOString(),
    });
    expect(persisted.providers).toEqual(refreshed.providers);
  });

  it("fetches a first snapshot, persists atomically with 0600/0700 permissions, and reloads it", async () => {
    const clock = T0;
    const { calls, fetchImpl } = fakeFetch((url, init) => {
      expect(url).toBe(CATALOG_URL);
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      expect(headerValue(init, "if-none-match")).toBeNull();
      return jsonResponse(catalogJson(), { etag: '"v1"' });
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    const view = await service.snapshot();
    expect(view.status).toBe("fresh");
    expect(view.updatedAt).toBe(new Date(clock).toISOString());
    expect(view.providers[0]?.id).toBe("test");
    expect(calls).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();

    const persisted = cacheJson(cacheFile);
    expect(persisted).toMatchObject({
      version: 1,
      source: CATALOG_URL,
      etag: '"v1"',
      fetchedAt: new Date(clock).toISOString(),
      checkedAt: new Date(clock).toISOString(),
    });
    expect(persisted.providers).toEqual(view.providers);
    expect(statSync(cacheFile).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(cacheFile)).mode & 0o777).toBe(0o700);
    expect(readdirSync(path.dirname(cacheFile))).toEqual(["model-catalog.json"]);

    const reloadedFetch = fakeFetch(() => {
      throw new Error("fresh cache must not fetch");
    });
    const reloaded = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: reloadedFetch.fetchImpl,
      now: () => clock + 1,
    });
    expect(await reloaded.snapshot()).toEqual(view);
    expect(reloadedFetch.calls).toHaveLength(0);
  });

  it("persists checkedAt on a 304 without changing fetchedAt, etag, or providers", async () => {
    const fetchedAt = new Date(T0 - 5000).toISOString();
    writeCache(
      cacheFile,
      storedCatalog({
        etag: 'W/"stable"',
        fetchedAt,
        checkedAt: new Date(T0 - CATALOG_TTL_MS).toISOString(),
      }),
    );
    const clock = T0;
    const { calls, fetchImpl } = fakeFetch((_url, init) => {
      expect(headerValue(init, "if-none-match")).toBe('W/"stable"');
      return new Response(null, { status: 304 });
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    const stale = await service.snapshot();
    expect(stale.status).toBe("stale");
    await flush();

    const refreshed = await service.snapshot();
    expect(refreshed).toEqual({
      status: "fresh",
      updatedAt: fetchedAt,
      providers: storedCatalog().providers,
    });
    expect(calls).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(cacheJson(cacheFile)).toMatchObject({
      source: CATALOG_URL,
      etag: 'W/"stable"',
      fetchedAt,
      checkedAt: new Date(clock).toISOString(),
      providers: storedCatalog().providers,
    });
  });

  it("discards a cache from another source and does not reuse its etag", async () => {
    writeCache(
      cacheFile,
      storedCatalog({
        source: "https://old-catalog.example.test/api.json",
        etag: 'W/"old"',
      }),
    );
    const { calls, fetchImpl } = fakeFetch((_url, init) => {
      expect(headerValue(init, "if-none-match")).toBeNull();
      return jsonResponse(catalogJson(), { etag: '"new"' });
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => T0,
      logger,
    });

    const view = await service.snapshot();
    expect(view.status).toBe("fresh");
    expect(view.providers.map((provider) => provider.id)).toEqual(["test"]);
    expect(calls).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toBe("model_catalog_cache_invalid");
    expect(cacheJson(cacheFile).source).toBe(CATALOG_URL);
    expect(cacheJson(cacheFile).etag).toBe('"new"');
  });

  it("ignores corrupt and oversized cache files", async () => {
    writeCache(cacheFile, "{not-json");
    const corrupt = fakeFetch(() => jsonResponse(catalogJson(), { etag: '"v1"' }));
    const corruptLogger = { warn: vi.fn() };
    const corruptService = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: corrupt.fetchImpl,
      now: () => T0,
      logger: corruptLogger,
    });
    expect((await corruptService.snapshot()).status).toBe("fresh");
    expect(corrupt.calls).toHaveLength(1);
    expect(corruptLogger.warn).toHaveBeenCalledWith("model_catalog_cache_invalid", {
      reason: "parse_failed",
    });

    rmSync(cacheFile, { force: true });
    writeCache(cacheFile, "{}");
    truncateSync(cacheFile, CATALOG_MAX_BYTES + 1);
    const oversized = fakeFetch(() => jsonResponse(catalogJson(), { etag: '"v2"' }));
    const oversizedLogger = { warn: vi.fn() };
    const oversizedService = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: oversized.fetchImpl,
      now: () => T0,
      logger: oversizedLogger,
    });
    expect((await oversizedService.snapshot()).status).toBe("fresh");
    expect(oversized.calls).toHaveLength(1);
    expect(oversizedLogger.warn).toHaveBeenCalledWith("model_catalog_cache_invalid", {
      reason: "oversized",
    });
  });

  it("returns data and warns when the cache write fails, cleaning up temp files", async () => {
    const blockedParent = path.join(tempDir, "blocked-parent");
    writeFileSync(blockedParent, "not a directory");
    const blockedCache = path.join(blockedParent, "model-catalog.json");
    const blockedLogger = { warn: vi.fn() };
    const blockedService = new ModelCatalogService({
      cacheFile: blockedCache,
      url: CATALOG_URL,
      fetchImpl: fakeFetch(() => jsonResponse(catalogJson())).fetchImpl,
      now: () => T0,
      logger: blockedLogger,
    });
    const blockedView = await blockedService.snapshot();
    expect(blockedView.status).toBe("fresh");
    expect(blockedView.providers).toHaveLength(1);
    expect(blockedLogger.warn).toHaveBeenCalledWith("model_catalog_cache_write_failed", {
      url: CATALOG_URL,
    });

    mkdirSync(path.dirname(cacheFile), { recursive: true, mode: 0o700 });
    mkdirSync(cacheFile);
    const targetIsDirLogger = { warn: vi.fn() };
    const targetIsDirService = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: fakeFetch(() => jsonResponse(catalogJson())).fetchImpl,
      now: () => T0,
      logger: targetIsDirLogger,
    });
    const view = await targetIsDirService.snapshot();
    expect(view.status).toBe("fresh");
    expect(targetIsDirLogger.warn).toHaveBeenCalledWith("model_catalog_cache_write_failed", {
      url: CATALOG_URL,
    });
    expect(readdirSync(path.dirname(cacheFile))).toEqual(["model-catalog.json"]);
  });

  it("returns unavailable with failure backoff for no-cache failures and retries at the boundary", async () => {
    let clock = T0;
    let responseIndex = 0;
    const responses = [
      () => new Response(null, { status: 204 }),
      () => jsonResponse(catalogJson(), { etag: '"recovered"' }),
    ];
    const { calls, fetchImpl } = fakeFetch(() => {
      const make = responses[responseIndex];
      responseIndex += 1;
      if (make === undefined) throw new Error("unexpected fetch");
      return make();
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    expectUnavailable(await service.snapshot());
    expect(calls).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      status: 204,
    });

    clock = T0 + CATALOG_RETRY_MS - 1;
    expectUnavailable(await service.snapshot());
    expect(calls).toHaveLength(1);

    clock = T0 + CATALOG_RETRY_MS;
    const recovered = await service.snapshot();
    expect(recovered.status).toBe("fresh");
    expect(recovered.updatedAt).toBe(new Date(clock).toISOString());
    expect(calls).toHaveLength(2);
    expect(cacheJson(cacheFile).etag).toBe('"recovered"');
  });

  it("keeps the last-known-good snapshot during failures and respects stale backoff", async () => {
    writeCache(
      cacheFile,
      storedCatalog({ checkedAt: new Date(T0 - CATALOG_TTL_MS).toISOString() }),
    );
    let clock = T0;
    let attempts = 0;
    const { calls, fetchImpl } = fakeFetch(() => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("upstream unavailable", { status: 503 });
      }
      return jsonResponse(catalogJson(), { etag: '"recovered"' });
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    const first = await service.snapshot();
    expect(first.status).toBe("stale");
    await flush();
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      status: 503,
    });

    clock = T0 + CATALOG_RETRY_MS - 1;
    const backedOff = await service.snapshot();
    expect(backedOff.status).toBe("stale");
    expect(backedOff.providers).toEqual(storedCatalog().providers);
    expect(calls).toHaveLength(1);

    clock = T0 + CATALOG_RETRY_MS;
    const staleAgain = await service.snapshot();
    expect(staleAgain.status).toBe("stale");
    await flush();
    expect(calls).toHaveLength(2);
    const refreshed = await service.snapshot();
    expect(refreshed.status).toBe("fresh");
    expect(refreshed.providers.map((provider) => provider.id)).toEqual(["test"]);
  });

  it("treats invalid JSON and invalid catalogs as failures while keeping last-known-good", async () => {
    writeCache(
      cacheFile,
      storedCatalog({ checkedAt: new Date(T0 - CATALOG_TTL_MS).toISOString() }),
    );
    let clock = T0;
    let responseIndex = 0;
    const responses = [
      () => new Response("{not-json", { status: 200 }),
      () => jsonResponse({ invalid: null }, { etag: '"bad"' }),
    ];
    const { fetchImpl } = fakeFetch(() => {
      const make = responses[responseIndex];
      responseIndex += 1;
      if (make === undefined) throw new Error("unexpected fetch");
      return make();
    });
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => clock,
      logger,
    });

    expect((await service.snapshot()).status).toBe("stale");
    await flush();
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      status: 200,
      error: "invalid_json",
    });
    expect((await service.snapshot()).providers).toEqual(storedCatalog().providers);

    clock = T0 + CATALOG_RETRY_MS;
    expect((await service.snapshot()).status).toBe("stale");
    await flush();
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      status: 200,
      error: "invalid_catalog",
    });
    expect((await service.snapshot()).providers).toEqual(storedCatalog().providers);
    expect(cacheJson(cacheFile).etag).toBe('W/"cached"');
  });

  it("handles timeout and abort failures without throwing", async () => {
    const timeoutFetch = fakeFetch(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const timeoutLogger = { warn: vi.fn() };
    const timeoutService = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: timeoutFetch.fetchImpl,
      now: () => T0,
      logger: timeoutLogger,
    });
    expectUnavailable(await timeoutService.snapshot());
    expect(timeoutLogger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      error: "timeout",
    });

    const abortCache = path.join(tempDir, "other", "model-catalog.json");
    const abortFetch = fakeFetch(() => {
      throw new DOMException("aborted", "AbortError");
    });
    const abortLogger = { warn: vi.fn() };
    const abortService = new ModelCatalogService({
      cacheFile: abortCache,
      url: CATALOG_URL,
      fetchImpl: abortFetch.fetchImpl,
      now: () => T0,
      logger: abortLogger,
    });
    expectUnavailable(await abortService.snapshot());
    expect(abortLogger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      error: "aborted",
    });
  });

  it("rejects an oversized streamed response and cancels the body", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024);
        for (let index = 0; index < 16; index += 1) controller.enqueue(chunk);
        controller.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fetchImpl } = fakeFetch(() => new Response(stream, { status: 200 }));
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => T0,
      logger,
    });
    expectUnavailable(await service.snapshot());
    expect(cancelled).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_fetch_failed", {
      url: CATALOG_URL,
      error: "response_too_large",
    });
  });

  it("logs one bounded model_catalog_invalid warning with skip counts", async () => {
    const raw = {
      ...catalogJson(),
      invalidProvider: null,
      testWithBadModel: {
        name: "Bad Model Provider",
        models: {
          ok: modelJson(),
          "bad model": modelJson(),
        },
      },
    };
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl: fakeFetch(() => jsonResponse(raw)).fetchImpl,
      now: () => T0,
      logger,
    });

    const view = await service.snapshot();
    expect(view.status).toBe("fresh");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith("model_catalog_invalid", {
      skippedProviders: 1,
      skippedModels: 1,
    });
    const fields = logger.warn.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(JSON.stringify(fields)).not.toContain("Bad Model Provider");
  });

  it("ignores an invalid etag header when persisting a 200 response", async () => {
    const longEtag = "e".repeat(1025);
    const { fetchImpl } = fakeFetch(() => jsonResponse(catalogJson(), { etag: longEtag }));
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => T0,
    });
    expect((await service.snapshot()).status).toBe("fresh");
    expect(cacheJson(cacheFile).etag).toBeNull();
  });

  it("aborts an in-flight fetch on stop(), is idempotent, and does not retire new fetches", async () => {
    const { calls, fetchImpl } = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => T0,
      logger,
    });

    const snapshotPromise = service.snapshot();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const signal = calls[0]?.init?.signal;
    expect(signal?.aborted).toBe(false);
    service.stop();
    service.stop();
    expect(signal?.aborted).toBe(true);
    expectUnavailable(await snapshotPromise);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);

    expectUnavailable(await service.snapshot());
    expect(calls).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("ignores a fetch that resolves after stop() and does not persist it", async () => {
    let resolveFetch: ((response: Response) => void) | undefined;
    const deferred = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const { calls, fetchImpl } = fakeFetch(() => deferred);
    const logger = { warn: vi.fn() };
    const service = new ModelCatalogService({
      cacheFile,
      url: CATALOG_URL,
      fetchImpl,
      now: () => T0,
      logger,
    });

    const snapshotPromise = service.snapshot();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    service.stop();
    resolveFetch?.(jsonResponse(catalogJson()));
    expectUnavailable(await snapshotPromise);
    expect(existsSync(cacheFile)).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
