import { platformText } from '~/shared/platform-locales'
import { normalizeVertical } from '~/utils/vertical-copy'
import type { ProductKind } from '~/shared/product-details'

/**
 * What a tenant and their guest call one booking.
 *
 * The single source of this vocabulary. Before this existed the dashboard, the
 * booking detail screen and the guest-facing change page each derived the noun
 * locally and disagreed: a professional-services org read "You have 3
 * consultations" on Today, opened one, and the same record was a "booking"
 * everywhere else including the email its guest received.
 *
 * Words only. Whether a booking needs the tenant's approval is a lifecycle
 * question and belongs with the per-site capabilities, not here.
 */
export interface BookingPresentation {
	/** Lowercase, for mid-sentence use: `Change ${noun}`. */
	noun: string
	nounPlural: string
	/** Sentence case, for headings and labels. */
	label: string
	labelPlural: string
	/** Lowercase counterparty noun: 'guest' | 'client'. */
	counterpartyNoun: string
	/** Sentence case counterparty label: 'Guest' | 'Client'. */
	counterpartyLabel: string
	/** Sentence case fact label for the group: 'Party size' | 'Guests' | 'Clients'. */
	partyLabel: string
	/** Format a head count / party quantity: e.g. '1 client', '2 guests', '4+ guests'. */
	formatCount: (count: number | string, isMinimum?: boolean) => string
}


function formatPresentationCount(locale: string, key: string, count: number | string, isMinimum?: boolean): string {
  const raw = String(count).trim()
  const hasPlus = isMinimum || raw.endsWith('+')
  const number = parseInt(raw, 10)
  if (Number.isNaN(number)) return raw
  return platformText(locale, key, { count: hasPlus ? Math.max(2, number) : number, value: `${number}${hasPlus ? '+' : ''}` })
}

function bookingPresentation(kind: 'reservation' | 'consultation' | 'booking', locale: string): BookingPresentation {
  const consultation = kind === 'consultation'
  const counterparty = consultation ? 'client' : 'guest'
  return {
    noun: kind === 'consultation' ? platformText(locale, 'cms.consultation') : kind === 'reservation' ? platformText(locale, 'cms.reservation') : platformText(locale, 'cms_metadata.stay.booking'),
    nounPlural: kind === 'consultation' ? platformText(locale, 'cms_metadata.stay.consultations_noun') : kind === 'reservation' ? platformText(locale, 'cms.reservations') : platformText(locale, 'cms.bookings'),
    label: kind === 'consultation' ? platformText(locale, 'cms_metadata.stay.consultation') : kind === 'reservation' ? platformText(locale, 'cms_metadata.stay.reservation') : platformText(locale, 'cms_metadata.registry.booking_948e03'),
    labelPlural: kind === 'consultation' ? platformText(locale, 'cms_metadata.stay.consultations') : kind === 'reservation' ? platformText(locale, 'cms_metadata.stay.reservations') : platformText(locale, 'cms_metadata.stay.bookings'),
    counterpartyNoun: consultation ? platformText(locale, 'cms_metadata.stay.client_noun') : platformText(locale, 'cms_metadata.stay.guest'),
    counterpartyLabel: consultation ? platformText(locale, 'cms_metadata.stay.client') : platformText(locale, 'cms.guest'),
    partyLabel: consultation ? platformText(locale, 'cms.clients') : kind === 'reservation' ? platformText(locale, 'cms.party_size') : platformText(locale, 'cms.guests'),
    formatCount: (count, isMinimum) => formatPresentationCount(locale, counterparty === 'client' ? 'cms_metadata.stay.value_client_value_clients' : 'cms_metadata.stay.value_guest_value_guests', count, isMinimum),
  }
}

/**
 * The noun is keyed by the kind of product booked, then narrowed by the
 * vertical. A restaurant that also sells experiences takes a *reservation* for
 * a table and a *booking* for an experience, so the kind has to lead —
 * deriving from the site's vertical alone would call both of them reservations.
 */
function bookingKind(productKind: ProductKind, vertical: string | null | undefined): 'consultation' | 'reservation' | 'booking' {
  if (!vertical?.trim()) throw new Error('Cannot resolve booking vocabulary: missing vertical')
  return normalizeVertical(vertical) === 'service' ? 'consultation' : productKind === 'table' ? 'reservation' : 'booking'
}

export function resolveBookingPresentation(productKind: ProductKind, vertical: string | null | undefined, locale: string = 'en'): BookingPresentation {
  return bookingPresentation(bookingKind(productKind, vertical), locale)
}

/**
 * For views that count across kinds and sites at once. One shared noun only
 * when everything on screen agrees; anything mixed is a booking, which is the
 * one word that is true of all of them.
 */
export function resolveAggregateBookingPresentation(
	entries: Array<{ kind: ProductKind; vertical: string | null | undefined }>,
  locale: string = 'en',
): BookingPresentation {
	const distinct = new Map<string, BookingPresentation>()
	for (const entry of entries) {
		const presentation = resolveBookingPresentation(entry.kind, entry.vertical, locale)
		distinct.set(bookingKind(entry.kind, entry.vertical), presentation)
		if (distinct.size > 1) return bookingPresentation('booking', locale)
	}
	return distinct.values().next().value ?? bookingPresentation('booking', locale)
}
