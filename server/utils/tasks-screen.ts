import { HTTPError, type H3Event } from 'nitro'
import { isJobTask, JOB_NOTES_MAX, maintenanceAssignees, parseTaskListQuery, prepareTask, prepareTaskList, TASK_NOTES_MAX, taskAssignees, taskAssigneesQuery, taskViewer } from '~/server/domain/tasks'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { taskCollectionPath } from '~/shared/task-form'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { formatCalendarDate } from '~/utils/timezone'
import { MAX_MESSAGE_PHOTOS } from '~/server/domain/guest-threads/attachments'
import { MAX_IMAGE_BYTES } from '~/server/utils/media-mime'

type Text = (key: string, values?: Record<string, string | number>) => string
const LEAVES = ['task', 'complete', 'skip', 'decline', 'edit'] as const
type TaskLeaf = typeof LEAVES[number]

const endpoint = (slug: string, query: Record<string, string>) => '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'tasks', ...query })

/** The workspace's tasks: the list Today draws as cards, one task, and the forms that close, skip, decline or edit it, over the tasks API. */
export async function readTasksScreen(event: H3Event, slug: string, query: Record<string, unknown>): Promise<CatalogScreenDocument> {
  const leaf = typeof query.leaf === 'string' ? query.leaf : 'index'
  if (leaf === 'index') return readTaskList(event, slug, query)
  if (!(LEAVES as readonly string[]).includes(leaf)) throw new HTTPError({ statusCode: 404, message: 'Task screen not found' })
  if (typeof query.task_id !== 'string' || !query.task_id) throw new HTTPError({ statusCode: 400, message: 'Choose a task' })
  return readTask(event, slug, query.task_id, leaf as TaskLeaf)
}

async function readTaskList(event: H3Event, slug: string, query: Record<string, unknown>): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const list = parseTaskListQuery(query)
  const plan = prepareTaskList(list)
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  const { sections } = await plan.read(rows, await taskViewer(memberAccessPrincipal(organization, { env, event })))
  const base = `/dashboard/${encodeURIComponent(slug)}/tasks`
  const filter = (value: string, label: string, params: Record<string, string>) => {
    const search = new URLSearchParams(params)
    return { value, label, to: search.size ? `${base}?${search}` : base, document: { kind: 'catalog_screen' as const, endpoint: endpoint(slug, { leaf: 'index', ...params }) } }
  }
  const groups = sections.map(section => ({ id: section.id,
    label: section.id === 'open' ? t('today') : section.id === 'done' ? t('done') : formatCalendarDate(section.id, locale, { weekday: 'long', month: 'short', day: 'numeric' }) }))
  const items: CatalogRow[] = sections.flatMap(section => section.tasks.map(task => ({
    id: task.id, label: task.title, group: section.id, image: task.image_url,
    summary: [...new Set([task.when, task.place, task.status_line].filter((part): part is string => Boolean(part)))].join(' · '),
    to: `${base}/${encodeURIComponent(task.id)}`, document: { kind: 'catalog_screen' as const, endpoint: endpoint(slug, { leaf: 'task', task_id: task.id }) },
  })))
  return {
    title: platformText(locale, 'cms_metadata.notifications.tasks'), presentation: dashboardPresentation, fields: [], rows: items, groups, back_to: `/dashboard/${encodeURIComponent(slug)}`,
    filters: [filter('today', t('today'), {}), filter('upcoming', t('upcoming'), { range: 'upcoming' }), filter('past', t('past'), { range: 'past' }), filter('mine', t('assigned_to_me'), { assignee: 'me' })],
    active_filter: list.assignee === 'me' ? 'mine' : list.range,
    ...(items.length ? {} : { empty_title: t('no_tasks_here'), empty_illustration: '/images/empty-states/tasks.webp' }),
  }
}

async function readTask(event: H3Event, slug: string, taskId: string, leaf: TaskLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const plan = prepareTask(taskId)
  // Only someone who can assign work reads who it can go to.
  const assigners = { sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['assign'] }))} THEN ${BATCH_VIEWER.organization} END` }
  const { env, organization, rows, userId } = await readDashboardMemberResources(event, { slug }, [...plan.queries, ...leaf === 'edit' ? [taskAssigneesQuery(assigners)] : []])
  const task = await plan.read(rows.slice(0, plan.queries.length), await taskViewer(memberAccessPrincipal(organization, { env, event })))
  const api = `${taskCollectionPath(organization.id)}/${encodeURIComponent(task.id)}`
  const here = `/dashboard/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(task.id)}`
  const unavailable = () => new HTTPError({ statusCode: 404, message: 'This task cannot be changed that way' })
  const form = (title: string, saveLabel: string, fields: CatalogField[], method: 'POST' | 'PATCH', path: string, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: saveLabel, cancel_label: t('cancel'), back_to: here, desktop_cancel: true,
    intro: { title: task.title, rows: [] }, commit: { kind: 'submit_request', path, method, return_to: here, ...base ? { base } : {} },
  })
  const note = (label: string): CatalogField => ({ key: 'note', label, kind: 'textarea', value: '', trim: true, optional: true, omit_empty: true, max_length: JOB_NOTES_MAX })
  const dismissLabel = task.dismiss?.label === 'Dismiss' ? t('dismiss') : t('skip')
  const conversation = task.conversation_id ? guestConversationPath(slug, task.conversation_id) : null
  // A closed job's photos are posted to its team conversation, so only a task with one takes them.
  const photos: CatalogField[] = task.conversation_id ? [{ key: 'photos', label: t('photos_5e3147'), kind: 'photos', value: '', optional: true, max_items: MAX_MESSAGE_PHOTOS,
    attach: { max_bytes: MAX_IMAGE_BYTES, choose_label: t('attach_photos'), remove_label: t('remove_photo'), unavailable_label: t('this_device_can_t_attach_photos') } }] : []

  if (leaf === 'complete') {
    if (!task.can.complete) throw unavailable()
    return form(task.title, platformText(locale, 'cms_metadata.today.mark_as_done'), [note(t('note')), ...photos], 'POST', `${api}/complete`)
  }
  if (leaf === 'skip') {
    if (!task.can.skip) throw unavailable()
    return form(dismissLabel, dismissLabel, [note(t('note')), ...photos], 'POST', `${api}/skip`)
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
      const members = rows[plan.queries.length]!.results
      const people = task.kind === 'maintenance' ? maintenanceAssignees(members, userId, locale) : taskAssignees(members, userId, locale)
      // A job or a consultation's preparation is always someone's.
      const required = isJobTask(task) || task.kind === 'consultation_prep'
      fields.push({ key: 'assigned_member_id', label: t('assigned'), kind: 'select', value: task.assignee?.id ?? '', empty_as_null: true,
        choices: [...required ? [] : [{ value: '', label: t('unassigned') }], ...people.map(person => ({ value: person.id, label: person.name }))] })
    }
    return form(t('edit_task'), t('save'), fields, 'PATCH', api, { version: task.version })
  }

  const items: CatalogRow[] = []
  const info = (id: string, label: string, extra: Partial<CatalogRow> = {}) => items.push({ id, label, group: 'details', ...extra })
  for (const side of [task.sheet.checkout, task.sheet.checkin]) if (side) info(side.label, [side.label, side.time, side.guest].filter(Boolean).join(' · '))
  const said = [...new Set([task.status_line, task.detail, task.notes, task.note, task.outcome?.note].filter((part): part is string => Boolean(part)))]
  said.forEach((line, index) => info(`line-${index}`, line))
  if (task.assignee) info('assignee', t('assigned_to_value_1', { value_1: task.assignee.name }))
  if (task.error) info('error', task.error, { status: 'error' })
  if (task.confirmation) {
    info('confirmation', task.confirmation.label)
    task.confirmation.declined.forEach((entry, index) => info(`declined-${index}`, t('value_1_declined', { value_1: entry.name }), entry.reason ? { summary: entry.reason } : {}))
  }
  if (task.outcome?.closed_by) info('closed-by', t('closed_by_value_1', { value_1: task.outcome.closed_by }))
  if (task.outcome?.photos.length) info('photos', t('photos_5e3147'), { photos: task.outcome.photos.map(photo => photo.thumbnail_url) })

  const link = (id: string, label: string, to: string) => items.push({ id, label, group: 'links', to })
  if (task.path) link('record', task.action?.type === 'open' ? task.action.label : t('open'), task.path)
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
    if (task.checklist && conversation) act('complete', platformText(locale, 'cms_metadata.today.mark_as_done'), { to: conversation })
    else leafRow('complete', platformText(locale, 'cms_metadata.today.mark_as_done'))
  }
  if (task.can.edit || task.can.assign) leafRow('edit', t('edit_task'))
  if (task.can.decline) leafRow('decline', t('can_t_do_it'))
  if (task.can.skip) leafRow('skip', dismissLabel)
  if (task.can.reopen) act('reopen', t('reopen'), { action: request(t('reopen'), 'POST', `${api}/reopen`, { version: task.version }) })

  return {
    title: task.title, presentation: dashboardPresentation, fields: [], rows: items,
    lead: [...new Set([task.sheet.heading, task.sheet.date, task.when].filter((part): part is string => Boolean(part)))].join(' · '),
    groups: [{ id: 'details', label: t('details') }, { id: 'links', label: t('open') }, { id: 'actions', label: t('manage') }],
    back_to: `/dashboard/${encodeURIComponent(slug)}/tasks`,
  }
}
