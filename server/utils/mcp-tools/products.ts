import { readAgreementTemplate, saveAgreementTemplate } from '~/server/domain/agreement-templates'
import { AGREEMENT_TEMPLATE_FIELDS, MAX_AGREEMENT_TEMPLATE_LENGTH } from '~/shared/agreement-templates'
import { HOME_PARTS_SCHEMA, AIRBNB_FINISH_FIELDS_INPUT, AIRBNB_FINISH_SCHEMA, AIRBNB_UNSYNCED_SCHEMA, STAY_CALENDAR_RULES_SCHEMA, STAY_CALENDAR_RULES_WRITE_SCHEMA, STAY_HOME_ACCESSIBILITY_SCHEMA, STAY_LISTING_SCHEMA, STAY_LISTING_WRITE_SCHEMA, STAY_PHOTO_ROOM_SCHEMA } from './stays'
import type { McpToolDefinition } from './shared'
import { HTTPError } from 'nitro'
import type { AirbnbOnlyField } from '~/shared/catalog-screen'
import { formQuestionsJsonSchema } from '~/shared/form-questions'
import { currencyCodeSchema, pageInfoObject, paginationInputSchema, resolvedMediaAssetObject, organizationTool } from './shared'
import { TENANT_PAGE_BLOCKS_SCHEMA, TENANT_PAGE_METADATA_SCHEMA } from './content'
import { productEditorPath } from '~/server/utils/dashboard-links'
import { PRODUCT_LIMITS } from '~/server/utils/product-validation'
import { MAX_STAY_NIGHTS } from '~/shared/bookings'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { productDetailsSchema } from '~/shared/product-details'
import { selectPrice, PRICE_RECURRING_INTERVALS, PRICE_TAX_BEHAVIORS, PRICE_TYPES, type PriceBilling } from '~/shared/prices'
import { setProductBookingConfig, replaceWeeklySchedule, type ProductBookingSetupInput } from '~/server/utils/availability'
import type { Collection, CreateProductInput, Product, SetCollectionProductsInput, UpdateProductInput } from '~/server/types/products'
import {
  createCollection,
  createProduct,
  deleteCollection,
  deleteProduct,
  getProduct,
  requireOrganizationProduct,
  prepareProductsById,
  prepareProductsPresentation,
  listCollectionProducts,
  listCollections,
  listLocationProducts,
  listOrganizationProducts,
  reorderCollections,
  setCollectionProducts,
  setProductLocation,
  setProductPublication,
  updateCollection,
  updateProduct,
  updateMenu,
  type MenuSectionInput,
  type ProductListResult,
} from '~/server/utils/product-management'
import { assertResourceAccess, assertProductAccess, roleAllows, memberAccessPrincipal } from '~/server/utils/member-access'
import { mcpPageInfo, mcpPageWindow } from '~/server/utils/mcp-pagination'
import { MCP_ERROR, mcpProtocolError } from '~/server/utils/mcp-protocol'
import { listOrganizationsForUser } from '~/server/utils/mcp-workflows'
import type { McpExecutorContext } from './execution'
import { executeBatch, queryFirst } from '~/server/db'
import { NOT_HANDLED, omit, requiredString, requiredStringArray, placedAt } from './execution'
import { CHANNEL_PUSH_SCHEMA } from '~/shared/channel-push'
import { stayCalendarExportAddress } from '~/server/domain/stay-connected-calendars'
import { airbnbFinish, createStayPhotoRoom, moveStayPhotos, readStayHome, removeStayPhotoRoom, requireManager, stayAccessFor, updateStayHome, updateStayHomeAccessibility, updateStayPhotoRoom } from '~/server/domain/stays'
import { setHomeCleaning } from '~/server/domain/home-cleaning'
import { setListingAccess } from '~/server/domain/conversation-participants'
import { assertDemoOrganizationWriteAccess } from '~/server/utils/platform-admin-users'

/**
 * The catalog tool surface.
 *
 * These schemas are generated from the same registries the runtime validates
 * against, so a tool cannot advertise a value the writer rejects. Every
 * contract here speaks the canonical model: a product belongs to the
 * organization, a variant is what gets bought, a price belongs to a variant,
 * and where it is sold and shown are explicit relationships.
 */

const priceObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    location_id: { type: ['string', 'null'], description: 'The location this offer applies at, or null for a location-neutral offer. Null is a declared scope, not a missing value.' },
    active: { type: 'boolean' },
    currency: { type: 'string' },
    unit_amount: { type: 'integer', description: 'Integer amount in the currency smallest unit.' },
    type: { type: 'string', enum: [...PRICE_TYPES] },
    recurring_interval: { type: ['string', 'null'], enum: [...PRICE_RECURRING_INTERVALS, null] },
    recurring_interval_count: { type: ['integer', 'null'] },
    tax_behavior: { type: 'string', enum: [...PRICE_TAX_BEHAVIORS] },
    compare_at_unit_amount: { type: ['integer', 'null'] },
    valid_from_at: { type: ['string', 'null'] },
    valid_until_at: { type: ['string', 'null'] },
  },
  required: ['id', 'location_id', 'active', 'currency', 'unit_amount', 'type', 'tax_behavior'],
  additionalProperties: false,
} as const

const priceWrite = {
  type: 'object',
  description: 'A monetary offer on this variant. unit_amount is an integer in the currency smallest unit; 0 is an explicit free offer, and a variant with no price is not purchasable rather than free. Billing recurrence describes when the customer is charged, never when a class runs.',
  properties: {
    id: { type: 'string', description: 'An existing price’s id keeps it; without one it is a new price.' },
    unit_amount: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    currency: currencyCodeSchema,
    location_id: { type: ['string', 'null'], description: 'null: every location.' },
    active: { type: 'boolean' },
    type: { type: 'string', enum: [...PRICE_TYPES] },
    recurring_interval: { type: ['string', 'null'], enum: [...PRICE_RECURRING_INTERVALS, null] },
    recurring_interval_count: { type: ['integer', 'null'], minimum: 1 },
    tax_behavior: { type: 'string', enum: [...PRICE_TAX_BEHAVIORS] },
    compare_at_unit_amount: { type: ['integer', 'null'], minimum: 0 },
    valid_from_at: { type: ['string', 'null'], format: 'date-time' },
    valid_until_at: { type: ['string', 'null'], format: 'date-time' },
  },
  required: ['unit_amount'],
  additionalProperties: false,
} as const

const variantWrite = {
  type: 'object',
  description: 'One priced choice, such as Six pieces or Twelve pieces. Omitting variants on creation creates one default choice. Keep the id when editing to preserve its bookings.',
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, sku: { type: ['string', 'null'] },
    active: { type: 'boolean' }, sort_order: { type: 'integer' },
    prices: { type: 'array', maxItems: 20, items: priceWrite },
    option_values: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 100 }, description: 'Item: one value per option, in order.' },
    media_asset_id: { type: ['string', 'null'], description: 'Product photo.' },
    weight_grams: { type: ['integer', 'null'], minimum: 1 }, length_mm: { type: ['integer', 'null'], minimum: 1 }, width_mm: { type: ['integer', 'null'], minimum: 1 }, height_mm: { type: ['integer', 'null'], minimum: 1 },
    hs_code: { type: ['string', 'null'], description: 'HS customs code.' }, country_of_origin: { type: ['string', 'null'], description: 'ISO 3166-1 alpha-2.' },
    inventory_tracked: { type: 'boolean', description: 'Count stock (set_inventory).' },
    inventory_policy: { type: 'string', enum: ['deny', 'continue'], description: 'deny stops at zero; continue makes to order.' },
  },
  required: ['name'],
  additionalProperties: false,
} as const

const variantObject = {
  type: 'object',
  properties: {
    id: { type: 'string' }, product_id: { type: 'string' }, name: { type: 'string' },
    sku: { type: ['string', 'null'] }, active: { type: 'boolean' }, sort_order: { type: 'integer' },
    option_values: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 100 }, description: 'Item: one value per option, in order.' },
    media_asset_id: { type: ['string', 'null'], description: 'Product photo.' },
    weight_grams: { type: ['integer', 'null'], minimum: 1 }, length_mm: { type: ['integer', 'null'], minimum: 1 }, width_mm: { type: ['integer', 'null'], minimum: 1 }, height_mm: { type: ['integer', 'null'], minimum: 1 },
    hs_code: { type: ['string', 'null'], description: 'HS customs code.' }, country_of_origin: { type: ['string', 'null'], description: 'ISO 3166-1 alpha-2.' },
    inventory_tracked: { type: 'boolean', description: 'Count stock (set_inventory).' },
    inventory_policy: { type: 'string', enum: ['deny', 'continue'], description: 'deny stops at zero; continue makes to order.' },
    inventory_levels: { type: 'array', items: { type: 'object', properties: { location_id: { type: 'string' }, available: { type: 'integer' } }, required: ['location_id', 'available'], additionalProperties: false }, description: 'A tracked variant’s stock at each location; empty when untracked.' },
    prices: { type: 'array', items: priceObject },
  },
  required: ['id', 'product_id', 'name', 'sku', 'active', 'sort_order', 'prices', 'inventory_levels', 'option_values', 'media_asset_id', 'weight_grams', 'length_mm', 'width_mm', 'height_mm', 'hs_code', 'country_of_origin', 'inventory_tracked', 'inventory_policy'],
  additionalProperties: false,
} as const

const publicationObject = {
  type: 'object',
  properties: { organization_id: { type: 'string' }, published: { type: 'boolean' } },
  required: ['organization_id', 'published'],
} as const

const productLocationObject = {
  type: 'object',
  properties: { location_id: { type: 'string' }, active: { type: 'boolean' }, published: { type: 'boolean' } },
  required: ['location_id', 'active', 'published'],
} as const



const collectionMembershipObject = {
  type: 'object',
  properties: { collection_id: { type: 'string' }, sort_order: { type: 'integer' } },
  required: ['collection_id', 'sort_order'],
} as const

const collectionObject = {
  type: 'object',
  properties: {
    id: { type: 'string' }, organization_id: { type: 'string' }, location_id: { type: ['string', 'null'] },
    name: { type: 'string' }, slug: { type: 'string' }, description: { type: ['string', 'null'] },
    image: { ...resolvedMediaAssetObject, type: ['object', 'null'], description: 'The section\'s own photo; set it with set_media owner_type collection, slot image.' },
    sort_order: { type: 'integer' },
  },
  required: ['id', 'organization_id', 'location_id', 'name', 'slug', 'description', 'image', 'sort_order'],
  additionalProperties: false,
} as const

const bookingPolicyFields = {
  scheduling_mode: { type: 'string', enum: ['business', 'provider'], description: 'business: you publish the times and the member hosts. provider: times come from the member’s working hours; legal consultations need it.' },
  assigned_member_id: { type: 'string', description: 'Member ID from list_organization_members, not userId. Handles every booking; guests see their profile, which must be approved with a public_name before publishing.' },
  confirmation_mode: { type: 'string', enum: ['instant', 'review'], default: 'instant', description: 'review waits for staff approval.' },
  online_payment_required: { type: 'boolean', default: false, description: 'true: paid online when booking.' },
  held_online: { type: 'boolean', description: 'Online, in the provider’s hours; needs provider mode and a member.' },
} as const
/** Terms any offering may state: who it takes, and what an online payment is charged for. */
const guestTermsFields = {
  party_size_min: { type: ['integer', 'null'], minimum: 1, description: 'null: no minimum.' },
  party_size_max: { type: ['integer', 'null'], minimum: 1, description: 'null: only the places left limit it.' },
  minimum_guest_age: { type: ['integer', 'null'], minimum: 0, description: 'Shown to guests; null states none.' },
  accessibility_contact_required: { type: 'boolean', description: 'Asks guests needing support to make contact first.' },
  payment_basis: { type: 'string', enum: ['per_guest', 'per_booking'], description: 'per_guest: each place. per_booking: the whole booking.' },
  payment_min_party_size: { type: ['integer', 'null'], minimum: 1, description: 'Smaller parties book without paying; null: every party pays.' },
  prepayment_minor: { type: ['integer', 'null'], minimum: 1, description: 'Part of the price taken online now, in minor units; the rest is due at the session. Set all three prepayment fields, or null all for the whole price. Not the security deposit, deposit_minor.' },
  prepayment_basis: { type: ['string', 'null'], enum: ['per_guest', 'per_booking', null], description: 'per_guest or once per_booking.' },
  prepayment_refundable: { type: ['boolean', 'null'], description: 'false: kept if the guest cancels. true: returned until free cancellation closes.' },
} as const
const advanceNoticeField = { advance_notice_minutes: { type: ['integer', 'null'], minimum: 0, description: 'Notice to book or cancel online, in minutes (1440 is a day); null: none.' } } as const
// Setup states online-ness through location_id null, never a second flag beside it.
const { held_online: _heldOnline, ...onlineSetupPolicyFields } = bookingPolicyFields
const questionsRead = { ...formQuestionsJsonSchema('read'), description: 'The tenant\'s own questions asked beside the required booking fields; create_product_booking answers them by ID.' }
const questionsRevisionRead = { type: 'string', description: 'Send as expected_questions_revision when replacing questions, and as questions_revision when submitting answers.' }
const questionsWrite = {
  questions: { ...formQuestionsJsonSchema('write'), description: 'Replaces all; keep IDs from get_product.' },
  expected_questions_revision: { type: 'string', description: 'From get_product; required with questions.' },
} as const
const depositField = { deposit_minor: { type: ['integer', 'null'], minimum: 1, description: 'Refundable security deposit or retainer per new booking, in minor units; null for none. Paid outside the booking, never part of the price; record it with record_booking_deposit.' } } as const
const weekdayList = { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, maxItems: 7, uniqueItems: true } as const
const restrictedWeekdayFields = {
  restricted_checkin_weekdays: { ...weekdayList, description: 'No check-in on these days, 0 is Sunday; [] clears.' },
  restricted_checkout_weekdays: { ...weekdayList, description: 'No check-out on these days, 0 is Sunday; [] clears.' },
} as const
const bookingConfigObject = {
  type: ['object', 'null'],
  properties: { product_id: { type: 'string' }, organization_id: { type: 'string' }, duration_minutes: { type: ['integer', 'null'], minimum: 1 }, seating_interval_minutes: { type: ['integer', 'null'], minimum: 5, maximum: 1440, description: 'A table\'s minutes between seatings through its location\'s hours; null for every other offering.' }, default_capacity: { type: ['integer', 'null'], minimum: 0 }, ...bookingPolicyFields, ...advanceNoticeField, ...guestTermsFields,
    assigned_member_id: { type: ['string', 'null'], description: 'Better Auth organization membership ID of the host who handles every booking; null only after that member left the business.' },
    questions: questionsRead, questions_revision: questionsRevisionRead, ...depositField, ...restrictedWeekdayFields },
  required: ['duration_minutes', 'seating_interval_minutes', 'default_capacity', 'confirmation_mode', 'online_payment_required', 'held_online', 'advance_notice_minutes', ...Object.keys(guestTermsFields), 'questions', 'questions_revision'],
} as const

const localTime = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }
const weeklySlot = { type: 'object', description: 'One weekly start time.', properties: {
  weekday: { type: 'integer', minimum: 0, maximum: 6 }, start_time: { ...localTime, description: 'Local time.' },
}, required: ['weekday', 'start_time'], additionalProperties: false }
const seatingInterval = { type: ['integer', 'null'], minimum: 5, maximum: 1440, description: 'Tables only, required: minutes between seatings. Change bookable times through the location’s hours.' }
const bookingSetup = {
  type: 'object',
  description: 'Required to publish. service: scheduling_mode provider and an assigned attorney. table: one product per location, with seating_interval_minutes and default_capacity (guests per seating) but no weekly_slots or sessions; the location needs opening hours; a deposit is the variant’s price with payment_basis per_booking. Others at a location: weekly_slots or sessions. location_id null is online: provider mode, no weekly_slots or sessions. Needs future availability.',
  properties: { ...onlineSetupPolicyFields, ...guestTermsFields, location_id: { type: ['string', 'null'] }, duration_minutes: { type: 'integer', minimum: 1, description: 'Minutes one visit takes.' }, default_capacity: { type: ['integer', 'null'], minimum: 1, description: 'null: unlimited.' },
    seating_interval_minutes: seatingInterval,
    weekly_slots: { type: 'array', minItems: 1, maxItems: 100, items: weeklySlot },
    sessions: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { starts_at: { type: 'string', format: 'date-time' }, ends_at: { type: 'string', format: 'date-time' }, capacity: { type: ['integer', 'null'], minimum: 1 } }, required: ['starts_at', 'ends_at'], additionalProperties: false } },
  },
  required: ['location_id', 'duration_minutes', 'default_capacity'],
  additionalProperties: false,
}

/** A product's booking, set up when it has none and otherwise changed field by field. */
const bookingChange = {
  type: 'object',
  description: 'With no booking saved, this sets it up (admins only) and needs location_id, duration_minutes and default_capacity. Otherwise only the fields sent change; weekly_slots replaces the times at location_id and cancels unbooked future sessions that no longer fit.',
  properties: { ...questionsWrite, ...bookingPolicyFields, ...advanceNoticeField, ...guestTermsFields, ...depositField,
    location_id: { type: ['string', 'null'] },
    duration_minutes: { type: ['integer', 'null'], minimum: 1, description: 'Minutes one visit takes; null clears it.' },
    default_capacity: { type: ['integer', 'null'], minimum: 0, description: 'null: unlimited; 0 closes seats.' },
    seating_interval_minutes: seatingInterval,
    weekly_slots: { type: 'array', maxItems: 100, items: weeklySlot, description: 'All the times at location_id; empty clears them.' },
    sessions: bookingSetup.properties.sessions,
  },
  additionalProperties: false,
}

const detailObject = productDetailsSchema()

const stayTime = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }
const stayRules = {
  internal_name: { type: 'string', minLength: 1, maxLength: PRODUCT_LIMITS.name, description: 'Private name, never shown to guests.' },
  check_in_time: { ...stayTime, type: ['string', 'null'], description: 'In the location’s timezone.' },
  check_in_end_time: { type: ['string', 'null'], pattern: stayTime.pattern, description: 'null: flexible. Earlier than check_in_time means after midnight.' },
  check_out_time: { ...stayTime, type: ['string', 'null'], description: 'Local.' },
  max_guests: { type: 'integer', minimum: 1, maximum: 99 },
  confirmation_mode: { type: 'string', enum: ['instant', 'review'], description: 'review: the host approves direct bookings before payment.' },
  min_nights: { type: 'integer', minimum: 1, maximum: MAX_STAY_NIGHTS, description: 'Default; dates may override it.' },
  ...depositField,
  calendar_rules: STAY_CALENDAR_RULES_SCHEMA,
  assigned_member_id: { type: 'string', description: 'Member ID from list_organization_members, not userId. Handles stays and turnovers; guests see their profile, which must be approved with a public_name before publishing.' },
  ...STAY_LISTING_SCHEMA,
}
const stayObject = { type: ['object', 'null'], description: 'Non-null exactly for a place to stay: its one location and stay settings (arrival, departure, guests, minimum nights, who looks after it, what it is and offers, its cancellation policies). Guest-facing house rules are the house_rules detail. Authored photo_rooms and listing accessibility are read-only here and use their stay operations.', properties: { unit_id: { type: ['string', 'null'] }, location_id: { type: 'string' }, ...stayRules, ...restrictedWeekdayFields,
  assigned_member_id: { type: ['string', 'null'], description: 'Better Auth organization membership ID of the home’s assigned host; null only after that member left the business.' },
  photo_rooms: { type: 'array', items: STAY_PHOTO_ROOM_SCHEMA }, accessibility: STAY_HOME_ACCESSIBILITY_SCHEMA,
  questions: { ...questionsRead, description: 'The host\'s own questions asked with each direct stay booking.' }, questions_revision: questionsRevisionRead },
  required: ['internal_name', 'location_id', 'check_in_time', 'check_in_end_time', 'check_out_time', 'max_guests', 'confirmation_mode', 'min_nights', 'calendar_rules', 'assigned_member_id', 'photo_rooms', 'accessibility', 'questions', 'questions_revision', ...Object.keys(STAY_LISTING_SCHEMA), ...Object.keys(restrictedWeekdayFields)] }
const staySetup = { type: 'object', description: 'Stays only, required. The location is fixed once created. House rules go in details.house_rules; the nightly rate is the variant price.',
  properties: { location_id: { type: 'string' }, ...stayRules, calendar_rules: STAY_CALENDAR_RULES_WRITE_SCHEMA, ...STAY_LISTING_WRITE_SCHEMA }, required: ['location_id', 'check_in_time', 'check_out_time', 'max_guests', 'min_nights', 'assigned_member_id'], additionalProperties: false }
const stayPatch = { type: 'object', properties: { unit_with_product_id: { type: ['string', 'null'], description: 'Save alone: the home whose physical unit this shares, so a night booked or blocked on one closes the others; null leaves the unit.' }, ...stayRules, calendar_rules: STAY_CALENDAR_RULES_WRITE_SCHEMA, ...STAY_LISTING_WRITE_SCHEMA,
  questions: { ...questionsWrite.questions, description: 'Replaces all; keep IDs from get_product.' }, expected_questions_revision: { ...questionsWrite.expected_questions_revision, description: 'From get_product; required with questions.' } }, additionalProperties: false }

const productObject = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...PRODUCT_KINDS] }, id: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string' },
    active: { type: 'boolean', description: 'The merchant sale switch. Not visibility and not stock: a disabled product is not sold out.' },
    order_url: { type: ['string', 'null'] }, unit_label: { type: ['string', 'null'] },
    marketing_features: { type: 'array', items: { type: 'string' } },
    metadata: { type: 'object', additionalProperties: { type: 'string' } },
    booking: bookingConfigObject,
    stay: stayObject,
    booking_readiness: { type: ['object', 'null'], properties: { ready: { type: 'boolean' }, missing: { type: 'array', items: { type: 'string' } } }, required: ['ready', 'missing'] },
    public_url: { type: ['string', 'null'] },
    page: { type: ['object', 'null'], description: "The source page this product owns, or null. Edit its content with the site-page tools; its binding is the page's product_id.", properties: { id: { type: 'string' }, path: { type: 'string' }, title: { type: 'string' } }, required: ['id', 'path', 'title'] },
    admin_edit_url: { type: ['string', 'null'], description: 'The dashboard editor for this product, on the platform host.' },
    tax_code: { type: ['string', 'null'] },
    options: { type: 'array', maxItems: 3, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 50 }, values: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 100 } }, swatches: { type: 'object', additionalProperties: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', pattern: '^#[0-9a-f]{6}$' } }, description: 'By value: one lowercase hex colour, or two.' } }, required: ['name', 'values'], additionalProperties: false }, description: 'Item options such as Size; each variant names one value of each.' },
    processing_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'Item: business days to ship from stock.' },
    made_to_order_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'Item: business days to make one past its stock.' },
    variants: { type: 'array', items: variantObject },
    details: detailObject,
    publications: { type: 'array', items: publicationObject },
    locations: { type: 'array', items: productLocationObject },
    collections: { type: 'array', items: collectionMembershipObject },
    image: { ...resolvedMediaAssetObject, type: ['object', 'null'] },
    gallery: { type: 'array', items: resolvedMediaAssetObject },
    source: { type: 'string', enum: ['manual', 'template', 'ai', 'import', 'copy'] },
    created_at: { type: 'string' }, updated_at: { type: 'string' },
  },
  required: ['id', 'kind', 'name', 'slug', 'description', 'active', 'variants', 'details', 'publications', 'locations', 'collections', 'source', 'created_at', 'updated_at'],
  additionalProperties: false,
} as const

const productListItemObject = {
  type: 'object',
  properties: {
    id: { type: 'string' }, kind: { type: 'string', enum: [...PRODUCT_KINDS] }, name: { type: 'string' }, slug: { type: 'string' },
    active: { type: 'boolean' }, featured: { type: 'boolean' }, variant_count: { type: 'integer' },
    collections: { type: 'array', items: collectionMembershipObject },
    publications: { type: 'array', items: publicationObject },
    locations: { type: 'array', items: productLocationObject },
    prices: { type: 'array', items: { type: 'object', properties: {
      variant_id: { type: 'string' }, location_id: { type: ['string', 'null'] },
      currency: currencyCodeSchema, unit_amount: { type: 'integer', minimum: 0 },
      type: { type: 'string', enum: [...PRICE_TYPES] },
      recurring_interval: { type: 'string', enum: [...PRICE_RECURRING_INTERVALS] }, recurring_interval_count: { type: 'integer', minimum: 1 },
    }, required: ['variant_id', 'location_id', 'currency', 'unit_amount', 'type'] } },
    unit_id: { type: ['string', 'null'] },
    pricing_note: { type: 'string' },
  },
  required: ['id', 'kind', 'name', 'slug', 'active', 'featured', 'variant_count', 'collections', 'publications', 'locations', 'prices'],
} as const

const productListResultObject = {
  type: 'object',
  properties: {
    scope: { type: 'object', properties: {
      view: { const: 'catalog' }, organization_id: { type: 'string' }, location_id: { type: 'string' },
      kind: { type: 'string', enum: [...PRODUCT_KINDS, 'all'] }, featured: { type: 'boolean' }, published_only: { type: 'boolean' },
    }, required: ['view', 'organization_id', 'kind', 'published_only'], additionalProperties: false },
    counts: { type: 'object', properties: {
      total: { type: 'integer', minimum: 0 },
      by_kind: { type: 'object', properties: Object.fromEntries(PRODUCT_KINDS.map(kind => [kind, { type: 'integer', minimum: 0 }])), required: [...PRODUCT_KINDS], additionalProperties: false },
    }, required: ['total', 'by_kind'], additionalProperties: false },
    page_info: pageInfoObject,
    products: { type: 'array', items: productListItemObject },
  },
  required: ['scope', 'counts', 'products', 'page_info'],
  additionalProperties: false,
} as const



const productWrite = {
  kind: { type: 'string', enum: [...PRODUCT_KINDS], description: 'dish: food or drink; experience: also classes; service: practice area or consultation; stay: a home; table: a location’s reservable tables; item: shipped or collected goods.' },
  name: { type: 'string' },
  description: { type: 'string' },
  active: { type: 'boolean', description: 'Raising the number of live homes needs the dashboard.' },
  order_url: { type: ['string', 'null'], description: 'External order or booking page, used instead of native booking; null restores native.' },
  unit_label: { type: ['string', 'null'], description: 'Noun such as "person", not pricing.' },
  marketing_features: { type: 'array', maxItems: PRODUCT_LIMITS.marketingFeatures, items: { type: 'string' }, description: 'Selling bullets, not inclusions or policies.' },
  metadata: { type: 'object', additionalProperties: { type: 'string' }, description: 'String notes for integrations; affects nothing.' },
  tax_code: { type: ['string', 'null'] },
  options: { type: 'array', maxItems: 3, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 50 }, values: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 100 } }, swatches: { type: 'object', additionalProperties: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', pattern: '^#[0-9a-f]{6}$' } }, description: 'By value: one lowercase hex colour, or two.' } }, required: ['name', 'values'], additionalProperties: false }, description: 'Item options such as Size; each variant names one value of each.' },
  processing_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'Item: business days to ship from stock.' },
  made_to_order_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'Item: business days to make one past its stock.' },
  variants: { type: 'array', minItems: 1, maxItems: PRODUCT_LIMITS.variants, items: variantWrite, description: 'Omit for one default variant.' },
  details: { ...detailObject, description: 'Replaces all details: resend those to keep. pricing_note only without a numeric price. sizes and toppings are information; priced choices are variants. Each *_details needs its own flag true; quiet_hours needs start and end.' },
} as const

const productResult = { type: 'object', properties: { product: productObject }, required: ['product'] } as const
const getProductResult = { type: 'object', properties: { product: productObject, products: { type: 'array', items: productObject }, airbnb_finish: AIRBNB_FINISH_SCHEMA, calendar_export_url: { type: 'string', description: 'Private shareable .ics address for a home, available to its managers.' } } } as const
const productMutationObject = { ...productObject, properties: { ...productObject.properties, channel_push: CHANNEL_PUSH_SCHEMA }, required: [...productObject.required, 'channel_push'] } as const
const productUpdateResult = { type: 'object', properties: { product: { ...productMutationObject, properties: { ...productMutationObject.properties, airbnb_unsynced: AIRBNB_UNSYNCED_SCHEMA, airbnb_finish: AIRBNB_FINISH_SCHEMA }, required: [...productMutationObject.required, 'airbnb_unsynced'] } }, required: ['product'] } as const

// An edit names what changes. A variant or price restated with its id keeps
// every field it does not restate, so a price change is the id and the amount.
const pricePatch = { ...priceWrite, required: [] } as const
const variantPatch = {
  ...variantWrite,
  description: 'A partial update to an existing variant by id, or a new variant. Existing variants retain omitted fields. New variants require a name.',
  properties: {
    ...variantWrite.properties,
    prices: { ...variantWrite.properties.prices, items: pricePatch, description: 'By id, or new with unit_amount. Others stay unless prices_mode is replace.' },
    prices_mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge', description: 'replace removes the prices you leave out.' },
  },
  required: [],
} as const
const productPatch = {
  ...productWrite,
  slug: { type: 'string', description: 'Old addresses redirect.' },
  updated_at: { type: 'string', minLength: 1, description: 'From the last read; a changed product is refused. Omit only to update regardless.' },
  details: { ...productDetailsSchema(undefined, false, true), description: 'Supplied details replace all but featured, unless details_mode is merge. Same rules as create_product.' },
  details_mode: { type: 'string', enum: ['merge', 'replace'], default: 'replace', description: 'replace (default) drops facts you leave out, except featured. merge changes only those supplied; null removes one.' },
  variants: { ...productWrite.variants, items: variantPatch, description: 'By id, or new. Others stay unless variants_mode is replace.' },
  variants_mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge', description: 'replace removes variants you leave out; refused for ones with bookings.' },
} as const

const menuProductFields = ['id', 'kind', 'name', 'slug', 'description', 'active', 'order_url', 'unit_label', 'marketing_features', 'metadata', 'tax_code', 'variants', 'details', 'publications', 'locations', 'collections', 'updated_at'] as const
const menuProductObject = {
  type: 'object',
  properties: { ...Object.fromEntries(menuProductFields.map(field => [field, productObject.properties[field]])), kind: { const: 'dish' }, details: productDetailsSchema('dish') },
  required: [...menuProductFields],
  additionalProperties: false,
} as const

const COLLECTION_PRODUCT_IDS = { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true, maxItems: PRODUCT_LIMITS.collectionProducts } as const
const COLLECTION_RESULT = { type: 'object', properties: { collection: collectionObject, products: { type: 'array', items: productListItemObject, description: 'Its products in order, when you set them.' } }, required: ['collection'] } as const

export const PRODUCTS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'update_menu', domain: 'products', minimumRole: 'admin', description: 'Add or change dishes, prices and sections of a location’s menu and publish them. Anything left out stays.',
    inputSchema: { location_id: { type: 'string' }, idempotency_key: { type: 'string', minLength: 1, maxLength: 200 }, sections: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { collection_id: { type: 'string' }, name: { type: 'string', minLength: 1 }, items: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { ...productWrite, details: { ...productDetailsSchema('dish'), description: productWrite.details.description }, variants: { ...productWrite.variants, description: 'By id, or new. Others stay.', items: { ...variantPatch, properties: { ...variantWrite.properties, prices: { ...variantWrite.properties.prices, items: pricePatch, description: 'By id, or new with unit_amount. Others stay.' } } } }, product_id: { type: 'string' }, kind: { const: 'dish' } }, required: ['name'], additionalProperties: false } } }, required: ['name', 'items'], additionalProperties: false } } }, required: ['location_id', 'idempotency_key', 'sections'],
    outputSchema: { type: 'object', properties: { sections: { type: 'array', items: { type: 'object', properties: { collection: collectionObject, products: { type: 'array', items: menuProductObject } }, required: ['collection', 'products'], additionalProperties: false } }, replayed: { type: 'boolean' }, public_url: { type: ['string', 'null'] } }, required: ['sections', 'replayed', 'public_url'], additionalProperties: false },
  }),
  organizationTool({ name: 'list_products', description: 'List products, unpublished ones included. location_id keeps those offered at one location.', domain: 'products', minimumRole: 'member', inputSchema: { location_id: { type: 'string' }, kind: { type: 'string', enum: [...PRODUCT_KINDS] }, featured: { type: 'boolean' }, published_only: { type: 'boolean' }, ...paginationInputSchema }, required: [], outputSchema: productListResultObject }),
  organizationTool({ name: 'get_product', description: 'Read a product: variants, prices, media, publication, locations, facts, booking settings, and for a home its stay settings, rooms and photos. product_ids reads up to 50 in one call, as products.', domain: 'products', minimumRole: 'member', inputSchema: { product_id: { type: 'string' }, product_ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string' }, description: 'Instead of product_id.' }, airbnb_finish: { ...AIRBNB_FINISH_FIELDS_INPUT, description: 'With product_id only.' } }, outputSchema: getProductResult }),
  organizationTool({ name: 'create_product', description: 'Add a dish or drink, physical item, experience or class, practice area or consultation, a restaurant location’s tables (kind table, one per location), or a home (kind stay). With booking it is published and bookable at once. A home needs stay and is priced per night by its variant price; it can be published once online payments are set up.' , domain: 'products', minimumRole: 'admin', inputSchema: { ...productWrite, booking: bookingSetup, stay: staySetup, page: { type: 'object', description: 'Creates its page in the same call. Omit for none.', properties: { ...TENANT_PAGE_METADATA_SCHEMA, path: { type: 'string', description: 'service may omit it for /services/<slug>.' }, blocks: TENANT_PAGE_BLOCKS_SCHEMA }, required: ['title', 'blocks'], additionalProperties: false }, idempotency_key: { type: 'string', minLength: 1, maxLength: 200, description: 'Reuse only to retry.' } }, required: ['name', 'kind', 'idempotency_key'], outputSchema: productResult }),
  organizationTool({ name: 'get_product_agreement_template', domain: 'products', minimumRole: 'member',
    description: 'Read a listing’s own agreement text, with {{field}} placeholders; null when it has none.',
    inputSchema: { product_id: { type: 'string' } }, required: ['product_id'],
    outputSchema: { type: 'object', properties: { text: { type: ['string', 'null'] } }, required: ['text'] },
  }),
  organizationTool({ name: 'set_product_agreement_template', domain: 'products', minimumRole: 'member',
    description: `Save a listing’s own agreement text, or null to remove it. Placeholders, written as {{price}}: ${AGREEMENT_TEMPLATE_FIELDS.join(', ')}. A line starting "# " is a heading. Send it with send_booking_agreement.`,
    inputSchema: { product_id: { type: 'string' }, text: { type: ['string', 'null'], maxLength: MAX_AGREEMENT_TEMPLATE_LENGTH } }, required: ['product_id', 'text'],
    outputSchema: { type: 'object', properties: { text: { type: ['string', 'null'] } }, required: ['text'] },
  }),
  organizationTool({ name: 'update_product', description: 'Edit a product. For a price, send the variant id, price id and unit_amount. Left-out variants and prices stay; details are replaced unless details_mode is merge. A connected home’s rules sync to Airbnb; airbnb_unsynced lists what the host must change there. Adding a live home is done in the dashboard.', domain: 'products', minimumRole: 'member', inputSchema: { product_id: { type: 'string' }, ...productPatch, booking: bookingChange, stay: { ...stayPatch, properties: { ...stayPatch.properties, ...HOME_PARTS_SCHEMA } },
    published: { type: 'boolean', description: 'Publishes or withholds it on this site. A bookable one needs a host with an approved public profile, a price and available times.' },
    locations: { type: 'array', minItems: 1, description: 'Whether each location listed offers it (active) and shows it (published); others stay.', items: { type: 'object', properties: { location_id: { type: 'string' }, active: { type: 'boolean' }, published: { type: 'boolean' } }, required: ['location_id'], additionalProperties: false } }, idempotency_key: { type: 'string', minLength: 1, maxLength: 200, description: 'Required with booking; reuse only to retry.' } }, required: ['product_id'], outputSchema: productUpdateResult }),
  organizationTool({ name: 'delete_product', description: 'Delete a product and its page, or remove a home. A home’s Airbnb sync stops; if it has past stays or conversations they are kept and it leaves every list and the bill (deleted: false). Refused for a home with upcoming stays or any other product with bookings.', domain: 'products', minimumRole: 'admin', inputSchema: { product_id: { type: 'string' } }, required: ['product_id'], outputSchema: { type: 'object', properties: { deleted: { type: 'boolean', description: 'True when the product is gone; false for a home kept, removed, for its stays and conversations.' } }, required: ['deleted'] } }),

  organizationTool({ name: 'list_collections', description: 'List product collections, such as menu sections, in display order.', domain: 'products', minimumRole: 'admin', inputSchema: { location_id: { type: ['string', 'null'] } }, required: [], outputSchema: { type: 'object', properties: { collections: { type: 'array', items: collectionObject } }, required: ['collections'] } }),
  organizationTool({ name: 'create_collection', description: 'Create a product collection, such as a menu section, for the site or one location.', domain: 'products', minimumRole: 'admin', inputSchema: { name: { type: 'string' }, description: { type: ['string', 'null'] }, location_id: { type: ['string', 'null'], description: 'Omit for the whole site.' }, sort_order: { type: 'integer' }, product_ids: COLLECTION_PRODUCT_IDS }, required: ['name'], outputSchema: COLLECTION_RESULT }),
  organizationTool({ name: 'update_collection', description: 'Change a collection’s name, description, place or products.', domain: 'products', minimumRole: 'admin', inputSchema: { collection_id: { type: 'string' }, name: { type: 'string' }, description: { type: ['string', 'null'] },
    sort_order: { type: 'integer', minimum: 0, description: 'Its place among the collections of the site or its location, 0 first; the others move along.' },
    product_ids: { ...COLLECTION_PRODUCT_IDS, description: 'Every product to keep, in order.' },
    expected_product_ids: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true, maxItems: PRODUCT_LIMITS.collectionProducts, description: 'The order you read; a changed one is refused. Required with move_to.' },
    move_to: { type: 'object', description: 'Moves the products left out to another collection.', properties: { collection_id: { type: 'string', minLength: 1 }, expected_product_ids: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true, maxItems: PRODUCT_LIMITS.collectionProducts } }, required: ['collection_id', 'expected_product_ids'], additionalProperties: false },
    allOf: [{ if: { required: ['move_to'] }, then: { required: ['product_ids', 'expected_product_ids'] } }],
  }, required: ['collection_id'], outputSchema: COLLECTION_RESULT }),
  organizationTool({ name: 'delete_collection', description: 'Permanently delete a product collection. Its products stay.', domain: 'products', minimumRole: 'admin', inputSchema: { collection_id: { type: 'string' } }, required: ['collection_id'], outputSchema: { type: 'object', properties: { deleted: { type: 'boolean' } }, required: ['deleted'] } }),

]

/**
 * Writing to a product is an organization-wide act, and a location-scoped
 * editor must not get there by naming a location. This authorizes the
 * location for the rows that ARE location-scoped — offering, withdrawing, and
 * per-location pricing.
 */
async function authorizeLocation(ctx: McpExecutorContext, locationId: string) {
  await assertResourceAccess(ctx.organization.db, {
    ...memberAccessPrincipal(ctx.organization.membership, { env: ctx.organization.env }),
    resourceLocationId: locationId,
  })
}

function mcpProduct(product: Product) {
  const value = Object.fromEntries(Object.keys(productMutationObject.properties).filter(field => Object.hasOwn(product, field)).map(field => [field, product[field as keyof Product]]))
  return { ...value, kind: product.kind, variants: product.variants.map(variant => ({
    ...variant,
    prices: variant.prices.map(price => Object.fromEntries(Object.keys(priceObject.properties).map(field => [field, price[field as keyof typeof price]]))),
  })) }
}

function mcpCollection(collection: Collection) {
  const { id, organization_id, location_id, name, slug, description, image, sort_order } = collection
  return { id, organization_id, location_id, name, slug, description, image, sort_order }
}

/**
 * Full MCP products with this site's canonical media, readiness and links, in
 * one D1 batch: by id, or for products a write already returned.
 */
async function presentProducts(ctx: McpExecutorContext, target: { ids: readonly string[] } | { products: Product[] }) {
  const { db, env, organizationId, organizationSlug: slug } = ctx.organization
  const ids = 'ids' in target ? target.ids : target.products.map(product => product.id)
  const read = 'ids' in target ? prepareProductsById(organizationId, ids) : null
  const presentation = prepareProductsPresentation(organizationId, ids)
  const rows = await executeBatch(db, [...read?.queries ?? [], ...presentation.queries], { operation: 'Read products for MCP' })
  const products = read ? read.read(rows.slice(0, read.queries.length)) : (target as { products: Product[] }).products
  const presented = await presentation.read(rows.slice(read?.queries.length ?? 0), db, env, products)
  return presented.map(({ product, readiness, publicUrl }) => ({ ...mcpProduct(product), booking_readiness: readiness ? { ready: readiness.ready, missing: readiness.missing } : null, public_url: publicUrl, admin_edit_url: slug ? productEditorPath(slug, product.id) : null }))
}

async function productResponse(ctx: McpExecutorContext, product: Product) {
  const [presented] = await presentProducts(ctx, { products: [product] })
  return { product: presented! }
}

/** One page of products, with the extra row the query asked for removed. */
function productPage(result: ProductListResult, window: { limit: number; offset: number }, pageScope: { resource: string; revision: string }, scope: { organization_id: string; location_id?: string; kind: Product['kind'] | 'all'; featured?: boolean; published_only: boolean }) {
  const { products, counts } = result
  const page = products.slice(0, window.limit)
  const at = new Date().toISOString()
  return {
    scope: { view: 'catalog', ...scope },
    counts,
    page_info: mcpPageInfo(window, page.length, products.length > window.limit, pageScope),
    products: page.map(product => productListItem(product, scope.location_id, at)),
  }
}

function productListItem(product: Product, locationId?: string, at = new Date().toISOString()) {
  const locations = locationId === undefined ? [null, ...product.locations.map(location => location.location_id)] : [locationId]
  const prices = product.variants.filter(variant => variant.active).flatMap(variant => {
    const terms = new Map(variant.prices.map(price => {
      const billing: PriceBilling = price.type === 'recurring'
        ? { type: 'recurring', interval: price.recurring_interval!, interval_count: price.recurring_interval_count! }
        : { type: 'one_time' }
      return [JSON.stringify([price.currency, billing]), { currency: price.currency, billing }] as const
    }))
    const current = new Map(locations.flatMap(location_id => [...terms.values()].flatMap(term => {
      const price = selectPrice(variant.prices, { ...term, location_id, at })
      return price ? [price] : []
    })).map(price => [price.id, price]))
    return [...current.values()].map(price => ({
      variant_id: variant.id, location_id: price.location_id,
      currency: price.currency, unit_amount: price.unit_amount, type: price.type,
      ...(price.type === 'recurring' ? { recurring_interval: price.recurring_interval!, recurring_interval_count: price.recurring_interval_count! } : {}),
    }))
  })
  return {
    id: product.id,
    kind: product.kind,
    name: product.name,
    slug: product.slug,
    active: product.active,
    featured: product.details.featured === true,
    ...(product.stay ? { unit_id: product.stay.unit_id ?? null } : {}),
    variant_count: product.variants.length,
    collections: product.collections,
    publications: product.publications,
    locations: product.locations,
    prices,
    ...(typeof product.details.pricing_note === 'string' ? { pricing_note: product.details.pricing_note } : {}),
  }
}

type AirbnbUnsynced = Awaited<ReturnType<typeof updateProduct>>['airbnb_unsynced']

/** A saved booking's settings, then its weekly times at a location. */
async function changeBooking(ctx: McpExecutorContext, productId: string, booking: Record<string, unknown>, managesCatalog: boolean) {
  const { organization } = ctx
  const { location_id: locationId, weekly_slots: weeklySlots, sessions, ...config } = booking
  if (sessions !== undefined) throw new HTTPError({ statusCode: 400, message: 'Add a dated session to a saved booking with create_product_session', data: { code: 'INVALID_REQUEST', field: 'booking.sessions' } })
  if (Object.keys(config).length) {
    await setProductBookingConfig(organization.db, { organizationId: organization.organizationId, productId, actorId: organization.userId, env: organization.env, patch: config })
  }
  if (weeklySlots === undefined) return
  if (typeof locationId !== 'string') throw new HTTPError({ statusCode: 400, message: 'Name the location these weekly times are at in booking.location_id', data: { code: 'INVALID_REQUEST', field: 'booking.location_id' } })
  if (managesCatalog) await authorizeLocation(ctx, locationId)
  await replaceWeeklySchedule(organization.db, { organizationId: organization.organizationId, productId, locationId, slots: weeklySlots, actorId: organization.userId })
}

/** Publishing on this site is no way in to a product another site carries: one carried by a site outside the caller's access stays outside it. */
async function publishProduct(ctx: McpExecutorContext, productId: string, published: unknown) {
  const { organization } = ctx
  if (typeof published !== 'boolean') throw mcpProtocolError(MCP_ERROR.invalidParams, 'published must be a boolean')
  const target = await getProduct(organization.db, organization.organizationId, productId)
  if (target.publications.length > 0) {
    const visible = new Set((await listOrganizationsForUser(organization.db, organization.env, organization.userId)).map(row => String(row.id)))
    if (target.publications.some(entry => !visible.has(entry.organization_id))) {
      throw mcpProtocolError(MCP_ERROR.invalidParams, 'That product is carried by a site you do not have access to')
    }
  }
  await setProductPublication(organization.db, { organizationId: organization.organizationId, productId, published, actor: { actorId: organization.userId }, env: organization.env, allowHomeActivation: false })
}

/** A home's arrival guide, accessibility, photo rooms, team and cleaning, each through its own writer. */
async function saveHomeParts(ctx: McpExecutorContext, productId: string, parts: Record<string, unknown>): Promise<{ unsynced: AirbnbUnsynced; channelPush: Awaited<ReturnType<typeof updateProduct>>['channel_push'] }> {
  if (Object.values(parts).every(value => value === undefined)) return { unsynced: [], channelPush: null }
  const { organization } = ctx, { db, env } = organization
  const principal = memberAccessPrincipal(organization.membership, { env })
  const access = await stayAccessFor(principal)
  const unsynced: AirbnbUnsynced = []
  if (parts.rooms !== undefined || parts.removed_room_ids !== undefined) await saveRooms(ctx, access, productId, (parts.rooms ?? []) as RoomEntry[], (parts.removed_room_ids ?? []) as string[], parts.rooms === undefined)
  for (const answer of (parts.accessibility ?? []) as unknown[]) {
    const home = await readStayHome(db, access, productId)
    await updateStayHomeAccessibility(db, env, access, productId, { updated_at: home.updated_at, accessibility: answer })
  }
  let channelPush: Awaited<ReturnType<typeof updateProduct>>['channel_push'] = null
  if (parts.arrival_guide !== undefined) {
    const saved = await updateStayHome(env, db, access, productId, parts.arrival_guide as Record<string, unknown>, 'en')
    unsynced.push(...saved.airbnb_unsynced)
    channelPush = saved.channel_push
  }
  for (const member of (parts.team ?? []) as Array<{ member_id: string; access: never }>) {
    await setListingAccess(db, env, principal, { listingId: productId, memberId: member.member_id, access: member.access })
  }
  if (parts.cleaning !== undefined) await setHomeCleaning(db, env, access, productId, parts.cleaning as Record<string, unknown>)
  return { unsynced, channelPush }
}

type RoomEntry = { id?: string; type?: string; expected_details_version?: number; photo_ids?: string[] } & Record<string, unknown>

/** The home's photo rooms written whole: removed, created, their details changed, then their photos moved in and out. */
async function saveRooms(ctx: McpExecutorContext, access: Awaited<ReturnType<typeof stayAccessFor>>, productId: string, rooms: RoomEntry[], removed: string[], removalsOnly: boolean) {
  const { db, env } = ctx.organization
  const current = (await readStayHome(db, access, productId)).photo_rooms
  const listed = new Set(rooms.flatMap(room => room.id ? [room.id] : []))
  const unnamed = current.filter(room => !listed.has(room.id) && !removed.includes(room.id))
  if (!removalsOnly && unnamed.length) throw new HTTPError({ statusCode: 400, message: `Send every room, or name the ones to delete in removed_room_ids: ${unnamed.map(room => room.id).join(', ')}`, data: { code: 'INVALID_REQUEST', field: 'stay.rooms' } })
  for (const roomId of removed) await removeStayPhotoRoom(db, env, access, productId, roomId)
  const details = ['sleeping_arrangements', 'private_attached_bathroom', 'amenities', 'accessibility'] as const
  const saved: Array<{ id: string; entry: RoomEntry }> = []
  for (const entry of rooms) {
    let id = entry.id
    let version = entry.expected_details_version
    if (!id) {
      const created = await createStayPhotoRoom(db, env, access, productId, { type: entry.type })
      id = created.room.id
      version = created.room.details_version
    }
    const changed = Object.fromEntries(details.filter(field => Object.hasOwn(entry, field)).map(field => [field, entry[field]]))
    if (Object.keys(changed).length) await updateStayPhotoRoom(db, env, access, productId, id, { expected_details_version: version, ...changed })
    saved.push({ id, entry })
  }
  // Photos leave a room before others arrive, so a photo can move between two listed rooms.
  for (const step of ['out', 'in'] as const) {
    const home = await readStayHome(db, access, productId)
    for (const { id, entry } of saved) {
      if (!entry.photo_ids) continue
      const inRoom = home.photo_rooms.find(room => room.id === id)?.photo_ids ?? []
      const roomOf = (photoId: string) => home.photo_rooms.find(room => room.photo_ids.includes(photoId))?.id ?? null
      const moving = step === 'out' ? inRoom.filter(photoId => !entry.photo_ids!.includes(photoId)) : entry.photo_ids.filter(photoId => !inRoom.includes(photoId))
      if (!moving.length) continue
      await moveStayPhotos(db, env, access, productId, { room_id: step === 'out' ? null : id, photos: moving.map(photoId => ({ photo_id: photoId, expected_room_id: roomOf(photoId) })) })
    }
  }
}

async function setProductsOf(ctx: McpExecutorContext, collectionId: string) {
  const { args, organization } = ctx
  await setCollectionProducts(organization.db, {
    organizationId: organization.organizationId, collectionId,
    productIds: requiredStringArray(args.product_ids, 'product_ids'), actor: { actorId: organization.userId },
    ...(Object.hasOwn(args, 'expected_product_ids') ? { expectedProductIds: requiredStringArray(args.expected_product_ids, 'expected_product_ids') } : {}),
    ...(Object.hasOwn(args, 'move_to') ? { moveTo: args.move_to as SetCollectionProductsInput['move_to'] } : {}),
  })
  return (await listCollectionProducts(organization.db, { organizationId: organization.organizationId, collectionId })).map(product => productListItem(product))
}

export async function handleProductsTools(ctx: McpExecutorContext) {
  const { toolName, args, organization } = ctx
  const actor = { actorId: organization.userId }
  const scope = { organizationId: organization.organizationId}

  const principal = memberAccessPrincipal(organization.membership, { env: organization.env })
  const managesCatalog = await roleAllows({ ...principal, permissions: { products: ['update'] } })
  if (['get_product', 'get_product_agreement_template'].includes(toolName)) {
    await assertProductAccess(organization.db, { ...principal, productId: requiredString(args, 'product_id'), patch: undefined })
  }
  if (['create_product', 'update_product'].includes(toolName)) {
    if ((args.stay as { confirmation_mode?: unknown } | undefined)?.confirmation_mode !== undefined) {
      assertDemoOrganizationWriteAccess(organization, organization.isPlatformAdmin)
    }
  }

  switch (toolName) {
    case 'update_menu': {
      const locationId = requiredString(args, 'location_id')
      await authorizeLocation(ctx, locationId)
      if (!organization.publicUrl) throw new HTTPError({ statusCode: 409, statusMessage: 'The site is not public', data: { code: 'SITE_NOT_PUBLIC' } })
      const result = await updateMenu(organization.db, { ...scope, locationId, sections: args.sections as MenuSectionInput[], idempotencyKey: requiredString(args, 'idempotency_key'), actor, env: organization.env })
      return { replayed: result.replayed, sections: result.sections.map(section => ({ collection: mcpCollection(section.collection), products: section.products.filter(product => product.kind === 'dish').map(product => {
        const saved: Record<string, unknown> = mcpProduct(product)
        return Object.fromEntries(menuProductFields.map(field => [field, saved[field]]))
      }) })), public_url: new URL('/menu', organization.publicUrl).toString() }
    }

    // Editor lists page in SQL; public experience eligibility precedes paging.
    case 'list_products': {
      const locationId = args.location_id === undefined ? undefined : requiredString(args, 'location_id')
      if (locationId && managesCatalog) await authorizeLocation(ctx, locationId)
      const kind = args.kind as Product['kind'] | undefined
      const featured = args.featured as boolean | undefined
      const publishedOnly = args.published_only === true
      const pageScope = { resource: 'products', revision: JSON.stringify([organization.organizationId, locationId ?? null, kind ?? null, featured ?? null, publishedOnly, managesCatalog ? null : organization.userId]) }
      const window = mcpPageWindow(args, pageScope)
      const filter = { ...scope, kind, featured, publishedOnly, window, withCounts: true as const, env: organization.env, assignedUserId: managesCatalog ? undefined : organization.userId }
      const products = locationId ? await listLocationProducts(organization.db, { ...filter, locationId }) : await listOrganizationProducts(organization.db, filter)
      return productPage(products, window, pageScope, { organization_id: organization.organizationId, ...(locationId ? { location_id: locationId } : {}), kind: kind ?? 'all', ...(featured === undefined ? {} : { featured }), published_only: publishedOnly })
    }
    case 'get_product': {
      const fields = args.airbnb_finish as AirbnbOnlyField[] | undefined
      if ((args.product_id === undefined) === (args.product_ids === undefined)) throw new HTTPError({ statusCode: 400, message: 'Send product_id or product_ids, not both', data: { code: 'INVALID_REQUEST', field: 'product_ids' } })
      if (args.product_ids !== undefined) {
        if (fields) throw new HTTPError({ statusCode: 400, message: 'airbnb_finish reads one home: send it with product_id', data: { code: 'INVALID_REQUEST', field: 'airbnb_finish' } })
        return { products: await presentProducts(ctx, { ids: requiredStringArray(args.product_ids, 'product_ids') }) }
      }
      const productId = requiredString(args, 'product_id')
      const [product] = await presentProducts(ctx, { ids: [productId] })
      const access = product!.kind === 'stay' && managesCatalog ? await stayAccessFor(principal) : undefined
      const response = access?.manage && !access.operationalOnly
        ? { product: product!, calendar_export_url: await stayCalendarExportAddress(organization.db, organization.env, access, productId) } : { product: product! }
      if (!fields) return response
      // The fields an assistant was asked to finish on Airbnb, read only when it asks: the arrival guide is the home's owners' and admins' to read.
      if (product!.kind !== 'stay') throw new HTTPError({ statusCode: 422, message: 'Only a place to stay is finished on Airbnb', data: { code: 'STAY_REQUIRED', field: 'airbnb_finish' } })
      const finishAccess = access ?? await stayAccessFor(principal)
      // The finish names the home's Wi-Fi, directions and arrival guide: owners and admins only, not a role that runs operations.
      requireManager(finishAccess)
      return { ...response, airbnb_finish: await airbnbFinish(organization.db, organization.env, await readStayHome(organization.db, finishAccess, productId), fields) }
    }

    case 'create_product': {
      // Booking setup or an experience's external destination requests
      // publication. An experience without either starts as a private draft.
      // A supplied page is created and bound in that same batch.
      const page = args.page === undefined ? undefined : args.page as { title: string; path?: string; summary?: string | null; page_type?: 'custom' | 'recipe' | 'legal' | 'system'; recipe?: string | null; sort_order?: number; blocks: unknown }
      const idempotencyKey = requiredString(args, 'idempotency_key')
      const booking = args.booking as ProductBookingSetupInput | undefined
      if (booking?.location_id) await authorizeLocation(ctx, booking.location_id)
      const stayLocation = (args.stay as { location_id?: unknown } | undefined)?.location_id
      if (typeof stayLocation === 'string') await authorizeLocation(ctx, stayLocation)
      const product = await createProduct(organization.db, {
        organizationId: organization.organizationId,
        env: organization.env,
        product: omit(args, ['page', 'booking', 'idempotency_key']) as unknown as CreateProductInput, actor,
        publication: { published: Boolean(booking || (args.kind === 'experience' && args.order_url)) },
        ...(booking ? { booking: { data: booking, env: organization.env } } : {}),
        ...(page ? { page: { data: page, env: organization.env } } : {}),
        idempotencyKey,
      })
      return await productResponse(ctx, product)
    }
    case 'get_product_agreement_template':
    case 'set_product_agreement_template': {
      const product = await requireOrganizationProduct(organization.db, { ...scope, productId: requiredString(args, 'product_id') })
      if (toolName === 'set_product_agreement_template') {
        await assertProductAccess(organization.db, { ...principal, productId: product.id, patch: { agreement_template: args.text ?? null } })
        await saveAgreementTemplate(organization.env, organization.db, { organizationId: organization.organizationId, userId: organization.userId, productId: product.id, kind: product.kind, text: args.text ?? null })
      }
      return { text: await readAgreementTemplate(organization.env, organization.db, organization.organizationId, product.id) }
    }
    case 'update_product': {
      const productId = requiredString(args, 'product_id')
      await requireOrganizationProduct(organization.db, { ...scope, productId })
      const { published, locations, booking: bookingArg, stay: stayArg, product_id: _productId, idempotency_key: _key, ...core } = args
      const { arrival_guide, accessibility, rooms, removed_room_ids, team, cleaning, ...stayFields } = (stayArg ?? {}) as Record<string, unknown>
      const booking = bookingArg as (ProductBookingSetupInput & Record<string, unknown>) | undefined
      // A saved booking is changed field by field; a product without one has it set up.
      const configured = booking !== undefined && Boolean(await queryFirst(organization.db, 'SELECT 1 FROM product_booking_configs WHERE organization_id = ? AND product_id = ?', [organization.organizationId, productId]))
      const patch = { ...core, ...(Object.keys(stayFields).length ? { stay: stayFields } : {}) }
      await assertProductAccess(organization.db, { ...principal, productId, patch: configured ? { ...patch, ...booking } : { ...patch, ...(booking ? { booking } : {}) } })
      // Each part is its own write, in this order; one that fails is the call's failure, with the parts before it saved.
      const unsynced: AirbnbUnsynced = []
      // A save that reached a connected channel says so once, from whichever part pushed.
      let channelPush: Awaited<ReturnType<typeof updateProduct>>['channel_push'] = null
      if (Object.keys(patch).length || (booking && !configured)) {
        if (booking?.location_id && !configured) await authorizeLocation(ctx, booking.location_id)
        const updated = await updateProduct(organization.db, {
          ...scope, productId, patch: patch as unknown as UpdateProductInput, actor, env: organization.env, allowHomeActivation: false,
          ...(booking && !configured ? { booking: { data: booking, env: organization.env } } : {}),
          ...(args.idempotency_key ? { idempotencyKey: requiredString(args, 'idempotency_key') } : {}),
        })
        unsynced.push(...updated.airbnb_unsynced)
        channelPush = updated.channel_push
      }
      if (booking && configured) await changeBooking(ctx, productId, booking, managesCatalog)
      const home = await saveHomeParts(ctx, productId, { arrival_guide, accessibility, rooms, removed_room_ids, team, cleaning })
      unsynced.push(...home.unsynced)
      channelPush ??= home.channelPush
      for (const entry of (locations ?? []) as Array<{ location_id: string; active?: boolean; published?: boolean }>) {
        await authorizeLocation(ctx, entry.location_id)
        await setProductLocation(organization.db, { organizationId: organization.organizationId, productId, locationId: entry.location_id, active: entry.active, published: entry.published, actor, env: organization.env })
      }
      if (published !== undefined) await publishProduct(ctx, productId, published)
      const [presented] = await presentProducts(ctx, { ids: [productId] })
      const response = { product: { ...presented!, channel_push: channelPush } }
      if (!unsynced.length) return { product: { ...response.product, airbnb_unsynced: unsynced } }
      // What the save left Airbnb without, ready for the assistant to finish there.
      const access = await stayAccessFor(principal)
      // The save is committed: a member who is not an owner or admin gets it without the arrival guide's values, not a refusal.
      if (!access.manage || access.operationalOnly) return { product: { ...response.product, airbnb_unsynced: unsynced } }
      const finish = await airbnbFinish(organization.db, organization.env, await readStayHome(organization.db, access, productId), [...new Set(unsynced.map(entry => entry.field))])
      return { product: { ...response.product, airbnb_unsynced: unsynced, airbnb_finish: finish } }
    }
    case 'delete_product': {
      const productId = requiredString(args, 'product_id')
      await requireOrganizationProduct(organization.db, { ...scope, productId })
      return await deleteProduct(organization.db, { organizationId: organization.organizationId, productId, env: organization.env, actorId: organization.userId })
    }

    case 'list_collections': {
      const locationId = args.location_id === undefined ? undefined : (args.location_id === null ? null : requiredString(args, 'location_id'))
      return { collections: (await listCollections(organization.db, { ...scope, locationId })).map(mcpCollection) }
    }
    case 'create_collection': {
      const locationId = typeof args.location_id === 'string' ? args.location_id : null
      if (locationId) await authorizeLocation(ctx, locationId)
      const collection = await createCollection(organization.db, {
        organizationId: organization.organizationId,
        collection: {
          location_id: locationId,
          name: requiredString(args, 'name'),
          description: typeof args.description === 'string' ? args.description : null,
          sort_order: typeof args.sort_order === 'number' ? args.sort_order : undefined,
        },
        actor,
      })
      if (args.product_ids === undefined) return { collection: mcpCollection(collection) }
      return { collection: mcpCollection(collection), products: await setProductsOf(ctx, collection.id) }
    }
    case 'update_collection': {
      const collectionId = requiredString(args, 'collection_id')
      const patch = Object.fromEntries(['name', 'description'].filter(field => args[field] !== undefined).map(field => [field, args[field]]))
      // Its details, its place, then its products: each is its own write, and one that fails is the call's failure.
      let collection = Object.keys(patch).length
        ? await updateCollection(organization.db, { organizationId: organization.organizationId, collectionId, patch, actor })
        : (await listCollections(organization.db, { ...scope, collectionIds: [collectionId] }))[0]
      if (!collection) throw new HTTPError({ statusCode: 404, statusMessage: 'Collection not found', data: { code: 'COLLECTION_NOT_FOUND', field: 'collection_id' } })
      if (args.sort_order !== undefined) {
        const locationId = collection.location_id ?? null
        const siblings = (await listCollections(organization.db, { ...scope, locationId })).map(entry => entry.id)
        await reorderCollections(organization.db, { ...scope, locationId, collectionIds: placedAt(siblings, collectionId, args.sort_order), actor })
        collection = (await listCollections(organization.db, { ...scope, locationId })).find(entry => entry.id === collectionId) ?? collection
      }
      if (args.product_ids === undefined) return { collection: mcpCollection(collection) }
      return { collection: mcpCollection(collection), products: await setProductsOf(ctx, collectionId) }
    }
    case 'delete_collection':
      await deleteCollection(organization.db, {
        organizationId: organization.organizationId, collectionId: requiredString(args, 'collection_id'),
      })
      return { deleted: true }


  }
  return NOT_HANDLED
}
