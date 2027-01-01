import { INSIGHTS_QUERY_KEYS } from './insights-pages'
import { accountActivityPath } from './account-activity'
import { DASHBOARD_SCREENS, PRODUCT_SCREENS, type DashboardScreen } from './dashboard-screens'
import type { DashboardPaneKind } from './dashboard-presentation'
import { BUSINESS_CALENDAR_QUERY, businessCalendarLink } from './business-calendar'
import { calendarSettingsLink } from './calendar-settings'
import {
  agreementScreenEndpoint, bookingScreenEndpoint, catalogFilterLink, catalogMenuLink, contentScreenEndpoint, listingScreenEndpoint,
  locationsScreenEndpoint, productCreateEndpoint, purchaseScreenEndpoint, stayHomeSetupEndpoint, websiteScreenEndpoint,
} from './catalog-routes'
import {
  inboxFilterQuery, inboxScreenFilters, inboxScreenLink, messagingSettingsLink, quickRepliesLink, quickReplyFormReference, scheduledMessagesLink,
  conversationListEndpoint,
} from './inbox-screen'

/** How often an open Today reads itself again. */

/** The screen kind the Expo renderer draws and the document it reads, for one dashboard URL. */
export interface DashboardRoute {
  screen: 'today' | 'layout' | 'catalog' | 'business_calendar' | 'insights' | 'agreement_sign' | 'agreement_prepare'
  documentPath: string
  /** The workspace tab the screen belongs to, by the `id` of the section the server's workspace description names; none when it lights no tab. */
  tab?: string
  /** The business the URL names, or null for the signed-in person's own account. */
  org: string | null
}

export interface RouteContext {
  params: Readonly<Record<string, string | undefined>>
  query: Readonly<Record<string, string | undefined>>
  path: string
  fullPath: string
  /** The business's id, which the product editor's endpoints are addressed by; the slug names the business everywhere else. Null while the page's
   * batch is planned from the URL alone, before the business is read. */
  /** The path of the whole URL this screen is a level of. */
  open?: string
  /** The list each open conversation or panel was opened from, by its path. */
  lists?: ReadonlyMap<string, string>
}

const named = (template: string, params: RouteContext['params']) => template.replace(/:(\w+)/g, (_, name: string) => String(params[name]))

/** The query a table screen's `take` and `with` build, and the document path they make for this route. */
export function screenEndpoint(screen: DashboardScreen, org: string | null, context: RouteContext): string | undefined {
  const taken = Object.fromEntries((screen.take ?? []).flatMap((key): Array<[string, string]> => {
    if (key === '?*') return Object.entries(context.query).flatMap(([name, value]): Array<[string, string]> => value === undefined ? [] : [[name, value]])
    if (key.startsWith('?')) return context.query[key.slice(1)] === undefined ? [] : [[key.slice(1), context.query[key.slice(1)]!]]
    const [name, param = name] = key.split('=') as [string, string?]
    if (param === '@org') return org === null ? [] : [[name, org]]
    if (param === '@path') return [[name, context.path]]
    if (param === '@fullpath') return [[name, context.fullPath]]
    return context.params[param] === undefined ? [] : [[name, String(context.params[param])]]
  }))
  const query = new URLSearchParams({ ...screen.with, ...taken })
  if (screen.endpoint) return query.size ? `${screen.endpoint}?${query}` : screen.endpoint
  // An account screen reads its own path, not the open child's: a parent pane is mounted beside it.
  if (screen.scope === 'account' && !screen.view) {
    const own = context.path
    const calendarReturn = context.query.calendar_return
    return '/api/account/screen?' + new URLSearchParams({ path: own, ...calendarReturn && own.startsWith('/dashboard/account/profile/calendar/') ? { calendar_return: calendarReturn } : {} })
  }
  if (!screen.view) return undefined
  return '/api/dashboard/catalog?' + new URLSearchParams({
    org: org!, document: 'true', view: screen.view, ...screen.leaf ? { leaf: named(screen.leaf, context.params) } : {},
    ...screen.screen ? { screen: named(screen.screen, context.params) } : {}, ...Object.fromEntries(query),
  })
}

/** `root` is the path's first segment, when it is a fixed one: only the paths under the address's own root are compiled and tried. */
interface Matcher<T> { root?: string; pattern: () => RegExp; names: string[]; statics: number; entry: T }
function matcher<T>(path: string, entry: T): Matcher<T> {
  const segments = path.split('/')
  const params = segments.filter(segment => segment.startsWith(':'))
  let pattern: RegExp | undefined
  return {
    ...segments[0]!.startsWith(':') ? {} : { root: segments[0] }, names: params.map(name => name.replace(/^:|\?$/g, '')), statics: segments.length - params.length, entry,
    pattern: () => pattern ??= new RegExp(`^${segments.map(segment => !segment.startsWith(':') ? '/' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : segment.endsWith('?') ? '(?:/([^/]+))?' : '/([^/]+)').join('')}/?$`),
  }
}
function match<T>(matchers: readonly Matcher<T>[], path: string): { entry: T; params: Record<string, string | undefined> } | undefined {
  const root = path.split('/')[1]
  let best: { entry: T; params: Record<string, string | undefined>; statics: number } | undefined
  for (const candidate of matchers) {
    if ((candidate.root !== undefined && candidate.root !== root) || (best && best.statics >= candidate.statics)) continue
    const found = candidate.pattern().exec(path)
    if (!found) continue
    best = { entry: candidate.entry, params: Object.fromEntries(candidate.names.map((name, at) => [name, found[at + 1] === undefined ? undefined : decodeURIComponent(found[at + 1]!)])), statics: candidate.statics }
  }
  return best && { entry: best.entry, params: best.params }
}

/** What a level of the pane chain is to the shell: how it is drawn and where Back leads. The chrome itself comes from the document the level reads. */
export interface LevelFlags {
  /** A stable name for the pane: the screen's id with its params filled. */
  id: string
  /** An index lists what opens beside it; any other level is a leaf, a sheet below the pane width. `when-open` is an index only while a deeper level is open. */
  index: boolean | 'when-open'
  /** The width the level's content keeps on a wide screen; `frame` takes the whole frame and fills it, as a photo grid. */
  column?: 'reading' | 'record' | 'leaf' | 'frame'
  /** The level takes the whole frame: the level above it steps aside. */
  frame?: true
  /** The level is a panel of fixed width beside the screen that opened it, which keeps its place and what is chosen in it: the selected nights beside
   * the calendar grid, as Airbnb's. Below the pane width it is a sheet over that screen. */
  aside?: true
  /** The level is a sheet at every width over the screen it was opened from, which keeps its place under it. */
  sheet?: true
  /** The query the level's own address carries: a screen it opens returns with these keys alone, and leaving the level leaves them behind. */
  query?: readonly string[]
  /** The level is the third pane beside its conversation and list, where the screen is wide enough for three. */
  thirdPane?: true
  /** A conversation entry shows its thread alone below the pane width. */
  beside?: true
  /** The kind of screen the level is, which sets its share of a pair (`dashboardPaneSplit`); a pair is halved otherwise. */
  pane?: DashboardPaneKind
  /** A guided setup: its header row holds Save & exit alone, from its first frame. */
  guided?: true
  /** A flow with no tabs: one that creates the organization the tabs would belong to. */
  tabs?: false
  /** The level opens its document's default child on arrival only, not again once the reader has been in one. */
  autoOpenOnce?: true
  /** The level has a preview of what it edits, drawn over it, and over any leaf open beside it, while the URL's `editMode` is `preview`. */
  preview?: true
  /** The screen's name, as the workspace description's `screen_names` key it: what its pane says could not be loaded. */
  name?: string
  /** A provider's checkout returns here with its outcome in the query. */
  checkoutReturn?: true
  /** The destination root's exit: `menu`, or a path under the scope. */
  back?: string
  tab?: string
}

/** `under` may depend on the URL's query: the parent a screen was opened from. */
type SpecialFlags = (LevelFlags | Omit<LevelFlags, 'id'>) & { under?: string | ((query: RouteContext['query']) => string | undefined) }
type Entry = { screen: DashboardScreen; special?: undefined } | { special: Special; flags: SpecialFlags; screen?: undefined }
const tables = {
  account: DASHBOARD_SCREENS.filter(screen => screen.scope === 'account').map(screen => matcher<Entry>(screen.path, { screen })),
  products: PRODUCT_SCREENS.map(screen => matcher(screen.path, screen)),
}

type Special = (context: RouteContext, slug: string) => Omit<DashboardRoute, 'tab'> | undefined
const catalog = (documentPath: string, org: string): DashboardRoute => ({ screen: 'catalog', documentPath, org })
const layout = (documentPath: string, org: string): DashboardRoute => ({ screen: 'layout', documentPath, org })
/** The mailboxes a conversation opens under, each with its own list beside it. */
const CONVERSATION_ROOTS = [['messages', undefined], ['messages/past', 'past'], ['messages/blocked', 'blocked']] as const
/** The level a business's conversation is, under whichever mailbox it was opened from. */
export const CONVERSATION_LEVEL_ID = 'organization-messages-thread'
/** The most panes one address draws side by side: a list, its record and what the record opens. */
export const DASHBOARD_PANES_LIMIT = 3
export const ACCOUNT_CONVERSATION_LEVEL_ID = 'account-message'


/** The query of a selection of nights: the homes, its dates (one range, or several as `ranges`) and weekdays, and how a price changes. */
export const NIGHTS_SELECTION = ['product_ids', 'from', 'to', 'ranges', 'weekdays', 'mode'] as const

/** The panes of the routes whose documents come from a shared link builder rather than the screen table. */
const SPECIAL_FLAGS: Readonly<Record<string, SpecialFlags>> = {
  '': { id: 'today', index: false, tab: 'today' },
  messages: { id: 'organization-messages', index: true, tab: 'messages' },
  // Messaging settings is a panel over the inbox, closed by its ✕, as Airbnb's, until what it opens takes the frame.
  'messages/settings': { id: 'messaging-settings', index: 'when-open', aside: true },
  // The lists it opens and the mailboxes under Messages are pages of their own; a static segment beats `:conversation_id`.
  'messages/settings/quick-replies': { id: 'quick-replies', index: true, frame: true },
  'messages/settings/quick-replies/:template_id': { id: 'quick-reply', index: true, frame: true },
  'messages/settings/suggested-replies': { id: 'suggested-replies', index: false, aside: true, under: 'messages' },
  'messages/past': { id: 'messages-past', index: true, frame: true },
  'messages/blocked': { id: 'messages-blocked', index: true, frame: true },
  'messages/scheduled': { id: 'scheduled-guest-messages', index: false, aside: true, query: ['conversation_id', 'offset', 'from_settings'] },
  // A conversation and what it opens are the same screens under each mailbox it is opened from.
  ...Object.fromEntries(CONVERSATION_ROOTS.flatMap(([root]) => [
    [`${root}/:conversation_id/quick-replies`, { id: 'conversation-quick-replies', index: false, aside: true }],
    [`${root}/:conversation_id/quick-replies/manage`, { id: 'conversation-quick-replies-manage', index: true, frame: true }],
    [`${root}/:conversation_id/quick-replies/manage/:template_id`, { id: 'conversation-quick-reply', index: true, frame: true }],
    [`${root}/:conversation_id/scheduled`, { id: 'conversation-outbox', index: false, aside: true, query: ['offset'] }],
    [`${root}/:conversation_id`, { id: CONVERSATION_LEVEL_ID, index: true, tab: 'messages' }],
  ] satisfies Array<[string, SpecialFlags]>)),
  calendar: { id: 'org-calendar', index: true, tab: 'calendar', query: BUSINESS_CALENDAR_QUERY },
  'calendar/:day': { id: 'calendar-day', index: true, column: 'leaf' },
  'calendar/nights': { id: 'stay-nights', index: false, aside: true, query: NIGHTS_SELECTION },
  // A setting of the selection takes its summary's place, in the panel beside the grid.
  'calendar/nights/:concern': { id: 'stay-night-setting', index: false, aside: true, query: NIGHTS_SELECTION, under: 'calendar' },
  'calendar/dates': { id: 'place-dates', index: false, frame: true },
  'calendar/sessions/:product_session_id': { id: 'calendar-session', index: false },
  'calendar/settings': { id: 'calendar-settings', index: true, frame: true },
  // A home's settings open beside its calendar, or, from All Homes, under Settings' list of homes.
  'calendar/settings/stay': { id: 'calendar-stay-settings', index: true, frame: true, under: query => query.view === 'homes' ? undefined : 'calendar' },
  'calendar/settings/stay/:field': { id: 'calendar-stay-setting', index: false },
  'calendar/settings/stay/early-bird': { id: 'calendar-early-bird', index: true },
  'calendar/settings/stay/last-minute': { id: 'calendar-last-minute', index: true },
  'calendar/settings/stay/trip-length': { id: 'calendar-trip-length', index: true },
  'calendar/settings/stay/:field/:rule': { id: 'calendar-discount-rule', index: false },
  'calendar/settings/stay/fees': { id: 'calendar-stay-fees', index: true },
  'calendar/settings/stay/fees/:fee': { id: 'calendar-stay-fee', index: false },
  'calendar/settings/seasonal-rules': { id: 'seasonal-rules', index: true },
  'calendar/settings/seasonal-rules/:seasonal_rule_id': { id: 'seasonal-rule', index: false },
  'calendar/settings/availability': { id: 'calendar-availability', index: true },
  'calendar/settings/availability/google-calendar': { id: 'google-calendar', index: false },
  'calendar/settings/availability/hours': { id: 'calendar-settings-hours', index: true },
  'calendar/settings/availability/hours/:concern': { id: 'calendar-location-hours', index: false },
  products: { id: 'catalog', index: true, tab: 'catalog', column: 'frame' },
  'products/menu': { id: 'catalog-menu', index: true },
  'products/menu/:collection_id': { index: true },
  'products/menu/:collection_id/:field': { index: false },
  website: { id: 'organization-website', index: true, tab: 'menu', back: 'menu' },
  'website/inquiry-form': { id: 'form-questions', index: true },
  'website/inquiry-form/new': { id: 'form-question-new', index: false },
  'website/inquiry-form/copy': { id: 'form-questions-copy', index: false },
  'website/inquiry-form/:question_id': { id: 'form-question', index: false },
}

/** A mailbox's list: beside what a list opened, that list; beside a conversation opened by its address, the one that holds it. */
function conversationList(context: RouteContext, slug: string, mailbox?: 'past'): DashboardRoute {
  const filters = inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>), mailbox)
  const segment = context.open?.startsWith(context.path + '/') ? context.open.slice(context.path.length + 1).split('/')[0]! : ''
  const opened = segment ? match(organization, `/messages/${mailbox ? mailbox + '/' : ''}${segment}`) : undefined
  const conversation = opened?.entry.special && 'id' in opened.entry.flags && opened.entry.flags.id === CONVERSATION_LEVEL_ID ? opened.params.conversation_id : undefined
  return layout(context.lists?.get(`${context.path}/${segment}`)
    ?? (conversation ? conversationListEndpoint(slug, conversation, filters) : inboxScreenLink(slug, filters).document.endpoint), slug)
}

/** The business routes whose documents come from a shared link builder rather than the screen table. */
const SPECIAL = ([
  ['', (context, slug) => {
    // Preserve repeated values so Today can reject invalid range and category selections.
    const address = new URLSearchParams(context.fullPath.slice(context.path.length))
    const query = new URLSearchParams({ document: 'true' })
    if (!address.has('range')) query.set('range', 'today')
    for (const range of address.getAll('range')) query.append('range', range)
    query.set('org', slug)
    for (const key of ['category', 'assignee', 'q', 'search']) {
      for (const value of address.getAll(key)) query.append(key, value)
    }
    return { screen: 'today', org: slug, documentPath: '/api/dashboard/today?' + query }
  }],
  ['messages', (context, slug) => conversationList(context, slug)],
  ['messages/settings', (context, slug) => layout(messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>))).document.endpoint, slug)],
  ['messages/settings/suggested-replies', (context, slug) => layout(messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>)), 'suggested-replies').document.endpoint, slug)],
  ['messages/settings/quick-replies', (context, slug) => layout(quickRepliesLink(slug, { offset: Number(context.query.offset ?? 0), inbox: inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>)) }).document.endpoint, slug)],
  ['messages/settings/quick-replies/:template_id', (context, slug) => catalog(quickReplyFormReference(slug, context.params.template_id!, { fromSettings: inboxFilterQuery(slug, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>))) }).endpoint, slug)],
  ['messages/past', (context, slug) => conversationList(context, slug, 'past')],
  ['messages/blocked', (context, slug) => layout(inboxScreenLink(slug, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>), 'blocked')).document.endpoint, slug)],
  ...CONVERSATION_ROOTS.flatMap(([root, mailbox]) => {
    const under = (context: RouteContext) => ({ conversationId: context.params.conversation_id!, ...mailbox && { mailbox } })
    return [
      [`${root}/:conversation_id/quick-replies`, (context, slug) => layout(quickRepliesLink(slug, { ...under(context), offset: Number(context.query.offset ?? 0) }).document.endpoint, slug)],
      [`${root}/:conversation_id/quick-replies/manage`, (context, slug) => layout(quickRepliesLink(slug, { ...under(context), manage: true, offset: Number(context.query.offset ?? 0) }).document.endpoint, slug)],
      [`${root}/:conversation_id/quick-replies/manage/:template_id`, (context, slug) => catalog(quickReplyFormReference(slug, context.params.template_id!, { under: under(context) }).endpoint, slug)],
      [`${root}/:conversation_id/scheduled`, (context, slug) => layout(scheduledMessagesLink(slug, new URLSearchParams({ ...context.query as Record<string, string>, conversation_id: context.params.conversation_id! })).document.endpoint, slug)],
      [`${root}/:conversation_id`, (context, slug) => catalog(`/api/messages/${encodeURIComponent(context.params.conversation_id!)}/screen?` + new URLSearchParams({ org: slug, ...mailbox && { mailbox }, ...context.query.intent ? { intent: context.query.intent } : {}, ...context.query.message_id ? { message_id: context.query.message_id } : {} }), slug)],
    ] satisfies Array<[string, Special]>
  }),
  ['messages/scheduled', (context, slug) => layout(scheduledMessagesLink(slug, new URLSearchParams(context.query as Record<string, string>)).document.endpoint, slug)],
  // A calendar with a day open beside it is that day's month, with the day as its date.
  ['calendar', (context, slug) => {
    const day = /\/calendar\/((\d{4}-\d{2})-\d{2})$/.exec(context.open ?? '')
    const query = context.open?.startsWith(`${context.path}/nights`) ? besideNights(context.query) : context.query
    return { ...catalog(businessCalendarLink(slug, { ...query, ...day && { month: day[2], date: day[1] } }).document.endpoint + '&pagination=grid', slug), screen: 'business_calendar' }
  }],
  // A day is a date; `calendar/sessions` is the prefix of a session's form, not a day.
  ['calendar/:day', (context, slug) => /^\d{4}-\d{2}-\d{2}$/.test(context.params.day!) ? catalog(businessCalendarLink(slug, context.query, context.params.day).document.endpoint, slug) : undefined],
  ['calendar/nights', (context, slug) => catalog(stayNightsEndpoint(slug, context.query), slug)],
  // A setting of the selected nights: its price, minimum, the rest of its settings and those it opens.
  ['calendar/nights/:concern', (context, slug) => catalog(stayNightsEndpoint(slug, { ...context.query, concern: context.params.concern }), slug)],
  ['calendar/dates', (context, slug) => catalog('/api/dashboard/places/dates?' + new URLSearchParams({ org: slug, ...Object.fromEntries(['places', 'from', 'to', 'weekdays'].flatMap(key => context.query[key] ? [[key, context.query[key]!]] : [])) }), slug)],
  ['calendar/sessions/:product_session_id', (context, slug) => catalog('/api/dashboard/sessions/form?' + new URLSearchParams({
    org: slug, ...context.params.product_session_id === 'new' ? {} : { session_id: context.params.product_session_id! },
    ...Object.fromEntries(['product_id', 'location_id', 'date', 'month', 'view'].flatMap(key => context.query[key] ? [[key, context.query[key]!]] : [])),
  }), slug)],
  ['calendar/settings', (context, slug) => catalog(calendarSettingsLink(slug, context.query).document.endpoint, slug)],
  ['calendar/settings/stay', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay').document.endpoint, slug)],
  ['calendar/settings/stay/:field', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/' + encodeURIComponent(context.params.field!)).document.endpoint, slug)],
  ['calendar/settings/stay/early-bird', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/early-bird').document.endpoint, slug)],
  ['calendar/settings/stay/last-minute', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/last-minute').document.endpoint, slug)],
  ['calendar/settings/stay/trip-length', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/trip-length').document.endpoint, slug)],
  ['calendar/settings/stay/:field/:rule', (context, slug) => catalog(calendarSettingsLink(slug, context.query, `/stay/${encodeURIComponent(context.params.field!)}/${encodeURIComponent(context.params.rule!)}`).document.endpoint, slug)],
  ['calendar/settings/stay/fees', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/fees').document.endpoint, slug)],
  ['calendar/settings/stay/fees/:fee', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/stay/fees/' + encodeURIComponent(context.params.fee!)).document.endpoint, slug)],
  ['calendar/settings/seasonal-rules', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/seasonal-rules').document.endpoint, slug)],
  ['calendar/settings/seasonal-rules/:seasonal_rule_id', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/seasonal-rules/' + encodeURIComponent(context.params.seasonal_rule_id!)).document.endpoint, slug)],
  ['calendar/settings/availability', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability').document.endpoint, slug)],
  ['calendar/settings/availability/google-calendar', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability/google-calendar').document.endpoint, slug)],
  ['calendar/settings/availability/hours', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability/hours').document.endpoint, slug)],
  ['calendar/settings/availability/hours/:concern', (context, slug) => catalog(calendarSettingsLink(slug, context.query, `/availability/hours/${context.params.concern}`).document.endpoint, slug)],
  // Below the menu, `kind` marks a dish section (catalogMenuLink), not the catalog's filter.
  ['products', (context, slug) => {
    const menuOpen = context.open === context.path + '/menu' || context.open?.startsWith(context.path + '/menu/')
    const kind = menuOpen ? undefined : context.query.kind === 'dish' ? 'menu' : context.query.kind
    return catalog(catalogFilterLink(slug, kind, menuOpen ? undefined : locationScope(context)).document.endpoint + '&pagination=grid', slug)
  }],
  ['products/menu', (context, slug) => catalog(catalogMenuLink(slug, context.query.location_id).document.endpoint, slug)],
  ['products/menu/:collection_id', (context, slug) => catalog(catalogMenuLink(slug, context.query.location_id, context.params.collection_id, undefined, context.query.kind === 'dish' ? 'section' : 'collection').document.endpoint, slug)],
  ['products/menu/:collection_id/:field', (context, slug) => catalog(catalogMenuLink(slug, context.query.location_id, context.params.collection_id, context.params.field, context.query.kind === 'dish' ? 'section' : 'collection').document.endpoint, slug)],
  ['website', (_, slug) => catalog(websiteScreenEndpoint(slug, 'index'), slug)],
  ['website/inquiry-form', (_, slug) => catalog(contentScreenEndpoint(slug, 'questions', { owner: 'inquiry' }), slug)],
  ['website/inquiry-form/new', (_, slug) => catalog(contentScreenEndpoint(slug, 'question', { owner: 'inquiry', question_id: 'new' }), slug)],
  ['website/inquiry-form/copy', (_, slug) => catalog(contentScreenEndpoint(slug, 'questions-copy', { owner: 'inquiry' }), slug)],
  ['website/inquiry-form/:question_id', (context, slug) => catalog(contentScreenEndpoint(slug, 'question', { owner: 'inquiry', question_id: context.params.question_id }), slug), ],
] satisfies Array<[string, Special]>).map(([path, special]) => matcher<Entry>(path, { special, flags: SPECIAL_FLAGS[path]! }))


/** The selected nights' document: the homes, dates and weekdays chosen, the setting open, if one is, and the calendar beside it, whose own query the
 * address keeps so the grid stays as it was. */
function stayNightsEndpoint(slug: string, query: Record<string, string | undefined>) {
  return '/api/dashboard/stay-homes/nights?' + new URLSearchParams({ org: slug, calendar: businessCalendarLink(slug, besideNights(query)).to,
    ...Object.fromEntries(['product_ids', 'from', 'to', 'ranges', 'weekdays', 'concern', 'mode'].flatMap(key => query[key] ? [[key, query[key]!]] : [])) })
}

/** The booking window on a selected-nights address belongs to the selection. */
const besideNights = ({ from: _from, to: _to, ranges: _ranges, ...query }: Record<string, string | undefined>) => query

const organization = [...DASHBOARD_SCREENS.filter(screen => screen.scope !== 'account').map(screen => matcher<Entry>(screen.path, { screen })), ...SPECIAL]

/** Whether a screen under a product's editor is one of its field documents: an offering's own field, or a home's listing leaf of that name. */
export const productFieldScreen = (screen: string) => match(tables.products, '/' + screen)?.entry.field === true

/** `under` names the level a screen opens beside, or with null none. `over` names an explicit dismiss address and, for a fixed sheet or
 * when `fromParent` is set, supplies the ancestor panes. */
interface Resolved { route: DashboardRoute; flags: LevelFlags; under?: string | null; over?: string; fromParent?: true }

/** A product's own screens: a new product's forms, the product's index document, and the editor screens under it. */
// No location is the whole organization; online is a booking scope, never a location id.
const locationScope = (context: RouteContext) => !context.query.location_id || context.query.location_id === 'online' ? null : context.query.location_id

function product(context: RouteContext, slug: string, productId: string, rest: string): Resolved | undefined {
  const id = 'product'
  if (productId === 'new' && !rest) {
    const kind = context.query.kind
    const guided = kind === 'stay' && context.query.setup === 'guided'
    const documentPath = guided ? stayHomeSetupEndpoint(slug) + (context.query.return_to ? `&${new URLSearchParams({ return_to: context.query.return_to })}` : '') : productCreateEndpoint(slug, { kind, location_id: context.query.location_id, collection_id: context.query.collection_id })
    return { route: catalog(documentPath, slug), flags: { id, index: true, frame: true, ...guided && { guided } } }
  }
  // A location's one address editor, opened from the offering being created or from a listing's Location, and returning there.
  const address = /^(\/location)?\/address\/([^/]+)$/.exec(rest)
  if (address && (productId === 'new') === !address[1]) {
    const { kind, location_id, collection_id } = context.query
    const scope = productId === 'new' ? { ...(kind && { kind }), ...(location_id && { location_id }), ...(collection_id && { collection_id }), from_new: 'true' } : { product_id: productId }
    return { route: catalog(locationsScreenEndpoint(slug, 'address', { ...scope, location_slug: decodeURIComponent(address[2]!) }), slug),
      flags: { id: productId === 'new' ? 'new-product-location-address' : 'product-location-address', index: false }, under: `products/${productId}${address[1] ?? ''}` }
  }
  if (productId === 'new') return undefined
  // The product's editor is addressed by the business's slug, so the page's batch carries it.
  if (!rest) return { route: catalog(listingScreenEndpoint(slug, productId, context.query.guide === 'arrival' ? context.query.editMode === 'preview' ? 'arrival-preview' : 'arrival' : 'index', locationScope(context)), slug), flags: { id, index: true, frame: true, preview: true, pane: 'editor' } }
  // An offering's booking holds questions of the same shape as the website's inquiry form, edited by the same screens.
  const questions = /^\/questions(?:\/([^/]+))?$/.exec(rest)
  if (questions) {
    const owner = { owner: 'booking', product_id: productId }
    const leaf = questions[1] && decodeURIComponent(questions[1])
    if (!leaf) return { route: catalog(contentScreenEndpoint(slug, 'questions', owner), slug), flags: { id: 'form-questions', index: true } }
    if (leaf === 'copy') return { route: catalog(contentScreenEndpoint(slug, 'questions-copy', owner), slug), flags: { id: 'form-questions-copy', index: false } }
    return { route: catalog(contentScreenEndpoint(slug, 'question', { ...owner, question_id: leaf }), slug), flags: { id: leaf === 'new' ? 'form-question-new' : 'form-question', index: false } }
  }
  const found = match(tables.products, rest)
  if (!found) return undefined
  const screen = found.entry
  const params = { ...context.params, ...found.params }
  const document = named(screen.screen ?? screen.path, params).replace(/\/\?(\w+)/g, (_, name: string) => context.query[name] ? `/${context.query[name]}` : '')
  const opener = screen.openedFrom && openedFrom(slug, context.query.from)
  const prefix = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const openerScreen = opener?.startsWith(prefix + '/') && match(tables.products, opener.split('?')[0]!.slice(prefix.length))
  const from = openerScreen && screen.openedFrom?.indexes.includes(openerScreen.entry.id) ? opener : undefined
  const over = screen.openedFrom?.parent && from
  const flags = { id: named(screen.id, params), index: screen.index ?? false, ...screen.column && { column: screen.column }, ...screen.column === 'frame' && { frame: true as const },
    ...over && { query: ['from'] } }
  // A field document is drawn at the place the editor is scoped to.
  return { route: catalog(listingScreenEndpoint(slug, productId, document, screen.field ? locationScope(context) : null, from?.split('/').slice(3).join('/')), slug), flags,
    ...screen.under !== undefined && { under: `products/${productId}/${screen.under}` }, ...over && { over, fromParent: true as const } }
}

/** The address `?from=` names under the business's dashboard, with its query, where it is one of its screens. A sheet stands over one screen: what that screen was itself opened from is left behind. */
export function openedFrom(slug: string, from: string | undefined): string | undefined {
  if (!from) return undefined
  const root = `/dashboard/${encodeURIComponent(slug)}`
  const target = new URL(from === 'today' ? root : `${root}/${from}`, 'https://dashboard.local')
  if (target.searchParams.has('from')) target.searchParams.delete('from')
  const { pathname, search } = target
  return (pathname === root || pathname.startsWith(`${root}/`)) && resolveDashboardLevels(pathname + search).length ? pathname + search : undefined
}

/** One routed table screen of the business or the account: the document its entry names, or a component the renderer draws. */
function table(entry: DashboardScreen, context: RouteContext, slug: string | null, params: Record<string, string | undefined>): Resolved | undefined {
  const route = tableRoute(entry, context, slug, params)
  if (!route) return undefined
  const { tab, back, dashboardFrame, thirdPane, tabs, guided } = entry.meta ?? {}
  const opener = entry.sheet && slug !== null ? openedFrom(slug, context.query.from) : undefined
  // Guest forms, task details and posts opened from Today return there while keeping their parent pane; beside a new post that pane is the
  // list of posts, whose Back is the one the reader has.
  const over = slug !== null && (entry.component === 'booking' && entry.leaf === 'guest' || entry.view === 'tasks' && entry.leaf === 'task' || entry.view === 'content' && (entry.leaf === 'post' || entry.leaf === 'posts'))
    ? workspaceTodayBack(slug, context.query.back) ?? opener : opener
  // Profile & availability opened from a workspace's calendar settings returns there (its document's `back_to`), so Account settings is not beside it.
  const calendarOpened = slug === null && entry.under === 'profile' && context.query.calendar_return !== undefined && context.path.startsWith('/dashboard/account/profile/calendar/')
  const under = calendarOpened ? null : entry.under
  return { route: tab ? { ...route, tab } : route, flags: { id: named(entry.id, params), index: entry.index ?? false, ...entry.preview && { preview: true as const }, ...entry.aside && { aside: true as const }, ...entry.column && { column: entry.column }, ...dashboardFrame && { frame: true as const }, ...tabs === false && { tabs: false as const }, ...guided && { guided }, ...thirdPane && { thirdPane: true as const }, ...entry.name && { name: entry.name }, ...entry.checkoutReturn && { checkoutReturn: true as const }, ...entry.query && { query: entry.query }, ...(opener !== undefined || entry.sheet === 'always') && { sheet: true as const }, ...back !== undefined && { back } }, ...under !== undefined && { under }, ...over !== undefined && { over } }
}

function tableRoute(entry: DashboardScreen, context: RouteContext, slug: string | null, params: Record<string, string | undefined>): DashboardRoute | undefined {
  if (entry.validate && entry.validate.values.includes(String(params[entry.validate.param])) === Boolean(entry.validate.not)) return undefined
  const here = { ...context, params }
  if (entry.component === 'insights') {
    const query = new URLSearchParams({ org: slug! })
    const page = params.section && params.page ? `${params.section}/${params.page}` : 'overview'
    const keys = page === 'overview' ? ['days'] : INSIGHTS_QUERY_KEYS
    for (const name of keys) if (context.query[name]) query.set(name, context.query[name]!)
    return { screen: 'insights', org: slug, documentPath: `/api/dashboard/insights/${page}?${query}` }
  }
  if (entry.component === 'agreement-sign') return { screen: 'agreement_sign', org: slug, documentPath: '/api/account/screen?' + new URLSearchParams({ path: context.path }) }
  if (entry.component === 'booking' || entry.component === 'agreement') {
    const leaf = named(entry.leaf!, params)
    const bookingId = params.record_id!
    const query = new URLSearchParams(context.query as Record<string, string>)
    // The conversation owns its return to Today. Its reservation uses the same document as Show reservation.
    if (entry.meta?.thirdPane) query.delete('back')
    // Every screen of a reservation returns to the reservation it was opened from: the booking's own page, the Calendar's or the conversation's pane.
    const depth = entry.path.split('/').length - entry.path.split('/').indexOf(':record_id') - 1
    const reservation = context.path.split('/').slice(0, -depth).join('/')
    const fromToday = params.conversation_id ? undefined : workspaceTodayBack(slug!, query.get('back'))
    const back = fromToday ?? screenAddress(reservation, query, [...entry.query ?? [], 'back'])
    if (entry.component === 'agreement') {
      return { screen: leaf === 'prepare' ? 'agreement_prepare' : 'agreement_sign', org: slug, documentPath: agreementScreenEndpoint(slug!, bookingId, leaf as 'prepare' | 'sign', back, leaf === 'prepare' ? context.query.intent : undefined) }
    }
    // The address and its Calendar can each name a start day; the booking API still accepts `from` for the form's start.
    const { change_from, extension_from, ...scope } = context.query
    const documentPath = params.booking_type === 'payment'
      ? purchaseScreenEndpoint(slug!, bookingId, leaf, context.query.payment ? { payment: context.query.payment } : {})
      : bookingScreenEndpoint(slug!, bookingId, leaf, { ...scope,
        from: leaf === 'change' ? change_from : leaf === 'extension' ? extension_from : undefined,
        back: leaf === 'detail' ? screenAddress(context.path, query, ['pane', 'back']) : back })
    return catalog(documentPath, slug!)
  }
  const documentPath = screenEndpoint(entry, slug, here)
  if (!documentPath) return undefined
  return { screen: entry.component === 'layout' ? 'layout' : 'catalog', org: slug, documentPath }
}

/** One URL's own screen, with how it is a pane. */
function resolveScreen(url: string, open?: string, lists?: RouteContext['lists']): Resolved | undefined {
  const target = new URL(url, 'https://dashboard.local')
  const [, scope, ...segments] = target.pathname.replace(/\/+$/, '').split('/').slice(1)
  if (!scope || target.pathname.split('/')[1] !== 'dashboard') return undefined
  const rest = '/' + segments.join('/')
  const context: RouteContext = {
    params: {}, query: Object.fromEntries(target.searchParams), path: target.pathname.replace(/\/+$/, ''), fullPath: target.pathname.replace(/\/+$/, '') + target.search, open, lists,
  }
  // Website setup creates the organization and choosing one enters it, so neither has a workspace's tabs; both are account screens (shared/account-screen.ts).
  if (scope === 'onboarding' && rest === '/') return { route: { screen: 'catalog', org: null, documentPath: '/api/account/screen?' + new URLSearchParams({ path: '/dashboard/account/onboarding', draft: context.query.draft ?? 'new', ...context.query.returnTo ? { returnTo: context.query.returnTo } : {} }) }, flags: { id: 'website-onboarding', index: false, tabs: false } }
  if (scope === 'select-organization' && rest === '/') return { route: { screen: 'catalog', org: null, documentPath: '/api/account/screen?' + new URLSearchParams({ path: '/dashboard/account/choose-organization', ...context.query.plan ? { plan: context.query.plan } : {}, ...context.query.redirect ? { redirect: context.query.redirect } : {} }) }, flags: { id: 'choose-organization', index: false, column: 'leaf', tabs: false } }
  if (scope === 'account') {
    if (rest === '/') return { route: { screen: 'today', org: null, tab: 'today', documentPath: '/api/account/today?' + new URLSearchParams({ document: 'true', range: context.query.range === 'upcoming' ? 'upcoming' : 'today' }) }, flags: { id: 'account-today', index: false, tab: 'today' } }
    if (rest === '/messages') return { route: { screen: 'layout', org: null, tab: 'messages', documentPath: inboxScreenLink(null, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>))).document.endpoint }, flags: { id: 'account-messages', index: true, tab: 'messages' } }
    const thread = /^\/messages\/([^/]+)$/.exec(rest)
    if (thread) return { route: { screen: 'catalog', org: null, tab: 'messages', documentPath: `/api/messages/${encodeURIComponent(decodeURIComponent(thread[1]!))}/screen?` + new URLSearchParams({ scope: 'account', ...context.query.intent ? { intent: context.query.intent } : {} }) }, flags: { id: ACCOUNT_CONVERSATION_LEVEL_ID, index: true, tab: 'messages' } }
    const agreement = /^\/messages\/([^/]+)\/agreement$/.exec(rest)
    if (agreement) return { route: { screen: 'agreement_sign', org: null, tab: 'messages',
      documentPath: '/api/account/screen?' + new URLSearchParams({ path: `/dashboard/account${rest}` }) },
    flags: { id: 'account-agreement-sign-panel', index: false } }
    // A booked conversation's reservation is the account's own record of it, beside the conversation; its activity id is the conversation's.
    const reservation = /^\/messages\/([^/]+)\/reservation(\/agreement\/sign)?$/.exec(rest)
    if (reservation) {
      const record = accountActivityPath('booking', decodeURIComponent(reservation[1]!)) + (reservation[2] ?? '')
      return { route: { screen: reservation[2] ? 'agreement_sign' : 'catalog', org: null, tab: 'messages', documentPath: '/api/account/screen?' + new URLSearchParams({ path: record }) },
        flags: reservation[2] ? { id: 'account-agreement-sign-panel', index: false } : { id: 'account-booking-details', index: true, column: 'record', thirdPane: true } }
    }
    const found = match(tables.account, rest)
    return found?.entry.screen && table(found.entry.screen, context, null, found.params)
  }
  const slug = decodeURIComponent(scope)
  const products = /^\/products\/([^/]+)(?:(\/.*))?$/.exec(rest)
  if (products && !['menu', 'first-menu', 'first-experience'].includes(products[1]!)) return product(context, slug, decodeURIComponent(products[1]!), products[2] ?? '')
  // A static segment beats a parameter, so `calendar/nights` is not `calendar/:day` and `messages/new` is not a conversation.
  const found = match(organization, rest)
  if (!found) return undefined
  const here = { ...context, params: found.params }
  if (found.entry.special) {
    const route = found.entry.special(here, slug)
    const { collection_id: section, field } = found.params
    const { under: parent, ...flags } = found.entry.flags
    const under = typeof parent === 'function' ? parent(here.query) : parent
    const id = 'id' in flags ? flags.id : field ? field === 'name' ? 'location-product-category-name' : `menu-section-${field}` : section === 'new' ? 'menu-section-new' : 'menu-section'
    const over = id === CONVERSATION_LEVEL_ID && segments.length === 2
      ? workspaceTodayBack(slug, here.query.back) ?? workspaceTaskBack(slug, here.query.back) : undefined
    return route && { route, flags: { ...flags, id }, ...under !== undefined && { under }, ...over !== undefined && { over } }
  }
  return table(found.entry.screen, context, slug, found.params)
}

/**
 * The address of the dashboard screen at `path` reached from an address whose query is `query`: the keys that screen declares as its own (all of
 * them, for one that declares none), never the `left` keys of the level being left. Back, a closed leaf and a saved form all return through it.
 */
export function screenAddress(path: string, query: URLSearchParams, left: readonly string[] = []): string {
  const [, scope, ...segments] = path.split('?')[0]!.replace(/\/+$/, '').split('/').slice(1)
  const rest = '/' + segments.join('/')
  const found = scope === 'account' ? match(tables.account, rest) : scope ? match(organization, rest) : undefined
  const declared = found?.entry.special ? found.entry.flags.query : found?.entry.screen?.query
  const kept = new URLSearchParams([...query].filter(([key]) => !left.includes(key) && (!declared || declared.includes(key))))
  return path + (kept.size ? `?${kept}` : '')
}

/** The address of a screen below `address`: its path with `segment` added, keeping the query of `address`, with `query` set over it. */
export function childAddress(address: string, segment: string, query: Readonly<Record<string, string>> = {}): string {
  const [path, search = ''] = address.split('?') as [string, string?]
  const kept = new URLSearchParams(search)
  for (const [key, value] of Object.entries(query)) kept.set(key, value)
  return `${path}/${segment}` + (kept.size ? `?${kept}` : '')
}

/** A pane of the chain: the screen it draws, the document it reads and how it sits among the others. */
export interface DashboardLevel extends DashboardRoute, LevelFlags {
  /** The URL path of this level, without its query. */
  path: string
  /** The explicit dismiss address. A fixed sheet also uses it as its backdrop. */
  over?: string
}

/**
 * The one resolver of a dashboard URL to the chain of panes the dashboard draws, outermost first: every URL prefix that is a screen is a level, as the
 * nested route records were, and the URL itself is the last. The Expo renderer draws the levels on web and in the native apps, so a route the dashboard
 * reaches is a route the app reaches. Empty for a URL that is no dashboard screen. `lists` keeps beside a conversation the list it was opened from.
 */
export function resolveDashboardLevels(url: string, lists?: RouteContext['lists']): DashboardLevel[] {
  try { return dashboardLevels(url, lists) } catch (error) {
    if (error instanceof URIError) return []
    throw error
  }
}

function dashboardLevels(url: string, lists?: RouteContext['lists']): DashboardLevel[] {
  const target = new URL(url, 'https://dashboard.local')
  const segments = target.pathname.replace(/\/+$/, '').split('/').slice(1)
  const levels: DashboardLevel[] = []
  // The scope's own root is a level only when it is the URL: Today is beside the other tabs, not above them.
  for (let length = segments.length; length >= Math.min(3, segments.length); length--) {
    const path = '/' + segments.slice(0, length).join('/')
    const resolved = resolveScreen(path + target.search, target.pathname.replace(/\/+$/, ''), lists)
    if (!resolved) {
      if (length === segments.length) return []
      continue
    }
    const { route, flags, under, fromParent } = resolved
    const todayBack = route.org && length > 2 && length === segments.length && segments[2] !== 'messages'
      ? workspaceTodayBack(route.org, target.searchParams.get('back')) : undefined
    const over = todayBack ?? resolved.over
    // A screen whose path ends in optional params is one level at every length of it.
    if (levels[0]?.id === flags.id) continue
    const beside = length === segments.length && (flags.thirdPane || flags.id === 'organization-upgrade') && target.searchParams.get('pane') === 'beside'
    levels.unshift({ ...route, ...flags, path, ...beside && { index: true, beside: true as const, query: [...flags.query ?? [], 'pane'] }, ...over !== undefined && { over } })
    if ((flags.sheet || fromParent) && over !== undefined) { levels.unshift(...dashboardLevels(over, lists)); break }
    for (const key of flags.query ?? []) target.searchParams.delete(key)
    if (todayBack && resolved.over !== todayBack) target.searchParams.delete('back')
    // The levels between a screen and the one it names as its parent are not its panes.
    if (under === null) break
    if (under !== undefined) length = Math.min(length, 2 + under.split('/').length + 1)
  }
  if (!levels.length) return []
  const first = segments[2] ?? ''
  const tab = levels.find(level => level.tab)?.tab ?? (levels[0]!.org === null ? ({ messages: 'messages', calendar: 'calendar' } as Record<string, string>)[first] : ({ '': 'today', messages: 'messages', calendar: 'calendar', products: 'catalog' } as Record<string, string>)[first])
  return tab ? levels.map(level => ({ ...level, tab })) : levels
}

/**
 * How much is open below each level. Two levels are on screen at once unless the child takes the frame; a conversation's reservation sits beside the
 * thread and the list where the screen is wide enough for three. Anything deeper belongs to a descendant, so the level steps aside.
 */
export function paneModes(levels: readonly DashboardLevel[], wide: boolean): Array<'index' | 'pair' | 'yield'> {
  return levels.map((_, at) => {
    const below = levels.length - 1 - at
    if (below === 0) return 'index'
    if (below === 1) return levels[at + 1]!.frame ? 'yield' : 'pair'
    return below === 2 && wide && levels[at + 2]!.thirdPane ? 'pair' : 'yield'
  })
}

/** A leaf is a sheet over its index below the pane width and a pane beside it from there; the outermost level is always the screen. */
export const isLeafLevel = (levels: readonly DashboardLevel[], at: number) => at > 0 && (levels[at]!.index === false || levels[at]!.index === 'when-open' && at === levels.length - 1)

/**
 * The levels drawn on screen, by position: every level that doesn't step aside on a wide screen; below it, the deepest index, with its leaf as a
 * sheet over it. A level that is a sheet at every width leaves the levels under it as they are without it. A level stepped aside is drawn once the reader comes back to it, so first paint reads only these.
 */
export function shownLevels(levels: readonly DashboardLevel[], lg: boolean, wide = lg): { modes: Array<'index' | 'pair' | 'yield'>; inline: number[]; sheet: number } {
  const end = levels.length - 1
  if (!lg && end > 0 && levels[end]!.beside) {
    const thread = shownLevels(levels.slice(0, end), lg, wide)
    return { ...thread, modes: [...thread.modes, 'yield'] }
  }
  if (end > 0 && levels[end]!.sheet) {
    const under = shownLevels(levels.slice(0, end), lg, wide)
    return { modes: [...under.modes, 'index'], inline: under.inline, sheet: end }
  }
  const modes = paneModes(levels, wide)
  const lastLeaf = end >= 0 && isLeafLevel(levels, end)
  const base = lastLeaf ? (modes[end - 1] === 'yield' ? -1 : end - 1) : end
  return { modes, inline: lg ? levels.map((_, at) => at).filter(at => modes[at] !== 'yield') : base >= 0 ? [base] : [], sheet: !lg && lastLeaf ? end : -1 }
}

/** The levels of a dashboard URL its first paint draws at this width: the screens on show. */
export function paintedLevels(levels: readonly DashboardLevel[], wide: boolean): DashboardLevel[] {
  const { inline, sheet } = shownLevels(levels, wide)
  return levels.filter((_, at) => inline.includes(at) || at === sheet)
}

/**
 * Where `level` goes when it opens `to` beside itself on a wide screen, or nothing. A conversation's reservation is a third pane: from three panes it
 * opens with its conversation; below that, a list opens the conversation alone, so the list stays beside it, and a conversation opened from that list
 * waits for its reservation to be asked for. A conversation followed from elsewhere opens its reservation at any width.
 */
export function besideTarget(level: DashboardLevel, to: string, wide: boolean, fromList: boolean): string | undefined {
  const chain = resolveDashboardLevels(to)
  if (wide || !chain.at(-1)?.thirdPane) return to
  const thread = chain.at(-2)
  if (thread && chain.at(-3)?.path === level.path) return screenAddress(thread.path, new URL(to, 'https://dashboard.local').searchParams, ['pane'])
  return fromList ? undefined : to
}

/** Editing, searching, or opening settings takes priority over the row a screen opens beside itself. The Unread list opens none: opening a conversation reads it, which takes it off the list. */
export function dashboardAutoOpens(level: DashboardLevel, url: string) {
  const query = new URL(url, 'https://dashboard.local').searchParams
  return !(query.has('editMode') || level.screen === 'layout' && (query.has('settings') || query.has('search') || query.has('unread')))
}

/** The leaf of a dashboard URL's levels: the screen and document it draws. */
export function resolveDashboardRoute(url: string): DashboardLevel | undefined {
  return resolveDashboardLevels(url).at(-1)
}

/**
 * The screen a business's dashboard address is answered by when the address names another's: Stripe's return at the payout method. `url` is a
 * business's dashboard path with its query; the answer keeps the query.
 */
export function dashboardRedirect(url: string): string | undefined {
  const target = new URL(url, 'https://dashboard.local')
  const [, , scope, ...rest] = target.pathname.replace(/\/+$/, '').split('/')
  return rest.join('/') === 'payments' && target.searchParams.get('stripe_connect') === 'returned' ? `/dashboard/${scope}/payments/payout-method${target.search}` : undefined
}

/** A dashboard path of one workspace: `/dashboard/` and segments, none empty, `.` or `..` (written plainly or as `%2e`), and an optional query. */
export const isDashboardPath = (path: string) => /^\/dashboard\/[^?#]+(?:\?[^#]*)?$/.test(path) && path.split('?')[0]!.split('/').slice(2)
  .every(segment => !['', '.', '..'].includes(segment.replace(/%2e/gi, '.')))

/** Keep the query on a return to the same workspace's Today. */
export function workspaceTodayBack(slug: string, path: string | null | undefined) {
  const today = `/dashboard/${encodeURIComponent(slug)}`
  return path && (path === today || path.startsWith(`${today}?`)) && isDashboardPath(path) ? path : undefined
}

/** A conversation opened from a task returns to that workspace's detail, including the list filters it carries. */
function workspaceTaskBack(slug: string, path: string | undefined) {
  if (!path || !isDashboardPath(path)) return
  const root = `/dashboard/${encodeURIComponent(slug)}`
  const { pathname } = new URL(path, 'https://dashboard.local')
  if (pathname.startsWith(root + '/') && match(organization, pathname.slice(root.length))?.entry.screen?.id === 'organization-task') return path
}

/** A screen's Back to `path`, which must be in the workspace `slug`'s own dashboard: a document never sends its reader to another workspace. */
export function dashboardBackTo(slug: string, path: string) {
  const root = '/dashboard/' + encodeURIComponent(slug)
  if (!isDashboardPath(path) || path !== root && !path.startsWith(root + '/') && !path.startsWith(root + '?')) throw new Error(`Back to ${path} is not in the workspace ${slug}`)
  return path
}
