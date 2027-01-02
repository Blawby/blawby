import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureChannexWebhooks } from '../../server/integrations/channex/webhooks'

// The events whose handler changes what a screen shows.
const MASK = ['booking', 'non_acked_booking', 'message', 'message_thread_booking_assigned', 'inquiry', 'alteration_request', 'review', 'updated_review',
  'activate_channel', 'deactivate_channel', 'channel_removal_warning'].join(';')

const env = { CHANNEX_BASE_URL: 'https://staging.channex.io/api/v1', CHANNEX_API_KEY: 'test-provider-key' }
const target = { origin: 'https://staging.blawby.com', secret: 'webhook-secret' }
const callback = 'https://staging.blawby.com/api/integrations/channex/webhook'

// An account can have both a global and a property callback at the same URL.
function listed(withGlobal = true): Array<Record<string, unknown>> {
  const attributes = {
    callback_url: callback, event_mask: 'booking;ari;message;message_thread_booking_assigned;sync_error;sync_warning',
    headers: { 'x-channex-webhook-secret': 'webhook-secret' }, request_params: null, is_active: true, send_data: true,
  }
  return [
    ...withGlobal ? [{ id: 'global-1', type: 'webhook', attributes: { ...attributes, is_global: true } }] : [],
    { id: 'property-hook', type: 'webhook', attributes: { ...attributes, is_global: false },
      relationships: { property: { data: { id: 'property-1', type: 'property' } } } },
  ]
}

function fakeChannex(webhooks: Array<Record<string, unknown>>) {
  const writes: Array<{ method: string; path: string; body: { webhook: Record<string, unknown> } }> = []
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/api/v1', '')
    assert.equal(new Headers(init.headers).get('user-api-key'), 'test-provider-key')
    if ((init.method ?? 'GET') === 'GET' && path === '/webhooks') return Response.json({ data: webhooks, meta: { total: webhooks.length, page: 1, limit: 100 } })
    const body = JSON.parse(String(init.body)) as { webhook: Record<string, unknown> }
    writes.push({ method: init.method!, path, body })
    const { property_id: propertyId, ...attributes } = body.webhook
    const row = { id: path === '/webhooks' ? 'hook-new' : path.split('/').pop(), type: 'webhook', attributes,
      relationships: propertyId ? { property: { data: { id: propertyId, type: 'property' } } } : {} }
    if (init.method === 'POST') webhooks.push(row)
    else webhooks.splice(webhooks.findIndex(webhook => webhook.id === row.id), 1, row)
    return Response.json({ data: row }, { status: init.method === 'POST' ? 201 : 200 })
  }
  return { writes, fetch }
}

async function withFetch<T>(fake: { fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response> }, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch
  globalThis.fetch = fake.fetch as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = real
  }
}

test('the global callback and the active property override are brought into line and left alone', async () => {
  const rows = listed()
  const inactive = { ...rows[1]!, id: 'inactive-hook', attributes: { ...rows[1]!.attributes as object, is_active: false } }
  const channex = fakeChannex([...rows, inactive])
  await withFetch(channex, async () => {
    const mismatch = `event_mask is "booking;ari;message;message_thread_booking_assigned;sync_error;sync_warning", needs "${MASK}"`
    assert.deepEqual(await ensureChannexWebhooks(env, target, false), [
      { propertyId: null, action: 'would_update', id: 'global-1', differences: [mismatch] },
      { propertyId: 'property-1', action: 'would_update', id: 'property-hook', differences: [mismatch] },
    ])
    assert.deepEqual(channex.writes, [])
    await ensureChannexWebhooks(env, target, true)
    const shared = { callback_url: callback, event_mask: MASK, headers: { 'x-channex-webhook-secret': 'webhook-secret' }, request_params: {}, is_active: true, send_data: true }
    assert.deepEqual(channex.writes, [
      { method: 'PUT', path: '/webhooks/global-1', body: { webhook: { ...shared, property_id: null, is_global: true } } },
      { method: 'PUT', path: '/webhooks/property-hook', body: { webhook: { ...shared, property_id: 'property-1', is_global: false } } },
    ])
    assert.deepEqual(await ensureChannexWebhooks(env, target, true), [
      { propertyId: null, action: 'unchanged', id: 'global-1', differences: [] },
      { propertyId: 'property-1', action: 'unchanged', id: 'property-hook', differences: [] },
    ])
    assert.equal(channex.writes.length, 2)
  })
})

test('the webhook diff names a wrong secret without echoing it', async () => {
  const channex = fakeChannex(listed())
  await withFetch(channex, async () => {
    const report = await ensureChannexWebhooks(env, { ...target, secret: 'rotated-secret' }, false)
    assert.deepEqual(report.map(entry => [entry.propertyId, entry.action]), [[null, 'would_update'], ['property-1', 'would_update']])
    for (const entry of report) assert.deepEqual(entry.differences.slice(-1), ['x-channex-webhook-secret does not match CHANNEX_WEBHOOK_SECRET'])
    assert.doesNotMatch(JSON.stringify(report), /rotated-secret|webhook-secret"/)
  })
})

test('a property callback does not stand in for the global webhook', async () => {
  const channex = fakeChannex(listed(false))
  await withFetch(channex, async () => {
    const [before] = await ensureChannexWebhooks(env, target, false)
    assert.deepEqual(before, { propertyId: null, action: 'would_create', id: null, differences: ['no webhook'] })
    const [after] = await ensureChannexWebhooks(env, target, true)
    assert.deepEqual(after, { propertyId: null, action: 'created', id: 'hook-new', differences: ['no webhook'] })
    assert.deepEqual(channex.writes[0], { method: 'POST', path: '/webhooks', body: { webhook: {
      callback_url: callback, event_mask: MASK, property_id: null, is_global: true,
      headers: { 'x-channex-webhook-secret': 'webhook-secret' }, request_params: {}, is_active: true, send_data: true,
    } } })
    const [verified] = await ensureChannexWebhooks(env, target, false)
    assert.deepEqual(verified, { propertyId: null, action: 'unchanged', id: 'hook-new', differences: [] })
  })
})

test('two active webhooks for the same callback and scope are refused', async () => {
  const webhooks = listed()
  webhooks.push({ ...webhooks[0]!, id: 'global-2' })
  await withFetch(fakeChannex(webhooks), async () => {
    await assert.rejects(ensureChannexWebhooks(env, target, true), /2 webhooks for .* \(global\): global-1, global-2/)
  })
})

test('an account that sends events to another environment is refused before any write', async () => {
  const webhooks = listed(false)
  webhooks.push({ id: 'production-hook', type: 'webhook', attributes: { ...webhooks[0]!.attributes as object, is_global: true, callback_url: 'https://blawby.com/api/integrations/channex/webhook' } })
  const channex = fakeChannex(webhooks)
  await withFetch(channex, async () => {
    for (const apply of [false, true]) {
      await assert.rejects(ensureChannexWebhooks(env, target, apply), /also sends events to https:\/\/blawby\.com\/api\/integrations\/channex\/webhook \(webhooks production-hook\)/)
    }
    assert.deepEqual(channex.writes, [])
  })
})
