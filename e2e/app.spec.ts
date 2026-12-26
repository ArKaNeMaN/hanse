import { expect, type Page, test } from "@playwright/test";
import {
  collectPageErrors,
  expectNoPageErrors,
  PROJECT_ONE,
  PROJECT_TWO,
  settle,
  signIn,
  upstreamInfo,
} from "./support/helpers.js";

async function control(page: Page, body: Record<string, unknown>): Promise<void> {
  const port = Number(new URL(page.url()).port);
  const response = await fetch(`${upstreamInfo(port).url}/__control`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok).toBe(true);
}

test("renders the application ribbon, sections, and git/image/ssh panels", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page);

  const response = await page.goto(`/projects/${PROJECT_ONE}/apps/alpha`);
  expect(response?.status()).toBe(200);

  await expect(page.locator(".app-ribbon")).toBeVisible();
  await expect(page.locator(".app-ribbon")).toContainText("Ready");
  await expect(page.locator("#panel-workspace")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Repository" })).toBeVisible();
  await expect(page.locator("#git-refreshed")).toContainText("Refreshed", { timeout: 15_000 });
  await expect(page.locator("#app-memory")).toBeVisible();

  await page.locator("#tab-agent").click();
  await expect(page.locator("#panel-agent")).toBeVisible();
  await expect(page.locator("#b-activity")).toBeVisible();
  await expect(page.locator("#image-panel")).toBeVisible();

  await page.locator("#tab-access").click();
  await expect(page.locator("#panel-access")).toBeVisible();
  await expect(page.locator("#ssh-panel")).toBeVisible();

  await settle(page);
  expectNoPageErrors(errors);
});

test("SPA shows the persisted process error and activity state on the application page", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const appId = `${PROJECT_TWO}:gamma`;
  await signIn(page, "/");
  try {
    await control(page, {
      event: {
        processSnapshot: {
          appId,
          state: "error",
          phase: "failed",
          attemptId: "e2e-app-error",
          errorCode: "readiness_timeout",
          errorMessage: "The fixture application start failed.",
          updatedAt: new Date().toISOString(),
        },
      },
    });

    await page.goto(`/projects/${PROJECT_TWO}/apps/gamma`);
    await page.locator("#tab-agent").click();
    await expect(page.locator("#process-error")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#process-error")).toContainText(
      "The fixture application start failed.",
    );
    await expect(page.locator("#b-activity")).toBeVisible();
    await page.waitForTimeout(400);
    expectNoPageErrors(errors);
  } finally {
    await control(page, {
      event: { processSnapshot: { appId, state: "stopped", phase: "stopped" } },
    });
  }
});
