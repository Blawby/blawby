<template>
  <CatalogScreenPage id="calendar-session" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard', key: route => `calendar-session:${route.params.org_slug}:${route.params.product_session_id}` })

// The offering, the saved time (or `new`) and the place and day the calendar opened it from.
const route = useRoute()
const endpoint = computed(() => '/api/dashboard/sessions/form?' + new URLSearchParams({
  org: String(route.params.org_slug),
  ...(route.params.product_session_id === 'new' ? {} : { session_id: String(route.params.product_session_id) }),
  ...Object.fromEntries(['product_id', 'location_id', 'date', 'month', 'view'].flatMap(key => typeof route.query[key] === 'string' ? [[key, route.query[key] as string]] : [])),
}))
</script>
