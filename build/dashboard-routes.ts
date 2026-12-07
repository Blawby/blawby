import type { PageNode } from './booking-routes'
import { nodeAt } from './booking-routes'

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
  /** A document served outside the catalog: its path, with the query `with` and `take` build (`@path` is this screen's own path, `@fullpath` with its query). */
  endpoint?: string
  leaf?: string
  screen?: string
  take?: readonly string[]
  with?: Readonly<Record<string, string>>
  component?: 'booking' | 'layout' | 'agreement-sign' | 'invite' | 'insights'
  index?: true
  /** The screen's document carries a `preview`: the guest page opens over it while the route says `editMode=preview`. */
  preview?: true
  /** Stripe sends the owner back with the outcome in the address: it is read once, tracked, and the address cleaned. */
  checkoutReturn?: true
  column?: 'reading' | 'record' | 'leaf'
  /** The i18n key of the name a screen's panel carries, and of its document title. */
  name?: string
  title?: string
  /** A default child with nothing in it, as a directory's `index.vue` is: the screen is named by it and shows its own list when nothing is open. */
  blank?: true
  /** Attach straight to the page file at this path (under the scope) rather than nest under the screen whose path begins this one. */
  under?: string
  validate?: { param: string; values: readonly string[] }
  meta?: Readonly<Record<string, unknown>>
}

const ORG = '/dashboard/:org_slug()'
const INTEGRATIONS = ['facebook', 'instagram', 'discord', 'google-analytics', 'google-search-console', 'google-ads', 'meta-ads', 'vrbo', 'youtube']
const OFFERING_SETUP = { view: 'offering_setup', take: ['?location_id', '?step', '?return_to', 'product_id'], index: true as const, meta: { tabs: false, dashboardFrame: true } }
const ACCOUNT = '/dashboard/account'

const website = (path: string, id: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `website/${path}`, id, view: 'website', screen: path, ...extra })
const content = (path: string, id: string, leaf: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `website/${path}`, id, view: 'content', leaf, ...extra })
const location = (path: string, id: string, leaf: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `locations/${path}`, id, view: 'locations', leaf, take: ['location_slug'], ...extra })
const account = (path: string, id: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path, id, scope: 'account', ...extra })
const booking = (path: string, id: string, leaf: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `bookings/:booking_type/:record_id/${path}`, id, component: 'booking', leaf, ...extra })
const member = (path: string, section: string, extra: Partial<DashboardScreen> = {}): DashboardScreen => ({ path: `team/:member_id/${path}`, id: `team-member-${path.replace(/\W+/g, '-')}`, view: 'team', leaf: 'member', with: { section }, take: ['member_id', ...path.includes(':concern') ? ['concern'] : []], ...extra })

export const DASHBOARD_SCREENS: readonly DashboardScreen[] = [
  { path: 'billing', id: 'organization-billing', view: 'billing', leaf: 'index', take: ['?success', '?plan', '?canceled', '?checkout'], index: true, name: 'cms.plan_and_billing', title: 'cms.plan_and_billing_blawby', checkoutReturn: true, blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'billing/change', id: 'organization-change-plan', view: 'billing', leaf: 'change', title: 'cms.change_plan_blawby' },
  { path: 'billing/managed-ads', id: 'organization-managed-ads', view: 'billing', leaf: 'managed-ads', title: 'cms.managed_ads_blawby' },
  { path: 'billing/strategy', id: 'organization-strategy', view: 'billing', leaf: 'strategy', title: 'cms.seo_and_marketing_strategy_blawby' },
  { path: 'billing/upgrade', id: 'organization-upgrade', view: 'billing', leaf: 'upgrade', take: ['?service', '?plan'] },

  booking('change', 'booking-change', 'change'),
  booking('dates', 'booking-dates', 'dates'),
  booking('deposit', 'booking-deposit-panel', 'deposit', { index: true }),
  booking('deposit/:kind', 'booking-deposit-entry', 'deposit-entry-:kind', { validate: { param: 'kind', values: ['received', 'returned', 'withheld'] } }),
  booking('deposit/required', 'booking-deposit-required', 'deposit-required'),
  booking('fulfil', 'booking-fulfil', 'fulfil'),
  booking('guest', 'booking-guest', 'guest'),
  booking('payment', 'booking-payment', 'payment'),
  booking('private-note', 'booking-private-note', 'private-note'),
  booking('refund', 'booking-refund', 'refund'),

  { path: 'menu', id: 'organization-settings', endpoint: '/api/dashboard/menu', with: { view: 'screen' }, take: ['org=org_slug'], index: true, column: 'leaf', title: 'cms.menu_blawby_dashboard', meta: { tab: 'menu' } },
  { path: 'insights/:section?/:page?', id: 'organization-insights', component: 'insights', meta: { tab: 'menu', back: 'menu' } },
  { path: 'earnings', id: 'earnings', view: 'earnings', leaf: 'index', take: ['?*'], index: true, name: 'cms.earnings', title: 'cms.earnings_blawby', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'earnings/transactions', id: 'earnings-transactions', view: 'earnings', leaf: 'transactions', take: ['?*'], index: true, name: 'cms.transactions', title: 'cms.transactions_blawby' },
  { path: 'earnings/booking-value', id: 'booking-value', view: 'earnings', leaf: 'booking-value', take: ['?*'], title: 'cms.confirmed_booking_value_blawby' },
  { path: 'earnings/performance', id: 'earnings-performance', view: 'earnings', leaf: 'performance', take: ['?*'] },
  { path: 'earnings/payouts', id: 'earnings-payouts', view: 'earnings', leaf: 'payouts', take: ['?*'], index: true, column: 'reading', name: 'cms.payout_history', title: 'cms.stripe_payout_history_blawby', blank: true },
  { path: 'earnings/payouts/:payout_id', id: 'earnings-payout', view: 'earnings', leaf: 'payout', take: ['?*', 'payout_id'], title: 'cms.payout_blawby' },
  { path: 'earnings/refunds', id: 'earnings-refunds', view: 'earnings', leaf: 'refunds', take: ['?*'], index: true, name: 'cms.refunds_and_disputes', blank: true },
  { path: 'earnings/refunds/approve', id: 'approve-refund', view: 'earnings', leaf: 'refund-approval', take: ['?*'] },

  { path: 'first-practice-area/:product_id?', id: 'offering-setup', ...OFFERING_SETUP },
  { path: 'products/first-experience', id: 'offering-setup', ...OFFERING_SETUP, take: OFFERING_SETUP.take.filter(key => key !== 'product_id') },
  { path: 'products/first-menu', id: 'offering-setup', ...OFFERING_SETUP, take: OFFERING_SETUP.take.filter(key => key !== 'product_id') },
  { path: 'bookings/stay/new', id: 'new-stay', view: 'stay_new', take: ['?product_id', '?check_in_date', '?check_out_date'], meta: { tab: 'today', back: 'dashboard-orgSlug' } },
  { path: 'bookings/new', id: 'new-booking', view: 'booking_new', take: ['?product_id'], meta: { tab: 'calendar' } },

  { path: 'integrations', id: 'organization-integrations', view: 'integrations', with: { plan: 'all' }, index: true, name: 'cms.connections', title: 'cms.connections_blawby_dashboard', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'integrations/airbnb', id: 'integration-airbnb', view: 'integration', with: { provider: 'airbnb' } },
  { path: 'integrations/google-calendar', id: 'google-calendar', endpoint: '/api/dashboard/bookings/calendar', with: { view: 'settings' }, take: ['path=@path'] },
  { path: 'integrations/hostaway-migration', id: 'integration-hostaway-migration', view: 'hostaway-migration' },
  { path: 'integrations/google-maps', id: 'integration-google-maps', view: 'integration', with: { provider: 'google-maps' }, take: ['?search'], index: true, name: 'Google Maps', blank: true },
  { path: 'integrations/google-maps/:location_slug', id: 'integration-google-maps-:location_slug', view: 'integration', with: { provider: 'google-maps' }, take: ['location=location_slug', '?search'], name: 'Google Maps' },
  { path: 'integrations/:provider', id: 'integration-:provider', view: 'integration', take: ['provider', '?account_id', '?service'], validate: { param: 'provider', values: INTEGRATIONS } },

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

  { path: 'payments', id: 'organization-payments', view: 'payments', leaf: 'index', index: true, name: 'cms.payments', title: 'cms.payments_blawby', blank: true, meta: { tab: 'menu', back: 'dashboard-org_slug-earnings' } },
  { path: 'payments/payout-method', id: 'organization-payout-method', view: 'payments', leaf: 'payout-method' },
  { path: 'payments/surcharge', id: 'organization-surcharge', view: 'payments', leaf: 'surcharge' },
  { path: 'payments/unpaid', id: 'organization-unpaid', view: 'payments', leaf: 'unpaid' },

  { path: 'tasks', id: 'organization-tasks', view: 'tasks', leaf: 'index', take: ['?range', '?assignee'], index: true, blank: true, meta: { tab: 'today' } },
  { path: 'tasks/:task_id', id: 'organization-task', view: 'tasks', leaf: 'task', take: ['task_id'], index: true, blank: true },
  { path: 'tasks/:task_id/:task_leaf', id: 'organization-task-leaf', view: 'tasks', leaf: ':task_leaf', take: ['task_id'], validate: { param: 'task_leaf', values: ['complete', 'skip', 'decline', 'edit'] } },

  { path: 'shipping', id: 'organization-shipping', view: 'shipping', leaf: 'index', index: true, name: 'cms.shipping_and_pickup', title: 'cms.shipping_and_pickup_blawby', blank: true, meta: { tab: 'catalog', back: 'dashboard-org_slug-products' } },
  { path: 'shipping/pickup', id: 'shipping-pickup', view: 'shipping', leaf: 'pickup', title: 'cms.local_pickup_blawby' },
  { path: 'shipping/zones/:zone_id', id: 'shipping-zone', view: 'shipping', leaf: 'zone', take: ['zone_id', '?location_id'], title: 'cms.shipping_zone_blawby' },

  { path: 'team', id: 'organization-members', view: 'team', leaf: 'index', index: true, title: 'cms.team_blawby_dashboard', blank: true, meta: { tab: 'menu', back: 'menu' } },
  { path: 'team/invite', id: 'team-invite', component: 'invite', endpoint: '/api/dashboard/members/invitations', take: ['org=org_slug'] },
  { path: 'team/invitations/:invitation_id', id: 'team-invitation', view: 'team', leaf: 'invitation', take: ['invitation_id'] },
  { path: 'team/:member_id', id: 'team-member', view: 'team', leaf: 'member', take: ['member_id'], index: true, blank: true },
  { path: 'team/:member_id/role', id: 'team-member-role', view: 'team', leaf: 'role', take: ['member_id'] },
  member('hours', 'hours', { index: true, blank: true }),
  member('hours/:concern', 'hours'),
  member('profile', 'profile', { index: true, blank: true }),
  member('profile/:concern', 'profile'),
  member('time-off', 'time-off'),

  website('booking', 'organization-website-booking'),
  website('brand', 'organization-brand', { index: true, blank: true }),
  website('brand/announcement', 'organization-announcement', { index: true }),
  ...['button', 'description', 'headline', 'image', 'visibility'].map(field => website(`brand/announcement/${field}`, `organization-announcement-${field}`)),
  ...['color', 'contact', 'description', 'favicon', 'font', 'logo', 'name', 'navigation', 'sharing-image'].map(field => website(`brand/${field}`, `organization-${field}`)),
  content('blog', 'organization-blog', 'blog', { index: true, blank: true, take: ['?filter', '?cursor'] }),
  content('blog/:post_id', 'blog-article', 'article', { take: ['post_id', '?collection', '?add'] }),
  content('blog/categories', 'organization-blog-categories', 'categories', { index: true, take: ['?collection'] }),
  content('blog/categories/:category_id', 'organization-blog-category', 'category', { take: ['category_id', '?collection'] }),
  content('careers', 'organization-careers', 'careers', { index: true }),
  content('careers/:job_id', 'career-job-editor', 'career', { take: ['job_id'] }),
  content('careers/new', 'career-job-editor', 'career', { with: { job_id: 'new' } }),
  content('newsletter', 'newsletter', 'newsletter', { index: true }),
  content('pages', 'organization-pages', 'pages', { index: true, blank: true }),
  content('pages/:page_id', 'organization-page', 'page', { index: true, preview: true, take: ['page_id'] }),
  content('pages/:page_id/sections/:block_id', 'organization-page-section', 'section', { index: true, preview: true, take: ['page_id', 'block_id', '?type'] }),
  content('pages/:page_id/sections/:block_id/:collection/:record_index', 'organization-page-record', 'record', { take: ['page_id', 'block_id', 'collection', 'record_index'] }),
  content('posts', 'organization-posts', 'posts', { index: true, take: ['?location_id', '?status', '?cursor'] }),
  content('posts/:post_id', 'post-editor', 'post', { take: ['post_id', '?location_id'] }),
  website('preferences', 'organization-preferences', { index: true, blank: true }),
  website('preferences/currency', 'organization-currency'),
  website('preferences/domains', 'organization-domains', { index: true }),
  website('preferences/localization', 'organization-localization', { index: true }),
  website('preferences/redirects', 'organization-redirects', { index: true }),
  website('preferences/reviews', 'organization-website-reviews'),
  website('preferences/status', 'organization-status'),
  content('qa', 'organization-qa', 'qa', { index: true, take: ['?location_id', '?page_path'] }),
  content('qa/:qa_id', 'organization-qa-record', 'qa-record', { take: ['qa_id', '?location_id', '?page_path'] }),
  content('reviews', 'organization-reviews', 'reviews', { index: true, take: ['?location_id'] }),
  content('reviews/:review_id', 'organization-review-record', 'review', { take: ['review_id', '?location_id'] }),

  account('menu', 'account-menu', { index: true, column: 'leaf', title: 'cms.menu_blawby', meta: { tab: 'menu' } }),
  account('activity', 'account-activity', { index: true, title: 'Past activity | Blawby', blank: true, meta: { tab: 'menu', back: 'menu' } }),
  account('activity/:kind/:id', 'account-booking-details', { index: true, column: 'record', validate: { param: 'kind', values: ['booking', 'stay', 'payment'] } }),
  account('activity/:kind/:id/agreement/sign', 'account-agreement-sign-panel', { component: 'agreement-sign' }),
  account('activity/cancelled', 'account-activity-cancelled', { index: true, title: 'Cancelled | Blawby', meta: { dashboardFrame: true } }),
  account('activity/upcoming', 'account-activity-upcoming', { index: true, title: 'Upcoming | Blawby', meta: { dashboardFrame: true } }),
  account('calendar', 'account-calendar', { index: true, column: 'record', blank: true, endpoint: '/api/account/agenda', take: ['path=@fullpath'], meta: { tab: 'calendar' } }),
  account('calendar/:day', 'account-calendar-day', { index: true, column: 'leaf', endpoint: '/api/account/agenda', take: ['path=@fullpath'] }),
  account('profile', 'account-profile', { index: true, title: 'Account settings | Blawby Dashboard', blank: true, meta: { tab: 'menu', back: 'menu' } }),
  account('profile/organizations', 'account-organizations', { component: 'layout', endpoint: '/api/account/organization-list' }),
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
  account('profile/notifications', 'account-notifications', { index: true, title: 'Notifications | Blawby Dashboard', blank: true }),
  account('profile/notifications/:category', 'account-notification-category'),
  account('profile/organizations/:organization_id/delete', 'organization-delete', { title: 'Delete organization | Blawby', under: 'profile' }),
  account('profile/payments', 'account-payments', { title: 'Payments | Blawby' }),
  account('profile/personal', 'account-personal'),
  account('invitations/:invitation_id', 'account-invitation', { endpoint: '/api/account/invitation', take: ['id=invitation_id'] }),
]

/** Page files whose directory showed nothing of its own, only the children's screens. */
const BLANK_PAGES: readonly { scope?: 'account'; path: string }[] = [
  { path: 'bookings/:booking_type/:record_id' }, { path: 'calendar' }, { path: 'calendar/settings' }, { path: 'calendar/settings/availability' },
  { path: 'products' }, { path: 'products/menu/:collection_id' },
  { path: 'website' },
  
]

const routePath = (path: string) => path.replace(/:(\w+)/g, ':$1()')
const routeName = (scope: string, path: string) => `${scope}-${path.replace(/[:?]/g, '').replace(/\//g, '-')}`

/**
 * The dashboard's document screens are route records over one page, nested as their files were: a screen is a child of the nearest screen whose path
 * begins its own, else of the page file that holds the rest of its directory. Its parent pane and its Back are that record.
 */
export function mountDashboardScreens(pages: PageNode[], page: string, blank: string): void {
  const nodes = new Map<string, PageNode>()
  const key = (entry: DashboardScreen) => `${entry.scope ?? 'org'}:${entry.path}`
  const root = (entry: DashboardScreen) => entry.scope === 'account' ? ACCOUNT : ORG
  const scopeName = (entry: DashboardScreen) => entry.scope === 'account' ? 'dashboard-account' : 'dashboard-org_slug'
  for (const entry of DASHBOARD_SCREENS) {
    nodes.set(key(entry), { path: routePath(entry.path), name: routeName(scopeName(entry), entry.path), file: page, meta: { layout: 'dashboard', ...entry.meta, dashboardScreen: entry } })
  }
  for (const entry of DASHBOARD_SCREENS) {
    const node = nodes.get(key(entry))!
    const owner = entry.under ? nodes.get(`${entry.scope ?? 'org'}:${entry.under}`) : undefined
    if (owner) {
      node.path = routePath(entry.path.slice(entry.under!.length + 1))
      owner.children = [...owner.children ?? [], node]
      continue
    }
    const parents = entry.under ? [] : DASHBOARD_SCREENS.filter(other => (other.scope ?? 'org') === (entry.scope ?? 'org') && entry.path.startsWith(`${other.path}/`)).sort((a, b) => b.path.length - a.path.length)
    const parent = parents[0]
    if (parent) {
      node.path = routePath(entry.path.slice(parent.path.length + 1))
      const at = nodes.get(key(parent))!
      at.children = [...at.children ?? [], node]
      continue
    }
    const segments = entry.path.split('/')
    const lengths = entry.under ? [entry.under.split('/').length] : Array.from({ length: segments.length - 1 }, (_, at) => segments.length - 1 - at)
    let used = 0
    let file: PageNode | undefined
    for (const length of lengths) {
      file = nodeAt(pages, `${root(entry)}/${routePath(segments.slice(0, length).join('/'))}`)
      if (file) { used = length; break }
    }
    if (!file) {
      node.path = `${root(entry)}/${routePath(entry.path)}`
      pages.push(node)
      continue
    }
    node.path = routePath(segments.slice(used).join('/'))
    file.children = [...file.children ?? [], node]
  }
  for (const entry of DASHBOARD_SCREENS) {
    if (!entry.blank) continue
    const node = nodes.get(key(entry))!
    node.children = [{ path: '', name: node.name, file: blank, meta: { layout: 'dashboard' } }, ...node.children ?? []]
    delete node.name
  }
  for (const entry of BLANK_PAGES) {
    const file = nodeAt(pages, `${entry.scope === 'account' ? ACCOUNT : ORG}/${routePath(entry.path)}`)
    if (!file?.name) throw new Error(`The dashboard page ${entry.path} could not be found to give it a blank default child`)
    file.children = [{ path: '', name: file.name, file: blank, meta: { layout: 'dashboard' } }, ...file.children ?? []]
    delete file.name
  }
}
