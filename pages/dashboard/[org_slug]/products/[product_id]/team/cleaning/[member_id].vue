<template>
  <CatalogScreenPage id="product-team-cleaner" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`team/cleaning/${String(route.params.member_id)}`)
</script>
