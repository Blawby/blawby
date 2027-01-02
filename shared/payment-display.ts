import { platformText } from './platform-locales'
import {currencyFractionDigits,isCurrencyCode} from './currencies'
import {formatMinorAmount} from './prices'
import { formatTimestamp } from '../utils/timezone'
import type {CurrencyCode} from './currencies'
import type { CatalogRow } from './catalog-screen'
import type { StripeConnectStatus } from '~/server/utils/stripe-connect'

export interface PaymentDisplay {
 id:string
 currency:CurrencyCode
 /** What the payment is for: the total charged when it is captured in full. */
 amount:number
 captured_amount:number
 refunded_amount:number
 /** The credit-card surcharge Stripe charged inside `captured_amount`. */
 surcharge_amount:number
 receipt_url:string|null
}
export interface PaymentRefundDisplay {id:string;amount:number|null;status:string;note:string|null;created_at:string}
export function paymentDisplay(value:unknown):PaymentDisplay {
 if(!value||typeof value!=='object'||!('id' in value)||typeof value.id!=='string'||!('currency' in value)||!isCurrencyCode(value.currency)||!('amount' in value)||typeof value.amount!=='number'||!Number.isSafeInteger(value.amount)||value.amount<0||!('captured_amount' in value)||typeof value.captured_amount!=='number'||!Number.isSafeInteger(value.captured_amount)||value.captured_amount<0||!('refunded_amount' in value)||typeof value.refunded_amount!=='number'||!Number.isSafeInteger(value.refunded_amount)||value.refunded_amount<0||!('surcharge_amount' in value)||typeof value.surcharge_amount!=='number'||!Number.isSafeInteger(value.surcharge_amount)||value.surcharge_amount<0||!('receipt_url' in value)||(value.receipt_url!==null&&typeof value.receipt_url!=='string'))throw new Error('Invalid payment detail')
 if(value.refunded_amount>value.captured_amount||value.surcharge_amount>value.captured_amount)throw new Error('Invalid payment state')
 return {id:value.id,currency:value.currency,amount:value.amount,captured_amount:value.captured_amount,refunded_amount:value.refunded_amount,surcharge_amount:value.surcharge_amount,receipt_url:value.receipt_url}
}
export function paymentRefundsDisplay(value:unknown):PaymentRefundDisplay[] {
 if(!Array.isArray(value))throw new Error('Invalid payment refunds')
 return value.map((refund:unknown)=>{
  if(!refund||typeof refund!=='object'||!('id' in refund)||typeof refund.id!=='string'||!('amount' in refund)||!(refund.amount===null||(typeof refund.amount==='number'&&Number.isSafeInteger(refund.amount)&&refund.amount>0))||!('status' in refund)||typeof refund.status!=='string')throw new Error('Invalid payment refund')
  if(!['queued','creating','pending','requires_action','succeeded','failed','canceled'].includes(refund.status))throw new Error('Invalid payment refund state')
  if(!('created_at' in refund)||typeof refund.created_at!=='string')throw new Error('Invalid payment refund date')
  return {id:refund.id,amount:refund.amount as number|null,status:refund.status,note:'note' in refund&&typeof refund.note==='string'?refund.note:null,created_at:refund.created_at}
 })
}
/** One catalog currency formatter for payment principal and fee projections. */
export function paymentMoney(amount:unknown,currency:unknown,locale?:string,precision?:Parameters<typeof formatMinorAmount>[3]):string {
 if(typeof amount!=='number'||!Number.isSafeInteger(amount)||!isCurrencyCode(currency))throw new Error('Invalid currency-safe payment amount')
 const value=amount
 return `${value<0?'-':''}${formatMinorAmount(Math.abs(value),currency,locale,precision)}`
}
/** Amounts in the host’s sent and requested history. */
export function paymentHistoryMoney(amount: number, currency: string, locale: string): string {
  if (!isCurrencyCode(currency)) throw new Error('Invalid payment history currency')
  const digits = currencyFractionDigits(currency)
  const value = amount / 10 ** digits
  if (currency === 'USD') return `${paymentMoney(amount, currency, locale, 'omit_whole_fraction')} ${currency}`
  return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: 0, maximumFractionDigits: digits }).format(value)
}
/** What a reader is told about a payment, in the words the booking screen uses; one place for both the business and the buyer. */
export function paymentStateLabel(payment:Pick<PaymentDisplay,'captured_amount'|'refunded_amount'>,locale:string='en'):string {
 if(payment.captured_amount>0){
  if(payment.refunded_amount===payment.captured_amount)return platformText(locale, 'cms.refunded')
  if(payment.refunded_amount>0)return platformText(locale, 'cms_metadata.stay.partially_refunded')
  return platformText(locale, 'cms.paid')
 }
 return platformText(locale, 'cms_metadata.registry.not_paid_1e6a78')
}

/** A purchase a gift voucher paid whole reads as that: no card was charged. */
export const purchaseStateLabel = (payment: Pick<PaymentDisplay, 'amount' | 'captured_amount' | 'refunded_amount'>, voucher: { refunded: number } | null, locale = 'en') =>
  payment.amount === 0 && voucher ? platformText(locale, voucher.refunded ? 'gift_vouchers.returned' : 'gift_vouchers.paid_by_voucher') : paymentStateLabel(payment, locale)

type BookingMoney = { paid_minor: number; refunded_minor: number; payment_status: 'unpaid' | 'partial' | 'paid' | 'overpaid' | null }

/** A booking that is paid up but has money refunded reads Refunded or Partially refunded, never Paid; null where the ledger's own status says it. */
export function refundedBookingLabel(money: BookingMoney, locale: string): string | null {
 if(!money.refunded_minor||(money.payment_status!=='paid'&&money.payment_status!=='overpaid'))return null
 return paymentStateLabel({captured_amount:money.paid_minor+money.refunded_minor,refunded_amount:money.refunded_minor},locale)
}

/** What a booking's ledger shows as paid. With a refund it is Stripe's three figures: the amount paid, what was refunded and the net after refunds. */
export function bookingPaidRows(money: Pick<BookingMoney,'paid_minor'|'refunded_minor'>, locale: string): { id: 'paid' | 'refunded' | 'net'; label: string; minor: number }[] {
 if(!money.refunded_minor)return [{id:'paid',label:platformText(locale,'cms.paid'),minor:money.paid_minor}]
 return [{id:'paid',label:platformText(locale,'cms.amount_paid'),minor:money.paid_minor+money.refunded_minor},
  {id:'refunded',label:platformText(locale,'cms.refunded'),minor:money.refunded_minor},
  {id:'net',label:platformText(locale,'cms.net_after_refunds'),minor:money.paid_minor}]
}

export const paymentReceiptLabel = (locale = 'en') => platformText(locale, 'cms.get_receipt')

export function paymentDisplayLines(payment: PaymentDisplay, refunds: PaymentRefundDisplay[], locale: string, timeZone: string) {
  const money = (amount: number) => paymentMoney(amount, payment.currency, locale)
  const lines: { id: string; label: string; amount: string; detail?: string }[] = [{
    id: 'amount-paid',
    label: payment.captured_amount > 0 ? platformText(locale, 'cms.amount_paid') : paymentStateLabel(payment, locale),
    amount: money(payment.captured_amount),
    ...(payment.surcharge_amount ? { detail: platformText(locale, 'cms.includes_a_value_1_card_surcharge', { value_1: money(payment.surcharge_amount) }) } : {}),
  }]
  // Each refund reads once: its state, its amount and the day it was sent, with the host's note. A refund made outside Blawby
  // (in Stripe's dashboard) has no row of its own and reads as Refunded.
  const sent = refunds.filter(refund => refund.status === 'succeeded')
  const whole = sent.find(refund => refund.amount === null)
  const named = sent.reduce((sum, refund) => sum + (refund.amount ?? 0), 0)
  const outside = whole ? 0 : payment.refunded_amount - named
  if (outside > 0) lines.push({ id: 'amount-refunded', label: platformText(locale, 'cms.refunded'), amount: money(outside) })
  for (const refund of refunds) {
    const label = platformText(locale, refund.status === 'succeeded' ? 'cms.refund_sent' : refund.status === 'failed' ? 'cms.refund_failed'
      : refund.status === 'canceled' ? 'cms.refund_cancelled' : 'cms.refund_on_its_way')
    const amount = refund.amount !== null ? money(refund.amount) : refund === whole ? money(payment.refunded_amount - named)
      : platformText(locale, 'cms.everything_still_held_for_this_payment')
    lines.push({ id: refund.id, label, amount, detail: [formatTimestamp(refund.created_at, locale, timeZone, { dateStyle: 'medium' }), refund.note ? `“${refund.note}”` : null].filter(Boolean).join(' · ') })
  }
  return lines
}

/** Where a payment opens in the dashboard: the booking it paid for, otherwise the purchase itself. */
export function paymentTransactionPath(organizationSlug: string, paymentId: string, bookingId: string | null) {
  const base = `/dashboard/${encodeURIComponent(organizationSlug)}/bookings`
  return bookingId ? `${base}/${encodeURIComponent(bookingId)}` : `${base}/payment/${encodeURIComponent(paymentId)}`
}

/** A payment's rows on a booking or purchase screen: what was paid, refunded or is still refunding, then its receipt. Days read in `timeZone`, the record's own. `to` opens the payment from its first line; a screen with one payment names its rows without the payment's id (`own`). */
export function paymentRows({ payment, refunds }: { payment: PaymentDisplay; refunds: PaymentRefundDisplay[] }, locale: string, timeZone: string, { group = 'payments', to, own = false }: { group?: string; to?: string; own?: boolean } = {}): CatalogRow[] {
  const id = (part: string) => own ? part : `${payment.id}-${part}`
  return [
    // A line's amount sits at its end, so the day a refund was sent and the host's note read under its label.
    ...paymentDisplayLines(payment, refunds, locale, timeZone).map((line, at) => ({ id: id(line.id), group, label: line.label, value: line.amount, value_align: 'end' as const,
      ...(line.detail ? { summary: line.detail } : {}), ...(to && at === 0 ? { to } : {}) })),
    ...(payment.receipt_url ? [{ id: id('receipt'), group, label: paymentReceiptLabel(locale), icon: 'i-lucide-receipt', symbol: 'receipt', external_url: payment.receipt_url }] : []),
  ]
}

/** Stripe's status in words, and what the business does next about it: the payout screen, the Menu's card, its introduction and Today all read it here. */
export function connectStatusPresentation(status: StripeConnectStatus | undefined, locale: string): { label: string; description: string; action: string } {
  const paid = platformText(locale, 'cms.how_you_get_paid'), proceed = platformText(locale, 'cms.continue_stripe_setup')
  switch (status) {
    case 'ready': return { label: platformText(locale, 'cms_metadata.stay.ready'), description: platformText(locale, 'cms_metadata.stay.stripe_has_enabled_card_payments_for_this_business'), action: paid }
    case 'action_required': return { label: platformText(locale, 'cms.stripe_needs_more_information'), description: platformText(locale, 'cms_metadata.stay.stripe_needs_more_information_from_the_business_before_card_payments_can_be_enabled'), action: proceed }
    case 'restricted': return { label: platformText(locale, 'cms_metadata.stay.restricted'), description: platformText(locale, 'cms_metadata.stay.stripe_has_restricted_card_payments_open_stripe_onboarding_to_review_the_required_action'), action: proceed }
    case 'pending_review': return { label: platformText(locale, 'cms_metadata.stay.pending_review'), description: platformText(locale, 'cms_metadata.stay.stripe_is_reviewing_the_submitted_business_information'), action: paid }
    case 'creation_failed': return { label: platformText(locale, 'cms_metadata.stay.setup_failed'), description: platformText(locale, 'cms_metadata.stay.stripe_account_setup_did_not_finish_retry_to_continue'), action: platformText(locale, 'cms.retry_stripe_setup') }
    case 'creating': return { label: platformText(locale, 'cms_metadata.stay.setup_started'), description: platformText(locale, 'cms_metadata.stay.the_stripe_account_is_being_created'), action: proceed }
    default: return { label: platformText(locale, 'cms_metadata.stay.not_started'), description: platformText(locale, 'cms_metadata.stay.set_up_stripe_when_you_re_ready_to_accept_payments_through_your_website'), action: platformText(locale, 'cms_metadata.today.set_up_payments') }
  }
}
