import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  chooseTargetOption,
  openTargetSelector,
  targetOptionLabels,
} from "../../test/ui/target-selector.js";
import { ApiError } from "../api.js";
import { useToastStore } from "../stores/toasts.js";
import SettingsInterfaceSection from "./SettingsInterfaceSection.vue";

const mocks = vi.hoisted(() => ({
  apiMutation: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiMutation: mocks.apiMutation };
});

function settings(
  overrides: Partial<{
    locale: string;
    fallbackLocale: string;
    fontInterface: string;
    fontCode: string;
    codeLigatures: boolean;
  }> = {},
) {
  return {
    locale: "en",
    fallbackLocale: "en",
    fontInterface: "current",
    fontCode: "current",
    codeLigatures: false,
    ...overrides,
  };
}

describe("SettingsInterfaceSection", () => {
  beforeEach(() => {
    mocks.apiMutation.mockReset();
    setActivePinia(createPinia());
  });

  it("disables ligatures unless Fira Code is selected and localizes labels", async () => {
    const wrapper = mount(SettingsInterfaceSection, {
      props: { settings: settings() },
    });
    expect(wrapper.get("#interface-locale").text()).toContain("English");
    const localeDialog = await openTargetSelector(wrapper, "#interface-locale");
    expect(targetOptionLabels(localeDialog)).toEqual(["English", "Русский"]);
    await localeDialog.trigger("keydown", { key: "Escape" });
    expect(wrapper.get("#interface-code-font").text()).toContain("Current system");
    expect(wrapper.get('input[name="code_ligatures"]').attributes("disabled")).toBeDefined();

    await chooseTargetOption(wrapper, "#interface-code-font", "Fira Code");
    expect(wrapper.get("#interface-code-font").text()).toContain("Fira Code");
    expect(wrapper.get('input[name="code_ligatures"]').attributes("disabled")).toBeUndefined();
  });

  it("saves changed interface preferences through the settings API", async () => {
    mocks.apiMutation.mockResolvedValue({ ok: true });
    const wrapper = mount(SettingsInterfaceSection, {
      props: {
        settings: settings({
          locale: "ru",
          fontCode: "fira-code",
          codeLigatures: true,
        }),
      },
    });

    await chooseTargetOption(wrapper, "#interface-locale", "English");
    await chooseTargetOption(wrapper, "#interface-font", "System UI");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: { scope: "global", key: "ui.locale", action: "set", value: "en" },
    });
    expect(mocks.apiMutation).toHaveBeenCalledWith("/api/settings", {
      json: { scope: "global", key: "ui.font_interface", action: "set", value: "system-ui" },
    });
    expect(mocks.apiMutation).toHaveBeenCalledTimes(2);
  });

  it("shows API errors as an error toast", async () => {
    const toasts = useToastStore();
    mocks.apiMutation.mockRejectedValue(new ApiError("Cannot save", 400));
    const wrapper = mount(SettingsInterfaceSection, {
      props: { settings: settings({ locale: "ru" }) },
    });
    await chooseTargetOption(wrapper, "#interface-locale", "English");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(toasts.toasts.at(-1)).toMatchObject({ message: "Cannot save", tone: "error" });
  });
});
