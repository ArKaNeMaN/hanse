type GraphemeKind = "upper" | "lower" | "letter" | "digit" | "other";

function graphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }
  return text.match(/\P{M}\p{M}*/gu) ?? [];
}

function graphemeKind(grapheme: string): GraphemeKind {
  const base = grapheme.match(/^[^\p{M}]/u)?.[0];
  if (base === undefined) return "other";
  if (/^\p{N}$/u.test(base)) return "digit";
  if (/^\p{Lu}$/u.test(base)) return "upper";
  if (/^\p{Ll}$/u.test(base)) return "lower";
  if (/^\p{L}$/u.test(base)) return "letter";
  return "other";
}

function tokenize(name: string): string[] {
  const units = graphemes(name.trim());
  const tokens: string[] = [];
  let current = "";
  let previous: GraphemeKind = "other";

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index] ?? "";
    const kind = graphemeKind(unit);

    if (kind === "other") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      previous = "other";
      continue;
    }

    const nextKind =
      index + 1 < units.length ? graphemeKind(units[index + 1] ?? "") : ("other" as GraphemeKind);
    const lowerToUpper = kind === "upper" && (previous === "lower" || previous === "digit");
    const acronymToWord = kind === "upper" && previous === "upper" && nextKind === "lower";

    if (current.length > 0 && (lowerToUpper || acronymToWord)) {
      tokens.push(current);
      current = unit;
    } else {
      current += unit;
    }
    previous = kind;
  }

  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function projectInitials(name: string): string {
  const tokens = tokenize(name);
  if (tokens.length === 0) return "?";

  let parts: string[];
  if (tokens.length >= 2) {
    const first = graphemes(tokens[0] ?? "")[0] ?? "";
    const last = graphemes(tokens[tokens.length - 1] ?? "")[0] ?? "";
    parts = [first, last];
  } else {
    parts = graphemes(tokens[0] ?? "").slice(0, 2);
  }

  const expanded = parts.map((part) => part.toUpperCase()).join("");
  const clamped = graphemes(expanded).slice(0, 2).join("");
  return clamped.length > 0 ? clamped : "?";
}
