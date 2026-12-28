import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_UI_LOCALE } from "../src/shared/i18n/locale.js";
import {
  eventLabel,
  formatActivityClock,
  formatActivityDuration,
  isTerminalEvent,
  launchDurationMs,
  projectActivity,
} from "./activity.js";
import { applyUiLocale } from "./i18n/index.js";
import type { ProcessEvent, ProcessSnapshot } from "./process/types.js";

const T0 = "2026-12-20T10:00:00.000Z";
const at = (seconds: number): string => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function event(
  id: number,
  attemptId: string,
  seq: number,
  state: ProcessEvent["state"],
  phase: ProcessEvent["phase"],
  overrides: Partial<ProcessEvent> = {},
): ProcessEvent {
  return {
    id,
    attemptId,
    seq,
    state,
    phase,
    source: "runtime",
    reason: null,
    errorCode: null,
    message: null,
    createdAt: at(seq),
    ...overrides,
  };
}

function launch(id: number, attemptId = "a1", seq = 1): ProcessEvent {
  return event(id, attemptId, seq, "starting", "requested", {
    source: "operator",
    reason: "start",
  });
}

function ready(id: number, attemptId = "a1", seq = 2, seconds = 8): ProcessEvent {
  return event(id, attemptId, seq, "running", "ready", {
    createdAt: at(seconds),
    reason: "start",
  });
}

function live(overrides: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
  return {
    state: "running",
    phase: "ready",
    attemptId: "a1",
    startedAt: T0,
    updatedAt: at(30),
    error: null,
    lastEventId: 5,
    ...overrides,
  };
}

describe("activity projection", () => {
  afterEach(async () => {
    await applyUiLocale(DEFAULT_UI_LOCALE, DEFAULT_UI_LOCALE);
  });

  it("labels restart requests as restart rather than launch", async () => {
    const restartRequest = event(1, "a1", 1, "starting", "requested", {
      source: "operator",
      reason: "restart",
    });
    expect(eventLabel(launch(2, "a1", 1))).toBe("Launch requested");
    expect(eventLabel(restartRequest)).toBe("Restart requested");
    await applyUiLocale("ru", "en");
    expect(eventLabel(launch(3, "a1", 1))).toBe("Запрошен запуск");
    expect(eventLabel(restartRequest)).toBe("Запрошен перезапуск");
  });

  it("groups attempts by append id, orders events newest first, and pins launch bottom", () => {
    const events = [
      event(5, "a2", 2, "running", "ready", { createdAt: at(200), reason: "restart" }),
      launch(4, "a2", 1),
      event(3, "a1", 4, "stopped", "stopped", { source: "operator", reason: "operator_stop" }),
      event(2, "a1", 3, "starting", "creating"),
      ready(1, "a1", 2),
      launch(0, "a1", 1),
    ];
    const projection = projectActivity(events, null, { nowMs: Date.parse(at(300)) });
    expect(projection.attempts.map((attempt) => attempt.id)).toEqual(["a2", "a1"]);
    const first = projection.attempts[1];
    expect(first?.launch?.id).toBe(0);
    expect(first?.events.map((item) => item.id)).toEqual([1]);
    expect(first?.setup.map((item) => item.id)).toEqual([2]);
    expect(first?.terminal?.id).toBe(3);
    expect(first?.outcome?.label).toBe("Stopped");
    expect(first?.durationMs).toBe(3000);
    expect(first?.events.some((item) => item.id === 3)).toBe(false);
  });

  it("omits launch for reconnect groups and synthetic OOM-while-running groups", () => {
    const reconnect = projectActivity(
      [
        event(2, "reconnect", 2, "running", "ready", { reason: "reconnect", createdAt: at(10) }),
        event(1, "reconnect", 1, "starting", "waiting_ready", { reason: "reconnect" }),
      ],
      null,
    );
    expect(reconnect.attempts[0]?.launch).toBeNull();
    expect(reconnect.attempts[0]?.setup.map((item) => item.id)).toEqual([1]);
    expect(reconnect.attempts[0]?.outcome?.label).toBe("Ready");

    const oom = projectActivity(
      [
        event(9, "oom:2026-12-20T10:00:00.000Z", 1, "running", "ready", {
          reason: "oom_killed",
          errorCode: "oom_killed",
          message:
            "A process in the container exceeded the memory limit; the container is still running.",
          createdAt: at(1),
        }),
      ],
      null,
    );
    const group = oom.attempts[0];
    expect(group?.launch).toBeNull();
    expect(group?.events).toHaveLength(1);
    expect(group?.events[0]?.errorCode).toBe("oom_killed");
    expect(group?.outcome?.label).not.toBe("Out of memory");
    expect(group?.isLive).toBe(false);
  });

  it("marks only the matching live attempt as a special live state", () => {
    const events = [launch(2, "a1", 1), ready(3, "a1", 2)];
    const running = projectActivity(events, live(), { nowMs: Date.parse(at(60)) });
    expect(running.attempts[0]).toMatchObject({
      isLive: true,
      liveKind: "running",
      outcome: null,
      durationMs: 60_000,
    });

    const starting = projectActivity(events, live({ state: "starting", phase: "creating" }));
    expect(starting.attempts[0]?.liveKind).toBe("starting");
    const stopping = projectActivity(events, live({ state: "starting", phase: "stopping" }));
    expect(stopping.attempts[0]?.liveKind).toBe("stopping");

    const unmatched = projectActivity(events, live({ attemptId: "other" }));
    expect(unmatched.attempts[0]?.isLive).toBe(false);
    expect(unmatched.attempts[0]?.outcome?.label).toBe("Ready");
  });

  it("treats state error as terminal even without a phase and uses the newest terminal row", () => {
    const failed = event(3, "a1", 3, "error", null, {
      errorCode: "runtime_unavailable",
      message: "failed",
    });
    expect(isTerminalEvent(failed)).toBe(true);
    const events = [
      failed,
      event(2, "a1", 2, "running", "ready"),
      event(1, "a1", 1, "starting", "waiting_ready"),
    ];
    const attempt = projectActivity(events, null).attempts[0];
    expect(attempt?.outcome?.label).toBe("Failed");
    expect(attempt?.errorMessage).toBe("failed");
  });

  it("maps OOM and interrupted outcomes and computes launch-to-ready latency", () => {
    const oom = projectActivity(
      [
        event(3, "a1", 3, "error", "failed", {
          reason: "oom_killed",
          errorCode: "oom_killed",
          message: "killed",
        }),
        ready(2, "a1", 2, 9),
        launch(1, "a1", 1),
      ],
      null,
    ).attempts[0];
    expect(oom?.outcome?.label).toBe("Out of memory");
    expect(oom?.errorMessage).toBe("killed");
    expect(oom === undefined ? null : launchDurationMs(oom)).toBe(8000);

    const interrupted = projectActivity(
      [
        event(2, "a1", 2, "error", "interrupted", {
          reason: "stale_start",
          errorCode: "interrupted",
        }),
        event(1, "a1", 1, "starting", "waiting_ready"),
      ],
      null,
    ).attempts[0];
    expect(interrupted?.outcome?.label).toBe("Interrupted");
    expect(interrupted?.launch).toBeNull();
    expect(interrupted === undefined ? null : launchDurationMs(interrupted)).toBeNull();
  });

  it("handles empty input and formats locale-aware time/duration", () => {
    expect(projectActivity([], null).attempts).toEqual([]);
    expect(formatActivityClock(T0, true)).toMatch(/10:00:00/);
    expect(formatActivityDuration(8_000)).toContain("8");
    expect(formatActivityDuration(65_000)).toContain("1m");
  });
});
