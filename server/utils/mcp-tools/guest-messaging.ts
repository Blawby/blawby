import { STAY_CHANNELS } from '~/shared/stay-channels'
import { BOOKING_RECEIVED_DELAYS, SCHEDULE_LIMITS, SOCIAL_REPLY_PROVIDERS } from '~/server/domain/guest-message-schedule'
import { GUEST_MESSAGE_VARIABLES } from '~/server/domain/guest-message-variables'
import { organizationTool, paginationInputSchema, pageInfoObject, type McpToolDefinition } from './shared'
import { NOT_HANDLED, requiredString, type McpExecutorContext } from './execution'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { cancelScheduledGuestMessage, deleteMessageTemplate, guestThreadMessagingContext, listMessageTemplates, listScheduledGuestMessages, saveMessageTemplate } from '~/server/domain/guest-messaging'
import { resendScheduledGuestMessage, scheduleGuestReply } from '~/server/domain/scheduled-guest-messages'
import { mcpPageInfo, mcpPageWindow } from '~/server/utils/mcp-pagination'

const text = { type: 'string', minLength: 1 }, nullableText = { type: ['string', 'null'] }
const scope = { product_ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { ...text, description: 'A canonical product ID of a home, experience, consultation or restaurant table product (list_products); never a provider property ID.' } },
  channels: { type: ['array', 'null'], minItems: 1, uniqueItems: true, items: { type: 'string', enum: STAY_CHANNELS }, description: 'Omit to keep (new: all); null is all.' } }
const socialAccount = { provider: { type: 'string', enum: SOCIAL_REPLY_PROVIDERS }, target_id: { ...text, description: 'ID of the connected Instagram account or Facebook Page from get_social_connections.' } }
const event = { type: 'string', enum: ['check_in', 'check_out'], description: 'The booking’s start or end.' }
const sendIfBookedLate = { type: 'boolean', description: 'Homes, check_in only: still send if booked after that time. Omit to keep (new: false).' }
const checkInOnly = [{ if: { required: ['send_if_booked_late'] }, then: { properties: { trigger: { const: 'check_in' } } } }]
const schedule = { oneOf: [
  { type: 'object', description: 'On receipt of a new booking or 1 or 5 minutes later.', properties: { trigger: { const: 'booking_received' }, delay_minutes: { type: 'integer', enum: BOOKING_RECEIVED_DELAYS }, ...scope }, required: ['trigger', 'delay_minutes', 'product_ids'], additionalProperties: false },
  { type: 'object', description: 'A number of days before or after the start or end, in the booking’s own timezone. Omit local_time to use the start or end clock, or provide a fixed local clock.', properties: { trigger: event, offset_days: { type: 'integer', minimum: -SCHEDULE_LIMITS.days, maximum: SCHEDULE_LIMITS.days }, local_time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, send_if_booked_late: sendIfBookedLate, ...scope }, required: ['trigger', 'offset_days', 'product_ids'], allOf: checkInOnly, additionalProperties: false },
  { type: 'object', description: 'A number of hours before (negative) or after (positive) the start or end itself. A home needs its check-in or checkout time.', properties: { trigger: event, offset_hours: { type: 'integer', minimum: -SCHEDULE_LIMITS.hours, maximum: SCHEDULE_LIMITS.hours }, send_if_booked_late: sendIfBookedLate, ...scope }, required: ['trigger', 'offset_hours', 'product_ids'], allOf: checkInOnly, additionalProperties: false },
  { type: 'object', description: 'Reply privately to an Instagram or Facebook comment containing a keyword. Match whole words in any language. Optionally send public_reply under the comment after Meta accepts the private reply. Text can include the person’s name when available. The private Instagram reply is limited to 1000 bytes.',
    properties: { trigger: { const: 'comment' }, ...socialAccount, keywords: { type: 'array', minItems: 1, maxItems: SCHEDULE_LIMITS.keywords, items: { ...text, maxLength: SCHEDULE_LIMITS.keyword } }, public_reply: { ...text, maxLength: SCHEDULE_LIMITS.public_reply } }, required: ['trigger', 'provider', 'target_id', 'keywords'], additionalProperties: false },
  { type: 'object', description: 'Reply to an Instagram or Facebook direct message that opens the conversation. Text can include the person’s name when available.', properties: { trigger: { const: 'first_message' }, ...socialAccount }, required: ['trigger', 'provider', 'target_id'], additionalProperties: false },
] }
const nullableSchedule = { anyOf: [schedule, { type: 'null' }] }
const templateFields = { id: text, organization_id: text, title: text, body: text, kind: { type: 'string', enum: ['quick_reply', 'automatic'], description: 'Derived from whether schedule is stored.' }, schedule: nullableSchedule, version: { type: 'integer', minimum: 1 }, created_at: text, updated_at: text }
const templateObject = { type: 'object', properties: templateFields, required: Object.keys(templateFields) }
const templateResult = { type: 'object', properties: { template: templateObject }, required: ['template'] }
const templateInput = { title: { ...text, maxLength: 100 }, body: { ...text, maxLength: 5000, description: `Plain text; may use these details, written as {{guest_name}}: ${GUEST_MESSAGE_VARIABLES.join(', ')}. A name not given is left out. A schedule needs its home details set on every home.` }, schedule: nullableSchedule }
const messageFields = { id: text, organization_id: text, product_id: nullableText, booking_id: { ...nullableText, description: 'The booking an automatic message is about, a stay’s included; null for a send-later reply.' }, conversation_id: nullableText,
  author_user_id: { ...nullableText, description: 'The member whose own send-later reply this is; null for an automatic message the business sends.' }, template_id: nullableText, template_title: { ...nullableText, description: 'The automatic message’s title; null for a send-later reply.' },
  template_version: { type: ['integer', 'null'], minimum: 1 }, body: text, due_at: nullableText, timezone: { ...nullableText, description: 'The booking’s timezone for an automatic message; null for a send-later reply.' },
  status: { type: 'string', enum: ['pending', 'sending', 'sent', 'failed', 'cancelled', 'skipped'] }, reason: nullableText, error_code: nullableText,
  error_field: nullableText, message_id: nullableText, started_at: nullableText, sent_at: nullableText, created_at: text, updated_at: text }
const messagingRecord = { type: ['object', 'null'], description: 'The stay or booking (a class, consultation or table) the conversation is about, as its guest reads it; null for an inquiry. starts and ends are local to timezone: a date, or a date and time.',
  properties: { unit: { type: 'string', enum: ['slot', 'nights'], description: 'nights is a stay at a home; slot is a class, consultation or table.' }, status: text, name: nullableText, location: nullableText, address: nullableText, phone: nullableText,
    party_size: { type: 'integer' }, timezone: text, starts: text, ends: text },
  required: ['unit', 'status', 'name', 'location', 'address', 'phone', 'party_size', 'timezone', 'starts', 'ends'] }
const messageObject = { type: 'object', properties: messageFields, required: Object.keys(messageFields) }
const arrivalGuideFields = {
  check_in_method: nullableText, check_in_instructions: nullableText, wifi_network: nullableText, wifi_password: nullableText,
  directions: nullableText, house_manual: nullableText,
  checkout_instructions: { type: ['array', 'null'], items: { type: 'object', properties: { task: text, details: nullableText }, required: ['task', 'details'], additionalProperties: false } },
}
const messagingHome = { type: ['object', 'null'], properties: { product_id: text, name: text, timezone: text, ...arrivalGuideFields }, required: ['product_id', 'name', 'timezone', ...Object.keys(arrivalGuideFields)], additionalProperties: false }
const messagingStay = { type: ['object', 'null'], properties: { id: text, product_id: text, status: text, check_in_date: text, check_out_date: text, guest_name: nullableText, adults: { type: 'integer' }, children: { type: 'integer' }, infants: { type: 'integer' } }, required: ['id', 'product_id', 'status', 'check_in_date', 'check_out_date', 'guest_name', 'adults', 'children', 'infants'], additionalProperties: false }

export const GUEST_MESSAGING_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_message_templates', domain: 'guest_messaging', minimumRole: 'member', description: 'List saved messages: automatic ones (for bookings, or replies to Instagram and Facebook) have a schedule, quick replies don’t.',
    inputSchema: { ...paginationInputSchema, kind: { type: 'string', enum: ['automatic', 'quick_reply'] } }, outputSchema: { type: 'object', properties: { templates: { type: 'array', items: templateObject }, page_info: pageInfoObject }, required: ['templates', 'page_info'] } }),
  organizationTool({ name: 'create_message_template', domain: 'guest_messaging', minimumRole: 'admin', description: 'Create a saved message. With a schedule it is sent automatically for every booking of the chosen offerings, in each booking’s timezone, or as a reply to Instagram and Facebook comments or first messages; schedule null makes a quick reply. Guests already get their home’s check-in instructions at 10:00 the day before arrival.',
    inputSchema: templateInput, required: ['title', 'body', 'schedule'], outputSchema: templateResult }),
  organizationTool({ name: 'update_message_template', domain: 'guest_messaging', minimumRole: 'admin', description: 'Edit a saved message. schedule null cancels its pending sends. Messages already sent or failed don’t go out again.',
    inputSchema: { template_id: text, version: { type: 'integer', minimum: 1 }, ...templateInput }, required: ['template_id', 'version', 'title', 'body', 'schedule'], outputSchema: templateResult }),
  organizationTool({ name: 'delete_message_template', domain: 'guest_messaging', minimumRole: 'admin', description: 'Delete a saved message and cancel its pending sends.',
    inputSchema: { template_id: text, version: { type: 'integer', minimum: 1 } }, required: ['template_id', 'version'], outputSchema: { type: 'object', properties: { template_id: text, status: { const: 'deleted' } }, required: ['template_id', 'status'] } }),
  organizationTool({ name: 'get_guest_messaging_context', domain: 'guest_messaging', minimumRole: 'member', description: 'Read what a guest conversation is about: the booking, or the home and stay with its private check-in instructions.',
    inputSchema: { conversation_id: text }, required: ['conversation_id'], outputSchema: { type: 'object', properties: { conversation_id: text, home: messagingHome, stay: messagingStay, record: messagingRecord }, required: ['conversation_id', 'home', 'stay', 'record'] } }),
  organizationTool({ name: 'list_scheduled_guest_messages', domain: 'guest_messaging', minimumRole: 'member', description: 'List outgoing messages, newest first: your own send-later replies and, for managers, every automatic one with its failure reason. Delivery receipts are in get_conversation.',
    inputSchema: { conversation_id: text, ...paginationInputSchema }, outputSchema: { type: 'object', properties: { messages: { type: 'array', items: messageObject }, page_info: pageInfoObject }, required: ['messages', 'page_info'] } }),
  organizationTool({ name: 'cancel_scheduled_guest_message', domain: 'guest_messaging', minimumRole: 'member', description: 'Cancel a pending message: your own send-later reply, or as a manager an automatic one.',
    inputSchema: { scheduled_message_id: text }, required: ['scheduled_message_id'], outputSchema: { type: 'object', properties: { message: { type: 'object', properties: { id: text, status: { const: 'cancelled' } }, required: ['id', 'status'], additionalProperties: false } }, required: ['message'] } }),
  organizationTool({ name: 'resend_scheduled_guest_message', domain: 'guest_messaging', minimumRole: 'member', description: 'Send a failed message again as it was saved.',
    inputSchema: { scheduled_message_id: text }, required: ['scheduled_message_id'], outputSchema: { type: 'object', properties: { message: messageObject }, required: ['message'] } }),
  organizationTool({ name: 'schedule_guest_reply', domain: 'guest_messaging', minimumRole: 'member', description: 'Send your text reply in a guest conversation later, at due_at (within a year). Cancel it with cancel_scheduled_guest_message.',
    inputSchema: { conversation_id: text, body: { ...text, maxLength: 5000, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' }, due_at: { type: 'string', format: 'date-time' } }, required: ['conversation_id', 'body', 'due_at'], outputSchema: { type: 'object', properties: { message: messageObject }, required: ['message'] } }),
]

export async function handleGuestMessagingTools(ctx: McpExecutorContext): Promise<unknown> {
  const { args, organization, toolName } = ctx, { db, env } = organization
  const principal = memberAccessPrincipal(organization.membership, { env })
  if (toolName === 'list_scheduled_guest_messages') {
    const conversationId = typeof args.conversation_id === 'string' ? args.conversation_id : null
    const resource = `scheduled-guest-messages:${principal.organizationId}:${conversationId}`, window = mcpPageWindow(args, { resource })
    const page = await listScheduledGuestMessages(db, principal, window, conversationId)
    return { messages: page.messages, page_info: mcpPageInfo(window, page.messages.length, page.pagination.has_more, { resource }) }
  }
  const access = await stayAccessFor(principal)
  switch (toolName) {
    case 'list_message_templates': {
      const resource = `message-templates:${access.organizationId}:${args.kind ?? 'all'}`, window = mcpPageWindow(args, { resource })
      const page = await listMessageTemplates(db, access, window, undefined, args.kind === 'quick_reply' ? 'quick_reply' : args.kind === 'automatic' ? 'automatic' : undefined)
      return { templates: page.templates, page_info: mcpPageInfo(window, page.templates.length, page.pagination.has_more, { resource }) }
    }
    case 'create_message_template': return { template: await saveMessageTemplate(db, env, access, null, { title: args.title, body: args.body, schedule: args.schedule }) }
    case 'update_message_template': return { template: await saveMessageTemplate(db, env, access, requiredString(args, 'template_id'), { title: args.title, body: args.body, schedule: args.schedule, version: args.version }) }
    case 'delete_message_template': {
      await deleteMessageTemplate(db, env, access, requiredString(args, 'template_id'), args.version)
      return { template_id: requiredString(args, 'template_id'), status: 'deleted' }
    }
    case 'get_guest_messaging_context': {
      const saved = await guestThreadMessagingContext(db, principal, requiredString(args, 'conversation_id'))
      return { conversation_id: saved.conversation_id, record: saved.record, home: saved.home === null ? null : Object.fromEntries(Object.keys(messagingHome.properties).map(key => [key, saved.home![key as keyof NonNullable<typeof saved.home>]])), stay: saved.stay === null ? null : Object.fromEntries(Object.keys(messagingStay.properties).map(key => [key, saved.stay![key as keyof NonNullable<typeof saved.stay>]])) }
    }
    case 'cancel_scheduled_guest_message': {
      const saved = await cancelScheduledGuestMessage(db, env, access, requiredString(args, 'scheduled_message_id'))
      return { message: { id: saved.id, status: saved.status } }
    }
    case 'resend_scheduled_guest_message': return { message: await resendScheduledGuestMessage(db, env, access, requiredString(args, 'scheduled_message_id')) }
    case 'schedule_guest_reply': return { message: await scheduleGuestReply(db, principal, requiredString(args, 'conversation_id'), { body: args.body, due_at: args.due_at }) }
    default: return NOT_HANDLED
  }
}
