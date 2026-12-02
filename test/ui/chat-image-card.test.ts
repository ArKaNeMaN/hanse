import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentViewFromFilePart } from "../../assets/chat-core.js";
import ChatAttachmentCard from "../../ui/components/chat/ChatAttachmentCard.vue";

afterEach(() => {
  document.body.innerHTML = "";
});

const base = {
  id: "att_1",
  name: "ui.png",
  mime: "image/png",
  size: 42,
  kind: "image" as const,
  mode: "inline" as const,
  state: "sent" as const,
  downloadURL: "/api/apps/alpha/agent-media/amed_1?project=p",
  inline: true,
};

describe("ChatAttachmentCard image rendering", () => {
  it("renders a large image button, caption, and origin", async () => {
    const onOpen = vi.fn();
    const wrapper = mount(ChatAttachmentCard, {
      props: { attachment: { ...base, caption: "Settings", origin: "agent" } },
      attrs: { onOpen },
    });
    expect(wrapper.classes()).toContain("attachment-card--image");
    expect(wrapper.attributes("data-origin")).toBe("agent");
    expect(wrapper.find("[data-attachment-open]").attributes("aria-label")).toBe(
      "Open image: ui.png",
    );
    expect(wrapper.find(".attachment-card__image").attributes("src")).toContain("/agent-media/");
    expect(wrapper.find(".attachment-card__caption").text()).toBe("Settings");
    const download = wrapper.find(".attachment-card__head [data-attachment-download]");
    expect(download.exists()).toBe(true);
    expect(download.attributes("aria-label")).toBe("Download ui.png");
    expect(download.find(".attachment-card__download-label").text()).toBe("Download");
    await wrapper.find("[data-attachment-open]").trigger("click");
    expect(onOpen).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("keeps non-image attachments compact", () => {
    const wrapper = mount(ChatAttachmentCard, {
      props: {
        attachment: {
          ...base,
          kind: "file",
          mode: "file",
          mime: "text/plain",
          downloadURL: "/api/apps/alpha/attachments/att_1?project=p",
        },
      },
    });
    expect(wrapper.classes()).not.toContain("attachment-card--image");
    expect(wrapper.find("[data-attachment-open]").exists()).toBe(false);
    expect(wrapper.find("[data-attachment-download]").exists()).toBe(true);
    const download = wrapper.find(".attachment-card__head [data-attachment-download]");
    expect(download.exists()).toBe(true);
    expect(download.attributes("aria-label")).toBe("Download ui.png");
    expect(download.find(".attachment-card__download-label").text()).toBe("Download");
    wrapper.unmount();
  });

  it("flips a failed image to unavailable and removes the download link", async () => {
    const wrapper = mount(ChatAttachmentCard, {
      props: { attachment: { ...base } },
    });
    expect(wrapper.find("[data-attachment-download]").exists()).toBe(true);
    await wrapper.find(".attachment-card__image").trigger("error");
    expect(wrapper.find(".attachment-card__image").exists()).toBe(false);
    expect(wrapper.find(".attachment-card__unavailable-image").text()).toContain(
      "Image unavailable",
    );
    expect(wrapper.find("[data-attachment-download]").exists()).toBe(false);
    const unavailable = wrapper.find("[data-attachment-unavailable]");
    expect(unavailable.exists()).toBe(true);
    expect(unavailable.classes()).toContain("attachment-card__unavailable");
    expect(unavailable.text()).toBe("Unavailable");
    wrapper.unmount();
  });

  it("shows the missing placeholder without an image", () => {
    const wrapper = mount(ChatAttachmentCard, {
      props: { attachment: { ...base, state: "missing" } },
    });
    expect(wrapper.find(".attachment-card__image").exists()).toBe(false);
    expect(wrapper.find("[data-attachment-missing]").exists()).toBe(true);
    wrapper.unmount();
  });
});

function agentFilePart(
  attachment: Record<string, unknown>,
  data: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "file",
    data: {
      type: "file",
      mime: "image/png",
      filename: "ui.png",
      url: "/api/apps/alpha/agent-media/amed_1?project=p",
      attachment: {
        id: "amed_1",
        size: 42,
        state: "sent",
        origin: "agent",
        ...attachment,
      },
      ...data,
    },
  };
}

function viewOf(part: Record<string, unknown>) {
  const view = attachmentViewFromFilePart(part);
  if (view === null) throw new Error("expected an attachment view");
  return view;
}

describe("ChatAttachmentCard for agent file delivery", () => {
  it("renders a 20 MiB safe PNG as the image card", () => {
    const view = viewOf(
      agentFilePart({ kind: "image", mode: "inline", inline: true, size: 20 * 1024 * 1024 }),
    );
    const wrapper = mount(ChatAttachmentCard, { props: { attachment: view } });
    expect(view).toMatchObject({ kind: "image", mode: "inline", inline: true });
    expect(wrapper.classes()).toContain("attachment-card--image");
    wrapper.unmount();
  });

  it("renders a 25 MiB PNG forced to file as the compact file card", () => {
    const view = viewOf(
      agentFilePart({ kind: "file", mode: "file", inline: false, size: 25 * 1024 * 1024 }),
    );
    const wrapper = mount(ChatAttachmentCard, { props: { attachment: view } });
    expect(view).toMatchObject({ kind: "file", mode: "file", inline: false });
    expect(wrapper.classes()).not.toContain("attachment-card--image");
    expect(wrapper.find("[data-attachment-download]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("renders an agent PDF as a compact card with Download", () => {
    const view = viewOf(
      agentFilePart(
        { kind: "pdf", mode: "file", inline: false },
        { mime: "application/pdf", filename: "report.pdf" },
      ),
    );
    const wrapper = mount(ChatAttachmentCard, { props: { attachment: view } });
    expect(view.kind).toBe("pdf");
    expect(wrapper.classes()).not.toContain("attachment-card--image");
    expect(wrapper.text()).toContain("report.pdf");
    expect(wrapper.find("[data-attachment-download]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("lets agent-origin metadata kind override the MIME-derived kind", () => {
    const view = viewOf(
      agentFilePart({ kind: "pdf", mode: "file", inline: false }, { mime: "image/png" }),
    );
    expect(view).toMatchObject({ kind: "pdf", inline: false });
  });

  it("derives image for a legacy operator row with a null kind", () => {
    const view = viewOf({
      type: "file",
      data: {
        type: "file",
        mime: "image/png",
        filename: "legacy.png",
        url: "/api/apps/alpha/attachments/att_1?project=p",
        attachment: { id: "att_1", size: 42, mode: "inline", kind: null },
      },
    });
    expect(view).toMatchObject({ kind: "image", inline: true });
    const wrapper = mount(ChatAttachmentCard, { props: { attachment: view } });
    expect(wrapper.classes()).toContain("attachment-card--image");
    wrapper.unmount();
  });
});
