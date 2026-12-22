import { HTTPError, type H3Event } from 'nitro'
import { dashboardBackTo } from '~/shared/dashboard-layout'
import { childAddress } from '~/shared/dashboard-route'
import type { DashboardLayout, DashboardLayoutNode as Node, DashboardLayoutAction as Action, LayoutScreen } from '~/shared/dashboard-layout'
import { DASHBOARD_READ_AHEAD_LIMIT, dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale, sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { INBOX_FILTER_KEYS, automaticMessageReader, automaticMessagesLink, conversationPath, scheduledMessagesLink, quickRepliesLink, inboxFilterQuery, inboxScreenFilters, inboxScreenLink, messagingSettingsLink, type ConversationMailbox, type InboxScreenQuery } from '~/shared/inbox-screen'
import type { InboxListPage } from '~/server/domain/guest-threads/types'
import { messageTemplate, messageTemplateQuery, messageOfferingsQuery, prepareMessageTemplates, readMessageOfferings, requireMessageTemplate, type MessageTemplateRow, type MessageOfferingRow, type MessageTemplateKind } from '~/server/domain/guest-messaging'
import { conversationMessageVariablesQuery, GUEST_MESSAGE_VARIABLES, guestMessageInsertions, previewGuestMessage, scheduledGuestMessageText, type ConversationMessageVariablesRow } from '~/server/domain/guest-message-variables'
import { STAY_CHANNELS, STAY_CHANNEL_LABELS, type StayChannel } from '~/shared/stay-channels'
import { isScheduledCancellationCode, isScheduledFailureCode, scheduledCancellationReason, SCHEDULED_FAILURE_REASONS, messagingError, parseMessageListQuery, scheduledFailureFix, scheduledFailureRemedy } from '~/server/domain/guest-message-schedule'
import { prepareScheduledGuestMessages } from '~/server/domain/guest-messaging'
import { conversationAccessDenied, conversationAccessQuery, type ConversationAccessRow } from '~/server/domain/conversations'
import { messageScheduleLabel, messageScheduleTriggerValue, scheduleChoices, scheduleWords } from '~/server/utils/message-schedule-presentation'
import { stayAccessFor } from '~/server/domain/stays'
import { prepareInboxRead } from '~/server/domain/guest-threads/repository'
import { cloudflareEnv } from '~/server/utils/api-response'
import { getAuthSession, dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { type BatchQuery, executeBatch, withCte } from '~/server/db'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows, withViewer } from '~/server/utils/member-access'
import { readDashboardMemberResources, readMemberPane, type MemberPane } from '~/server/utils/dashboard-context'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'
import { guestThreadListPage, parseGuestThreadListQuery } from '~/server/utils/dashboard-guest-threads'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { todayIllustration } from '~/server/utils/today-illustration'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { threadScreenPane } from '~/server/utils/thread-screen'
import { dateTimeFormat, formatTimestampWithZone } from '~/utils/timezone'
import { requestNow } from '~/server/utils/request-scope'

const bad = (reason: string) => new HTTPError({ statusCode: 400, statusMessage: reason })
/** A path segment as written; a malformed escape is a bad link, as any other part of it. */
function decoded(segment: string, reason: string): string {
  try { return decodeURIComponent(segment) } catch (cause) { if (cause instanceof URIError) throw bad(reason); throw cause }
}
type Scope = { slug: string; vertical: string | null; hosts_stays: boolean }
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
    if (settings !== '1' || typeof org !== 'string') throw bad('Messaging settings require a workspace')
    const pane: MemberPane<InboxDocument> = { slug: org, statements: [], read: async ({ organization, session }) => {
      const manage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { operations: ['update'] } })
      return { screen: messagingSettings(organization.slug, organization.vertical, manage, applicationLocale(event), inboxFilterQuery(organization.slug, { ...params, search })), session_id: session.session.id }
    } }
    return { pane }
  }
  if (org === undefined && (parsed.locationId || parsed.kind || parsed.mailbox === 'blocked')) throw bad('That filter requires a workspace')
  const values = Object.fromEntries(Object.entries({ ...params, search, from_settings }).filter(([,value]) => value !== undefined)) as InboxScreenQuery
  if (parsed.unreadOnly) values.unread = '1'
  else delete values.unread
  if (!parsed.kind) delete values.kind
  if (parsed.q) values.q = parsed.q
  const options = { ...parsed, limit: (parsed.limit ?? 100) + 1, mailbox: parsed.q ? null : (parsed.mailbox ?? 'current' as const) }
  if (typeof org !== 'string') return { pane: undefined, parsed, values, options }
  const plan = prepareInboxRead({ sql: BATCH_VIEWER.organization }, options, { sql: BATCH_VIEWER.user }, requestNow(event))
  const pane: MemberPane<InboxDocument> = { slug: org, statements: [...plan.queries, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })],
    read: async ({ rows, userId, organization, session }) => {
      const features = organizationFeaturesFromRow(rows[plan.queries.length]!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0])
      const page = guestThreadListPage(plan.read(rows, userId), parsed)
      return { screen: inboxScreen({ slug: organization.slug, vertical: organization.vertical, hosts_stays: features.includes('stays') }, values, page, applicationLocale(event)), has_unread: page.has_unread, session_id: session.session.id }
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
    row_date: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, line_height: 19, grow: true, max_lines: 1 },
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
    pushedTitle: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: 16, line_height: 24, text_align: 'center', max_lines: 1 },
    title: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, max_lines: 1 },
    titleLine: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, max_lines: 1 },
    settingRow: { fill_width: true, min_height: 56, align: 'center', gap: 16, padding_y: p.gap },
    settingLabel: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 400, font_size: 16, line_height: 24 },
    chevron: { width: 20, height: 20, foreground: 'secondary' },
    card: { fill_width: true, align: 'stretch', gap: 4, padding_x: 20, padding_y: 16, radius: 12, border_width: 1, border_color: 'border' },
    cards: { fill_width: true, align: 'stretch', gap: p.gap },
    preview_line: { foreground: 'secondary', font_family: 'Poppins', font_size: 14, font_weight: 400, line_height: 20, max_lines: 1 },
    coverage: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, font_weight: 400, line_height: 19, max_lines: 1 },
    primary: { background: 'text', foreground: 'background', min_height: 40, padding_x: 16, justify: 'center', align: 'center', radius: 20, font_family: 'Poppins', font_weight: 600, font_size: 15, line_height: 22 },
  }
/** Back to Messaging settings, over the inbox as it was filtered when they opened the page. */
const settingsBackTo = (slug: string, inbox?: string | null) => dashboardBackTo(slug, messagingSettingsLink(slug, inboxScreenFilters(new URLSearchParams(inbox ?? ''))).to)

/** `inbox` is the inbox's filters behind the panel, which each page it opens gives back. */
function messagingSettings(slug: string, vertical: string | null, manage: boolean, locale: string, inbox: string): LayoutScreen {
  const t = words(locale)
  const title = t('messaging_settings')
  // Each place the settings open is a row with its picture and a chevron, as Airbnb's Messaging settings.
  const entry = (id: string, text: string, icon: string, symbol: string, action: Link): Node => ({ ...group('row', 'messaging-' + id, 'settingRow', [
    { kind: 'icon', id: 'messaging-icon-' + id, style: 'icon', icon, symbol },
    label('messaging-label-' + id, text, 'settingLabel'),
    { kind: 'icon', id: 'messaging-chevron-' + id, style: 'chevron', icon: 'i-lucide-chevron-right', symbol: 'chevron.right' },
  ]), accessibility_label: text, action })
  const links: Node[] = [
    entry('quick-replies', t('quick_replies'), 'i-lucide-message-square-text', 'text.bubble', { kind: 'route', presentation: 'page', ...quickRepliesLink(slug, { inbox: inboxScreenFilters(new URLSearchParams(inbox)) }) }),
    entry('past', t('past_conversations'), 'i-lucide-archive', 'archivebox', { kind: 'route', presentation: 'page', ...inboxScreenLink(slug, { mailbox: 'past', from_settings: inbox }) }),
  ]
  if (manage && vertical !== 'agency') links.push(entry('automatic', t('automatic_messages'), 'i-lucide-calendar-clock', 'calendar.badge.clock', { kind: 'route', presentation: 'page', ...automaticMessagesLink(slug, undefined, 0, inbox) }))
  links.push(
    entry('scheduled', t('sent_and_upcoming'), 'i-lucide-send', 'paperplane', link(scheduledMessagesLink(slug, new URLSearchParams(inbox && { from_settings: inbox })).to, 'scheduled_messages')),
    entry('blocked', t('blocked_value_1', { value_1: getVerticalCopy(vertical, locale).guestsLabelPlural }), 'i-lucide-ban', 'nosign',
      { kind: 'route', presentation: 'page', ...inboxScreenLink(slug, { mailbox: 'blocked', from_settings: inbox }) }),
  )
  const rows = links.flatMap((node, index) => index ? [{ kind: 'divider' as const, id: 'messaging-divider-' + index, style: 'divider' }, node] : [node])
  return {
    title, header_dismiss: true, fit_sheet: true, presentation: p,
    layout: {
      styles,
      header: group('row', 'messaging-settings-header', 'headerLine', [{ ...label('messaging-settings-title', title, 'pushedTitle'), role: 'heading' }]),
      body: group('column', 'messaging-settings-body', 'body', [
        { id: 'messaging-suggestions', kind: 'toggle', binding: 'suggested_replies', text: t('suggested_replies'), accessibility_label: t('suggested_replies'), style: 'bold' },
        label('messaging-suggestions-detail', t('suggested_replies_are_drafted_from'), 'detail'),
        { kind: 'divider', id: 'messaging-divider-suggestions', style: 'divider' },
        ...rows,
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
  const searchOpen = Boolean(values.q || values.search)
  const search = target({ search: searchOpen ? undefined : '1', q: undefined })
  // Past conversations and blocked guests are pages under Messages, searched or not: a compact title on one line, the shared Back to the inbox, and only search beside it.
  // Back stands beside the title alone, so the search field and the filters start the body.
  const pushed = !current
  const headerLine: Node[] = [{ ...label('inbox-title', title, pushed ? 'pushedTitle' : 'heading'), role: 'heading' },
    { id: 'inbox-search-toggle', kind: 'icon', style: 'icon', icon: 'i-lucide-search', symbol: 'magnifyingglass', accessibility_label: searchOpen ? t('close_search') : t('search_messages'), action: search }]
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-settings', style: 'icon', icon: 'i-lucide-settings', symbol: 'gearshape',
    accessibility_label: t('messaging_settings'), action: { kind: 'route', presentation: 'page', ...messagingSettingsLink(scope.slug, { ...values, offset: undefined }) } })
  if (scope && !pushed) headerLine.push({ kind: 'icon', id: 'inbox-compose', style: 'icon', icon: 'i-lucide-square-pen', symbol: 'square.and.pencil', accessibility_label: t('message_your_team'), action: link(base + '/new', 'message_team') })
  const header = [group('row', 'inbox-heading', 'line', headerLine)]
  if (searchOpen) header.push({ kind: 'search', id: 'inbox-search', style: 'search', accessibility_label: t('search_messages'), text: values.q ?? '', input_key: 'q', action: target({ search: '1', q: undefined }) })
  if (scope) {
    const kinds = [{ label: t('all'), value: undefined }, { label: scope.vertical === 'agency' ? copy!.guestsLabelPlural : t(scope.vertical === 'service' ? 'clients' : 'guests'), value: 'guests' },
      ...(scope.hosts_stays ? [{ label: t('airbnb_support'), value: 'support' }] : []), { label: t('team'), value: 'team' }, { label: t('jobs'), value: 'jobs' }]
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
    const about = [thread.home === thread.title ? null : thread.home, thread.when].filter(Boolean).join(' · ')
    const name = label('inbox-name:' + id, thread.title, 'title')
    const summary: Node[] = about ? [group('row', 'inbox-dates:' + id, 'statusLine', [label('inbox-when:' + id, about, 'row_date'), label('inbox-time:' + id, thread.time, 'row_time')]), name, ...preview]
      : [group('row', 'inbox-dates:' + id, 'statusLine', [{ ...name, style: 'titleLine' }, label('inbox-time:' + id, thread.time, 'row_time')]), ...preview]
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
      : t(values.kind === 'guests' ? scope.vertical === 'service' ? 'clients' : 'guests' : values.kind === 'support' ? 'airbnb_support' : values.kind === 'jobs' ? 'jobs' : 'team')) : null
    const empty = values.q ? t('no_results_for_value_1', { value_1: values.q })
      : values.unread === '1' ? t('no_unread_messages') : kindLabel ? t('nothing_in_value_1', { value_1: kindLabel }) : t('no_conversations_yet')
    const detail = values.q ? null : values.unread === '1' ? t('you_have_read_every_conversation') : filtered ? null : values.mailbox === 'past' ? t('conversations_move_here_when_you_archive_them_or_once_they_have_been')
      : values.mailbox === 'blocked' ? scope?.vertical === 'service' || scope?.vertical === 'agency' ? null : t('guests_you_block_appear_here_until_you_unblock_them') : copy ? t('when_a_value_1_writes_the_conversation_appears_here', { value_1: copy.guestLabel }) : t('your_conversations_with_businesses_will_appear_here')
    body.push(group('column','inbox-empty','center',[{kind:'image', id:'inbox-empty-image', style:'empty',url: filtered ? '/images/empty-states/search-empty.webp' : '/images/empty-states/messages.webp'}, label('inbox-empty-title',empty,'bold'), ...(detail ? [label('inbox-empty-detail',detail,'detail')] : [])]))
  }
  if (page.pagination.has_more && page.pagination.next_offset !== null) body.push({...label('inbox-more',t('load_more_conversations'),'action'), action:{kind:'append', list_id:'inbox-list',control_id:'inbox-more',document:inboxScreenLink(slug,{...values,offset:String(page.pagination.next_offset)}).document}})
  if (!values.q && current) body.push({...label('inbox-mailbox',t('past_conversations'),'action'),action:target({mailbox:'past'})})
  const first = threads[0]?.children?.[0]?.action
  const read_ahead = [search.to, ...threads.slice(0, DASHBOARD_READ_AHEAD_LIMIT - 1).flatMap(thread => {
    const action = thread.children?.[0]?.action
    return action?.kind === 'route' ? [action.to] : []
  })]
  return { title, read_ahead, ...(first?.kind === 'route' ? { auto_open: first.to } : {}), ...pushed && { header_dismiss: true as const },
    // Blocked is opened from Messaging settings alone; Past also from the inbox's foot, whose Back is its route's.
    ...slug !== null && (values.mailbox === 'blocked' || values.from_settings !== undefined) && { back_to: settingsBackTo(slug, values.from_settings) }, presentation:p, layout:{styles, header:group('column','inbox-header','header',pushed ? header.slice(0, 1) : header),body:group('column','inbox-body','body',pushed ? [...header.slice(1), ...body] : body)} }
}

function messageVariableLabels(vertical: string | null): Record<typeof GUEST_MESSAGE_VARIABLES[number], string> {
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const restaurant = vertical === 'restaurant'
  return {
    guest_first_name: legal ? 'message_client_first_name' : restaurant ? 'message_party_first_name' : 'first_name',
    guest_name: legal ? 'message_client_name' : restaurant ? 'message_party_name' : 'full_name',
    address: 'address', nights: 'message_nights', attorney_name: 'message_attorney_name', party_size: 'party_size',
    checkin_date: lodging ? 'automatic_arrival_date' : legal ? 'message_consultation_date' : 'message_booking_date',
    checkin_time: lodging ? 'automatic_arrival_time' : legal ? 'message_consultation_time' : 'message_booking_time',
    checkout_date: lodging ? 'automatic_departure_date' : legal ? 'message_consultation_end_date' : 'message_booking_end_date',
    checkout_time: lodging ? 'automatic_departure_time' : legal ? 'message_consultation_end_time' : 'message_booking_end_time',
  }
}

export async function readAutomaticMessagesScreen(event: H3Event, path: unknown): Promise<{ screen: LayoutScreen; session_id: string }> {
  if (typeof path !== 'string' || !path.startsWith('/dashboard/')) throw bad('Invalid automatic messages link')
  const url = new URL(path, 'https://blawby.invalid')
  // The business's automatic messages, its quick replies under Messaging settings, or those under one conversation: to send in it, or (`manage`) the list
  // opened from it.
  const match = /^\/dashboard\/([^/]+)\/messages\/(?:(automatic)|settings\/quick-replies|(?:(past|blocked)\/)?([^/]+)\/quick-replies(\/manage)?)$/.exec(url.pathname)
  const quick = Boolean(match) && !match![2]
  const underSettings = quick && match![4] === undefined
  const keys: readonly string[] = quick ? underSettings ? INBOX_FILTER_KEYS : ['offset'] : ['product_id', 'offset', 'from_settings']
  if (!match || url.origin !== 'https://blawby.invalid' || url.hash || [...url.searchParams.keys()].some(key => !keys.includes(key) || url.searchParams.getAll(key).length !== 1)) throw bad('Invalid automatic messages link')
  const under = match[4] === undefined ? undefined : decoded(match[4], 'Invalid automatic messages link')
  if (under !== undefined && !under.trim()) throw bad('Choose one conversation')
  const mailbox = match[3] as ConversationMailbox | undefined
  const productId = url.searchParams.get('product_id') ?? undefined
  const fromSettings = url.searchParams.get('from_settings') ?? undefined
  const inbox = underSettings ? inboxScreenFilters(url.searchParams) : undefined
  const manage = match[5] !== undefined
  const conversationId = under !== undefined && !manage ? under : null
  if (productId !== undefined && (!productId.trim() || productId.trim() !== productId)) throw bad('Choose one product')
  const page = parseMessageListQuery({ limit: '50', offset: url.searchParams.get('offset') ?? '0' })
  const slug = decoded(match[1]!, 'Invalid automatic messages link')
  const plan = prepareMessageTemplates({ sql: BATCH_VIEWER.organization }, page, productId, quick ? undefined : 'automatic')
  const { env, organization, rows, session } = await readDashboardMemberResources(event, { slug }, [
    plan.statement, messageOfferingsQuery({ sql: BATCH_VIEWER.organization }),
    ...(conversationId ? [conversationMessageVariablesQuery(conversationAccessQuery({ query: BATCH_VIEWER.user }, conversationId)), sourceLocaleQuery({ sql: BATCH_VIEWER.organization })] : []),
    // Manage, opened from a conversation, is the reader's only while they can see that conversation, as its picker is.
    ...(under !== undefined && manage ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, under)] : []),
  ])
  const conversation = conversationId ? rows[2]!.results[0] as ConversationMessageVariablesRow | undefined : undefined
  if (conversationId && (!conversation || conversation.organization_id !== organization.id || conversation.viewer_role !== 'member' || conversation.kind === 'team')) conversationAccessDenied()
  const opener = under !== undefined && manage ? rows[2]!.results[0] as ConversationAccessRow | undefined : undefined
  if (under !== undefined && manage && (!opener || opener.organization_id !== organization.id || opener.viewer_role !== 'member' || opener.kind === 'team')) conversationAccessDenied()
  const sourceLocale = conversation ? sourceLocaleFromRows(organization.id, rows[3]!.results).locale : null
  const names = new Map(readMessageOfferings(rows[1]!.results as MessageOfferingRow[]).offerings.map(offering => [offering.id, offering.name]))
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const { templates, pagination } = plan.read(rows[0]!.results as Parameters<typeof plan.read>[0])
  const base = (quick ? quickRepliesLink(slug, { conversationId: under, mailbox, ...manage && { manage: true as const }, inbox }) : automaticMessagesLink(slug, productId, 0, fromSettings)).to
  const outbox = scheduledMessagesLink(slug, new URLSearchParams({ ...productId && { product_id: productId }, ...fromSettings && { from_settings: fromSettings } })).to
  const detail = (id: string): Link => ({
    ...link(childAddress(base, encodeURIComponent(id)), 'automatic_message_editor'),
    query: { ...(id !== 'new' && { template_id: id }), ...(productId && { product_id: productId }) },
  })
  const t = words(applicationLocale(event))
  const title = t(quick ? conversationId ? 'quick_replies' : 'manage_quick_replies' : 'automatic_messages')
  const heading: Node[] = [{ ...label('automatic-title', title, under === undefined ? 'pushedTitle' : 'heading'), role: 'heading' }]
  if (access.manage && !conversationId) heading.push(quick
    ? { ...label('automatic-new', t('create'), 'primary'), action: detail('new'), accessibility_label: t('new_quick_reply') }
    : { kind: 'icon', id: 'automatic-new', icon: 'i-lucide-plus', symbol: 'plus', style: 'icon', accessibility_label: t('new_automatic_message'), action: detail('new') })
  const variableLabels = messageVariableLabels(organization.vertical)
  const locale = applicationLocale(event)
  const scope = scheduleWords(organization.vertical)
  /**
   * A quick reply as Airbnb's card: its title, its text on one line, and what is true of where it applies: the offerings it is for, in the business's
   * words, and its schedule or that it has none. An agency books nothing, so its replies are for no offering and cannot be scheduled.
   */
  const quickCard = (template: typeof templates[number]): Node => {
    const homes = template.schedule?.product_ids ?? []
    const coverage = [organization.vertical === 'agency' ? null
      : homes.length === 0 ? t(`schedule_${scope}_scope_all`) : homes.length === 1 ? names.get(homes[0]!) ?? t('automatic_offering_unavailable') : t(`schedule_${scope}_scope_count`, { count: homes.length }),
      template.schedule ? messageScheduleLabel(template.schedule, organization.vertical, locale) : organization.vertical === 'agency' ? null : t('quick_reply_not_scheduled')].filter(Boolean).join(' · ')
    return { ...group('column', 'automatic-message:' + template.id, 'card', [
      label('automatic-name:' + template.id, template.title, 'title'),
      { ...label('automatic-body:' + template.id, template.body, 'preview_line'), insertions: guestMessageInsertions(template.body, key => t(variableLabels[key])) },
      ...coverage ? [label('automatic-coverage:' + template.id, coverage, 'coverage')] : [],
    ]), role: 'listitem', ...access.manage ? { action: detail(template.id) } : {} }
  }
  const items = quick && !conversationId ? templates.map(quickCard) : templates.map(template => {
    const draft = conversation && sourceLocale ? previewGuestMessage(template.body, conversation, sourceLocale) : null
    const row = group('column', 'automatic-message:' + template.id, 'body', [
      label('automatic-name:' + template.id, template.title, 'bold'),
      ...(!conversationId || draft !== null ? [{ ...label('automatic-body:' + template.id, draft ?? template.body), ...(draft === null ? { insertions: guestMessageInsertions(template.body, key => t(variableLabels[key])) } : {}) }] : []),
      ...(conversationId && draft === null ? [label('quick-reply-unavailable:' + template.id, t('quick_reply_variables_unavailable'), 'detail')] : []),
      ...(template.schedule && !conversationId ? [
        label('automatic-schedule:' + template.id, messageScheduleLabel(template.schedule, organization.vertical, applicationLocale(event)), 'detail'),
        label('automatic-coverage:' + template.id, new Intl.ListFormat(applicationLocale(event)).format((template.schedule?.product_ids ?? []).map(id => names.get(id) ?? t('automatic_offering_unavailable'))), 'detail'),
      ] : []),
    ])
    row.role = 'listitem'
    const editor = detail(template.id)
    row.action = conversationId ? draft === null ? undefined : { ...link(conversationPath(slug, conversationId, mailbox), 'conversation'), draft, replace: true }
      : access.manage ? editor : quick ? undefined : {
      kind: 'route', presentation: 'page', ...automaticMessageReader(slug, template.id, productId),
    }
    return row
  })
  const body: Node[] = [{ ...group('column', 'automatic-list', quick && !conversationId ? 'cards' : 'list', items), role: 'list' }]
  if (!items.length) body.push(group('column', 'automatic-empty', 'center', [
    { kind: 'image', id: 'automatic-empty-image', style: 'empty', url: '/images/empty-states/messages.webp' },
    label('automatic-empty-title', t(quick ? 'no_quick_replies_yet' : 'no_automatic_messages_yet'), 'bold'),
  ]))
  if (pagination.next_offset !== null) body.push({ ...label('automatic-more', t(quick ? 'more_quick_replies' : 'more_automatic_messages'), 'action'), action: {
    kind: 'append', list_id: 'automatic-list', control_id: 'automatic-more', document: (quick ? quickRepliesLink(slug, { conversationId: under, mailbox, ...manage && { manage: true as const }, offset: pagination.next_offset, inbox }) : automaticMessagesLink(slug, productId, pagination.next_offset, fromSettings)).document,
  } })
  if (!quick) body.push({ ...label('automatic-outbox', t('sent_and_upcoming'), 'action'),
    action: { ...link(outbox, 'scheduled_messages'), query: productId ? { product_id: productId } : undefined } })
  if (conversationId && access.manage) body.push({ ...label('quick-replies-manage', t('manage_quick_replies'), 'action'), action: { kind: 'route', presentation: 'page', ...quickRepliesLink(slug, { conversationId, mailbox, manage: true }) } })
  // A quick reply list's Back is its route's own: to the conversation, the picker or Messaging settings it was opened from, as Airbnb's Manage quick replies.
  // Automatic messages are at one address: a home's go back to its arrival guide, the business's to Messaging settings.
  const back_to = quick ? undefined : productId ? dashboardBackTo(slug, `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}?guide=arrival`) : settingsBackTo(slug, fromSettings)
  return { session_id: session.session.id, screen: { title, presentation: p, header_dismiss: true, ...back_to && { back_to },
    layout: { styles, header: group('row', 'automatic-header', 'headerLine', heading), body: group('column', 'automatic-body', 'body', body) } } }
}

const scheduledStatus = { pending: 'cms.scheduled', sending: 'cms_metadata.messages.sending', sent: 'cms_metadata.messages.sent', failed: 'cms.failed', needs_review: 'cms.needs_review', cancelled: 'cms.cancelled', skipped: 'cms.skipped' } as const

/** The outbox: automatic messages for managers and each member's own send-later replies, with cancel on the pending ones. */
export async function readScheduledMessagesScreen(event: H3Event, path: unknown): Promise<{ screen: LayoutScreen; session_id: string }> {
  if (typeof path !== 'string' || !path.startsWith('/dashboard/')) throw bad('Invalid scheduled messages link')
  const url = new URL(path, 'https://blawby.invalid')
  const match = /^\/dashboard\/([^/]+)\/messages\/scheduled$/.exec(url.pathname)
  if (!match || url.hash || [...url.searchParams.keys()].some(key => !['conversation_id', 'product_id', 'offset', 'from_settings'].includes(key) || url.searchParams.getAll(key).length !== 1)) throw bad('Invalid scheduled messages link')
  const slug = decoded(match[1]!, 'Invalid scheduled messages link')
  const conversationId = url.searchParams.get('conversation_id')
  if (conversationId !== null && !conversationId.trim()) throw bad('Choose one conversation')
  const productId = url.searchParams.get('product_id')
  if (productId !== null && (!productId.trim() || productId.trim() !== productId)) throw bad('Choose one product')
  const page = parseMessageListQuery({ limit: '25', offset: url.searchParams.get('offset') ?? '0' })
  const locale = applicationLocale(event)
  const t = words(locale)
  const list = prepareScheduledGuestMessages(page, conversationId, productId)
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
  if (productId) scope.set('product_id', productId)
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
    if (access.manage && message.template_id) controls.push({ ...label('scheduled-edit:' + id, t('edit_automatic_message'), 'action'), action: link(automaticMessagesLink(slug).to + '/' + encodeURIComponent(message.template_id), 'automatic_message_editor') })
    const cancellable = message.status === 'pending' && (message.author_user_id === null ? access.manage : message.author_user_id === userId)
    // A message that failed when it was sent can be sent again, by whoever could have cancelled it; one that failed while planned is fixed at its cause.
    const remedy = message.status === 'failed' && message.message_id === null && isScheduledFailureCode(code)
      ? scheduledFailureRemedy({ ...message, error_code: code }) : null
    // Edit automatic message is offered above whenever there is one; any other fix for the cause joins it.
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
  const refresh_control: Node = { kind: 'icon', id: 'scheduled-refresh', icon: 'i-lucide-repeat-2', accessibility_label: t('refresh_status'), style: 'icon', action: { kind: 'refresh' } }
  const heading: Node[] = [{ ...label('scheduled-title-text', title, 'pushedTitle'), role: 'heading' }]
  // A conversation's outbox closes to it; a home's goes back to its automatic messages, and the business's to Messaging settings.
  const back_to = conversationId ? undefined : productId ? dashboardBackTo(slug, automaticMessagesLink(slug, productId).to) : settingsBackTo(slug, url.searchParams.get('from_settings'))
  return { session_id: session.session.id, screen: { title, presentation: p, header_dismiss: true, ...back_to && { back_to }, refresh_control, layout: { styles, header: group('row', 'scheduled-header', 'headerLine', heading), body: group('column', 'scheduled-body', 'body', body) } } }
}

export async function readMessageTemplateScreen(event: H3Event, slug: string, templateId: string): Promise<{ screen: LayoutScreen; session_id: string }> {
  const locale = applicationLocale(event)
  const statement = messageTemplateQuery({ sql: BATCH_VIEWER.organization }, templateId)
  const { env, organization, rows, session } = await readDashboardMemberResources(event, { slug }, [statement, messageOfferingsQuery({ sql: BATCH_VIEWER.organization })])
  await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const template = messageTemplate(requireMessageTemplate(rows[0]!.results[0] as MessageTemplateRow | undefined))
  const { offerings } = readMessageOfferings(rows[1]!.results as MessageOfferingRow[])
  const names = new Map(offerings.map(offering => [offering.id, offering.name]))
  const variableLabels = messageVariableLabels(organization.vertical)
  return { session_id: session.session.id, screen: {
    title: template.title, presentation: p, header_dismiss: true, layout: { styles,
      header: group('row', 'automatic-detail-header', 'headerLine', [{ ...label('automatic-name', template.title, 'pushedTitle'), role: 'heading' }]),
      body: group('column', 'automatic-detail', 'body', [
        { ...label('automatic-content', template.body), insertions: guestMessageInsertions(template.body, key => words(locale)(variableLabels[key])) },
        ...(template.schedule ? [label('automatic-schedule', messageScheduleLabel(template.schedule, organization.vertical, locale), 'detail')] : []),
        ...(template.schedule?.channels ? [label('automatic-channels', new Intl.ListFormat(locale).format(template.schedule?.channels.map(channel => messageChannelLabel(locale, channel))), 'detail')] : []),
        ...(template.schedule?.product_ids ?? []).map(id => label('automatic-offering:' + id, names.get(id) ?? words(locale)('automatic_offering_unavailable'))),
      ]),
    },
  } }
}

function messageChannelLabel(locale: string, channel: StayChannel): string {
  return channel === 'direct' ? platformText(locale, 'cms.direct_booking_channel') : STAY_CHANNEL_LABELS[channel]
}

/** Creating or editing an automatic message is one form; its offerings, moments and timing come from the workspace. */
export async function readMessageTemplateForm(event: H3Event, slug: string, templateId: string, productId?: string, kind: MessageTemplateKind = 'automatic', under?: { conversationId: string; mailbox?: ConversationMailbox }, fromSettings?: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const text = words(locale)
  const creating = templateId === 'new'
  const quick = kind === 'quick_reply'
  if (under && !quick) throw bad('Only a quick reply is edited from a conversation')
  const organizationScope = { sql: BATCH_VIEWER.organization }
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, [
    messageOfferingsQuery(organizationScope), ...(creating ? [] : [messageTemplateQuery(organizationScope, templateId), { query: `SELECT count(*) AS count FROM scheduled_guest_messages WHERE organization_id = ${organizationScope.sql} AND template_id = ? AND status = 'pending'`, params: [templateId] }]),
    // A quick reply edited from a conversation's list is the reader's only while they can see that conversation.
    ...(under ? [conversationAccessQuery({ query: BATCH_VIEWER.user }, under.conversationId)] : []),
  ])
  const opener = under ? rows.at(-1)!.results[0] as ConversationAccessRow | undefined : undefined
  if (under && (!opener || opener.organization_id !== organization.id || opener.viewer_role !== 'member' || opener.kind === 'team')) conversationAccessDenied()
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  if (!access.manage) throw new HTTPError({ statusCode: 403, message: 'Only workspace managers can change automatic messages', data: { code: 'MESSAGING_ROLE_REQUIRED' } })
  const offerings = readMessageOfferings(rows[0]!.results as MessageOfferingRow[]).offerings
  const template = creating ? null : messageTemplate(requireMessageTemplate(rows[1]!.results[0] as MessageTemplateRow | undefined))
  const manual = template ? template.schedule === null : quick
  const path = '/api/dashboard/message-templates' + (creating ? '' : '/' + encodeURIComponent(templateId))
    + '?' + new URLSearchParams({ org: slug, ...(quick && { kind }) })
  // A quick reply returns to the list it was opened from: under Messaging settings, or the conversation's Manage list.
  const returnTo = (quick ? quickRepliesLink(slug, under ? { ...under, manage: true } : { inbox: inboxScreenFilters(new URLSearchParams(fromSettings)) }) : automaticMessagesLink(slug, productId, 0, fromSettings)).to
  // A quick reply is deleted as one, scheduled or not; what the confirmation says follows whether it has sends waiting.
  const remove = text(quick ? 'delete_quick_reply' : 'delete_automatic_message')
  const title = template?.title ?? text(quick ? 'new_quick_reply' : 'new_automatic_message')
  const save = text(creating ? quick ? 'create' : 'create_automatic_message' : 'save')
  const field = (key: string, label: string, kind: CatalogField['kind'], value: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, value, kind, optional: false, ...extra })
  const vertical = organization.vertical
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const restaurant = vertical === 'restaurant'
  const variableLabels = messageVariableLabels(vertical)
  const variableKeys = GUEST_MESSAGE_VARIABLES.filter(key => vertical === 'agency' ? key === 'guest_first_name' || key === 'guest_name'
    : key === 'nights' ? lodging : key === 'attorney_name' ? legal : key === 'party_size' ? restaurant : true)
  const writing = [
    field('title', text('name'), 'text', template?.title ?? '', { trim: true, max_length: 100 }),
    field('body', text('message'), 'textarea', template?.body ?? '', { trim: true, max_length: 5000, rows: 7,
      insertions: { choices: variableKeys.map(key => ({ label: text(variableLabels[key]), value: '{{' + key + '}}' })), unavailable: text('editor_unavailable') } }),
  ]
  const common: CatalogScreenDocument = {
    // Saving an existing message waits for a change, as the quick reply editor's does.
    title, presentation: dashboardPresentation, save_label: save, cancel_label: text('cancel'), require_valid_save: true, ...!creating && { allow_unchanged: false }, fields: writing,
    rows: template ? [{ id: 'delete', label: remove, status: 'error',
      action: { kind: 'request', label: remove, return_to: returnTo, requests: [{ path, method: 'DELETE', body: { version: template.version } }],
        confirm: { title: remove, detail: text(manual ? 'deleting_quick_reply_help' : 'its_pending_messages_are_cancelled_messages_already_sent_stay_in_each_conversation'), confirm_label: remove, cancel_label: text('cancel') } } }] : [],
    commit: { kind: 'submit_request', path, method: creating ? 'POST' : 'PUT', base: { ...(template && { version: template.version }), ...(manual && { schedule: null }) }, return_to: returnTo },
  }
  if (quick && !offerings.length) return finishCatalogDocument(event, common)
  const scopedOffering = productId ? offerings.find(offering => offering.id === productId) : undefined
  if (productId && !scopedOffering) messagingError(404, 'MESSAGE_OFFERING_NOT_FOUND', 'This offering is not bookable in the workspace', 'product_id')
  const schedule = template?.schedule ?? { trigger: 'check_in' as const, offset_days: -1, local_time: '10:00', product_ids: scopedOffering ? [scopedOffering.id] : [], channels: undefined }
  const choices = scheduleChoices(organization.vertical, locale)
  const moment = ['check_in', 'check_out']
  const timings = [
    ...choices.days.filter(offset => offset.value < 0).map(offset => ({ value: 'd:' + offset.value, label: offset.label, body: { 'schedule.offset_days': offset.value } })),
    ...choices.hours.map(offset => ({ value: 'h:' + offset.value, label: offset.label, body: { 'schedule.offset_hours': offset.value } })),
    ...choices.days.filter(offset => offset.value >= 0).map(offset => ({ value: 'd:' + offset.value, label: offset.label, body: { 'schedule.offset_days': offset.value } })),
  ]
  const dayValues = timings.filter(timing => timing.value.startsWith('d:')).map(timing => timing.value)
  const preview = text('preview')
  const homes = offerings.filter(offering => offering.kind === 'stay')
  const fields = [
    writing[0]!,
    { ...writing[1]!, clears: ['preview'] },
    field('trigger', text('when_to_send'), 'select', messageScheduleTriggerValue(schedule), {
      choices: choices.triggers,
      ...(lodging && { per_choice: { field: 'trigger', values: Object.fromEntries(choices.triggers.filter(choice => choice.body['schedule.trigger'] === 'booking_received')
        .map(choice => [choice.value, { note: text('automatic_imported_reservations') }])) } }),
    }),
    field('timing', text('timing'), 'select', 'offset_hours' in schedule ? 'h:' + schedule.offset_hours : 'offset_days' in schedule ? 'd:' + schedule.offset_days : '', {
      choices: timings, visible_when: [{ field: 'trigger', values: moment }],
    }),
    field('day_clock', text('time'), 'select', 'offset_days' in schedule && schedule.local_time === undefined ? 'event' : 'fixed', {
      choices: [{ value: 'event', label: text('schedule_event_clock'), body: {} }, { value: 'fixed', label: text('schedule_fixed_clock'), body: {} }],
      visible_when: [{ field: 'trigger', values: moment }, { field: 'timing', values: dayValues }],
    }),
    field('schedule.local_time', text('local_time'), 'time', ('offset_days' in schedule ? schedule.local_time : undefined) ?? '09:00', {
      visible_when: [{ field: 'trigger', values: moment }, { field: 'timing', values: dayValues }, { field: 'day_clock', values: ['fixed'] }],
    }),
    ...(lodging ? [
      field('schedule.send_if_booked_late', text('send_if_booked_late'), 'toggle', schedule.send_if_booked_late ? 'true' : 'false', {
        inline_toggle: true, hint: text('automatic_send_if_booked_late_help'), visible_when: [{ field: 'trigger', values: ['check_in'] }],
      }),
    ] : []),
    field('schedule.product_ids', choices.scope, 'tags', '', {
      values: [...schedule.product_ids], ...(lodging && { placeholder: text('search_homes') }),
      choices: offerings.map(offering => ({ value: offering.id, label: offering.name, ...(offering.timezone ? { description: dateTimeFormat(locale, { timeZone: offering.timezone, timeZoneName: 'longGeneric' })
        .formatToParts(requestNow(event)).find(part => part.type === 'timeZoneName')!.value } : {}) })),
    }),
    field('schedule.channels', text('booking_channels'), 'tags', '', {
      values: schedule.channels ?? [], optional: true, empty_as_null: true,
      hint: text('all_booking_channels_when_none_selected'),
      choices: STAY_CHANNELS.map(value => ({ value, label: messageChannelLabel(locale, value) })),
    }),
  ]
  if (quick || manual) {
    const presets = [
      { value: 'received', label: choices.triggers.find(choice => choice.value === 'booking_received')!.label,
        body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 5 } },
      ...(['check_in', 'check_out'] as const).map(trigger => ({ value: trigger,
        label: lodging ? text(trigger === 'check_in' ? 'quick_schedule_check_in' : 'quick_schedule_check_out', { value_1: new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, 0, 1, trigger === 'check_in' ? 10 : 18))) }) : messageScheduleLabel({ trigger, offset_days: -1, local_time: trigger === 'check_in' ? '10:00' : '18:00', product_ids: [] }, vertical, locale),
        body: { 'schedule.trigger': trigger, 'schedule.offset_days': -1, 'schedule.local_time': trigger === 'check_in' ? '10:00' : '18:00' },
      })),
    ]
    const selected = !template?.schedule ? 'none' : schedule.trigger === 'booking_received' && schedule.delay_minutes === 5 ? 'received'
      : 'offset_days' in schedule && schedule.offset_days === -1 && schedule.local_time === (schedule.trigger === 'check_in' ? '10:00' : '18:00') ? schedule.trigger : 'custom'
    const timingField = field('quick_schedule', text('when_to_send'), 'radio', selected, {
      display_only: true, ...(template ? { per_choice: { field: 'quick_schedule', values: { none: { note: text('scheduled_sends_will_be_cancelled', { count: Number((rows[2]!.results[0] as { count: number }).count), value_1: Number((rows[2]!.results[0] as { count: number }).count) }) } } } } : {}), choices: [
        { value: 'none', label: text('quick_reply_dont_schedule'), body: { schedule: null } },
        ...presets.map(preset => {
          const sets: Record<string, string> = { trigger: String(preset.body['schedule.trigger']) }
          if ('schedule.offset_days' in preset.body) {
            sets.timing = 'd:' + preset.body['schedule.offset_days']
            sets['schedule.local_time'] = String(preset.body['schedule.local_time'])
          }
          return { ...preset, sets }
        }),
        { value: 'custom', label: text('quick_reply_custom_schedule'), body: {} },
      ],
    })
    const active = ['received', 'check_in', 'check_out', 'custom']
    const scheduling = fields.slice(writing.length).filter(control => control.key !== 'day_clock').map((control): CatalogField => ({ ...control,
      ...(control.key === 'trigger' ? { label: text('schedule_event') } : {}),
      ...(control.key === 'timing' ? { label: text('when_to_send') } : {}),
      ...(control.key === 'schedule.local_time' ? { label: text('time'), optional: true, omit_empty: true, value: 'offset_days' in schedule ? schedule.local_time ?? '' : '', placeholder: text('schedule_event_clock') } : {}),
      visible_when: [{ field: timingField.key, values: control.key === 'schedule.product_ids' || control.key === 'schedule.channels' ? active : control.key === 'schedule.send_if_booked_late' ? ['check_in', 'custom'] : ['custom'] },
        ...(control.visible_when ?? []).filter(rule => rule.field !== 'day_clock')],
    }))
    const timeFields = ['trigger', 'timing', 'schedule.local_time']
    return finishCatalogDocument(event, { ...common, fields: [...writing, timingField, ...scheduling],
      field_sheet: { title: text('scheduling'), fields: [timingField.key, ...timeFields],
        detail: { field: timingField.key, value: 'custom', title: text('quick_reply_custom_schedule') },
        summary_field: timingField.key, apply_label: text('apply'), cancel_label: text('cancel'), close_label: text('close') },
      field_summary: { label: text('automatic_schedule_preview'), fields: ['timing', 'trigger', 'schedule.local_time'],
        template: text('quick_schedule_sentence', { value_1: '{0}', value_2: '{1}', value_3: '{2}' }), locale,
        visible_when: [{ field: timingField.key, values: active }],
        suffix: { field: 'schedule.send_if_booked_late', value: 'true', text: text('schedule_late_booking_sentence') },
        templates: [
          ...presets.map(preset => ({ field: timingField.key, values: [preset.value], template: preset.label })),
          { field: 'trigger', values: choices.triggers.filter(choice => choice.body['schedule.trigger'] === 'booking_received').map(choice => choice.value), template: text('quick_schedule_event_sentence', { value_1: '{1}' }) },
          { field: 'timing', values: timings.filter(choice => choice.value.startsWith('h:')).map(choice => choice.value), template: text('quick_schedule_relative_sentence', { value_1: '{0}', value_2: '{1}' }) },
          { field: 'schedule.local_time', values: [''], template: text('quick_schedule_relative_sentence', { value_1: '{0}', value_2: '{1}' }) },
        ],
        separator: ' · ', before: 'schedule.product_ids', note: text('automatic_delivery_help') },
    })
  }

  const steps: CatalogScreenDocument['steps'] = homes.length ? [
    { id: 'edit', title, progress: '', next_label: preview, fields: [...fields.map(field => field.key), 'product_id'],
      apply: { response_key: 'preview', field: 'preview' }, finish: { label: save, when: [{ field: 'product_id', values: [''] }] } },
    { id: 'preview', title, progress: '', fields: ['preview'] },
  ] : undefined
  if (steps) fields.push(
    field('product_id', text('home_for_message_preview'), 'select', scopedOffering?.kind === 'stay' ? scopedOffering.id : '', {
      choices: [{ value: '', label: text('no_message_preview') }, ...homes.map(home => ({ value: home.id, label: home.name }))],
      optional: true, omit_empty: true, clears: ['preview'],
    }),
    field('preview', preview, 'textarea', '', { optional: true, disabled: true, display_only: true }),
  )
  return finishCatalogDocument(event, {
    ...common, fields,
    field_summary: { label: text('automatic_schedule_preview'), fields: ['trigger', 'timing', 'day_clock', 'schedule.local_time'],
      separator: ' · ', before: 'schedule.product_ids', note: text('automatic_delivery_help') },
    ...(steps && { steps, back_step_label: text('back') }),
    ...(steps && common.commit?.kind === 'submit_request' && { commit: { ...common.commit, step_key: 'step', next_failed_label: text('message_preview_failed') } }),
  })
}
