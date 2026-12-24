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
import type { PillSpec } from "../status.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  ssh: AppSshProps;
  projectId: string;
  appKey: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n({ useScope: "global" });
const toasts = useToastStore();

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
const auditRows = ref<readonly AppSshAuditProps[]>(props.ssh.audit);
const busy = ref<string | null>(null);

watch(
  () => props.ssh.audit,
  (rows) => {
    auditRows.value = rows;
  },
);

const allowedUrl = computed(
  () =>
    `/api/projects/${encodeURIComponent(props.projectId)}/apps/${encodeURIComponent(props.appKey)}/ssh`,
);
const auditUrl = computed(
  () =>
    `/api/apps/${encodeURIComponent(props.appKey)}/ssh/audit?project=${encodeURIComponent(props.projectId)}&limit=30`,
);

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

function approvalPill(approval: AppSshApprovalProps): PillSpec {
  return APPROVAL_PILLS[approval.status];
}

function auditPill(entry: AppSshAuditProps): PillSpec {
  return OUTCOME_PILLS[entry.outcome] ?? OUTCOME_PILLS.recorded ?? APPROVAL_PILLS.pending;
}

function isAllowed(hostId: string): boolean {
  return allowed.value.includes(hostId);
}

function toggleHost(hostId: string): void {
  allowed.value = isAllowed(hostId)
    ? allowed.value.filter((id) => id !== hostId)
    : [...allowed.value, hostId];
}

async function loadHosts(): Promise<void> {
  if (hostsLoaded.value || hostsLoading.value) return;
  hostsLoading.value = true;
  hostsError.value = null;
  try {
    const [all, scoped] = await Promise.all([
      apiQuery<{ hosts: readonly AppSshHostProps[] }>("/api/ssh/hosts"),
      apiQuery<AppSshAllowlistResponse>(allowedUrl.value),
    ]);
    const allowedIds = new Set(scoped.hosts.map((host) => host.id));
    hosts.value = all.hosts.map((host) => ({ ...host, allowed: allowedIds.has(host.id) }));
    allowed.value = scoped.hosts.map((host) => host.id);
    hostsLoaded.value = true;
  } catch (error) {
    hostsError.value = errorMessage(error, t("app.ssh.errors.loadAllowlist"));
  } finally {
    hostsLoading.value = false;
  }
}

async function saveAllowlist(): Promise<void> {
  if (busy.value !== null || props.disabled === true) return;
  busy.value = "allowlist";
  try {
    await apiMutation<AppSshAllowlistResponse>(allowedUrl.value, {
      json: { hostIds: allowed.value },
    });
    hostsLoaded.value = false;
    await loadHosts();
    toasts.push(t("app.ssh.toasts.allowlistSaved"), "success");
    emit("changed");
  } catch (error) {
    toasts.push(errorMessage(error, t("app.ssh.errors.saveAllowlist")), "error");
  } finally {
    busy.value = null;
  }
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

async function refreshAudit(): Promise<void> {
  if (busy.value !== null) return;
  busy.value = "audit";
  try {
    const data = await apiQuery<AppSshAuditResponse>(auditUrl.value);
    auditRows.value = data.audit;
    toasts.push(t("app.ssh.toasts.auditRefreshed"), "success");
  } catch (error) {
    toasts.push(errorMessage(error, t("app.ssh.errors.refreshAudit")), "error");
  } finally {
    busy.value = null;
  }
}

function onManageToggle(event: Event): void {
  const target = event.currentTarget;
  if (target instanceof HTMLDetailsElement && target.open) void loadHosts();
}
</script>

<template>
  <section class="card section" id="ssh-panel" aria-labelledby="ssh-panel-title">
    <div class="card__head">
      <h2 class="card__title" id="ssh-panel-title">{{ t("app.ssh.title") }}</h2>
      <a class="btn btn-ghost btn-sm" id="ssh-manage" :href="ssh.href">
        <AppIcon name="terminal" />{{ t("app.ssh.manage") }}
      </a>
    </div>
    <div class="card__body stack--tight">
      <p class="small">
        {{ t("app.ssh.summary.allowedHosts", { count: ssh.hosts }, ssh.hosts) }}
      </p>
      <p v-if="ssh.pendingApprovals > 0" class="cluster">
        <span class="status" data-state="awaiting_approval">
          <AppIcon name="stamp" />
          {{
            t(
              "app.ssh.summary.pendingApprovals",
              { count: ssh.pendingApprovals },
              ssh.pendingApprovals,
            )
          }}
        </span>
      </p>
      <p v-else-if="ssh.available" class="small">{{ t("app.ssh.noPending") }}</p>
      <p v-if="!ssh.available" class="hint" id="ssh-unavailable">
        {{ t("app.ssh.unavailable") }}
      </p>
    </div>

    <template v-if="ssh.available">
      <details class="disclosure" id="ssh-access-manage" @toggle="onManageToggle">
        <summary>
          {{ t("app.ssh.allowlist.summary") }}
          <AppIcon name="chevron-down" class-name="disclosure__chevron" />
        </summary>
        <div class="card__body stack--tight">
          <p class="hint">
            {{ t("app.ssh.allowlist.hint") }}
          </p>
          <p v-if="hostsLoading" class="hint" role="status">
            {{ t("app.ssh.allowlist.loading") }}
          </p>
          <p v-if="hostsError !== null" class="field-error" role="alert">{{ hostsError }}</p>
          <ul v-if="hostsLoaded" class="stack--tight" id="ssh-allowlist">
            <li v-for="host in hosts" :key="host.id" class="cluster">
              <label class="check">
                <input
                  class="checkbox"
                  type="checkbox"
                  :value="host.id"
                  :checked="isAllowed(host.id)"
                  :disabled="disabled || busy !== null"
                  @change="toggleHost(host.id)"
                >
                <span>{{ host.name }}</span>
              </label>
              <span class="mono small">{{ host.address }}</span>
            </li>
          </ul>
          <div class="cluster">
            <button
              class="btn btn-secondary btn-sm"
              id="ssh-allowlist-save"
              type="button"
              :disabled="disabled || busy !== null || !hostsLoaded"
              :aria-busy="busy === 'allowlist' ? 'true' : undefined"
              @click="saveAllowlist"
            >
              <AppIcon name="check" />
              {{
                busy === "allowlist" ? t("app.ssh.allowlist.saving") : t("app.ssh.allowlist.save")
              }}
            </button>
          </div>
        </div>
      </details>

      <div class="card__head">
        <h3 class="card__title" id="ssh-grants-title">{{ t("app.ssh.grants.title") }}</h3>
        <span class="mono">{{ ssh.grants.length }}</span>
      </div>
      <div class="card__body" :class="{ 'card__body--flush': ssh.grants.length > 0 }">
        <p v-if="ssh.grants.length === 0" class="hint">{{ t("app.ssh.grants.empty") }}</p>
        <div v-else class="table-wrap">
          <table class="table table--stack" id="ssh-grants" aria-labelledby="ssh-grants-title">
            <thead>
              <tr>
                <th scope="col">{{ t("app.ssh.columns.host") }}</th>
                <th scope="col">{{ t("app.ssh.columns.state") }}</th>
                <th scope="col">{{ t("app.ssh.columns.granted") }}</th>
                <th scope="col">{{ t("app.ssh.columns.lastUsed") }}</th>
                <th scope="col">{{ t("app.ssh.columns.idleExpires") }}</th>
                <th scope="col">{{ t("app.ssh.columns.actions") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="grant in ssh.grants" :key="grant.id">
                <td :data-label="t('app.ssh.columns.host')">
                  <span class="mono">{{ grant.hostName }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.state')">
                  <StatusPill :pill="grantPill(grant)" />
                </td>
                <td :data-label="t('app.ssh.columns.granted')">
                  <time :datetime="grant.grantedAt" :title="absoluteTime(grant.grantedAt)">
                    {{ timeAgo(grant.grantedAt) }}
                  </time>
                </td>
                <td :data-label="t('app.ssh.columns.lastUsed')">
                  <time :datetime="grant.lastUsedAt" :title="absoluteTime(grant.lastUsedAt)">
                    {{ timeAgo(grant.lastUsedAt) }}
                  </time>
                </td>
                <td :data-label="t('app.ssh.columns.idleExpires')">
                  <time :datetime="grant.idleExpiresAt" :title="absoluteTime(grant.idleExpiresAt)">
                    {{ absoluteTime(grant.idleExpiresAt) }}
                  </time>
                </td>
                <td :data-label="t('app.ssh.columns.actions')">
                  <button
                    v-if="grant.state !== 'revoked'"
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

      <div class="card__head">
        <h3 class="card__title" id="ssh-approvals-title">{{ t("app.ssh.approvals.title") }}</h3>
        <span class="mono">{{ ssh.approvals.length }}</span>
      </div>
      <div class="card__body" :class="{ 'card__body--flush': ssh.approvals.length > 0 }">
        <p v-if="ssh.approvals.length === 0" class="hint">{{ t("app.ssh.noPending") }}</p>
        <div v-else class="table-wrap">
          <table
            class="table table--stack"
            id="ssh-approvals"
            aria-labelledby="ssh-approvals-title"
          >
            <thead>
              <tr>
                <th scope="col">{{ t("app.ssh.columns.host") }}</th>
                <th scope="col">{{ t("app.ssh.columns.action") }}</th>
                <th scope="col">{{ t("app.ssh.columns.command") }}</th>
                <th scope="col">{{ t("app.ssh.columns.state") }}</th>
                <th scope="col">{{ t("app.ssh.columns.expires") }}</th>
                <th scope="col">{{ t("app.ssh.columns.actions") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="approval in ssh.approvals" :key="approval.id">
                <td :data-label="t('app.ssh.columns.host')">
                  <span class="mono">{{ approval.hostName }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.action')">
                  <span class="badge badge--mono">{{ approval.action }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.command')">
                  <span class="mono">{{ approval.commandPreview }}</span>
                </td>
                <td :data-label="t('app.ssh.columns.state')">
                  <StatusPill :pill="approvalPill(approval)" />
                </td>
                <td :data-label="t('app.ssh.columns.expires')">
                  <time :datetime="approval.expiresAt" :title="absoluteTime(approval.expiresAt)">
                    {{ absoluteTime(approval.expiresAt) }}
                  </time>
                </td>
                <td :data-label="t('app.ssh.columns.actions')">
                  <button
                    class="btn btn-primary btn-sm"
                    type="button"
                    :disabled="disabled || busy !== null"
                    :aria-busy="busy === `decision:${approval.id}:approve` ? 'true' : undefined"
                    @click="decide(approval, 'approve')"
                  >
                    {{ t("app.ssh.approvals.approve") }}
                  </button>
                  <button
                    class="btn btn-ghost btn-sm"
                    type="button"
                    :disabled="disabled || busy !== null"
                    :aria-busy="busy === `decision:${approval.id}:reject` ? 'true' : undefined"
                    @click="decide(approval, 'reject')"
                  >
                    {{ t("app.ssh.approvals.reject") }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card__head">
        <h3 class="card__title" id="ssh-audit-title">{{ t("app.ssh.audit.title") }}</h3>
        <div class="cluster">
          <span class="mono">{{ auditRows.length }}</span>
          <button
            class="btn btn-ghost btn-icon btn-sm"
            id="ssh-audit-refresh"
            type="button"
            :aria-label="t('app.ssh.audit.refresh')"
            :title="t('app.ssh.audit.refresh')"
            :disabled="busy !== null"
            @click="refreshAudit"
          >
            <AppIcon name="refresh" />
          </button>
        </div>
      </div>
      <div class="card__body" :class="{ 'card__body--flush': auditRows.length > 0 }">
        <p v-if="auditRows.length === 0" class="hint">{{ t("app.ssh.audit.empty") }}</p>
        <div v-else class="table-wrap">
          <table class="table table--stack" id="ssh-audit" aria-labelledby="ssh-audit-title">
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
              <tr v-for="entry in auditRows" :key="entry.id">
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
                  <time :datetime="entry.startedAt" :title="absoluteTime(entry.startedAt)">
                    {{ timeAgo(entry.startedAt) }}
                  </time>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>
