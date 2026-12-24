import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashValue } from "../src/settings/hash.js";
import {
  launchEffectiveSettings,
  SettingsService,
  SettingsValidationError,
} from "../src/settings/index.js";
import { openDatabase, runMigrations } from "../src/store/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function fixture(): SettingsService {
  const dir = mkdtempSync(path.join(tmpdir(), "hanse-i18n-settings-"));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, "coordinator.db"));
  runMigrations(db);
  return new SettingsService({ db, secretKey: randomBytes(32) });
}

describe("UI preference settings", () => {
  it("defaults to en/en/current/false and keeps launch hash unaffected", () => {
    const service = fixture();
    const prefs = service.uiPreferences();
    expect(prefs).toEqual({
      locale: "en",
      fallbackLocale: "en",
      fontInterface: "current",
      fontCode: "current",
      codeLigatures: false,
    });
    const before = service.resolve({});
    service.set("global", {}, "ui.locale", "ru", "owner");
    service.set("global", {}, "ui.fallback_locale", "en", "owner");
    service.set("global", {}, "ui.font_code", "fira-code", "owner");
    service.set("global", {}, "ui.code_ligatures", true, "owner");
    const after = service.resolve({});
    expect(service.uiPreferences()).toMatchObject({
      locale: "ru",
      fallbackLocale: "en",
      fontCode: "fira-code",
      codeLigatures: true,
    });
    expect(hashValue(launchEffectiveSettings(before.effective))).toBe(
      hashValue(launchEffectiveSettings(after.effective)),
    );
    expect(launchEffectiveSettings(after.effective)).not.toHaveProperty("ui");
  });

  it("rejects non-global writes and invalid values", () => {
    const service = fixture();
    expect(() => service.set("project", { projectId: "p" }, "ui.locale", "ru", "owner")).toThrow(
      SettingsValidationError,
    );
    expect(() => service.set("global", {}, "ui.locale", "de", "owner")).toThrow(
      SettingsValidationError,
    );
    expect(() => service.set("global", {}, "ui.font_interface", "comic-sans", "owner")).toThrow(
      SettingsValidationError,
    );
    expect(() => service.clear("global", {}, "ui.locale", "owner")).toThrow(
      SettingsValidationError,
    );
  });

  it("resolves Telegram locale hierarchically with en default and fallback", () => {
    const service = fixture();
    expect(service.resolve({}).effective.notifications.telegram.locale.value).toBe("en");
    service.set("project", { projectId: "p" }, "notifications.telegram.locale", "ru", "owner");
    const resolved = service.resolve({ projectId: "p" });
    expect(resolved.effective.notifications.telegram.locale.value).toBe("ru");
    expect(hashValue(launchEffectiveSettings(resolved.effective))).not.toContain("telegram.locale");
  });
});
