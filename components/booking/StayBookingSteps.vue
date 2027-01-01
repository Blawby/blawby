<template>
  <div v-if="submittedRequest" class="space-y-4">
    <h2 class="text-lg font-semibold">{{ t(requestTitle) }}</h2>
    <p v-if="submittedRequest.request_status === 'awaiting_approval'" role="status" class="text-sm text-muted">{{ t('stay.request_received_help') }}</p>
    <TenantButton :to="activityUrl">{{ t('booking.manage_account') }}</TenantButton>
  </div>
  <div v-else class="flex-1 min-h-0">
    <BookingRecap
      :main-line="rangeLabel"
      :meta-line="quote ? `${nightsLabel(quote.nights)} · ${guestsLabel} · ${money(quote.total_minor)}` : ''"
      :edit-label="t('site.experience_detail.change')"
      @edit="controller.openBooking(1)"
    />
    <DepositTerms v-if="quote && depositAmount" kind="stay" :amount="depositAmount" class="mb-4" />
    <StayRateChoice :controller="controller" class="mb-4" />
    <StayGuestFields :controller="controller" class="mb-4" />
    <UAlert v-if="bookingError" role="alert" class="mb-4" color="error" variant="soft" :description="bookingError" />
    <p v-if="needsApproval" class="mb-4 text-sm text-muted">{{ t('stay.pay_after_approval') }}</p>
    <BookingContactForm v-model="contactForm" :questions="formQuestions.questions.value" :answer-errors="formQuestions.answerErrors.value" :questions-notice="formQuestions.notice.value" :default-country="defaultPhoneCountry" :loading="submitting || quotePending" :voucher="quote ? { product_id: quote.product_id, location_id: quote.location_id, currency: quote.currency, due_now_minor: quote.total_minor, unit_amount: quote.total_minor, fixed_covers_booking: true } : undefined" :show-terms="needsApproval" :submit-text="needsApproval ? t('stay.request_to_book') : t('payment.continue_to_pay')" @submit="submitBooking" />
  </div>
</template>

<script setup lang="ts">
import BookingRecap from '~/components/booking/BookingRecap.vue'
import DepositTerms from '~/components/booking/DepositTerms.vue'
import BookingContactForm from '~/components/booking/BookingContactForm.vue'
import StayGuestFields from '~/components/booking/StayGuestFields.vue'
import StayRateChoice from '~/components/booking/StayRateChoice.vue'
import type { StayBookingController } from '~/composables/useStayBooking'

const props = defineProps<{ controller: StayBookingController }>()
const { submittedRequest, needsApproval, contactForm, formQuestions, defaultPhoneCountry, rangeLabel, quote, quotePending, guestsLabel, depositAmount, bookingError, submitting, submitBooking, money, nightsLabel } = props.controller
const { t } = useI18n()
const platformOrigin = useRuntimeConfig().public.platformDomain
const activityUrl = computed(() => submittedRequest.value ? new URL(submittedRequest.value.activity_path, platformOrigin).href : undefined)
const requestTitle = computed(() => {
  if (submittedRequest.value?.status === 'confirmed') return 'booking.confirmed'
  if (submittedRequest.value?.status === 'cancelled') return 'site.experience_cancel.cancelled_title'
  return submittedRequest.value?.request_status === 'awaiting_payment' ? 'booking.stay_request_approved' : 'booking.request_received'
})
</script>
