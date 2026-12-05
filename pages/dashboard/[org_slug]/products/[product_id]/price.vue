<template>
  <CatalogScreenPage :index="!nightlyPrice" id="product-price" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const screen = useListingScreen('price')
// One nightly price is a leaf; every other price list is an index of its prices.
const nightlyPrice = computed(() => p.product.value?.kind === 'stay' && p.product.value.variants.length === 1)
</script>
