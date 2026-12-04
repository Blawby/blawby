import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { offers, offer, planOffers } from '../../shared/offers.ts'
import { getPlanEntitlements } from '../../server/utils/billing-entitlements.ts'

test('a plan is offered only what it lacks, most valuable first', () => {
  assert.deepEqual(planOffers(getPlanEntitlements('business')), [])
  assert.deepEqual(planOffers(getPlanEntitlements('growth')).map(item => item.id), ['calendar_sync', 'airbnb_sync', 'google_ads', 'payments'])
  assert.equal(planOffers(getPlanEntitlements('free'))[0]!.id, 'calendar_sync')
  assert.throws(() => offer('unknown' as never), /Unknown offer/)
})

test('each offer illustration is a published asset', () => {
  for (const { illustration } of offers()) {
    const file = new URL(`../../public${illustration}`, import.meta.url)
    assert.ok(statSync(file).isFile(), illustration)
  }
})

