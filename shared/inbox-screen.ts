import type { DashboardDocumentLink } from './dashboard-presentation'

export type InboxScreenQuery = {
  mailbox?: 'current' | 'past' | 'blocked'
  kind?: string
  unread?: string
  q?: string
  search?: string
  /** A mailbox opened from Messaging settings, where its Back returns: the inbox's own filters, as its query, empty for none. */
  from_settings?: string
  location_id?: string
  offset?: string
  limit?: string
}

export const INBOX_FILTER_KEYS = ['kind', 'unread', 'q', 'search', 'location_id', 'offset', 'limit', 'from_settings'] as const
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
    path_template: mailboxPath(slug), path_parameter: 'path', query_parameters: [...INBOX_FILTER_KEYS],
    document: { kind: 'layout', endpoint: '/api/messages?view=screen' },
  } as const
}

/** A mailbox's filters from its page's query; the mailbox is the page's own path (`messages`, `messages/past`, `messages/blocked`). */
export function inboxScreenFilters(query: URLSearchParams, mailbox: NonNullable<InboxScreenQuery['mailbox']> = 'current'): InboxScreenQuery {
  const filters: InboxScreenQuery = { mailbox }
  // A page opened from Messaging settings names the inbox's filters: the inbox behind it reads them, and the page's own keys are not its.
  const inbox = query.get('from_settings')
  if (mailbox === 'current' && inbox !== null) return inboxScreenFilters(new URLSearchParams(inbox))
  for (const key of INBOX_FILTER_KEYS) {
    const values = query.getAll(key)
    if (values.length > 1) throw new Error('Duplicate inbox filter ' + key)
    if (values.length) Object.assign(filters, { [key]: values[0] })
  }
  return filters
}

/** The inbox's filters as the query a page opened from Messaging settings carries (`from_settings`). */
export function inboxFilterQuery(slug: string, inbox: InboxScreenQuery): string {
  return inboxScreenLink(slug, { ...inbox, mailbox: 'current', offset: undefined }).to.split('?')[1] ?? ''
}

export function inboxScreenLink(slug: string | null, values: InboxScreenQuery = {}): DashboardDocumentLink {
  const query = new URLSearchParams()
  for (const key of INBOX_FILTER_KEYS) if (values[key] !== undefined) query.set(key, values[key]!)
  const endpoint = new URLSearchParams(query)
  endpoint.set('view', 'screen')
  endpoint.set('mailbox', values.mailbox ?? 'current')
  if (slug !== null) endpoint.set('org', slug)
  const mailbox = values.mailbox === 'past' || values.mailbox === 'blocked' ? '/' + values.mailbox : ''
  return { to: mailboxPath(slug) + mailbox + (query.size ? '?' + query : ''), document: { kind: 'layout', endpoint: '/api/messages?' + endpoint } }
}

/** A workspace's Messaging settings, a panel over Messages: its address keeps the inbox's filters, so the list behind it and its Close do too. */
export function messagingSettingsLink(slug: string, inbox: InboxScreenQuery = {}): DashboardDocumentLink {
  const filters = inboxFilterQuery(slug, inbox)
  return { to: mailboxPath(slug) + '/settings' + (filters && '?' + filters),
    document: { kind: 'layout', endpoint: '/api/messages?' + new URLSearchParams([...new URLSearchParams(filters), ['view', 'screen'], ['settings', '1'], ['org', slug]]) } }
}

export function automaticMessagesReference(path: string): DashboardDocumentLink['document'] {
  return { kind: 'layout', endpoint: '/api/dashboard/message-templates?' + new URLSearchParams({ path }) }
}

export function automaticMessagesLink(slug: string, productId?: string, offset = 0, fromSettings?: string): DashboardDocumentLink {
  const query = new URLSearchParams()
  if (fromSettings) query.set('from_settings', fromSettings)
  if (productId) query.set('product_id', productId)
  if (offset) query.set('offset', String(offset))
  const to = mailboxPath(slug) + '/automatic' + (query.size ? '?' + query : '')
  return { to, document: automaticMessagesReference(to) }
}

/**
 * Quick replies: the business's list under Messaging settings, or, under a conversation, the ones to send in it and (`manage`) the list opened from
 * there. Each is a page under where it was opened, so Back and Save return there.
 */
export function quickRepliesLink(slug: string, { conversationId, mailbox, manage, offset = 0, inbox = {} }: { conversationId?: string; mailbox?: ConversationMailbox; manage?: true; offset?: number; inbox?: InboxScreenQuery } = {}): DashboardDocumentLink {
  const path = conversationId ? conversationPath(slug, conversationId, mailbox) + '/quick-replies' + (manage ? '/manage' : '') : mailboxPath(slug) + '/settings/quick-replies'
  // Under Messaging settings the list keeps the inbox's filters in its address, as the settings do.
  const query = new URLSearchParams(conversationId ? '' : inboxFilterQuery(slug, inbox))
  if (offset) query.set('offset', String(offset))
  const to = path + (query.size ? '?' + query : '')
  return { to, document: automaticMessagesReference(to) }
}

export function automaticMessagesPattern(slug: string) {
  return { path_template: mailboxPath(slug) + '/automatic', path_parameter: 'path', query_parameters: ['from_settings', 'product_id', 'offset'],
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
export function automaticMessageFormReference(slug: string, id: string, productId?: string, quickReply = false, under?: { conversationId: string; mailbox?: ConversationMailbox }, fromSettings?: string): DashboardDocumentLink['document'] {
  const query = new URLSearchParams({ org: slug, view: 'form' })
  if (productId) query.set('product_id', productId)
  if (quickReply) query.set('kind', 'quick_reply')
  // A quick reply edited from a conversation's list returns to it.
  if (under) query.set('conversation_id', under.conversationId)
  if (under?.mailbox) query.set('mailbox', under.mailbox)
  if (fromSettings) query.set('from_settings', fromSettings)
  return { kind: 'catalog_screen', endpoint: '/api/dashboard/message-templates/' + encodeURIComponent(id) + '?' + query }
}

/** The outbox of automatic messages and send-later replies, read as a layout document by its page path. */
export function scheduledMessagesLink(slug: string, query: URLSearchParams = new URLSearchParams()): DashboardDocumentLink {
  const to = mailboxPath(slug) + '/scheduled' + (query.size ? '?' + query : '')
  return { to, document: { kind: 'layout', endpoint: '/api/dashboard/scheduled-guest-messages?' + new URLSearchParams({ path: to }) } }
}

export function scheduledMessagesPattern(slug: string) {
  return { path_template: mailboxPath(slug) + '/scheduled', path_parameter: 'path', query_parameters: ['from_settings', 'conversation_id', 'product_id', 'offset'],
    document: { kind: 'layout', endpoint: '/api/dashboard/scheduled-guest-messages' } } as const
}
