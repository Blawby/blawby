import type { H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { isSocialReplySchedule, messageText, messagingError, SCHEDULE_LIMITS } from '~/server/domain/guest-message-schedule'
import { getMessageTemplate, messageTemplate, saveMessageTemplate, type MessageTemplate, type MessageTemplateKind } from '~/server/domain/guest-messaging'
import { stayAccessFor } from '~/server/domain/stays'
import { applicationLocale } from './localization'
import { jsonResponse, readRequiredBody } from './api-response'
import { readDashboardMemberResources } from './dashboard-context'
import { memberAccessPrincipal } from './member-access'
import { releasedApp } from './app-version'
import { isRecord } from './type-guards'

export function messageTemplateKind(event: H3Event): MessageTemplateKind {
  const kind = getQuery(event).kind
  if (kind === undefined) return 'automatic'
  if (kind === 'quick_reply' || kind === 'automatic') return kind
  messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose a message template type', 'kind')
}

/** A template as the released app's editor reads it: that editor has hours or a day and time, so a day at the booking's own time is its hours. */
export function nativeMessageTemplate(event: H3Event, template: MessageTemplate): MessageTemplate {
  const { schedule } = template
  if (!releasedApp(event) || !schedule) return template
  if (isSocialReplySchedule(schedule)) messagingError(404, 'MESSAGE_TEMPLATE_NOT_FOUND', 'The automatic message was not found', 'template_id')
  if (!('offset_days' in schedule) || schedule.local_time !== undefined) return template
  const { offset_days, local_time: _time, ...rest } = schedule
  return { ...template, schedule: { ...rest, offset_hours: offset_days * 24 } }
}

/** What the released app's editor cannot show stays as stored: the minutes after a booking, and a day at the booking's own time. */
function nativeSchedule(stored: MessageTemplate['schedule'], sent: Record<string, unknown>) {
  if (stored?.trigger === 'booking_received' && sent.trigger === 'booking_received') return { ...sent, delay_minutes: stored.delay_minutes }
  const { offset_hours: hours, ...rest } = sent
  if (typeof hours !== 'number' || hours % 24 !== 0) return sent
  const kept = stored && 'offset_days' in stored && stored.trigger === sent.trigger && stored.local_time === undefined && stored.offset_days * 24 === hours
  return kept || Math.abs(hours) > SCHEDULE_LIMITS.hours ? { ...rest, offset_days: hours / 24 } : sent
}

export async function writeMessageTemplateForm(event: H3Event, templateId: string | null) {
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const id = templateId === null ? null : messageText(templateId, 'template_id', 200)
  const value = await readRequiredBody(event)
  let input = value
  if (releasedApp(event)) {
    const stored = id === null ? null : messageTemplate(await getMessageTemplate(db, access.organizationId, id)).schedule
    if (stored && isSocialReplySchedule(stored)) messagingError(404, 'MESSAGE_TEMPLATE_NOT_FOUND', 'The automatic message was not found', 'template_id')
    if (isRecord(value) && isRecord(value.schedule)) {
      if (value.schedule.trigger === 'comment' || value.schedule.trigger === 'first_message') {
        messagingError(422, 'INVALID_MESSAGING_FIELD', 'Choose a booking trigger', 'schedule.trigger')
      }
      input = { ...value, schedule: nativeSchedule(stored, value.schedule) }
    }
  }
  return jsonResponse({ template: nativeMessageTemplate(event, await saveMessageTemplate(db, env, access, id, input, undefined, applicationLocale(event))) }, { status: id === null ? 201 : 200 })
}
