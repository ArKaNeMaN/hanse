import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { Pinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import TopbarActions from "../../ui/components/TopbarActions.vue";
import { useChatLayoutStore } from "../../ui/stores/chat-layout.js";
import { useChatUiStore } from "../../ui/stores/chat-ui.js";
import { CHAT_PROPS, mountChat } from "./chat-support.js";

const KEY = "hanse:ui:chat-rails";
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function release(wrapper: VueWrapper): void {
  const index = wrappers.indexOf(wrapper);
  if (index >= 0) {
    wrappers.splice(index, 1);
  }
  wrapper.unmount();
}

async function mountPage(fixture: Parameters<typeof mountChat>[1] = {}) {
  const result = await mountChat("/chat?app=alpha&project=p&session=s1", fixture);
  track(result.wrapper);
  return result;
}

function mountTopbar(pinia: Pinia) {
  const host = document.createElement("header");
  host.className = "topbar";
  host.innerHTML = '<div class="topbar__actions"></div>';
  document.body.appendChild(host);
  const wrapper = mount(TopbarActions, {
    props: { topbar: CHAT_PROPS.topbar, workspace: "chat" },
    global: { plugins: [pinia] },
    attachTo: host,
  });
  track(wrapper);
  return { wrapper, host };
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await nextTick();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  while (wrappers.length > 0) {
    wrappers.pop()?.unmount();
  }
  localStorage.clear();
  document.body.innerHTML = "";
});

describe("ChatPage sidebar controls", () => {
  it("renders desktop collapse/restore controls, ARIA contracts, and resize handles", async () => {
    const { wrapper } = await mountPage();
    const shell = wrapper.find("#chat-shell");
    expect(shell.attributes("data-chat-sessions-collapsed")).toBe("false");
    expect(shell.attributes("data-chat-context-collapsed")).toBe("false");
    expect(wrapper.find("#chat-sessions").exists()).toBe(true);
    expect(wrapper.find("#chat-context").exists()).toBe(true);

    const sessionsCollapse = wrapper.find("[data-chat-sessions-collapse]");
    expect(sessionsCollapse.classes()).toContain("chat-sessions-collapse");
    expect(sessionsCollapse.attributes()).toMatchObject({
      "aria-label": "Hide sessions",
      title: "Hide sessions",
      "aria-controls": "chat-sessions",
      "aria-expanded": "true",
    });
    expect(sessionsCollapse.find("svg").exists()).toBe(true);

    const sessionsExpand = wrapper.find("[data-chat-sessions-expand]");
    expect(sessionsExpand.classes()).toContain("chat-sessions-expand");
    expect(sessionsExpand.attributes()).toMatchObject({
      "aria-label": "Show sessions",
      title: "Show sessions",
      "aria-controls": "chat-sessions",
      "aria-expanded": "false",
    });
    expect(sessionsExpand.find("svg").exists()).toBe(true);

    const contextCollapse = wrapper.find("[data-chat-context-collapse]");
    expect(contextCollapse.classes()).toContain("chat-context-collapse");
    expect(contextCollapse.attributes()).toMatchObject({
      "aria-label": "Hide context",
      title: "Hide context",
      "aria-controls": "chat-context",
      "aria-expanded": "true",
    });
    expect(contextCollapse.find("svg").exists()).toBe(true);
    expect(wrapper.find("[data-chat-context-expand]").exists()).toBe(false);

    const handles = wrapper.findAll("[data-chat-resize-handle]");
    expect(handles).toHaveLength(2);
    expect(handles.map((handle) => handle.attributes("data-chat-resize-handle"))).toEqual([
      "sessions",
      "context",
    ]);
    for (const handle of handles) {
      expect(handle.element.parentElement?.id).toBe("chat-shell");
    }
  });

  it("collapses and restores sessions with data attrs and focus transfer both ways", async () => {
    const { wrapper } = await mountPage();
    const shell = wrapper.find("#chat-shell");
    const collapse = wrapper.find("[data-chat-sessions-collapse]");
    const expand = wrapper.find("[data-chat-sessions-expand]");

    await collapse.trigger("click");
    await settle();
    expect(shell.attributes("data-chat-sessions-collapsed")).toBe("true");
    expect(shell.attributes("data-chat-context-collapsed")).toBe("false");
    expect(wrapper.find("#chat-sessions").exists()).toBe(true);
    expect(wrapper.find(".chat-main").exists()).toBe(true);
    expect(wrapper.find(".chat-thread").exists()).toBe(true);
    expect(document.activeElement).toBe(expand.element);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ sessionsCollapsed: true });

    await expand.trigger("click");
    await settle();
    expect(shell.attributes("data-chat-sessions-collapsed")).toBe("false");
    expect(document.activeElement).toBe(collapse.element);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({});
  });

  it("collapses context from the rail and expands it from TopbarActions with focus", async () => {
    const { wrapper, pinia } = await mountPage();
    const { host } = mountTopbar(pinia);
    const shell = wrapper.find("#chat-shell");
    const layout = useChatLayoutStore(pinia);
    const collapse = wrapper.find("[data-chat-context-collapse]");

    expect(host.querySelector("[data-chat-context-expand]")).toBeNull();

    await collapse.trigger("click");
    await settle();
    expect(layout.contextCollapsed).toBe(true);
    expect(shell.attributes("data-chat-context-collapsed")).toBe("true");
    expect(wrapper.find("#chat-context").exists()).toBe(true);

    const expand = host.querySelector<HTMLButtonElement>("[data-chat-context-expand]");
    expect(expand).not.toBeNull();
    if (expand === null) throw new Error("missing context expand");
    expect(expand.classList.contains("chat-context-expand")).toBe(true);
    expect(expand.getAttribute("aria-label")).toBe("Show context");
    expect(expand.getAttribute("title")).toBe("Show context");
    expect(expand.getAttribute("aria-controls")).toBe("chat-context");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(expand.querySelector("svg")).not.toBeNull();
    expect(document.activeElement).toBe(expand);

    expand.click();
    await settle();
    expect(layout.contextCollapsed).toBe(false);
    expect(shell.attributes("data-chat-context-collapsed")).toBe("false");
    expect(host.querySelector("[data-chat-context-expand]")).toBeNull();
    expect(document.activeElement).toBe(collapse.element);
  });

  it("restores persisted widths and collapse flags on remount and ignores chatUi.reset()", async () => {
    const first = await mountPage();
    const layout = useChatLayoutStore(first.pinia);
    layout.setRailWidth("sessions", 300);
    layout.setRailWidth("context", 340);
    layout.setCollapsed("sessions", true);
    layout.setCollapsed("context", true);
    await nextTick();

    const firstShell = first.wrapper.find("#chat-shell");
    expect(firstShell.attributes("data-chat-sessions-collapsed")).toBe("true");
    expect(firstShell.attributes("data-chat-context-collapsed")).toBe("true");
    const firstElement = firstShell.element as HTMLElement;
    expect(firstElement.style.getPropertyValue("--chat-sessions-w")).toBe("300px");
    expect(firstElement.style.getPropertyValue("--chat-context-w")).toBe("340px");

    useChatUiStore(first.pinia).reset();
    await nextTick();
    expect(layout.sessionsWidth).toBe(300);
    expect(layout.contextWidth).toBe(340);
    expect(layout.sessionsCollapsed).toBe(true);
    expect(layout.contextCollapsed).toBe(true);
    expect(firstShell.attributes("data-chat-sessions-collapsed")).toBe("true");
    expect(firstShell.attributes("data-chat-context-collapsed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({
      sessionsWidth: 300,
      contextWidth: 340,
      sessionsCollapsed: true,
      contextCollapsed: true,
    });
    release(first.wrapper);

    const second = await mountPage();
    const secondShell = second.wrapper.find("#chat-shell");
    const secondElement = secondShell.element as HTMLElement;
    const secondLayout = useChatLayoutStore(second.pinia);
    expect(secondLayout.sessionsWidth).toBe(300);
    expect(secondLayout.contextWidth).toBe(340);
    expect(secondShell.attributes("data-chat-sessions-collapsed")).toBe("true");
    expect(secondShell.attributes("data-chat-context-collapsed")).toBe("true");
    expect(secondElement.style.getPropertyValue("--chat-sessions-w")).toBe("300px");
    expect(secondElement.style.getPropertyValue("--chat-context-w")).toBe("340px");
    expect(second.wrapper.find("#chat-sessions").exists()).toBe(true);
    expect(second.wrapper.find("#chat-context").exists()).toBe(true);
    expect(second.wrapper.find(".chat-main").exists()).toBe(true);
    expect(second.wrapper.find(".chat-thread").exists()).toBe(true);
  });

  it("keeps the existing narrow close controls and drawer data attributes working", async () => {
    const { wrapper, pinia } = await mountPage();
    const shell = wrapper.find("#chat-shell");
    expect(wrapper.find(".chat-sessions-close").exists()).toBe(true);
    expect(wrapper.find("[data-chat-context-close]").exists()).toBe(true);
    expect(shell.attributes("data-chat-sessions")).toBe("closed");
    expect(shell.attributes("data-chat-context")).toBe("closed");

    const ui = useChatUiStore(pinia);
    ui.setSessionsOpen(true);
    await nextTick();
    expect(shell.attributes("data-chat-sessions")).toBe("open");
    await wrapper.find(".chat-sessions-close").trigger("click");
    await nextTick();
    expect(shell.attributes("data-chat-sessions")).toBe("closed");

    ui.setContextOpen(true);
    await nextTick();
    expect(shell.attributes("data-chat-context")).toBe("open");
    await wrapper.find("[data-chat-context-close]").trigger("click");
    await nextTick();
    expect(shell.attributes("data-chat-context")).toBe("closed");
  });
});
