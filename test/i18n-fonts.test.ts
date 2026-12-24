import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type HttpDeps, handleRequest } from "../src/http/handler.js";

describe("self-hosted code font serving", () => {
  it("serves Fira Code woff2 bytes with font content type and immutable caching", () => {
    const relative = "vendor/firacode/5.3.1/fira-code-latin-wght-normal.woff2";
    const response = handleRequest({} as HttpDeps, {
      method: "GET",
      path: `/assets/${relative}`,
      headers: {},
    });
    expect(response.status).toBe(200);
    expect(response.contentType).toBe("font/woff2");
    expect(response.headers?.["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.bodyBytes).toEqual(readFileSync(path.join(process.cwd(), "assets", relative)));
    expect(response.body).toBe("");
  });

  it("declares the code font and preference selectors in the stylesheet", () => {
    const css = readFileSync(path.join(process.cwd(), "src/http/styles.css"), "utf8");
    expect(css).toContain('font-family: "Fira Code Variable"');
    expect(css).toContain("font-display: optional");
    expect(css).toContain('html[data-code-font="fira-code"]');
    expect(css).toContain('html[data-ui-font="system-ui"]');
    expect(css).toContain('html[data-code-font="fira-code"][data-code-ligatures="on"]');
  });
});
