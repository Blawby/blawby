// Moves one business to another payment fee method (#2729). Stripe fixes who
// collects fees when an account is configured, so the business gets a second
// Stripe account and new payments go there once Stripe has it ready. The steps
// around these commands are in docs/operations/release-and-outage-prevention.md,
// "Changing a business's payment fee method".
//
//   yarn payments:account --staging --org <slug>                       what is open on each account; writes nothing
//   yarn payments:account --staging --org <slug> --open standard --email <contact> --origin <https://…>
//   yarn payments:account --staging --org <slug> --link <acct_…> --origin <https://…>
//   yarn payments:account --staging --org <slug> --move <acct_…> --fee-mode standard --accepted-by <member email> --accepted-at <2026-12-31T09:00:00Z>
//   yarn payments:account --staging --org <slug> --move <earlier acct_…>    undoes a move
//
// --local, --staging or --production names the database. STRIPE_SECRET_KEY must
// be a test key for the first two and a live one for production.
import { parseArgs } from 'node:util'
import { Miniflare } from 'miniflare'
import { getPlatformProxy, startRemoteProxySession, unstable_readConfig } from 'wrangler'
import { queryAll, queryFirst, type DbClient } from '../server/db/index.ts'
import type { CloudflareEnv } from '../server/utils/auth.ts'
import { businessStripeAccount, createReplacementStripeAccount, moveStripeConnectedAccount } from '../server/domain/payments/change-account.ts'
import { readCheckoutSeller } from '../server/utils/billing-access.ts'
import { createStripeClient } from '../server/utils/stripe-client.ts'
import { buildStripeConnectOnboardingUrls, createStripeConnectOnboardingLink, getStripeConnectedAccount, paymentsStripe, servicedStripeAccountsQuery } from '../server/utils/stripe-connect.ts'
import { roleAllows } from '../server/utils/member-access.ts'
import { isPaymentsFeeMode, type PaymentsFeeMode } from '../shared/billing-model.ts'

const { values } = parseArgs({ strict: true, options: {
  local: { type: 'boolean', default: false }, staging: { type: 'boolean', default: false }, production: { type: 'boolean', default: false },
  org: { type: 'string' }, open: { type: 'string' }, link: { type: 'string' }, move: { type: 'string' },
  email: { type: 'string' }, origin: { type: 'string' }, 'fee-mode': { type: 'string' }, 'accepted-by': { type: 'string' }, 'accepted-at': { type: 'string' },
} })
if ([values.local, values.staging, values.production].filter(Boolean).length !== 1) throw new Error('Pass exactly one of --local, --staging or --production.')
const testKey = /^(sk|rk)_test_/u.test(process.env.STRIPE_SECRET_KEY ?? '')
if (values.production === testKey) throw new Error(values.production ? '--production needs a live STRIPE_SECRET_KEY.' : `${values.staging ? '--staging' : '--local'} needs a test STRIPE_SECRET_KEY.`)
const agreementGiven = Boolean(values['fee-mode'] || values['accepted-by'] || values['accepted-at'])
if (agreementGiven && !values.move) throw new Error('--fee-mode, --accepted-by and --accepted-at go with --move.')
if ([values.open, values.link, values.move].filter(Boolean).length > 1) throw new Error('Pass one of --open, --link or --move.')
const required = (name: 'org' | 'email' | 'origin') => values[name] ?? (() => { throw new Error(`--${name} is required.`) })()
const feeMode = (value: string | undefined): PaymentsFeeMode => {
  if (!isPaymentsFeeMode(value)) throw new Error('The fee method is standard or separate.')
  return value
}

async function openDatabase() {
  if (values.local) {
    const proxy = await getPlatformProxy<{ DB: DbClient }>({ configPath: 'wrangler.toml' })
    return { db: proxy.env.DB, close: () => proxy.dispose() }
  }
  const name = values.staging ? 'staging' : undefined
  const config = unstable_readConfig({ config: 'wrangler.toml', env: name }, { hideWarnings: true })
  const database = config.d1_databases.find((binding: { binding: string }) => binding.binding === 'DB')
  if (!database?.database_id) throw new Error(`wrangler.toml has no DB database_id for ${name ?? 'production'}`)
  const session = await startRemoteProxySession({ DB: { type: 'd1', database_id: database.database_id } })
  const runtime = new Miniflare({ workers: [{
    dev: { remoteProxyConnectionString: session.remoteProxyConnectionString },
    config: {
      name: 'change-payments-account', compatibilityDate: config.compatibility_date ?? '2024-11-01',
      manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
      env: { DB: { type: 'd1', id: database.database_id, dev: { remote: true } } },
    },
  }] })
  return { db: await runtime.getD1Database('DB') as unknown as DbClient, close: async () => { await runtime.dispose(); await session.dispose() } }
}

const { db, close } = await openDatabase()
try {
  const env = { ...process.env, DB: db } as unknown as CloudflareEnv
  const organization = await queryFirst<{ id: string; name: string; slug: string }>(db, 'SELECT id, name, slug FROM organization WHERE slug = ?', [required('org')])
  if (!organization) throw new Error('No business has that slug.')
  const current = await getStripeConnectedAccount(db, organization.id)
  if (!current?.stripe_account_id) throw new Error('This business has not set up payments; it chooses a fee method in Payments.')
  const stripe = paymentsStripe(env, current.livemode)
  const onboarding = async (stripeAccountId: string) => {
    const { returnUrl } = buildStripeConnectOnboardingUrls(required('origin'), organization.slug, current.livemode)
    // The refresh route opens the account that takes payments now, so an expired link is made again here.
    return createStripeConnectOnboardingLink(stripe, { stripeAccountId, returnUrl, refreshUrl: returnUrl })
  }

  if (values.open) {
    required('origin')
    const account = await createReplacementStripeAccount(stripe, current, { organizationName: organization.name, contactEmail: required('email'), feeMode: feeMode(values.open) })
    console.log(JSON.stringify({ stripe_account_id: account.id, onboarding_url: await onboarding(account.id) }, null, 2))
  } else if (values.link) {
    console.log(JSON.stringify({ onboarding_url: await onboarding((await businessStripeAccount(stripe, organization.id, values.link)).id) }, null, 2))
  } else if (values.move) {
    let agreement
    if (agreementGiven) {
      const member = await queryFirst<{ userId: string; role: string }>(db, 'SELECT m.userId, m.role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND lower(u.email) = lower(?)', [organization.id, values['accepted-by'] ?? ''])
      if (!member || !await roleAllows({ organizationId: organization.id, role: member.role, permissions: { payments: ['integration'] } })) {
        throw new Error('A new account needs --accepted-by, the owner or admin of this business who accepted the terms. An account it used before takes no --fee-mode, --accepted-by or --accepted-at.')
      }
      const acceptedAt = new Date(/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/u.test(values['accepted-at'] ?? '') ? values['accepted-at']! : NaN)
      if (!(acceptedAt.getTime() <= Date.now())) throw new Error('--accepted-at is when they accepted, with its time zone, such as 2026-12-31T09:00:00Z.')
      agreement = { feeMode: feeMode(values['fee-mode']), acceptedBy: member.userId, acceptedAt: acceptedAt.toISOString() }
    }
    const moved = await moveStripeConnectedAccount(db, env, { organizationId: organization.id, stripeAccountId: values.move, agreement })
    console.log(JSON.stringify({ stripe_account_id: moved.stripe_account_id, fee_mode: moved.fee_mode, fee_terms_version: moved.fee_terms_version, previous: { stripe_account_id: current.stripe_account_id, retained_at: moved.updated_at } }, null, 2))
  } else {
    const serviced = servicedStripeAccountsQuery(organization.id)
    const accounts = await queryAll<{ stripe_account_id: string; fee_mode: string; fee_terms_version: string | null; retained_at: string | null }>(db, serviced.query, serviced.params)
    const report = []
    for (const { stripe_account_id: id, ...agreement } of accounts) {
      const account = { stripeAccount: id }
      const [native, balance, pendingPayouts, payoutsInTransit, disputes, subscriptions, drafts, open, stored] = await Promise.all([
        stripe.v2.core.accounts.retrieve(id, { include: ['configuration.merchant', 'defaults', 'identity', 'requirements'] }),
        stripe.balance.retrieve({}, account),
        stripe.payouts.list({ status: 'pending', limit: 100 }, account),
        stripe.payouts.list({ status: 'in_transit', limit: 100 }, account),
        stripe.disputes.list({ limit: 100 }, account),
        stripe.subscriptions.list({ status: 'all', limit: 100 }, account),
        stripe.invoices.list({ status: 'draft', limit: 100 }, account),
        stripe.invoices.list({ status: 'open', limit: 100 }, account),
        queryFirst(db, `SELECT
          (SELECT COUNT(*) FROM payments WHERE organization_id = ?1 AND stripe_account_id = ?2 AND captured_amount = 0 AND checkout_expires_at > ?3) AS open_checkouts,
          (SELECT COUNT(*) FROM payments WHERE organization_id = ?1 AND stripe_account_id = ?2 AND captured_amount > refunded_amount) AS refundable_payments,
          (SELECT COUNT(*) FROM payment_refunds r JOIN payments p ON p.id = r.payment_id WHERE p.organization_id = ?1 AND p.stripe_account_id = ?2 AND r.status = 'pending') AS pending_refunds,
          (SELECT COUNT(*) FROM stripe_connected_customers WHERE stripe_account_id = ?2) AS customers_with_saved_methods,
          (SELECT COUNT(*) FROM bookings WHERE organization_id = ?1 AND json_extract(rent_settings_json, '$.autopay.stripe_account_id') = ?2) AS rent_autopay`,
        [organization.id, id, new Date().toISOString()]),
      ])
      const listed = (list: { data: unknown[]; has_more: boolean }, count = list.data.length) => list.has_more ? `${count} or more` : count
      report.push({ stripe_account_id: id, ...agreement,
        stripe: { dashboard: native.dashboard, responsibilities: native.defaults?.responsibilities, country: native.identity?.country, card_payments: native.configuration?.merchant?.capabilities?.card_payments?.status,
          requirements: native.requirements?.entries?.length ?? 0 },
        balance: { available: balance.available, pending: balance.pending }, payouts: { pending: listed(pendingPayouts), in_transit: listed(payoutsInTransit) },
        open_disputes: listed(disputes, disputes.data.filter(row => !['won', 'lost', 'warning_closed', 'prevented'].includes(row.status)).length),
        memberships: listed(subscriptions, subscriptions.data.filter(row => !['canceled', 'incomplete_expired'].includes(row.status)).length),
        invoices_to_collect: { draft: listed(drafts), open: listed(open) }, blawby: stored })
    }
    const seller = await readCheckoutSeller(db, organization.id)
    const subscriptionId = seller?.subscription?.stripeSubscriptionId
    const billing = createStripeClient(env.STRIPE_SECRET_KEY!)
    const preview = subscriptionId ? await billing.invoices.createPreview({ subscription: subscriptionId }) : null
    console.log(JSON.stringify({ plan: seller?.plan ?? null, next_invoice: preview?.lines.data.map(line => ({ description: line.description, quantity: line.quantity, amount: line.amount, currency: line.currency })) ?? null, accounts: report }, null, 2))
  }
} finally {
  await close()
}
