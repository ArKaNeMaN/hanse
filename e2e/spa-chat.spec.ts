import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  chooseTargetValue,
  collectPageErrors,
  E2E_TOKEN,
  expectNoPageErrors,
  PROJECT_ONE,
  resetUpstreamStatuses,
  signIn,
  targetLabel,
  upstreamInfo,
} from "./support/helpers.js";

const CHAT_PATH = `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ealpha`;

test.beforeEach(async () => {
  await resetUpstreamStatuses();
});

function isSpa(): boolean {
  return test.info().project.name === "spa";
}

async function control(page: Page, body: Record<string, unknown>): Promise<void> {
  const port = Number(new URL(page.url()).port);
  const response = await fetch(`${upstreamInfo(port).url}/__control`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok).toBe(true);
}

async function upstreamStreamCount(page: Page): Promise<number> {
  const port = Number(new URL(page.url()).port);
  const state = (await fetch(`${upstreamInfo(port).url}/__state`).then((response) =>
    response.json(),
  )) as { requests: string[] };
  return state.requests.filter((request) => request.startsWith("GET /event")).length;
}

async function waitForUpstreamStream(page: Page, previous: number): Promise<void> {
  await expect
    .poll(async () => upstreamStreamCount(page), { timeout: 15_000 })
    .toBeGreaterThan(previous);
}

async function eventSourceStats(page: Page): Promise<{ created: number; active: number }> {
  return page.evaluate(() => {
    const stats = (
      window as unknown as { __chatEventSourceStats?: { created: number; active: number } }
    ).__chatEventSourceStats;
    return stats ?? { created: 0, active: 0 };
  });
}

async function installEventSourceCounter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Original = window.EventSource;
    let created = 0;
    let active = 0;
    class CountingEventSource extends Original {
      private counted = true;
      constructor(url: string | URL, config?: EventSourceInit) {
        super(url, config);
        created += 1;
        active += 1;
      }
      override close(): void {
        if (this.counted) {
          this.counted = false;
          active -= 1;
        }
        super.close();
      }
    }
    Object.defineProperty(window, "EventSource", {
      value: CountingEventSource,
      configurable: true,
    });
    Object.defineProperty(window, "__chatEventSourceStats", {
      value: {
        get created() {
          return created;
        },
        get active() {
          return active;
        },
      },
      configurable: true,
    });
  });
}

test("the server document has no chrome seed and the client mounts the chat topbar with zeroed counters", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);

  const html = await (
    await page.request.get(CHAT_PATH, { headers: { accept: "text/html" } })
  ).text();
  // The SPA document is a static shell: chrome and topbar controls are client-rendered.
  expect(html).not.toContain('id="chat-input-needed"');
  expect(html).not.toContain('id="chat-policy-chip"');
  expect(html).not.toContain("data-chat-context-toggle");
  expect(html).not.toContain("sidebarNav");
  expect(html).toContain('id="sidebar"');
  expect(html).toContain('id="breadcrumb-host"');
  expect(html).toContain('class="topbar__actions"');
  expect(html).toContain("page__body--chat");
  expect(html).not.toContain("/assets/app.js");

  const boot = JSON.parse((await page.locator("#hanse-boot").textContent()) ?? "{}") as Record<
    string,
    unknown
  >;
  expect(boot).toMatchObject({ route: { id: "chat" } });
  expect(boot).not.toHaveProperty("initialSession");
  expect(JSON.stringify(boot)).not.toContain("session=");

  // After Vue mounts, the chat topbar set is present without the queue or IDE buttons.
  await expect(page.locator("#sidebar-nav")).toHaveAttribute("data-nav-id", "none");
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-input-needed")).toHaveCount(0);
  await expect(page.locator(".topbar__actions a")).toHaveCount(0);
  await expect(page.locator("#chat-policy-chip")).toHaveCount(1);
  await expect(page.locator("#chat-policy-chip")).toBeVisible();
  await expect(page.locator("[data-chat-context-toggle]")).toBeVisible();
  await expect(page.locator("[data-chat-composer-input]")).toBeEnabled();
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("deep link, refresh, and back/forward keep one chat host and the requested session", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page).toHaveURL(/session=ses_e2ealpha/);

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-scroll")).toHaveCount(1);
  await expect(page).toHaveURL(/session=ses_e2ealpha/);

  await page.goto(`/projects/${PROJECT_ONE}/apps/alpha`);
  await page.getByRole("link", { name: "Open chat" }).first().click();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "alpha", exact: true })).toBeVisible();
  await page.goForward();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-scroll")).toHaveCount(1);
  await expect(page.locator('[data-message-id="msg_e2e_user"]')).toHaveCount(1);
  await expect(page.locator('[data-message-id="msg_e2e_assistant"]')).toHaveCount(1);
  const user = page.locator('[data-message-id="msg_e2e_user"]');
  const assistant = page.locator('[data-message-id="msg_e2e_assistant"]');
  await expect(user.locator("[data-message-role]")).toHaveText("operator");
  await expect(user.locator("[data-message-time]")).toHaveText(/\d{1,2}:\d{2}/);
  await expect(assistant.locator("[data-message-role]")).toHaveText("alpha");
  await expect(assistant.locator("[data-message-time]")).toHaveText(/\d{1,2}:\d{2}/);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("unknown application chat returns the shell-only 404", async ({ page }) => {
  const noApp = await page.goto(`/login?next=${encodeURIComponent("/chat")}`);
  expect(noApp?.status()).toBeLessThan(500);
  await page.getByLabel("Operator token (required)").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === "/chat");

  const response = await page.goto(`/chat?app=missing&project=${PROJECT_ONE}`);
  expect(response?.status()).toBe(404);
  await expect(page.locator("#hanse-boot")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.locator("#chat-shell")).toHaveCount(0);
});

test("SPA chat exposes session navigation and an enabled composer without automatic writes", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const messageWrites: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/messages|\/abort|\/pending|\/attachments|\/question|\/permission/.test(request.url())
    ) {
      messageWrites.push(`${request.method()} ${request.url()}`);
    }
  });
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await expect(page.locator("[data-chat-session-search]")).toHaveCount(1);
  await expect(page.locator("[data-chat-new-session]")).toHaveCount(1);
  await expect(page.locator("[data-session-delete]").first()).toBeAttached();
  await expect(page.locator("[data-chat-composer-input]")).toBeEnabled();
  await expect(page.locator("[data-chat-send]")).toBeDisabled();
  await expect(page.locator("[data-chat-abort]")).toHaveCount(0);
  await expect(page.locator("[data-chat-queue]")).toHaveCount(0);
  expect(messageWrites, messageWrites.join("\n")).toEqual([]);
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA session tree supports search, disclosure, new, and subtree delete", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  const search = page.locator("[data-chat-session-search]");
  await search.fill("grandchild");
  await expect(page.locator('.session-node[data-session-id="ses_e2ealpha"]')).toBeVisible();
  await expect(page.locator('.session-node[data-session-id="ses_e2echild"]')).toBeVisible();
  await expect(page.locator('.session-node[data-session-id="ses_e2egrandchild"]')).toBeVisible();
  await expect(
    page.locator('.session-node[data-session-id="ses_e2ealpha"] .session-chevron').first(),
  ).toHaveAttribute("aria-expanded", "true");
  await search.fill("");
  await expect(page.locator('.session-node[data-session-id="ses_e2echild"]')).toBeHidden();
  await page
    .locator('.session-node[data-session-id="ses_e2ealpha"] .session-chevron')
    .first()
    .click();
  await expect(page.locator('.session-node[data-session-id="ses_e2echild"]')).toBeVisible();
  await page
    .locator('.session-node[data-session-id="ses_e2echild"] .session-chevron')
    .first()
    .click();
  await expect(page.locator('.session-node[data-session-id="ses_e2egrandchild"]')).toBeVisible();

  await page.locator("[data-chat-new-session]").click();
  await expect(page).toHaveURL(/session=ses_e2ecreated\d+/);
  const created = new URL(page.url()).searchParams.get("session") ?? "";
  expect(created).toMatch(/^ses_e2ecreated\d+$/);
  await expect(page.locator(`button.session-item[data-session-id="${created}"]`)).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(`[data-session-delete="${created}"]`).click();
  await expect(page.locator(`.session-node[data-session-id="${created}"]`)).toHaveCount(0);
  await expect(page).toHaveURL(/session=ses_e2ealpha/);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA history pages on scroll-top, keeps an anchor, and offers new messages", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const previousStreams = await upstreamStreamCount(page).catch(() => 0);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ehistory`);
  await expect(page.locator("#chat-scroll [data-message-id]")).toHaveCount(30);
  await waitForUpstreamStream(page, previousStreams);

  const scroll = page.locator("#chat-scroll");
  await scroll.evaluate((node) => {
    node.scrollTop = 0;
    node.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator("#chat-scroll [data-message-id]")).toHaveCount(35);
  await expect(page.locator("[data-chat-history-start]")).toBeVisible();
  const anchorTop = await scroll.evaluate((node) => node.scrollTop);
  expect(anchorTop).toBeGreaterThan(0);
  const ids = await page
    .locator("#chat-scroll [data-message-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-message-id")));
  expect(new Set(ids).size).toBe(ids.length);

  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: "ses_e2ehistory",
        messageID: "msg_e2e_history_live",
        part: {
          id: "prt_e2e_history_live",
          sessionID: "ses_e2ehistory",
          messageID: "msg_e2e_history_live",
          type: "text",
          text: "Synthetic history live message.",
        },
      },
    },
  });
  await expect(page.locator("[data-chat-new-messages]")).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-chat-new-messages]").click();
  await expect(page.getByText("Synthetic history live message.")).toBeVisible();
  await expect(page.locator("[data-chat-new-messages]")).toHaveCount(0);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA keeps the newest rows visible while the composer grows at the bottom", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ehistory`);
  await expect(page.locator("#chat-scroll [data-message-id]")).toHaveCount(30);
  const scroll = page.locator("#chat-scroll");
  const input = composerInput(page);
  const distanceFromBottom = () =>
    scroll.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);

  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);

  for (const lines of [4, 10]) {
    const draft = Array.from({ length: lines }, (_, index) => `line ${index}`).join("\n");
    await input.fill(draft);
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  }
  await input.fill("short again");
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  // The fixture server keeps drafts across tests; clear the history draft for the next test.
  await input.fill("");
  await page.waitForTimeout(600);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA session switching keeps one stream and no duplicate messages", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await installEventSourceCounter(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator('[data-message-id="msg_e2e_user"]')).toHaveCount(1);

  await page.locator('.session-item[data-session-id="ses_e2ehistory"]').click();
  await expect(page).toHaveURL(/session=ses_e2ehistory/);
  await expect(page.locator("#chat-scroll [data-message-id]")).toHaveCount(30);
  await expect.poll(async () => (await eventSourceStats(page)).active).toBe(2);

  await page.locator('.session-item[data-session-id="ses_e2ealpha"]').click();
  await expect(page).toHaveURL(/session=ses_e2ealpha/);
  await expect(page.locator('[data-message-id="msg_e2e_user"]')).toHaveCount(1);
  await expect(page.locator('[data-message-id="msg_e2e_assistant"]')).toHaveCount(1);
  const user = page.locator('[data-message-id="msg_e2e_user"]');
  const assistant = page.locator('[data-message-id="msg_e2e_assistant"]');
  await expect(user.locator("[data-message-role]")).toHaveText("operator");
  await expect(user.locator("[data-message-time]")).toHaveText(/\d{1,2}:\d{2}/);
  await expect(assistant.locator("[data-message-role]")).toHaveText("alpha");
  await expect(assistant.locator("[data-message-time]")).toHaveText(/\d{1,2}:\d{2}/);
  const ids = await page
    .locator("#chat-scroll [data-message-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-message-id")));
  expect(new Set(ids).size).toBe(ids.length);
  await expect.poll(async () => (await eventSourceStats(page)).active).toBe(2);
  await expect.poll(async () => (await eventSourceStats(page)).created).toBe(2);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

async function newComposerSession(page: Page): Promise<string> {
  await page.locator("[data-chat-new-session]").click();
  await expect(page).toHaveURL(/session=ses_e2ecreated\d+/);
  const id = new URL(page.url()).searchParams.get("session") ?? "";
  expect(id).toMatch(/^ses_e2ecreated\d+$/);
  return id;
}

function composerInput(page: Page) {
  return page.locator("[data-chat-composer-input]");
}

async function messageIDs(page: Page): Promise<string[]> {
  return page
    .locator("#chat-scroll [data-message-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-message-id") ?? ""));
}

test("SPA composer saves, restores, and deletes-if-empty a workspace draft", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  const session = await newComposerSession(page);
  const input = composerInput(page);

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes(`/sessions/${session}/draft`),
  );
  await input.fill("E2E draft saved");
  await saved;

  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(composerInput(page)).toHaveValue("E2E draft saved");

  await page.locator('.session-item[data-session-id="ses_e2ehistory"]').click();
  await expect(page).toHaveURL(/session=ses_e2ehistory/);
  await expect(composerInput(page)).toHaveValue("");
  await page.locator(`.session-item[data-session-id="${session}"]`).click();
  await expect(page).toHaveURL(new RegExp(`session=${session}`));
  await expect(composerInput(page)).toHaveValue("E2E draft saved");

  const cleared = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes(`/sessions/${session}/draft`),
  );
  await composerInput(page).fill("");
  await cleared;
  await expect(page.locator(`.session-item[data-session-id="${session}"]`)).toHaveCount(0, {
    timeout: 15_000,
  });
  await expect(page).not.toHaveURL(new RegExp(`session=${session}`));
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA send shows one optimistic row, streams a reply, and keeps one EventSource", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await installEventSourceCounter(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  const session = await newComposerSession(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/messages")) {
      writes.push(request.url());
    }
  });

  await composerInput(page).fill("E2E outbound message");
  await composerInput(page).press("Enter");
  await expect(page.getByText("E2E outbound message").first()).toBeVisible();
  await expect(page.locator('#chat-scroll [data-message-id^="local_"]')).toHaveCount(0, {
    timeout: 15_000,
  });
  await expect.poll(() => writes.length).toBe(1);
  await expect(composerInput(page)).toHaveValue("");
  await expect(composerInput(page)).toBeFocused();
  const ids = await messageIDs(page);
  expect(new Set(ids).size).toBe(ids.length);

  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: session,
        messageID: "msg_e2e_stream_reply",
        part: {
          id: "prt_e2e_stream_reply",
          sessionID: session,
          messageID: "msg_e2e_stream_reply",
          type: "text",
          text: "Streamed E2E reply.",
        },
      },
    },
  });
  await expect(page.getByText("Streamed E2E reply.")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await eventSourceStats(page)).active).toBe(2);
  await expect.poll(async () => (await eventSourceStats(page)).created).toBe(2);
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA falls back to blocking delivery when the async prompt route is unavailable", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await newComposerSession(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/messages")) {
      writes.push(request.url());
    }
  });
  await page.route(/\/messages\?.*async=1/, (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: "async prompt route unavailable",
        code: "async_unavailable",
        outcome: "not_sent",
      }),
    }),
  );

  await composerInput(page).fill("Blocking delivery");
  await composerInput(page).press("Enter");
  await expect(page.getByText("Blocking delivery").first()).toBeVisible();
  await expect.poll(() => writes.filter((url) => url.includes("async=0")).length).toBe(1);
  await expect(page.locator('#chat-scroll [data-message-id^="local_"]')).toHaveCount(0, {
    timeout: 15_000,
  });
  await page.waitForTimeout(400);
  expect(errors.filter((error) => !error.includes("502"))).toEqual([]);
});

test("SPA unknown delivery exposes Check again and Remove", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await newComposerSession(page);
  await page.route(/\/messages\?/, (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: "upstream unavailable",
        code: "agent_unavailable",
        outcome: "unknown",
        messageID: "msg_e2e_unknown",
      }),
    });
  });

  await composerInput(page).fill("Unknown delivery");
  await composerInput(page).press("Enter");
  await expect(page.locator('[data-message-id="msg_e2e_unknown"]')).toContainText(
    "Unknown delivery",
  );
  await expect(page.locator("[data-chat-send-recovery]")).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-chat-send-check]").click();
  await expect(page.locator("[data-chat-send-recovery]")).toBeVisible();
  await page.locator("[data-chat-send-remove]").click();
  await expect(page.locator('[data-message-id="msg_e2e_unknown"]')).toHaveCount(0);
  await expect(page.locator("[data-chat-send-recovery]")).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(errors.filter((error) => !error.includes("502"))).toEqual([]);
});

test("SPA turn-status count opens the queue modal, then Stop settles idle", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await newComposerSession(page);
  await control(page, {
    event: {
      type: "session.status",
      properties: {
        sessionID: new URL(page.url()).searchParams.get("session"),
        status: { type: "busy" },
      },
    },
  });

  await composerInput(page).fill("Queued first");
  await composerInput(page).press("Enter");
  await expect(page.getByText("Queued first").first()).toBeVisible();
  await composerInput(page).fill("Queued second");
  await composerInput(page).press("Enter");
  const generating = page.locator("[data-chat-generating]");
  await expect(generating).toBeVisible();
  const queueOpen = generating.locator("[data-chat-queue-open]");
  await expect(queueOpen).toBeVisible();
  await expect(queueOpen).toContainText("queued");

  await queueOpen.click();
  const dialog = page.locator("[data-chat-queue-dialog][open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-queue-id]")).toHaveCount(2);
  await expect(dialog.locator('[data-active="true"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-chat-queue-dialog]")).not.toHaveAttribute("open");
  await expect(queueOpen).toBeFocused();

  await page.locator("[data-chat-abort]").click();
  await control(page, {
    event: {
      type: "session.status",
      properties: {
        sessionID: new URL(page.url()).searchParams.get("session"),
        status: { type: "idle" },
      },
    },
  });
  await expect(page.locator("[data-chat-abort]")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-chat-send]")).toBeVisible();
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA Stop after a rapid send keeps one accepted row and settles idle", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await newComposerSession(page);
  await control(page, {
    event: {
      type: "session.status",
      properties: {
        sessionID: new URL(page.url()).searchParams.get("session"),
        status: { type: "busy" },
      },
    },
  });

  await composerInput(page).fill("Rapid draft");
  await composerInput(page).press("Enter");
  await expect(page.getByText("Rapid draft").first()).toBeVisible();
  await expect(page.locator('#chat-scroll [data-message-id^="local_"]')).toHaveCount(0, {
    timeout: 15_000,
  });
  await page.locator("[data-chat-abort]").click();
  await control(page, {
    event: {
      type: "session.status",
      properties: {
        sessionID: new URL(page.url()).searchParams.get("session"),
        status: { type: "idle" },
      },
    },
  });
  await expect(page.locator("[data-chat-abort]")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-chat-send]")).toBeVisible();
  await expect(page.locator('#chat-scroll [data-message-id^="local_"]')).toHaveCount(0);
  await expect(page.locator("[data-chat-send-error]")).toHaveCount(0);
  const ids = await messageIDs(page);
  expect(new Set(ids).size).toBe(ids.length);
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA does not load the Mermaid frame without a diagram", async ({ page }) => {
  const frameRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("mermaid-frame.html")) frameRequests.push(request.url());
  });
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(frameRequests).toEqual([]);
});

test("SPA redirects to login with next when auth expires mid-send", async ({ page }) => {
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await newComposerSession(page);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await composerInput(page).fill("Auth expiry send");
  await page.context().clearCookies();
  await composerInput(page).press("Enter");
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 15_000 });
  expect(decodeURIComponent(new URL(page.url()).searchParams.get("next") ?? "")).toContain("/chat");
});

test("SPA feed renders markdown tables, reasoning, tools, bash, OMO, handoff, notices, and unknown parts", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const canaryResponses: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("mermaid-canary.invalid")) canaryResponses.push(response.url());
  });
  await installWorkerCounter(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2erender`);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  const scroll = page.locator("#chat-scroll");
  await expect(scroll.locator("table")).toHaveCount(1);
  await expect(scroll.locator("table")).toContainText("alpha");

  await expect(scroll.locator("img[data-mermaid-image]").first()).toBeVisible({ timeout: 30_000 });
  expect(canaryResponses).toEqual([]);
  const frame = page.locator('iframe[title="Mermaid renderer"]');
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  expect(
    await page.evaluate(
      () =>
        document.querySelector<HTMLIFrameElement>('iframe[title="Mermaid renderer"]')
          ?.contentDocument === null,
    ),
  ).toBe(true);
  const frameCache = await page.evaluate(async () =>
    (await fetch("/assets/ui/mermaid-frame.html")).headers.get("cache-control"),
  );
  expect(frameCache).toBe("no-store");
  const renderGroup = scroll.locator(".chat-work-group").first();
  await expect(renderGroup).toBeVisible({ timeout: 15_000 });
  await renderGroup.locator("summary").first().click();
  await expect(scroll.locator(".chat-reasoning")).toHaveCount(1);
  const bashTool = scroll.locator('[data-tool="bash"]');
  await expect(bashTool).toHaveCount(1);
  await bashTool.locator("summary").click();
  await expect(bashTool).toContainText("fixture tests passed");
  await expect(scroll.locator("[data-omo-card]")).toContainText("BACKGROUND TASK COMPLETED");
  await expect(scroll.locator('[data-handoff-card]:not([data-mode="thread"])')).toContainText(
    "Fixture handoff reply",
  );
  await expect(scroll.locator('[data-handoff-card]:not([data-mode="thread"])')).toContainText(
    "Reviewed in the fixture.",
  );
  const threadCard = scroll.locator('[data-handoff-card][data-mode="thread"]');
  await expect(threadCard).toHaveCount(1);
  await expect(threadCard.locator("[data-thread-author]")).toHaveText("alpha");
  await expect(threadCard.locator("[data-thread-chip]")).toHaveText("Thread");
  await expect(threadCard.locator("[data-thread-seq]")).toHaveText("#1");
  await expect(threadCard).toContainText("E2E thread body.");
  await expect(threadCard).toContainText("E2E thread request");
  const threadMessage = page.locator('[data-message-id="msg_e2e_render_thread"]');
  await expect(threadMessage).toHaveClass(/(^|\s)message--handoff(\s|$)/);
  await expect(threadMessage).not.toHaveClass(/(^|\s)message--user(\s|$)/);
  await expect(scroll).toContainText("Unsupported content: mystery");
  await expect(scroll).toContainText("<script>window.__bad = true</script>");
  expect(
    await page.evaluate(() => (window as unknown as { __bad?: boolean }).__bad),
  ).toBeUndefined();
  await expect(page.locator('script[src*="prism"]')).toHaveCount(0);
  expect(await workerStats(page)).toEqual({ constructed: 0, terminated: 0 });

  await control(page, {
    event: {
      type: "notice.created",
      properties: {
        sessionID: "ses_e2erender",
        notice: {
          id: "notice_e2e_render",
          sessionId: "ses_e2erender",
          kind: "agent_stopped",
          reason: "operator_restart",
          createdAt: "2026-10-30T00:00:00.000Z",
        },
      },
    },
  });
  await expect(page.locator('[data-notice-id="notice_e2e_render"]')).toContainText(
    "Agent was restarted here",
  );

  await page.locator('[data-part-id="prt_e2e_render_edit"] summary').click();
  await expect(page.locator('[data-part-id="prt_e2e_render_edit"] .tool-diff__file')).toBeVisible();
  await expect
    .poll(async () => (await workerStats(page)).constructed, { timeout: 15_000 })
    .toBeGreaterThan(0);

  await page.locator('[data-part-id="prt_e2e_render_oversized"] summary').click();
  await expect(
    page.locator('[data-part-id="prt_e2e_render_oversized"] [data-tool-truncated]'),
  ).toContainText(/truncated at 64 KiB per file|truncated at the 128 KiB total limit/);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors.filter((error) => !error.includes("mermaid-canary.invalid")));
});

test("SPA streams text and tool output without replacing the feed DOM", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  const session = await newComposerSession(page);
  const messageID = "msg_e2e_stream_surface";
  const textPartID = "prt_e2e_stream_text";
  const toolPartID = "prt_e2e_stream_tool";

  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: session,
        messageID,
        part: {
          id: textPartID,
          sessionID: session,
          messageID,
          type: "text",
          text: "Streaming text start.",
        },
      },
    },
  });
  await expect(page.getByText("Streaming text start.")).toBeVisible({ timeout: 15_000 });
  await page.locator(`[data-part-id="${textPartID}"]`).evaluate((node) => {
    (node as unknown as { __feedIdentity?: string }).__feedIdentity = "kept";
  });

  for (const delta of [" More", " text", " arrives."]) {
    await control(page, {
      event: {
        type: "message.part.delta",
        properties: {
          sessionID: session,
          messageID,
          partID: textPartID,
          partType: "text",
          field: "text",
          delta,
        },
      },
    });
  }
  await expect(page.locator(`[data-part-id="${textPartID}"]`)).toContainText(
    "Streaming text start. More text arrives.",
    { timeout: 15_000 },
  );
  expect(
    await page.locator(`[data-part-id="${textPartID}"]`).evaluate((node) => {
      return (node as unknown as { __feedIdentity?: string }).__feedIdentity;
    }),
  ).toBe("kept");

  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: session,
        messageID,
        part: {
          id: toolPartID,
          sessionID: session,
          messageID,
          type: "tool",
          tool: "bash",
          state: {
            status: "running",
            input: { command: "npm run e2e" },
            metadata: { output: "first line" },
          },
        },
      },
    },
  });
  const streamGroup = page.locator(".chat-work-group").last();
  await expect(streamGroup).toBeVisible({ timeout: 15_000 });
  await streamGroup.locator("summary").first().click();
  const tool = page.locator(`[data-part-id="${toolPartID}"]`);
  await expect(tool).toHaveCount(1);
  await tool.locator("summary").click();
  await expect(tool).toContainText("first line", { timeout: 15_000 });
  await page.waitForTimeout(150);

  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: session,
        messageID,
        part: {
          id: toolPartID,
          sessionID: session,
          messageID,
          type: "tool",
          tool: "bash",
          state: {
            status: "running",
            input: { command: "npm run e2e" },
            metadata: { output: "first line\nsecond line" },
          },
        },
      },
    },
  });
  await expect(tool).toContainText("second line", { timeout: 15_000 });
  await expect(page.locator(`#chat-scroll [data-message-id="${messageID}"]`)).toHaveCount(1);

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA empty session shows the composer-ready empty state", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2echild`);
  await expect(page.locator("[data-chat-empty]")).toContainText(
    "Send the first message to start the agent.",
  );
  await expect(page.locator("[data-chat-composer-input]")).toBeEnabled();
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA render session scrolls cleanly at 390/1440 in light and dark", async ({ page }) => {
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2erender`);
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => localStorage.setItem("hanse-theme", value), theme);
      await page.reload();
      await expect(page.locator("#chat-shell")).toHaveCount(1);
      await expect(page.locator("#chat-scroll table")).toBeVisible({ timeout: 15_000 });
      await page.locator("#chat-scroll").evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        node.dispatchEvent(new Event("scroll"));
      });
      await page.locator("#chat-scroll table").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `test-results/chat-render-${width}-${theme}.png`,
        fullPage: false,
      });
    }
  }
  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

async function installWorkerCounter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Original = window.Worker;
    let constructed = 0;
    let terminated = 0;
    class CountingWorker extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        constructed += 1;
      }
      override terminate(): void {
        terminated += 1;
        super.terminate();
      }
    }
    Object.defineProperty(window, "Worker", {
      value: CountingWorker,
      configurable: true,
    });
    Object.defineProperty(window, "__chatWorkerStats", {
      value: {
        get constructed() {
          return constructed;
        },
        get terminated() {
          return terminated;
        },
      },
      configurable: true,
    });
  });
}

async function workerStats(page: Page): Promise<{ constructed: number; terminated: number }> {
  return page.evaluate(() => {
    const stats = (
      window as unknown as { __chatWorkerStats?: { constructed: number; terminated: number } }
    ).__chatWorkerStats;
    return stats === undefined
      ? { constructed: 0, terminated: 0 }
      : { constructed: stats.constructed, terminated: stats.terminated };
  });
}

test("SPA loads a 500-message thread, bounds the window, and lazily mounts tool bodies", async ({
  page,
  context,
}) => {
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2eperf`);
  const thread = page.locator("[data-chat-thread]");
  await expect(thread).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#chat-scroll [data-message-id]").first()).toBeVisible({
    timeout: 15_000,
  });

  const loadedCount = async (): Promise<number> =>
    Number((await thread.getAttribute("data-chat-loaded-count")) ?? "0");
  const loadEarlier = page.locator("[data-chat-load-earlier]");

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await loadedCount();
    if (count >= 500) break;
    if ((await loadEarlier.count()) === 0) break;
    if (await loadEarlier.isDisabled()) {
      await page.waitForTimeout(100);
      continue;
    }
    const clicked = await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-chat-load-earlier]");
      if (button === null || button.disabled) {
        return false;
      }
      button.click();
      return true;
    });
    if (!clicked) {
      await page.waitForTimeout(100);
      continue;
    }
    await expect.poll(loadedCount, { timeout: 20_000 }).toBeGreaterThan(count);
  }
  await expect(thread).toHaveAttribute("data-chat-loaded-count", "500", { timeout: 30_000 });
  const itemCount = Number((await thread.getAttribute("data-chat-item-count")) ?? "0");
  expect(itemCount).toBeGreaterThanOrEqual(500);

  const chatResources = await page.evaluate(() => {
    const entries = performance
      .getEntriesByType("resource")
      .filter((entry) => entry.name.includes("/assets/ui/")) as PerformanceResourceTiming[];
    return {
      count: entries.length,
      transferBytes: entries.reduce((sum, entry) => sum + (entry.transferSize || 0), 0),
      gzipBytes: entries.reduce((sum, entry) => sum + (entry.encodedBodySize || 0), 0),
    };
  });

  const scroller = page.locator("#chat-scroll");
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    node.dispatchEvent(new Event("scroll"));
  });
  const windowStart = async (): Promise<number> =>
    Number((await page.locator("#chat-messages").getAttribute("data-chat-window-start")) ?? "0");
  await expect.poll(windowStart, { timeout: 20_000 }).toBeGreaterThan(0);

  const renderedRows = page.locator("#chat-scroll [data-thread-key]");
  await expect(renderedRows.first()).toBeVisible({ timeout: 15_000 });
  const renderedCount = await renderedRows.count();
  expect(renderedCount).toBeGreaterThan(0);
  expect(renderedCount).toBeLessThan(250);

  const group = page.locator("#chat-scroll .chat-work-group").last();
  await expect(group).toBeVisible({ timeout: 15_000 });
  await expect(group.locator(".chat-work-group__body")).toHaveCount(0);
  await group.locator("summary").first().click();
  await expect(group.locator(".chat-work-group__body")).toHaveCount(1);

  const tool = group.locator('.tool-call[data-part-id="prt_e2e_perf_500_tool"]');
  await expect(tool.locator("summary")).toHaveCount(1);
  await expect(group.locator("[data-tool-output]")).toHaveCount(0);
  await tool.locator("summary").click();
  await expect(tool.locator("[data-tool-output]")).toContainText("perf-large-output-500", {
    timeout: 15_000,
  });
  await tool.locator("summary").click();
  await expect(tool.locator("[data-tool-output]")).toHaveCount(0);
  await group.locator("summary").first().click();
  await expect(group.locator(".chat-work-group__body")).toHaveCount(0);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = await cdp.send("Performance.getMetrics");
  const heap = metrics.metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? 0;
  const windowRange = await page.locator("#chat-messages").evaluate((node) => ({
    start: node.getAttribute("data-chat-window-start"),
    end: node.getAttribute("data-chat-window-end"),
  }));
  const detail = `chat chunk resources=${chatResources.count} transfer=${chatResources.transferBytes}B encoded=${chatResources.gzipBytes}B; 500-message loaded=500 rendered=${renderedCount} window=${windowRange.start}..${windowRange.end} JSHeapUsedSize=${Math.round(heap / 1024)}KiB`;
  test.info().annotations.push({ type: "chat-perf", description: detail });
  console.log(`chat-perf: ${detail}`);

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA keeps the reader anchored when a row below the fold changes height", async ({ page }) => {
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2escroll`);
  const thread = page.locator("[data-chat-thread]");
  await expect(thread).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#chat-scroll [data-message-id]").first()).toBeVisible({
    timeout: 15_000,
  });

  const loadedCount = async (): Promise<number> =>
    Number((await thread.getAttribute("data-chat-loaded-count")) ?? "0");
  const loadEarlier = page.locator("[data-chat-load-earlier]");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await loadedCount();
    if (count >= 300) break;
    if ((await loadEarlier.count()) === 0) break;
    if (await loadEarlier.isDisabled()) {
      await page.waitForTimeout(100);
      continue;
    }
    await loadEarlier.click();
    await expect.poll(loadedCount, { timeout: 20_000 }).toBeGreaterThan(count);
  }
  await expect(thread).toHaveAttribute("data-chat-loaded-count", "300", { timeout: 30_000 });

  const outcome = await page.evaluate(async () => {
    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    const scroll = document.querySelector<HTMLElement>("#chat-scroll");
    const inner = document.querySelector<HTMLElement>("#chat-messages");
    if (scroll === null || inner === null) throw new Error("missing chat scroller");

    // Scrollbar jump into the middle: rows above the new window stay unmeasured and are replaced
    // by estimated pads, the state the reader reaches after paging history and dragging down.
    scroll.scrollTop = Math.round((scroll.scrollHeight - scroll.clientHeight) * 0.6);
    scroll.dispatchEvent(new Event("scroll"));
    await sleep(1200);

    const rows = (): HTMLElement[] =>
      Array.from(document.querySelectorAll<HTMLElement>("#chat-scroll [data-thread-key]"));
    let probeRow: HTMLElement | undefined;
    let growRow: HTMLElement | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const viewport = scroll.getBoundingClientRect();
      const rendered = rows();
      probeRow = rendered.find((row) => row.getBoundingClientRect().bottom > viewport.top);
      growRow = rendered.filter((row) => row.getBoundingClientRect().top > viewport.top).at(-1);
      if (probeRow !== undefined && growRow !== undefined && growRow !== probeRow) break;
      scroll.scrollTop = Math.max(0, scroll.scrollTop - 300);
      scroll.dispatchEvent(new Event("scroll"));
      await sleep(200);
    }
    if (probeRow === undefined || growRow === undefined) {
      const rendered = rows();
      throw new Error(
        `missing rendered rows: rendered=${rendered.length} start=${inner.dataset.chatWindowStart} end=${inner.dataset.chatWindowEnd}`,
      );
    }

    const probeKey = probeRow.dataset.threadKey ?? "";
    const startBefore = Number(inner.dataset.chatWindowStart ?? "-1");
    const offsetBefore = probeRow.getBoundingClientRect().top - scroll.getBoundingClientRect().top;

    // Simulate the async height growth that images, Mermaid diagrams, expanded tool bodies, and
    // streamed markdown produce below the visible area.
    const filler = document.createElement("div");
    filler.style.height = "20000px";
    growRow.appendChild(filler);

    await sleep(1500);
    const probe = document.querySelector<HTMLElement>(
      `#chat-scroll [data-thread-key="${probeKey}"]`,
    );
    return {
      startBefore,
      startAfter: Number(inner.dataset.chatWindowStart ?? "-1"),
      offsetBefore,
      offsetAfter:
        probe === null
          ? null
          : probe.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
    };
  });

  expect(outcome.offsetAfter).not.toBeNull();
  expect(Math.abs((outcome.offsetAfter ?? 0) - outcome.offsetBefore)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(outcome.startAfter - outcome.startBefore)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA keeps the reader anchored when a part regroups a row above the fold", async ({
  page,
}) => {
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2escroll`);
  const thread = page.locator("[data-chat-thread]");
  await expect(thread).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#chat-scroll [data-message-id]").first()).toBeVisible({
    timeout: 15_000,
  });

  const loadedCount = async (): Promise<number> =>
    Number((await thread.getAttribute("data-chat-loaded-count")) ?? "0");
  const loadEarlier = page.locator("[data-chat-load-earlier]");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await loadedCount();
    if (count >= 300) break;
    if ((await loadEarlier.count()) === 0) break;
    if (await loadEarlier.isDisabled()) {
      await page.waitForTimeout(100);
      continue;
    }
    await loadEarlier.click();
    await expect.poll(loadedCount, { timeout: 20_000 }).toBeGreaterThan(count);
  }
  await expect(thread).toHaveAttribute("data-chat-loaded-count", "300", { timeout: 30_000 });

  const target = await page.evaluate(async () => {
    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    const scroll = document.querySelector<HTMLElement>("#chat-scroll");
    const inner = document.querySelector<HTMLElement>("#chat-messages");
    if (scroll === null || inner === null) throw new Error("missing chat scroller");

    // A scrollbar jump leaves the rows above the window unmeasured, then the reader walks down.
    scroll.scrollTop = Math.round((scroll.scrollHeight - scroll.clientHeight) * 0.6);
    scroll.dispatchEvent(new Event("scroll"));
    await sleep(1200);

    const rows = (): HTMLElement[] =>
      Array.from(document.querySelectorAll<HTMLElement>("#chat-scroll [data-thread-key]"));
    let anchor: HTMLElement | undefined;
    let assistantAbove: HTMLElement | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const viewport = scroll.getBoundingClientRect();
      const rendered = rows();
      anchor = rendered.find((row) => row.getBoundingClientRect().bottom > viewport.top);
      assistantAbove = rendered
        .filter((row) => row.getBoundingClientRect().bottom <= viewport.top)
        .filter((row) => {
          const number = Number((row.dataset.messageId ?? "").split("_").at(-1));
          return Number.isFinite(number) && number % 2 === 0;
        })
        .at(-1);
      if (anchor !== undefined && assistantAbove !== undefined) break;
      scroll.scrollTop = Math.max(0, scroll.scrollTop - 250);
      scroll.dispatchEvent(new Event("scroll"));
      await sleep(200);
    }
    if (anchor === undefined || assistantAbove === undefined) {
      throw new Error("missing rendered rows above the fold");
    }
    return {
      anchorKey: anchor.dataset.threadKey ?? "",
      anchorOffset: anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
      startBefore: Number(inner.dataset.chatWindowStart ?? "-1"),
      messageID: assistantAbove.dataset.messageId ?? "",
    };
  });

  // A reasoning part turns the message row into a text slice plus a work group, so the rows above
  // the fold re-key and the measured-height model is rebuilt while the reader is stationary.
  await control(page, {
    event: {
      type: "message.part.updated",
      properties: {
        sessionID: "ses_e2escroll",
        messageID: target.messageID,
        part: {
          id: "prt_e2e_scroll_regroup",
          sessionID: "ses_e2escroll",
          messageID: target.messageID,
          type: "reasoning",
          text: "Regroup the row above the fold.",
        },
      },
    },
  });
  await page.waitForTimeout(1200);

  const after = await page.evaluate((anchorKey) => {
    const scroll = document.querySelector<HTMLElement>("#chat-scroll");
    const inner = document.querySelector<HTMLElement>("#chat-messages");
    const row = document.querySelector<HTMLElement>(
      `#chat-scroll [data-thread-key="${anchorKey}"]`,
    );
    return {
      mounted: row !== null,
      offset:
        row === null || scroll === null
          ? null
          : row.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
      start: Number(inner?.dataset.chatWindowStart ?? "-1"),
    };
  }, target.anchorKey);

  expect(after.mounted).toBe(true);
  expect(Math.abs((after.offset ?? 0) - target.anchorOffset)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.start - target.startBefore)).toBeLessThanOrEqual(2);
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA chat answers a question, replies to a permission, and revokes a saved grant", async ({
  page,
}) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  const dock = page.locator("[data-chat-prompt-dock]");
  await expect(dock).toBeVisible({ timeout: 15_000 });
  await expect(dock).toContainText("Continue with the synthetic fixture?");
  await dock.locator('[data-question-option][data-label="Yes"]').click();
  await dock.locator("[data-question-primary]").click();

  await expect(dock).toHaveAttribute("data-prompt-kind", "permission", { timeout: 15_000 });
  await expect(dock.locator("[data-permission-risk]")).toHaveAttribute("data-risk", "high");
  await expect(dock).toContainText("echo fixture");
  await dock.locator("[data-permission-once]").click();
  await expect(dock).toHaveCount(0, { timeout: 15_000 });

  await page.locator("[data-chat-context-toggle]").click();
  const saved = page.locator("[data-chat-saved-section]");
  await expect(saved).toBeVisible({ timeout: 15_000 });
  await expect(saved).toContainText("echo fixture");
  await saved.locator("[data-saved-revoke]").click();
  await expect(saved.locator("[data-saved-revoke]")).toContainText("Confirm revoke");
  await saved.locator("[data-saved-revoke]").click();
  await expect(saved).toHaveCount(0, { timeout: 15_000 });

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA chat keeps the composer full-width, answer rows full-width, and long tokens wrapping", async ({
  page,
}) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator(".chat-thread > .composer")).toHaveCount(1);
  await expect(page.locator(".chat-main > .composer")).toHaveCount(0);
  const session = await newComposerSession(page);
  await composerInput(page).fill("layout fixture");
  await composerInput(page).press("Enter");
  await expect(page.getByText("layout fixture").first()).toBeVisible();

  const token = `token-${"A".repeat(220)}`;

  for (const width of [1440, 390] as const) {
    const previousStreams = await upstreamStreamCount(page).catch(() => 0);
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.locator("#chat-shell")).toHaveCount(1);
    await waitForUpstreamStream(page, previousStreams);
    await control(page, {
      event: {
        type: "question.asked",
        properties: {
          id: "que_e2e_fix1",
          sessionID: session,
          questions: [
            {
              header: "Layout question",
              question: "Choose the layout fixture",
              options: [
                { label: "Yes", description: "First fixture option" },
                { label: "No", description: "Second fixture option" },
              ],
              multiple: false,
              custom: true,
            },
          ],
        },
      },
    });
    await control(page, {
      event: {
        type: "message.part.updated",
        properties: {
          sessionID: session,
          messageID: "msg_e2e_long_token",
          part: {
            id: "prt_e2e_long_token",
            sessionID: session,
            messageID: "msg_e2e_long_token",
            type: "text",
            text: token,
          },
        },
      },
    });
    await expect(page.locator('[data-part-id="prt_e2e_long_token"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator(".chat-question__answer--option")).toHaveCount(2);
    const metrics = await page.evaluate(() => {
      const rect = (selector: string): DOMRect | null =>
        document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const composer = document.querySelector<HTMLElement>(".composer");
      const style = composer === null ? null : getComputedStyle(composer);
      const innerWidth =
        composer === null || style === null
          ? 0
          : composer.clientWidth -
            Number.parseFloat(style.paddingInlineStart) -
            Number.parseFloat(style.paddingInlineEnd);
      const answerBox = rect(".chat-question__answers--options");
      const answerRow = rect(".chat-question__answer--option");
      const long = document.querySelector<HTMLElement>('[data-part-id="prt_e2e_long_token"]');
      return {
        thread: rect(".chat-thread")?.width ?? 0,
        row: rect(".composer__row")?.width ?? 0,
        composerInner: innerWidth,
        attachInRow: document.querySelectorAll(".composer__row [data-chat-attach]").length,
        attachTotal: document.querySelectorAll("[data-chat-attach]").length,
        detachedQueue: document.querySelectorAll("[data-prompt-queue-count]").length,
        queueCounts: document.querySelectorAll(".prompt-dock__queue-count").length,
        answerBox: answerBox?.width ?? 0,
        answerRow: answerRow?.width ?? 0,
        longScroll: long?.scrollWidth ?? 0,
        longClient: long?.clientWidth ?? 0,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });

    console.log(`chat-fix1 ${width}: ${JSON.stringify(metrics)}`);
    expect(metrics.row).toBeGreaterThan(0);
    expect(Math.abs(metrics.row - metrics.composerInner)).toBeLessThanOrEqual(1);
    expect(metrics.row).toBeGreaterThan(metrics.thread * 0.9);
    expect(metrics.attachInRow).toBe(1);
    expect(metrics.attachTotal).toBe(1);
    expect(metrics.detachedQueue).toBe(0);
    expect(metrics.queueCounts).toBeLessThanOrEqual(1);
    expect(metrics.answerRow).toBeGreaterThan(0);
    expect(Math.abs(metrics.answerRow - metrics.answerBox)).toBeLessThanOrEqual(1);
    expect(metrics.longScroll).toBeLessThanOrEqual(metrics.longClient + 1);
    expect(metrics.overflow).toBeLessThanOrEqual(1);

    await page.screenshot({
      path: `.omo/visual-audit/chat-fix1--${width}--light--viewport.png`,
      fullPage: false,
    });
  }

  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA chat renders inline SSH approval cards in the thread and decides them", async ({
  page,
}) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await control(page, { event: { seedChatApprovals: true } });
  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  const approvals = page.locator(".chat-thread [data-chat-ssh-approvals]");
  const chatApprovals = approvals.locator('[data-approval-id^="e2e-chat-ssh-"]');
  await expect(page.locator("[data-chat-ssh-approvals]")).toHaveCount(1);
  await expect(approvals).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-chat-context-rail] [data-chat-ssh-approvals]")).toHaveCount(0);
  await expect(chatApprovals).toHaveCount(2);
  await approvals.locator('[data-approval-id="e2e-chat-ssh-reject"] [data-ssh-reject]').click();
  await expect(chatApprovals).toHaveCount(1, { timeout: 15_000 });
  await approvals.locator('[data-approval-id="e2e-chat-ssh-approve"] [data-ssh-approve]').click();
  await expect(chatApprovals).toHaveCount(0, { timeout: 15_000 });

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA session meta and inline approvals hold at 1440 and 390 light", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await page.evaluate(() => localStorage.setItem("hanse-theme", "light"));
  await page.emulateMedia({ colorScheme: "light" });

  for (const width of [1440, 390] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.locator("#chat-shell")).toHaveCount(1);

    const meta = page.locator(".chat-thread > .chat-thread__meta");
    await expect(meta.locator("[data-chat-session-title]")).toHaveText("E2E alpha session");
    await expect(meta.locator("[data-chat-session-id]")).toHaveText("ses_e2ea");
    await expect(meta.locator("[data-chat-session-id]")).toHaveAttribute("title", "ses_e2ealpha");
    await expect(meta.locator("[data-chat-runtime]")).toHaveCount(0);
    await expect(meta.locator("[data-chat-live]")).toHaveCount(0);
    await expect(meta.locator("[data-chat-message-count]")).toHaveCount(0);
    await expect(meta.locator("[data-chat-context-chip]")).toHaveCount(0);
    await expect(meta.locator("[data-chat-plan-chip]")).toHaveCount(0);
    await expect(meta.locator("[data-chat-waiting]")).toHaveCount(0);

    const approvals = page.locator(".chat-thread [data-chat-ssh-approvals]");
    await expect(page.locator("[data-chat-ssh-approvals]")).toHaveCount(1);
    await expect(approvals).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-chat-context-rail] [data-chat-ssh-approvals]")).toHaveCount(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: `.omo/visual-audit/chat-fix2--${width}--light--viewport.png`,
      fullPage: false,
    });
  }

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA context rail covers context, compact, plan, handoffs, previews, restart, and policy", async ({
  page,
}) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await control(page, { event: { restartPending: true } });
  await page.reload();
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await page.locator("[data-chat-context-toggle]").click();
  const rail = page.locator("[data-chat-context-rail]");
  await expect(rail).toBeVisible();
  await expect(rail.locator("[data-chat-context-summary]")).toContainText("% of");
  await expect(rail.locator("[data-chat-plan-section]")).toContainText("Fixture plan step");
  await expect(rail.locator("[data-chat-plan-summary]")).toContainText("1/2 done");
  await expect(rail.locator("[data-chat-handoffs]")).toContainText("E2E handoff summary");
  await expect(rail.locator('[data-preview-key="e2e-preview"]')).toContainText("Fixture preview");
  await expect(rail.locator("[data-chat-restart-pending]")).toBeVisible();
  await expect(rail.locator("[data-chat-policy-warning]")).toContainText("Fixture policy warning.");
  await expect(page.locator("#chat-policy-chip")).toBeVisible();

  const compactResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/sessions/ses_e2ealpha/compact"),
  );
  await rail.locator("[data-chat-compact]").click();
  await rail.locator("[data-chat-compact-apply]").click();
  expect((await compactResponse).status()).toBe(202);
  await expect(rail.locator("[data-chat-compact-error]")).toHaveCount(0);

  const closePreview = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/previews/e2e-preview/close"),
  );
  await rail.locator('[data-preview-key="e2e-preview"] .chat-preview__close').click();
  expect((await closePreview).ok()).toBe(true);
  await expect(rail.locator('[data-preview-key="e2e-preview"]')).toHaveCount(0);

  const restartResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().includes("/apps/alpha/restart"),
  );
  await rail.locator("[data-chat-restart]").click();
  expect((await restartResponse).ok()).toBe(true);
  await expect(rail.locator("[data-chat-restart-pending]")).toHaveCount(0, { timeout: 15_000 });

  await page.waitForTimeout(400);
  expectNoPageErrors(errors);
});

test("SPA context rail visual QA at 390/768/1024/1360/1440 dark and light", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await page.locator("[data-chat-context-toggle]").click();
  await expect(page.locator('#chat-shell[data-chat-context="open"]')).toHaveCount(1);
  await expect(page.locator("[data-chat-plan-section]")).toBeVisible();

  for (const width of [390, 768, 1024, 1360, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => localStorage.setItem("hanse-theme", value), theme);
      await page.reload();
      await expect(page.locator("#chat-shell")).toHaveCount(1);
      if (width < 1360) {
        await page.locator("[data-chat-context-toggle]").click();
        await expect(page.locator('#chat-shell[data-chat-context="open"]')).toHaveCount(1);
      }
      await expect(page.locator("[data-chat-context-rail]")).toBeVisible();
      await expect(page.locator("[data-chat-context-summary]")).toContainText("% of");
      await expect(page.locator("[data-chat-plan-section]")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: `test-results/chat-context-${width}-${theme}.png`,
        fullPage: false,
      });
    }
  }
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA chat mobile drawers open and close without trapping each other", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  const shell = page.locator("#chat-shell");
  await expect(shell).toHaveCount(1);
  await expect(page.locator(".chat-sessions-toggle")).toBeVisible();
  await expect(page.locator("[data-chat-commands-button]")).toBeHidden();
  await expect(page.locator("[data-chat-send] .btn__label")).toBeHidden();
  const inputBox = await page.locator("[data-chat-composer-input]").boundingBox();
  expect(inputBox?.width ?? 0).toBeGreaterThan(200);
  await expect(page.locator(".chat-thread__identity")).toBeVisible();
  await expect(page.locator("[data-chat-session-id]")).toBeHidden();
  const metaBox = await page.locator(".chat-thread__meta").boundingBox();
  expect(metaBox?.height ?? 999).toBeLessThan(70);
  await page.locator(".chat-sessions-toggle").click();
  await expect(shell).toHaveAttribute("data-chat-sessions", "open");
  await expect(page.locator("[data-chat-scrim]")).toBeVisible();

  await page.locator("[data-nav-toggle]").click();
  await expect(page.locator("#shell")).toHaveAttribute("data-nav", "open");
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await page.keyboard.press("Escape");
  await expect(page.locator("#shell")).toHaveAttribute("data-nav", "closed");

  await page.locator(".chat-sessions-toggle").click();
  await page.locator('.session-item[data-session-id="ses_e2ehistory"]').click();
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(page).toHaveURL(/session=ses_e2ehistory/);

  await page.locator(".chat-sessions-toggle").click();
  await expect(shell).toHaveAttribute("data-chat-sessions", "open");
  await page.keyboard.press("Escape");
  await expect(shell).toHaveAttribute("data-chat-sessions", "closed");
  await expect(page.locator("[data-chat-scrim]")).toHaveCount(0);

  for (const width of [390, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(shell).toHaveCount(1);
    await expect(page.locator("[data-chat-context-toggle]")).toBeVisible();
    await page.locator("[data-chat-context-toggle]").click();
    await expect(shell).toHaveAttribute("data-chat-context", "open");
    await expect(page.locator("[data-chat-context-rail]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shell).toHaveAttribute("data-chat-context", "closed");
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(shell).toHaveCount(1);
  await expect(page.locator("[data-chat-context-toggle]")).toBeHidden();
  await expect(page.locator(".chat-sessions-toggle")).toBeHidden();
  await expect(page.locator("[data-chat-commands-button]")).toBeVisible();
  await expect(page.locator("[data-chat-send] .btn__label")).toBeVisible();
  await expect(page.locator("[data-chat-sessions-rail]")).toBeVisible();
  await expect(page.locator("[data-chat-context-rail]")).toBeVisible();
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA chat first paint stays within the recorded legacy CLS threshold", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  await signIn(page, CHAT_PATH);
  await page.addInitScript(() => {
    const state: { value: number } = { value: 0 };
    Object.defineProperty(window, "__stage7cChatCls", { value: state, configurable: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (shift.hadRecentInput !== true && typeof shift.value === "number") {
          state.value += shift.value;
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  const thresholds: Record<number, number> = { 390: 0.49, 768: 0.24, 1024: 0.18, 1440: 0.13 };
  for (const width of [390, 768, 1024, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => localStorage.setItem("hanse-theme", value), theme);
      await page.goto(CHAT_PATH);
      await expect(page.locator("#chat-shell")).toHaveCount(1);
      await expect(page.locator("[data-chat-composer-input]")).toBeEnabled({ timeout: 15_000 });
      await page.waitForTimeout(500);
      const cls = await page.evaluate(() => {
        const state = window as unknown as { __stage7cChatCls?: { value: number } };
        return state.__stage7cChatCls?.value ?? 0;
      });
      const detail = `chat first paint CLS ${width}-${theme}: ${cls}`;
      test.info().annotations.push({ type: "cls", description: detail });
      console.log(`chat-first-paint-cls: ${detail}`);
      expect(cls, detail).toBeLessThanOrEqual(thresholds[width] ?? 0.1);
      await expect(page.locator('script[src*="prism"]')).toHaveCount(0);
      await expect(page.locator('script[src*="xterm"]')).toHaveCount(0);
    }
  }
});

async function dispatchFiles(
  page: Page,
  target: string,
  type: "drop" | "paste",
  name: string,
): Promise<void> {
  await page.evaluate(
    ({ selector, eventType, filename }) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["fixture"], filename, { type: "text/plain" }));
      const node = document.querySelector(selector);
      if (node === null) throw new Error(`missing ${selector}`);
      const event = new Event(eventType, { bubbles: true, cancelable: true });
      Object.defineProperty(event, eventType === "paste" ? "clipboardData" : "dataTransfer", {
        value: dt,
      });
      node.dispatchEvent(event);
    },
    { selector: target, eventType: type, filename: name },
  );
}

test("SPA attachments upload with progress, drop, paste, cancel, retry, and mode control", async ({
  page,
}) => {
  test.skip(!isSpa(), "SPA mode only");
  test.slow();
  const errors = collectPageErrors(page);
  let progressDelayed = false;
  let retryFailed = false;
  await page.route("**/api/apps/alpha/attachments?**", async (route) => {
    const disposition = route.request().headers()["content-disposition"] ?? "";
    if (disposition.includes("photo.png") && !progressDelayed) {
      progressDelayed = true;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    if (disposition.includes("cancel.txt")) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    if (disposition.includes("retry.txt") && !retryFailed) {
      retryFailed = true;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Upload failed", code: "upload_failed" }),
      });
      return;
    }
    await route.continue().catch(() => undefined);
  });

  await signIn(page, CHAT_PATH);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  const input = page.locator("[data-chat-attach-input]");

  await input.setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(page.locator("[data-attachment-key] .chat-attachment__progress")).toBeVisible();
  await expect(page.locator("[data-attachment-id]")).toHaveCount(1, { timeout: 15_000 });

  await dispatchFiles(page, "form[data-chat-composer]", "drop", "dropped.txt");
  await dispatchFiles(page, "[data-chat-composer-input]", "paste", "pasted.txt");
  await expect(page.locator("[data-attachment-id]")).toHaveCount(3, { timeout: 15_000 });

  await input.setInputFiles({
    name: "cancel.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("cancel fixture"),
  });
  await expect(page.locator("[data-attachment-key] [data-attachment-cancel]").last()).toBeVisible();
  await page.locator("[data-attachment-key] [data-attachment-cancel]").last().click();
  await expect(page.locator("[data-attachment-key]")).toHaveCount(3);

  await input.setInputFiles({
    name: "retry.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("retry fixture"),
  });
  const retryChip = page.locator('[data-attachment-key][data-status="error"]');
  await expect(retryChip).toHaveCount(1, { timeout: 15_000 });
  await retryChip.locator("[data-attachment-retry]").click();
  await expect(page.locator("[data-attachment-id]")).toHaveCount(4, { timeout: 15_000 });

  const mode = page.locator("[data-attachment-mode]").first();
  await expect(mode).toBeVisible();
  await chooseTargetValue(page, mode, "file");
  await expect(page.locator("[data-chat-send-error]")).toHaveCount(0);

  await page.locator("[data-attachment-remove]").first().click();
  await expect(page.locator("[data-attachment-id]")).toHaveCount(3);
  while ((await page.locator("[data-attachment-remove]").count()) > 0) {
    await page.locator("[data-attachment-remove]").first().click();
    await page.waitForTimeout(100);
  }
  await expect(page.locator("[data-attachment-key]")).toHaveCount(0);
  await page.waitForTimeout(300);
  // The retry fixture intentionally returns one 500; the failure itself is asserted above.
  expectNoPageErrors(errors.filter((error) => !error.includes("500 (Internal Server Error)")));
});

test("SPA drafts expose attachment quota warnings", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await page.route("**/sessions/ses_e2ealpha/draft*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        text: "",
        attachments: [],
        pendingSends: [],
        quota: { percent: 86 },
        updatedAt: null,
      }),
    });
  });
  await signIn(page, CHAT_PATH);
  await expect(page.locator("[data-chat-attachment-quota]")).toContainText("86% full");
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA renders inline image and file-only attachment cards", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2erender`);
  await expect(
    page.locator('[data-message-attachments] [data-attachment-id="att_e2e_file"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-message-id="msg_e2e_render_attachment_file"]').getByText("fixture.csv"),
  ).toBeVisible();
  const inline = page.locator('[data-attachment-id="att_e2e_inline"]');
  await expect(inline).toHaveCount(1);
  await expect(inline).toHaveAttribute("data-inline", "true");
  await expect(inline).toHaveAttribute("data-kind", "image");
  await expect(inline.locator(".attachment-card__image")).toBeVisible();
  const download = inline.locator(".attachment-card__head [data-attachment-download]");
  await expect(download).toBeVisible();
  await expect(download.locator(".attachment-card__download-label")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(download.locator(".attachment-card__download-label")).toBeHidden();
  await expect(download).toBeVisible();
  await inline.locator("[data-attachment-open]").click();
  const lightbox = page.locator("[data-chat-lightbox]");
  await expect(lightbox).toHaveAttribute("open", "");
  await expect(lightbox.locator(".lightbox__image")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lightbox).not.toHaveAttribute("open", "");
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA slash palette filters, confirms a shell command, and posts a 202", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await page.route("**/api/apps/alpha/prompts**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ questions: [], permissions: [], warnings: [] }),
    });
  });
  await page.route("**/sessions/ses_e2ealpha/draft*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        text: "",
        attachments: [],
        pendingSends: [],
        quota: { percent: 0 },
        updatedAt: null,
      }),
    });
  });
  await signIn(page, CHAT_PATH);
  const input = page.locator("[data-chat-composer-input]");
  await input.fill("/e2e");
  await expect(page.locator("[data-command-palette]")).toBeVisible();
  await expect(page.locator("[data-command-name]")).toHaveCount(2);
  await input.fill("/e2e-shell");
  await expect(page.locator("[data-command-name]")).toHaveCount(1);
  await input.press("Enter");
  await expect(input).toHaveValue("/e2e-shell ");

  const commandResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/sessions/ses_e2ealpha/commands"),
  );
  await page.locator("[data-chat-send]").click();
  await expect(page.locator("[data-command-confirm]")).toBeVisible();
  await page.locator("[data-command-confirm-accept]").click();
  expect((await commandResponse).status()).toBe(202);
  await expect(
    page.locator("#chat-scroll [data-message-id] .chat-text", { hasText: "/e2e-shell" }),
  ).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(300);
  expectNoPageErrors(errors);
});

test("SPA rebuild-only builds the image without restarting the agent", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  let phase: "rebuild" | "building" | "restart" = "rebuild";
  let builtGets = 0;
  let builds = 0;
  let restarts = 0;
  let starts = 0;
  const view = () => {
    if (phase === "rebuild") {
      return {
        buildConfigured: true,
        state: "rebuild_required",
        running: true,
        usableImageRef: "hanse-alpha:old",
        targetImageId: "sha256:alpha-new",
        imageBuildId: null,
        error: null,
      };
    }
    if (phase === "building") {
      builtGets += 1;
      if (builtGets >= 2) phase = "restart";
      if (phase === "building") {
        return {
          buildConfigured: true,
          state: "building",
          running: true,
          usableImageRef: "hanse-alpha:old",
          targetImageId: "sha256:alpha-new",
          imageBuildId: "e2e-build-alpha",
          error: null,
        };
      }
    }
    return {
      buildConfigured: true,
      state: "restart_required",
      running: true,
      usableImageRef: "hanse-alpha:new",
      targetImageId: "sha256:alpha-new",
      imageBuildId: null,
      error: null,
    };
  };

  await page.route(/\/api\/apps\/alpha\/image(?:\?|$)/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(view()),
    });
  });
  await page.route(/\/api\/apps\/alpha\/build(?:\?|$)/, async (route) => {
    builds += 1;
    phase = "building";
    builtGets = 0;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ accepted: true, buildId: "e2e-build-alpha" }),
    });
  });
  await page.route(/\/api\/apps\/alpha\/restart(?:\?|$)/, async (route) => {
    restarts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ restarted: true }),
    });
  });
  await page.route(/\/api\/apps\/alpha\/start(?:\?|$)/, async (route) => {
    starts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ state: "running" }),
    });
  });

  await signIn(page, CHAT_PATH);
  const warning = page.locator("[data-chat-image-warning]");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("Image out of date");
  const rebuildOnly = page.locator('[data-chat-image-action="rebuild"]');
  await expect(rebuildOnly).toBeVisible();
  await expect(rebuildOnly).toHaveText("Rebuild only");

  await rebuildOnly.click();
  await expect(warning).toContainText("Image updated", { timeout: 10_000 });
  await expect(page.locator('[data-chat-image-action="rebuild"]')).toHaveCount(0);
  await expect(page.locator("#toast-region .toast", { hasText: "Image built" })).toBeVisible();

  expect(builds).toBe(1);
  expect(restarts).toBe(0);
  expect(starts).toBe(0);
  expectNoPageErrors(errors);
});

test("SPA app menu flushes the draft and remounts the workspace", async ({ page }) => {
  test.skip(!isSpa(), "SPA mode only");
  const errors = collectPageErrors(page);
  await signIn(page, CHAT_PATH);
  await page.locator("[data-chat-composer-input]").fill("draft before switch");
  const draftWrite = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().includes("/draft"),
  );
  await chooseTargetValue(page, page.locator("[data-chat-app-select]"), "e2e-project-one:beta");
  await expect(page).toHaveURL(/app=beta/);
  expect((await draftWrite).ok()).toBe(true);
  await expect(page.locator('#chat-shell[data-app-key="beta"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(targetLabel(page.locator("[data-chat-app-select]"))).toContainText("beta");

  await chooseTargetValue(page, page.locator("[data-chat-app-select]"), "e2e-project-one:alpha");
  await expect(page).toHaveURL(/app=alpha/);
  await expect(page.locator('#chat-shell[data-app-key="alpha"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await page.waitForTimeout(300);
  expectNoPageErrors(errors.filter((error) => !error.includes("503 (Service Unavailable)")));
});
