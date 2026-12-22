import type { H3Event } from 'nitro'
import { readDashboardMemberResources, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import type { CloudflareEnv } from '~/server/utils/auth'
import { HTTPError } from 'nitro'
import { paymentsStripe, stripeConnectedAccountQuery, stripeConnectedAccountFromRow, STRIPE_CONNECT_ONBOARDING_COUNTRIES, type StripeConnectedAccount } from '~/server/utils/stripe-connect'

/**
 * The organization's Stripe Connect account as stored, in one D1 batch: Stripe's v2 account events keep its status and requirements
 * current (server/utils/stripe-connect-events.ts), so reading it asks Stripe nothing. Connecting it is an integration change (owner and
 * admin, per utils/organization-access.ts), and `can_manage` says whether the viewer may.
 */
export async function readConnect(event: H3Event, slug: string) {
  const plan = prepareConnect()
  return plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
}

/** The stored Connect account and the onboarding country beside it, as statements a screen's batch carries. */
export function prepareConnect() {
  return {
    queries: [
      stripeConnectedAccountQuery({ sql: BATCH_VIEWER.organization }),
      { query: `SELECT json_extract(payload_json, '$.source.details.country') AS country FROM onboarding_drafts
        WHERE organization_id = ${BATCH_VIEWER.organization} AND status = 'committed' ORDER BY committed_at DESC, id DESC LIMIT 1`, params: [] },
    ],
    async read({ env, db, organization, rows }: Pick<MemberResources, 'env' | 'db' | 'organization' | 'rows'>) {
      const can_manage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })
      const account = stripeConnectedAccountFromRow(rows[0]!.results[0])
      const answer = (rows[1]!.results[0] as { country: string | null } | undefined)?.country
      const countries = STRIPE_CONNECT_ONBOARDING_COUNTRIES
      const suggested_country = answer && countries.includes(answer) ? answer : null
      return { env, organization, db, can_manage, account, countries, suggested_country }
    },
  }
}

/**
 * The bank on file and when Stripe sends to it, read live from a ready account for the released iPhone app (contract/1.9.6-74), whose Payments screen
 * shows both. The web dashboard opens Stripe's own dashboard for them instead.
 */
export async function readConnectPayoutMethod(env: CloudflareEnv, account: StripeConnectedAccount | null) {
  if (!account?.stripe_account_id || account.status !== 'ready') return null
  const stripe = paymentsStripe(env, account.livemode)
  const [banks, settings] = await Promise.all([
    stripe.accounts.listExternalAccounts(account.stripe_account_id, { object: 'bank_account', limit: 100 }).autoPagingToArray({ limit: 10000 }),
    stripe.accounts.retrieve(account.stripe_account_id),
  ])
  const bank = banks.find(row => row.object === 'bank_account' && row.default_for_currency && row.currency === settings.default_currency)
  if (!bank || bank.object !== 'bank_account') return null
  const schedule = settings.settings?.payouts?.schedule
  if (!schedule) throw new HTTPError({ statusCode: 502, message: 'Stripe returned no payout schedule', data: { code: 'PAYOUT_METHOD_INVALID', field: 'payout.schedule' } })
  return { bank_name: bank.bank_name ?? null, last4: bank.last4, currency: bank.currency.toUpperCase(), schedule: { interval: schedule.interval, delay_days: schedule.delay_days } }
}
