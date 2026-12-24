import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineComponent, h } from "vue";
import { escapeHtml, hasMessage, t } from "../../src/i18n/server.js";
import { DEFAULT_UI_LOCALE, localeChain } from "../../src/shared/i18n/locale.js";
import { pluralIndex } from "../../src/shared/i18n/plural.js";
import { applyUiLocale, currentUiLocale, i18n, translate } from "./index.js";

describe("shared/plural", () => {
  it("selects Russian CLDR forms", () => {
    expect(pluralIndex("ru", 0, 4)).toBe(2);
    expect(pluralIndex("ru", 1, 4)).toBe(0);
    expect(pluralIndex("ru", 2, 4)).toBe(1);
    expect(pluralIndex("ru", 5, 4)).toBe(2);
    expect(pluralIndex("ru", 21, 4)).toBe(0);
    expect(pluralIndex("ru", 111, 4)).toBe(2);
    expect(pluralIndex("ru", 1.5, 4)).toBe(3);
    expect(pluralIndex("en", 1, 2)).toBe(0);
    expect(pluralIndex("en", 2, 2)).toBe(1);
  });

  it("dedupes the configured fallback chain", () => {
    expect(localeChain("ru", "en")).toEqual(["ru", "en"]);
    expect(localeChain("ru", "ru")).toEqual(["ru"]);
  });
});

describe("server translator", () => {
  it("interpolates and keeps the raw key as final fallback", () => {
    expect(t("en", "does.not.exist")).toBe("does.not.exist");
    expect(t("en", "route.overview.title")).toBe("Fleet overview");
    expect(t("ru", "route.overview.title", undefined, undefined, "en")).toBe("Обзор");
    expect(escapeHtml("<a>&\"'")).toBe("&lt;a&gt;&amp;&quot;&#39;");
  });

  it("falls back through the configured locale then raw key", () => {
    expect(t("ru", "static.openOverview", undefined, undefined, "en")).toBe("Открыть обзор");
    expect(hasMessage("ru", "route.projects.title")).toBe(true);
  });
});

describe("client i18n", () => {
  beforeEach(async () => {
    await applyUiLocale("en", "en");
  });

  afterEach(async () => {
    await applyUiLocale(DEFAULT_UI_LOCALE, DEFAULT_UI_LOCALE);
  });

  it("switches to Russian and sets document language", async () => {
    await applyUiLocale("ru", "en");
    expect(currentUiLocale()).toBe("ru");
    expect(document.documentElement.lang).toBe("ru");
    expect(document.documentElement.dir).toBe("ltr");
  });

  it("uses the Russian plural rules and configures only the selected fallback", async () => {
    await applyUiLocale("ru", "en");
    expect(i18n.global.fallbackLocale.value).toEqual(["en"]);
    expect(translate("common.shell.projectApps", { name: "Demo", count: 2 }, 2)).toBe(
      "Demo, 2 приложения",
    );
    expect(translate("common.shell.projectApps", { name: "Demo", count: 5 }, 5)).toBe(
      "Demo, 5 приложений",
    );
    expect(t("ru", "common.shell.projectApps", { name: "Demo", count: 5 }, 5, "en")).toBe(
      "Demo, 5 приложений",
    );
  });

  it("disables implicit fallback when fallback equals the primary locale", async () => {
    await applyUiLocale("ru", "ru");
    expect(i18n.global.fallbackLocale.value).toEqual([]);
    expect(i18n.global.t("common.doesNotExist")).toBe("common.doesNotExist");
    await applyUiLocale("ru", "en");
    expect(i18n.global.fallbackLocale.value).toEqual(["en"]);
    expect(i18n.global.t("common.doesNotExist")).toBe("common.doesNotExist");
  });

  it("renders a component with the active locale", async () => {
    await applyUiLocale("ru", "en");
    const Component = defineComponent({
      setup() {
        return () => h("p", i18n.global.t("common.cancel"));
      },
    });
    const wrapper = mount(Component);
    expect(wrapper.text()).toBe("Отмена");
  });
});
