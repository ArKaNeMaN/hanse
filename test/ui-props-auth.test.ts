import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoordinatorService } from "../src/coordinator/service.js";
import { GitService } from "../src/git/service.js";
import { humanFromCookie } from "../src/http/auth.js";
import { buildSite } from "../src/http/dashboard.js";
import { type HttpDeps, type HttpRequest, handleRequest } from "../src/http/handler.js";
import { chromeFor, handleUiApi, maybeServeSpa } from "../src/http/spa.js";
import { createPrincipal } from "../src/identity/principals.js";
import { mintAgentToken } from "../src/mcp/agent-tokens.js";
import { SettingsService } from "../src/settings/index.js";
import { matchPage, ROUTES } from "../src/shared/routes.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];
const originalDevUrl = process.env.HANSE_UI_DEV_URL;

afterEach(() => {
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
  if (originalDevUrl === undefined) {
    delete process.env.HANSE_UI_DEV_URL;
  } else {
    process.env.HANSE_UI_DEV_URL = originalDevUrl;
  }
});

interface Fixture {
  db: SqliteDatabase;
  deps: HttpDeps;
  settings: SettingsService;
  humanToken: string;
  agentCookieToken: string;
  agentBearerToken: string;
  root: string;
  log: { warn: ReturnType<typeof vi.fn> };
}

function fixture(): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-ui-auth-"));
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
  const service = new CoordinatorService(db, "p");
  const settings = new SettingsService({ db, secretKey: randomBytes(32) });
  const human = createPrincipal(db, { kind: "human", name: "alice" });
  const agentPrincipal = createPrincipal(db, { kind: "agent", name: "bot" });
  const agentBearerToken = mintAgentToken(db, "p:web");
  const log = { warn: vi.fn() };
  const deps: HttpDeps = {
    db,
    workspaceRoot: "/workspace",
    git: new GitService({ workspaceRoot: "/workspace" }),
    settings,
    logger: { debug: vi.fn(), info: vi.fn(), warn: log.warn, error: vi.fn() },
    getProjects: () => [
      {
        id: "p",
        name: "Alpha",
        rootPath: "/workspace/p",
        workspaceRoot: "/workspace",
        service,
      },
    ],
  };
  return {
    db,
    deps,
    settings,
    humanToken: human.token,
    agentCookieToken: agentPrincipal.token,
    agentBearerToken,
    root: dir,
    log,
  };
}

function cookie(token: string): Record<string, string> {
  return { cookie: `hanse_token=${encodeURIComponent(token)}` };
}

function addMaster(f: Fixture): void {
  const now = new Date().toISOString();
  f.db
    .prepare(
      "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('hanse-master','Hanse master','main','/workspace/.hanse-master',?,?)",
    )
    .run(now, now);
  f.db
    .prepare(
      "INSERT INTO apps (id,project_id,app_key,path,kind,contract,created_at) VALUES ('hanse-master:master','hanse-master','master','apps/master','app','AGENTS.md',?)",
    )
    .run(now);
  const service = new CoordinatorService(f.db, "hanse-master");
  const projects = f.deps.getProjects();
  f.deps.getProjects = () => [
    ...projects,
    {
      id: "hanse-master",
      name: "Hanse master",
      rootPath: "/workspace/.hanse-master",
      workspaceRoot: "/workspace",
      service,
    },
  ];
}

function request(
  pathname: string,
  headers: Record<string, string>,
  query?: Record<string, string>,
): HttpRequest {
  const withVersion =
    pathname === "/api/ui/auth" ? headers : { "x-hanse-ui-version": "2", ...headers };
  return {
    method: "GET",
    path: pathname,
    headers: withVersion,
    ...(query === undefined ? {} : { query }),
  };
}

interface BootPayload {
  route: { id: string };
  props: {
    counts?: Record<string, number>;
    project?: { id?: string; name?: string };
    filter?: string;
    query?: string;
    rows?: readonly unknown[];
  };
  chrome: {
    title?: string;
    active?: string;
    activeProjectId?: string;
    breadcrumb?: readonly { label: string; href?: string }[];
    projects?: readonly { id: string; name: string; appCount: number }[];
    masterHref?: string;
    settingsHref?: string;
    skillsHref?: string;
  };
  routeKey?: string;
  operator?: { name: string; initials: string };
}

function boot(body: string): BootPayload {
  const match = /<script id="hanse-boot" type="application\/json">([\s\S]*?)<\/script>/.exec(body);
  return JSON.parse(match?.[1] ?? "{}") as BootPayload;
}

function enable(f: Fixture): void {
  process.env.HANSE_UI_DEV_URL = "http://127.0.0.1:5173";
  f.log.warn.mockClear();
}

describe("humanFromCookie", () => {
  it("accepts a human session cookie", () => {
    const f = fixture();
    expect(humanFromCookie(f.deps, request("/projects", cookie(f.humanToken)))?.name).toBe("alice");
  });

  it("rejects a human bearer token without a cookie", () => {
    const f = fixture();
    expect(
      humanFromCookie(f.deps, request("/projects", { authorization: `Bearer ${f.humanToken}` })),
    ).toBeUndefined();
  });

  it("rejects an agent cookie", () => {
    const f = fixture();
    expect(
      humanFromCookie(f.deps, request("/projects", cookie(f.agentCookieToken))),
    ).toBeUndefined();
  });

  it("rejects a malformed or empty cookie", () => {
    const f = fixture();
    expect(
      humanFromCookie(f.deps, request("/projects", { cookie: "hanse_token=%E0%A4%A" })),
    ).toBeUndefined();
    expect(
      humanFromCookie(f.deps, request("/projects", { cookie: "hanse_token=" })),
    ).toBeUndefined();
    expect(humanFromCookie(f.deps, request("/projects", {}))).toBeUndefined();
  });
});

describe("/api/ui auth and props", () => {
  it("returns 401 without credentials", () => {
    const f = fixture();
    const response = handleUiApi(f.deps, request("/api/ui/projects", {}));
    expect(response).toMatchObject({ status: 401 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(response?.body ?? "{}")).toEqual({
      error: "sign in required",
      code: "unauthenticated",
    });
  });

  it("returns 403 cookie_required for a human bearer without a cookie", () => {
    const f = fixture();
    const response = handleUiApi(
      f.deps,
      request("/api/ui/projects", { authorization: `Bearer ${f.humanToken}` }),
    );
    expect(response).toMatchObject({ status: 403 });
    expect(JSON.parse(response?.body ?? "{}")).toEqual({
      error: "cookie sign-in required",
      code: "cookie_required",
    });
  });

  it("returns 403 for an agent bearer token before the cookie_required check", () => {
    const f = fixture();
    const response = handleUiApi(
      f.deps,
      request("/api/ui/projects", {
        authorization: `Bearer ${f.agentBearerToken}`,
        cookie: `hanse_token=${encodeURIComponent(f.humanToken)}`,
      }),
    );
    expect(response).toMatchObject({ status: 403 });
    expect(JSON.parse(response?.body ?? "{}")).toEqual({
      error: "agent tokens may only call the MCP endpoint",
    });
  });

  it("applies the cookie-only auth envelope to every read endpoint", () => {
    const f = fixture();
    for (const pathname of [
      "/api/ui/overview",
      "/api/ui/handoffs",
      "/api/ui/projects/p",
      "/api/ui/ssh",
      "/api/ui/skills",
      "/api/ui/targets",
      "/api/ui/chat",
      "/api/ui/local",
      "/api/ui/terminal",
    ]) {
      const anonymous = handleUiApi(f.deps, request(pathname, {}));
      expect(anonymous?.status, pathname).toBe(401);
      expect(anonymous?.headers?.["cache-control"], pathname).toBe("no-store");
      expect(JSON.parse(anonymous?.body ?? "{}"), pathname).toEqual({
        error: "sign in required",
        code: "unauthenticated",
      });

      const bearer = handleUiApi(
        f.deps,
        request(pathname, { authorization: `Bearer ${f.humanToken}` }),
      );
      expect(bearer?.status, pathname).toBe(403);
      expect(JSON.parse(bearer?.body ?? "{}"), pathname).toEqual({
        error: "cookie sign-in required",
        code: "cookie_required",
      });

      const agent = handleUiApi(
        f.deps,
        request(pathname, {
          authorization: `Bearer ${f.agentBearerToken}`,
          cookie: `hanse_token=${encodeURIComponent(f.humanToken)}`,
        }),
      );
      expect(agent?.status, pathname).toBe(403);
      expect(JSON.parse(agent?.body ?? "{}"), pathname).toEqual({
        error: "agent tokens may only call the MCP endpoint",
      });
    }
  });

  it("returns projects props plus chrome for a valid human cookie", () => {
    const f = fixture();
    const response = handleUiApi(
      f.deps,
      request("/api/ui/projects", cookie(f.humanToken), { q: "alp" }),
    );
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.rows).toEqual([
      expect.objectContaining({ id: "p", name: "Alpha", appCount: 1 }),
    ]);
    expect(payload.query).toBe("alp");
    expect(payload.chrome).toMatchObject({
      title: "Projects",
      active: "projects",
      pendingCount: 0,
      sshPendingCount: 0,
      masterHref: "/chat?app=master&project=hanse-master",
      breadcrumb: [{ label: "Workbench", href: "/" }, { label: "Projects" }],
      projects: [{ id: "p", name: "Alpha", appCount: 1 }],
    });
    expect(payload.chrome).not.toHaveProperty("sidebarNav");
  });

  it("returns overview props plus chrome for a valid human cookie", () => {
    const f = fixture();
    const response = handleUiApi(f.deps, request("/api/ui/overview", cookie(f.humanToken)));
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.counts).toMatchObject({
      projects: 1,
      applications: 1,
      stopped: 1,
      handoffsWaiting: 0,
      handoffsTotal: 0,
    });
    expect(payload.projects).toEqual([
      expect.objectContaining({
        id: "p",
        name: "Alpha",
        rootPath: "/workspace/p",
        appCount: 1,
        runningCount: 0,
        waitingCount: 0,
        deleting: false,
      }),
    ]);
    expect(payload.recentSessions).toEqual([]);
    expect(payload.chatsActive).toBe(0);
    expect(payload.attention).toEqual({ pending: [], failed: [] });
    expect(payload.chrome).toMatchObject({
      title: "Fleet overview",
      active: "overview",
      pendingCount: 0,
      sshPendingCount: 0,
    });
    expect(payload.chrome.activeProjectId).toBeUndefined();
  });

  it("returns handoff props plus chrome for a valid human cookie", () => {
    const f = fixture();
    const response = handleUiApi(
      f.deps,
      request("/api/ui/handoffs", cookie(f.humanToken), { filter: "waiting", q: "  demo  " }),
    );
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.counts).toEqual({
      all: 0,
      waiting: 0,
      active: 0,
      closed: 0,
      replies: 0,
      cross: 0,
    });
    expect(payload.filter).toBe("waiting");
    expect(payload.query).toBe("demo");
    expect(payload.filters).toEqual([
      expect.objectContaining({ value: "all", href: "/handoffs?q=demo", current: false }),
      expect.objectContaining({
        value: "waiting",
        href: "/handoffs?filter=waiting&q=demo",
        current: true,
      }),
      expect.objectContaining({ value: "active", current: false }),
      expect.objectContaining({ value: "closed", current: false }),
      expect.objectContaining({ value: "replies", current: false }),
      expect.objectContaining({ value: "cross", current: false }),
    ]);
    expect(payload.search).toMatchObject({
      action: "/handoffs",
      hiddenFilter: "waiting",
      query: "demo",
      clearHref: "/handoffs?filter=waiting",
    });
    expect(payload.returnTo).toBe("/handoffs?filter=waiting");
    expect(payload.rows).toEqual([]);
    expect(payload.emptyState).toMatchObject({
      title: "No handoffs yet",
      actionLabel: "Open a project",
      actionHref: "/projects",
    });
    expect(payload.chrome).toMatchObject({
      title: "Handoffs",
      active: "handoffs",
      pendingCount: 0,
      sshPendingCount: 0,
    });
  });

  it("falls back to the all filter and 404s an unknown handoff endpoint", () => {
    const f = fixture();
    const response = handleUiApi(
      f.deps,
      request("/api/ui/handoffs", cookie(f.humanToken), { filter: "bogus" }),
    );
    expect(response).toMatchObject({ status: 200 });
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.filter).toBe("all");
    expect(payload.filters[0]).toMatchObject({ value: "all", current: true });

    expect(
      handleUiApi(f.deps, request("/api/ui/handoffs/extra", cookie(f.humanToken))),
    ).toBeUndefined();
    const throughHandler = handleRequest(f.deps, {
      method: "GET",
      path: "/api/ui/handoffs/extra",
      headers: cookie(f.humanToken),
    });
    expect(throughHandler).toMatchObject({ status: 404 });
  });

  it("returns project props and scoped chrome for a valid human cookie", () => {
    const f = fixture();
    const response = handleUiApi(f.deps, request("/api/ui/projects/p", cookie(f.humanToken)));
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.project).toMatchObject({
      id: "p",
      name: "Alpha",
      rootPath: "/workspace/p",
      baseBranch: "main",
      deleting: false,
    });
    expect(payload.apps).toEqual([
      expect.objectContaining({
        appKey: "web",
        path: "apps/web",
        kind: "app",
        runtime: "stopped",
        href: "/projects/p/apps/web",
        chatHref: "/chat?app=web&project=p",
        settingsHref: "/projects/p/apps/web/settings",
        skillsHref: "/projects/p/apps/web/skills",
      }),
    ]);
    expect(payload.handoffs).toEqual([]);
    expect(payload.waitingHandoffs).toEqual([]);
    expect(payload.policy).toMatchObject({ appOptions: ["web"], wildcard: "*" });
    expect(payload.deletion).toMatchObject({
      deleting: false,
      projectName: "Alpha",
      action: "/api/projects/p/delete",
      returnTo: "/projects/p",
    });
    expect(payload.dialogs.addApp).toMatchObject({ action: "/api/projects/p/apps" });
    expect(payload.dialogs.newHandoff).toMatchObject({ fromKey: "web", toKey: "web" });
    expect(payload.master).toBe(false);
    expect(payload.masterSummary).toBeNull();
    expect(payload.chrome).toMatchObject({
      title: "Alpha",
      active: "project",
      activeProjectId: "p",
      settingsHref: "/projects/p/settings",
      skillsHref: "/projects/p/skills",
    });
    expect(payload.chrome.breadcrumb).toContainEqual({ label: "Alpha" });
  });

  it("returns the master project variant read-only", () => {
    const f = fixture();
    addMaster(f);
    const response = handleUiApi(
      f.deps,
      request("/api/ui/projects/hanse-master", cookie(f.humanToken)),
    );
    expect(response).toMatchObject({ status: 200 });
    const payload = JSON.parse(response?.body ?? "{}");
    expect(payload.master).toBe(true);
    expect(payload.masterSummary).toEqual({
      runtime: "stopped",
      kind: "app",
      path: "apps/master",
      chatHref: "/chat?app=master&project=hanse-master",
      settingsHref: "/projects/hanse-master/apps/master/settings",
      skillsHref: "/projects/hanse-master/apps/master/skills",
    });
    expect(payload.chrome).toMatchObject({
      title: "Hanse master",
      active: "project",
      activeProjectId: "hanse-master",
    });
  });

  it("404s an unknown project and an invalid project path", () => {
    const f = fixture();
    const missing = handleUiApi(f.deps, request("/api/ui/projects/missing", cookie(f.humanToken)));
    expect(missing).toMatchObject({ status: 404 });
    expect(missing?.headers?.["cache-control"]).toBe("no-store");

    const invalidPath = handleUiApi(f.deps, request("/api/ui/projects/", cookie(f.humanToken)));
    expect(invalidPath).toBeUndefined();

    const throughHandler = handleRequest(f.deps, {
      method: "GET",
      path: "/api/ui/projects/",
      headers: cookie(f.humanToken),
    });
    expect(throughHandler).toMatchObject({ status: 404 });
  });

  it("returns local route chrome with active local navigation", () => {
    const f = fixture();
    const match = matchPage("/local");
    if (match === undefined) throw new Error("missing route");
    const chrome = chromeFor(buildSite(f.deps), match, {
      title: "Local chat",
      breadcrumb: [{ label: "Local" }],
    });
    expect(chrome).toMatchObject({
      title: "Local chat",
      active: "local",
      breadcrumb: [{ label: "Local" }],
    });
    expect(chrome.activeProjectId).toBeUndefined();
  });

  it("returns data-only chrome for an application route", () => {
    const f = fixture();
    const match = matchPage("/projects/p/apps/web");
    if (match === undefined) throw new Error("missing route");
    const chrome = chromeFor(buildSite(f.deps), match);
    expect(chrome).toMatchObject({
      title: "web",
      active: "project",
      activeProjectId: "p",
      settingsHref: "/projects/p/apps/web/settings",
      skillsHref: "/projects/p/apps/web/skills",
    });
    expect(chrome.breadcrumb).toEqual([
      { label: "Projects", href: "/projects" },
      { label: "Alpha", href: "/projects/p" },
      { label: "web" },
    ]);
    expect(chrome).not.toHaveProperty("sidebarNav");
  });

  it("does not scope sidebar links from a skill id", () => {
    const f = fixture();
    const match = matchPage("/skills/7");
    if (match === undefined) throw new Error("missing route");
    const chrome = chromeFor(buildSite(f.deps), match);
    expect(chrome.active).toBe("skills");
    expect(chrome.settingsHref).toBeUndefined();
    expect(chrome.skillsHref).toBeUndefined();
    expect(chrome.activeProjectId).toBeUndefined();
  });

  it("404s the removed chrome endpoint", () => {
    const f = fixture();
    expect(
      handleUiApi(f.deps, request("/api/ui/chrome", cookie(f.humanToken), { path: "/projects" })),
    ).toBeUndefined();
    const throughHandler = handleRequest(f.deps, {
      method: "GET",
      path: "/api/ui/chrome",
      headers: cookie(f.humanToken),
      query: { path: "/projects" },
    });
    expect(throughHandler).toMatchObject({ status: 404 });
  });

  it("serves the data-free auth probe with no version header", () => {
    const f = fixture();
    const authorized = handleUiApi(f.deps, request("/api/ui/auth", cookie(f.humanToken)));
    expect(authorized).toMatchObject({ status: 204, body: "" });
    expect(authorized?.headers?.["cache-control"]).toBe("no-store");

    const anonymous = handleUiApi(f.deps, request("/api/ui/auth", {}));
    expect(anonymous).toMatchObject({ status: 401 });
    expect(anonymous?.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(anonymous?.body ?? "{}")).toEqual({
      error: "sign in required",
      code: "unauthenticated",
    });

    const bearer = handleUiApi(
      f.deps,
      request("/api/ui/auth", { authorization: `Bearer ${f.humanToken}` }),
    );
    expect(bearer).toMatchObject({ status: 403 });
    expect(bearer?.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(bearer?.body ?? "{}")).toEqual({
      error: "cookie sign-in required",
      code: "cookie_required",
    });

    const agent = handleUiApi(
      f.deps,
      request("/api/ui/auth", {
        authorization: `Bearer ${f.agentBearerToken}`,
        ...cookie(f.humanToken),
      }),
    );
    expect(agent).toMatchObject({ status: 403 });
    expect(agent?.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(agent?.body ?? "{}")).toEqual({
      error: "agent tokens may only call the MCP endpoint",
    });
  });

  it("rejects a missing or different UI version with a reload response", () => {
    const f = fixture();
    for (const pathname of ["/api/ui/projects", "/api/ui/targets"]) {
      const missing = handleUiApi(f.deps, {
        method: "GET",
        path: pathname,
        headers: cookie(f.humanToken),
      });
      expect(missing?.status, pathname).toBe(409);
      expect(missing?.headers?.["cache-control"], pathname).toBe("no-store");
      expect(JSON.parse(missing?.body ?? "{}"), pathname).toEqual({
        error: "UI reload required",
        code: "ui_reload_required",
      });

      const stale = handleUiApi(f.deps, {
        method: "GET",
        path: pathname,
        headers: { ...cookie(f.humanToken), "x-hanse-ui-version": "1" },
      });
      expect(stale?.status, pathname).toBe(409);
    }
  });

  it("returns the target catalog for a valid human cookie", () => {
    const f = fixture();
    const response = handleUiApi(f.deps, request("/api/ui/targets", cookie(f.humanToken)));
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(response?.body ?? "{}")).toEqual({
      projects: [
        {
          id: "p",
          name: "Alpha",
          apps: [
            {
              projectId: "p",
              projectName: "Alpha",
              appKey: "web",
              kind: "app",
              master: false,
            },
          ],
        },
      ],
      master: null,
    });
  });

  it("never leaks seeded secrets through the props, chrome, or boot", () => {
    const f = fixture();
    const providerSecret = "sentinel-provider-key";
    const gitSecret = "sentinel-git-token";
    const settingSecret = "sentinel-setting-value";
    f.settings.setProviderKey("global", {}, "deepseek", providerSecret, "owner");
    f.settings.setGitAuth(
      "global",
      {},
      "https",
      { hosts: ["github.com"], username: "x-access-token", token: gitSecret },
      "owner",
    );
    f.settings.set("global", {}, "git.user.name", settingSecret, "owner");

    const site = buildSite(f.deps);
    for (const route of ROUTES) {
      const pathname = route.path.replace(":id", "p").replace(":app", "web");
      const match = matchPage(pathname);
      if (match === undefined) continue;
      const serialized = JSON.stringify(chromeFor(site, match));
      expect(serialized, route.id).not.toContain(providerSecret);
      expect(serialized, route.id).not.toContain(gitSecret);
      expect(serialized, route.id).not.toContain(settingSecret);
    }

    for (const pathname of [
      "/api/ui/overview",
      "/api/ui/handoffs",
      "/api/ui/projects/p",
      "/api/ui/skills",
      "/api/ui/targets",
    ]) {
      const props = handleUiApi(f.deps, request(pathname, cookie(f.humanToken)));
      expect(props?.status, pathname).toBe(200);
      expect(props?.body, pathname).not.toContain(providerSecret);
      expect(props?.body, pathname).not.toContain(gitSecret);
      expect(props?.body, pathname).not.toContain(settingSecret);
    }

    enable(f);
    for (const route of ROUTES.filter((candidate) => candidate.spa)) {
      const pathname =
        route.id === "skills-detail"
          ? "/skills/1"
          : route.path.replace(":id", "p").replace(":app", "web");
      const page = maybeServeSpa(
        f.deps,
        request(
          pathname,
          { ...cookie(f.humanToken), accept: "text/html" },
          route.id === "terminal" || route.id === "chat" ? { app: "web", project: "p" } : undefined,
        ),
      );
      if (route.public === true) {
        expect(page?.status, route.id).toBe(302);
        continue;
      }
      if (page?.status === 404) continue;
      expect(page?.status, route.id).toBe(200);
      expect(page?.body, route.id).not.toContain(providerSecret);
      expect(page?.body, route.id).not.toContain(gitSecret);
      // Settings props deliberately expose the effective, non-secret setting values (for example
      // the git identity); only credential material stays out. Non-settings pages never read them.
      if (!route.id.startsWith("settings-")) {
        expect(page?.body, route.id).not.toContain(settingSecret);
      }
    }
  });

  it("never leaks settings credentials through the settings page endpoint", () => {
    const f = fixture();
    const providerSecret = "sentinel-settings-provider-key";
    const gitSecret = "sentinel-settings-git-token";
    f.settings.setProviderKey("global", {}, "deepseek", providerSecret, "owner");
    f.settings.setGitAuth(
      "global",
      {},
      "https",
      { hosts: ["github.com"], username: "x-access-token", token: gitSecret },
      "owner",
    );
    f.settings.setProviderKey(
      "app",
      { projectId: "p", appKey: "web" },
      "llm-lan",
      "sentinel-app-provider-key",
      "owner",
    );
    for (const query of [
      { scope: "global" },
      { scope: "project", project: "p" },
      { scope: "app", project: "p", app: "web" },
    ]) {
      const response = handleUiApi(
        f.deps,
        request("/api/ui/settings", cookie(f.humanToken), query),
      );
      expect(response?.status, JSON.stringify(query)).toBe(200);
      expect(response?.headers?.["cache-control"], JSON.stringify(query)).toBe("no-store");
      expect(response?.body, JSON.stringify(query)).not.toContain(providerSecret);
      expect(response?.body, JSON.stringify(query)).not.toContain(gitSecret);
      expect(response?.body, JSON.stringify(query)).not.toContain("sentinel-app-provider-key");
    }
  });
});

describe("maybeServeSpa", () => {
  it("serves known pages regardless of Accept and rejects non-page requests", () => {
    const f = fixture();
    enable(f);
    expect(
      maybeServeSpa(
        f.deps,
        request("/projects", { ...cookie(f.humanToken), accept: "application/json" }),
      )?.status,
    ).toBe(200);
    expect(
      maybeServeSpa(f.deps, {
        method: "POST",
        path: "/projects",
        headers: { ...cookie(f.humanToken), accept: "text/html" },
      }),
    ).toBeUndefined();
  });

  it("rejects an agent token before auth", () => {
    const f = fixture();
    enable(f);
    const response = maybeServeSpa(
      f.deps,
      request("/projects", {
        authorization: `Bearer ${f.agentBearerToken}`,
        cookie: `hanse_token=${encodeURIComponent(f.humanToken)}`,
        accept: "text/html",
      }),
    );
    expect(response).toMatchObject({ status: 403 });
    expect(JSON.parse(response?.body ?? "{}")).toEqual({
      error: "agent tokens may only call the MCP endpoint",
    });
  });

  it("redirects a human bearer without a cookie to login", () => {
    const f = fixture();
    enable(f);
    const response = maybeServeSpa(
      f.deps,
      request("/projects", {
        authorization: `Bearer ${f.humanToken}`,
        accept: "text/html",
      }),
    );
    expect(response).toMatchObject({ status: 302 });
    expect(response?.headers?.location).toBe("/login?next=%2Fprojects");
  });

  it("serves the SPA document for a human cookie", () => {
    const f = fixture();
    enable(f);
    const response = maybeServeSpa(
      f.deps,
      request("/projects", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    expect(response).toMatchObject({ status: 200 });
    expect(response?.headers?.["cache-control"]).toBe("no-store");
    expect(response?.body).toContain('<script id="hanse-boot" type="application/json">');
    expect(response?.body).toContain("/assets/ui/@vite/client");
    expect(response?.body).not.toContain("/assets/app-content.js");
    expect(response?.body).not.toContain('<script src="/assets/app.js" defer></script>');
    expect(response?.body).toContain(
      '<aside class="sidebar" id="sidebar" aria-label="Primary"></aside>',
    );
    const payload = boot(response?.body ?? "");
    expect(payload.chrome).toMatchObject({
      title: "Projects",
      active: "projects",
      breadcrumb: [{ label: "Workbench", href: "/" }, { label: "Projects" }],
      projects: [{ id: "p", name: "Alpha", appCount: 1 }],
      masterHref: "/chat?app=master&project=hanse-master",
    });
    expect(payload.operator).toEqual({ name: "alice", initials: "AL" });
    expect(payload.routeKey).toBe(JSON.stringify(["projects", [], []]));
    expect(response?.body).not.toContain("sidebarNav");
  });

  it("boots the login document with empty chrome, a routeKey, and no operator", () => {
    const f = fixture();
    enable(f);
    const response = maybeServeSpa(
      f.deps,
      request("/login", { accept: "text/html" }, { next: "/projects" }),
    );
    expect(response).toMatchObject({ status: 200 });
    const payload = boot(response?.body ?? "");
    expect(payload.route.id).toBe("login");
    expect(payload.chrome).toEqual({
      title: "Sign in",
      active: "none",
      breadcrumb: [],
      projects: [],
      masterHref: "/chat?app=master&project=hanse-master",
      pendingCount: 0,
      sshPendingCount: 0,
    });
    expect(payload.operator).toBeUndefined();
    expect(payload.routeKey).toBe(JSON.stringify(["login", [], [["next", "/projects"]]]));
    expect(response?.body).not.toContain("/assets/app.js");
    expect(response?.body).not.toContain('class="login-plate"');
  });

  it("serves a Vue 404 boot for an unknown path and a known missing resource", () => {
    const f = fixture();
    enable(f);
    const unknown = maybeServeSpa(
      f.deps,
      request("/nope", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    expect(unknown?.status).toBe(404);
    expect(boot(unknown?.body ?? "")).toMatchObject({
      route: { id: "not-found", params: {} },
      override: "not-found",
    });

    const missing = maybeServeSpa(
      f.deps,
      request("/projects/missing", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    expect(missing?.status).toBe(404);
    expect(boot(missing?.body ?? "")).toMatchObject({ override: "not-found" });
  });

  it("returns a self-contained 503 when the UI build is missing", () => {
    const f = fixture();
    delete process.env.HANSE_UI_DEV_URL;
    process.env.HANSE_ASSETS = path.join(f.root, "empty-assets");
    const response = maybeServeSpa(
      f.deps,
      request("/projects", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    expect(response?.status).toBe(503);
    expect(response?.body).toContain("Interface unavailable");
    expect(response?.body).not.toContain("/assets/app.css");
    expect(response?.headers?.["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("boots overview and project props for known routes", () => {
    const f = fixture();
    enable(f);
    const overview = maybeServeSpa(
      f.deps,
      request("/", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    const overviewBoot = boot(overview?.body ?? "");
    expect(overviewBoot.route.id).toBe("overview");
    expect(overviewBoot.props.counts).toMatchObject({ projects: 1, applications: 1 });
    expect(overviewBoot.chrome).toMatchObject({ title: "Fleet overview", active: "overview" });

    const project = maybeServeSpa(
      f.deps,
      request("/projects/p", { ...cookie(f.humanToken), accept: "text/html" }),
    );
    const projectBoot = boot(project?.body ?? "");
    expect(projectBoot.route.id).toBe("project");
    expect(projectBoot.props.project).toMatchObject({ id: "p", name: "Alpha" });
    expect(projectBoot.chrome).toMatchObject({
      title: "Alpha",
      active: "project",
      activeProjectId: "p",
    });
  });

  it("boots handoff props for the handoffs document", () => {
    const f = fixture();
    enable(f);
    const response = maybeServeSpa(
      f.deps,
      request(
        "/handoffs",
        { ...cookie(f.humanToken), accept: "text/html" },
        { filter: "waiting", q: "  demo  " },
      ),
    );
    expect(response).toMatchObject({ status: 200 });
    const payload = boot(response?.body ?? "");
    expect(payload.route.id).toBe("handoffs");
    expect(payload.props.filter).toBe("waiting");
    expect(payload.props.query).toBe("demo");
    expect(payload.props.counts).toEqual({
      all: 0,
      waiting: 0,
      active: 0,
      closed: 0,
      replies: 0,
      cross: 0,
    });
    expect(payload.props.rows).toEqual([]);
    expect(payload.chrome).toMatchObject({ title: "Handoffs", active: "handoffs" });
  });
});
