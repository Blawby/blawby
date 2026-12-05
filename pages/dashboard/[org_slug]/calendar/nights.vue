<template>
  <CatalogScreenPage id="stay-nights" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

// The selection the calendar opened: its homes, its dates and the weekdays that narrow them.
const route = useRoute()
const endpoint = computed(() => '/api/dashboard/stay-homes/nights?' + new URLSearchParams({
  org: String(route.params.org_slug),
  ...Object.fromEntries(['product_ids', 'from', 'to', 'weekdays'].flatMap(key => typeof route.query[key] === 'string' ? [[key, route.query[key] as string]] : [])),
}))
</script>
