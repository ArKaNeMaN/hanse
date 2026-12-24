<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiMutation } from "../api.js";
import { absoluteTime } from "../format.js";
import type { SelectorOption } from "../selector-types.js";
import type { SshHost, SshLabels } from "../ssh-types.js";
import { useToastStore } from "../stores/toasts.js";
import AppIcon from "./AppIcon.vue";
import TargetSelector from "./TargetSelector.vue";

const props = defineProps<{
  mode: "add" | "edit";
  host: SshHost | null;
  action: string;
  idleOptions: readonly number[];
  labels: SshLabels["actions"];
  initialValues?: Readonly<Record<string, string>>;
}>();

const emit = defineEmits<{ saved: []; deleted: [] }>();

const toasts = useToastStore();
const { t } = useI18n({ useScope: "global" });
const dialogEl = ref<HTMLDialogElement | null>(null);
const keyInput = ref<HTMLTextAreaElement | null>(null);
const name = ref("");
const address = ref("");
const port = ref("22");
const username = ref("");
const remoteRoot = ref("");
const requireApproval = ref(true);
const idle = ref("1800");
const error = ref<string | null>(null);
const busy = ref(false);
const confirmingDelete = ref(false);

const editing = computed(() => props.mode === "edit" && props.host !== null);
const dialogId = computed(() =>
  props.host === null ? "ssh-add-dialog" : `ssh-edit-${props.host.id}`,
);
const title = computed(() =>
  props.host === null
    ? t("ssh.dialog.addTitle")
    : t("ssh.dialog.editTitle", { name: props.host.name }),
);

function chosenIdle(): number {
  const selected = Number(idle.value);
  return Number.isFinite(selected) ? selected : 1800;
}

function idleOptionsFor(selected: number): number[] {
  const options = [...props.idleOptions];
  if (Number.isFinite(selected) && !options.includes(selected)) {
    options.push(selected);
    options.sort((left, right) => left - right);
  }
  return options;
}

function idleLabel(seconds: number): string {
  return seconds % 60 === 0
    ? t("ssh.duration.minutes", { count: seconds / 60 })
    : t("ssh.duration.seconds", { count: seconds });
}

const idleSelectOptions = computed<readonly SelectorOption[]>(() =>
  idleOptionsFor(chosenIdle()).map((seconds) => ({
    value: String(seconds),
    label: idleLabel(seconds),
    icon: "clock",
  })),
);

function onIdleSelect(value: string): void {
  idle.value = value;
}

function fieldValue(key: string, fallback: string): string {
  const value = props.initialValues?.[key];
  return value === undefined ? fallback : value;
}

function open(): void {
  const host = props.host;
  const values = props.initialValues ?? {};
  name.value = fieldValue("name", host?.name ?? "");
  address.value = fieldValue("address", host?.address ?? "");
  port.value = fieldValue("port", host === null ? "22" : String(host.port));
  username.value = fieldValue("username", host?.username ?? "");
  remoteRoot.value = fieldValue("remoteRoot", host?.remoteRoot ?? "");
  requireApproval.value =
    values.requireApproval === undefined
      ? (host?.requireApproval ?? true)
      : values.requireApproval !== "0";
  idle.value = fieldValue("approvalIdleSec", host === null ? "1800" : String(host.approvalIdleSec));
  error.value = null;
  confirmingDelete.value = false;
  if (keyInput.value !== null) {
    keyInput.value.value = "";
  }
  if (dialogEl.value !== null && !dialogEl.value.open) {
    dialogEl.value.showModal();
  }
}

function close(): void {
  if (busy.value) {
    return;
  }
  if (keyInput.value !== null) {
    keyInput.value.value = "";
  }
  dialogEl.value?.close();
}

function onClose(): void {
  if (keyInput.value !== null) {
    keyInput.value.value = "";
  }
  confirmingDelete.value = false;
  error.value = null;
}

async function loadKeyFile(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }
  const file = input.files?.[0];
  if (file === undefined || keyInput.value === null) {
    return;
  }
  keyInput.value.value = await file.text();
}

function failureMessage(): string {
  return t("ssh.dialog.saveError");
}

async function submit(): Promise<void> {
  if (busy.value) {
    return;
  }
  const privateKey = keyInput.value?.value.trim() ?? "";
  if (name.value.trim().length === 0 || address.value.trim().length === 0) {
    error.value = t("ssh.dialog.requiredNameAddress");
    return;
  }
  if (username.value.trim().length === 0) {
    error.value = t("ssh.dialog.requiredUser");
    return;
  }
  if (props.mode === "add" && privateKey.length === 0) {
    error.value = t("ssh.dialog.requiredKey");
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    const json: Record<string, unknown> = {
      name: name.value.trim(),
      address: address.value.trim(),
      port: Number(port.value),
      username: username.value.trim(),
      requireApproval: requireApproval.value,
      approvalIdleSec: chosenIdle(),
      remoteRoot: remoteRoot.value.trim().length === 0 ? null : remoteRoot.value.trim(),
    };
    if (privateKey.length > 0) {
      json.privateKey = privateKey;
    }
    await apiMutation(props.action, { json }, { method: props.mode === "edit" ? "PATCH" : "POST" });
    if (keyInput.value !== null) {
      keyInput.value.value = "";
    }
    toasts.push(props.mode === "add" ? t("ssh.dialog.added") : t("ssh.dialog.updated"), "success");
    emit("saved");
    dialogEl.value?.close();
  } catch (caught) {
    const message =
      caught instanceof ApiError || caught instanceof Error ? caught.message : failureMessage();
    error.value = message;
    toasts.push(message, "error");
  } finally {
    busy.value = false;
  }
}

async function deleteHost(): Promise<void> {
  if (props.host === null || busy.value) {
    return;
  }
  if (!confirmingDelete.value) {
    confirmingDelete.value = true;
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    await apiMutation(props.host.actions.api.delete, { json: {} }, { method: "DELETE" });
    toasts.push(t("ssh.dialog.deleted"), "success");
    emit("deleted");
    dialogEl.value?.close();
  } catch (caught) {
    const message =
      caught instanceof ApiError || caught instanceof Error
        ? caught.message
        : t("ssh.dialog.deleteError");
    error.value = message;
    toasts.push(message, "error");
  } finally {
    busy.value = false;
  }
}

async function copyPublicKey(): Promise<void> {
  const publicKey = props.host?.credential?.publicKey;
  if (publicKey === undefined) {
    return;
  }
  try {
    await navigator.clipboard.writeText(publicKey);
    toasts.push(t("ssh.dialog.publicKeyCopied"), "success");
  } catch {
    toasts.push(t("ssh.dialog.publicKeyCopyError"), "error");
  }
}

defineExpose({ open });
</script>

<template>
  <dialog
    :id="dialogId"
    ref="dialogEl"
    class="dialog ssh-dialog"
    :aria-labelledby="`${dialogId}-title`"
    @close="onClose"
  >
    <div class="dialog__frame">
      <form class="dialog__form" method="post" :action="action" @submit.prevent="submit">
        <header class="dialog__head">
          <h2 :id="`${dialogId}-title`" class="dialog__title">{{ title }}</h2>
          <p class="dialog__meta">
            <template v-if="host === null">
              {{ t("ssh.dialog.addMeta") }}
            </template>
            <template v-else> {{ host.username }}@{{ host.address }}:{{ host.port }} </template>
          </p>
        </header>
        <div class="dialog__body">
          <p v-if="error !== null" class="field-error" role="alert">
            <AppIcon name="alert-triangle" />{{ error }}
          </p>
          <fieldset class="ssh-form__group">
            <legend class="overline">{{ t("ssh.dialog.connectionLegend") }}</legend>
            <div class="ssh-form__grid">
              <div class="field">
                <label class="label" :for="`${dialogId}-name`">
                  {{ t("ssh.dialog.nameLabel") }}
                </label>
                <input
                  :id="`${dialogId}-name`"
                  v-model="name"
                  class="input"
                  name="name"
                  required
                  :disabled="busy"
                >
              </div>
              <div class="field">
                <label class="label" :for="`${dialogId}-address`">
                  {{ t("ssh.dialog.addressLabel") }}
                </label>
                <input
                  :id="`${dialogId}-address`"
                  v-model="address"
                  class="input"
                  name="address"
                  required
                  :placeholder="t('ssh.dialog.addressPlaceholder')"
                  :aria-describedby="`${dialogId}-address-hint`"
                  :disabled="busy"
                >
                <p :id="`${dialogId}-address-hint`" class="hint">
                  {{ t("ssh.dialog.addressHint") }}
                </p>
              </div>
              <div class="field">
                <label class="label" :for="`${dialogId}-port`">
                  {{ t("ssh.dialog.portLabel") }}
                </label>
                <input
                  :id="`${dialogId}-port`"
                  v-model="port"
                  class="input"
                  name="port"
                  type="number"
                  min="1"
                  max="65535"
                  required
                  :disabled="busy"
                >
              </div>
              <div class="field">
                <label class="label" :for="`${dialogId}-username`">
                  {{ t("ssh.dialog.userLabel") }}
                </label>
                <input
                  :id="`${dialogId}-username`"
                  v-model="username"
                  class="input"
                  name="username"
                  required
                  :placeholder="t('ssh.dialog.userPlaceholder')"
                  :disabled="busy"
                >
              </div>
              <div class="field ssh-form__full">
                <label class="label" :for="`${dialogId}-remote-root`">
                  {{ t("ssh.dialog.remoteRootLabel") }}
                </label>
                <input
                  :id="`${dialogId}-remote-root`"
                  v-model="remoteRoot"
                  class="input mono"
                  name="remoteRoot"
                  :placeholder="t('ssh.dialog.remoteRootPlaceholder')"
                  :aria-describedby="`${dialogId}-remote-root-hint`"
                  :disabled="busy"
                >
                <p :id="`${dialogId}-remote-root-hint`" class="hint">
                  {{ t("ssh.dialog.remoteRootHint") }}
                </p>
              </div>
            </div>
            <div v-if="mode === 'add'" class="ssh-warning">
              <AppIcon name="alert-triangle" />
              <p class="hint">
                {{ t("ssh.dialog.warningAdd") }}
              </p>
            </div>
          </fieldset>

          <fieldset class="ssh-form__group">
            <legend class="overline">{{ t("ssh.dialog.privateKeyLegend") }}</legend>
            <div v-if="host?.credential" class="ssh-public-key">
              <div class="ssh-key-meta">
                <span class="overline">{{ t("ssh.dialog.clientPublicKey") }}</span>
                <button
                  class="btn btn-ghost btn-sm"
                  type="button"
                  :aria-label="t('ssh.dialog.copyPublicKeyAria')"
                  @click="copyPublicKey"
                >
                  <AppIcon name="copy" />{{ t("ssh.dialog.copy") }}
                </button>
              </div>
              <code :id="`ssh-pub-${host.id}`" class="ssh-fingerprint">
                {{ host.credential.publicKey }}
              </code>
              <div class="ssh-key-meta">
                <span class="badge badge--mono">{{ host.credential.keyType }}</span>
                <span v-if="host.credential.bits !== null" class="badge badge--mono">
                  {{ t("ssh.dialog.bits", { count: host.credential.bits }) }}
                </span>
                <span class="mono">{{ host.credential.fingerprint }}</span>
              </div>
              <p class="hint">{{ t("ssh.dialog.publicKeyHint") }}</p>
            </div>
            <div class="field">
              <label class="label" :for="`${dialogId}-private-key`">
                {{
                  mode === "add"
                    ? t("ssh.dialog.privateKeyAddLabel")
                    : t("ssh.dialog.privateKeyReplaceLabel")
                }}
              </label>
              <textarea
                :id="`${dialogId}-private-key`"
                ref="keyInput"
                class="textarea mono"
                name="privateKey"
                :rows="mode === 'add' ? 5 : 4"
                :required="mode === 'add'"
                spellcheck="false"
                :aria-describedby="`${dialogId}-private-key-hint`"
                :disabled="busy"
              />
              <p :id="`${dialogId}-private-key-hint`" class="hint">
                {{ t("ssh.dialog.privateKeyHint") }}
              </p>
            </div>
            <div class="field">
              <label class="label" :for="`${dialogId}-key-file`">
                {{
                  mode === "add"
                    ? t("ssh.dialog.keyFileAddLabel")
                    : t("ssh.dialog.keyFileReplaceLabel")
                }}
              </label>
              <input
                :id="`${dialogId}-key-file`"
                class="input"
                type="file"
                :disabled="busy"
                @change="loadKeyFile"
              >
            </div>
          </fieldset>

          <fieldset class="ssh-form__group">
            <legend class="overline">{{ t("ssh.dialog.accessPolicyLegend") }}</legend>
            <label class="check">
              <input
                v-model="requireApproval"
                class="checkbox"
                type="checkbox"
                name="requireApproval"
                value="1"
                :disabled="busy"
              >
              <span>{{ t("ssh.dialog.requireApproval") }}</span>
            </label>
            <div class="field">
              <label class="label" :for="`${dialogId}-idle`">
                {{ t("ssh.dialog.idleGrantLabel") }}
              </label>
              <TargetSelector
                :id="`${dialogId}-idle`"
                :options="idleSelectOptions"
                :value="idle"
                :aria-describedby="`${dialogId}-idle-hint`"
                :disabled="busy"
                full-width
                @select="onIdleSelect"
              />
              <p :id="`${dialogId}-idle-hint`" class="hint">
                {{ t("ssh.dialog.idleGrantHint") }}
              </p>
            </div>
          </fieldset>

          <fieldset v-if="editing && host !== null" class="ssh-form__group">
            <legend class="overline">{{ t("ssh.key.summary") }}</legend>
            <div>
              <p class="label">{{ t("ssh.key.pinnedFingerprint") }}</p>
              <p class="ssh-fingerprint">
                {{
                  host.hostKeyFingerprint === null
                    ? t("ssh.key.notPinned")
                    : host.hostKeyFingerprint
                }}
              </p>
            </div>
            <p class="hint">
              {{
                host.hostKeyPinnedAt === null
                  ? t("ssh.dialog.nextTestPins")
                  : t("ssh.key.pinnedAt", { time: absoluteTime(host.hostKeyPinnedAt) })
              }}
            </p>
            <p v-if="host.hostKeyMismatchAt !== null" class="field-error" role="alert">
              <AppIcon name="alert-triangle" />
              {{ t("ssh.dialog.mismatchWarning") }}
            </p>
            <p class="hint">
              {{ t("ssh.dialog.changePinHint") }}
            </p>
          </fieldset>

          <fieldset v-if="editing" class="ssh-form__group ssh-form__group--danger">
            <legend class="overline">{{ t("ssh.dialog.dangerLegend") }}</legend>
            <p class="hint">
              {{ t("ssh.dialog.dangerHint") }}
            </p>
            <p v-if="confirmingDelete" class="field-error" role="alert">
              <AppIcon name="alert-triangle" />
              {{ t("ssh.dialog.confirmDelete") }}
            </p>
            <div class="cluster">
              <button
                class="btn btn-danger btn-sm"
                type="button"
                :disabled="busy"
                @click="deleteHost"
              >
                <AppIcon name="trash" />{{ labels.deleteHost }}
              </button>
              <button
                v-if="confirmingDelete"
                class="btn btn-ghost btn-sm"
                type="button"
                :disabled="busy"
                @click="confirmingDelete = false"
              >
                {{ labels.cancel }}
              </button>
            </div>
          </fieldset>
        </div>
        <footer class="dialog__foot">
          <button
            class="btn btn-ghost"
            type="button"
            data-dialog-close
            :disabled="busy"
            @click="close"
          >
            {{ labels.cancel }}
          </button>
          <button
            class="btn btn-primary"
            type="submit"
            :disabled="busy"
            :aria-busy="busy ? 'true' : undefined"
          >
            {{ busy ? t("ssh.dialog.saving") : mode === "add" ? labels.addHost : labels.saveHost }}
          </button>
        </footer>
      </form>
    </div>
  </dialog>
</template>
