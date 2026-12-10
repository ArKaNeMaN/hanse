import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { TRANSCRIPT_PART_BODY, type TranscriptPartBody } from "../../ui/chat/part-body.js";
import {
  TRANSCRIPT_DETAIL_SCOPE,
  type TranscriptDetailScope,
} from "../../ui/chat/transcript-memory.js";
import ChatWorkGroup from "../../ui/components/chat/ChatWorkGroup.vue";
import ReasoningPart from "../../ui/components/chat/ReasoningPart.vue";
import ToolPart from "../../ui/components/chat/ToolPart.vue";
import { useChatFeedStore } from "../../ui/stores/chat-feed.js";
import { part } from "./chat-render-support.js";

beforeEach(() => {
  setActivePinia(createPinia());
});

function upsert(store: ReturnType<typeof useChatFeedStore>, bodyOmitted: boolean) {
  return store.upsertPart({
    type: "part/upsert",
    sessionID: "ses_1",
    messageID: "m1",
    partID: "p1",
    partType: "tool",
    part: {
      tool: "bash",
      state: { status: "completed", output: "body" },
      ...(bodyOmitted ? { bodyOmitted: true } : {}),
    },
    known: true,
  });
}

describe("chat feed part bodies", () => {
  it("derives bodyOmitted/bodyLoaded from the upsert payload", () => {
    const store = useChatFeedStore();
    const omitted = upsert(store, true);
    expect(omitted.part.bodyOmitted).toBe(true);
    expect(omitted.part.bodyLoaded).toBe(false);
    expect(omitted.part.bodyPending).toBe(false);

    store.setPartOpen("p1", true);
    const loaded = upsert(store, false);
    expect(loaded.part.bodyOmitted).toBe(false);
    expect(loaded.part.bodyLoaded).toBe(true);
  });

  it("drops a closed live tool body but keeps it for an open part", () => {
    const store = useChatFeedStore();
    const closed = upsert(store, false);
    expect(closed.part.bodyOmitted).toBe(true);
    expect(closed.part.bodyLoaded).toBe(false);
    const closedState = closed.part.data.state as Record<string, unknown>;
    expect(closedState.output).toBeUndefined();
    expect(closedState.status).toBe("completed");

    store.setPartOpen("p1", true);
    const opened = upsert(store, false);
    expect(opened.part.bodyOmitted).toBe(false);
    expect(opened.part.bodyLoaded).toBe(true);
    expect((opened.part.data.state as Record<string, unknown>).output).toBe("body");
  });

  it("drops reasoning deltas while closed and accumulates them when open", () => {
    const store = useChatFeedStore();
    store.appendDelta({
      type: "part/delta",
      sessionID: "ses_1",
      messageID: "m1",
      partID: "r1",
      partType: "reasoning",
      field: "text",
      delta: "hello",
    });
    expect(store.part("m1", "r1")?.bodyOmitted).toBe(true);
    expect(store.part("m1", "r1")?.bodyLoaded).toBe(false);
    expect(store.thread.pendingDeltas.has("r1")).toBe(false);

    store.setPartOpen("r1", true);
    store.appendDelta({
      type: "part/delta",
      sessionID: "ses_1",
      messageID: "m1",
      partID: "r1",
      partType: "reasoning",
      field: "text",
      delta: " world",
    });
    expect(store.thread.pendingDeltas.get("r1")).toBe(" world");
  });

  it("drops a loaded body when the part closes", () => {
    const store = useChatFeedStore();
    upsert(store, true);
    store.setPartOpen("p1", true);
    store.mergePartBody(
      "m1",
      "p1",
      { id: "p1", type: "tool", state: { status: "completed", output: "loaded" } },
      undefined,
    );
    expect(store.part("m1", "p1")?.bodyLoaded).toBe(true);

    store.setPartOpen("p1", false);
    const dropped = store.part("m1", "p1");
    expect(dropped?.bodyOmitted).toBe(true);
    expect(dropped?.bodyLoaded).toBe(false);
    const droppedState = dropped?.data.state as Record<string, unknown> | undefined;
    expect(droppedState?.output).toBeUndefined();
  });

  it("merges a fetched body, clears omission, and applies truncation", () => {
    const store = useChatFeedStore();
    upsert(store, true);
    const before = store.part("m1", "p1");
    expect(before).toBeDefined();
    const version = before?.version ?? 0;

    store.mergePartBody(
      "m1",
      "p1",
      { id: "p1", type: "tool", text: "full body", bodyOmitted: true },
      { reason: "trimmed" },
    );
    const merged = store.part("m1", "p1");
    expect(merged?.data).toEqual({ id: "p1", type: "tool", text: "full body" });
    expect(merged?.data.bodyOmitted).toBeUndefined();
    expect(merged?.bodyOmitted).toBe(false);
    expect(merged?.bodyLoaded).toBe(true);
    expect(merged?.bodyPending).toBe(false);
    expect(merged?.bodyError).toBeUndefined();
    expect(merged?.truncation).toEqual({ reason: "trimmed" });
    expect(merged?.version).toBe(version + 1);

    store.mergePartBody("m1", "p1", { id: "p1", type: "tool", text: "untrimmed" }, undefined);
    expect(store.part("m1", "p1")?.truncation).toBeUndefined();
  });

  it("tracks pending and error transitions and open state", () => {
    const store = useChatFeedStore();
    upsert(store, true);

    store.setPartBodyPending("p1", true);
    expect(store.part("m1", "p1")?.bodyPending).toBe(true);
    store.setPartBodyPending("p1", false);
    expect(store.part("m1", "p1")?.bodyPending).toBe(false);

    store.setPartBodyError("p1", "fetch failed");
    expect(store.part("m1", "p1")?.bodyError).toBe("fetch failed");
    store.setPartBodyError("p1", null);
    expect(store.part("m1", "p1")?.bodyError).toBeUndefined();

    expect(store.isPartOpen("p1")).toBe(false);
    store.setPartOpen("p1", true);
    expect(store.isPartOpen("p1")).toBe(true);
    store.setPartOpen("p1", false);
    expect(store.isPartOpen("p1")).toBe(false);
  });
});

function bodyStub(): { body: TranscriptPartBody; load: ReturnType<typeof vi.fn> } {
  const load = vi.fn(async () => undefined);
  return {
    body: {
      isOpen: () => false,
      setOpen: () => undefined,
      load,
    },
    load,
  };
}

function detailScope(open: boolean): TranscriptDetailScope {
  return { isOpen: () => open, setOpen: () => undefined };
}

function toolPart(overrides: Parameters<typeof part>[0]) {
  return part({ status: "completed", ...overrides });
}

describe("tool/reasoning body fetching", () => {
  it("closes and drops child parts when the work group closes", async () => {
    const bodySet = vi.fn();
    const scopeSet = vi.fn();
    const group = {
      id: "work-group:p1",
      parts: [
        part({ id: "p1", messageID: "m1", type: "reasoning", text: "thinking" }),
        part({ id: "p2", messageID: "m1", type: "tool", status: "completed" }),
      ],
      toolCount: 1,
      reasoningCount: 1,
      hasError: false,
      metricsText: "1 tool call · 1 thought",
    };
    const body: TranscriptPartBody = {
      isOpen: () => false,
      setOpen: bodySet,
      load: vi.fn(async () => undefined),
    };
    const scope: TranscriptDetailScope = { isOpen: () => false, setOpen: scopeSet };
    const wrapper = mount(ChatWorkGroup, {
      props: { group },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: scope, [TRANSCRIPT_PART_BODY]: body },
      },
    });
    const details = wrapper.find("details");
    (details.element as HTMLDetailsElement).open = true;
    await details.trigger("toggle");
    await nextTick();

    bodySet.mockClear();
    scopeSet.mockClear();
    (details.element as HTMLDetailsElement).open = false;
    await details.trigger("toggle");
    await nextTick();

    expect(bodySet).toHaveBeenCalledWith("p1", false);
    expect(bodySet).toHaveBeenCalledWith("p2", false);
    expect(scopeSet).toHaveBeenCalledWith("p1", false);
    expect(scopeSet).toHaveBeenCalledWith("p2", false);
    wrapper.unmount();
  });

  it("fetches when an omitted ToolPart is opened", async () => {
    const { body, load } = bodyStub();
    const wrapper = mount(ToolPart, {
      props: {
        part: toolPart({
          id: "p1",
          messageID: "m1",
          type: "tool",
          bodyOmitted: true,
          bodyLoaded: false,
          data: { id: "p1", type: "tool", tool: "bash", state: { status: "completed" } },
        }),
      },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(false), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(load).not.toHaveBeenCalled();

    const details = wrapper.find("details");
    (details.element as HTMLDetailsElement).open = true;
    await details.trigger("toggle");
    await nextTick();

    expect(load).toHaveBeenCalledWith("m1", "p1");
    wrapper.unmount();
  });

  it("renders the loading and error states for an omitted ToolPart", async () => {
    const { body, load } = bodyStub();
    const base = toolPart({
      id: "p1",
      messageID: "m1",
      type: "tool",
      bodyOmitted: true,
      bodyLoaded: false,
      data: { id: "p1", type: "tool", tool: "bash", state: { status: "completed" } },
    });

    const loading = mount(ToolPart, {
      props: { part: { ...base, bodyPending: true } },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(true), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(loading.find("[data-tool-body-loading]").exists()).toBe(true);
    loading.unmount();

    const errored = mount(ToolPart, {
      props: { part: { ...base, bodyPending: false, bodyError: "fetch failed" } },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(true), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    const error = errored.find("[data-tool-body-error]");
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain("fetch failed");
    const retry = errored.find("[data-tool-body-retry]");
    expect(retry.exists()).toBe(true);
    load.mockClear();
    await retry.trigger("click");
    expect(load).toHaveBeenCalledWith("m1", "p1");
    errored.unmount();
  });

  it("fetches when an omitted ReasoningPart is opened", async () => {
    const { body, load } = bodyStub();
    const wrapper = mount(ReasoningPart, {
      props: {
        part: part({
          id: "r1",
          messageID: "m1",
          type: "reasoning",
          bodyOmitted: true,
          bodyLoaded: false,
        }),
      },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(false), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(load).not.toHaveBeenCalled();

    const details = wrapper.find("details");
    (details.element as HTMLDetailsElement).open = true;
    await details.trigger("toggle");
    await nextTick();

    expect(load).toHaveBeenCalledWith("m1", "r1");
    wrapper.unmount();
  });

  it("renders loading/error states and a Show full action for ReasoningPart", async () => {
    const { body, load } = bodyStub();
    const base = part({
      id: "r1",
      messageID: "m1",
      type: "reasoning",
      bodyOmitted: true,
      bodyLoaded: false,
    });

    const loading = mount(ReasoningPart, {
      props: { part: { ...base, bodyPending: true } },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(true), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(loading.find("[data-reasoning-body-loading]").exists()).toBe(true);
    loading.unmount();

    const errored = mount(ReasoningPart, {
      props: { part: { ...base, bodyPending: false, bodyError: "fetch failed" } },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(true), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(errored.find("[data-reasoning-body-error]").text()).toContain("fetch failed");
    errored.unmount();

    const truncated = mount(ReasoningPart, {
      props: {
        part: part({
          id: "r2",
          messageID: "m2",
          type: "reasoning",
          text: "short body",
          bodyLoaded: true,
          truncation: { reason: "trimmed" },
        }),
      },
      global: {
        provide: { [TRANSCRIPT_DETAIL_SCOPE]: detailScope(true), [TRANSCRIPT_PART_BODY]: body },
      },
    });
    await nextTick();
    expect(truncated.find(".chat-reasoning__text").text()).toContain("short body");
    load.mockClear();
    await truncated.find("[data-reasoning-show-full]").trigger("click");
    expect(load).toHaveBeenCalledWith("m2", "r2", { full: true });
    truncated.unmount();
  });
});
