import { describe, expect, it } from "vitest";
import { buildLocalProps } from "../src/http/props/local.js";
import type { ChatCapabilities, ChatTargetDescriptor } from "../src/shared/chat-contract.js";

const CAPABILITIES: ChatCapabilities = {
  "sessions.list": true,
  "sessions.create": true,
  "messages.read": true,
  "messages.send": true,
  "events.stream": true,
  "turn.snapshot": true,
  "turn.abort": true,
  "interactions.questions": true,
  "interactions.permissions": true,
};

function target(id: string, overrides: Partial<ChatTargetDescriptor> = {}): ChatTargetDescriptor {
  return {
    id,
    kind: "local",
    harness: { id: "opencode", version: "1.19.3" },
    label: id,
    machine: "laptop",
    contractVersion: 1,
    capabilities: CAPABILITIES,
    online: true,
    ...overrides,
  };
}

describe("buildLocalProps", () => {
  it("prefers the first online target when no target is requested", () => {
    const offline = target("lt_a", { label: "alpha", machine: "a-laptop", online: false });
    const online = target("lt_b", { label: "beta", machine: "z-desktop", online: true });
    const props = buildLocalProps({ targets: [offline, online] });
    expect(props?.target?.id).toBe("lt_b");
    expect(props?.local).toBe(true);
    expect(props?.title).toBe("Local chat · beta");
    expect(props?.breadcrumb).toEqual([{ label: "Local", href: "/local" }, { label: "beta" }]);
    expect(props?.targetOptions.map((group) => group.machine)).toEqual(["a-laptop", "z-desktop"]);
    expect(
      props?.targetOptions.find((group) => group.machine === "z-desktop")?.targets[0],
    ).toMatchObject({
      id: "lt_b",
      value: "lt_b",
      selected: true,
      online: true,
    });
  });

  it("returns an empty target state and 404s only an unknown explicit target", () => {
    expect(buildLocalProps({ targets: [] })).toMatchObject({
      local: true,
      target: null,
      targets: [],
      targetOptions: [],
      title: "Local chat",
      breadcrumb: [{ label: "Local" }],
    });
    expect(buildLocalProps({ targets: [target("lt_a")], targetId: "lt_missing" })).toBeUndefined();
  });

  it("uses safe empty app fields and local default topbar", () => {
    const props = buildLocalProps({ targets: [target("lt_a", { label: "alpha" })] });
    expect(props?.app).toMatchObject({ id: "", projectId: "", appKey: "" });
    expect(props?.links).toEqual({
      app: "",
      ide: "",
      settings: "",
      skills: "",
      terminal: "",
      handoffs: "",
    });
    expect(props?.runtime).toMatchObject({ state: "stopped", runtimeUrl: "" });
    expect(props?.topbar).toMatchObject({ ideHref: "", contextToggle: false });
    expect(props?.targetOptions[0]?.targets[0]?.harness).toEqual({
      id: "opencode",
      version: "1.19.3",
    });
  });
});
