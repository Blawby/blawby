import { HTTPError, type H3Event } from 'nitro'
import { MAX_MESSAGE_PHOTOS } from '~/server/domain/guest-threads/attachments'
import { isJobTask, JOB_NOTES_MAX, maintenanceAssignees, parseTaskListQuery, prepareTask, prepareTaskList, prepareTodayWork, TASK_GLYPHS, TASK_NOTES_MAX, taskAssignees, taskAssigneesQuery, taskViewer, type TaskKind, type TaskListQuery } from '~/server/domain/tasks'
import type { DashboardOrganizationRow, MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import { isLegalPractice } from '~/utils/site-routing'
import { tasksAgendaScreen, workspaceAgendaTarget, type TaskAgendaControls } from '~/server/utils/agenda-layout'
import { guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import type { DashboardLayoutNode, LayoutDocument, LayoutScreen } from '~/shared/dashboard-layout'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { isTodayCategory, workspaceTodayPath, type TodayCategory, type TodayItem, type TodayRange } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import { taskCollectionPath } from '~/shared/task-form'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { GUEST_REVIEW_FEEDBACK_LIMIT, guestReviewFeedbackQuery } from '~/server/utils/review-management'
import { isDemoOrganization } from '~/shared/demo'
import { requestNow } from '~/server/utils/request-scope'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { localDateAt } from '~/utils/timezone'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'

type Text = (key: string, values?: Record<string, string | number>) => string
const LEAVES = ['task', 'complete', 'skip', 'decline', 'edit', 'guest-review-feedback'] as const
type TaskLeaf = typeof LEAVES[number]
type TaskFilters = TaskListQuery & { search?: '1' }
const COUNT_KINDS = {
  clean: ['turnover'], task: undefined, change: ['booking_change'],
} as const satisfies Record<string, readonly TaskKind[] | undefined>
type TaskCount = { category: keyof typeof COUNT_KINDS; range: TodayRange; filters: TaskFilters }

const endpoint = (slug: string, query: Record<string, string>) => '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'tasks', ...query })
export const tasksPath = (slug: string) => `/dashboard/${encodeURIComponent(slug)}/tasks`
const withQuery = (path: string, params: Record<string, string>) => Object.keys(params).length ? `${path}?${new URLSearchParams(params)}` : path
type Task = Awaited<ReturnType<ReturnType<typeof prepareTask>['read']>>
type JobConversation = ReturnType<ReturnType<typeof prepareTask>['jobConversation']>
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

/** Where the task stands, as one sentence, when nothing the reader can press says it: "Done Tue, Dec 22", "Casey accepted", "Waiting for Casey to accept", "Confirmed by you". */
function taskState(task: Task): string | null {
  if (!task.card) return task.status_line
  if (!task.confirmation || task.claim) return null
  return task.confirmation.state === 'offered' || task.assignee && !task.assignee.you ? task.card.title : task.card.state
}
type TaskList = Awaited<ReturnType<ReturnType<typeof prepareTaskList>['read']>>

function taskFilters(query: Record<string, unknown>): TaskFilters {
  return { ...parseTaskListQuery(query), ...(query.search === '1' ? { search: '1' } : {}) }
}

function listParams(list: TaskFilters): Record<string, string> {
  const kind = list.kind
  return {
    ...(list.range !== 'today' ? { range: list.range } : {}), ...(list.assignee !== 'all' ? { assignee: list.assignee } : {}),
    ...(list.location_id ? { location_id: list.location_id } : {}), ...(list.status ? { status: list.status } : {}),
    ...(kind ? { kind } : {}), ...(list.q ? { q: list.q } : {}),
    ...(list.search ? { search: list.search } : {}), ...(list.after ? { after: list.after } : {}),
  }
}

const listPath = (base: string, list: TaskFilters) => withQuery(base, listParams(list))
const taskListPage = (slug: string, params: Record<string, string>) => ({ kind: 'layout' as const, endpoint: '/api/dashboard/today?' + new URLSearchParams({ document: 'true', view: 'tasks', org: slug, ...params }) })

export function taskCountScope(category: TodayCategory | undefined, range: TodayRange, query: URLSearchParams): TaskCount | undefined {
  if (!category || !Object.hasOwn(COUNT_KINDS, category)) return undefined
  const key = category as TaskCount['category']
  return { category: key, range, filters: taskFilters({ range, kind: COUNT_KINDS[key]?.join(','), q: query.get('q'), search: query.get('search'), assignee: query.get('assignee') === 'me' ? 'me' : 'all' }) }
}

export function taskCountPath(slug: string, { category, range, filters }: TaskCount) {
  const { assignee, search, q } = listParams(filters)
  const query = new URLSearchParams()
  if (assignee) query.set('assignee', assignee)
  if (q) query.set('q', q)
  if (search) query.set('search', search)
  const path = workspaceTodayPath(slug, range, category)
  return query.size ? `${path}&${query}` : path
}

function historyBack(event: H3Event, base: string, list: TaskFilters, back: unknown): TaskFilters | undefined {
  if (back === undefined) return undefined
  const prefix = `${base}?`
  const invalid = () => new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.invalid_task_return') })
  if (list.range !== 'history' || typeof back !== 'string' || !back.startsWith(prefix)) throw invalid()
  const supplied = new URLSearchParams(back.slice(prefix.length))
  const returned = taskFilters(Object.fromEntries(supplied))
  const query = new URLSearchParams(listParams(returned))
  const current = new URLSearchParams(listParams(list))
  if (returned.range !== 'history' || supplied.size !== query.size || [...query].some(([key, value]) => supplied.get(key) !== value)) throw invalid()
  query.delete('after')
  current.delete('after')
  if (query.toString() !== current.toString()) throw invalid()
  return returned
}

function todayBack(event: H3Event, slug: string, back: unknown): string | undefined {
  const root = workspaceTodayPath(slug, 'today')
  if (back === root) return root
  if (typeof back !== 'string' || !back.startsWith(root + '?')) return undefined
  const supplied = new URLSearchParams(back.slice(root.length + 1))
  const range = supplied.get('range')
  const category = supplied.get('category')
  if (isTodayCategory(category) && (range === null || range === 'upcoming')) {
    const count = taskCountScope(category, range ?? 'today', supplied)
    if (count && taskCountPath(slug, count) === back) return back
  }
  if ((range !== null && range !== 'upcoming') || (category !== null && !isTodayCategory(category)) ||
    supplied.size !== Number(range !== null) + Number(category !== null) || !supplied.size) {
    throw new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.invalid_task_return') })
  }
  return withQuery(root, { ...(range ? { range } : {}), ...(category ? { category } : {}) })
}

/** The workspace's tasks as Today's cards, in one batch. */
export function tasksListPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<LayoutDocument> {
  const list = taskFilters(query)
  const origin = historyBack(event, tasksPath(slug), list, query.back)
  const plan = prepareTaskList(list, undefined, applicationLocale(event))
  const work = prepareTodayWork({ query: `worker.userId = ${BATCH_VIEWER.user}` }, requestNow(event))
  return { slug, statements: [...plan.queries, work.query], read: async ({ env, organization, rows, session }) => ({ session_id: session.session.id, has_today_work: work.read(rows.at(-1)!).has(organization.id),
    screen: taskList(event, slug, organization, list, await plan.read(rows.slice(0, plan.queries.length), await taskViewer(memberAccessPrincipal(organization, { env, event }))), origin) }) }
}

/** One task, and the forms that close, skip, decline or edit it, over the tasks API; one batch each. */
export function tasksScreenPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const leaf = String(query.leaf)
  const base = tasksPath(slug)
  if (!(LEAVES as readonly string[]).includes(leaf)) throw new HTTPError({ statusCode: 404, message: 'Task screen not found' })
  if (typeof query.task_id !== 'string' || !query.task_id) throw new HTTPError({ statusCode: 400, message: 'Choose a task' })
  const plan = prepareTask(query.task_id, { view: leaf === 'edit' ? 'edit' : 'screen', locale: applicationLocale(event) })
  const filters = taskFilters(query)
  const agenda = todayBack(event, slug, query.back)
  const back = agenda ? undefined : historyBack(event, base, filters, query.back)
  const backTo = agenda ?? listPath(base, back ?? filters)
  const detailQuery = { ...listParams(filters), ...(agenda || back ? { back: backTo } : {}) }
  // Only someone who can assign work reads who it can go to.
  const assigners = { sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['assign'] }))} THEN ${BATCH_VIEWER.organization} END` }
  const feedback = leaf === 'task' || leaf === 'guest-review-feedback' ? [guestReviewFeedbackQuery(requestNow(event), query.task_id)] : []
  return { slug, statements: [...plan.queries, ...leaf === 'edit' ? [taskAssigneesQuery(assigners)] : feedback], read: async resources => {
    const task = await plan.read(resources.rows.slice(0, plan.queries.length), await taskViewer(memberAccessPrincipal(resources.organization, { env: resources.env, event })))
    const note = feedback.length && !isDemoOrganization(resources.organization)
      ? resources.rows[plan.queries.length]!.results[0] as { guest_review_feedback: string | null } | undefined : undefined
    return readTask(event, slug, task, leaf as TaskLeaf, resources, leaf === 'edit' ? resources.rows[plan.queries.length]!.results : [],
      detailQuery, backTo, plan.jobConversation(resources.rows), note)
  } }
}

const asksForContact = (task: Task) => task.kind === 'message_delivery' && task.path !== null

export function taskCountControls(slug: string, vertical: string | null, locale: string, scope: TaskCount, browser?: (path: string) => string): TaskAgendaControls {
  return taskControls(slug, vertical, locale, scope.filters, scope, browser)
}

function taskControls(slug: string, vertical: string | null, locale: string, list: TaskFilters, scope?: TaskCount, browser?: (path: string) => string): TaskAgendaControls {
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const base = tasksPath(slug)
  const external = (to: string) => ({ kind: 'route', presentation: 'external', to }) as const
  const scopedTarget = (scope: TaskCount, patch: Pick<Partial<TaskFilters>, 'assignee' | 'q' | 'search'>) => {
    const to = taskCountPath(slug, { ...scope, filters: { ...list, ...patch } })
    return { kind: 'route', presentation: 'page', replace: true, ...workspaceAgendaTarget(slug, scope.range, locale, to) } as const
  }
  const target = (patch: Partial<Record<keyof TaskFilters, string | undefined>>) => {
    const params = { ...listParams(list), ...patch }
    delete params.after
    const next = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined))
    const to = withQuery(base, next)
    return browser ? external(browser(to)) : { kind: 'route', presentation: 'page', replace: !scope, to, document: taskListPage(slug, next) } as const
  }
  const ranges = { today: t('today'), upcoming: t('upcoming'), history: t('closed_tasks') }
  const rangeFilters = (['today', 'upcoming', 'history'] as const).map(range =>
    ({ value: range, label: ranges[range], selected: list.range === range,
      action: scope?.range === range ? scopedTarget(scope, {}) : target({ range: range === 'today' ? undefined : range }) }))
  const offerings = VERTICAL_PRODUCT_KINDS[normalizeVertical(vertical) as OrganizationVertical]
  const hasStays = offerings.includes('stay')
  const hasBookings = offerings.some(kind => kind !== 'dish' && kind !== 'item')
  const hasOrders = offerings.includes('dish') || (offerings.includes('item') && !isLegalPractice(vertical))
  const hasRepairFilter = offerings.some(kind => kind === 'stay' || kind === 'experience' || kind === 'dish' || kind === 'table')
  const kinds = [
    { value: 'all', label: 'all', members: [], available: true },
    { value: 'turnover', label: 'cleans', members: ['turnover'], available: hasStays },
    { value: 'maintenance', label: 'repairs', members: ['maintenance'], available: hasRepairFilter },
    { value: 'booking_change', label: 'change_requests', members: ['booking_change'], available: hasBookings },
    { value: 'order_fulfillment', label: 'insights_orders', members: ['order_fulfillment'], available: hasOrders },
    { value: 'other', label: 'other_tasks', members: ['custom', 'booking_review', 'message_delivery', ...hasRepairFilter ? [] : ['maintenance']], available: true },
  ].filter(kind => kind.available)
  const kind = list.kind
  const selectedKinds = kind ? kind.split(',') : []
  const kindNodes: DashboardLayoutNode[] = kinds.map(({ value, label, members }) => {
    const selected = value === 'all' ? !scope && !selectedKinds.length : members.some(kind => selectedKinds.includes(kind))
    // A filter only partly on is completed by a click, not cleared.
    const next = scope ? members : members.every(member => selectedKinds.includes(member)) ? selectedKinds.filter(kind => members.every(member => member !== kind)) : [...new Set([...selectedKinds, ...members])]
    return { id: `task-kind-${value}`, kind: 'text', text: t(label), selected, style: selected ? 'filter_on' : 'filter',
      action: scope && selected && value !== 'all' && selectedKinds.every(kind => members.some(member => member === kind)) ? scopedTarget(scope, {}) : target({ kind: value === 'all' ? undefined : next.join(',') || undefined }) }
  })
  const tasksLabel = platformText(locale, 'cms_metadata.notifications.tasks')
  const titles = browser ? kinds.filter(({ members }) => members.some(kind => selectedKinds.includes(kind))).map(({ label }) => t(label)) : []
  const title = browser ? [ranges[list.range], titles.length ? new Intl.ListFormat(locale).format(titles) : tasksLabel].join(' · ') : tasksLabel
  const searchOpen = Boolean(list.search || list.q)
  const searchLabel = t('search_tasks')
  const search = (open: boolean, q?: string) => {
    const patch = { search: open ? '1' as const : undefined, q }
    return scope ? scopedTarget(scope, patch) : target(patch)
  }
  return { title, kinds: kindNodes,
    ...(scope ? { fullList: target({}) } : {}),
    filters: rangeFilters,
    assignee: { value: 'mine', label: t('assigned_to_me'), selected: list.assignee === 'me',
      action: scope ? scopedTarget(scope, { assignee: list.assignee === 'me' ? 'all' : 'me' }) : target({ assignee: list.assignee === 'me' ? undefined : 'me' }) },
    search: { label: searchLabel, toggle: browser ? external(browser(search(true, list.q).to)) : search(!searchOpen),
      ...searchOpen && !browser ? { field: { to: search(true).to, query: list.q ?? '' } } : {} } }
}

function taskList(event: H3Event, slug: string, organization: DashboardOrganizationRow, list: TaskFilters, { sections, next_cursor }: TaskList, origin: TaskFilters | undefined): LayoutScreen {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const base = tasksPath(slug)
  // An appended card leaves its list in place and supplies its own cursor page to the task's Back.
  const detailParams = { ...listParams(origin ?? list), ...(origin ? { back: listPath(base, list) } : {}) }
  return tasksAgendaScreen({ slug, locale, range: list.range === 'history' ? 'today' : list.range, controls: taskControls(slug, organization.vertical, locale, list),
    // Upcoming's cards name their own days, so its days are one list.
    lists: list.range === 'upcoming' ? [{ id: 'upcoming', title: null, cards: sections.flatMap(section => section.tasks.map(task => taskCard(task))) }].filter(({ cards }) => cards.length)
      : sections.map(section => ({ id: section.id, title: section.id === 'done' ? t('done') : null, cards: section.tasks.map(task => taskCard(task, section.id === 'open')) })),
    ...(next_cursor ? { more: { label: t('show_more'), document: taskListPage(slug, { ...listParams({ ...list, after: next_cursor }), back: listPath(base, origin ?? list) }) } } : {}),
  })

  function taskCard(task: Task, today = false): TodayItem {
    // A guest nothing can reach is the one task whose work is another screen's: its card opens the contact it asks for.
    const contact = task.status === 'open' && asksForContact(task) ? withQuery(task.path!, { back: listPath(base, list) }) : null
    const mine = !task.assignee || task.assignee.you
    return { id: `task:${task.id}`, when: task.status === 'open' ? taskWhen(task, today) : task.status_line, image_url: task.image_url, guest: null, icon: KIND_ICONS[task.kind], headline: task.title,
      line: [task.place, task.card?.state].filter(Boolean).join(' · ') || null, to: contact ?? withQuery(`${base}/${encodeURIComponent(task.id)}`, detailParams), destination: null, draft: null,
      action: task.card ? { title: task.card.title, detail: task.card.detail, icon: task.card.icon } : { title: task.outcome?.closed_by ? t('closed_by_value_1', { value_1: task.outcome.closed_by }) : t('details'), detail: '', icon: TASK_GLYPHS[task.kind] },
      done: task.card && mine && task.can.complete && (task.kind === 'custom' || task.kind === 'maintenance') ? { path: `${taskCollectionPath(organization.id)}/${encodeURIComponent(task.id)}/complete` } : null,
      ...task.claim ? { claim: { path: task.claim.path, version: task.claim.version, label: task.kind === 'turnover' ? t('accept') : platformText(locale, 'cms_metadata.today.claim') } } : {} }
  }
}

async function readTask(event: H3Event, slug: string, task: Task, leaf: TaskLeaf, { organization, userId }: MemberResources, members: unknown[], detailQuery: Record<string, string>, backTo: string, { outcomeConversationId, awaitingFirstPost }: JobConversation, feedback?: { guest_review_feedback: string | null }): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const api = `${taskCollectionPath(organization.id)}/${encodeURIComponent(task.id)}`
  const detail = `${tasksPath(slug)}/${encodeURIComponent(task.id)}`
  const here = withQuery(detail, detailQuery)
  const openThread = (path: string) => withQuery(path, { back: here })
  const unavailable = () => new HTTPError({ statusCode: 404, message: 'This task cannot be changed that way' })
  const form = (title: string, saveLabel: string, fields: CatalogField[], method: 'POST' | 'PATCH', path: string, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: saveLabel, cancel_label: t('cancel'), back_to: here, desktop_cancel: true,
    ...title === task.title ? {} : { intro: { title: task.title, rows: [] } }, commit: { kind: 'submit_request', path, method, return_to: here, ...base ? { base } : {} },
  })
  const note = (label: string): CatalogField => ({ key: 'note', label, kind: 'textarea', value: '', trim: true, optional: true, omit_empty: true, max_length: JOB_NOTES_MAX })
  const dismissLabel = task.dismiss?.label === 'Dismiss' ? t('dismiss') : t('skip')
  const outcomeConversation = outcomeConversationId ? guestConversationPath(slug, outcomeConversationId) : null

  if (leaf === 'guest-review-feedback') {
    if (!feedback) throw unavailable()
    const label = t('guest_review_feedback')
    return form(label, t('save'), [{ key: 'guest_review_feedback', kind: 'textarea', label, value: feedback.guest_review_feedback ?? '',
      rows: 4, max_length: GUEST_REVIEW_FEEDBACK_LIMIT, trim: true }], 'PATCH', `${api}/guest-review-feedback`)
  }
  if (leaf === 'complete' || leaf === 'skip') {
    if (!task.can[leaf]) throw unavailable()
    if (leaf === 'complete' && task.checklist) {
      if (!outcomeConversation) throw new HTTPError({ statusCode: 409, message: t('task_conversation_unavailable'), data: { code: 'JOB_CONVERSATION_PENDING' } })
      return { title: task.title, presentation: dashboardPresentation, rows: [], fields: [], redirect_to: openThread(outcomeConversation) }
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
      fields.push({ key: 'assigned_member_id', label: t('assigned'), kind: 'select', value: task.assignee?.id ?? '', optional: !required, empty_as_null: true,
        choices: [...required ? [] : [{ value: '', label: t('unassigned') }], ...people.map(person => ({ value: person.id, label: person.name }))] })
    }
    return form(t('edit_task'), t('save'), fields, 'PATCH', api, { version: task.version })
  }

  // The record reads as a reservation does: the job, its day and its place, then checkout beside check-in, who has it and what they were told.
  const when = taskWhen(task)
  const items: CatalogRow[] = [{ id: 'summary', group: 'summary', heading: true, label: task.title, summary: [when, task.place, taskState(task)].filter(Boolean).join('\n') }]
  const { checkout, checkin } = task.sheet
  if (checkout) {
    const sameDay = task.starts_at !== null && task.due_at !== null && localDateAt(new Date(task.starts_at), task.timezone) === localDateAt(new Date(task.due_at), task.timezone)
    const side = (label: string, date: string | null, { time, guest }: typeof checkout) => ({ label, value: [[date, time].filter(Boolean).join(', '), guest].filter(Boolean).join('\n') })
    const { bookingColumns } = await import('~/server/utils/booking-detail-screen')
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
  const subjectConversation = task.conversation_id ? guestConversationPath(slug, task.conversation_id) : null
  const opensConversation = subjectConversation !== null && task.path === subjectConversation
  const openBooking = (key: 'open_booking' | 'open_the_reservation') => platformText(locale, `cms_metadata.today.${organization.vertical === 'service' ? 'open_the_consultation' : key}`)
  const opens = task.kind === 'booking_change' && task.starts_at !== null ? openBooking('open_booking') : task.kind === 'booking_review' || task.kind === 'booking_change' ? t('review') : task.kind === 'order_fulfillment' ? platformText(locale, 'cms_metadata.today.open_order')
    : opensConversation ? t(outcomeConversation ? 'guest_conversation' : 'open_conversation') : asksForContact(task) ? platformText(locale, 'cms_metadata.today.add_email') : openBooking('open_the_reservation')
  if (task.path) items.push({ id: 'record', label: opens, to: opensConversation ? openThread(task.path) : task.path, ...task.action?.type === 'open' ? { group: 'next', button: 'primary' as const }
    : { group: 'links', pill_action: true as const, icon: task.kind === 'order_fulfillment' ? 'i-lucide-package' : opensConversation ? 'i-lucide-message-circle' : 'i-lucide-calendar' } })
  const conversation = outcomeConversation ?? subjectConversation
  if (conversation && conversation !== task.path) items.push({ id: 'conversation', label: t('open_conversation'), group: 'links', to: openThread(conversation), pill_action: true, icon: 'i-lucide-message-circle' })
  if (!outcomeConversation && awaitingFirstPost && task.assignee && task.confirmation?.state !== 'offered') {
    info('links', 'job-conversation-pending', t('job_conversation_pending'))
  }

  const act = (id: string, label: string, extra: Partial<CatalogRow>) => items.push({ id, label, group: 'actions', ...extra })
  const request = (label: string, method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) => ({ kind: 'request' as const, label, requests: [{ path, method, body }] })
  const next = { group: 'next', button: 'primary' as const }
  const leafRow = (id: TaskLeaf, label: string, extra: Partial<CatalogRow> = {}) => act(id, label, { ...extra, to: withQuery(`${detail}/${id}`, detailQuery),
    document: { kind: 'catalog_screen', endpoint: endpoint(slug, { leaf: id, task_id: task.id, ...detailQuery }) } })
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
    else if (outcomeConversation) act('complete', label, { ...place, to: openThread(outcomeConversation) })
  }
  if (feedback) leafRow('guest-review-feedback', t('guest_review_feedback'), { summary: feedback.guest_review_feedback ?? undefined })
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
