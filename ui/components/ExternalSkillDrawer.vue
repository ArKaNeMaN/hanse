<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiQuery } from "../api.js";
import { absoluteTime, timeAgo } from "../format.js";
import type {
  SkillSourceSkillsResponse,
  SnapshotSkill,
  SourceFilePreview,
} from "../skill-sources-types.js";
import type { SkillsInventoryRowProps } from "../skills-types.js";
import AppIcon from "./AppIcon.vue";
import SafeMarkdown from "./SafeMarkdown.vue";
import SmartLink from "./SmartLink.vue";

const props = defineProps<{
  open: boolean;
  row: SkillsInventoryRowProps | null;
}>();

const emit = defineEmits<{ close: [] }>();
const { t } = useI18n({ useScope: "global" });

const dialogEl = ref<HTMLDialogElement | null>(null);
const previewKey = ref<string | null>(null);
const previews = ref<
  Record<string, { loading: boolean; error: string | null; data: SourceFilePreview | null }>
>({});

const origin = computed(() => props.row?.origin ?? null);

const detail = useQuery<SkillSourceSkillsResponse>({
  queryKey: computed(() => ["skill-source-skills", origin.value?.sourceId ?? ""]),
  queryFn: () =>
    apiQuery<SkillSourceSkillsResponse>(
      `/api/skill-sources/${encodeURIComponent(origin.value?.sourceId ?? "")}/skills`,
    ),
  enabled: computed(() => props.open && origin.value !== null),
  retry: false,
  refetchOnWindowFocus: false,
});

const source = computed(() => detail.data.value?.source ?? null);
const skill = computed<SnapshotSkill | null>(() => {
  const target = props.row;
  const sourceOrigin = origin.value;
  if (target === null || sourceOrigin === null) {
    return null;
  }
  return (
    detail.data.value?.skills.find(
      (entry) => entry.bucket === sourceOrigin.bucket && entry.name === target.name,
    ) ?? null
  );
});
const loading = computed(() => detail.isPending.value && detail.data.value === undefined);
const failed = computed(() => detail.isError.value);
const failure = computed(() => {
  const error = detail.error.value;
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : t("skills.ui.external.loadError");
});
const unavailable = computed(
  () =>
    failed.value ||
    (!loading.value &&
      detail.data.value !== undefined &&
      (skill.value === null || source.value?.state === "disabled")),
);

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} ${t("settings.units.byte")}`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} ${t("settings.units.kb")}`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${t("settings.units.mb")}`;
}

function skillBytes(value: SnapshotSkill): number {
  return value.files.reduce((total, file) => total + file.size, 0);
}

function when(iso: string | null): string {
  return iso === null ? t("skills.ui.unknown") : timeAgo(iso);
}

function whenTitle(iso: string | null): string | undefined {
  return iso === null ? undefined : absoluteTime(iso);
}

function isMarkdownPath(value: string): boolean {
  return /\.(md|markdown)$/i.test(value);
}

function previewOf(key: string): {
  loading: boolean;
  error: string | null;
  data: SourceFilePreview | null;
} {
  return previews.value[key] ?? { loading: false, error: null, data: null };
}

async function toggleFile(value: SnapshotSkill, path: string): Promise<void> {
  const key = `${value.bucket}/${value.name}/${path}`;
  if (previewKey.value === key) {
    previewKey.value = null;
    return;
  }
  previewKey.value = key;
  if (previews.value[key]?.data != null) {
    return;
  }
  const snapshotId = source.value?.activeSnapshotId ?? null;
  const sourceId = origin.value?.sourceId ?? null;
  if (snapshotId === null || sourceId === null) {
    return;
  }
  previews.value = { ...previews.value, [key]: { loading: true, error: null, data: null } };
  const params = new URLSearchParams({
    snapshotId,
    bucket: value.bucket,
    name: value.name,
    path,
  });
  try {
    const data = await apiQuery<SourceFilePreview>(
      `/api/skill-sources/${encodeURIComponent(sourceId)}/files?${params.toString()}`,
    );
    if (source.value?.activeSnapshotId !== snapshotId) {
      return;
    }
    previews.value = { ...previews.value, [key]: { loading: false, error: null, data } };
  } catch (error) {
    if (source.value?.activeSnapshotId !== snapshotId) {
      return;
    }
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : t("skills.ui.fileLoadError");
    previews.value = { ...previews.value, [key]: { loading: false, error: message, data: null } };
  }
}

function syncOpenState(): void {
  const dialog = dialogEl.value;
  if (dialog === null) {
    return;
  }
  if (props.open && !dialog.open) {
    dialog.showModal();
  } else if (!props.open && dialog.open) {
    dialog.close();
  }
}

watch(() => props.open, syncOpenState);
onMounted(syncOpenState);

watch(
  () => props.row?.externalKey,
  () => {
    previewKey.value = null;
    previews.value = {};
  },
);

// The source can publish a new snapshot while this read-only drawer is open; file previews are
// bound to the snapshot id, so drop cached bodies when it changes.
watch(
  () => detail.data.value?.source.activeSnapshotId ?? null,
  (snapshotId, previous) => {
    if (snapshotId === previous) {
      return;
    }
    previewKey.value = null;
    previews.value = {};
  },
);

function close(): void {
  emit("close");
}
</script>

<template>
  <dialog
    ref="dialogEl"
    class="dialog source-drawer external-skill-drawer source-drawer--sheet"
    aria-labelledby="external-skill-drawer-title"
    @cancel.prevent="close"
  >
    <div class="dialog__frame source-drawer__frame">
      <header class="source-drawer__head">
        <div class="source-drawer__identity">
          <p class="source-drawer__overline">{{ t("skills.ui.externalSkill") }}</p>
          <h2 class="dialog__title" id="external-skill-drawer-title">
            {{ row?.name ?? t("skills.ui.externalSkill") }}
          </h2>
          <p class="dialog__meta mono">
            <span class="badge"><AppIcon name="lock" />{{ t("skills.ui.readOnly") }}</span>
            <span v-if="origin !== null"
              >{{ origin.sourceName }}
              · {{ origin.revision.slice(0, 7) }}</span
            >
          </p>
        </div>
        <button
          class="btn btn-ghost btn-icon"
          type="button"
          :aria-label="t('skills.ui.external.closeAria')"
          @click="close"
        >
          <AppIcon name="x" />
        </button>
      </header>

      <div class="source-drawer__body">
        <p v-if="loading" class="hint" role="status" aria-live="polite">
          {{ t("skills.ui.loadingSkill") }}
        </p>

        <div v-else-if="unavailable" class="empty-state" role="status">
          <div class="empty-state__icon"><AppIcon name="alert-triangle" /></div>
          <h3 class="empty-state__title">{{ t("skills.ui.external.unavailableTitle") }}</h3>
          <p class="empty-state__body">
            {{ failed ? failure : t("skills.ui.external.unavailableBody") }}
          </p>
          <SmartLink class="btn btn-secondary btn-sm" to="/settings#settings-sources">
            {{ t("skills.ui.external.manageSource") }}
          </SmartLink>
        </div>

        <template v-else-if="skill !== null && row !== null && origin !== null">
          <p class="source-drawer__banner">
            <AppIcon name="lock" />
            {{ t("skills.ui.external.providedBy", { source: origin.sourceName }) }}
          </p>

          <dl class="skill-source-summary">
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.description") }}</dt>
              <dd>{{ skill.description }}</dd>
            </div>
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.source") }}</dt>
              <dd class="mono">{{ origin.sourceName }} · {{ origin.bucket }}</dd>
            </div>
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.revision") }}</dt>
              <dd class="mono">{{ origin.revision.slice(0, 7) }}</dd>
            </div>
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.version") }}</dt>
              <dd class="mono">{{ skill.version ?? "—" }}</dd>
            </div>
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.files") }}</dt>
              <dd class="mono">{{ skill.files.length }} · {{ formatBytes(skillBytes(skill)) }}</dd>
            </div>
            <div class="skill-source-summary__row">
              <dt>{{ t("skills.ui.updated") }}</dt>
              <dd>
                <time
                  :datetime="origin.publishedAt ?? row.updatedAt"
                  :title="whenTitle(origin.publishedAt ?? row.updatedAt)"
                >
                  {{ when(origin.publishedAt ?? row.updatedAt) }}
                </time>
              </dd>
            </div>
          </dl>

          <section class="source-drawer__section" aria-labelledby="external-files-title">
            <h3 class="source-drawer__subtitle" id="external-files-title">
              {{ t("skills.ui.files") }}
            </h3>
            <ul v-if="skill.files.length > 0" class="skill-source-file-list">
              <li v-for="file in skill.files" :key="file.path">
                <button
                  class="link-button mono"
                  type="button"
                  :aria-expanded="previewKey === `${skill.bucket}/${skill.name}/${file.path}`"
                  @click="toggleFile(skill, file.path)"
                >
                  {{ file.path }}
                </button>
                <span class="hint mono">{{ formatBytes(file.size) }}</span>
                <div
                  v-if="previewKey === `${skill.bucket}/${skill.name}/${file.path}`"
                  class="skill-source-preview"
                >
                  <p
                    v-if="previewOf(`${skill.bucket}/${skill.name}/${file.path}`).loading"
                    class="hint"
                    role="status"
                  >
                    {{ t("skills.ui.loadingFile") }}
                  </p>
                  <p
                    v-else-if="
                      previewOf(`${skill.bucket}/${skill.name}/${file.path}`).error !== null
                    "
                    class="field-error"
                    role="alert"
                  >
                    {{ previewOf(`${skill.bucket}/${skill.name}/${file.path}`).error }}
                  </p>
                  <template
                    v-else-if="
                      previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data !== null
                    "
                  >
                    <template
                      v-if="
                        previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.encoding ===
                        'text'
                      "
                    >
                      <SafeMarkdown
                        v-if="isMarkdownPath(file.path)"
                        class="prose skill-prose"
                        :text="
                          previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.text ?? ''
                        "
                      />
                      <pre
                        v-else
                        class="skill-source-preview__text mono"
                      >{{ previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.text }}</pre>
                      <details v-if="isMarkdownPath(file.path)" class="skill-source-disclosure">
                        <summary>{{ t("skills.ui.source") }}</summary>
                        <pre
                          class="skill-source-preview__text mono"
                        >{{ previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.text }}</pre>
                      </details>
                    </template>
                    <p v-else class="hint mono">
                      {{
                        t("skills.ui.binaryFile", {
                          size: formatBytes(
                            previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.size ??
                              file.size,
                          ),
                          hash: (
                            previewOf(`${skill.bucket}/${skill.name}/${file.path}`).data?.sha256 ??
                            file.sha256
                          ).slice(0, 12),
                        })
                      }}
                    </p>
                  </template>
                </div>
              </li>
            </ul>
            <p v-else class="hint">{{ t("skills.ui.external.noFiles") }}</p>
          </section>

          <div class="cluster">
            <SmartLink class="btn btn-secondary btn-sm" to="/settings#settings-sources">
              {{ t("skills.ui.external.manageSource") }}
            </SmartLink>
            <button class="btn btn-ghost btn-sm" type="button" @click="close">
              {{ t("common.close") }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </dialog>
</template>
