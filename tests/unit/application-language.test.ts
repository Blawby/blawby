import assert from 'node:assert/strict'
import test from 'node:test'

import { negotiatePlatformLocale } from '../../shared/platform-locales.ts'

test('the application language is the first supported Accept-Language preference', () => {
  assert.equal(negotiatePlatformLocale('de-DE,de;q=0.9,en;q=0.8'), 'de')
  assert.equal(negotiatePlatformLocale('pt-BR, fr;q=0.5, en;q=0.4'), 'fr')
  assert.equal(negotiatePlatformLocale('en;q=0.2, ja;q=0.9'), 'ja')
  assert.equal(negotiatePlatformLocale('zh-TW'), 'zh-Hant')
  assert.equal(negotiatePlatformLocale('zh-HK'), 'zh-Hant')
  assert.equal(negotiatePlatformLocale('zh-CN'), 'zh-Hans')
  assert.equal(negotiatePlatformLocale('zh-Hant-TW, en'), 'zh-Hant')
  assert.equal(negotiatePlatformLocale('pt-BR, *'), 'en')
  assert.equal(negotiatePlatformLocale(null), 'en')
  assert.throws(() => negotiatePlatformLocale('not a tag'), RangeError)
})
