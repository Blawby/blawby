import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import type { BatchQuery } from '~/server/db'
import { GUEST_REVIEW_FEEDBACK_LIMIT, GUEST_REVIEW_TEXT_LIMIT, guestReviewCategories, guestReviewQuery, guestReviewState, guestReviewTagChoices, type GuestReviewRow } from '~/server/utils/review-management'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { requestNow } from '~/server/utils/request-scope'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { bookingEditorPath } from '~/shared/messages-contract'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { workspaceTodayBack } from '~/shared/dashboard-route'
import { isDemoOrganization } from '~/shared/demo'
import { platformText } from '~/shared/platform-locales'
import { bookingDay } from '~/server/domain/requests'
import { formatCalendarRange } from '~/utils/timezone'

export function bookingGuestReviewQuery(booking: string | BatchQuery | Date) {
  return guestReviewQuery({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, booking)
}

export function bookingGuestReviewFrom(event: H3Event, result: D1Result | undefined) {
  const state = guestReviewState(result?.results[0] as GuestReviewRow | undefined, requestNow(event))
  return state && (state.guest_review_submitted_at || !isDemoOrganization(state)) ? state : null
}

export function guestReviewTitle(locale: string, state: Pick<GuestReviewRow, 'guest_name' | 'guest_review_submitted_at'>) {
  return platformText(locale, state.guest_review_submitted_at ? 'cms.airbnb_guest_review_sent' : 'cms.airbnb_guest_review_title',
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
    const workspace = `/dashboard/${encodeURIComponent(slug)}`
    const requested = at ? new URL(at, 'https://dashboard.local').searchParams.get('back') : getQuery(event).back
    const back = workspaceTodayBack(slug, typeof requested === 'string' ? requested : undefined)
      ?? (typeof requested === 'string' && requested.startsWith(`${workspace}/`) && !requested.includes('..')
        ? requested : bookingEditorPath(slug, bookingId))
    const dates = formatCalendarRange(bookingDay(state.starts_at, state.timezone), bookingDay(state.ends_at, state.timezone), locale)
    const summary = [state.guest_name, dates, state.days_left !== null ? guestReviewDaysLeft(locale, state.days_left) : null].filter(Boolean).join('\n')
    const title = guestReviewTitle(locale, state)
    const categoryLabel = (category: string) => t(`airbnb_guest_review_${category}`)
    const stars = (rating: number) => `${new Intl.NumberFormat(locale).format(rating)} ★`
    const heading = { id: 'stay', group: 'summary', heading: true as const, label: state.home_name, summary }
    const base = { title, presentation: dashboardPresentation, back_to: back,
      ...state.expiresAt && !state.expired && state.days_left !== null ? { stale_at: new Date(state.expiresAt.getTime() - (state.days_left - 1) * 86_400_000).toISOString() } : {} }
    const sent = state.guest_review
    if (sent) return { ...base, fields: [], rows: [
      heading,
      ...sent.scores.map(({ category, rating }) => ({ id: category, label: categoryLabel(category), value: stars(rating) })),
      { id: 'public_review', label: t('airbnb_guest_review_public'), summary: sent.public_review },
      ...(sent.tags?.length ? [{ id: 'tags', label: t('guest_review_tags'), summary: sent.tags.map(value =>
        t(`guest_review_tag_${guestReviewTagChoices.find(tag => tag.value === value)!.tag}`)).join(', ') }] : []),
      ...(sent.private_review ? [{ id: 'private_review', label: t('airbnb_guest_review_private'), summary: sent.private_review }] : []),
      { id: 'is_reviewee_recommended', label: t('airbnb_guest_review_recommend'), value: t(sent.is_reviewee_recommended ? 'yes' : 'no') },
    ] }
    if (state.guest_review_submitted_at) return { ...base, fields: [], rows: [heading] }
    if (state.expired) return { ...base, fields: [], rows: [
      heading, { id: 'status', label: t('airbnb_guest_review_expired') },
    ] }
    if (state.days_left === null) throw new HTTPError({ status: 404, message: 'This stay has no open Airbnb guest review' })
    const ratings: CatalogField[] = guestReviewCategories.map((category, index) => ({
      key: `scores.${index}.rating`, kind: 'radio', choice_layout: 'compact', label: categoryLabel(category), value: '',
      choices: [1, 2, 3, 4, 5].map(rating => ({ value: String(rating), label: stars(rating), body: { rating } })),
    }))
    const fields: CatalogField[] = [
      ...ratings,
      { key: 'public_review', kind: 'textarea', label: t('airbnb_guest_review_public'), value: '', rows: 4, trim: true, max_length: GUEST_REVIEW_TEXT_LIMIT },
      { key: 'private_review', kind: 'textarea', label: t('airbnb_guest_review_private'), value: '', rows: 3, trim: true, max_length: GUEST_REVIEW_TEXT_LIMIT, optional: true, omit_empty: true },
      { key: 'tags', kind: 'tags', label: t('guest_review_tags'), value: '', values: [], optional: true, choice_style: 'chips',
        visible_when: [{ field: 'scores.0.rating', filled: true }, { field: 'scores.1.rating', filled: true }, { field: 'scores.2.rating', filled: true }],
        choices: guestReviewTagChoices.map(tag => ({ value: tag.value, label: t(`guest_review_tag_${tag.tag}`),
          visible_when: { field: `scores.${guestReviewCategories.indexOf(tag.category)}.rating`, values: tag.ratings } })) },
      { key: 'is_reviewee_recommended', kind: 'radio', choice_layout: 'compact', label: t('airbnb_guest_review_recommend'), value: '',
        choices: [true, false].map(value => ({ value: String(value), label: t(value ? 'yes' : 'no'), body: { is_reviewee_recommended: value } })) },
    ]
    const observations: CatalogField = { key: 'observations', kind: 'textarea', label: t('guest_review_observations'),
      value: '', optional: true, omit_empty: true, trim: true, max_length: GUEST_REVIEW_FEEDBACK_LIMIT,
      visible_when: [{ field: 'draft', values: ['suggest'] }] }
    const draft: CatalogField = { key: 'draft', kind: 'radio', label: t('review_guest'), value: '',
      choices: [{ value: 'write', label: t('guest_review_write') }, { value: 'suggest', label: t('suggest_draft') }] }
    return {
      ...base, rows: [], intro: { rows: [heading, ...state.guest_review_feedback
        ? [{ id: 'turnover-feedback', label: t('guest_review_feedback'), summary: state.guest_review_feedback }] : []] },
      fields: [], steps: [
        { id: 'draft', title, progress: '', next_label: t('next'), fields: [draft.key, observations.key], controls: [draft, observations], apply: { response_key: 'public_review', field: 'public_review' } },
        { id: 'review', title, progress: '', back_label: t('back'), fields: fields.map(field => field.key), controls: fields, base: { scores: guestReviewCategories.map(category => ({ category })) } },
      ], save_label: t('airbnb_guest_review_submit'), cancel_label: t('cancel'),
      commit: { kind: 'submit_request', method: 'POST', path: `/api/dashboard/bookings/${encodeURIComponent(bookingId)}/guest-review?org=${encodeURIComponent(slug)}`,
        step_key: 'step', refresh_on_refusal: ['GUEST_REVIEW_EXPIRED', 'GUEST_REVIEW_SENT', 'GUEST_REVIEW_STATE_CHANGED', 'DASHBOARD_PUBLICATION_FAILED'] },
    }
  } }
}
