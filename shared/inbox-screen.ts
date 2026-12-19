import type { DashboardDocumentLink } from './dashboard-presentation'

export type InboxScreenQuery = {
  mailbox?: 'current' | 'past' | 'blocked'
  kind?: string
  unread?: string
  starred?: string
  q?: string
  search?: string
  settings?: string
  location_id?: string
  offset?: string
  limit?: string
}

const filterKeys = ['kind', 'unread', 'starred', 'q', 'search', 'settings', 'location_id', 'offset', 'limit'] as const
const mailboxPath = (slug: string | null) => '/dashboard/' + (slug === null ? 'account' : encodeURIComponent(slug)) + '/messages'

export function inboxScreenPattern(slug: string | null) {
  return {
    path_template: mailboxPath(slug), path_parameter: 'path', query_parameters: ['archived', 'blocked', ...filterKeys],
    document: { kind: 'layout', endpoint: '/api/messages?view=screen' },
  } as const
}

export function inboxScreenFilters(query: URLSearchParams): InboxScreenQuery {
  if (query.has('archived') && query.has('blocked')) throw new Error('Choose one mailbox')
  const filters: InboxScreenQuery = { mailbox: query.has('archived') ? 'past' : query.has('blocked') ? 'blocked' : 'current' }
  for (const key of filterKeys) {
    const values = query.getAll(key)
    if (values.length > 1) throw new Error('Duplicate inbox filter ' + key)
    if (values.length) filters[key] = values[0]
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
  if (values.mailbox === 'past') query.set('archived', '')
  if (values.mailbox === 'blocked') query.set('blocked', '')
  return { to: mailboxPath(slug) + (query.size ? '?' + query : ''), document: { kind: 'layout', endpoint: '/api/messages?' + endpoint } }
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
 * Quick replies: the business's list, or, under a conversation, the ones to send in it (`manage`: the list, opened from there). Each returns by its
 * route to where it was opened: under a conversation to it, with `settings` to Messaging settings.
 */
export function quickRepliesLink(slug: string, { conversationId, manage, settings, offset = 0 }: { conversationId?: string; manage?: true; settings?: true; offset?: number } = {}): DashboardDocumentLink {
  const query = new URLSearchParams()
  if (settings) query.set('settings', '1')
  if (manage) query.set('manage', '1')
  if (offset) query.set('offset', String(offset))
  const to = mailboxPath(slug) + (conversationId ? '/' + encodeURIComponent(conversationId) : '') + '/quick-replies' + (query.size ? '?' + query : '')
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
export function automaticMessageFormReference(slug: string, id: string, productId?: string, quickReply = false): DashboardDocumentLink['document'] {
  const query = new URLSearchParams({ org: slug, view: 'form' })
  if (productId) query.set('product_id', productId)
  if (quickReply) query.set('kind', 'quick_reply')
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
