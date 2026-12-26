import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import type { AppGitSummaryProps } from "../app-types.js";
import type { GitLoadFailure, GitNotice } from "../composables/useAppGit.js";
import { actionsHint, type GitStatus, gitControlRules, summaryFromStatus } from "../git-types.js";
import { applyUiLocale } from "../i18n/index.js";
import AppGitPanel from "./AppGitPanel.vue";

const LAST_COMMIT = {
  hash: "abcdef1234567890",
  shortHash: "abcdef1",
  subject: "fixture commit",
  author: "E2E Fixture",
  committedAt: new Date(Date.now() - 60_000).toISOString(),
};

function status(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    state: "ok",
    root: "/workspace/p/apps/alpha",
    branch: { name: "main", detached: false, head: "abcdef1234567890" },
    upstream: { name: "origin/main", ahead: 0, behind: 0 },
    clean: true,
    files: [],
    branches: ["main", "feature"],
    remotes: [{ name: "origin", url: "file:///workspace/p/apps/alpha/.git/e2e-remote.git" }],
    lastCommit: LAST_COMMIT,
    operation: null,
    conflicted: false,
    identity: { configured: true },
    ...overrides,
  };
}

function summary(value: GitStatus): AppGitSummaryProps {
  return summaryFromStatus(value);
}

function mountPanel(
  value: GitStatus | null,
  options: {
    failure?: GitLoadFailure | null;
    notice?: GitNotice | null;
    loading?: boolean;
    busyAction?: "fetch" | "update" | "push" | "commit" | "switch" | null;
    commitDraft?: string;
    commitError?: { title: string; message: string } | null;
    needsRefresh?: boolean;
    summaryOverride?: AppGitSummaryProps;
    statusOverride?: GitStatus | null;
    onRefresh?: () => void;
    onAction?: (action: string, body: Record<string, string>) => void;
    onCommit?: () => void;
    onDraft?: (value: string) => void;
  } = {},
) {
  const live = options.statusOverride === undefined ? value : options.statusOverride;
  const display = options.summaryOverride ?? (live === null ? summary(status()) : summary(live));
  const rules = gitControlRules(live);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/projects/:id", component: { template: "<div />" } },
    ],
  });
  return mount(AppGitPanel, {
    global: { plugins: [router] },
    props: {
      ...(options.onRefresh === undefined ? {} : { onRefresh: options.onRefresh }),
      ...(options.onAction === undefined ? {} : { onAction: options.onAction }),
      ...(options.onCommit === undefined ? {} : { onCommit: options.onCommit }),
      ...(options.onDraft === undefined ? {} : { "onUpdate:commitDraft": options.onDraft }),
      summary: display,
      status: live,
      rules,
      hint: live?.state === "ok" ? actionsHint(live, rules) : "",
      loading: options.loading ?? false,
      busyAction: options.busyAction ?? null,
      failure: options.failure ?? null,
      notice: options.notice ?? null,
      commitDraft: options.commitDraft ?? "",
      commitError: options.commitError ?? null,
      needsRefresh: options.needsRefresh ?? false,
      refreshedLabel: "Refreshed just now",
      ideHref: "/ide/?folder=alpha",
      projectHref: "/projects/p",
      liveMessage: "",
    },
  });
}

describe("AppGitPanel", () => {
  it("renders the repository summary, actions, counts, and last commit", () => {
    const wrapper = mountPanel(status());
    expect(wrapper.get("#git-branch").text()).toContain("main");
    expect(wrapper.get("#git-upstream").text()).toContain("origin/main");
    expect(wrapper.get("#repository-card").text()).toContain("Clean");
    expect(wrapper.get("#git-update").attributes("disabled")).toBeUndefined();
    expect(wrapper.get("#git-push").attributes("disabled")).toBeUndefined();
    expect(wrapper.get("#git-commit-open").attributes("disabled")).toBeDefined();
    expect(wrapper.get("#git-change-counts").text()).toContain("Staged");
    expect(wrapper.get("#git-change-counts").text()).toContain("Unstaged");
    expect(wrapper.get("#git-last-commit").text()).toContain("fixture commit");
    expect(wrapper.find("#git-fetch").exists()).toBe(false);
    expect(wrapper.find("#git-branch-select").exists()).toBe(false);
    expect(wrapper.find("#git-switch").exists()).toBe(false);
    expect(wrapper.find("style").exists()).toBe(false);
  });

  it("shows dirty counts and opens the commit dialog with validation and submission", async () => {
    const onDraft = vi.fn();
    const onCommit = vi.fn();
    const wrapper = mountPanel(
      status({
        clean: false,
        files: [
          { path: "staged.txt", code: "M", group: "staged" },
          { path: "unstaged.txt", code: "M", group: "unstaged" },
          { path: "new.txt", code: "?", group: "untracked" },
        ],
      }),
      { onDraft, onCommit, commitDraft: "" },
    );
    expect(wrapper.get("#git-change-counts").text()).toContain("Staged");
    expect(wrapper.get("#git-change-counts").text()).toContain("Untracked");

    await wrapper.get("#git-commit-open").trigger("click");
    expect(wrapper.get("#git-commit-dialog").attributes("open")).toBeDefined();
    expect(wrapper.get("#git-commit-dialog").text()).toContain("staged and untracked");
    expect(wrapper.get("#git-commit").attributes("disabled")).toBeDefined();

    await wrapper.get("#git-commit-message").setValue("Commit message");
    expect(onDraft).toHaveBeenLastCalledWith("Commit message");
    await wrapper.setProps({ commitDraft: "Commit message" });
    expect(wrapper.get("#git-commit").attributes("disabled")).toBeUndefined();
    await wrapper.get("#git-commit-dialog form").trigger("submit");
    expect(onCommit).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ busyAction: "commit", commitDraft: "Commit message" });
    await wrapper.setProps({ busyAction: null, commitDraft: "" });
    await wrapper.vm.$nextTick();
    expect(wrapper.get("#git-commit-dialog").attributes("open")).toBeUndefined();
  });

  it("disables commit for unstaged-only changes and shows commit errors", async () => {
    const wrapper = mountPanel(
      status({ clean: false, files: [{ path: "tracked.txt", code: "M", group: "unstaged" }] }),
      { commitError: { title: "Commit failed", message: "bad tree" } },
    );
    expect(wrapper.get("#git-commit-open").attributes("disabled")).toBeDefined();
    await wrapper.get("#git-commit-open").trigger("click");
    expect(wrapper.get("#git-commit-dialog").attributes("open")).toBeUndefined();
  });

  it("shows commit dialog server errors inline", async () => {
    const wrapper = mountPanel(
      status({ clean: false, files: [{ path: "new.txt", code: "?", group: "untracked" }] }),
      { commitDraft: "try", commitError: { title: "Commit failed", message: "server said no" } },
    );
    await wrapper.get("#git-commit-open").trigger("click");
    expect(wrapper.get("#git-commit-error").text()).toContain("Commit failed. server said no");
    expect(wrapper.get("#git-commit-error").attributes("role")).toBe("alert");
  });

  it("keeps action controls disabled while busy or conflicted", () => {
    const busy = mountPanel(status(), { busyAction: "update" });
    expect(busy.get("#git-update").text()).toContain("Updating");
    expect(busy.get("#git-update").attributes("disabled")).toBeDefined();
    expect(busy.get("#git-refresh").attributes("disabled")).toBeDefined();

    const conflicted = mountPanel(
      status({
        clean: false,
        conflicted: true,
        files: [{ path: "README.md", code: "UU", group: "conflicted" }],
      }),
    );
    expect(conflicted.get("#repository-card").text()).toContain("Conflicts");
    expect(conflicted.get("#git-update").attributes("disabled")).toBeDefined();
    expect(conflicted.get("#git-commit-open").attributes("disabled")).toBeDefined();
  });

  it("renders refresh, failure, and non-git states", async () => {
    const onRefresh = vi.fn();
    const wrapper = mountPanel(status(), { onRefresh });
    await wrapper.get("#git-refresh").trigger("click");
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const failure: GitLoadFailure = {
      title: "Repository status unavailable",
      message: "coordinator unavailable",
      outside: false,
      locked: false,
    };
    const failed = mountPanel(status(), { statusOverride: null, failure });
    expect(failed.get("#repository-card").text()).toContain("coordinator unavailable");

    const notGit = mountPanel(status({ state: "not_git", message: "not a tree" }));
    expect(notGit.get("#repository-card").text()).toContain("Not a git repository");
  });

  it("renders notice tones", () => {
    const error = mountPanel(status(), {
      notice: { tone: "error", title: "Push rejected", message: "Fetch and update." },
    });
    expect(error.get("#git-notice").attributes("data-tone")).toBe("error");
    expect(error.get("#git-notice").attributes("role")).toBe("alert");
  });
});

describe("AppGitPanel localization", () => {
  afterEach(async () => {
    await applyUiLocale("en", "en");
  });

  it("renders Russian Git labels and commit copy", async () => {
    await applyUiLocale("ru", "ru");
    const wrapper = mountPanel(
      status({ clean: false, files: [{ path: "new.txt", code: "?", group: "untracked" }] }),
    );
    expect(wrapper.get("#repository-card").text()).toContain("Репозиторий");
    expect(wrapper.get("#git-commit-open").text()).toContain("Закоммитить");
    await wrapper.get("#git-commit-open").trigger("click");
    expect(wrapper.get("#git-commit-dialog").text()).toContain("staged и untracked");
  });
});
