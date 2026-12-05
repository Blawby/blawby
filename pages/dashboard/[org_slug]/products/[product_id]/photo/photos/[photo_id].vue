<template>
  <CatalogScreenPage index id="product-photo-detail" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`photo/photos/${String(route.params.photo_id)}`)
</script>
