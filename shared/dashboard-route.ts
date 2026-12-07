import { DASHBOARD_SCREENS, type DashboardScreen } from '../build/dashboard-routes'
import { PRODUCT_SCREENS } from '../build/product-routes'
import { businessCalendarLink } from './business-calendar'
import { calendarSettingsLink } from './calendar-settings'
import {
  bookingScreenEndpoint, catalogFilterLink, catalogMenuLink, catalogProductDocument, contentScreenEndpoint, listingScreenEndpoint,
  productCreateEndpoint, purchaseScreenEndpoint, stayHomeSetupEndpoint, websiteScreenEndpoint,
} from './catalog-screen'
import {
  automaticMessageFormReference, automaticMessageReader, automaticMessagesLink, inboxScreenFilters, inboxScreenLink, scheduledMessagesLink,
} from './inbox-screen'

/** The screen kind the Expo renderer draws and the document it reads, for one dashboard URL. */
export interface DashboardRoute {
  screen: 'today' | 'layout' | 'catalog' | 'form' | 'insights' | 'agreement_sign' | 'preview'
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
  /** The business's id, which the product editor's endpoints are addressed by; the slug names the business everywhere else. */
  organizationId?: string
}

const named = (template: string, params: RouteContext['params']) => template.replace(/:(\w+)/g, (_, name: string) => String(params[name]))

/** The query a table screen's `take` and `with` build, and the document path they make for this route. */
export function screenEndpoint(screen: DashboardScreen, org: string | null, context: RouteContext): string | undefined {
  const taken = Object.fromEntries((screen.take ?? []).flatMap((key): Array<[string, string]> => {
    if (key === '?*') return Object.entries(context.query).flatMap(([name, value]): Array<[string, string]> => value === undefined ? [] : [[name, value]])
    if (key.startsWith('?')) return context.query[key.slice(1)] === undefined ? [] : [[key.slice(1), context.query[key.slice(1)]!]]
    const [name, param = name] = key.split('=') as [string, string?]
    if (param === '@path') return [[name, context.path]]
    if (param === '@fullpath') return [[name, context.fullPath]]
    return context.params[param] === undefined ? [] : [[name, String(context.params[param])]]
  }))
  const query = new URLSearchParams({ ...screen.with, ...taken })
  if (screen.endpoint) return query.size ? `${screen.endpoint}?${query}` : screen.endpoint
  // An account screen reads its own path, not the open child's: a parent pane is mounted beside it.
  if (screen.scope === 'account' && !screen.view) {
    const own = `/dashboard/account/${named(screen.path, context.params)}`
    const calendarReturn = context.query.calendar_return
    return '/api/account/screen?' + new URLSearchParams({ path: own, ...calendarReturn && own.startsWith('/dashboard/account/profile/calendar/') ? { calendar_return: calendarReturn } : {} })
  }
  if (!screen.view) return undefined
  return '/api/dashboard/catalog?' + new URLSearchParams({
    org: org!, document: 'true', view: screen.view, ...screen.leaf ? { leaf: named(screen.leaf, context.params) } : {},
    ...screen.screen ? { screen: named(screen.screen, context.params) } : {}, ...Object.fromEntries(query),
  })
}

interface Matcher<T> { pattern: RegExp; names: string[]; statics: number; entry: T }
function matcher<T>(path: string, entry: T): Matcher<T> {
  const names: string[] = []
  const segments = path.split('/')
  const source = segments.map(segment => {
    if (!segment.startsWith(':')) return '/' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const optional = segment.endsWith('?')
    names.push(segment.slice(1, optional ? -1 : undefined))
    return optional ? '(?:/([^/]+))?' : '/([^/]+)'
  }).join('')
  return { pattern: new RegExp(`^${source}/?$`), names, statics: segments.filter(segment => !segment.startsWith(':')).length, entry }
}
function match<T>(matchers: readonly Matcher<T>[], path: string): { entry: T; params: Record<string, string | undefined> } | undefined {
  let best: { entry: T; params: Record<string, string | undefined>; statics: number } | undefined
  for (const candidate of matchers) {
    const found = candidate.pattern.exec(path)
    if (!found || (best && best.statics >= candidate.statics)) continue
    best = { entry: candidate.entry, params: Object.fromEntries(candidate.names.map((name, at) => [name, found[at + 1] === undefined ? undefined : decodeURIComponent(found[at + 1]!)])), statics: candidate.statics }
  }
  return best && { entry: best.entry, params: best.params }
}

type Entry = { screen: DashboardScreen; special?: undefined } | { special: Special; screen?: undefined }
const tables = {
  account: DASHBOARD_SCREENS.filter(screen => screen.scope === 'account').map(screen => matcher<Entry>(screen.path, { screen })),
  products: PRODUCT_SCREENS.map(screen => matcher(screen.path, screen)),
}

type Special = (context: RouteContext, slug: string) => Omit<DashboardRoute, 'tab'> | undefined
const catalog = (documentPath: string, org: string): DashboardRoute => ({ screen: 'catalog', documentPath, org })
const layout = (documentPath: string, org: string): DashboardRoute => ({ screen: 'layout', documentPath, org })

/** The business routes whose documents come from a shared link builder rather than the screen table. */
const SPECIAL = ([
  ['', (context, slug) => ({ screen: 'today', org: slug, documentPath: '/api/dashboard/today?' + new URLSearchParams({ document: 'true', range: context.query.range === 'upcoming' ? 'upcoming' : 'today', org: slug }) })],
  ['messages', (context, slug) => layout(inboxScreenLink(slug, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>))).document.endpoint, slug)],
  ['messages/automatic', (context, slug) => layout(automaticMessagesLink(slug, context.query.product_id, Number(context.query.offset ?? 0)).document.endpoint, slug)],
  ['messages/scheduled', (context, slug) => layout(scheduledMessagesLink(slug, new URLSearchParams(context.query as Record<string, string>)).document.endpoint, slug)],
  ['messages/automatic/:template_id', (context, slug) => context.query.view === 'screen'
    ? layout(automaticMessageReader(slug, context.params.template_id!, context.query.product_id).document.endpoint, slug)
    : { screen: 'form', org: slug, documentPath: automaticMessageFormReference(slug, context.params.template_id!, context.query.product_id).endpoint }],
  ['messages/:conversation_id', (context, slug) => catalog(`/api/messages/${encodeURIComponent(context.params.conversation_id!)}/screen?` + new URLSearchParams({ org: slug, ...context.query.intent ? { intent: context.query.intent } : {} }), slug)],
  ['calendar', (context, slug) => catalog(businessCalendarLink(slug, context.query).document.endpoint, slug)],
  ['calendar/:day', (context, slug) => catalog(businessCalendarLink(slug, context.query, context.params.day).document.endpoint, slug)],
  ['calendar/nights', (context, slug) => catalog('/api/dashboard/stay-homes/nights?' + new URLSearchParams({ org: slug, ...Object.fromEntries(['product_ids', 'from', 'to', 'weekdays'].flatMap(key => context.query[key] ? [[key, context.query[key]!]] : [])) }), slug)],
  ['calendar/dates', (context, slug) => catalog('/api/dashboard/stay-homes/dates?' + new URLSearchParams({ org: slug, ...Object.fromEntries(['product_ids', 'from', 'to'].flatMap(key => context.query[key] ? [[key, context.query[key]!]] : [])) }), slug)],
  ['calendar/sessions/:product_session_id', (context, slug) => catalog('/api/dashboard/sessions/form?' + new URLSearchParams({
    org: slug, ...context.params.product_session_id === 'new' ? {} : { session_id: context.params.product_session_id! },
    ...Object.fromEntries(['product_id', 'location_id', 'date', 'month', 'view'].flatMap(key => context.query[key] ? [[key, context.query[key]!]] : [])),
  }), slug)],
  ['calendar/settings', (context, slug) => catalog(calendarSettingsLink(slug, context.query).document.endpoint, slug)],
  ['calendar/settings/availability', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability').document.endpoint, slug)],
  ['calendar/settings/availability/google-calendar', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability/google-calendar').document.endpoint, slug)],
  ['calendar/settings/availability/hours', (context, slug) => catalog(calendarSettingsLink(slug, context.query, '/availability/hours').document.endpoint, slug)],
  ['calendar/settings/availability/hours/:concern', (context, slug) => catalog(calendarSettingsLink(slug, context.query, `/availability/hours/${context.params.concern}`).document.endpoint, slug)],
  ['products', (context, slug) => catalog(catalogFilterLink(slug, context.query.kind).document.endpoint, slug)],
  ['products/menu', (context, slug) => catalog(catalogMenuLink(slug, context.query.location_id).document.endpoint, slug)],
  ['products/menu/:collection_id', (context, slug) => catalog(catalogMenuLink(slug, context.query.location_id, context.params.collection_id, undefined, context.query.kind === 'dish' ? 'section' : 'collection').document.endpoint, slug)],
  ['website', (_, slug) => catalog(websiteScreenEndpoint(slug, 'index'), slug)],
  ['website/inquiry-form', (_, slug) => catalog(contentScreenEndpoint(slug, 'questions', { owner: 'inquiry' }), slug)],
  ['website/inquiry-form/new', (_, slug) => catalog(contentScreenEndpoint(slug, 'question', { owner: 'inquiry', question_id: 'new' }), slug)],
  ['website/inquiry-form/copy', (_, slug) => catalog(contentScreenEndpoint(slug, 'questions-copy', { owner: 'inquiry' }), slug)],
  ['website/inquiry-form/:question_id', (context, slug) => catalog(contentScreenEndpoint(slug, 'question', { owner: 'inquiry', question_id: context.params.question_id }), slug), ],
  ['earnings/transactions/:payment_id', (context, slug) => catalog(purchaseScreenEndpoint(slug, context.params.payment_id!, 'detail', { back: context.path }), slug)],
] satisfies Array<[string, Special]>).map(([path, special]) => matcher<Entry>(path, { special }))

const organization = [...DASHBOARD_SCREENS.filter(screen => screen.scope !== 'account').map(screen => matcher<Entry>(screen.path, { screen })), ...SPECIAL]

const editorOrganization = (id: string | undefined) => {
  if (!id) throw new Error('The product editor is addressed by the business id, which this route was resolved without')
  return id
}

/** A product's own screens: a new product's forms, the product's index document, and the editor screens under it. */
function product(context: RouteContext, slug: string, productId: string, rest: string): DashboardRoute | undefined {
  const organizationId = context.organizationId
  if (productId === 'new' && !rest) {
    const kind = context.query.kind
    if (kind === 'stay' && context.query.setup === 'guided') return catalog(stayHomeSetupEndpoint(slug), slug)
    return catalog(productCreateEndpoint(slug, { kind, location_id: context.query.location_id, collection_id: context.query.collection_id }), slug)
  }
  if (!rest) return catalog(catalogProductDocument(editorOrganization(organizationId), productId, context.query.location_id ?? null).endpoint + (context.query.guide === 'arrival' ? '&guide=arrival' : ''), slug)
  // An offering's booking questions are read by the form-questions screens the website's inquiry form uses.
  const questions = /^\/questions(?:\/([^/]+))?$/.exec(rest)
  if (questions) {
    const owner = { owner: 'booking', product_id: productId }
    const leaf = questions[1] && decodeURIComponent(questions[1])
    if (!leaf) return catalog(contentScreenEndpoint(slug, 'questions', owner), slug)
    if (leaf === 'copy') return catalog(contentScreenEndpoint(slug, 'questions-copy', owner), slug)
    return catalog(contentScreenEndpoint(slug, 'question', { ...owner, question_id: leaf }), slug)
  }
  const found = match(tables.products, rest)
  if (!found) return undefined
  const screen = found.entry
  const params = { ...context.params, ...found.params }
  const document = named(screen.screen ?? screen.path, params).replace(/\/\?(\w+)/g, (_, name: string) => context.query[name] ? `/${context.query[name]}` : '')
  if (screen.field) return catalog(catalogProductDocument(editorOrganization(organizationId), productId, context.query.location_id ?? null, document).endpoint, slug)
  return catalog(listingScreenEndpoint(slug, productId, document), slug)
}

/** One routed table screen of the business or the account: the document its entry names, or a component the renderer draws. */
function table(entry: DashboardScreen, context: RouteContext, slug: string | null, params: Record<string, string | undefined>): DashboardRoute | undefined {
  if (entry.validate && !entry.validate.values.includes(String(params[entry.validate.param]))) return undefined
  const here = { ...context, params }
  if (entry.component === 'insights') {
    const query = new URLSearchParams({ org: slug! })
    for (const name of ['kind', 'location_id', 'currency', 'start_date', 'end_date']) if (context.query[name]) query.set(name, context.query[name]!)
    return { screen: 'insights', org: slug, documentPath: `/api/dashboard/insights/${params.section && params.page ? `${params.section}/${params.page}` : 'overview'}?${query}` }
  }
  if (entry.component === 'agreement-sign') return { screen: 'agreement_sign', org: slug, documentPath: '/api/account/screen?' + new URLSearchParams({ path: context.path }) }
  if (entry.component === 'booking') {
    const leaf = named(entry.leaf!, params)
    const bookingId = params.record_id!
    const documentPath = params.booking_type === 'payment'
      ? purchaseScreenEndpoint(slug!, bookingId, leaf, context.query.payment ? { payment: context.query.payment } : {})
      : bookingScreenEndpoint(slug!, bookingId, leaf, leaf === 'detail' ? { ...context.query, back: context.path } : { ...context.query, back: context.path.replace(/\/[^/]+$/, '') })
    return catalog(documentPath, slug!)
  }
  const documentPath = screenEndpoint(entry, slug, here)
  if (!documentPath) return undefined
  return { screen: entry.component === 'invite' ? 'form' : entry.component === 'layout' ? 'layout' : 'catalog', org: slug, documentPath }
}

/**
 * The one resolver of a dashboard URL to the screen the Expo renderer draws and the document it reads: web and the native apps share it,
 * so a route the dashboard reaches is a route the app reaches. Returns undefined for a URL that is no dashboard screen.
 */
export function resolveDashboardRoute(url: string, organizationId?: string): DashboardRoute | undefined {
  const target = new URL(url, 'https://dashboard.local')
  const found = resolveScreen(url, organizationId)
  if (!found) return undefined
  // A catalog screen in its preview mode is the guest page its document names, drawn full screen.
  const route: DashboardRoute = found.screen === 'catalog' && target.searchParams.get('editMode') === 'preview' ? { ...found, screen: 'preview' } : found
  const first = target.pathname.split('/')[3] ?? ''
  const tab = route.tab ?? (route.org === null ? ({ messages: 'messages', calendar: 'calendar' } as Record<string, string>)[first] : ({ '': 'today', messages: 'messages', calendar: 'calendar', products: 'catalog' } as Record<string, string>)[first])
  return tab ? { ...route, tab } : route
}

function resolveScreen(url: string, organizationId?: string): DashboardRoute | undefined {
  const target = new URL(url, 'https://dashboard.local')
  const [, scope, ...segments] = target.pathname.replace(/\/+$/, '').split('/').slice(1)
  if (!scope || target.pathname.split('/')[1] !== 'dashboard') return undefined
  const rest = '/' + segments.join('/')
  const context: RouteContext = {
    params: {}, query: Object.fromEntries(target.searchParams), path: target.pathname.replace(/\/+$/, ''), fullPath: target.pathname.replace(/\/+$/, '') + target.search, organizationId,
  }
  if (scope === 'account') {
    if (rest === '/') return { screen: 'today', org: null, tab: 'today', documentPath: '/api/account/today?' + new URLSearchParams({ document: 'true', range: context.query.range === 'upcoming' ? 'upcoming' : 'today' }) }
    if (rest === '/messages') return { screen: 'layout', org: null, tab: 'messages', documentPath: inboxScreenLink(null, inboxScreenFilters(new URLSearchParams(context.query as Record<string, string>))).document.endpoint }
    const thread = /^\/messages\/([^/]+)$/.exec(rest)
    if (thread) return { screen: 'catalog', org: null, tab: 'messages', documentPath: `/api/messages/${encodeURIComponent(decodeURIComponent(thread[1]!))}/screen?` + new URLSearchParams({ scope: 'account', ...context.query.intent ? { intent: context.query.intent } : {} }) }
    const found = match(tables.account, rest)
    const screen = found?.entry.screen
    const route = screen && table(screen, context, null, found.params)
    return route && screen?.meta?.tab ? { ...route, tab: String(screen.meta.tab) } : route
  }
  const slug = decodeURIComponent(scope)
  const products = /^\/products\/([^/]+)(?:(\/.*))?$/.exec(rest)
  if (products && !['menu', 'first-menu', 'first-experience'].includes(products[1]!)) return product(context, slug, decodeURIComponent(products[1]!), products[2] ?? '')
  // A static segment beats a parameter, so `calendar/nights` is not `calendar/:day` and `messages/new` is not a conversation.
  const found = match(organization, rest)
  if (!found) return undefined
  const here = { ...context, params: found.params }
  if (found.entry.special) return found.entry.special(here, slug)
  const route = table(found.entry.screen, context, slug, found.params)
  return route && found.entry.screen.meta?.tab ? { ...route, tab: String(found.entry.screen.meta.tab) } : route
}
