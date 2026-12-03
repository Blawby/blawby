<template>
  <DashboardIndexPanel id="account-menu" :title="$t('cms.menu')" column="leaf">
    <DashboardMenuContent />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardMenuContent from '~/lib/components/workspace/dashboard/DashboardMenuContent.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', tab: 'menu' })
useSeoMeta({ title: () => t('cms.menu_blawby'), robots: 'noindex, nofollow' })
</script>
