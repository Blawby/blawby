import { HTTPError } from 'nitro'
import type Stripe from 'stripe'
import { execute, queryFirst, type DbClient } from '~/server/db'
import { leaveForCard, voucherSpendAmount, type VoucherSpend, type VoucherTax } from '~/server/domain/gift-vouchers'
import type { CloudflareEnv } from '~/server/utils/auth'
import { getStripeConnectedAccount, paymentsStripe, stripeTaxActive } from '~/server/utils/stripe-connect'
import { stripeMinimumCharge, type CurrencyCode } from '~/shared/currencies'
import type { Price } from '~/shared/prices'

/** Stripe Tax's calculation for a purchase, located where Stripe says it can locate the buyer. */
export async function calculatePurchaseTax(stripe: Stripe, stripeAccount: string, purchase: {
  currency: string
  lines: Array<{ amount: number; quantity?: number; reference: string; tax_behavior: Price['tax_behavior']; tax_code: string | null }>
  shipping?: number
  located: Stripe.Tax.CalculationCreateParams.CustomerDetails
}) {
  try {
    return await stripe.tax.calculations.create({
      currency: purchase.currency.toLowerCase(),
      // An unspecified price takes the account's default tax behavior in Stripe Tax settings.
      line_items: purchase.lines.map(({ tax_behavior, tax_code, ...line }) => ({ ...line, ...(tax_behavior !== 'unspecified' ? { tax_behavior } : {}), ...(tax_code ? { tax_code } : {}) })),
      ...(purchase.shipping === undefined ? {} : { shipping_cost: { amount: purchase.shipping } }),
      customer_details: purchase.located,
    }, { stripeAccount })
  } catch (error) {
    if (error instanceof stripe.errors.StripeInvalidRequestError && error.code === 'customer_tax_location_invalid') throw new HTTPError({ statusCode: 409, statusMessage: error.message, data: { code: error.code }, cause: error })
    throw error
  }
}

/** How a voucher and a card share what is due with its tax: the voucher pays first, and a card pays nothing or at least Stripe's minimum. */
export function splitWithVoucher(spend: VoucherSpend, due: number, tax: VoucherTax | null, currency: CurrencyCode, needsCard = false) {
  const covering = tax ? { ...spend, tax_amount: Math.min(tax.tax, spend.available - spend.covered_amount) } : spend
  const voucher = tax ? { ...covering, amount: spend.fixed ? spend.amount : voucherSpendAmount(covering) } : spend
  const card = due + (tax?.tax ?? 0) - voucherSpendAmount(voucher)
  const short = card > 0 || needsCard ? stripeMinimumCharge(currency) - card : 0
  return short > 0 ? { voucher: leaveForCard(voucher, short), tax, card: card + short } : { voucher, tax, card }
}

/**
 * What a voucher and a card pay of a booking. The voucher is a payment, so when
 * it covers the whole price Stripe Tax calculates on the purchase as it does for
 * a card, and the voucher pays the tax on top with what it has left. Without the
 * guest here to locate, the tax waits for the card they enter at checkout, as it
 * does for any booking staff make.
 */
export async function shareWithVoucher(db: DbClient, env: CloudflareEnv, organizationId: string, spend: VoucherSpend, due: number, purchase: {
  currency: CurrencyCode; tax_behavior: Price['tax_behavior']; tax_code: string | null; reference: string
  /** The guest's own address; null when staff or an assistant makes the booking for them. */
  guestIp: string | null
}) {
  const untaxed = (needsCard = false) => splitWithVoucher(spend, due, null, purchase.currency, needsCard)
  if (spend.covered_amount !== due) return untaxed()
  const connected = await getStripeConnectedAccount(db, organizationId)
  if (!connected?.stripe_account_id) return untaxed()
  const stripe = paymentsStripe(env, connected.livemode)
  if (!await stripeTaxActive(stripe, { country: connected.country, stripe_account_id: connected.stripe_account_id })) return untaxed()
  if (!purchase.guestIp) return untaxed(true)
  const calculation = await calculatePurchaseTax(stripe, connected.stripe_account_id, {
    currency: purchase.currency, located: { ip_address: purchase.guestIp },
    lines: [{ amount: due, reference: purchase.reference, tax_behavior: purchase.tax_behavior, tax_code: purchase.tax_code }],
  })
  if (!calculation.id) throw new Error('Stripe Tax returned a calculation without an ID')
  return splitWithVoucher(spend, due, { stripe_account_id: connected.stripe_account_id, livemode: connected.livemode, calculation_id: calculation.id,
    tax: calculation.tax_amount_exclusive, tax_included: calculation.tax_amount_inclusive }, purchase.currency)
}

/**
 * Brings Stripe Tax's transactions level with what a voucher paid for a booking
 * and got back. A booking no card paid has no PaymentIntent to carry its
 * calculation, so its transaction is created here. Stripe reverses a card's
 * refund itself; the voucher's share of either is reversed here.
 */
export async function recordVoucherTax(env: CloudflareEnv, event: { organization_id: string; booking_id: string }): Promise<void> {
  const entry = await queryFirst<{
    id: string; tax_json: string | null; returned_id: string | null; returned_amount: number | null; returned_tax_json: string | null
    stripe_account_id: string | null; livemode: number | null; stripe_payment_intent_id: string | null; tax_calculated: number | null
  }>(env.DB, `SELECT d.id, d.tax_json, r.id AS returned_id, r.covered_amount AS returned_amount, r.tax_json AS returned_tax_json,
      p.stripe_account_id, p.livemode, p.stripe_payment_intent_id, p.captured_amount>0 AND json_extract(p.price_snapshot_json,'$.automatic_tax')=1 AS tax_calculated
    FROM gift_voucher_entries d
    LEFT JOIN gift_voucher_entries r ON r.organization_id=d.organization_id AND r.booking_id=d.booking_id AND r.kind='returned'
    LEFT JOIN payments p ON p.organization_id=d.organization_id AND p.id=d.payment_id
    WHERE d.organization_id=? AND d.booking_id=? AND d.kind='redeemed'`, [event.organization_id, event.booking_id])
  if (!entry) return
  const paid = entry.tax_json ? JSON.parse(entry.tax_json) as Partial<VoucherTax> & { transaction_id?: string } : null
  const save = (id: string, transaction: string) => execute(env.DB,
    "UPDATE gift_voucher_entries SET tax_json=json_set(COALESCE(tax_json,'{\"tax\":0,\"tax_included\":0}'),'$.transaction_id',?) WHERE id=? AND organization_id=?", [transaction, id, event.organization_id])
  const account = paid?.stripe_account_id ?? entry.stripe_account_id
  if (!account || !(paid?.calculation_id || entry.tax_calculated)) return
  const stripe = paymentsStripe(env, paid?.stripe_account_id ? paid.livemode === true : Boolean(entry.livemode))
  let original = paid?.transaction_id
  if (!original && paid?.calculation_id) {
    original = (await stripe.tax.transactions.createFromCalculation({ calculation: paid.calculation_id, reference: entry.id },
      { stripeAccount: account, idempotencyKey: `krabiclaw-voucher-tax:${entry.id}` })).id
    await save(entry.id, original)
  }
  if (!entry.returned_id) return
  const returned = entry.returned_tax_json ? JSON.parse(entry.returned_tax_json) as { tax: number; transaction_id?: string } : null
  if (returned?.transaction_id) return
  if (!original) {
    const { tax_transaction_attempts: attempts } = await stripe.tax.associations.find({ payment_intent: entry.stripe_payment_intent_id! }, { stripeAccount: account })
    original = attempts?.find(attempt => attempt.source === entry.stripe_payment_intent_id)?.committed?.transaction
    if (!original) throw new Error(`Stripe Tax has no transaction for ${entry.stripe_payment_intent_id}`)
  }
  const reversal = await stripe.tax.transactions.createReversal({
    mode: 'partial', original_transaction: original, flat_amount: -(entry.returned_amount! + (returned?.tax ?? 0)), reference: entry.returned_id,
  }, { stripeAccount: account, idempotencyKey: `krabiclaw-voucher-tax:${entry.returned_id}` })
  await save(entry.returned_id, reversal.id)
}
