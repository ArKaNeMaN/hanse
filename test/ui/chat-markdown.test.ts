import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { renderMarkdown } from "../../assets/markdown.js";
import MarkdownBlock from "../../ui/components/chat/MarkdownBlock.vue";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("MarkdownBlock", () => {
  it("renders GFM tables through the shared capped parser", async () => {
    const wrapper = mount(MarkdownBlock, {
      props: { text: "| Name | Value |\n| --- | ---: |\n| alpha | 1 |\n| beta | 2 |" },
      attachTo: document.body,
    });
    await nextTick();
    expect(wrapper.findAll("table")).toHaveLength(1);
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
    expect(wrapper.find("th").attributes("scope")).toBe("col");
    wrapper.unmount();
  });

  it("renders fenced JSON code with its language and content", async () => {
    const wrapper = mount(MarkdownBlock, {
      props: {
        text: '```json\n{"name":"alpha","values":[1,true,null]}\n```',
        sealed: true,
      },
      attachTo: document.body,
    });
    await nextTick();
    const code = wrapper.find("pre code");
    expect(code.attributes("data-language")).toBe("json");
    expect(code.text()).toContain('"name":"alpha"');
    expect(wrapper.findAll("pre")).toHaveLength(1);
    wrapper.unmount();
  });

  it("clears the previous nodes before rendering new text", async () => {
    const wrapper = mount(MarkdownBlock, { props: { text: "First paragraph", sealed: true } });
    await nextTick();
    expect(wrapper.text()).toContain("First paragraph");
    await wrapper.setProps({ text: "Second paragraph", sealed: true });
    await nextTick();
    expect(wrapper.text()).toBe("Second paragraph");
    expect(wrapper.findAll("p")).toHaveLength(1);
    expect(wrapper.text()).not.toContain("First paragraph");
    wrapper.unmount();
  });

  it("throttles streaming renders to 50 ms and renders once on seal", async () => {
    vi.useFakeTimers();
    const wrapper = mount(MarkdownBlock, { props: { text: "a", sealed: false } });
    await nextTick();
    expect(wrapper.text()).toBe("a");

    await wrapper.setProps({ text: "ab", sealed: false });
    await nextTick();
    expect(wrapper.text()).toBe("a");
    vi.advanceTimersByTime(49);
    await nextTick();
    expect(wrapper.text()).toBe("a");
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(wrapper.text()).toBe("ab");

    await wrapper.setProps({ text: "abc", sealed: false });
    await nextTick();
    await wrapper.setProps({ text: "abcd", sealed: true });
    await nextTick();
    expect(wrapper.text()).toBe("abcd");
    wrapper.unmount();
  });

  it("keeps adversarial HTML/XML as text and never creates script/image nodes", async () => {
    const text =
      '<script>alert("x")</script>\n\n<img src=x onerror="alert(1)">\n\n<system-reminder>secret</system-reminder>';
    const wrapper = mount(MarkdownBlock, { props: { text } });
    await nextTick();
    expect(wrapper.findAll("script")).toHaveLength(0);
    expect(wrapper.findAll("img")).toHaveLength(0);
    expect(wrapper.text()).toContain("<script>");
    expect(wrapper.text()).toContain("<system-reminder>");
    wrapper.unmount();
  });

  it("caps tables at 16 columns and 200 body rows", async () => {
    const tooWide = `|${Array.from({ length: 17 }, (_, index) => `c${index}`).join("|")}|\n|${Array.from(
      { length: 17 },
      () => "---",
    ).join("|")}|`;
    const wide = mount(MarkdownBlock, { props: { text: tooWide } });
    await nextTick();
    expect(wide.findAll("table")).toHaveLength(0);
    wide.unmount();

    const rows = Array.from({ length: 205 }, (_, index) => `| row ${index} |`).join("\n");
    const tall = mount(MarkdownBlock, { props: { text: `| Value |\n| --- |\n${rows}` } });
    await nextTick();
    expect(tall.findAll("tbody tr")).toHaveLength(200);
    expect(tall.text()).toContain("Table truncated to 200 rows.");
    tall.unmount();
  });
});

function render(text: string): HTMLElement {
  const node = document.createElement("div");
  renderMarkdown(node, text);
  return node;
}

describe("renderMarkdown parser", () => {
  it.each(["- ", "* ", "1. ", "# "])(
    "renders an empty block marker %j as text without stalling",
    (marker) => {
      const node = render(`before\n${marker}\nafter`);
      expect(node.querySelectorAll("ul, ol, h3, h4, h5")).toHaveLength(0);
      expect(node.textContent).toContain("before");
      expect(node.textContent).toContain(marker.trim());
      expect(node.textContent).toContain("after");
    },
  );

  it("keeps malformed list markers from swallowing following items", () => {
    const node = render("- \n- item");
    expect(node.querySelectorAll("ul li")).toHaveLength(1);
    expect(node.querySelector("ul li")?.textContent).toBe("item");
    expect(node.querySelector("p")?.textContent).toBe("- ");
  });

  it("keeps intraword underscores literal, including Cyrillic words", () => {
    const text = "snake_case and другое_слово_третье";
    const node = render(text);
    expect(node.querySelectorAll("em, strong")).toHaveLength(0);
    expect(node.textContent).toBe(text);
  });

  it("emphasizes underscore pairs only at word boundaries", () => {
    const node = render("_italic_ (_also_) and _two words_, then ._dotted_. foo_bar_baz");
    expect([...node.querySelectorAll("em")].map((node) => node.textContent)).toEqual([
      "italic",
      "also",
      "two words",
      "dotted",
    ]);
    expect(node.textContent).toContain("foo_bar_baz");
  });

  it("does not pair underscores across separate words", () => {
    const text = "first_word. second_word and _open _only";
    const node = render(text);
    expect(node.querySelectorAll("em")).toHaveLength(0);
    expect(node.textContent).toBe(text);
  });

  it("keeps spaced asterisks literal and allows intraword asterisks", () => {
    const spaced = render("2 * 3 and 4 * 5");
    expect(spaced.querySelectorAll("em")).toHaveLength(0);
    expect(spaced.textContent).toBe("2 * 3 and 4 * 5");

    const inner = render("foo*bar*baz");
    expect(inner.querySelector("em")?.textContent).toBe("bar");
  });

  it("requires bold delimiters to hug non-whitespace content", () => {
    const spaced = render("** bold **");
    expect(spaced.querySelectorAll("strong")).toHaveLength(0);

    const bold = render("a **bold text** b");
    expect(bold.querySelector("strong")?.textContent).toBe("bold text");
  });

  it("renders emphasis nested inside bold and italic", () => {
    const node = render("**bold _italic_** and _italic **bold**_");
    const strongs = [...node.querySelectorAll("strong")];
    const ems = [...node.querySelectorAll("em")];
    expect(strongs).toHaveLength(2);
    expect(ems).toHaveLength(2);
    expect(strongs[0]?.querySelector("em")?.textContent).toBe("italic");
    expect(ems[1]?.querySelector("strong")?.textContent).toBe("bold");
  });
});
