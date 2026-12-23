import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api.js";
import {
  type CatalogPickerProvider,
  MODEL_CATALOG_PROVIDERS_PATH,
  type ModelCatalogProvidersResponse,
} from "../model-catalog.js";
import type { SettingsLabelsProps } from "../settings-types.js";
import SettingsProviderPicker from "./SettingsProviderPicker.vue";

const mocks = vi.hoisted(() => ({
  apiQuery: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, apiQuery: mocks.apiQuery };
});

const LABELS: SettingsLabelsProps["pickers"] = {
  chooseModel: "Choose model",
  modelDialogTitle: "Choose a model",
  providerLabel: "Provider",
  searchProviders: "Search providers",
  searchModels: "Search models",
  manualEntry: "Enter manually",
  noProviders:
    "No providers have a configured credential at this scope. Add a provider key below or enter the model manually.",
  noModels: "No models found for this provider.",
  unavailable: "The model catalog is unavailable. Only custom providers are shown.",
  loading: "Loading...",
  retry: "Retry",
  browseProviders: "Browse providers",
  providerDialogTitle: "Choose a provider",
  customBadge: "Custom",
  contextWindow: "Context",
  attachments: "Attachments",
  tools: "Tools",
  reasoning: "Reasoning",
  close: "Close",
};

function provider(
  id: string,
  name: string,
  source: CatalogPickerProvider["source"] = "catalog",
): CatalogPickerProvider {
  return { id, name, source };
}

function response(
  providers: readonly CatalogPickerProvider[],
  status: ModelCatalogProvidersResponse["status"] = "fresh",
): ModelCatalogProvidersResponse {
  return { status, updatedAt: null, providers };
}

const mountedWrappers: VueWrapper[] = [];

interface MountedPicker {
  readonly wrapper: VueWrapper;
  readonly selects: string[];
  readonly closes: number[];
}

function mountPicker(
  options: { open?: boolean; existingProviderIds?: readonly string[] } = {},
): MountedPicker {
  const pinia = createPinia();
  setActivePinia(pinia);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const selects: string[] = [];
  const closes: number[] = [];
  const wrapper = mount(SettingsProviderPicker, {
    props: {
      open: options.open ?? true,
      labels: LABELS,
      existingProviderIds: options.existingProviderIds ?? [],
    },
    attrs: {
      onSelect: (id: string) => selects.push(id),
      onClose: () => closes.push(1),
    },
    global: { plugins: [pinia, [VueQueryPlugin, { queryClient }]] },
    attachTo: document.body,
  });
  mountedWrappers.push(wrapper);
  return { wrapper, selects, closes };
}

async function flushAll(): Promise<void> {
  await flushPromises();
  await flushPromises();
}

beforeEach(() => {
  mocks.apiQuery.mockReset();
  document.body.innerHTML = "";
  mountedWrappers.length = 0;
});

afterEach(() => {
  for (const wrapper of mountedWrappers) {
    if (wrapper.exists()) {
      wrapper.unmount();
    }
  }
  document.body.innerHTML = "";
});

describe("SettingsProviderPicker", () => {
  it("fetches lazily when opened and refetches on a later open", async () => {
    mocks.apiQuery.mockResolvedValue(response([provider("deepseek", "DeepSeek")]));
    const { wrapper } = mountPicker({ open: false });

    expect(mocks.apiQuery).not.toHaveBeenCalled();
    expect(wrapper.get("dialog").attributes("open")).toBeUndefined();

    await wrapper.setProps({ open: true });
    await flushAll();
    expect(mocks.apiQuery).toHaveBeenCalledWith(MODEL_CATALOG_PROVIDERS_PATH);

    await wrapper.setProps({ open: false });
    await wrapper.setProps({ open: true });
    await flushAll();
    expect(
      mocks.apiQuery.mock.calls.filter(([path]) => path === MODEL_CATALOG_PROVIDERS_PATH),
    ).toHaveLength(2);
  });

  it("merges catalog and existing ids without duplicates, keeps catalog/custom names, and shows a Custom badge", async () => {
    mocks.apiQuery.mockResolvedValue(
      response([
        provider("deepseek", "DeepSeek", "catalog"),
        provider("e2e-llm", "E2E LLM", "custom"),
        provider("deepseek", "Duplicate name", "custom"),
      ]),
    );
    const { wrapper } = mountPicker({
      existingProviderIds: ["deepseek", "local-only", "local-only"],
    });
    await flushAll();

    const options = wrapper.findAll('[role="option"]');
    expect(options).toHaveLength(3);
    expect(options[0]?.text()).toContain("DeepSeek");
    expect(options[0]?.text()).toContain("deepseek");
    expect(options[0]?.text()).not.toContain(LABELS.customBadge);
    expect(options[1]?.text()).toContain("E2E LLM");
    expect(options[1]?.text()).toContain("e2e-llm");
    expect(options[1]?.text()).toContain(LABELS.customBadge);
    expect(options[2]?.text()).toContain("local-only");
    expect(options[2]?.text()).not.toContain(LABELS.customBadge);
    expect(wrapper.text()).not.toContain("Duplicate name");
  });

  it("filters providers case-insensitively and selects with mouse or keyboard", async () => {
    mocks.apiQuery.mockResolvedValue(
      response([
        provider("deepseek", "DeepSeek", "catalog"),
        provider("e2e-llm", "E2E LLM", "custom"),
      ]),
    );
    const { wrapper, selects } = mountPicker();
    await flushAll();

    const input = wrapper.get('[role="combobox"]');
    const listbox = wrapper.get('[role="listbox"]');
    expect(input.attributes("aria-expanded")).toBe("true");
    expect(input.attributes("aria-controls")).toBe(listbox.attributes("id"));
    expect(input.attributes("aria-activedescendant")).toBe(
      wrapper.get('[role="option"]').attributes("id"),
    );
    expect(wrapper.findAll('[role="option"]')[0]?.attributes("aria-selected")).toBe("true");

    await input.setValue("LLM");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(wrapper.get('[role="option"]').text()).toContain("E2E LLM");

    await input.setValue("DEEP");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(wrapper.get('[role="option"]').text()).toContain("DeepSeek");

    await input.setValue("");
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "Enter" });
    expect(selects).toEqual(["e2e-llm"]);

    await wrapper.findAll('[role="option"]')[0]?.trigger("click");
    expect(selects).toEqual(["e2e-llm", "deepseek"]);
  });

  it("shows loading, error with Retry, empty, and unavailable states", async () => {
    mocks.apiQuery.mockReturnValue(new Promise(() => undefined));
    const loading = mountPicker();
    await flushPromises();
    expect(loading.wrapper.get('[role="status"]').text()).toContain("Loading...");

    let attempt = 0;
    mocks.apiQuery.mockImplementation(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new ApiError("Catalog failed", 503));
      }
      return Promise.resolve(response([provider("deepseek", "DeepSeek")]));
    });
    const failure = mountPicker();
    await flushAll();
    expect(failure.wrapper.get('[role="alert"]').text()).toContain("Catalog failed");
    await failure.wrapper.get('[role="alert"] button').trigger("click");
    await flushAll();
    expect(failure.wrapper.findAll('[role="option"]')).toHaveLength(1);

    mocks.apiQuery.mockResolvedValue(response([]));
    const empty = mountPicker();
    await flushAll();
    expect(empty.wrapper.text()).toContain(LABELS.noProviders);

    mocks.apiQuery.mockResolvedValue(
      response([provider("e2e-llm", "E2E LLM", "custom")], "unavailable"),
    );
    const unavailable = mountPicker();
    await flushAll();
    expect(unavailable.wrapper.text()).toContain(LABELS.unavailable);
    expect(unavailable.wrapper.get('[role="option"]').text()).toContain("E2E LLM");
  });

  it("focuses search, closes on Escape/backdrop, and restores focus", async () => {
    mocks.apiQuery.mockResolvedValue(response([provider("deepseek", "DeepSeek")]));
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    const first = mountPicker();
    await flushAll();
    expect(document.activeElement).toBe(first.wrapper.get('[role="combobox"]').element);

    await first.wrapper.get('[role="combobox"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(first.closes).toHaveLength(1);
    expect(first.wrapper.get("dialog").attributes("open")).toBeUndefined();
    expect(document.activeElement).toBe(trigger);

    trigger.focus();
    const second = mountPicker();
    await flushAll();
    await second.wrapper.get("dialog").trigger("click");
    await flushPromises();
    expect(second.closes).toHaveLength(1);
    expect(document.activeElement).toBe(trigger);
  });
});
