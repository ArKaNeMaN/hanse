<script setup lang="ts">
import { useI18n } from "vue-i18n";

defineProps<{ message: string }>();
const { t } = useI18n({ useScope: "global" });

function retry(): void {
  window.location.reload();
}
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("static.interface") }}</p>
      <h1 class="page-title">{{ t("static.routeError.title") }}</h1>
      <p class="page-description">{{ t("static.routeError.description") }}</p>
      <p class="hint">{{ message }}</p>
    </div>
  </header>

  <div class="page__body">
    <div class="empty-state">
      <span class="empty-state__mark">
        <svg class="icon icon--lg" aria-hidden="true" focusable="false">
          <use href="#i-alert-triangle" />
        </svg>
      </span>
      <h3 class="empty-state__title">{{ t("static.routeError.emptyTitle") }}</h3>
      <p class="empty-state__body">{{ t("static.routeError.noChange") }}</p>
      <div class="cluster">
        <button class="btn btn-secondary btn-sm" type="button" @click="retry">
          {{ t("static.routeError.reload") }}
        </button>
        <a class="btn btn-ghost btn-sm" href="/">{{ t("static.openOverview") }}</a>
      </div>
    </div>
  </div>
</template>
