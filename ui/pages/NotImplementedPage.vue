<script setup lang="ts">
import { useI18n } from "vue-i18n";
import type { BootPayload } from "../boot.js";

defineProps<{ boot: BootPayload }>();
const { t } = useI18n({ useScope: "global" });
</script>

<template>
  <header class="page-header">
    <div class="page-header__main">
      <p class="overline">{{ t("static.interface") }}</p>
      <h1 class="page-title">{{ t("static.notImplemented.title") }}</h1>
      <p class="page-description">{{ t("static.notImplemented.description") }}</p>
    </div>
  </header>

  <div class="page__body">
    <section class="card">
      <div class="card__body stack--tight">
        <p class="small">{{ t("static.notImplemented.noChange") }}</p>
        <div class="cluster">
          <a class="btn btn-secondary" href="/">{{ t("static.openOverview") }}</a>
        </div>
      </div>
    </section>
  </div>
</template>
