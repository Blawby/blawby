import { negotiatePlatformLocale } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { listingGrantSql } from '~/server/domain/listing-access'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'
import { fileInput, paginationInputSchema, pageInfoObject, organizationTool, type McpToolDefinition } from './shared'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { HTTPError } from 'nitro'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import { assertResourceAccess, assertProductAccess, assertAssignedBookingAccess, assertRoleAllows, assignedMemberSql, roleAllows, memberAccessPrincipal } from '~/server/utils/member-access'
import { queryAll, queryFirst } from '~/server/db'
import { createSession, findBookableSession, listScheduleSessions, updateSession } from '~/server/utils/availability'
import { mcpPageInfo, mcpPageWindow, paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { bookingSearchSql, createMemberBooking } from '~/server/domain/product-bookings'
import { BOOKING_ENDS_SQL, BOOKING_STARTS_SQL, getGuestRequest, getThreadOperationalRecord, isBookingDay, type ThreadOperationalRecord, type ThreadPayload } from '~/server/domain/requests'
import { localDateAt } from '~/utils/timezone'
import { stayGuestFirstName } from '~/shared/bookings'
import { getStay, stayAccessFor, updateStay } from '~/server/domain/stays'
import { nightBookingFields, nightBookingMutation, nightBookingReceipt, stayDetail, stayTurnoverDetail } from './stays'
import { executeBookingStatus } from '~/server/domain/guest-threads/operations'
import { changeBooking } from '~/server/domain/guest-threads/booking-changes'
import { TIMED_BOOKING_FIELDS, updateTimedBooking } from '~/server/domain/bookings'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { NOT_HANDLED, requiredString, optionalString, resolveUserUploadedMediaFile, toolFileReference, type McpExecutorContext } from './execution'
import { MAX_AGREEMENT_BYTES, readBookingAgreement, sendAgreement } from '~/server/domain/agreements'
import { deleteDepositEntry, recordDepositEntry, setBookingDeposit } from '~/server/domain/deposit-changes'
import { readStayMoney, readUnpaid, sessionBalance } from '~/server/domain/unpaid'
import { generateAgreementFromTemplate } from '~/server/domain/agreement-templates'
import type { ConversationRow } from '~/server/domain/conversations'
import { BOOKING_STATUSES, isBookingComplete, type BookingStatus } from '~/shared/bookings'
import { formAnswerInputJsonSchema, formAnswerSnapshotsJsonSchema, formAnswerSnapshotsSchema } from '~/shared/form-questions'

const key = { type: 'string', minLength: 1, maxLength: 200, description: 'Reuse only to retry the identical call.' }
const version = { type: 'integer', minimum: 1, description: 'From get_product_booking.' }
const bookingId = { type: 'string', description: 'From list_product_bookings; not conversation_id.' }
const text = { type: 'string', minLength: 1 }
const nullableText = { type: ['string', 'null'] }
const guest = { type: 'object', properties: { name: text, email: text, phone: nullableText }, required: ['name', 'email'] }
const answersInput = formAnswerInputJsonSchema()
const questionsRevision = { type: 'string', description: 'Required with answers.' }
/** A stay's fields, and the member an upcoming consultation or experience is with. */
const bookingFields = { ...nightBookingFields, assigned_member_id: { type: 'string', description: 'From list_organization_members. A consultation needs a verified attorney with an approved public profile.' } }

const productKind = { type: 'string', enum: [...PRODUCT_KINDS], description: 'What was booked: an experience, legal consultation, restaurant table or place to stay.' }
/** A session booked with a deposit (#2179): its whole price, what was paid online and recorded, and the rest owed at the session. */
const sessionBalanceOutput = { type: ['object', 'null'], description: 'Null unless the booking was paid by a deposit and the member can read payments. Record what the guest pays at the session with record_stay_payment.', properties: {
  total_minor: { type: 'integer' }, currency: text, paid_minor: { type: 'integer', description: 'Net after refunds: the amount paid less what was refunded.' }, refunded_minor: { type: 'integer', description: 'Refunded. The amount paid is paid_minor plus this.' }, owed_minor: { type: 'integer' },
  payment_status: { type: ['string', 'null'], enum: ['unpaid', 'partial', 'paid', 'overpaid', null] },
  payments: { type: 'array', description: 'Money recorded outside Stripe toward the balance; ids for delete_stay_payment.', items: { type: 'object', properties: { id: text, amount_minor: { type: 'integer' }, method: text, paid_on: text, reference: nullableText }, required: ['id', 'amount_minor', 'method', 'paid_on', 'reference'] } },
}, required: ['total_minor', 'currency', 'paid_minor', 'refunded_minor', 'owed_minor', 'payment_status', 'payments'] } as const
const record = { type: 'object', properties: { id: text, kind: { type: 'string', enum: ['booking'] }, status: { type: 'string', enum: [...BOOKING_STATUSES] }, party_size: { type: 'integer', minimum: 1 }, starts_at: text, ends_at: text, timezone: text, assigned_member_id: nullableText, location_id: nullableText, product_id: nullableText, product_kind: productKind, product_name: nullableText }, required: ['id', 'kind', 'status', 'party_size', 'starts_at', 'ends_at', 'timezone', 'assigned_member_id', 'location_id', 'product_id', 'product_kind', 'product_name'] }
const booking = { type: 'object', properties: { booking_id: text, conversation_id: nullableText, product_id: text, product_kind: productKind, product_variant_id: nullableText, product_session_id: { ...nullableText, description: 'The session a slot booking holds; null for a stay, which holds nights.' }, unit: { type: 'string', enum: ['slot', 'nights'], description: 'What the booking holds: a session\'s places (slot) or a home\'s nights (nights).' }, status: { type: 'string', enum: [...BOOKING_STATUSES] }, is_complete: { type: 'boolean' }, party_size: { type: 'integer' }, version, updated_at: text, assigned_member_id: nullableText, location_id: nullableText, starts_at: text, ends_at: text, timezone: text, guest: { type: ['object', 'null'], properties: { name: nullableText }, required: ['name'], additionalProperties: false }, provenance: { type: ['object', 'null'], properties: { source: text, external_reference: nullableText, guest_acknowledgement: { type: 'boolean' } }, required: ['source', 'external_reference', 'guest_acknowledgement'] } }, required: ['booking_id', 'conversation_id', 'product_id', 'product_kind', 'product_variant_id', 'product_session_id', 'unit', 'status', 'is_complete', 'party_size', 'version', 'updated_at', 'assigned_member_id', 'location_id', 'starts_at', 'ends_at', 'timezone', 'guest', 'provenance'] }
const session = { type: 'object', properties: { id: text, organization_id: text, product_id: text, location_id: nullableText, timezone: text, starts_at: text, ends_at: text, updated_at: nullableText, capacity: { type: ['integer', 'null'] }, status: text, claimed: { type: 'integer' }, remaining: { type: ['integer', 'null'] }, is_full: { type: 'boolean' } }, required: ['id', 'organization_id', 'product_id', 'location_id', 'starts_at', 'ends_at', 'timezone', 'capacity', 'status', 'claimed', 'remaining', 'is_full', 'updated_at'] }
const operationResult = { type: 'object', properties: { ok: { const: true }, status: { const: 200 }, conversation_id: text, record, available_actions: { type: 'array', items: text }, thread: { type: 'object', properties: { id: text, kind: { type: 'string', enum: ['booking'] } }, required: ['id', 'kind'] } }, required: ['ok', 'status', 'conversation_id', 'record', 'available_actions', 'thread'] }
const nightsCancelResult = { type: 'object', properties: { booking_id: text, unit: { const: 'nights' }, status: { const: 'cancelled' }, version: { type: 'integer' }, cancelled_at: text, cancellation_reason: nullableText }, required: ['booking_id', 'unit', 'status', 'version', 'cancelled_at', 'cancellation_reason'], additionalProperties: false }
const changeResult = { type: 'object', properties: { success: { const: true }, conversation_id: text, change_status: { type: 'string', enum: ['awaiting_guest_acceptance', 'accepted', 'declined', 'moved'] }, record }, required: ['success', 'conversation_id', 'change_status', 'record'] }

function mcpBookingRecord(record: ThreadOperationalRecord) {
  const { id, status, party_size, starts_at, ends_at, timezone, assigned_member_id, location_id, product_id, product_kind, product_name } = record
  return { id, kind: 'booking' as const, status, party_size, starts_at, ends_at, timezone, assigned_member_id, location_id, product_id, product_kind, product_name }
}

function mcpBookingProvenance(provenance: ThreadPayload['provenance'] | null) {
  return provenance ? { source: provenance.source, external_reference: provenance.external_reference, guest_acknowledgement: provenance.guest_acknowledgement } : null
}

const depositOutput = { type: ['object', 'null'], description: 'The booking’s refundable deposit: what the business asks for (required_minor), holds now and owes back (held_minor), the part never owed back (nonrefundable_minor), what a refund is returning (returning_minor), returned and kept, and each entry; method blawby_payment was paid or refunded through Blawby. A cancelled booking asks for none, and what is held is to be returned.' }
const depositEntryKinds = ['received', 'returned', 'withheld']
const unpaidItem = { type: 'object', properties: {
  reason: { type: 'string', enum: ['rent', 'balance', 'deposit'] }, label: { ...text, description: 'What it is for: "Rent for Dec 1 – Jan 1", "Balance", or the deposit’s label (Security deposit, Retainer in trust).' },
  period_start: { ...nullableText, description: 'For rent, the month’s first night (YYYY-MM-DD).' }, period_end: { ...nullableText, description: 'For rent, the next month’s first night or checkout.' },
  owed_minor: { type: 'integer', minimum: 1 }, owed_since: { ...text, description: 'The local day it fell due (YYYY-MM-DD).' },
}, required: ['reason', 'label', 'period_start', 'period_end', 'owed_minor', 'owed_since'] }
const unpaidBooking = { type: 'object', properties: {
  booking_id: text, unit: { type: 'string', enum: ['nights', 'slot'] }, conversation_id: nullableText, guest_name: nullableText, product_id: text, product_kind: productKind, product_name: text,
  location_id: nullableText, location_title: nullableText, currency: text, owed_minor: { type: 'integer', minimum: 1, description: 'Everything owed now, in the smallest unit of currency.' },
  owed_since: { ...text, description: 'The local day the oldest of it fell due (YYYY-MM-DD).' },
  money_requested: { type: ['object', 'null'], description: 'The unpaid request, if any.', properties: { amount_minor: { type: 'integer' }, sent_at: text }, required: ['amount_minor', 'sent_at'] }, items: { type: 'array', items: unpaidItem },
}, required: ['booking_id', 'unit', 'conversation_id', 'guest_name', 'product_id', 'product_kind', 'product_name', 'location_id', 'location_title', 'currency', 'owed_minor', 'owed_since', 'money_requested', 'items'] }

export const BOOKINGS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'create_product_session', domain: 'bookings', minimumRole: 'member', description: 'Add a dated session at a location to a bookable offering. Not for tables, which follow opening hours, or online offerings, which follow their provider’s hours.',
    inputSchema: { product_id: text, location_id: { ...text, description: 'Session location.' }, starts_at: { type: 'string', format: 'date-time' }, ends_at: { type: 'string', format: 'date-time' }, capacity: { type: ['integer', 'null'], minimum: 0 }, idempotency_key: key }, required: ['product_id', 'location_id', 'starts_at', 'ends_at', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { sessions: { type: 'array', items: session, minItems: 1 } }, required: ['sessions'] },
  }),
  organizationTool({ name: 'update_product_session', domain: 'bookings', minimumRole: 'member', description: 'Change one session’s time, places or status. Its time can’t change once booked; use request_product_booking_change. Table seatings follow the location’s hours.',
    inputSchema: { anyOf: [{ required: ['starts_at'] }, { required: ['ends_at'] }, { required: ['capacity'] }, { required: ['status'] }], product_id: text, product_session_id: text, updated_at: { ...nullableText, description: 'From list_product_booking_sessions; null for a recurring time with no change or booking.' }, starts_at: { type: 'string', format: 'date-time' }, ends_at: { type: 'string', format: 'date-time' }, capacity: { type: ['integer', 'null'], minimum: 0 }, status: { type: 'string', enum: ['scheduled', 'cancelled'] } }, required: ['product_id', 'product_session_id', 'updated_at'],
    outputSchema: { type: 'object', properties: { session }, required: ['session'] },
  }),

  organizationTool({ name: 'list_product_booking_sessions', outputSchema: { type: 'object', properties: { sessions: { type: 'array', items: session }, page_info: pageInfoObject }, required: ['sessions', 'page_info'] }, domain: 'bookings', minimumRole: 'member', description: 'List an offering’s bookable times and remaining places. Their session IDs are used to book or move a booking.',
    inputSchema: { product_id: { type: 'string' }, from: { type: 'string', description: 'Inclusive ISO UTC instant.' }, to: { type: 'string', description: 'Exclusive ISO UTC instant.' }, ...paginationInputSchema }, required: ['product_id', 'from', 'to'],
  }),
  organizationTool({ name: 'list_product_bookings', outputSchema: { type: 'object', properties: { bookings: { type: 'array', items: booking }, page_info: pageInfoObject }, required: ['bookings', 'page_info'] }, domain: 'bookings', minimumRole: 'member', description: 'List bookings and stays with their IDs and versions. Guest contact details are in get_product_booking.',
    inputSchema: { unit: { type: 'string', enum: ['slot', 'nights'] }, assigned_member_id: {type: 'string'}, location_id: { type: ['string', 'null'] }, product_id: { type: 'string' }, status: { type: 'string', enum: ['pending', 'confirmed', 'completed', 'cancelled'] }, q: { type: 'string', minLength: 1, maxLength: 200, description: 'All dates; every word must match the guest, code or offering.' }, from: { type: 'string', description: 'Inclusive session start instant.' }, to: { type: 'string', description: 'Exclusive session start instant.' }, ...paginationInputSchema },
  }),
  organizationTool({ name: 'create_product_booking', outputSchema: { type: 'object', anyOf: [
    { type: 'object', properties: { success: { const: true }, booking_id: text, conversation_id: text, status: { type: 'string', enum: [...BOOKING_STATUSES] }, replayed: { type: 'boolean' }, http_status: { type: 'integer', minimum: 200, maximum: 299 } }, required: ['success', 'booking_id', 'conversation_id', 'status', 'http_status'] },
    { ...nightBookingReceipt, properties: { ...nightBookingReceipt.properties, success: { const: true } }, required: [...nightBookingReceipt.required, 'success'] },
  ] }, domain: 'bookings', minimumRole: 'member', description: 'Book a guest into a session (session ID from list_product_booking_sessions) or record a direct stay with its dates, guests, and total or, from 28 nights, monthly rent. A booking that must be paid online needs the dashboard.',
    inputSchema: {
      ...nightBookingFields,
      guest_email: { type: 'string', format: 'email', maxLength: 254, description: 'Their real address, never a placeholder. Sessions need it; a stay may omit it, but then they can’t be messaged.' },
      product_id: { type: 'string', description: 'Offering or home ID from list_products.' }, product_session_id: { type: 'string', description: 'From list_product_booking_sessions.' }, product_variant_id: text,
      party_size: { type: 'integer', minimum: 1, maximum: 99 }, notes: { type: 'string', maxLength: 1000 },
      answers: answersInput, questions_revision: questionsRevision, locale: { type: 'string', description: 'Confirmation language; defaults to the website’s.' },
      idempotency_key: key, source: { type: 'string', minLength: 1, maxLength: 100, description: 'Sessions: such as operator.' },
      external_reference: { type: 'string', maxLength: 200 }, guest_acknowledgement: { type: 'boolean', description: 'Send the session confirmation.' },
      overbooking: { type: 'boolean', description: 'Only after STAY_OVERLAP, when the user chose to add the stay anyway.' },
      oneOf: [
        { required: ['product_session_id', 'party_size', 'source', 'guest_acknowledgement', 'guest_email'], not: { required: ['check_in_date'] } },
        { required: ['check_in_date', 'check_out_date', 'adults'], anyOf: [{ required: ['total_minor'] }, { required: ['monthly_rate_minor'], properties: { monthly_rate_minor: { type: 'integer' } } }], not: { required: ['product_session_id'] } },
      ],
    }, required: ['product_id', 'guest_name', 'idempotency_key'],
  }),
  organizationTool({ name: 'get_product_booking', outputSchema: { type: 'object', anyOf: [
    { type: 'object', properties: { booking_id: text, unit: { const: 'slot' }, conversation_id: text, version, updated_at: text, guest, answers: formAnswerSnapshotsJsonSchema(), provenance: booking.properties.provenance, record, balance: sessionBalanceOutput, agreement: { type: ['object', 'null'], description: 'The booking’s agreement: its document, who signed and when, and what is still waiting.' }, deposit: depositOutput, agreement_signers: { type: 'array', description: 'Who the business may ask to sign, as keys for send_booking_agreement.', items: { type: 'object', properties: { key: text, name: text, role: { type: 'string', enum: ['guest', 'host'] } }, required: ['key', 'name', 'role'] } } }, required: ['booking_id', 'unit', 'conversation_id', 'version', 'updated_at', 'guest', 'answers', 'provenance', 'record'] },
    { type: 'object', description: 'A stay: its guest, nights, payments and version, or, for a member who looks after the home, its turnover.', properties: { booking_id: text, unit: { const: 'nights' }, record: { anyOf: [stayDetail, stayTurnoverDetail] }, agreement: { type: ['object', 'null'], description: 'The booking’s agreement: its document, who signed and when, and what is still waiting.' }, deposit: depositOutput, agreement_signers: { type: 'array', description: 'Who the business may ask to sign, as keys for send_booking_agreement.', items: { type: 'object', properties: { key: text, name: text, role: { type: 'string', enum: ['guest', 'host'] } }, required: ['key', 'name', 'role'] } } }, required: ['booking_id', 'unit', 'record'], additionalProperties: false },
  ] }, domain: 'bookings', minimumRole: 'member', description: 'Read one booking or stay: guest, answers, payments, status, and the version that changes need.', inputSchema: { booking_id: bookingId }, required: ['booking_id'],
  }),
  ...([
    ['confirm', 'Confirm a pending booking and email the guest. Collects no payment.'],
    ['reject', 'Decline a pending booking and email the guest. If a refund is due, nothing changes and a dashboard URL is returned.'],
    ['cancel', 'Cancel a booking or host-entered stay and tell the guest. Stays from a channel are cancelled on that channel. If a refund is due, nothing changes and a dashboard URL is returned.'],
  ] as const).map(([action, purpose]) => organizationTool({
    name: `${action}_product_booking`, outputSchema: action === 'cancel' ? { type: 'object', anyOf: [operationResult, nightsCancelResult] } : operationResult, domain: 'bookings', minimumRole: 'member', description: purpose,
    inputSchema: { booking_id: bookingId, idempotency_key: key, version, ...(action === 'cancel' ? { reason: { type: 'string', maxLength: 500, description: 'Stays only: why.' } } : {}) }, required: ['booking_id', 'version', 'idempotency_key'],
  })),
  organizationTool({ name: 'request_product_booking_change', outputSchema: { type: 'object', anyOf: [changeResult, nightBookingReceipt] }, domain: 'bookings', minimumRole: 'member',
    description: 'Propose a new session or party size by email; nothing changes until the guest accepts, and legal consultations always need that. apply: true moves it now. For a stay, send the new dates with apply: true.',
    inputSchema: { booking_id: bookingId, product_session_id: text, product_id: text, party_size: { type: 'integer', minimum: 1, maximum: 99 }, version,
      apply: { type: 'boolean' }, idempotency_key: key, anyOf: [{ required: ['product_session_id'] }, { required: ['product_id', 'apply'], properties: { apply: { const: true } } }] },
    required: ['booking_id', 'version', 'idempotency_key'],
  }),
  organizationTool({ name: 'send_booking_agreement', domain: 'bookings', minimumRole: 'member',
    description: 'Email a booking’s guests a PDF to sign, such as a lease or waiver, with signature and date fields placed on its pages. The business signs last.',
    inputSchema: {
      anyOf: [{ required: ['file', 'fields'] }, { required: ['from_template'], properties: { from_template: { const: true } } }],
      booking_id: bookingId, file: fileInput,
      from_template: { type: 'boolean', description: 'Fills the listing’s own template instead of a file, with signature lines placed.' },
      signers: { type: 'array', minItems: 1, items: { type: 'object', properties: { key: text, name: text, role: { type: 'string', enum: ['guest', 'host'] } }, required: ['key', 'name', 'role'] } },
      fields: { type: 'array', minItems: 1, items: { type: 'object', properties: {
        signer_key: text, kind: { type: 'string', enum: ['signature', 'date'] }, page: { type: 'integer', minimum: 1 },
        x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, width: { type: 'number', exclusiveMinimum: 0, maximum: 1 }, height: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
      }, required: ['signer_key', 'kind', 'page', 'x', 'y', 'width', 'height'] } },
    },
    required: ['booking_id', 'signers'], fileParams: ['file'],
    outputSchema: { type: 'object', properties: { sent: { const: true }, agreement: { type: ['object', 'null'] } }, required: ['sent', 'agreement'] },
  }),
  organizationTool({ name: 'set_booking_deposit', domain: 'bookings', minimumRole: 'admin',
    description: 'Set the deposit or retainer a booking asks for, or null for none. The deposit is separate from the booking price. The nonrefundable portion becomes revenue when received. An unpaid request for the deposit is replaced: the guest is messaged a new link, or their saved payment method is charged the new amount, at once if the stay has begun.',
    inputSchema: { booking_id: bookingId, deposit_minor: { type: ['integer', 'null'], minimum: 1, description: 'Minor units, or null.' },
      deposit_nonrefundable_minor: { type: ['integer', 'null'], minimum: 1, description: 'The part of it the lease says is never returned. Omit to leave as is.' } },
    required: ['booking_id', 'deposit_minor'], outputSchema: { type: 'object', properties: { deposit: depositOutput }, required: ['deposit'] },
  }),
  organizationTool({ name: 'record_booking_deposit', domain: 'bookings', minimumRole: 'admin',
    description: 'Record a deposit received, returned, or withheld (kept, with the reason in note). Does not itself move the amount recorded; withheld becomes revenue. Money received changes what is still asked for. An unpaid request for the deposit is replaced: the guest is messaged a new link, or their saved payment method is charged the new amount, at once if the stay has begun. A deposit paid through Blawby is refunded from its dashboard page.',
    inputSchema: {
      // Money that moved names how; money kept names why.
      allOf: [{ if: { properties: { kind: { const: 'withheld' } } }, then: { required: ['note'] }, else: { required: ['method'] } }],
      booking_id: bookingId, kind: { type: 'string', enum: depositEntryKinds }, amount_minor: { type: 'integer', minimum: 1 },
      method: { type: 'string', enum: ['cash', 'bank_transfer', 'card_external', 'other'], description: 'How the money moved; ignored for withheld.' },
      paid_on: { type: 'string', description: 'YYYY-MM-DD' }, reference: text, note: { ...text, description: 'Required for withheld: what it was kept for.' }, idempotency_key: key,
    },
    required: ['booking_id', 'kind', 'amount_minor', 'paid_on', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { deposit: depositOutput, entry: { type: 'object' } }, required: ['deposit', 'entry'] },
  }),
  organizationTool({ name: 'delete_booking_deposit_entry', domain: 'bookings', minimumRole: 'admin',
    description: 'Remove a deposit entry recorded by mistake. An unpaid request for the deposit is replaced: the guest is messaged a new link, or their saved payment method is charged the new amount, at once if the stay has begun.',
    inputSchema: { booking_id: bookingId, entry_id: { ...text, description: 'From get_product_booking deposit.entries.' } },
    required: ['booking_id', 'entry_id'], outputSchema: { type: 'object', properties: { deposit: depositOutput }, required: ['deposit'] },
  }),
  organizationTool({ name: 'list_unpaid_bookings', domain: 'bookings', minimumRole: 'admin',
    description: 'List bookings that owe money, oldest first: rent past due, stays begun with a balance, deposits not received. Ask with request_money, or in the booking’s conversation.',
    inputSchema: {}, required: [],
    outputSchema: { type: 'object', properties: { bookings: { type: 'array', items: unpaidBooking } }, required: ['bookings'] },
  }),
  organizationTool({ name: 'update_product_booking', outputSchema: { type: 'object', anyOf: [nightBookingReceipt,
    { type: 'object', properties: { booking_id: text, unit: { const: 'slot' }, version, private_notes: nullableText, assigned_member_id: nullableText }, required: ['booking_id', 'unit', 'version', 'private_notes', 'assigned_member_id'] }] }, domain: 'bookings', minimumRole: 'member',
    description: 'Edit a booking’s private notes, give an upcoming consultation or experience to another member, or edit a host-entered stay’s dates, party, guest, total or monthly rate. When dates change, a monthly-rate total follows and a fixed total stays: extension.amount_minor is what the added nights cost (null: no price set), so ask the user before sending a new total_minor.',
    inputSchema: { booking_id: bookingId, version, ...bookingFields, overbooking: { type: 'boolean', description: 'Only after STAY_OVERLAP, when the user chose to add the stay anyway.' }, anyOf: Object.keys(bookingFields).map(field => ({ required: [field] })) },
    required: ['booking_id', 'version'],
  }),
]

export async function handleBookingsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { organization, args, toolName, event } = ctx
  const { db, env, organizationId } = organization
  const principal = memberAccessPrincipal(organization.membership, { env })
  const managesBookings = await roleAllows({ ...principal, permissions: { operations: ['update'] } })
  // The caller's application language, as the dashboard reads it; a call with no request speaks the business's language.
  const callerLocale = async () => event ? applicationLocale(event) : negotiatePlatformLocale(await getSourceLocale(db, organizationId))
  if (toolName === 'create_product_session' || toolName === 'update_product_session') {
    const productId = requiredString(args, 'product_id')
    await assertProductAccess(db, { ...principal, productId })
    if (toolName === 'update_product_session') {
      const sessionId = requiredString(args, 'product_session_id')
      const current = await queryFirst<{ id: string; location_id: string | null }>(db, 'SELECT id, location_id FROM product_sessions WHERE organization_id=? AND product_id=? AND id=?', [organizationId, productId, sessionId])
        ?? await findBookableSession(db, { organizationId, productId, sessionId }, 'editor')
      if (!current) throw new HTTPError({ statusCode: 404, statusMessage: 'Session not found for this offering' })
      if (managesBookings) await assertResourceAccess(db, { ...principal, resourceLocationId: current.location_id })
      return { session: await updateSession(db, { env, organizationId, productId, sessionId, actorId: organization.userId, expectedUpdatedAt: args.updated_at === null ? null : requiredString(args, 'updated_at'), startsAt: optionalString(args, 'starts_at') ?? undefined, endsAt: optionalString(args, 'ends_at') ?? undefined, capacity: args.capacity as number | null | undefined, status: args.status as 'scheduled' | 'cancelled' | undefined }) }
    }
    const locationId = requiredString(args, 'location_id')
    if (managesBookings) await assertResourceAccess(db, { ...principal, resourceLocationId: locationId })
    return { sessions: await createSession(db, { env, organizationId, productId, locationId, actorId: organization.userId, startsAt: requiredString(args, 'starts_at'), endsAt: requiredString(args, 'ends_at'), capacity: args.capacity as number | null | undefined, idempotencyKey: requiredString(args, 'idempotency_key') }) }
  }

  if (toolName === 'list_product_booking_sessions') {
    const from = requiredString(args, 'from')
    const to = requiredString(args, 'to')
    const start = Date.parse(from), end = Date.parse(to)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new HTTPError({ statusCode: 400, message: 'A valid date range with to after from is required' })
    const productId = requiredString(args, 'product_id')
    await assertProductAccess(db, { ...principal, productId })
    const product = await queryFirst(db, 'SELECT id FROM products WHERE id = ? AND organization_id = ?', [productId, organizationId])
    if (!product) {
      throw new HTTPError({
        statusCode: 404,
        message: `Product '${productId}' not found in this organization. Call list_products to inspect valid offerings.`,
        data: { code: 'PRODUCT_NOT_FOUND', product_id: productId, hint: 'Call list_products to inspect valid offerings.' },
      })
    }
    const range = { env, organizationId, productId, fromInstant: new Date(start).toISOString(), toInstant: new Date(end).toISOString() }
    const sessions = await listScheduleSessions(db, range)
    const page = paginateMcpCollection(sessions, args, { resource: `booking-sessions:${organizationId}:${productId}:${from}:${to}` })
    return { sessions: page.items, page_info: page.page_info }
  }
  if (toolName === 'list_product_bookings') {
    const assignee = bookingAssignedMemberSql('b', 'c.assigned_member_id', 'p.kind')
    const filters: string[] = ['b.organization_id = ?']
    const params: Array<string | number | null> = [organizationId]
    if (!managesBookings) {
      const assigned = await roleAllows({ ...principal, permissions: { operations: ['assigned'] } })
      const listing = await roleAllows({ ...principal, permissions: { operations: ['listing_reply'] } })
      const scopes = [
        ...(assigned ? [assignedMemberSql('b', '?', assignee)] : []),
        ...(listing ? [listingGrantSql('b.organization_id', 'b.product_id', '?', 'details')] : []),
      ]
      filters.push(scopes.length ? `(${scopes.join(' OR ')})` : '0')
      if (assigned) params.push(organization.userId)
      if (listing) params.push(principal.memberId)
    }
    for (const [argument, column] of [['assigned_member_id', assignee], ['product_id', 'b.product_id']] as const) {
      if (typeof args[argument] === 'string') { filters.push(`${column} = ?`); params.push(args[argument] as string) }
    }
    if (args.status === 'completed') filters.push(`b.status = 'confirmed' AND ${BOOKING_ENDS_SQL('b')} < strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    else if (typeof args.status === 'string') {
      filters.push('b.status = ?'); params.push(args.status)
      if (args.status === 'confirmed') filters.push(`${BOOKING_ENDS_SQL('b')} >= strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    }
    if (Object.hasOwn(args, 'location_id')) { filters.push('b.location_id IS ?'); params.push(args.location_id as string | null) }
    for (const [argument, operator] of [['from', '>='], ['to', '<']] as const) {
      if (args[argument] !== undefined) {
        const instant = new Date(requiredString(args, argument))
        if (!Number.isFinite(instant.getTime())) throw new HTTPError({ statusCode: 400, message: `${argument} must be an ISO instant` })
        filters.push(`${BOOKING_STARTS_SQL('b')} ${operator} ?`); params.push(instant.toISOString())
      }
    }
    if (args.unit === 'slot' || args.unit === 'nights') filters.push(`b.product_session_id IS ${args.unit === 'slot' ? 'NOT ' : ''}NULL`)
    const q = optionalString(args, 'q')
    const search = q ? bookingSearchSql(q, organizationId) : null
    if (search) filters.push('b.rowid = found.id')
    const resource = { resource: `product-bookings:${JSON.stringify({ filters, params, q })}` }
    const window = mcpPageWindow(args, resource)
    const rows = await queryAll<Record<string, unknown> & { status: BookingStatus; ends_at: string; guest_json: string | null; provenance_json: string | null }>(db, `SELECT b.id AS booking_id, r.id AS conversation_id, b.product_id, p.kind AS product_kind, b.product_variant_id, b.product_session_id, CASE WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS unit, b.status, b.party_size, b.user_id, b.version, b.updated_at, ${assignee} AS assigned_member_id, b.location_id, b.starts_at, b.ends_at, b.timezone, json_extract(r.payload_json, '$.guest') AS guest_json, json_extract(r.payload_json, '$.provenance') AS provenance_json FROM ${search ? `(${search.sql}) found CROSS JOIN ` : ''}bookings b JOIN product_booking_configs c ON c.product_id = b.product_id AND c.organization_id = b.organization_id JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id LEFT JOIN product_stay_configs sc ON sc.organization_id = b.organization_id AND sc.product_id = b.product_id LEFT JOIN conversations r ON r.booking_id = b.id AND r.organization_id = b.organization_id AND r.kind = 'booking' WHERE ${filters.join(' AND ')} ORDER BY b.starts_at DESC, b.id LIMIT ? OFFSET ?`, [...search?.params ?? [], ...params, window.limit + 1, window.offset])
    const now = new Date().toISOString()
    const bookings = rows.slice(0, window.limit).map(({ guest_json, provenance_json, user_id: _userId, ...booking }) => {
      const guest = guest_json === null ? null : JSON.parse(guest_json) as ThreadPayload['guest']
      // A member reads a stay's guest by first name, as its turnover names them.
      const name = guest === null ? null : booking.unit === 'nights' && !managesBookings ? stayGuestFirstName(guest.name) : guest.name
      // A checkout stored as its day alone is complete once that day has passed where the home is.
      const complete = isBookingDay(booking.ends_at) ? booking.status === 'confirmed' && booking.ends_at < localDateAt(new Date(now), String(booking.timezone)) : isBookingComplete(booking, now)
      return { ...booking, is_complete: complete,
        guest: guest === null ? null : { name }, provenance: mcpBookingProvenance(provenance_json === null ? null : JSON.parse(provenance_json)) }
    })
    return { bookings, page_info: mcpPageInfo(window, bookings.length, rows.length > window.limit, resource) }
  }
  if (toolName === 'create_product_booking') {
    if (!event) throw new HTTPError({ statusCode: 500, message: 'Booking creation requires the request context' })
    const result = await createMemberBooking(event, {
      principal, productId: requiredString(args, 'product_id'), body: args, financialWritesAllowed: false,
      operator: { idempotencyKey: requiredString(args, 'idempotency_key'), source: optionalString(args, 'source') ?? 'operator',
        externalReference: optionalString(args, 'external_reference') ?? null, guestAcknowledgement: args.guest_acknowledgement === true },
    })
    if (result.kind === 'stay') return { success: true, ...nightBookingMutation(result.stay) }
    return renderStructuredResponse({ success: result.status < 400, ...result.body, http_status: result.status }, undefined, undefined, result.status >= 400)
  }
  // The member's own name signs for the business; the agreement reads as the member reads it.
  const agreementActor = async () => {
    const actorRow = await queryFirst<{ name: string }>(db, 'SELECT name FROM user WHERE id = ?', [organization.userId])
    if (!actorRow) throw new HTTPError({ statusCode: 401, message: 'The signed-in account was not found' })
    return { userId: organization.userId, name: actorRow.name }
  }
  if (toolName === 'list_unpaid_bookings') return readUnpaid(db, principal)
  if (toolName === 'set_booking_deposit' || toolName === 'record_booking_deposit' || toolName === 'delete_booking_deposit_entry') {
    await assertRoleAllows({ ...principal, permissions: { payments: ['refund'] } })
    const id = requiredString(args, 'booking_id')
    const actor = { organizationId, actorId: organization.userId }
    if (toolName === 'set_booking_deposit') return { deposit: await setBookingDeposit(db, env, actor, id, args) }
    if (toolName === 'record_booking_deposit') return await recordDepositEntry(db, env, actor, id, args)
    return { deposit: await deleteDepositEntry(db, env, actor, id, requiredString(args, 'entry_id')) }
  }
  if (toolName === 'send_booking_agreement') {
    const id = requiredString(args, 'booking_id')
    await assertAssignedBookingAccess(db, { ...principal, bookingId: id, action: 'update' })
    const conversation = await queryFirst<ConversationRow>(db, "SELECT * FROM conversations WHERE booking_id = ? AND organization_id = ? AND kind = 'booking'", [id, organizationId])
    if (!conversation) throw new HTTPError({ statusCode: 404, message: 'This booking has no guest conversation to send the document in' })
    const actor = await agreementActor()
    const signers = Array.isArray(args.signers) ? args.signers : []
    let sent: { messageId: string }
    if (args.from_template === true) {
      const filled = await generateAgreementFromTemplate(env, conversation, actor, signers)
      sent = await sendAgreement(env, conversation, actor, { file: new File([new Uint8Array(filled.bytes)], filled.file_name, { type: 'application/pdf' }), signers, fields: filled.fields })
    } else {
      const resolved = await resolveUserUploadedMediaFile(toolFileReference(args.file, 'file'), MAX_AGREEMENT_BYTES)
      if (resolved.contentType !== 'application/pdf') throw new HTTPError({ statusCode: 415, message: 'Attach a PDF' })
      sent = await sendAgreement(env, conversation, actor, {
        file: new File([resolved.buffer], resolved.filename, { type: 'application/pdf' }),
        signers, fields: Array.isArray(args.fields) ? args.fields : [],
      })
    }
    // The agreement read back is the one this call sent; a later send in between is reported, not shown as this one.
    const { agreement } = await readBookingAgreement(env, conversation, { userId: organization.userId, verifiedEmail: null, canManage: true, guest: false }, actor)
    if (agreement?.document_id !== sent.messageId) throw new HTTPError({ statusCode: 409, message: 'Another document was sent for this booking before this one could be read back', data: { code: 'AGREEMENT_CHANGED', field: 'booking_id' } })
    return { sent: true, agreement }
  }
  const statusActions: Record<string, 'confirm' | 'reject' | 'cancel'> = {
    confirm_product_booking: 'confirm', reject_product_booking: 'reject', cancel_product_booking: 'cancel',
  }
  const action = statusActions[toolName]
  if (!action && !['get_product_booking', 'request_product_booking_change', 'update_product_booking'].includes(toolName)) return NOT_HANDLED
  const id = requiredString(args, 'booking_id')
  await assertAssignedBookingAccess(db, { ...principal, bookingId: id, action: toolName === 'get_product_booking' ? 'read' : 'update' })
  const row = await queryFirst<{ conversation_id: string; version: number; updated_at: string; answers: string; unit: 'slot' | 'nights' }>(db, `SELECT c.id AS conversation_id,
    b.version, b.updated_at, b.answers, CASE WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS unit
    FROM bookings b JOIN conversations c ON c.booking_id=b.id AND c.organization_id=b.organization_id AND c.kind='booking'
    WHERE b.id=? AND b.organization_id=?`, [id, organizationId])
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found in this organization' })
  const access = row.unit === 'nights' ? await stayAccessFor(principal) : undefined
  // A stay whose check-out moved later reports what the added nights are worth to whoever reads payments.
  const stayReceipt = async ({ extension, ...stay }: Awaited<ReturnType<typeof updateStay>>) =>
    nightBookingMutation(stay, extension && await roleAllows({ ...principal, permissions: { payments: ['read'] } }) ? extension : undefined)
  if (toolName === 'update_product_booking') {
    const { booking_id: _bookingId, ...patch } = args
    if (access) return stayReceipt(await updateStay(db, env, access, id, { ...patch, version: args.version }, await callerLocale()))
    if (Object.keys(patch).some(field => !TIMED_BOOKING_FIELDS.includes(field))) throw new HTTPError({ statusCode: 422, message: 'Use request_product_booking_change to update a timed booking' })
    const booking = await updateTimedBooking(db, env, { organizationId, bookingId: id, principal }, patch)
    await publishConversationEvent(env, db, { conversationId: row.conversation_id, type: 'MESSAGE_UPDATE' })
    return { ...booking, unit: 'slot' }
  }
  // A booking's agreement is the business's and its guests'; a member who only turns over the home does not read it.
  const agreementFields = async () => {
    if (access && !access.manage) return {}
    const canManage = await assertAssignedBookingAccess(db, { ...principal, bookingId: id, action: 'update' }).then(() => true, (error: unknown) => {
      if (error instanceof HTTPError && error.statusCode === 404) return false
      throw error
    })
    const read = await readBookingAgreement(env, { id: row.conversation_id, organization_id: organizationId, booking_id: id, kind: 'booking' },
      { userId: organization.userId, verifiedEmail: null, canManage, guest: false }, await agreementActor())
    return { agreement: read.agreement, deposit: read.deposit, ...(read.available_signers ? { agreement_signers: read.available_signers } : {}) }
  }
  if (access && toolName === 'get_product_booking') return { booking_id: id, unit: 'nights', record: await getStay(db, access, id), ...await agreementFields() }
  const thread = await getGuestRequest(db, row.conversation_id, organizationId, 'booking')
  if (!thread || thread.kind !== 'booking') {
    throw new HTTPError({
      statusCode: 404,
      message: `Booking thread '${row.conversation_id}' not found for booking '${id}'`,
      data: { code: 'THREAD_NOT_FOUND', conversation_id: row.conversation_id, booking_id: id },
    })
  }
  let operationalRecord = await getThreadOperationalRecord(db, thread.id)
  if (!operationalRecord || operationalRecord.id !== id || operationalRecord.organization_id !== organizationId) {
    throw new HTTPError({
      statusCode: 404,
      message: `Operational record '${id}' not found in this organization`,
      data: { code: 'RECORD_NOT_FOUND', booking_id: id },
    })
  }
  if (toolName === 'get_product_booking') {
    // A deposit booking's balance is payment information: a member who cannot read payments gets none.
    const bookingBalance = async () => {
      if (!await roleAllows({ ...principal, permissions: { payments: ['read'] } })) return null
      const facts = await readStayMoney(db, organizationId, id)
      return facts ? sessionBalance(facts) : null
    }
    const provenance = thread.payload.provenance
    return { booking_id: id, unit: row.unit, conversation_id: thread.id, version: row.version, updated_at: row.updated_at, guest: thread.payload.guest, answers: formAnswerSnapshotsSchema.parse(JSON.parse(row.answers)),
      provenance: mcpBookingProvenance(provenance),
      record: mcpBookingRecord(operationalRecord), balance: await bookingBalance(), ...await agreementFields() }
  }
  const key = requiredString(args, 'idempotency_key')
  if (toolName === 'request_product_booking_change') {
    const proposal = await changeBooking(db, env, {
      organizationId, bookingId: id, actorUserId: organization.userId, body: args, apply: args.apply === true, idempotencyKey: key, stayAccess: access,
    }, await callerLocale())
    if (proposal.kind === 'stay') return stayReceipt(proposal.stay)
    operationalRecord = await getThreadOperationalRecord(db, proposal.conversationId)
    if (!operationalRecord || operationalRecord.id !== id || operationalRecord.organization_id !== organizationId) throw new HTTPError({ statusCode: 404, message: 'Operational booking record not found in this organization' })
    return { success: true, conversation_id: proposal.conversationId, change_status: proposal.changeStatus, record: mcpBookingRecord(operationalRecord) }
  }
  if (!action || typeof args.version !== 'number') throw new HTTPError({ statusCode: 400, message: 'Booking version is required' })
  const result = await executeBookingStatus(db, { bookingId: id, version: args.version, threadId: thread.id, organizationId, action, actorUserId: organization.userId, actorRole: principal.role,
    idempotencyKey: key, env, stayAccess: access, reason: optionalString(args, 'reason') ?? undefined, financialWritesAllowed: false })
  if (result.kind === 'stay') {
    const { stay } = result
    if (stay.cancelled_at === null) throw new Error(`Cancelled booking ${id} has no cancellation time`)
    return { booking_id: id, unit: 'nights', status: 'cancelled', version: stay.version, cancelled_at: stay.cancelled_at, cancellation_reason: stay.cancellation_reason }
  }
  const { outcome } = result
  if (outcome.ok || outcome.reason === 'delivery_failed') await publishConversationEvent(env, db, { conversationId: thread.id, type: 'MESSAGE_CREATE' })
  if (!outcome.ok) return renderStructuredResponse(outcome.reason === 'delivery_failed' && outcome.record
    ? { ...outcome, record: mcpBookingRecord(outcome.record) }
    : outcome, undefined, undefined, true)
  operationalRecord = await getThreadOperationalRecord(db, thread.id)
  if (!operationalRecord || operationalRecord.id !== id || operationalRecord.organization_id !== organizationId) throw new HTTPError({ statusCode: 404, message: 'Operational booking record not found in this organization' })
  return renderStructuredResponse({
    ok: outcome.ok, status: outcome.status, conversation_id: outcome.thread.id,
    record: mcpBookingRecord(operationalRecord), available_actions: outcome.availableActions,
    thread: { id: outcome.thread.id, kind: outcome.thread.kind },
  })
}
