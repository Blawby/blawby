import { recordChannelWebhook } from '~/server/integrations/channex/channel-observations'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { CHANNEX_WEBHOOK_CALLER, validateInternalRequest } from '~/server/utils/internal-secret'
import { applyBookingRevision } from '~/server/integrations/channex/booking-revisions'
import { productionAccount } from '~/server/integrations/channex/client'
import { CHANNEL_WEBHOOK_EVENTS, CHANNEX_WEBHOOK_EVENTS } from '~/server/integrations/channex/webhooks'
import { mirrorChannexMessageEvent } from '~/server/domain/guest-threads/channel-messages'
import { requestNow } from '~/server/utils/request-scope'
import { mirrorChannexGuestReview } from '~/server/utils/review-management'
import { runAlterationRequestFeed } from '~/server/domain/guest-threads/stay-change-requests'

/**
 * Channex's account webhook. A booking event's revision is landed and
 * acknowledged before this answers 200; anything short of that answers an
 * error so Channex can retry. Messaging events
 * pull the current provider conversation and await its canonical ledger write;
 * an Airbnb change request pulls its property's live feed the same way.
 */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  const production = productionAccount(env)
  const primary = await validateInternalRequest(event, env, CHANNEX_WEBHOOK_CALLER)
  if (!primary.ok && !production) return jsonResponse({ error: primary.error }, { status: primary.status })
  if (production && (!env.CHANNEX_WEBHOOK_SECRET?.trim() || production.webhook_secret === env.CHANNEX_WEBHOOK_SECRET.trim())) throw new Error('Channex webhook secrets must be distinct')
  if (!primary.ok && production) {
    const secondary = await validateInternalRequest(event, { CHANNEX_WEBHOOK_SECRET: production.webhook_secret }, CHANNEX_WEBHOOK_CALLER)
    if (!secondary.ok) return jsonResponse({ error: secondary.error }, { status: secondary.status })
  }
  const body = await readBody<{ event?: unknown; timestamp?: unknown; property_id?: unknown; payload?: { revision_id?: unknown; booking_revision_id?: unknown } }>(event)
  const propertyId = body?.property_id
  if (production && typeof propertyId === 'string' && production.transfers.some(transfer => transfer.property_ids.includes(propertyId)) === primary.ok) {
    return jsonResponse({ error: 'Webhook property belongs to a different account' }, { status: 403 })
  }
  // The event and the identities it names, so a delivery can be traced to what
  // it triggered. Guest names, messages and contact details are never logged.
  const ids = body?.payload && typeof body.payload === 'object' ? body.payload as Record<string, unknown> : {}
  console.info('channex_webhook', {
    ...(typeof body?.event === 'string' ? { event: body.event } : {}),
    ...(typeof body?.property_id === 'string' ? { property_id: body.property_id } : {}),
    ...Object.fromEntries(['id', 'revision_id', 'booking_revision_id', 'booking_id', 'message_thread_id', 'live_feed_event_id'].filter(key => typeof ids[key] === 'string').map(key => [key, ids[key]])),
  })
  // The events registered for this webhook (CHANNEX_WEBHOOK_EVENTS); anything else is ignored.
  if (!CHANNEX_WEBHOOK_EVENTS.some(name => name === body?.event)) return jsonResponse({ status: 'ignored', reason: 'unsupported_event' })
  const channelEvent = CHANNEL_WEBHOOK_EVENTS.find(name => name === body?.event)
  if (channelEvent) return jsonResponse(await recordChannelWebhook(env, channelEvent, propertyId, body?.payload, body?.timestamp, requestNow(event)))
  if (body?.event === 'review' || body?.event === 'updated_review') {
    return jsonResponse(await mirrorChannexGuestReview(env.DB, env, body.event, body.property_id, body.payload, requestNow(event)))
  }
  if (body?.event === 'alteration_request') {
    if (typeof body.property_id !== 'string' || !body.property_id) return jsonResponse({ error: 'An alteration request event needs property_id', code: 'VALIDATION_ERROR', field: 'property_id' }, { status: 400 })
    return jsonResponse(await runAlterationRequestFeed(env.DB, env, body.property_id))
  }
  if (body?.event !== 'booking' && body?.event !== 'non_acked_booking') return jsonResponse(await mirrorChannexMessageEvent(env.DB, env, body))
  const key = body.event === 'booking' ? 'revision_id' : 'booking_revision_id'
  const revisionId = body.payload?.[key]
  if (typeof revisionId !== 'string' || !revisionId) return jsonResponse({ error: `A ${body.event} event needs payload.${key}`, code: 'VALIDATION_ERROR', field: `payload.${key}` }, { status: 400 })
  return jsonResponse(await applyBookingRevision(env.DB, env, revisionId, typeof body.property_id === 'string' ? body.property_id : undefined))
})
