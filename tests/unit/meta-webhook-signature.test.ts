import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { verifyMetaWebhookSignature } from '../../server/utils/meta-graph.ts'

// The one check every Meta webhook (Instagram, Page, WhatsApp) passes before its body is read.
test('a Meta webhook is accepted only with the HMAC of its exact body under the app secret', async () => {
  const secret = 'app-secret'
  const body = JSON.stringify({ object: 'instagram', entry: [{ id: '1784', time: 1765180800 }] })
  const header = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

  assert.equal(await verifyMetaWebhookSignature(body, header, secret), true)
  assert.equal(await verifyMetaWebhookSignature(body, header.toUpperCase().replace('SHA256=', 'sha256='), secret), true)
  assert.equal(await verifyMetaWebhookSignature(`${body} `, header, secret), false)
  assert.equal(await verifyMetaWebhookSignature(body, header, 'another-secret'), false)
  assert.equal(await verifyMetaWebhookSignature(body, '', secret), false)
  assert.equal(await verifyMetaWebhookSignature(body, header.slice(7), secret), false)
  assert.equal(await verifyMetaWebhookSignature(body, `sha1=${header.slice(7)}`, secret), false)
  assert.equal(await verifyMetaWebhookSignature(body, `${header}00`, secret), false)
  assert.equal(await verifyMetaWebhookSignature(body, 'sha256=not-hex', secret), false)
})
