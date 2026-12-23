import assert from 'node:assert/strict'
import test from 'node:test'
import { guestMessageVariables, previewGuestMessage, renderGuestMessage, type GuestMessageBooking } from '../../server/domain/guest-message-variables.ts'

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

test('a stay’s message carries what its reservation and home hold, and none is written with a detail they do not', () => {
  const home = { product_name: 'Cabin 7', host_name: 'Rowan', bedrooms: 2, beds: 3, bathrooms: 1.5, check_in_method: 'keypad', wifi_network: 'Cabin Guest', wifi_password: 'pine cones', directions: 'Left at the mill.', house_manual: null,
    checkout_instructions: JSON.stringify([{ task: 'throw_trash', details: null }, { task: 'return_keys', details: 'In the lockbox' }]),
    details_json: JSON.stringify({ pets_allowed: false, house_rules: 'Shoes off inside', getting_around: 'Bring a car.' }) }
  const stay: GuestMessageBooking = { ...booking, party_size: 4, confirmation_code: 'AB12CD34', contact_phone: '+1 555 0100', home_json: JSON.stringify(home) }
  assert.equal(renderGuestMessage('{{guest_last_name}} {{party_size}} {{confirmation_code}} | {{product_name}} {{locality}} {{bedrooms}}/{{beds}}/{{bathrooms}} {{host_first_name}} {{contact_phone}} | {{wifi_network}} {{wifi_password}} {{directions}} {{getting_around}} {{check_in_method}}', stay, 'en-US'),
    'Example 4 AB12CD34 | Cabin 7 Example City 2/3/1.5 Rowan +1 555 0100 | Cabin Guest pine cones Left at the mill. Bring a car. Keypad')
  assert.equal(renderGuestMessage('{{checkout_instructions}}\n{{house_rules}}', stay, 'en-US'), 'Throw trash away\nReturn keys: In the lockbox\nNo pets\nShoes off inside')
  for (const key of ['house_manual', 'guest_access']) {
    assert.throws(() => renderGuestMessage(`Read this: {{${key}}}`, stay, 'en-US'), { statusCode: 422, message: `The booking has no value for {{${key}}}`, data: { code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', field: 'body' } })
    assert.equal(previewGuestMessage(`Read this: {{${key}}}`, stay, 'en-US'), null)
  }
})

test('a name nobody gave is left out with its space, and only a message of nothing else is refused', () => {
  const oneName = { ...booking, guest_name: 'Dana' }
  assert.equal(renderGuestMessage('Hi {{guest_first_name}} {{guest_last_name}}, see you soon.\n{{guest_last_name}} party of {{nights}}', oneName, 'en-US'), 'Hi Dana, see you soon.\nparty of 3')
  assert.equal(renderGuestMessage('Hi {{guest_name}}, welcome', { ...booking, guest_name: null }, 'en-US'), 'Hi, welcome')
  const noName = { ...booking, guest_name: null }
  for (const [body, sent] of [
    ['{{guest_first_name}}, welcome', 'welcome'],
    ['Thanks for booking.\n{{guest_first_name}}, welcome', 'Thanks for booking.\nwelcome'],
    ['Welcome! {{guest_first_name}}, enjoy', 'Welcome! enjoy'],
    ['Welcome, {{guest_first_name}}!', 'Welcome!'],
    ['Thanks, {{guest_first_name}}, see you soon', 'Thanks, see you soon'],
    ['Your booking ({{guest_last_name}}) is ready', 'Your booking is ready'],
    ['Your booking ({{guest_first_name}} {{guest_last_name}}), as asked', 'Your booking, as asked'],
    ['Your booking ( {{guest_last_name}} ) is ready', 'Your booking is ready'],
    ['({{guest_last_name}}) Welcome', 'Welcome'],
    ['We hope {{guest_first_name}} enjoys it', 'We hope enjoys it'],
  ] as const) assert.equal(renderGuestMessage(body, noName, 'en-US'), sent)
  assert.throws(() => renderGuestMessage('({{guest_last_name}})', oneName, 'en-US'), { statusCode: 422, data: { code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', field: 'body' } })
  assert.throws(() => renderGuestMessage('{{guest_last_name}}', oneName, 'en-US'), { statusCode: 422, data: { code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', field: 'body' } })
})

test('unknown variables name the body field and the offending token', () => {
  assert.throws(() => guestMessageVariables('Hey {{unrecognized}}'), {
    statusCode: 422,
    message: 'Unknown message variable {{unrecognized}}',
    data: { code: 'UNKNOWN_MESSAGE_VARIABLE', field: 'body' },
  })
})
