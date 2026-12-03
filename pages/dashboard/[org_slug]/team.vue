<template>
  <!-- The team. Inviting someone is a leaf below. -->
  <DashboardIndexPanel id="organization-members" :title="$t('cms.team')">
    <OrganizationMembersList />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import OrganizationMembersList from '~/components/dashboard/OrganizationMembersList.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })

useSeoMeta({ title: () => t('cms.team_blawby_dashboard'), robots: 'noindex, nofollow' })
</script>
