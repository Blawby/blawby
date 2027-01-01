import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { prepareConversationPage } from '~/server/domain/conversation-history'
import { cancelledLeaseInvitationQuery } from '~/server/domain/lease-invitations'
import { cancelledLease } from '~/server/utils/lease-signing-screen'
import type { BatchQuery } from '~/server/db'
import { readMemberPane, type MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, bookingOperationsScope } from '~/server/utils/member-access'
import { messageBatch } from '~/server/utils/conversation-request'
import { applicationLocale } from '~/server/utils/localization'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformLocale, platformText } from '~/shared/platform-locales'
import { THREAD_LABEL_KEYS, threadLabel } from '~/shared/thread-labels'
import { accountReservationPath, bookingEditorPath, conversationReservationPath, guestConversationPath, type ConversationPage } from '~/shared/messages-contract'
import { CONVERSATION_MAILBOXES, conversationPath, quickRepliesLink } from '~/shared/inbox-screen'
import { getVerticalCopy } from '~/utils/vertical-copy'

const THREAD_WINDOW = { before: null, limit: 40 } as const

/** The conversation as a catalog document: its first page, read once, and every word the thread shows in the reader's language. */
export async function readThreadScreen(event: H3Event, conversationId: string, query: URLSearchParams): Promise<CatalogScreenDocument> {
  const org = query.get('org')
  if (org !== null) return readMemberPane(event, threadScreenPane(event, org, conversationId, query))
  const read = await messageBatch(event, 'Read conversation', viewer => {
    const locale = applicationLocale(event)
    const plan = prepareConversationPage({ conversationId, userId: { query: viewer }, locale }, THREAD_WINDOW)
    return { queries: [...plan.queries, cancelledLeaseInvitationQuery({ query: viewer }, conversationId)], async read(db, env, rows, userId) {
      if (!rows[0]!.results.length && rows.at(-1)!.results.length) {
        const ended = cancelledLease(locale)
        return { title: ended.title, presentation: dashboardPresentation, fields: [], rows: [], back_to: '/dashboard/account/messages', empty_title: ended.message, empty_detail: ended.detail }
      }
      const page = await plan.read(db, env, rows, userId)
      if (!('conversation' in page)) throw new Error('A conversation screen reads its first page')
      return threadDocument(locale, query, page, userId)
    } }
  })
  return read()
}

/**
 * A business's conversation as a pane of its page, read as the member: the conversation is an id, or the SQL that reads it in the page's batch.
 * Its reservation, beside it on a wide screen, is not read here: that pane's document is its own request, which the shell sends with the page.
 */
export function threadScreenPane(event: H3Event, slug: string, conversation: string | BatchQuery, query: URLSearchParams): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const page = prepareConversationPage({ conversationId: conversation, userId: { query: BATCH_VIEWER.user }, organizationId: { query: BATCH_VIEWER.organization }, locale }, THREAD_WINDOW, undefined, query.get('message_id') ?? undefined)
  return { slug, statements: page.queries, read: async ({ db, env, rows, userId, organization }) => {
    const read = await page.read(db, env, rows, userId)
    if (!('conversation' in read)) throw new Error('A conversation pane reads its first page')
    const canReadScheduled = read.viewer_role === 'member' && read.conversation.kind !== 'team' && await bookingOperationsScope(organization) !== null
    return threadDocument(locale, query, read, userId, canReadScheduled)
  } }
}

function threadDocument(locale: string, query: URLSearchParams, page: ConversationPage, viewerUserId: string, canReadScheduled = false): CatalogScreenDocument {
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error(`No platform locale catalog for locale "${locale}"`)
  const labels = Object.fromEntries(THREAD_LABEL_KEYS.map(key => {
    const text = catalog.messages[key]
    if (text === undefined) throw new Error(`Platform locale ${locale} is missing ${key}`)
    return [key, text]
  }))
  const personal = query.get('scope') === 'account'
  const { id: conversationId, vertical, organization_slug: slug, booking_id: bookingId } = page.conversation
  // The conversation opened from Past or Blocked stays under that mailbox, and so does everything it opens.
  const named = query.get('mailbox')
  const mailbox = CONVERSATION_MAILBOXES.find(value => value === named)
  if (named !== null && (!mailbox || personal)) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose Past or Blocked' })
  const path = personal ? guestConversationPath('account', conversationId) : conversationPath(slug, conversationId, mailbox)
  const party = getVerticalCopy(vertical, locale)
  // A report is about the one person who sent it: the sentence carries the singular, where blocking and managing name the plural list.
  labels['cms.tell_blawby_what_this_value_1_sent'] = threadLabel(labels, 'cms.tell_blawby_what_this_value_1_sent', { value_1: party.guestLabel })
  if (vertical === 'service') labels['cms.show_reservation'] = platformText(locale, 'cms.show_value_1', { value_1: platformText(locale, 'cms.consultation') })
  if (vertical === 'service' || vertical === 'agency') {
    labels['cms.block_this_guest'] = platformText(locale, 'cms.block_value_1', { value_1: party.guestLabel })
    labels['cms.the_guest_could_not_be_removed'] = labels['cms.the_conversation_could_not_be_updated']!
  }
  const reservation = bookingId
    ? personal ? accountReservationPath(conversationId) : conversationReservationPath(path, bookingId) : undefined
  // An invited signer can read the lease through this guest seat without owning the reservation.
  const agreement = personal && page.viewer_role === 'guest' ? `${path}/agreement`
    : !personal && bookingId ? `${bookingEditorPath(slug, bookingId)}/agreement` : undefined
  const conversation = page.conversation
  // A guest's conversation is headed by the guest, as its inbox row is; a team's and Airbnb Support's keep their own title.
  const title = conversation.customer_name ?? conversation.title
  const messageId = !personal ? query.get('message_id') : null
  const scheduled = !personal && canReadScheduled ? path + '/scheduled' : undefined
  return {
    title, rows: [], fields: [], presentation: dashboardPresentation,
    read_ahead: [reservation, scheduled].filter((to): to is string => Boolean(to)),
    thread: { conversation_id: conversationId, path, ...(messageId ? { message_id: messageId } : {}), api_path: `/api/messages/${encodeURIComponent(conversationId)}`, personal, org_slug: personal ? null : slug, viewer_user_id: viewerUserId, party: vertical === 'service' ? 'clients' : 'guests', party_label: party.guestsLabelPlural, locale, labels, page, scheduled_to: scheduled, quick_replies_to: scheduled ? quickRepliesLink(slug, { conversationId, ...mailbox && { mailbox } }).to : undefined, reservation_to: reservation, agreement_to: agreement, photo_upload: { ...uploadLimit(locale, MAX_IMAGE_BYTES), unreadable_label: platformText(locale, 'cms.the_photo_could_not_be_read') } },
  }
}
