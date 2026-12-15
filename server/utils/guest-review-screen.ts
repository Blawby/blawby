import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import type { BatchQuery } from '~/server/db'
import { guestReviewCategories, guestReviewQuery, guestReviewState, guestReviewTag, guestReviewTags, type GuestReviewRow } from '~/server/utils/review-management'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { requestNow } from '~/server/utils/request-scope'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { bookingEditorPath } from '~/shared/messages-contract'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { isDemoOrganization } from '~/shared/demo'
import { platformText } from '~/shared/platform-locales'
import { bookingDay } from '~/server/domain/requests'
import { formatCalendarRange } from '~/utils/timezone'

export function bookingGuestReviewQuery(booking: string | BatchQuery) {
  return guestReviewQuery({ query: BATCH_VIEWER.organization, params: [] }, { query: BATCH_VIEWER.user, params: [] }, booking)
}

export function bookingGuestReviewFrom(event: H3Event, result: D1Result | undefined) {
  const state = guestReviewState(result?.results[0] as GuestReviewRow | undefined, requestNow(event))
  return state && (state.guest_review || !isDemoOrganization(state)) ? state : null
}

export function guestReviewTitle(locale: string, state: Pick<GuestReviewRow, 'guest_name'> & { guest_review: unknown }) {
  return platformText(locale, state.guest_review ? 'cms.airbnb_guest_review_sent' : 'cms.airbnb_guest_review_title',
    { guest: state.guest_name || platformText(locale, 'cms.guest') })
}

export function guestReviewDaysLeft(locale: string, count: number) {
  return platformText(locale, count === 1 ? 'cms.airbnb_guest_review_one_day' : 'cms.airbnb_guest_review_days', { count })
}

export function bookingGuestReviewPane(event: H3Event, slug: string, bookingId: string): MemberPane<CatalogScreenDocument> {
  return { slug, statements: [bookingGuestReviewQuery(bookingId)], async read({ rows }, at) {
    const state = bookingGuestReviewFrom(event, rows[0])
    if (!state) throw new HTTPError({ status: 404, message: 'This stay has no Airbnb guest review' })
    const locale = applicationLocale(event)
    const t = (key: string) => platformText(locale, `cms.${key}`)
    const defaultBack = bookingEditorPath(slug, bookingId)
    const requested = at ? new URL(at, 'https://dashboard.local').searchParams.get('back') : getQuery(event).back
    const back = typeof requested === 'string' && requested.startsWith(`/dashboard/${encodeURIComponent(slug)}/`) && !requested.includes('..')
      ? requested : defaultBack
    const dates = formatCalendarRange(bookingDay(state.starts_at, state.timezone), bookingDay(state.ends_at, state.timezone), locale)
    const summary = [state.guest_name, dates, !state.guest_review && state.days_left !== null ? guestReviewDaysLeft(locale, state.days_left) : null].filter(Boolean).join('\n')
    const title = guestReviewTitle(locale, state)
    const categoryLabel = (category: string) => t(`airbnb_guest_review_${category}`)
    const tagLabel = (code: string) => t(`airbnb_guest_review_${code.replace('host_review_guest_', '')}`)
    const stars = (rating: number) => `${new Intl.NumberFormat(locale).format(rating)} ★`
    const heading = { id: 'stay', group: 'summary', heading: true as const, label: state.home_name, summary }
    const base = { title, presentation: dashboardPresentation, back_to: back }
    const sent = state.guest_review
    if (sent) return { ...base, fields: [], rows: [
      heading,
      ...sent.scores.map(({ category, rating }) => ({ id: category, label: categoryLabel(category), value: stars(rating) })),
      { id: 'public_review', label: t('airbnb_guest_review_public'), summary: sent.public_review },
      ...(sent.private_review ? [{ id: 'private_review', label: t('airbnb_guest_review_private'), summary: sent.private_review }] : []),
      { id: 'is_reviewee_recommended', label: t('airbnb_guest_review_recommend'), value: t(sent.is_reviewee_recommended ? 'yes' : 'no') },
      ...(sent.tags?.length ? [{ id: 'tags', label: t('airbnb_guest_review_tags'), summary: sent.tags.map(tagLabel).join(' · ') }] : []),
    ] }
    const ratings: CatalogField[] = guestReviewCategories.map((category, index) => ({
      key: `scores.${index}.rating`, kind: 'radio', choice_layout: 'compact', label: categoryLabel(category), value: '',
      choices: [1, 2, 3, 4, 5].map(rating => ({ value: String(rating), label: stars(rating), body: { rating } })),
    }))
    const fields: CatalogField[] = [
      ...ratings,
      { key: 'public_review', kind: 'textarea', label: t('airbnb_guest_review_public'), value: '', rows: 4 },
      { key: 'private_review', kind: 'textarea', label: t('airbnb_guest_review_private'), value: '', rows: 3, optional: true, omit_empty: true },
      { key: 'is_reviewee_recommended', kind: 'radio', choice_layout: 'compact', label: t('airbnb_guest_review_recommend'), value: '',
        choices: [true, false].map(value => ({ value: String(value), label: t(value ? 'yes' : 'no'), body: { is_reviewee_recommended: value } })) },
      { key: 'tags', kind: 'tags', choice_style: 'chips', label: t('airbnb_guest_review_tags'), value: '', values: [], optional: true,
        choices: Object.values(guestReviewTags).flat().map(suffix => ({ value: guestReviewTag(suffix), label: tagLabel(suffix) })) },
    ]
    return {
      ...base, rows: [], intro: { rows: [heading] }, fields, save_label: t('airbnb_guest_review_submit'), cancel_label: t('cancel'),
      commit: { kind: 'submit_request', method: 'POST', path: `/api/dashboard/bookings/${encodeURIComponent(bookingId)}/guest-review?org=${encodeURIComponent(slug)}`,
        base: { scores: guestReviewCategories.map(category => ({ category })) } },
    }
  } }
}
