import assert from 'node:assert/strict'
import test from 'node:test'

import { localizedCalendarPresentation, prepareCalendarCapabilities } from '../../server/utils/dashboard-context-service.ts'
import { PLATFORM_LOCALES, validateBundledPlatformLocales } from '../../shared/platform-locales.ts'

test('calendar capability modes and presentation are localized across all platform locales', () => {
  validateBundledPlatformLocales()

  const payload = JSON.stringify({
    can_open: 1,
    manages: 1,
    lodging: 1,
    reads_catalog: 1,
    has_homes: 1,
    has_offerings: 1,
    has_locations: 1,
  })
  const english = prepareCalendarCapabilities({ query: '?', params: ['org-1'] }, 'user-1', 'en').decode(payload)
  const englishPresentation = localizedCalendarPresentation('en')

  assert.deepEqual(
    english.modes.map(mode => [mode.id, mode.label, mode.search_prompt]),
    [
      ['bookings', 'Bookings', 'Search bookings'],
      ['availability', 'Availability', 'Search bookings'],
      ['all_homes', 'All homes', 'Search listings'],
      ['homes', 'Homes', 'Search homes or bookings'],
    ],
  )
  assert.equal(englishPresentation.title, 'All homes')
  assert.equal(englishPresentation.settings_label, 'Calendar settings')

  for (const { locale } of PLATFORM_LOCALES) {
    if (locale === 'en') continue
    const capabilities = prepareCalendarCapabilities({ query: '?', params: ['org-1'] }, 'user-1', locale).decode(payload)
    const presentation = localizedCalendarPresentation(locale)
    const byId = new Map(capabilities.modes.map(mode => [mode.id, mode]))

    assert.equal(capabilities.modes.length, 4, `${locale} should return all four modes`)
    for (const enMode of english.modes) {
      const localized = byId.get(enMode.id)
      assert.ok(localized, `${locale} is missing mode ${enMode.id}`)
      assert.notEqual(localized.label, enMode.label, `${locale} mode ${enMode.id} label should be localized`)
      assert.notEqual(localized.search_prompt, enMode.search_prompt, `${locale} mode ${enMode.id} search_prompt should be localized`)
    }
    assert.notEqual(byId.get('all_homes')!.label, byId.get('homes')!.label, `${locale} all_homes and homes labels must stay distinct`)
    assert.notEqual(presentation.title, englishPresentation.title, `${locale} presentation title should be localized`)
    assert.notEqual(presentation.settings_label, englishPresentation.settings_label, `${locale} presentation settings_label should be localized`)
  }
})
