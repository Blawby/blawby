import { queryAll, queryFirst, type AppDb } from '~/server/db'
import { resolvePublishedTenantPageIdentity as resolveCanonicalTenantPageIdentity } from '~/server/utils/content/pages'
import { resolveTenantLocalePath } from '~/utils/tenant-locale-path'
import { parseSiteProductPath } from '~/utils/product-presentation'
import type { CloudflareEnv } from '~/server/utils/auth'
import { findPublishedProductAtRoute, getOrganizationVertical, parseProductRouteSegments, resolveLocalizedPublicRoute } from '~/server/utils/resource-localization'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { PUBLIC_SITES, resolvePublicSite } from '~/utils/site-routing'
import type { PublicSiteDefinition } from '~/utils/site-routing'
import { siteRendersPageDocumentAt } from '~/shared/tenant-page-paths'
import { listPublicLocaleRepresentations } from '~/server/utils/public-locale-representations'
import { isLocalizedPublicAliasPath } from '~/shared/public-locale-routes'

async function resolveLocationIdFromPath(db: AppDb, organizationId: string, pagePath: string): Promise<string | null> {
  const slug = pagePath.match(/^\/locations\/([^/]+)/)?.[1]
  if (!slug) return null
  const { publicLocationSql } = await import('~/server/utils/public-locations')
  return (await queryFirst<{ id: string }>(db, `SELECT l.id FROM business_locations l WHERE l.organization_id = ? AND l.slug = ? AND ${publicLocationSql('l')} LIMIT 1`, [organizationId, slug]))?.id ?? null
}

/** The facts a valid public route identifies. Each describes a different thing: the path the visitor requested, the locale-bare path its document is stored under, the language, and the entities behind it. */
interface PublicPageIdentity {
  /** The path exactly as requested (a localized visit keeps its prefix). */
  publicPath: string
  /** The locale-bare path documents and routes are stored under. */
  sourcePath: string
  locale: string
  locationId: string | null
  pageId: string | null
  pageType: string | null
  recipe: string | null
  documentId: string | null
  productId: string | null
}

async function publishedTranslatedLocales(db: AppDb, organizationId: string): Promise<string[]> {
  const rows = await queryAll<{ locale: string }>(db, `SELECT locale FROM organization_locales
    WHERE organization_id = ? AND is_source = 0 AND status = 'published' ORDER BY locale`, [organizationId])
  return rows.map(row => row.locale)
}

/**
 * Whether this is a valid public route of the organization, and what it identifies. A localized
 * visit is validated by the same authoritative resolver the public site serves it with (published
 * locale and published representation); a source-language visit by its published
 * document, its published product route, or a code-owned route of the theme. Anything else — an
 * unpublished representation, an unsupported locale, an entity of another tenant — is not a public
 * page and yields null. The path is never rewritten to make a lookup succeed.
 */
export async function resolvePublicPageIdentity(env: CloudflareEnv, db: AppDb, input: {
  organizationId: string; pagePath: string; requestedLocale: string | null; themeId: string | null | undefined; vertical: string | null | undefined
}): Promise<PublicPageIdentity | null> {
  const { organizationId, pagePath } = input
  const routing = resolveTenantLocalePath(pagePath, await publishedTranslatedLocales(db, organizationId))
  const base = { publicPath: pagePath, sourcePath: routing.sourcePath, locationId: await resolveLocationIdFromPath(db, organizationId, routing.sourcePath) }

  if (routing.localeSegment) {
    if (input.requestedLocale && input.requestedLocale !== routing.localeSegment) return null
    const site = resolvePublicSite({ themeId: input.themeId})
    const derivesLocaleRoute = isLocalizedPublicAliasPath(routing.sourcePath)
      && (site.sitemap.exactPaths.includes(routing.sourcePath)
      || site.nonIndexableExactPaths.includes(routing.sourcePath))
      && (!siteRendersPageDocumentAt(site, routing.sourcePath)
        || site.pageDocuments.optionalLocalizedPaths.includes(routing.sourcePath))
    if (derivesLocaleRoute) {
      const representations = await listPublicLocaleRepresentations(env, db, {
        organizationId, sourcePath: routing.sourcePath, publishedLocaleRoute: true,
      })
      if (!representations.some(item => item.locale === routing.localeSegment && item.route_path === pagePath)) return null
      const page = await resolveCanonicalTenantPageIdentity(db, organizationId, routing.sourcePath, routing.localeSegment)
      return { ...base, locale: routing.localeSegment, pageId: page?.page_id ?? null,
        documentId: page?.id ?? null, pageType: page?.page_type ?? null, recipe: page?.recipe ?? null, productId: page?.product_id ?? null }
    }
    let route: Awaited<ReturnType<typeof resolveLocalizedPublicRoute>>
    try {
      route = await resolveLocalizedPublicRoute(env, db, organizationId, pagePath)
    } catch (error) {
      // The route resolver answers 404 for "this is not a published localized route"; that is the
      // visit being invalid, not a failure. Every other failure is real and propagates.
      if (error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404) return null
      throw error
    }
    const representation = route.representation
    if (representation.kind === 'document') {
      const root = await queryFirst<{ page_type: string | null; recipe: string | null; product_id: string | null }>(db, `SELECT product_id, json_extract(metadata_json, '$.page_type') AS page_type, json_extract(metadata_json, '$.recipe') AS recipe
        FROM content_documents WHERE id = ? AND organization_id = ? LIMIT 1`, [representation.resource_id, organizationId])
      if (!root) throw new Error('Published page root is unavailable')
      return { ...base, locale: route.locale, pageId: representation.resource_id, documentId: representation.document_id, pageType: root.page_type, recipe: root.recipe, productId: root.product_id }
    }
    const source = route.locale_representations.find(item => item.source === 'source')
    if (!source) throw new Error('Published localized resource source route is unavailable')
    return { ...base, sourcePath: source.route_path,
      locationId: representation.resource_type === 'business_location' ? representation.resource_id : base.locationId,
      locale: route.locale, pageId: null, pageType: null, recipe: null, documentId: null, productId: representation.resource_type === 'product' ? representation.resource_id : null }
  }

  const sourceLocale = await getSourceLocale(db, organizationId)
  if (input.requestedLocale && input.requestedLocale !== sourceLocale) return null
  const page = await resolveCanonicalTenantPageIdentity(db, organizationId, routing.sourcePath, sourceLocale)
  if (page) return { ...base, locale: sourceLocale, pageId: page.page_id, pageType: page.page_type, recipe: page.recipe, documentId: null, productId: page.product_id }

  const siteProduct = parseSiteProductPath(routing.sourcePath)
  if (siteProduct) {
    const { loadPublicSiteProductDetail } = await import('~/server/utils/public-products')
    const detail = await loadPublicSiteProductDetail(env, db, organizationId, siteProduct.surface, false, siteProduct.slug, sourceLocale)
    if (!detail) return null
    return { ...base, locale: sourceLocale, locationId: detail.location?.id ?? null, pageId: null, pageType: 'product', recipe: null, documentId: null, productId: detail.product.id }
  }

  const productRoute = parseProductRouteSegments(routing.sourcePath, input.vertical ?? await getOrganizationVertical(db, organizationId))
  const product = productRoute ? await findPublishedProductAtRoute(db, organizationId, productRoute) : null
  if (product) return { ...base, locale: sourceLocale, locationId: product.location_id, pageId: null, pageType: 'product', recipe: null, documentId: null, productId: product.id }

  // Office overviews, like venue overviews, are public location resources even
  // when the practice site has no location document or sitemap prefix.
  if (/^\/locations\/[^/]+$/.test(routing.sourcePath)) {
    return base.locationId ? { ...base, locale: sourceLocale, pageId: null, pageType: null, recipe: null, documentId: null, productId: null } : null
  }

  if (!isKnownTenantPublicPath(routing.sourcePath, { themeId: input.themeId })) return null
  return { ...base, locale: sourceLocale, pageId: null, pageType: null, recipe: null, documentId: null, productId: null }
}

function isKnownTenantPublicPath(
  pathname: string,
  siteInput?: Parameters<typeof resolvePublicSite>[0],
): boolean {
  const sites: readonly PublicSiteDefinition[] = siteInput
    ? [resolvePublicSite(siteInput)]
    : PUBLIC_SITES
  return sites.some(site =>
    site.sitemap.exactPaths.includes(pathname)
    || site.nonIndexableExactPaths.includes(pathname)
    || site.sitemap.dynamicPrefixes.some(prefix => pathname.startsWith(prefix)),
  )
}
