import { taskUpdatePath, type TaskKind, type TaskListQuery, type TaskSection, type TaskView, type TaskViewer } from '~/server/domain/tasks'
import { agendaCard, agendaStyles, workspaceAgendaDestination } from '~/server/utils/agenda-layout'
import type { DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'
import { buildPostLoginUrl } from '~/shared/auth/return-target'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { TodayItem } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import { agendaScreenSchema, TODAY_REFRESH_INTERVAL_SECONDS, type AgendaScreen } from '~/shared/today-screen'
import { formatCalendarDate } from '~/utils/timezone'

type Node = DashboardLayoutNode
type Route = Extract<DashboardLayoutAction, { kind: 'route' }>

const kinds = [
  { values: ['turnover'], label: 'cms.cleans' },
  { values: ['maintenance'], label: 'cms.repairs' },
  { values: ['booking_change'], label: 'cms.change_requests' },
  { values: ['message_delivery'], label: 'cms.messages_that_didn_t_send' },
  { values: ['order_fulfillment'], label: 'cms.insights_orders' },
  { values: ['booking_review', 'custom'], label: 'cms.other_tasks' },
] as const satisfies ReadonlyArray<{ values: readonly TaskKind[]; label: string }>

const icons: Record<TaskKind, TodayItem['icon']> = {
  turnover: 'i-lucide-house', maintenance: 'i-lucide-list-checks', message_delivery: 'i-lucide-calendar-check',
  booking_change: 'i-lucide-calendar-check', booking_review: 'i-lucide-calendar-check',
  order_fulfillment: 'i-lucide-package', custom: 'i-lucide-list-checks',
}

export function tasksScreen({ slug, locale, list, viewer, sections, next_cursor, client }: {
  slug: string
  locale: string
  list: TaskListQuery
  viewer: TaskViewer
  sections: readonly TaskSection[]
  next_cursor?: string | null
  client: { surface: 'web' } | { surface: 'native'; webOrigin: string }
}): AgendaScreen {
  const t = (key: string) => platformText(locale, key)
  const ranges = {
    today: t('cms.today'), upcoming: t('cms.upcoming'), history: t('cms.closed'),
  }
  const all = t('cms.all')
  const mine = t('cms.task_filter_assigned_to_me')
  const styles = agendaStyles()
  styles.tasks_toolbar = { ...styles.filters, fill_width: true, wrap: true, justify: 'center' }
  styles.tasks_header = { ...styles.header, justify: 'start' }
  styles.empty_image = { width: 112, height: 112, image_fit: 'contain' }

  const label = (id: string, text: string, style: string): Node => ({ id, kind: 'text', text, style })
  const route = (to: string): Route => ({ kind: 'route', presentation: 'page', to, native: 'dashboard_destination' })
  const destination = (target: TaskListQuery) =>
    workspaceAgendaDestination(slug, locale, target.range, { ...target, view: 'tasks' })
  const filter = (change: Partial<TaskListQuery>): Route => {
    const target = { ...list, ...change, after: undefined }
    return { kind: 'route', presentation: 'page', ...destination(target), replace: true }
  }
  const chip = (id: string, text: string, selected: boolean, action: Route): Node => ({
    ...label(id, text, selected ? 'filter_on' : 'filter'), role: 'tab', selected, action,
  })
  const selectedKinds = new Set(typeof list.kind === 'string' ? [list.kind] : list.kind)
  const kindLabels = kinds.filter(({ values }) => values.some(value => selectedKinds.has(value))).map(({ label }) => t(label))
  const title = [ranges[list.range], kindLabels.length ? new Intl.ListFormat(locale).format(kindLabels) : t('cms_metadata.notifications.tasks')].join(' · ')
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
        return chip('tasks-kind-' + values[0], t(key), selected, filter({ kind: [...next] }))
      }),
    ],
  }

  const assignedToMe = list.assignee === 'me' || list.assignee === viewer.memberId
  const returnAction: Route = { kind: 'route', presentation: 'page', replace: true,
    ...workspaceAgendaDestination(slug, locale, list.range === 'history' ? 'today' : list.range) }
  const body: Node[] = [
    { id: 'tasks-ranges', kind: 'row', style: 'tasks_toolbar', role: 'tablist', accessibility_label: t('cms.work_view'),
      children: (['today', 'upcoming', 'history'] as const).map(range => chip('tasks-' + range, ranges[range], list.range === range, filter({ range }))) },
    categories,
    { id: 'tasks-filters', kind: 'row', style: 'tasks_toolbar', role: 'tablist', accessibility_label: t('cms.assigned'),
      children: [chip('tasks-assigned-to-me', mine, assignedToMe, filter({ assignee: assignedToMe ? 'all' : 'me' }))] },
  ]
  if (client.surface === 'web') {
    styles.tasks_search = { ...styles.filter, fill_width: true, max_width: 380, align: 'start', text_align: 'start' }
    body.push({ id: 'tasks-search', kind: 'search', style: 'tasks_search', input_key: 'q', text: list.q ?? '',
      accessibility_label: t('cms.search_tasks'), action: { kind: 'route', presentation: 'page', to: filter({}).to } })
  } else {
    if (list.q) body.push(label('tasks-search-query', platformText(locale, 'cms.search_value_1', { value_1: list.q }), 'caption'))
    body.push({ ...label('tasks-search-web', t('cms.task_search_on_web'), 'filter'),
      action: { kind: 'route', presentation: 'external', to: new URL(buildPostLoginUrl({ redirect: destination(list).to }), client.webOrigin).href } })
  }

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
