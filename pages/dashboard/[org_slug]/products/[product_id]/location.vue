<template>
  <DashboardIndexPanel id="product-location" :title="$t('cms.location')" :lead="sharedAddressLead" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.loadError.value || p.stayLocationError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.loadError.value || p.stayLocationError.value || ''" />
    <template v-else-if="p.product.value?.kind === 'stay' && p.stayLocation.value">
      <figure class="mb-2 overflow-hidden rounded-xl border border-default">
        <iframe v-if="mapEmbedUrl" :src="mapEmbedUrl" :title="$t('cms.saved_location_pin')" class="h-64 w-full" referrerpolicy="strict-origin-when-cross-origin" />
        <p v-else class="p-6 text-muted">{{ $t('cms.no_map_pin_set') }}</p>
      </figure>
      <EditorNavigationList
        :groups="groups"
        :active-item="level.child.value"
        class="[&_.group]:border-0 [&_.group]:py-6 [&_.font-semibold]:font-normal [&_.font-semibold]:text-base"
      />
    </template>
    <DashboardContentLoading v-else-if="!p.loadError.value && !p.stayLocationError.value" :label="$t('cms.loading_location')" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayAmenities, stayAmenityGroups, parseStayMapSharing, type StayAmenity } from '~/shared/stay-listing'
import { formatPostalAddress } from '~/utils/postal-address'
import { calculateMapEmbedUrl } from '~/utils/location-map'
import { productDetailFields, STAY_LOCATION_DETAIL_KEYS } from '~/shared/product-details'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const sharedAddressLead = computed(() => p.stayLocation.value ? `Every place to stay at ${p.stayLocation.value.title} uses this address.` : undefined)
const mapEmbedUrl = computed(() => {
  const location = p.stayLocation.value
  return location && location.latitude !== null && location.longitude !== null ? calculateMapEmbedUrl(location) : null
})
const groups = computed<EditorNavigationGroup[]>(() => {
  const location = p.stayLocation.value
  if (!location) return []
  const features = (p.product.value?.stay?.amenities ?? []).filter(code => (stayAmenityGroups(registryLocale.value).location.amenities as readonly StayAmenity[]).includes(code)).map(code => stayAmenities(registryLocale.value)[code].label)
  const amenities = router.resolve(p.sectionPath('amenities/add'))
  const scenicViews = (p.product.value?.stay?.amenities ?? []).filter(code => (stayAmenityGroups(registryLocale.value).scenic_views.amenities as readonly StayAmenity[]).includes(code)).map(code => stayAmenities(registryLocale.value)[code].label)
  return [{ id: 'location', items: [
    { id: 'address', get label() { return t('cms.address') }, get summary() { return formatPostalAddress(location.address) || t('cms.add_address') }, placeholder: !location.address, to: p.sectionPath('location/address') },
    { id: 'sharing', get label() { return t('cms.location_sharing') }, get summary() { return parseStayMapSharing(location.stay_map_sharing) === 'specific' ? t('cms.show_specific_location') : t('cms.show_general_location') }, to: p.sectionPath('location/sharing') },
    { id: 'features', get label() { return t('cms.location_features') }, get summary() { return features.join(', ') || t('cms.add_details') }, placeholder: !features.length, to: router.resolve({ path: amenities.path, query: { ...amenities.query, amenity_group: 'location' } }).fullPath },
    ...productDetailFields('stay', registryLocale.value).filter(field => STAY_LOCATION_DETAIL_KEYS.some(key => key === field.key)).map(field => {
      const saved = p.product.value?.details[field.key]
      return { id: field.key, label: field.name, get summary() { return typeof saved === 'string' ? saved : t('cms.add_details') }, placeholder: typeof saved !== 'string', to: p.sectionPath(`location/${field.key}`) }
    }),
    { id: 'scenic-views', get label() { return t('cms.scenic_views') }, get summary() { return scenicViews.join(', ') || t('cms.add_details') }, placeholder: !scenicViews.length, to: router.resolve({ path: amenities.path, query: { ...amenities.query, amenity_group: 'scenic_views' } }).fullPath },
  ] }]
})
watchEffect(() => {
  if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showNotFound()
})
</script>
