<template>
  <CatalogScreenPage id="product-availability" :endpoint="field.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const field = useProductField(() => 'publication/availability')
</script>
