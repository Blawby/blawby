<template>
  <DashboardLeafPanel id="new-stay" :title="title" :save-label="action" :saving="saving" :disabled="Boolean(loadError) || Boolean(formError)" :error="actionError || loadError || ''" @cancel="reset" @save="commit()">
    <UForm v-if="!loadError" :state="draft" :disabled="saving || Boolean(draft.attempt)" class="space-y-6" @submit="commit()">
      <fieldset class="space-y-5">
        <p v-if="suppliedHome && home" class="text-base text-highlighted">{{ home.internal_name }} · {{ home.timezone }}</p>
        <UFormField v-else :label="$t('cms.home')" name="product_id" required>
          <USelect v-model="draft.product_id" :items="homeItems" :placeholder="$t('cms.choose_a_home')" :aria-label="$t('cms.home')" class="w-full" />
        </UFormField>
      </fieldset>
      <fieldset class="space-y-5">
        <legend class="mb-5 text-lg font-semibold text-highlighted">{{ $t('cms.dates') }}</legend>
        <p v-if="home" class="text-sm text-muted">{{ home.internal_name }} · {{ home.timezone }}</p>
        <UFormField :label="$t('cms.check_in')" name="check_in_date" required><UInput v-model="draft.check_in_date" type="date" class="w-full" /></UFormField>
        <UFormField :label="$t('cms.checkout')" name="check_out_date" required><UInput v-model="draft.check_out_date" type="date" :min="draft.check_in_date || undefined" class="w-full" /></UFormField>
        <UFormField :label="$t('cms.arrival_time')" name="arrival_time"><UInput v-model="draft.arrival_time" type="time" class="w-full" /></UFormField>
      </fieldset>
      <fieldset class="space-y-5">
        <legend class="mb-5 text-lg font-semibold text-highlighted">{{ $t('cms.guest') }}</legend>
        <UFormField :label="$t('cms.name')" name="guest_name" required><UInput v-model="draft.guest_name" :maxlength="200" autocomplete="name" class="w-full" /></UFormField>
        <UFormField :label="$t('cms.email')" name="guest_email" :hint="$t('cms.optional')"><UInput v-model="draft.guest_email" type="email" :maxlength="254" autocomplete="email" class="w-full" /></UFormField>
        <UFormField :label="$t('cms.phone')" name="guest_phone"><UInput v-model="draft.guest_phone" type="tel" placeholder="+66812345678" :maxlength="40" autocomplete="tel" class="w-full" /></UFormField>
        <div class="grid gap-5 sm:grid-cols-3">
          <UFormField :label="$t('cms.adults')" name="adults" required><UInputNumber v-model="draft.adults" :min="1" :max="home?.max_guests ?? 99" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.children')" name="children"><UInputNumber v-model="draft.children" :min="0" :max="home?.max_guests ?? 99" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.infants')" name="infants"><UInputNumber v-model="draft.infants" :min="0" :max="99" class="w-full" /></UFormField>
        </div>
        <p v-if="home" class="text-sm text-muted">{{ $t('cms.sleeps_up_to_value_1_guests_excluding_infants', { value_1: home.max_guests }) }}</p>
      </fieldset>
      <fieldset v-if="home" class="space-y-5">
        <legend class="mb-5 text-lg font-semibold text-highlighted">{{ $t('cms.total') }}</legend>
        <!-- A total, or for a stay of 28 nights or more a monthly rate whose total is computed. -->
        <URadioGroup v-model="draft.pricing" :legend="$t('cms.priced_by')" :items="[{ value: 'total', label: $t('payment.stay_total') }, { value: 'monthly', label: $t('cms.monthly_rate') }]" orientation="horizontal" color="neutral" data-testid="stay-pricing" />
        <UFormField v-if="draft.pricing === 'total'" :label="$t('cms.stay_total_value_1', { value_1: home.currency })" name="total" required><UInput v-model="draft.total" inputmode="decimal" class="w-full" /></UFormField>
        <UFormField v-else :label="`${$t('cms.monthly_rate')} (${home.currency})`" name="monthly_rate" :help="$t('cms.monthly_rate_due_on_the_1st')" required><UInput v-model="draft.monthly_rate" inputmode="decimal" class="w-full" data-testid="stay-monthly-rate-input" /></UFormField>
        <UFormField :label="$t('cms.private_note')" name="private_notes" :help="$t('cms.only_your_team_sees_this')"><UTextarea v-model="draft.private_notes" :maxlength="2000" class="w-full" /></UFormField>
        <USwitch v-model="draft.record_payment" :label="$t('cms.record_a_payment_already_received')" />
        <template v-if="draft.record_payment">
          <p class="text-sm text-muted">{{ $t('cms.record_money_you_received_outside_blawby_this_does_not_charge_your_guest') }}</p>
          <UFormField :label="$t('cms.amount_received_value_1', { value_1: home.currency })" name="payment_amount" required><UInput v-model="draft.payment_amount" inputmode="decimal" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.method')" name="payment_method" required><USelect v-model="draft.payment_method" :items="paymentMethods" :placeholder="$t('cms.choose_a_method')" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.date_received')" name="payment_date" required><UInput v-model="draft.payment_date" type="date" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.reference')" name="payment_reference"><UInput v-model="draft.payment_reference" :maxlength="200" class="w-full" /></UFormField>
        </template>
      </fieldset>
      <p v-if="formError" role="status" class="text-sm text-error">{{ formError }}</p>
    </UForm>
    <!-- Held nights refuse the save and name the stays on them; the host may keep it, overbooked. -->
    <UAlert v-if="overlap" ref="overlapAlert" tabindex="-1" class="mt-5" color="warning" variant="soft" icon="i-lucide-triangle-alert" data-testid="stay-overlap" :title="$t('cms.these_nights_are_already_held_by_this_stay_would_be_overbooked')">
      <template #description>
        <ul class="list-disc pl-5"><li v-for="held in overlap" :key="held">{{ held }}</li></ul>
        <UButton class="mt-3" color="warning" :label="$t('cms.add_anyway')" :loading="saving" @click="commit(true)" />
      </template>
    </UAlert>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import type { StayHome } from '~/server/domain/stays'
import { MAX_STAY_NIGHTS, STAY_PAYMENT_METHODS, stayPaymentMethodLabels, type StayPaymentMethod } from '~/shared/bookings'
import { isCurrencyCode } from '~/shared/currencies'
import { majorAmountToMinor } from '~/shared/prices'
import { isValidCalendarDate, isValidTimezone, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { toE164 } from '~/utils/phone'
import { ApiClientError } from '~/utils/api-clients'
import { getErrorMessage } from '~/utils/errors'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'today', back: 'dashboard-orgSlug', key: route => `stay-create:${String(route.params.org_slug)}:${String(route.query.product_id ?? '')}:${String(route.query.check_in_date ?? '')}:${String(route.query.check_out_date ?? '')}` })
const { title, action } = newRecordLabels('stay')
type Home = Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'currency' | 'timezone' | 'max_guests' | 'check_in_time'>
const route = useRoute()
const nuxtApp = useNuxtApp()
const realtime = useDashboardInvalidations()
const orgSlug = String(route.params.org_slug)
const api = useDashboardApi(computed(() => ({ orgSlug })))
const mutation = new AbortController()
onScopeDispose(() => mutation.abort())
const suppliedHome = typeof route.query.product_id === 'string' ? route.query.product_id : ''
const suppliedCheckIn = typeof route.query.check_in_date === 'string' ? route.query.check_in_date : ''
const suppliedCheckOut = typeof route.query.check_out_date === 'string' ? route.query.check_out_date : ''
const draftKey = `stay-create:${orgSlug}:${suppliedHome}:${suppliedCheckIn}:${suppliedCheckOut}`
const queryError = computed(() => {
  for (const [key, label] of [['product_id', 'home'], ['check_in_date', 'check-in date'], ['check_out_date', 'checkout date']] as const) {
    const value = route.query[key]
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) return t('cms.choose_one_value_1', { value_1: label })
    if (key !== 'product_id' && typeof value === 'string' && !isValidCalendarDate(value)) return t('cms.choose_a_valid_value_1', { value_1: label })
  }
  return null
})
const { data, error } = await useAsyncData(`stay-create-homes:${orgSlug}`, () => api('/api/dashboard/stay-homes', {
  validate: (value): value is { homes: Home[]; manage: boolean } => isRecord(value) && typeof value.manage === 'boolean' && Array.isArray(value.homes)
    && value.homes.every(home => isRecord(home) && typeof home.product_id === 'string' && Boolean(home.product_id) && typeof home.internal_name === 'string' && isCurrencyCode(home.currency) && typeof home.timezone === 'string' && isValidTimezone(home.timezone) && (home.check_in_time === null || typeof home.check_in_time === 'string') && Number.isInteger(home.max_guests) && Number(home.max_guests) > 0),
}))
const loadError = computed(() => queryError.value || (error.value ? getErrorMessage(error.value, t('cms.homes_could_not_be_loaded')) : !data.value ? t('cms.homes_could_not_be_loaded_81784c') : !data.value.manage ? t('cms.only_owners_and_admins_can_add_stays') : suppliedHome && !data.value.homes.some(home => home.product_id === suppliedHome) ? t('cms.that_home_is_not_available_in_this_organization') : !data.value.homes.length ? t('cms.add_a_home_in_catalog_before_recording_a_stay') : null))
function initialDraft() {
  return {
    product_id: suppliedHome, check_in_date: suppliedCheckIn, check_out_date: suppliedCheckOut, arrival_time: '',
    guest_name: '', guest_email: '', guest_phone: '', adults: 1 as number | undefined, children: 0 as number | undefined, infants: 0 as number | undefined,
    pricing: 'total' as 'total' | 'monthly', total: '', monthly_rate: '', private_notes: '', record_payment: false, payment_amount: '', payment_method: undefined as StayPaymentMethod | undefined, payment_date: '', payment_reference: '',
    key: crypto.randomUUID(), attempt: null as Record<string, unknown> | null,
  }
}
const draft = useState(draftKey, initialDraft)
const home = computed(() => data.value?.homes.find(home => home.product_id === draft.value.product_id))
const homeItems = computed(() => data.value?.homes.map(home => ({ label: home.internal_name, value: home.product_id })) ?? [])
watch(home, value => { if (value && (!draft.value.record_payment || !draft.value.payment_date)) draft.value.payment_date = localDateAt(new Date(), value.timezone) }, { immediate: true })
const paymentMethods = computed(() => STAY_PAYMENT_METHODS.map(value => ({ value, label: stayPaymentMethodLabels(locale.value)[value] })))
function amount(value: string): number {
  if (!home.value) throw new Error(t('cms.choose_a_home_bcb013'))
  return majorAmountToMinor(value.trim(), home.value.currency)
}
const validation = computed<{ home: string | null; dates: string | null; guest: string | null; total: string | null }>(() => {
  const value = draft.value
  const dates = !isValidCalendarDate(value.check_in_date) || !isValidCalendarDate(value.check_out_date) ? 'Choose check-in and checkout dates.'
    : value.check_out_date <= value.check_in_date ? 'Checkout must be after check-in.'
    : (Date.parse(`${value.check_out_date}T00:00:00Z`) - Date.parse(`${value.check_in_date}T00:00:00Z`)) / 86_400_000 > MAX_STAY_NIGHTS ? `A stay is at most ${MAX_STAY_NIGHTS} nights.`
    : value.arrival_time && !/^\d{2}:\d{2}$/.test(value.arrival_time) ? 'Choose a valid arrival time.' : null
  const validCount = (count: number | undefined, minimum: number) => typeof count === 'number' && Number.isInteger(count) && count >= minimum && count <= 99
  const guest = !value.guest_name.trim() ? 'Enter the guest’s first name.'
    : !validCount(value.adults, 1) || !validCount(value.children, 0) || !validCount(value.infants, 0) ? 'Enter whole guest counts with at least one adult.'
    : home.value && value.adults! + value.children! > home.value.max_guests ? `This home sleeps at most ${home.value.max_guests} guests.`
    : value.guest_email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.guest_email.trim()) ? 'Enter a valid email address.'
    : value.guest_phone.trim() && !toE164(value.guest_phone.trim()) ? 'Use an international phone number with its country calling code.' : null
  let total: string | null = null
  try {
    if (value.pricing === 'monthly') { if (!value.monthly_rate.trim() || amount(value.monthly_rate) <= 0) total = 'Enter the monthly rate.' }
    else if (!value.total.trim()) total = 'Enter the stay total.'
    else amount(value.total)
    if (value.record_payment) {
      if (amount(value.payment_amount) <= 0) total = 'Enter an amount received greater than zero.'
      else if (!STAY_PAYMENT_METHODS.includes(value.payment_method as typeof STAY_PAYMENT_METHODS[number])) total = 'Choose how the payment was received.'
      else if (!isValidCalendarDate(value.payment_date)) total = 'Choose when the payment was received.'
    }
  } catch (cause) { total = getErrorMessage(cause, t('cms.enter_a_valid_stay_total')) }
  return { home: home.value ? null : 'Choose a home.', dates, guest, total }
})
const formError = computed(() => Object.values(validation.value).find(Boolean) ?? null)
const saving = ref(false)
const actionError = ref('')
const overlap = ref<string[] | null>(null)
// The refusal appears under the form's last field: it is brought into view and read, and its override is the next control.
const overlapAlert = useTemplateRef<{ $el: HTMLElement }>('overlapAlert')
watch(overlap, async (held) => {
  if (!held) return
  await nextTick()
  overlapAlert.value?.$el.scrollIntoView({ block: 'center' })
  overlapAlert.value?.$el.focus({ preventScroll: true })
})
function reset() { draft.value = initialDraft(); actionError.value = ''; overlap.value = null }
// The refusal named the stays on the nights it was sent with: other nights or another home withdraw it and Add anyway.
watch(() => [draft.value.product_id, draft.value.check_in_date, draft.value.check_out_date], () => { overlap.value = null })
async function commit(overbooking = false) {
  if (saving.value || loadError.value || formError.value) return
  saving.value = true
  actionError.value = ''
  overlap.value = null
  try {
    draft.value.attempt ??= {
      product_id: draft.value.product_id, check_in_date: draft.value.check_in_date, check_out_date: draft.value.check_out_date, arrival_time: draft.value.arrival_time || null,
      adults: draft.value.adults, children: draft.value.children, infants: draft.value.infants, guest_name: draft.value.guest_name.trim(),
      guest_email: draft.value.guest_email.trim() || null, guest_phone: draft.value.guest_phone.trim() || null, ...(draft.value.pricing === 'monthly' ? { monthly_rate_minor: amount(draft.value.monthly_rate) } : { total_minor: amount(draft.value.total) }), private_notes: draft.value.private_notes.trim() || null, idempotency_key: draft.value.key,
      ...(draft.value.record_payment ? { payment: { amount_minor: amount(draft.value.payment_amount), method: draft.value.payment_method, paid_on: draft.value.payment_date, reference: draft.value.payment_reference.trim() || null } } : {}),
    }
    const { payment, idempotency_key: _key, arrival_time, ...fields } = draft.value.attempt
    const selectedHome = home.value!
    const arrival = typeof arrival_time === 'string' ? arrival_time : selectedHome.check_in_time
    const startsAt = arrival ? localDateTimeToInstant(draft.value.check_in_date, arrival, selectedHome.timezone, 'reject').toISOString() : draft.value.check_in_date
    const expected = { ...fields, guest_phone: draft.value.guest_phone.trim() ? toE164(draft.value.guest_phone.trim()) : null }
    const result = await api('/api/dashboard/bookings', {
      method: 'POST', body: overbooking ? { ...draft.value.attempt, overbooking: true } : draft.value.attempt, signal: mutation.signal,
      validate: (value): value is { booking: NonNullable<typeof realtime.savedReservation.value> } => isNightBooking(value)
        && value.booking.status === 'confirmed' && value.booking.starts_at === startsAt
        && Object.entries(expected).every(([field, wanted]) => Reflect.get(value.booking, field) === wanted)
        && value.booking.currency === selectedHome.currency && Array.isArray(value.booking.payments)
        && (!isRecord(payment) || value.booking.payments.some(saved => saved.amount_minor === payment.amount_minor && saved.method === payment.method && saved.paid_on === payment.paid_on && saved.reference === payment.reference)),
    })
    if (mutation.signal.aborted) return
    realtime.savedReservation.value = result.booking
    void refreshNuxtData(Object.keys(nuxtApp.payload.data).filter(key => key.startsWith(`today-${orgSlug}-`) || key.startsWith(`stay-night-calendar:${orgSlug}:`)))
    await navigateTo(`/dashboard/${encodeURIComponent(orgSlug)}/bookings/${encodeURIComponent(result.booking.booking_id)}`, { replace: true })
    clearNuxtState(draftKey, { reset: true })
  } catch (cause) {
    overlap.value = stayOverlap(cause, locale.value)
    if (!overlap.value) actionError.value = getErrorMessage(cause, t('cms.the_stay_could_not_be_created'))
    if (cause instanceof ApiClientError && cause.statusCode >= 400 && cause.statusCode < 500 && cause.code !== 'IDEMPOTENCY_CONFLICT') draft.value.attempt = null
  } finally { saving.value = false }
}
onBeforeRouteLeave(() => clearNuxtState(draftKey, { reset: true }))
</script>
