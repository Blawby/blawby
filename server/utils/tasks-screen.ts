import { HTTPError, type H3Event } from 'nitro'
import { MAX_MESSAGE_PHOTOS } from '~/server/domain/guest-threads/attachments'
import { isJobTask, JOB_NOTES_MAX, maintenanceAssignees, parseTaskListQuery, prepareTask, prepareTaskList, TASK_NOTES_MAX, taskAssignees, taskAssigneesQuery, taskViewer, type TaskListQuery } from '~/server/domain/tasks'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { firstName } from '~/server/domain/guest-threads/presentation'
import { tasksAgendaScreen } from '~/server/utils/agenda-layout'
import { bookingColumns } from '~/server/utils/booking-detail-screen'
import { guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import type { LayoutDocument, LayoutScreen } from '~/shared/dashboard-layout'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { TodayItem } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import { taskCollectionPath } from '~/shared/task-form'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { localDateAt } from '~/utils/timezone'

type Text = (key: string, values?: Record<string, string | number>) => string
const LEAVES = ['task', 'complete', 'skip', 'decline', 'edit'] as const
type TaskLeaf = typeof LEAVES[number]

const endpoint = (slug: string, query: Record<string, string>) => '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'tasks', ...query })
const tasksPath = (slug: string) => `/dashboard/${encodeURIComponent(slug)}/tasks`
type Task = Awaited<ReturnType<ReturnType<typeof prepareTask>['read']>>
/** The kind of work, drawn where the home has no picture. */
const KIND_ICONS: Record<Task['kind'], TodayItem['icon']> = { turnover: 'i-lucide-house', message_delivery: 'i-lucide-calendar-check', booking_review: 'i-lucide-calendar-check', booking_change: 'i-lucide-calendar-check',
  maintenance: 'i-lucide-list-checks', order_fulfillment: 'i-lucide-package', custom: 'i-lucide-list-checks' }

/** The day the work or its booking is, said once, so two tasks with the same title and place are told apart: "Overdue since Wed, Dec 9 · 11:00 AM", "Fri, Jan 8 – Mon, Jan 11", "Ship by Wed, Dec 9". `today`: the card is under Today, so a time is enough. */
function taskWhen(task: Task, today = false): string | null {
  if (task.status !== 'open') return task.sheet.date
  if (task.kind === 'booking_review' || task.kind === 'booking_change') return task.detail ?? task.sheet.date
  if (task.kind === 'message_delivery') return task.status_line
  if (task.kind === 'order_fulfillment') return task.overdue ?? task.when ?? task.sheet.date
  return [task.overdue ?? (today && task.when ? null : task.sheet.date), task.when].filter(Boolean).join(' · ') || null
}

/** Where the task stands, as one sentence, when nothing the reader can press says it: "Done Tue, Dec 22", "Casey accepted", "Waiting for Casey to accept". */
function taskState(task: Task, t: Text): string | null {
  if (task.status !== 'open') return task.status_line
  const { confirmation, assignee } = task
  if (!confirmation || confirmation.state === 'offered') return confirmation && !task.claim ? confirmation.label : null
  return assignee && !assignee.you ? t(confirmation.state === 'confirmed' ? 'task_name_accepted' : 'task_waiting_for_name_to_accept', { name: firstName(assignee.name) }) : null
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

/** The workspace's tasks as Today's cards, in one batch. */
export function tasksListPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<LayoutDocument> {
  const list = parseTaskListQuery(query)
  const origin = historyBack(tasksPath(slug), list, query.back)
  const plan = prepareTaskList(list, undefined, applicationLocale(event))
  return { slug, statements: plan.queries, read: async ({ env, organization, rows, session }) => ({ session_id: session.session.id,
    screen: taskList(event, slug, organization.id, list, await plan.read(rows, await taskViewer(memberAccessPrincipal(organization, { env, event }))), origin) }) }
}

/** One task, and the forms that close, skip, decline or edit it, over the tasks API; one batch each. */
export function tasksScreenPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const leaf = String(query.leaf)
  const base = tasksPath(slug)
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

function taskList(event: H3Event, slug: string, organizationId: string, list: TaskListQuery, { sections, next_cursor }: TaskList, origin: TaskListQuery | undefined): LayoutScreen {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const base = tasksPath(slug)
  const history = list.range === 'history'
  const active = history ? 'history' : list.assignee === 'me' ? 'mine' : list.range
  const page = (params: Record<string, string>) => ({ kind: 'layout' as const, endpoint: '/api/dashboard/today?' + new URLSearchParams({ document: 'true', view: 'tasks', org: slug, ...params }) })
  const filter = (value: string, label: string, params: Record<string, string>) => {
    const search = new URLSearchParams(params)
    return { value, label, selected: value === active, to: search.size ? `${base}?${search}` : base, document: page(params) }
  }
  // An appended card leaves its list in place and supplies its own cursor page to the task's Back.
  const suffix = history ? '?' + new URLSearchParams({ ...historyParams(origin ?? list), ...(origin && { back: historyPath(base, list) }) }) : ''
  return tasksAgendaScreen({ slug, locale, title: platformText(locale, 'cms_metadata.notifications.tasks'),
    filters: [filter('today', t('today'), {}), filter('upcoming', t('upcoming'), { range: 'upcoming' }), filter('mine', t('assigned_to_me'), { assignee: 'me' }),
      filter('history', t('closed'), { range: 'history' })],
    // Upcoming's cards name their own days, so its days are one list.
    lists: list.range === 'upcoming' ? [{ id: 'upcoming', title: null, cards: sections.flatMap(section => section.tasks.map(task => taskCard(task))) }].filter(({ cards }) => cards.length)
      : sections.map(section => ({ id: section.id, title: section.id === 'done' ? t('done') : null, cards: section.tasks.map(task => taskCard(task, section.id === 'open')) })),
    ...(next_cursor ? { more: { label: t('show_more'), document: page({ ...historyParams(list, next_cursor), back: historyPath(base, origin ?? list) }) } } : {}),
    empty: t('no_tasks_here') })

  function taskCard(task: Task, today = false): TodayItem {
    const card = { id: `task:${task.id}`, when: task.status === 'open' ? taskWhen(task, today) : task.status_line, image_url: task.image_url, icon: KIND_ICONS[task.kind], headline: task.title, line: task.place,
      to: `${base}/${encodeURIComponent(task.id)}${suffix}`, destination: null, draft: null, done: null }
    const tx: Text = (key, values) => platformText(locale, `cms_metadata.today.${key}`, values)
    const own = !task.assignee || task.assignee.you
    if (task.status !== 'open') return { ...card, action: { title: task.outcome?.closed_by ? t('closed_by_value_1', { value_1: task.outcome.closed_by }) : t('details'), detail: '' } }
    if (task.claim) {
      const clean = task.kind === 'turnover'
      return { ...card, claim: { path: task.claim.path, version: task.claim.version, label: clean ? t('accept') : tx('claim') }, action: { title: tx('available_to_accept'), detail: clean ? tx('the_first_cleaner_to_accept_has_it') : '' } }
    }
    const state = taskState(task, t)
    if (state || !own) return { ...card, action: { title: state ?? tx('name_has_it', { name: firstName(task.assignee!.name) }), detail: tx('open_the_job') } }
    if (task.can.accept) return { ...card, action: { title: tx('accept_or_hand_it_back'), detail: tx('open_the_job_to_confirm_you_can_clean') } }
    switch (task.kind) {
      case 'turnover': return { ...card, action: { title: tx('open_the_job'), detail: tx('tap_done_when_it_s_finished') } }
      case 'booking_review': return { ...card, action: { title: tx('review_the_request'), detail: tx('accept_or_decline') } }
      case 'booking_change': return { ...card, action: { title: tx('review_the_change'), detail: tx('accept_or_decline') } }
      case 'message_delivery': return { ...card, action: { title: tx('send_it_yourself'), detail: task.detail ?? '' } }
      case 'order_fulfillment': return { ...card, action: { title: tx('open_order'), detail: task.detail ?? '' } }
    }
    return task.can.complete ? { ...card, done: { path: `${taskCollectionPath(organizationId)}/${encodeURIComponent(task.id)}/complete` }, action: { title: tx('mark_as_done'), detail: task.notes ?? tx('one_tap_when_it_s_finished') } }
      : { ...card, action: { title: tx('open_the_job'), detail: '' } }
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

  // The record reads as a reservation does: the job, its day and its place, then checkout beside check-in, who has it and what they were told.
  const when = taskWhen(task)
  const items: CatalogRow[] = [{ id: 'summary', group: 'summary', heading: true, label: task.title, summary: [when, task.place, taskState(task, t)].filter(Boolean).join('\n') }]
  const { checkout, checkin } = task.sheet
  if (checkout) {
    const sameDay = task.starts_at !== null && task.due_at !== null && localDateAt(new Date(task.starts_at), task.timezone) === localDateAt(new Date(task.due_at), task.timezone)
    const side = (label: string, date: string | null, { time, guest }: typeof checkout) => ({ label, value: [[date, time].filter(Boolean).join(', '), guest].filter(Boolean).join('\n') })
    // A next arrival on a later day already names that day.
    items.push(bookingColumns({ id: 'when', group: 'summary', columns: [side(t('checkout'), task.sheet.date, checkout), ...checkin ? [side(t('check_in'), sameDay ? task.sheet.date : null, checkin)] : []] }))
  }
  const info = (group: string, id: string, label: string, extra: Partial<CatalogRow> = {}) => items.push({ id, label, group, ...extra })
  // A clean's sentence says what the title and the two times above it already do, and a task's own notes are its instructions.
  // What a closed task or a request waits for is already said: in the line under its place, or by its title and Review.
  const requested = task.kind === 'booking_review' || task.kind === 'booking_change' && task.starts_at === null
  const said = [task.status === 'open' && !requested ? task.status_line : null, checkout || task.detail === task.notes ? null : task.detail].filter((part): part is string => Boolean(part) && part !== when)
  said.forEach((line, index) => info('details', `line-${index}`, line))
  if (task.outcome?.closed_by) info('details', 'closed-by', t('closed_by_value_1', { value_1: task.outcome.closed_by }))
  if (task.assignee) info('assigned', 'assignee', task.assignee.name, { avatar: true, image: null })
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
