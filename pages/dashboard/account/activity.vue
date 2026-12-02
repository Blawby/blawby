<template>
  <!--
    Airbnb's Trips below the fold: what already happened and what was bought.
    Today owns what is still ahead; cancellations sit behind one row at the
    bottom, as Airbnb's "Canceled reservations" does. A row on Menu, so it
    renders beside Menu and Back returns there.
  -->
  <DashboardIndexPanel id="account-activity" :title="$t('cms.past_activity')" column="reading">
    <UAlert v-if="error" color="error" :title="$t('cms.past_activity_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.activity_request_failed'))" />
    <div v-else-if="data" class="space-y-10 pb-6">
      <section v-for="section in sections" :key="section.label">
        <h2 class="mb-4 flex items-center gap-4 text-sm text-muted after:h-px after:flex-1 after:bg-border">{{ section.label }}</h2>
        <div class="space-y-4"><AccountActivityCard v-for="item in section.items" :key="`${item.kind}:${item.id}`" :item="item" /></div>
      </section>
      <DashboardEmptyState v-if="!sections.length && !cancelled.length" illustration="/images/empty-states/calendar.webp" icon="i-lucide-history" :title="$t('cms.no_past_activity_yet')" />
      <DashboardSurface
        v-if="cancelled.length"
        :as="NuxtLink"
        :presentation="dashboardPresentation"
        :to="`${level.path.value}/cancelled`"
        class="flex items-center gap-4 no-underline"
        data-testid="account-activity-cancelled"
      >
        <UIcon name="i-lucide-calendar-x" class="size-6 text-highlighted" />
        <span class="flex-1 text-base font-semibold text-highlighted">{{ $t('cms.cancelled') }}</span>
        <UIcon name="i-lucide-chevron-right" class="size-5 text-muted" />
      </DashboardSurface>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { NuxtLink } from '#components'
import AccountActivityCard from '~/components/dashboard/AccountActivityCard.vue'
import type { AccountActivityItem } from '~/shared/account-activity'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => t('cms.past_activity_blawby'), robots: 'noindex, nofollow' })
const level = useRouteLevel()
const { data, error } = await useAccountActivity()
const now = Date.now()
const isVisit = (item: AccountActivityItem) => item.kind === 'booking' || item.kind === 'stay'
const cancelled = computed(() => (data.value?.activities ?? []).filter(item => isVisit(item) && item.status === 'cancelled'))
const sections = computed(() => {
  const items = data.value?.activities ?? []
  return [
    { get label() { return t('cms.past') }, items: items.filter(item => isVisit(item) && item.status !== 'cancelled' && item.ends_at && Date.parse(item.ends_at) < now) },
    { get label() { return t('cms.purchases') }, items: items.filter(item => !isVisit(item)) },
  ].filter(section => section.items.length)
})
</script>
