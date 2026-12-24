import app from "../locales/ru/app.json" with { type: "json" };
import chat from "../locales/ru/chat.json" with { type: "json" };
import common from "../locales/ru/common.json" with { type: "json" };
import errors from "../locales/ru/errors.json" with { type: "json" };
import fonts from "../locales/ru/fonts.json" with { type: "json" };
import handoffs from "../locales/ru/handoffs.json" with { type: "json" };
import login from "../locales/ru/login.json" with { type: "json" };
import notices from "../locales/ru/notices.json" with { type: "json" };
import overview from "../locales/ru/overview.json" with { type: "json" };
import project from "../locales/ru/project.json" with { type: "json" };
import projects from "../locales/ru/projects.json" with { type: "json" };
import route from "../locales/ru/route.json" with { type: "json" };
import settings from "../locales/ru/settings.json" with { type: "json" };
import skills from "../locales/ru/skills.json" with { type: "json" };
import ssh from "../locales/ru/ssh.json" with { type: "json" };
import staticMessages from "../locales/ru/static.json" with { type: "json" };
import telegram from "../locales/ru/telegram.json" with { type: "json" };
import terminal from "../locales/ru/terminal.json" with { type: "json" };

export const ruMessages = {
  common,
  route,
  login,
  static: staticMessages,
  errors,
  notices,
  overview,
  projects,
  project,
  app,
  settings,
  skills,
  handoffs,
  ssh,
  chat,
  terminal,
  telegram,
  fonts,
} as const;
