import { describe, expect, it } from "vitest";
import { ideStartupResponse } from "../../src/http/ide-startup.js";
import { staticErrorDocument, staticErrorResponse } from "../../src/http/static-error.js";

describe("static error documents", () => {
  it("renders localized keyed content with lang/dir, content-language, and escaping", () => {
    const html = staticErrorDocument({
      status: 404,
      titleKey: "static.notFound",
      messageKey: "static.nothingMoored",
      action: { href: "/", labelKey: "static.openOverview" },
      locale: "ru",
      fallbackLocale: "en",
    });
    expect(html).toContain('<html lang="ru" dir="ltr">');
    expect(html).toContain("<title>Страница не найдена - hanse</title>");
    expect(html).toContain("<p>Здесь ничего нет.</p>");
    expect(html).toContain('<a class="action" href="/">Открыть обзор</a>');

    const response = staticErrorResponse({
      status: 503,
      titleKey: "static.interfaceUnavailable",
      messageKey: "static.missingBuild",
      locale: "ru",
      fallbackLocale: "en",
    });
    expect(response.headers?.["content-language"]).toBe("ru");

    const escaped = staticErrorDocument({
      status: 500,
      title: '<script>alert("x")</script>',
      message: "a & b",
      action: { href: '/?q="x"', label: "<b>open</b>" },
      locale: "en",
    });
    expect(escaped).not.toContain("<script>alert");
    expect(escaped).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(escaped).toContain("a &amp; b");
    expect(escaped).toContain('href="/?q=&quot;x&quot;"');
    expect(escaped).toContain("&lt;b&gt;open&lt;/b&gt;");
  });

  it("keeps the English defaults unchanged", () => {
    const html = staticErrorDocument({
      status: 404,
      title: "Page not found",
      message: "Nothing is moored here.",
      action: { href: "/", label: "Open overview" },
    });
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain("<title>Page not found - hanse</title>");
    expect(html).toContain("<p>Nothing is moored here.</p>");
  });
});

describe("IDE startup document", () => {
  const status = {
    state: "starting" as const,
    phase: "starting_container" as const,
    startedAt: null,
    error: null,
  };

  it("renders localized copy, safe inline labels, and lang/dir", () => {
    const response = ideStartupResponse(status, { locale: "ru", fallbackLocale: "en" });
    expect(response.headers?.["content-language"]).toBe("ru");
    expect(response.body).toContain('<html lang="ru" dir="ltr">');
    expect(response.body).toContain("<title>Запуск IDE - hanse</title>");
    expect(response.body).toContain("Запуск контейнера IDE");
    expect(response.body).toContain("Ожидание ответа редактора");
    expect(response.body).not.toContain("Starting the IDE container");
    expect(response.body).toContain("Intl.NumberFormat");
  });

  it("keeps English output and HTML-escapes phase labels", () => {
    const response = ideStartupResponse(status);
    expect(response.body).toContain('<html lang="en" dir="ltr">');
    expect(response.body).toContain("<title>Starting IDE - hanse</title>");
    expect(response.body).toContain("Starting the IDE container");
    expect(response.body).toContain("Starting the IDE…");
  });
});
