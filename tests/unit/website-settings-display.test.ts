import assert from 'node:assert/strict'
import test from 'node:test'
import { websitePreferencesRows, websiteSettingsDisplay } from '../../shared/organization-settings.ts'

const settings = {
  status: 'active', onboarding_status: 'active', vertical: 'service', font_preset: 'default' as const,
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

test('a website whose setup is unfinished is not labelled Published, since its public address refuses it', () => {
  assert.equal(websiteSettingsDisplay(settings).status_label, 'Published')
  assert.equal(websiteSettingsDisplay({ ...settings, onboarding_status: 'pending' }).status_label, 'Setup isn’t finished')
  assert.equal(websiteSettingsDisplay({ ...settings, status: 'suspended', onboarding_status: 'pending' }).status_label, 'Suspended')
})

test('Website Preferences shows an address only while the website is public', () => {
  const public_url = 'https://site.example'
  const domainSummary = (website: typeof settings) => websitePreferencesRows('site', {
    ...website, public_url, display: websiteSettingsDisplay(website),
  }).find(row => row.id === 'domains')?.summary
  assert.equal(domainSummary(settings), public_url)
  assert.equal(domainSummary({ ...settings, onboarding_status: 'pending' }), 'Setup isn’t finished')
  assert.equal(domainSummary({ ...settings, status: 'inactive' }), 'Draft')
})
