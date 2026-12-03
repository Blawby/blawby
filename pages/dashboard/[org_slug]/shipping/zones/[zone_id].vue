<template>
  <!--
    One shipping zone: the countries it covers and the rates buyers choose
    from, each a price for a weight band or for orders over an amount.
  -->
  <DashboardLeafPanel id="shipping-zone" :title="creating ? $t('cms.add_zone') : form.name || $t('cms.shipping_zone')" :lead="$t('cms.buyers_choose_one_rate_at_checkout_weight_is_the_order_s_packed')"
    :saving="saving" :disabled="saving || Boolean(invalid)" :error="error || (touched && invalid) || ''" :save-label="$t('cms.save')" @save="save" @cancel="reset">
    <!-- What is missing shows once the owner starts typing, not on a form they have only opened. -->
    <div class="space-y-6" @input="touched = true">
      <UFormField :label="$t('cms.zone_name')" :description="$t('cms.your_name_for_these_countries_such_as_southeast_asia')"><UInput v-model="form.name" maxlength="100" class="w-full" /></UFormField>
      <UFormField :label="$t('cms.countries')" :description="$t('cms.two_letter_codes_separated_by_commas_such_as_la_vn_kh')">
        <UInput v-model="form.countries" class="w-full uppercase" />
      </UFormField>
      <section :aria-label="$t('cms.rates')" class="space-y-3">
        <h2 class="text-sm font-semibold text-muted">{{ $t('cms.rates') }}</h2>
        <fieldset v-for="(rate, index) in form.rates" :key="index" class="space-y-4 rounded-xl p-4 ring-1 ring-default">
          <legend class="sr-only">{{ $t('cms.rate_value_1', { value_1: index + 1 }) }}</legend>
          <div class="flex items-end gap-3">
            <UFormField :label="$t('cms.rate_name')" :description="$t('cms.what_buyers_choose_at_checkout_such_as_express')" class="min-w-0 flex-1"><UInput v-model="rate.name" class="w-full" /></UFormField>
            <UButton color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="$t('cms.remove_value_1', { value_1: rate.name || $t('cms.rate_value_1_dbdfe4', { value_1: index + 1 }) })" @click="form.rates.splice(index, 1)" />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <UFormField :label="$t('cms.price')"><UInput v-model="rate.amount" inputmode="decimal" class="w-full"><template #trailing><span class="text-sm text-muted">{{ currency }}</span></template></UInput></UFormField>
            <UFormField :label="$t('cms.delivery_days')" :hint="$t('cms.optional')" :description="$t('cms.a_number_or_a_range_such_as_7_14')"><UInput v-model="rate.days" class="w-full" /></UFormField>
            <UFormField :label="$t('cms.from_weight')" :hint="$t('cms.optional')"><UInput v-model="rate.min_kg" inputmode="decimal" class="w-full"><template #trailing><span class="text-sm text-muted">{{ $t('cms.kg') }}</span></template></UInput></UFormField>
            <UFormField :label="$t('cms.under_weight')" :hint="$t('cms.optional')"><UInput v-model="rate.max_kg" inputmode="decimal" class="w-full"><template #trailing><span class="text-sm text-muted">{{ $t('cms.kg') }}</span></template></UInput></UFormField>
            <UFormField :label="$t('cms.orders_over')" :hint="$t('cms.optional')" :description="$t('cms.offered_only_when_the_order_total_is_at_least_this_amount')"><UInput v-model="rate.min_subtotal" inputmode="decimal" class="w-full"><template #trailing><span class="text-sm text-muted">{{ currency }}</span></template></UInput></UFormField>
          </div>
        </fieldset>
        <UButton color="neutral" variant="link" class="px-0" @click="form.rates.push(blankRate())">{{ $t('cms.add_rate') }}</UButton>
      </section>
      <UButton v-if="!creating" color="error" variant="outline" :loading="deleting" @click="remove">{{ $t('cms.delete_zone') }}</UButton>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
import type { ShippingZoneView } from '~/composables/useShippingSettings'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.shipping_zone_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
const dashboardApi = useDashboardApi()
const dashboard = useDashboardOrganization()
const shippingPath = computed(() => `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/shipping`)
const { data, refresh, error: settingsError } = await useShippingSettings()
const zoneId = computed(() => String(route.params.zone_id))
const creating = computed(() => zoneId.value === 'new')
const zone = computed(() => data.value?.zones.find(entry => entry.id === zoneId.value) ?? null)
const currency = computed(() => dashboard.organization.value?.default_currency ?? '')
// A failed read is that failure, not a missing zone.
if (settingsError.value) throw createError({ statusCode: 500, statusMessage: getErrorMessage(settingsError.value, t('cms.shipping_settings_could_not_be_read')) })
if (!creating.value && !zone.value) throw createError({ statusCode: 404, get statusMessage() { return t('cms.shipping_zone_not_found') } })

type RateForm = { id: string | null; name: string; amount: string; min_kg: string; max_kg: string; min_subtotal: string; days: string }
const blankRate = (): RateForm => ({ id: null, name: '', amount: '', min_kg: '', max_kg: '', min_subtotal: '', days: '' })
const form = reactive({ name: '', countries: '', rates: [] as RateForm[] })
const kg = (grams: number | null) => grams === null ? '' : String(grams / 1000)
// Either bound may stand alone: "7" is exactly 7 days, "7-14" a range, "7-" at least 7, "-14" at most 14.
function deliveryDays(min: number | null, max: number | null) {
  if (min !== null && min === max) return String(min)
  return min === null && max === null ? '' : `${min ?? ''}-${max ?? ''}`
}
const touched = ref(false)
function reset() {
  error.value = ''
  touched.value = false
  const saved = zone.value
  form.name = saved?.name ?? ''
  form.countries = saved?.countries.join(', ') ?? ''
  form.rates = saved ? saved.rates.map(rate => ({ id: rate.id, name: rate.name, amount: minorAmountToMajor(rate.amount, rate.currency ?? currency.value), min_kg: kg(rate.min_weight_grams), max_kg: kg(rate.max_weight_grams),
    min_subtotal: rate.min_subtotal === null ? '' : minorAmountToMajor(rate.min_subtotal, rate.currency ?? currency.value),
    days: deliveryDays(rate.delivery_days_min, rate.delivery_days_max) })) : [blankRate()]
}
const error = ref('')
// A refresh that failed leaves no zone to read: the draft stays rather than resetting to blank.
watch(zone, () => { if (!settingsError.value) reset() }, { immediate: true })

function grams(value: string) {
  if (!value.trim()) return null
  const parsed = Number(value)
  // Checked after conversion: 1e308 kg is no whole number of grams, and would otherwise be sent as "no limit".
  const converted = Math.round(parsed * 1000)
  if (!Number.isSafeInteger(converted) || converted < 0) throw new Error(t('cms.weights_are_positive_numbers_of_kilograms'))
  return converted
}
function payload() {
  const countries = form.countries.split(',').map(value => value.trim().toUpperCase()).filter(Boolean)
  if (!form.name.trim()) throw new Error(t('cms.name_the_zone'))
  if (!countries.length || countries.some(code => !/^[A-Z]{2}$/u.test(code))) throw new Error(t('cms.list_two_letter_country_codes'))
  const rates = form.rates.filter(rate => rate.name.trim() || rate.amount.trim()).map(rate => {
    if (!rate.name.trim()) throw new Error(t('cms.name_every_rate'))
    const days = rate.days.trim() ? /^(\d{1,3})?\s*(-)?\s*(\d{1,3})?$/u.exec(rate.days.trim()) : null
    // Two bounds are a range only with a hyphen between them: "7 14" is not read as 7–14.
    if (rate.days.trim() && (!days || (!days[1] && !days[3]) || (days[1] && days[3] && !days[2]))) throw new Error(t('cms.delivery_days_are_a_number_or_a_range_such_as_7_14'))
    if (days && [days[1], days[3]].some(bound => bound && Number(bound) > 365)) throw new Error(t('cms.delivery_days_are_at_most_365'))
    return { ...(rate.id ? { id: rate.id } : {}), name: rate.name.trim(), amount: majorAmountToMinor(rate.amount.trim(), currency.value), min_weight_grams: grams(rate.min_kg), max_weight_grams: grams(rate.max_kg),
      min_subtotal: rate.min_subtotal.trim() ? majorAmountToMinor(rate.min_subtotal.trim(), currency.value) : null,
      delivery_days_min: days?.[1] ? Number(days[1]) : null, delivery_days_max: days?.[3] ? Number(days[3]) : days?.[1] && !days[2] ? Number(days[1]) : null }
  })
  const locationId = creating.value ? String(route.query.location_id ?? '') : zone.value!.location_id
  if (!locationId) throw new Error(t('cms.choose_the_location_this_zone_ships_from'))
  // A replacement names the revision it was edited from, so it cannot drop a rate another editor added meanwhile.
  return { location_id: locationId, name: form.name.trim(), countries, rates, ...(creating.value ? {} : { updated_at: zone.value!.updated_at }) }
}
const invalid = computed(() => { try { payload(); return null } catch (cause) { return getErrorMessage(cause, t('cms.check_the_zone')) } })

const saving = ref(false)
const deleting = ref(false)
const isZone = (value: unknown): value is { zone: ShippingZoneView } => isRecord(value) && isRecord(value.zone) && typeof value.zone.id === 'string'
  && typeof value.zone.location_id === 'string' && typeof value.zone.name === 'string' && typeof value.zone.updated_at === 'string' && Array.isArray(value.zone.countries) && Array.isArray(value.zone.rates)
async function save() {
  saving.value = true
  error.value = ''
  try {
    const { zone: saved } = await dashboardApi(creating.value ? '/api/dashboard/shipping/zones' : `/api/dashboard/shipping/zones/${encodeURIComponent(zoneId.value)}`,
      { method: creating.value ? 'POST' : 'PUT', body: payload(), validate: isZone })
    // The response is the zone as stored. It replaces the settings read before the new zone's own page opens, which looks it up there.
    const settings = data.value!
    data.value = { ...settings, zones: settings.zones.some(entry => entry.id === saved.id) ? settings.zones.map(entry => entry.id === saved.id ? saved : entry) : [...settings.zones, saved] }
    // A new zone leaves create mode: a retry edits it rather than creating it again.
    if (creating.value) await navigateTo(`${shippingPath.value}/zones/${encodeURIComponent(saved.id)}`, { replace: true })
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_zone_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}
async function remove() {
  deleting.value = true
  error.value = ''
  try {
    await dashboardApi(`/api/dashboard/shipping/zones/${encodeURIComponent(zoneId.value)}`, { method: 'DELETE', validate: (body): body is { success: true } => isRecord(body) && body.success === true })
    await refresh()
    await navigateTo(shippingPath.value, { replace: true })
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_zone_could_not_be_deleted'))
  } finally {
    deleting.value = false
  }
}
</script>
