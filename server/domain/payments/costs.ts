import Stripe from 'stripe'
import { parse } from 'csv-parse/sync'
import {executeBatch,queryAll,queryFirst,type DbClient} from '~/server/db'
import { type PaymentsFeeMode } from '~/shared/billing-model'
import {currencyFractionDigits,isCurrencyCode} from '~/shared/currencies'
import { paymentsBillingBasis, paymentsCostBillingBasis, quotePaymentsBillingFx, readPaymentsBillingBasis } from './fx'
import type {CloudflareEnv} from '~/server/utils/auth'
import {stripeLivemodeFromKey} from '~/server/utils/stripe-connect'
import {paymentUsageEventQuery,submitPaymentUsage,type PaymentUsage} from './usage'

const REPORT_SCALE=18n
/** Exact provider decimal at Stripe's own 18-decimal scale; the report itemizes fees below a minor unit. */
export function stripeFeeScaled(value:string):bigint {
 const match=/^(-?)(\d+)(?:\.(\d{1,18}))?$/u.exec(value)
 if(!match) throw new Error('Stripe fee amount must be an exact decimal')
 const scaled=BigInt(match[2]!)*10n**REPORT_SCALE+BigInt((match[3]??'').padEnd(Number(REPORT_SCALE),'0'))
 return match[1]? -scaled:scaled
}
/** A fee identity's exact total in minor units, rounded half away from zero once; never binary floating point or FX. */
export function stripeFeeMinor(scaled:bigint,currency:string):number {
 if(!isCurrencyCode(currency)) throw new Error(`Unsupported report currency ${currency}`)
 const unit=10n**(REPORT_SCALE-BigInt(currencyFractionDigits(currency)))
 const magnitude=scaled<0n?-scaled:scaled
 const result=Number((scaled<0n?-1n:1n)*((magnitude+unit/2n)/unit))
 if(!Number.isSafeInteger(result)) throw new Error('Stripe cost exceeds safe minor units')
 return result
}
function feeReportRows(csv: string): Record<string, string>[] {
 if (csv.length > 5_000_000) throw new Error('Stripe fee report exceeds bounded reconciliation size')
 return parse(csv, {
  bom: true, skip_empty_lines: true,
  columns: (headers: string[]) => {
   if (new Set(headers).size !== headers.length || !FEE_REPORT_COLUMNS.every(field => headers.includes(field))) {
    throw new Error('Stripe fee report schema mismatch')
   }
   return headers
  },
 }) as Record<string, string>[]
}
interface Snapshot { organization_id: string | null; amount: number; currency: string; revision: number; billing_basis_json: string | null }
interface ConnectedOwner { stripe_account_id: string; organization_id: string; fee_mode: PaymentsFeeMode }

async function readPayout(stripe: Stripe, payoutId: string, livemode: boolean, stripeAccount?: string) {
 try {
  const payout = await stripe.payouts.retrieve(payoutId, {}, { stripeAccount })
  if (payout.id !== payoutId || payout.livemode !== livemode) throw new Error('Stripe payout does not match the fee source')
  return payout
 } catch (error) {
  if (error instanceof Stripe.errors.StripeInvalidRequestError && error.statusCode === 404 && error.code === 'resource_missing') return null
  throw error
 }
}

async function payoutOwner(stripe: Stripe, payoutId: string, accounts: ConnectedOwner[], livemode: boolean) {
 for (const account of accounts) {
  if (await readPayout(stripe, payoutId, livemode, account.stripe_account_id)) return account
 }
 if (await readPayout(stripe, payoutId, livemode)) return null
 throw new Error(`Stripe payout ${payoutId} did not resolve to a connected account or the platform`)
}

export async function ingestStripeFeeReport(db: DbClient, livemode: boolean, csv: string, stripe: Stripe, env: CloudflareEnv) {
 const fees = new Map<string, { incurredBy: string; balanceId: string; currency: string; scaled: bigint; incurredAt: string }>()
 for (const row of feeReportRows(csv)) {
  const currency = row.currency!.toUpperCase()
  if (!isCurrencyCode(currency)) throw new Error(`Unsupported report currency ${currency}`)
  const incurredBy = row.incurred_by!
  const feeId = row.fee_transaction_id!
  const source = `stripe-fee:${Number(livemode)}:${feeId}:${incurredBy}:${currency}`
  const timestamp = row.incurred_at!
  const incurredAt = new Date(/[Zz]|[+-]\d{2}:?\d{2}$/u.test(timestamp) ? timestamp : timestamp.replace(' ', 'T') + 'Z').toISOString()
  const previous = fees.get(source)
  fees.set(source, { incurredBy, balanceId: row.balance_transaction_id!, currency, scaled: stripeFeeScaled(row.amount!) + stripeFeeScaled(row.tax || '0') + (previous?.scaled ?? 0n), incurredAt: previous?.incurredAt ?? incurredAt })
 }
 const payoutGroups = new Map<string, Set<string>>()
 for (const row of fees.values()) {
  if (!row.incurredBy.startsWith('po_')) continue
  if (!row.balanceId.startsWith('txn_')) throw new Error('Stripe payout fee has no posted balance transaction')
  const group = payoutGroups.get(row.balanceId) ?? new Set<string>()
  group.add(row.incurredBy)
  payoutGroups.set(row.balanceId, group)
 }
 if (payoutGroups.size) {
  const accounts = await queryAll<ConnectedOwner>(db, `SELECT stripe_account_id,organization_id,fee_mode FROM stripe_connected_accounts WHERE livemode=? AND stripe_account_id IS NOT NULL
   UNION SELECT stripe_account_id,organization_id,fee_mode FROM payment_servicing_tenants WHERE livemode=? ORDER BY stripe_account_id`, [Number(livemode), Number(livemode)])
  if (new Set(accounts.map(account => account.stripe_account_id)).size !== accounts.length) throw new Error('Stripe connected account has ambiguous workspace attribution')
  const payouts = new Map<string, ConnectedOwner | null>()
  for (const [balanceId, payoutIds] of payoutGroups) {
   const group = [...fees].filter(([, row]) => row.balanceId === balanceId)
   const owners = new Set<ConnectedOwner | null>()
   for (const id of payoutIds) {
    if (!payouts.has(id)) payouts.set(id, await payoutOwner(stripe, id, accounts, livemode))
    owners.add(payouts.get(id) ?? null)
   }
   if (owners.size > 1 || group.some(([, row]) => !payoutIds.has(row.incurredBy) && row.incurredBy !== balanceId)) {
    throw new Error(`Stripe balance transaction ${balanceId} cannot be allocated to one workspace at its posted amount`)
   }
   const owner = owners.values().next().value
   if (owner) {
    const balance = await stripe.balanceTransactions.retrieve(balanceId)
    const currency = balance.currency.toUpperCase()
    if (balance.id !== balanceId || balance.reporting_category !== 'fee' || group.some(([, row]) => row.currency !== currency)) {
     throw new Error(`Stripe balance transaction ${balanceId} does not match the reported payout fee`)
    }
    const source = `stripe-fee:${Number(livemode)}:${balanceId}:${currency}`
    await recordStripeFee(db, stripe, env, {
     source, incurredBy: balanceId, currency, amount: -balance.net, incurredAt: new Date(balance.created * 1000).toISOString(), tenant: owner.organization_id, feeMode: owner.fee_mode,
    }, group.map(([sourceId]) => sourceId))
   }
  }
 }
 for (const [source, row] of fees) {
  if (payoutGroups.has(row.balanceId)) continue
  const amount = stripeFeeMinor(row.scaled, row.currency)
  const candidates = await queryAll<{ id: string; organization_id: string; fee_mode: PaymentsFeeMode }>(db, `
   SELECT p.id,p.organization_id,COALESCE(json_extract(p.price_snapshot_json,'$.fee_mode'),'separate') AS fee_mode FROM payments p WHERE p.livemode=?
   AND (p.stripe_charge_id=? OR p.stripe_payment_intent_id=?
   OR EXISTS(SELECT 1 FROM payment_refunds r WHERE r.payment_id=p.id AND r.stripe_refund_id=?)
   OR EXISTS(SELECT 1 FROM payment_disputes d WHERE d.payment_id=p.id AND d.stripe_dispute_id=?)) LIMIT 2`,
  [Number(livemode), row.incurredBy, row.incurredBy, row.incurredBy, row.incurredBy])
  const payment = candidates[0]
  const connected = row.incurredBy.startsWith('acct_') ? await queryAll<ConnectedOwner>(db, `
   SELECT stripe_account_id,organization_id,fee_mode FROM stripe_connected_accounts WHERE stripe_account_id=? AND livemode=?
   UNION SELECT stripe_account_id,organization_id,fee_mode FROM payment_servicing_tenants WHERE stripe_account_id=? AND livemode=? LIMIT 2`,
  [row.incurredBy, Number(livemode), row.incurredBy, Number(livemode)]) : []
  if (candidates.length > 1 || connected.length > 1) throw new Error('Stripe fee has ambiguous workspace attribution')
  const tenant = payment?.organization_id ?? connected[0]?.organization_id ?? null
  await recordStripeFee(db, stripe, env, { source, incurredBy: row.incurredBy, currency: row.currency, amount, incurredAt: row.incurredAt, tenant, feeMode: payment?.fee_mode ?? connected[0]?.fee_mode, paymentId: payment?.id })
 }
}

async function recordStripeFee(db: DbClient, stripe: Stripe, env: CloudflareEnv, fee: {
 source: string; incurredBy: string; currency: string; amount: number; incurredAt: string; tenant: string | null; feeMode?: PaymentsFeeMode; paymentId?: string
}, superseded: string[] = []) {
 const { source, incurredBy, currency, amount, incurredAt, tenant, paymentId } = fee
 if (superseded.length && await queryFirst(db, `SELECT 1 FROM payment_cost_snapshots
  WHERE organization_id IS NOT NULL AND source_id IN (SELECT value FROM json_each(?)) LIMIT 1`, [JSON.stringify(superseded)])) {
  throw new Error(`Stripe payout fee ${incurredBy} has already been assigned from an itemized row`)
 }
 const old = await queryFirst<Snapshot>(db, 'SELECT organization_id,amount,currency,revision,billing_basis_json FROM payment_cost_snapshots WHERE source_id=?', [source])
 if (old && old.currency !== currency) throw new Error('Stripe fee currency changed for native identity')
 if (old?.organization_id && old.organization_id !== tenant) throw new Error('Stripe fee attribution changed for an already billed native identity')
 if (old?.amount === amount && (old.organization_id || !tenant)) return

 const separatelyBilled = tenant && fee.feeMode === 'separate'
 const previous = old?.organization_id ? old.amount : 0
 const delta = amount - previous
 const revision = (old?.revision ?? 0) + 1
 if (!isCurrencyCode(currency)) throw new Error('Unsupported native fee currency')
 const retainedQuote = old?.billing_basis_json ? readPaymentsBillingBasis(old.billing_basis_json, old.amount, old.currency).fx_quote : null
 const quote = retainedQuote ?? (separatelyBilled ? await quotePaymentsBillingFx(stripe, currency) : null)
 const basis = separatelyBilled ? paymentsBillingBasis(amount, currency, quote) : null
 const usage: PaymentUsage | null = tenant && separatelyBilled && delta ? {
  organizationId: tenant, paymentId: paymentId, kind: old?.organization_id ? 'stripe_cost_adjustment' : 'stripe_cost',
  currency: currency, amount: delta, billingBasis: paymentsCostBillingBasis(previous, amount, currency, quote),
  sourceId: `${source}:revision:${revision}`, occurredAt: incurredAt,
 } : null
 if (usage) await submitPaymentUsage(db, env, usage)
 const [snapshot] = await executeBatch(db, [{
  query: `INSERT INTO payment_cost_snapshots(source_id,organization_id,payment_id,incurred_by,currency,amount,billing_basis_json,incurred_at,revision,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET organization_id=excluded.organization_id,payment_id=excluded.payment_id,
   amount=excluded.amount,billing_basis_json=excluded.billing_basis_json,incurred_at=excluded.incurred_at,revision=excluded.revision,updated_at=excluded.updated_at
   WHERE payment_cost_snapshots.revision=?`,
  params: [source, tenant, paymentId ?? null, incurredBy, currency, amount, basis ? JSON.stringify(basis) : null,
   incurredAt, revision, new Date().toISOString(), old?.revision ?? 0],
 }, ...(usage ? [paymentUsageEventQuery(usage, { query: 'SELECT 1 WHERE changes()=1' })] : []),
 ...(superseded.length ? [{
  query: `DELETE FROM payment_cost_snapshots WHERE organization_id IS NULL AND source_id IN (SELECT value FROM json_each(?))
   AND EXISTS (SELECT 1 FROM payment_cost_snapshots WHERE source_id=? AND organization_id=? AND amount=?)`,
  params: [JSON.stringify(superseded), source, tenant, amount],
 }] : [])], { operation: 'Reconcile native attributable Stripe costs' })
 if (snapshot?.meta.changes !== 1) throw new Error('Stripe cost changed during reconciliation')
}

const STRIPE_FEE_REPORT_TYPE = 'all_fees.balance_transaction_created.itemized.2'
const FEE_REPORT_LOOKBACK = 35 * 86_400
const FEE_REPORT_COLUMNS = ['fee_transaction_id', 'balance_transaction_id', 'incurred_by', 'currency', 'amount', 'tax', 'incurred_at']

export async function ingestStripeFeeReportEvent(db: DbClient, stripe: Stripe, env: CloudflareEnv, event: Stripe.Event) {
 if (event.account) return
 if (event.type === 'reporting.report_type.updated') {
  const reportType = event.data.object
  if (reportType.id !== STRIPE_FEE_REPORT_TYPE || !event.livemode) return
  if (!reportType.livemode || !stripeLivemodeFromKey(env.STRIPE_SECRET_KEY!)) throw new Error('Stripe fee report type mode mismatch')
  const end = reportType.data_available_end - 1
  const start = Math.max(end - FEE_REPORT_LOOKBACK, reportType.data_available_start + 1)
  if (start >= end) return
  await stripe.reporting.reportRuns.create({
   report_type: STRIPE_FEE_REPORT_TYPE,
   parameters: { interval_start: start, interval_end: end, timezone: 'Etc/UTC', columns: FEE_REPORT_COLUMNS },
  }, { idempotencyKey: `fees:1:${end}:balance-transactions` })
  return
 }
 if (event.type !== 'reporting.report_run.succeeded' && event.type !== 'reporting.report_run.failed') return
 const run = event.data.object
 if (run.report_type !== STRIPE_FEE_REPORT_TYPE || run.parameters.timezone !== 'Etc/UTC'
     || JSON.stringify(run.parameters.columns) !== JSON.stringify(FEE_REPORT_COLUMNS)) return
 if (!run.livemode || !event.livemode || !stripeLivemodeFromKey(env.STRIPE_SECRET_KEY!)) throw new Error('Stripe fee report mode mismatch')
 if (run.status === 'failed') throw new Error(`Stripe fee report ${run.id} failed: ${run.error ?? 'No provider reason returned'}`)
 if (run.status !== 'succeeded' || !run.result?.url) throw new Error(`Stripe fee report ${run.id} has no result`)
 const url = new URL(run.result.url)
 if (url.protocol !== 'https:' || (url.hostname !== 'files.stripe.com' && url.hostname !== 'api.stripe.com')) throw new Error('Unexpected native fee report origin')
 const response = await fetch(url, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` }, redirect: 'manual' })
 if (!response.ok) throw new Error(`Stripe fee report download failed (${response.status})`)
 await ingestStripeFeeReport(db, run.livemode, await response.text(), stripe, env)
}
