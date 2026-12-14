import assert from 'node:assert/strict'
import test from 'node:test'
import { scheduledFailureRemedy } from '../../server/domain/guest-message-schedule.ts'

const sent = { started_at: '2026-12-14T09:00:00.000Z', conversation_id: 'conversation', template_changed: false } as const

test('a message that failed as it was sent offers Resend, whether the provider failure was typed or not', () => {
  assert.equal(scheduledFailureRemedy({ ...sent, error_code: 'CHANNEX_REQUEST_FAILED' }), 'resend')
  assert.equal(scheduledFailureRemedy({ ...sent, error_code: 'DELIVERY_FAILED' }), 'resend')
  assert.equal(scheduledFailureRemedy({ ...sent, error_code: 'SCHEDULED_MESSAGE_DELIVERY_FAILED' }), 'resend')
})

test('a message that failed while it was planned is fixed at its cause', () => {
  assert.equal(scheduledFailureRemedy({ ...sent, started_at: null, error_code: 'CHECK_IN_TIME_REQUIRED' }), 'fix')
  assert.equal(scheduledFailureRemedy({ ...sent, error_code: 'UNKNOWN_MESSAGE_VARIABLE' }), 'fix')
  assert.equal(scheduledFailureRemedy({ ...sent, error_code: 'SCHEDULE_TIME_DOES_NOT_EXIST' }), 'fix')
})

test('a message whose automatic message changed since it was planned is fixed, not resent', () => {
  assert.equal(scheduledFailureRemedy({ ...sent, template_changed: true, error_code: 'CHANNEX_REQUEST_FAILED' }), 'fix')
})

test('a message with no conversation to send through is fixed, not resent', () => {
  assert.equal(scheduledFailureRemedy({ ...sent, conversation_id: null, error_code: 'CONVERSATION_REQUIRED' }), 'fix')
})
