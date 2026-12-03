import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
export const LODGING_CONFIRMATION_MODES = ['instant', 'review'] as const
export type LodgingConfirmationMode = typeof LODGING_CONFIRMATION_MODES[number]

export interface LodgingBookingPolicy {
  confirmation_mode: LodgingConfirmationMode
  online_payment_required: true
}

export interface LodgingBookingChoice {
  value: LodgingConfirmationMode
  label: string
  description: string
  icon: string
}

export const lodgingBookingChoices = useMemoize((locale: string = 'en'): LodgingBookingChoice[] => ([
  { value: 'review', label: platformText(locale, 'cms_metadata.registry.approve_requests_d19367'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_after_you_approve_their_request_2fed15'), icon: 'i-lucide-calendar-check' },
  { value: 'instant', label: platformText(locale, 'cms_metadata.registry.instant_book_50722a'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_and_book_automatically_f9cb1b'), icon: 'i-lucide-zap' },
]), { getKey: (locale: string = 'en') => locale })

export function isLodgingConfirmationMode(value: unknown): value is LodgingConfirmationMode {
  return value === 'instant' || value === 'review'
}
