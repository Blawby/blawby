<template>
  <DashboardMenuContent organization-page>
    <template #right>
      <UButton
        icon="i-lucide-search"
        :aria-label="$t('cms.search')"
        color="neutral"
        variant="soft"
        square
        data-testid="dashboard-search"
        @click="openDashboardSearch"
      />
    </template>
  </DashboardMenuContent>
</template>

<script setup lang="ts">
import DashboardMenuContent from '~/lib/components/workspace/dashboard/DashboardMenuContent.vue'
import { dashboardSearchOpenKey } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'menu' })
useSeoMeta({ title: () => t('cms.menu_blawby_dashboard'), robots: 'noindex, nofollow' })

const openDashboardSearch = inject(dashboardSearchOpenKey)!
</script>
