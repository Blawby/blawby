<template>
  <!-- Airbnb's "Canceled reservations" sheet, as a level of its own so it has a URL. -->
  <DashboardIndexPanel id="account-activity-cancelled" :title="$t('cms.cancelled')" column="reading">
    <UAlert v-if="error" color="error" :title="$t('cms.cancelled_visits_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.activity_request_failed'))" />
    <div v-else-if="cancelled.length" class="space-y-4 pb-6">
      <AccountActivityCard v-for="item in cancelled" :key="`${item.kind}:${item.id}`" :item="item" />
    </div>
    <DashboardEmptyState v-else-if="data" illustration="/images/empty-states/calendar.webp" icon="i-lucide-calendar-x" :title="$t('cms.no_cancelled_visits')" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import AccountActivityCard from '~/components/dashboard/AccountActivityCard.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.cancelled_blawby'), robots: 'noindex, nofollow' })
const { data, error } = await useAccountActivity()
const cancelled = computed(() => (data.value?.activities ?? []).filter(item => (item.kind === 'booking' || item.kind === 'stay') && item.status === 'cancelled'))
</script>
