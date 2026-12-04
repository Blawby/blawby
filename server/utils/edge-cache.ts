
import { HTTPError, type H3Event } from 'nitro'
import { queryFirst, type DbClient } from '~/server/db'
import { oncePerRequest } from '~/server/utils/request-scope'
import { getEventContext, type HTTPEvent } from 'nitro/h3'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { hostnameOf, isNonProductionHost } from '~/server/utils/tenant-hosts'
import { isNonIndexableHost } from '~/server/utils/seo-policy'
import { PREVIEW_COOKIE_NAME } from '~/server/utils/preview-token'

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

/**
 * Cached HTML references the `/_nuxt/` asset hashes of the build that rendered
 * it. Those files are replaced wholesale by the next deploy, so HTML from the
 * previous build names scripts the Assets binding no longer has — the browser
 * gets a page whose every module 400s and never hydrates.
 *
 * The build id is therefore part of the key, not a property of the value: a new
 * deploy simply misses, and no HTML can outlive the assets it points at.
 * Private non-production hosts use the same policy as public-html-cache: no
 * shared HTML entry may be read or written for them.
 */
export async function buildHtmlCacheKey(event: H3Event | HTTPEvent, organizationId: unknown = getEventContext(event).organizationId): Promise<string | null> {

  const request = event.req
  const cfRequest = request
  const host = cfRequest?.headers.get('host')
    ?? cfRequest?.headers.get('x-forwarded-host')
    ?? request.headers.get('host')
    ?? request.headers.get('x-forwarded-host')
  if (!host) return null
  const hostname = hostnameOf(host)
  if (isNonProductionHost(hostname) || isNonIndexableHost(hostname)) return null
  const buildId = useRuntimeConfig().app?.buildId
  if (!buildId) return null
  const path = 'path' in event ? event.path : new URL(request.url).pathname
  if (typeof organizationId !== 'string' || !organizationId) return null
  const db = (request.runtime?.cloudflare?.env as { DB?: DbClient } | undefined)?.DB
  if (!db) throw new Error('DB is not bound; the public cache revision cannot be read')
  const revision = await publicCacheRevision(event, db, organizationId)
  return `html:${host}:${buildId}:${encodeURIComponent(revision ?? '')}:${path}`
}

// Account pages render in the visitor's own language, which the cache key does not carry.
const HTML_CACHE_SKIP_PREFIXES = ['/api/', '/dashboard', '/auth/', '/signup', '/login', '/reset-password', '/forgot-password', '/unsubscribe',
  '/messages/invite', '/oauth/', '/app/return/', '/accept-invitation/', '/_nuxt/', '/assets/', '/_ipx/']

/**
 * The cached HTML this request is served, read once per request. Tenant
 * resolution asks first, so a hit reads no page statements; the edge-cache
 * middleware then serves it.
 *
 * Never cached: non-GET requests, auth-gated paths, a signed-in visitor's
 * request, an owner's preview, and paths with query strings.
 */
export function cachedHtml(event: H3Event | HTTPEvent, organizationId: string): Promise<string | null> {
  return oncePerRequest(event, `cached-html:${organizationId}`, async () => {
    if (event.req.method !== 'GET') return null
    const url = new URL(event.req.url)
    if (HTML_CACHE_SKIP_PREFIXES.some(prefix => url.pathname.startsWith(prefix)) || url.search) return null
    const cookies = event.req.headers.get('cookie') ?? ''
    if (cookies.includes('better-auth.session_token') || cookies.includes(`${PREVIEW_COOKIE_NAME}=`)) return null
    const key = await buildHtmlCacheKey(event, organizationId)
    if (!key) return null
    const kv = (event.req.runtime?.cloudflare?.env as { ORGANIZATION_CACHE?: KVNamespace } | undefined)?.ORGANIZATION_CACHE
    if (!kv) return null
    return kv.get(key, 'text')
  })
}

/**
 * Purge all KV-cached HTML entries for the given site hostnames.
 * Called after any mutating MCP tool call so the next browser load gets
 * fresh SSR HTML with the correct /_nuxt/ asset hashes.
 *
 * KV keys are structured as: html:<host>:<build id>:<revision>:<pathname>
 * We list by prefix html:<host>: and delete all matches, so a purge clears the
 * host's entries for every build id.
 */
export async function purgeOrganizationKvCache(
  kv: KVNamespace,
  hostnames: string[],
): Promise<void> {
  const deletions: Promise<void>[] = []
  for (const hostname of hostnames) {
    const prefix = `html:${hostname}:`
    let cursor: string | undefined
    do {
      const list: KVNamespaceListResult<unknown, string> = await kv.list({ prefix, cursor, limit: 100 })
      for (const key of list.keys) {
        deletions.push(kv.delete(key.name))
      }
      cursor = list.list_complete ? undefined : list.cursor
    } while (cursor)
  }
  await Promise.all(deletions)
}
