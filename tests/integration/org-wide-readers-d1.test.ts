import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import authorizationRoute from '../../server/api/dashboard/payments/authorization.get.ts'
import invitationsRoute from '../../server/api/dashboard/members/invitations.get.ts'
import scheduledRoute from '../../server/api/dashboard/scheduled-guest-messages/index.get.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import { applySchema } from './support/schema.ts'

const BASE = 'https://proof.example'
const PASSWORD = 'org-wide-readers-proof-password'
const catalog = (query: string) => `/api/dashboard/catalog?org=org-a&document=true&${query}`

// Each page as the owner and as a member whose role reaches only their own work are answered, as before the pages joined the page's one batch:
// connections, money and settings are the whole workspace's (404, or 403 where the page names the permission); tasks, a team conversation,
// one's own scheduled replies and one's own calendar settings are the member's too. 
const ANSWERED: Record<string, [owner: number, member: number]> = {
  [catalog('view=integration&provider=facebook')]: [200, 404],
  [catalog('view=integration&provider=google-ads')]: [200, 404],
  [catalog('view=integration&provider=google-maps')]: [200, 404],
  [catalog('view=integration&provider=airbnb')]: [200, 404],
  [catalog('view=integration&provider=vrbo')]: [200, 404],
  [catalog('view=integrations&plan=all')]: [200, 404],
  '/api/dashboard/integrations/rows?org=org-a&provider=facebook': [200, 404],
  '/api/dashboard/integrations/rows?org=org-a&provider=vrbo': [200, 404],
  [catalog('view=earnings&leaf=index')]: [200, 403],
  [catalog('view=earnings&leaf=refunds')]: [200, 404],
  [catalog('view=earnings&leaf=transactions')]: [200, 404],
  [catalog('view=earnings&leaf=refund-approval&id=auth-1')]: [200, 404],
  '/api/dashboard/payments/authorization?org=org-a&id=auth-1': [200, 404],
  [catalog('view=billing&leaf=index')]: [200, 403],
  [catalog('view=billing&leaf=change')]: [404, 403],
  [catalog('view=payments&leaf=index')]: [200, 403],
  [catalog('view=shipping&leaf=index')]: [200, 404],
  [catalog('view=tasks')]: [200, 200],
  [catalog('view=team-conversation')]: [200, 200],
  '/api/dashboard/members/invitations?org=org-a': [200, 403],
  '/api/dashboard/scheduled-guest-messages?path=%2Fdashboard%2Forg-a%2Fmessages%2Fscheduled': [200, 200],
  '/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fcalendar%2Fsettings': [200, 200],
}

test('a member whose role reaches only their own work is refused the workspace-wide pages the owner reads', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'org-wide-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, ORGANIZATION_CACHE: { type: 'kv' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'org-wide-proof-secret-long-enough', BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE,
      STRIPE_SECRET_KEY: 'sk_test_org_wide_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', CHANNEX_VRBO_ENABLED: 'true' } as unknown as CloudflareEnv
    const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
    await run("INSERT INTO organization (id, name, slug, subdomain, status, onboarding_status, default_currency, timezone, vertical) VALUES ('org-a', 'Org A', 'org-a', 'org-a', 'active', 'active', 'USD', 'UTC', 'lodging')")
    await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-a-en', 'org-a', 'en', 1, 'published')")
    for (const [user, role] of [['owner', 'owner'], ['staff', 'member']] as const) {
      await run('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)', user, user, `${user}@proof.example`)
      await run('INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, \'credential\', ?, ?, 0, 0)', `${user}-credential`, user, user, await hashPassword(PASSWORD))
      await run('INSERT INTO member (id, organizationId, userId, role) VALUES (?, \'org-a\', ?, ?)', `member-${user}`, user, role)
    }
    // A payment of 100.00 with 30.00 refunded and 20.00 on its way back, and the owner asked to approve refunding the rest.
    await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES ('pay-1', 'org-a', 'acct_proof', 0, 'booking', 'USD', 10000, ?, 10000, 3000, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')", JSON.stringify({ title: 'Stay' }))
    for (const [id, amount, state] of [['refund-1', 3000, 'succeeded'], ['refund-2', 2000, 'pending'], ['refund-3', 1000, 'failed']] as const) {
      await run("INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at) VALUES (?, 'pay-1', ?, ?, 'requested_by_customer', ?, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')", id, id, amount, state)
    }
    await run("INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at) VALUES ('auth-1', 'org-a', 'owner', 'pay-1', 'refund', NULL, '2999-01-01T00:00:00.000Z')")
    const app = new H3()
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/dashboard/payments/authorization', authorizationRoute)
    app.get('/api/dashboard/members/invitations', invitationsRoute)
    app.get('/api/dashboard/scheduled-guest-messages', scheduledRoute)
    app.get('/api/dashboard/bookings/calendar', calendarRoute)
    const rows = new URL('../../server/api/dashboard/integrations/rows.get.ts', import.meta.url)
    if (existsSync(rows)) app.get('/api/dashboard/integrations/rows', (await import(rows.href)).default)
    const bearer = async (email: string) => {
      const signIn = await createAuth(env).api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true })
      assert.equal(signIn.status, 200)
      return { authorization: `Bearer ${signIn.headers.get('set-auth-token')}`, accept: 'application/json', 'accept-language': 'en' }
    }
    const [owner, staff] = [await bearer('owner@proof.example'), await bearer('staff@proof.example')]
    const status = async (path: string, headers: Record<string, string>) =>
      (await app.request(Object.assign(new Request(BASE + path, { headers }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))).status
    const answered: Record<string, [number, number]> = {}
    for (const path of Object.keys(ANSWERED)) answered[path] = [await status(path, owner), await status(path, staff)]
    if (process.env.PRINT_STATUSES) console.log(JSON.stringify(answered, null, 1))
    assert.deepEqual(answered, ANSWERED)
    // The released apps decode the approval's keys as they were; the rest of the charge is what neither a succeeded nor a pending refund took back.
    const approval = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/payments/authorization?org=org-a&id=auth-1`, { headers: owner }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.deepEqual(await approval.json(), { id: 'auth-1', action: 'refund', amount: 5000, note: null, payment_id: 'pay-1', expires_at: '2999-01-01T00:00:00.000Z', currency: 'USD', subject_type: 'booking', subject_id: null })
  } finally {
    await runtime.dispose()
  }
})
