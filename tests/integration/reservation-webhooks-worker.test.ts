import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { Miniflare } from 'miniflare'
import type { DomainEvent } from '../../server/events.ts'
import { createReservationWebhook, enqueueReservationWebhooks, type ReservationWebhookDelivery } from '../../server/domain/reservation-webhooks.ts'
import { applySchema } from './support/schema.ts'

test('the built Worker delivers signed reservation events and Cloudflare retries failed deliveries', { timeout: 60_000 }, async () => {
  const env = { BETTER_AUTH_SECRET: 'local-reservation-webhook-runtime-test-secret' }
  const received: { path: string; id: string; timestamp: string; signature: string; body: string }[] = []
  let refused = false
  const directory = '.tmp/reservation-webhook-worker'
  const files = await readdir(directory)
  const modules = Object.fromEntries(await Promise.all(files
    .filter(path => /\.(js|json|wasm|txt)$/.test(path))
    .map(async path => {
      const filename = join(directory, path)
      if (path.endsWith('.js')) return [path, { type: 'esm' as const, contents: await readFile(filename, 'utf8') }]
      if (path.endsWith('.txt')) return [path, { type: 'text' as const, contents: await readFile(filename, 'utf8') }]
      return [path, { type: path.endsWith('.wasm') ? 'wasm' as const : 'data' as const, contents: new Uint8Array(await readFile(filename)) }]
    })))
  const runtime = new Miniflare({ workers: [{
    config: {
      name: 'reservation-webhooks-proof',
      manifest: { mainModule: 'index.js', modules },
      compatibilityDate: '2024-11-01',
      compatibilityFlags: ['nodejs_compat_v2', 'nodejs_compat_populate_process_env', 'global_fetch_strictly_public', 'web_socket_auto_reply_to_close'],
      env: {
        BETTER_AUTH_SECRET: { type: 'text', value: env.BETTER_AUTH_SECRET },
        NUXT_PUBLIC_PLATFORM_DOMAIN: { type: 'text', value: 'http://localhost:3000' },
        NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: { type: 'text', value: 'http://localhost:3000' },
        NUXT_PUBLIC_SITE_URL: { type: 'text', value: 'http://localhost:3000' },
        NUXT_PUBLIC_APP_NAME: { type: 'text', value: 'Blawby' },
        DB: { type: 'd1' },
        EVENTS: { type: 'queue', name: 'events-e2e' },
        RESERVATION_WEBHOOKS: { type: 'queue', name: 'webhooks-e2e' },
      },
      triggers: [{ type: 'queue', name: 'events-e2e', maxBatchTimeout: 0 }, { type: 'queue', name: 'webhooks-e2e', maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 2, retryDelay: 0 }],
    },
    dev: { outboundService: { type: 'fetcher', handler: async request => {
      const url = new URL(request.url)
      assert.equal(url.origin, 'https://receiver.example')
      assert.equal(request.method, 'POST')
      const body = await request.text()
      const id = request.headers.get('webhook-id')!
      received.push({ path: url.pathname, id, body,
        timestamp: request.headers.get('webhook-timestamp')!, signature: request.headers.get('webhook-signature')! })
      if (!refused && url.pathname === '/alpha' && JSON.parse(body).type === 'reservation.updated') {
        refused = true
        return new Response(null, { status: 503 })
      }
      return new Response(null, { status: 204 })
    } } },
  }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    async function insertStay(tenant: string) {
      const rows = [
        ["INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES (?, ?, ?, 'USD', 'UTC')", [tenant, tenant, tenant]],
        ["INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES (?, ?, 'stay', 'Cabin', 'cabin', 'fixture', 'fixture')", [`${tenant}-product`, tenant]],
        ["INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES (?, ?, ?, 'Night', 'fixture', 'fixture')", [`${tenant}-variant`, tenant, `${tenant}-product`]],
        [`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, starts_at, ends_at, timezone, party_size, policy_json, currency, total_minor)
          VALUES (?, ?, ?, ?, '2099-12-20', '2099-12-23', 'UTC', 2, '{}', 'USD', 15000)`, [`${tenant}-booking`, tenant, `${tenant}-product`, `${tenant}-variant`]],
      ] as const
      await db.batch(rows.slice(0, 3).map(([sql, params]) => db.prepare(sql).bind(...params)))
      const endpoint = await createReservationWebhook(db, env, tenant, { url: `https://receiver.example/${tenant}` })
      await db.prepare(rows[3][0]).bind(...rows[3][1]).run()
      return endpoint
    }
    const alpha = await insertStay('alpha')
    const bravo = await insertStay('bravo')
    await db.batch([
      db.prepare(`INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, created_at, dedupe_key)
        VALUES ('prior-activity', 'alpha', 'reservation.created', 'system', '{"booking_id":"alpha-booking"}',
          '2026-07-19T02:52:25.230Z', '2026-07-19T02:52:25.230Z', 'prior-activity')`),
      db.prepare("UPDATE bookings SET starts_at = '2099-12-21', version = 2 WHERE id = 'alpha-booking'"),
      db.prepare("UPDATE bookings SET status = 'cancelled', version = 3 WHERE id = 'alpha-booking'"),
    ])
    const events = await runtime.getQueueProducer<DomainEvent>('EVENTS')
    await events.send({ type: 'calendar.changed', organization_id: 'alpha', booking_id: 'alpha-booking' })
    await events.send({ type: 'calendar.changed', organization_id: 'bravo', booking_id: 'bravo-booking' })
    const enqueuedCount = db.prepare('SELECT COUNT(*) FROM activity_entries WHERE webhook_enqueued_at IS NOT NULL')
    const limit = Date.now() + 25_000
    while (Date.now() < limit && (received.length < 5 || await enqueuedCount.first<number>('COUNT(*)') !== 4)) await setTimeout(100)
    assert.equal(received.length, 5)
    assert.equal(await enqueuedCount.first<number>('COUNT(*)'), 4)
    const parsed = received.map(item => {
      const event = JSON.parse(item.body)
      const endpoint = item.path === '/alpha' ? alpha : bravo
      assert.equal(item.path, '/' + event.data.organization_id)
      assert.equal(event.event_id, item.id)
      assert.match(item.timestamp, /^\d+$/)
      const signature = createHmac('sha256', Buffer.from(endpoint.signing_secret.slice(6), 'base64'))
        .update(`${item.id}.${item.timestamp}.${item.body}`).digest('base64')
      assert.equal(item.signature, 'v1,' + signature)
      return event
    })
    assert.deepEqual(parsed.map(({ type, data }) => [data.booking_id, type, data.version, data.starts_at]).sort(), [
      ['alpha-booking', 'reservation.created', 1, '2099-12-20'],
      ['alpha-booking', 'reservation.updated', 2, '2099-12-21'],
      ['alpha-booking', 'reservation.updated', 2, '2099-12-21'],
      ['alpha-booking', 'reservation.cancelled', 3, '2099-12-21'],
      ['bravo-booking', 'reservation.created', 1, '2099-12-20'],
    ].sort())
    const updates = parsed.filter(event => event.type === 'reservation.updated')
    assert.deepEqual(updates[0], updates[1])
    const queue = await runtime.getQueueProducer<ReservationWebhookDelivery>('RESERVATION_WEBHOOKS')
    assert.equal(await enqueueReservationWebhooks({ DB: db, RESERVATION_WEBHOOKS: queue }, 'alpha'), 0)
  } finally {
    await runtime.dispose()
  }
})
