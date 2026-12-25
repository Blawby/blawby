import { channexList, channexRequest, type ChannexEnv } from './client'
import { ChannexDataError, object, resource, string, type Resource } from './data'
import { CHANNEX_WEBHOOK_CALLER } from '~/server/utils/internal-secret'
import { CHANNEX_PROPERTY_HOME } from './listing-mappings'
import type { BatchQuery } from '~/server/db'

/**
 * Blawby's webhook in a Channex account (docs.channex.io webhook-collection):
 * Channex POSTs these events to /api/integrations/channex/webhook with the
 * environment's CHANNEX_WEBHOOK_SECRET in x-channex-webhook-secret, and with
 * send_data so a booking event names its revision. A webhook is global (every
 * property in the account) or belongs to one property; for the same property
 * Channex delivers only to the property's own.
 */

/** Channel health and setup events, recorded by channel-observations.ts. */
export const CHANNEL_WEBHOOK_EVENTS = ['new_channel', 'updated_channel', 'activate_channel', 'deactivate_channel',
  'disconnect_channel', 'disconnect_listing', 'sync_error', 'sync_warning', 'rate_error', 'booking_unmapped_room',
  'booking_unmapped_rate', 'channel_removal_warning', 'property_removal_warning', 'airbnb_notification'] as const

/**
 * Events recorded as they arrive and applied to nothing yet: Channex documents
 * no payload for them (or none that names what it belongs to), so what each
 * means for a home is read from the deliveries recorded here first. `ari`
 * echoes every change Blawby sends, so it is counted per property and day.
 */
export const CHANNEX_RECORDED_EVENTS = ['ari', 'reservation_request', 'accepted_reservation', 'declined_reservation', 'published_review',
  'booking_invalid_guarantee', 'message_sent', 'message_failed', 'message_updated'] as const

/**
 * Every event the webhook subscribes to, each with its handler. booking_new,
 * booking_modification and booking_cancellation are not: `booking` delivers
 * the same revision, and taking both would apply it twice.
 */
export const CHANNEX_WEBHOOK_EVENTS = ['booking', 'non_acked_booking', 'message', 'message_thread_booking_assigned', 'inquiry', 'alteration_request', 'review', 'updated_review',
  ...CHANNEL_WEBHOOK_EVENTS, ...CHANNEX_RECORDED_EVENTS] as const

export type ChannexWebhookEvent = typeof CHANNEX_WEBHOOK_EVENTS[number]

const PROVIDER_IDS = ['id', 'live_feed_event_id', 'booking_id', 'booking_revision_id', 'revision_id', 'message_thread_id', 'channel_id', 'room_type_id', 'rate_plan_id', 'notification_id', 'ota_message_id', 'ota_review_id']

/** The provider ids an event's payload carries, and the names of its fields: never a guest's name or words. */
export function webhookIds(payload: unknown): { ids: Record<string, string>; fields: string[] } {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
  return {
    ids: Object.fromEntries(PROVIDER_IDS.filter(key => typeof record[key] === 'string' && record[key]).map(key => [key, record[key] as string])),
    fields: Array.isArray(payload) ? ['[]'] : Object.keys(record).sort(),
  }
}

/**
 * The channel_sync_log row a webhook event is, for the home its property is
 * connected to (none for a property no home is), about the property Channex
 * names. `ari` adds one to its property's count for the day, with the dates
 * it named; a non_acked_booking warning is about the revision it names.
 */
export function webhookEventQuery(input: { event: ChannexWebhookEvent; propertyId: string; payload: unknown; status: 'recorded' | 'needs_review'; now: string }): BatchQuery {
  const home = (column: string) => `(SELECT ${column} FROM (${CHANNEX_PROPERTY_HOME}))`
  if (input.event === 'ari') {
    if (!Array.isArray(input.payload)) throw new ChannexDataError('An ari event needs its payload of changed dates')
    return { query: `INSERT INTO channel_sync_log (id, organization_id, product_id, provider, direction, kind, external_id, status, detail, created_at)
        VALUES (?, ${home('organization_id')}, ${home('product_id')}, 'channex', 'inbound', 'webhook_event', ?, 'recorded', json_object('event', 'ari', 'deliveries', 1, 'dates', CAST(? AS INTEGER)), ?)
      ON CONFLICT (id) DO UPDATE SET detail = json_set(detail, '$.deliveries', json_extract(detail, '$.deliveries') + 1, '$.dates', json_extract(detail, '$.dates') + CAST(? AS INTEGER))`,
    params: [`ari:${input.propertyId}:${input.now.slice(0, 10)}`, input.propertyId, input.propertyId, input.propertyId, input.payload.length, input.now, input.payload.length] }
  }
  const { ids, fields } = webhookIds(input.payload)
  const subject = input.event === 'non_acked_booking' ? string(ids.booking_revision_id, 'non_acked_booking payload.booking_revision_id') : input.propertyId
  return { query: `INSERT INTO channel_sync_log (id, organization_id, product_id, provider, direction, kind, external_id, status, detail, created_at)
      VALUES (?, ${home('organization_id')}, ${home('product_id')}, 'channex', 'inbound', 'webhook_event', ?, ?, ?, ?)`,
  params: [crypto.randomUUID(), input.propertyId, input.propertyId, subject, input.status, JSON.stringify({ event: input.event, property_id: input.propertyId, ids, fields }), input.now] }
}

export interface WebhookTarget {
  /** The environment's origin; the callback is its Channex webhook route. */
  origin: string
  /** The value Channex must send in x-channex-webhook-secret. */
  secret: string
  /** One property's webhook, or null for the account's global one. */
  propertyId: string | null
}

export type WebhookResult = { action: 'unchanged' | 'created' | 'updated' | 'would_create' | 'would_update'; id: string | null; differences: string[] }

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
  if (has.request_params !== null && Object.keys(object(has.request_params, 'webhook.request_params')).length) found.push(`adds request_params ${JSON.stringify(has.request_params)}`)
  if (has.is_active !== true) found.push('is not active')
  if (has.send_data !== true) found.push('does not send event data')
  return found
}

/**
 * Reconcile one property or global webhook. Two candidates in the same scope
 * are refused.
 */
export async function ensureChannexWebhook(env: ChannexEnv, target: WebhookTarget, apply: boolean): Promise<WebhookResult> {
  const want = desired(target)
  const find = async () => {
    const matches = (await channexList(env, '/webhooks', 'webhook'))
      .filter(webhook => webhook.attributes.callback_url === want.callback_url
        && propertyOf(webhook) === target.propertyId
        && (webhook.attributes.is_global === true) === want.is_global)
    if (matches.length > 1) throw new ChannexDataError(`Channex has ${matches.length} webhooks for ${want.callback_url} (${target.propertyId ?? 'global'}): ${matches.map(webhook => webhook.id).join(', ')}. Delete all but one in Channex first.`)
    return matches[0]
  }
  /** A write is done when Channex's own list shows the webhook Blawby needs. */
  const confirm = async (id: string) => {
    const written = await find()
    const left = written ? differences(written, want) : ['no webhook']
    if (written?.id !== id || left.length) throw new ChannexDataError(`Channex accepted webhook ${id} but lists ${written?.id ?? 'none'} for ${want.callback_url}: ${left.join('; ')}`)
  }
  const existing = await find()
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
