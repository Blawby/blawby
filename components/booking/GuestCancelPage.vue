<template>
  <div class="min-h-screen bg-default text-default">
    <header class="tenant-container pt-8 pb-6 text-center sm:pt-16 sm:pb-10">
      <h1 class="tenant-display-md text-default"><em class="tenant-italic">{{ copy('title') }}</em></h1>
    </header>

    <div class="mx-auto max-w-xl px-4 pb-24 text-center">
      <template v-if="pending">
        <TenantIcon name="arrow-path" class="mx-auto size-12 animate-spin text-muted" />
        <p class="mt-4 text-muted">{{ copy('checking') }}</p>
      </template>

      <template v-else-if="booking">
        <div v-if="!cancelled" class="rounded-3xl border border-default bg-elevated p-6 shadow-sm sm:p-12">
          <div class="mb-6 flex justify-center">
            <div class="flex size-16 items-center justify-center rounded-full bg-red-500/10 text-red-500">
              <TenantIcon name="calendar-days" class="size-10" />
            </div>
          </div>
          <h2 v-if="cancellable" class="tenant-display tenant-italic text-3xl">{{ heading }}</h2>
          <div class="mt-6 space-y-2 border-y border-default py-6 text-sm">
            <p><strong>{{ copy(isReservation ? 'reservation_for' : 'booking_for') }}</strong> {{ booking.name }}</p>
            <p v-if="booking.product_name"><strong>{{ booking.product_name }}</strong></p>
            <template v-if="stay">
              <p><strong>{{ t('stay.check_in') }}:</strong> {{ stayDay(stay.check_in_date, stay.check_in_time) }}</p>
              <p><strong>{{ t('stay.check_out') }}:</strong> {{ stayDay(stay.check_out_date, stay.check_out_time) }}</p>
            </template>
            <template v-else>
              <p><strong>{{ copy('date') }}</strong> {{ when.date }}</p>
              <p class="whitespace-pre-line"><strong>{{ copy('time') }}</strong> {{ when.time }}</p>
            </template>
            <p v-if="!isLegalPractice(organization.vertical)"><strong>{{ copy('guests') }}</strong> {{ booking.guests }}</p>
            <p v-for="row in moneyRows" :key="row.label"><strong>{{ row.label }}:</strong> {{ row.value }}</p>
          </div>
          <template v-if="stay">
            <p v-if="refundSentence" class="mt-4 text-sm text-default">{{ refundSentence }}</p>
            <p v-else-if="!stay.action" class="mt-4 text-sm text-default">{{ t('cms.contact_your_host_to_cancel_this_reservation') }}</p>
          </template>
          <template v-else-if="visit">
            <p v-if="!cancellable" class="mt-6 text-sm text-default">{{ t('booking_policy.cancel_closed', { window: noticeDuration(visit.advance_notice_minutes!, locale) }) }}</p>
            <p v-else-if="visit.paid && visit.deposit_kept" class="mt-4 text-sm text-default">{{ t('booking_policy.cancel_deposit_kept', { amount: formatMinorAmount(visit.paid.amount, visit.paid.currency, locale) }) }}</p>
            <p v-else-if="visit.paid && visit.paid.amount > 0" class="mt-4 text-sm text-default">{{ t(visit.refund_on_cancel ? 'booking_policy.cancel_refund' : 'booking_policy.cancel_no_refund', { amount: formatMinorAmount(visit.paid.amount, visit.paid.currency, locale), window: noticeDuration(freeCancellationNoticeMinutes(visit.advance_notice_minutes), locale) }) }}</p>
            <p v-if="cancellable && visit.voucher && (visit.voucher.returns_on_cancel || !visit.paid)" class="mt-4 text-sm text-default">{{ visit.voucher.returns_on_cancel ? t('gift_vouchers.returns_on_cancel', { amount: formatMinorAmount(visit.voucher.amount, visit.voucher.currency as never, locale) }) : t('booking_policy.cancel_no_refund', { window: noticeDuration(freeCancellationNoticeMinutes(visit.advance_notice_minutes), locale) }) }}</p>
          </template>
          <p v-if="cancelError" class="mt-4 text-sm text-error">{{ cancelError }}</p>
          <div class="mt-6 flex flex-col gap-3">
            <TenantButton v-if="cancellable" color="error" size="lg" block :loading="loading" @click="handleCancel">
              {{ stay?.action === 'withdraw' ? t('stay.withdraw_request') : copy('confirm') }}
            </TenantButton>
            <TenantButton :to="localePath('/')" variant="ghost" size="lg" block>{{ copy('keep') }}</TenantButton>
          </div>
        </div>

        <div v-else class="rounded-3xl border border-default bg-muted/20 p-6 sm:p-12">
          <div class="mb-6 flex justify-center">
            <div class="flex size-16 items-center justify-center rounded-full bg-zinc-500/10 text-zinc-500">
              <TenantIcon name="check-circle" class="size-10" />
            </div>
          </div>
          <h2 class="tenant-display tenant-italic text-3xl">{{ copy('cancelled_title') }}</h2>
          <p class="mt-4 text-muted">{{ t(`site.${keyPrefix}.cancelled_desc`, { date: stay ? stayDay(stay.check_in_date, null) : when.date }) }}</p>
          <div v-if="moneyRows.length" class="mt-6 space-y-2 border-y border-default py-4 text-sm">
            <p v-for="row in moneyRows" :key="row.label"><strong>{{ row.label }}:</strong> {{ row.value }}</p>
          </div>
          <p v-if="cancelError" class="mt-4 text-sm text-error">{{ cancelError }}</p>
          <div class="mt-10">
            <TenantButton v-if="booking.can_retry_cancellation" class="mb-3" size="lg" block :loading="loading" @click="handleCancel">{{ t(`site.${refundPrefix}.retry_refund`) }}</TenantButton>
            <TenantButton :to="localePath('/')" variant="soft">{{ copy('back_home') }}</TenantButton>
          </div>
        </div>
      </template>

      <div v-else class="rounded-3xl border border-default bg-muted/20 p-6 sm:p-12">
        <TenantIcon name="exclamation-triangle" class="mx-auto size-12 text-error" />
        <h2 class="mt-6 text-xl font-bold">{{ copy('invalid_link') }}</h2>
        <p class="mt-2 text-muted">{{ copy('invalid_link_desc') }}</p>
        <TenantButton :to="startOverHref" variant="soft" class="mt-10">{{ copy('make_new') }}</TenantButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { $fetch } from 'ofetch'
import { appointmentTime, bookingMoneyRows, cancelCopyPrefix } from '~/utils/booking-receipt'
import { isLegalPractice } from '~/utils/site-routing'
import { readGuestTimezone } from '~/composables/useBookingHandoff'
import type { GuestBookingReceipt, GuestStayReceipt } from '~/server/utils/guest-booking-receipt'
import { presentationForProduct } from '~/utils/product-presentation'
import { freeCancellationNoticeMinutes, noticeDuration, outsideNotice } from '~/shared/availability-settings'
import { ApiClientError } from '~/utils/api-clients'
import { formatMinorAmount } from '~/shared/prices'
import { stayRefundSentence } from '~/shared/stay-cancellation'
import { formatCalendarDate, formatTime } from '~/utils/timezone'

/**
 * The page a guest's cancellation link opens. Every booking is cancelled by
 * the same act through the same endpoint; a table's and a stay's are worded as a reservation.
 */
const { locale, localePath, t } = useI18n()
const route = useRoute()

const requestId = computed(() => typeof route.query.id === 'string' ? route.query.id : '')
const token = computed(() => route.hash ? route.hash.slice(1) : '')

const { data, pending, refresh } = await useAsyncData<{ success: true; booking: GuestBookingReceipt | GuestStayReceipt }>(
  computed(() => `guest-cancel-${requestId.value}-${locale.value}`),
  () => $fetch(`/api/public/booking-requests/${requestId.value}`, {
    query: { locale: locale.value },
    headers: { Authorization: `Bearer ${token.value}` },
  }),
  { immediate: Boolean(requestId.value) && Boolean(token.value) },
)

const booking = computed(() => data.value?.booking ?? null)
const visit = computed(() => booking.value?.kind === 'booking' ? booking.value : null)
const stay = computed(() => booking.value?.kind === 'stay' ? booking.value : null)
const isTable = computed(() => visit.value?.product_kind === 'table')
const isReservation = computed(() => isTable.value || Boolean(stay.value))
const { organization } = useTenantOrganization()
const keyPrefix = computed(() => cancelCopyPrefix(booking.value?.product_kind, organization.vertical))
const copy = (key: string) => t(`site.${keyPrefix.value}.${key}`)
useSocialMetadata(() => ({
  path: route.path,
  title: copy('title'),
  description: copy('cancel_visit'),
  socialImage: null,
  discoverability: 'private',
}))

const presentation = computed(() => booking.value?.product_kind ? presentationForProduct({ kind: booking.value.product_kind }) : null)
// At a place the guest reads its clock; online, their own first.
const when = computed(() => visit.value
  ? appointmentTime({ startsAt: visit.value.starts_at, timezone: visit.value.timezone, locale: locale.value, businessName: organization.name,
      guestTimezone: visit.value.location_id || !import.meta.client ? null : readGuestTimezone() })
  : { date: '', time: '' })
const stayDay = (date: string, time: string | null) => [formatCalendarDate(date, locale.value, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), time ? formatTime(time, locale.value) : null].filter(Boolean).join(' · ')
const refundSentence = computed(() => {
  const value = stay.value
  if (value?.action !== 'cancel' || !value.quote) return null
  const { currency } = value.quote
  const sentence = stayRefundSentence(value.quote, value.quote.policy, locale.value, minor => formatMinorAmount(minor, currency as never, locale.value))
  return t(`cms.${sentence.key}`, sentence.values)
})
const moneyRows = computed(() => bookingMoneyRows(booking.value?.paid, visit.value?.voucher, t, locale.value))
// Where a guest goes to start over: the catalogue they booked from, or the
// reservations page for a table. A site whose vertical presents no catalogue
// sends them home rather than to a route that does not exist.
const startOverHref = computed(() => localePath(isTable.value ? '/reservations' : (presentation.value?.collectionPath ?? '/')))

// The offering's advance notice closes the guest's own cancellation, as the cancel route refuses it.
// A page left open past the cutoff learns it from the server's refusal.
const closedByServer = ref(false)
const cancellationClosed = computed(() => closedByServer.value || Boolean(visit.value && visit.value.advance_notice_minutes !== null && !outsideNotice(visit.value.starts_at, visit.value.advance_notice_minutes)))
const cancellable = computed(() => stay.value ? stay.value.action !== null : !cancellationClosed.value)
const heading = computed(() => !stay.value ? copy('cancel_visit') : stay.value.action === 'withdraw' ? t('stay.withdraw_request_title') : t('cms.cancel_your_stay'))
// A table's retry names its deposit; a stay's refund is not one.
const refundPrefix = computed(() => stay.value ? 'experience_cancel' : keyPrefix.value)
const cancelled = computed(() => booking.value?.status === 'cancelled')
const loading = ref(false)
const cancelError = ref('')

// The link's fragment is its signature, not an anchor: the router finds nothing to scroll to and would keep the last page's offset.
onMounted(() => window.scrollTo(0, 0))

async function handleCancel() {
  if (loading.value) return
  loading.value = true
  cancelError.value = ''
  try {
    await publicApiMutation<{ success: true }>(`/api/public/booking-requests/${requestId.value}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.value}` },
      validate: (value): value is { success: true } => isRecord(value) && value.success === true,
    })
    // The page states what the record now says: cancelled, and what was refunded.
    await refresh()
  } catch (err) {
    if (err instanceof ApiClientError && err.code === 'cancellation_closed') { closedByServer.value = true; return }
    // A cancellation can stand while its refund fails, or the business may have cancelled first.
    await refresh()
    if (booking.value?.status === 'cancelled') {
      if (booking.value.can_retry_cancellation) cancelError.value = t(`site.${refundPrefix.value}.toast_refund_failed`)
      return
    }
    cancelError.value = copy('toast_cancel_failed')
  } finally {
    loading.value = false
  }
}
</script>
