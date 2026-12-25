import { recordChannelWebhook } from '~/server/integrations/channex/channel-observations'
import { defineHandler, HTTPError } from 'nitro'
import { readBody } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { CHANNEX_WEBHOOK_CALLER, validateInternalRequest } from '~/server/utils/internal-secret'
import { applyBookingRevision } from '~/server/integrations/channex/booking-revisions'
import { productionAccount } from '~/server/integrations/channex/client'
import { CHANNEL_WEBHOOK_EVENTS, CHANNEX_RECORDED_EVENTS, CHANNEX_WEBHOOK_EVENTS, webhookEventQuery, webhookIds, type ChannexWebhookEvent } from '~/server/integrations/channex/webhooks'
import { executeBatch } from '~/server/db'
import { mirrorChannexMessageEvent } from '~/server/domain/guest-threads/channel-messages'
import { requestNow } from '~/server/utils/request-scope'
import { mirrorChannexGuestReview } from '~/server/utils/review-management'
import { takeAlterationRequestEvent } from '~/server/domain/guest-threads/stay-change-requests'

/**
 * Channex's account webhook: every event it subscribes to
 * (CHANNEX_WEBHOOK_EVENTS) is applied from what its payload names before this
 * answers 200. A booking event's revision is landed and acknowledged; a
 * message is mirrored on its own; an inquiry is recorded from its payload; an
 * Airbnb change request is read by the live feed event it names; a channel's
 * health and warnings are recorded by channel-observations.ts; an event whose
 * payload Channex does not document is recorded in channel_sync_log.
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
  const body = await readBody<{ event?: unknown; timestamp?: unknown; property_id?: unknown; payload?: { revision_id?: unknown; booking_revision_id?: unknown; live_feed_event_id?: unknown } }>(event)
  const propertyId = body?.property_id
  if (production && typeof propertyId === 'string' && production.transfers.some(transfer => transfer.property_ids.includes(propertyId)) === primary.ok) {
    return jsonResponse({ error: 'Webhook property belongs to a different account' }, { status: 403 })
  }
  // The event and the identities it names, so a delivery can be traced to what
  // it triggered. Guest names, messages and contact details are never logged.
  console.info('channex_webhook', {
    ...(typeof body?.event === 'string' ? { event: body.event } : {}),
    ...(typeof propertyId === 'string' ? { property_id: propertyId } : {}),
    ...webhookIds(body?.payload).ids,
  })
  // Only Channex's own connection checks arrive outside the subscribed events.
  if (!CHANNEX_WEBHOOK_EVENTS.some(name => name === body?.event)) return jsonResponse({ status: 'ignored', reason: 'unsupported_event' })
  const name = body!.event as ChannexWebhookEvent
  if (typeof propertyId !== 'string' || !propertyId) return jsonResponse({ error: `A ${name} event needs property_id`, code: 'VALIDATION_ERROR', field: 'property_id' }, { status: 400 })
  const now = requestNow(event).toISOString()
  // Channex redelivers an event only after a 5xx (docs.channex.io Webhook
  // Collection, "Webhook repeat logic"): an event Blawby could not apply
  // answers one, whatever the reason, so it comes back.
  try {
    const channelEvent = CHANNEL_WEBHOOK_EVENTS.find(candidate => candidate === name)
    if (channelEvent) return jsonResponse(await recordChannelWebhook(env, channelEvent, propertyId, body?.payload, body?.timestamp, requestNow(event)))
    if ((CHANNEX_RECORDED_EVENTS as readonly string[]).includes(name)) {
      await executeBatch(env.DB, [webhookEventQuery({ event: name, propertyId, payload: body?.payload, status: 'recorded', now })], { operation: 'Record Channex webhook event' })
      return jsonResponse({ status: 'recorded' })
    }
    if (name === 'review' || name === 'updated_review') return jsonResponse(await mirrorChannexGuestReview(env.DB, env, propertyId, body?.payload, requestNow(event)))
    if (name === 'alteration_request') {
      const liveFeedEventId = body?.payload?.live_feed_event_id
      if (typeof liveFeedEventId !== 'string' || !liveFeedEventId) return jsonResponse({ error: 'An alteration request event needs payload.live_feed_event_id', code: 'VALIDATION_ERROR', field: 'payload.live_feed_event_id' }, { status: 400 })
      return jsonResponse(await takeAlterationRequestEvent(env.DB, env, propertyId, liveFeedEventId))
    }
    if (name === 'message' || name === 'message_thread_booking_assigned' || name === 'inquiry') return jsonResponse(await mirrorChannexMessageEvent(env.DB, env, body))
    // A revision still unacknowledged half an hour on is landed again and recorded for review with it.
    const key = name === 'booking' ? 'revision_id' : 'booking_revision_id'
    const revisionId = body?.payload?.[key]
    if (typeof revisionId !== 'string' || !revisionId) return jsonResponse({ error: `A ${name} event needs payload.${key}`, code: 'VALIDATION_ERROR', field: `payload.${key}` }, { status: 400 })
    return jsonResponse(await applyBookingRevision(env.DB, env, revisionId, propertyId,
      name === 'non_acked_booking' ? [webhookEventQuery({ event: name, propertyId, payload: body?.payload, status: 'needs_review', now })] : []))
  } catch (error) {
    if (!(error instanceof HTTPError) || error.status >= 500) throw error
    throw new HTTPError({ status: 503, message: error.message, data: error.data, cause: error })
  }
})
