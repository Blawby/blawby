import type { H3Event } from 'nitro'
import { loadConversationPage } from '~/server/domain/conversation-history'
import { conversationIdParam, messageSession } from '~/server/utils/conversation-request'
import { applicationLocale } from '~/server/utils/localization'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformLocale } from '~/shared/platform-locales'
import { THREAD_LABEL_KEYS } from '~/shared/thread-labels'
import { accountReservationPath, guestConversationPath } from '~/shared/messages-contract'
import { getVerticalCopy } from '~/utils/vertical-copy'

/** The conversation as a catalog document: its first page, read once, and every word the thread shows in the reader's language. */
export async function readThreadScreen(event: H3Event): Promise<CatalogScreenDocument> {
  const { db, env, user } = await messageSession(event)
  const conversationId = conversationIdParam(event)
  const locale = applicationLocale(event)
  const page = await loadConversationPage(db, env, { conversationId, userId: user.id, locale }, { before: null, limit: 40 })
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error(`No platform locale catalog for locale "${locale}"`)
  const labels = Object.fromEntries(THREAD_LABEL_KEYS.map(key => {
    const text = catalog.messages[key]
    if (text === undefined) throw new Error(`Platform locale ${locale} is missing ${key}`)
    return [key, text]
  }))
  const personal = event.url.searchParams.get('scope') === 'account'
  const { vertical, organization_slug: slug, booking_id: bookingId } = page.conversation
  // The booking's reservation opens beside its conversation, unless the guest came to ask for a change.
  const reservation = bookingId && !(personal && event.url.searchParams.get('intent') === 'booking-change')
    ? personal ? accountReservationPath(conversationId) : `${guestConversationPath(slug, conversationId)}/reservation/${encodeURIComponent(bookingId)}` : undefined
  return {
    title: page.conversation.title, rows: [], fields: [], presentation: dashboardPresentation, ...(reservation ? { auto_open: reservation } : {}),
    thread: { conversation_id: conversationId, api_path: `/api/messages/${encodeURIComponent(conversationId)}`, personal, org_slug: personal ? null : slug, viewer_user_id: user.id, party: vertical === 'service' ? 'clients' : 'guests', party_label: getVerticalCopy(vertical, locale).guestsLabelPlural, locale, labels, page },
  }
}
