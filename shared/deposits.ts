import { platformText } from '~/shared/platform-locales'
import type { ProductKind } from '~/shared/product-details'

/**
 * A booking's refundable deposit (#1908), as the server states it and every
 * client renders it. Blawby moves no money here: the business records what it
 * received, returned and kept, and none of it counts as revenue except what
 * it kept.
 */
export const DEPOSIT_ENTRY_KINDS = ['received', 'returned', 'withheld'] as const
export type DepositEntryKind = typeof DEPOSIT_ENTRY_KINDS[number]
export const DEPOSIT_METHODS = ['cash', 'bank_transfer', 'card_external', 'other'] as const
export type DepositMethod = typeof DEPOSIT_METHODS[number]

export interface DepositEntry {
  id: string
  kind: DepositEntryKind
  /** Always positive; `kind` says which way it went. */
  amount_minor: number
  method: DepositMethod
  paid_on: string
  reference: string | null
  note: string | null
}

export interface BookingDeposit {
  /** The business's word for it: Security deposit, Retainer in trust. */
  label: string
  currency: string
  /** What the business asks for; null when it asks for none, as for a cancelled booking. */
  required_minor: number | null
  /** The booking is cancelled: what is still held is to be returned. */
  cancelled: boolean
  /** Received less returned and withheld: what the business holds now. */
  held_minor: number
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
  if (deposit.held_minor > 0) return platformText(locale, deposit.cancelled ? 'cms.deposit_to_return' : 'cms.value_1_held', deposit.cancelled ? { amount: format(deposit.held_minor) } : { value_1: format(deposit.held_minor) })
  if (deposit.entries.length) return deposit.withheld_minor > 0 ? platformText(locale, 'cms.deposit_kept_rest_returned', { amount: format(deposit.withheld_minor) }) : platformText(locale, 'cms.returned')
  return deposit.required_minor === null ? platformText(locale, 'cms.none') : platformText(locale, 'cms.deposit_not_received_yet', { amount: format(deposit.required_minor) })
}

/** Where the deposit stands as its guest reads it, with how to pay it until some is received. Null when none is asked for or was received. */
export function guestDepositLines(deposit: BookingDeposit | null, kind: ProductKind, format: (minor: number) => string, locale: string): { status: string; terms: string | null } | null {
  if (!deposit || (deposit.required_minor === null && !deposit.entries.length)) return null
  return { status: depositStatusLine(deposit, format, locale), terms: deposit.entries.length ? null : platformText(locale, depositTermsKey(kind)) }
}
