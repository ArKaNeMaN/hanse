import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type { AppImageLive, AppImageProps, AppImageState } from "../app-types.js";
import AppImagePanel from "./AppImagePanel.vue";

function image(overrides: Partial<AppImageProps> = {}): AppImageProps {
  return {
    configured: true,
    status: "ready",
    state: "delivered",
    label: "Built",
    glyph: "check",
    action: "Rebuild image",
    hint: "The image matches the current Dockerfile and base.",
    ref: "hanse-alpha:latest",
    hash: "sha256:abcdef",
    builtAt: "2026-10-20T10:00:00.000Z",
    base: {
      kind: "default",
      kindLabel: "Default",
      ref: "hanse-agent-default:latest",
      digest: "sha256:base",
    },
    drift: false,
    blocked: false,
    usable: true,
    rollback: {
      available: true,
      ref: "hanse-alpha:previous",
      builtAt: "2026-10-19T10:00:00.000Z",
      action: "Roll back image",
      restart: false,
    },
    error: null,
    building: false,
    buildDisabled: false,
    rollbackDisabled: false,
    projectId: "p",
    appKey: "alpha",
    hrefs: {
      app: "/projects/p/apps/alpha",
      build: "/api/apps/alpha/build?project=p",
      rollback: "/api/apps/alpha/image/rollback?project=p",
      check: "/api/apps/alpha/image/check?project=p",
      image: "/api/apps/alpha/image?project=p",
      logs: "/api/apps/alpha/image/logs?project=p",
      runtime: "/api/apps/alpha/runtime?project=p",
    },
    ...overrides,
  };
}

function live(overrides: Partial<AppImageLive> = {}): AppImageLive {
  return {
    status: "ready",
    state: "current",
    imageRef: "hanse-alpha:latest",
    hash: "sha256:abcdef",
    baseKind: "default",
    baseRef: "hanse-agent-default:latest",
    baseDigest: "sha256:base",
    currentBaseDigest: "sha256:base",
    builtAt: "2026-10-20T10:00:00.000Z",
    previousImageRef: "hanse-alpha:previous",
    previousImageBuiltAt: "2026-10-19T10:00:00.000Z",
    error: null,
    baseDrift: false,
    hashDrift: false,
    blocked: false,
    usableImageRef: "hanse-alpha:latest",
    ...overrides,
  };
}

function defaultImage(overrides: Partial<AppImageProps> = {}): AppImageProps {
  return image({
    configured: false,
    status: "default",
    state: "cancelled",
    label: "Default image",
    glyph: "layers",
    action: "",
    hint: "This application uses the shared default agent image.",
    ref: null,
    hash: null,
    builtAt: null,
    base: { kind: null, kindLabel: "Unknown", ref: null, digest: null },
    usable: false,
    rollback: {
      available: false,
      ref: null,
      builtAt: null,
      action: "Roll back image",
      restart: false,
    },
    ...overrides,
  });
}

describe("AppImagePanel", () => {
  it.each([
    ["current", "Built"],
    ["restart_required", "Restart required"],
    ["rebuild_required", "Out of date"],
    ["build_error", "Build failed"],
    ["not_ready", "Not built"],
    ["unknown", "Unknown"],
  ] as const)("renders the derived image state %s", async (state, label) => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ status: "ready" }),
        live: live({
          state,
          imageRef: state === "not_ready" ? null : "hanse-alpha:latest",
          usableImageRef: state === "not_ready" ? null : "hanse-alpha:latest",
        }),
      },
    });

    expect(wrapper.get("#image-status").text()).toContain(label);
    const action =
      state === "not_ready"
        ? "Build image"
        : state === "build_error"
          ? "Retry build"
          : "Rebuild image";
    expect(wrapper.get("#image-build").text()).toContain(action);
  });

  it.each([
    ["missing", "Not built"],
    ["ready", "Built"],
    ["stale", "Out of date"],
    ["error", "Build failed"],
  ] as const)(
    "maps the raw service status %s when no derived state is present",
    (status, label) => {
      const wrapper = mount(AppImagePanel, {
        props: { image: image({ status: status as AppImageState }), live: { status } },
      });
      expect(wrapper.get("#image-status").text()).toContain(label);
    },
  );

  it("shows building busy state, opens logs, and disables both actions", () => {
    const onLogsOpen = vi.fn();
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ status: "building", building: true }),
        live: live({ status: "building", state: "building" }),
        logsOpen: false,
        "onUpdate:logsOpen": onLogsOpen,
      },
    });

    expect(wrapper.get("#image-status").text()).toContain("Building");
    expect(wrapper.get("#image-build").text()).toContain("Building…");
    expect(wrapper.get("#image-build").attributes("disabled")).toBeDefined();
    expect(wrapper.get("#image-build").attributes("aria-busy")).toBe("true");
    expect(wrapper.find("#image-logs-details").exists()).toBe(false);
    expect(onLogsOpen).toHaveBeenCalledWith(true);
  });

  it("renders the base/drift/blocked/usable/rollback matrix", () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ drift: true, blocked: true }),
        live: live({
          state: "rebuild_required",
          status: "stale",
          baseDrift: true,
          hashDrift: true,
          baseDigest: "sha256:old",
          currentBaseDigest: "sha256:new",
          usableImageRef: null,
          previousImageRef: null,
        }),
      },
    });

    const text = wrapper.get("#image-panel").text();
    expect(text).toContain("Drift");
    expect(text).toContain("Blocked");
    expect(text).toContain("No usable image");
    expect(text).toContain("No rollback");
    expect(text).toContain("sha256:old → sha256:new");
    expect(wrapper.find("#image-rollback").exists()).toBe(false);
    expect(wrapper.get("#image-build").attributes("disabled")).toBeDefined();
  });

  it("keeps Build enabled when only the cold-start gate is blocked", () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ ref: null, usable: false }),
        live: live({
          state: "not_ready",
          status: "missing",
          imageRef: null,
          usableImageRef: null,
          previousImageRef: null,
          blocked: true,
        }),
      },
    });

    const text = wrapper.get("#image-panel").text();
    expect(text).toContain("No usable image");
    expect(wrapper.findAll(".badge").map((badge) => badge.text())).not.toContain("Blocked");
    expect(wrapper.find("#image-blocked-reason").exists()).toBe(false);
    expect(wrapper.get("#image-build").attributes("disabled")).toBeUndefined();
  });

  it("shows the default image check action and current/restart states", async () => {
    const onCheck = vi.fn();
    const wrapper = mount(AppImagePanel, {
      props: { image: defaultImage(), live: live({ state: "current" }), onCheck },
    });
    expect(wrapper.get("#image-status").text()).toContain("Current");
    expect(wrapper.find("#image-build").exists()).toBe(false);
    expect(wrapper.find("#image-rollback").exists()).toBe(false);
    expect(wrapper.get("#image-check").text()).toContain("Check for changes");

    await wrapper.get("#image-check").trigger("click");
    expect(onCheck).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ live: live({ state: "restart_required" }) });
    expect(wrapper.get("#image-status").text()).toContain("Restart required");
  });

  it("emits build and refresh events and opens the full-log dialog", async () => {
    const onBuild = vi.fn();
    const onRefresh = vi.fn();
    const onRefreshLogs = vi.fn();
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image(),
        live: live(),
        logs: "Step 1/2: fixture build\n",
        onBuild,
        onRefresh,
        onRefreshLogs,
      },
    });

    await wrapper.get("#image-build").trigger("click");
    expect(onBuild).toHaveBeenCalledTimes(1);

    await wrapper.get("#image-refresh").trigger("click");
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await wrapper.get("#image-full-log").trigger("click");
    expect(wrapper.get("#image-log-dialog").attributes("open")).toBeDefined();
    expect(wrapper.get("#image-log-dialog-content").text()).toContain("Step 1/2: fixture build");
    expect(onRefreshLogs).toHaveBeenCalledTimes(1);
  });

  it("shows logs, action errors, and the restart notice without leaking scripts", async () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ error: "docker build failed" }),
        live: live({ error: "docker build failed" }),
        logs: "Step 1/2: fixture build",
        runtimeActive: true,
        runtimeImageRef: "hanse-alpha:old",
      },
    });

    expect(wrapper.get("#image-error").text()).toContain("docker build failed");
    expect(wrapper.get("#image-notice").text()).toContain("Restart the agent");
    await wrapper.get("#image-full-log").trigger("click");
    expect(wrapper.get("#image-log-dialog-content").text()).toContain("Step 1/2: fixture build");
    expect(wrapper.find("style").exists()).toBe(false);
    expect(wrapper.html()).not.toContain("images.js");
    expect(wrapper.html()).not.toContain("git.js");
    expect(wrapper.html()).not.toContain("ssh.js");
  });

  it("renders package mode warnings, shared artifact, stages, and lock ledger", () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({
          mode: "packages",
          warnings: [
            {
              code: "PACKAGES_IGNORED_BY_DOCKERFILE",
              message: "build.packages ignored: Dockerfile is active.",
            },
          ],
          packages: { npm: ["@acme/tool@~1.0.0"], pip: ["schema>=2"] },
          lock: {
            digest: "9c1d4a2e11111111",
            summary: {
              entries: [
                {
                  manager: "npm",
                  name: "@acme/tool",
                  requested: "~1.0.0",
                  version: "1.0.2",
                  source: "registry",
                },
                {
                  manager: "pip",
                  name: "schema",
                  requested: ">=2",
                  version: "2.4.1",
                  source: "git",
                  commit: "4f2a9c1",
                  subdirectory: "python",
                },
              ],
              direct: 2,
              transitive: 4,
            },
          },
          artifact: { key: "a".repeat(64), ref: "hanse-artifact-aaaa", sharedBy: 3, reused: true },
          stages: [
            { id: "inputs", state: "done", detail: "2 requirements" },
            { id: "resolve", state: "done", detail: "9c1d4a2e" },
            { id: "build", state: "active", detail: "pending" },
            { id: "validate", state: "pending", detail: "pending" },
            { id: "apply", state: "pending", detail: "pending" },
          ],
        }),
        live: live({ mode: "packages" }),
      },
    });
    const text = wrapper.get("#image-panel").text();
    expect(text).toContain("Packages");
    expect(text).toContain("build.packages ignored");
    expect(text).toContain("Shared ×3");
    expect(wrapper.find("#image-stages").exists()).toBe(true);
    expect(wrapper.get("#image-lock").text()).toContain("@acme/tool");
    expect(wrapper.get("#image-lock").text()).toContain("2.4.1");
    expect(wrapper.get("#image-lock").text()).toContain("4f2a9c1");
  });
  it("opens image details with packages, Dockerfile, and truncation note", async () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({
          mode: "dockerfile",
          dockerfile: "FROM agent-default:latest\nRUN echo ok\n",
          dockerfileTruncated: true,
        }),
        live: live({}),
      },
    });
    await wrapper.get("#image-details-button").trigger("click");
    const dialog = wrapper.get("#image-details-dialog");
    expect(dialog.attributes("open")).toBeDefined();
    expect(dialog.text()).toContain("Image details");
    expect(wrapper.get("#image-details-dockerfile").text()).toContain("FROM agent-default:latest");
    expect(wrapper.get("#image-details-dockerfile-truncated").text()).toContain("64 KiB");
    expect(
      wrapper.get("#image-details-packages-empty, #image-details-packages-title").text(),
    ).toContain("Packages");
    await wrapper.get("#image-details-dialog .dialog-close").trigger("click");
    expect(wrapper.get("#image-details-dialog").attributes("open")).toBeUndefined();
  });

  it("shows package details, loading, and live error states in the details dialog", async () => {
    const packages = mount(AppImagePanel, {
      props: {
        image: image({ mode: "packages", ref: "hanse-alpha:pkg" }),
        live: live({ mode: "packages", packages: { npm: ["fastify@5.1.0"], pip: ["zod>=3"] } }),
      },
    });
    await packages.get("#image-details-button").trigger("click");
    const pkgDialog = packages.get("#image-details-dialog");
    expect(pkgDialog.text()).toContain("Packages mode does not use a Dockerfile");
    expect(pkgDialog.text()).toContain("fastify");
    expect(pkgDialog.text()).toContain("zod");

    const loading = mount(AppImagePanel, { props: { image: image({ mode: "dockerfile" }) } });
    await loading.get("#image-details-button").trigger("click");
    expect(loading.get("#image-details-dialog").text()).toContain("Loading package details");
    expect(loading.get("#image-details-dialog").text()).toContain("Loading Dockerfile");

    const failed = mount(AppImagePanel, {
      props: { image: image({ mode: "dockerfile" }), live: null, liveError: "live read failed" },
    });
    await failed.get("#image-details-button").trigger("click");
    expect(failed.get("#image-details-dialog").text()).toContain("live read failed");
  });

  it("does not claim empty packages before live data loads", async () => {
    const wrapper = mount(AppImagePanel, {
      props: {
        image: image({ mode: "packages", packages: null }),
        live: live({ mode: "packages", packages: {} }),
      },
    });
    await wrapper.get("#image-details-button").trigger("click");
    expect(wrapper.get("#image-details-packages-empty").text()).toContain("No packages");
  });
});
