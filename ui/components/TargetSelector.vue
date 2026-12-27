<script setup lang="ts">
/**
 * Shared target / option selector: a 32px trigger plus a native modal `<dialog>` holding a search
 * combobox and a listbox. Target mode maps the project catalog to `Target` values and emits
 * `change(target)`; options mode renders the supplied `options` and emits `select(value)`.
 * Consumers map the selected value to a route, setting, or form field. The dialog reuses the app's
 * `dialog` primitive and Chart Room tokens.
 */
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { projectInitials } from "../project-initials.js";
import type { SelectorOption } from "../selector-types.js";
import { sameTarget, targetKey } from "../skills-target.js";
import type {
  Target,
  TargetAppProps,
  TargetProjectProps,
  TargetSelectorConfig,
  TargetsProps,
} from "../target-types.js";
import AppIcon from "./AppIcon.vue";
import {
  nextPickerId,
  openPickerDialog,
  pickerOptionId,
  scrollPickerOptionIntoView,
  shouldAutofocusPickerSearch,
} from "./picker-list.js";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    /** Target mode: catalog navigation root and grouping. */
    config?: TargetSelectorConfig;
    current?: Target;
    catalog?: TargetsProps | null;
    /** Options mode: explicit rows; presence switches the component out of target mode. */
    options?: readonly SelectorOption[];
    value?: string;
    placeholder?: string;
    /** Shared trigger/state props. */
    currentLabel?: string;
    loading?: boolean;
    error?: string | null;
    disabled?: boolean;
    icon?: string | null;
    variant?: "default" | "compact";
    size?: "md" | "sm";
    fullWidth?: boolean;
    dialogLabel?: string;
    searchLabel?: string;
    listboxLabel?: string;
    emptyLabel?: string;
    noResultsLabel?: string;
  }>(),
  {
    config: undefined,
    current: undefined,
    catalog: undefined,
    options: undefined,
    value: "",
    placeholder: undefined,
    currentLabel: undefined,
    loading: false,
    error: null,
    disabled: false,
    icon: null,
    variant: "default",
    size: "md",
    fullWidth: false,
    dialogLabel: undefined,
    searchLabel: undefined,
    listboxLabel: undefined,
    emptyLabel: undefined,
    noResultsLabel: undefined,
  },
);

const emit = defineEmits<{
  change: [target: Target];
  select: [value: string];
  retry: [];
}>();

const { t } = useI18n({ useScope: "global" });

interface ResolvedOption {
  readonly key: string;
  readonly value: string;
  readonly target: Target | null;
  readonly label: string;
  readonly subtitle: string | null;
  readonly initials: string | null;
  readonly icon: string | null;
  readonly search: string;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly indented: boolean;
  readonly dividerBefore: boolean;
}

interface FlatOption extends ResolvedOption {
  readonly id: string;
  readonly index: number;
}

interface SelectorSection {
  readonly key: string;
  readonly heading: string | null;
  readonly headingInitials: string | null;
  readonly dividerBefore: boolean;
  readonly options: readonly FlatOption[];
}

interface BaseSection {
  readonly heading: string | null;
  readonly headingInitials: string | null;
  readonly options: readonly ResolvedOption[];
}

const uid = nextPickerId("target-selector");
const dialogId = `${uid}-dialog`;
const listboxId = `${uid}-listbox`;
const searchId = `${uid}-search`;

const triggerEl = ref<HTMLButtonElement | null>(null);
const dialogEl = ref<HTMLDialogElement | null>(null);
const listEl = ref<HTMLDivElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const open = ref(false);
const query = ref("");
const activeIndex = ref(-1);

const isOptionsMode = computed(() => props.options !== undefined);
const currentTarget = computed<Target>(() => props.current ?? { kind: "global" });
const catalog = computed<TargetsProps | null>(() => props.catalog ?? null);
const projects = computed<readonly TargetProjectProps[]>(() => catalog.value?.projects ?? []);
const hasCatalog = computed(() => isOptionsMode.value || catalog.value !== null);
const hasError = computed(() => typeof props.error === "string" && props.error.length > 0);

const dialogLabel = computed(
  () =>
    props.dialogLabel ??
    (isOptionsMode.value
      ? t("common.targetSelector.chooseOption")
      : t("common.targetSelector.chooseTarget")),
);
const searchLabel = computed(
  () =>
    props.searchLabel ??
    (isOptionsMode.value
      ? t("common.targetSelector.searchOptions")
      : t("common.targetSelector.searchTargets")),
);
const listboxLabel = computed(
  () =>
    props.listboxLabel ??
    (isOptionsMode.value ? t("common.targetSelector.options") : t("common.targetSelector.targets")),
);
const emptyLabel = computed(
  () =>
    props.emptyLabel ??
    (isOptionsMode.value
      ? t("common.targetSelector.emptyOptions")
      : t("common.targetSelector.emptyTargets")),
);
const noResultsLabel = computed(
  () =>
    props.noResultsLabel ??
    (isOptionsMode.value
      ? t("common.targetSelector.noResultsOptions")
      : t("common.targetSelector.noResultsTargets")),
);
const loadingLabel = computed(() =>
  isOptionsMode.value
    ? t("common.targetSelector.loadingOptions")
    : t("common.targetSelector.loadingTargets"),
);

function targetIcon(target: Target): string {
  switch (target.kind) {
    case "global":
      return "globe";
    case "all":
      return "layers";
    case "project":
      return "folder";
    case "app":
      return "dashboard";
  }
}

const currentIcon = computed(() => targetIcon(currentTarget.value));

const selectedOption = computed<SelectorOption | null>(() => {
  const value = props.value ?? "";
  return props.options?.find((option) => option.value === value) ?? null;
});

const triggerLabel = computed(() => {
  if (!isOptionsMode.value) {
    return props.currentLabel ?? "";
  }
  return (
    selectedOption.value?.label ?? props.placeholder ?? props.currentLabel ?? props.value ?? ""
  );
});

const triggerIcon = computed<string | null>(() => {
  if (!isOptionsMode.value) {
    return currentIcon.value;
  }
  return selectedOption.value?.icon ?? props.icon ?? null;
});

function globalOption(): ResolvedOption {
  const target: Target = { kind: "global" };
  const label = t("common.targetSelector.global");
  return {
    key: targetKey(target),
    value: targetKey(target),
    target,
    label,
    subtitle: null,
    initials: null,
    icon: "globe",
    search: `global ${label}`.toLowerCase(),
    current: sameTarget(target, currentTarget.value),
    disabled: false,
    indented: false,
    dividerBefore: false,
  };
}

function allOption(label: string): ResolvedOption {
  const target: Target = { kind: "all" };
  return {
    key: targetKey(target),
    value: targetKey(target),
    target,
    label,
    subtitle: null,
    initials: null,
    icon: "layers",
    search: `all ${label}`.toLowerCase(),
    current: sameTarget(target, currentTarget.value),
    disabled: false,
    indented: false,
    dividerBefore: false,
  };
}

function projectOption(project: TargetProjectProps, dividerBefore = false): ResolvedOption {
  const target: Target = { kind: "project", projectId: project.id };
  return {
    key: targetKey(target),
    value: targetKey(target),
    target,
    label: project.name,
    subtitle: null,
    initials: projectInitials(project.name),
    icon: "folder",
    search: `${project.name} ${project.id}`.toLowerCase(),
    current: sameTarget(target, currentTarget.value),
    disabled: false,
    indented: false,
    dividerBefore,
  };
}

function appOption(app: TargetAppProps, subtitle: string | null): ResolvedOption {
  const target: Target = { kind: "app", projectId: app.projectId, appKey: app.appKey };
  const label = app.master ? t("common.shell.master") : app.appKey;
  return {
    key: targetKey(target),
    value: targetKey(target),
    target,
    label,
    subtitle,
    initials: projectInitials(app.appKey),
    icon: "dashboard",
    search:
      `${app.projectName} ${app.appKey} ${app.projectName} / ${app.appKey} ${label}`.toLowerCase(),
    current: sameTarget(target, currentTarget.value),
    disabled: false,
    indented: props.config?.mode === "scope",
    dividerBefore: false,
  };
}

function masterOption(app: TargetAppProps): ResolvedOption {
  const target: Target = {
    kind: "app",
    projectId: app.projectId,
    appKey: app.appKey,
    master: true,
  };
  const label = t("common.shell.master");
  return {
    key: targetKey(target),
    value: targetKey(target),
    target,
    label,
    subtitle: null,
    initials: projectInitials(app.appKey),
    icon: "dashboard",
    search: `master ${label} ${app.projectName} ${app.appKey}`.toLowerCase(),
    current: sameTarget(target, currentTarget.value),
    disabled: false,
    indented: false,
    dividerBefore: false,
  };
}

function genericOption(option: SelectorOption): ResolvedOption {
  const subtitle = option.subtitle ?? null;
  const keywords = option.keywords ?? "";
  return {
    key: option.value,
    value: option.value,
    target: null,
    label: option.label,
    subtitle,
    initials: option.initials ?? null,
    icon: option.icon ?? null,
    search: `${option.label} ${option.value} ${subtitle ?? ""} ${keywords}`.toLowerCase(),
    current: option.value === (props.value ?? ""),
    disabled: option.disabled === true,
    indented: option.indented === true,
    dividerBefore: false,
  };
}

const baseSections = computed<readonly BaseSection[]>(() => {
  if (props.options !== undefined) {
    const sections: {
      heading: string | null;
      headingInitials: string | null;
      options: ResolvedOption[];
    }[] = [];
    const byGroup = new Map<
      string | null,
      { heading: string | null; headingInitials: string | null; options: ResolvedOption[] }
    >();
    for (const raw of props.options) {
      const group = raw.group ?? null;
      let section = byGroup.get(group);
      if (section === undefined) {
        section = {
          heading: group,
          headingInitials:
            group === null || group.trim().length === 0 ? null : projectInitials(group),
          options: [],
        };
        byGroup.set(group, section);
        sections.push(section);
      }
      section.options.push(genericOption(raw));
    }
    return sections;
  }

  const config = props.config;
  if (config === undefined) {
    return [];
  }

  if (config.mode === "scope") {
    const sections: BaseSection[] = [];
    if (config.root === "global") {
      sections.push({ heading: null, headingInitials: null, options: [globalOption()] });
    }
    const options: ResolvedOption[] = [];
    let projectIndex = 0;
    for (const project of projects.value) {
      options.push(projectOption(project, projectIndex > 0));
      for (const app of project.apps) {
        options.push(appOption(app, app.projectName));
      }
      projectIndex += 1;
    }
    if (options.length > 0) {
      sections.push({
        heading: t("route.projects.label"),
        headingInitials: null,
        options,
      });
    }
    return sections;
  }

  if (config.mode === "apps") {
    const fixedProjectId = config.fixedProjectId ?? null;
    const shown =
      fixedProjectId === null
        ? projects.value
        : projects.value.filter((project) => project.id === fixedProjectId);
    const sections: BaseSection[] = [];

    if (fixedProjectId === null) {
      if (config.root === "master") {
        const master = catalog.value?.master ?? null;
        if (master !== null) {
          sections.push({
            heading: null,
            headingInitials: null,
            options: [masterOption(master)],
          });
        }
      } else if (config.root === "all") {
        sections.push({
          heading: null,
          headingInitials: null,
          options: [allOption(t("common.targetSelector.allApplications"))],
        });
      }
    }

    // App keys repeat across projects; show the project as a subtitle only when needed.
    const keyCounts = new Map<string, number>();
    for (const project of shown) {
      for (const app of project.apps) {
        keyCounts.set(app.appKey, (keyCounts.get(app.appKey) ?? 0) + 1);
      }
    }

    for (const project of shown) {
      if (project.apps.length === 0) {
        continue;
      }
      sections.push({
        heading: fixedProjectId === null ? project.name : null,
        headingInitials: fixedProjectId === null ? projectInitials(project.name) : null,
        options: project.apps.map((app) =>
          appOption(app, (keyCounts.get(app.appKey) ?? 0) > 1 ? app.projectName : null),
        ),
      });
    }
    return sections;
  }

  const sections: BaseSection[] = [
    {
      heading: null,
      headingInitials: null,
      options: [allOption(t("common.shell.allProjects"))],
    },
  ];
  if (projects.value.length > 0) {
    sections.push({
      heading: t("route.projects.label"),
      headingInitials: null,
      options: projects.value.map((project) => projectOption(project)),
    });
  }
  return sections;
});

const filteredSections = computed<readonly SelectorSection[]>(() => {
  const needle = query.value.trim().toLowerCase();
  const sections: SelectorSection[] = [];
  let index = 0;
  for (const section of baseSections.value) {
    const matched =
      needle.length === 0
        ? section.options
        : section.options.filter((option) => option.search.includes(needle));
    if (matched.length === 0) {
      continue;
    }
    const options = matched.map((option): FlatOption => {
      const flat: FlatOption = {
        ...option,
        id: pickerOptionId(uid, index),
        index,
      };
      index += 1;
      return flat;
    });
    sections.push({
      key: `section-${sections.length}-${section.heading ?? "root"}`,
      heading: section.heading,
      headingInitials: section.headingInitials,
      dividerBefore: sections.length > 0,
      options,
    });
  }
  return sections;
});

const allOptions = computed<readonly FlatOption[]>(() =>
  filteredSections.value.flatMap((section) => section.options),
);
const activeDescendant = computed(() => allOptions.value[activeIndex.value]?.id);

const currentMissing = computed(() => {
  if (isOptionsMode.value || !hasCatalog.value) {
    return false;
  }
  return !baseSections.value.some((section) =>
    section.options.some((option) =>
      option.target === null ? false : sameTarget(option.target, currentTarget.value),
    ),
  );
});

function firstEnabledIndex(list: readonly FlatOption[], fromEnd = false): number {
  if (list.length === 0) {
    return -1;
  }
  if (fromEnd) {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (list[index]?.disabled !== true) {
        return index;
      }
    }
    return -1;
  }
  for (let index = 0; index < list.length; index += 1) {
    if (list[index]?.disabled !== true) {
      return index;
    }
  }
  return -1;
}

function moveActive(delta: 1 | -1): void {
  const list = allOptions.value;
  const total = list.length;
  if (total === 0) {
    activeIndex.value = -1;
    return;
  }
  let index = activeIndex.value;
  if (index < 0) {
    index = delta > 0 ? -1 : total;
  }
  for (let step = 0; step < total; step += 1) {
    index = (index + delta + total) % total;
    if (list[index]?.disabled !== true) {
      activeIndex.value = index;
      return;
    }
  }
  activeIndex.value = -1;
}

function onKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      moveActive(1);
      return;
    case "ArrowUp":
      event.preventDefault();
      moveActive(-1);
      return;
    case "Home":
      event.preventDefault();
      activeIndex.value = firstEnabledIndex(allOptions.value);
      return;
    case "End":
      event.preventDefault();
      activeIndex.value = firstEnabledIndex(allOptions.value, true);
      return;
    case "Enter": {
      event.preventDefault();
      const active = allOptions.value[activeIndex.value];
      if (active !== undefined) {
        selectOption(active);
      }
      return;
    }
    case "Escape":
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    default:
      return;
  }
}

function selectOption(option: ResolvedOption): void {
  if (option.disabled) {
    return;
  }
  if (isOptionsMode.value) {
    emit("select", option.value);
  } else if (option.target !== null) {
    emit("change", option.target);
  }
  closeMenu();
}

function retry(): void {
  emit("retry");
}

function openMenu(): void {
  if (open.value || props.disabled) {
    return;
  }
  query.value = "";
  open.value = true;
}

function closeMenu(): void {
  if (!open.value) {
    return;
  }
  open.value = false;
}

function onDialogClick(event: MouseEvent): void {
  if (event.target === dialogEl.value) {
    closeMenu();
  }
}

function onDialogClose(): void {
  if (open.value) {
    open.value = false;
  }
}

watch(open, async (isOpen) => {
  const dialog = dialogEl.value;
  if (dialog === null) {
    return;
  }
  if (isOpen) {
    const list = allOptions.value;
    const currentIndex = list.findIndex((option) => option.current && !option.disabled);
    activeIndex.value = currentIndex >= 0 ? currentIndex : firstEnabledIndex(list);
    if (!dialog.open) {
      openPickerDialog(dialog);
    }
    await nextTick();
    if (shouldAutofocusPickerSearch()) {
      searchEl.value?.focus();
    }
    scrollPickerOptionIntoView(listEl.value, allOptions.value[activeIndex.value]?.id);
  } else {
    if (dialog.open) {
      dialog.close();
    }
    await nextTick();
    triggerEl.value?.focus();
  }
});

watch(query, () => {
  if (!open.value) {
    return;
  }
  activeIndex.value = firstEnabledIndex(allOptions.value);
});

watch(allOptions, () => {
  if (!open.value) {
    return;
  }
  const total = allOptions.value.length;
  if (total === 0) {
    activeIndex.value = -1;
  } else if (
    activeIndex.value < 0 ||
    activeIndex.value >= total ||
    allOptions.value[activeIndex.value]?.disabled === true
  ) {
    activeIndex.value = firstEnabledIndex(allOptions.value);
  }
});
</script>

<template>
  <button
    v-bind="$attrs"
    ref="triggerEl"
    class="target-trigger"
    :class="{
      'btn btn-secondary': variant !== 'compact',
      'target-trigger--block': fullWidth,
      'target-trigger--compact': variant === 'compact',
      'target-trigger--sm': size === 'sm',
    }"
    type="button"
    :disabled="disabled"
    aria-haspopup="dialog"
    :aria-expanded="open ? 'true' : 'false'"
    :aria-controls="dialogId"
    @click="openMenu"
  >
    <AppIcon v-if="triggerIcon !== null" :name="triggerIcon" class-name="target-trigger__glyph" />
    <span class="target-trigger__label">{{ triggerLabel }}</span>
    <AppIcon name="chevron-down" class-name="target-trigger__chevron" />
  </button>

  <dialog
    ref="dialogEl"
    :id="dialogId"
    class="dialog target-dialog"
    aria-modal="true"
    :aria-label="dialogLabel"
    @cancel.stop.prevent="closeMenu"
    @close="onDialogClose"
    @click="onDialogClick"
    @keydown.esc.stop.prevent="closeMenu"
  >
    <div v-if="open" class="dialog__frame target-dialog__frame">
      <div class="target-search">
        <AppIcon name="search" class="target-search__icon" />
        <input
          ref="searchEl"
          :id="searchId"
          v-model="query"
          class="target-search__input"
          type="text"
          role="combobox"
          autocomplete="off"
          spellcheck="false"
          :placeholder="isOptionsMode ? searchLabel : undefined"
          :aria-label="searchLabel"
          aria-autocomplete="list"
          aria-expanded="true"
          :aria-controls="listboxId"
          :aria-activedescendant="activeDescendant"
          @keydown="onKeydown"
        >
      </div>

      <p v-if="currentMissing" class="target-current" data-target-current-missing>
        <AppIcon name="alert-triangle" />
        {{ t("common.targetSelector.currentMissing") }}
      </p>

      <p v-if="loading === true" class="target-empty" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        {{ loadingLabel }}
      </p>

      <div v-else-if="hasError" class="target-empty target-empty--error" role="alert">
        <p class="target-empty__message">{{ error }}</p>
        <button class="btn btn-secondary btn-sm" type="button" @click="retry">
          <AppIcon name="refresh" />
          {{ t("common.retry") }}
        </button>
      </div>

      <p v-else-if="!hasCatalog" class="target-empty" data-target-empty>{{ emptyLabel }}</p>

      <p v-else-if="query.trim().length > 0 && allOptions.length === 0" class="target-empty">
        {{ noResultsLabel }}
      </p>

      <p v-else-if="allOptions.length === 0" class="target-empty" data-target-empty>
        {{ emptyLabel }}
      </p>

      <div
        :id="listboxId"
        ref="listEl"
        class="target-list"
        role="listbox"
        :aria-label="listboxLabel"
      >
        <template v-for="section in filteredSections" :key="section.key">
          <div
            v-if="section.dividerBefore"
            class="target-divider"
            role="presentation"
            aria-hidden="true"
          ></div>
          <div
            v-if="section.heading !== null"
            class="target-group"
            role="presentation"
            aria-hidden="true"
          >
            <span v-if="section.headingInitials !== null" class="target-group__initials">{{
              section.headingInitials
            }}</span>
            <span class="target-group__label">{{ section.heading }}</span>
          </div>
          <template v-for="option in section.options" :key="option.key">
            <div
              v-if="option.dividerBefore && option.index > 0"
              class="target-divider target-divider--option"
              role="presentation"
              aria-hidden="true"
            ></div>
            <button
              :id="option.id"
              class="target-option"
              :class="{ 'target-option--app': option.indented }"
              type="button"
              role="option"
              :data-value="option.value"
              :disabled="option.disabled"
              :aria-disabled="option.disabled ? 'true' : undefined"
              :aria-selected="option.current ? 'true' : 'false'"
              @click="selectOption(option)"
            >
              <span
                v-if="option.initials !== null"
                class="target-option__initials"
                aria-hidden="true"
                >{{
                  option.initials
                }}</span
              >
              <AppIcon
                v-else-if="option.icon !== null"
                :name="option.icon"
                class="target-option__icon"
              />
              <span class="target-option__body">
                <span class="target-option__label">{{ option.label }}</span>
                <span v-if="option.subtitle !== null" class="target-option__subtitle">
                  {{ option.subtitle }}
                </span>
              </span>
              <AppIcon v-if="option.current" name="check" class="target-option__check" />
            </button>
          </template>
        </template>
      </div>
    </div>
  </dialog>
</template>
