import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { nextOffer, offers, planFeatures, type OfferState } from '../../shared/offers.ts'
import { ALL_VERTICALS } from '../../utils/vertical-copy.ts'

const nothing: OfferState = { vertical: 'lodging', payments_entitled: false, payments_status: null, services: { managed_ads: false, strategy: false, account_executive: false }, can: { update_billing: true, connect_payments: true } }

test('the offer made is the first one the business does not have', () => {
  const made = (state: Partial<OfferState>) => nextOffer({ ...nothing, ...state })?.id ?? null
  assert.equal(made({}), 'payments')
  // Payments is on once Stripe has enabled charges, not while it is still deciding.
  assert.equal(made({ payments_entitled: true, payments_status: 'pending_review' }), 'payments')
  assert.equal(made({ payments_entitled: true, payments_status: 'ready' }), 'managed_ads')
  assert.equal(made({ payments_entitled: false, payments_status: 'ready' }), 'payments')
  assert.equal(made({ payments_entitled: true, payments_status: 'ready', services: { managed_ads: true, strategy: false, account_executive: false } }), 'strategy')
  assert.equal(made({ payments_entitled: true, payments_status: 'ready', services: { managed_ads: true, strategy: true, account_executive: false } }), 'account_executive')
  assert.equal(made({ payments_entitled: true, payments_status: 'ready', services: { managed_ads: true, strategy: true, account_executive: true } }), null)
  // An agency sells nothing on its website.
  assert.equal(made({ vertical: 'agency' }), 'managed_ads')
  // Whoever connects Stripe without managing the plan is offered only that.
  const admin = { update_billing: false, connect_payments: true }
  assert.equal(made({ can: admin }), null)
  assert.equal(made({ can: admin, payments_entitled: true }), 'payments')
  assert.equal(made({ can: admin, payments_entitled: true, payments_status: 'ready' }), null)
})

test('each offer picture is a published asset', () => {
  const pictures = [...ALL_VERTICALS.flatMap(vertical => offers(vertical).flatMap(item => [item.illustration, item.artwork])), ...planFeatures().map(item => item.illustration)]
  for (const picture of new Set(pictures)) assert.ok(statSync(new URL(`../../public${picture}`, import.meta.url)).isFile(), picture)
})
