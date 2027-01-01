import { HTTPError } from 'nitro'
import type Stripe from 'stripe'
import { execute, queryFirst, type DbClient } from '~/server/db'
import type { VoucherSubject, VoucherTax } from '~/server/domain/gift-vouchers'
import type { OrderSnapshot } from '~/server/domain/goods'
import type { CloudflareEnv } from '~/server/utils/auth'
import { getStripeConnectedAccount, paymentsStripe, stripeTaxActive } from '~/server/utils/stripe-connect'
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

/** Goods are taxed where they are delivered, or at the location where they are collected; null when they are sent by email. */
export function orderTaxLocation(order: Omit<OrderSnapshot, 'number'>) {
  const address = order.shipping_details?.address ?? order.pickup_address
  if (order.delivery_method === 'pickup' && !address) throw new HTTPError({ statusCode: 409, statusMessage: 'The pickup location has no address to calculate tax for', data: { code: 'pickup_address_missing' } })
  return address ? taxLocation(address, 'shipping') : null
}

export const orderTaxLines = (order: Pick<OrderSnapshot, 'shipping' | 'lines'>, reference: string) => ({
  shipping: order.shipping?.amount,
  lines: order.lines.map((line, index) => ({ amount: line.amount, quantity: line.quantity, reference: `${reference}:${index}`, tax_behavior: line.tax_behavior, tax_code: line.tax_code })),
})

export const taxLocation = (address: { country: string | null; line1?: string | null; line2?: string | null; city?: string | null; state?: string | null; postal_code?: string | null }, source: 'billing' | 'shipping') => ({
  address: { country: address.country!, line1: address.line1, line2: address.line2, city: address.city, state: address.state, postal_code: address.postal_code }, address_source: source,
})

/** Stripe Tax's calculation as a voucher's purchase keeps it. */
export function voucherTaxFrom(calculation: Stripe.Tax.Calculation, account: { stripe_account_id: string; livemode: boolean }): VoucherTax {
  if (!calculation.id) throw new Error('Stripe Tax returned a calculation without an ID')
  return { ...account, calculation_id: calculation.id, tax: calculation.tax_amount_exclusive, tax_included: calculation.tax_amount_inclusive }
}

/** Whether the business collects tax through Stripe Tax, which needs the address a buyer gives at checkout. */
export async function collectsTax(db: DbClient, env: CloudflareEnv, organizationId: string): Promise<boolean> {
  const connected = await getStripeConnectedAccount(db, organizationId)
  if (!connected?.stripe_account_id) return false
  return stripeTaxActive(paymentsStripe(env, connected.livemode), { country: connected.country, stripe_account_id: connected.stripe_account_id })
}

/**
 * Brings Stripe Tax's transactions level with what a voucher paid for a booking
 * or order and got back. A purchase no card paid has no PaymentIntent to carry its
 * calculation, so its transaction is created here. Stripe reverses a card's
 * refund itself; the voucher's share of either is reversed here.
 */
export async function recordVoucherTax(env: CloudflareEnv, event: { organization_id: string; subject: VoucherSubject }): Promise<void> {
  const [column, subject] = Object.entries(event.subject)[0]!
  const entry = await queryFirst<{
    id: string; tax_json: string | null; returned_id: string | null; returned_amount: number | null; returned_tax_json: string | null
    stripe_account_id: string | null; livemode: number | null; stripe_payment_intent_id: string | null; tax_calculated: number | null
  }>(env.DB, `SELECT d.id, d.tax_json, r.id AS returned_id, r.covered_amount AS returned_amount, r.tax_json AS returned_tax_json,
      p.stripe_account_id, p.livemode, p.stripe_payment_intent_id, p.captured_amount>0 AND json_extract(p.price_snapshot_json,'$.automatic_tax')=1 AS tax_calculated
    FROM gift_voucher_entries d
    LEFT JOIN gift_voucher_entries r ON r.organization_id=d.organization_id AND r.${column}=d.${column} AND r.kind='returned'
    LEFT JOIN payments p ON p.organization_id=d.organization_id AND p.id=d.payment_id
    WHERE d.organization_id=? AND d.${column}=? AND d.kind='redeemed'`, [event.organization_id, subject])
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
