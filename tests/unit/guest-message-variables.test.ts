import assert from 'node:assert/strict'
import test from 'node:test'
import { guestMessageVariables, renderGuestMessage, type GuestMessageBooking } from '../../server/domain/guest-message-variables.ts'

const booking: GuestMessageBooking = {
  id: 'reservation', unit: 'nights',
  starts_at: '2026-11-01T01:00:00Z', ends_at: '2026-11-03T17:00:00Z', timezone: 'America/Denver',
  guest_name: 'Dana Example', guest_locale: 'en-GB',
  address: JSON.stringify({ addressLines: ['123 Example Street'], locality: 'Example City', regionCode: 'US' }),
}

test('automatic message variables use the booking’s guest, local dates and times across DST', () => {
  assert.equal(renderGuestMessage('Hey {{guest_first_name}} ({{guest_name}}). {{nights}} nights, {{checkin_date}} at {{checkin_time}} to {{checkout_date}} at {{checkout_time}}. {{address}}', booking, 'en-GB'),
    'Hey Dana (Dana Example). 3 nights, 31 Oct 2026 at 19:00 to 3 Nov 2026 at 10:00. 123 Example Street, Example City')
})

test('unknown variables name the body field and the offending token', () => {
  assert.throws(() => guestMessageVariables('Hey {{unrecognized}}'), {
    statusCode: 422,
    message: 'Unknown message variable {{unrecognized}}',
    data: { code: 'UNKNOWN_MESSAGE_VARIABLE', field: 'body' },
  })
})
