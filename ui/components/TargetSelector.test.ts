import { type DOMWrapper, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import type { SelectorOption } from "../selector-types.js";
import type { Target, TargetSelectorConfig, TargetsProps } from "../target-types.js";
import TargetSelector from "./TargetSelector.vue";

function catalog(): TargetsProps {
  return {
    master: {
      projectId: "p-master",
      projectName: "Hanse",
      appKey: "master",
      kind: "master",
      master: true,
    },
    projects: [
      {
        id: "p1",
        name: "Alpha",
        apps: [
          {
            projectId: "p1",
            projectName: "Alpha",
            appKey: "web",
            kind: "default",
            master: false,
          },
          {
            projectId: "p1",
            projectName: "Alpha",
            appKey: "api",
            kind: "default",
            master: false,
          },
        ],
      },
      {
        id: "p2",
        name: "Beta",
        apps: [
          {
            projectId: "p2",
            projectName: "Beta",
            appKey: "web",
            kind: "default",
            master: false,
          },
        ],
      },
      { id: "p3", name: "Empty", apps: [] },
    ],
  };
}

interface MountOptions {
  config?: TargetSelectorConfig;
  current?: Target;
  currentLabel?: string;
  catalog?: TargetsProps | null | undefined;
  loading?: boolean;
  error?: string | null;
}

interface Mounted {
  readonly wrapper: VueWrapper;
  readonly changes: Target[];
  readonly retries: number[];
}

function mountSelector(options: MountOptions = {}): Mounted {
  const changes: Target[] = [];
  const retries: number[] = [];
  const wrapper = mount(TargetSelector, {
    props: {
      config: options.config ?? { mode: "scope", root: "global" },
      current: options.current ?? { kind: "global" },
      currentLabel: options.currentLabel ?? "Global",
      catalog: "catalog" in options ? options.catalog : catalog(),
      loading: options.loading ?? false,
      error: options.error ?? null,
    },
    attrs: {
      onChange: (target: Target) => changes.push(target),
      onRetry: () => {
        retries.push(1);
      },
    },
    attachTo: document.body,
  });
  return { wrapper, changes, retries };
}

async function openMenu(wrapper: VueWrapper): Promise<void> {
  await wrapper.get(".target-trigger").trigger("click");
  await flushPromises();
}

function optionByLabel(wrapper: VueWrapper, label: string): DOMWrapper<Element> {
  const found = wrapper
    .findAll('[role="option"]')
    .find((option) => option.find(".target-option__label").text() === label);
  if (found === undefined) {
    throw new Error(`Missing option: ${label}`);
  }
  return found;
}

function optionLabels(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('[role="option"]')
    .map((option) => option.find(".target-option__label").text());
}

describe("TargetSelector", () => {
  it("renders a dialog trigger and the scope tree with global, projects, and apps", async () => {
    const { wrapper } = mountSelector();
    const trigger = wrapper.get(".target-trigger");
    expect(trigger.attributes("aria-haspopup")).toBe("dialog");
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get(".target-trigger__label").text()).toBe("Global");

    await openMenu(wrapper);
    const dialog = wrapper.get("dialog");
    expect(trigger.attributes("aria-expanded")).toBe("true");
    expect(dialog.attributes("open")).toBe("");
    expect(dialog.element.tagName).toBe("DIALOG");
    expect(dialog.attributes("aria-modal")).toBe("true");
    expect(dialog.attributes("aria-label")).toBe("Choose target");

    const labels = optionLabels(wrapper);
    expect(labels).toContain("Global");
    expect(labels).toContain("Alpha");
    expect(labels).toContain("api");
    expect(labels).toContain("Beta");
    expect(labels).toContain("Empty");
    expect(labels.filter((label) => label === "web")).toHaveLength(2);

    const heading = wrapper.get(".target-group");
    expect(heading.attributes("aria-hidden")).toBe("true");
    expect(optionByLabel(wrapper, "Alpha").find(".target-option__initials").text()).toBe("AL");
    expect(optionByLabel(wrapper, "api").find(".target-option__initials").text()).toBe("AP");
    expect(wrapper.findAll(".target-divider--option")).toHaveLength(2);
  });

  it("emits project and app targets on selection and closes without navigating", async () => {
    const { wrapper, changes } = mountSelector();
    await openMenu(wrapper);

    await optionByLabel(wrapper, "Alpha").trigger("click");
    expect(changes).toEqual([{ kind: "project", projectId: "p1" }]);
    expect(wrapper.get("dialog").attributes("open")).toBeUndefined();

    await openMenu(wrapper);
    await optionByLabel(wrapper, "api").trigger("click");
    expect(changes[1]).toEqual({ kind: "app", projectId: "p1", appKey: "api" });
    expect(wrapper.findAll("a")).toHaveLength(0);
  });

  it("marks the current option selected and checks it", async () => {
    const { wrapper } = mountSelector({
      current: { kind: "project", projectId: "p2" },
      currentLabel: "Beta",
    });
    expect(wrapper.get(".target-trigger__label").text()).toBe("Beta");
    await openMenu(wrapper);

    const selected = optionByLabel(wrapper, "Beta");
    expect(selected.attributes("aria-selected")).toBe("true");
    expect(selected.find(".target-option__check").exists()).toBe(true);
    expect(optionByLabel(wrapper, "Alpha").attributes("aria-selected")).toBe("false");
  });

  it("renders the current label before the catalog resolves and after an error", () => {
    const variants: MountOptions[] = [
      { catalog: undefined, loading: true, currentLabel: "Beta" },
      { catalog: null, error: "Could not load targets", currentLabel: "Beta" },
      { catalog: undefined, currentLabel: "Beta" },
    ];
    for (const variant of variants) {
      const { wrapper } = mountSelector(variant);
      expect(wrapper.get(".target-trigger__label").text()).toBe("Beta");
    }
  });

  it("filters options and selects the active option with ArrowDown and Enter", async () => {
    const { wrapper, changes } = mountSelector();
    await openMenu(wrapper);

    const input = wrapper.get('[role="combobox"]');
    expect(input.attributes("aria-expanded")).toBe("true");
    expect(input.attributes("aria-autocomplete")).toBe("list");
    expect(input.attributes("aria-controls")).toBe(
      wrapper.get('[role="listbox"]').attributes("id"),
    );

    await input.setValue("api");
    expect(optionLabels(wrapper)).toEqual(["api"]);
    expect(input.attributes("aria-activedescendant")).toBe(
      wrapper.get('[role="option"]').attributes("id"),
    );

    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "Enter" });
    expect(changes).toEqual([{ kind: "app", projectId: "p1", appKey: "api" }]);
  });

  it("filters by project name and project / app text", async () => {
    const { wrapper } = mountSelector();
    await openMenu(wrapper);
    const input = wrapper.get('[role="combobox"]');

    await input.setValue("beta");
    expect(optionLabels(wrapper)).toEqual(["Beta", "web"]);
    expect(wrapper.text()).not.toContain("Alpha");

    await input.setValue("beta / web");
    expect(optionLabels(wrapper)).toEqual(["web"]);
  });

  it("moves to the last and first options with End and Home", async () => {
    const { wrapper, changes } = mountSelector();
    await openMenu(wrapper);
    let input = wrapper.get('[role="combobox"]');

    await input.trigger("keydown", { key: "End" });
    await input.trigger("keydown", { key: "Enter" });
    expect(changes[0]).toEqual({ kind: "project", projectId: "p3" });

    await openMenu(wrapper);
    input = wrapper.get('[role="combobox"]');
    await input.trigger("keydown", { key: "Home" });
    await input.trigger("keydown", { key: "Enter" });
    expect(changes[1]).toEqual({ kind: "global" });
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const { wrapper } = mountSelector();
    await openMenu(wrapper);
    const input = wrapper.get('[role="combobox"]').element as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    await wrapper.get('[role="combobox"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.get("dialog").attributes("open")).toBeUndefined();
    expect(document.activeElement).toBe(wrapper.get(".target-trigger").element);
  });

  it("closes when the dialog scrim is clicked", async () => {
    const { wrapper } = mountSelector();
    await openMenu(wrapper);

    await wrapper.get("dialog").trigger("click");
    await flushPromises();
    expect(wrapper.get("dialog").attributes("open")).toBeUndefined();
  });

  it("shows a loading state and keeps the trigger label", async () => {
    const { wrapper } = mountSelector({ catalog: null, loading: true });
    await openMenu(wrapper);
    expect(wrapper.text()).toContain("Loading targets…");
    expect(wrapper.find('[role="status"]').exists()).toBe(true);
    expect(wrapper.get(".target-trigger__label").text()).toBe("Global");
  });

  it("shows an error with Retry and emits retry", async () => {
    const { wrapper, retries } = mountSelector({ catalog: null, error: "Could not load targets" });
    await openMenu(wrapper);
    expect(wrapper.text()).toContain("Could not load targets");

    const retry = wrapper.findAll("button").find((button) => button.text().includes("Retry"));
    if (retry === undefined) {
      throw new Error("Missing Retry button");
    }
    await retry.trigger("click");
    expect(retries).toHaveLength(1);
  });

  it("keeps the current label and hints when the current target is absent", async () => {
    const { wrapper } = mountSelector({
      current: { kind: "project", projectId: "gone" },
      currentLabel: "Ghost project",
    });
    await openMenu(wrapper);

    expect(wrapper.get(".target-trigger__label").text()).toBe("Ghost project");
    expect(wrapper.text()).toContain("Current target is not in the catalog");
    expect(wrapper.find("[data-target-current-missing]").exists()).toBe(true);
    expect(
      wrapper
        .findAll('[role="option"]')
        .every((option) => option.attributes("aria-selected") === "false"),
    ).toBe(true);
  });

  it("shows an empty state when no catalog is available", async () => {
    const { wrapper } = mountSelector({ catalog: null });
    await openMenu(wrapper);
    expect(wrapper.find("[data-target-empty]").text()).toContain("No targets available");
  });

  it("indents application rows under projects in scope mode", async () => {
    const { wrapper } = mountSelector();
    await openMenu(wrapper);
    expect(optionByLabel(wrapper, "Alpha").classes()).not.toContain("target-option--app");
    expect(optionByLabel(wrapper, "api").classes()).toContain("target-option--app");
  });

  it("renders options as buttons with no nested interactive controls", async () => {
    const { wrapper } = mountSelector();
    await openMenu(wrapper);
    const options = wrapper.findAll('[role="option"]');
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.element.tagName).toBe("BUTTON");
      expect(option.attributes("type")).toBe("button");
      expect(option.element.querySelectorAll("button, a, input, select, textarea")).toHaveLength(0);
    }
  });

  describe("apps mode", () => {
    it("offers the master root and flat apps grouped by project", async () => {
      const { wrapper, changes } = mountSelector({
        config: { mode: "apps", root: "master" },
        current: { kind: "app", projectId: "p-master", appKey: "master", master: true },
        currentLabel: "Master",
      });
      await openMenu(wrapper);

      const labels = optionLabels(wrapper);
      expect(labels[0]).toBe("Master");
      expect(labels).toContain("api");
      expect(labels.filter((label) => label === "web")).toHaveLength(2);
      expect(wrapper.findAll(".target-group__label").map((group) => group.text())).toEqual([
        "Alpha",
        "Beta",
      ]);
      expect(wrapper.findAll(".target-group__initials").map((group) => group.text())).toEqual([
        "AL",
        "BE",
      ]);

      const repeated = wrapper
        .findAll('[role="option"]')
        .filter((option) => option.find(".target-option__label").text() === "web");
      expect(repeated.map((option) => option.find(".target-option__subtitle").text())).toEqual([
        "Alpha",
        "Beta",
      ]);

      await optionByLabel(wrapper, "Master").trigger("click");
      expect(changes).toEqual([
        { kind: "app", projectId: "p-master", appKey: "master", master: true },
      ]);
    });

    it("offers the all-applications root", async () => {
      const { wrapper, changes } = mountSelector({ config: { mode: "apps", root: "all" } });
      await openMenu(wrapper);

      await optionByLabel(wrapper, "All applications").trigger("click");
      expect(changes).toEqual([{ kind: "all" }]);
    });

    it("shows only the fixed project's apps without a root or project heading", async () => {
      const { wrapper, changes } = mountSelector({
        config: { mode: "apps", root: "all", fixedProjectId: "p2" },
      });
      await openMenu(wrapper);

      expect(optionLabels(wrapper)).toEqual(["web"]);
      expect(wrapper.findAll(".target-group")).toHaveLength(0);
      expect(wrapper.text()).not.toContain("All applications");

      await optionByLabel(wrapper, "web").trigger("click");
      expect(changes).toEqual([{ kind: "app", projectId: "p2", appKey: "web" }]);
    });

    it("has no root option when root is null", async () => {
      const { wrapper } = mountSelector({ config: { mode: "apps", root: null } });
      await openMenu(wrapper);

      const labels = optionLabels(wrapper);
      expect(labels).not.toContain("Master");
      expect(labels).not.toContain("All applications");
      expect(labels).toContain("api");
      expect(wrapper.findAll(".target-divider")).toHaveLength(1);
    });
  });

  describe("options mode", () => {
    interface OptionMountOptions {
      options?: readonly SelectorOption[];
      value?: string;
      placeholder?: string;
      icon?: string | null;
      disabled?: boolean;
      currentLabel?: string;
      loading?: boolean;
      error?: string | null;
      variant?: "default" | "compact";
      size?: "md" | "sm";
      fullWidth?: boolean;
      attrs?: Record<string, unknown>;
    }

    function mountOptions(options: OptionMountOptions = {}) {
      const selected: string[] = [];
      const wrapper = mount(TargetSelector, {
        props: {
          options: options.options ?? [
            { value: "auto", label: "Auto" },
            { value: "10m", label: "10 min", disabled: true },
            { value: "30m", label: "30 min" },
          ],
          value: options.value ?? "auto",
          placeholder: options.placeholder,
          icon: options.icon ?? null,
          disabled: options.disabled ?? false,
          loading: options.loading ?? false,
          error: options.error ?? null,
          currentLabel: options.currentLabel,
          variant: options.variant ?? "default",
          size: options.size ?? "md",
          fullWidth: options.fullWidth ?? false,
        },
        attrs: {
          ...options.attrs,
          onSelect: (value: string) => selected.push(value),
        },
        attachTo: document.body,
      });
      return { wrapper, selected };
    }

    it("renders the selected option and emits select on click", async () => {
      const { wrapper, selected } = mountOptions();
      const trigger = wrapper.get(".target-trigger");
      expect(trigger.element.tagName).toBe("BUTTON");
      expect(trigger.attributes("type")).toBe("button");
      expect(trigger.attributes("aria-haspopup")).toBe("dialog");
      expect(wrapper.get(".target-trigger__label").text()).toBe("Auto");

      await openMenu(wrapper);
      expect(wrapper.get("dialog").attributes("aria-label")).toBe("Choose option");
      const input = wrapper.get('[role="combobox"]');
      expect(input.attributes("aria-label")).toBe("Search options");
      expect(input.attributes("placeholder")).toBe("Search options");
      expect(optionLabels(wrapper)).toEqual(["Auto", "10 min", "30 min"]);
      const auto = optionByLabel(wrapper, "Auto");
      expect(auto.attributes("aria-selected")).toBe("true");
      expect(auto.find(".target-option__check").exists()).toBe(true);
      expect(optionByLabel(wrapper, "30 min").attributes("aria-selected")).toBe("false");

      await optionByLabel(wrapper, "30 min").trigger("click");
      expect(selected).toEqual(["30m"]);
      expect(wrapper.get("dialog").attributes("open")).toBeUndefined();
      await wrapper.setProps({ value: "30m" });
      expect(wrapper.get(".target-trigger__label").text()).toBe("30 min");
    });

    it("shows the placeholder label and icon when the value is absent", async () => {
      const { wrapper } = mountOptions({
        value: "",
        placeholder: "Choose a branch",
        icon: "branch",
      });
      expect(wrapper.get(".target-trigger__label").text()).toBe("Choose a branch");
      expect(wrapper.get(".target-trigger__glyph").html()).toContain("#i-branch");

      await openMenu(wrapper);
      expect(
        wrapper
          .findAll('[role="option"]')
          .every((option) => option.attributes("aria-selected") === "false"),
      ).toBe(true);
    });

    it("groups rows in first-seen order and indents marked options", async () => {
      const { wrapper } = mountOptions({
        options: [
          { value: "p1", label: "Alpha", group: "Alpha", icon: "folder" },
          { value: "a1", label: "web", group: "Alpha", indented: true, icon: "dashboard" },
          { value: "p2", label: "Beta", group: "Beta", icon: "folder" },
        ],
        value: "p1",
      });
      await openMenu(wrapper);
      expect(wrapper.findAll(".target-group__label").map((group) => group.text())).toEqual([
        "Alpha",
        "Beta",
      ]);
      expect(optionByLabel(wrapper, "web").classes()).toContain("target-option--app");
      expect(optionByLabel(wrapper, "Alpha").classes()).not.toContain("target-option--app");
      expect(optionByLabel(wrapper, "Alpha").find(".target-option__icon").html()).toContain(
        "#i-folder",
      );
    });

    it("renders project and app initials with a divider between projects", async () => {
      const { wrapper } = mountOptions({
        options: [
          { value: "p1", label: "Alpha", group: "Alpha", initials: "AL" },
          { value: "a1", label: "web", group: "Alpha", indented: true, initials: "WE" },
          { value: "p2", label: "Beta", group: "Beta", initials: "BE" },
        ],
        value: "p1",
      });
      await openMenu(wrapper);

      expect(wrapper.findAll(".target-group__initials").map((group) => group.text())).toEqual([
        "AL",
        "BE",
      ]);
      expect(optionByLabel(wrapper, "Alpha").find(".target-option__initials").text()).toBe("AL");
      expect(optionByLabel(wrapper, "web").find(".target-option__initials").text()).toBe("WE");
      expect(optionByLabel(wrapper, "Alpha").find(".target-option__icon").exists()).toBe(false);
      expect(wrapper.findAll(".target-divider")).toHaveLength(1);
    });

    it("skips disabled options for keyboard navigation and click selection", async () => {
      const { wrapper, selected } = mountOptions();
      await openMenu(wrapper);
      const input = wrapper.get('[role="combobox"]');
      await input.trigger("keydown", { key: "ArrowDown" });
      expect(input.attributes("aria-activedescendant")).toBe(
        optionByLabel(wrapper, "30 min").attributes("id"),
      );
      await input.trigger("keydown", { key: "Enter" });
      expect(selected).toEqual(["30m"]);

      await openMenu(wrapper);
      await optionByLabel(wrapper, "10 min").trigger("click");
      expect(selected).toEqual(["30m"]);
      expect(optionByLabel(wrapper, "10 min").attributes("disabled")).toBeDefined();
      expect(optionByLabel(wrapper, "10 min").attributes("aria-disabled")).toBe("true");

      const reopened = wrapper.get('[role="combobox"]');
      await reopened.setValue("min");
      expect(optionLabels(wrapper)).toEqual(["10 min", "30 min"]);
      await reopened.trigger("keydown", { key: "ArrowDown" });
      await reopened.trigger("keydown", { key: "ArrowDown" });
      expect(reopened.attributes("aria-activedescendant")).toBe(
        optionByLabel(wrapper, "30 min").attributes("id"),
      );
    });

    it("disables the trigger and ignores clicks", async () => {
      const { wrapper, selected } = mountOptions({ disabled: true });
      expect(wrapper.get(".target-trigger").attributes("disabled")).toBeDefined();
      await openMenu(wrapper);
      expect(wrapper.get("dialog").attributes("open")).toBeUndefined();
      expect(selected).toEqual([]);
    });

    it("shows empty and no-match states", async () => {
      const empty = mountOptions({ options: [], value: "" });
      await openMenu(empty.wrapper);
      expect(empty.wrapper.find("[data-target-empty]").text()).toBe("No options available.");
      empty.wrapper.unmount();

      const noMatch = mountOptions();
      await openMenu(noMatch.wrapper);
      await noMatch.wrapper.get('[role="combobox"]').setValue("missing");
      expect(noMatch.wrapper.text()).toContain("No matching options.");
      expect(optionLabels(noMatch.wrapper)).toEqual([]);
    });

    it("forwards trigger attributes and variant classes", async () => {
      const { wrapper } = mountOptions({
        variant: "compact",
        size: "sm",
        fullWidth: true,
        attrs: { id: "memory-bucket", "data-foo": "bar", "aria-label": "Bucket" },
      });
      const trigger = wrapper.get("#memory-bucket");
      expect(trigger.attributes("data-foo")).toBe("bar");
      expect(trigger.attributes("aria-label")).toBe("Bucket");
      expect(trigger.classes()).toEqual(
        expect.arrayContaining([
          "target-trigger",
          "target-trigger--block",
          "target-trigger--compact",
          "target-trigger--sm",
        ]),
      );
      expect(trigger.classes()).not.toContain("btn");
    });

    it("scrolls the selected option into view when opened", async () => {
      const scrolled: Element[] = [];
      const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: function scrollIntoView(this: HTMLElement) {
          scrolled.push(this);
        },
      });
      try {
        const { wrapper } = mountSelector({
          current: { kind: "project", projectId: "p2" },
          currentLabel: "Beta",
        });
        await openMenu(wrapper);
        expect(scrolled).toEqual([optionByLabel(wrapper, "Beta").element]);
        wrapper.unmount();
      } finally {
        if (original === undefined) {
          Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
        } else {
          Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
        }
      }
    });

    it("does not autofocus search on coarse-pointer devices", async () => {
      const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string) =>
          ({
            matches: query === "(pointer: coarse)",
            media: query,
            onchange: null,
            addListener: () => undefined,
            removeListener: () => undefined,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            dispatchEvent: () => false,
          }) as MediaQueryList,
      );
      try {
        const { wrapper } = mountOptions();
        await openMenu(wrapper);
        expect(wrapper.get("dialog").attributes("open")).toBe("");
        expect(wrapper.get(".dialog__frame").attributes("inert")).toBeUndefined();
        expect(document.activeElement).not.toBe(wrapper.get('[role="combobox"]').element);
        wrapper.unmount();
      } finally {
        matchMedia.mockRestore();
      }
    });

    it("stops Escape propagation so a nested dialog host stays open", async () => {
      let parentEscapes = 0;
      const Host = defineComponent({
        components: { TargetSelector },
        setup() {
          return {
            options: [
              { value: "auto", label: "Auto" },
              { value: "30m", label: "30 min" },
            ],
            value: "auto",
            onParentEscape: () => {
              parentEscapes += 1;
            },
          };
        },
        template: `<div @keydown.esc="onParentEscape">
          <TargetSelector :options="options" :value="value" />
        </div>`,
      });
      const wrapper = mount(Host, { attachTo: document.body });
      await openMenu(wrapper);
      await wrapper.get('[role="combobox"]').trigger("keydown", { key: "Escape" });
      await flushPromises();
      expect(wrapper.get("dialog").attributes("open")).toBeUndefined();
      expect(parentEscapes).toBe(0);
      wrapper.unmount();
    });

    it("assigns unique dialog and option ids across mounted instances", async () => {
      const first = mountOptions({ value: "auto" });
      const second = mountOptions({ value: "30m" });
      const firstTrigger = first.wrapper.get(".target-trigger");
      const secondTrigger = second.wrapper.get(".target-trigger");
      const firstDialogId = firstTrigger.attributes("aria-controls");
      const secondDialogId = secondTrigger.attributes("aria-controls");
      expect(firstDialogId).not.toBe(secondDialogId);
      expect(first.wrapper.get("dialog").attributes("id")).toBe(firstDialogId);
      expect(second.wrapper.get("dialog").attributes("id")).toBe(secondDialogId);
      expect(first.wrapper.get("dialog").attributes("id")).not.toBe(
        second.wrapper.get("dialog").attributes("id"),
      );

      await openMenu(first.wrapper);
      await openMenu(second.wrapper);
      expect(first.wrapper.get('[role="listbox"]').attributes("id")).not.toBe(
        second.wrapper.get('[role="listbox"]').attributes("id"),
      );
      await optionByLabel(second.wrapper, "Auto").trigger("click");
      expect(first.selected).toEqual([]);
      expect(second.selected).toEqual(["auto"]);
      first.wrapper.unmount();
      second.wrapper.unmount();
    });
  });

  describe("projects mode", () => {
    it("offers all projects plus project rows only", async () => {
      const { wrapper, changes } = mountSelector({ config: { mode: "projects" } });
      await openMenu(wrapper);

      expect(optionLabels(wrapper)).toEqual(["All projects", "Alpha", "Beta", "Empty"]);

      await optionByLabel(wrapper, "All projects").trigger("click");
      expect(changes[0]).toEqual({ kind: "all" });

      await openMenu(wrapper);
      await optionByLabel(wrapper, "Alpha").trigger("click");
      expect(changes[1]).toEqual({ kind: "project", projectId: "p1" });
    });
  });
});
