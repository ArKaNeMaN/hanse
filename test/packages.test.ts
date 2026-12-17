// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is intentional
import { describe, expect, it } from "vitest";
import {
  buildInstallContext,
  PACKAGES_RECIPE_VERSION,
  resolverRequestEnv,
} from "../src/packages/recipe.js";
import {
  artifactImageRef,
  canonicalJson,
  computeArtifactKey,
  computeLockDigest,
  normalizePackageLock,
  normalizePackagePlan,
  parseRequirement,
  resolveCanonicalBaseIdentity,
  summarizePackageLock,
} from "../src/packages/specs.js";
import type { PackageLock } from "../src/packages/types.js";
import {
  computeBuildSpecHash,
  computePackagesBuildSpecHash,
  PACKAGES_BUILD_SPEC_HASH_VERSION,
} from "../src/runtime/build-spec.js";

const lock: PackageLock = {
  npm: {
    name: "hanse-resolve",
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@acme/tool": "~1.0.0" } },
      "node_modules/@acme/tool": { version: "1.0.2" },
      "node_modules/dep": { version: "2.0.0" },
    },
  },
  pip: "schema==2.4.1 --hash=sha256:abcd",
};

describe("declarative package specs", () => {
  it("normalizes known managers, warns on unknown ones, and sorts entries", () => {
    const result = normalizePackagePlan({
      npm: ["z-pkg@^1.0.0", "a-pkg@~2.0.0", "a-pkg@~2.0.0"],
      pip: ["schema>=2,<3"],
      apt: ["jq"],
    });
    expect(result.plan.npm).toEqual(["a-pkg@~2.0.0", "z-pkg@^1.0.0"]);
    expect(result.plan.pip).toEqual(["schema>=2,<3"]);
    expect(result.warnings).toEqual([
      {
        code: "UNKNOWN_PACKAGE_MANAGER",
        message: 'Unknown package manager "apt" ignored; supported managers: npm, pip.',
      },
    ]);
    expect(Object.keys(result.parsed)).toEqual(["npm", "pip"]);
  });

  it("parses registry and HTTPS git requirements and rejects unsafe git forms", () => {
    expect(parseRequirement("npm", "amxx-builder@~1.8.0")).toMatchObject({
      name: "amxx-builder",
      source: "registry",
      spec: "~1.8.0",
    });
    expect(
      parseRequirement("npm", "lint-kit@git+https://github.com/example/lint-kit.git#v2.1.0"),
    ).toMatchObject({
      name: "lint-kit",
      source: "git",
      gitUrl: "https://github.com/example/lint-kit.git",
      gitRef: "v2.1.0",
    });
    expect(
      parseRequirement(
        "pip",
        "plugin-runtime @ git+https://github.com/example/plugin-runtime.git@v1.4.0#subdirectory=python",
      ),
    ).toMatchObject({
      name: "plugin-runtime",
      source: "git",
      gitUrl: "https://github.com/example/plugin-runtime.git",
      gitRef: "v1.4.0",
      subdirectory: "python",
    });
    for (const bad of [
      "x@git+ssh://github.com/example/x.git",
      "x@git+http://github.com/example/x.git",
      "x@git+https://user:pass@github.com/example/x.git",
      "x@git+https://github.com/example/x.git#semver:^1",
      "x@git+file:///tmp/x",
    ]) {
      expect(() => parseRequirement("npm", bad)).toThrow();
    }
    expect(() => parseRequirement("pip", "x @ git+https://github.com/e/x.git@main")).not.toThrow();
    expect(() => parseRequirement("npm", "same@1.0.0")).not.toThrow();
    expect(() => normalizePackagePlan({ npm: ["same@1.0.0", "same@2.0.0"] })).toThrow(
      /more than once/,
    );
  });

  it("canonicalizes locks and computes stable lock/artifact identities", () => {
    const reordered = {
      pip: lock.pip,
      npm: JSON.parse(canonicalJson(lock.npm ?? {})),
    };
    expect(normalizePackageLock(reordered)).toEqual(lock);
    expect(computeLockDigest(lock)).toBe(computeLockDigest(reordered));
    const key = computeArtifactKey({
      recipeVersion: PACKAGES_RECIPE_VERSION,
      baseIdentityKind: "manifest",
      baseIdentityValue: `sha256:${"a".repeat(64)}`,
      lockDigest: computeLockDigest(lock),
    });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(artifactImageRef(key)).toBe(`hanse-artifact-${key}`);
    expect(
      computeArtifactKey({
        recipeVersion: PACKAGES_RECIPE_VERSION,
        baseIdentityKind: "image",
        baseIdentityValue: `sha256:${"a".repeat(64)}`,
        lockDigest: computeLockDigest(lock),
      }),
    ).not.toBe(key);
    expect(
      summarizePackageLock(lock, { npm: ["@acme/tool@~1.0.0"], pip: ["schema>=2,<3"] }),
    ).toMatchObject({
      direct: 2,
      entries: [
        expect.objectContaining({ manager: "npm", name: "@acme/tool", version: "1.0.2" }),
        expect.objectContaining({ manager: "pip", name: "schema", version: "2.4.1" }),
      ],
    });
  });

  it("builds deterministic install context and v4 package build-spec hash", () => {
    const context = buildInstallContext(lock, PACKAGES_RECIPE_VERSION);
    expect(Object.keys(context.files).sort()).toEqual([
      "package-lock.json",
      "package.json",
      "requirements.txt",
    ]);
    const argIndex = context.dockerfile.indexOf("ARG HANSE_BASE");
    const fromIndex = context.dockerfile.indexOf("FROM ${HANSE_BASE}");
    expect(argIndex).toBeGreaterThanOrEqual(0);
    expect(fromIndex).toBeGreaterThan(argIndex);
    expect(context.dockerfile).toContain("FROM ${HANSE_BASE}");
    expect(context.dockerfile).toContain("USER root");
    expect(context.dockerfile).toContain("npm ci --omit=dev");
    expect(context.dockerfile).toContain("uv pip install --system --require-hashes");
    expect(context.dockerfile).toContain("USER 1000:1000");
    expect(PACKAGES_RECIPE_VERSION).toBe("packages-v2");
    expect(resolverRequestEnv({ npm: ["a@1"] }, PACKAGES_RECIPE_VERSION)).toHaveProperty(
      "HANSE_PACKAGE_REQUEST_B64",
    );
    expect(() => buildInstallContext(lock, "other")).toThrow(/unsupported/);
    const plan = { npm: ["a@^1.0.0"], pip: ["b>=2"] };
    const hash = computePackagesBuildSpecHash({
      plan,
      recipeVersion: PACKAGES_RECIPE_VERSION,
      baseKind: "default",
    });
    expect(hash).not.toBe(
      computePackagesBuildSpecHash({
        plan: { npm: ["a@^1.0.0"], pip: ["b>=3"] },
        recipeVersion: PACKAGES_RECIPE_VERSION,
        baseKind: "default",
      }),
    );
    expect(hash).not.toBe(
      computeBuildSpecHash({
        dockerfile: Buffer.from("FROM x\n"),
        baseKind: "default",
        buildArgs: {},
      }),
    );
    expect(PACKAGES_BUILD_SPEC_HASH_VERSION).toBe(4);
    expect(
      resolveCanonicalBaseIdentity({
        imageId: `sha256:${"b".repeat(64)}`,
        resolvedDigest: `sha256:${"c".repeat(64)}`,
      }),
    ).toMatchObject({ kind: "manifest", value: `sha256:${"c".repeat(64)}` });
    expect(
      resolveCanonicalBaseIdentity({
        imageId: `sha256:${"b".repeat(64)}`,
        repoDigests: [],
        resolvedDigest: null,
      }),
    ).toMatchObject({ kind: "image", value: `sha256:${"b".repeat(64)}` });
  });
});
