import { addConnectedCalendar, listConnectedCalendars, removeConnectedCalendar, replaceStayCalendarExportAddress } from '~/server/domain/stay-connected-calendars'
import { CALENDAR_READ_FAILURES } from '~/server/domain/stay-ical'
import { negotiatePlatformLocale, platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { AIRBNB_ONLY_FIELD_KEYS } from '~/shared/catalog-screen'
import { queryFirst, type DbClient } from '~/server/db'
import { STAY_ARRIVAL_TEXT_LIMITS, STAY_CHECKOUT_DETAILS_LIMIT } from '~/shared/stay-arrival'
import { formAnswerSnapshotsJsonSchema } from '~/shared/form-questions'
import { organizationTool, PHONE_FORMAT, type McpToolDefinition } from './shared'
import { NOT_HANDLED, requiredString, type McpExecutorContext } from './execution'
import { CHANNEL_PUSH_SCHEMA } from '~/shared/channel-push'
import { STAY_NIGHT_CANCELLATION_POLICIES, STAY_BOOKED_POLICIES } from '~/shared/stay-cancellation'
import { STAY_MAP_SHARING_MODES, stayAmenities, stayCancellationPolicies, stayCheckInMethods, stayCheckoutTasks, stayListingTypes, stayLongTermCancellationPolicies, stayPropertySizeUnits, stayPropertyTypeGroups, stayPropertyTypes } from '~/shared/stay-listing'
import { MAX_STAY_BEDS_PER_TYPE, stayBedTypes, stayPhotoRoomTypes } from '~/shared/stay-photos'
import { stayHomeAccessibilityDefinitions, stayRoomAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { organizationEventContext } from '~/server/utils/organization-events'
import { createStayPhotoRoom, deleteSessionPayment, deleteStayPayment, moveStay, moveStayPhotos, recordSessionPayment, readHomeCalendar, recordStayPayment, removeStayPhotoRoom, setStayNights, stayAccessFor, updateStayHomeAccessibility, updateStayPhotoRoom, STAY_STATUSES, STAY_TURNOVER_FIELDS, type StayHome, type StayDetail, type StayExtension } from '~/server/domain/stays'
import { MAX_STAY_NIGHTS, STAY_PRICING_RULE_TYPES, STAY_BOOKING_LEAD_TIMES, STAY_AVAILABILITY_WINDOWS, STAY_TURNOVER_DAYS, STAY_STANDARD_FEE_TYPES, STAY_EXTRA_PERSON_PRICE, STAY_GAP_NIGHTS, STAY_LAST_MINUTE, STAY_WEEKEND_ADJUSTMENT_MIN, STAY_WEEKEND_ADJUSTMENT_MAX, STAY_CHANNELS, STAY_PAYMENT_METHODS } from '~/shared/bookings'

const text = { type: 'string', minLength: 1 }
const nullableText = { type: ['string', 'null'] }
const day = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const time = { type: ['string', 'null'], pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }
const minor = { type: 'integer', minimum: 0, description: 'Whole minor units of the organization currency, e.g. cents.' }
export const STAY_CALENDAR_RULES_SCHEMA = { type: ['object', 'null'], description: 'Actual optional listing rules. Null removes them. Dated overrides take precedence over weekday minimums, then the required default. Friday/Saturday use the weekend price when supplied.', properties: {
  day_of_week_min_nights: { type: 'array', minItems: 7, maxItems: 7, items: { anyOf: [{ type: 'integer', const: -1 }, { type: 'integer', minimum: 1, maximum: MAX_STAY_NIGHTS }] }, description: 'Monday-first minimum nights. -1 means this weekday inherits the listing default.' },
  weekend_adjustment_percent: { type: 'number', description: 'Signed percentage of the base nightly price for Friday and Saturday.' },
  pricing_rules: { type: ['array', 'null'], maxItems: 20, description: `The home's discounts, as Airbnb's pricing rules: they price direct bookings and are sent to the home's Airbnb listing. Only the largest eligible one applies. ${Object.entries(STAY_PRICING_RULE_TYPES).map(([type, rule]) => `${type}: ${platformText('en', rule.detail)}, up to ${rule.max}.`).join(' ')} Null removes them all.`,
    items: { type: 'object', additionalProperties: false, required: ['rule_type', 'threshold_one', 'price_change'], properties: {
      rule_type: { type: 'string', enum: Object.keys(STAY_PRICING_RULE_TYPES) }, threshold_one: { type: 'integer', minimum: 0, maximum: MAX_STAY_NIGHTS, description: 'Nights for a length of stay; days for a lead time. Early-bird days are a multiple of 30.' },
      price_change: { type: 'integer', minimum: 1, maximum: 99, description: 'Percent off.' } } } },
  booking_lead_time: { type: ['integer', 'null'], enum: [...STAY_BOOKING_LEAD_TIMES, null], description: "Airbnb's advance notice in hours: 0 to 24, 48, 72 or 168. Sent to the home's Airbnb listing." },
  max_days_notice: { type: ['integer', 'null'], enum: [...STAY_AVAILABILITY_WINDOWS, null], description: 'How many days ahead guests can book on Airbnb; -1 is all future dates. Sent to the home\'s Airbnb listing.' },
  turnover_days: { type: ['integer', 'null'], enum: [...STAY_TURNOVER_DAYS, null], description: 'Nights Airbnb blocks before and after each reservation. Sent to the home\'s Airbnb listing.' },
  default_max_nights: { type: ['integer', 'null'], minimum: 1, maximum: MAX_STAY_NIGHTS, description: "The longest stay Airbnb takes. Sent to the home's Airbnb listing." },
  allow_rtb_below_booking_lead_time: { type: ['boolean', 'null'], description: 'Allow requests inside the advance notice, where an arrival sooner than booking_lead_time is a request the host accepts or declines instead of refused. It applies on Instant Book homes too, needs a booking_lead_time above 0 and is saved as false at 0. Sent to Airbnb with booking_lead_time; without one, Airbnb keeps its own.' },
  allow_rtb_above_max_nights: { type: ['boolean', 'null'], description: 'Allow requests for longer stays, on Instant Book homes too: with default_max_nights of 28 or more, a longer stay is a request the host accepts or declines instead of refused. Dated maximums still apply on the direct site. Sent to Airbnb.' },
  allow_rtb_beyond_max_days_notice: { type: ['boolean', 'null'], description: 'Allow requests beyond a finite availability window. Sent to Airbnb.' },
  guests_included: { type: ['integer', 'null'], minimum: 1, maximum: 99, description: "Guests the nightly price covers on Airbnb; each guest beyond pays price_per_extra_person a night. Sent to the home's Airbnb listing." },
  price_per_extra_person: { anyOf: [{ type: 'null' }, { type: 'integer', const: 0 }, { type: 'integer', minimum: STAY_EXTRA_PERSON_PRICE.min, maximum: STAY_EXTRA_PERSON_PRICE.max }], description: `Airbnb's nightly price for each guest beyond guests_included, in whole units of the listing's currency: 0 for none, or ${STAY_EXTRA_PERSON_PRICE.min} to ${STAY_EXTRA_PERSON_PRICE.max}. Sent to the home's Airbnb listing.` },
  standard_fees: { type: ['object', 'null'], additionalProperties: false, description: "Airbnb's fees per booking, in whole units of the listing's currency; 0 charges nothing. A fee left out stays as Airbnb has it. Sent to the home's Airbnb listing.",
    properties: Object.fromEntries(Object.entries(STAY_STANDARD_FEE_TYPES).map(([type, label]) => [type, { type: ['integer', 'null'], minimum: 0, maximum: 100_000, description: label }])) },
  gap_nights: { type: ['integer', 'null'], minimum: 1, maximum: STAY_GAP_NIGHTS.max, description: `${STAY_GAP_NIGHTS.detail}. A minimum set on a night itself stays. Sent to connected channels. Null turns it off.` },
  last_minute_days: { type: ['integer', 'null'], minimum: 0, maximum: STAY_LAST_MINUTE.max_days, description: `${STAY_LAST_MINUTE.detail}: 0 is today only, 1 today and tomorrow. Set with last_minute_min_nights; null both to turn it off.` },
  last_minute_min_nights: { type: ['integer', 'null'], minimum: 1, maximum: MAX_STAY_NIGHTS, description: 'The minimum stay for arrivals within last_minute_days. A minimum set on a night itself stays. Sent to connected channels.' },
}, additionalProperties: false, dependentRequired: { last_minute_days: ['last_minute_min_nights'], last_minute_min_nights: ['last_minute_days'] } }
const productId = { type: 'string', minLength: 1, description: 'The place to stay: a product of kind stay, from list_products.' }
const stayId = { type: 'string', minLength: 1, description: 'Stay ID: booking_id from list_product_bookings.' }
/** A session's booking takes outside receipts toward the balance its deposit left (#2179); any other is a stay's. */
async function isSessionBooking(db: DbClient, organizationId: string, bookingId: string): Promise<boolean> {
  return Boolean((await queryFirst<{ product_session_id: string | null }>(db, 'SELECT product_session_id FROM bookings WHERE organization_id = ? AND id = ?', [organizationId, bookingId]))?.product_session_id)
}
const key = { type: 'string', minLength: 1, maxLength: 200, description: 'Caller-supplied durable idempotency key. Reuse only for identical operation arguments.' }

const payment = { type: 'object', properties: { id: text, booking_id: text, amount_minor: { type: 'integer' }, currency: text, method: { type: 'string', enum: [...STAY_PAYMENT_METHODS] }, paid_on: day, reference: nullableText, note: nullableText, period_start: { ...nullableText, description: 'For a stay paid monthly, the first night of the month this receipt pays; null for the stay as a whole.' }, created_at: text, created_by: text },
  required: ['id', 'booking_id', 'amount_minor', 'currency', 'method', 'paid_on', 'reference', 'note', 'period_start', 'created_at', 'created_by'] }
/** A stay paid monthly (28 nights or more, booked on the site): each month, its amount and what was paid toward it. */
const ledgerPeriod = { type: 'object', properties: { period_start: day, period_end: day, amount_minor: { type: 'integer' }, paid_minor: { type: 'integer' }, status: { type: 'string', enum: ['paid', 'partial', 'due', 'overdue', 'upcoming'] } },
  required: ['period_start', 'period_end', 'amount_minor', 'paid_minor', 'status'] }
const stayProperties = {
  id: text, product_id: text, location_id: text, timezone: text, channel: { type: 'string', enum: [...STAY_CHANNELS] }, owner: { type: 'string', enum: ['app', 'channel'] },
  status: { type: 'string', enum: [...STAY_STATUSES] }, overbooked: { type: 'boolean', description: 'True while a stay created before this one holds one of its nights.' },
  starts_at: { ...text, description: 'Check-in: an ISO instant at the home\'s check-in time (or the arrival the host recorded), or the day alone when the home has no check-in time.' },
  ends_at: { ...text, description: 'Checkout: an ISO instant at the home\'s checkout time, or the day alone when the home has no checkout time.' },
  check_in_date: day, check_out_date: day,
  adults: { type: 'integer' }, children: { type: 'integer' }, infants: { type: 'integer' }, party_size: { type: 'integer', description: 'Adults and children; infants are extra.' }, guest_name: { ...nullableText, description: 'The guest as their conversation names them; null for a channel conversation that names no one.' },
  guest_email: nullableText, guest_phone: nullableText, user_id: nullableText, total_minor: { type: 'integer' }, monthly_rate_minor: { type: ['integer', 'null'], description: 'A stay of 28 nights or more let at a monthly rate: the first part month due at check-in and rent due on the 1st of each month after, a part month prorated by day over that month\'s length. total_minor is computed from it. Null for a stay entered as a total.' }, currency: text, private_notes: { ...nullableText, description: 'The host\'s own note, never shown to the guest.' },
  provider: nullableText, external_booking_id: nullableText, channel_booking_id: nullableText, channel_booking_url: { ...nullableText, description: 'The reservation on its channel (Airbnb\'s host reservation page), where a channel stay is changed or cancelled. Null for other stays.' }, conversation_id: { ...text, description: 'The guest conversation about this stay, for get_conversation and send_message. Every stay has one.' }, cancelled_at: nullableText, cancellation_reason: nullableText,
  cancellation_policy: { type: ['string', 'null'], enum: [...STAY_BOOKED_POLICIES, null], description: 'The home cancellation policy the guest booked under on the site; it decides what their own cancellation refunds. Null for a stay not paid on the site.' },
  answers: { ...formAnswerSnapshotsJsonSchema(), description: 'The guest\'s answers to the home\'s questions, worded as they answered them. The stay keeps them even when its conversation is deleted.' },
  version: { type: 'integer' }, created_at: text, updated_at: text,
}
const channelPush = { ...CHANNEL_PUSH_SCHEMA, description: "What the home's connected channel took from this change: null when no channel push is needed; pushed when delivery completed; pending, with the reason, while it waits out Channex's rate limit or an unconfirmed attempt it sends again. A refused channel update returns a committed error." }
const onlinePayment = { type: 'object', description: 'A Stripe payment the guest made for this stay on the site: the checkout, then each month of a stay paid monthly. paid_minor counts each net of refunds.',
  properties: { period_start: { ...nullableText, description: 'The month a monthly stay’s later payment paid; null for the checkout payment.' }, payment_id: text, currency: text, amount_minor: { type: 'integer' }, captured_minor: { type: 'integer' }, refunded_minor: { type: 'integer' }, receipt_url: nullableText, created_at: text },
  required: ['period_start', 'payment_id', 'currency', 'amount_minor', 'captured_minor', 'refunded_minor', 'receipt_url', 'created_at'] }
const stayTurnoverProperties = Object.fromEntries(STAY_TURNOVER_FIELDS.map(field => [field, stayProperties[field]]))
/** What a member responsible for the home reads of a stay: dates, arrival, the guest's first name and party. */
const readiness = { anyOf: [{ type: 'object', properties: { state: { type: 'string', enum: ['ready', 'not_cleaned'] }, label: { type: 'string', description: '"Ready", "Ready · shortage flagged" or "Not cleaned yet".' },
  shortage: { type: 'boolean' }, urgent: { type: 'boolean', description: 'Not cleaned with two hours or less before the guests arrive.' }, confirmed: { type: 'boolean', description: 'The cleaner accepted the clean.' }, task_id: { type: 'string' } }, required: ['state', 'label', 'shortage', 'urgent', 'confirmed', 'task_id'] }, { type: 'null' }],
  description: 'Whether the home is ready for this stay, from the turnover before it: done, with or without a flagged shortage, or still open. Null with no turnover before it.' }
export const STAY_CALENDAR_RULES_WRITE_SCHEMA = { ...STAY_CALENDAR_RULES_SCHEMA, properties: { ...STAY_CALENDAR_RULES_SCHEMA.properties,
  weekend_adjustment_percent: { ...STAY_CALENDAR_RULES_SCHEMA.properties.weekend_adjustment_percent, minimum: STAY_WEEKEND_ADJUSTMENT_MIN, maximum: STAY_WEEKEND_ADJUSTMENT_MAX },
} }

export const stayTurnover = { type: 'object', description: 'A member’s view of a stay at a home they look after: dates, arrival time, the guest’s first name and party. Owners and admins read the whole stay.', properties: stayTurnoverProperties, required: [...STAY_TURNOVER_FIELDS], additionalProperties: false }
export const stayTurnoverDetail = { ...stayTurnover, properties: { ...stayTurnoverProperties, readiness }, required: [...STAY_TURNOVER_FIELDS, 'readiness'] }
export const stayDetail = { type: 'object', properties: { ...stayProperties, readiness, guest_image_url: { ...nullableText, description: 'The linked Better Auth account’s current portrait. Null for guests without an account portrait.' }, payments: { type: 'array', items: payment }, online_payments: { type: 'array', items: onlinePayment }, installments: { type: ['array', 'null'], items: ledgerPeriod, description: 'A stay paid monthly: each month and where it stands. Null for a stay paid at once.' }, paid_minor: { type: 'integer', description: 'What the guest paid, net of refunds.' }, refunded_minor: { type: 'integer', description: 'What the host refunded of it.' }, balance_minor: { type: 'integer', description: 'What the guest still owes: the total less everything they paid. A refund the host sends never adds to it.' }, payment_status: { type: ['string', 'null'], enum: ['unpaid', 'partial', 'paid', 'overpaid', null] } },
  required: [...Object.keys(stayProperties), 'readiness', 'guest_image_url', 'payments', 'online_payments', 'installments', 'paid_minor', 'refunded_minor', 'balance_minor', 'payment_status'] }
const nullableCode = (vocabulary: Record<string, unknown>, description: string) => ({ type: ['string', 'null'], enum: [...Object.keys(vocabulary), null], description })
/** What a home is and offers: public product stay settings. */
export const STAY_LISTING_SCHEMA = {
  property_type_group: nullableCode(stayPropertyTypeGroups(), `Airbnb's property group: ${Object.entries(stayPropertyTypeGroups()).map(([code, group]) => `${code} (${group.label}: ${group.types.join(', ')})`).join('; ')}.`),
  property_type: nullableCode(stayPropertyTypes(), 'Airbnb property type, one the property_type_group offers. Null with property_type_group when not said.'),
  listing_type: nullableCode(stayListingTypes(), 'Whether guests book the entire place, a private room or a shared room. Null when not said.'),
  total_floors: { type: ['integer', 'null'], minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Total floors in the property; null when not said.' },
  listing_floor: { type: ['integer', 'null'], minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'The listing’s floor, counted from 1. Cannot exceed total_floors when both are known; null when not said.' },
  year_built: { type: ['integer', 'null'], minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Year the property was built; null when not said.' },
  property_size: { type: ['number', 'null'], exclusiveMinimum: 0, description: 'Property area in property_size_unit. Size and unit must both be set or both null.' },
  property_size_unit: nullableCode(stayPropertySizeUnits(), 'The unit of property_size. Size and unit must both be set or both null.'),
  bedrooms: { type: ['integer', 'null'], minimum: 0, maximum: 50, description: 'Bedrooms; 0 is a studio.' },
  beds: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  bathrooms: { type: ['number', 'null'], minimum: 0, maximum: 50, multipleOf: 0.5, description: 'Whole and half baths, such as 1.5.' },
  amenities: { type: 'array', uniqueItems: true, items: { type: 'string', enum: Object.keys(stayAmenities()) }, description: 'Amenity codes the home offers. Empty means no positive amenity answers.' },
  amenity_answers: { type: 'array', items: { type: 'object', properties: { code: { type: 'string', enum: Object.keys(stayAmenities()) }, available: { type: 'boolean' } }, required: ['code', 'available'], additionalProperties: false }, description: 'Explicit amenity reports, each code once, in catalog order. Missing codes are unknown. amenities is the true-only projection.' },
  cancellation_policy: nullableCode(stayCancellationPolicies(), 'Policy shown to guests for stays under 28 nights. Null when the provider has not supplied one. New authored homes start on Flexible. It does not refund by itself.'),
  long_term_cancellation_policy: nullableCode(stayLongTermCancellationPolicies(), 'Policy shown to guests for stays of 28 nights or more. Null when the provider has not supplied one. New authored homes start on Firm Long Term.'),
  non_refundable_option: { type: 'boolean', description: 'Additional policy option for eligible short stays. True offers 10% off the nightly price. Guest cancellations are refunded only during the applicable 24-hour free cancellation period. False offers the standard policy alone. Syncs with connected Airbnb listings.' },
}
export const STAY_LISTING_WRITE_SCHEMA = { ...STAY_LISTING_SCHEMA,
  property_type_group: { ...STAY_LISTING_SCHEMA.property_type_group, description: `${STAY_LISTING_SCHEMA.property_type_group.description} Supply property_type with it; both are set or both null.` },
  amenities: { ...STAY_LISTING_SCHEMA.amenities, description: 'Amenity codes the home offers; replaces the whole positive list. Empty offers none.' }, amenity_answers: { ...STAY_LISTING_SCHEMA.amenity_answers,
  items: { ...STAY_LISTING_SCHEMA.amenity_answers.items, properties: { ...STAY_LISTING_SCHEMA.amenity_answers.items.properties, available: { type: ['boolean', 'null'] } } },
  description: 'Sparse amenity answer patch: true offers it, false explicitly reports absence, null clears to unknown. Omitted codes remain. Positive-list edits preserve false reports and remove omitted positive reports to unknown. Contradictions between amenities and amenity_answers are refused.',
} }
const checkoutInstruction = { type: 'object', properties: { task: { type: 'string', enum: Object.keys(stayCheckoutTasks()) }, details: { type: ['string', 'null'], minLength: 1, maxLength: STAY_CHECKOUT_DETAILS_LIMIT, description: 'Required for additional.' } }, required: ['task', 'details'], additionalProperties: false }
/** The private arrival guide: managers and assigned members read it; no public page carries it. */
export const STAY_ARRIVAL_SCHEMA = {
  check_in_method: nullableCode(stayCheckInMethods(), 'How guests get in.'),
  check_in_instructions: { type: ['string', 'null'], minLength: 1, maxLength: STAY_ARRIVAL_TEXT_LIMITS.check_in_instructions },
  wifi_network: { type: ['string', 'null'], minLength: 1, maxLength: STAY_ARRIVAL_TEXT_LIMITS.wifi_network },
  wifi_password: { type: ['string', 'null'], minLength: 1, maxLength: STAY_ARRIVAL_TEXT_LIMITS.wifi_password },
  directions: { type: ['string', 'null'], minLength: 1, maxLength: STAY_ARRIVAL_TEXT_LIMITS.directions },
  house_manual: { type: ['string', 'null'], minLength: 1, maxLength: STAY_ARRIVAL_TEXT_LIMITS.house_manual },
  checkout_instructions: { type: 'array', items: checkoutInstruction, description: 'What guests do before leaving, in order, each task once; replaces the whole list.' },
}
const homeAddress = { type: ['object', 'null'], properties: { address: text, city: nullableText, state: nullableText, country: { type: 'string', pattern: '^[A-Z]{2}$' }, zip_code: nullableText }, required: ['address', 'city', 'state', 'country', 'zip_code'] }
const photo = { type: 'object', properties: { id: text, kind: { type: 'string', enum: ['image', 'video'] }, url: { ...text, description: 'The picture to show; a video shows its poster frame.' }, width: { type: ['number', 'null'] }, height: { type: ['number', 'null'] }, alt_text: nullableText, position: { type: 'integer', minimum: 0 } },
  required: ['id', 'kind', 'url', 'width', 'height', 'alt_text', 'position'] }
const roomType = { type: 'string', enum: Object.keys(stayPhotoRoomTypes()) }
const sleepingArrangements = { type: ['array', 'null'], maxItems: Object.keys(stayBedTypes()).length, description: 'Room allocations from the declared listing bed total. Null is unanswered; [] explicitly states none. Each bed type occurs once; all room quantities together must fit within a known listing beds total.', items: {
  type: 'object', properties: { type: { type: 'string', enum: Object.keys(stayBedTypes()) }, count: { type: 'integer', minimum: 1, maximum: MAX_STAY_BEDS_PER_TYPE } }, required: ['type', 'count'], additionalProperties: false,
} }
const roomDetailsVersion = { type: 'integer', minimum: 1, description: 'Revision of this room’s details.' }
const expectedRoomDetailsVersion = { ...roomDetailsVersion, description: 'details_version of this room from get_product → product.stay.photo_rooms. A stale value refuses the entire edit.' }
const privateBathroom = { type: ['boolean', 'null'], description: 'Whether this bedroom has a private attached bathroom. Null is unanswered. Only bedrooms may author this fact.' }
const roomAmenities = { ...STAY_LISTING_SCHEMA.amenities, description: 'Amenities assigned to this room, each once.' }
const roomAmenitiesWrite = { ...roomAmenities, description: 'Replaces this room’s amenity memberships; [] unassigns all. Selected codes also join the home’s amenity set. Unassigning does not remove a home amenity.' }
const accessibilityAnswerSchema = (features: object) => ({ type: 'object', properties: {
  feature: { type: 'string', enum: Object.keys(features) },
  available: { type: ['boolean', 'null'], description: 'The host’s answer, without a review or approval status. Null clears the answer to unknown.' },
  photo_ids: { type: 'array', items: text, uniqueItems: true, maxItems: MAX_ORDERED_MEDIA_ASSETS, description: 'Same-organization active image asset IDs in canonical Product photo order. A true answer needs evidence; false/null requires []. Save appends selected library images to Product photos atomically, preserving existing cover/order without assigning a tour room.' },
}, required: ['feature', 'available', 'photo_ids'], additionalProperties: false,
oneOf: [{ properties: { available: { const: true }, photo_ids: { minItems: 1 } } }, { properties: { available: { enum: [false, null] }, photo_ids: { maxItems: 0 } } }] })
const accessibilityAnswer = accessibilityAnswerSchema(stayRoomAccessibilityDefinitions())
const homeAccessibilityAnswer = accessibilityAnswerSchema(stayHomeAccessibilityDefinitions())
const accessibilityAnswerReadSchema = (answer: ReturnType<typeof accessibilityAnswerSchema>) => ({ ...answer, properties: { ...answer.properties,
  available: { type: ['boolean', 'null'], description: 'The host’s answer; null is unanswered. No review or approval is implied.' },
  photo_ids: { type: 'array', items: text, uniqueItems: true, maxItems: MAX_ORDERED_MEDIA_ASSETS, description: 'Evidence image IDs in the home’s Product photo order. Empty for false or unknown answers.' },
} })
export const STAY_HOME_ACCESSIBILITY_SCHEMA = { type: 'array', minItems: Object.keys(stayHomeAccessibilityDefinitions()).length, maxItems: Object.keys(stayHomeAccessibilityDefinitions()).length, items: accessibilityAnswerReadSchema(homeAccessibilityAnswer), description: 'All six home accessibility features in catalog order, including unanswered null rows.' }
const roomIdentityProperties = { id: text, type: roomType, photo_ids: { type: 'array', items: text, uniqueItems: true }, details_version: roomDetailsVersion }
const roomIdentity = { type: 'object', properties: roomIdentityProperties, required: Object.keys(roomIdentityProperties), additionalProperties: false }
export const STAY_PHOTO_ROOM_SCHEMA = {
  type: 'object', properties: { ...roomIdentityProperties, sleeping_arrangements: { ...sleepingArrangements, description: 'This room’s allocated beds. Null is unanswered; [] explicitly states none.' }, private_attached_bathroom: privateBathroom, amenities: roomAmenities, accessibility: { type: 'array', maxItems: Object.keys(stayRoomAccessibilityDefinitions()).length, items: accessibilityAnswerReadSchema(accessibilityAnswer), description: 'Both bedroom features in catalog order, including unanswered null rows; [] for other room types.' } }, required: ['id', 'type', 'photo_ids', 'details_version', 'sleeping_arrangements', 'private_attached_bathroom', 'amenities', 'accessibility'], additionalProperties: false }
const movePhotos = { type: 'array', minItems: 1, maxItems: MAX_ORDERED_MEDIA_ASSETS, items: { type: 'object', properties: {
  photo_id: { ...text, description: 'Image or video asset ID already placed on this home: get_product → product.image.asset_id or product.gallery[].asset_id.' }, expected_room_id: { ...nullableText, description: 'Containing room’s id from get_product → product.stay.photo_rooms; null if no room contains this photo. A changed membership refuses the whole assignment.' },
}, required: ['photo_id', 'expected_room_id'], additionalProperties: false } }
export const AIRBNB_UNSYNCED_SCHEMA = {
  type: 'array', description: 'Fields saved in Blawby that Airbnb does not receive, each with its page in the listing’s Airbnb editor, for the host to make the same change in Airbnb. Empty when none were saved or the home is not syncing with Airbnb.', items: { type: 'object', properties: { field: text, airbnb_url: { type: 'string', format: 'uri', description: 'The field’s page in the Airbnb listing editor; the listing’s Preferences when locked.' }, locked: { type: 'boolean', description: 'Airbnb has this field locked to connected software: the host unlocks it in the listing’s Preferences before editing it on Airbnb.' }, help_url: { type: 'string', format: 'uri', description: 'Blawby’s help article on making this change on Airbnb yourself.' } }, required: ['field', 'airbnb_url', 'locked', 'help_url'], additionalProperties: false } }
/** The Airbnb-only fields an assistant asks get_product to finish, by the names airbnb_unsynced reports. */
export const AIRBNB_FINISH_FIELDS_INPUT = { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: [...AIRBNB_ONLY_FIELD_KEYS] },
  description: 'Owners and admins of a home syncing with Airbnb: when the host asks to apply an already saved change in Airbnb, name the requested fields here as airbnb_unsynced names them. Use check_in_method for saved check-in instructions. The result carries airbnb_finish for exactly those fields. Omit for a plain read.' } as const
export const AIRBNB_FINISH_SCHEMA = {
  type: 'array', description: 'For a home syncing with Airbnb, read by its owners and admins: each listing field asked for (or, after a save, each one Airbnb did not receive), with Blawby’s value, each synced Airbnb editor URL, browser instructions in steps, and help_url for the host. Use the host’s signed-in Airbnb browser through the ChatGPT or Claude extension only when the host requested an Airbnb edit. Review replacements or removals with the host and verify after saving. If browser access is unavailable, give the host help_url for extension setup or manual steps, and report the Airbnb edit as pending. The host handles sign-in, passwords and locked fields. Photos are the files as uploaded. Empty for a home not syncing.',
  items: { type: 'object', properties: { field: text, value: { description: 'Blawby’s value: text, a number, amenities as {code, label} with Airbnb’s label, photos in order with the cover first as {url, caption, bytes, too_small}, where url is the file as uploaded and is null when too_small (Airbnb refuses files under 50 KB: tell the host that photo needs a larger file), {method, method_label, instructions} or {network}.' }, steps: text,
    airbnb_urls: { type: 'array', items: { type: 'string', format: 'uri' } }, help_url: { type: 'string', format: 'uri' } }, required: ['field', 'value', 'steps', 'airbnb_urls', 'help_url'], additionalProperties: false },
} as const
export const stayHomeObject = {
  type: 'object', properties: { unit_id: nullableText, product_id: text, updated_at: { ...text, description: 'The current Product revision required when saving listing accessibility.' }, name: text, internal_name: text, location_id: text, timezone: text, currency: text, airbnb_listings: { type: 'array', items: { type: 'object', properties: { listing_id: text, channel_id: text, enabled: { type: 'boolean' }, airbnb_editor_url: { ...text, format: 'uri' } }, required: ['listing_id', 'channel_id', 'enabled', 'airbnb_editor_url'], additionalProperties: false } }, airbnb_listing_id: { ...nullableText, description: 'First mapped Airbnb listing ID; null when no listing is mapped.' }, airbnb_editor_url: { ...nullableText, format: 'uri', description: 'The mapped listing’s Airbnb editor, or null when no listing is mapped.' }, base_price_minor: { type: ['integer', 'null'] }, base_price_tax_behavior: { type: ['string', 'null'], enum: ['unspecified', 'inclusive', 'exclusive', null] }, check_in_time: nullableText, check_in_end_time: { ...nullableText, description: 'The end of the check-in window, local HH:MM; null is a flexible end.' }, check_out_time: nullableText, max_guests: { type: 'integer' }, min_nights: { type: 'integer' }, confirmation_mode: { type: 'string', enum: ['instant', 'review'] }, calendar_rules: STAY_CALENDAR_RULES_SCHEMA,
  description: { type: 'string', description: 'The listing description; empty when none is written.' }, published: { type: 'boolean', description: 'Whether the home is listed on the site.' },
  address: { ...homeAddress, description: "The home's address: street, city, state, ISO country and postal code. Null only for a location saved without one." }, latitude: { type: ['number', 'null'] }, longitude: { type: ['number', 'null'] },
  stay_map_sharing: { type: 'string', enum: [...STAY_MAP_SHARING_MODES], description: 'The shared Location map setting. The street address stays private in either mode; confirmed guests receive the exact Location.' },
  ...STAY_LISTING_SCHEMA, ...STAY_ARRIVAL_SCHEMA,
  checkout_instructions: { ...STAY_ARRIVAL_SCHEMA.checkout_instructions, description: 'What guests do before leaving, in order, each task once.' },
  smoke_detector_details: { ...nullableText, maxLength: 300, description: 'Where each smoke alarm is located; a projection of Product.details, present only while the amenity is true.' },
  carbon_monoxide_detector_details: { ...nullableText, maxLength: 300, description: 'Where each carbon monoxide alarm is located; a projection of Product.details, present only while the amenity is true.' },
  assigned_member_id: { ...nullableText, description: 'Better Auth organization membership ID of the home’s assigned host, not a user ID. The assignment also grants access to its stays.' },
  channel: { type: ['object', 'null'], description: 'The channel this home is connected to; null when it is kept only in Blawby and its night changes go nowhere else.', properties: { provider: { type: 'string', enum: ['channex'] }, status: { type: 'string', enum: ['importing', 'connected', 'disconnected'] } }, required: ['provider', 'status'] },
  photos: { type: 'array', description: "The home's photos in order, the cover first: its product's image, then its gallery. id is the media asset id; set_media, attach_media, reorder_media, remove_media and update_media_asset change them.", items: photo },
  photo_rooms: { type: 'array', description: 'Authored photo-tour rooms and spaces. photo_ids follow the Product photo order; unassigned photos are Additional photos. Counts and amenities never create rooms.', items: STAY_PHOTO_ROOM_SCHEMA }, accessibility: STAY_HOME_ACCESSIBILITY_SCHEMA },
  required: ['product_id', 'updated_at', 'name', 'internal_name', 'location_id', 'timezone', 'currency', 'airbnb_listings', 'airbnb_listing_id', 'airbnb_editor_url', 'base_price_minor', 'base_price_tax_behavior', 'check_in_time', 'check_in_end_time', 'check_out_time', 'max_guests', 'min_nights', 'confirmation_mode', 'calendar_rules',
    'description', 'published', 'address', 'latitude', 'longitude', 'stay_map_sharing', ...Object.keys(STAY_LISTING_SCHEMA), ...Object.keys(STAY_ARRIVAL_SCHEMA), 'smoke_detector_details', 'carbon_monoxide_detector_details', 'assigned_member_id', 'channel', 'photos', 'photo_rooms', 'accessibility'] }
const nightCancellationPolicy = { type: ['string', 'null'], enum: [...STAY_NIGHT_CANCELLATION_POLICIES, null], description: 'The short-term policy for arrivals on this date. Null uses the home policy. Applies to future Blawby bookings.' }
const night = { type: 'object', properties: { connected_calendar: { type: 'object', properties: { name: nullableText }, required: ['name'], description: 'The calendar holding this night closed. Its name is null when it belongs to a home the caller cannot read.' }, closed_on_home: { type: 'boolean' }, sibling_closure: { type: ['object', 'null'], properties: { product_id: nullableText, internal_name: nullableText, booking_id: nullableText, code: { type: 'string', enum: ['booked', 'blocked'] } }, required: ['product_id', 'internal_name', 'booking_id', 'code'] }, date: day, available: { type: 'boolean' }, booking_id: nullableText, closed: { type: 'boolean' }, price_minor: { type: ['integer', 'null'] }, min_stay_arrival: { type: 'integer' }, max_stay: { type: ['integer', 'null'] }, cancellation_policy: nightCancellationPolicy, closed_to_arrival: { type: 'boolean' }, closed_to_departure: { type: 'boolean' }, source: { type: ['string', 'null'], enum: ['host', 'import', null] },
  channel: { type: ['object', 'null'], properties: { state: { type: 'string', enum: ['pending', 'pushed', 'needs_review'] }, detail: nullableText }, required: ['state', 'detail'] } },
  required: ['date', 'available', 'booking_id', 'closed', 'price_minor', 'min_stay_arrival', 'max_stay', 'cancellation_policy', 'closed_to_arrival', 'closed_to_departure', 'source', 'channel'] }
// The home's calendar as the host Calendar reads it: the home's name, clock, price, minimum nights, rules, address and cancellation terms, and its stays.
const calendarHomeProperties = { unit_id: nullableText, product_id: text, name: text, internal_name: text, timezone: text, currency: text, photos: stayHomeObject.properties.photos, base_price_minor: stayHomeObject.properties.base_price_minor,
  min_nights: { type: 'integer' }, calendar_rules: STAY_CALENDAR_RULES_SCHEMA, address: stayHomeObject.properties.address,
  cancellation_policy: STAY_LISTING_SCHEMA.cancellation_policy, long_term_cancellation_policy: STAY_LISTING_SCHEMA.long_term_cancellation_policy, non_refundable_option: STAY_LISTING_SCHEMA.non_refundable_option }
const calendarHome = { type: 'object', properties: calendarHomeProperties, required: Object.keys(calendarHomeProperties), additionalProperties: false }
const calendarStayProperties = { unit: { const: 'nights' }, booking_id: text, conversation_id: { ...nullableText, description: 'The reservation conversation if the caller has access to it.' }, product_id: text, status: stayProperties.status,
  overbooked: { ...stayProperties.overbooked, const: true },
  total_minor: stayProperties.total_minor, paid_minor: { type: 'integer' }, payment_status: stayDetail.properties.payment_status,
  billed_nights: { type: 'object', description: 'On a stay with a rent schedule, the nights its billed months cover; `to` is exclusive. payment_status says nothing of other nights.', properties: { from: day, to: day }, required: ['from', 'to'], additionalProperties: false }, owed_minor: { type: 'integer' },
  dues: { type: 'array', items: { type: 'object', properties: { from: day, to: day, due_on: day, amount_minor: { type: 'integer' }, owed: { type: 'boolean' } },
    required: ['from', 'to', 'due_on', 'amount_minor', 'owed'], additionalProperties: false } },
  guest_name: { ...nullableText, description: 'The guest as their conversation names them; a member reads the first name.' }, adults: { type: 'integer' }, children: { type: 'integer' },
  check_in_date: day, check_out_date: day, channel: { ...stayProperties.channel, description: 'Where the stay was booked; owners and admins only.' } }
const calendarStayRequired = ['unit', 'booking_id', 'conversation_id', 'product_id', 'status', 'guest_name', 'adults', 'children', 'check_in_date', 'check_out_date']
const calendarStay = { type: 'object', properties: calendarStayProperties, required: calendarStayRequired, additionalProperties: false }
const calendarSegmentProperties = { ...calendarStayProperties, product_id: { ...text, description: 'The home the guest slept at for this part.' },
  check_in_date: { ...day, description: 'The first night of this part.' }, check_out_date: { ...day, description: 'The morning after the last night of this part.' },
  segment_key: text, continues_from: { type: 'boolean', description: 'This part began when the guest moved in from another home, not at check-in.' },
  continues_to: { type: 'boolean', description: 'This part ends when the guest moves to another home, not at checkout.' } }
const calendarSegment = { type: 'object', properties: calendarSegmentProperties, required: [...calendarStayRequired, 'segment_key', 'continues_from', 'continues_to'], additionalProperties: false }
const calendar = { type: 'object', properties: { home: calendarHome, nights: { type: 'array', items: night },
  stays: { type: 'array', items: calendarStay, description: 'One entry per stay holding a night of the range, at the home it is at now.' },
  segments: { type: 'array', items: calendarSegment, description: 'A stay whose guest was moved partway through, as its part at each home they slept at in turn. Empty when no stay in the range moved.' },
  channel_push: channelPush, airbnb_unsynced: {
    ...AIRBNB_UNSYNCED_SCHEMA, items: { ...AIRBNB_UNSYNCED_SCHEMA.items, properties: { ...AIRBNB_UNSYNCED_SCHEMA.items.properties,
      context: { type: 'object', properties: { listing_url: text, dates: { type: 'array', items: day }, cancellation_policy: nightCancellationPolicy } },
    } },
  } }, required: ['home', 'nights', 'stays', 'segments'] }
const nightReceiptProperties = { booking_id: text, unit: { const: 'nights' }, product_id: text, conversation_id: text, status: stayProperties.status, version: stayProperties.version, updated_at: text, check_in_date: day, check_out_date: day }
const extensionProperties = { from: { ...day, description: 'The first night added: the check-out before the change.' }, nights: { type: 'integer', minimum: 1, description: 'How many nights were added.' },
  amount_minor: { type: ['integer', 'null'], description: 'Null when the home has no price for one of those nights: ask the host for the amount. Otherwise what the added nights are worth, in whole minor units of the stay currency: at a monthly rate, what they added to the total; for a stay priced by its total, those nights at the home\'s nightly prices and length-of-stay discounts, which the total does not include until it is updated.' } }
export const nightBookingReceipt = { type: 'object', properties: { ...nightReceiptProperties,
  extension: { type: 'object', properties: extensionProperties, required: Object.keys(extensionProperties), additionalProperties: false,
    description: 'Present, for a caller who reads payments, when the change moved check-out later with check-in kept and left the price as it was: a change that also set a total, a rate or another way of pricing returns none. At a monthly rate the saved total already includes amount_minor and nothing is to be sent. For a stay priced by its total, ask the host, then send total_minor as the saved total_minor plus the amount they agree, with the returned version.' },
  total_minor: { type: 'integer', description: 'The saved total, in whole minor units; present with extension.' },
  monthly_rate_minor: { type: ['integer', 'null'], description: 'The saved monthly rate, or null for a stay priced by its total; present with extension.' } }, required: Object.keys(nightReceiptProperties) }
const paymentBalanceProperties = { booking_id: text, currency: text, paid_minor: { type: 'integer' }, payment_status: stayDetail.properties.payment_status }
const paymentReceiptProperties = { id: text, booking_id: text, amount_minor: { type: 'integer' }, currency: text, method: payment.properties.method, paid_on: day, reference: nullableText, note: nullableText, period_start: nullableText, created_at: text }
const roomResult = { type: 'object', properties: { product_id: text, room: roomIdentity }, required: ['product_id', 'room'], additionalProperties: false }
const roomDetailsResult = { type: 'object', properties: { product_id: text, updated_at: text, room: STAY_PHOTO_ROOM_SCHEMA }, required: ['product_id', 'updated_at', 'room'], additionalProperties: false }
const roomDeletionResult = { type: 'object', properties: { product_id: text, deleted_room_id: text, photo_memberships: { type: 'array', description: 'Every photo retained on this home in Product photo order, with its current room assignment. Null means Additional photos.', items: { type: 'object', properties: { photo_id: text, room_id: nullableText }, required: ['photo_id', 'room_id'], additionalProperties: false } } }, required: ['product_id', 'deleted_room_id', 'photo_memberships'], additionalProperties: false }
const photoAssignmentResult = { type: 'object', properties: { product_id: text, destination_room_id: { ...nullableText, description: 'The saved destination room; null means Additional photos.' }, created_room_id: { ...nullableText, description: 'The newly created room’s ID when new_room_type was supplied; otherwise null.' }, moved_photo_ids: { type: 'array', items: text, minItems: 1, uniqueItems: true, description: 'The selected photo IDs whose assignment was saved.' } }, required: ['product_id', 'destination_room_id', 'created_room_id', 'moved_photo_ids'], additionalProperties: false }
export const nightBookingFields = {
  check_in_date: day, check_out_date: { ...day, description: 'The morning the guest leaves; the stay holds the nights before it.' }, arrival_time: { ...time, description: 'The local time the guest said they arrive; the stay starts then instead of at the home\'s check-in time. Null or omitted is the check-in time.' },
  adults: { type: 'integer', minimum: 1, maximum: 99 }, children: { type: 'integer', minimum: 0, maximum: 99 }, infants: { type: 'integer', minimum: 0, maximum: 99 },
  guest_name: { type: 'string', minLength: 1, maxLength: 200, description: 'The guest\'s full name.' }, guest_email: { type: ['string', 'null'] },
  guest_phone: { type: ['string', 'null'], description: PHONE_FORMAT }, total_minor: { ...minor, description: 'What the whole stay costs, in whole minor units of the organization currency. Omit for a stay given a monthly_rate_minor, whose total is computed.' },
  monthly_rate_minor: { type: ['integer', 'null'], minimum: 1, description: 'For a stay of 28 nights or more: the monthly rent in whole minor units, instead of a total. The first part month is due at check-in and rent on the 1st of each month after; the first and last part months are prorated by day over that month\'s length, and the total is computed and kept in step when the dates change. Null with a total_minor prices the stay by its total again.' }, private_notes: { type: ['string', 'null'], maxLength: 2000, description: 'The host\'s own note, never shown to the guest.' },
}



function roomIdentityResult(room: StayHome['photo_rooms'][number]) {
  return { id: room.id, type: room.type, photo_ids: room.photo_ids, details_version: room.details_version }
}

export function nightBookingMutation(stay: StayDetail, extension?: StayExtension) {
  return { booking_id: stay.id, unit: 'nights', product_id: stay.product_id, conversation_id: stay.conversation_id, status: stay.status, version: stay.version,
    updated_at: stay.updated_at, check_in_date: stay.check_in_date, check_out_date: stay.check_out_date,
    ...extension && { extension, total_minor: stay.total_minor, monthly_rate_minor: stay.monthly_rate_minor } }
}

const calendarConnection = { type: 'object', properties: {
  id: text, product_id: text, organization_id: text, name: text, url: text, last_read_at: nullableText, last_failure: { ...nullableText, enum: [...CALENDAR_READ_FAILURES, null], description: 'Why the last read failed, as a message key. Null after a successful read.' },
}, required: ['id', 'product_id', 'organization_id', 'name', 'url', 'last_read_at', 'last_failure'] }
export const STAYS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_connected_calendars', domain: 'stays', minimumRole: 'admin', description: 'List the other websites’ calendars connected to one home, with their last successful read and any failure.',
    inputSchema: { product_id: productId }, required: ['product_id'], outputSchema: { type: 'object', properties: { calendars: { type: 'array', items: calendarConnection } }, required: ['calendars'] } }),
  organizationTool({ name: 'add_connected_calendar', domain: 'stays', minimumRole: 'admin', description: 'Read an HTTPS calendar link now and have it keep its busy nights blocked on this home. Returns the number of upcoming nights found. Copy the home’s calendar_export_url from get_product to the other website for syncing in both directions.',
    inputSchema: { product_id: productId, url: { ...text, format: 'uri' }, name: { ...text, minLength: 1, maxLength: 100 } }, required: ['product_id', 'url', 'name'],
    outputSchema: { type: 'object', properties: { id: text, name: text, last_read_at: text, nights_found: { type: 'integer' } }, required: ['id', 'name', 'last_read_at', 'nights_found'] } }),
  organizationTool({ name: 'remove_connected_calendar', domain: 'stays', minimumRole: 'admin', description: 'Stop reading one of this home’s connected calendars and release its blocks. Reservations and other blocks continue to hold those nights.',
    inputSchema: { product_id: productId, id: { ...text, description: 'ID from list_connected_calendars.' } }, required: ['product_id', 'id'],
    outputSchema: { type: 'object', properties: { id: text, removed: { const: true } }, required: ['id', 'removed'] } }),
  organizationTool({ name: 'replace_stay_calendar_address', domain: 'stays', minimumRole: 'admin', description: 'Replace the home’s export address. The old address immediately stops working and the other websites need the new address.',
    inputSchema: { product_id: productId }, required: ['product_id'], outputSchema: { type: 'object', properties: { calendar_export_url: text }, required: ['calendar_export_url'] } }),
  organizationTool({ name: 'get_stay_calendar', domain: 'stays', minimumRole: 'member', description: 'Read every night of a date range at one home: availability, nightly price, booking restrictions, the stays holding those nights and any stay checking out on its first day. Returns scheduling details; each stay is its dates, status, guest and party; members read the guest’s first name and no channel. Owners and admins use get_product_booking for one booking’s contact and payment details, or get_product for the home’s photos and room groups. Also returns home.unit_id and each unavailable night’s sibling_closure code (booked or blocked), with source home and reservation fields only when the caller may read them.',
    inputSchema: { product_id: productId, from: day, to: { ...day, description: 'Exclusive.' } }, required: ['product_id', 'from', 'to'], outputSchema: calendar }),
  organizationTool({ name: 'create_home_room', domain: 'stays', minimumRole: 'admin', description: 'Create an empty room or space, such as Bedroom or Patio, for grouping an existing home’s photos. This creates a room group, not a photo or business location, and requires no amenity answers. Use assign_home_photos_to_room to group existing home photos afterward; save_media_attachment saves new attachments and attach_media adds library images to the home’s gallery. Returns the new room ID. Each call creates a new room; if the outcome is uncertain, read get_product before retrying. Changes only Blawby; it does not update Airbnb. Edit Airbnb’s photo tour separately in Airbnb.',
    inputSchema: { product_id: productId, type: { ...roomType, description: 'Type of the empty room or space to create.' } }, required: ['product_id', 'type'], outputSchema: roomResult }),
  organizationTool({ name: 'update_home_accessibility', domain: 'stays', minimumRole: 'admin', description: 'Change one home accessibility answer. First call get_product for product.updated_at and product.stay.accessibility. True requires evidence images in this organization; saving appends selected library images to this home’s Product photos without changing the cover, existing order or room assignments. False/null requires []; null clears the answer. Evidence photos remain protected until the answer is cleared or the evidence replaced. A stale Product revision or photo order refuses the entire change. Changes only Blawby; it does not update Airbnb. Edit Airbnb accessibility separately in Airbnb.',
    inputSchema: { product_id: productId, updated_at: { ...text, description: 'product.updated_at from the latest get_product call. A stale value refuses the entire change.' }, accessibility: homeAccessibilityAnswer }, required: ['product_id', 'updated_at', 'accessibility'],
    outputSchema: { type: 'object', properties: { product_id: text, updated_at: text, accessibility: STAY_HOME_ACCESSIBILITY_SCHEMA }, required: ['product_id', 'updated_at', 'accessibility'], additionalProperties: false } }),
  organizationTool({ name: 'update_home_room', domain: 'stays', minimumRole: 'admin', description: 'Change a room’s beds, bedroom bathroom privacy, amenity assignments or one bedroom accessibility answer. First call get_product for product.stay.photo_rooms and the selected room’s details_version. Omitted fields remain unchanged. Bed allocations must fit the home’s declared total; assigning an amenity also adds it to the home’s amenity set, while unassigning only removes its room membership. Accessibility evidence may append library images to the home’s gallery. A stale room revision or invalid combination refuses the entire change. Returns the saved room details. Changes only Blawby; it does not update Airbnb. Edit Airbnb room details separately in Airbnb.',
    inputSchema: { product_id: productId, room_id: { ...text, description: 'Room ID from get_product → product.stay.photo_rooms.' }, expected_details_version: expectedRoomDetailsVersion, sleeping_arrangements: sleepingArrangements, private_attached_bathroom: privateBathroom, amenities: roomAmenitiesWrite, accessibility: accessibilityAnswer,
      anyOf: [{ required: ['sleeping_arrangements'] }, { required: ['private_attached_bathroom'] }, { required: ['amenities'] }, { required: ['accessibility'] }] }, required: ['product_id', 'room_id', 'expected_details_version'],
    outputSchema: roomDetailsResult }),
  organizationTool({ name: 'delete_home_room', domain: 'stays', minimumRole: 'admin', description: 'Delete a room or space group from a home. First call get_product for product.stay.photo_rooms and choose its exact room ID. Its photos become Additional photos; the home’s cover, gallery and library files remain. Returns the removed ID and current photo memberships. Changes only Blawby; it does not update Airbnb. Delete an Airbnb room separately in Airbnb.',
    inputSchema: { product_id: productId, room_id: { ...text, description: 'Room ID from get_product → product.stay.photo_rooms.' } }, required: ['product_id', 'room_id'], outputSchema: roomDeletionResult }),
  organizationTool({ name: 'assign_home_photos_to_room', domain: 'stays', minimumRole: 'admin', description: 'Assign existing home photos to one room group, to Additional photos, or to a newly created room. First call get_product: photo IDs are product.image.asset_id and product.gallery[].asset_id; current room membership is product.stay.photo_rooms. Supply exactly one destination: room_id with an existing ID, explicit room_id:null for Additional photos, or new_room_type. Omitting room_id does not mean null. Each selected photo needs its current expected_room_id; changed membership or a removed photo refuses the whole assignment, including new room creation. Returns the destination ID, new room ID if created and moved photo IDs. Changes only Blawby; it does not update Airbnb. Edit Airbnb’s photo tour separately in Airbnb.',
    inputSchema: { product_id: productId, room_id: { ...nullableText, minLength: 1, description: 'Existing room ID from get_product → product.stay.photo_rooms, or explicit null for Additional photos. Omit only when supplying new_room_type.' }, new_room_type: { ...roomType, description: 'Create this room type and assign the photos to it. Omit room_id when using this destination.' }, photos: movePhotos,
      oneOf: [{ required: ['room_id'], not: { required: ['new_room_type'] } }, { required: ['new_room_type'], not: { required: ['room_id'] } }] }, required: ['product_id', 'photos'], outputSchema: photoAssignmentResult }),
  organizationTool({ name: 'record_stay_payment', domain: 'stays', minimumRole: 'admin', description: 'Record money received outside Blawby for a host-entered stay, or toward the balance of a session booked with a deposit (the rest of its price, paid at the session), such as cash or a bank transfer. Read get_product_booking for the booking ID and currency. A negative amount records an offline refund. Returns the exact recorded payment and current paid amount/status, without unrelated guest details or payment history. Moves no money.',
    inputSchema: { booking_id: stayId, amount_minor: { type: 'integer', not: { const: 0 }, description: 'Whole minor units of the stay’s currency from get_product_booking; negative records an offline refund, never zero.' }, method: { type: 'string', enum: [...STAY_PAYMENT_METHODS] }, paid_on: day, reference: { type: 'string', maxLength: 200 }, note: { type: 'string', maxLength: 1000 }, period_start: { ...day, description: 'For a stay paid monthly, the month this receipt pays: a period_start from get_product_booking → record.installments. Omit for the stay as a whole.' }, idempotency_key: { ...key, description: 'Reuse only for the identical amount, method, date, reference and note on this stay. Returns the exact recorded payment without a second entry.' } },
    required: ['booking_id', 'amount_minor', 'method', 'paid_on', 'idempotency_key'], outputSchema: { type: 'object', properties: { ...paymentBalanceProperties, payment: { type: 'object', properties: paymentReceiptProperties, required: Object.keys(paymentReceiptProperties), additionalProperties: false } }, required: [...Object.keys(paymentBalanceProperties), 'payment'], additionalProperties: false } }),
  organizationTool({ name: 'delete_stay_payment', domain: 'stays', minimumRole: 'admin', description: 'Remove one offline payment record entered by mistake. First call get_product_booking for its payment ID. Returns the removed payment ID and current paid amount/status. Does not refund or move money, and cannot remove the guest’s Stripe payment.',
    inputSchema: { booking_id: stayId, payment_id: { ...text, description: 'ID from get_product_booking → record.payments[].id, or record_stay_payment → payment.id. Removes an offline record, not a Stripe payment or actual money.' } }, required: ['booking_id', 'payment_id'], outputSchema: { type: 'object', properties: { ...paymentBalanceProperties, deleted_payment_id: text }, required: [...Object.keys(paymentBalanceProperties), 'deleted_payment_id'], additionalProperties: false } }),
  organizationTool({ name: 'set_stay_nights', domain: 'stays', minimumRole: 'admin', description: 'Close or open nights, set a nightly price, or set stay rules for a date range at one place to stay. Fields left out keep each night’s value; weekdays narrows the range to nights on those weekdays; price_change_percent moves each chosen night’s own current price by a whole percent instead of setting one, and compounds if sent again; price_minor null inherits the weekend price on Friday/Saturday when configured, otherwise the base price; reset removes the range’s overrides. Updates the website’s bookable nights and, when connected, pushes prices, availability and stay rules to the home’s Airbnb listing through Channex. Date-specific cancellation policies apply to Blawby bookings. Returns channel_push on success. A failed channel update raises CHANNEL_PUSH_FAILED with committed:true; read the calendar before retrying.',
    inputSchema: { product_id: productId, from: day, to: { ...day, description: 'Exclusive; at most 500 days after from.' }, weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, minItems: 1, maxItems: 7, uniqueItems: true, description: 'Only nights on these weekdays, 0 Sunday to 6 Saturday. Omitted means every night in the range.' },
      closed: { type: 'boolean' }, price_minor: { type: ['integer', 'null'], minimum: 0 },
      price_change_percent: { type: 'integer', minimum: -50, maximum: 50, not: { const: 0 }, description: 'Moves each chosen night’s own current price by this percent, rounded to the minor unit. Not with price_minor or reset; 0 is refused.' },
      min_stay_arrival: { type: ['integer', 'null'], minimum: 1 }, max_stay: { type: ['integer', 'null'], minimum: 1 },
      cancellation_policy: nightCancellationPolicy, closed_to_arrival: { type: 'boolean' }, closed_to_departure: { type: 'boolean' }, reset: { type: 'boolean', description: 'True removes all nightly overrides in the range and cannot be combined with night settings. False or omitted requires at least one night setting.' },
      allOf: [{ not: { required: ['price_minor', 'price_change_percent'] } }, { not: { required: ['reset', 'price_change_percent'], properties: { reset: { const: true } } } }] },
    required: ['product_id', 'from', 'to'], outputSchema: calendar }),
  organizationTool({ name: 'move_stay', domain: 'stays', minimumRole: 'member', description: 'Move a guest to another of the business’s homes for the same nights, such as when their home has a problem. The new home must be free for every night the guest has not slept yet and be priced in the same currency; otherwise nothing changes and the error names the nights that are taken. A home that sleeps fewer than the party is allowed: the host decides who sleeps where. Nights already slept stay on the home they were slept in. The stay keeps its dates and total. Its cleaning and scheduled messages follow the guest, the new home gets a job to get it ready, and the guest’s conversation shows the move; the guest is not sent a message. An Airbnb reservation stays on the listing it was booked on, which stays blocked on Airbnb, and the new home is blocked on its own channels. Use the stay’s latest version from get_product_booking.',
    inputSchema: { booking_id: stayId, version: { type: 'integer', minimum: 1, description: 'The stay’s current version from get_product_booking → record.version.' }, product_id: { ...productId, description: 'The home to move the guest to: another place to stay of this business, from list_products.' } },
    required: ['booking_id', 'version', 'product_id'], outputSchema: nightBookingReceipt }),
]

export async function handleStaysTools(ctx: McpExecutorContext): Promise<unknown> {
  const { organization, args, toolName } = ctx
  const { db, env } = organization
  const access = await stayAccessFor(memberAccessPrincipal(organization.membership, { env }))
  if (ctx.event) access.audit = {
    ...organizationEventContext(ctx.event, 'mcp', organization.userId, organization.sessionId ? { id: organization.sessionId, impersonatedBy: organization.impersonatedBy } : undefined),
    tool: toolName, oauth_client_id: organization.oauthClientId ?? null,
  }
  switch (toolName) {
    case 'list_connected_calendars': return { calendars: await listConnectedCalendars(db, access, requiredString(args, 'product_id')) }
    case 'add_connected_calendar': return addConnectedCalendar(db, env, access, requiredString(args, 'product_id'), { name: args.name, url: args.url },
      ctx.event ? applicationLocale(ctx.event) : negotiatePlatformLocale(await getSourceLocale(db, organization.organizationId)))
    case 'remove_connected_calendar': return removeConnectedCalendar(db, env, access, requiredString(args, 'product_id'), requiredString(args, 'id'))
    case 'replace_stay_calendar_address': return { calendar_export_url: await replaceStayCalendarExportAddress(db, env, access, requiredString(args, 'product_id')) }
    case 'get_stay_calendar': return readHomeCalendar(db, access, { productId: requiredString(args, 'product_id'), from: args.from, to: args.to })
    case 'create_home_room': {
      const { home, room } = await createStayPhotoRoom(db, env, access, requiredString(args, 'product_id'), { type: args.type })
      return { product_id: home.product_id, room: roomIdentityResult(room) }
    }
    case 'update_home_accessibility': {
      const { home } = await updateStayHomeAccessibility(db, env, access, requiredString(args, 'product_id'), { updated_at: args.updated_at, accessibility: args.accessibility })
      return { product_id: home.product_id, updated_at: home.updated_at, accessibility: home.accessibility }
    }
    case 'update_home_room': {
      const { home, room } = await updateStayPhotoRoom(db, env, access, requiredString(args, 'product_id'), requiredString(args, 'room_id'), {
        expected_details_version: args.expected_details_version,
        ...(Object.hasOwn(args, 'sleeping_arrangements') ? { sleeping_arrangements: args.sleeping_arrangements } : {}),
        ...(Object.hasOwn(args, 'private_attached_bathroom') ? { private_attached_bathroom: args.private_attached_bathroom } : {}),
        ...(Object.hasOwn(args, 'amenities') ? { amenities: args.amenities } : {}),
        ...(Object.hasOwn(args, 'accessibility') ? { accessibility: args.accessibility } : {}),
      })
      return { product_id: home.product_id, updated_at: home.updated_at, room }
    }
    case 'delete_home_room': {
      const roomId = requiredString(args, 'room_id')
      const home = await removeStayPhotoRoom(db, env, access, requiredString(args, 'product_id'), roomId)
      return { product_id: home.product_id, deleted_room_id: roomId, photo_memberships: home.photos.map(photo => ({ photo_id: photo.id, room_id: home.photo_rooms.find(room => room.photo_ids.includes(photo.id))?.id ?? null })) }
    }
    case 'assign_home_photos_to_room': {
      const { home, ...assignment } = await moveStayPhotos(db, env, access, requiredString(args, 'product_id'), { ...(Object.hasOwn(args, 'room_id') ? { room_id: args.room_id } : {}), ...(Object.hasOwn(args, 'new_room_type') ? { new_room_type: args.new_room_type } : {}), photos: args.photos })
      return { product_id: home.product_id, ...assignment }
    }
    case 'record_stay_payment': {
      const bookingId = requiredString(args, 'booking_id')
      if (await isSessionBooking(db, access.organizationId, bookingId)) {
        const { payment: { created_by: _by, ...payment }, currency, paid_minor, payment_status } = await recordSessionPayment(db, env, access, bookingId, args)
        return { booking_id: bookingId, payment, currency, paid_minor, payment_status }
      }
      const { stay, payment: { created_by: _createdBy, ...payment } } = await recordStayPayment(db, env, access, bookingId, args)
      return { booking_id: stay.id, payment, currency: stay.currency, paid_minor: stay.paid_minor, payment_status: stay.payment_status }
    }
    case 'delete_stay_payment': {
      const paymentId = requiredString(args, 'payment_id')
      const bookingId = requiredString(args, 'booking_id')
      if (await isSessionBooking(db, access.organizationId, bookingId)) {
        const { currency, paid_minor, payment_status } = await deleteSessionPayment(db, env, access, bookingId, paymentId)
        return { booking_id: bookingId, deleted_payment_id: paymentId, currency, paid_minor, payment_status }
      }
      const stay = await deleteStayPayment(db, env, access, bookingId, paymentId)
      return { booking_id: stay.id, deleted_payment_id: paymentId, currency: stay.currency, paid_minor: stay.paid_minor, payment_status: stay.payment_status }
    }
    case 'move_stay': return nightBookingMutation(await moveStay(db, env, access, requiredString(args, 'booking_id'), { version: args.version, product_id: args.product_id },
      // The caller's application language, as the dashboard reads it; a call with no request speaks the business's language.
      ctx.event ? applicationLocale(ctx.event) : negotiatePlatformLocale(await getSourceLocale(db, organization.organizationId))))
    case 'set_stay_nights': return setStayNights(db, env, access, { ...args, product_id: requiredString(args, 'product_id'), from: args.from, to: args.to })
    default: return NOT_HANDLED
  }
}
