<template>
  <CatalogScreenPage id="product-order-url" :endpoint="field.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const field = useProductField(() => 'order-url')
</script>
