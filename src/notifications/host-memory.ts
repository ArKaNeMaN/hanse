import type { SettingsService } from "../settings/index.js";
import type { SqliteDatabase } from "../store/index.js";
import { insertNotificationGroup, type NotificationChunkInput } from "../store/notifications.js";
import { formatTelegramMessage, type TelegramLink } from "./telegram/format.js";

const MIB = 1024 * 1024;

export interface HostMemoryAlertTransition {
  from: "ok" | "warning" | "critical" | null;
  to: "ok" | "warning" | "critical";
  availableBytes: number;
  totalBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
  warnThresholdBytes: number;
  reclaimThresholdBytes: number;
  sampledAt: string;
}

function formatBytes(bytes: number): string {
  const mib = bytes / MIB;
  if (mib >= 1024) return `${(mib / 1024).toFixed(1)} GiB`;
  return `${Math.round(mib)} MiB`;
}

function alertBody(transition: HostMemoryAlertTransition): string {
  const available = formatBytes(transition.availableBytes);
  const total = formatBytes(transition.totalBytes);
  if (transition.to === "ok") {
    return [
      "**Host memory recovered**",
      `Available: ${available} of ${total}`,
      `Sampled: ${transition.sampledAt}`,
    ].join("\n");
  }
  const critical = transition.to === "critical";
  const threshold = formatBytes(
    critical ? transition.reclaimThresholdBytes : transition.warnThresholdBytes,
  );
  return [
    `**Host memory ${critical ? "critical" : "low"}**`,
    `Available: ${available} of ${total}`,
    `${critical ? "Critical" : "Warning"} threshold: ${threshold}`,
    `Sampled: ${transition.sampledAt}`,
  ].join("\n");
}

function overviewLink(publicBaseUrl: string | null | undefined): TelegramLink | undefined {
  const base = publicBaseUrl?.trim().replace(/\/+$/, "") ?? "";
  if (base.length === 0) return undefined;
  try {
    return { text: "Open overview", url: `${new URL(base).toString().replace(/\/+$/, "")}/` };
  } catch {
    return undefined;
  }
}

/**
 * Enqueue one durable Telegram notification for a host-memory level transition.
 *
 * Returns `false` without writing when global notifications are disabled or offline; the caller's
 * event/meta transaction still completes. The sender re-checks settings before delivery.
 */
export function enqueueHostMemoryAlert(input: {
  db: SqliteDatabase;
  settings: Pick<SettingsService, "resolve">;
  transition: HostMemoryAlertTransition;
  now?: string;
}): boolean {
  const resolved = input.settings.resolve({});
  const notifications = resolved.effective.notifications;
  if (notifications.telegram.enabled.value !== true) return false;
  if ((notifications.mode.value ?? "all") === "off") return false;

  const transition = input.transition;
  const now = input.now ?? transition.sampledAt;
  const link = overviewLink(notifications.publicBaseUrl.value);
  const formatted = formatTelegramMessage({
    kind: "host_memory",
    projectName: "Hanse",
    message: alertBody(transition),
    publicBaseUrl: notifications.publicBaseUrl.value,
    ...(link === undefined ? {} : { link }),
  });
  const chunks: NotificationChunkInput[] = formatted.chunks.map((chunk, index) => {
    const last = index === formatted.chunks.length - 1;
    const payload = {
      text: chunk.text,
      ...(last && formatted.link !== undefined ? { link: formatted.link } : {}),
    };
    return {
      chunkIndex: index,
      dedupeKey: `host-memory:${transition.from ?? "unknown"}:${transition.to}:${transition.sampledAt}:${index}`,
      kind: "host_memory",
      format: chunk.format,
      scope: "global",
      projectId: null,
      appKey: null,
      appId: null,
      sessionId: null,
      payloadJson: JSON.stringify(payload),
      nextAttemptAt: now,
    };
  });
  insertNotificationGroup(input.db, { chunks, createdAt: now });
  return true;
}
