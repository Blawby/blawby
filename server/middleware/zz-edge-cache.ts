// KV-based SSR HTML cache — globally replicated, ~4ms read latency from any edge.
//
// Cache key: html:<host>:<build id>:<organization id>:<revision>:<pathname>
// Stored in ORGANIZATION_CACHE KV namespace with CACHE_TTL_SECONDS TTL.
// Tenant resolution runs first and has already read the cached HTML (cachedHtml), so a
// hit cost the host row and no page statements. On a miss: falls through to SSR;
// server/plugins/edge-cache.ts populates KV. What is never cached is cachedHtml's rule.

import { defineHandler } from 'nitro';
import { getEventContext, setResponseHeaders } from 'nitro/h3'
import { cachedHtml } from '~/server/utils/edge-cache'

const CACHE_TTL_SECONDS = 60

export default defineHandler(async (event) => {
  const organizationId = getEventContext(event).organizationId
  if (typeof organizationId !== 'string' || !organizationId) return
  const hit = await cachedHtml(event, organizationId)
  if (!hit) return

  setResponseHeaders(event, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': `public, s-maxage=${CACHE_TTL_SECONDS}, stale-while-revalidate=${CACHE_TTL_SECONDS}, max-age=0`,
    'x-edge-cache': 'HIT',
  })
  return hit
})
