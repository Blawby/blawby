<template>
  <CatalogScreenPage id="google-calendar" :endpoint="organizationCalendarLink(slug).document.endpoint" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { organizationCalendarLink } from '~/shared/calendar-settings'

definePageMeta({ layout: 'dashboard' })
const slug = String(useRoute().params.org_slug)
</script>
