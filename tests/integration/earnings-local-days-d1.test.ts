import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import paymentsRoute from '../../server/api/dashboard/payments/index.get.ts'
import { applySchema } from './support/schema.ts'
import { OPEN_TERMS_JSON } from './support/booking-terms.ts'

const BASE = 'https://proof.example'
const PASSWORD = 'earnings-local-days-proof-password'

// A business in Bangkok (UTC+7). Its Performance months, its Transactions screen, the screen's pages and totals and its CSV export all file
// each payment on the business's own day, and list the payments the host recorded beside the ones Blawby took.
test('transactions are the money of the business\'s own days, as its months count it, page by page and in the export', async () => {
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
    // One home and a stay at it, which the host's recorded payments are for; the home has no check-in or check-out time, so the stay's boundaries are its days.
    await run("INSERT INTO business_locations (id, organization_id, slug, title, timezone, status) VALUES ('home-place', 'org-a', 'home-place', 'Home place', 'Asia/Bangkok', 'active')")
    await run("INSERT INTO products (kind, id, organization_id, name, slug, created_by, updated_by) VALUES ('stay', 'home', 'org-a', 'Garden house', 'garden-house', 'owner', 'owner')")
    await run("INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('home-night', 'org-a', 'home', 'Night', 'owner', 'owner')")
    await run(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants, status, policy_json, total_minor, currency)
      VALUES ('stay', 'org-a', 'home', 'home-night', 'home-place', '2026-03-10', '2026-03-12', 'Asia/Bangkok', 1, 1, 0, 0, 'confirmed', ?, 90000, 'THB')`, OPEN_TERMS_JSON)
    const pay = (id: string, amount: number, at: string) => run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES (?, 'org-a', 'acct_proof', 0, 'booking', 'THB', ?, ?, ?, 0, ?, ?)",
      id, amount, JSON.stringify({ title: 'Stay' }), amount, at, at)
    const record = (id: string, amount: number, paidOn: string) => run("INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, idempotency_key, created_by) VALUES (?, 'org-a', 'stay', ?, 'THB', 'cash', ?, 'payment', ?, 'owner')",
      id, amount, paidOn, id)
    // 00:30 on 1 March in Bangkok is 28 February in UTC; 23:30 on 28 February is the night before. The host recorded cash on 15 March.
    await pay('pay-march', 120000, '2026-02-28T17:30:00.000Z')
    await pay('pay-february', 45000, '2026-02-28T16:30:00.000Z')
    await record('cash-march', 30000, '2026-03-15')
    // Cash the host gave back on 20 February.
    await record('cash-back', -5000, '2026-02-20')
    // April, read two at a time: 23:50 on 31 March and 00:20 on 1 May (local) are outside it, everything between inside.
    for (const [id, at] of [['a-before', '2026-03-31T16:50:00.000Z'], ['a-first', '2026-03-31T17:10:00.000Z'], ['a-morning', '2026-04-01T03:00:00.000Z'], ['a-tenth', '2026-04-10T05:00:00.000Z'],
      ['a-twentieth', '2026-04-20T05:00:00.000Z'], ['a-last', '2026-04-30T13:00:00.000Z'], ['a-after', '2026-04-30T17:20:00.000Z']] as const) await pay(id, 1000, at)
    await record('cash-april', 2000, '2026-04-15')
    // Paid at a place in Auckland at 00:30 on 1 June there, 19:30 on 31 May in Bangkok: money reports file it on the business's day and month.
    await run("INSERT INTO business_locations (id, organization_id, slug, title, timezone, status) VALUES ('far-place', 'org-a', 'far-place', 'Far place', 'Pacific/Auckland', 'active')")
    await pay('far', 7000, '2026-05-31T12:30:00.000Z')
    await run("UPDATE payments SET location_id = 'far-place' WHERE id = 'far'")

    const app = new H3()
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/dashboard/payments', paymentsRoute)
    const signIn = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password: PASSWORD }, asResponse: true })
    assert.equal(signIn.status, 200)
    const headers = { authorization: `Bearer ${signIn.headers.get('set-auth-token')}`, accept: 'application/json', 'accept-language': 'en' }
    const get = async (path: string) => {
      const response = await app.request(Object.assign(new Request(BASE + path, { headers }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`)
      return response
    }
    type Document = { rows: Array<{ id: string; label: string; group?: string; value?: string; value_detail?: string; summary?: string; lines?: string[]; to?: string }>; cards?: Array<{ id: string; details?: Array<{ link?: { label: string; to: string } }> }>; footer_action?: { id: string; lines?: string[] } }
    const screen = async (query: string) => await (await get(`/api/dashboard/catalog?org=org-a&document=true&view=earnings&${query}`)).json() as Document
    const thb = (value: string | undefined) => value?.replace(/\s/g, ' ')

    // March's Performance links to March's own days, and its total is its card payments (one at 23:50 on the 31st) and the cash the host recorded.
    const march = await screen('leaf=performance&month=2026-03')
    assert.deepEqual(march.cards?.find(card => card.id === 'selected-month')?.details?.[0]?.link, { label: 'View transactions', to: '/dashboard/org-a/earnings/transactions?from=2026-03-01&through=2026-03-31' })
    const performance = await (await get('/api/dashboard/payments?org=org-a&view=performance&year=2026&month=2026-03')).json() as { months: Array<{ month: string; total: number }> }
    assert.equal(performance.months.find(month => month.month === '2026-03')?.total, 151000)
    const ledger = await (await get('/api/dashboard/payments?org=org-a&view=transactions&from=2026-03-01&through=2026-03-31')).json() as { payments: Array<{ id: string; day: string; title: string; starts_at: string | null; ends_at: string | null }> }
    assert.equal(ledger.payments.find(row => row.id === 'pay-march')?.day, '2026-03-01')
    // The recorded cash names the stay it paid for by the stay's own days.
    const cash = ledger.payments.find(row => row.id === 'cash-march')
    assert.deepEqual([cash?.title, cash?.starts_at, cash?.ends_at], ['Garden house', '2026-03-10', '2026-03-12'])

    // The link's screen lists the payment made at 00:30 on 1 March, not the one at 23:30 the night before, and the recorded cash; its total is
    // the Performance month's and the sum of its lines; both stand at the list's foot.
    // A line names its year once the business's own year has moved past it.
    const year = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Bangkok', year: 'numeric' }).format(new Date()) === '2026' ? '' : ', 2026'
    const transactions = async (from: string, through: string) => {
      const page = await screen(`leaf=transactions&from=${from}&through=${through}`)
      return { rows: page.rows.filter(row => row.group === 'transactions').map(row => [row.id, `${row.label} ${row.summary}`, thb(row.value)]), total: page.footer_action?.lines?.map(thb), exported: page.footer_action?.id }
    }
    assert.deepEqual(await transactions('2026-03-01', '2026-03-31'), {
      rows: [['a-before', `Mar 31${year} Paid`, 'THB 10.00'], ['cash-march', `Mar 15${year} Cash`, 'THB 300.00'], ['pay-march', `Mar 1${year} Paid`, 'THB 1,200.00']], total: ['THB 1,510.00'], exported: 'export' })
    // Cash given back is the negative amount the host recorded.
    assert.deepEqual((await transactions('2026-02-01', '2026-02-28')).rows, [['pay-february', `Feb 28${year} Paid`, 'THB 450.00'], ['cash-back', `Feb 20${year} Cash`, '-THB 50.00']])

    assert.deepEqual(await transactions('2026-05-02', '2026-05-31'), { rows: [['far', `May 31${year} Paid`, 'THB 70.00']], total: ['THB 70.00'], exported: 'export' })
    // Through the business's own today, it is listed though the place's date is already tomorrow.
    assert.deepEqual((await transactions('2026-05-31', '2026-05-31')).rows, [['far', `May 31${year} Paid`, 'THB 70.00']])
    assert.deepEqual((await transactions('2026-06-01', '2026-06-30')).rows, [])
    const may = await (await get('/api/dashboard/payments?org=org-a&view=performance&year=2026&month=2026-05')).json() as { months: Array<{ month: string; total: number }> }
    assert.deepEqual([may.months.find(month => month.month === '2026-05')?.total, may.months.find(month => month.month === '2026-06')?.total], [8000, 0])
    const mayLedger = await (await get('/api/dashboard/payments?org=org-a&view=transactions&from=2026-05-31&through=2026-05-31')).json() as { payments: Array<{ id: string; day: string }> }
    assert.deepEqual(mayLedger.payments.map(row => [row.id, row.day]), [['far', '2026-05-31']])

    const farCsv = await (await get('/api/dashboard/payments?org=org-a&view=transactions_export&from=2026-05-02&through=2026-05-31')).text()
    assert.deepEqual(farCsv.split('\n').slice(1).map(line => line.split(',').slice(0, 2).join(',')), ['"2026-05-31","Paid"'])
    assert.equal((await (await get('/api/dashboard/payments?org=org-a&view=transactions_export&from=2026-06-01&through=2026-06-30')).text()).split('\n').length, 1)

    // The released Android app names the period by the UTC midnights its days start on, the last one past it, dates each line by created_at, and refuses the
    // page if a line's refund is more than its payment. It lists Blawby payments alone: not the cash recorded in March or given back in February.
    const released = await (await get('/api/dashboard/payments?org=org-a&view=transactions&from=2026-02-01T00:00:00Z&to=2026-04-01T00:00:00Z')).json() as { payments: Array<{ id: string; created_at: string; captured_amount: number; refunded_amount: number }> }
    assert.deepEqual(released.payments.map(row => [row.id, row.created_at.slice(0, 10)]), [['a-before', '2026-03-31'], ['pay-march', '2026-02-28'], ['pay-february', '2026-02-28']])
    assert.ok(released.payments.every(row => row.captured_amount >= row.refunded_amount && row.refunded_amount >= 0))

    // The export dates each line by the business's day.
    const csv = await (await get('/api/dashboard/payments?org=org-a&view=transactions_export&from=2026-03-01&through=2026-03-31')).text()
    assert.deepEqual(csv.split('\n').slice(1).map(line => line.split(',').slice(0, 2).join(',')), ['"2026-03-31","Paid"', '"2026-03-15","Cash"', '"2026-03-01","Paid"'])

    // April two at a time: every page with a later page is full, the pages together are the month's lines once each, newest first, and the
    // totals are theirs on every page.
    const pages: Array<{ ids: string[]; next: string | null; total: number | undefined }> = []
    let after: string | null = null
    do {
      const query: string = `/api/dashboard/payments?org=org-a&view=transactions&from=2026-04-01&through=2026-04-30&limit=2${after ? '&after=' + encodeURIComponent(after) : ''}`
      const page = await (await get(query)).json() as { payments: Array<{ id: string }>; next_cursor: string | null; totals: Array<{ currency: string; net: number }> }
      pages.push({ ids: page.payments.map(payment => payment.id), next: page.next_cursor, total: page.totals.find(total => total.currency === 'THB')?.net })
      after = page.next_cursor
    } while (after && pages.length < 10)
    assert.deepEqual(pages.map(page => page.ids), [['a-last', 'a-twentieth', 'cash-april'], ['a-tenth', 'a-morning'], ['a-first']])
    for (const page of pages.slice(0, -1)) assert.ok(page.next && page.ids.length >= 2)
    assert.deepEqual(pages.map(page => page.total), [7000, 7000, 7000])
  } finally {
    await runtime.dispose()
  }
})
