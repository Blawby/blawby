import { HTTPError } from 'nitro'
import { createTeamThread, listTeamMembers, operateTeamGroup } from '~/server/domain/team-messages'
import { conversationAccessDenied, assertConversationAccess, conversationAccessSql, markConversationRead, markConversationUnread } from '~/server/domain/conversations'
import { archiveConversation, dismissNotDelivered, readWorkspaceInbox, setConversationSeat } from '~/server/domain/guest-threads/repository'
import { loadConversationPage } from '~/server/domain/conversation-history'
import { sendConversationMessage } from '~/server/domain/send-conversation-message'
import { queryFirst } from '~/server/db'
import { INBOX_FILTERS, inboxFilterKind } from '~/server/utils/dashboard-guest-threads'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { publishConversationAck, publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { mcpPageInfo, mcpPageWindow } from '~/server/utils/mcp-pagination'
import { MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { fileInput, organizationTool, pageInfoObject, paginationInputSchema, type McpToolDefinition } from './shared'
import { NOT_HANDLED, optionalString, requiredString, resolveUserUploadedMediaFile, toolFileReference, type McpExecutorContext } from './execution'

/*
  One conversation toolset for every conversation a member sees: a guest's
  (a contact, a booking, Airbnb Support) and the team's own. The list is the
  inbox's one list, unread is the inbox's one statement, and reading never
  marks anything read.
*/

const text = { type: 'string' }, nullableText = { type: ['string', 'null'] }
const conversationId = { type: 'string', minLength: 1, description: 'From list_conversations or a booking.' }
const participant = { type: 'object', properties: { id: text, member_id: text, name: text, image: nullableText }, required: ['id', 'member_id', 'name', 'image'] }
const notDelivered = { type: 'boolean', description: 'A message here was not delivered, the "!" on its row in Messages: until it is sent again or dismissed. get_conversation shows which.' }
const listRow = { type: 'object', properties: {
  conversation_id: text,
  kind: { type: 'string', enum: ['guest', 'support', 'team'], description: 'guest: a contact or a booking’s guest; support: an Airbnb Support case, or one sent from Blawby’s help page; team: members of this business, a job’s conversation included.' },
  title: { ...text, description: 'The guest, Airbnb Support, the team conversation’s name or people, or, for a job’s conversation, the job: a clean by its guest, a repair by its title.' },
  channel: { type: 'string', enum: ['airbnb', 'direct'] },
  home: nullableText, when: nullableText, preview: text, preview_from: nullableText, time: text,
  unread: { type: 'boolean', description: 'A message from someone else you have not read, as Messages shows it.' },
  muted_at: { ...nullableText, description: 'When you muted it: you get no message alerts from it. Null when it is not muted.' },
  not_delivered: notDelivered,
}, required: ['conversation_id', 'kind', 'title', 'channel', 'home', 'when', 'preview', 'preview_from', 'time', 'unread', 'muted_at', 'not_delivered'], additionalProperties: false }
const cursor = { type: ['integer', 'null'], minimum: 1 }
const messageEntries = { type: 'array', items: { type: 'object', properties: { id: text, type: { type: 'string', enum: ['message', 'day', 'event'] },
  receipt: { ...nullableText, description: 'What became of a message: Sent, Delivered, Read, or Not delivered when its provider refused it.' },
  not_delivered: { type: 'boolean', description: 'A delivery of this message failed and is neither sent again nor dismissed: the "!" under it.' },
  retryable: { type: 'boolean', description: 'It can be sent again as it was written, to those it did not reach: Try again in Messages.' },
}, required: ['id', 'type'] } }
const messageWindow = { type: 'object', properties: { before: cursor, oldest: cursor, newest: cursor, read_through: cursor }, required: ['before', 'oldest', 'newest', 'read_through'] }
const capabilities = { type: 'object', properties: {
  can_manage_participants: { type: 'boolean' }, can_invite_guest: { type: 'boolean' }, can_leave: { type: 'boolean' },
}, required: ['can_manage_participants', 'can_invite_guest', 'can_leave'] }
const composer = { type: 'object', properties: {
  channel: { type: 'string', enum: ['email', 'airbnb', 'team'] },
}, required: ['channel'] }
const messagePage = { type: 'object', properties: {
  conversation: { type: 'object', properties: {
    id: text, organization_id: text, title: text, kind: { type: 'string', enum: ['guest', 'support', 'team'] },
    participants: { type: 'array' }, composer, booking_id: nullableText,
    session: { type: ['object', 'null'], description: 'The class or experience date a session conversation is for: everyone booked into it reads what you send.', properties: {
      id: text, product_id: text, date: text, when: text,
    }, required: ['id', 'product_id', 'date', 'when'] },
  }, required: ['id', 'organization_id', 'title', 'kind', 'participants', 'composer', 'booking_id', 'session'] },
  entries: messageEntries,
  page: messageWindow,
  viewer_role: { const: 'member' },
  capabilities,
  not_delivered: notDelivered,
  failed_sends: { type: 'array', description: 'Scheduled messages that were not delivered before reaching the conversation, each with Try again in Messages.',
    items: { type: 'object', properties: { id: text, title: text, reason: text, sent_at: text, body: text, not_delivered: { type: 'boolean' } }, required: ['id', 'title', 'reason', 'sent_at'] } },
}, required: ['conversation', 'entries', 'page', 'viewer_role', 'capabilities', 'not_delivered'] }
const earlierPage = { type: 'object', properties: { conversation_id: text, entries: messageEntries, page: messageWindow }, required: ['conversation_id', 'entries', 'page'] }
const CONVERSATION_STATES = ['read', 'unread', 'archived', 'restored', 'muted', 'unmuted', 'dismiss_not_delivered']

export const CONVERSATION_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_conversations', domain: 'conversations', minimumRole: 'member', description: 'List your conversations, newest first: guests, support, team and jobs. Read one with get_conversation.',
    inputSchema: {
      kind: { type: 'string', enum: [...INBOX_FILTERS], description: 'jobs: a clean or repair was posted in it; team: the rest.' }, mailbox: { type: 'string', enum: ['current', 'past', 'blocked'] },
      unread: { type: 'boolean' },
      type: { type: 'string', enum: ['contact', 'booking', 'stay'], description: 'Guest conversations of this kind only.' },
      q: { type: 'string', minLength: 1, maxLength: 200, description: 'Every word must match the guest, home or messages.' },
      location_id: { type: 'string', minLength: 1 }, ...paginationInputSchema,
    },
    outputSchema: { type: 'object', properties: { conversations: { type: 'array', items: listRow }, has_unread: { type: 'boolean', description: 'Your Current mailbox holds an unread conversation, whatever this page\'s filters.' }, page_info: pageInfoObject }, required: ['conversations', 'has_unread', 'page_info'] },
  }),
  organizationTool({ name: 'get_conversation', domain: 'conversations', minimumRole: 'member', description: 'Read a conversation’s latest messages; pass page.before for older ones. It isn’t marked read.',
    inputSchema: { conversation_id: conversationId, before: { type: 'integer', minimum: 1 } }, required: ['conversation_id'],
    outputSchema: { type: 'object', anyOf: [messagePage, earlierPage] },
  }),
  organizationTool({ name: 'send_message', domain: 'conversations', minimumRole: 'member', description: 'Send text or a photo in a conversation, as you. Airbnb takes text and photos in separate messages. In a class or experience date’s conversation it reaches everyone booked. After a failure, retry with the same idempotency_key only.',
    inputSchema: { conversation_id: conversationId, message: { ...text, minLength: 1, maxLength: 5000, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' }, file: { ...fileInput, description: 'A photo.' }, idempotency_key: { ...text, minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]{8,128}$' }, anyOf: [{ required: ['message'] }, { required: ['file'] }] }, required: ['conversation_id', 'idempotency_key'], fileParams: ['file'],
    outputSchema: { type: 'object', properties: { conversation_id: text, message: { type: 'object', properties: { id: text, sequence: { type: 'integer', minimum: 1 } }, required: ['id', 'sequence'] } }, required: ['conversation_id', 'message'] },
  }),
  organizationTool({ name: 'set_conversation_state', domain: 'conversations', minimumRole: 'member', description: 'Mark a conversation read or unread, archive or restore it, or mute it, for yourself only, or dismiss its "not delivered" mark for everyone: nothing is sent. Archived moves it to Past until someone else writes. Muted stops your alerts for it. Read and unread need a message from someone else (409 NOTHING_TO_MARK). dismiss_not_delivered clears a guest conversation’s "!" without sending the message; the messages stay recorded as not delivered.',
    inputSchema: { conversation_id: conversationId, state: { type: 'string', enum: CONVERSATION_STATES },
      message_id: { ...text, minLength: 1, description: 'With read: the newest message you saw.' },
      allOf: [{ if: { required: ['message_id'] }, then: { properties: { state: { const: 'read' } } } }] },
    required: ['conversation_id', 'state'],
    outputSchema: { type: 'object', properties: { conversation_id: text, unread: { type: 'boolean' }, last_read_message_id: nullableText, archived: { type: 'boolean' },
      muted_at: { ...nullableText, description: 'When you muted it; null when it is not muted.' }, not_delivered: { type: 'boolean' } }, required: ['conversation_id'], additionalProperties: false },
  }),
  organizationTool({ name: 'list_conversation_recipients', domain: 'conversations', minimumRole: 'member', description: 'List the teammates you can start a conversation with.',
    outputSchema: { type: 'object', properties: { current_user_id: text, members: { type: 'array', items: { ...participant, properties: { ...participant.properties, email: text, role: text }, required: [...participant.required, 'email', 'role'] } } }, required: ['current_user_id', 'members'] },
  }),
  organizationTool({ name: 'start_conversation', domain: 'conversations', minimumRole: 'member', description: 'Start a team conversation with teammates from list_conversation_recipients. It sends nothing. Three or more people make a group, which can have a name. Guests can’t be added.',
    inputSchema: { member_user_ids: { type: 'array', minItems: 1, maxItems: 49, uniqueItems: true, items: { ...text, minLength: 1 } }, name: { ...text, minLength: 1, maxLength: 100, description: 'Groups of three or more only.' }, idempotency_key: { ...text, minLength: 1, maxLength: 200, description: 'Required for a group; reuse only to retry.' }, booking_id: { ...text, minLength: 1 }, location_id: { ...text, minLength: 1 } }, required: ['member_user_ids'],
    outputSchema: { type: 'object', properties: { conversation_id: text, created: { type: 'boolean' } }, required: ['conversation_id', 'created'] },
  }),
  organizationTool({ name: 'update_conversation_group', domain: 'conversations', minimumRole: 'member', description: 'Rename a team group, add or remove people, or leave it. Creators, owners and admins manage it. New people see its history.',
    inputSchema: { conversation_id: conversationId, action: { type: 'string', enum: ['rename', 'add', 'remove', 'leave'] }, idempotency_key: { ...text, minLength: 1, maxLength: 200 }, name: { type: ['string', 'null'], minLength: 1, maxLength: 100, description: 'Rename only: a name, or null to clear it.' }, member_user_ids: { type: 'array', minItems: 1, maxItems: 49, uniqueItems: true, items: { ...text, minLength: 1 }, description: 'Add only: current workspace users to add.' }, user_id: { ...text, minLength: 1, description: 'With remove; use leave for yourself.' }, oneOf: [
      { properties: { action: { const: 'rename' } }, required: ['name'] },
      { properties: { action: { const: 'add' } }, required: ['member_user_ids'] },
      { properties: { action: { const: 'remove' } }, required: ['user_id'] },
      { properties: { action: { const: 'leave' } } },
    ] }, required: ['conversation_id', 'action', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['updated', 'left'] }, conversation_id: text }, required: ['status', 'conversation_id'] },
  }),
]

export async function handleConversationTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  if (!CONVERSATION_TOOLS.some(tool => tool.name === toolName)) return NOT_HANDLED
  const { env, db, organizationId, userId } = organization
  const principal = memberAccessPrincipal(organization.membership, { env, event: ctx.event })
  switch (toolName) {
    case 'list_conversations': {
      const kind = inboxFilterKind((args.kind as typeof INBOX_FILTERS[number] | undefined) ?? null)
      const filter = { kind, mailbox: (args.mailbox as 'current' | 'past' | 'blocked' | undefined) ?? null, unreadOnly: args.unread === true, type: (args.type as 'contact' | 'booking' | 'stay' | undefined) ?? null, q: optionalString(args, 'q'), locationId: optionalString(args, 'location_id') }
      const resource = { resource: `conversations:${JSON.stringify([organizationId, userId, filter])}` }
      const window = mcpPageWindow(args, resource)
      const options = { ...filter, userId, limit: window.limit + 1, offset: window.offset }
      const { threads: rows, has_unread } = await readWorkspaceInbox(db, organizationId, options)
      const conversations = rows.slice(0, window.limit).map(row => ({ conversation_id: row.id, kind: row.kind, title: row.title, channel: row.channel, home: row.home, when: row.when, preview: row.preview, preview_from: row.preview_from, time: row.time, unread: row.unread, muted_at: row.muted_at ?? null, not_delivered: row.not_delivered === true }))
      return { conversations, has_unread, page_info: mcpPageInfo(window, conversations.length, rows.length > window.limit, resource) }
    }
    case 'list_conversation_recipients': return { current_user_id: userId, members: await listTeamMembers(env, principal) }
    case 'start_conversation': {
      const thread = await createTeamThread(env, db, principal, args)
      return { conversation_id: thread.id, created: thread.created }
    }
  }
  const conversationId = requiredString(args, 'conversation_id')
  if (toolName === 'get_conversation') {
    const before = args.before ?? null
    if (before !== null && (typeof before !== 'number' || !Number.isSafeInteger(before) || before < 1)) throw new HTTPError({ statusCode: 400, message: 'Invalid transcript cursor', data: { code: 'INVALID_TRANSCRIPT_CURSOR', field: 'before' } })
    return loadConversationPage(db, env, { conversationId, userId, organizationId }, { before, limit: 40 })
  }
  const conversation = await assertConversationAccess(db, principal, conversationId)
  switch (toolName) {
    case 'set_conversation_state': {
      const scope = { organizationId, conversationId: conversation.id, userId }
      let saved: Record<string, unknown>
      switch (args.state) {
        case 'read':
        case 'unread': {
          const guard = await conversationAccessSql('c', principal)
          const position = args.state === 'read'
            ? await markConversationRead(db, { ...scope, guard, throughMessageId: optionalString(args, 'message_id') })
            : await markConversationUnread(db, { ...scope, guard })
          saved = { unread: !position.read, last_read_message_id: position.last_read_message_id }
          break
        }
        case 'archived':
        case 'restored':
          saved = { archived: (await archiveConversation(db, { ...scope, guard: await conversationAccessSql('c', principal), archived: args.state === 'archived' })).archived }
          break
        case 'muted':
        case 'unmuted':
          saved = await setConversationSeat(db, { ...scope, muted_at: args.state === 'muted' })
          break
        case 'dismiss_not_delivered':
          if (conversation.kind === 'team') conversationAccessDenied()
          saved = await dismissNotDelivered(db, { ...scope, guard: await conversationAccessSql('c', principal) })
          await publishConversationEvent(env, db, { conversationId: conversation.id, type: 'MESSAGE_UPDATE', chat: true })
          return { conversation_id: conversation.id, ...saved }
        default: throw new HTTPError({ statusCode: 400, message: `state must be one of ${CONVERSATION_STATES.join(', ')}`, data: { code: 'VALIDATION_ERROR', field: 'state' } })
      }
      await publishConversationAck(env, { organizationId, conversationId: conversation.id, targetUserId: userId })
      return { conversation_id: conversation.id, ...saved }
    }
    case 'update_conversation_group': {
      return await operateTeamGroup(env, db, principal, conversation.id, { ...args, action: args.action, idempotency_key: args.idempotency_key })
    }
    case 'send_message': {
      const file = args.file === undefined ? null : toolFileReference(args.file, 'file')
      const photo = file ? { sourceIds: [file.file_id], resolve: async () => {
        const resolved = await resolveUserUploadedMediaFile(file, MAX_IMAGE_BYTES)
        if (resolved.kind !== 'image') throw new HTTPError({ statusCode: 422, statusMessage: 'Messages accept only photo attachments', data: { code: 'INVALID_PHOTO', field: 'file' } })
        return [{ bytes: resolved.buffer, filename: resolved.filename }]
      } } : null
      const idempotencyKey = requiredString(args, 'idempotency_key')
      const sender = await queryFirst<{ name: string }>(db, 'SELECT name FROM user WHERE id = ?', [userId])
      if (!sender) throw new Error('Message sender account is missing')
      const message = await sendConversationMessage(env, { conversation, role: 'member', userId, senderName: sender.name, body: optionalString(args, 'message') ?? '', photos: photo ?? [], idempotencyKey })
      return { conversation_id: conversation.id, message: { id: message.id, sequence: message.sequence } }
    }
    default: return NOT_HANDLED
  }
}
