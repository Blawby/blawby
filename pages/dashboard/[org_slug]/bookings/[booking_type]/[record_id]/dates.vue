<template>
  <!-- Airbnb's Change reservation: the dates, who is coming and the price, saved once. -->
  <!-- Once a later check-out is saved, the host is asked what the added nights add to the total: suggested, theirs to change. -->
  <DashboardLeafPanel
    v-if="asked"
    id="booking-extension"
    :title="asked.title"
    :lead="asked.lead"
    :saving="saving"
    :disabled="asked.kind === 'total' && (askedMinor === null || (asked.amount === null && askedMinor === asked.total))"
    :save-label="asked.kind === 'monthly' ? $t('cms.done') : askedMinor !== null && askedMinor !== asked.total ? $t('cms.add_value_1', { value_1: money(askedMinor - asked.total) }) : $t('cms.save')"
    :cancel-label="asked.kind === 'monthly' ? undefined : $t('cms.not_now')"
    :desktop-cancel="asked.kind !== 'monthly'"
    :error="failure"
    data-testid="stay-extension"
    @save="answer()"
  >
    <UFormField v-if="asked.kind === 'total'" :label="$t('cms.stay_total_value_1', { value_1: currency })" :error="askedAmount && 'error' in askedAmount ? askedAmount.error : undefined" required>
      <UInput v-model="askedTotal" inputmode="decimal" class="w-full" data-testid="stay-extension-total" />
    </UFormField>
  </DashboardLeafPanel>
  <DashboardLeafPanel
    v-else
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
import { formatMinorAmount, majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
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

const money = (minor: number) => formatMinorAmount(minor, currency.value!, locale.value)
// What a later check-out added, asked once its dates are saved: a stay priced by its total is offered its total with the added nights' worth,
// or, when the home has no price for one of them, its total as it is; at a monthly rate the total already followed, which is stated.
// It names the version the dates save made: a save by someone else since then is refused, not overwritten.
const asked = ref<{ kind: 'total' | 'monthly'; title: string; lead: string; version: number; total: number; amount: number | null } | null>(null)
const askedTotal = ref('')
const askedAmount = computed<{ minor: number } | { error: string } | null>(() => {
  if (!asked.value || asked.value.kind !== 'total' || !currency.value) return null
  try { return { minor: majorAmountToMinor(askedTotal.value.trim(), currency.value) } } catch (cause) { return { error: getErrorMessage(cause, t('cms.enter_a_valid_stay_total')) } }
})
const askedMinor = computed(() => askedAmount.value && 'minor' in askedAmount.value ? askedAmount.value.minor : null)
const leave = () => navigateTo(level.to.value ?? level.path.value)

function ask(extension: { nights: number; amount_minor: number | null }) {
  const stay = b.stayChange.stay.value
  if (!stay || !currency.value) throw new Error(t('cms.the_stay_is_not_loaded'))
  const count = extension.nights
  if (stay.monthly_rate_minor !== null) {
    const amount = money(extension.amount_minor!)
    asked.value = { kind: 'monthly', title: t('cms.this_extension_adds_value_1', { value_1: amount }), version: stay.version, total: stay.total_minor, amount: extension.amount_minor,
      lead: t('cms.extension_monthly_total_now', { rate: money(stay.monthly_rate_minor), total: money(stay.total_minor), amount, count }, count) }
    return
  }
  asked.value = extension.amount_minor === null
    ? { kind: 'total', title: t('cms.add_an_amount_for_this_extension'), version: stay.version, lead: t('cms.extension_nights_unpriced', { count }, count), total: stay.total_minor, amount: null }
    : { kind: 'total', title: t('cms.add_value_1_for_this_extension', { value_1: money(extension.amount_minor) }), version: stay.version, total: stay.total_minor, amount: extension.amount_minor,
        lead: t('cms.extension_total_before', { total: money(stay.total_minor), count }, count) }
  askedTotal.value = minorAmountToMajor(stay.total_minor + (extension.amount_minor ?? 0), currency.value)
}

async function answer() {
  const stay = b.stayChange.stay.value
  if (saving.value || !asked.value || !stay) return
  if (asked.value.kind === 'monthly' || askedMinor.value === asked.value.total) return leave()
  if (askedMinor.value === null) return
  saving.value = true
  failure.value = ''
  try {
    await b.stayChange.save({ version: asked.value.version, check_in_date: stay.check_in_date, check_out_date: stay.check_out_date, adults: stay.adults, children: stay.children, total_minor: askedMinor.value })
    await leave()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_reservation_could_not_be_changed'))
  } finally {
    saving.value = false
  }
}

async function save(overbooking = false) {
  if (saving.value || !edited.value) return
  saving.value = true
  failure.value = ''
  overlap.value = null
  try {
    const extension = await b.stayChange.save({ ...edited.value, ...(overbooking ? { overbooking: true as const } : {}) })
    if (extension && extension.amount_minor !== 0) ask(extension)
    else await leave()
  } catch (cause) {
    overlap.value = stayOverlap(cause, locale.value)
    if (!overlap.value) failure.value = getErrorMessage(cause, t('cms.the_reservation_could_not_be_changed'))
  } finally {
    saving.value = false
  }
}
</script>
