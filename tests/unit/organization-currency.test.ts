import assert from 'node:assert/strict'
import test from 'node:test'
import { currencyFractionDigits, isCurrencyCode } from '../../shared/currencies.ts'
import { currencyAffix, localizeMajorAmount, majorAmountToMinor, minorAmount } from '../../shared/prices.ts'
import { onboardingFlow } from '../../server/utils/onboarding-flow.ts'

const answers = {
  vertical: 'restaurant' as const,
  source: 'manual' as const,
  placeId: null,
  name: 'Cozy Cafe',
  sourceLocale: 'en',
  country: '',
  timezone: 'Asia/Bangkok',
  currency: null,
}

const step = (id: string, overrides: Partial<Parameters<typeof onboardingFlow>[0]> = {}) => {
  const found = onboardingFlow({ ...answers, ...overrides }).steps.find(entry => entry.id === id)
  assert.ok(found, `the flow has no '${id}' step`)
  return found
}

test('any ISO 4217 code is a currency; Stripe answers which ones the business can charge in', () => {
  for (const code of ['THB', 'USD', 'KRW', 'CHF', 'NZD', 'MXN', 'BRL', 'AED', 'ZAR', 'NGN']) assert.equal(isCurrencyCode(code), true, code)
  for (const value of ['usd', 'XYZ', '', 'US', null, undefined, 840]) assert.equal(isCurrencyCode(value), false, String(value))
})

test('minor units follow Stripe’s API representation', () => {
  for (const code of ['JPY', 'KRW', 'VND', 'CLP', 'XOF']) assert.equal(currencyFractionDigits(code), 0, code)
  for (const code of ['KWD', 'BHD', 'JOD', 'OMR', 'TND']) assert.equal(currencyFractionDigits(code), 3, code)
  // Zero-decimal currencies Stripe still represents with two decimals.
  for (const code of ['ISK', 'UGX', 'HUF', 'TWD', 'USD', 'THB', 'IDR']) assert.equal(currencyFractionDigits(code), 2, code)
  assert.throws(() => currencyFractionDigits('XYZ'), /not an ISO 4217/)
})

test('German money entry uses the exact minor units for THB, JPY and KWD', () => {
  for (const [currency, wire, entered, expected] of [
    ['THB', '1234.50', '1.234,50', 123450],
    ['JPY', '1234', '1.234', 1234],
    ['KWD', '1234.567', '1.234,567', 1234567],
  ] as const) {
    const parse = (value: string) => minorAmount(value, currencyFractionDigits(currency), false, true, 'de')
    assert.equal(parse(entered), expected, currency)
    assert.equal(parse(localizeMajorAmount(wire, 'de')), majorAmountToMinor(wire, currency), currency)
    assert.equal(parse('1.23,45'), null, currency)
  }
  assert.equal(minorAmount('1,5', currencyFractionDigits('THB'), false, true, 'de'), 150)
  assert.equal(minorAmount('1,5', currencyFractionDigits('JPY'), false, true, 'de'), null)
  assert.equal(minorAmount('1,2345', currencyFractionDigits('KWD'), false, true, 'de'), null)
})

test('the currency symbol keeps its side and locale spelling in the editable amount', () => {
  assert.deepEqual(currencyAffix('USD', 'en-US'), { symbol: '$', leading: true })
  assert.deepEqual(currencyAffix('THB', 'de'), { symbol: '฿', leading: false })
  assert.deepEqual(currencyAffix('JPY', 'de'), { symbol: '¥', leading: false })
  assert.deepEqual(currencyAffix('KWD', 'de'), { symbol: 'KWD', leading: false })
  assert.deepEqual(currencyAffix('KWD', 'ar-KW'), { symbol: 'د.ك.', leading: false })
})

test('country is required, and a country with one time zone proposes it without asking', () => {
  assert.equal(step('location').canAdvance, false)
  const known = onboardingFlow({ ...answers, country: 'TH', timezone: '' })
  assert.equal(known.proposedTimezone, 'Asia/Bangkok')
  assert.equal(known.steps.some(entry => entry.id === 'timezone'), false)
  assert.equal(step('location', { country: 'TH' }).canAdvance, true)
})

test('the time zone step asks for a zone and is satisfied by answering it', () => {
  const unresolved = onboardingFlow({ ...answers, country: 'US', timezone: '' })
  assert.equal(unresolved.resumeStep, 'timezone')
  const answered = { ...answers, country: 'US', timezone: 'America/Los_Angeles' }
  assert.equal(step('timezone', answered).canAdvance, true)
  assert.equal(onboardingFlow(answered).resumeStep, 'currency')
})

test('currency confirms an editable proposal and finishes the website setup', () => {
  assert.equal(step('currency', { country: 'ZA' }).canAdvance, false)
  assert.equal(step('currency', { country: 'ZA', currency: 'ZAR' }).canAdvance, true)
  assert.equal(step('currency', { country: 'TH' }).canAdvance, true)
  const flow = onboardingFlow({ ...answers, country: 'TH' })
  assert.equal(flow.proposedCurrency, 'THB')
  assert.equal(flow.resumeStep, 'currency')
  assert.deepEqual(flow.steps.map(entry => entry.id), ['type', 'business', 'location', 'language', 'currency'])
  assert.equal(flow.steps.at(-1)?.action, 'commit')
})
