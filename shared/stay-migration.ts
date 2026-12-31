import type { StayChannel } from './bookings'

/** A Blawby home a Hostaway listing can move onto. */
export interface MigrationHome {
  product_id: string
  name: string
  channel_connected: boolean
}

/** The selling rules a home takes from its Hostaway listing. */
export interface MigrationRules {
  min_nights: number
  gap_nights: number | null
  weekly_percent: number | null
  monthly_percent: number | null
  /** Airbnb's advance notice in hours, as Hostaway sent it to Airbnb. */
  booking_lead_time: number | null
}

export interface MigrationRange { from: string; to: string }

export interface MigrationStay {
  source_id: string
  guest_name: string
  check_in_date: string
  check_out_date: string
  channel: StayChannel | null
  state: 'ready' | 'existing' | 'needs_attention'
  issue: string | null
  booking_id: string | null
  /** The stay was brought by an earlier move, not found by its channel's code. */
  imported_source: boolean
}

/** One Hostaway listing and everything it brings: rules, the host's own dated minimums, blocked dates and stays. */
export interface MigrationListing {
  listing_id: string
  name: string
  product_id: string | null
  /** True when the home was found by the Airbnb listing both share. */
  matched_by_airbnb: boolean
  rules: MigrationRules
  current: MigrationRules | null
  minimums: Array<MigrationRange & { min_stay_arrival: number }>
  /** Dates a Hostaway seasonal rule is on; `source_id` is Hostaway's own for the rule. */
  seasons: Array<MigrationRange & { source_id: string; name: string }>
  blocks: MigrationRange[]
  stays: MigrationStay[]
  /** Writes still to make for this home; 0 once it holds everything above. */
  remaining: number
}

export interface MigrationPreview {
  homes: MigrationHome[]
  listings: MigrationListing[]
  /** The account's seasonal rules; `partial` ones hold a price or maximums by day that do not move. */
  seasonal_rules: Array<{ source_id: string; name: string; saved: boolean; partial: boolean }>
  remaining: number
}

export interface MigrationVerification {
  homes: Array<{ product_id: string; name: string; state: 'verified' | 'needs_attention' | 'not_connected'; mismatches: string[]; checked_dates: string[]; unverified_dates: string[]; detail: string | null }>
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
export function isMigrationPreview(value: unknown): value is MigrationPreview {
  return record(value) && Array.isArray(value.homes) && Array.isArray(value.listings) && typeof value.remaining === 'number'
}
export function isMigrationVerification(value: unknown): value is MigrationVerification {
  return record(value) && Array.isArray(value.homes)
}
