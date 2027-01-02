import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { createReservationWebhook, deliverReservationWebhook, disableReservationWebhook, enqueueReservationWebhooks, type ReservationWebhookDelivery } from '../../server/domain/reservation-webhooks.ts'
import { applySchema } from './support/schema.ts'

test('a reservation event that is not in the database fails its delivery, and the same message is delivered once the event is there', async (t) => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'reservation-webhooks-test', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' } },
  } }] })
  try {
    const DB = await runtime.getD1Database('DB')
    await applySchema(DB)
    await DB.prepare("INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Cabins', 'cabins', 'USD', 'UTC')").run()
    const env = { DB, BETTER_AUTH_SECRET: 'reservation-webhook-test-secret' }
    const endpoint = await createReservationWebhook(DB, env, 'org', { url: 'https://receiver.example/hook' })
    const received: unknown[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      received.push([url, JSON.parse(String(init.body)).event_id])
      return new Response(null, { status: 204 })
    })
    const message = { type: 'reservation.webhook' as const, activity_id: 'event', endpoint_id: endpoint.id }
    await assert.rejects(deliverReservationWebhook(env, message), /Reservation event event was not found/)
    await DB.prepare(`INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, dedupe_key)
      VALUES ('event', 'org', 'reservation.created', 'system', ?, '2026-01-01T00:00:00.000Z', 'event')`)
      .bind(JSON.stringify({ endpoint_ids: [endpoint.id], data: { booking_id: 'stay' } })).run()
    await deliverReservationWebhook(env, message)
    assert.deepEqual(received, [['https://receiver.example/hook', 'event']])
    await DB.prepare("INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('other-org', 'Other Cabins', 'other-cabins', 'USD', 'UTC')").run()
    const other = await createReservationWebhook(DB, env, 'other-org', { url: 'https://receiver.example/other' })
    await deliverReservationWebhook(env, { ...message, endpoint_id: other.id })
    assert.equal(received.length, 1, 'a different tenant cannot receive the captured event')

    // A later refused Queue batch must leave earlier accepted activities stamped.
    await DB.prepare(`WITH RECURSIVE batch(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM batch WHERE n < 100)
      INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, dedupe_key)
      SELECT 'event-' || n, organization_id, event_name, actor_kind, payload_json, occurred_at, 'event-' || n
      FROM batch, activity_entries WHERE id = 'event'`).run()
    const accepted: string[] = []
    let refused = false
    const RESERVATION_WEBHOOKS = { async sendBatch(batch: Iterable<{ body: ReservationWebhookDelivery }>) {
      if (accepted.length === 100 && !refused) {
        refused = true
        throw new Error('Second batch refused')
      }
      accepted.push(...Array.from(batch, delivery => delivery.body.activity_id))
      return { metadata: { metrics: { backlogCount: accepted.length, backlogBytes: 0 } } }
    } }
    await assert.rejects(enqueueReservationWebhooks({ DB, RESERVATION_WEBHOOKS }, 'org'), /Second batch refused/)
    assert.equal(await DB.prepare('SELECT count(*) AS count FROM activity_entries WHERE webhook_enqueued_at IS NOT NULL').first('count'), 100)
    assert.equal(await enqueueReservationWebhooks({ DB, RESERVATION_WEBHOOKS }, 'org'), 1)
    assert.equal(accepted.length, 101)
    assert.equal(new Set(accepted).size, 101)

    await disableReservationWebhook(DB, 'org', endpoint.id)
    await deliverReservationWebhook(env, message)
    assert.equal(received.length, 1, 'an endpoint the business removed is left alone')
  } finally { await runtime.dispose() }
})
