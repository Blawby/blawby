import assert from 'node:assert/strict'
import test from 'node:test'
import { scheduledFailureRemedy } from '../../server/domain/guest-message-schedule.ts'

// An automatic message as the outbox sends it: started, in its booking's conversation, its template unchanged.
const automatic = { started_at: '2026-12-14T09:00:00.000Z', conversation_id: 'conversation', template_changed: false, template_id: 'template', product_id: 'listing', booking_id: 'booking' } as const
// A member's send-later reply: no template, listing or booking of its own.
const reply = { ...automatic, template_id: null, product_id: null, booking_id: null } as const

test('a failed provider call or delivery offers Resend, typed or not', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'CHANNEX_REQUEST_FAILED' }), 'resend')
  assert.equal(scheduledFailureRemedy({ ...reply, error_code: 'DELIVERY_FAILED' }), 'resend')
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'SCHEDULED_MESSAGE_DELIVERY_FAILED' }), 'resend')
})

test('an invalid plan is fixed in its automatic message, or at its listing when it has none', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, started_at: null, error_code: 'CHECK_IN_TIME_REQUIRED' }), 'edit_automatic_message')
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'UNKNOWN_MESSAGE_VARIABLE' }), 'edit_automatic_message')
  assert.equal(scheduledFailureRemedy({ ...automatic, template_id: null, started_at: null, error_code: 'SCHEDULE_TIME_DOES_NOT_EXIST' }), 'open_listing')
})

test('a message whose automatic message changed since it was planned is fixed there, not resent', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, template_changed: true, error_code: 'CHANNEX_REQUEST_FAILED' }), 'edit_automatic_message')
})

test('a message that cannot go as written is edited where it can be, otherwise its reason stands alone', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'EMPTY_MESSAGE' }), 'edit_automatic_message')
  assert.equal(scheduledFailureRemedy({ ...reply, error_code: 'INVALID_PHOTO' }), 'reason')
})

test('a guest who cannot be reached opens the booking with their contact details', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'GUEST_UNREACHABLE' }), 'open_booking')
  assert.equal(scheduledFailureRemedy({ ...reply, error_code: 'GUEST_EMAIL_REQUIRED' }), 'reason')
})

test('a channel that is not set up opens Connections', () => {
  assert.equal(scheduledFailureRemedy({ ...automatic, error_code: 'CHANNEX_NOT_CONFIGURED' }), 'open_connections')
})

test('a conversation, booking, access or send record that no longer allows it has its reason alone', () => {
  for (const error_code of ['THREAD_NOT_FOUND', 'SOURCE_NOT_FOUND', 'INVALID_MESSAGE_SOURCE', 'SEND_LATER_ACCESS_REVOKED', 'MISSING_IDEMPOTENCY_KEY', 'IDEMPOTENCY_CONFLICT'] as const) {
    assert.equal(scheduledFailureRemedy({ ...reply, error_code }), 'reason', error_code)
  }
  assert.equal(scheduledFailureRemedy({ ...automatic, conversation_id: null, error_code: 'CONVERSATION_REQUIRED' }), 'reason')
})
