import { z } from 'zod'
import { isValidCalendarDate } from './calendar-date.ts'
import { LONG_TERM_STAY_NIGHTS } from './stay-cancellation.ts'
import { isChannelManagedStay, type StayChannel } from './bookings.ts'

/**
 * How a long stay is paid (#1907): by calendar month. The nights from check-in
 * to the end of its month are the first part, paid at checkout or due on
 * check-in; each later month is due on its 1st. A part's amount is the prices
 * of its own nights, so the payments add up exactly to the stay's total.
 */
export interface StayInstallment {
  /** First night of the period, YYYY-MM-DD. */
  period_start: string
  /** The day after its last night: the next period's start, or checkout. */
  period_end: string
  amount_minor: number
}

/** The stay's nights by calendar month, each part the prices of its own nights. */
function byMonth(stay: { check_in_date: string; check_out_date: string }, nightly: ReadonlyArray<{ date: string; price_minor: number }>): StayInstallment[] {
  return calendarMonths(stay.check_in_date, stay.check_out_date).map(month => ({ period_start: month.period_start, period_end: month.period_end,
    amount_minor: nightly.filter(night => night.date >= month.period_start && night.date < month.period_end).reduce((sum, night) => sum + night.price_minor, 0) }))
}

/** The stay's monthly payments, or null when it is shorter than a long stay and is paid at once. */
export function stayInstallments(stay: { check_in_date: string; check_out_date: string; nightly: ReadonlyArray<{ date: string; price_minor: number }> }): StayInstallment[] | null {
  if (stay.nightly.length < LONG_TERM_STAY_NIGHTS) return null
  const periods = byMonth(stay, stay.nightly)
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

/** The rate months starting before a day keep after a later rent change, oldest first. Months from the last of them on are at the stay's own rate. */
export const rentEarlierRatesSchema = z.array(z.object({ before: z.string().refine(isValidCalendarDate), monthly_rate_minor: z.number().int().positive() }))
export type RentEarlierRates = z.infer<typeof rentEarlierRatesSchema>
interface MonthlyRateStay { check_in_date: string; check_out_date: string; monthly_rate_minor: number; rent_earlier_rates?: RentEarlierRates }

const rateFor = (stay: Pick<MonthlyRateStay, 'monthly_rate_minor' | 'rent_earlier_rates'>, day: string) =>
  stay.rent_earlier_rates?.find(earlier => day < earlier.before)?.monthly_rate_minor ?? stay.monthly_rate_minor

/** The earlier rates of a stay whose rent changes from the month of `effective`: every month before it keeps the rate it had. */
export function earlierRatesBefore(stay: Pick<MonthlyRateStay, 'monthly_rate_minor' | 'rent_earlier_rates'>, effective: string): RentEarlierRates {
  const before = `${effective.slice(0, 7)}-01`
  const earlier = stay.rent_earlier_rates ?? []
  return [...earlier.filter(rate => rate.before < before), { before, monthly_rate_minor: earlier.find(rate => rate.before >= before)?.monthly_rate_minor ?? stay.monthly_rate_minor }]
}

/**
 * Rent at a monthly rate, due on the 1st of each month: a whole month is the
 * rate, and a part month at either end is the rate prorated by day over that
 * month's own length (a check-in on the 17th of a 30-day month pays 14/30).
 */
export function monthlyRatePeriods(stay: MonthlyRateStay): StayInstallment[] {
  if (!Number.isSafeInteger(stay.monthly_rate_minor) || stay.monthly_rate_minor <= 0) throw new Error('A monthly rate is a positive whole number of minor units')
  return calendarMonths(stay.check_in_date, stay.check_out_date).map(month => ({ period_start: month.period_start, period_end: month.period_end,
    amount_minor: Math.round(rateFor(stay, month.period_start) * month.nights / month.month_days) }))
}

export const rentScheduleSchema = z.object({
  first_due_on: z.string().refine(isValidCalendarDate),
  last_due_on: z.string().refine(isValidCalendarDate).nullable(),
  stopped_on: z.string().refine(isValidCalendarDate).optional(),
  second_due_day: z.number().int().min(2).max(31).optional(),
  second_amount_minor: z.number().int().positive().optional(),
}).refine(schedule => (schedule.second_due_day === undefined) === (schedule.second_amount_minor === undefined))

export type RentSchedule = z.infer<typeof rentScheduleSchema>

export function rentDueOn(periodStart: string, day: number) {
  const [year, month] = periodStart.split('-').map(Number) as [number, number]
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${periodStart.slice(0, 7)}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}

export function nextRentMonth(localDay: string) {
  const [year, month] = localDay.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
}

/** The exclusive end of the next full calendar month. An ongoing lease is projected through then without ending. */
export function rentProjectionEnd(localDay: string) {
  return nextRentMonth(nextRentMonth(localDay))
}

/** A signed schedule bills each named occurrence in full, even in a partial calendar month. */
export function contractualRentPeriods(stay: MonthlyRateStay,
  day: number, schedule: RentSchedule, through?: string): (StayInstallment & { due_on: string })[] | null {
  const { first_due_on: first, last_due_on: last, second_due_day: secondDay, second_amount_minor: secondAmount = 0 } = schedule
  if (!Number.isSafeInteger(stay.monthly_rate_minor) || stay.monthly_rate_minor <= 0 || first < stay.check_in_date || (last !== null && (first > last || last >= stay.check_out_date)) || !Number.isSafeInteger(day)
    || day < 1 || day > 31 || (secondDay !== undefined && (day > 28 || secondDay <= day || [stay, ...stay.rent_earlier_rates ?? []].some(rate => secondAmount >= rate.monthly_rate_minor)))) return null
  if (first !== rentDueOn(first, day) && (secondDay === undefined || first !== rentDueOn(first, secondDay))) return null
  const cutoff = last !== null ? stay.check_out_date : through
  if (cutoff === undefined) throw new Error('Ongoing rent needs a projection window')
  const accepts = (due: string) => due >= first && (last === null || due <= last) && (schedule.stopped_on === undefined || due <= schedule.stopped_on)
  const periods = calendarMonths(stay.check_in_date, cutoff).flatMap(month => {
    const due = rentDueOn(month.period_start, day)
    const second = secondDay === undefined ? null : rentDueOn(month.period_start, secondDay)
    const middle = second && second > month.period_start && second < month.period_end ? second : null
    return [
      ...(accepts(due) && due >= month.period_start && due < month.period_end
        ? [{ period_start: month.period_start, period_end: middle ?? month.period_end, amount_minor: rateFor(stay, month.period_start) - secondAmount, due_on: due }] : []),
      ...(second && accepts(second) && second >= month.period_start && second < month.period_end
        ? [{ period_start: second, period_end: month.period_end, amount_minor: secondAmount, due_on: second }] : []),
    ]
  })
  return last === null || (periods[0]?.due_on === first && periods.at(-1)?.due_on === last) ? periods : null
}

/** What a stay at a monthly rate costs in all: its months added up. */
export function monthlyRateTotal(stay: MonthlyRateStay): number {
  return monthlyRatePeriods(stay).reduce((sum, period) => sum + period.amount_minor, 0)
}

/**
 * A long stay the host entered (a lease paid by bank transfer, Baselane or
 * cash) is owed by calendar month, due on the 1st: at its monthly rate, or
 * for one entered as a total, the total shared by night. A stay its guest
 * paid online at once, or one its channel collects, has none; nor has a total
 * too small to leave every month an amount (a free stay), which is one amount due.
 */
export function enteredStayInstallments(stay: { owner: 'app' | 'channel'; channel: StayChannel; check_in_date: string; check_out_date: string; total_minor: number; monthly_rate_minor: number | null; rent_earlier_rates?: RentEarlierRates }, paidOnline: boolean): StayInstallment[] | null {
  if (isChannelManagedStay(stay) || paidOnline) return null
  const nights = nightsFromTotal(stay)
  if (nights.length < LONG_TERM_STAY_NIGHTS) return null
  const periods = stay.monthly_rate_minor !== null ? monthlyRatePeriods({ ...stay, monthly_rate_minor: stay.monthly_rate_minor })
    : byMonth(stay, nights)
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
