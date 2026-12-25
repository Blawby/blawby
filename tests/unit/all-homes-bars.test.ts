import assert from 'node:assert/strict'
import test from 'node:test'
import { allHomesColumns, allHomesDateLabels, barAnatomy, barStretches, stayLanes, stayPaymentWords, staysInView } from '../../shared/all-homes-layout.ts'
import type { CalendarStay, CalendarStaySegment, HomeCalendarWindow } from '../../shared/home-calendar-viewport.ts'
import { extendCache } from '../../apps/dashboard/src/calendar/data.ts'

test('All Homes month headings use Gregorian years in Thai', () => {
  const january = new Date('2027-01-01T00:00:00Z')
  const labels = allHomesDateLabels('th')
  assert.equal(labels.month.format(january), 'มกราคม 2027')
  assert.equal(labels.compactMonth.format(january), 'ม.ค. 2027')
})

const stay = (booking_id: string, check_in_date: string, check_out_date: string, more: Partial<CalendarStay> = {}): CalendarStay => ({
  unit: 'nights', booking_id, product_id: 'home', label: booking_id, accessibility_label: booking_id, status: 'confirmed', guest_name: booking_id,
  adults: 2, children: 0, guest_count_label: '2 guests', check_in_date, check_out_date, ...more } as CalendarStay)
const DAY = 64
const view = (stays: CalendarStay[], from = '2026-11-01', days = 20) =>
  staysInView(stays, stayLanes(stays), allHomesColumns(from, days, allHomesDateLabels('en'), undefined), DAY, 64).get('home')!

test('a bar gives up its guest count, amount, channel mark and name in that order, and never its payment', () => {
  const shown = (width: number, scale = 1) => {
    const { alone, ...items } = barAnatomy(width, { channel: true, name: 'Marcus', guests: 6, amount: '$2,480 due' }, scale)
    return [...Object.entries(items).filter(([, value]) => value).map(([item, value]) => item === 'name' ? value : item), ...alone ? ['alone'] : []]
  }
  assert.deepEqual([214, 213, 183, 182, 109, 108, 87, 86, 58, 57].map(width => [width, shown(width)]), [
    [214, ['mark', 'name', 'guests', 'status', 'amount']],
    [213, ['mark', 'name', 'status', 'amount']], [183, ['mark', 'name', 'status', 'amount']],
    [182, ['mark', 'name', 'status']], [109, ['mark', 'name', 'status']],
    [108, ['name', 'status']], [87, ['name', 'status']],
    [86, ['initial', 'status']], [58, ['initial', 'status']],
    [57, ['status', 'alone']],
  ])
  // A long bar shows no more than fits beside each other on screen.
  const long = view([stay('Marcus', '2026-11-02', '2026-11-12', { channel: 'direct', adults: 6, dues: [{ from: '2026-11-02', to: '2026-11-12', owed: true, label: '$2,480 due' }] })]).bars[0]!
  const { anatomy, room } = barStretches(long, 1, 200)[0]![0]!
  assert.deepEqual([anatomy.guests, anatomy.amount, Math.ceil(room.amount), Math.ceil(room.status)], [false, true, 183, 109])
  // Larger text needs a wider bar for the same words.
  assert.deepEqual(shown(214, 1.5), ['mark', 'name', 'status'])
  // An overbooked bar leads with its mark at the width where it has room for the initial beside it.
  assert.deepEqual(barAnatomy(80, { overbooked: true, channel: true, name: 'Marcus', guests: 6, amount: '$2,480 due' }),
    { alert: true, mark: false, name: 'initial', guests: false, status: true, amount: false, alone: false })
  // On one night it has room for the two icons alone.
  assert.deepEqual(barAnatomy(60, { overbooked: true, channel: true, name: 'Marcus', guests: 6, amount: '$2,480 due' }),
    { alert: true, mark: false, name: undefined, guests: false, status: true, amount: false, alone: false })
})

test('a bar is coloured by what is unpaid on its nights, and green only when the server says the stay is paid', () => {
  const states = (more: Partial<CalendarStay>) => barStretches(view([stay('Ana', '2026-11-02', '2026-11-12', more)]).bars[0]!).flat().map(({ state, amount }) => [state, amount])
  const total_minor = 100_000
  assert.deepEqual(states({}), [['unknown', undefined]])
  assert.deepEqual(states({ payment_status: 'paid', total_minor, paid_minor: total_minor }), [['paid', undefined]])
  assert.deepEqual(states({ payment_status: 'overpaid', total_minor, paid_minor: total_minor + 1 }), [['paid', undefined]])
  assert.deepEqual(states({ payment_status: 'paid', total_minor: 0, paid_minor: 0 }), [['unknown', undefined]])
  // Refunded in full: nothing is owed, and nothing is held.
  assert.deepEqual(states({ payment_status: 'paid', total_minor, paid_minor: 0 }), [['unknown', undefined]])
  assert.deepEqual(states({ payment_status: 'unpaid', total_minor, paid_minor: total_minor }), [['unknown', undefined]])
  assert.deepEqual(states({ payment_status: 'partial', total_minor, dues: [
    { from: '2026-11-05', to: '2026-11-08', owed: false, label: '$20 due Nov 8' }, { from: '2026-11-05', to: '2026-11-08', owed: true, label: '$90 due' },
    { from: '2026-11-08', to: '2026-11-12', owed: false, label: '$400 due Nov 9' },
  ] }), [['unknown', undefined], ['overdue', '$90 due +1'], ['upcoming', '$400 due Nov 9']])
})

test('an ongoing lease is green on its billed months and navy on the nights after them', () => {
  const lease = stay('Ana', '2026-12-01', '2027-12-01', { payment_status: 'paid', total_minor: 1_200_000, paid_minor: 100_000, billed_nights: { from: '2026-12-01', to: '2027-02-01' },
    dues: [{ from: '2027-01-01', to: '2027-02-01', owed: false, label: '$1,000 due Jan 1' }] })
  const stretches = (more: Partial<CalendarStay> = {}) => barStretches(view([{ ...lease, ...more }], '2026-12-20', 60).bars[0]!)[0]!.map(({ left, state }) => [left, state])
  const january = (12 + 1 / 3) * DAY, february = (43 + 1 / 3) * DAY
  assert.deepEqual(stretches(), [[0, 'paid'], [january, 'upcoming'], [february, 'unknown']])
  assert.deepEqual(stretches({ dues: undefined }), [[0, 'paid'], [february, 'unknown']])
  assert.deepEqual(stretches({ dues: undefined, billed_nights: undefined }), [[0, 'unknown']])
  // In words it is one true thing.
  const words = (more: Partial<CalendarStay>) => stayPaymentWords({ ...lease, dues: undefined, ...more }, { unknown: 'unknown', paid: 'paid', paid_through: 'paid through {value_1}', upcoming: 'upcoming', overdue: 'overdue' }, date => date)
  assert.deepEqual([words({}), words({ check_out_date: '2027-02-01' }), words({ billed_nights: undefined }), words({ dues: lease.dues })],
    [['paid through 2027-01-31'], ['paid'], ['unknown'], ['upcoming']])
})

test('overlapping stays keep a lane each for their whole length, with the other one scrolled away', () => {
  const tops = (home: ReturnType<typeof view>) => Object.fromEntries(home.bars.map(bar => [bar.key, bar.parts.map(({ top, height }) => [top, height])]))
  const stays = [stay('first', '2026-11-02', '2026-11-05'), stay('second', '2026-11-04', '2026-11-20'), stay('next', '2026-11-20', '2026-11-23')]
  assert.deepEqual(tops(view(stays)), { first: [[4, 26]], second: [[34, 26]], next: [[14, 36]] })
  assert.deepEqual(tops(view(stays, '2026-11-10')), { second: [[34, 26]], next: [[14, 36]] })

  // A third stay draws its bar on the nights it does not share with both, and is counted on the nights it does.
  const crowded = view([stay('first', '2026-11-02', '2026-11-07'), stay('second', '2026-11-03', '2026-11-07'), stay('third', '2026-11-05', '2026-11-10')])
  assert.equal(crowded.crowds.length, 1)
  assert.equal(crowded.crowds[0]!.count, 1)
  const third = crowded.bars.find(bar => bar.key === 'third')!
  assert.deepEqual(third.parts.map(part => part.height), [26])
  assert.equal(third.parts[0]!.left, (6 + 1 / 3) * DAY)
  assert.equal(third.parts[0]!.right, third.right)
  // One count over nights that different stays hold stands for each of them.
  const merged = view([stay('a', '2026-12-22', '2026-12-30'), stay('b', '2026-12-22', '2026-12-30'), stay('c', '2026-12-22', '2026-12-24'), stay('d', '2026-12-24', '2026-12-26')], '2026-12-20')
  assert.deepEqual(merged.crowds.map(crowd => [crowd.count, crowd.stays.map(({ booking_id }) => booking_id)]), [[1, ['c', 'd']]])
})

test('a second move of a stay, or a move back to one home, retires the parts read before it, and the parts kept take the stay\'s latest payment', () => {
  const part = (index: number, product_id: string, from: string, to: string, more: Partial<CalendarStay> = {}): CalendarStaySegment => ({
    ...stay('moved', from, to, { product_id, payment_status: 'unpaid', version: 1, ...more }), segment_key: `moved:${index}`, continues_from: index > 0, continues_to: index === 0 })
  const read = (from: string, to: string, homes: string[], bookings: CalendarStay[], segments: CalendarStaySegment[]) => ({
    from, to, homes: homes.map(product_id => ({ home: { product_id, currency: 'USD' }, nights: [] })), bookings, segments, manage: true,
    calendar: { can_create_stay: true }, presentation: {}, price_labels: {} }) as unknown as HomeCalendarWindow
  const limit = { from: '2026-11-01', to: '2026-12-01' }
  const first = extendCache('key', undefined, read('2026-11-01', '2026-11-20', ['one', 'two', 'three'],
    [stay('moved', '2026-11-02', '2026-11-16', { product_id: 'two', payment_status: 'unpaid', version: 1 })],
    [part(0, 'one', '2026-11-02', '2026-11-05'), part(1, 'two', '2026-11-05', '2026-11-16')]), limit)
  const drawn = (cache: typeof first) => [...cache.segments.values()].map(kept => [kept.segment_key, kept.product_id, kept.check_in_date, kept.check_out_date, kept.payment_status])

  // Moved again to a third home and read there alone: the part at the second home, on the same nights, is gone.
  const second = extendCache('key', first, read('2026-11-08', '2026-11-12', ['three'],
    [stay('moved', '2026-11-02', '2026-11-16', { product_id: 'three', payment_status: 'paid', version: 1 })],
    [part(2, 'three', '2026-11-07', '2026-11-16', { payment_status: 'paid' })]), limit)
  assert.deepEqual(drawn(second), [['moved:0', 'one', '2026-11-02', '2026-11-05', 'paid'], ['moved:2', 'three', '2026-11-07', '2026-11-16', 'paid']])

  // Moved away and back in another session, on nights the read does not cover: neither part is trusted, and their nights are read again.
  const elsewhere = extendCache('key', first, read('2026-11-20', '2026-11-26', ['one', 'two', 'three'],
    [stay('moved', '2026-11-02', '2026-11-21', { product_id: 'two', version: 3 })], [part(2, 'two', '2026-11-20', '2026-11-21', { version: 3 })]), limit)
  assert.deepEqual([drawn(elsewhere).map(([key]) => key), elsewhere.windows], [['moved:2'], [{ from: '2026-11-01', to: '2026-11-02' }, { from: '2026-11-16', to: '2026-11-26' }]])

  // Cancelled, and read only on nights at the second home: the part at the first goes too, and the nights of both are read again.
  const cancelled = extendCache('key', first, read('2026-11-08', '2026-11-12', ['one', 'two', 'three'], [], []), limit)
  assert.deepEqual([drawn(cancelled), cancelled.bookings.size, cancelled.windows],
    [[], 0, [{ from: '2026-11-01', to: '2026-11-02' }, { from: '2026-11-08', to: '2026-11-12' }, { from: '2026-11-16', to: '2026-11-20' }]])

  // Moved back before a night was slept at the second home: its dates are the same, no part covers them, and the stay itself is drawn whole.
  const back = extendCache('key', first, read('2026-11-08', '2026-11-12', ['one'],
    [stay('moved', '2026-11-02', '2026-11-16', { product_id: 'one', payment_status: 'unpaid' })], []), limit)
  assert.deepEqual([drawn(back), back.bookings.get('moved')?.product_id], [[], 'one'])

  // Its dates changed and it is at one home again: neither earlier part lies inside them, so the stay itself is drawn.
  const whole = extendCache('key', first, read('2026-11-20', '2026-11-26', ['three'],
    [stay('moved', '2026-11-21', '2026-11-25', { product_id: 'three', payment_status: 'paid' })], []), limit)
  assert.deepEqual([drawn(whole), whole.bookings.get('moved')?.check_in_date], [[], '2026-11-21'])
})
