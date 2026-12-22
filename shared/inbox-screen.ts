import type { DashboardDocumentLink } from './dashboard-presentation'

export type InboxScreenQuery = {
  mailbox?: 'current' | 'past' | 'blocked'
  kind?: string
  unread?: string
  q?: string
  search?: string
  /** Past conversations opened from Messaging settings, where its Back returns. */
  from_settings?: '1'
  location_id?: string
  offset?: string
  limit?: string
}

const filterKeys = ['kind', 'unread', 'q', 'search', 'location_id', 'offset', 'limit', 'from_settings'] as const
const mailboxPath = (slug: string | null) => '/dashboard/' + (slug === null ? 'account' : encodeURIComponent(slug)) + '/messages'
/** A mailbox other than the current one, under which a conversation opened from its list stays. */
export type ConversationMailbox = 'past' | 'blocked'
export const CONVERSATION_MAILBOXES: readonly ConversationMailbox[] = ['past', 'blocked']
/** A business's conversation, at the mailbox it was opened from. */
export function conversationPath(slug: string, conversationId: string, mailbox?: ConversationMailbox): string {
  return mailboxPath(slug) + (mailbox ? '/' + mailbox : '') + '/' + encodeURIComponent(conversationId)
}

export function inboxScreenPattern(slug: string | null) {
  return {
    path_template: mailboxPath(slug), path_parameter: 'path', query_parameters: [...filterKeys],
    document: { kind: 'layout', endpoint: '/api/messages?view=screen' },
  } as const
}

/** A mailbox's filters from its page's query; the mailbox is the page's own path (`messages`, `messages/past`, `messages/blocked`). */
export function inboxScreenFilters(query: URLSearchParams, mailbox: NonNullable<InboxScreenQuery['mailbox']> = 'current'): InboxScreenQuery {
  const filters: InboxScreenQuery = { mailbox }
  for (const key of filterKeys) {
    // Past's own: the inbox above it reads the address too.
    if (key === 'from_settings' && mailbox !== 'past') continue
    const values = query.getAll(key)
    if (values.length > 1) throw new Error('Duplicate inbox filter ' + key)
    if (values.length) Object.assign(filters, { [key]: values[0] })
  }
  return filters
}

export function inboxScreenLink(slug: string | null, values: InboxScreenQuery = {}): DashboardDocumentLink {
  const query = new URLSearchParams()
  for (const key of filterKeys) if (values[key] !== undefined) query.set(key, values[key]!)
  const endpoint = new URLSearchParams(query)
  endpoint.set('view', 'screen')
  endpoint.set('mailbox', values.mailbox ?? 'current')
  if (slug !== null) endpoint.set('org', slug)
  const mailbox = values.mailbox === 'past' || values.mailbox === 'blocked' ? '/' + values.mailbox : ''
  return { to: mailboxPath(slug) + mailbox + (query.size ? '?' + query : ''), document: { kind: 'layout', endpoint: '/api/messages?' + endpoint } }
}

/** A workspace's Messaging settings, a panel over Messages: its address keeps the inbox's filters, so the list behind it and its Close do too. */
export function messagingSettingsLink(slug: string, inbox: InboxScreenQuery = {}): DashboardDocumentLink {
  const [path, filters] = inboxScreenLink(slug, inbox).to.split('?') as [string, string?]
  return { to: path + '/settings' + (filters ? '?' + filters : ''), document: { kind: 'layout', endpoint: '/api/messages?' + new URLSearchParams({ view: 'screen', settings: '1', org: slug }) } }
}

export function automaticMessagesReference(path: string): DashboardDocumentLink['document'] {
  return { kind: 'layout', endpoint: '/api/dashboard/message-templates?' + new URLSearchParams({ path }) }
}

export function automaticMessagesLink(slug: string, productId?: string, offset = 0): DashboardDocumentLink {
  const query = new URLSearchParams()
  if (productId) query.set('product_id', productId)
  if (offset) query.set('offset', String(offset))
  const to = mailboxPath(slug) + '/automatic' + (query.size ? '?' + query : '')
  return { to, document: automaticMessagesReference(to) }
}

/**
 * Quick replies: the business's list under Messaging settings, or, under a conversation, the ones to send in it and (`manage`) the list opened from
 * there. Each is a page under where it was opened, so Back and Save return there.
 */
export function quickRepliesLink(slug: string, { conversationId, mailbox, manage, offset = 0 }: { conversationId?: string; mailbox?: ConversationMailbox; manage?: true; offset?: number } = {}): DashboardDocumentLink {
  const path = conversationId ? conversationPath(slug, conversationId, mailbox) + '/quick-replies' + (manage ? '/manage' : '') : mailboxPath(slug) + '/settings/quick-replies'
  const to = path + (offset ? '?' + new URLSearchParams({ offset: String(offset) }) : '')
  return { to, document: automaticMessagesReference(to) }
}

export function automaticMessagesPattern(slug: string) {
  return { path_template: mailboxPath(slug) + '/automatic', path_parameter: 'path', query_parameters: ['product_id', 'offset'],
    document: { kind: 'layout', endpoint: '/api/dashboard/message-templates' } } as const
}

export function automaticMessageReader(slug: string, id: string, productId?: string): DashboardDocumentLink {
  const query = new URLSearchParams({ view: 'screen' })
  if (productId) query.set('product_id', productId)
  return {
    to: mailboxPath(slug) + '/automatic/' + encodeURIComponent(id) + '?' + query,
    document: { kind: 'layout', endpoint: '/api/dashboard/message-templates/' + encodeURIComponent(id) + '?' + new URLSearchParams({ org: slug, view: 'screen' }) },
  }
}

/** The form that creates (`new`) or edits one automatic message, opened over the automatic messages list. */
export function automaticMessageFormReference(slug: string, id: string, productId?: string, quickReply = false, under?: { conversationId: string; mailbox?: ConversationMailbox }): DashboardDocumentLink['document'] {
  const query = new URLSearchParams({ org: slug, view: 'form' })
  if (productId) query.set('product_id', productId)
  if (quickReply) query.set('kind', 'quick_reply')
  // A quick reply edited from a conversation's list returns to it.
  if (under) query.set('conversation_id', under.conversationId)
  if (under?.mailbox) query.set('mailbox', under.mailbox)
  return { kind: 'catalog_screen', endpoint: '/api/dashboard/message-templates/' + encodeURIComponent(id) + '?' + query }
}

/** The outbox of automatic messages and send-later replies, read as a layout document by its page path. */
export function scheduledMessagesLink(slug: string, query: URLSearchParams = new URLSearchParams()): DashboardDocumentLink {
  const to = mailboxPath(slug) + '/scheduled' + (query.size ? '?' + query : '')
  return { to, document: { kind: 'layout', endpoint: '/api/dashboard/scheduled-guest-messages?' + new URLSearchParams({ path: to }) } }
}

export function scheduledMessagesPattern(slug: string) {
  return { path_template: mailboxPath(slug) + '/scheduled', path_parameter: 'path', query_parameters: ['conversation_id', 'product_id', 'offset'],
    document: { kind: 'layout', endpoint: '/api/dashboard/scheduled-guest-messages' } } as const
}
