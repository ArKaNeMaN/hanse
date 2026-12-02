import { type DOMWrapper, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { createTranscriptMemory } from "../../ui/chat/transcript-memory.js";
import ToolPart from "../../ui/components/chat/ToolPart.vue";
import { detailProvide } from "./chat-detail-scope.js";
import { part } from "./chat-render-support.js";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function tool(
  id: string,
  toolName: string,
  options: {
    status?: string;
    output?: string;
    input?: Record<string, unknown>;
    error?: string;
  } = {},
) {
  const status = options.status ?? "completed";
  return part({
    id,
    type: "tool",
    status,
    data: {
      id,
      type: "tool",
      tool: toolName,
      state: {
        status,
        input: options.input ?? {},
        metadata: options.output === undefined ? {} : { output: options.output },
        ...(options.output === undefined ? {} : { output: options.output }),
        ...(options.error === undefined ? {} : { error: options.error }),
      },
    },
  });
}

async function setOpen(details: DOMWrapper<Element>, open: boolean): Promise<void> {
  const element = details.element as HTMLDetailsElement;
  element.open = open;
  await details.trigger("toggle");
  await nextTick();
}

async function openTool(wrapper: VueWrapper): Promise<void> {
  await setOpen(wrapper.find("details"), true);
}

describe("ToolPart", () => {
  it("coalesces running output to 100 ms and flushes the final text", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const first = tool("t1", "bash", { status: "running", output: "line one" });
    const wrapper = mount(ToolPart, { props: { part: first } });
    await nextTick();
    expect(wrapper.find("[data-tool-output]").exists()).toBe(false);

    await openTool(wrapper);
    expect(wrapper.find("[data-tool-output]").text()).toBe("line one");

    await wrapper.setProps({
      part: tool("t1", "bash", { status: "running", output: "line one\nline two" }),
    });
    await nextTick();
    expect(wrapper.find("[data-tool-output]").text()).toBe("line one");
    vi.advanceTimersByTime(99);
    await nextTick();
    expect(wrapper.find("[data-tool-output]").text()).toBe("line one");
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(wrapper.find("[data-tool-output]").text()).toContain("line two");
    wrapper.unmount();
  });

  it("renders the bash tail in a pre node and completed updates immediately", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "bash", {
          status: "completed",
          input: { command: "npm test" },
          output: "test output\nall green",
        }),
      },
    });
    await nextTick();
    expect(wrapper.find("[data-tool-output]").exists()).toBe(false);
    expect(wrapper.find("summary").text()).toContain("npm test");

    await openTool(wrapper);
    const output = wrapper.find("[data-tool-output]");
    expect(output.element.tagName).toBe("PRE");
    expect(output.text()).toContain("all green");
    wrapper.unmount();
  });

  it("renders structured Hanse tool fields as key/value nodes, not raw HTML", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_list_dir", {
          output: JSON.stringify({ path: "src", entries: [{ name: "<script>x</script>" }] }),
        }),
      },
    });
    await nextTick();
    expect(wrapper.find(".tool-kv").exists()).toBe(false);

    await openTool(wrapper);
    expect(wrapper.find(".tool-kv").exists()).toBe(true);
    expect(wrapper.find(".tool-kv").text()).toContain("path");
    expect(wrapper.find(".tool-kv").text()).toContain("src");
    expect(wrapper.find(".tool-code--json").text()).toContain("<script>x</script>");
    expect(wrapper.findAll("script")).toHaveLength(0);
    wrapper.unmount();
  });

  it("renders a JSON array output instead of an empty structured card", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_list_dir", {
          output: JSON.stringify(["<script>x</script>", { path: "src", count: 2 }]),
        }),
      },
    });
    await nextTick();
    await openTool(wrapper);
    expect(wrapper.find(".tool-code--json").text()).toContain("<script>x</script>");
    expect(wrapper.find(".tool-code--json").text()).toContain('"count": 2');
    expect(wrapper.findAll("script")).toHaveLength(0);
    wrapper.unmount();
  });

  it("renders todowrite items with their status", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "todowrite", {
          input: {
            todos: [
              { status: "completed", content: "Write tests" },
              { status: "in_progress", content: "Run tests" },
            ],
          },
        }),
      },
    });
    await nextTick();
    expect(wrapper.find("[data-tool-todos]").exists()).toBe(false);

    await openTool(wrapper);
    const items = wrapper.findAll("[data-tool-todos] li");
    expect(items).toHaveLength(2);
    expect(items[0]?.attributes("data-status")).toBe("completed");
    expect(wrapper.text()).toContain("Run tests");
    wrapper.unmount();
  });

  it("opens an error tool and renders a failure card", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_ssh_exec", {
          status: "completed",
          output: JSON.stringify({ ok: false, code: "no_host", message: "no such host" }),
        }),
      },
    });
    await nextTick();
    expect(wrapper.find("[data-tool-error]").exists()).toBe(false);

    await openTool(wrapper);
    expect(wrapper.find("[data-tool-error]").text()).toContain("no_host");
    expect(wrapper.find("[data-tool-error]").text()).toContain("no such host");

    const error = tool("t2", "bash", { status: "error", output: "", error: "command failed" });
    const errored = mount(ToolPart, { props: { part: error } });
    await nextTick();
    expect(errored.find("details").attributes("open")).toBeDefined();
    expect(errored.find("[data-tool-output]").text()).toContain("command failed");
    wrapper.unmount();
    errored.unmount();
  });

  it("opens an error tool even when the memory says closed", async () => {
    const error = tool("t-error", "bash", {
      status: "error",
      output: "",
      error: "command failed",
    });
    const memory = createTranscriptMemory("scope");
    memory.setOpen(error.id, false);

    const wrapper = mount(ToolPart, {
      props: { part: error },
      global: { provide: detailProvide(memory) },
    });
    await nextTick();

    expect((wrapper.find("details").element as HTMLDetailsElement).open).toBe(true);
    expect(wrapper.find("[data-tool-output]").text()).toContain("command failed");
    wrapper.unmount();
  });

  it("remembers an open tool across a remount", async () => {
    const memory = createTranscriptMemory("scope");
    const options = {
      props: {
        part: tool("t1", "bash", {
          status: "completed",
          input: { command: "npm test" },
          output: "all green",
        }),
      },
      global: { provide: detailProvide(memory) },
    } as const;

    const wrapper = mount(ToolPart, options);
    await nextTick();
    await openTool(wrapper);
    expect(wrapper.find("[data-tool-output]").text()).toContain("all green");
    wrapper.unmount();

    const remounted = mount(ToolPart, options);
    await nextTick();
    expect((remounted.find("details").element as HTMLDetailsElement).open).toBe(true);
    expect(remounted.find("[data-tool-output]").text()).toContain("all green");
    remounted.unmount();
  });

  it("renders show_image as a compact action card without raw JSON", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_show_image", {
          status: "completed",
          output: JSON.stringify({ ok: true, id: "amed_1", name: "ui.png" }),
        }),
      },
    });
    await nextTick();
    expect(wrapper.find(".tool-call--image").exists()).toBe(true);
    expect(wrapper.find("details").exists()).toBe(false);
    expect(wrapper.text()).toContain("ui.png");
    expect(wrapper.text()).not.toContain('"ok"');
    wrapper.unmount();
  });

  it("renders send_file as a compact file card with the sanitized name", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_send_file", {
          status: "completed",
          input: { path: "/host/secret/report.pdf" },
          output: JSON.stringify({ ok: true, id: "amed_1", name: "report.pdf" }),
        }),
      },
    });
    await nextTick();
    expect(wrapper.find(".tool-call--image").exists()).toBe(true);
    expect(wrapper.find("details").exists()).toBe(false);
    expect(wrapper.text()).toContain("Send file");
    expect(wrapper.text()).toContain("report.pdf");
    expect(wrapper.text()).not.toContain('"ok"');
    expect(wrapper.text()).not.toContain("/host/secret");
    expect(wrapper.find(".tool-call--image svg").html()).toContain("M15 2H6");
    wrapper.unmount();
  });

  it("renders a failed send_file envelope as the normal error card, not the compact card", async () => {
    const wrapper = mount(ToolPart, {
      props: {
        part: tool("t1", "hanse_send_file", {
          status: "completed",
          output: JSON.stringify({
            ok: false,
            code: "file_too_large",
            message: "file is too large",
          }),
        }),
      },
    });
    await nextTick();
    expect(wrapper.find(".tool-call--image").exists()).toBe(false);
    expect(wrapper.find("details").exists()).toBe(true);
    await openTool(wrapper);
    expect(wrapper.find("[data-tool-error]").text()).toContain("file_too_large");
    expect(wrapper.find("[data-tool-error]").text()).toContain("file is too large");
    wrapper.unmount();
  });
});
