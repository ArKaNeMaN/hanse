import { expect, type Page, test } from "@playwright/test";
import {
  chooseTargetValue,
  collectPageErrors,
  expectNoPageErrors,
  openTargetDialog,
  PROJECT_ONE,
  settle,
  signIn,
} from "./support/helpers.js";
import {
  E2E_HTTPS_TOKEN,
  E2E_KNOWN_HOSTS_SENTINEL,
  E2E_PRIVATE_KEY_SENTINEL,
  E2E_PROVIDER_SECRET,
} from "./support/seed.js";

const APP_SETTINGS = `/projects/${PROJECT_ONE}/apps/alpha/settings`;
const PROJECT_SETTINGS = `/projects/${PROJECT_ONE}/settings`;
const UI_VERSION_HEADERS = { "x-hanse-ui-version": "2" };

async function openSettingRow(page: Page, id: string): Promise<void> {
  const row = page.locator(`#${id}`);
  const open = await row.evaluate((element) => (element as HTMLDetailsElement).open);
  if (!open) {
    await row.locator(":scope > summary").click();
  }
}

test("deep links, refreshes, and scope navigation stay in the SPA document", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, APP_SETTINGS);

  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.locator("#ui-fallback")).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "alpha settings" })).toBeVisible();
  await expect(page).toHaveTitle("Settings - hanse");

  await page.reload();
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "alpha settings" })).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.locator("#settings-target")).toHaveCount(0);
  await expect(page.locator(".settings-scope__node.is-current")).toContainText("Global");

  await page.goto(PROJECT_SETTINGS);
  await expect(page.getByRole("heading", { name: "E2E Project One settings" })).toBeVisible();
  await chooseTargetValue(page, page.locator("#settings-target"), APP_SETTINGS);
  await expect(page).toHaveURL(new RegExp(`${APP_SETTINGS}$`));
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "alpha settings" })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${PROJECT_SETTINGS}$`));
  await expect(page.getByRole("heading", { name: "E2E Project One settings" })).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`${APP_SETTINGS}$`));
  await expect(page.getByRole("heading", { name: "alpha settings" })).toBeVisible();
  await expect(page.locator("#hanse-boot")).toHaveCount(1);

  await settle(page);
  expectNoPageErrors(errors);
});

test("global target selector is hidden and the rail selects sections", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/settings");

  await expect(page.locator("#settings-target")).toHaveCount(0);
  await expect(page.locator(".settings-scope__node.is-current")).toContainText("Global");

  const rail = page.locator(".settings-console__rail-item");
  await expect(rail).toHaveCount(8);
  await expect(rail.filter({ hasText: "Interface" })).toHaveCount(1);
  await expect(page.locator('.settings-console__rail-item[aria-current="page"]')).toContainText(
    "Agent",
  );

  await page.locator('.settings-console__rail-item[data-section="interface"]').click();
  await expect(page.locator("#settings-interface")).toBeVisible();
  await expect(page.locator("#settings-agent")).toBeHidden();
  await page.locator('.settings-console__rail-item[data-section="agent"]').click();

  await page.locator('.settings-console__rail-item[data-section="git"]').click();
  await expect(page.locator('.settings-console__rail-item[aria-current="page"]')).toContainText(
    "Git",
  );
  await expect(page.locator("#settings-git")).toBeVisible();
  await expect(page.locator("#settings-agent")).toBeHidden();

  await page.locator('.settings-console__rail-item[data-section="sources"]').click();
  await expect(page.locator('.settings-console__rail-item[aria-current="page"]')).toContainText(
    "Skill sources",
  );
  await expect(page.locator("#settings-sources")).toBeVisible();
  await expect(page.locator("#settings-git")).toBeHidden();

  await page.goto("/settings#settings-restart");
  await expect(page.locator("#settings-restart")).toBeVisible();
  await expect(page.locator('.settings-console__rail-item[aria-current="page"]')).toContainText(
    "Restart",
  );

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
    await expect(page.locator("#settings-target")).toHaveCount(0);
  }

  await settle(page);
  expectNoPageErrors(errors);
});

test("swaps chrome, title, and active nav after a scoped client navigation", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, PROJECT_SETTINGS);

  await expect(page.locator("#breadcrumb-host")).toContainText("E2E Project One");
  await expect(page.locator("#breadcrumb-host")).toContainText("Settings");
  await expect(page.locator("#breadcrumb-host")).not.toContainText("alpha");
  await expect(page.locator("#breadcrumb-host")).toHaveAttribute("data-nav-id", "settings");
  await expect(page.locator("#sidebar-nav")).toHaveAttribute("data-nav-id", "settings");
  await expect(page).toHaveTitle("Settings - hanse");

  await chooseTargetValue(page, page.locator("#settings-target"), APP_SETTINGS);

  await expect(page).toHaveURL(new RegExp(`${APP_SETTINGS}$`));
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.locator("#breadcrumb-host")).toContainText("alpha");
  await expect(page.locator("#breadcrumb-host")).toContainText("Settings");
  await expect(page.locator("#breadcrumb-host")).toHaveAttribute("data-nav-id", "settings");
  await expect(page.locator("#sidebar-nav")).toHaveAttribute("data-nav-id", "settings");
  await expect(page).toHaveTitle("Settings - hanse");
  await expect(page.locator("#route-announcer")).toHaveText("Settings");

  await settle(page);
  expectNoPageErrors(errors);
});

test("mounts without a fallback flash, console errors, or secret text", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, APP_SETTINGS);

  await page.goto(APP_SETTINGS, { waitUntil: "domcontentloaded" });
  expect(await page.locator("#ui-fallback").isVisible()).toBe(false);

  await expect(page.getByRole("heading", { name: "alpha settings" })).toBeVisible();
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.locator("#ui-fallback")).toHaveCount(0);

  const content = await page.content();
  expect(content).not.toContain(E2E_PROVIDER_SECRET);
  expect(content).not.toContain(E2E_HTTPS_TOKEN);
  expect(content).not.toContain(E2E_PRIVATE_KEY_SENTINEL);
  expect(content).not.toContain(E2E_KNOWN_HOSTS_SENTINEL);

  await settle(page);
  expectNoPageErrors(errors);
});

test("model picker lists only keyed providers, tests keyboard/manual entry, and saves", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/settings");

  const row = page.locator("#setting-llm-model");
  await expect(row).toBeVisible();
  await openSettingRow(page, "setting-llm-model");

  const trigger = row.getByRole("button", { name: "Choose model" });
  await trigger.click();

  let dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  const search = dialog.getByRole("combobox", { name: "Search models" });
  await expect(search).toBeVisible();

  const providerDialog = await openTargetDialog(page, dialog.locator(".field .target-trigger"));
  await expect(providerDialog.locator('[role="option"]')).toHaveCount(1);
  await expect(providerDialog.locator('[role="option"][data-value="deepseek"]')).toHaveCount(1);
  await expect(providerDialog.locator('[role="option"][data-value="openai"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(providerDialog).not.toBeVisible();

  const modelOption = dialog.getByRole("option", { name: /DeepSeek Chat/ });
  await expect(modelOption).toBeVisible();
  await expect(modelOption).toContainText("deepseek-chat");
  await expect(modelOption).toContainText("Context 128000");
  await expect(modelOption).toContainText("Reasoning");

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Enter manually" }).click();
  await expect(dialog).toHaveCount(0);

  const manualInput = row.locator("input[name='value']");
  await expect(manualInput).toBeVisible();
  await expect(manualInput).toBeFocused();

  await trigger.click();
  dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("option", { name: /DeepSeek Chat/ })).toBeVisible();
  await search.click();
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(dialog).toHaveCount(0);

  await row.getByRole("button", { name: "Save override" }).click();
  await expect(page.locator("#toast-region")).toContainText("Settings saved.");
  await expect(row.locator(":scope > summary")).toContainText("deepseek/deepseek-chat");

  const settingsResponse = await page.request.get("/api/settings?scope=global");
  expect(settingsResponse.status()).toBe(200);
  const settings = (await settingsResponse.json()) as {
    effective: { llm: { model: { value: string } } };
  };
  expect(settings.effective.llm.model.value).toBe("deepseek/deepseek-chat");

  await settle(page);
  expectNoPageErrors(errors);
});

test("provider picker merges catalog and custom providers and unlocks a keyed model", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/settings");

  const addForm = page.locator("#providers details.provider-add");
  await addForm.locator("summary").click();
  await addForm.getByRole("button", { name: "Browse providers" }).click();

  let dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  const search = dialog.getByRole("combobox", { name: "Search providers" });
  await expect(search).toBeFocused();

  await expect(dialog.getByRole("option", { name: /DeepSeek/ })).toBeVisible();
  await expect(dialog.getByRole("option", { name: /OpenAI/ })).toBeVisible();
  const customOption = dialog.getByRole("option", { name: /E2E LLM/ });
  await expect(customOption).toBeVisible();
  await expect(customOption).toContainText("e2e-llm");
  await expect(customOption).toContainText("Custom");

  await search.fill("E2E LLM");
  await expect(dialog.getByRole("option", { name: /OpenAI/ })).toHaveCount(0);
  await customOption.click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#provider-new")).toHaveValue("e2e-llm");
  await expect(page.locator("#provider-new-key")).toBeFocused();
  const providerRow = page.locator("#provider-e2e-llm");
  await expect(providerRow).toContainText("Missing");
  await expect(page.locator("#toast-region")).not.toContainText("Provider key updated.");

  await page.locator("#provider-new-key").fill("e2e-llm-test-key");
  await addForm.getByRole("button", { name: "Save override" }).click();
  await expect(page.locator("#toast-region")).toContainText("Provider key updated.");
  await expect(providerRow).toBeVisible();
  await expect(providerRow).toContainText("Set");
  await expect(providerRow).not.toContainText("Missing");

  const row = page.locator("#setting-llm-model");
  await openSettingRow(page, "setting-llm-model");
  await row.getByRole("button", { name: "Choose model" }).click();

  dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  const providerDialog = await openTargetDialog(page, dialog.locator(".field .target-trigger"));
  await expect(providerDialog.locator('[role="option"][data-value="deepseek"]')).toHaveCount(1);
  await expect(providerDialog.locator('[role="option"][data-value="e2e-llm"]')).toHaveCount(1);
  await expect(providerDialog.locator('[role="option"][data-value="openai"]')).toHaveCount(0);

  await providerDialog.locator('[role="option"][data-value="e2e-llm"]').click();
  await expect(providerDialog).not.toBeVisible();
  const modelOption = dialog.getByRole("option", { name: /E2E Model/ });
  await expect(modelOption).toBeVisible();
  await expect(modelOption).toContainText("e2e-model");

  const pickerResponse = await page.request.get("/api/ui/model-picker?scope=global", {
    headers: UI_VERSION_HEADERS,
  });
  expect(pickerResponse.status()).toBe(200);
  const pickerData = (await pickerResponse.json()) as {
    providers: Array<{ id: string; name: string; source: string }>;
  };
  expect(pickerData.providers).toContainEqual({
    id: "e2e-llm",
    name: "E2E LLM",
    source: "custom",
  });
  expect(pickerData.providers.some((provider) => provider.id === "openai")).toBe(false);

  const modelsResponse = await page.request.get(
    "/api/ui/model-picker/models?scope=global&provider=e2e-llm",
    { headers: UI_VERSION_HEADERS },
  );
  expect(modelsResponse.status()).toBe(200);
  const modelsData = (await modelsResponse.json()) as {
    provider: { id: string; name: string; source: string };
    models: Array<{ id: string; name: string; context: number; output: number }>;
  };
  expect(modelsData.provider).toEqual({ id: "e2e-llm", name: "E2E LLM", source: "custom" });
  expect(modelsData.models).toContainEqual(
    expect.objectContaining({ id: "e2e-model", name: "E2E Model", context: 100000, output: 8192 }),
  );

  await settle(page);
  expectNoPageErrors(errors);
});

test("saves interface language and code font preferences across a full reload", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/settings");
  try {
    await page.locator('.settings-console__rail-item[data-section="interface"]').click();
    await expect(page.locator("#settings-interface")).toBeVisible();
    await chooseTargetValue(page, page.locator("#interface-locale"), "ru");
    await chooseTargetValue(page, page.locator("#interface-code-font"), "fira-code");
    await page.locator('input[name="code_ligatures"]').check();
    await page.getByRole("button", { name: "Save interface preferences" }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(page.locator("html")).toHaveAttribute("data-code-font", "fira-code");
    await expect(page.locator("html")).toHaveAttribute("data-code-ligatures", "on");
    await expect(page.getByRole("heading", { name: "Настройки", exact: true })).toBeVisible();
  } finally {
    for (const [key, value] of [
      ["ui.locale", "en"],
      ["ui.fallback_locale", "en"],
      ["ui.font_code", "current"],
      ["ui.code_ligatures", false],
    ] as const) {
      const response = await page.request.post("/api/settings", {
        headers: { ...UI_VERSION_HEADERS, "x-hanse-client": "spa" },
        data: { scope: "global", key, action: "set", value },
      });
      expect(response.ok()).toBe(true);
    }
  }
  await settle(page);
  expectNoPageErrors(errors);
});
