<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { ChromeProject } from "../boot.js";
import { projectInitials } from "../project-initials.js";
import { useChromeStore } from "../stores/chrome.js";
import { useShellStore } from "../stores/shell.js";
import { useThemeStore } from "../stores/theme.js";
import AppIcon from "./AppIcon.vue";
import SmartLink from "./SmartLink.vue";

const chrome = useChromeStore();
const shell = useShellStore();
const theme = useThemeStore();
const { t } = useI18n({ useScope: "global" });

const TOOLTIP_ID = "sidebar-compact-tooltip";
const TIP_OFFSET_PX = 8; // --space-2
const TIP_MARGIN_TOP_PX = 8; // --space-2
const TIP_MARGIN_BOTTOM_PX = 24; // --space-6

const data = computed(() => chrome.current);
const operator = computed(() => chrome.operator);

const projects = computed<readonly ChromeProject[]>(() => {
  const all = data.value?.projects ?? [];
  let shown = all.slice(0, 6);
  const activeId = data.value?.activeProjectId;
  if (activeId !== undefined && !shown.some((project) => project.id === activeId)) {
    const active = all.filter((project) => project.id === activeId);
    const rest = all.filter((project) => project.id !== activeId);
    shown = [...active, ...rest.slice(0, Math.max(0, 6 - active.length))];
  }
  return shown;
});

function isActive(navId: string): boolean {
  return data.value?.active === navId;
}

function projectHref(id: string): string {
  return `/projects/${encodeURIComponent(id)}`;
}

const handoffsLabel = computed(() => {
  const count = data.value?.pendingCount ?? 0;
  return count > 0
    ? t("common.shell.handoffsPending", { count }, count)
    : t("route.handoffs.label");
});

const sshLabel = computed(() => {
  const count = data.value?.sshPendingCount ?? 0;
  return count > 0 ? t("common.shell.sshPending", { count }, count) : t("route.ssh.label");
});

function projectLabel(name: string, appCount: number): string {
  return t("common.shell.projectApps", { name, count: appCount }, appCount);
}

const hoveredTip = ref<HTMLElement | null>(null);
const focusedTip = ref<HTMLElement | null>(null);
const tipTarget = ref<HTMLElement | null>(null);
const tipLabel = ref("");
const tipLeft = ref(0);
const tipTop = ref(0);
const tipRef = ref<HTMLElement | null>(null);
let describedTarget: HTMLElement | null = null;
let tipSequence = 0;

const tipStyle = computed(() => ({
  left: `${tipLeft.value}px`,
  top: `${tipTop.value}px`,
}));

function clearTip(): void {
  tipSequence += 1;
  if (describedTarget !== null) {
    describedTarget.removeAttribute("aria-describedby");
    describedTarget = null;
  }
  tipTarget.value = null;
  tipLabel.value = "";
}

function clampTipTop(center: number, height: number): number {
  const viewportHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  const half = height / 2;
  const min = TIP_MARGIN_TOP_PX + half;
  const max = Math.max(min, viewportHeight - TIP_MARGIN_BOTTOM_PX - half);
  return Math.min(Math.max(center, min), max);
}

function showTip(target: HTMLElement): void {
  const label = target.dataset.sidebarTip;
  if (label === undefined || label.length === 0) {
    clearTip();
    return;
  }
  if (describedTarget !== null && describedTarget !== target) {
    describedTarget.removeAttribute("aria-describedby");
  }
  describedTarget = target;
  target.setAttribute("aria-describedby", TOOLTIP_ID);

  const rect = target.getBoundingClientRect();
  const center = rect.top + rect.height / 2;
  tipLabel.value = label;
  tipLeft.value = rect.right + TIP_OFFSET_PX;
  tipTop.value = center;
  tipTarget.value = target;
  const sequence = ++tipSequence;
  void nextTick().then(() => {
    if (sequence !== tipSequence || !shell.compact) {
      return;
    }
    if (tipTarget.value !== target) {
      return;
    }
    const height = tipRef.value?.getBoundingClientRect().height ?? 0;
    tipTop.value = clampTipTop(center, height);
  });
}

function syncTip(): void {
  const target = shell.compact ? (focusedTip.value ?? hoveredTip.value) : null;
  if (target === null) {
    clearTip();
    return;
  }
  showTip(target);
}

function tipTrigger(event: Event): HTMLElement | null {
  const target = event.target;
  if (!(target instanceof Element)) {
    return null;
  }
  return target.closest<HTMLElement>("[data-sidebar-tip]");
}

function withinTrigger(trigger: HTMLElement, target: EventTarget | null): boolean {
  return target instanceof Node && trigger.contains(target);
}

function onPointerOver(event: MouseEvent): void {
  if (!shell.compact) {
    return;
  }
  const trigger = tipTrigger(event);
  if (trigger === null || hoveredTip.value === trigger) {
    return;
  }
  hoveredTip.value = trigger;
  syncTip();
}

function onPointerOut(event: MouseEvent): void {
  const trigger = tipTrigger(event);
  if (trigger === null || hoveredTip.value !== trigger) {
    return;
  }
  if (withinTrigger(trigger, event.relatedTarget)) {
    return;
  }
  hoveredTip.value = null;
  syncTip();
}

function onFocusIn(event: FocusEvent): void {
  if (!shell.compact) {
    return;
  }
  const trigger = tipTrigger(event);
  if (trigger === null || focusedTip.value === trigger) {
    return;
  }
  focusedTip.value = trigger;
  syncTip();
}

function onFocusOut(event: FocusEvent): void {
  const trigger = tipTrigger(event);
  if (trigger === null || focusedTip.value !== trigger) {
    return;
  }
  if (withinTrigger(trigger, event.relatedTarget)) {
    return;
  }
  focusedTip.value = null;
  syncTip();
}

function hideTip(): void {
  hoveredTip.value = null;
  focusedTip.value = null;
  clearTip();
}

watch(
  () => shell.compact,
  (compact) => {
    if (!compact) {
      hideTip();
    }
  },
);

function onWindowResize(): void {
  hideTip();
}

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("resize", onWindowResize);
  }
  hideTip();
});
</script>

<template>
  <Teleport to="#sidebar">
    <div
      v-if="data !== undefined"
      class="sidebar__head"
      @pointerover="onPointerOver"
      @pointerout="onPointerOut"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
    >
      <a class="wordmark" href="/">hanse</a>
      <span class="sidebar__kicker">{{ t("common.shell.coordinator") }}</span>
      <button
        class="btn btn-ghost btn-icon btn-sm sidebar__collapse"
        type="button"
        data-sidebar-collapse
        aria-controls="sidebar-nav"
        :aria-expanded="shell.compact ? 'false' : 'true'"
        :aria-label="
          shell.compact ? t('common.shell.expandSidebar') : t('common.shell.collapseSidebar')
        "
        :title="shell.compact ? undefined : t('common.shell.collapseSidebar')"
        :data-sidebar-tip="
          shell.compact ? t('common.shell.expandSidebar') : t('common.shell.collapseSidebar')
        "
        @click="shell.toggleCompact()"
      >
        <AppIcon name="panel-left" />
      </button>
      <button
        class="btn btn-ghost btn-icon btn-sm sidebar__close"
        type="button"
        data-nav-close
        :aria-label="t('common.shell.closeNavigation')"
      >
        <AppIcon name="x" />
      </button>
    </div>
    <nav
      v-if="data !== undefined"
      class="sidebar__nav"
      id="sidebar-nav"
      :aria-label="t('common.shell.workspace')"
      :data-nav-id="data.active"
      :data-project-id="data.activeProjectId"
      @pointerover="onPointerOver"
      @pointerout="onPointerOut"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
      @scroll.capture="hideTip"
    >
      <p class="nav-label">{{ t("route.workbench") }}</p>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('overview') }"
        to="/"
        data-nav-id="overview"
        :data-sidebar-tip="t('route.overview.label')"
        :aria-label="shell.compact ? t('route.overview.label') : undefined"
        :aria-current="isActive('overview') ? 'page' : undefined"
      >
        <AppIcon name="dashboard" />
        <span class="nav-item__label">{{ t("route.overview.label") }}</span>
        <span v-if="isActive('overview')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('local') }"
        to="/local"
        data-nav-id="local"
        :data-sidebar-tip="t('route.local.label')"
        :aria-label="shell.compact ? t('route.local.label') : undefined"
        :aria-current="isActive('local') ? 'page' : undefined"
      >
        <AppIcon name="message" />
        <span class="nav-item__label">{{ t("route.local.label") }}</span>
        <span v-if="isActive('local')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('projects') }"
        to="/projects"
        data-nav-id="projects"
        :data-sidebar-tip="t('route.projects.label')"
        :aria-label="shell.compact ? t('route.projects.label') : undefined"
        :aria-current="isActive('projects') ? 'page' : undefined"
      >
        <AppIcon name="folder" />
        <span class="nav-item__label">{{ t("route.projects.label") }}</span>
        <span v-if="isActive('projects')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :to="data.masterHref"
        data-nav-id="master"
        :data-sidebar-tip="t('common.shell.master')"
        :aria-label="shell.compact ? t('common.shell.master') : undefined"
        :aria-current="undefined"
      >
        <AppIcon name="gauge" />
        <span class="nav-item__label">{{ t("common.shell.master") }}</span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('handoffs') }"
        to="/handoffs"
        data-nav-id="handoffs"
        :data-sidebar-tip="t('route.handoffs.label')"
        :aria-label="shell.compact ? handoffsLabel : undefined"
        :aria-current="isActive('handoffs') ? 'page' : undefined"
      >
        <AppIcon name="branch" />
        <span class="nav-item__label">{{ t("route.handoffs.label") }}</span>
        <span v-if="isActive('handoffs')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
        <span class="nav-item__count">{{ data.pendingCount }}</span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('skills') }"
        :to="data.skillsHref ?? '/skills'"
        data-nav-id="skills"
        :data-sidebar-tip="t('route.skills.label')"
        :aria-label="shell.compact ? t('route.skills.label') : undefined"
        :aria-current="isActive('skills') ? 'page' : undefined"
      >
        <AppIcon name="code" />
        <span class="nav-item__label">{{ t("route.skills.label") }}</span>
        <span v-if="isActive('skills')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('settings') }"
        :to="data.settingsHref ?? '/settings'"
        data-nav-id="settings"
        :data-sidebar-tip="t('route.settings.label')"
        :aria-label="shell.compact ? t('route.settings.label') : undefined"
        :aria-current="isActive('settings') ? 'page' : undefined"
      >
        <AppIcon name="settings" />
        <span class="nav-item__label">{{ t("route.settings.label") }}</span>
        <span v-if="isActive('settings')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        :class="{ 'is-active': isActive('ssh') }"
        to="/ssh"
        data-nav-id="ssh"
        :data-sidebar-tip="t('route.ssh.label')"
        :aria-label="shell.compact ? sshLabel : undefined"
        :aria-current="isActive('ssh') ? 'page' : undefined"
      >
        <AppIcon name="terminal" />
        <span class="nav-item__label">{{ t("route.ssh.label") }}</span>
        <span v-if="isActive('ssh')" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
        <span class="nav-item__count">{{ data.sshPendingCount }}</span>
      </SmartLink>

      <p class="nav-label">{{ t("route.projects.label") }}</p>
      <SmartLink
        v-for="project in projects"
        :key="project.id"
        class="nav-item"
        :class="{ 'is-active': data.activeProjectId === project.id }"
        :to="projectHref(project.id)"
        :data-project-id="project.id"
        :data-sidebar-tip="project.name"
        :aria-label="shell.compact ? projectLabel(project.name, project.appCount) : undefined"
        :aria-current="data.activeProjectId === project.id ? 'page' : undefined"
      >
        <span v-if="shell.compact" class="nav-item__initials" aria-hidden="true">{{
          projectInitials(project.name)
        }}</span>
        <AppIcon v-else name="folder" />
        <span class="nav-item__label">{{ project.name }}</span>
        <span v-if="data.activeProjectId === project.id" class="nav-item__mark">
          <AppIcon name="check" class-name="icon--sm" />
        </span>
        <span class="nav-item__count">{{ project.appCount }}</span>
      </SmartLink>
      <SmartLink
        class="nav-item"
        to="/projects"
        data-nav-id="projects"
        :data-sidebar-tip="t('common.shell.allProjects')"
        :aria-label="shell.compact ? t('common.shell.allProjects') : undefined"
        :aria-current="undefined"
      >
        <AppIcon name="layers" />
        <span class="nav-item__label">{{ t("common.shell.allProjects") }}</span>
      </SmartLink>
    </nav>
    <div
      v-if="data !== undefined"
      class="sidebar__foot"
      @pointerover="onPointerOver"
      @pointerout="onPointerOut"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
    >
      <span class="avatar avatar--sm">{{ operator?.initials ?? "OP" }}</span>
      <span class="sidebar__operator">{{
        operator?.name ?? t("common.shell.operatorFallback")
      }}</span>
      <button
        class="btn btn-ghost btn-sm theme-toggle"
        type="button"
        data-theme-toggle
        :data-sidebar-tip="theme.ariaLabel"
        :aria-label="theme.ariaLabel"
        :title="shell.compact ? undefined : t('common.shell.switchTheme')"
        @click="theme.toggle()"
      >
        <span class="theme-toggle__icon" data-theme-icon="light"><AppIcon name="sun" /></span>
        <span class="theme-toggle__icon" data-theme-icon="dark"><AppIcon name="moon" /></span>
        <span data-theme-label>{{ theme.label }}</span>
      </button>
      <form method="post" action="/logout">
        <button
          class="btn btn-ghost btn-icon btn-sm"
          type="submit"
          :data-sidebar-tip="t('common.signOut')"
          :aria-label="t('common.signOut')"
          :title="shell.compact ? undefined : t('common.signOut')"
        >
          <AppIcon name="log-out" />
        </button>
      </form>
    </div>
  </Teleport>
  <Teleport to="body">
    <div
      v-if="tipTarget !== null"
      ref="tipRef"
      id="sidebar-compact-tooltip"
      class="tooltip tooltip--right"
      role="tooltip"
      data-sidebar-tooltip
      :style="tipStyle"
    >
      {{ tipLabel }}
    </div>
  </Teleport>
</template>
