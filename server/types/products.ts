import type { HomeListingStatus } from '~/server/integrations/channex/listing-status'
import type { StayAmenity, StayCancellationPolicy, StayLongTermCancellationPolicy, StayPropertyType, StayPropertyTypeGroup, StayListingType, StayPropertySizeUnit } from '~/shared/stay-listing'
import type { ResolvedMediaAsset } from '~/server/utils/media-asset-manager'
import type { Price, PriceInput } from '~/shared/prices'
import type { ProductDetails, ProductDetailsPatch, ProductKind } from '~/shared/product-details'
import type { SocialImageSource } from '~/utils/social-metadata'
import type { StayPhotoRoom } from '~/shared/stay-photos'
import type { StayHomeAccessibility } from '~/shared/stay-accessibility'
import type { InventoryPolicy, ProductOption } from '~/shared/goods'

export type ProductSource = 'manual' | 'template' | 'ai' | 'import' | 'copy'

/** A variant's goods facts (Shopify's variant and inventory item): its option values, picture, parcel, customs and stock rule. */
export interface ProductVariantGoods {
  /** One value per product option, in the product's option order. */
  option_values: string[]
  /** The product photo this variant shows. */
  media_asset_id: string | null
  weight_grams: number | null
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
  hs_code: string | null
  /** ISO 3166-1 alpha-2. */
  country_of_origin: string | null
  inventory_tracked: boolean
  inventory_policy: InventoryPolicy
}

/** One buyable configuration. Every product has at least one. */
export interface ProductVariant extends ProductVariantGoods {
  id: string
  product_id: string
  name: string
  sku: string | null
  active: boolean
  sort_order: number
  /** A tracked variant's stock at each location that counts it; empty when untracked. */
  inventory_levels: Array<{ location_id: string; available: number }>
  prices: Price[]
}

/** Site publication state. Absent from the map means the site does not carry it. */
export interface ProductPublication {
  organization_id: string
  published: boolean
}

/** Where the product is offered, and under what controls. */
export interface ProductLocation {
  location_id: string
  active: boolean
  published: boolean
}

export interface Collection {
  id: string
  organization_id: string
  location_id: string | null
  name: string
  slug: string
  description: string | null
  /** The section's own picture, its `image` placement; null when it has none, never another owner's. */
  image: ResolvedMediaAsset | null
  sort_order: number
  created_at: string
  updated_at: string
  created_by: string
  updated_by: string
}

/** What generating a session offering's occurrences starts from (unit `slot`). Sessions keep their own. */
export type ProductBookingConfig = Pick<import('~/server/utils/availability').ProductBookingConfigRecord, 'duration_minutes' | 'seating_interval_minutes' | 'default_capacity' | 'confirmation_mode' | 'online_payment_required' | 'held_online' | 'scheduling_mode' | 'assigned_member_id' | 'advance_notice_minutes' | 'questions' | 'questions_revision' | 'party_size_min' | 'party_size_max' | 'minimum_guest_age' | 'accessibility_contact_required' | 'payment_basis' | 'payment_min_party_size' | 'deposit_minor' | 'prepayment_minor' | 'prepayment_basis' | 'prepayment_refundable'>

/**
 * A place to stay: the one location it is at and its stay settings. Times are
 * local HH:MM in that location's timezone. How the home is booked (times,
 * guests, minimum nights, cancellation, who looks after it and its questions)
 * is stored as its booking configuration, unit `nights`, and presented here;
 * `Product.booking` is a session offering's.
 */
export interface ProductStayConfig {
  listing_status?: HomeListingStatus
  /** The physical unit whose availability this home shares with the other homes carrying it; null for a home on its own. Read only. */
  unit_id?: string | null
  /** Short operator-only home identity; never published or sent as the Airbnb title. */
  internal_name: string
  /** Authored rooms and their Product photo memberships; written through the photo tour operations. */
  photo_rooms: StayPhotoRoom[]
  /** Listing-wide host-authored answers and Product image evidence, in catalog order. */
  accessibility: StayHomeAccessibility[]
  location_id: string
  check_in_time: string | null
  /** The end of the check-in window; null is a flexible end. An end earlier than check_in_time is after midnight. */
  check_in_end_time: string | null
  check_out_time: string | null
  max_guests: number
  confirmation_mode: import('~/shared/lodging-booking').LodgingConfirmationMode
  /** The listing’s required default minimum; dated arrival rules may override it. */
  min_nights: number
  /** The refundable security deposit each new stay at this home asks for (#1908); null asks for none. */
  deposit_minor: number | null
  /** Actual optional weekday minimums and weekend price; null means no such rules. */
  calendar_rules: import('~/shared/bookings').StayCalendarRules | null
  /** What the home is: Airbnb's property group and a type in it, both or neither; null when the host has not said. */
  property_type_group: StayPropertyTypeGroup | null
  property_type: StayPropertyType | null
  listing_type: StayListingType | null
  /** Floors are one-based. Null means the host has not said. */
  total_floors: number | null
  listing_floor: number | null
  year_built: number | null
  /** The authored indoor area and its unit, both populated or both null. */
  property_size: number | null
  property_size_unit: StayPropertySizeUnit | null
  /** 0 is a studio. null when the host has not said. */
  bedrooms: number | null
  beds: number | null
  /** Whole and half baths, such as 3.5. */
  bathrooms: number | null
  /** The amenity codes the home offers, in catalog order; empty offers none. */
  amenities: StayAmenity[]
  /** Explicit amenity reports in catalog order; absent codes are unknown. */
  amenity_answers: import('~/shared/stay-listing').StayAmenityAnswer[]
  /** For stays shorter than 28 nights. Shown to guests; it does not refund by itself. */
  cancellation_policy: StayCancellationPolicy | null
  /** For stays of 28 nights or more. */
  long_term_cancellation_policy: StayLongTermCancellationPolicy | null
  /** Guests may choose a non-refundable rate, 10% less, for a stay under 28 nights (Airbnb's additional policy option). */
  non_refundable_option: boolean
  /** Who looks after the home: their stays are what an assigned member sees. */
  assigned_member_id: string | null
  /** Whether the home is live, so billed: active at its active location, and published or syncing with Airbnb. Read only. */
  live: boolean
  /** The host's own questions asked with each direct stay, and the revision a form built from them carries. */
  questions: import('~/shared/form-questions').FormQuestion[]
  questions_revision: string
}

/** What a home is and offers; unsaid when a home is created without them. */
export type StayListingField = 'property_type_group' | 'property_type' | 'listing_type' | 'total_floors' | 'listing_floor' | 'year_built' | 'property_size' | 'property_size_unit' | 'bedrooms' | 'beds' | 'bathrooms' | 'amenities' | 'amenity_answers' | 'cancellation_policy' | 'long_term_cancellation_policy' | 'non_refundable_option'
export type ProductStayConfigInput = Omit<ProductStayConfig, StayListingField | 'internal_name' | 'photo_rooms' | 'accessibility' | 'check_in_end_time' | 'calendar_rules' | 'live' | 'questions' | 'questions_revision' | 'deposit_minor' | 'confirmation_mode'> & Partial<Pick<ProductStayConfig, Exclude<StayListingField, 'amenity_answers'> | 'internal_name' | 'check_in_end_time' | 'calendar_rules' | 'deposit_minor' | 'confirmation_mode'>> & { amenity_answers?: import('~/shared/stay-listing').StayAmenityAnswerPatch[] }

/** Who looks after a product: workspace state the public site never carries. */
export type StaffAssignment = 'assigned_member_id'

/** Membership of one product in one collection, carrying its position there. */
export interface CollectionMembership {
  collection_id: string
  sort_order: number
}

/**
 * Catalog identity. Publication, location, pricing, grouping, stock and
 * booking are relationships hanging off this, never columns on it, so the same
 * product can appear on two sites at two prices without being duplicated.
 */
export interface Product {
  kind: ProductKind
  id: string
  organization_id: string
  name: string
  slug: string
  description: string
  /** Merchant sale-enable control. Not visibility, not stock. */
  active: boolean
  order_url: string | null
  /** Stripe `unit_label`: a unit noun such as 'person'. Never pricing prose. */
  unit_label: string | null
  marketing_features: string[]
  /** Validated string-to-string annotations. No domain behavior reads this. */
  metadata: Record<string, string>
  tax_code: string | null
  /** Shopify's product options, whose values the variants combine. */
  options: ProductOption[]
  /** Business days to ship from stock, and to make to order past it; null is not stated. */
  processing_days: number | null
  made_to_order_days: number | null
  variants: ProductVariant[]
  /** Typed descriptive attributes, keyed by '<namespace>.<key>'. */
  details: ProductDetails
  publications: ProductPublication[]
  locations: ProductLocation[]
  collections: CollectionMembership[]
  /**
   * Non-null exactly when this product takes bookings.
   *
   * The existence of the configuration row is the capability — not a vertical,
   * not a type, not a non-null duration. Every surface reads it from here, so
   * the CMS and the public page cannot disagree about whether a product is
   * bookable or about the defaults its sessions are generated from.
   */
  booking: ProductBookingConfig | null
  /** Non-null exactly when this product is a place to stay (kind `stay`). */
  stay: (ProductStayConfig & import('~/shared/bookings').StayRestrictedWeekdays) | null
  /**
   * The source page this product owns, or null when it has none. The binding
   * is the page's root `product_id`; translations inherit it. A product's
   * Page content is this document, edited through the shared page editor.
   */
  page: ProductPage | null
  image: ResolvedMediaAsset | null
  gallery: ResolvedMediaAsset[]
  /** The PDF every guest signs when booking it: a rental agreement, waiver, engagement letter or event contract. */
  agreement: (ResolvedMediaAsset & { file_name: string | null }) | null
  /** The listing has the business's own agreement template, filled from each booking before it is sent. */
  agreement_template: boolean
  /** Its pictures and videos; the agreement is never one of them. */
  media: ResolvedMediaAsset[]
  social_image: SocialImageSource | null
  source: ProductSource
  created_at: string
  updated_at: string
  created_by: string
  updated_by: string
}

/** The page a product owns: its source document's id, public path and title. */
export type CatalogProduct = Pick<Product, 'id' | 'name' | 'kind' | 'active' | 'variants' | 'collections' | 'locations' | 'publications' | 'image'>
  & { stay: Pick<ProductStayConfig, 'internal_name'> | null; booking: Pick<ProductBookingConfig, 'held_online' | 'duration_minutes'> | null }

export interface ProductPage {
  id: string
  path: string
  title: string
}

export interface ProductVariantInput extends Partial<ProductVariantGoods> {
  id?: string
  name: string
  sku?: string | null
  active?: boolean
  sort_order?: number
  prices?: PriceInput[]
}

export interface CreateProductInput {
  kind: ProductKind
  name: string
  description?: string
  active?: boolean
  order_url?: string | null
  unit_label?: string | null
  marketing_features?: string[]
  metadata?: Record<string, string>
  tax_code?: string | null
  options?: ProductOption[]
  processing_days?: number | null
  made_to_order_days?: number | null
  /** Omitted means one default variant is created. */
  variants?: ProductVariantInput[]
  details?: ProductDetails
  source?: ProductSource
  /** Required for kind `stay` and refused for every other kind. */
  stay?: ProductStayConfigInput
}

/** Existing identities accept partial fields; a new entry must supply its required fields. */
export type ProductVariantPatchInput = Omit<Partial<ProductVariantInput>, 'prices'> & {
  prices?: Partial<PriceInput>[]
  /** Merge preserves unmentioned prices. Replace removes prices omitted from the supplied list. */
  prices_mode?: 'merge' | 'replace'
}

export type UpdateProductInput = Partial<Omit<CreateProductInput, 'source' | 'variants' | 'stay' | 'details'>> & {
  /** The Product updated_at from the caller's read; a stale snapshot refuses the entire edit. */
  updated_at?: string
  /** Stay settings to change. The location a home is at is fixed when it is created. */
  stay?: Partial<Omit<ProductStayConfig, 'unit_id' | 'location_id' | 'photo_rooms' | 'amenity_answers' | 'accessibility' | 'questions' | 'questions_revision'>> & { amenity_answers?: import('~/shared/stay-listing').StayAmenityAnswerPatch[]
    /** Saved on its own: another home's product_id joins that home's unit; null takes this home out of its unit. */
    unit_with_product_id?: string | null
    /** The complete replacement question list, sent with the revision it replaces. */
    questions?: unknown; expected_questions_revision?: string }
  variants?: ProductVariantPatchInput[]
  /** Stock counts for variants, by their option values, at one location, written in the same batch as the product. */
  stock?: { location_id: string; levels: Array<{ option_values: string[]; available: number }> }
  /** Merge preserves unmentioned variants. Replace removes variants omitted from the supplied list. */
  variants_mode?: 'merge' | 'replace'
} & ({
  /** Merge preserves unmentioned facts; null explicitly removes a named fact. */
  details_mode: 'merge'
  details: ProductDetailsPatch
} | {
  /** Omitted or replace replaces the detail map, retaining featured unless supplied. */
  details_mode?: 'replace'
  details?: ProductDetails
})

export interface SetProductPublicationInput {
  organization_id: string
  published: boolean
}

export interface SetProductLocationInput {
  location_id: string
  active?: boolean
  published?: boolean
}

export interface CreateCollectionInput {
  location_id?: string | null
  name: string
  description?: string | null
  sort_order?: number
}

export interface UpdateCollectionInput {
  name?: string
  description?: string | null
  sort_order?: number
}

/** The complete intended membership and order. Partial orders are rejected. */
export interface SetCollectionProductsInput {
  collection_id: string
  product_ids: string[]
  expected_product_ids?: string[]
  /** Source removals append to this collection, atomically, under both complete ordered snapshots. */
  move_to?: { collection_id: string; expected_product_ids: string[] }
}

export interface ReorderCollectionsInput {
  organization_id: string
  location_id?: string | null
  collection_ids: string[]
  expected_collection_ids?: string[]
}



/**
 * The public surfaces a catalog reaches guests through.
 *
 * Dishes use the Menu, experiences use Experiences, homes use Places to stay,
 * and practice areas and consultations use the products surface, presented
 * as Services by a legal practice.
 */
export type ProductSurface = 'menu' | 'products' | 'experiences' | 'stays'

/** The surfaces whose items have a page of the site's own, named by the item's slug alone: experiences, homes and physical items. */
export type SiteProductSurface = 'experiences' | 'stays' | 'products'

export interface ProductPresentation {
  feature: 'products'
  collectionPath: '/menu' | '/products' | '/services' | '/experiences' | '/stays' | '/schedule'
  locationCollectionSegment: ProductSurface
  productPath: (_locationSlug: string, _productSlug: string) => string
  collectionLabel: 'Menu' | 'Products' | 'Experiences' | 'Consultations' | 'Services' | 'Places to stay'
  itemLabel: 'Dish' | 'Product' | 'Experience' | 'Service' | 'Place to stay'
  // English plurals are irregular enough here ("Dish" -> "Dishes",
  // "Collection" -> "Collections") that appending an "s" produces visible typos.
  itemLabelPlural: 'Dishes' | 'Products' | 'Experiences' | 'Services' | 'Places to stay'
  collectionGroupLabel: 'Section' | 'Collection'
  collectionGroupLabelPlural: 'Sections' | 'Collections'
  /**
   * What this surface presents in schema.org's vocabulary: dishes are
   * MenuItems, a bookable experience is an Event and a place to stay is an
   * Accommodation. A priced offering can also use Product.
   */
  structuredDataType: 'MenuItem' | 'Product' | 'Event' | 'Accommodation'
}

/** A product as the public site serves it: everything but who on the team looks after it and whether a home is billed. */
export type PublicProduct<T extends Product = Product> = Omit<T, 'booking' | 'stay'> & {
  booking: Omit<ProductBookingConfig, StaffAssignment> | null
  stay: Omit<ProductStayConfig, StaffAssignment | 'live' | 'internal_name' | 'listing_status'> | null
}

/** Fields a menu card uses from the published product and its applicable prices. */
export type MenuPrice = Pick<Price, 'id' | 'active' | 'currency' | 'location_id' | 'type'
  | 'recurring_interval' | 'recurring_interval_count' | 'valid_from_at' | 'valid_until_at'
  | 'unit_amount' | 'compare_at_unit_amount'>

export type PublicMenuProduct = Pick<PublicProduct, 'id' | 'name' | 'slug' | 'description' | 'active'
  | 'details' | 'locations' | 'collections' | 'image' | 'order_url' | 'updated_at'> & {
  kind: 'dish'
  booking: Pick<ProductBookingConfig, 'held_online' | 'duration_minutes' | 'default_capacity'> | null
  page: Pick<NonNullable<Product['page']>, 'path'> | null
  stay: null
  variants: Array<Pick<ProductVariant, 'id' | 'name' | 'active'> & { prices: MenuPrice[] }>
}
