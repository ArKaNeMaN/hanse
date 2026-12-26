<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { AppGitSummaryProps } from "../app-types.js";
import type { GitCommitError, GitLoadFailure, GitNotice } from "../composables/useAppGit.js";
import { timeAgo } from "../format.js";
import {
  GIT_FILE_GROUPS,
  GIT_GROUP_LABEL,
  type GitControlRules,
  type GitMutation,
  type GitRepoEmptyState,
  type GitStatus,
  gitRepoEmptyState,
  pushLabel,
} from "../git-types.js";
import type { PillSpec } from "../status.js";
import AppIcon from "./AppIcon.vue";
import SmartLink from "./SmartLink.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  summary: AppGitSummaryProps;
  status: GitStatus | null;
  rules: GitControlRules;
  hint: string;
  loading: boolean;
  busyAction: GitMutation | null;
  failure: GitLoadFailure | null;
  notice: GitNotice | null;
  commitDraft: string;
  commitError: GitCommitError | null;
  needsRefresh: boolean;
  refreshedLabel: string;
  ideHref: string;
  projectHref: string;
  liveMessage: string;
}>();

const emit = defineEmits<{
  refresh: [];
  action: [action: GitMutation, body: Record<string, string>];
  commit: [];
  switch: [branch: string];
  "update:commitDraft": [value: string];
}>();

const { t } = useI18n({ useScope: "global" });
const commitDialog = ref<HTMLDialogElement | null>(null);
const commitTextarea = ref<HTMLTextAreaElement | null>(null);
const commitSubmitted = ref(false);
const localCommitError = ref<GitCommitError | null>(null);

const pill = computed<PillSpec>(() => {
  const summary = props.summary;
  if (!summary.loaded) {
    return {
      variant: "status",
      dataState: "cancelled",
      icon: "slash",
      label: t("app.git.pill.unavailable"),
    };
  }
  if (summary.conflicted) {
    return {
      variant: "status",
      dataState: "failed",
      icon: "alert-triangle",
      label: t("app.git.pill.conflicts"),
    };
  }
  if (summary.operation !== null && summary.operation.length > 0) {
    return {
      variant: "status",
      dataState: "in_progress",
      icon: "activity",
      label: t("app.git.pill.inProgress"),
    };
  }
  if (summary.detached) {
    return {
      variant: "status",
      dataState: "cancelled",
      icon: "slash",
      label: t("app.git.pill.detached"),
    };
  }
  if (summary.clean) {
    return {
      variant: "status",
      dataState: "delivered",
      icon: "check",
      label: t("app.git.pill.clean"),
    };
  }
  return {
    variant: "status",
    dataState: "awaiting_approval",
    icon: "stamp",
    label: t("app.git.pill.changes"),
  };
});

const branchLabel = computed(() => {
  if (props.summary.detached) return t("app.git.labels.detachedHead");
  return props.summary.branch?.name ?? t("app.git.labels.unknownBranch");
});

const counts = computed(() => {
  const value = props.summary.counts;
  return GIT_FILE_GROUPS.map((key) => ({
    key,
    label: GIT_GROUP_LABEL[key],
    count: value[key],
  }));
});

const commitReady = computed(
  () => props.summary.counts.staged + props.summary.counts.untracked > 0,
);
const controlsDisabled = computed(() => props.loading || props.busyAction !== null);
const commitDisabled = computed(
  () => props.rules.commit || !commitReady.value || controlsDisabled.value,
);
const commitTitle = computed(() => {
  if (props.rules.commitReason !== null) return props.rules.commitReason;
  if (!commitReady.value) return t("app.git.commit.nothingToCommit");
  return t("app.git.commit.buttonTitle");
});
const dialogError = computed(() => localCommitError.value ?? props.commitError);
const dialogMessage = computed({
  get: () => props.commitDraft,
  set: (value: string) => emit("update:commitDraft", value),
});
const confirmDisabled = computed(
  () =>
    props.busyAction !== null ||
    props.rules.commit ||
    props.commitDraft.trim().length === 0 ||
    !commitReady.value,
);

const repositoryState = computed<GitRepoEmptyState | null>(() => {
  if (props.status === null || props.status.state === "ok") return null;
  return gitRepoEmptyState(props.status);
});

const lastCommit = computed(() => props.summary.lastCommit ?? null);

function run(action: GitMutation): void {
  if (props.busyAction !== null) return;
  emit("action", action, {});
}

function refresh(): void {
  if (controlsDisabled.value) return;
  emit("refresh");
}

function openCommit(): void {
  if (commitDisabled.value) return;
  localCommitError.value = null;
  commitSubmitted.value = false;
  const dialog = commitDialog.value;
  if (dialog !== null && !dialog.open) dialog.showModal();
  void nextTick().then(() => commitTextarea.value?.focus());
}

function closeCommit(): void {
  const dialog = commitDialog.value;
  if (dialog?.open) dialog.close();
}

function submitCommit(): void {
  localCommitError.value = null;
  if (props.commitDraft.trim().length === 0) {
    localCommitError.value = {
      title: t("app.git.commitErrors.emptyTitle"),
      message: t("app.git.commitErrors.emptyMessage"),
    };
    return;
  }
  if (confirmDisabled.value) return;
  commitSubmitted.value = true;
  emit("commit");
}

function onCommitBackdrop(event: MouseEvent): void {
  if (event.target === commitDialog.value) closeCommit();
}

function labelFor(action: "update" | "push"): string {
  if (action === "update") return t("app.git.actions.update");
  return pushLabel(props.rules);
}

const busyLabel = computed(() => {
  if (props.busyAction === "update") return t("app.git.busy.update");
  if (props.busyAction === "push") return t("app.git.busy.push");
  if (props.busyAction === "commit") return t("app.git.busy.commit");
  return "";
});

watch(
  () => [props.busyAction, props.commitError, props.commitDraft] as const,
  ([busy, error, draft]) => {
    if (commitSubmitted.value && busy === null && error === null && draft.length === 0) {
      commitSubmitted.value = false;
      closeCommit();
    }
  },
);
</script>

<template>
  <div class="stack--tight">
    <p id="git-live" class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{ liveMessage }}
    </p>

    <section class="card app-git-card" id="repository-card" aria-labelledby="repository-title">
      <div class="card__head">
        <h2 class="card__title" id="repository-title">{{ t("app.git.repository.title") }}</h2>
        <div class="cluster">
          <span class="mono small" id="git-refreshed">{{ refreshedLabel }}</span>
          <StatusPill :pill="pill" />
          <button
            class="btn btn-ghost btn-icon btn-sm"
            type="button"
            id="git-refresh"
            :disabled="controlsDisabled"
            :aria-busy="loading ? 'true' : undefined"
            :aria-label="t('app.git.repository.refreshAria')"
            :title="t('app.git.repository.refreshAria')"
            @click="refresh"
          >
            <span v-if="loading" class="spinner" aria-hidden="true" />
            <AppIcon v-else name="refresh" />
          </button>
        </div>
      </div>
      <div class="card__body stack--tight" id="git-repository-body">
        <div v-if="failure !== null" class="error-state" role="alert">
          <span class="error-state__mark">
            <AppIcon name="alert-triangle" class-name="icon--lg" />
          </span>
          <div>
            <h3 class="error-state__title">{{ failure.title }}</h3>
            <p class="error-state__body">{{ failure.message }}</p>
            <SmartLink v-if="failure.outside" class="btn btn-secondary btn-sm" :to="projectHref">
              <AppIcon name="folder" />{{ t("app.git.actions.openProject") }}
            </SmartLink>
            <button v-else class="btn btn-secondary btn-sm" type="button" @click="refresh">
              {{ t("common.retry") }}
            </button>
          </div>
        </div>

        <div v-else-if="repositoryState !== null" class="empty-state">
          <span class="empty-state__mark">
            <AppIcon :name="repositoryState.icon" class-name="icon--lg" />
          </span>
          <h3 class="empty-state__title">{{ repositoryState.title }}</h3>
          <p class="empty-state__body">{{ repositoryState.body }}</p>
          <p v-if="repositoryState.detail !== null" class="mono">{{ repositoryState.detail }}</p>
          <a
            v-if="repositoryState.action === 'ide'"
            class="btn btn-secondary btn-sm"
            :href="ideHref"
            target="_blank"
            rel="noreferrer"
          >
            <AppIcon name="external" />{{ t("app.git.actions.openIde") }}
          </a>
          <SmartLink
            v-else-if="repositoryState.action === 'project'"
            class="btn btn-secondary btn-sm"
            :to="projectHref"
          >
            <AppIcon name="folder" />{{ t("app.git.actions.openProject") }}
          </SmartLink>
        </div>

        <p v-else-if="!summary.loaded" class="hint" id="git-unavailable">
          {{ summary.message ?? t("app.git.repository.statusUnavailable") }}
        </p>

        <template v-else>
          <div class="app-git-branchline" id="git-branch-line">
            <span class="git-branch" id="git-branch">
              <AppIcon name="branch" />
              <span class="mono" :title="summary.branch?.head ?? undefined">{{ branchLabel }}</span>
            </span>
            <span class="app-git-upstream mono" id="git-upstream">
              <template v-if="summary.upstream !== null"> → {{ summary.upstream.name }} </template>
              <template v-else>{{ t("app.git.labels.noUpstream") }}</template>
              <span v-if="summary.ahead > 0" class="badge badge--mono git-ahead">{{
                t("app.git.labels.ahead", { count: summary.ahead }, summary.ahead)
              }}</span>
              <span v-if="summary.behind > 0" class="badge badge--mono git-behind">{{
                t("app.git.labels.behind", { count: summary.behind }, summary.behind)
              }}</span>
            </span>
          </div>

          <div class="app-git-actions" id="git-actions">
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              id="git-update"
              :disabled="rules.update || controlsDisabled"
              :aria-busy="busyAction === 'update' ? 'true' : undefined"
              @click="run('update')"
            >
              <AppIcon name="refresh" />
              {{ busyAction === "update" ? t("app.git.busy.update") : labelFor("update") }}
            </button>
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              id="git-commit-open"
              :disabled="commitDisabled"
              :title="commitTitle"
              @click="openCommit"
            >
              <AppIcon name="check" />{{ t("app.git.actions.commit") }}
            </button>
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              id="git-push"
              :disabled="rules.push || controlsDisabled || needsRefresh"
              :aria-busy="busyAction === 'push' ? 'true' : undefined"
              @click="run('push')"
            >
              <AppIcon name="arrow-right" />
              {{ busyAction === "push" ? t("app.git.busy.push") : labelFor("push") }}
            </button>
          </div>

          <div
            v-if="notice !== null"
            class="git-notice"
            id="git-notice"
            :data-tone="notice.tone"
            :role="notice.tone === 'error' ? 'alert' : undefined"
          >
            <AppIcon :name="notice.tone === 'error' ? 'alert-triangle' : 'check'" />
            <span>
              <strong v-if="notice.title !== null">{{ notice.title }}. </strong>{{ notice.message }}
            </span>
          </div>

          <dl class="app-git-counts" id="git-change-counts" :aria-label="t('app.git.changes.aria')">
            <div
              v-for="entry in counts"
              :key="entry.key"
              class="app-git-count"
              :data-zero="entry.count === 0 ? 'true' : 'false'"
            >
              <dt>{{ entry.label }}</dt>
              <dd class="mono">{{ entry.count }}</dd>
            </div>
          </dl>

          <p v-if="lastCommit !== null" class="app-git-last-commit" id="git-last-commit">
            <span>{{ t("app.page.lastCommit.title") }}</span>
            <strong>{{ lastCommit.subject }}</strong>
            <span class="mono" :title="lastCommit.hash">{{ lastCommit.shortHash }}</span>
            <span class="caption">{{ lastCommit.author }}</span>
            <time class="caption" :datetime="lastCommit.committedAt">{{
              timeAgo(lastCommit.committedAt)
            }}</time>
          </p>
          <p v-else class="hint" id="git-last-commit">{{ t("app.page.lastCommit.emptyTitle") }}</p>
        </template>
      </div>
    </section>

    <dialog
      ref="commitDialog"
      class="dialog app-commit-dialog"
      id="git-commit-dialog"
      aria-labelledby="git-commit-dialog-title"
      @cancel.prevent="closeCommit"
      @keydown.esc="closeCommit"
      @click="onCommitBackdrop"
    >
      <form class="dialog__frame" @submit.prevent="submitCommit">
        <div class="dialog__head">
          <div>
            <h2 class="dialog__title" id="git-commit-dialog-title">
              {{ t("app.git.commit.dialogTitle") }}
            </h2>
            <p class="dialog__meta">
              {{ branchLabel }} ·
              {{
                t(
                  "app.git.commit.dialogMeta",
                  { count: summary.counts.staged + summary.counts.untracked },
                  summary.counts.staged + summary.counts.untracked,
                )
              }}
            </p>
          </div>
        </div>
        <div class="dialog__body stack--tight">
          <p class="small">{{ t("app.git.commit.dialogBody") }}</p>
          <div class="field">
            <label class="label" for="git-commit-message">{{ t("app.git.commit.label") }}</label>
            <textarea
              id="git-commit-message"
              ref="commitTextarea"
              v-model="dialogMessage"
              class="textarea"
              rows="3"
              maxlength="4000"
              :disabled="busyAction !== null"
              :aria-invalid="dialogError !== null ? 'true' : undefined"
              aria-required="true"
              aria-describedby="git-commit-hint git-commit-error"
              @keydown.enter.meta.prevent="submitCommit"
              @keydown.enter.ctrl.prevent="submitCommit"
            />
            <p class="hint" id="git-commit-hint">{{ t("app.git.commit.hint") }}</p>
            <p v-if="dialogError !== null" class="field-error" id="git-commit-error" role="alert">
              {{ dialogError.title }}. {{ dialogError.message }}
            </p>
            <p v-else class="hint" id="git-commit-error">
              {{
                t(
                  "app.git.commit.unstagedHint",
                  { count: summary.counts.unstaged },
                  summary.counts.unstaged,
                )
              }}
            </p>
          </div>
        </div>
        <div class="dialog__foot">
          <button class="btn btn-secondary" type="button" @click="closeCommit">
            {{ t("common.cancel") }}
          </button>
          <button
            class="btn btn-primary"
            id="git-commit"
            type="submit"
            :disabled="confirmDisabled"
            :aria-busy="busyAction === 'commit' ? 'true' : undefined"
          >
            <AppIcon name="check" />
            {{ busyAction === "commit" ? busyLabel : t("app.git.actions.commit") }}
          </button>
        </div>
      </form>
    </dialog>
  </div>
</template>
