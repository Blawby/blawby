import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { applySchema } from './support/schema.ts'

const BASE = 'https://proof.example'
const PASSWORD = 'earnings-local-days-proof-password'

// A business in Bangkok (UTC+7) is paid at 00:30 on 1 March in its own clock, which is 28 February in UTC, and at 23:30 on 28 February.
// Its Performance month and that month's Transactions both put each payment on the business's own day.
test('a month\'s transactions are the payments of the business\'s own days, as its month bucket counts them', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'earnings-local-days', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, ORGANIZATION_CACHE: { type: 'kv' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'earnings-local-days-secret-long', BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE, NUXT_PUBLIC_HELP_URL: `${BASE}/help`,
      STRIPE_SECRET_KEY: 'sk_test_earnings_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only' } as unknown as CloudflareEnv
    const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
    await run("INSERT INTO organization (id, name, slug, subdomain, status, onboarding_status, default_currency, timezone, vertical) VALUES ('org-a', 'Org A', 'org-a', 'org-a', 'active', 'active', 'THB', 'Asia/Bangkok', 'lodging')")
    await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-a-en', 'org-a', 'en', 1, 'published')")
    await run("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('owner', 'owner', 'owner@proof.example', 1, 0, 0)")
    await run("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-credential', 'owner', 'credential', 'owner', ?, 0, 0)", await hashPassword(PASSWORD))
    await run("INSERT INTO member (id, organizationId, userId, role) VALUES ('member-owner', 'org-a', 'owner', 'owner')")
    for (const [id, amount, at] of [['pay-march', 120000, '2026-02-28T17:30:00.000Z'], ['pay-february', 45000, '2026-02-28T16:30:00.000Z']] as const) {
      await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES (?, 'org-a', 'acct_proof', 0, 'booking', 'THB', ?, ?, ?, 0, ?, ?)",
        id, amount, JSON.stringify({ title: 'Stay' }), amount, at, at)
    }
    const app = new H3()
    app.get('/api/dashboard/catalog', catalogRoute)
    const signIn = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password: PASSWORD }, asResponse: true })
    assert.equal(signIn.status, 200)
    const headers = { authorization: `Bearer ${signIn.headers.get('set-auth-token')}`, accept: 'application/json', 'accept-language': 'en' }
    type Document = { rows: Array<{ id: string; label: string; value?: string; to?: string }> }
    const read = async (query: string) => {
      const response = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/catalog?org=org-a&document=true&view=earnings&${query}`, { headers }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, query)
      return await response.json() as Document
    }

    // March's Performance links to March's own days.
    const march = await read('leaf=performance&month=2026-03')
    const link = march.rows.find(row => row.id === 'month-transactions')?.to
    assert.equal(link, '/dashboard/org-a/earnings/transactions?from=2026-03-01&through=2026-03-31')

    // The link's screen lists the payment made at 00:30 on 1 March, and not the one at 23:30 the night before; its total is that payment's.
    const shown = async (from: string, through: string) => {
      const page = await read(`leaf=transactions&from=${from}&through=${through}`)
      return { payments: page.rows.filter(row => row.id.startsWith('pay-')).map(row => [row.id, row.label]), total: page.rows.find(row => row.id === 'total-THB')?.value?.replace(/\s/g, ' ') }
    }
    assert.deepEqual(await shown('2026-03-01', '2026-03-31'), { payments: [['pay-march', 'Paid Mar 1']], total: 'THB 1,200.00' })
    assert.deepEqual(await shown('2026-02-01', '2026-02-28'), { payments: [['pay-february', 'Paid Feb 28']], total: 'THB 450.00' })
  } finally {
    await runtime.dispose()
  }
})
