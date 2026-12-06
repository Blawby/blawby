<template>
  <DashboardLeafPanel
    v-if="nightlyPrice"
    id="product-price"
    :title="$t('cms.nightly_price')"
    desktop-cancel
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :save-label="p.saveLabel.value"
    :error="p.loadError.value || p.saveError.value || p.photoError.value || ''"
    @cancel="p.revert"
    @save="p.save"
  >
    <div v-if="p.product.value && p.form.variants[0]" class="space-y-5">
      <UFormField :label="$t('cms.per_night_value_1', { value_1: p.currency })">
        <UInput v-model="p.form.variants[0].price_major" inputmode="decimal" class="w-full" :ui="{ base: 'py-6 text-4xl text-center font-semibold' }" data-testid="product-price" />
      </UFormField>
      <UFormField :label="$t('cms.weekend_price_value_1', { value_1: p.currency })" :hint="$t('cms.friday_and_saturday_nights')">
        <UInput v-model="p.form.weekend_price_major" inputmode="decimal" :placeholder="$t('cms.same_as_base_price')" class="w-full" />
      </UFormField>
      <div class="space-y-4 border-t border-default pt-5">
        <h2 class="font-semibold">{{ $t('cms.direct_booking_discounts') }}</h2>
        <UFormField v-for="(discount, key) in EDITOR_DISCOUNTS" :key="key" :label="discount.label" :description="discount.detail">
          <UInputNumber :model-value="p.form.direct_discounts[key] ?? 0" :min="0" :max="99" :increment="false" :decrement="false" class="w-24"
            @update:model-value="p.form.direct_discounts[key] = $event ?? 0" />
        </UFormField>
      </div>
      <UButton
        :to="{ name: 'dashboard-org_slug-calendar', params: { org_slug: String(route.params.org_slug) }, query: { product_id: p.product.value.id } }"
        :label="$t('cms.open_nightly_calendar')"
        icon="i-lucide-calendar-days"
        color="neutral"
        variant="outline"
      />
    </div>
  </DashboardLeafPanel>
  <DashboardIndexPanel v-else id="product-pricing" :title="p.sectionLabels.price" :auto-open="firstAmount">
    <UAlert v-if="pageError" class="mb-6" color="error" variant="soft" :description="pageError" />
    <EditorNavigationList v-if="p.product.value && !p.loadError.value && !p.organizationLocationsError.value" :groups="groups" :active-item="activeItem" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { EDITOR_DISCOUNTS } from '~/components/dashboard/stay-editor-discounts'
import { billingCadence } from '~/shared/memberships'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
const router = useRouter()
const level = useRouteLevel()
const { priceLabel } = useCatalogPrice(p.locationId, p.allOrganizationLocations)
const nightlyPrice = computed(() => p.product.value?.kind === 'stay' && p.form.variants.length === 1)
watchEffect(() => {
  if (nightlyPrice.value && level.child.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
const pageError = computed(() => p.loadError.value || p.organizationLocationsError.value || p.saveError.value || '')
// An offering at locations is priced at each of them. Only one with no location, such as an online consultation, has a price of its own.
const pricedByLocation = computed(() => !p.locationId.value && Boolean(p.product.value?.locations.length))
const priceLocations = computed(() => pricedByLocation.value ? p.allOrganizationLocations.value.filter(location => p.product.value?.locations.some(entry => entry.location_id === location.id)) : [])
const firstAmount = computed(() => !pricedByLocation.value && p.product.value?.variants.length === 1 ? p.sectionPath(`price/amounts/${encodeURIComponent(p.product.value.variants[0]!.id)}`) : null)
const groups = computed<EditorNavigationGroup[]>(() => [{
  id: 'prices',
  items: [
    ...(pricedByLocation.value ? [] : p.form.variants.map(variant => ({
      id: `price-${variant.id}`,
      get label() { return p.form.variants.length > 1 ? variant.name : p.locationId.value ? t('cms.amount') : t('cms.price') },
      get summary() { return variant.price_major ? `${variant.price_major} ${p.currency}${variant.billing.type === 'recurring' ? t('cms.every_value_1_3045b4', { value_1: billingCadence({ recurring_interval: variant.billing.interval, recurring_interval_count: variant.billing.interval_count }) }) : ''}` : p.form.variants.length === 1 && typeof p.product.value?.details.pricing_note === 'string' ? p.product.value.details.pricing_note : t('cms.no_price_set') },
      to: p.sectionPath(`price/amounts/${encodeURIComponent(variant.id)}`),
    }))),
    ...priceLocations.value.map(location => ({
      id: `location-${location.id}`,
      get label() { return t('cms.price_at_value_1', { value_1: location.title }) },
      get summary() { return `${p.product.value ? priceLabel(p.product.value, true, location.id) || t('cms.no_price_set') : ''}${location.status === 'active' ? '' : t('cms.location_inactive')}` },
      to: router.resolve({ path: level.path.value, query: { ...route.query, location_id: location.id } }).fullPath,
    })),
  ],
}])
const activeItem = computed(() => typeof route.params.product_variant_id === 'string' ? `price-${route.params.product_variant_id}` : null)
</script>
