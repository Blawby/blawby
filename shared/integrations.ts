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

export type IntegrationGroup = 'sync' | 'connection'

/** One line of what a connection gets the business: a Lucide icon, a bold line and one sentence. */
export interface IntegrationGain { icon: string; title: string; text: string }

export interface IntegrationDefinition {
  key: IntegrationKey
  name: string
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
  items?: { noun: string; selection: 'one' | 'many' }
  /** What connecting gets the business: three lines the leaf shows before it is connected. */
  gains: readonly [IntegrationGain, IntegrationGain, IntegrationGain]
  /** What the provider asks the host to approve, said under the Connect button. */
  asks: string
}

export const INTEGRATIONS: readonly IntegrationDefinition[] = [
  {
    key: 'google-calendar', name: 'Google Calendar sync', logo: 'i-logos-google-calendar', group: 'sync', entitlement: 'calendar_sync', items: { noun: 'calendar', selection: 'one' },
    purpose: 'Busy on your calendar? Booked out on your website. New bookings show up on your calendar.',
    gains: [
      { icon: 'i-lucide-calendar', title: 'No double bookings', text: 'Times you are busy on Google are closed on your website.' },
      { icon: 'i-lucide-send', title: 'Bookings land on your calendar', text: 'Each new booking is added to a Blawby calendar in your Google account.' },
      { icon: 'i-lucide-sparkle', title: 'Each teammate decides', text: 'Everyone chooses which of their own calendars count as busy.' },
    ],
    asks: 'Google will ask to let Blawby see your list of calendars and manage the one calendar it adds. It cannot read your other events’ details.',
  },
  {
    key: 'airbnb', name: 'Airbnb sync', logo: 'i-simple-icons-airbnb', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: 'listing', selection: 'many' },
    purpose: 'Reservations, nightly rates and open dates stay in step with Airbnb, so no night is sold twice.',
    gains: [
      { icon: 'i-lucide-message-square', title: 'Guests in one inbox', text: 'Airbnb reservations and messages arrive in Messages and on your calendar.' },
      { icon: 'i-lucide-tag', title: 'Change a price once', text: 'Set a night’s price or block dates here and Airbnb follows.' },
      { icon: 'i-lucide-house', title: 'You pick the listings', text: 'Choose which listings sync, and change that any time.' },
    ],
    asks: 'You sign in on Airbnb and approve the connection there.',
  },
  {
    key: 'vrbo', name: 'Vrbo sync', logo: 'i-lucide-house', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: 'home', selection: 'many' },
    purpose: 'Connect Vrbo through Channex to sync reservations, rates and availability.',
    gains: [
      { icon: 'i-lucide-message-square', title: 'Vrbo reservations here', text: 'Bookings arrive on your calendar with the rest.' },
      { icon: 'i-lucide-tag', title: 'Rates and open dates follow', text: 'What you set here is what Vrbo shows.' },
      { icon: 'i-lucide-house', title: 'One home at a time', text: 'You authorise each home with Vrbo in Channex.' },
    ],
    asks: 'Remove any iCal feeds from Airbnb or another property manager in Vrbo before you authenticate. Those feeds can overwrite calendar updates.',
  },
  {
    key: 'google-maps', name: 'Google Maps sync', logo: 'i-logos-google-maps', group: 'sync', entitlement: 'google_places', items: { noun: 'location', selection: 'many' },
    purpose: 'Hours, photos, rating and reviews from each location’s Google Maps listing; the rating and reviews refresh weekly.',
    gains: [
      { icon: 'i-lucide-star', title: 'Your rating on your site', text: 'Each location page shows its Google rating and reviews, refreshed weekly.' },
      { icon: 'i-lucide-calendar', title: 'Hours kept in step', text: 'Opening hours come from the Google Maps listing.' },
      { icon: 'i-lucide-house', title: 'Photos included', text: 'Listing photos are available for the location page.' },
    ],
    asks: 'You choose which Google Maps listing belongs to each location.',
  },
  {
    key: 'google-analytics', name: 'Google Analytics', logo: 'i-logos-google-analytics', group: 'connection', items: { noun: 'property', selection: 'one' },
    purpose: 'See who visits your website and which pages turn into bookings.',
    gains: [
      { icon: 'i-lucide-chart-column', title: 'Visitors in Insights', text: 'See how many people came and where they came from.' },
      { icon: 'i-lucide-search', title: 'Pages that lead to bookings', text: 'See which pages people read before they book.' },
      { icon: 'i-lucide-sparkle', title: 'Ask your assistant', text: 'In ChatGPT or Claude, ask about your traffic and get your own numbers.' },
    ],
    asks: 'Google will ask to let Blawby read your Analytics reports. It cannot change anything in Analytics.',
  },
  {
    key: 'google-search-console', name: 'Google Search Console', logo: 'i-logos-google-search-console', group: 'connection', items: { noun: 'site', selection: 'one' },
    purpose: 'Show Google this site is yours so every page can be found.',
    gains: [
      { icon: 'i-lucide-shield', title: 'Verified for you', text: 'Blawby proves to Google that the site is yours. No code to paste.' },
      { icon: 'i-lucide-search', title: 'Every page can be found', text: 'Your pages are submitted to Google as you publish them.' },
      { icon: 'i-lucide-sparkle', title: 'Ask your assistant', text: 'Ask what people searched to find you.' },
    ],
    asks: 'Google will ask to let Blawby manage your Search Console sites and verify that you own this one.',
  },
  {
    key: 'google-ads', name: 'Google Ads', logo: 'i-logos-google-ads', group: 'connection', items: { noun: 'account', selection: 'one' },
    purpose: 'Run Search campaigns from your dashboard and ChatGPT, and see what they bring in.',
    gains: [
      { icon: 'i-lucide-sparkle', title: 'Campaigns without the console', text: 'Create and edit Search campaigns here, or ask your assistant to.' },
      { icon: 'i-lucide-chart-column', title: 'What the spend brought in', text: 'See spend, clicks and bookings side by side.' },
      { icon: 'i-lucide-shield', title: 'Tracking that is checked', text: 'Blawby tells you when conversion tracking stops reporting.' },
    ],
    asks: 'Google will ask to let Blawby manage your Google Ads campaigns. You choose which ad account.',
  },
  {
    key: 'meta-ads', name: 'Meta Ads', logo: 'i-logos-meta-icon', group: 'connection', items: { noun: 'account', selection: 'one' },
    purpose: 'Run Facebook & Instagram ad campaigns from your dashboard and ChatGPT, and measure conversions.',
    gains: [
      { icon: 'i-lucide-sparkle', title: 'Campaigns from here', text: 'Create and edit Facebook and Instagram campaigns, or ask your assistant to.' },
      { icon: 'i-lucide-chart-column', title: 'Results you can read', text: 'See what each campaign spent and what it led to.' },
      { icon: 'i-lucide-tag', title: 'Conversions measured', text: 'Bookings on your site are reported back to Meta.' },
    ],
    asks: 'Meta will ask to let Blawby manage and read your ad accounts. You choose which one.',
  },
  {
    key: 'facebook', name: 'Facebook', logo: 'i-logos-facebook', group: 'connection', entitlement: 'managed_service', items: { noun: 'Page', selection: 'one' },
    purpose: 'Publish posts from your site to your Facebook Page.',
    gains: [
      { icon: 'i-lucide-send', title: 'Write once, post twice', text: 'A post you publish on your site goes to your Page too.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant draft the post and publish it when you say so.' },
      { icon: 'i-lucide-shield', title: 'Only the Page you choose', text: 'Blawby posts to one Page and nowhere else.' },
    ],
    asks: 'Facebook will ask which Pages Blawby can post to. Your personal profile is never posted to.',
  },
  {
    key: 'instagram', name: 'Instagram', logo: 'i-skill-icons-instagram', group: 'connection', entitlement: 'managed_service', items: { noun: 'account', selection: 'one' },
    purpose: 'Publish photo posts to your Instagram professional account.',
    gains: [
      { icon: 'i-lucide-send', title: 'Photo posts from your site', text: 'Publish a photo post here and it goes to Instagram.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant write the caption and publish when you say so.' },
      { icon: 'i-lucide-shield', title: 'A professional account', text: 'Instagram only allows publishing to business and creator accounts.' },
    ],
    asks: 'Instagram will ask to let Blawby publish to your professional account.',
  },
  {
    key: 'discord', name: 'Discord', logo: 'i-logos-discord-icon', group: 'connection', entitlement: 'managed_service', items: { noun: 'channel', selection: 'one' },
    purpose: 'Post announcements to one channel in your server.',
    gains: [
      { icon: 'i-lucide-send', title: 'Announcements in your server', text: 'A post you publish is announced in the channel you choose.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant post it for you.' },
      { icon: 'i-lucide-shield', title: 'One channel', text: 'Blawby posts in that channel and reads nothing.' },
    ],
    asks: 'Discord will ask which server to add the Blawby bot to, and to see which servers you manage.',
  },
]

export function isIntegrationKey(value: unknown): value is IntegrationKey {
  return INTEGRATIONS.some(integration => integration.key === value)
}

export function integrationDefinition(key: IntegrationKey): IntegrationDefinition {
  const definition = INTEGRATIONS.find(integration => integration.key === key)
  if (!definition) throw new Error(`Unknown integration ${key}`)
  return definition
}

/** The provider's own name, as a button or link says it: "Connect Airbnb", "Disconnect Google Calendar". */
export const integrationShortName = (definition: IntegrationDefinition) => definition.name.replace(/ sync$/, '')

/**
 * What applying a changed selection does, in the words the iOS app uses:
 * "Sync 2 listings", "Stop syncing 1 listing", or "Update 3 listings" when
 * some start and some stop. Null when nothing changed.
 */
export function itemsApplyLabel(items: { noun: string }, starting: number, stopping: number): string | null {
  const count = (n: number) => `${n} ${n === 1 ? items.noun : `${items.noun}s`}`
  if (starting && stopping) return `Update ${count(starting + stopping)}`
  if (starting) return `Sync ${count(starting)}`
  if (stopping) return `Stop syncing ${count(stopping)}`
  return null
}
