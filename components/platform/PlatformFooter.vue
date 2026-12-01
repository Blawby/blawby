<template>
  <footer class="border-t border-default bg-(color:--kc-footer-bg) text-default">
    <div class="mx-auto max-w-304 px-6 pb-8 pt-16">

      <div class="mb-12 grid grid-cols-2 gap-8 md:grid-cols-[1.4fr_repeat(4,1fr)] md:gap-10">
        <div class="col-span-2 md:col-span-1">
          <NuxtLink to="/" class="group inline-flex items-center gap-2.5 no-underline">
            <img src="/platform/blawby.svg" alt="" width="34" height="34" class="size-8.5 rounded-lg transition-transform duration-200 group-hover:rotate-12" />
            <span class="kc-wordmark text-[19px] leading-none">
              Blawby
            </span>
          </NuxtLink>
          <p class="mt-3.5 max-w-75 text-[13px] leading-relaxed text-muted">
            Run your business from your favorite AI app with Blawby. The business AI agent for restaurants, experiences, lodging, and law firms.
          </p>
        </div>

        <div v-for="column in navigation.footer_columns" :key="column.title">
          <div class="mb-3.5 text-[11px] font-bold uppercase tracking-[0.18em] text-dimmed">{{ column.title }}</div>
          <ul class="flex list-none flex-col gap-2.5 p-0">
            <li v-for="link in column.links" :key="link.href">
              <NuxtLink :to="link.href" :external="link.external || undefined" :target="link.external ? '_blank' : undefined" :rel="link.external ? 'noopener' : undefined" class="text-[14px] text-muted no-underline transition-colors hover:text-default">
                {{ link.label }}
              </NuxtLink>
            </li>
          </ul>
        </div>
      </div>

      <SiteFooterBar name="Blawby" class="border-t border-default pt-6 text-dimmed" />
    </div>
  </footer>
</template>

<script setup lang="ts">
// Blawby's own footer columns are the platform organization's navigation, set like any site's.
const navigation = useSiteNavigation()
</script>
