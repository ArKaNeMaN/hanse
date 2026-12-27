import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  collectPageErrors,
  expectNoPageErrors,
  PROJECT_ONE,
  settle,
  signIn,
} from "./support/helpers.js";

const CHAT_PATH = `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ealpha`;
const RENDER_PATH = `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2erender`;
const SCROLL_PATH = `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2escroll`;

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

async function chatMetaPoint(page: Page): Promise<{ x: number; y: number }> {
  const box = await boxOf(page.locator(".chat-thread__meta"));
  return {
    x: Math.max(80, Math.min(300, box.x + box.width / 2)),
    y: box.y + box.height / 2,
  };
}

async function touchSwipe(
  page: Page,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const point = (x: number, y: number) => ({ x, y, id: 1 });
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point(fromX, fromY)],
    });
    await page.waitForTimeout(12);
    const steps = 10;
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [point(fromX + (toX - fromX) * ratio, fromY + (toY - fromY) * ratio)],
      });
      await page.waitForTimeout(8);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(60);
  } finally {
    await cdp.detach();
  }
}

async function boxOf(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected a visible bounding box");
  }
  return box;
}

test("touch swipes navigate chat drawers and the global sidebar at 390px", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  const shell = page.locator("#chat-shell");
  const nav = page.locator("#shell");
  await expect(shell).toHaveCount(1);
  await expect(page.locator('#chat-scroll [data-message-id="msg_e2e_user"]')).toBeVisible();
  const meta = await chatMetaPoint(page);

  await touchSwipe(page, meta.x, meta.y, meta.x - 80, meta.y);
  await expect(shell).toHaveAttribute("data-chat-context", "open");

  const contextHead = page.locator("[data-chat-context-rail] .chat-pane-head");
  const contextBox = await boxOf(contextHead);
  const contextY = contextBox.y + contextBox.height / 2;
  await touchSwipe(page, 240, contextY, 320, contextY);
  await expect(shell).toHaveAttribute("data-chat-context", "closed");

  await touchSwipe(page, meta.x, meta.y, meta.x + 80, meta.y);
  await expect(shell).toHaveAttribute("data-chat-sessions", "open");
  await expect(page.locator("[data-chat-scrim]")).toBeVisible();

  await touchSwipe(page, 360, 400, 300, 400);
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");

  await touchSwipe(page, meta.x, meta.y, meta.x + 80, meta.y);
  await expect(shell).toHaveAttribute("data-chat-sessions", "open");
  await touchSwipe(page, 300, 400, 360, 400);
  await expect(nav).toHaveAttribute("data-nav", "open");
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(shell).toHaveAttribute("data-chat-context", "closed");

  await touchSwipe(page, 150, 300, 70, 300);
  await expect(nav).toHaveAttribute("data-nav", "closed");
  await page.waitForTimeout(200);
  expectNoPageErrors(errors);
});

test("a horizontal diff scroller scrolls natively without opening chat drawers", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, RENDER_PATH);
  const shell = page.locator("#chat-shell");
  const nav = page.locator("#shell");
  await expect(shell).toHaveCount(1);
  await expect(page.locator("#chat-scroll table")).toBeVisible({ timeout: 15_000 });

  const group = page.locator("#chat-scroll .chat-work-group").first();
  await expect(group).toBeVisible({ timeout: 15_000 });
  await group.locator("summary").first().click();
  const editTool = page.locator('[data-part-id="prt_e2e_render_edit"]');
  await expect(editTool).toBeVisible({ timeout: 15_000 });
  await editTool.locator("summary").click();
  const scroller = editTool.locator(".tool-diff__scroll");
  await expect(scroller).toBeVisible({ timeout: 15_000 });
  const metrics = await scroller.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    scrollLeft: node.scrollLeft,
  }));
  expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth + 1);
  expect(metrics.scrollLeft).toBe(0);

  await scroller.scrollIntoViewIfNeeded();
  const box = await boxOf(scroller);
  const startX = Math.min(330, box.x + box.width * 0.75);
  const startY = box.y + Math.min(80, box.height / 2);
  await touchSwipe(page, startX, startY, startX - 90, startY);

  await expect
    .poll(() => scroller.evaluate((node) => node.scrollLeft), { timeout: 5_000 })
    .toBeGreaterThan(0);
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await expect(nav).toHaveAttribute("data-nav", "closed");
  await page.waitForTimeout(200);
  expectNoPageErrors(errors);
});

test("a vertical thread swipe scrolls natively without opening chat drawers", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, SCROLL_PATH);
  const shell = page.locator("#chat-shell");
  const nav = page.locator("#shell");
  await expect(shell).toHaveCount(1);
  const scroller = page.locator("#chat-scroll");
  await expect(scroller.locator("[data-message-id]").first()).toBeVisible({ timeout: 15_000 });
  const before = await scroller.evaluate((node) => {
    const max = Math.max(0, node.scrollHeight - node.clientHeight);
    node.scrollTop = Math.min(400, max);
    node.dispatchEvent(new Event("scroll"));
    return node.scrollTop;
  });
  expect(before).toBeGreaterThan(20);
  await page.waitForTimeout(150);

  await touchSwipe(page, 195, 520, 195, 320);
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollTop), { timeout: 5_000 })
    .toBeGreaterThan(before);
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await expect(nav).toHaveAttribute("data-nav", "closed");
  await page.waitForTimeout(200);
  expectNoPageErrors(errors);
});

test("a drag over a project link does not navigate, and non-chat swipes open/close global", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, "/projects");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  const nav = page.locator("#shell");
  const link = page.getByRole("link", { name: "E2E Project One", exact: true });
  await link.scrollIntoViewIfNeeded();
  const linkBox = await boxOf(link);
  const startX = Math.max(40, Math.min(300, linkBox.x + Math.min(40, linkBox.width / 2)));
  const startY = linkBox.y + linkBox.height / 2;
  await touchSwipe(page, startX, startY, Math.min(370, startX + 80), startY);
  await expect(page).toHaveURL(/\/projects$/);
  await expect(nav).toHaveAttribute("data-nav", "open");

  await touchSwipe(page, 150, 300, 70, 300);
  await expect(nav).toHaveAttribute("data-nav", "closed");

  const headingBox = await boxOf(page.getByRole("heading", { name: "Projects", exact: true }));
  const headingX = Math.max(60, Math.min(300, headingBox.x + headingBox.width / 2));
  const headingY = headingBox.y + headingBox.height / 2;
  await touchSwipe(page, headingX, headingY, Math.max(30, headingX - 80), headingY);
  await expect(nav).toHaveAttribute("data-nav", "closed");
  await expect(page).toHaveURL(/\/projects$/);
  await page.waitForTimeout(200);
  expectNoPageErrors(errors);
});

test("swipes starting on the composer or command palette are ignored", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  const shell = page.locator("#chat-shell");
  const nav = page.locator("#shell");
  const input = page.locator("[data-chat-composer-input]");
  await expect(shell).toHaveCount(1);
  await expect(input).toBeEnabled();
  const inputBox = await boxOf(input);
  const inputX = Math.max(40, Math.min(280, inputBox.x + inputBox.width / 2));
  const inputY = inputBox.y + inputBox.height / 2;
  await touchSwipe(page, inputX, inputY, Math.min(360, inputX + 80), inputY);
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await expect(nav).toHaveAttribute("data-nav", "closed");

  await input.fill("/e2e");
  const palette = page.locator("[data-command-palette]");
  await expect(palette).toBeVisible();
  const row = palette.locator("[data-command-name]").first();
  const rowBox = await boxOf(row);
  const rowX = Math.max(40, Math.min(300, rowBox.x + rowBox.width / 2));
  const rowY = rowBox.y + rowBox.height / 2;
  await touchSwipe(page, rowX, rowY, Math.max(30, rowX - 80), rowY);
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await expect(nav).toHaveAttribute("data-nav", "closed");
  await expect(palette).toBeVisible();
  await input.fill("");
  await expect(palette).not.toBeVisible();
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("768-1023 chat opens global directly then left swipes manage context", async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 800, height: 900 });
  await signIn(page, CHAT_PATH);
  const shell = page.locator("#chat-shell");
  const nav = page.locator("#shell");
  await expect(shell).toHaveCount(1);
  await expect(page.locator("[data-chat-sessions-rail]")).toBeVisible();
  const meta = await chatMetaPoint(page);

  await touchSwipe(page, meta.x, meta.y, meta.x + 80, meta.y);
  await expect(nav).toHaveAttribute("data-nav", "open");
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");

  await touchSwipe(page, 150, 300, 70, 300);
  await expect(nav).toHaveAttribute("data-nav", "closed");

  await touchSwipe(page, meta.x, meta.y, meta.x - 80, meta.y);
  await expect(shell).toHaveAttribute("data-chat-context", "open");

  const contextHead = page.locator("[data-chat-context-rail] .chat-pane-head");
  const contextBox = await boxOf(contextHead);
  const contextY = contextBox.y + contextBox.height / 2;
  await touchSwipe(page, 600, contextY, 680, contextY);
  await expect(shell).toHaveAttribute("data-chat-context", "closed");
  await page.waitForTimeout(200);
  expectNoPageErrors(errors);
});

test("login ignores swipes and touch-action is scoped below 1360px", async ({ page }) => {
  await page.goto("/login?next=%2Fprojects");
  await expect(page.getByRole("heading", { name: "Operator sign-in" })).toBeVisible();
  await settle(page);
  const heading = page.getByRole("heading", { name: "Operator sign-in" });
  const box = await boxOf(heading);
  const x = Math.max(60, Math.min(300, box.x + box.width / 2));
  const y = box.y + box.height / 2;
  await touchSwipe(page, x, y, Math.min(370, x + 80), y);
  await touchSwipe(page, x, y, Math.max(20, x - 80), y);
  await expect(page).toHaveURL(/\/login\?next=%2Fprojects$/);
  await expect(page.locator('#shell[data-nav="open"]')).toHaveCount(0);

  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).touchAction))
    .toBe("pan-y pinch-zoom");
  await page.setViewportSize({ width: 1359, height: 844 });
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).touchAction))
    .toBe("pan-y pinch-zoom");
  await page.setViewportSize({ width: 1360, height: 844 });
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).touchAction))
    .toBe("auto");
});
