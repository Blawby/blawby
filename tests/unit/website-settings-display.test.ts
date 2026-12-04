import assert from 'node:assert/strict'
import test from 'node:test'
import { websiteSettingsDisplay } from '../../shared/organization-settings.ts'

const settings = {
  status: 'active', vertical: 'service', font_preset: 'default' as const,
  consultation_mode: 'native', consultation_choices: null, inquiry_questions: [],
}

test('a website without consultation choices displays booking settings and retains its stored mode', () => {
  const display = websiteSettingsDisplay(settings)
  assert.equal(display.booking_title, 'Booking settings')
  assert.equal(display.booking_summary, 'Contact fields only')
  assert.equal(settings.consultation_mode, 'native')
})

test('consultation display requires the stored mode to be one of the website choices', () => {
  const consultation_choices = [{ value: 'native' }]
  const display = websiteSettingsDisplay({ ...settings, consultation_choices })
  assert.equal(display.booking_title, 'Consultation settings')
  assert.equal(display.booking_summary, 'Accepting consultation requests online')
  for (const consultation_mode of [null, 'external_url']) {
    assert.throws(() => websiteSettingsDisplay({ ...settings, consultation_choices, consultation_mode }), /Website booking display settings are invalid/)
  }
  assert.throws(() => websiteSettingsDisplay({ ...settings, consultation_choices: [] }), /Website booking display settings are invalid/)
})
