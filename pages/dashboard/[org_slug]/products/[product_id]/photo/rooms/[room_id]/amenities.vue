<template>
  <CatalogScreenPage id="product-room-amenities" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`photo/rooms/${String(route.params.room_id)}/amenities`)
</script>
