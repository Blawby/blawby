import { HTTPError, type H3Event } from 'nitro'
import { queryFirst, type DbClient } from '~/server/db'
import { oncePerRequest } from '~/server/utils/request-scope'
import { recordRequestPhase } from '~/server/utils/request-metrics'
import type { HTTPEvent } from 'nitro/h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { hostnameOf, isNonProductionHost } from '~/server/utils/tenant-hosts'
import { isNonIndexableHost, isUnsharedHtmlPath } from '~/server/utils/seo-policy'
import { PREVIEW_COOKIE_NAME, PREVIEW_TOKEN_QUERY } from '~/server/utils/preview-token'
import { isDemoOrganization } from '~/shared/demo'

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

export function isPreviewRequest(url: URL, cookies: string): boolean {
  return url.searchParams.has(PREVIEW_TOKEN_QUERY) || cookies.includes(`${PREVIEW_COOKIE_NAME}=`)
}

export function hasAuthSessionCookie(cookies: string): boolean {
  return cookies.includes('better-auth.session_token')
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
      || isDemoOrganization({ subdomain }) || req.url.includes('?') || isUnsharedHtmlPath(url.pathname)) return null
    const cookies = req.headers.get('cookie') ?? ''
    if (hasAuthSessionCookie(cookies) || isPreviewRequest(url, cookies)) return null

    // The active Worker build owns the assets named by the document. The committed
    // tenant revision makes old documents unreachable as soon as a site edit commits.
    const buildId = useRuntimeConfig().app?.buildId
    if (!buildId) throw new Error('The public HTML cache requires a Nuxt build ID')
    if (!env.DB) throw new Error('DB is not bound; the public cache revision cannot be read')
    const revision = await publicCacheRevision(event, env.DB, organizationId)
    // Cache rules can ignore query strings, so the generation lives in the path.
    const generation = encodeURIComponent(JSON.stringify([buildId, organizationId, revision]))
    url.pathname = `/.blawby-cache/${generation}${url.pathname}`
    return { cache: await caches.open(HTML_CACHE_NAME), key: url.href }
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
  if (!entry) return

  const headers = new Headers({ 'cache-control': `public, max-age=${HTML_CACHE_TTL_SECONDS}` })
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
