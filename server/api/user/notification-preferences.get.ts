// GET /api/user/notification-preferences — every category for the signed-in
// account, stored rows overlaying NOTIFICATION_CATEGORY_DEFAULTS, and each
// category's name in the words of that account's businesses, and the latest
// alert email to this account that bounced, which the inbox no longer shows
// inside a conversation.

import { defineHandler } from 'nitro'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { prepareNotificationBounce, prepareNotificationCategoryLabels, prepareNotificationPreferences } from '~/server/domain/notification-preferences'
import { executeBatch } from '~/server/db'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  const db = env.DB
  if (!db) return jsonResponse({ error: 'Database not available' }, { status: 500 })

  const session = await getAuthSession(event, env)
  if (!session?.user?.id) return jsonResponse({ error: 'Authentication required' }, { status: 401 })
  const locale = applicationLocale(event)

  const preferences = prepareNotificationPreferences(session.user.id)
  const labels = prepareNotificationCategoryLabels(session.user.id, locale)
  const bounce = prepareNotificationBounce(session.user.id)
  const [settingsResult, labelsResult, bounceResult] = await executeBatch(db, [preferences.query, labels.query, bounce.query])
  return jsonResponse({
    preferences: preferences.read(settingsResult!),
    labels: labels.read(labelsResult!),
    bounced_email: bounce.read(bounceResult!),
  })
})
