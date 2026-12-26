import { recordChannelWebhook } from '~/server/integrations/channex/channel-observations'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { CHANNEX_WEBHOOK_CALLER, validateInternalRequest } from '~/server/utils/internal-secret'
import { applyBookingRevision } from '~/server/integrations/channex/booking-revisions'
import { ChannexError, productionAccount } from '~/server/integrations/channex/client'
import { ChannexDataError } from '~/server/integrations/channex/data'
import { CHANNEL_WEBHOOK_EVENTS, CHANNEX_WEBHOOK_EVENTS } from '~/server/integrations/channex/webhooks'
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
 * health and warnings are recorded by channel-observations.ts.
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
  const body = await readBody<{ event?: unknown; property_id?: unknown; payload?: { revision_id?: unknown; booking_revision_id?: unknown; live_feed_event_id?: unknown } }>(event)
  const propertyId = body?.property_id
  if (production && typeof propertyId === 'string' && production.transfers.some(transfer => transfer.property_ids.includes(propertyId)) === primary.ok) {
    return jsonResponse({ error: 'Webhook property belongs to a different account' }, { status: 403 })
  }
  const name = CHANNEX_WEBHOOK_EVENTS.find(candidate => candidate === body?.event)
  if (!name) return jsonResponse({ status: 'ignored', reason: 'unsupported_event' })
  console.info('channex_webhook', { event: name })
  if (typeof propertyId !== 'string' || !propertyId) return jsonResponse({ error: `A ${name} event needs property_id`, code: 'VALIDATION_ERROR', field: 'property_id' }, { status: 400 })
  try {
    if (CHANNEL_WEBHOOK_EVENTS.some(candidate => candidate === name)) return jsonResponse(await recordChannelWebhook(env, propertyId, body?.payload))
    if (name === 'review' || name === 'updated_review') return jsonResponse(await mirrorChannexGuestReview(env.DB, env, propertyId, body?.payload, requestNow(event)))
    if (name === 'alteration_request') {
      const liveFeedEventId = body?.payload?.live_feed_event_id
      if (typeof liveFeedEventId !== 'string' || !liveFeedEventId) return jsonResponse({ error: 'An alteration request event needs payload.live_feed_event_id', code: 'VALIDATION_ERROR', field: 'payload.live_feed_event_id' }, { status: 400 })
      return jsonResponse(await takeAlterationRequestEvent(env.DB, env, propertyId, liveFeedEventId))
    }
    if (name === 'message' || name === 'message_thread_booking_assigned' || name === 'inquiry') return jsonResponse(await mirrorChannexMessageEvent(env.DB, env, body))
    const key = name === 'booking' ? 'revision_id' : 'booking_revision_id'
    const revisionId = body?.payload?.[key]
    if (typeof revisionId !== 'string' || !revisionId) return jsonResponse({ error: `A ${name} event needs payload.${key}`, code: 'VALIDATION_ERROR', field: `payload.${key}` }, { status: 400 })
    return jsonResponse(await applyBookingRevision(env.DB, env, revisionId, propertyId))
  } catch (error) {
    // Channex retries 5xx. Invalid event or resource data needs correction first.
    if (error instanceof ChannexDataError || (error instanceof ChannexError && error.data.code === 'INVALID_PROVIDER_RESPONSE')) {
      return jsonResponse({ error: 'Blawby could not read the data for this Channex event.', code: 'INVALID_PROVIDER_RESPONSE' }, { status: 422 })
    }
    if (error instanceof ChannexError) {
      return jsonResponse({ error: 'Blawby could not complete a Channex request for this event.',
        code: error.data.code, provider_status: error.providerStatus }, { status: error.status })
    }
    throw error
  }
})
