import assert from 'node:assert/strict'
import { test } from 'node:test'
import { INSIGHTS_COMPARISONS, INSIGHTS_KINDS, INSIGHTS_LISTING_FILTERS } from '../../shared/insights-contract.ts'
import { ACCOUNT_ACTIVITY_FILTERS } from '../../shared/account-activity.ts'
import { SETTINGS_CURRENCIES, settingsCurrencySymbolKey } from '../../shared/currencies.ts'
import { publicationInstructions } from '../../server/utils/post-publication-feedback.ts'
import { STAY_STANDARD_FEE_TYPES } from '../../shared/bookings.ts'
import { MEDIA_CATEGORIES, WRITABLE_MEDIA_CATEGORIES } from '../../shared/media-placement-contract.ts'
import { PLATFORM_LOCALES, platformText } from '../../shared/platform-locales.ts'
import { WEEKDAYS } from '../../shared/reservation-hours.ts'
import { REVIEW_CATEGORY_KEYS } from '../../shared/review-categories.ts'
import { SITE_PALETTE_MODES, SITE_PALETTE_ROLES, STARTER_PALETTES } from '../../shared/site-palette.ts'
import { SCHEDULED_FAILURE_REASONS } from '../../server/domain/guest-message-schedule.ts'
import { SIGN_LABELS } from '../../server/utils/booking-agreement-screen.ts'
import { REDIRECT_STATUS_CODES } from '../../server/utils/content/redirects.ts'
import { guestReviewCategories } from '../../server/utils/review-management.ts'
import { highlightChoices } from '../../server/utils/stay-home-setup-draft.ts'
import { SECTIONS } from '../../server/utils/workspace-description.ts'

test('every computed dashboard catalog key resolves in every supported language', () => {
  const keys = [
    ...REDIRECT_STATUS_CODES.map(status => `cms.${status}_${status === 301 || status === 308 ? 'permanent' : 'temporary'}`),
    'cms.410_gone',
    ...SITE_PALETTE_ROLES.flatMap(({ role }) => [`cms.palette_${role}`, `cms.palette_${role}_rule`]),
    ...SITE_PALETTE_MODES.map(mode => `cms.palette_${mode}`),
    ...STARTER_PALETTES.map(({ id }) => `cms.palette_${id}`),
    ...['day', 'week', 'month', 'year'].flatMap(unit => [`cms.previous_${unit}`, `cms.next_${unit}`]),
    ...guestReviewCategories.map(category => `cms.airbnb_guest_review_${category}`),
    ...Object.keys(SECTIONS).map(section => `cms_metadata.workspace.${section}`),
    ...MEDIA_CATEGORIES.map(category => (WRITABLE_MEDIA_CATEGORIES as readonly string[]).includes(category) ? `site.photos.category_${category}` : `cms.${category}`),
    ...WEEKDAYS.map(day => `cms.${day}`),
    ...SIGN_LABELS.map(key => `cms.${key}`),
    ...Object.keys(STAY_STANDARD_FEE_TYPES)
      .filter(type => !['PASS_THROUGH_CLEANING_FEE', 'PASS_THROUGH_SHORT_TERM_CLEANING_FEE', 'PASS_THROUGH_PET_FEE'].includes(type))
      .map(type => `cms.${type.toLowerCase()}_per_stay`),
    ...['nightly', 'weekend', 'duration', 'early_bird', 'last_minute', 'trip_length', 'cancellation'].map(topic => `cms.stay_price_help_${topic}`),
    ...['early_bird', 'last_minute', 'trip_length'].map(topic => `cms.stay_price_summary_${topic}`),
    ...ACCOUNT_ACTIVITY_FILTERS.map(filter => `cms.${filter.value}`),
    'cms.complete_steps_to_publish',
    'cms.listed',
    ...highlightChoices.flatMap(({ value }) => [`cms.stay_setup_highlight_${value}`, `cms.stay_setup_highlight_line_${value}`]),
    ...['bedroom', 'bed', 'bathroom'].flatMap(unit => [`cms.photo_tour_${unit}_one`, `cms.photo_tour_${unit}_other`]),
    ...INSIGHTS_LISTING_FILTERS.map(param => `cms.insights_filter_${param}`),
    ...INSIGHTS_COMPARISONS.map(value => `cms.insights_compare_${value}`),
    ...['year', 'period'].flatMap(period => ['same', 'from_zero', 'up', 'down'].map(change => `cms.insights_${period}_${change}`)),
    ...[...INSIGHTS_KINDS, 'booking_value', 'bookings', 'booking_income'].map(value => `cms.insights_kind_${value}`),
    ...['review', 'night', 'booking', 'consultation', 'reservation', 'order', 'visit', 'post', 'ad_click', 'video_view'].map(first => `cms.insights_empty_until_${first}`),
    ...REVIEW_CATEGORY_KEYS.filter(category => category !== 'location' && category !== 'value').map(category => `cms.insights_review_category_${category}`),
    ...Object.values(SCHEDULED_FAILURE_REASONS).map(reason => `cms.${reason}`),
    ...Object.values(publicationInstructions).map(key => `cms.${key}`),
    ...SETTINGS_CURRENCIES.map(code => `cms.${settingsCurrencySymbolKey(code)}`),
    'site.experience_detail.share',
    'site.experience_detail.link_copied',
  ]
  const missing = PLATFORM_LOCALES.flatMap(({ locale, messages }) =>
    keys.filter(key => !Object.hasOwn(messages, key)).map(key => `${locale}: ${key}`))
  assert.deepEqual(missing, [])
  for (const { locale } of PLATFORM_LOCALES) {
    for (const key of new Set(keys)) assert.ok(platformText(locale, key).trim(), `${locale}: ${key}`)
  }
})
