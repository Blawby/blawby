import { nextRentMonth, rentDueOn } from '~/shared/stay-installments'

export const ONE_TIME_RENT_CATEGORIES = ['utilities', 'prorated_rent', 'late_fee', 'pet_fee', 'other'] as const
export type OneTimeRentCategory = typeof ONE_TIME_RENT_CATEGORIES[number]
export const ONE_TIME_RENT_NOTE_LENGTH = 45

/** A new rate starts with a future month whose rent has neither fallen due nor been paid in part. */
export function rentRateChangeDate(periods: ReadonlyArray<{ period_start: string; due_on: string; paid_minor: number }>, today: string, ongoingDueDay?: number) {
  const lastCommitted = periods.findLast(period => period.due_on <= today || period.paid_minor > 0)?.period_start
  const next = periods.find(period => !lastCommitted || period.period_start.slice(0, 7) > lastCommitted.slice(0, 7))
  if (next) return next.due_on
  if (ongoingDueDay !== undefined && lastCommitted) return rentDueOn(nextRentMonth(lastCommitted), ongoingDueDay)
}
