import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTargetOption } from "../../test/ui/target-selector.js";
import { ApiError } from "../api.js";
import type {
  CatalogPickerModel,
  CatalogPickerProvider,
  ModelPickerModelsResponse,
  ModelPickerProvidersResponse,
  ModelPickerTarget,
} from "../model-catalog.js";
import type { SettingsLabelsProps } from "../settings-types.js";
import SettingsModelPicker from "./SettingsModelPicker.vue";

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

const GLOBAL: ModelPickerTarget = { scope: "global", projectId: null, appKey: null };

function provider(
  id: string,
  name: string,
  source: CatalogPickerProvider["source"] = "catalog",
): CatalogPickerProvider {
  return { id, name, source };
}

function model(id: string, overrides: Partial<CatalogPickerModel> = {}): CatalogPickerModel {
  return {
    id,
    name: id,
    context: 128000,
    output: 8192,
    attachment: false,
    reasoning: false,
    toolCall: false,
    ...overrides,
  };
}

function providersResponse(
  providers: readonly CatalogPickerProvider[],
  status: ModelPickerProvidersResponse["status"] = "fresh",
): ModelPickerProvidersResponse {
  return { status, updatedAt: null, providers };
}

function modelsResponse(
  entry: CatalogPickerProvider,
  models: readonly CatalogPickerModel[],
  status: ModelPickerModelsResponse["status"] = "fresh",
): ModelPickerModelsResponse {
  return { status, updatedAt: null, provider: entry, models };
}

function mockPicker(
  providers: readonly CatalogPickerProvider[],
  modelsByProvider: Record<string, readonly CatalogPickerModel[]>,
  options: {
    status?: ModelPickerProvidersResponse["status"];
    modelsStatus?: ModelPickerModelsResponse["status"];
  } = {},
): void {
  mocks.apiQuery.mockImplementation((path: string) => {
    if (path.startsWith("/api/ui/model-picker/models?")) {
      const url = new URL(path, "http://example.test");
      const id = url.searchParams.get("provider") ?? "";
      const entry = providers.find((candidate) => candidate.id === id);
      if (entry === undefined) {
        return Promise.reject(new ApiError("not found", 404));
      }
      return Promise.resolve(
        modelsResponse(entry, modelsByProvider[id] ?? [], options.modelsStatus ?? "fresh"),
      );
    }
    if (path.startsWith("/api/ui/model-picker?")) {
      return Promise.resolve(providersResponse(providers, options.status ?? "fresh"));
    }
    return Promise.reject(new Error(`unexpected path ${path}`));
  });
}

const mountedWrappers: VueWrapper[] = [];

interface MountedPicker {
  readonly wrapper: VueWrapper;
  readonly selects: string[];
  readonly manuals: number[];
  readonly closes: number[];
}

function mountPicker(
  options: { open?: boolean; target?: ModelPickerTarget; currentValue?: string } = {},
): MountedPicker {
  const pinia = createPinia();
  setActivePinia(pinia);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const selects: string[] = [];
  const manuals: number[] = [];
  const closes: number[] = [];
  const wrapper = mount(SettingsModelPicker, {
    props: {
      open: options.open ?? true,
      target: options.target ?? GLOBAL,
      labels: LABELS,
      currentValue: options.currentValue ?? "",
    },
    attrs: {
      onSelect: (value: string) => selects.push(value),
      onManual: () => manuals.push(1),
      onClose: () => closes.push(1),
    },
    global: { plugins: [pinia, [VueQueryPlugin, { queryClient }]] },
    attachTo: document.body,
  });
  mountedWrappers.push(wrapper);
  return { wrapper, selects, manuals, closes };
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

describe("SettingsModelPicker", () => {
  it("does not fetch until open, then fetches providers and the selected provider models", async () => {
    mockPicker([provider("deepseek", "DeepSeek")], {
      deepseek: [model("deepseek-chat", { name: "DeepSeek Chat" })],
    });
    const { wrapper } = mountPicker({ open: false });

    expect(mocks.apiQuery).not.toHaveBeenCalled();
    expect(wrapper.get("dialog").attributes("open")).toBeUndefined();

    await wrapper.setProps({ open: true });
    await flushAll();

    expect(mocks.apiQuery).toHaveBeenCalledWith("/api/ui/model-picker?scope=global");
    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=global&provider=deepseek",
    );
    expect(wrapper.get("dialog").attributes("open")).toBe("");
    expect(wrapper.get('[role="option"]').text()).toContain("DeepSeek Chat");

    await wrapper.setProps({ open: false });
    await wrapper.setProps({ open: true });
    await flushAll();

    expect(
      mocks.apiQuery.mock.calls.filter(([path]) => path === "/api/ui/model-picker?scope=global"),
    ).toHaveLength(2);
  });

  it("uses the current provider when keyed and otherwise selects the first provider without overwriting the value", async () => {
    mockPicker([provider("deepseek", "DeepSeek"), provider("openai", "OpenAI")], {
      deepseek: [model("deepseek-chat")],
      openai: [model("gpt-4o")],
    });

    const present = mountPicker({ currentValue: "openai/gpt-4o" });
    await flushAll();

    expect(present.wrapper.get(".field .target-trigger .target-trigger__label").text()).toBe(
      "OpenAI",
    );
    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=global&provider=openai",
    );
    expect(present.selects).toEqual([]);

    const absent = mountPicker({ currentValue: "gone/model" });
    await flushAll();

    expect(absent.wrapper.get(".field .target-trigger .target-trigger__label").text()).toBe(
      "DeepSeek",
    );
    expect(absent.wrapper.text()).toContain("gone/model");
    expect(mocks.apiQuery).not.toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=global&provider=gone",
    );
    expect(absent.selects).toEqual([]);
  });

  it("filters models by name and id, renders metadata only for true capabilities, and supports keyboard selection", async () => {
    mockPicker([provider("deepseek", "DeepSeek")], {
      deepseek: [
        model("deepseek-chat", {
          name: "DeepSeek Chat",
          context: 128000,
          attachment: true,
          reasoning: true,
          toolCall: false,
        }),
        model("deepseek-reasoner", {
          name: "DeepSeek Reasoner",
          context: 64000,
          attachment: false,
          reasoning: true,
          toolCall: true,
        }),
      ],
    });
    const { wrapper, selects } = mountPicker();
    await flushAll();

    const input = wrapper.get('[role="combobox"]');
    const listbox = wrapper.get('[role="listbox"]');
    expect(wrapper.find(".field .target-trigger").exists()).toBe(true);
    expect(input.attributes("aria-expanded")).toBe("true");
    expect(input.attributes("aria-controls")).toBe(listbox.attributes("id"));
    expect(input.attributes("aria-activedescendant")).toBe(
      wrapper.get('[role="option"]').attributes("id"),
    );
    expect(listbox.element.tagName).toBe("UL");

    const options = wrapper.findAll('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[0]?.attributes("aria-selected")).toBe("true");
    expect(options[1]?.attributes("aria-selected")).toBe("false");
    expect(options[0]?.text()).toContain("DeepSeek Chat");
    expect(options[0]?.text()).toContain("deepseek-chat");
    expect(options[0]?.text()).toContain("Context 128000");
    expect(options[0]?.text()).toContain("Attachments");
    expect(options[0]?.text()).toContain("Reasoning");
    expect(options[0]?.text()).not.toContain("Tools");
    expect(options[1]?.text()).toContain("Tools");
    expect(options[1]?.text()).toContain("Reasoning");
    expect(options[1]?.text()).not.toContain("Attachments");

    await input.setValue("REASONER");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(wrapper.get('[role="option"]').text()).toContain("DeepSeek Reasoner");

    await input.setValue("chat");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
    expect(wrapper.get('[role="option"]').text()).toContain("DeepSeek Chat");

    await input.setValue("");
    const refreshed = wrapper.findAll('[role="option"]');
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.findAll('[role="option"]')[1]?.attributes("aria-selected")).toBe("true");
    await input.trigger("keydown", { key: "End" });
    expect(input.attributes("aria-activedescendant")).toBe(refreshed[1]?.attributes("id"));
    await input.trigger("keydown", { key: "Home" });
    expect(input.attributes("aria-activedescendant")).toBe(refreshed[0]?.attributes("id"));
    await input.trigger("keydown", { key: "ArrowUp" });
    await input.trigger("keydown", { key: "Enter" });

    expect(selects).toEqual(["deepseek/deepseek-reasoner"]);
  });

  it("emits the combined provider/model value when an option is clicked", async () => {
    mockPicker([provider("deepseek", "DeepSeek"), provider("e2e-llm", "E2E LLM", "custom")], {
      deepseek: [model("deepseek-chat", { name: "DeepSeek Chat" })],
      "e2e-llm": [model("e2e-model", { name: "E2E Model" })],
    });
    const { wrapper, selects } = mountPicker();
    await flushAll();

    await chooseTargetOption(wrapper, ".field .target-trigger", "E2E LLM");
    await flushAll();

    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=global&provider=e2e-llm",
    );
    await wrapper.get('[role="option"]').trigger("click");

    expect(selects).toEqual(["e2e-llm/e2e-model"]);
  });

  it("uses the target scope and project/app query keys", async () => {
    mockPicker([provider("deepseek", "DeepSeek")], {
      deepseek: [model("deepseek-chat")],
    });
    mountPicker({
      target: { scope: "app", projectId: "p1", appKey: "web" },
    });
    await flushAll();

    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker?scope=app&project=p1&app=web",
    );
    expect(mocks.apiQuery).toHaveBeenCalledWith(
      "/api/ui/model-picker/models?scope=app&project=p1&app=web&provider=deepseek",
    );
  });

  it("shows loading, error with Retry, empty, unavailable, and manual fallback states", async () => {
    mocks.apiQuery.mockReturnValue(new Promise(() => undefined));
    const loading = mountPicker();
    await flushPromises();
    expect(loading.wrapper.get('[role="status"]').text()).toContain("Loading...");

    let providerAttempt = 0;
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path.startsWith("/api/ui/model-picker/models?")) {
        return Promise.resolve(modelsResponse(provider("deepseek", "DeepSeek"), [model("m")]));
      }
      providerAttempt += 1;
      if (providerAttempt === 1) {
        return Promise.reject(new ApiError("Catalog down", 503));
      }
      return Promise.resolve(providersResponse([provider("deepseek", "DeepSeek")]));
    });
    const failure = mountPicker();
    await flushAll();
    expect(failure.wrapper.get('[role="alert"]').text()).toContain("Catalog down");
    await failure.wrapper.get('[role="alert"] button').trigger("click");
    await flushAll();
    expect(failure.wrapper.findAll('[role="option"]')).toHaveLength(1);

    mockPicker([], {});
    const empty = mountPicker();
    await flushAll();
    expect(empty.wrapper.text()).toContain(LABELS.noProviders);
    await empty.wrapper
      .findAll("button")
      .find((button) => button.text().includes(LABELS.manualEntry))
      ?.trigger("click");
    expect(empty.manuals).toHaveLength(1);

    mockPicker([provider("deepseek", "DeepSeek")], { deepseek: [] });
    const noModels = mountPicker();
    await flushAll();
    expect(noModels.wrapper.text()).toContain(LABELS.noModels);

    mockPicker(
      [provider("e2e-llm", "E2E LLM", "custom")],
      { "e2e-llm": [model("e2e-model", { name: "E2E Model", reasoning: true })] },
      { status: "unavailable", modelsStatus: "unavailable" },
    );
    const unavailable = mountPicker();
    await flushAll();
    expect(unavailable.wrapper.text()).toContain(LABELS.unavailable);
    expect(unavailable.wrapper.get('[role="option"]').text()).toContain("E2E Model");
  });

  it("shows a models error with Retry and keeps manual entry available", async () => {
    mocks.apiQuery.mockImplementation((path: string) => {
      if (path.startsWith("/api/ui/model-picker/models?")) {
        return Promise.reject(new ApiError("not found", 404));
      }
      return Promise.resolve(providersResponse([provider("deepseek", "DeepSeek")]));
    });
    const { wrapper } = mountPicker({ currentValue: "deepseek/deepseek-chat" });
    await flushAll();

    expect(wrapper.get('[role="alert"]').text()).toContain("not found");
    expect(wrapper.get('[role="alert"]').text()).toContain(LABELS.retry);
    expect(
      wrapper.findAll("button").some((button) => button.text().includes(LABELS.manualEntry)),
    ).toBe(true);
    expect(wrapper.text()).not.toContain(LABELS.noModels);
  });

  it("focuses the search combobox, closes on Escape or backdrop, and restores focus", async () => {
    mockPicker([provider("deepseek", "DeepSeek")], {
      deepseek: [model("deepseek-chat")],
    });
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
