import type { H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { messageText, messagingError } from '~/server/domain/guest-message-schedule'
import { getMessageTemplate, messageTemplate, previewMessageTemplate, saveMessageTemplate, type MessageTemplate, type MessageTemplateKind } from '~/server/domain/guest-messaging'
import { stayAccessFor } from '~/server/domain/stays'
import { platformText } from '~/shared/platform-locales'
import { jsonResponse, readRequiredBody } from './api-response'
import { readDashboardMemberResources } from './dashboard-context'
import { applicationLocale } from './localization'
import { memberAccessPrincipal } from './member-access'
import { isRecord } from './type-guards'

export function messageTemplateKind(event: H3Event): MessageTemplateKind {
  const kind = getQuery(event).kind
  if (kind === undefined) return 'automatic'
  if (kind === 'quick_reply' || kind === 'automatic') return kind
  messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose a message template type', 'kind')
}

/** A template as the native apps' own editor reads it: that editor has hours or a day and time, so a day at the booking's own time is its hours. */
export function nativeMessageTemplate(template: MessageTemplate): MessageTemplate {
  const { schedule } = template
  if (!schedule || !('offset_days' in schedule) || schedule.local_time !== undefined) return template
  const { offset_days, local_time: _time, ...rest } = schedule
  return { ...template, schedule: { ...rest, offset_hours: offset_days * 24 } }
}

/** What the native editor cannot show stays as stored: the minutes after a booking, and a day at the booking's own time. */
function nativeSchedule(stored: MessageTemplate, sent: Record<string, unknown>) {
  const { schedule } = stored
  if (!schedule || sent.trigger !== schedule.trigger) return sent
  if (schedule.trigger === 'booking_received') return { ...sent, delay_minutes: schedule.delay_minutes }
  if ('offset_days' in schedule && schedule.local_time === undefined && sent.offset_hours === schedule.offset_days * 24) {
    const { offset_hours: _hours, ...rest } = sent
    return { ...rest, offset_days: schedule.offset_days }
  }
  return sent
}

export async function writeMessageTemplateForm(event: H3Event, templateId: string | null) {
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const id = templateId === null ? null : messageText(templateId, 'template_id', 200)
  const value = await readRequiredBody(event)
  let input = value
  if (value && typeof value === 'object' && !Array.isArray(value) && 'step' in value) {
    const { step, product_id, ...draft } = value as Record<string, unknown>
    if (step !== 'edit' && step !== 'preview') messagingError(422, 'INVALID_MESSAGING_FIELD', 'Choose edit or preview', 'step')
    if (step === 'edit' && product_id !== undefined) {
      const preview = await previewMessageTemplate(db, access, product_id, draft.body)
      return jsonResponse({ next: 'preview', preview: preview ?? platformText(applicationLocale(event), 'cms.no_upcoming_reservations_for_this_home') })
    }
    input = draft
  } else {
    const sent = value as { schedule?: unknown } | null
    if (id !== null && isRecord(sent) && isRecord(sent.schedule)) input = { ...sent, schedule: nativeSchedule(messageTemplate(await getMessageTemplate(db, access.organizationId, id)), sent.schedule) }
    return jsonResponse({ template: nativeMessageTemplate(await saveMessageTemplate(db, env, access, id, input)) }, { status: id === null ? 201 : 200 })
  }
  return jsonResponse({ template: await saveMessageTemplate(db, env, access, id, input) }, { status: id === null ? 201 : 200 })
}
