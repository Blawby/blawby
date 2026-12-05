<template>
  <CatalogScreenPage id="google-calendar" :endpoint="endpoint" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { calendarSettingsLink } from '~/shared/calendar-settings'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = computed(() => calendarSettingsLink(slug, route.query, '/availability/google-calendar').document.endpoint)
</script>
