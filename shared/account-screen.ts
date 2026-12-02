import type { BuyerPaymentEntry } from './account-activity'
import type { NotificationCategorySetting } from './notification-categories'
import { paymentMoney } from './payment-display'
import { formatTimestamp } from '~/utils/timezone'
import { platformText } from './platform-locales'

/**
 * Account settings: one list of rows for the web dashboard and the iPhone app.
 * Each surface decides where a row goes; the rows, their order and what each
 * row says come from here.
 */
export type AccountRowId = 'personal' | 'login' | 'notifications' | 'calendar' | 'appearance' | 'payments' | 'organizations' | 'log-out'

export interface AccountRow {
  id: AccountRowId
  label: string
  summary?: string
}

export interface AccountRowsInput {
  name: string | null
  phoneNumber: string | null
  email: string
  /** Every notification category's channels; null while they are still being read. */
  notifications: NotificationCategorySetting[] | null
  organizations: number
  /** The appearance kept on this device. The server cannot know it, so the app fills it in. */
  theme?: 'system' | 'light' | 'dark'
}

export function getThemeOptions(locale: string) {
  return (['system', 'light', 'dark'] as const).map(value => ({ value,
    label: platformText(locale, `cms_metadata.account.theme_${value}`),
    description: platformText(locale, `cms_metadata.account.theme_${value}_description`),
  }))
}

export function accountRows(input: AccountRowsInput, locale = 'en'): AccountRow[] {
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms_metadata.account.${key}`, values)
  const on = input.notifications?.filter(setting => setting.email || setting.whatsapp || setting.push).length
  const notifications = input.notifications === null ? '' : on === input.notifications.length ? text('all_on') : text('notifications_on', { on: on!, count: input.notifications.length })
  return [
    { id: 'personal', label: text('personal_information'), summary: [input.name, input.phoneNumber].filter(Boolean).join(' · ') || text('personal_summary') },
    { id: 'login', label: text('login_security'), summary: input.email },
    { id: 'notifications', label: text('notifications'), summary: notifications },
    // Availability belongs to an organization, so it is offered once there is one.
    ...(input.organizations ? [{ id: 'calendar' as const, label: text('profile_availability'), summary: text('profile_availability_summary') }] : []),
    { id: 'appearance', label: text('appearance'), summary: input.theme ? text(`appearance_${input.theme}`) : undefined },
    { id: 'payments', label: text('payments'), summary: text('payments_summary') },
    { id: 'organizations', label: text('organizations'), summary: input.organizations === 0 ? undefined : text('organization_count', { count: input.organizations }) },
    { id: 'log-out', label: text('log_out') },
  ]
}

/** Airbnb heads the current year "Completed" and each past year by its number. */
export function paymentYearLabel(entry: Pick<BuyerPaymentEntry, 'created_at'>, now = new Date(), locale = 'en'): string {
  const year = entry.created_at.slice(0, 4)
  return year === String(now.getUTCFullYear()) ? platformText(locale, 'cms_metadata.account.completed') : year
}

/** "Paid Nov 19" or "Refunded Nov 19". */
export function paymentHeadline(entry: Pick<BuyerPaymentEntry, 'kind' | 'created_at'>, locale = 'en'): string {
  return platformText(locale, entry.kind === 'paid' ? 'cms_metadata.account.paid_on' : 'cms_metadata.account.refunded_on', {
    date: formatTimestamp(entry.created_at, locale, 'UTC', { month: 'short', day: 'numeric' }),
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
  return [os, browser].filter(Boolean).join(' · ') || platformText(locale, 'cms_metadata.account.unknown_device')
}
