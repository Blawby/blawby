import { HTTPError, type H3Event } from 'nitro'
import { MAX_MESSAGE_PHOTOS } from '~/server/domain/guest-threads/attachments'
import { isJobTask, JOB_NOTES_MAX, maintenanceAssignees, parseTaskListQuery, prepareTask, prepareTaskList, TASK_NOTES_MAX, taskAssignees, taskAssigneesQuery, taskStatusLabelKey, taskViewer, type TaskListQuery } from '~/server/domain/tasks'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { bookingColumns } from '~/server/utils/booking-detail-screen'
import { guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { taskCollectionPath } from '~/shared/task-form'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { formatCalendarDate, formatTimestamp, localDateAt } from '~/utils/timezone'

type Text = (key: string, values?: Record<string, string | number>) => string
const LEAVES = ['task', 'complete', 'skip', 'decline', 'edit'] as const
type TaskLeaf = typeof LEAVES[number]

const endpoint = (slug: string, query: Record<string, string>) => '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'tasks', ...query })
const tasksPath = (slug: string) => `/dashboard/${encodeURIComponent(slug)}/tasks`
type Task = Awaited<ReturnType<ReturnType<typeof prepareTask>['read']>>
/** What stands where a task's picture would be. */
const KIND_ICONS: Record<Task['kind'], string> = { turnover: 'i-lucide-brush-cleaning', message_delivery: 'i-lucide-message-circle', booking_review: 'i-lucide-calendar-check', booking_change: 'i-lucide-calendar-clock',
  maintenance: 'i-lucide-wrench', order_fulfillment: 'i-lucide-package', custom: 'i-lucide-list-checks' }

/** The day the work or its booking is, said once, so two tasks with the same title and place are told apart: "Overdue since Wed, Dec 9 · 11:00 AM", "Fri, Jan 8 – Mon, Jan 11", "Ship by Wed, Dec 9". `dated`: the row stands under its day already. */
function taskWhen(task: Task, dated = false): string | null {
  if (task.status !== 'open') return task.sheet.date
  if (task.kind === 'booking_review' || task.kind === 'booking_change') return task.detail ?? task.sheet.date
  if (task.kind === 'message_delivery') return task.status_line
  if (task.kind === 'order_fulfillment') return task.overdue ?? task.when ?? task.sheet.date
  return [dated ? null : task.overdue ?? task.sheet.date, task.when].filter(Boolean).join(' · ') || null
}
type TaskList = Awaited<ReturnType<ReturnType<typeof prepareTaskList>['read']>>

function historyParams(list: TaskListQuery, after = list.after): Record<string, string> {
  return {
    range: 'history', ...(list.assignee !== 'all' ? { assignee: list.assignee } : {}),
    ...(list.location_id ? { location_id: list.location_id } : {}), ...(list.status ? { status: list.status } : {}),
    ...(list.kind ? { kind: list.kind } : {}), ...(after ? { after } : {}),
  }
}

const historyPath = (base: string, list: TaskListQuery) => `${base}?${new URLSearchParams(historyParams(list))}`

function historyBack(base: string, list: TaskListQuery, back: unknown): TaskListQuery | undefined {
  if (back === undefined) return undefined
  const prefix = `${base}?`
  const invalid = () => new HTTPError({ statusCode: 400, message: 'Choose a valid task history return' })
  if (list.range !== 'history' || typeof back !== 'string' || !back.startsWith(prefix)) throw invalid()
  const supplied = new URLSearchParams(back.slice(prefix.length))
  const returned = parseTaskListQuery(Object.fromEntries(supplied))
  const query = new URLSearchParams(historyParams(returned))
  const current = new URLSearchParams(historyParams(list))
  if (returned.range !== 'history' || supplied.size !== query.size || [...supplied].some(([key, value]) => query.get(key) !== value)) throw invalid()
  query.delete('after')
  current.delete('after')
  if (query.toString() !== current.toString()) throw invalid()
  return returned
}

/** The workspace's tasks: the list Today draws as cards, one task, and the forms that close, skip, decline or edit it, over the tasks API; one batch each. */
export function tasksScreenPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const leaf = typeof query.leaf === 'string' ? query.leaf : 'index'
  const base = tasksPath(slug)
  if (leaf === 'index') {
    const list = parseTaskListQuery(query)
    const origin = historyBack(base, list, query.back)
    const plan = prepareTaskList(list, undefined, applicationLocale(event))
    return { slug, statements: plan.queries, read: async ({ env, organization, rows }) =>
      taskList(event, slug, list, await plan.read(rows, await taskViewer(memberAccessPrincipal(organization, { env, event }))), origin) }
  }
  if (!(LEAVES as readonly string[]).includes(leaf)) throw new HTTPError({ statusCode: 404, message: 'Task screen not found' })
  if (typeof query.task_id !== 'string' || !query.task_id) throw new HTTPError({ statusCode: 400, message: 'Choose a task' })
  const plan = prepareTask(query.task_id, { includeOutcomeConversation: leaf === 'task' || leaf === 'complete' || leaf === 'skip', locale: applicationLocale(event) })
  const history = query.range === 'history' || query.back !== undefined ? parseTaskListQuery(query) : undefined
  const back = history && (historyBack(base, history, query.back) ?? history)
  const backTo = back ? historyPath(base, back) : base
  // Only someone who can assign work reads who it can go to.
  const assigners = { sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['assign'] }))} THEN ${BATCH_VIEWER.organization} END` }
  return { slug, statements: [...plan.queries, ...leaf === 'edit' ? [taskAssigneesQuery(assigners)] : []], read: async resources => {
    const task = await plan.read(resources.rows.slice(0, plan.queries.length), await taskViewer(memberAccessPrincipal(resources.organization, { env: resources.env, event })))
    const outcomeConversationId = task.kind === 'maintenance' || task.booking_id ? plan.outcomeConversationId(resources.rows) : null
    return readTask(event, slug, task, leaf as TaskLeaf, resources, leaf === 'edit' ? resources.rows[plan.queries.length]!.results : [], backTo, outcomeConversationId)
  } }
}

function taskList(event: H3Event, slug: string, list: TaskListQuery, { sections, next_cursor }: TaskList, origin: TaskListQuery | undefined): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const base = tasksPath(slug)
  const filter = (value: string, label: string, params: Record<string, string>) => {
    const search = new URLSearchParams(params)
    return { value, label, to: search.size ? `${base}?${search}` : base, document: { kind: 'catalog_screen' as const, endpoint: endpoint(slug, { leaf: 'index', ...params }) } }
  }
  const history = list.range === 'history'
  // An appended row leaves its visible index pane in place and supplies its own cursor page to the detail's Back action.
  const context = history ? { ...historyParams(origin ?? list), ...(origin && { back: historyPath(base, list) }) } : {}
  const suffix = history ? '?' + new URLSearchParams(context) : ''
  const groups = sections.map(section => ({ id: section.id,
    label: section.id === 'history' ? '' : section.id === 'open' ? t('today') : section.id === 'done' ? t('done') : formatCalendarDate(section.id, locale, { weekday: 'long', month: 'short', day: 'numeric' }) }))
  const items: CatalogRow[] = sections.flatMap(section => section.tasks.map(task => {
    const summary = history
      ? [t(taskStatusLabelKey(task)), formatTimestamp(task.outcome!.closed_at, locale, task.timezone, { dateStyle: 'medium', timeStyle: 'short' }), task.sheet.heading, task.place, taskWhen(task)]
      : [task.place, taskWhen(task, section.id !== 'open' && section.id !== 'done'), task.status_line]
    return {
      id: task.id, label: task.title, group: section.id, image: task.image_url, icon: KIND_ICONS[task.kind], ...(task.overdue ? { badge: { label: t('overdue'), tone: 'error' as const } } : {}),
      summary: [...new Set(summary.filter(Boolean))].join(' · '),
      to: `${base}/${encodeURIComponent(task.id)}${suffix}`, document: { kind: 'catalog_screen', endpoint: endpoint(slug, { leaf: 'task', task_id: task.id, ...context }) },
    }
  }))
  if (next_cursor) {
    const params = historyParams(list, next_cursor)
    const next = filter('history', t('show_more'), params)
    const back = historyPath(base, origin ?? list)
    items.push({ id: 'tasks-history-more', label: next.label, group: 'history', append: true, append_group: 'history', to: next.to,
      document: { kind: 'catalog_screen', endpoint: endpoint(slug, { leaf: 'index', ...params, back }) } })
  }
  return {
    title: platformText(locale, 'cms_metadata.notifications.tasks'), presentation: dashboardPresentation, fields: [], rows: items, groups, back_to: `/dashboard/${encodeURIComponent(slug)}`,
    filters: [filter('today', t('today'), {}), filter('upcoming', t('upcoming'), { range: 'upcoming' }), filter('mine', t('assigned_to_me'), { assignee: 'me' }),
      filter('history', t('closed'), { range: 'history' })],
    image_size: 56, filter_label: t('view'), active_filter: history ? 'history' : list.assignee === 'me' ? 'mine' : list.range,
    ...(items.length ? {} : { empty_title: t('no_tasks_here'), empty_illustration: '/images/empty-states/tasks.webp' }),
  }
}

async function readTask(event: H3Event, slug: string, task: Task, leaf: TaskLeaf, { organization, userId }: MemberResources, members: unknown[], backTo: string, outcomeConversationId: string | null): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const api = `${taskCollectionPath(organization.id)}/${encodeURIComponent(task.id)}`
  const here = `/dashboard/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(task.id)}`
  const unavailable = () => new HTTPError({ statusCode: 404, message: 'This task cannot be changed that way' })
  const form = (title: string, saveLabel: string, fields: CatalogField[], method: 'POST' | 'PATCH', path: string, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: saveLabel, cancel_label: t('cancel'), back_to: here, desktop_cancel: true,
    intro: { title: task.title, rows: [] }, commit: { kind: 'submit_request', path, method, return_to: here, ...base ? { base } : {} },
  })
  const note = (label: string): CatalogField => ({ key: 'note', label, kind: 'textarea', value: '', trim: true, optional: true, omit_empty: true, max_length: JOB_NOTES_MAX })
  const dismissLabel = task.dismiss?.label === 'Dismiss' ? t('dismiss') : t('skip')
  const outcomeConversation = outcomeConversationId ? guestConversationPath(slug, outcomeConversationId) : null
  const conversation = task.checklist ? outcomeConversation : task.conversation_id ? guestConversationPath(slug, task.conversation_id) : null

  if (leaf === 'complete' || leaf === 'skip') {
    if (!task.can[leaf]) throw unavailable()
    if (leaf === 'complete' && task.checklist) {
      if (!outcomeConversation) throw new HTTPError({ statusCode: 409, message: `${t('conversation')} · ${t('pending')}`, data: { code: 'JOB_CONVERSATION_PENDING' } })
      return { title: task.title, presentation: dashboardPresentation, rows: [], fields: [], redirect_to: outcomeConversation }
    }
    const title = leaf === 'complete' ? task.title : dismissLabel
    const label = leaf === 'complete' ? platformText(locale, 'cms_metadata.today.mark_as_done') : dismissLabel
    const document = form(title, label, outcomeConversation ? [note(t('note'))] : [], 'POST', `${api}/${leaf}`)
    if (outcomeConversation && document.commit?.kind === 'submit_request') document.commit.photo_parts = {
      field: 'photos', max_files: MAX_MESSAGE_PHOTOS, ...uploadLimit(locale, MAX_IMAGE_BYTES), unreadable_label: t('the_photo_could_not_be_read'), add_label: t('add_photos'), remove_label: t('remove_photo'),
      limit_label: t('a_message_can_carry_at_most_10_photos'),
    }
    return document
  }
  if (leaf === 'decline') {
    if (!task.can.decline) throw unavailable()
    return form(t('can_t_do_it'), t('can_t_do_it'), [{ key: 'reason', label: t('reason'), kind: 'textarea', value: '', trim: true, optional: true, empty_as_null: true, max_length: 1000 }],
      'POST', `${api}/decline`, { version: task.version })
  }
  if (leaf === 'edit') {
    if (!task.can.edit && !task.can.assign) throw unavailable()
    const fields: CatalogField[] = []
    if (task.can.edit && (task.kind === 'custom' || task.kind === 'maintenance')) fields.push({ key: 'title', label: t('what_needs_doing'), kind: 'text', value: task.title, trim: true, max_length: 200 })
    if (task.can.edit) fields.push({ key: 'notes', label: t('instructions'), kind: 'textarea', value: task.notes ?? '', trim: true, optional: true, empty_as_null: true, max_length: isJobTask(task) ? JOB_NOTES_MAX : TASK_NOTES_MAX })
    if (task.can.assign) {
      const people = task.kind === 'maintenance' ? maintenanceAssignees(members, userId, locale) : taskAssignees(members, userId, locale)
      // A job is always someone's.
      const required = isJobTask(task)
      fields.push({ key: 'assigned_member_id', label: t('assigned'), kind: 'select', value: task.assignee?.id ?? '', empty_as_null: true,
        choices: [...required ? [] : [{ value: '', label: t('unassigned') }], ...people.map(person => ({ value: person.id, label: person.name }))] })
    }
    return form(t('edit_task'), t('save'), fields, 'PATCH', api, { version: task.version })
  }

  // Its state as the shared status chip: a closed task's outcome, or what an open one is waiting on.
  const badge: CatalogRow['badge'] = task.status !== 'open' ? { label: t(taskStatusLabelKey(task)), tone: task.status === 'done' ? 'success' : 'neutral' }
    : task.overdue ? { label: t('overdue'), tone: 'error' }
      : task.error ? { label: t('failed'), tone: 'error' }
        : task.confirmation?.state === 'confirmed' ? { label: t('confirmed'), tone: 'success' }
          : task.confirmation?.state === 'offered' ? { label: platformText(locale, 'cms_metadata.today.available_to_accept'), tone: 'neutral' }
            : task.confirmation ? { label: t('not_confirmed_yet'), tone: 'warning' } : { label: t('open'), tone: 'neutral' }
  // The record reads as a reservation does: the job, its day and its place, then checkout beside check-in, who has it and what they were told.
  const when = taskWhen(task)
  const items: CatalogRow[] = [{ id: 'summary', group: 'summary', heading: true, label: task.title, summary: [when, task.place].filter(Boolean).join('\n'), badge }]
  const { checkout, checkin } = task.sheet
  if (checkout) {
    const sameDay = task.starts_at !== null && task.due_at !== null && localDateAt(new Date(task.starts_at), task.timezone) === localDateAt(new Date(task.due_at), task.timezone)
    const side = (label: string, date: string | null, { time, guest }: typeof checkout) => ({ label, value: [[date, time].filter(Boolean).join(', '), guest].filter(Boolean).join('\n') })
    // A next arrival on a later day already names that day.
    items.push(bookingColumns({ id: 'when', group: 'summary', columns: [side(t('checkout'), task.sheet.date, checkout), ...checkin ? [side(t('check_in'), sameDay ? task.sheet.date : null, checkin)] : []] }))
  }
  const info = (group: string, id: string, label: string, extra: Partial<CatalogRow> = {}) => items.push({ id, label, group, ...extra })
  // A clean's sentence says what the title and the two times above it already do, and a task's own notes are its instructions.
  const said = [task.status_line, checkout || task.detail === task.notes ? null : task.detail].filter((part): part is string => Boolean(part) && part !== when)
  said.forEach((line, index) => info('details', `line-${index}`, line))
  if (task.outcome?.closed_by) info('details', 'closed-by', t('closed_by_value_1', { value_1: task.outcome.closed_by }))
  // The chip already says what an open clean waits on; the person's row says it when the chip says something else.
  const confirmation = task.confirmation && task.confirmation.label !== badge.label ? task.confirmation.label : undefined
  if (task.assignee) info('assigned', 'assignee', task.assignee.name, { avatar: true, image: null, ...(confirmation ? { summary: confirmation } : {}) })
  else if (confirmation) info('assigned', 'assignee', confirmation)
  else if (task.kind === 'custom' && task.status === 'open') info('assigned', 'assignee', t('unassigned'))
  task.confirmation?.declined.forEach((entry, index) => info('assigned', `declined-${index}`, t('value_1_declined', { value_1: entry.name }), entry.reason ? { summary: entry.reason } : {}))
  if (task.notes) info('instructions', 'instructions', task.notes, { paragraph: true, clamp: { lines: 8, more: t('read_more') } })
  if (task.note) info('note', 'note', task.note, { paragraph: true, clamp: { lines: 8, more: t('read_more') } })

  // The one thing to do next is the button; what the task is about opens from the pills under it, each named for what it opens.
  const opensConversation = task.conversation_id !== null && task.path === guestConversationPath(slug, task.conversation_id)
  const opens = task.kind === 'booking_review' || task.kind === 'booking_change' ? t('review') : task.kind === 'order_fulfillment' ? platformText(locale, 'cms_metadata.today.open_order')
    : opensConversation ? t('open_conversation') : platformText(locale, 'cms_metadata.today.open_the_reservation')
  if (task.path) items.push({ id: 'record', label: opens, to: task.path, ...task.action?.type === 'open' ? { group: 'next', button: 'primary' as const }
    : { group: 'links', pill_action: true as const, icon: task.kind === 'order_fulfillment' ? 'i-lucide-package' : opensConversation ? 'i-lucide-message-circle' : 'i-lucide-calendar' } })
  if (conversation && conversation !== task.path) items.push({ id: 'conversation', label: t('open_conversation'), group: 'links', to: conversation, pill_action: true, icon: 'i-lucide-message-circle' })

  const act = (id: string, label: string, extra: Partial<CatalogRow>) => items.push({ id, label, group: 'actions', ...extra })
  const request = (label: string, method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) => ({ kind: 'request' as const, label, requests: [{ path, method, body }] })
  const next = { group: 'next', button: 'primary' as const }
  const leafRow = (id: TaskLeaf, label: string, extra: Partial<CatalogRow> = {}) => act(id, label, { ...extra, to: `${here}/${id}`, document: { kind: 'catalog_screen', endpoint: endpoint(slug, { leaf: id, task_id: task.id }) } })
  if (task.can.accept) act('accept', t('accept'), { ...next, action: request(t('accept'), 'POST', `${api}/accept`, { version: task.version }) })
  else if (task.claim) {
    const claim = platformText(locale, 'cms_metadata.today.claim')
    act('claim', claim, { ...next, action: request(claim, 'PATCH', task.claim.path, { version: task.claim.version, claim: true }) })
  }
  if (task.can.complete) {
    // A turnover with a checklist is done from its conversation, where each item's answer and photo are taken.
    const label = platformText(locale, 'cms_metadata.today.mark_as_done')
    // Until a clean is accepted, accepting it is its button.
    const place = task.can.accept ? {} : next
    if (!task.checklist) leafRow('complete', label, place)
    else if (outcomeConversation) act('complete', label, { ...place, to: outcomeConversation })
    else act('complete', label, { ...place, disabled: true, summary: `${t('conversation')} · ${t('pending')}` })
  }
  if (task.can.edit || task.can.assign) leafRow('edit', t('edit_task'))
  if (task.can.decline) leafRow('decline', t('can_t_do_it'))
  if (task.can.skip) leafRow('skip', dismissLabel)
  if (task.can.reopen) act('reopen', t('reopen'), { action: request(t('reopen'), 'POST', `${api}/reopen`, { version: task.version }) })

  return {
    title: task.sheet.heading, presentation: dashboardPresentation, fields: [], rows: items,
    ...(task.outcome?.photos.length ? { gallery: { label: t('photos_5e3147'), urls: task.outcome.photos.map(photo => photo.url),
      ...(task.outcome.photos.some(photo => photo.preview_url) ? { preview_urls: task.outcome.photos.map(photo => photo.preview_url ?? null) } : {}),
      previous_label: t('previous_photo'), next_label: t('next_photo') } } : {}),
    groups: [{ id: 'summary', label: '' }, { id: 'details', label: t('details') }, { id: 'assigned', label: t('assigned') }, { id: 'instructions', label: t('instructions') }, { id: 'note', label: t('note') },
      { id: 'next', label: '' }, { id: 'links', label: '' }, { id: 'actions', label: t('manage') }],
    back_to: backTo,
  }
}
