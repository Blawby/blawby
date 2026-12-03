import { platformText } from '~/shared/platform-locales'
import type { ProductKind } from '~/shared/product-details'
import { isRecord } from '~/utils/api-clients'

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
  /** What the business asks for; null when it asks for none. */
  required_minor: number | null
  /** Received less returned and withheld: what the business holds now. */
  held_minor: number
  returned_minor: number
  withheld_minor: number
  entries: DepositEntry[]
}

export function depositLabel(kind: ProductKind, locale = 'en'): string {
  if (!['stay', 'service', 'experience', 'table'].includes(kind)) throw new Error(`A ${kind} is not booked, so it has no deposit`)
  return platformText(locale, kind === 'service' ? 'cms.retainer_in_trust' : 'cms.security_deposit')
}

/** One line on where the deposit stands. */
export function depositStatusLine(deposit: BookingDeposit, format: (minor: number) => string, locale = 'en'): string {
  if (deposit.held_minor > 0) return platformText(locale, 'cms.value_1_held', { value_1: format(deposit.held_minor) })
  if (deposit.entries.length) return deposit.withheld_minor > 0 ? platformText(locale, 'cms.deposit_kept_rest_returned', { amount: format(deposit.withheld_minor) }) : platformText(locale, 'cms.returned')
  return deposit.required_minor === null ? platformText(locale, 'cms.none') : platformText(locale, 'cms.deposit_not_received_yet', { amount: format(deposit.required_minor) })
}

export function isBookingDeposit(value: unknown): value is BookingDeposit {
  return isRecord(value) && typeof value.label === 'string' && typeof value.currency === 'string'
    && (value.required_minor === null || Number.isSafeInteger(value.required_minor))
    && [value.held_minor, value.returned_minor, value.withheld_minor].every(Number.isSafeInteger)
    && Array.isArray(value.entries) && value.entries.every(entry => isRecord(entry) && typeof entry.id === 'string'
      && DEPOSIT_ENTRY_KINDS.includes(entry.kind as DepositEntryKind) && Number.isSafeInteger(entry.amount_minor))
}
