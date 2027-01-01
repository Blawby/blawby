import { firstMenuProgress, firstMenuProgressSql } from '~/server/utils/first-menu-progress'
import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { assertRoleAllows, roleAllows, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { BOOKING_RECORDS_SQL, bookedRecordWindow } from '~/server/domain/requests'
import { firstExperienceSetupPath, firstHomeSetupPath, firstMenuSectionSetupPath, firstPracticeAreaPath, guestConversationPath, locationEditorPath, productEditorPath } from '~/server/utils/dashboard-links'
import { addLocalDays, formatCalendarRange, formatTimestamp, localDateAt } from '~/utils/timezone'
import { productDetailFields, type ProductKind } from '~/shared/product-details'
import { platformLocale, platformText } from '~/shared/platform-locales'
import { offerPath, paymentsOffer } from '~/shared/offers'
import { connectStatus, parseRequirements, type StripeCapabilityStatus, type StripeConnectStatus } from '~/server/utils/stripe-connect'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { stayGuestFirstName } from '~/shared/bookings'
import { UPCOMING_RESERVATION_DAYS, todayIcon, type TodayDestination, type TodayIcon } from '~/shared/dashboard-today'

/*
  What Today suggests, read from what the business has already stored: setup it
  has not finished (payments, a first offering, a price), the welcome each booked guest who has
  not heard from the business since booking is due, and the catalog changes
  nothing has announced. No suggestion is stored: each one goes away when the
  write that finishes it lands.
*/

/** How long a catalog change stays worth announcing. */
const ANNOUNCEMENT_DAYS = 14
/** The changes to an offering that are news to its customers: what it is called, what it says, what it costs, and its going on sale. */
export const ANNOUNCED_PRODUCT_FIELDS = ['name', 'description', 'variants', 'publication']

export interface AnnouncedProduct { organization_id: string; slug: string; id: string; name: string; kind: ProductKind; description: string | null; added: number }

/**
 * The offerings a member added or changed that nothing has announced: read from
 * the recorded product events since the business's last post or its last
 * "Not now", so writing a post or dismissing it clears it. Only what is on the
 * website of a live business is offered. `organization` is a bound id or a SQL
 * term the batch reads; a term that is NULL reads nothing.
 */
export function announcementQuery(organization: { sql: string; params?: unknown[] }, now: Date): BatchQuery {
  const since = new Date(now.getTime() - ANNOUNCEMENT_DAYS * 86_400_000).toISOString()
  return {
    query: `WITH since AS (SELECT o.id, o.slug, max(?,
        COALESCE((SELECT max(d.created_at) FROM content_documents d WHERE d.organization_id = o.id AND d.kind = 'social_post' AND d.row_role = 'root'), ''),
        COALESCE((SELECT max(a.created_at) FROM activity_entries a WHERE a.organization_id = o.id AND a.created_at > ? AND a.event_name = 'announcement.dismissed'), '')) AS at
        FROM organization o WHERE o.id = ${organization.sql} AND o.status = 'active'),
      events AS MATERIALIZED (SELECT s.id AS organization_id, s.slug, e.event_name, e.payload_json, json_extract(e.payload_json, '$.entityType') AS entity
        FROM since s JOIN activity_entries e ON e.organization_id = s.id AND e.created_at > s.at
        WHERE e.actor_kind = 'member' AND e.event_name IN ('product.created', 'product.updated')),
      changes AS (
        SELECT organization_id, slug, json_extract(payload_json, '$.entityId') AS product_id, event_name = 'product.created' AS added FROM events
        WHERE entity = 'product' AND (event_name = 'product.created' OR EXISTS (SELECT 1 FROM json_each(events.payload_json, '$.metadata.changed_fields') f
          WHERE f.value IN (SELECT value FROM json_each(?))))
        UNION ALL SELECT organization_id, slug, item.value, 1 FROM events, json_each(events.payload_json, '$.metadata.added_ids') item WHERE entity = 'menu'
        UNION ALL SELECT organization_id, slug, item.value, 0 FROM events, json_each(events.payload_json, '$.metadata.changed_ids') item WHERE entity = 'menu')
      SELECT c.organization_id, c.slug, p.id, p.name, p.kind, p.description, max(c.added) AS added
      FROM changes c CROSS JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id AND p.active = 1
      WHERE p.kind <> 'table' AND EXISTS (SELECT 1 FROM product_publications pp WHERE pp.organization_id = p.organization_id AND pp.product_id = p.id AND pp.published = 1)
      GROUP BY p.id ORDER BY added DESC, p.name, p.id LIMIT 10`,
    params: [since, since, ...organization.params ?? [], JSON.stringify(ANNOUNCED_PRODUCT_FIELDS)],
  }
}

const ANNOUNCEMENT_TITLES: Partial<Record<ProductKind, string>> = { dish: 'cms_metadata.announce.menu', service: 'cms_metadata.announce.practice_areas', experience: 'cms_metadata.announce.experiences', stay: 'cms_metadata.announce.places_to_stay' }

/** `announcementQuery`'s rows as the one suggestion to write a post about them, or null when there is nothing to announce. */
export function announcementView(rows: unknown[], locale: string = 'en'): OpportunityView | null {
  const products = rows as AnnouncedProduct[]
  const [first] = products
  if (!first) return null
  const kind = products.every(product => product.kind === first.kind) ? first.kind : null
  const title = products.length === 1 ? platformText(locale, 'cms_metadata.announce.name', { name: first.name })
    : platformText(locale, (kind && ANNOUNCEMENT_TITLES[kind]) || 'cms_metadata.announce.catalog')
  return {
    id: `catalog.announce:${first.organization_id}`, status_line: platformText(locale, 'cms_metadata.today.marketing'), title,
    // One item is already named in the title.
    detail: products.length === 1 ? platformText(locale, 'cms_metadata.today.marketing') : new Intl.ListFormat(locale).format(products.map(product => product.name)),
    icon: todayIcon(first.kind),
    // The post editor reads the same changes to write the draft it opens with.
    path: `/dashboard/${encodeURIComponent(first.slug)}/website/posts/new?announce=1`,
    destination: { native: 'website-content', title, query: { kind: 'post' } },
    product_id: products.length === 1 ? first.id : null, location_id: null, conversation_id: null, message: null,
  }
}

/** A suggestion as the insight face of the `.tc` card draws it. */
export interface OpportunityView {
  id: string
  /** What part of the business: "Payments", "Catalog". */
  status_line: string
  title: string
  detail: string
  icon: TodayIcon
  /** Where the owner does it in the dashboard. */
  path: string
  destination: TodayDestination | null
  product_id: string | null
  location_id: string | null
  /** The guest conversation a welcome is sent in; null for every setup item. */
  progress?: { completed: number; total: number; label: string }
  conversation_id: string | null
  /** The welcome it pre-writes from the business's own records, for the owner to review and send. */
  message: string | null
}

/** The offering a business of each vertical starts its catalog with, and where it adds the first one. */
const FIRST_OFFERING = {
  lodging: { kind: 'stay', native: 'create-stay', title: 'cms_metadata.today.add_your_first_home', detail: 'cms_metadata.today.start_your_listing', path: firstHomeSetupPath },
  experience: { kind: 'experience', native: 'guided-offering', title: 'cms_metadata.today.add_your_first_experience', detail: 'cms_metadata.today.give_guests_something_to_book', path: firstExperienceSetupPath },
  restaurant: { kind: 'dish', native: 'guided-offering', title: 'cms_metadata.today.add_your_first_dish', detail: 'cms_metadata.today.start_your_menu', path: (slug: string) => `${productEditorPath(slug, 'first-menu')}` },
  service: { kind: 'service', native: 'guided-offering', title: 'cms_metadata.today.add_your_first_practice_area', detail: 'cms_metadata.today.start_with_the_name_clients_will_see', path: firstPracticeAreaPath },
} as const
const FIRST_KINDS = JSON.stringify(Object.fromEntries(Object.entries(FIRST_OFFERING).map(([vertical, offering]) => [vertical, offering.kind])))

/** The publication fact the first-run notification offer needs for a quiet workspace. */
export function publishedFirstOfferingQuery(organization: { sql: string; params?: unknown[] }): BatchQuery {
  return {
    query: `SELECT EXISTS (
      SELECT 1 FROM products p JOIN product_publications pp ON pp.organization_id = p.organization_id AND pp.product_id = p.id
      WHERE p.organization_id = o.id AND p.active = 1 AND pp.published = 1 AND p.kind = json_extract(?, '$.' || o.vertical)
    ) AS published FROM organization o WHERE o.id = ${organization.sql}`,
    params: [FIRST_KINDS, ...organization.params ?? []],
  }
}

interface OrganizationFacts { slug: string; vertical: string; stripe_status: StripeConnectStatus | null; card_payments_status: StripeCapabilityStatus | null; requirements_json: string | null; stripe_refreshed_at: string | null; has_offering: number; has_post: number; first_menu_progress: string | null }

/**
 * Today's suggestions for the business: its unfinished setup (payments, a
 * first offering, a price for each experience without one), then each booked
 * guest's welcome. One D1 batch.
 */
export async function listOpportunities(db: DbClient, principal: MemberAccessPrincipal, input: { now?: Date; locationId?: string; locale?: string } = {}): Promise<{ opportunities: OpportunityView[] }> {
  // Suggestions are the owner's decisions about the business; a member is given the tasks they lead to.
  await assertRoleAllows({ ...principal, permissions: { task: ['assign'] } })
  const now = input.now ?? new Date(), organization = { sql: '?', params: [principal.organizationId] }
  const [facts, unpriced, improvements, plan, welcomeRows, announced] = await executeBatch(db, [...setupQueries(organization, { now, locationId: input.locationId }),
    bookingWelcomesQuery(organization, { now, locationId: input.locationId }), announcementQuery(organization, now)])
  const setup = setupViews(facts!.results, unpriced!.results, improvements!.results, plan!, { now, locationId: input.locationId, locale: input.locale,
    billing: await roleAllows({ ...principal, permissions: { billing: ['read'] } }) })
  if (!setup) throw new HTTPError({ statusCode: 404, message: 'Organization not found' })
  // A catalog change belongs to the business, so a location's suggestions do not repeat it.
  const announcement = input.locationId ? null : announcementView(announced!.results, input.locale)
  return { opportunities: [...announcement ? [announcement] : [], ...setup.opportunities, ...bookingWelcomeViews(welcomeRows!.results, { now, slug: setup.slug, vertical: setup.vertical, locale: input.locale })] }
}

/**
 * The setup the business has not finished, including the plan that governs its
 * payments offer. `organization` is a bound id or a SQL
 * term the batch reads; a term that is NULL reads nothing.
 */
export function setupQueries(organization: { sql: string; params?: unknown[] }, input: { now: Date; locationId?: string }): BatchQuery[] {
  const at = input.now.toISOString(), locationId = input.locationId
  const menu = firstMenuProgressSql('o.id', locationId)
  const productAt = locationId ? 'AND EXISTS (SELECT 1 FROM product_locations l WHERE l.organization_id = p.organization_id AND l.product_id = p.id AND l.location_id = ?)' : ''
  const scoped = [...organization.params ?? [], ...(locationId ? [locationId] : [])]
  const plan = prepareOrganizationPlan(organization, input.now).query
  return [
    { query: `SELECT o.id, o.slug, o.vertical, s.status AS stripe_status, s.card_payments_status, s.requirements_json, s.stripe_refreshed_at,
        EXISTS (SELECT 1 FROM products p WHERE p.organization_id = o.id AND p.active = 1 AND p.kind = json_extract(?, '$.' || o.vertical)) AS has_offering,
        EXISTS (SELECT 1 FROM content_documents d WHERE d.organization_id = o.id AND d.kind = 'social_post' AND d.row_role = 'root') AS has_post,
        ${menu.sql} AS first_menu_progress
      FROM organization o LEFT JOIN stripe_connected_accounts s ON s.organization_id = o.id WHERE o.id = ${organization.sql}`, params: [FIRST_KINDS, ...menu.params, ...organization.params ?? []] },
    // An experience without a current one-time price cannot be booked here; one booked on another site (order_url) needs none.
    { query: `SELECT p.id, p.name FROM products p JOIN organization o ON o.id = p.organization_id AND o.vertical = 'experience'
      WHERE p.organization_id = ${organization.sql} AND p.active = 1 AND p.kind = 'experience' AND p.order_url IS NULL
        ${locationId ? 'AND EXISTS (SELECT 1 FROM product_locations l WHERE l.organization_id = p.organization_id AND l.product_id = p.id AND l.location_id = ?)' : ''}
        AND NOT EXISTS (SELECT 1 FROM product_variants v JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
          WHERE v.organization_id = p.organization_id AND v.product_id = p.id AND v.active = 1 AND pr.active = 1 AND pr.type = 'one_time'
            AND (pr.valid_from_at IS NULL OR pr.valid_from_at <= ?) AND (pr.valid_until_at IS NULL OR pr.valid_until_at > ?)
            ${locationId ? 'AND (pr.location_id IS NULL OR pr.location_id = ?)' : ''})
      ORDER BY p.created_at, p.id`, params: [...organization.params ?? [], ...(locationId ? [locationId] : []), at, at, ...(locationId ? [locationId] : [])] },
    // One suggestion per owner per unmet check, each named and measured by that check alone: a listing's own photos, an offering's description, and a
    // location's gallery where the location has a public page of its own (`hasPublicLocationPages`: not lodging, whose homes are its pages, nor agency). Nothing is stored: a suggestion goes away when the write that meets its check lands.
    { query: `SELECT * FROM (
        SELECT p.id, p.name, p.kind, NULL AS slug, 'product' AS owner_type, 'photo' AS missing FROM products p
        WHERE p.organization_id = ${organization.sql} AND p.active = 1 AND p.kind IN ('dish', 'experience', 'stay') ${productAt}
          AND NOT EXISTS (SELECT 1 FROM media_placements m WHERE m.organization_id = p.organization_id
            AND m.owner_type = 'product' AND m.owner_id = p.id AND m.slot IN ('image', 'gallery') AND m.status = 'active')
          -- A membership, whose active prices are all recurring, has no gallery; an offering also sold for a one-time price does.
          AND NOT (EXISTS (SELECT 1 FROM product_variants v CROSS JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
              WHERE v.organization_id = p.organization_id AND v.product_id = p.id AND v.active = 1 AND pr.active = 1 AND pr.type = 'recurring')
            AND NOT EXISTS (SELECT 1 FROM product_variants v CROSS JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
              WHERE v.organization_id = p.organization_id AND v.product_id = p.id AND v.active = 1 AND pr.active = 1 AND pr.type <> 'recurring'))
        UNION ALL SELECT p.id, p.name, p.kind, NULL, 'product', 'description' FROM products p
        WHERE p.organization_id = ${organization.sql} AND p.active = 1 AND p.kind IN ('dish', 'experience', 'stay', 'service') ${productAt}
          AND COALESCE(trim(p.description), '') = ''
        UNION ALL SELECT l.id, l.title, NULL, l.slug, 'business_location', 'photo' FROM business_locations l
        WHERE l.organization_id = ${organization.sql} AND l.status = 'active' ${locationId ? 'AND l.id = ?' : ''}
          AND NOT EXISTS (SELECT 1 FROM organization lo WHERE lo.id = l.organization_id AND lo.vertical IN ('agency', 'lodging'))
          AND NOT EXISTS (SELECT 1 FROM media_placements m WHERE m.organization_id = l.organization_id
            AND m.owner_type = 'business_location' AND m.owner_id = l.id AND m.slot IN ('image', 'gallery') AND m.status = 'active')
      ) ORDER BY owner_type, name, missing DESC, id`, params: [...scoped, ...scoped, ...organization.params ?? [], ...(locationId ? [locationId] : [])] },
    { ...plan, params: [...organization.params ?? [], ...plan.params] },
  ]
}

/** `setupQueries`' rows as suggestions, in order: payments, a first offering, a price for each experience without one, then content improvements. Null when the organization row was not read. */
export function setupViews(factRows: unknown[], unpricedRows: unknown[], improvementRows: unknown[], planRows: D1Result, input: { now: Date; locationId?: string; locale?: string; from?: string; billing?: boolean }): { slug: string; vertical: string; opportunities: OpportunityView[] } | null {
  const locale = input.locale ?? 'en'
  const organization = factRows[0] as (OrganizationFacts & { id: string }) | undefined
  if (!organization) return null
  const slug = organization.slug, organizationId = organization.id
  const items: OpportunityView[] = []
  const offer = (id: string, statusLine: string, title: string, detail: string, path: string, icon: TodayIcon, native: string, query: Record<string, string>, productId: string | null = null, progress?: OpportunityView['progress'], locationId = input.locationId ?? null) =>
    items.push({ ...(progress ? { progress } : {}), id, status_line: statusLine, title, detail, icon, path, destination: { native, title, query }, product_id: productId, location_id: locationId, conversation_id: null, message: null })

  // The offer the Menu makes, for as long as it makes it, opening the same introduction, which a reader without the plan's permission (`billing` false) cannot.
  const entitled = getPlanEntitlements(prepareOrganizationPlan(organizationId, input.now).read(planRows)).payments === true
  const stripe = !entitled || organization.stripe_status === null ? null : connectStatus({ status: organization.stripe_status, card_payments_status: organization.card_payments_status,
    stripe_refreshed_at: organization.stripe_refreshed_at, requirements: parseRequirements(organization.requirements_json!) }) ?? null
  const payments = input.billing === false ? null : paymentsOffer(normalizeVertical(organization.vertical) as OrganizationVertical, stripe, locale)
  if (payments) offer(`payments.connect:${organizationId}`, platformText(locale, 'cms.payments'), payments.name, stripe ? payments.line : platformText(locale, 'cms_metadata.today.set_up_payments'),
    offerPath(payments, `/dashboard/${encodeURIComponent(slug)}`, input.from ?? 'today'), 'i-lucide-credit-card', 'payments', {})
  const first = FIRST_OFFERING[organization.vertical as keyof typeof FIRST_OFFERING]
  const menu = firstMenuProgress(organization.first_menu_progress)
  if (menu) {
    offer(`product.create:${organizationId}`, platformText(locale, 'cms.catalog'), platformText(locale, 'cms_metadata.today.continue_your_menu'), platformText(locale, 'cms_metadata.today.finish_your_first_dish'),
      firstMenuSectionSetupPath(slug, menu.location_id), 'i-lucide-list-checks', 'guided-offering',
      { kind: 'dish', location_id: menu.location_id }, menu.product_id, undefined, menu.location_id)
  } else if (first && !organization.has_offering) {
    offer(`product.create:${organizationId}`, platformText(locale, 'cms.catalog'), platformText(locale, first.title), platformText(locale, first.detail), first.path(slug), 'i-lucide-list-checks', first.native, { kind: first.kind })
  }
  for (const product of unpricedRows as Array<{ id: string; name: string }>) {
    offer(`product.readiness:${product.id}`, platformText(locale, 'cms.catalog'), platformText(locale, 'cms_metadata.today.set_a_booking_price_for_name', { name: product.name }), platformText(locale, 'cms_metadata.today.this_experience_needs_a_price_before_guests_can_book_it_on_your_site'), `${productEditorPath(slug, product.id)}/price`, 'i-lucide-list-checks', 'offering', { product_id: product.id, field: 'price' }, product.id)
  }
  for (const row of improvementRows as Array<{ id: string; name: string; kind: ProductKind | null; slug: string | null; owner_type: string; missing: 'photo' | 'description' }>) {
    const location = row.owner_type === 'business_location', photo = row.missing === 'photo'
    // A listing's photos are its photo tour, the page its editor opens for them; a location's are its own gallery.
    const path = location ? `${locationEditorPath(slug, row.slug!)}/photos` : `${productEditorPath(slug, row.id)}/${row.missing}`
    offer(`${row.owner_type}.${row.missing}:${row.id}`, location ? platformText(locale, 'cms.location') : platformText(locale, 'cms.catalog'),
      platformText(locale, photo ? 'cms_metadata.today.add_photos_of_name' : 'cms_metadata.today.describe_name', { name: row.name }),
      platformText(locale, photo ? 'cms_metadata.today.help_people_see_what_to_expect' : 'cms_metadata.today.help_people_decide_whether_it_s_right_for_them'), path,
      'i-lucide-list-checks', location ? 'business-location-photos' : row.kind === 'stay' ? 'stay' : 'offering', location ? { location_id: row.id } : { product_id: row.id, field: row.missing }, location ? null : row.id,
      { completed: 0, total: 1, label: platformText(locale, photo ? 'cms_metadata.today.photos_added' : 'cms_metadata.today.description_added') })
  }
  if (!items.length && !organization.has_post) offer(`marketing.post:${organizationId}`, platformText(locale, 'cms_metadata.today.marketing'), platformText(locale, 'cms_metadata.today.create_a_post_for_your_business'), platformText(locale, 'cms_metadata.today.share_something_people_can_look_forward_to'), `/dashboard/${encodeURIComponent(slug)}/website/posts/new`, 'i-lucide-list-checks', 'website-content', { kind: 'post' })
  return { slug, vertical: organization.vertical, opportunities: items }
}

/** The welcomes due now among `bookingWelcomesQuery`'s rows, as suggestions: "Share info about your place", "Help Eva get ready". */
export function bookingWelcomeViews(rows: unknown[], input: { now: Date; slug: string; vertical: string | null; locale?: string }): OpportunityView[] {
  const locale = input.locale ?? 'en'
  return bookingWelcomes(rows as WelcomeRow[], input.now, locale).map(welcome => ({
    id: `booking.welcome:${welcome.requestId}`, status_line: platformText(locale, 'cms.messages'),
    title: welcome.kind === 'stay' ? platformText(locale, 'cms_metadata.today.share_info_about_your_place') : platformText(locale, 'cms_metadata.today.share_how_to_prepare'),
    detail: welcome.guestFirstName ? platformText(locale, 'cms_metadata.today.help_name_get_ready', { name: welcome.guestFirstName }) : welcome.productKind === 'service' ? platformText(locale, 'cms_metadata.today.help_your_client_get_ready') : platformText(locale, 'cms_metadata.today.help_your_guest_get_ready'),
    icon: todayIcon(welcome.productKind), path: guestConversationPath(input.slug, welcome.requestId), destination: null,
    product_id: welcome.productId, location_id: welcome.locationId, conversation_id: welcome.requestId, message: welcome.message,
  }))
}

/**
 * A booked visit whose client has heard nothing from the business since booking,
 * with the host's own preparation to send them: an experience's or
 * consultation's "Before you arrive" and "What to bring", or a home's
 * directions, wifi and house manual. A home's check-in instructions are not
 * here; every confirmed stay is already sent them the day before arrival. A
 * table has preparation only when its host wrote some.
 */
interface BookingWelcome {
  requestId: string
  /** A stay at a home, or any other booking. */
  kind: 'booking' | 'stay'
  /** What was booked: an experience, a consultation, a table or a stay's home. */
  productKind: ProductKind
  recordId: string
  status: string
  /** The booked instant, or a stay's check-in day. */
  startsAt: string
  timezone: string
  productId: string
  locationId: string | null
  guestFirstName: string | null
  /** The message the host reviews and sends, written only from the fields above. */
  message: string
}

interface WelcomeRow {
  unit: 'slot' | 'nights'; product_kind: ProductKind; record_id: string; request_id: string; status: string; starts_at: string; ends_at: string
  timezone: string; product_id: string; product_name: string; location_id: string | null; guest_name: string | null
  details_json: string | null; directions: string | null; wifi_network: string | null; wifi_password: string | null; house_manual: string | null
}

const fieldName = (kind: ProductKind, key: 'preparation' | 'what_to_bring', locale: string) => productDetailFields(kind, locale).find(field => field.key === key)!.name
const stayLabels = (locale: string) => {
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error('The welcome language is unsupported')
  return catalog.messages
}
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

function welcomeMessage(row: WelcomeRow, locale: string): string | null {
  const first = stayGuestFirstName(row.guest_name)
  const sections: string[] = []
  if (row.unit === 'slot') {
    const details = JSON.parse(row.details_json ?? '{}') as Record<string, unknown>
    if (filled(details.preparation)) sections.push(`${fieldName(row.product_kind, 'preparation', locale)}:\n${details.preparation.trim()}`)
    const items = Array.isArray(details.what_to_bring) ? details.what_to_bring.filter(filled) : []
    if (items.length) sections.push(`${fieldName(row.product_kind, 'what_to_bring', locale)}:\n${items.map(item => `- ${item.trim()}`).join('\n')}`)
  } else {
    const labels = stayLabels(locale)
    if (filled(row.directions)) sections.push(`${labels['stay.directions']}:\n${row.directions.trim()}`)
    const wifi = [filled(row.wifi_network) ? `${labels['stay.wifi_network']}: ${row.wifi_network.trim()}` : null, filled(row.wifi_password) ? `${labels['stay.wifi_password']}: ${row.wifi_password.trim()}` : null].filter(Boolean)
    if (wifi.length) sections.push(`${labels['stay.wifi_details']}:\n${wifi.join('\n')}`)
    if (filled(row.house_manual)) sections.push(`${labels['stay.house_manual']}:\n${row.house_manual.trim()}`)
  }
  if (!sections.length) return null
  const window = bookedRecordWindow({ id: row.record_id, ...row })
  const when = row.unit === 'nights'
    ? formatCalendarRange(window.start.date, window.end.date, locale)
    : formatTimestamp(row.starts_at, locale, row.timezone, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  const opening = row.unit === 'nights' ? platformText(locale, 'cms_metadata.today.looking_forward_to_hosting_you_at_name_from_dates', { name: row.product_name, dates: when }) : platformText(locale, 'cms_metadata.today.looking_forward_to_seeing_you_for_name_on_when', { name: row.product_name, when })
  return [first ? platformText(locale, 'cms_metadata.today.hi_name', { name: first }) : platformText(locale, 'cms_metadata.today.hi'), opening, ...sections].join('\n\n')
}

/**
 * The confirmed booked visits around now a welcome may apply to, or the one
 * conversation named: any record whose offering has host-authored preparation.
 * `bookingWelcomes` keeps the ones still upcoming.
 */
export function bookingWelcomesQuery(organization: { sql: string; params?: unknown[] }, input: { now: Date; requestId?: string; locationId?: string; latestStart?: string }): BatchQuery {
  const until = new Date(input.now.getTime() + UPCOMING_RESERVATION_DAYS * 86_400_000).toISOString()
  // A stay is kept through its home's last local day of the window, which can end up to a day after `until`.
  const stayUntil = new Date(input.now.getTime() + (UPCOMING_RESERVATION_DAYS + 2) * 86_400_000).toISOString()
  const only = (column: string, value: string | undefined) => value === undefined ? '' : `AND ${column} = ?`
  return {
    query: `
    SELECT br.unit, br.product_kind, br.id AS record_id, r.id AS request_id, br.status, br.starts_at, br.ends_at, br.timezone,
      br.product_id, br.product_name, br.location_id, json_extract(r.payload_json, '$.guest.name') AS guest_name,
      CASE WHEN br.unit = 'slot' THEN p.details_json END AS details_json,
      c.directions, c.wifi_network, c.wifi_password, c.house_manual
    FROM ${BOOKING_RECORDS_SQL} br
    JOIN conversations r ON r.booking_id = br.id AND r.kind = 'booking' AND r.organization_id = br.organization_id
    JOIN products p ON p.id = br.product_id AND p.organization_id = br.organization_id
    LEFT JOIN product_stay_configs c ON br.unit = 'nights' AND c.organization_id = br.organization_id AND c.product_id = br.product_id
    WHERE br.organization_id = ${organization.sql} AND br.status = 'confirmed' AND br.starts_at >= ? AND br.starts_at <= CASE WHEN br.unit = 'nights' THEN ? ELSE ? END
      ${input.latestStart === undefined ? '' : 'AND br.starts_at <= ?'}
      AND (json_extract(p.details_json, '$.preparation') IS NOT NULL OR json_array_length(p.details_json, '$.what_to_bring') > 0
        OR COALESCE(c.directions, c.wifi_network, c.wifi_password, c.house_manual) IS NOT NULL)
      AND r.blocked_at IS NULL
      -- The client has had no business message in this conversation since they booked.
      AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.conversation_id = r.id AND e.author_kind = 'member' AND e.occurred_at >= br.created_at)
      ${only('r.id', input.requestId)} ${only('br.location_id', input.locationId)}
    ORDER BY br.starts_at, br.id`,
    params: [...organization.params ?? [], new Date(input.now.getTime() - 2 * 86_400_000).toISOString(), stayUntil, until, ...[input.latestStart, input.requestId, input.locationId].filter((value): value is string => value !== undefined)],
  }
}

/** The welcomes due now among `bookingWelcomesQuery`'s rows. */
function bookingWelcomes(rows: WelcomeRow[], now: Date, locale: string = 'en'): BookingWelcome[] {
  const instant = now.toISOString()
  return rows.flatMap((row) => {
    // A stay is upcoming in its home's own calendar until its guests arrive; anything else until it starts.
    const arrival = bookedRecordWindow({ id: row.record_id, ...row }).start
    if (row.unit === 'nights') {
      const today = localDateAt(now, row.timezone)
      if (arrival.date < today || arrival.date > addLocalDays(today, UPCOMING_RESERVATION_DAYS)) return []
      if (arrival.instant !== null && arrival.instant <= instant) return []
    } else if (row.starts_at <= instant) return []
    const message = welcomeMessage(row, locale)
    if (message === null) return []
    return [{ requestId: row.request_id, kind: row.unit === 'nights' ? 'stay' as const : 'booking' as const, productKind: row.product_kind, recordId: row.record_id, status: row.status, startsAt: row.unit === 'nights' ? arrival.date : row.starts_at, timezone: row.timezone,
      productId: row.product_id, locationId: row.location_id, guestFirstName: stayGuestFirstName(row.guest_name), message }]
  })
}
