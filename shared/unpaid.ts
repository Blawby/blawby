import type { ProductKind } from '~/shared/product-details'

/** Who owes the business (#2079), as `GET /api/dashboard/payments/unpaid` and MCP `list_unpaid_bookings` state it. */
export type UnpaidReason = 'rent' | 'balance' | 'deposit'

export interface UnpaidItem {
  reason: UnpaidReason
  /** What it is for: "Rent for Dec 1 – Jan 1", "Balance", the deposit's label. */
  label: string
  period_start: string | null
  period_end: string | null
  owed_minor: number
  /** The local day it fell due. */
  owed_since: string
}

export interface UnpaidBooking {
  booking_id: string
  unit: 'nights' | 'slot'
  conversation_id: string | null
  guest_name: string | null
  product_id: string
  product_kind: ProductKind
  product_name: string
  location_id: string | null
  location_title: string | null
  currency: string
  /** Everything owed now, in the booking's currency. */
  owed_minor: number
  /** The local day the oldest of it fell due. */
  owed_since: string
  /** The request for money its guest has not paid yet; null when none is waiting. */
  money_requested: { amount_minor: number; sent_at: string } | null
  items: UnpaidItem[]
}
