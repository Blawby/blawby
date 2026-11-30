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
export interface IntegrationItems { noun: string; plural: string; selection: 'one' | 'many' }

/** "1 listing", "3 properties": every count of a connection's items. */
export const itemsCount = (items: IntegrationItems, n: number) => `${n} ${n === 1 ? items.noun : items.plural}`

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
  items?: IntegrationItems
  /** What connecting gets the business: three lines the leaf shows before it is connected. */
  gains: readonly [IntegrationGain, IntegrationGain, IntegrationGain]
  /** What the provider asks the host to approve, said under the Connect button. */
  asks: string
}

export const INTEGRATIONS: readonly IntegrationDefinition[] = [
  {
    key: 'google-calendar', name: 'Google Calendar sync', logo: 'i-logos-google-calendar', group: 'sync', entitlement: 'calendar_sync', items: { noun: 'calendar', plural: 'calendars', selection: 'one' },
    purpose: 'Busy on your calendar? Booked out on your website. New bookings show up on your calendar.',
    gains: [
      { icon: 'i-lucide-calendar', title: 'No double bookings', text: 'Times you are busy on Google are closed on your website.' },
      { icon: 'i-lucide-send', title: 'Bookings land on your calendar', text: 'Each new booking is added to a Blawby calendar in your Google account.' },
      { icon: 'i-lucide-sparkle', title: 'Each teammate decides', text: 'Everyone chooses which of their own calendars count as busy.' },
    ],
    asks: 'Google will ask to let Blawby see your list of calendars and manage the one calendar it adds. It cannot read your other events’ details.',
  },
  {
    key: 'airbnb', name: 'Airbnb sync', logo: 'i-simple-icons-airbnb', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: 'listing', plural: 'listings', selection: 'many' },
    purpose: 'Reservations, nightly rates and open dates stay in step with Airbnb, so no night is sold twice.',
    gains: [
      { icon: 'i-lucide-message-square', title: 'Guests in one inbox', text: 'Airbnb reservations and messages arrive in Messages and on your calendar.' },
      { icon: 'i-lucide-tag', title: 'Change a price once', text: 'Set a night’s price or block dates here and Airbnb follows.' },
      { icon: 'i-lucide-house', title: 'You pick the listings', text: 'Choose which listings sync, and change that any time.' },
    ],
    asks: 'You sign in on Airbnb and approve the connection there.',
  },
  {
    key: 'vrbo', name: 'Vrbo sync', logo: 'i-lucide-house', group: 'sync', entitlement: 'channel_sync', feature: 'stays', items: { noun: 'home', plural: 'homes', selection: 'many' },
    purpose: 'Connect Vrbo through Channex to sync reservations, rates and availability.',
    gains: [
      { icon: 'i-lucide-message-square', title: 'Vrbo reservations here', text: 'Bookings arrive on your calendar with the rest.' },
      { icon: 'i-lucide-tag', title: 'Rates and open dates follow', text: 'What you set here is what Vrbo shows.' },
      { icon: 'i-lucide-house', title: 'One home at a time', text: 'You authorise each home with Vrbo in Channex.' },
    ],
    asks: 'Remove any iCal feeds from Airbnb or another property manager in Vrbo before you authenticate. Those feeds can overwrite calendar updates.',
  },
  {
    key: 'google-maps', name: 'Google Maps sync', logo: 'i-logos-google-maps', group: 'sync', entitlement: 'google_places', items: { noun: 'location', plural: 'locations', selection: 'many' },
    purpose: 'Hours, contact details, rating and reviews from each location’s Google Maps listing; the rating and reviews refresh weekly.',
    gains: [
      { icon: 'i-lucide-star', title: 'Your rating on your site', text: 'Each location page shows its Google rating and reviews, refreshed weekly.' },
      { icon: 'i-lucide-calendar', title: 'Hours kept in step', text: 'Opening hours come from the Google Maps listing.' },
      { icon: 'i-lucide-map-pin', title: 'Contact details filled in', text: 'The address, phone and website come from the listing.' },
    ],
    asks: 'You choose which Google Maps listing belongs to each location.',
  },
  {
    key: 'google-analytics', name: 'Google Analytics', logo: 'i-logos-google-analytics', group: 'connection', items: { noun: 'property', plural: 'properties', selection: 'one' },
    purpose: 'See who visits your website and which pages turn into bookings.',
    gains: [
      { icon: 'i-lucide-chart-column', title: 'Your site in your Analytics', text: 'Blawby adds your property’s tag to your website. No code to paste.' },
      { icon: 'i-lucide-tag', title: 'Bookings counted', text: 'Each booking on your site is sent to Analytics as a conversion.' },
      { icon: 'i-lucide-sparkle', title: 'Ask your assistant', text: 'In ChatGPT or Claude, ask about your traffic and get your own numbers.' },
    ],
    asks: 'Google will ask to let Blawby read your Analytics reports. It cannot change anything in Analytics.',
  },
  {
    key: 'google-search-console', name: 'Google Search Console', logo: 'i-logos-google-search-console', group: 'connection', items: { noun: 'site', plural: 'sites', selection: 'one' },
    purpose: 'Show Google this site is yours so every page can be found.',
    gains: [
      { icon: 'i-lucide-shield', title: 'Verified for you', text: 'Blawby proves to Google that the site is yours. No code to paste.' },
      { icon: 'i-lucide-search', title: 'Searches that find you', text: 'Ask your assistant which Google searches show your site and which get clicks.' },
      { icon: 'i-lucide-sparkle', title: 'Pages people land on', text: 'Ask which of your pages people reach from Google, and from which searches.' },
    ],
    asks: 'Google will ask to let Blawby manage your Search Console sites and verify that you own this one.',
  },
  {
    key: 'google-ads', name: 'Google Ads', logo: 'i-logos-google-ads', group: 'connection', items: { noun: 'account', plural: 'accounts', selection: 'one' },
    purpose: 'Run Search campaigns from ChatGPT or Claude, and see what they bring in.',
    gains: [
      { icon: 'i-lucide-sparkle', title: 'Campaigns without the console', text: 'Ask ChatGPT or Claude to create and edit your Search campaigns.' },
      { icon: 'i-lucide-chart-column', title: 'What the spend brought in', text: 'See spend, clicks and conversions together in Insights.' },
      { icon: 'i-lucide-shield', title: 'Tracking you can check', text: 'Ask your assistant whether conversion tracking is reporting.' },
    ],
    asks: 'Google will ask to let Blawby manage your Google Ads campaigns. You choose which ad account.',
  },
  {
    key: 'meta-ads', name: 'Meta Ads', logo: 'i-logos-meta-icon', group: 'connection', items: { noun: 'account', plural: 'accounts', selection: 'one' },
    purpose: 'Run Facebook & Instagram ad campaigns from ChatGPT or Claude, and measure conversions.',
    gains: [
      { icon: 'i-lucide-sparkle', title: 'Campaigns from your assistant', text: 'Ask ChatGPT or Claude to create and edit Facebook and Instagram campaigns.' },
      { icon: 'i-lucide-chart-column', title: 'Results you can read', text: 'Ask what each campaign spent and what it led to.' },
      { icon: 'i-lucide-tag', title: 'Conversions measured', text: 'Bookings on your site are reported back to Meta.' },
    ],
    asks: 'Meta will ask to let Blawby manage and read your ad accounts. You choose which one.',
  },
  {
    key: 'facebook', name: 'Facebook', logo: 'i-logos-facebook', group: 'connection', entitlement: 'managed_service', items: { noun: 'Page', plural: 'Pages', selection: 'one' },
    purpose: 'Publish posts from your site to your Facebook Page.',
    gains: [
      { icon: 'i-lucide-send', title: 'Write once, post twice', text: 'Publish a post on your site and send it to your Page in the same step.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant draft the post and publish it when you say so.' },
      { icon: 'i-lucide-shield', title: 'Only the Page you choose', text: 'Blawby posts to one Page and nowhere else.' },
    ],
    asks: 'Facebook will ask which Pages Blawby can post to. Your personal profile is never posted to.',
  },
  {
    key: 'instagram', name: 'Instagram', logo: 'i-skill-icons-instagram', group: 'connection', entitlement: 'managed_service', items: { noun: 'account', plural: 'accounts', selection: 'one' },
    purpose: 'Publish photo posts to your Instagram professional account.',
    gains: [
      { icon: 'i-lucide-send', title: 'Photo posts from your site', text: 'Publish a photo post on your site and send it to Instagram in the same step.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant write the caption and publish when you say so.' },
      { icon: 'i-lucide-shield', title: 'A professional account', text: 'Instagram only allows publishing to business and creator accounts.' },
    ],
    asks: 'Instagram will ask to let Blawby publish to your professional account.',
  },
  {
    key: 'discord', name: 'Discord', logo: 'i-logos-discord-icon', group: 'connection', entitlement: 'managed_service', items: { noun: 'channel', plural: 'channels', selection: 'one' },
    purpose: 'Post announcements to one channel in your server.',
    gains: [
      { icon: 'i-lucide-send', title: 'Announcements in your server', text: 'Send a post you publish on your site to the channel you choose.' },
      { icon: 'i-lucide-sparkle', title: 'Or just ask', text: 'Have your assistant post it for you.' },
      { icon: 'i-lucide-shield', title: 'One channel', text: 'Blawby posts only in that channel, and looks there only for its own posts.' },
    ],
    asks: 'Discord will ask which server to add the Blawby bot to, and to see which servers you manage.',
  },
  {
    key: 'youtube', name: 'YouTube', logo: 'i-logos-youtube-icon', group: 'connection', entitlement: 'managed_service', items: { noun: 'channel', plural: 'channels', selection: 'one' },
    purpose: 'Turn your YouTube videos into articles and see how they perform.',
    gains: [
      { icon: 'i-lucide-file-text', title: 'Videos into articles', text: 'Ask your assistant to write an article from a video, with its chapters and transcript.' },
      { icon: 'i-lucide-video', title: 'Video details filled in', text: 'Fill a video block’s title and upload date from YouTube.' },
      { icon: 'i-lucide-chart-column', title: 'How your videos do', text: 'See views, watch time and subscribers in Insights.' },
    ],
    asks: 'Google will ask to let Blawby see your YouTube channel and its analytics, and to see, edit and delete your videos and captions: YouTube grants caption downloads only with that permission. Blawby only reads; it never uploads, edits or deletes anything on YouTube.',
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
export function itemsApplyLabel(items: IntegrationItems, starting: number, stopping: number): string | null {
  const count = (n: number) => itemsCount(items, n)
  if (starting && stopping) return `Update ${count(starting + stopping)}`
  if (starting) return `Sync ${count(starting)}`
  if (stopping) return `Stop syncing ${count(stopping)}`
  return null
}
