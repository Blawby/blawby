import { HTTPError, defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { queryFirst } from '~/server/db'
import { jsonResponse } from '~/server/utils/api-response'
import { conversationRequest } from '~/server/utils/conversation-request'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardFormSchema } from '~/shared/dashboard-form'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { guestConversationPath } from '~/shared/messages-contract'
import { platformText } from '~/shared/platform-locales'

/** The form that answers one Instagram or Facebook comment publicly, under its post; it sends through the conversation's reply. */
export default defineHandler(async event => {
  const { db, conversation, role } = await conversationRequest(event)
  if (role !== 'member') throw new HTTPError({ statusCode: 403, message: 'Only the business answers a comment publicly', data: { code: 'FORBIDDEN', field: 'conversation_id' } })
  const { message_id: messageId } = getQuery(event)
  if (typeof messageId !== 'string' || !messageId.trim()) throw new HTTPError({ statusCode: 400, message: 'Choose a comment', data: { code: 'VALIDATION_ERROR', field: 'message_id' } })
  const comment = await queryFirst<{ body: string | null; slug: string }>(db, `SELECT m.body, o.slug FROM messages m JOIN organization o ON o.id = m.organization_id
    WHERE m.id = ? AND m.conversation_id = ? AND m.author_kind = 'guest' AND m.dedupe_key LIKE 'meta-comment:%'`, [messageId, conversation.id])
  if (!comment) throw new HTTPError({ statusCode: 404, message: 'The comment is not in this conversation', data: { code: 'COMMENT_NOT_FOUND', field: 'message_id' } })
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, `cms.${key}`)
  return jsonResponse(dashboardFormSchema.parse({
    title: text('reply_publicly'), presentation: dashboardPresentation,
    rows: comment.body ? [{ id: 'comment', label: comment.body }] : [],
    fields: [{ key: 'body', kind: 'textarea', label: text('your_public_reply'), value: '', optional: false, trim: true, max_length: 2200, submit: { key: 'body', format: 'text' } }],
    save_label: text('reply_publicly'), cancel_label: text('cancel'), required_label: text('this_field_is_required'),
    form: {
      path: `/api/messages/${encodeURIComponent(conversation.id)}`, method: 'POST', return_to: guestConversationPath(comment.slug, conversation.id),
      body: { reply_to: messageId }, idempotency_key: 'idempotency_key', success: text('reply_posted'), error: text('the_reply_could_not_be_posted'),
    },
  }), { headers: { 'cache-control': 'private, no-store' } })
})
