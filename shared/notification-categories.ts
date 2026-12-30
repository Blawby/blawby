/**
 * What a person can be notified about, and over which channel.
 *
 * A notification is delivered to a person, so the preference belongs to the
 * person — not to a site. This replaced `settings_json.$.config.owner_notification_channels`,
 * which was per-site and, when unset, picked a channel from whichever data
 * happened to exist (`hasWhatsAppPhone ? ['whatsapp'] : ['email']`).
 *
 * The defaults below are the single source of a category's setting for a user
 * with no stored row. There is no per-user backfill, so nothing can drift out
 * of step with this table.
 */

export const NOTIFICATION_CATEGORIES = [
  'account_security',
  'reservations_bookings',
  'messages',
  'tasks',
  'reviews',
  'review_requests',
  'organization_and_billing',
  'product_news',
] as const

export type NotificationCategory = typeof NOTIFICATION_CATEGORIES[number]

export type NotificationChannel = 'email' | 'whatsapp' | 'push'

export interface NotificationCategorySetting {
  email: boolean
  whatsapp: boolean
  push: boolean
}

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
}

/**
 * Account security email cannot be switched off. Losing a password reset or an
 * email verification locks a person out of their own account, and an
 * organization invitation that silently never arrives looks like a broken
 * product rather than an honoured preference.
 *
 * This governs channel delivery only. An email's transactional, subscribed or
 * promotional purpose is declared by its message, independently of this list.
 */
export const MANDATORY_EMAIL_CATEGORIES = ['account_security'] as const satisfies readonly NotificationCategory[]

export function isMandatoryEmailCategory(category: NotificationCategory): boolean {
  return (MANDATORY_EMAIL_CATEGORIES as readonly NotificationCategory[]).includes(category)
}

export const NOTIFICATION_CATEGORY_DEFAULTS = {
  account_security: { email: true, whatsapp: false, push: false },
  reservations_bookings: { email: false, whatsapp: true, push: true },
  messages: { email: false, whatsapp: true, push: true },
  tasks: { email: false, whatsapp: false, push: true },
  reviews: { email: false, whatsapp: false, push: false },
  review_requests: { email: false, whatsapp: false, push: false },
  organization_and_billing: { email: false, whatsapp: false, push: false },
  product_news: { email: false, whatsapp: false, push: false },
} as const satisfies Record<NotificationCategory, NotificationCategorySetting>

export const NOTIFICATION_CATEGORY_ICONS = {
  account_security: 'i-lucide-shield-check',
  reservations_bookings: 'i-lucide-calendar-check',
  messages: 'i-lucide-message-circle',
  tasks: 'i-lucide-list-checks',
  reviews: 'i-lucide-star',
  review_requests: 'i-lucide-message-square-heart',
  organization_and_billing: 'i-lucide-credit-card',
  product_news: 'i-lucide-megaphone',
} as const satisfies Record<NotificationCategory, string>
