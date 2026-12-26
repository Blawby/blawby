import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { publishBusinessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { publishEvent, type EventsEnv } from '~/server/events'
import { advanceOrganizationSocialCardRefresh, SOCIAL_CARD_REFRESH_LEASE_SECONDS, SOCIAL_CARD_REFRESH_PREFIX, type SocialCardEnv } from '~/server/utils/social-card'

export const PUBLIC_RESOURCE_CACHE_TTL_SECONDS = 300

export const CACHE_INVALIDATION_TERMINAL_RETENTION_DAYS = 7

/**
 * "This site changed." One row per write, in the write's own batch, so the
 * record is atomic with the change. Public cache keys use the newest committed
 * revision; superseded KV entries expire on their original TTL.
 */
export function publicResourceCacheInvalidationQuery(
  organizationId: string,
  reason: string,
  guard: BatchQuery = { query: '1', params: [] },
): BatchQuery {
  const id = crypto.randomUUID()
  return {
    query: `INSERT INTO public_resource_cache_invalidations
      (id, organization_id, reason, status, created_at)
      SELECT ?, ?, ?, 'pending', ? WHERE (${guard.query})`,
    params: [id, organizationId, reason, new Date().toISOString(), ...guard.params!],
    event: { type: 'site.cache_changed', organization_id: organizationId, invalidation_id: id },
  }
}

/**
 * Drain one site's committed changes. On redelivery include the failed row
 * that woke the consumer. Older rows without a message are enrolled at cutover.
 */
export async function drainPublicResourceCacheInvalidations(
  db: DbClient,
  env: SocialCardEnv & EventsEnv,
  options: { organizationId: string; invalidationId: string | null; now?: Date },
): Promise<number> {
  const { organizationId, invalidationId } = options
  const now = options.now ?? new Date()
  const socialCardReason = `${SOCIAL_CARD_REFRESH_PREFIX}%`
  const [finalized, cards] = await executeBatch(db, [{
    query: `UPDATE public_resource_cache_invalidations SET status = 'processed', processed_at = ?, last_error = NULL
      WHERE organization_id = ? AND reason NOT LIKE ? AND (status = 'pending' OR (status = 'failed' AND (? IS NULL OR id = ?)))`,
    params: [now.toISOString(), organizationId, socialCardReason, invalidationId, invalidationId],
  }, {
    query: `SELECT id FROM public_resource_cache_invalidations WHERE organization_id = ? AND reason LIKE ?
      AND (? IS NULL OR id = ?) AND status IN ('pending', 'processing')
      ORDER BY rowid DESC LIMIT 1`,
    params: [organizationId, socialCardReason, invalidationId, invalidationId],
  }], { operation: 'Finish public site changes' })
  const card = cards!.results[0] as { id: string } | undefined
  if (card) {
    const { id } = card
    const { refresh, next_cursor } = await advanceOrganizationSocialCardRefresh({ db, env, organizationId, id })
    if (refresh?.id === id && refresh.status === 'failed' && refresh.error) throw new Error(refresh.error)
    if (refresh?.id === id && refresh.status === 'pending' && next_cursor === null) {
      // A redelivery can find a render still claimed. Recheck after its lease can expire.
      await publishEvent(env, { type: 'site.cache_changed', organization_id: organizationId, invalidation_id: id }, { delaySeconds: SOCIAL_CARD_REFRESH_LEASE_SECONDS + 1 })
    }
  }
  return finalized!.meta.changes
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

/** Record the revision for direct writes and notify open dashboards before returning. */
export async function purgePublicResourceCacheNow(
  env: unknown,
  organizationId: string,
): Promise<void> {
  const bindings = env as (GuestInboxPublicationEnv & { DB?: DbClient }) | null | undefined
  if (!bindings?.DB) throw new Error('DB is not bound; the site change cannot be recorded')

  await executeBatch(bindings.DB, [publicResourceCacheInvalidationQuery(organizationId, 'write-through-purge')])
  await publishBusinessInvalidation(bindings, organizationId)
}
