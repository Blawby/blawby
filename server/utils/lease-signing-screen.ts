import { agreementLabel, agreementStatusLine, isLongLease, type BookingAgreement } from '~/shared/agreements'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { formatCalendarRange, formatTimestamp } from '~/utils/timezone'
import { LEASE_NOTE_LIMIT, type AgreementScreen } from '~/shared/booking-agreement-screen'
import { platformText } from '~/shared/platform-locales'
import { MEDIA_ROUTE_PREFIX } from '~/server/utils/private-media'

export const LEASE_REQUEST_LABELS = [
  'lease_field_instructions', 'lease_name_field', 'lease_initials', 'lease_add_coowner', 'lease_tenant', 'lease_landlord',
  'lease_email_preview', 'lease_personal_note', 'lease_email_signed_copy', 'lease_agree_to_terms', 'lease_send_request',
  'lease_sending', 'lease_electronic_signing', 'lease_signing_order', 'lease_email_recipients', 'lease_invitation_delivery_failed',
] as const

export function leaseRequestDocument(locale: string, name: string, afterSend: string): NonNullable<NonNullable<AgreementScreen['prepare']>['request']> {
  const t = (key: string) => platformText(locale, `cms.${key}`, { name })
  return {
    after_send_to: afterSend, personal_note: t('lease_default_note'), email_signed_copy: true, preview_subject: t('lease_email_subject'),
    preview_intro: t('lease_email_intro'), preview_action: t('lease_email_action'), terms: t('lease_request_terms'),
    max_note_length: LEASE_NOTE_LIMIT,
  }
}

/** What someone invited to sign a lease reads at its addresses once the request was canceled. */
export function cancelledLease(locale: string) {
  return { title: agreementLabel('stay', true, locale), message: platformText(locale, 'cms.lease_request_canceled'), detail: platformText(locale, 'cms.lease_request_canceled_detail') }
}

/** Saving the document as it stands. A booking's document is a private link to the media route, which saves it when asked; the listing's own agreement is a public file. */
export function agreementDownload(agreement: BookingAgreement, locale: string, draft = false) {
  const url = new URL(agreement.signed_url ?? agreement.url)
  if (url.pathname.startsWith(MEDIA_ROUTE_PREFIX)) url.searchParams.set('download', '1')
  return { label: platformText(locale, `cms.${agreement.signed_url ? 'download_signed_pdf' : draft ? 'lease_download_draft' : 'download'}`), url: url.href }
}

/** The existing agreement leaf carries the lease term, signers and document actions. */
export function bookingAgreementStatus(locale: string, agreement: BookingAgreement, conversation: string, back: string, bookingChild: (leaf: string, options?: Record<string, string>) => string, term?: { start: string; end: string }): CatalogScreenDocument {
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const lease = Boolean(term && isLongLease(term.start, term.end))
  const inProgress = lease && agreement.status === 'signing' && agreement.source === 'booking'
  const agreementPath = `/api/messages/${encodeURIComponent(conversation)}/agreement`
  const download = agreementDownload(agreement, locale, inProgress)
  const rows: CatalogRow[] = [{ id: 'file', group: 'file', label: lease ? t('view_lease') : agreement.file_name, icon: 'i-lucide-file-text', external_url: agreement.signed_url ?? agreement.url,
    summary: lease ? agreement.file_name : agreement.source === 'listing' ? t('agreement_from_listing') : agreement.status === 'stored' ? t('agreement_signed_copy') : t('agreement_for_booking') }]
  for (const signer of agreement.signers) {
    const progress = signer.signed_at ? t('agreement_signed_at', { at: formatTimestamp(signer.signed_at, locale, agreement.timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }) : t('agreement_not_signed')
    rows.push({ id: signer.key, group: 'signers', label: signer.key === agreement.viewer_signer_key ? t('value_1_you', { value_1: signer.name }) : signer.name, avatar: true,
      ...(lease ? { summary: t(signer.role === 'guest' ? 'lease_tenant' : 'lease_landlord'), note: { label: progress, status: signer.signed_at ? 'success' : 'neutral' } }
        : { summary: progress, ...(signer.signed_at ? { status: 'success' as const } : {}) }) })
  }
  if (agreement.can_sign) rows.push({ id: 'sign', group: 'actions', label: t('sign'), icon: 'i-lucide-pen-line', to: bookingChild('agreement/sign') })
  if (lease && agreement.can_manage && agreement.unsent_email) {
    const label = t('resend')
    rows.push({ id: 'resend', group: 'actions', label, icon: 'i-lucide-mail', action: { kind: 'request', label,
      return_to: bookingChild('agreement'), requests: [{ path: `${agreementPath}/send`, method: 'POST', body: { document_id: agreement.document_id } }] } })
  }
  if (agreement.can_manage && agreement.status !== 'signed') {
    if (!inProgress && (!lease || agreement.source === 'listing')) rows.push({ id: 'replace', group: 'actions', label: agreement.source === 'listing' ? t('send_a_document_for_this_booking') : t('replace_document'), icon: 'i-lucide-send', to: bookingChild('agreement/prepare') },
      { id: 'store', group: 'actions', label: t('add_a_signed_copy'), icon: 'i-lucide-upload', to: bookingChild('agreement/prepare', { intent: 'store' }) })
    if (agreement.source === 'booking') {
      const label = agreement.status === 'stored' ? t('remove_signed_copy') : t(lease ? 'lease_cancel_signing' : 'cancel_signing_request')
      rows.push({ id: 'cancel', group: 'actions', label, icon: 'i-lucide-circle-x',
        action: { kind: 'request', label, return_to: back, requests: [{ path: `${agreementPath}/cancel`, method: 'POST', body: { document_id: agreement.document_id } }], confirm: { title: label, detail: t('this_cannot_be_undone'), confirm_label: label, cancel_label: t('cancel') } } })
    }
  }
  rows.push({ id: 'download', group: 'actions', label: download.label, icon: 'i-lucide-download', external_url: download.url })
  if (lease && term) rows.unshift({ id: 'term', group: 'file', label: formatCalendarRange(term.start, term.end, locale) })
  return { title: agreement.label, lead: inProgress ? t('lease_signing_in_progress') : agreementStatusLine(agreement, locale), presentation: dashboardPresentation, fields: [], rows, back_to: back,
    groups: [{ id: 'file', label: '' }, { id: 'signers', label: t(lease ? 'lease_who_signed' : 'signers') }, { id: 'actions', label: '' }] }
}
