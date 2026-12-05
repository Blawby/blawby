<template>
  <CatalogScreenPage :index="Boolean(level.child.value)" id="product-house-rules" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const level = useRouteLevel()
const screen = useListingScreen('house-rules')
</script>
