import { HTTPError } from 'nitro'
import { execute, executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_DEFAULTS,
  isMandatoryEmailCategory,
  isNotificationCategory,
  type NotificationCategory,
  type NotificationCategorySetting,
  type NotificationChannel,
} from '~/shared/notification-categories'
import { notificationCategoryLabels } from '~/shared/platform-locales'
import { syncProductNewsContact, type ProductNewsEnv } from '~/server/domain/product-news-contacts'

interface PreferenceRow {
  category: string
  email_enabled: number
  whatsapp_enabled: number
  push_enabled: number
}

export type NotificationPreferences = Record<NotificationCategory, NotificationCategorySetting>

/**
 * Who changed a preference. A person's own change is projected to the email
 * provider after the D1 write; a change the provider reported (a Resend
 * unsubscribe) is only recorded, because sending it back would be an echo of
 * the provider's own state.
 */
type PreferenceChange = { origin: 'user'; env: ProductNewsEnv } | { origin: 'provider' }

function defaults(): NotificationPreferences {
  return Object.fromEntries(
    NOTIFICATION_CATEGORIES.map(category => [category, { ...NOTIFICATION_CATEGORY_DEFAULTS[category] }]),
  ) as NotificationPreferences
}

/**
 * Every category for one person, stored rows overlaying the defaults.
 *
 * A missing row is not a missing value: NOTIFICATION_CATEGORY_DEFAULTS is the
 * source of a category's setting until the person changes it, and there is no
 * second place that answers the question.
 */
export async function getNotificationPreferences(db: DbClient, userId: string): Promise<NotificationPreferences> {
  const plan = prepareNotificationPreferences(userId)
  return plan.read((await executeBatch(db, [plan.query]))[0]!)
}

export function prepareNotificationPreferences(userId: string | BatchQuery) {
  const user = typeof userId === 'string' ? { query: '?', params: [userId] } : userId
  const query = {
    query: `SELECT category, email_enabled, whatsapp_enabled, push_enabled FROM user_notification_preferences WHERE user_id = ${user.query}`,
    params: user.params,
  }
  return { query, read(result: D1Result): NotificationPreferences {
    const preferences = defaults()
    for (const row of result.results as PreferenceRow[]) {
      if (!isNotificationCategory(row.category)) {
        throw new HTTPError({ statusCode: 500, message: 'Stored notification category is invalid', data: { code: 'INVALID_NOTIFICATION_CATEGORY', field: 'category' } })
      }
      preferences[row.category] = {
        email: Boolean(row.email_enabled),
        whatsapp: Boolean(row.whatsapp_enabled),
        push: Boolean(row.push_enabled),
      }
    }
    return preferences
  } }
}

export function prepareNotificationCategoryLabels(userId: string | BatchQuery, locale = 'en') {
  const user = typeof userId === 'string' ? { query: '?', params: [userId] } : userId
  return {
    query: { query: `SELECT DISTINCT o.vertical FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ${user.query}`, params: user.params },
    read: (result: D1Result) => notificationCategoryLabels((result.results as { vertical: string }[]).map(row => row.vertical), locale),
  }
}

export function prepareNotificationBounce(userId: string | BatchQuery) {
  const user = typeof userId === 'string' ? { query: '?', params: [userId] } : userId
  return {
    query: {
      query: `SELECT u.email AS address, d.error, d.updated_at AS failed_at,
          (SELECT timezone FROM organization WHERE id = COALESCE((SELECT organization_id FROM activity_entries WHERE id = d.activity_entry_id),
            (SELECT organization_id FROM tasks WHERE id = d.task_id),
            (SELECT c.organization_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = d.message_id))) AS timezone
        FROM user u JOIN guest_thread_deliveries d
        ON json_extract(d.email_json, '$.message.to') = u.email
        WHERE u.id = ${user.query} AND d.purpose = 'owner_alert' AND d.channel = 'email' AND d.status = 'failed'
        AND d.updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
        AND d.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', u.createdAt, 'unixepoch')
        ORDER BY d.updated_at DESC LIMIT 1`,
      params: user.params,
    },
    read: (result: D1Result) => (result.results[0] as { address: string; error: string | null; failed_at: string; timezone: string } | undefined) ?? null,
  }
}

/**
 * A person's own settings change for one category.
 *
 * Every Product News save is that person's explicit statement of the email
 * setting they see, so the Resend projection is brought to it each time — an
 * earlier save whose provider sync failed is repaired by saving again.
 */
export async function setNotificationPreference(
  db: DbClient,
  env: ProductNewsEnv,
  userId: string,
  category: NotificationCategory,
  setting: NotificationCategorySetting,
): Promise<void> {
  if (isMandatoryEmailCategory(category) && !setting.email) {
    throw new Error(`${category} email cannot be disabled`)
  }
  await execute(
    db,
    `INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT (user_id, category) DO UPDATE SET
       email_enabled = excluded.email_enabled,
       whatsapp_enabled = excluded.whatsapp_enabled,
       push_enabled = excluded.push_enabled,
       updated_at = excluded.updated_at`,
    [userId, category, setting.email ? 1 : 0, setting.whatsapp ? 1 : 0, setting.push ? 1 : 0],
  )
  if (category === 'product_news') {
    await syncProductNewsContact(db, env, userId, setting.email ? 'user_opt_in' : 'user_opt_out')
  }
}

/**
 * Sets one category’s email choice without reading the row first.
 *
 * An unsubscribe silences the email and leaves WhatsApp and push alone, but
 * doing that as read-then-write would let a settings save between the two be
 * overwritten by whatever the read saw. On conflict only email_enabled moves; a
 * person with no row yet gets one carrying the category's default WhatsApp and
 * push settings.
 */
export async function setCategoryEmail(
  db: DbClient,
  userId: string,
  category: NotificationCategory,
  enabled: boolean,
  change: PreferenceChange,
): Promise<void> {
  if (isMandatoryEmailCategory(category) && !enabled) {
    throw new Error(`${category} email cannot be disabled`)
  }
  await execute(
    db,
    `INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT (user_id, category) DO UPDATE SET
       email_enabled = excluded.email_enabled,
       updated_at = excluded.updated_at`,
    [userId, category, enabled ? 1 : 0, NOTIFICATION_CATEGORY_DEFAULTS[category].whatsapp ? 1 : 0, NOTIFICATION_CATEGORY_DEFAULTS[category].push ? 1 : 0],
  )
  if (category === 'product_news' && change.origin === 'user') {
    await syncProductNewsContact(db, change.env, userId, enabled ? 'user_opt_in' : 'user_opt_out')
  }
}

/**
 * Whether one person wants one category on one channel.
 *
 * This is a preference, not an authorization. A `true` here means the person
 * asked for the message; whether the address or number may receive it at all is
 * still decided by isAuthorizedWhatsAppRecipient and by who owns the mailbox.
 */
export async function wantsNotification(
  db: DbClient,
  userId: string,
  category: NotificationCategory,
  channel: NotificationChannel,
): Promise<boolean> {
  if (channel === 'email' && isMandatoryEmailCategory(category)) return true
  const { setting } = await resolveNotificationPreference(db, userId, category)
  return setting[channel]
}

export async function resolveNotificationPreference(db: DbClient, userId: string, category: NotificationCategory) {
  const row = await queryFirst<PreferenceRow>(
    db,
    'SELECT category, email_enabled, whatsapp_enabled, push_enabled FROM user_notification_preferences WHERE user_id = ? AND category = ?',
    [userId, category],
  )
  return {
    setting: row ? {
      email: isMandatoryEmailCategory(category) || Boolean(row.email_enabled),
      whatsapp: Boolean(row.whatsapp_enabled),
      push: Boolean(row.push_enabled),
    } : NOTIFICATION_CATEGORY_DEFAULTS[category],
    emailExplicitlyEnabled: Boolean(row?.email_enabled),
  }
}

/**
 * A SQL predicate for "this user wants `category` over email", for callers that
 * must page recipients — filtering in JavaScript after a LIMIT returns an empty
 * batch whenever the first page is all opt-outs, and the same page then comes
 * back forever.
 *
 * Returns the fragment and the parameters it consumes, in order.
 */
export function wantsCategoryEmailSql(userIdColumn: string, category: NotificationCategory): { sql: string; params: unknown[] } {
  if (isMandatoryEmailCategory(category)) return { sql: '1 = 1', params: [] }
  // A booking made without an account can still receive its guest review invitation.
  // A saved opt-out takes precedence, including one recorded from the email's unsubscribe link.
  if (category === 'review_requests') {
    return {
      sql: `COALESCE((SELECT pref.email_enabled FROM user_notification_preferences pref
              WHERE pref.user_id = ${userIdColumn} AND pref.category = ?),
              EXISTS (SELECT 1 FROM user guest WHERE guest.id = ${userIdColumn} AND guest.isAnonymous = 1)) = 1`,
      params: [category],
    }
  }
  return {
    sql: `COALESCE((SELECT pref.email_enabled FROM user_notification_preferences pref
            WHERE pref.user_id = ${userIdColumn} AND pref.category = ?), ?) = 1`,
    params: [category, NOTIFICATION_CATEGORY_DEFAULTS[category].email ? 1 : 0],
  }
}
