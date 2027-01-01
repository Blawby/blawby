import assert from 'node:assert/strict'
import test from 'node:test'
import { contractualRentPeriods, enteredStayInstallments, monthlyRatePeriods, monthlyRateTotal, stayInstallments } from '~/shared/stay-installments'

test('a guided lease refuses a zero first installment but accepts a full first month', () => {
  const stay = { check_in_date: '2027-01-31', check_out_date: '2027-02-28', monthly_rate_minor: 1 }
  const schedule = { first_due_on: stay.check_in_date, last_due_on: '2027-02-27' }
  assert.equal(contractualRentPeriods(stay, 1, { ...schedule, first_period: 'prorate' }), null)
  assert.deepEqual(contractualRentPeriods(stay, 1, { ...schedule, first_period: 'full' })?.map(period => [period.due_on, period.amount_minor]),
    [['2027-01-31', 1], ['2027-02-01', 1]])
})

function nights(from: string, count: number, price = (_: string) => 5_000) {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)) + index)).toISOString().slice(0, 10)
    return { date, price_minor: price(date) }
  })
}

test('a long stay booked by its guest is paid by calendar month, each part its own nights, adding up to its total', () => {
  assert.equal(stayInstallments({ check_in_date: '2026-12-01', check_out_date: '2026-12-28', nightly: nights('2026-12-01', 27) }), null)
  // 28 nights or more inside one month have nothing later to bill.
  assert.equal(stayInstallments({ check_in_date: '2027-01-01', check_out_date: '2027-01-31', nightly: nights('2027-01-01', 30) }), null)
  // The first part runs to the end of January; a weekend surcharge stays in the month it belongs to.
  const stay = { check_in_date: '2027-01-17', check_out_date: '2027-03-10', nightly: nights('2027-01-17', 52, date => new Date(`${date}T00:00:00Z`).getUTCDay() === 6 ? 7_000 : 5_000) }
  const plan = stayInstallments(stay)!
  assert.deepEqual(plan.map(period => [period.period_start, period.period_end, period.amount_minor]),
    [['2027-01-17', '2027-02-01', 15 * 5_000 + 2 * 2_000], ['2027-02-01', '2027-03-01', 28 * 5_000 + 4 * 2_000], ['2027-03-01', '2027-03-10', 9 * 5_000 + 1 * 2_000]])
  assert.equal(plan.reduce((sum, period) => sum + period.amount_minor, 0), stay.nightly.reduce((sum, night) => sum + night.price_minor, 0))
})

const rent = (check_in_date: string, check_out_date: string) => monthlyRatePeriods({ check_in_date, check_out_date, monthly_rate_minor: 300_000 })
  .map(period => [period.period_start, period.period_end, period.amount_minor])

test('a monthly rate is due on the 1st; a part month is prorated by day over its own month', () => {
  // A check-in on the 17th of a 30-day month pays 14 of its 30 days, then whole months.
  assert.deepEqual(rent('2027-04-17', '2027-07-01'), [['2027-04-17', '2027-05-01', 140_000], ['2027-05-01', '2027-06-01', 300_000], ['2027-06-01', '2027-07-01', 300_000]])
  // 31-, 28- and 31-day months; the stay ends mid-month, which pays its 9 nights of 31.
  assert.deepEqual(rent('2027-01-17', '2027-03-10'), [['2027-01-17', '2027-02-01', 145_161], ['2027-02-01', '2027-03-01', 300_000], ['2027-03-01', '2027-03-10', 87_097]])
  // A leap February has 29 days.
  assert.deepEqual(rent('2028-02-17', '2028-04-01'), [['2028-02-17', '2028-03-01', 134_483], ['2028-03-01', '2028-04-01', 300_000]])
  // A stay inside one month is one part month, paid at once.
  assert.deepEqual(rent('2027-03-02', '2027-03-31'), [['2027-03-02', '2027-03-31', 280_645]])
  const lease = { owner: 'app' as const, channel: 'direct' as const, check_in_date: '2027-03-02', check_out_date: '2027-03-31', monthly_rate_minor: 300_000 }
  assert.equal(enteredStayInstallments({ ...lease, total_minor: monthlyRateTotal(lease) }, false), null)
  assert.equal(monthlyRateTotal({ check_in_date: '2027-04-17', check_out_date: '2027-07-27', monthly_rate_minor: 300_000 }), 140_000 + 600_000 + Math.round(300_000 * 26 / 31))
})

test('a monthly rate at the edges: a check-in on the 1st, a checkout on a month\'s last day, 28 nights, a 30-day month mid-stay', () => {
  assert.deepEqual(rent('2027-05-01', '2027-07-01'), [['2027-05-01', '2027-06-01', 300_000], ['2027-06-01', '2027-07-01', 300_000]])
  // Checking out on June 30 leaves 29 of June's 30 nights.
  assert.deepEqual(rent('2027-05-01', '2027-06-30'), [['2027-05-01', '2027-06-01', 300_000], ['2027-06-01', '2027-06-30', 290_000]])
  // 28 nights is a long stay paid by the month; 27 is paid at once.
  const lease = { owner: 'app' as const, channel: 'direct' as const, check_in_date: '2027-04-17', monthly_rate_minor: 300_000 }
  assert.deepEqual(enteredStayInstallments({ ...lease, check_out_date: '2027-05-15', total_minor: 275_484 }, false)!.map(period => [period.period_start, period.amount_minor]),
    [['2027-04-17', 140_000], ['2027-05-01', 135_484]])
  assert.equal(enteredStayInstallments({ ...lease, check_out_date: '2027-05-14', total_minor: 265_806 }, false), null)
  // June, mid-stay, is a whole month at the rate though it has 30 days.
  assert.deepEqual(rent('2027-05-20', '2027-07-10'), [['2027-05-20', '2027-06-01', 116_129], ['2027-06-01', '2027-07-01', 300_000], ['2027-07-01', '2027-07-10', 87_097]])
})

test('a stay given free owes nothing by the month', () => {
  assert.equal(enteredStayInstallments({ owner: 'app', channel: 'direct', check_in_date: '2027-01-17', check_out_date: '2027-03-10', total_minor: 0, monthly_rate_minor: null }, false), null)
  // A total too small to leave every month an amount is one amount due, not a plan with an empty month.
  assert.equal(enteredStayInstallments({ owner: 'app', channel: 'direct', check_in_date: '2027-01-17', check_out_date: '2027-03-10', total_minor: 40, monthly_rate_minor: null }, false), null)
})

test('a host-entered long stay without a rate shares its total by night over calendar months', () => {
  const stay = { owner: 'app' as const, channel: 'direct' as const, check_in_date: '2027-01-17', check_out_date: '2027-03-10', total_minor: 520_001, monthly_rate_minor: null }
  const plan = enteredStayInstallments(stay, false)!
  assert.deepEqual(plan.map(period => [period.period_start, period.period_end, period.amount_minor]), [['2027-01-17', '2027-02-01', 150_001], ['2027-02-01', '2027-03-01', 280_000], ['2027-03-01', '2027-03-10', 90_000]])
  assert.equal(enteredStayInstallments({ ...stay, channel: 'airbnb', owner: 'channel' }, false), null)
  assert.equal(enteredStayInstallments(stay, true), null)
})
