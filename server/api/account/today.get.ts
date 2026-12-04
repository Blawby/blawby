import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { listAgenda, listTodayAgenda } from '~/server/utils/dashboard-agenda'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { agendaToTodayCard, todayFeedSchema } from '~/shared/dashboard-today'
import { addLocalDays, localDateAt } from '~/utils/timezone'

/** The buyer's Today and Upcoming, scoped to the visits this account owns. */
export default defineHandler(async event => {
  const { range = 'today', document } = getQuery(event)
  if (range !== 'today' && range !== 'upcoming') {
    throw new HTTPError({ statusCode: 400, message: 'range must be today or upcoming', data: { code: 'INVALID_TODAY_QUERY', field: 'range' } })
  }
  const env = cloudflareEnv(event)
  const session = await getAuthSession(event, env)
  if (!session) throw new HTTPError({ statusCode: 401, statusMessage: 'Sign in to view your bookings' })
  const scope = { buyerUserId: session.user.id }
  const locale = applicationLocale(event)
  const now = new Date()
  const resolved_at = now.toISOString()
  const from = addLocalDays(resolved_at.slice(0, 10), -1)
  const items = range === 'today'
    ? (await listTodayAgenda(env.DB, scope, {}, now)).items
    : (await listAgenda(env.DB, scope, { from, to: addLocalDays(from, 364), kinds: ['booking', 'stay'] }))
        .items.filter(item => item.day_key > localDateAt(now, item.timezone))
  const feed = todayFeedSchema.parse({ cards: items.map(item => agendaToTodayCard(item, { resolved_at, locale })), resolved_at })
  const today = document === 'true' ? {
    session_id: session.session.id,
    screen: (await import('~/server/utils/agenda-layout')).personalTodayScreen(range, locale, feed.cards, items),
  } : feed
  return jsonResponse(finalizeRequestMetrics(event, 'account-today', today), {
    headers: { 'cache-control': 'private, no-store' },
  })
})
