import assert from 'node:assert/strict'
import test from 'node:test'
import { CHANNEX_RATE_LIMIT_MAX_WAIT_MS, CHANNEX_RATE_LIMIT_RETRIES, ChannexError, channexRequest, channexRetryAfterMs } from '../../server/integrations/channex/client'

const env = { CHANNEX_BASE_URL: 'https://staging.channex.io/api/v1', CHANNEX_API_KEY: 'test-provider-key' }
// The body Channex sent on the failed 10 AM check-ins.
const limited = (retryAfter: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({
  errors: { code: 'http_too_many_requests', title: 'Too Many Requests', details: { retry_after: retryAfter } },
}), { status: 429, headers })

test('the wait is Channex\'s Retry-After header, else its body retry_after, else one second', () => {
  assert.equal(channexRetryAfterMs(limited(2, { 'retry-after': '3' }), JSON.stringify({ errors: { details: { retry_after: 2 } } })), 3000)
  assert.equal(channexRetryAfterMs(limited(2), JSON.stringify({ errors: { details: { retry_after: 2 } } })), 2000)
  assert.equal(channexRetryAfterMs(new Response('busy', { status: 429 }), 'busy'), 1000)
  assert.equal(channexRetryAfterMs(limited(60), JSON.stringify({ errors: { details: { retry_after: 60 } } })), 60_000)
})

test('a message POST that Channex answers 429 is sent again after the wait it asked for', async (t) => {
  const waits: number[] = []
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
    calls += 1
    assert.equal(init.method, 'POST')
    return calls === 1 ? limited(2) : Response.json({ data: { id: 'message', type: 'message' } })
  })
  const body = await channexRequest(env, '/message_threads/thread/messages', 'POST', { message: { message: 'Check-in' } }, async (ms) => { waits.push(ms) })
  assert.deepEqual(body, { data: { id: 'message', type: 'message' } })
  assert.equal(calls, 2)
  assert.deepEqual(waits, [2000])
})

test('a call still rate-limited after every retry fails with Channex\'s 429', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls += 1; return limited(1) })
  await assert.rejects(channexRequest(env, '/message_threads/thread', 'GET', undefined, async () => {}),
    (error: unknown) => error instanceof ChannexError && error.providerStatus === 429)
  assert.equal(calls, CHANNEX_RATE_LIMIT_RETRIES + 1)
})

test('any other provider failure is not retried', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls += 1; return new Response('{"errors":{}}', { status: 500 }) })
  await assert.rejects(channexRequest(env, '/message_threads/thread', 'GET', undefined, async () => { throw new Error('no wait expected') }), { providerStatus: 500 })
  assert.equal(calls, 1)
})

test('a 429 asking for a wait longer than the cap throws at once, for ari.ts to queue', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls += 1; return limited(CHANNEX_RATE_LIMIT_MAX_WAIT_MS / 1000 + 30) })
  await assert.rejects(channexRequest(env, '/restrictions', 'POST', { values: [] }, async () => { throw new Error('no wait expected') }), { providerStatus: 429 })
  assert.equal(calls, 1)
})
