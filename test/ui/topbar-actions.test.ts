import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import type { BootTopbar } from "../../ui/boot.js";
import TopbarActions from "../../ui/components/TopbarActions.vue";
import { useChatUiStore } from "../../ui/stores/chat-ui.js";

function shell(defaultMarkup = ""): void {
  document.body.innerHTML = `<header class="topbar"><div class="topbar__actions">${defaultMarkup}</div></header><main id="main"></main>`;
}

function actions(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".topbar__actions");
  if (element === null) {
    throw new Error("missing actions container");
  }
  return element;
}

const CHAT: BootTopbar = {
  ideHref: "/ide/?folder=%2Fworkspace%2Fp%2Fapps%2Fweb",
  needsInputCount: 0,
  policyVisible: false,
  contextToggle: true,
};

beforeEach(() => {
  shell();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("TopbarActions", () => {
  it("renders the chat action set with a policy chip and context toggle only", async () => {
    expect(actions().children).toHaveLength(0);

    const wrapper = mount(TopbarActions, {
      props: { topbar: CHAT, workspace: "chat" },
      global: { plugins: [createPinia()] },
    });
    await nextTick();

    expect(actions().querySelectorAll("#chat-input-needed")).toHaveLength(0);
    expect(actions().querySelectorAll("a")).toHaveLength(0);
    expect(actions().querySelectorAll("#chat-policy-chip")).toHaveLength(1);
    expect(actions().querySelectorAll("[data-chat-context-toggle]")).toHaveLength(1);
    expect(actions().querySelector<HTMLButtonElement>("#chat-policy-chip")?.hidden).toBe(true);
    wrapper.unmount();
  });

  it("renders no actions outside chat", async () => {
    const wrapper = mount(TopbarActions, {
      props: { topbar: CHAT, workspace: undefined },
      global: { plugins: [createPinia()] },
    });
    await nextTick();

    expect(actions().children).toHaveLength(0);
    expect(actions().querySelectorAll("a")).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows the policy chip when the seed says so", async () => {
    const wrapper = mount(TopbarActions, {
      props: { topbar: { ...CHAT, policyVisible: true }, workspace: "chat" },
      global: { plugins: [createPinia()] },
    });
    await nextTick();
    expect(actions().querySelector<HTMLButtonElement>("#chat-policy-chip")?.hidden).toBe(false);
    wrapper.unmount();
  });
});

describe("TopbarActions chat store", () => {
  it("renders the chat set on a direct chat boot and clears it when the store leaves", async () => {
    shell();
    const pinia = createPinia();
    const wrapper = mount(TopbarActions, {
      props: { topbar: CHAT, workspace: "chat" },
      global: { plugins: [pinia] },
    });
    await nextTick();
    expect(actions().querySelector("#chat-policy-chip")).not.toBeNull();
    expect(actions().querySelector("[data-chat-context-toggle]")).not.toBeNull();

    const store = useChatUiStore(pinia);
    store.reset();
    await wrapper.setProps({ workspace: undefined });
    await nextTick();
    expect(actions().querySelector("#chat-policy-chip")).toBeNull();
    expect(actions().querySelector("[data-chat-context-toggle]")).toBeNull();
    wrapper.unmount();
  });
});

describe("TopbarActions chat state ownership", () => {
  it("renders policy visibility published by the chat store", async () => {
    const pinia = createPinia();
    const wrapper = mount(TopbarActions, {
      props: { topbar: CHAT, workspace: "chat" },
      global: { plugins: [pinia] },
    });
    await nextTick();
    const store = useChatUiStore(pinia);
    store.activate({ ideHref: CHAT.ideHref });
    store.setPolicyWarnings(["One policy warning."]);
    await nextTick();

    expect(actions().querySelector<HTMLButtonElement>("#chat-policy-chip")?.hidden).toBe(false);

    store.dismissPolicyWarnings();
    await nextTick();
    expect(actions().querySelector<HTMLButtonElement>("#chat-policy-chip")?.hidden).toBe(true);
    wrapper.unmount();
  });

  it("opens the policy rail and toggles the context rail through the persistent store", async () => {
    const pinia = createPinia();
    const wrapper = mount(TopbarActions, {
      props: { topbar: { ...CHAT, policyVisible: true }, workspace: "chat" },
      global: { plugins: [pinia] },
    });
    await nextTick();
    const store = useChatUiStore(pinia);
    store.activate({ ideHref: CHAT.ideHref });

    await actions().querySelector<HTMLButtonElement>("#chat-policy-chip")?.click();
    await nextTick();
    expect(store.contextOpen).toBe(true);

    await actions().querySelector<HTMLButtonElement>("[data-chat-context-toggle]")?.click();
    await nextTick();
    expect(store.contextOpen).toBe(false);

    await actions().querySelector<HTMLButtonElement>("[data-chat-context-toggle]")?.click();
    await nextTick();
    expect(store.contextOpen).toBe(true);
    wrapper.unmount();
  });
});
