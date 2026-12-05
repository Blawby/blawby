<template>
  <DashboardIndexPanel id="catalog-menu" :title="screen?.title ?? ''">
    <DashboardEmptyState v-if="error" :failure="error" :title="$t('cms.menu_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.the_menu_could_not_be_loaded'))" />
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
const link = computed(() => catalogMenuLink(String(route.params.org_slug), locationId.value))
const { data: screen, error, refresh } = await useDashboardCatalogScreen(link, computed(() => level.mode.value !== 'yield'))
useSeoMeta({ title: () => screen.value?.title, robots: 'noindex, nofollow' })
</script>
