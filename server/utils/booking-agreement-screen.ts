import { uploadLimit } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { hasCurrentScreens } from '~/server/utils/app-version'
import { applicationLocale } from '~/server/utils/localization'
import { bookingPane, bookingScreenAddresses, type BookingDraw } from '~/server/utils/booking-detail-screen'
import type { BatchQuery } from '~/server/db'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { platformText } from '~/shared/platform-locales'
import { agreementFromResults, agreementQueries, MAX_AGREEMENT_BYTES, presentBookingAgreement } from '~/server/domain/agreements'
import { agreementLabel, agreementProgress, isLongLease, type BookingAgreement } from '~/shared/agreements'
import { depositLabel, depositStatusLine } from '~/shared/deposits'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { formatCalendarDate, formatTime } from '~/utils/timezone'
import type { AgreementScreen } from '~/shared/booking-agreement-screen'
import { conversationAccessDenied, conversationAccessFromRow, conversationAccessQuery } from '~/server/domain/conversations'
import { guestConversationPath } from '~/shared/messages-contract'
import { cloudflareEnv } from '~/server/utils/api-response'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { cancelledLeaseInvitationQuery } from '~/server/domain/lease-invitations'
import { rentSettings } from '~/server/domain/rent-settings'
import { agreementDownload, cancelledLease, LEASE_REQUEST_LABELS, leaseRequestDocument } from './lease-signing-screen'

const PREPARE_LABELS = [
  'document_open_failed', 'agreement_sign_last', 'agreement_document_status', 'from_your_template_filled_in_from_this_booking', 'review', 'filling', 'or_upload_a_pdf', 'choose_the_pdf_to_sign',
  'replace', 'choose', 'signers', 'choose_who_signs', 'edit', 'term', 'next_mark_where_everyone_signs', 'choose_the_pdf_to_sign_0bc2b4', 'choose_at_least_one_guest_to_sign',
  'each_guest_is_emailed_a_link_to_sign_you_sign_last', 'someone_else_by_email', 'full_name', 'email', 'add', 'done', 'value_1_you', 'value_1_is_already_on_the_list',
  'value_1_for_value_2', 'fields', 'pages', 'your_fields', 'value_1_s_fields', 'signature', 'date', 'remove_value_1', 'previous_page', 'next_page', 'zoom_in', 'zoom_out',
  'page_value_1_of_value_2', 'add_each_signer_s_signature_and_date_then_drag_them_onto_the', 'back', 'request_signatures', 'close', 'removed_signer', 'you_08b041',
  'agreement_add_own_signature', 'agreement_add_signature', 'agreement_signatures_placed', 'this_pdf_could_not_be_opened_encrypted_pdfs_cannot_be_signed_here',
  'the_template_could_not_be_filled_from_this_booking', 'the_document_could_not_be_sent', 'page_value_1_could_not_be_shown', 'the_pages_could_not_be_shown',
  'agreement_host_last', 'cancel', 'add_a_copy_that_was_already_signed', 'uploading', 'the_signed_copy_could_not_be_added', 'add_a_signed_copy', 'loading_document_review',
] as const
export const SIGN_LABELS = [
  'document_open_failed', 'review_sign_agreement', 'signature_adopted', 'one_signature_required', 'next_signature', 'close', 'loading_document_review', 'sign_here', 'date', 'dismiss_error',
  'signature_placed_finish', 'read_pages_then_sign', 'cancel', 'finish_signing', 'sign_agreement', 'prepared_for_booking', 'review_pdf', 'full_legal_name', 'type_full_name',
  'adopted_electronic_signature', 'your_name', 'electronic_signature_consent', 'adopt_sign', 'signer', 'agreement_open_failed', 'agreement_show_failed',
  'document_close_failed', 'signature_save_failed', 'lease_signature_delivery_failed', 'lease_initials', 'lease_type_initials', 'lease_name_field', 'email', 'back',
] as const

/** A label's own `{name}` slots stay in it for the screen to fill: the values are the slots themselves. */
const SLOTS = { name: '{name}', agreement: '{agreement}', status: '{status}', value_1: '{value_1}', value_2: '{value_2}' }

/** A signing screen signs as the signer it was drawn for, whoever's link the same browser opens next. */
const agreementEndpoints = (conversation: string, signer?: string | null) => {
  const base = `/api/messages/${encodeURIComponent(conversation)}/agreement`
  return { generate: `${base}/generate`, send: `${base}/send`, sign: `${base}/sign${signer ? `?signer=${encodeURIComponent(signer)}` : ''}`, store: `${base}/store` }
}

/**
 * The screen a signer reads and signs the document on; the business and the booking's own account open the same one. It is named by the
 * document sent, and with none sent it is the booking's agreement, never another kind's document name. A build without the lease fields draws
 * the signature and date places it knows and collects initials in its name control, which the server labels for both.
 */
export function agreementSignScreen(locale: string, input: { agreement: BookingAgreement | null | undefined; current: boolean; conversation: string; back: string; view?: boolean; onSignedTo?: string }): AgreementScreen {
  const { agreement, conversation, back } = input
  const screen = { mode: 'sign' as const, intent: 'send' as const, title: agreement?.label ?? platformText(locale, 'cms.agreement'), locale, back_to: back, ...(input.onSignedTo && { on_signed_to: input.onSignedTo }), ...uploadLimit(locale, MAX_AGREEMENT_BYTES), endpoints: agreementEndpoints(conversation, agreement?.viewer_signer_key) }
  if (!agreement || (!input.view && !agreement.can_sign)) return { ...screen, labels: { agreement_nothing_to_sign: platformText(locale, 'cms.agreement_nothing_to_sign') } }
  const viewer = agreement.signers.find(signer => signer.key === agreement.viewer_signer_key)
  const labels = Object.fromEntries(SIGN_LABELS.map(key => [key, platformText(locale, `cms.${key}`, SLOTS)]))
  if (!input.current && agreement.can_sign && agreement.fields.some(field => field.kind === 'initial' && field.signer_key === agreement.viewer_signer_key)) {
    labels.full_legal_name = platformText(locale, 'cms.lease_legacy_initials')
  }
  const drawn = input.current ? agreement : { ...agreement, fields: agreement.fields.filter(field => field.kind === 'signature' || field.kind === 'date') }
  return { ...screen, labels, sign: { agreement: drawn, default_name: viewer?.name ?? '', status_line: agreementProgress(agreement, locale), ...(agreement.signed_url && { download: agreementDownload(agreement, locale) }) } }
}

/** A booking's agreement screens as a pane: the document being prepared for signing, or the one a signer reviews. */
export function bookingAgreementPane(event: H3Event, slug: string, bookingId: string, mode: string, intent?: unknown): MemberPane<AgreementScreen> {
  if (mode !== 'prepare' && mode !== 'sign') throw new HTTPError({ statusCode: 404, message: 'Agreement screen not found' })
  return bookingPane(event, slug, bookingId, ({ read, rows }) =>
    agreementDocument(event, slug, bookingId, mode, intent, read, rows[0]?.results[0] as { rent_settings_json: string | null } | undefined),
  mode === 'sign' ? [{ query: `SELECT rent_settings_json FROM bookings WHERE organization_id = ${BATCH_VIEWER.organization} AND id = ?`, params: [bookingId] }] : [])
}

function agreementDocument(event: H3Event, slug: string, bookingId: string, mode: 'prepare' | 'sign', intent: unknown, read: BookingDraw['read'], rent?: { rent_settings_json: string | null }): AgreementScreen {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const record = read.booking
  const { back, bookingChild } = bookingScreenAddresses(event, slug, bookingId)
  const conversation = 'conversation_id' in record && typeof record.conversation_id === 'string' ? record.conversation_id : null
  if (!conversation || !('agreement' in record) || record.agreement === undefined) throw new HTTPError({ statusCode: 404, message: t('this_booking_has_no_agreement_you_can_manage') })
  const night = record.unit === 'nights' && 'check_in_date' in record ? record : null
  const home = 'home' in read ? read.home : null
  const timed = record.unit === 'slot' && record.type === 'booking' ? record : null
  const kind = night ? 'stay' : timed?.product_kind
  if (!kind) throw new HTTPError({ statusCode: 404, message: 'This booking has no agreement' })
  const endpoints = agreementEndpoints(conversation)
  const labelsFor = (keys: readonly string[]) => Object.fromEntries(keys.map(key => [key, t(key, SLOTS)]))
  const agreement = record.agreement
  const lease = night && isLongLease(night.check_in_date, night.check_out_date)
  if (mode === 'sign') {
    const own = agreement?.signers.find(signer => signer.key === agreement.viewer_signer_key)
    const settings = rentSettings(rent?.rent_settings_json ?? null)
    const isFinalSigner = agreement?.can_manage && agreement.can_sign && own?.role === 'host'
      && agreement.signers.every(signer => signer.key === own.key || signer.signed_at !== null)
    const onSignedTo = lease && isFinalSigner && night.monthly_rate_minor && (settings.rent_due_day || settings.rent_schedule)
      && !settings.autopay && !settings.rent_schedule?.stopped_on ? bookingChild('payment') : undefined
    return agreementSignScreen(locale, { agreement, current: hasCurrentScreens(event), conversation, back: lease ? bookingChild('agreement') : back, view: hasCurrentScreens(event), onSignedTo })
  }
  const label = agreement?.label ?? agreementLabel(kind, Boolean(lease), locale)
  const signers = 'agreement_signers' in record ? record.agreement_signers : undefined
  if (!signers) throw new HTTPError({ statusCode: 403, message: t('this_booking_has_no_agreement_you_can_manage') })
  const day = (date: string) => formatCalendarDate(date, locale)
  const term = night
    ? [{ label: t(lease ? 'start_date' : 'check_in'), value: day(night.check_in_date), detail: !lease && home?.check_in_time ? formatTime(home.check_in_time, locale) : null },
      { label: t(lease ? 'end_date' : 'checkout'), value: day(night.check_out_date), detail: !lease && home?.check_out_time ? formatTime(home.check_out_time, locale) : null }]
    : timed ? [{ label: t('date'), value: day(timed.booking_date), detail: null }, ...timed.booking_time ? [{ label: t('time'), value: formatTime(timed.booking_time, locale), detail: null }] : []] : []
  const deposit = 'deposit' in record ? record.deposit ?? null : null
  if (deposit && !isCurrencyCode(deposit.currency)) throw new Error(t('unsupported_deposit_currency_value_1', { value_1: deposit.currency }))
  return { mode, intent: intent === 'store' ? 'store' : 'send', title: label, locale, back_to: back, labels: labelsFor(lease ? [...PREPARE_LABELS, ...LEASE_REQUEST_LABELS] : PREPARE_LABELS), ...uploadLimit(locale, MAX_AGREEMENT_BYTES), endpoints, prepare: {
    signers, template: 'agreement_template' in record && record.agreement_template === true, term,
    deposit: deposit && isCurrencyCode(deposit.currency)
      ? { label: depositLabel(kind, locale), line: depositStatusLine(deposit, minor => formatMinorAmount(minor, deposit.currency as never, locale), locale), to: bookingChild('deposit') } : null,
    field_sizes: { signature: { width: 0.36, height: 0.05 }, date: { width: 0.18, height: 0.05 },
      ...lease && { name: { width: 0.3, height: 0.04 }, email: { width: 0.36, height: 0.04 }, initial: { width: 0.15, height: 0.05 } } },
    ...(lease && { request: leaseRequestDocument(locale, signers.find(signer => signer.role === 'host')!.name, bookingChild('agreement')) }),
  } }
}

/** An invited signer reads through the conversation's guest seat, including a Better Auth guest session. */
export function prepareConversationAgreement(event: H3Event, user: string | BatchQuery, conversation: string) {
  const lookup = (column: string) => ({ sql: `(SELECT ${column} FROM conversations WHERE id = ? AND kind = 'booking')`, params: [conversation] })
  const queries = [
    conversationAccessQuery(user, conversation),
    cancelledLeaseInvitationQuery(user, conversation),
    ...agreementQueries({ booking: lookup('booking_id'), organization: lookup('organization_id') }, true),
  ]
  const locale = applicationLocale(event)
  const env = cloudflareEnv(event)
  return { queries, async read(reader: { id: string; email: string; emailVerified: boolean }, rows: D1Result[]) {
    const back = guestConversationPath('account', conversation)
    if (!rows[0]?.results.length && rows[1]?.results.length) {
      const ended = cancelledLease(locale)
      return { ...agreementSignScreen(locale, { agreement: null, current: true, conversation, back }), title: ended.title,
        labels: { agreement_nothing_to_sign: ended.message, agreement_nothing_to_sign_detail: ended.detail } }
    }
    const access = conversationAccessFromRow(rows[0]?.results[0] as Parameters<typeof conversationAccessFromRow>[0], reader.id)
    if (access.role !== 'guest') conversationAccessDenied()
    const agreement = await presentBookingAgreement(env, agreementFromResults(rows.slice(2), locale),
      { userId: reader.id, verifiedEmail: reader.emailVerified ? reader.email : null, canManage: false, guest: true }, locale)
    return agreementSignScreen(locale, { agreement, current: hasCurrentScreens(event), conversation, back, view: true })
  } }
}
