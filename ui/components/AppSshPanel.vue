<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation, apiQuery } from "../api.js";
import type {
  AppSshAllowlistResponse,
  AppSshApprovalProps,
  AppSshApprovalStatus,
  AppSshAuditProps,
  AppSshAuditResponse,
  AppSshGrantProps,
  AppSshGrantState,
  AppSshHostProps,
  AppSshProps,
} from "../app-types.js";
import { absoluteTime, timeAgo } from "../format.js";
import type { SelectorOption } from "../selector-types.js";
import type { PillSpec } from "../status.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{
  ssh: AppSshProps;
  projectId: string;
  appKey: string;
  disabled?: boolean;
  active?: boolean;
}>();

const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();
const DAY_MS = 24 * 60 * 60 * 1000;
const AUDIT_WINDOW_MS = 7 * DAY_MS;
const AUDIT_LIMIT = 5;
const AUDIT_FETCH_LIMIT = 200;

const GRANT_PILLS: Record<AppSshGrantState, PillSpec> = {
  active: {
    variant: "status",
    dataState: "delivered",
    icon: "check",
    label: t("app.ssh.grantStates.active"),
  },
  expired: {
    variant: "status",
    dataState: "expired",
    icon: "hourglass",
    label: t("app.ssh.grantStates.expired"),
  },
  revoked: {
    variant: "status",
    dataState: "cancelled",
    icon: "slash",
    label: t("app.ssh.grantStates.revoked"),
  },
};

const APPROVAL_PILLS: Record<AppSshApprovalStatus, PillSpec> = {
  pending: {
    variant: "status",
    dataState: "awaiting_approval",
    icon: "stamp",
    label: t("app.ssh.approvalStates.pending"),
  },
  approved: {
    variant: "status",
    dataState: "delivered",
    icon: "check",
    label: t("app.ssh.approvalStates.approved"),
  },
  rejected: {
    variant: "status",
    dataState: "rejected",
    icon: "x",
    label: t("app.ssh.approvalStates.rejected"),
  },
  expired: {
    variant: "status",
    dataState: "expired",
    icon: "hourglass",
    label: t("app.ssh.approvalStates.expired"),
  },
  superseded: {
    variant: "status",
    dataState: "cancelled",
    icon: "slash",
    label: t("app.ssh.approvalStates.superseded"),
  },
};

const OUTCOME_PILLS: Record<string, PillSpec> = {
  running: {
    variant: "status",
    dataState: "in_progress",
    icon: "loader",
    label: t("app.ssh.outcomes.running"),
  },
  error: {
    variant: "status",
    dataState: "failed",
    icon: "alert-triangle",
    label: t("app.ssh.outcomes.error"),
  },
  ok: {
    variant: "status",
    dataState: "delivered",
    icon: "check",
    label: t("app.ssh.outcomes.ok"),
  },
  exit: {
    variant: "status",
    dataState: "rejected",
    icon: "x",
    label: t("app.ssh.outcomes.exit"),
  },
  recorded: {
    variant: "status",
    dataState: "queued",
    icon: "clock",
    label: t("app.ssh.outcomes.recorded"),
  },
};

const hosts = ref<readonly AppSshHostProps[]>([]);
const allowed = ref<string[]>([]);
const hostsLoaded = ref(false);
const hostsLoading = ref(false);
const hostsError = ref<string | null>(null);
const selectedHostId = ref("");
const auditRows = ref<readonly AppSshAuditProps[]>([]);
const auditLoaded = ref(false);
const auditLoading = ref(false);
const auditError = ref<string | null>(null);
const auditBounded = ref(false);
const auditFilter = ref<"errors" | "all" | "exec">("errors");
const busy = ref<string | null>(null);

const allowedUrl = computed(
  () =>
    `/api/projects/${encodeURIComponent(props.projectId)}/apps/${encodeURIComponent(props.appKey)}/ssh`,
);
const auditUrl = computed(
  () =>
    `/api/apps/${encodeURIComponent(props.appKey)}/ssh/audit?project=${encodeURIComponent(props.projectId)}&limit=${AUDIT_FETCH_LIMIT}`,
);

const activeGrants = computed<readonly AppSshGrantProps[]>(() =>
  props.ssh.grants.filter((grant) => grant.state === "active"),
);
const availableHosts = computed<readonly AppSshHostProps[]>(() =>
  hosts.value.filter((host) => !allowed.value.includes(host.id)),
);
const allowedHosts = computed<readonly AppSshHostProps[]>(() =>
  hosts.value.filter((host) => allowed.value.includes(host.id)),
);

const hostOptions = computed<readonly SelectorOption[]>(() =>
  availableHosts.value.map((host) => ({
    value: host.id,
    label: `${host.name} · ${host.address}`,
    icon: "terminal",
  })),
);

const auditSource = computed<readonly AppSshAuditProps[]>(() =>
  auditLoaded.value ? auditRows.value : props.ssh.audit,
);
const auditBoundedNow = computed(() => (auditLoaded.value ? auditBounded.value : true));

const auditWindow = computed<readonly AppSshAuditProps[]>(() => {
  const cutoff = Date.now() - AUDIT_WINDOW_MS;
  return [...auditSource.value]
    .filter((entry) => Date.parse(entry.startedAt) >= cutoff)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
});

const filteredAudit = computed<readonly AppSshAuditProps[]>(() => {
  const rows = auditWindow.value;
  let filtered: readonly AppSshAuditProps[];
  if (auditFilter.value === "errors") {
    filtered = rows.filter((entry) => entry.outcome === "error" || entry.outcome === "exit");
  } else if (auditFilter.value === "exec") {
    filtered = rows.filter((entry) => entry.action === "exec");
  } else {
    filtered = rows;
  }
  return filtered.slice(0, AUDIT_LIMIT);
});

const auditCaption = computed(() =>
  t("app.ssh.audit.caption", {
    shown: filteredAudit.value.length,
    window: auditWindow.value.length,
  }),
);

const auditBoundedLabel = computed(() => {
  if (!auditBoundedNow.value) return "";
  const count = auditSource.value.length;
  return t("app.ssh.audit.bounded", { count });
});

const auditEmptyText = computed(() => {
  if (auditFilter.value === "errors") return t("app.ssh.audit.emptyErrors");
  if (auditFilter.value === "exec") return t("app.ssh.audit.emptyExec");
  return t("app.ssh.audit.emptyFilter");
});

const auditFilterControls = [
  ["errors", "app.ssh.audit.filters.errors"],
  ["all", "app.ssh.audit.filters.all"],
  ["exec", "app.ssh.audit.filters.exec"],
] as const;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message.length > 0
      ? error.message
      : fallback
    : fallback;
}

function grantPill(grant: AppSshGrantProps): PillSpec {
  return GRANT_PILLS[grant.state];
}

function auditPill(entry: AppSshAuditProps): PillSpec {
  return OUTCOME_PILLS[entry.outcome] ?? OUTCOME_PILLS.recorded ?? APPROVAL_PILLS.pending;
}

function syncSelection(): void {
  const available = availableHosts.value;
  if (!available.some((host) => host.id === selectedHostId.value)) {
    selectedHostId.value = available[0]?.id ?? "";
  }
}

async function loadHosts(allowlistOnly = false): Promise<void> {
  if (busy.value !== null || hostsLoading.value || !props.ssh.available) return;
  hostsLoading.value = true;
  hostsError.value = null;
  try {
    if (allowlistOnly && hostsLoaded.value) {
      const scoped = await apiQuery<AppSshAllowlistResponse>(allowedUrl.value);
      allowed.value = scoped.hosts.map((host) => host.id);
    } else {
      const [all, scoped] = await Promise.all([
        apiQuery<{ hosts: readonly AppSshHostProps[] }>("/api/ssh/hosts"),
        apiQuery<AppSshAllowlistResponse>(allowedUrl.value),
      ]);
      hosts.value = all.hosts;
      allowed.value = scoped.hosts.map((host) => host.id);
      hostsLoaded.value = true;
    }
    syncSelection();
  } catch (error) {
    hostsError.value = errorMessage(error, t("app.ssh.errors.loadAllowlist"));
  } finally {
    hostsLoading.value = false;
  }
}

async function loadAudit(announce = false): Promise<void> {
  if (!props.ssh.available || auditLoading.value) return;
  auditLoading.value = true;
  if (announce) auditError.value = null;
  try {
    const data = await apiQuery<AppSshAuditResponse>(auditUrl.value);
    auditRows.value = data.audit;
    auditLoaded.value = true;
    auditBounded.value = data.audit.length >= AUDIT_FETCH_LIMIT;
    auditError.value = null;
    if (announce) toasts.push(t("app.ssh.toasts.auditRefreshed"), "success");
  } catch (error) {
    auditError.value = errorMessage(error, t("app.ssh.errors.refreshAudit"));
    if (announce) toasts.push(auditError.value, "error");
  } finally {
    auditLoading.value = false;
  }
}

async function mutateAllowlist(
  busyKey: string,
  update: (ids: string[]) => string[],
): Promise<void> {
  if (busy.value !== null || props.disabled === true) return;
  busy.value = busyKey;
  hostsError.value = null;
  try {
    const latest = await apiQuery<AppSshAllowlistResponse>(allowedUrl.value);
    const nextIds = update(latest.hosts.map((host) => host.id));
    const saved = await apiMutation<AppSshAllowlistResponse>(allowedUrl.value, {
      json: { hostIds: nextIds },
    });
    allowed.value = saved.hosts.map((host) => host.id);
    syncSelection();
    toasts.push(t("app.ssh.toasts.allowlistSaved"), "success");
    emit("changed");
  } catch (error) {
    hostsError.value = errorMessage(error, t("app.ssh.errors.saveAllowlist"));
    toasts.push(hostsError.value, "error");
  } finally {
    busy.value = null;
  }
}

async function addHost(): Promise<void> {
  const id = selectedHostId.value;
  if (id.length === 0 || busy.value !== null || props.disabled === true) return;
  await mutateAllowlist(`allowlist:add:${id}`, (ids) => (ids.includes(id) ? ids : [...ids, id]));
}

async function removeHost(hostId: string): Promise<void> {
  if (busy.value !== null || props.disabled === true) return;
  await mutateAllowlist(`allowlist:remove:${hostId}`, (ids) => ids.filter((id) => id !== hostId));
}

async function refreshAudit(): Promise<void> {
  if (busy.value !== null) return;
  await loadAudit(true);
}

async function revokeGrant(grant: AppSshGrantProps): Promise<void> {
  if (busy.value !== null || props.disabled === true) return;
  busy.value = `revoke:${grant.id}`;
  try {
    await apiMutation(`${allowedUrl.value}/grants/${encodeURIComponent(grant.id)}/revoke`, {
      json: {},
    });
    toasts.push(t("app.ssh.toasts.grantRevoked"), "success");
    emit("changed");
  } catch (error) {
    toasts.push(errorMessage(error, t("app.ssh.errors.revokeGrant")), "error");
  } finally {
    busy.value = null;
  }
}

async function decide(
  approval: AppSshApprovalProps,
  decision: "approve" | "reject",
): Promise<void> {
  if (busy.value !== null || props.disabled === true) return;
  busy.value = `decision:${approval.id}:${decision}`;
  try {
    await apiMutation(
      `/api/apps/${encodeURIComponent(props.appKey)}/ssh/approvals/${encodeURIComponent(approval.id)}/decision?project=${encodeURIComponent(props.projectId)}`,
      { json: { decision } },
    );
    toasts.push(t("app.ssh.toasts.approvalRecorded"), "success");
    emit("changed");
  } catch (error) {
    toasts.push(errorMessage(error, t("app.ssh.errors.recordApproval")), "error");
  } finally {
    busy.value = null;
  }
}

function selectHost(value: string): void {
  selectedHostId.value = value;
}

watch(
  () => [props.projectId, props.appKey] as const,
  () => {
    hosts.value = [];
    allowed.value = [];
    hostsLoaded.value = false;
    hostsLoading.value = false;
    hostsError.value = null;
    selectedHostId.value = "";
    auditRows.value = [];
    auditLoaded.value = false;
    auditLoading.value = false;
    auditError.value = null;
    auditBounded.value = false;
    busy.value = null;
    if (props.active === true) {
      if (props.ssh.available) {
        void loadHosts();
        void loadAudit();
      }
    }
  },
);

watch(
  () => props.active,
  (active, previous) => {
    if (active !== true || !props.ssh.available) return;
    if (!hostsLoaded.value && !hostsLoading.value) {
      void loadHosts();
    } else if (previous === false) {
      void loadHosts(true);
    }
    if (!auditLoaded.value && !auditLoading.value) {
      void loadAudit();
    } else if (previous === false) {
      void loadAudit();
    }
  },
  { immediate: true },
);

watch(
  () => availableHosts.value.map((host) => host.id),
  () => syncSelection(),
  { deep: false },
);
</script>

<template>
  <section class="app-access" id="ssh-panel" :aria-label="t('app.ssh.title')">
    <p v-if="!ssh.available" class="hint app-access__unavailable" id="ssh-unavailable">
      {{ t("app.ssh.unavailable") }}
    </p>

    <section class="card" aria-labelledby="access-approvals-title">
      <div class="card__head">
        <h2 class="card__title" id="access-approvals-title">
          {{ t("app.ssh.approvals.title") }}
        </h2>
        <span class="badge badge--mono">{{ ssh.approvals.length }}</span>
      </div>
      <div v-if="ssh.approvals.length === 0" class="card__body">
        <p class="hint">{{ t("app.ssh.noPending") }}</p>
      </div>
      <div v-else class="card__body card__body--flush">
        <ul class="app-approval-list">
          <li
            v-for="approval in ssh.approvals"
            :key="approval.id"
            class="app-approval"
            :data-approval-id="approval.id"
          >
            <div class="app-approval__main">
              <p class="app-approval__command">{{ approval.commandPreview }}</p>
              <div class="app-approval__meta">
                <span class="mono">{{ approval.hostName }}</span>
                <span class="badge badge--mono">{{ approval.action }}</span>
                <span class="caption">{{
                  t("app.ssh.audit.requestedAgo", { time: timeAgo(approval.requestedAt) })
                }}</span>
                <span class="caption" :title="absoluteTime(approval.expiresAt)">{{
                  t("app.ssh.audit.expiresAt", { time: absoluteTime(approval.expiresAt) })
                }}</span>
              </div>
            </div>
            <div class="app-approval__actions">
              <button
                class="btn btn-secondary btn-sm"
                type="button"
                :disabled="disabled || busy !== null"
                :aria-busy="busy === `decision:${approval.id}:approve` ? 'true' : undefined"
                @click="decide(approval, 'approve')"
              >
                <AppIcon name="check" />{{ t("app.ssh.approvals.approve") }}
              </button>
              <button
                class="btn btn-ghost btn-sm"
                type="button"
                :disabled="disabled || busy !== null"
                :aria-busy="busy === `decision:${approval.id}:reject` ? 'true' : undefined"
                @click="decide(approval, 'reject')"
              >
                <AppIcon name="x" />{{ t("app.ssh.approvals.reject") }}
              </button>
            </div>
          </li>
        </ul>
      </div>
    </section>

    <div class="app-access__two">
      <section class="card" aria-labelledby="access-grants-title">
        <div class="card__head">
          <h2 class="card__title" id="access-grants-title">
            {{ t("app.ssh.grants.title") }}
          </h2>
          <span class="badge badge--mono">{{ activeGrants.length }}</span>
        </div>
        <div v-if="activeGrants.length === 0" class="card__body">
          <p class="hint">{{ t("app.ssh.grants.empty") }}</p>
        </div>
        <div v-else class="card__body card__body--flush">
          <div class="table-wrap">
            <table class="table table--stack" id="ssh-grants" aria-labelledby="access-grants-title">
              <thead>
                <tr>
                  <th scope="col">{{ t("app.ssh.columns.host") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.state") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.lastUsed") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.idleExpires") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.actions") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="grant in activeGrants" :key="grant.id">
                  <td :data-label="t('app.ssh.columns.host')">
                    <span class="mono">{{ grant.hostName }}</span>
                  </td>
                  <td :data-label="t('app.ssh.columns.state')">
                    <StatusPill :pill="grantPill(grant)" />
                  </td>
                  <td :data-label="t('app.ssh.columns.lastUsed')">
                    <time :datetime="grant.lastUsedAt" :title="absoluteTime(grant.lastUsedAt)">{{
                      timeAgo(grant.lastUsedAt)
                    }}</time>
                  </td>
                  <td :data-label="t('app.ssh.columns.idleExpires')">
                    <time
                      :datetime="grant.idleExpiresAt"
                      :title="absoluteTime(grant.idleExpiresAt)"
                      >{{
                        absoluteTime(grant.idleExpiresAt)
                      }}</time
                    >
                  </td>
                  <td :data-label="t('app.ssh.columns.actions')">
                    <button
                      class="btn btn-ghost btn-sm"
                      type="button"
                      :disabled="disabled || busy !== null"
                      :aria-busy="busy === `revoke:${grant.id}` ? 'true' : undefined"
                      @click="revokeGrant(grant)"
                    >
                      {{ t("app.ssh.grants.revoke") }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section class="card" aria-labelledby="access-hosts-title">
        <div class="card__head">
          <h2 class="card__title" id="access-hosts-title">
            {{ t("app.ssh.allowlist.title") }}
          </h2>
          <span class="badge badge--mono">{{ hostsLoaded ? allowedHosts.length : ssh.hosts }}</span>
        </div>
        <div class="card__body stack--tight">
          <p v-if="hostsLoading" class="hint" role="status">{{ t("app.ssh.allowlist.loading") }}</p>
          <p v-if="hostsError !== null" class="field-error" role="alert">{{ hostsError }}</p>
          <p v-if="hostsLoaded && allowedHosts.length === 0" class="hint">
            {{ t("app.ssh.allowlist.empty") }}
          </p>
          <div v-else-if="hostsLoaded" class="app-hosts-scroll">
            <table
              class="table table--stack app-hosts-table"
              id="ssh-allowlist"
              aria-labelledby="access-hosts-title"
            >
              <thead>
                <tr>
                  <th scope="col">{{ t("app.ssh.columns.host") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.address") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.user") }}</th>
                  <th scope="col">{{ t("app.ssh.columns.actions") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="host in allowedHosts" :key="host.id">
                  <td :data-label="t('app.ssh.columns.host')">
                    <span class="mono">{{ host.name }}</span>
                  </td>
                  <td :data-label="t('app.ssh.columns.address')">
                    <span class="mono">{{ host.address }}</span>
                  </td>
                  <td :data-label="t('app.ssh.columns.user')">
                    <span class="mono">{{ host.username }}</span>
                  </td>
                  <td :data-label="t('app.ssh.columns.actions')">
                    <button
                      class="btn btn-ghost btn-sm"
                      type="button"
                      :data-remove-host-id="host.id"
                      :disabled="disabled || busy !== null"
                      :aria-busy="busy === `allowlist:remove:${host.id}` ? 'true' : undefined"
                      @click="removeHost(host.id)"
                    >
                      <AppIcon name="x" />{{ t("app.ssh.allowlist.remove") }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="hostsLoaded && availableHosts.length > 0" class="app-host-add">
            <div class="field">
              <label class="label" for="ssh-host-add">{{ t("app.ssh.allowlist.addLabel") }}</label>
              <TargetSelector
                id="ssh-host-add"
                :options="hostOptions"
                :value="selectedHostId"
                :disabled="disabled || busy !== null || hostsLoading"
                :placeholder="t('app.ssh.allowlist.addPlaceholder')"
                @select="selectHost"
              />
            </div>
            <button
              class="btn btn-secondary btn-sm"
              id="ssh-host-add-button"
              type="button"
              :disabled="disabled || busy !== null || selectedHostId.length === 0"
              :aria-busy="busy === `allowlist:add:${selectedHostId}` ? 'true' : undefined"
              @click="addHost"
            >
              <AppIcon name="plus" />{{ t("app.ssh.allowlist.add") }}
            </button>
          </div>
          <p v-else-if="hostsLoaded" class="hint">{{ t("app.ssh.allowlist.allAllowed") }}</p>
          <div class="app-link-row">
            <span class="caption">{{ t("app.ssh.allowlist.hint") }}</span>
            <a class="app-inline-link" :href="ssh.href">
              <AppIcon name="terminal" />{{ t("app.ssh.manage") }}<AppIcon name="arrow-right" />
            </a>
          </div>
        </div>
      </section>
    </div>

    <section class="card" aria-labelledby="access-audit-title">
      <div class="card__head">
        <h2 class="card__title" id="access-audit-title">{{ t("app.ssh.audit.title") }}</h2>
        <span class="caption">{{ t("app.ssh.audit.windowNote") }}</span>
      </div>
      <div class="card__body stack--tight">
        <div class="app-audit-toolbar">
          <fieldset class="segmented app-audit-filter" :aria-label="t('app.ssh.audit.filterAria')">
            <button
              v-for="[ id, key ] in auditFilterControls"
              :key="id"
              class="segmented__item"
              type="button"
              :data-filter="id"
              :aria-pressed="auditFilter === id ? 'true' : 'false'"
              @click="auditFilter = id"
            >
              {{ t(key) }}
            </button>
          </fieldset>
          <div class="cluster">
            <span class="caption" id="ssh-audit-caption">{{ auditCaption }}</span>
            <span v-if="auditBoundedLabel !== ''" class="caption">{{ auditBoundedLabel }}</span>
            <button
              class="btn btn-ghost btn-icon btn-sm"
              id="ssh-audit-refresh"
              type="button"
              :disabled="busy !== null || auditLoading"
              :aria-label="t('app.ssh.audit.refresh')"
              :title="t('app.ssh.audit.refresh')"
              :aria-busy="auditLoading ? 'true' : undefined"
              @click="refreshAudit"
            >
              <AppIcon name="refresh" />
            </button>
          </div>
        </div>
        <p v-if="auditError !== null" class="field-error" role="alert">{{ auditError }}</p>
        <p v-if="filteredAudit.length === 0" class="hint" id="ssh-audit-empty">
          <template v-if="auditWindow.length === 0">{{ t("app.ssh.audit.emptyWindow") }}</template>
          <template v-else>{{ auditEmptyText }}</template>
        </p>
        <div v-else class="table-wrap">
          <table class="table table--stack" id="ssh-audit" aria-labelledby="access-audit-title">
            <thead>
              <tr>
                <th scope="col">{{ t("app.ssh.columns.host") }}</th>
                <th scope="col">{{ t("app.ssh.columns.action") }}</th>
                <th scope="col">{{ t("app.ssh.columns.command") }}</th>
                <th scope="col">{{ t("app.ssh.columns.outcome") }}</th>
                <th scope="col">{{ t("app.ssh.columns.started") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="entry in filteredAudit" :key="entry.id">
                <td :data-label="t('app.ssh.columns.host')">
                  <span class="mono">{{ entry.hostName }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.action')">
                  <span class="badge badge--mono">{{ entry.action }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.command')">
                  <span class="mono">{{ entry.commandPreview ?? "—" }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.outcome')">
                  <StatusPill :pill="auditPill(entry)" />
                </td>
                <td :data-label="t('app.ssh.columns.started')">
                  <time :datetime="entry.startedAt" :title="absoluteTime(entry.startedAt)">{{
                    timeAgo(entry.startedAt)
                  }}</time>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="app-link-row">
          <span class="caption">{{ t("app.ssh.audit.footNote") }}</span>
          <a class="app-inline-link" :href="ssh.href">
            <AppIcon name="terminal" />{{ t("app.ssh.audit.openFull")
            }}<AppIcon name="arrow-right" />
          </a>
        </div>
      </div>
    </section>
  </section>
</template>
