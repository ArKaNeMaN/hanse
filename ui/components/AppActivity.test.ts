import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { projectActivity } from "../activity.js";
import type { ProcessEvent, ProcessSnapshot } from "../process/types.js";
import AppActivity from "./AppActivity.vue";

const T0 = "2026-12-20T10:00:00.000Z";
const at = (seconds: number): string => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function ev(
  id: number,
  seq: number,
  state: ProcessEvent["state"],
  phase: ProcessEvent["phase"],
  overrides: Partial<ProcessEvent> = {},
): ProcessEvent {
  return {
    id,
    attemptId: "att_1",
    seq,
    state,
    phase,
    source: "runtime",
    reason: null,
    errorCode: null,
    message: null,
    createdAt: at(seq),
    ...overrides,
  };
}

const live: ProcessSnapshot = {
  state: "running",
  phase: "ready",
  attemptId: "att_1",
  startedAt: T0,
  updatedAt: at(20),
  error: null,
  lastEventId: 4,
};

function mountActivity(props: Partial<InstanceType<typeof AppActivity>["$props"]> = {}) {
  return mount(AppActivity, {
    props: {
      attempts: [],
      loading: false,
      error: null,
      hasMore: false,
      remainingLoaded: 0,
      ...props,
    },
  });
}

describe("AppActivity", () => {
  it("shows loading, error, and no-launch empty states", async () => {
    expect(mountActivity({ loading: true }).text()).toContain("Loading activity");
    const onRetry = vi.fn();
    const failed = mountActivity({ error: "down", onRetry } as never);
    expect(failed.text()).toContain("Activity history is unavailable");
    expect(failed.text()).toContain("down");
    await failed.get("button").trigger("click");
    expect(onRetry).toHaveBeenCalledTimes(1);

    const empty = mountActivity();
    expect(empty.text()).toContain("Not launched yet");
    expect(empty.text()).toContain("Start the agent");
    expect(empty.find(".tl").exists()).toBe(false);
  });

  it("renders the stream timeline with launch at the bottom, setup, latency, and live state", async () => {
    const events = [
      ev(4, 4, "running", "ready", { reason: "start", createdAt: at(9) }),
      ev(3, 3, "starting", "waiting_ready", { reason: "start", createdAt: at(3) }),
      ev(2, 2, "starting", "preparing", { reason: "start", createdAt: at(2) }),
      ev(1, 1, "starting", "requested", { source: "operator", reason: "start", createdAt: at(1) }),
    ];
    const attempts = projectActivity(events, live, { nowMs: Date.parse(at(60)) }).attempts;
    const onLoadOlder = vi.fn();
    const wrapper = mountActivity({
      attempts,
      hasMore: true,
      remainingLoaded: 2,
      onLoadOlder,
    } as never);

    expect(wrapper.find(".tl--stream").exists()).toBe(true);
    expect(wrapper.get(".tl-live-state").text()).toContain("Running now");
    const attemptBadge = wrapper.get("[data-attempt-id='att_1'] .tl-stream__content .badge--mono");
    expect(attemptBadge.text()).toBe("att_1");
    expect(attemptBadge.attributes("title")).toBe("att_1");
    const entries = wrapper.findAll(".tl-stream__attempt .tl-stream__event");
    expect(entries).toHaveLength(2);
    expect(entries[0]?.text()).toContain("Ready");
    expect(entries[0]?.text()).toContain("8s");
    expect(entries[1]?.text()).toContain("Launch requested");
    expect(entries[1]?.text()).toContain("Operator");

    const toggle = wrapper.get(".proto-setup-toggle");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.text()).toContain("Show 2 setup steps");
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll(".proto-setup-step")).toHaveLength(2);
    expect(
      wrapper.findAll("[data-attempt-id='att_1'] .tl-stream__content .proto-setup-step"),
    ).toHaveLength(2);

    await wrapper.get(".proto-activity__more-row button").trigger("click");
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it("renders terminal outcomes as header state and error text without duplicating terminal events", () => {
    const events = [
      ev(3, 3, "error", "failed", {
        reason: "oom_killed",
        errorCode: "oom_killed",
        message: "The agent was killed after exceeding its 2 GiB memory limit.",
      }),
      ev(2, 2, "running", "ready"),
      ev(1, 1, "starting", "requested", { source: "operator", reason: "start" }),
    ];
    const attempts = projectActivity(events, null).attempts;
    const wrapper = mountActivity({ attempts });
    const block = wrapper.get("[data-attempt-id='att_1']");
    expect(block.text()).toContain("Out of memory");
    expect(block.text()).toContain("The agent was killed");
    expect(wrapper.findAll("[data-activity-event]")).toHaveLength(1);
    expect(block.text()).not.toContain("Stopped");
  });
});
