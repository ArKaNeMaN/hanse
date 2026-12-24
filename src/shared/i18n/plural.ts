import type { UiLocale } from "./locale.js";

const RU_ORDER = ["one", "few", "many", "other"] as const;
const RU_RULES = new Intl.PluralRules("ru");

export function pluralIndex(locale: UiLocale, choice: number, choicesLength: number): number {
  if (choicesLength <= 1) {
    return 0;
  }
  const value = Number.isFinite(choice) ? Math.abs(choice) : 0;
  let index: number;
  if (locale === "ru") {
    const category = RU_RULES.select(value) as (typeof RU_ORDER)[number];
    index = RU_ORDER.indexOf(category);
    if (index < 0) {
      index = 3;
    }
  } else {
    index = value === 1 ? 0 : 1;
  }
  return Math.min(index, choicesLength - 1);
}

export const VUE_PLURAL_RULES = {
  ru: (choice: number, choicesLength: number): number => pluralIndex("ru", choice, choicesLength),
} as const;
