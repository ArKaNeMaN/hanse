import http, {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { gzipSync } from "node:zlib";
import { handleLocalEvents, handleLocalHttp, isLocalEventsPath } from "../local/http.js";
import { verifyAgentToken } from "../mcp/agent-tokens.js";
import { handleAgentMediaDownload } from "./agent-media.js";
import { findApp } from "./apps.js";
import { isHumanCookie } from "./auth.js";
import {
  handleAttachmentDownload,
  handleAttachmentUpload,
  handleChat,
  handleStart,
  handleStop,
  isStartRoute,
  isStopRoute,
  streamSessionEvents,
} from "./chat.js";
import { handleCommands, isCommandsRoute } from "./commands.js";
import { handleContext, isContextRoute } from "./context.js";
import { buildSite, type SiteModel } from "./dashboard.js";
import { handleDeletion, isDeletionRoute } from "./deletion.js";
import {
  closeWebSocket,
  drainingResponse,
  handleDeploy,
  isDeployRoute,
  isLongLivedStreamPath,
} from "./deploy.js";
import { httpLocale, type ServerTranslator } from "./errors.js";
import { handleGit } from "./git.js";
import { type HttpDeps, type HttpRequest, type HttpResponse, handleRequest } from "./handler.js";
import { handleHandoffHttp } from "./handoff.js";
import { ideStartupResponse } from "./ide-startup.js";
import { handleImages } from "./images.js";
import { handleInlineMediaDownload } from "./inline-media.js";
import { handleInternalMcp } from "./internal-mcp.js";
import { handleMemory, isMemoryRoute } from "./memory.js";
import { handleModelCatalogUiApi, isModelCatalogUiPath } from "./model-catalog.js";
import { isHtmlPageRequest } from "./page-request.js";
import { handlePartBody } from "./part-body.js";
import {
  previewNotFoundPage,
  proxyPreviewHttp,
  proxyPreviewUpgrade,
  rejectUpgrade,
} from "./preview-proxy.js";
import { handlePreviews, isPreviewsRoute } from "./previews.js";
import {
  handleProcess,
  isProcessEventsRoute,
  isProcessRoute,
  streamProcessEvents,
} from "./process.js";
import { handlePrompts, streamAppEvents } from "./prompts.js";
import { createRecentSessionsService, type OverviewChats } from "./recent-sessions.js";
import { handleSettings, isSettingsRoute } from "./settings.js";
import { handleSkillSources, isSkillSourcesRoute } from "./skill-sources.js";
import { handleSkills, isSkillsRoute } from "./skills.js";
import { handleAppUiApi, handleUiApi, isAppUiPath, maybeServeSpa } from "./spa.js";
import { handleSsh, isSshRoute } from "./ssh.js";
import { staticErrorResponse } from "./static-error.js";
import { proxyTerminalUpgrade } from "./terminal.js";

const IDE_PORT = Number(process.env.HANSE_IDE_PORT ?? 8080);
const IDE_HOST = process.env.HANSE_IDE_HOST ?? "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;
// Draft text and message sends carry a 32 KiB operator text plus JSON escaping.
const MAX_CHAT_BODY_BYTES = 256 * 1024;
// A skill may carry up to 8 MiB of arbitrary files plus base64 and JSON expansion.
const MAX_SKILLS_BODY_BYTES = 16 * 1024 * 1024;
// A master write_file carries up to 256 KiB of text plus JSON escaping and the RPC envelope.
const MAX_INTERNAL_MCP_BODY_BYTES = 1024 * 1024;
const PREVIEW_PATH = /^\/preview\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/;

function decodePreviewSegment(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function writePreviewNotFound(
  response: ServerResponse,
  locale: ReturnType<typeof httpLocale>,
): void {
  response.writeHead(404, {
    "content-type": "text/html; charset=utf-8",
    "content-language": locale.locale,
  });
  response.end(previewNotFoundPage(locale.preferences));
}

function bodyLimitFor(url: string): number {
  if (url.startsWith("/api/skills")) {
    return MAX_SKILLS_BODY_BYTES;
  }
  if (url.startsWith("/internal/mcp")) {
    return MAX_INTERNAL_MCP_BODY_BYTES;
  }
  const pathname = url.split("?")[0] ?? url;
  if (
    /^\/api\/apps\/[^/]+\/sessions\/[^/]+\/(?:draft|messages)$/.test(pathname) ||
    /^\/api\/local\/targets\/[^/]+\/sessions\/[^/]+\/(?:draft|messages)$/.test(pathname)
  ) {
    return MAX_CHAT_BODY_BYTES;
  }
  return MAX_BODY_BYTES;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("request body too large");
    this.name = "PayloadTooLargeError";
  }
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    request.on("data", (chunk: Buffer) => {
      if (rejected) {
        return;
      }
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!rejected) {
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    request.on("error", (error) => {
      if (!rejected) {
        reject(error);
      }
    });
  });
}

function presentedBearer(request: IncomingMessage): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization?.trim() ?? "");
  const token = match?.[1]?.trim();
  return token === undefined || token.length === 0 ? undefined : token;
}

function isManagedAgentToken(deps: HttpDeps, request: IncomingMessage): boolean {
  const token = presentedBearer(request);
  return token !== undefined && verifyAgentToken(deps.db, token) !== undefined;
}

function rejectAgentToken(response: ServerResponse, tr: ServerTranslator): void {
  response.writeHead(403, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(
    JSON.stringify({
      error: tr("errors.api.agentTokenForbidden"),
      code: "agent_token_forbidden",
    }),
  );
}

function httpRequestFor(request: IncomingMessage, url: URL, body: string): HttpRequest {
  return {
    method: request.method ?? "GET",
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: {
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      accept: request.headers.accept,
      "content-type": request.headers["content-type"],
      "x-hanse-fragment": Array.isArray(request.headers["x-hanse-fragment"])
        ? request.headers["x-hanse-fragment"][0]
        : request.headers["x-hanse-fragment"],
      "x-hanse-client": Array.isArray(request.headers["x-hanse-client"])
        ? request.headers["x-hanse-client"][0]
        : request.headers["x-hanse-client"],
      "x-hanse-ui-version": Array.isArray(request.headers["x-hanse-ui-version"])
        ? request.headers["x-hanse-ui-version"][0]
        : request.headers["x-hanse-ui-version"],
    },
    body,
    origin: request.headers.origin,
    host: request.headers.host,
  };
}

function acceptsGzip(request: IncomingMessage): boolean {
  return (request.headers["accept-encoding"] ?? "").split(",").some((value) => {
    const [encoding, ...parameters] = value.trim().toLowerCase().split(";");
    if (encoding !== "gzip" && encoding !== "*") {
      return false;
    }
    return !parameters.some((parameter) => parameter.trim() === "q=0");
  });
}

function isCompressible(contentType: string): boolean {
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType === "text/event-stream") {
    return false;
  }
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/javascript" ||
    mediaType === "application/xml" ||
    mediaType === "image/svg+xml"
  );
}

/**
 * The `/projects` first-load budget (S16) is measured from browser transfer bytes, so server
 * responses are gzip-compressed when the caller offers it. Small bodies stay uncompressed because
 * the gzip frame costs more than it saves.
 */
function writeHttpResponse(
  request: IncomingMessage,
  response: ServerResponse,
  result: HttpResponse,
): void {
  const headers: Record<string, string> = {
    "content-type": result.contentType,
    ...(result.headers ?? {}),
  };
  let body: string | Buffer = result.bodyBytes ?? result.body;
  if (
    result.bodyBytes === undefined &&
    result.body.length > 1024 &&
    result.headers?.["content-encoding"] === undefined &&
    isCompressible(result.contentType) &&
    acceptsGzip(request)
  ) {
    body = gzipSync(result.body);
    headers["content-encoding"] = "gzip";
    headers.vary = "accept-encoding";
  }
  response.writeHead(result.status, headers);
  response.end(body);
}

function proxyHttp(
  request: IncomingMessage,
  response: ServerResponse,
  workspaceRoot: string,
): void {
  const parsed = new URL(request.url ?? "/", "http://localhost");
  const folder = parsed.searchParams.get("folder");
  if (folder !== null) {
    const resolved = path.resolve(folder);
    const root = path.resolve(workspaceRoot);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      parsed.searchParams.set("folder", root);
      process.stderr.write("hanse: ide folder outside workspace rejected\n");
    }
  }
  const stripped = parsed.pathname.replace(/^\/ide/, "");
  const target = `${stripped || "/"}${parsed.search}`;
  const upstream = http.request(
    {
      host: IDE_HOST,
      port: IDE_PORT,
      method: request.method,
      path: target,
      headers: { ...request.headers },
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) {
      response.writeHead(502);
    }
    response.end();
  });
  request.pipe(upstream);
}

export function createHttpServer(deps: HttpDeps): Server {
  const manager = deps.manager;
  if (manager !== undefined && typeof manager.startChatMaintenance === "function") {
    manager.startChatMaintenance();
  }
  const recentSessions = createRecentSessionsService({
    manager: deps.manager,
    dispatcher: deps.dispatcher,
  });
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    let localeCache: ReturnType<typeof httpLocale> | undefined;
    const locale = () => (localeCache ??= httpLocale(deps.settings));
    const tr: ServerTranslator = (key, params, count) => locale().tr(key, params, count);

    if (
      url.pathname !== "/internal/mcp" &&
      url.pathname !== "/api/local/plugin.js" &&
      isManagedAgentToken(deps, request)
    ) {
      rejectAgentToken(response, tr);
      return;
    }

    const gateRequest = httpRequestFor(request, url, "");
    const blocked = drainingResponse(deps, gateRequest);
    if (blocked !== undefined) {
      writeHttpResponse(request, response, blocked);
      return;
    }
    const endRequest = deps.drain?.trackHttp(
      !isLongLivedStreamPath(url.pathname) &&
        !isDeployRoute(url.pathname) &&
        url.pathname !== "/healthz" &&
        url.pathname !== "/readyz",
    );
    if (endRequest !== undefined) {
      response.once("finish", endRequest);
      response.once("close", endRequest);
    }

    if (url.pathname === "/api/ide/status") {
      if ((request.method ?? "GET") !== "GET") {
        response.writeHead(405, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          allow: "GET",
        });
        response.end(JSON.stringify({ error: tr("errors.api.methodNotAllowed") }));
        return;
      }
      if (!isHumanCookie(deps, request.headers.cookie)) {
        response.writeHead(401, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify({ error: tr("errors.api.signInRequired") }));
        return;
      }
      if (deps.ide === undefined) {
        response.writeHead(503, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(
          JSON.stringify({
            error: tr("errors.ide.unavailable"),
            code: "ide_unavailable",
          }),
        );
        return;
      }
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(deps.ide.status()));
      return;
    }

    if (url.pathname === "/ide" || url.pathname.startsWith("/ide/")) {
      if (!isHumanCookie(deps, request.headers.cookie)) {
        const next = encodeURIComponent(`${url.pathname}${url.search}`);
        response.writeHead(302, { location: `/login?next=${next}` });
        response.end();
        return;
      }
      if (deps.ide !== undefined) {
        const status = deps.ide.ensureAccess();
        if (status.state !== "ready") {
          const documentRequest =
            ((request.method ?? "GET") === "GET" || request.method === "HEAD") &&
            (url.pathname === "/ide" || url.pathname === "/ide/") &&
            (request.headers.accept ?? "").includes("text/html");
          if (documentRequest) {
            writeHttpResponse(request, response, ideStartupResponse(status, locale().preferences));
            return;
          }
          response.writeHead(503, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "retry-after": "1",
          });
          response.end(
            JSON.stringify({
              error: tr("errors.ide.starting"),
              code: "ide_starting",
              state: status.state,
              phase: status.phase,
            }),
          );
          return;
        }
        deps.ide.touch();
      }
      proxyHttp(request, response, deps.workspaceRoot);
      return;
    }

    if (url.pathname === "/preview" || url.pathname.startsWith("/preview/")) {
      const match = PREVIEW_PATH.exec(url.pathname);
      if (match === null) {
        writePreviewNotFound(response, locale());
        return;
      }
      if (!isHumanCookie(deps, request.headers.cookie)) {
        const method = request.method ?? "GET";
        if (method === "GET" || method === "HEAD") {
          const next = encodeURIComponent(`${url.pathname}${url.search}`);
          response.writeHead(302, { location: `/login?next=${next}` });
          response.end();
          return;
        }
        response.writeHead(401, { "content-type": "application/json; charset=utf-8" });
        response.end(
          JSON.stringify({ error: tr("errors.api.signInRequired"), code: "preview_auth_required" }),
        );
        return;
      }
      const previews = deps.previews;
      const projectId = decodePreviewSegment(match[1]);
      const appKey = decodePreviewSegment(match[2]);
      const key = decodePreviewSegment(match[3]);
      if (
        previews === undefined ||
        projectId === undefined ||
        appKey === undefined ||
        key === undefined
      ) {
        writePreviewNotFound(response, locale());
        return;
      }
      const found = findApp(deps, projectId, appKey);
      const preview = found === undefined ? undefined : previews.get(found.app.id, key);
      if (
        found === undefined ||
        preview === undefined ||
        preview.appId !== found.app.id ||
        preview.projectId !== found.project.id ||
        preview.appKey !== found.app.appKey
      ) {
        writePreviewNotFound(response, locale());
        return;
      }
      if (match[4] === undefined) {
        response.writeHead(302, { location: `${url.pathname}/${url.search}` });
        response.end();
        return;
      }
      proxyPreviewHttp(deps, request, response, preview, undefined, locale().preferences);
      return;
    }

    const isAttachmentUpload =
      request.method === "POST" && /^\/api\/apps\/[^/]+\/attachments$/.test(url.pathname);
    const isAttachmentDownload =
      (request.method === "GET" || request.method === "HEAD") &&
      /^\/api\/apps\/[^/]+\/attachments\/[^/]+$/.test(url.pathname);
    if (isAttachmentUpload || isAttachmentDownload) {
      const handler = isAttachmentUpload ? handleAttachmentUpload : handleAttachmentDownload;
      void handler(deps, request, response, url).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ error: tr("errors.server.attachmentRequestFailed") }));
        } else {
          response.end();
        }
      });
      return;
    }
    const isAgentMediaDownload =
      (request.method === "GET" || request.method === "HEAD") &&
      /^\/api\/apps\/[^/]+\/agent-media\/[^/]+$/.test(url.pathname);
    if (isAgentMediaDownload) {
      void handleAgentMediaDownload(deps, request, response, url).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ error: tr("errors.server.agentMediaRequestFailed") }));
        } else {
          response.end();
        }
      });
      return;
    }
    const isInlineMediaPath =
      /^\/api\/apps\/[^/]+\/sessions\/[^/]+\/messages\/[^/]+\/parts\/[^/]+\/inline$/.test(
        url.pathname,
      );
    if (isInlineMediaPath && request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({ error: tr("errors.api.methodNotAllowed") }));
      return;
    }
    if (isInlineMediaPath) {
      void handleInlineMediaDownload(deps, request, response, url).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(JSON.stringify({ error: tr("errors.server.inlineMediaRequestFailed") }));
        } else {
          response.end();
        }
      });
      return;
    }
    const isPartBodyPath =
      /^\/api\/apps\/[^/]+\/sessions\/[^/]+\/messages\/[^/]+\/parts\/[^/]+$/.test(url.pathname);
    if (isPartBodyPath && request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({ error: tr("errors.api.methodNotAllowed") }));
      return;
    }
    if (isPartBodyPath) {
      void handlePartBody(deps, request, response, url).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(JSON.stringify({ error: tr("errors.server.partBodyRequestFailed") }));
        } else {
          response.end();
        }
      });
      return;
    }

    const pageRequest = httpRequestFor(request, url, "");
    let overviewContext: { site: SiteModel; overviewChats: OverviewChats } | undefined;
    const wantsOverview =
      pageRequest.method === "GET" &&
      (pageRequest.path === "/api/ui/overview" ||
        (pageRequest.path === "/" && isHtmlPageRequest(pageRequest)));
    if (wantsOverview && isHumanCookie(deps, request.headers.cookie)) {
      try {
        const site = buildSite(deps);
        overviewContext = { site, overviewChats: await recentSessions.load(site) };
      } catch {
        overviewContext = undefined;
      }
    }
    let spaResponse: HttpResponse | undefined;
    try {
      spaResponse = maybeServeSpa(deps, pageRequest, overviewContext);
    } catch {
      if (!response.headersSent) {
        if (isHtmlPageRequest(pageRequest)) {
          writeHttpResponse(
            request,
            response,
            staticErrorResponse({
              status: 500,
              titleKey: "static.coordinatorError",
              messageKey: "static.coordinatorErrorMessage",
              action: { href: "/", labelKey: "static.openOverview" },
              preferences: locale().preferences,
            }),
          );
        } else {
          response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ error: tr("errors.server.requestFailed") }));
        }
      } else {
        response.end();
      }
      return;
    }
    if (spaResponse !== undefined) {
      writeHttpResponse(request, response, spaResponse);
      return;
    }
    if (url.pathname === "/api/ui" || url.pathname.startsWith("/api/ui/")) {
      if (isModelCatalogUiPath(url.pathname)) {
        const catalogUi = handleModelCatalogUiApi(deps, pageRequest);
        void catalogUi
          .then((uiResponse) => {
            if (uiResponse === undefined) {
              response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
              response.end(JSON.stringify({ error: tr("errors.api.notFound") }));
              return;
            }
            writeHttpResponse(request, response, uiResponse);
          })
          .catch(() => {
            if (!response.headersSent) {
              response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
              response.end(JSON.stringify({ error: tr("errors.server.requestFailed") }));
            } else {
              response.end();
            }
          });
        return;
      }
      if (isAppUiPath(url.pathname)) {
        const appUi = handleAppUiApi(deps, pageRequest);
        void appUi
          .then((uiResponse) => {
            if (uiResponse === undefined) {
              response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
              response.end(JSON.stringify({ error: tr("errors.api.notFound") }));
              return;
            }
            writeHttpResponse(request, response, uiResponse);
          })
          .catch(() => {
            if (!response.headersSent) {
              response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
              response.end(JSON.stringify({ error: tr("errors.server.requestFailed") }));
            } else {
              response.end();
            }
          });
        return;
      }
      const uiResponse = handleUiApi(deps, pageRequest, overviewContext);
      if (uiResponse !== undefined) {
        writeHttpResponse(request, response, uiResponse);
        return;
      }
    }

    void readBody(request, bodyLimitFor(request.url ?? ""))
      .then(async (body) => {
        const httpRequest = httpRequestFor(request, url, body);
        if (isLocalEventsPath(url.pathname)) {
          await handleLocalEvents(deps, httpRequest, response);
          return;
        }
        const localResult = await handleLocalHttp(deps, httpRequest);
        if (localResult !== undefined) {
          writeHttpResponse(request, response, localResult);
          return;
        }
        const deployResult = await handleDeploy(deps, httpRequest);
        if (deployResult !== undefined) {
          writeHttpResponse(request, response, deployResult);
          return;
        }
        const handoffResult = await handleHandoffHttp(deps, httpRequest);
        if (handoffResult !== undefined) {
          response.writeHead(handoffResult.status, {
            "content-type": handoffResult.contentType,
            ...(handoffResult.headers ?? {}),
          });
          response.end(handoffResult.body);
          return;
        }
        if (isDeletionRoute(httpRequest.method, url.pathname)) {
          const deletionResult = await handleDeletion(deps, httpRequest);
          if (deletionResult !== undefined) {
            response.writeHead(deletionResult.status, {
              "content-type": deletionResult.contentType,
              ...(deletionResult.headers ?? {}),
            });
            response.end(deletionResult.body);
            return;
          }
        }
        const isEvents = /^\/api\/apps\/[^/]+\/sessions\/[^/]+\/events$/.test(url.pathname);
        if (isEvents && (request.method ?? "GET") === "GET") {
          await streamSessionEvents(deps, httpRequest, response);
          return;
        }
        const isAppEvents = /^\/api\/apps\/[^/]+\/events$/.test(url.pathname);
        if (isAppEvents) {
          await streamAppEvents(deps, httpRequest, response);
          return;
        }
        if (isProcessEventsRoute(httpRequest.method, url.pathname)) {
          await streamProcessEvents(deps, httpRequest, response);
          return;
        }
        const isImages =
          url.pathname === "/api/images/usage" ||
          url.pathname === "/api/images/gc" ||
          /^\/api\/apps\/[^/]+\/(?:build|image(?:\/(?:logs|rollback|check|history(?:\/[^/]+\/log)?))?)$/.test(
            url.pathname,
          );
        const isGit = /^\/api\/projects\/[^/]+\/apps\/[^/]+\/git(?:\/|$)/.test(url.pathname);
        const isPrompts =
          /^\/api\/apps\/[^/]+\/(?:prompts|questions\/[^/]+\/(?:reply|reject)|permissions\/(?:[^/]+\/reply|saved(?:\/[^/]+)?)|sessions\/[^/]+\/todo)$/.test(
            url.pathname,
          );
        const isSettings = isSettingsRoute(httpRequest.method, url.pathname);
        const isSkills = isSkillsRoute(httpRequest.method, url.pathname);
        const isSkillSources = isSkillSourcesRoute(httpRequest.method, url.pathname);
        const isInternalMcp =
          (httpRequest.method ?? "GET") === "POST" && url.pathname === "/internal/mcp";
        const isSsh = isSshRoute(httpRequest.method, url.pathname);
        const isContext = isContextRoute(httpRequest.method, url.pathname);
        const isCommands = isCommandsRoute(httpRequest.method, url.pathname);
        const isRuntime = /^\/api\/apps\/[^/]+\/runtime$/.test(url.pathname);
        const isPreviews = isPreviewsRoute(httpRequest.method, url.pathname);
        const isProcess = isProcessRoute(httpRequest.method, url.pathname);
        const isMemory = isMemoryRoute(httpRequest.method, url.pathname);
        const isStart = isStartRoute(httpRequest.method, url.pathname);
        const isStop = isStopRoute(url.pathname);
        const isChat =
          !isRuntime &&
          !isProcess &&
          !isMemory &&
          (url.pathname === "/chat" || url.pathname.startsWith("/api/apps/"));
        const result = isImages
          ? await handleImages(deps, httpRequest)
          : isGit
            ? await handleGit(deps, httpRequest)
            : isPrompts
              ? await handlePrompts(deps, httpRequest)
              : isSettings
                ? await handleSettings(deps, httpRequest)
                : isSkills
                  ? await handleSkills(deps, httpRequest)
                  : isSkillSources
                    ? await handleSkillSources(deps, httpRequest)
                    : isInternalMcp
                      ? await handleInternalMcp(deps, httpRequest)
                      : isSsh
                        ? await handleSsh(deps, httpRequest)
                        : isContext
                          ? await handleContext(deps, httpRequest)
                          : isCommands
                            ? await handleCommands(deps, httpRequest)
                            : isPreviews
                              ? await handlePreviews(deps, httpRequest)
                              : isProcess
                                ? handleProcess(deps, httpRequest)
                                : isMemory
                                  ? handleMemory(deps, httpRequest)
                                  : isStart
                                    ? await handleStart(deps, httpRequest)
                                    : isStop
                                      ? await handleStop(deps, httpRequest)
                                      : isChat
                                        ? await handleChat(deps, httpRequest)
                                        : handleRequest(deps, httpRequest);
        writeHttpResponse(request, response, result);
      })
      .catch((error: unknown) => {
        if (error instanceof PayloadTooLargeError) {
          const localMessageSend =
            request.method === "POST" &&
            /^\/api\/local\/targets\/[^/]+\/sessions\/[^/]+\/messages$/.test(url.pathname);
          response.writeHead(413, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(
            JSON.stringify({
              error: tr("errors.api.payloadTooLarge"),
              code: "payload_too_large",
              ...(localMessageSend ? { outcome: "not_sent" } : {}),
            }),
          );
          return;
        }
        if (!response.headersSent && isHtmlPageRequest(pageRequest)) {
          writeHttpResponse(
            request,
            response,
            staticErrorResponse({
              status: 500,
              titleKey: "static.coordinatorError",
              messageKey: "static.coordinatorErrorMessage",
              action: { href: "/", labelKey: "static.openOverview" },
              preferences: locale().preferences,
            }),
          );
          return;
        }
        response.writeHead(500, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
        );
      });
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = request.url ?? "";
    const upgradeUrl = new URL(url, "http://localhost");
    if (upgradeUrl.pathname === "/api/local/link") {
      if (deps.drain?.isDraining() === true || deps.drain?.isShuttingDown() === true) {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
      }
      if (deps.local === undefined) {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
      }
      const unregisterStream = deps.drain?.registerStream(() => closeWebSocket(socket));
      if (unregisterStream !== undefined) {
        socket.once("close", unregisterStream);
      }
      deps.local.acceptLink(request, socket, head);
      return;
    }
    if (isManagedAgentToken(deps, request)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (deps.drain?.isDraining() === true || deps.drain?.isShuttingDown() === true) {
      closeWebSocket(socket);
      return;
    }
    const unregisterStream = deps.drain?.registerStream(() => closeWebSocket(socket));
    if (unregisterStream !== undefined) {
      socket.once("close", unregisterStream);
    }
    if (/^\/api\/apps\/[^/]+\/terminal(?:\?|$)/.test(url)) {
      void proxyTerminalUpgrade(deps, request, socket, head).catch(() => socket.destroy());
      return;
    }
    if (upgradeUrl.pathname === "/preview" || upgradeUrl.pathname.startsWith("/preview/")) {
      const match = PREVIEW_PATH.exec(upgradeUrl.pathname);
      if (match === null) {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      if (!isHumanCookie(deps, request.headers.cookie)) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const previews = deps.previews;
      const projectId = decodePreviewSegment(match[1]);
      const appKey = decodePreviewSegment(match[2]);
      const key = decodePreviewSegment(match[3]);
      if (
        previews === undefined ||
        projectId === undefined ||
        appKey === undefined ||
        key === undefined
      ) {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      const found = findApp(deps, projectId, appKey);
      const preview = found === undefined ? undefined : previews.get(found.app.id, key);
      if (
        found === undefined ||
        preview === undefined ||
        preview.appId !== found.app.id ||
        preview.projectId !== found.project.id ||
        preview.appKey !== found.app.appKey
      ) {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      const origin = request.headers.origin;
      if (origin !== undefined) {
        const host = request.headers.host;
        if (origin === "null" || host === undefined || host.length === 0) {
          rejectUpgrade(socket, 403, "Forbidden");
          return;
        }
        let originHost: string;
        try {
          originHost = new URL(origin).host;
        } catch {
          rejectUpgrade(socket, 403, "Forbidden");
          return;
        }
        if (originHost !== host) {
          rejectUpgrade(socket, 403, "Forbidden");
          return;
        }
      }
      proxyPreviewUpgrade(deps, request, socket, head, preview);
      return;
    }
    if (!url.startsWith("/ide") || !isHumanCookie(deps, request.headers.cookie)) {
      socket.destroy();
      return;
    }
    if (deps.ide !== undefined) {
      const status = deps.ide.ensureAccess();
      if (status.state !== "ready") {
        rejectUpgrade(socket, 503, "IDE is starting");
        return;
      }
      const release = deps.ide.trackWebSocket();
      socket.once("close", release);
      deps.ide.touch();
    }
    const connection = net.connect(IDE_PORT, IDE_HOST, () => {
      const target = url.replace(/^\/ide/, "") || "/";
      const lines = [`${request.method} ${target} HTTP/${request.httpVersion}`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      }
      connection.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) {
        connection.write(head);
      }
      socket.pipe(connection);
      connection.pipe(socket);
    });
    connection.on("error", () => socket.destroy());
    socket.on("error", () => connection.destroy());
  });

  return server;
}
