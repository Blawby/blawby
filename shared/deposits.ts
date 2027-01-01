import { platformText } from '~/shared/platform-locales'
import { formatCalendarDate } from '~/utils/timezone'
import type { ProductKind } from '~/shared/product-details'

/**
 * A booking's deposit (#1908, #2839), as the server states it and every client
 * renders it. The business holds it, in its own account. It is paid with the
 * move-in costs, or recorded by hand, and returned the same two ways. None of
 * it is revenue except what the business kept and the nonrefundable part.
 */
export const DEPOSIT_ENTRY_KINDS = ['received', 'returned', 'withheld'] as const
export type DepositEntryKind = typeof DEPOSIT_ENTRY_KINDS[number]
export const DEPOSIT_METHODS = ['cash', 'bank_transfer', 'card_external', 'other'] as const
export type DepositMethod = typeof DEPOSIT_METHODS[number]
/** How a deposit moved when Stripe moved it; never recorded by hand. */
export const BLAWBY_PAYMENT = 'blawby_payment'

/**
 * How many days after a payment Stripe still refunds it, by how it was paid; null for no limit it states. Cards and Link: docs.stripe.com/refunds.
 * The rest: that method's page under docs.stripe.com/payments. A method that is not here is not offered a refund.
 */
const REFUND_DAYS: Readonly<Record<string, number | null>> = {
  card: null, link: null, us_bank_account: 180, sepa_debit: 180, bacs_debit: 180, acss_debit: 180, revolut_pay: 180, paypal: 180,
  au_becs_debit: 90, nz_bank_account: 90, cashapp: 90, amazon_pay: 90,
}

/** Whether a payment can still be refunded, and the last instant it can, null where there is none. */
export function refundWindow(method: string | null, paidAt: string, now = new Date()): { open: boolean; until: string | null } {
  const days = method === null ? undefined : REFUND_DAYS[method]
  if (days === undefined) return { open: false, until: null }
  if (days === null) return { open: true, until: null }
  const until = Date.parse(paidAt) + days * 86_400_000
  if (!Number.isFinite(until)) throw new Error('The payment has an invalid capture date')
  return { open: now.getTime() < until, until: new Date(until).toISOString() }
}

export interface DepositEntry {
  id: string
  kind: DepositEntryKind
  /** Always positive; `kind` says which way it went. */
  amount_minor: number
  method: DepositMethod | typeof BLAWBY_PAYMENT
  paid_on: string
  reference: string | null
  note: string | null
  /** The payment that carried it, or that its refund returned; null for an entry recorded by hand. */
  payment_id: string | null
}

export interface BookingDeposit {
  /** The business's word for it: Security deposit, Retainer in trust. */
  label: string
  currency: string
  /** What the business asks for; null when it asks for none, as for a cancelled booking. */
  required_minor: number | null
  /** The part of it the lease says is never returned; null for none. */
  deposit_nonrefundable_minor: number | null
  /** The booking is cancelled: what is still held is to be returned. */
  cancelled: boolean
  /** Received less the nonrefundable part, returned and withheld: what the business holds now and owes back. */
  held_minor: number
  /** The nonrefundable part received so far: the business's own, never held. */
  nonrefundable_minor: number
  /** Of what is held, what a refund Stripe has not finished is returning. */
  returning_minor: number
  returned_minor: number
  withheld_minor: number
  entries: DepositEntry[]
}

export function depositLabelKey(kind: ProductKind): 'cms.retainer_in_trust' | 'cms.security_deposit' {
  if (!['stay', 'service', 'experience', 'table'].includes(kind)) throw new Error(`A ${kind} is not booked, so it has no deposit`)
  return kind === 'service' ? 'cms.retainer_in_trust' : 'cms.security_deposit'
}

/** How a guest pays it and gets it back, as every guest surface says it beside the amount. */
export const depositTermsKey = (kind: ProductKind) => kind === 'service' ? 'booking.retainer_terms' : kind === 'stay' ? 'booking.deposit_terms' : 'booking.visit_deposit_terms'

export function depositLabel(kind: ProductKind, locale = 'en'): string {
  return platformText(locale, depositLabelKey(kind))
}

/** One line on where the deposit stands. */
export function depositStatusLine(deposit: BookingDeposit, format: (minor: number) => string, locale = 'en'): string {
  if (deposit.returning_minor > 0) return platformText(locale, 'cms.deposit_return_on_its_way', { amount: format(deposit.returning_minor) })
  if (deposit.held_minor > 0) return platformText(locale, deposit.cancelled ? 'cms.deposit_to_return' : 'cms.value_1_held', deposit.cancelled ? { amount: format(deposit.held_minor) } : { value_1: format(deposit.held_minor) })
  if (deposit.returned_minor > 0) return deposit.withheld_minor > 0 ? platformText(locale, 'cms.deposit_kept_rest_returned', { amount: format(deposit.withheld_minor) }) : platformText(locale, 'cms.returned')
  if (deposit.withheld_minor > 0) return platformText(locale, 'cms.deposit_kept', { amount: format(deposit.withheld_minor) })
  if (deposit.nonrefundable_minor > 0) return platformText(locale, 'cms.deposit_nonrefundable_paid', { amount: format(deposit.nonrefundable_minor) })
  return deposit.required_minor === null ? platformText(locale, 'cms.none') : platformText(locale, 'cms.deposit_not_received_yet', { amount: format(deposit.required_minor) })
}

/** Where the deposit stands as its guest reads it: how to pay it until some is received, then each amount kept, with its reason, and returned. Null when none is asked for or was received. */
export function guestDepositLines(deposit: BookingDeposit | null, kind: ProductKind, format: (minor: number) => string, locale: string): { status: string; lines: string[] } | null {
  if (!deposit || (deposit.required_minor === null && !deposit.entries.length)) return null
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const nonrefundable = deposit.entries.length ? deposit.nonrefundable_minor : deposit.deposit_nonrefundable_minor
  return { status: depositStatusLine(deposit, format, locale), lines: [
    ...(nonrefundable ? [t('deposit_nonrefundable_terms', { amount: format(nonrefundable) })] : deposit.entries.length ? [] : [platformText(locale, depositTermsKey(kind))]),
    ...deposit.entries.flatMap(entry => entry.kind === 'withheld' ? [[t('deposit_kept', { amount: format(entry.amount_minor) }), entry.note].filter(Boolean).join(' · ')]
      : entry.kind === 'returned' ? [[t('deposit_returned_amount', { amount: format(entry.amount_minor) }), formatCalendarDate(entry.paid_on, locale)].join(' · ')] : []),
  ] }
}
