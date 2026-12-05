<template>
  <CatalogScreenPage id="product-description" index column="leaf" :endpoint="field.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const field = useProductField(() => 'description')
</script>
