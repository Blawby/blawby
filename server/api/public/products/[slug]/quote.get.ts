import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readPublicQuote, type PublicTimedQuoteRead } from '~/server/domain/product-bookings'

/** What a stay costs for these nights and guests, or the rule it breaks, named by code and field. */
export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | undefined
  const slug = getRouterParam(event, 'slug')
  if (!organizationId || !slug) return jsonResponse({ error: 'organizationId and slug required', code: 'STAY_NOT_FOUND', field: 'slug' }, { status: 400 })
  const preloaded = event.context.timedQuote as PublicTimedQuoteRead | undefined
  const { quote } = await readPublicQuote(cloudflareEnv(event), organizationId, { ...getQuery(event), slug }, preloaded?.slug === slug ? preloaded : undefined)
  return jsonResponse({ quote }, { headers: { 'cache-control': 'private, no-store' } })
})
