import { releasedApp } from '~/server/utils/app-version'
import { applicationLocale } from '~/server/utils/localization'
import type { DbClient } from '~/server/db'
import { HTTPError, type H3Event } from 'nitro'
import { readWorkspaceInbox } from '~/server/domain/guest-threads/repository'
import type {
  GuestThreadSubmissionType,
  InboxListPage,
  InboxRow,
  InboxFilterKind,
} from '~/server/domain/guest-threads/types'
import type { GuestThreadMailbox } from '~/server/domain/guest-threads/mailbox'
import { organizationSession, requireOrganizationPrincipal } from '~/server/utils/location-access'
import type { MemberAccessPrincipal } from '~/server/utils/member-access'
import { assertConversationAccess, type ConversationRow } from '~/server/domain/conversations'
import type { CloudflareEnv } from '~/server/utils/auth'
import { messageListPage } from '~/server/domain/guest-message-schedule'

export interface DashboardGuestThreadListQuery {
  conversationIds?: string[]
  includeSortKey?: boolean
  limit?: number
  offset?: number
  locationId?: string | null
  type?: GuestThreadSubmissionType | null
  kind?: InboxFilterKind | null
  q?: string | null
  unreadOnly?: boolean
  mailbox?: GuestThreadMailbox | null
}

export const INBOX_FILTERS = ['all', 'guests', 'support', 'team', 'jobs'] as const
/** A filter as the list reads it: All is no filter. */
export const inboxFilterKind = (filter: typeof INBOX_FILTERS[number] | null): InboxFilterKind | null =>
  filter === null || filter === 'all' ? null : filter === 'guests' ? 'guest' : filter === 'jobs' ? 'job' : filter

/**
 * The keys a caller may send are the keys read here: a parameter the list
 * does not implement is refused, never accepted and dropped (`?search=` once
 * returned the whole inbox, which a test then asserted against for months).
 */
export function parseGuestThreadListQuery(query: Record<string, unknown>): DashboardGuestThreadListQuery {
  const invalid = (field: string, message: string) => new HTTPError({ statusCode: 400, message, data: { code: 'INVALID_GUEST_THREAD_FILTER', field } })
  const unsupported = Object.keys(query).filter(key => !GUEST_THREAD_LIST_PARAMS.has(key))
  if (unsupported.length) throw invalid(unsupported.join(','), `Unsupported query parameter(s): ${unsupported.join(', ')}`)
  for (const key of ['limit', 'offset'] as const) {
    const value = query[key]
    if (value !== undefined && (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))
      || (key === 'limit' ? Number(value) < 1 || Number(value) > 100 : Number(value) < 0))) {
      throw invalid(key, key === 'limit' ? 'limit must be an integer from 1 to 100' : 'offset must be a nonnegative safe integer')
    }
  }
  // An absent filter lists everything; a present one that is not a value the
  // filter takes is refused, never read as absent and answered with every row.
  function filter<T extends string>(key: string, values: readonly T[]): T | null {
    const value = query[key]
    if (value === undefined) return null
    if (typeof value === 'string' && (values as readonly string[]).includes(value)) return value as T
    throw invalid(key, `${key} must be one of: ${values.join(', ')}`)
  }
  function id(key: string): string | null {
    const value = query[key]
    if (value === undefined) return null
    if (typeof value === 'string' && value.trim()) return value.trim()
    throw invalid(key, `${key} must be a non-empty string`)
  }
  const ids = id('ids')?.split(',')
  if (ids && (ids.length > 100 || ids.some(value => !value || value.length > 200) || query.offset !== undefined)) {
    throw invalid('ids', 'ids must name up to 100 conversations without an offset')
  }
  const includeSortKey = filter('sort_key', ['1'])
  const unread = filter('unread', ['1', 'true', '0', 'false'])
  const q = id('q')
  if (q !== null && q.length > 200) throw invalid('q', 'q must be at most 200 characters')
  const kind = filter('kind', INBOX_FILTERS)
  return {
    ...ids && { conversationIds: ids },
    ...includeSortKey && { includeSortKey: true },
    limit: query.limit === undefined ? 100 : Number(query.limit),
    offset: query.offset === undefined ? 0 : Number(query.offset),
    locationId: id('location_id'),
    type: filter<GuestThreadSubmissionType>('type', ['contact', 'booking', 'stay']),
    kind: inboxFilterKind(kind),
    q,
    unreadOnly: unread === '1' || unread === 'true',
    mailbox: filter<GuestThreadMailbox>('mailbox', ['current', 'past', 'blocked']),
  }
}

// `org` is the dashboard's route scope, not a filter, and is read elsewhere.
const GUEST_THREAD_LIST_PARAMS = new Set([
  'location_id', 'type', 'kind', 'q', 'unread', 'mailbox', 'org', 'limit', 'offset', 'ids', 'sort_key', 'locale',
])

/** The extra row proves whether another page exists; no total is inferred. */
export function guestThreadListPage(inbox: { threads: InboxRow[]; has_unread: boolean }, query: Pick<DashboardGuestThreadListQuery, 'limit' | 'offset'>): InboxListPage {
  const { items: threads, pagination } = messageListPage(inbox.threads, { limit: query.limit ?? 100, offset: query.offset ?? 0 })
  return { threads, pagination, has_unread: inbox.has_unread }
}

/** The list response the installed apps read. */
export async function memberInbox(db: DbClient, organizationId: string, userId: string, query: DashboardGuestThreadListQuery, locale = 'en', native = false): Promise<InboxListPage> {
  const options = {
    locale,
    releasedApp: native,
    installedApp: true,
    conversationIds: query.conversationIds,
    includeSortKey: query.includeSortKey,
    limit: (query.limit ?? 100) + 1,
    offset: query.offset ?? 0,
    locationId: query.locationId ?? null,
    userId,
    type: query.type ?? null,
    kind: query.kind ?? null,
    q: query.q ?? null,
    mailbox: query.mailbox ?? null,
    unreadOnly: query.unreadOnly ?? false,
  }
  return guestThreadListPage(await readWorkspaceInbox(db, organizationId, options), query)
}

/** Every conversation the member sees through their current workspace membership and conversation seats. */
export async function loadOrganizationConversations(event: H3Event, organizationId: string, query: DashboardGuestThreadListQuery) {
  const { db, session } = await organizationSession(event)
  // The installed iPhone and Android apps read this list and have no Jobs filter, so their Team holds the job conversations too. The web reads the inbox screen.
  const kind = query.kind === 'team' ? 'staff' : query.kind
  return memberInbox(db, organizationId, session.user.id, { ...query, kind }, applicationLocale(event), releasedApp(event))
}


/** One conversation the member may read, by the one access statement. */
export async function memberConversation(event: H3Event, organizationId: string, conversationId: string, guestOnly = false): Promise<{ db: DbClient; env: CloudflareEnv; principal: MemberAccessPrincipal; conversation: ConversationRow }> {
  const { db, env, principal } = await requireOrganizationPrincipal(event, organizationId)
  return { db, env, principal, conversation: await assertConversationAccess(db, principal, conversationId, guestOnly) }
}
