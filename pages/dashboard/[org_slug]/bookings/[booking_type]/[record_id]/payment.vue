<template>
  <!-- Money the host received or refunded outside Blawby, recorded on the stay. Nothing moves. -->
  <DashboardLeafPanel
    id="booking-payment"
    :title="$t('cms.record_a_payment')"
    :lead="$t('cms.money_you_received_or_refunded_outside_blawby_recording_it_moves_no_money')"
    :saving="saving"
    :disabled="!draft.amount.trim() || !draft.paid_on || (months !== null && !draft.period_start)"
    :save-label="$t('cms.record_payment')"
    :error="failure"
    @save="record"
  >
    <UFormField v-if="months" :label="$t('cms.for')" required>
      <USelect v-model="draft.period_start" :items="months" class="w-full" @update:model-value="fillOutstanding" />
    </UFormField>
    <UFormField :label="$t('cms.amount_value_1', { value_1: b.stayPayment.currency.value ?? '' })" :description="$t('cms.negative_for_a_refund')" required>
      <UInput v-model="draft.amount" inputmode="decimal" class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.method')" required>
      <USelect v-model="draft.method" :items="methods" class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.date')" required>
      <UInput v-model="draft.paid_on" type="date" class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.reference')">
      <UInput v-model="draft.reference" class="w-full" />
    </UFormField>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { stayPaymentMethodLabels, type StayPaymentMethod } from '~/shared/bookings'
import { getErrorMessage } from '~/utils/errors'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { formatCalendarDate } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const b = inject(bookingEditorKey)!
const level = useRouteLevel()
const methods = computed(() => Object.entries(stayPaymentMethodLabels(interfaceLocale.value)).map(([value, label]) => ({ value, label })))
const draft = reactive({ amount: '', method: 'cash' as StayPaymentMethod, paid_on: b.stayPayment.today(), reference: '', period_start: '', idempotency_key: crypto.randomUUID() })
const currency = computed(() => {
  const code = b.stayPayment.currency.value
  return code && isCurrencyCode(code) ? code : null
})
/** A stay paid monthly: each month with what is left of it; the receipt opens on the first one not paid. */
const months = computed(() => {
  const periods = b.stayPayment.months.value
  const code = currency.value
  if (!periods || !code) return null
  return [...periods.map(period => ({
    value: period.period_start,
    get label() { return t('cms.value_1_value_2_left', { value_1: formatCalendarDate(period.period_start, interfaceLocale.value), value_2: formatMinorAmount(Math.max(period.amount_minor - period.paid_minor, 0), code, interfaceLocale.value) }) },
  })),
  // One transfer covering several months, as Baselane and Zillow's rent ledgers take it: it pays the oldest months first.
  { value: WHOLE_STAY, get label() { return t('cms.whole_stay_oldest_months_first_value_1_left', { value_1: formatMinorAmount(outstanding(periods), code, interfaceLocale.value) }) } }]
})
const WHOLE_STAY = 'whole-stay'
const outstanding = (periods: NonNullable<typeof b.stayPayment.months.value>) => periods.reduce((sum, period) => sum + Math.max(period.amount_minor - period.paid_minor, 0), 0)
function fillOutstanding(start: string) {
  const periods = b.stayPayment.months.value
  if (!periods || !currency.value) return
  if (start === WHOLE_STAY) { draft.amount = minorAmountToMajor(outstanding(periods), currency.value); return }
  const period = periods.find(entry => entry.period_start === start)
  if (period) draft.amount = minorAmountToMajor(Math.max(period.amount_minor - period.paid_minor, 0), currency.value)
}
const firstOpen = b.stayPayment.months.value?.find(period => period.status !== 'paid')
if (firstOpen) {
  draft.period_start = firstOpen.period_start
  fillOutstanding(firstOpen.period_start)
}
const saving = ref(false)
const failure = ref('')

async function record() {
  if (saving.value) return
  saving.value = true
  failure.value = ''
  try {
    // A receipt for the whole stay names no month; the ledger applies it to the oldest months first.
    await b.stayPayment.record({ ...draft, period_start: draft.period_start === WHOLE_STAY ? '' : draft.period_start })
    await navigateTo(level.to.value ?? level.path.value)
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_payment_could_not_be_recorded'))
  } finally {
    saving.value = false
  }
}
</script>
