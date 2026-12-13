import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import type { H3Event } from 'nitro'
import { loadConversationPage, prepareConversationPage } from '~/server/domain/conversation-history'
import type { BatchQuery } from '~/server/db'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { messageSession } from '~/server/utils/conversation-request'
import { applicationLocale } from '~/server/utils/localization'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformLocale, platformText } from '~/shared/platform-locales'
import { THREAD_LABEL_KEYS, threadLabel } from '~/shared/thread-labels'
import { accountReservationPath, guestConversationPath, type ConversationPage } from '~/shared/messages-contract'
import { getVerticalCopy } from '~/utils/vertical-copy'

const THREAD_WINDOW = { before: null, limit: 40 } as const

/** The conversation as a catalog document: its first page, read once, and every word the thread shows in the reader's language. */
export async function readThreadScreen(event: H3Event, conversationId: string, query: URLSearchParams): Promise<CatalogScreenDocument> {
  const { db, env, user } = await messageSession(event)
  const locale = applicationLocale(event)
  return threadDocument(locale, query, await loadConversationPage(db, env, { conversationId, userId: user.id, locale }, THREAD_WINDOW), user.id)
}

/**
 * A business's conversation as a pane of its page, read as the member: the conversation is an id, or the SQL that reads it in the page's batch.
 * Its reservation, beside it on a wide screen, is not read here: that pane's document is its own request, which the shell sends with the page.
 */
export function threadScreenPane(event: H3Event, slug: string, conversation: string | BatchQuery, query: URLSearchParams): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const page = prepareConversationPage({ conversationId: conversation, userId: { query: BATCH_VIEWER.user }, locale }, THREAD_WINDOW)
  return { slug, statements: page.queries, read: async ({ db, env, rows, userId }) => {
    const read = await page.read(db, env, rows, userId)
    if (!('conversation' in read)) throw new Error('A conversation pane reads its first page')
    return threadDocument(locale, query, read, userId)
  } }
}

function threadDocument(locale: string, query: URLSearchParams, page: ConversationPage, viewerUserId: string): CatalogScreenDocument {
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error(`No platform locale catalog for locale "${locale}"`)
  const labels = Object.fromEntries(THREAD_LABEL_KEYS.map(key => {
    const text = catalog.messages[key]
    if (text === undefined) throw new Error(`Platform locale ${locale} is missing ${key}`)
    return [key, text]
  }))
  const personal = query.get('scope') === 'account'
  const { id: conversationId, vertical, organization_slug: slug, booking_id: bookingId } = page.conversation
  const party = getVerticalCopy(vertical, locale)
  // A report is about the one person who sent it: the sentence carries the singular, where blocking and managing name the plural list.
  labels['cms.tell_blawby_what_this_value_1_sent'] = threadLabel(labels, 'cms.tell_blawby_what_this_value_1_sent', { value_1: party.guestLabel })
  // The booking's reservation opens beside its conversation, unless the guest came to ask for a change.
  const reservation = bookingId && !(personal && query.get('intent') === 'booking-change')
    ? personal ? accountReservationPath(conversationId) : `${guestConversationPath(slug, conversationId)}/reservation/${encodeURIComponent(bookingId)}` : undefined
  return {
    title: page.conversation.title, rows: [], fields: [], presentation: dashboardPresentation, ...(reservation ? { auto_open: reservation } : {}),
    thread: { conversation_id: conversationId, api_path: `/api/messages/${encodeURIComponent(conversationId)}`, personal, org_slug: personal ? null : slug, viewer_user_id: viewerUserId, party: vertical === 'service' ? 'clients' : 'guests', party_label: party.guestsLabelPlural, locale, labels, page, photo_upload: { ...uploadLimit(locale, MAX_IMAGE_BYTES), unreadable_label: platformText(locale, 'cms.the_photo_could_not_be_read') } },
  }
}
