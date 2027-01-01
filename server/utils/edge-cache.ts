import { createHash } from 'node:crypto'
import { HTTPError, type H3Event } from 'nitro'
import { queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { oncePerRequest } from '~/server/utils/request-scope'
import { recordRequestPhase } from '~/server/utils/request-metrics'
import { getEventContext, type HTTPEvent } from 'nitro/h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { getSessionCookie } from 'better-auth/cookies'
import { hostnameOf, isNonProductionHost } from '~/server/utils/tenant-hosts'
import { isNonIndexableHost, isUnsharedHtmlPath } from '~/server/utils/seo-policy'
import { PREVIEW_COOKIE_NAME, PREVIEW_TOKEN_QUERY } from '~/server/utils/preview-token'
import { isDemoOrganization } from '~/shared/demo'
import { BOOKING_HORIZON_DAYS } from '~/shared/bookings'
import { addLocalDays } from '~/shared/calendar-date'
import { ATTRIBUTION_KEYS } from '~/utils/analytics-attribution'
import { localDateAt, localDateTimeToInstant } from '~/utils/timezone'

export const PUBLIC_CACHE_REVISION_SQL = '(SELECT id FROM public_resource_cache_invalidations WHERE rowid = (SELECT MAX(rowid) FROM public_resource_cache_invalidations WHERE organization_id = o.id))'

/** The committed change ledger owns cache generations; keep the first read for this request's writes too. */
export function publicCacheRevision(event: H3Event | HTTPEvent, db: DbClient, organizationId: string, committedRevision?: string | null): Promise<string | null> {
  return oncePerRequest(event, `public-cache-revision:${organizationId}`, async () => {
    if (committedRevision !== undefined) return committedRevision
    const row = await queryFirst<{ revision: string | null }>(db, `
      SELECT ${PUBLIC_CACHE_REVISION_SQL} AS revision
        FROM organization o WHERE o.id = ?
    `, [organizationId])
    if (!row) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
    return row.revision
  })
}

const HTML_CACHE_NAME = 'public-html'
const HTML_CACHE_TTL_SECONDS = 60
const DAY_MS = 86_400_000
/** What an ad or a shared link adds to an address. No page reads them, so its answer is the address's own. */
const LINK_PARAMETERS = new Set<string>([...ATTRIBUTION_KEYS, 'gad_source', 'gad_campaignid'])

/**
 * The instants at which a site's pages change with no write: a price or session begins or ends, a
 * session comes within the booking horizon, the business's plan
 * lapses, and a new day at a location, whose footer names today's hours and whose dated hours are read by UTC day.
 * A home's prices are by night, so a site with homes has no such instant to name.
 */
export function publicHtmlEdgesQuery(organizationId: string, now: Date): BatchQuery {
  const at = now.toISOString()
  return { query: `WITH site AS (SELECT EXISTS (SELECT 1 FROM products WHERE organization_id = ? AND kind = 'stay') AS homes)
    SELECT homes, CASE WHEN homes THEN '[]' ELSE (SELECT json_group_array(at) FROM (
        SELECT MIN(CASE WHEN valid_from_at > ? THEN valid_from_at WHEN valid_until_at > ? THEN valid_until_at END) AS at
          FROM prices WHERE organization_id = ? AND active = 1
        UNION ALL SELECT strftime('%Y-%m-%dT%H:%M:%fZ', (SELECT MIN(s.starts_at) FROM product_sessions s WHERE s.product_id = c.product_id AND s.status = 'scheduled'
            AND s.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('+%d minutes', COALESCE(c.advance_notice_minutes, 0)))), printf('-%d minutes', COALESCE(c.advance_notice_minutes, 0)))
          FROM product_booking_configs c WHERE c.organization_id = ?
        UNION ALL SELECT strftime('%Y-%m-%dT%H:%M:%fZ', (SELECT MIN(s.starts_at) FROM product_sessions s WHERE s.product_id = c.product_id AND s.status = 'scheduled'
            AND s.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+${BOOKING_HORIZON_DAYS} days')), '-${BOOKING_HORIZON_DAYS} days')
          FROM product_booking_configs c WHERE c.organization_id = ?
        UNION ALL SELECT strftime('%Y-%m-%dT%H:%M:%fZ', periodEnd, 'unixepoch') FROM subscription WHERE referenceId = ? AND periodEnd > unixepoch(?)
      ) WHERE at IS NOT NULL) END AS instants,
      (SELECT json_group_array(zone) FROM (
        SELECT timezone AS zone FROM business_locations WHERE organization_id = ? AND status = 'active' AND timezone IS NOT NULL AND (opening_hours IS NOT NULL OR special_hours IS NOT NULL)
        UNION SELECT 'UTC' FROM business_locations WHERE organization_id = ? AND status = 'active' AND special_hours IS NOT NULL)) AS timezones
    FROM site`,
    params: [organizationId, at, at, organizationId, at, organizationId, at, organizationId, organizationId, at, organizationId, organizationId] }
}

/** Keeps a page for up to a day when its every fact is in its cache key, in the committed site changes, or ends at a named instant. */
export async function keepSteadyHtml(event: H3Event, db: DbClient, organizationId: string, now: Date) {
  const { query, params } = publicHtmlEdgesQuery(organizationId, now)
  const row = (await queryFirst<{ homes: number; instants: string; timezones: string }>(db, query, params))!
  if (row.homes) return
  const midnight = (timezone: string) => localDateTimeToInstant(addLocalDays(localDateAt(now, timezone), 1), '00:00', timezone, 'compatible').getTime()
  event.context.publicHtmlSteady = true
  event.context.publicHtmlUntil = Math.min(now.getTime() + DAY_MS, Date.UTC(now.getUTCFullYear() + 1, 0, 1),
    ...(JSON.parse(row.instants) as string[]).map(Date.parse), ...(JSON.parse(row.timezones) as string[]).map(midnight))
}

export function isPreviewRequest(url: URL, cookies: string): boolean {
  return url.searchParams.has(PREVIEW_TOKEN_QUERY) || cookies.includes(`${PREVIEW_COOKIE_NAME}=`)
}

function htmlCacheEntry(event: H3Event | HTTPEvent, organizationId: string, subdomain: string | undefined) {
  return oncePerRequest(event, `html-cache-entry:${organizationId}`, async () => {
    const { req } = event
    if (req.method !== 'GET' || req.headers.has('authorization') || req.headers.has('range')) return null
    const env = req.runtime?.cloudflare?.env as { DB?: DbClient } | undefined
    if (!env) return null
    const url = new URL(req.url)
    const host = req.headers.get('host')
    const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    const forwardedProtocol = req.headers.get('x-forwarded-proto')
    if (host !== url.host || (forwardedHost && forwardedHost !== host)
      || (forwardedProtocol && `${forwardedProtocol}:` !== url.protocol)
      || isNonProductionHost(host) || isNonIndexableHost(hostnameOf(host))
      || isDemoOrganization({ subdomain }) || [...url.searchParams.keys()].some(name => !LINK_PARAMETERS.has(name)) || isUnsharedHtmlPath(url.pathname)) return null
    const cookies = req.headers.get('cookie') ?? ''
    const tenantRow = getEventContext(event).publicTenantRow
    if (getSessionCookie(req.headers) || isPreviewRequest(url, cookies) || !tenantRow) return null

    // The active Worker build owns the assets named by the document. The committed
    // tenant revision makes old documents unreachable as soon as a site edit commits. The tenant's
    // own row covers what Stripe, Meta and domain checks change without one.
    const buildId = useRuntimeConfig().app?.buildId
    if (!buildId) throw new Error('The public HTML cache requires a Nuxt build ID')
    if (!env.DB) throw new Error('DB is not bound; the public cache revision cannot be read')
    const revision = await publicCacheRevision(event, env.DB, organizationId)
    // Cache rules can ignore query strings, so the generation lives in the path.
    const facts = createHash('sha256').update(JSON.stringify(tenantRow)).digest('hex')
    const generation = encodeURIComponent(JSON.stringify([buildId, organizationId, revision, facts]))
    url.pathname = `/.blawby-cache/${generation}${url.pathname}`
    // A page drawn for a tagged link may carry its tags, so it is answered from the cache and never kept.
    const keep = !req.url.includes('?')
    url.search = ''
    return { cache: await caches.open(HTML_CACHE_NAME), key: url.href, keep }
  })
}

export async function readCachedHtml(event: H3Event, organizationId: string, subdomain: string) {
  const entry = await htmlCacheEntry(event, organizationId, subdomain)
  if (!entry) return
  const startedAt = performance.now()
  const hit = await entry.cache.match(entry.key)
  recordRequestPhase(event, 'html_cache', startedAt)
  return hit
}

export async function cachePublicHtml(event: HTTPEvent, organizationId: string, subdomain: string | undefined, response: Response) {
  // Cache only an invariant, unencoded representation. Cloudflare also refuses Set-Cookie.
  if (response.headers.has('set-cookie') || response.headers.has('vary') || response.headers.has('content-encoding')) return
  const entry = await htmlCacheEntry(event, organizationId, subdomain)
  if (!entry?.keep) return

  const { publicHtmlSteady: steady, publicHtmlUntil: until } = getEventContext(event) as { publicHtmlSteady?: boolean; publicHtmlUntil?: number }
  const seconds = steady ? Math.floor((until! - Date.now()) / 1000) : HTML_CACHE_TTL_SECONDS
  if (seconds <= 0) return
  const headers = new Headers({ 'cache-control': `public, max-age=${seconds}` })
  for (const name of ['content-type', 'content-language', 'content-security-policy', 'content-security-policy-report-only',
    'cross-origin-embedder-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy',
    'origin-agent-cluster', 'permissions-policy', 'referrer-policy', 'x-content-type-options', 'x-frame-options', 'x-robots-tag']) {
    const value = response.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  if (['content-security-policy', 'content-security-policy-report-only'].some(name => /'nonce-/i.test(headers.get(name) ?? ''))) return
  const body = await response.clone().arrayBuffer()
  if (/csrf|nonce=|random\/nonce/i.test(new TextDecoder().decode(body))) return
  await entry.cache.put(entry.key, new Response(body, { headers }))
}
