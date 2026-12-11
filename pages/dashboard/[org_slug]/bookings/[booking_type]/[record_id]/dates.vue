<template>
  <!-- Airbnb's Change reservation: the dates, who is coming and the price, saved once. -->
  <DashboardLeafPanel
    id="booking-dates"
    :title="$t('cms.change_dates_guests_and_price')"
    :saving="saving"
    :disabled="!draft || !dirty || draft.check_out_date <= draft.check_in_date || draft.adults < 1 || totalMinor === null"
    :save-label="$t('cms.save')"
    :error="failure"
    @save="save()"
  >
    <template v-if="draft">
      <UFormField :label="$t('cms.check_in')" required>
        <UInput v-model="draft.check_in_date" type="date" class="w-full" />
      </UFormField>
      <UFormField :label="$t('cms.checkout')" required>
        <UInput v-model="draft.check_out_date" type="date" class="w-full" />
      </UFormField>
      <UFormField :label="$t('cms.adults')" required>
        <UInputNumber v-model="draft.adults" :min="1" class="w-full" />
      </UFormField>
      <UFormField :label="$t('cms.children')">
        <UInputNumber v-model="draft.children" :min="0" class="w-full" />
      </UFormField>
      <template v-if="currency">
        <!-- A total, or for a stay of 28 nights or more a monthly rate whose total follows the dates. -->
        <URadioGroup v-model="draft.pricing" :legend="$t('cms.priced_by')" :items="[{ value: 'total', label: $t('payment.stay_total') }, { value: 'monthly', label: $t('cms.monthly_rate') }]" orientation="horizontal" color="neutral" data-testid="stay-pricing" />
        <UFormField v-if="draft.pricing === 'total'" :label="$t('cms.stay_total_value_1', { value_1: currency })" :error="total && 'error' in total ? total.error : undefined" required>
          <UInput v-model="draft.total" inputmode="decimal" class="w-full" data-testid="stay-total-input" />
        </UFormField>
        <UFormField v-else :label="`${$t('cms.monthly_rate')} (${currency})`" :help="$t('cms.monthly_rate_due_on_the_1st')" :error="total && 'error' in total ? total.error : undefined" required>
          <UInput v-model="draft.monthly_rate" inputmode="decimal" class="w-full" data-testid="stay-monthly-rate-input" />
        </UFormField>
      </template>
    </template>
    <!-- Held nights refuse the save and name the stays on them; the host may keep it, overbooked. -->
    <UAlert v-if="overlap" ref="overlapAlert" tabindex="-1" class="mt-5" color="warning" variant="soft" icon="i-lucide-triangle-alert" data-testid="stay-overlap" :title="$t('cms.these_nights_are_already_held_by_this_stay_would_be_overbooked')">
      <template #description>
        <ul class="list-disc pl-5"><li v-for="held in overlap" :key="held">{{ held }}</li></ul>
        <UButton class="mt-3" color="warning" :label="$t('cms.save_anyway')" :loading="saving" @click="save(true)" />
      </template>
    </UAlert>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { getErrorMessage } from '~/utils/errors'
import { isCurrencyCode } from '~/shared/currencies'
import { majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const b = inject(bookingEditorKey)!
const level = useRouteLevel()
const currency = computed(() => { const code = b.stayChange.currency.value; return code && isCurrencyCode(code) ? code : null })
const draft = ref<{ version: number; check_in_date: string; check_out_date: string; adults: number; children: number; pricing: 'total' | 'monthly'; total: string; monthly_rate: string } | null>(null)
// The step opens on the stay as it is; it is read once, when the stay and its currency arrive.
watch([b.stayChange.stay, currency], ([stay, code]) => {
  if (stay && code && !draft.value) draft.value = { version: stay.version, check_in_date: stay.check_in_date, check_out_date: stay.check_out_date, adults: stay.adults, children: stay.children,
    pricing: stay.monthly_rate_minor === null ? 'total' : 'monthly', total: minorAmountToMajor(stay.total_minor, code), monthly_rate: stay.monthly_rate_minor === null ? '' : minorAmountToMajor(stay.monthly_rate_minor, code) }
}, { immediate: true })
// The amount the stay is priced by as the host typed it, in minor units, or why it is not an amount.
const total = computed<{ minor: number } | { error: string } | null>(() => {
  if (!draft.value || !currency.value) return null
  const monthly = draft.value.pricing === 'monthly'
  try {
    const minor = majorAmountToMinor((monthly ? draft.value.monthly_rate : draft.value.total).trim(), currency.value)
    return monthly && minor <= 0 ? { error: t('cms.enter_a_valid_stay_total') } : { minor }
  } catch (cause) { return { error: getErrorMessage(cause, t('cms.enter_a_valid_stay_total')) } }
})
const totalMinor = computed(() => total.value && 'minor' in total.value ? total.value.minor : null)
// Only the amount the stay is priced by is sent: a rate has its total computed, and a total replaces a rate.
const priced = (monthly: boolean, amount: number) => monthly ? { monthly_rate_minor: amount } : { total_minor: amount }
const edited = computed(() => draft.value && totalMinor.value !== null ? { version: draft.value.version, check_in_date: draft.value.check_in_date, check_out_date: draft.value.check_out_date, adults: draft.value.adults, children: draft.value.children, ...priced(draft.value.pricing === 'monthly', totalMinor.value) } : null)
const dirty = computed(() => {
  const stay = b.stayChange.stay.value
  return JSON.stringify(edited.value) !== JSON.stringify(stay && { version: stay.version, check_in_date: stay.check_in_date, check_out_date: stay.check_out_date, adults: stay.adults, children: stay.children, ...priced(stay.monthly_rate_minor !== null, stay.monthly_rate_minor ?? stay.total_minor) })
})
const saving = ref(false)
const failure = ref('')
const overlap = ref<string[] | null>(null)
// The refusal appears under the form's last field: it is brought into view and read, and its override is the next control.
const overlapAlert = useTemplateRef<{ $el: HTMLElement }>('overlapAlert')
watch(overlap, async (held) => {
  if (!held) return
  await nextTick()
  overlapAlert.value?.$el.scrollIntoView({ block: 'center' })
  overlapAlert.value?.$el.focus({ preventScroll: true })
})
// The refusal named the stays on the nights it was sent with: other nights withdraw it and Save anyway.
watch(() => [draft.value?.check_in_date, draft.value?.check_out_date], () => { overlap.value = null })

async function save(overbooking = false) {
  if (saving.value || !edited.value) return
  saving.value = true
  failure.value = ''
  overlap.value = null
  try {
    await b.stayChange.save({ ...edited.value, ...(overbooking ? { overbooking: true as const } : {}) })
    await navigateTo(level.to.value ?? level.path.value)
  } catch (cause) {
    overlap.value = stayOverlap(cause, locale.value)
    if (!overlap.value) failure.value = getErrorMessage(cause, t('cms.the_reservation_could_not_be_changed'))
  } finally {
    saving.value = false
  }
}
</script>
