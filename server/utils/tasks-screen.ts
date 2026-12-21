import { HTTPError, type H3Event } from 'nitro'
import { MAX_MESSAGE_PHOTOS } from '~/server/domain/guest-threads/attachments'
import { isJobTask, JOB_NOTES_MAX, maintenanceAssignees, parseTaskListQuery, prepareTask, prepareTaskList, TASK_NOTES_MAX, taskAssignees, taskAssigneesQuery, taskStatusLabelKey, taskViewer, type TaskListQuery } from '~/server/domain/tasks'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { taskCollectionPath } from '~/shared/task-form'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { formatCalendarDate, formatTimestamp } from '~/utils/timezone'

type Text = (key: string, values?: Record<string, string | number>) => string
const LEAVES = ['task', 'complete', 'skip', 'decline', 'edit'] as const
type TaskLeaf = typeof LEAVES[number]

const endpoint = (slug: string, query: Record<string, string>) => '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'tasks', ...query })
const tasksPath = (slug: string) => `/dashboard/${encodeURIComponent(slug)}/tasks`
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
      ? [t(taskStatusLabelKey(task)), formatTimestamp(task.outcome!.closed_at, locale, task.timezone, { dateStyle: 'medium', timeStyle: 'short' }), task.sheet.heading, task.place]
      : [task.overdue, task.overdue && task.kind === 'order_fulfillment' ? null : task.when, task.place, task.status_line]
    return {
      id: task.id, label: task.title, group: section.id, image: task.image_url, ...(task.overdue ? { badge: { label: t('overdue'), tone: 'error' as const } } : {}),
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
    filter_label: t('view'), active_filter: history ? 'history' : list.assignee === 'me' ? 'mine' : list.range,
    ...(items.length ? {} : { empty_title: t('no_tasks_here'), empty_illustration: '/images/empty-states/tasks.webp' }),
  }
}

async function readTask(event: H3Event, slug: string, task: Awaited<ReturnType<ReturnType<typeof prepareTask>['read']>>, leaf: TaskLeaf, { organization, userId }: MemberResources, members: unknown[], backTo: string, outcomeConversationId: string | null): Promise<CatalogScreenDocument> {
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
  // Where the work is, or its subject's short name (the guest, home or order); never the screen's own title again.
  const subject = task.place ?? (task.sheet.title && task.sheet.title !== task.title ? task.sheet.title : task.sheet.heading)
  const items: CatalogRow[] = [{ id: 'summary', group: 'summary', heading: true, label: subject,
    // The day once: "Overdue since Wed, Dec 9" names it, and an open order's "Ship by Wed, Dec 9" is its day; a clean's times follow its day.
    summary: (task.kind === 'order_fulfillment' ? [task.overdue ?? task.when ?? task.sheet.date] : [task.overdue ?? task.sheet.date, task.when]).filter(Boolean).join(' · '),
    ...(task.assignee ? { avatars: [{ label: task.assignee.name, image: null }] } : {}), badge }]
  const info = (id: string, label: string, extra: Partial<CatalogRow> = {}) => items.push({ id, label, group: 'details', ...extra })
  for (const side of [task.sheet.checkout, task.sheet.checkin]) if (side) info(side.label, [side.label === 'Checkout' ? t('checkout') : t('check_in'), side.time, side.guest].filter(Boolean).join(' · '))
  const said = [...new Set([task.status_line, task.detail, task.notes, task.outcome?.note ?? task.note].filter((part): part is string => Boolean(part)))]
  said.forEach((line, index) => info(`line-${index}`, line))
  if (task.assignee) info('assignee', t('assigned_to_value_1', { value_1: task.assignee.name }))
  if (task.confirmation) {
    // The chip says whether it is confirmed; the row names who confirmed it.
    if (task.confirmation.state === 'confirmed') info('confirmation', task.confirmation.label)
    task.confirmation.declined.forEach((entry, index) => info(`declined-${index}`, t('value_1_declined', { value_1: entry.name }), entry.reason ? { summary: entry.reason } : {}))
  }
  if (task.outcome?.closed_by) info('closed-by', t('closed_by_value_1', { value_1: task.outcome.closed_by }))

  const link = (id: string, label: string, to: string) => items.push({ id, label, group: 'links', to })
  // Each link says what it opens.
  const opens = task.kind === 'booking_review' || task.kind === 'booking_change' ? t('review') : task.kind === 'order_fulfillment' ? platformText(locale, 'cms_metadata.today.open_order')
    : task.conversation_id && task.path === guestConversationPath(slug, task.conversation_id) ? t('open_conversation') : platformText(locale, 'cms_metadata.today.open_the_reservation')
  if (task.path) link('record', opens, task.path)
  if (conversation && conversation !== task.path) link('conversation', t('open_conversation'), conversation)

  const act = (id: string, label: string, extra: Partial<CatalogRow>) => items.push({ id, label, group: 'actions', ...extra })
  const request = (label: string, method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) => ({ kind: 'request' as const, label, requests: [{ path, method, body }] })
  const leafRow = (id: TaskLeaf, label: string) => act(id, label, { to: `${here}/${id}`, document: { kind: 'catalog_screen', endpoint: endpoint(slug, { leaf: id, task_id: task.id }) } })
  if (task.can.accept) act('accept', t('accept'), { action: request(t('accept'), 'POST', `${api}/accept`, { version: task.version }) })
  else if (task.claim) {
    const claim = platformText(locale, 'cms_metadata.today.claim')
    act('claim', claim, { action: request(claim, 'PATCH', task.claim.path, { version: task.claim.version, claim: true }) })
  }
  if (task.can.complete) {
    // A turnover with a checklist is done from its conversation, where each item's answer and photo are taken.
    const label = platformText(locale, 'cms_metadata.today.mark_as_done')
    if (!task.checklist) leafRow('complete', label)
    else if (outcomeConversation) act('complete', label, { to: outcomeConversation })
    else act('complete', label, { summary: `${t('conversation')} · ${t('pending')}` })
  }
  if (task.can.edit || task.can.assign) leafRow('edit', t('edit_task'))
  if (task.can.decline) leafRow('decline', t('can_t_do_it'))
  if (task.can.skip) leafRow('skip', dismissLabel)
  if (task.can.reopen) act('reopen', t('reopen'), { action: request(t('reopen'), 'POST', `${api}/reopen`, { version: task.version }) })

  return {
    title: task.title, presentation: dashboardPresentation, fields: [], rows: items,
    ...(task.outcome?.photos.length ? { gallery: { label: t('photos_5e3147'), urls: task.outcome.photos.map(photo => photo.url),
      ...(task.outcome.photos.some(photo => photo.preview_url) ? { preview_urls: task.outcome.photos.map(photo => photo.preview_url ?? null) } : {}),
      previous_label: t('previous_photo'), next_label: t('next_photo') } } : {}),
    groups: [{ id: 'summary', label: '' }, { id: 'details', label: t('details') }, { id: 'links', label: t('open') }, { id: 'actions', label: t('manage') }],
    back_to: backTo,
  }
}
