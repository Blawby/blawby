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
  { value: 'review', label: platformText(locale, 'cms.approve_all_reservations'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_after_you_approve_their_request_2fed15'), icon: 'i-lucide-calendar-check' },
  { value: 'instant', label: platformText(locale, 'cms_metadata.registry.instant_book_50722a'), description: platformText(locale, 'cms_metadata.registry.guests_pay_online_and_book_automatically_f9cb1b'), icon: 'i-lucide-zap' },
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

/** Whether a home takes a request for a stay its rule would refuse. Requests for longer stays and inside the advance notice are offered on every home, as Airbnb's; beyond the availability window only on a home that reviews each reservation. */
export function stayRequestExceptionOffered(home: { confirmation_mode: LodgingConfirmationMode }, field: typeof STAY_REQUEST_EXCEPTION_FIELDS[number]): boolean {
  return field !== 'allow_rtb_beyond_max_days_notice' || home.confirmation_mode === 'review'
}

/**
 * A home's rules with each request exception as it applies, for the direct site, the editor, MCP and Airbnb alike. One that cannot turn a refused
 * stay into a request reads false, as requests inside an advance notice of zero do. A home with no advance notice of its own keeps its switch: Airbnb's notice still stands there.
 */
export function stayRequestRules(confirmationMode: LodgingConfirmationMode, rules: StayCalendarRules | null): StayCalendarRules | null {
  if (!rules) return null
  const applied = { ...rules }
  for (const field of Object.values(requestExceptions)) {
    if (rules[field] && (!stayRequestExceptionOffered({ confirmation_mode: confirmationMode }, field)
      || (field === 'allow_rtb_below_booking_lead_time' && rules.booking_lead_time === 0))) applied[field] = false
  }
  return applied
}

export function stayRequestExceptionField(home: { confirmation_mode: LodgingConfirmationMode; calendar_rules: StayCalendarRules | null },
  field: CatalogField, locale: string): CatalogField[] {
  const setting = field.key.split('.').at(-1)! as keyof typeof requestExceptions
  if (!Object.hasOwn(requestExceptions, setting) || !stayRequestExceptionOffered(home, requestExceptions[setting])) return []
  const key = requestExceptions[setting]
  const label = platformText(locale, exceptionLabels[setting])
  return [{
    kind: 'select', choice_layout: 'switch', hide_label: true, key: field.key.replace(/[^.]+$/u, key), label, value: String(home.calendar_rules?.[key] === true),
    choices: [{ value: 'false', label, body: { [key]: false } }, { value: 'true', label, body: { [key]: true },
      description: platformText(locale, setting === 'default_max_nights' ? 'cms.longer_requests_minimum_maximum' : 'cms.review_each_reservation_request') }],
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
  return platformText(locale, 'cms.value_1_in_advance', { value_1: new Intl.NumberFormat(locale, { style: 'unit', unit: months ? 'month' : 'day', unitDisplay: 'long' }).format(months ?? days) })
}
