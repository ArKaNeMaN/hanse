import { afterEach, describe, expect, it } from "vitest";
import { applyUiLocale } from "./i18n/index.js";
import { processPhaseLabel, processPill, replyPill, runtimePill, statusPill } from "./status.js";

afterEach(async () => {
  await applyUiLocale("en", "en");
});

describe("processPill", () => {
  it("labels an OOM error code before the phase/state fallback", () => {
    expect(processPill("error", "failed", "oom_killed", null)).toMatchObject({
      variant: "status",
      dataState: "failed",
      icon: "alert-triangle",
      label: "Out of memory",
    });
    expect(processPill("running", "ready", "oom_killed", null).label).toBe("Out of memory");
  });

  it("labels an old row by its OOM reason even without the code", () => {
    expect(processPill("error", "failed", "runtime_unavailable", "oom_killed").label).toBe(
      "Out of memory",
    );
  });

  it("keeps the existing phase/state fallback for other errors", () => {
    expect(processPill("error", "failed", "runtime_unavailable", null).label).toBe("Failed");
    expect(processPill("running", "ready").label).toBe("Ready");
    expect(processPill("stopped").label).toBe("Stopped");
  });

  it("localizes status, reply, runtime, and phase labels in Russian", async () => {
    await applyUiLocale("ru", "en");
    expect(statusPill("awaiting_approval").label).toBe("Ожидает подтверждения");
    expect(replyPill("pending")?.label).toBe("Ответ в очереди");
    expect(runtimePill("running").label).toBe("Работает");
    expect(processPhaseLabel(null)).toBe("Запуск");
    expect(processPhaseLabel("waiting_ready")).toBe("Ожидание готовности");
    expect(processPill("error", "failed", "oom_killed", null).label).toBe("Недостаточно памяти");
  });
});
