import { describe, expect, it } from "vitest";
import { staticErrorDocument } from "../src/http/static-error.js";
import { documentPage, spaShell } from "../src/http/ui.js";

const ru = {
  locale: "ru" as const,
  fallbackLocale: "en" as const,
  fontInterface: "system-ui" as const,
  fontCode: "fira-code" as const,
  codeLigatures: true,
};

describe("server document localization", () => {
  it("renders locale and font preference attributes on the root element", () => {
    const html = documentPage({
      title: "Hanse",
      body: '<main id="main"></main>',
      preferences: ru,
    });
    expect(html).toContain('<html lang="ru" dir="ltr"');
    expect(html).toContain('data-ui-font="system-ui"');
    expect(html).toContain('data-code-font="fira-code"');
    expect(html).toContain('data-code-ligatures="on"');
  });

  it("localizes the SPA shell fallback and accessibility shell", () => {
    const html = spaShell({ preferences: ru });
    expect(html).toContain('lang="ru"');
    expect(html).toContain("Новый интерфейс не загрузился.");
    expect(html).toContain("Перейти к содержимому");
  });

  it("localizes standalone error pages with lang/dir", () => {
    const html = staticErrorDocument({
      status: 404,
      title: "Страница не найдена",
      message: "Здесь ничего нет.",
      locale: "ru",
    });
    expect(html).toContain('<html lang="ru" dir="ltr">');
    expect(html).toContain("Страница не найдена");
  });
});
