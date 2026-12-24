#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseSfc } from "@vue/compiler-sfc";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localesRoot = path.join(root, "src/shared/i18n/locales");
const locales = ["en", "ru"];
const allowlistPath = path.join(root, "scripts/i18n-allowlist.json");

let failed = false;
function fail(message) {
  process.stderr.write(`check:i18n: ${message}\n`);
  failed = true;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`invalid JSON ${path.relative(root, file)}: ${message(error)}`);
    return {};
  }
}

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

function placeholders(value) {
  return [...new Set([...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]))].sort();
}

function sameList(a, b) {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

function checkString(slice, locale, key, value, reference) {
  const where = `${slice}:${key} (${locale})`;
  if (typeof value !== "string") {
    fail(`${where}: expected string`);
    return;
  }
  if (value.trim().length === 0) {
    fail(`${where}: empty message`);
  }
  if (value.includes("<")) {
    fail(`${where}: HTML is not allowed in messages`);
  }
  const isPlural = value.includes("|");
  const referenceIsPlural = typeof reference === "string" && reference.includes("|");
  if (isPlural) {
    const forms = value.split("|").map((part) => part.trim());
    if (forms.some((form) => form.length === 0)) {
      fail(`${where}: empty plural form`);
    }
    if (locale === "ru" && forms.length !== 4) {
      fail(`${where}: Russian plural message must have 4 forms (one|few|many|other)`);
    }
    if (locale === "en" && forms.length < 2) {
      fail(`${where}: English plural message must have at least 2 forms`);
    }
    const firstForm = placeholders(forms[0] ?? "");
    for (const form of forms.slice(1)) {
      if (!sameList(placeholders(form), firstForm)) {
        fail(`${where}: plural forms must use the same placeholders`);
        break;
      }
    }
  }
  if (reference !== undefined && isPlural !== referenceIsPlural) {
    fail(`${where}: plural forms must match en`);
  }
  if (reference !== undefined && !sameList(placeholders(value), placeholders(reference))) {
    fail(
      `${where}: placeholders differ from en (${placeholders(value).join(",")} vs ${placeholders(reference).join(",")})`,
    );
  }
}

function checkObject(slice, locale, key, value, reference) {
  if (typeof value === "string") {
    checkString(slice, locale, key, value, typeof reference === "string" ? reference : undefined);
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${slice}:${key} (${locale}): expected string or object`);
    return;
  }
  const referenceObject =
    typeof reference === "object" && reference !== null && !Array.isArray(reference)
      ? reference
      : undefined;
  const keys = Object.keys(value).sort();
  if (referenceObject !== undefined) {
    const expected = Object.keys(referenceObject).sort();
    const missing = expected.filter((entry) => !keys.includes(entry));
    const extra = keys.filter((entry) => !expected.includes(entry));
    if (missing.length > 0) {
      fail(`${slice}:${key} (${locale}): missing keys ${missing.join(", ")}`);
    }
    if (extra.length > 0) {
      fail(`${slice}:${key} (${locale}): extra keys ${extra.join(", ")}`);
    }
  }
  for (const child of keys) {
    checkObject(
      slice,
      locale,
      key.length === 0 ? child : `${key}.${child}`,
      value[child],
      referenceObject?.[child],
    );
  }
}

for (const locale of locales) {
  const dir = path.join(localesRoot, locale);
  if (!existsSync(dir)) {
    fail(`missing locale directory ${path.relative(root, dir)}`);
  }
}

const enDir = path.join(localesRoot, "en");
const slices = existsSync(enDir)
  ? readdirSync(enDir)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -".json".length))
      .sort()
  : [];

for (const slice of slices) {
  const en = readJson(path.join(localesRoot, "en", `${slice}.json`));
  const ruFile = path.join(localesRoot, "ru", `${slice}.json`);
  const ru = existsSync(ruFile) ? readJson(ruFile) : {};
  checkObject(slice, "en", "", en, undefined);
  checkObject(slice, "ru", "", ru, en);
}

function rawTextInTemplate(node, offenders) {
  if (node === null || typeof node !== "object") {
    return;
  }
  if (node.type === 2) {
    const value = String(node.content ?? "");
    if (/[A-Za-z]/.test(value) && !allowLiterals.has(value.trim())) {
      offenders.push(`text "${value.trim().slice(0, 60)}"`);
    }
  }
  if (node.type === 1) {
    for (const prop of node.props ?? []) {
      if (prop.type === 6 && prop.value !== undefined) {
        const name = prop.name;
        if (["aria-label", "title", "placeholder", "alt"].includes(name)) {
          const value = String(prop.value.content ?? "");
          if (/[A-Za-z]/.test(value) && !allowLiterals.has(value)) {
            offenders.push(`${name}="${value.slice(0, 60)}"`);
          }
        }
      }
    }
  }
  for (const child of node.children ?? []) {
    rawTextInTemplate(child, offenders);
  }
}

const allowlist = existsSync(allowlistPath) ? readJson(allowlistPath) : {};
const allowFiles = new Set(Array.isArray(allowlist.files) ? allowlist.files : []);
const allowLiterals = new Set(Array.isArray(allowlist.literals) ? allowlist.literals : []);

function walk(directory, out = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const resolved = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      walk(resolved, out);
    } else if (entry.isFile() && entry.name.endsWith(".vue")) {
      out.push(resolved);
    }
  }
  return out;
}

for (const file of walk(path.join(root, "ui"))) {
  const relative = path.relative(root, file).split(path.sep).join("/");
  if (allowFiles.has(relative)) {
    continue;
  }
  const source = readFileSync(file, "utf8");
  const parsed = parseSfc(source, { filename: relative });
  const template = parsed.descriptor.template;
  if (template?.ast === null || template?.ast === undefined) {
    continue;
  }
  const offenders = [];
  rawTextInTemplate(template.ast, offenders);
  if (offenders.length > 0) {
    fail(`${relative}: raw UI text (${offenders.slice(0, 4).join("; ")})`);
  }
}

if (failed) {
  process.exit(1);
}
process.stdout.write(
  `check:i18n ok (${slices.length} slices, ${allowFiles.size} allowlisted files, ${allowLiterals.size} non-UI literals)\n`,
);
