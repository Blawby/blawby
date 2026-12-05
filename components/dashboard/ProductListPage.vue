<template>
  <DashboardIndexPanel id="catalog" :title="screen?.title ?? ''">
    <DashboardEmptyState v-if="error" :failure="error" :title="$t('cms.catalog_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.the_catalog_could_not_be_loaded'))" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="level.child.value" @saved="refresh()" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { useDashboardCatalogScreen } from '~/composables/useDashboardCatalogScreen'
import { catalogFilterLink } from '~/shared/catalog-screen'
import { getErrorMessage } from '~/utils/errors'

const level = useRouteLevel()
const route = useRoute()
const scope = useDashboardRouteScope()
const referrer = computed(() => {
  if (!scope.value) throw createError({ statusCode: 400, statusMessage: 'Catalog organization is required' })
  const kind = route.query.kind
  if (kind !== undefined && typeof kind !== 'string') throw createError({ statusCode: 400, statusMessage: 'Choose a valid catalog kind' })
  return catalogFilterLink(scope.value.orgSlug, kind)
})
const { data: screen, error, refresh } = await useDashboardCatalogScreen(referrer, computed(() => level.mode.value !== 'yield'))
useSeoMeta({ title: () => screen.value?.title, robots: 'noindex, nofollow' })
</script>
