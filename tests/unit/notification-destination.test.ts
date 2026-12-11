import assert from 'node:assert/strict'
import test from 'node:test'
import { pushDestination } from '../../apps/blawby/src/push-destination.ts'

const settings = { user_id: 'reader', organization_id: 'work-a' }
const workspaces = [{ id: 'work-a', slug: 'a' }, { id: 'work-b', slug: 'b' }]
const origin = 'https://blawby.example'
const resolve = (target: Record<string, unknown>) => pushDestination({ ...settings, ...target }, 'reader', workspaces, origin)

test('notification taps resolve the exact records in the addressed workspace', () => {
  assert.equal(resolve({ kind: 'guest', conversation_id: 'guest-1' }), '/dashboard/a/messages/guest-1')
  assert.equal(resolve({ kind: 'team', organization_id: 'work-b', conversation_id: 'team-1' }), '/dashboard/b/messages/team-1')
  assert.equal(resolve({ kind: 'stay', booking_id: 'stay-1' }), '/dashboard/a/bookings/stay-1')
  assert.equal(resolve({ kind: 'task', task_id: 'task-1' }), '/dashboard/a/tasks/task-1')
  assert.equal(resolve({ kind: 'link', url: origin + '/dashboard/a/payments/payout-method' }), '/dashboard/a/payments/payout-method')
})

test('invalid, unauthorized and unsupported notification targets have no Today destination', () => {
  assert.throws(() => resolve({ kind: 'task' }), /task_id/)
  assert.throws(() => resolve({ kind: 'stay', booking_id: '.' }), /booking_id/)
  assert.throws(() => resolve({ kind: 'guest', conversation_id: 'guest-1', user_id: 'previous' }), /account/)
  assert.throws(() => resolve({ kind: 'task', task_id: 'task-1', organization_id: 'removed' }), /workspace/)
  assert.throws(() => resolve({ kind: 'link', url: origin + '/dashboard/b/tasks/task-1' }), /workspace/)
  assert.throws(() => resolve({ kind: 'link', url: origin + '/dashboard/a/' }), /screen/)
  assert.throws(() => resolve({ kind: 'link', url: origin + '/dashboard/a/no-such-screen' }), /screen/)
  assert.throws(() => resolve({ kind: 'unknown' }), /unsupported/)
})
