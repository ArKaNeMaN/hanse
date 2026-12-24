import { afterEach, describe, expect, it } from "vitest";
import { absoluteTime, timeAgo } from "./format.js";
import { applyUiLocale } from "./i18n/index.js";

afterEach(async () => {
  await applyUiLocale("en", "en");
});

describe("format helpers", () => {
  it("formats relative time and absolute time in English", () => {
    const now = new Date("2026-01-02T12:05:00.000Z");
    expect(timeAgo("2026-01-02T12:04:30.000Z", now)).toBe("just now");
    expect(timeAgo("2026-01-02T12:00:00.000Z", now)).toBe("5 minutes ago");
    expect(timeAgo("2026-01-01T12:00:00.000Z", now)).toBe("yesterday");
    expect(timeAgo("not-a-date", now)).toBe("unknown");
    expect(absoluteTime("2026-01-02T12:05:00.000Z")).toMatch(/2026/);
  });

  it("formats relative and absolute time in Russian", async () => {
    await applyUiLocale("ru", "en");
    const now = new Date("2026-01-02T12:05:00.000Z");
    expect(timeAgo("2026-01-02T12:04:30.000Z", now)).toBe("только что");
    expect(timeAgo("2026-01-02T12:00:00.000Z", now)).toBe("5 минут назад");
    expect(timeAgo("2026-01-02T11:05:00.000Z", now)).toBe("1 час назад");
    expect(timeAgo("2026-01-01T12:00:00.000Z", now)).toBe("вчера");
    expect(timeAgo("not-a-date", now)).toBe("неизвестно");
    expect(absoluteTime("2026-01-02T12:05:00.000Z")).toMatch(/янв/);
  });
});
