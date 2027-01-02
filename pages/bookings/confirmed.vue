<template>
  <NuxtLayout :name="site.layout">
  <div class="min-h-screen bg-default text-default">
    <div v-if="pending" class="flex min-h-screen items-center justify-center">
      <TenantIcon name="arrow-path" class="size-12 animate-spin text-muted" />
    </div>
    <BookingConfirmation
      v-else-if="confirmation"
      :kicker="receiptTitle"
      :cancelled="confirmation.status === 'cancelled'"
      :item-title="isTable ? confirmation.locationName || organizationName : confirmation.title || organizationName"
      :item-subtitle="isTable ? organizationName : itemSubtitle"
      :image-url="confirmation.imageUrl"
      :receipt-rows="receiptRows"
      :next-steps-kicker="resolvedPolicySummary?.heading ?? t(isTable ? 'booking_policy.reservation_heading' : confirmation.productKind === 'service' ? 'booking_policy.consultation_heading' : 'booking_policy.experience_heading')"
      :next-steps="policyLines"
      :cta-label="browseLabel"
      :cta-to="browseHref"
      :guest-email="confirmation.guestEmail"
    >
      <template #title>
        {{ confirmation.status === 'cancelled' ? t(cancelledTitleKey) : copy.thankYouLabel(confirmation.guestName) }}
      </template>
      <template #subtitle>
        {{ receiptDescription }}
      </template>
      <template #actions>
        <TenantButton v-if="confirmation.manageUrl" :href="confirmation.manageUrl" variant="outline">{{ t('booking.manage_account') }}</TenantButton>
        <TenantButton v-if="confirmation.locationMapsUrl && confirmation.status !== 'cancelled'" :href="confirmation.locationMapsUrl" variant="outline" target="_blank" rel="noopener noreferrer">
          {{ t('site.experience_detail.open_in_maps') }}
        </TenantButton>
        <TenantButton v-if="confirmation.status !== 'cancelled'" variant="soft" @click="share">
          <TenantIcon name="share" class="mr-1.5 size-4" />
          {{ t(justCopied ? 'social_posts.link_copied' : 'social_posts.share') }}
        </TenantButton>
        <TenantButton v-if="confirmation.contactPhone" :href="`tel:${confirmation.contactPhone}`" variant="outline">
          {{ copy.callUsLabel(formatPhone(confirmation.contactPhone)) }}
        </TenantButton>
        <TenantButton v-if="confirmation.cancelUrl" :to="confirmation.cancelUrl" color="error" variant="ghost">
          {{ t(`site.${cancelPrefix}.${confirmation.retryRefund ? 'retry_refund' : 'title'}`) }}
        </TenantButton>
        <p v-if="confirmation.manageUrl" class="w-full text-sm text-muted">{{ t('booking.manage_account_help') }}</p>
      </template>
    </BookingConfirmation>

    <div v-else class="mx-auto max-w-xl px-4 pt-24 pb-24 text-center sm:px-6 lg:px-8">
      <TenantIcon name="exclamation-triangle" class="mx-auto size-12 text-error" />
      <h2 class="mt-6 text-xl font-bold">{{ t(loadError ? 'booking.receipt_failed' : 'booking.receipt_missing') }}</h2>
      <p class="mt-2 text-muted">{{ loadError ?? t('booking.receipt_missing_description') }}</p>
      <TenantButton :to="browseHref" variant="soft" class="mt-10">{{ browseLabel }}</TenantButton>
    </div>
  </div>
  </NuxtLayout>
</template>

<script setup lang="ts">
import { formatPhone } from '~/utils/phone'
import { loadBookingConfirmation, readGuestTimezone, usePaidBookingReceipt, type BookingConfirmation as BookingConfirmationData } from '~/composables/useBookingHandoff'
import BookingConfirmation from '~/components/booking/BookingConfirmation.vue'
import { depositLabelKey } from '~/shared/deposits'
import { appointmentTime, bookingMoneyRows, cancelCopyPrefix } from '~/utils/booking-receipt'
import { paymentMoney } from '~/shared/payment-display'
import { presentationForProduct, resolveProductPresentation } from '~/utils/product-presentation'
import type { FormattedBookingPolicySummaryItem } from '~/server/utils/booking-policy-summary'

definePageMeta({ layout: false })

const { locale, localePath, t } = useI18n()
const route = useRoute()
const justCopied = ref(false)
const { organization } = useTenantOrganization()
const { id: organizationId, site } = organization
const paidReceipt = usePaidBookingReceipt()

const confirmation = ref<BookingConfirmationData | null>(null)
const pending = ref(true)
const loadError = ref<string | null>(null)
const copy = computed(() => getVerticalCopy((organization as { vertical?: string | null } | null)?.vertical, locale.value))
/** A table is a reservation: its receipt leads with the place and sends the guest back to the menu. */
const isTable = computed(() => confirmation.value?.productKind === 'table')
const presentation = computed(() => !confirmation.value?.productKind ? null
  : isTable.value ? resolveProductPresentation((organization as { vertical?: string | null } | null)?.vertical)
  : presentationForProduct({ kind: confirmation.value.productKind }))
// Back to where the guest booked from: this location's own catalogue when the
// booking names one, otherwise the site's; a table, the menu it was reserved against.
const browseHref = computed(() => {
  if (isTable.value && !confirmation.value?.locationSlug) return localePath(copy.value.reservationExploreRoute)
  if (!presentation.value) return localePath('/')
  if (!confirmation.value?.locationId && (isLegalPractice(organization.vertical) || confirmation.value?.productKind === 'service')) return localePath('/schedule')
  const locationSlug = confirmation.value?.locationSlug
  return localePath(locationSlug
    ? `/locations/${locationSlug}/${presentation.value.locationCollectionSegment}`
    : presentation.value.collectionPath)
})
const browseLabel = computed(() => confirmation.value?.productKind === 'experience'
  ? t('site.header.experiences')
  : !confirmation.value?.locationId && (isLegalPractice(organization.vertical) || confirmation.value?.productKind === 'service')
    ? t('site_pages.schedule')
    : copy.value.reservationExploreLabel)
// The kind's own word, as its emails say it: a table is a reservation.
const cancelPrefix = computed(() => cancelCopyPrefix(confirmation.value?.productKind, organization.vertical))
const cancelledTitleKey = computed(() => `site.${cancelPrefix.value}.cancelled_title`)
const receiptTitle = computed(() => {
  if (confirmation.value?.status === 'cancelled') return t(cancelledTitleKey.value)
  if (confirmation.value?.status === 'pending') return t('booking.request_received')
  return isTable.value ? t('reservations.confirmed') : copy.value.bookingConfirmedLabel
})
const receiptDescription = computed(() => confirmation.value?.status === 'cancelled'
  ? t(`site.${cancelPrefix.value}.cancelled_desc`, { date: when.value.date })
  : t(confirmation.value?.status === 'pending' ? 'booking.pending_message'
    : cancelPrefix.value === 'consultation_cancel' ? 'booking.consultation_confirmed_message' : 'booking.confirmed_message'))

// The link's fragment is its signature, not an anchor: the router finds nothing to scroll to and would keep the last page's offset.
onMounted(async () => {
  window.scrollTo(0, 0)
  try {
    const link = {
      id: typeof route.query.id === 'string' ? route.query.id : '', token: route.hash.slice(1),
    }
    const prefetched = paidReceipt.value
    paidReceipt.value = null
    const booking = prefetched?.organizationId === organizationId && prefetched?.id === link.id
      && prefetched.token === link.token && prefetched.booking.locale === locale.value ? prefetched.booking : undefined
    if (organizationId) confirmation.value = await loadBookingConfirmation(organizationId, String((organization as ApiValue)?.name ?? ''), link,
      { locale: locale.value, localePath, t }, booking)
  } catch (cause) {
    loadError.value = getErrorMessage(cause, t('booking.receipt_failed'))
  } finally {
    pending.value = false
  }
})

const organizationName = String((organization as ApiValue)?.name ?? '')
// At a place the guest reads its clock; online, their own first.
const when = computed(() => confirmation.value
  ? appointmentTime({ startsAt: confirmation.value.startsAt, timezone: confirmation.value.timezone, locale: locale.value, businessName: organizationName,
      guestTimezone: confirmation.value.locationId ? null : readGuestTimezone() })
  : { date: '', time: '' })
// Where it happens, under what was booked: the place, or online.
const itemSubtitle = computed(() => !confirmation.value ? '' : !confirmation.value.locationId ? t('booking.online') : confirmation.value.locationName ?? '')
const receiptRows = computed(() => {
  if (!confirmation.value) return []
  const rows: Array<{ label: string; value: string; wide?: boolean }> = []
  rows.push({ label: copy.value.dateLabel, value: when.value.date })
  rows.push({ label: copy.value.timeLabel, value: when.value.time })
  if (confirmation.value.locationAddress) rows.push({ label: t('site.location.address'), value: confirmation.value.locationAddress, wide: true })
  if (!isLegalPractice(organization.vertical)) {
    rows.push({ label: copy.value.guestsLabel, value: String(confirmation.value.guests) })
  }
  if (isTable.value) rows.push({ label: copy.value.nameLabel, value: confirmation.value.guestName })
  if (confirmation.value.requests) rows.push({ label: copy.value.specialRequestsLabel, value: confirmation.value.requests, wide: true })
  rows.push(...bookingMoneyRows(confirmation.value.paid, confirmation.value.voucher, t, locale.value))
  const due = confirmation.value.status === 'cancelled' ? null : confirmation.value.priceDue
  if (due) rows.push({ label: t(due.per_guest ? 'cms.price' : 'payment.total'), wide: true, value: `${paymentMoney(due.amount, due.currency, locale.value)}${due.per_guest ? ` ${t('site.experience_detail.per_person')}` : ''}\n${confirmation.value.locationId ? t('booking.due_at_venue') : t('booking.due_to_business', { business: organizationName })}` })
  const { deposit, productKind } = confirmation.value
  if (deposit) rows.push({ label: t(depositLabelKey(productKind!)), value: [deposit.status, deposit.terms].filter(Boolean).join('\n'), wide: true })
  return rows
})

/**
 * The policy the guest agreed to, from the booking that carries it.
 *
 * One source. This used to try the snapshot, then a per-experience policy,
 * then a site default — so a guest could be shown terms that were never the
 * ones their booking was made under. If the snapshot is absent, no terms are
 * shown rather than someone else's.
 */
const resolvedPolicySummary = computed(() =>
  (confirmation.value?.policySummary as ApiRecord | undefined) ?? null)

const policyLines = computed(() => (resolvedPolicySummary.value?.items ?? []).map((item: FormattedBookingPolicySummaryItem) => String(item.text ?? '')))

async function share() {
  if (!confirmation.value || confirmation.value.status === 'cancelled') return
  const text = [receiptTitle.value, (isTable.value ? confirmation.value.locationName : confirmation.value.title) ?? confirmation.value.organizationName, when.value.date, when.value.time.split('\n')[0]].join(' · ')
  if (import.meta.client && navigator.share) {
    try {
      await navigator.share({ title: receiptTitle.value, text, url: window.location.origin + localePath('/') })
      return
    } catch (error) {
      // Cancelling the native share sheet falls through to the clipboard.
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
    }
  }
  if (import.meta.client && navigator.clipboard) {
    await navigator.clipboard.writeText(text)
    justCopied.value = true
    setTimeout(() => { justCopied.value = false }, 2000)
  }
}

useSocialMetadata(() => ({
  path: localePath('/bookings/confirmed'),
  title: receiptTitle.value,
  description: receiptDescription.value,
  socialImage: null,
  discoverability: 'private',
}))
</script>
