import { taskUpdatePath, type prepareTaskDetail, type TaskView } from '~/server/domain/tasks'
import type { DashboardLayoutAction, DashboardLayoutNode, LayoutScreen } from '~/shared/dashboard-layout'
import { dashboardButton, dashboardPresentation, type DashboardDocumentLink } from '~/shared/dashboard-presentation'
import { guestConversationPath } from '~/shared/messages-contract'
import { platformText } from '~/shared/platform-locales'
import { agendaScreenSchema, TODAY_REFRESH_INTERVAL_SECONDS, type AgendaScreen } from '~/shared/today-screen'

type Route = Extract<DashboardLayoutAction, { kind: 'route' }>
type Detail = Awaited<ReturnType<ReturnType<typeof prepareTaskDetail>['read']>>
type Node = DashboardLayoutNode

const text = (id: string, value: string, style = 'detail'): Node => ({ id, kind: 'text', text: value, style })
const button = (id: string, label: string, action: DashboardLayoutAction): Node =>
  ({ ...text(id, label, 'button'), accessibility_label: label, action })

export function taskDetailScreen(detail: Detail, { agenda, slug, locale }: {
  agenda: DashboardDocumentLink; slug: string; locale: string
}): AgendaScreen {
  const { task, organization_id, vertical, can_complete, team_conversation_id, subject_conversation_id, booking_path, awaiting_first_post } = detail
  const t = (key: string) => platformText(locale, key)
  const api = taskUpdatePath(organization_id, task.id)
  const conversation = (id: string, team: boolean): Route => ({
    kind: 'route', presentation: 'page', to: guestConversationPath(slug, id),
    native: team ? 'team_conversation' : 'guest-conversation', query: { conversation_id: id },
  })
  const submit = (method: 'POST' | 'PATCH', endpoint: string, body: Record<string, string | boolean | number>,
    expect: Extract<DashboardLayoutAction, { kind: 'submit' }>['expect']): DashboardLayoutAction =>
    ({ kind: 'submit', method, endpoint, body, expect: { task: { id: task.id, ...expect } } })

  const team = team_conversation_id ? conversation(team_conversation_id, true) : null
  const actions: Node[] = []
  if (task.claim) {
    const label = task.kind === 'turnover' ? t('cms.accept') : t('cms_metadata.today.claim')
    actions.push(button('task-claim', label, submit('PATCH', task.claim.path, { claim: true, version: task.claim.version },
      { version: task.claim.version + 1, assignee: { you: true } })))
  } else if (task.can.accept && can_complete && !awaiting_first_post) {
    // The released Swift host authorizes this POST in Messages, through its existing job controls.
    if (detail.ios) {
      if (team) actions.push(button('task-accept', t('cms_metadata.today.accept_or_hand_it_back'), team))
    } else {
      actions.push(button('task-accept', t('cms.accept'), submit('POST', api + '/accept', { version: task.version },
        { version: task.version + 1, confirmation: { state: 'confirmed' } })))
    }
  }
  const canComplete = task.can.complete && can_complete
  const needsChecklist = canComplete && task.checklist !== null
  if (canComplete && !needsChecklist) {
    actions.push(button('task-done', t('cms_metadata.today.mark_as_done'), submit('POST', api + '/complete', {}, { status: 'done' })))
  }
  if (needsChecklist) actions.push(text('task-checklist', t('cms.turnover_checklist')))
  if (team) actions.push(button('task-team-conversation', t('cms.open_conversation'), team))
  if (subject_conversation_id && (!team || team_conversation_id !== subject_conversation_id)) {
    const label = task.kind === 'order_fulfillment' ? t('cms_metadata.today.open_order')
      : t(team ? 'cms.guest_conversation' : 'cms.open_conversation')
    actions.push(button('task-subject-conversation', label, conversation(subject_conversation_id, false)))
  }
  if (booking_path) {
    const label = task.kind === 'booking_review' || task.kind === 'booking_change' ? t('cms.review')
      : vertical === 'service' ? t('cms_metadata.stay.consultation') : t('cms_metadata.today.open_booking')
    actions.push(button('task-booking', label, { kind: 'route', presentation: 'page', native: 'dashboard_destination', to: booking_path }))
  }
  if (awaiting_first_post || (needsChecklist && !team)) {
    actions.push({ ...text('task-job-pending', t('cms.task_conversation_unavailable')), role: 'status' })
  }

  const back = button('task-back', t('cms.back'), { ...agenda, kind: 'route', presentation: 'page', replace: true })
  return agendaScreenSchema.parse({
    ...taskDetailLayout(task, locale, { back, actions }), refresh_interval_seconds: TODAY_REFRESH_INTERVAL_SECONDS,
  })
}

export function taskDetailLayout(task: TaskView, locale: string, navigation?: { back: Node; actions: Node[] }): LayoutScreen {
  const title = navigation ? task.error ?? task.title : task.title
  const lines = navigation
    ? [task.status_line, task.place, task.sheet.date, task.when, task.sheet.checkout || task.detail === task.notes ? null : task.detail]
    : [task.status_line, task.when, task.detail, task.notes]
  const body = [...new Set(lines.filter((line): line is string => Boolean(line)))].map((line, index) => text('task-detail-' + index, line))
  if (navigation) body.push(...taskSections(task, locale), ...navigation.actions)

  const p = dashboardPresentation
  return {
    title, presentation: p,
    layout: {
      styles: {
        content: { max_width: 640, fill_width: true, gap: p.gap, padding_x: p.card_padding, padding_y: p.card_padding },
        section: { gap: p.gap / 2, fill_width: true },
        heading: { font_family: 'Jost', font_weight: 600, font_size: 26, foreground: 'text' },
        label: { font_family: 'Poppins', font_size: p.body_size, font_weight: 600, foreground: 'text' },
        detail: { font_family: 'Poppins', font_size: p.body_size, foreground: 'secondary' },
        button: { min_height: dashboardButton.min_height, padding_x: dashboardButton.horizontal_padding, radius: dashboardButton.corner_radius,
          font_family: 'Poppins', font_size: dashboardButton.label_size, font_weight: 600, background: 'card', foreground: 'text',
          justify: 'center', align: 'center', text_align: 'center' },
        photo: { fill_width: true, image_ratio: 4 / 3, image_fit: 'contain', radius: p.corner_radius },
      },
      header: { id: 'task-heading', kind: 'column', style: 'content', children: [
        ...(navigation ? [navigation.back] : []),
        { ...text('task-title', title, 'heading'), role: 'heading' },
      ] },
      body: { id: 'task-body', kind: 'column', style: 'content', children: body },
    },
  }
}

function taskSections(task: TaskView, locale: string): Node[] {
  const t = (key: string) => platformText(locale, key)
  const section = (id: string, label: string, lines: string[]): Node => ({
    id, kind: 'column', style: 'section', children: [text(id + '-label', label, 'label'), ...lines.map((line, index) => text(id + '-' + index, line))],
  })
  const body: Node[] = []
  for (const [id, key, side] of [['checkout', 'cms.checkout', task.sheet.checkout], ['checkin', 'cms.check_in', task.sheet.checkin]] as const) {
    if (side) body.push(section(id, t(key), [side.time, ...(side.guest ? [side.guest] : [])]))
  }
  if (task.confirmation?.state === 'offered') body.push(text('task-confirmation', t('cms_metadata.today.available_to_accept')))
  else if (task.assignee && task.confirmation) {
    body.push(text('task-confirmation', t(task.confirmation.state === 'confirmed' ? 'cms.confirmed' : 'cms.not_confirmed_yet')))
  }
  if (task.assignee) body.push(section('task-assignee', t('cms.assigned'), [task.assignee.name]))
  else if (task.kind === 'custom' && task.status === 'open') body.push(text('task-unassigned', t('cms.unassigned')))
  for (const [index, decline] of (task.confirmation?.declined ?? []).entries()) {
    body.push(section('task-decline-' + index, decline.name, [t('cms.can_t_do_it'), ...(decline.reason ? [decline.reason] : [])]))
  }
  if (task.notes) body.push(section('task-instructions', t('cms.instructions'), [task.notes]))
  if (task.outcome?.note) body.push(section('task-note', t('cms.note'), [task.outcome.note]))
  for (const photo of task.outcome?.photos ?? []) {
    body.push({ id: 'task-photo-' + photo.id, kind: 'image', url: photo.url, style: 'photo', accessibility_label: t('cms.photos_5e3147') })
  }

  return body
}
