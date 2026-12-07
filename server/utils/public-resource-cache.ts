import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { publishBusinessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'

// Shell and payment methods share the tenant prefix and publishing invalidation.
export const PUBLIC_RESOURCE_CACHE_TTL_SECONDS = 300

export const CACHE_INVALIDATION_TERMINAL_RETENTION_DAYS = 7

/**
 * "This site changed." One row per write, in the write's own batch. The newest
 * row's id is the site's cache revision: the public shell and HTML cache keys
 * carry it and every request reads it from D1, so a cached page misses as soon
 * as the batch commits. Nothing is left to purge or drain: entries expire on
 * their TTL, and a superseded row on the retention sweep. A social-card refresh
 * keeps its cursor in its own row (`social-card.ts`).
 */
export function publicResourceCacheInvalidationQuery(
  organizationId: string,
  reason: string,
  guard: BatchQuery = { query: '1', params: [] },
): BatchQuery {
  const now = new Date().toISOString()
  return {
    query: `INSERT INTO public_resource_cache_invalidations
      (id, organization_id, reason, status, created_at, processed_at)
      SELECT ?, ?, ?, 'processed', ?, ? WHERE (${guard.query})`,
    params: [crypto.randomUUID(), organizationId, reason, now, now, ...guard.params!],
  }
}

// encodeURIComponent doesn't escape "~", so we replace it explicitly to avoid
// delimiter collisions (mirrors composables/usePublicPageRequest.ts).
const encodeKeyField = (value: string | null | undefined): string =>
  encodeURIComponent(value ?? '').replace(/~/g, '%7E')

export function buildPublicShellCacheKey(organizationId: string, locale: string | undefined, revision: string | null): string {
  return ['public', encodeKeyField(organizationId), 'v28', encodeKeyField(revision), 'shell', encodeKeyField(locale)].join('~')
}

export async function getPublicResourceCache(kv: KVNamespace, key: string): Promise<string | null> {
  return await kv.get(key, 'text')
}

export async function putPublicResourceCache(
  kv: KVNamespace,
  key: string,
  body: string,
  ttlSeconds: number = PUBLIC_RESOURCE_CACHE_TTL_SECONDS,
): Promise<void> {
  await kv.put(key, body, { expirationTtl: ttlSeconds })
}

/** Record a site change outside a write's own batch: the new revision is what the public caches key on. */
export async function purgePublicResourceCacheNow(
  env: GuestInboxPublicationEnv & { DB?: DbClient },
  organizationId: string,
): Promise<void> {
  if (!env.DB) throw new Error('DB is not bound; the site change cannot be recorded')
  await executeBatch(env.DB, [publicResourceCacheInvalidationQuery(organizationId, 'write-through-purge')])
  await publishBusinessInvalidation(env, organizationId)
}
