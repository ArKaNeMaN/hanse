import { describe, expect, it } from "vitest";
import { buildTelegramLink, formatNotificationBody } from "../src/notifications/telegram/format.js";

describe("Telegram localization", () => {
  it("localizes product wrappers while preserving payload data", () => {
    expect(
      formatNotificationBody(
        {
          kind: "turn_completed",
          projectName: "Demo",
          appName: "api",
          sessionTitle: "Fix login",
          answer: "Готово",
          includeAnswer: false,
        },
        { locale: "ru", fallbackLocale: "en" },
      ),
    ).toBe("Demo / api\nFix login\n\nГотово");
    expect(
      formatNotificationBody(
        {
          kind: "turn_completed",
          projectName: "Demo",
          appName: "api",
          sessionTitle: "Fix login",
          answer: "secret",
          includeAnswer: false,
        },
        { locale: "ru", fallbackLocale: "en" },
      ),
    ).toBe("Demo / api\nFix login\n\nГотово");
    expect(
      formatNotificationBody(
        {
          kind: "permission",
          projectName: "Demo",
          appName: "api",
          permission: "Run command",
          tool: "bash",
          command: "ls -la",
        },
        { locale: "ru", fallbackLocale: "en" },
      ),
    ).toContain("требуется разрешение");
    expect(
      formatNotificationBody(
        {
          kind: "permission",
          projectName: "Demo",
          appName: "api",
          permission: "Run command",
          tool: "bash",
          command: "ls -la",
        },
        { locale: "ru", fallbackLocale: "en" },
      ),
    ).toContain("ls -la");
  });

  it("localizes link labels and falls back to English", () => {
    expect(
      buildTelegramLink({
        publicBaseUrl: "https://hanse.test",
        projectId: "p",
        appKey: "api",
        sessionId: "s",
        locale: "ru",
        fallbackLocale: "en",
      }),
    ).toMatchObject({ text: "Открыть сессию" });
    expect(
      buildTelegramLink({
        publicBaseUrl: "https://hanse.test",
        projectId: "p",
        appKey: "api",
        locale: "en",
        fallbackLocale: "ru",
      }),
    ).toMatchObject({ text: "Open app" });
  });
});
