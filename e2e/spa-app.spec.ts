import { expect, type Page, test } from "@playwright/test";
import {
  chooseTargetValue,
  collectPageErrors,
  expectNoPageErrors,
  openTargetDialog,
  PROJECT_ONE,
  PROJECT_TWO,
  prepareGitState,
  settle,
  signIn,
  targetLabel,
} from "./support/helpers.js";

const APP_PATH = `/projects/${PROJECT_ONE}/apps/alpha`;
const BETA_PATH = `/projects/${PROJECT_ONE}/apps/beta`;
const GAMMA_PATH = `/projects/${PROJECT_TWO}/apps/gamma`;

function toast(page: Parameters<typeof signIn>[0], text: string) {
  return page.locator("#toast-region .toast", { hasText: text });
}

async function openApp(page: Parameters<typeof signIn>[0]): Promise<void> {
  await signIn(page, APP_PATH);
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
}

async function openTab(page: Page, tab: "workspace" | "agent" | "access"): Promise<void> {
  const button = page.locator(`#tab-${tab}`);
  if ((await button.getAttribute("aria-selected")) !== "true") await button.click();
  await expect(page.locator(`#panel-${tab}`)).toBeVisible();
}

const MEMORY_ROUTE = /\/api\/apps\/alpha\/memory\?/;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const MEMORY_LIMIT = 2 * GIB;
const MEMORY_PEAK = 1.5 * GIB;
const MEMORY_CURRENT = 500 * MIB;
const MEMORY_AVERAGE = 400 * MIB;

type MemoryMode = "normal" | "oom" | "never" | "range" | "error";

interface MemoryMock {
  mode: MemoryMode;
  readonly requests: URLSearchParams[];
}

function memoryWindow(url: string): "6h" | "24h" | "72h" {
  const value = new URL(url).searchParams.get("window");
  return value === "6h" || value === "72h" ? value : "24h";
}

function memoryBucket(url: string): "10m" | "30m" {
  return new URL(url).searchParams.get("bucket") === "10m" ? "10m" : "30m";
}

/**
 * Deterministic memory endpoint stand-in. Timestamps are relative to the request so the card's
 * "last sample" copy stays truthful, but every byte value, bucket, and event is fixed.
 */
function memoryPayload(mode: MemoryMode, window: "6h" | "24h" | "72h", bucket: "10m" | "30m") {
  const windowSeconds =
    window === "6h" ? 6 * 60 * 60 : window === "24h" ? 24 * 60 * 60 : 72 * 60 * 60;
  const bucketSeconds = bucket === "10m" ? 10 * 60 : 30 * 60;
  const now = Date.now();
  const span = windowSeconds * 1_000;
  const fromMs = now - span;
  const from = new Date(fromMs).toISOString();
  const to = new Date(now).toISOString();

  if (mode === "never" || mode === "range") {
    return {
      appId: "alpha",
      window: { from, to, bucketSeconds },
      summary: {
        currentBytes: null,
        minBytes: null,
        peakBytes: null,
        averageBytes: null,
        limitBytes: null,
        samples: 0,
        lastSampleAt: mode === "range" ? new Date(now - 3 * 60 * 60 * 1_000).toISOString() : null,
      },
      buckets: [],
      events: [],
    };
  }

  const bucketMs = bucketSeconds * 1_000;
  const buckets = Array.from({ length: 6 }, (_, index) => ({
    start: new Date(fromMs + Math.round((index * span) / 6)).toISOString(),
    minBytes: 300 * MIB,
    averageBytes: MEMORY_AVERAGE,
    maxBytes: index === 3 ? MEMORY_PEAK : 600 * MIB,
    samples: 8,
  }));
  // The two OOM events in this mode sit inside one bucket; the card coalesces them by bucket and
  // keeps the 60-second coalescing contract for the count.
  const events =
    mode === "oom"
      ? [
          {
            at: new Date(fromMs + bucketMs * 5.5).toISOString(),
            kind: "oom_killed" as const,
            message: "container exited with code 137",
          },
          {
            at: new Date(fromMs + bucketMs * 5.5 + 120_000).toISOString(),
            kind: "oom_killed" as const,
            message: "container exited with code 137",
          },
        ]
      : [
          {
            at: new Date(fromMs + bucketMs * 4.5).toISOString(),
            kind: "oom_killed" as const,
            message: "container exited with code 137",
          },
        ];

  return {
    appId: "alpha",
    window: { from, to, bucketSeconds },
    summary: {
      currentBytes: MEMORY_CURRENT,
      minBytes: 300 * MIB,
      peakBytes: MEMORY_PEAK,
      averageBytes: MEMORY_AVERAGE,
      limitBytes: MEMORY_LIMIT,
      samples: 48,
      lastSampleAt: new Date(now - 12_000).toISOString(),
    },
    buckets,
    events,
  };
}

async function mockMemory(page: Page, initial: MemoryMode): Promise<MemoryMock> {
  const mock: MemoryMock = { mode: initial, requests: [] };
  await page.route(MEMORY_ROUTE, async (route) => {
    const url = route.request().url();
    mock.requests.push(new URL(url).searchParams);
    if (mock.mode === "error") {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "memory sampling unavailable", code: "memory_failed" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(memoryPayload(mock.mode, memoryWindow(url), memoryBucket(url))),
    });
  });
  return mock;
}

function memorySummaryValues(page: Page) {
  return page.locator("#app-memory .memory-summary .watch__value");
}

async function openMemoryCard(page: Page): Promise<void> {
  await openApp(page);
  await expect(page.locator("#app-memory")).toBeVisible();
  await expect(page.locator("#app-memory .memory-summary")).toBeVisible();
}

test("deep links, tabs, and read-only runtime, image, git, and SSH panels", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await openApp(page);

  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.locator("#ui-fallback")).toHaveCount(0);

  await expect(page.locator(".app-ribbon")).toContainText("Ready");
  await expect(page.locator("#ribbon-restart, #ribbon-restart-apply").first()).toBeVisible();
  await expect(page.locator("#tab-workspace")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-workspace")).toBeVisible();
  await expect(page.locator("#panel-agent")).toBeHidden();
  await expect(page.locator("#panel-access")).toBeHidden();

  await expect(page.getByRole("heading", { name: "Repository" })).toBeVisible();
  await expect(page.locator("#git-refreshed")).toContainText("Refreshed", { timeout: 15_000 });
  await expect(page.locator("#git-branch")).toContainText("main");
  await expect(page.locator("#git-upstream")).toContainText("origin/main");
  await expect(page.locator("#repository-card")).toContainText("Clean");
  await expect(page.locator("#git-last-commit")).toContainText("fixture commit");
  await expect(page.locator("#git-update")).toBeEnabled();
  await expect(page.locator("#git-push")).toBeEnabled();
  await expect(page.locator("#remotes-card")).toHaveCount(0);
  await expect(page.locator("#git-fetch")).toHaveCount(0);

  await openTab(page, "agent");
  await expect(page.locator("#panel-agent")).toBeVisible();
  await expect(page.locator("#image-panel")).toBeVisible();
  await expect(page.locator("#image-ref")).toHaveText("Default agent image");
  await expect(page.locator("#b-activity")).toBeVisible();

  await openTab(page, "access");
  await expect(page.locator("#panel-access")).toBeVisible();
  await expect(page.locator("#access-approvals-title")).toHaveText("Pending approvals");
  await expect(page.locator(".app-approval")).toHaveCount(2);
  await expect(page.locator("#ssh-grants")).toContainText("test-host");
  await expect(page.locator("#ssh-allowlist")).toContainText("test-host");
  await expect(page.locator("#ssh-panel")).toContainText("No SSH activity in the last 7 days.");

  for (const href of [
    `/chat?app=alpha&project=${PROJECT_ONE}`,
    `/terminal?app=alpha&project=${PROJECT_ONE}`,
    `/projects/${PROJECT_ONE}/apps/alpha/settings`,
    `/projects/${PROJECT_ONE}/apps/alpha/skills`,
    `/ssh?project=${PROJECT_ONE}&app=alpha`,
  ]) {
    await expect(page.locator(`a[href="${href}"]`).first()).toBeAttached();
  }
  await expect(page.locator('a[href^="/ide/"]').first()).toBeAttached();

  await expect(page.locator('script[src*="git.js"]')).toHaveCount(0);
  await expect(page.locator('script[src*="images.js"]')).toHaveCount(0);
  await expect(page.locator('script[src*="ssh.js"]')).toHaveCount(0);

  await page.reload();
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await expect(page.locator("#tab-access")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-access")).toBeVisible();
  await expect(new URL(page.url()).searchParams.get("tab")).toBe("access");

  await settle(page);
  expectNoPageErrors(errors);
});

test("restarts the agent and refreshes the props", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openApp(page);
  await openTab(page, "agent");

  await page.locator("#app-restart").click();
  await expect(page.locator("#app-restart-dialog")).toBeVisible();
  await expect(page.locator("#app-restart-dialog")).toContainText("Restart alpha?");
  await page.locator("#app-restart-dialog").getByRole("button", { name: "Restart agent" }).click();

  await expect(page.getByText("Agent restarted.")).toBeVisible();
  await expect(page.locator("#app-restart-dialog")).not.toHaveAttribute("open");
  await expect(page.locator(".app-ribbon")).toContainText("Applied", { timeout: 15_000 });

  await settle(page);
  expectNoPageErrors(errors);
});

test("surfaces a restart failure without breaking the page", async ({ page }) => {
  // The intentional 503 is surfaced by the browser as one network console message; this test
  // asserts the app-level error handling, while the success and read tests assert no console or
  // page errors on the normal path.
  await openApp(page);
  await openTab(page, "agent");

  await page.route(/\/api\/apps\/alpha\/restart\?/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "restart unavailable", code: "runtime_unavailable" }),
    }),
  );

  await page.locator("#app-restart").click();
  await page.locator("#app-restart-dialog").getByRole("button", { name: "Restart agent" }).click();

  await expect(page.getByText("restart unavailable")).toBeVisible();
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
});

test("mounts without a fallback flash or console errors", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, APP_PATH);

  await page.goto(APP_PATH, { waitUntil: "domcontentloaded" });
  expect(await page.locator("#ui-fallback").isVisible()).toBe(false);

  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.locator("#ui-fallback")).toHaveCount(0);

  await settle(page);
  expectNoPageErrors(errors);
});

test("renders clean, dirty, detached, and conflicted git states", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await openApp(page);
  await expect(page.locator("#repository-card").getByText("Clean", { exact: true })).toBeVisible();
  await expect(page.locator("#git-last-commit")).toContainText("fixture commit");
  await expect(page.locator("#remotes-card")).toHaveCount(0);

  prepareGitState(PROJECT_ONE, "beta", "dirty");
  await page.goto(BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();
  await expect(page.locator("#repository-card")).toContainText("Changes");
  await expect(page.locator("#git-change-counts")).toContainText("Staged1");
  await expect(page.locator("#git-change-counts")).toContainText("Unstaged1");
  await expect(page.locator("#git-change-counts")).toContainText("Untracked1");
  await expect(page.locator("#git-commit-open")).toBeEnabled();
  await expect(page.locator("#git-commit-open")).toHaveAttribute(
    "title",
    "Commit staged and untracked files",
  );
  await expect(page.locator("#git-commit-dialog")).not.toHaveAttribute("open");
  await page.locator("#git-commit-open").click();
  await expect(page.locator("#git-commit-dialog")).toHaveAttribute("open");
  await expect(page.locator("#git-commit-dialog")).toContainText("Unstaged files stay");
  await page.locator("#git-commit-dialog").getByRole("button", { name: "Cancel" }).click();

  prepareGitState(PROJECT_TWO, "gamma", "detached");
  await page.goto(GAMMA_PATH);
  await expect(page.getByRole("heading", { name: "gamma", exact: true })).toBeVisible();
  await expect(page.locator("#git-branch")).toContainText("Detached HEAD");
  await expect(page.locator("#repository-card")).toContainText("Detached");
  await expect(page.locator("#git-update")).toBeDisabled();
  await expect(page.locator("#git-push")).toBeDisabled();
  await expect(page.locator("#git-commit-open")).toBeDisabled();
  await expect(page.locator("#git-branch-select")).toHaveCount(0);

  prepareGitState(PROJECT_ONE, "beta", "conflicted");
  await page.goto(BETA_PATH);
  await expect(page.locator("#repository-card")).toContainText("Conflicts");
  await expect(page.locator("#git-change-counts")).toContainText("Conflicted1");
  await expect(page.locator("#git-commit-open")).toBeDisabled();
  await expect(page.locator("#git-commit-open")).toHaveAttribute("title", /Resolve conflicts/);
  await expect(page.locator("#git-switch")).toHaveCount(0);

  await settle(page);
  expectNoPageErrors(errors);
});

test("refreshes status on demand and renders ahead and behind counts", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "ahead");
  await openApp(page);
  await expect(page.locator("#git-upstream")).toContainText("1 ahead");

  prepareGitState(PROJECT_ONE, "alpha", "behind");
  await page.locator("#git-refresh").click();
  await expect(page.locator("#git-upstream")).toContainText("1 behind");

  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await page.locator("#git-refresh").click();
  await expect(page.locator("#git-upstream")).toContainText("origin/main");
  await expect(page.locator("#git-upstream")).not.toContainText("behind");
  await expect(page.locator("#git-upstream")).not.toContainText("ahead");

  await settle(page);
  expectNoPageErrors(errors);
});

test("commits staged and untracked changes, keeps unstaged changes, and updates the last commit", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "beta", "dirty");
  await signIn(page, BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();

  await page.locator("#git-commit-open").click();
  await expect(page.locator("#git-commit-dialog")).toContainText("staged and untracked");
  await page.locator("#git-commit-message").fill("E2E commit from SPA");
  await page.locator("#git-commit").click();

  await expect(toast(page, "Committed as")).toBeVisible();
  await expect(page.locator("#git-commit-dialog")).not.toHaveAttribute("open");
  await expect(page.locator("#git-change-counts")).toContainText("Staged0");
  await expect(page.locator("#git-change-counts")).toContainText("Untracked0");
  await expect(page.locator("#git-change-counts")).toContainText("Unstaged1");
  await expect(page.locator("#git-last-commit")).toContainText("E2E commit from SPA");

  await settle(page);
  expectNoPageErrors(errors);
});

test("updates and pushes through the summary card", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "behind");
  await openApp(page);
  await expect(page.locator("#git-upstream")).toContainText("1 behind");

  await page.locator("#git-update").click();
  await expect(toast(page, "Branch updated to")).toBeVisible();
  await expect(page.locator("#git-upstream")).not.toContainText("behind");
  await expect(page.locator("#repository-card")).toContainText("Clean");

  prepareGitState(PROJECT_ONE, "alpha", "ahead");
  await page.locator("#git-refresh").click();
  await expect(page.locator("#git-upstream")).toContainText("1 ahead");
  await page.locator("#git-push").click();
  await expect(toast(page, "Pushed to origin/main.")).toBeVisible();
  await expect(page.locator("#git-upstream")).not.toContainText("ahead");

  await settle(page);
  expectNoPageErrors(errors);
});

test("maps git action and status failures to the legacy messages", async ({ page }) => {
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await openApp(page);

  await page.route(/\/git\/push$/, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: "push rejected upstream", code: "push_rejected" }),
    }),
  );
  await page.locator("#git-push").click();
  await expect(
    toast(
      page,
      "The remote has commits you do not have. Fetch and update the branch, then try again.",
    ),
  ).toBeVisible();
  await expect(page.locator("#git-notice")).toContainText("Push rejected");
  await page.unroute(/\/git\/push$/);

  await page.route(/\/git\/update$/, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: "diverged", code: "diverged" }),
    }),
  );
  await page.locator("#git-update").click();
  await expect(
    toast(page, "The branch has diverged from its upstream. Reconcile it in the IDE."),
  ).toBeVisible();
  await expect(page.locator("#git-notice")).toContainText("Update stopped");
  await page.unroute(/\/git\/update$/);

  await page.route(/\/git\/status$/, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "coordinator unavailable", code: "git_failed" }),
    }),
  );
  await page.locator("#git-refresh").click();
  await expect(page.locator("#repository-card")).toContainText("Repository status unavailable");
  await expect(page.locator("#repository-card")).toContainText("coordinator unavailable");
  await page.unroute(/\/git\/status$/);
  await page.locator("#repository-card").getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("#repository-card")).toContainText("Clean");
});

test("validates the commit dialog and maps an outdated runner error", async ({ page }) => {
  prepareGitState(PROJECT_ONE, "beta", "dirty");
  await signIn(page, BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();

  let commits = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/git/commit")) {
      commits += 1;
    }
  });
  await page.locator("#git-commit-open").click();
  await expect(page.locator("#git-commit")).toBeDisabled();
  await page.locator("#git-commit-message").press("Control+Enter");
  await expect(page.locator("#git-commit-error")).toContainText("A message is required");
  expect(commits).toBe(0);

  await page.route(/\/git\/commit$/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "The git runner or application image is outdated",
        code: "runner_outdated",
      }),
    }),
  );
  await page.locator("#git-commit-message").fill("Try commit");
  await page.locator("#git-commit").click();
  await expect(toast(page, "Rebuild the application image")).toBeVisible();
  await expect(page.locator("#git-commit-dialog")).toHaveAttribute("open");
  await page.unroute(/\/git\/commit$/);
});

test("drives the custom image matrix through build, logs, poll, and rollback", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();
  await openTab(page, "agent");

  await expect(page.locator("#image-panel")).toHaveAttribute("data-status", "error");
  await expect(page.locator("#image-status")).toContainText("Build failed");
  await expect(page.locator("#image-ref")).toHaveText("hanse-beta:broken");
  await expect(page.locator("#image-error")).toContainText("fixture build failed");
  await expect(page.locator("#image-build")).toContainText("Retry build");

  await page.locator("#image-build").click();
  await expect(toast(page, "Image build started.")).toBeVisible();
  await expect(page.locator("#image-status")).toContainText("Building");
  await expect(page.locator("#image-build")).toBeDisabled();
  await page.locator("#image-full-log").click();
  await expect(page.locator("#image-log-dialog")).toBeVisible();
  await expect(page.locator("#image-log-dialog-content")).toContainText("Building fixture image", {
    timeout: 10_000,
  });

  await expect(page.locator("#image-status")).toContainText("Built", { timeout: 15_000 });
  await expect(page.locator("#image-ref")).toHaveText("hanse-beta:rebuilt");
  await expect(page.locator("#image-log-dialog-content")).toContainText("Build complete.");
  await page.locator("#image-log-dialog .dialog-close").click();
  await page.locator("#image-history-button").click();
  await expect(page.locator("#image-history-dialog")).toBeVisible();
  await page.locator("#image-history-dialog .image-history__row .btn-secondary").first().click();
  await expect(page.locator("#image-rollback-dialog")).toBeVisible();
  await expect(page.locator("#image-rollback-dialog")).toContainText("hanse-beta:broken");
  await page.locator("#image-rollback-confirm").click();
  await expect(toast(page, "Image rolled back.")).toBeVisible();
  await expect(page.locator("#image-ref")).toHaveText("hanse-beta:broken");

  await settle(page);
  expectNoPageErrors(errors);
});

test("checks the default image and renders an out-of-date custom image", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openApp(page);
  await openTab(page, "agent");

  await page.locator("#image-check").click();
  await expect(toast(page, "Default image is current.")).toBeVisible();
  await expect(page.locator("#image-ref")).toHaveText("Default agent image");

  await page.goto(GAMMA_PATH);
  await openTab(page, "agent");
  await expect(page.getByRole("heading", { name: "gamma", exact: true })).toBeVisible();
  await expect(page.locator("#image-status")).toContainText("Out of date");
  await expect(page.locator("#image-panel")).toContainText("Drift");
  await expect(page.locator("#image-ref")).toHaveText("hanse-gamma:latest");

  await settle(page);
  expectNoPageErrors(errors);
});

test("grants, revokes, approves, rejects, and manages allowed hosts and audit", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();
  await openTab(page, "access");

  await expect(page.locator(".app-approval")).toHaveCount(2);
  await expect(page.locator("#ssh-grants")).toContainText("test-host");
  await expect(page.locator("#ssh-audit-empty")).toContainText("No errors in the last 7 days");

  const rejectRow = page.locator(".app-approval", { hasText: "echo reject app e2e" });
  await rejectRow.getByRole("button", { name: "Reject" }).click();
  await expect(toast(page, "Approval recorded")).toBeVisible();
  await expect(page.locator(".app-approval", { hasText: "echo reject app e2e" })).toHaveCount(0);

  const approveRow = page.locator(".app-approval", { hasText: "echo approve app e2e" });
  await approveRow.getByRole("button", { name: "Approve" }).click();
  await expect(
    page.locator("#toast-region .toast", { hasText: "Approval recorded" }).last(),
  ).toBeVisible();
  await expect(page.locator(".app-approval", { hasText: "echo approve app e2e" })).toHaveCount(0);

  await page
    .locator("#ssh-grants tbody tr")
    .first()
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(toast(page, "Grant revoked")).toBeVisible();

  await expect(page.locator("#ssh-allowlist")).toContainText("test-host");
  const hostDialog = await openTargetDialog(page, page.locator("#ssh-host-add"));
  await hostDialog.locator('[role="option"]', { hasText: "app-host" }).click();
  await expect(hostDialog).not.toBeVisible();
  await page.locator("#ssh-host-add-button").click();
  await expect(toast(page, "Allowlist saved")).toBeVisible();
  await expect(page.locator("#ssh-allowlist")).toContainText("app-host");
  await page.locator("#ssh-allowlist [data-remove-host-id]", { hasText: "Remove" }).first().click();
  await expect(toast(page, "Allowlist saved").last()).toBeVisible();
  await expect(page.locator("#ssh-allowlist")).not.toContainText("app-host");

  await page.locator('[data-filter="all"]').click();
  await expect(page.locator("#ssh-audit")).toContainText("echo app audit e2e");
  await page.locator("#ssh-audit-refresh").click();
  await expect(toast(page, "Audit refreshed.")).toBeVisible();
  await expect(page.locator("#ssh-audit")).toContainText("echo app audit e2e");

  await settle(page);
  expectNoPageErrors(errors);
});

test("syncs the selected tab with the URL and reload", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openApp(page);
  await expect(page.locator("#tab-workspace")).toHaveAttribute("aria-selected", "true");

  await openTab(page, "agent");
  await expect(new URL(page.url()).searchParams.get("tab")).toBe("agent");
  await page.reload();
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await expect(page.locator("#tab-agent")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-agent")).toBeVisible();

  await page.goto(BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();
  await expect(page.locator("#tab-workspace")).toHaveAttribute("aria-selected", "true");

  await page.locator("#ribbon-activity").click();
  await expect(page.locator("#tab-agent")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#b-activity")).toBeVisible();

  await page.locator("#tab-agent").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-access")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-access")).toBeVisible();

  await settle(page);
  expectNoPageErrors(errors);
});

test("deletes an application only with the exact name", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, BETA_PATH);
  await expect(page.getByRole("heading", { name: "beta", exact: true })).toBeVisible();

  await page.locator("#app-delete").click();
  const dialog = page.locator("#application-delete-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Type beta to confirm");
  const submit = dialog.getByRole("button", { name: "Delete application" });
  await expect(submit).toBeDisabled();

  await dialog.locator("#application-delete-confirm").fill("wrong");
  await expect(submit).toBeDisabled();

  const request = page.waitForRequest(
    (candidate) =>
      candidate.method() === "POST" &&
      candidate.url().endsWith(`/api/projects/${PROJECT_ONE}/apps/beta/delete`),
  );
  await dialog.locator("#application-delete-confirm").fill("beta");
  await submit.click();
  const posted = await request;
  const body = posted.postData() ?? "";
  expect(body).toContain("confirm=beta");
  expect(body).toContain("return_to=%2Fprojects%2F");
  await expect(toast(page, "Application deleted.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ONE}$`));

  await settle(page);
  expectNoPageErrors(errors);
});

test("renders the Memory card between the state strip and Git with summary, chart, OOM, and table", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  const memory = await mockMemory(page, "normal");
  await openMemoryCard(page);

  const placement = await page.evaluate(() => {
    const repo = document.querySelector("#repository-card");
    const card = document.querySelector("#app-memory");
    if (repo === null || card === null) return null;
    return {
      beforeMemory: (repo.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      hasLegacyState: document.querySelector("#app-state") !== null,
    };
  });
  expect(placement).toEqual({ beforeMemory: true, hasLegacyState: false });

  const values = memorySummaryValues(page);
  await expect(values).toHaveCount(4);
  await expect(values.nth(0)).toHaveText("500 MiB");
  await expect(values.nth(1)).toHaveText("1.5 GiB");
  await expect(values.nth(2)).toHaveText("400 MiB");
  await expect(values.nth(3)).toHaveText("2 GiB");
  const labels = page.locator("#app-memory .memory-summary .watch__label");
  await expect(labels.nth(0)).toHaveText("Current");
  await expect(labels.nth(1)).toContainText("Peak");
  await expect(labels.nth(2)).toHaveText("Average");
  await expect(labels.nth(3)).toHaveText("Limit");

  await expect(page.locator("#app-memory .memory-chart__svg")).toBeVisible();
  await expect(page.locator("#app-memory .memory-chart__line")).toHaveCount(1);
  await expect(page.locator("#app-memory .memory-chart__band")).toHaveCount(1);
  await expect(page.locator("#app-memory .memory-chart__limit")).toHaveCount(1);
  await expect(page.locator("#app-memory .memory-chart__limit-label")).toContainText("Limit 2 GiB");
  await expect(page.locator("#app-memory .memory-legend")).toContainText("min–max band");
  await expect(page.locator("#app-memory .memory-legend")).toContainText("working-set average");
  await expect(page.locator("#app-memory .memory-legend")).toContainText("limit");
  await expect(page.locator("#app-memory .memory-legend")).toContainText("OOM");

  await expect(page.locator("#app-memory .memory-oom-badge")).toHaveText(/1\s*OOM/);
  const marker = page.locator("#app-memory .memory-oom");
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveAttribute("aria-label", /^OOM at \d{2}:\d{2}$/);
  await expect(page.locator("#app-memory .memory-chart__now")).toHaveCount(1);

  await page.locator("#app-memory details.memory-table > summary").click();
  const table = page.locator("#app-memory details.memory-table");
  await expect(table).toHaveAttribute("open", "");
  await expect(table.locator("thead th")).toHaveText([
    "Bucket start",
    "Min",
    "Average",
    "Max",
    "OOM",
  ]);
  await expect(table.locator("tbody tr")).toHaveCount(6);
  await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(4);

  await expect(
    page.locator('#app-memory a[href$="/settings#setting-runtime-memory"]'),
  ).toHaveAttribute("href", `/projects/${PROJECT_ONE}/apps/alpha/settings#setting-runtime-memory`);
  expect(memory.requests.length).toBeGreaterThan(0);

  await settle(page);
  expectNoPageErrors(errors);
});

test("persists the memory range and bucket and disables 10-minute buckets at 72h", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  const memory = await mockMemory(page, "normal");
  await openMemoryCard(page);

  const range = page.locator("#app-memory .segmented");
  await expect(range.getByRole("button", { name: "24 h" })).toHaveAttribute("aria-pressed", "true");
  await expect(targetLabel(page.locator("#memory-bucket"))).toHaveText("Auto");
  expect(
    memory.requests.some((query) => query.get("window") === "24h" && query.get("bucket") === "30m"),
  ).toBe(true);

  await range.getByRole("button", { name: "6 h" }).click();
  await expect(range.getByRole("button", { name: "6 h" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => new URL(page.url()).searchParams.get("mem")).toBe("6h:auto");
  await expect
    .poll(() =>
      memory.requests.some(
        (query) => query.get("window") === "6h" && query.get("bucket") === "10m",
      ),
    )
    .toBe(true);

  await chooseTargetValue(page, page.locator("#memory-bucket"), "30m");
  await expect.poll(async () => new URL(page.url()).searchParams.get("mem")).toBe("6h:30m");
  await expect
    .poll(() => memory.requests.some((query) => query.get("bucket") === "30m"))
    .toBe(true);

  await range.getByRole("button", { name: "72 h" }).click();
  await expect(range.getByRole("button", { name: "72 h" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => new URL(page.url()).searchParams.get("mem")).toBe("72h:30m");
  let bucketDialog = await openTargetDialog(page, page.locator("#memory-bucket"));
  await expect(bucketDialog.locator('[role="option"][data-value="10m"]')).toHaveAttribute(
    "disabled",
    "",
  );
  await page.keyboard.press("Escape");
  await expect(bucketDialog).not.toBeVisible();
  await expect(page.locator("#memory-bucket-reason")).toContainText("the 72-hour range");
  await expect
    .poll(() =>
      memory.requests.some(
        (query) => query.get("window") === "72h" && query.get("bucket") === "30m",
      ),
    )
    .toBe(true);

  await page.reload();
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await expect(
    page.locator("#app-memory .segmented").getByRole("button", { name: "72 h" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(targetLabel(page.locator("#memory-bucket"))).toHaveText("30 min");
  bucketDialog = await openTargetDialog(page, page.locator("#memory-bucket"));
  await expect(bucketDialog.locator('[role="option"][data-value="10m"]')).toHaveAttribute(
    "disabled",
    "",
  );
  await page.keyboard.press("Escape");
  await expect(bucketDialog).not.toBeVisible();
  await expect.poll(async () => new URL(page.url()).searchParams.get("mem")).toBe("72h:30m");

  await settle(page);
  expectNoPageErrors(errors);
});

test("renders two coalesced OOM markers and the OOM badge", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await mockMemory(page, "oom");
  await openMemoryCard(page);

  await expect(page.locator("#app-memory .memory-oom-badge")).toHaveText(/2\s*OOM/);
  const markers = page.locator("#app-memory .memory-oom");
  await expect(markers).toHaveCount(1);
  await expect(markers.first()).toHaveAttribute("aria-label", /^2 OOM events near \d{2}:\d{2}$/);
  await expect(page.locator("#app-memory .memory-chart__note")).toContainText(
    "coalesced to at most one per minute",
  );

  await markers.first().click();
  await expect(page.locator("#app-memory .memory-readout")).toContainText("2 OOM events near");
  await expect(page.locator("#app-memory .memory-readout")).toContainText(
    "container exited with code 137",
  );

  await settle(page);
  expectNoPageErrors(errors);
});

test("renders the never-sampled and no-data-in-range memory states", async ({ page }) => {
  const errors = collectPageErrors(page);
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  const memory = await mockMemory(page, "never");
  await openMemoryCard(page);

  await expect(page.locator("#app-memory .memory-empty")).toHaveText(
    "No memory samples yet. Samples appear after this agent starts.",
  );
  await expect(memorySummaryValues(page).nth(3)).toHaveText("—");
  await expect(page.locator("#app-memory .memory-chart__svg")).toHaveCount(0);
  await expect(page.locator("#app-memory .memory-oom-badge")).toHaveCount(0);

  memory.mode = "range";
  await page.reload();
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await expect(page.locator("#app-memory .memory-empty")).toContainText(
    "No samples in the last 24 hours.",
  );
  await memorySummaryValues(page).nth(3).waitFor();
  await expect(memorySummaryValues(page).nth(3)).toHaveText("—");

  await page.locator("#app-memory").getByRole("button", { name: "Show 72 hours" }).click();
  await expect.poll(async () => new URL(page.url()).searchParams.get("mem")).toBe("72h:auto");
  await expect(page.locator("#app-memory .memory-empty")).toContainText(
    "No samples in the last 72 hours.",
  );
  await expect(
    page.locator("#app-memory").getByRole("button", { name: /^Show \d+ hours$/ }),
  ).toHaveCount(0);

  await settle(page);
  expectNoPageErrors(errors);
});

test("shows a retryable memory error and recovers", async ({ page }) => {
  const memory = await mockMemory(page, "error");
  await openApp(page);

  const alert = page.locator("#app-memory .memory-error[role='alert']");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("memory sampling unavailable");
  await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.locator("#app-memory .memory-chart__svg")).toHaveCount(0);

  memory.mode = "normal";
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(alert).toHaveCount(0);
  await expect(memorySummaryValues(page).nth(0)).toHaveText("500 MiB");
  await expect(memorySummaryValues(page).nth(3)).toHaveText("2 GiB");
});

test("collapses the memory chart behind Show chart on a 390px viewport", async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  prepareGitState(PROJECT_ONE, "alpha", "clean");
  await mockMemory(page, "normal");
  await openMemoryCard(page);

  const toggle = page.locator("#app-memory .memory-chart-toggle");
  await expect(toggle).toHaveText("Show chart");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#memory-chart-body")).toHaveCount(0);
  await expect(page.locator("#app-memory .memory-summary")).toBeVisible();
  await expect(page.locator("#app-memory .memory-oom-badge")).toBeVisible();
  const narrowBucketDialog = await openTargetDialog(page, page.locator("#memory-bucket"));
  await expect(narrowBucketDialog.locator('[role="option"][data-value="10m"]')).toHaveAttribute(
    "disabled",
    "",
  );
  await page.keyboard.press("Escape");
  await expect(narrowBucketDialog).not.toBeVisible();
  await expect(page.locator("#memory-bucket-reason")).toContainText("screens narrower than 768 px");

  await toggle.click();
  await expect(page.locator("#memory-chart-body")).toBeVisible();
  await expect(toggle).toHaveText("Hide chart");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#app-memory .memory-legend")).toBeVisible();
  await expect(page.locator("#app-memory .memory-oom")).toBeVisible();
  await expect(page.locator("#app-memory .memory-summary")).toBeVisible();
  await expect(page.locator("#app-memory .memory-oom-badge")).toBeVisible();

  await toggle.click();
  await expect(page.locator("#memory-chart-body")).toHaveCount(0);
  await expect(toggle).toHaveText("Show chart");
  await expect(page.locator("#app-memory .memory-summary")).toBeVisible();
  await expect(page.locator("#app-memory .memory-oom-badge")).toBeVisible();

  await settle(page);
  expectNoPageErrors(errors);
});
