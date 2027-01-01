import { splitLocalePrefix } from '~/utils/tenant-locale-path'
import type { H3Event } from 'nitro'
import { parseSiteNavigation } from '~/utils/site-navigation'
import { parseOpeningHours, parseSpecialHours } from '~/shared/reservation-hours'
import { combineReadRows, executeBatch, queryAll, statementsOverSet, type BatchQuery, type DbClient } from '~/server/db'
import { publicReviewListQuery } from '~/server/utils/organization-reviews'
import { publicReviewAggregateQuery } from '~/server/utils/public-review-aggregate'
import type { PublicBase } from '~/server/utils/public-base'
import { projectPublicLocation } from '~/shared/location-sharing'
import { publicLocationPrivacySql } from '~/server/utils/public-location-privacy'
import { projectExactLocalizedCollection, type ExactPublicLocalization } from '~/server/utils/public-localization'
import { PUBLIC_LOCATION_SECTIONS, PUBLIC_SITE_SECTIONS, type PublicLocationSection, type PublicShellPayload, type PublicSiteSection } from '~/utils/public-resource-contracts'
import { listOrganizationProducts, prepareCollectionList, preparePublicProductSelection, preparePublicExperiences, PUBLIC_PRODUCT_SQL } from '~/server/utils/product-management'
import type { Product } from '~/server/types/products'
import { oncePerRequest } from '~/server/utils/request-scope'
import { productSurfaceOf, resolveProductPresentation } from '~/utils/product-presentation'
import { publicLocationSql } from '~/server/utils/public-locations'
import { cloudflareEnv } from '~/server/utils/api-response'
import type { CloudflareEnv } from '~/server/utils/auth'
import { isCurrencyCode } from '~/shared/currencies'
import { parsePostalAddress } from '~/utils/postal-address'
import { publicLocationSocialMediaFromPlacements, type PublicMediaPlacement } from '~/server/utils/public-social-image'
import { publicSocialMediaFromPlacements } from '~/utils/social-metadata'
import type { PublicConsultationSettings, PublicCompliance, PublicPageLink } from '~/types/public-site'
import { publishedTenantPagePathsQuery } from '~/server/utils/content/pages'
import type { PublicAuthoredPageRecord } from '~/server/utils/public-tenant-pages'

type BatchResult = { results?: unknown[] }

const requireLocationString = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Public location ${field} is unavailable`)
  }
  return value
}

/**
 * A location takes reservations when it offers a published, on-sale table
 * product with booking settings: the table product is the capability.
 */
export function locationTakesTablesSql(location: string): string {
  return `EXISTS (SELECT 1 FROM product_locations pl
    JOIN products p ON p.id = pl.product_id AND p.organization_id = pl.organization_id AND p.kind = 'table' AND p.active = 1
    JOIN product_booking_configs c ON c.product_id = p.id AND c.organization_id = p.organization_id
    JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id AND pub.published = 1
    WHERE pl.organization_id = ${location}.organization_id AND pl.location_id = ${location}.id AND pl.active = 1 AND pl.published = 1)`
}

export interface PublicShellQueryIndexes {
  locations: number
  config: number
  content: number
  catalog: number
  media: number
  pageLinks?: number
  reviews?: number
  reviewsAggregate?: number
  careerJobs: number
}

/**
 * Which content sections have something on them. Each names the rows its
 * section's pages read by location. `site` is 1 when a row counts for the site-wide page.
 */
export const PUBLIC_CONTENT_SECTION_QUERIES = {
  reviews: `SELECT DISTINCT location_id, 1 AS site FROM reviews WHERE organization_id = ? AND status = 'approved'`,
  qa: `SELECT DISTINCT location_id, scope_path IS NULL AS site FROM content_documents
        WHERE organization_id = ? AND kind = 'qa' AND row_role = 'root' AND status = 'published'`,
  posts: `SELECT DISTINCT location_id, 1 AS site FROM content_documents
           WHERE organization_id = ? AND kind = 'social_post' AND row_role = 'root' AND status = 'published' AND visibility = 'listed'`,
  blog: `SELECT DISTINCT NULL AS location_id, 1 AS site FROM content_documents
          WHERE organization_id = ? AND kind = 'article' AND row_role = 'root' AND status = 'published' AND visibility = 'listed'
            AND (metadata_json ->> '$.collection') = 'blog'`,
  // From the business's own locations: media_placements is indexed by owner, not by business.
  photos: `SELECT DISTINCT mp.owner_id AS location_id, 1 AS site FROM business_locations bl
            JOIN media_placements mp ON mp.owner_type = 'business_location' AND mp.owner_id = bl.id AND mp.slot = 'gallery'
              AND mp.organization_id = bl.organization_id AND mp.status = 'active'
            JOIN media_assets ma ON ma.id = mp.asset_id AND ma.kind = 'image' AND ma.status = 'active'
            WHERE bl.organization_id = ?`,
} as const

export type PublicContentSection = keyof typeof PUBLIC_CONTENT_SECTION_QUERIES
export const PUBLIC_CONTENT_SECTIONS = Object.keys(PUBLIC_CONTENT_SECTION_QUERIES) as PublicContentSection[]
export type PublicContentSectionRow = { location_id: string | null; site: number }
export type PublicContentSectionRows = Record<PublicContentSection, ReadonlyArray<PublicContentSectionRow>>

/** Each section's rows, read by `read`. */
export function publicContentSectionRows(read: (section: PublicContentSection) => ReadonlyArray<PublicContentSectionRow>): PublicContentSectionRows {
  return { reviews: read('reviews'), qa: read('qa'), posts: read('posts'), blog: read('blog'), photos: read('photos') }
}

/**
 * Which kinds of product the site publishes, and where: one row per kind and
 * location it is offered at (location_id NULL for none). Experiences are not
 * read here, because a published experience is on the page only while it can
 * be booked; the caller reads those through the catalog's readiness check.
 * Every other kind is publishable only when it can be sold, so publication is
 * the page's own test. Binds the organization id once.
 */
export const PUBLIC_CATALOG_SECTIONS_SQL = `SELECT DISTINCT p.kind, pl.location_id FROM products p
  JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
  LEFT JOIN product_locations pl ON pl.product_id = p.id AND pl.organization_id = p.organization_id AND pl.published = 1
 WHERE p.organization_id = ? AND p.kind <> 'experience' AND ${PUBLIC_PRODUCT_SQL}`

export type PublicCatalogRow = { kind: string; location_id: string | null }

/** The catalog rows of products already read: each kind once, and at each location it is offered at. */
export function productCatalogRows(products: readonly Product[]): PublicCatalogRow[] {
  return products.flatMap(product => [
    { kind: product.kind, location_id: null },
    ...product.locations.filter(entry => entry.published).map(entry => ({ kind: product.kind, location_id: entry.location_id })),
  ])
}

/** Experiences that the site-wide collection can list. Branch visibility is independent of booking readiness. */
export function publicSiteExperiences(vertical: string | null, products: readonly Product[], locations: readonly { id: string }[]): Product[] {
  if (!resolveProductPresentation(vertical)) return []
  const publicLocations = new Set(locations.map(location => location.id))
  return products.filter(product => product.kind === 'experience' && (
    product.order_url || product.booking?.held_online
    || product.locations.some(binding => binding.published && publicLocations.has(binding.location_id))
  ))
}

/**
 * The site's sections and each location's, from its published catalog and its
 * content rows. Navigation, sitemap and pages all read these flags.
 */
export function publicSections(vertical: string | null, catalog: readonly PublicCatalogRow[], contentRows: PublicContentSectionRows, hasReservations: boolean, hasCareerJobs = false) {
  const hasContent = (section: PublicContentSection, locationId: string | null) => contentRows[section].some(row =>
    locationId === null ? Number(row.site) === 1 : row.location_id === locationId)
  const offersSurface = (surface: string, locationId?: string) => catalog.some(row => productSurfaceOf(vertical, { kind: row.kind as Product['kind'] }) === surface
    && (locationId === undefined || row.location_id === locationId))
  return {
    site: Object.fromEntries(PUBLIC_SITE_SECTIONS.map(section => [section,
      section === 'reservations' ? hasReservations
        : section === 'careers' ? hasCareerJobs
        : section === 'menu' || section === 'products' || section === 'experiences' || section === 'stays' ? offersSurface(section)
          : hasContent(section as PublicContentSection, null),
    ])) as Record<PublicSiteSection, boolean>,
    location: (locationId: string) => Object.fromEntries(PUBLIC_LOCATION_SECTIONS.map(section => [section,
      section === 'menu' || section === 'products' || section === 'experiences' ? offersSurface(section, locationId) : hasContent(section as PublicContentSection, locationId),
    ])) as Record<PublicLocationSection, boolean>,
  }
}

export async function publicLocationOffersSection(env: CloudflareEnv, db: DbClient, organizationId: string, vertical: string | null,
  locationId: string, section: PublicLocationSection) {
  const content = publicContentSectionRows(() => [])
  let catalog: PublicCatalogRow[] = []
  if (section === 'menu' || section === 'products') {
    catalog = await queryAll(db, PUBLIC_CATALOG_SECTIONS_SQL, [organizationId])
  } else if (section === 'experiences') {
    catalog = productCatalogRows(await listOrganizationProducts(db, { organizationId, kind: 'experience', publishedOnly: true, env }))
  } else {
    content[section] = await queryAll(db, PUBLIC_CONTENT_SECTION_QUERIES[section], [organizationId])
  }
  return publicSections(vertical, catalog, content, false).location(locationId)[section]
}

function appendPublicShellQueries(
  queries: BatchQuery[],
  organizationId: string | { sql: string },
  previewMenu = false,
): PublicShellQueryIndexes {
  const push = (query: string, params: unknown[]) => {
    return queries.push({ query, params }) - 1
  }

  const org = typeof organizationId === 'string' ? '?' : organizationId.sql
  const params = (count = 1) => typeof organizationId === 'string' ? Array<string>(count).fill(organizationId) : []
  const catalog = PUBLIC_CATALOG_SECTIONS_SQL.replace('?', org)

  return {
    locations: push(`SELECT bl.id, bl.slug, bl.title, bl.address, bl.phone, bl.email,
                     bl.website_url, bl.maps_url, bl.latitude, bl.longitude, ${publicLocationPrivacySql('bl')},
                     bl.opening_hours, bl.special_hours, bl.timezone, bl.status,
                     bl.description, bl.short_description,
                     bl.last_synced_at, bl.seo_title, bl.seo_description,
                     bl.canonical_url,
                     ${locationTakesTablesSql('bl')} AS has_reservations
                FROM business_locations bl
               WHERE bl.organization_id = ${org} AND ${publicLocationSql('bl')}
               ORDER BY bl.title ASC`, params()),
    config: push(`SELECT setting.key, setting.value
                FROM organization s, json_each(s.settings_json, '$.config') setting
               WHERE s.id = ${org}
                 AND setting.key IN ('press_email', 'partnerships_email', 'catering_email', 'careers_email', 'navigation')
              `, params()),
    catalog: push(previewMenu ? `${catalog}
      UNION SELECT DISTINCT p.kind, pl.location_id FROM products p
      JOIN product_locations pl ON pl.product_id = p.id AND pl.organization_id = p.organization_id
      WHERE p.organization_id = ${org} AND p.kind = 'dish'` : catalog,
    params(previewMenu ? 2 : 1)),
    content: push(PUBLIC_CONTENT_SECTIONS.map(section =>
      `SELECT '${section}' AS section, location_id, site FROM (${PUBLIC_CONTENT_SECTION_QUERIES[section].replace('?', org)})`
    ).join(' UNION ALL '), params(PUBLIC_CONTENT_SECTIONS.length)),
    careerJobs: push(`SELECT 1 AS has_jobs FROM career_jobs WHERE organization_id = ${org} AND status = 'published' LIMIT 1`, params()),
    // The organization's own placements and its locations' heroes and cards,
    // in one read: the shell's logo and favicon, and each location's og:image.
    media: push(`SELECT mp.owner_type, mp.owner_id, mp.slot, ma.id AS asset_id,
                        ma.public_url, ma.thumbnail_url, ma.kind, ma.mime_type, ma.width, ma.height
                   FROM media_placements mp
                   JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
                  WHERE +mp.organization_id = ${org} AND mp.status = 'active'
                    AND ((mp.owner_type = 'organization' AND mp.owner_id = ${org})
                      OR (mp.owner_type = 'business_location' AND mp.slot IN ('hero', 'social_card')
                        AND mp.owner_id IN (SELECT id FROM business_locations WHERE organization_id = ${org})))
                  ORDER BY mp.owner_type, mp.owner_id, mp.slot, mp.sort_order, mp.id`, params(3)),
  }
}

export function readPublicShellRows(
  event: H3Event,
  db: DbClient,
  organization: PublicBase['organization'],
  locale: string,
  previewMenu: boolean,
  includeReviews = splitLocalePrefix(event.url.pathname).sourcePath.replace(/\/$/, '') === '/reviews',
  collectionKind = publicDocumentCollectionKind(splitLocalePrefix(event.url.pathname).sourcePath.replace(/\/$/, '')),
) {
  const organizationId = organization.id
  return oncePerRequest(event, `public-shell-rows:${organizationId}:${locale}:${previewMenu}:${includeReviews}:${collectionKind}`, async () => {
    const env = cloudflareEnv(event)
    const home = event.context.publicHomePage as PublicAuthoredPageRecord | undefined
    const homeCatalog = home?.page.organization_id === organizationId && home.page.locale === locale ? home.catalog : undefined
    const plan = preparePublicShellRows(organizationId, locale, { previewMenu, includeReviews, collectionKind, homeExperiences: Boolean(homeCatalog) })
    return plan.read(db, env, organization, await executeBatch(db, plan.queries, {
      operation: includeReviews ? 'Read public shell and reviews' : 'Read public shell',
    }), homeCatalog && (async () => (await homeCatalog({ db, env, localizations: null })).experiences))
  })
}

export function preparePublicShellRows(
  organizationId: string | { sql: string }, locale: string | { sql: string },
  { previewMenu, includeReviews, collectionKind, homeExperiences = false }: {
    previewMenu: boolean
    includeReviews: boolean
    collectionKind?: PublicDocumentCollectionKind
    homeExperiences?: boolean
  },
) {
  const queries: BatchQuery[] = []
  const indexes = appendPublicShellQueries(queries, organizationId, previewMenu)
  indexes.pageLinks = queries.push(publishedTenantPagePathsQuery(organizationId, locale)) - 1
  const facts = combineReadRows(queries.slice(0, 5))
  // Only routes identified after resolving the tenant carry a collection or reviews.
  if (includeReviews || collectionKind) {
    if (typeof organizationId !== 'string') throw new Error('A collection requires a resolved organization')
    if (includeReviews) {
      indexes.reviews = queries.push(publicReviewListQuery(organizationId)) - 1
      indexes.reviewsAggregate = queries.push(publicReviewAggregateQuery('organization_id = ?', [organizationId])) - 1
    }
  }
  const collection = collectionKind && typeof organizationId === 'string' ? preparePublicCollectionRows(organizationId, collectionKind, previewMenu) : null
  const experiences = homeExperiences ? null : preparePublicExperiences(organizationId)
  const shellReads = [facts.query, ...queries.slice(5)]
  const experienceStart = shellReads.length + (collection?.queries.length ?? 0)
  return {
    indexes,
    queries: [...shellReads, ...collection?.queries ?? [], ...experiences?.queries ?? []],
    async read(db: DbClient, env: CloudflareEnv, organization: PublicBase['organization'], results: D1Result[], readHomeExperiences?: () => Promise<Product[]>) {
      const products = readHomeExperiences ? await readHomeExperiences()
        : await experiences!.read(results.slice(experienceStart), db, env, organization.id, organization.default_currency)
      const shell = [...facts.read(results[0]!), ...results.slice(1, shellReads.length)]
      return {
        indexes,
        results: shell,
        collection: collection?.read(results.slice(shellReads.length, experienceStart)),
        experiences: publicSiteExperiences(organization.vertical, products, shell[indexes.locations]!.results as { id: string }[]),
      }
    },
  }
}

export function publicProductMediaQuery(organizationId: string, kind: string | undefined, cards: boolean, locationId?: string): BatchQuery {
  return {
    query: `SELECT ma.*, mp.owner_id AS product_id, mp.slot, mp.sort_order
      FROM media_placements mp
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
      WHERE mp.organization_id = ? AND mp.owner_type = 'product'
        AND ${cards ? "mp.slot = 'image'" : "mp.slot IN ('image', 'gallery')"} AND mp.status = 'active'
        ${kind ? 'AND EXISTS (SELECT 1 FROM products p WHERE p.id = mp.owner_id AND p.organization_id = mp.organization_id AND p.kind = ?)' : ''}
        ${locationId ? `AND EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = mp.organization_id AND pl.product_id = mp.owner_id AND pl.location_id = ?)` : ''}
      ORDER BY mp.owner_id, mp.slot, mp.sort_order, mp.id`,
    params: [organizationId, ...(kind ? [kind] : []), ...(locationId ? [locationId] : [])],
  }
}

type PublicDocumentCollectionKind = 'dish' | 'table'

export function publicDocumentCollectionKind(path: string): PublicDocumentCollectionKind | undefined {
  if (path === '/menu') return 'dish'
  if (path === '/reservations') return 'table'
}

export function preparePublicCollectionRows(organizationId: string, kind: PublicDocumentCollectionKind, previewMenu: boolean, locationId?: string) {
  const products = preparePublicProductSelection(organizationId, kind, kind !== 'dish' || !previewMenu, locationId)
  const parts = statementsOverSet(products.ids, products.queries)
  const sections = prepareCollectionList({ organizationId })
  return {
    queries: [publicProductMediaQuery(organizationId, kind, kind === 'dish', locationId), ...parts, ...sections.queries],
    read([media, ...rows]: D1Result[]) {
      return { media: media!.results, products: products.read(rows.slice(0, parts.length)),
        collections: sections.read(rows.slice(parts.length)).filter(row => !locationId || row.location_id === null || row.location_id === locationId) }
    },
  }
}

export function buildPublicShellPayload(
  organization: PublicBase['organization'],
  results: BatchResult[],
  indexes: PublicShellQueryIndexes,
  experiences: Product[],
  extra?: {
    consultation?: PublicConsultationSettings | null
    can_schedule?: boolean
    compliance?: PublicCompliance | null
    page_links?: PublicPageLink[]
    localizations?: readonly ExactPublicLocalization[]
  },
): PublicShellPayload {
  const rawLocations = (results[indexes.locations]?.results ?? []) as Record<string, unknown>[]
  const placements = (results[indexes.media]?.results ?? []) as Array<PublicMediaPlacement & { owner_type: string; owner_id: string }>
  const organizationMedia = placements.filter(item => item.owner_type === 'organization')
    .map(({ owner_type: _ownerType, owner_id: _ownerId, ...item }) => item)
  const organizationSocialMedia = publicSocialMediaFromPlacements('organization', organizationMedia, organizationMedia)
  // The catalog sections follow the published catalog the section pages list,
  // through the same call, so the navigation cannot offer an empty page.
  const content = Map.groupBy((results[indexes.content]?.results ?? []) as (PublicContentSectionRow & { section: PublicContentSection })[],
    row => row.section)
  const sections = publicSections(organization.vertical,
    [...(results[indexes.catalog]?.results ?? []) as PublicCatalogRow[], ...productCatalogRows(experiences)],
    publicContentSectionRows(section => content.get(section) ?? []),
    rawLocations.some(location => Number(location.has_reservations) === 1),
    Boolean(results[indexes.careerJobs]?.results?.length))
  const sourceLocations = rawLocations.map(location => {
    const locationMedia = publicLocationSocialMediaFromPlacements({ is_stay_location: location.is_stay_location },
      placements.filter(item => item.owner_type === 'business_location' && item.owner_id === location.id)
        .map(({ owner_type: _ownerType, owner_id: _ownerId, ...item }) => item),
      organizationMedia)
    const address = parsePostalAddress(location.address)
    return {
      id: requireLocationString(location.id, 'id'),
      slug: requireLocationString(location.slug, 'slug'),
      title: requireLocationString(location.title, 'title'),
      address,
      phone: location.phone,
      email: location.email ?? null,
      website_url: location.website_url,
      maps_url: location.maps_url as string | null,
      latitude: location.latitude as number | null,
      longitude: location.longitude as number | null,
      opening_hours: parseOpeningHours(location.opening_hours ? JSON.parse(String(location.opening_hours)) : null),
      special_hours: parseSpecialHours(location.special_hours ? JSON.parse(String(location.special_hours)) : null),
      timezone: requireLocationString(location.timezone, 'timezone'),
      status: location.status,
      media: locationMedia.media,
      social_image: locationMedia.social_image,
      short_description: location.short_description ?? null,
      description: location.description ?? null,
      seo_title: location.seo_title ?? null,
      seo_description: location.seo_description ?? null,
      canonical_url: location.canonical_url ?? null,
      sections: sections.location(String(location.id)),
    }
  })
  const localizedLocations = extra?.localizations
    ? projectExactLocalizedCollection('business_location', sourceLocations, extra.localizations)
    : sourceLocations
  const sourceById = new Map(rawLocations.map(location => [location.id, location]))
  const locations = localizedLocations.map(location => {
    const source = sourceById.get(location.id)
    if (!source) throw new Error('Public location privacy source is unavailable')
    return projectPublicLocation(location, { stay_map_sharing: source.stay_map_sharing, is_stay_location: source.is_stay_location })
  })
  const configRows = (results[indexes.config]?.results ?? []) as Array<{ key: string, value: string }>
  const config: Record<string, string> = Object.fromEntries(
    configRows.filter(({ key }) => !key.startsWith('__') && key !== 'navigation').map(({ key, value }) => [key, value]),
  )
  const storedNavigation = configRows.find(({ key }) => key === 'navigation')?.value
  const navigation = storedNavigation ? parseSiteNavigation(JSON.parse(storedNavigation)) : null
  if (!isCurrencyCode(organization.default_currency)) throw new Error(`Unsupported organization currency: ${organization.default_currency}`)
  config.default_currency = organization.default_currency
  const isLodging = organization.vertical === 'lodging'
  if (organization.contact_email && !isLodging) config.contact_email = organization.contact_email
  if (organization.contact_phone && !isLodging) config.contact_phone = organization.contact_phone
  if (organization.name) config.name = organization.name
  if (organization.brand_description) config.brand_description = organization.brand_description
  if (organization.seo_title) config.seo_title = organization.seo_title
  if (organization.seo_description) config.seo_description = organization.seo_description
  if (organization.search_console_verification) config.search_console_verification = organization.search_console_verification

  return {
    organization: {
      name: organization.name,
      brand_description: organization.brand_description,
      vertical: organization.vertical,
      media: organizationSocialMedia.media,
      social_image: organizationSocialMedia.social_image,
      config: { phone: isLodging ? null : organization.contact_phone },
    },
    locations,
    config,
    sections: sections.site,
    consultation: extra?.consultation ?? null,
    can_schedule: extra?.can_schedule ?? false,
    compliance: extra?.compliance ?? null,
    page_links: extra?.page_links ?? [],
    navigation,
    search_console_verification: (organization.search_console_verification as string | null) ?? null,
  }
}
