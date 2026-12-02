<template>
  <DashboardLeafPanel id="product-session" :title="isNew ? $t('cms.add_availability') : $t('cms.edit_availability')" :lead="timezone ? $t('cms.times_are_in_value_1', { value_1: timezone }) : p.product.value?.kind === 'service' ? $t('cms.choose_the_office_for_this_consultation') : $t('cms.choose_where_this_experience_takes_place')" :saving="saving" :disabled="!valid || (!isNew && !form?.dirty && !saveError)" :error="saveError ?? scopeError ?? (error ? getErrorMessage(error, $t('cms.session_could_not_be_loaded')) : '')" :save-label="isNew ? $t('cms.add_to_calendar') : $t('cms.save')" @cancel="reset(); revision += 1" @save="form?.submit()">
    <UForm v-if="!scopeError" ref="form" :key="revision" :disabled="pending || saving" :state="{ location: p.locationId.value, startDate, startsAt, endsAt, capacity, sessionStatus }" :validate="() => validation.errors" class="space-y-6" @submit="save">
      <UFormField v-if="isNew" name="location" :label="legal ? $t('cms.office') : $t('cms.location')" required><USelect :model-value="p.locationId.value ?? undefined" :items="locationItems" :placeholder="locationChoice" class="w-full" @update:model-value="chooseLocation" /></UFormField>
      <p v-else class="text-sm text-muted">{{ savedLocation?.title ?? $t('cms.online') }}</p>
      <UFormField v-if="isNew" name="startDate" :label="$t('cms.date')" required eager-validation><UInput v-model="startDate" type="date" class="w-full" /></UFormField>
      <UFormField name="startsAt" :label="$t('cms.starts')" required eager-validation><UInput v-if="isNew" v-model="startTime" type="time" step="60" class="w-full" :disabled="!canCreate" /><UInput v-else v-model="startsAt" type="datetime-local" step="60" class="w-full" :disabled="hasGuests" /></UFormField>
      <UFormField name="endsAt" :label="$t('cms.ends')" required eager-validation><UInput v-model="endsAt" type="datetime-local" step="60" class="w-full" :disabled="hasGuests || isNew && !canCreate" /></UFormField>
      <UFormField name="capacity" :label="legal ? $t('cms.client_limit') : $t('cms.guest_limit')" :hint="$t('cms.blank_means_no_limit')"><UInputNumber v-model="capacity" :min="data?.session.claimed ?? 0" class="w-full" /></UFormField>
      <UFormField v-if="!isNew" name="sessionStatus">
        <URadioGroup v-model="sessionStatus" :items="[{ label: $t('cms.scheduled'), value: 'scheduled' }, { label: $t('cms.cancelled'), value: 'cancelled' }]" :disabled="hasGuests" variant="card" />
      </UFormField>
      <p v-if="hasGuests" class="text-sm text-muted">{{ $t('cms.this_value_1_has_value_2_or_active_checkouts_manage_their_bookings', { value_1: occurrence, value_2: copy.guestsLabelPlural }) }}</p>
    </UForm>
    <UButton v-if="saveError && !isNew" class="mt-6" color="neutral" variant="outline" @click="useSavedSession">{{ $t('cms.use_saved_values') }}</UButton>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import type { FormError } from '@nuxt/ui'
import { calendarSessionsKey } from '~/components/dashboard/CalendarPage.vue'
import { isSessionResponse, isSessionsResponse } from '~/utils/session-contract'
import { isValidCalendarDate, isValidTimezone, localDateTimeToInstant, localNow } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { getVerticalCopy } from '~/utils/vertical-copy'
import type { ProductSessionStatus } from '~/shared/bookings'
const { t, locale: interfaceLocale } = useI18n()


// Creation replaces /new with the saved ID while its readback is still part
// of this save. Keep that operation and its visible error on the same leaf.
definePageMeta({ layout: 'dashboard', key: route => `calendar-session:${route.params.org_slug}:${route.query.product_id}` })
const context = inject(calendarSessionsKey)
if (!context?.product.value) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_the_offering_whose_availability_you_want_to_edit') } })
const productId = context.product.value.id
const p = context
const legal = computed(() => p.product.value?.kind === 'service')
const copy = computed(() => getVerticalCopy(legal.value ? 'service' : 'experience', interfaceLocale.value))
const occurrence = computed(() => legal.value ? 'consultation' : 'session')
const locationChoice = computed(() => legal.value ? 'Choose an office' : 'Choose a location')
const route = useRoute()
const router = useRouter()
const dashboardApi = useDashboardApi()
const sessionId = computed(() => String(route.params.product_session_id))
const isNew = computed(() => sessionId.value === 'new')
const endpoint = `/api/editor/organizations/${p.organizationId}/products/${productId}/sessions`
const { data, error, pending, refresh: refreshSession } = await useAsyncData(
  () => `product-session:${p.organizationId}:${productId}:${sessionId.value}`,
  async () => isNew.value ? null : dashboardApi(`${endpoint}/${sessionId.value}`, { validate: isSessionResponse }),
)
const locationItems = computed(() => p.locations.value.map(location => ({ label: `${location.title}${location.status === 'active' ? '' : ` · ${location.status}`}`, value: location.id, disabled: location.status !== 'active' })))
function chooseLocation(value: string) {
  return router.replace({ query: { ...route.query, location_id: value } })
}
const canCreate = computed(() => p.location.value?.status === 'active')
const timezone = computed(() => data.value?.session.timezone ?? p.location.value?.timezone)
const savedLocation = computed(() => p.allLocations.value.find(location => location.id === data.value?.session.location_id))
const scopeError = computed(() => {
  if (Object.hasOwn(route.query, 'date') && (typeof route.query.date !== 'string' || !isValidCalendarDate(route.query.date))) return t('cms.choose_a_valid_calendar_date')
  if (p.scope.value && p.scope.value !== 'online' && !p.location.value) return t('cms.this_offering_is_not_assigned_to_the_value_1_in_this_address', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') })
  if (isNew.value) return p.scope.value === 'online' ? t('cms.online_times_follow_the_value_1_s_working_hours', { value_1: copy.value.assigneeNoun }) : p.location.value && !canCreate.value ? t('cms.choose_an_active_value_1_before_adding_availability', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') }) : null
  const session = data.value?.session
  if (session?.location_id && !savedLocation.value) return t('cms.this_scheduled_time_s_saved_value_1_could_not_be_loaded', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') })
  return session && (p.locationId.value && session.location_id !== p.locationId.value || p.scope.value === 'online' && session.location_id !== null)
    ? t('cms.this_value_1_does_not_belong_to_the_value_2_in_this', { value_1: occurrence.value, value_2: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') }) : null
})
const startsAt = ref('')
const startDate = computed({ get: () => startsAt.value.split('T')[0] ?? '', set: (date: string) => { startsAt.value = `${date}T${startTime.value}` } })
const startTime = computed({ get: () => startsAt.value.split('T')[1] ?? '', set: (time: string) => { startsAt.value = `${startDate.value}T${time}` } })
const endsAt = ref('')
const capacity = ref<number | undefined>()
const sessionStatus = ref<ProductSessionStatus>('scheduled')
const saving = ref(false)
const recovering = ref(false)
const saveError = ref<string | null>(null)
// A different session or Cancel starts with untouched native form state.
const revision = ref(0)
const creationIntent = useState(`session-create:${p.organizationId}:${productId}`, () => ({ key: crypto.randomUUID(), fingerprint: '' }))
const hasGuests = computed(() => (data.value?.session.claimed ?? 0) > 0)
function localInput(instant: string, zone: string): string {
  const local = localNow(zone, new Date(instant))
  return `${local.date}T${local.time}`
}
function reset() {
  const session = data.value?.session
  startsAt.value = session ? localInput(session.starts_at, session.timezone) : typeof route.query.date === 'string' ? `${route.query.date}T` : ''
  endsAt.value = session ? localInput(session.ends_at, session.timezone) : ''
  capacity.value = session ? session.capacity ?? undefined : p.product.value?.booking?.default_capacity ?? undefined
  sessionStatus.value = session?.status ?? 'scheduled'
  saveError.value = null
}
watch([data, error, p.product, sessionId], ([,,, nextId], [,,, previousId]) => {
  if (nextId !== previousId && !(saving.value && previousId === 'new')) {
    reset()
    revision.value++
  } else if (!saving.value && !recovering.value && !saveError.value && !error.value) reset()
}, { immediate: true })
function instant(value: string, original?: string): string {
  if (original && timezone.value && value === localInput(original, timezone.value)) return original
  const [date, time] = value.split('T')
  if (!date || !time) throw new Error(t('cms.choose_a_complete_date_and_time'))
  if (!isValidTimezone(timezone.value)) throw new Error(t('cms.value_1_with_a_valid_time_zone', { value_1: locationChoice.value }))
  return localDateTimeToInstant(date, time, timezone.value).toISOString()
}
const validation = computed(() => {
  const errors: FormError[] = []
  const instants: Partial<Record<'startsAt' | 'endsAt', string>> = {}
  if (isNew.value && !p.locationId.value) errors.push({ name: 'location', message: `${locationChoice.value}.` })
  if (isNew.value && !startDate.value) errors.push({ name: 'startDate', get message() { return t('cms.choose_a_date') } })
  if (isNew.value ? !startTime.value : !startsAt.value) errors.push({ name: 'startsAt', get message() { return isNew.value ? t('cms.choose_a_start_time') : t('cms.choose_a_start_date_and_time') } })
  if (!endsAt.value) errors.push({ name: 'endsAt', get message() { return t('cms.choose_an_end_date_and_time') } })
  for (const [name, value, original] of [
    ['startsAt', startsAt.value, data.value?.session.starts_at],
    ['endsAt', endsAt.value, data.value?.session.ends_at],
  ] as const) {
    if (!value || name === 'startsAt' && isNew.value && (!startDate.value || !startTime.value)) continue
    try { instants[name] = instant(value, original) }
    catch (failure) {
      const cause = getErrorMessage(failure, t('cms.this_local_time_could_not_be_converted'))
      const reason = cause === 'No such absolute time found' ? 'This time does not exist because the clocks move forward.'
        : cause === 'Multiple possible absolute times found' ? 'This time occurs twice because the clocks move back.' : cause
      errors.push({ name, get message() { return t('cms.value_1_choose_another_value_2_time_value_3', { value_1: reason, value_2: name === 'startsAt' ? t('cms.start_cced28') : t('cms.end_361e48'), value_3: timezone.value ? t('cms.in_value_1', { value_1: timezone.value }) : '' }) } })
    }
  }
  if (instants.startsAt && instants.endsAt && instants.endsAt <= instants.startsAt) errors.push({ name: 'endsAt', get message() { return t('cms.end_time_must_be_after_the_start_time') } })
  if (capacity.value !== undefined && (!Number.isSafeInteger(capacity.value) || capacity.value < (data.value?.session.claimed ?? 0))) {
    errors.push({ name: 'capacity', get message() { return t('cms.enter_a_whole_value_1_limit_of_value_2_or_more_or', { value_1: copy.value.guestLabel, value_2: data.value?.session.claimed ?? 0 }) } })
  }
  return { errors, ...instants }
})
const suggestedEnd = computed(() => {
  const duration = p.product.value?.booking?.duration_minutes
  const start = validation.value.startsAt
  const zone = timezone.value
  return isNew.value && duration && start && zone ? localInput(new Date(Date.parse(start) + duration * 60_000).toISOString(), zone) : undefined
})
// Keep the last generated end through an invalid start; an authored end stays untouched.
let previousSuggestedEnd: string | undefined
watch(suggestedEnd, (next) => {
  if (!next) return
  if (!endsAt.value || endsAt.value === previousSuggestedEnd) endsAt.value = next
  previousSuggestedEnd = next
})
const valid = computed(() => !pending.value && Boolean(p.product.value?.booking) && (!isNew.value || canCreate.value) && !scopeError.value && !error.value && Boolean(validation.value.startsAt && validation.value.endsAt) && !validation.value.errors.length)
const form = useTemplateRef('form')
// Revalidate native touched/error fields when a suggestion or time zone changes.
// Untouched missing fields remain unmarked until their native input/blur or submit.
watch(validation, async () => {
  const current = form.value
  if (!current) return
  const names = new Set(current.getErrors().flatMap(({ name }) => name ? [name] : []))
  for (const name of current.touchedFields) names.add(String(name))
  if (startDate.value && startTime.value) names.add('startsAt')
  if (endsAt.value) names.add('endsAt')
  if (names.size) await current.validate({ name: [...names], silent: true })
}, { flush: 'post' })
async function useSavedSession() {
  recovering.value = true
  try {
    await refreshSession()
    if (error.value) throw error.value
    reset()
    revision.value++
  } catch (failure) { saveError.value = getErrorMessage(failure, t('cms.session_could_not_be_loaded')) }
  finally { recovering.value = false }
}
async function save() {
  const creating = isNew.value
  saving.value = true
  saveError.value = null
  try {
    const { startsAt: start, endsAt: end } = validation.value
    if (!valid.value || !start || !end) throw new Error(validation.value.errors[0]?.message ?? scopeError.value ?? (error.value ? getErrorMessage(error.value, t('cms.session_could_not_be_loaded')) : t('cms.check_the_offering_s_booking_calendar_and_value_1_before_saving', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') })))
    const times = { starts_at: start, ends_at: end, capacity: capacity.value ?? null }
    if (isNew.value) {
      const fingerprint = JSON.stringify({ ...times, location_id: p.locationId.value })
      if (creationIntent.value.fingerprint && creationIntent.value.fingerprint !== fingerprint) creationIntent.value.key = crypto.randomUUID()
      creationIntent.value.fingerprint = fingerprint
    }
    const saved = creating ? (await dashboardApi(endpoint, {
      method: 'POST', body: { ...times, location_id: p.locationId.value, idempotency_key: creationIntent.value.key }, validate: isSessionsResponse,
    })).sessions : [(await dashboardApi(`${endpoint}/${sessionId.value}`, {
      method: 'PATCH', body: { ...times, status: sessionStatus.value, updated_at: data.value!.session.updated_at }, validate: isSessionResponse,
    })).session]
    const dates = [...new Set(saved.map(session => localNow(session.timezone, new Date(session.starts_at)).date))]
    const [date] = dates
    if (dates.length !== 1 || !date) throw new Error(t('cms.the_saved_availability_did_not_identify_one_calendar_date'))
    if (creating) {
      if (saved.length !== 1) throw new Error(t('cms.the_saved_availability_did_not_identify_one_session'))
      await router.replace({ path: `/dashboard/${route.params.org_slug}/calendar/sessions/${saved[0]!.id}`, query: { ...route.query, month: date.slice(0, 7), date } })
      creationIntent.value = { key: crypto.randomUUID(), fingerprint: '' }
      await refreshSession()
      if (error.value) throw error.value
      reset()
    }
    // Keep the saved version if the required calendar read fails; a retry must
    // compare against the write that succeeded, while retaining the draft.
    if (!creating) data.value = { success: true, session: saved[0]! }
    await p.refresh(date)
    await navigateTo({ path: `/dashboard/${route.params.org_slug}/calendar`, query: { product_id: productId, location_id: p.scope.value ?? undefined, month: date.slice(0, 7), date } })
  } catch (failure) { saveError.value = getErrorMessage(failure, t('cms.session_could_not_be_saved')) }
  finally { saving.value = false }
}
</script>
