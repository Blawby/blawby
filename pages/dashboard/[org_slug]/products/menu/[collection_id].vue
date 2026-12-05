<template>
  <DashboardIndexPanel :id="id" :title="screen?.title ?? ''" :create="screen?.create_open">
    <DashboardEmptyState v-if="error" :failure="error" :title="$t('cms.the_section_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.the_section_could_not_be_loaded'))" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="level.child.value" @saved="refresh()" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { useDashboardCatalogScreen } from '~/composables/useDashboardCatalogScreen'
import { catalogMenuLink } from '~/shared/catalog-screen'
import { getErrorMessage } from '~/utils/errors'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const level = useRouteLevel()
const locationId = useLocationScope()
const id = computed(() => route.params.collection_id === 'new' ? 'menu-section-new' : 'menu-section')
const link = computed(() => catalogMenuLink(String(route.params.org_slug), locationId.value, String(route.params.collection_id),
  undefined, route.query.kind === 'dish' ? 'section' : 'collection'))
const { data: screen, error, refresh } = await useDashboardCatalogScreen(link, computed(() => level.mode.value !== 'yield'))
</script>
