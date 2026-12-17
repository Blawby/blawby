import { HTTPError } from 'nitro'
import { execute, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { importStayNights, requireManager, stayNightClosedSql, type StayAccess } from '~/server/domain/stays'
import type { GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { platformOrigin, type DashboardNotificationLinkEnv } from '~/server/utils/dashboard-notification-links'
import { readBoundedStream } from '~/server/utils/media-mime'
import { addLocalDays, localDateAt } from '~/utils/timezone'
import { busyCalendarNights } from './stay-ical'

const EXPORT_PATH = '/api/calendar/export/'
type CalendarEnv = GuestInboxPublicationEnv & DashboardNotificationLinkEnv

interface CalendarHome {
  location_id: string
  timezone: string
}

interface ConnectedCalendar {
  id: string
  organization_id: string
  product_id: string
  name: string
  url: string
  last_read_at: string | null
  last_failure: string | null
}

const calendarColumns = 'c.id, c.organization_id, c.product_id, c.name, c.url, c.last_read_at, c.last_failure'
const homeJoin = `JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id AND p.removed_at IS NULL
  JOIN business_locations l ON l.organization_id = h.organization_id AND l.id = h.location_id`
const scopedFeed = 'organization_id = ? AND product_id = ? AND id = ?'

function assertCalendarManager(access: StayAccess, product_id: string) {
  requireManager(access)
  if (access.listingId && product_id !== access.listingId) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
}

export function calendarExportUrl(env: DashboardNotificationLinkEnv, calendar_export_token: string) {
  return new URL(EXPORT_PATH + calendar_export_token + '.ics', platformOrigin(env)).href
}

export function connectedCalendarsQuery(product_id: string, organization = BATCH_VIEWER.organization, params: string[] = []): BatchQuery {
  return {
    query: `SELECT ${calendarColumns} FROM stay_connected_calendars c
      WHERE c.organization_id = ${organization} AND c.product_id = ? ORDER BY c.name, c.id`,
    params: [...params, product_id],
  }
}

export function connectedCalendarsFromRows(rows: unknown[]) {
  return rows as ConnectedCalendar[]
}

async function calendarHome(db: DbClient, access: StayAccess, product_id: string) {
  assertCalendarManager(access, product_id)
  const home = await queryFirst<CalendarHome & { calendar_export_token: string | null }>(db,
    `SELECT h.location_id, l.timezone, h.calendar_export_token FROM product_stay_configs h ${homeJoin}
      WHERE h.organization_id = ? AND h.product_id = ?`, [access.organizationId, product_id])
  if (!home) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
  return home
}

export async function listConnectedCalendars(db: DbClient, access: StayAccess, product_id: string) {
  await calendarHome(db, access, product_id)
  const { query, params } = connectedCalendarsQuery(product_id, '?', [access.organizationId])
  return queryAll<ConnectedCalendar>(db, query, params)
}

function calendarExportTokenQuery(product_id: string, organization: string, replace: boolean, params: string[]): BatchQuery {
  return { query: `UPDATE product_stay_configs SET calendar_export_token = ${replace ? '?' : 'COALESCE(calendar_export_token, ?)'}
    WHERE organization_id = ${organization} AND product_id = ? AND EXISTS (
      SELECT 1 FROM products p WHERE p.organization_id = product_stay_configs.organization_id
        AND p.id = product_stay_configs.product_id AND p.removed_at IS NULL)
    ${replace ? '' : 'AND calendar_export_token IS NULL'} RETURNING calendar_export_token`, params: [crypto.randomUUID(), ...params, product_id] }
}

export function prepareConnectedCalendars(product_id: string) {
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'], products: ['update'] }))
  const organization = `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END`
  return {
    queries: [calendarExportTokenQuery(product_id, organization, false, []), connectedCalendarsQuery(product_id, organization),
      { query: `SELECT l.timezone, h.calendar_export_token FROM product_stay_configs h ${homeJoin} WHERE h.organization_id = ${organization} AND h.product_id = ?`, params: [product_id] }],
    read(rows: { results: unknown[] }[]) {
      const home = rows[2]?.results[0] as { timezone: string; calendar_export_token: string } | undefined
      if (!home?.calendar_export_token) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
      return { ...home, calendars: connectedCalendarsFromRows(rows[1]!.results) }
    },
  }
}

export async function stayCalendarExportAddress(db: DbClient, env: DashboardNotificationLinkEnv, access: StayAccess, product_id: string, replace = false) {
  assertCalendarManager(access, product_id)
  if (!replace) {
    const home = await calendarHome(db, access, product_id)
    if (home.calendar_export_token) return calendarExportUrl(env, home.calendar_export_token)
  }
  const { query, params } = calendarExportTokenQuery(product_id, '?', replace, [access.organizationId])
  const row = await queryFirst<{ calendar_export_token: string }>(db, query, params)
  const token = row?.calendar_export_token ?? (await calendarHome(db, access, product_id)).calendar_export_token
  if (!token) throw new HTTPError({ statusCode: 409, message: 'The calendar address changed. Open calendar settings and try again.' })
  return calendarExportUrl(env, token)
}

export async function exportStayCalendar(db: DbClient, calendar_export_token: string): Promise<string> {
  if (!/^[a-f0-9-]{36}$/.test(calendar_export_token)) throw new HTTPError({ statusCode: 404, message: 'Calendar not found.' })
  const rows = await queryAll<{ date: string | null; reserved: number }>(db, `WITH home AS MATERIALIZED (
      SELECT h.organization_id, h.product_id, h.unit_id FROM product_stay_configs h
      JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id AND p.removed_at IS NULL
      WHERE h.calendar_export_token = ?
    ), nights AS (
      SELECT n.date, 1 AS reserved FROM home h JOIN occupied_stay_nights n ON n.organization_id = h.organization_id AND n.product_id = h.product_id
      UNION ALL
      SELECT n.date, 0 FROM home h
      JOIN product_stay_configs source ON source.organization_id = h.organization_id AND (source.product_id = h.product_id OR source.unit_id = h.unit_id)
      JOIN products p ON p.organization_id = source.organization_id AND p.id = source.product_id AND p.removed_at IS NULL
      JOIN product_nights n ON n.organization_id = source.organization_id AND n.product_id = source.product_id
      WHERE ${stayNightClosedSql('n')} OR (source.product_id = h.product_id AND n.closed = 1)
    )
    SELECT nights.date, MAX(nights.reserved) AS reserved FROM home LEFT JOIN nights ON true GROUP BY nights.date ORDER BY nights.date`, [calendar_export_token])
  if (!rows.length) throw new HTTPError({ statusCode: 404, message: 'Calendar not found.' })
  const runs: { start: string; end: string; reserved: number }[] = []
  for (const { date, reserved } of rows) {
    if (!date) continue
    const next = addLocalDays(date, 1)
    const last = runs.at(-1)
    if (last?.end === date && last.reserved === reserved) last.end = next
    else runs.push({ start: date, end: next, reserved })
  }
  const compact = (date: string) => date.replaceAll('-', '')
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '')
  const namespace = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(calendar_export_token))).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Blawby//Stay Calendar//EN', 'CALSCALE:GREGORIAN',
    ...runs.flatMap(({ start, end, reserved }) => [
      'BEGIN:VEVENT', `UID:${namespace}-${compact(start)}@blawby.com`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(start)}`, `DTEND;VALUE=DATE:${compact(end)}`,
      `SUMMARY:${reserved ? 'Reserved' : 'Airbnb (Not available)'}`, 'END:VEVENT',
    ]), 'END:VCALENDAR', ''].join('\r\n')
}

class CalendarReadError extends Error {}

function calendarUrl(value: string, base?: URL) {
  const url = URL.parse(value, base)
  if (!url || url.protocol !== 'https:' || url.username || url.password || !url.pathname.toLowerCase().endsWith('.ics')) {
    throw new CalendarReadError('Enter an HTTPS calendar link ending in .ics.')
  }
  if (url.pathname.replace(/%[\da-f]{2}/gi, escape => String.fromCharCode(parseInt(escape.slice(1), 16))).toLowerCase().includes(EXPORT_PATH)) {
    throw new CalendarReadError('Use the calendar link from the other website.')
  }
  url.hash = ''
  return url
}

async function fetchCalendar(url: URL, today: string, timezone: string) {
  let current = url
  for (let redirects = 0; redirects < 6; redirects++) {
    try {
      const response = await fetch(current, { redirect: 'manual', headers: { accept: 'text/calendar' } })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        if (!location) throw new CalendarReadError('The other website did not return a calendar.')
        current = calendarUrl(location, current)
        continue
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new CalendarReadError('The calendar could not be read from the other website.')
      }
      const bytes = await readBoundedStream(response.body, 2_000_000)
      if (!bytes) throw new CalendarReadError('The other website’s calendar is too large.')
      try {
        return busyCalendarNights(new TextDecoder('utf-8', { fatal: true }).decode(bytes), today, timezone)
      } catch {
        throw new CalendarReadError('The link did not return a calendar with readable dates.')
      }
    } catch (error) {
      if (error instanceof CalendarReadError) throw error
      throw new CalendarReadError('The calendar could not be read from the other website.')
    }
  }
  throw new CalendarReadError('The calendar link redirects too many times.')
}

function importedBlocks(dates: string[]) {
  return dates.map(date => ({ date, available: false, closed_for_reservation: false, price_minor: null,
    min_stay_arrival: null, max_stay: null, closed_to_arrival: false, closed_to_departure: false }))
}

export async function addConnectedCalendar(db: DbClient, env: CalendarEnv, access: StayAccess, product_id: string, input: { name: unknown; url: unknown }) {
  const home = await calendarHome(db, access, product_id)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 100) throw new HTTPError({ statusCode: 422, message: 'Enter a calendar name of 100 characters or fewer.' })
  const today = localDateAt(new Date(), home.timezone)
  let url: URL
  let dates: string[]
  try {
    url = calendarUrl(typeof input.url === 'string' ? input.url.trim() : '')
    dates = await fetchCalendar(url, today, home.timezone)
  } catch (error) {
    if (error instanceof CalendarReadError) throw new HTTPError({ statusCode: 422, message: error.message, data: { field: 'url' } })
    throw error
  }
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  try {
    await importStayNights(db, env, access, product_id, importedBlocks(dates), {
      id, from: today, now, mode: 'add', location_id: home.location_id,
      connectionWrite: { query: `INSERT INTO stay_connected_calendars (id, organization_id, product_id, name, url, last_read_at)
        VALUES (?, ?, ?, ?, ?, ?)`, params: [id, access.organizationId, product_id, name, url.href, now] },
    })
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: stay_connected_calendars.organization_id')) {
      throw new HTTPError({ statusCode: 409, message: 'This calendar is already connected to this home.' })
    }
    throw error
  }
  return { id, name, last_read_at: now, nights_found: dates.length }
}

export async function removeConnectedCalendar(db: DbClient, env: CalendarEnv, access: StayAccess, product_id: string, id: string) {
  const home = await calendarHome(db, access, product_id)
  const params = [access.organizationId, product_id, id]
  const connection = await queryFirst(db, `SELECT id FROM stay_connected_calendars WHERE ${scopedFeed}`, params)
  if (!connection) throw new HTTPError({ statusCode: 404, message: 'Connected calendar not found.' })
  const now = new Date()
  await importStayNights(db, env, access, product_id, [], {
    id, from: localDateAt(now, home.timezone), now: now.toISOString(), mode: 'remove', location_id: home.location_id,
    connectionWrite: { query: `DELETE FROM stay_connected_calendars WHERE ${scopedFeed}`, params },
  })
  return { id, removed: true as const }
}

export async function refreshConnectedCalendars(db: DbClient, env: CalendarEnv) {
  const feeds = await queryAll<ConnectedCalendar & CalendarHome>(db, `SELECT ${calendarColumns}, h.location_id, l.timezone
    FROM stay_connected_calendars c
    JOIN product_stay_configs h ON h.organization_id = c.organization_id AND h.product_id = c.product_id
    ${homeJoin} ORDER BY c.id`)
  // Fetch a bounded number together. Each result commits or records its failure independently.
  const failures: unknown[] = []
  for (let offset = 0; offset < feeds.length; offset += 8) {
    const outcomes = await Promise.allSettled(feeds.slice(offset, offset + 8).map(async feed => {
      const today = localDateAt(new Date(), feed.timezone)
      const params = [feed.organization_id, feed.product_id, feed.id, feed.last_read_at]
      let dates: string[]
      try {
        dates = await fetchCalendar(calendarUrl(feed.url), today, feed.timezone)
      } catch (error) {
        if (!(error instanceof CalendarReadError)) throw error
        await execute(db, `UPDATE stay_connected_calendars SET last_failure = ? WHERE ${scopedFeed} AND last_read_at IS ?`, [error.message, ...params])
        return
      }
      const now = new Date().toISOString()
      await importStayNights(db, env, { organizationId: feed.organization_id, actorId: 'system:connected-calendars', manage: true }, feed.product_id, importedBlocks(dates), {
        id: feed.id, from: today, now, mode: 'refresh', location_id: feed.location_id, last_read_at: feed.last_read_at,
        connectionWrite: { query: `UPDATE stay_connected_calendars SET last_read_at = ?, last_failure = NULL WHERE ${scopedFeed} AND last_read_at IS ?`, params: [now, ...params] },
      })
    }))
    for (const outcome of outcomes) if (outcome.status === 'rejected') failures.push(outcome.reason)
  }
  if (failures.length) throw new AggregateError(failures, 'Connected calendar refresh could not be saved')
}
