<template>
  <DashboardLeafPanel
    id="product-amount"
    :title="p.locationId.value ? priceLocation ? $t('cms.price_at_value_1', { value_1: priceLocation.title }) : $t('cms.price') : p.form.variants.length === 1 ? $t('cms.price') : variant?.name ?? ''"
    :lead="p.locationId.value ? priceLocation ? $t('cms.set_the_price_at_value_1', { value_1: priceLocation.title }) : undefined : p.form.variants.length === 1 ? $t('cms.set_an_amount_or_use_price_wording_such_as_value_1_leave', { value_1: priceExample }) : undefined"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value || Boolean(priceScopeError)"
    :save-label="p.saveLabel.value"
    :error="p.loadError.value || priceScopeError || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.save(level.to.value ?? undefined)"
  >
    <UButton v-if="p.saveError.value" :label="$t('cms.use_saved_details')" color="neutral" variant="outline" :disabled="p.saving.value" class="mb-5" @click="p.revert()" />
    <div v-if="variant && !priceScopeError" class="space-y-5">
      <UFormField :label="$t('cms.amount_value_1', { value_1: p.currency })">
        <UInput v-model="variant.price_major" inputmode="decimal" autofocus class="w-full" data-testid="product-price" />
      </UFormField>
      <!-- Something not booked can be sold as a membership: Stripe charges the amount again every period until it is cancelled. -->
      <UFormField v-if="billingChoices.length > 1" :label="$t('cms.charged')" :description="variant.billing.type === 'recurring' ? $t('cms.bought_as_a_membership_on_your_website_with_no_date_to_book') : undefined">
        <URadioGroup :model-value="billingKey(variant.billing)" :items="billingChoices" data-testid="product-price-billing" @update:model-value="value => variant!.billing = billingChoices.find(choice => choice.value === value)!.billing" />
      </UFormField>
      <UFormField v-if="p.form.kind !== 'stay' && p.form.variants.length === 1" :label="p.locationId.value ? $t('cms.price_wording_all_locations') : $t('cms.price_wording')" :hint="$t('cms.optional')">
        <UInput :model-value="p.textValue(priceWording)" :placeholder="priceExample" class="w-full" @update:model-value="p.setDetail(priceWording, $event)" />
      </UFormField>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { allProductDetailFields } from '~/shared/product-details'
import { MEMBERSHIP_KINDS, billingCadence } from '~/shared/memberships'
import type { PriceBilling } from '~/shared/prices'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
const level = useRouteLevel()
const variant = computed(() => p.form.variants.find(entry => entry.id === String(route.params.product_variant_id)) ?? null)
const priceLocation = computed(() => p.allOrganizationLocations.value.find(location => location.id === p.locationId.value) ?? null)
const priceScopeError = computed(() => p.locationId.value ? p.organizationLocationsError.value || (!priceLocation.value ? t('cms.the_price_location_could_not_be_loaded') : '') : '')
const priceExample = computed(() => p.form.kind === 'dish' ? 'Market price' : 'Price on request')
const priceWording = computed(() => (allProductDetailFields(registryLocale.value).find(field => field.key === 'pricing_note')!))

// Only an offering taken with no booking — an experience, practice area or restaurant offer — can be a membership; a booked one is paid once per booking.
const billingKey = (billing: PriceBilling) => billing.type === 'one_time' ? 'one_time' : `${billing.interval}:${billing.interval_count}`
const billingChoices = computed(() => {
  const product = p.product.value
  if (!product || !variant.value || product.booking || product.order_url || !(MEMBERSHIP_KINDS as readonly string[]).includes(product.kind)) return []
  const choices: Array<{ value: string; label: string; billing: PriceBilling }> = [
    { value: 'one_time', get label() { return t('cms.once') }, billing: { type: 'one_time' } },
    { value: 'month:1', get label() { return t('cms.every_month') }, billing: { type: 'recurring', interval: 'month', interval_count: 1 } },
  ]
  const loaded = variant.value.loaded_billing
  if (!choices.some(choice => choice.value === billingKey(loaded)) && loaded.type === 'recurring') {
    choices.push({ value: billingKey(loaded), get label() { return t('cms.every_value_1', { value_1: billingCadence({ recurring_interval: loaded.interval, recurring_interval_count: loaded.interval_count }) }) }, billing: loaded })
  }
  return choices
})

watchEffect(() => {
  if (p.product.value && !p.loadError.value && !variant.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.price_not_found') } }))
})
</script>
