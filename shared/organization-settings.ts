import { platformText } from '~/shared/platform-locales'
import { memoize } from './memoize'
import { organizationFontOptions, type OrganizationFontPreset } from './organization-fonts'
import { lodgingBookingChoices, type LodgingBookingPolicy } from './lodging-booking'
import { getVerticalLabel } from '~/utils/vertical-copy'
import type { CatalogRow } from './catalog-screen'

/**
 * Integration credentials are Better Auth linked accounts. An organization
 * never holds a token: it stores the Better Auth `account.id` that granted it
 * access beside the provider resource it selected, and reads a usable token
 * through Better Auth when it needs one. The linked account belongs to the
 * user who linked it, so removing an organization's selection — or the
 * organization — leaves that account alone.
 *
 * What each integration asks its provider for. Google scopes are requested
 * incrementally on the one linked Google account, so connecting Search Console
 * adds to what Analytics was granted rather than replacing it. Meta's
 * permissions are fixed by provider configuration, so none are requested here.
 */
export const INTEGRATION_SCOPES = {
  'google-calendar': ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.app.created'],
  'google-analytics': ['https://www.googleapis.com/auth/analytics.readonly'],
  'google-ads': ['https://www.googleapis.com/auth/adwords'],
  'google-search-console': [
    'https://www.googleapis.com/auth/webmasters',
    'https://www.googleapis.com/auth/siteverification',
  ],
  // Facebook Login for Business: the configuration (FACEBOOK_CONFIG_ID) holds
  // the Page, Messenger and ads permissions and Meta rejects any scope sent
  // beside it, so nothing is requested and a linked Facebook account is matched
  // by provider alone. Meta Ads links the same Facebook account.
  'facebook': [],
  'meta-ads': [],
  // Fixed by the Instagram provider configuration in server/utils/auth.ts.
  'instagram': [],
  // `bot` adds the Blawby bot to the server the owner picks on Discord's
  // consent screen; `guilds` lets the linked account say which servers it manages.
  'discord': ['guilds', 'bot'],
  // Channels, videos and caption tracks; channel reports; and captions.download,
  // which YouTube grants only under force-ssl.
  'youtube': [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
    'https://www.googleapis.com/auth/youtube.force-ssl',
  ],
} as const satisfies Record<string, readonly string[]>

/** The providers an organization connects, one of each. */
export const INTEGRATION_PROVIDERS = ['facebook', 'instagram', 'discord', 'google_analytics', 'google_ads', 'meta_ads', 'google_search_console', 'google_calendar', 'youtube'] as const
export type IntegrationProvider = typeof INTEGRATION_PROVIDERS[number]

/** One row of `organization_integrations`. */
export interface OrganizationIntegration {
  organization_id: string
  provider: IntegrationProvider
  /** The Better Auth linked account the organization acts through. */
  account_id: string
  /** Page id, Instagram professional account id, Discord channel id, GA4 property id, Search Console site URL or YouTube channel id. */
  target_id: string
  /** Page name, Instagram username, Discord channel name, GA4 property name, Search Console site URL or YouTube channel title. */
  target_name: string
  /** Google Analytics only. */
  measurement_id: string | null
  /** Search Console only. */
  verified: boolean | null
  /** Search Console only, while Google still requires the meta tag to be served. */
  verification_token: string | null
  status: 'active' | 'disabled' | 'error' | null
  last_error: string | null
  revision: string
  created_at: string
  updated_at: string
}

export interface GoogleCalendarIntegration {
  revision: string
  account_id: string
  calendar_id: string
  calendar_name: string
  status: 'active' | 'disabled' | 'error'
  last_error: string | null
  created_at: string
  updated_at: string
}

export interface OrganizationSettings {
  automatic_review_requests?: boolean
  newsletter?: import('./newsletter').NewsletterSettings
  /** How this business's website confirms direct stays for every home. */
  lodging_booking?: Pick<import('./lodging-booking').LodgingBookingPolicy, 'confirmation_mode'>
  config?: {
    palette?: import('./site-palette').SitePalette
    font_preset?: import('./organization-fonts').OrganizationFontPreset
    press_email?: string
    partnerships_email?: string
    catering_email?: string
    careers_email?: string
    whatsapp_phone?: string
  }
  consultation?: import('../types/public-site').PublicConsultationSettings & {
    metadata_json: Record<string, unknown> | null
    created_at: string
    updated_at: string
    updated_by: string | null
  }
  /** The organization's inquiry form: its own questions beside the shared contact fields. */
  inquiry?: { questions: import('./form-questions').FormQuestion[] }
  compliance?: Omit<import('../types/public-site').PublicCompliance, 'media'> & {
    metadata_json: Record<string, unknown> | null
    created_at: string
    updated_at: string
    updated_by: string | null
  }
}

const NONPROFIT_501C_MAX = 28
export const NONPROFIT_STATUS_CANONICAL = new Set<string>([
  ...Array.from({ length: NONPROFIT_501C_MAX }, (_, index) => `https://schema.org/Nonprofit501c${index + 1}`),
  'https://schema.org/NonprofitANBI',
  'https://schema.org/NonprofitSBBI',
])

export interface WebsiteSettingsDisplay {
  status_label: string
  font_label: string
  vertical_label: string
  booking_title: string
  booking_summary: string
}

export function websitePreferencesRows(slug: string, settings: {
  status: string
  display: WebsiteSettingsDisplay
  default_currency?: string | null
  public_url?: string | null
}, locale = 'en'): CatalogRow[] {
  const website = `/dashboard/${encodeURIComponent(slug)}/website`
  const row = (id: string, native: string, label: string, icon: string, summary?: string | null, to = `${website}/preferences/${id}`): CatalogRow =>
    ({ id, native, label, icon, summary: summary ?? undefined, to })
  const currency = settings.default_currency
  const currencyIcon = currency === 'EUR' ? 'i-lucide-euro'
    : currency === 'GBP' ? 'i-lucide-pound-sterling'
      : currency === 'JPY' || currency === 'CNY' ? 'i-lucide-japanese-yen' : 'i-lucide-dollar-sign'
  return [
    { ...row('status', 'website-status', platformText(locale, 'cms.status'), 'i-lucide-eye', settings.display.status_label),
      ...(settings.status === 'suspended' ? { native: undefined } : {}), status: settings.status === 'active' ? 'success' : 'neutral' },
    row('localization', 'languages', platformText(locale, 'cms.languages'), 'i-lucide-languages', platformText(locale, 'cms_metadata.registry.languages_the_site_is_published_in_fe8fbc')),
    row('domains', 'website-domains', platformText(locale, 'cms.domains'), 'i-lucide-globe-2', settings.public_url ?? platformText(locale, 'cms_metadata.registry.not_connected_0303e1')),
    { id: 'redirects', label: platformText(locale, 'cms.redirects'), icon: 'i-lucide-signpost', summary: platformText(locale, 'cms_metadata.registry.send_old_addresses_to_new_pages_3f52dc'), to: `${website}/preferences/redirects` },
    row('currency', 'website-currency', platformText(locale, 'cms_metadata.registry.currency_3ac1a9'), currencyIcon, currency),
    row('booking', 'website-booking', settings.display.booking_title,
      'i-lucide-calendar-check', settings.display.booking_summary,
      `${website}/booking`),
    row('reviews', 'website-review-settings', platformText(locale, 'cms.review_settings'), 'i-lucide-star', platformText(locale, 'cms_metadata.registry.approval_and_visibility_3d1116')),
    { id: 'website-seo', native: 'website-seo', label: platformText(locale, 'cms_metadata.registry.search_engine_optimization_ce0e42') },
  ]
}

export const consultationChoiceDefinitions = memoize((locale: string = 'en') => ({
  native: { value: 'native' as const, label: platformText(locale, 'cms_metadata.registry.accept_consultation_requests_online_de77c2'), description: platformText(locale, 'cms_metadata.registry.clients_can_select_a_practice_area_and_submit_consultation_requests_with_intake_1db02a') },
  native_disabled: { value: 'native_disabled' as const, label: platformText(locale, 'cms_metadata.registry.inquiries_only_offline_scheduling_9ee2c3'), description: platformText(locale, 'cms_metadata.registry.clients_contact_your_office_directly_via_phone_or_email_to_schedule_consultations_dc7b12') },
  external_url: { value: 'external_url' as const, label: platformText(locale, 'cms_metadata.registry.use_the_connected_external_scheduler_d5a4d4'), description: platformText(locale, 'cms_metadata.registry.clients_schedule_through_the_external_website_configured_for_this_practice_5cb3ef') },
}), { getKey: (locale: string = 'en') => locale })

/** Labels derived from the saved settings, shared by native/API reads and the CMS. */
export function websiteSettingsDisplay(settings: {
  status: string; vertical: string; font_preset: OrganizationFontPreset; consultation_mode: string | null; consultation_choices: readonly { value: string }[] | null;
  lodging_booking?: Pick<LodgingBookingPolicy, 'confirmation_mode'> | null; inquiry_questions: readonly unknown[];
}, locale = 'en'): WebsiteSettingsDisplay {
  const status_label = ({ active: platformText(locale, 'cms.published'), inactive: platformText(locale, 'cms.draft'), suspended: platformText(locale, 'cms.suspended') } as Record<string, string>)[settings.status]
  const font_label = organizationFontOptions(locale).find(option => option.value === settings.font_preset)?.label
  if (!status_label || !font_label) throw new Error('Website display settings are invalid')
  const confirmation = settings.lodging_booking ? lodgingBookingChoices(locale).find(choice => choice.value === settings.lodging_booking!.confirmation_mode) : null
  const consultationMode = settings.consultation_choices?.find(choice => choice.value === settings.consultation_mode)?.value
  const consultation = consultationMode
    ? ({ native: platformText(locale, 'cms_metadata.registry.accepting_consultation_requests_online_61abcd'), native_disabled: platformText(locale, 'cms_metadata.registry.inquiries_only_offline_scheduling_9ee2c3'), external_url: platformText(locale, 'cms_metadata.registry.scheduling_through_an_external_website_9c3497') } as Record<string, string>)[consultationMode] : null
  if (settings.consultation_choices !== null && !consultation || settings.lodging_booking && !confirmation) throw new Error('Website booking display settings are invalid')
  return {
    status_label, font_label, vertical_label: getVerticalLabel(settings.vertical, locale),
    booking_title: settings.vertical === 'agency' ? platformText(locale, 'cms_metadata.registry.contact_form_2520a0') : consultation ? platformText(locale, 'cms_metadata.registry.consultation_settings_2d8c0c') : settings.vertical === 'restaurant' ? platformText(locale, 'cms_metadata.registry.reservation_settings_11679d') : platformText(locale, 'cms_metadata.registry.booking_settings_f06170'),
    booking_summary: consultation || confirmation?.label || (settings.inquiry_questions.length
      ? platformText(locale, 'cms_metadata.registry.count_intake_question_configured_count_intake_questions_configured_bec095', { count: settings.inquiry_questions.length }) : platformText(locale, 'cms_metadata.registry.contact_fields_only_2d96e2')),
  }
}
