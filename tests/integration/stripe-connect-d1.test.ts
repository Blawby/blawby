import { readFileSync } from 'node:fs'
import { createTenantPage } from '../../server/utils/content/pages.ts'
import { PAYMENTS_FEE_TERMS_VERSION } from '../../shared/billing-model.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { buildAppPayoutsOnboardingUrls, buildStripeConnectOnboardingUrls, getStripeConnectedAccount, paymentsStripe, reserveStripeConnectedAccount } from '../../server/utils/stripe-connect.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import connectStartRoute from '../../server/api/dashboard/connect/index.post.ts'
import connectDashboardRoute from '../../server/api/dashboard/connect/dashboard.post.ts'
import connectStatusRoute from '../../server/api/dashboard/connect/status.post.ts'
import paymentsRoute from '../../server/api/dashboard/payments/index.get.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import menuRoute from '../../server/api/dashboard/menu.get.ts'
import { createReplacementStripeAccount, moveStripeConnectedAccount } from '../../server/domain/payments/change-account.ts'
import { processStripeWebhookEvent } from '../../server/utils/stripe-webhook-events.ts'
import { createProduct, getProduct, updateProduct } from '../../server/utils/product-management.ts'
import { setProductBookingConfig } from '../../server/utils/availability.ts'
import { memberAccessPrincipal, resolveMembership } from '../../server/utils/member-access.ts'
import { listOpportunities } from '../../server/domain/opportunities.ts'
import bookingConfigRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id]/booking.put.ts'
import { applySchema } from './support/schema.ts'
import type { EarningsOverview, PayoutDetail } from '../../shared/earnings-display.ts'

async function withD1(run: (db: D1Database) => Promise<void>) {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'stripe-connect-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': {
      type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }',
    } } }, env: { DB: { type: 'd1' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare("INSERT INTO organization(id,name,slug, default_currency, timezone) VALUES('org','Org','org', 'USD', 'UTC')").run()
    await run(db)
  } finally {
    await runtime.dispose()
  }
}

test('connected account reservation is organization-scoped and claimed by one start at a time', async () => {
  await withD1(async (db) => {
    const outcomes = await Promise.allSettled([
      reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: false }),
      reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: false }),
    ])
    // One start creates the account; the other is told setup is already starting, never sent to Stripe.
    const first = outcomes.find(outcome => outcome.status === 'fulfilled')!.value
    const refused = outcomes.find(outcome => outcome.status === 'rejected')!.reason as { statusCode: number; data: { code: string } }
    assert.deepEqual([refused.statusCode, refused.data.code], [409, 'CONNECT_SETUP_IN_PROGRESS'])
    assert.equal(first.status, 'creating')
    assert.equal(await db.prepare("SELECT count(*) FROM stripe_connected_accounts WHERE organization_id='org'").first('count(*)'), 1)
    // A failed creation is claimed again, as is one left unfinished for over a minute.
    await db.prepare("UPDATE stripe_connected_accounts SET status='creation_failed', last_error='Stripe refused' WHERE organization_id='org'").run()
    const retried = await reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: false })
    assert.deepEqual([retried.id, retried.status, retried.last_error], [first.id, 'creating', null])
    await assert.rejects(reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: false }), { statusCode: 409, data: { code: 'CONNECT_SETUP_IN_PROGRESS' } })
    await db.prepare("UPDATE stripe_connected_accounts SET updated_at='2026-01-01T00:00:00.000Z' WHERE organization_id='org'").run()
    assert.equal((await reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: false })).id, first.id)
    // A reservation has no provider identity before Stripe creates the account.
    assert.equal(await db.prepare("SELECT country FROM stripe_connected_accounts WHERE organization_id='org'").first('country'), null)
    await assert.rejects(
      reserveStripeConnectedAccount(db, { organizationId: 'org', livemode: true }),
      /payments account can’t be used in this mode/i,
    )
  })
})

test('Connect callback URLs are built only from the configured platform origin and organization slug', () => {
  assert.deepEqual(
    buildStripeConnectOnboardingUrls('https://blawby.com', 'sun-and-sea', true),
    {
      returnUrl: 'https://blawby.com/dashboard/sun-and-sea/payments?tab=payouts&stripe_connect=returned',
      refreshUrl: 'https://blawby.com/api/dashboard/connect/refresh?org=sun-and-sea',
    },
  )
  assert.throws(() => buildStripeConnectOnboardingUrls('http://blawby.com', 'sun-and-sea', false), /HTTPS/)
  assert.throws(() => buildStripeConnectOnboardingUrls('http://localhost:3000', 'sun-and-sea', true), /HTTPS/)
  assert.equal(new URL(buildStripeConnectOnboardingUrls('http://localhost:3000', 'sun-and-sea', false).returnUrl).origin, 'http://localhost:3000')
  assert.throws(() => buildStripeConnectOnboardingUrls('https://blawby.com/path', 'sun-and-sea', true), /origin/)
  assert.deepEqual(buildAppPayoutsOnboardingUrls('https://blawby.com'), {
    returnUrl: 'https://blawby.com/app/return/payouts?outcome=done',
    refreshUrl: 'https://blawby.com/app/return/payouts?outcome=refresh',
  })
  assert.throws(() => buildAppPayoutsOnboardingUrls('http://blawby.com'), /HTTPS/)
})

test('Today suggests Stripe setup until the account is ready, and a price for each experience booked here', async t => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'payouts-app-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'payouts-app-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = {
      ...await runtime.getBindings<CloudflareEnv>(), DB: db, EVENTS: captureEvents().binding, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth',
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://blawby.test', NUXT_PUBLIC_HELP_URL: 'https://blawby.test/help', STRIPE_SECRET_KEY: 'sk_test_payouts', NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_payouts', STRIPE_PAYMENTS_METHOD_CONFIGURATION: 'pmc_payouts', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    } as CloudflareEnv
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES ('org', 'Cliff Classes', 'cliff', 'cliff', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'experience', '2026-10-15T00:00:00.000Z', 'UTC')`).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('owner', 'Owner', 'owner@example.test', 1, 0, 0)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', 'org', 'owner', 'owner', 0)").run()
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('a-owner', 'owner', 'credential', 'owner', ?, 0, 0)").bind(await hashPassword('PayoutsProof123!')).run()
    await db.prepare("UPDATE organization SET stripeCustomerId='cus_payouts' WHERE id='org'").run()
    await db.prepare(`INSERT INTO subscription(id,plan,referenceId,status,seats,stripeCustomerId,stripeSubscriptionId,billingInterval)
      VALUES('sub','business','org','active',1,'cus_payouts','sub_payouts','month')`).run()
    const paid = await createProduct(db, { organizationId: 'org', actor: { actorId: 'owner' }, env,
      product: { kind: 'experience', name: 'Wheel Class', variants: [{ name: 'Default', prices: [{ currency: 'USD', unit_amount: 5000 }] }] } })
    const free = await createProduct(db, { organizationId: 'org', actor: { actorId: 'owner' }, env,
      product: { kind: 'experience', name: 'Free Studio Tour', variants: [{ name: 'Default', prices: [{ currency: 'USD', unit_amount: 0 }] }] } })
    for (const product of [paid, free]) await setProductBookingConfig(db, { organizationId: 'org', productId: product.id, actorId: 'owner', env,
      patch: { duration_minutes: 120, default_capacity: 8, confirmation_mode: 'instant', online_payment_required: false, assigned_member_id: 'm-owner' } })
    const membership = await resolveMembership(env, { organizationId: 'org', userId: 'owner' })
    assert.ok(membership)
    const principal = memberAccessPrincipal(membership, { env })
    // What Today suggests the owner, by id: before Stripe, the payment setup.
    const suggested = async () => (await listOpportunities(db, principal)).opportunities.map(item => item.id)
    // Each experience asks for its photos and its description, one card each.
    const details = (...ids: string[]) => ids.flatMap(id => [`product.photo:${id}`, `product.description:${id}`])
    assert.deepEqual(await suggested(), ['payments.connect:org', ...details(free.id, paid.id)])
    // An experience with no price cannot be booked until it has one; one booked on another site needs none.
    const unpriced = await createProduct(db, { organizationId: 'org', actor: { actorId: 'owner' }, env, product: { kind: 'experience', name: 'Unpriced Walk' } })
    const partner = await createProduct(db, { organizationId: 'org', actor: { actorId: 'owner' }, env, product: { kind: 'experience', name: 'Partner Tour', order_url: 'https://partner.example/tour' } })
    assert.deepEqual(await suggested(), ['payments.connect:org', `product.readiness:${unpriced.id}`, ...details(free.id, partner.id, unpriced.id, paid.id)])
    await updateProduct(db, { organizationId: 'org', actor: { actorId: 'owner' }, env, productId: unpriced.id, patch: { active: false, updated_at: unpriced.updated_at } })
    const photos = details(free.id, partner.id, paid.id)
    assert.deepEqual(await suggested(), ['payments.connect:org', ...photos], 'an inactive experience needs neither a price nor photos')
    const app = new H3()
    app.post('/api/dashboard/connect', connectStartRoute)
    app.post('/api/dashboard/connect/status', connectStatusRoute)
    app.post('/api/dashboard/connect/dashboard', connectDashboardRoute)
    app.get('/api/dashboard/payments', paymentsRoute)
    app.get('/api/dashboard/menu', menuRoute)
    app.get('/api/dashboard/catalog', catalogRoute)
    app.put('/api/editor/organizations/:organization_id/products/:product_id/booking', bookingConfigRoute)
    const login = await createAuth(env).api.signInEmail({ body: { email: 'owner@example.test', password: 'PayoutsProof123!' }, asResponse: true })
    const token = login.headers.get('set-auth-token')!
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const call = async (path: string, headers: Record<string, string>, body?: unknown) => {
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/connect${path}?org=cliff`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    // As the app calls: a bearer session, no cookie and no browser origin.
    const app_ = { authorization: `Bearer ${token}` }

    const links: Array<Record<string, unknown>> = []
    let created = false
    // Stripe's account create is held open so a second start arrives while the first is creating the account.
    let creating!: () => void
    const createStarted = new Promise<void>(resolve => { creating = resolve })
    let releaseCreate!: () => void
    const createReleased = new Promise<void>(resolve => { releaseCreate = resolve })
    const account = { id: 'acct_payouts', object: 'v2.core.account', livemode: false, dashboard: 'express', identity: { country: 'US' },
      defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'stripe' } }, configuration: { merchant: { capabilities: { card_payments: { status: 'pending', status_details: [] } } } },
      requirements: { entries: [{ awaiting_action_from: 'user', minimum_deadline: { status: 'currently_due' }, description: 'Provide a bank account for payouts', errors: [] }] } }
    const replacement = { ...structuredClone(account), id: 'acct_standard', requirements: { entries: [] }, configuration: { merchant: { capabilities: { card_payments: { status: 'pending', status_details: [] as unknown[] } } } } }
    const payoutCalls: string[] = []
    let exportFailure: 'first' | 'later' | null = null
    const automatic = { id: 'po_auto', object: 'payout', automatic: true, livemode: false, amount: 4800, created: 1_789_900_000, arrival_date: 1_790_000_000,
      currency: 'usd', destination: 'ba_paid', status: 'paid' }
    const manual = { ...automatic, id: 'po_manual', automatic: false }
    const standardPayout = { ...automatic, id: 'po_standard', created: automatic.created + 86_400, amount: 900 }
    const originalFetch = globalThis.fetch
    const fetchMock = t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
      const method = (request instanceof Request ? request.method : init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.pathname === '/v2/core/accounts' && created) {
        const input = JSON.parse(String(request instanceof Request ? await request.text() : init?.body))
        Object.assign(replacement, { dashboard: input.dashboard, identity: input.identity, metadata: input.metadata, defaults: input.defaults })
        return Response.json(replacement)
      }
      if (method === 'GET' && url.pathname === '/v2/core/accounts/acct_standard') return Response.json(replacement)
      if (method === 'POST' && url.pathname === '/v2/core/accounts') {
        assert.equal(created, false, 'Stripe is asked to create the account once')
        const input = JSON.parse(String(request instanceof Request ? await request.text() : init?.body))
        assert.equal(input.dashboard, 'express')
        assert.deepEqual(input.defaults.responsibilities, { fees_collector: 'application', losses_collector: 'stripe' })
        assert.equal(input.identity.country, 'US', 'Stripe receives the country the merchant selected')
        assert.deepEqual(input.metadata, { blawby_organization_id: 'org' })
        created = true
        creating()
        await createReleased
        return Response.json(account)
      }
      if (method === 'GET' && ['/v1/balance', '/v1/payouts', '/v1/payouts/po_auto', '/v1/payouts/po_standard', '/v1/balance_transactions', '/v1/accounts/acct_payouts/external_accounts/ba_paid'].includes(url.pathname)) {
        payoutCalls.push(url.pathname)
        const onStandard = new Headers(init?.headers).get('stripe-account') === 'acct_standard'
        if (url.pathname === '/v1/balance') return Response.json({ object: 'balance', livemode: false, available: [{ currency: 'usd', amount: onStandard ? 700 : 300 }], pending: [] })
        if (onStandard && url.pathname === '/v1/payouts') return Response.json({ object: 'list', data: url.searchParams.get('starting_after') === 'po_standard' ? [] : [standardPayout], has_more: false })
        if (url.pathname.startsWith('/v1/payouts/') && onStandard !== (url.pathname === '/v1/payouts/po_standard')) return Response.json({ error: { type: 'invalid_request_error', message: 'No such payout', code: 'resource_missing' } }, { status: 404 })
        if (url.pathname === '/v1/payouts') {
          if (exportFailure && (exportFailure === 'first' || url.searchParams.has('starting_after'))) return Response.json({ error: { type: 'invalid_request_error', message: 'Export page rejected', code: 'invalid_request' } }, { status: 400 })
          return Response.json({ object: 'list', data: [automatic, manual], has_more: exportFailure === 'later' })
        }
        if (url.pathname === '/v1/payouts/po_auto') return Response.json(automatic)
        if (url.pathname === '/v1/balance_transactions') {
          assert.equal(url.searchParams.get('payout'), automatic.id)
          return Response.json({ object: 'list', data: [{ id: 'txn_rent', object: 'balance_transaction', amount: 5000, fee: 200, net: 4800, currency: 'usd', type: 'charge', source: 'ch_rent' }], has_more: false })
        }
        return Response.json({ id: 'ba_paid', object: 'bank_account', bank_name: 'Fixture Bank', last4: '9021' })
      }
      if (method === 'POST' && url.pathname === '/v1/accounts/acct_payouts/login_links') {
        payoutCalls.push(url.pathname)
        return Response.json({ object: 'login_link', url: 'https://connect.stripe.com/express/acct_payouts/proof' })
      }
      if (method === 'GET' && url.pathname === '/v2/core/accounts/acct_payouts') return Response.json(account)
      if (method === 'GET' && url.pathname === '/v1/subscriptions/sub_payouts') return Response.json({ id: 'sub_payouts', object: 'subscription', customer: 'cus_payouts', livemode: false, status: 'active',
        items: { object: 'list', data: [
          { id: 'si_business', price: { id: 'price_business', product: { id: 'prod_business', metadata: { plan_id: 'business' } }, currency: 'usd', billing_scheme: 'per_unit', unit_amount: 14900, recurring: { interval: 'month', usage_type: 'licensed' } } },
          ...[['captured_volume', '0.014'], ['stripe_cost', '1']].map(([family, amount]) => ({ id: `si_${family}`, price: { id: `price_${family}`, product: { id: `prod_${family}`, metadata: { product_family: family } }, currency: 'usd', billing_scheme: 'per_unit', unit_amount_decimal: amount, recurring: { interval: 'month', usage_type: 'metered', meter: `mtr_${family}` } } })),
        ] } })
      if (method === 'GET' && url.pathname === '/v1/tax/settings') return Response.json({ status: 'inactive' })
      if (method === 'GET' && url.pathname === '/v1/tax/registrations') return Response.json({ data: [] })
      if (method === 'GET' && url.pathname === '/v1/payment_method_configurations') return Response.json({ data: [{ id: 'pmc_connected', parent: 'pmc_payouts', active: true }], has_more: false })
      if (method === 'POST' && url.pathname === '/v2/core/account_links') {
        links.push(JSON.parse(String(request instanceof Request ? await request.text() : init?.body)) as Record<string, unknown>)
        return Response.json({ object: 'v2.core.account_link', account: 'acct_payouts', url: 'https://connect.stripe.com/d/setup/e/acct_payouts/abc', expires_at: '2026-10-24T00:00:00.000Z', use_case: {} })
      }
      throw new Error(`unexpected Stripe request ${method} ${url.pathname}`)
    })
    // How the business gets paid, as the sheet opened from the Menu reads it: the first row, and what may be pressed.
    const payoutSheet = async (from = 'menu', returned = '') => {
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/catalog?org=cliff&document=true&view=payments&leaf=payout-method&from=${encodeURIComponent(from)}${returned}`, { headers: { cookie } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      const document = await response.json() as { rows?: Array<{ label: string }>; save_label?: string; done_label?: string; pinned_action?: { to: string }; data?: { field: string } }
      return response.status === 200 ? [document.rows![0]!.label, document.save_label ?? document.pinned_action?.to, document.done_label] : [response.status, document.data?.field]
    }
    try {
      assert.deepEqual(await payoutSheet('nowhere'), [422, 'from'])
      assert.deepEqual(await payoutSheet('messages/%'), [422, 'from'])
      // Before onboarding there is no account to refresh: a coded refusal.
      assert.deepEqual(await call('/status', app_), { status: 409, body: { status: 409, statusText: 'Payment setup has not started', message: 'Payment setup has not started', data: { code: 'CONNECT_NOT_STARTED' } } })
      // A cookie session still needs a same-origin browser request; the app's bearer session does not.
      assert.equal((await call('', { cookie })).status, 403)
      assert.equal((await call('', app_, { return_to: 'web' })).status, 422)
      for (const [selection, field] of [
        [{ accept_fee_terms: true, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION }, 'fee_mode'],
        [{ fee_mode: 'separate', accept_fee_terms: false, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION }, 'accept_fee_terms'],
        [{ fee_mode: 'separate', accept_fee_terms: true, fee_terms_version: '2026-12-20' }, 'accept_fee_terms'],
      ] as const) {
        const refused = await call('', app_, { country: 'US', return_to: 'app', ...selection })
        assert.equal(refused.status, 422)
        assert.deepEqual(refused.body.data, { code: 'VALIDATION_ERROR', field })
      }
      assert.equal(created, false)
      const accepted = { fee_mode: 'separate', accept_fee_terms: true, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION }
      const unpublished = await call('', app_, { ...accepted, country: 'US' })
      assert.equal(unpublished.status, 409)
      assert.equal(created, false)
      await db.batch([
        db.prepare("INSERT INTO organization (id,name,slug,theme_id,status,onboarding_status,vertical,default_currency,timezone) VALUES ('platform','Blawby','platform','blawby-theme-v1','active','active','agency','USD','UTC')"),
        db.prepare("INSERT INTO organization_locales (id,organization_id,locale,is_source,status) VALUES ('platform-en','platform','en',1,'published')"),
      ])
      await createTenantPage(db, { organizationId: 'platform', userId: null, env,
        data: { path: '/policies/terms', title: 'Terms of Service', page_type: 'legal', locale: 'en',
          blocks: [{ type: 'markdown', data: { markdown: readFileSync(new URL('../../docs/operations/2729/payment-terms.md', import.meta.url), 'utf8'), editor_mode: 'source' } }] },
      })
      const unsupported = await call('', app_, { country: 'VN', return_to: 'app', fee_mode: 'separate', accept_fee_terms: true, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION })
      assert.equal(unsupported.status, 422)
      assert.deepEqual(unsupported.body.data, { code: 'STRIPE_COUNTRY_UNSUPPORTED', field: 'country' })
      assert.equal(created, false, 'An unsupported country is rejected before Stripe account creation')
      // A plan without payments is refused with checkout's reason before Stripe is asked anything, and its screen leads to the plan instead.
      await db.prepare("UPDATE subscription SET plan='growth' WHERE id='sub'").run()
      const unentitled = await call('', app_, { country: 'US', return_to: 'app', ...accepted })
      assert.equal(unentitled.status, 403)
      assert.deepEqual((unentitled.body.data as { missing: string[] }).missing, ['payments.entitlement', 'payments.account'])
      assert.equal(created, false)
      assert.equal((await payoutSheet())[1], '/dashboard/cliff/billing/payments?from=menu')
      assert.deepEqual(await payoutSheet('menu', '&success=true'), ['Payment is processing. Your plan will activate after Blawby confirms the subscription.', undefined, undefined])
      await db.prepare("UPDATE subscription SET plan='business' WHERE id='sub'").run()
      const starting = call('', app_, { country: 'US', return_to: 'app', fee_mode: 'separate', accept_fee_terms: true, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION })
      await Promise.race([createStarted, starting.then(result => assert.fail(`Stripe creation did not start: ${JSON.stringify(result)}`))])
      // A second Add payout method while Stripe is still creating the account is refused in words, not with Stripe's idempotency error.
      assert.deepEqual(await call('', app_, { return_to: 'app' }), { status: 409, body: { status: 409, statusText: 'Payout setup is already starting for this business. Finish it in the window where it opened, or try again in a minute.', message: 'Payout setup is already starting for this business. Finish it in the window where it opened, or try again in a minute.', data: { code: 'CONNECT_SETUP_IN_PROGRESS' } } })
      releaseCreate()
      const started = await starting
      assert.equal(started.status, 200)
      assert.equal(started.body.onboarding_url, 'https://connect.stripe.com/d/setup/e/acct_payouts/abc')
      assert.equal((started.body.account as { stripe_account_id: string }).stripe_account_id, 'acct_payouts')
      // Stripe takes only https returns, so the app's are a platform page that hands back to krabiclaw://payouts/<outcome>.
      assert.deepEqual((links[0]!.use_case as { account_onboarding: Record<string, unknown> }).account_onboarding, {
        collection_options: { fields: 'eventually_due', future_requirements: 'include' },
        return_url: 'https://blawby.test/app/return/payouts?outcome=done',
        refresh_url: 'https://blawby.test/app/return/payouts?outcome=refresh',
      })
      // The dashboard, same-origin with its cookie, keeps returning to Payments.
      assert.equal((await call('', { cookie, origin: 'https://proof.example' })).status, 200)
      assert.equal((links[1]!.use_case as { account_onboarding: { return_url: string } }).account_onboarding.return_url, 'https://blawby.test/dashboard/cliff/payments?tab=payouts&stripe_connect=returned')
      const status = await call('/status', app_)
      assert.equal(status.status, 200)
      assert.deepEqual((status.body.account as { requirements: unknown }).requirements, [{ awaiting_action_from: 'user', deadline_status: 'currently_due', description: 'Provide a bank account for payouts', errors: [] }])
      assert.deepEqual(await payoutSheet(), ['We need more information', 'Continue setup', undefined])
      account.requirements.entries[0]!.minimum_deadline.status = 'eventually_due'
      assert.equal((await call('/status', app_)).status, 200)
      assert.deepEqual(await payoutSheet(), ['We need more information', 'Continue setup', undefined], 'what Stripe still asks the business for is not under review')
      account.requirements.entries = []
      const pending = await call('/status', app_)
      assert.equal(pending.status, 200)
      assert.equal((pending.body.account as { status: string }).status, 'pending_review')
      assert.deepEqual(await suggested(), ['payments.connect:org', ...photos], 'payments stay offered while Stripe reviews them')
      assert.deepEqual((await listOpportunities(db, { ...principal, role: 'property_manager' })).opportunities.map(item => item.id), photos, 'a reader without the plan is not sent to it')
      assert.deepEqual(await payoutSheet(), ['Pending review', undefined, 'Done'])
      account.configuration.merchant.capabilities.card_payments.status = 'active'
      const ready = await call('/status', app_)
      assert.equal(ready.status, 200)
      assert.equal((ready.body.account as { status: string }).status, 'ready')
      assert.deepEqual(await payoutSheet(), ['Ready', undefined, 'Done'])
      // Payments are ready: only the experience with a price above zero is offered taking payment at booking.
      assert.deepEqual(await suggested(), photos, 'ready payments leave only the existing photo suggestions')

      const earnings = async (query: string) => {
        const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/payments?org=cliff&${query}`, { headers: { cookie } }),
          { runtime: { name: 'cloudflare', cloudflare: { env } } }))
        assert.equal(response.status, 200, await response.clone().text())
        return await response.json() as Record<string, unknown>
      }
      const overview = await earnings('view=overview&year=2026&month=2026-11')
      assert.equal(overview.payouts, null)
      assert.deepEqual(payoutCalls.splice(0), [], 'The Earnings landing page asks Stripe nothing')
      const express = await call('/dashboard', { cookie, origin: 'https://proof.example' })
      assert.deepEqual(express, { status: 200, body: { url: 'https://connect.stripe.com/express/acct_payouts/proof' } })
      assert.deepEqual(payoutCalls.splice(0), ['/v1/accounts/acct_payouts/login_links'])
      const payouts = await earnings('view=payouts')
      assert.deepEqual(payouts.payouts, [automatic, manual])
      assert.deepEqual(payoutCalls.splice(0).sort(), ['/v1/balance', '/v1/payouts'])

      // A released app decodes a booking's first day, last day and time zone together, so month-to-month rent keeps all three as stored.
      const lease = { starts_at: '2026-01-01T15:00:00.000Z', ends_at: '2026-07-01T11:00:00.000Z', timezone: 'UTC' }
      await db.batch([
        db.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, status, policy_json, total_minor, currency, rent_settings_json)
          VALUES ('lease', 'org', ?, ?, 'loc', ?, ?, ?, 1, 'confirmed', '{}', 30000, 'USD', '{"rent_schedule":{"last_due_on":null}}')`).bind(paid.id, paid.variants[0]!.id, lease.starts_at, lease.ends_at, lease.timezone),
        db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, captured_amount, stripe_charge_id, price_snapshot_json, created_at, updated_at)
          VALUES ('rent', 'org', 'acct_payouts', 0, 'booking', 'lease', 'USD', 5000, 5000, 'ch_rent', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`)
          .bind(JSON.stringify({ title: 'Rent · 2026-01-01 to 2026-02-01', installment: { period_start: '2026-01-01', period_end: '2026-02-01' } })),
      ])
      assert.deepEqual(await earnings('view=payout&payout_id=po_auto'), {
        id: automatic.id, amount: 4800, currency: 'USD', status: 'paid', created: automatic.created, arrival_date: automatic.arrival_date,
        bank: { bank_name: 'Fixture Bank', last4: '9021' },
        items: [{ payment_id: 'rent', title: 'Rent · 2026-01-01 to 2026-02-01', name: 'Wheel Class', image_url: null, buyer_name: null, gross_amount: 5000, fee_amount: 200, amount: 4800, currency: 'USD', ...lease }],
        failure_code: null, failure_message: null,
      })
      const { payments: transactions } = await earnings('view=transactions&from=2026-01-01&through=2026-01-31') as { payments: Array<Record<string, unknown>> }
      assert.deepEqual(transactions.map(({ id, title, starts_at, ends_at, timezone, paid_for }) => ({ id, title, starts_at, ends_at, timezone, paid_for })),
        [{ id: 'rent', title: 'Rent · 2026-01-01 to 2026-02-01', ...lease, paid_for: undefined }])
      assert.deepEqual(payoutCalls.sort(), ['/v1/accounts/acct_payouts/external_accounts/ba_paid', '/v1/balance_transactions', '/v1/payouts/po_auto'])
      for (const page of ['first', 'later'] as const) {
        exportFailure = page
        const response = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/payments?org=cliff&view=payout_export', { headers: { cookie } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
        assert.equal(response.status, 400, `the ${page} Stripe page rejection fails the whole export with its provider status`)
        assert.match(response.headers.get('content-type')!, /application\/json/)
        assert.doesNotMatch(await response.text(), /Created date|po_auto|po_manual/)
      }
      exportFailure = null


      const save = await app.request(Object.assign(new Request(`https://proof.example/api/editor/organizations/org/products/${paid.id}/booking`, {
        method: 'PUT', headers: { 'content-type': 'application/json', ...app_ }, body: JSON.stringify({ online_payment_required: true }),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(save.status, 200, await save.text())

      assert.equal((await getProduct(db, 'org', paid.id)).booking?.online_payment_required, true, 'ordinary catalog read observes the saved payment setting')
      // Historical currencies must remain distinct without blocking Insights
      // on the Menu. This exercises its real authenticated HTTP/D1 boundary.
      const now = new Date().toISOString()
      await db.batch([['USD', 1200], ['EUR', 3400]].map(([currency, amount]) => db.prepare(`INSERT INTO payments
        (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, captured_amount, price_snapshot_json, created_at, updated_at)
        VALUES (?, 'org', 'acct_payouts', 0, 'booking', ?, ?, ?, ?, ?, ?)`).bind(`menu-${currency}`, currency, amount, amount, JSON.stringify({ title: 'Wheel Class', quantity: 1, price: { currency, unit_amount: amount } }), now, now)))
      const menuResponse = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/menu?org=cliff', { headers: app_ }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(menuResponse.status, 200)
      const menu = await menuResponse.json() as { cards: Array<{ id: string; value: string; bars: number[]; totals: Array<{ currency: string; amount: number }> }> }
      assert.deepEqual(menu.cards.map(card => card.id), ['earnings', 'insights'])
      const card = menu.cards[0]!
      assert.deepEqual(Object.fromEntries(card.totals.map(total => [total.currency, total.amount])), { EUR: 3400, USD: 1200 })
      assert.match(card.value, /EUR €34\.00/)
      assert.match(card.value, /USD \$12\.00/)
      assert.deepEqual(card.bars, [])

      // Changing the fee method opens a second account; payments stay where they are until Stripe has it ready.
      const separate = (await getStripeConnectedAccount(db, 'org'))!
      await createReplacementStripeAccount(paymentsStripe(env, false), separate, { organizationName: 'Cliff', contactEmail: 'owner@example.test', feeMode: 'standard' })
      const move = { organizationId: 'org', stripeAccountId: 'acct_standard', agreement: { feeMode: 'standard' as const, acceptedBy: 'owner', acceptedAt: '2026-12-30T09:00:00.000Z' } }
      await assert.rejects(moveStripeConnectedAccount(db, env, move), /not ready to take payments on that account: pending_review/)
      assert.deepEqual(await getStripeConnectedAccount(db, 'org'), separate)
      replacement.configuration.merchant.capabilities.card_payments.status = 'active'
      await assert.rejects(moveStripeConnectedAccount(db, env, { ...move, agreement: { ...move.agreement, feeMode: 'separate' } }), /did not configure that account for separate fees/)
      await moveStripeConnectedAccount(db, env, move)
      const standard = await call('/dashboard', app_)
      assert.equal(standard.body.url, 'https://dashboard.stripe.com/acct_standard/test/dashboard')
      // The account it left still opens, with the refunds and payouts of the payments taken on it.
      const payoutRows = async () => {
        const response = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/catalog?org=cliff&document=true&view=payments&leaf=payout-method', { headers: { cookie } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
        return (await response.json() as { rows: Array<{ id: string; label: string; value?: string; action?: { requests: Array<{ body?: unknown }> } }> }).rows
      }
      const rows = await payoutRows()
      assert.equal(rows.find(row => row.id === 'fee-mode')?.value, 'Standard')
      const previous = rows.find(row => row.label === 'Open previous Stripe Dashboard')!
      assert.equal((await call('/dashboard', app_, previous.action!.requests[0]!.body)).body.url, 'https://connect.stripe.com/express/acct_payouts/proof')
      const refused = await call('/dashboard', app_, { stripe_account_id: 'acct_of_another_business' })
      assert.deepEqual([refused.status, refused.body.data], [404, { code: 'CONNECT_ACCOUNT_NOT_FOUND', field: 'stripe_account_id' }])
      // Earnings shows the payouts of both accounts, newest first, and opens each from the account that made it.
      payoutCalls.splice(0)
      const landing = await earnings('view=overview&year=2025&month=2025-11') as unknown as EarningsOverview
      assert.deepEqual(landing.performance.previous_accounts?.map(row => row.stripe_account_id), ['acct_payouts'])
      assert.deepEqual(payoutCalls.splice(0), [], 'The Earnings landing page still asks Stripe nothing')
      const both = await earnings('view=payouts') as { payouts: Array<{ id: string }>; balance: { available: unknown[] }; next_cursor: string | null }
      assert.deepEqual(both.payouts.map(row => row.id), ['po_standard', 'po_auto', 'po_manual'])
      assert.deepEqual([both.balance.available, both.next_cursor], [[{ currency: 'usd', amount: 1000 }], null])
      const earlierPayout = await earnings('view=payout&payout_id=po_auto') as unknown as PayoutDetail
      assert.deepEqual([earlierPayout.amount, earlierPayout.bank?.last4, earlierPayout.items.map(item => item.payment_id)], [4800, '9021', ['rent']])
      const csv = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/payments?org=cliff&view=payout_export', { headers: { cookie } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.deepEqual((await csv.text()).match(/po_\w+/gu), ['po_standard', 'po_auto', 'po_manual'])
      await assert.rejects(moveStripeConnectedAccount(db, env, { ...move, stripeAccountId: 'acct_payouts' }), /keeps the separate agreement it had/)
      const storedAcceptance = (table: string) => db.prepare(`SELECT stripe_account_id, fee_terms_accepted_by, fee_terms_accepted_at FROM ${table} WHERE organization_id = 'org'`).first()
      assert.deepEqual(await storedAcceptance('stripe_connected_accounts'), { stripe_account_id: 'acct_standard', fee_terms_accepted_by: 'owner', fee_terms_accepted_at: move.agreement.acceptedAt })
      const first = await storedAcceptance('payment_servicing_tenants') as { fee_terms_accepted_at: string }
      assert.match(first.fee_terms_accepted_at, /^\d{4}-/, 'accepting the terms at setup stores when')
      // Undoing it restores the account with the agreement it had, and keeps the replacement for what it took.
      await moveStripeConnectedAccount(db, env, { organizationId: 'org', stripeAccountId: 'acct_payouts' })
      const restored = (await getStripeConnectedAccount(db, 'org'))!
      assert.deepEqual([restored.stripe_account_id, restored.fee_mode, restored.fee_terms_version], ['acct_payouts', 'separate', separate.fee_terms_version])
      assert.deepEqual([(await storedAcceptance('stripe_connected_accounts') as typeof first), (await storedAcceptance('payment_servicing_tenants') as typeof first).fee_terms_accepted_at], [first, move.agreement.acceptedAt])
      assert.deepEqual((await payoutRows()).filter(row => row.id.startsWith('stripe-dashboard-')).map(row => row.id), ['stripe-dashboard-acct_standard'])
    } finally { fetchMock.mock.restore() }
  } finally {
    await runtime.dispose()
  }
})

test('a failed Connect event keeps its error for Stripe to redeliver, and a processed one is not processed again', async () => {
  await withD1(async (db) => {
    let executions = 0
    const event = {
      id: 'evt_connect_test',
      type: 'v2.core.account.updated',
      payload: JSON.stringify({ id: 'evt_connect_test', type: 'v2.core.account.updated' }),
      processor: 'connect_marketplace' as const,
    }
    const receipt = () => db.prepare("SELECT processor, status, error, payload FROM stripe_webhook_events WHERE stripe_event_id='evt_connect_test'").first()
    await assert.rejects(processStripeWebhookEvent(db, event, async () => {
      executions += 1
      throw new Error('Stripe account read refused')
    }), /Stripe account read refused/)
    assert.deepEqual(await receipt(), { processor: 'connect_marketplace', status: 'failed', error: 'Stripe account read refused', payload: event.payload })
    const work = async () => { executions += 1 }
    await processStripeWebhookEvent(db, event, work)
    assert.equal(executions, 2, 'the redelivery runs the failed work again')
    assert.deepEqual(await receipt(), { processor: 'connect_marketplace', status: 'processed', error: null, payload: null })
    await processStripeWebhookEvent(db, event, work)
    assert.equal(executions, 2, 'a redelivery of a processed event does nothing')
  })
})
