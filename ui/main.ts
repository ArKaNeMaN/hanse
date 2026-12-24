import { VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import { alreadyReloaded, clearReloadGuard, markReloaded } from "./api.js";
import { readBoot } from "./boot.js";
import { installMermaidSandbox } from "./chat/mermaid-sandbox.js";
import { installChrome } from "./composables/useChrome.js";
import { applyUiLocale, i18n } from "./i18n/index.js";
import { router } from "./router.js";
import { useChromeStore } from "./stores/chrome.js";

const FALLBACK_COPY = {
  en: {
    interface: "Interface",
    title: "The new interface did not load.",
    reload: "Reload the page",
    codeLoad: "The page code could not be loaded.",
    bootRead: "The page data could not be read.",
    shellMissing: "The page shell is missing.",
    catalogLoad: "The interface language files could not be loaded.",
  },
  ru: {
    interface: "Интерфейс",
    title: "Новый интерфейс не загрузился.",
    reload: "Обновить страницу",
    codeLoad: "Не удалось загрузить код страницы.",
    bootRead: "Не удалось прочитать данные страницы.",
    shellMissing: "Не найдена оболочка страницы.",
    catalogLoad: "Не удалось загрузить языковые файлы интерфейса.",
  },
} as const;

type FallbackKey = Exclude<keyof (typeof FALLBACK_COPY)["en"], "interface" | "title" | "reload">;

function fallbackLocale(): "en" | "ru" {
  return document.documentElement.lang === "ru" ? "ru" : "en";
}

/**
 * Safe runtime fallback. Every value is written with `textContent`; no boot or error string is
 * ever interpolated as HTML.
 */
function renderFallback(messageKey: FallbackKey): void {
  const main = document.getElementById("main");
  if (main === null) {
    return;
  }
  const copy = FALLBACK_COPY[fallbackLocale()];

  main.replaceChildren();
  const box = document.createElement("div");
  box.className = "ui-fallback ui-fallback--instant";
  box.id = "ui-fallback";

  const overline = document.createElement("p");
  overline.className = "overline";
  overline.textContent = copy.interface;

  const title = document.createElement("h2");
  title.className = "h3";
  title.textContent = copy.title;

  const body = document.createElement("p");
  body.className = "body";
  body.textContent = copy[messageKey];

  const link = document.createElement("a");
  link.className = "btn btn-secondary btn-sm";
  link.href = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  link.textContent = copy.reload;

  box.append(overline, title, body, link);
  main.append(box);
  main.focus({ preventScroll: true });
}

window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  if (!alreadyReloaded()) {
    markReloaded();
    window.location.reload();
    return;
  }
  renderFallback("codeLoad");
});

installMermaidSandbox();

async function start(): Promise<void> {
  const boot = readBoot();
  if (boot === undefined) {
    renderFallback("bootRead");
    return;
  }
  try {
    await applyUiLocale(boot.locale ?? "en", boot.fallbackLocale ?? "en");
  } catch {
    renderFallback("catalogLoad");
    return;
  }
  const main = document.getElementById("main");
  if (main === null) {
    renderFallback("shellMissing");
    return;
  }
  const app = createApp(App, { boot });
  app.use(createPinia());
  app.use(VueQueryPlugin);
  app.use(i18n);
  useChromeStore().initialize(boot);
  installChrome(router);
  app.use(router);
  app.mount(main);
  clearReloadGuard();
}

void start();
