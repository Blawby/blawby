import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { formatCalendarDate, formatCalendarRange, formatTime, formatTimestamp, localDateTimeToInstant } from '../../utils/timezone.ts'

const timezoneUrl = new URL('../../utils/timezone.ts', import.meta.url).href
function runInTimezone(expression: string, timeZone: string): string {
  return execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', `
    const { formatCalendarDate, formatTimestamp } = await import(${JSON.stringify(timezoneUrl)});
    process.stdout.write(String(${expression}));
  `], { env: { ...process.env, TZ: timeZone }, encoding: 'utf8' })
}

test('civil dates preserve the Gregorian day across browser zones and locales', () => {
  assert.equal(runInTimezone("formatCalendarDate('2026-07-25', 'en')", 'America/Los_Angeles'), 'Jul 25, 2026')
  assert.match(formatCalendarDate('2026-07-25', 'th'), /2026/)
})

test('selected nights keep their date, or both endpoints in the booking language', () => {
  assert.equal(formatCalendarRange('2026-10-16', '2026-10-16', 'en'), 'Oct 16')
  assert.equal(formatCalendarRange('2026-10-16', '2026-10-23', 'en'), 'Oct 16 – Oct 23')
  assert.equal(formatCalendarRange('2026-10-16', '2026-11-03', 'de', '2025-01-01'), '16. Okt. – 3. Nov. 2026')
  assert.equal(formatCalendarRange('2026-10-16', '2026-10-23', 'th'), '16 ต.ค. – 23 ต.ค.')
  assert.equal(formatCalendarRange('2026-12-31', '2027-01-01', 'en', '2026-01-01'), 'Dec 31, 2026 – Jan 1, 2027')
  assert.equal(formatCalendarRange('2026-10-16', '2026-10-23', 'zh-Hant'), '10月16日 – 10月23日')
  for (const [locale, expected] of [
    ['en', 'Jan 5 – Jan 8, 2027'],
    ['ko', '1월 5일 – 2027년 1월 8일'],
    ['th', '5 ม.ค. – 8 ม.ค. 2027'],
    ['vi', '5 thg 1 – 8 thg 1, 2027'],
    ['ja', '1月5日 – 2027年1月8日'],
  ] as const) {
    assert.equal(formatCalendarRange('2027-01-05', '2027-01-08', locale, '2026-01-01'), expected)
  }
  assert.equal(formatCalendarRange('2027-01-05', '2027-01-05', 'th', '2026-01-01'), '5 ม.ค. 2027')
  assert.equal(formatCalendarRange('2027-01-05', '2027-02-08', 'vi', '2026-01-01'), '5 thg 1 – 8 thg 2, 2027')
  assert.equal(formatCalendarRange('2026-12-31', '2027-01-01', 'en'), 'Dec 31 – Jan 1')
})

test('wall times preserve fractional seconds in the localized clock', () => {
  assert.equal(formatTime('09:10:20.123456', 'en'), '9:10:20.123456 AM')
  assert.equal(formatTime('09:10:20.123456', 'ko'), '오전 9:10:20.123456')
  assert.equal(formatTime('09:10:00.000', 'en'), '9:10 AM')
})

test('instants use the declared timezone independently of the runtime zone', () => {
  assert.equal(runInTimezone("formatTimestamp('2026-07-25T00:00:00Z', 'en', 'UTC', { dateStyle: 'medium' })", 'America/Los_Angeles'), 'Jul 25, 2026')
  assert.equal(formatTimestamp('2026-07-25T00:00:00Z', 'en', 'America/Los_Angeles', { dateStyle: 'medium' }), 'Jul 24, 2026')
})

test('invalid civil dates, offsetless instants, and missing zones fail explicitly', () => {
  assert.throws(() => formatCalendarDate('2026-02-30', 'en'))
  assert.throws(() => formatTimestamp('2026-07-25T00:00:00', 'en', 'UTC'))
  assert.throws(() => formatTimestamp('2026-07-25T00:00:00Z', 'en', ''))
})

test('booking wall times resolve in their location and reject DST gaps and overlaps', () => {
  assert.equal(localDateTimeToInstant('2026-07-25', '12:30', 'Asia/Bangkok').toISOString(), '2026-07-25T05:30:00.000Z')
  assert.throws(() => localDateTimeToInstant('2026-03-08', '02:30', 'America/New_York'), /No such absolute time/)
  assert.throws(() => localDateTimeToInstant('2026-11-01', '01:30', 'America/New_York'), /Multiple possible absolute times/)
})
