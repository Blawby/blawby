import type englishManifest from "../i18n/locales/en"
import { platformText } from "../shared/platform-locales"
import { schemaPostalAddress, type PostalAddress } from "./postal-address"

export type OrganizationVertical =
  | "restaurant"
  | "experience"
  | "service"
  | "lodging"
  | "agency";

// The single canonical list of app-level verticals a tenant can be created
// or migrated with. This is the one place that enumerates every supported
// value — server/utils/organization-provisioning.ts's VALID_VERTICALS re-exports this
// rather than redeclaring its own array, and any UI vertical picker should
// import this (or ALL_VERTICALS) instead of hand-writing a local
// 'restaurant' | 'experience' union that silently omits new verticals.
export const ALL_VERTICALS: OrganizationVertical[] = ["restaurant", "experience", "service", "lodging", "agency"];

// Vertical wording lives in the platform catalogs under `vertical.*` (and the
// shared site keys a vertical reuses), so every language a site can be
// published in has it: shared/platform-locales.ts refuses to load a catalog
// that is missing any key the English manifest has.
type MessageKey<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : MessageKey<T[K], `${P}${K}.`>
}[keyof T & string]
type CatalogKey = MessageKey<typeof englishManifest>

export type VerticalCopy = {
  assigneeLabel: string
  assigneeNoun: string
  ctaRoute: string
  contactSubtitle: string
  contactSubjectCatering: string
  reserveCta: string | null
  reservationPageKicker: string
  reservationRequestButton: string
  reservationWord: string
  reservationExploreLabel: string
  reservationExploreRoute: string
  experiencesPageTitle: string
  staysPageTitle: string
  listingCatalogTitle: string
  productCollectionLabel: string
  productCollectionHeading: (organization: string) => string
  locationGroupLine: (count: number) => string
  otherLocationsHeading: string
  seoReservationDescription: (name: string) => string
  findUsKicker: string
  visitLocationCta: string
  whatGuestsSayLabel: string
  reviewHeading: string
  openNowLabel: string
  closedLabel: string
  connectGoogleLocationsCta: string
  temporarilyUnavailableLabel: string
  viewExperienceCta: string
  guestsMaxLabel: (count: number) => string
  bookingConfirmedLabel: string
  nameLabel: string
  dateLabel: string
  timeLabel: string
  selectTimeLabel: string
  guestsLabel: string
  specialRequestsLabel: string
  guestLabel: string
  guestsLabelPlural: string
  goodToKnowKicker: string
  locationLabel: string
  thankYouLabel: (name: string) => string
  callUsLabel: (phone: string) => string
  /** Why a page wants its photo, in the words for the people who visit it. */
  pagePhotosReason: string
  /** What an empty page is for, in the same words. */
  pageEmptyReason: string
}

type Route = "ctaRoute" | "reservationExploreRoute"
type VerticalKeys = { [K in Exclude<keyof VerticalCopy, Route>]: VerticalCopy[K] extends string ? CatalogKey : VerticalCopy[K] extends string | null ? CatalogKey | null : CatalogKey }

const shared = {
  nameLabel: "vertical.name",
  dateLabel: "payment.date",
  timeLabel: "vertical.time",
  selectTimeLabel: "site.experience_detail.select_time",
  openNowLabel: "site.location.open_now",
  closedLabel: "site.location.closed",
  temporarilyUnavailableLabel: "site.common.temporarily_unavailable",
  goodToKnowKicker: "site.location.good_to_know",
  staysPageTitle: "site.footer.stays",
  listingCatalogTitle: "cms.catalog",
  productCollectionLabel: "site.footer.products",
  productCollectionHeading: "site.products.collection_title",
  reviewHeading: "site.reviews.title",
  bookingConfirmedLabel: "booking.confirmed",
  thankYouLabel: "vertical.thank_you",
} as const satisfies Partial<VerticalKeys>

const hosted = {
  ...shared,
  assigneeLabel: "vertical.host",
  assigneeNoun: "vertical.host_noun",
  experiencesPageTitle: "site.header.experiences",
  findUsKicker: "site.location.find_us",
  whatGuestsSayLabel: "vertical.what_guests_say",
  connectGoogleLocationsCta: "vertical.connect_google_locations",
  viewExperienceCta: "site.common.view_experience",
  guestsMaxLabel: "vertical.guests_max",
  guestsLabel: "vertical.guests",
  specialRequestsLabel: "site.experience_detail.special_requests",
  guestLabel: "site.experience_detail.guest",
  guestsLabelPlural: "site.experience_detail.guests",
  callUsLabel: "vertical.call_us",
} as const satisfies Partial<VerticalKeys>

const experience: VerticalKeys = {
  ...hosted,
  contactSubtitle: "vertical.experience.contact_subtitle",
  contactSubjectCatering: "vertical.experience.contact_subject",
  reserveCta: "vertical.experience.reserve",
  reservationPageKicker: "vertical.experience.page_kicker",
  reservationRequestButton: "vertical.experience.request",
  reservationWord: "vertical.experience.word",
  reservationExploreLabel: "vertical.experience.explore",
  locationGroupLine: "vertical.experience.location_group",
  otherLocationsHeading: "vertical.experience.other_locations",
  seoReservationDescription: "vertical.experience.seo_description",
  pagePhotosReason: "vertical.experience.page_photos",
  pageEmptyReason: "vertical.experience.page_empty",
  visitLocationCta: "vertical.experience.visit_location",
  locationLabel: "vertical.experience.location",
}

const KEYS: Record<OrganizationVertical, VerticalKeys> = {
  restaurant: {
    ...hosted,
    contactSubtitle: "vertical.restaurant.contact_subtitle",
    contactSubjectCatering: "vertical.restaurant.contact_subject",
    reserveCta: "vertical.restaurant.reserve",
    reservationPageKicker: "site.header.reservations",
    reservationRequestButton: "vertical.restaurant.request",
    reservationWord: "vertical.restaurant.word",
    reservationExploreLabel: "site.hero.view_menu",
    locationGroupLine: "vertical.restaurant.location_group",
    otherLocationsHeading: "vertical.restaurant.other_locations",
    seoReservationDescription: "vertical.restaurant.seo_description",
    pagePhotosReason: "vertical.restaurant.page_photos",
    pageEmptyReason: "vertical.restaurant.page_empty",
    visitLocationCta: "vertical.restaurant.visit_location",
    locationLabel: "vertical.restaurant.location",
  },
  experience,
  // Lodging lists homes at /stays; business address records are not properties.
  lodging: {
    ...experience,
    listingCatalogTitle: "cms.stay_your_listings",
    contactSubtitle: "vertical.lodging.contact_subtitle",
    contactSubjectCatering: "vertical.lodging.contact_subject",
    reserveCta: "stay.check_availability",
    reservationPageKicker: "vertical.lodging.page_kicker",
    reservationRequestButton: "vertical.lodging.request",
    reservationWord: "vertical.lodging.word",
    reservationExploreLabel: "vertical.lodging.explore",
    seoReservationDescription: "vertical.lodging.seo_description",
    pagePhotosReason: "vertical.lodging.page_photos",
    pageEmptyReason: "vertical.lodging.page_empty",
  },
  // A legal practice books consultations from its practice areas; it has no
  // table or class to reserve, so it has no reserve action.
  service: {
    ...shared,
    assigneeLabel: "vertical.service.assignee",
    assigneeNoun: "vertical.service.assignee_noun",
    contactSubtitle: "vertical.service.contact_subtitle",
    contactSubjectCatering: "vertical.service.contact_subject",
    reserveCta: null,
    reservationPageKicker: "vertical.service.page_kicker",
    reservationRequestButton: "vertical.service.request",
    reservationWord: "vertical.service.word",
    reservationExploreLabel: "vertical.service.explore",
    experiencesPageTitle: "vertical.service.practice_areas",
    productCollectionLabel: "vertical.service.practice_areas",
    productCollectionHeading: "vertical.service.practice_areas",
    bookingConfirmedLabel: "cms_metadata.messages.the_consultation_is_confirmed",
    locationGroupLine: "vertical.service.location_group",
    otherLocationsHeading: "vertical.service.other_locations",
    seoReservationDescription: "vertical.service.seo_description",
    pagePhotosReason: "vertical.service.page_photos",
    pageEmptyReason: "vertical.service.page_empty",
    findUsKicker: "site.header.contact",
    visitLocationCta: "vertical.service.visit_location",
    whatGuestsSayLabel: "vertical.service.what_clients_say",
    reviewHeading: "vertical.service.what_clients_say",
    connectGoogleLocationsCta: "vertical.service.connect_google_locations",
    viewExperienceCta: "vertical.service.view_practice_area",
    guestsMaxLabel: "vertical.service.clients_max",
    guestsLabel: "vertical.service.clients_label",
    specialRequestsLabel: "vertical.service.special_requests",
    guestLabel: "vertical.service.client",
    guestsLabelPlural: "vertical.service.clients",
    locationLabel: "vertical.service.location",
    callUsLabel: "vertical.service.call",
  },
  // An agency publishes pages, articles, case studies and video and is reached
  // through its contact form, so its one action is "Get in touch" → /contact.
  agency: {
    ...shared,
    assigneeLabel: "vertical.agency.assignee",
    assigneeNoun: "vertical.agency.assignee_noun",
    contactSubtitle: "vertical.agency.contact_subtitle",
    contactSubjectCatering: "vertical.agency.contact_subject",
    reserveCta: "vertical.agency.reserve",
    reservationPageKicker: "vertical.agency.page_kicker",
    reservationRequestButton: "vertical.agency.request",
    reservationWord: "vertical.agency.word",
    reservationExploreLabel: "vertical.agency.explore",
    experiencesPageTitle: "vertical.agency.offerings",
    locationGroupLine: "vertical.agency.location_group",
    otherLocationsHeading: "vertical.agency.other_locations",
    seoReservationDescription: "vertical.agency.seo_description",
    pagePhotosReason: "vertical.agency.page_photos",
    pageEmptyReason: "vertical.agency.page_empty",
    findUsKicker: "site.header.contact",
    visitLocationCta: "vertical.agency.visit_location",
    whatGuestsSayLabel: "vertical.agency.what_clients_say",
    reviewHeading: "vertical.agency.what_clients_say",
    connectGoogleLocationsCta: "vertical.agency.connect_google_locations",
    viewExperienceCta: "vertical.agency.view_offering",
    guestsMaxLabel: "vertical.agency.people_max",
    guestsLabel: "vertical.agency.people",
    specialRequestsLabel: "vertical.agency.project_details",
    guestLabel: "vertical.agency.person",
    guestsLabelPlural: "vertical.agency.people_plural",
    locationLabel: "vertical.agency.location",
    callUsLabel: "vertical.call_us",
  },
}

const ROUTES: Record<OrganizationVertical, Pick<VerticalCopy, Route>> = {
  restaurant: { ctaRoute: "/reservations", reservationExploreRoute: "/menu" },
  experience: { ctaRoute: "/experiences", reservationExploreRoute: "/experiences" },
  lodging: { ctaRoute: "", reservationExploreRoute: "" },
  service: { ctaRoute: "", reservationExploreRoute: "/services" },
  agency: { ctaRoute: "/contact", reservationExploreRoute: "/blog" },
}

export function normalizeVertical(vertical: string | null | undefined): string {
  // `organizations.vertical` is NOT NULL (organizations_vertical_check in server/db/schema.ts).
  // Every caller already gates on the site being loaded before calling this,
  // or uses its own local ref for a genuine pre-creation onboarding default —
  // so a missing vertical here means the caller's data source failed to load,
  // not a state to paper over with a default vertical's copy.
  if (vertical == null || vertical === "") {
    throw new Error("normalizeVertical() received a missing vertical — the site data has not loaded correctly.")
  }
  return vertical
}

export function getVerticalLabel(vertical: string | null | undefined, locale = 'en'): string {
  const v = normalizeVertical(vertical)
  const kind = ALL_VERTICALS.includes(v as OrganizationVertical) ? v : 'business'
  return platformText(locale, `cms_metadata.workspace.${kind}`)
}

export function getVerticalCopy(vertical: string | null | undefined, locale: string = "en"): VerticalCopy {
  const v = normalizeVertical(vertical)
  if (!Object.hasOwn(KEYS, v)) throw new Error(`getVerticalCopy() has no copy for vertical "${v}".`)
  const t = (key: string, values: Record<string, string | number> = {}) => platformText(locale, key, values)
  const keys = KEYS[v as OrganizationVertical]
  const text = (key: CatalogKey) => t(key)
  return {
    ...ROUTES[v as OrganizationVertical],
    assigneeLabel: text(keys.assigneeLabel),
    assigneeNoun: text(keys.assigneeNoun),
    contactSubtitle: text(keys.contactSubtitle),
    contactSubjectCatering: text(keys.contactSubjectCatering),
    reserveCta: keys.reserveCta ? text(keys.reserveCta) : null,
    reservationPageKicker: text(keys.reservationPageKicker),
    reservationRequestButton: text(keys.reservationRequestButton),
    reservationWord: text(keys.reservationWord),
    reservationExploreLabel: text(keys.reservationExploreLabel),
    experiencesPageTitle: text(keys.experiencesPageTitle),
    staysPageTitle: text(keys.staysPageTitle),
    listingCatalogTitle: text(keys.listingCatalogTitle),
    productCollectionLabel: text(keys.productCollectionLabel),
    productCollectionHeading: (organization: string) => t(keys.productCollectionHeading, { organization }),
    locationGroupLine: (count: number) => t(keys.locationGroupLine, { count }),
    otherLocationsHeading: text(keys.otherLocationsHeading),
    seoReservationDescription: (name: string) => t(keys.seoReservationDescription, { name }),
    findUsKicker: text(keys.findUsKicker),
    visitLocationCta: text(keys.visitLocationCta),
    whatGuestsSayLabel: text(keys.whatGuestsSayLabel),
    reviewHeading: text(keys.reviewHeading),
    openNowLabel: text(keys.openNowLabel),
    closedLabel: text(keys.closedLabel),
    connectGoogleLocationsCta: text(keys.connectGoogleLocationsCta),
    temporarilyUnavailableLabel: text(keys.temporarilyUnavailableLabel),
    viewExperienceCta: text(keys.viewExperienceCta),
    guestsMaxLabel: (count: number) => t(keys.guestsMaxLabel, { count }),
    bookingConfirmedLabel: text(keys.bookingConfirmedLabel),
    nameLabel: text(keys.nameLabel),
    dateLabel: text(keys.dateLabel),
    timeLabel: text(keys.timeLabel),
    selectTimeLabel: text(keys.selectTimeLabel),
    guestsLabel: text(keys.guestsLabel),
    specialRequestsLabel: text(keys.specialRequestsLabel),
    guestLabel: text(keys.guestLabel),
    guestsLabelPlural: text(keys.guestsLabelPlural),
    goodToKnowKicker: text(keys.goodToKnowKicker),
    locationLabel: text(keys.locationLabel),
    thankYouLabel: (name: string) => t(keys.thankYouLabel, { name }),
    callUsLabel: (phone: string) => t(keys.callUsLabel, { phone }),
    pagePhotosReason: text(keys.pagePhotosReason),
    pageEmptyReason: text(keys.pageEmptyReason),
  }
}

// Restaurants, professional services and lodging get their schema.org subtype plus
// LocalBusiness; an agency may have no public address, so it is an Organization;
// other verticals fall back to the generic LocalBusiness type.
export function getBusinessSchemaTypes(vertical: string | null | undefined): string[] {
  const v = normalizeVertical(vertical)
  if (v === "restaurant") return ["Restaurant", "LocalBusiness"]
  if (v === "service") return ["LegalService", "LocalBusiness"]
  if (v === "lodging") return ["LodgingBusiness", "LocalBusiness"]
  if (v === "agency") return ["Organization"]
  return ["LocalBusiness"]
}

/**
 * A location as the local business search engines read, or null where it cannot
 * be one: a LocalBusiness states its address, so a location with no street
 * address to publish is not typed as a business. A home's address arrives
 * already withheld; a law practice publishes its own only when it chooses to.
 */
export function localBusinessSchema(
  vertical: string | null | undefined,
  location: { address?: unknown; phone?: unknown },
  addressVisibility: string | null | undefined,
) {
  const types = getBusinessSchemaTypes(vertical)
  if (!types.includes("LocalBusiness")) return null
  if (normalizeVertical(vertical) === "service" && addressVisibility !== "visible") return null
  const address = schemaPostalAddress((location.address ?? null) as PostalAddress | null)
  if (!address?.streetAddress) return null
  return { "@type": types, address, ...(typeof location.phone === "string" && location.phone ? { telephone: location.phone } : {}) }
}

/** What a review with no name is signed as, on the dashboard and the public site alike: a guest where people stay, eat or book, and anonymous for an agency or a law practice, which have no guests. */
export function unnamedReviewerKey(vertical: string | null | undefined): "site.reviews.anonymous" | "site.qa.guest" {
  const normalized = normalizeVertical(vertical)
  return normalized === "agency" || normalized === "service" ? "site.reviews.anonymous" : "site.qa.guest"
}

/** Google Review Snippets reject Organization as a parent node; LocalBusiness subtypes are valid. */
export function supportsReviewSnippetParent(vertical: string | null | undefined): boolean {
  return normalizeVertical(vertical) !== "agency"
}
