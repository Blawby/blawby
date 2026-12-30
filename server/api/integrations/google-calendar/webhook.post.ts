import { defineHandler } from 'nitro'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { busyCalendarForChannel, pullBusyCalendar } from '~/server/domain/member-scheduling'

/**
 * Google's push notification for a member's busy calendar. It carries no
 * event data, only "look now": the channel it names is matched to its
 * calendar by the token Google echoes back, and the calendar's changes are
 * read and stored before this answers 200. A failure answers 500 so Google
 * retries; the business's daily wake reads the same change list either way.
 */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  const headers = event.req.headers
  const channelId = headers.get('x-goog-channel-id') ?? ''
  const token = headers.get('x-goog-channel-token') ?? ''
  if (!channelId || !token) return jsonResponse({ error: 'Not a Google Calendar notification' }, { status: 400 })
  const calendar = await busyCalendarForChannel(env.DB, channelId, token)
  // A stopped channel is answered, not retried: Google drops it once its expiry passes.
  if (!calendar) return jsonResponse({ status: 'ignored', reason: 'unknown_channel' })
  if (headers.get('x-goog-resource-state') === 'sync') return jsonResponse({ status: 'ignored', reason: 'channel_opened' })
  await pullBusyCalendar(env, calendar)
  return jsonResponse({ status: 'pulled' })
})
