import type { StayCalendarRules, STAY_REQUEST_EXCEPTION_FIELDS } from './bookings'
import type { CatalogField } from './catalog-screen'
import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
export const LODGING_CONFIRMATION_MODES = ['instant', 'review'] as const
export type LodgingConfirmationMode = typeof LODGING_CONFIRMATION_MODES[number]

export interface LodgingBookingChoice {
  value: LodgingConfirmationMode
  label: string
  description: string
  icon: string
}

export const lodgingBookingChoices = memoize((locale: string = 'en'): LodgingBookingChoice[] => ([
  { value: 'instant', label: platformText(locale, 'cms_metadata.registry.instant_book_50722a'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_and_book_automatically_f9cb1b'), icon: 'i-lucide-zap' },
  { value: 'review', label: platformText(locale, 'cms.approve_all_reservations'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_after_you_approve_their_request_2fed15'), icon: 'i-lucide-calendar-check' },
]), { getKey: (locale: string = 'en') => locale })

const requestExceptions = {
  default_max_nights: 'allow_rtb_above_max_nights',
  booking_lead_time: 'allow_rtb_below_booking_lead_time',
  max_days_notice: 'allow_rtb_beyond_max_days_notice',
} as const

const exceptionLabels = {
  default_max_nights: 'cms.allow_requests_for_longer_stays',
  booking_lead_time: 'cms.allow_requests_inside_advance_notice',
  max_days_notice: 'cms.allow_requests_beyond_availability_window',
} as const

/** Whether a home takes a request for a stay its rule would refuse. Requests for longer stays are offered on every home, as Airbnb's; the others only on a home that reviews each reservation. */
export function stayRequestExceptionOffered(home: { confirmation_mode: LodgingConfirmationMode }, field: typeof STAY_REQUEST_EXCEPTION_FIELDS[number]): boolean {
  return field === 'allow_rtb_above_max_nights' || home.confirmation_mode === 'review'
}

export function stayRequestExceptionField(home: { confirmation_mode: LodgingConfirmationMode; calendar_rules: StayCalendarRules | null },
  field: CatalogField, locale: string): CatalogField[] {
  const setting = field.key.split('.').at(-1)! as keyof typeof requestExceptions
  if (!Object.hasOwn(requestExceptions, setting) || !stayRequestExceptionOffered(home, requestExceptions[setting])) return []
  const key = requestExceptions[setting]
  return [{
    kind: 'toggle', inline_toggle: true, key: field.key.replace(/[^.]+$/u, key),
    label: platformText(locale, exceptionLabels[setting]), value: String(home.calendar_rules?.[key] === true),
    hint: platformText(locale, setting === 'default_max_nights' ? 'cms.longer_requests_minimum_maximum' : 'cms.review_each_reservation_request'),
  }]
}

export function stayConfirmationMode(value: unknown): LodgingConfirmationMode {
  if (!isLodgingConfirmationMode(value)) throw new Error('Invalid home confirmation mode')
  return value
}

export function isLodgingConfirmationMode(value: unknown): value is LodgingConfirmationMode {
  return value === 'instant' || value === 'review'
}

export function stayAvailabilityWindowLabel(days: number, locale: string): string {
  if (days < 0) return platformText(locale, 'cms.calendar_settings_all_dates')
  if (days === 0) return platformText(locale, 'cms.calendar_settings_dates_closed')
  const months = days === 365 ? 12 : days === 730 ? 24 : days > 0 && days <= 330 && days % 30 === 0 ? days / 30 : undefined
  return new Intl.NumberFormat(locale, { style: 'unit', unit: months ? 'month' : 'day', unitDisplay: 'long' }).format(months ?? days)
}
