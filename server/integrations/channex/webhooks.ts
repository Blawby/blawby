import { channexList, channexRequest, type ChannexEnv } from './client'
import { ChannexDataError, object, resource, string, type Resource } from './data'
import { CHANNEX_WEBHOOK_CALLER } from '~/server/utils/internal-secret'

/**
 * Blawby's webhook in a Channex account (docs.channex.io webhook-collection):
 * Channex POSTs these events to /api/integrations/channex/webhook with the
 * environment's CHANNEX_WEBHOOK_SECRET in x-channex-webhook-secret, and with
 * send_data so a booking event names its revision. A webhook is global (every
 * property in the account) or belongs to one property. Channex's endpoint
 * reference describes deduplication when both use the same callback URL.
 */

/**
 * The channel events whose channel, read again, is what a home's booking status shows: the ones Channex documents with a `channel_id`
 * (docs.channex.io webhook-collection). new_channel, updated_channel, disconnect_channel and disconnect_listing have no documented
 * payload and none appears in the staging account's live feed, so nothing could be read from them.
 */
export const CHANNEL_WEBHOOK_EVENTS = ['activate_channel', 'deactivate_channel', 'channel_removal_warning'] as const

/**
 * Every event the webhook subscribes to: each one's handler changes what a
 * screen shows. Not subscribed: booking_new, booking_modification and
 * booking_cancellation (`booking` delivers the same revision), and the events
 * no handler applies to anything a screen reads (ari, reservation_request,
 * accepted_reservation, declined_reservation, published_review,
 * booking_invalid_guarantee, airbnb_notification, message_sent,
 * message_failed, message_updated, sync_error, sync_warning, rate_error,
 * booking_unmapped_room, booking_unmapped_rate, property_removal_warning).
 */
export const CHANNEX_WEBHOOK_EVENTS = ['booking', 'non_acked_booking', 'message', 'message_thread_booking_assigned', 'inquiry', 'alteration_request', 'review', 'updated_review',
  ...CHANNEL_WEBHOOK_EVENTS] as const

interface WebhookTarget {
  /** The environment's origin; the callback is its Channex webhook route. */
  origin: string
  /** The value Channex must send in x-channex-webhook-secret. */
  secret: string
  /** One property's webhook, or null for the account's global one. */
  propertyId: string | null
}

type WebhookResult = { action: 'unchanged' | 'created' | 'updated' | 'would_create' | 'would_update'; id: string | null; differences: string[] }

function desired(target: WebhookTarget) {
  return {
    callback_url: `${target.origin.replace(/\/$/, '')}/api/integrations/channex/webhook`,
    event_mask: CHANNEX_WEBHOOK_EVENTS.join(';'),
    property_id: target.propertyId,
    is_global: target.propertyId === null,
    headers: { [CHANNEX_WEBHOOK_CALLER.header]: target.secret },
    request_params: {},
    is_active: true,
    send_data: true,
  }
}

function propertyOf(webhook: Resource): string | null {
  const property = webhook.relationships?.property
  return property === undefined ? null : string(object(object(property, 'property').data, 'property.data').id, 'webhook property id')
}

/** What differs between a webhook Channex has and the one Blawby needs, by field; the secret is never echoed. */
function differences(webhook: Resource, want: ReturnType<typeof desired>): string[] {
  const has = webhook.attributes
  const found: string[] = []
  const events = typeof has.event_mask === 'string' ? has.event_mask.split(';').filter(Boolean).sort() : null
  if (JSON.stringify(events) !== JSON.stringify([...CHANNEX_WEBHOOK_EVENTS].sort())) found.push(`event_mask is ${JSON.stringify(has.event_mask)}, needs ${JSON.stringify(want.event_mask)}`)
  const headers = has.headers === null ? {} : object(has.headers, 'webhook.headers')
  if (headers[CHANNEX_WEBHOOK_CALLER.header] !== want.headers[CHANNEX_WEBHOOK_CALLER.header]) found.push(`${CHANNEX_WEBHOOK_CALLER.header} does not match CHANNEX_WEBHOOK_SECRET`)
  const extra = Object.keys(headers).filter(name => name !== CHANNEX_WEBHOOK_CALLER.header)
  if (extra.length) found.push(`sends other headers: ${extra.join(', ')}`)
  if (has.request_params !== null && Object.keys(object(has.request_params, 'webhook.request_params')).length) found.push('adds request_params')
  if (has.is_active !== true) found.push('is not active')
  if (has.send_data !== true) found.push('does not send event data')
  return found
}

/**
 * Reconcile one property or global webhook. Two candidates in the same scope
 * are refused.
 */
async function ensureChannexWebhook(env: ChannexEnv, target: WebhookTarget, apply: boolean, registered: Resource[]): Promise<WebhookResult> {
  const want = desired(target)
  const find = (webhooks: Resource[]) => {
    const matches = webhooks
      .filter(webhook => webhook.attributes.callback_url === want.callback_url
        && (target.propertyId === null || webhook.attributes.is_active === true)
        && propertyOf(webhook) === target.propertyId
        && (webhook.attributes.is_global === true) === want.is_global)
    if (matches.length > 1) throw new ChannexDataError(`Channex has ${matches.length} webhooks for ${want.callback_url} (${target.propertyId ?? 'global'}): ${matches.map(webhook => webhook.id).join(', ')}. Delete all but one in Channex first.`)
    return matches[0]
  }
  /** A write is done when Channex's own list shows the webhook Blawby needs. */
  const confirm = async (id: string) => {
    const written = find(await channexList(env, '/webhooks', 'webhook'))
    const left = written ? differences(written, want) : ['no webhook']
    if (written?.id !== id || left.length) throw new ChannexDataError(`Channex accepted webhook ${id} but lists ${written?.id ?? 'none'} for ${want.callback_url}: ${left.join('; ')}`)
  }
  const existing = find(registered)
  if (!existing) {
    if (!apply) return { action: 'would_create', id: null, differences: ['no webhook'] }
    const created = resource((await channexRequest(env, '/webhooks', 'POST', { webhook: want })).data, 'webhook')
    await confirm(created.id)
    return { action: 'created', id: created.id, differences: ['no webhook'] }
  }
  const found = differences(existing, want)
  if (!found.length) return { action: 'unchanged', id: existing.id, differences: [] }
  if (!apply) return { action: 'would_update', id: existing.id, differences: found }
  await channexRequest(env, `/webhooks/${encodeURIComponent(existing.id)}`, 'PUT', { webhook: want })
  await confirm(existing.id)
  return { action: 'updated', id: existing.id, differences: found }
}

/** Keep the global registration and active overrides of the same callback in agreement. */
export async function ensureChannexWebhooks(env: ChannexEnv, target: Omit<WebhookTarget, 'propertyId'>, apply: boolean) {
  const global = { ...target, propertyId: null }
  const callback = desired(global).callback_url
  const registered = await channexList(env, '/webhooks', 'webhook')
  // One account serves one environment: another callback here would take the same properties' events.
  const others = registered.filter(webhook => webhook.attributes.is_active === true && webhook.attributes.callback_url !== callback)
  if (others.length) throw new ChannexDataError(`This Channex account also sends events to ${[...new Set(others.map(webhook => String(webhook.attributes.callback_url)))].join(', ')} (webhooks ${others.map(webhook => webhook.id).join(', ')}). Deactivate them before registering ${callback}.`)
  const properties = new Set<string>()
  for (const webhook of registered) {
    if (webhook.attributes.callback_url !== callback || webhook.attributes.is_global === true || webhook.attributes.is_active !== true) continue
    const id = propertyOf(webhook)
    if (!id) throw new ChannexDataError(`An active property webhook for ${callback} has no property ID`)
    properties.add(id)
  }
  const results: Array<WebhookResult & { propertyId: string | null }> = []
  for (const propertyId of [null, ...properties]) {
    results.push({ propertyId, ...await ensureChannexWebhook(env, { ...target, propertyId }, apply, registered) })
  }
  return results
}
