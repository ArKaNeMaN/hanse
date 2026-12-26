import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBoundedAppFile } from "../src/http/props/dockerfile.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): { root: string; app: string } {
  const base = mkdtempSync(path.join(tmpdir(), "hanse-dockerfile-"));
  dirs.push(base);
  const app = path.join(base, "app");
  mkdirSync(app, { recursive: true });
  return { root: app, app };
}

describe("readBoundedAppFile", () => {
  it("reads regular files, handles empty content, truncation, and invalid UTF-8", () => {
    const { app } = workspace();
    const empty = path.join(app, "Empty.Dockerfile");
    writeFileSync(empty, "");
    expect(readBoundedAppFile(app, empty)).toEqual({ content: "", truncated: false });

    const file = path.join(app, "Dockerfile");
    writeFileSync(file, "0123456789");
    expect(readBoundedAppFile(app, file, 4)).toEqual({ content: "0123", truncated: true });
    expect(readBoundedAppFile(app, file, 10)).toEqual({ content: "0123456789", truncated: false });

    const invalid = path.join(app, "Invalid.Dockerfile");
    writeFileSync(invalid, Buffer.from([0xff, 0x61, 0xfe]));
    const preview = readBoundedAppFile(app, invalid);
    expect(preview?.truncated).toBe(false);
    expect(preview?.content).toContain("a");
    expect(preview?.content).toContain("\uFFFD");
  });

  it("rejects symlink escapes, missing files, directories, and outside candidates", () => {
    const { app } = workspace();
    const outsideDir = mkdtempSync(path.join(tmpdir(), "hanse-dockerfile-outside-"));
    dirs.push(outsideDir);
    const outside = path.join(outsideDir, "outside.Dockerfile");
    writeFileSync(outside, "FROM outside\n");

    mkdirSync(path.join(app, "nested"));
    writeFileSync(path.join(app, "nested", "real.Dockerfile"), "FROM real\n");
    const symlinkFile = path.join(app, "Link.Dockerfile");
    symlinkSync(outside, symlinkFile);
    expect(readBoundedAppFile(app, symlinkFile)).toBeNull();
    expect(readBoundedAppFile(app, outside)).toBeNull();

    const symlinkDir = path.join(app, "escape");
    symlinkSync(outsideDir, symlinkDir);
    expect(readBoundedAppFile(app, path.join(symlinkDir, "outside.Dockerfile"))).toBeNull();

    const directory = path.join(app, "dir.Dockerfile");
    mkdirSync(directory);
    expect(readBoundedAppFile(app, directory)).toBeNull();
    expect(readBoundedAppFile(app, path.join(app, "missing.Dockerfile"))).toBeNull();
    expect(readBoundedAppFile(app, app)).toBeNull();
  });

  it("reads a regular file in a nested real directory without following symlinks", () => {
    const { app } = workspace();
    mkdirSync(path.join(app, "nested"));
    const file = path.join(app, "nested", "Dockerfile");
    writeFileSync(file, "FROM agent-default\n");
    expect(readBoundedAppFile(app, file)).toEqual({
      content: "FROM agent-default\n",
      truncated: false,
    });
  });

  it("rejects invalid limits", () => {
    const { app } = workspace();
    const file = path.join(app, "Dockerfile");
    writeFileSync(file, "X");
    expect(readBoundedAppFile(app, file, -1)).toBeNull();
    expect(readBoundedAppFile(app, file, 1.5)).toBeNull();
  });
});
