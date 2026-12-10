import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoordinatorService } from "../src/coordinator/service.js";
import { GitService } from "../src/git/service.js";
import type { HttpDeps } from "../src/http/handler.js";
import { createHttpServer } from "../src/http/server.js";
import { createPrincipal } from "../src/identity/principals.js";
import type { OpencodeMessage } from "../src/opencode/client.js";
import type { InstanceManager } from "../src/opencode/manager.js";
import { openDatabase, runMigrations, type SqliteDatabase } from "../src/store/index.js";

const dirs: string[] = [];
const databases: SqliteDatabase[] = [];
const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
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
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function message(parts: Array<Record<string, unknown>>): OpencodeMessage {
  return { info: { id: "msg_1", role: "assistant" }, parts: parts as OpencodeMessage["parts"] };
}

async function upstream(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ endpoint: string; calls: string[] }> {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    calls.push(request.url ?? "");
    handler(request, response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { endpoint: `http://127.0.0.1:${address.port}`, calls };
}

interface Setup {
  db: SqliteDatabase;
  deps: HttpDeps;
  token: string;
  base: string;
  upstreamCalls: () => string[];
}

async function setup(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Setup> {
  const upstreamServer = await upstream(handler);
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-part-body-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  databases.push(db);
  runMigrations(db);
  const now = new Date().toISOString();
  const workspaceRoot = path.join(dir, "workspace");
  const projectRoot = path.join(workspaceRoot, "project");
  db.prepare(
    "INSERT INTO projects (id,name,base_branch,root_path,created_at,updated_at) VALUES ('p','P','main',?,?,?)",
  ).run(projectRoot, now, now);
  db.prepare(
    "INSERT INTO apps (id,project_id,app_key,path,contract,created_at) VALUES ('p:a','p','a','app','AGENTS.md',?)",
  ).run(now);
  const manager = {
    endpointFor: () => upstreamServer.endpoint,
    ensure: async () => upstreamServer.endpoint,
  } as unknown as InstanceManager;
  const project = {
    id: "p",
    name: "P",
    rootPath: projectRoot,
    workspaceRoot,
    service: new CoordinatorService(db, "p"),
  };
  const deps: HttpDeps = {
    db,
    workspaceRoot,
    git: new GitService({ workspaceRoot }),
    getProjects: () => [project],
    manager,
  };
  const server = createHttpServer(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    db,
    deps,
    token: createPrincipal(db, { kind: "human", name: "operator" }).token,
    base: `http://127.0.0.1:${address.port}`,
    upstreamCalls: () => upstreamServer.calls,
  };
}

function auth(f: Setup): Record<string, string> {
  return { authorization: `Bearer ${f.token}`, "x-hanse-ui-version": "2" };
}

function partUrl(f: Setup, part: string, query = "project=p"): string {
  return `${f.base}/api/apps/a/sessions/ses_1/messages/msg_1/parts/${encodeURIComponent(
    part,
  )}?${query}`;
}

function historyUrl(f: Setup): string {
  return `${f.base}/api/apps/a/sessions/ses_1/messages?project=p`;
}

async function body(response: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await response.text()) as Record<string, unknown>;
}

interface PartView {
  id?: string;
  type?: string;
  text?: string;
  bodyOmitted?: boolean;
  tool?: string;
  callID?: string;
  state?: {
    status?: string;
    title?: string;
    input?: { command?: string };
    time?: unknown;
    output?: unknown;
    metadata?: {
      output?: unknown;
      files?: unknown;
      diff?: unknown;
      filediff?: unknown;
    };
  };
}

function partsOf(payload: Record<string, unknown>): PartView[] {
  const messages = payload.messages as Array<{ parts: PartView[] }>;
  return messages[0]?.parts ?? [];
}

describe("history part body omission", () => {
  it("omits tool output and reasoning text while leaving text parts intact", async () => {
    const f = await setup((request, response) => {
      if (request.method === "GET" && request.url === "/session/ses_1/message") {
        json(response, [
          message([
            { id: "prt_text", type: "text", text: "hello" },
            { id: "prt_reason", type: "reasoning", text: "thinking deeply" },
            {
              id: "prt_tool",
              type: "tool",
              tool: "bash",
              callID: "call_1",
              state: {
                status: "completed",
                input: { command: "ls" },
                title: "Run ls",
                time: { start: 1, end: 2 },
                output: "tool output",
                metadata: {
                  output: "meta output",
                  files: [{ path: "x" }],
                  diff: "diff",
                  filediff: { path: "y" },
                },
              },
            },
          ]),
        ]);
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });

    const response = await fetch(historyUrl(f), { headers: auth(f) });
    expect(response.status).toBe(200);
    const parts = partsOf(await body(response));
    const byId = new Map(parts.map((part) => [part.id, part]));

    const text = byId.get("prt_text");
    expect(text?.text).toBe("hello");
    expect(text?.bodyOmitted).toBeUndefined();

    const reasoning = byId.get("prt_reason");
    expect(reasoning?.text).toBeUndefined();
    expect(reasoning?.bodyOmitted).toBe(true);

    const tool = byId.get("prt_tool");
    expect(tool?.bodyOmitted).toBe(true);
    expect(tool?.tool).toBe("bash");
    expect(tool?.callID).toBe("call_1");
    expect(tool?.state?.status).toBe("completed");
    expect(tool?.state?.title).toBe("Run ls");
    expect(tool?.state?.input).toEqual({ command: "ls" });
    expect(tool?.state?.time).toEqual({ start: 1, end: 2 });
    expect(tool?.state?.output).toBeUndefined();
    expect(tool?.state?.metadata?.output).toBeUndefined();
    expect(tool?.state?.metadata?.files).toBeUndefined();
    expect(tool?.state?.metadata?.diff).toBeUndefined();
    expect(tool?.state?.metadata?.filediff).toBeUndefined();
  });
});

describe("part body route", () => {
  function single(part: Record<string, unknown>): (r: IncomingMessage, s: ServerResponse) => void {
    return (request, response) => {
      if (request.method === "GET" && request.url === "/session/ses_1/message/msg_1") {
        json(response, message([part]));
        return;
      }
      response.writeHead(404);
      response.end("missing");
    };
  }

  it("returns the bounded body by default and the raw body for full=1", async () => {
    const raw = "y".repeat(80 * 1024);
    const f = await setup(single({ id: "prt_1", type: "text", text: raw }));

    const bounded = await fetch(partUrl(f, "prt_1"), { headers: auth(f) });
    expect(bounded.status).toBe(200);
    const boundedPayload = await body(bounded);
    const boundedPart = boundedPayload.part as PartView;
    expect(typeof boundedPart.text).toBe("string");
    expect((boundedPart.text ?? "").length).toBeLessThan(raw.length);
    expect(boundedPayload.truncated).toBeDefined();

    const full = await fetch(partUrl(f, "prt_1", "project=p&full=1"), { headers: auth(f) });
    expect(full.status).toBe(200);
    const fullPayload = await body(full);
    expect((fullPayload.part as PartView).text).toBe(raw);
    expect(fullPayload.truncated).toBeUndefined();
  });

  it("returns 404 for an unknown part id and for a non-allowed part type", async () => {
    const f = await setup((request, response) => {
      if (request.method === "GET" && request.url === "/session/ses_1/message/msg_1") {
        json(response, message([{ id: "prt_1", type: "step-start" }]));
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });

    const unknown = await fetch(partUrl(f, "prt_404"), { headers: auth(f) });
    expect(unknown.status).toBe(404);
    expect(await body(unknown)).toMatchObject({ code: "part_not_found" });

    const disallowed = await fetch(partUrl(f, "prt_1"), { headers: auth(f) });
    expect(disallowed.status).toBe(404);
    expect(await body(disallowed)).toMatchObject({ code: "part_not_found" });
  });

  it("returns 405 for a non-GET method", async () => {
    const f = await setup(single({ id: "prt_1", type: "text", text: "hello" }));
    const response = await fetch(partUrl(f, "prt_1"), { method: "POST", headers: auth(f) });
    expect(response.status).toBe(405);
  });

  it("returns 502 part_too_large when full=1 exceeds the 8 MiB response cap", async () => {
    const raw = "z".repeat(8 * 1024 * 1024 + 1024);
    const f = await setup(single({ id: "prt_1", type: "text", text: raw }));

    const response = await fetch(partUrl(f, "prt_1", "project=p&full=1"), { headers: auth(f) });
    expect(response.status).toBe(502);
    expect(await body(response)).toMatchObject({ code: "part_too_large" });
  }, 20_000);
});
