import { accountReservationPath, conversationDestination } from '~/shared/messages-contract'
import { dashboardStayHomeContext } from '~/shared/bookings'
import { platformText } from '~/shared/platform-locales'
import { taskFormReference, taskFormReturnPath } from '~/shared/task-form'
import type { AgendaItem } from './dashboard-agenda'
import { deviceNotificationStates } from './device-notifications'
import { workspaceTodayPath, type BusinessToday, type TodayCard, type TodayCategory, type TodayGlyph, type TodayHeadingPart, type TodayHeadingSection, type TodayItem, type TodayRange } from '~/shared/dashboard-today'
import { dashboardButton, dashboardFilterChip, dashboardPresentation } from '~/shared/dashboard-presentation'
import type { AgendaScreen, NotificationSheet } from '~/shared/today-screen'
import type { StayHomeCore } from '~/server/domain/stays'
import { todayIllustration } from '~/server/utils/today-illustration'
import { isOfferingSetupPath } from '~/shared/offering-setup'
import { cfImageVariant } from '~/utils/cf-image'
import type { DashboardLayout, DashboardLayoutAction, DashboardLayoutNode, DashboardLayoutStyle, LayoutScreen } from '~/shared/dashboard-layout'
import { dashboardBackTo } from '~/shared/dashboard-route'
import { listSearch, listToolbarStyles } from './list-toolbar'

type Node = DashboardLayoutNode

// The Expo 2.0.0 and 2.0.1 uploads and the Swift builds' bundled dashboards require this in their pinned Today decoder; current
// clients drop it and refresh at `stale_at`.
const INSTALLED_TODAY_REFRESH = { refresh_interval_seconds: 60 }
type Route = Extract<DashboardLayoutAction, { kind: 'route' }>

const text = (id: string, value: string, style: string): Node => ({ id, kind: 'text', text: value, style })
const group = (kind: 'row' | 'column' | 'grid', id: string, style: string, children: Node[]): Node => ({ kind, id, style, children })
const route = (to: string, native: string, presentation: Route['presentation'] = 'page'): Route => ({ kind: 'route', to, native, presentation })
const glyph = (id: string, icon: string, symbol: string, style = 'icon'): Node => ({ kind: 'icon', id, style, icon, symbol })

export function personalAgendaFilters(locale: string) {
  return (['today', 'upcoming'] as const).map(value => ({
    value, label: platformText(locale, 'cms.' + value),
    to: value === 'today' ? '/dashboard/account' : '/dashboard/account?range=upcoming',
    document: { kind: 'agenda' as const, endpoint: '/api/account/today?' + new URLSearchParams({ range: value, document: 'true', locale }) },
  }))
}

/** Both the workspace tab and the in-screen filter open the same authorized agenda. */
export function workspaceAgendaFilters(slug: string, locale: string) {
  return (['today', 'upcoming'] as const).map(value => ({
    value, label: platformText(locale, 'cms.' + value), ...workspaceAgendaTarget(slug, value, locale),
  }))
}

export function workspaceAgendaTarget(slug: string, range: TodayRange, locale: string, to = workspaceTodayPath(slug, range)) {
  const query = new URLSearchParams({ org: slug, range, document: 'true', locale })
  new URL(to, 'https://dashboard.local').searchParams.forEach((value, key) => query.set(key, value))
  return {
    to,
    document: { kind: 'agenda' as const, endpoint: '/api/dashboard/today?' + query },
  }
}

function agendaFilters(items: ReturnType<typeof personalAgendaFilters>, range: 'today' | 'upcoming', locale: string): Node {
  const nodes = items.map(item => {
    const selected = range === item.value
    return { ...text('today-range-' + item.value, item.label, selected ? 'filter_on' : 'filter'), role: 'tab' as const, selected,
      action: { kind: 'route' as const, presentation: 'page' as const, to: item.to, document: item.document, replace: true } }
  })
  return { ...group('row', 'today-ranges', 'filters', nodes), role: 'tablist', accessibility_label: platformText(locale, 'cms.work_view') }
}

/** The same node tree supplies the controls, their order, artwork, type and interaction to all compact and wide renderers. */
export function businessTodayScreen(
  organizationId: string, slug: string, range: TodayRange, data: BusinessToday,
  notification: { platforms: NotificationSheet['platforms']; detail: string } | null, locale: string,
  cleaningAssignments: ReadonlyArray<{ label: string; homes: Array<{ id: string; label: string }> }>,
  sections: readonly TodayHeadingSection[],
  stayEditorHomes: StayHomeCore[] | null,
  staleAt: string,
  { released, category, categoryLinks, countDestinations, taskControls, tasksUrl }: { released: boolean; category?: TodayCategory; categoryLinks: ReadonlyArray<{ key: string; to: string }>; countDestinations: Partial<Record<TodayCategory, string>>; taskControls?: TaskAgendaControls; tasksUrl?: string },
): AgendaScreen {
  const base = `/dashboard/${encodeURIComponent(slug)}`
  const styles = agendaStyles()
  if (released) {
    // Released renderers draw no inline links, so the sentence is a wrapping row: each count is its words over a rule in the heading's own ink.
    styles.count_heading = { fill_width: true, align: 'start', justify: 'center', wrap: true }
    styles.count_literal = { ...styles.heading, fill_width: false }
    styles.count_link = { align: 'stretch' }
    styles.count_rule = { height: 2, background: 'text' }
  }
  const ranges = agendaFilters(workspaceAgendaFilters(slug, locale), range, locale)
  const headerChildren: Node[] = [ranges]
  if (tasksUrl) {
    styles.header = { ...styles.header, gap: 8 }
    styles.filters = { ...styles.filters, gap: 8, ...!released && { scroll_x: false } }
    styles.today_views = { ...styles.filters, grow: true, ...(released ? { wrap: true } : { scroll_x: true }) }
    headerChildren[0] = group('row', 'today-views', 'today_views', [ranges, {
      ...text('today-tasks', platformText(locale, 'cms_metadata.notifications.tasks'), 'filter'),
      action: { kind: 'route', presentation: released ? 'external' : 'page', to: tasksUrl },
    }])
  }
  const operations: NonNullable<Node['options']> = []
  if (!taskControls && data.actions.add_task) operations.push({ label: platformText(locale, 'cms.add_task'), icon: 'i-lucide-list-plus', symbol: 'checklist',
    action: { kind: 'route', to: base + (range === 'today' ? '?create=task' : '?create=task&range=upcoming'),
      presentation: 'dialog', return_to: taskFormReturnPath(slug, range), document: taskFormReference(organizationId, range) } })
  if (!taskControls && data.actions.add_stay) operations.push({ label: platformText(locale, 'cms.add_stay'), icon: 'i-lucide-bed-double', symbol: 'calendar.badge.plus',
    action: { ...route(base + '/bookings/stay/new', 'create_stay'),
      ...(stayEditorHomes ? { context: { homes: stayEditorHomes.map(dashboardStayHomeContext) } } : {}) } })
  if (operations.length) {
    const only = operations.length === 1 ? operations[0] : undefined
    const trigger = group('row', only?.action.kind === 'route' && only.action.presentation === 'dialog' ? 'today-add-task' : 'today-add', 'launcher', [glyph('today-add-icon', 'i-lucide-plus', 'plus')])
    headerChildren.push(only ? { ...trigger, accessibility_label: only.label, action: only.action } :
      { ...trigger, kind: 'menu', accessibility_label: platformText(locale, 'cms.add'), options: operations })
  }
  // An optional suggestion is not work, so it does not take the website preview's place.
  const site = range === 'today' && data.cards.every(card => card.dismiss) ? data.website : null
  const heading = (id: string, title: string, parts?: TodayHeadingPart[]): Node => {
    const label = { ...text(id, title, 'heading'), role: 'heading' as const }
    if (category || !parts) return label
    const children = parts.map((part, index): Node => {
      const partId = `${id}:${part.category ?? index}`
      if (!part.category) return released ? text(partId, part.text, 'count_literal') : { id: partId, kind: 'text', text: part.text }
      const to = countDestinations[part.category]
      const action = to
        ? /^https?:\/\//.test(to) ? { kind: 'route' as const, presentation: 'external' as const, to } : route(to, 'website-content')
        : { kind: 'route' as const, presentation: 'page' as const, ...workspaceAgendaTarget(slug, range, locale, workspaceTodayPath(slug, range, part.category)) }
      const link = { accessibility_label: part.text, action }
      return released
        ? { ...group('column', partId, 'count_link', [text(partId + ':words', part.text, 'count_literal'), { id: partId + ':rule', kind: 'divider', style: 'count_rule' }]), ...link }
        : { id: partId, kind: 'text', text: part.text, ...link }
    })
    // Released renderers require the count controls to be children of a row.
    return released
      ? { ...group('row', id, 'count_heading', children), role: 'heading', accessibility_label: title }
      : { ...label, children }
  }
  const title = heading('today-title', data.title, sections[0]?.parts)
  const content: Node[] = []
  const viewAll: Node | undefined = category && (!taskControls || released) ? { ...text('today-view-all', platformText(locale, taskControls ? 'cms.back' : 'cms.view_all'), 'secondary'),
    action: { kind: 'route', presentation: 'page', replace: true, ...workspaceAgendaTarget(slug, range, locale) } } : undefined
  const cleaning: Node[] = !category && cleaningAssignments.length ? [group('column', 'cleaning-assignments', 'site', [
    { ...text('cleaning-assignments-title', platformText(locale, 'cms.cleaning'), 'action_title'), role: 'heading' },
    ...cleaningAssignments.map(({ label, homes }) => group('column', `cleaning-group-${homes[0]!.id}`, 'labels', [
      text(`cleaning-assignee-${homes[0]!.id}`, label, 'action_title'),
      ...homes.map(home => text(`cleaning-home-${home.id}`, home.label, 'detail')),
    ])),
  ])] : []
  if (site) {
    content.push(title, group('column', 'today-website', 'site', [
      { id: 'site-preview', kind: 'preview', url: site.preview_url, accessibility_label: site.preview_label, style: 'preview',
        ...(site.action.type === 'publish' ? { action: { kind: 'route', to: site.preview_url, presentation: 'external' } } : {}) },
      text('site-status', site.status_label, 'detail'),
      { ...text('site-action', site.action.label, 'site_button'), action: site.action.type === 'publish'
        ? route(site.action.to, 'dashboard_destination')
        : { kind: 'route', to: site.action.to, presentation: 'external' } },
    ]))
    if (data.cards.length) content.push(agendaList('today-schedule', data.cards, locale, released))
  } else if (data.cards.length || cleaning.length) {
    // The headline's section first, then each other section under its own "You have …" heading, every card in the one shape.
    const list = (id: string, cards: TodayItem[]) => agendaList(id, cards, locale, released)
    content.push(title)
    if (viewAll) content.push(viewAll)
    let offset = 0
    sections.forEach((section, index) => {
      const cards = data.cards.slice(offset, offset += section.count)
      if (index === 0) {
        content.push(list(range === 'today' ? 'today-schedule' : 'today-list', cards), ...cleaning)
        return
      }
      if (section.title) content.push(heading('today-section:' + section.id, section.title, section.parts))
      content.push(list('today-list:' + section.id, cards))
    })
    if (!sections.length) content.push(...cleaning)
  } else {
    content.push(agendaEmpty(taskControls ? emptyTasks(locale) : title))
    if (viewAll) content.push(viewAll)
  }
  for (const { key, to } of categoryLinks) {
    content.push({ ...text('today-full-screen:' + key, platformText(locale, key), 'secondary'), action: /^https?:\/\//.test(to)
      ? { kind: 'route', presentation: 'external', to }
      : route(to, 'website-content') })
  }
  const sheet = notification && !category ? notificationSheet(notification.platforms, notification.detail, styles, locale) : undefined
  return {
    title: taskControls?.title ?? platformText(locale, 'cms.today'), presentation: dashboardPresentation,
    ...(category ? { header_dismiss: true as const, back_to: dashboardBackTo(slug, workspaceTodayPath(slug, range)) } : {}),
    read_ahead: data.cards.flatMap(card => card.to?.startsWith(base + '/messages/') ? [card.to] : []).slice(0, 1),
    layout: taskControls ? tasksAgendaLayout(styles, locale, taskControls, content, released)
      : { header: group('row', 'today-toolbar', 'header', headerChildren), body: group('column', 'today-body', 'body', content), styles },
    stale_at: staleAt, sheet, ...INSTALLED_TODAY_REFRESH,
  }
}

function notificationSheet(platforms: NotificationSheet['platforms'], detail: string, styles: DashboardLayout['styles'], locale: string): NotificationSheet {
  const title = platformText(locale, 'cms_metadata.device_notifications.offer')
  const dismiss = { kind: 'dismiss_notification_offer' } as const
  styles.bell = { width: 120, height: 120, image_fit: 'contain' }
  return {
    id: 'notification-offer', role: 'dialog', accessibility_label: title, close_label: platformText(locale, 'cms.close'),
    compact_below: 640, max_width: 432, corner_radius: 24, dismiss_action: dismiss,
    platforms, states: deviceNotificationStates(locale),
    content: group('column', 'notification-offer-content', 'offer', [
      { kind: 'image', id: 'notification-image', url: '/images/today/notification-bell.webp', style: 'bell' },
      { ...text('notification-title', title, 'offer_title'), role: 'heading' },
      text('notification-detail', detail, 'offer_detail'),
      { kind: 'text', id: 'notification-status', style: 'offer_detail', role: 'status', condition: 'device_detail', binding: 'device_detail' },
      group('column', 'notification-actions', 'actions', [
        { id: 'notification-enable', kind: 'text', style: 'primary', binding: 'device_actions' },
        { ...text('notification-dismiss', platformText(locale, 'cms.not_now'), 'secondary'), action: dismiss },
      ]),
    ]),
  }
}

function agendaStyles(): DashboardLayout['styles'] {
  const p = dashboardPresentation
  const surface: DashboardLayoutStyle = { fill_width: true, padding_x: p.card_padding, padding_y: p.card_padding,
    radius: p.corner_radius, background: 'card', foreground: 'text', border_width: p.card_border_width, border_color: 'card',
    shadow: { blur: p.shadow_radius, offset_y: p.shadow_offset_y, opacity: p.shadow_opacity } }
  const type = (size: number, weight: number, lineHeight: number, family: 'Poppins' | 'Jost' = 'Poppins'): DashboardLayoutStyle =>
    ({ font_family: family, font_size: size, font_weight: weight, line_height: lineHeight, foreground: 'text' })
  const chip: DashboardLayoutStyle = { ...dashboardFilterChip, background: 'border', foreground: 'text', align: 'center', justify: 'center', text_align: 'center' }
  const button = dashboardButton
  const buttonStyle: DashboardLayoutStyle = { ...type(button.label_size, 600, 20), align: 'center', justify: 'center', text_align: 'center',
    min_height: button.min_height, padding_x: button.horizontal_padding, radius: button.corner_radius }
  const styles: DashboardLayout['styles'] = {
    header: { fill_width: true, max_width: 1200, padding_x: p.card_padding, padding_y: p.gap, gap: p.gap, align: 'center', justify: 'between' },
    filters: { gap: p.gap, align: 'center' }, filter: chip, filter_on: { ...chip, background: 'text', foreground: 'background' },
    launcher: { width: 44, height: 44, radius: 22, background: 'card', foreground: 'text', border_width: 1, border_color: 'border', justify: 'center', align: 'center' },
    icon: { width: 20, height: 20, foreground: 'text', image_fit: 'contain' },
    body: { fill_width: true, max_width: 1200, align: 'center', padding_x: p.card_padding, padding_y: p.gap, gap: p.gap },
    grid: { fill_width: true, gap: p.gap, min_column_width: 300, max_column_width: 380, single_column_below: 768, justify: 'center', align: 'start' },
    card: { ...surface, gap: p.gap / 2, align: 'center' },
    route_card: { ...surface, align: 'stretch' },
    card_lead: { fill_width: true, gap: p.gap / 2, align: 'center' },
    // A card's picture is a small square: the home's photo, or its artwork where it has none.
    thumbnail: { width: 72, height: 72, image_fit: 'cover', radius: p.corner_radius },
    guest_photo: { width: 72, height: 72, image_fit: 'cover', radius: 36 },
    guest_initial: { width: 72, height: 72, radius: 36, align: 'center', justify: 'center', background: 'background', border_width: 1, border_color: 'border' },
    guest_letter: { ...type(26, 600, 32, 'Jost'), text_align: 'center' },
    art: { width: 72, height: 72, image_fit: 'contain' },
    heading: { ...type(28, 700, 34, 'Jost'), text_align: 'center', fill_width: true },
    title: { ...type(22, 600, 28, 'Jost'), text_align: 'center', fill_width: true },
    body_text: { ...type(p.body_size, 400, 21), text_align: 'center', fill_width: true }, detail: { ...type(p.body_size, 400, 21), foreground: 'secondary' },
    caption: { ...type(p.body_size, 400, 21), foreground: 'secondary', text_align: 'center', fill_width: true },
    action_row: { fill_width: true, gap: p.gap, align: 'center', justify: 'between', min_height: 44 },
    divider: { fill_width: true, height: 1, background: 'border' }, labels: { grow: true, align: 'start', gap: 2 },
    action_title: type(p.body_size, 600, 21), action_detail: { ...type(p.body_size - 1, 400, 19), foreground: 'secondary' },
    offer: { fill_width: true, gap: p.gap + 4, align: 'center', padding_x: 24, padding_y: 24 },
    offer_title: { ...type(24, 600, 30, 'Jost'), text_align: 'center' },
    offer_detail: { ...type(15, 400, 22), text_align: 'center', foreground: 'secondary' },
    actions: { fill_width: true, gap: 8, align: 'stretch' },
    primary: { ...buttonStyle, background: 'text', foreground: 'background', fill_width: true }, secondary: { ...buttonStyle, fill_width: true },
    site_button: { ...buttonStyle, background: 'text', foreground: 'background' },
    empty_image: { width: 112, height: 112, image_fit: 'contain' },
    error: { ...type(p.body_size, 400, 21), foreground: 'error' }, empty: { fill_width: true, align: 'center', gap: p.gap },
    site: { ...surface, max_width: 792, gap: p.gap, align: 'start' }, preview: { fill_width: true, image_ratio: 16 / 9, preview_viewport_width: 1440, radius: p.corner_radius },
  }
  return styles
}

const agendaList = (id: string, cards: TodayItem[], locale: string, released = false): Node => ({ ...group('grid', id, 'grid', cards.map(card => agendaCard(card, locale, released))), role: 'list' })
const agendaEmpty = (title: Node) => group('column', 'today-empty', 'empty', [{ id: 'today-empty-image', kind: 'image', url: '/images/empty-states/tasks.webp', style: 'empty_image' }, title])

type TaskAgendaFilter = { value: string; label: string; selected: boolean; action: Route }

export interface TaskAgendaControls {
  title: string
  fullList?: Route
  filters: TaskAgendaFilter[]
  assignee: TaskAgendaFilter
  kinds: Node[]
  search: { label: string; toggle: Route; field?: { to: string; query: string } }
}

function tasksAgendaLayout(styles: DashboardLayout['styles'], locale: string, { title, filters, assignee, kinds, search, fullList }: TaskAgendaControls, content: Node[], released = false): DashboardLayout {
  const titleNode: Node = { ...text('tasks-title', title, released ? 'screen_title' : 'pushedTitle'), role: 'heading' }
  const filter = ({ value, label, selected, action }: TaskAgendaFilter): Node => ({
    ...text('task-filter-' + value, label, selected ? 'filter_on' : 'filter'), selected, action,
  })
  const ranges = (options: TaskAgendaFilter[]): Node => ({
    ...group('row', 'task-filters', 'filters', options.map(option => ({ ...filter(option), role: 'tab' }))),
    role: 'tablist', accessibility_label: platformText(locale, 'cms.view'),
  })
  const kindRow = (options: Node[], style = 'filters'): Node => ({
    ...group('row', 'task-kinds', style, options), accessibility_label: platformText(locale, 'cms.category'),
  })
  const fullTasks = fullList ? { ...text('today-full-tasks', platformText(locale, released ? 'cms_metadata.notifications.tasks' : 'cms.view_all'), released ? 'secondary' : 'tasks_view_all'),
    ...!released && { input_key: 'q' }, action: fullList } : undefined
  if (released) {
    styles.screen_title = { ...styles.action_title, grow: true, font_size: 16, line_height: 24, text_align: 'center' }
    styles.filters = { ...styles.filters, fill_width: true, wrap: true }
    styles.task_toolbar = { fill_width: true, align: 'center' }
    const header = group('column', 'tasks-toolbar', 'task_toolbar', [
      group('row', 'tasks-header', 'header', [titleNode, {
        ...text('tasks-search-toggle', search.label, 'filter'), accessibility_label: search.label, action: search.toggle,
      }]),
    ])
    return { styles, header, body: group('column', 'tasks-body', 'body', [
      ranges([...filters.slice(0, 2), assignee, filters[2]!]), kindRow(kinds), ...content, ...fullTasks ? [fullTasks] : [],
    ]) }
  }

  if (fullTasks) styles.tasks_view_all = { ...styles.action_title, min_height: 44, align: 'center', justify: 'center' }
  const { filters: filterStyle, ...toolbarStyles } = listToolbarStyles
  Object.assign(styles, toolbarStyles, {
    filters: { gap: filterStyle.gap, align: filterStyle.align, scroll_x: false },
    task_filter_strip: { ...filterStyle, wrap: false, scroll_x: true },
  })
  const strip = kindRow([ranges(filters), kinds[0]!, filter(assignee), ...kinds.slice(1)], 'task_filter_strip')
  const { toggle, field } = listSearch('tasks-search', search.label, platformText(locale, 'cms.close_search'), search.toggle,
    search.field && { query: search.field.query, action: { kind: 'route', presentation: 'page', replace: true, to: search.field.to } })
  const header = group('column', 'tasks-header', 'header', [
    group('row', 'tasks-heading', 'line', [titleNode, ...fullTasks ? [fullTasks] : [], toggle]),
  ])
  return { styles, header, body: group('column', 'tasks-body', 'body', [
    ...field ? [field] : [], strip, ...content,
  ]) }
}

const emptyTasks = (locale: string): Node => ({ ...text('tasks-empty', platformText(locale, 'cms.no_tasks_here'), 'heading'), role: 'heading' })

/** The Tasks list: Today's cards under the task filters, with the closed tasks a page at a time. */
export function tasksAgendaScreen({ slug, locale, range, controls, lists, more }: {
  slug: string; locale: string; range: TodayRange; controls: TaskAgendaControls
  lists: Array<{ id: string; title: string | null; cards: TodayItem[] }>
  more?: { label: string; document: NonNullable<Route['document']> }
}): LayoutScreen {
  const last = lists.at(-1)
  return { title: controls.title, header_dismiss: true, back_to: dashboardBackTo(slug, workspaceTodayPath(slug, range)), presentation: dashboardPresentation,
    layout: tasksAgendaLayout(agendaStyles(), locale, controls, [
        ...lists.flatMap(list => [...list.title ? [{ ...text('tasks-section:' + list.id, list.title, 'heading'), role: 'heading' as const }] : [], agendaList('tasks-list:' + list.id, list.cards, locale)]),
        ...more && last ? [{ ...text('tasks-more', more.label, 'secondary'), action: { kind: 'append' as const, document: more.document, list_id: 'tasks-list:' + last.id, control_id: 'tasks-more' } }] : [],
        ...lists.length ? [] : [agendaEmpty(emptyTasks(locale))]]) }
}

/** The guest as Airbnb's cards show them: their photo in a circle, or their initial until it draws and when they have none. */
function guestPortrait(id: string, guest: NonNullable<TodayItem['guest']>): Node {
  const initial = group('column', 'guest-initial:' + id, 'guest_initial', [text('guest-letter:' + id, guest.initial, 'guest_letter')])
  return guest.image_url ? { id: 'image:' + id, kind: 'image', style: 'guest_photo', children: [initial],
    url: cfImageVariant(guest.image_url, { width: 144, height: 144, fit: 'cover' }) ?? guest.image_url } : initial
}

const ACTION_SYMBOLS: Record<TodayGlyph, string> = {
  'i-lucide-messages-square': 'bubble.left.and.bubble.right', 'i-lucide-pencil': 'pencil', 'i-lucide-credit-card': 'creditcard', 'i-lucide-star': 'star', 'i-lucide-brush-cleaning': 'paintbrush', 'i-lucide-wrench': 'wrench',
  'i-lucide-circle-check': 'checkmark.circle', 'i-lucide-calendar-check': 'calendar', 'i-lucide-list-checks': 'checklist', 'i-lucide-package': 'shippingbox',
  'i-lucide-house': 'house', 'i-lucide-ticket': 'ticket', 'i-lucide-scale': 'scalemass', 'i-lucide-utensils': 'fork.knife',
}

function agendaCard(card: TodayItem, locale: string, released: boolean): DashboardLayoutNode {
  const failure = { title: platformText(locale, 'cms.the_task_could_not_be_updated'), unconfirmed: platformText(locale, 'cms.the_request_failed'), dismiss: platformText(locale, 'cms.dismiss') }
  const children: Node[] = []
  const navigate: Route | undefined = released && card.to && /^https?:\/\//.test(card.to)
    ? { kind: 'route', presentation: 'external', to: card.to }
    : card.to ? { ...route(card.to, card.destination?.native
    ?? (isOfferingSetupPath(card.to.split('?')[0]!) ? 'offering_onboarding' : 'dashboard_destination')),
    ...(card.destination ? { query: card.destination.query } : {}), ...(card.draft ? { draft: card.draft } : {}) } : undefined
  let update: Extract<DashboardLayoutAction, { kind: 'submit' }> | undefined
  if ((card.claim || card.done) && !card.id.startsWith('task:')) throw new Error('Only Today task cards can mutate a task')
  const taskId = card.id.slice('task:'.length)
  if (card.claim) {
    const { path, version } = card.claim
    update = { kind: 'submit', method: 'PATCH', endpoint: path, body: { claim: true, version },
      expect: { task: { id: taskId, version: version + 1, assignee: { you: true } } }, failure }
  } else if (card.done) {
    update = { kind: 'submit', method: 'POST', endpoint: card.done.path, body: {},
      expect: { task: { id: taskId, status: 'done' } }, failure }
  }
  if (card.when) children.push(text('when:' + card.id, card.when, 'body_text'))
  // A photo is requested at twice its square, not as its stored original.
  const image: Node = { id: 'image:' + card.id, kind: 'image',
    url: cfImageVariant(card.image_url, { width: 144, height: 144, fit: 'cover' }) ?? todayIllustration[card.icon], style: card.image_url ? 'thumbnail' : 'art' }
  children.push(card.guest ? guestPortrait(card.id, card.guest) : image, text('title:' + card.id, card.headline, 'title'))
  if (card.line) children.push(text('line:' + card.id, card.line, 'caption'))
  if (navigate && update) children.splice(0, children.length, {
    ...group('column', 'open:' + card.id, 'card_lead', [...children]), action: navigate, accessibility_label: card.headline,
  })
  if (navigate || update) {
    children.push({ id: 'divider:' + card.id, kind: 'divider', style: 'divider' })
    const labels = [text('action-title:' + card.id, card.claim?.label ?? card.action.title, 'action_title')]
    if (card.action.detail) labels.push(text('action-detail:' + card.id, card.action.detail, 'action_detail'))
    const id = (card.claim ? 'today-item-claim:' : card.done ? 'today-item-done:' : 'action:') + card.id
    const row = group('row', id, 'action_row', [group('column', 'action-copy:' + card.id, 'labels', labels),
      // Released iOS and Android renderers support the check and chevron action icons.
      released ? update ? glyph('action-icon:' + card.id, 'i-lucide-circle-check', 'checkmark.circle') : glyph('action-icon:' + card.id, 'i-lucide-chevron-right', 'chevron.right')
        : glyph('action-icon:' + card.id, card.action.icon, ACTION_SYMBOLS[card.action.icon])])
    children.push(update ? { ...row, action: update, accessibility_label: card.claim?.label ?? card.action.title } : row)
  }
  if (card.dismiss) {
    const row = group('row', 'today-item-dismiss:' + card.id, 'action_row', [text('dismiss-title:' + card.id, card.dismiss.label, 'action_detail')])
    children.splice(0, children.length, { ...group('column', 'open:' + card.id, 'card_lead', [...children]), action: navigate, accessibility_label: card.headline },
      { id: 'dismiss-divider:' + card.id, kind: 'divider', style: 'divider' },
      { ...row, accessibility_label: card.dismiss.label, action: { kind: 'submit', method: 'POST', endpoint: card.dismiss.path, body: {}, expect: { dismissed: true }, failure:
        { ...failure, title: platformText(locale, 'cms_metadata.announce.not_dismissed') } } })
  }
  const id = 'today-item:' + card.id
  if (!update && !card.dismiss && navigate) {
    return { ...group('column', id, 'route_card', [group('column', 'card-content:' + card.id, 'card_lead', children)]),
      role: 'listitem', action: navigate, accessibility_label: card.headline }
  }
  return { ...group('column', id, 'card', children), role: 'listitem' }
}

/** Upcoming and Today use the same controls as the workspace, with personal visit cards. */
export function personalTodayScreen(range: 'today' | 'upcoming', locale: string, cards: TodayCard[], items: AgendaItem[], staleAt: string) {
  const p = dashboardPresentation
  const styles = agendaStyles()
  styles.personal_list = { fill_width: true, max_width: 640, gap: p.gap }
  styles.visit = { ...styles.card, fill_width: true, align: 'center', justify: 'between', gap: 24 }
  styles.personal_art = { width: 60, height: 60, image_fit: 'contain' }
  styles.personal_photo = { width: 60, height: 60, radius: 30, image_fit: 'cover' }
  const header = group('row', 'today-toolbar', 'header', [agendaFilters(personalAgendaFilters(locale), range, locale)])
  const rows = cards.map((card, index): Node => {
    const conversation = items[index]?.conversation_id
    if (!conversation) throw new Error('A booked visit is missing its conversation')
    const visual = cfImageVariant(card.image_url, { width: 160, height: 160, fit: 'cover' }) ?? todayIllustration[card.image_icon === 'i-lucide-house' ? 'i-lucide-house' : 'i-lucide-calendar-check']
    const labels = [
      text('when:' + card.id, card.eyebrow, 'detail'),
      text('title:' + card.id, card.headline, 'action_title'),
    ]
    if (card.description) labels.push(text('detail:' + card.id, card.description, 'detail'))
    return { ...group('row', 'today-card:' + card.id, 'visit', [
      group('column', 'copy:' + card.id, 'labels', labels),
      { id: 'image:' + card.id, kind: 'image', style: card.image_url ? 'personal_photo' : 'personal_art', url: visual },
    ]), role: 'listitem', action: { ...route(conversationDestination(card.to, accountReservationPath(conversation)), 'guest-conversation'), query: { conversation_id: conversation } } }
  })
  const empty = group('column', 'today-empty', 'empty', [
    { id: 'today-empty-image', kind: 'image', url: '/images/empty-states/calendar.webp', style: 'empty_image' },
    { ...text('today-title', platformText(locale, range === 'today' ? 'cms.no_bookings_today' : 'cms.no_upcoming_bookings'), 'heading'), role: 'heading' },
  ])
  const body = group('column', 'today-body', 'body', [
    rows.length ? { ...group('column', 'today-list', 'personal_list', rows), role: 'list' } : empty,
  ])
  return {
    title: platformText(locale, 'cms.today'), presentation: dashboardPresentation,
    layout: { header, body, styles }, stale_at: staleAt, ...INSTALLED_TODAY_REFRESH,
  }
}
