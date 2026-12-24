<script setup lang="ts">
import { useI18n } from "vue-i18n";
import type { BootPayload } from "../boot.js";

defineProps<{ boot: BootPayload }>();
const { t } = useI18n({ useScope: "global" });
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("route.workbench") }}</p>
      <h1 class="page-title">{{ t("route.chat.title") }}</h1>
      <p class="page-description">{{ t("static.chatNoApps.description") }}</p>
    </div>
  </header>

  <div class="page__body">
    <div class="empty-state">
      <span class="empty-state__mark">
        <svg class="icon icon--lg" aria-hidden="true" focusable="false">
          <use href="#i-message" />
        </svg>
      </span>
      <h3 class="empty-state__title">{{ t("static.chatNoApps.title") }}</h3>
      <p class="empty-state__body">{{ t("static.chatNoApps.body") }}</p>
      <div class="cluster">
        <a class="btn btn-primary btn-sm" href="/projects">{{ t("static.openProjects") }}</a>
        <a class="btn btn-secondary btn-sm" :href="boot.chrome.masterHref">{{
          t("static.openMasterChat")
        }}</a>
      </div>
    </div>
  </div>
</template>
