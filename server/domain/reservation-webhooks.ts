import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { HTTPError } from 'nitro'
import { execute, queryAllPages, queryFirst, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { isRecord } from '~/server/utils/type-guards'

export interface ReservationWebhookDelivery {
  type: 'reservation.webhook'
  activity_id: string
  endpoint_id: string
}

export function isReservationWebhookDelivery(value: unknown): value is ReservationWebhookDelivery {
  return isRecord(value) && value.type === 'reservation.webhook'
    && typeof value.activity_id === 'string' && typeof value.endpoint_id === 'string'
}

function endpointUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 2048) {
    throw new HTTPError({ statusCode: 400, message: 'Enter a public HTTPS webhook URL', data: { code: 'WEBHOOK_URL_INVALID', field: 'url' } })
  }
  const url = URL.parse(input)
  // The Worker also uses global_fetch_strictly_public, including on retries.
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port
    || !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname) || url.hostname.endsWith('.localhost')
    || url.hostname.endsWith('.local')) {
    throw new HTTPError({ statusCode: 400, message: 'Enter a public HTTPS webhook URL', data: { code: 'WEBHOOK_URL_INVALID', field: 'url' } })
  }
  return url.href
}

function encryptionKey(env: Pick<CloudflareEnv, 'BETTER_AUTH_SECRET'>): string {
  if (!env.BETTER_AUTH_SECRET) throw new Error('Reservation webhook encryption requires BETTER_AUTH_SECRET')
  return env.BETTER_AUTH_SECRET
}

type Endpoint = { id: string; url: string; created_at: string }

export async function createReservationWebhook(
  db: DbClient, env: Pick<CloudflareEnv, 'BETTER_AUTH_SECRET'>, organizationId: string, input: unknown,
): Promise<Endpoint & { signing_secret: string }> {
  const url = endpointUrl(isRecord(input) ? input.url : undefined)
  const id = crypto.randomUUID()
  const signing_secret = 'whsec_' + btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  const encrypted = await symmetricEncrypt({ key: encryptionKey(env), data: signing_secret })
  const endpoint = await queryFirst<Endpoint>(db, `
    INSERT INTO webhook_endpoints (id, organization_id, url, signing_secret_ciphertext)
    VALUES (?, ?, ?, ?) ON CONFLICT (organization_id, url) DO NOTHING
    RETURNING id, url, created_at
  `, [id, organizationId, url, encrypted])
  if (!endpoint) throw new HTTPError({ statusCode: 409, message: 'This workspace already has that webhook URL', data: { code: 'WEBHOOK_URL_IN_USE', field: 'url' } })
  return { ...endpoint, signing_secret }
}

export async function disableReservationWebhook(db: DbClient, organizationId: string, id: string): Promise<void> {
  const removed = await queryFirst<{ id: string }>(db,
    'DELETE FROM webhook_endpoints WHERE organization_id = ? AND id = ? RETURNING id', [organizationId, id])
  if (!removed) throw new HTTPError({ statusCode: 404, message: 'Webhook endpoint not found' })
}

type CapturedEvent = { id: string; endpoint_ids: string }

export async function enqueueReservationWebhooks(env: Pick<CloudflareEnv, 'DB' | 'RESERVATION_WEBHOOKS'>, organizationId?: string): Promise<number> {
  const events = await queryAllPages<CapturedEvent>(env.DB, `
    SELECT id, json_extract(payload_json, '$.endpoint_ids') AS endpoint_ids
    FROM activity_entries
    WHERE webhook_enqueued_at IS NULL
      AND event_name IN ('reservation.created', 'reservation.updated', 'reservation.cancelled')
      AND json_type(payload_json, '$.endpoint_ids') = 'array'
      ${organizationId !== undefined ? 'AND organization_id = ?' : ''}
    ORDER BY created_at, id
  `, organizationId === undefined ? [] : [organizationId])
  if (!events.length) return 0
  const queue = env.RESERVATION_WEBHOOKS
  if (!queue) throw new Error('RESERVATION_WEBHOOKS queue is not bound')
  const emptyEvents: string[] = []
  const messages = events.flatMap(event => {
    const endpoints = JSON.parse(event.endpoint_ids) as string[]
    if (!endpoints.length) emptyEvents.push(event.id)
    return endpoints.map((endpoint_id, index) => ({
      body: { type: 'reservation.webhook' as const, activity_id: event.id, endpoint_id },
      completed: index === endpoints.length - 1,
    }))
  })
  async function markEnqueued(ids: string[]) {
    if (!ids.length) return
    await execute(env.DB, `
      UPDATE activity_entries SET webhook_enqueued_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id IN (SELECT value FROM json_each(?)) AND webhook_enqueued_at IS NULL
    `, [JSON.stringify(ids)])
  }
  for (let offset = 0; offset < messages.length; offset += 100) {
    const batch = messages.slice(offset, offset + 100)
    await queue.sendBatch(batch.map(({ body }) => ({ body })))
    await markEnqueued(batch.flatMap(message => message.completed ? [message.body.activity_id] : []))
  }
  await markEnqueued(emptyEvents)
  return messages.length
}

type Delivery = { url: string | null; signing_secret_ciphertext: string; event_name: string; occurred_at: string; data: string }

export async function deliverReservationWebhook(
  env: Pick<CloudflareEnv, 'DB' | 'BETTER_AUTH_SECRET'>, job: ReservationWebhookDelivery,
): Promise<void> {
  const delivery = await queryFirst<Delivery>(env.DB, `
    SELECT w.url, w.signing_secret_ciphertext, a.event_name, a.occurred_at,
      json_extract(a.payload_json, '$.data') AS data
    FROM activity_entries a
    LEFT JOIN webhook_endpoints w ON w.organization_id = a.organization_id AND w.id = ?
      AND EXISTS (SELECT 1 FROM json_each(a.payload_json, '$.endpoint_ids') WHERE value = w.id)
    WHERE a.id = ? AND a.event_name IN ('reservation.created', 'reservation.updated', 'reservation.cancelled')
  `, [job.endpoint_id, job.activity_id])
  // Queued beside a database this Worker has just left; it is here once the final delta lands, and the queue delivers again.
  if (!delivery) throw new Error(`Reservation event ${job.activity_id} was not found`)
  if (delivery.url === null) return // The business removed this endpoint.

  const secret = await symmetricDecrypt({ key: encryptionKey(env), data: delivery.signing_secret_ciphertext })
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret.slice('whsec_'.length)), c => c.charCodeAt(0)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const body = JSON.stringify({
    event_id: job.activity_id,
    type: delivery.event_name,
    occurred_at: delivery.occurred_at,
    data: JSON.parse(delivery.data),
  })
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${job.activity_id}.${timestamp}.${body}`))
  const signature = btoa(String.fromCharCode(...new Uint8Array(bytes)))
  const response = await fetch(endpointUrl(delivery.url), {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: {
      'content-type': 'application/json',
      'webhook-id': job.activity_id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signature}`,
    },
    body,
  }).catch(() => { throw new Error(`Webhook endpoint ${job.endpoint_id} could not be reached`) })
  await response.body?.cancel()
  if (!response.ok) throw new Error(`Webhook endpoint ${job.endpoint_id} returned HTTP ${response.status}`)
}
