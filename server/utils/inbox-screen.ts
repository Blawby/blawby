import { sendFailureSentence } from '~/server/domain/guest-threads/inbox'
import { HTTPError, type H3Event } from 'nitro'
import { dashboardBackTo, childAddress } from '~/shared/dashboard-route'
import { conversationDestination, conversationReservationPath } from '~/shared/messages-contract'
import type { DashboardLayout, DashboardLayoutNode as Node, DashboardLayoutAction as Action, LayoutScreen } from '~/shared/dashboard-layout'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { platformText } from '~/shared/platform-locales'
import { integrationDefinition } from '~/shared/integrations'
import { applicationLocale, sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { INBOX_FILTER_KEYS, conversationListEndpoint, conversationPath, scheduledMessagesLink, quickRepliesLink, inboxFilterQuery, inboxScreenFilters, inboxScreenLink, messagingSettingsLink, type ConversationMailbox, type InboxScreenQuery } from '~/shared/inbox-screen'
import type { InboxListPage, InboxRow } from '~/server/domain/guest-threads/types'
import { messageTemplate, messageTemplateQuery, messageOfferingCountQuery, messageOfferingsQuery, prepareMessageTemplates, readMessageOfferings, requireMessageTemplate, type MessageTemplateRow, type MessageOfferingRow } from '~/server/domain/guest-messaging'
import { conversationMessageVariablesQuery, GUEST_MESSAGE_VARIABLE_GROUPS, GUEST_MESSAGE_VARIABLES, guestMessageInsertions, guestMessageVariableLabel, messageHomesQuery, offersGuestMessageVariable, unsetHomeVariables, previewGuestMessage, scheduledGuestMessageText, type ConversationMessageVariablesRow, type GuestMessageVariable, type MessageHomeRow } from '~/server/domain/guest-message-variables'
import { STAY_CHANNELS, STAY_CHANNEL_LABELS, stayChannelBadge } from '~/shared/stay-channels'
import { isScheduledCancellationCode, isSocialReplySchedule, SCHEDULE_LIMITS, SOCIAL_REPLY_PROVIDERS, scheduledCancellationReason, parseMessageListQuery, type BookingMessageSchedule, type SocialReplyProvider } from '~/server/domain/guest-message-schedule'
import { prepareScheduledGuestMessages } from '~/server/domain/guest-messaging'
import { conversationAccessDenied, conversationAccessQuery, type ConversationAccessRow } from '~/server/domain/conversations'
import { messageScheduleLabel, messageScheduleTriggerValue, scheduleChoices, scheduleWords } from '~/server/utils/message-schedule-presentation'
import { stayAccessFor } from '~/server/domain/stays'
import { defaultInboxFilter, openingFilterQuery, prepareInboxRead } from '~/server/domain/guest-threads/repository'
import { cloudflareEnv } from '~/server/utils/api-response'
import { getAuthSession, dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { type BatchQuery, executeBatch, withCte } from '~/server/db'
import { BATCH_VIEWER, bookingOperationsScope, memberAccessPrincipal, withViewer } from '~/server/utils/member-access'
import { readDashboardMemberResources, readMemberPane, type MemberPane } from '~/server/utils/dashboard-context'
import { finishCatalogDocument } from '~/server/utils/catalog-document'
import { guestThreadListPage, parseGuestThreadListQuery } from '~/server/utils/dashboard-guest-threads'
import { todayIllustration } from '~/server/utils/today-illustration'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { messageDayWords } from '~/server/domain/guest-threads/presentation'
import { threadScreenPane } from '~/server/utils/thread-screen'
import { formatTimestampWithZone } from '~/utils/timezone'
import { requestNow } from '~/server/utils/request-scope'
import { listSearch, listToolbarStyles } from './list-toolbar'

const bad = (reason: string) => new HTTPError({ statusCode: 400, statusMessage: reason })
/** A path segment as written; a malformed escape is a bad link, as any other part of it. */
function decoded(segment: string, reason: string): string {
  try { return decodeURIComponent(segment) } catch (cause) { if (cause instanceof URIError) throw bad(reason); throw cause }
}
type Scope = { slug: string; vertical: string | null; /** The filter chosen while the address names none. */ filter: string; /** The conversation it is beside, opened by its address. */ beside?: string }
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
  const { view: _view, org, search, settings, from_settings, conversation_id, ...params } = filters
  if (org !== undefined && (typeof org !== 'string' || !org.trim())) throw bad('Choose a workspace')
  if (search !== undefined && search !== '1') throw bad('Invalid search mode')
  if (from_settings !== undefined && (typeof from_settings !== 'string' || params.mailbox !== 'past' && params.mailbox !== 'blocked' || org === undefined)) throw bad('Only a workspace’s Past conversations and blocked guests open from its settings')
  const allowed = ['mailbox', 'q', 'kind', 'unread', 'location_id', 'limit', 'offset']
  if (Object.keys(params).some(key => !allowed.includes(key))) throw bad('Invalid mailbox filter')
  if (conversation_id !== undefined && (typeof conversation_id !== 'string' || !conversation_id || org === undefined || params.q !== undefined || params.mailbox === 'blocked')) throw bad('Only a workspace’s own list opens beside a conversation')
  const parsed = parseGuestThreadListQuery({ limit: '15', ...params })
  if (settings !== undefined) {
    if (settings !== '1' && settings !== 'suggested-replies' || typeof org !== 'string') throw bad('Messaging settings require a workspace')
    const pane: MemberPane<InboxDocument> = { slug: org, statements: [], read: async ({ organization, session }) => ({
      screen: settings === '1' ? messagingSettings(organization.slug, organization.vertical, applicationLocale(event), inboxFilterQuery(organization.slug, { ...params, search }), await bookingOperationsScope(organization) !== null)
        : suggestedRepliesSetting(organization.vertical, applicationLocale(event)), session_id: session.session.id,
    }) }
    return { pane }
  }
  if (org === undefined && (parsed.locationId || parsed.kind || parsed.mailbox === 'blocked')) throw bad('That filter requires a workspace')
  const values = Object.fromEntries(Object.entries({ ...params, search, from_settings }).filter(([,value]) => value !== undefined)) as InboxScreenQuery
  if (parsed.unreadOnly) values.unread = '1'
  else delete values.unread
  if (org === undefined) delete values.kind
  if (parsed.q) values.q = parsed.q
  const options = { ...parsed, locale: applicationLocale(event), includeSentAt: true, includeSortKey: true, includeReservation: true, limit: (parsed.limit ?? 100) + 1, mailbox: parsed.q ? null : (parsed.mailbox ?? 'current' as const) }
  if (typeof org !== 'string') return { pane: undefined, parsed, values, options }
  // A filter narrows the list; a search looks through every conversation the reader can see. An address that names no filter opens on the reader's own.
  const beside = conversation_id as string | undefined
  const filter = values.kind === undefined && values.mailbox !== 'blocked' ? openingFilterQuery(beside) : undefined
  if (parsed.q) Object.assign(options, { kind: null, unreadOnly: false })
  else if (filter) Object.assign(options, { kind: { filter } })
  const plan = prepareInboxRead({ sql: BATCH_VIEWER.organization }, options, { sql: BATCH_VIEWER.user }, requestNow(event), beside)
  const pane: MemberPane<InboxDocument> = { slug: org, statements: [...plan.queries, ...beside && filter ? [filter] : []],
    read: async ({ rows, userId, organization, session }) => {
      const inbox = plan.read(rows, userId)
      const page = guestThreadListPage(inbox, parsed)
      if (inbox.beside) page.threads = withOpenConversation(page.threads, inbox.beside, page.pagination.offset)
      const own = defaultInboxFilter(organization.role)
      const chosen = beside && filter ? (rows[plan.queries.length]!.results[0] as { filter: string }).filter : values.kind
      return { screen: inboxScreen({ slug: organization.slug, vertical: organization.vertical, filter: own, beside }, { ...values, kind: chosen === own ? undefined : chosen }, page, applicationLocale(event)), has_unread: page.has_unread, session_id: session.session.id }
    },
    // The first conversation opens beside the list, and what it opens beside it: each reads the list's first row, as the CTE `opened`, in the
    // list's batch.
    opens: () => fromOpened(threadScreenPane(event, org, { query: '(SELECT id FROM opened)' }, new URLSearchParams({ org, ...values.mailbox === 'past' || values.mailbox === 'blocked' ? { mailbox: values.mailbox } : {} }))) }
  const fromOpened = ({ opens, ...chosen }: MemberPane): MemberPane => ({ ...chosen,
    statements: chosen.statements.map(statement => statement.query.includes('FROM opened') ? withCte('opened', plan.first, statement) : statement),
    opens: typeof opens === 'function' ? () => fromOpened(opens()) : opens })
  return { pane }
}

/** The open conversation at its date in the page beside it. One older than the page ends it, until the page that reaches its date moves it there. */
function withOpenConversation(threads: InboxRow[], open: InboxRow, offset: number): InboxRow[] {
  if (threads.some(thread => thread.id === open.id)) return threads
  const older = threads.findIndex(thread => thread.last_message_at! < open.last_message_at!)
  if (older === 0 && offset > 0) return threads
  return threads.toSpliced(older < 0 ? threads.length : older, 0, open)
}

const p = dashboardPresentation
const wideText = { font_size: p.value_size, line_height: 24 }
const styles: DashboardLayout['styles'] = {
    ...listToolbarStyles,
    icon: listToolbarStyles.searchIcon,
    headerLine: { fill_width: true, gap: p.gap, align: 'center', padding_x: p.card_padding, padding_y: p.gap },
    grow: { grow: true, gap: 2 }, statusLine: { fill_width: true, justify: 'between', align: 'start', gap: p.gap },
    scheduledEntry: { fill_width: true, align: 'stretch', padding_y: p.gap, gap: p.gap / 2 }, divider: { fill_width: true }, controls: { fill_width: true, align: 'center', wrap: true, gap: p.gap / 2 },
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
    body: { fill_width: true, align: 'stretch', padding_x: p.card_padding, padding_y: p.gap, gap: p.gap },
    list: { fill_width: true, align: 'stretch' },
    section: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, padding_y: p.gap }, thread: { grow: true, min_height: 68, padding_y: 8, gap: p.gap, align: 'center' },
    // A home's photo is a rounded square, as Airbnb's; a person's initial stays a circle.
    photo: { width: 56, height: 56, radius: 12, image_fit: 'cover' },
    job_art: { width: 56, height: 56, image_fit: 'contain' },
    support_logo: { width: 56, height: 56, radius: 28, image_fit: 'cover' },
    avatar: { width: 56, height: 56, radius: 28, align: 'center', justify: 'center', background: 'card', border_width: 1, border_color: 'border' },
    avatarLetter: { text_align: 'center', foreground: 'text', font_family: 'Jost', font_size: 18, font_weight: 600, line_height: 24 },
    unread: { width: 8, height: 8, radius: 4, background: 'accent' }, read: { width: 8, height: 8 },
    not_delivered: { width: 22, height: 22, radius: 11, background: 'error', align: 'center', justify: 'center', border_width: 2, border_color: 'background', overlay: 'top_end' },
    not_delivered_mark: { foreground: 'background', font_family: 'Poppins', font_weight: 700, font_size: 14, line_height: 18, text_align: 'center' },
    // The avatar's frame lets the channel's mark sit over its corner, as Vue's InboxAvatar.
    avatar_frame: { grow: false, width: 56, height: 56 }, channel_mark: { width: 22, height: 22, radius: 11, border_width: 2, border_color: 'background', overlay: 'bottom_end' },
    empty: { width: 112, height: 112, image_fit: 'contain' }, center: { fill_width: true, align: 'center', gap: p.gap },
    // A pushed level's compact title, one line between Back and its actions.
    besideTitle: { foreground: 'text', font_family: 'Jost', font_weight: 700, font_size: 26, line_height: 32, text_align: 'center' },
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
    create: { background: 'text', height: 56, padding_x: 24, gap: 8, justify: 'center', align: 'center', radius: 28, shadow: { blur: p.shadow_radius, offset_y: p.shadow_offset_y, opacity: p.shadow_opacity } },
    createIcon: { width: 18, height: 18, foreground: 'background' }, createLabel: { foreground: 'background', font_family: 'Poppins', font_weight: 600, font_size: 16, line_height: 24 },
  }
/** Back to Messaging settings, over the inbox as it was filtered when they opened the page. */
const settingsBackTo = (slug: string, inbox?: string | null) => dashboardBackTo(slug, messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(inbox ?? ''))).to)

/** `inbox` is the inbox's filters behind the panel, which each page it opens gives back. */
function messagingSettings(slug: string, vertical: string | null, locale: string, inbox: string, canReadScheduled: boolean): LayoutScreen {
  const t = words(locale)
  const title = t('messaging_settings')
  // Each place the settings open is a row with its picture and a chevron, as Airbnb's Messaging settings.
  const entry = (id: string, text: string, icon: string, symbol: string, action: Link): Node => ({ ...group('row', 'messaging-' + id, 'settingRow', [
    { kind: 'icon', id: 'messaging-icon-' + id, style: 'icon', icon, symbol },
    label('messaging-label-' + id, text, 'settingLabel'),
    { kind: 'icon', id: 'messaging-chevron-' + id, style: 'chevron', icon: 'i-lucide-chevron-right', symbol: 'chevron.right' },
  ]), accessibility_label: text, action })
  const links: Node[] = [
    ...canReadScheduled ? [entry('quick-replies', t('manage_quick_replies'), 'i-lucide-message-square-text', 'text.bubble', { kind: 'route', presentation: 'page', ...quickRepliesLink(slug, { inbox: inboxScreenFilters(new URLSearchParams(inbox)) }) })] : [],
    entry('suggestions', t('suggested_replies'), 'i-lucide-sparkles', 'sparkles', { kind: 'route', presentation: 'page', ...messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(inbox)), 'suggested-replies') }),
    entry('past', t('past_conversations'), 'i-lucide-archive', 'archivebox', { kind: 'route', presentation: 'page', ...inboxScreenLink(slug, { mailbox: 'past', from_settings: inbox }) }),
    ...canReadScheduled ? [entry('scheduled', t('sent_and_upcoming'), 'i-lucide-send', 'paperplane', link(scheduledMessagesLink(slug, new URLSearchParams(inbox && { from_settings: inbox })).to, 'scheduled_messages'))] : [],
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
  const { toggle, field } = listSearch('inbox-search', t('search_messages'), t('close_search'), search,
    searchOpen ? { query: values.q ?? '', action: target({ search: '1', q: undefined }) } : undefined)
  // Past conversations and blocked guests are pages under Messages: a compact title on one line and the shared Back. Past is searched and filtered as the inbox is; Blocked is a plain list.
  // Back stands beside the title alone, so the search field and the filters start the body.
  const pushed = !current
  const headerLine: Node[] = [{ ...label('inbox-title', title, pushed ? 'pushedTitle' : 'heading'), role: 'heading' }]
  if (!blocked) headerLine.push(toggle)
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-settings', style: 'icon', icon: 'i-lucide-settings', symbol: 'gearshape',
    accessibility_label: t('messaging_settings'), action: { kind: 'route', presentation: 'page', ...messagingSettingsLink(scope.slug, { ...values, offset: undefined }) } })
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-compose', style: 'icon', icon: 'i-lucide-square-pen', symbol: 'square.and.pencil', accessibility_label: t('message_your_team'), action: link(base + '/new', 'message_team') })
  const header = [group('row', 'inbox-heading', 'line', headerLine)]
  if (field) header.push(field)
  if (scope && !blocked) {
    const kinds = [{ label: t('all'), value: 'all' }, { label: scope.vertical === 'agency' ? copy!.guestsLabel : t(scope.vertical === 'service' ? 'clients' : 'guests_mailbox'), value: 'guests' },
      { label: t('support'), value: 'support' }, { label: t('team'), value: 'team' }, { label: t('jobs'), value: 'jobs' }]
    // Choosing All clears Unread too; a kind keeps Unread beside it.
    const filter = ({value, label: name}: typeof kinds[number]) => {
      const chosen = value === (values.kind ?? scope.filter) && (value !== 'all' || values.unread !== '1')
      return { ...label('inbox-filter-' + value, name, chosen ? 'selected' : 'action'), selected: chosen, action: target({ kind: value === scope.filter ? undefined : value, ...value === 'all' && { unread: undefined } }) }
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
    const path = list + '/' + encodeURIComponent(id)
    const address = path + (listQuery ? '?' + listQuery : '')
    const destination = conversationDestination(address, thread.booking_id ? conversationReservationPath(path, scope ? thread.booking_id : null) : undefined)
    const open: Link = { ...link(destination, thread.kind === 'team' ? 'team_conversation' : 'guest-conversation'), query: {conversation_id: id} }
    const actionBase = '/api/messages/' + encodeURIComponent(id)
    // Every conversation keeps Airbnb's order: the home and dates with the time, the bold title, then the preview.
    // A business reads a guest conversation's notice headed "Blawby update", as Airbnb heads its own. A job's notice is said by its row's picture and
    // title, and a guest's own list says the business's by its title.
    const from = thread.preview_notice && (thread.kind === 'team' || !scope) ? null : thread.preview_from
    // Owed work is said in place of the last message, as Airbnb's Priority row says "Add note for guest request".
    const said = thread.owed ?? [from, thread.preview].filter(Boolean).join(': ')
    const preview = said ? [label('inbox-preview:' + id, said, thread.unread ? 'preview_unread' : 'preview')] : []
    const home = thread.home === thread.title ? null : thread.home
    const about = [...home ? [label('inbox-home:' + id, home, 'row_home')] : [], ...thread.when ? [label('inbox-when:' + id, home ? '· ' + thread.when : thread.when, 'row_time')] : []]
    const name = label('inbox-name:' + id, thread.title, 'title')
    const sentAt: Node = { kind: 'text', id: 'inbox-time:' + id, style: 'row_time', local_timestamp: { at: thread.sent_at!, locale, words: messageDayWords(locale) } }
    const summary: Node[] = about.length ? [group('row', 'inbox-dates:' + id, 'statusLine', [group('row', 'inbox-about:' + id, 'about', about), sentAt]), name, ...preview]
      : [group('row', 'inbox-dates:' + id, 'statusLine', [{ ...name, style: 'titleLine' }, sentAt]), ...preview]
    const initial = group('column', 'inbox-initial:' + id, 'avatar', [
      label('inbox-initial-text:' + id, thread.avatar_initial, 'avatarLetter'),
    ])
    // Airbnb Support is Airbnb writing, so its logo is the whole avatar; a help-page case in the same filter is its sender's and keeps theirs.
    const airbnbSupport = thread.kind === 'support' && thread.channel === 'airbnb'
    const portrait: Node = airbnbSupport ? { kind: 'image', id: 'inbox-photo:' + id, url: stayChannelBadge('airbnb'), accessibility_label: thread.title, style: 'support_logo', children: [initial] }
      : thread.image_url
      ? { kind: 'image', id: 'inbox-photo:' + id, url: thread.image_url, accessibility_label: thread.home ?? thread.title, style: 'photo', children: [initial] }
      : thread.job_icon ? { kind: 'image', id: 'inbox-photo:' + id, url: todayIllustration[thread.job_icon], accessibility_label: thread.home ?? thread.title, style: 'job_art' }
      : initial
    // Where a guest wrote from: Airbnb's or Blawby's mark on the avatar's corner, as Vue's InboxAvatar; Instagram and Facebook are named under the name.
    const marked = !airbnbSupport && thread.kind !== 'team' && (thread.channel === 'airbnb' || thread.channel === 'direct')
    if (thread.kind !== 'team' && !airbnbSupport && !marked && !thread.image_url) summary.push(label('inbox-channel:' + id, { instagram: 'Instagram', facebook: 'Facebook' }[thread.channel as 'instagram' | 'facebook'], 'detail'))
    // A message that was not delivered marks the row with "!" on its picture's corner, as iOS Messages marks the conversation.
    const notDelivered = platformText(locale, 'cms_metadata.messages.not_delivered')
    const avatar = group('column', 'inbox-avatar:' + id, 'avatar_frame', [portrait,
      ...thread.not_delivered ? [{ ...group('column', 'inbox-not-delivered:' + id, 'not_delivered', [label('inbox-not-delivered-mark:' + id, '!', 'not_delivered_mark')]), accessibility_label: notDelivered }] : [],
      ...marked ? [{ kind: 'image' as const, id: 'inbox-channel-mark:' + id, url: stayChannelBadge(thread.channel as 'airbnb' | 'direct'), style: 'channel_mark', accessibility_label: thread.channel === 'airbnb' ? STAY_CHANNEL_LABELS.airbnb : t('insights_direct') }] : []])
    // Airbnb's unread dot before the row; a read row keeps its place.
    const content: Node = { ...group('row', 'inbox-open:' + id, 'thread', [
      group('column', 'inbox-unread:' + id, thread.unread ? 'unread' : 'read', []),
      avatar,
      group('column', 'inbox-summary:' + id, 'grow', summary),
    ]), accessibility_label: [thread.unread ? t('value_1_unread', { value_1: thread.title }) : thread.title, thread.not_delivered ? notDelivered : null].filter(Boolean).join(', '), action: open }
    const row = group('row', 'inbox-thread:' + id, 'line', [content])
    row.role = 'listitem'
    const archived = current && !values.q && !thread.can_restore
    const options: NonNullable<Node['options']> = [
      // A conversation with nothing from someone else for this reader (a job addressed to its cleaner) has nothing to mark.
      ...(thread.unread || thread.markable ? [{ label: t(thread.unread ? 'mark_as_read' : 'mark_as_unread'), icon: thread.unread ? 'i-lucide-mail-open' : 'i-lucide-mail-plus', symbol: thread.unread ? 'envelope.open' : 'envelope.badge',
        action: { kind: 'submit' as const, method: 'POST' as const, endpoint: actionBase + (thread.unread ? '/read' : '/unread'), body: {}, expect: {read:thread.unread}, failure } }] : []),
      ...(thread.not_delivered ? [{ label: t('dismiss'), icon: 'i-lucide-circle-x', symbol: 'xmark.circle',
        action: { kind: 'submit' as const, method: 'POST' as const, endpoint: actionBase + '/dismiss-not-delivered', body: {}, expect: { not_delivered: false }, failure } }] : []),
      ...(archived || thread.can_restore ? [{
        label: t(archived ? 'archive' : 'move_to_messages'), icon: archived ? 'i-lucide-archive' : 'i-lucide-folder-input',
        symbol: archived ? 'archivebox' : 'tray.and.arrow.up',
        action: {kind:'submit' as const, method:'POST' as const, endpoint:actionBase + '/archive', body:{archived}, expect:{archived}, failure},
      }] : []),
    ]
    if (scope && options.length) row.children!.push({ kind: 'menu', id: 'inbox-actions:' + id, icon: 'i-lucide-ellipsis', symbol: 'ellipsis',
      accessibility_label: t('actions_for_value_1', { value_1: thread.title }), style: 'action', options })
    return row
  })
  // Conversations that owe work come first under Priority, then the rest under Recent, as Airbnb's host inbox; a page loaded below the first adds to Recent.
  const owed = threads.filter((_, at) => page.threads[at]!.owed)
  const recent = threads.filter((_, at) => !page.threads[at]!.owed)
  const listed = owed.length && values.offset === undefined
    ? [label('inbox-priority', t('priority'), 'section'), ...owed, ...recent.length ? [label('inbox-recent', t('recent'), 'section'), ...recent] : []]
    : threads
  const body: Node[] = [{...group('column','inbox-list','list',listed), role:'list'}]
  if (!threads.length) {
    const kind = ['support', 'jobs', 'team'].find(value => value === values.kind)
    const filtered = Boolean(values.q || kind || values.unread === '1')
    // A chosen filter names itself when it holds nothing, as Airbnb's Messages: Unread, then the kind.
    const kindLabel = kind ? t(kind === 'support' ? 'support' : kind === 'jobs' ? 'jobs' : 'team') : null
    const empty = blocked ? t('no_blocked_value_1', { value_1: copy!.guestsLabelPlural }) : values.q ? t('no_results_for_value_1', { value_1: values.q })
      : values.unread === '1' ? t('no_unread_messages') : kindLabel ? t('nothing_in_value_1', { value_1: kindLabel }) : t('no_conversations_yet')
    const detail = values.q ? null : values.unread === '1' ? t('you_have_read_every_conversation') : filtered ? null : values.mailbox === 'past' ? t('conversations_move_here_when_you_archive_them_or_30_days_after')
      : values.mailbox === 'blocked' ? scope?.vertical === 'service' || scope?.vertical === 'agency' ? null : t('guests_you_block_appear_here_until_you_unblock_them') : copy ? t('when_a_value_1_writes_the_conversation_appears_here', { value_1: copy.guestLabel }) : t('your_conversations_with_businesses_will_appear_here')
    body.push(group('column','inbox-empty','center',[{kind:'image', id:'inbox-empty-image', style:'empty',url: filtered ? '/images/empty-states/search-empty.webp' : '/images/empty-states/messages.webp'}, label('inbox-empty-title',empty,'bold'), ...(detail ? [label('inbox-empty-detail',detail,'detail')] : [])]))
  }
  if (page.pagination.has_more && page.pagination.next_offset !== null) {
    const next = {...values,offset:String(page.pagination.next_offset)}
    body.push({...label('inbox-more',t('load_more_conversations'),'action'), action:{kind:'append', list_id:'inbox-list',control_id:'inbox-more',
      document: scope?.beside ? { kind: 'layout', endpoint: conversationListEndpoint(scope.slug, scope.beside, next) } : inboxScreenLink(slug,next).document}})
  }
  if (!values.q && current) body.push({...label('inbox-mailbox',t('past_conversations'),'action'),action:target({mailbox:'past'})})
  const first = listed.find(row => row.role === 'listitem')?.children?.[0]?.action
  // The first visible conversation is the reader's likely next screen.
  const read_ahead = first?.kind === 'route' ? [first.to] : []
  return { title, read_ahead, ...(first?.kind === 'route' ? { auto_open: first.to } : {}), ...pushed && { header_dismiss: true as const },
    // Blocked is opened from Messaging settings alone; Past also from the inbox's foot, whose Back is its route's.
    ...slug !== null && (values.mailbox === 'blocked' || values.from_settings !== undefined) && { back_to: settingsBackTo(slug, values.from_settings) }, presentation:p, layout:{styles, header:group('column','inbox-header','header',pushed ? header.slice(0, 1) : header),body:group('column','inbox-body','body',pushed ? [...header.slice(1), ...body] : body)} }
}

/** Airbnb's "Add details" for this business: the most used first, then each detail under what it is about. */
function messageInsertions(vertical: string | null, homes: MessageHomeRow[], locale: string): NonNullable<CatalogField['insertions']> {
  const text = words(locale)
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const agency = vertical === 'agency'
  const unset = new Map(unsetHomeVariables(GUEST_MESSAGE_VARIABLES, homes).map(entry => [entry.key, text('detail_unset_on_homes', { count: entry.homes.length })]))
  const group = (label: string, keys: readonly GuestMessageVariable[]) => ({ label: text(label), choices: keys.filter(key => offersGuestMessageVariable(vertical, key))
    .map(key => ({ label: guestMessageVariableLabel(vertical, key, locale), value: `{{${key}}}`, ...unset.has(key) && { note: unset.get(key)! } })) })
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
    const count = (template.schedule && isSocialReplySchedule(template.schedule) ? integrationDefinition(template.schedule.provider, locale).name
      : t(`schedule_${scope}_scope_count`, { count: template.schedule?.product_ids.length ?? offered })) + ' · '
    const schedule: Node | null = template.schedule ? label(id, count + (isSocialReplySchedule(template.schedule) ? '' : t('scheduled') + ' · ') + messageScheduleLabel(template.schedule, organization.vertical, locale), 'coverage')
      : offered ? label(id, count + t('quick_reply_not_scheduled'), 'coverage') : null
    return { ...group('column', 'quick-reply:' + template.id, 'card', [
      label('quick-reply-name:' + template.id, template.title, 'card_title'),
      { ...label('quick-reply-body:' + template.id, template.body, 'preview_line'), insertions: guestMessageInsertions(template.body, key => guestMessageVariableLabel(organization.vertical, key, locale)) },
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
  const body: Node[] = [{ ...group('column', 'quick-replies-list', conversationId ? 'list' : 'cards', templates.map(conversationId ? choice : card)), role: 'list' }]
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
    ]) },
    layout: { styles, header: group('row', 'quick-replies-header', 'headerLine', heading), body: group('column', 'quick-replies-body', 'body', body) } } }
}

const scheduledStatus = { pending: 'cms.scheduled', sending: 'cms_metadata.messages.sending', sent: 'cms_metadata.messages.sent', failed: 'cms.failed', cancelled: 'cms.cancelled', skipped: 'cms.skipped' } as const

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
    const failing = message.status === 'failed'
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
    if (failing) lines.push(label('scheduled-reason:' + id, sendFailureSentence(locale, code), 'detail'))
    const controls: Node[] = []
    if (!conversationId && message.conversation_id) {
      const path = base + '/' + encodeURIComponent(message.conversation_id)
      const to = conversationDestination(path, message.readable_booking_id ? conversationReservationPath(path, message.readable_booking_id) : undefined)
      controls.push({ ...label('scheduled-open:' + id, t('open_conversation'), 'action'), action: link(to, 'conversation') })
    }
    if (access.manage && message.template_id) controls.push({ ...label('scheduled-edit:' + id, t('edit_quick_reply'), 'action'), action: link(quickRepliesLink(slug).to + '/' + encodeURIComponent(message.template_id), 'quick_reply_editor') })
    const cancellable = message.status === 'pending' && (message.author_user_id === null ? access.manage : message.author_user_id === userId)
    // A message that failed before reaching its conversation can be sent again, by whoever could have cancelled it.
    const resendable = failing && message.message_id === null && message.conversation_id !== null && (message.author_user_id === null ? access.manage : message.author_user_id === userId)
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
    messageOfferingsQuery(organizationScope), messageHomesQuery(organizationScope), ...(creating ? [] : [messageTemplateQuery(organizationScope, templateId), { query: `SELECT count(*) AS count FROM scheduled_guest_messages WHERE organization_id = ${organizationScope.sql} AND template_id = ? AND status = 'pending'`, params: [templateId] }]),
    // The Instagram account and Facebook Page an automatic reply can answer on.
    { query: `SELECT provider, target_id, target_name FROM organization_integrations WHERE organization_id = ${organizationScope.sql} AND target_id IS NOT NULL AND provider IN (SELECT value FROM json_each(?)) ORDER BY provider`, params: [JSON.stringify(SOCIAL_REPLY_PROVIDERS)] },
    // A quick reply edited from a conversation's list is the reader's only while they can see that conversation.
    ...(under ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, under.conversationId)] : []),
  ])
  const opener = under ? rows.at(-1)!.results[0] as ConversationAccessRow | undefined : undefined
  if (under && (!opener || opener.organization_id !== organization.id || opener.viewer_role !== 'member' || opener.kind === 'team')) conversationAccessDenied()
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  if (!access.manage) throw new HTTPError({ statusCode: 403, message: 'Only workspace managers can change quick replies', data: { code: 'MESSAGING_ROLE_REQUIRED' } })
  const offerings = readMessageOfferings(rows[0]!.results as MessageOfferingRow[]).offerings
  const template = creating ? null : messageTemplate(requireMessageTemplate(rows[2]!.results[0] as MessageTemplateRow | undefined))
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
      insertions: messageInsertions(vertical, rows[1]!.results as MessageHomeRow[], locale) }),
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
  const connected = rows[creating ? 2 : 4]!.results as { provider: SocialReplyProvider; target_id: string; target_name: string }[]
  const social = stored && isSocialReplySchedule(stored) ? stored : null
  const connectedSelection = connected.find(({ provider, target_id }) => social?.provider === provider && social.target_id === target_id)
  const socialEditor = Boolean(connected.length || social)
  if (!offerings.length && !socialEditor) return finishCatalogDocument(event, common)
  const booking = stored && !isSocialReplySchedule(stored) ? stored : null
  // Every home is chosen until the reader narrows them, as a reply with no schedule is for all of them; past what one schedule can name, the reader chooses.
  const every = offerings.length > SCHEDULE_LIMITS.offerings ? [] : offerings.map(offering => offering.id)
  const schedule: BookingMessageSchedule = booking ?? { trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: every }
  const choices = scheduleChoices(vertical, locale)
  const days = choices.days.map(({ value, ...names }) => ({ value: 'd:' + value, ...names, body: { 'schedule.offset_days': value } }))
  const hours = choices.hours.map(({ value, ...names }) => ({ value: 'h:' + value, ...names, body: { 'schedule.offset_hours': value } }))
  const today = days.findIndex(day => day.value === 'd:0')
  const custom = [{ field: 'quick_schedule', values: ['custom'] }]
  const aroundEvent = [...custom, { field: 'trigger', values: ['check_in', 'check_out'] }]
  const bookingChoices = offerings.length ? ['received', 'check_in', 'check_out', 'custom'] : []
  const socialChoices = connected.length ? ['comment', 'first_message'] : social ? [social.trigger] : []
  const socialOnly = [{ field: 'quick_schedule', values: socialChoices }]
  const bookingReview = [{ field: 'quick_schedule', values: ['none', ...bookingChoices] }]
  const active = [{ field: 'quick_schedule', values: bookingChoices }]
  const commenting = [{ field: 'quick_schedule', values: ['comment'] }]
  const presets = offerings.length ? [
    { value: 'received', label: choices.triggers.find(choice => choice.value === 'booking_received')!.label, sets: { trigger: 'booking_received' },
      body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 5 } },
    ...([['check_in', '10:00'], ['check_out', '18:00']] as const).map(([trigger, local_time]) => ({ value: trigger,
      label: messageScheduleLabel({ trigger, offset_days: -1, local_time, product_ids: [] }, vertical, locale), sets: { trigger, timing: 'd:-1', 'schedule.local_time': local_time },
      body: { 'schedule.trigger': trigger, 'schedule.offset_days': -1, 'schedule.local_time': local_time } })),
  ] : []
  const answers = [
    { value: 'comment', label: text('reply_to_comments'), body: { 'schedule.trigger': 'comment' } },
    { value: 'first_message', label: text('reply_to_first_messages'), body: { 'schedule.trigger': 'first_message' } },
  ].filter(({ value }) => socialChoices.includes(value))
  const selected = !stored ? 'none' : social ? social.trigger : schedule.trigger === 'booking_received' && schedule.delay_minutes === 5 ? 'received'
    : 'offset_days' in schedule && schedule.offset_days === -1 && schedule.local_time === (schedule.trigger === 'check_in' ? '10:00' : '18:00') ? schedule.trigger : 'custom'
  const pending = template ? Number((rows[3]!.results[0] as { count: number }).count) : null
  const { footer_action, ...form } = common
  const scope = scheduleWords(vertical)
  const unscheduled = [{ field: 'quick_schedule', values: ['none'] }]
  const fields: CatalogField[] = [
      ...writing,
      field('quick_schedule', text('schedule_message'), 'radio', selected, {
        display_only: true, hide_label: true, ...(pending !== null && { per_choice: { field: 'quick_schedule', values: { none: { note: text('scheduled_sends_will_be_cancelled', { count: pending, value_1: pending }) } } } }),
        choices: [{ value: 'none', label: text('quick_reply_dont_schedule'), body: { schedule: null } }, ...presets, ...offerings.length ? [{ value: 'custom', label: text('quick_reply_custom_schedule'), body: {} }] : [], ...answers],
      }),
      ...offerings.length ? [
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
      ] : [],
      ...socialEditor ? [
        field('social_account', text('account'), 'radio', connectedSelection ? `${connectedSelection.provider}:${connectedSelection.target_id}` : '', {
          display_only: true, visible_when: socialOnly,
          ...(!connected.length ? { empty_label: text('not_connected') }
            : social && !connectedSelection ? { description: { '': text('not_connected') } } : {}),
          choices: connected.map(({ provider, target_id, target_name }) => ({ value: `${provider}:${target_id}`, label: `${integrationDefinition(provider, locale).name} · ${target_name}`,
            body: { 'schedule.provider': provider, 'schedule.target_id': target_id } })),
        }),
        field('schedule.keywords', text('comment_reply_words'), 'tags', '', {
          values: social?.trigger === 'comment' ? [...social.keywords] : [], max_items: SCHEDULE_LIMITS.keywords, max_length: SCHEDULE_LIMITS.keyword,
          visible_when: commenting,
        }),
        field('schedule.public_reply', text('comment_public_reply'), 'textarea', social?.trigger === 'comment' ? social.public_reply ?? '' : '', {
          optional: true, omit_empty: true, trim: true, max_length: SCHEDULE_LIMITS.public_reply, rows: 3, hint: text('optional'), visible_when: commenting,
        }),
      ] : [],
  ]
  const sentence = { fields: offerings.length ? ['timing', 'trigger', 'schedule.local_time'] : [],
    template: offerings.length ? text('quick_schedule_sentence', { value_1: '{0}', value_2: '{1}', value_3: '{2}' }) : text('quick_reply_not_scheduled'), locale,
    templates: [
      { field: 'quick_schedule', values: ['none'], template: text('quick_reply_not_scheduled') },
      ...[...presets, ...answers].map(preset => ({ field: 'quick_schedule', values: [preset.value], template: preset.label })),
      ...offerings.length ? [
        { field: 'trigger', values: choices.triggers.filter(choice => choice.body['schedule.trigger'] === 'booking_received').map(choice => choice.value), template: '{1}' },
        ...[{ field: 'timing', values: hours.map(hour => hour.value) }, { field: 'schedule.local_time', values: [''] }]
          .map(rule => ({ ...rule, template: text('quick_schedule_relative_sentence', { value_1: '{0}', value_2: '{1}' }) })),
      ] : [],
    ] }
  return finishCatalogDocument(event, { ...form, fields, steps_beside: true, steps: [
    { id: 'edit', title, progress: '', next_label: text('next'), fields: writing.map(item => item.key) },
    { id: 'review', title: text('review_template'), progress: '', fields: fields.map(item => item.key), ...footer_action && { footer_action },
      review: { edit_label: text('edit'), apply_label: text('apply'), cancel_label: text('cancel'), close_label: text('close'), rows: [
        { id: 'template', label: text('quick_reply'), step: 'edit', value: { field: 'title' } },
        ...offerings.length ? [
          { id: 'offerings', label: text(`schedule_${scope}_choose`), value: { field: 'schedule.product_ids', count: text('value_1_selected', { value_1: '{count}' }) },
            ...socialEditor && { visible_when: bookingReview },
            sheet: { title: text(`schedule_${scope}_choose`), fields: ['schedule.product_ids'] },
            fixed: { when: unscheduled, value: text('value_1_selected', { value_1: offerings.length }) } },
          { id: 'channels', label: text('booking_channels'), value: { field: 'schedule.channels', empty: text('all_channels') },
            ...socialEditor && { visible_when: bookingReview },
            sheet: { title: text('booking_channels'), fields: ['schedule.channels'] }, fixed: { when: unscheduled, value: text('all_channels') } },
        ] : [],
        ...social && !connectedSelection ? [{ id: 'account', label: integrationDefinition(social.provider, locale).name,
          visible_when: [...socialOnly, { field: 'social_account', values: [''] }], value: { field: 'social_account' },
          fixed: { when: [{ field: 'social_account', values: [''] }], value: text('not_connected') } }] : [],
        { id: 'schedule', label: text('scheduled_for'), value: { sentence },
          sheet: { title: text('schedule_message'), ...offerings.length && { note: text(`schedule_${scope}_zone`), ...socialEditor && { note_when: bookingReview } },
            fields: fields.slice(writing.length).map(item => item.key).filter(key => key !== 'schedule.product_ids' && key !== 'schedule.channels') } },
      ] } },
  ] })
}
