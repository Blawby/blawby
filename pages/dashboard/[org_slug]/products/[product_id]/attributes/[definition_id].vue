<template>
  <CatalogScreenPage id="product-attribute" :endpoint="field.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const field = useProductField(() => `attributes/${String(route.params.definition_id)}`)
</script>
