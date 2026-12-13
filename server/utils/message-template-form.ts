import type { H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { messageText, messagingError } from '~/server/domain/guest-message-schedule'
import { previewMessageTemplate, saveMessageTemplate, type MessageTemplateKind } from '~/server/domain/guest-messaging'
import { stayAccessFor } from '~/server/domain/stays'
import { platformText } from '~/shared/platform-locales'
import { jsonResponse, readRequiredBody } from './api-response'
import { readDashboardMemberResources } from './dashboard-context'
import { applicationLocale } from './localization'
import { memberAccessPrincipal } from './member-access'

export function messageTemplateKind(event: H3Event): MessageTemplateKind {
  const kind = getQuery(event).kind
  if (kind === undefined) return 'automatic'
  if (kind === 'quick_reply') return kind
  messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose a message template type', 'kind')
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
  }
  return jsonResponse({ template: await saveMessageTemplate(db, env, access, id, input, undefined, messageTemplateKind(event)) }, { status: id === null ? 201 : 200 })
}
