<template>
  <CatalogScreenPage :id="id" :index="index" :column="screen.column" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { matchedRouteKey } from 'vue-router'
import type { ProductScreen } from '~/build/product-routes'
import { listingScreenEndpoint } from '~/shared/catalog-screen'

// One page for every screen of the product editor: the route record names the panel, its document and whether it routes onward.
const route = useRoute()
const level = useRouteLevel()
// The record this page renders for: `route.meta` is the deepest record's, so a parent pane would otherwise take its open child's screen.
const own = inject(matchedRouteKey, null)?.value
if (!own) throw new Error('A product screen renders for a route record')
const screen = own.meta.productScreen as ProductScreen
const named = (template: string) => template.replace(/:(\w+)/g, (_, name) => String(route.params[name])).replace(/\/\?(\w+)/g, (_, name) => typeof route.query[name] === 'string' ? `/${route.query[name]}` : '')
const id = computed(() => named(screen.id))
const index = computed(() => screen.index === 'when-open' ? Boolean(level.child.value) : screen.index === true)
const document = computed(() => named(screen.screen ?? screen.path))
const field = useProductField(() => screen.field ? document.value : undefined)
const endpoint = computed(() => screen.field ? field.value.endpoint : listingScreenEndpoint(String(route.params.org_slug), String(route.params.product_id), document.value))

definePageMeta({ layout: 'dashboard' })
</script>
