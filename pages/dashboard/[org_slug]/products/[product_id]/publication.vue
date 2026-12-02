<template>
  <DashboardIndexPanel id="product-publication" :title="draftStay ? $t('cms.complete_steps_to_publish') : isStay ? $t('cms.listing_status') : p.sectionLabels.publication" column="leaf">
    <UAlert v-if="p.loadError.value || p.saveError.value" color="error" variant="soft" :description="p.loadError.value || p.saveError.value || ''" class="mb-6" />
    <EditorNavigationList v-if="p.product.value && !p.loadError.value" :groups="groups" :active-item="level.child.value" :variant="isStay ? 'cards' : 'rows'" />
    <!-- The page people are sent to, as text they can read and select, with Open and Copy. -->
    <section v-for="link in p.publicLinks.value" :key="link.key" class="mt-8 space-y-2" data-testid="product-public-link">
      <h2 class="text-sm font-semibold text-highlighted">{{ link.label ? $t('cms.link_value_1', { value_1: link.label }) : $t('cms.link') }}</h2>
      <p class="select-all break-all rounded-lg bg-elevated px-3 py-2 text-sm">{{ link.url }}</p>
      <div class="flex gap-2">
        <UButton :to="link.url" target="_blank" rel="noopener noreferrer" :label="$t('cms_semantics.open_page')" icon="i-lucide-external-link" color="neutral" variant="soft" />
        <UButton :label="copied === link.key ? $t('cms.copied') : $t('cms.copy')" icon="i-lucide-copy" color="neutral" variant="soft" @click="copy(link)" />
      </div>
      <p v-if="copyFailed === link.key" role="alert" class="text-sm text-error">{{ $t('cms.copy_failed_select_the_link') }}</p>
    </section>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const isStay = computed(() => p.product.value?.kind === 'stay')
const legal = computed(() => p.product.value?.kind === 'service')
const copied = ref<string | null>(null)
const copyFailed = ref<string | null>(null)
// A browser that refuses the clipboard says so beside the link, which stays selectable.
async function copy(link: { key: string; url: string }) {
  copyFailed.value = null
  try {
    await navigator.clipboard.writeText(link.url)
    copied.value = link.key
  } catch {
    copyFailed.value = link.key
  }
}
const draftStay = computed(() => isStay.value && !p.published.value && !p.product.value?.stay?.live)
const groups = computed(() => draftStay.value ? [{ id: 'requirements', items: [
  {
    id: 'price', get label() { return t('cms.nightly_price') },
    get summary() { return p.stayHasNightlyPrice.value ? t('cms.nightly_price_set') : t('cms.required_to_publish') },
    mark: p.stayHasNightlyPrice.value ? 'met' as const : 'open' as const,
    to: p.sectionPath('price'),
  },
  {
    id: 'host', get label() { return t('cms.host_profile') },
    get summary() { return p.stayHostProfilePublished.value ? t('cms.profile_published') : t('cms.required_to_publish') },
    mark: p.stayHostProfilePublished.value ? 'met' as const : 'open' as const,
    to: p.product.value?.stay?.assigned_member_id
      ? `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/team/${encodeURIComponent(p.product.value.stay.assigned_member_id)}/profile`
      : p.sectionPath('team'),
  },
  ...(p.stayHasNightlyPrice.value && p.stayHostProfilePublished.value ? [{ id: 'visibility', get label() { return t('cms.publish_listing') }, get summary() { return t('cms.show_on_your_website') }, to: p.sectionPath('publication/visibility') }] : []),
] }] : [{ id: 'website', items: [
  ...(p.managesCatalog.value ? [{ id: 'visibility', get label() { return isStay.value ? t('cms.listing_status') : t('cms.show_on_website') }, get summary() { return isStay.value ? (p.published.value ? t('cms.listed_visible_on_your_website') : t('cms.unlisted_hidden_from_your_website')) : p.published.value ? t('cms.visible_to_value_1', { value_1: legal.value ? t('cms.clients_8f4d90') : t('cms.customers_21eb21') }) : t('cms.hidden_from_value_1', { value_1: legal.value ? t('cms.clients_8f4d90') : t('cms.customers_21eb21') }) }, status: isStay.value ? (p.published.value ? 'success' as const : 'neutral' as const) : undefined, to: p.sectionPath('publication/visibility') }] : []),
  ...(!legal.value || p.product.value?.booking ? [{ id: 'availability', get label() { return legal.value ? t('cms.accept_consultation_requests') : p.bookingOffering.value ? t('cms.accept_bookings') : t('cms.accept_orders') }, get summary() { return legal.value ? p.product.value?.active ? t('cms.accepting_consultation_requests') : t('cms.consultation_requests_paused') : p.product.value?.active ? (p.bookingOffering.value ? t('cms.accepting_new_bookings') : t('cms.accepting_new_orders')) : (p.bookingOffering.value ? t('cms.bookings_paused') : t('cms.orders_paused')) }, to: p.sectionPath('publication/availability') }] : []),
] }])
</script>
