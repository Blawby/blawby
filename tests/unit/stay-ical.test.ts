import assert from 'node:assert/strict'
import test from 'node:test'
import { busyCalendarNights } from '../../server/domain/stay-ical.ts'

test('calendar blocks use the home’s nights, unfold properties, and exclude checkout and cancelled events', () => {
  const feed = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calendar//Test//EN',
    'BEGIN:VEVENT', 'UID:date@example.test', 'DTSTART;VALUE=DATE:20270101', 'DTEND;VALUE=DATE:2027', ' 0104',
    'SUMMARY:Reserved', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:timed@example.test', 'DTSTART:20270106T020000Z', 'DTEND:20270107T160000Z',
    'SUMMARY:Reserved', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:cancelled@example.test', 'DTSTART;VALUE=DATE:20270108', 'DTEND;VALUE=DATE:20270110',
    'STATUS:CANCELLED', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n')
  assert.deepEqual(busyCalendarNights(feed, '2027-01-02', 'America/Denver'),
    ['2027-01-02', '2027-01-03', '2027-01-05', '2027-01-06'])
  assert.throws(() => busyCalendarNights(feed.replace(' 0104', ' 0100'), '2027-01-02', 'America/Denver'))
  assert.throws(() => busyCalendarNights('<html></html>', '2027-01-02', 'America/Denver'))
})
