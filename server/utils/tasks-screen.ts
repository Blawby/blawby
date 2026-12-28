import { taskUpdatePath, type TaskKind, type TaskListQuery, type TaskPerson, type TaskSection, type TaskView, type TaskViewer } from '~/server/domain/tasks'
import { agendaCard, agendaStyles, workspaceAgendaFilters } from '~/server/utils/agenda-layout'
import type { DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { TodayItem } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import { agendaScreenSchema, TODAY_REFRESH_INTERVAL_SECONDS, type AgendaScreen } from '~/shared/today-screen'
import { formatCalendarDate } from '~/utils/timezone'

type Node = DashboardLayoutNode
type Route = Extract<DashboardLayoutAction, { kind: 'route' }>
type AgendaQuery = Omit<TaskListQuery, 'kind'> & { kind?: string; q?: string }

const kinds = [
  { values: ['turnover'], label: 'cms.task_filter_cleans' },
  { values: ['maintenance'], label: 'cms.task_filter_repairs' },
  { values: ['message_delivery'], label: 'cms.task_filter_failed_messages' },
  { values: ['booking_change'], label: 'cms.task_filter_change_requests' },
  { values: ['order_fulfillment'], label: 'cms.insights_orders' },
  { values: ['booking_review', 'custom'], label: 'cms.task_filter_other_tasks' },
] as const satisfies ReadonlyArray<{ values: readonly TaskKind[]; label: string }>

const icons: Record<TaskKind, TodayItem['icon']> = {
  turnover: 'i-lucide-house', maintenance: 'i-lucide-list-checks', message_delivery: 'i-lucide-calendar-check',
  booking_change: 'i-lucide-calendar-check', booking_review: 'i-lucide-calendar-check',
  order_fulfillment: 'i-lucide-package', custom: 'i-lucide-list-checks',
}

function taskParams(list: AgendaQuery) {
  return new URLSearchParams({
    view: 'tasks',
    range: list.range,
    ...(list.assignee !== 'all' && { assignee: list.assignee }),
    ...(list.status && { status: list.status }),
    ...(list.location_id && { location_id: list.location_id }),
    ...(list.kind && { kind: list.kind }),
    ...(list.q && { q: list.q }),
  })
}

export const tasksAgendaPath = (slug: string, list: AgendaQuery) =>
  `/dashboard/${encodeURIComponent(slug)}?${taskParams(list)}`

export function tasksScreen({ slug, locale, list, viewer, sections, assignees, locations, client }: {
  slug: string
  locale: string
  list: AgendaQuery
  viewer: TaskViewer
  sections: readonly TaskSection[]
  assignees: ReadonlyArray<Pick<TaskPerson, 'id' | 'name' | 'you'>>
  locations: ReadonlyArray<{ id: string; label: string }>
  client: { surface: 'web' } | { surface: 'native'; webOrigin: string }
}): AgendaScreen {
  const t = (key: string) => platformText(locale, key)
  const base = `/dashboard/${encodeURIComponent(slug)}`
  const title = t('cms_metadata.notifications.tasks')
  const all = t('cms.all')
  const mine = t('cms.task_filter_assigned_to_me')
  const styles = agendaStyles()
  styles.tasks_toolbar = { ...styles.filters, fill_width: true, wrap: true, justify: 'center' }
  styles.tasks_header = { ...styles.header, justify: 'start' }
  styles.tasks_selected_label = { ...styles.action_title, foreground: 'background' }
  styles.empty_image = { width: 112, height: 112, image_fit: 'contain' }

  const label = (id: string, text: string, style: string): Node => ({ id, kind: 'text', text, style })
  const route = (to: string): Route => ({ kind: 'route', presentation: 'page', to, native: 'dashboard_destination' })
  const filter = (change: Partial<AgendaQuery>): Route => {
    const target = { ...list, ...change }
    const params = taskParams(target)
    params.set('document', 'true')
    params.set('org', slug)
    params.set('locale', locale)
    return {
      ...route(tasksAgendaPath(slug, target)), replace: true,
      document: { kind: 'agenda', endpoint: '/api/dashboard/today?' + params, refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS },
    }
  }
  const chip = (id: string, text: string, selected: boolean, action: Route): Node => ({
    ...label(id, text, selected ? 'filter_on' : 'filter'), role: 'tab', selected, action,
  })
  const menu = (id: string, title: string, choices: Array<{ label: string; action: Route }>, selected?: string): Node => ({
    id, kind: 'menu', style: selected !== undefined ? 'filter_on' : 'filter', accessibility_label: selected ?? title,
    children: [label(id + '-label', selected ?? title, selected !== undefined ? 'tasks_selected_label' : 'action_title')],
    options: choices.map(choice => ({ ...choice, icon: 'i-lucide-chevron-right', symbol: 'chevron.right' })),
  })

  const selectedKinds = new Set(list.kind?.split(',') ?? [])
  const categories: Node = {
    id: 'tasks-kind-filters', kind: 'row', style: 'tasks_toolbar', role: 'tablist', accessibility_label: t('cms.type'),
    children: [
      chip('tasks-kind-all', all, !selectedKinds.size, filter({ kind: undefined })),
      ...kinds.map(({ values, label: key }) => {
        const selected = values.some(value => selectedKinds.has(value))
        const next = new Set(selectedKinds)
        for (const value of values) {
          if (selected) next.delete(value)
          else next.add(value)
        }
        return chip('tasks-kind-' + values[0], t(key), selected, filter({ kind: [...next].join(',') || undefined }))
      }),
    ],
  }

  const assigneeChoices = viewer.manage ? assignees.filter(person => !person.you) : []
  const selectedAssignee = assigneeChoices.find(person => person.id === list.assignee)
  const statuses = ['open', 'done', 'skipped', 'cancelled'] as const
  const filters: Node[] = [
    menu('tasks-assignee', t('cms.assigned'), [
      { label: all, action: filter({ assignee: 'all' }) },
      { label: mine, action: filter({ assignee: 'me' }) },
      ...assigneeChoices.map(person => ({ label: person.name, action: filter({ assignee: person.id }) })),
    ], list.assignee === 'all' ? undefined : list.assignee === 'me' || list.assignee === viewer.memberId ? mine : selectedAssignee?.name ?? t('cms.assigned')),
    menu('tasks-status', t('cms.status'), [
      { label: all, action: filter({ status: undefined }) },
      ...statuses.map(status => ({ label: t('cms.' + status), action: filter({ status }) })),
    ], list.status && t('cms.' + list.status)),
  ]
  if (locations.length || list.location_id) {
    const location = locations.find(place => place.id === list.location_id)
    filters.push(menu('tasks-location', t('cms.location'), [
      { label: t('cms.all_locations'), action: filter({ location_id: undefined }) },
      ...locations.map(place => ({ label: place.label, action: filter({ location_id: place.id }) })),
    ], list.location_id ? location?.label ?? t('cms.location') : undefined))
  }
  if (list.assignee !== 'all' || list.status || list.location_id || list.kind || list.q) {
    filters.push({ ...label('tasks-clear', t('cms.clear'), 'filter'),
      action: filter({ assignee: 'all', status: undefined, location_id: undefined, kind: undefined, q: undefined }) })
  }

  const agendaReturn = workspaceAgendaFilters(slug, locale).find(item => item.value === list.range)!
  const returnAction: Route = { ...route(agendaReturn.to), document: agendaReturn.document }
  const body: Node[] = [
    { id: 'tasks-ranges', kind: 'row', style: 'tasks_toolbar', role: 'tablist', accessibility_label: t('cms.work_view'),
      children: (['today', 'upcoming'] as const).map(range => chip('tasks-' + range, t('cms.' + range), list.range === range, filter({ range }))) },
    categories,
    { id: 'tasks-filters', kind: 'row', style: 'tasks_toolbar', children: filters },
  ]
  if (client.surface === 'web') {
    styles.tasks_search = { ...styles.filter, fill_width: true, max_width: 380, align: 'start', text_align: 'start' }
    body.push({ id: list.q ? 'tasks-search-active' : 'tasks-search', kind: 'search', style: 'tasks_search', input_key: 'q', text: list.q ?? '',
      accessibility_label: t('cms.search'), action: route(tasksAgendaPath(slug, { ...list, q: undefined })) })
  } else {
    if (list.q) body.push(label('tasks-search-query', platformText(locale, 'cms.search_value_1', { value_1: list.q }), 'caption'))
    body.push({ ...label('tasks-search-web', t('cms.task_search_on_web'), 'filter'),
      action: { kind: 'route', presentation: 'external', to: new URL(tasksAgendaPath(slug, list), client.webOrigin).href } })
  }

  const visible = sections.filter(section => section.tasks.length)
  for (const section of visible) {
    if (section.title) {
      const heading = list.range === 'today' ? t('cms.closed') : formatCalendarDate(section.id, locale, { weekday: 'long', month: 'short', day: 'numeric' })
      body.push({ ...label('tasks-section:' + section.id, heading, 'heading'), role: 'heading' })
    }
    body.push({ id: 'tasks-list:' + section.id, kind: 'grid', role: 'list', style: 'grid', children: section.tasks.map(card) })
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
      header: { id: 'tasks-header', kind: 'row', style: 'tasks_header', children: [
        { ...label('tasks-back', t('cms.back'), 'filter'), action: returnAction },
        { ...label('tasks-title', title, 'heading'), role: 'heading' },
      ] },
      body: { id: 'tasks-body', kind: 'column', style: 'body', children: body },
    },
  })

  function card(task: TaskView): Node {
    const done = task.can.complete && (!task.assignee || task.assignee.you) &&
      (task.kind === 'custom' || task.kind === 'maintenance')
    const item = agendaCard({
      id: 'task:' + task.id, headline: task.title, icon: icons[task.kind], image_url: task.image_url,
      when: task.when, line: task.status_line,
      to: `${base}/tasks/${encodeURIComponent(task.id)}?${taskParams(list)}`, destination: null, draft: null,
      action: {
        title: t(done ? 'cms_metadata.today.mark_as_done' : 'cms.details'),
        detail: task.error ?? task.detail ?? '',
      },
      done: done ? { path: taskUpdatePath(viewer.principal.organizationId, task.id) + '/complete' } : null,
      ...(task.claim && { claim: { ...task.claim, label: t(task.kind === 'turnover' ? 'cms.accept' : 'cms_metadata.today.claim') } }),
    })
    if (task.action?.type !== 'open') return item
    const subject = task.kind === 'order_fulfillment' ? 'cms_metadata.today.open_order'
      : task.kind === 'message_delivery' ? (task.conversation_id ? 'cms.open_conversation' : 'cms_metadata.today.open_the_reservation')
        : 'cms.review'
    return { id: 'tasks-item:' + task.id, kind: 'column', style: 'labels', children: [
      item, { ...label('tasks-subject:' + task.id, t(subject), 'filter'), action: route(task.action.path) },
    ] }
  }
}
