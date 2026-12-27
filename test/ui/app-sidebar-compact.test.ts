import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { BootPayload, ChromeData } from "../../ui/boot.js";
import AppSidebar from "../../ui/components/AppSidebar.vue";
import { useChromeStore } from "../../ui/stores/chrome.js";
import { useShellStore } from "../../ui/stores/shell.js";

const TOOLTIP_ID = "sidebar-compact-tooltip";
const STORAGE_KEY = "hanse:ui:sidebar-compact";

const CHROME: ChromeData = {
  title: "Projects",
  active: "project",
  activeProjectId: "p/skills",
  breadcrumb: [
    { label: "Projects", href: "/projects" },
    { label: "skills-hub", href: "/projects/p%2Fskills" },
    { label: "Application" },
  ],
  projects: [
    { id: "p/skills", name: "skills-hub", appCount: 1 },
    { id: "p/ext", name: "ExtendedStats", appCount: 2 },
    { id: "p/alpha", name: "Alpha", appCount: 3 },
  ],
  masterHref: "/chat?app=master&project=hanse-master",
  pendingCount: 3,
  sshPendingCount: 1,
  settingsHref: "/projects/p%2Fskills/settings",
  skillsHref: "/projects/p%2Fskills/skills",
};

function boot(chrome: ChromeData = CHROME): BootPayload {
  return {
    route: { id: "project", params: { id: "p/skills" } },
    props: {},
    chrome,
    routeKey: JSON.stringify(["project", [["id", "p/skills"]], []]),
    operator: { name: "alice", initials: "AL" },
    topbar: { ideHref: "/ide/" },
  };
}

function router() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/projects", component: { template: "<div />" } },
      { path: "/projects/:id", component: { template: "<div />" } },
      { path: "/settings", component: { template: "<div />" } },
      { path: "/skills", component: { template: "<div />" } },
      { path: "/ssh", component: { template: "<div />" } },
      { path: "/handoffs", component: { template: "<div />" } },
      { path: "/chat", component: { template: "<div />" } },
    ],
  });
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    width,
    height,
    top,
    right: left + width,
    bottom: top + height,
    left,
    toJSON() {
      return {
        x: this.x,
        y: this.y,
        width: this.width,
        height: this.height,
        top: this.top,
        right: this.right,
        bottom: this.bottom,
        left: this.left,
      };
    },
  };
}

function must<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

let wrapper: VueWrapper | undefined;

function mountSidebar(options: { compact?: boolean; chrome?: ChromeData } = {}) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useChromeStore(pinia).initialize(boot(options.chrome));
  const shell = useShellStore(pinia);
  if (options.compact === true) {
    shell.setCompact(true);
  }
  wrapper = mount(AppSidebar, { global: { plugins: [pinia, router()] } });
  return { wrapper, shell };
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
}

function pointer(
  target: Element,
  type: "pointerover" | "pointerout",
  relatedTarget: EventTarget | null = null,
): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }));
}

function focus(
  target: Element,
  type: "focusin" | "focusout",
  relatedTarget: EventTarget | null = null,
): void {
  target.dispatchEvent(new FocusEvent(type, { bubbles: true, relatedTarget }));
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  document.documentElement.dataset.theme = "dark";
  document.body.innerHTML = '<aside id="sidebar"></aside>';
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  delete document.documentElement.dataset.theme;
  document.body.innerHTML = "";
});

describe("AppSidebar expanded defaults", () => {
  it("keeps titles, folder icons, and no compact labels or tooltips", async () => {
    const { wrapper: mounted } = mountSidebar();
    await nextTick();

    const collapse = must<HTMLElement>("[data-sidebar-collapse]");
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(collapse.getAttribute("aria-label")).toBe("Collapse sidebar");
    expect(collapse.getAttribute("title")).toBe("Collapse sidebar");
    expect(collapse.dataset.sidebarTip).toBe("Collapse sidebar");

    const themeToggle = must<HTMLElement>("[data-theme-toggle]");
    expect(themeToggle.getAttribute("title")).toBe("Switch theme");
    expect(themeToggle.dataset.sidebarTip).toBe("Switch to light theme");
    expect(themeToggle.getAttribute("aria-label")).toBe("Switch to light theme");

    const signOut = must<HTMLElement>(".sidebar__foot form button");
    expect(signOut.getAttribute("title")).toBe("Sign out");
    expect(signOut.dataset.sidebarTip).toBe("Sign out");
    expect(signOut.getAttribute("aria-label")).toBe("Sign out");

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    expect(overview.getAttribute("aria-label")).toBeNull();
    expect(overview.dataset.sidebarTip).toBe("Overview");

    const local = must<HTMLElement>("[data-nav-id='local']");
    expect(local.getAttribute("href")).toBe("/local");
    expect(local.textContent).toContain("Local");

    const project = must<HTMLElement>(".nav-item[data-project-id='p/skills']");
    expect(project.getAttribute("aria-label")).toBeNull();
    expect(project.querySelector(".nav-item__initials")).toBeNull();
    expect(project.querySelector("use[href='#i-folder']")).not.toBeNull();

    pointer(overview, "pointerover");
    focus(overview, "focusin");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    mounted.unmount();
    wrapper = undefined;
  });
});

describe("AppSidebar compact mode", () => {
  it("toggles compact state through the collapse control", async () => {
    const { wrapper: mounted, shell } = mountSidebar({ compact: true });
    await nextTick();

    const collapse = must<HTMLElement>("[data-sidebar-collapse]");
    expect(shell.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
    expect(collapse.getAttribute("aria-expanded")).toBe("false");
    expect(collapse.getAttribute("aria-label")).toBe("Expand sidebar");
    expect(collapse.dataset.sidebarTip).toBe("Expand sidebar");
    expect(collapse.getAttribute("title")).toBeNull();

    collapse.click();
    await settle();
    expect(shell.compact).toBe(false);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(collapse.getAttribute("aria-label")).toBe("Collapse sidebar");
    expect(collapse.dataset.sidebarTip).toBe("Collapse sidebar");
    expect(collapse.getAttribute("title")).toBe("Collapse sidebar");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("0");

    collapse.click();
    await settle();
    expect(shell.compact).toBe(true);
    expect(document.documentElement.dataset.sidebar).toBe("compact");
    expect(collapse.getAttribute("aria-expanded")).toBe("false");
    expect(collapse.getAttribute("aria-label")).toBe("Expand sidebar");
    expect(collapse.getAttribute("title")).toBeNull();

    mounted.unmount();
    wrapper = undefined;
  });

  it("omits native titles on compact theme, sign-out, and collapse controls", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const collapse = must<HTMLElement>("[data-sidebar-collapse]");
    const themeToggle = must<HTMLElement>("[data-theme-toggle]");
    const signOut = must<HTMLElement>(".sidebar__foot form button");
    expect(collapse.hasAttribute("title")).toBe(false);
    expect(themeToggle.hasAttribute("title")).toBe(false);
    expect(signOut.hasAttribute("title")).toBe(false);
    expect(themeToggle.getAttribute("aria-label")).toBe("Switch to light theme");
    expect(signOut.getAttribute("aria-label")).toBe("Sign out");

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    expect(overview.getAttribute("title")).toBeNull();

    mounted.unmount();
    wrapper = undefined;
  });

  it("gives every compact nav link an explicit accessible name with counts and pluralization", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const labels = [
      ["[data-nav-id='overview']", "Overview"],
      ["[data-nav-id='local']", "Local"],
      ["[data-sidebar-tip='Projects']", "Projects"],
      ["[data-sidebar-tip='Master']", "Master"],
      ["[data-sidebar-tip='Handoffs']", "Handoffs, 3 pending"],
      ["[data-sidebar-tip='Skills']", "Skills"],
      ["[data-sidebar-tip='Settings']", "Settings"],
      ["[data-sidebar-tip='SSH']", "SSH, 1 pending"],
      [".nav-item[data-project-id='p/skills']", "skills-hub, 1 app"],
      [".nav-item[data-project-id='p/ext']", "ExtendedStats, 2 apps"],
      [".nav-item[data-project-id='p/alpha']", "Alpha, 3 apps"],
      ["[data-sidebar-tip='All projects']", "All projects"],
    ] as const;

    for (const [selector, label] of labels) {
      expect(must<HTMLElement>(selector).getAttribute("aria-label")).toBe(label);
    }

    const links = Array.from(document.querySelectorAll<HTMLElement>("#sidebar-nav .nav-item"));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.getAttribute("aria-label")?.length ?? 0).toBeGreaterThan(0);
      expect(link.dataset.sidebarTip?.length ?? 0).toBeGreaterThan(0);
    }

    mounted.unmount();
    wrapper = undefined;
  });

  it("omits pending counts from compact names when there are none", async () => {
    const { wrapper: mounted } = mountSidebar({
      compact: true,
      chrome: { ...CHROME, pendingCount: 0, sshPendingCount: 0 },
    });
    await nextTick();

    expect(must<HTMLElement>("[data-sidebar-tip='Handoffs']").getAttribute("aria-label")).toBe(
      "Handoffs",
    );
    expect(must<HTMLElement>("[data-sidebar-tip='SSH']").getAttribute("aria-label")).toBe("SSH");

    mounted.unmount();
    wrapper = undefined;
  });

  it("renders project initials and keeps the active check mark", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const skills = must<HTMLElement>(".nav-item[data-project-id='p/skills']");
    const skillsInitials = skills.querySelector<HTMLElement>(".nav-item__initials");
    expect(skillsInitials?.textContent).toBe("SH");
    expect(skillsInitials?.getAttribute("aria-hidden")).toBe("true");
    expect(skills.querySelector("use[href='#i-folder']")).toBeNull();
    expect(skills.getAttribute("aria-current")).toBe("page");

    const mark = skills.querySelector<HTMLElement>(".nav-item__mark");
    expect(mark).not.toBeNull();
    expect(mark?.querySelector("use[href='#i-check']")).not.toBeNull();

    const extended = must<HTMLElement>(".nav-item[data-project-id='p/ext']");
    expect(extended.querySelector(".nav-item__initials")?.textContent).toBe("ES");
    expect(extended.querySelector("use[href='#i-folder']")).toBeNull();
    expect(extended.querySelector(".nav-item__mark")).toBeNull();

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    expect(overview.querySelector(".nav-item__initials")).toBeNull();
    expect(overview.querySelector("use[href='#i-dashboard']")).not.toBeNull();

    mounted.unmount();
    wrapper = undefined;
  });
});

describe("AppSidebar compact tooltip", () => {
  it("shows on pointerover with role, id, aria-describedby, text, and coordinates", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    overview.getBoundingClientRect = () => rect(100, 200, 48, 32);
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();

    pointer(overview, "pointerover");
    await settle();

    const tip = document.getElementById(TOOLTIP_ID);
    expect(tip).not.toBeNull();
    expect(tip?.getAttribute("role")).toBe("tooltip");
    expect(tip?.hasAttribute("data-sidebar-tooltip")).toBe(true);
    expect(tip?.classList.contains("tooltip")).toBe(true);
    expect(tip?.classList.contains("tooltip--right")).toBe(true);
    expect(tip?.textContent).toBe("Overview");
    expect(overview.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);
    expect(tip?.style.left).toBe("156px");
    expect(tip?.style.top).toBe("216px");

    mounted.unmount();
    wrapper = undefined;
  });

  it("shows on focusin and hides on focusout removing aria-describedby", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const project = must<HTMLElement>(".nav-item[data-project-id='p/ext']");
    focus(project, "focusin");
    await settle();

    const tip = document.getElementById(TOOLTIP_ID);
    expect(tip?.textContent).toBe("ExtendedStats");
    expect(project.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);

    focus(project, "focusout");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(project.hasAttribute("aria-describedby")).toBe(false);

    mounted.unmount();
    wrapper = undefined;
  });

  it("prefers the focused target over hovered and falls back when focus leaves", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    const skills = must<HTMLElement>("[data-sidebar-tip='Skills']");
    const handoffs = must<HTMLElement>("[data-sidebar-tip='Handoffs']");

    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Overview");
    expect(overview.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);

    focus(skills, "focusin");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Skills");
    expect(skills.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    pointer(handoffs, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Skills");
    expect(skills.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);
    expect(handoffs.hasAttribute("aria-describedby")).toBe(false);

    focus(skills, "focusout");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Handoffs");
    expect(handoffs.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);
    expect(skills.hasAttribute("aria-describedby")).toBe(false);

    mounted.unmount();
    wrapper = undefined;
  });

  it("moves aria-describedby when the hover target switches", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    const skills = must<HTMLElement>("[data-sidebar-tip='Skills']");

    pointer(overview, "pointerover");
    await settle();
    expect(overview.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);

    pointer(skills, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Skills");
    expect(skills.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    mounted.unmount();
    wrapper = undefined;
  });

  it("ignores pointerout inside the same trigger and hides when leaving", async () => {
    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();

    const project = must<HTMLElement>(".nav-item[data-project-id='p/skills']");
    const child = must<HTMLElement>(".nav-item[data-project-id='p/skills'] .nav-item__label");
    const other = must<HTMLElement>("[data-sidebar-tip='Skills']");

    pointer(project, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("skills-hub");

    pointer(project, "pointerout", child);
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();
    expect(project.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);

    pointer(other, "pointerout");
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();
    expect(project.getAttribute("aria-describedby")).toBe(TOOLTIP_ID);

    pointer(project, "pointerout", document.body);
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(project.hasAttribute("aria-describedby")).toBe(false);

    mounted.unmount();
    wrapper = undefined;
  });

  it("clamps the measured tooltip inside the viewport margins", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.id === TOOLTIP_ID) {
        return rect(0, 0, 240, 200);
      }
      if (this.dataset.sidebarTip === "Overview") {
        return rect(10, 740, 48, 32);
      }
      return rect(0, 0, 0, 0);
    });

    const { wrapper: mounted } = mountSidebar({ compact: true });
    await nextTick();
    const overview = must<HTMLElement>("[data-nav-id='overview']");

    pointer(overview, "pointerover");
    await settle();

    const tip = document.getElementById(TOOLTIP_ID);
    expect(tip?.style.left).toBe("66px");
    expect(tip?.style.top).toBe(`${window.innerHeight - 24 - 100}px`);

    mounted.unmount();
    wrapper = undefined;
  });

  it("hides on nav scroll, window resize, compact off, and unmount", async () => {
    const { wrapper: mounted, shell } = mountSidebar({ compact: true });
    await nextTick();

    const overview = must<HTMLElement>("[data-nav-id='overview']");

    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();

    overview.dispatchEvent(new Event("scroll"));
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();

    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();

    shell.setCompact(false);
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    shell.setCompact(true);
    await nextTick();
    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).not.toBeNull();

    const removeListener = vi.spyOn(window, "removeEventListener");
    mounted.unmount();
    wrapper = undefined;
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);
    expect(removeListener).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("does not show tooltips when expanded", async () => {
    const { wrapper: mounted, shell } = mountSidebar();
    await nextTick();

    const overview = must<HTMLElement>("[data-nav-id='overview']");
    pointer(overview, "pointerover");
    focus(overview, "focusin");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)).toBeNull();
    expect(overview.hasAttribute("aria-describedby")).toBe(false);

    shell.setCompact(true);
    await settle();
    pointer(overview, "pointerout");
    pointer(overview, "pointerover");
    await settle();
    expect(document.getElementById(TOOLTIP_ID)?.textContent).toBe("Overview");

    mounted.unmount();
    wrapper = undefined;
  });
});
