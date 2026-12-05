<template>
  <DashboardIndexPanel id="product-publication" :title="draftStay ? $t('cms.complete_steps_to_publish') : isStay ? $t('cms.listing_status') : screen?.title ?? ''" column="leaf">
    <UAlert v-if="p.loadError.value || p.saveError.value" color="error" variant="soft" :description="p.loadError.value || p.saveError.value || ''" class="mb-6" />
    <EditorNavigationList v-if="isStay && !p.loadError.value" :groups="groups" :active-item="level.child.value" variant="cards" />
    <ExpoScreenEntry v-if="screen" :key="field.endpoint" screen="catalog" :document-path="field.endpoint" :document="field.document" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
definePageMeta({ layout: 'dashboard' })
const { t } = useI18n()
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const isStay = computed(() => p.product.value?.kind === 'stay')
const screen = computed(() => p.fieldDocuments.value.publication)
const field = useProductField(() => 'publication')
const draftStay = computed(() => isStay.value && !p.published.value && !p.product.value?.stay?.live)
const groups = computed(() => draftStay.value ? [{ id: 'requirements', items: [
  {
    id: 'price', label: t('cms.nightly_price'),
    summary: p.stayHasNightlyPrice.value ? t('cms.nightly_price_set') : t('cms.required_to_publish'),
    mark: p.stayHasNightlyPrice.value ? 'met' as const : 'open' as const,
    to: p.sectionPath('price'),
  },
  {
    id: 'host', label: t('cms.host_profile'),
    summary: p.stayHostProfilePublished.value ? t('cms.profile_published') : t('cms.required_to_publish'),
    mark: p.stayHostProfilePublished.value ? 'met' as const : 'open' as const,
    to: p.product.value?.stay?.assigned_member_id
      ? `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/team/${encodeURIComponent(p.product.value.stay.assigned_member_id)}/profile`
      : p.sectionPath('team'),
  },
  ...(p.stayHasNightlyPrice.value && p.stayHostProfilePublished.value ? [{ id: 'visibility', label: t('cms.publish_listing'), summary: t('cms.show_on_your_website'), to: p.sectionPath('publication/visibility') }] : []),
] }] : [{ id: 'website', items: [
  ...(p.managesCatalog.value ? [{ id: 'visibility', label: t('cms.listing_status'), summary: p.published.value ? t('cms.listed_visible_on_your_website') : t('cms.unlisted_hidden_from_your_website'),
    status: p.published.value ? 'success' as const : 'neutral' as const, to: p.sectionPath('publication/visibility') }] : []),
  { id: 'availability', label: t('cms.accept_bookings'), summary: p.product.value?.active ? t('cms.accepting_new_bookings') : t('cms.bookings_paused'), to: p.sectionPath('publication/availability') },
] }])
</script>
