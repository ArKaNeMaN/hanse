import app from "../locales/en/app.json" with { type: "json" };
import chat from "../locales/en/chat.json" with { type: "json" };
import common from "../locales/en/common.json" with { type: "json" };
import errors from "../locales/en/errors.json" with { type: "json" };
import fonts from "../locales/en/fonts.json" with { type: "json" };
import handoffs from "../locales/en/handoffs.json" with { type: "json" };
import login from "../locales/en/login.json" with { type: "json" };
import notices from "../locales/en/notices.json" with { type: "json" };
import overview from "../locales/en/overview.json" with { type: "json" };
import project from "../locales/en/project.json" with { type: "json" };
import projects from "../locales/en/projects.json" with { type: "json" };
import route from "../locales/en/route.json" with { type: "json" };
import settings from "../locales/en/settings.json" with { type: "json" };
import skills from "../locales/en/skills.json" with { type: "json" };
import ssh from "../locales/en/ssh.json" with { type: "json" };
import staticMessages from "../locales/en/static.json" with { type: "json" };
import telegram from "../locales/en/telegram.json" with { type: "json" };
import terminal from "../locales/en/terminal.json" with { type: "json" };

export const enMessages = {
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

export type MessageSchema = typeof enMessages;
