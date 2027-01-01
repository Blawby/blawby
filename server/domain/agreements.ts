import { HTTPError } from 'nitro'
import type { PDFDocument, PDFFont } from 'pdf-lib'
import { z } from 'zod'
import { executeBatch, queryFirst, tableColumnsSql, type BatchQuery, type DbClient } from '~/server/db'
import * as schema from '~/server/db/schema'
import { findMessageByDedupeKey, messageDeliveryQuery, messageQueries, participantGuard, resolveConversationAccess, type ConversationRow, type MessageRow } from '~/server/domain/conversations'
import { leaseInviteRequestSql, planConversationGuestInvite } from '~/server/domain/conversation-participants'
import { publishConversationEvent, publishDashboardInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { organizationLogo } from '~/server/notifications/hero'
import type { CloudflareEnv } from '~/server/utils/auth'
import { canUpdateBooking, memberAccessPrincipal, resolveMembership } from '~/server/utils/member-access'
import { readR2Object, type R2Visibility } from '~/server/utils/cloudflare-r2'
import { depositQuery, presentDeposit } from '~/server/domain/deposits'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { getEmailDeliveryMode } from '~/server/utils/email-delivery'
import { buildMediaPlacementInsertQuery } from '~/server/utils/media-asset-manager'
import { sniffMediaMimeType } from '~/server/utils/media-mime'
import { sanitizeFilename, uploadResolvedMediaToAssetStore } from '~/server/utils/media-upload'
import { mediaLinks } from '~/server/utils/private-media'
import { AGREEMENT_EVENTS, agreementFieldValue, agreementLabel, isAgreementField, isLongLease, type AgreementField, type AgreementSigner, type BookingAgreement } from '~/shared/agreements'
import { PLATFORM_MESSAGE_AUTHOR_KIND, guestConversationPath } from '~/shared/messages-contract'
import { platformText } from '~/shared/platform-locales'
import { isEmailAddress } from '~/shared/email-address'
import { isProtectedPdf } from '~/shared/pdf'
import { LEASE_NOTE_LIMIT } from '~/shared/booking-agreement-screen'
import { supersededDeliverySql } from './guest-threads/deliveries'
import { agreementEmail, invitationUrl, notifyLeaseSigned, renewedInvitation } from './lease-signing'
import type { ProductKind } from '~/shared/product-details'
import { dateTimeFormat, formatCalendarDate, formatTimestamp, localDateAt } from '~/utils/timezone'

/** The largest PDF a business may store or send: the same ceiling as a photo. */
export const MAX_AGREEMENT_BYTES = 20 * 1024 * 1024
/** Room kept for what one signer may still type: 132 of the largest letters, embedded from any of the signature fonts, take well under this. */
const SIGNER_STAMP_BYTES = 256 * 1024

const signerSchema = z.object({ key: z.string().regex(/^(user:.+|email:[^\s@]+@[^\s@]+\.[^\s@]+)$/), name: z.string().trim().min(1).max(120), role: z.enum(['guest', 'host']), email: z.string().optional(), invite_id: z.string().optional() })
const leaseRequestSchema = z.object({
  personal_note: z.string().trim().min(1).max(LEASE_NOTE_LIMIT),
  email_signed_copy: z.boolean(),
  locale: z.string(),
  accepted_terms: z.literal(true).optional(),
})
const sentSchema = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), signers: z.array(signerSchema).min(1), fields: z.array(z.custom<AgreementField>(isAgreementField)), lease_request: leaseRequestSchema.optional() })
const signedSchema = z.object({
  request_id: z.string().nullable(), signer_key: z.string(), typed_name: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
  initials: z.string().optional(), ip: z.string().nullable(), user_agent: z.string().nullable(),
  /** The clock the signed copy's days are printed in; one drawn before it was recorded printed UTC days. */
  timezone: z.string().optional(),
})
const cancelledSchema = z.object({ request_id: z.string() })

/** The booking an agreement belongs to, as its reader already holds it. */
export interface AgreementBooking {
  conversationId: string
  organizationId: string
  bookingId: string
  productId: string
  productKind: ProductKind
  status: string
  startsAt: string
  endsAt: string
  lease: boolean
  locale: string
  organizationSlug: string
  productName: string
  timezone: string
  /** The account that booked; it signs under the booking's guest name. */
  bookingUserId: string | null
  guestName: string | null
  /** The business the host signs for. */
  organizationName: string
}

export interface AgreementViewer {
  userId: string
  /** A verified email matches a signer the business invited by email. */
  verifiedEmail: string | null
  canManage: boolean
  /** A guest on the booking, who reads its documents; a member who only works the booking does not. */
  guest: boolean
}

type StoredDocument = { kind: string; provider: string; file_name: string | null; r2_key: string | null; public_url: string | null }
type AgreementRecord = MessageRow & Partial<StoredDocument> & { asset_id: string | null; unsent_email: number }
type ListingDocument = StoredDocument & { asset_id: string }

/** A booking's documents are private to its conversation; the listing's own agreement is public, as guests read it before booking. */
const MESSAGE_DOCUMENT = { owner_type: 'message', slot: 'agreement' } as const
const LISTING_DOCUMENT = { owner_type: 'product', slot: 'agreement' } as const

/**
 * The booking an agreement read is for: its ID, and its organization as a SQL
 * value. A caller that batches the booking's own read passes the organization
 * its batch already resolved (`BATCH_VIEWER.organization`), so the agreement
 * rides in that same round trip.
 */
export interface AgreementTarget {
  booking: { sql: string; params: unknown[] }
  organization: { sql: string; params: unknown[] }
}

const BOOKING_CONVERSATION = (target: AgreementTarget) => ({
  sql: `(SELECT id FROM conversations WHERE booking_id = ${target.booking.sql} AND organization_id = ${target.organization.sql} AND kind = 'booking')`,
  params: [...target.booking.params, ...target.organization.params],
})

function recordsQuery(target: AgreementTarget): BatchQuery {
  const conversation = BOOKING_CONVERSATION(target)
  return {
    query: `SELECT ${tableColumnsSql(schema.messages, 'm')}, ma.id AS asset_id, ma.kind, ma.provider, ma.file_name, ma.r2_key, ma.public_url,
        EXISTS (SELECT 1 FROM guest_thread_deliveries d WHERE d.message_id = m.id AND d.channel = 'email'
          AND d.status NOT IN ('accepted', 'sent', 'delivered', 'read') AND NOT ${supersededDeliverySql('d')}) AS unsent_email
      FROM messages m
      LEFT JOIN media_placements mp ON mp.owner_type = 'message' AND mp.owner_id = m.id AND mp.slot = 'agreement' AND mp.status = 'active'
      LEFT JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
      WHERE m.conversation_id = ${conversation.sql} AND m.event_name IN (${AGREEMENT_EVENTS.map(() => '?').join(', ')})
      ORDER BY m.sequence`,
    params: [...conversation.params, ...AGREEMENT_EVENTS],
  }
}

function listingQuery(target: AgreementTarget): BatchQuery {
  return {
    query: `SELECT ma.id AS asset_id, ma.kind, ma.provider, ma.file_name, ma.r2_key, ma.public_url
      FROM bookings b JOIN media_placements mp ON mp.organization_id = b.organization_id AND mp.owner_type = 'product' AND mp.owner_id = b.product_id AND mp.slot = 'agreement' AND mp.status = 'active'
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
      WHERE b.id = ${target.booking.sql} AND b.organization_id = ${target.organization.sql}`,
    params: [...target.booking.params, ...target.organization.params],
  }
}

function bookingQuery(target: AgreementTarget): BatchQuery {
  return {
    query: `SELECT c.id AS conversation_id, b.id AS booking_id, b.organization_id, b.product_id, p.kind, b.status, b.starts_at, b.ends_at, b.timezone, b.user_id, json_extract(c.payload_json, '$.guest.name') AS guest_name,
        o.name AS organization_name, o.slug AS organization_slug, p.name AS product_name,
        json_extract(c.payload_json, '$.guest.locale') AS guest_locale,
        EXISTS (SELECT 1 FROM media_placements tp JOIN media_assets ta ON ta.id = tp.asset_id AND ta.organization_id = tp.organization_id AND ta.status = 'active'
                 WHERE tp.organization_id = b.organization_id AND tp.owner_type = 'product' AND tp.owner_id = b.product_id AND tp.slot = 'agreement_template' AND tp.status = 'active') AS has_template
      FROM bookings b JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
      JOIN organization o ON o.id = b.organization_id
      JOIN conversations c ON c.booking_id = b.id AND c.organization_id = b.organization_id AND c.kind = 'booking'
     WHERE b.id = ${target.booking.sql} AND b.organization_id = ${target.organization.sql}`,
    params: [...target.booking.params, ...target.organization.params],
  }
}

function signersQuery(target: AgreementTarget): BatchQuery {
  const conversation = BOOKING_CONVERSATION(target)
  return {
    query: `SELECT p.user_id, u.name, u.isAnonymous AS anonymous, lower(u.email) AS email, u.emailVerified AS email_verified,
        json_extract(c.payload_json, '$.guest.name') AS booked_name, json_extract(c.payload_json, '$.guest.email') AS booked_email,
        (SELECT json_group_array(opened.id) FROM (SELECT i.id FROM conversation_guest_invites i
          WHERE i.conversation_id = p.conversation_id AND i.accepted_user_id = p.user_id AND i.accepted_at IS NOT NULL ORDER BY i.accepted_at DESC) opened) AS invites
      FROM conversation_participants p JOIN user u ON u.id = p.user_id JOIN conversations c ON c.id = p.conversation_id
     WHERE p.conversation_id = ${conversation.sql} AND p.role = 'guest' ORDER BY p.created_at`,
    params: conversation.params,
  }
}

/**
 * Everything an agreement reads, as statements for one batch: the booking, its
 * conversation's agreement messages with their documents, the listing's
 * agreement and, for the business, the guests it may ask to sign. A reader of
 * the booking appends these to its own batch.
 */
export function agreementQueries(target: AgreementTarget, withSigners = false): BatchQuery[] {
  // The booking's deposit is one of its agreed terms, so it rides in the same read.
  return [bookingQuery(target), recordsQuery(target), listingQuery(target), depositQuery(target), ...(withSigners ? [signersQuery(target)] : [])]
}

type SignerRow = { invites: string; email_verified: number; user_id: string; name: string | null; anonymous: number; email: string | null; booked_name: string | null; booked_email: string | null }

/** The batch results of `agreementQueries`, in their order. */
export function agreementFromResults(results: { results: unknown[] }[], locale = 'en') {
  const [bookingRows, records, listing, deposit, signers] = results
  const row = bookingRows?.results[0] as { conversation_id: string; booking_id: string; organization_id: string; product_id: string; kind: ProductKind; status: string; starts_at: string; ends_at: string; timezone: string; user_id: string | null; guest_name: string | null; organization_name: string; organization_slug: string; product_name: string; guest_locale: string | null; has_template: number } | undefined
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found', data: { code: 'BOOKING_NOT_FOUND', field: 'booking_id' } })
  const calendarDay = (at: string) => at.length === 10 ? at : localDateAt(new Date(at), row.timezone)
  const booking: AgreementBooking = {
    conversationId: row.conversation_id, organizationId: row.organization_id, bookingId: row.booking_id,
    productId: row.product_id, productKind: row.kind, status: row.status, startsAt: row.starts_at, endsAt: row.ends_at, lease: row.kind === 'stay' && isLongLease(calendarDay(row.starts_at), calendarDay(row.ends_at)),
    locale: row.guest_locale ?? locale, organizationSlug: row.organization_slug, productName: row.product_name, timezone: row.timezone, bookingUserId: row.user_id, guestName: row.guest_name?.trim() || null, organizationName: row.organization_name,
  }
  return {
    booking,
    records: records!.results as AgreementRecord[],
    listing: (listing!.results[0] as ListingDocument | undefined) ?? null,
    signerRows: signers ? signers.results as SignerRow[] : null,
    deposit: presentDeposit(deposit!.results[0], locale),
    hasTemplate: row.has_template === 1,
  }
}

function conversationTarget(conversation: Pick<ConversationRow, 'organization_id' | 'booking_id' | 'kind'>): AgreementTarget {
  if (conversation.kind !== 'booking' || !conversation.booking_id) throw new HTTPError({ statusCode: 404, message: 'This conversation has no booking', data: { code: 'BOOKING_NOT_FOUND', field: 'conversation_id' } })
  return { booking: { sql: '?', params: [conversation.booking_id] }, organization: { sql: '?', params: [conversation.organization_id] } }
}

/** One D1 round trip for the agreement and its booking, for a write or a document read. */
async function readAgreement(db: DbClient, conversation: Pick<ConversationRow, 'organization_id' | 'booking_id' | 'kind'>, withSigners = false, locale = 'en') {
  return agreementFromResults(await executeBatch(db, agreementQueries(conversationTarget(conversation), withSigners), { operation: 'Read booking agreement' }), locale)
}

function payload(record: Pick<MessageRow, 'payload_json'>): unknown {
  return JSON.parse(record.payload_json)
}

function viewerSigns(signer: { key: string; role: 'guest' | 'host'; invite_id?: string }, viewer: AgreementViewer, signers?: SignerRow[] | null, bookerUserId?: string | null): boolean {
  const guestSeat = signer.role === 'guest' || signer.invite_id !== undefined
  if (guestSeat ? !viewer.guest : !viewer.canManage) return false
  if (signer.invite_id && signers?.some(row => row.user_id === viewer.userId && (JSON.parse(row.invites) as string[]).includes(signer.invite_id!))) return true
  if (signer.key === `user:${viewer.userId}`) return true
  if (viewer.verifiedEmail !== null && signer.key === `email:${viewer.verifiedEmail.toLowerCase()}`) return true
  if (signer.key.startsWith('email:') && viewer.userId === bookerUserId && signers?.some(row => row.user_id === viewer.userId && row.booked_email && signer.key === `email:${row.booked_email.trim().toLowerCase()}`)) return true
  return false
}

/** Who signs before this signer: nobody before a guest, the guests before a co-owner, and everyone before the business's own signer. */
function signsAfter<T extends z.infer<typeof signerSchema>>(signers: T[], own: T): T[] {
  return own.role === 'guest' ? [] : signers.filter(signer => signer.key !== own.key && (signer.role === 'guest' || own.invite_id === undefined))
}

/** How a signer is named to this viewer: another signer's email address is the business's to see. */
function signerKeyFor(signer: { key: string }, index: number, viewer: AgreementViewer): string {
  return !viewer.canManage && signer.key.startsWith('email:') ? `signer:${index}` : signer.key
}

/**
 * The signer this viewer is. People who share a browser share its guest session, so one seat may hold several invitations: the viewer is the
 * signer their screen named, or the one whose link was opened last.
 */
function viewerSigner(state: AgreementState, booking: AgreementBooking, viewer: AgreementViewer, signerRows?: SignerRow[] | null, named?: string) {
  const held = state.signers.filter(signer => viewerSigns(signer, viewer, signerRows, booking.bookingUserId))
  if (named !== undefined) return held.find(signer => signerKeyFor(signer, state.signers.indexOf(signer), viewer) === named) ?? null
  const opened = JSON.parse(signerRows?.find(row => row.user_id === viewer.userId)?.invites ?? '[]') as string[]
  return opened.map(id => held.find(signer => signer.invite_id === id)).find(signer => signer !== undefined) ?? held[0] ?? null
}

/** What the agreement is now: the current request and its signatures, or the listing's agreement and the booker's. */
interface AgreementState {
  request: AgreementRecord | null
  listing: ListingDocument | null
  listingSignature: AgreementRecord | null
  signers: (z.infer<typeof signerSchema> & { signature: AgreementRecord | null })[]
  fields: AgreementField[]
}

function agreementState(records: AgreementRecord[], listing: ListingDocument | null, booking: AgreementBooking, now: string, requestId?: string): AgreementState | null {
  const cancelled = new Set(records.filter(record => record.event_name === 'agreement.cancelled').map(record => cancelledSchema.parse(payload(record)).request_id))
  const requests = records.filter(record => record.event_name === 'agreement.stored' || record.event_name === 'agreement.sent')
  // The current request is the latest; a named one is read as it stands, whatever was sent after it.
  const latestRequest = (requestId ? requests.find(record => record.id === requestId) : requests.at(-1)) ?? null
  const request = latestRequest && !cancelled.has(latestRequest.id) ? latestRequest : null
  const signatures = records.filter(record => record.event_name === 'agreement.signed').map(record => ({ record, signed: signedSchema.parse(payload(record)) }))
  if (request) {
    if (!request.asset_id) throw new Error(`Agreement message ${request.id} has no document`)
    if (request.event_name === 'agreement.stored') return { request, listing: null, listingSignature: null, signers: [], fields: [] }
    const sent = sentSchema.parse(payload(request))
    return {
      request, listing: null, listingSignature: null, fields: sent.fields,
      signers: sent.signers.map(signer => ({ ...signer, signature: signatures.find(({ signed }) => signed.request_id === request.id && signed.signer_key === signer.key)?.record ?? null })),
    }
  }
  // The listing's agreement: the booker signs it, once, and that signature keeps the document it signed.
  const listingSignature = signatures.find(({ signed }) => signed.request_id === null)?.record ?? null
  if (listingSignature) {
    if (!listingSignature.asset_id) throw new Error(`Agreement signature ${listingSignature.id} has no document`)
    const signed = signedSchema.parse(payload(listingSignature))
    return { request: null, listing: null, listingSignature, fields: [], signers: [{ key: signed.signer_key, name: signed.typed_name, role: 'guest', signature: listingSignature }] }
  }
  // A stay on a home with no checkout time ends on a date: it is open through that day.
  const open = (booking.status === 'pending' || booking.status === 'confirmed') && (booking.endsAt.length === 10 ? booking.endsAt >= localDateAt(new Date(now), booking.timezone) : booking.endsAt > now)
  // A booking with no guest named has no one to sign the listing's agreement.
  if (!listing || !open || !booking.bookingUserId || !booking.guestName) return null
  return { request: null, listing, listingSignature: null, fields: [], signers: [{ key: `user:${booking.bookingUserId}`, name: booking.guestName, role: 'guest', signature: null }] }
}

type AgreementLinkEnv = Parameters<typeof mediaLinks>[0]

/** A stored document's link, made by the one media link maker. A booking's document opens only for the reader it names, while they may read it. */
async function documentLink(env: AgreementLinkEnv, document: { asset_id: string | null } & Partial<StoredDocument>, placement: typeof MESSAGE_DOCUMENT | typeof LISTING_DOCUMENT, reader: string): Promise<string> {
  if (!document.asset_id || !document.kind || !document.provider) throw new Error('An agreement document has no stored file')
  return (await mediaLinks(env, { id: document.asset_id, kind: document.kind, provider: document.provider, cloudflare_image_id: null, public_url: document.public_url ?? null, thumbnail_url: null }, placement, reader)).url
}

async function presentAgreement(env: AgreementLinkEnv, state: AgreementState, booking: AgreementBooking, viewer: AgreementViewer, signersRows?: SignerRow[] | null, locale = 'en', named?: string): Promise<BookingAgreement> {
  const own = viewerSigner(state, booking, viewer, signersRows, named)
  const displayedKey = new Map(state.signers.map((signer, index) => [signer.key, signerKeyFor(signer, index, viewer)]))
  const signers: AgreementSigner[] = state.signers.map(signer => {
    const signature = signer.signature ? signedSchema.parse(payload(signer.signature)) : null
    const canReadFields = viewer.canManage || signer === own
    return { key: displayedKey.get(signer.key)!, name: signer.name, role: signer.role, signed_at: signer.signature?.occurred_at ?? null,
      signed_name: canReadFields ? signature?.typed_name ?? null : null,
      ...canReadFields && { initials: signature?.initials },
      ...canReadFields && state.fields.some(field => field.signer_key === signer.key && field.kind === 'email') && { email: signer.email },
    }
  })
  const complete = signers.length > 0 && signers.every(signer => signer.signed_at !== null)
  const document = state.request ?? state.listingSignature
  const base = { timezone: booking.timezone, label: agreementLabel(booking.productKind, booking.lease, locale), fields: state.fields.map(field => ({ ...field, signer_key: displayedKey.get(field.signer_key)! })), viewer_signer_key: own ? displayedKey.get(own.key)! : null, can_manage: viewer.canManage,
    document_id: document?.id ?? state.listing!.asset_id }
  if (state.request?.event_name === 'agreement.stored') {
    const url = await documentLink(env, state.request, MESSAGE_DOCUMENT, viewer.userId)
    return { ...base, source: 'booking', file_name: state.request.file_name ?? 'Agreement.pdf', url, signed_url: url, status: 'stored', completed_at: state.request.occurred_at, signers, can_sign: false }
  }
  const completedAt = complete ? signers.map(signer => signer.signed_at!).sort().at(-1)! : null
  if (document) {
    // The signature that completed the document carries the signed copy stored with it; a listing's one signature is that signature.
    const signedCopy = complete ? state.signers.map(signer => signer.signature).find(signature => signature?.asset_id) : null
    const lease = state.request !== null && sentSchema.parse(payload(state.request)).lease_request !== undefined
    if (complete && !signedCopy) throw new Error(`The signed ${base.label.toLowerCase()} ${document.id} has no signed copy`)
    return {
      ...base, ...signedCopy ? { timezone: signedSchema.parse(payload(signedCopy)).timezone ?? 'UTC' } : {}, source: state.request ? 'booking' : 'listing', file_name: document.file_name ?? 'Agreement.pdf',
      url: await documentLink(env, document, MESSAGE_DOCUMENT, viewer.userId),
      signed_url: signedCopy ? await documentLink(env, signedCopy, MESSAGE_DOCUMENT, viewer.userId) : null,
      status: complete ? 'signed' : 'signing', completed_at: completedAt, signers,
      can_sign: own !== null && own.signature === null && signsAfter(state.signers, own).every(signer => signer.signature !== null),
      ...lease && { emails_turns: true as const },
      ...viewer.canManage && { unsent_email: state.request !== null && (state.request.unsent_email === 1 || state.signers.some(signer => signer.signature?.unsent_email === 1)) },
    }
  }
  const listing = state.listing!
  return {
    ...base, source: 'listing', file_name: listing.file_name ?? 'Agreement.pdf', url: await documentLink(env, listing, LISTING_DOCUMENT, viewer.userId), signed_url: null,
    status: 'signing', completed_at: null, signers, can_sign: own !== null,
  }
}

type AgreementRead = Pick<ReturnType<typeof agreementFromResults>, 'booking' | 'records' | 'listing' | 'signerRows'>

/** A booking's documents are read by its guests and by the business that may change them, not by a member who only works the booking. */
function readableAgreement(read: AgreementRead, viewer: AgreementViewer): AgreementState | null {
  if (!viewer.guest && !viewer.canManage && read.booking.bookingUserId !== viewer.userId) return null
  return agreementState(read.records, read.listing, read.booking, new Date().toISOString())
}

/** Whether this person may read this file now: it is the current agreement's document or signed copy, and they may read that agreement. */
export async function readsAgreementFile(env: CloudflareEnv, conversationId: string, assetId: string, userId: string): Promise<boolean> {
  const conversation = await queryFirst<Pick<ConversationRow, 'organization_id' | 'booking_id' | 'kind'>>(env.DB, 'SELECT organization_id, booking_id, kind FROM conversations WHERE id = ?', [conversationId])
  if (!conversation?.booking_id) throw new Error(`The agreement in conversation ${conversationId} has no booking`)
  const [read, membership, guest] = await Promise.all([
    readAgreement(env.DB, conversation),
    resolveMembership(env, { organizationId: conversation.organization_id, userId }),
    resolveConversationAccess(env.DB, userId, conversationId).then(access => access.role === 'guest', (error: unknown) => {
      if (error instanceof HTTPError && error.statusCode === 404) return false
      throw error
    }),
  ])
  const canManage = membership !== null && await canUpdateBooking(env.DB, { ...memberAccessPrincipal(membership, { env }), bookingId: conversation.booking_id })
  const state = readableAgreement(read, { userId, verifiedEmail: null, canManage, guest })
  return state !== null && [state.request, state.listingSignature, ...state.signers.map(signer => signer.signature)].some(record => record?.asset_id === assetId)
}

/** The booking's agreement as this viewer reads it, from `agreementFromResults`, or null when it has none. */
export async function presentBookingAgreement(env: AgreementLinkEnv, read: AgreementRead, viewer: AgreementViewer, locale = 'en'): Promise<BookingAgreement | null> {
  const state = readableAgreement(read, viewer)
  return state ? await presentAgreement(env, state, read.booking, viewer, read.signerRows, locale) : null
}

/** The agreement as a booking read presents it, from the rows its batch read with `agreementQueries`. */
export async function bookingAgreementFromRows(env: AgreementLinkEnv, rows: { results: unknown[] }[], reader: AgreementViewer, actor: AgreementActor | null, locale = 'en') {
  const read = agreementFromResults(rows, locale)
  // The person who booked is the guest on their own booking, whatever they are in the business: they sign it, they do not send it.
  const viewer = { ...reader, canManage: reader.canManage && read.booking.bookingUserId !== reader.userId }
  return {
    agreement: await presentBookingAgreement(env, read, viewer, locale),
    // The reference and note on what moved are the business's own record.
    deposit: reader.guest && read.deposit
      ? { ...read.deposit, entries: read.deposit.entries.map(entry => ({ ...entry, reference: null, note: null })) }
      : read.deposit,
    ...(viewer.canManage && read.signerRows && actor ? { agreement_signers: availableSigners(read.booking, read.signerRows, actor), agreement_template: read.hasTemplate } : {}),
  }
}

/** The agreement, and for the business who it may ask to sign, in one D1 round trip. */
export async function readBookingAgreement(env: AgreementLinkEnv & { DB: DbClient }, conversation: Pick<ConversationRow, 'id' | 'organization_id' | 'booking_id' | 'kind'>, viewer: AgreementViewer, actor: AgreementActor, locale = 'en') {
  const read = await readAgreement(env.DB, conversation, viewer.guest || viewer.canManage, locale)
  return { agreement: await presentBookingAgreement(env, read, viewer, locale), deposit: read.deposit, available_signers: viewer.canManage && read.signerRows ? availableSigners(read.booking, read.signerRows, actor) : null }
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function documentBytes(env: CloudflareEnv, r2Key: string | null | undefined, label: string, visibility: R2Visibility): Promise<Uint8Array<ArrayBuffer>> {
  if (!r2Key) throw new Error(`The ${label} has no stored file`)
  const bytes = await readR2Object(env, r2Key, visibility)
  if (!bytes) throw new Error(`The ${label} file is missing from storage`)
  return bytes
}

/** A PDF the business uploaded: its bytes, a stored name and its page count. */
async function readUploadedPdf(file: File, locale: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; filename: string; pages: number }> {
  if (file.size > MAX_AGREEMENT_BYTES) throw new HTTPError({ statusCode: 413, message: 'The PDF is larger than 20 MB', data: { code: 'UPLOAD_TOO_LARGE', field: 'file' } })
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (sniffMediaMimeType(bytes) !== 'application/pdf') throw new HTTPError({ statusCode: 415, message: 'Upload a PDF', data: { code: 'UNSUPPORTED_MEDIA_TYPE', field: 'file' } })
  if (isProtectedPdf(bytes)) throw new HTTPError({ statusCode: 422, message: platformText(locale, 'cms.this_pdf_could_not_be_opened_encrypted_pdfs_cannot_be_signed_here'), data: { code: 'PROTECTED_PDF', field: 'file' } })
  const { PDFDocument } = await import('pdf-lib')
  const decoder = new TextDecoder()
  const end = decoder.decode(bytes.subarray(Math.max(0, bytes.length - 1024)))
  const offset = Number(/startxref[\s\0]+([0-9]+)[\s\0]+%%EOF[\s\0]*$/.exec(end)?.[1])
  if (!Number.isSafeInteger(offset) || offset >= bytes.length || !/^\s*(?:xref\b|[0-9]+\s+[0-9]+\s+obj\b)/.test(decoder.decode(bytes.subarray(offset, offset + 32)))) {
    throw new HTTPError({ statusCode: 422, message: 'This PDF is incomplete. Export it again before uploading.', data: { code: 'INVALID_PDF', field: 'file' } })
  }
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false }).catch((cause: unknown) => {
    throw new HTTPError({ statusCode: 422, message: 'This PDF could not be read. Export it again before uploading.', data: { code: 'INVALID_PDF', field: 'file' }, cause })
  })
  if (!pdf.getPageCount()) throw invalidPage()
  for (const page of pdf.getPages()) visiblePageBox(page)
  const name = sanitizeFilename(file.name)
  return { bytes, filename: name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`, pages: pdf.getPageCount() }
}

function invalidPage() {
  return new HTTPError({ statusCode: 422, message: 'Every page of the PDF must have a visible page area.', data: { code: 'INVALID_PDF', field: 'file' } })
}

function visiblePageBox(page: import('pdf-lib').PDFPage) {
  const media = page.getMediaBox()
  const crop = page.getCropBox()
  const x = Math.max(media.x, crop.x), y = Math.max(media.y, crop.y)
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || page.getRotation().angle % 90 !== 0) throw invalidPage()
  return { x, y, width, height }
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

export interface AgreementActor { userId: string; name: string; email: string }

/** A signed copy the business keeps on the booking. */
export async function storeAgreement(env: CloudflareEnv, conversation: ConversationRow, actor: AgreementActor, file: File, locale?: string) {
  const { booking, records, listing } = await readAgreement(env.DB, conversation)
  const current = agreementState(records, listing, booking, new Date().toISOString())
  const replacesLease = booking.lease || recordsLease(current)
  if (replacesLease) assertLeaseReplaceable(current, locale ?? booking.locale)
  const pdf = await readUploadedPdf(file, locale ?? booking.locale)
  const label = agreementLabel(booking.productKind, booking.lease).toLowerCase()
  const writer = messageQueries({ conversationId: conversation.id, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: actor.userId, eventName: 'agreement.stored', body: `Added the signed ${label}`, payload: { sha256: await sha256(pdf.bytes), lease: booking.lease } })
  if (replacesLease) guardLeaseReplacement(writer, conversation.id, records)
  await storeMessageDocument(env, conversation, actor.userId, { bytes: pdf.bytes, filename: pdf.filename, source: 'uploaded' }, writer)
  await publishConversationEvent(env, env.DB, { conversationId: conversation.id, type: 'MESSAGE_CREATE' })
}

/** Whether the current document was sent or stored as a lease, whatever the booking's dates have become since. */
function recordsLease(current: AgreementState | null): boolean {
  if (!current?.request) return false
  const recorded = z.object({ lease: z.boolean().optional(), lease_request: z.unknown() }).parse(payload(current.request))
  return recorded.lease === true || recorded.lease_request !== undefined
}

/** A lease out for signature is canceled before another document takes its place, so no signer holds a link to a lease that was replaced; a finished one is kept. */
function assertLeaseReplaceable(current: AgreementState | null, locale: string) {
  const request = current?.request
  if (!request) return
  if (request.event_name === 'agreement.sent' && current.signers.some(signer => !signer.signature)) {
    throw new HTTPError({ statusCode: 409, message: platformText(locale, 'cms.lease_request_already_active'), data: { code: 'LEASE_REQUEST_ACTIVE', document_id: request.id } })
  }
  throw new HTTPError({ statusCode: 409, message: 'This booking already has a signed lease.', data: { code: 'LEASE_HAS_SIGNATURE', field: 'document_id', document_id: request.id } })
}

function guardLeaseReplacement(writer: ReturnType<typeof messageQueries>, conversationId: string, records: AgreementRecord[]) {
  writer.queries.unshift({
    query: `SELECT CASE WHEN (SELECT latest.id FROM messages latest WHERE latest.conversation_id = ?
      AND latest.event_name IN ('agreement.sent', 'agreement.stored') ORDER BY latest.sequence DESC LIMIT 1) IS ? THEN 1 ELSE json('LEASE_REQUEST_CHANGED') END`,
    params: [conversationId, records.findLast(record => record.event_name === 'agreement.sent' || record.event_name === 'agreement.stored')?.id ?? null],
  })
}

/** A PDF placed on the agreement message written in the same batch: the file, its asset and the message commit together or not at all. */
async function storeMessageDocument(env: CloudflareEnv, conversation: ConversationRow, userId: string, file: { bytes: Uint8Array<ArrayBuffer>; filename: string; source: 'uploaded' | 'generated' }, writer: ReturnType<typeof messageQueries>) {
  return uploadResolvedMediaToAssetStore({
    db: env.DB, env, organizationId: conversation.organization_id, userId, source: file.source, kind: 'file', contentType: 'application/pdf',
    buffer: file.bytes, filename: file.filename, placement: MESSAGE_DOCUMENT,
    queries: assetId => [...writer.queries, buildMediaPlacementInsertQuery({ organizationId: conversation.organization_id, ownerType: 'message', ownerId: writer.id, slot: 'agreement', assetId, sortOrder: 0 })],
  })
}

export interface SendAgreementInput {
  file: File
  signers: { key: string; name: string; role: 'guest' | 'host' }[]
  fields: AgreementField[]
  lease_request?: unknown
  releasedClient?: boolean
  locale?: string
}

/** The email asking one signer to sign, with the link their seat opens. */
async function agreementInvitationMail(env: CloudflareEnv, booking: AgreementBooking, hostName: string, lease?: z.infer<typeof leaseRequestSchema>) {
  const label = agreementLabel(booking.productKind, booking.lease).toLowerCase()
  const logo = await organizationLogo(env.DB, booking.organizationId)
  const day = (at: string) => at.length === 10 ? formatCalendarDate(at, 'en-US') : formatTimestamp(at, 'en-US', booking.timezone, { month: 'short', day: 'numeric', year: 'numeric' })
  const dates = [...new Set([day(booking.startsAt), day(booking.endsAt)])].join(' – ')
  const locale = lease?.locale ?? booking.locale
  const heading = lease ? platformText(locale, 'cms.lease_email_subject', { name: hostName }) : `${booking.organizationName} asked you to sign the ${label}`
  const bookerText = lease ? `${platformText(locale, 'cms.lease_email_intro', { name: hostName })}\n\n${lease.personal_note}`
    : `${hostName} sent you the ${label} for your booking. Read it and sign with your name.`
  return (messageId: string, signer: { key: string; role: 'guest' | 'host'; email: string }, invite: { id: string; token: string } | null) => {
    const url = invite ? invitationUrl(env, invite.token, lease !== undefined) : new URL(guestConversationPath('account', booking.conversationId), platformOrigin(env)).href
    return {
      messageId, delivery: agreementInvitationDelivery(env, messageId, invite?.id ?? signer.key), to: signer.email, signer, logo, heading,
      subject: lease ? heading : `${heading}: ${booking.productName} @ ${dates}`, body: bookerText, url,
      label: lease ? platformText(locale, 'cms.lease_email_action') : `Sign the ${label}`, locale,
    }
  }
}

/** The business sends a document for its guests, and itself last, to sign; each guest is emailed a link to it. */
export async function sendAgreement(env: CloudflareEnv, conversation: ConversationRow, actor: AgreementActor, input: SendAgreementInput) {
  const { booking, records, listing, signerRows } = await readAgreement(env.DB, conversation, true)
  const current = agreementState(records, listing, booking, new Date().toISOString())
  const replacesLease = booking.lease || recordsLease(current)
  if (replacesLease) assertLeaseReplaceable(current, input.locale ?? booking.locale)
  const pdf = await readUploadedPdf(input.file, input.locale ?? booking.locale)
  // An emailed signer is keyed by the lowercase address, the form a verified account's email is compared in when it signs.
  const signerKey = (key: string) => key.startsWith('email:') ? key.toLowerCase() : key
  const signers = z.array(signerSchema.pick({ key: true, name: true, role: true })).min(1).parse(input.signers)
    .map(signer => ({ ...signer, key: signerKey(signer.key) }))
  const fields = input.fields.map(field => isAgreementField(field) ? { ...field, signer_key: signerKey(field.signer_key) } : field)
  if (new Set(signers.map(signer => signer.key)).size !== signers.length) throw new HTTPError({ statusCode: 422, message: 'Each signer appears once', data: { code: 'DUPLICATE_SIGNER', field: 'signers' } })
  if (!signers.some(signer => signer.role === 'guest')) throw new HTTPError({ statusCode: 422, message: 'Add at least one guest to sign', data: { code: 'NO_GUEST_SIGNER', field: 'signers' } })
  const hostKey = `user:${actor.userId}`
  if (!signers.some(signer => signer.role === 'host' && signer.key === hostKey)
    || signers.some(signer => signer.role === 'host' && signer.key !== hostKey && (!booking.lease || !signer.key.startsWith('email:')))) {
    throw new HTTPError({ statusCode: 422, message: 'You sign for the business, after your guests', data: { code: 'INVALID_HOST_SIGNER', field: 'signers' } })
  }
  const offered = availableSigners(booking, signerRows!, actor)
  // A guest signer with an account is a guest in this conversation; anyone else is invited by email.
  const seated = new Set(offered.filter(signer => signer.role === 'guest').map(signer => signer.key))
  if (signers.some(signer => signer.role === 'guest' && signer.key.startsWith('user:') && !seated.has(signer.key))) {
    throw new HTTPError({ statusCode: 422, message: 'A signer is not a guest on this booking', data: { code: 'SIGNER_NOT_GUEST', field: 'signers' } })
  }
  // A guest with an account signs once, as that account: a second place under their email could never be signed.
  const accountEmails = new Set(signerRows!.flatMap(row => !row.anonymous && row.email_verified === 1 && row.email ? [`email:${row.email}`] : []))
  const twice = signers.find(signer => signer.role === 'guest' && accountEmails.has(signer.key))
  if (twice) throw new HTTPError({ statusCode: 422, message: `${twice.name} is already a guest on this booking. Choose them from the list.`, data: { code: 'SIGNER_HAS_ACCOUNT', field: 'signers' } })
  for (const field of fields) {
    if (!isAgreementField(field) || field.page > pdf.pages || !signers.some(signer => signer.key === field.signer_key)) {
      throw new HTTPError({ statusCode: 422, message: 'A field is off the document or names no signer', data: { code: 'INVALID_FIELD', field: 'fields' } })
    }
  }
  const unplaced = signers.find(signer => !fields.some(field => field.signer_key === signer.key && field.kind === 'signature'))
  if (unplaced) throw new HTTPError({ statusCode: 422, message: `Place a signature for ${unplaced.name}`, data: { code: 'SIGNATURE_UNPLACED', field: 'fields' } })
  if (!booking.lease && input.lease_request !== undefined) throw new HTTPError({ statusCode: 422, message: 'Lease request details apply to leases', data: { code: 'INVALID_LEASE_REQUEST', field: 'lease_request' } })
  const lease = booking.lease ? leaseSigningRequest(input.lease_request, input.locale ?? booking.locale, input.releasedClient === true) : undefined
  const resolved = signers.map(signer => {
    const email = signer.key.startsWith('email:') ? signer.key.slice(6) : offered.find(entry => entry.key === signer.key)?.email
    if ((lease || signer.role === 'guest' || fields.some(field => field.signer_key === signer.key && field.kind === 'email')) && (!email || !isEmailAddress(email))) {
      throw new HTTPError({ statusCode: 422, message: `Add an email address for ${signer.name}`, data: { code: 'SIGNER_EMAIL_MISSING', field: 'signers' } })
    }
    return { ...signer, email }
  }).sort((a, b) => Number(a.role === 'host') - Number(b.role === 'host') || Number(a.key === hostKey) - Number(b.key === hostKey))
  if (lease && new Set(resolved.map(signer => signer.email)).size !== resolved.length) {
    throw new HTTPError({ statusCode: 422, message: 'Each signer needs a different email address', data: { code: 'DUPLICATE_SIGNER', field: 'signers' } })
  }
  // The signed copy is drawn once before anyone is asked: a packet that cannot be finished is refused while it can still be changed.
  const askedAt = new Date().toISOString()
  const fingerprint = await sha256(pdf.bytes)
  const proof = await renderSignedAgreement(env, {
    original: pdf.bytes, fingerprint, fields, label: agreementLabel(booking.productKind, booking.lease), fileName: pdf.filename,
    organizationName: booking.organizationName, timezone: booking.timezone, sentAt: askedAt, completedAt: askedAt,
    signatures: resolved.map(signer => ({ signer, at: askedAt, signed: { request_id: null, signer_key: signer.key, typed_name: signer.name, initials: signer.name, sha256: fingerprint, ip: null, user_agent: null } })),
  })
  if (proof.bytes.length + resolved.length * SIGNER_STAMP_BYTES > MAX_AGREEMENT_BYTES) {
    throw new HTTPError({ statusCode: 413, message: 'The signed PDF would be larger than 20 MB. Use a smaller PDF.', data: { code: 'SIGNED_PDF_TOO_LARGE', field: 'file' } })
  }
  const principal = { organizationId: conversation.organization_id, userId: actor.userId }
  const recipients = await Promise.all(resolved.filter(signer => signer.key !== hostKey).map(async signer => ({
    signer, invite: lease || signer.key.startsWith('email:')
      ? await planConversationGuestInvite(principal, { conversationId: conversation.id, email: signer.email! }) : null,
  })))
  const signerInvites = new Map(recipients.map(({ signer, invite }) => [signer.key, invite?.id]))
  const label = agreementLabel(booking.productKind, booking.lease).toLowerCase()
  const guests = resolved.filter(signer => signer.role === 'guest')
  const writer = messageQueries({
    conversationId: conversation.id, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: actor.userId, eventName: 'agreement.sent',
    body: `Asked ${joinNames(guests.map(signer => signer.name))} to sign the ${label}`,
    payload: { sha256: fingerprint, signers: resolved.map(signer => ({ ...signer, ...(lease && { invite_id: signerInvites.get(signer.key) }) })), fields, lease_request: lease },
  })
  if (replacesLease) guardLeaseReplacement(writer, conversation.id, records)
  const invitationMail = await agreementInvitationMail(env, booking, actor.name, lease)
  const mail = recipients.map(({ signer, invite }) => invitationMail(writer.id, { ...signer, email: signer.email! }, invite))
  const locale = lease?.locale ?? booking.locale
  const writtenAt = new Date().toISOString()
  for (const { signer, invite } of recipients) {
    if (invite) writer.queries.push(invite.query, {
      query: "SELECT CASE WHEN changes() = 1 THEN 1 ELSE json('AGREEMENT_INVITE_NOT_WRITTEN') END",
    })
    const delivery = agreementInvitationDelivery(env, writer.id, invite?.id ?? signer.key)
    writer.queries.push(messageDeliveryQuery(writer.id, delivery, writtenAt))
  }
  await storeMessageDocument(env, conversation, actor.userId, { bytes: pdf.bytes, filename: pdf.filename, source: 'uploaded' }, writer)
  await publishConversationEvent(env, env.DB, { conversationId: conversation.id, type: 'MESSAGE_CREATE' })
  const attempts = await Promise.allSettled(mail.map(message => agreementEmail(env, booking, message)))
  const errors = attempts.flatMap(attempt => attempt.status === 'rejected' ? [attempt.reason as unknown] : [])
  if (errors.length) throw new HTTPError({ statusCode: 502, message: platformText(locale, lease ? 'cms.lease_invitation_delivery_failed' : 'cms.the_document_could_not_be_sent'),
    data: { code: 'DELIVERY_INCOMPLETE', field: 'delivery', document_id: writer.id, committed: true }, cause: new AggregateError(errors) })
  return { messageId: writer.id }
}

function leaseSigningRequest(request: unknown, locale: string, releasedClient: boolean): z.infer<typeof leaseRequestSchema> {
  if (request === undefined && releasedClient) return { personal_note: platformText(locale, 'cms.lease_default_note'), email_signed_copy: true, locale }
  const parsed = leaseRequestSchema.extend({ accepted_terms: z.literal(true) })
    .safeParse({ ...(typeof request === 'object' && request), locale })
  if (!parsed.success) throw new HTTPError({ statusCode: 422, message: platformText(locale, 'cms.lease_request_required'),
    data: { code: 'LEASE_REQUEST_REQUIRED', field: 'lease_request' } })
  return parsed.data
}

function agreementInvitationDelivery(env: CloudflareEnv, messageId: string, recipientKey: string) {
  return { id: `agreement-sent:${messageId}:${recipientKey}`, channel: 'email' as const,
    provider: getEmailDeliveryMode(env) === 'provider' ? 'resend' as const : 'log_only' as const, purpose: 'status_update' as const }
}

/** The business withdraws the document it stored or sent; its record stays in the conversation. */
export async function cancelAgreement(env: CloudflareEnv, conversation: ConversationRow, actor: AgreementActor, documentId?: string) {
  const { booking, records, listing } = await readAgreement(env.DB, conversation)
  const state = agreementState(records, listing, booking, new Date().toISOString())
  if (!state?.request) throw new HTTPError({ statusCode: 409, message: 'This booking has no document to cancel', data: { code: 'NO_AGREEMENT_REQUEST', field: 'request_id' } })
  if (documentId !== undefined && documentId !== state.request.id) throw new HTTPError({ statusCode: 409, message: 'The document changed. Review the current request before canceling it.', data: { code: 'AGREEMENT_CHANGED', field: 'document_id' } })
  if (state.signers.length && state.signers.every(signer => signer.signature)) throw new HTTPError({ statusCode: 409, message: 'Everyone signed this document', data: { code: 'AGREEMENT_SIGNED', field: 'request_id' } })
  const dedupeKey = `agreement-cancelled:${state.request.id}`
  const writer = messageQueries({
    conversationId: conversation.id, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: actor.userId, eventName: 'agreement.cancelled',
    body: `Withdrew the ${agreementLabel(booking.productKind, booking.lease).toLowerCase()}`, payload: { request_id: state.request.id, lease: booking.lease }, dedupeKey,
    guard: { sql: `(SELECT latest.id FROM messages latest WHERE latest.conversation_id = c.id
        AND latest.event_name IN ('agreement.sent', 'agreement.stored') ORDER BY latest.sequence DESC LIMIT 1) = ?
      AND (? = 0 OR (SELECT COUNT(*) FROM messages signed WHERE signed.conversation_id = c.id AND signed.event_name = 'agreement.signed'
        AND json_extract(signed.payload_json, '$.request_id') = ?) < ?)`,
    params: [state.request.id, state.signers.length, state.request.id, state.signers.length] },
  })
  // A traveler invitation accepted for this seat keeps it; one accepted before the host removed that person does not.
  writer.queries.push({
    query: `DELETE FROM conversation_participants AS seat WHERE seat.conversation_id = ? AND seat.organization_id = ? AND seat.role = 'guest'
      AND EXISTS (SELECT 1 FROM messages WHERE id = ?)
      AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = seat.conversation_id AND c.user_id = seat.user_id)
      AND EXISTS (SELECT 1 FROM conversation_guest_invites i WHERE i.conversation_id = seat.conversation_id
        AND i.accepted_user_id = seat.user_id AND ? IN (${leaseInviteRequestSql}))
      AND NOT EXISTS (SELECT 1 FROM conversation_guest_invites i WHERE i.conversation_id = seat.conversation_id
        AND i.accepted_user_id = seat.user_id AND i.accepted_at >= seat.created_at AND NOT EXISTS (${leaseInviteRequestSql})) RETURNING user_id`,
    params: [conversation.id, conversation.organization_id, writer.id, state.request.id],
  })
  const results = await executeBatch(env.DB, writer.queries, { operation: 'Withdraw agreement' })
  if (!await findMessageByDedupeKey(env.DB, dedupeKey)) {
    const current = await readAgreement(env.DB, conversation)
    if (agreementState(current.records, current.listing, current.booking, new Date().toISOString())?.request?.id !== state.request.id) {
      throw new HTTPError({ statusCode: 409, message: 'The document changed. Review the current request before canceling it.', data: { code: 'AGREEMENT_CHANGED', field: 'document_id' } })
    }
    throw new HTTPError({ statusCode: 409, message: 'Everyone signed this document', data: { code: 'AGREEMENT_SIGNED', field: 'request_id' } })
  }
  const removed = results.at(-1)!.results as { user_id: string }[]
  await Promise.all([
    ...removed.map(({ user_id }) => publishDashboardInvalidation(env, {
      type: 'CONVERSATION_LEAVE', organization_id: conversation.organization_id, conversation_id: conversation.id, lease_cancelled: true,
      user_id, event_id: crypto.randomUUID(), occurred_at: new Date().toISOString(),
    })),
    publishConversationEvent(env, env.DB, { conversationId: conversation.id, type: 'MESSAGE_CREATE' }),
  ])
}

export interface SignAgreementInput {
  /** The document the signer reviewed: the request's message, or the listing agreement's asset. */
  documentId: string
  /** The signer the screen was drawn for; absent from a build that names none. */
  signer?: string
  typedName: string
  /** Absent from a build with no initials control, whose signer types them after the name. */
  initials?: string
  locale?: string
  consent: boolean
  ip: string | null
  userAgent: string | null
}

/** The viewer signs: their consent, the name they typed and the exact document's fingerprint, as a message in the booking's conversation. */
export async function signAgreement(env: CloudflareEnv, conversation: ConversationRow, viewer: AgreementViewer, input: SignAgreementInput) {
  if (!input.consent) throw new HTTPError({ statusCode: 422, message: 'Agree to sign electronically', data: { code: 'CONSENT_REQUIRED', field: 'consent' } })
  const { booking, records, listing, signerRows } = await readAgreement(env.DB, conversation, true)
  const state = agreementState(records, listing, booking, new Date().toISOString())
  const agreement = state ? await presentAgreement(env, state, booking, viewer, signerRows, undefined, input.signer) : null
  if (!state || !agreement?.viewer_signer_key) throw new HTTPError({ statusCode: 409, message: 'There is nothing for you to sign on this booking', data: { code: 'NOTHING_TO_SIGN', field: 'conversation_id' } })
  const own = viewerSigner(state, booking, viewer, signerRows, input.signer)!
  const signerKey = own.key
  const initialRequired = state.fields.some(field => field.signer_key === signerKey && field.kind === 'initial')
  const legacy = initialRequired && input.initials === undefined
  const legacyText = legacy ? /^([^/]+)\s+\/\s+([^/]+)$/.exec(input.typedName.trim()) : null
  const typedName = (legacyText?.[1] ?? input.typedName).trim()
  const initials = (legacyText?.[2] ?? input.initials)?.trim()
  if (initialRequired && (!initials || initials.length > 12 || !SIGNABLE_NAME.test(initials) || !/\p{L}/u.test(initials) || /[\r\n]/u.test(initials) || !await canDraw(env, initials))) {
    throw new HTTPError({ statusCode: 422, message: platformText(input.locale ?? booking.locale, legacy ? 'cms.lease_legacy_initials' : 'cms.lease_type_initials'),
      data: { code: 'INITIALS_REQUIRED', field: legacy ? 'typed_name' : 'initials' } })
  }
  // The signed PDF draws the name in a Noto font: Latin, Greek and Cyrillic, Thai, Korean, Japanese or Chinese.
  if (!SIGNABLE_NAME.test(typedName) || !await canDraw(env, typedName)) throw new HTTPError({ statusCode: 422, message: 'Type your name in Latin, Greek, Cyrillic, Thai, Korean, Japanese or Chinese letters', data: { code: 'NAME_SCRIPT_UNSUPPORTED', field: 'typed_name' } })
  if (typedName.length < 2 || typedName.length > 120) throw new HTTPError({ statusCode: 422, message: 'Type your full name', data: { code: 'NAME_REQUIRED', field: 'typed_name' } })
  if (!agreement.can_sign && !own.signature) throw new HTTPError({ statusCode: 409, message: 'There is nothing for you to sign on this booking', data: { code: 'NOTHING_TO_SIGN', field: 'conversation_id' } })
  const document = state.request ?? state.listing!
  const label = agreement.label.toLowerCase()
  // A document sent or replaced after the signer opened theirs is not the one they read.
  if (agreement.document_id !== input.documentId) throw new HTTPError({ statusCode: 409, message: `The ${label} changed. Open it again to read and sign the current one.`, data: { code: 'AGREEMENT_CHANGED', field: 'document_id' } })
  if (own.signature) {
    const signed = signedSchema.parse(payload(own.signature))
    if (signed.typed_name !== typedName || signed.initials !== (initialRequired ? initials : undefined)) {
      throw new HTTPError({ statusCode: 409, message: 'This document already carries your signature.', data: { code: 'AGREEMENT_SIGNED', field: 'document_id' } })
    }
    if (state.request) await sendRecordedLeaseSignature(env, booking, state.request, own.signature, viewer.userId, input.locale, true)
    return
  }
  const original = await documentBytes(env, document.r2_key, label, state.request ? 'private' : 'public')
  const fingerprint = await sha256(original)
  const request = state.request ? sentSchema.parse(payload(state.request)) : null
  if (request && fingerprint !== request.sha256) throw new Error(`The ${label} changed in storage after it was sent`)
  const requestId = state.request?.id ?? null
  const occurredAt = new Date().toISOString()
  const completes = state.signers.every(signer => signer.signature !== null || signer.key === signerKey)
  const signed = { lease: booking.lease, signer_name: own.name, finalized: completes, request_id: requestId, signer_key: signerKey, typed_name: typedName, ...(initialRequired && { initials }), sha256: fingerprint, ip: input.ip, user_agent: input.userAgent, timezone: booking.timezone }
  const seat = participantGuard('c', viewer.userId, viewer.guest ? 'guest' : 'member')
  const lastRequestSequence = records.findLast(record => record.event_name === 'agreement.sent' || record.event_name === 'agreement.stored')?.sequence ?? 0
  // The seat, the standing request and the signing order are decided again inside the write.
  const guard = { sql: `c.blocked_at IS NULL AND (${seat.sql})
      AND NOT EXISTS (SELECT 1 FROM messages later WHERE later.conversation_id = c.id AND (
        (later.event_name = 'agreement.cancelled' AND json_extract(later.payload_json, '$.request_id') = ?)
        OR (later.event_name IN ('agreement.sent', 'agreement.stored') AND later.sequence > ?)))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) earlier WHERE NOT EXISTS (SELECT 1 FROM messages signed
        WHERE signed.conversation_id = c.id AND signed.event_name = 'agreement.signed'
          AND json_extract(signed.payload_json, '$.request_id') IS ? AND json_extract(signed.payload_json, '$.signer_key') = earlier.value))`,
    params: [...seat.params, requestId, lastRequestSequence, JSON.stringify(signsAfter(state.signers, own).map(signer => signer.key)), requestId] }
  const writer = messageQueries({
    conversationId: conversation.id, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: viewer.userId, eventName: 'agreement.signed', body: request?.lease_request ? platformText(booking.locale, 'cms.lease_signer_signed', { name: own.name }) : `Signed the ${label}`,
    payload: signed, occurredAt, guard,
    dedupeKey: `agreement-signed:${requestId ?? `listing:${booking.bookingId}`}:${signerKey}`,
  })
  // The last signature completes the document: the signed copy is drawn now and stored with it, so it is
  // the same file every time it is opened. Signing is ordered (guests, then the business), so one signer completes it.
  try {
    if (!completes) {
      await executeBatch(env.DB, writer.queries, { operation: 'Sign agreement' })
    } else {
      const signatures = state.signers.map(signer => {
        if (signer.key === signerKey) return { signer, signed, at: occurredAt }
        const earlier = signedSchema.parse(payload(signer.signature!))
        if (earlier.sha256 !== fingerprint) throw new Error(`The ${label} in storage is not the one ${signer.name} signed`)
        return { signer, signed: earlier, at: signer.signature!.occurred_at }
      })
      const copy = await renderSignedAgreement(env, {
        original, fingerprint, fields: state.fields, signatures, label: agreement.label, fileName: document.file_name ?? 'Agreement.pdf',
        organizationName: booking.organizationName, timezone: booking.timezone, sentAt: state.request?.occurred_at ?? null, completedAt: occurredAt,
      })
      await storeMessageDocument(env, conversation, viewer.userId, { bytes: copy.bytes, filename: copy.fileName, source: 'generated' }, writer)
    }
  } catch (error) {
    if (!completes) throw error
    // A completing signature that wrote no message leaves its signed copy's placement without an owner, which fails the batch.
    // The same signature sent twice: the first stored it and its copy. A request withdrawn or replaced meanwhile: the document changed.
    const earlier = await findMessageByDedupeKey(env.DB, writer.dedupeKey)
    if (!earlier) {
      const current = agreementState((await readAgreement(env.DB, conversation)).records, listing, booking, new Date().toISOString())
      if (current?.request?.id === requestId) throw error
      throw new HTTPError({ statusCode: 409, message: `The ${label} changed. Open it again to read and sign the current one.`, data: { code: 'AGREEMENT_CHANGED', field: 'document_id' }, cause: error })
    }
    if (earlier.id === writer.id) throw error
  }
  const saved = await findMessageByDedupeKey(env.DB, writer.dedupeKey)
  if (!saved) throw new HTTPError({ statusCode: 409, message: `The ${label} changed. Open it again to read and sign the current one.`, data: { code: 'AGREEMENT_CHANGED', field: 'document_id' } })
  if (saved.id !== writer.id) return
  await publishConversationEvent(env, env.DB, { conversationId: conversation.id, type: 'MESSAGE_CREATE' })
  if (state.request && request?.lease_request) {
    const persisted = await readAgreement(env.DB, conversation)
    const record = persisted.records.find(record => record.id === saved.id)
    if (!record) throw new Error('The saved signature could not be read')
    await sendRecordedLeaseSignature(env, booking, state.request, record, viewer.userId, input.locale)
  }
}

/** The signed copy is attached through the link of the person whose action sends this mail. */
async function sendRecordedLeaseSignature(env: CloudflareEnv, booking: AgreementBooking, request: AgreementRecord, record: AgreementRecord, sender: string, locale?: string, resend = false) {
  const details = sentSchema.parse(payload(request))
  if (!details.lease_request) return
  const signed = signedSchema.parse(payload(record))
  const signer = details.signers.find(entry => entry.key === signed.signer_key)
  if (!signer) throw new Error('The recorded signature has no signer')
  const copy = record.asset_id ? { filename: record.file_name!, path: await documentLink(env, record, MESSAGE_DOCUMENT, sender) } : undefined
  const turnPassed = !copy && await lastSignatureOf(env.DB, booking.conversationId, request.id, record.sequence,
    details.signers.filter(entry => entry.role === signer.role && entry.invite_id).map(entry => entry.key))
  try {
    await notifyLeaseSigned(env, booking, { message: record, signer, signers: details.signers, turnPassed, copy, request: details.lease_request }, resend)
  } catch (cause) {
    throw new HTTPError({ statusCode: 502, message: platformText(locale ?? booking.locale, 'cms.lease_signature_delivery_failed'),
      data: { code: 'DELIVERY_INCOMPLETE', field: 'delivery', document_id: request.id, committed: true }, cause })
  }
}

/** Reuse the existing request and signature messages and their original email receipts. */
export async function resendLeaseNotices(env: CloudflareEnv, conversation: ConversationRow, sender: string, documentId: string) {
  const { booking, records, listing } = await readAgreement(env.DB, conversation)
  const request = agreementState(records, listing, booking, new Date().toISOString())?.request
  if (!request || request.id !== documentId || request.event_name !== 'agreement.sent' || !sentSchema.parse(payload(request)).lease_request) {
    throw new HTTPError({ statusCode: 409, message: 'Open the current lease before resending email.', data: { code: 'AGREEMENT_CHANGED', field: 'document_id' } })
  }
  const sent = sentSchema.parse(payload(request))
  const invitationMail = await agreementInvitationMail(env, booking, sent.signers.find(signer => signer.role === 'host' && !signer.invite_id)!.name, sent.lease_request)
  const results = await Promise.allSettled(sent.signers.filter(signer => signer.invite_id !== undefined).map(async signer => {
    const { token, writes } = await renewedInvitation(conversation.id, signer.invite_id!)
    await agreementEmail(env, booking, invitationMail(request.id, { ...signer, email: signer.email! }, { id: signer.invite_id!, token }), { resend: true, writes })
  }))
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
  if (errors.length) throw new HTTPError({ statusCode: 502, message: platformText(booking.locale, 'cms.lease_invitation_delivery_failed'),
    data: { code: 'DELIVERY_INCOMPLETE', field: 'delivery', document_id: request.id, committed: true }, cause: new AggregateError(errors) })
  for (const record of records) {
    if (record.event_name === 'agreement.signed' && signedSchema.parse(payload(record)).request_id === request.id) {
      await sendRecordedLeaseSignature(env, booking, request, record, sender, undefined, true)
    }
  }
}

async function lastSignatureOf(db: DbClient, conversationId: string, requestId: string, sequence: number, keys: string[]) {
  const last = await queryFirst<{ sequence: number }>(db, `SELECT MAX(sequence) AS sequence FROM messages
    WHERE conversation_id = ? AND event_name = 'agreement.signed' AND json_extract(payload_json, '$.request_id') = ?
      AND sequence <= ? AND json_extract(payload_json, '$.signer_key') IN (SELECT value FROM json_each(?))
    HAVING COUNT(*) = ?`, [conversationId, requestId, sequence, JSON.stringify(keys), keys.length])
  return last?.sequence === sequence
}

const SIGNABLE_NAME = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Common}\p{Script=Inherited}]+$/u

const NOTO_FONT_FILES = {
  thai: 'NotoSansThai-Regular.ttf',
  kr: 'NotoSansKR-Regular.ttf',
  jp: 'NotoSansJP-Regular.ttf',
  sc: 'NotoSansSC-Regular.ttf',
  tc: 'NotoSansTC-Regular.ttf',
  latin: 'NotoSans-Regular.ttf',
} as const
type NotoFontKey = keyof typeof NOTO_FONT_FILES

const WIN_ANSI_REGEX = /^[\u0020-\u007E\u00A0-\u00FF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]*$/

function isWinAnsi(text: string): boolean {
  return WIN_ANSI_REGEX.test(text)
}

/**
 * A Noto font from the Worker's static assets, read once per document and
 * never kept between requests: the CJK files are 9–18 MB and the isolate has 128 MB.
 */
async function loadFontAssetBytes(env: CloudflareEnv, fileName: string, loaded: Map<string, Uint8Array>): Promise<Uint8Array> {
  const held = loaded.get(fileName)
  if (held) return held
  if (!env.ASSETS) throw new Error('The Worker has no ASSETS binding to read signature fonts from')
  const response = await env.ASSETS.fetch(new Request(`http://assets/fonts/${fileName}`))
  if (!response.ok) throw new Error(`Could not load font asset ${fileName}: ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  loaded.set(fileName, bytes)
  return bytes
}

type AgreementTextRun = { text: string; font: PDFFont; width: number }

/** Whether the signed copy's fonts have every character of what a signer typed: a saved signature cannot be typed again. */
async function canDraw(env: CloudflareEnv, text: string): Promise<boolean> {
  const [{ PDFDocument, StandardFonts }, { default: fontkit }] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  try {
    await agreementTextLayout(env, pdf)(text, await pdf.embedFont(StandardFonts.Helvetica), 1)
    return true
  } catch (error) {
    if (error instanceof HTTPError && (error.data as { code?: string } | undefined)?.code === 'AGREEMENT_GLYPH_UNSUPPORTED') return false
    throw error
  }
}

/** Per-document fonts and measured lines shared by templates, signatures and their record. */
export function agreementTextLayout(env: CloudflareEnv, pdf: PDFDocument) {
  const loaded = new Map<string, Uint8Array>()
  const embedded = new Map<NotoFontKey, { font: PDFFont; characters: Set<number> }>()
  const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
  const words = new Intl.Segmenter('und', { granularity: 'word' })
  const fontAt = async (key: NotoFontKey) => {
    let held = embedded.get(key)
    if (!held) {
      const font = await pdf.embedFont(await loadFontAssetBytes(env, NOTO_FONT_FILES[key], loaded), { subset: true })
      held = { font, characters: new Set(font.getCharacterSet()) }
      embedded.set(key, held)
    }
    return held
  }
  const runsFor = async (text: string, standard: PDFFont, cjkFont: NotoFontKey): Promise<AgreementTextRun[]> => {
    const runs: AgreementTextRun[] = []
    for (const { segment } of graphemes.segment(text)) {
      let font = standard
      if (!isWinAnsi(segment)) {
        const key: NotoFontKey = /[\p{Script_Extensions=Thai}\u0e3f]/u.test(segment) ? 'thai'
          : /\p{Script=Hangul}/u.test(segment) ? 'kr'
            : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(segment) ? 'jp'
              : /[\p{Script_Extensions=Han}\p{Script_Extensions=Hangul}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Bopomofo}\u3000-\u303f\uff00-\uffef]/u.test(segment) ? cjkFont : 'latin'
        let selected = await fontAt(key)
        const covers = () => [...segment].every(character => selected.characters.has(character.codePointAt(0)!))
        if (!covers() && key === 'sc') selected = await fontAt('tc')
        if (!covers()) throw new HTTPError({ statusCode: 422, message: 'This document contains a character its fonts cannot render.', data: { code: 'AGREEMENT_GLYPH_UNSUPPORTED', field: 'document' } })
        font = selected.font
      }
      const last = runs.at(-1)
      if (last?.font === font) last.text += segment
      else runs.push({ text: segment, font, width: 0 })
    }
    return runs
  }
  return async (text: string, standard: PDFFont, size: number, width = Infinity): Promise<AgreementTextRun[][]> => {
    const cjkFont: NotoFontKey = /\p{Script=Hangul}/u.test(text) ? 'kr' : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'jp' : 'sc'
    const lines: AgreementTextRun[][] = []
    let line: AgreementTextRun[] = []
    const append = (left: AgreementTextRun[], right: AgreementTextRun[]) => {
      const next = left.map(run => ({ ...run }))
      for (const run of right) {
        const last = next.at(-1)
        if (last?.font === run.font) last.text += run.text
        else next.push({ ...run })
      }
      for (const run of next) run.width = run.font.widthOfTextAtSize(run.text, size)
      return next
    }
    const flush = () => {
      while (line.length && !line.at(-1)!.text.trim()) line.pop()
      if (line.length) {
        const last = line.at(-1)!
        last.text = last.text.trimEnd()
        last.width = last.font.widthOfTextAtSize(last.text, size)
        lines.push(line)
      }
      line = []
    }
    for (const { segment } of words.segment(text)) {
      const token = /\s/u.test(segment) && !segment.trim() ? ' ' : segment
      let parts = [await runsFor(token, standard, cjkFont)]
      if (append([], parts[0]!).reduce((sum, run) => sum + run.width, 0) > width) {
        parts = []
        for (const { segment: character } of graphemes.segment(token)) parts.push(await runsFor(character, standard, cjkFont))
      }
      for (const part of parts) {
        if (!line.length && part.every(run => !run.text.trim())) continue
        const next = append(line, part)
        if (line.length && next.reduce((sum, run) => sum + run.width, 0) > width) {
          flush()
          if (part.every(run => !run.text.trim())) continue
          line = append([], part)
        } else line = next
      }
    }
    flush()
    return lines
  }
}

interface SignedCopyInput {
  original: Uint8Array<ArrayBuffer>
  fingerprint: string
  fields: AgreementField[]
  signatures: { signer: { key: string; name: string; role: 'guest' | 'host'; email?: string }; signed: z.infer<typeof signedSchema>; at: string }[]
  label: string
  fileName: string
  organizationName: string
  /** The booking's own clock, which the document's dates are read in. */
  timezone: string
  /** When the business sent it to sign; a listing's agreement was never sent. */
  sentAt: string | null
  completedAt: string
}

/** The document with every signature where it was placed and a closing page that records who signed, when and how. */
async function renderSignedAgreement(env: CloudflareEnv, input: SignedCopyInput): Promise<{ bytes: Uint8Array<ArrayBuffer>; fileName: string }> {
  const [{ PDFDocument, StandardFonts, rgb, degrees }, { default: fontkit }] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const SIGNATURE_COLOR = rgb(0.09, 0.09, 0.11)
  const { original, fingerprint, signatures } = input
  // The signed document's dates are the signing's, not the moment it was drawn.
  const pdf = await PDFDocument.load(original, { updateMetadata: false })
  pdf.setModificationDate(new Date(input.completedAt))
  pdf.registerFontkit(fontkit)
  const [script, regular, bold] = await Promise.all([pdf.embedFont(StandardFonts.TimesRomanItalic), pdf.embedFont(StandardFonts.Helvetica), pdf.embedFont(StandardFonts.HelveticaBold)])

  const layout = agreementTextLayout(env, pdf)

  const day = (at: string) => dateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: input.timezone }).format(new Date(at))
  for (const field of input.fields) {
    const page = pdf.getPage(field.page - 1)
    // Fields were placed on the page as a viewer shows it: its crop box, which need not start at the origin.
    const { x: left, y: bottom, width, height } = visiblePageBox(page)
    const angle = ((page.getRotation().angle % 360) + 360) % 360
    const sideways = angle === 90 || angle === 270
    const pageWidth = sideways ? height : width
    const pageHeight = sideways ? width : height
    const signature = signatures.find(({ signer }) => signer.key === field.signer_key)!
    const text = agreementFieldValue(field.kind, { ...signature.signer, signature: signature.signed.typed_name, date: day(signature.at), initials: signature.signed.initials })
    if (text === undefined) throw new Error(`Signed field ${field.kind} has no value`)
    const defaultFont = field.kind === 'signature' ? script : regular
    const runs = (await layout(text, defaultFont, 1)).flat()
    const box = { x: field.x * pageWidth, y: field.y * pageHeight, w: field.width * pageWidth, h: field.height * pageHeight }
    // One line, shrunk to the field's width, so a long name never runs below it.
    const tallest = Math.min(box.h * (field.kind === 'signature' ? 0.8 : 0.6), field.kind === 'signature' ? 28 : 12)
    // Padding scales with the field, so even a hairline field keeps a positive width to fit the text into.
    const pad = Math.min(2, box.w * 0.05)
    const size = Math.min(tallest, (box.w - 2 * pad) / Math.max(runs.reduce((sum, run) => sum + run.width, 0), 0.01))
    let across = box.x + pad
    const down = box.y + (box.h + size) / 2 - size * 0.2
    for (const run of runs) {
      const [x, y] = angle === 90 ? [down, across] : angle === 180 ? [width - across, down]
        : angle === 270 ? [width - down, height - across] : [across, height - down]
      page.drawText(run.text, { x: left + x, y: bottom + y, rotate: degrees(angle), size, font: run.font, color: SIGNATURE_COLOR })
      across += run.width * size
    }
  }
  // The signature record: what was signed, by whom, when and from where.
  let page = pdf.addPage([612, 792])
  let y = 740
  const line = async (text: string, size = 10, defaultFont = regular) => {
    for (const runs of await layout(text, defaultFont, size, 504)) {
      if (y - (size + 2) < 54) { page = pdf.addPage([612, 792]); y = 740 }
      let x = 54
      for (const run of runs) {
        page.drawText(run.text, { x, y, size, font: run.font, color: SIGNATURE_COLOR })
        x += run.width
      }
      y -= size + 2
    }
    y -= 6
  }
  await line('Signature record', 16, bold)
  await line(`${input.label} · ${input.fileName}`)
  await line(`Document fingerprint (SHA-256): ${fingerprint}`, 8)
  y -= 8
  for (const { signer, signed, at } of signatures) {
    await line(signer.role === 'host' ? `${signer.name}, for ${input.organizationName}` : `${signer.name} (guest)`, 11, bold)
    await line(`Signed as “${signed.typed_name}” on ${new Date(at).toUTCString()}`)
    await line(`Agreed to sign electronically. IP address ${signed.ip ?? 'not recorded'}.`, 9)
    y -= 6
  }
  if (input.sentAt) await line(`Sent ${new Date(input.sentAt).toUTCString()}. Completed ${new Date(input.completedAt).toUTCString()}.`, 9)
  await line('Signed through Blawby.', 9)
  const bytes = new Uint8Array(await pdf.save({ updateFieldAppearances: false }))
  return { bytes, fileName: input.fileName.replace(/\.pdf$/i, '') + '-signed.pdf' }
}

/** Who the business may ask to sign: the booking's guests in its conversation, and the business's own signer last. */
function availableSigners(booking: AgreementBooking, guests: SignerRow[], actor: AgreementActor): { key: string; name: string; role: 'guest' | 'host'; email?: string }[] {
  // A guest with an account signs as it; one who booked without one is invited by the email they booked with.
  return [
    ...guests.flatMap(guest => {
      if (guest.anonymous) {
        if (guest.user_id !== booking.bookingUserId) return []
        const email = guest.booked_email?.trim().toLowerCase()
        return email && guest.booked_name?.trim() ? [{ key: `email:${email}`, name: guest.booked_name.trim(), role: 'guest' as const, email }] : []
      }
      // Whoever booked signs under the guest's name given for the booking, not the account's.
      const name = guest.user_id === booking.bookingUserId ? booking.guestName : guest.name?.trim()
      return name ? [{ key: `user:${guest.user_id}`, name, role: 'guest' as const, ...(guest.email && (!booking.lease || guest.email_verified === 1) && { email: guest.email }) }] : []
    }),
    { key: `user:${actor.userId}`, name: actor.name, role: 'host' as const, email: actor.email.trim().toLowerCase() },
  ]
}
