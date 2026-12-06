import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveNativeIntentPath } from '../../apps/blawby/app/+native-intent.ts'

test('resolveNativeIntentPath suppresses Expo Router navigation for active OAuth and billing callbacks while preserving dashboard links', () => {
  // Active auth-session callbacks stay on the current screen so WebBrowser.openAuthSessionAsync completes cleanly.
  assert.equal(resolveNativeIntentPath('krabiclaw://airbnb/callback?success=true&token=abc&channel_id=ch_1', false), null)
  assert.equal(resolveNativeIntentPath('/airbnb/callback?success=true&token=abc', false), null)
  assert.equal(resolveNativeIntentPath('blawby://billing/return', false), null)
  assert.equal(resolveNativeIntentPath('blawby://billing/success', false), null)
  assert.equal(resolveNativeIntentPath('/billing/cancel', false), null)
  assert.equal(resolveNativeIntentPath('blawby://?cookie=session_token', false), null)
  assert.equal(resolveNativeIntentPath('/?cookie=session_token', false), null)

  // Stale cold-launch auth callbacks fall back to root rather than an unmatched route.
  assert.equal(resolveNativeIntentPath('krabiclaw://airbnb/callback?success=true', true), '/')
  assert.equal(resolveNativeIntentPath('blawby://billing/return', true), '/')

  // Dashboard deep links and Universal/App Links pass through untouched.
  assert.equal(resolveNativeIntentPath('blawby://dashboard/cove-cabins/calendar', false), 'blawby://dashboard/cove-cabins/calendar')
  assert.equal(resolveNativeIntentPath('https://staging.blawby.com/dashboard/cove-cabins/messages', false), 'https://staging.blawby.com/dashboard/cove-cabins/messages')
  assert.equal(resolveNativeIntentPath('/dashboard/account/profile', true), '/dashboard/account/profile')
})
