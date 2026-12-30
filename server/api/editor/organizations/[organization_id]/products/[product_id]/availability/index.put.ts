import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireProductAccess } from '~/server/utils/location-access'
import { listAvailabilityRules, replaceWeeklySchedule } from '~/server/utils/availability'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'

/**
 * Replace the weekly schedule a product runs at one location.
 *
 * The body is the whole schedule for that branch: every (weekday, time) the
 * merchant runs, using the Product's duration and capacity.
 * A body naming a weekday and its start_times replaces that day alone and
 * keeps every other day as saved.
 * Times are the branch's wall clock; the branch's timezone is what makes them
 * instants. See replaceWeeklySchedule for what a removed slot does to the
 * sessions already generated from it.
 */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) return jsonResponse({ error: 'Organization ID and product ID are required' }, { status: 400 })
  const body = await readStrictBody<{ location_id: unknown; slots?: unknown; weekday?: unknown; start_times?: unknown }>(event, { location_id: 'unknown', slots: 'unknown', weekday: 'unknown', start_times: 'unknown' })
  if (typeof body.location_id !== 'string' || !body.location_id) return jsonResponse({ error: 'location_id must be a location ID; an online offering is booked in its provider\'s working hours' }, { status: 400 })
  const { db, session, organization } = await requireProductAccess(event, organizationId, productId)
  const day = body.weekday !== undefined
  if (day === (body.slots !== undefined)) return jsonResponse({ error: 'Send either slots for the whole week, or a weekday with its start_times' }, { status: 400 })
  if (day && (typeof body.weekday !== 'number' || !Number.isInteger(body.weekday) || body.weekday < 0 || body.weekday > 6 || !Array.isArray(body.start_times))) {
    return jsonResponse({ error: 'weekday must be 0 to 6 and start_times a list of times' }, { status: 400 })
  }
  const slots = day
    ? [...(await listAvailabilityRules(db, organization.id, productId, body.location_id)).filter(rule => rule.weekday !== body.weekday).map(rule => ({ weekday: rule.weekday, start_time: rule.start_time.slice(0, 5) })),
      ...(body.start_times as unknown[]).map(start_time => ({ weekday: body.weekday, start_time }))]
    : body.slots
  const result = await replaceWeeklySchedule(db, {
    organizationId: organization.id, productId, locationId: body.location_id,
    slots, actorId: session.user.id,
  })
  return jsonResponse({ success: true, ...result })
})
