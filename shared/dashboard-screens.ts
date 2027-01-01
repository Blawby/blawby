import { NOTIFICATION_CATEGORIES } from './notification-categories'

/**
 * One dashboard screen that is only a document read through the Expo renderer: where it nests, the panel it carries and the document it reads.
 * `view` / `leaf` / `screen` name the document at `/api/dashboard/catalog`; `take` forwards route params (`name`, or `key=name` to send it under another key) and query values (`?name`, or `?*` for every one) into it,
 * and `with` sets a value the query may override. A screen without a document reads its own path from the account service.
 * `component` marks the few that are a Vue component of a reservation or a team member instead of a catalog document.
 */
export interface DashboardScreen {
  path: string
  id: string
  scope?: 'account'
  view?: string
  /** A document served outside the catalog: its path, with the query `with` and `take` build (`@path` is this screen's own path, `@fullpath` with its query, `@org` the business slug). */
  endpoint?: string
  leaf?: string
  screen?: string
  take?: readonly string[]
  with?: Readonly<Record<string, string>>
  component?: 'booking' | 'layout' | 'agreement-sign' | 'agreement' | 'insights'
  index?: true
  /** Drawn at a panel's width beside the screen that opened it, which keeps the rest of the frame (`LevelFlags.aside`). */
  aside?: true
  /** The screen's document carries a `preview`: the guest page opens over it while the route says `editMode=preview`. */
  preview?: true
  /** Stripe sends the owner back with the outcome in the address: it is read once, tracked, and the address cleaned. */
  checkoutReturn?: true
  column?: 'reading' | 'record' | 'leaf'
  /** The query the screen's own address carries (`LevelFlags.query`). */
  query?: readonly string[]
  /** The i18n key of the name a screen's panel carries, and of its document title. */
  name?: string
  /** A default child with nothing in it, as a directory's `index.vue` is: the screen is named by it and shows its own list when nothing is open. */
  blank?: true
  /** Attach straight to the page file at this path (under the scope) rather than nest under the screen whose path begins this one. */
  under?: string
  /**
   * The screen is a sheet at every width over the screen it was opened from, which `?from=` names by its path under the dashboard (`today` for
   * Today), and closes to it. `always` is one without a `from` too, over the screen above it; `opened` is an ordinary leaf without one.
   */
  sheet?: 'always' | 'opened'
  /** The values a param may take, or with `not` the ones it may not: another screen's static segment in its place. */
  validate?: { param: string; values: readonly string[]; not?: true }
  /**
   * `tab`: the workspace tab the screen lights. `back`: the exit of a destination root, `menu` or a path under the scope; a screen with a parent level goes Back to it.
   * `tabs: false`: a flow with no tabs. `dashboardFrame`: the screen takes the whole frame, so the level above it steps aside.
   * `thirdPane`: the screen sits beside its conversation and the list where the screen is wide enough for three.
   */
  meta?: Readonly<{ tab?: string; back?: string; tabs?: false; dashboardFrame?: true; thirdPane?: true }>
}

const INTEGRATIONS = ['facebook', 'instagram', 'discord', 'google-analytics', 'google-search-console', 'google-ads', 'meta-ads', 'vrbo', 'youtube']
const TASK_FILTERS = ['?range', '?assignee', '?status', '?kind', '?location_id', '?after', '?q', '?search'] as const
const OFFERING_SETUP = { view: 'offering_setup', take: ['?location_id', '?step', '?return_to', 'product_id'], index: true as const, meta: { tabs: false, dashboardFrame: true } as const }

const website = (path: string, id: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `website/${path}`, id, view: 'website', screen: path, ...extra })
const content = (path: string, id: string, leaf: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `website/${path}`, id, view: 'content', leaf, ...extra })
const location = (path: string, id: string, leaf: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `locations/${path}`, id, view: 'locations', leaf, take: ['location_slug'], ...extra })
const account = (path: string, id: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path, id, scope: 'account', ...extra })
const member = (path: string, section: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `team/:member_id/${path}`, id: `team-member-${path.replace(/\W+/g, '-')}`, view: 'team', leaf: 'member', with: { section }, take: ['member_id', ...path.includes(':concern') ? ['concern'] : []], ...extra })

/**
 * A reservation's screens. They open at `bookings/:booking_type/:record_id` (an order or a payment), at `bookings/:record_id` (a reservation),
 * beside a conversation at `messages/:conversation_id/reservation/:record_id` (and under Past and Blocked), where the record is the third pane, and under the Calendar at
 * `calendar/reservation/:record_id`.
 */
const BOOKING_LEAVES: ReadonlyArray<[path: string, leaf: string, extra?: Partial<DashboardScreen>]> = [
  ['agreement', 'agreement', { index: true }], ['agreement/prepare', 'prepare', { component: 'agreement', query: ['intent'] }], ['agreement/sign', 'sign', { component: 'agreement' }],
  ['condition-reports/:condition_kind', 'condition-:condition_kind', { index: true, validate: { param: 'condition_kind', values: ['move_in', 'move_out'] } }],
  ['condition-reports/:condition_kind/tenants', 'condition-:condition_kind-tenants'],
  ['condition-reports/:condition_kind/spaces', 'condition-:condition_kind-spaces'],
  ['condition-reports/:condition_kind/items', 'condition-:condition_kind-items', { index: true }],
  ['condition-reports/:condition_kind/items/item', 'condition-:condition_kind-item', { query: ['condition_room', 'condition_item'] }],
  ['condition-reports/:condition_kind/finish', 'condition-:condition_kind-finish'],
  ['lease-end', 'lease-end', { index: true }], ['lease-end/end', 'lease-end-end'],
  ['lease-end/renew', 'lease-end-renew', { index: true }], ['lease-end/renew/current', 'lease-end-current'],
  ['lease-end/renew/term', 'lease-end-term', { query: ['lease_end_date'] }],
  ['lease-end/renew/rent', 'lease-end-rent', { index: true, query: ['lease_end_date', 'next_check_in_date', 'next_check_out_date'] }],
  ['lease-end/renew/rent/notice', 'lease-end-notice', { index: true, query: ['lease_end_date', 'next_check_in_date', 'next_check_out_date'] }],
  ['lease-end/renew/rent/notice/edit', 'lease-end-rent-edit', { query: ['lease_end_date', 'next_check_in_date', 'next_check_out_date'] }],
  ['cancel', 'cancel'], ['change', 'change', { query: ['change_from'] }], ['dates', 'dates'], ['deposit', 'deposit', { index: true }],
  ['deposit/:kind', 'deposit-entry-:kind', { validate: { param: 'kind', values: ['received', 'returned', 'withheld'] } }], ['deposit/required', 'deposit-required'], ['extension', 'extension', { query: ['extension_from', 'to', 'version'] }],
  ['fulfil', 'fulfil'], ['guest', 'guest'], ['home', 'home'], ['manage', 'manage'], ['payment', 'payment', { query: ['period_start', 'rent_action'] }], ['person', 'person'], ['private-note', 'private-note'], ['refund', 'refund'], ['guest-review', 'guest-review'],
]
/** A reservation is the same screen under every root it opens at, so its panes carry the same ids. */
const bookingScreens = (root: string, detail: Partial<DashboardScreen>): DashboardScreen[] => [
  { path: root, id: 'booking-details', component: 'booking', leaf: 'detail', index: true, column: 'record', ...detail },
  ...BOOKING_LEAVES.map(([path, leaf, extra]): DashboardScreen => ({
    path: `${root}/${path}`, id: `booking-${path.replace(/\W+/g, '-')}`, component: 'booking', leaf, ...extra,
    // Preparing an agreement starts from the booking, where there may be no sent document to open beside it.
    ...(leaf === 'prepare' ? { under: root } : {}),
    ...(['lease-end-notice', 'lease-end-rent-edit'].includes(leaf) ? { under: `${root}/lease-end/renew` } : {}),
  })),
]
const BOOKING_SCREENS: readonly DashboardScreen[] = [
  ...bookingScreens('bookings/:booking_type/:record_id', { validate: { param: 'booking_type', values: ['order', 'payment'] }, meta: { tab: 'today', back: '' } }),
  ...bookingScreens('bookings/:record_id', { validate: { param: 'record_id', values: ['order', 'payment', 'stay'], not: true }, meta: { tab: 'today', back: '' } }),
  ...['messages', 'messages/past', 'messages/blocked'].flatMap(mailbox => bookingScreens(`${mailbox}/:conversation_id/reservation/:record_id`, { meta: { thirdPane: true } })),
  ...bookingScreens('calendar/reservation/:record_id', {}),
]

/** The reader's organizations, opened from a Menu: the account's own list (`ACCOUNT_WORKSPACE_PICKER`), over the Menu it was chosen in. */
const ORGANIZATIONS = { endpoint: '/api/account/screen', with: { path: '/dashboard/account/profile/organizations' } } as const

export const DASHBOARD_SCREENS: readonly DashboardScreen[] = [
  { path: 'billing', id: 'organization-billing', view: 'billing', leaf: 'index', take: ['?success', '?plan', '?canceled', '?checkout'], index: true, name: 'cms.plan_and_billing', checkoutReturn: true, blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'billing/change', id: 'organization-change-plan', view: 'billing', leaf: 'change' },
  ...(['payments', 'managed-ads', 'strategy'] as const).map((leaf): DashboardScreen => ({ path: `billing/${leaf}`, id: `organization-${leaf === 'payments' ? 'payments-offer' : leaf}`, view: 'billing', leaf, sheet: 'always',
    take: ['?from', '?success', '?plan', '?return_to', '?country'], query: ['from', 'success', 'plan', 'return_to', 'country'] })),
  { path: 'billing/upgrade', id: 'organization-upgrade', view: 'billing', leaf: 'upgrade', sheet: 'opened', take: ['?service', '?plan', '?continue_checkout', '?from', '?canceled', '?return_to', '?country'], query: ['service', 'plan', 'continue_checkout', 'from', 'canceled', 'return_to', 'country'] },

  ...BOOKING_SCREENS,

  { path: 'menu', id: 'organization-settings', endpoint: '/api/dashboard/menu', with: { view: 'screen' }, take: ['org=@org'], index: true, column: 'leaf', meta: { tab: 'menu' } },
  { path: 'menu/organizations', id: 'account-organizations', ...ORGANIZATIONS },
  { path: 'insights', id: 'organization-insights', component: 'insights', query: ['days'], meta: { tab: 'menu', back: 'menu' } },
  { path: 'insights/:section/:page?', id: 'organization-insights', component: 'insights', meta: { tab: 'menu', back: 'insights' } },
  { path: 'earnings', id: 'earnings', view: 'earnings', leaf: 'index', take: ['?*'], index: true, name: 'cms.earnings', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'earnings/transactions', id: 'earnings-transactions', view: 'earnings', leaf: 'transactions', take: ['?*'], index: true, name: 'cms.transactions' },
  { path: 'earnings/booking-value', id: 'booking-value', view: 'earnings', leaf: 'booking-value', take: ['?*'] },
  { path: 'earnings/performance', id: 'earnings-performance', view: 'earnings', leaf: 'performance', take: ['?*'] },
  { path: 'earnings/refunds', id: 'earnings-refunds', view: 'earnings', leaf: 'refunds', take: ['?*'], index: true, name: 'cms.refunds_and_disputes', blank: true },
  { path: 'earnings/refunds/approve', id: 'approve-refund', view: 'earnings', leaf: 'refund-approval', take: ['?*'] },

  { path: 'first-practice-area/:product_id?', id: 'offering-setup', ...OFFERING_SETUP },
  { path: 'products/first-experience', id: 'offering-setup', ...OFFERING_SETUP, take: OFFERING_SETUP.take.filter(key => key !== 'product_id') },
  { path: 'products/first-menu', id: 'offering-setup', ...OFFERING_SETUP, take: OFFERING_SETUP.take.filter(key => key !== 'product_id') },
  { path: 'bookings/stay/new', id: 'new-stay', view: 'stay_new', take: ['?product_id', '?check_in_date', '?check_out_date'], meta: { tab: 'today', back: '' } },
  { path: 'calendar/stays/new', id: 'new-stay', view: 'stay_new', with: { from: 'calendar' }, take: ['?product_id', '?check_in_date', '?check_out_date'] },
  { path: 'bookings/new', id: 'new-booking', view: 'booking_new', take: ['?product_id'], meta: { tab: 'calendar' } },

  { path: 'integrations', id: 'organization-integrations', view: 'integrations', take: ['?category'], index: true, name: 'cms.connections', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'integrations/airbnb', id: 'integration-airbnb', view: 'integration', with: { provider: 'airbnb' } },
  { path: 'integrations/google-calendar', id: 'google-calendar', endpoint: '/api/dashboard/bookings/calendar', with: { view: 'settings' }, take: ['path=@path'] },
  { path: 'integrations/webhooks', id: 'integration-webhooks', view: 'webhooks' },
  { path: 'integrations/hostaway-migration', id: 'integration-hostaway-migration', view: 'hostaway-migration' },
  { path: 'integrations/google-maps', id: 'integration-google-maps', view: 'integration', with: { provider: 'google-maps' }, take: ['?search'], index: true, name: 'Google Maps', blank: true },
  { path: 'integrations/google-maps/:location_slug', id: 'integration-google-maps-:location_slug', view: 'integration', with: { provider: 'google-maps' }, take: ['location=location_slug', '?search'], name: 'Google Maps' },
  { path: 'integrations/:provider', id: 'integration-:provider', view: 'integration', sheet: 'opened', take: ['provider', '?account_id', '?service', '?from'], query: ['account_id', 'service', 'from'], validate: { param: 'provider', values: INTEGRATIONS } },

  { path: 'platform-accounts', id: 'platform-accounts', view: 'platform-accounts', with: { offset: '0' }, take: ['?offset', '?user', '?organization'], index: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'platform-reports', id: 'platform-reports', view: 'platform-reports', with: { status: 'open' }, take: ['?status'], index: true, meta: { tab: 'menu', back: 'menu' } },

  { path: 'locations', id: 'locations', view: 'locations', leaf: 'index', index: true, blank: true, meta: { tab: 'menu', back: 'menu' } },
  location('new', 'location-new', 'new', { take: [] }),
  location(':location_slug', 'location-index', 'overview', { index: true, blank: true }),
  location(':location_slug/address', 'location-address', 'address'),
  location(':location_slug/contact', 'location-contact', 'contact'),
  location(':location_slug/description', 'location-description', 'description'),
  location(':location_slug/hours', 'location-hours', 'hours', { index: true }),
  location(':location_slug/hours/:concern', 'location-hours-leaf', 'hours/:concern'),
  location(':location_slug/hours/exceptions', 'location-hours-exceptions', 'exceptions', { index: true }),
  location(':location_slug/hours/exceptions/:exception', 'location-hours-exception', 'exception', { take: ['location_slug', 'exception'] }),
  location(':location_slug/name', 'location-name', 'name'),
  location(':location_slug/photos', 'location-photos', 'photos'),
  location(':location_slug/settings', 'location-settings', 'settings', { index: true, blank: true }),
  location(':location_slug/settings/status', 'location-status', 'status'),

  { path: 'messages/new', id: 'new-team-conversation', view: 'team-conversation', take: ['?booking_id', '?location_id'], meta: { tab: 'messages' } },

  { path: 'payments', id: 'organization-payments', view: 'payments', leaf: 'index', index: true, name: 'cms.payments', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'payments/payout-method', id: 'organization-payout-method', view: 'payments', leaf: 'payout-method', sheet: 'opened', take: ['?return_to', '?country', '?from', '?stripe_connect', '?success'],
    query: ['return_to', 'country', 'from', 'stripe_connect', 'tab', 'success', 'plan'] },
  { path: 'payments/surcharge', id: 'organization-surcharge', view: 'payments', leaf: 'surcharge' },
  { path: 'payments/unpaid', id: 'organization-unpaid', view: 'payments', leaf: 'unpaid' },

  { path: 'tasks', id: 'organization-tasks', component: 'layout', endpoint: '/api/dashboard/today', with: { document: 'true', view: 'tasks' }, take: ['org=@org', ...TASK_FILTERS], index: true, blank: true, meta: { tab: 'today' } },
  { path: 'tasks/:task_id', id: 'organization-task', view: 'tasks', leaf: 'task', take: ['task_id', ...TASK_FILTERS, '?back'], index: true, blank: true },
  { path: 'tasks/:task_id/:task_leaf', id: 'organization-task-leaf', view: 'tasks', leaf: ':task_leaf', take: ['task_id', ...TASK_FILTERS, '?back'], validate: { param: 'task_leaf', values: ['complete', 'skip', 'decline', 'edit', 'guest-review-feedback'] } },

  { path: 'shipping', id: 'organization-shipping', view: 'shipping', leaf: 'index', index: true, name: 'cms.shipping_and_pickup', blank: true, meta: { tab: 'catalog', back: 'products' } },
  { path: 'shipping/pickup', id: 'shipping-pickup', view: 'shipping', leaf: 'pickup' },
  { path: 'shipping/zones/:zone_id', id: 'shipping-zone', view: 'shipping', leaf: 'zone', take: ['zone_id', '?location_id'] },

  { path: 'team', id: 'organization-members', view: 'team', leaf: 'index', index: true, blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'team/invite', id: 'team-invite', endpoint: '/api/dashboard/members/invitations', take: ['org=@org', '?listing_id'] },
  { path: 'team/:member_id', id: 'team-member', view: 'team', leaf: 'member', take: ['member_id'], index: true, blank: true },
  { path: 'team/:member_id/role', id: 'team-member-role', view: 'team', leaf: 'role', take: ['member_id'] },
  member('homes', 'homes'),
  member('hours', 'hours', { index: true, blank: true }),
  member('hours/:concern', 'hours'),
  member('profile', 'profile', { index: true, blank: true }),
  member('profile/:concern', 'profile'),
  member('remove', 'remove'),
  member('time-off', 'time-off'),

  website('booking', 'organization-website-booking'),
  website('brand', 'organization-brand', { index: true, blank: true }),
  website('brand/announcement', 'organization-announcement', { index: true }),
  ...['button', 'description', 'headline', 'image', 'visibility'].map(field => website(`brand/announcement/${field}`, `organization-announcement-${field}`)),
  ...['color', 'contact', 'description', 'favicon', 'font', 'logo', 'name', 'navigation', 'sharing-image'].map(field => website(`brand/${field}`, `organization-${field}`)),
  content('blog', 'organization-blog', 'blog', { index: true, blank: true, take: ['?filter', '?cursor'] }),
  content('blog/:post_id', 'blog-article', 'article', { preview: true, index: true, meta: { dashboardFrame: true }, take: ['post_id', '?collection'] }),
  // An article's settings, each its own screen under the article, as the Vue editor's settings menu.
  ...['settings', 'publish', 'cover', 'visibility', 'slug', 'author', 'category', 'excerpt', 'seo-keywords', 'published-at'].map(setting =>
    content(`blog/:post_id/${setting}`, `blog-article-${setting}`, 'article', { aside: true, take: ['post_id', '?from'], with: { article_field: setting } })),
  content('blog/categories', 'organization-blog-categories', 'categories', { index: true, take: ['?collection'] }),
  content('blog/categories/:category_id', 'organization-blog-category', 'category', { take: ['category_id', '?collection'] }),
  content('careers', 'organization-careers', 'careers', { index: true }),
  content('careers/:job_id', 'career-job-editor', 'career', { take: ['job_id'] }),
  content('careers/new', 'career-job-editor', 'career', { with: { job_id: 'new' } }),
  content('newsletter', 'newsletter', 'newsletter', { index: true }),
  content('pages', 'organization-pages', 'pages', { index: true, blank: true }),
  content('pages/tasks', 'organization-page-tasks', 'pages', { with: { pages_view: 'tasks' } }),
  content('pages/:page_id', 'organization-page', 'page', { index: true, preview: true, take: ['page_id'] }),
  content('pages/:page_id/title', 'organization-page-title', 'page', { take: ['page_id'], with: { page_field: 'title' } }),
  content('pages/:page_id/photo', 'organization-page-photo', 'page', { take: ['page_id'], with: { page_field: 'photo' } }),
  content('pages/:page_id/summary', 'organization-page-summary', 'page', { take: ['page_id'], with: { page_field: 'summary' } }),
  content('pages/:page_id/sections/:block_id', 'organization-page-section', 'section', { index: true, preview: true, take: ['page_id', 'block_id', '?type', '?after', '?before', '?insert'] }),
  content('pages/:page_id/sections/:block_id/:collection/:record_index', 'organization-page-record', 'record', { take: ['page_id', 'block_id', 'collection', 'record_index'] }),
  content('posts', 'organization-posts', 'posts', { index: true, take: ['?location_id', '?status', '?cursor'] }),
  content('posts/:post_id/schedule', 'post-schedule', 'post', { take: ['post_id'], with: { schedule: 'true' } }),
  content('posts/:post_id/publications/:publication_id', 'post-publication', 'post', { take: ['post_id', 'publication_id', '?location_id'] }),
  content('posts/:post_id', 'post-editor', 'post', { preview: true, index: true, take: ['post_id', '?location_id', '?publish_failure', '?announce'] }),
  website('preferences', 'organization-preferences', { index: true, blank: true }),
  website('preferences/currency', 'organization-currency'),
  website('preferences/domains', 'organization-domains', { index: true }),
  website('preferences/localization', 'organization-localization', { index: true }),
  website('preferences/redirects', 'organization-redirects', { index: true }),
  website('preferences/reviews', 'organization-website-reviews'),
  website('preferences/status', 'organization-status', { sheet: 'always', take: ['?from'], query: ['from'] }),
  content('qa', 'organization-qa', 'qa', { index: true, take: ['?location_id', '?page_path'] }),
  content('qa/:qa_id', 'organization-qa-record', 'qa-record', { take: ['qa_id', '?location_id', '?page_path'] }),
  content('reviews', 'organization-reviews', 'reviews', { index: true, take: ['?location_id'] }),
  content('reviews/:review_id', 'organization-review-record', 'review', { take: ['review_id', '?location_id'] }),

  account('menu', 'account-menu', { index: true, column: 'leaf', meta: { tab: 'menu' } }),
  account('menu/organizations', 'account-organizations', ORGANIZATIONS),
  account('activity', 'account-activity', { index: true, blank: true, meta: { tab: 'menu', back: 'menu' } }),
  account('activity/:kind/:id', 'account-booking-details', { index: true, column: 'record', validate: { param: 'kind', values: ['booking', 'stay', 'payment'] }, meta: { back: 'activity' } }),
  account('activity/:kind/:id/agreement/sign', 'account-agreement-sign-panel', { component: 'agreement-sign' }),
  account('activity/cancelled', 'account-activity-cancelled', { index: true, meta: { dashboardFrame: true } }),
  account('activity/upcoming', 'account-activity-upcoming', { index: true, meta: { dashboardFrame: true } }),
  // A visit opened from Upcoming or Cancelled stays beside that list, and returns to it.
  ...(['upcoming', 'cancelled'] as const).flatMap(list => [
    account(`activity/${list}/:kind/:id`, 'account-booking-details', { index: true, column: 'record', validate: { param: 'kind', values: ['booking', 'stay'] } }),
    account(`activity/${list}/:kind/:id/agreement/sign`, 'account-agreement-sign-panel', { component: 'agreement-sign' }),
  ]),
  account('calendar', 'account-calendar', { index: true, column: 'record', blank: true, endpoint: '/api/account/agenda', take: ['path=@fullpath'], meta: { tab: 'calendar' } }),
  account('calendar/:day', 'account-calendar-day', { index: true, column: 'leaf', endpoint: '/api/account/agenda', take: ['path=@fullpath'] }),
  account('profile', 'account-profile', { index: true, blank: true, meta: { tab: 'menu', back: 'menu' } }),
  account('profile/organizations', 'account-organizations'),
  account('profile/appearance', 'account-appearance'),
  account('profile/calendar', 'availability-organizations', { index: true }),
  account('profile/calendar/:organization_id', 'member-availability', { index: true, blank: true, under: 'profile' }),
  account('profile/calendar/:organization_id/google-calendar', 'member-google-calendar'),
  account('profile/calendar/:organization_id/hours', 'member-hours', { index: true, blank: true }),
  account('profile/calendar/:organization_id/hours/:concern', 'member-hours-field'),
  account('profile/calendar/:organization_id/profile', 'member-profile', { index: true, blank: true }),
  account('profile/calendar/:organization_id/profile/:concern', 'member-profile-field'),
  account('profile/calendar/:organization_id/time-off', 'member-time-off'),
  account('profile/login', 'account-login'),
  account('profile/notifications', 'account-notifications', { index: true, blank: true }),
  account('profile/notifications/:category', 'account-notification-category', { validate: { param: 'category', values: NOTIFICATION_CATEGORIES } }),
  account('profile/organizations/:organization_id/delete', 'organization-delete', { under: 'profile' }),
  account('profile/payments', 'account-payments'),
  account('profile/personal', 'account-personal'),
  account('invitations/:invitation_id', 'account-invitation', { endpoint: '/api/account/invitation', take: ['id=invitation_id'] }),
]

/**
 * One screen of the product editor: where it nests, the name its panel carries, and the document it reads.
 * `screen` names the document when it is not the path; `:name` is a route param and `?name` a query value appended when present.
 * `field` marks a field of the product (read at the catalog's location scope) rather than a screen of the stay listing.
 */
/** `frame` takes the whole frame, as Vue's photo grids did, stepping the editor aside. */
/** `under` names a parent in the URL's path. `openedFrom` accepts a same-product index from the URL's `from` query. */
export interface ProductScreen { path: string; id: string; screen?: string; field?: true; index?: true | 'when-open'; column?: 'leaf' | 'frame'; under?: string; openedFrom?: { indexes: readonly string[]; parent?: true } }

const listingPhotoIndexes = ['product-all-photos', 'product-additional-photos']
const photoGridIndexes = [...listingPhotoIndexes, 'product-photo-room-index']

export const PRODUCT_SCREENS: readonly ProductScreen[] = [
  { path: 'accessibility', id: 'product-accessibility', index: true },
  { path: 'accessibility/:feature', id: 'product-accessibility-feature' },
  { path: 'agreement', id: 'product-agreement', index: true },
  { path: 'agreement/pdf', id: 'product-agreement-pdf' },
  { path: 'agreement/template', id: 'product-agreement-template' },
  { path: 'amenities', id: 'product-amenities' },
  { path: 'amenities/unavailable', id: 'product-amenities-unavailable' },
  { path: 'amenities/:code', id: 'product-amenity', screen: 'amenities/:code/?amenity_group' },
  { path: 'arrival-time', id: 'product-arrival-time' },
  { path: 'attributes/:definition_id', id: 'product-attribute', field: true },
  { path: 'availability', id: 'product-stay-availability', index: true },
  { path: 'availability/:setting', id: 'product-stay-availability-:setting' },
  { path: 'availability/check-in-day', id: 'product-stay-check-in-day-minimums' },
  { path: 'booking', id: 'product-booking', index: true },
  { path: 'booking/:concern', id: 'booking-:concern' },
  { path: 'booking/schedule', id: 'booking-schedule', screen: 'booking/schedule/?location_id', index: true },
  { path: 'booking/schedule/:weekday', id: 'booking-schedule-:weekday', screen: 'booking/schedule/?location_id/:weekday' },
  { path: 'cancellation', id: 'product-cancellation', index: true },
  { path: 'cancellation/:period', id: 'product-cancellation-policy' },
  { path: 'check-in-method', id: 'product-check-in-method', index: true },
  { path: 'check-in-method/method', id: 'product-check-in-method-choice' },
  { path: 'check-in-method/instructions', id: 'product-check-in-instructions' },
  { path: 'checkout-instructions', id: 'product-checkout-instructions', index: true },
  { path: 'checkout-instructions/:task', id: 'product-checkout-instruction' },
  { path: 'checkout-instructions/add', id: 'product-checkout-instruction-choices', index: true },
  { path: 'collections', id: 'product-collections', field: true, index: true, column: 'leaf' },
  { path: 'description', id: 'product-description', field: true, index: true, column: 'leaf' },
  { path: 'description/:section', id: 'product-description-section' },
  { path: 'directions', id: 'product-directions' },
  { path: 'guest-safety', id: 'product-guest-safety', index: true },
  { path: 'guest-safety/:section', id: 'product-guest-safety-section' },
  { path: 'guests', id: 'product-guests' },
  { path: 'house-manual', id: 'product-house-manual' },
  { path: 'house-rules', id: 'product-house-rules', index: 'when-open' },
  { path: 'house-rules/additional-rules', id: 'product-additional-rules', screen: 'additional-rules' },
  { path: 'house-rules/arrival-time', id: 'product-arrival-time' },
  { path: 'unit', id: 'product-unit' },
  { path: 'internal-name', id: 'product-internal-name' },
  { path: 'kind', id: 'product-kind', field: true },
  { path: 'location', id: 'product-location', index: true },
  { path: 'location/:field', id: 'product-location-description' },
  { path: 'location/sharing', id: 'location-sharing' },
  { path: 'locations', id: 'product-locations', field: true, index: true },
  { path: 'locations/:location_id', id: 'product-location', field: true },
  { path: 'members', id: 'product-members', index: true },
  { path: 'name', id: 'product-name', field: true },
  { path: 'options', id: 'product-options' },
  { path: 'order-url', id: 'product-order-url', field: true },
  { path: 'page', id: 'product-page' },
  { path: 'photo', id: 'product-photo', index: true },
  { path: 'photo/add', id: 'product-photo-add', openedFrom: { indexes: listingPhotoIndexes, parent: true } },
  { path: 'photo/additional-photos', id: 'product-additional-photos', index: true, column: 'frame' },
  { path: 'photo/gallery/add', id: 'product-gallery-add' },
  { path: 'photo/photos', id: 'product-all-photos', index: true, column: 'frame' },
  { path: 'photo/photos/:photo_id', id: 'product-photo-detail', index: true, openedFrom: { indexes: photoGridIndexes, parent: true } },
  { path: 'photo/photos/:photo_id/room', id: 'product-photo-room', openedFrom: { indexes: photoGridIndexes } },
  { path: 'photo/rooms/:room_id', id: 'product-photo-room-index', index: true, column: 'frame' },
  { path: 'photo/rooms/:room_id/accessibility', id: 'product-room-accessibility', index: true },
  { path: 'photo/rooms/:room_id/accessibility/:feature', id: 'product-room-accessibility-feature' },
  { path: 'photo/rooms/:room_id/add', id: 'product-room-photo-add' },
  { path: 'photo/rooms/:room_id/amenities', id: 'product-room-amenities' },
  { path: 'photo/rooms/:room_id/beds', id: 'product-room-beds' },
  { path: 'photo/rooms/:room_id/privacy', id: 'product-room-privacy' },
  { path: 'photo/rooms/add', id: 'product-room-add' },
  { path: 'price', id: 'product-price', index: true },
  { path: 'price/amounts/:product_variant_id', id: 'product-amount', screen: 'price/amounts/:product_variant_id/?location_id', under: 'price' },
  { path: 'price/early-bird', id: 'product-early-bird', index: true },
  { path: 'price/early-bird/:rule', id: 'product-early-bird-rule' },
  { path: 'price/last-minute', id: 'product-last-minute', index: true },
  { path: 'price/last-minute/:rule', id: 'product-last-minute-rule' },
  { path: 'price/trip-length', id: 'product-trip-length', index: true },
  { path: 'price/trip-length/:rule', id: 'product-trip-length-rule' },
  { path: 'price/:setting', id: 'product-price-:setting' },
  { path: 'property-type', id: 'product-property-type' },
  { path: 'custom-link', id: 'product-custom-link' },
  { path: 'publication', id: 'product-publication', field: true, index: true, column: 'leaf' },
  { path: 'publication/availability', id: 'product-availability', field: true },
  { path: 'publication/visibility', id: 'product-visibility', field: true },
  { path: 'rooms', id: 'product-rooms' },
  { path: 'security-deposit', id: 'product-security-deposit' },
  { path: 'shipping', id: 'product-shipping' },
  { path: 'team', id: 'product-team', index: true },
  { path: 'team/access/:member_id', id: 'product-team-access' },
  { path: 'team/cleaning', id: 'product-team-cleaning', index: true },
  { path: 'team/cleaning/:member_id', id: 'product-team-cleaner' },
  { path: 'team/host', id: 'product-team-host' },
  { path: 'turnover-checklist', id: 'product-turnover-checklist', index: true },
  { path: 'turnover-checklist/:item_id', id: 'product-turnover-item', index: 'when-open' },
  { path: 'turnover-checklist/add', id: 'product-turnover-item-add' },
  { path: 'turnover-checklist/copy', id: 'product-turnover-copy' },
  { path: 'turnover-checklist/:item_id/order', id: 'product-turnover-order' },
  { path: 'wifi', id: 'product-wifi' },
]
