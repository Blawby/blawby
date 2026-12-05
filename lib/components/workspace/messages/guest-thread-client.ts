import type { InjectionKey } from 'vue'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
import type { GuestThreadSubmissionType } from '~/server/domain/guest-threads/types'

export type SubmissionType = GuestThreadSubmissionType

export const removeInboxConversationKey: InjectionKey<(id: string) => void> = Symbol('remove-inbox-conversation')

/**
 * The plural, for the filter that narrows a list to this kind. A booking may be
 * a class, a consultation or a table, so its filter uses the one word true of
 * all of them in this vertical: Consultations for a legal practice, Bookings
 * elsewhere.
 */
export function threadFilterLabel(type: SubmissionType, vertical: string | null | undefined): string {
  if (type === 'contact') return 'Direct messages'
  if (type === 'stay') return 'Stays'
  return resolveBookingPresentation('experience', vertical).labelPlural
}
