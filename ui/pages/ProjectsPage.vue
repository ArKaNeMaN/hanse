<script setup lang="ts">
import { keepPreviousData, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, apiQuery } from "../api.js";
import type { BootPayload, ChromeData } from "../boot.js";
import AppIcon from "../components/AppIcon.vue";
import NewProjectDialog from "../components/NewProjectDialog.vue";
import SmartLink from "../components/SmartLink.vue";
import { usePageChrome } from "../composables/usePageChrome.js";
import { absoluteTime, timeAgo } from "../format.js";

interface ProjectRow {
  readonly id: string;
  readonly name: string;
  readonly rootPath: string;
  readonly appCount: number;
  readonly waitingCount: number;
  readonly updatedAt: string;
  readonly deleting: boolean;
}

interface ProjectsProps {
  readonly query: string;
  readonly rows: readonly ProjectRow[];
  readonly projectCount: number;
  readonly appCount: number;
  readonly matchedCount: number;
}

interface ProjectsResponse extends ProjectsProps {
  readonly chrome?: ChromeData;
}

const EMPTY: ProjectsProps = {
  query: "",
  rows: [],
  projectCount: 0,
  appCount: 0,
  matchedCount: 0,
};

const props = defineProps<{ boot: BootPayload }>();
const route = useRoute();
const router = useRouter();
const { t } = useI18n({ useScope: "global" });

// A route reached by client navigation still receives the boot payload of the first document.
// Only trust it when it belongs to this page; otherwise fetch the current props.
const bootProps =
  props.boot.route.id === "projects" ? (props.boot.props as ProjectsProps) : undefined;
const initialQuery = typeof bootProps?.query === "string" ? bootProps.query : "";

const activeQuery = computed(() => {
  const raw = route.query.q;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value.trim() : "";
});

const searchInput = ref(activeQuery.value);
watch(activeQuery, (value) => {
  searchInput.value = value;
});

const projectsQuery = useQuery<ProjectsResponse>({
  queryKey: computed(() => ["projects", activeQuery.value]),
  queryFn: () =>
    apiQuery<ProjectsResponse>(
      activeQuery.value.length === 0
        ? "/api/ui/projects"
        : `/api/ui/projects?q=${encodeURIComponent(activeQuery.value)}`,
    ),
  initialData: () =>
    bootProps !== undefined && activeQuery.value === initialQuery ? bootProps : undefined,
  placeholderData: keepPreviousData,
  staleTime: 30_000,
  retry: false,
  refetchOnWindowFocus: false,
});

const { refreshing: visibilityRefreshing } = usePageChrome(projectsQuery, props.boot);

const view = computed<ProjectsProps>(() => projectsQuery.data.value ?? bootProps ?? EMPTY);
const hasData = computed(() => projectsQuery.data.value !== undefined || bootProps !== undefined);
const loading = computed(() => projectsQuery.isFetching.value);
const failed = computed(() => projectsQuery.isError.value);
const failure = computed(() => {
  const error = projectsQuery.error.value;
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("projects.loadError");
});

function projectHref(row: ProjectRow): string {
  return `/projects/${encodeURIComponent(row.id)}`;
}

function onSearch(): void {
  const q = searchInput.value.trim();
  void router.push({ path: "/projects", query: q.length === 0 ? {} : { q } });
}

const newProjectDialog = ref<InstanceType<typeof NewProjectDialog> | null>(null);

function openDialog(): void {
  newProjectDialog.value?.open();
}
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("route.workbench") }}</p>
      <h1 class="page-title">{{ t("route.projects.title") }}</h1>
      <p class="page-description">{{ t("projects.description") }}</p>
      <div class="page-meta">
        <span class="mono">{{
          t("projects.count.projects", { count: view.projectCount }, view.projectCount)
        }}</span>
        <span class="mono">{{
          t("projects.count.applications", { count: view.appCount }, view.appCount)
        }}</span>
      </div>
    </div>
    <div v-if="view.projectCount > 0" class="page-header__actions">
      <button class="btn btn-primary" type="button" @click="openDialog">
        <AppIcon name="plus" />{{ t("common.newProject") }}
      </button>
    </div>
  </header>

  <div class="page__body">
    <p
      v-if="loading && hasData && !visibilityRefreshing"
      class="hint"
      role="status"
      aria-live="polite"
    >
      {{ t("projects.updating") }}
    </p>

    <section v-if="failed" class="card" aria-labelledby="projects-error-title">
      <div class="card__head">
        <h2 class="card__title" id="projects-error-title">{{ t("projects.errorTitle") }}</h2>
      </div>
      <div class="card__body stack--tight">
        <p class="form-error" role="alert">{{ failure }}</p>
        <div class="cluster">
          <button class="btn btn-secondary btn-sm" type="button" @click="projectsQuery.refetch()">
            <AppIcon name="refresh" />{{ t("common.retry") }}
          </button>
        </div>
      </div>
    </section>

    <p v-else-if="!hasData" class="hint" role="status" aria-live="polite">
      {{ t("projects.loading") }}
    </p>

    <template v-else-if="view.projectCount === 0">
      <div class="empty-state">
        <span class="empty-state__mark"><AppIcon name="folder" class-name="icon--lg" /></span>
        <h3 class="empty-state__title">{{ t("projects.emptyTitle") }}</h3>
        <p class="empty-state__body">{{ t("projects.emptyBody") }}</p>
        <div class="cluster">
          <button class="btn btn-primary btn-sm" type="button" @click="openDialog">
            <AppIcon name="plus" />{{ t("common.newProject") }}
          </button>
        </div>
      </div>
      <p class="hint">{{ t("projects.emptyHint") }}</p>
    </template>

    <div v-else-if="view.matchedCount === 0" class="empty-state">
      <span class="empty-state__mark"><AppIcon name="search" class-name="icon--lg" /></span>
      <h3 class="empty-state__title">{{ t("projects.noMatchesTitle") }}</h3>
      <p class="empty-state__body">{{ t("projects.noMatchesBody", { query: view.query }) }}</p>
      <div class="cluster">
        <SmartLink class="btn btn-secondary btn-sm" to="/projects">{{
          t("projects.clearSearch")
        }}</SmartLink>
      </div>
    </div>

    <template v-else>
      <!-- biome-ignore lint/a11y/useSemanticElements: keep the legacy form contract and classes -->
      <form
        class="toolbar"
        method="get"
        action="/projects"
        role="search"
        @submit.prevent="onSearch"
      >
        <label class="sr-only" for="project-search">{{ t("projects.search.label") }}</label>
        <input
          id="project-search"
          v-model="searchInput"
          class="input search-input"
          name="q"
          :placeholder="t('projects.search.placeholder')"
          autocomplete="off"
        >
        <button class="btn btn-secondary" type="submit">
          <AppIcon name="search" />{{ t("projects.search.submit") }}
        </button>
        <SmartLink v-if="view.query.length > 0" class="btn btn-ghost" to="/projects">
          {{ t("projects.clearSearch") }}
        </SmartLink>
      </form>

      <section class="card" aria-labelledby="projects-table-title">
        <div class="card__head">
          <h2 class="card__title" id="projects-table-title">{{ t("projects.ledgerTitle") }}</h2>
          <span class="mono">{{
            t("projects.count.projects", { count: view.matchedCount }, view.matchedCount)
          }}</span>
        </div>
        <div class="card__body card__body--flush">
          <div class="table-wrap">
            <table class="table table--stack">
              <thead>
                <tr>
                  <th scope="col">{{ t("projects.table.project") }}</th>
                  <th scope="col">{{ t("projects.table.rootPath") }}</th>
                  <th scope="col">{{ t("projects.table.apps") }}</th>
                  <th scope="col">{{ t("projects.table.waiting") }}</th>
                  <th scope="col">{{ t("projects.table.updated") }}</th>
                  <th scope="col"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in view.rows" :key="row.id">
                  <td :data-label="t('projects.table.project')">
                    <div class="cluster">
                      <SmartLink class="table__primary" :to="projectHref(row)">
                        {{ row.name }}
                      </SmartLink>
                      <span v-if="row.deleting" class="status" data-state="failed">
                        <AppIcon name="alert-triangle" />{{ t("common.deletionIncomplete") }}
                      </span>
                    </div>
                  </td>
                  <td :data-label="t('projects.table.rootPath')">
                    <span class="mono">{{ row.rootPath }}</span>
                  </td>
                  <td :data-label="t('projects.table.apps')" class="table__num">
                    {{ row.appCount }}
                  </td>
                  <td :data-label="t('projects.table.waiting')" class="table__num">
                    {{ row.waitingCount }}
                  </td>
                  <td :data-label="t('projects.table.updated')">
                    <span class="mono table__nowrap">
                      <time :datetime="row.updatedAt" :title="absoluteTime(row.updatedAt)">
                        {{ timeAgo(row.updatedAt) }}
                      </time>
                    </span>
                  </td>
                  <td :data-label="t('projects.table.actions')" class="table__actions">
                    <a
                      class="btn btn-ghost btn-icon btn-sm"
                      :href="projectHref(row)"
                      :aria-label="t('common.openNamed', { name: row.name })"
                    >
                      <AppIcon name="chevron-right" />
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </template>
  </div>

  <NewProjectDialog ref="newProjectDialog" />
</template>
