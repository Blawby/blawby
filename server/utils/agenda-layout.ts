import { platformText } from '~/shared/platform-locales'
import { businessCalendarLink } from '~/shared/business-calendar'
import { catalogFilterLink } from '~/shared/catalog-screen'
import type { TaskListQuery } from '~/server/domain/tasks'
import { taskFormReference, taskFormReturnPath } from '~/shared/task-form'
import type { AgendaItem } from './dashboard-agenda'
import { deviceNotificationStates } from './device-notifications'
import { productEditorPath } from './dashboard-links'
import type { BusinessToday, TodayCard, TodayCategory, TodayHeadingPart, TodayItem, TodayRange } from '~/shared/dashboard-today'
import { dashboardButton, dashboardPresentation } from '~/shared/dashboard-presentation'
import { agendaScreenSchema, TODAY_REFRESH_INTERVAL_SECONDS, type AgendaScreen, type NotificationSheet } from '~/shared/today-screen'
import { todayIllustration } from '~/utils/today-illustration'
import { isOfferingSetupPath } from '~/shared/offering-setup'
import type { DashboardLayout, DashboardLayoutAction, DashboardLayoutNode, DashboardLayoutStyle } from '~/shared/dashboard-layout'

type Node = DashboardLayoutNode
type Route = Extract<DashboardLayoutAction, { kind: 'route' }>

const text = (id: string, value: string, style: string): Node => ({ id, kind: 'text', text: value, style })
const group = (kind: 'row' | 'column' | 'grid', id: string, style: string, children: Node[]): Node => ({ kind, id, style, children })
const route = (to: string, native: string, presentation: Route['presentation'] = 'page'): Route => ({ kind: 'route', to, native, presentation })
const glyph = (id: string, icon: string, symbol: string, style = 'icon'): Node => ({ kind: 'icon', id, style, icon, symbol })

export function personalAgendaFilters(locale: string) {
  return (['today', 'upcoming'] as const).map(value => ({
    value, label: platformText(locale, 'cms.' + value),
    to: value === 'today' ? '/dashboard/account' : '/dashboard/account?range=upcoming',
    document: { kind: 'agenda' as const, endpoint: '/api/account/today?' + new URLSearchParams({ range: value, document: 'true', locale }), refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS },
  }))
}

/** Both the workspace tab and the in-screen filter open the same authorized agenda. */
export function workspaceAgendaFilters(slug: string, locale: string) {
  return (['today', 'upcoming'] as const).map(value => ({
    value, label: platformText(locale, 'cms.' + value),
    ...workspaceAgendaDestination(slug, locale, value),
  }))
}

type AgendaSelection = { category?: TodayCategory; task_id?: string; search?: boolean }
type TaskSelection = AgendaSelection & { view: 'tasks' } & Partial<Omit<TaskListQuery, 'range'>>

export function workspaceAgendaDestination(slug: string, locale: string, ...[range, selection = {}]:
  [range: TodayRange, selection?: AgendaSelection] | [range: TaskListQuery['range'], selection: TaskSelection]) {
  const pageQuery = new URLSearchParams()
  if ('view' in selection) {
    const { view, assignee, kind, location_id, status, q, after } = selection
    pageQuery.set('view', view)
    pageQuery.set('range', range)
    if (assignee && assignee !== 'all') pageQuery.set('assignee', assignee)
    if (kind?.length) pageQuery.set('kind', typeof kind === 'string' ? kind : kind.join(','))
    if (location_id) pageQuery.set('location_id', location_id)
    if (status) pageQuery.set('status', status)
    if (q) pageQuery.set('q', q)
    if (after) pageQuery.set('after', after)
  }
  if (selection.category) pageQuery.set('category', selection.category)
  if (!('view' in selection) && range === 'upcoming') pageQuery.set('range', range)
  if (selection.search) pageQuery.set('search', '1')
  if (selection.task_id) pageQuery.set('task_id', selection.task_id)
  const documentQuery = new URLSearchParams({ org: slug, range, document: 'true', locale })
  pageQuery.forEach((value, key) => documentQuery.set(key, value))
  return {
    to: `/dashboard/${encodeURIComponent(slug)}${pageQuery.size ? '?' + pageQuery : ''}`,
    document: { kind: 'agenda' as const, endpoint: '/api/dashboard/today?' + documentQuery, refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS },
  }
}

function agendaFilters(items: ReturnType<typeof personalAgendaFilters>, range: TodayRange | undefined, locale: string, compact = false): Node {
  const style = compact ? 'toolbar_filter' : 'filter'
  const nodes = items.map(item => {
    const selected = range === item.value
    return { ...text('today-range-' + item.value, item.label, selected ? style + '_on' : style), role: 'tab' as const, selected,
      action: { kind: 'route' as const, presentation: 'page' as const, to: item.to, document: item.document, replace: true } }
  })
  return { ...group('row', 'today-ranges', 'filters', nodes), role: 'tablist', accessibility_label: platformText(locale, 'cms.work_view') }
}

type CategoryDestinations = {
  homesFrom?: string
  calendarList?: { month: string; kinds: string }
  paymentsToCollect?: boolean
  listingHomeIds?: string[]
  canEditListing: boolean
}

/** The same node tree supplies the controls, their order, artwork, type and interaction to all compact and wide renderers. */
export function businessTodayScreen(
  organizationId: string, slug: string, range: TodayRange, data: BusinessToday,
  notification: { platforms: NotificationSheet['platforms']; detail: string } | null, locale: string,
  { category, heading, surface, cleaningAssignments, categoryDestinations, taskControls }: { category?: TodayCategory; heading: TodayHeadingPart[];
    surface: 'compact' | 'native';
    categoryDestinations: CategoryDestinations;
    cleaningAssignments: ReadonlyArray<{ label: string; homes: Array<{ id: string; label: string }> }>;
    taskControls?: { title: string; styles: DashboardLayout['styles']; header: Node; body: Node[];
      detail: (taskId: string) => ReturnType<typeof workspaceAgendaDestination> } },
): AgendaScreen {
  const base = `/dashboard/${encodeURIComponent(slug)}`
  const styles = taskControls?.styles ?? agendaStyles()
  const header = taskControls?.header ?? group('row', 'today-toolbar', 'header', [
    agendaFilters(workspaceAgendaFilters(slug, locale), category ? undefined : range, locale, !category),
  ])
  const headerChildren = header.children!
  if (!category) {
    styles.header = { ...styles.header, gap: 8, wrap: surface === 'native' }
    styles.filters = { ...styles.filters, gap: 8 }
    toolbarFilters(styles)
    headerChildren.push({
      ...text('today-tasks', platformText(locale, 'cms_metadata.notifications.tasks'), 'toolbar_filter'),
      action: { kind: 'route', presentation: 'page', ...workspaceAgendaDestination(slug, locale, range, { view: 'tasks' }) },
    })
    if (surface === 'compact') {
      styles.today_views = { ...styles.filters, grow: true }
      const views = headerChildren.splice(0)
      headerChildren.push({ id: 'today-views', kind: 'scroll_row', style: 'today_views', children: views })
    }
  }
  const operations: NonNullable<Node['options']> = []
  if (!taskControls && data.actions.add_task) operations.push({ label: platformText(locale, 'cms.add_task'), icon: 'i-lucide-list-plus', symbol: 'checklist',
    action: { kind: 'route', to: base + (range === 'today' ? '?create=task' : '?create=task&range=upcoming'),
      presentation: 'dialog', return_to: taskFormReturnPath(slug, range), document: taskFormReference(organizationId, range) } })
  if (!taskControls && data.actions.add_stay) operations.push({ label: platformText(locale, 'cms.add_stay'), icon: 'i-lucide-bed-double', symbol: 'calendar.badge.plus',
    action: { ...route(base + '/bookings/stay/new', 'create_stay'), context: { homes: data.home_context.homes.map(home => ({ ...home })) } } })
  if (operations.length) {
    const only = operations.length === 1 ? operations[0] : undefined
    const trigger = group('row', only?.action.kind === 'route' && only.action.presentation === 'dialog' ? 'today-add-task' : 'today-add', 'launcher', [glyph('today-add-icon', 'i-lucide-plus', 'plus')])
    headerChildren.push(only ? { ...trigger, accessibility_label: only.label, action: only.action } :
      { ...trigger, kind: 'menu', accessibility_label: platformText(locale, 'cms.add'), options: operations })
  }
  const site = range === 'today' && !data.cards.length ? data.website : null
  const title: Node = !category && heading.some(part => typeof part !== 'string')
    ? { ...group('row', 'today-title', 'count_heading', heading.flatMap((part, index): Node[] => {
      if (typeof part === 'string') return part ? [text(`today-title-part-${index}`, part, 'count_text')] : []
      return [{ ...text(`today-count-${part.category}`, part.label, 'count_link'), accessibility_label: part.label,
        action: { kind: 'route', presentation: 'page', ...workspaceAgendaDestination(slug, locale, range, { category: part.category }) } }]
    })), role: 'heading' }
    : { ...text('today-title', data.title, 'heading'), role: 'heading' }
  const content: Node[] = taskControls ? [...taskControls.body] : []
  if (cleaningAssignments.length) {
    content.push(group('column', 'cleaning-assignments', 'site', [
      { ...text('cleaning-assignments-title', platformText(locale, 'cms.cleaning'), 'action_title'), role: 'heading' },
      ...cleaningAssignments.map(({ label, homes }) => group('column', `cleaning-group-${homes[0]!.id}`, 'labels', [
        text(`cleaning-assignee-${homes[0]!.id}`, label, 'action_title'),
        ...homes.map(home => text(`cleaning-home-${home.id}`, home.label, 'detail')),
      ])),
    ]))
  }
  if (site) {
    content.push(group('column', 'today-website', 'site', [
      { id: 'site-preview', kind: 'preview', url: site.preview_url, accessibility_label: site.preview_label, style: 'preview',
        ...(site.action.type === 'publish' ? { action: { kind: 'route', to: site.preview_url, presentation: 'external' } } : {}) },
      text('site-status', site.status_label, 'detail'),
      { ...text('site-action', site.action.label, 'site_button'), action: site.action.type === 'publish'
        ? { ...route(site.action.to, 'website_publish'), context: { website_address: site.address } }
        : { kind: 'route', to: site.action.to, presentation: 'external' } },
    ]))
  } else if (data.cards.length) {
    content.push(title)
    content.push({ ...group('grid', 'today-list', 'grid', data.cards.map(card => {
      const task = !card.to && card.id.startsWith('task:')
      const taskId = card.id.slice('task:'.length)
      const taskDetail: Route | undefined = task ? { kind: 'route', presentation: 'page',
        ...(taskControls ? taskControls.detail(taskId) : workspaceAgendaDestination(slug, locale, range, { category, task_id: taskId })) } : undefined
      return agendaCard(card, taskDetail, locale)
    })), role: 'list' })
    const { homesFrom, calendarList, paymentsToCollect, listingHomeIds } = categoryDestinations
    // Released iOS Today hosts use this action name for a signed-in dashboard page.
    const link = (id: string, label: string, to: string): Node => ({ ...text(id, platformText(locale, label), 'filter'), action: route(to, 'website-content') })
    if (homesFrom) content.push(link('today-category-homes-calendar', 'cms.homes', businessCalendarLink(slug, { view: 'homes', from: homesFrom }).to))
    if (calendarList) content.push(link('today-category-calendar', 'cms.open_calendar', businessCalendarLink(slug, { view: 'list', ...calendarList }).to))
    if (paymentsToCollect) content.push(link('today-category-payments', 'cms.payments_to_collect', base + '/payments/unpaid'))
    if (categoryDestinations.canEditListing && listingHomeIds?.length === 1) content.push(link('today-category-publication', 'cms.listing_status', productEditorPath(slug, listingHomeIds[0]!) + '/publication?kind=stay'))
    else if (listingHomeIds?.length) content.push(link('today-category-listings', 'cms.homes', catalogFilterLink(slug, 'stay').to))
  } else if (!cleaningAssignments.length) {
    styles.empty_image = { width: 112, height: 112, image_fit: 'contain' }
    content.push(group('column', 'today-empty', 'empty', [{ id: 'today-empty-image', kind: 'image', url: '/images/empty-states/tasks.webp', style: 'empty_image' },
      taskControls ? { ...text('tasks-empty-text', platformText(locale, 'cms.no_results_found'), 'heading'), role: 'status' } : title]))
  }
  const sheet = notification ? notificationSheet(notification.platforms, notification.detail, styles, locale) : undefined
  return agendaScreenSchema.parse({
    title: taskControls?.title ?? platformText(locale, 'cms.today'), presentation: dashboardPresentation,
    layout: { header, body: group('column', 'today-body', 'body', content), styles },
    refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS, sheet,
  })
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
      { kind: 'text', id: 'notification-error', style: 'error', role: 'alert', condition: 'device_error', binding: 'device_error' },
      group('column', 'notification-actions', 'actions', [
        { id: 'notification-enable', kind: 'text', style: 'primary', binding: 'device_actions' },
        { ...text('notification-dismiss', platformText(locale, 'cms.not_now'), 'secondary'), action: dismiss },
      ]),
    ]),
  }
}

export function toolbarFilters(styles: DashboardLayout['styles']) {
  styles.toolbar_filter = { ...styles.filter, font_size: 14, padding_x: 10 }
  styles.toolbar_filter_on = { ...styles.filter_on, font_size: 14, padding_x: 10 }
}

export function agendaStyles(): DashboardLayout['styles'] {
  const p = dashboardPresentation
  const surface: DashboardLayoutStyle = { fill_width: true, padding_x: p.card_padding, padding_y: p.card_padding,
    radius: p.corner_radius, background: 'card', foreground: 'text', border_width: p.card_border_width, border_color: 'card',
    shadow: { blur: p.shadow_radius, offset_y: p.shadow_offset_y, opacity: p.shadow_opacity } }
  const type = (size: number, weight: number, lineHeight: number, family: 'Poppins' | 'Jost' = 'Poppins'): DashboardLayoutStyle =>
    ({ font_family: family, font_size: size, font_weight: weight, line_height: lineHeight, foreground: 'text' })
  const chip: DashboardLayoutStyle = { ...type(15, 600, 20), min_height: 44, padding_x: 18, radius: 22,
    border_width: 1, border_color: 'border', background: 'card', align: 'center', justify: 'center', text_align: 'center' }
  const button = dashboardButton
  const buttonStyle: DashboardLayoutStyle = { ...type(button.label_size, 600, 20), align: 'center', justify: 'center', text_align: 'center',
    min_height: button.min_height, padding_x: button.horizontal_padding, radius: button.corner_radius }
  const heading: DashboardLayoutStyle = { ...type(28, 700, 34, 'Jost'), text_align: 'center', fill_width: true }
  const countText = type(20, 600, 28, 'Jost')
  const styles: DashboardLayout['styles'] = {
    header: { fill_width: true, max_width: 1200, padding_x: p.card_padding, padding_y: p.gap, gap: p.gap, align: 'center', justify: 'between' },
    filters: { gap: p.gap, align: 'center' }, filter: chip, filter_on: { ...chip, background: 'text', foreground: 'background', border_color: 'text' },
    launcher: { width: 44, height: 44, radius: 22, background: 'card', foreground: 'text', border_width: 1, border_color: 'border', justify: 'center', align: 'center' },
    icon: { width: 20, height: 20, foreground: 'text', image_fit: 'contain' },
    body: { fill_width: true, max_width: 1200, align: 'center', padding_x: p.card_padding, padding_y: p.gap, gap: p.gap },
    grid: { fill_width: true, gap: p.gap, min_column_width: 300, max_column_width: 380, single_column_below: 768, justify: 'center', align: 'start' },
    card: { ...surface, gap: p.gap / 2, align: 'center' },
    card_lead: { fill_width: true, gap: p.gap / 2, align: 'center' },
    graphic: { fill_width: true, image_ratio: 4 / 3, image_fit: 'cover', radius: p.corner_radius },
    art: { width: 72, height: 72, image_fit: 'contain' },
    heading,
    count_heading: { ...heading, align: 'center', justify: 'center', wrap: true },
    count_text: countText,
    count_link: { ...countText, foreground: 'accent', min_height: chip.min_height, justify: 'center' },
    title: { ...type(22, 600, 28, 'Jost'), text_align: 'center', fill_width: true },
    body_text: type(p.body_size, 400, 21), detail: { ...type(p.body_size, 400, 21), foreground: 'secondary' },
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
    error: { ...type(p.body_size, 400, 21), foreground: 'error' }, empty: { fill_width: true, align: 'center', gap: p.gap },
    site: { ...surface, max_width: 792, gap: p.gap, align: 'start' }, preview: { fill_width: true, image_ratio: 16 / 9, preview_viewport_width: 1440, radius: p.corner_radius },
  }
  return styles
}

export function agendaCard(card: TodayItem, taskDetail: Route | undefined, locale: string): DashboardLayoutNode {
  const children: Node[] = []
  const navigate: Route | undefined = taskDetail ?? (card.to ? { ...route(card.to, card.destination?.native
    ?? (isOfferingSetupPath(card.to.split('?')[0]!) ? 'offering_onboarding' : 'dashboard_destination')),
    ...(card.destination ? { query: card.destination.query } : {}), ...(card.draft ? { draft: card.draft } : {}) } : undefined)
  let update: Extract<DashboardLayoutAction, { kind: 'submit' }> | undefined
  if ((card.claim || card.done) && !card.id.startsWith('task:')) throw new Error('Only Today task cards can mutate a task')
  const taskId = card.id.slice('task:'.length)
  if (card.claim) {
    const { path, version } = card.claim
    update = { kind: 'submit', method: 'PATCH', endpoint: path, body: { claim: true, version },
      expect: { task: { id: taskId, version: version + 1, assignee: { you: true } } } }
  } else if (card.done) {
    update = { kind: 'submit', method: 'POST', endpoint: card.done.path, body: {},
      expect: { task: { id: taskId, status: 'done' } } }
  }
  if (card.when) children.push(text('when:' + card.id, card.when, 'body_text'))
  children.push({ id: 'image:' + card.id, kind: 'image',
    url: card.image_url ?? todayIllustration[card.icon], style: card.image_url ? 'graphic' : 'art' })
  children.push(text('title:' + card.id, card.headline, 'title'))
  if (card.line) children.push(text('line:' + card.id, card.line, 'caption'))
  if (navigate && update) children.splice(0, children.length, {
    ...group('column', 'open:' + card.id, 'card_lead', [...children]), action: navigate, accessibility_label: card.headline,
  })
  if (navigate || update) {
    children.push({ id: 'divider:' + card.id, kind: 'divider', style: 'divider' })
    const opensTask = taskDetail && !card.to && !update
    const labels = [text('action-title:' + card.id, opensTask ? platformText(locale, 'cms.details') : card.claim?.label ?? card.action.title, 'action_title')]
    if (!opensTask && card.action.detail) labels.push(text('action-detail:' + card.id, card.action.detail, 'action_detail'))
    const id = (card.claim ? 'today-item-claim:' : card.done ? 'today-item-done:' : 'action:') + card.id
    const row = group('row', id, 'action_row', [group('column', 'action-copy:' + card.id, 'labels', labels),
      glyph('action-icon:' + card.id, update ? 'i-lucide-circle-check' : 'i-lucide-chevron-right', update ? 'checkmark.circle' : 'chevron.right')])
    children.push(update ? { ...row, action: update, accessibility_label: card.claim?.label ?? card.action.title } : row)
  }
  return { ...group('column', 'today-item:' + card.id, 'card', children), role: 'listitem',
    ...(!update && navigate ? { action: navigate, accessibility_label: card.headline } : {}) }
}

/** Upcoming and Today use the same controls as the workspace, with personal visit cards. */
export function personalTodayScreen(range: 'today' | 'upcoming', locale: string, cards: TodayCard[], items: AgendaItem[]) {
  const p = dashboardPresentation
  const styles = agendaStyles()
  styles.personal_list = { fill_width: true, max_width: 640, gap: p.gap }
  styles.visit = { ...styles.card, fill_width: true, align: 'center', justify: 'between', gap: 24 }
  styles.personal_art = { width: 60, height: 60, image_fit: 'contain' }
  styles.personal_photo = { width: 60, height: 60, radius: 30, image_fit: 'cover' }
  styles.empty_image = { width: 112, height: 112, image_fit: 'contain' }
  const header = group('row', 'today-toolbar', 'header', [agendaFilters(personalAgendaFilters(locale), range, locale)])
  const rows = cards.map((card, index): Node => {
    const conversation = items[index]?.conversation_id
    if (!conversation) throw new Error('A booked visit is missing its conversation')
    const visual = card.image_url ?? todayIllustration[card.image_icon === 'i-lucide-house' ? 'i-lucide-house' : 'i-lucide-calendar-check']
    const labels = [
      text('when:' + card.id, card.eyebrow, 'detail'),
      text('title:' + card.id, card.headline, 'action_title'),
    ]
    if (card.description) labels.push(text('detail:' + card.id, card.description, 'detail'))
    return { ...group('row', 'today-card:' + card.id, 'visit', [
      group('column', 'copy:' + card.id, 'labels', labels),
      { id: 'image:' + card.id, kind: 'image', style: card.image_url ? 'personal_photo' : 'personal_art', url: visual },
    ]), role: 'listitem', action: { ...route(card.to, 'guest-conversation'), query: { conversation_id: conversation } } }
  })
  const empty = group('column', 'today-empty', 'empty', [
    { id: 'today-empty-image', kind: 'image', url: '/images/empty-states/calendar.webp', style: 'empty_image' },
    { ...text('today-title', platformText(locale, range === 'today' ? 'cms.no_bookings_today' : 'cms.no_upcoming_bookings'), 'heading'), role: 'heading' },
  ])
  const body = group('column', 'today-body', 'body', [
    rows.length ? { ...group('column', 'today-list', 'personal_list', rows), role: 'list' } : empty,
  ])
  return agendaScreenSchema.parse({
    title: platformText(locale, 'cms.today'), presentation: dashboardPresentation,
    layout: { header, body, styles }, refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS,
  })
}
