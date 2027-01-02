import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { CloudflareEnv } from '~/server/utils/auth'
import { publishedPaymentTermsQuery } from '~/server/utils/content/pages'
import {
  accountProjection, CONNECT_ORGANIZATION_KEY, connectedAccountParams, deriveStripeConnectStatus, enrollSeparateBilling, getStripeConnectedAccount,
  paymentsStripe, STRIPE_CONNECT_ACCOUNT_INCLUDE, type StripeConnectedAccount,
} from '~/server/utils/stripe-connect'
import { PAYMENTS_FEE_TERMS_VERSION, type PaymentsFeeMode } from '~/shared/billing-model'
import type Stripe from 'stripe'

/**
 * A second Stripe account for a business changing its fee method, opened
 * beside the one it has. Checkout stays on the current account until
 * `moveStripeConnectedAccount` finds this one ready.
 */
export async function createReplacementStripeAccount(stripe: Stripe, current: StripeConnectedAccount, input: { organizationName: string; contactEmail: string; feeMode: PaymentsFeeMode }) {
  if (!current.stripe_account_id) throw new Error('This business has no Stripe account to replace')
  if (current.fee_mode === input.feeMode) throw new Error(`This business is already on ${input.feeMode}`)
  return stripe.v2.core.accounts.create(
    connectedAccountParams({ ...input, organizationId: current.organization_id, country: current.country }),
    { idempotencyKey: `blawby-connect-replacement:${input.feeMode}:${current.stripe_account_id}` },
  )
}

/** A Stripe account opened for this business, whether or not it has taken payments. */
export async function businessStripeAccount(stripe: Stripe, organizationId: string, stripeAccountId: string) {
  const account = await stripe.v2.core.accounts.retrieve(stripeAccountId, { include: STRIPE_CONNECT_ACCOUNT_INCLUDE })
  if (account.metadata?.[CONNECT_ORGANIZATION_KEY] !== organizationId) throw new Error('That Stripe account was not opened for this business')
  return account
}

/**
 * Sends a business's new payments to another Stripe account of its own: the
 * replacement for its fee method, or an earlier account when a move is undone.
 * The account it leaves is kept with its agreement, so its refunds, disputes,
 * renewals and late Stripe costs are still handled as they were agreed.
 */
export async function moveStripeConnectedAccount(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; stripeAccountId: string
  /** The agreement for an account the business has not used before. */
  agreement?: { feeMode: PaymentsFeeMode; acceptedBy: string; acceptedAt: string }
}): Promise<StripeConnectedAccount> {
  const { organizationId, stripeAccountId } = input
  const current = await getStripeConnectedAccount(db, organizationId)
  if (!current?.stripe_account_id) throw new Error('This business has no Stripe account to replace')
  if (current.stripe_account_id === stripeAccountId) throw new Error('This business already takes payments on that Stripe account')
  const earlier = await queryFirst<{ fee_mode: PaymentsFeeMode; fee_terms_version: string | null; fee_terms_accepted_by: string | null; fee_terms_accepted_at: string | null }>(db,
    'SELECT fee_mode, fee_terms_version, fee_terms_accepted_by, fee_terms_accepted_at FROM payment_servicing_tenants WHERE organization_id = ? AND stripe_account_id = ? AND livemode = ?',
    [organizationId, stripeAccountId, Number(current.livemode)])
  if (earlier && input.agreement) throw new Error(`The business used that Stripe account before; it keeps the ${earlier.fee_mode} agreement it had. Leave out the fee method and who accepted it`)
  if (!earlier && !input.agreement) throw new Error('A new Stripe account needs the fee method and who accepted its terms')
  if (!earlier && !await queryFirst(db, publishedPaymentTermsQuery.query, publishedPaymentTermsQuery.params)) throw new Error('The Blawby Payments terms are not published')
  const agreement = earlier ?? { fee_mode: input.agreement!.feeMode, fee_terms_version: PAYMENTS_FEE_TERMS_VERSION, fee_terms_accepted_by: input.agreement!.acceptedBy, fee_terms_accepted_at: input.agreement!.acceptedAt }

  const stripe = paymentsStripe(env, current.livemode)
  // An earlier account is the business's by its stored row; one from before the rename carries another metadata key.
  const account = earlier
    ? await stripe.v2.core.accounts.retrieve(stripeAccountId, { include: STRIPE_CONNECT_ACCOUNT_INCLUDE })
    : await businessStripeAccount(stripe, organizationId, stripeAccountId)
  if (account.livemode !== current.livemode) throw new Error('That Stripe account is in another mode')
  const projection = accountProjection({ ...current, fee_mode: agreement.fee_mode }, account)
  if (!projection.financialContractSupported) throw new Error(`Stripe did not configure that account for ${agreement.fee_mode} fees in ${current.country}`)
  const status = deriveStripeConnectStatus(projection)
  if (status !== 'ready') throw new Error(`Stripe is not ready to take payments on that account: ${status}`)
  if (agreement.fee_mode === 'separate') await enrollSeparateBilling(db, env, { ...current, fee_terms_version: agreement.fee_terms_version })

  const now = new Date().toISOString()
  const from = [organizationId, current.stripe_account_id]
  const writes = await executeBatch(db, [
    { query: `INSERT INTO payment_servicing_tenants (organization_id, stripe_account_id, livemode, fee_mode, fee_terms_version, fee_terms_accepted_by, fee_terms_accepted_at, retained_at)
        SELECT organization_id, stripe_account_id, livemode, fee_mode, fee_terms_version, fee_terms_accepted_by, fee_terms_accepted_at, ?
        FROM stripe_connected_accounts WHERE organization_id = ? AND stripe_account_id = ?`, params: [now, ...from] },
    { query: `DELETE FROM payment_servicing_tenants WHERE organization_id = ? AND stripe_account_id = ? AND livemode = ?
        AND EXISTS (SELECT 1 FROM stripe_connected_accounts WHERE organization_id = ? AND stripe_account_id = ?)`,
    params: [organizationId, stripeAccountId, Number(current.livemode), ...from] },
    { query: `UPDATE stripe_connected_accounts SET stripe_account_id = ?, fee_mode = ?, fee_terms_version = ?, fee_terms_accepted_by = ?, fee_terms_accepted_at = ?,
        country = ?, status = ?, card_payments_status = ?, requirements_json = ?, stripe_refreshed_at = ?, last_error = NULL, updated_at = ?
        WHERE organization_id = ? AND stripe_account_id = ?`,
    params: [stripeAccountId, agreement.fee_mode, agreement.fee_terms_version, agreement.fee_terms_accepted_by, agreement.fee_terms_accepted_at, projection.country, status,
      projection.cardPaymentsStatus, JSON.stringify(projection.requirements), projection.stripeRefreshedAt, now, ...from] },
    publicResourceCacheInvalidationQuery(organizationId, 'payments-account', { query: 'changes() = 1', params: [] }),
  ], { operation: 'Move payments to another Stripe account' })
  if (writes[2]?.meta.changes !== 1) throw new Error('The business’s Stripe account changed during the move')
  return (await getStripeConnectedAccount(db, organizationId))!
}
