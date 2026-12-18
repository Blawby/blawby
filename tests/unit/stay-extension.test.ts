import assert from 'node:assert/strict'
import test from 'node:test'
import { stayExtension } from '~/server/domain/stays'
import { addLocalDays } from '~/utils/timezone'

// A home at 120.00 a night, 10% off stays of a week or more and 20% off stays of 28 nights or more.
const home = { timezone: 'America/New_York', cancellation_policy: 'moderate' as const, long_term_cancellation_policy: null,
  calendar_rules: { pricing_rules: [{ rule_type: 'STAYED_AT_LEAST_X_DAYS' as const, threshold_one: 7, price_change: 10 }, { rule_type: 'STAYED_AT_LEAST_X_DAYS' as const, threshold_one: 28, price_change: 20 }] } }
const nights = (from: string, count: number, price = (_date: string) => 12_000) =>
  Array.from({ length: count }, (_, index) => addLocalDays(from, index)).map(date => ({ date, price_minor: price(date), cancellation_policy: null }))
// Each stay was booked at the start of 2027, two months or more before it began.
const booked = { created_at: '2027-01-02T15:00:00.000Z', timezone: 'America/New_York' }
const totalPriced = { ...booked, check_in_date: '2027-03-01', check_out_date: '2027-03-05' }

test('one night added to a stay priced by its total is that night at the home’s price', () => {
  assert.deepEqual(stayExtension(totalPriced, { ...totalPriced, check_out_date: '2027-03-06', monthly_rate_minor: null }, { home, nights: nights('2027-03-05', 1) }),
    { from: '2027-03-05', nights: 1, amount_minor: 12_000 })
})

test('a month added to a stay priced by its total takes the long-stay discount on each night’s own price', () => {
  const added = nights('2027-03-05', 28, date => date === '2027-03-13' ? 15_000 : 12_000)
  assert.deepEqual(stayExtension(totalPriced, { ...totalPriced, check_out_date: '2027-04-02', monthly_rate_minor: null }, { home, nights: added }),
    { from: '2027-03-05', nights: 28, amount_minor: 27 * 9_600 + 12_000 })
})

test('nights added to a stay take the discount of its whole new length', () => {
  const stay = { ...booked, check_in_date: '2027-03-01', check_out_date: '2027-03-26' }
  assert.deepEqual(stayExtension(stay, { ...stay, check_out_date: '2027-03-31', monthly_rate_minor: null }, { home, nights: nights('2027-03-26', 5) }),
    { from: '2027-03-26', nights: 5, amount_minor: 5 * 9_600 })
})

test('a month added to a stay at a monthly rate is what that month adds to its total', () => {
  const lease = { ...booked, check_in_date: '2027-01-17', check_out_date: '2027-03-01' }
  assert.deepEqual(stayExtension(lease, { ...lease, check_out_date: '2027-04-01', monthly_rate_minor: 150_000 }, null), { from: '2027-03-01', nights: 31, amount_minor: 150_000 })
})

test('no extension when no night was added at the end', () => {
  const after = (dates: { check_in_date: string; check_out_date: string }) => stayExtension(totalPriced, { ...dates, monthly_rate_minor: null }, null)
  assert.equal(after({ ...totalPriced, check_out_date: '2027-03-04' }), null)
  assert.equal(after({ ...totalPriced, check_in_date: '2027-02-28' }), null)
  assert.equal(after({ check_in_date: '2027-03-02', check_out_date: '2027-03-07' }), null)
})

test('an added night the home has no price for leaves the extension without an amount, not zero or a part', () => {
  const added = nights('2027-03-05', 2, date => date === '2027-03-06' ? null as unknown as number : 12_000)
  assert.deepEqual(stayExtension(totalPriced, { ...totalPriced, check_out_date: '2027-03-07', monthly_rate_minor: null }, { home, nights: added }),
    { from: '2027-03-05', nights: 2, amount_minor: null })
})

test('a night added to a stay under way takes no last-minute discount when the stay was booked far ahead', () => {
  const lastMinute = { ...home, calendar_rules: { pricing_rules: [{ rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS' as const, threshold_one: 7, price_change: 25 }] } }
  const today = new Date().toISOString().slice(0, 10)
  const underWay = { created_at: `${addLocalDays(today, -90)}T12:00:00.000Z`, timezone: 'UTC', check_in_date: addLocalDays(today, -3), check_out_date: addLocalDays(today, 1) }
  assert.deepEqual(stayExtension(underWay, { ...underWay, check_out_date: addLocalDays(today, 2), monthly_rate_minor: null }, { home: lastMinute, nights: nights(addLocalDays(today, 1), 1) }),
    { from: addLocalDays(today, 1), nights: 1, amount_minor: 12_000 })
})
