import { platformText } from './platform-locales'
import type { ProductKind } from './product-details'
import { isRecord } from '../server/utils/type-guards'
import { dateTimeFormat } from '../utils/timezone'
import { calendarDayOffset } from './calendar-date'
import { LONG_TERM_STAY_NIGHTS } from './stay-cancellation'

/**
 * A booking's agreement, as the server decides it and every client renders it.
 *
 * The record of it is the booking conversation's own messages: a document the
 * business stored or sent for signing is a message with the PDF placed on it,
 * each signature is a message, and a cancelled request is a message. Nothing
 * else holds agreement state.
 */
export const AGREEMENT_EVENTS = ['agreement.stored', 'agreement.sent', 'agreement.signed', 'agreement.cancelled'] as const
export type AgreementEvent = typeof AGREEMENT_EVENTS[number]

/** What each kind of booking calls the document its guests sign. */
const AGREEMENT_LABELS: Partial<Record<ProductKind, string>> = {
  stay: 'cms_metadata.messages.rental_agreement',
  service: 'cms_metadata.messages.engagement_letter',
  experience: 'cms_metadata.messages.waiver',
  table: 'cms_metadata.messages.event_contract',
}

/** Whether guests sign for this kind of product: only booked kinds have an agreement. */
export function hasAgreement(kind: ProductKind): boolean {
  return Boolean(AGREEMENT_LABELS[kind])
}

export function agreementLabel(kind: ProductKind, isLongTerm = false, locale: string = 'en'): string {
  if (kind === 'stay' && isLongTerm) return platformText(locale, 'cms_metadata.messages.lease')
  const label = AGREEMENT_LABELS[kind]
  if (!label) throw new Error(`A ${kind} is not booked, so it has no agreement`)
  return platformText(locale, label)
}

export const AGREEMENT_FIELD_KINDS = ['signature', 'date', 'name', 'email', 'initial'] as const
export type AgreementFieldKind = typeof AGREEMENT_FIELD_KINDS[number]

export function isLongLease(start: string, end: string): boolean {
  return calendarDayOffset(start, end) >= LONG_TERM_STAY_NIGHTS
}

/** A field is measured in fractions from the top-left corner of a 1-based page. */
export interface AgreementField {
  signer_key: string
  kind: AgreementFieldKind
  page: number
  x: number
  y: number
  width: number
  height: number
}

export interface AgreementSigner {
  key: string
  name: string
  role: 'guest' | 'host'
  signed_at: string | null
  /** The name they typed as their signature, as the signed document draws it. */
  signed_name: string | null
  email?: string
  initials?: string
}

/** The PDF and its review overlay use the same value for each kind of field. */
export function agreementFieldValue(kind: AgreementFieldKind, signer: {
  name: string; email?: string; signature?: string | null; initials?: string; date?: string
}): string | undefined {
  switch (kind) {
    case 'name': return signer.name
    case 'email': return signer.email
    case 'signature': return signer.signature ?? undefined
    case 'initial': return signer.initials
    case 'date': return signer.date
  }
}

export interface BookingAgreement {
  /** The business's word for it: Rental agreement, Engagement letter, Waiver, Event contract. */
  label: string
  /** The document as it stands now; a signer sends it back so they sign the one they read. */
  document_id: string
  /** The clock its signed and completed days are read in: the booking's, or the one its signed copy was printed in. */
  timezone: string
  /** The listing's agreement every booking signs, or a document for this booking alone. */
  source: 'listing' | 'booking'
  file_name: string
  /** The document as it was stored or sent. */
  url: string
  /** The document with every signature in place and its signature record, once all parties signed. */
  signed_url: string | null
  /** stored: a signed copy the business kept. signing: waiting on someone. signed: all parties signed here. */
  status: 'stored' | 'signing' | 'signed'
  completed_at: string | null
  signers: AgreementSigner[]
  fields: AgreementField[]
  /** The viewer's own place among the signers, when they have one. */
  viewer_signer_key: string | null
  /** The viewer may sign now: they have not, and every guest has before the host. */
  can_sign: boolean
  /** The viewer may store, send, replace or cancel the booking's document. */
  can_manage: boolean
  /** For the business: an email about this request or its signatures did not go out. */
  unsent_email?: boolean
  /** Each signer is emailed when it is their turn. */
  emails_turns?: true
}

const FIELD_KINDS = new Set<string>(AGREEMENT_FIELD_KINDS)

export function isAgreementField(value: unknown): value is AgreementField {
  if (!isRecord(value) || typeof value.signer_key !== 'string' || !FIELD_KINDS.has(value.kind as string)) return false
  const { page, x, y, width, height } = value
  return Number.isSafeInteger(page) && (page as number) >= 1
    && [x, y, width, height].every(part => typeof part === 'number' && Number.isFinite(part) && part >= 0 && part <= 1)
    && (x as number) + (width as number) <= 1 && (y as number) + (height as number) <= 1
    && (width as number) > 0 && (height as number) > 0
}

export function isBookingAgreement(value: unknown): value is BookingAgreement {
  return isRecord(value) && typeof value.label === 'string' && typeof value.document_id === 'string' && typeof value.timezone === 'string' && (value.source === 'listing' || value.source === 'booking')
    && typeof value.file_name === 'string' && typeof value.url === 'string' && (value.signed_url === null || typeof value.signed_url === 'string')
    && (value.status === 'stored' || value.status === 'signing' || value.status === 'signed')
    && Array.isArray(value.signers) && value.signers.every(signer => isRecord(signer) && typeof signer.key === 'string' && typeof signer.name === 'string'
      && (signer.role === 'guest' || signer.role === 'host') && (signer.signed_at === null || typeof signer.signed_at === 'string')
      && (signer.signed_name === null || typeof signer.signed_name === 'string')
      && (signer.email === undefined || typeof signer.email === 'string') && (signer.initials === undefined || typeof signer.initials === 'string'))
    && Array.isArray(value.fields) && value.fields.every(isAgreementField)
    && typeof value.can_sign === 'boolean' && typeof value.can_manage === 'boolean'
}

/** One line on where the agreement stands, as every surface states it. */
export function agreementStatusLine(agreement: BookingAgreement, locale = 'en'): string {
  const day = (at: string) => dateTimeFormat(locale, { calendar: 'gregory', month: 'short', day: 'numeric', year: 'numeric', timeZone: agreement.timezone }).format(new Date(at))
  if (agreement.status === 'stored') return platformText(locale, 'cms.agreement_copy_added', { date: day(agreement.completed_at!) })
  if (agreement.status === 'signed') return platformText(locale, 'cms.agreement_all_signed', { date: day(agreement.completed_at!) })
  return platformText(locale, 'cms.agreement_waiting_on', { names: signerNames(agreement, agreementTurn(agreement.signers), locale) })
}

/** Whose turn it is: the guests, then any co-owners, then the business's own signer, who is the last. */
function agreementTurn(signers: AgreementSigner[]): AgreementSigner[] {
  const unsigned = signers.filter(signer => !signer.signed_at)
  const guests = unsigned.filter(signer => signer.role === 'guest')
  const coOwners = unsigned.filter(signer => signer !== signers.at(-1))
  return guests.length ? guests : coOwners.length ? coOwners : unsigned
}

function signerNames(agreement: BookingAgreement, signers: AgreementSigner[], locale: string) {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(signers.map(signer =>
    signer.key === agreement.viewer_signer_key ? platformText(locale, 'cms.value_1_you', { value_1: signer.name }) : signer.name))
}

/** Where signing stands for someone reading the document: who has signed, whose turn it is, and that they hear when it is theirs. */
export function agreementProgress(agreement: BookingAgreement, locale = 'en'): string {
  if (agreement.status !== 'signing') return agreementStatusLine(agreement, locale)
  const signed = agreement.signers.filter(signer => signer.signed_at)
  const viewer = agreement.signers.find(signer => signer.key === agreement.viewer_signer_key)
  return [
    signed.length ? platformText(locale, 'cms.agreement_signed_by', { names: signerNames(agreement, signed, locale) }) : platformText(locale, 'cms.agreement_none_signed'),
    agreementStatusLine(agreement, locale),
    ...agreement.emails_turns && viewer && !viewer.signed_at && !agreement.can_sign ? [platformText(locale, 'cms.agreement_turn_email')] : [],
  ].join('\n')
}
