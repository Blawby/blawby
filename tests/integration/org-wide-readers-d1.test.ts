import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import authorizationRoute from '../../server/api/dashboard/payments/authorization.get.ts'
import paymentsRoute from '../../server/api/dashboard/payments/index.get.ts'
import menuRoute from '../../server/api/dashboard/menu.get.ts'
import invitationsRoute from '../../server/api/dashboard/members/invitations.get.ts'
import scheduledRoute from '../../server/api/dashboard/scheduled-guest-messages/index.get.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import integrationRowsRoute from '../../server/api/dashboard/integrations/rows.get.ts'
import todayRoute from '../../server/api/dashboard/today.get.ts'
import discardDraftRoute from '../../server/api/dashboard/onboarding/drafts/active.delete.ts'
import { applySchema } from './support/schema.ts'
import { OPEN_TERMS_JSON } from './support/booking-terms.ts'
import { formatCalendarRange } from '../../utils/timezone.ts'
import { PAYMENTS_FEE_TERMS_VERSION } from '../../shared/billing-model.ts'

const BASE = 'https://proof.example'
const PASSWORD = 'org-wide-readers-proof-password'
// A column's swatch colours, which the presentation owns.
const pick = (column: object) => Object.fromEntries(Object.entries(column).filter(([key]) => key === 'light' || key === 'dark'))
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
  [catalog('view=integrations&category=channels')]: [200, 404],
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
  '/api/dashboard/today?org=org-a&document=true&view=tasks': [200, 200],
  [catalog('view=team-conversation')]: [200, 200],
  '/api/dashboard/members/invitations?org=org-a': [200, 403],
  '/api/dashboard/scheduled-guest-messages?path=%2Fdashboard%2Forg-a%2Fmessages%2Fscheduled': [200, 200],
  '/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fcalendar%2Fsettings': [200, 200],
  '/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fintegrations%2Fgoogle-calendar': [200, 404],
}

// What the owner sees on each page: its title, and a line it shows or its empty state where it has one.
const SHOWN: Record<string, [title: string, line?: string]> = {
  [catalog('view=integration&provider=facebook')]: ['Facebook', 'Upgrade to Growth'],
  [catalog('view=integration&provider=google-ads')]: ['Google Ads', 'Connect Google Ads'],
  [catalog('view=integration&provider=google-maps')]: ['Google Maps sync', 'Add a location first, then connect it to its Google Maps place.'],
  [catalog('view=integration&provider=airbnb')]: ['Airbnb sync', 'Manage homes'],
  [catalog('view=integration&provider=vrbo')]: ['Vrbo sync', 'Upgrade to Business'],
  [catalog('view=integrations&category=channels')]: ['Connections', 'Airbnb sync'],
  [catalog('view=earnings&leaf=index')]: ['Earnings', 'Confirmed booking value'],
  // Its rows are checked by id below.
  [catalog('view=earnings&leaf=refunds')]: ['Refunds and disputes'],
  [catalog('view=earnings&leaf=transactions')]: ['Transactions', 'No transactions in this period.'],
  [catalog('view=earnings&leaf=refund-approval&id=auth-1')]: ['Approve refund'],
  [catalog('view=billing&leaf=index')]: ['Plan and billing'],
  [catalog('view=payments&leaf=index')]: ['Payments', 'Accept online payments'],
  [catalog('view=shipping&leaf=index')]: ['Shipping and pickup', 'No shipping zones yet'],
  '/api/dashboard/today?org=org-a&document=true&view=tasks': ['Tasks', 'No tasks here.'],
  [catalog('view=team-conversation')]: ['Message your team'],
  '/api/dashboard/members/invitations?org=org-a': ['Invite a team member'],
  '/api/dashboard/scheduled-guest-messages?path=%2Fdashboard%2Forg-a%2Fmessages%2Fscheduled': ['Sent and upcoming'],
  '/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fcalendar%2Fsettings': ['Settings', 'Availability'],
  '/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fintegrations%2Fgoogle-calendar': ['Google Calendar sync', 'Never get double-booked'],
}

test('a member whose role reaches only their own work is refused the workspace-wide pages the owner reads', async (t) => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'org-wide-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, ORGANIZATION_CACHE: { type: 'kv' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'org-wide-proof-secret-long-enough', BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE, NUXT_PUBLIC_HELP_URL: `${BASE}/help`,
      STRIPE_SECRET_KEY: 'sk_test_org_wide_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', CHANNEX_VRBO_ENABLED: 'true' } as unknown as CloudflareEnv
    const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
    await run("INSERT INTO organization (id, name, slug, subdomain, status, onboarding_status, default_currency, timezone, vertical) VALUES ('org-a', 'Org A', 'org-a', 'org-a', 'active', 'active', 'USD', 'UTC', 'lodging')")
    await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-a-en', 'org-a', 'en', 1, 'published')")
    for (const [user, role] of [['owner', 'owner'], ['staff', 'member']] as const) {
      await run('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)', user, user, `${user}@proof.example`)
      await run('INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, \'credential\', ?, ?, 0, 0)', `${user}-credential`, user, user, await hashPassword(PASSWORD))
      await run('INSERT INTO member (id, organizationId, userId, role) VALUES (?, \'org-a\', ?, ?)', `member-${user}`, user, role)
    }
    // A payment of 100.00 with 30.00 refunded, 20.00 on its way back and 5.00 being asked of Stripe, and the owner asked to approve refunding the rest.
    await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES ('pay-1', 'org-a', 'acct_proof', 0, 'booking', 'USD', 10000, ?, 10000, 3000, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')", JSON.stringify({ title: 'Stay' }))
    for (const [id, amount, state] of [['refund-1', 3000, 'succeeded'], ['refund-2', 2000, 'pending'], ['refund-3', 1000, 'failed'], ['refund-4', 500, 'creating'], ['refund-5', 700, 'canceled']] as const) {
      await run("INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at) VALUES (?, 'pay-1', ?, ?, 'requested_by_customer', ?, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')", id, id, amount, state)
    }
    await run("INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at) VALUES ('auth-1', 'org-a', 'owner', 'pay-1', 'refund', NULL, '2999-01-01T00:00:00.000Z')")
    const app = new H3()
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/dashboard/payments/authorization', authorizationRoute)
    app.get('/api/dashboard/payments', paymentsRoute)
    app.get('/api/dashboard/menu', menuRoute)
    app.get('/api/dashboard/members/invitations', invitationsRoute)
    app.get('/api/dashboard/scheduled-guest-messages', scheduledRoute)
    app.get('/api/dashboard/bookings/calendar', calendarRoute)
    app.get('/api/dashboard/integrations/rows', integrationRowsRoute)
    app.get('/api/dashboard/today', todayRoute)
    app.delete('/api/dashboard/onboarding/drafts/active', discardDraftRoute)
    const bearer = async (email: string) => {
      const signIn = await createAuth(env).api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true })
      assert.equal(signIn.status, 200)
      return { authorization: `Bearer ${signIn.headers.get('set-auth-token')}`, accept: 'application/json', 'accept-language': 'en' }
    }
    const [owner, staff] = [await bearer('owner@proof.example'), await bearer('staff@proof.example')]
    const read = async (path: string, headers: Record<string, string>) => {
      const response = await app.request(Object.assign(new Request(BASE + path, { headers }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    const answered: Record<string, [number, number]> = {}
    const shown: Record<string, Record<string, unknown>> = {}
    for (const path of Object.keys(ANSWERED)) {
      const [asOwner, asStaff] = [await read(path, owner), await read(path, staff)]
      answered[path] = [asOwner.status, asStaff.status]
      if (asOwner.status === 200) shown[path] = asOwner.body
    }
    assert.deepEqual(answered, ANSWERED)
    // Every refund of the payment is listed, the one still being asked of Stripe included; only money that is the buyer's again, or on its way, is negative.
    assert.deepEqual((shown[catalog('view=earnings&leaf=refunds')]!.rows as Array<{ id: string; group?: string; value?: string }>).filter(row => row.group === 'refunds').map(row => [row.id, row.value]).sort(),
      [['refund-1', '-$30.00'], ['refund-2', '-$20.00'], ['refund-3', '$10.00'], ['refund-4', '$5.00'], ['refund-5', '$7.00']])

    // With nothing owed, Earnings has no Payments to collect group at all.
    assert.equal((shown[catalog('view=earnings&leaf=index')]!.groups as Array<{ id: string }>).some(group => group.id === 'to-collect'), false)
    // A stay that began ten days ago with nothing paid owes its total: Earnings lists it under Payments to collect for the owner,
    // and a cleaner, who may not see who owes, is refused Earnings itself.
    const began = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)
    await run("INSERT INTO business_locations (id, organization_id, slug, title, timezone, status) VALUES ('home-place', 'org-a', 'home-place', 'Home place', 'UTC', 'active')")
    await run("INSERT INTO products (kind, id, organization_id, name, slug, created_by, updated_by) VALUES ('stay', 'home', 'org-a', 'Garden house', 'garden-house', 'owner', 'owner')")
    await run("INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_by, updated_by) VALUES ('org-a', 'home', 'home-place', 1, 1, 'owner', 'owner')")
    await run("INSERT INTO product_stay_configs (product_id, organization_id, location_id, internal_name, created_by, updated_by) VALUES ('home', 'org-a', 'home-place', 'Garden house', 'owner', 'owner')")
    await run("INSERT INTO product_booking_configs (product_id, organization_id, unit, default_capacity, min_nights, check_in_time, held_online, scheduling_mode, confirmation_mode, created_by, updated_by) VALUES ('home', 'org-a', 'nights', 4, 1, '15:00', 0, 'business', 'instant', 'owner', 'owner')")
    await run("INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('home-night', 'org-a', 'home', 'Night', 'owner', 'owner')")
    await run(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants, status, policy_json, total_minor, currency)
      VALUES ('owed-stay', 'org-a', 'home', 'home-night', 'home-place', ?, ?, 'UTC', 1, 1, 0, 0, 'confirmed', ?, 45000, 'USD')`, `${began}T15:00:00.000Z`, new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), OPEN_TERMS_JSON)
    await run('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (\'cleaner\', \'cleaner\', \'cleaner@proof.example\', 1, 0, 0)')
    await run("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('cleaner-credential', 'cleaner', 'credential', 'cleaner', ?, 0, 0)", await hashPassword(PASSWORD))
    await run("INSERT INTO member (id, organizationId, userId, role) VALUES ('member-cleaner', 'org-a', 'cleaner', 'cleaner')")
    const earnings = await read(catalog('view=earnings&leaf=index'), owner)
    assert.equal(earnings.status, 200)
    const page = earnings.body as { groups: Array<{ id: string; label: string }>; rows: Array<{ id: string; group?: string; summary?: string; value?: string; to?: string }> }
    assert.deepEqual(page.groups.find(group => group.id === 'to-collect'), { id: 'to-collect', label: 'Payments to collect' })
    assert.deepEqual(page.rows.filter(row => row.group === 'to-collect').map(row => [row.id, row.summary, row.value, row.to]), [['to-collect-owed-stay', `Balance · since ${new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(began))}`, '$450.00', '/dashboard/org-a/bookings/owed-stay']])
    assert.equal((await read(catalog('view=earnings&leaf=index'), await bearer('cleaner@proof.example'))).status, 403)
    // What the owner is answered is the page itself: its title and a line it shows, or its empty state.
    for (const [path, body] of Object.entries(shown)) {
      // A provider's rows for a workspace that has not connected it are none; the list itself is the answer.
      if (path.includes('/integrations/rows')) { assert.deepEqual(body, { rows: [] }, path); continue }
      // The approval's body is checked whole below.
      if (path.includes('/payments/authorization')) continue
      // The scheduled messages screen and the task list come inside their session.
      const page = (body.screen ?? body) as { title?: string; empty_title?: string; rows?: Array<{ label?: string }>; layout?: { body: { children: Array<{ children?: Array<{ text?: string }> }> } } }
      const [title, line] = SHOWN[path]!
      assert.equal(page.title, title, path)
      if (line) assert.ok(page.empty_title === line || page.rows?.some(row => row.label === line) || page.layout?.body.children.at(-1)!.children?.some(node => node.text === line), `${path} shows ${line}`)
    }
    const [plan] = shown[catalog('view=billing&leaf=index')]!.cards as unknown[]
    assert.partialDeepStrictEqual(plan, {
      id: 'plan', label: 'Basic', eyebrow: 'Current plan', value: 'Free', card_style: 'offer',
      open_label: 'Choose a plan', to: '/dashboard/org-a/billing/upgrade',
    })
    const ending = '2035-09-10T00:00:00.000Z'
    await run("UPDATE organization SET stripeCustomerId = 'cus_proof' WHERE id = 'org-a'")
    await run(`INSERT INTO subscription (id, referenceId, plan, status, stripeCustomerId, stripeSubscriptionId, periodEnd, cancelAt)
      VALUES ('growth-plan', 'org-a', 'growth', 'active', 'cus_proof', 'sub_proof', ?, ?)`,
    Date.parse('2035-09-30T00:00:00.000Z') / 1000, Date.parse(ending) / 1000)
    const pendingBilling = await read(catalog('view=billing&leaf=index'), owner)
    assert.equal(pendingBilling.status, 200)
    assert.partialDeepStrictEqual((pendingBilling.body.cards as unknown[])[0], {
      id: 'plan', label: 'Growth', lines: ['Ends on Sep 10, 2035'],
      open_label: 'Keep Growth', action: { kind: 'restore_subscription', label: 'Keep Growth' },
    })
    // A workspace without the plan shows its owner what Google Calendar sync brings, the plan it comes with at that plan's price, and the upgrade.
    assert.deepEqual((shown['/api/dashboard/bookings/calendar?org=org-a&view=settings&path=%2Fdashboard%2Forg-a%2Fintegrations%2Fgoogle-calendar']!.rows as unknown[])[0], {
      id: 'calendar_sync', label: 'Never get double-booked', summary: 'Google Calendar sync comes with Business.', card_style: 'offer',
      image: '/images/empty-states/calendar.webp', image_fit: 'contain', image_size: 80,
      dialog: {
        title: 'How Google Calendar sync works',
        steps: [
          { label: 'Connect your calendar', detail: 'Each team member connects Google once. Only busy times are read, never what an event is.', icon: 'i-lucide-calendar', symbol: 'calendar' },
          { label: 'Busy means booked out', detail: 'Clients only see times when the right person is actually free.', icon: 'i-lucide-circle-check', symbol: 'checkmark.circle' },
          { label: 'Bookings land on your calendar', detail: 'Every new booking appears in Google. Move it there and it moves here, and your client is told.', icon: 'i-lucide-refresh-cw', symbol: 'arrow.clockwise' },
        ],
        action: { label: 'Upgrade to Business', to: '/dashboard/org-a/billing/upgrade?plan=business', native: 'billing' },
        price_line: 'Business is $149 per month. Change or cancel from Plan and billing.',
      },
    })
    // The invitation form asks for the email and the role.
    const invite = shown['/api/dashboard/members/invitations?org=org-a']!.fields as Array<{ key: string; kind: string }>
    assert.deepEqual(invite.map(field => [field.key, field.kind]), [['email', 'email'], ['role', 'tags']])
    await t.test('a refund of a payment with no booking or paying account names neither, and reads that one payment', async () => {
      // The released apps decode the approval's keys as they were, beside who paid and what for; the rest of the charge is what no refund that is under way or done took back.
      const approval = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/payments/authorization?org=org-a&id=auth-1`, { headers: owner }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.deepEqual(await approval.json(), { id: 'auth-1', action: 'refund', amount: 4500, note: null, payment_id: 'pay-1', expires_at: '2999-01-01T00:00:00.000Z', currency: 'USD', subject_type: 'booking', subject_id: null,
        title: 'Stay', buyer_name: null, starts_at: null, ends_at: null, timezone: null, payments: [{ id: 'pay-1', amount: 4500, created_at: '2026-12-01T00:00:00.000Z' }] })
    })
    await t.test('a booked stay\'s approval names the paying account and the stay, and cancelling it reads every payment it refunds', async () => {
      // A refund of a booked stay names the account that paid and the stay; cancelling that booking refunds every payment still holding money on it,
      // so its approval reads each one and their total.
      const stay = await db.prepare("SELECT starts_at, ends_at FROM bookings WHERE id = 'owed-stay'").first<{ starts_at: string; ends_at: string }>()
      await run("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('payer', 'Dana Payer', 'payer@proof.example', 1, 0, 0)")
      for (const [id, captured, refunded, at] of [['pay-2', 20000, 0, '2026-12-03T00:00:00.000Z'], ['pay-3', 15000, 5000, '2026-12-04T00:00:00.000Z']] as const) {
        await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, buyer_user_id, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES (?, 'org-a', 'acct_proof', 0, 'booking', 'owed-stay', 'payer', 'USD', ?, ?, ?, ?, ?, ?)",
          id, captured, JSON.stringify({ title: 'Garden house', fee_terms_version: id === 'pay-3' ? PAYMENTS_FEE_TERMS_VERSION : '2026-12-21' }), captured, refunded, at, at)
      }
      await run(`INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at) VALUES
        ('auth-2', 'org-a', 'owner', 'pay-2', 'refund', NULL, '2999-01-01T00:00:00.000Z'),
        ('auth-3', 'org-a', 'owner', 'pay-2', 'cancel_booking', NULL, '2999-01-01T00:00:00.000Z'),
        ('auth-4', 'org-a', 'owner', 'pay-3', 'refund', 10000, '2999-01-01T00:00:00.000Z')`)
      const authorization = async (id: string) => (await app.request(Object.assign(new Request(`${BASE}/api/dashboard/payments/authorization?org=org-a&id=${id}`, { headers: owner }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))).json()
      const booked = { note: null, payment_id: 'pay-2', expires_at: '2999-01-01T00:00:00.000Z', currency: 'USD', subject_type: 'booking', subject_id: 'owed-stay',
        title: 'Garden house', buyer_name: 'Dana Payer', starts_at: stay!.starts_at, ends_at: stay!.ends_at, timezone: 'UTC' }
      assert.deepEqual(await authorization('auth-2'), { id: 'auth-2', action: 'refund', amount: 20000, ...booked, payments: [{ id: 'pay-2', amount: 20000, created_at: '2026-12-03T00:00:00.000Z' }] })
      assert.deepEqual(await authorization('auth-3'), { id: 'auth-3', action: 'cancel_booking', amount: 30000, ...booked,
        payments: [{ id: 'pay-2', amount: 20000, created_at: '2026-12-03T00:00:00.000Z' }, { id: 'pay-3', amount: 10000, created_at: '2026-12-04T00:00:00.000Z' }] })
      const refundSheet = async (id: string) => (await read(catalog(`view=earnings&leaf=refund-approval&id=${id}`), owner)).body as { lead: string; rows: Array<{ id: string; label: string; value?: string }>; cancel_label: string }
      const [oldPayment, sheet, revisedPayment] = await Promise.all([refundSheet('auth-2'), refundSheet('auth-3'), refundSheet('auth-4')])
      const feeDisclosure = (document: Awaited<ReturnType<typeof refundSheet>>) => document.rows.find(row => row.id === 'balance')?.label
      assert.equal(feeDisclosure(oldPayment), 'The refund comes from your Stripe balance. Blawby Payments fees aren’t returned after a refund or dispute.')
      for (const document of [sheet, revisedPayment]) {
        assert.equal(feeDisclosure(document), 'The refunds come from your Stripe balance. Blawby returns its proportional fee on payments covered by the revised payment terms.')
      }
      assert.equal(sheet.lead, 'Cancel the booking and refund $300.00?')
      assert.deepEqual(sheet.rows.filter(row => row.id !== 'balance' && !row.id.startsWith('help')).map(row => [row.label, row.value]), [
        ['To', 'Dana Payer'], ['For', `Garden house · ${formatCalendarRange(stay!.starts_at.slice(0, 10), stay!.ends_at.slice(0, 10), 'en')}`], ['Dec 3, 2026', '$200.00'], ['Dec 4, 2026', '$100.00']])
      assert.equal(sheet.cancel_label, 'Cancel')
    })
    await t.test('a payment with no named paying account names the guest its reservation carries', async () => {
      // An anonymous checkout's account carries a placeholder, and a channel reservation's payment has no account: each is named by its stay's guest.
      await run("INSERT INTO user (id, name, email, emailVerified, isAnonymous, createdAt, updatedAt) VALUES ('anon', 'Anonymous', 'temp-anon@proof.example', 0, 1, 0, 0)")
      for (const [booking, payment, buyer, guest] of [['anon-stay', 'pay-anon', 'anon', 'Ari Guest'], ['channel-stay', 'pay-channel', null, 'Cam Channel']] as const) {
        await run(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants, status, policy_json, total_minor, currency)
          VALUES (?, 'org-a', 'home', 'home-night', 'home-place', '2026-12-10T15:00:00.000Z', '2026-12-12', 'UTC', 1, 1, 0, 0, 'confirmed', ?, 10000, 'USD')`, booking, OPEN_TERMS_JSON)
        await run("INSERT INTO conversations (id, organization_id, kind, booking_id, payload_json, last_message_at) VALUES (?, 'org-a', 'booking', ?, ?, '2026-12-01T00:00:00.000Z')",
          `${booking}-thread`, booking, JSON.stringify({ guest: { name: guest, email: `${booking}@proof.example`, phone: null } }))
        await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, buyer_user_id, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at) VALUES (?, 'org-a', 'acct_proof', 0, 'booking', ?, ?, 'USD', 10000, ?, 10000, 0, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
          payment, booking, buyer, JSON.stringify({ title: 'Garden house' }))
        await run("INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at) VALUES (?, 'org-a', 'owner', ?, 'refund', NULL, '2999-01-01T00:00:00.000Z')", `auth-${payment}`, payment)
      }
      const named = async (id: string) => (await (await app.request(Object.assign(new Request(`${BASE}/api/dashboard/payments/authorization?org=org-a&id=${id}`, { headers: owner }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))).json() as { buyer_name: string | null }).buyer_name
      assert.equal(await named('auth-pay-anon'), 'Ari Guest')
      assert.equal(await named('auth-pay-channel'), 'Cam Channel')
    })
    // A retry of a draft's discard shown before another window saved a new draft leaves the new draft as it is.
    await run("INSERT INTO onboarding_drafts (id, user_id, name, vertical, source_type, payload_json, status, updated_at) VALUES ('draft-2', 'owner', 'New draft', 'lodging', 'manual', '{}', 'active', '2026-12-09T00:00:00.000Z')")
    const retry = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/onboarding/drafts/active?draft=draft-1&revision=2026-12-08T00%3A00%3A00.000Z`, { method: 'DELETE', headers: owner }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(retry.status, 409)
    assert.equal((await retry.json() as { code: string }).code, 'ONBOARDING_DRAFT_CHANGED')
    assert.deepEqual(await db.prepare("SELECT status, updated_at FROM onboarding_drafts WHERE id = 'draft-2'").first(), { status: 'active', updated_at: '2026-12-09T00:00:00.000Z' })

    // Earnings Performance in a business that reports in Bangkok time: a card payment made at 03:00 on 1 March there is March's, one at 01:00 on 1 April is April's,
    // and an Airbnb stay arriving in March is March's too.
    await run("UPDATE organization SET timezone = 'Asia/Bangkok' WHERE id = 'org-a'")
    for (const [id, amount, tax, at] of [['march-first', 20000, 1000, '2026-02-28T20:00:00.000Z'], ['april-first', 7000, 0, '2026-03-31T18:00:00.000Z']] as const) {
      await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, tax_amount, created_at, updated_at) VALUES (?, 'org-a', 'acct_proof', 0, 'booking', 'USD', ?, ?, ?, 0, ?, ?, ?)", id, amount, JSON.stringify({ title: 'Stay' }), amount, tax, at, at)
    }
    for (const [id, arrives, leaves, amount] of [['airbnb-march', '2026-03-09T17:00:00.000Z', '2026-03-12T04:00:00.000Z', 50000], ['airbnb-2099', '2099-06-09T17:00:00.000Z', '2099-06-12T04:00:00.000Z', 80000]] as const) {
      await run(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants, status, policy_json, total_minor, currency, channel, owner, provider, external_booking_id)
        VALUES (?, 'org-a', 'home', 'home-night', 'home-place', ?, ?, 'Asia/Bangkok', 1, 1, 0, 0, 'confirmed', '{}', ?, 'USD', 'airbnb', 'channel', 'channex', ?)`, id, arrives, leaves, amount, id)
    }
    type Report = { months: Array<{ month: string; paid: number; refunded: number; channels: number; upcoming: number; total: number }> }
    type Screen = { cards: Array<{ id: string; value?: string; columns?: Array<{ label: string; value: string; total?: boolean }>; details?: Array<{ rows: Array<{ label: string; value: string }> }>; switch_link?: { value: boolean; to: string }
      chart?: { previous_to?: string; next_to?: string; bars: Array<{ label: string; spoken: string; segments: Array<{ height: number; light: string; dark: string }> }>; lines?: Array<{ label: string; points: Array<number | null>; dashed_from?: number }> } }> }
    const performance = async (month: string, future: boolean) => {
      const [api, screen] = [await read(`/api/dashboard/payments?org=org-a&view=performance&year=${month.slice(0, 4)}&month=${month}&comparison=previous_year`, owner),
        await read(catalog(`view=earnings&leaf=performance&month=${month}${future ? '&future=true' : ''}`), owner)]
      assert.equal(api.status, 200); assert.equal(screen.status, 200)
      const card = (id: string) => (screen.body as unknown as Screen).cards.find(card => card.id === id)!
      return { months: (api.body as unknown as Report).months, screen: screen.body, year: card('year'), month: card('selected-month'), comparison: card('comparison') }
    }
    const march = await performance('2026-03', false)
    assert.deepEqual(march.months.slice(1, 4).map(row => [row.month, row.paid, row.channels, row.upcoming, row.total]), [['2026-02', 0, 0, 0, 0], ['2026-03', 20000, 50000, 0, 70000], ['2026-04', 7000, 0, 0, 7000]])
    // The month's total, its bar and its line in the comparison are the report's total, Airbnb included.
    assert.equal(march.month.columns!.find(column => column.total)!.value, '$700.00')
    assert.equal(march.year.chart!.bars[2]!.spoken, 'Mar $700.00')
    assert.deepEqual(march.month.columns, [{ label: 'Paid', value: '$200.00', ...pick(march.month.columns![0]!) }, { label: 'Airbnb reservations', value: '$500.00', ...pick(march.month.columns![1]!) }, { label: 'Total (USD)', value: '$700.00', total: true }])
    // The month's bar stacks those two sources in their rows' colours.
    assert.deepEqual(march.year.chart!.bars[2]!.segments.map(({ light, dark }) => ({ light, dark })), march.month.columns!.slice(0, 2).map(pick))
    assert.notDeepEqual(pick(march.month.columns![0]!), pick(march.month.columns![1]!))
    assert.deepEqual(march.year.chart!.bars[2]!.segments.map(part => Math.round(part.height)), [29, 71])
    const channels = march.screen as unknown as { groups: Array<{ id: string; label: string; summary?: string }>; rows: Array<{ group: string; label: string; summary?: string; value?: string }> }
    assert.deepEqual(channels.groups.filter(group => group.id === 'channels'), [{ id: 'channels', label: 'Channel reservations', summary: 'Arriving in March 2026' }])
    assert.deepEqual(channels.rows.filter(row => row.group === 'channels').map(row => [row.label, row.summary, row.value]), [['Airbnb reservations', '1 reservation', '$500.00']])
    assert.deepEqual(march.month.details![0]!.rows.map(row => [row.label, row.value]), [['Gross earnings', '$200.00'], ['Adjustments', '$0.00'], ['Service fee', '$0.00'], ['Total paid', '$200.00'], ['Tax included in gross', '$10.00']])
    assert.equal(march.comparison.columns![0]!.value, '$700.00')
    // A stay arriving in a month still to come is upcoming: with future earnings off no figure on the page carries it, and on, every one does.
    const later = await performance('2099-06', false)
    assert.deepEqual(later.months[5], { ...later.months[5], channels: 80000, upcoming: 80000, total: 80000 })
    assert.equal(JSON.stringify(later.screen).includes('$800.00'), false)
    assert.equal(later.month.columns!.find(column => column.total)!.value, 'Not yet reported')
    assert.equal(later.year.chart!.bars[5]!.spoken, 'Jun Future value hidden')
    assert.equal(later.comparison.chart!.lines!.find(line => line.label === '2099')!.points[5], null)
    assert.deepEqual(later.comparison.switch_link, { label: 'Display future earnings', hint: 'Includes confirmed bookings only.', value: false, to: '/dashboard/org-a/earnings/performance?month=2099-06&future=true' })
    // The month's own arrows step over the year's end.
    const january = (await performance('2026-01', false)).year.chart!
    assert.deepEqual([january.previous_to, january.next_to], ['/dashboard/org-a/earnings/performance?month=2025-12', '/dashboard/org-a/earnings/performance?month=2026-02'])
    const shownLater = await performance('2099-06', true)
    assert.equal(shownLater.month.columns!.find(column => column.total)!.value, '$800.00')
    assert.equal(shownLater.year.chart!.bars[5]!.spoken, 'Jun $800.00')
    assert.deepEqual(shownLater.month.columns!.map(({ label, value, total }) => ({ label, value, ...(total ? { total } : {}) })), [{ label: 'Paid', value: '$0.00' }, { label: 'Upcoming', value: '$800.00' }, { label: 'Total (USD)', value: '$800.00', total: true }])
    assert.equal(shownLater.comparison.columns![0]!.value, '$800.00')
    assert.equal(shownLater.comparison.switch_link!.value, true)
    assert.equal(shownLater.comparison.chart!.lines!.find(line => line.label === '2099')!.dashed_from, 0)
    // The Earnings landing has no switch: it shows the month as Performance does with it off.
    const landing = async (month?: string, as = owner) => {
      const response = await read(catalog(`view=earnings&leaf=index${month ? `&month=${month}` : ''}`), as)
      assert.equal(response.status, 200)
      return { screen: response.body, card: (response.body as unknown as Screen).cards.find(card => card.id === 'performance')! }
    }
    assert.deepEqual((await landing('2026-03')).card.columns!.map(({ label, value }) => [label, value]), [['Paid', '$200.00'], ['Airbnb reservations', '$500.00']])
    const laterLanding = await landing('2099-06')
    assert.equal(JSON.stringify(laterLanding.screen).includes('$800.00'), false)
    assert.equal(laterLanding.card.value, 'Not yet reported')
    const menu = async (as = owner) => {
      const response = await read('/api/dashboard/menu?org=org-a&view=screen', as)
      assert.equal(response.status, 200)
      return (response.body as unknown as { cards: Array<{ id: string; value?: string }> }).cards.find(card => card.id === 'earnings')!.value
    }
    // On 5 March in Bangkok the March Airbnb guests arrive on the 9th: the landing, Performance and the Menu show the March payment alone until then.
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T00:00:00.000Z') })
    try {
      const before = await landing()
      assert.equal(before.card.value, '$200.00')
      assert.equal(JSON.stringify(before.screen).includes('$700.00'), false)
      assert.equal((await performance('2026-03', false)).month.columns!.find(column => column.total)!.value, '$200.00')
      assert.equal(await menu(), '$200.00')
    } finally { mock.timers.reset() }
    // 03:00 on 1 January in Bangkok is still 31 December in UTC: the business's month is January, with the payment made at 02:00 that night.
    await run("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, tax_amount, created_at, updated_at) VALUES ('new-year', 'org-a', 'acct_proof', 0, 'booking', 'USD', 9000, ?, 9000, 0, 0, '2026-12-31T19:00:00.000Z', '2026-12-31T19:00:00.000Z')", JSON.stringify({ title: 'Stay' }))
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T20:00:00.000Z') })
    try {
      // A session signed in at that moment, as the owner's would be.
      const then = await bearer('owner@proof.example')
      const january = await landing(undefined, then)
      assert.equal(january.card.value, '$90.00')
      const performanceScreen = await read(catalog('view=earnings&leaf=performance'), then)
      assert.equal(performanceScreen.status, 200)
      const year = (performanceScreen.body as unknown as Screen).cards.find(card => card.id === 'year')!
      assert.equal((performanceScreen.body as unknown as Screen).cards.find(card => card.id === 'selected-month')!.columns!.find(column => column.total)!.value, '$90.00')
      assert.equal(year.chart!.bars[0]!.spoken, 'Jan $90.00')
      assert.equal(await menu(then), '$90.00')
    } finally { mock.timers.reset() }
  } finally {
    await runtime.dispose()
  }
})
