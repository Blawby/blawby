<template>
  <CatalogScreenPage id="place-dates" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

// The selection the places grid opened: its places, its days and the weekdays that narrow them.
const route = useRoute()
const endpoint = computed(() => '/api/dashboard/places/dates?' + new URLSearchParams({
  org: String(route.params.org_slug),
  ...Object.fromEntries(['places', 'from', 'to', 'weekdays'].flatMap(key => typeof route.query[key] === 'string' ? [[key, route.query[key] as string]] : [])),
}))
</script>
