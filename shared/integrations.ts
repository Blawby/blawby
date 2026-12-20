import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
import type { ProductFeature } from '~/config/cms-registry'

/**
 * What each connection is, in the words the dashboard shows: the one canonical
 * description the Connections index and every leaf read.
 *
 * A **sync** keeps two sides in step on its own (Google Calendar, Airbnb,
 * Google Maps); a **connection** links an account once and is used from here.
 * `entitlement` names the plan capability a connection needs; the index says
 * which plan includes it, and its leaf offers that plan.
 */
export type IntegrationKey =
  | 'google-maps'
  | 'google-analytics'
  | 'google-ads'
  | 'meta-ads'
  | 'google-search-console'
  | 'google-calendar'
  | 'airbnb'
  | 'vrbo'
  | 'facebook'
  | 'instagram'
  | 'discord'
  | 'youtube'

export type IntegrationGroup = 'sync' | 'connection'

/** The provider's items that map to ours, named the way the host reads them: one property, two properties. */
export interface IntegrationItems { noun: string; plural: string; selection: 'one' | 'many'; count_key: string }

/** "1 listing", "3 properties": every count of a connection's items. */
export const itemsCount = (items: IntegrationItems, n: number, locale: string = 'en') => platformText(locale, items.count_key, { count: n })

/** One line of what a connection gets the business: a Lucide icon, a bold line and one sentence. */
export interface IntegrationGain { icon: string; title: string; text: string }

export interface IntegrationDefinition {
  key: IntegrationKey
  name: string
  provider_name: string
  logo: string
  group: IntegrationGroup
  /** One sentence: what connecting it gets the business. */
  purpose: string
  /** The plan capability it needs; absent when every plan has it. */
  entitlement?: string
  /** The module the organization must have for it to exist; absent when every organization has it. */
  feature?: ProductFeature
  /**
   * The provider's items that map to ours, which the host chooses on the leaf:
   * one Facebook Page, many Airbnb listings.
   */
  items?: IntegrationItems
  /** What connecting gets the business: three lines the leaf shows before it is connected. */
  gains: readonly [IntegrationGain, IntegrationGain, IntegrationGain]
  /** What the provider asks the host to approve, said under the Connect button. */
  asks: string
}

export const INTEGRATIONS = memoize((locale: string = 'en'): readonly IntegrationDefinition[] => [
  {
    key: 'google-calendar', name: platformText(locale, 'cms.google_calendar_sync'), provider_name: 'Google Calendar', logo: 'i-logos-google-calendar', group: 'sync', entitlement: 'calendar_sync', items: { noun: platformText(locale, 'cms_metadata.integrations.calendar'), plural: platformText(locale, 'cms_metadata.integrations.calendars'), selection: 'one', count_key: 'cms_metadata.integrations.count_calendar_count_calendars' },
    purpose: platformText(locale, 'cms_metadata.registry.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show_8f7f77'),
    gains: [
      { icon: 'i-lucide-calendar', title: platformText(locale, 'cms_metadata.integrations.no_double_bookings'), text: platformText(locale, 'cms_metadata.integrations.times_you_are_busy_on_google_are_closed_on_your_website') },
      { icon: 'i-lucide-send', title: platformText(locale, 'cms_metadata.registry.bookings_land_on_your_calendar_df9df3'), text: platformText(locale, 'cms_metadata.integrations.each_new_booking_is_added_to_a_blawby_calendar_in_your_google_account') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.each_teammate_decides'), text: platformText(locale, 'cms_metadata.integrations.everyone_chooses_which_of_their_own_calendars_count_as_busy') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.google_will_ask_to_let_blawby_see_your_list_of_calendars_and_manage_the_one_calendar_it_adds_it_cannot_read_yo'),
  },
  {
    key: 'airbnb', name: platformText(locale, 'cms.airbnb_sync'), provider_name: 'Airbnb', logo: 'i-simple-icons-airbnb', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: platformText(locale, 'cms_metadata.integrations.listing'), plural: platformText(locale, 'cms_metadata.integrations.listings'), selection: 'many', count_key: 'cms_metadata.integrations.count_listing_count_listings' },
    purpose: platformText(locale, 'cms_metadata.registry.reservations_nightly_rates_and_open_dates_stay_in_step_with_airbnb_so_bac14f'),
    gains: [
      { icon: 'i-lucide-message-square', title: platformText(locale, 'cms_metadata.integrations.guests_in_one_inbox'), text: platformText(locale, 'cms_metadata.integrations.airbnb_reservations_and_messages_arrive_in_messages_and_on_your_calendar') },
      { icon: 'i-lucide-tag', title: platformText(locale, 'cms_metadata.integrations.change_a_price_once'), text: platformText(locale, 'cms_metadata.integrations.set_a_night_s_price_or_block_dates_here_and_airbnb_follows') },
      { icon: 'i-lucide-house', title: platformText(locale, 'cms_metadata.integrations.you_pick_the_listings'), text: platformText(locale, 'cms_metadata.integrations.choose_which_listings_sync_and_change_that_any_time') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.you_sign_in_on_airbnb_and_approve_the_connection_there'),
  },
  {
    key: 'vrbo', name: platformText(locale, 'cms_metadata.integrations.vrbo_sync'), provider_name: 'Vrbo', logo: 'i-lucide-house', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: platformText(locale, 'cms.home_4ea140'), plural: platformText(locale, 'cms.homes_cd6688'), selection: 'many', count_key: 'cms_metadata.integrations.count_home_count_homes' },
    purpose: platformText(locale, 'cms_metadata.integrations.connect_vrbo_through_channex_to_sync_reservations_rates_and_availability'),
    gains: [
      { icon: 'i-lucide-message-square', title: platformText(locale, 'cms_metadata.integrations.vrbo_reservations_here'), text: platformText(locale, 'cms_metadata.integrations.bookings_arrive_on_your_calendar_with_the_rest') },
      { icon: 'i-lucide-tag', title: platformText(locale, 'cms_metadata.integrations.rates_and_open_dates_follow'), text: platformText(locale, 'cms_metadata.integrations.what_you_set_here_is_what_vrbo_shows') },
      { icon: 'i-lucide-house', title: platformText(locale, 'cms_metadata.integrations.one_home_at_a_time'), text: platformText(locale, 'cms_metadata.integrations.you_authorise_each_home_with_vrbo_in_channex') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.remove_any_ical_feeds_from_airbnb_or_another_property_manager_in_vrbo_before_you_authenticate_those_feeds_can_'),
  },
  {
    key: 'google-maps', name: platformText(locale, 'cms_metadata.integrations.google_maps_sync'), provider_name: 'Google Maps', logo: 'i-logos-google-maps', group: 'sync', entitlement: 'google_places', items: { noun: platformText(locale, 'cms.location_e6eaea'), plural: platformText(locale, 'cms_metadata.integrations.locations'), selection: 'many', count_key: 'cms_metadata.integrations.count_location_count_locations' },
    purpose: platformText(locale, 'cms_metadata.integrations.hours_contact_details_rating_and_reviews_from_each_location_s_google_maps_listing_the_rating_and_reviews_refre'),
    gains: [
      { icon: 'i-lucide-star', title: platformText(locale, 'cms_metadata.integrations.your_rating_on_your_site'), text: platformText(locale, 'cms_metadata.integrations.each_location_page_shows_its_google_rating_and_reviews_refreshed_weekly') },
      { icon: 'i-lucide-calendar', title: platformText(locale, 'cms_metadata.integrations.hours_kept_in_step'), text: platformText(locale, 'cms_metadata.integrations.opening_hours_come_from_the_google_maps_listing') },
      { icon: 'i-lucide-map-pin', title: platformText(locale, 'cms_metadata.integrations.contact_details_filled_in'), text: platformText(locale, 'cms_metadata.integrations.the_address_phone_and_website_come_from_the_listing') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.you_choose_which_google_maps_listing_belongs_to_each_location'),
  },
  {
    key: 'google-analytics', name: 'Google Analytics', provider_name: 'Google Analytics', logo: 'i-logos-google-analytics', group: 'connection', items: { noun: platformText(locale, 'cms_metadata.integrations.property'), plural: platformText(locale, 'cms_metadata.integrations.properties'), selection: 'one', count_key: 'cms_metadata.integrations.count_property_count_properties' },
    purpose: platformText(locale, 'cms_metadata.integrations.see_who_visits_your_website_and_which_pages_turn_into_bookings'),
    gains: [
      { icon: 'i-lucide-chart-column', title: platformText(locale, 'cms_metadata.integrations.your_site_in_your_analytics'), text: platformText(locale, 'cms_metadata.integrations.blawby_adds_your_property_s_tag_to_your_website_no_code_to_paste') },
      { icon: 'i-lucide-tag', title: platformText(locale, 'cms_metadata.integrations.bookings_counted'), text: platformText(locale, 'cms_metadata.integrations.each_booking_on_your_site_is_sent_to_analytics_as_a_conversion') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.ask_your_assistant'), text: platformText(locale, 'cms_metadata.integrations.in_chatgpt_or_claude_ask_about_your_traffic_and_get_your_own_numbers') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.google_will_ask_to_let_blawby_read_your_analytics_reports_it_cannot_change_anything_in_analytics'),
  },
  {
    key: 'google-search-console', name: 'Google Search Console', provider_name: 'Google Search Console', logo: 'i-logos-google-search-console', group: 'connection', items: { noun: platformText(locale, 'cms_metadata.integrations.site'), plural: platformText(locale, 'cms_metadata.integrations.sites'), selection: 'one', count_key: 'cms_metadata.integrations.count_site_count_sites' },
    purpose: platformText(locale, 'cms_metadata.integrations.show_google_this_site_is_yours_so_every_page_can_be_found'),
    gains: [
      { icon: 'i-lucide-shield', title: platformText(locale, 'cms_metadata.integrations.verified_for_you'), text: platformText(locale, 'cms_metadata.integrations.blawby_proves_to_google_that_the_site_is_yours_no_code_to_paste') },
      { icon: 'i-lucide-search', title: platformText(locale, 'cms_metadata.integrations.searches_that_find_you'), text: platformText(locale, 'cms_metadata.integrations.ask_your_assistant_which_google_searches_show_your_site_and_which_get_clicks') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.pages_people_land_on'), text: platformText(locale, 'cms_metadata.integrations.ask_which_of_your_pages_people_reach_from_google_and_from_which_searches') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.google_will_ask_to_let_blawby_manage_your_search_console_sites_and_verify_that_you_own_this_one'),
  },
  {
    key: 'google-ads', name: 'Google Ads', provider_name: 'Google Ads', logo: 'i-logos-google-ads', group: 'connection', items: { noun: platformText(locale, 'cms_metadata.integrations.account'), plural: platformText(locale, 'cms_metadata.integrations.accounts'), selection: 'one', count_key: 'cms_metadata.integrations.count_account_count_accounts' },
    purpose: platformText(locale, 'cms_metadata.integrations.run_search_campaigns_from_chatgpt_or_claude_and_see_what_they_bring_in'),
    gains: [
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.campaigns_without_the_console'), text: platformText(locale, 'cms_metadata.integrations.ask_chatgpt_or_claude_to_create_and_edit_your_search_campaigns') },
      { icon: 'i-lucide-chart-column', title: platformText(locale, 'cms_metadata.integrations.what_the_spend_brought_in'), text: platformText(locale, 'cms_metadata.integrations.see_spend_clicks_and_conversions_together_in_insights') },
      { icon: 'i-lucide-shield', title: platformText(locale, 'cms_metadata.integrations.tracking_you_can_check'), text: platformText(locale, 'cms_metadata.integrations.ask_your_assistant_whether_conversion_tracking_is_reporting') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.google_will_ask_to_let_blawby_manage_your_google_ads_campaigns_you_choose_which_ad_account'),
  },
  {
    key: 'meta-ads', name: 'Meta Ads', provider_name: 'Meta Ads', logo: 'i-logos-meta-icon', group: 'connection', items: { noun: platformText(locale, 'cms_metadata.integrations.account'), plural: platformText(locale, 'cms_metadata.integrations.accounts'), selection: 'one', count_key: 'cms_metadata.integrations.count_account_count_accounts' },
    purpose: platformText(locale, 'cms_metadata.integrations.run_facebook_instagram_ad_campaigns_from_chatgpt_or_claude_and_measure_conversions'),
    gains: [
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.campaigns_from_your_assistant'), text: platformText(locale, 'cms_metadata.integrations.ask_chatgpt_or_claude_to_create_and_edit_facebook_and_instagram_campaigns') },
      { icon: 'i-lucide-chart-column', title: platformText(locale, 'cms_metadata.integrations.results_you_can_read'), text: platformText(locale, 'cms_metadata.integrations.ask_what_each_campaign_spent_and_what_it_led_to') },
      { icon: 'i-lucide-tag', title: platformText(locale, 'cms_metadata.integrations.conversions_measured'), text: platformText(locale, 'cms_metadata.integrations.bookings_on_your_site_are_reported_back_to_meta') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.meta_will_ask_to_let_blawby_manage_and_read_your_ad_accounts_you_choose_which_one'),
  },
  {
    key: 'facebook', name: 'Facebook', provider_name: 'Facebook', logo: 'i-logos-facebook', group: 'connection', entitlement: 'managed_service', items: { noun: platformText(locale, 'cms.page'), plural: platformText(locale, 'cms.pages'), selection: 'one', count_key: 'cms_metadata.integrations.count_page_count_pages' },
    purpose: platformText(locale, 'cms_metadata.integrations.publish_posts_to_your_facebook_page_and_answer_its_comments_and_messages_in_blawby'),
    gains: [
      { icon: 'i-lucide-send', title: platformText(locale, 'cms_metadata.integrations.write_once_post_twice'), text: platformText(locale, 'cms_metadata.integrations.publish_a_post_on_your_site_and_send_it_to_your_page_in_the_same_step') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.or_just_ask'), text: platformText(locale, 'cms_metadata.integrations.have_your_assistant_draft_the_post_and_publish_it_when_you_say_so') },
      { icon: 'i-lucide-messages-square', title: platformText(locale, 'cms_metadata.integrations.comments_and_messages_in_one_inbox'), text: platformText(locale, 'cms_metadata.integrations.answer_comments_publicly_or_privately_and_reply_to_messages_from_blawby_messages') },
      { icon: 'i-lucide-shield', title: platformText(locale, 'cms_metadata.integrations.only_the_page_you_choose'), text: platformText(locale, 'cms_metadata.integrations.blawby_posts_to_one_page_and_nowhere_else') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.facebook_will_ask_which_pages_blawby_can_post_to_and_answer_for_your_personal_profile_is_never_posted_to'),
  },
  {
    key: 'instagram', name: 'Instagram', provider_name: 'Instagram', logo: 'i-skill-icons-instagram', group: 'connection', entitlement: 'managed_service', items: { noun: platformText(locale, 'cms_metadata.integrations.account'), plural: platformText(locale, 'cms_metadata.integrations.accounts'), selection: 'one', count_key: 'cms_metadata.integrations.count_account_count_accounts' },
    purpose: platformText(locale, 'cms_metadata.integrations.publish_photo_posts_to_your_instagram_professional_account_and_answer_its_comments_and_messages_in_blawby'),
    gains: [
      { icon: 'i-lucide-send', title: platformText(locale, 'cms_metadata.integrations.photo_posts_from_your_site'), text: platformText(locale, 'cms_metadata.integrations.publish_a_photo_post_on_your_site_and_send_it_to_instagram_in_the_same_step') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.or_just_ask'), text: platformText(locale, 'cms_metadata.integrations.have_your_assistant_write_the_caption_and_publish_when_you_say_so') },
      { icon: 'i-lucide-messages-square', title: platformText(locale, 'cms_metadata.integrations.comments_and_messages_in_one_inbox'), text: platformText(locale, 'cms_metadata.integrations.answer_comments_publicly_or_privately_and_reply_to_messages_from_blawby_messages') },
      { icon: 'i-lucide-shield', title: platformText(locale, 'cms_metadata.integrations.a_professional_account'), text: platformText(locale, 'cms_metadata.integrations.instagram_only_allows_publishing_to_business_and_creator_accounts') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.instagram_will_ask_to_let_blawby_publish_to_your_professional_account_and_manage_its_comments_and_messages'),
  },
  {
    key: 'discord', name: 'Discord', provider_name: 'Discord', logo: 'i-logos-discord-icon', group: 'connection', entitlement: 'managed_service', items: { noun: platformText(locale, 'cms_metadata.integrations.channel'), plural: platformText(locale, 'cms_metadata.integrations.channels'), selection: 'one', count_key: 'cms_metadata.integrations.count_channel_count_channels' },
    purpose: platformText(locale, 'cms_metadata.integrations.post_announcements_and_work_with_your_servers_messages'),
    gains: [
      { icon: 'i-lucide-send', title: platformText(locale, 'cms_metadata.integrations.announcements_in_your_server'), text: platformText(locale, 'cms_metadata.integrations.send_a_post_you_publish_on_your_site_to_the_channel_you_choose') },
      { icon: 'i-lucide-sparkle', title: platformText(locale, 'cms_metadata.integrations.or_just_ask'), text: platformText(locale, 'cms_metadata.integrations.have_your_assistant_post_it_for_you') },
      { icon: 'i-lucide-shield', title: platformText(locale, 'cms_metadata.integrations.your_server_from_your_assistant'), text: platformText(locale, 'cms_metadata.integrations.ask_your_assistant_to_read_any_channel_turn_requests_into_tasks_or_reply') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.discord_will_ask_which_server_to_add_the_blawby_bot_to_and_to_see_which_servers_you_manage'),
  },
  {
    key: 'youtube', name: 'YouTube', provider_name: 'YouTube', logo: 'i-logos-youtube-icon', group: 'connection', entitlement: 'managed_service', items: { noun: platformText(locale, 'cms_metadata.integrations.channel'), plural: platformText(locale, 'cms_metadata.integrations.channels'), selection: 'one', count_key: 'cms_metadata.integrations.count_channel_count_channels' },
    purpose: platformText(locale, 'cms_metadata.integrations.turn_your_youtube_videos_into_articles_and_see_how_they_perform'),
    gains: [
      { icon: 'i-lucide-file-text', title: platformText(locale, 'cms_metadata.integrations.videos_into_articles'), text: platformText(locale, 'cms_metadata.integrations.ask_your_assistant_to_write_an_article_from_a_video_with_its_chapters_and_transcript') },
      { icon: 'i-lucide-video', title: platformText(locale, 'cms_metadata.integrations.video_details_filled_in'), text: platformText(locale, 'cms_metadata.integrations.fill_a_video_block_s_title_and_upload_date_from_youtube') },
      { icon: 'i-lucide-chart-column', title: platformText(locale, 'cms_metadata.integrations.how_your_videos_do'), text: platformText(locale, 'cms_metadata.integrations.see_views_watch_time_and_subscribers_in_insights') },
    ],
    asks: platformText(locale, 'cms_metadata.integrations.google_will_ask_to_let_blawby_see_your_youtube_channel_and_its_analytics_and_to_see_edit_and_delete_your_video'),
  },
], { getKey: (locale: string = 'en') => locale })

export function isIntegrationKey(value: unknown): value is IntegrationKey {
  return INTEGRATIONS().some(integration => integration.key === value)
}

export function integrationDefinition(key: IntegrationKey, locale: string = 'en'): IntegrationDefinition {
  const definition = INTEGRATIONS(locale).find(integration => integration.key === key)
  if (!definition) throw new Error(`Unknown integration ${key}`)
  return definition
}

/** The provider's own name, as a button or link says it: "Connect Airbnb", "Disconnect Google Calendar". */
export const integrationShortName = (definition: IntegrationDefinition) => definition.provider_name

/**
 * What applying a changed selection does, in the words the iOS app uses:
 * "Sync 2 listings", "Stop syncing 1 listing", or "Update 3 listings" when
 * some start and some stop. Null when nothing changed.
 */
export function itemsApplyLabel(items: IntegrationItems, starting: number, stopping: number, locale: string = 'en'): string | null {
  const count = (n: number) => itemsCount(items, n, locale)
  if (starting && stopping) return platformText(locale, 'cms_metadata.integrations.update_items', { items: count(starting + stopping) })
  if (starting) return platformText(locale, 'cms_metadata.integrations.sync_items', { items: count(starting) })
  if (stopping) return platformText(locale, 'cms_metadata.integrations.stop_syncing_items', { items: count(stopping) })
  return null
}
