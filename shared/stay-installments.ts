import { LONG_TERM_STAY_NIGHTS } from './stay-cancellation.ts'
import { isChannelManagedStay, type StayChannel } from './bookings.ts'

/**
 * How a long stay is paid (#1907): as Airbnb bills stays of 28 nights or more,
 * monthly. Each period runs from a monthly anniversary of check-in to the next
 * (a check-in on the 31st falls on each month's last day), and its amount is
 * the nightly prices of its own nights, so the payments add up exactly to the
 * stay's total. The first is paid at checkout; each later one is due on its
 * period's first day.
 */
export interface StayInstallment {
  /** First night of the period, YYYY-MM-DD. */
  period_start: string
  /** The day after its last night: the next period's start, or checkout. */
  period_end: string
  amount_minor: number
}

function addMonths(date: string, months: number, day: number): string {
  const [year, month] = date.split('-').map(Number) as [number, number]
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(day, last))
  return target.toISOString().slice(0, 10)
}

/** The stay's monthly payments, or null when it is shorter than a long stay and is paid at once. */
export function stayInstallments(stay: { check_in_date: string; check_out_date: string; nightly: ReadonlyArray<{ date: string; price_minor: number }> }): StayInstallment[] | null {
  if (stay.nightly.length < LONG_TERM_STAY_NIGHTS) return null
  const day = Number(stay.check_in_date.slice(8, 10))
  const periods: StayInstallment[] = []
  for (let index = 0, start = stay.check_in_date; start < stay.check_out_date; index++) {
    const next = addMonths(stay.check_in_date, index + 1, day)
    const end = next < stay.check_out_date ? next : stay.check_out_date
    const amount = stay.nightly.filter(night => night.date >= start && night.date < end).reduce((sum, night) => sum + night.price_minor, 0)
    periods.push({ period_start: start, period_end: end, amount_minor: amount })
    start = end
  }
  const total = stay.nightly.reduce((sum, night) => sum + night.price_minor, 0)
  if (periods.reduce((sum, period) => sum + period.amount_minor, 0) !== total) throw new Error('A stay’s monthly payments do not add up to its total')
  // A stay that fits in one month, or has a month with nothing to charge, is paid at once.
  if (periods.length < 2 || periods.some(period => period.amount_minor === 0)) return null
  return periods
}

/**
 * A stay the host entered as a total has no nightly prices: its nights share
 * the total evenly, the odd minor units on the earliest nights, so its months
 * add up exactly to what the guest agreed to pay.
 */
function nightsFromTotal(stay: { check_in_date: string; check_out_date: string; total_minor: number }): Array<{ date: string; price_minor: number }> {
  const dates: string[] = []
  for (let day = new Date(`${stay.check_in_date}T00:00:00Z`); day.toISOString().slice(0, 10) < stay.check_out_date; day.setUTCDate(day.getUTCDate() + 1)) dates.push(day.toISOString().slice(0, 10))
  if (!dates.length || !Number.isSafeInteger(stay.total_minor) || stay.total_minor < 0) throw new Error('A stay needs nights and a whole-unit total to be split by month')
  const base = Math.floor(stay.total_minor / dates.length), extra = stay.total_minor - base * dates.length
  return dates.map((date, index) => ({ date, price_minor: base + (index < extra ? 1 : 0) }))
}

/** The nights from check-in to checkout, by calendar month: each part is due on its month's 1st (the first on check-in). */
function calendarMonths(checkIn: string, checkOut: string): Array<{ period_start: string; period_end: string; nights: number; month_days: number }> {
  const months = []
  for (let start = checkIn; start < checkOut;) {
    const [year, month] = start.split('-').map(Number) as [number, number]
    const first = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
    const end = first < checkOut ? first : checkOut
    const nights = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000)
    months.push({ period_start: start, period_end: end, nights, month_days: new Date(Date.UTC(year, month, 0)).getUTCDate() })
    start = end
  }
  return months
}

/**
 * Rent at a monthly rate, due on the 1st of each month: a whole month is the
 * rate, and a part month at either end is the rate prorated by day over that
 * month's own length (a check-in on the 17th of a 30-day month pays 14/30).
 */
export function monthlyRatePeriods(stay: { check_in_date: string; check_out_date: string; monthly_rate_minor: number }): StayInstallment[] {
  if (!Number.isSafeInteger(stay.monthly_rate_minor) || stay.monthly_rate_minor <= 0) throw new Error('A monthly rate is a positive whole number of minor units')
  return calendarMonths(stay.check_in_date, stay.check_out_date).map(month => ({ period_start: month.period_start, period_end: month.period_end,
    amount_minor: Math.round(stay.monthly_rate_minor * month.nights / month.month_days) }))
}

/** What a stay at a monthly rate costs in all: its months added up. */
export function monthlyRateTotal(stay: { check_in_date: string; check_out_date: string; monthly_rate_minor: number }): number {
  return monthlyRatePeriods(stay).reduce((sum, period) => sum + period.amount_minor, 0)
}

/**
 * A long stay the host entered (a lease paid by bank transfer, Baselane or
 * cash) is owed by calendar month, due on the 1st: at its monthly rate, or
 * for one entered as a total, the total shared by night. A stay its guest
 * paid online at once, or one its channel collects, has none; nor has a total
 * too small to leave every month an amount (a free stay), which is one amount due.
 */
export function enteredStayInstallments(stay: { owner: 'app' | 'channel'; channel: StayChannel; check_in_date: string; check_out_date: string; total_minor: number; monthly_rate_minor: number | null }, paidOnline: boolean): StayInstallment[] | null {
  if (isChannelManagedStay(stay) || paidOnline) return null
  const nights = nightsFromTotal(stay)
  if (nights.length < LONG_TERM_STAY_NIGHTS) return null
  const periods = stay.monthly_rate_minor !== null ? monthlyRatePeriods({ ...stay, monthly_rate_minor: stay.monthly_rate_minor })
    : calendarMonths(stay.check_in_date, stay.check_out_date).map(month => ({ period_start: month.period_start, period_end: month.period_end,
      amount_minor: nights.filter(night => night.date >= month.period_start && night.date < month.period_end).reduce((sum, night) => sum + night.price_minor, 0) }))
  return periods.length < 2 || (stay.monthly_rate_minor === null && periods.some(period => period.amount_minor === 0)) ? null : periods
}

/** A checkout's frozen plan: its periods, or null (or, from before monthly stays, absent) for a stay paid at once. */
export function isStayInstallments(value: unknown): value is StayInstallment[] | null | undefined {
  return value === null || value === undefined || (Array.isArray(value) && value.length > 1 && value.every(period => typeof period === 'object' && period !== null
    && typeof (period as StayInstallment).period_start === 'string' && typeof (period as StayInstallment).period_end === 'string'
    && Number.isSafeInteger((period as StayInstallment).amount_minor) && (period as StayInstallment).amount_minor > 0))
}

/** What the guest pays at checkout under the plan it froze: the first month, or the whole stay. */
export function stayCheckoutAmount(stay: { total_minor: number }, installments: StayInstallment[] | null | undefined): number {
  return installments?.[0]!.amount_minor ?? stay.total_minor
}
