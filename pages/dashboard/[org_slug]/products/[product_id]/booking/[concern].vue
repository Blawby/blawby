<template>
  <DashboardLeafPanel :id="`booking-${concern}`" :title="setting.title" :lead="setting.lead" :saving="p.saving.value" :disabled="!p.product.value || !valid || (!form?.dirty && !p.saveError.value)" :error="p.loadError.value ?? p.saveError.value ?? ''" @cancel="reset" @save="form?.submit()">
    <!-- Nuxt UI's form state says whether the owner changed anything; Save waits for it. -->
    <UForm v-if="p.product.value" :key="formKey" ref="form" :state="p.form" @submit="save">
      <UFormField v-if="concern === 'enabled'" name="bookable">
        <SettingRow v-model="p.form.bookable" :label="legal ? $t('cms.use_a_consultation_calendar') : $t('cms.use_a_booking_calendar')" />
      </UFormField>
      <UFormField v-else-if="concern === 'duration'" name="booking_duration" :label="$t('cms.duration_in_minutes')" required>
        <UInput v-model="p.form.booking_duration" inputmode="numeric" pattern="[0-9]*" class="w-full" />
      </UFormField>
      <div v-else-if="concern === 'capacity'" class="space-y-6">
        <UFormField name="booking_capacity">
          <URadioGroup v-model="capacityChoice" :items="capacityOptions" variant="card" />
        </UFormField>
        <UFormField v-if="capacityChoice === 'group'" name="booking_capacity" :label="$t('cms.maximum_value_1_per_value_2', { value_1: p.bookingCopy.value.guestsLabelPlural, value_2: occurrence })" required>
          <UInput v-model="p.form.booking_capacity" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
      </div>
      <!-- Airbnb's Advance notice picker, the one the calendar's table settings use. -->
      <UFormField v-else-if="concern === 'notice'" name="advance_notice_minutes">
        <URadioGroup v-model="notice" :items="noticeOptions" variant="card" />
      </UFormField>
      <UFormField v-else-if="concern === 'confirmation'" name="confirmation_mode">
        <URadioGroup v-model="p.form.confirmation_mode" :items="[{ value: 'instant', label: $t('cms.confirm_automatically') }, { value: 'review', label: $t('cms.review_each_request') }]" variant="card" />
      </UFormField>
      <!-- A table is seated from each opening of its location's hours, every interval, while its length still ends by closing. -->
      <div v-if="concern === 'seatings' || concern === 'enabled' && p.form.bookable && table" class="grid grid-cols-2 gap-4">
        <UFormField name="booking_duration" :label="$t('cms.table_held_for_minutes')" required>
          <UInput v-model="p.form.booking_duration" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
        <UFormField name="seating_interval" :label="$t('cms.a_seating_every_minutes')" required>
          <UInput v-model="p.form.seating_interval" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
      </div>
      <div v-if="concern === 'assignment' || concern === 'enabled' && p.form.bookable" class="space-y-6">
        <UFormField name="assigned_member_id" :label="p.bookingCopy.value.assigneeLabel">
          <ResponsibilityPicker v-model:member-id="p.form.assigned_member_id" :organization-id="p.organizationId" :disabled="p.saving.value" :people-label="peopleLabel" required profiles />
          <UButton v-if="unpublishedHost" class="mt-4" color="neutral" variant="outline" :to="`/dashboard/${route.params.org_slug}/team/${unpublishedHost.id}/profile`">{{ $t('cms.edit_value_1_s_profile', { value_1: unpublishedHost.name }) }}</UButton>
        </UFormField>
        <SettingRow v-model="hostHours" :disabled="!p.form.assigned_member_id || p.form.held_online || legal && hostHours" :label="workingHoursLabel" :description="legal ? $t('cms.each_consultation_is_booked_in_the_attorney_s_working_hours_and_every') : $t('cms.value_1_choose_from_the_value_2_s_own_hours_instead_of', { value_1: peopleLabel, value_2: p.bookingCopy.value.assigneeNoun })" />
      </div>
      <div v-else-if="concern === 'payment'" class="space-y-6">
        <UFormField name="online_payment_required">
          <SettingRow v-model="p.form.online_payment_required" :disabled="!paymentEntitled && !p.form.online_payment_required" :label="$t(legal ? 'cms_metadata.booking.require_payment_consultations' : 'cms_metadata.booking.require_payment_bookings')" />
          <OfferCard v-if="!paymentEntitled" class="mt-4" :offer="offer('payments', registryLocale)" :summary="$t(legal ? 'cms_metadata.booking.payment_offer_consultations' : 'cms_metadata.booking.payment_offer_bookings')" />
        </UFormField>
        <template v-if="p.form.online_payment_required">
          <!-- A seat's price is paid by each guest; a table's deposit once for the whole party. -->
          <UFormField name="payment_basis" :label="$t('cms.the_price_is_paid')">
            <URadioGroup v-model="p.form.payment_basis" :items="[{ value: 'per_guest', label: $t('cms.per_value_1', { value_1: p.bookingCopy.value.guestLabel }) }, { value: 'per_booking', label: $t('cms.once_per_booking'), description: table ? $t('cms.a_deposit_for_the_whole_party') : $t('cms.one_price_for_the_whole_party') }]" variant="card" />
          </UFormField>
          <!-- A deposit toward the price instead of the whole price (#2179); the rest is paid to the business at the session. -->
          <UFormField name="upfront" :label="$t('cms.what_value_1_pay_when_they_book', { value_1: peopleLabel.toLowerCase() })">
            <URadioGroup v-model="upfront" :items="[{ value: 'full', label: $t('cms.the_full_price') }, { value: 'deposit', label: $t('cms.a_deposit'), description: $t('cms.the_rest_is_paid_to_you_at_the_value_1', { value_1: occurrence }) }]" variant="card" data-testid="booking-upfront" />
          </UFormField>
          <template v-if="upfront === 'deposit'">
            <UFormField name="prepayment_minor" :label="$t('cms.deposit_value_1', { value_1: p.currency })" required>
              <UInput v-model="p.form.prepayment_major" inputmode="decimal" class="w-full" data-testid="booking-prepayment" />
            </UFormField>
            <UFormField name="prepayment_basis" :label="$t('cms.the_deposit_is_paid')">
              <URadioGroup v-model="p.form.prepayment_basis" :items="[{ value: 'per_guest', label: $t('cms.per_value_1', { value_1: p.bookingCopy.value.guestLabel }) }, { value: 'per_booking', label: $t('cms.once_per_booking') }]" variant="card" />
            </UFormField>
            <UFormField name="prepayment_refundable">
              <SettingRow v-model="nonRefundable" :label="$t('cms.non_refundable_deposit')" :description="$t('cms.value_1_who_cancel_don_t_get_the_deposit_back_if_you', { value_1: peopleLabel })" />
            </UFormField>
          </template>
          <UFormField name="payment_min_party_size" :label="$t('cms.only_for_parties_of_at_least')" :description="$t('cms.leave_empty_to_take_payment_from_every_party')">
            <UInput v-model="p.form.payment_min_party_size" inputmode="numeric" pattern="[0-9]*" class="w-full" />
          </UFormField>
        </template>
      </div>
      <div v-else-if="concern === 'party'" class="grid grid-cols-2 gap-4">
        <UFormField name="party_size_min" :label="$t('cms.fewest_value_1', { value_1: p.bookingCopy.value.guestsLabelPlural })" :description="$t('cms.optional')">
          <UInput v-model="p.form.party_size_min" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
        <UFormField name="party_size_max" :label="$t('cms.most_value_1', { value_1: p.bookingCopy.value.guestsLabelPlural })" :description="$t('cms.optional')">
          <UInput v-model="p.form.party_size_max" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
      </div>
      <div v-else-if="concern === 'guest-terms'" class="space-y-6">
        <UFormField name="minimum_guest_age" :label="$t('cms.minimum_age')" :description="$t('cms.leave_empty_for_all_ages')">
          <UInput v-model="p.form.minimum_guest_age" inputmode="numeric" pattern="[0-9]*" class="w-full" />
        </UFormField>
        <UFormField name="accessibility_contact_required">
          <SettingRow v-model="p.form.accessibility_contact_required" :label="$t('cms.ask_value_1_who_need_access_support_to_contact_you_first', { value_1: p.bookingCopy.value.guestsLabelPlural })" />
        </UFormField>
        <!-- A deposit each new booking asks for: a client's retainer in trust, a damage deposit for an event. Recorded on each booking, never part of its price (#1908). -->
        <UFormField name="deposit_minor" :label="`${legal ? $t('cms.retainer_in_trust') : $t('cms.refundable_deposit')} (${p.currency})`" :description="$t('cms.each_new_booking_asks_for_it_leave_empty_for_none')">
          <UInput v-model="p.form.deposit_major" inputmode="decimal" class="w-full" data-testid="booking-deposit" />
        </UFormField>
      </div>
      <UFormField v-else-if="concern === 'location'" name="held_online">
        <SettingRow v-model="p.form.held_online" :disabled="p.form.scheduling_mode !== 'provider' && !p.form.held_online" :label="$t('cms.held_online')" />
        <UButton v-if="p.form.scheduling_mode !== 'provider'" class="mt-4" variant="outline" :to="p.sectionPath('booking/assignment')">{{ workingHoursLabel }}</UButton>
      </UFormField>
    </UForm>
    <UButton v-if="p.saveError.value" class="mt-6" color="neutral" variant="outline" @click="reset">{{ $t('cms.use_saved_values') }}</UButton>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { majorAmountToMinor } from '~/shared/prices'
import type { CurrencyCode } from '~/shared/currencies'
import { productEditorKey, seatingIntervalValid, type BookingConcern } from '~/components/dashboard/ProductEditorPage.vue'
import OfferCard from '~/components/dashboard/OfferCard.vue'
import { offer } from '~/shared/offers'
import ResponsibilityPicker from '~/components/dashboard/ResponsibilityPicker.vue'
import { NOTICE_OPTIONS, noticeSummary } from '~/shared/availability-settings'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const { t } = useI18n()
const route = useRoute()
const level = useRouteLevel()
const concern = computed(() => String(route.params.concern))
const legal = computed(() => p.product.value?.kind === 'service')
const table = computed(() => p.product.value?.kind === 'table')
const occurrence = computed(() => legal.value ? 'consultation' : 'session')
const peopleLabel = computed(() => legal.value ? t('cms.clients') : t('cms.guests'))
const workingHoursLabel = computed(() => t('cms.book_the_value_1_s_working_hours', { value_1: p.bookingCopy.value.assigneeNoun }))
const settings = computed(() => ({
  enabled: { get title() { return legal.value ? t('cms.consultation_calendar') : t('cms.booking_calendar') }, get lead() { return t('cms.set_up_times_for_value_1_to_book_removing_the_calendar_deletes', { value_1: p.bookingCopy.value.guestsLabelPlural }) } },
  duration: { get title() { return t('cms.duration') }, get lead() { return t('cms.how_long_does_each_value_1_last_existing_appointments_keep_their_saved', { value_1: occurrence.value }) } },
  seatings: { get title() { return t('cms.seatings') }, get lead() { return t('cms.tables_are_seated_from_each_opening_in_this_location_s_hours_every') } },
  capacity: { get title() { return legal.value ? t('cms.client_limit') : t('cms.guest_limit') }, get lead() { return t('cms.how_many_value_1_can_book_the_same_value_2_existing_appointments', { value_1: p.bookingCopy.value.guestsLabelPlural, value_2: occurrence.value, value_3: p.bookingCopy.value.guestLabel }) } },
  notice: { get title() { return t('cms.advance_notice') }, get lead() { return t('cms.how_much_notice_do_you_need_before_a_value_1_value_2', { value_1: occurrence.value, value_2: peopleLabel.value }) } },
  confirmation: { get title() { return t('cms.confirmation') }, get lead() { return t('cms.confirm_value_1_as_soon_as_value_2_value_3_or_review', { value_1: legal.value ? t('cms.consultations') : t('cms.bookings'), value_2: p.bookingCopy.value.guestsLabelPlural, value_3: legal.value ? t('cms.request_a_time') : t('cms.reserve') }) } },
  assignment: { title: p.bookingCopy.value.assigneeLabel, get lead() { return legal.value ? t('cms.choose_an_attorney_for_new_consultations_clients_book_the_attorney_s_working') : t('cms.who_runs_it_value_1_see_the_value_2_s_published_profile', { value_1: peopleLabel.value, value_2: p.bookingCopy.value.assigneeNoun }) } },
  payment: { get title() { return t('cms.payment') }, get lead() { return t(legal.value ? 'cms_metadata.booking.payment_lead_consultations' : 'cms_metadata.booking.payment_lead_bookings') } },
  party: { get title() { return t('cms.party_size') }, get lead() { return t('cms.the_smallest_and_largest_party_one_booking_takes_larger_parties_are_asked') } },
  'guest-terms': { get title() { return legal.value ? t('cms.client_requirements') : t('cms.guest_requirements') }, get lead() { return t('cms.shown_to_value_1_before_they_book_and_kept_with_each_booking', { value_1: p.bookingCopy.value.guestsLabelPlural }) } },
  location: { get title() { return t('cms.meeting_format') }, get lead() { return t('cms.enable_online_value_1_in_the_value_2_s_working_hours_edit', { value_1: legal.value ? t('cms.consultations') : t('cms.booking'), value_2: p.bookingCopy.value.assigneeNoun, value_3: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') }) } },
}))
const dashboard = useDashboardOrganization()
const paymentEntitled = computed(() => dashboard.entitlements.value.payments === true)
const { data: members, status: membersStatus } = await useMemberSchedulingList(() => dashboard.organization.value?.id)
watch(() => p.form.assigned_member_id, (memberId) => {
  if (legal.value && memberId) p.form.scheduling_mode = 'provider'
})
// A notice saved through MCP outside Airbnb's choices is still shown, selected, as its own card.
const noticeOptions = computed(() => {
  const saved = p.product.value?.booking?.advance_notice_minutes ?? 0
  const options = NOTICE_OPTIONS.map(option => ({ value: String(option.value), label: option.label, description: 'description' in option ? option.description : undefined }))
  return NOTICE_OPTIONS.some(option => option.value === saved) ? options : [...options, { value: String(saved), label: noticeSummary(saved), description: undefined }]
})
const notice = computed({
  get: () => String(p.form.advance_notice_minutes ?? 0),
  set: (value: string) => { p.form.advance_notice_minutes = Number(value) || null },
})
const hostHours = computed({
  get: () => p.form.scheduling_mode === 'provider',
  set: (value: boolean) => { p.form.scheduling_mode = value ? 'provider' : 'business' },
})
// A chosen member guests can't see yet: their profile is one step away.
const unpublishedHost = computed(() => members.value?.members.find(member => member.id === p.form.assigned_member_id && member.scheduling?.public_approved !== 1) ?? null)
const setting = computed(() => settings.value[concern.value as keyof typeof settings.value] ?? { title: '', lead: '' })
watchEffect(() => {
  if (level.mode.value === 'yield') return
  if (p.product.value && !p.managesCatalog.value && ['enabled', 'assignment', 'location'].includes(concern.value)) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
    return
  }
  // A table's length is set with its seating interval; every other offering sets a duration alone.
  if ((concern.value === 'seatings' && p.product.value && !table.value) || (concern.value === 'duration' && table.value) || (concern.value === 'location' && p.locationId.value && !['experience', 'service'].includes(p.product.value?.kind ?? '')) || !(concern.value in settings.value) || (concern.value !== 'enabled' && p.product.value && !p.loadError.value && !p.product.value.booking)) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
const capacityOptions = computed(() => [{ value: 'one', get label() { return t('cms.one_value_1', { value_1: p.bookingCopy.value.guestLabel }) } }, { value: 'group', get label() { return t('cms.a_group_of_value_1', { value_1: p.bookingCopy.value.guestsLabelPlural }) } }, { value: 'unlimited', get label() { return t('cms.no_value_1_limit', { value_1: p.bookingCopy.value.guestLabel }) } }, { value: 'closed', get label() { return t('cms.closed_to_new_value_1', { value_1: p.bookingCopy.value.guestsLabelPlural }) } }])
const capacityChoice = ref('unlimited')
const formKey = ref(0)
const upfront = ref<'full' | 'deposit'>('full')
watch(upfront, mode => { if (mode === 'full') p.form.prepayment_major = '' })
const nonRefundable = computed({ get: () => !p.form.prepayment_refundable, set: (value: boolean) => { p.form.prepayment_refundable = !value } })
function reset() {
  p.revert()
  formKey.value++
  upfront.value = p.form.prepayment_major.trim() ? 'deposit' : 'full'
  capacityChoice.value = p.form.booking_capacity === '' ? 'unlimited' : p.form.booking_capacity === '1' ? 'one' : p.form.booking_capacity === '0' ? 'closed' : 'group'
}
watch([concern, p.product], ([nextConcern], [previousConcern]) => {
  if (nextConcern !== previousConcern || !p.saving.value && !p.saveError.value) reset()
}, { immediate: true })
watch(capacityChoice, choice => {
  if (choice === 'one') p.form.booking_capacity = '1'
  else if (choice === 'unlimited') p.form.booking_capacity = ''
  else if (choice === 'closed') p.form.booking_capacity = '0'
  else if (Number(p.form.booking_capacity) < 2) p.form.booking_capacity = ''
})
const valid = computed(() => {
  const seated = !table.value || (Number.isSafeInteger(Number(p.form.booking_duration)) && Number(p.form.booking_duration) > 0 && seatingIntervalValid(p.form.seating_interval))
  if (concern.value === 'seatings') return seated
  if (concern.value === 'assignment' || concern.value === 'enabled' && p.form.bookable) return membersStatus.value === 'success' && Boolean(p.form.assigned_member_id) && (!legal.value || p.form.scheduling_mode === 'provider') && (concern.value !== 'enabled' || seated)
  if (concern.value === 'duration') return Number.isSafeInteger(Number(p.form.booking_duration)) && Number(p.form.booking_duration) > 0
  if (concern.value === 'capacity') return capacityChoice.value !== 'group' || (Number.isSafeInteger(Number(p.form.booking_capacity)) && Number(p.form.booking_capacity) >= 2)
  if (concern.value === 'location') return !p.form.held_online || p.form.scheduling_mode === 'provider'
  if (concern.value === 'payment') return (!p.form.online_payment_required || paymentEntitled.value) && optionalCountValid(p.form.payment_min_party_size, 1)
    && (!p.form.online_payment_required || upfront.value === 'full' || (Boolean(p.form.prepayment_major.trim()) && depositValid(p.form.prepayment_major)))
  if (concern.value === 'party') return optionalCountValid(p.form.party_size_min, 1) && optionalCountValid(p.form.party_size_max, 1)
    && (!p.form.party_size_min.trim() || !p.form.party_size_max.trim() || Number(p.form.party_size_max) >= Number(p.form.party_size_min))
  if (concern.value === 'guest-terms') return optionalCountValid(p.form.minimum_guest_age, 0) && depositValid(p.form.deposit_major)
  return true
})
/** Empty, or a positive amount in the site's currency. */
function depositValid(value: string) {
  if (!value.trim()) return true
  try { return majorAmountToMinor(value.trim(), p.currency as CurrencyCode) > 0 } catch { return false }
}
/** Empty, or a whole number no smaller than the least it may be. */
function optionalCountValid(value: string, least: number) {
  return !value.trim() || (Number.isSafeInteger(Number(value)) && Number(value) >= least)
}
const form = useTemplateRef('form')
function save() { return p.save(level.to.value ?? undefined, concern.value as BookingConcern) }
onBeforeRouteLeave(() => { p.revert() })

const { locale: registryLocale } = useI18n()
</script>
