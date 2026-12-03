<template>
  <DashboardSurface :presentation="dashboardPresentation" :aria-label="$t('cms.payments_help')">
    <h2 class="text-xl font-semibold text-highlighted">{{ $t('cms.need_help') }}</h2>
    <div class="mt-2 divide-y divide-default">
      <NuxtLink v-for="article in articles" :key="article.path" :to="`https://blawby.com${article.path}`" external class="flex items-center justify-between gap-4 py-4">
        <span class="text-base font-medium text-highlighted underline underline-offset-4">{{ article.title }}</span>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </NuxtLink>
    </div>
  </DashboardSurface>
</template>

<script setup lang="ts">
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
const { t } = useI18n()

const articles = [
  { get title() { return t('cms.when_you_ll_get_your_payout') }, path: '/docs/when-youll-get-your-payout' },
  { get title() { return t('cms.how_refunds_work') }, path: '/docs/how-refunds-work' },
  { get title() { return t('cms.fees_and_invoices') }, path: '/docs/fees-and-invoices' },
  { get title() { return t('cms.disputes') }, path: '/docs/disputes' },
  { get title() { return t('cms.changing_your_bank_account') }, path: '/docs/changing-your-bank-account' },
]
</script>
