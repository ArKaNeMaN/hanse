import { defineConfig } from "@playwright/test";

const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);

const token = "test-operator-token";
const reuseExistingServer = process.env.HANSE_E2E_REUSE === "1";

function fixtureEnv(port: number, extra: Record<string, string> = {}) {
  return {
    ...baseEnv,
    HANSE_E2E_PORT: String(port),
    HANSE_E2E_TOKEN: token,
    ...extra,
  };
}

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env.CI === "true",
  timeout: 30_000,
  expect: { timeout: 7_500 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    },
  },
  projects: [
    {
      name: "spa",
      testMatch: [
        "**/overview.spec.ts",
        "**/spa-overview.spec.ts",
        "**/projects.spec.ts",
        "**/spa-projects.spec.ts",
        "**/project.spec.ts",
        "**/spa-project.spec.ts",
        "**/handoffs.spec.ts",
        "**/spa-handoffs.spec.ts",
        "**/ssh.spec.ts",
        "**/spa-ssh.spec.ts",
        "**/settings.spec.ts",
        "**/spa-settings.spec.ts",
        "**/skills.spec.ts",
        "**/spa-skills.spec.ts",
        "**/spa-skill-sources.spec.ts",
        "**/app.spec.ts",
        "**/spa-app.spec.ts",
        "**/terminal.spec.ts",
        "**/spa-terminal.spec.ts",
        "**/chat.spec.ts",
        "**/spa-chat.spec.ts",
        "**/spa-local.spec.ts",
        "**/spa-sidebar-controls.spec.ts",
        "**/spa-sidebar-swipe.spec.ts",
        "**/auth.spec.ts",
        "**/error.spec.ts",
      ],
      use: { baseURL: "http://127.0.0.1:4310" },
    },
  ],
  webServer: [
    {
      command: "node --import tsx e2e/support/server.ts",
      url: "http://127.0.0.1:4310/healthz",
      reuseExistingServer,
      // The fixture seeds a DB and several git repos; on a loaded or cold runner startup can take
      // well over a minute, so allow a generous window instead of aborting the whole run.
      timeout: 180_000,
      env: fixtureEnv(4310),
    },
  ],
});
