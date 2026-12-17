import { HTTPError } from 'nitro'
import { execute, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { importStayNights, requireManager, type StayAccess } from '~/server/domain/stays'
import type { GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { platformOrigin, type DashboardNotificationLinkEnv } from '~/server/utils/dashboard-notification-links'
import { readBoundedStream } from '~/server/utils/media-mime'
import { addLocalDays, localDateAt } from '~/utils/timezone'
import { platformText } from '~/shared/platform-locales'
import { busyCalendarNights, CalendarReadError, type CalendarReadFailure } from './stay-ical'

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
  last_failure: CalendarReadFailure | null
}

const calendarColumns = 'c.id, c.organization_id, c.product_id, c.name, c.url, c.last_read_at, c.last_failure'
const homeJoin = `JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id AND p.removed_at IS NULL
  JOIN business_locations l ON l.organization_id = h.organization_id AND l.id = h.location_id`
const scopedFeed = 'organization_id = ? AND product_id = ? AND id = ?'

function assertCalendarManager(access: StayAccess, product_id: string) {
  requireManager(access)
  if (access.listingId && product_id !== access.listingId) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
}

export function calendarExportUrl(env: DashboardNotificationLinkEnv, calendar_export_token: string | null) {
  if (!calendar_export_token) throw new HTTPError({ statusCode: 500, message: 'This home’s calendar address is missing.' })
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

export function prepareConnectedCalendars(product_id: string) {
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'], products: ['update'] }))
  const organization = `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END`
  return {
    queries: [connectedCalendarsQuery(product_id, organization),
      { query: `SELECT l.timezone, h.calendar_export_token FROM product_stay_configs h ${homeJoin} WHERE h.organization_id = ${organization} AND h.product_id = ?`, params: [product_id] }],
    read(rows: { results: unknown[] }[]) {
      const home = rows[1]?.results[0] as { timezone: string; calendar_export_token: string | null } | undefined
      if (!home) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
      return { ...home, calendars: connectedCalendarsFromRows(rows[0]!.results) }
    },
  }
}

export async function stayCalendarExportAddress(db: DbClient, env: DashboardNotificationLinkEnv, access: StayAccess, product_id: string) {
  const home = await calendarHome(db, access, product_id)
  return calendarExportUrl(env, home.calendar_export_token)
}

export async function replaceStayCalendarExportAddress(db: DbClient, env: DashboardNotificationLinkEnv, access: StayAccess, product_id: string) {
  assertCalendarManager(access, product_id)
  const row = await queryFirst<{ calendar_export_token: string }>(db,
    `UPDATE product_stay_configs SET calendar_export_token = lower(hex(randomblob(16)))
      WHERE organization_id = ? AND product_id = ? AND EXISTS (
        SELECT 1 FROM products p WHERE p.organization_id = product_stay_configs.organization_id
          AND p.id = product_stay_configs.product_id AND p.removed_at IS NULL)
      RETURNING calendar_export_token`, [access.organizationId, product_id])
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
  return calendarExportUrl(env, row.calendar_export_token)
}

export async function exportStayCalendar(db: DbClient, calendar_export_token: string): Promise<string> {
  if (!/^[a-f0-9]{32}$/.test(calendar_export_token)) throw new HTTPError({ statusCode: 404, message: 'Calendar not found.' })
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
      WHERE n.closed = 1 AND n.source = 'host'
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

function calendarUrl(value: string, base?: URL) {
  const url = URL.parse(value, base)
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new CalendarReadError('calendar_feed_https')
  }
  if (url.pathname.replace(/%[\da-f]{2}/gi, escape => String.fromCharCode(parseInt(escape.slice(1), 16))).toLowerCase().includes(EXPORT_PATH)) {
    throw new CalendarReadError('calendar_feed_use_external')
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
        if (!location) throw new CalendarReadError('calendar_feed_unreadable')
        current = calendarUrl(location, current)
        continue
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new CalendarReadError('calendar_feed_load_failed')
      }
      if (!response.body) throw new CalendarReadError('calendar_feed_unreadable')
      const bytes = await readBoundedStream(response.body, 2_000_000, { allowEmpty: true })
      if (!bytes) throw new CalendarReadError('calendar_feed_too_large')
      try {
        return busyCalendarNights(new TextDecoder('utf-8', { fatal: true }).decode(bytes), today, timezone)
      } catch (error) {
        if (error instanceof CalendarReadError) throw error
        throw new CalendarReadError('calendar_feed_unreadable')
      }
    } catch (error) {
      if (error instanceof CalendarReadError) throw error
      throw new CalendarReadError('calendar_feed_load_failed')
    }
  }
  throw new CalendarReadError('calendar_feed_redirects')
}

function importedBlocks(dates: string[]) {
  return dates.map(date => ({ date, available: false, closed_for_reservation: false, price_minor: null,
    min_stay_arrival: null, max_stay: null, closed_to_arrival: false, closed_to_departure: false }))
}

export async function addConnectedCalendar(db: DbClient, env: CalendarEnv, access: StayAccess, product_id: string, input: { name: unknown; url: unknown }, locale: string) {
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
    if (error instanceof CalendarReadError) throw new HTTPError({ statusCode: 422, message: platformText(locale, `cms.${error.key}`), data: { code: error.key, field: 'url' } })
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
        await execute(db, `UPDATE stay_connected_calendars SET last_failure = ? WHERE ${scopedFeed} AND last_read_at IS ?`, [error.key, ...params])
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
