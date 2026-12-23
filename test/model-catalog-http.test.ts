import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoordinatorService } from "../src/coordinator/service.js";
import { GitService } from "../src/git/service.js";
import type { HttpDeps, HttpRequest, HttpResponse } from "../src/http/handler.js";
import {
  handleModelCatalogUiApi,
  isModelCatalogUiPath,
  MODEL_CATALOG_UI_PATHS,
} from "../src/http/model-catalog.js";
import { createHttpServer } from "../src/http/server.js";
import { handleUiApi } from "../src/http/spa.js";
import { UI_VERSION } from "../src/http/ui-version.js";
import { createPrincipal } from "../src/identity/principals.js";
import { mintAgentToken } from "../src/mcp/agent-tokens.js";
import type {
  CatalogModel,
  CatalogProvider,
  CatalogView,
  ModelCatalogSource,
} from "../src/model-catalog/index.js";
import { ModelProviderService } from "../src/model-providers/index.js";
import { SettingsService } from "../src/settings/index.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const UPDATED_AT = "2026-12-23T00:00:00.000Z";

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id,
    name: id,
    context: 128_000,
    output: 8_192,
    attachment: false,
    reasoning: false,
    toolCall: true,
    ...overrides,
  };
}

function provider(id: string, name: string, models: CatalogModel[]): CatalogProvider {
  return { id, name, models };
}

function baseCatalog(): CatalogView {
  return {
    status: "fresh",
    updatedAt: UPDATED_AT,
    providers: [
      provider("deepseek", "DeepSeek", [
        model("deepseek-chat", { name: "DeepSeek Chat", reasoning: true }),
      ]),
      provider("openai", "OpenAI", [model("gpt-4o", { name: "GPT-4o" })]),
      provider("llm-lan", "Catalog LLM LAN", [model("catalog-model")]),
      provider("projectonly", "Project Only", [model("project-model")]),
      provider("apponly", "App Only", [model("app-model")]),
      provider("hostprovider", "Host Provider", [model("host-model")]),
      provider("clearedprovider", "Cleared Provider", [model("cleared-model")]),
      provider("errorprovider", "Error Provider", [model("error-model")]),
      provider("emptyprovider", "Empty Provider", []),
    ],
  };
}

interface Fixture {
  db: SqliteDatabase;
  deps: HttpDeps;
  settings: SettingsService;
  modelProviders: ModelProviderService;
  humanToken: string;
  agentToken: string;
  calls: () => number;
  dir: string;
}

function fixture(
  options: {
    view?: CatalogView | (() => Promise<CatalogView>);
    hostAuth?: Record<string, unknown>;
  } = {},
): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-model-catalog-http-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','Alpha','main','/workspace/p',?,?)",
  ).run(now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,kind,contract,created_at) VALUES ('p:web','p','web','apps/web','app','AGENTS.md',?)",
  ).run(now);

  let hostAuthFile: string | undefined;
  if (options.hostAuth !== undefined) {
    hostAuthFile = path.join(dir, "host-auth.json");
    writeFileSync(hostAuthFile, JSON.stringify(options.hostAuth));
  }
  const modelProviders = new ModelProviderService({ db });
  const settings = new SettingsService({
    db,
    secretKey: randomBytes(32),
    hostAuthFile,
    providerIds: () => modelProviders.list().map((providerId) => providerId.id),
  });

  let calls = 0;
  const view = options.view ?? baseCatalog();
  const modelCatalog: ModelCatalogSource = {
    snapshot: async () => {
      calls += 1;
      if (typeof view === "function") {
        return view();
      }
      return view;
    },
  };
  const human = createPrincipal(db, { kind: "human", name: "alice" });
  const deps: HttpDeps = {
    db,
    workspaceRoot: "/workspace",
    git: new GitService({ workspaceRoot: "/workspace" }),
    settings,
    modelProviders,
    modelCatalog,
    getProjects: () => [
      {
        id: "p",
        name: "Alpha",
        rootPath: "/workspace/p",
        workspaceRoot: "/workspace",
        service: new CoordinatorService(db, "p"),
      },
    ],
  };
  return {
    db,
    deps,
    settings,
    modelProviders,
    humanToken: human.token,
    agentToken: mintAgentToken(db, "p:web"),
    calls: () => calls,
    dir,
  };
}

function customModel(
  id: string,
  overrides: {
    name?: string;
    attachment?: boolean;
    reasoning?: boolean;
    toolCall?: boolean;
  } = {},
) {
  return {
    id,
    ...overrides,
    limit: { context: 64_000, output: 4_096 },
  };
}

function addCustomProvider(
  f: Fixture,
  id = "llm-lan",
  name = "LLM LAN",
  models = [
    customModel("custom-model", { name: "Custom Model", attachment: true, reasoning: true }),
  ],
): void {
  f.modelProviders.create(
    {
      id,
      name,
      baseUrl: "http://gateway.example:4000/v1",
      models,
    },
    "owner",
  );
}

function cookie(token: string): Record<string, string> {
  return { cookie: `hanse_token=${encodeURIComponent(token)}` };
}

function request(
  pathname: string,
  headers: Record<string, string>,
  query?: Record<string, string>,
  method = "GET",
): HttpRequest {
  return {
    method,
    path: pathname,
    headers,
    ...(query === undefined ? {} : { query }),
  };
}

function humanRequest(
  f: Fixture,
  pathname: string,
  query?: Record<string, string>,
  method = "GET",
): HttpRequest {
  return request(
    pathname,
    { ...cookie(f.humanToken), "x-hanse-ui-version": UI_VERSION },
    query,
    method,
  );
}

function call(f: Fixture, pathname: string, query?: Record<string, string>) {
  return handleModelCatalogUiApi(f.deps, humanRequest(f, pathname, query));
}

function parse<T = unknown>(response: HttpResponse | undefined): T {
  return JSON.parse(response?.body ?? "{}") as T;
}

interface ProviderSummary {
  id: string;
  name: string;
  source: "catalog" | "custom";
}

function providerIds(response: HttpResponse | undefined): string[] {
  return parse<{ providers: ProviderSummary[] }>(response).providers.map((entry) => entry.id);
}

async function startServer(deps: HttpDeps): Promise<{ baseUrl: string }> {
  const server = createHttpServer(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}` };
}

describe("model catalog UI paths", () => {
  it("matches only the three exact read endpoints", () => {
    expect([...MODEL_CATALOG_UI_PATHS]).toEqual([
      "/api/ui/model-catalog/providers",
      "/api/ui/model-picker",
      "/api/ui/model-picker/models",
    ]);
    for (const pathname of MODEL_CATALOG_UI_PATHS) {
      expect(isModelCatalogUiPath(pathname), pathname).toBe(true);
    }
    expect(isModelCatalogUiPath("/api/ui/model-picker/")).toBe(false);
    expect(isModelCatalogUiPath("/api/ui/model-catalog/providers/extra")).toBe(false);
    expect(isModelCatalogUiPath("/api/ui/projects")).toBe(false);
  });
});

describe("auth and UI version envelope", () => {
  const ROUTES = [
    { pathname: "/api/ui/model-catalog/providers", query: undefined },
    { pathname: "/api/ui/model-picker", query: { scope: "global" } },
    {
      pathname: "/api/ui/model-picker/models",
      query: { scope: "global", provider: "deepseek" },
    },
  ] as const;

  it("accepts a human cookie and rejects anonymous, human bearer, and agent tokens", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");
    for (const route of ROUTES) {
      const ok = await handleModelCatalogUiApi(
        f.deps,
        humanRequest(f, route.pathname, route.query),
      );
      expect(ok?.status, route.pathname).toBe(200);
      expect(ok?.headers?.["cache-control"], route.pathname).toBe("no-store");

      const anonymous = await handleModelCatalogUiApi(
        f.deps,
        request(route.pathname, {}, route.query),
      );
      expect(anonymous?.status, route.pathname).toBe(401);
      expect(anonymous?.headers?.["cache-control"], route.pathname).toBe("no-store");
      expect(parse(anonymous), route.pathname).toEqual({
        error: "sign in required",
        code: "unauthenticated",
      });

      const bearer = await handleModelCatalogUiApi(
        f.deps,
        request(route.pathname, { authorization: `Bearer ${f.humanToken}` }, route.query),
      );
      expect(bearer?.status, route.pathname).toBe(403);
      expect(bearer?.headers?.["cache-control"], route.pathname).toBe("no-store");
      expect(parse(bearer), route.pathname).toEqual({
        error: "cookie sign-in required",
        code: "cookie_required",
      });

      const agent = await handleModelCatalogUiApi(
        f.deps,
        request(
          route.pathname,
          { authorization: `Bearer ${f.agentToken}`, ...cookie(f.humanToken) },
          route.query,
        ),
      );
      expect(agent?.status, route.pathname).toBe(403);
      expect(parse(agent), route.pathname).toEqual({
        error: "agent tokens may only call the MCP endpoint",
      });
    }
  });

  it("checks auth before version and rejects missing or stale UI versions with 409", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");

    const anonymous = await handleModelCatalogUiApi(
      f.deps,
      request("/api/ui/model-picker", {}, { scope: "global" }),
    );
    expect(anonymous?.status).toBe(401);

    const bearer = await handleModelCatalogUiApi(
      f.deps,
      request(
        "/api/ui/model-picker",
        { authorization: `Bearer ${f.humanToken}` },
        { scope: "global" },
      ),
    );
    expect(bearer?.status).toBe(403);

    for (const route of ROUTES) {
      const missing = await handleModelCatalogUiApi(
        f.deps,
        request(route.pathname, cookie(f.humanToken), route.query),
      );
      expect(missing?.status, route.pathname).toBe(409);
      expect(missing?.headers?.["cache-control"], route.pathname).toBe("no-store");
      expect(parse(missing), route.pathname).toEqual({
        error: "UI reload required",
        code: "ui_reload_required",
      });

      const stale = await handleModelCatalogUiApi(
        f.deps,
        request(
          route.pathname,
          { ...cookie(f.humanToken), "x-hanse-ui-version": "1" },
          route.query,
        ),
      );
      expect(stale?.status, route.pathname).toBe(409);
    }
    expect(f.calls()).toBe(0);
  });

  it("returns undefined for non-GET methods, unknown paths, and direct handleUiApi calls", async () => {
    const f = fixture();
    for (const pathname of MODEL_CATALOG_UI_PATHS) {
      expect(
        await handleModelCatalogUiApi(f.deps, humanRequest(f, pathname, undefined, "POST")),
      ).toBeUndefined();
      expect(
        handleUiApi(f.deps, humanRequest(f, pathname, { scope: "global", provider: "deepseek" })),
      ).toBeUndefined();
    }
    expect(
      await handleModelCatalogUiApi(f.deps, humanRequest(f, "/api/ui/not-a-catalog-path")),
    ).toBeUndefined();
    expect(f.calls()).toBe(0);
  });
});

describe("GET /api/ui/model-catalog/providers", () => {
  it("returns sorted catalog and custom summaries", async () => {
    const f = fixture({
      view: {
        status: "fresh",
        updatedAt: UPDATED_AT,
        providers: [
          provider("openai", "OpenAI", [model("gpt-4o")]),
          provider("deepseek", "DeepSeek", [model("deepseek-chat")]),
        ],
      },
    });
    addCustomProvider(f);
    const response = await call(f, "/api/ui/model-catalog/providers");
    expect(response?.status).toBe(200);
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(response)).toEqual({
      status: "fresh",
      updatedAt: UPDATED_AT,
      providers: [
        { id: "deepseek", name: "DeepSeek", source: "catalog" },
        { id: "llm-lan", name: "LLM LAN", source: "custom" },
        { id: "openai", name: "OpenAI", source: "catalog" },
      ],
    });
  });

  it("returns unavailable plus custom providers when the catalog is absent or throws", async () => {
    const absentFixture = fixture();
    addCustomProvider(absentFixture);
    const { modelCatalog: _modelCatalog, ...withoutCatalog } = absentFixture.deps;
    const absent = await handleModelCatalogUiApi(
      withoutCatalog,
      humanRequest(absentFixture, "/api/ui/model-catalog/providers"),
    );
    expect(absent?.status).toBe(200);
    expect(absent?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(absent)).toEqual({
      status: "unavailable",
      updatedAt: null,
      providers: [{ id: "llm-lan", name: "LLM LAN", source: "custom" }],
    });

    const throwing = fixture({
      view: async () => {
        throw new Error("catalog down");
      },
    });
    addCustomProvider(throwing);
    const thrown = await call(throwing, "/api/ui/model-catalog/providers");
    expect(thrown?.status).toBe(200);
    expect(parse(thrown)).toEqual({
      status: "unavailable",
      updatedAt: null,
      providers: [{ id: "llm-lan", name: "LLM LAN", source: "custom" }],
    });

    const bare = fixture();
    const emptyDeps: HttpDeps = {
      ...bare.deps,
      modelCatalog: undefined,
      modelProviders: undefined,
    };
    const empty = await handleModelCatalogUiApi(
      emptyDeps,
      humanRequest(bare, "/api/ui/model-catalog/providers"),
    );
    expect(empty?.status).toBe(200);
    expect(parse(empty)).toEqual({ status: "unavailable", updatedAt: null, providers: [] });
  });

  it("does not require settings", async () => {
    const f = fixture();
    const { settings: _settings, ...withoutSettings } = f.deps;
    const response = await handleModelCatalogUiApi(
      withoutSettings,
      humanRequest(f, "/api/ui/model-catalog/providers"),
    );
    expect(response?.status).toBe(200);
  });
});

describe("GET /api/ui/model-picker", () => {
  it("requires settings and validates the target", async () => {
    const f = fixture();
    const { settings: _settings, ...withoutSettings } = f.deps;
    const missing = await handleModelCatalogUiApi(
      withoutSettings,
      humanRequest(f, "/api/ui/model-picker", { scope: "global" }),
    );
    expect(missing?.status).toBe(503);
    expect(missing?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(missing)).toEqual({ error: "settings are not configured" });

    const invalid = await call(f, "/api/ui/model-picker", {});
    expect(invalid?.status).toBe(400);
    expect(invalid?.headers?.["cache-control"]).toBe("no-store");
    expect(parse<{ error: string }>(invalid).error).toContain("scope must be");

    expect((await call(f, "/api/ui/model-picker", { scope: "project" }))?.status).toBe(400);
    expect((await call(f, "/api/ui/model-picker", { scope: "app", project: "p" }))?.status).toBe(
      400,
    );

    const unknownProject = await call(f, "/api/ui/model-picker", {
      scope: "project",
      project: "nope",
    });
    expect(unknownProject?.status).toBe(404);
    expect(unknownProject?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(unknownProject)).toEqual({ error: "not found" });

    const unknownApp = await call(f, "/api/ui/model-picker", {
      scope: "app",
      project: "p",
      app: "nope",
    });
    expect(unknownApp?.status).toBe(404);
    expect(parse(unknownApp)).toEqual({ error: "not found" });
    expect(f.calls()).toBe(0);
  });

  it("filters providers by target scope, host auth, and configured state", async () => {
    const f = fixture({ hostAuth: { hostprovider: { type: "oauth" } } });
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");
    f.settings.setProviderKey("global", {}, "clearedprovider", "cleared-secret", "owner");
    f.settings.clearProviderKey("global", {}, "clearedprovider", "owner");
    f.settings.setProviderKey("global", {}, "errorprovider", "error-secret", "owner");
    f.db
      .prepare(
        "UPDATE provider_keys SET cipher = 'bad', nonce = 'bad' WHERE provider = 'errorprovider'",
      )
      .run();
    f.settings.setProviderKey("global", {}, "emptyprovider", "empty-secret", "owner");
    f.settings.setProviderKey(
      "project",
      { projectId: "p" },
      "projectonly",
      "project-secret",
      "owner",
    );
    f.settings.setProviderKey(
      "app",
      { projectId: "p", appKey: "web" },
      "apponly",
      "app-secret",
      "owner",
    );
    addCustomProvider(f);
    f.settings.setProviderKey("global", {}, "llm-lan", "custom-secret", "owner");

    const global = await call(f, "/api/ui/model-picker", { scope: "global" });
    expect(global?.status).toBe(200);
    expect(global?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(global)).toEqual({
      status: "fresh",
      updatedAt: UPDATED_AT,
      providers: [
        { id: "deepseek", name: "DeepSeek", source: "catalog" },
        { id: "hostprovider", name: "Host Provider", source: "catalog" },
        { id: "llm-lan", name: "LLM LAN", source: "custom" },
      ],
    });

    const project = await call(f, "/api/ui/model-picker", { scope: "project", project: "p" });
    expect(providerIds(project)).toEqual(["deepseek", "hostprovider", "llm-lan", "projectonly"]);

    const app = await call(f, "/api/ui/model-picker", {
      scope: "app",
      project: "p",
      app: "web",
    });
    expect(providerIds(app)).toEqual([
      "apponly",
      "deepseek",
      "hostprovider",
      "llm-lan",
      "projectonly",
    ]);
  });

  it("lets a narrower scope clear or re-set a wider provider key", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "global-secret", "owner");
    f.settings.clearProviderKey("project", { projectId: "p" }, "deepseek", "owner");

    expect(providerIds(await call(f, "/api/ui/model-picker", { scope: "global" }))).toContain(
      "deepseek",
    );
    expect(
      providerIds(await call(f, "/api/ui/model-picker", { scope: "project", project: "p" })),
    ).not.toContain("deepseek");
    expect(
      providerIds(
        await call(f, "/api/ui/model-picker", {
          scope: "app",
          project: "p",
          app: "web",
        }),
      ),
    ).not.toContain("deepseek");

    f.settings.setProviderKey(
      "app",
      { projectId: "p", appKey: "web" },
      "deepseek",
      "app-secret",
      "owner",
    );
    expect(
      providerIds(
        await call(f, "/api/ui/model-picker", {
          scope: "app",
          project: "p",
          app: "web",
        }),
      ),
    ).toContain("deepseek");
  });

  it("returns unavailable status and keyed custom providers when catalog fails", async () => {
    const f = fixture({
      view: async () => {
        throw new Error("boom");
      },
    });
    addCustomProvider(f);
    f.settings.setProviderKey("global", {}, "llm-lan", "custom-secret", "owner");
    const response = await call(f, "/api/ui/model-picker", { scope: "global" });
    expect(response?.status).toBe(200);
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(response)).toEqual({
      status: "unavailable",
      updatedAt: null,
      providers: [{ id: "llm-lan", name: "LLM LAN", source: "custom" }],
    });
  });

  it("returns no providers when catalog is unavailable and nothing is keyed", async () => {
    const f = fixture({ view: { status: "unavailable", updatedAt: null, providers: [] } });
    const response = await call(f, "/api/ui/model-picker", { scope: "global" });
    expect(parse(response)).toEqual({ status: "unavailable", updatedAt: null, providers: [] });
  });
});

describe("GET /api/ui/model-picker/models", () => {
  it("reuses target validation and requires a trimmed provider query value", async () => {
    const f = fixture();
    const { settings: _settings, ...withoutSettings } = f.deps;
    const missingSettings = await handleModelCatalogUiApi(
      withoutSettings,
      humanRequest(f, "/api/ui/model-picker/models", { scope: "global", provider: "deepseek" }),
    );
    expect(missingSettings?.status).toBe(503);
    expect(parse(missingSettings)).toEqual({ error: "settings are not configured" });

    expect(
      (
        await call(f, "/api/ui/model-picker/models", {
          scope: "project",
          provider: "deepseek",
        })
      )?.status,
    ).toBe(400);
    const unknownTarget = await call(f, "/api/ui/model-picker/models", {
      scope: "project",
      project: "nope",
      provider: "deepseek",
    });
    expect(unknownTarget?.status).toBe(404);
    expect(parse(unknownTarget)).toEqual({ error: "not found" });

    for (const query of [
      { scope: "global" },
      { scope: "global", provider: "" },
      { scope: "global", provider: "   " },
    ]) {
      const response = await call(f, "/api/ui/model-picker/models", query);
      expect(response?.status, JSON.stringify(query)).toBe(400);
      expect(response?.headers?.["cache-control"], JSON.stringify(query)).toBe("no-store");
      expect(parse(response), JSON.stringify(query)).toEqual({ error: "provider is required" });
    }
    const nonString = await call(f, "/api/ui/model-picker/models", {
      scope: "global",
      provider: 123 as unknown as string,
    });
    expect(nonString?.status).toBe(400);
    expect(parse(nonString)).toEqual({ error: "provider is required" });
  });

  it("returns normalized models for a configured catalog provider", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");
    const response = await call(f, "/api/ui/model-picker/models", {
      scope: "global",
      provider: "  deepseek  ",
    });
    expect(response?.status).toBe(200);
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(parse(response)).toEqual({
      status: "fresh",
      updatedAt: UPDATED_AT,
      provider: { id: "deepseek", name: "DeepSeek", source: "catalog" },
      models: [
        {
          id: "deepseek-chat",
          name: "DeepSeek Chat",
          context: 128_000,
          output: 8_192,
          attachment: false,
          reasoning: true,
          toolCall: true,
        },
      ],
    });
  });

  it("returns 404 for invalid, unknown, unconfigured, cleared, error, and empty providers", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");
    f.settings.setProviderKey("global", {}, "clearedprovider", "x", "owner");
    f.settings.clearProviderKey("global", {}, "clearedprovider", "owner");
    f.settings.setProviderKey("global", {}, "errorprovider", "x", "owner");
    f.db
      .prepare(
        "UPDATE provider_keys SET cipher = 'bad', nonce = 'bad' WHERE provider = 'errorprovider'",
      )
      .run();
    f.settings.setProviderKey("global", {}, "emptyprovider", "x", "owner");
    for (const providerId of [
      "unknown",
      "deep seek",
      "deep\u0000seek",
      "openai",
      "clearedprovider",
      "errorprovider",
      "emptyprovider",
    ]) {
      const response = await call(f, "/api/ui/model-picker/models", {
        scope: "global",
        provider: providerId,
      });
      expect(response?.status, providerId).toBe(404);
      expect(response?.headers?.["cache-control"], providerId).toBe("no-store");
      expect(parse(response), providerId).toEqual({ error: "not found" });
    }
  });

  it("uses custom provider name and models authoritatively over a catalog collision", async () => {
    const f = fixture();
    addCustomProvider(f);
    f.settings.setProviderKey("global", {}, "llm-lan", "custom-secret", "owner");
    const picker = await call(f, "/api/ui/model-picker", { scope: "global" });
    expect(parse(picker)).toEqual({
      status: "fresh",
      updatedAt: UPDATED_AT,
      providers: [{ id: "llm-lan", name: "LLM LAN", source: "custom" }],
    });
    const response = await call(f, "/api/ui/model-picker/models", {
      scope: "global",
      provider: "llm-lan",
    });
    expect(response?.status).toBe(200);
    expect(parse(response)).toEqual({
      status: "fresh",
      updatedAt: UPDATED_AT,
      provider: { id: "llm-lan", name: "LLM LAN", source: "custom" },
      models: [
        {
          id: "custom-model",
          name: "Custom Model",
          context: 64_000,
          output: 4_096,
          attachment: true,
          reasoning: true,
          toolCall: true,
        },
      ],
    });
  });

  it("returns keyed custom models when the external catalog is unavailable", async () => {
    const f = fixture({
      view: async () => {
        throw new Error("boom");
      },
    });
    addCustomProvider(f, "llm-lan", "LLM LAN", [customModel("custom-model")]);
    f.settings.setProviderKey("global", {}, "llm-lan", "custom-secret", "owner");
    const response = await call(f, "/api/ui/model-picker/models", {
      scope: "global",
      provider: "llm-lan",
    });
    expect(response?.status).toBe(200);
    expect(parse(response)).toMatchObject({
      status: "unavailable",
      updatedAt: null,
      provider: { id: "llm-lan", name: "LLM LAN", source: "custom" },
      models: [
        expect.objectContaining({
          id: "custom-model",
          name: "custom-model",
          context: 64_000,
          output: 4_096,
          toolCall: true,
        }),
      ],
    });
  });
});

describe("secret safety", () => {
  it("never serializes provider keys or host-auth material in any response", async () => {
    const f = fixture({ hostAuth: { hostprovider: { type: "api", key: "sentinel-host-secret" } } });
    addCustomProvider(f);
    f.settings.setProviderKey("global", {}, "deepseek", "sentinel-provider-key", "owner");
    f.settings.setProviderKey("global", {}, "llm-lan", "sentinel-custom-key", "owner");
    const responses = await Promise.all([
      call(f, "/api/ui/model-catalog/providers"),
      call(f, "/api/ui/model-picker", { scope: "global" }),
      call(f, "/api/ui/model-picker/models", { scope: "global", provider: "deepseek" }),
      call(f, "/api/ui/model-picker/models", { scope: "global", provider: "hostprovider" }),
    ]);
    for (const response of responses) {
      expect(response?.status).toBe(200);
      expect(response?.body).not.toContain("sentinel-host-secret");
      expect(response?.body).not.toContain("sentinel-provider-key");
      expect(response?.body).not.toContain("sentinel-custom-key");
    }
  });
});

describe("createHttpServer dispatch", () => {
  it("awaits the async catalog handler and keeps GET-only and auth behavior", async () => {
    const f = fixture();
    f.settings.setProviderKey("global", {}, "deepseek", "deepseek-secret", "owner");
    const { baseUrl } = await startServer(f.deps);
    const headers = { ...cookie(f.humanToken), "x-hanse-ui-version": UI_VERSION };

    const providers = await fetch(`${baseUrl}/api/ui/model-catalog/providers`, { headers });
    expect(providers.status).toBe(200);
    expect(providers.headers.get("cache-control")).toBe("no-store");
    expect(await providers.json()).toMatchObject({ status: "fresh", updatedAt: UPDATED_AT });

    const picker = await fetch(`${baseUrl}/api/ui/model-picker?scope=global`, { headers });
    expect(picker.status).toBe(200);
    const pickerBody = (await picker.json()) as { providers: ProviderSummary[] };
    expect(pickerBody.providers.map((entry) => entry.id)).toEqual(["deepseek"]);

    const models = await fetch(
      `${baseUrl}/api/ui/model-picker/models?scope=global&provider=deepseek`,
      { headers },
    );
    expect(models.status).toBe(200);
    expect(await models.json()).toMatchObject({
      provider: { id: "deepseek" },
      models: [expect.objectContaining({ id: "deepseek-chat" })],
    });

    const anonymous = await fetch(`${baseUrl}/api/ui/model-picker?scope=global`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({
      error: "sign in required",
      code: "unauthenticated",
    });

    const post = await fetch(`${baseUrl}/api/ui/model-picker?scope=global`, {
      method: "POST",
      headers,
    });
    expect(post.status).toBe(404);
    expect(await post.json()).toEqual({ error: "not found" });
  });

  it("maps an unexpected handler rejection to a 500 request failed response", async () => {
    const f = fixture();
    const failingDeps: HttpDeps = {
      ...f.deps,
      getProjects: () => {
        throw new Error("boom");
      },
    };
    const { baseUrl } = await startServer(failingDeps);
    const response = await fetch(`${baseUrl}/api/ui/model-picker?scope=global`, {
      headers: { ...cookie(f.humanToken), "x-hanse-ui-version": UI_VERSION },
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "request failed" });
  });
});
