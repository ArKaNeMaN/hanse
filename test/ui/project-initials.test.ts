import { afterEach, describe, expect, it, vi } from "vitest";
import { projectInitials } from "../../ui/project-initials.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("projectInitials", () => {
  it("handles documented examples", () => {
    expect(projectInitials("skills-hub")).toBe("SH");
    expect(projectInitials("ExtendedStats")).toBe("ES");
    expect(projectInitials("HTTPServer")).toBe("HS");
    expect(projectInitials("my app")).toBe("MA");
    expect(projectInitials("hanse")).toBe("HA");
    expect(projectInitials("x")).toBe("X");
  });

  it("splits on whitespace and common separators", () => {
    expect(projectInitials("  my   app  ")).toBe("MA");
    expect(projectInitials("alpha_beta")).toBe("AB");
    expect(projectInitials("alpha.beta.gamma")).toBe("AG");
    expect(projectInitials("skills/hub")).toBe("SH");
  });

  it("splits camel-case and acronym boundaries", () => {
    expect(projectInitials("camelCase")).toBe("CC");
    expect(projectInitials("app2Go")).toBe("AG");
    expect(projectInitials("v2Beta")).toBe("VB");
    expect(projectInitials("AWSCloud")).toBe("AC");
    expect(projectInitials("XMLHttpRequest")).toBe("XR");
  });

  it("uses the first two graphemes of a single token", () => {
    expect(projectInitials("hanse")).toBe("HA");
    expect(projectInitials("a")).toBe("A");
    expect(projectInitials("123")).toBe("12");
    expect(projectInitials("éclair")).toBe("ÉC");
  });

  it("clamps uppercase expansion to two graphemes", () => {
    expect(projectInitials("ß")).toBe("SS");
    expect(projectInitials("ßeta")).toBe("SS");
    expect(projectInitials("ß b")).toBe("SS");
    expect(projectInitials("ﬃx")).toBe("FF");
  });

  it("keeps combining marks with their base grapheme", () => {
    expect(projectInitials("e\u0301clair")).toBe("E\u0301C");
    expect(projectInitials("e\u0301tude h\u0301ome")).toBe("E\u0301H\u0301");
    expect(
      Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
          projectInitials("e\u0301clair"),
        ),
      ),
    ).toHaveLength(2);
  });

  it("uses the fallback grapheme grouping when Intl.Segmenter is unavailable", () => {
    vi.stubGlobal("Intl", undefined);
    expect(projectInitials("e\u0301clair")).toBe("E\u0301C");
    expect(projectInitials("\u{10400}beta")).toBe("\u{10400}B");
  });

  it("keeps surrogate-pair letters intact", () => {
    expect(projectInitials("\u{10400}beta")).toBe("\u{10400}B");
  });

  it("returns ? when there are no letter or number tokens", () => {
    expect(projectInitials("")).toBe("?");
    expect(projectInitials("   ")).toBe("?");
    expect(projectInitials("---")).toBe("?");
    expect(projectInitials("!@#$%")).toBe("?");
  });
});
