// Carries booking confirmation details from the product booking form (a class,
// a consultation or a table) to the `/bookings/confirmed` page via sessionStorage —
// same-tab only, never sent to the server, so it can safely hold guest-entered text like
// special requests that we don't want round-tripping through the URL.

import { $fetch } from 'ofetch'
import { isValidInstant, isValidTimezone } from '~/utils/timezone'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import type { ProductKind } from '~/shared/product-details'
import { outsideNotice } from '~/shared/availability-settings'
import type { GuestBookingReceipt } from '~/server/utils/guest-booking-receipt'

export interface BookingConfirmation {
  type: 'booking'
  locale?: string
  status?: 'pending' | 'confirmed' | 'cancelled'
  operationalBookingId?: string
  requestId?: string
  organizationId: string
  organizationName: string
  policySummary?: ApiRecord | null
  guestName: string
  guestEmail?: string
  /**
   * The instant booked and the zone it belongs to.
   *
   * Not a date string plus a time string: that pair had no zone of its own, so
   * every reader guessed, and the guest could be shown an hour nobody booked.
   */
  startsAt: string
  timezone: string
  guests: string | number
  productId?: string | null
  productKind?: ProductKind | null
  title?: string
  requests?: string | null
  cancelUrl?: string | null
  /** The cancellation went through but its refund failed and can be retried from the cancel page. */
  retryRefund?: boolean
  /** Authenticated management entrypoint for the current canonical buyer, when linked. */
  manageUrl?: string | null
  contactPhone?: string | null
  contactEmail?: string | null
  message?: string
  locationId?: string | null
  locationName?: string | null
  /** The place's public address and its map, as the business's own pages give them. */
  locationAddress?: string | null
  locationMapsUrl?: string | null
  locationSlug?: string | null
  /** The booking's online payments; null when nothing was paid online. */
  paid?: GuestBookingReceipt['paid']
  /** What a gift voucher paid of it; null when none did. */
  voucher?: GuestBookingReceipt['voucher']
  /** What a priced booking that collected nothing online still owes the business. */
  priceDue?: GuestBookingReceipt['price_due']
  /** Where the booking's refundable deposit stands, and how to pay it until some is received; null when none is asked for. */
  deposit?: GuestBookingReceipt['deposit']
  /** The booked offering's photo, or its place's. */
  imageUrl?: string | null
}

const STORAGE_KEY = 'kc:booking-confirmation'
const GUEST_TIMEZONE_KEY = 'kc:guest-timezone'

/** The zone an online appointment is read in: the one the guest picked it in, otherwise this browser's. */
export function readGuestTimezone(): string {
  return sessionStorage.getItem(GUEST_TIMEZONE_KEY) ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function rememberGuestTimezone(zone: string) {
  sessionStorage.setItem(GUEST_TIMEZONE_KEY, zone)
}

export function usePaidBookingReceipt() {
  return useState<{ organizationId: string; id: string; token: string; booking: GuestBookingReceipt } | null>('paid-booking-receipt', () => null)
}

export function setBookingConfirmation(payload: BookingConfirmation) {
  if (!import.meta.client) return
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
}

export function getBookingConfirmation(currentOrganizationId: string): BookingConfirmation | null {
  if (!import.meta.client) return null
  const raw = sessionStorage.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as BookingConfirmation
    if (parsed.organizationId !== currentOrganizationId) return null
    return parsed
  } catch {
    return null
  }
}

/** The handoff supplies receipt details; the saved booking supplies its current state. */
export async function loadBookingConfirmation(
  organizationId: string,
  organizationName: string,
  link: { id: string; token: string },
  language: { locale: string; localePath: (path: string) => string; t: (key: string) => string },
  prefetched?: GuestBookingReceipt,
): Promise<BookingConfirmation | null> {
  const stored = getBookingConfirmation(organizationId)
  const handoff = stored
  let savedLink: URL | null = null
  if (handoff?.cancelUrl) {
    try { savedLink = new URL(handoff.cancelUrl, 'https://receipt.invalid') } catch { /* An explicit receipt link can still be read. */ }
  }
  const savedId = handoff?.requestId || savedLink?.searchParams.get('id') || ''
  const requestId = link.id || savedId
  const token = link.id ? link.token : savedLink?.hash.slice(1) ?? ''
  if (!requestId && !handoff) return null
  if (!requestId || !token) throw new Error(language.t('booking.receipt_missing_description'))

  const response = prefetched ? { success: true, booking: prefetched } : await $fetch<{ success: true; booking: GuestBookingReceipt }>(`/api/public/booking-requests/${encodeURIComponent(requestId)}`, {
    query: { locale: language.locale },
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  })
  const booking = response?.booking
  if (response?.success !== true || !booking || booking.kind !== 'booking'
    || !['pending', 'confirmed', 'cancelled'].includes(booking.status)
    || typeof booking.name !== 'string' || typeof booking.email !== 'string' || !isValidInstant(booking.starts_at) || !isValidTimezone(booking.timezone)
    || !booking.product_kind || !PRODUCT_KINDS.includes(booking.product_kind)
    || typeof booking.guests !== 'string' || booking.locale !== language.locale || (booking.location_id !== null && typeof booking.location_id !== 'string')
    || (booking.manage_url !== null && (typeof booking.manage_url !== 'string' || !URL.canParse(booking.manage_url)))
    || (booking.advance_notice_minutes !== null && !Number.isInteger(booking.advance_notice_minutes)) || typeof booking.can_retry_cancellation !== 'boolean'
    || (booking.paid !== null && (![booking.paid?.amount, booking.paid?.captured_amount, booking.paid?.refunded_amount, booking.paid?.refunding_amount].every(Number.isInteger) || typeof booking.paid?.currency !== 'string'))
    || (booking.voucher !== null && (![booking.voucher?.amount, booking.voucher?.returned_amount].every(Number.isInteger) || typeof booking.voucher?.currency !== 'string'))
    || (booking.price_due !== null && (!Number.isInteger(booking.price_due?.amount) || typeof booking.price_due?.currency !== 'string' || typeof booking.price_due?.per_guest !== 'boolean'))
    || (booking.location_address !== null && typeof booking.location_address !== 'string')
    || (booking.location_maps_url !== null && typeof booking.location_maps_url !== 'string')
    || (booking.deposit !== null && typeof booking.deposit?.status !== 'string')) {
    throw new Error(language.t('booking.receipt_failed'))
  }
  const matchingHandoff = requestId === savedId ? handoff : null
  const sameLocale = matchingHandoff?.locale === language.locale
  const sameLocation = matchingHandoff?.locationId === booking.location_id
  const sameProduct = matchingHandoff?.productId === booking.product_id
  return {
    ...matchingHandoff,
    type: 'booking', locale: language.locale, organizationId, organizationName,
    requestId, status: booking.status, guestName: booking.name, guestEmail: booking.email, startsAt: booking.starts_at,
    timezone: booking.timezone, guests: booking.guests, locationId: booking.location_id,
    productId: booking.product_id,
    productKind: booking.product_kind,
    locationName: booking.location_name,
    locationSlug: booking.location_slug,
    paid: booking.paid,
    voucher: booking.voucher,
    priceDue: booking.price_due,
    deposit: booking.deposit,
    imageUrl: typeof booking.image_url === 'string' ? booking.image_url : null,
    manageUrl: booking.manage_url,
    locationAddress: booking.location_address,
    locationMapsUrl: booking.location_maps_url,
    title: booking.product_name ?? (sameLocale ? matchingHandoff?.title : undefined),
    policySummary: sameLocale && sameLocation && sameProduct && matchingHandoff?.policySummary ? matchingHandoff.policySummary : booking.policy_summary,
    retryRefund: booking.status === 'cancelled' && booking.can_retry_cancellation,
    // The cancel page cancels, or retries a failed refund after cancelling; no link once
    // neither is possible, including when the offering's advance notice has closed cancellation.
    cancelUrl: (booking.status === 'cancelled' ? booking.can_retry_cancellation : booking.advance_notice_minutes === null || outsideNotice(booking.starts_at, booking.advance_notice_minutes))
      ? `${language.localePath('/bookings/cancel')}?id=${encodeURIComponent(requestId)}#${token}`
      : null,
  }
}
