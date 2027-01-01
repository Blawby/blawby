import { ACCOUNT_CALENDAR_PATH, ACCOUNT_CALENDAR_ENDPOINT } from './account-calendar'
import type { CatalogRow } from './catalog-screen'
import { ACCOUNT_ACTIVITY_FILTERS, ACCOUNT_ACTIVITY_PATH, type AccountActivityFilter, type BuyerPaymentEntry } from './account-activity'
import { NOTIFICATION_CATEGORIES, type NotificationCategory, type NotificationCategorySetting } from './notification-categories'
import { paymentMoney } from './payment-display'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import { platformText } from './platform-locales'
import { WEEKDAYS } from './reservation-hours'

export const ACCOUNT_SETTINGS_DESTINATION = {
  label: 'Account settings', icon: 'i-lucide-user-round-cog', symbol: 'person.crop.circle', to: '/dashboard/account/profile',
} as const

export const ACCOUNT_WORKSPACE_PICKER = {
  label: 'Organizations', icon: 'i-lucide-building-2', symbol: 'building.2', to: `${ACCOUNT_SETTINGS_DESTINATION.to}/organizations`,
} as const

/** Signed in with more than one business and none chosen: the screen that asks which to open. */
export const ACCOUNT_CHOOSE_ORGANIZATION_PATH = '/dashboard/account/choose-organization'

/** Website setup: the form `/dashboard/onboarding` shows. */
export const ACCOUNT_ONBOARDING_PATH = '/dashboard/account/onboarding'

export function accountWorkspaceDeletionPath(organizationId: string) {
  return `${ACCOUNT_WORKSPACE_PICKER.to}/${encodeURIComponent(organizationId)}/delete`
}

const ACCOUNT_SCREEN_ENDPOINT = '/api/account/screen'
export const ACCOUNT_WORKSPACES_SCREEN_KEY = 'account-workspaces-screen'
export const ACCOUNT_AVATAR_MAX_BYTES = 5 * 1024 * 1024
export const ACCOUNT_PHONE_OTP_LENGTH = 6
export const ACCOUNT_MENU_PATH = '/dashboard/account/menu'
export const ACCOUNT_AVAILABILITY_PATH = `${ACCOUNT_SETTINGS_DESTINATION.to}/calendar`
export const AVAILABILITY_HOURS_CONCERNS = ['timezone', ...WEEKDAYS] as const
export const AVAILABILITY_PROFILE_CONCERNS = ['name', 'photo', 'bio', 'published'] as const
const availabilitySections = [
  '', '/hours', '/profile', '/profile/edit', '/time-off', '/google-calendar',
  ...AVAILABILITY_HOURS_CONCERNS.map(concern => `/hours/${concern}`),
  ...AVAILABILITY_PROFILE_CONCERNS.map(concern => `/profile/${concern}`),
] as const
const ownedAccountPatterns = [
  `${ACCOUNT_ACTIVITY_PATH}/payment/{payment_id}`,
  `${ACCOUNT_ACTIVITY_PATH}/booking/{booking_id}`,
  `${ACCOUNT_ACTIVITY_PATH}/stay/{booking_id}`,
  ...availabilitySections.map(section => `${ACCOUNT_AVAILABILITY_PATH}/{organization_id}${section}`),
].map(path_template => ({
  path_template, path_parameter: 'path',
  document: { kind: 'catalog_screen', endpoint: ACCOUNT_SCREEN_ENDPOINT },
} as const))
export const ACCOUNT_SCREEN_PATTERNS = [...ownedAccountPatterns, ...[ACCOUNT_CALENDAR_PATH, `${ACCOUNT_CALENDAR_PATH}/{day}`].map(path_template => ({
  path_template, path_parameter: 'path', query_parameters: ['view', 'month', 'date'],
  document: { kind: 'catalog_screen', endpoint: ACCOUNT_CALENDAR_ENDPOINT },
} as const))]
const PURCHASE_PATH = new RegExp(`^${ACCOUNT_ACTIVITY_PATH}/payment/([a-zA-Z0-9_-]+)$`)
const BOOKING_PATH = new RegExp(`^${ACCOUNT_ACTIVITY_PATH}(?:/upcoming|/cancelled)?/(?:booking|stay)/([a-zA-Z0-9_-]+)(/agreement/sign)?$`)
const WORKSPACE_DELETION_PATH = new RegExp(`^${ACCOUNT_WORKSPACE_PICKER.to}/([a-zA-Z0-9_-]+)/delete$`)
const ACCOUNT_AVAILABILITY_WORKSPACE_PATH = new RegExp(`^${ACCOUNT_AVAILABILITY_PATH}/([a-zA-Z0-9_-]+)(/.*)?$`)
export function accountAvailabilityPath(organizationId: string) {
  return `${ACCOUNT_AVAILABILITY_PATH}/${encodeURIComponent(organizationId)}`
}
export const ACCOUNT_LOGIN_PATH = `${ACCOUNT_SETTINGS_DESTINATION.to}/login`
export const ACCOUNT_NOTIFICATIONS_PATH = `${ACCOUNT_SETTINGS_DESTINATION.to}/notifications`
export type AccountScreenView =
  | 'account'
  | 'account-menu'
  | 'account-personal'
  | 'account-availability-workspaces'
  | 'account-organizations'
  | 'choose-organization'
  | 'onboarding'
  | 'account-login'
  | 'account-payments'
  | 'account-appearance'
  | 'account-notifications'
  | `notification:${NotificationCategory}`
  | `workspace-delete:${string}`
  | `availability:${string}`
  | `activity:${AccountActivityFilter}`
  | `purchase:${string}`
  | `booking:${string}`
  | `booking-sign:${string}`
  | `conversation-agreement:${string}`
const ACCOUNT_SCREEN_ROUTES: Readonly<Record<string, AccountScreenView>> = {
  [ACCOUNT_SETTINGS_DESTINATION.to]: 'account',
  [ACCOUNT_MENU_PATH]: 'account-menu',
  [`${ACCOUNT_SETTINGS_DESTINATION.to}/personal`]: 'account-personal',
  [`${ACCOUNT_SETTINGS_DESTINATION.to}/payments`]: 'account-payments',
  [`${ACCOUNT_SETTINGS_DESTINATION.to}/appearance`]: 'account-appearance',
  [ACCOUNT_AVAILABILITY_PATH]: 'account-availability-workspaces',
  [ACCOUNT_WORKSPACE_PICKER.to]: 'account-organizations',
  [ACCOUNT_CHOOSE_ORGANIZATION_PATH]: 'choose-organization',
  [ACCOUNT_ONBOARDING_PATH]: 'onboarding',
  [ACCOUNT_LOGIN_PATH]: 'account-login',
  [ACCOUNT_NOTIFICATIONS_PATH]: 'account-notifications',
  ...Object.fromEntries(ACCOUNT_ACTIVITY_FILTERS.map(({ value, to }) => [to, `activity:${value}` as const])),
  ...Object.fromEntries(NOTIFICATION_CATEGORIES.map(category => [`${ACCOUNT_NOTIFICATIONS_PATH}/${category}`, `notification:${category}` as const])),
}
export const ACCOUNT_SCREEN_PATHS = Object.keys(ACCOUNT_SCREEN_ROUTES)
export function accountScreenView(path: string): AccountScreenView | undefined {
  if (Object.hasOwn(ACCOUNT_SCREEN_ROUTES, path)) return ACCOUNT_SCREEN_ROUTES[path]
  const availability = ACCOUNT_AVAILABILITY_WORKSPACE_PATH.exec(path)
  if (availability && availabilitySections.some(section => section === (availability[2] ?? ''))) return `availability:${availability[1]}${availability[2] ?? ''}`
  const payment = PURCHASE_PATH.exec(path)?.[1]
  if (payment) return `purchase:${payment}`
  const conversation = /^\/dashboard\/account\/messages\/([^/]+)\/agreement$/.exec(path)
  if (conversation) return `conversation-agreement:${decodeURIComponent(conversation[1]!)}`
  const booking = BOOKING_PATH.exec(path)
  if (booking) return booking[2] ? `booking-sign:${booking[1]}` : `booking:${booking[1]}`
  const id = WORKSPACE_DELETION_PATH.exec(path)?.[1]
  return id ? `workspace-delete:${id}` : undefined
}

/** The API document behind a canonical account destination. */
export function accountScreenReference(path: string, calendarReturn?: string) {
  if (!accountScreenView(path)) return undefined
  return { kind: 'catalog_screen', endpoint: `${ACCOUNT_SCREEN_ENDPOINT}?${new URLSearchParams({ path, ...(calendarReturn ? { calendar_return: calendarReturn } : {}) })}` } as const
}

export type AccountRowId = 'personal' | 'login' | 'notifications' | 'calendar' | 'appearance' | 'payments' | 'organizations' | 'log-out'
export type AccountRow = CatalogRow & { id: AccountRowId; native: string }

export interface AccountRowsInput {
  name: string | null
  phoneNumber: string | null
  email: string
  /** Every notification category's channels; null while they are still being read. */
  notifications: NotificationCategorySetting[] | null
  organizations: number
  selectedOrganizationId: string | null
}

export function getThemeOptions(locale: string) {
  return (['system', 'light', 'dark'] as const).map(value => ({ value, label: platformText(locale, `cms_metadata.account.theme_${value}`) }))
}

export function accountSignOutRow(locale = 'en'): AccountRow {
  const label = platformText(locale, 'cms_metadata.account.log_out')
  return { id: 'log-out', label, icon: 'i-lucide-log-out', symbol: 'rectangle.portrait.and.arrow.right', native: 'sign-out',
    action: { kind: 'sign_out', label, confirmation: platformText(locale, 'cms.log_out_confirmation'), cancel_label: platformText(locale, 'cms.cancel') } }
}

export function accountRows(input: AccountRowsInput, locale = 'en'): AccountRow[] {
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms_metadata.account.${key}`, values)
  const settings = input.notifications
  const channels = ['email', 'whatsapp', 'push'] as const
  const on = settings?.filter(setting => channels.some(channel => setting[channel])).length ?? 0
  const disabled = channels.filter(channel => settings?.length && settings.every(setting => !setting[channel]))
  const notifications = settings === null ? '' : settings.every(setting => channels.every(channel => setting[channel])) ? text('all_on')
    : disabled.length ? text('channels_off', { channels: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(disabled.map(channel => platformText(locale, `cms_metadata.notifications.channel_${channel}`))) })
      : text('notifications_on', { on, count: settings.length })
  const row = (id: AccountRowId, label: string, icon: string, symbol: string, native: string, summary?: string, suffix: string = id): AccountRow => {
    const to = `${ACCOUNT_SETTINGS_DESTINATION.to}/${suffix}`
    return { id, label, icon, symbol, native, summary, to, ...(accountScreenView(to) ? { screen: true } : {}) }
  }
  return [
    row('personal', text('personal_information'), 'i-lucide-user-round', 'person.crop.circle', 'account-personal', [input.name, input.phoneNumber].filter(Boolean).join(' · ') || text('personal_summary')),
    row('login', text('login_security'), 'i-lucide-shield-check', 'lock.shield', 'account-login', input.email),
    row('notifications', text('notifications'), 'i-lucide-bell', 'bell', 'account-notifications', notifications),
    ...(input.organizations ? [row('calendar', text('profile_availability'), 'i-lucide-calendar-clock', 'calendar.badge.clock', 'account-profile',
      text('profile_availability_summary'), input.selectedOrganizationId ? `calendar/${encodeURIComponent(input.selectedOrganizationId)}` : 'calendar')] : []),
    { ...row('appearance', text('appearance'), 'i-lucide-palette', 'circle.lefthalf.filled', 'account-appearance'), device_value: 'appearance',
      device_value_labels: { system: text('appearance_system'), light: text('appearance_light'), dark: text('appearance_dark') } },
    row('payments', text('payments'), 'i-lucide-credit-card', 'creditcard', 'account-payments', text('payments_summary')),
    row('organizations', text('organizations'), 'i-lucide-building-2', 'building.2', 'account-organizations',
      input.organizations === 0 ? undefined : text('organization_count', { count: input.organizations })),
    accountSignOutRow(locale),
  ]
}

/** Airbnb heads the current year "Completed" and each past year by its number. */
export function paymentYearLabel(entry: Pick<BuyerPaymentEntry, 'created_at' | 'timezone'>, now = new Date(), locale = 'en'): string {
  const year = localDateAt(new Date(entry.created_at), entry.timezone).slice(0, 4)
  return year === localDateAt(now, entry.timezone).slice(0, 4) ? platformText(locale, 'cms_metadata.account.completed') : year
}

/** "Paid Nov 19" or "Refunded Nov 19". */
export function paymentHeadline(entry: Pick<BuyerPaymentEntry, 'kind' | 'created_at' | 'timezone'>, locale = 'en'): string {
  return platformText(locale, entry.kind === 'paid' ? 'cms_metadata.account.paid_on' : 'cms_metadata.account.refunded_on', {
    date: formatTimestamp(entry.created_at, locale, entry.timezone, { month: 'short', day: 'numeric' }),
  })
}

/** "Thủ Đức · Aug 11–Oct 11": what, and the dates of the visit it paid for. */
export function paymentWhenLabel(entry: Pick<BuyerPaymentEntry, 'title' | 'starts_at' | 'ends_at' | 'timezone'>, locale = 'en'): string {
  if (!entry.starts_at || !entry.ends_at || !entry.timezone) return entry.title
  const start = formatTimestamp(entry.starts_at, locale, entry.timezone, { month: 'short', day: 'numeric' })
  const end = formatTimestamp(entry.ends_at, locale, entry.timezone, { month: 'short', day: 'numeric' })
  return `${entry.title} · ${start === end ? start : `${start}–${end}`}`
}

/** The amount and its currency, as the line's trailing value reads. */
export function paymentAmountLabel(entry: Pick<BuyerPaymentEntry, 'amount' | 'currency'>, locale = 'en'): string {
  return `${paymentMoney(entry.amount, entry.currency, locale)} ${entry.currency}`
}

/** "iOS · Safari": the platform and browser a session signed in from. */
export function describeDevice(userAgent?: string | null, locale = 'en'): string {
  const ua = userAgent ?? ''
  const os = /iPhone|iPad|Darwin\//.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : /CFNetwork\//.test(ua) ? platformText(locale, 'cms_metadata.account.iphone_app') : null
  return os && browser ? platformText(locale, 'cms.device_platform_browser', { platform: os, browser })
    : os ?? browser ?? platformText(locale, 'cms_metadata.account.unknown_device')
}
