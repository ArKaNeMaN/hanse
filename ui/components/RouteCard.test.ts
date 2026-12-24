import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { applyUiLocale } from "../i18n/index.js";
import RouteCard from "./RouteCard.vue";

function router() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/handoffs", component: { template: "<div />" } },
    ],
  });
}

afterEach(async () => {
  await applyUiLocale("en", "en");
});

describe("RouteCard", () => {
  it("renders English labels and status", async () => {
    const wrapper = mount(RouteCard, {
      props: {
        id: "handoff-1234",
        from: "alpha",
        to: "beta",
        summary: "Ship the change",
        state: "queued",
        updatedAt: "2026-01-02T12:05:00.000Z",
        reviewHref: "/handoffs?q=handoff",
      },
      global: { plugins: [router()] },
    });
    await nextTick();
    expect(wrapper.get(".route").attributes("aria-label")).toBe("Handoff from alpha to beta");
    expect(wrapper.text()).toContain("origin");
    expect(wrapper.text()).toContain("target");
    expect(wrapper.text()).toContain("Queued");
    expect(wrapper.text()).toContain("Review");
  });

  it("renders Russian labels and status", async () => {
    await applyUiLocale("ru", "en");
    const wrapper = mount(RouteCard, {
      props: {
        id: "handoff-1234",
        from: "alpha",
        to: "beta",
        summary: "Ship the change",
        state: "awaiting_approval",
        updatedAt: "2026-01-02T12:05:00.000Z",
        reviewHref: "/handoffs?q=handoff",
      },
      global: { plugins: [router()] },
    });
    await nextTick();
    expect(wrapper.get(".route").attributes("aria-label")).toBe("Передача от alpha к beta");
    expect(wrapper.text()).toContain("источник");
    expect(wrapper.text()).toContain("цель");
    expect(wrapper.text()).toContain("Ожидает подтверждения");
    expect(wrapper.text()).toContain("Проверить");
  });
});
