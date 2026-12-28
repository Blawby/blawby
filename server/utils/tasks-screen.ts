import { taskUpdatePath, type TaskKind, type TaskListQuery, type TaskSection, type TaskView, type TaskViewer } from '~/server/domain/tasks'
import { agendaCard, agendaStyles, toolbarFilters, workspaceAgendaDestination } from '~/server/utils/agenda-layout'
import type { DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'
import { buildPostLoginUrl } from '~/shared/auth/return-target'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { TodayCategory, TodayItem, TodayRange } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import { agendaScreenSchema, TODAY_REFRESH_INTERVAL_SECONDS, type AgendaScreen } from '~/shared/today-screen'
import { formatCalendarDate } from '~/utils/timezone'

type Node = DashboardLayoutNode
type Route = Extract<DashboardLayoutAction, { kind: 'route' }>
const label = (id: string, text: string, style: string): Node => ({ id, kind: 'text', text, style })

const kinds = [
  { values: ['turnover'], label: 'cms.cleans' },
  { values: ['maintenance'], label: 'cms.repairs' },
  { values: ['booking_change'], label: 'cms.change_requests' },
  { values: ['message_delivery'], label: 'cms.messages_that_didn_t_send' },
  { values: ['order_fulfillment'], label: 'cms.insights_orders' },
  { values: ['booking_review', 'custom'], label: 'cms.other_tasks' },
] as const satisfies ReadonlyArray<{ values: readonly TaskKind[]; label: string }>

const countKinds = {
  clean: ['turnover'],
  task: undefined,
  change: ['booking_change'],
  message: ['message_delivery'],
} as const satisfies Partial<Record<TodayCategory, readonly TaskKind[] | undefined>>

export type TaskCountCategory = keyof typeof countKinds

export function isTaskCountCategory(category: unknown): category is TaskCountCategory {
  return typeof category === 'string' && Object.hasOwn(countKinds, category)
}

type CountList = Pick<TaskListQuery, 'assignee' | 'q'> & { range: TodayRange }
type Client = { surface: 'compact' } | { surface: 'native'; webOrigin: string }

export function taskCountDestination(slug: string, locale: string, category: TaskCountCategory, list: CountList, task_id?: string, search = false) {
  return search || list.q || list.assignee !== 'all'
    ? workspaceAgendaDestination(slug, locale, list.range, { ...list, view: 'tasks', category, task_id })
    : workspaceAgendaDestination(slug, locale, list.range, { category, task_id })
}

const icons: Record<TaskKind, TodayItem['icon']> = {
  turnover: 'i-lucide-house', maintenance: 'i-lucide-list-checks', message_delivery: 'i-lucide-calendar-check',
  booking_change: 'i-lucide-calendar-check', booking_review: 'i-lucide-calendar-check',
  order_fulfillment: 'i-lucide-package', custom: 'i-lucide-list-checks',
}

function taskControls({ slug, locale, list, memberId, client, count }: {
  slug: string
  locale: string
  list: TaskListQuery
  memberId: string
  client: Client
  count?: { category: TaskCountCategory; list: CountList }
}) {
  const t = (key: string) => platformText(locale, key)
  const ranges = {
    today: t('cms.today'), upcoming: t('cms.upcoming'), history: t('cms.closed'),
  }
  const all = t('cms.all')
  const mine = t('cms.task_filter_assigned_to_me')
  const styles = agendaStyles()
  styles.tasks_toolbar = { ...styles.filters, gap: 8, fill_width: true, justify: 'start' }
  styles.tasks_header = { ...styles.header, gap: 8, justify: 'start' }
  toolbarFilters(styles)
  styles.tasks_title = { ...styles.title, fill_width: false, grow: true, text_align: 'start',
    ...(client.surface === 'compact' && { max_lines: 1 }) }
  styles.empty_image = { width: 112, height: 112, image_fit: 'contain' }

  const destination = (target: TaskListQuery) =>
    workspaceAgendaDestination(slug, locale, target.range, { ...target, view: 'tasks' })
  const filter = (change: Partial<TaskListQuery>): Route => {
    const target = { ...list, ...change, after: undefined }
    if (change.range === 'history' && target.status === 'open') delete target.status
    if (count && change.range !== 'history') target.status = 'open'
    return { kind: 'route', presentation: 'page', ...destination(target), replace: true }
  }
  const chip = (id: string, text: string, selected: boolean, action: Route): Node => ({
    ...label(id, text, selected ? 'toolbar_filter_on' : 'toolbar_filter'), role: 'tab', selected, action,
  })
  const selectedKinds = new Set(typeof list.kind === 'string' ? [list.kind] : list.kind)
  const title = t('cms_metadata.notifications.tasks')
  const countRoute = (scope: NonNullable<typeof count>, change: Partial<CountList> = {}): Route => ({
    kind: 'route', presentation: 'page', replace: true,
    ...taskCountDestination(slug, locale, scope.category, { ...scope.list, ...change }),
  })
  const kindChips = kinds.map(({ values, label: key }) => {
    const selected = values.some(value => selectedKinds.has(value))
    if (count) return chip('tasks-kind-' + values[0], t(key), selected, selected && selectedKinds.size === 1 ? countRoute(count) : filter({ kind: values }))
    const next = new Set(selectedKinds)
    for (const value of values) {
      if (selected) next.delete(value)
      else next.add(value)
    }
    return chip('tasks-kind-' + values[0], t(key), selected, filter({ kind: [...next] }))
  })
  const assignedToMe = list.assignee === 'me' || list.assignee === memberId
  const assignee = assignedToMe ? 'all' : 'me'
  const returnAction: Route = { kind: 'route', presentation: 'page', replace: true,
    ...workspaceAgendaDestination(slug, locale, list.range === 'history' ? 'today' : list.range) }
  const fullTasks: Node[] = count ? [{ ...label('today-full-tasks', title, 'toolbar_filter'),
    action: { kind: 'route', presentation: 'page', ...destination(list) } }] : []
  const mineChip = { ...label('tasks-assigned-to-me', mine, assignedToMe ? 'toolbar_filter_on' : 'toolbar_filter'), selected: assignedToMe,
    action: count ? countRoute(count, { assignee }) : filter({ assignee }) }
  const allChip = chip('tasks-kind-all', all, !count && !selectedKinds.size, filter({ kind: undefined }))
  const rangeTabs: Node = {
    id: 'tasks-ranges', kind: 'row', style: client.surface === 'native' ? 'tasks_toolbar' : 'tasks_filter_tabs',
    role: 'tablist', accessibility_label: t('cms.work_view'),
    children: (['today', 'upcoming', 'history'] as const).map(range => chip('tasks-' + range, ranges[range], list.range === range,
      count && list.range === range ? countRoute(count) : filter({ range }))),
  }
  const body: Node[] = []
  const search = count ? taskCountDestination(slug, locale, count.category, { ...count.list, q: undefined }, undefined, true)
    : destination({ ...list, q: undefined, after: undefined })
  const heading: Node = { ...label('tasks-title', title, 'tasks_title'), role: 'heading' }
  const header: Node = { id: 'tasks-header', kind: 'row', style: 'tasks_header', children: [
    { ...label('tasks-back', t('cms.back'), 'toolbar_filter'), action: returnAction },
  ] }
  if (client.surface === 'native') {
    // Released layout decoders support ordinary rows and external routes.
    styles.tasks_native_filters = { ...styles.tasks_toolbar, wrap: true }
    body.push(rangeTabs, { id: 'tasks-kind-filters', kind: 'row', style: 'tasks_native_filters', children: [
      ...fullTasks, ...kindChips.filter(chip => chip.selected), mineChip, allChip, ...kindChips.filter(chip => !chip.selected),
    ] })
    if (list.q) body.push(label('tasks-search-query', platformText(locale, 'cms.search_value_1', { value_1: list.q }), 'caption'))
    const redirect = count ? taskCountDestination(slug, locale, count.category, count.list, undefined, true) : destination(list)
    header.children!.push(heading)
    body.push({ ...label('tasks-search-web', t('cms.task_search_on_web'), 'filter'),
      action: { kind: 'route', presentation: 'external', to: new URL(buildPostLoginUrl({ redirect: redirect.to }), client.webOrigin).href },
    })
  } else {
    styles.tasks_filter_tabs = { ...styles.tasks_toolbar, fill_width: false }
    styles.tasks_search_bar = { ...styles.filters, gap: 8, grow: true }
    styles.tasks_search = { ...styles.filter, grow: true, padding_x: 12, align: 'start', text_align: 'start' }
    if (count) styles.tasks_count_strip = { ...styles.tasks_filter_tabs, grow: true }
    const strip: Node = { id: 'tasks-controls', kind: 'scroll_row', style: count ? 'tasks_count_strip' : 'tasks_toolbar', children: [
      rangeTabs,
      { id: 'tasks-kind-filters', kind: 'row', style: 'tasks_filter_tabs', role: 'tablist',
        accessibility_label: t('cms.type'), children: [allChip, mineChip, ...kindChips] },
    ] }
    if (count) body.push({ id: 'tasks-count-row', kind: 'row', style: 'tasks_toolbar', children: [strip, ...fullTasks] })
    header.children!.push({
      id: 'tasks-search-bar', kind: 'search_bar', style: 'tasks_search_bar', ...!count && { text: title }, accessibility_label: t('cms.close_search'), children: [
        count ? heading : strip,
        { id: 'tasks-search', kind: 'search', style: 'tasks_search', input_key: 'q', text: list.q ?? '',
          accessibility_label: t('cms.search_tasks'), action: { kind: 'route', presentation: 'page', replace: true, ...search } },
        { id: 'tasks-search-toggle', kind: 'icon', style: 'launcher', icon: 'i-lucide-search', symbol: 'magnifyingglass',
          accessibility_label: t('cms.search_tasks') },
      ],
    })
  }
  return { title, styles, body, destination, header }
}

export function taskCountControls(slug: string, locale: string, category: TaskCountCategory, list: CountList, memberId: string, client: Client) {
  return taskControls({ slug, locale, list: { ...list, kind: countKinds[category] }, memberId, client, count: { category, list } })
}

export function tasksScreen({ slug, locale, list, viewer, sections, next_cursor, client }: {
  slug: string
  locale: string
  list: TaskListQuery
  viewer: TaskViewer
  sections: readonly TaskSection[]
  next_cursor?: string | null
  client: Client
}): AgendaScreen {
  const t = (key: string) => platformText(locale, key)
  const route = (to: string): Route => ({ kind: 'route', presentation: 'page', to, native: 'dashboard_destination' })
  const { title, styles, body, destination, header } = taskControls({ slug, locale, list, memberId: viewer.memberId, client })

  const visible = sections.filter(section => section.tasks.length)
  if (list.range === 'history') {
    const list_id = 'tasks-list:history'
    const control_id = 'tasks-more'
    body.push({ id: list_id, kind: 'grid', role: 'list', style: 'grid', children: visible.flatMap(section => section.tasks.map(card)) })
    if (next_cursor) {
      const next = destination({ ...list, after: next_cursor })
      // Released native Today decoders support agenda routes for paging.
      body.push({ ...label(control_id, t('cms.show_more'), 'secondary'),
        action: client.surface === 'native'
          ? { kind: 'route', presentation: 'page', ...next, replace: true }
          : { kind: 'append', document: next.document, list_id, control_id } })
    }
  } else {
    for (const section of visible) {
      if (section.title) {
        const heading = list.range === 'today' ? t('cms.closed') : formatCalendarDate(section.id, locale, { weekday: 'long', month: 'short', day: 'numeric' })
        body.push({ ...label('tasks-section:' + section.id, heading, 'heading'), role: 'heading' })
      }
      body.push({ id: 'tasks-list:' + section.id, kind: 'grid', role: 'list', style: 'grid', children: section.tasks.map(card) })
    }
  }
  if (!visible.length) body.push({
    id: 'tasks-empty', kind: 'column', style: 'empty', children: [
      { id: 'tasks-empty-image', kind: 'image', url: '/images/empty-states/tasks.webp', style: 'empty_image' },
      { ...label('tasks-empty-text', t('cms.no_results_found'), 'heading'), role: 'status' },
    ],
  })
  return agendaScreenSchema.parse({
    title, presentation: dashboardPresentation, refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS,
    layout: { styles,
      header,
      body: { id: 'tasks-body', kind: 'column', style: 'body', children: body },
    },
  })

  function card(task: TaskView): Node {
    const done = task.can.complete && (!task.assignee || task.assignee.you) &&
      (task.kind === 'custom' || task.kind === 'maintenance')
    const detail: Route = { kind: 'route', presentation: 'page',
      ...workspaceAgendaDestination(slug, locale, list.range, { ...list, view: 'tasks', task_id: task.id }) }
    const item = agendaCard({
      id: 'task:' + task.id, headline: task.title, icon: icons[task.kind], image_url: task.image_url,
      when: task.when, line: task.status_line,
      to: detail.to, destination: null, draft: null,
      action: {
        title: t(done ? 'cms_metadata.today.mark_as_done' : 'cms.details'),
        detail: task.error ?? task.detail ?? '',
      },
      done: done ? { path: taskUpdatePath(viewer.principal.organizationId, task.id) + '/complete' } : null,
      ...(task.claim && { claim: { ...task.claim, label: t(task.kind === 'turnover' ? 'cms.accept' : 'cms_metadata.today.claim') } }),
    }, detail, locale)
    if (task.action?.type !== 'open') return item
    const subject = task.kind === 'order_fulfillment' ? 'cms_metadata.today.open_order'
      : task.kind === 'message_delivery' ? (task.conversation_id ? 'cms.open_conversation' : 'cms_metadata.today.open_the_reservation')
        : 'cms.review'
    return { id: 'tasks-item:' + task.id, kind: 'column', style: 'labels', children: [
      item, { ...label('tasks-subject:' + task.id, t(subject), 'filter'), action: route(task.action.path) },
    ] }
  }
}
