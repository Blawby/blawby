import { ONE_TIME_RENT_CATEGORIES, ONE_TIME_RENT_NOTE_LENGTH, rentRateChangeDate, type OneTimeRentCategory } from '~/shared/lease-rent'
import { homeListingChannelsSql, listingStatus, PUBLIC_STAY_SQL, type ListingStatus } from '~/server/integrations/channex/listing-status'
import { rentSettings, rentSettingsWrite } from '~/server/domain/rent-settings'
import { isLodgingConfirmationMode, stayConfirmationMode, type LodgingConfirmationMode } from '~/shared/lodging-booking'
import { searchFieldsMatchSql } from '~/server/domain/search'
import { stayTurnoverSql } from '~/server/domain/turnover-checklists'
import { AIRBNB_ONLY_FIELD_KEYS, type AirbnbOnlyField } from '~/shared/catalog-routes'
import { createReplayableReservationCancelToken, hashReservationCancelToken, TOKEN_TTL_DAYS } from '~/server/utils/reservation-cancel-token'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { guestEmailRefusal } from '~/server/utils/email-delivery'
import { turnoverReadiness, type StoredTurnover, type TurnoverReadiness } from '~/shared/turnover-checklist'
import { PLATFORM_MESSAGE_AUTHOR_KIND } from '~/shared/messages-contract'
import { platformText } from '~/shared/platform-locales'
import { STAY_SETUP_MIN_PHOTOS } from '~/shared/stay-home-setup'
import { calendarDayOffset } from '~/shared/calendar-date'
import { listingGrantJoin, listingGrantSql, listingLevelSql } from '~/server/domain/listing-access'
import { bookingReviewDueAt, historicalNoShowAtSql } from '~/server/utils/review-requests'
import { changedTaskIds, publishEvent, type DomainEvent, type EventsEnv } from '~/server/events'
import { PUBLIC_PROVIDER_JSON_SQL, PUBLISHED_PROFILE_SQL, RESERVATION_HOST_SQL, type PublicProvider } from '~/shared/member-scheduling'
import { bookChannelConversationGuest, reconcileGuestListingParticipants } from '~/server/domain/conversation-participants'
import { HTTPError } from 'nitro'
import { bookingStatusQuery } from '~/server/domain/bookings'
import { CURRENT_GUEST_SQL, messageQueries, readGuestConversation } from '~/server/domain/conversations'
import { executeTurnoverBatch, jobAssigneeSql, moveOutTurnoverQueries, TURNOVER_HOME_FROM, turnoverHomeClockProjection, turnoverTaskIdsQuery, turnoverTaskQueries, type TurnoverHomeClock } from '~/server/domain/tasks'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { formAnswersFingerprint, formAnswerSnapshotsSchema, formQuestionsRevision, parseStoredFormQuestions, type FormAnswerSnapshot, type FormQuestion } from '~/shared/form-questions'
import { validateFormAnswers } from '~/server/domain/form-questions'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, STAY_CALENDAR_DAYS, STAY_PRICING_RULE_TYPES, stayPricingDiscount, STAY_GAP_NIGHTS, STAY_AVAILABILITY_FIELDS, stayPushedCalendarRules, stayListingRules, stayWeekendAdjustment, parseStayCalendarRules, StayCalendarRuleError, resolveStayNightPolicy, readStayRestrictedWeekdays, stayWeekday, STAY_ENDPOINT_RULES, type StayRestrictedWeekdays, type StayCalendarRules, STAY_CHANNELS, STAY_CHANNEL_LABELS, isChannelManagedStay, STAY_PAYMENT_METHODS, stayGuestFirstName, type StayChannel, type StayPaymentMethod } from '~/shared/bookings'
import { d1JsonStringSet, d1JsonValue, executeBatch, MERGED_SET, mergeStatements, presentProductSql, queryAll, queryFirst, selectedColumnNames, tableColumnsSql, type BatchQuery, type DbClient } from '~/server/db'
import { payments as paymentsTable } from '~/server/db/schema'
import { agreementQueries, bookingAgreementFromRows } from '~/server/domain/agreements'
import { assignedOperationsRoles, roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { assertResponsibleMember, assertRoleAllows, BATCH_VIEWER, bookingListingScopeSql, bookingOperationsScope, JOINED_VIEWER, membershipByIdQuery, roleAllows, withViewer, type MemberAccessPrincipal, type ViewerTerms } from '~/server/utils/member-access'
import { bookedRecordsInRange, type BookedRecordInRange } from '~/server/domain/product-bookings'
import { organizationEventQuery, type OrganizationEvent } from '~/server/utils/organization-events'
import { createLocation, finishLocationUpdate, loadLocation, prepareLocationUpdate, updateLocation, type UpdateLocationInput } from '~/server/utils/location-management'
import { liveHomeSql } from '~/server/utils/billing'
import { parsePostalAddress, type PostalAddress } from '~/utils/postal-address'
import { calculateMapUrl, coordinatesFailure } from '~/utils/location-map'
import { visitRefundPaymentQuery, visitRefundQueries } from '~/server/domain/payments/visit-refund'
import { cancelStayInstallments, closeReplacedRents, dispatchTaxedStandardInstallments, followSavedChange, openOneTimeRequest, openStayInvoiceSql, openStayRent, refuseProcessingInstallments, refreshRentAutopay, rentInvoicesClosed, sendMoneyRequest, settleInstallmentOutside, stopRentAutopay, unansweredInvitation, voidStayRentInvoices, type OpenRent } from '~/server/domain/payments/installments'
import { contractualRentPeriods, earlierRatesBefore, enteredStayInstallments, monthlyRatePeriods, monthlyRateTotal, rentProjectionEnd, rentScheduleSchema, type RentEarlierRates, type RentSchedule } from '~/shared/stay-installments'
import { paidAtCheckout, bookingDues, ledgerStay, type Due, closedBookingPaymentTasksQuery, readStayMoney, type StayMoney, receiptsAre, rentPaymentsUnchanged, stayMoneyTaskQueries, receiptsChanged, depositTaskQuery, stayMoney, stayMoneyColumns, stayPaymentTaskQueries, type StayMoneyRow } from '~/server/domain/unpaid'
import { bookedPolicyFor, STAY_NIGHT_CANCELLATION_POLICIES, type StayNightCancellationPolicy, LONG_TERM_STAY_NIGHTS, NON_REFUNDABLE_PRICE_FACTOR, nonRefundableNightPrice, nonRefundableOffered, stayCancellationRefund, type StayBookedPolicy, type StayCancellationInput } from '~/shared/stay-cancellation'
import { executeRefund, requirePayment, type Payment } from '~/server/domain/payments'
import { paymentsStripe } from '~/server/utils/stripe-connect'
import { isRecord } from '~/server/utils/type-guards'
import { isStayCheckInMethod, STAY_ARRIVAL_TEXT_LIMITS, STAY_CHECKOUT_DETAILS_LIMIT, type StayArrivalGuide } from '~/shared/stay-arrival'
import { stayNightlyGroups, AIRBNB_CANCELLATION_CATEGORIES, AIRBNB_LONG_TERM_CANCELLATION_IDS, isStayAmenity, parseStayAmenityAnswers, parseStayMapSharing, STAY_ALARM_DETAIL_KEYS, stayCancellationPolicies, stayLongTermCancellationPolicies, type StayAmenityAnswer, type StayMapSharing, stayCheckInMethods, stayCheckoutTasks, stayAmenities, stayAmenityGroups, stayPropertyTypeGroups, stayPropertyTypes, type StayAmenity, type StayCancellationPolicy, type StayCheckInMethod, type StayCheckoutTask, type StayListingType, type StayLongTermCancellationPolicy, type StayPropertySizeUnit, type StayPropertyType, type StayPropertyTypeGroup } from '~/shared/stay-listing'
import { validateProductDetails, validateStayAlarmDetails, stayHouseRuleLines, type ProductDetails } from '~/shared/product-details'
import { staySafetyLines, stayAlarmLines } from '~/shared/stay-safety'
import { addLocalDays, dateTimeFormat, formatCalendarDate, formatCalendarRange, formatTime, isValidCalendarDate, isValidInstant, isValidTimezone, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { createProduct, getProduct, organizationProductFacts, requireOfferedKind, readStayAdditionalCancellationOption, readStayCalendarRules, setProductPublication, stayImportWrittenQuery, updateProduct, type StayRoomsWrite, type StayImportWrite } from '~/server/utils/product-management'
import type { Product, ProductStayConfig, UpdateProductInput } from '~/server/types/products'
import type { CloudflareEnv } from '~/server/utils/auth'
import { currencyFractionDigits, isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { changeNightPrice, selectPrice, stayWeekendPrice, type Price, type PriceTaxBehavior } from '~/shared/prices'
import type { ChannexEnv } from '~/server/integrations/channex/client'
import { activeAirbnbMappings, airbnbCalendarMappingsQuery, completeChannelPush, deliverStayNights, pendingConnectedChannelNightsQuery, pushAirbnbBookingSettings, pushAirbnbListingRules, pushStayCalendar, pushStayNights, requireChannelPush, readAirbnbInventory, type AirbnbCalendarMapping, type ChannelPushCompletion, type ChannexMapping, type NightQueue } from '~/server/integrations/channex/ari'
import type { ChannelPush, SuccessfulChannelPush } from '~/shared/channel-push'
import { bookingContactQuery, bookingConversationQueries, bookingDay, isBookingDay, nightsBoundary, noStayRequestPaymentInFlightSql, requestInsertQueries, stayRequestPayBySql, bookingConfirmedAtSql, stayRequestProgress, stayRequestRespondBySql, threadPayloadForGuest, validateGuestRequest } from '~/server/domain/requests'
import { bookingPolicy, parseBookingPolicy, type BookingPolicy } from '~/server/utils/booking-policy-summary'
import { assertBookingBatchWrite, bookingBatchWriteRefused, requireBookingConfig } from '~/server/utils/availability'
import { GUEST_NOTE_EVENT, openingMessageQueries, openingSentence } from '~/server/domain/guest-threads/opening'
import { conversationTaskQueries } from '~/server/domain/guest-threads/repository'
import { BusinessWakeFailure, publishAccessInvalidation, publishBusinessInvalidation, publishConversationEvent, publishStayInvalidation, scheduleBusinessWake, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { homeMessagesQuery, requireUnusedHomeVariables, type HomeMessageRow } from '~/server/domain/guest-message-variables'
import { planHomeMessages, planSourceMessages } from '~/server/domain/scheduled-guest-messages'
import { listingCalendar, minorUnits, lockedListingAttributes } from '~/server/integrations/channex/airbnb-listing'
import { joinBookingConversationQueries } from '~/server/domain/guest-threads/channel-messages'
import { toE164 } from '~/utils/phone'
import { arrangeProductPhotos, productPhotosFromPlacements, readProductPhotos, prepareStayHomeAccessibility, prepareStayPhotoRooms, type MediaPlacementItem } from '~/server/utils/media-placement'
import { buildMediaPlacementInsertQuery, deleteMediaAsset, getMediaAsset, groupMediaPlacements, mediaPlacementsQuery, productCoverPlacementIdSql, updateMediaAssetMetadata } from '~/server/utils/media-asset-manager'
import { sanitizeFilename, uploadResolvedMediaToAssetStore } from '~/server/utils/media-upload'
import { MAX_IMAGE_BYTES, RESOLVED_MEDIA_IMAGE_TYPES, sniffMediaMimeType } from '~/server/utils/media-mime'
import { CHECK_IN_UPLOAD_SLOT, mediaStillUrl, MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'
import { mediaLinks, type LinkedMediaAsset, type MediaLinkEnv } from '~/server/utils/private-media'
import { isStayPhotoRoomType, isStaySleepingArrangements, MAX_STAY_BEDS_PER_TYPE, type StayPhotoRoom, type StayPhotoRoomType } from '~/shared/stay-photos'
import { isStayHomeAccessibility, isStayRoomAccessibility, stayHomeAccessibilityDefinitions, stayRoomAccessibilityDefinitions, type StayHomeAccessibility, type StayRoomAccessibility } from '~/shared/stay-accessibility'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { requireStays } from '~/server/utils/cms-capabilities'
import { isEmailAddress } from '~/shared/email-address'

/**
 * Places to stay: homes, their nights, and the nights unit of a booking. A
 * stay is a `bookings` row with no session whose product is a home; it holds
 * the nights [check-in, checkout) at that home. Its night claims (stay_nights)
 * are written in the same batch as the booking. Blawby checks occupancy
 * before taking any night. An already-confirmed channel booking still
 * records all the nights the channel sold. Dashboard, MCP and the native app
 * all use these functions.
 */

/** Who is asking: managers act on every home; assigned members read the homes they look after. */
export type StayAccess = { organizationId: string; actorId: string; audit?: OrganizationEvent['context'] } & ({ manage: true; role?: string; listingId?: string; operationalOnly?: boolean } | { manage: false; userId: string; memberId?: string; role?: string })
type StayMutationEnv = ChannexEnv & GuestInboxPublicationEnv & EventsEnv & { EMAIL_DELIVERY_MODE?: string }

/** A host gives a guest's email under the rule online booking uses (server/utils/email-delivery.ts guestEmailRefusal). */
function assertGuestEmail(env: { EMAIL_DELIVERY_MODE?: string }, email: string | null) {
  const refusal = email === null ? null : guestEmailRefusal(env, email)
  if (refusal === 'invalid') fail(422, 'INVALID_STAY_FIELD', 'guest_email must be an email address', 'guest_email')
  if (refusal === 'undeliverable') fail(422, 'GUEST_EMAIL_INVALID', 'Enter the guest’s real email address.', 'guest_email')
}

/** Resolve a member's stay access from their Better Auth role: operations update manages, operations assigned reads assigned homes. */
export async function stayAccessFor(principal: MemberAccessPrincipal, allowCleaningCalendar = false): Promise<StayAccess> {
  const scope = await bookingOperationsScope(principal)
  if (scope === 'manage') return {
    organizationId: principal.organizationId, actorId: principal.userId, manage: true, role: principal.role,
    operationalOnly: !await roleAllows({ ...principal, permissions: { products: ['update'] } }),
  }
  if (scope === null && !(allowCleaningCalendar && await roleAllows({ ...principal, permissions: { operations: ['cleaning_calendar'] } }))) {
    await assertRoleAllows({ ...principal, permissions: { operations: ['assigned'] } })
  }
  return { organizationId: principal.organizationId, actorId: principal.userId, manage: false, userId: principal.userId, memberId: principal.memberId, role: principal.role }
}

export const STAY_STATUSES = ['pending', 'confirmed', 'cancelled'] as const

/** A nights booking: a booking at a home, read with its check-in and checkout days in the home's clock. */
export interface Stay {
  id: string
  product_id: string
  /** The listing the channel reservation was booked on, when the guest sleeps elsewhere. */
  booked_product_id: string | null
  booked_home_name: string | null
  location_id: string
  /** The home's location timezone: its dates and times are read in it. */
  timezone: string
  channel: StayChannel
  owner: 'app' | 'channel'
  status: typeof STAY_STATUSES[number]
  overbooked: boolean
  /** When the guest arrives and leaves: instants, or the day alone where the home had no check-in or checkout time. */
  starts_at: string
  ends_at: string
  /** The check-in and checkout days in the home's clock. */
  check_in_date: string
  check_out_date: string
  /** A lease without a contractual end to its recurring rent. The calendar block is managed independently. */
  ongoing_rent: boolean
  /** The day an Airbnb guest actually left, when a host released the remaining nights. */
  actual_check_out_date: string | null
  adults: number
  children: number
  infants: number
  party_size: number
  /** The guest as their conversation names them; null for a channel conversation that named no one. */
  guest_name: string | null
  guest_email: string | null
  guest_phone: string | null
  user_id: string | null
  total_minor: number
  /** A long stay let at a monthly rate (rent due on the 1st, part months prorated); null for one entered as a total. */
  monthly_rate_minor: number | null
  currency: string
  /** The host's own note, never shown to the guest. */
  private_notes: string | null
  provider: 'channex' | null
  external_booking_id: string | null
  channel_booking_id: string | null
  /** The reservation on its channel's host pages, from its confirmation code; null where the channel has none Blawby links to. */
  channel_booking_url: string | null
  /** The guest conversation in the inbox; every booking has one. */
  conversation_id: string
  cancelled_at: string | null
  cancellation_reason: string | null
  /** An earlier no-show, as recorded in its conversation. */
  no_show_at: string | null
  request_status: 'awaiting_approval' | 'awaiting_payment' | null
  respond_by: string | null
  pay_by: string | null
  /** The policy a guest booked under on the site; null for a stay not paid there. */
  cancellation_policy: StayBookedPolicy | null
  /** The guest's answers to the home's questions, worded as they answered them; empty when none were asked. */
  answers: FormAnswerSnapshot[]
  version: number
  created_at: string
  updated_at: string
}

/**
 * A stay as a member responsible for its home sees it: the Turnovers view.
 * Dates, arrival, the guest's first name and party. Owners and admins read the whole stay.
 */
export const STAY_TURNOVER_FIELDS = ['id', 'product_id', 'location_id', 'timezone', 'status', 'starts_at', 'ends_at', 'check_in_date', 'check_out_date', 'adults', 'children', 'infants', 'guest_name'] as const
export type StayTurnover = Pick<Stay, typeof STAY_TURNOVER_FIELDS[number]>

export function stayTurnover(stay: Stay): StayTurnover {
  const turnover = Object.fromEntries(STAY_TURNOVER_FIELDS.map(field => [field, stay[field]])) as StayTurnover
  return { ...turnover, ...(stay.actual_check_out_date ? { check_out_date: stay.actual_check_out_date, ends_at: stay.actual_check_out_date } : {}), guest_name: stayGuestFirstName(stay.guest_name) }
}

export interface StayPayment {
  id: string
  booking_id: string
  /** For a stay paid monthly, the first night of the month it pays; null for the stay as a whole. */
  period_start: string | null
  amount_minor: number
  currency: string
  method: StayPaymentMethod
  paid_on: string
  reference: string | null
  note: string | null
  created_at: string
  created_by: string
}

/** The Stripe payment a guest made when booking the stay on the site. The payments row is its record; nothing is copied here. */
export interface StayLedgerPeriod {
  due_on: string
  proposed_paid_minor: number
  period_start: string
  period_end: string
  amount_minor: number
  paid_minor: number
  status: 'paid' | 'partial' | 'due' | 'overdue' | 'upcoming'
}

export interface StayOnlinePayment {
  /** The month a monthly stay's payment paid; null for a stay paid at once. */
  period_start: string | null
  /** Paid a request for money that names no month, so it pays the oldest unpaid month first. */
  requested: boolean
  payment_id: string
  currency: string
  amount_minor: number
  captured_minor: number
  refunded_minor: number
  receipt_url: string | null
  created_at: string
}

/**
 * A stay with what was collected for it: the Stripe payment a guest made on
 * the site, if any, and what the host recorded collecting outside Stripe.
 * paid_minor is both, net of refunds. Channel stays are paid through their channel.
 */
export interface StayDetail extends Stay {
  /** Whether the home is ready for this stay: Ready, Ready with a shortage, or Not cleaned yet; null with no turnover before it. */
  readiness: TurnoverReadiness | null
  /** The linked Better Auth account's current portrait; unlinked guests have none. */
  guest_image_url: string | null
  payments: StayPayment[]
  /** Each Stripe payment for the stay: its checkout, then each month of a stay paid monthly. */
  online_payments: StayOnlinePayment[]
  /** The stay's checkout payment, under the name App Store builds through 1.8.5 decode as a required key. Retire with those builds. */
  online_payment: StayOnlinePayment | null
  /** A stay paid monthly: each month, what it is due, what was paid toward it, and where it stands. Null for a stay paid at once. */
  installments: StayLedgerPeriod[] | null
  paid_minor: number
  /** What the host refunded of it. */
  refunded_minor: number
  /** What the guest still owes: a refund the host sends never adds to it. */
  balance_minor: number
  payment_status: 'unpaid' | 'partial' | 'paid' | 'overpaid' | null
}

export interface StayHome extends StayRestrictedWeekdays {
  product_id: string
  /** The home's one variant, its nightly offer: what each of its bookings names. */
  variant_id: string
  /** The Product version used when saving listing accessibility. */
  updated_at: string
  /** Public listing title, independently editable from the operator name. */
  name: string
  internal_name: string
  can_manage_unit?: boolean
  removed_at?: string | null
  unit_id?: string | null
  location_id: string
  timezone: string
  currency: CurrencyCode
  base_price_minor: number | null
  /** How tax relates to the base nightly price; null when the home has no base price. */
  base_price_tax_behavior: PriceTaxBehavior | null
  check_in_time: string | null
  /** The end of the check-in window, local HH:MM; null is a flexible end. Earlier than check_in_time is after midnight. */
  check_in_end_time: string | null
  check_out_time: string | null
  max_guests: number
  min_nights: number
  confirmation_mode: LodgingConfirmationMode
  calendar_rules: StayCalendarRules | null
  /** The product's description, the listing text guests read; empty when the host has written none. */
  description: string
  host_profile_published: boolean
  /** Whether the home is listed on the site: its product's publication there. */
  published: boolean
  /** Whether the home is live, so billed: active at its active location, and published or syncing with Airbnb. A home not live is a free draft. */
  live: boolean
  /** The home's location: its address and the pin its host placed, each null until set. */
  address: StayAddress | null
  latitude: number | null
  longitude: number | null
  stay_map_sharing: StayMapSharing
  property_type_group: StayPropertyTypeGroup | null
  property_type: StayPropertyType | null
  listing_type: StayListingType | null
  total_floors: number | null
  listing_floor: number | null
  year_built: number | null
  property_size: number | null
  property_size_unit: StayPropertySizeUnit | null
  bedrooms: number | null
  beds: number | null
  bathrooms: number | null
  amenities: StayAmenity[]
  amenity_answers: StayAmenityAnswer[]
  smoke_detector_details: string | null
  carbon_monoxide_detector_details: string | null
  cancellation_policy: StayCancellationPolicy | null
  long_term_cancellation_policy: StayLongTermCancellationPolicy | null
  /** Guests may choose a non-refundable rate, 10% less, for a stay under 28 nights. */
  non_refundable_option: boolean
  /**
   * The arrival guide. Private: only managers and the home's assigned members
   * read it here; no public page or payload carries it.
   */
  check_in_method: StayCheckInMethod | null
  check_in_instructions: string | null
  wifi_network: string | null
  wifi_password: string | null
  directions: string | null
  house_manual: string | null
  checkout_instructions: StayCheckoutInstruction[]
  /** How many items the home's turnover checklist has (server/domain/turnover-checklists.ts reads them). */
  turnover_checklist_items: number
  /** The member (member.id) who looks after the home; that member sees its stays. */
  assigned_member_id: string | null
  assigned_member_name: string | null
  /**
   * The channel this home is connected to, if any. null is a home kept only in
   * Blawby: its night changes go nowhere else. A connected home pushes its
   * nights; one importing (a draft not yet activated among them) or disconnected does not.
   */
  channel: { provider: 'channex'; status: 'importing' | 'connected' | 'disconnected' } | null
  listing_status: ListingStatus
  /** The Airbnb listing the home was imported from, and that listing's editor on Airbnb; null for a home not imported from Airbnb. */
  airbnb_listings: Array<{ listing_id: string; channel_id: string; enabled: boolean; airbnb_editor_url: string }>
  airbnb_listing_id: string | null
  airbnb_editor_url: string | null
  /**
   * The home's photos in order, the cover first: its product's own media
   * (the product image, then its gallery), the same pictures its pages show.
   */
  photos: StayPhoto[]
  photo_rooms: StayPhotoRoom[]
  accessibility: StayHomeAccessibility[]
  /** The host's own questions asked with each direct stay, and the revision a form built from them carries. */
  questions: FormQuestion[]
  questions_revision: string
}

/** A home's address as a home is added with it: street, city, state, ISO country and postal code. */
export interface StayAddress {
  address: string
  city: string | null
  state: string | null
  country: string
  zip_code: string | null
}

function stayAddress(value: unknown): StayAddress | null {
  const postal = parsePostalAddress(value)
  return postal && { address: postal.addressLines.join(', '), city: postal.locality ?? null, state: postal.administrativeArea ?? null, country: postal.regionCode, zip_code: postal.postalCode ?? null }
}

/** The postal address a location stores for a home's address. */
function postalAddress(address: Omit<StayAddress, 'city'> & { city: string; address_line_2?: string | null; sublocality?: string | null }): PostalAddress {
  return { regionCode: address.country, addressLines: [address.address, ...(address.address_line_2 ? [address.address_line_2] : [])], ...(address.sublocality ? { sublocality: address.sublocality } : {}), locality: address.city, ...(address.state ? { administrativeArea: address.state } : {}), ...(address.zip_code ? { postalCode: address.zip_code } : {}) }
}

/** One thing guests are asked to do before they leave, with the host's details for it. */
export interface StayCheckoutInstruction {
  task: StayCheckoutTask
  details: string | null
}

/** One of a home's photos. Its id is the media asset's id. */
export interface StayPhoto {
  id: string
  /** A video placed from the media library shows its poster frame as its url. */
  kind: 'image' | 'video'
  url: string
  width: number | null
  height: number | null
  alt_text: string | null
  position: number
}

export interface StayNight {
  cancellation_policy: StayNightCancellationPolicy | null
  date: string
  available: boolean
  booking_id: string | null
  closed: boolean
  closed_on_home?: boolean
  sibling_closure?: { product_id: string | null; internal_name: string | null; booking_id: string | null; code: 'booked' | 'blocked' } | null
  price_minor: number | null
  min_stay_arrival: number
  max_stay: number | null
  closed_to_arrival: boolean
  closed_to_departure: boolean
  source: 'host' | 'import' | null
  /** The seasonal rule this night's price and stay rules come from. */
  seasonal_rule_id?: string
  /** Open nights bounded by bookings, too short for every effective arrival minimum. */
  minimum_gap?: { from: string; to: string; nights: number; first_minimum: number }
  /** Delivery status for this night, including a mismatch with current settings. Null when there is no recorded push. */
  channel: { state: 'pending' | 'pushed' | 'needs_review'; detail: string | null } | null
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function fail(statusCode: number, code: string, message: string, field?: string, detail: Record<string, unknown> = {}): never {
  throw new HTTPError({ statusCode, statusMessage: message, data: { code, ...(field ? { field } : {}), ...detail } })
}

function locationFailure(result: { status: number; data: unknown }): never {
  const data = result.data
  if (typeof data !== 'object' || data === null) fail(502, 'INVALID_LOCATION_RESPONSE', 'Location operation returned invalid error data', 'data')
  const error = 'error' in data ? data.error : undefined
  const code = 'code' in data ? data.code : undefined
  if (typeof error !== 'string' || !error.trim()) fail(502, 'INVALID_LOCATION_RESPONSE', 'Location operation did not return its error message', 'data.error')
  if (typeof code !== 'string' || !code.trim()) fail(502, 'INVALID_LOCATION_RESPONSE', 'Location operation did not return its error code', 'data.code')
  throw new HTTPError({ statusCode: result.status, statusMessage: error, data })
}

function isStayDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  const instant = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value
}

function date(value: unknown, field: string): string {
  if (!isStayDate(value)) fail(422, 'INVALID_DATE', `${field} must be a YYYY-MM-DD date`, field)
  return value
}

function days(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** Today's date where the home is. */
export function homeToday(timezone: string, now = new Date()): string {
  return dateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

function assertStayCheckoutHorizon(checkOut: string, today: string) {
  if (checkOut > addLocalDays(today, STAY_CALENDAR_DAYS)) fail(422, 'STAY_TOO_FAR_AHEAD', `Stays can be booked up to ${STAY_CALENDAR_DAYS} days ahead`, 'check_out_date')
}

function range(input: { from: unknown; to: unknown }, max?: number): { from: string; to: string } {
  const from = date(input.from, 'from')
  const to = date(input.to, 'to')
  const span = days(from, to)
  if (span < 1) fail(422, 'INVALID_RANGE', 'to must be after from', 'to')
  if (max !== undefined && span > max) fail(422, 'INVALID_RANGE', `to must be at most ${max} days after from`, 'to')
  return { from, to }
}

function optionalText(value: unknown, field: string, max = 500): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') fail(422, 'INVALID_STAY_FIELD', `${field} must be text`, field)
  const text = value.trim()
  if (text.length > max) fail(422, 'INVALID_STAY_FIELD', `${field} must be at most ${max} characters`, field)
  return text || null
}

export function count(value: unknown, field: string, min: number, max = 99): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(422, 'INVALID_STAY_FIELD', `${field} must be a whole number from ${min} to ${max}`, field)
  return value
}

function amount(value: unknown, field: string, allowNegative = false): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || (!allowNegative && value < 0)) fail(422, 'INVALID_AMOUNT', `${field} must be a whole number of minor units${allowNegative ? '' : ' of at least 0'}`, field)
  return value
}

/**
 * The one reading of where a stay was on each date: its segments, contiguous runs of its nights at one home in date
 * order, as a JSON array of { product_id, from, to } ([from, to) days). A stay with no night off its current home has
 * one segment, its own dates at that home, and this reads NULL for it after one probe of its claims: readers keep the
 * booking's own home and dates.
 */
export const staySegmentsSql = (stay: string) => `CASE WHEN EXISTS (SELECT 1 FROM stay_nights moved_night
    WHERE moved_night.booking_id = ${stay}.id AND moved_night.product_id <> ${stay}.product_id)
  THEN (SELECT json_group_array(json_object('product_id', run.product_id, 'from', run.first_night, 'to', date(run.last_night, '+1 day'),
      'name', (SELECT COALESCE(home.internal_name, offering.name) FROM products offering
        LEFT JOIN product_stay_configs home ON home.organization_id = offering.organization_id AND home.product_id = offering.id
        WHERE offering.organization_id = ${stay}.organization_id AND offering.id = run.product_id)))
    FROM (SELECT product_id, MIN(date) AS first_night, MAX(date) AS last_night FROM (
        SELECT product_id, date, julianday(date) - ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY date) AS run_key
        FROM stay_nights WHERE booking_id = ${stay}.id)
      GROUP BY product_id, run_key ORDER BY first_night) run) END`

/** A stay's segments as `staySegmentsSql` reads them; null for a stay that never left its home. */
export function staySegmentsFrom(value: unknown): Array<{ product_id: string; from: string; to: string; name: string }> | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('A stay\'s segments were not read as JSON')
  return JSON.parse(value) as Array<{ product_id: string; from: string; to: string; name: string }>
}

/** A moved stay's total for each home it was at, by the nights slept in each: whole minor units, the remainder to the last home. */
export function staySegmentShares(total: number, segments: ReadonlyArray<{ product_id: string; from: string; to: string; name: string }>) {
  const nights = segments.map(segment => calendarDayOffset(segment.from, segment.to))
  const all = nights.reduce((sum, count) => sum + count, 0)
  let given = 0
  return segments.map((segment, index) => {
    const amount = index === segments.length - 1 ? total - given : Math.floor(total * nights[index]! / all)
    given += amount
    return { product_id: segment.product_id, name: segment.name, nights: nights[index]!, amount }
  })
}

/** Which claim on a shared night came first, by booking id when a historical timestamp ties. */
const heldNightBeforeSql = (held: string, mine: string) => `(${held}.held_order, ${held}.booking_id) < (${mine}.held_order, ${mine}.booking_id)`

/**
 * The one definition of an overbooked stay, which every reader uses: a stay is
 * overbooked while a stay that took the night before it holds one of its
 * nights at a home it holds that night (occupied_stay_nights, what a stay write
 * is refused on), comparing claims night by night (held_order). A channel
 * booking that landed on held nights and a stay the host added anyway both
 * claim their nights, so cancelling or moving the earlier stay promotes the
 * later one with nothing to write. A stay is judged at every home it sleeps in
 * and, once confirmed, at the home it was booked on; at a unit's home only by
 * its own claim there, not the one projected from a sibling.
 *
 * Start from the stay's own row, then the other claims on its homes between its
 * first and last night, then its own night on that date: at the home it slept in,
 * or at the home it was booked on, that night is its claim. A claim belongs to a
 * stay that starts at most MAX_STAY_NIGHTS before it and ends after it, as the
 * calendar's claims read bounds it, so both arms of the view seek by date.
 */
export const overbookedStaySql = (stay: string) => {
  // Its nights lie between its stored check-in and checkout, which are instants in its own timezone.
  const first = "date(mine.starts_at, '-1 day')", last = "date(mine.ends_at, '+1 day')"
  return `EXISTS (SELECT 1 FROM bookings mine
  CROSS JOIN occupied_stay_nights held ON held.organization_id = mine.organization_id AND held.booking_id <> mine.id
    AND held.product_id IN (SELECT home.product_id FROM stay_nights home WHERE home.booking_id = mine.id UNION ALL SELECT mine.booked_product_id)
    AND held.date >= ${first} AND held.date <= ${last}
    AND held.starts_at >= date(${first}, '-${MAX_STAY_NIGHTS + 2} days') AND held.starts_at < date(${last}, '+2 days') AND held.ends_at > date(${first}, '-2 days')
  CROSS JOIN stay_nights own ON own.booking_id = mine.id AND own.date = held.date
    AND CASE WHEN mine.status = 'confirmed' THEN held.product_id IN (own.product_id, mine.booked_product_id)
      ELSE held.product_id = own.product_id AND (SELECT removed_at FROM products WHERE id = own.product_id) IS NULL END
  WHERE mine.id = ${stay}.id AND (held.held_order, held.booking_id)
    < (COALESCE(own.held_order, CAST(ROUND(unixepoch(mine.created_at, 'subsec') * 1000) AS INTEGER)), mine.id))`
}

const STAY_FROM = `bookings s JOIN product_stay_configs c ON c.organization_id = s.organization_id AND c.product_id = s.product_id
  JOIN conversations r ON r.organization_id = s.organization_id AND r.booking_id = s.id AND r.kind = 'booking'`
const STAY_COLUMNS = `s.id, s.product_id, s.booked_product_id,
  (SELECT COALESCE(home.internal_name, p.name) FROM product_stay_configs home
    JOIN products p ON p.organization_id=home.organization_id AND p.id=home.product_id
    WHERE home.organization_id=s.organization_id AND home.product_id=s.booked_product_id) AS booked_home_name,
  s.location_id, s.timezone, s.channel, s.owner, s.status, ${overbookedStaySql('s')} AS overbooked, s.starts_at, s.ends_at, s.actual_check_out_date,
  json_type(s.rent_settings_json, '$.rent_schedule.last_due_on') IS 'null' AS ongoing_rent,
  s.adults, s.children, s.infants, s.party_size, json_extract(r.payload_json, '$.guest.name') AS guest_name, json_extract(r.payload_json, '$.guest.email') AS guest_email, json_extract(r.payload_json, '$.guest.phone') AS guest_phone,
  s.user_id, s.total_minor, s.monthly_rate_minor, s.currency, s.private_notes, s.provider, s.external_booking_id, s.channel_booking_id, r.id AS conversation_id, s.cancelled_at, s.cancellation_reason,
  json_extract(s.policy_json, '$.cancellation') AS cancellation_policy, ${historicalNoShowAtSql('r')} AS no_show_at, s.answers, s.version, s.created_at, s.updated_at,
  ${stayRequestRespondBySql('s')} AS respond_by, ${stayRequestPayBySql('r.id')} AS pay_by`

function mapStay(row: Record<string, unknown>): Stay {
  const code = row.channel_booking_id
  const timezone = String(row.timezone)
  if (row.adults === null || row.children === null || row.infants === null || row.total_minor === null || row.currency === null) throw new Error(`Stay ${String(row.id)} has no party breakdown or total`)
  return { ...row, ...stayRequestProgress({ status: row.status as Stay['status'], respond_by: row.respond_by as string | null, pay_by: row.pay_by as string | null }),
    overbooked: Number(row.overbooked) === 1, ongoing_rent: Number(row.ongoing_rent) === 1, answers: formAnswerSnapshotsSchema.parse(JSON.parse(String(row.answers))),
    check_in_date: bookingDay(String(row.starts_at), timezone), check_out_date: bookingDay(String(row.ends_at), timezone),
    channel_booking_url: row.channel === 'airbnb' && typeof code === 'string' ? `https://www.airbnb.com/hosting/reservations/details/${encodeURIComponent(code)}` : null } as unknown as Stay
}

function staysOverlap(stay: Pick<Stay, 'check_in_date' | 'check_out_date'>, from: string, to: string): boolean {
  return stay.check_in_date < to && stay.check_out_date > from
}

/** A channel's stay is changed on its channel: refused, linking to the reservation there when Blawby can. */
function channelOwned(stay: Stay, state: 'belongs to' | 'is paid through'): never {
  const url = stay.channel_booking_url
  fail(409, 'STAY_NOT_EDITABLE', url ? `This stay ${state} ${STAY_CHANNEL_LABELS[stay.channel]}; change it there: ${url}` : `This stay ${state} its channel; change it there`, undefined, { channel_booking_url: url })
}

/** The SQL that limits rows to homes this caller may see, and its parameters. */
export function stayHomeMemberScope(alias: string, member: string, role: string, assigned = roleMatchesSql(role, assignedOperationsRoles)) {
  return `((${assigned} AND EXISTS (SELECT 1 FROM product_booking_configs looked_after
    WHERE looked_after.organization_id = ${alias}.organization_id AND looked_after.product_id = ${alias}.product_id AND looked_after.assigned_member_id = ${member}))
    OR ${listingGrantSql(`${alias}.organization_id`, `${alias}.product_id`, member, 'calendar', role)})`
}

/** The homes whose calendar a member reads: the homes they look after or operate, and the homes a cleaner is assigned to. */
export function homeCalendarMemberScope(alias: string, member: string, role: string) {
  return `(${stayHomeMemberScope(alias, member, role)} OR ${listingGrantSql(`${alias}.organization_id`, `${alias}.product_id`, member, 'cleaning_calendar', role)})`
}

/** `homeCalendarMemberScope` for a statement that can join what the member holds of each home. */
export function homeCalendarMemberJoin(alias: string, member: string, role: string) {
  const grant = (action: 'calendar' | 'cleaning_calendar') => listingGrantJoin(`${alias}.organization_id`, `${alias}.product_id`, member, action, role)
  return {
    join: `LEFT JOIN product_booking_configs looked_after ON looked_after.organization_id = ${alias}.organization_id AND looked_after.product_id = ${alias}.product_id
      ${grant('calendar').join}`,
    sql: `((${roleMatchesSql(role, assignedOperationsRoles)} AND looked_after.assigned_member_id = ${member}) OR ${grant('calendar').sql} OR ${grant('cleaning_calendar').sql})`,
  }
}

/** Checkouts from two days before the request clock's UTC date: wider than any time zone, so the decoder's local check decides. */
const unitStayCutoff = () => new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)

/** Candidate removed members; the decoder checks their guest’s local checkout date. */
export function unitHomePresentSql(home: string, product: string) {
  return `(${product}.removed_at IS NULL OR EXISTS (SELECT 1 FROM bookings unit_upcoming
    WHERE unit_upcoming.organization_id = ${home}.organization_id
      AND (unit_upcoming.product_id = ${home}.product_id OR unit_upcoming.booked_product_id = ${home}.product_id)
      AND unit_upcoming.status = 'confirmed' AND unit_upcoming.ends_at > '${unitStayCutoff()}'))`
}

/** Confirmed checkout dates are decoded with the home's time zone and the request clock. */
export function unitHomeStaysSql(home: string) {
  return `(SELECT json_group_array(unit_stay.ends_at) FROM bookings unit_stay
    WHERE unit_stay.organization_id = ${home}.organization_id
      AND (unit_stay.product_id = ${home}.product_id OR unit_stay.booked_product_id = ${home}.product_id)
      AND unit_stay.status = 'confirmed' AND unit_stay.ends_at > '${unitStayCutoff()}')`
}

export function unitHomePresent(home: Record<string, unknown>): boolean {
  if (home.removed_at === null) return true
  const dates = JSON.parse(String(home.unit_stays)) as string[]
  const today = homeToday(String(home.timezone))
  return dates.some(end => /^\d{4}-\d{2}-\d{2}$/.test(end) ? end > today : Date.parse(end) > Date.now())
}

/** Structural unit edits require control of every home they can affect. */
function unitManageSql(home: string, member: string, role: string) {
  return `(${roleMatchesSql(role, rolesAllowing({ products: ['update'] }))} OR (
    ${listingGrantSql(`${home}.organization_id`, `${home}.product_id`, member, 'update', role)}
    AND NOT EXISTS (SELECT 1 FROM product_stay_configs unit_peer
      WHERE unit_peer.organization_id = ${home}.organization_id AND ${home}.unit_id IS NOT NULL AND unit_peer.unit_id = ${home}.unit_id
        AND NOT ${listingGrantSql('unit_peer.organization_id', 'unit_peer.product_id', member, 'update', role)})))`
}

export function visibleHomes(access: StayAccess, alias = 'c'): { sql: string; params: string[] } {
  return access.manage ? access.listingId
    ? { sql: `${alias}.product_id = ?`, params: [access.listingId] }
    : { sql: '1 = 1', params: [] } : {
    sql: `EXISTS (SELECT 1 FROM member m WHERE m.organizationId = ${alias}.organization_id AND m.userId = ?
      AND ${stayHomeMemberScope(alias, 'm.id', 'm.role', access.role ? undefined : '1')})`,
    params: [access.userId],
  }
}

export function requireManager(access: StayAccess): asserts access is StayAccess & { manage: true } {
  if (!access.manage || access.operationalOnly) fail(403, 'STAY_ROLE_REQUIRED', 'Only workspace owners and admins can perform this operation')
}

async function stayOperationAccess(db: DbClient, access: StayAccess, target: { listingId: string } | { bookingId: string }, refusal = 'This operation requires access to the home'): Promise<Extract<StayAccess, { manage: true }>> {
  if (access.manage) return access
  const listing = 'listingId' in target
    ? { clause: 'c.product_id = ?', id: target.listingId }
    : { clause: `c.product_id = (SELECT product_id FROM bookings WHERE organization_id = c.organization_id AND id = ? AND product_session_id IS NULL)`, id: target.bookingId }
  const granted = await queryFirst<{ product_id: string }>(db, `SELECT c.product_id FROM product_stay_configs c
    JOIN member m ON m.organizationId = c.organization_id AND m.userId = ?
    WHERE c.organization_id = ? AND ${listing.clause}
      AND ${listingGrantSql('c.organization_id', 'c.product_id', 'm.id', 'update', 'm.role')}`,
  [access.userId, access.organizationId, listing.id])
  if (!granted) fail(403, 'STAY_ROLE_REQUIRED', refusal)
  return { ...access, manage: true, listingId: granted.product_id, operationalOnly: true }
}

/** The homes this caller may see, or one of them; one query for the homes and one for their prices. */
async function stayHomes(db: DbClient, access: StayAccess, productId: string | null): Promise<StayHome[]> {
  return stayHomesWhere(db, access.organizationId, productId, visibleHomes(access))
}

async function stayHomesWhere(db: DbClient, organizationId: string, productId: string | null, scope: { sql: string; params: string[] }): Promise<StayHome[]> {
  const plan = prepareStayHomesRead(organizationId, productId, scope)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read homes and their media' }))
}

function prepareStayHomeSelection(organizationId: string | { sql: string }, productId: string | BatchQuery | null, scope: { sql: string; params: string[] }, coverPhotoOnly = false) {
  const organization = typeof organizationId === 'string' ? { query: '?', params: [organizationId] } : { query: organizationId.sql, params: [] }
  const homes = stayHomeQueries(organization, productId, scope)
  const ids = { query: `SELECT product_id FROM (${homes[0].query})`, params: homes[0].params }
  const photos = mediaPlacementsQuery({ organizationId, ownerType: 'product', includeRawAssetColumns: false, owners: coverPhotoOnly
    ? stayCoverPlacementIds(organization, ids) : { sql: ids.query, params: ids.params } })
  return { ids, queries: [...homes, photos], read: (rows: D1Result[]) => homesWithPhotosFrom(rows, stayHomeDetailsFrom) }
}

function prepareStayHomesRead(organizationId: string | { sql: string }, productId: string | BatchQuery | null, scope: { sql: string; params: string[] }) {
  const { ids, queries: [listed, , photos] } = prepareStayHomeSelection(organizationId, productId, scope)
  const organization = typeof organizationId === 'string' ? { query: '?', params: [organizationId] } : { query: organizationId.sql, params: [] }
  // The homes are chosen once for the small reads of them; the homes and their photos, nearly all the bytes, are rows of their own, since D1 caps a row at 2 MB.
  const shown = { query: `SELECT id AS product_id FROM ${MERGED_SET}`, params: [] }
  const [, prices] = stayHomeQueries(organization, shown, { sql: '1', params: [] })
  const rooms = prepareStayPhotoRooms(organizationId, shown)
  const accessibility = prepareStayHomeAccessibility(organizationId, shown)
  const merged = mergeStatements({ query: `SELECT product_id AS id FROM (${ids.query})`, params: ids.params },
    [prices, ...rooms.queries, ...accessibility.queries])
  return { queries: [listed!, photos!, merged.query], read([homeRows, photoRows, mergedRow]: D1Result[]) {
    const [offers, ...details] = merged.read(mergedRow!)
    const homes = homesWithPhotosFrom([homeRows!, offers!, photoRows!], stayHomeDetailsFrom)
    const productIds = homes.map(home => home.product_id)
    const photoRooms = rooms.read(details.slice(0, rooms.queries.length), productIds)
    const access = accessibility.read(details.slice(rooms.queries.length), productIds)
    return homes.map<StayHome>(home => ({ ...home, photo_rooms: photoRooms.get(home.product_id)!, accessibility: access.get(home.product_id)! }))
  } }
}

const viewerHomes = (locationId?: string, viewer: ViewerTerms & { role: string } = BATCH_VIEWER) => ({ sql: `(${roleMatchesSql(viewer.role, rolesAllowing({ operations: ['update'] }))}
    OR ${stayHomeMemberScope('c', viewer.member, viewer.role)})${locationId ? ' AND c.location_id = ?' : ''}`, params: locationId ? [locationId] : [] })

const homeDisplayNameSql = "COALESCE(NULLIF(c.internal_name, ''), p.name)"
const homeNameAndAddressMatch = (search: string, country: boolean) => searchFieldsMatchSql(search, [
  homeDisplayNameSql, 'p.name',
  `(SELECT group_concat(value, ', ' ORDER BY key) FROM json_each(l.address, '$.addressLines'))`,
  "json_extract(l.address, '$.locality')",
  ...country ? ["json_extract(l.address, '$.regionCode')"] : [],
])

export function prepareStayHomesDocument(productId: string | BatchQuery | null, locationId?: string) {
  return prepareStayHomesRead({ sql: BATCH_VIEWER.organization }, productId, viewerHomes(locationId))
}

export function prepareStayEditorHomes() {
  // Add stay uses operations:update, as does organization_wide. Every role that
  // uses the listing observations on Today also has that permission.
  const organization = `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${BATCH_VIEWER.organization} END`
  return prepareStayHomeCores(null, false, organization)
}

const homeListedAtSql = `EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = c.organization_id AND pl.product_id = c.product_id AND pl.location_id = ?)`

/** The homes' cards. A page's homes are chosen beside the `viewer` row, whose columns `org` may read; its parts read that row beside the set. */
export function prepareStayHomeCards(page: { size: number; after?: [string, string]; search?: string; locationId?: string } | undefined, org: string) {
  if (!page) return prepareStayHomeSelection({ sql: org }, null, viewerHomes(), true)
  const scope = viewerHomes(undefined, JOINED_VIEWER)
  const match = page.search ? homeNameAndAddressMatch(page.search, true) : null
  const homeIds = {
    query: `SELECT c.product_id AS id FROM product_stay_configs c
      JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
      ${page.search ? 'JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id' : ''}
      WHERE c.organization_id = ${org} AND p.active = 1 AND ${presentProductSql('p')} AND ${scope.sql}
      ${page.locationId ? `AND ${homeListedAtSql}` : ''}
      ${match ? `AND ${match.sql}` : ''}
      ${page.after ? `AND (${homeDisplayNameSql}, c.product_id) > (?, ?)` : ''}
      ORDER BY ${homeDisplayNameSql}, c.product_id LIMIT ?`,
    params: [...scope.params, ...page.locationId ? [page.locationId] : [], ...match?.params ?? [], ...page.after ?? [], page.size + 1],
    context: 'viewer',
  }
  const shown: BatchQuery = { query: `SELECT id AS product_id FROM ${MERGED_SET}`, params: [] }
  const organization = { query: 'merged_set.organization_id', params: [] }
  const priceAt = new Date().toISOString()
  const selection = mergeStatements(homeIds, [
    ...stayHomeQueries(organization, shown, { sql: '1', params: [] }, 'card', true, priceAt),
    mediaPlacementsQuery({ organizationId: { sql: organization.query }, ownerType: 'product', owners: stayCoverPlacementIds(organization, shown) }),
  ])
  return { queries: [selection.query], read: (rows: D1Result[]) => homesWithPhotosFrom(selection.read(rows[0]!), (home, row) => ({
    ...home, ...stayHomeCardState(row),
    // What a draft still needs before it can be published, which its tile names: enough photos, and a host whose profile guests can see.
    photo_count: Number(row.photo_count),
    assigned_member_id: row.assigned_member_id === null ? null : String(row.assigned_member_id), host_profile_published: Number(row.host_profile_published) === 1,
  }), priceAt) }
}

/** The viewer's homes by name with their cover photos, for a screen that lists them and nothing more of them: the same homes, and the same refusals, as every other home read. */
export function prepareStayHomeNames() {
  const organization = { query: BATCH_VIEWER.organization, params: [] }
  const [names] = stayHomeQueries(organization, null, viewerHomes(), 'name')
  return { queries: [names, mediaPlacementsQuery({ organizationId: { sql: organization.query }, ownerType: 'product',
    owners: stayCoverPlacementIds(organization, { query: `SELECT product_id FROM (${names.query})`, params: names.params }) })],
  read([homes, photoRows]: D1Result[]) {
    const photos = productPhotosFromPlacements(groupMediaPlacements(photoRows!.results))
    return (homes!.results as Array<Record<string, unknown>>).map((row) => {
      const { product_id, name, internal_name } = stayHomeIdentity(row)
      return { product_id, name, internal_name, photo: photos.get(product_id)?.map(stayPhoto)[0] ?? null }
    })
  } }
}

function stayHomeCardState(row: Record<string, unknown>) {
  return {
    live: Number(row.live) === 1, published: Number(row.published) === 1,
    listing_status: listingStatus(Number(row.website) === 1, row.listing_channels as string | null),
    channel: row.channel_stage === null ? null : {
      provider: 'channex' as const, status: Number(row.channel_enabled) === 1 ? 'connected' as const
        : row.channel_stage !== 'complete' || Number(row.channel_importing) === 1 ? 'importing' as const : 'disconnected' as const,
    },
  }
}

/** What a draft still needs before it can be published, in the order it is asked for: the nightly price, the photos, then a host whose profile guests can see. */
export function stayHomeNeeds(home: Pick<StayHome, 'base_price_minor' | 'host_profile_published'> & ({ photo_count: number } | Pick<StayHome, 'photos'>), locale: string) {
  const photos = 'photo_count' in home ? home.photo_count : home.photos.filter(photo => photo.kind === 'image').length
  return [
    ...home.base_price_minor === null ? [{ id: 'price' as const, label: platformText(locale, 'cms.add_a_nightly_price') }] : [],
    ...photos < STAY_SETUP_MIN_PHOTOS ? [{ id: 'photos' as const, label: platformText(locale, 'cms.add_count_photos', { count: STAY_SETUP_MIN_PHOTOS }) }] : [],
    ...home.host_profile_published ? [] : [{ id: 'host' as const, label: platformText(locale, 'cms.publish_your_host_profile') }],
  ]
}

export function prepareStayHomeDraftTargets(locationId: string | undefined, organization: string, role: string): BatchQuery {
  return { query: `SELECT c.product_id, c.internal_name AS label,
    (SELECT json_group_array(listing_id ORDER BY listing_id) FROM product_airbnb_listings
      WHERE organization_id = c.organization_id AND product_id = c.product_id) AS airbnb_listing_ids
    FROM product_stay_configs c
    JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    WHERE c.organization_id = CASE WHEN ${roleMatchesSql(role, rolesAllowing({ operations: ['update'] }))} THEN ${organization} END
      AND p.active = 1 AND ${presentProductSql('p')} AND NOT ${liveHomeSql('p')}
      ${locationId ? `AND ${homeListedAtSql}` : ''}
    ORDER BY c.internal_name, c.product_id`, params: locationId ? [locationId] : [] }
}

/** The viewer's homes' settings and nightly offers for a screen's batch, without the photos, rooms and accessibility it doesn't show. */
export function prepareStayHomeCores(productId: string | BatchQuery | null = null, includeInactive = false, organization = BATCH_VIEWER.organization) {
  const selected = includeInactive && productId === null ? { query: `SELECT product_id FROM product_stay_configs WHERE organization_id = ${organization}`, params: [] } : productId
  const queries = stayHomeQueries({ query: organization, params: [] }, selected, viewerHomes(), 'full', false, undefined, BATCH_VIEWER, includeInactive)
  return { queries, read: ([rows, prices]: D1Result[]): StayHomeCore[] => stayHomesFrom(includeInactive ? { ...rows!, results: rows!.results.filter(row => unitHomePresent(row as Record<string, unknown>)) } : rows!, prices!, stayHomeDetailsFrom) }
}

/** One home's settings and nightly offer for a screen's batch. */
export function prepareStayHomeCore(productId: string) {
  const plan = prepareStayHomeCores(productId)
  return { queries: plan.queries, read(rows: D1Result[]): StayHomeCore {
    const [home] = plan.read(rows)
    if (!home) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
    return home
  } }
}

/** Whether the viewer has any homes, with stored booking-channel observations when Today draws them. */
export function stayHomesPresenceQuery(includeListings: boolean): BatchQuery {
  const scope = viewerHomes(undefined, JOINED_VIEWER)
  return { query: `SELECT ${includeListings ? `c.product_id, ${homeDisplayNameSql} AS name, l.timezone, ${PUBLIC_STAY_SQL} AS website,
    ${homeListingChannelsSql('c.organization_id', 'c.product_id')} AS listing_channels` : '1 AS present'}
    FROM ${JOINED_VIEWER.join}product_stay_configs c
    JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
    JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
    WHERE c.organization_id = ${JOINED_VIEWER.organization} AND p.active = 1 AND ${presentProductSql('p')} AND ${scope.sql}
    ${includeListings ? '' : 'LIMIT 1'}`, params: scope.params }
}

export function prepareStayHomeDocument(productId: string) {
  const plan = prepareStayHomesDocument(productId)
  return { queries: plan.queries, read(rows: D1Result[]) {
    const [home] = plan.read(rows)
    if (!home) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
    return home
  } }
}

/** A home's settings and nightly offer, without its photos, rooms and accessibility. */
export type StayHomeCore = Omit<StayHome, 'photos' | 'photo_rooms' | 'accessibility'>
/** A home as a guest's quote reads it: without its host's booking channels. */
type GuestStayHome = Omit<StayHomeCore, 'listing_status'>
type StayHomeSelection = Omit<StayCalendarHome, 'photos'> & StayRestrictedWeekdays & Pick<StayHomeCore, 'can_manage_unit' | 'removed_at' | 'variant_id' | 'location_id' | 'base_price_tax_behavior'>

/** The statements that read homes and their nightly prices, for a caller's batch; `organization` is SQL naming the organization. */
function stayHomeQueries(
  organization: BatchQuery,
  product: string | BatchQuery | null,
  scope: { sql: string; params: unknown[] },
  projection: 'full' | 'calendar' | 'night-editor' | 'card' | 'name' = 'full',
  driveFromIds = false,
  priceAt?: string,
  viewer = BATCH_VIEWER,
  includeRemovedWithStays: boolean | 'booked' = false,
): [BatchQuery, BatchQuery] {
  const target = typeof product === 'string' ? { query: '?', params: [product] } : product
  const full = projection === 'full'
  const card = projection === 'card'
  const publicBooking = scope.sql === PUBLIC_STAY_SQL
  const selected = driveFromIds && target
  const listingColumns = projection === 'name' || projection === 'night-editor' || publicBooking ? ''
    : `${PUBLIC_STAY_SQL} AS website, ${homeListingChannelsSql('c.organization_id', 'c.product_id')} AS listing_channels, `
  const cardStatus = `, COALESCE((SELECT pp.published FROM product_publications pp WHERE pp.organization_id = c.organization_id AND pp.product_id = c.product_id), 0) AS published,
    ${liveHomeSql('p')} AS live, m.enabled AS channel_enabled, m.import_stage AS channel_stage`
  return [{
    query: `
    SELECT p.id AS product_id, (SELECT json_group_array(v.id) FROM product_variants v WHERE v.organization_id = c.organization_id AND v.product_id = c.product_id) AS variant_ids,
           p.name, ${includeRemovedWithStays === true ? `p.removed_at, CASE WHEN p.removed_at IS NULL THEN '[]' ELSE ${unitHomeStaysSql('c')} END AS unit_stays, ${unitManageSql('c', viewer.member, viewer.role!)} AS can_manage_unit,` : ''} c.unit_id, ${homeDisplayNameSql} AS internal_name, c.location_id, l.timezone, l.address, o.default_currency
           ${projection === 'name' ? '' : `, ${listingColumns}b.min_nights, b.confirmation_mode, b.calendar_rules, b.weekend_adjustment_percent, b.restricted_checkin_weekdays, b.restricted_checkout_weekdays, b.cancellation_policy, b.long_term_cancellation_policy, b.non_refundable_option
           ${full ? `, p.updated_at, p.description, p.details_json, l.latitude, l.longitude, l.stay_map_sharing,
           b.check_in_time, b.check_in_end_time, b.check_out_time, b.default_capacity AS max_guests,
           c.property_type_group, c.property_type, c.listing_type, c.total_floors, c.listing_floor, c.year_built, c.property_size, c.property_size_unit, c.bedrooms, c.beds, c.bathrooms, c.amenities,
           c.check_in_method, c.check_in_instructions, c.wifi_network, c.wifi_password,
           ${publicBooking ? 'p.tax_code, b.advance_notice_minutes, b.party_size_min, b.party_size_max, b.minimum_guest_age, b.accessibility_contact_required,' : ''}
           c.directions, c.house_manual, c.checkout_instructions, json_array_length(c.turnover_checklist) AS turnover_checklist_items, assigned_member.id AS assigned_member_id, assigned_user.name AS assigned_member_name, b.questions,
           EXISTS(SELECT 1 FROM member_scheduling ms WHERE ms.organization_id = c.organization_id
             AND ms.member_id = b.assigned_member_id AND ${PUBLISHED_PROFILE_SQL}) AS host_profile_published
           ${cardStatus},
           (SELECT json_group_array(json_object('listing_id', listing_id, 'channel_id', channel_id, 'enabled', enabled, 'import_stage', import_stage))
              FROM (SELECT l.listing_id, l.channel_id, l.enabled, l.import_stage FROM product_airbnb_listings l
                WHERE l.organization_id = p.organization_id AND l.product_id = p.id
                ORDER BY l.listing_id)) AS airbnb_listings ` : `${card ? `${cardStatus}, EXISTS(SELECT 1 FROM product_airbnb_listings a
                  WHERE a.organization_id = c.organization_id AND a.product_id = c.product_id AND a.import_stage <> 'complete') AS channel_importing,
                  (SELECT COUNT(DISTINCT mp.asset_id) FROM media_placements mp JOIN media_assets photo ON photo.organization_id = mp.organization_id AND photo.id = mp.asset_id AND photo.status = 'active' AND photo.kind = 'image'
                    WHERE mp.owner_type = 'product' AND mp.owner_id = c.product_id AND mp.organization_id = c.organization_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active') AS photo_count,
                  b.assigned_member_id, EXISTS(SELECT 1 FROM member_scheduling ms WHERE ms.organization_id = c.organization_id
                    AND ms.member_id = b.assigned_member_id AND ${PUBLISHED_PROFILE_SQL}) AS host_profile_published` : ''}
                ${card ? '' : `, ${listingGrantSql('c.organization_id', 'c.product_id', viewer.member, 'update', viewer.role)} AS can_edit_nights`}`}`}
      FROM ${selected ? `(${selected.query}) selected CROSS JOIN product_stay_configs c ON c.product_id = selected.product_id` : 'product_stay_configs c'}
      JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
      JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
      JOIN organization o ON o.id = c.organization_id
      ${full ? `LEFT JOIN member assigned_member ON assigned_member.organizationId = b.organization_id AND assigned_member.id = b.assigned_member_id
      LEFT JOIN user assigned_user ON assigned_user.id = assigned_member.userId` : ''}
      ${full || card ? "LEFT JOIN product_channel_mappings m ON m.organization_id = c.organization_id AND m.product_id = c.product_id AND m.provider = 'channex'" : ''}
     WHERE c.organization_id = ${organization.query} AND ${includeRemovedWithStays === 'booked' ? '1' : includeRemovedWithStays ? unitHomePresentSql('c', 'p') : presentProductSql('p')} ${selected ? '' : target ? `AND c.product_id IN (${target.query})` : 'AND p.active = 1'} AND ${scope.sql}
     ORDER BY ${homeDisplayNameSql}, p.id`,
    params: selected ? [...selected.params ?? [], ...organization.params!, ...scope.params] : [...organization.params!, ...target?.params ?? [], ...scope.params],
  }, {
    // Homes' variants first, then each one's base price by its own index: read from the
    // organization's prices it walked every dated night of every home (13,034 rows for 61 prices).
    query: `SELECT pr.id, pr.active, pr.currency, pr.location_id, pr.type, pr.recurring_interval, pr.recurring_interval_count,
      pr.valid_from_at, pr.valid_until_at, pr.unit_amount, pr.tax_behavior, v.product_id
      FROM ${selected ? `(${selected.query}) selected CROSS JOIN product_variants v ON v.product_id = selected.product_id` : `product_stay_configs c
      JOIN product_variants v ON v.organization_id = c.organization_id AND v.product_id = c.product_id`}
      CROSS JOIN prices pr INDEXED BY prices_stay_date_unique ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
     WHERE ${selected ? 'v' : 'c'}.organization_id = ${organization.query} ${!selected && target ? `AND v.product_id IN (${target.query})` : ''} AND v.active = 1 AND pr.stay_date IS NULL AND pr.weekend = 0
       ${priceAt ? `AND pr.active = 1 AND pr.type = 'one_time' AND pr.currency = (SELECT default_currency FROM organization WHERE id = v.organization_id)
         AND (pr.valid_from_at IS NULL OR pr.valid_from_at <= ?) AND (pr.valid_until_at IS NULL OR pr.valid_until_at > ?)` : ''}
     ORDER BY v.sort_order, v.id`,
    params: [...selected ? selected.params ?? [] : [], ...organization.params!, ...selected ? [] : target?.params ?? [], ...priceAt ? [priceAt, priceAt] : []],
  }]
}

/** What every read of a home needs to be true of it: a name, its one variant, and a currency Blawby takes. */
function stayHomeIdentity(row: Record<string, unknown>) {
  if (typeof row.internal_name !== 'string' || !row.internal_name.trim()) throw new Error(`Home ${row.product_id} has no display name`)
  const variants = JSON.parse(String(row.variant_ids)) as string[]
  if (variants.length !== 1) fail(409, 'HOME_PRICE_INVALID', `Home ${String(row.product_id)} has ${variants.length} variants; a home has exactly one`, 'variants')
  if (!isCurrencyCode(row.default_currency)) throw new Error(`The organization of home ${String(row.product_id)} has an unsupported default currency`)
  return { product_id: String(row.product_id), name: String(row.name), internal_name: row.internal_name, variant_id: variants[0]!, currency: row.default_currency }
}

/** Decode the home and its effective price for both calendar and listing reads. */
function stayHomesFrom<T extends StayHomeSelection>(
  rows: D1Result,
  prices: D1Result,
  project: (home: StayHomeSelection, row: Record<string, unknown>) => T,
  priceAt?: string,
): T[] {
  return (rows.results as Array<Record<string, unknown>>).map(stayHomeDecoder(prices, project, priceAt))
}

function stayHomeDecoder<T extends StayHomeSelection>(
  prices: D1Result,
  project: (home: StayHomeSelection, row: Record<string, unknown>) => T,
  priceAt?: string,
) {
  const pricesByHome = Map.groupBy(prices.results as Array<Price & { product_id: string }>, price => price.product_id)
  return (row: Record<string, unknown>) => {
    const { product_id, name, internal_name, variant_id, currency } = stayHomeIdentity(row)
    const own = (pricesByHome.get(product_id) ?? []).map(price => ({ ...price, active: Number(price.active) === 1 }))
    const base = selectPrice(own, { currency, location_id: String(row.location_id), at: priceAt })
    return project({
      ...row.can_manage_unit === undefined ? {} : { can_manage_unit: Number(row.can_manage_unit) === 1, removed_at: nullableText(row.removed_at) }, unit_id: nullableText(row.unit_id), product_id, variant_id, name, internal_name, location_id: String(row.location_id), timezone: String(row.timezone),
      currency, base_price_minor: base ? base.unit_amount : null, base_price_tax_behavior: base ? base.tax_behavior : null,
      min_nights: Number(row.min_nights), calendar_rules: readStayCalendarRules(row.calendar_rules, row.weekend_adjustment_percent, row.confirmation_mode),
      ...readStayRestrictedWeekdays(row),
      address: stayAddress(row.address),
      cancellation_policy: nullableText(row.cancellation_policy) as StayCancellationPolicy | null,
      long_term_cancellation_policy: nullableText(row.long_term_cancellation_policy) as StayLongTermCancellationPolicy | null,
      non_refundable_option: readStayAdditionalCancellationOption(row.non_refundable_option),
    }, row)
  }
}

function stayHomeDetailsFrom(home: StayHomeSelection, row: Record<string, unknown>): StayHomeCore {
  // A member who has left is nobody's responsibility; the stored id waits for reconcileResponsibilities to release it.
  if (row.assigned_member_id !== null && (typeof row.assigned_member_name !== 'string' || !row.assigned_member_name.trim())) fail(409, 'INVALID_HOME_RESPONSIBILITY', 'The assigned member has no name', 'assigned_member_id')
  const amenityAnswers = parseStayAmenityAnswers(JSON.parse(String(row.amenities)))
  const details = validateProductDetails('stay', JSON.parse(String(row.details_json)))
  validateStayAlarmDetails(details, amenityAnswers)
  const listings = JSON.parse(String(row.airbnb_listings)) as Array<{ listing_id: string; channel_id: string; enabled: 0 | 1; import_stage: string }>
  const airbnbListings = listings.map(({ listing_id, channel_id, enabled }) => ({
    listing_id, channel_id, enabled: enabled === 1, airbnb_editor_url: airbnbEditorUrl(listing_id, 'details'),
  }))
  return {
    ...home, confirmation_mode: stayConfirmationMode(row.confirmation_mode), updated_at: String(row.updated_at),
    check_in_time: nullableText(row.check_in_time), check_in_end_time: nullableText(row.check_in_end_time), check_out_time: nullableText(row.check_out_time), max_guests: Number(row.max_guests),
    description: String(row.description), published: Number(row.published) === 1, live: Number(row.live) === 1,
    listing_status: listingStatus(Number(row.website) === 1, row.listing_channels as string | null),
    latitude: nullableNumber(row.latitude), longitude: nullableNumber(row.longitude), stay_map_sharing: parseStayMapSharing(row.stay_map_sharing),
    property_type_group: nullableText(row.property_type_group) as StayPropertyTypeGroup | null,
    property_type: nullableText(row.property_type) as StayPropertyType | null,
    listing_type: nullableText(row.listing_type) as StayListingType | null,
    total_floors: nullableNumber(row.total_floors), listing_floor: nullableNumber(row.listing_floor), year_built: nullableNumber(row.year_built),
    property_size: nullableNumber(row.property_size), property_size_unit: nullableText(row.property_size_unit) as StayPropertySizeUnit | null,
    bedrooms: nullableNumber(row.bedrooms), beds: nullableNumber(row.beds), bathrooms: nullableNumber(row.bathrooms),
    amenities: amenityAnswers.filter(answer => answer.available).map(answer => answer.code), amenity_answers: amenityAnswers,
    smoke_detector_details: typeof details.smoke_detector_details === 'string' ? details.smoke_detector_details : null,
    carbon_monoxide_detector_details: typeof details.carbon_monoxide_detector_details === 'string' ? details.carbon_monoxide_detector_details : null,
    check_in_method: nullableText(row.check_in_method) as StayCheckInMethod | null,
    check_in_instructions: nullableText(row.check_in_instructions),
    wifi_network: nullableText(row.wifi_network), wifi_password: nullableText(row.wifi_password),
    directions: nullableText(row.directions), house_manual: nullableText(row.house_manual),
    checkout_instructions: JSON.parse(String(row.checkout_instructions)) as StayCheckoutInstruction[],
    turnover_checklist_items: Number(row.turnover_checklist_items),
    host_profile_published: Number(row.host_profile_published) === 1,
    assigned_member_id: row.assigned_member_id === null ? null : String(row.assigned_member_id),
    assigned_member_name: row.assigned_member_id === null ? null : row.assigned_member_name as string,
    ...(() => { const questions = parseStoredFormQuestions(String(row.questions)); return { questions, questions_revision: formQuestionsRevision(questions) } })(),
    channel: row.channel_stage === null ? null : {
      provider: 'channex',
      status: Number(row.channel_enabled) === 1 ? 'connected' : row.channel_stage !== 'complete' || listings.some(listing => listing.import_stage !== 'complete') ? 'importing' : 'disconnected',
    },
    airbnb_listings: airbnbListings,
    airbnb_listing_id: airbnbListings[0]?.listing_id ?? null,
    airbnb_editor_url: airbnbListings[0]?.airbnb_editor_url ?? null,
  }
}

/** A page of an Airbnb listing's editor, as Airbnb's own editor addresses it (read 2026-10-23). */
function airbnbEditorUrl(listingId: string, page: string): string {
  return `https://www.airbnb.com/hosting/listings/editor/${encodeURIComponent(listingId)}/${page}`
}

/**
 * The Airbnb listing fields Channex cannot write, each with the page of Airbnb's editor that holds it (read 2026-10-23)
 * and the `locked_attributes` names Airbnb gives it (`listing.` plus the listing_details key, read on STRUT's listings 2026-12-04).
 * Bedrooms and bathrooms are rooms of the photo tour and beds are its sleeping arrangements (read 2026-12-04).
 */
const AIRBNB_DATE_POLICY_HELP = 'https://www.airbnb.com/help/article/4049'
const airbnbDatePolicyUrl = (listingId: string) => `https://www.airbnb.com/multicalendar/${encodeURIComponent(listingId)}`

const AIRBNB_ONLY_FIELDS = {
  confirmation_mode: { page: 'details/instant-book', locks: [], help: 'https://www.airbnb.com/help/article/484',
    steps: 'Open Booking settings in the Listing editor. For review, turn Instant Book off. For instant, turn it on and have the host review the guest requirements before saving. Preserve the existing guest requirements unless the host explicitly changes them.' },
  date_cancellation_policy: { page: '', locks: [], help: '', steps: 'Open the calendar, select the specified nights, and open Custom settings → Cancellation policy. For a null value choose Reset to default. Review the dates and policy with the host before saving.' },
  name: { page: 'details/title', locks: ['listing.name'], help: 'finish-airbnb-title',
    steps: 'Open Title. If it is empty, enter value and save; if it differs from value, show the host both and replace it only once they agree.' },
  description: { page: 'details/description', locks: ['listing.descriptions'], help: 'finish-airbnb-description',
    steps: 'Open Description. If "Listing description" is empty, enter value and save; if it differs from value, show the host both and replace it only once they agree.' },
  photos: { page: 'details/photo-tour', locks: ['listing.images'], help: 'finish-airbnb-photos',
    steps: 'Open Photo tour, then All photos, then Add photos. Upload the file at the url of each value photo Airbnb lacks, and save. List any Airbnb photo value does not have and ask the host before removing it; ask before changing the order or the cover (value\'s first).' },
  amenities: { page: 'details/amenities', locks: ['listing.amenities'], help: 'finish-airbnb-amenities',
    steps: 'Open Amenities and turn on each amenity in value, found by its label, then save. List any amenity Airbnb has on that value lacks and ask the host before turning it off.' },
  max_guests: { page: 'details/number-of-guests', locks: ['listing.person_capacity'], help: 'finish-airbnb-guests',
    steps: 'Open Number of guests. It shows only the number between − and + buttons: press them until it reads value, and save.' },
  bedrooms: { page: 'details/photo-tour', locks: ['listing.bedrooms', 'listing.rooms'], help: 'finish-airbnb-rooms',
    steps: 'Open Photo tour, add or remove bedrooms until there are value, and save.' },
  bathrooms: { page: 'details/photo-tour', locks: ['listing.bathrooms', 'listing.rooms'], help: 'finish-airbnb-rooms',
    steps: 'Open Photo tour, add or remove full bathrooms until there are value (a .5 is a half bath), and save.' },
  beds: { page: 'details/sleeping-arrangements', locks: ['listing.beds', 'listing.rooms'], help: 'finish-airbnb-beds',
    steps: 'Open Sleeping arrangements and compare the bed counts with the host. Make any agreed changes in Airbnb\'s photo tour.' },
  check_in_method: { page: 'arrival/check-in-method', locks: ['listing.check_in_option'], help: 'finish-airbnb-check-in-method',
    steps: 'Open Check-in method, choose value.method_label, enter value.instructions as its instructions if Airbnb has none (show the host both if it differs), and save.' },
  wifi: { page: 'arrival/wifi-details', locks: ['listing.wifi_network', 'listing.wifi_password', 'listing.amenities.wireless_internet'], help: 'finish-airbnb-wifi',
    steps: 'Open Wifi details and enter value.network as the network name. Never type a password: ask the host to type the Wi‑Fi password themselves, then save.' },
  directions: { page: 'arrival/directions', locks: ['listing.directions'], help: 'finish-airbnb-directions',
    steps: 'Open Directions. If it is empty, enter value and save; if it differs, show the host both and replace it only once they agree.' },
  house_manual: { page: 'arrival/house-manual', locks: ['listing.house_manual'], help: 'finish-airbnb-house-manual',
    steps: 'Open House manual. If it is empty, enter value and save; if it differs, show the host both and replace it only once they agree.' },
} as const satisfies Record<AirbnbOnlyField, { page: string; locks: readonly string[]; help: string; steps: string }>
/** Blawby's help article that shows the host how to make one Airbnb-only change themselves. */
const airbnbHelpUrl = (field: AirbnbOnlyField) => field === 'date_cancellation_policy' ? AIRBNB_DATE_POLICY_HELP : field === 'confirmation_mode' ? AIRBNB_ONLY_FIELDS.confirmation_mode.help : `https://blawby.com/docs/${AIRBNB_ONLY_FIELDS[field].help}`
/** The Airbnb field each home field is part of. */
const AIRBNB_FIELD_OF: Record<string, AirbnbOnlyField> = {
  confirmation_mode: 'confirmation_mode', name: 'name', description: 'description', photos: 'photos', amenities: 'amenities', amenity_answers: 'amenities', max_guests: 'max_guests',
  bedrooms: 'bedrooms', bathrooms: 'bathrooms', beds: 'beds',
  check_in_method: 'check_in_method', check_in_instructions: 'check_in_method', wifi_network: 'wifi', wifi_password: 'wifi', directions: 'directions', house_manual: 'house_manual',
}

export type AirbnbUnsynced = Array<{ field: AirbnbOnlyField; airbnb_url: string; locked: boolean; help_url: string }>
/**
 * The Airbnb fields a save changed on a home syncing with Airbnb that Airbnb
 * will not receive, each with its page in the listing's Airbnb editor, so the
 * host can make the same change there. A field Airbnb has locked to connected
 * software links to the listing's Preferences, where the host unlocks it first.
 * Empty for a home not syncing, or a save of fields Airbnb receives or has none of.
 */
export async function airbnbUnsynced(env: ChannexEnv, home: StayHome, fields: readonly string[]): Promise<AirbnbUnsynced> {
  if (home.channel?.status !== 'connected') return []
  const changed = [...new Set(fields.flatMap(field => AIRBNB_FIELD_OF[field] ? [AIRBNB_FIELD_OF[field]] : []))]
  if (!changed.length) return []
  const listings = home.airbnb_listings.filter(listing => listing.enabled)
  const locks = changed.some(field => AIRBNB_ONLY_FIELDS[field].locks.length)
    ? await Promise.all(listings.map(listing => lockedListingAttributes(env, listing.channel_id, listing.listing_id))) : null
  return listings.flatMap((listing, index) => changed.map((field) => {
    const locked = locks?.[index]?.some(attribute => AIRBNB_ONLY_FIELDS[field].locks.some(lock => attribute === lock || attribute.startsWith(`${lock}.`))) ?? false
    return { field, airbnb_url: airbnbEditorUrl(listing.listing_id, locked ? 'preferences' : AIRBNB_ONLY_FIELDS[field].page), locked, help_url: airbnbHelpUrl(field) }
  }))
}

/** Airbnb refuses a photo file under 50 KB (read in its editor 2026-12-09). */
const AIRBNB_MIN_PHOTO_BYTES = 50 * 1024

/**
 * What an assistant needs to finish the named Airbnb-only fields of a home on Airbnb: for each, Blawby's value, the page of each synced
 * listing's editor that holds it, the steps there and the help article a host follows to do it themselves. A photo is its upload as stored, at a
 * URL Airbnb's editor can fetch; one Airbnb would refuse as too small has no URL and says so. Empty for a home not syncing with Airbnb.
 */
export async function airbnbFinish(db: DbClient, env: { NUXT_PUBLIC_PLATFORM_DOMAIN?: string }, home: StayHome, fields: readonly AirbnbOnlyField[]) {
  const listings = home.channel?.status === 'connected' ? home.airbnb_listings.filter(listing => listing.enabled) : []
  if (!listings.length || !fields.length) return []
  const pictures = home.photos.filter(photo => photo.kind === 'image')
  const stored = fields.includes('photos') && pictures.length ? new Map((await queryAll<{ id: string; provider: string; public_url: string | null; file_size: number | null }>(db,
    `SELECT a.id, a.provider, a.public_url, a.file_size FROM media_assets a WHERE a.id IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM media_placements mp WHERE mp.organization_id = a.organization_id AND mp.asset_id = a.id AND mp.owner_type = 'product' AND mp.owner_id = ?)`,
    [JSON.stringify(pictures.map(photo => photo.id)), home.product_id])).map(row => [row.id, row])) : new Map()
  const photo = (picture: StayPhoto) => {
    const asset = stored.get(picture.id)
    if (!asset || asset.file_size === null) throw new Error(`Photo ${picture.id} has no stored upload to send to Airbnb`)
    if (asset.file_size < AIRBNB_MIN_PHOTO_BYTES) return { url: null, caption: picture.alt_text, bytes: asset.file_size, too_small: true }
    const url = asset.provider === 'cloudflare_r2' ? asset.public_url : `${platformOrigin(env)}/api/public/media/${encodeURIComponent(picture.id)}/original`
    if (!url) throw new Error(`Photo ${picture.id} has no public file`)
    return { url, caption: picture.alt_text, bytes: asset.file_size, too_small: false }
  }
  const datePolicies = fields.includes('date_cancellation_policy') ? await queryAll(db, `SELECT date, cancellation_policy FROM product_nights
    WHERE product_id = ? AND date >= ? AND cancellation_policy IS NOT NULL ORDER BY date`,
  [home.product_id, homeToday(home.timezone)]) : []
  const values: Record<AirbnbOnlyField, () => unknown> = {
    date_cancellation_policy: () => datePolicies, confirmation_mode: () => home.confirmation_mode,
    name: () => home.name, description: () => home.description, amenities: () => home.amenities.map(code => ({ code, label: stayAmenities()[code].label })),
    max_guests: () => home.max_guests, bedrooms: () => home.bedrooms, bathrooms: () => home.bathrooms, beds: () => home.beds, photos: () => pictures.map(photo),
    check_in_method: () => ({ method: home.check_in_method, method_label: home.check_in_method && stayCheckInMethods()[home.check_in_method].label, instructions: home.check_in_instructions }),
    // The password is the host's to type: an assistant does not enter credentials.
    wifi: () => ({ network: home.wifi_network }),
    directions: () => home.directions, house_manual: () => home.house_manual,
  }
  const browserHandoff = 'If the host asked for this change on Airbnb, use ChatGPT or Claude with its browser extension in the host’s signed-in Airbnb browser. Open only the returned listing editors, apply only the requested fields and reload the editor to verify each save. Have the host handle sign-in, passwords and any locked field. If browser access is unavailable, give the host help_url for extension setup or manual steps, and report the Airbnb edit as pending.'
  return AIRBNB_ONLY_FIELD_KEYS.filter(field => fields.includes(field)).map(field => ({ field, value: values[field](), steps: `${browserHandoff} ${AIRBNB_ONLY_FIELDS[field].steps}`,
    airbnb_urls: listings.map(listing => field === 'date_cancellation_policy' ? airbnbDatePolicyUrl(listing.listing_id) : airbnbEditorUrl(listing.listing_id, AIRBNB_ONLY_FIELDS[field].page)), help_url: airbnbHelpUrl(field) }))
}

/**
 * The Airbnb-only fields a product save changed on a home syncing with Airbnb, each with its Airbnb editor page.
 * Without the product as it was (a replayed save), every supplied field counts as changed.
 */
export async function airbnbUnsyncedProductSave(db: DbClient, env: ChannexEnv | undefined, access: StayAccess, saved: Product, before: Product | null, patch: UpdateProductInput): Promise<AirbnbUnsynced> {
  if (saved.kind !== 'stay') return []
  const supplied = [...(['name', 'description'] as const).filter(field => patch[field] !== undefined), ...Object.keys(patch.stay ?? {})].filter(field => AIRBNB_FIELD_OF[field])
  const changed = before === null ? supplied : supplied.filter(field => {
    const value = (product: Product) => field === 'name' || field === 'description' ? product[field] : product.stay?.[field as keyof ProductStayConfig]
    return JSON.stringify(value(saved)) !== JSON.stringify(value(before))
  })
  if (!changed.length) return []
  if (!env) throw new Error('The saved home requires its organization environment to read its Airbnb listing')
  return await airbnbUnsynced(env, await readStayHome(db, access, saved.id), changed)
}

function nullableText(value: unknown): string | null {
  return value === null ? null : String(value)
}

function nullableNumber(value: unknown): number | null {
  return value === null ? null : Number(value)
}

function stayPhoto(item: MediaPlacementItem, position: number): StayPhoto {
  const url = mediaStillUrl(item)
  if ((item.kind !== 'image' && item.kind !== 'video') || !url) throw new Error(`Media asset ${item.asset_id} has no picture to show`)
  return { id: item.asset_id, kind: item.kind, url, width: item.width ?? null, height: item.height ?? null, alt_text: item.alt_text ?? null, position }
}

/** Every place to stay this caller may see: all of them for managers, their assigned homes for members. */
export async function listStayHomes(db: DbClient, access: StayAccess): Promise<StayHome[]> {
  await requireStays(db, access.organizationId)
  return await stayHomes(db, access, null)
}

export async function readStayHome(db: DbClient, access: StayAccess, productId: string): Promise<StayHome> {
  const [home] = await stayHomes(db, access, productId)
  if (!home) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
  return home
}

/** A new place to stay: the location it is at and its stay rules, checked. */
export interface NewStayHome {
  internal_name?: string
  name: string
  timezone: string
  address: string
  /** The unit and the neighbourhood, which only the home setup asks for on their own. */
  address_line_2?: string | null
  sublocality?: string | null
  city: string
  state: string | null
  /** ISO 3166-1 alpha-2, upper case. */
  country: string
  zip_code: string | null
  phone: string | null
  email: string | null
  check_in_time: string | null
  /** Null is a flexible end. */
  check_in_end_time: string | null
  check_out_time: string | null
  max_guests: number
  min_nights: number
  calendar_rules?: StayCalendarRules | null
  confirmation_mode?: LodgingConfirmationMode
  listing?: Pick<ProductStayConfig, 'property_type_group' | 'property_type' | 'bedrooms' | 'beds' | 'bathrooms'> & Partial<Pick<ProductStayConfig, 'listing_type' | 'amenities'>>
  description?: string
  details?: Parameters<typeof createProduct>[1]['product']['details']
  base_price_minor: number | null
  /** Left out, a new home starts on Airbnb's own: NEW_HOME_CANCELLATION_POLICIES. */
  cancellation_policy?: StayCancellationPolicy | null
  long_term_cancellation_policy?: StayLongTermCancellationPolicy | null
  /** Airbnb's non-refundable option, as the listing has it; left out, a new home offers none. */
  non_refundable_option?: boolean
  /** The member (member.id) who looks after the home and handles its stays. */
  assigned_member_id: string
}

/** A home's details read from a request body; each problem names its field. */
function homeDetails(body: Record<string, unknown>) {
  const text = (key: string, max: number, required: boolean): string | null => {
    const value = body[key]
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      if (required) fail(422, 'MISSING_DETAIL', `${key} is required`, key)
      return null
    }
    if (typeof value !== 'string' || value.trim().length > max) fail(422, 'INVALID_DETAIL', `${key} must be text of at most ${max} characters`, key)
    return value.trim()
  }
  const whole = (key: string, min: number, max: number, required: boolean): number | null => {
    const value = body[key]
    if (value === undefined || value === null) {
      if (required) fail(422, 'MISSING_DETAIL', `${key} is required`, key)
      return null
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(422, 'INVALID_DETAIL', `${key} must be a whole number from ${min} to ${max}`, key)
    return value
  }
  const timezone = (required: boolean) => {
    const value = text('timezone', 64, required)
    if (value !== null && !isValidTimezone(value)) fail(422, 'INVALID_DETAIL', 'Choose a valid time zone', 'timezone')
    return value
  }
  const time = (key: 'check_in_time' | 'check_in_end_time' | 'check_out_time', required: boolean) => {
    // A blank end is not a flexible one: only null clears it.
    if (key === 'check_in_end_time' && typeof body[key] === 'string' && !(body[key] as string).trim()) fail(422, 'INVALID_DETAIL', `${key} must be a 24-hour HH:MM time, or null for a flexible end`, key)
    const value = text(key, 5, required)
    if (value !== null && !TIME.test(value)) fail(422, 'INVALID_DETAIL', `${key} must be a 24-hour HH:MM time`, key)
    return value
  }
  return {
    text, timezone, time,
    name: (required: boolean) => text('name', PRODUCT_LIMITS.name, required),
    maxGuests: (required: boolean) => whole('max_guests', 1, 99, required),
    minNights: (required: boolean) => whole('min_nights', 1, MAX_STAY_NIGHTS, required),
    basePrice: () => whole('base_price_minor', 0, Number.MAX_SAFE_INTEGER, false),
  }
}

/** Read a new home's details from a request body; each problem names its field. */
export function stayHomeInput(body: Record<string, unknown>): NewStayHome {
  const { text, timezone, time, name, maxGuests, minNights, basePrice } = homeDetails(body)
  const policy = <K extends 'cancellation_policy' | 'long_term_cancellation_policy'>(key: K, codes: Record<NonNullable<NewStayHome[K]>, unknown>): Partial<Pick<NewStayHome, K>> => {
    const value = body[key]
    if (value === undefined) return {}
    if (value === null) return { [key]: null } as Partial<Pick<NewStayHome, K>>
    if (typeof value !== 'string' || !Object.hasOwn(codes, value)) fail(422, 'INVALID_DETAIL', `${key} must be one of ${Object.keys(codes).join(', ')}`, key)
    return { [key]: value } as Partial<Pick<NewStayHome, K>>
  }
  if (body.confirmation_mode !== undefined && !isLodgingConfirmationMode(body.confirmation_mode)) {
    fail(422, 'INVALID_DETAIL', 'Choose Instant Book or Approve all reservations', 'confirmation_mode')
  }
  const home: NewStayHome = {
    ...(body.confirmation_mode === undefined ? {} : { confirmation_mode: body.confirmation_mode }),
    name: name(true)!, ...(Object.hasOwn(body, 'internal_name') ? { internal_name: text('internal_name', PRODUCT_LIMITS.name, true)! } : {}), timezone: timezone(true)!,
    ...homeAddress(body), ...addressExtras(body),
    phone: text('phone', 32, false), email: text('email', 254, false),
    check_in_time: time('check_in_time', false), check_in_end_time: time('check_in_end_time', false), check_out_time: time('check_out_time', false),
    max_guests: maxGuests(true)!, min_nights: minNights(true)!,
    ...('calendar_rules' in body ? { calendar_rules: homeCalendarRules(body.calendar_rules) } : {}),
    base_price_minor: basePrice(),
    // Left out, the product writer gives a new home Airbnb's own; an empty one is refused before the location is made.
    ...policy('cancellation_policy', stayCancellationPolicies()),
    ...policy('long_term_cancellation_policy', stayLongTermCancellationPolicies()),
    ...(body.non_refundable_option === undefined ? {} : typeof body.non_refundable_option === 'boolean' ? { non_refundable_option: body.non_refundable_option }
      : fail(422, 'INVALID_DETAIL', 'non_refundable_option must be true or false', 'non_refundable_option')),
    assigned_member_id: text('assigned_member_id', 200, true)!,
  }
  if (home.email !== null && !isEmailAddress(home.email)) fail(422, 'INVALID_DETAIL', 'Enter a valid contact email', 'email')
  return home
}

function homeCalendarRules(value: unknown, retainedWeekend?: number, locale = 'en'): StayCalendarRules | null {
  try { return parseStayCalendarRules(value, retainedWeekend) }
  catch (error) {
    if (!(error instanceof StayCalendarRuleError)) throw error
    throw new HTTPError({ statusCode: 422, message: error.readerMessage(locale), data: { code: 'INVALID_DETAIL', field: error.field } })
  }
}

/** The unit and the neighbourhood of a new home's address, where they were given. */
function addressExtras(body: Record<string, unknown>): Pick<NewStayHome, 'address_line_2' | 'sublocality'> {
  const { text } = homeDetails(body)
  const address_line_2 = text('address_line_2', 200, false), sublocality = text('sublocality', 100, false)
  return { ...(address_line_2 ? { address_line_2 } : {}), ...(sublocality ? { sublocality } : {}) }
}

export function stayHomeSetupAddress(body: Record<string, unknown>) {
  return { ...homeAddress(body), ...addressExtras(body), timezone: homeDetails(body).timezone(true)! }
}

/** A home's address read from a request; each problem names its field under the prefix. */
function homeAddress(body: Record<string, unknown>, prefix = ''): Pick<NewStayHome, 'address' | 'city' | 'state' | 'country' | 'zip_code'> {
  const { text } = homeDetails(body)
  const named = <T>(read: () => T): T => {
    try { return read() } catch (error) {
      if (prefix && error instanceof HTTPError && typeof (error.data as { field?: unknown })?.field === 'string') {
        const data = error.data as { code: string; field: string }
        fail(error.status, data.code, error.message, `${prefix}${data.field}`)
      }
      throw error
    }
  }
  const address = named(() => ({
    address: text('address', 200, true)!, city: text('city', 100, true)!, state: text('state', 100, false),
    country: text('country', 2, true)!.toUpperCase(), zip_code: text('zip_code', 32, false),
  }))
  if (!/^[A-Z]{2}$/.test(address.country)) fail(422, 'INVALID_DETAIL', 'country must be a two-letter ISO country code', `${prefix}country`)
  return address
}

/** What the home is and offers: product stay settings, checked by the product writer. */
const LISTING_FIELDS = ['property_type_group', 'property_type', 'listing_type', 'total_floors', 'listing_floor', 'year_built', 'property_size', 'property_size_unit', 'bedrooms', 'beds', 'bathrooms', 'amenities', 'amenity_answers', 'cancellation_policy', 'long_term_cancellation_policy', 'non_refundable_option'] as const
/** The arrival guide: private columns only this module reads and writes. */
const ARRIVAL_FIELDS = [...Object.keys(STAY_ARRIVAL_TEXT_LIMITS) as Array<keyof typeof STAY_ARRIVAL_TEXT_LIMITS>, 'check_in_method', 'checkout_instructions'] as const
const LOCATION_FIELDS = ['address', 'latitude', 'longitude', 'stay_map_sharing'] as const
const EDITABLE_HOME_FIELDS = ['internal_name', 'name', 'description', 'published', 'timezone', 'check_in_time', 'check_in_end_time', 'check_out_time', 'max_guests', 'min_nights', 'calendar_rules', 'base_price_minor',
  'updated_at', 'assigned_member_id', 'questions', 'expected_questions_revision', 'check_in_photo_ids', ...LISTING_FIELDS, ...Object.values(STAY_ALARM_DETAIL_KEYS), ...ARRIVAL_FIELDS, ...LOCATION_FIELDS] as const

/**
 * The check-in photos a save names, in order, and the saved ones it drops. Each named photo is
 * already this home's: a saved check-in photo, or a private upload made for its check-in
 * (home-checklists.ts storePrivateHomePhoto), so none is a public file or another home's.
 */
async function checkInPhotoIds(db: DbClient, organizationId: string, productId: string, value: unknown): Promise<{ ids: string[]; dropped: string[] }> {
  if (value !== null && (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id) || new Set(value).size !== value.length || value.length > MAX_ORDERED_MEDIA_ASSETS)) {
    fail(422, 'INVALID_DETAIL', `check_in_photo_ids must list up to ${MAX_ORDERED_MEDIA_ASSETS} different photo ids, or be null`, 'check_in_photo_ids')
  }
  const ids = (value ?? []) as string[]
  const held = await queryAll<{ asset_id: string; slot: string }>(db, `SELECT mp.asset_id, mp.slot FROM media_placements mp
    JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.kind = 'image' AND ma.status = 'active'
    WHERE mp.organization_id = ? AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.status = 'active' AND (mp.slot = 'check_in' OR mp.slot GLOB '${CHECK_IN_UPLOAD_SLOT}*')`,
  [organizationId, productId])
  const owned = new Set(held.map(row => row.asset_id))
  if (ids.some(id => !owned.has(id))) fail(422, 'INVALID_DETAIL', 'Upload check-in photos from the check-in method screen', 'check_in_photo_ids')
  return { ids, dropped: [...new Set(held.filter(row => row.slot === 'check_in' && !ids.includes(row.asset_id)).map(row => row.asset_id))] }
}

/** A home's check-in photos replaced by `ids`, in order; the uploads they came from are no longer pending. */
function checkInPhotoWrites(organizationId: string, productId: string, ids: string[], now: string): BatchQuery[] {
  return [{
    query: `DELETE FROM media_placements WHERE organization_id = ? AND owner_type = 'product' AND owner_id = ?
      AND (slot = 'check_in' OR (slot GLOB '${CHECK_IN_UPLOAD_SLOT}*' AND asset_id IN (SELECT value FROM json_each(?))))`,
    params: [organizationId, productId, d1JsonStringSet(ids)],
  }, ...ids.map((assetId, sortOrder) => buildMediaPlacementInsertQuery({ organizationId, ownerType: 'product', ownerId: productId, slot: 'check_in', assetId, sortOrder, createdAt: now, updatedAt: now }))]
}

/** The arrival guide fields a request names, checked; each problem names its field. */
/** A home's arrival guide as writes for the product batch that saves it, or null when the body changes none of it. */
export async function planHomeArrivalGuide(db: DbClient, input: { organizationId: string; actorId: string; home: StayHome; productId: string; body: Record<string, unknown>; locale: string }) {
  const arrival = arrivalPatch(input.body)
  // Clearing a guide field a scheduled message still names is refused before anything is written.
  if (Object.values(arrival).some(value => value === null || value === '[]')) {
    const messages = homeMessagesQuery(input.organizationId, input.productId)
    requireUnusedHomeVariables({ stay: { ...input.home }, details: {} }, { stay: { ...input.home, ...arrival }, details: {} }, await queryAll<HomeMessageRow>(db, messages.query, messages.params), input.locale)
  }
  const checkInPhotos = 'check_in_photo_ids' in input.body ? await checkInPhotoIds(db, input.organizationId, input.productId, input.body.check_in_photo_ids) : null
  const columns = Object.keys(arrival)
  if (!columns.length && !checkInPhotos) return null
  const at = new Date().toISOString()
  const writes: BatchQuery[] = [{
    query: `UPDATE product_stay_configs SET ${columns.map(column => `${column} = ?, `).join('')}updated_at = ?, updated_by = ? WHERE organization_id = ? AND product_id = ?`,
    params: [...columns.map(column => arrival[column]!), at, input.actorId, input.organizationId, input.productId],
    ...('check_in_instructions' in arrival || checkInPhotos ? { event: { type: 'stay.guide_changed' as const, organization_id: input.organizationId, product_id: input.productId } } : {}),
  }, organizationEventQuery({ organizationId: input.organizationId, locationId: input.home.location_id, actorId: input.actorId, eventType: 'stay.instructions_updated', entityType: 'stay_home', entityId: input.productId,
    metadata: { fields: [...columns, ...checkInPhotos ? ['check_in_photo_ids'] : []].sort().join(',') }, onlyIfPreviousChangedOneRow: true }),
  ...checkInPhotos ? checkInPhotoWrites(input.organizationId, input.productId, checkInPhotos.ids, at) : [],
  // A home without its stay settings refuses the whole batch.
  { query: `UPDATE products SET updated_at = NULL WHERE organization_id = ? AND id = ? AND NOT EXISTS (SELECT 1 FROM product_stay_configs WHERE organization_id = ? AND product_id = ?)`,
    params: [input.organizationId, input.productId, input.organizationId, input.productId] }]
  return { columns, at, writes, dropped: checkInPhotos?.dropped ?? [] }
}

/** After a guide is saved: a photo the host took out of it is no one's, so its private file goes with it. Every one is attempted, and failures are reported together. */
export async function finishHomeArrivalGuide(db: DbClient, env: CloudflareEnv, access: StayAccess, dropped: string[]) {
  const deletions = await Promise.allSettled(dropped.map(assetId => deleteMediaAsset(db, env, assetId, access.organizationId, access.actorId)))
  const undeleted = deletions.flatMap((result, index) => result.status === 'rejected' ? [`${dropped[index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : [])
  if (undeleted.length) throw new Error(`The guide was saved, but these removed check-in photos were not deleted: ${undeleted.join('; ')}`)
}

function arrivalPatch(body: Record<string, unknown>): Record<string, string | null> {
  const patch: Record<string, string | null> = {}
  for (const [key, max] of Object.entries(STAY_ARRIVAL_TEXT_LIMITS)) {
    if (!(key in body)) continue
    const value = body[key]
    // A wifi password is kept exactly as typed; spaces can be part of it.
    const text = typeof value === 'string' ? (key === 'wifi_password' ? value : value.trim()) : value
    if (text !== null && (typeof text !== 'string' || !text.trim() || text.length > max)) fail(422, 'INVALID_DETAIL', `${key} must contain 1 to ${max} characters, or null`, key)
    patch[key] = text as string | null
  }
  if ('check_in_method' in body) {
    const method = body.check_in_method
    if (method !== null && !isStayCheckInMethod(method)) fail(422, 'INVALID_DETAIL', `check_in_method must be one of ${Object.keys(stayCheckInMethods()).join(', ')}, or null`, 'check_in_method')
    patch.check_in_method = method as string | null
  }
  if ('checkout_instructions' in body) {
    const list = body.checkout_instructions
    if (!Array.isArray(list)) fail(422, 'INVALID_DETAIL', 'checkout_instructions must list { task, details } entries', 'checkout_instructions')
    const tasks = new Set<string>()
    const instructions = list.map((entry: unknown, index): StayCheckoutInstruction => {
      const field = `checkout_instructions[${index}]`
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) fail(422, 'INVALID_DETAIL', `${field} must be { task, details }`, field)
      const { task, details, ...rest } = entry as Record<string, unknown>
      if (Object.keys(rest).length) fail(422, 'INVALID_DETAIL', `${field} takes only task and details`, `${field}.${Object.keys(rest)[0]}`)
      if (typeof task !== 'string' || !Object.hasOwn(stayCheckoutTasks(), task)) fail(422, 'INVALID_DETAIL', `${field}.task must be one of ${Object.keys(stayCheckoutTasks()).join(', ')}`, `${field}.task`)
      if (tasks.has(task)) fail(422, 'INVALID_DETAIL', `${field}.task is already listed`, `${field}.task`)
      tasks.add(task)
      const text = typeof details === 'string' ? details.trim() : details
      if (text !== null && (typeof text !== 'string' || !text || text.length > STAY_CHECKOUT_DETAILS_LIMIT)) fail(422, 'INVALID_DETAIL', `${field}.details must contain 1 to ${STAY_CHECKOUT_DETAILS_LIMIT} characters, or null`, `${field}.details`)
      if (task === 'additional' && text === null) fail(422, 'INVALID_DETAIL', 'Additional requests need their details', `${field}.details`)
      return { task: task as StayCheckoutTask, details: text as string | null }
    })
    patch.checkout_instructions = JSON.stringify(instructions)
  }
  return patch
}

/** The location fields a request names, as the location writer takes them. */
function locationPatch(body: Record<string, unknown>): UpdateLocationInput {
  const patch: UpdateLocationInput = {}
  if ('address' in body) {
    const value = body.address
    if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(422, 'INVALID_DETAIL', 'address must be { address, city, state, country, zip_code }', 'address')
    const unknown = Object.keys(value).find(key => !['address', 'city', 'state', 'country', 'zip_code'].includes(key))
    if (unknown) fail(422, 'INVALID_DETAIL', `address.${unknown} is not part of an address`, `address.${unknown}`)
    patch.address = postalAddress(homeAddress(value as Record<string, unknown>, 'address.'))
  }
  if ('latitude' in body) patch.latitude = body.latitude as number | null
  if ('longitude' in body) patch.longitude = body.longitude as number | null
  if ('stay_map_sharing' in body) {
    try { patch.stay_map_sharing = parseStayMapSharing(body.stay_map_sharing) } catch (error) { fail(422, 'INVALID_DETAIL', error instanceof Error ? error.message : 'Invalid location sharing', 'stay_map_sharing') }
  }
  const pin = coordinatesFailure(patch, 'write')
  if (pin) fail(422, 'INVALID_DETAIL', pin.error, pin.field)
  return patch
}

/** Join the explicitly named home's unit, or remove this home. The relation never touches channel mappings or night rows. */
/** Changing a unit, or opening a night every home of it shares, requires update access to every home of each named home's unit. */
async function requireUnitManage(db: DbClient, access: StayAccess, productIds: readonly string[], field: string) {
  const refused = () => fail(403, 'STAY_ROLE_REQUIRED', 'This change requires access to every home sharing the unit.', field)
  if (access.manage && access.operationalOnly) refused()
  if (!access.manage && await queryFirst(db, `SELECT 1 FROM product_stay_configs source
    WHERE source.organization_id = ? AND source.product_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organizationId = source.organization_id AND m.userId = ? AND ${unitManageSql('source', 'm.id', 'm.role')}) LIMIT 1`,
  [access.organizationId, JSON.stringify(productIds), access.userId])) refused()
}

/** A unit left with one present home is no unit: that home, and any removed home still carrying it, leave it in the same batch. */
export function loneUnitQuery(organizationId: string, unitId: string): BatchQuery {
  return { query: `UPDATE product_stay_configs SET unit_id = NULL WHERE organization_id = ? AND unit_id = ?
      AND (SELECT COUNT(*) FROM product_stay_configs peer JOIN products peer_home ON peer_home.organization_id = peer.organization_id AND peer_home.id = peer.product_id AND ${presentProductSql('peer_home')}
        WHERE peer.organization_id = ? AND peer.unit_id = ?) <= 1`, params: [organizationId, unitId, organizationId, unitId] }
}

/**
 * Removing a home of a unit: the other homes' channel calendars are queued from
 * today, so nights its blocks closed reopen there, and the home leaves the unit,
 * taking a lone remaining home out with it. Runs before the removal in its batch.
 */
export async function unitHomeRemovalQueries(db: DbClient, organizationId: string, productId: string): Promise<BatchQuery[]> {
  const home = await queryFirst<{ unit_id: string | null; timezone: string }>(db, `SELECT c.unit_id, l.timezone FROM product_stay_configs c
    JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id WHERE c.organization_id = ? AND c.product_id = ?`, [organizationId, productId])
  if (!home?.unit_id) return []
  const from = homeToday(home.timezone)
  return [
    pendingConnectedChannelNightsQuery(organizationId, [{ product_id: productId, dates: nightDates([[from, addLocalDays(from, STAY_CALENDAR_DAYS)]]) }], new Date().toISOString(), null, 'siblings'),
    { query: 'UPDATE product_stay_configs SET unit_id = NULL WHERE organization_id = ? AND product_id = ?', params: [organizationId, productId] },
    loneUnitQuery(organizationId, home.unit_id),
  ]
}

/** The nights two homes both hold from today: their reservations and pending requests, which sharing availability would turn into a double booking. */
const unitOverlapSql = `FROM occupied_stay_nights mine
  JOIN occupied_stay_nights theirs ON theirs.organization_id = mine.organization_id AND theirs.product_id = ? AND theirs.date = mine.date AND theirs.booking_id <> mine.booking_id
  WHERE mine.organization_id = ? AND mine.product_id = ? AND mine.source_product_id = mine.product_id AND mine.date >= ?`

export async function setStayUnit(db: DbClient, env: CloudflareEnv, access: StayAccess, productId: string, unit_with_product_id: unknown, locale = 'en') {
  if (access.manage && access.operationalOnly) fail(403, 'STAY_ROLE_REQUIRED', 'This change requires access to every home sharing the unit.', 'unit_with_product_id')
  const homeAccess = await stayOperationAccess(db, access, { listingId: productId })
  const home = await readStayHome(db, homeAccess, productId)
  if (unit_with_product_id !== null && (typeof unit_with_product_id !== 'string' || !unit_with_product_id.trim() || unit_with_product_id === productId)) fail(422, 'INVALID_STAY_FIELD', 'Choose another home of this business', 'unit_with_product_id')
  const targetAccess = unit_with_product_id === null ? null : await stayOperationAccess(db, access, { listingId: unit_with_product_id as string })
  const target = unit_with_product_id === null ? null : await readStayHome(db, targetAccess!, unit_with_product_id as string)
  if (target && target.timezone !== home.timezone) fail(422, 'INVALID_STAY_FIELD', 'Homes sharing a unit must use the same time zone.', 'unit_with_product_id')
  const now = new Date().toISOString()
  const requested = JSON.stringify([productId, ...target ? [target.product_id] : []])
  await requireUnitManage(db, access, [productId, ...target ? [target.product_id] : []], 'unit_with_product_id')

  const members = {
    query: `SELECT DISTINCT sibling.product_id, sibling.location_id FROM product_stay_configs source
      JOIN product_stay_configs sibling ON sibling.organization_id = source.organization_id
        AND (sibling.product_id = source.product_id OR (source.unit_id IS NOT NULL AND sibling.unit_id = source.unit_id))
      JOIN products member_home ON member_home.id = sibling.product_id AND member_home.organization_id = sibling.organization_id AND member_home.removed_at IS NULL
      WHERE source.organization_id = ? AND source.product_id IN (SELECT value FROM json_each(?))`,
    params: [access.organizationId, requested],
  }
  const from = homeToday(home.timezone), to = addLocalDays(from, STAY_CALENDAR_DAYS)
  const dates = nightDates([[from, to]])
  const joining = target && !(home.unit_id && home.unit_id === target.unit_id)
  const overlapParams = target ? [target.product_id, access.organizationId, productId, from] : []
  const results = await executeBatch(db, [
    ...(joining ? [{ query: `SELECT CASE WHEN EXISTS (SELECT 1 ${unitOverlapSql}) THEN json_extract('{}', 'STAY_UNIT_OVERLAP') END`, params: overlapParams }] : []),
    { query: `SELECT CASE WHEN (SELECT COUNT(*) FROM product_stay_configs c
        JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
        WHERE c.organization_id = ? AND c.product_id IN (SELECT value FROM json_each(?)) AND p.kind = 'stay' AND ${presentProductSql('p')}) = ?
        THEN NULL ELSE json_extract('{}', 'STAY_UNIT_HOME_CHANGED') END`,
      params: [access.organizationId, requested, target ? 2 : 1] },
    members,
    pendingConnectedChannelNightsQuery(access.organizationId, [{ product_id: productId, dates }], now, null, 'unit'),
    ...(target ? [
      pendingConnectedChannelNightsQuery(access.organizationId, [{ product_id: target.product_id, dates }], now, null, 'unit'),
      { query: 'UPDATE product_stay_configs SET unit_id = COALESCE(unit_id, ?) WHERE organization_id = ? AND product_id = ?', params: [crypto.randomUUID(), access.organizationId, target.product_id] },
    ] : []),
    { query: `UPDATE product_stay_configs SET unit_id = ${target ? '(SELECT unit_id FROM product_stay_configs WHERE organization_id = ? AND product_id = ?)' : 'NULL'},
        updated_at = ?, updated_by = ? WHERE organization_id = ? AND product_id = ?`,
      params: [...target ? [access.organizationId, target.product_id] : [], now, access.actorId, access.organizationId, productId] },
    ...(home.unit_id && home.unit_id !== target?.unit_id ? [loneUnitQuery(access.organizationId, home.unit_id)] : []),
    pendingConnectedChannelNightsQuery(access.organizationId, [{ product_id: productId, dates }], now, null, 'unit'),
    members,
  ], { operation: 'Set home unit' }).catch(async (cause: unknown) => {
    if (String(cause).includes('STAY_UNIT_HOME_CHANGED')) fail(409, 'STAY_HOME_CHANGED', 'A selected home changed. Reload and choose it again.', 'unit_with_product_id')
    if (String(cause).includes('STAY_UNIT_OVERLAP')) {
      const nights = await queryAll<{ date: string }>(db, `SELECT DISTINCT mine.date ${unitOverlapSql} ORDER BY mine.date`, overlapParams)
      const day = (date: string) => new Date(`${date}T00:00:00Z`)
      const shown = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
      const first = nights[0]!.date, last = nights.at(-1)!.date
      fail(409, 'STAY_UNIT_OVERLAP', platformText(locale, 'cms.both_homes_have_reservations_on_value_1', { value_1: first === last ? shown.format(day(first)) : `${shown.format(day(first))}–${shown.format(day(last))}` }), 'unit_with_product_id')
    }
    throw cause
  })
  const affected = [...new Map([results[joining ? 2 : 1]!, results.at(-1)!].flatMap(row => row.results as Array<{ product_id: string; location_id: string }>).map(row => [row.product_id, row])).values()]
  let channel_push: SuccessfulChannelPush | null = null
  for (const other of affected) {
    const completed = await completeChannelPush(await pushNights(db, env, access, other.product_id, [[from, to]], 'saved'), { product_id: other.product_id, ranges: [[from, to]] }, async () => {
      await publishStayInvalidation(env, { type: 'nights.changed', organization_id: access.organizationId, location_id: other.location_id, product_id: other.product_id, booking_id: null }, { updated_at: now })
      return {}
    })
    if (channel_push?.state !== 'pending' || completed.channel_push?.state === 'pending') channel_push = completed.channel_push
  }
  await publishBusinessInvalidation(env, access.organizationId)
  return { home: await readStayHome(db, homeAccess, productId), channel_push, airbnb_unsynced: [] }
}

/**
 * Change a home's details. Fields left out keep their value. Its time zone is
 * its location's, so it moves every home at that location. Who looks after it
 * is a member (member.id) of this organization, or null. On a
 * connected home, a new base price or minimum stay is pushed for the nights
 * ahead, because nights without their own value use them.
 */
export async function updateStayHome(env: CloudflareEnv, db: DbClient, access: StayAccess, productId: string, body: Record<string, unknown>, locale: string, stayImport?: StayImportWrite, nativeWeekend = false): Promise<{ home: StayHome; channel_push: SuccessfulChannelPush | null; airbnb_unsynced: AirbnbUnsynced }> {
  if ('unit_with_product_id' in body) {
    if (Object.keys(body).some(key => !['unit_with_product_id', 'updated_at'].includes(key))) fail(422, 'INVALID_DETAIL', 'Change the shared availability on its own: send unit_with_product_id without other changes.', 'unit_with_product_id')
    return setStayUnit(db, env, access, productId, body.unit_with_product_id, locale)
  }
  requireManager(access)
  const home = await readStayHome(db, access, productId)
  const unknown = Object.keys(body).find(key => !(EDITABLE_HOME_FIELDS as readonly string[]).includes(key))
  if (unknown) fail(422, 'INVALID_DETAIL', `${unknown} cannot be changed here`, unknown)
  if (!Object.keys(body).some(key => key !== 'updated_at')) fail(422, 'INVALID_DETAIL', 'Name at least one detail to change')
  const updatedAt = body.updated_at
  if (updatedAt !== undefined && (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))) fail(422, 'INVALID_DETAIL', 'Provide the Product updated_at value from the latest read', 'updated_at')
  for (const key of ['internal_name', 'name', 'timezone', 'max_guests', 'min_nights'] as const) {
    const value = body[key]
    if (key in body && (value === null || (typeof value === 'string' && !value.trim()))) fail(422, 'INVALID_DETAIL', `${key} cannot be empty`, key)
  }
  const { timezone, time, name, maxGuests, minNights, basePrice } = homeDetails(body)
  // Every field is checked before anything is written.
  const zone = timezone(false)
  const stay: NonNullable<UpdateProductInput['stay']> = {}
  if ('internal_name' in body) {
    if (typeof body.internal_name !== 'string' || !body.internal_name.trim() || body.internal_name.trim().length > PRODUCT_LIMITS.name) fail(422, 'INVALID_DETAIL', `internal_name must contain 1 to ${PRODUCT_LIMITS.name} characters`, 'internal_name')
    stay.internal_name = body.internal_name.trim()
  }
  if ('check_in_time' in body) stay.check_in_time = time('check_in_time', false)
  // null is a real value here: the check-in window has a flexible end.
  if ('check_in_end_time' in body) stay.check_in_end_time = time('check_in_end_time', false)
  if ('check_out_time' in body) stay.check_out_time = time('check_out_time', false)
  const guests = maxGuests(false)
  if (guests !== null) stay.max_guests = guests
  const nights = minNights(false)
  if (nights !== null) stay.min_nights = nights
  if ('calendar_rules' in body) {
    const submitted = body.calendar_rules
    if (nativeWeekend && isRecord(submitted) && 'weekend_price_minor' in submitted) {
      const { weekend_price_minor, ...rules } = submitted
      if (!('weekend_adjustment_percent' in rules) && weekend_price_minor !== null) {
        const legacyAmount = amount(weekend_price_minor, 'calendar_rules.weekend_price_minor')
        const base = 'base_price_minor' in body ? basePrice() : home.base_price_minor
        if (!base) fail(422, 'INVALID_STAY_FIELD', 'Set a positive base price before setting a weekend adjustment', 'base_price_minor')
        const previous = home.calendar_rules?.weekend_adjustment_percent
        rules.weekend_adjustment_percent = previous !== undefined && legacyAmount === stayWeekendPrice(home.base_price_minor, previous, home.currency)
          ? previous : stayWeekendAdjustment(base, legacyAmount)
      }
      stay.calendar_rules = homeCalendarRules(rules, home.calendar_rules?.weekend_adjustment_percent, locale)
    } else stay.calendar_rules = homeCalendarRules(submitted, home.calendar_rules?.weekend_adjustment_percent, locale)
  }
  const arrival = await planHomeArrivalGuide(db, { organizationId: access.organizationId, actorId: access.actorId, home, productId, body, locale })
  const location = locationPatch(body)
  if ('published' in body && typeof body.published !== 'boolean') fail(422, 'INVALID_DETAIL', 'published must be true or false', 'published')
  // Publication is refused until the home can take bookings; on its own, a refusal leaves nothing else half-saved.
  if ('published' in body && Object.keys(body).length > 1) fail(422, 'INVALID_DETAIL', 'Change published on its own', 'published')
  if ('description' in body && typeof body.description !== 'string') fail(422, 'INVALID_DETAIL', 'description must be text; send an empty one to clear it', 'description')
  for (const key of LISTING_FIELDS) if (key in body) (stay as Record<string, unknown>)[key] = body[key]
  if (body.assigned_member_id !== undefined) stay.assigned_member_id = body.assigned_member_id as string | null
  // Questions are replaced whole by the product writer, against the revision the host read.
  if ('questions' in body) Object.assign(stay, { questions: body.questions, expected_questions_revision: body.expected_questions_revision })
  else if ('expected_questions_revision' in body) fail(422, 'INVALID_DETAIL', 'expected_questions_revision is only sent with questions', 'expected_questions_revision')
  const alarmDetails = Object.fromEntries(Object.values(STAY_ALARM_DETAIL_KEYS).filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]))
  const patch: UpdateProductInput = Object.keys(alarmDetails).length
    ? { details_mode: 'merge', details: alarmDetails as NonNullable<UpdateProductInput['details']> }
    : {}
  const renamed = name(false)
  if (renamed !== null) patch.name = renamed
  if ('description' in body) patch.description = (body.description as string).trim()
  if (Object.keys(stay).length) patch.stay = stay
  const pricing = 'base_price_minor' in body
  if (pricing) {
    const price = basePrice()
    const product = await getProduct(db, access.organizationId, productId)
    if (product.variants.length !== 1) fail(409, 'HOME_HAS_OPTIONS', 'This home has several options; change their prices in the product editor', 'base_price_minor')
    const variant = product.variants[0]!
    const base = selectPrice(variant.prices, { currency: home.currency, location_id: home.location_id })
    if (price !== null) patch.variants = [{ id: variant.id, prices: [base ? { id: base.id, unit_amount: price } : { unit_amount: price, location_id: home.location_id }] }]
    else if (base) patch.variants = [{ id: variant.id, prices_mode: 'replace', prices: variant.prices.filter(other => other.id !== base.id).map(other => ({ id: other.id })) }]
  }
  const pushes = pricing || ('min_nights' in body && nights !== home.min_nights) || ('calendar_rules' in body && JSON.stringify(stayPushedCalendarRules(stay.calendar_rules)) !== JSON.stringify(stayPushedCalendarRules(home.calendar_rules)))
  // Clearing an already absent base price still asks for channel completion,
  // but creates no product pricing patch for updateProduct to preflight.
  if (pushes && patch.variants === undefined && patch.stay?.min_nights === undefined) await requireChannelPush(db, env, access.organizationId, productId)
  // The arrival guide is written in the product's batch: both save, or neither does. An import writes its guide on its own, with its edit guard.
  const withProduct = arrival !== null && !stayImport
  const writesProduct = Object.keys(patch).length > 0 || withProduct
  const timezoneChanged = zone !== null && zone !== home.timezone
  const placePatch = { ...location, ...(timezoneChanged ? { timezone: zone } : {}) }
  let combinedLocation: Extract<Awaited<ReturnType<typeof prepareLocationUpdate>>, { prepared: true }> | undefined
  if (writesProduct && timezoneChanged) {
    const current = await loadLocation(db as D1Database, access.organizationId, home.location_id)
    if (!current) fail(404, 'LOCATION_NOT_FOUND', 'The home location could not be found.', 'location_id')
    const plan = await prepareLocationUpdate(db as D1Database, access.organizationId, current, placePatch, access.actorId, {
      productId, checkIn: stay.check_in_time, checkOut: stay.check_out_time, homeName: stay.internal_name,
    })
    if ('status' in plan) locationFailure(plan)
    if ('prepared' in plan) combinedLocation = plan
  }
  const deferred = { nights: false, settings: null as AirbnbSettingSections | null, submittedRules: pricing ? undefined : body.calendar_rules }
  if (writesProduct) {
    try {
      await updateProduct(db, { organizationId: access.organizationId, productId,
        patch: { ...patch, updated_at: updatedAt ?? (combinedLocation || stay.calendar_rules !== undefined ? home.updated_at : undefined) },
        actor: { actorId: access.actorId }, env, deferStayNightPush: deferred, stayImport, locale,
        ...(withProduct || combinedLocation ? { additionalWrites: {
          writes: [...(withProduct ? arrival.writes : []), ...(combinedLocation?.statements ?? [])],
          request: {
            ...(withProduct ? { arrival_guide: Object.fromEntries([...arrival.columns, 'check_in_photo_ids'].map(column => [column, body[column]])) } : {}),
            ...(combinedLocation ? { location: placePatch } : {}),
          },
          includesHomeClock: combinedLocation !== undefined,
        } } : {}) })
    } catch (error) {
      if (combinedLocation && error instanceof Error && error.message.includes('LOCATION_VERSION_CONFLICT')) {
        fail(409, 'LOCATION_VERSION_CONFLICT', 'The location changed since it was read. Reload it and try again.', 'updated_at')
      }
      throw error
    }
  }
  const touched = deferred.settings
  // An import writes what Airbnb's listing already has: its discounts and listing settings are not sent back.
  // Airbnb's own non-refundable option read in by an import is not sent back either.
  const settings = touched && stayImport ? (touched.booking || touched.cancellation || touched.availability ? { ...touched, discounts: false, listing: false, non_refundable: false } : null) : touched
  if (combinedLocation) {
    await finishLocationUpdate(db as D1Database, env, access.organizationId, home.location_id, combinedLocation.updatedAt, combinedLocation.cardInputChanged, access.actorId)
  } else if (timezoneChanged || Object.keys(location).length) {
    const moved = await updateLocation(db as D1Database, access.organizationId, home.location_id, placePatch, access.actorId, env)
    if (moved.status !== 200) locationFailure(moved)
  }
  if ('published' in body && body.published !== home.published) {
    await setProductPublication(db, { organizationId: access.organizationId, productId, published: body.published as boolean, actor: { actorId: access.actorId }, env, locale })
  }
  const instructionsAt = arrival?.at ?? null
  if (arrival && stayImport) {
    const writes: BatchQuery[] = [...arrival.writes]
    const importWrittenIndex = writes.length
    writes.push(stayImportWrittenQuery(access.organizationId, productId, stayImport, arrival.columns))
    const results = await executeBatch(db, writes, { operation: 'Update home arrival guide' })
    if (results[0]?.meta.changes !== 1) fail(409, 'HOME_CHANGED', 'The home changed before its arrival guide was saved; reload it', 'product_id')
    if (stayImport && (!results[importWrittenIndex] || results[importWrittenIndex].meta.changes !== 1)) fail(409, 'IMPORT_CHANGED', 'The import changed. Refresh and try again.', undefined, { committed: true, product_id: productId })
  }
  if (arrival?.dropped.length) await finishHomeArrivalGuide(db, env, access, arrival.dropped)
  const sendNights = pushes || deferred.nights
  const product = sendNights || settings !== null ? await getProduct(db, access.organizationId, productId) : null
  const alreadyQueued = (patch.variants !== undefined || settings?.availability === true) && (zone === null || zone === home.timezone)
  const channelPush = product ? await pushStayHomeChannel(db, env, access, product, { nights: sendNights, settings }, alreadyQueued) : null
  return completeChannelPush(channelPush, { product_id: productId, ...(product ? { updated_at: product.updated_at } : {}) }, async () => {
    const updated = await readStayHome(db, access, productId)
    if (zone !== null && zone !== home.timezone) await planHomeMessages(db, access.organizationId, home.location_id)
    if (product && sendNights && channelPush !== null) {
      await publishStayInvalidation(env, { type: 'nights.changed', organization_id: access.organizationId, product_id: productId, location_id: updated.location_id, booking_id: null }, { updated_at: product.updated_at })
    }
    // A product or location change already announced itself; the arrival guide and the listing switch do here.
    if (instructionsAt !== null || 'published' in body) {
      await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, product_id: productId, location_id: updated.location_id, booking_id: null }, { updated_at: instructionsAt ?? new Date().toISOString() })
    }
    return { home: updated, airbnb_unsynced: await airbnbUnsynced(env, updated, Object.keys(body)) }
  })
}

/**
 * Add a place to stay: a new location of this organization and an unpublished
 * stay at it, priced per night in the organization's currency. A new home is a
 * draft, free on every plan: it is billed, and held to Basic's limit, only once
 * it goes live (published, or synced with Airbnb). Its location is a home's, not
 * a location. A home added by hand and one imported from a channel are made
 * here, the same way. The key replays every write.
 */
export async function createStayHome(env: Parameters<typeof createLocation>[0], db: DbClient, access: StayAccess, home: NewStayHome, idempotencyKey: string, existingLocationId?: string): Promise<StayHome> {
  requireManager(access)
  // Refused before its location is written, so a business that has no homes is left with no location either.
  requireOfferedKind(await organizationProductFacts(db, access.organizationId), 'stay')
  await assertResponsibleMember(db, access.organizationId, home)
  const locationId = existingLocationId ?? await createStayHomeLocation(env, db, access, home, idempotencyKey)
  const product = await createProduct(db, {
    organizationId: access.organizationId, actor: { actorId: access.actorId }, idempotencyKey, env,
    // On the site unpublished, like a product added in the editor, so it can carry photos and a page.
    publication: { published: false },
    product: {
      kind: 'stay', name: home.name, ...(home.details === undefined ? {} : { details: home.details }), ...(home.description === undefined ? {} : { description: home.description }),
      ...(home.base_price_minor === null ? {} : { variants: [{ name: home.name, prices: [{ unit_amount: home.base_price_minor, location_id: locationId }] }] }),
      stay: { ...home.listing, ...(home.internal_name === undefined ? {} : { internal_name: home.internal_name }), location_id: locationId, check_in_time: home.check_in_time, check_in_end_time: home.check_in_end_time, check_out_time: home.check_out_time, max_guests: home.max_guests, min_nights: home.min_nights, confirmation_mode: home.confirmation_mode, calendar_rules: home.calendar_rules, assigned_member_id: home.assigned_member_id,
        ...(home.cancellation_policy === undefined ? {} : { cancellation_policy: home.cancellation_policy }),
        ...(home.long_term_cancellation_policy === undefined ? {} : { long_term_cancellation_policy: home.long_term_cancellation_policy }),
        ...(home.non_refundable_option === undefined ? {} : { non_refundable_option: home.non_refundable_option }) },
    },
  })
  return await readStayHome(db, access, product.id)
}

async function createStayHomeLocation(env: Parameters<typeof createLocation>[0], db: DbClient, access: StayAccess, home: NewStayHome, idempotencyKey: string) {
  const located = await createLocation(env, db as D1Database, access.organizationId, {
    title: home.name, timezone: home.timezone, phone: home.phone, email: home.email,
    address: postalAddress(home),
  }, access.actorId, { idempotencyKey })
  if (located.status !== 201) locationFailure(located)
  const location = 'location' in located.data ? located.data.location : undefined
  if (!location || typeof location.id !== 'string' || !location.id.trim()) fail(502, 'INVALID_LOCATION_RESPONSE', 'Location creation did not return the location id', 'data.location.id')
  return location.id
}

/**
 * A home's photos are its product's media, so its pages and booking site
 * show the same pictures. Only managers change them; each change is checked
 * against the photos the caller's change was based on, and returns the home.
 */
async function arrangeHomePhotos(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, principal: MemberAccessPrincipal, home: StayHome, to: string[], roomAssignment?: { assetId: string; roomId: string }): Promise<StayHome> {
  await arrangeProductPhotos(db, { organizationId: access.organizationId, env, principal, productId: home.product_id, from: home.photos.map(photo => photo.id), to, roomAssignment })
  // The placement batch already advances the revision read by public pages.
  await publishBusinessInvalidation(env, access.organizationId)
  const updated = await readStayHome(db, access, home.product_id)
  await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, product_id: home.product_id, location_id: home.location_id, booking_id: null }, { updated_at: new Date().toISOString() })
  return updated
}

async function managedHome(db: DbClient, access: StayAccess, productId: string): Promise<StayHome> {
  requireManager(access)
  return await readStayHome(db, access, productId)
}

function homePhoto(home: StayHome, photoId: string): StayPhoto {
  const photo = home.photos.find(entry => entry.id === photoId)
  if (!photo) fail(404, 'PHOTO_NOT_FOUND', 'That photo is not one of this home\'s photos', 'photo_id')
  return photo
}

/** Add an uploaded File or an explicit { asset_id } from the organization's library after the home's current photos. */
export async function addStayHomePhoto(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, principal: MemberAccessPrincipal, productId: string, input: unknown): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  if (!(input instanceof File) && isRecord(input)) {
    if (typeof input.asset_id !== 'string' || !input.asset_id.trim()) fail(422, 'PHOTO_REQUIRED', 'Choose the library photo by its asset_id', 'asset_id')
    const unknown = Object.keys(input).find(key => key !== 'asset_id' && key !== 'room_id')
    if (unknown) fail(422, 'INVALID_PHOTO_FIELD', `${unknown} cannot be changed here`, unknown)
    if ('room_id' in input && (typeof input.room_id !== 'string' || !input.room_id.trim())) fail(422, 'INVALID_PHOTO_ROOM', 'Choose a room by its room_id', 'room_id')
    const roomId = input.room_id as string | undefined
    if (roomId && !home.photo_rooms.some(room => room.id === roomId)) fail(404, 'PHOTO_ROOM_NOT_FOUND', 'That room is not on this home', 'room_id')
    const asset = await getMediaAsset(db, input.asset_id, access.organizationId)
    if (!asset || asset.status !== 'active') fail(404, 'PHOTO_NOT_FOUND', 'That photo is not in this organization\'s media library', 'asset_id')
    if (asset.kind !== 'image') fail(415, 'UNSUPPORTED_PHOTO_TYPE', 'Choose an image from the media library', 'asset_id')
    if (home.photos.some(photo => photo.id === asset.id)) fail(409, 'PHOTO_ALREADY_ADDED', 'That photo is already on this home', 'asset_id')
    // Read the home on the server for every append. The complete arrangement
    // guards against another write between this read and its atomic commit.
    // A library asset was not created here and is never removed on failure.
    return await arrangeHomePhotos(db, env, access, principal, home, [...home.photos.map(photo => photo.id), asset.id], roomId ? { assetId: asset.id, roomId } : undefined)
  }
  const file = input
  if (!(file instanceof File)) fail(422, 'PHOTO_REQUIRED', 'Send the photo as the multipart field image', 'image')
  if (file.size > MAX_IMAGE_BYTES) fail(413, 'PHOTO_TOO_LARGE', `A photo can be at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`, 'image')
  if (home.photos.length >= MAX_ORDERED_MEDIA_ASSETS) fail(422, 'PHOTO_LIMIT', `A home holds at most ${MAX_ORDERED_MEDIA_ASSETS} photos`, 'image')
  const buffer = new Uint8Array(await file.arrayBuffer())
  if (!buffer.byteLength) fail(422, 'PHOTO_REQUIRED', 'The photo is empty', 'image')
  const contentType = sniffMediaMimeType(buffer)
  if (!RESOLVED_MEDIA_IMAGE_TYPES.has(contentType)) fail(415, 'UNSUPPORTED_PHOTO_TYPE', 'A photo must be a JPEG, PNG, WebP, GIF, AVIF or SVG image', 'image')
  const uploaded = await uploadResolvedMediaToAssetStore({
    db, env, organizationId: access.organizationId, userId: access.actorId, source: 'uploaded', kind: 'image',
    buffer, contentType, filename: sanitizeFilename(file.name),
    fileSize: buffer.byteLength,
  })
  try {
    return await arrangeHomePhotos(db, env, access, principal, home, [...home.photos.map(photo => photo.id), uploaded.assetId])
  } catch (error) {
    // Nobody else knows the new asset: unless the arrangement placed it before
    // failing, it is deleted rather than left in the library unseen.
    const placed = (await readProductPhotos(db, { organizationId: access.organizationId, productIds: [home.product_id] })).get(home.product_id)?.some(item => item.asset_id === uploaded.assetId)
    if (!placed) {
      try {
        await deleteMediaAsset(db, env, uploaded.assetId, access.organizationId, access.actorId)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `The photo was not added and its upload ${uploaded.assetId} could not be deleted`, { cause: cleanupError })
      }
    }
    throw error
  }
}

/**
 * Put the home's photos in a new order; the first is the cover. `photo_ids` is
 * the whole list, so it must name every photo the home has, once: a photo
 * added or removed since the caller read them refuses it. `moves` places
 * photos one at a time before or after another of the home's photos, as a
 * gallery's placement moves do, so moving one photo sends only that photo.
 */
export async function reorderStayHomePhotos(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, principal: MemberAccessPrincipal, productId: string, body: Record<string, unknown>): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  const keys = Object.keys(body)
  const unknown = keys.find(key => key !== 'photo_ids' && key !== 'moves')
  if (unknown) fail(422, 'INVALID_PHOTO_ORDER', `${unknown} cannot be changed here`, unknown)
  if (keys.length !== 1) fail(422, 'INVALID_PHOTO_ORDER', 'Send photo_ids or moves', 'photo_ids')
  const current = home.photos.map(photo => photo.id)
  if ('moves' in body) {
    if (!Array.isArray(body.moves) || !body.moves.length) fail(422, 'INVALID_PHOTO_ORDER', 'moves must list photo moves', 'moves')
    let order = current
    for (const move of body.moves as unknown[]) {
      const entry = (move && typeof move === 'object' && !Array.isArray(move) ? move : {}) as Record<string, unknown>
      const anchor = entry.before_photo_id ?? entry.after_photo_id
      if (typeof entry.photo_id !== 'string' || typeof anchor !== 'string' || ('before_photo_id' in entry && 'after_photo_id' in entry)
        || Object.keys(entry).some(key => !['photo_id', 'before_photo_id', 'after_photo_id'].includes(key)) || anchor === entry.photo_id) {
        fail(422, 'INVALID_PHOTO_ORDER', 'Each move names photo_id and one of before_photo_id or after_photo_id, another photo', 'moves')
      }
      if (!current.includes(entry.photo_id as string) || !current.includes(anchor as string)) {
        fail(409, 'PHOTOS_CHANGED', 'A moved photo is no longer on the home; reload them and try again', 'moves')
      }
      order = order.filter(id => id !== entry.photo_id)
      order.splice(order.indexOf(anchor as string) + ('after_photo_id' in entry ? 1 : 0), 0, entry.photo_id as string)
    }
    return await arrangeHomePhotos(db, env, access, principal, home, order)
  }
  const ids = body.photo_ids
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
    fail(422, 'INVALID_PHOTO_ORDER', 'photo_ids must list photo ids, each once', 'photo_ids')
  }
  const order = ids as string[]
  if (order.length !== current.length || order.some(id => !current.includes(id))) {
    fail(409, 'PHOTOS_CHANGED', 'photo_ids must name every photo the home has; reload them and try again', 'photo_ids')
  }
  return await arrangeHomePhotos(db, env, access, principal, home, order)
}

/** Describe a photo for guests and search engines. The text is the media asset's own, so every page showing the photo uses it. */
export async function updateStayHomePhoto(db: DbClient, env: GuestInboxPublicationEnv, access: StayAccess, productId: string, photoId: string, body: Record<string, unknown>): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  homePhoto(home, photoId)
  const unknown = Object.keys(body).find(key => key !== 'alt_text')
  if (unknown) fail(422, 'INVALID_PHOTO_FIELD', `${unknown} cannot be changed here`, unknown)
  if (!('alt_text' in body)) fail(422, 'INVALID_PHOTO_FIELD', 'alt_text is required', 'alt_text')
  const alt = body.alt_text
  if (alt !== null && (typeof alt !== 'string' || !alt.trim() || alt.trim().length > 500)) {
    fail(422, 'INVALID_PHOTO_FIELD', 'alt_text must contain 1 to 500 characters, or null', 'alt_text')
  }
  const placedOn = { owner_type: 'product', owner_id: productId, slots: ['image', 'gallery'] }
  if (!await updateMediaAssetMetadata(db, photoId, access.organizationId, { alt_text: alt === null ? null : (alt as string).trim() }, placedOn)) {
    fail(409, 'PHOTOS_CHANGED', 'The photo was taken off the home before its description was saved; reload the photos', 'photo_id')
  }
  await publishBusinessInvalidation(env, access.organizationId)
  const updated = await readStayHome(db, access, productId)
  await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, product_id: productId, location_id: home.location_id, booking_id: null }, { updated_at: new Date().toISOString() })
  return updated
}

/**
 * Put these library assets first, in this order, ahead of the home's other
 * photos; the first becomes the cover. A channel import places the photos it
 * stored this way: an asset already on the home moves, one not yet on it is
 * added, and the host's own photos follow. Each asset must be an active image
 * of this organization.
 */
export async function placeStayHomePhotosFirst(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, principal: MemberAccessPrincipal, productId: string, assetIds: readonly string[]): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  if (new Set(assetIds).size !== assetIds.length) fail(422, 'INVALID_PHOTO_ORDER', 'Each photo is placed once', 'photo_ids')
  const order = [...assetIds, ...home.photos.map(photo => photo.id).filter(id => !assetIds.includes(id))]
  if (order.length > MAX_ORDERED_MEDIA_ASSETS) fail(422, 'PHOTO_LIMIT', `A home holds at most ${MAX_ORDERED_MEDIA_ASSETS} photos`, 'photo_ids')
  if (order.length === home.photos.length && order.every((id, index) => home.photos[index]!.id === id)) return home
  return await arrangeHomePhotos(db, env, access, principal, home, order)
}

/** Take photos off the home in one write. The files stay in the organization's media library; when the cover goes, the next photo left becomes the cover. */
export async function removeStayHomePhotos(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, principal: MemberAccessPrincipal, productId: string, photoIds: unknown): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  if (!Array.isArray(photoIds) || !photoIds.length || photoIds.some(id => typeof id !== 'string' || !id) || new Set(photoIds).size !== photoIds.length) {
    fail(422, 'INVALID_PHOTO_IDS', 'photo_ids must list the photos to remove, each once', 'photo_ids')
  }
  for (const id of photoIds as string[]) homePhoto(home, id)
  return await arrangeHomePhotos(db, env, access, principal, home, home.photos.map(photo => photo.id).filter(id => !(photoIds as string[]).includes(id)))
}


async function changedStayPhotoRooms(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, home: StayHome): Promise<StayHome> {
  await publishBusinessInvalidation(env, access.organizationId)
  const updated = await readStayHome(db, access, home.product_id)
  await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, product_id: home.product_id, location_id: home.location_id, booking_id: null }, { updated_at: new Date().toISOString() })
  return updated
}

/** Add exactly the room the host named. */
export async function createStayPhotoRoom(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, body: unknown): Promise<{ home: StayHome; room: StayPhotoRoom }> {
  const home = await managedHome(db, access, productId)
  if (!isRecord(body)) fail(422, 'INVALID_PHOTO_ROOM', 'Choose a room or space type', 'type')
  const unknown = Object.keys(body).find(key => key !== 'type')
  if (unknown) fail(422, 'INVALID_PHOTO_ROOM', `${unknown} cannot be changed here`, unknown)
  if (!isStayPhotoRoomType(body.type)) fail(422, 'INVALID_PHOTO_ROOM', 'Choose a room or space type from the catalog', 'type')
  const id = crypto.randomUUID()
  const updated = await writeStayPhotoRooms(db, env, access, home, { removed: [], created: [{ id, type: body.type }], details: [], photos: [] })
  const room = updated.photo_rooms.find(entry => entry.id === id)
  if (!room) throw new Error('The created photo room could not be read')
  return { home: updated, room }
}

/** Every room change goes through the product writer, in one batch with its guards; then the home announces it. */
async function writeStayPhotoRooms(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, home: StayHome, rooms: StayRoomsWrite): Promise<StayHome> {
  await updateProduct(db, { organizationId: access.organizationId, productId: home.product_id, patch: {}, actor: { actorId: access.actorId }, env, stayRooms: rooms })
  return await changedStayPhotoRooms(db, env, access, home)
}

/** A room's details as sent, checked against the room they are for. */
function roomDetailsFrom(body: Record<string, unknown>, room: { id: string; type: string; details_version: number | null }): StayRoomsWrite['details'][number] | null {
  // A bed type at none is no bed: the screen sends every type and the room keeps the ones with beds.
  if (Array.isArray(body.sleeping_arrangements)) body.sleeping_arrangements = body.sleeping_arrangements.filter(entry => !(isRecord(entry) && (entry.count === 0 || entry.count === null)))
  const sleeping = Object.hasOwn(body, 'sleeping_arrangements')
  const privacy = Object.hasOwn(body, 'private_attached_bathroom')
  const amenities = Object.hasOwn(body, 'amenities')
  const accessibility = Object.hasOwn(body, 'accessibility')
  if (!sleeping && !privacy && !amenities && !accessibility) return null
  if (sleeping && !isStaySleepingArrangements(body.sleeping_arrangements)) fail(422, 'INVALID_ROOM_DETAILS', `Sleeping arrangements must be null or a list of unique bed types with whole counts from 1 to ${MAX_STAY_BEDS_PER_TYPE}`, 'sleeping_arrangements')
  if (privacy && (room.type !== 'bedroom' || (body.private_attached_bathroom !== null && typeof body.private_attached_bathroom !== 'boolean'))) fail(422, 'INVALID_ROOM_DETAILS', 'Only a bedroom can state whether it has a private attached bathroom: true, false or null', 'private_attached_bathroom')
  if (amenities && (!Array.isArray(body.amenities) || !body.amenities.every(isStayAmenity) || new Set(body.amenities).size !== body.amenities.length)) fail(422, 'INVALID_ROOM_DETAILS', 'Room amenities must list amenity codes from the catalog, each once', 'amenities')
  if (accessibility && (room.type !== 'bedroom' || !isStayRoomAccessibility(body.accessibility))) fail(422, 'INVALID_ROOM_DETAILS', 'Choose a bedroom accessibility feature and true, false or null. A true answer needs unique photo IDs; false or null needs an empty photo list', 'accessibility')
  return {
    roomId: room.id, expectedDetailsVersion: room.details_version,
    ...(sleeping ? { sleeping_arrangements: body.sleeping_arrangements as StayPhotoRoom['sleeping_arrangements'] } : {}),
    ...(privacy ? { private_attached_bathroom: body.private_attached_bathroom as boolean | null } : {}),
    ...(amenities ? { amenities: body.amenities as StayAmenity[] } : {}),
    ...(accessibility ? { accessibility: body.accessibility as StayRoomAccessibility } : {}),
  }
}

/**
 * A home's photo rooms written whole: those listed are kept, created (no id) or changed, a room left out must be
 * named in removed_room_ids, and each room's photo_ids, when sent, are all its photos. One batch: all of it or none.
 */
export async function saveStayPhotoRooms(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, body: unknown): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  if (!isRecord(body) || !Array.isArray(body.rooms ?? []) || !Array.isArray(body.removed_room_ids ?? [])) fail(422, 'INVALID_PHOTO_ROOMS', 'Send rooms and removed_room_ids as lists', 'rooms')
  const listed = (body.rooms ?? []) as unknown[]
  const removed = (body.removed_room_ids ?? []) as unknown[]
  if (body.rooms === undefined && !removed.length) fail(422, 'INVALID_PHOTO_ROOMS', 'Send the rooms, or the ones to remove', 'rooms')
  if (removed.some(id => typeof id !== 'string' || !home.photo_rooms.some(room => room.id === id))) fail(404, 'PHOTO_ROOM_NOT_FOUND', 'A room in removed_room_ids is not on this home', 'removed_room_ids')
  const write: StayRoomsWrite = { removed: removed as string[], created: [], details: [], photos: [] }
  const placed = new Map<string, string | null>()
  const seen = new Set<string>()
  for (const [index, entry] of listed.entries()) {
    if (!isRecord(entry)) fail(422, 'INVALID_PHOTO_ROOMS', `rooms[${index}] must be a room`, 'rooms')
    const unknown = Object.keys(entry).find(key => !['id', 'type', 'expected_details_version', 'sleeping_arrangements', 'private_attached_bathroom', 'amenities', 'accessibility', 'photo_ids'].includes(key))
    if (unknown) fail(422, 'INVALID_PHOTO_ROOMS', `rooms[${index}].${unknown} cannot be changed here`, unknown)
    let room: { id: string; type: string; details_version: number | null }
    if (entry.id === undefined) {
      if (!isStayPhotoRoomType(entry.type)) fail(422, 'INVALID_PHOTO_ROOMS', `rooms[${index}] is new: choose its type from the catalog`, 'type')
      room = { id: crypto.randomUUID(), type: entry.type, details_version: null }
      write.created.push({ id: room.id, type: entry.type })
    } else {
      const current = home.photo_rooms.find(existing => existing.id === entry.id)
      if (!current) fail(404, 'PHOTO_ROOM_NOT_FOUND', `rooms[${index}] is not on this home`, 'id')
      if (removed.includes(current.id) || seen.has(current.id)) fail(422, 'INVALID_PHOTO_ROOMS', `Room ${current.id} is listed twice or also removed`, 'rooms')
      room = { id: current.id, type: current.type, details_version: null }
      const details = roomDetailsFrom(entry, current)
      if (details) {
        if (!Number.isInteger(entry.expected_details_version) || (entry.expected_details_version as number) < 1) fail(422, 'INVALID_PHOTO_ROOMS', `rooms[${index}] changes details: send its details_version from the latest read as expected_details_version`, 'expected_details_version')
        if (current.details_version !== entry.expected_details_version) fail(409, 'ROOM_DETAILS_CHANGED', 'The room details changed while you were editing. Reload the room and try again.', 'expected_details_version')
        write.details.push(details)
      }
    }
    seen.add(room.id)
    // A new room's details are written with it, without a version: it has none until it exists.
    if (entry.id === undefined) {
      const details = roomDetailsFrom(entry, room)
      if (details) write.details.push(details)
    }
    if (entry.photo_ids !== undefined) {
      if (!Array.isArray(entry.photo_ids) || entry.photo_ids.some(id => typeof id !== 'string')) fail(422, 'INVALID_PHOTO_ROOMS', `rooms[${index}].photo_ids must be photo IDs`, 'photo_ids')
      for (const photoId of entry.photo_ids as string[]) {
        if (placed.has(photoId) && placed.get(photoId) !== null) fail(422, 'INVALID_PHOTO_ROOMS', `Photo ${photoId} is in two rooms`, 'photo_ids')
        homePhoto(home, photoId)
        placed.set(photoId, room.id)
      }
      // A photo it held that is not listed goes to Additional photos, unless another room takes it.
      for (const photoId of home.photo_rooms.find(existing => existing.id === room.id)?.photo_ids ?? []) if (!placed.has(photoId)) placed.set(photoId, null)
    }
  }
  const unnamed = home.photo_rooms.filter(room => !seen.has(room.id) && !removed.includes(room.id))
  if (body.rooms !== undefined && unnamed.length) fail(422, 'INVALID_PHOTO_ROOMS', `Send every room, or name the ones to delete in removed_room_ids: ${unnamed.map(room => room.id).join(', ')}`, 'rooms')
  for (const [photoId, to] of placed) {
    const from = home.photo_rooms.find(room => room.photo_ids.includes(photoId))?.id ?? null
    if (from !== to) write.photos.push({ photo_id: photoId, from, to })
  }
  return await writeStayPhotoRooms(db, env, access, home, write)
}

/** Listing-level answers belong to the Product; no authored room is created or inferred. */
export async function updateStayHomeAccessibility(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, body: unknown): Promise<{ home: StayHome }> {
  const home = await managedHome(db, access, productId)
  if (!isRecord(body)) fail(422, 'INVALID_STAY_ACCESSIBILITY', 'Provide the accessibility answer to change', 'accessibility')
  const unknown = Object.keys(body).find(key => !['updated_at', 'accessibility'].includes(key))
  if (unknown) fail(422, 'INVALID_STAY_ACCESSIBILITY', `${unknown} cannot be changed here`, unknown)
  if (typeof body.updated_at !== 'string' || !Number.isFinite(Date.parse(body.updated_at))) fail(422, 'INVALID_STAY_ACCESSIBILITY', 'Provide the Product updated_at value from the latest read', 'updated_at')
  const answers = Array.isArray(body.accessibility) ? body.accessibility : [body.accessibility]
  if (!answers.length || !answers.every(isStayHomeAccessibility)) fail(422, 'INVALID_STAY_ACCESSIBILITY', 'Choose a listing accessibility feature and true, false or null. A true answer needs unique photo IDs; false or null needs an empty photo list.', 'accessibility')
  if (body.updated_at !== home.updated_at) fail(409, 'STAY_ACCESSIBILITY_CHANGED', 'The listing changed while you were editing. Reload the accessibility information and try again.', 'updated_at')
  await updateProduct(db, {
    organizationId: access.organizationId, productId, patch: {}, actor: { actorId: access.actorId }, env,
    stayAccessibilityUpdate: { expectedUpdatedAt: body.updated_at, answers: answers as StayHomeAccessibility[] },
  })
  return { home: await readStayHome(db, access, productId) }
}

/** Room bed quantities allocate the declared listing inventory; they never replace its total. */
export async function updateStayPhotoRoom(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, roomId: string, body: unknown): Promise<{ home: StayHome; room: StayPhotoRoom }> {
  const home = await managedHome(db, access, productId)
  const current = home.photo_rooms.find(room => room.id === roomId)
  if (!current) fail(404, 'PHOTO_ROOM_NOT_FOUND', 'That room is not on this home', 'room_id')
  if (!isRecord(body)) fail(422, 'INVALID_ROOM_DETAILS', 'Provide the room details to change', 'room')
  const unknown = Object.keys(body).find(key => !['expected_details_version', 'sleeping_arrangements', 'private_attached_bathroom', 'amenities', 'accessibility'].includes(key))
  if (unknown) fail(422, 'INVALID_ROOM_DETAILS', `${unknown} cannot be changed here`, unknown)
  if (!Number.isInteger(body.expected_details_version) || (body.expected_details_version as number) < 1) fail(422, 'INVALID_ROOM_DETAILS', 'Provide the room details_version from the latest read', 'expected_details_version')
  const details = roomDetailsFrom(body, current)
  if (!details) fail(422, 'INVALID_ROOM_DETAILS', 'Provide room details to change', 'room')
  if (current.details_version !== body.expected_details_version) fail(409, 'ROOM_DETAILS_CHANGED', 'The room details changed while you were editing. Reload the room and try again.', 'expected_details_version')
  await updateProduct(db, { organizationId: access.organizationId, productId, patch: {}, actor: { actorId: access.actorId }, env,
    stayRooms: { removed: [], created: [], details: [details], photos: [] } })
  const updated = await readStayHome(db, access, productId)
  const room = updated.photo_rooms.find(entry => entry.id === roomId)
  if (!room) fail(409, 'ROOM_DETAILS_CHANGED', 'The room was removed after its details were saved; reload the photo tour', 'room_id')
  return { home: updated, room }
}

/** Deleting a room returns its photos to Additional photos and keeps their Product placements. */
export async function removeStayPhotoRoom(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, roomId: string): Promise<StayHome> {
  const home = await managedHome(db, access, productId)
  if (!home.photo_rooms.some(room => room.id === roomId)) fail(404, 'PHOTO_ROOM_NOT_FOUND', 'That room is not on this home', 'room_id')
  return await writeStayPhotoRooms(db, env, access, home, { removed: [roomId], created: [], details: [], photos: [] })
}

/** Move explicit photos together, refusing a changed source or a photo removed in the meantime. */
export async function moveStayPhotos(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, body: unknown): Promise<{ home: StayHome; destination_room_id: string | null; created_room_id: string | null; moved_photo_ids: string[] }> {
  const home = await managedHome(db, access, productId)
  if (!isRecord(body)) fail(422, 'INVALID_PHOTO_MOVE', 'Choose photos and their destination', 'photos')
  const unknown = Object.keys(body).find(key => !['room_id', 'new_room_type', 'photos'].includes(key))
  if (unknown) fail(422, 'INVALID_PHOTO_MOVE', `${unknown} cannot be changed here`, unknown)
  const creating = Object.hasOwn(body, 'new_room_type')
  if (creating === Object.hasOwn(body, 'room_id')) fail(422, 'INVALID_PHOTO_MOVE', 'Choose either room_id or new_room_type', 'room_id')
  if (creating && !isStayPhotoRoomType(body.new_room_type)) fail(422, 'INVALID_PHOTO_MOVE', 'Choose a room or space type from the catalog', 'new_room_type')
  if (!creating && body.room_id !== null && (typeof body.room_id !== 'string' || !body.room_id.trim())) fail(422, 'INVALID_PHOTO_MOVE', 'room_id must name a room, or be null for Additional photos', 'room_id')
  const roomId = creating ? crypto.randomUUID() : body.room_id as string | null
  if (!creating && roomId !== null && !home.photo_rooms.some(room => room.id === roomId)) fail(404, 'PHOTO_ROOM_NOT_FOUND', 'That room is not on this home', 'room_id')
  if (!Array.isArray(body.photos) || !body.photos.length || body.photos.length > MAX_ORDERED_MEDIA_ASSETS) fail(422, 'INVALID_PHOTO_MOVE', `Choose between 1 and ${MAX_ORDERED_MEDIA_ASSETS} photos`, 'photos')
  const photos = body.photos.map((photo: unknown) => {
    if (!isRecord(photo) || Object.keys(photo).some(key => key !== 'photo_id' && key !== 'expected_room_id')
      || typeof photo.photo_id !== 'string' || !photo.photo_id.trim()
      || (photo.expected_room_id !== null && (typeof photo.expected_room_id !== 'string' || !photo.expected_room_id.trim()))) {
      fail(422, 'INVALID_PHOTO_MOVE', 'Each photo needs photo_id and its expected_room_id, or null when unassigned', 'photos')
    }
    return { photo_id: photo.photo_id, expected_room_id: photo.expected_room_id as string | null }
  })
  if (new Set(photos.map(photo => photo.photo_id)).size !== photos.length) fail(422, 'INVALID_PHOTO_MOVE', 'Choose each photo once', 'photos')
  for (const photo of photos) {
    homePhoto(home, photo.photo_id)
    const currentRoom = home.photo_rooms.find(room => room.photo_ids.includes(photo.photo_id))?.id ?? null
    if (currentRoom !== photo.expected_room_id) fail(409, 'PHOTOS_CHANGED', 'A selected photo moved to another room; reload the photo tour', 'photos')
  }
  const write: StayRoomsWrite = { removed: [], created: creating ? [{ id: roomId!, type: body.new_room_type as StayPhotoRoomType }] : [], details: [],
    photos: photos.map(photo => ({ photo_id: photo.photo_id, from: photo.expected_room_id, to: roomId })) }
  return { home: await writeStayPhotoRooms(db, env, access, home, write), destination_room_id: roomId, created_room_id: creating ? roomId : null, moved_photo_ids: photos.map(photo => photo.photo_id) }
}

/** What this caller reads of a stay: the whole stay for managers, its turnover for members. */
export type StayView<A extends StayAccess> = A extends { manage: true } ? Stay : StayTurnover
type StayDetailView<A extends StayAccess> = A extends { manage: true } ? StayDetail : StayTurnover & { readiness: TurnoverReadiness | null }

export function stayDetailQuery(access: StayAccess, stayId: string): BatchQuery {
  return stayDetailSelection({ query: '?', params: [access.organizationId] }, stayId, access.manage, visibleHomes(access))
}

/** `stay` is the stay's ID, or a SQL term for it a batch resolves (the guest's owned stay). */
export function stayDetailSelection(organization: BatchQuery, stay: string | BatchQuery, manage: boolean | 'edit', scope: ReturnType<typeof visibleHomes> = { sql: '1 = 1', params: [] }): BatchQuery {
  const paymentColumns = manage ? `, ${stayMoneyColumns('s')}` : ''
  const editColumns = manage === 'edit' ? `, s.rent_settings_json, ${openStayInvoiceSql('s')} AS open_rent_invoice, ${openStayInvoiceSql('s', true)} AS open_invoice` : ''
  return {
    query: `SELECT ${STAY_COLUMNS}, (SELECT u.image FROM user u WHERE u.id = s.user_id) AS guest_image_url, ${stayTurnoverSql('s', 'before')} AS turnover_before ${paymentColumns}${editColumns}
      FROM ${STAY_FROM}
     WHERE s.organization_id = ${organization.query} AND s.id = ${typeof stay === 'string' ? '?' : stay.query} AND s.product_session_id IS NULL AND ${scope.sql}`,
    params: [...organization.params ?? [], ...(typeof stay === 'string' ? [stay] : stay.params ?? []), ...scope.params],
  }
}

export function stayDetailFrom<A extends StayAccess>(access: A, row: unknown, now = new Date(), locale = 'en'): StayDetailView<A> {
  if (!row) fail(404, 'STAY_NOT_FOUND', 'That stay is not in this organization')
  const { offline_payments_json: offline, online_payments_json: online, installments_json: plan, rent_due_day, rent_schedule_json, rent_earlier_rates_json, rent_settings_json: _rentSettings, open_rent_invoice: _openRentInvoice, open_invoice: _openInvoice, guest_image_url, turnover_before: before, ...record } = row as Record<string, unknown>
    & Pick<StayDetail, 'guest_image_url'> & { offline_payments_json?: string; online_payments_json?: string; installments_json?: string | null; rent_due_day?: number | null; rent_schedule_json?: string | null; rent_earlier_rates_json?: string | null; turnover_before: string | null }
  const stay = mapStay(record)
  const today = localDateAt(now, stay.timezone)
  const turnover = stay.status === 'confirmed' && today <= stay.check_in_date && today < (stay.actual_check_out_date ?? stay.check_out_date) ? before : null
  const readiness = turnover == null ? null : turnoverReadiness(JSON.parse(turnover) as StoredTurnover, stay.starts_at, now, locale)
  if (!access.manage) return { ...stayTurnover(stay), readiness } as StayDetailView<A>
  if (offline === undefined || online === undefined) throw new Error('The stay detail query did not return its payment data')
  const { billed_nights: _billedNights, ...money } = stayMoney(stay, { offline_payments_json: offline, online_payments_json: online, installments_json: plan ?? null, rent_due_day, rent_schedule_json, rent_earlier_rates_json })
  return { ...stay, guest_image_url, ...money, online_payment: money.online_payments[0] ?? null, readiness } as StayDetailView<A>
}

export async function getStay<A extends StayAccess>(db: DbClient, access: A, stayId: string): Promise<StayDetailView<A>> {
  const { query, params } = stayDetailQuery(access, stayId)
  return stayDetailFrom(access, await queryFirst(db, query, params))
}

/** The price of an inventory date is the dated price of its home's variant. */
const stayNightVariantSql = (organization: string, product: string) =>
  `(SELECT v.id FROM product_variants v WHERE v.organization_id = ${organization} AND v.product_id = ${product})`

const stayNightPriceSql = (variant: string) => `(SELECT pr.unit_amount FROM prices pr
  WHERE pr.organization_id = n.organization_id AND pr.stay_date = n.date
    AND pr.product_variant_id = ${variant})`

/**
 * The homes calendar for a caller with a resolved stay access: one home's
 * nights, or every home's it may see, with the stays holding them, in the one
 * batch the host Calendar reads. A night's booking_id names its booking.
 * `stays` is one entry per stay, at the home it is at now; `segments` is each
 * moved stay's part at each home it was at.
 */
export async function readStayCalendar(db: DbClient, access: StayAccess, input: { productId?: string; from: unknown; to: unknown; showBookingWindow?: boolean }): Promise<{
  from: string; to: string; homes: Array<{ home: StayCalendarHome; nights: StayNight[] }>; stays: StayCalendarStay[]; segments: StayCalendarSegment[]
}> {
  const { from, to } = range(input)
  // A member's role decides whether they read payments; the system's own reads have none, and read none.
  const viewer = access.manage
    ? { query: "SELECT ? AS organization_id, ? AS user_id, NULL AS member_id, ? AS role, 1 AS organization_wide", params: [access.organizationId, access.actorId, access.role ?? ''] }
    : membershipByIdQuery(access.organizationId, access.userId)
  const plan = prepareStayCalendar({ from, to, productId: input.productId ?? null, showBookingWindow: input.showBookingWindow })
  const rows = await executeBatch(db, plan.queries.map(query => withViewer(viewer, query)), { operation: 'Read homes calendar' })
  const { homes, stays, segments } = plan.read(rows, access.manage)
  if (input.productId && !homes.length) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
  return { from, to, homes: homes.map(({ home, nights }) => ({ home, nights })), stays, segments }
}

/** One home's calendar from the homes calendar read: what get_stay_calendar and a nights write answer with. */
export async function readHomeCalendar(db: DbClient, access: StayAccess, input: { productId: string; from: unknown; to: unknown; showBookingWindow?: boolean }): Promise<{ home: StayCalendarHome; nights: StayNight[]; stays: StayCalendarStay[]; segments: StayCalendarSegment[] }> {
  const { homes: [entry], stays, segments } = await readStayCalendar(db, access, input)
  return { home: entry!.home, nights: entry!.nights, stays, segments }
}

/** What of a home the host calendar draws. */
export const STAY_CALENDAR_HOME_FIELDS = ['product_id', 'unit_id', 'name', 'internal_name', 'timezone', 'currency', 'base_price_minor', 'min_nights', 'calendar_rules', 'address', 'cancellation_policy', 'long_term_cancellation_policy', 'non_refundable_option', 'photos'] as const
export type StayCalendarHome = Pick<StayHome, typeof STAY_CALENDAR_HOME_FIELDS[number]>

/** A stay as the host calendar draws it; a member reads the guest's first name and no channel. */
export interface StayCalendarStay {
  unit: 'nights'
  booking_id: string
  conversation_id: string | null
  product_id: string
  status: 'pending' | 'confirmed' | 'cancelled'
  guest_name: string | null
  adults: number
  children: number
  check_in_date: string
  check_out_date: string
  channel?: StayChannel
  /** On nights a stay created before it holds: the calendar draws it in its own lane. */
  overbooked?: true
  /** For the people who manage the business: the stay's total, what was paid toward it, and what it owes now (an overdue month, a balance once it began, a deposit not received). */
  total_minor?: number
  paid_minor?: number
  /** Where the whole stay stands, from the same ledger as its detail; null where its channel collects. */
  payment_status?: StayMoney['payment_status']
  /** On a stay with a rent schedule, the nights its billed months cover: nothing after them, or before them, has been billed. Left out once a refund has cut into the rent of one. */
  billed_nights?: { from: string; to: string }
  owed_minor?: number
  /** Each unpaid part of it and the nights it pays for, oldest first: a month's own nights, or the whole stay for a balance or a deposit. `owed` once it has fallen due. */
  dues?: StayCalendarDue[]
}

/** The exact homes the authorized workspace calendar may read. A page with no size is every home from its cursor on, each with the name it is ordered by. */
export function stayCalendarHomeIds(input: { productId: string | null; productIds?: string[]; locationId?: string; search?: string; page?: { after?: [string, string]; size?: number } }, viewer = BATCH_VIEWER): BatchQuery {
  const { productId, productIds, locationId, search, page } = input
  const match = search ? homeNameAndAddressMatch(search, false) : null
  const products = productIds ? { sql: 'c.product_id IN (SELECT value FROM json_each(?))', params: [d1JsonStringSet(productIds)] }
    : productId ? { sql: 'c.product_id = ?', params: [productId] } : { sql: 'p.active = 1', params: [] }
  return { query: `SELECT c.product_id AS id${page && !page.size ? `, ${homeDisplayNameSql} AS display_name` : ''} FROM product_stay_configs c JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    ${search ? 'JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id' : ''}
    WHERE c.organization_id = ${viewer.organization} AND ${presentProductSql('p')} AND ${products.sql}
    AND (${viewer.organizationWide} = 1 OR ${homeCalendarMemberScope('c', viewer.member, viewer.role!)})
    ${locationId ? 'AND c.location_id = ?' : ''}
    ${match ? `AND ${match.sql}` : ''}
    ${page?.after ? `AND (${homeDisplayNameSql}, c.product_id) > (?, ?)` : ''}
    ${page?.size ? `ORDER BY ${homeDisplayNameSql}, c.product_id LIMIT ?` : ''}`,
    params: [...products.params, ...locationId ? [locationId] : [], ...match?.params ?? [], ...page?.after ?? [], ...page?.size ? [page.size] : []] }
}

/** Look up each distinct home's cover, or its first active gallery photo, by placement ID. */
function stayCoverPlacementIds(organization: BatchQuery, homes: BatchQuery) {
  return { placementIds: `SELECT ${productCoverPlacementIdSql(organization.query, 'home.product_id')} AS id FROM (${homes.query}) home`,
    driveFromIds: true, params: [...organization.params ?? [], ...organization.params ?? [], ...homes.params ?? []] }
}

/** Read the authorized homes, their offers, bookings and nights in the caller's membership batch. */
export function prepareStayCalendar<Stays extends false | undefined = undefined>(
  input: Omit<Parameters<typeof stayCalendarHomeIds>[0], 'page'> & { page?: { after?: [string, string]; size: number }; from: string; to: string; cancelled?: boolean; includeTimed?: boolean; showBookingWindow?: boolean; coverPhotoOnly?: boolean; explainMinimumGaps?: boolean
    /** False for Selected nights, which draws nightly settings without the grid's stays, photos or listing status. */
    stays?: Stays },
) {
  const memberFields = (alias: string) => ({
    organization: `${alias}.organization_id`, user: `${alias}.user_id`, member: `${alias}.member_id`,
    organizationWide: `${alias}.organization_wide`, role: `${alias}.role`,
  })
  const viewer = memberFields('merged_set')
  const organization: BatchQuery = { query: viewer.organization, params: [] }
  const homes = stayCalendarHomeIds(input)
  // A page's set is every home from its cursor on, in order: the page is its first `size`, and its length is how many there are.
  const set = { ...stayCalendarHomeIds({ ...input, page: input.page && { after: input.page.after } }, memberFields('viewer')), context: 'viewer', order: input.page && 'display_name, id' }
  const shown: BatchQuery = input.page
    ? { query: 'SELECT value AS product_id FROM json_each(merged_set.ids) WHERE key < ?', params: [input.page.size] }
    : { query: `SELECT id AS product_id FROM ${MERGED_SET}`, params: [] }
  const bookings = input.stays === false ? [] : [bookedRecordsInRange(viewer, { from: input.from, to: input.to, cancelled: input.cancelled,
    includeAssignedStays: true, includeCalendarGrants: true, includePayments: true, includeOverbooking: !input.page,
    calendarHomes: { ...shown, includeTimed: input.includeTimed, paged: Boolean(input.page) } })]
  // The homes statement decides which homes the viewer may open; nights read for a home it does not list are dropped (homeNightsFrom).
  const asked: BatchQuery = input.productIds ? { query: 'SELECT value FROM json_each(?)', params: [d1JsonStringSet(input.productIds)] }
    : input.productId ? { query: 'SELECT ?', params: [input.productId] } : homes
  const nightQueries = homeNightsQueries(input.page ? organization : { query: BATCH_VIEWER.organization, params: [] }, input.page ? shown : asked, input.from, input.to, { channel: true, visiblePage: Boolean(input.page), explainMinimumGaps: input.explainMinimumGaps, viewer: input.page ? viewer : BATCH_VIEWER })
  const photoOwners = input.coverPhotoOnly ? stayCoverPlacementIds(organization, shown) : { sql: shown.query, params: shown.params }
  const [homeRows, homePrices] = stayHomeQueries(organization, shown, { sql: '1', params: [] }, input.stays === false ? 'night-editor' : 'calendar', Boolean(input.page), undefined, viewer)
  const homeQueries = [
    { ...homeRows, order: 'internal_name, product_id' }, homePrices,
    ...input.stays === false ? [] : [mediaPlacementsQuery({ organizationId: { sql: organization.query }, ownerType: 'product', owners: photoOwners })],
  ]
  const merged = mergeStatements(set, [...bookings, ...homeQueries, ...(input.page ? [...nightQueries, { query: 'SELECT json_array_length(merged_set.ids) AS home_count' }] : [])])
  return {
    homes, queries: input.page ? [merged.query] : [merged.query, ...nightQueries],
    read([mergedRow, ...nightRows]: D1Result[], manage: boolean) {
      const parts = merged.read(mergedRow!)
      const records = (input.stays === false ? [] : parts.shift()!.results) as CalendarBookedRecord[]
      const rows = parts
      const nightData = input.page ? rows.slice(homeQueries.length, -1) : nightRows
      const calendarHome = (home: StayHomeSelection, row: Record<string, unknown>) => ({
        ...home,
        listing_status: (input.stays === false ? undefined : listingStatus(Number(row.website) === 1, row.listing_channels as string | null)) as Stays extends false ? undefined : ListingStatus,
        can_edit_nights: manage || Number(row.can_edit_nights) === 1,
      })
      const listed: Array<ReturnType<typeof calendarHome> & Partial<Pick<StayHome, 'photos'>>> = input.stays === false
        ? stayHomesFrom(rows[0]!, rows[1]!, calendarHome) : homesWithPhotosFrom(rows, calendarHome)
      const fields = STAY_CALENDAR_HOME_FIELDS.filter(field => input.stays !== false || field !== 'photos')
      const nights = homeNightsFrom(listed, nightData, input.from, input.to, input.explainMinimumGaps) as StayNight[][]
      if (input.showBookingWindow !== false) listed.forEach((home, index) => {
        const window = home.calendar_rules?.max_days_notice ?? -1
        if (window === -1) return
        const withinWindow = stayAvailabilityWindow(window, homeToday(home.timezone))
        for (const night of nights[index]!) if (!withinWindow(night.date)) night.available = false
      })
      const shown = new Set(listed.map(home => home.product_id))
      // The first morning includes the end of a stay that checks out that day.
      const segments = calendarStaySegments(records, manage, { from: addLocalDays(input.from, -1), to: input.to }, productId => shown.has(productId))
      const moved = new Set(segments.map(part => part.booking_id))
      // A moved stay with no part at these homes on these dates is not on them: the home it is at now did not hold it then.
      const stays = calendarStays(records, manage, { from: addLocalDays(input.from, -1), to: input.to },
        record => shown.has(record.product_id) && (moved.has(record.id) || !staySegmentsFrom(record.segments_json))).map(({ name: _name, ...stay }) => stay)
      const homeCount = input.page ? Number((rows.at(-1)!.results[0] as { home_count: number }).home_count) : listed.length
      return {
        homes: listed.map((home, index) => ({ home: Object.fromEntries(fields.map(field => [field, home[field]])) as Stays extends false ? Omit<StayCalendarHome, 'photos'> : StayCalendarHome, listing_status: home.listing_status, nights: nights[index]!, can_edit_nights: home.can_edit_nights })),
        weekdayRules: new Map<string, StayRestrictedWeekdays>(listed.map(home => [home.product_id, home])),
        stays, segments, records: records as BookedRecordInRange[],
        homeCount, hasNextHome: input.page ? homeCount > input.page.size : false,
      }
    },
  }
}

/** The stays among booked records that `keep` keeps and that hold a night of [from, to), as the calendar and the bookings list show them, earliest check-in first. */
type CalendarBookedRecord = BookedRecordInRange & { calendar_money?: string | null; viewer_manages_money?: number }

export function calendarStays(records: CalendarBookedRecord[], manage: boolean, window: { from: string; to: string }, keep: (record: CalendarBookedRecord) => boolean, now = new Date()): Array<StayCalendarStay & { name: string }> {
  return records.flatMap((record) => {
    if (record.unit !== 'nights' || record.conversation_id === null || !keep(record)) return []
    if (record.adults === null || record.children === null) throw new Error(`Stay ${record.id} has no party breakdown`)
    const stay = { unit: 'nights' as const, booking_id: record.id, conversation_id: record.viewer_seated ? record.conversation_id : null, product_id: record.product_id, status: record.status,
      guest_name: manage ? record.guest_name : stayGuestFirstName(record.guest_name), adults: record.adults, children: record.children,
      check_in_date: bookingDay(record.starts_at, record.timezone), check_out_date: record.actual_check_out_date ?? bookingDay(record.ends_at, record.timezone), ...(manage ? { channel: record.channel } : {}), ...(Number(record.overbooked) === 1 ? { overbooked: true as const } : {}), name: record.product_name,
      ...stayMoneyOnCalendar(record, now) }
    return staysOverlap(stay, window.from, window.to) ? [stay] : []
  }).sort((a, b) => a.check_in_date.localeCompare(b.check_in_date) || a.booking_id.localeCompare(b.booking_id))
}

/** One home's part of a stay moved partway through: its own bar, joined to the stay's other parts by `continues_from` and `continues_to`. */
export type StayCalendarSegment = StayCalendarStay & { segment_key: string; continues_from: boolean; continues_to: boolean }

/**
 * The parts of moved stays at the homes `keep` keeps that hold a night of [from, to): one per home the guest slept at in
 * turn. A stay that never left its home has none, and is drawn by `calendarStays` alone.
 */
export function calendarStaySegments(records: CalendarBookedRecord[], manage: boolean, window: { from: string; to: string }, keep: (productId: string) => boolean, now = new Date()): StayCalendarSegment[] {
  return records.flatMap(record => {
    const segments = staySegmentsFrom(record.segments_json)
    if (!segments || record.unit !== 'nights' || record.conversation_id === null) return []
    const [stay] = calendarStays([record], manage, { from: '0000-01-01', to: '9999-12-31' }, () => true, now)
    if (!stay) return []
    const { name: _name, ...shown } = stay
    return segments.flatMap((segment, index): StayCalendarSegment[] => {
      const part = { ...shown, product_id: segment.product_id, check_in_date: segment.from, check_out_date: segment.to,
        segment_key: `${record.id}:${index}`, continues_from: index > 0, continues_to: index < segments.length - 1 }
      return keep(segment.product_id) && staysOverlap(part, window.from, window.to) ? [part] : []
    })
  })
}

/** What the people who manage the business read of a stay's money on the calendar: its total, what was paid and what it owes now. */
export interface StayCalendarDue { from: string; to: string; due_on: string; amount_minor: number; owed: boolean }
type CalendarMoney = Pick<StayCalendarStay, 'total_minor' | 'paid_minor' | 'payment_status' | 'billed_nights' | 'owed_minor' | 'dues'>

/** What a stay owes now, and every unpaid part of it on the nights it pays for: each month's own, the whole stay for a balance or a deposit, joined where they cover the same nights. */
function duesOnCalendar(record: CalendarBookedRecord, dues: Due[]): Pick<CalendarMoney, 'owed_minor' | 'dues'> {
  const checkIn = bookingDay(record.starts_at, record.timezone)
  const checkOut = record.actual_check_out_date ?? bookingDay(record.ends_at, record.timezone)
  const joined = new Map<string, StayCalendarDue>()
  for (const due of dues) {
    const from = due.period_start && due.period_start > checkIn ? due.period_start : checkIn
    const to = due.period_end && due.period_end < checkOut ? due.period_end : checkOut
    // A deposit owed now and a balance due later cover the same nights but stay apart: each says when it is due.
    const key = `${from}${to}${due.owed}${due.due_on}`
    const same = joined.get(key)
    if (same) same.amount_minor += due.owed_minor
    else joined.set(key, { from, to, due_on: due.due_on, amount_minor: due.owed_minor, owed: due.owed })
  }
  return { owed_minor: dues.reduce((sum, due) => sum + (due.owed ? due.owed_minor : 0), 0), ...(joined.size ? { dues: [...joined.values()].sort((x, y) => x.from.localeCompare(y.from) || x.due_on.localeCompare(y.due_on)) } : {}) }
}

function stayMoneyOnCalendar(record: CalendarBookedRecord, now: Date): CalendarMoney {
  if (record.total_minor === null || record.created_at === undefined) return {}
  let money: StayMoneyRow
  let deposit_received_minor: number
  if (record.viewer_manages_money !== undefined) {
    if (!record.viewer_manages_money) return {}
    if (record.calendar_money === null) throw new Error('A priced calendar booking is missing its payment totals')
    const aggregate = JSON.parse(record.calendar_money!) as {
      offline_payments_json: Pick<StayPayment, 'amount_minor' | 'period_start'>[]
      online_payments_json: Pick<StayOnlinePayment, 'captured_minor' | 'refunded_minor' | 'period_start' | 'requested'>[]
      installments_json: unknown[] | null
      rent_due_day: number | null
      rent_schedule_json: RentSchedule | null
      rent_earlier_rates_json: RentEarlierRates | null
      deposit_received_minor: number
    }
    money = {
      offline_payments_json: JSON.stringify(aggregate.offline_payments_json),
      online_payments_json: JSON.stringify(aggregate.online_payments_json),
      installments_json: aggregate.installments_json === null ? null : JSON.stringify(aggregate.installments_json),
      rent_due_day: aggregate.rent_due_day,
      rent_schedule_json: aggregate.rent_schedule_json === null ? null : JSON.stringify(aggregate.rent_schedule_json),
      rent_earlier_rates_json: aggregate.rent_earlier_rates_json ? JSON.stringify(aggregate.rent_earlier_rates_json) : null,
    }
    deposit_received_minor = aggregate.deposit_received_minor
  } else {
    const { offline_payments_json: offline, online_payments_json: online, installments_json: plan } = record
    if (offline === undefined || offline === null || online === undefined || online === null) return {}
    money = { offline_payments_json: offline, online_payments_json: online, installments_json: plan ?? null,
      rent_due_day: record.rent_due_day, rent_schedule_json: record.rent_schedule_json, rent_earlier_rates_json: record.rent_earlier_rates_json }
    deposit_received_minor = record.deposit_received_minor ?? 0
  }
  const totals = stayMoney(ledgerStay(record), money, now)
  const owed = bookingDues({ ...record, created_at: record.created_at, deposit_minor: record.deposit_minor ?? null, deposit_received_minor }, totals, now)
  return { total_minor: record.total_minor, paid_minor: totals.paid_minor, payment_status: totals.payment_status, ...(totals.billed_nights ? { billed_nights: totals.billed_nights } : {}), ...duesOnCalendar(record, owed) }
}

function homesWithPhotosFrom<T extends StayHomeSelection>(
  [rows, prices, photoRows]: D1Result[],
  project: (home: StayHomeSelection, row: Record<string, unknown>) => T,
  priceAt?: string,
) {
  const photos = productPhotosFromPlacements(groupMediaPlacements(photoRows!.results))
  return stayHomesFrom(rows!, prices!, project, priceAt).map(home => ({
    ...home, photos: (photos.get(home.product_id) ?? []).map(stayPhoto),
  }))
}

/** Every night of [from, to) at one home, read for whoever already has the home. */
async function homeNights(db: DbClient, organizationId: string, home: StayHomeCore, from: string, to: string): Promise<StayNight[]> {
  return (await homesNights(db, organizationId, [home], from, to))[0]!
}

/** What is read of each saved night and of what a channel last took, in the order homeNightsQueries reads them. */
const NIGHT_FIELDS = ['date', 'closed', 'min_stay_arrival', 'max_stay', 'closed_to_arrival', 'closed_to_departure', 'cancellation_policy', 'source', 'has_inventory',
  'price_minor', 'sibling_product_id', 'sibling_name', 'source_readable', 'seasonal_rule_id'] as const
const PUSH_FIELDS = ['date', 'state', 'detail', 'sent_minimum'] as const

/**
 * A home's nights as one row, each night an array of its fields: a row per night repeats the home and every name, five times the bytes to build and read.
 * What each other listing of its unit takes is a row of its own, so a row never holds more than one listing's nights.
 */
const nightsByHome = (fields: readonly string[], query: string, home = '') =>
  `SELECT product_id, ${home}json_group_array(json_array(${fields.join(', ')})) AS nights FROM (${query}) GROUP BY product_id${fields.includes('sibling_product_id') ? ', sibling_product_id' : ''}`
type Stored = string | number | null
/** A saved night, from its NIGHT_FIELDS in their order. Written out: a calendar reads thousands, and an object built from field names costs ten times one of a known shape. */
const savedNight = ([date, closed, min_stay_arrival, max_stay, closed_to_arrival, closed_to_departure, cancellation_policy, source, has_inventory,
  price_minor, sibling_product_id, sibling_name, source_readable, seasonal_rule_id]: Stored[]) => ({ date: date as string, closed, min_stay_arrival, max_stay, closed_to_arrival, closed_to_departure,
  cancellation_policy, source, has_inventory, price_minor, sibling_product_id, sibling_name, source_readable, seasonal_rule_id })
type SavedNight = ReturnType<typeof savedNight>
/** What a channel last took of a night, from its PUSH_FIELDS in their order. A mapped home with nothing sent has one, with no date. */
const pushedNight = ([date, state, detail, sent_minimum]: Stored[]) => ({ date: date as string | null, state: state as 'pending' | 'pushed' | 'needs_review', detail: detail as string | null, sent_minimum })

/** A map of each home's nights by date. */
class NightsByHome<Night> extends Map<string, Map<string, Night>> {
  of(home: string) {
    let nights = this.get(home)
    if (!nights) this.set(home, nights = new Map())
    return nights
  }
}

/** The furthest past a night a booking or block is read to tell whether the night is part of a gap. */
const GAP_REACH = STAY_GAP_NIGHTS.max + 1

/**
 * The statements that read the nights of [from, to) at the homes `products`
 * selects: overrides, occupied nights and, when asked,
 * what each channel last took. `organization` is SQL naming the organization.
 */
const nightHasInventory = (night: string) => `(${night}.source = 'host' OR ${night}.closed = 1 OR ${night}.closed_for_reservation = 1
  OR ${night}.min_stay_arrival IS NOT NULL OR ${night}.max_stay IS NOT NULL OR ${night}.closed_to_arrival = 1 OR ${night}.closed_to_departure = 1)`

/** A saved block; a channel's reservation-busy import counts only when `includeReservation`. */
export function stayNightClosedSql(night: string, includeReservation = false) {
  return `(${night}.closed = 1${includeReservation ? '' : ` AND (${night}.source = 'host' OR ${night}.closed_for_reservation = 0)`})`
}

/** Host decisions at the home or an active sibling; reservation-busy imports are not host blocks. */
export function stayHostClosedSql(home: string, night: string, includeOwn = true) {
  return `EXISTS (SELECT 1 FROM product_stay_configs closure_home
    JOIN products closure_product ON closure_product.organization_id = closure_home.organization_id AND closure_product.id = closure_home.product_id AND closure_product.removed_at IS NULL
    JOIN product_nights closure_night ON closure_night.organization_id = closure_home.organization_id AND closure_night.product_id = closure_home.product_id
    WHERE closure_home.organization_id = ${home}.organization_id
      AND (${includeOwn ? `closure_home.product_id = ${home}.product_id OR` : ''} (${home}.unit_id IS NOT NULL AND closure_home.unit_id = ${home}.unit_id${includeOwn ? '' : ` AND closure_home.product_id <> ${home}.product_id`}))
      AND closure_night.date = ${night} AND (${stayNightClosedSql('closure_night')}${includeOwn ? ` OR (closure_home.product_id = ${home}.product_id AND closure_night.closed = 1)` : ''}))`
}

const preparationDaysSql = "COALESCE(json_extract(cfg.calendar_rules, '$.turnover_days'), 0)"
const preparationDateSql = (operator: '-' | '+', days: string) =>
  `COALESCE(date(?, '${operator}' || ${days} || ' days'), '${operator === '-' ? '0000-01-01' : '9999-12-31'}')`

function homeNightsQueries(organization: BatchQuery, products: BatchQuery, from: string, to: string,
  { channel = false, checkInventory = true, visiblePage = false, preparation = false, explainMinimumGaps = false, viewer = null as { organizationWide: string; member: string; role?: string } | null } = {}): Array<BatchQuery & { order?: string }> {
  const org = organization.query, ids = products.query
  // A gap is known by the bookings and blocks on both sides of it, so those are read a gap's reach past each end. A night before a home's today is
  // never free, so nothing earlier than the day before the earliest today on Earth bounds a gap: two days before UTC's.
  const past = addLocalDays(new Date().toISOString().slice(0, 10), -2)
  const before = addLocalDays(from, -GAP_REACH)
  const around: [string, string] = [from <= past ? from : before > past ? before : past, to <= past ? to : addLocalDays(to, GAP_REACH)]
  const sourceAccess = viewer ? `CASE WHEN ${viewer.organizationWide} = 1 THEN 1 ELSE ${listingGrantSql('source.organization_id', 'source.product_id', viewer.member, 'details', viewer.role)} END` : '1'
  const claimAccess = viewer ? `CASE WHEN ${viewer.organizationWide} = 1 THEN 1 ELSE (${listingGrantSql('n.organization_id', 'n.source_product_id', viewer.member, 'details', viewer.role)} AND ${bookingListingScopeSql('n.organization_id', 'n.booking_product_id', viewer.member, viewer.role!, 'details')}) END` : '1'
  // Keep access checks outside the bounded claims so both view arms can use the booking date window. A booking's claims on a home differ only in
  // their date, so they are one row naming its dates. The last claim read names a night: of a moved stay's two, the one at the home it was booked on.
  const claimsOrder = 'created_at DESC, booking_id DESC, at_booked_home'
  const claimsRead = (query: string, homes = '') => `WITH ${homes}claims AS MATERIALIZED (${query}) SELECT n.product_id, n.booking_id, n.source_product_id, n.source_internal_name AS source_name, ${claimAccess} AS source_readable, group_concat(n.date) AS dates,
      n.created_at, n.source_product_id = (SELECT booked_product_id FROM bookings WHERE id = n.booking_id) AS at_booked_home
    FROM claims n GROUP BY n.created_at, n.booking_id, n.product_id, n.source_product_id ORDER BY ${claimsOrder}`
  // Only a cancellation override needs a check for inventory to determine the source of a night.
  const savedFields = `SELECT n.product_id, n.date, ${stayNightClosedSql('n', true)} AS closed, n.min_stay_arrival, n.max_stay,
    n.closed_to_arrival, n.closed_to_departure, n.cancellation_policy, n.source, CASE WHEN n.cancellation_policy IS NOT NULL THEN ${nightHasInventory('n')} END AS has_inventory`
  const siblingBlocks = (homes: string) => `SELECT target.product_id, n.date, 1 AS closed, NULL AS min_stay_arrival, NULL AS max_stay,
      0 AS closed_to_arrival, 0 AS closed_to_departure, NULL AS cancellation_policy, n.source, 1 AS has_inventory,
      NULL AS price_minor, source.product_id AS sibling_product_id, source.internal_name AS sibling_name, ${sourceAccess} AS source_readable, NULL AS seasonal_rule_id
    FROM ${homes}
    JOIN product_stay_configs source ON source.organization_id = target.organization_id AND source.unit_id = target.unit_id AND source.product_id <> target.product_id
    JOIN products source_home ON source_home.id = source.product_id AND source_home.organization_id = source.organization_id AND source_home.removed_at IS NULL
    JOIN product_nights n ON n.organization_id = source.organization_id AND n.product_id = source.product_id AND ${stayNightClosedSql('n')}
    WHERE target.organization_id = ${org} AND target.unit_id IS NOT NULL`
  if (visiblePage) {
    const page = `(${ids}) page_home`
    const channelPushes = {
      query: nightsByHome(PUSH_FIELDS, `SELECT mapping.product_id, mapping.enabled AS channel_enabled, mapping.import_stage AS channel_stage, push.date, push.state, push.detail,
          CASE WHEN mapping.enabled = 1 AND push.state = 'pushed'
            THEN json_extract(push.sent_json, '$.min_stay_arrival') END AS sent_minimum
        FROM ${page}
        CROSS JOIN product_channel_mappings mapping ON mapping.product_id = page_home.product_id
          AND mapping.provider = 'channex' AND mapping.organization_id = ${org}
        LEFT JOIN channel_night_pushes push ON push.product_id = mapping.product_id AND push.provider = mapping.provider
          AND push.organization_id = mapping.organization_id AND push.date >= ? AND push.date < ?`, 'channel_enabled, channel_stage, '),
      params: [...products.params!, ...organization.params!, from, to],
    }
    return [{
      query: nightsByHome(NIGHT_FIELDS, `${savedFields}, NULL AS price_minor, NULL AS sibling_product_id, NULL AS sibling_name, 1 AS source_readable, n.seasonal_rule_id
        FROM ${page} CROSS JOIN product_nights n ON n.product_id = page_home.product_id AND n.date >= ? AND n.date < ?
        WHERE n.organization_id = ${org} AND ((n.date >= ? AND n.date < ?) OR ${stayNightClosedSql('n', true)} OR n.min_stay_arrival IS NOT NULL)
        UNION ALL ${siblingBlocks(`${page} CROSS JOIN product_stay_configs target ON target.product_id = page_home.product_id`)} AND n.date >= ? AND n.date < ?`),
      params: [...products.params!, ...around, ...organization.params!, from, to, ...products.params!, ...organization.params!, ...around],
    }, {
      query: claimsRead(`SELECT n.organization_id, n.product_id, n.date, n.booking_id, n.source_product_id, n.source_internal_name, n.booking_product_id, n.created_at
        FROM occupied_stay_nights n
        WHERE n.organization_id = ${org} AND n.product_id IN (${ids}) AND n.date >= ? AND n.date < ?
          AND n.starts_at >= ? AND n.starts_at < ? AND n.ends_at > ?`),
      params: [...organization.params!, ...products.params!, ...around, addLocalDays(around[0], -MAX_STAY_NIGHTS - 2), addLocalDays(around[1], 2), addLocalDays(around[0], -2)],
      order: claimsOrder,
    }, channelPushes, {
      query: `SELECT page_home.product_id, pr.stay_date AS date, pr.unit_amount AS price_minor
        FROM ${page} CROSS JOIN prices pr INDEXED BY prices_stay_date_unique
          ON pr.product_variant_id = ${stayNightVariantSql(org, 'page_home.product_id')}
          AND pr.organization_id = ${org} AND pr.stay_date >= ? AND pr.stay_date < ?`,
      params: [...products.params!, ...organization.params!, ...organization.params!, from, to],
    }]
  }
  // Each home's nights and bookings are read as far past the window as its own rules look: its gap nights and its preparation days, or as far as a
  // gap goes where one its minimum keeps closed is explained. A stay that ended before today still needs its preparation days.
  const gapNights = to <= past ? '0' : explainMinimumGaps ? `${GAP_REACH}` : `COALESCE(json_extract(cfg.calendar_rules, '$.gap_nights'), 0)`
  const reach = preparation ? `max(${gapNights}, ${preparationDaysSql})` : gapNights
  const nightHomes = (prices: boolean) => `night_homes AS MATERIALIZED (
      SELECT cfg.product_id, max(${preparationDateSql('-', reach)}, ?) AS first, ${preparationDateSql('+', reach)} AS last${prices ? `, ${stayNightVariantSql('cfg.organization_id', 'cfg.product_id')} AS variant_id` : ''}
      FROM product_booking_configs cfg WHERE cfg.organization_id = ${org} AND cfg.product_id IN (${ids})
    )`
  const nightHomesParams = [from, preparation ? '0000-01-01' : from < past ? from : past, to, ...organization.params!, ...products.params!]
  // Outside the window a night is read only for what bounds a gap: its closure and its minimum. Only the window's nights need a price.
  const overrides = {
    query: nightsByHome(NIGHT_FIELDS, `WITH ${nightHomes(true)}
      ${savedFields},
        CASE WHEN n.date >= ? AND n.date < ? THEN ${stayNightPriceSql('home.variant_id')} END AS price_minor, NULL AS sibling_product_id, NULL AS sibling_name, 1 AS source_readable, n.seasonal_rule_id
      FROM night_homes home CROSS JOIN product_nights n ON n.product_id = home.product_id AND n.date >= home.first AND n.date < home.last
      WHERE n.organization_id = ${org} AND ((n.date >= ? AND n.date < ?) OR ${stayNightClosedSql('n', true)} OR n.min_stay_arrival IS NOT NULL)
      UNION ALL ${siblingBlocks('night_homes home CROSS JOIN product_stay_configs target ON target.product_id = home.product_id')} AND n.date >= home.first AND n.date < home.last`),
    params: [...nightHomesParams, from, to, ...organization.params!, from, to, ...organization.params!],
  }
  if (!checkInventory) return [overrides]
  return [overrides, {
    query: claimsRead(`SELECT n.organization_id, n.product_id, n.date, n.booking_id, n.source_product_id, n.source_internal_name, n.booking_product_id, n.created_at
      FROM night_homes home CROSS JOIN occupied_stay_nights n ON n.product_id = home.product_id AND n.date >= home.first AND n.date < home.last
        AND n.starts_at >= date(home.first, '-${MAX_STAY_NIGHTS + 2} days') AND n.starts_at < date(home.last, '+2 days') AND n.ends_at > date(home.first, '-2 days')
      WHERE n.organization_id = ${org}`, `${nightHomes(false)}, `),
    params: [...nightHomesParams, ...organization.params!],
  }, ...(channel ? [{
    query: nightsByHome(PUSH_FIELDS, `SELECT push.product_id, push.date, push.state, push.detail,
        CASE WHEN mapping.enabled = 1 AND push.state = 'pushed'
          THEN json_extract(push.sent_json, '$.min_stay_arrival') END AS sent_minimum
      FROM product_channel_mappings mapping
      CROSS JOIN channel_night_pushes push ON push.product_id = mapping.product_id
        AND push.provider = mapping.provider AND push.organization_id = mapping.organization_id
      WHERE mapping.organization_id = ${org} AND mapping.product_id IN (${ids}) AND push.date >= ? AND push.date < ?`),
    params: [...organization.params!, ...products.params!, from, to],
  }] : [])]
}

/** Every night of [from, to) at each of these homes, in their order, with what their channel last took. */
async function homesNights(db: DbClient, organizationId: string, homes: readonly StayHomeCore[], from: string, to: string): Promise<StayNight[][]> {
  return homeNightsFrom(homes, await executeBatch(db, homeNightsQueries({ query: '?', params: [organizationId] }, { query: 'SELECT value FROM json_each(?)', params: [d1JsonStringSet(homes.map(home => home.product_id))] }, from, to, { channel: true }), { operation: 'Read home nights' }), from, to) as StayNight[][]
}

/** What homeNightsQueries reads of a booking's claim on a home: its nights are in `dates`. */
interface NightClaim { product_id: string; dates: string; booking_id: string; source_product_id?: string; source_name?: string; source_readable?: number }

/** The effective nights and claims at each home, with the channel status when requested. */
function homeNightsFrom(homes: ReadonlyArray<StayRestrictedWeekdays & Pick<StayHomeCore, 'product_id' | 'min_nights' | 'base_price_minor' | 'calendar_rules' | 'currency' | 'timezone'>>, results: Array<{ results: unknown[] }>, from: string, to: string, explainMinimumGaps = false): Array<Array<Omit<StayNight, 'channel'> & Partial<Pick<StayNight, 'channel'>>>> {
  if (!homes.length) return []
  const dates = nightDates([[from, to]])
  const [saved = [], claimed = [], pushed, datedPrices] = results.map(result => result.results) as [
    unknown[], unknown[], unknown[] | undefined, Array<{ product_id: string; date: string; price_minor: number }> | undefined,
  ]
  const savedByHome = new NightsByHome<SavedNight>(), siblingBlocks = new NightsByHome<SavedNight>()
  for (const { product_id, nights } of saved as Array<{ product_id: string; nights: string }>) {
    const own = savedByHome.of(product_id), blocks = siblingBlocks.of(product_id)
    for (const values of JSON.parse(nights) as Stored[][]) {
      const night = savedNight(values)
      if (!night.sibling_product_id) own.set(night.date, night)
      else blocks.set(night.date, night)
    }
  }
  const pushes = pushed && new NightsByHome<ReturnType<typeof pushedNight>>()
  for (const { product_id, nights } of (pushed ?? []) as Array<{ product_id: string; nights: string }>) for (const values of JSON.parse(nights) as Stored[][]) {
    const push = pushedNight(values)
    if (push.date !== null) pushes!.of(product_id).set(push.date, push)
  }
  const prices = datedPrices && new NightsByHome<number>()
  for (const { product_id, date, price_minor } of datedPrices ?? []) prices!.of(product_id).set(date, price_minor)
  // A night both homes of a unit hold is the home's own booking.
  const claimsByHome = new NightsByHome<NightClaim>()
  for (const own of [false, true]) for (const claim of claimed as NightClaim[]) {
    if ((claim.source_product_id === claim.product_id) !== own) continue
    const nights = claimsByHome.of(claim.product_id)
    for (const date of claim.dates.split(',')) nights.set(date, claim)
  }
  return homes.map((home) => {
    const nights: Array<Omit<StayNight, 'channel'> & Partial<Pick<StayNight, 'channel'>>> = []
    const reach = home.calendar_rules?.gap_nights
    const lastMinuteDays = home.calendar_rules?.last_minute_days
    const saved = savedByHome.of(home.product_id), blocks = siblingBlocks.of(home.product_id), claims = claimsByHome.of(home.product_id)
    const sent = pushes?.of(home.product_id), dated = prices?.of(home.product_id)
    const today = explainMinimumGaps || sent?.size || reach || lastMinuteDays !== undefined ? homeToday(home.timezone) : ''
    const lastMinute = lastMinuteDays === undefined ? null
      : { through: addLocalDays(today, lastMinuteDays), nights: home.calendar_rules!.last_minute_min_nights! }
    const free = (date: string) => date >= today && !claims.has(date) && !blocks.has(date) && Number(saved.get(date)?.closed ?? 0) !== 1
    const priceOf = (date: string, row: SavedNight | undefined) => row && (dated ? dated.get(date) ?? null : row.price_minor)
    /** The free nights around this one, when a booking, a block or today ends them on both sides within the home's reach. */
    const gap = (night: string): number | null => {
      let length = 1
      for (const step of [-1, 1]) {
        let other = addLocalDays(night, step)
        for (; free(other); other = addLocalDays(other, step)) if (++length > reach!) return null
      }
      return length
    }
    const policyFor = (night: string, row: SavedNight | undefined, price = priceOf(night, row)) => {
      const policy = resolveStayNightPolicy(home, night, {
        price_minor: price == null ? null : Number(price),
        min_stay_arrival: row?.min_stay_arrival == null ? null : Number(row.min_stay_arrival),
      })
      // A minimum the host set on the night itself stays; otherwise, a season's included, a gap too short for the minimum takes any stay that fits.
      const hostMinimum = row?.min_stay_arrival != null && row.seasonal_rule_id === null
      if (reach && !hostMinimum && free(night)) {
        const length = gap(night)
        if (length !== null && length < policy.min_stay_arrival) policy.min_stay_arrival = 1
      }
      // So does one an arrival this soon takes, when the home's last-minute minimum is shorter.
      if (lastMinute && !hostMinimum && night >= today && night <= lastMinute.through && lastMinute.nights < policy.min_stay_arrival) policy.min_stay_arrival = lastMinute.nights
      return policy
    }
    // Explain only complete gaps, using the occupied nights and overrides already in this read.
    const minimumGaps = new Map<string, NonNullable<StayNight['minimum_gap']>>()
    const booked = explainMinimumGaps ? [...claims.keys()].sort() : []
    for (let i = 1; i < booked.length; i++) {
      const previous = booked[i - 1]!, end = booked[i]!
      if (previous >= to) break
      if (end <= from || end <= today) continue
      const length = days(previous, end) - 1
      if (length < 1) continue
      const start = addLocalDays(previous, 1)
      if (start >= to || !free(start)) continue
      const firstMinimum = policyFor(start, saved.get(start)).min_stay_arrival
      if (firstMinimum <= length) continue
      const gapDates = nightDates([[start, end]])
      const tooShort = gapDates.every((night, offset) => offset === 0 || (free(night) &&
        policyFor(night, saved.get(night)).min_stay_arrival > length - offset))
      if (tooShort) {
        const detail = { from: start, to: end, nights: length, first_minimum: firstMinimum }
        for (const night of gapDates) if (night >= from && night < to) minimumGaps.set(night, detail)
      }
    }
    for (const night of dates) {
      const row = saved.get(night), claim = claims.get(night), siblingBlock = blocks.get(night)
      const stayId = claim?.booking_id ?? null
      const price = priceOf(night, row)
      const sibling: NonNullable<StayNight['sibling_closure']> | null = claim?.source_product_id && claim.source_product_id !== home.product_id
        ? { product_id: claim.source_product_id, internal_name: claim.source_name!, booking_id: claim.booking_id, code: 'booked' as const }
        : !claim && siblingBlock ? { product_id: String(siblingBlock.sibling_product_id), internal_name: String(siblingBlock.sibling_name), booking_id: null, code: 'blocked' as const } : null
      if (sibling && Number(claim ? claim.source_readable : siblingBlock?.source_readable) === 0) { sibling.product_id = null; sibling.internal_name = null; sibling.booking_id = null }
      const closed = Number(row?.closed ?? 0) === 1 || sibling !== null
      const push = sent?.get(night)
      const policy = policyFor(night, row, price)
      const minimumDiffers = push && night >= today
        && typeof push.sent_minimum === 'number' && push.sent_minimum !== policy.min_stay_arrival
      const channel: StayNight['channel'] = push ? minimumDiffers
        ? { state: 'needs_review', detail: `Blawby has a ${policy.min_stay_arrival}-night minimum. Channex last confirmed a ${push.sent_minimum}-night minimum.` }
        : { state: push.state, detail: push.detail } : null
      const minimumGap = minimumGaps.get(night)
      nights.push({
        date: night, available: !closed && stayId === null, booking_id: sibling ? null : stayId, closed, closed_on_home: Number(row?.closed ?? 0) === 1, sibling_closure: sibling,
        ...policy,
        cancellation_policy: row ? row.cancellation_policy as StayNightCancellationPolicy | null : null,
        max_stay: row?.max_stay == null ? null : Number(row.max_stay),
        closed_to_arrival: stayEndpointClosed(night, row?.closed_to_arrival, home.restricted_checkin_weekdays),
        closed_to_departure: stayEndpointClosed(night, row?.closed_to_departure, home.restricted_checkout_weekdays),
        source: row && (row.cancellation_policy == null || Number(row.has_inventory) === 1 || price != null) ? row.source as 'host' | 'import' : null,
        ...(pushes ? { channel } : {}),
        ...(row?.seasonal_rule_id ? { seasonal_rule_id: row.seasonal_rule_id as string } : {}),
        ...(minimumGap ? { minimum_gap: minimumGap } : {}),
      })
    }
    return nights
  })
}

function nightDates(ranges: ReadonlyArray<readonly [string, string]>): string[] {
  return ranges.flatMap(([from, to]) => Array.from({ length: days(from, to) }, (_, offset) => addLocalDays(from, offset)))
}

/**
 * Tell the home's channel, if it has one, the current state of these nights:
 * they join its delivery outbox and go now unless Channex's rate limit or a
 * retry wait holds them. The outcome is part of the write's result; a night
 * the channel did not take reads needs_review on the calendar.
 */
export async function pushNights(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, ranges: ReadonlyArray<readonly [string, string]>, queue: NightQueue = 'dates', shareUnit = false): Promise<ChannelPushCompletion> {
  try {
    const all = { sql: '1 = 1', params: [] }
    const organization = { query: '?', params: [access.organizationId] }
    // The home and, when its nights are the unit's, the present homes sharing its unit: read through the same home query, in one batch.
    const siblingIds = { query: `SELECT sibling.product_id FROM product_stay_configs source
      JOIN product_stay_configs sibling ON sibling.organization_id = source.organization_id AND sibling.unit_id = source.unit_id AND sibling.product_id <> source.product_id
      WHERE source.organization_id = ? AND source.product_id = ? AND source.unit_id IS NOT NULL`, params: [access.organizationId, productId] }
    const read = await executeBatch(db, [...stayHomeQueries(organization, productId, all), ...shareUnit ? stayHomeQueries(organization, siblingIds, all) : []], { operation: 'Read homes' })
    const [home] = stayHomesFrom(read[0]!, read[1]!, stayHomeDetailsFrom)
    if (!home && !await queryFirst(db, 'SELECT id FROM products WHERE organization_id = ? AND id = ? AND removed_at IS NOT NULL', [access.organizationId, productId])) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
    const siblings = shareUnit ? stayHomesFrom(read[2]!, read[3]!, stayHomeDetailsFrom) : []
    // Homes of one unit share a time zone; only nights from today there are queued for them.
    const siblingDates = siblings.length ? nightDates(ranges).filter(night => night >= homeToday(siblings[0]!.timezone)) : []
    if (siblingDates.length && queue !== 'saved') await executeBatch(db, [pendingConnectedChannelNightsQuery(access.organizationId, [{ product_id: productId, dates: siblingDates }], new Date().toISOString(), null, 'siblings')], { operation: 'Queue unit availability' })
    let outcome = home ? await pushStayNights(db, env, access.organizationId, home, nightDates(ranges), (from, to) => homeNights(db, access.organizationId, home, from, to), queue) : null
    if (!siblingDates.length) return outcome
    for (const other of siblings) {
      const pushed = await pushStayNights(db, env, access.organizationId, other, siblingDates, (from, to) => homeNights(db, access.organizationId, other, from, to), 'dates')
      await publishStayInvalidation(env, { type: 'nights.changed', organization_id: access.organizationId, location_id: other.location_id, product_id: other.product_id, booking_id: null }, { updated_at: new Date().toISOString() })
      if (pushed?.state === 'needs_review' || (pushed?.state === 'pending' && outcome?.state !== 'needs_review') || outcome === null) outcome = pushed
    }
    return outcome
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause))
  }
}

/**
 * The full sync of a home's calendar to the Channex property it is mapped to,
 * enabled or not: an import's inventory, or a home syncing again. Fails the
 * way a save's push fails; the caller decides what its import does with it.
 */
export async function syncStayCalendar(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv, access: StayAccess, productId: string, mapping: ChannexMapping): Promise<ChannelPush> {
  const home = await readStayHome(db, access, productId)
  return pushStayCalendar(db, env, access.organizationId, home, mapping, (from, to) => homeNights(db, access.organizationId, home, from, to))
}

type StayCalendarVerification = {
  state: 'verified' | 'needs_attention' | 'not_connected'; checked_dates: string[]; unverified_dates: string[]; mismatches: string[]; detail: string | null
}

/** Read occupancy and channel readiness together for the homes the caller already selected. */
export async function verifyStayCalendarsOccupancy(db: DbClient, env: ChannexEnv, access: StayAccess,
  homes: ReadonlyArray<{ home: StayHomeCore; dates: readonly string[] }>): Promise<StayCalendarVerification[]> {
  requireManager(access)
  const requested = homes.map(({ home, dates }) => {
    const from = homeToday(home.timezone), to = addLocalDays(from, STAY_CALENDAR_DAYS)
    const sorted = [...new Set(dates.map(value => date(value, 'date')))].sort()
    return { home, from, to, sorted, checked: sorted.filter(value => value >= from && value < to) }
  })
  const organization = access.organizationId
  const checkedHomes = requested.filter(entry => entry.checked.length)
  const first = checkedHomes.map(entry => entry.checked[0]!).sort()[0]
  const last = checkedHomes.map(entry => entry.checked.at(-1)!).sort().at(-1)
  const through = last ? addLocalDays(last, 1) : null
  const productIds = { query: 'SELECT value FROM json_each(?)', params: [d1JsonStringSet(checkedHomes.map(({ home }) => home.product_id))] }
  const [listingRows, ...nightsRows] = await executeBatch(db, [
    airbnbCalendarMappingsQuery(organization, homes.map(({ home }) => home.product_id)),
    ...first && through ? homeNightsQueries({ query: '?', params: [organization] }, productIds, first, through) : [],
  ], { operation: 'Read migration calendar verification' })
  const listings = Map.groupBy(listingRows!.results as AirbnbCalendarMapping[], row => row.product_id)
  const canonicalNights = first && through ? homeNightsFrom(checkedHomes.map(({ home }) => home), nightsRows, first, through) : []
  const occupied = new Map(checkedHomes.map(({ home }, index) => [home.product_id,
    new Set(canonicalNights[index]!.filter(night => !night.available).map(night => night.date))]))
  const results: StayCalendarVerification[] = []
  for (const { home, from, to, sorted, checked } of requested) {
    const mapped = listings.get(home.product_id) ?? []
    const active = mapped.filter(mapping => mapping.active === 1)
    if (!active.length) {
      results.push({ state: mapped.length ? 'needs_attention' : 'not_connected', checked_dates: [], unverified_dates: sorted, mismatches: [],
        detail: mapped.length ? 'Finish connecting this home before verifying Airbnb availability.' : 'Airbnb is not connected for this home. Its channel availability has not been verified.' })
      continue
    }
    const actual = await Promise.all(active.map(mapping => listingCalendar(env, mapping.channel_id, mapping.listing_id, home.timezone)))
    const actualByDate = actual.map(calendar => new Map(calendar.map(night => [night.date, night])))
    const unverified = sorted.filter(value => value < from || value >= to)
    const mismatches = checked.filter(value => actualByDate.some(calendar => calendar.get(value)?.availability !== 0) || !occupied.get(home.product_id)!.has(value))
    results.push({
      state: mismatches.length || unverified.length ? 'needs_attention' : 'verified', checked_dates: checked, unverified_dates: unverified, mismatches,
      detail: mismatches.length ? 'Some occupied or blocked nights are still available in Blawby or Airbnb.' : unverified.length ? `Airbnb read-back covers ${from} through ${addLocalDays(to, -1)}. The other dates have not been verified.` : null,
    })
  }
  return results
}

type CalendarReadback = ChannexMapping & {
  product_id: string; channel_id: string; listing_id: string; timezone: string; previous: string | null; status: string | null; detail: string | null
}

const connectedInventory = `FROM product_channel_mappings m
  JOIN product_airbnb_listings l ON l.organization_id = m.organization_id AND l.product_id = m.product_id
  JOIN channex_connections c ON c.organization_id = l.organization_id AND c.channel_id = l.channel_id AND c.status = 'connected'
  JOIN product_stay_configs s ON s.organization_id = m.organization_id AND s.product_id = m.product_id
  JOIN business_locations b ON b.organization_id = s.organization_id AND b.id = s.location_id
`
const connectedWhere = `WHERE m.organization_id = ? AND m.provider = 'channex' AND m.enabled = 1 AND m.import_stage = 'complete'
    AND l.enabled = 1 AND l.import_stage = 'complete'`

/** One home per existing ARI alarm. An inbound log is a completed read of this exact mapping. */
async function reconcileNextCalendar(env: CloudflareEnv, organizationId: string, now: number, failures: unknown[]): Promise<number | null> {
  const rows = await queryAll<CalendarReadback>(env.DB, `SELECT m.product_id, m.property_id, m.room_type_id, m.rate_plan_id, l.listing_id, l.channel_id, b.timezone,
    log.created_at AS previous, log.status, log.detail
    ${connectedInventory} LEFT JOIN channel_sync_log log ON log.id = (
      SELECT history.id FROM channel_sync_log history WHERE history.organization_id = m.organization_id AND history.product_id = m.product_id
      AND history.provider = 'channex' AND history.direction = 'inbound' AND history.kind = 'restrictions'
      AND history.external_id = json_array(l.channel_id,l.listing_id,m.property_id,m.room_type_id,m.rate_plan_id)
      ORDER BY history.created_at DESC LIMIT 1)
      ${connectedWhere} ORDER BY previous, m.product_id`, [organizationId])
  let next = Infinity
  let due: CalendarReadback | undefined
  for (const row of rows) {
    const today = localDateAt(new Date(now), row.timezone)
    const at = localDateTimeToInstant(today, '02:30', row.timezone, 'compatible').getTime()
    if (at > now) next = Math.min(next, at)
    else if (!row.previous || Date.parse(row.previous) < at) {
      if (!due) due = row
      else next = Math.min(next, now + 5000)
    }
  }
  if (due) {
    const { channel_id, listing_id, property_id, room_type_id, rate_plan_id } = due
    const identity = [channel_id, listing_id, property_id, room_type_id, rate_plan_id]
    const log = (status: 'applied' | 'failed', detail: string): BatchQuery => ({
      query: `INSERT INTO channel_sync_log (id,organization_id,product_id,provider,direction,kind,external_id,status,detail,created_at)
        VALUES (?, ?, ?, 'channex', 'inbound', 'restrictions', ?, ?, ?, ?)`,
      params: [crypto.randomUUID(), organizationId, due.product_id, JSON.stringify(identity), status, detail, new Date(now).toISOString()],
    })
    try {
      if (rows.filter(row => row.product_id === due.product_id).length !== 1) throw new Error('Ambiguous Airbnb listing for calendar readback')
      await reconcileCalendar(env, organizationId, due, now, identity, detail => log('applied', detail))
    } catch (error) {
      failures.push(error)
      await executeBatch(env.DB, [log('failed', error instanceof Error ? error.message : String(error))], { operation: 'Record failed calendar readback' })
    }
  }
  return Number.isFinite(next) ? next : null
}

async function reconcileCalendar(env: CloudflareEnv, organizationId: string, mapping: CalendarReadback, now: number, identity: string[], record: (detail: string) => BatchQuery) {
  const db = env.DB
  const { product_id: productId, timezone } = mapping
  const previous = mapping.status === 'applied' ? mapping.previous : null
  const unresolved = new Set<string>(previous && mapping.detail ? JSON.parse(mapping.detail).review : [])
  const access = { organizationId, actorId: 'system', manage: true } as const
  const from = localDateAt(new Date(now), timezone)
  const to = addLocalDays(from, STAY_CALENDAR_DAYS)
  const home = await readStayHome(db, access, productId)
  const [inventory, local, delivered] = await Promise.all([
    readAirbnbInventory(env, mapping, timezone, from, addLocalDays(to, -1)),
    homeNights(db, organizationId, home, from, to),
    queryAll<{ date: string; sent_json: string; updated_at: string; price_minor: number | null; min_stay_arrival: number | null }>(db,
      `SELECT p.date, p.sent_json, p.updated_at, pr.unit_amount AS price_minor, n.min_stay_arrival
       FROM channel_night_pushes p LEFT JOIN product_nights n ON n.organization_id = p.organization_id AND n.product_id = p.product_id AND n.date = p.date
       LEFT JOIN prices pr ON pr.organization_id = p.organization_id AND pr.product_variant_id = ? AND pr.stay_date = p.date
       WHERE p.organization_id = ? AND p.product_id = ? AND p.provider = 'channex' AND p.state = 'pushed' AND p.sent_json IS NOT NULL
       AND p.date >= ? AND p.date < ? AND (pr.source IS NULL OR pr.source IN ('host','import'))`,
      [home.variant_id, organizationId, productId, from, to]),
  ])
  const sent = new Map(delivered.map(row => [row.date, row]))
  const changes: Array<ImportedNight & { updated_at: string; sent_json: string; confirmed: string }> = []
  const review: string[] = []
  const priceDates = new Set<string>()
  for (const [index, { day, rooms, rate, minimum, stopped }] of inventory.entries()) {
    const night = local[index]!
    if (night.date !== day.date) throw new Error('The local and Airbnb calendar ranges differ')
    if (!night.available || night.booking_id || day.reservation || rooms !== 1) continue
    const price = minorUnits(rate, home.currency)
    const window = home.calendar_rules?.max_days_notice
    const block = stopped && day.manualBlock && (window === undefined || window === -1 || day.date < addLocalDays(from, window))
    const reprice = price !== night.price_minor && price === minorUnits(day.rate, home.currency)
    const changeMinimum = minimum !== night.min_stay_arrival && minimum === day.minStay
    if (!block && !reprice && !changeMinimum) continue
    const prior = sent.get(night.date)
    const before = prior && JSON.parse(prior.sent_json)
    if (!prior || !previous || unresolved.has(day.date) || prior.updated_at > previous || home.unit_id
      || before.availability !== 1 || before.stop_sell !== false || before.min_stay_arrival !== night.min_stay_arrival
      || !before.rate || minorUnits(before.rate, home.currency) !== night.price_minor
      || (changeMinimum && (minimum > MAX_STAY_NIGHTS || (night.max_stay !== null && minimum > night.max_stay)))) {
      review.push(day.date)
      continue
    }
    if (reprice) priceDates.add(day.date)
    changes.push({
      date: day.date, available: !block, closed_for_reservation: false,
      price_minor: reprice ? price : prior.price_minor, min_stay_arrival: changeMinimum ? minimum : prior.min_stay_arrival,
      max_stay: night.max_stay, closed_to_arrival: night.closed_to_arrival, closed_to_departure: night.closed_to_departure,
      updated_at: prior.updated_at, sent_json: prior.sent_json,
      confirmed: JSON.stringify({ ...before, ...(block && { stop_sell: true }), ...(reprice && { rate }), ...(changeMinimum && { min_stay_arrival: minimum }) }),
    })
  }
  const log = record(JSON.stringify({ checked: inventory.length, imported: changes.length, review, baseline: !previous }))
  if (!changes.length) {
    await executeBatch(db, [log], { operation: 'Record Airbnb calendar readback' })
    return
  }
  // Recheck the mapping, occupancy and exact delivery in the same transaction as the import.
  const input = JSON.stringify(changes)
  const guard: BatchQuery = {
    query: `SELECT CASE WHEN (SELECT COUNT(*) ${connectedInventory} ${connectedWhere} AND m.product_id = ? AND s.unit_id IS NULL
        AND l.channel_id = ? AND l.listing_id = ? AND m.property_id = ? AND m.room_type_id = ? AND m.rate_plan_id = ?) = 1
      AND (SELECT COUNT(*) FROM json_each(?) d JOIN channel_night_pushes p ON p.date = d.value ->> '$.date'
        WHERE p.organization_id = ? AND p.product_id = ? AND p.provider = 'channex' AND p.state = 'pushed'
        AND p.updated_at = d.value ->> '$.updated_at' AND p.sent_json = d.value ->> '$.sent_json'
        AND NOT EXISTS (SELECT 1 FROM occupied_stay_nights o WHERE o.organization_id = p.organization_id AND o.product_id = p.product_id AND o.date = p.date)
        AND NOT EXISTS (SELECT 1 FROM product_nights n WHERE n.organization_id = p.organization_id AND n.product_id = p.product_id AND n.date = p.date
          AND (n.closed = 1 OR n.updated_at > ?))
        AND NOT EXISTS (SELECT 1 FROM prices pr WHERE pr.organization_id = p.organization_id AND pr.product_variant_id = ? AND pr.stay_date = p.date
          AND (pr.source NOT IN ('host','import') OR pr.updated_at > ?))) = ?
      THEN 1 ELSE json('Calendar changed during Airbnb readback') END`,
    params: [organizationId, productId, ...identity, input, organizationId, productId, previous, home.variant_id, previous, changes.length],
  }
  const confirm: BatchQuery = {
    query: `UPDATE channel_night_pushes SET sent_json = d.value ->> '$.confirmed', updated_at = ?
      FROM json_each(?) d WHERE organization_id = ? AND product_id = ? AND provider = 'channex' AND date = d.value ->> '$.date'`,
    params: [new Date(now).toISOString(), input, organizationId, productId],
  }
  await importStayNights(db, env, access, productId, changes, { guard, confirm, log, priceDates })
}

/** Deliver pending and missing nights. */
export async function deliverPendingChannelNights(env: CloudflareEnv, organizationId: string, now: number): Promise<number | null> {
  const db = env.DB
  const homes = (await queryAll<{ product_id: string; timezone: string; due: number }>(db, `SELECT m.product_id, l.timezone,
      EXISTS (SELECT 1 FROM channel_night_pushes p WHERE p.organization_id = m.organization_id AND p.product_id = m.product_id
        AND p.provider = 'channex' AND p.state = 'pending') AS due
    FROM product_channel_mappings m
    JOIN products target_home ON target_home.organization_id = m.organization_id AND target_home.id = m.product_id AND target_home.removed_at IS NULL
    JOIN product_stay_configs c ON c.organization_id = m.organization_id AND c.product_id = m.product_id
    JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
    WHERE m.organization_id = ? AND m.provider = 'channex' AND m.enabled = 1`, [organizationId]))
    .map((row) => { const from = localDateAt(new Date(now), row.timezone); return { ...row, from, to: addLocalDays(from, STAY_CALENDAR_DAYS) } })
  const sent = new Map((await queryAll<{ product_id: string; nights: number }>(db, `SELECT json_extract(home.value, '$.product_id') AS product_id, COUNT(p.date) AS nights
    FROM json_each(?) home LEFT JOIN channel_night_pushes p ON p.organization_id = ? AND p.provider = 'channex'
      AND p.product_id = json_extract(home.value, '$.product_id') AND p.date >= json_extract(home.value, '$.from') AND p.date < json_extract(home.value, '$.to')
    GROUP BY 1`, [JSON.stringify(homes.map(({ product_id, from, to }) => ({ product_id, from, to }))), organizationId])).map(row => [row.product_id, row.nights]))
  let next = Infinity
  const syncFailures: unknown[] = []
  for (const row of homes) {
    // A home's calendar gains its next night at its own midnight.
    next = Math.min(next, localDateTimeToInstant(addLocalDays(row.from, 1), '00:00', row.timezone, 'compatible').getTime())
    const added: string[] = []
    if (sent.get(row.product_id) !== STAY_CALENDAR_DAYS) {
      const known = new Set((await queryAll<{ date: string }>(db, "SELECT date FROM channel_night_pushes WHERE organization_id = ? AND product_id = ? AND provider = 'channex' AND date >= ? AND date < ?",
        [organizationId, row.product_id, row.from, row.to])).map(night => night.date))
      for (let offset = 0; offset < STAY_CALENDAR_DAYS; offset++) {
        const night = addLocalDays(row.from, offset)
        if (!known.has(night)) added.push(night)
      }
    }
    if (!added.length && !row.due) continue
    const home = await readStayHome(db, { organizationId, actorId: 'system', manage: true }, row.product_id)
    const read = (start: string, end: string) => homeNights(db, organizationId, home, start, end)
    const retryAt = await deliverStayNights(db, env, organizationId, home, read, added)
    if (retryAt !== null) next = Math.min(next, retryAt)
    await publishStayInvalidation(env, { type: 'nights.changed', organization_id: organizationId, location_id: home.location_id, product_id: home.product_id, booking_id: null }, { updated_at: new Date().toISOString() })
  }
  if (env.CHANNEX_RECONCILE_ORGANIZATION_ID === organizationId) {
    const upcoming = await reconcileNextCalendar(env, organizationId, now, syncFailures)
    if (upcoming !== null) next = Math.min(next, upcoming)
  }
  if (syncFailures.length) throw new BusinessWakeFailure(syncFailures, 'Could not read an Airbnb calendar', Number.isFinite(next) ? next : null)
  return Number.isFinite(next) ? next : null
}

const earlyBirdMonthDays = STAY_PRICING_RULE_TYPES.BOOKED_BEYOND_AT_LEAST_X_DAYS.step

/** Airbnb's host pricing controls. Channex transports both windows in days. */
export const AIRBNB_DISCOUNT_WINDOWS = {
  BOOKED_BEYOND_AT_LEAST_X_DAYS: { min: earlyBirdMonthDays, max: 24 * earlyBirdMonthDays, refusal: 'cms.stay_price_airbnb_early_bird_limit' },
  BOOKED_WITHIN_AT_MOST_X_DAYS: { min: 1, max: STAY_PRICING_RULE_TYPES.BOOKED_WITHIN_AT_MOST_X_DAYS.max, refusal: 'cms.stay_price_airbnb_last_minute_limit' },
} as const

/**
 * Refuse, before anything is written, settings a home syncing with Airbnb
 * cannot send. The same mapper validates and sends the normalized values.
 */
export async function requireAirbnbAcceptable(db: DbClient, organizationId: string, productId: string, product: { stay: AirbnbHomeSettings | null; details: Product['details'] }, sections: AirbnbSettingSections | null, locale: string): Promise<void> {
  if (!product.stay || !sections) return
  const settings = airbnbListingSettings(product.stay, product.details, sections, locale)
  if (!('refusal' in settings)) return
  const syncing = await activeAirbnbMappings(db, organizationId, productId)
  if (syncing.length) throw new HTTPError({ statusCode: 422, message: settings.refusal, data: { code: 'AIRBNB_UNSUPPORTED_VALUE', field: settings.field } })
}
/** House rules Airbnb takes as guest controls, by product detail. */
const AIRBNB_GUEST_CONTROLS = { pets_allowed: 'allows_pets_as_host', smoking_allowed: 'allows_smoking_as_host', events_allowed: 'allows_events_as_host' } as const
/**
 * Which parts of a connected home a product write changes: hours and house
 * rules, cancellation policies, or the calendar. The separate cancellation
 * flag keeps other edits from restating Airbnb's cancellation settings.
 */
export type AirbnbSettingSections = { booking: boolean; cancellation: boolean; availability: boolean; discounts: boolean; listing: boolean | 'window' | 'availability'
  /** The host changed the non-refundable option: only this write sends Airbnb's `non_refundable_price_factor`. */
  non_refundable?: boolean }

/** Compare complete normalized snapshots to select the sections this write changes. */
export function touchesAirbnbSettings(patch: UpdateProductInput, previous: UpdateProductInput, submittedRules: unknown, resendListing = true, partial?: StayCalendarRules): AirbnbSettingSections | null {
  const changed = (field: 'check_in_time' | 'check_in_end_time' | 'check_out_time' | 'cancellation_policy' | 'long_term_cancellation_policy' | 'non_refundable_option') => patch.stay?.[field] !== undefined && patch.stay[field] !== previous.stay?.[field]
  const { max_days_notice: _window, ...rules } = patch.stay?.calendar_rules ?? {}
  const { max_days_notice: previousWindow, ...previousRules } = previous.stay?.calendar_rules ?? {}
  const booking = (['check_in_time', 'check_in_end_time', 'check_out_time'] as const).some(changed)
    || (Object.keys(AIRBNB_GUEST_CONTROLS) as Array<keyof typeof AIRBNB_GUEST_CONTROLS>).some(key => patch.details?.[key] !== previous.details?.[key])
  const cancellation = (['cancellation_policy', 'long_term_cancellation_policy'] as const).some(changed)
  const non_refundable = changed('non_refundable_option')
  const availability = (patch.stay?.min_nights !== undefined && patch.stay.min_nights !== previous.stay?.min_nights)
    || (patch.stay?.calendar_rules !== undefined && JSON.stringify(stayPushedCalendarRules(patch.stay.calendar_rules)) !== JSON.stringify(stayPushedCalendarRules(previous.stay?.calendar_rules)))
  // A repeat of the same window save also leaves Airbnb’s own prices and other settings intact.
  if (submittedRules !== undefined && !availability) {
    if ((_window !== previousWindow || Object.hasOwn(partial ?? submittedRules ?? {}, 'max_days_notice'))
      && JSON.stringify(rules) === JSON.stringify(previousRules)) {
      return { booking, cancellation, non_refundable, availability, discounts: false, listing: 'window' }
    }
    if (partial && Object.keys(partial).every(key => (STAY_AVAILABILITY_FIELDS as readonly string[]).includes(key))) {
      return { booking, cancellation, non_refundable, availability, discounts: false, listing: 'availability' }
    }
  }
  // Other listing changes send the home’s settings together, including the house rules required for pet fees.
  const listing = patch.stay?.calendar_rules !== undefined && ((resendListing && Object.keys(stayListingRules(patch.stay.calendar_rules)).length > 0)
    || JSON.stringify(stayListingRules(patch.stay.calendar_rules)) !== JSON.stringify(stayListingRules(previous.stay?.calendar_rules)))
  const sections = {
    // Hours and house rules go with the listing's settings: Airbnb takes a pet fee only on a listing that allows pets.
    booking: (listing && resendListing) || booking,
    cancellation,
    non_refundable,
    availability,
    discounts: patch.stay?.calendar_rules !== undefined && JSON.stringify(stayListingRules(patch.stay.calendar_rules).pricing_rules) !== JSON.stringify(stayListingRules(previous.stay?.calendar_rules).pricing_rules),
    listing,
  }
  return sections.booking || sections.cancellation || sections.non_refundable || sections.availability || sections.discounts || sections.listing ? sections : null
}

export const AIRBNB_CLOSED_WINDOW_MESSAGE = 'Choose an availability window before syncing with Airbnb. To close specific dates, block them in the calendar.'

type AirbnbHomeSettings = Pick<StayHome, 'check_in_time' | 'check_in_end_time' | 'check_out_time' | 'cancellation_policy' | 'long_term_cancellation_policy' | 'non_refundable_option' | 'calendar_rules'>

/**
 * A home's Airbnb listing settings, or why one of its values cannot be one.
 * Airbnb takes whole hours: a check-in start from 08:00 to 02:00 the next day
 * ("8"–"26"), an end up to 03:00 ("27") or flexible, and a checkout hour.
 * Only the sections a write changed are sent, and only what the home has: an
 * unset house rule is left as Airbnb has it. Prices and minimum stays reach
 * Airbnb with the nightly calendar.
 */
function airbnbListingSettings(home: AirbnbHomeSettings, details: Product['details'], sections: AirbnbSettingSections, locale: string): { booking: Record<string, unknown> } | { refusal: string; field: string } {
  if (sections.listing && home.calendar_rules?.max_days_notice === 0) {
    return { refusal: AIRBNB_CLOSED_WINDOW_MESSAGE, field: 'calendar_rules.max_days_notice' }
  }
  if (sections.discounts) {
    for (const rule of home.calendar_rules?.pricing_rules ?? []) {
      if (rule.rule_type === 'STAYED_AT_LEAST_X_DAYS') continue
      const { min, max, refusal } = AIRBNB_DISCOUNT_WINDOWS[rule.rule_type]
      if (rule.threshold_one < min || rule.threshold_one > max) return { refusal: platformText(locale, refusal), field: 'calendar_rules.pricing_rules' }
    }
  }
  if (sections.listing === true || sections.booking) {
    // A fee Airbnb refuses is told under its field in the reader's language.
    const fees = home.calendar_rules?.standard_fees
    const pet = fees?.PASS_THROUGH_PET_FEE
    if (pet && details.pets_allowed !== true) return { refusal: platformText(locale, 'cms.airbnb_requires_pets_to_be_allowed_before_you_can_charge_a_pet_fee'), field: 'calendar_rules.standard_fees.PASS_THROUGH_PET_FEE' }
    const short = fees?.PASS_THROUGH_SHORT_TERM_CLEANING_FEE
    const cleaning = fees?.PASS_THROUGH_CLEANING_FEE
    if (short && cleaning !== undefined && short >= cleaning) return { refusal: platformText(locale, 'cms.airbnb_requires_the_short_stay_cleaning_fee_to_be_lower_than_the_cleaning_fee'), field: 'calendar_rules.standard_fees.PASS_THROUGH_SHORT_TERM_CLEANING_FEE' }
  }
  const hours = sections.booking ? airbnbBookingSettings(home, details) : {}
  if ('refusal' in hours) return hours as { refusal: string; field: string }
  const cancellation = sections.cancellation || sections.non_refundable ? airbnbCancellationSettings(home, sections) : {}
  if ('refusal' in cancellation) return cancellation as { refusal: string; field: string }
  return { booking: { ...hours, ...cancellation } }
}

function airbnbBookingSettings(home: AirbnbHomeSettings, details: Product['details']): Record<string, unknown> | { refusal: string; field: string } {
  const hour = (time: string, field: string, label: string): number | { refusal: string; field: string } => {
    const [hh, mm] = time.split(':')
    return mm === '00' ? Number(hh) : { refusal: `Airbnb takes ${label} in whole hours; ${time} cannot be sent to Airbnb`, field }
  }
  const booking: Record<string, unknown> = {}
  if (home.check_in_time !== null) {
    const start = hour(home.check_in_time, 'check_in_time', 'the check-in start')
    if (typeof start !== 'number') return start
    const startHour = start < 8 ? start + 24 : start
    if (startHour > 26) return { refusal: `Airbnb's check-in start is between 08:00 and 02:00; ${home.check_in_time} cannot be sent to Airbnb`, field: 'check_in_time' }
    booking.check_in_time_start = String(startHour)
    if (home.check_in_end_time === null) booking.check_in_time_end = 'FLEXIBLE'
    else {
      const end = hour(home.check_in_end_time, 'check_in_end_time', 'the check-in end')
      if (typeof end !== 'number') return end
      const endHour = startHour >= 24 || end <= start ? end + 24 : end
      if (endHour > 27 || endHour <= startHour) return { refusal: `Airbnb's check-in end is after the start and no later than 03:00; ${home.check_in_end_time} cannot be sent to Airbnb`, field: 'check_in_end_time' }
      booking.check_in_time_end = String(endHour)
    }
  }
  if (home.check_out_time !== null) {
    const checkout = hour(home.check_out_time, 'check_out_time', 'checkout')
    if (typeof checkout !== 'number') return checkout
    booking.check_out_time = checkout
  }
  const controls = Object.fromEntries((Object.entries(AIRBNB_GUEST_CONTROLS) as Array<[keyof typeof AIRBNB_GUEST_CONTROLS, string]>).flatMap(([key, control]) => typeof details[key] === 'boolean' ? [[control, details[key]]] : []))
  if (Object.keys(controls).length) booking.guest_controls = controls
  return booking
}

/** A home's two policies as Airbnb's own options of the same title and wording. Airbnb has no Strict to set. */
function airbnbCancellationSettings(home: AirbnbHomeSettings, sections: Pick<AirbnbSettingSections, 'cancellation' | 'non_refundable'>): Record<string, unknown> | { refusal: string; field: string } {
  const categories: Partial<Record<StayCancellationPolicy, string>> = AIRBNB_CANCELLATION_CATEGORIES
  const category = home.cancellation_policy ? categories[home.cancellation_policy] : undefined
  if (sections.cancellation && home.cancellation_policy && !category) return { refusal: `Airbnb has no ${stayCancellationPolicies()[home.cancellation_policy].label} cancellation policy. Choose Flexible, Moderate, Limited or Firm for a home that syncs with Airbnb.`, field: 'cancellation_policy' }
  const settings = {
    // The two policies travel with any change to this object, so a write of the factor never leaves Airbnb without them.
    ...(category ? { cancellation_policy_category: category } : {}),
    ...(home.long_term_cancellation_policy ? { lts_cancellation_policy_id: AIRBNB_LONG_TERM_CANCELLATION_IDS[home.long_term_cancellation_policy] } : {}),
    // Channex's documented `non_refundable_price_factor` (https://docs.channex.io/api-v.1-documentation/airbnb-api.md,
    // Airbnb.CancellationPolicySettings): the price times the factor is offered as a non-refundable rate; null offers none.
    // Sent only by the write where the host changed the option, so no other push restates it.
    ...(sections.non_refundable ? { non_refundable_price_factor: home.non_refundable_option ? NON_REFUNDABLE_PRICE_FACTOR : null } : {}),
  }
  return Object.keys(settings).length ? { cancellation_policy_settings: settings } : {}
}

/**
 * Push what a write changed of a connected home to its channel: its Airbnb
 * listing settings, then its nights for the calendar ahead (nights without a
 * value of their own use the home's base price and minimum stay). A home that
 * is not connected has nothing to push and returns null.
 */
export async function pushStayHomeChannel(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv, access: StayAccess, product: Pick<Product, 'id' | 'updated_at'>, changes: { nights: boolean; settings: AirbnbSettingSections | null; partial?: StayCalendarRules }, alreadyQueued = false): Promise<ChannelPushCompletion> {
  try {
    const home = await readStayHome(db, access, product.id)
    if (home.channel?.status !== 'connected') return null
    const airbnb = changes.nights || changes.settings?.booking || changes.settings?.cancellation || changes.settings?.non_refundable || changes.settings?.discounts || changes.settings?.listing
      ? await activeAirbnbMappings(db, access.organizationId, product.id) : []
    if (airbnb.length && changes.settings && (changes.settings.booking || changes.settings.cancellation || changes.settings.non_refundable)) {
      const settings = airbnbListingSettings(home, (await getProduct(db, access.organizationId, product.id)).details, changes.settings, 'en')
      const pushed: ChannelPush | null = 'refusal' in settings ? { state: 'needs_review', detail: settings.refusal } : (await Promise.all(airbnb.map(mapping => pushAirbnbBookingSettings(env, mapping, settings.booking)))).find(result => result?.state === 'needs_review') ?? null
      if (pushed) return pushed
    }
    // A changed price or minimum is the listing's price too: Airbnb sells a night the calendar holds no price for at it.
    if (airbnb.length && (changes.nights || changes.settings?.discounts || changes.settings?.listing)) {
      const scope = changes.settings?.listing
      const fields = scope === 'window' ? { max_days_notice: true } : changes.partial
      const rules = !fields ? home.calendar_rules : Object.fromEntries(Object.entries(home.calendar_rules ?? {})
        .filter(([key]) => !(STAY_AVAILABILITY_FIELDS as readonly string[]).includes(key) || Object.hasOwn(fields, key)))
      const pushed = (await Promise.all(airbnb.map(mapping => pushAirbnbListingRules(env, mapping, rules, home, {
        discountsRemoved: changes.settings?.discounts === true, availabilityOnly: scope === 'window' || scope === 'availability',
      })))).find(result => result?.state === 'needs_review') ?? null
      if (pushed) return pushed
    }
    if (!changes.nights) return null
    if (home.calendar_rules?.weekend_adjustment_percent !== undefined) await scheduleBusinessWake(env, access.organizationId, 'channex_ari', Date.now())
    const today = homeToday(home.timezone)
    return await pushNights(db, env, access, product.id, [[today, addLocalDays(today, STAY_CALENDAR_DAYS)]], alreadyQueued ? 'saved' : 'defaults')
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause))
  }
}

/**
 * Make a nights booking's claims match what its write committed: release the
 * nights it no longer holds, then claim the ones it lacks. Every statement is
 * guarded by the version, home and ends the write gives the booking, so a
 * batch whose version-guarded write lost a race changes no claim. A cancelled booking holds none. A long stay is still one statement each.
 */
function reconcileNightsQueries(organizationId: string, stayId: string, written: { version: number; updated_at: string; product_id: string; starts_at: string; ends_at: string; check_in_date: string; check_out_date: string; actual_check_out_date?: string | null; timezone: string }, owner: Stay['owner'] = 'app', overbook = false): BatchQuery[] {
  // A night the guest has slept, inside the stay and before the home's today, keeps the home it was slept in.
  // Every other night is the booking's: claimed at the home it is at now, and released when it leaves the stay.
  const today = localDateAt(new Date(written.updated_at), written.timezone)
  // Two writes from one version both name the next one: the stored time, home and ends say whose write committed.
  const writtenBooking = 'b.organization_id = ? AND b.id = ? AND b.version = ? AND b.updated_at = ? AND b.product_id = ? AND b.starts_at = ? AND b.ends_at = ? AND b.actual_check_out_date IS ?'
  const committed = `EXISTS (SELECT 1 FROM bookings b WHERE ${writtenBooking}`
  const guard = [organizationId, stayId, written.version, written.updated_at, written.product_id, written.starts_at, written.ends_at, written.actual_check_out_date ?? null]
  const claimsNights = `${committed} AND b.status <> 'cancelled')`
  const stayNights = `WITH RECURSIVE night(d) AS (SELECT ? UNION ALL SELECT date(d, '+1 day') FROM night WHERE date(d, '+1 day') < ?)`
  // The nights this write claims at the home: those the booking does not hold yet, and those not yet slept that it holds at another home.
  const claimed = `NOT EXISTS (SELECT 1 FROM stay_nights own WHERE own.booking_id = ? AND own.date = night.d AND (own.product_id = ? OR own.date < ?))`
  // The home a night is claimed at: the booking's own, except a night added before today, which is the stay's first home,
  // where its earliest night was slept (the booking's own when it never moved).
  const nightHome = (booking: string, home: string) => `CASE WHEN night.d < ? THEN COALESCE((SELECT first.product_id FROM stay_nights first
    WHERE first.booking_id = ${booking} ORDER BY first.date LIMIT 1), ${home}) ELSE ${home} END`
  // An app write is refused on another stay's nights unless the host chose to overbook them. This
  // assertion runs in the write's own batch, before its nights are inserted, and is the only guard:
  // reconcileNightsQueries is the one writer of stay_nights.
  return [...(owner === 'app' && !overbook ? [assertBookingBatchWrite({
    query: `NOT (${claimsNights}) OR NOT EXISTS (${stayNights} SELECT 1 FROM night WHERE ${claimed}
      AND EXISTS (SELECT 1 FROM occupied_stay_nights n WHERE n.organization_id = ? AND n.product_id = ${nightHome('?', '?')} AND n.date = night.d AND n.booking_id <> ?))`,
    params: [...guard, written.check_in_date, written.check_out_date, stayId, written.product_id, today, organizationId, today, stayId, written.product_id, written.product_id, stayId],
  })] : []), {
    // A cancelled booking frees every night; a kept one frees nights outside its dates, and moves the ones not yet slept to its home.
    query: `DELETE FROM stay_nights WHERE organization_id = ? AND booking_id = ? AND ${committed}
              AND (b.status = 'cancelled' OR stay_nights.date < ? OR stay_nights.date >= ?
                OR (stay_nights.date >= ? AND stay_nights.product_id <> ?)))`,
    params: [organizationId, stayId, ...guard, written.check_in_date, written.check_out_date, today, written.product_id],
  }, {
    // Rank only the newly acquired dates, after any claims already in this batch's inventory.
    query: `${stayNights}
            INSERT INTO stay_nights (organization_id, product_id, date, booking_id, held_order)
            SELECT b.organization_id, ${nightHome('b.id', 'b.product_id')}, night.d, b.id, MAX(
              CAST(ROUND(unixepoch('now', 'subsec') * 1000) AS INTEGER),
              COALESCE((SELECT MAX(held.held_order) + 1 FROM occupied_stay_nights held
                WHERE held.organization_id = b.organization_id AND held.date = night.d AND held.product_id IN (${nightHome('b.id', 'b.product_id')}, b.booked_product_id)), 0))
            FROM night JOIN bookings b ON ${writtenBooking}
            WHERE b.status <> 'cancelled'
              AND NOT EXISTS (SELECT 1 FROM stay_nights own WHERE own.booking_id = b.id AND own.date = night.d)`,
    params: [written.check_in_date, written.check_out_date, today, today, ...guard],
  }]
}

/** A host's choice to add a stay on nights another stay holds: owners and admins only, and only when asked for. */
function overbookChosen(access: StayAccess, input: Record<string, unknown>): boolean {
  if (input.overbooking === undefined || input.overbooking === false) return false
  if (input.overbooking !== true) fail(422, 'INVALID_STAY_FIELD', 'overbooking must be true or false', 'overbooking')
  if (!access.manage || access.operationalOnly) fail(403, 'OVERBOOK_NOT_ALLOWED', 'Only an owner or admin can add a stay on nights another stay holds.', 'overbooking')
  return true
}

/** Refuse a stay on nights other stays hold, naming each of them and its dates. */
async function refuseOverlap(db: DbClient, access: StayAccess, productId: string, checkIn: string, checkOut: string, stayId: string | null): Promise<never> {
  const { organizationId } = access
  const refuse = () => fail(409, 'STAY_OVERLAP', 'Another stay already holds one of these nights', 'check_in_date')
  // Who is staying is the owner's and admins' to read, and only they may overbook.
  if (!access.manage || access.operationalOnly) return refuse()
  const rows = await queryAll<{ booking_id: string; guest_name: string | null; starts_at: string; ends_at: string; timezone: string; actual_check_out_date: string | null; channel: StayChannel }>(db,
    `SELECT b.id AS booking_id, json_extract(r.payload_json, '$.guest.name') AS guest_name, b.starts_at, b.ends_at, b.timezone, b.actual_check_out_date, b.channel
       FROM bookings b JOIN conversations r ON r.organization_id = b.organization_id AND r.booking_id = b.id AND r.kind = 'booking'
      WHERE b.organization_id = ? AND b.id IN (SELECT n.booking_id FROM occupied_stay_nights n
        WHERE n.organization_id = ? AND n.product_id = ? AND n.date >= ? AND n.date < ? AND n.booking_id IS NOT ?)
      ORDER BY b.starts_at, b.id`, [organizationId, organizationId, productId, checkIn, checkOut, stayId])
  const conflicts = rows.map((row) => {
    const stay = { booking_id: row.booking_id, guest_name: row.guest_name, channel: row.channel,
      check_in_date: bookingDay(row.starts_at, row.timezone), check_out_date: row.actual_check_out_date ?? bookingDay(row.ends_at, row.timezone) }
    // `label` is the whole line for an assistant, its days as the API writes them; a screen writes `name` and the two days its reader's way.
    const name = stay.guest_name ?? STAY_CHANNEL_LABELS[stay.channel]
    return { ...stay, name, label: `${name} · ${stay.check_in_date} → ${stay.check_out_date}` }
  })
  // The stay that held them left between the refusal and this read: there is no one to name.
  if (!conflicts.length) return refuse()
  // The message names them too, for an assistant that reads only the error's text.
  return fail(409, 'STAY_OVERLAP', `Another stay already holds one of these nights: ${conflicts.map(stay => stay.label).join('; ')}`, 'check_in_date', {
    conflicts, hint: 'An owner or admin can send the same request with overbooking: true to save it overbooked.',
  })
}

interface StayFields {
  check_in_date: string
  check_out_date: string
  /** The time the guest said they arrive, local HH:MM; null for the home's check-in time. */
  arrival_time: string | null
  adults: number
  children: number
  infants: number
  guest_name: string
  guest_email: string | null
  guest_phone: string | null
  total_minor: number
  monthly_rate_minor: number | null
  private_notes: string | null
}

function stayFields(input: Record<string, unknown>, home: Pick<StayHome, 'max_guests'>, keptParty: number | null = null, rent?: { day: number; schedule: RentSchedule }, rentEarlierRates?: RentEarlierRates): StayFields {
  const checkIn = date(input.check_in_date, 'check_in_date')
  const checkOut = date(input.check_out_date, 'check_out_date')
  const nights = days(checkIn, checkOut)
  if (nights < 1) fail(422, 'INVALID_DATE', 'check_out_date must be after check_in_date', 'check_out_date')
  if (nights > MAX_STAY_NIGHTS) fail(422, 'INVALID_DATE', `A stay is at most ${MAX_STAY_NIGHTS} nights`, 'check_out_date')
  const arrival = optionalText(input.arrival_time, 'arrival_time', 5)
  if (arrival !== null && !TIME.test(arrival)) fail(422, 'INVALID_STAY_FIELD', 'arrival_time must be a 24-hour HH:MM time', 'arrival_time')
  const adults = count(input.adults, 'adults', 1)
  const children = count(input.children ?? 0, 'children', 0)
  const infants = count(input.infants ?? 0, 'infants', 0)
  // A party the host already placed here, such as by moving it into a smaller home, is theirs to keep; a new party must fit.
  if (adults + children > home.max_guests && adults + children !== keptParty) fail(422, 'INVALID_STAY_FIELD', `This home sleeps at most ${home.max_guests} guests`, 'adults')
  const guestName = optionalText(input.guest_name, 'guest_name', 200)
  if (!guestName) fail(422, 'INVALID_STAY_FIELD', 'guest_name is required', 'guest_name')
  const email = optionalText(input.guest_email, 'guest_email', 254)
  const enteredPhone = optionalText(input.guest_phone, 'guest_phone', 40)
  const phone = enteredPhone === null ? null : toE164(enteredPhone)
  if (enteredPhone !== null && !phone) fail(422, 'INVALID_STAY_FIELD', 'Enter a valid phone number with its country code, such as +66812345678', 'guest_phone')
  // A stay of 28 nights or more may be let at a monthly rate, which sets its total.
  const rate = input.monthly_rate_minor === undefined || input.monthly_rate_minor === null ? null : amount(input.monthly_rate_minor, 'monthly_rate_minor')
  if (rate !== null && rate <= 0) fail(422, 'INVALID_STAY_FIELD', 'monthly_rate_minor must be more than zero', 'monthly_rate_minor')
  if (rate !== null && nights < LONG_TERM_STAY_NIGHTS) fail(422, 'INVALID_STAY_FIELD', `A monthly rate is for stays of ${LONG_TERM_STAY_NIGHTS} nights or more; enter this stay's total_minor instead`, 'monthly_rate_minor')
  const rated = rate === null ? null : { check_in_date: checkIn, check_out_date: checkOut, monthly_rate_minor: rate, rent_earlier_rates: rentEarlierRates }
  const periods = rent && rated
    ? contractualRentPeriods(rated, rent.day, rent.schedule, rentProjectionEnd(rent.schedule.first_due_on)) : null
  if (rent && !periods) fail(422, 'INVALID_STAY_FIELD', 'Enter the first and last contractual rent dates and valid installment amounts within the lease.', 'rent_first_due_on')
  const total = periods && rent?.schedule.last_due_on !== null ? periods.reduce((sum, period) => sum + period.amount_minor, 0)
    : rated ? monthlyRateTotal(rated) : amount(input.total_minor, 'total_minor')
  if (rate !== null && input.total_minor !== undefined && input.total_minor !== null && input.total_minor !== total) {
    fail(422, 'INVALID_STAY_FIELD', `A stay at a monthly rate costs what its months add up to (${total}); send monthly_rate_minor or total_minor, not both`, 'total_minor')
  }
  // A rate whose part month rounds to nothing leaves a month that cannot be owed or recorded as paid.
  if (!periods && rated && monthlyRatePeriods(rated).some(month => month.amount_minor === 0)) {
    fail(422, 'INVALID_STAY_FIELD', 'Each month of the stay must come to an amount; enter a higher monthly_rate_minor', 'monthly_rate_minor')
  }
  return {
    check_in_date: checkIn, check_out_date: checkOut, arrival_time: arrival, adults, children, infants, guest_name: guestName,
    guest_email: email, guest_phone: phone, total_minor: total, monthly_rate_minor: rate,
    private_notes: optionalText(input.private_notes, 'private_notes', 2000),
  }
}

/** The field a new stay would be refused for, read before anything is written; null when createStay takes them all. */
export function refusedStayField(env: { EMAIL_DELIVERY_MODE?: string }, input: Record<string, unknown>, home: Pick<StayHome, 'max_guests'>): string | null {
  try {
    assertGuestEmail(env, stayFields(input, home).guest_email)
    return null
  } catch (error) {
    const field = HTTPError.isError(error) ? (error.data as { field?: unknown } | undefined)?.field : undefined
    if (typeof field !== 'string') throw error
    return field
  }
}

/** What a stay's fields store on its booking: its ends in the home's clock and its one count. */
function stayWindow(fields: Pick<StayFields, 'check_in_date' | 'check_out_date' | 'arrival_time'>, home: Pick<StayHome, 'check_in_time' | 'check_out_time' | 'timezone'>) {
  return {
    starts_at: nightsBoundary(fields.check_in_date, fields.arrival_time ?? home.check_in_time, home.timezone),
    ends_at: nightsBoundary(fields.check_out_date, home.check_out_time, home.timezone),
    timezone: home.timezone,
  }
}

/** The local HH:MM a stored stay start falls at, when it is not the home's check-in time: the arrival its host recorded. */
function recordedArrival(stay: Pick<Stay, 'starts_at' | 'timezone'>, home: Pick<StayHome, 'check_in_time'>): string | null {
  if (isBookingDay(stay.starts_at)) return null
  const time = dateTimeFormat('en-GB', { timeZone: stay.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(stay.starts_at))
  return time === home.check_in_time ? null : time
}

/** The terms a nights booking is made under: the home's guest terms, its payment, and the home's cancellation policy for its length; a stay imported from another channel has that channel's, which Blawby does not hold. */
async function stayPolicy(db: DbClient, organizationId: string, productId: string, payment: { price: Pick<Price, 'unit_amount' | 'currency' | 'tax_behavior'> } | null, cancellation: StayBookedPolicy | null): Promise<string> {
  const config = await requireBookingConfig(db, organizationId, productId)
  return JSON.stringify({ ...bookingPolicy(config, payment?.price ?? null), cancellation } satisfies BookingPolicy)
}

/**
 * Add a stay the host took themselves (phone, walk-in, repeat guest). On nights
 * another stay holds it is refused with STAY_OVERLAP naming those stays, unless
 * an owner or admin sends overbooking: then it is saved overbooked (overbookedStaySql).
 * Closed nights, minimum nights and per-night stay rules are what the host
 * offers guests and channels; a stay the host enters is the host's own
 * decision, so those rules do not refuse it. Only another stay does.
 */
function rentDueDay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 31) {
    fail(422, 'INVALID_STAY_FIELD', 'Enter the day of the month specified in the lease, from 1 to 31.', 'rent_due_day')
  }
  return value
}

function readFullRentSchedule(input: Record<string, unknown>): RentSchedule {
  const parsed = rentScheduleSchema.safeParse({
    first_due_on: input.rent_first_due_on,
    last_due_on: input.rent_ongoing === true ? null : input.rent_last_due_on,
    second_due_day: input.rent_second_due_day,
    second_amount_minor: input.rent_second_amount_minor,
  })
  if (!parsed.success) fail(422, 'INVALID_STAY_FIELD', 'Enter the first and last full rent dates. A split payment needs a second due day and amount.', 'rent_first_due_on')
  return parsed.data
}

export interface HostawayStaySource {
  source: 'hostaway'
  source_id: string
  channel: StayChannel
  channel_booking_id: string | null
  rent_due_day?: number
}

async function publishBookingNights(env: StayMutationEnv, organizationId: string, stay: StayDetail, taskIds: string[], quiet = false, actorUserId: string | null = null): Promise<StayDetail> {
  await publishStayChange(env, organizationId, stay, [[stay.check_in_date, stay.check_out_date]], true, taskIds, quiet, undefined, undefined, actorUserId)
  return stay
}

export type StayCreationHome = TurnoverHomeClock & Pick<StayHome, 'max_guests' | 'cancellation_policy' | 'long_term_cancellation_policy'>
  & { night_cancellation_policy: StayNightCancellationPolicy | null }
  & Omit<Parameters<typeof bookingPolicy>[0], 'accessibility_contact_required' | 'online_payment_required'>
  & {
    organization_id: string
    variant_ids: string
    currency: string
    questions: string
    accessibility_contact_required: number
    online_payment_required: number
    replay: number
  }

export function stayCreationHomeQuery(organization: BatchQuery, product: BatchQuery, checkIn: unknown, key: string): BatchQuery {
  const clock = turnoverHomeClockProjection(new Date().toISOString())
  return { query: `
    SELECT ${clock.query}, c.organization_id, o.default_currency AS currency, b.default_capacity AS max_guests,
           b.cancellation_policy, b.long_term_cancellation_policy, b.questions, b.advance_notice_minutes,
           (SELECT n.cancellation_policy FROM product_nights n WHERE n.organization_id = c.organization_id AND n.product_id = c.product_id AND n.date = ?) AS night_cancellation_policy,
           b.party_size_min, b.party_size_max, b.minimum_guest_age, b.accessibility_contact_required,
           b.online_payment_required, b.payment_basis, b.payment_min_party_size,
           (SELECT json_group_array(v.id) FROM product_variants v WHERE v.organization_id = c.organization_id AND v.product_id = c.product_id) AS variant_ids,
           EXISTS (SELECT 1 FROM bookings s WHERE s.organization_id = c.organization_id AND s.idempotency_key = ?) AS replay
      FROM ${TURNOVER_HOME_FROM}
      JOIN organization o ON o.id = c.organization_id
     WHERE c.organization_id = ${organization.query} AND c.product_id = ${product.query} AND b.unit = 'nights'
  `,
    params: [...clock.params!, typeof checkIn === 'string' ? checkIn : null, key.trim(), ...organization.params ?? [], ...product.params ?? []] }
}

export async function createStay(db: DbClient, env: StayMutationEnv & CloudflareEnv, inputAccess: StayAccess, input: Record<string, unknown> & { product_id: string; idempotency_key: string }, options?: { imported: HostawayStaySource } | { home: StayCreationHome | undefined }): Promise<StayDetail> {
  const access = await stayOperationAccess(db, inputAccess, { listingId: input.product_id })
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : ''
  if (!key || key.length > 200) fail(422, 'INVALID_STAY_FIELD', 'idempotency_key must be 1 to 200 characters', 'idempotency_key')
  const imported = options && 'imported' in options ? options.imported : undefined
  if (imported && (imported.source !== 'hostaway' || !imported.source_id || key !== `hostaway:${imported.source_id}`)) fail(422, 'INVALID_STAY_FIELD', 'An imported stay needs its source reservation and matching idempotency key', 'imported')
  const channel = imported?.channel ?? 'direct'
  const channelBookingId = imported?.channel_booking_id ?? null
  if (!STAY_CHANNELS.includes(channel) || (channel !== 'direct' && !channelBookingId)) fail(422, 'INVALID_STAY_FIELD', 'An imported channel booking needs its actual channel confirmation reference', 'channel_booking_id')
  const publish = (stay: StayDetail, taskIds: string[] = []) => publishBookingNights(env, access.organizationId, stay, taskIds, imported !== undefined)
  const homeQuery = stayCreationHomeQuery({ query: '?', params: [access.organizationId] }, { query: '?', params: [input.product_id] }, input.check_in_date, key)
  const home = options && 'home' in options ? options.home : await queryFirst<StayCreationHome>(db, homeQuery.query, homeQuery.params)
  if (!home || home.organization_id !== access.organizationId || home.product_id !== input.product_id) {
    fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
  }
  const variants = JSON.parse(home.variant_ids) as string[]
  if (variants.length !== 1) fail(409, 'HOME_PRICE_INVALID', `Home ${home.product_id} has ${variants.length} variants; a home has exactly one`, 'variants')
  if (!isCurrencyCode(home.currency)) throw new Error(`The organization of home ${home.product_id} has an unsupported default currency`)
  const fields = stayFields(input, home)
  const window = stayWindow(fields, home)
  const overbook = overbookChosen(access, input)
  // A payment the guest already made is written with the stay, so a stay never exists without it.
  const payment = input.payment === undefined || input.payment === null ? null : stayPaymentFields(input.payment, 'payment.', false)
  // A long stay the host enters is owed by the month; a receipt taken with it names one of its months.
  if (payment?.period_start && !enteredStayInstallments({ owner: 'app', channel, check_in_date: fields.check_in_date, check_out_date: fields.check_out_date, total_minor: fields.total_minor, monthly_rate_minor: fields.monthly_rate_minor }, false)?.some(period => period.period_start === payment.period_start)) {
    fail(422, 'INVALID_STAY_FIELD', 'payment.period_start is not a month of this stay', 'payment.period_start')
  }
  // The guest's answers to the home's questions, as the host took them; a retry with other answers is another stay.
  const answered = JSON.stringify(formAnswersFingerprint(input.answers))
  const replay = async () => {
    const existing = await queryFirst<Record<string, unknown>>(db, `SELECT ${STAY_COLUMNS} FROM ${STAY_FROM} WHERE s.organization_id = ? AND s.idempotency_key = ?`, [access.organizationId, key])
    if (!existing) return null
    const stored = mapStay(existing)
    const asked = { ...fields, ...window }
    const kept = { check_in_date: stored.check_in_date, check_out_date: stored.check_out_date, starts_at: stored.starts_at, ends_at: stored.ends_at, adults: stored.adults, children: stored.children, infants: stored.infants,
      guest_name: stored.guest_name, guest_email: stored.guest_email, guest_phone: stored.guest_phone, total_minor: stored.total_minor, monthly_rate_minor: stored.monthly_rate_minor, private_notes: stored.private_notes }
    if (stored.product_id !== home.product_id || stored.channel !== channel || stored.channel_booking_id !== channelBookingId || Object.entries(kept).some(([field, value]) => asked[field as keyof typeof asked] !== value)
      || JSON.stringify(formAnswersFingerprint(stored.answers)) !== answered) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to a stay with different saved details. Reload the stay before another change; a create retry does not edit an existing stay.', 'idempotency_key')
    }
    const initialPayment = await queryFirst<StayPaymentFields>(db,
      'SELECT amount_minor, method, paid_on, reference, note, period_start FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND idempotency_key = ?', [access.organizationId, stored.id, `${key}:payment`]) ?? null
    if ((payment === null) !== (initialPayment === null) || (payment && initialPayment && Object.entries(payment).some(([field, value]) => initialPayment[field as keyof StayPaymentFields] !== value))) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to a stay with a different saved initial payment', 'idempotency_key')
    }
    return getStay(db, access, stored.id)
  }
  if (home.replay) {
    const earlier = await replay()
    if (earlier) return publish(earlier)
  }
  // After the replay: a stay already saved under this key is returned, not re-judged.
  assertGuestEmail(env, fields.guest_email)
  if (!imported) assertStayCheckoutHorizon(fields.check_out_date, homeToday(home.timezone))
  // A stay the host takes asks the home's questions as its direct booking does; the host's words are in the site's own language.
  const questions = parseStoredFormQuestions(home.questions)
  const answers = imported ? [] : validateFormAnswers({ questions, questions_revision: formQuestionsRevision(questions) }, {
    answers: input.answers, questionsRevision: input.questions_revision, revisionRequired: false })
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const cancellation = imported ? null : bookedPolicyFor(days(fields.check_in_date, fields.check_out_date), home, home.night_cancellation_policy)
  const policy = { ...bookingPolicy({ ...home, accessibility_contact_required: home.accessibility_contact_required === 1,
    online_payment_required: home.online_payment_required === 1 }, null), cancellation } satisfies BookingPolicy
  const conversationId = crypto.randomUUID()
  const partySize = fields.adults + fields.children
  const turnovers = await turnoverTaskQueries(db, { organizationId: access.organizationId, now, before: null,
    after: { id, product_id: home.product_id, status: 'confirmed', check_in_date: fields.check_in_date, check_out_date: fields.check_out_date } }, [home])
  // What the new stay still owes, with the receipt taken alongside it: each unpaid month of a lease, or the rest of its total.
  const ledger = { owner: 'app' as const, channel, check_in_date: fields.check_in_date, check_out_date: fields.check_out_date, total_minor: fields.total_minor, monthly_rate_minor: fields.monthly_rate_minor, timezone: home.timezone }
  const owed = stayPaymentTaskQueries({ organizationId: access.organizationId, now, stay: { ...ledger, id, product_id: home.product_id, status: 'confirmed' },
    money: stayMoney(ledger, { offline_payments_json: JSON.stringify(payment ? [{ amount_minor: payment.amount_minor, period_start: payment.period_start }] : []), online_payments_json: '[]', installments_json: null, rent_due_day: imported?.rent_due_day }) })
  let writes: Awaited<ReturnType<typeof executeBatch>>
  try {
    writes = await executeTurnoverBatch(db, [
      {
        query: `INSERT INTO bookings (id, organization_id, user_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants,
                  status, answers, private_notes, policy_json, total_minor, monthly_rate_minor, currency, idempotency_key, version, channel, owner, channel_booking_id, received_at, created_at, updated_at, rent_settings_json, deposit_minor)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, 1, ?, 'app', ?, ?, ?, ?, ?, (SELECT deposit_minor FROM product_booking_configs WHERE organization_id = ? AND product_id = ?))`,
        // A direct stay asks for the home's deposit; a channel's guest pays any deposit through the channel.
        params: [id, access.organizationId, null, home.product_id, variants[0]!, home.location_id, window.starts_at, window.ends_at, home.timezone, partySize, fields.adults, fields.children, fields.infants,
          JSON.stringify(answers), fields.private_notes, JSON.stringify(policy), fields.total_minor, fields.monthly_rate_minor, home.currency, key, channel, channelBookingId, imported ? null : now, now, now, imported?.rent_due_day === undefined ? null : JSON.stringify({ rent_due_day: imported.rent_due_day }),
          channel === 'direct' ? access.organizationId : null, home.product_id],
      },
      ...reconcileNightsQueries(access.organizationId, id, { updated_at: now, version: 1, product_id: home.product_id, ...window, check_in_date: fields.check_in_date, check_out_date: fields.check_out_date }, 'app', overbook),
      ...bookingConversationQueries({ organizationId: access.organizationId, bookingId: id, requestId: conversationId, locationId: home.location_id, userId: null, now,
        guest: { name: fields.guest_name, email: fields.guest_email, phone: fields.guest_phone } }),
      organizationEventQuery({ organizationId: access.organizationId, locationId: home.location_id, actorId: access.actorId, eventType: 'stay.created', entityType: 'stay', entityId: id,
        context: access.audit, afterState: { ...fields, channel, channel_booking_id: channelBookingId }, ...(imported || overbook ? { metadata: { ...(imported ? { imported } : {}), ...(overbook ? { overbooking: overbook } : {}) } } : {}) }),
      ...(payment ? stayPaymentInsert(access, { id, currency: home.currency, location_id: home.location_id }, payment, `${key}:payment`, now) : []),
      ...turnovers.queries,
      ...owed,
      depositTaskQuery(access.organizationId, { sql: '?', params: [id] }, now),
      stayDetailQuery(access, id),
    ], { operation: 'Create stay' })
  } catch (error) {
    if (bookingBatchWriteRefused(error)) await refuseOverlap(db, access, home.product_id, fields.check_in_date, fields.check_out_date, null)
    if (/UNIQUE constraint failed: bookings\.organization_id, bookings\.idempotency_key/.test(error instanceof Error ? error.message : String(error))) {
      const concurrent = await replay()
      if (concurrent) return publish(concurrent)
    }
    throw error
  }
  return publish(stayDetailFrom(access, writes.at(-1)?.results[0]), changedTaskIds(writes))
}

export function assertStayRequestEditable(stay: Pick<Stay, 'status' | 'respond_by'>): void {
  if (stay.status === 'pending' && stay.respond_by) fail(409, 'STAY_REQUEST_PENDING', 'A stay request can be edited once the guest has paid.', 'booking_id')
}

function stayTurnoverHomesQuery(organization: BatchQuery, stayId: string, checkout?: string): BatchQuery {
  const clock = turnoverHomeClockProjection(new Date().toISOString(), checkout, { query: 's.id', params: [] })
  return {
    query: `SELECT ${clock.query}, b.default_capacity AS max_guests FROM ${TURNOVER_HOME_FROM}
      JOIN bookings s ON s.organization_id = c.organization_id AND s.id = ? AND s.product_session_id IS NULL
      WHERE s.organization_id = ${organization.query} AND c.product_id IN (
        SELECT s.product_id UNION SELECT product_id FROM stay_nights WHERE booking_id = s.id AND organization_id = s.organization_id
      )`,
    params: [...clock.params!, stayId, ...organization.params ?? []],
  }
}

/** The guarded update leads its batch and returns its row. D1 counts webhook trigger writes in meta.changes. */
function versionChanged(results: readonly D1Result[]): boolean {
  return results[0]?.results.length === 1
}

/** Read the stay, its home and the nights a later check-out may add in the same batch. */
export function stayEditQueries(organization: BatchQuery, stayId: string, input: Record<string, unknown>, scope?: ReturnType<typeof visibleHomes>, nights = stayEditNightsRange(input)): BatchQuery[] {
  return [
    stayDetailSelection(organization, stayId, 'edit', scope),
    stayTurnoverHomesQuery(organization, stayId, nights?.to),
    ...nights ? stayExtensionNightsQueries(organization, stayId, nights.from, nights.to) : [],
  ]
}

/**
 * The nights an edit reads in its first batch, before the stay is known, so an extension is priced without another round trip: the new
 * stay's, from the check-in sent (an extension keeps it) or as far back as a stay reaches, to the check-out sent. None without a check-out.
 */
function stayEditNightsRange(input: Record<string, unknown>): { from: string; to: string } | null {
  const to = input.check_out_date
  if (!isStayDate(to)) return null
  return { from: isStayDate(input.check_in_date) && input.check_in_date < to ? input.check_in_date : addLocalDays(to, -MAX_STAY_NIGHTS), to }
}

export async function updateStay(db: DbClient, env: StayMutationEnv, inputAccess: StayAccess, stayId: string, input: Record<string, unknown> & { version: unknown }, locale: string, prepared?: { current: unknown; homes: unknown[]; nights: D1Result[] }): Promise<StayDetail & { extension?: StayExtension }> {
  const access = await stayOperationAccess(db, inputAccess, { bookingId: stayId })
  const organization = { query: '?', params: [access.organizationId] }
  const nightsRange = stayEditNightsRange(input)
  const [currentResult, homeResult, ...nightResults] = prepared ? [] : await executeBatch(db,
    stayEditQueries(organization, stayId, input, visibleHomes(access), nightsRange), { operation: 'Read stay for edit' })
  const currentRow = (prepared ? prepared.current : currentResult?.results[0]) as (Record<string, unknown> & StayMoneyRow
    & { rent_settings_json: string | null; open_rent_invoice: number; open_invoice: number }) | undefined
  const current = stayDetailFrom(access, currentRow)
  if (current.id !== stayId || (access.listingId && current.product_id !== access.listingId)) fail(404, 'STAY_NOT_FOUND', 'That stay is not in this organization')
  if (isChannelManagedStay(current)) channelOwned(current, 'belongs to')
  if (current.status === 'cancelled') fail(409, 'STAY_NOT_EDITABLE', 'This stay is cancelled')
  assertStayRequestEditable(current)
  if (input.version !== current.version) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  const homes = (prepared?.homes ?? homeResult?.results ?? []) as Array<TurnoverHomeClock & Pick<StayHome, 'max_guests'>>
  const home = homes.find(home => home.product_id === current.product_id)
  if (!home) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
  const before: StayFields = { check_in_date: current.check_in_date, check_out_date: current.check_out_date, arrival_time: recordedArrival(current, home), adults: current.adults, children: current.children, infants: current.infants,
    guest_name: current.guest_name ?? '', guest_email: current.guest_email, guest_phone: current.guest_phone, total_minor: current.total_minor, monthly_rate_minor: current.monthly_rate_minor, private_notes: current.private_notes }
  // A stay at a monthly rate keeps it through a change of dates, and its total follows; a total sent with no rate replaces the rate.
  // A total alone prices the stay by its total again; a stay at a rate, kept or newly given, has its total computed unless the caller sends both.
  const rated = input.monthly_rate_minor === undefined ? before.monthly_rate_minor !== null && input.total_minor === undefined : input.monthly_rate_minor !== null
  const settings = rentSettings(currentRow!.rent_settings_json)
  if (settings.rent_schedule?.stopped_on && input.rent_full_installments === false) {
    fail(409, 'INVALID_STAY_FIELD', 'Ended rent keeps its original schedule and recorded payments.', 'rent_full_installments')
  }
  const leaseTerms = input.rent_due_day !== undefined
  const dueDay = leaseTerms ? rentDueDay(input.rent_due_day) : settings.rent_due_day
  const enteredSchedule = input.rent_full_installments === undefined ? settings.rent_schedule
    : input.rent_full_installments === false ? undefined : readFullRentSchedule(input)
  const rentSchedule = enteredSchedule && settings.rent_schedule?.stopped_on
    ? { ...enteredSchedule, stopped_on: settings.rent_schedule.stopped_on } : enteredSchedule
  if (rentSchedule && dueDay === undefined) fail(422, 'INVALID_STAY_FIELD', 'Enter the monthly rent due day.', 'rent_due_day')
  if (rentSchedule && currentRow!.installments_json !== null) fail(409, 'INVALID_STAY_FIELD', 'This stay already has a payment plan from checkout.', 'rent_first_due_on')
  const contract = rentSchedule && dueDay !== undefined ? { day: dueDay, schedule: rentSchedule } : undefined
  const now = new Date().toISOString()
  const today = localDateAt(new Date(now), home.timezone)
  const notified = input.tenant_notified === true
  // A rent the tenant was told of starts with a later month. The months before it keep their rate, and every month follows the stay's dates.
  const effective = notified && current.installments ? rentRateChangeDate(current.installments, today, current.ongoing_rent ? dueDay : undefined) : undefined
  const earlierRates = !rated ? undefined
    : effective && before.monthly_rate_minor ? earlierRatesBefore({ monthly_rate_minor: before.monthly_rate_minor, rent_earlier_rates: settings.rent_earlier_rates }, effective) : settings.rent_earlier_rates
  const fields = stayFields({ ...before, ...input, ...(input.monthly_rate_minor === undefined && input.total_minor !== undefined ? { monthly_rate_minor: null } : {}),
    ...(rated && input.total_minor === undefined ? { total_minor: undefined } : {}) }, home, before.adults + before.children, contract, earlierRates)
  const overbook = overbookChosen(access, input)
  if (before.guest_email !== null && fields.guest_email === null) fail(422, 'GUEST_EMAIL_REQUIRED', 'Enter the guest’s email address.', 'guest_email')
  if (fields.guest_email !== before.guest_email) assertGuestEmail(env, fields.guest_email)
  if (fields.check_in_date !== before.check_in_date || fields.check_out_date !== before.check_out_date) {
    assertStayCheckoutHorizon(fields.check_out_date, homeToday(home.timezone))
  }
  // A guest moved here stays from the move: the stay cannot end before they arrived at the home it is at.
  if (fields.check_out_date < before.check_out_date) {
    const movedIn = await queryFirst<{ moved_in: string | null }>(db, `SELECT date(MAX(date), '+1 day') AS moved_in FROM stay_nights
      WHERE organization_id = ? AND booking_id = ? AND product_id <> ?`, [access.organizationId, stayId, current.product_id])
    if (movedIn?.moved_in && fields.check_out_date <= movedIn.moved_in) {
      fail(409, 'STAY_ENDS_BEFORE_MOVE', platformText(locale, 'cms.the_guest_moved_to_this_home_on_value_1_choose_a_checkout_after_that_or_move_them_back_first',
        { value_1: formatCalendarDate(movedIn.moved_in, locale, { month: 'short', day: 'numeric' }) }), 'check_out_date')
    }
  }
  if (leaseTerms && fields.monthly_rate_minor === null) fail(422, 'INVALID_STAY_FIELD', 'Confirm the monthly rent from the lease.', 'monthly_rate_minor')
  const dueChanged = dueDay !== settings.rent_due_day
  const scheduleChanged = JSON.stringify(rentSchedule) !== JSON.stringify(settings.rent_schedule)
  if (!dueChanged && !scheduleChanged && !Object.entries(fields).some(([field, value]) => value !== before[field as keyof StayFields])) {
    fail(422, 'INVALID_STAY_FIELD', 'Provide at least one changed stay field', 'stay')
  }
  // A later check-out adds nights, whose worth the caller is asked about, unless this same change already set the price: a new total, a new
  // rate or another way of pricing is the host's answer. A stay priced by its total has them priced from the nights its first read took.
  const priceKept = before.monthly_rate_minor === null ? fields.monthly_rate_minor === null && fields.total_minor === before.total_minor : fields.monthly_rate_minor === before.monthly_rate_minor
  const extending = !contract && priceKept && fields.check_in_date === before.check_in_date && fields.check_out_date > before.check_out_date
  const nightRows = prepared ? prepared.nights : nightResults
  if (extending && fields.monthly_rate_minor === null && (!nightsRange || !nightRows.length)) throw new Error('A stay extended at its total was edited without reading its nights')
  const read = extending && fields.monthly_rate_minor === null ? stayExtensionNightsFrom(nightRows, nightsRange!.from, nightsRange!.to) : null
  const extension = extending ? stayExtension({ ...before, created_at: current.created_at, timezone: current.timezone }, { ...fields, rent_earlier_rates: earlierRates },
    read && { home: read.home, nights: read.nights.filter(night => night.date >= before.check_out_date) }) : null
  const window = stayWindow(fields, home)
  const next = current.version + 1
  const nightsChanged = before.check_in_date !== fields.check_in_date || before.check_out_date !== fields.check_out_date
  const edited = { ...current, check_in_date: fields.check_in_date, check_out_date: fields.check_out_date, total_minor: fields.total_minor, monthly_rate_minor: fields.monthly_rate_minor }
  if (notified && (!before.monthly_rate_minor || !fields.monthly_rate_minor || before.monthly_rate_minor === fields.monthly_rate_minor
    || !current.installments || current.status !== 'confirmed' || settings.rent_schedule?.stopped_on || paidAtCheckout(current.online_payments)
    || nightsChanged || dueChanged || scheduleChanged)) {
    fail(422, 'INVALID_STAY_FIELD', 'Enter a new monthly rent for the current lease.', 'monthly_rate_minor')
  }
  if (notified && !effective) fail(409, 'INVALID_STAY_FIELD', 'There is no future rent left to change on this lease.', 'monthly_rate_minor')
  // The months whose open rent requests this edit closes; null is every one.
  const repriced = effective ? current.installments!.flatMap(period => period.period_start.slice(0, 7) < effective.slice(0, 7) ? [] : [period.period_start]) : null
  const moneyRow = { ...currentRow!, rent_due_day: dueDay, rent_schedule_json: rentSchedule ? JSON.stringify(rentSchedule) : null, rent_earlier_rates_json: earlierRates ? JSON.stringify(earlierRates) : null }
  const editedMoney = stayMoney(edited, moneyRow, new Date(now))
  const availablePeriods = contract ? editedMoney.installments
    : enteredStayInstallments(edited, paidAtCheckout(current.online_payments))
  if ((nightsChanged || scheduleChanged) && current.installments && current.online_payments.some(payment =>
    payment.period_start && payment.captured_minor > payment.refunded_minor && !availablePeriods?.some(period => period.period_start === payment.period_start))) {
    fail(409, 'PAYMENT_CHANGED', 'These dates would remove a rent period with a Stripe payment.', 'check_in_date')
  }
  // Another name is another tenant. A new email is the same one: what they were already sent stays payable.
  const tenantChanged = before.guest_name !== fields.guest_name
  const rentChanged = dueChanged || scheduleChanged || nightsChanged || before.total_minor !== fields.total_minor || before.monthly_rate_minor !== fields.monthly_rate_minor || tenantChanged
  // What the guest could still pay under the old terms closes at Stripe once the edit is saved.
  let replaced: OpenRent[] = []
  let expireInvitation: (() => Promise<void>) | undefined
  if (rentChanged) {
    if (settings.autopay?.activated_at || settings.autopay?.stopping_at) {
      fail(409, 'RENT_AUTOPAY_ACTIVE', 'Stop automatic rent payments before changing the dates, rent, or tenant.', 'booking_id')
    }
    if (tenantChanged ? currentRow!.open_invoice : currentRow!.open_rent_invoice) {
      replaced = await openStayRent(db, env, access.organizationId, stayId, tenantChanged ? null : repriced, tenantChanged)
    }
    if (settings.autopay) expireInvitation = await unansweredInvitation(env, settings.autopay)
  }
  const ranges = nightsChanged ? [[before.check_in_date, before.check_out_date], [fields.check_in_date, fields.check_out_date]] as const : []
  const dates = [...new Set(nightDates(ranges).filter(day => day >= today))]
  // The home's own channel and every other home of its unit learn the changed nights in the stay's own batch.
  const ari = dates.length ? [pendingConnectedChannelNightsQuery(access.organizationId, [{ product_id: current.product_id, dates }], now, null, 'unit', {
    query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ?)',
    params: [access.organizationId, stayId, next, now],
  })] : []
  const turnovers = await turnoverTaskQueries(db, { organizationId: access.organizationId, now, before: current,
    after: { id: stayId, product_id: current.product_id, status: current.status, check_in_date: fields.check_in_date, check_out_date: fields.check_out_date } }, homes)
  // New dates or a new total change what a lease owes each month, and what a stay paid at once still owes.
  const owed = stayPaymentTaskQueries({ organizationId: access.organizationId, now, stay: edited, money: editedMoney,
    guard: { query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ?)', params: [access.organizationId, stayId, next, now] } })
  const rentSettingsEdit = rentSettingsWrite({
    ...(dueChanged ? { rent_due_day: dueDay ?? null } : {}),
    ...(scheduleChanged ? { rent_schedule: rentSchedule ?? null } : {}),
    ...(earlierRates !== settings.rent_earlier_rates ? { rent_earlier_rates: earlierRates ?? null } : {}),
    ...(settings.autopay && rentChanged ? { autopay: null } : {}),
  })
  let results: Awaited<ReturnType<typeof executeBatch>>
  try {
    results = await executeTurnoverBatch(db, [
      ...(rentChanged ? [rentInvoicesClosed(access.organizationId, stayId, tenantChanged ? null : repriced, tenantChanged, replaced)] : []),
      {
        query: `UPDATE bookings SET starts_at = ?, ends_at = ?, party_size = ?, adults = ?, children = ?, infants = ?, total_minor = ?, monthly_rate_minor = ?, private_notes = ?, version = ?, updated_at = ?,
                  rent_settings_json = ${rentSettingsEdit.query}
                WHERE organization_id = ? AND id = ? AND version = ? AND owner = 'app' AND status <> 'cancelled' AND product_session_id IS NULL
                  ${rentChanged ? "AND json_extract(rent_settings_json,'$.autopay.session_id') IS ? AND json_extract(rent_settings_json,'$.autopay.activated_at') IS NULL AND json_extract(rent_settings_json,'$.rent_schedule.stopped_on') IS ?" : ''} RETURNING id`,
        params: [window.starts_at, window.ends_at, fields.adults + fields.children, fields.adults, fields.children, fields.infants, fields.total_minor, fields.monthly_rate_minor, fields.private_notes, next, now, ...rentSettingsEdit.params!,
          access.organizationId, stayId, current.version, ...(rentChanged ? [settings.autopay?.session_id ?? null, settings.rent_schedule?.stopped_on ?? null] : [])],
      },
      organizationEventQuery({ organizationId: access.organizationId, locationId: home.location_id, actorId: access.actorId, eventType: 'stay.updated', entityType: 'stay', entityId: stayId, onlyIfPreviousChangedOneRow: true }),
      bookingContactQuery({ organizationId: access.organizationId, bookingId: stayId, version: next, updatedAt: now, locationId: home.location_id, guest: { name: fields.guest_name, email: fields.guest_email, phone: fields.guest_phone } }),
      ...(nightsChanged ? reconcileNightsQueries(access.organizationId, stayId, { updated_at: now, version: next, product_id: current.product_id, ...window,
        check_in_date: fields.check_in_date, check_out_date: fields.check_out_date }, 'app', overbook) : []),
      ...turnovers.queries,
      receiptsAre(access.organizationId, stayId, current.payments),
      ...(notified ? [rentPaymentsUnchanged(access.organizationId, stayId, next, currentRow!.online_payments_json)] : []),
      ...owed,
      ...ari,
      stayDetailQuery(access, stayId),
    ], { operation: 'Update stay' })
  } catch (error) {
    if (receiptsChanged(error) || (error instanceof Error && error.message.includes('RENT_PAYMENT_CHANGED'))) fail(409, 'PAYMENT_CHANGED', 'A payment on this stay changed while it was being edited. Reload the stay and try again.', 'version')
    if (bookingBatchWriteRefused(error)) await refuseOverlap(db, access, current.product_id, fields.check_in_date, fields.check_out_date, stayId)
    throw error
  }
  if (!versionChanged(rentChanged ? results.slice(1) : results)) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  const stay = stayDetailFrom(access, results.at(-1)?.results[0])
  try {
    if (scheduleChanged && rentSchedule?.last_due_on === null && !rentSchedule.stopped_on) {
      await scheduleBusinessWake(env, access.organizationId, 'rent', Date.parse(now))
    }
    await publishStayChange(env, access.organizationId, stay, ranges, nightsChanged, changedTaskIds(results), false, undefined, undefined, access.actorId)
  } catch (publicationError) {
    if (ari.length && results.at(-2)?.meta.changes) {
      try {
        await scheduleBusinessWake(env, access.organizationId, 'channex_ari', Date.now())
      } catch (wakeError) {
        throw new AggregateError([publicationError, wakeError], 'The stay was saved but its event and channel wake both failed', { cause: wakeError })
      }
    }
    throw publicationError
  }
  await followSavedChange(async () => {
    await closeReplacedRents(db, env, access.organizationId, replaced)
    await expireInvitation?.()
  })
  return extension ? { ...stay, extension } : stay
}

/**
 * The first night a move takes to the new home: the business's today at the home the guest leaves (the stay's
 * timezone, which every write sets to its home's), or check-in for a stay that has not begun.
 */
export function stayMoveDate(stay: Pick<Stay, 'check_in_date' | 'timezone'>, now = new Date()): string {
  const today = localDateAt(now, stay.timezone)
  return stay.check_in_date < today ? today : stay.check_in_date
}

/** A home a stay could move to, with the nights of the stay it cannot give. */
export interface StayMoveOption {
  product_id: string
  internal_name: string
  /** The [from, to) ranges of the stay's nights another stay holds here or the host closed; empty when the home is free for the whole stay. */
  taken: Array<{ from: string; to: string }>
  /** Why the home cannot take the stay whatever its nights: its prices are in another currency. A home sleeping fewer than the party still takes it: the host decides who sleeps where. */
  refusal: 'currency' | null
  /** How many the home sleeps, and the stay's party, for the host to weigh. */
  max_guests: number
  party: number
}

/**
 * One statement: the business's other homes in `scope` (on `c`) a stay could
 * move to, each with the stay's nights it cannot give. A night is taken where
 * another stay claims it, where a reservation moved off this listing still
 * holds it, or where the host closed it. The stay's own nights, at its booked
 * listing too, are not taken.
 */
export function stayMoveOptionsQuery(organization: BatchQuery, stayId: string, scope: { sql: string; params: unknown[] }): BatchQuery {
  const org = organization.query
  const orgParams = organization.params ?? []
  return { query: `WITH stay AS (SELECT id, product_id, currency, adults, children, starts_at, ends_at, timezone FROM bookings WHERE organization_id = ${org} AND id = ? AND product_session_id IS NULL),
      own AS (SELECT n.date FROM stay JOIN stay_nights n ON n.booking_id = stay.id)
    SELECT c.product_id, ${homeDisplayNameSql} AS internal_name, o.default_currency AS currency, b.default_capacity AS max_guests,
      stay.currency AS stay_currency, stay.timezone AS stay_timezone, stay.adults + stay.children AS party,
      (SELECT json_group_array(own.date) FROM own
        WHERE EXISTS (SELECT 1 FROM occupied_stay_nights held WHERE held.product_id = c.product_id AND held.date = own.date AND held.organization_id = c.organization_id AND held.booking_id <> stay.id)
          OR ${stayHostClosedSql('c', 'own.date')}) AS taken_json
    FROM stay CROSS JOIN product_stay_configs c
    JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
    JOIN organization o ON o.id = c.organization_id
    WHERE c.organization_id = ${org} AND p.active = 1 AND b.unit = 'nights' AND c.product_id <> stay.product_id AND ${scope.sql}
    ORDER BY internal_name, c.product_id`,
  params: [...orgParams, stayId, ...orgParams, ...scope.params] }
}

/** The rows of `stayMoveOptionsQuery`, free homes first. A night the guest has slept stays where it was slept, so only the nights from today count. */
export function stayMoveOptionsFrom(rows: unknown[], now = new Date()): StayMoveOption[] {
  const options = (rows as Array<{ product_id: string; internal_name: string; currency: string; max_guests: number; stay_currency: string; stay_timezone: string; party: number; taken_json: string }>).map((row): StayMoveOption => {
    const taken: Array<{ from: string; to: string }> = []
    const today = localDateAt(now, row.stay_timezone)
    for (const date of (JSON.parse(row.taken_json) as string[]).filter(date => date >= today).sort()) {
      const last = taken.at(-1)
      if (last?.to === date) last.to = addLocalDays(date, 1)
      else taken.push({ from: date, to: addLocalDays(date, 1) })
    }
    return { product_id: row.product_id, internal_name: row.internal_name, taken,
      refusal: row.currency !== row.stay_currency ? 'currency' : null, max_guests: row.max_guests, party: row.party }
  })
  const blocked = (option: StayMoveOption) => Number(option.taken.length > 0 || option.refusal !== null)
  return options.sort((a, b) => blocked(a) - blocked(b))
}

/** Why a home cannot take a stay, in the reader's words: the nights it does not have free, or the reason it cannot take it at all. */
/** Why a home cannot take a stay, as a sentence naming it, or as the line under its card in the picker that already names it. */
export function stayMoveRefusal(option: StayMoveOption, locale: string, onCard = false): string | null {
  if (option.refusal === 'currency') return onCard ? platformText(locale, 'cms.priced_in_another_currency') : platformText(locale, 'cms.value_1_is_priced_in_another_currency', { value_1: option.internal_name })
  if (!option.taken.length) return null
  const nights = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(option.taken.map(range => range.to === addLocalDays(range.from, 1)
    ? formatCalendarDate(range.from, locale, { month: 'short', day: 'numeric' }) : formatCalendarRange(range.from, addLocalDays(range.to, -1), locale)))
  return onCard ? platformText(locale, 'cms.not_free_on_value_1', { value_1: nights }) : platformText(locale, 'cms.value_1_is_not_free_on_value_2', { value_1: option.internal_name, value_2: nights })
}

/** The conversation event a move records: the team reads where the guest now sleeps. */
export const STAY_MOVED_EVENT = 'stay.moved'

/**
 * The host moves a guest to another of their homes, free for every night the
 * guest has not slept yet. Those nights and the stay's turnover follow the
 * guest; the nights already slept stay on the home they were slept in, its pending
 * automatic messages are planned again for the new home by the stay's change,
 * and the total is kept. A direct stay is booked
 * at the new home; a channel reservation stays on the listing it was booked
 * on, whose nights stay closed on the channel, and moving it back there undoes
 * the move. The new home gets a job to be made ready, and the guest
 * conversation records the move; no message is sent to the guest.
 */
export async function moveStay(db: DbClient, env: StayMutationEnv, inputAccess: StayAccess, stayId: string, input: { version: unknown; product_id: unknown }, locale: string): Promise<StayDetail> {
  const bothHomes = platformText(locale, 'cms.you_need_access_to_both_homes_to_move_this_stay')
  const access = await stayOperationAccess(db, inputAccess, { bookingId: stayId }, bothHomes)
  if (typeof input.product_id !== 'string' || !input.product_id) fail(422, 'INVALID_STAY_FIELD', platformText(locale, 'cms.choose_the_home_to_move_this_stay_to'), 'product_id')
  const target = input.product_id
  // Whoever moves a stay may change both homes.
  const targetAccess = await stayOperationAccess(db, inputAccess, { listingId: target }, bothHomes)
  if (targetAccess.listingId && targetAccess.listingId !== target) fail(403, 'STAY_ROLE_REQUIRED', bothHomes, 'product_id')
  const options = stayMoveOptionsQuery({ query: '?', params: [access.organizationId] }, stayId, { sql: 'c.product_id = ?', params: [target] })
  const [currentRead, optionRead] = await executeBatch(db, [stayDetailQuery(access, stayId), options], { operation: 'Read stay to move' })
  const current = stayDetailFrom(access, currentRead?.results[0])
  if (current.status === 'cancelled') fail(409, 'STAY_NOT_EDITABLE', platformText(locale, 'cms.this_stay_is_cancelled'))
  if (input.version !== current.version) fail(409, 'STAY_VERSION_CONFLICT', platformText(locale, 'cms.this_stay_changed_since_you_opened_it'), 'version')
  if ((current.actual_check_out_date ?? current.check_out_date) <= localDateAt(new Date(), current.timezone)) fail(409, 'STAY_MOVE_ENDED', platformText(locale, 'cms.this_stay_has_already_ended'))
  if (target === current.product_id) fail(422, 'STAY_MOVE_SAME_HOME', platformText(locale, 'cms.the_guest_is_already_staying_in_this_home'), 'product_id')
  const [option] = stayMoveOptionsFrom(optionRead?.results ?? [])
  if (!option) fail(404, 'PRODUCT_NOT_FOUND', platformText(locale, 'cms.that_home_is_not_available_in_this_organization'), 'product_id')
  const refusal = stayMoveRefusal(option, locale)
  if (refusal) fail(option.refusal ? 422 : 409, option.refusal ? 'STAY_MOVE_REFUSED' : 'STAY_MOVE_NIGHTS_TAKEN', refusal, 'product_id')
  const unscoped = { ...access, listingId: undefined }
  const [from, to] = await Promise.all([readStayHome(db, unscoped, current.product_id), readStayHome(db, unscoped, target)])
  // A channel reservation keeps the listing it was booked on; a direct stay is booked where the guest now sleeps.
  const listing = isChannelManagedStay(current) ? current.booked_product_id ?? current.product_id : null
  const booked = listing === null || listing === to.product_id ? null : listing
  const next = current.version + 1
  const now = new Date().toISOString()
  const arrival = recordedArrival(current, from)
  const window = stayWindow({ check_in_date: current.check_in_date, check_out_date: current.check_out_date, arrival_time: arrival }, to)
  const occupiedCheckout = current.actual_check_out_date ?? current.check_out_date
  const moved = { query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ? AND product_id = ?)', params: [access.organizationId, stayId, next, now, to.product_id] }
  const after = { ...current, product_id: to.product_id, check_out_date: occupiedCheckout }
  const affected = { organizationId: access.organizationId, before: { ...current, check_out_date: occupiedCheckout }, after }
  // The nights before the move stay where they were slept.
  const moveDate = stayMoveDate(current, new Date(now))
  const turnovers = await turnoverTaskQueries(db, { ...affected, now, move_date: moveDate })
  const { homes } = turnovers
  const readyHome = homes.find(home => home.product_id === to.product_id)
  if (!readyHome) throw new Error(`Home ${to.product_id} has no stay settings`)
  const leftHome = homes.find(home => home.product_id === from.product_id)
  if (!leftHome) throw new Error(`Home ${from.product_id} has no stay settings`)
  const moveOut = moveOutTurnoverQueries({ organizationId: access.organizationId, stayId, home: leftHome, moveDate, now, guard: moved })
  const dates = nightDates([[current.check_in_date, occupiedCheckout]]).filter(day => day >= moveDate)
  // Both homes' channels learn their nights: the home left frees them unless it is the listing the channel booked, the new home closes them.
  // So does every other home of either home's unit, in the move's own batch.
  const ari = dates.length ? [pendingConnectedChannelNightsQuery(access.organizationId, [from, to].map(({ product_id }) => ({ product_id, dates })), now, null, 'unit', moved)] : []
  const ready = `stay_ready:${stayId}`
  const guest = stayGuestFirstName(current.guest_name) ?? platformText(locale, 'cms_metadata.today.the_guest')
  // The new home is made ready by the guest's arrival, or now for a guest already staying.
  const arrives = to.check_in_time === null ? null : localDateTimeToInstant(current.check_in_date, arrival ?? to.check_in_time, to.timezone, 'compatible').toISOString()
  const due = arrives !== null && arrives < now ? now : arrives
  const event = messageQueries({ conversationId: current.conversation_id, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: access.actorId, eventName: STAY_MOVED_EVENT,
    payload: { from_product_id: from.product_id, to_product_id: to.product_id, home_name: to.internal_name }, guard: { sql: moved.query, params: moved.params } })
  let results: Awaited<ReturnType<typeof executeBatch>>
  try {
    const movable = `organization_id = ? AND id = ? AND product_id = ? AND version = ? AND status <> 'cancelled' AND product_session_id IS NULL`
    const movableParams = [access.organizationId, stayId, from.product_id, current.version]
    results = await executeTurnoverBatch(db, [
      {
        query: `UPDATE bookings SET product_id = ?, product_variant_id = ?, location_id = ?, timezone = ?, starts_at = ?, ends_at = ?, booked_product_id = ?, version = ?, updated_at = ? WHERE ${movable} RETURNING id`,
        params: [to.product_id, to.variant_id, to.location_id, to.timezone, window.starts_at, window.ends_at, booked, next, now, ...movableParams],
      },
      organizationEventQuery({ organizationId: access.organizationId, locationId: to.location_id, actorId: access.actorId, eventType: 'stay.moved', entityType: 'stay', entityId: stayId,
        onlyIfPreviousChangedOneRow: true, context: access.audit, metadata: { from_product_id: from.product_id, to_product_id: to.product_id, booked_product_id: booked } }),
      // The nights from today are claimed at the new home, refused in this batch if another stay took one of them; the nights slept stay where they were slept.
      ...reconcileNightsQueries(access.organizationId, stayId, { updated_at: now, version: next, product_id: to.product_id, ...window, timezone: current.timezone,
        check_in_date: current.check_in_date, check_out_date: occupiedCheckout, actual_check_out_date: current.actual_check_out_date }, 'app'),
      bookingContactQuery({ organizationId: access.organizationId, bookingId: stayId, version: next, updatedAt: now, locationId: to.location_id, guest: {} }),
      ...moveOut,
      ...turnovers.queries,
      // The home the guest left no longer needs making ready; the new one does, by their arrival, for the member who looks after it (else the owner).
      { query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
                WHERE organization_id = ? AND dedupe_key >= ? AND dedupe_key < ? AND product_id <> ? AND status = 'open' AND ${moved.query} RETURNING id AS changed_task_id`,
        params: [now, now, access.organizationId, `${ready}:`, `${ready};`, to.product_id, ...moved.params] },
      ...(listing === to.product_id ? [] : [{
        query: `INSERT INTO tasks (id, organization_id, kind, product_id, location_id, title, notes, assigned_member_id, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
                SELECT ?, ?, 'maintenance', ?, ?, ?, ?, ${jobAssigneeSql('?', '?')}, ?, ?, 'open', ?, 1, ?, ? WHERE ${moved.query}
                ON CONFLICT (dedupe_key) DO UPDATE SET status = 'open', closed_at = NULL, closed_by_user_id = NULL, title = excluded.title, notes = excluded.notes, due_at = excluded.due_at,
                  version = tasks.version + 1, updated_at = excluded.updated_at
                RETURNING id AS changed_task_id`,
        params: [crypto.randomUUID(), access.organizationId, to.product_id, to.location_id, platformText(locale, 'cms.get_value_1_ready', { value_1: to.internal_name }).slice(0, 200),
          platformText(locale, 'cms.value_1_was_moved_here_and_arrives_value_2', { value_1: guest, value_2: formatCalendarDate(current.check_in_date, locale, { weekday: 'short', month: 'short', day: 'numeric' }) }),
          readyHome.assigned_member_id, access.organizationId, due, to.timezone, `${ready}:${to.product_id}`, now, now, ...moved.params],
      }]),
      ...ari,
      ...event.queries,
      // The stay is read back where it now is: a member who moved it may look after both homes but read it only through the new one.
      stayDetailQuery(targetAccess, stayId),
    ], { operation: 'Move stay' })
  } catch (error) {
    if (bookingBatchWriteRefused(error)) {
      const [latest] = stayMoveOptionsFrom(await queryAll(db, options.query, options.params))
      fail(409, 'STAY_MOVE_NIGHTS_TAKEN', (latest && stayMoveRefusal(latest, locale)) ?? platformText(locale, 'cms.value_1_is_not_free_for_every_night_of_this_stay', { value_1: to.internal_name }), 'product_id')
    }
    throw error
  }
  if (!versionChanged(results)) fail(409, 'STAY_VERSION_CONFLICT', platformText(locale, 'cms.this_stay_changed_since_you_opened_it'), 'version')
  const stay = stayDetailFrom(targetAccess, results.at(-1)?.results[0])
  try {
    await publishStayChange(env, access.organizationId, stay, dates.length ? [[dates[0]!, occupiedCheckout]] : [], true, changedTaskIds(results), false, undefined,
      [{ product_id: from.product_id, location_id: from.location_id }], access.actorId)
  } catch (publicationError) {
    // The move is saved: the channel learns its nights at the business's next wake even when the change could not be published now.
    if (ari.length) {
      try {
        await scheduleBusinessWake(env, access.organizationId, 'channex_ari', Date.now())
      } catch (wakeError) {
        throw new AggregateError([publicationError, wakeError], 'The stay was moved but its event and channel wake both failed', { cause: wakeError })
      }
    }
    throw publicationError
  }
  return stay
}

export function canReleaseStayNights(stay: Stay, now = new Date()): boolean {
  const today = homeToday(stay.timezone, now)
  return stay.channel === 'airbnb' && stay.owner === 'channel' && stay.status === 'confirmed'
    && stay.actual_check_out_date === null && today > stay.check_in_date && today < stay.check_out_date
}

/** Record when the guest left and release only this reservation's remaining occupancy. */
export async function releaseStayNights(db: DbClient, env: StayMutationEnv, inputAccess: StayAccess, stayId: string, input: Record<string, unknown>): Promise<StayDetail> {
  const access = await stayOperationAccess(db, inputAccess, { bookingId: stayId })
  const stay = await getStay(db, access, stayId)
  const now = new Date().toISOString()
  const today = homeToday(stay.timezone, new Date(now))
  const checkout = input.actual_check_out_date
  const ranges = isStayDate(checkout) && checkout < stay.check_out_date && today < stay.check_out_date
    ? [[checkout < today ? today : checkout, stay.check_out_date] as const] : []
  const publishCheckout = async (saved: StayDetail, taskIds: string[]) => {
    if (ranges.length) await scheduleBusinessWake(env, access.organizationId, 'channex_ari', Date.now())
    const bookedHome = saved.booked_product_id ? await readStayHome(db, { ...access, listingId: saved.booked_product_id }, saved.booked_product_id) : null
    await publishStayChange(env, access.organizationId, saved, ranges, true, taskIds, true, undefined,
      bookedHome ? [{ product_id: bookedHome.product_id, location_id: bookedHome.location_id }] : undefined, access.actorId)
    return saved
  }
  if (stay.actual_check_out_date !== null && checkout === stay.actual_check_out_date && input.version === stay.version - 1) {
    const rows = await queryAll<{ id: string }>(db, "SELECT id FROM tasks WHERE organization_id = ? AND product_id = ? AND kind = 'turnover' AND updated_at = ?",
      [access.organizationId, stay.product_id, stay.updated_at])
    return publishCheckout(stay, rows.map(row => row.id))
  }
  if (!canReleaseStayNights(stay)) {
    fail(409, 'EARLY_CHECKOUT_NOT_AVAILABLE', 'Only a confirmed Airbnb stay that has not already checked out can release nights.', 'actual_check_out_date')
  }
  if (input.version !== stay.version) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  if (!isStayDate(checkout) || checkout <= stay.check_in_date || checkout >= stay.check_out_date || checkout > today) {
    fail(422, 'INVALID_EARLY_CHECKOUT', 'Choose a checkout day after check-in, before the scheduled checkout, and no later than today.', 'actual_check_out_date')
  }
  const version = stay.version + 1
  const occupied = { ...stay, actual_check_out_date: checkout, check_out_date: checkout, updated_at: now, version }
  const guard = {
    query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ? AND actual_check_out_date = ?)',
    params: [access.organizationId, stayId, version, now, checkout],
  }
  const affected = { organizationId: access.organizationId, before: stay, after: occupied }
  const turnovers = await turnoverTaskQueries(db, { ...affected, now })
  const homes = [...new Set([stay.product_id, stay.booked_product_id].filter((id): id is string => id !== null))]
  const results = await executeTurnoverBatch(db, [
    {
      query: "UPDATE bookings SET actual_check_out_date = ?, version = ?, updated_at = ? WHERE organization_id = ? AND id = ? AND version = ? AND status = 'confirmed' RETURNING id",
      params: [checkout, version, now, access.organizationId, stayId, stay.version],
    },
    organizationEventQuery({ organizationId: access.organizationId, locationId: stay.location_id, actorId: access.actorId,
      eventType: 'stay.updated', entityType: 'stay', entityId: stayId, onlyIfPreviousChangedOneRow: true, metadata: { actual_check_out_date: checkout } }),
    ...reconcileNightsQueries(access.organizationId, stayId, occupied, 'channel'),
    ...turnovers.queries,
    pendingConnectedChannelNightsQuery(access.organizationId, homes.map(product_id => ({ product_id, dates: nightDates(ranges) })), now, null, 'unit', guard),
    stayDetailQuery(access, stayId),
  ], { operation: 'Record early Airbnb checkout' })
  if (!versionChanged(results)) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  return publishCheckout(stayDetailFrom(access, results.at(-1)?.results[0]), changedTaskIds(results))
}

async function stayCancellationQueries(db: DbClient, organizationId: string, stay: Stay, now: string, input: {
  reason: string | null; guard: BatchQuery
  actorId?: string; metadata?: unknown; homes?: TurnoverHomeClock[]
}) {
  const after = { ...stay, status: 'cancelled' as const }
  const { queries } = await turnoverTaskQueries(db, { organizationId, before: stay, after, now }, input.homes)
  return {
    queries: [
      bookingStatusQuery({ organizationId, bookingId: stay.id, status: 'cancelled', reason: input.reason, now, guard: input.guard }),
      organizationEventQuery({ organizationId, locationId: stay.location_id, actorId: input.actorId, eventType: 'stay.cancelled',
        entityType: 'stay', entityId: stay.id, metadata: input.metadata, onlyIfPreviousChangedOneRow: true }),
      ...stayNightReleaseQueries(stay, organizationId, now),
      ...queries,
      closedBookingPaymentTasksQuery(organizationId, stay.id, now),
      ...conversationTaskQueries(stay.conversation_id, now),
    ],
  }
}

/**
 * The host cancels a stay. One the guest paid for on the site returns the whole
 * payment, as Airbnb's host cancellation does: the refund is queued in the same
 * batch, only under the host's approved financial authorization, and sent by
 * the caller that holds it (server/api/dashboard/payments/refund.post.ts).
 * Without one the cancellation is refused with where to approve it.
 */
export async function cancelStay(db: DbClient, env: StayMutationEnv & CloudflareEnv, inputAccess: StayAccess, stayId: string, input: { version: unknown; reason?: unknown; authorization_id?: string; financial_writes_allowed?: boolean; actorRole: string }): Promise<StayDetail> {
  const access = await stayOperationAccess(db, inputAccess, { bookingId: stayId })
  const [currentResult, paymentResult, homeResult, checkoutResult] = await executeBatch(db, [
    stayDetailQuery(access, stayId),
    visitRefundPaymentQuery(access.organizationId, stayId),
    stayTurnoverHomesQuery({ query: '?', params: [access.organizationId] }, stayId),
    stayCheckoutPaymentQuery(access.organizationId, stayId),
  ], { operation: 'Read stay for cancellation' })
  const current = stayDetailFrom(access, currentResult?.results[0])
  if (isChannelManagedStay(current)) channelOwned(current, 'belongs to')
  if (input.version !== current.version) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  const reason = optionalText(input.reason, 'reason', 500)
  // A current-version replay publishes the saved cancellation without another mutation or refund intent,
  // and finishes stopping its monthly payments if that failed the first time.
  if (current.status === 'cancelled') {
    const replayed = await publishBookingNights(env, access.organizationId, current, [])
    await stopStayPayments(db, env, access.organizationId, stayId, await stayCheckoutPayment(db, access.organizationId, stayId))
    return replayed
  }
  const next = current.version + 1
  const now = new Date().toISOString()
  const refund = await visitRefundQueries(db, {
    action: 'cancel', organizationId: access.organizationId, actorUserId: access.actorId, bookingId: stayId,
    authorizationId: input.authorization_id, financialWritesAllowed: input.financial_writes_allowed, note: reason ?? undefined, now,
    payments: (paymentResult?.results ?? []) as Payment[], actorRole: () => Promise.resolve(input.actorRole),
    committed: { query: "EXISTS(SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND status='cancelled' AND version=?)", params: [access.organizationId, stayId, next] },
  })
  // Refused while the guest's payment is processing. What is open closes once the cancellation is saved, after which none can be opened.
  await openStayRent(db, env, access.organizationId, stayId)
  const checkout = checkoutResult!.results[0] as Payment | undefined
  if (checkout && current.installments) await refuseProcessingInstallments(env, checkout, stayId, current.installments.map(period => period.period_start))
  const cancellation = await stayCancellationQueries(db, access.organizationId, current, now, {
    reason, actorId: access.actorId, homes: homeResult!.results as TurnoverHomeClock[],
    guard: { query: `version = ? AND owner = 'app' AND status <> 'cancelled' AND product_session_id IS NULL AND (${refund.guard?.query ?? '1 = 1'})`,
      params: [current.version, ...(refund.guard?.params ?? [])] },
  })
  const results = await executeTurnoverBatch(db, [
    ...cancellation.queries,
    ...refund.queries,
    stayDetailQuery(access, stayId),
  ], { operation: 'Cancel stay' })
  if (!versionChanged(results)) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
  const cancelled = await publishBookingNights(env, access.organizationId, stayDetailFrom(access, results.at(-1)?.results[0]), changedTaskIds(results), false, access.actorId)
  await stopStayPayments(db, env, access.organizationId, stayId, checkout ?? null)
  return cancelled
}

const stayCheckoutPaymentQuery = (organizationId: string, stayId: string) => ({
  query: "SELECT * FROM payments WHERE organization_id = ? AND subject_type = 'booking' AND subject_id = ? ORDER BY created_at, id LIMIT 1",
  params: [organizationId, stayId],
})

const stayCheckoutPayment = (db: DbClient, organizationId: string, stayId: string) => {
  const { query, params } = stayCheckoutPaymentQuery(organizationId, stayId)
  return queryFirst<Payment>(db, query, params)
}

/** Nothing more is charged for a cancelled stay: its requests, rent invoices, automatic payments and the months its checkout planned close once the cancellation is saved. Repeating it finishes what Stripe refused. */
const stopStayPayments = (db: DbClient, env: CloudflareEnv, organizationId: string, stayId: string, checkout: Payment | null) => followSavedChange(async () => {
  await stopRentAutopay(db, env, organizationId, stayId)
  await voidStayRentInvoices(db, env, organizationId, stayId, null, null, true)
  if (checkout) await cancelStayInstallments(env, checkout, stayId)
})

/**
 * A stay its guest cancels charges no more months; its checkout payment holds the plan. The cancellation stops
 * them before it is saved, so a stay Stripe could still charge stays booked and can be cancelled again, and once
 * more after, for a month scheduled while it was being saved. Repeating it finds nothing left to remove.
 */
async function cancelMonthlyPayments(db: DbClient, env: CloudflareEnv, organizationId: string, stayId: string) {
  const checkout = await stayCheckoutPayment(db, organizationId, stayId)
  if (checkout) await cancelStayInstallments(env, checkout, stayId)
}

/** Stripe proved this checkout's debit failed. Release the stay without a guest or member acting on it. */
export async function cancelFailedCheckoutStay(db: DbClient, env: StayMutationEnv, input: {
  organizationId: string; bookingId: string; reason: string; now: string; guard: BatchQuery; revokeReview: BatchQuery
}): Promise<void> {
  const { organizationId, bookingId, reason, now } = input
  const stay = await storedStay(db, organizationId, bookingId)
  if (stay.status !== 'confirmed' && (stay.status !== 'cancelled' || stay.cancellation_reason !== reason)) return
  const cancellation = await stayCancellationQueries(db, organizationId, stay, now, {
    reason,
    guard: { query: `status = 'confirmed' AND product_session_id IS NULL AND version = ? AND (${input.guard.query})`,
      params: [stay.version, ...(input.guard.params ?? [])] },
  })
  const taskIdsQuery = turnoverTaskIdsQuery(organizationId, stay, stay.status === 'cancelled' ? stay.cancelled_at : now)
  let taskIds: string[]
  if (stay.status === 'confirmed') {
    const writes = await executeTurnoverBatch(db, [...cancellation.queries, input.revokeReview, taskIdsQuery], { operation: 'Cancel stay after failed payment' })
    if (!versionChanged(writes)) throw new Error(`Stay ${bookingId} changed before payment failure cancellation`)
    taskIds = changedTaskIds(writes)
  } else {
    const rows = await queryAll<{ changed_task_id: string }>(db, taskIdsQuery.query, taskIdsQuery.params)
    taskIds = rows.map(row => row.changed_task_id)
  }
  const saved = stay.status === 'cancelled' ? stay : await storedStay(db, organizationId, bookingId)
  await publishStayChange(env, organizationId, saved, [[saved.check_in_date, saved.check_out_date]], true, taskIds)
}

/** What cancelling a stay returns to its guest now, by the policy they booked under, out of what they paid. */
export interface StayCancellationQuote { policy: StayBookedPolicy; paid_minor: number; refund_minor: number; currency: string }

/** The guest's own direct stay, with every payment its cancellation may refund: the checkout first, then each month paid. */
type BoundTerm = { sql: string; params: unknown[] }
const boundTerm = (value: string | BoundTerm): BoundTerm => typeof value === 'string' ? { sql: '?', params: [value] } : value

function prepareOwnedPaidStay(organizationId: string | BoundTerm, stayId: string | BoundTerm, buyerUserId: string | BoundTerm) {
  const organization = boundTerm(organizationId)
  const owned = ownedDirectStayQuery(organization, boundTerm(stayId), buyerUserId, true)
  const queries: BatchQuery[] = [
    { query: `WITH owned_stay AS (${owned.query})
        SELECT ${selectedColumnNames(owned.query).map(column => `owned_stay.${column}`).join(', ')},
          config.product_id IS NOT NULL AS has_cancellation_home, config.check_in_time
        FROM owned_stay LEFT JOIN product_booking_configs config
          ON config.organization_id = ${organization.sql} AND config.product_id = owned_stay.product_id`, params: [...owned.params, ...organization.params] },
    { query: `WITH owned_stay AS (${owned.query})
        SELECT ${tableColumnsSql(paymentsTable, 'p')} FROM payments p WHERE organization_id = ${organization.sql} AND subject_type = 'booking'
          AND subject_id IN (SELECT id FROM owned_stay) AND captured_amount > 0 ORDER BY created_at, id`, params: [...owned.params, ...organization.params] },
  ]
  return { queries, read }

  function read([stayRows, paymentRows]: Awaited<ReturnType<typeof executeBatch>>) {
  const row = stayRows!.results[0] as (Record<string, unknown> & { has_cancellation_home: number; check_in_time: string | null; confirmed_at: string | null }) | undefined
  if (!row) fail(404, 'STAY_NOT_FOUND', 'That stay is not yours to cancel', 'booking_id')
  const { has_cancellation_home, check_in_time, confirmed_at, ...stayRow } = row
  const stay = mapStay(stayRow)
  const payments = paymentRows!.results as unknown as Payment[]
  if (!payments[0] || JSON.parse(payments[0].price_snapshot_json).rent_link === true) fail(409, 'STAY_NOT_PAID_ONLINE', 'This stay was not paid on the site. Contact the host to cancel it.', 'booking_id')
  return { stay, payments, home: has_cancellation_home ? { check_in_time } : null, confirmed_at }
  }
}

async function ownedPaidStay(db: DbClient, organizationId: string, stayId: string, buyerUserId: string) {
  const plan = prepareOwnedPaidStay(organizationId, stayId, buyerUserId)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read the owned stay cancellation facts' }))
}

/** The guest's refund taken from the newest payments first, each a refund of that payment; null returns all it still holds. */
function guestStayRefundShares(payments: Payment[], refundMinor: number): { payment: Payment; amount: number | null }[] {
  const shares: { payment: Payment; amount: number | null }[] = []
  let left = refundMinor
  for (const payment of [...payments].reverse()) {
    const held = payment.captured_amount - payment.refunded_amount
    if (left <= 0 || held <= 0) continue
    const take = Math.min(held, left)
    shares.push({ payment, amount: take === held ? null : take })
    left -= take
  }
  if (left > 0) throw new Error('A stay refund is more than its payments hold')
  return shares
}

function ownedDirectStayQuery(organization: BoundTerm, stay: BoundTerm, buyerUserId: string | BoundTerm, withConfirmation = false) {
  const buyer = boundTerm(buyerUserId)
  return { query: `SELECT ${STAY_COLUMNS}${withConfirmation ? `, ${bookingConfirmedAtSql('s')} AS confirmed_at` : ''} FROM ${STAY_FROM}
     WHERE s.organization_id=${organization.sql} AND s.id=${stay.sql} AND s.user_id=${buyer.sql} AND r.user_id=s.user_id AND ${CURRENT_GUEST_SQL('r')}
       AND s.owner='app' AND s.channel='direct' AND s.product_session_id IS NULL`, params: [...organization.params, ...stay.params, ...buyer.params] }
}

async function ownedDirectStay(db: DbClient, organizationId: string, stayId: string, buyerUserId: string): Promise<Stay> {
  const { query, params } = ownedDirectStayQuery(boundTerm(organizationId), boundTerm(stayId), buyerUserId)
  const row = await queryFirst<Record<string, unknown>>(db, query, params)
  if (!row) fail(404, 'STAY_NOT_FOUND', 'That stay is not yours to cancel', 'booking_id')
  return mapStay(row)
}

function guestStayCancellationQuote(stay: Stay, payments: Payment[], home: { check_in_time: string | null } | null, confirmedAt: string | null, now: string): StayCancellationQuote {
  if (!stay.cancellation_policy) throw new Error(`Stay ${stay.id} was paid on the site without a cancellation policy`)
  // The checkout payment froze the stay's nights; later monthly payments carry only their period.
  const payment = payments[0]!
  const snapshot: unknown = JSON.parse(payment.price_snapshot_json)
  const purchase = isRecord(snapshot) ? snapshot.stay : undefined
  if (!isRecord(purchase) || !Array.isArray(purchase.nightly)) throw new Error(`Stay ${stay.id} payment has no nightly prices`)
  if (!home) throw new Error(`Stay ${stay.id} has no home`)
  if (home.check_in_time === null) fail(409, 'STAY_CANCELLATION_TIME_REQUIRED', 'The home has no check-in time for calculating the cancellation refund. Contact the host to cancel.', 'check_in_time')
  let heldBase = 0
  let heldSurcharge = 0
  for (const entry of payments) {
    const surcharge = entry.surcharge_amount
    if (!Number.isSafeInteger(surcharge) || surcharge < 0 || surcharge > entry.captured_amount) {
      throw new Error('A stay payment has no valid recorded surcharge')
    }
    const held = entry.captured_amount - entry.refunded_amount
    // Earlier refunds reduce the base first. A payment can only hold as much surcharge as it still holds in total.
    const surchargeHeld = Math.min(held, surcharge)
    heldBase += held - surchargeHeld
    heldSurcharge += surchargeHeld
  }
  const paid = payments.reduce((sum, entry) => sum + entry.captured_amount, 0)
  if (!confirmedAt || !isValidInstant(confirmedAt)) fail(409, 'STAY_CONFIRMATION_TIME_REQUIRED', platformText('en', 'cms.contact_your_host_to_cancel_this_reservation'), 'booking_id')
  const refundable = stayCancellationRefund({ policy: stay.cancellation_policy, nightly: purchase.nightly as StayCancellationInput['nightly'], booked_at: stay.created_at, confirmed_at: confirmedAt, now, timezone: stay.timezone, check_in_time: home.check_in_time })
  const total = purchase.total_minor
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0) throw new Error(`Stay ${stay.id} payment has no valid total`)
  const refundBase = Math.max(0, heldBase - (total - refundable))
  const divisor = BigInt(heldBase)
  const refund = heldBase === 0 ? 0 : refundBase + Number((BigInt(heldSurcharge) * BigInt(refundBase) + divisor / 2n) / divisor)
  return { policy: stay.cancellation_policy, paid_minor: paid, refund_minor: refund, currency: payment.currency }
}

export interface StayReservationHome {
  name: string
  internal_name: string
  organization_name: string
  check_in_time: string | null
  check_in_end_time: string | null
  check_out_time: string | null
  photo_urls: string[]
  listing: { slug: string; subdomain: string; canonical_domain: string | null } | null
  contact_phone: string | null
  location: { address: PostalAddress | null; latitude: number | null; longitude: number | null; maps_url: string | null } | null
  arrival_guide: StayArrivalGuide | null
  house_rules: string[]
  safety: string[]
  host: PublicProvider | null
  co_hosts: PublicProvider[]
}

/** The same home and host the reservation shows in both inboxes. */
export function prepareStayReservationHome(input: {
  organizationId: string | { sql: string }
  productId: string | { sql: string }
  includeArrival?: boolean
}) {
  const { organizationId, productId, includeArrival = true } = input
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  const product = typeof productId === 'string' ? '?' : productId.sql
  const productParams = typeof productId === 'string' ? [productId] : []
  type ReservationHomeRow = Pick<StayHome, 'name' | 'internal_name' | 'check_in_time' | 'check_in_end_time' | 'check_out_time' | 'check_in_method' | 'check_in_instructions' | 'wifi_network' | 'wifi_password' | 'directions' | 'house_manual'>
      & { product_id: string; organization_name: string; listing_slug: string | null; subdomain: string | null; canonical_domain: string | null; contact_phone: string | null; checkout_instructions: string; check_in_photos_json: string; amenities: string; details_json: string; address: string | null; latitude: number | null; longitude: number | null; maps_url: string | null; host_json: string | null; co_hosts_json: string }
  const queries = [
    { query: `SELECT p.id AS product_id, p.name, c.internal_name, o.name AS organization_name, b.check_in_time, b.check_in_end_time, b.check_out_time,
      c.check_in_method, c.check_in_instructions, c.amenities, p.details_json,
      CASE WHEN ${PUBLIC_STAY_SQL} THEN p.slug END AS listing_slug, o.subdomain,
      (SELECT domain FROM organization_domains WHERE organization_id = o.id AND role = 'canonical' AND status = 'active' AND type = 'custom') AS canonical_domain,
      CASE WHEN l.status = 'active' THEN l.phone END AS contact_phone,
      l.address, l.latitude, l.longitude, l.maps_url,
      ${includeArrival ? `c.wifi_network, c.wifi_password, c.directions, c.house_manual, c.checkout_instructions,
      (SELECT json_group_array(json(photo)) FROM (SELECT json_object('id', ma.id, 'kind', ma.kind, 'provider', ma.provider, 'cloudflare_image_id', ma.cloudflare_image_id,
          'public_url', ma.public_url, 'thumbnail_url', ma.thumbnail_url) AS photo
        FROM media_placements mp JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
        WHERE mp.organization_id = c.organization_id AND mp.owner_type = 'product' AND mp.owner_id = c.product_id AND mp.slot = 'check_in' AND mp.status = 'active'
        ORDER BY mp.sort_order)) AS check_in_photos_json,` : ''}
      ${RESERVATION_HOST_SQL} AS host_json,
      (SELECT json_group_array(json(profile)) FROM (
        SELECT ${PUBLIC_PROVIDER_JSON_SQL} AS profile
        FROM listing_message_members grant
        JOIN member_scheduling ms ON ms.organization_id = grant.organization_id AND ms.member_id = grant.member_id
        WHERE grant.organization_id = c.organization_id AND grant.listing_id = c.product_id
          AND ${listingLevelSql('grant', 'reply')} AND grant.member_id IS NOT b.assigned_member_id AND ${PUBLISHED_PROFILE_SQL}
        ORDER BY lower(ms.public_name), ms.member_id
      )) AS co_hosts_json
      FROM product_stay_configs c
      JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      JOIN organization o ON o.id = c.organization_id
      JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
      JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
      LEFT JOIN member m ON m.organizationId = b.organization_id AND m.id = b.assigned_member_id
      LEFT JOIN user u ON u.id = m.userId
      LEFT JOIN member_scheduling ms ON ms.organization_id = b.organization_id AND ms.member_id = b.assigned_member_id
      WHERE c.organization_id = ${organization} AND c.product_id = ${product}`, params: [...(typeof organizationId === 'string' ? [organizationId] : []), ...productParams] },
    mediaPlacementsQuery({ organizationId, ownerType: 'product', owners: { sql: `SELECT ${product}`, params: productParams } }),
  ]
  return { queries, read }

  /** The home as its reader sees it; the check-in photos are private, so their links are signed for this read. */
  async function read(env: MediaLinkEnv, [houseRows, media]: Awaited<ReturnType<typeof executeBatch>>, { showLocation, showArrival }: { showLocation: boolean; showArrival: boolean }): Promise<StayReservationHome> {
    const house = houseRows!.results[0] as ReservationHomeRow | undefined
    if (!house) throw new Error('The reservation has no home')
    const productId = house.product_id
    const photos = productPhotosFromPlacements(groupMediaPlacements(media!.results, [productId]))
    const details = JSON.parse(house.details_json) as ProductDetails
    const address = showLocation ? parsePostalAddress(house.address) : null
    const pinFailure = showLocation ? coordinatesFailure(house) : null
    if (pinFailure) fail(500, 'INVALID_STORED_LOCATION', pinFailure.error, pinFailure.field)
    return {
      name: house.name, internal_name: house.internal_name, organization_name: house.organization_name,
      check_in_time: house.check_in_time, check_in_end_time: house.check_in_end_time, check_out_time: house.check_out_time,
      photo_urls: (photos.get(productId) ?? []).map(mediaStillUrl).filter((url): url is string => url !== null),
      listing: house.listing_slug && house.subdomain ? { slug: house.listing_slug, subdomain: house.subdomain, canonical_domain: house.canonical_domain } : null,
      contact_phone: showLocation ? house.contact_phone : null,
      location: showLocation ? { address, latitude: house.latitude, longitude: house.longitude,
        maps_url: calculateMapUrl({ title: '', address, latitude: house.latitude, longitude: house.longitude, maps_url: house.maps_url }) } : null,
      arrival_guide: includeArrival && showArrival ? { product_id: productId, check_in_method: house.check_in_method, check_in_instructions: house.check_in_instructions,
        wifi_network: house.wifi_network, wifi_password: house.wifi_password, directions: house.directions, house_manual: house.house_manual,
        checkout_instructions: JSON.parse(house.checkout_instructions) as StayCheckoutInstruction[],
        check_in_photo_urls: await Promise.all((JSON.parse(house.check_in_photos_json) as LinkedMediaAsset[])
          .map(async asset => (await mediaLinks(env, asset, { owner_type: 'product', slot: 'check_in' })).url)) } : null,
      house_rules: showLocation ? stayHouseRuleLines(details, value => formatTime(value, 'en')) : [],
      safety: showLocation ? [...staySafetyLines(details), ...stayAlarmLines(parseStayAmenityAnswers(JSON.parse(house.amenities)), details, { includeUnknown: true })] : [],
      host: house.host_json === null ? null : JSON.parse(house.host_json) as PublicProvider,
      co_hosts: JSON.parse(house.co_hosts_json) as PublicProvider[],
    }
  }
}

/** A guest's own stay as their account reads it: the stay, its home and host, and what cancelling returns now. */
export interface GuestStay {
  /** The business the stay is with: a business's site shows only its own. */
  organization_id: string
  stay: Omit<StayDetail, 'readiness'> & { agreement: import('~/shared/agreements').BookingAgreement | null; deposit: import('~/shared/deposits').BookingDeposit | null; available_actions: string[] }
  home: Omit<StayReservationHome, 'internal_name'>
  /** Null once the stay is cancelled, or for a stay not paid on the site. */
  cancellation: StayCancellationQuote | null
  cancellation_error?: 'confirmation_time'
  payment_processing: boolean
}

/**
 * The account's stay by its activity ID, its conversation's: the stay, its home and host, its payments and
 * agreement as one snapshot, in statements a caller can put in its own round trip.
 */
/** The account's stay by its activity ID, as statements. The account is an id, or the session's user as SQL; `read` takes the viewer the session names. */
export function prepareGuestStay(account: string | BatchQuery, activityId: string) {
  const now = new Date()
  const buyer = typeof account === 'string' ? { sql: '?', params: [account] } : { sql: account.query, params: account.params ?? [] }
  const organization = '(SELECT organization_id FROM guest_stay)'
  const stayId = '(SELECT id FROM guest_stay)'
  const home = prepareStayReservationHome({ organizationId: { sql: organization }, productId: { sql: '(SELECT product_id FROM guest_stay)' } })
  const paid = prepareOwnedPaidStay({ sql: organization, params: [] }, { sql: stayId, params: [] }, buyer)
  const agreement = agreementQueries({ booking: { sql: stayId, params: [] }, organization: { sql: organization, params: [] } }, true)
  // An empty owned-stay selection produces no outer row, so a timed booking never evaluates the stay facts.
  const merged = mergeStatements(null, [
    { query: 'SELECT organization_id, paid_online, payment_processing FROM guest_stay' },
    stayDetailSelection({ query: organization }, { query: stayId }, true),
    ...home.queries, ...paid.queries, ...agreement,
  ], [{
    query: `guest_stay AS MATERIALIZED (
      SELECT s.id, s.organization_id, s.product_id,
           EXISTS (SELECT 1 FROM payments WHERE organization_id = s.organization_id AND subject_type = 'booking' AND subject_id = s.id AND captured_amount > 0
             AND json_extract(price_snapshot_json, '$.rent_link') IS NOT 1) AS paid_online,
           CASE WHEN s.status='pending' AND ${stayRequestRespondBySql('s')} IS NOT NULL THEN NOT (${noStayRequestPaymentInFlightSql('r.id')}) ELSE 0 END AS payment_processing
      FROM conversations r JOIN bookings s ON s.id = r.booking_id AND s.organization_id = r.organization_id
      WHERE r.id = ? AND r.kind = 'booking' AND s.user_id = ${buyer.sql} AND r.user_id = s.user_id AND ${CURRENT_GUEST_SQL('r')}
        AND s.owner = 'app' AND s.product_session_id IS NULL)`,
    params: [now.toISOString(), activityId, ...buyer.params],
  }], ['guest_stay'])
  return { queries: [merged.query], read }

  async function read(env: CloudflareEnv, [snapshot]: D1Result[], viewer: { userId: string; verifiedEmail: string | null }): Promise<GuestStay> {
    if (!snapshot!.results.length) fail(404, 'STAY_NOT_FOUND', 'That stay is not in your account', 'booking_id')
    const [ownedRows, detailRows, ...rows] = merged.read(snapshot!)
    const buyerUserId = viewer.userId
    const homeRows = rows.slice(0, home.queries.length)
    const paidRows = rows.slice(home.queries.length, home.queries.length + paid.queries.length)
    const agreementRows = rows.slice(home.queries.length + paid.queries.length)
    const owned = ownedRows!.results[0] as { organization_id: string; paid_online: number; payment_processing: number }
    // Whether the home is cleaned is the team's, never the guest's.
    const { readiness: _readiness, ...stay } = stayDetailFrom({ organizationId: owned.organization_id, actorId: buyerUserId, manage: true }, detailRows!.results[0])
    if (stay.user_id !== buyerUserId || isChannelManagedStay(stay)) fail(404, 'STAY_NOT_FOUND', 'That stay is not in your account', 'booking_id')
    const confirmed = stay.status === 'confirmed'
    const showArrival = stayStillAhead(stay, now)
    const { internal_name: _internalName, ...house } = await home.read(env, homeRows, { showLocation: confirmed, showArrival })
    const paidStay = stay.status !== 'cancelled' && owned.paid_online === 1 && house.check_in_time !== null ? paid.read(paidRows) : null
    const missingConfirmation = Boolean(paidStay && (!paidStay.confirmed_at || !isValidInstant(paidStay.confirmed_at)))
    const cancellation = paidStay && !missingConfirmation ? guestStayCancellationQuote(paidStay.stay, paidStay.payments, paidStay.home, paidStay.confirmed_at, now.toISOString()) : null
    const { agreement, deposit } = await bookingAgreementFromRows(env, agreementRows, { ...viewer, canManage: false, guest: true }, null)
    const paymentProcessing = owned.payment_processing === 1
    // Actions offered to this buyer at this read; each write still checks its own current state.
    const availableActions = [
      ...(showArrival ? ['request_change'] : []),
      ...(!paymentProcessing && (showArrival || stay.request_status)
        ? [stay.request_status ? 'withdraw' : cancellation ? 'cancel' : 'contact_host_cancel'] : []),
      ...(stay.request_status === 'awaiting_payment' && (paymentProcessing || (stay.pay_by !== null && stay.pay_by > now.toISOString()))
        ? [paymentProcessing ? 'view_payment' : 'pay'] : []),
    ]
    return { organization_id: owned.organization_id, stay: { ...stay, private_notes: null, payments: stay.payments.map(entry => ({ ...entry, reference: null, note: null })), agreement, deposit, available_actions: availableActions }, home: house, cancellation, ...(missingConfirmation ? { cancellation_error: 'confirmation_time' as const } : {}), payment_processing: paymentProcessing }
  }
}

/**
 * The stay a guest's emailed link names and signs: theirs as the account that booked it holds it, without that
 * account's session. Null when the link names no stay.
 */
export async function readStayLink(env: CloudflareEnv, organizationId: string, activityId: string, tokenHash: string): Promise<{ userId: string; bookingId: string } | null> {
  const expected = await createReplayableReservationCancelToken(env.EMAIL_REPLY_SECRET, activityId)
  if (tokenHash !== await hashReservationCancelToken(expected.token)) return null
  const owner = await queryFirst<{ id: string; user_id: string | null; created_at: string }>(env.DB, "SELECT b.id, b.user_id, b.created_at FROM conversations c JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id WHERE c.organization_id = ? AND c.id = ? AND c.kind = 'booking' AND b.owner = 'app' AND b.product_session_id IS NULL", [organizationId, activityId])
  if (!owner?.user_id) return null
  // The link lasts as a booking's does, from when the stay was booked.
  if (Date.parse(owner.created_at) + TOKEN_TTL_DAYS * 86_400_000 <= Date.now()) throw new HTTPError({ statusCode: 410, statusMessage: 'This link has expired. Your stay is in your Blawby account once you create one with the email you booked with.' })
  return { userId: owner.user_id, bookingId: owner.id }
}

/** A confirmed stay the guest has not finished: they can still read its arrival guide, ask for a change or cancel it. */
function stayStillAhead(stay: Pick<Stay, 'status' | 'ongoing_rent' | 'actual_check_out_date' | 'ends_at' | 'check_out_date' | 'timezone'>, now: Date): boolean {
  return stay.status === 'confirmed' && ((stay.ongoing_rent && stay.actual_check_out_date === null) || (isBookingDay(stay.ends_at)
    ? localDateAt(now, stay.timezone) <= stay.check_out_date : now.getTime() < Date.parse(stay.ends_at)))
}

/** The account's stay by its activity ID, in its own round trip. */
export async function readGuestStay(env: CloudflareEnv, viewer: { userId: string; verifiedEmail: string | null }, activityId: string): Promise<GuestStay> {
  const plan = prepareGuestStay(viewer.userId, activityId)
  return plan.read(env, await executeBatch(env.DB, plan.queries, { operation: 'Read the guest stay' }), viewer)
}

/**
 * The guest cancels their own stay. The policy they booked under decides the
 * refund, which is queued in the same batch as the cancellation and sent to
 * Stripe after it; a retry of a cancelled stay sends a refund that did not go.
 */
export async function cancelStayAsGuest(db: DbClient, env: StayMutationEnv & CloudflareEnv, organizationId: string, stayId: string, buyerUserId: string, now = new Date().toISOString(), version?: number): Promise<{ stay: Stay; refund_minor: number }> {
  const owned = await ownedDirectStay(db, organizationId, stayId, buyerUserId)
  if (owned.respond_by && (owned.status === 'pending' || owned.cancellation_reason === 'guest_withdrew')) {
    if (owned.status === 'pending' && version !== undefined && version !== owned.version) {
      fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it. Reload and try again.', 'version')
    }
    const withdrawn = owned.status === 'pending' ? await cancelUnpaidStayRequest(db, env, organizationId, owned, now, buyerUserId)
      : await publishStayRequest(db, env, organizationId, owned.id)
    if (!withdrawn) fail(409, 'STAY_REQUEST_NOT_CANCELLABLE', 'This stay changed or its payment is processing.', 'booking_id')
    return { stay: withdrawn, refund_minor: 0 }
  }
  const { stay: initial, payments, home, confirmed_at } = await ownedPaidStay(db, organizationId, stayId, buyerUserId)
  const paymentIds = JSON.stringify(payments.map(entry => entry.id))
  let stay = initial
  let taskIds: string[] = []
  const key = `guest-cancelled-stay:${stayId}`
  if (stay.status !== 'cancelled') {
    if (version !== undefined && stay.version !== version) fail(409, 'STAY_VERSION_CONFLICT', 'This stay changed since you opened it; reload it and try again', 'version')
    if (!stayStillAhead(stay, new Date(now))) fail(409, 'STAY_NOT_CANCELLABLE', 'This stay can no longer be cancelled online. Contact the host.', 'booking_id')
    const quote = guestStayCancellationQuote(stay, payments, home, confirmed_at, now)
    const next = stay.version + 1
    const shares = guestStayRefundShares(payments, quote.refund_minor)
    // What the saving below would refuse anyway is refused before Stripe is changed.
    if (await queryFirst(db, "SELECT 1 FROM payment_refunds WHERE payment_id IN (SELECT value FROM json_each(?)) AND status IN ('queued','creating','pending','requires_action')", [paymentIds])) {
      fail(409, 'STAY_NOT_CANCELLABLE', 'This stay changed or a refund is already on its way. Reload it and try again.', 'booking_id')
    }
    await cancelMonthlyPayments(db, env, organizationId, stayId)
    const cancellation = await stayCancellationQueries(db, organizationId, stay, now, {
      reason: 'guest_cancelled', actorId: buyerUserId, metadata: { by: 'guest', refund_minor: quote.refund_minor },
      guard: { query: `version = ? AND user_id = ? AND owner = 'app' AND channel = 'direct' AND status <> 'cancelled' AND product_session_id IS NULL
          AND EXISTS (SELECT 1 FROM conversations r WHERE r.id=? AND r.booking_id=bookings.id AND r.organization_id=bookings.organization_id AND r.user_id=? AND ${CURRENT_GUEST_SQL('r')})
          AND NOT EXISTS (SELECT 1 FROM payment_refunds WHERE payment_id IN (SELECT value FROM json_each(?)) AND status IN ('queued','creating','pending','requires_action'))
          AND (SELECT COALESCE(SUM(captured_amount - refunded_amount), 0) || ':' || COUNT(*) FROM payments WHERE organization_id = bookings.organization_id AND subject_type = 'booking' AND subject_id = bookings.id AND captured_amount > 0) = ?`,
        // The refund was sized from these payments: a month captured or a refund completed since refuses the cancellation.
        params: [stay.version, buyerUserId, stay.conversation_id, buyerUserId, paymentIds, `${payments.reduce((sum, entry) => sum + entry.captured_amount - entry.refunded_amount, 0)}:${payments.length}`] },
    })
    const results = await executeTurnoverBatch(db, [
      ...cancellation.queries,
      ...shares.map(share => ({
        query: `INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_by, created_at, updated_at)
                SELECT ?, ?, ?, ?, 'requested_by_customer', 'queued', ?, ?, ? WHERE EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND status = 'cancelled' AND version = ?)
                ON CONFLICT(idempotency_key) DO NOTHING`,
        params: [crypto.randomUUID(), share.payment.id, `${key}:${share.payment.id}`, share.amount, buyerUserId, now, now, organizationId, stayId, next],
      })),
    ], { operation: 'Guest cancels stay' })
    taskIds = changedTaskIds(results)
    if (!versionChanged(results)) {
      const latest = await ownedPaidStay(db, organizationId, stayId, buyerUserId)
      if (latest.stay.status !== 'cancelled' || latest.payments[0]!.id !== payments[0]!.id) fail(409, 'STAY_NOT_CANCELLABLE', 'This stay changed or a refund is already on its way. Reload it and try again.', 'booking_id')
      stay = latest.stay
    }
  }
  if (stay.status === 'cancelled' && stay.cancellation_reason !== 'guest_cancelled') {
    fail(409, 'STAY_ALREADY_CANCELLED', 'This stay was already cancelled', 'booking_id')
  }
  const saved = stay.status === 'cancelled' ? stay : await storedStay(db, organizationId, stayId)
  // A refund of everything a payment still holds has no amount until Stripe answers.
  const refunds = await queryAll<{ payment_id: string; idempotency_key: string; amount: number | null; owed: number }>(db,
    `SELECT f.payment_id, f.idempotency_key, f.amount, COALESCE(f.amount, p.captured_amount - p.refunded_amount) AS owed FROM payment_refunds f
     JOIN payments p ON p.id = f.payment_id WHERE f.payment_id IN (SELECT value FROM json_each(?)) AND f.idempotency_key = ? || ':' || f.payment_id`, [paymentIds, key])
  // The stay is cancelled from here: the host, the guest and the channels learn it even if a Stripe call below fails.
  const owed = refunds.reduce((sum, refund) => sum + refund.owed, 0)
  await publishStayChange(env, organizationId, saved, [[saved.check_in_date, saved.check_out_date]], true, taskIds, false, owed)
  await cancelMonthlyPayments(db, env, organizationId, stayId)
  let refundMinor = 0
  for (const refund of refunds) {
    const refunded = await requirePayment(db, organizationId, refund.payment_id)
    const completed = await executeRefund(db, paymentsStripe(env, Boolean(refunded.livemode)), refunded, refund.amount, refund.idempotency_key, 'requested_by_customer', buyerUserId, env)
    const receipt = await queryFirst<{ amount: number; status: string; stripe_refund_id: string }>(db, 'SELECT amount, status, stripe_refund_id FROM payment_refunds WHERE payment_id = ? AND idempotency_key = ?', [refund.payment_id, refund.idempotency_key])
    if (!receipt || !Number.isSafeInteger(receipt.amount) || receipt.amount < 0 || receipt.status !== completed.status || receipt.stripe_refund_id !== completed.stripe_refund_id) throw new Error('The cancelled stay refund could not be verified')
    refundMinor += receipt.amount
  }
  return { stay: saved, refund_minor: refundMinor }
}

/** Record money the host received (or, negative, refunded) outside Stripe for a stay they took. */
interface StayPaymentFields {
  amount_minor: number
  method: StayPaymentMethod
  paid_on: string
  reference: string | null
  note: string | null
  period_start: string | null
}

/**
 * A payment the host records against a stay. `prefix` names the fields in
 * errors when the payment rides inside another body, as `payment.` does on a
 * create. A refund (a negative amount) is allowed only on its own.
 */
function stayPaymentFields(input: unknown, prefix: string, allowRefund: boolean): StayPaymentFields {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(422, 'INVALID_STAY_FIELD', `${prefix || 'payment'} must be an object`, prefix.replace(/\.$/, '') || 'payment')
  const body = input as Record<string, unknown>
  const amountMinor = amount(body.amount_minor, `${prefix}amount_minor`, allowRefund)
  if (amountMinor === 0) fail(422, 'INVALID_AMOUNT', `${prefix}amount_minor must not be zero`, `${prefix}amount_minor`)
  if (!STAY_PAYMENT_METHODS.includes(body.method as StayPaymentMethod)) fail(422, 'INVALID_STAY_FIELD', `${prefix}method must be one of ${STAY_PAYMENT_METHODS.join(', ')}`, `${prefix}method`)
  return {
    amount_minor: amountMinor, method: body.method as StayPaymentMethod, paid_on: date(body.paid_on, `${prefix}paid_on`),
    reference: optionalText(body.reference, `${prefix}reference`, 200), note: optionalText(body.note, `${prefix}note`, 1000),
    period_start: body.period_start === undefined || body.period_start === null ? null : date(body.period_start, `${prefix}period_start`),
  }
}

function stayPaymentInsert(access: StayAccess, stay: { id: string; currency: string; location_id: string | null }, payment: StayPaymentFields, key: string, now: string, entity: 'stay' | 'booking' = 'stay', purpose: 'payment' | OneTimeRentCategory = 'payment'): BatchQuery[] {
  const id = crypto.randomUUID()
  return [
    {
      query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, reference, note, purpose, period_start, idempotency_key, created_at, created_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [id, access.organizationId, stay.id, payment.amount_minor, stay.currency, payment.method, payment.paid_on, payment.reference, payment.note, purpose, payment.period_start, key, now, access.actorId],
    },
    organizationEventQuery({ organizationId: access.organizationId, locationId: stay.location_id, actorId: access.actorId, eventType: `${entity}.payment_recorded`, entityType: entity, entityId: stay.id, metadata: { payment_id: id, amount_minor: payment.amount_minor } }),
  ]
}

/** Marks a one-time request paid elsewhere: the receipt is for what was requested, never for rent. */
async function recordOneTimePayment(db: DbClient, env: CloudflareEnv, access: StayAccess, stay: StayDetail, input: Record<string, unknown>): Promise<{ stay: StayDetail; payment: StayPayment }> {
  const payment = stayPaymentFields(input, '', false)
  if (typeof input.payment_id !== 'string' || payment.period_start !== null || input.mark_as_paid !== undefined) fail(422, 'INVALID_STAY_FIELD', 'Name a one-time request or a month of rent, not both.', 'payment_id')
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : ''
  if (!key || key.length > 200) fail(422, 'INVALID_STAY_FIELD', 'idempotency_key must be 1 to 200 characters', 'idempotency_key')
  const recorded = async () => {
    const row = await queryFirst<StayPayment & { purpose: string }>(db, `SELECT id, booking_id, amount_minor, currency, method, paid_on, reference, note, period_start, created_at, created_by, purpose
      FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?`, [access.organizationId, key])
    if (!row) return null
    const { purpose, ...saved } = row
    if (saved.booking_id !== stay.id || !ONE_TIME_RENT_CATEGORIES.some(value => value === purpose) || saved.amount_minor !== payment.amount_minor || saved.method !== payment.method
      || saved.paid_on !== payment.paid_on || saved.reference !== payment.reference) fail(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency_key was already used for a different payment', 'idempotency_key')
    await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, location_id: stay.location_id, product_id: stay.product_id, booking_id: stay.id }, { version: stay.version })
    return { stay, payment: saved }
  }
  const earlier = await recorded()
  if (earlier) return earlier
  const request = await openOneTimeRequest(db, env, access.organizationId, stay.id, input.payment_id)
  if (!request) fail(404, 'PAYMENT_NOT_FOUND', 'That unpaid one-time request is not on this stay', 'payment_id')
  if (payment.amount_minor !== request.amount_minor) fail(422, 'INVALID_AMOUNT', 'Enter the full amount of this request.', 'amount_minor')
  await request.close()
  try {
    await executeBatch(db, [...request.removed, ...stayPaymentInsert(access, stay, { ...payment, note: payment.note ?? request.note }, key, new Date().toISOString(), 'stay', request.one_time_category)],
      { operation: 'Record one-time payment' })
  } catch (error) {
    if (error instanceof Error && error.message.includes('RENT_PAYMENT_CHANGED')) fail(409, 'PAYMENT_CHANGED', 'This request changed. Reload the stay and try again.', 'payment_id')
    throw error
  }
  const saved = await recorded()
  if (!saved) fail(409, 'PAYMENT_CHANGED', 'The payment was recorded but removed before readback. Reload the stay before another change.', 'payment_id', { committed: true, booking_id: stay.id })
  return saved
}

export async function recordStayPayment(db: DbClient, env: CloudflareEnv, access: StayAccess, stayId: string, input: Record<string, unknown>): Promise<{ stay: StayDetail; payment: StayPayment }> {
  requireManager(access)
  const { query, params } = stayDetailQuery(access, stayId)
  const row = await queryFirst<Record<string, unknown> & StayMoneyRow>(db, query, params)
  const stay = stayDetailFrom(access, row)
  if (isChannelManagedStay(stay)) channelOwned(stay, 'is paid through')
  if (stay.request_status) fail(409, 'STAY_REQUEST_PENDING', 'The guest pays for this stay online after approval.', 'booking_id')
  if (input.payment_id !== undefined) return recordOneTimePayment(db, env, access, stay, input)
  const payment = stayPaymentFields(input, '', true)
  // A receipt for one month names a month of this stay's own plan.
  if (payment.period_start !== null && !stay.installments?.some(period => period.period_start === payment.period_start)) {
    fail(422, 'INVALID_STAY_FIELD', 'period_start is not a month of this stay', 'period_start')
  }
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : ''
  if (!key || key.length > 200) fail(422, 'INVALID_STAY_FIELD', 'idempotency_key must be 1 to 200 characters', 'idempotency_key')
  // Read the exact recorded row by its durable key, never by its position in
  // payment history. A retry also finishes a failed dashboard publication.
  const replay = async () => {
    const existing = await queryFirst<StayPaymentFields & { id: string; booking_id: string }>(db,
      'SELECT id, booking_id, amount_minor, method, paid_on, reference, note, period_start FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?', [access.organizationId, key])
    if (!existing) return null
    if (existing.booking_id !== stayId || Object.entries(payment).some(([field, value]) => existing[field as keyof StayPaymentFields] !== value)) fail(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency_key was already used for a different payment', 'idempotency_key')
    await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, location_id: stay.location_id, product_id: stay.product_id, booking_id: stayId }, { version: stay.version })
    const updated = await getStay(db, access, stayId)
    const recorded = updated.payments.find(entry => entry.id === existing.id)
    if (!recorded) fail(409, 'PAYMENT_CHANGED', 'The payment was recorded but removed before readback. Reload the stay before another change.', 'payment_id', { committed: true, booking_id: stayId })
    return { stay: updated, payment: recorded }
  }
  // Money paid outside Stripe toward later months Stripe would charge leaves Stripe only the rest to collect; a retry finishes it.
  const settle = async (result: { stay: StayDetail; payment: StayPayment }) => {
    await settleMonthsOutside(db, env, access, result.stay, result.payment, `record:${result.payment.id}`)
    await refreshRentAutopay(db, env, access.organizationId, stayId, null)
    return result
  }
  const earlier = await replay()
  if (earlier) return settle(earlier)
  const markAsPaid = input.mark_as_paid === true
  if (markAsPaid) {
    const period = stay.installments?.find(entry => entry.period_start === payment.period_start)
    if (stay.status !== 'confirmed' || !period || payment.amount_minor <= 0 || payment.amount_minor > period.amount_minor - period.paid_minor) {
      fail(409, 'PAYMENT_CHANGED', 'Enter the amount received up to the unpaid rent for this period.', 'amount_minor')
    }
  }
  // The stay as this receipt leaves it: the month it pays, or the oldest months, closes on Today.
  const paid = stayDetailFrom(access, { ...row!, offline_payments_json: JSON.stringify([...JSON.parse(row!.offline_payments_json) as StayPayment[], { amount_minor: payment.amount_minor, period_start: payment.period_start }]) })
  const invoicePeriod = rentInvoicePeriod(stay, paid, payment.period_start)
  const outside = await monthsOutside(db, access, paid, payment)
  if (outside) await refuseProcessingInstallments(env, outside.payment, stayId, outside.months.map(month => month.period_start))
  await voidStayRentInvoices(db, env, access.organizationId, stayId, invoicePeriod)
  const now = new Date().toISOString()
  try {
    await executeBatch(db, [rentInvoicesClosed(access.organizationId, stayId, invoicePeriod),
      ...(markAsPaid ? [rentPaymentsUnchanged(access.organizationId, stayId, stay.version, row!.online_payments_json)] : []),
      ...stayPaymentInsert(access, stay, payment, key, now), receiptsAre(access.organizationId, stayId, paid.payments),
      ...stayPaymentTaskQueries({ organizationId: access.organizationId, stay: paid, money: paid, now })], { operation: 'Record stay payment' })
  } catch (error) {
    if (receiptsChanged(error) || (error instanceof Error && error.message.includes('RENT_PAYMENT_CHANGED'))) fail(409, 'PAYMENT_CHANGED', 'The payments changed. Reload the stay and record this payment again.', 'payment_id')
    if (/UNIQUE constraint failed: offline_payments\.organization_id, offline_payments\.idempotency_key/.test(error instanceof Error ? error.message : String(error))) {
      const concurrent = await replay()
      if (concurrent) return settle(concurrent)
    }
    throw error
  }
  const recorded = await replay()
  if (!recorded) fail(409, 'PAYMENT_CHANGED', 'The payment was recorded but removed before readback. Reload the stay before another change.', 'payment_id', { committed: true, booking_id: stayId })
  return settle(recorded)
}

/**
 * The balance of a session paid by a deposit (#2179), received by the host at
 * the session: recorded as a stay's outside receipt is, with the same fields,
 * row and Today task, against the booking's whole price.
 */
async function sessionMoney(db: DbClient, access: StayAccess, bookingId: string) {
  requireManager(access)
  const facts = await readStayMoney(db, access.organizationId, bookingId)
  const booking = await queryFirst<{ product_session_id: string | null; location_id: string | null; currency: string | null }>(db,
    'SELECT product_session_id, location_id, currency FROM bookings WHERE organization_id = ? AND id = ?', [access.organizationId, bookingId])
  if (!facts || !booking?.product_session_id || !booking.currency) fail(404, 'BOOKING_NOT_FOUND', 'That booking has no balance to record a payment against', 'booking_id')
  if (facts.status !== 'confirmed') fail(409, 'BOOKING_NOT_CONFIRMED', 'Only a confirmed booking takes payments', 'booking_id')
  return { facts, location_id: booking.location_id, currency: booking.currency }
}

export async function recordSessionPayment(db: DbClient, env: CloudflareEnv, access: StayAccess, bookingId: string, input: Record<string, unknown>): Promise<{ payment: StayPayment; currency: string; paid_minor: number; total_minor: number; payment_status: StayMoney['payment_status'] }> {
  const { facts, location_id: locationId, currency } = await sessionMoney(db, access, bookingId)
  const payment = stayPaymentFields(input, '', true)
  if (payment.period_start !== null) fail(422, 'INVALID_STAY_FIELD', 'A session’s balance is paid as a whole; leave period_start empty', 'period_start')
  if (input.payment_id !== undefined) fail(422, 'INVALID_STAY_FIELD', 'Only a lease has one-time requests; leave payment_id empty', 'payment_id')
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : ''
  if (!key || key.length > 200) fail(422, 'INVALID_STAY_FIELD', 'idempotency_key must be 1 to 200 characters', 'idempotency_key')
  const result = async (id: string) => {
    const after = await readStayMoney(db, access.organizationId, bookingId)
    const recorded = after && (JSON.parse(after.offline_payments_json) as StayPayment[]).find(entry => entry.id === id)
    if (!after || !recorded) fail(409, 'PAYMENT_CHANGED', 'The payment was recorded but removed before readback. Reload the booking before another change.', 'payment_id', { committed: true, booking_id: bookingId })
    await publishBusinessInvalidation(env, access.organizationId)
    const money = stayMoney(after, after)
    return { payment: recorded, currency, paid_minor: money.paid_minor, total_minor: after.total_minor, payment_status: money.payment_status }
  }
  const replay = async () => {
    const existing = await queryFirst<StayPaymentFields & { id: string; booking_id: string }>(db,
      'SELECT id, booking_id, amount_minor, method, paid_on, reference, note, period_start FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?', [access.organizationId, key])
    if (!existing) return null
    if (existing.booking_id !== bookingId || Object.entries(payment).some(([field, value]) => existing[field as keyof StayPaymentFields] !== value)) fail(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency_key was already used for a different payment', 'idempotency_key')
    return result(existing.id)
  }
  const earlier = await replay()
  if (earlier) return earlier
  const now = new Date().toISOString()
  // The receipts as this one leaves them: the batch stops if any other was recorded meanwhile.
  const receipts = [...JSON.parse(facts.offline_payments_json) as StayPayment[], { amount_minor: payment.amount_minor, period_start: null }]
  const inserted = stayPaymentInsert(access, { id: bookingId, currency, location_id: locationId }, payment, key, now, 'booking')
  try {
    await executeBatch(db, [...inserted, receiptsAre(access.organizationId, bookingId, receipts),
      // The balance this receipt pays closes on Today.
      ...stayMoneyTaskQueries(access.organizationId, { ...facts, offline_payments_json: JSON.stringify(receipts) }, now)], { operation: 'Record session payment' })
  } catch (error) {
    if (receiptsChanged(error)) fail(409, 'PAYMENT_CHANGED', 'Another payment was recorded on this booking at the same time. Reload the booking and record this payment again.', 'payment_id')
    if (/UNIQUE constraint failed: offline_payments\.organization_id, offline_payments\.idempotency_key/.test(error instanceof Error ? error.message : String(error))) {
      const concurrent = await replay()
      if (concurrent) return concurrent
    }
    throw error
  }
  return result(String(inserted[0]!.params![0]))
}

export async function deleteSessionPayment(db: DbClient, env: CloudflareEnv, access: StayAccess, bookingId: string, paymentId: string): Promise<{ currency: string; paid_minor: number; total_minor: number; payment_status: StayMoney['payment_status'] }> {
  const { facts, location_id: locationId, currency } = await sessionMoney(db, access, bookingId)
  const receipts = JSON.parse(facts.offline_payments_json) as StayPayment[]
  if (!receipts.some(payment => payment.id === paymentId)) fail(404, 'PAYMENT_NOT_FOUND', 'That payment is not on this booking')
  const without = { ...facts, offline_payments_json: JSON.stringify(receipts.filter(payment => payment.id !== paymentId)) }
  try {
    await executeBatch(db, [
      { query: 'DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ?', params: [access.organizationId, bookingId, paymentId] },
      organizationEventQuery({ organizationId: access.organizationId, locationId, actorId: access.actorId, eventType: 'booking.payment_deleted', entityType: 'booking', entityId: bookingId, metadata: { payment_id: paymentId }, onlyIfPreviousChangedOneRow: true }),
      receiptsAre(access.organizationId, bookingId, JSON.parse(without.offline_payments_json)),
      // What the receipt paid is owed again.
      ...stayMoneyTaskQueries(access.organizationId, without, new Date().toISOString()),
    ], { operation: 'Delete session payment' })
  } catch (error) {
    if (receiptsChanged(error)) fail(409, 'PAYMENT_CHANGED', 'The payments on this booking changed at the same time. Reload the booking and try again.', 'payment_id')
    throw error
  }
  await publishBusinessInvalidation(env, access.organizationId)
  const after = await readStayMoney(db, access.organizationId, bookingId)
  if (!after) fail(409, 'PAYMENT_CHANGED', 'The booking changed before it could be read back. Reload it.', 'booking_id')
  const money = stayMoney(after, after)
  return { currency, paid_minor: money.paid_minor, total_minor: after.total_minor, payment_status: money.payment_status }
}

/** Withdraws a one-time request the tenant has not paid, or removes the receipt of one marked paid by mistake. */
async function removeOneTimePayment(db: DbClient, env: CloudflareEnv, access: StayAccess, stay: StayDetail, paymentId: string): Promise<StayDetail> {
  const request = await openOneTimeRequest(db, env, access.organizationId, stay.id, paymentId)
  await request?.close()
  const event = (eventType: 'stay.payment_request_withdrawn' | 'stay.payment_deleted') => organizationEventQuery({ organizationId: access.organizationId, locationId: stay.location_id, actorId: access.actorId,
    eventType, entityType: 'stay', entityId: stay.id, metadata: { payment_id: paymentId }, onlyIfPreviousChangedOneRow: true })
  try {
    const results = await executeBatch(db, request ? [...request.removed, event('stay.payment_request_withdrawn')] : [
      { query: 'DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ? AND purpose IN (SELECT value FROM json_each(?))',
        params: [access.organizationId, stay.id, paymentId, JSON.stringify(ONE_TIME_RENT_CATEGORIES)] },
      event('stay.payment_deleted'),
    ], { operation: 'Remove one-time payment' })
    if (!request && !results[0]?.meta.changes) fail(404, 'PAYMENT_NOT_FOUND', 'That payment is not on this stay')
  } catch (error) {
    if (error instanceof Error && error.message.includes('RENT_PAYMENT_CHANGED')) fail(409, 'PAYMENT_CHANGED', 'This request changed. Reload the stay and try again.', 'payment_id')
    throw error
  }
  await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, location_id: stay.location_id, product_id: stay.product_id, booking_id: stay.id }, { version: stay.version })
  return stay
}

export async function deleteStayPayment(db: DbClient, env: CloudflareEnv, access: StayAccess, stayId: string, paymentId: string): Promise<StayDetail> {
  requireManager(access)
  const { query, params } = stayDetailQuery(access, stayId)
  const row = await queryFirst<Record<string, unknown> & { offline_payments_json?: string }>(db, query, params)
  const stay = stayDetailFrom(access, row)
  const removed = stay.payments.find(payment => payment.id === paymentId)
  if (!removed) return removeOneTimePayment(db, env, access, stay, paymentId)
  // Stripe is told first, from the ledger as it will be without this receipt, so a failure leaves the receipt
  // in place and the same delete retries the same Stripe writes; the delete commits only once Stripe holds the month.
  const without = stayDetailFrom(access, { ...row!, offline_payments_json: JSON.stringify((JSON.parse(row!.offline_payments_json!) as StayPayment[]).filter(payment => payment.id !== paymentId)) })
  const invoicePeriod = rentInvoicePeriod(stay, without, removed.period_start)
  await voidStayRentInvoices(db, env, access.organizationId, stayId, invoicePeriod)
  await settleMonthsOutside(db, env, access, without, removed, `delete:${paymentId}`)
  try {
    await executeBatch(db, [
      rentInvoicesClosed(access.organizationId, stayId, invoicePeriod),
      { query: 'DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ?', params: [access.organizationId, stayId, paymentId] },
      organizationEventQuery({ organizationId: access.organizationId, locationId: stay.location_id, actorId: access.actorId, eventType: 'stay.payment_deleted', entityType: 'stay', entityId: stayId, metadata: { payment_id: paymentId }, onlyIfPreviousChangedOneRow: true }),
      receiptsAre(access.organizationId, stayId, without.payments),
      // What the receipt paid is owed again.
      ...stayPaymentTaskQueries({ organizationId: access.organizationId, stay: without, money: without, now: new Date().toISOString() }),
    ], { operation: 'Delete stay payment' })
  } catch (error) {
    if (receiptsChanged(error)) fail(409, 'PAYMENT_CHANGED', 'The payments on this stay changed at the same time. Reload the stay and try again.', 'payment_id')
    throw error
  }
  await refreshRentAutopay(db, env, access.organizationId, stayId, invoicePeriod)
  await publishStayInvalidation(env, { type: 'stay.changed', organization_id: access.organizationId, location_id: stay.location_id, product_id: stay.product_id, booking_id: stayId }, { version: stay.version })
  return getStay(db, access, stayId)
}

/** Request money from the guest of a stay the business entered, by the people who may record its payments. */
export async function requestStayMoney(db: DbClient, env: CloudflareEnv, access: StayAccess, stayId: string, input: Record<string, unknown>) {
  requireManager(access)
  const stay = await getStay(db, access, stayId)
  if (isChannelManagedStay(stay)) channelOwned(stay, 'is paid through')
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : ''
  if (!key || key.length > 200) fail(422, 'INVALID_STAY_FIELD', 'idempotency_key must be 1 to 200 characters', 'idempotency_key')
  const { note, amount_minor: amount, one_time_category: category } = input
  if (category !== undefined && !ONE_TIME_RENT_CATEGORIES.some(value => value === category)) fail(422, 'INVALID_STAY_FIELD', 'Choose what this payment is for.', 'one_time_category')
  const noteLimit = category ? ONE_TIME_RENT_NOTE_LENGTH : 1000
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > noteLimit)) fail(422, 'INVALID_STAY_FIELD', `Use up to ${noteLimit} characters for the note.`, 'note')
  if (amount !== undefined && !Number.isSafeInteger(amount)) fail(422, 'INVALID_STAY_FIELD', 'amount_minor must be a whole amount in minor units', 'amount_minor')
  return sendMoneyRequest(db, env, { organizationId: access.organizationId, bookingId: stay.id, idempotencyKey: key, actorUserId: access.actorId,
    amountMinor: amount as number | undefined, oneTimeCategory: category as OneTimeRentCategory | undefined, note: (note as string | null | undefined)?.trim() })
}

function rentInvoicePeriod(before: StayDetail, after: StayDetail, period: string | null) {
  if (!period || after.installments?.some((entry, index) =>
    entry.period_start !== period && entry.paid_minor !== before.installments?.[index]?.paid_minor)) return null
  return period
}

/**
 * After an outside receipt is recorded or removed, each later month it bears
 * on (the one it names, or every later month for one recorded for the whole
 * stay) has Stripe collect exactly what the month still owes. A cancelled stay
 * collects nothing more. `change` names the receipt change, so a retry of it
 * repeats Stripe's own idempotent writes and a later change makes new ones.
 */
async function settleMonthsOutside(db: DbClient, env: CloudflareEnv, access: StayAccess, stay: StayDetail, receipt: Pick<StayPayment, 'period_start'>, change: string) {
  const outside = await monthsOutside(db, access, stay, receipt)
  if (outside) for (const month of outside.months) await settleInstallmentOutside(env, outside.payment, stay.id, month.period_start, month.amount_minor - month.paid_minor, change)
}

/** The later months of a stay paid at checkout that a receipt bears on, with the payment Stripe collects them through. */
async function monthsOutside(db: DbClient, access: StayAccess, stay: StayDetail, receipt: Pick<StayPayment, 'period_start'>) {
  const checkout = stay.online_payments[0]
  if (!checkout || !stay.installments || stay.status === 'cancelled') return null
  const months = stay.installments.slice(1).filter(period => receipt.period_start === null || period.period_start === receipt.period_start)
  return months.length ? { months, payment: await requirePayment(db, access.organizationId, checkout.payment_id) } : null
}

/**
 * Set the host's rules for a run of nights. A field left out keeps each
 * night's current value; `price_minor: null` returns a night to the base
 * price. `reset: true` removes every override in the range instead.
 */
/** A home and the nights one write sets at it, as its statements read them from their one bound list. */
function nightHome(home: StayHomeCore, dates: readonly string[], metadata: Record<string, unknown>, more: Record<string, unknown> = {}) {
  return {
    ...seasonalPriceHome(home), location_id: home.location_id, updated_at: home.updated_at, unit_id: home.unit_id ?? null, dates, metadata, audit_id: crypto.randomUUID(),
    defaults: { currency: home.currency, base_price_minor: home.base_price_minor, min_nights: home.min_nights, cancellation_policy: home.cancellation_policy, calendar_rules: home.calendar_rules }, ...more,
  }
}

/** Both snapshots execute inside the calendar write's D1 batch, so concurrent writes cannot contaminate the evidence. `homes` is a list of nightHome. */
function nightAudit(homes: string, access: StayAccess, eventType: 'stay.nights_changed' | 'stay.nights_imported') {
  const snapshot = `(SELECT json_object('defaults', json_extract(home.value, '$.defaults'), 'nights', json_group_array(json_object(
      'date', d.value, 'override', CASE WHEN n.date IS NULL THEN NULL ELSE json_object(
        'closed', n.closed, 'price_minor', ${stayNightPriceSql(stayNightVariantSql('n.organization_id', 'n.product_id'))}, 'min_stay_arrival', n.min_stay_arrival,
        'max_stay', n.max_stay, 'cancellation_policy', n.cancellation_policy, 'closed_to_arrival', n.closed_to_arrival, 'closed_to_departure', n.closed_to_departure,
        'seasonal_rule_id', n.seasonal_rule_id, 'source', n.source, 'updated_at', n.updated_at, 'updated_by', n.updated_by) END)))
      FROM json_each(home.value, '$.dates') d LEFT JOIN product_nights n ON n.product_id = json_extract(home.value, '$.product_id') AND n.date = d.value)`
  return {
    before: organizationEventQuery({ organizationId: access.organizationId, actorId: access.actorId === 'system' ? undefined : access.actorId, eventType, entityType: 'product', context: access.audit,
      rows: { source: { query: 'SELECT value FROM json_each(?)', params: [homes] }, id: "json_extract(home.value, '$.audit_id')", locationId: "json_extract(home.value, '$.location_id')", entityId: "json_extract(home.value, '$.product_id')",
        metadata: "json_extract(home.value, '$.metadata')", alias: 'home', afterState: "'null'",
        beforeState: eventType === 'stay.nights_imported' ? `json_set(${snapshot}, '$.received_nights', json_extract(home.value, '$.received_nights'))` : snapshot } }),
    after: { query: `UPDATE activity_entries SET payload_json = json_set(payload_json, '$.afterState', json(${snapshot})) FROM json_each(?) home WHERE activity_entries.id = json_extract(home.value, '$.audit_id')`, params: [homes] },
  }
}

/** A price change and stay rules the business names once and puts on dates at any of its homes. */
export interface SeasonalRule extends StayRestrictedWeekdays {
  id: string
  name: string
  /** Whole percent of the listing's own price for the night; null keeps the price the night has. */
  price_change_percent: number | null
  min_nights: number | null
  /** Monday first; -1 where that check-in day takes min_nights. */
  day_of_week_min_nights: number[] | null
  max_nights: number | null
}

export function seasonalRulesQuery(organization: BatchQuery): BatchQuery {
  return { query: `SELECT id, name, price_change_percent, min_nights, day_of_week_min_nights, max_nights, restricted_checkin_weekdays, restricted_checkout_weekdays
    FROM seasonal_rules WHERE organization_id = ${organization.query} ORDER BY name COLLATE NOCASE, id`, params: organization.params }
}

export function seasonalRulesFrom(result: { results: unknown[] } | undefined): SeasonalRule[] {
  return ((result?.results ?? []) as Array<Omit<SeasonalRule, 'day_of_week_min_nights' | keyof StayRestrictedWeekdays> & Record<'day_of_week_min_nights' | keyof StayRestrictedWeekdays, string | null>>)
    .map(row => ({ ...row, day_of_week_min_nights: row.day_of_week_min_nights === null ? null : JSON.parse(row.day_of_week_min_nights) as number[], ...readStayRestrictedWeekdays(row) }))
}

type StayNightInput = Record<string, unknown> & { product_id: string; from: unknown; to: unknown }
type StayNightWriteOptions = { requireUnbooked: boolean; requireCurrentOrFuture?: boolean; respectWeeklyRules?: true
  /** The rule being saved or deleted, whose nights these are: `writes` change it once every home's nights have let go of it as it was, and before they take it as it is now. */
  seasonalRule?: { rule: SeasonalRule | null; writes: BatchQuery[] } }

/** Read settings and offers once for the selection. Decode each home in edit order after its write grant is checked. */
async function readNightEditHomes(db: DbClient, access: StayAccess, inputs: StayNightInput[]) {
  const scope = visibleHomes(access)
  const selected = { query: `SELECT c.product_id FROM product_stay_configs c
    WHERE c.organization_id = ? AND c.product_id IN (SELECT value FROM json_each(?)) AND ${scope.sql}`,
  params: [access.organizationId, d1JsonStringSet(inputs.map(input => input.product_id)), ...scope.params] }
  const ruleIds = [...new Set(inputs.flatMap(input => typeof input.seasonal_rule_id === 'string' ? [input.seasonal_rule_id] : []))]
  const [rows, prices, ruleRows] = await executeBatch(db, [...stayHomeQueries({ query: '?', params: [access.organizationId] }, selected, { sql: '1', params: [] }),
    ...ruleIds.length ? [seasonalRulesQuery({ query: '?', params: [access.organizationId] })] : []], { operation: 'Read homes for night edits' })
  const rules = new Map(seasonalRulesFrom(ruleRows).map(rule => [rule.id, rule]))
  const homes = new Map((rows!.results as Record<string, unknown>[]).map(row => [row.product_id, row]))
  const decode = stayHomeDecoder(prices!, stayHomeDetailsFrom)
  const homeFor = (id: string) => {
    const row = homes.get(id)
    if (!row) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
    return decode(row)
  }
  return { homeFor, rules }
}

/** What a home's seasonal prices are worked out from: the listing's own nightly price on each weekday, Sunday first. */
export function seasonalPriceHome(home: Pick<StayHomeCore, 'product_id' | 'variant_id' | 'min_nights' | 'base_price_minor' | 'currency' | 'calendar_rules'>) {
  // 2024-01-07 is a Sunday, the first of strftime's weekdays.
  return { product_id: home.product_id, variant_id: home.variant_id, currency: home.currency,
    listed: Array.from({ length: 7 }, (_, weekday) => resolveStayNightPolicy(home, addLocalDays('2024-01-07', weekday)).price_minor) }
}

/**
 * The nightly prices of the nights the homes' seasonal rules change the price of: the listing's own price for that date, moved by the rule's percent.
 * Written when a rule is put on nights, each home's `dates`, and again from a date on when the listing's price they are worked out from changes.
 */
export function seasonalNightPricesQuery(homes: string, { organizationId, actorId, now, from }: { organizationId: string; actorId: string; now: string; from?: string }): BatchQuery {
  const home = (field: string) => `json_extract(home.value, '$.${field}')`
  return {
    query: `INSERT INTO prices (id, organization_id, product_variant_id, stay_date, currency, unit_amount, source, created_at, updated_at, created_by, updated_by)
      SELECT lower(hex(randomblob(16))), n.organization_id, ${home('variant_id')}, n.date, ${home('currency')},
        (json_extract(home.value, '$.listed[' || strftime('%w', n.date) || ']') * (100 + r.price_change_percent) + 50) / 100, 'host', ?, ?, ?, ?
      FROM json_each(?) home ${from === undefined ? `CROSS JOIN json_each(home.value, '$.dates') d` : ''}
      CROSS JOIN product_nights n ON n.organization_id = ? AND n.product_id = ${home('product_id')} AND ${from === undefined ? 'n.date = d.value' : 'n.date >= ?'}
      JOIN seasonal_rules r ON r.id = n.seasonal_rule_id
      WHERE r.price_change_percent IS NOT NULL
      ON CONFLICT (product_variant_id, stay_date) DO UPDATE SET unit_amount = excluded.unit_amount, currency = excluded.currency,
        source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    params: [now, now, actorId, actorId, homes, organizationId, ...from === undefined ? [] : [from]],
  }
}

/** One home's nights and the change asked of them, validated. Null when the weekly rule leaves none of them to edit. */
function readNightEdit(access: Extract<StayAccess, { manage: true }>, input: StayNightInput, { homeFor, rules }: { homeFor: (id: string) => StayHomeCore; rules: ReadonlyMap<string, SeasonalRule> }, options?: StayNightWriteOptions) {
  if (access.operationalOnly && ('price_minor' in input || 'price_change_percent' in input || 'cancellation_policy' in input || 'seasonal_rule_id' in input || input.reset === true)) {
    fail(403, 'STAY_ROLE_REQUIRED', 'Only workspace owners and admins can change prices')
  }
  const unknown = Object.keys(input).find(key => !['organization_id', 'product_id', 'location_id', 'from', 'to', 'weekdays', 'exclude_dates', 'reset', 'closed', 'price_minor', 'price_change_percent', 'cancellation_policy', 'min_stay_arrival', 'max_stay', 'closed_to_arrival', 'closed_to_departure', 'seasonal_rule_id'].includes(key))
  if (unknown) fail(422, 'INVALID_STAY_FIELD', `${unknown} is not a night setting`, unknown)
  const { from, to } = range(input, STAY_CALENDAR_DAYS)
  // Weekdays narrow [from, to) to the nights falling on them, 0 Sunday to 6 Saturday.
  let weekdays: number[] | null = null
  if (input.weekdays !== undefined) {
    if (!Array.isArray(input.weekdays) || !input.weekdays.length || input.weekdays.some(day => typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) || new Set(input.weekdays).size !== input.weekdays.length) {
      fail(422, 'INVALID_STAY_FIELD', 'weekdays must list distinct whole numbers from 0 (Sunday) to 6 (Saturday)', 'weekdays')
    }
    weekdays = input.weekdays as number[]
  }
  // Nights the editor left out because they were booked when it opened; a night booked after that still fails the write.
  if (input.exclude_dates !== undefined && (!Array.isArray(input.exclude_dates) || !input.exclude_dates.every(day => typeof day === 'string' && isValidCalendarDate(day)))) {
    fail(422, 'INVALID_STAY_FIELD', 'exclude_dates must list calendar dates', 'exclude_dates')
  }
  const excluded = new Set<string>((input.exclude_dates as string[] | undefined) ?? [])
  let dates = Array.from({ length: days(from, to) }, (_, offset) => addLocalDays(from, offset)).filter(night => !excluded.has(night) && (!weekdays || weekdays.includes(stayWeekday(night))))
  if (!dates.length) fail(422, 'INVALID_STAY_FIELD', 'No night in this range falls on the chosen weekdays', 'weekdays')
  const home = homeFor(input.product_id)
  if (input.location_id !== undefined && input.location_id !== home.location_id) {
    fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not at this location', 'location_id')
  }
  const patch: Record<string, number | StayNightCancellationPolicy | null> = {}
  if (input.cancellation_policy !== undefined) {
    const policy = input.cancellation_policy as StayNightCancellationPolicy | null
    if (policy !== null && !STAY_NIGHT_CANCELLATION_POLICIES.includes(policy)) {
      fail(422, 'INVALID_STAY_FIELD', 'Choose a cancellation policy for the selected nights', 'cancellation_policy')
    }
    patch.cancellation_policy = policy
  }
  if (input.closed !== undefined) { if (typeof input.closed !== 'boolean') fail(422, 'INVALID_STAY_FIELD', 'closed must be true or false', 'closed'); patch.closed = input.closed ? 1 : 0 }
  const price = input.price_minor === undefined || input.price_minor === null ? input.price_minor : amount(input.price_minor, 'price_minor')
  let percent: number | null = null
  if (input.price_change_percent !== undefined) {
    if (input.price_minor !== undefined) fail(422, 'INVALID_STAY_FIELD', 'Set a nightly price or change it by a percent, not both', 'price_change_percent')
    percent = count(input.price_change_percent, 'price_change_percent', -NIGHT_PRICE_CHANGE_PERCENT, NIGHT_PRICE_CHANGE_PERCENT)
    if (percent === 0) fail(422, 'INVALID_STAY_FIELD', 'price_change_percent must change the price', 'price_change_percent')
  }
  for (const field of ['min_stay_arrival', 'max_stay'] as const) {
    if (input[field] !== undefined) patch[field] = input[field] === null ? null : count(input[field], field, 1, MAX_STAY_NIGHTS)
  }
  const endpointColumns = ['closed_to_arrival', 'closed_to_departure'] as const
  for (const field of endpointColumns) {
    if (input[field] !== undefined) { if (typeof input[field] !== 'boolean') fail(422, 'INVALID_STAY_FIELD', `${field} must be true or false`, field); patch[field] = input[field] ? 1 : 0 }
  }
  const seasonal = input.seasonal_rule_id !== undefined
  if (seasonal && (Object.keys(patch).length > 0 || price !== undefined || percent !== null)) fail(422, 'INVALID_STAY_FIELD', 'seasonal_rule_id sets the nights’ price and stay rules; send it without other night settings', 'seasonal_rule_id')
  const rule = input.seasonal_rule_id === null || !seasonal ? null : options?.seasonalRule?.rule ?? rules.get(input.seasonal_rule_id as string) ?? fail(404, 'SEASONAL_RULE_NOT_FOUND', 'That seasonal rule was not found', 'seasonal_rule_id')
  if (rule && rule.price_change_percent !== null && home.base_price_minor === null) fail(422, 'STAY_PRICE_MISSING', `Set a nightly price for ${home.internal_name} before using a seasonal rule that changes it`, 'seasonal_rule_id')
  const reset = input.reset === true
  if (reset === (seasonal || Object.keys(patch).length > 0 || price !== undefined || percent !== null)) fail(422, 'INVALID_STAY_FIELD', reset ? 'reset cannot be combined with night settings' : 'Name at least one night setting to change, or reset')
  // The dashboard only edits endpoint flags on nights the weekly rule leaves open.
  const scoped = options?.respectWeeklyRules ? endpointColumns.filter(field => patch[field] !== undefined) : []
  if (scoped.length && scoped.length === Object.keys(patch).length && price === undefined && percent === null) {
    dates = dates.filter(night => scoped.some(field => !home[STAY_ENDPOINT_RULES[field]].includes(stayWeekday(night))))
    if (!dates.length) return null
  }
  if (options?.requireCurrentOrFuture && dates[0]! < homeToday(home.timezone)) {
    fail(422, 'STAY_NIGHT_IN_PAST', 'Choose today or a future night in the home’s timezone', 'from')
  }
  return { access, home, dates, from, to, weekdays, change: { patch, price, percent, rule: rule?.id ?? null, seasonal, reset, scoped } }
}
type NightEdit = NonNullable<ReturnType<typeof readNightEdit>>

/** The most nights one statement's bound list names. */
const NIGHTS_PER_WRITE = 100_000

/** The homes one change is written to at once: a home's nights in several ranges are one list, and one statement of each kind writes every home's. */
function nightWrites(edits: readonly NightEdit[]): NightEdit[][] {
  return [...Map.groupBy(edits, edit => JSON.stringify([edit.change, edit.weekdays])).values()].flatMap(same => {
    const writes: NightEdit[][] = []
    let nights = 0
    for (const [first, ...others] of Map.groupBy(same, edit => edit.home.product_id).values()) {
      const dates = others.length ? [...new Set([first!, ...others].flatMap(edit => edit.dates))].sort() : first!.dates
      if (!writes.length || nights + dates.length > NIGHTS_PER_WRITE) { writes.push([]); nights = 0 }
      nights += dates.length
      writes.at(-1)!.push({ ...first!, dates, from: others.reduce((from, edit) => edit.from < from ? edit.from : from, first!.from), to: others.reduce((to, edit) => edit.to > to ? edit.to : to, first!.to) })
    }
    return writes
  })
}

/** One change at the nights of every home it is made to, ready to commit: its statements, refusals and completion. */
async function prepareStayNights(db: DbClient, env: StayMutationEnv, access: StayAccess, edits: readonly NightEdit[], options?: StayNightWriteOptions) {
  const { patch, price, percent, rule, seasonal, reset, scoped } = edits[0]!.change
  const shareUnit = reset || patch.closed !== undefined
  // Homes of a unit share availability, so a block is the unit's: opening or resetting a night opens it on every home of the unit.
  const unitOpening = (reset || patch.closed === 0) && edits.some(({ home }) => home.unit_id)
  // A percent moves each night's own current price: its set price, read and changed in the one
  // statement so two changes at once both land, or the listing's for that date when it has none.
  if (percent !== null) {
    const homes = edits.map(edit => edit.home)
    const from = edits.map(edit => edit.from).sort()[0]!, to = edits.map(edit => edit.to).sort().at(-1)!
    for (const [index, nights] of (await homesNights(db, access.organizationId, homes, from, to)).entries()) {
      const dates = new Set(edits[index]!.dates)
      for (const night of nights) {
        if (!dates.has(night.date)) continue
        if (night.price_minor === null) fail(422, 'STAY_PRICE_MISSING', `${night.date} has no price to change; set a nightly price instead`, 'price_change_percent')
        if (changeNightPrice(night.price_minor, percent) > Number.MAX_SAFE_INTEGER) fail(422, 'INVALID_AMOUNT', `${night.date}'s price would be too large`, 'price_change_percent')
      }
    }
  }
  const instant = new Date()
  const now = instant.toISOString()
  const columns = Object.keys(patch)
  const priced = price !== undefined || percent !== null
  const touchesChannel = reset || seasonal || priced || columns.some(column => column !== 'cancellation_policy')
  if (touchesChannel) for (const { home } of edits) await requireChannelPush(db, env, access.organizationId, home.product_id)
  const written = [...columns, ...(priced ? ['price_minor'] : []), ...(seasonal ? ['seasonal_rule_id'] : [])]
  // A price or stay rule set on the night itself takes it out of its season; a block and a cancellation policy are not the season's.
  const leavesSeason = written.some(field => field !== 'closed' && field !== 'cancellation_policy')
  // Leaving a season also gives up the price it set, which only they may change.
  if (leavesSeason && edits.some(({ access }) => access.operationalOnly) && await queryFirst(db, `SELECT 1 FROM json_each(?) home JOIN product_nights n ON n.organization_id = ? AND n.product_id = json_extract(home.value, '$[0]')
    AND n.date IN (SELECT value FROM json_each(home.value, '$[1]')) JOIN seasonal_rules r ON r.id = n.seasonal_rule_id AND r.price_change_percent IS NOT NULL LIMIT 1`,
  [d1JsonValue(edits.map(({ home, dates }) => [home.product_id, dates])), access.organizationId])) {
    fail(403, 'STAY_ROLE_REQUIRED', 'A season sets the price of these nights, and changing them takes them out of it. Only workspace owners and admins can change prices')
  }
  const homes = d1JsonValue(edits.map(({ home, dates, from, to, weekdays }) => nightHome(home, dates, {
    from, to, reset, fields: written.join(','), settings: { ...patch, ...(price === undefined ? {} : { price_minor: price }), ...(seasonal ? { seasonal_rule_id: rule } : {}) },
    ...(weekdays ? { weekdays: weekdays.join(',') } : {}), ...(percent === null ? {} : { price_change_percent: percent }),
  })))
  const audit = nightAudit(homes, access, 'stay.nights_changed')
  // Every statement names its nights as one list: each home's, a night a row.
  const field = (name: string) => `json_extract(home.value, '$.${name}')`
  const nights = (...fields: string[]) => `(SELECT ${['product_id', ...fields].map(name => `${field(name)} AS ${name}`).join(', ')}, d.value AS date FROM json_each(?) home CROSS JOIN json_each(home.value, '$.dates') d)`
  const chosenNights = `organization_id = ? AND (product_id, date) IN (SELECT product_id, date FROM ${nights()})`
  const chosenPrices = `organization_id = ? AND (product_variant_id, stay_date) IN (SELECT variant_id, date FROM ${nights('variant_id')})`
  const chosen = [access.organizationId, homes]
  // Night prices use the listing defaults, and availability edits use the unit read above.
  const listingGuard = {
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(?) home WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.organization_id = ? AND p.id = ${field('product_id')} AND p.updated_at = ${field('updated_at')}
      AND (? = 0 OR EXISTS (SELECT 1 FROM product_stay_configs c
        WHERE c.organization_id = p.organization_id AND c.product_id = p.id AND c.unit_id IS ${field('unit_id')}))))
      THEN json_extract('{}', 'STAY_NIGHT_LISTING_CHANGED') END`,
    params: [homes, access.organizationId, Number(shareUnit)],
  }
  // The nights of the other homes sharing a chosen home's unit that a block closes, whichever home it was made at.
  const siblingBlocks = `FROM ${nights()} night
    JOIN product_stay_configs own ON own.organization_id = ? AND own.product_id = night.product_id
    JOIN product_stay_configs peer ON peer.organization_id = own.organization_id AND peer.unit_id = own.unit_id AND peer.product_id <> own.product_id
    JOIN products peer_home ON peer_home.organization_id = peer.organization_id AND peer_home.id = peer.product_id AND ${presentProductSql('peer_home')}
    JOIN product_nights n ON n.product_id = peer.product_id AND n.date = night.date AND n.closed = 1 AND (n.source = 'host' OR n.closed_for_reservation = 0)`
  // Opening a night another home of the unit blocked changes that home too, which needs access to every home of the unit.
  const siblingClosed = unitOpening ? await queryAll<{ product_id: string }>(db, `SELECT DISTINCT night.product_id ${siblingBlocks}`, [homes, access.organizationId]) : []
  if (siblingClosed.length) await requireUnitManage(db, access, siblingClosed.map(row => row.product_id), 'closed')
  const prices: BatchQuery[] = []
  if (reset || price === null) prices.push({ query: `DELETE FROM prices WHERE ${chosenPrices}`, params: chosen })
  else if (priced) prices.push({
    query: `INSERT INTO prices (id, organization_id, product_variant_id, stay_date, currency, unit_amount, source, created_at, updated_at, created_by, updated_by)
      SELECT lower(hex(randomblob(16))), ?, night.variant_id, night.date, night.currency, ${percent === null ? '?'
        : `(COALESCE(p.unit_amount, json_extract(night.listed, '$[' || strftime('%w', night.date) || ']')) * (100 + CAST(? AS INTEGER)) + 50) / 100`}, 'host', ?, ?, ?, ?
      FROM ${nights('variant_id', 'currency', ...percent === null ? [] : ['listed'])} night${percent === null ? '' : ' LEFT JOIN prices p ON p.product_variant_id = night.variant_id AND p.stay_date = night.date'}
      WHERE true ON CONFLICT (product_variant_id, stay_date) DO UPDATE SET unit_amount = excluded.unit_amount, currency = excluded.currency,
        source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    params: [access.organizationId, percent ?? price, now, now, access.actorId, access.actorId, homes],
  })
  if (percent !== null) prices.push({
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM prices WHERE ${chosenPrices} AND unit_amount > 9007199254740991) THEN json('Night price too large') ELSE NULL END`,
    params: chosen,
  })
  // Nights let go of the season they are in as a whole: its stay rules, and its price where it changed one and this write does not set another.
  const releaseSeason: BatchQuery[] = seasonal || leavesSeason ? [...priced ? [] : [{
    query: `DELETE FROM prices WHERE organization_id = ? AND (product_variant_id, stay_date) IN (SELECT night.variant_id, night.date FROM ${nights('variant_id')} night
      JOIN product_nights n ON n.product_id = night.product_id AND n.date = night.date JOIN seasonal_rules r ON r.id = n.seasonal_rule_id AND r.price_change_percent IS NOT NULL)`,
    params: chosen,
  }], {
    query: `UPDATE product_nights SET seasonal_rule_id = NULL, min_stay_arrival = NULL, max_stay = NULL, closed_to_arrival = 0, closed_to_departure = 0, updated_at = ?, updated_by = ?
      WHERE ${chosenNights} AND seasonal_rule_id IS NOT NULL`,
    params: [now, access.actorId, ...chosen],
  }] : []
  const takeSeason: BatchQuery[] = rule ? [{
    query: `INSERT INTO product_nights (organization_id, product_id, date, source, updated_at, updated_by, seasonal_rule_id, min_stay_arrival, max_stay, closed_to_arrival, closed_to_departure)
      SELECT r.organization_id, night.product_id, night.date, 'host', ?, ?, r.id,
        COALESCE(NULLIF(json_extract(r.day_of_week_min_nights, '$[' || ((strftime('%w', night.date) + 6) % 7) || ']'), -1), r.min_nights), r.max_nights,
        EXISTS (SELECT 1 FROM json_each(r.restricted_checkin_weekdays) WHERE value = CAST(strftime('%w', night.date) AS INTEGER)),
        EXISTS (SELECT 1 FROM json_each(r.restricted_checkout_weekdays) WHERE value = CAST(strftime('%w', night.date) AS INTEGER))
      FROM ${nights()} night JOIN seasonal_rules r ON r.organization_id = ? AND r.id = ?
      WHERE true ON CONFLICT (product_id, date) DO UPDATE SET source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by,
        seasonal_rule_id = excluded.seasonal_rule_id, min_stay_arrival = excluded.min_stay_arrival, max_stay = excluded.max_stay,
        closed_to_arrival = excluded.closed_to_arrival, closed_to_departure = excluded.closed_to_departure`,
    params: [now, access.actorId, homes, access.organizationId, rule],
  }, seasonalNightPricesQuery(homes, { organizationId: access.organizationId, actorId: access.actorId, now })] : []
  // The weekly rule holds an endpoint on its own weekdays, so the night keeps what it has there.
  const weeklyRuled = (column: string, night: string) => `EXISTS (SELECT 1 FROM product_booking_configs weekly, json_each(weekly.${STAY_ENDPOINT_RULES[column as keyof typeof STAY_ENDPOINT_RULES]}) ruled
    WHERE weekly.product_id = ${night}.product_id AND ruled.value = CAST(strftime('%w', ${night}.date) AS INTEGER))`
  const isScoped = (column: string) => (scoped as readonly string[]).includes(column)
  const clearingPolicy = reset || patch.cancellation_policy === null
  const clearedPolicies = { query: `SELECT product_id, date FROM product_nights WHERE ${chosenNights} AND cancellation_policy IS NOT NULL ORDER BY date`, params: chosen }
  const before: BatchQuery[] = [
    ...(clearingPolicy ? [clearedPolicies] : []),
    listingGuard,
    ...(scoped.length ? [{
      query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(?) read WHERE NOT EXISTS (SELECT 1 FROM product_booking_configs WHERE organization_id = ? AND product_id = json_extract(read.value, '$[0]')
        AND json(restricted_checkin_weekdays) = json_extract(read.value, '$[1]') AND json(restricted_checkout_weekdays) = json_extract(read.value, '$[2]'))) THEN json_extract('{}', 'STAY_WEEKDAYS_CHANGED') END`,
      params: [JSON.stringify(edits.map(({ home }) => [home.product_id, home.restricted_checkin_weekdays, home.restricted_checkout_weekdays])), access.organizationId],
    }] : []),
    // A night another home's reservation holds stays closed on every home of the unit.
    ...(options?.requireUnbooked || unitOpening ? [assertBookingBatchWrite({
      query: `NOT EXISTS (SELECT 1 FROM occupied_stay_nights WHERE ${chosenNights}${options?.requireUnbooked ? '' : ' AND source_product_id <> product_id'})`,
      params: chosen,
    })] : []),
    audit.before,
    ...(clearingPolicy && !reset ? [{
      query: `DELETE FROM product_nights AS n WHERE ${chosenNights} AND cancellation_policy IS NOT NULL AND NOT ${nightHasInventory('n')}
        AND NOT EXISTS (SELECT 1 FROM prices p WHERE p.organization_id = n.organization_id AND p.product_variant_id = ${stayNightVariantSql('n.organization_id', 'n.product_id')} AND p.stay_date = n.date)`,
      params: chosen,
    }] : []),
    ...releaseSeason,
  ]
  // Homes with a channel of their own; availability edits also notify the other homes of a unit.
  const connected = { query: `SELECT DISTINCT product_id FROM product_channel_mappings WHERE organization_id = ? AND provider = 'channex' AND enabled = 1 AND product_id IN (SELECT ${field('product_id')} FROM json_each(?) home)`, params: chosen }
  const channelNights = edits.map(({ home, dates }) => {
    const localToday = homeToday(home.timezone, instant), end = addLocalDays(localToday, STAY_CALENDAR_DAYS)
    return { product_id: home.product_id, dates: dates.filter(day => day >= localToday && day < end) }
  })
  const queries: BatchQuery[] = [
    ...before,
    ...(seasonal ? takeSeason : [reset
      ? { query: `DELETE FROM product_nights WHERE ${chosenNights}`, params: chosen }
      : !touchesChannel && patch.cancellation_policy === null
      ? { query: `UPDATE product_nights SET cancellation_policy = NULL, updated_at = ?, updated_by = ? WHERE ${chosenNights}`, params: [now, access.actorId, ...chosen] }
      : {
          query: `INSERT INTO product_nights (organization_id, product_id, date, source, updated_at, updated_by${columns.map(column => `, ${column}`).join('')})
                  SELECT ?, night.product_id, night.date, ?, ?, ?${columns.map(column => isScoped(column) ? `, CASE WHEN ${weeklyRuled(column, 'night')} THEN 0 ELSE ? END` : ', ?').join('')} FROM ${nights()} night WHERE true
                  ON CONFLICT (product_id, date) DO UPDATE SET ${touchesChannel ? "source = 'host', " : ''}updated_at = excluded.updated_at, updated_by = excluded.updated_by${columns.map(column => isScoped(column)
                    ? `, ${column} = CASE WHEN ${weeklyRuled(column, 'excluded')} THEN product_nights.${column} ELSE excluded.${column} END` : `, ${column} = excluded.${column}`).join('')}`,
          params: [access.organizationId, touchesChannel ? 'host' : 'import', now, access.actorId, ...columns.map(column => patch[column]), homes],
        }]),
    ...(siblingClosed.length ? [{
      query: `UPDATE product_nights SET closed = 0, closed_for_reservation = 0, updated_at = ?, updated_by = ?
        WHERE organization_id = ? AND (product_id, date) IN (SELECT n.product_id, n.date ${siblingBlocks})`,
      params: [now, access.actorId, access.organizationId, homes, access.organizationId],
    }] : []),
    ...prices,
    audit.after,
    // An explicit open or close supersedes a stale stop-sell receipt, even if the direct calendar already agreed.
    ...(patch.closed !== undefined ? [{
      query: `UPDATE channel_night_pushes SET sent_json = json_remove(sent_json, '$.stop_sell')
        WHERE organization_id = ? AND provider = 'channex' AND (product_id, date) IN (SELECT product_id, date FROM ${nights()})`,
      params: [access.organizationId, d1JsonValue(channelNights)],
    }] : []),
    ...(touchesChannel ? [pendingConnectedChannelNightsQuery(access.organizationId, channelNights, now, null, shareUnit ? 'unit' : 'home'), connected] : []),
  ]
  /** Throws the refusal a failed commit means for these homes; returns when the failure says nothing about them. */
  const refusal = async (cause: unknown) => {
    if (String(cause).includes('STAY_WEEKDAYS_CHANGED')) fail(409, 'STAY_HOME_CHANGED', 'The weekly rule changed. Reload the calendar and try again.', 'product_id')
    if (bookingBatchWriteRefused(cause)) {
      // Only a caller who may change every home of the unit is told which home's reservation holds the night.
      const holder = unitOpening ? await queryFirst<{ name: string }>(db, `SELECT source_internal_name AS name FROM occupied_stay_nights
        WHERE ${chosenNights} AND source_product_id <> product_id ORDER BY date LIMIT 1`, chosen) : null
      if (holder) fail(409, 'STAY_NIGHTS_UNAVAILABLE', `${holder.name} has a reservation on a selected night. Change that reservation on ${holder.name}.`, 'from')
      fail(409, 'STAY_NIGHTS_UNAVAILABLE', 'A selected night is now booked. Reload the calendar to edit the remaining nights.', 'from')
    }
    if (percent !== null && String(cause).includes('Night price too large')) fail(422, 'INVALID_AMOUNT', 'A night’s price would be too large', 'price_change_percent')
    if (String(cause).includes('STAY_NIGHT_LISTING_CHANGED')) {
      fail(409, 'STAY_HOME_CHANGED', 'The listing changed while its nights were being edited. Reload the calendar and try again.', 'product_id')
    }
  }
  const finish = <T extends object>(results: D1Result[], buildResult: (target: { product_id: string; from: string; to: string }) => T | Promise<T>) => {
    const cleared = clearingPolicy ? Map.groupBy(results[0]!.results as Array<{ product_id: string; date: string }>, row => row.product_id) : null
    const channels = new Set(touchesChannel ? (results.at(-1)!.results as Array<{ product_id: string }>).map(row => row.product_id) : [])
    return edits.map(async ({ access, home, dates, from, to }, index) => {
      const policyDates = cleared ? (cleared.get(home.product_id) ?? []).map(row => row.date) : dates
      const airbnb_unsynced = home.channel?.status !== 'connected' || (!clearingPolicy && patch.cancellation_policy === undefined) || !policyDates.length
        ? [] : home.airbnb_listings.filter(listing => listing.enabled).map(listing => ({
          field: 'date_cancellation_policy' as const, airbnb_url: airbnbDatePolicyUrl(listing.listing_id), locked: false, help_url: AIRBNB_DATE_POLICY_HELP,
          context: { listing_url: airbnbDatePolicyUrl(listing.listing_id), dates: policyDates, cancellation_policy: patch.cancellation_policy ?? null },
        }))
      // The channel hears the runs of nights that changed.
      const ranges: Array<[string, string]> = []
      for (const night of dates) {
        const last = ranges.at(-1)
        if (last?.[1] === night) last[1] = addLocalDays(night, 1)
        else ranges.push([night, addLocalDays(night, 1)])
      }
      const queued = channels.has(home.product_id) && channelNights[index]!.dates.length > 0
      const channelPush = queued || (shareUnit && home.unit_id)
        ? await pushNights(db, env, access, home.product_id, ranges, 'saved', shareUnit) : null
      const result = await completeChannelPush(channelPush, { product_id: home.product_id, updated_at: now, ranges }, async () => {
        await publishStayInvalidation(env, { type: 'nights.changed', organization_id: access.organizationId, location_id: home.location_id, product_id: home.product_id, booking_id: null }, { updated_at: now })
        return buildResult({ product_id: home.product_id, from, to })
      })
      return { ...result, airbnb_unsynced }
    })
  }
  return { queries, before: before.length, refusal, finish }
}

/** Every home's nights in one D1 batch, so a refused night leaves every home as it was, then each home's channel push. */
async function writeNights<T extends object>(db: DbClient, env: StayMutationEnv, inputAccess: StayAccess, inputs: StayNightInput[], options: StayNightWriteOptions | undefined, buildResult: (target: { product_id: string; from: string; to: string }) => T | Promise<T>) {
  const read = await readNightEditHomes(db, inputAccess, inputs)
  const grants = new Map<string, Extract<StayAccess, { manage: true }>>()
  for (const { product_id } of inputs) if (!grants.has(product_id)) grants.set(product_id, await stayOperationAccess(db, inputAccess, { listingId: product_id }))
  const edits = inputs.flatMap(input => readNightEdit(grants.get(input.product_id)!, input, read, options) ?? [])
  if (!edits.length) fail(422, 'NO_EDITABLE_NIGHTS', 'The selected nights are restricted by the weekly rule', 'from')
  const writes: Awaited<ReturnType<typeof prepareStayNights>>[] = []
  for (const homes of nightWrites(edits)) writes.push(await prepareStayNights(db, env, inputAccess, homes, options))
  // Every home's nights leave a changed seasonal rule before it changes, and take it after: the two halves of each write's statements run apart.
  const ruleWrites = options?.seasonalRule?.writes ?? []
  const split = (write: typeof writes[number]) => ruleWrites.length ? write.before : 0
  const results = await executeBatch(db, [...writes.flatMap(write => write.queries.slice(0, split(write))), ...ruleWrites, ...writes.flatMap(write => write.queries.slice(split(write)))], { operation: 'Set stay nights' }).catch(async (cause: unknown) => {
    for (const write of writes) await write.refusal(cause)
    throw cause
  })
  // Every committed home publishes its change; a channel failure at one home is thrown after the rest have finished.
  let first = 0, offset = writes.reduce((sum, write) => sum + split(write), ruleWrites.length)
  const settled = await Promise.allSettled(writes.flatMap(write => {
    const rest = write.queries.length - split(write)
    return write.finish([...results.slice(first, first += split(write)), ...results.slice(offset, offset += rest)], buildResult)
  }))
  return settled.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}

/** Sets a home's nights: one D1 batch, then the channel push. */
export async function setStayNights(db: DbClient, env: StayMutationEnv, access: StayAccess, input: StayNightInput, options?: StayNightWriteOptions) {
  const [result] = await writeNights(db, env, access, [input], options, ({ product_id, from, to }) => readHomeCalendar(db, access, { productId: product_id, from, to, showBookingWindow: false }))
  return result!
}

/** The same nights write across several homes. */
export function setStayNightsAtHomes(db: DbClient, env: StayMutationEnv, access: StayAccess, inputs: StayNightInput[], options?: StayNightWriteOptions) {
  return writeNights(db, env, access, inputs, options, ({ product_id }) => ({ product_id }))
}

/** One night of a channel's calendar. Airbnb's minimum applies to arrivals on that date. */
export interface ImportedNight {
  date: string
  available: boolean
  /** Closed because Airbnb holds the listing's own reservation on it, not a block. */
  closed_for_reservation: boolean
  price_minor: number | null
  min_stay_arrival: number | null
  max_stay: number | null
  closed_to_arrival: boolean
  closed_to_departure: boolean
}

/**
 * A channel calendar copied onto a home: each night becomes an `import` row,
 * replacing any earlier import and never a night the host set themselves.
 * One batch, so the calendar lands whole or not at all.
 */
export async function importStayNights(db: DbClient, env: GuestInboxPublicationEnv, access: StayAccess, productId: string, nights: readonly ImportedNight[], readback?: { guard: BatchQuery; confirm: BatchQuery; log: BatchQuery; priceDates: Set<string> }): Promise<void> {
  requireManager(access)
  if (access.listingId && productId !== access.listingId) fail(404, 'PRODUCT_NOT_FOUND', 'This home was not found.')
  const home = await readStayHome(db, access, productId)
  if (!nights.length) return
  for (const night of nights) date(night.date, 'date')
  const now = new Date().toISOString()
  const audit = nightAudit(d1JsonValue([nightHome(home, nights.map(night => night.date).sort(), { from: nights[0]!.date, to: nights.at(-1)!.date, nights: nights.length, provider: 'channex' }, { received_nights: nights })]), access, 'stay.nights_imported')
  const incoming = JSON.stringify(nights.map(night => ({
    id: crypto.randomUUID(), date: night.date, write_price: readback?.priceDates.has(night.date), closed: night.available ? 0 : 1, closed_for_reservation: !night.available && night.closed_for_reservation ? 1 : 0, price_minor: night.price_minor,
    min_stay_arrival: night.min_stay_arrival, max_stay: night.max_stay,
    closed_to_arrival: night.closed_to_arrival ? 1 : 0, closed_to_departure: night.closed_to_departure ? 1 : 0,
  })))
  const importedDates = `FROM json_each(?) d JOIN product_nights n ON n.organization_id = ? AND n.product_id = ? AND n.date = json_extract(d.value, '$.date')
    WHERE ${readback ? "json_extract(d.value, '$.write_price') = 1" : "n.source = 'import'"}`
  const dateParams = [incoming, access.organizationId, productId]
  const results = await executeBatch(db, [
    ...readback ? [readback.guard] : [],
    audit.before,
    {
      query: `INSERT INTO product_nights (organization_id, product_id, date, closed, closed_for_reservation, min_stay_arrival, max_stay, closed_to_arrival, closed_to_departure, source, updated_at, updated_by)
              SELECT ?, ?, json_extract(value, '$.date'), json_extract(value, '$.closed'), json_extract(value, '$.closed_for_reservation'), json_extract(value, '$.min_stay_arrival'),
                     json_extract(value, '$.max_stay'), json_extract(value, '$.closed_to_arrival'), json_extract(value, '$.closed_to_departure'), 'import', ?, ?
                FROM json_each(?) WHERE true
              ON CONFLICT (product_id, date) DO UPDATE SET closed = excluded.closed, closed_for_reservation = excluded.closed_for_reservation, min_stay_arrival = excluded.min_stay_arrival,
                max_stay = excluded.max_stay, closed_to_arrival = excluded.closed_to_arrival, closed_to_departure = excluded.closed_to_departure,
                seasonal_rule_id = CASE WHEN excluded.min_stay_arrival IS product_nights.min_stay_arrival AND excluded.date NOT IN (SELECT value FROM json_each(?)) THEN product_nights.seasonal_rule_id END,
                updated_at = excluded.updated_at, updated_by = excluded.updated_by
              WHERE ${readback ? "product_nights.organization_id = excluded.organization_id" : "product_nights.source = 'import'"}`,
      params: [access.organizationId, productId, now, access.actorId, incoming, JSON.stringify([...readback?.priceDates ?? []])],
    },
    {
      query: `DELETE FROM prices WHERE organization_id = ? AND product_variant_id = ? AND stay_date IN
        (SELECT n.date ${importedDates} AND json_extract(d.value, '$.price_minor') IS NULL)`,
      params: [access.organizationId, home.variant_id, ...dateParams],
    }, {
      query: `INSERT INTO prices (id, organization_id, product_variant_id, stay_date, currency, unit_amount, source, created_at, updated_at, created_by, updated_by)
        SELECT json_extract(d.value, '$.id'), ?, ?, n.date, ?, json_extract(d.value, '$.price_minor'), 'import', ?, ?, ?, ?
        ${importedDates} AND json_extract(d.value, '$.price_minor') IS NOT NULL
        ON CONFLICT (product_variant_id, stay_date) DO UPDATE SET currency = excluded.currency, unit_amount = excluded.unit_amount,
          source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      params: [access.organizationId, home.variant_id, home.currency, now, now, access.actorId, access.actorId, ...dateParams],
    },
    audit.after,
    ...readback ? [readback.confirm, readback.log] : [],
  ], { operation: 'Import stay nights' })
  if (results.some(result => result.meta.changes > 0)) {
    await publishStayInvalidation(env, { type: 'nights.changed', organization_id: access.organizationId, location_id: home.location_id, product_id: productId, booking_id: null }, { updated_at: now })
  }
}

/** A channel's booking as its current state reads, ready to land as a stay. */
export interface ChannelBooking {
  provider: 'channex'
  external_booking_id: string
  channel_booking_id: string | null
  channel: StayChannel
  revision_id: string
  provider_updated_at: string
  cancelled: boolean
  check_in_date: string
  check_out_date: string
  adults: number
  children: number
  infants: number
  guest_name: string | null
  guest_surname: string | null
  guest_email: string | null
  guest_phone: string | null
  total_minor: number
  currency: string
  /** Channex loaded it from the channel's existing reservations (a home's import), rather than receiving it as it was booked. */
  imported: boolean
}

/** What a channel revision changed on its stay, as its owners are told it. */
export type ChannelStayTerms = Pick<Stay, 'status' | 'overbooked' | 'product_id' | 'check_in_date' | 'check_out_date' | 'adults' | 'children' | 'infants' | 'total_minor'>

/**
 * Land a channel reservation and the nights it sold in the same batch. A
 * reservation already confirmed by the channel can overlap another stay.
 * Return the stay, whether this revision changed it, and —
 * for the revision that wrote it, and on a replay while it is the stay's
 * current revision — the terms it replaced and the terms it wrote, read back
 * from the revision's own audit so a replay finds the same change. `change`
 * is null for a revision another has superseded, and for one landed before
 * its terms were recorded.
 */
export async function applyChannelBooking(db: DbClient, env: GuestInboxPublicationEnv & CloudflareEnv, organizationId: string, productId: string, booking: ChannelBooking): Promise<Stay & { applied: boolean; change: { previous: ChannelStayTerms | null; terms: ChannelStayTerms } | null }> {
  date(booking.check_in_date, 'check_in_date')
  date(booking.check_out_date, 'check_out_date')
  if (booking.check_out_date <= booking.check_in_date) throw new Error(`Channel booking ${booking.external_booking_id} ends before it starts`)
  if (booking.adults < 1) throw new Error(`Channel booking ${booking.external_booking_id} has no adult guest`)
  if (!/^[A-Z]{3}$/.test(booking.currency)) throw new Error(`Channel booking ${booking.external_booking_id} has an invalid currency`)
  type ChannelStayRow = { id: string; product_id: string; booked_product_id: string | null; provider_updated_at: string | null; revision_id: string | null; external_booking_id: string | null; user_id: string | null; conversation_id: string | null }
  const currentChannelStay = () => queryFirst<ChannelStayRow>(db,
    `SELECT id, product_id, booked_product_id, provider_updated_at, revision_id, external_booking_id, user_id, (SELECT c.id FROM conversations c WHERE c.booking_id = bookings.id AND c.kind = 'booking') AS conversation_id FROM bookings WHERE provider = ? AND external_booking_id = ?`, [booking.provider, booking.external_booking_id])
  // The same reservation under a new provider booking id (a re-import after a
  // new Channex account) is the stay it already is: the revision's write moves
  // it onto the new id, when that revision is newer than the stay.
  const existing = await currentChannelStay() ?? (booking.channel_booking_id === null ? null : await queryFirst<ChannelStayRow>(db,
    `SELECT id, product_id, booked_product_id, provider_updated_at, revision_id, external_booking_id, user_id, (SELECT c.id FROM conversations c WHERE c.booking_id = bookings.id AND c.kind = 'booking') AS conversation_id FROM bookings WHERE organization_id = ? AND channel = ? AND channel_booking_id = ?
      AND ((provider = ? AND external_booking_id <> ?) OR owner = 'app')`,
    [organizationId, booking.channel, booking.channel_booking_id, booking.provider, booking.external_booking_id]))
  // An ordinary revision keeps a moved guest where they sleep. A revision for a different listing re-maps the stay.
  const landing = existing?.booked_product_id === productId ? existing.product_id : productId
  const bookedProductId = landing === productId ? null : productId
  if (existing?.external_booking_id === null && existing.product_id !== landing) fail(409, 'CHANNEL_MIGRATION_HOME_CONFLICT', 'This reservation was imported into a different occupied home. Resolve its property assignment before accepting the channel revision.', 'product_id')
  const reimported = existing && existing.external_booking_id !== booking.external_booking_id ? existing.external_booking_id : null
  // An Airbnb alteration to another listing books the reservation on the new home's Channex booking and then
  // cancels the old one. A stay that already moved off this booking keeps the booking it moved to.
  if (existing && reimported !== null && booking.cancelled) {
    const revisions = `channel-revision:${JSON.stringify([organizationId, booking.provider, booking.external_booking_id]).slice(0, -1)},`
    if (await queryFirst(db, `SELECT 1 FROM activity_entries WHERE dedupe_key >= ? AND dedupe_key < ? AND organization_id = ? AND json_extract(payload_json, '$.entityId') = ?`,
      [revisions, `${revisions.slice(0, -1)}-`, organizationId, existing.id])) return { ...await storedStay(db, organizationId, existing.id), applied: false, change: null }
  }
  const conversation =await queryFirst<{ organization_id: string; product_id: string; conversation_id: string }>(db,
    'SELECT organization_id, product_id, conversation_id AS conversation_id FROM channel_threads WHERE provider = ? AND external_booking_id = ?', [booking.provider, booking.external_booking_id])
  if (conversation && (conversation.organization_id !== organizationId || conversation.product_id !== productId)) {
    throw new HTTPError({ statusCode: 409, message: 'The provider booking and conversation belong to different homes', data: { code: 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', field: 'external_booking_id' } })
  }
  const [home] = await stayHomesWhere(db, organizationId, landing, { sql: '1 = 1', params: [] })
  if (!home) fail(404, 'STAY_PRODUCT_NOT_FOUND', 'The channel booking home was not found', 'product_id')
  // A moved guest's booked listing holds the reservation's nights on the channel: each revision frees, moves or keeps them there too.
  const [bookedHome] = bookedProductId === null ? [] : await stayHomesWhere(db, organizationId, bookedProductId, { sql: '1 = 1', params: [] })
  if (bookedProductId !== null && !bookedHome) fail(404, 'STAY_PRODUCT_NOT_FOUND', 'The channel booking listing was not found', 'product_id')
  if (booking.currency !== home.currency) fail(409, 'CURRENCY_MISMATCH', `The channel booking is in ${booking.currency} and the business is in ${home.currency}`, 'currency')
  // The channel's conversation about this reservation is its booking's one conversation: a booking that opened its own joins it.
  const joinChannelConversation = async (bookingId: string, from: string, into: string) => executeBatch(db,
    await joinBookingConversationQueries(db, { organizationId, bookingId, from, into, now: new Date().toISOString() }), { operation: 'Join channel booking conversation' })
  if (conversation && existing && existing.conversation_id !== null && existing.conversation_id !== conversation.conversation_id) await joinChannelConversation(existing.id, existing.conversation_id, conversation.conversation_id)
  const revisionKey = `channel-revision:${JSON.stringify([organizationId, booking.provider, booking.external_booking_id, booking.revision_id])}`
  const recordedChange = async (): Promise<{ previous: ChannelStayTerms | null; terms: ChannelStayTerms } | null> => {
    const audit = await queryFirst<{ previous: string | null; terms: string | null; type: string | null }>(db, `SELECT json_extract(payload_json, '$.metadata.previous_terms') AS previous,
      json_extract(payload_json, '$.metadata.terms') AS terms, json_type(payload_json, '$.metadata.previous_terms') AS type
      FROM activity_entries WHERE organization_id = ? AND dedupe_key = ?`, [organizationId, revisionKey])
    if (!audit) throw new HTTPError({ statusCode: 503, message: 'The saved channel revision has no audit', data: { code: 'CHANNEL_REVISION_AUDIT_REQUIRED', field: 'revision_id', revision_id: booking.revision_id } })
    if (audit.type === null) return null
    if (!audit.terms) throw new HTTPError({ statusCode: 500, message: 'The channel revision audit records what it replaced but not what it wrote', data: { code: 'CHANNEL_REVISION_AUDIT_INVALID', field: 'terms', revision_id: booking.revision_id } })
    const read = (value: string) => { const terms = JSON.parse(value) as ChannelStayTerms; return { ...terms, overbooked: Boolean(terms.overbooked) } }
    return { previous: audit.type === 'null' ? null : read(audit.previous!), terms: read(audit.terms) }
  }
  const publish = async (stored: Stay, currentRevisionId: string | null, taskIds: string[]) => {
    if (currentRevisionId === null) throw new HTTPError({ statusCode: 503, message: 'The saved channel stay has no current revision identity', data: { code: 'CHANNEL_REVISION_ID_REQUIRED', field: 'revision_id', committed: true, booking_id: stored.id, product_id: stored.product_id, version: stored.version } })
    const receipt = await queryFirst<Record<string, unknown>>(db, `SELECT
      json_extract(payload_json, '$.entityId') AS booking_id,
      json_extract(payload_json, '$.metadata.provider') AS provider,
      json_extract(payload_json, '$.metadata.external_booking_id') AS external_booking_id,
      json_extract(payload_json, '$.metadata.revision_id') AS revision_id,
      json_extract(payload_json, '$.metadata.provider_updated_at') AS provider_updated_at,
      json_extract(payload_json, '$.metadata.product_id') AS product_id,
      json_extract(payload_json, '$.metadata.location_id') AS location_id,
      json_extract(payload_json, '$.metadata.previous_product_id') AS previous_product_id,
      json_extract(payload_json, '$.metadata.previous_location_id') AS previous_location_id,
      json_extract(payload_json, '$.metadata.previous_terms.check_in_date') AS previous_check_in_date,
      json_extract(payload_json, '$.metadata.previous_terms.check_out_date') AS previous_check_out_date,
      json_type(payload_json, '$.metadata.previous_terms') AS previous_terms_type,
      json_type(payload_json, '$.metadata.previous_product_id') AS previous_product_type,
      json_type(payload_json, '$.metadata.previous_location_id') AS previous_location_type
      FROM activity_entries WHERE organization_id = ? AND dedupe_key = ?`, [organizationId, revisionKey])
    const priorHomes: Array<{ product_id: string; location_id: string }> = []
    if (receipt) {
      const scope = (product: unknown, location: unknown) => typeof product === 'string' && Boolean(product) && typeof location === 'string' && Boolean(location)
      if (receipt.booking_id !== stored.id || receipt.provider !== booking.provider || receipt.external_booking_id !== booking.external_booking_id || receipt.revision_id !== booking.revision_id || receipt.provider_updated_at !== booking.provider_updated_at
        || !scope(receipt.product_id, receipt.location_id)
        || !((receipt.previous_product_id === null && receipt.previous_location_id === null && receipt.previous_product_type === 'null' && receipt.previous_location_type === 'null') || scope(receipt.previous_product_id, receipt.previous_location_id))) {
        throw new HTTPError({ statusCode: 500, message: 'The channel revision audit has invalid affected home identities', data: { code: 'CHANNEL_REVISION_AUDIT_INVALID', field: 'revision_id', revision_id: booking.revision_id, booking_id: stored.id } })
      }
      const published = new Set([stored.product_id])
      for (const [product, location] of [[receipt.previous_product_id, receipt.previous_location_id], [receipt.product_id, receipt.location_id]]) {
        if (typeof product !== 'string' || typeof location !== 'string' || published.has(product)) continue
        published.add(product)
        priorHomes.push({ product_id: product, location_id: location })
      }
    } else if (currentRevisionId === booking.revision_id) {
      throw new HTTPError({ statusCode: 503, message: 'The saved channel revision has no audit identifying its affected homes', data: { code: 'CHANNEL_REVISION_AUDIT_REQUIRED', field: 'revision_id', committed: true, revision_id: booking.revision_id, booking_id: stored.id, product_id: stored.product_id, version: stored.version } })
    }
    if (bookedHome && bookedHome.product_id !== stored.product_id && !priorHomes.some(prior => prior.product_id === bookedHome.product_id)) {
      priorHomes.push({ product_id: bookedHome.product_id, location_id: bookedHome.location_id })
    }
    // Channex closes a night its booking takes and never reopens it: a cancelled or moved booking's nights
    // open again only when their availability is sent (docs.channex.io, availability auto-update on
    // cancellation and modification is off). So the nights the revision holds and the ones it left are sent.
    const replaced = receipt?.previous_terms_type === 'object'
    if (replaced && (typeof receipt.previous_check_in_date !== 'string' || typeof receipt.previous_check_out_date !== 'string')) {
      throw new HTTPError({ statusCode: 500, message: 'The channel revision audit records the stay it replaced without its dates', data: { code: 'CHANNEL_REVISION_AUDIT_INVALID', field: 'previous_terms', revision_id: booking.revision_id, booking_id: stored.id } })
    }
    const left = replaced ? [[receipt.previous_check_in_date as string, receipt.previous_check_out_date as string] as const] : []
    await publishStayChange(env, organizationId, stored, [[stored.check_in_date, stored.check_out_date], ...left], true, taskIds, booking.imported === true, undefined, priorHomes)
  }
  if (existing && existing.provider_updated_at !== null && existing.provider_updated_at >= booking.provider_updated_at) {
    const stored = await storedStay(db, organizationId, existing.id)
    await publish(stored, existing.revision_id, [])
    return { ...await storedStay(db, organizationId, existing.id), applied: false, change: existing.revision_id === booking.revision_id ? await recordedChange() : null }
  }
  const id = existing?.id ?? crypto.randomUUID()
  const previous = existing ? await storedStay(db, organizationId, existing.id) : null
  const guestName = [booking.guest_name, booking.guest_surname].map(part => part?.trim()).filter(Boolean).join(' ') || null
  // A reservation naming no one uses the channel's reservation title.
  const reservation = `${STAY_CHANNEL_LABELS[booking.channel]} reservation ${booking.channel_booking_id ?? booking.external_booking_id}`
  const guestUserId = existing?.user_id ?? null
  const window = stayWindow({ check_in_date: booking.check_in_date, check_out_date: booking.check_out_date, arrival_time: null }, home)
  const policy = await stayPolicy(db, organizationId, landing, null, null)
  const version = previous ? previous.version + 1 : 1
  const now = new Date().toISOString()
  const actualCheckout = previous?.actual_check_out_date
  const released = actualCheckout && booking.check_in_date < actualCheckout && actualCheckout <= booking.check_out_date
    ? actualCheckout : null
  const occupiedCheckout = released ?? booking.check_out_date
  const change = { organizationId, before: previous && { ...previous, check_out_date: previous.actual_check_out_date ?? previous.check_out_date },
    after: { id, product_id: landing, status: booking.cancelled ? 'cancelled' as const : 'confirmed' as const, check_in_date: booking.check_in_date, check_out_date: occupiedCheckout } }
  const turnovers = await turnoverTaskQueries(db, { ...change, now })
  const nights = reconcileNightsQueries(organizationId, id, {
    updated_at: now, version, product_id: landing, ...window, check_in_date: booking.check_in_date, check_out_date: occupiedCheckout, actual_check_out_date: released,
  }, 'channel')
  const metadata = {
    channel: booking.channel, provider: booking.provider, external_booking_id: booking.external_booking_id,
    revision_id: booking.revision_id, provider_updated_at: booking.provider_updated_at,
    previous_product_id: previous?.product_id ?? null, previous_location_id: previous?.location_id ?? null, product_id: landing, location_id: home.location_id,
    previous_terms: previous && { status: previous.status, overbooked: previous.overbooked, product_id: previous.product_id,
      check_in_date: previous.check_in_date, check_out_date: previous.check_out_date, adults: previous.adults, children: previous.children,
      infants: previous.infants, total_minor: previous.total_minor },
    terms: { status: booking.cancelled ? 'cancelled' : 'confirmed', product_id: landing, check_in_date: booking.check_in_date,
      check_out_date: booking.check_out_date, adults: booking.adults, children: booking.children, infants: booking.infants, total_minor: booking.total_minor },
  }
  const write: BatchQuery[] = [...(existing?.external_booking_id === null ? [{
    // An imported OTA confirmation becomes channel-owned when its real revision arrives; keep its one stay and night claims.
    query: `UPDATE bookings SET owner = 'channel', provider = ?, external_booking_id = ? WHERE organization_id = ? AND id = ?
      AND owner = 'app' AND channel = ? AND channel_booking_id = ? AND product_id = ? AND version = ?`,
    params: [booking.provider, booking.external_booking_id, organizationId, existing.id, booking.channel, booking.channel_booking_id, previous?.product_id ?? null, previous?.version ?? null],
  }] : []), ...(reimported === null ? [] : [{
    query: `UPDATE bookings SET external_booking_id = ?,
      channex_review_id = CASE WHEN guest_review_submitted_at IS NOT NULL THEN channex_review_id END,
      channex_review_property_id = CASE WHEN guest_review_submitted_at IS NOT NULL THEN channex_review_property_id END,
      guest_review_expires_at = CASE WHEN guest_review_submitted_at IS NOT NULL THEN guest_review_expires_at END,
      channex_review_updated_at = CASE WHEN guest_review_submitted_at IS NOT NULL THEN channex_review_updated_at END
      WHERE organization_id = ? AND id = ? AND provider = ? AND external_booking_id = ?
      AND (provider_updated_at IS NULL OR provider_updated_at < ?)`,
    params: [booking.external_booking_id, organizationId, existing?.id ?? null, booking.provider, reimported, booking.provider_updated_at],
  }]), {
    query: `INSERT INTO bookings (id, organization_id, user_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants,
              channel, owner, status, policy_json, total_minor, currency, provider, external_booking_id, channel_booking_id, revision_id,
              provider_updated_at, cancelled_at, received_at, version, created_at, updated_at, booked_product_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'channel', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            ON CONFLICT (provider, external_booking_id) WHERE external_booking_id IS NOT NULL DO UPDATE SET
              product_id = excluded.product_id, product_variant_id = excluded.product_variant_id, location_id = excluded.location_id, timezone = excluded.timezone,
              starts_at = excluded.starts_at, ends_at = excluded.ends_at, actual_check_out_date = ?, channel = excluded.channel, status = excluded.status,
              party_size = excluded.party_size, adults = excluded.adults, children = excluded.children, infants = excluded.infants,
              total_minor = excluded.total_minor, currency = excluded.currency, channel_booking_id = excluded.channel_booking_id,
              revision_id = excluded.revision_id, provider_updated_at = excluded.provider_updated_at,
              cancelled_at = CASE WHEN excluded.status = 'cancelled' THEN COALESCE(bookings.cancelled_at, excluded.cancelled_at) ELSE NULL END,
              version = bookings.version + 1, updated_at = excluded.updated_at, booked_product_id = excluded.booked_product_id
            WHERE bookings.organization_id = excluded.organization_id AND bookings.id = ? AND bookings.product_id = ? AND bookings.version IS ?
              AND (bookings.provider_updated_at IS NULL OR bookings.provider_updated_at < excluded.provider_updated_at)
            RETURNING id`,
    params: [id, organizationId, guestUserId, landing, home.variant_id, home.location_id, window.starts_at, window.ends_at, home.timezone,
      booking.adults + booking.children, booking.adults, booking.children, booking.infants, booking.channel, booking.cancelled ? 'cancelled' : 'confirmed', policy,
      booking.total_minor, booking.currency, booking.provider, booking.external_booking_id, booking.channel_booking_id, booking.revision_id,
      // A booking received as it happened starts the new-reservation messages; the import's history never does. An update keeps the first answer.
      booking.provider_updated_at, booking.cancelled ? now : null, booking.imported || booking.cancelled ? null : now, now, now, bookedProductId, released, existing?.id ?? null, previous?.product_id ?? null, previous?.version ?? null],
  },
  ...nights,
  {
    // Record the same answer that readers derive, after this revision has acquired its nights in this batch.
    query: `UPDATE bookings AS s SET overbooked = ${overbookedStaySql('s')}
      WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ? AND revision_id = ?
        AND NOT EXISTS (SELECT 1 FROM activity_entries WHERE organization_id = s.organization_id AND dedupe_key = ?)`,
    params: [organizationId, id, version, now, booking.revision_id, revisionKey],
  },
  organizationEventQuery({ organizationId, locationId: home.location_id, actorId: null, eventType: existing ? 'stay.updated' : 'stay.created', entityType: 'stay', entityId: id,
    dedupeKey: revisionKey, onlyIfPreviousChangedOneRow: true, metadataQuery: {
      query: `SELECT json_set(?, '$.terms.overbooked', json(CASE WHEN overbooked = 1 THEN 'true' ELSE 'false' END))
        FROM bookings WHERE organization_id = ? AND id = ?`,
      params: [JSON.stringify(metadata), organizationId, id],
    } }),
  // The conversation the channel opened before the guest booked is the booking's; otherwise the booking opens its own.
  {
    query: `UPDATE conversations SET booking_id = b.id, user_id = b.user_id, location_id = b.location_id FROM bookings b JOIN channel_threads t
        ON t.provider = b.provider AND t.external_booking_id = b.external_booking_id
        AND t.organization_id = b.organization_id AND t.product_id = COALESCE(b.booked_product_id, b.product_id)
      WHERE b.id = ? AND b.organization_id = ? AND b.product_id = ? AND b.version = ?
        AND conversations.id = t.conversation_id AND conversations.organization_id = b.organization_id AND conversations.kind = 'booking' AND conversations.booking_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM conversations booked WHERE booked.booking_id = b.id AND booked.kind = 'booking')`,
    params: [id, organizationId, landing, version],
  },
  bookChannelConversationGuest(organizationId, id, version),
  ...bookingConversationQueries({ organizationId, bookingId: id, requestId: crypto.randomUUID(), locationId: home.location_id, userId: guestUserId, now,
    guest: { name: guestName, email: booking.guest_email, phone: booking.guest_phone }, ...(guestName === null ? { participant: { kind: 'channel' as const, title: reservation } } : {}) }),
  {
    // Airbnb's calendar reports the listing's own reserved night as availability_type 'reservation', so the import
    // closed it and recorded why. A reservation Channex loads from before the import is what held those nights:
    // once its booking is here they are no longer a block, and free if it cancels. A night Airbnb reported 'busy'
    // (the host's block, or another listing's reservation through linked calendars) stays closed. A booking made
    // later never lands on a block, and a loaded cancellation held nothing at import, so neither opens any.
    query: `UPDATE product_nights SET closed = 0, closed_for_reservation = 0, updated_at = ? WHERE organization_id = ? AND product_id = ? AND source = 'import' AND closed = 1 AND closed_for_reservation = 1
      AND date >= ? AND date < ? AND ? = 1 AND EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ?)`,
    params: [now, organizationId, landing, booking.check_in_date, booking.check_out_date, booking.imported === true && !booking.cancelled ? 1 : 0, organizationId, id, version],
  },
  {
    // Channex changed these nights' availability itself when it took the booking, so what it last confirmed
    // to us no longer holds: forgetting it makes the next delivery send the value, whatever it was.
    // The night's revision moves too, so a delivery already under way cannot record the value it read as confirmed.
    query: `UPDATE channel_night_pushes SET sent_json = json_remove(sent_json, '$.availability'),
        updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
      WHERE organization_id = ? AND provider = 'channex'
      AND ((product_id IN (?, ?) AND date >= ? AND date < ?) OR (product_id = ? AND date >= ? AND date < ?))
      AND EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ?)`,
    params: [now, now, organizationId, landing, productId, booking.check_in_date, booking.check_out_date,
      previous?.product_id ?? null, previous?.check_in_date ?? null, previous?.check_out_date ?? null, organizationId, id, version],
  },
  publicResourceCacheInvalidationQuery(organizationId, 'guest-thread-create'),
  bookingContactQuery({ organizationId, bookingId: id, version, updatedAt: now, locationId: home.location_id,
    guest: { name: guestName ?? undefined, email: booking.guest_email ?? undefined, phone: booking.guest_phone ?? undefined } }),
  ...reconcileGuestListingParticipants(organizationId, { query: 'c.booking_id = ?', params: [id] }),
  ...turnovers.queries,
  // A booking its channel now collects for owes the business nothing here.
  closedBookingPaymentTasksQuery(organizationId, id, now),
  // A booking its channel cancelled has no approval or change left to answer.
  ...conversationTaskQueries({ query: "(SELECT id FROM conversations WHERE organization_id = ? AND booking_id = ? AND kind = 'booking')", params: [organizationId, id] }, now),
  ]
  const writes = await executeTurnoverBatch(db, write, { operation: 'Apply channel booking' })
  const changed = writes[existing?.external_booking_id === null || reimported !== null ? 1 : 0]?.results.length
  if (changed !== 0 && changed !== 1) fail(500, 'CHANNEL_REVISION_WRITE_RESULT_REQUIRED', 'The channel revision write did not report its affected row count', 'changes')
  const current = await currentChannelStay()
  if (!current) fail(500, 'CHANNEL_STAY_NOT_READABLE', 'The saved channel booking could not be read', 'external_booking_id')
  const stored = await storedStay(db, organizationId, current.id)
  if (changed === 0 && (current.provider_updated_at === null || current.provider_updated_at < booking.provider_updated_at)) {
    throw new HTTPError({ statusCode: 503, message: 'The channel booking home changed concurrently. Retry this revision from the feed.', data: { code: 'CHANNEL_REVISION_CONFLICT', field: 'revision_id', revision_id: booking.revision_id, booking_id: stored.id, version: stored.version } })
  }
  const linked = await queryFirst<{ conversation_id: string | null; mapped_conversation_id: string | null }>(db, `SELECT (SELECT c.id FROM conversations c WHERE c.booking_id = s.id AND c.kind = 'booking') AS conversation_id, t.conversation_id AS mapped_conversation_id FROM bookings s
    LEFT JOIN channel_threads t ON t.provider = s.provider AND t.external_booking_id = s.external_booking_id WHERE s.id = ?`, [stored.id])
  if (linked?.mapped_conversation_id && linked.conversation_id !== null && linked.conversation_id !== linked.mapped_conversation_id) await joinChannelConversation(stored.id, linked.conversation_id, linked.mapped_conversation_id)
  await publish(stored, current.revision_id, changedTaskIds(writes))
  return { ...await storedStay(db, organizationId, stored.id), applied: changed === 1, change: changed === 1 ? await recordedChange() : null }
}

async function publishStayChange(
  env: EventsEnv,
  organizationId: string,
  stay: Stay,
  ranges: ReadonlyArray<readonly [string, string]>,
  nightsChanged: boolean,
  taskIds: string[],
  quiet = false,
  guestCancellationRefund?: number,
  priorHomes?: ReadonlyArray<{ product_id: string; location_id: string }>,
  actorUserId: string | null = null,
): Promise<void> {
  await publishEvent(env, {
    type: 'stay.changed', organization_id: organizationId, booking_id: stay.id, product_id: stay.product_id,
    location_id: stay.location_id, version: stay.version,
    nights_changed: nightsChanged, push_ranges: ranges, quiet, task_ids: taskIds,
    ...(priorHomes?.length ? { prior_homes: priorHomes } : {}),
    ...(actorUserId === null ? {} : { actor_user_id: actorUserId }),
    ...(stay.status === 'confirmed' && stay.channel === 'direct' && !stay.ongoing_rent ? { review_due_at: bookingReviewDueAt(stay.ends_at) } : {}),
    ...(stay.status === 'pending' && stay.respond_by ? { checkout_expires_at: stay.pay_by ?? stay.respond_by } : {}),
    ...(guestCancellationRefund === undefined ? {} : { guest_cancellation_refund_minor: guestCancellationRefund }),
  })
}

/** Respond to the committed stay using the current booking and inventory. */
export async function reactToStayChange(env: CloudflareEnv, event: Extract<DomainEvent, { type: 'stay.changed' }>, deferAlertFailure: (failure: AggregateError) => void): Promise<void> {
  const db = env.DB
  const { organization_id, location_id, product_id, booking_id, version, push_ranges } = event
  // A stay that moved homes frees the same nights at the home it left; the outcome reported is the worst of them.
  const severity = (pushed: ChannelPushCompletion) => pushed instanceof Error ? 3 : pushed?.state === 'needs_review' ? 2 : pushed?.state === 'pending' ? 1 : 0
  let outcome: ChannelPushCompletion = null
  if (push_ranges.length) {
    for (const home of [product_id, ...(event.prior_homes ?? []).map(prior => prior.product_id)]) {
      const pushed = await pushNights(db, env, { organizationId: organization_id, actorId: 'system', manage: true }, home, push_ranges, 'dates', true)
      if (outcome === null || severity(pushed) > severity(outcome)) outcome = pushed
    }
  }
  if (event.checkout_saved) {
    await completeStayFromCheckout(db, env, organization_id, booking_id, deferAlertFailure)
  } else {
    await planSourceMessages(db, organization_id, booking_id)
  }
  await completeChannelPush(outcome, { product_id, booking_id, version, ranges: push_ranges }, async () => {
    for (const home of event.prior_homes ?? []) {
      const affected = { organization_id, booking_id, ...home }
      await publishStayInvalidation(env, { ...affected, type: 'stay.changed' }, { version })
      await publishStayInvalidation(env, { ...affected, type: 'nights.changed' }, { version })
    }
    const input = { organization_id, location_id, product_id, booking_id }
    await publishStayInvalidation(env, { ...input, type: 'stay.changed' }, { version })
    if (event.nights_changed) await publishStayInvalidation(env, { ...input, type: 'nights.changed' }, { version })
    if (event.prior_homes?.length) await publishAccessInvalidation(env, { organizationId: organization_id })
    // The stay's conversation as it is now: a channel's conversation can have joined another since the change was saved.
    const conversation = await queryFirst<{ id: string; organization_id: string; location_id: string | null; kind: string }>(db,
      "SELECT id, organization_id, location_id, kind FROM conversations WHERE organization_id = ? AND booking_id = ? AND kind = 'booking'", [organization_id, booking_id])
    if (!conversation) throw new Error(`Stay ${booking_id} has no conversation to publish`)
    await publishConversationEvent(env, db, { conversationId: conversation.id, conversation, type: 'MESSAGE_UPDATE' })
    if (event.guest_cancellation_refund_minor !== undefined) {
      const { notifyStayCancelled } = await import('~/server/utils/notifications')
      await notifyStayCancelled(env, db, organization_id, booking_id, 'guest', event.guest_cancellation_refund_minor)
    }
    return {}
  })
}

async function storedStay(db: DbClient, organizationId: string, stayId: string): Promise<Stay> {
  const row = await queryFirst<Record<string, unknown>>(db, `
    SELECT ${STAY_COLUMNS} FROM ${STAY_FROM}
     WHERE s.organization_id = ? AND s.id = ? AND s.product_session_id IS NULL`, [organizationId, stayId])
  if (!row) throw new Error(`Stay ${stayId} is not in organization ${organizationId}`)
  return mapStay(row)
}

/**
 * Booking on the site. A guest picks nights on a published home and pays in
 * full. At Pay, the booking claims its nights in the batch that saves it.
 */

/** A home a guest can book on the site: active, published on the site and at its active location. */
export async function readPublicStayHome(db: DbClient, organizationId: string, productId: string) {
  const [rows, prices] = await executeBatch(db, publicStayHomeQueries(organizationId, productId), { operation: 'Read public stay terms' })
  return publicStayHomeFrom(rows!, prices!)
}

export function publicStayHomeQueries(organizationId: string | BatchQuery, productId: string | BatchQuery) {
  return stayHomeQueries(typeof organizationId === 'string' ? { query: '?', params: [organizationId] } : organizationId, productId, { sql: PUBLIC_STAY_SQL, params: [] })
}

export function publicStayHomeFrom(rows: D1Result, prices: D1Result) {
  // A guest's read leaves out the host's booking channels.
  const [home] = stayHomesFrom(rows, prices, (selection, row) => stayHomeDetailsFrom(selection, { ...row, listing_channels: null }))
  if (!home) fail(404, 'STAY_NOT_FOUND', 'That place to stay is not open for booking', 'slug')
  const row = rows.results[0] as Record<string, unknown>
  const guestTerms = bookingPolicy({
    advance_notice_minutes: nullableNumber(row.advance_notice_minutes),
    party_size_min: nullableNumber(row.party_size_min),
    party_size_max: nullableNumber(row.party_size_max),
    minimum_guest_age: nullableNumber(row.minimum_guest_age),
    accessibility_contact_required: Number(row.accessibility_contact_required) === 1,
  }, null)
  const { listing_status: _listingStatus, ...terms } = home
  return { ...terms, tax_code: nullableText(row.tax_code), guestTerms }
}


/** One night as a guest sees it: whether it can be part of a stay, its price, and the home's rules for it. */
export interface PublicStayNight {
  date: string
  available: boolean
  price_minor: number | null
  min_stay_arrival: number
  max_stay: number | null
  closed_to_arrival: boolean
  closed_to_departure: boolean
  arrival_refusal?: 'STAY_OUTSIDE_AVAILABILITY_WINDOW' | 'STAY_ADVANCE_NOTICE_REQUIRED'
  preparation?: true
}

export interface PublicStayCalendar {
  home: { currency: CurrencyCode; timezone: string; today: string; check_in_time: string | null; check_out_time: string | null; max_guests: number; min_nights: number; calendar_rules: StayCalendarRules | null; base_price_minor: number | null }
  nights: PublicStayNight[]
}

function stayAvailabilityWindow(window: number, today: string) {
  const last = window > 0 ? addLocalDays(today, Math.min(window, STAY_CALENDAR_DAYS)) : null
  return (day: string) => window !== 0 && (last === null || day <= last)
}

/** The listing's effective direct limits, shared by the calendar and quote. */
function directStayLimits(home: GuestStayHome, now: Date, today: string, results: D1Result[]) {
  const rules = home.calendar_rules
  const review = home.confirmation_mode === 'review'
  const hours = rules?.booking_lead_time ?? 0
  const window = rules?.max_days_notice ?? -1
  const arrivalWithinWindow = stayAvailabilityWindow(window > 0 && rules?.allow_rtb_beyond_max_days_notice ? -1 : window, today)
  const maximum = rules?.default_max_nights ?? null
  const longerRequests = maximum !== null && maximum >= LONG_TERM_STAY_NIGHTS && rules?.allow_rtb_above_max_nights === true
  const buffer = rules?.turnover_days ?? 0
  const occupied = new Set(buffer > 0 ? ((results[1]?.results ?? []) as NightClaim[]).flatMap(({ dates }) => dates.split(',')).map(date => Date.parse(`${date}T00:00:00Z`)) : [])
  const arrivalMs = (day: string) => localDateTimeToInstant(day, home.check_in_time ?? '00:00', home.timezone, 'earlier').getTime()
  const shortNotice = (day: string) => hours > 0 && arrivalMs(day) - now.getTime() < hours * 3_600_000
  return {
    closedByDefault: window === 0,
    arrivalRefusal(day: string): PublicStayNight['arrival_refusal'] {
      if (!arrivalWithinWindow(day)) return 'STAY_OUTSIDE_AVAILABILITY_WINDOW'
      if (shortNotice(day) && !rules?.allow_rtb_below_booking_lead_time) return 'STAY_ADVANCE_NOTICE_REQUIRED'
    },
    preparation: (night: Pick<StayNight, 'date' | 'available'>) => {
      if (!night.available) return false
      const nightTime = Date.parse(`${night.date}T00:00:00Z`)
      for (const date of occupied) if (Math.abs(date - nightTime) <= buffer * 86_400_000) return true
      return false
    },
    // A request needs time for the host to answer before check-in; an instant booking for today does not.
    arrivalOpen: (day: string) => !(review || shortNotice(day)) || arrivalMs(day) > now.getTime(),
    maxStay: (night: Pick<StayNight, 'max_stay'>) => night.max_stay ?? (longerRequests ? null : maximum),
    // A stay longer than the home's maximum, or arriving inside its advance notice, on a home that takes requests for one, is a request the host approves, even on Instant Book.
    confirmationMode: (night: Pick<StayNight, 'date' | 'max_stay'>, nights: number): LodgingConfirmationMode =>
      review || shortNotice(night.date) || (night.max_stay === null && longerRequests && nights > maximum!) ? 'review' : 'instant',
  }
}

function publicNight(night: Omit<StayNight, 'channel'>, today: string, lastDeparture: string, limits: ReturnType<typeof directStayLimits>): PublicStayNight {
  const arrivalRefusal = limits.arrivalRefusal(night.date)
  const preparation = limits.preparation(night)
  return {
    date: night.date,
    available: night.available && !limits.closedByDefault && !preparation && night.price_minor !== null && night.date >= today && night.date < lastDeparture,
    ...(arrivalRefusal ? { arrival_refusal: arrivalRefusal } : {}),
    ...(preparation ? { preparation: true } : {}),
    price_minor: night.price_minor,
    min_stay_arrival: night.min_stay_arrival,
    max_stay: limits.maxStay(night),
    closed_to_arrival: night.closed_to_arrival || Boolean(arrivalRefusal) || !limits.arrivalOpen(night.date),
    closed_to_departure: night.closed_to_departure,
  }
}

export function publicStayCalendarRead(organizationId: string | BatchQuery, product: BatchQuery, input: { from: unknown; to: unknown }, now: Date) {
  const utcToday = now.toISOString().slice(0, 10)
  // Read the requested nights inside every possible home-local horizon. Once the
  // home supplies its time zone, trim the result to that home's exact horizon.
  const earliest = addLocalDays(utcToday, -1)
  const latest = addLocalDays(utcToday, STAY_CALENDAR_DAYS + 1)
  const from = isStayDate(input.from) ? input.from : null
  const to = isStayDate(input.to) ? input.to : null
  const start = from && from > earliest ? from : earliest
  const departure = to && to < latest ? to : latest
  const queries = from && to && from < to && start <= departure
    ? homeNightsQueries(typeof organizationId === 'string' ? { query: '?', params: [organizationId] } : organizationId, product, start, addLocalDays(departure, 1), { preparation: true })
    : []
  return {
    queries: [...publicStayHomeQueries(organizationId, product), ...queries],
    calendar([rows, prices, ...nightRows]: D1Result[]): PublicStayCalendar {
      const home = publicStayHomeFrom(rows!, prices!)
      const requested = range(input)
      const today = homeToday(home.timezone, now)
      const limits = directStayLimits(home, now, today, nightRows)
      const lastDeparture = addLocalDays(today, STAY_CALENDAR_DAYS)
      const firstNight = requested.from < today ? today : requested.from
      const lastNight = requested.to > lastDeparture ? lastDeparture : requested.to
      const nights = firstNight > lastNight ? [] : homeNightsFrom([home], nightRows, firstNight, addLocalDays(lastNight, 1))[0]!
      return {
        home: { currency: home.currency, timezone: home.timezone, today, check_in_time: home.check_in_time, check_out_time: home.check_out_time, max_guests: home.max_guests, min_nights: home.min_nights, calendar_rules: home.calendar_rules, base_price_minor: home.base_price_minor },
        nights: nights.map(night => publicNight(night, today, lastDeparture, limits)),
      }
    },
  }
}

/** What a guest pays for a run of nights, checked against every rule the home offers. */
export interface StayQuote {
  product_id: string
  name: string
  location_id: string
  timezone: string
  currency: CurrencyCode
  tax_behavior: PriceTaxBehavior
  check_in_date: string
  check_out_date: string
  check_in_time: string | null
  check_out_time: string | null
  nights: number
  adults: number
  children: number
  infants: number
  nightly: Array<{ date: string; price_minor: number }>
  total_minor: number
  nightly_groups: Array<{ price_minor: number; nights: number; total_minor: number }>
  /** Guest comparison amounts derived from this quote; total_minor remains the booking amount. */
  price_summary: { basis: 'stay' | 'month'; amount_minor: number; display_amount_minor: number }
  /** The home's policy for a stay this long, or the non-refundable rate the guest chose; the guest books under it. */
  cancellation_policy: StayBookedPolicy
  /** How this stay is booked: instantly, or as a request the host approves (every stay at a home that reviews reservations, and a stay longer than the home's maximum or inside its advance notice where it takes requests for one). */
  confirmation_mode: LodgingConfirmationMode
  /** The rate this quote prices: the home's policy (refundable) or its non-refundable rate. */
  rate: StayRate
  /** Each rate the guest can choose, with the policy it books under and its total, where the home offers a non-refundable rate for a stay this long; null otherwise. */
  rates: Array<{ rate: StayRate; cancellation_policy: StayBookedPolicy; total_minor: number }> | null
}

export const STAY_RATES = ['refundable', 'non_refundable'] as const
export type StayRate = typeof STAY_RATES[number]

export interface StayQuoteInput { check_in_date: unknown; check_out_date: unknown; adults: unknown; children?: unknown; infants?: unknown; rate?: unknown }

/** A stay date is already a day on the home's calendar. Read its weekday without converting it to another clock. */
function stayEndpointClosed(date: string, flag: unknown, weekdays: readonly number[]): boolean {
  return Number(flag) === 1 || weekdays.includes(stayWeekday(date))
}

/**
 * Quote a stay at this home, or refuse it with the rule it breaks: the dates,
 * the guests, a night that is taken, closed or unpriced, closed to arrival or
 * departure, the minimum stay on arrival or through any night, or the
 * maximum stay. Every refusal names its code and the field it is about.
 */
function stayNightRestriction(stayed: readonly Omit<StayNight, 'channel'>[], departure: Omit<StayNight, 'channel'>, maxStay: number | null, checkInventory: boolean): { statusCode: number; code: string; message: string; field: string; detail?: Record<string, unknown> } | null {
  const arrival = stayed[0]
  if (!arrival) throw new Error('A stay interval requires at least one night')
  if (checkInventory) {
    const taken = stayed.filter(night => !night.available).map(night => night.date)
    if (taken.length) return { statusCode: 409, code: 'STAY_NIGHTS_UNAVAILABLE', message: 'Some of these nights are no longer available', field: 'check_in_date', detail: { dates: taken } }
  }
  const unpriced = stayed.find(night => night.price_minor === null)
  if (unpriced) return { statusCode: 409, code: 'STAY_NIGHT_UNPRICED', message: `${unpriced.date} has no nightly price yet`, field: 'check_in_date', detail: { date: unpriced.date } }
  if (arrival.closed_to_arrival) return { statusCode: 422, code: 'STAY_CLOSED_TO_ARRIVAL', message: `Guests cannot check in on ${arrival.date}`, field: 'check_in_date' }
  if (departure.closed_to_departure) return { statusCode: 422, code: 'STAY_CLOSED_TO_DEPARTURE', message: `Guests cannot check out on ${departure.date}`, field: 'check_out_date' }
  if (stayed.length < arrival.min_stay_arrival) return { statusCode: 422, code: 'STAY_MIN_NIGHTS', message: `Stays arriving on ${arrival.date} are at least ${arrival.min_stay_arrival} nights`, field: 'check_out_date', detail: { min_nights: arrival.min_stay_arrival } }
  if (maxStay !== null && stayed.length > maxStay) return { statusCode: 422, code: 'STAY_MAX_NIGHTS', message: `Stays arriving on ${arrival.date} are at most ${maxStay} nights`, field: 'check_out_date', detail: { max_nights: maxStay } }
  return null
}

export async function quoteStay(db: DbClient, organizationId: string, home: GuestStayHome, input: StayQuoteInput): Promise<StayQuote> {
  const queries = stayQuoteNightQueries(organizationId, home.product_id, input)
  const nights = queries.length ? await executeBatch(db, queries, { operation: 'Read quote nights' }) : []
  return quoteStayAvailability(home, input, nights)
}

/** Dates must bound the calendar read even before the home clock can validate them. */
export function stayQuoteNightQueries(organizationId: string, productId: string, input: Pick<StayQuoteInput, 'check_in_date' | 'check_out_date'>, { checkInventory = true } = {}): BatchQuery[] {
  const { check_in_date: from, check_out_date: until } = input
  if (!isStayDate(from) || !isStayDate(until) || from >= until || days(from, until) > MAX_STAY_NIGHTS) return []
  return homeNightsQueries({ query: '?', params: [organizationId] }, { query: '?', params: [productId] }, from, addLocalDays(until, 1), { checkInventory, preparation: true })
}

/** The booking discounts apply to the nightly prices before any payment terms. */
function stayNightPrices(home: Pick<StayHomeCore, 'calendar_rules'>, stayed: readonly (Pick<StayNight, 'date'> & { price_minor: number })[], rate: StayRate, today: string,
  stay: { nights: number; booked_on: string; check_in_date: string } = { nights: stayed.length, booked_on: today, check_in_date: stayed[0]!.date }) {
  const discount = stayPricingDiscount(home.calendar_rules?.pricing_rules, stay.nights, days(stay.booked_on, stay.check_in_date))
  return stayed.map(({ date, price_minor }) => {
    const standard = discount ? changeNightPrice(price_minor, -discount) : price_minor
    return { date, price_minor: rate === 'non_refundable' ? nonRefundableNightPrice(standard) : standard }
  })
}

/**
 * The saved guest price for a consecutive range, independent of whether the guest can book it: a stay of those nights booked
 * today, or those nights as part of `stay`, whose length and lead time (from the day it was booked to its check-in) set
 * their discounts, and whose length sets their cancellation tier.
 */
export function stayNightPriceTotal(home: StayPricedHome, nights: readonly Pick<StayNight, 'date' | 'price_minor' | 'cancellation_policy'>[], stay?: { nights: number; booked_on: string; check_in_date: string }): number | null {
  if (!nights.length || nights.some(night => night.price_minor === null)) return null
  // Part of a longer stay, the range has no arrival night of its own: the home's policy for the stay's length applies.
  const rate = bookedPolicyFor(stay?.nights ?? nights.length, home, stay ? null : nights[0]!.cancellation_policy) === 'non_refundable' ? 'non_refundable' : 'refundable'
  return stayNightPrices(home, nights.map(night => ({ date: night.date, price_minor: night.price_minor! })), rate, homeToday(home.timezone), stay).reduce((total, night) => total + night.price_minor, 0)
}

/** What of a home prices a run of its nights. */
export type StayPricedHome = Pick<StayCalendarHome, 'timezone' | 'calendar_rules' | 'cancellation_policy' | 'long_term_cancellation_policy'>

/** The nights a stay gained past its old check-out: the first of them, how many, and what they are worth in the stay's currency, null when the home has no price for one of them. */
export interface StayExtension { from: string; nights: number; amount_minor: number | null }

/**
 * What moving a stay's check-out later added: the nights of [old check-out, new check-out), at a monthly rate
 * the months they add to its total, otherwise those nights at the home's nightly prices, with the discounts and
 * cancellation tier of the whole new stay as booked (its length, and its lead time from the day it was booked to check-in), or no amount when one of those nights has no price. Null when no night was added or check-in moved. `added` is the home and those nights, read by
 * `stayExtensionNightsQueries`; a stay at a monthly rate needs none.
 */
export function stayExtension(before: Pick<Stay, 'check_in_date' | 'check_out_date' | 'created_at' | 'timezone'>, after: Pick<Stay, 'check_in_date' | 'check_out_date' | 'monthly_rate_minor'> & { rent_earlier_rates?: RentEarlierRates },
  added: { home: StayPricedHome; nights: readonly Pick<StayNight, 'date' | 'price_minor' | 'cancellation_policy'>[] } | null): StayExtension | null {
  if (after.check_in_date !== before.check_in_date || after.check_out_date <= before.check_out_date) return null
  const from = before.check_out_date
  const nights = days(from, after.check_out_date)
  const rate = after.monthly_rate_minor
  if (rate !== null) {
    return { from, nights, amount_minor: monthlyRateTotal({ ...after, monthly_rate_minor: rate }) - monthlyRateTotal({ ...after, check_out_date: before.check_out_date, monthly_rate_minor: rate }) }
  }
  const dates = nightDates([[from, after.check_out_date]])
  if (!added || added.nights.length !== dates.length || added.nights.some((night, index) => night.date !== dates[index])) {
    throw new Error(`The nights read for the extension of ${from} to ${after.check_out_date} are not those nights`)
  }
  return { from, nights, amount_minor: stayNightPriceTotal(added.home, added.nights,
    { nights: days(after.check_in_date, after.check_out_date), booked_on: localDateAt(new Date(before.created_at), before.timezone), check_in_date: after.check_in_date }) }
}

/** The home a stay is at and its nights of [from, to) with their prices, as statements of a caller's batch; `organization` is SQL naming the organization. */
export function stayExtensionNightsQueries(organization: BatchQuery, stayId: string, from: string, to: string): BatchQuery[] {
  const home: BatchQuery = { query: `SELECT product_id FROM bookings WHERE organization_id = ${organization.query} AND id = ? AND product_session_id IS NULL`, params: [...organization.params ?? [], stayId] }
  // The home the booking is at, a removed one too: a past stay there still has its dates corrected.
  return [...stayHomeQueries(organization, home, { sql: '1', params: [] }, 'card', false, undefined, BATCH_VIEWER, 'booked'), ...homeNightsQueries(organization, home, from, to, { checkInventory: false })]
}

/** The rows of `stayExtensionNightsQueries`. */
export function stayExtensionNightsFrom([homes, prices, nights]: D1Result[], from: string, to: string) {
  const [home] = stayHomesFrom(homes!, prices!, selected => selected)
  if (!home) throw new Error('The stay’s home was not read with its nights')
  return { home, nights: homeNightsFrom([home], [nights!], from, to)[0]! }
}

export function quoteStayAvailability(home: GuestStayHome, input: StayQuoteInput, nights: D1Result[], { checkInventory = true } = {}): StayQuote {
  const checkIn = date(input.check_in_date, 'check_in_date')
  const checkOut = date(input.check_out_date, 'check_out_date')
  const now = new Date()
  const today = homeToday(home.timezone, now)
  if (checkIn < today) fail(422, 'STAY_CHECK_IN_PAST', 'Check-in cannot be before today where the home is', 'check_in_date', { today })
  const count_ = days(checkIn, checkOut)
  if (count_ < 1) fail(422, 'INVALID_DATE', 'check_out_date must be after check_in_date', 'check_out_date')
  if (count_ > MAX_STAY_NIGHTS) fail(422, 'STAY_TOO_LONG', `A stay is at most ${MAX_STAY_NIGHTS} nights`, 'check_out_date', { max_nights: MAX_STAY_NIGHTS })
  assertStayCheckoutHorizon(checkOut, today)
  const limits = directStayLimits(home, now, today, nights)
  const arrivalRefusal = limits.arrivalRefusal(checkIn)
  if (arrivalRefusal === 'STAY_OUTSIDE_AVAILABILITY_WINDOW') fail(422, arrivalRefusal, 'Check-in is beyond the home’s availability window', 'check_in_date')
  if (arrivalRefusal === 'STAY_ADVANCE_NOTICE_REQUIRED') fail(422, arrivalRefusal, 'Check-in is inside the home’s advance notice period', 'check_in_date')
  if (!limits.arrivalOpen(checkIn)) fail(409, 'STAY_REQUEST_CHECK_IN_PASSED', 'Choose a check-in time that has not passed.', 'check_in_date')
  const adults = count(input.adults, 'adults', 1)
  const children = count(input.children ?? 0, 'children', 0)
  const infants = count(input.infants ?? 0, 'infants', 0)
  if (adults + children > home.max_guests) fail(422, 'STAY_TOO_MANY_GUESTS', `This home sleeps at most ${home.max_guests} guests`, 'adults', { max_guests: home.max_guests })
  // The check-out day is read too: closed to departure is a rule of that day.
  const to = addLocalDays(checkOut, 1)
  const [all] = homeNightsFrom([home], nights, checkIn, to)
  const stayed = all!.slice(0, count_)
  const departure = all![count_]!
  if (stayed.some(limits.preparation)) fail(422, 'STAY_PREPARATION_TIME', 'The host needs preparation time between stays', 'check_in_date')
  const restriction = stayNightRestriction(stayed, departure, limits.maxStay(stayed[0]!), checkInventory)
  if (restriction) fail(restriction.statusCode, restriction.code, restriction.message, restriction.field, restriction.detail)
  if (home.base_price_tax_behavior === null) fail(409, 'STAY_BASE_PRICE_REQUIRED', 'This home has no base nightly price', 'base_price_minor')
  const cancellationPolicy = bookedPolicyFor(count_, home, stayed[0]!.cancellation_policy)
  if (!cancellationPolicy) fail(409, 'STAY_CANCELLATION_POLICY_REQUIRED', `This home has no cancellation policy for stays of ${count_ >= LONG_TERM_STAY_NIGHTS ? `${LONG_TERM_STAY_NIGHTS} nights or more` : `under ${LONG_TERM_STAY_NIGHTS} nights`}`, count_ >= LONG_TERM_STAY_NIGHTS ? 'long_term_cancellation_policy' : 'cancellation_policy')
  const forced = cancellationPolicy === 'non_refundable'
  const offered = nonRefundableOffered(count_, home.non_refundable_option, cancellationPolicy, days(today, checkIn))
  const requested: StayRate = input.rate === undefined || input.rate === null ? 'refundable'
    : STAY_RATES.includes(input.rate as StayRate) ? input.rate as StayRate : fail(422, 'INVALID_STAY_RATE', 'rate must be refundable or non_refundable', 'rate')
  const rate = forced ? 'non_refundable' : requested
  if (rate === 'non_refundable' && !forced && !offered) fail(409, 'STAY_NON_REFUNDABLE_UNAVAILABLE', 'This home has no non-refundable rate for this stay', 'rate')
  const prices = stayed.map(night => ({ date: night.date, price_minor: night.price_minor! }))
  const nightly = stayNightPrices(home, prices, rate, today)
  const sumOf = (nights: typeof nightly) => nights.reduce((sum, night) => sum + night.price_minor, 0)
  const total = sumOf(nightly)
  if (!Number.isSafeInteger(total) || total < 1) fail(409, 'STAY_TOTAL_INVALID', 'These nights have no amount to pay', 'check_in_date')
  const monthly = count_ >= LONG_TERM_STAY_NIGHTS
  // Airbnb's average monthly comparison is a 30-night equivalent, independent of payment timing.
  const denominator = BigInt(monthly ? count_ : 1)
  const numerator = BigInt(total) * (monthly ? 30n : 1n)
  const amount = Number((numerator + denominator / 2n) / denominator)
  const unit = 10 ** currencyFractionDigits(home.currency)
  const displayAmount = Number((BigInt(amount) + BigInt(unit) - 1n) / BigInt(unit) * BigInt(unit))
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(displayAmount)) fail(409, 'STAY_TOTAL_INVALID', 'These nights have no valid comparison amount', 'check_in_date')
  return {
    product_id: home.product_id, name: home.name, location_id: home.location_id, timezone: home.timezone, currency: home.currency, tax_behavior: home.base_price_tax_behavior,
    check_in_date: checkIn, check_out_date: checkOut, check_in_time: home.check_in_time, check_out_time: home.check_out_time,
    nights: count_, adults, children, infants, nightly, total_minor: total, cancellation_policy: rate === 'non_refundable' ? 'non_refundable' : cancellationPolicy,
    confirmation_mode: limits.confirmationMode(stayed[0]!, count_), rate, rates: offered ? [
      { rate: 'refundable', cancellation_policy: cancellationPolicy, total_minor: rate === 'refundable' ? total : sumOf(stayNightPrices(home, prices, 'refundable', today)) },
      { rate: 'non_refundable', cancellation_policy: 'non_refundable', total_minor: rate === 'non_refundable' ? total : sumOf(stayNightPrices(home, prices, 'non_refundable', today)) },
    ] : null,
    nightly_groups: stayNightlyGroups(nightly.map(night => night.price_minor)).map(group => ({ price_minor: group.price, nights: group.nights, total_minor: group.price * group.nights })),
    price_summary: { basis: monthly ? 'month' : 'stay', amount_minor: amount, display_amount_minor: displayAmount },
  }

}

/**
 * Freeze a new direct request or checkout against the config that decided it: how the home confirms, its advance notice and whether it takes requests
 * inside it. `directStayLimits` is the one rule for those; the write only holds that what it read still stands. With no notice the switch decides nothing.
 */
export function stayBookingConfigGuard(organizationId: string, home: Pick<ReturnType<typeof publicStayHomeFrom>, 'product_id' | 'confirmation_mode' | 'calendar_rules'>): BatchQuery {
  const exception = home.calendar_rules?.allow_rtb_below_booking_lead_time
  return {
    query: `EXISTS (SELECT 1 FROM product_booking_configs WHERE organization_id = ? AND product_id = ? AND unit = 'nights' AND confirmation_mode = ?
      AND json_extract(calendar_rules, '$.booking_lead_time') IS ?
      AND (COALESCE(json_extract(calendar_rules, '$.booking_lead_time'), 0) = 0 OR json_extract(calendar_rules, '$.allow_rtb_below_booking_lead_time') IS ?))`,
    params: [organizationId, home.product_id, home.confirmation_mode, home.calendar_rules?.booking_lead_time ?? null, exception === undefined ? null : Number(exception)],
  }
}

/** The home must still be bookable and its nights open when the booking is saved. */
function publicStayHoldPredicate(input: StayAvailability) {
  return {
    query: `EXISTS (SELECT 1 FROM products p JOIN product_stay_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
              JOIN product_booking_configs cfg ON cfg.organization_id = c.organization_id AND cfg.product_id = c.product_id AND cfg.unit = 'nights'
              WHERE p.organization_id = ? AND p.id = ? AND ${PUBLIC_STAY_SQL}
              AND NOT EXISTS (SELECT 1 FROM occupied_stay_nights n
                WHERE n.organization_id = cfg.organization_id AND n.product_id = cfg.product_id
                AND ${preparationDaysSql} > 0
                AND n.date >= ${preparationDateSql('-', preparationDaysSql)}
                AND n.date < ${preparationDateSql('+', preparationDaysSql)}))
            AND NOT EXISTS (SELECT 1 FROM product_stay_configs closure_target, json_each(?) dates WHERE closure_target.organization_id = ? AND closure_target.product_id = ? AND ${stayHostClosedSql('closure_target', 'dates.value')})`,
    params: [input.organizationId, input.productId, input.checkIn, input.checkOut, JSON.stringify(nightDates([[input.checkIn, input.checkOut]])), input.organizationId, input.productId],
  }
}

/** The checkout's frozen quote and guest details. */
export interface CheckoutStay {
  quote: Pick<StayQuote, 'product_id' | 'check_in_date' | 'check_out_date' | 'adults' | 'children' | 'infants' | 'total_minor' | 'currency' | 'cancellation_policy'>
  /** `answers` are the home's questions as the guest answered them, frozen with the purchase. */
  guest: { name: string; email: string; phone: string | null; notes: string | null; answers?: FormAnswerSnapshot[] }
}

/** The checkout home's clock, variant and title. */
export type CheckoutHome = Pick<StayHome, 'name' | 'location_id' | 'timezone' | 'check_in_time' | 'check_out_time' | 'variant_id'>

/** The terms a guest paying for nights on the site agreed to: the home's guest terms, the whole amount paid online, and the cancellation policy they booked under. */
export function stayCheckoutPolicy(guestTerms: BookingPolicy, quote: CheckoutStay['quote'] & { tax_behavior: PriceTaxBehavior }): BookingPolicy {
  return { ...guestTerms, payment: { basis: 'per_booking', unit_amount: quote.total_minor, currency: quote.currency, tax_behavior: quote.tax_behavior, min_party_size: null, prepayment: null }, cancellation: quote.cancellation_policy }
}

/** Both parties have up to one day, ending before the stay's check-in. */
export function stayRequestDeadline(now: string, startsAt: string, timezone: string): string {
  const arrival = isBookingDay(startsAt) ? localDateTimeToInstant(startsAt, '00:00', timezone, 'earlier').toISOString() : startsAt
  return new Date(Math.min(Date.parse(now) + 86_400_000, Date.parse(arrival))).toISOString()
}

type StayAvailability = { organizationId: string; productId: string; checkIn: string; checkOut: string; exceptBookingId?: string }
/**
 * Whether no older claim holds any of these nights. A stay added later never counts against the guest's request.
 * `channelHolds` also counts a channel's reservation that arrived later: a guest's request is not approved onto nights a channel has sold.
 */
export function stayNightsHeldFirst({ organizationId, productId, checkIn, checkOut, bookingId, channelHolds = false }: Omit<StayAvailability, 'exceptBookingId'> & { bookingId: string; channelHolds?: boolean }) {
  return {
    query: `NOT EXISTS (SELECT 1 FROM occupied_stay_nights held
      LEFT JOIN occupied_stay_nights mine ON mine.booking_id = ? AND mine.date = held.date AND mine.organization_id = held.organization_id AND mine.product_id = held.product_id
      ${channelHolds ? 'JOIN bookings b ON b.id = held.booking_id AND b.organization_id = held.organization_id' : ''}
      WHERE held.organization_id = ? AND held.product_id = ? AND held.date >= ? AND held.date < ? AND held.booking_id <> ?
        AND (mine.booking_id IS NULL OR (${heldNightBeforeSql('held', 'mine')})${channelHolds ? " OR b.owner = 'channel'" : ''}))`,
    params: [bookingId, organizationId, productId, checkIn, checkOut, bookingId],
  }
}

export function approvedStayPaymentPredicate(input: {
  organizationId: string; productId: string; checkIn: string; checkOut: string;
  bookingId: string; buyerUserId: string; conversationId: string; version: number; through: string
}) {
  const { organizationId, bookingId, buyerUserId, conversationId, version, through } = input
  // The guest who asked first is not blocked by a stay the host added on those nights afterwards.
  const inventory = stayNightsHeldFirst({ ...input, channelHolds: true })
  return {
    query: `EXISTS (SELECT 1 FROM bookings b JOIN conversations r ON r.booking_id=b.id AND r.organization_id=b.organization_id
      WHERE b.organization_id=? AND b.id=? AND b.user_id=? AND b.version=? AND b.status='pending' AND b.owner='app'
        AND b.channel='direct' AND b.product_session_id IS NULL AND r.id=? AND r.kind='booking'
        AND r.user_id=b.user_id AND ${CURRENT_GUEST_SQL('r')} AND ${stayRequestRespondBySql('b')} IS NOT NULL
        AND b.product_id=? AND json_extract(b.policy_json, '$.stay_request.quote.check_in_date')=?
        AND json_extract(b.policy_json, '$.stay_request.quote.check_out_date')=? AND ${inventory.query}
        AND (SELECT count(*) FROM stay_nights n WHERE n.organization_id=b.organization_id AND n.product_id=b.product_id
          AND n.booking_id=b.id AND n.date >= json_extract(b.policy_json, '$.stay_request.quote.check_in_date')
          AND n.date < json_extract(b.policy_json, '$.stay_request.quote.check_out_date')) = json_extract(b.policy_json, '$.stay_request.quote.nights')
        AND ${stayRequestPayBySql('r.id')} > ?)`,
    params: [organizationId, bookingId, buyerUserId, version, conversationId, input.productId, input.checkIn, input.checkOut, ...inventory.params, through],
  }
}

/** The guest's request and price are one booking, with the same night claim used for every other stay. */
export async function createStayRequest(db: DbClient, env: StayMutationEnv, input: {
  organizationId: string; buyerUserId: string; key: string; fingerprint: string; home: ReturnType<typeof publicStayHomeFrom>; quote: StayQuote;
  guest: CheckoutStay['guest']; locale: string; ipHash: string; policy: BookingPolicy
  /** How the guest arrived on the website (bookings.website_source). */
  websiteSource: string | null
}) {
  const { organizationId, buyerUserId, key, fingerprint, home, quote, guest } = input
  const bookingId = crypto.randomUUID()
  const conversationId = crypto.randomUUID()
  const now = new Date().toISOString()
  const window = stayWindow({ ...quote, arrival_time: null }, home)
  const respondBy = stayRequestDeadline(now, window.starts_at, quote.timezone)
  if (respondBy <= now) fail(409, 'STAY_REQUEST_CHECK_IN_PASSED', 'Choose a check-in time that has not passed.', 'check_in_date')
  const policy = input.policy
  const stayRequest = { respond_by: respondBy, quote }
  const publicNights = publicStayHoldPredicate({ organizationId, productId: home.product_id, checkIn: quote.check_in_date, checkOut: quote.check_out_date })
  const config = stayBookingConfigGuard(organizationId, home)
  const contact = threadPayloadForGuest({ ...guest, locale: input.locale, ipHash: input.ipHash })
  contact.provenance = { source: 'website', external_reference: null, actor_user_id: null, idempotency_key: key, fingerprint,
    guest_acknowledgement: true, creation_kind: 'ordinary', creation_status: 'pending', followups_completed: false }
  try {
    await executeBatch(db, [{
      query: `INSERT INTO bookings (id, organization_id, user_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone,
                  party_size, adults, children, infants, status, answers, policy_json, total_minor, currency, idempotency_key, website_source, received_at, created_at, updated_at, deposit_minor)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT deposit_minor FROM product_booking_configs WHERE organization_id = ? AND product_id = ?) WHERE ${publicNights.query} AND ${config.query}
              ON CONFLICT(organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      params: [bookingId, organizationId, buyerUserId, home.product_id, home.variant_id, home.location_id, window.starts_at, window.ends_at, quote.timezone,
        quote.adults + quote.children, quote.adults, quote.children, quote.infants, JSON.stringify(guest.answers ?? []), JSON.stringify({ ...policy, stay_request: stayRequest }),
        quote.total_minor, quote.currency, key, input.websiteSource, now, now, now, organizationId, home.product_id, ...publicNights.params!, ...config.params!],
    }, assertBookingBatchWrite({ query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id=? AND id=?)', params: [organizationId, bookingId] }),
    ...reconcileNightsQueries(organizationId, bookingId, { ...window, updated_at: now, version: 1, product_id: home.product_id,
      check_in_date: quote.check_in_date, check_out_date: quote.check_out_date }),
    ...requestInsertQueries({
      id: conversationId, kind: 'booking', organization_id: organizationId, location_id: home.location_id, booking_id: bookingId,
      user_id: buyerUserId, payload: contact, created_at: now,
    }, { query: 'SELECT 1 FROM bookings WHERE id=?', params: [bookingId] }, {
      opening: openingSentence({ kind: 'stay', homeTitle: quote.name, checkIn: quote.check_in_date, checkOut: quote.check_out_date,
        guests: quote.adults + quote.children, guestName: guest.name, guestPhone: guest.phone, answers: guest.answers ?? [] }),
      note: guest.notes,
    }),
    ...conversationTaskQueries(conversationId, now)], { operation: 'Request a stay' })
  } catch (cause) {
    if (bookingBatchWriteRefused(cause)) fail(409, 'STAY_NIGHTS_UNAVAILABLE', 'Some of these nights are no longer available.', 'check_in_date')
    throw cause
  }
  return publishStayRequest(db, env, organizationId, bookingId)
}

/** The public request is complete only when its calendar and conversation are visible. */
export async function publishStayRequest(db: DbClient, env: StayMutationEnv, organizationId: string, bookingId: string) {
  const access: StayAccess = { organizationId, actorId: 'system', manage: true }
  return publishBookingNights(env, organizationId, await getStay(db, access, bookingId), [])
}

/** A cancelled stay frees every night it held, slept or not, at whichever home holds it: a cancelled booking is read by no calendar. An early departure is `actual_check_out_date`, not a cancellation. */
export function stayNightReleaseQueries(stay: Pick<Stay, 'id' | 'version'>, organizationId: string, now: string): BatchQuery[] {
  return [{
    query: `DELETE FROM stay_nights WHERE organization_id = ? AND booking_id = ?
      AND EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND version = ? AND updated_at = ? AND status = 'cancelled')`,
    params: [organizationId, stay.id, organizationId, stay.id, stay.version + 1, now],
  }]
}

async function cancelUnpaidStayRequest(db: DbClient, env: StayMutationEnv, organizationId: string, stay: Stay, now: string, buyerUserId?: string) {
  const reason = buyerUserId ? 'guest_withdrew' : 'stay_request_expired'
  const [result] = await executeBatch(db, [
    bookingStatusQuery({ organizationId, bookingId: stay.id, status: 'cancelled', reason, now, guard: {
      query: `status='pending' AND version=? AND owner='app' AND channel='direct' AND product_session_id IS NULL
        AND ${stayRequestRespondBySql('bookings')} IS NOT NULL AND ${noStayRequestPaymentInFlightSql('?')}
        AND ${buyerUserId ? `user_id=? AND EXISTS (SELECT 1 FROM conversations r WHERE r.id=? AND r.user_id=bookings.user_id AND ${CURRENT_GUEST_SQL('r')})`
          : `COALESCE(${stayRequestPayBySql('?')}, ${stayRequestRespondBySql('bookings')}) <= ?`}`,
      params: [stay.version, stay.conversation_id, now, ...(buyerUserId ? [buyerUserId, stay.conversation_id] : [stay.conversation_id, now])],
    } }),
    ...stayNightReleaseQueries(stay, organizationId, now),
    ...messageQueries({
      conversationId: stay.conversation_id, authorKind: buyerUserId ? 'guest' : PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: buyerUserId ?? null,
      eventName: 'booking.cancel', body: buyerUserId ? 'The guest withdrew their stay request.' : 'The stay request expired.',
      occurredAt: now, dedupeKey: `booking:${stay.id}:${reason}`,
      guard: { sql: "EXISTS (SELECT 1 FROM bookings b WHERE b.id=c.booking_id AND b.organization_id=c.organization_id AND b.version=? AND b.updated_at=? AND b.cancellation_reason=?)",
        params: [stay.version + 1, now, reason] },
    }).queries,
    ...conversationTaskQueries(stay.conversation_id, now),
  ], { operation: 'Release unpaid stay request' })
  if (result?.results.length !== 1) return null
  return publishStayRequest(db, env, organizationId, stay.id)
}

/** Release a request at its stored deadline, including replay of an expired booking's publication. */
export async function expireStayRequest(db: DbClient, env: StayMutationEnv, organizationId: string, bookingId: string): Promise<void> {
  const row = await queryFirst<Record<string, unknown>>(db, `SELECT ${STAY_COLUMNS} FROM ${STAY_FROM}
    WHERE s.organization_id = ? AND s.id = ? AND s.product_session_id IS NULL AND s.owner = 'app' AND s.channel = 'direct'
      AND ${stayRequestRespondBySql('s')} IS NOT NULL`, [organizationId, bookingId])
  if (!row) return
  const stay = mapStay(row)
  if (stay.status === 'pending') {
    await cancelUnpaidStayRequest(db, env, organizationId, stay, new Date().toISOString())
  } else if (stay.status === 'cancelled' && stay.cancellation_reason === 'stay_request_expired') {
    await publishStayRequest(db, env, organizationId, stay.id)
  }
}

/** Publish currently due stay requests and return the next deadline. */
export async function dispatchStayCheckoutDeadlines(env: CloudflareEnv, organizationId: string, now: number): Promise<number | null> {
  const instant = new Date(now).toISOString()
  const checkout = await queryAll<{ id: string | null; due_at: string | null }>(env.DB, `
    WITH deadlines AS (
      SELECT b.id, MAX(COALESCE(${stayRequestPayBySql('c.id')}, ${stayRequestRespondBySql('b')}), COALESCE((
        SELECT MAX(h.expires_at) FROM payment_checkout_holds h JOIN payments p ON p.id = h.payment_id AND p.organization_id = h.organization_id
        WHERE h.organization_id = b.organization_id AND h.conversation_id = c.id AND h.status = 'active'
          AND json_type(p.review_json, '$.confirmation_started_at') = 'text'
      ), '')) AS due_at
      FROM bookings b JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
      WHERE b.organization_id = ? AND b.status = 'pending' AND b.product_session_id IS NULL AND b.owner = 'app' AND b.channel = 'direct'
        AND ${stayRequestRespondBySql('b')} IS NOT NULL
    )
    SELECT id, due_at FROM deadlines WHERE due_at <= ?
    UNION ALL SELECT NULL, MIN(due_at) FROM deadlines WHERE due_at > ?`, [organizationId, instant, instant])
  for (const row of checkout) {
    if (row.id !== null) await publishEvent(env, { type: 'stay.checkout_expired', organization_id: organizationId, kind: 'request', id: row.id })
  }
  const next = checkout.find(row => row.id === null)?.due_at
  try {
    const installment = await dispatchTaxedStandardInstallments(env, organizationId, now)
    return next ? Math.min(Date.parse(next), installment ?? Infinity) : installment
  } catch (error) {
    if (!next) throw error
    const installment = error instanceof BusinessWakeFailure ? error.next : null
    throw new BusinessWakeFailure([error], 'Stripe installment collection could not start', Math.min(Date.parse(next), installment ?? Infinity))
  }
}

/** Read the approved booking under its guest, using the terms accepted with the request. */
export async function readApprovedStayCheckout(db: DbClient, organizationId: string, bookingId: string, buyerUserId: string) {
  const now = new Date().toISOString()
  const approved = await queryFirst<{ policy_json: string; conversation_id: string; version: number; pay_by: string | null; in_flight: number; tax_code: string | null }>(db, `
    SELECT b.policy_json, r.id AS conversation_id, b.version, p.tax_code, ${stayRequestPayBySql('r.id')} AS pay_by, NOT (${noStayRequestPaymentInFlightSql('r.id')}) AS in_flight
      FROM bookings b JOIN conversations r ON r.booking_id=b.id AND r.organization_id=b.organization_id AND r.kind='booking'
      JOIN products p ON p.id=b.product_id AND p.organization_id=b.organization_id
     WHERE b.organization_id=? AND b.id=? AND b.user_id=? AND r.user_id=b.user_id AND ${CURRENT_GUEST_SQL('r')}
       AND b.owner='app' AND b.channel='direct' AND b.product_session_id IS NULL AND b.status='pending'`,
  [now, organizationId, bookingId, buyerUserId])
  if (!approved?.pay_by || !isValidInstant(approved.pay_by) || (approved.pay_by <= now && approved.in_flight !== 1)) {
    fail(409, 'STAY_REQUEST_NOT_PAYABLE', 'This stay request is no longer available to pay.', 'booking_id')
  }
  const policy = parseBookingPolicy(approved.policy_json)
  const stored: unknown = JSON.parse(approved.policy_json)
  const request = isRecord(stored) ? stored.stay_request : null
  const quote = isRecord(request) ? request.quote : null
  if (!isRecord(quote) || !policy.payment || quote.total_minor !== policy.payment.unit_amount || quote.currency !== policy.payment.currency
    || quote.tax_behavior !== policy.payment.tax_behavior || quote.cancellation_policy !== policy.cancellation || !Array.isArray(quote.nightly)) {
    throw new Error('The approved stay has no valid frozen quote')
  }
  const [conversation, stay, note] = await Promise.all([
    readGuestConversation(db, buyerUserId, approved.conversation_id),
    storedStay(db, organizationId, bookingId),
    queryFirst<{ body: string | null }>(db, 'SELECT body FROM messages WHERE conversation_id=? AND event_name=?', [approved.conversation_id, GUEST_NOTE_EVENT]),
  ])
  const thread = conversation?.kind === 'booking' && conversation.organization_id === organizationId
    && conversation.booking_id === bookingId && conversation.user_id === buyerUserId ? await validateGuestRequest(db, conversation) : null
  if (thread?.kind !== 'booking' || !thread.payload.guest.name || !thread.payload.guest.email || quote.product_id !== stay.product_id
    || quote.check_in_date !== stay.check_in_date || quote.check_out_date !== stay.check_out_date || quote.timezone !== stay.timezone) {
    throw new Error('The approved stay no longer matches its guest or frozen quote')
  }
  const guest: CheckoutStay['guest'] = { ...thread.payload.guest, name: thread.payload.guest.name, email: thread.payload.guest.email, notes: note?.body ?? null, answers: stay.answers }
  return { quote: quote as unknown as StayQuote, guest, policy, taxCode: approved.tax_code,
    expiresAt: approved.pay_by, conversationId: approved.conversation_id, version: approved.version }
}

export function checkoutStayChangedEvent(input: {
  organizationId: string; stayId: string; productId: string; locationId: string;
  version: number; range: readonly [string, string] | null; endsAt: string;
}): Extract<DomainEvent, { type: 'stay.changed' }> {
  return {
    type: 'stay.changed', checkout_saved: true, organization_id: input.organizationId,
    booking_id: input.stayId, product_id: input.productId, location_id: input.locationId,
    version: input.version, nights_changed: input.range !== null,
    push_ranges: input.range ? [input.range] : [], review_due_at: bookingReviewDueAt(input.endsAt), quiet: false, task_ids: [],
  }
}

/** Save the confirmed stay, claim its nights and open its conversation in one batch. */
export function stayFromCheckoutQueries(input: { organizationId: string; stayId: string; paymentId: string; buyerUserId: string; now: string; stay: CheckoutStay; home: CheckoutHome; policy: string; availability: BatchQuery
  /** How the guest who paid arrived on the website (bookings.website_source). */
  websiteSource: string | null }): BatchQuery[] {
  const { quote, guest } = input.stay
  const window = stayWindow({ check_in_date: quote.check_in_date, check_out_date: quote.check_out_date, arrival_time: null }, input.home)
  const bookable = publicStayHoldPredicate({ organizationId: input.organizationId, productId: quote.product_id, checkIn: quote.check_in_date, checkOut: quote.check_out_date })
  const requestId = crypto.randomUUID()
  return [
    {
      query: `INSERT INTO bookings (id, organization_id, user_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, adults, children, infants,
                status, answers, policy_json, total_minor, currency, idempotency_key, version, channel, owner, website_source, received_at, created_at, updated_at, deposit_minor)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, 1, 'direct', 'app', ?, ?, ?, ?, (SELECT deposit_minor FROM product_booking_configs WHERE organization_id = ? AND product_id = ?)
               WHERE EXISTS (SELECT 1 FROM payments WHERE id = ? AND organization_id = ? AND refunded_amount = 0) AND (${input.availability.query}) AND (${bookable.query})`,
      params: [input.stayId, input.organizationId, input.buyerUserId, quote.product_id, input.home.variant_id, input.home.location_id, window.starts_at, window.ends_at, input.home.timezone,
        quote.adults + quote.children, quote.adults, quote.children, quote.infants, JSON.stringify(guest.answers ?? []), input.policy, quote.total_minor, quote.currency, `checkout:${input.paymentId}`,
        input.websiteSource, input.now, input.now, input.now, input.organizationId, quote.product_id, input.paymentId, input.organizationId, ...(input.availability.params ?? []), ...bookable.params],
      event: checkoutStayChangedEvent({ organizationId: input.organizationId, stayId: input.stayId, productId: quote.product_id,
        locationId: input.home.location_id, version: 1, range: [quote.check_in_date, quote.check_out_date], endsAt: window.ends_at }),
    },
    organizationEventQuery({ organizationId: input.organizationId, locationId: input.home.location_id, actorId: null, eventType: 'stay.created', entityType: 'stay', entityId: input.stayId, metadata: { channel: 'direct', payment_id: input.paymentId }, onlyIfPreviousChangedOneRow: true }),
    assertBookingBatchWrite({ query: 'EXISTS (SELECT 1 FROM bookings WHERE organization_id=? AND id=?)', params: [input.organizationId, input.stayId] }),
    ...reconcileNightsQueries(input.organizationId, input.stayId, { updated_at: input.now, version: 1, product_id: quote.product_id, ...window, check_in_date: quote.check_in_date, check_out_date: quote.check_out_date }),
    ...bookingConversationQueries({ organizationId: input.organizationId, bookingId: input.stayId, requestId, locationId: input.home.location_id, userId: input.buyerUserId, now: input.now,
      guest: { name: guest.name, email: guest.email, phone: guest.phone } }),
    // The stay's own message opens its conversation, then the guest's note.
    ...openingMessageQueries({ conversationId: requestId, at: input.now, guestUserId: input.buyerUserId, openedByUserId: input.buyerUserId, note: guest.notes,
      body: openingSentence({ kind: 'stay', homeTitle: input.home.name, checkIn: quote.check_in_date, checkOut: quote.check_out_date, guests: quote.adults + quote.children,
        guestName: guest.name, guestPhone: guest.phone, answers: guest.answers ?? [] }) }),
  ]
}

/** Schedule turnover and cache updates after the checkout saves its booking. */
async function completeStayFromCheckout(db: DbClient, env: CloudflareEnv, organizationId: string, stayId: string, deferAlertFailure: (failure: AggregateError) => void): Promise<void> {
  const stay = await storedStay(db, organizationId, stayId)
  const change = { organizationId, before: null, after: stay }
  const { queries } = await turnoverTaskQueries(db, { ...change, now: new Date().toISOString() })
  const results = await executeTurnoverBatch(db, [
    ...queries,
    publicResourceCacheInvalidationQuery(organizationId, 'guest-thread-create'),
    // Redelivery also announces committed tasks if the previous queue send failed.
    turnoverTaskIdsQuery(organizationId, stay),
  ], { operation: 'Complete checkout stay turnover and cache invalidation' })
  const taskIds = changedTaskIds(results)
  if (taskIds.length) {
    const { postJobs } = await import('~/server/domain/cleaner-jobs')
    await postJobs(env, db, organizationId, taskIds, false, null, deferAlertFailure)
  }
}

/** The stay a captured checkout made, read for its confirmation. */
export async function readCheckoutStay(db: DbClient, organizationId: string, stayId: string): Promise<Stay & { home: StayHome }> {
  const stay = await storedStay(db, organizationId, stayId)
  const [home] = await stayHomesWhere(db, organizationId, stay.product_id, { sql: '1 = 1', params: [] })
  if (!home) throw new Error(`Stay ${stayId} has no home`)
  return { ...stay, home }
}

/** Channel reservation values by arrival date. A reservation amount is never a bank-transfer record. */
export function channelReservationAmountQuery(organizationId: string | { sql: string }, from: string, until: string): BatchQuery {
  // The arrival day is read in each home's clock; SQL narrows by instants a day wider either side.
  return {
    query: `SELECT b.channel, b.currency, b.total_minor, b.starts_at, b.timezone
       FROM bookings b
      WHERE b.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
        AND b.owner = 'channel' AND b.status = 'confirmed' AND b.product_session_id IS NULL
        AND b.starts_at >= ? AND b.starts_at < ?`,
    params: [...(typeof organizationId === 'string' ? [organizationId] : []), addLocalDays(from, -1), `${addLocalDays(until, 1)}T14:00:00.000Z`],
  }
}

/** Each month's channel reservations by arrival day in the home's clock; `upcoming` and `upcoming_count` are the part arriving after today there. */
export function channelReservationAmounts(result: D1Result, year: number, now = new Date()) {
  const reservations = result.results as Array<{ channel: StayChannel; currency: string; total_minor: number; starts_at: string; timezone: string }>
  const totals = new Map<string, { month: string; channel: StayChannel; currency: string; amount: number; upcoming: number; count: number; upcoming_count: number }>()
  for (const reservation of reservations) {
    const arrival = bookingDay(reservation.starts_at, reservation.timezone)
    const month = arrival.slice(0, 7)
    if (!month.startsWith(`${year}-`)) continue
    const key = `${month} ${reservation.channel} ${reservation.currency}`
    const total = totals.get(key) ?? { month, channel: reservation.channel, currency: reservation.currency, amount: 0, upcoming: 0, count: 0, upcoming_count: 0 }
    const ahead = arrival > localDateAt(now, reservation.timezone)
    totals.set(key, { ...total, amount: total.amount + reservation.total_minor, upcoming: total.upcoming + (ahead ? reservation.total_minor : 0), count: total.count + 1, upcoming_count: total.upcoming_count + (ahead ? 1 : 0) })
  }
  const rows = [...totals.values()].sort((a, b) => a.channel.localeCompare(b.channel) || a.currency.localeCompare(b.currency))
  for (const row of rows) {
    if (!STAY_CHANNELS.includes(row.channel) || !isCurrencyCode(row.currency)
      || !Number.isSafeInteger(row.amount) || row.amount < 0 || !Number.isSafeInteger(row.count) || row.count < 1) {
      throw new HTTPError({ statusCode: 500, statusMessage: 'A channel reservation summary is invalid',
        data: { code: 'CHANNEL_RESERVATION_AMOUNT_INVALID', field: `channelReservations.${row.channel}.${row.currency}` } })
    }
  }
  return new Map(Array.from(Map.groupBy(rows, row => row.month), ([month, values]) =>
    [month, values.map(({ month: _month, ...value }) => value)]))
}

/** The vocabularies a home is described in, in editor order: the home editor read and the vocabulary operation share it. */
const entries = <T extends object>(vocabulary: Record<string, T>) => Object.entries(vocabulary).map(([code, entry]) => ({ code, ...entry }))

export const STAY_HOME_VOCABULARY = {
  property_type_groups: Object.entries(stayPropertyTypeGroups()).map(([code, group]) => ({
    code, label: group.label, types: group.types.map(type => ({ code: type, ...stayPropertyTypes()[type] })),
  })),
  amenity_groups: Object.entries(stayAmenityGroups()).map(([code, group]) => ({
    code, label: group.label, amenities: group.amenities.map(amenity => ({ code: amenity, ...stayAmenities()[amenity] })),
  })),
  cancellation_policies: entries(stayCancellationPolicies()),
  long_term_cancellation_policies: entries(stayLongTermCancellationPolicies()),
  check_in_methods: entries(stayCheckInMethods()),
  checkout_tasks: entries(stayCheckoutTasks()),
  accessibility_features: entries(stayHomeAccessibilityDefinitions()),
  room_accessibility_features: entries(stayRoomAccessibilityDefinitions()),
}
