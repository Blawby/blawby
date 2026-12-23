import { isPlatformSite } from '~/utils/site-routing'
import { HTTPError, type H3Event } from 'nitro'
import { dashboardBackTo } from '~/shared/dashboard-layout'
import { childAddress } from '~/shared/dashboard-route'
import type { DashboardLayout, DashboardLayoutNode as Node, DashboardLayoutAction as Action, LayoutScreen } from '~/shared/dashboard-layout'
import { DASHBOARD_READ_AHEAD_LIMIT, dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale, sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { INBOX_FILTER_KEYS, conversationPath, scheduledMessagesLink, quickRepliesLink, inboxFilterQuery, inboxScreenFilters, inboxScreenLink, messagingSettingsLink, type ConversationMailbox, type InboxScreenQuery } from '~/shared/inbox-screen'
import type { InboxListPage } from '~/server/domain/guest-threads/types'
import { messageTemplate, messageTemplateQuery, messageOfferingCountQuery, messageOfferingsQuery, prepareMessageTemplates, readMessageOfferings, requireMessageTemplate, type MessageTemplateRow, type MessageOfferingRow } from '~/server/domain/guest-messaging'
import { conversationMessageVariablesQuery, GUEST_MESSAGE_VARIABLE_GROUPS, guestMessageInsertions, offersGuestMessageVariable, previewGuestMessage, scheduledGuestMessageText, type ConversationMessageVariablesRow, type GuestMessageVariable } from '~/server/domain/guest-message-variables'
import { STAY_CHANNELS, STAY_CHANNEL_LABELS } from '~/shared/stay-channels'
import { isScheduledCancellationCode, isScheduledFailureCode, SCHEDULE_LIMITS, scheduledCancellationReason, SCHEDULED_FAILURE_REASONS, parseMessageListQuery, scheduledFailureFix, scheduledFailureRemedy } from '~/server/domain/guest-message-schedule'
import { prepareScheduledGuestMessages } from '~/server/domain/guest-messaging'
import { conversationAccessDenied, conversationAccessQuery, type ConversationAccessRow } from '~/server/domain/conversations'
import { messageScheduleLabel, messageScheduleTriggerValue, scheduleChoices, scheduleWords } from '~/server/utils/message-schedule-presentation'
import { stayAccessFor } from '~/server/domain/stays'
import { prepareInboxRead } from '~/server/domain/guest-threads/repository'
import { cloudflareEnv } from '~/server/utils/api-response'
import { getAuthSession, dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { type BatchQuery, executeBatch, withCte } from '~/server/db'
import { BATCH_VIEWER, memberAccessPrincipal, withViewer } from '~/server/utils/member-access'
import { readDashboardMemberResources, readMemberPane, type MemberPane } from '~/server/utils/dashboard-context'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'
import { guestThreadListPage, parseGuestThreadListQuery } from '~/server/utils/dashboard-guest-threads'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { todayIllustration } from '~/server/utils/today-illustration'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { messageDayWords } from '~/server/domain/guest-threads/presentation'
import { threadScreenPane } from '~/server/utils/thread-screen'
import { formatTimestampWithZone } from '~/utils/timezone'
import { requestNow } from '~/server/utils/request-scope'

const bad = (reason: string) => new HTTPError({ statusCode: 400, statusMessage: reason })
/** A path segment as written; a malformed escape is a bad link, as any other part of it. */
function decoded(segment: string, reason: string): string {
  try { return decodeURIComponent(segment) } catch (cause) { if (cause instanceof URIError) throw bad(reason); throw cause }
}
type Scope = { slug: string; vertical: string | null; /** Airbnb Support writes about stays; Blawby's own workspace is sent its help page's cases. */ has_support: boolean }
type Link = Extract<Action, { kind: 'route' }>
const link = (to: string, native: string, presentation: Link['presentation'] = 'page'): Link => ({ kind: 'route', to, native, presentation })
const label = (id: string, text: string, style = 'text'): Node => ({ id, kind: 'text', text, style })
/** The reader's words for a `cms.` key, as every dashboard screen reads them. */
const words = (locale: string) => (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
const group = (kind: 'row' | 'column', id: string, style: string, children: Node[]): Node => ({ kind, id, style, children })

type InboxDocument = { screen: LayoutScreen; has_unread?: boolean; session_id: string }

export async function readInboxScreen(event: H3Event, filters: Record<string, unknown>): Promise<InboxDocument> {
  const request = inboxRequest(event, filters)
  if (request.pane) return readMemberPane(event, request.pane)
  // A person's own inbox across the businesses they write to.
  const env = cloudflareEnv(event)
  const plan = prepareInboxRead(null, request.options, { sql: BATCH_VIEWER.user }, requestNow(event))
  const queries = (user: BatchQuery) => plan.queries.map(statement => withViewer({query: `SELECT (${user.query}) AS user_id`, params: user.params}, statement))
  const auth: DashboardAuthRead = { queries: token => queries(dashboardSessionUserQuery(token)) }
  const session = await getAuthSession(event, env, { document: auth })
  if (!session || session.user.isAnonymous) throw new HTTPError({ statusCode: 401, statusMessage: 'Sign in to view your conversations' })
  const inbox = plan.read(auth.results ?? await executeBatch(env.DB, queries({ query: '?', params: [session.user.id] }), { operation: 'Read personal inbox' }), session.user.id)
  const page = guestThreadListPage(inbox, request.parsed)
  return { screen: inboxScreen(null, request.values, page, applicationLocale(event)), has_unread: page.has_unread, session_id: session.session.id }
}

/** A workspace's inbox, or its messaging settings, as a pane: the dashboard page's batch carries its statements. */
export function inboxScreenPane(event: H3Event, filters: Record<string, unknown>): MemberPane<InboxDocument> | undefined {
  return inboxRequest(event, filters).pane
}

function inboxRequest(event: H3Event, filters: Record<string, unknown>) {
  if ('path' in filters) {
    if (typeof filters.path !== 'string' || Object.keys(filters).some(key => key !== 'view' && key !== 'path')) throw bad('Invalid inbox link')
    const url = new URL(filters.path, 'https://blawby.invalid')
    const match = /^\/dashboard\/([^/]+)\/messages$/.exec(url.pathname)
    if (url.origin !== 'https://blawby.invalid' || !match || url.hash) throw bad('Invalid inbox path')
    const slug = match[1] === 'account' ? null : decoded(match[1]!, 'Invalid inbox path')
    try {
      filters = { ...(slug === null ? {} : { org: slug }), ...inboxScreenFilters(url.searchParams) }
    } catch (error) {
      throw bad(error instanceof Error ? error.message : 'Invalid inbox link')
    }
  }
  const { view: _view, org, search, settings, from_settings, ...params } = filters
  if (org !== undefined && (typeof org !== 'string' || !org.trim())) throw bad('Choose a workspace')
  if (search !== undefined && search !== '1') throw bad('Invalid search mode')
  if (from_settings !== undefined && (typeof from_settings !== 'string' || params.mailbox !== 'past' && params.mailbox !== 'blocked' || org === undefined)) throw bad('Only a workspace’s Past conversations and blocked guests open from its settings')
  const allowed = ['mailbox', 'q', 'kind', 'unread', 'location_id', 'limit', 'offset']
  if (Object.keys(params).some(key => !allowed.includes(key))) throw bad('Invalid mailbox filter')
  const parsed = parseGuestThreadListQuery({ limit: '15', ...params })
  if (settings !== undefined) {
    if (settings !== '1' && settings !== 'suggested-replies' || typeof org !== 'string') throw bad('Messaging settings require a workspace')
    const pane: MemberPane<InboxDocument> = { slug: org, statements: [], read: async ({ organization, session }) => ({
      screen: settings === '1' ? messagingSettings(organization.slug, organization.vertical, applicationLocale(event), inboxFilterQuery(organization.slug, { ...params, search }))
        : suggestedRepliesSetting(organization.vertical, applicationLocale(event)), session_id: session.session.id,
    }) }
    return { pane }
  }
  if (org === undefined && (parsed.locationId || parsed.kind || parsed.mailbox === 'blocked')) throw bad('That filter requires a workspace')
  const values = Object.fromEntries(Object.entries({ ...params, search, from_settings }).filter(([,value]) => value !== undefined)) as InboxScreenQuery
  if (parsed.unreadOnly) values.unread = '1'
  else delete values.unread
  if (!parsed.kind) delete values.kind
  if (parsed.q) values.q = parsed.q
  const options = { ...parsed, locale: applicationLocale(event), includeSentAt: true, limit: (parsed.limit ?? 100) + 1, mailbox: parsed.q ? null : (parsed.mailbox ?? 'current' as const) }
  if (typeof org !== 'string') return { pane: undefined, parsed, values, options }
  const plan = prepareInboxRead({ sql: BATCH_VIEWER.organization }, options, { sql: BATCH_VIEWER.user }, requestNow(event))
  const pane: MemberPane<InboxDocument> = { slug: org, statements: [...plan.queries, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })],
    read: async ({ rows, userId, organization, session }) => {
      const features = organizationFeaturesFromRow(rows[plan.queries.length]!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0])
      const page = guestThreadListPage(plan.read(rows, userId), parsed)
      return { screen: inboxScreen({ slug: organization.slug, vertical: organization.vertical, has_support: features.includes('stays') || isPlatformSite({ themeId: organization.theme_id }) }, values, page, applicationLocale(event)), has_unread: page.has_unread, session_id: session.session.id }
    },
    // The first conversation opens beside the list, and what it opens beside it: each reads the list's first row, as the CTE `opened`, in the
    // list's batch.
    opens: () => fromOpened(threadScreenPane(event, org, { query: '(SELECT id FROM opened)' }, new URLSearchParams({ org, ...values.mailbox === 'past' || values.mailbox === 'blocked' ? { mailbox: values.mailbox } : {} }))) }
  const fromOpened = ({ opens, ...chosen }: MemberPane): MemberPane => ({ ...chosen,
    statements: chosen.statements.map(statement => statement.query.includes('FROM opened') ? withCte('opened', plan.first, statement) : statement),
    opens: typeof opens === 'function' ? () => fromOpened(opens()) : opens })
  return { pane }
}

const p = dashboardPresentation
const wideText = { font_size: p.value_size, line_height: 24 }
const styles: DashboardLayout['styles'] = {
    headerLine: { fill_width: true, gap: p.gap, align: 'center', padding_x: p.card_padding, padding_y: p.gap },
    header: { fill_width: true, gap: p.gap, align: 'start', padding_x: p.card_padding, padding_y: p.gap }, line: { fill_width: true, gap: p.gap, align: 'center' },
    grow: { grow: true, gap: 2 }, statusLine: { fill_width: true, justify: 'between', align: 'start', gap: p.gap },
    scheduledEntry: { fill_width: true, align: 'stretch', padding_y: p.gap, gap: p.gap / 2 }, divider: { fill_width: true }, controls: { fill_width: true, align: 'center', wrap: true, gap: p.gap / 2 }, filters: { fill_width: true, align: 'center', wrap: true, gap: p.gap / 2 },
    heading: { grow: true, foreground: 'text', font_family: 'Jost', font_weight: 700, font_size: 26, line_height: 32 },
    text: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 400, font_size: p.body_size, line_height: 21 },
    bold: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21 },
    statusTitle: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21 },
    detail: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, font_weight: 400, line_height: 19 },
    preview: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, font_weight: 400, line_height: 19, max_lines: 2 },
    preview_unread: { foreground: 'text', font_family: 'Poppins', font_size: p.body_size, font_weight: 400, line_height: 21, max_lines: 2 },
    // The home's name gives way to its dates, which are always whole.
    about: { grow: true, align: 'start', gap: 3 }, row_home: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, line_height: 19, shrink: true, max_lines: 1 },
    row_time: { grow: false, foreground: 'secondary', font_family: 'Poppins', font_size: 13, line_height: 19, max_lines: 1 },
    action: { foreground: 'text', min_height: 44, padding_x: 12, justify: 'center', align: 'center', radius: 22, border_width: 1, border_color: 'border', font_family: 'Poppins', font_weight: 600, font_size: 14, line_height: 20 },
    selected: { background: 'text', foreground: 'background', min_height: 44, padding_x: 12, justify: 'center', align: 'center', radius: 22, font_family: 'Poppins', font_weight: 600, font_size: 14, line_height: 20 },
    search: { fill_width: true, min_height: 44, padding_x: 12, border_color: 'border', border_width: 1, radius: 22, foreground: 'text', font_family: 'Poppins', font_size: 15, font_weight: 400, line_height: 22 },
    body: { fill_width: true, align: 'stretch', padding_x: p.card_padding, padding_y: p.gap, gap: p.gap },
    list: { fill_width: true, align: 'stretch' }, thread: { grow: true, min_height: 68, padding_y: 8, gap: p.gap, align: 'center' },
    // A home's photo is a rounded square, as Airbnb's; a person's initial stays a circle.
    photo: { width: 56, height: 56, radius: 12, image_fit: 'cover' },
    job_art: { width: 56, height: 56, image_fit: 'contain' },
    avatar: { width: 56, height: 56, radius: 28, align: 'center', justify: 'center', background: 'card', border_width: 1, border_color: 'border' },
    avatarLetter: { text_align: 'center', foreground: 'text', font_family: 'Jost', font_size: 18, font_weight: 600, line_height: 24 },
    unread: { width: 8, height: 8, radius: 4, background: 'accent' }, read: { width: 8, height: 8 },
    // The avatar's frame lets the channel's mark sit over its corner, as Vue's InboxAvatar.
    avatar_frame: { grow: false, width: 56, height: 56 }, channel_mark: { width: 22, height: 22, radius: 11, border_width: 2, border_color: 'background', overlay: 'bottom_end' },
    empty: { width: 112, height: 112, image_fit: 'contain' }, center: { fill_width: true, align: 'center', gap: p.gap }, icon: { width: 22, height: 22, foreground: 'text' },
    // A pushed level's compact title, one line between Back and its actions.
    besideTitle: { foreground: 'text', font_family: 'Jost', font_weight: 700, font_size: 26, line_height: 32, text_align: 'center' },
    pushedTitle: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: 16, line_height: 24, text_align: 'center', max_lines: 1 },
    title: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, max_lines: 1 },
    titleLine: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, max_lines: 1 },
    settingRow: { fill_width: true, min_height: 56, align: 'center', gap: 16, padding_y: p.gap },
    settingLabel: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 400, font_size: 16, line_height: 24 },
    chevron: { width: 20, height: 20, foreground: 'secondary' },
    card: { fill_width: true, align: 'stretch', gap: 4, padding_x: 20, padding_y: 16, radius: 12, border_width: 1, border_color: 'border' },
    cards: { fill_width: true, align: 'stretch', gap: p.gap },
    card_title: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, max_lines: 1, from_lg: { font_size: p.title_size, line_height: 24 } },
    preview_line: { foreground: 'secondary', font_family: 'Poppins', font_size: 14, font_weight: 400, line_height: 20, max_lines: 1, from_lg: wideText },
    about_page: { foreground: 'secondary', font_family: 'Poppins', font_size: 14, font_weight: 400, line_height: 20, from_lg: wideText },
    coverage: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, font_weight: 400, line_height: 19, from_lg: { font_size: p.body_size, line_height: 20 } },
    besideDetail: { foreground: 'text', font_family: 'Poppins', font_weight: 400, font_size: wideText.font_size, line_height: wideText.line_height },
    create: { background: 'text', height: 56, padding_x: 24, gap: 8, justify: 'center', align: 'center', radius: 28, shadow: { blur: p.shadow_radius, offset_y: p.shadow_offset_y, opacity: p.shadow_opacity } },
    createIcon: { width: 18, height: 18, foreground: 'background' }, createLabel: { foreground: 'background', font_family: 'Poppins', font_weight: 600, font_size: 16, line_height: 24 },
  }
/** Back to Messaging settings, over the inbox as it was filtered when they opened the page. */
const settingsBackTo = (slug: string, inbox?: string | null) => dashboardBackTo(slug, messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(inbox ?? ''))).to)

/** `inbox` is the inbox's filters behind the panel, which each page it opens gives back. */
function messagingSettings(slug: string, vertical: string | null, locale: string, inbox: string): LayoutScreen {
  const t = words(locale)
  const title = t('messaging_settings')
  // Each place the settings open is a row with its picture and a chevron, as Airbnb's Messaging settings.
  const entry = (id: string, text: string, icon: string, symbol: string, action: Link): Node => ({ ...group('row', 'messaging-' + id, 'settingRow', [
    { kind: 'icon', id: 'messaging-icon-' + id, style: 'icon', icon, symbol },
    label('messaging-label-' + id, text, 'settingLabel'),
    { kind: 'icon', id: 'messaging-chevron-' + id, style: 'chevron', icon: 'i-lucide-chevron-right', symbol: 'chevron.right' },
  ]), accessibility_label: text, action })
  const links: Node[] = [
    entry('quick-replies', t('manage_quick_replies'), 'i-lucide-message-square-text', 'text.bubble', { kind: 'route', presentation: 'page', ...quickRepliesLink(slug, { inbox: inboxScreenFilters(new URLSearchParams(inbox)) }) }),
    entry('suggestions', t('suggested_replies'), 'i-lucide-sparkles', 'sparkles', { kind: 'route', presentation: 'page', ...messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(inbox)), 'suggested-replies') }),
    entry('past', t('past_conversations'), 'i-lucide-archive', 'archivebox', { kind: 'route', presentation: 'page', ...inboxScreenLink(slug, { mailbox: 'past', from_settings: inbox }) }),
    entry('scheduled', t('sent_and_upcoming'), 'i-lucide-send', 'paperplane', link(scheduledMessagesLink(slug, new URLSearchParams(inbox && { from_settings: inbox })).to, 'scheduled_messages')),
    entry('blocked', t('blocked_value_1', { value_1: getVerticalCopy(vertical, locale).guestsLabelPlural }), 'i-lucide-ban', 'nosign',
      { kind: 'route', presentation: 'page', ...inboxScreenLink(slug, { mailbox: 'blocked', from_settings: inbox }) }),
  ]
  const rows = links.flatMap((node, index) => index ? [{ kind: 'divider' as const, id: 'messaging-divider-' + index, style: 'divider' }, node] : [node])
  return {
    title, header_dismiss: true, fit_sheet: true, presentation: p,
    layout: {
      styles,
      header: group('row', 'messaging-settings-header', 'headerLine', [{ ...label('messaging-settings-title', title, 'pushedTitle'), role: 'heading' }]),
      body: group('column', 'messaging-settings-body', 'body', [
        ...rows,
      ]),
    },
  }
}

/** Suggested replies, on or off for the reader, and what they are drafted from; its Close returns to the inbox, as Messaging settings' does. */
function suggestedRepliesSetting(vertical: string | null, locale: string): LayoutScreen {
  const t = words(locale)
  const title = t('suggested_replies')
  return {
    title, header_dismiss: true, fit_sheet: true, presentation: p,
    layout: {
      styles,
      header: group('row', 'suggested-replies-header', 'headerLine', [{ ...label('suggested-replies-title', title, 'pushedTitle'), role: 'heading' }]),
      body: group('column', 'suggested-replies-body', 'body', [
        { id: 'messaging-suggestions', kind: 'toggle', binding: 'suggested_replies', text: title, accessibility_label: title, style: 'settingLabel' },
        label('suggested-replies-about', t(vertical === 'lodging' ? 'suggested_replies_use_home' : 'suggested_replies_use_booking'), 'about_page'),
      ]),
    },
  }
}

export function inboxScreen(scope: Scope | null, values: InboxScreenQuery, page: InboxListPage, locale: string): LayoutScreen {
  const failure = { title: platformText(locale, 'cms.the_conversation_could_not_be_updated'), unconfirmed: platformText(locale, 'cms.the_request_failed'), dismiss: platformText(locale, 'cms.dismiss') }
  const slug = scope?.slug ?? null
  const base = inboxScreenLink(slug).to
  const current = (values.mailbox ?? 'current') === 'current'
  const t = words(locale)
  const copy = scope && getVerticalCopy(scope.vertical, locale)
  const title = current ? t('messages') : values.mailbox === 'blocked' ? t('blocked_value_1', { value_1: copy!.guestsLabelPlural }) : t('past_conversations')
  const target = (patch: Partial<Record<keyof InboxScreenQuery, string | undefined>>): Link => {
    const next = Object.fromEntries(Object.entries({ ...values, offset: undefined, ...patch }).filter(([,value]) => value !== undefined))
    return { kind: 'route', presentation: 'page', replace: true, ...inboxScreenLink(slug, next) }
  }
  const blocked = values.mailbox === 'blocked'
  const searchOpen = !blocked && Boolean(values.q || values.search)
  const search = target({ search: searchOpen ? undefined : '1', q: undefined })
  // Past conversations and blocked guests are pages under Messages: a compact title on one line and the shared Back. Past is searched and filtered as the inbox is; Blocked is a plain list.
  // Back stands beside the title alone, so the search field and the filters start the body.
  const pushed = !current
  const headerLine: Node[] = [{ ...label('inbox-title', title, pushed ? 'pushedTitle' : 'heading'), role: 'heading' }]
  if (!blocked) headerLine.push({ id: 'inbox-search-toggle', kind: 'icon', style: 'icon', icon: 'i-lucide-search', symbol: 'magnifyingglass', accessibility_label: searchOpen ? t('close_search') : t('search_messages'), action: search })
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-settings', style: 'icon', icon: 'i-lucide-settings', symbol: 'gearshape',
    accessibility_label: t('messaging_settings'), action: { kind: 'route', presentation: 'page', ...messagingSettingsLink(scope.slug, { ...values, offset: undefined }) } })
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-compose', style: 'icon', icon: 'i-lucide-square-pen', symbol: 'square.and.pencil', accessibility_label: t('message_your_team'), action: link(base + '/new', 'message_team') })
  const header = [group('row', 'inbox-heading', 'line', headerLine)]
  if (searchOpen) header.push({ kind: 'search', id: 'inbox-search', style: 'search', accessibility_label: t('search_messages'), text: values.q ?? '', input_key: 'q', action: target({ search: '1', q: undefined }) })
  if (scope && !blocked) {
    const kinds = [{ label: t('all'), value: undefined }, { label: scope.vertical === 'agency' ? copy!.guestsLabelPlural : t(scope.vertical === 'service' ? 'clients' : 'guests'), value: 'guests' },
      ...(scope.has_support ? [{ label: t('support'), value: 'support' }] : []), { label: t('team'), value: 'team' }, { label: t('jobs'), value: 'jobs' }]
    // All is chosen only while no filter is, and choosing it clears them all; a kind keeps Unread beside it.
    const unfiltered = !values.kind && values.unread !== '1'
    const filter = ({value, label: name}: typeof kinds[number]) => {
      const chosen = value === undefined ? unfiltered : value === values.kind
      return { ...label('inbox-filter-' + (value ?? 'all'), name, chosen ? 'selected' : 'action'), selected: chosen, action: target(value === undefined ? { kind: undefined, unread: undefined } : { kind: value }) }
    }
    header.push(group('row', 'inbox-filters', 'filters', [
      ...kinds.slice(0, 1).map(filter),
      { ...label('inbox-unread', t('unread'), values.unread === '1' ? 'selected' : 'action'), selected: values.unread === '1', action: target({unread: values.unread === '1' ? undefined : '1'}) },
      ...kinds.slice(1).map(filter),
    ]))
  }
  const threads: Node[] = page.threads.map(thread => {
    const id = thread.id
    // A conversation opens under its mailbox's page, which keeps its filters beside it.
    const [list, listQuery] = inboxScreenLink(slug, values).to.split('?') as [string, string | undefined]
    const open: Link = { ...link(list + '/' + encodeURIComponent(id) + (listQuery ? '?' + listQuery : ''), thread.kind === 'team' ? 'team_conversation' : 'guest-conversation'), query: {conversation_id: id} }
    const actionBase = '/api/messages/' + encodeURIComponent(id)
    // Every conversation keeps Airbnb's order: the home and dates with the time, the bold title, then the preview.
    // Blawby's own notices are said by the row's picture and title, so their text is not headed by their sender.
    const from = thread.preview_notice ? null : thread.preview_from
    const preview = thread.preview ? [label('inbox-preview:' + id, [from, thread.preview].filter(Boolean).join(': '), thread.unread ? 'preview_unread' : 'preview')] : []
    const home = thread.home === thread.title ? null : thread.home
    const about = [...home ? [label('inbox-home:' + id, home, 'row_home')] : [], ...thread.when ? [label('inbox-when:' + id, home ? '· ' + thread.when : thread.when, 'row_time')] : []]
    const name = label('inbox-name:' + id, thread.title, 'title')
    const sentAt: Node = { kind: 'text', id: 'inbox-time:' + id, style: 'row_time', local_timestamp: { at: thread.sent_at!, locale, words: messageDayWords(locale) } }
    const summary: Node[] = about.length ? [group('row', 'inbox-dates:' + id, 'statusLine', [group('row', 'inbox-about:' + id, 'about', about), sentAt]), name, ...preview]
      : [group('row', 'inbox-dates:' + id, 'statusLine', [{ ...name, style: 'titleLine' }, sentAt]), ...preview]
    const initial = group('column', 'inbox-initial:' + id, 'avatar', [
      label('inbox-initial-text:' + id, thread.avatar_initial, 'avatarLetter'),
    ])
    const portrait: Node = thread.image_url
      ? { kind: 'image', id: 'inbox-photo:' + id, url: thread.image_url, accessibility_label: thread.home ?? thread.title, style: 'photo', children: [initial] }
      : thread.job_icon ? { kind: 'image', id: 'inbox-photo:' + id, url: todayIllustration[thread.job_icon], accessibility_label: thread.home ?? thread.title, style: 'job_art' }
      : initial
    // Where a guest wrote from: Airbnb's or Blawby's mark on the avatar's corner, as Vue's InboxAvatar; Instagram and Facebook are named under the name.
    const marked = thread.kind !== 'team' && (thread.channel === 'airbnb' || thread.channel === 'direct')
    if (thread.kind !== 'team' && !marked && !thread.image_url) summary.push(label('inbox-channel:' + id, { instagram: 'Instagram', facebook: 'Facebook' }[thread.channel as 'instagram' | 'facebook'], 'detail'))
    const avatar = group('column', 'inbox-avatar:' + id, 'avatar_frame', [portrait,
      ...marked ? [{ kind: 'image' as const, id: 'inbox-channel-mark:' + id, url: `/images/channels/${thread.channel}.png`, style: 'channel_mark', accessibility_label: thread.channel === 'airbnb' ? 'Airbnb' : t('insights_direct') }] : []])
    // Airbnb's unread dot before the row; a read row keeps its place.
    const content: Node = { ...group('row', 'inbox-open:' + id, 'thread', [
      group('column', 'inbox-unread:' + id, thread.unread ? 'unread' : 'read', []),
      avatar,
      group('column', 'inbox-summary:' + id, 'grow', summary),
    ]), accessibility_label: thread.unread ? t('value_1_unread', { value_1: thread.title }) : thread.title, action: open }
    const row = group('row', 'inbox-thread:' + id, 'line', [content])
    row.role = 'listitem'
    const archived = current && !values.q
    if (scope) row.children!.push({
      kind: 'menu', id: 'inbox-actions:' + id, icon: 'i-lucide-ellipsis', symbol: 'ellipsis',
      accessibility_label: t('actions_for_value_1', { value_1: thread.title }), style: 'action', options: [
      { label: t(thread.unread ? 'mark_as_read' : 'mark_as_unread'), icon: thread.unread ? 'i-lucide-mail-open' : 'i-lucide-mail-plus', symbol: thread.unread ? 'envelope.open' : 'envelope.badge',
        action: { kind: 'submit', method: 'POST', endpoint: actionBase + (thread.unread ? '/read' : '/unread'), body: {}, expect: {read:thread.unread}, failure } },
      ...(archived || thread.can_restore ? [{
        label: t(archived ? 'archive' : 'move_to_messages'), icon: archived ? 'i-lucide-archive' : 'i-lucide-folder-input',
        symbol: archived ? 'archivebox' : 'tray.and.arrow.up',
        action: {kind:'submit' as const, method:'POST' as const, endpoint:actionBase + '/archive', body:{archived}, expect:{archived}, failure},
      }] : []),
      ],
    })
    return row
  })
  const body: Node[] = [{...group('column','inbox-list','list',threads), role:'list'}]
  if (!threads.length) {
    const filtered = Boolean(values.q || values.kind || values.unread === '1')
    // A chosen filter names itself when it holds nothing, as Airbnb's Messages: Unread, then the kind.
    const kindLabel = scope && values.kind ? (scope.vertical === 'agency' && values.kind === 'guests' ? copy!.guestsLabelPlural
      : t(values.kind === 'guests' ? scope.vertical === 'service' ? 'clients' : 'guests' : values.kind === 'support' ? 'support' : values.kind === 'jobs' ? 'jobs' : 'team')) : null
    const empty = blocked ? t('no_blocked_value_1', { value_1: copy!.guestsLabelPlural }) : values.q ? t('no_results_for_value_1', { value_1: values.q })
      : values.unread === '1' ? t('no_unread_messages') : kindLabel ? t('nothing_in_value_1', { value_1: kindLabel }) : t('no_conversations_yet')
    const detail = values.q ? null : values.unread === '1' ? t('you_have_read_every_conversation') : filtered ? null : values.mailbox === 'past' ? t('conversations_move_here_when_you_archive_them_or_30_days_after')
      : values.mailbox === 'blocked' ? scope?.vertical === 'service' || scope?.vertical === 'agency' ? null : t('guests_you_block_appear_here_until_you_unblock_them') : copy ? t('when_a_value_1_writes_the_conversation_appears_here', { value_1: copy.guestLabel }) : t('your_conversations_with_businesses_will_appear_here')
    body.push(group('column','inbox-empty','center',[{kind:'image', id:'inbox-empty-image', style:'empty',url: filtered ? '/images/empty-states/search-empty.webp' : '/images/empty-states/messages.webp'}, label('inbox-empty-title',empty,'bold'), ...(detail ? [label('inbox-empty-detail',detail,'detail')] : [])]))
  }
  if (page.pagination.has_more && page.pagination.next_offset !== null) body.push({...label('inbox-more',t('load_more_conversations'),'action'), action:{kind:'append', list_id:'inbox-list',control_id:'inbox-more',document:inboxScreenLink(slug,{...values,offset:String(page.pagination.next_offset)}).document}})
  if (!values.q && current) body.push({...label('inbox-mailbox',t('past_conversations'),'action'),action:target({mailbox:'past'})})
  const first = threads[0]?.children?.[0]?.action
  const read_ahead = [...blocked ? [] : [search.to], ...threads.slice(0, DASHBOARD_READ_AHEAD_LIMIT - 1).flatMap(thread => {
    const action = thread.children?.[0]?.action
    return action?.kind === 'route' ? [action.to] : []
  })]
  return { title, read_ahead, ...(first?.kind === 'route' ? { auto_open: first.to } : {}), ...pushed && { header_dismiss: true as const },
    // Blocked is opened from Messaging settings alone; Past also from the inbox's foot, whose Back is its route's.
    ...slug !== null && (values.mailbox === 'blocked' || values.from_settings !== undefined) && { back_to: settingsBackTo(slug, values.from_settings) }, presentation:p, layout:{styles, header:group('column','inbox-header','header',pushed ? header.slice(0, 1) : header),body:group('column','inbox-body','body',pushed ? [...header.slice(1), ...body] : body)} }
}

/** Each detail's name to this business, as Airbnb names it to a host. */
function messageVariableLabel(vertical: string | null, key: GuestMessageVariable, locale: string): string {
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const restaurant = vertical === 'restaurant'
  const agency = vertical === 'agency'
  return platformText(locale, ({
    guest_first_name: legal ? 'cms.message_client_first_name' : restaurant ? 'cms.message_party_first_name' : agency ? 'cms.first_name' : 'cms.guest_first_name',
    guest_last_name: legal ? 'cms.message_client_last_name' : restaurant ? 'cms.message_party_last_name' : agency ? 'cms.last_name' : 'cms.guest_last_name',
    guest_name: legal ? 'cms.message_client_name' : restaurant ? 'cms.message_party_name' : agency ? 'cms.full_name' : 'cms.guest_full_name',
    checkin_date: lodging ? 'cms.automatic_arrival_date' : legal ? 'cms.message_consultation_date' : 'cms.message_booking_date',
    checkin_time: lodging ? 'cms.automatic_arrival_time' : legal ? 'cms.message_consultation_time' : 'cms.message_booking_time',
    checkout_date: lodging ? 'cms.automatic_departure_date' : legal ? 'cms.message_consultation_end_date' : 'cms.message_booking_end_date',
    checkout_time: lodging ? 'cms.automatic_departure_time' : legal ? 'cms.message_consultation_end_time' : 'cms.message_booking_end_time',
    nights: 'cms.message_nights', party_size: lodging ? 'cms.number_of_guests' : 'cms.party_size', confirmation_code: 'cms.confirmation_code', total_price: 'cms.total_trip_price',
    attorney_name: 'cms.message_attorney_name', product_name: 'cms.home_name', locality: 'cms.location_city', address: 'cms.address', wifi_network: 'cms.wifi_network', wifi_password: 'cms.wifi_password',
    bedrooms: 'cms.bedrooms', beds: 'cms.beds', bathrooms: 'cms.bathrooms', host_first_name: 'cms.host_first_name', host_last_name: 'cms.host_last_name', contact_phone: 'cms.host_phone_number',
    directions: 'cms.directions', getting_around: 'stay.getting_around', neighborhood_description: 'stay.neighborhood_description', check_in_method: 'cms.check_in_method',
    checkout_instructions: 'cms.checkout_instructions', house_rules: 'cms.house_rules', house_manual: 'cms.house_manual',
    guest_access: 'cms_metadata.registry.guest_access_a96229', interaction_with_guests: 'cms_metadata.registry.interaction_with_guests_d20960',
  } satisfies Record<GuestMessageVariable, string>)[key])
}

/** Airbnb's "Add details" for this business: the most used first, then each detail under what it is about. */
function messageInsertions(vertical: string | null, locale: string): NonNullable<CatalogField['insertions']> {
  const text = words(locale)
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const agency = vertical === 'agency'
  const group = (label: string, keys: readonly GuestMessageVariable[]) => ({ label: text(label), choices: keys.filter(key => offersGuestMessageVariable(vertical, key))
    .map(key => ({ label: messageVariableLabel(vertical, key, locale), value: `{{${key}}}` })) })
  const groups = [
    group(legal ? 'client_information' : agency ? 'contact_information' : 'guest_information', GUEST_MESSAGE_VARIABLE_GROUPS.guest),
    group(lodging ? 'trip_information' : legal ? 'consultation_information' : 'booking_information', GUEST_MESSAGE_VARIABLE_GROUPS.trip),
    group(lodging ? 'home_information' : 'location_information', GUEST_MESSAGE_VARIABLE_GROUPS.listing),
  ].filter(entry => entry.choices.length)
  return {
    groups: groups.length === 1 ? groups : [group('most_popular', ['guest_first_name', 'guest_last_name', 'checkin_date', 'checkin_time', 'checkout_date', 'checkout_time']), ...groups],
    add_label: text('add_details'), help: text(lodging ? 'message_details_home' : legal ? 'message_details_client' : agency ? 'message_details_contact' : 'message_details_booking'),
    done_label: text('done'), cancel_label: text('cancel'), close_label: text('close'), unavailable: text('editor_unavailable'),
  }
}

export async function readQuickRepliesScreen(event: H3Event, path: unknown): Promise<{ screen: LayoutScreen; session_id: string }> {
  if (typeof path !== 'string' || !path.startsWith('/dashboard/')) throw bad('Invalid quick replies link')
  const url = new URL(path, 'https://blawby.invalid')
  // The business's quick replies under Messaging settings, or those under one conversation: to send in it, or (`manage`) the list opened from it.
  const match = /^\/dashboard\/([^/]+)\/messages\/(?:settings\/quick-replies|(?:(past|blocked)\/)?([^/]+)\/quick-replies(\/manage)?)$/.exec(url.pathname)
  const keys: readonly string[] = match?.[3] === undefined ? INBOX_FILTER_KEYS : ['offset']
  if (!match || url.origin !== 'https://blawby.invalid' || url.hash || [...url.searchParams.keys()].some(key => !keys.includes(key) || url.searchParams.getAll(key).length !== 1)) throw bad('Invalid quick replies link')
  const under = match[3] === undefined ? undefined : decoded(match[3], 'Invalid quick replies link')
  if (under !== undefined && !under.trim()) throw bad('Choose one conversation')
  const manage = match[4] !== undefined
  const conversationId = under !== undefined && !manage ? under : null
  const page = parseMessageListQuery({ limit: '50', offset: url.searchParams.get('offset') ?? '0' })
  const slug = decoded(match[1]!, 'Invalid quick replies link')
  const mailbox = match[2] as ConversationMailbox | undefined
  const list = (offset?: number) => quickRepliesLink(slug, { conversationId: under, mailbox, ...manage && { manage: true as const }, offset, inbox: under === undefined ? inboxScreenFilters(url.searchParams) : undefined })
  const plan = prepareMessageTemplates({ sql: BATCH_VIEWER.organization }, page)
  const { env, organization, rows, session } = await readDashboardMemberResources(event, { slug }, [
    plan.statement, messageOfferingCountQuery(BATCH_VIEWER.organization),
    ...(conversationId ? [conversationMessageVariablesQuery(conversationAccessQuery({ query: BATCH_VIEWER.user }, conversationId)), sourceLocaleQuery({ sql: BATCH_VIEWER.organization })] : []),
    // Manage, opened from a conversation, is the reader's only while they can see that conversation, as its picker is.
    ...(under !== undefined && manage ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, under)] : []),
  ])
  const conversation = conversationId ? rows[2]!.results[0] as ConversationMessageVariablesRow | undefined : undefined
  if (conversationId && (!conversation || conversation.organization_id !== organization.id || conversation.viewer_role !== 'member' || conversation.kind === 'team')) conversationAccessDenied()
  const opener = under !== undefined && manage ? rows[2]!.results[0] as ConversationAccessRow | undefined : undefined
  if (under !== undefined && manage && (!opener || opener.organization_id !== organization.id || opener.viewer_role !== 'member' || opener.kind === 'team')) conversationAccessDenied()
  const sourceLocale = conversation ? sourceLocaleFromRows(organization.id, rows[3]!.results).locale : null
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const { templates, pagination } = plan.read(rows[0]!.results as Parameters<typeof plan.read>[0])
  const base = list().to
  const detail = (id: string): Link => link(childAddress(base, encodeURIComponent(id)), 'quick_reply_editor')
  const locale = applicationLocale(event)
  const t = words(locale)
  const title = t(conversationId ? 'quick_replies' : 'manage_quick_replies')
  const heading: Node[] = [{ ...label('quick-replies-title', title, 'heading'), role: 'heading' }]
  const create: Node | null = access.manage && !conversationId ? { ...group('row', 'quick-reply-new', 'create', [
    { kind: 'icon', id: 'quick-reply-new-icon', style: 'createIcon', icon: 'i-lucide-pencil', symbol: 'pencil' }, label('quick-reply-new-label', t('create'), 'createLabel'),
  ]), action: detail('new'), accessibility_label: t('create') } : null
  const scope = scheduleWords(organization.vertical)
  const offered = (rows[1]!.results[0] as { count: number }).count
  /** A quick reply as Airbnb's card: its title, its text on one line, how many homes it is for and when it is sent. One without a schedule is for all of them; a business with nothing to book has neither to say. */
  const card = (template: typeof templates[number]): Node => {
    const id = 'quick-reply-schedule:' + template.id
    const count = t(`schedule_${scope}_scope_count`, { count: template.schedule?.product_ids.length ?? offered }) + ' · '
    const schedule: Node | null = template.schedule ? label(id, count + t('scheduled') + ' · ' + messageScheduleLabel(template.schedule, organization.vertical, locale), 'coverage')
      : offered ? label(id, count + t('quick_reply_not_scheduled'), 'coverage') : null
    return { ...group('column', 'quick-reply:' + template.id, 'card', [
      label('quick-reply-name:' + template.id, template.title, 'card_title'),
      { ...label('quick-reply-body:' + template.id, template.body, 'preview_line'), insertions: guestMessageInsertions(template.body, key => messageVariableLabel(organization.vertical, key, locale)) },
      ...schedule ? [schedule] : [],
    ]), role: 'listitem', ...access.manage ? { action: detail(template.id) } : {} }
  }
  /** One to send in the open conversation: its text as this guest would read it, or that the conversation is missing what it needs. */
  const choice = (template: typeof templates[number]): Node => {
    const draft = conversation && sourceLocale ? previewGuestMessage(template.body, conversation, sourceLocale) : null
    return { ...group('column', 'quick-reply:' + template.id, 'body', [
      label('quick-reply-name:' + template.id, template.title, 'bold'),
      draft === null ? label('quick-reply-unavailable:' + template.id, t('quick_reply_variables_unavailable'), 'detail') : label('quick-reply-body:' + template.id, draft),
    ]), role: 'listitem', ...draft === null ? {} : { action: { ...link(conversationPath(slug, conversationId!, mailbox), 'conversation'), draft, replace: true } } }
  }
  // What the page is for, as Airbnb's; a business with nothing to book has no schedule to speak of.
  const body: Node[] = [...!conversationId && offered ? [label('quick-replies-about', t('customize_and_schedule_replies'), 'about_page')] : [], { ...group('column', 'quick-replies-list', conversationId ? 'list' : 'cards', templates.map(conversationId ? choice : card)), role: 'list' }]
  if (!templates.length) body.push(group('column', 'quick-replies-empty', 'center', [
    { kind: 'image', id: 'quick-replies-empty-image', style: 'empty', url: '/images/empty-states/messages.webp' },
    label('quick-replies-empty-title', t('no_quick_replies_yet'), 'bold'),
  ]))
  if (pagination.next_offset !== null) body.push({ ...label('quick-replies-more', t('more_quick_replies'), 'action'), action: {
    kind: 'append', list_id: 'quick-replies-list', control_id: 'quick-replies-more', document: list(pagination.next_offset).document,
  } })
  if (conversationId && access.manage) body.push({ ...label('quick-replies-manage', t('manage_quick_replies'), 'action'), action: { kind: 'route', presentation: 'page', ...quickRepliesLink(slug, { conversationId, mailbox, manage: true }) } })
  // The list's Back is its route's own: to the conversation, the picker or Messaging settings it was opened from, as Airbnb's Manage quick replies.
  return { session_id: session.session.id, screen: { title, presentation: p, header_dismiss: true, ...create && { floating: create },
    ...!conversationId && { beside: group('column', 'quick-replies-beside', 'center', [
      { kind: 'image', id: 'quick-replies-beside-image', style: 'empty', url: '/images/empty-states/messages.webp' },
      label('quick-replies-beside-title', t('your_quick_replies'), 'besideTitle'),
      ...access.manage ? [label('quick-replies-beside-detail', t('edit_or_create_a_new_message_template'), 'besideDetail')] : [],
    ]) },
    layout: { styles, header: group('row', 'quick-replies-header', 'headerLine', heading), body: group('column', 'quick-replies-body', 'body', body) } } }
}

const scheduledStatus = { pending: 'cms.scheduled', sending: 'cms_metadata.messages.sending', sent: 'cms_metadata.messages.sent', failed: 'cms.failed', needs_review: 'cms.needs_review', cancelled: 'cms.cancelled', skipped: 'cms.skipped' } as const

/** The outbox: automatic messages for managers and each member's own send-later replies, with cancel on the pending ones. */
export async function readScheduledMessagesScreen(event: H3Event, path: unknown): Promise<{ screen: LayoutScreen; session_id: string }> {
  if (typeof path !== 'string' || !path.startsWith('/dashboard/')) throw bad('Invalid scheduled messages link')
  const url = new URL(path, 'https://blawby.invalid')
  const match = /^\/dashboard\/([^/]+)\/messages\/scheduled$/.exec(url.pathname)
  if (!match || url.hash || [...url.searchParams.keys()].some(key => !['conversation_id', 'offset', 'from_settings'].includes(key) || url.searchParams.getAll(key).length !== 1)) throw bad('Invalid scheduled messages link')
  const slug = decoded(match[1]!, 'Invalid scheduled messages link')
  const conversationId = url.searchParams.get('conversation_id')
  if (conversationId !== null && !conversationId.trim()) throw bad('Choose one conversation')
  const page = parseMessageListQuery({ limit: '25', offset: url.searchParams.get('offset') ?? '0' })
  const locale = applicationLocale(event)
  const t = words(locale)
  const list = prepareScheduledGuestMessages(page, conversationId, null)
  const { env, organization, session, userId, rows } = await readDashboardMemberResources(event, { slug }, [
    list.statement, sourceLocaleQuery({ sql: BATCH_VIEWER.organization }),
    ...(conversationId ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, conversationId)] : []),
  ])
  const principal = memberAccessPrincipal(organization, { env, event })
  const access = await stayAccessFor(principal)
  if (conversationId) {
    const conversation = rows[2]!.results[0] as ConversationAccessRow | undefined
    if (!conversation || conversation.organization_id !== organization.id || conversation.viewer_role !== 'member' || conversation.kind === 'team') conversationAccessDenied()
  }
  const { messages, pagination } = list.read(rows[0]!)
  const sourceLocale = sourceLocaleFromRows(organization.id, rows[1]!.results).locale
  const base = inboxScreenLink(slug).to
  const scope = new URLSearchParams()
  if (conversationId) scope.set('conversation_id', conversationId)
  const at = (value: string, timezone: string) => formatTimestampWithZone(value, locale, timezone, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const items = messages.map(message => {
    const id = message.id
    const failing = message.status === 'failed' || message.status === 'needs_review'
    const lines: Node[] = [
      group('row', 'scheduled-head:' + id, 'statusLine', [label('scheduled-title:' + id, message.template_title ?? t('your_reply_sent_later'), 'statusTitle'), label('scheduled-status:' + id, platformText(locale, scheduledStatus[message.status]), failing ? 'bold' : 'detail')]),
    ]
    if (message.due_at) lines.push(label('scheduled-due:' + id, at(message.due_at, message.display_timezone), 'detail'))
    const text = scheduledGuestMessageText(message, sourceLocale)
    if (text !== null) lines.push(label('scheduled-body:' + id, text))
    if (message.sent_at) lines.push(label('scheduled-sent:' + id, t('sent_value_1', { value_1: at(message.sent_at, message.display_timezone) }), 'detail'))
    const code = message.error_code
    if (message.status === 'cancelled' && isScheduledCancellationCode(code)) {
      lines.push(label('scheduled-reason:' + id, t(scheduledCancellationReason(code, message.booking_cancelled)), 'detail'))
    }
    if (failing && isScheduledFailureCode(code)) lines.push(label('scheduled-reason:' + id, t(SCHEDULED_FAILURE_REASONS[code]), 'detail'))
    const controls: Node[] = []
    if (!conversationId && message.conversation_id) controls.push({ ...label('scheduled-open:' + id, t('open_conversation'), 'action'), action: link(base + '/' + encodeURIComponent(message.conversation_id), 'conversation') })
    if (access.manage && message.template_id) controls.push({ ...label('scheduled-edit:' + id, t('edit_quick_reply'), 'action'), action: link(quickRepliesLink(slug).to + '/' + encodeURIComponent(message.template_id), 'quick_reply_editor') })
    const cancellable = message.status === 'pending' && (message.author_user_id === null ? access.manage : message.author_user_id === userId)
    // A message that failed when it was sent can be sent again, by whoever could have cancelled it; one that failed while planned is fixed at its cause.
    const remedy = message.status === 'failed' && message.message_id === null && isScheduledFailureCode(code)
      ? scheduledFailureRemedy({ ...message, error_code: code }) : null
    // Edit quick reply is offered above whenever there is one; any other fix for the cause joins it.
    const fix = remedy && remedy !== 'edit_automatic_message' && (message.author_user_id === null ? access.manage : message.author_user_id === userId) ? scheduledFailureFix(locale, slug, remedy, message) : undefined
    if (fix) controls.push({ ...label('scheduled-fix:' + id, fix.label, 'action'), action: link(fix.to, 'scheduled_fix') })
    const resendable = remedy === 'resend' && (message.author_user_id === null ? access.manage : message.author_user_id === userId)
    if (resendable) controls.push({ ...label('scheduled-resend:' + id, t('resend'), 'action'), action: { kind: 'submit', method: 'POST', endpoint: '/api/dashboard/scheduled-guest-messages/' + encodeURIComponent(id) + '/resend?' + new URLSearchParams({ org: slug }), body: {}, expect: { message: { id, status: 'sent' } }, failure: { title: platformText(locale, 'cms.not_sent'), unconfirmed: platformText(locale, 'cms.the_request_failed'), dismiss: platformText(locale, 'cms.dismiss') } } })
    if (cancellable) controls.push({ ...label('scheduled-cancel:' + id, t('cancel_scheduled_message'), 'action'), action: { kind: 'submit', method: 'POST', endpoint: '/api/dashboard/scheduled-guest-messages/' + encodeURIComponent(id) + '/cancel?' + new URLSearchParams({ org: slug }), body: {}, expect: { message: { id, status: 'cancelled' } }, failure: { title: platformText(locale, 'cms.the_request_could_not_be_cancelled'), unconfirmed: platformText(locale, 'cms.the_request_failed'), dismiss: platformText(locale, 'cms.dismiss') } } })
    if (controls.length) lines.push(group('row', 'scheduled-controls:' + id, 'controls', controls))
    lines.push({ kind: 'divider', id: 'scheduled-divider:' + id, style: 'divider' })
    const row = group('column', 'scheduled-message:' + id, 'scheduledEntry', lines)
    row.role = 'listitem'
    return row
  })
  const title = t('sent_and_upcoming')
  const body: Node[] = []
  body.push({ ...group('column', 'scheduled-list', 'list', items), role: 'list' })
  if (!items.length) body.push(group('column', 'scheduled-empty', 'center', [
    { kind: 'image', id: 'scheduled-empty-image', style: 'empty', url: '/images/empty-states/messages.webp' },
    label('scheduled-empty-title', t('no_scheduled_messages_yet'), 'bold'),
  ]))
  if (pagination.next_offset !== null) {
    const next = new URLSearchParams(scope)
    next.set('offset', String(pagination.next_offset))
    body.push({ ...label('scheduled-more', t('more_scheduled_messages'), 'action'), action: { kind: 'append', list_id: 'scheduled-list', control_id: 'scheduled-more', document: scheduledMessagesLink(slug, next).document } })
  }
  const heading: Node[] = [{ ...label('scheduled-title-text', title, 'pushedTitle'), role: 'heading' }]
  // A conversation's outbox closes to it, and the business's goes back to Messaging settings.
  const back_to = conversationId ? undefined : settingsBackTo(slug, url.searchParams.get('from_settings'))
  return { session_id: session.session.id, screen: { title, presentation: p, header_dismiss: true, ...back_to && { back_to }, layout: { styles, header: group('row', 'scheduled-header', 'headerLine', heading), body: group('column', 'scheduled-body', 'body', body) } } }
}

/** Creating or editing a quick reply, in Airbnb's two steps: its name and text, then what it is for and when it is sent. A business with nothing to book has the first alone. */
export async function readMessageTemplateForm(event: H3Event, slug: string, templateId: string, under?: { conversationId: string; mailbox?: ConversationMailbox }, fromSettings?: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const text = words(locale)
  const creating = templateId === 'new'
  const organizationScope = { sql: BATCH_VIEWER.organization }
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, [
    messageOfferingsQuery(organizationScope), ...(creating ? [] : [messageTemplateQuery(organizationScope, templateId), { query: `SELECT count(*) AS count FROM scheduled_guest_messages WHERE organization_id = ${organizationScope.sql} AND template_id = ? AND status = 'pending'`, params: [templateId] }]),
    // A quick reply edited from a conversation's list is the reader's only while they can see that conversation.
    ...(under ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, under.conversationId)] : []),
  ])
  const opener = under ? rows.at(-1)!.results[0] as ConversationAccessRow | undefined : undefined
  if (under && (!opener || opener.organization_id !== organization.id || opener.viewer_role !== 'member' || opener.kind === 'team')) conversationAccessDenied()
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  if (!access.manage) throw new HTTPError({ statusCode: 403, message: 'Only workspace managers can change quick replies', data: { code: 'MESSAGING_ROLE_REQUIRED' } })
  const offerings = readMessageOfferings(rows[0]!.results as MessageOfferingRow[]).offerings
  const template = creating ? null : messageTemplate(requireMessageTemplate(rows[1]!.results[0] as MessageTemplateRow | undefined))
  const stored = template?.schedule ?? null
  const path = '/api/dashboard/message-templates' + (creating ? '' : '/' + encodeURIComponent(templateId)) + '?' + new URLSearchParams({ org: slug })
  // It returns to the list it was opened from: under Messaging settings, or the conversation's Manage list.
  const returnTo = quickRepliesLink(slug, under ? { ...under, manage: true } : { inbox: inboxScreenFilters(new URLSearchParams(fromSettings)) }).to
  const remove = text('delete_template')
  const title = text(creating ? 'new_quick_reply' : 'edit_template')
  const field = (key: string, label: string, kind: CatalogField['kind'], value: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, value, kind, optional: false, ...extra })
  const vertical = organization.vertical
  const lodging = vertical === 'lodging'
  const writing = [
    // The message is written as it reads: its name as the heading, then its text.
    field('title', text('name'), 'text', template?.title ?? '', { canvas: 'heading', placeholder: text('name'), trim: true, max_length: 100 }),
    field('body', text('message'), 'textarea', template?.body ?? '', { canvas: 'body', placeholder: text('message'), trim: true, max_length: 5000, rows: 7,
      insertions: messageInsertions(vertical, locale) }),
  ]
  const common: CatalogScreenDocument = {
    // Saving an existing reply waits for a change.
    title, presentation: dashboardPresentation, save_label: text('save'), require_valid_save: true, ...!creating && { allow_unchanged: false }, fields: writing,
    rows: [],
    ...template && { footer_action: { id: 'delete', label: remove,
      action: { kind: 'request', label: remove, return_to: returnTo, requests: [{ path, method: 'DELETE', body: { version: template.version } }],
        // What the confirmation says follows whether it has sends waiting.
        confirm: { title: remove, detail: text(stored ? 'its_pending_messages_are_cancelled_messages_already_sent_stay_in_each_conversation' : 'deleting_quick_reply_help'), confirm_label: remove, cancel_label: text('cancel') } } } },
    commit: { kind: 'submit_request', path, method: creating ? 'POST' : 'PUT', base: { ...(template && { version: template.version }), ...(!stored && { schedule: null }) }, return_to: returnTo },
  }
  if (!offerings.length) return finishCatalogDocument(event, common)
  // Every home is chosen until the reader narrows them, as a reply with no schedule is for all of them; past what one schedule can name, the reader chooses.
  const every = offerings.length > SCHEDULE_LIMITS.offerings ? [] : offerings.map(offering => offering.id)
  const schedule = stored ?? { trigger: 'check_in' as const, offset_days: -1, local_time: '10:00', product_ids: every, channels: undefined }
  const choices = scheduleChoices(vertical, locale)
  const days = choices.days.map(({ value, ...names }) => ({ value: 'd:' + value, ...names, body: { 'schedule.offset_days': value } }))
  const hours = choices.hours.map(({ value, ...names }) => ({ value: 'h:' + value, ...names, body: { 'schedule.offset_hours': value } }))
  const today = days.findIndex(day => day.value === 'd:0')
  const custom = [{ field: 'quick_schedule', values: ['custom'] }]
  const aroundEvent = [...custom, { field: 'trigger', values: ['check_in', 'check_out'] }]
  const active = [{ field: 'quick_schedule', values: ['received', 'check_in', 'check_out', 'custom'] }]
  const presets = [
    { value: 'received', label: choices.triggers.find(choice => choice.value === 'booking_received')!.label, sets: { trigger: 'booking_received' },
      body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 5 } },
    ...([['check_in', '10:00'], ['check_out', '18:00']] as const).map(([trigger, local_time]) => ({ value: trigger,
      label: messageScheduleLabel({ trigger, offset_days: -1, local_time, product_ids: [] }, vertical, locale), sets: { trigger, timing: 'd:-1', 'schedule.local_time': local_time },
      body: { 'schedule.trigger': trigger, 'schedule.offset_days': -1, 'schedule.local_time': local_time } })),
  ]
  const selected = !stored ? 'none' : schedule.trigger === 'booking_received' && schedule.delay_minutes === 5 ? 'received'
    : 'offset_days' in schedule && schedule.offset_days === -1 && schedule.local_time === (schedule.trigger === 'check_in' ? '10:00' : '18:00') ? schedule.trigger : 'custom'
  const pending = template ? Number((rows[2]!.results[0] as { count: number }).count) : null
  const { footer_action, ...form } = common
  const scope = scheduleWords(vertical)
  const unscheduled = [{ field: 'quick_schedule', values: ['none'] }]
  const fields: CatalogField[] = [
      ...writing,
      field('quick_schedule', text('schedule_message'), 'radio', selected, {
        display_only: true, hide_label: true, ...(pending !== null && { per_choice: { field: 'quick_schedule', values: { none: { note: text('scheduled_sends_will_be_cancelled', { count: pending, value_1: pending }) } } } }),
        choices: [{ value: 'none', label: text('quick_reply_dont_schedule'), body: { schedule: null } }, ...presets, { value: 'custom', label: text('quick_reply_custom_schedule'), body: {} }],
      }),
      field('trigger', text('schedule_event'), 'select', messageScheduleTriggerValue(schedule), { choices: choices.triggers, visible_when: custom }),
      field('timing', text('when_to_send'), 'select', 'offset_hours' in schedule ? 'h:' + schedule.offset_hours : 'offset_days' in schedule ? 'd:' + schedule.offset_days : '', {
        choices: [...days.slice(0, today), ...hours, ...days.slice(today)], visible_when: aroundEvent,
      }),
      field('schedule.local_time', text('time'), 'time', 'offset_days' in schedule ? schedule.local_time ?? '' : '', {
        optional: true, omit_empty: true, placeholder: text('schedule_event_clock'), visible_when: [...aroundEvent, { field: 'timing', values: days.map(day => day.value) }],
      }),
      ...(lodging ? [field('schedule.send_if_booked_late', text('send_if_booked_late'), 'toggle', schedule.send_if_booked_late ? 'true' : 'false', {
        inline_toggle: true, visible_when: [{ field: 'quick_schedule', values: ['check_in', 'custom'] }, { field: 'trigger', values: ['check_in'] }],
      })] : []),
      field('schedule.product_ids', choices.scope, 'tags', '', {
        hide_label: true, values: [...schedule.product_ids], ...(lodging && { placeholder: text('search_homes') }), visible_when: active,
        ...every.length > 1 && { select_every: { all: text('select_all'), none: text('select_none') } },
        choices: offerings.map(offering => ({ value: offering.id, label: offering.name })),
      }),
      field('schedule.channels', text('booking_channels'), 'tags', '', {
        hide_label: true, values: schedule.channels ?? [], optional: true, empty_as_null: true, visible_when: active,
        choices: STAY_CHANNELS.map(value => ({ value, label: value === 'direct' ? text('direct_booking_channel') : STAY_CHANNEL_LABELS[value] })),
      }),
  ]
  const sentence = { fields: ['timing', 'trigger', 'schedule.local_time'],
    template: text('quick_schedule_sentence', { value_1: '{0}', value_2: '{1}', value_3: '{2}' }), locale,
    templates: [
      { field: 'quick_schedule', values: ['none'], template: text('quick_reply_not_scheduled') },
      ...presets.map(preset => ({ field: 'quick_schedule', values: [preset.value], template: preset.label })),
      { field: 'trigger', values: choices.triggers.filter(choice => choice.body['schedule.trigger'] === 'booking_received').map(choice => choice.value), template: '{1}' },
      ...[{ field: 'timing', values: hours.map(hour => hour.value) }, { field: 'schedule.local_time', values: [''] }]
        .map(rule => ({ ...rule, template: text('quick_schedule_relative_sentence', { value_1: '{0}', value_2: '{1}' }) })),
    ] }
  return finishCatalogDocument(event, { ...form, fields, steps_beside: true, steps: [
    { id: 'edit', title, progress: '', next_label: text('next'), fields: writing.map(item => item.key) },
    { id: 'review', title: text('review_template'), progress: '', fields: fields.map(item => item.key), ...footer_action && { footer_action },
      review: { edit_label: text('edit'), apply_label: text('apply'), cancel_label: text('cancel'), close_label: text('close'), rows: [
        { id: 'template', label: text('quick_reply'), step: 'edit', value: { field: 'title' } },
        // Which homes and channels a reply is for is part of its schedule: without one it is for all of them.
        { id: 'offerings', label: text(`schedule_${scope}_choose`), value: { field: 'schedule.product_ids', count: text('value_1_selected', { value_1: '{count}' }) },
          sheet: { title: text(`schedule_${scope}_choose`), fields: ['schedule.product_ids'] },
          fixed: { when: unscheduled, value: text('value_1_selected', { value_1: offerings.length }) } },
        { id: 'channels', label: text('booking_channels'), value: { field: 'schedule.channels', empty: text('all_channels') },
          sheet: { title: text('booking_channels'), fields: ['schedule.channels'] }, fixed: { when: unscheduled, value: text('all_channels') } },
        { id: 'schedule', label: text('scheduled_for'), value: { sentence },
          sheet: { title: text('schedule_message'), note: text(`schedule_${scope}_zone`), fields: ['quick_schedule', 'trigger', 'timing', 'schedule.local_time', 'schedule.send_if_booked_late'] } },
      ] } },
  ] })
}
