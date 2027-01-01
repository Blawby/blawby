<template>
        <!-- The time filled while the guest was booking: the booking stops on one screen and they choose again. Nothing was charged. -->
        <CheckoutState v-if="bookingTaken" state="taken" :title="t('payment.taken')" :help="t('payment.taken_help')" class="min-h-0 flex-1"
          :action="{ label: t('payment.choose_again'), onClick: chooseAgain }" />
        <div v-else-if="bookingStep === 1" class="flex min-h-0 flex-1 flex-col">
          <!-- What is being booked. One option is not a choice; several are,
               and the guest makes it rather than the server picking an order. -->
          <fieldset v-if="sellableVariants.length > 1" class="mb-5">
            <legend class="mb-2 text-sm font-medium">{{ t('site.product_detail.choose_option') }}</legend>
            <div class="flex flex-col gap-2">
              <label
                v-for="variant in sellableVariants"
                :key="variant.id"
                class="flex cursor-pointer items-baseline justify-between gap-3 rounded-lg border border-default px-4 py-3 text-sm"
                :class="selectedVariantId === variant.id ? 'border-primary bg-primary/5' : ''"
              >
                <span class="flex items-baseline gap-3">
                  <input v-model="selectedVariantId" type="radio" :value="variant.id" :name="variantGroup">
                  <span>{{ variant.name }}</span>
                </span>
                <span v-if="variantPriceLabel(variant)" class="tabular-nums">{{ variantPriceLabel(variant) }}</span>
              </label>
            </div>
          </fieldset>
          <BookingTimezoneSelect v-if="allowTimezoneSelection && bookingTimezone" :model-value="bookingTimezone" :options="timezoneOptions" @update:model-value="guestTimezone = $event" />
          <!-- At a place the times are its own clock, and say so. -->
          <p v-else-if="placeZone" class="mb-2 text-sm text-muted">{{ t('cms.times_are_in_value_1', { value_1: placeZone }) }}</p>
          <BookingTimeStep
            v-model="timeSelection"
            :dates="availabilityDates"
            :reference-date="referenceDate"
            :month="calendarMonth"
            :last-month="lastCalendarMonth"
            @update:month="changeMonth"
            :loading="sessionsPending || quotePending"
            :guests="partySize"
            :show-party-size="showPartySize"
            :guests-min="guestsMin"
            :guests-max="guestsMax"
            :show-minimum-at-limit="false"
            @update:guests="partySize = $event"
            @next="reviewSelection"
          />
          <UAlert v-if="bookingError" role="alert" class="mt-4" color="error" variant="soft" :description="bookingError" />
        </div>

        <div v-else class="flex-1 min-h-0">
          <BookingRecap
            v-if="timeSelection"
            :main-line="`${timeSelection.label} · ${formatTime(timeSelection.time, locale)}`"
            :meta-line="[showPartySize ? `${partySize} ${t(partySize === 1 ? 'site.experience_detail.guest' : 'site.experience_detail.guests')}` : '', allowTimezoneSelection && bookingTimezone ? timezoneLabel(bookingTimezone) : placeZone].filter(Boolean).join(' · ')"
            :edit-label="t('site.experience_detail.change')"
            @edit="bookingStep = 1"
          />
          <DepositTerms v-if="depositAmount" :kind="productKind" :amount="depositAmount" class="mb-4" />
          <UAlert v-if="bookingError" role="alert" class="mb-4" color="error" variant="soft" :description="bookingError" />
          <BookingContactForm
            v-model="contactForm"
            :questions="formQuestions.questions.value"
            :answer-errors="formQuestions.answerErrors.value"
            :questions-notice="formQuestions.notice.value"
            :default-country="defaultPhoneCountry"
            :phone-required="phoneRequired"
            :loading="submitting"
            :voucher="timedQuote?.payment_required && timedQuote.policy.payment ? { product_id: timedQuote.product_id, location_id: timedQuote.location_id, currency: timedQuote.currency, due_now_minor: timedQuote.due_now_minor, unit_amount: timedQuote.policy.payment.basis === 'per_guest' ? timedQuote.policy.payment.unit_amount : timedQuote.total_minor, fixed_covers_booking: timedQuote.policy.payment.basis === 'per_booking' || partySize === 1 } : undefined"
            :show-terms="!timedQuote?.payment_required"
            :submit-text="timedQuote?.payment_required ? t('payment.continue_to_pay') : submitText"
            @submit="submitBooking"
          />
        </div>
</template>
<script setup lang="ts">
import BookingRecap from '~/components/booking/BookingRecap.vue'
import DepositTerms from '~/components/booking/DepositTerms.vue'
import CheckoutState from '~/components/booking/CheckoutState.vue'
import BookingContactForm from '~/components/booking/BookingContactForm.vue'
import BookingTimeStep from '~/components/booking/BookingTimeStep.vue'
import BookingTimezoneSelect from '~/components/booking/BookingTimezoneSelect.vue'
import type { SessionBookingController } from '~/composables/useSessionBooking'
import { formatTime, timezoneLabel, zoneNameAt } from '~/utils/timezone'
// A paid booking is not confirmed in the dialog: the guest goes on to pay, so the button says so.
const props = defineProps<{ controller: SessionBookingController; submitText: string; phoneRequired?: boolean }>()
const { bookingStep, contactForm, formQuestions, defaultPhoneCountry, sellableVariants, selectedVariantId, variantPriceLabel, depositAmount, productKind, sessionsPending,
  availabilityDates, referenceDate, calendarMonth, lastCalendarMonth, changeMonth, timeSelection, partySize, showPartySize, allowTimezoneSelection, guestTimezone, bookingTimezone, timezoneOptions, guestsMin, guestsMax, bookingError, bookingTaken, sessions, loadSessions, submitting, timedQuote, quotePending, reviewSelection, submitBooking } = props.controller
const { t, locale } = useI18n()
const variantGroup = useId()
const placeZone = computed(() => !allowTimezoneSelection.value && bookingTimezone.value && sessions.value[0]
  ? zoneNameAt(sessions.value[0].starts_at, locale.value, bookingTimezone.value) : '')
function chooseAgain() {
  bookingTaken.value = false
  timeSelection.value = null
  bookingStep.value = 1
  void loadSessions()
}
</script>
