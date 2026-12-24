<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { ApiError, apiQuery } from "../api.js";
import type { BootPayload } from "../boot.js";
import AddAppDialog from "../components/AddAppDialog.vue";
import AppIcon from "../components/AppIcon.vue";
import HandoffReviewDialog from "../components/HandoffReviewDialog.vue";
import NewHandoffDialog from "../components/NewHandoffDialog.vue";
import ProjectDeleteDialog from "../components/ProjectDeleteDialog.vue";
import ProjectGrantsCard from "../components/ProjectGrantsCard.vue";
import ProjectPolicyCard from "../components/ProjectPolicyCard.vue";
import RouteText from "../components/RouteText.vue";
import SmartLink from "../components/SmartLink.vue";
import StatusPill from "../components/StatusPill.vue";
import { usePageChrome } from "../composables/usePageChrome.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { ProjectHandoff, ProjectProps, ProjectResponse } from "../project-types.js";
import { replyPill, runtimePill, statusPill } from "../status.js";

const props = defineProps<{ boot: BootPayload }>();
const route = useRoute();
const { t } = useI18n({ useScope: "global" });

const projectId = computed(() => {
  const raw = route.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : "";
});

// A route reached by client navigation still receives the boot payload of the first document.
// Only trust it when it belongs to this exact project; otherwise fetch the current props.
const bootMatches = computed(
  () => props.boot.route.id === "project" && props.boot.route.params.id === projectId.value,
);
const bootProps = computed<ProjectProps | undefined>(() => {
  if (!bootMatches.value) return undefined;
  const value = props.boot.props;
  return typeof value === "object" && value !== null ? (value as ProjectProps) : undefined;
});

const projectQuery = useQuery<ProjectResponse>({
  queryKey: computed(() => ["project", projectId.value]),
  queryFn: () =>
    apiQuery<ProjectResponse>(`/api/ui/projects/${encodeURIComponent(projectId.value)}`),
  initialData: () => bootProps.value,
  staleTime: 30_000,
  retry: false,
  refetchOnWindowFocus: false,
});

const { refreshing: visibilityRefreshing } = usePageChrome(projectQuery, props.boot);

const view = computed<ProjectProps | undefined>(() => projectQuery.data.value ?? bootProps.value);
const hasData = computed(() => view.value !== undefined);
const loading = computed(() => projectQuery.isFetching.value);
const failed = computed(() => projectQuery.isError.value);
const notFound = computed(() => {
  const error = projectQuery.error.value;
  return error instanceof ApiError && error.status === 404;
});
const failure = computed(() => {
  const error = projectQuery.error.value;
  if (notFound.value) {
    return t("project.page.errors.notFound");
  }
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("project.page.errors.load");
});

const masterSummary = computed(() =>
  view.value?.master === true ? view.value.masterSummary : null,
);

const apps = computed(() =>
  (view.value?.apps ?? []).map((app) => ({ ...app, pill: runtimePill(app.runtime) })),
);
const handoffs = computed(() =>
  [...(view.value?.handoffs ?? [])]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((handoff) => ({
      ...handoff,
      statePill: statusPill(handoff.state),
      reply: replyPill(handoff.replyState),
    })),
);
const waiting = computed(() =>
  (view.value?.waitingHandoffs ?? []).map((handoff) => ({
    ...handoff,
    statePill: statusPill(handoff.displayState),
  })),
);

const addAppDialog = ref<InstanceType<typeof AddAppDialog> | null>(null);
const newHandoffDialog = ref<InstanceType<typeof NewHandoffDialog> | null>(null);
const deleteDialog = ref<InstanceType<typeof ProjectDeleteDialog> | null>(null);
const reviewDialog = ref<InstanceType<typeof HandoffReviewDialog> | null>(null);
const reviewHandoff = ref<ProjectHandoff | null>(null);

async function openReview(id: string): Promise<void> {
  const handoff = view.value?.handoffs.find((candidate) => candidate.id === id);
  if (handoff === undefined) return;
  reviewHandoff.value = handoff;
  await nextTick();
  reviewDialog.value?.open();
}

/** Refetch the project (and its chrome counters) after any successful mutation. */
async function refreshProject(): Promise<void> {
  await projectQuery.refetch();
}
</script>

<template>
  <template v-if="failed">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("project.page.overline") }}</p>
        <h1 class="page-title">{{ t("project.page.title") }}</h1>
      </div>
    </header>
    <div class="page__body">
      <section class="card" aria-labelledby="project-error-title">
        <div class="card__head">
          <h2 class="card__title" id="project-error-title">
            {{
              notFound ? t("project.page.errors.notFoundTitle") : t("project.page.errors.loadTitle")
            }}
          </h2>
        </div>
        <div class="card__body stack--tight">
          <p class="form-error" role="alert">{{ failure }}</p>
          <div class="cluster">
            <button class="btn btn-secondary btn-sm" type="button" @click="projectQuery.refetch()">
              <AppIcon name="refresh" />{{ t("common.retry") }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </template>

  <template v-else-if="view === undefined">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("project.page.overline") }}</p>
        <h1 class="page-title">{{ t("project.page.title") }}</h1>
      </div>
    </header>
    <div class="page__body">
      <p class="hint" role="status" aria-live="polite">{{ t("project.page.loading") }}</p>
    </div>
  </template>

  <template v-else-if="masterSummary !== null">
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("project.master.overline") }}</p>
        <h1 class="page-title">{{ t("project.master.title") }}</h1>
        <p class="page-description">
          {{ t("project.master.description") }}
        </p>
        <div class="page-meta">
          <span class="mono">{{ masterSummary.runtime }}</span>
          <span class="mono">{{ masterSummary.path }}</span>
        </div>
      </div>
      <div class="page-header__actions">
        <a class="btn btn-primary" :href="masterSummary.chatHref">
          <AppIcon name="message" />{{ t("project.master.openChat") }}
        </a>
        <a class="btn btn-secondary" :href="masterSummary.settingsHref">
          <AppIcon name="settings" />{{ t("project.master.settings") }}
        </a>
      </div>
    </header>

    <div class="page__body">
      <div class="watch-strip watch-strip--2">
        <div class="watch">
          <p class="watch__value">
            <StatusPill :pill="runtimePill(masterSummary.runtime)" />
          </p>
          <p class="watch__label">{{ t("project.master.runtimeLabel") }}</p>
        </div>
        <div class="watch">
          <p class="watch__value">{{ masterSummary.kind }}</p>
          <p class="watch__label">{{ t("project.master.kindLabel") }}</p>
        </div>
      </div>
      <section class="card section" aria-labelledby="master-card-title">
        <div class="card__head">
          <h2 class="card__title" id="master-card-title">{{ t("project.master.agentTitle") }}</h2>
          <span class="badge badge--mono">{{ t("project.master.badge") }}</span>
        </div>
        <div class="card__body stack--tight">
          <p class="small">
            {{ t("project.master.paragraph1") }}
          </p>
          <p class="small">
            {{ t("project.master.paragraph2") }}
          </p>
          <p class="small">
            {{ t("project.master.paragraph3") }}
          </p>
        </div>
        <div class="card__foot">
          <a class="btn btn-secondary btn-sm" :href="masterSummary.chatHref">
            <AppIcon name="message" />{{ t("project.master.openChat") }}
          </a>
          <a class="btn btn-ghost btn-sm" :href="masterSummary.settingsHref">
            <AppIcon name="settings" />{{ t("project.master.applicationSettings") }}
          </a>
          <a class="btn btn-ghost btn-sm" :href="masterSummary.skillsHref">
            <AppIcon name="code" />{{ t("project.master.skills") }}
          </a>
        </div>
      </section>
    </div>
  </template>

  <template v-else>
    <header class="page-header">
      <div class="page-header__main">
        <p class="overline">{{ t("project.page.overline") }}</p>
        <h1 class="page-title">{{ view.project.name }}</h1>
        <p class="page-description">
          {{ t("project.page.description") }}
        </p>
        <div class="page-meta">
          <span class="mono">{{ view.project.rootPath }}</span>
          <span class="mono">{{
            t("project.page.baseBranchMeta", { branch: view.project.baseBranch })
          }}</span>
          <span class="mono">{{
            t("project.page.countApplications", { count: view.apps.length }, view.apps.length)
          }}</span>
          <span class="mono">{{
            t("project.page.countWaiting", { count: view.counts.waiting }, view.counts.waiting)
          }}</span>
        </div>
      </div>
      <div class="page-header__actions">
        <a class="btn btn-secondary" :href="view.hrefs.settings">
          <AppIcon name="settings" />{{ t("project.page.settings") }}
        </a>
        <a class="btn btn-secondary" :href="view.hrefs.ide" target="_blank" rel="noreferrer">
          <AppIcon name="external" />{{ t("project.page.openIde") }}
        </a>
        <button class="btn btn-primary" type="button" @click="newHandoffDialog?.open()">
          <AppIcon name="branch" />{{ t("project.newHandoff.title") }}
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
        {{ t("project.page.updating") }}
      </p>

      <div class="watch-strip watch-strip--4">
        <div class="watch">
          <p class="watch__value">{{ view.apps.length }}</p>
          <p class="watch__label">{{ t("project.page.watch.applications") }}</p>
        </div>
        <div class="watch">
          <p class="watch__value">{{ view.counts.running }}</p>
          <p class="watch__label">{{ t("project.page.watch.running") }}</p>
        </div>
        <div class="watch">
          <p class="watch__value">{{ view.counts.waiting }}</p>
          <p class="watch__label">{{ t("project.page.watch.waiting") }}</p>
        </div>
        <div class="watch">
          <p class="watch__value">{{ timeAgo(view.lastActivity) }}</p>
          <p class="watch__label">{{ t("project.page.watch.lastActivity") }}</p>
        </div>
      </div>

      <div class="workbench-grid workbench-grid--detail section">
        <div class="stack">
          <section class="card" aria-labelledby="apps-title">
            <div class="card__head">
              <h2 class="card__title" id="apps-title">{{ t("project.page.apps.title") }}</h2>
              <div class="cluster">
                <span class="badge">{{
                  t("project.page.apps.count", { count: view.apps.length }, view.apps.length)
                }}</span>
                <button class="btn btn-ghost btn-sm" type="button" @click="addAppDialog?.open()">
                  <AppIcon name="plus" />{{ t("project.page.apps.add") }}
                </button>
              </div>
            </div>
            <div class="card__body" :class="{ 'card__body--flush': view.apps.length > 0 }">
              <div v-if="view.apps.length === 0" class="empty-state">
                <span class="empty-state__mark">
                  <AppIcon name="folder" class-name="icon--lg" />
                </span>
                <h3 class="empty-state__title">{{ t("project.page.apps.emptyTitle") }}</h3>
                <p class="empty-state__body">
                  {{ t("project.page.apps.emptyBody") }}
                </p>
                <div class="cluster">
                  <button
                    class="btn btn-secondary btn-sm"
                    type="button"
                    @click="addAppDialog?.open()"
                  >
                    <AppIcon name="plus" />{{ t("project.page.apps.addApplication") }}
                  </button>
                </div>
              </div>
              <div v-else class="table-wrap">
                <table class="table table--stack">
                  <thead>
                    <tr>
                      <th scope="col">{{ t("project.page.apps.colApplication") }}</th>
                      <th scope="col">{{ t("project.page.apps.colKind") }}</th>
                      <th scope="col">{{ t("project.page.apps.colPath") }}</th>
                      <th scope="col">{{ t("project.page.apps.colRuntime") }}</th>
                      <th scope="col"></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="app in apps" :key="app.id">
                      <td :data-label="t('project.page.apps.colApplication')">
                        <div class="cluster">
                          <strong class="table__primary">
                            <SmartLink :to="app.href">{{ app.appKey }}</SmartLink>
                          </strong>
                          <span v-if="app.deleting" class="status" data-state="failed">
                            <AppIcon name="alert-triangle" />
                            {{ t("project.page.deletion.incomplete") }}
                          </span>
                        </div>
                      </td>
                      <td :data-label="t('project.page.apps.colKind')">
                        <span class="badge badge--mono">{{ app.kind }}</span>
                      </td>
                      <td :data-label="t('project.page.apps.colPath')">
                        <span class="mono">{{ app.path }}</span>
                      </td>
                      <td :data-label="t('project.page.apps.colRuntime')">
                        <div class="cluster">
                          <StatusPill :pill="app.pill" />
                          <a
                            v-if="app.pendingRestart"
                            class="badge badge-warning"
                            :href="app.restartHref"
                          >
                            {{ t("project.page.apps.restartRequired") }}
                          </a>
                        </div>
                      </td>
                      <td :data-label="t('project.common.colActions')" class="table__actions">
                        <div class="table__action-group">
                          <a
                            v-if="app.chatHref !== null"
                            class="btn btn-ghost btn-sm"
                            :href="app.chatHref"
                          >
                            <AppIcon name="message" />{{ t("project.page.apps.chat") }}
                          </a>
                          <a
                            class="btn btn-ghost btn-icon btn-sm"
                            :href="app.ideHref"
                            target="_blank"
                            rel="noreferrer"
                            :aria-label="t('project.page.apps.openInIde', { app: app.appKey })"
                            :title="t('project.page.apps.openInIdeTitle')"
                          >
                            <AppIcon name="external" />
                          </a>
                          <SmartLink
                            class="btn btn-ghost btn-icon btn-sm"
                            :to="app.href"
                            :aria-label="t('project.page.apps.openApp', { app: app.appKey })"
                            :title="t('project.page.apps.openAppTitle')"
                          >
                            <AppIcon name="chevron-right" />
                          </SmartLink>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section class="card" aria-labelledby="project-handoffs-title">
            <div class="card__head">
              <h2 class="card__title" id="project-handoffs-title">
                {{ t("project.page.handoffs.title") }}
              </h2>
              <span class="mono">{{ view.counts.handoffs }}</span>
            </div>
            <div class="card__body" :class="{ 'card__body--flush': view.handoffs.length > 0 }">
              <div v-if="view.handoffs.length === 0" class="empty-state">
                <span class="empty-state__mark">
                  <AppIcon name="branch" class-name="icon--lg" />
                </span>
                <h3 class="empty-state__title">{{ t("project.page.handoffs.emptyTitle") }}</h3>
                <p class="empty-state__body">
                  {{ t("project.page.handoffs.emptyBody") }}
                </p>
                <div class="cluster">
                  <button
                    class="btn btn-secondary btn-sm"
                    type="button"
                    @click="newHandoffDialog?.open()"
                  >
                    <AppIcon name="plus" />{{ t("project.newHandoff.title") }}
                  </button>
                </div>
              </div>
              <div v-else class="table-wrap">
                <table class="table table--stack table--handoffs">
                  <thead>
                    <tr>
                      <th scope="col">{{ t("project.page.handoffs.colRoute") }}</th>
                      <th scope="col">{{ t("project.page.handoffs.colState") }}</th>
                      <th scope="col">{{ t("project.page.handoffs.colSummary") }}</th>
                      <th scope="col">{{ t("project.page.handoffs.colUpdated") }}</th>
                      <th scope="col"></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="handoff in handoffs" :id="`handoff-${handoff.id}`" :key="handoff.id">
                      <td :data-label="t('project.page.handoffs.colRoute')">
                        <RouteText :from="handoff.fromAppKey" :to="handoff.toAppKey" />
                      </td>
                      <td :data-label="t('project.page.handoffs.colState')">
                        <div class="cluster">
                          <StatusPill :pill="handoff.statePill" />
                          <StatusPill v-if="handoff.reply !== undefined" :pill="handoff.reply" />
                        </div>
                      </td>
                      <td :data-label="t('project.page.handoffs.colSummary')">
                        <span class="table__primary">{{ handoff.summary }}</span>
                      </td>
                      <td :data-label="t('project.page.handoffs.colUpdated')">
                        <span class="mono table__nowrap">
                          <time
                            :datetime="handoff.updatedAt"
                            :title="absoluteTime(handoff.updatedAt)"
                          >
                            {{ timeAgo(handoff.updatedAt) }}
                          </time>
                        </span>
                      </td>
                      <td :data-label="t('project.common.colActions')" class="table__actions">
                        <button
                          class="btn btn-ghost btn-sm"
                          type="button"
                          @click="openReview(handoff.id)"
                        >
                          {{ t("project.page.handoffs.review") }}
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <ProjectPolicyCard
            :project-id="view.project.id"
            :policy="view.policy"
            :return-to="view.deletion.returnTo"
            @changed="refreshProject"
          />

          <ProjectGrantsCard
            :project-id="view.project.id"
            :grants="view.grants"
            :return-to="view.deletion.returnTo"
            @changed="refreshProject"
          />
        </div>

        <aside class="rail-stack" :aria-label="t('project.page.waiting.ariaLabel')">
          <section class="card" aria-labelledby="project-waiting-title">
            <div class="card__head">
              <h2 class="card__title" id="project-waiting-title">
                {{ t("project.page.waiting.title") }}
              </h2>
              <span class="mono">{{ view.waitingHandoffs.length }}</span>
            </div>
            <div class="card__body">
              <div v-if="waiting.length === 0" class="empty-state">
                <span class="empty-state__mark">
                  <AppIcon name="inbox" class-name="icon--lg" />
                </span>
                <h3 class="empty-state__title">{{ t("project.page.waiting.emptyTitle") }}</h3>
                <p class="empty-state__body">{{ t("project.page.waiting.emptyBody") }}</p>
                <div class="cluster">
                  <a class="btn btn-secondary btn-sm" href="/handoffs?filter=waiting">
                    {{ t("project.page.waiting.openInbox") }}
                  </a>
                </div>
              </div>
              <div v-else class="stack">
                <article
                  v-for="handoff in waiting"
                  :key="handoff.id"
                  class="route-card"
                  :data-state="handoff.displayState"
                >
                  <div class="route-card__head">
                    <span class="mono table__nowrap">{{ handoff.id.slice(0, 8) }}</span>
                    <StatusPill :pill="handoff.statePill" />
                  </div>
                  <div
                    class="route"
                    :aria-label="
                      t('project.page.waiting.handoffAria', {
                        from: handoff.fromAppKey,
                        to: handoff.toAppKey,
                      })
                    "
                  >
                    <span class="route__end">
                      <span class="route__app">{{ handoff.fromAppKey }}</span>
                      <span class="route__meta">{{ t("project.page.waiting.origin") }}</span>
                    </span>
                    <span class="route__track" aria-hidden="true">
                      <span class="route__node"></span>
                      <span class="route__seal"><AppIcon :name="handoff.statePill.icon" /></span>
                      <span class="route__node"></span>
                    </span>
                    <span class="route__end route__end--to">
                      <span class="route__app">{{ handoff.toAppKey }}</span>
                      <span class="route__meta">{{ t("project.page.waiting.target") }}</span>
                    </span>
                  </div>
                  <p class="route-card__summary">{{ handoff.summary }}</p>
                  <div class="route-card__foot">
                    <span class="mono table__nowrap">
                      <time :datetime="handoff.updatedAt" :title="absoluteTime(handoff.updatedAt)">
                        {{ timeAgo(handoff.updatedAt) }}
                      </time>
                    </span>
                    <button
                      class="btn btn-ghost btn-sm"
                      type="button"
                      @click="openReview(handoff.id)"
                    >
                      {{ t("project.page.handoffs.review") }} <AppIcon name="arrow-right" />
                    </button>
                  </div>
                </article>
              </div>
            </div>
          </section>

          <section class="card" aria-labelledby="manifest-title">
            <div class="card__head">
              <h2 class="card__title" id="manifest-title">
                {{ t("project.page.manifest.title") }}
              </h2>
              <span class="badge badge--mono">{{ t("project.page.manifest.badge") }}</span>
            </div>
            <div class="card__body stack--tight">
              <div class="stack--tight">
                <span class="overline">{{ t("project.page.manifest.overline") }}</span>
                <span class="mono">{{ t("project.page.manifest.manifestPath") }}</span>
              </div>
              <div class="stack--tight">
                <span class="overline">{{ t("project.page.manifest.baseBranch") }}</span>
                <span class="mono">{{ view.project.baseBranch }}</span>
              </div>
              <div class="stack--tight">
                <span class="overline">{{ t("project.page.manifest.applications") }}</span>
                <span class="mono">{{ view.apps.length }}</span>
              </div>
              <div class="stack--tight">
                <span class="overline">{{ t("project.page.manifest.rootPath") }}</span>
                <span class="mono">{{ view.project.rootPath }}</span>
              </div>
            </div>
            <div class="card__foot">
              <a
                class="btn btn-ghost btn-sm"
                :href="view.hrefs.ide"
                target="_blank"
                rel="noreferrer"
              >
                <AppIcon name="external" />{{ t("project.page.openIde") }}
              </a>
            </div>
          </section>
        </aside>
      </div>

      <section class="card section" id="danger-zone" aria-labelledby="danger-zone-title">
        <div class="card__head">
          <h2 class="card__title" id="danger-zone-title">{{ t("project.page.deletion.title") }}</h2>
          <span v-if="view.deletion.deleting" class="status" data-state="failed">
            <AppIcon name="alert-triangle" />{{ t("project.page.deletion.incomplete") }}
          </span>
          <span v-else class="badge">{{ t("project.page.deletion.destructive") }}</span>
        </div>
        <div class="card__body stack--tight">
          <p v-if="view.deletion.deleting" class="small">
            {{ t("project.page.deletion.incompleteBody") }}
          </p>
          <p v-else class="small">
            {{ t("project.page.deletion.body") }}
          </p>
        </div>
        <div class="card__foot">
          <button class="btn btn-danger" type="button" @click="deleteDialog?.open()">
            <AppIcon name="trash" />
            {{
              view.deletion.deleting
                ? t("project.page.deletion.retry")
                : t("project.page.deletion.delete")
            }}
          </button>
        </div>
      </section>

      <AddAppDialog ref="addAppDialog" :dialog="view.dialogs.addApp" @saved="refreshProject" />
      <ProjectDeleteDialog ref="deleteDialog" :deletion="view.deletion" @deleted="refreshProject" />
      <NewHandoffDialog
        ref="newHandoffDialog"
        :dialog="view.dialogs.newHandoff"
        @saved="refreshProject"
      />
      <HandoffReviewDialog
        v-if="reviewHandoff !== null"
        ref="reviewDialog"
        :handoff="reviewHandoff"
        @changed="refreshProject"
      />
    </div>
  </template>
</template>
