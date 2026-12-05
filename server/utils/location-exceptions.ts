import { HTTPError, type H3Event } from 'nitro'
import { readBody } from 'nitro/h3'
import { getDashboardLocationContext } from '~/server/utils/dashboard-context'
import { updateLocation, type UpdateLocationInput } from '~/server/utils/location-management'
import { parseSpecialHours, type SpecialHours } from '~/shared/reservation-hours'

/**
 * One closure or dated-hours exception of a location, written through the same
 * `special_hours` update the location PATCH and MCP use. `index` is the entry's
 * position, or `new` to add one; `entry` is absent to remove it.
 */
export async function writeLocationException(event: H3Event, locationId: string, index: string, mode: 'save' | 'remove') {
  const body = mode === 'save' ? await readBody<Record<string, unknown>>(event) : {}
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HTTPError({ statusCode: 400, message: 'Invalid request body' })
  const { updated_at: revision, ...entry } = body
  const { db, env, session, organization, location } = await getDashboardLocationContext(event, locationId)
  if (location.organization_id !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Location not found' })
  const entries: NonNullable<SpecialHours> = parseSpecialHours(location.special_hours ? JSON.parse(String(location.special_hours)) : null) ?? []
  const position = index === 'new' ? entries.length : Number(index)
  if (!Number.isInteger(position) || position < 0 || position > entries.length || position === entries.length && mode === 'remove') throw new HTTPError({ statusCode: 404, message: 'Exception not found' })
  if (mode === 'remove') entries.splice(position, 1)
  else entries[position] = entry as NonNullable<SpecialHours>[number]
  const result = await updateLocation(db, organization.id, locationId, {
    special_hours: entries as UpdateLocationInput['special_hours'],
    updated_at: typeof revision === 'string' ? revision : location.updated_at,
  }, session.user.id, env, undefined, { current: location })
  if (result.status >= 400) throw new HTTPError({ statusCode: result.status, message: (result.data as { error?: string }).error ?? 'The exception could not be saved', data: result.data })
  return { success: true as const, position }
}
