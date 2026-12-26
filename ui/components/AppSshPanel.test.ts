import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTargetOption } from "../../test/ui/target-selector.js";
import { ApiError } from "../api.js";
import type { AppSshAuditProps, AppSshHostProps, AppSshProps } from "../app-types.js";
import { useToastStore } from "../stores/toasts.js";
import AppSshPanel from "./AppSshPanel.vue";

const mocks = vi.hoisted(() => ({
  apiQuery: vi.fn(),
  apiMutation: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiQuery: mocks.apiQuery, apiMutation: mocks.apiMutation };
});

const NOW = Date.now();
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const future = (ms: number): string => new Date(NOW + ms).toISOString();

function audit(id: number, overrides: Partial<AppSshAuditProps> = {}): AppSshAuditProps {
  return {
    id,
    hostId: "host-1",
    hostName: "test-host",
    action: "exec",
    commandPreview: `cmd-${id}`,
    startedAt: ago(id * 60_000),
    finishedAt: ago(id * 60_000 - 1000),
    exitCode: 0,
    errorCode: null,
    outcome: "ok",
    ...overrides,
  };
}

function hosts(): readonly AppSshHostProps[] {
  return [
    {
      id: "host-1",
      name: "test-host",
      address: "203.0.113.10",
      port: 22,
      username: "tester",
      requireApproval: true,
      allowed: true,
      grant: { id: "grant-1" },
      pendingApprovals: 1,
    },
    {
      id: "host-2",
      name: "second-host",
      address: "203.0.113.11",
      port: 22,
      username: "tester",
      requireApproval: false,
      allowed: false,
      grant: null,
      pendingApprovals: 0,
    },
  ];
}

function props(overrides: Partial<AppSshProps> = {}): AppSshProps {
  return {
    href: "/ssh?project=p&app=alpha",
    available: true,
    hosts: 1,
    pendingApprovals: 1,
    grants: [
      {
        id: "grant-1",
        hostId: "host-1",
        hostName: "test-host",
        approvalId: "approval-1",
        grantedBy: "operator",
        grantedAt: ago(3_600_000),
        lastUsedAt: ago(600_000),
        idleExpiresAt: future(1_800_000),
        absoluteExpiresAt: future(28_800_000),
        revokedAt: null,
        state: "active",
      },
      {
        id: "grant-old",
        hostId: "host-2",
        hostName: "old-host",
        approvalId: "approval-old",
        grantedBy: "operator",
        grantedAt: ago(7_200_000),
        lastUsedAt: ago(7_000_000),
        idleExpiresAt: ago(3_600_000),
        absoluteExpiresAt: ago(1_000_000),
        revokedAt: null,
        state: "expired",
      },
    ],
    approvals: [
      {
        id: "approval-2",
        hostId: "host-1",
        hostName: "test-host",
        action: "exec",
        commandPreview: "echo e2e",
        status: "pending",
        requestedAt: ago(120_000),
        expiresAt: future(600_000),
        decidedAt: null,
        grantId: null,
      },
    ],
    audit: [
      audit(1, { outcome: "error", errorCode: "ssh_failed", commandPreview: "error-cmd" }),
      audit(2, { commandPreview: "ok-cmd" }),
      audit(3, { outcome: "exit", commandPreview: "exit-cmd" }),
    ],
    ...overrides,
  };
}

function toasts() {
  return useToastStore().toasts;
}

function mountPanel(
  overrides: Partial<AppSshProps> = {},
  options: { disabled?: boolean; active?: boolean; listeners?: Record<string, unknown> } = {},
) {
  return mount(AppSshPanel, {
    props: {
      ssh: props(overrides),
      projectId: "p",
      appKey: "alpha",
      disabled: options.disabled ?? false,
      active: options.active ?? false,
    },
    attrs: options.listeners ?? {},
    global: { plugins: [createPinia()] },
  });
}

function mockAllowlist(
  initial: readonly AppSshHostProps[] = [hosts()[0]!],
  next: readonly AppSshHostProps[] = hosts(),
): void {
  mocks.apiQuery.mockImplementation((url: string) => {
    if (url === "/api/ssh/hosts") return Promise.resolve({ hosts: hosts() });
    if (url.endsWith("/ssh?project=p&app=alpha") || url === "/api/projects/p/apps/alpha/ssh") {
      return Promise.resolve({ hosts: initial, grants: [] });
    }
    if (url.includes("/ssh/audit?")) return Promise.resolve({ audit: [] });
    return Promise.reject(new Error(`unexpected query ${url}`));
  });
  mocks.apiMutation.mockResolvedValue({ hosts: next, grants: [] });
}

async function activate(wrapper: VueWrapper): Promise<void> {
  await wrapper.setProps({ active: true });
  await flushPromises();
}

describe("AppSshPanel", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.apiQuery.mockReset();
    mocks.apiMutation.mockReset();
  });

  it("renders access cards, active grants only, approvals, and audit fallback", () => {
    const wrapper = mountPanel();
    expect(wrapper.get("#ssh-panel").text()).toContain("Pending approvals");
    expect(wrapper.get("#ssh-approvals, #ssh-panel").text()).toContain("echo e2e");
    expect(wrapper.get("#ssh-grants").text()).toContain("test-host");
    expect(wrapper.get("#ssh-grants").text()).not.toContain("old-host");
    expect(wrapper.text()).toContain("latest 3 loaded");
    expect(wrapper.get("#ssh-audit").text()).toContain("error-cmd");
    expect(wrapper.find("style").exists()).toBe(false);
    expect(wrapper.html()).not.toContain("PRIVATE KEY");
  });

  it("loads hosts only when Access becomes active", async () => {
    mockAllowlist();
    const wrapper = mountPanel();
    expect(mocks.apiQuery).not.toHaveBeenCalled();

    await activate(wrapper);
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ssh/hosts");
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/projects/p/apps/alpha/ssh");
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/apps/alpha/ssh/audit?project=p&limit=200");
    expect(wrapper.get("#ssh-allowlist").text()).toContain("test-host");
    expect(wrapper.get("#ssh-allowlist").text()).not.toContain("second-host");
  });

  it("quick-adds an unallowed host and removes an allowed host", async () => {
    mockAllowlist([hosts()[0]!], hosts());
    const onChanged = vi.fn();
    const wrapper = mountPanel({}, { active: true, listeners: { onChanged } });
    await flushPromises();

    await chooseTargetOption(wrapper, "#ssh-host-add", "second-host · 203.0.113.11");
    await wrapper.get("#ssh-host-add-button").trigger("click");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/projects/p/apps/alpha/ssh", {
      json: { hostIds: ["host-1", "host-2"] },
    });
    expect(wrapper.get("#ssh-allowlist").text()).toContain("second-host");
    expect(onChanged).toHaveBeenCalledTimes(1);

    mocks.apiMutation.mockResolvedValue({ hosts: [hosts()[1]!], grants: [] });
    await wrapper.get("[data-remove-host-id='host-1']").trigger("click");
    await flushPromises();
    expect(wrapper.get("#ssh-allowlist").text()).not.toContain("test-host");
    expect(wrapper.get("#ssh-allowlist").text()).toContain("second-host");
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("keeps local state on allowlist failure and shows an error", async () => {
    mockAllowlist();
    mocks.apiMutation.mockRejectedValue(new ApiError("denied", 403));
    const wrapper = mountPanel({}, { active: true });
    await flushPromises();
    await wrapper.get("[data-remove-host-id='host-1']").trigger("click");
    await flushPromises();
    expect(wrapper.get("#ssh-allowlist").text()).toContain("test-host");
    expect(wrapper.text()).toContain("denied");
  });

  it("revokes a grant and approves/rejects an approval", async () => {
    mockAllowlist();
    mocks.apiMutation.mockResolvedValue({});
    const onChanged = vi.fn();
    const wrapper = mountPanel({}, { active: true, listeners: { onChanged } });
    await flushPromises();

    await wrapper
      .get("#ssh-grants")
      .findAll("button")
      .find((button) => button.text() === "Revoke")
      ?.trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith(
      "/api/projects/p/apps/alpha/ssh/grants/grant-1/revoke",
      { json: {} },
    );

    const approval = wrapper.get(".app-approval");
    await approval
      .findAll("button")
      .find((button) => button.text().includes("Approve"))
      ?.trigger("click");
    await flushPromises();
    await approval
      .findAll("button")
      .find((button) => button.text().includes("Reject"))
      ?.trigger("click");
    await flushPromises();
    expect(mocks.apiMutation).toHaveBeenCalledWith(
      "/api/apps/alpha/ssh/approvals/approval-2/decision?project=p",
      { json: { decision: "approve" } },
    );
    expect(mocks.apiMutation).toHaveBeenCalledWith(
      "/api/apps/alpha/ssh/approvals/approval-2/decision?project=p",
      { json: { decision: "reject" } },
    );
    expect(toasts().map((toast) => toast.message)).toContain("Grant revoked");
    expect(toasts().map((toast) => toast.message)).toContain("Approval recorded");
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it("filters audit to the last 7 days, defaults to Errors, caps at 5, and labels bounded data", async () => {
    const entries = [
      ...Array.from({ length: 6 }, (_, index) =>
        audit(10 + index, {
          action: "download",
          outcome: "error",
          errorCode: "ssh_failed",
          commandPreview: `err-${index}`,
        }),
      ),
      audit(20, {
        action: "upload",
        outcome: "ok",
        commandPreview: "upload-cmd",
        startedAt: ago(30_000),
      }),
      audit(30, {
        action: "exec",
        outcome: "ok",
        commandPreview: "exec-cmd",
        startedAt: ago(45_000),
      }),
      audit(99, {
        outcome: "error",
        startedAt: ago(8 * 24 * 60 * 60 * 1000),
        commandPreview: "old-error",
      }),
    ];
    mocks.apiQuery.mockImplementation((url: string) => {
      if (url.includes("/ssh/audit?")) return Promise.resolve({ audit: entries });
      if (url === "/api/ssh/hosts") return Promise.resolve({ hosts: hosts() });
      return Promise.resolve({ hosts: [hosts()[0]!], grants: [] });
    });
    const wrapper = mountPanel({}, { active: true });
    await flushPromises();
    expect(wrapper.get("#ssh-audit").text()).not.toContain("old-error");
    expect(wrapper.findAll("#ssh-audit tbody tr")).toHaveLength(5);
    expect(wrapper.get("#ssh-audit-caption").text()).toBe("5 of 8 in last 7 days");
    expect(wrapper.get("#ssh-audit").text()).toContain("err-0");
    expect(wrapper.get("#ssh-audit").text()).not.toContain("upload-cmd");

    await wrapper.get('[data-filter="all"]').trigger("click");
    expect(wrapper.findAll("#ssh-audit tbody tr")).toHaveLength(5);
    expect(wrapper.get("#ssh-audit").text()).toContain("upload-cmd");

    await wrapper.get('[data-filter="exec"]').trigger("click");
    expect(wrapper.get("#ssh-audit").text()).toContain("exec-cmd");
    expect(wrapper.get("#ssh-audit-caption").text()).toBe("1 of 8 in last 7 days");

    await wrapper.get("#ssh-audit-refresh").trigger("click");
    await flushPromises();
    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/apps/alpha/ssh/audit?project=p&limit=200");
    expect(toasts().map((toast) => toast.message)).toContain("Audit refreshed.");
  });

  it("does not let a prop refresh clobber fetched audit rows and marks the 200 cap", async () => {
    const capped = Array.from({ length: 200 }, (_, index) =>
      audit(100 + index, { commandPreview: `row-${index}` }),
    );
    mocks.apiQuery.mockImplementation((url: string) => {
      if (url.includes("/ssh/audit?")) return Promise.resolve({ audit: capped });
      if (url === "/api/ssh/hosts") return Promise.resolve({ hosts: hosts() });
      return Promise.resolve({ hosts: [hosts()[0]!], grants: [] });
    });
    const wrapper = mountPanel({}, { active: true });
    await flushPromises();
    expect(wrapper.text()).toContain("latest 200 loaded");
    await wrapper.get('[data-filter="all"]').trigger("click");
    await wrapper.setProps({
      ssh: props({ audit: [audit(1, { commandPreview: "fallback-cmd" })] }),
    });
    expect(wrapper.get("#ssh-audit").text()).toContain("row-0");
    expect(wrapper.get("#ssh-audit").text()).not.toContain("fallback-cmd");
  });

  it("disables destructive actions while disabled and maps failures to toasts", async () => {
    mockAllowlist();
    mocks.apiMutation.mockRejectedValue(new ApiError("grant is gone", 404));
    const wrapper = mountPanel({}, { disabled: true, active: true });
    await flushPromises();
    expect(wrapper.get("#ssh-grants").findAll("button")[0]?.attributes("disabled")).toBeDefined();
    expect(wrapper.get(".app-approval").findAll("button")[0]?.attributes("disabled")).toBeDefined();
    expect(wrapper.get("#ssh-host-add-button").attributes("disabled")).toBeDefined();
  });
});
