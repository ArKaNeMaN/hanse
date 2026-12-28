import { currentUiLocale, translate } from "./i18n/index.js";
import type {
  ProcessEvent,
  ProcessPhase,
  ProcessSnapshot,
  ProcessSource,
} from "./process/types.js";

export interface ActivityOutcome {
  readonly state: "failed" | "cancelled" | "queued";
  readonly icon: string;
  readonly label: string;
}

export interface ActivityAttempt {
  readonly id: string;
  readonly source: ProcessSource;
  readonly startAt: string;
  readonly endAt: string;
  readonly durationMs: number;
  readonly latestEventId: number;
  readonly isLive: boolean;
  readonly liveKind: "running" | "starting" | "stopping" | null;
  readonly outcome: ActivityOutcome | null;
  readonly errorMessage: string | null;
  readonly launch: ProcessEvent | null;
  readonly setup: readonly ProcessEvent[];
  readonly events: readonly ProcessEvent[];
  readonly terminal: ProcessEvent | null;
}

export interface ActivityProjection {
  readonly attempts: readonly ActivityAttempt[];
}

export interface ActivityProjectionOptions {
  readonly nowMs?: number;
}

const TERMINAL_PHASES: ReadonlySet<ProcessPhase> = new Set(["stopped", "failed", "interrupted"]);
const SETUP_PHASES: ReadonlySet<ProcessPhase> = new Set([
  "requested",
  "preparing",
  "creating",
  "waiting_ready",
]);

export function isTerminalEvent(event: ProcessEvent): boolean {
  return (
    event.state === "stopped" ||
    event.state === "error" ||
    (event.phase !== null && TERMINAL_PHASES.has(event.phase))
  );
}

function isSetupEvent(event: ProcessEvent): boolean {
  return !isTerminalEvent(event) && event.phase !== null && SETUP_PHASES.has(event.phase);
}

function isLaunchEvent(event: ProcessEvent): boolean {
  return event.phase === "requested";
}

function eventOrder(left: ProcessEvent, right: ProcessEvent): number {
  return (
    right.seq - left.seq || right.id - left.id || right.createdAt.localeCompare(left.createdAt)
  );
}

function timestamp(value: string | null | undefined): number {
  if (value === null || value === undefined || value.length === 0) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sourceLabel(source: ProcessSource): string {
  return translate(`app.activity.sources.${source}`);
}

const REASON_KEYS: Readonly<Record<string, string>> = {
  start: "app.activity.reasons.start",
  restart: "app.activity.reasons.restart",
  reconnect: "app.activity.reasons.reconnect",
  lazy_start: "app.activity.reasons.lazyStart",
  readiness_recovered: "app.activity.reasons.readinessRecovered",
  external_restart: "app.activity.reasons.externalRestart",
  out_of_band_stop: "app.activity.reasons.outOfBandStop",
  stale_start: "app.activity.reasons.staleStart",
  crashed: "app.activity.reasons.crashed",
  oom_killed: "app.activity.reasons.oomKilled",
  operator_stop: "app.activity.reasons.operatorStop",
  auto_stop: "app.activity.reasons.autoStop",
  memory_pressure: "app.activity.reasons.memoryPressure",
  auto_update: "app.activity.reasons.autoUpdate",
  image_rollback: "app.activity.reasons.imageRollback",
  delete: "app.activity.reasons.delete",
  status_probe: "app.activity.reasons.statusProbe",
  runtime_starting: "app.activity.reasons.runtimeStarting",
  runtime_running: "app.activity.reasons.runtimeRunning",
  runtime_stopped: "app.activity.reasons.runtimeStopped",
  runtime_error: "app.activity.reasons.runtimeError",
  readiness_timeout: "app.activity.reasons.readinessTimeout",
  skills_materialize_failed: "app.activity.reasons.skillsMaterializeFailed",
  token_reconcile_failed: "app.activity.reasons.tokenReconcileFailed",
};

export function reasonLabel(reason: string | null): string | null {
  if (reason === null || reason.length === 0) return null;
  const key = REASON_KEYS[reason];
  return key === undefined ? null : translate(key);
}

export function eventLabel(event: ProcessEvent): string {
  if (event.errorCode === "oom_killed" || event.reason === "oom_killed") {
    return translate("app.activity.events.outOfMemory");
  }
  if (event.phase !== null) {
    if (event.phase === "requested") {
      return event.reason === "restart"
        ? translate("app.activity.events.restartRequested")
        : translate("app.activity.events.launchRequested");
    }
    if (event.phase === "preparing") return translate("common.status.preparing");
    if (event.phase === "creating") return translate("common.status.creating");
    if (event.phase === "waiting_ready") return translate("common.status.waitingReady");
    if (event.phase === "ready") return translate("common.status.ready");
    if (event.phase === "stopping") return translate("common.status.stopping");
    if (event.phase === "stopped") return translate("common.status.stopped");
    if (event.phase === "failed") return translate("common.status.failed");
    if (event.phase === "interrupted") return translate("common.status.interrupted");
  }
  if (event.state === "error") return translate("common.status.error");
  if (event.state === "stopped") return translate("common.status.stopped");
  if (event.state === "starting") return translate("common.status.starting");
  if (event.state === "running") return translate("common.status.running");
  return translate("app.activity.events.activity");
}

function outcomeFromTerminal(terminal: ProcessEvent): ActivityOutcome {
  if (terminal.errorCode === "oom_killed" || terminal.reason === "oom_killed") {
    return {
      state: "failed",
      icon: "alert-triangle",
      label: translate("common.status.outOfMemory"),
    };
  }
  if (
    terminal.phase === "interrupted" ||
    terminal.errorCode === "interrupted" ||
    terminal.reason === "stale_start"
  ) {
    return {
      state: "failed",
      icon: "alert-triangle",
      label: translate("common.status.interrupted"),
    };
  }
  if (terminal.state === "error" || terminal.phase === "failed") {
    return { state: "failed", icon: "alert-triangle", label: translate("common.status.failed") };
  }
  return { state: "queued", icon: "clock", label: translate("common.status.stopped") };
}

function fallbackOutcome(
  events: readonly ProcessEvent[],
  terminal: ProcessEvent | null,
): ActivityOutcome | null {
  if (terminal !== null) return outcomeFromTerminal(terminal);
  const latest = events[0];
  if (latest === undefined) return null;
  if (latest.state === "running" && (latest.phase === "ready" || latest.phase === null)) {
    return { state: "queued", icon: "activity", label: translate("common.status.ready") };
  }
  if (latest.state === "starting") {
    return { state: "queued", icon: "loader", label: processPhaseLabel(latest.phase) };
  }
  return null;
}

function processPhaseLabel(phase: ProcessPhase | null): string {
  if (phase === null) return translate("common.status.starting");
  if (phase === "requested") return translate("common.status.requested");
  if (phase === "preparing") return translate("common.status.preparing");
  if (phase === "creating") return translate("common.status.creating");
  if (phase === "waiting_ready") return translate("common.status.waitingReady");
  if (phase === "ready") return translate("common.status.ready");
  if (phase === "stopping") return translate("common.status.stopping");
  if (phase === "stopped") return translate("common.status.stopped");
  if (phase === "failed") return translate("common.status.failed");
  return translate("common.status.interrupted");
}

function liveKindFor(
  live: ProcessSnapshot | null | undefined,
  id: string,
): ActivityAttempt["liveKind"] {
  if (live === null || live === undefined || live.attemptId !== id) return null;
  if (live.state === "running") return "running";
  if (live.state === "starting") return live.phase === "stopping" ? "stopping" : "starting";
  return null;
}

function buildAttempt(
  id: string,
  rawEvents: readonly ProcessEvent[],
  live: ProcessSnapshot | null | undefined,
  nowMs: number,
): ActivityAttempt {
  const events = [...rawEvents].sort(eventOrder);
  const latest = events[0];
  const terminal = events.find(isTerminalEvent) ?? null;
  const launch = events.find(isLaunchEvent) ?? null;
  const setup = events.filter(
    (event) => !isTerminalEvent(event) && !isLaunchEvent(event) && isSetupEvent(event),
  );
  const timeline = events.filter(
    (event) => !isTerminalEvent(event) && !isLaunchEvent(event) && !isSetupEvent(event),
  );
  const liveKind = terminal === null ? liveKindFor(live, id) : null;
  const isLive = liveKind !== null;
  const source = launch?.source ?? latest?.source ?? "operator";
  const earliest = events[events.length - 1];
  const liveStartedAt =
    isLive && live?.startedAt !== null && live?.startedAt !== undefined ? live.startedAt : null;
  const startAt = liveStartedAt ?? launch?.createdAt ?? earliest?.createdAt ?? "";
  const liveEndAt = new Date(nowMs).toISOString();
  const endAt = terminal?.createdAt ?? (isLive ? liveEndAt : (latest?.createdAt ?? startAt));
  const startMs = timestamp(startAt);
  const endMs = timestamp(endAt);
  const durationMs = startMs > 0 && endMs >= startMs ? endMs - startMs : 0;
  const errorMessage =
    terminal?.message ??
    latest?.message ??
    events.find((event) => event.errorCode !== null && event.message !== null)?.message ??
    null;
  const outcome = isLive ? null : fallbackOutcome(events, terminal);
  return {
    id,
    source,
    startAt,
    endAt,
    durationMs,
    latestEventId: latest?.id ?? 0,
    isLive,
    liveKind,
    outcome,
    errorMessage,
    launch,
    setup,
    events: timeline,
    terminal,
  };
}

export function projectActivity(
  events: readonly ProcessEvent[],
  live: ProcessSnapshot | null | undefined,
  options: ActivityProjectionOptions = {},
): ActivityProjection {
  const nowMs = options.nowMs ?? Date.now();
  const groups = new Map<string, ProcessEvent[]>();
  for (const event of events) {
    const list = groups.get(event.attemptId);
    if (list === undefined) groups.set(event.attemptId, [event]);
    else list.push(event);
  }
  const attempts = [...groups.entries()]
    .map(([id, group]) => buildAttempt(id, group, live, nowMs))
    .sort(
      (left, right) => right.latestEventId - left.latestEventId || right.id.localeCompare(left.id),
    );
  return { attempts };
}

export function formatActivityClock(iso: string, seconds = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return translate("app.activity.time.unknown");
  }
  return new Intl.DateTimeFormat(currentUiLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    hour12: false,
    hourCycle: "h23",
  }).format(date);
}

export function formatActivityDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return translate("app.activity.time.unknown");
  return new Intl.DateTimeFormat(currentUiLocale(), {
    day: "2-digit",
    month: "short",
  }).format(date);
}

export function formatActivityDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const locale = currentUiLocale();
  if (hours > 0) {
    return translate("app.process.elapsed.hoursMinutes", {
      hours: new Intl.NumberFormat(locale).format(hours),
      minutes: new Intl.NumberFormat(locale).format(minutes),
    });
  }
  if (minutes > 0) {
    return translate("app.process.elapsed.minutesSeconds", {
      minutes: new Intl.NumberFormat(locale).format(minutes),
      seconds: new Intl.NumberFormat(locale, {
        minimumIntegerDigits: 2,
        useGrouping: false,
      }).format(seconds),
    });
  }
  return translate("app.process.elapsed.seconds", {
    seconds: new Intl.NumberFormat(locale).format(seconds),
  });
}

export function launchDurationMs(attempt: ActivityAttempt): number | null {
  if (attempt.launch === null) return null;
  const ready = attempt.events.find(
    (event) => event.phase === "ready" && event.reason !== "oom_killed",
  );
  if (ready === undefined) return null;
  const delay = timestamp(ready.createdAt) - timestamp(attempt.launch.createdAt);
  return delay >= 0 ? delay : null;
}
