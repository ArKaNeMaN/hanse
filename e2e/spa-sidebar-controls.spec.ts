import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  collectPageErrors,
  expectNoPageErrors,
  PROJECT_ONE,
  PROJECT_TWO,
  signIn,
} from "./support/helpers.js";

const CHAT_PATH = `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ealpha`;
const DESKTOP = { width: 1440, height: 900 };
const WIDE_DESKTOP = { width: 1536, height: 900 };

async function openChat(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
}

async function layoutWidth(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  return box?.width ?? 0;
}

async function boxOf(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected a visible layout box");
  }
  return box;
}

async function widthOf(locator: Locator): Promise<number> {
  await expect(locator).toBeVisible();
  return layoutWidth(locator);
}

async function attrNumber(locator: Locator, name: string): Promise<number> {
  const raw = await locator.getAttribute(name);
  return raw === null ? Number.NaN : Number(raw);
}

function expectWithin(actual: number, expected: number, tolerance = 1.5): void {
  expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance);
}

async function dragHandle(page: Page, handle: Locator, dx: number): Promise<void> {
  const box = await boxOf(handle);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY, { steps: 8 });
  await page.mouse.up();
}

test("desktop chat rails drag, clamp at 1440, and persist widths across reload", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await openChat(page, DESKTOP);

  const sessions = page.locator("#chat-sessions");
  const context = page.locator("#chat-context");
  const main = page.locator(".chat-main");
  const sessionsHandle = page.locator('[data-chat-resize-handle="sessions"]');
  const contextHandle = page.locator('[data-chat-resize-handle="context"]');

  // Desktop layout renders both rails and the thread-side resize handles, while the old
  // narrow-width toggles remain hidden.
  await expect(sessions).toBeVisible();
  await expect(context).toBeVisible();
  await expect(main).toBeVisible();
  await expect(sessionsHandle).toBeVisible();
  await expect(contextHandle).toBeVisible();
  await expect(page.locator("[data-chat-sessions-rail]")).toBeVisible();
  await expect(page.locator("[data-chat-context-rail]")).toBeVisible();
  await expect(page.locator("[data-chat-context-toggle]")).toBeHidden();
  await expect(page.locator(".chat-sessions-toggle")).toBeHidden();
  await expect(page.locator("[data-chat-sessions-collapse]")).toBeVisible();
  await expect(page.locator("[data-chat-context-collapse]")).toBeVisible();

  await expect(sessionsHandle).toHaveAttribute("role", "separator");
  await expect(sessionsHandle).toHaveAttribute("aria-orientation", "vertical");
  await expect(sessionsHandle).toHaveAttribute("aria-label", "Resize sessions sidebar");
  await expect(sessionsHandle).toHaveAttribute("aria-controls", "chat-sessions");
  await expect(sessionsHandle).toHaveAttribute("aria-valuemin", "224");
  await expect(sessionsHandle).toHaveAttribute("aria-valuemax", "416");
  await expect(contextHandle).toHaveAttribute("role", "separator");
  await expect(contextHandle).toHaveAttribute("aria-orientation", "vertical");
  await expect(contextHandle).toHaveAttribute("aria-label", "Resize context sidebar");
  await expect(contextHandle).toHaveAttribute("aria-controls", "chat-context");
  await expect(contextHandle).toHaveAttribute("aria-valuemin", "256");
  await expect(contextHandle).toHaveAttribute("aria-valuemax", "352");

  const initialSessions = await widthOf(sessions);
  const initialContext = await widthOf(context);
  const initialThread = await widthOf(main);
  expectWithin(initialSessions, 272);
  expectWithin(initialContext, 320);
  expectWithin(await attrNumber(sessionsHandle, "aria-valuenow"), initialSessions);

  await dragHandle(page, sessionsHandle, 60);
  await expect.poll(async () => layoutWidth(sessions)).toBeGreaterThan(initialSessions + 50);
  const grownSessions = await widthOf(sessions);
  expect(grownSessions).toBeLessThanOrEqual(416.5);
  expect(grownSessions).toBeGreaterThan(initialSessions + 50);
  expectWithin(await attrNumber(sessionsHandle, "aria-valuenow"), grownSessions, 2);
  expect(await widthOf(main)).toBeLessThan(initialThread - 40);

  // Dragging past the 1440px maximum keeps the rail at 416px and the aria value in sync.
  await dragHandle(page, sessionsHandle, 400);
  await expect.poll(async () => Math.round(await layoutWidth(sessions))).toBe(416);
  const boundedSessions = await widthOf(sessions);
  expect(boundedSessions).toBeLessThanOrEqual(416.5);
  expect(boundedSessions).toBeGreaterThan(410);
  await expect(sessionsHandle).toHaveAttribute("aria-valuenow", "416");

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect
    .poll(async () => Math.round(await layoutWidth(page.locator("#chat-sessions"))))
    .toBe(416);
  await expect(page.locator('[data-chat-resize-handle="sessions"]')).toHaveAttribute(
    "aria-valuenow",
    "416",
  );
  await expect(page.locator('[data-chat-resize-handle="context"]')).toBeVisible();

  const contextBefore = await widthOf(page.locator("#chat-context"));
  const threadBefore = await widthOf(page.locator(".chat-main"));
  const contextHandleAfter = page.locator('[data-chat-resize-handle="context"]');
  await dragHandle(page, contextHandleAfter, -20);
  await expect
    .poll(async () => layoutWidth(page.locator("#chat-context")))
    .toBeGreaterThan(contextBefore + 10);
  const grownContext = await widthOf(page.locator("#chat-context"));
  expect(grownContext).toBeLessThanOrEqual(352.5);
  expectWithin(await attrNumber(contextHandleAfter, "aria-valuenow"), grownContext, 2);
  expect(await widthOf(page.locator(".chat-main"))).toBeLessThan(threadBefore - 10);

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect
    .poll(async () => Math.round(await layoutWidth(page.locator("#chat-sessions"))))
    .toBe(416);
  await expect
    .poll(async () => Math.round(await layoutWidth(page.locator("#chat-context"))))
    .toBe(Math.round(grownContext));
  await expect(page.locator('[data-chat-resize-handle="context"]')).toHaveAttribute(
    "aria-valuenow",
    String(Math.round(grownContext)),
  );

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("desktop chat rails collapse, restore focus, free the thread, and persist collapse", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await openChat(page, DESKTOP);

  const shell = page.locator("#chat-shell");
  const sessions = page.locator("#chat-sessions");
  const context = page.locator("#chat-context");
  const main = page.locator(".chat-main");
  const expandSessions = page.locator("[data-chat-sessions-expand]");

  await expect(shell).toHaveAttribute("data-chat-sessions-collapsed", "false");
  await expect(shell).toHaveAttribute("data-chat-context-collapsed", "false");
  await expect(expandSessions).toBeHidden();

  await page.locator("[data-chat-sessions-collapse]").click();
  await expect(shell).toHaveAttribute("data-chat-sessions-collapsed", "true");
  await expect(sessions).toHaveCount(1);
  await expect(sessions).toBeHidden();
  await expect(page.locator('[data-chat-resize-handle="sessions"]')).toBeHidden();
  await expect(expandSessions).toBeVisible();
  await expect(expandSessions).toBeFocused();

  await expandSessions.click();
  await expect(shell).toHaveAttribute("data-chat-sessions-collapsed", "false");
  await expect(sessions).toBeVisible();
  await expect(expandSessions).toBeHidden();
  await expect(page.locator("[data-chat-sessions-collapse]")).toBeFocused();
  await expect(page.locator("[data-chat-session-search]")).toBeVisible();

  await page.locator("[data-chat-context-collapse]").click();
  await expect(shell).toHaveAttribute("data-chat-context-collapsed", "true");
  await expect(context).toHaveCount(1);
  await expect(context).toBeHidden();
  await expect(page.locator('[data-chat-resize-handle="context"]')).toBeHidden();
  const expandContext = page.locator("[data-chat-context-expand]");
  await expect(expandContext).toBeVisible();
  await expect(expandContext).toBeFocused();

  await expandContext.click();
  await expect(shell).toHaveAttribute("data-chat-context-collapsed", "false");
  await expect(context).toBeVisible();
  await expect(expandContext).toHaveCount(0);
  await expect(page.locator("[data-chat-context-collapse]")).toBeFocused();

  const singleRailThread = await widthOf(main);
  const shellWidth = await widthOf(shell);
  await page.locator("[data-chat-sessions-collapse]").click();
  await expect(shell).toHaveAttribute("data-chat-sessions-collapsed", "true");
  await page.locator("[data-chat-context-collapse]").click();
  await expect(shell).toHaveAttribute("data-chat-context-collapsed", "true");
  await expect(sessions).toBeHidden();
  await expect(context).toBeHidden();
  await expect(page.locator('[data-chat-resize-handle="sessions"]')).toBeHidden();
  await expect(page.locator('[data-chat-resize-handle="context"]')).toBeHidden();

  const freedThread = await widthOf(main);
  expect(freedThread).toBeGreaterThan(singleRailThread + 500);
  expectWithin(freedThread, shellWidth, 2);

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-sessions-collapsed", "true");
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-context-collapsed", "true");
  await expect(page.locator("#chat-sessions")).toHaveCount(1);
  await expect(page.locator("#chat-sessions")).toBeHidden();
  await expect(page.locator("#chat-context")).toHaveCount(1);
  await expect(page.locator("#chat-context")).toBeHidden();
  await expect(page.locator("[data-chat-sessions-expand]")).toBeVisible();
  await expect(page.locator("[data-chat-context-expand]")).toBeVisible();

  await page.locator("[data-chat-sessions-expand]").click();
  await expect(page.locator("#chat-shell")).toHaveAttribute(
    "data-chat-sessions-collapsed",
    "false",
  );
  await expect(page.locator("#chat-sessions")).toBeVisible();
  await page.locator("[data-chat-context-expand]").click();
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-context-collapsed", "false");
  await expect(page.locator("#chat-context")).toBeVisible();

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("compact global sidebar renders initials and tooltips, then persists across reload", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await openChat(page, DESKTOP);

  const root = page.locator("html");
  const sidebar = page.locator(".sidebar");
  const collapse = page.locator("[data-sidebar-collapse]");
  const projectOne = page.locator(`.sidebar a[data-project-id="${PROJECT_ONE}"]`);
  const projectTwo = page.locator(`.sidebar a[data-project-id="${PROJECT_TWO}"]`);

  expect(await root.getAttribute("data-sidebar")).toBeNull();
  await expect(sidebar).toBeVisible();
  await expect(collapse).toBeVisible();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(collapse).toHaveAttribute("aria-label", "Collapse sidebar");
  await expect(collapse).toHaveAttribute("title", "Collapse sidebar");
  const expandedWidth = await widthOf(sidebar);
  expect(expandedWidth).toBeGreaterThan(200);
  await expect(projectOne.locator(".nav-item__initials")).toHaveCount(0);

  await collapse.click();
  await expect(root).toHaveAttribute("data-sidebar", "compact");
  await expect(collapse).toHaveAttribute("aria-expanded", "false");
  await expect(collapse).toHaveAttribute("aria-label", "Expand sidebar");
  await expect.poll(async () => layoutWidth(sidebar)).toBeLessThanOrEqual(70);
  const compactWidth = await widthOf(sidebar);
  expect(compactWidth).toBeGreaterThanOrEqual(56);
  expect(compactWidth).toBeLessThan(expandedWidth - 100);

  await expect(page.locator(".sidebar .nav-item__label").first()).toBeHidden();
  await expect(page.locator(".sidebar .nav-label").first()).toBeHidden();
  await expect(projectOne.locator(".nav-item__initials")).toBeVisible();
  await expect(projectOne.locator(".nav-item__initials")).toHaveText("EO");
  await expect(projectTwo.locator(".nav-item__initials")).toBeVisible();
  await expect(projectTwo.locator(".nav-item__initials")).toHaveText("ET");
  await expect(projectOne.locator(".nav-item__mark")).toBeVisible();
  await expect(projectOne).toHaveAttribute("aria-current", "page");

  const theme = page.locator("[data-theme-toggle]");
  const signOut = page.locator(".sidebar__foot form button");
  const handoffsLink = page.locator('.sidebar a[data-nav-id="handoffs"]');
  for (const item of [collapse, projectOne, handoffsLink, theme, signOut]) {
    expect(await item.getAttribute("title")).toBeNull();
  }

  const tooltip = page.locator("[data-sidebar-tooltip]");
  await projectOne.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveAttribute("id", "sidebar-compact-tooltip");
  await expect(tooltip).toHaveAttribute("role", "tooltip");
  await expect(tooltip).toHaveText("E2E Project One");
  await expect(projectOne).toHaveAttribute("aria-describedby", "sidebar-compact-tooltip");
  const itemBox = await boxOf(projectOne);
  const tooltipBox = await boxOf(tooltip);
  expect(tooltipBox.x).toBeGreaterThanOrEqual(itemBox.x + itemBox.width - 1);

  await page.mouse.move(900, 500);
  await expect(tooltip).toHaveCount(0);
  expect(await projectOne.getAttribute("aria-describedby")).toBeNull();

  const overviewLink = page.locator('.sidebar a[data-nav-id="overview"]');
  await overviewLink.focus();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText("Overview");
  await expect(overviewLink).toHaveAttribute("aria-describedby", "sidebar-compact-tooltip");

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("data-sidebar", "compact");
  await expect(page.locator("[data-sidebar-collapse]")).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => layoutWidth(page.locator(".sidebar"))).toBeLessThanOrEqual(70);
  const reloadedWidth = await widthOf(page.locator(".sidebar"));
  expect(reloadedWidth).toBeGreaterThanOrEqual(56);
  await expect(
    page.locator(`.sidebar a[data-project-id="${PROJECT_ONE}"] .nav-item__initials`),
  ).toHaveText("EO");

  const collapseAfterReload = page.locator("[data-sidebar-collapse]");
  await collapseAfterReload.click();
  expect(await page.locator("html").getAttribute("data-sidebar")).toBeNull();
  await expect.poll(async () => layoutWidth(page.locator(".sidebar"))).toBeGreaterThan(200);
  await expect(collapseAfterReload).toHaveAttribute("aria-expanded", "true");
  await expect(collapseAfterReload).toHaveAttribute("aria-label", "Collapse sidebar");
  await expect(collapseAfterReload).toHaveAttribute("title", "Collapse sidebar");
  await expect(page.locator(".sidebar .nav-item__label").first()).toBeVisible();

  await page.locator(`.sidebar a[data-project-id="${PROJECT_ONE}"]`).hover();
  await page.waitForTimeout(150);
  await expect(page.locator("[data-sidebar-tooltip]")).toHaveCount(0);

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("wide 1536 chat resizes sessions past 416 and clamps safely at 1440 and 1360", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await openChat(page, WIDE_DESKTOP);

  const sessions = page.locator("#chat-sessions");
  const handle = page.locator('[data-chat-resize-handle="sessions"]');
  await expect(handle).toBeVisible();
  await expect(handle).toHaveAttribute("aria-valuemax", "480");
  await expect.poll(async () => layoutWidth(sessions)).toBeGreaterThan(400);
  const wideDefault = await widthOf(sessions);
  expectWithin(wideDefault, 408);
  await expect(handle).toHaveAttribute("aria-valuenow", "408");

  await dragHandle(page, handle, 40);
  await expect.poll(async () => layoutWidth(sessions)).toBeGreaterThan(420);
  const wideGrown = await widthOf(sessions);
  expect(wideGrown).toBeGreaterThan(416);
  expect(wideGrown).toBeLessThanOrEqual(480.5);
  const wideNow = await attrNumber(handle, "aria-valuenow");
  expect(wideNow).toBeGreaterThan(416);
  expect(wideNow).toBeLessThanOrEqual(480);
  expectWithin(wideNow, wideGrown, 2);

  await page.setViewportSize(DESKTOP);
  await expect(handle).toHaveAttribute("aria-valuemax", "416");
  await expect.poll(async () => Math.round(await attrNumber(handle, "aria-valuenow"))).toBe(416);
  await expect.poll(async () => Math.round(await layoutWidth(sessions))).toBe(416);
  const clamped1440 = await widthOf(sessions);
  expect(clamped1440).toBeLessThanOrEqual(416.5);
  expect(clamped1440).toBeGreaterThan(410);
  expect(await widthOf(page.locator(".chat-main"))).toBeGreaterThanOrEqual(350);

  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(handle).toHaveAttribute("aria-valuemax", "416");
  await expect(handle).toHaveAttribute("aria-valuenow", "416");
  await expect.poll(async () => Math.round(await layoutWidth(sessions))).toBe(416);
  const clamped1360 = await widthOf(sessions);
  expect(clamped1360).toBeLessThanOrEqual(416.5);
  expect(clamped1360).toBeGreaterThan(410);
  expect(await widthOf(page.locator(".chat-main"))).toBeGreaterThanOrEqual(350);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("narrow 1280 chat keeps the context drawer and hides desktop rail controls", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await openChat(page, { width: 1280, height: 720 });

  const shell = page.locator("#chat-shell");
  await expect(page.locator("#chat-sessions")).toBeVisible();
  await expect(page.locator("#chat-context")).toBeHidden();
  const contextToggle = page.locator("[data-chat-context-toggle]");
  await expect(contextToggle).toBeVisible();
  await expect(contextToggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".chat-sessions-toggle")).toBeHidden();

  await contextToggle.click();
  await expect(shell).toHaveAttribute("data-chat-context", "open");
  await expect(page.locator("#chat-context")).toBeVisible();
  await page.locator("[data-chat-context-close]").click();
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await expect(page.locator("#chat-context")).toBeHidden();

  for (const selector of [
    '[data-chat-resize-handle="sessions"]',
    '[data-chat-resize-handle="context"]',
    "[data-chat-sessions-collapse]",
    "[data-chat-context-collapse]",
    "[data-chat-sessions-expand]",
  ]) {
    const control = page.locator(selector);
    await expect(control).toHaveCount(1);
    await expect(control).toBeHidden();
    expect(await control.evaluate((node) => getComputedStyle(node as HTMLElement).display)).toBe(
      "none",
    );
  }
  await expect(page.locator("[data-chat-context-expand]")).toHaveCount(0);

  const intercepted = await page.evaluate(() => {
    const shellNode = document.getElementById("chat-shell");
    const sessionsNode = document.getElementById("chat-sessions");
    if (shellNode === null || sessionsNode === null) return true;
    const shellRect = shellNode.getBoundingClientRect();
    const railRect = sessionsNode.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 1, railRect.right + 4);
    const y = shellRect.top + shellRect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return hit?.closest("[data-chat-resize-handle]") !== null;
  });
  expect(intercepted).toBe(false);

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("mobile and tablet widths hide desktop rail controls and keep the original mobile controls", async ({
  page,
}) => {
  test.slow();
  const errors = collectPageErrors(page);
  await openChat(page, { width: 390, height: 900 });

  const chatDesktopSelectors = [
    "[data-chat-sessions-collapse]",
    "[data-chat-context-collapse]",
    "[data-chat-sessions-expand]",
    "[data-chat-context-expand]",
    "[data-chat-resize-handle]",
  ] as const;

  async function expectChatDesktopControlsHidden(): Promise<void> {
    for (const selector of chatDesktopSelectors) {
      const controls = page.locator(selector);
      const count = await controls.count();
      for (let index = 0; index < count; index += 1) {
        await expect(controls.nth(index), selector).toBeHidden();
        expect(
          await controls
            .nth(index)
            .evaluate((node) => getComputedStyle(node as HTMLElement).display),
          `${selector} display on mobile/tablet`,
        ).toBe("none");
      }
    }
  }

  await expect(page.locator("[data-chat-context-toggle]")).toBeVisible();
  await expect(page.locator(".chat-sessions-toggle")).toBeVisible();
  await expectChatDesktopControlsHidden();
  await expect(page.locator("[data-sidebar-collapse]")).toBeHidden();

  await page.locator(".chat-sessions-toggle").click();
  await expect(page.locator("#chat-sessions")).toBeVisible();
  await expect(page.locator(".chat-sessions-close")).toBeVisible();
  await expect(page.locator("[data-chat-sessions-collapse]")).toBeHidden();
  await page.locator(".chat-sessions-close").click();
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-sessions", "closed");

  await page.locator("[data-chat-context-toggle]").click();
  await expect(page.locator("#chat-context")).toBeVisible();
  await expect(page.locator("[data-chat-context-close]")).toBeVisible();
  await expect(page.locator("[data-chat-context-collapse]")).toBeHidden();
  await page.locator("[data-chat-context-close]").click();

  await page.locator("[data-nav-toggle]").click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".sidebar__close")).toBeVisible();
  await expect(page.locator("[data-sidebar-collapse]")).toBeHidden();
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    localStorage.setItem(
      "hanse:ui:chat-rails",
      JSON.stringify({ sessionsCollapsed: true, contextCollapsed: true }),
    );
    localStorage.setItem("hanse:ui:sidebar-compact", "1");
  });
  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-sessions-collapsed", "true");
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-context-collapsed", "true");
  await expect(page.locator("[data-chat-context-expand]")).toHaveCount(1);
  await expectChatDesktopControlsHidden();
  await expect(page.locator("[data-sidebar-collapse]")).toBeHidden();

  await page.locator("[data-nav-toggle]").click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".sidebar__close")).toBeVisible();
  await expect(page.locator("[data-sidebar-collapse]")).toBeHidden();
  const mobileSidebarWidth = await widthOf(page.locator(".sidebar"));
  expect(mobileSidebarWidth).toBeGreaterThan(200);
  await expect(page.locator(".sidebar .nav-item__label").first()).toBeVisible();
  await page.keyboard.press("Escape");

  for (const width of [768, 1024, 1359]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.locator("#chat-shell")).toHaveCount(1);
    await expectChatDesktopControlsHidden();
    await expect(page.locator("[data-chat-context-toggle]")).toBeVisible();
  }

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});
