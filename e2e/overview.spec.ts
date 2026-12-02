import { expect, test } from "@playwright/test";
import {
  collectPageErrors,
  expectNoPageErrors,
  PROJECT_ONE,
  settle,
  signIn,
} from "./support/helpers.js";

function isSpaProject(): boolean {
  return test.info().project.name === "spa";
}

test("renders recent chats, attention, and the project ledger", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/");

  expect(await page.locator("#hanse-boot").count()).toBe(isSpaProject() ? 1 : 0);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("Jump back into a recent chat")).toBeVisible();

  const chats = page.locator('section[aria-labelledby="recent-chats-title"]');
  await expect(chats.locator(".chat-row").first()).toBeVisible();
  await expect(chats).not.toContainText("E2E child session");
  await expect(page.locator(".chat-row--featured")).toBeVisible();

  const ledger = page.locator('section[aria-labelledby="project-ledger-title"]');
  await expect(ledger.locator("tbody tr")).toHaveCount(2);
  await expect(ledger.getByRole("link", { name: "E2E Project One", exact: true })).toBeVisible();
  await expect(ledger.getByRole("link", { name: "E2E Project Two", exact: true })).toBeVisible();
  await expect(ledger).toContainText("project-one");
  await expect(ledger).toContainText("project-two");

  const attention = page.locator('section[aria-labelledby="overview-attention-title"]');
  await expect(attention).toContainText("E2E handoff summary");
  await expect(attention).toContainText("Awaiting approval");
  await expect(attention.getByRole("link", { name: "Review" }).first()).toHaveAttribute(
    "href",
    /\/handoffs\?filter=waiting&q=/,
  );

  await settle(page);
  expectNoPageErrors(errors);
});

test("creates a project from the overview dialog and lands on its notice", async ({ page }) => {
  const errors = collectPageErrors(page);
  const spa = isSpaProject();
  await signIn(page, "/");

  const name = `E2E Overview ${Date.now()}`;
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.locator("#new-project");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Project name (required)").fill(name);

  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/projects" &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Create project" }).click();
  const response = await responsePromise;

  if (spa) {
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/json");
  } else {
    expect(response.status()).toBe(303);
  }

  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+\?notice=/);
  await expect(page.locator("#toast-region")).toContainText("Project created.");

  await page.goto("/");
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

  await settle(page);
  expectNoPageErrors(errors);
});

test("an overview project link opens the project page", async ({ page }) => {
  const errors = collectPageErrors(page);
  const spa = isSpaProject();
  await signIn(page, "/");

  const responsePromise = spa
    ? undefined
    : page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/projects/${PROJECT_ONE}` &&
          response.status() === 200,
      );
  await page
    .locator('section[aria-labelledby="project-ledger-title"]')
    .getByRole("link", { name: "E2E Project One", exact: true })
    .click();
  if (responsePromise !== undefined) {
    await responsePromise;
  }

  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ONE}$`));
  // SPA client navigation keeps the document and its boot marker.
  await expect(page.locator("#hanse-boot")).toHaveCount(spa ? 1 : 0);
  await expect(page.getByRole("heading", { name: "E2E Project One" })).toBeVisible();

  await settle(page);
  expectNoPageErrors(errors);
});
