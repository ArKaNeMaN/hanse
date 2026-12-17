// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is intentional
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverProject, registerProject, resolveAppBuild } from "../src/registry/index.js";
import { PACKAGES_BUILD_SPEC_HASH_VERSION } from "../src/runtime/build-spec.js";
import { openDatabase, runMigrations } from "../src/store/index.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function workspace(appYaml: string, dockerfile?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "hanse-pkg-reg-"));
  dirs.push(root);
  await mkdir(path.join(root, ".hanse"), { recursive: true });
  await mkdir(path.join(root, "apps", "web", ".hanse"), { recursive: true });
  await writeFile(
    path.join(root, ".hanse", "project.yaml"),
    "id: 3f1c9b7a-1c2d-4e5f-8a9b-0c1d2e3f4a5b\nname: demo\napps:\n  - path: apps/web\n",
    "utf8",
  );
  await writeFile(path.join(root, "apps", "web", ".hanse", "app.yaml"), appYaml, "utf8");
  if (dockerfile !== undefined) {
    await writeFile(path.join(root, "apps", "web", "Dockerfile"), dockerfile, "utf8");
  }
  return root;
}

describe("declarative package manifest resolution", () => {
  it("resolves packages mode with normalized plan and warnings", async () => {
    const root = await workspace(
      [
        "name: web",
        "build:",
        "  packages:",
        "    npm:",
        "      - '@acme/tool@~1.0.0'",
        "    apt:",
        "      - jq",
      ].join("\n"),
    );
    const appDir = path.join(root, "apps", "web");
    const inspection = resolveAppBuild(appDir);
    expect(inspection).toMatchObject({
      status: "missing",
      mode: "packages",
      buildConfigured: true,
      hashVersion: PACKAGES_BUILD_SPEC_HASH_VERSION,
      baseKind: "default",
      packages: { npm: ["@acme/tool@~1.0.0"] },
    });
    expect(inspection.warnings).toEqual([
      {
        code: "UNKNOWN_PACKAGE_MANAGER",
        message: 'Unknown package manager "apt" ignored; supported managers: npm, pip.',
      },
    ]);
    expect(inspection.specHash).toMatch(/^[a-f0-9]{64}$/);

    const { project, rootPath } = await discoverProject(root);
    const db = openDatabase(path.join(root, "db.sqlite"));
    runMigrations(db);
    const registered = registerProject(db, project, rootPath, rootPath);
    const app = registered.apps[0];
    expect(app).toMatchObject({
      buildMode: "packages",
      buildConfigured: true,
      buildSpecHash: inspection.specHash,
      imageStatus: "missing",
    });
    expect(app?.imageWarnings).toEqual(inspection.warnings);
    const row = db
      .prepare("SELECT build_mode, image_warnings FROM apps WHERE app_key = 'web'")
      .get() as { build_mode: string; image_warnings: string };
    expect(row.build_mode).toBe("packages");
    expect(JSON.parse(row.image_warnings)[0].code).toBe("UNKNOWN_PACKAGE_MANAGER");
    db.close();
  });

  it("lets an active Dockerfile win and warns about ignored packages", async () => {
    const root = await workspace(
      "name: web\nbuild:\n  packages:\n    npm:\n      - '@acme/tool@1.0.0'\n",
      "FROM ${HANSE_BASE}\n",
    );
    const inspection = resolveAppBuild(path.join(root, "apps", "web"));
    expect(inspection.mode).toBe("dockerfile");
    expect(inspection.hashVersion).toBe(3);
    expect(inspection.warnings).toEqual([
      {
        code: "PACKAGES_IGNORED_BY_DOCKERFILE",
        message: "build.packages ignored: Dockerfile is active and takes precedence.",
      },
    ]);
    expect(inspection.dockerfile).toContain(path.join("apps", "web", "Dockerfile"));
  });

  it("treats unknown-only managers as warnings on the default image", async () => {
    const root = await workspace("name: web\nbuild:\n  packages:\n    apt:\n      - jq\n");
    const inspection = resolveAppBuild(path.join(root, "apps", "web"));
    expect(inspection).toMatchObject({
      status: "missing",
      mode: "none",
      buildConfigured: false,
      specHash: null,
    });
    expect(inspection.warnings.map((warning) => warning.code)).toEqual(["UNKNOWN_PACKAGE_MANAGER"]);
  });

  it("rejects packages mixed with base/args and retains the old image across mode switches", async () => {
    const root = await workspace(
      "name: web\nbuild:\n  base: default\n  packages:\n    npm:\n      - '@acme/tool@1.0.0'\n",
    );
    const appDir = path.join(root, "apps", "web");
    expect(resolveAppBuild(appDir)).toMatchObject({
      status: "error",
      mode: "packages",
    });
    await writeFile(
      path.join(appDir, ".hanse", "app.yaml"),
      "name: web\nbuild:\n  dockerfile: Dockerfile\n",
      "utf8",
    );
    await writeFile(path.join(appDir, "Dockerfile"), "FROM ${HANSE_BASE}\n", "utf8");
    const { project, rootPath } = await discoverProject(root);
    const db = openDatabase(path.join(root, "db.sqlite"));
    runMigrations(db);
    registerProject(db, project, rootPath, rootPath);
    db.prepare(
      "UPDATE apps SET image_ref = 'hanse-alpha:old', image_status = 'ready', image_hash = 'oldhash', image_hash_version = 3 WHERE app_key = 'web'",
    ).run();
    db.prepare(
      `INSERT INTO app_image_versions
         (app_id, image_ref, image_id, spec_hash, built_at, created_at, build_mode)
       SELECT id, 'hanse-alpha:old', 'sha256:old', 'oldhash', '2026-01-01', '2026-01-01', 'dockerfile'
       FROM apps WHERE app_key = 'web'`,
    ).run();
    await unlink(path.join(appDir, "Dockerfile"));
    await writeFile(
      path.join(appDir, ".hanse", "app.yaml"),
      "name: web\nbuild:\n  packages:\n    npm:\n      - '@acme/tool@1.0.0'\n",
      "utf8",
    );
    const switched = registerProject(db, project, rootPath, rootPath).apps[0];
    expect(switched?.imageRef).toBe("hanse-alpha:old");
    expect(switched?.imageStatus).toBe("stale");
    expect(switched?.buildMode).toBe("packages");

    await writeFile(path.join(appDir, ".hanse", "app.yaml"), "name: web\n", "utf8");
    const cleared = registerProject(db, project, rootPath, rootPath).apps[0];
    expect(cleared?.imageRef).toBeNull();
    expect(cleared?.imageStatus).toBe("missing");
    expect(cleared?.buildMode).toBe("none");
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM app_image_versions").get() as { count: number })
        .count,
    ).toBe(0);
    db.close();
  });
});
