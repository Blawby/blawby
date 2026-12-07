import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publishBusinessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { publishEvent, type EventsEnv } from '~/server/events'
import { advanceOrganizationSocialCardRefresh, SOCIAL_CARD_REFRESH_LEASE_SECONDS, SOCIAL_CARD_REFRESH_PREFIX, type SocialCardEnv } from '~/server/utils/social-card'

// Shell and payment methods share the tenant prefix and publishing invalidation.
export const PUBLIC_RESOURCE_CACHE_TTL_SECONDS = 300

export const CACHE_INVALIDATION_TERMINAL_RETENTION_DAYS = 7

/**
 * "This site changed." One row per write, in the write's own batch. The newest
 * row's id is the site's cache revision: the public shell and HTML cache keys
 * carry it and every request reads it from D1, so a cached page misses as soon
 * as the batch commits. Nothing is left to purge; entries expire on their TTL
 * and the row on the retention sweep.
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

export type OrganizationChangeDrainEnv = SocialCardEnv & EventsEnv

/**
 * Finish a site's pending change rows and advance its social-card refresh. On
 * redelivery include the failed row that woke the consumer.
 */
export async function drainPublicResourceCacheInvalidations(
  db: DbClient,
  env: OrganizationChangeDrainEnv,
  options: { organizationId: string; invalidationId: string | null; now?: Date },
): Promise<number> {
  const now = options.now ?? new Date()
  const nowIso = now.toISOString()
  const { organizationId, invalidationId } = options
  const socialCardReason = `${SOCIAL_CARD_REFRESH_PREFIX}%`
  const eligible = "organization_id = ? AND reason NOT LIKE ? AND (status = 'pending' OR (status = 'failed' AND (? IS NULL OR id = ?)))"
  const scope = [organizationId, socialCardReason, invalidationId, invalidationId]
  const work = await queryFirst<{ latest: number | null; social_card_id: string | null }>(db, `
    SELECT (SELECT MAX(rowid) FROM public_resource_cache_invalidations WHERE ${eligible}) AS latest,
           (SELECT id FROM public_resource_cache_invalidations WHERE organization_id = ? AND reason LIKE ?
             AND (? IS NULL OR id = ?) AND status IN ('pending', 'processing')
             ORDER BY rowid DESC LIMIT 1) AS social_card_id
  `, [...scope, organizationId, socialCardReason, invalidationId, invalidationId])
  let processed = 0
  if (work?.latest != null) {
    const finish = (status: 'processed' | 'failed', error: string | null): BatchQuery => ({
      query: `UPDATE public_resource_cache_invalidations SET status = ?, processed_at = ?, last_error = ?
         WHERE ${eligible} AND rowid <= ?`,
      params: [status, nowIso, error, ...scope, work.latest],
    })
    const [finalized] = await executeBatch(db, [finish('processed', null)], { operation: 'Finish public site changes' })
    processed = Number(finalized?.meta.changes ?? 0)
  }
  if (work?.social_card_id) {
    const id = work.social_card_id
    const { refresh, next_cursor } = await advanceOrganizationSocialCardRefresh({ db, env, organizationId, id })
    if (refresh?.id === id && refresh.status === 'failed' && refresh.error) throw new Error(refresh.error)
    if (refresh?.id === id && refresh.status === 'pending' && next_cursor === null) {
      // A redelivery can find a render still claimed. Recheck after its lease can expire.
      await publishEvent(env, { type: 'site.cache_changed', organization_id: organizationId, invalidation_id: id }, { delaySeconds: SOCIAL_CARD_REFRESH_LEASE_SECONDS + 1 })
    }
  }
  return processed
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
