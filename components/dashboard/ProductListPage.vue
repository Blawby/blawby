<template>
  <CatalogScreenPage id="catalog" index :endpoint="referrer.document.endpoint" :org-slug="scope?.orgSlug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { catalogFilterLink } from '~/shared/catalog-screen'

const route = useRoute()
const scope = useDashboardRouteScope()
const referrer = computed(() => {
  if (!scope.value) throw createError({ statusCode: 400, statusMessage: 'Catalog organization is required' })
  const kind = route.query.kind
  if (kind !== undefined && typeof kind !== 'string') throw createError({ statusCode: 400, statusMessage: 'Choose a valid catalog kind' })
  return catalogFilterLink(scope.value.orgSlug, kind)
})
useSeoMeta({ robots: 'noindex, nofollow' })
</script>
