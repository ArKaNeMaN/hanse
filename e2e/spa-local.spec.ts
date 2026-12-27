import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  collectPageErrors,
  expectNoPageErrors,
  openTargetDialog,
  PROJECT_ONE,
  signIn,
} from "./support/helpers.js";
import {
  type E2ELocalInfo,
  type E2ELocalPeerInfo,
  LOCAL_BUSY_SESSION_ID,
  LOCAL_CHILD_SESSION_ID,
  LOCAL_PRIMARY_SESSION_ID,
  waitForLocalInfo,
} from "./support/local-plugin-peer.js";

interface TrackedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string | undefined;
}

const FORBIDDEN_LOCAL_PATHS = [
  "/api/apps/",
  "/commands",
  "/parts/",
  "/notices",
  "/image",
  "/preview",
  "/ssh",
  "/handoffs",
  "/process",
  "/context",
  "/todo",
  "/permissions/saved",
  "/runtime",
  "/pending",
  "/attachments",
];

let localInfo: E2ELocalInfo;

function peerByLabel(label: string): E2ELocalPeerInfo {
  const peer = localInfo.peers.find((candidate) => candidate.label === label);
  if (peer === undefined) throw new Error(`missing local peer ${label}`);
  return peer;
}

async function control(
  peer: E2ELocalPeerInfo,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${peer.controlUrl}/__control`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`local peer control failed (${response.status}): ${text}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function peerState(peer: E2ELocalPeerInfo): Promise<Record<string, unknown>> {
  const response = await fetch(`${peer.controlUrl}/__state`);
  if (!response.ok) throw new Error(`local peer state failed (${response.status})`);
  return (await response.json()) as Record<string, unknown>;
}

function trackRequests(page: Page): TrackedRequest[] {
  const requests: TrackedRequest[] = [];
  page.on("request", (request) => {
    requests.push({
      method: request.method(),
      url: request.url(),
      body: request.postData() ?? undefined,
    });
  });
  return requests;
}

function assertLocalNetworkClean(requests: readonly TrackedRequest[]): void {
  const forbidden: string[] = [];
  for (const request of requests) {
    const parsed = new URL(request.url);
    const target = `${parsed.pathname}${parsed.search}`;
    const why = FORBIDDEN_LOCAL_PATHS.filter((path) => target.includes(path));
    if (why.length > 0) forbidden.push(`${request.method} ${target} (${why.join(",")})`);
    if (request.method === "DELETE") forbidden.push(`${request.method} ${target}`);
    if (target.includes("/delete-if-empty")) forbidden.push(`${request.method} ${target}`);
  }
  expect(forbidden, forbidden.join("\n")).toEqual([]);
}

async function assertNoLocalOnlyForbiddenControls(page: Page): Promise<void> {
  await expect(page.locator("[data-session-delete]")).toHaveCount(0);
  await expect(page.locator("[data-chat-attach]")).toHaveCount(0);
  await expect(page.locator("[data-chat-commands-button]")).toHaveCount(0);
  await expect(page.locator("[data-command-palette]")).toHaveCount(0);
  await expect(page.locator("[data-chat-context-rail]")).toHaveCount(0);
  await expect(page.locator("[data-chat-context-toggle]")).toHaveCount(0);
  await expect(page.locator("[data-chat-image-gate]")).toHaveCount(0);
  await expect(page.locator("[data-chat-image-warning]")).toHaveCount(0);
  await expect(page.locator("[data-chat-ssh-approvals]")).toHaveCount(0);
  await expect(page.locator("[data-chat-deletion-pending]")).toHaveCount(0);
}

test.beforeAll(async () => {
  localInfo = await waitForLocalInfo();
});

test.beforeEach(async () => {
  for (const peer of localInfo.peers) {
    const result = await control(peer, { reset: true });
    expect(result.targetId).toBe(peer.targetId);
  }
});

test("SPA local boots, navigates, selects a machine-grouped target, and reuses renderers", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const requests = trackRequests(page);
  const primary = peerByLabel("alpha-local");
  await signIn(page, "/local");

  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page).toHaveURL(/\/local/);
  await expect(page).toHaveURL(new RegExp(`session=${LOCAL_PRIMARY_SESSION_ID}`));
  await expect(page).toHaveTitle(/Local chat · alpha-local/);
  const boot = JSON.parse((await page.locator("#hanse-boot").textContent()) ?? "{}") as {
    route?: { id?: string };
    chrome?: { active?: string; title?: string };
  };
  expect(boot.route?.id).toBe("local");
  expect(boot.chrome?.active).toBe("local");
  await expect(page.locator("#sidebar-nav a[data-nav-id='local']")).toHaveClass(/is-active/);
  await expect(page.locator("#sidebar-nav a[data-nav-id='local']")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator("#breadcrumb-host")).toContainText("Local");
  await expect(page.locator("#breadcrumb-host")).toContainText("alpha-local");
  await expect(page.locator("#breadcrumb-host span[aria-current='page']")).toHaveText(
    "alpha-local",
  );

  const selector = page.locator("[data-chat-target-select]");
  await expect(selector).toHaveCount(1);
  await expect(selector).toContainText("alpha-local");
  const dialog = await openTargetDialog(page, selector);
  await expect(dialog.locator(".target-group__label")).toHaveText(["machine-a", "machine-b"]);
  await expect(dialog.locator('[role="option"] .target-option__label')).toHaveText([
    "alpha-local",
    "beta-local",
  ]);
  await dialog.locator(`[role="option"][data-value=${JSON.stringify(primary.targetId)}]`).click();
  await expect(dialog).not.toBeVisible();

  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-stream", "live");
  await expect(page.locator("[data-chat-sessions-rail]")).toContainText("Local alpha session");
  await expect(page.locator("[data-chat-sessions-rail]")).toContainText("Local busy session");
  await expect(
    page.locator(
      `.session-item[data-session-id="${LOCAL_PRIMARY_SESSION_ID}"] .session-item__status`,
    ),
  ).toContainText("Subagent: Local child session");
  await expect(
    page.locator(`.session-item[data-session-id="${LOCAL_BUSY_SESSION_ID}"] .session-item__status`),
  ).toHaveText("Working");
  await page
    .locator(`.session-node[data-session-id="${LOCAL_PRIMARY_SESSION_ID}"] .session-chevron`)
    .first()
    .click();
  await expect(
    page.locator(`.session-item[data-session-id="${LOCAL_CHILD_SESSION_ID}"]`),
  ).toBeVisible();

  await expect(page.getByText("Hello from the local synthetic fixture.")).toBeVisible();
  await expect(page.getByText("Local assistant reply.", { exact: true })).toBeVisible();
  const group = page.locator("details.chat-work-group");
  await expect(group).toHaveCount(1);
  await group.locator("summary").click();
  const reasoning = page.locator('[data-part-type="reasoning"]');
  await expect(reasoning).toBeVisible();
  await reasoning.locator("summary").click();
  await expect(reasoning).toContainText("Local reasoning detail.");
  const editTool = page.locator('[data-tool="edit"]');
  await expect(editTool).toBeVisible();
  await editTool.locator("summary").click();
  await expect(page.locator("[data-diff-view]")).toBeVisible();
  await expect(page.locator('[data-part-type="file"]')).toBeVisible();
  await expect(page.locator('[data-part-type="mystery"]')).toBeVisible();

  await assertNoLocalOnlyForbiddenControls(page);
  assertLocalNetworkClean(requests);
  expectNoPageErrors(errors);
});

test("SPA local answers questions and permissions manually", async ({ page }) => {
  const errors = collectPageErrors(page);
  const requests = trackRequests(page);
  const primary = peerByLabel("alpha-local");
  await signIn(page, "/local");
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await control(primary, {
    question: {
      id: "q_local_e2e",
      sessionID: LOCAL_PRIMARY_SESSION_ID,
      questions: [
        {
          header: "Local question",
          question: "Continue with the local fixture?",
          options: [
            { label: "Yes", description: "" },
            { label: "No", description: "" },
          ],
          multiple: false,
          custom: true,
        },
      ],
    },
  });
  const questionDock = page.locator("[data-chat-prompt-dock][data-prompt-kind='question']");
  await expect(questionDock).toBeVisible();
  await expect(questionDock).toContainText("Continue with the local fixture?");
  await page.locator('[data-question-option][data-label="Yes"]').click();
  await page.locator("[data-question-primary]").click();
  await expect(page.locator("[data-chat-prompt-dock]")).toHaveCount(0);
  const questionReply = requests.find(
    (request) => request.method === "POST" && request.url.includes("/questions/q_local_e2e/reply"),
  );
  expect(questionReply).toBeDefined();
  expect(JSON.parse(questionReply?.body ?? "{}")).toEqual({
    source: "v1",
    answers: [["Yes"]],
  });

  await control(primary, {
    permission: {
      id: "p_local_e2e",
      sessionID: LOCAL_PRIMARY_SESSION_ID,
      permission: "bash",
      patterns: ["echo local"],
      always: ["echo local"],
      metadata: { command: "echo local" },
    },
  });
  const permissionDock = page.locator("[data-chat-prompt-dock][data-prompt-kind='permission']");
  await expect(permissionDock).toBeVisible();
  await expect(permissionDock).toContainText("echo local");
  await page.locator("[data-permission-once]").click();
  await expect(page.locator("[data-chat-prompt-dock]")).toHaveCount(0);
  const permissionReply = requests.find(
    (request) =>
      request.method === "POST" && request.url.includes("/permissions/p_local_e2e/reply"),
  );
  expect(permissionReply).toBeDefined();
  expect(JSON.parse(permissionReply?.body ?? "{}")).toEqual({
    source: "v1",
    reply: "once",
  });
  const state = await peerState(primary);
  expect(state.questions).toEqual([]);
  expect(state.permissions).toEqual([]);

  await assertNoLocalOnlyForbiddenControls(page);
  assertLocalNetworkClean(requests);
  expectNoPageErrors(errors);
});

test("SPA local sends a prompt with 202 and renders streamed message and part updates", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const requests = trackRequests(page);
  const primary = peerByLabel("alpha-local");
  await signIn(page, "/local");
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("#chat-shell")).toHaveAttribute("data-chat-stream", "live");
  await expect(
    page.locator(`.session-item[data-session-id="${LOCAL_PRIMARY_SESSION_ID}"]`),
  ).toHaveClass(/is-active/);

  const input = page.locator("[data-chat-composer-input]");
  await input.fill("Local prompt from e2e");
  await page.locator("[data-chat-send]").click();
  await expect(page.getByText("Local prompt from e2e")).toBeVisible();
  await expect(page.locator('[data-message-id="msg_local_reply_1"]')).toContainText(
    "Local synthetic reply. Streamed local update.",
    { timeout: 10_000 },
  );
  const send = requests.find(
    (request) =>
      request.method === "POST" &&
      request.url.includes(
        `/api/local/targets/${primary.targetId}/sessions/${LOCAL_PRIMARY_SESSION_ID}/messages?async=1`,
      ),
  );
  expect(send).toBeDefined();
  expect(send?.url).not.toContain("project=");
  expect(JSON.parse(send?.body ?? "{}")).toEqual({ text: "Local prompt from e2e" });
  const state = await peerState(primary);
  const rpcRequests = state.requests as Array<{ method?: string }>;
  expect(rpcRequests.some((entry) => entry.method === "messages.send")).toBe(true);

  await assertNoLocalOnlyForbiddenControls(page);
  assertLocalNetworkClean(requests);
  expectNoPageErrors(errors);
});

test("SPA local creates a session and aborts the busy turn", async ({ page }) => {
  const errors = collectPageErrors(page);
  const requests = trackRequests(page);
  const primary = peerByLabel("alpha-local");
  await signIn(page, "/local");
  await expect(page.locator("#chat-shell")).toHaveCount(1);

  await page.locator("[data-chat-new-session]").click();
  await expect(page).toHaveURL(/session=ses_localcreated1/);
  await expect(page.locator(`.session-node[data-session-id="ses_localcreated1"]`)).toBeVisible();
  const create = requests.find(
    (request) =>
      request.method === "POST" &&
      request.url.includes(`/api/local/targets/${primary.targetId}/sessions`),
  );
  expect(create).toBeDefined();

  await page.locator(`.session-item[data-session-id="${LOCAL_BUSY_SESSION_ID}"]`).click();
  await expect(page).toHaveURL(new RegExp(`session=${LOCAL_BUSY_SESSION_ID}`));
  await expect(page.locator("[data-chat-abort]")).toBeVisible({ timeout: 10_000 });
  await page.locator("[data-chat-abort]").click();
  await expect(page.locator("[data-chat-abort]")).toHaveCount(0, { timeout: 10_000 });
  const abort = requests.find(
    (request) =>
      request.method === "POST" &&
      request.url.includes(
        `/api/local/targets/${primary.targetId}/sessions/${LOCAL_BUSY_SESSION_ID}/abort`,
      ),
  );
  expect(abort).toBeDefined();
  const state = await peerState(primary);
  expect((state.statuses as Record<string, { type?: string }>)[LOCAL_BUSY_SESSION_ID]?.type).toBe(
    "idle",
  );

  await assertNoLocalOnlyForbiddenControls(page);
  assertLocalNetworkClean(requests);
  expectNoPageErrors(errors);
});

test("SPA local shows offline state when the peer disconnects and recovers on reconnect", async ({
  page,
}) => {
  test.setTimeout(45_000);
  const errors = collectPageErrors(page);
  const requests = trackRequests(page);
  const primary = peerByLabel("alpha-local");
  await signIn(page, "/local");
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator("[data-chat-composer-input]")).toBeEnabled();
  await expect(page.locator("[data-local-offline]")).toHaveCount(0);

  await control(primary, { offline: true });
  await expect(page.locator("[data-local-offline]").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-local-offline-label]")).toHaveText("Offline");
  await expect(page.getByText("alpha-local is offline", { exact: false })).toBeVisible();
  await expect(page.locator("[data-chat-composer-input]")).toBeDisabled();
  await expect(page.locator("[data-chat-send]")).toBeDisabled();

  const online = await control(primary, { online: true });
  expect(online.targetId).toBe(primary.targetId);
  await expect(page.locator("[data-local-offline]")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-chat-composer-input]")).toBeEnabled();

  await assertNoLocalOnlyForbiddenControls(page);
  assertLocalNetworkClean(requests);
  expectNoPageErrors(
    errors.filter(
      // Chromium may report the expected local SSE 503 while the target is offline.
      (error) => !/503|Service Unavailable/i.test(error),
    ),
  );
});

test("existing managed /chat workspace still boots beside /local", async ({ page }) => {
  const errors = collectPageErrors(page);
  await signIn(page, `/chat?app=alpha&project=${PROJECT_ONE}&session=ses_e2ealpha`);
  await expect(page.locator("#chat-shell")).toHaveCount(1);
  await expect(page.locator('[data-message-id="msg_e2e_user"]')).toContainText(
    "Hello from the synthetic E2E fixture.",
  );
  await expect(page.locator("[data-chat-context-toggle]")).toBeVisible();
  await expect(page.locator("[data-session-delete]").first()).toBeAttached();
  expectNoPageErrors(errors);
});
