import type { BatchQuery } from '~/server/db'
import { careerJobsQuery, publishedCareerJobQuery } from '~/server/domain/career-jobs'
import { preparePublicInquiryForm } from '~/server/domain/form-questions'
import { documentOfRootSql } from '~/server/utils/content/documents'
import { configuredPageLocaleQuery, pageRepresentationQuery } from '~/server/utils/content/pages'
import { publicArticleCollectionQueries, publishedArticleQueries } from '~/server/utils/content/publishing'
import { organizationLanguageQuery } from '~/server/utils/localization'
import { preparePublicPost, preparePublicPostFeed } from '~/server/utils/post-management'
import { bookableConsultationQueries } from '~/server/utils/product-management'
import { publicConsultationSettingsQuery, publicComplianceQueries } from '~/server/utils/professional-services'
import { publicDocumentLocaleQuery, publicResourceLocaleQuery } from '~/server/utils/public-locale-representations'
import { publicLocalizationsQuery } from '~/server/utils/public-localization'
import { preparePublicProductCollection, productKindQuery, publicProductReviewQueries, publicVerticalQuery } from '~/server/utils/public-products'
import { publicProductHostsQuery } from '~/server/utils/public-provider'
import { platformRedirectQuery, publicTenantRedirectQuery, retiredProductQuery } from '~/server/utils/public-redirects'
import { publicRouteQueries } from '~/server/utils/public-route'
import { publicBookingSessionQueries } from '~/server/utils/public-session-booking'
import { preparePublicShellRows, publicDocumentCollectionKind } from '~/server/utils/public-shell-query'
import { preparePublicAuthoredPage } from '~/server/utils/public-tenant-pages'
import type { ProductSurface } from '~/server/types/products'
import type { FaqBlockSource } from '~/shared/faq-block'
import type { ProductKind } from '~/shared/product-details'
import type { ArticleCollection } from '~/utils/article-collections'
import { productSurfaceOf, resolveProductPresentation } from '~/utils/product-presentation'
import { getPublicPageRequest } from '~/utils/public-page-request'
import { hasPublicLocationPages, isLegalPracticeSite, PLATFORM_THEME_IDS } from '~/utils/site-routing'

type NamedProduct = { id: string; kind: ProductKind }

/** The published records a public page's path names, read with the tenant so that the page's one batch can ask for everything about them. */
export interface PublicDocumentTarget {
  page: { product: NamedProduct | null } | null
  product: NamedProduct | null
  location_id: string | null
  article: { id: string; articleId: string; faqSources: FaqBlockSource[] } | null
  post_id: string | null
}

/** Pages that read their content through `readPublicRoute`. */
const DATASET_PAGES = new Set(['locations', 'location', 'contact', 'reservations', 'qa', 'reviews', 'posts', 'photos', 'menu', 'products', 'experiences', 'stays'])
/** Pages the app draws inside the site's layout whether or not the site has written one there. */
const LAYOUT_PAGE = /^\/(?:contact|reservations|qa|reviews|posts|photos|menu|products|experiences|stays|locations|blog|docs|schedule|careers|cart|templates|help|bookings|pay|orders|memberships|booking-changes)(?:\/|$)/

function parsePublicDocumentPath(path: string) {
  const article = /^\/(blog|docs)\/([a-z0-9_-]+)$/.exec(path)
  const siteProduct = /^\/(experiences|stays|products)\/([^/]+)$/.exec(path)
  const locationProduct = /^\/locations\/([a-z0-9_-]+)\/(menu|products)\/([^/]+)$/.exec(path)
  return {
    article: article ? { collection: article[1] as ArticleCollection, slug: article[2]! } : null,
    collection: (/^\/(blog|docs)(?:\/category\/[^/]+)?$/.exec(path)?.[1] ?? null) as ArticleCollection | null,
    product: siteProduct ? { surface: siteProduct[1] as ProductSurface, slug: siteProduct[2]!, location: null }
      : locationProduct ? { surface: locationProduct[2] as ProductSurface, slug: locationProduct[3]!, location: locationProduct[1]! } : null,
    location: /^\/locations\/([a-z0-9_-]+)(?:\/(?:contact|products|experiences|menu|reviews|photos|qa|posts))?$/.exec(path)?.[1] ?? null,
    post: /^\/posts\/([^/]+)$/.exec(path)?.[1] ?? null,
    careerJob: /^\/careers\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path)?.[1] ?? null,
  }
}

/** `organization` is the tenant's SQL term; `pagePath` is null where no page document may answer the path. */
export function publicDocumentTargetQuery(organization: string, path: string, pagePath: string | null, requestedLocale: string | null): BatchQuery {
  const route = parsePublicDocumentPath(path)
  const locale = requestedLocale ? { sql: '?', params: [requestedLocale] } : { sql: `(SELECT locale FROM organization_locales WHERE organization_id = ${organization} AND is_source = 1)`, params: [] }
  const page = pagePath ? pageRepresentationQuery({ path: pagePath, locale, preview: false }, { sql: organization }) : null
  const published = (product: string) => `EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = ${organization} AND pub.product_id = ${product} AND pub.published = 1)`
  type Part = [name: keyof PublicDocumentTarget, sql: string, params: unknown[]]
  const parts: Part[] = [
    ...page ? [['page', `(SELECT json_object('product', json((SELECT json_object('id', p.id, 'kind', p.kind) FROM products p
      WHERE p.organization_id = ${organization} AND p.id = page.product_id AND ${published('p.id')}))) FROM (${page.query}) page)`, page.params ?? []] satisfies Part] : [],
    ...route.product ? [['product', `(SELECT json_object('id', id, 'kind', kind) FROM products WHERE organization_id = ${organization} AND slug = ? AND ${published('products.id')})`, [route.product.slug]] satisfies Part] : [],
    ...route.location ? [['location_id', `(SELECT json_quote(id) FROM business_locations WHERE organization_id = ${organization} AND slug = ? AND status = 'active')`, [route.location]] satisfies Part] : [],
    ...route.post ? [['post_id', `(SELECT json_quote(id) FROM content_documents WHERE organization_id = ${organization} AND kind = 'social_post' AND row_role = 'root'
      AND slug = ? AND status = 'published')`, [route.post]] satisfies Part] : [],
    ...route.article ? [['article', `(SELECT json_object('id', d.id, 'articleId', p.id, 'faqSources', json((SELECT json_group_array(DISTINCT json_extract(data_json, '$.source'))
        FROM content_blocks WHERE document_id = d.id AND type = 'faq' AND json_extract(data_json, '$.source') IN ('page_qa', 'organization_qa'))))
      FROM content_documents p JOIN content_documents d ON ${documentOfRootSql('d', 'p')} AND d.locale = ${locale.sql}
      WHERE p.organization_id = ${organization} AND p.kind = 'article' AND p.row_role = 'root' AND p.status = 'published'
        AND p.slug = ? AND (p.metadata_json ->> '$.collection') = ?)`, [...locale.params, route.article.slug, route.article.collection]] satisfies Part] : [],
  ]
  return { query: `SELECT ${parts.map(([name, sql]) => `${sql} AS ${name}`).join(', ') || 'NULL AS page'}`, params: parts.flatMap(([, , params]) => params) }
}

export function readPublicDocumentTarget(row: Partial<Record<keyof PublicDocumentTarget, string | null>>): PublicDocumentTarget {
  const read = (name: keyof PublicDocumentTarget) => row[name] ? JSON.parse(row[name]) as unknown : null
  return { page: read('page'), product: read('product'), location_id: read('location_id'), article: read('article'), post_id: read('post_id') } as PublicDocumentTarget
}

export interface PublicDocumentRequest {
  tenant: { id: string; vertical: string | null; theme_id: string | null; has_compliance: number }
  /** The URL's own path, and the path of the page it names in the site's source language. */
  pathname: string
  sourcePath: string
  pagePath: string | null
  locale: string
  sourceLocale: string
  target: PublicDocumentTarget
  now: Date
}

const translationQueries = (organizationId: string, locale: string, sourceLocale: string) =>
  locale === sourceLocale ? [] : [organizationLanguageQuery(organizationId, locale), publicLocalizationsQuery(organizationId, locale)]

/** One page document as `/api/public/pages` answers it: no layout, no redirect. */
export function publicPageDocumentQueries({ tenant, pagePath, locale, sourceLocale, target }: PublicDocumentRequest): BatchQuery[] {
  return target.page && pagePath ? [...preparePublicAuthoredPage(tenant.id, pagePath, locale).queries, ...translationQueries(tenant.id, locale, sourceLocale)] : []
}

/** The statements of a public page's readers: the redirect rules its URL is checked against, the site's shell and what the page draws. */
export function publicDocumentQueries(request: PublicDocumentRequest): BatchQuery[] {
  const { tenant, pathname, sourcePath, pagePath, locale, sourceLocale, target, now } = request
  const organizationId = tenant.id
  const platform = PLATFORM_THEME_IDS.some(id => id === tenant.theme_id)
  const route = parsePublicDocumentPath(sourcePath)
  const redirects = platform ? [platformRedirectQuery(organizationId, pathname)]
    : [publicTenantRedirectQuery(organizationId, pathname), ...retiredProductQuery(organizationId, pathname)]
  const drawn = LAYOUT_PAGE.test(sourcePath) && (hasPublicLocationPages(tenant.vertical) || !sourcePath.startsWith('/locations'))
  // An address whose offering now has the site's own page is a redirect.
  const moved = !platform && route.product?.location && target.product && ['experience', 'stay', 'item'].includes(target.product.kind)
  if ((!target.page && !drawn) || moved) return redirects

  const legal = isLegalPracticeSite({ themeId: tenant.theme_id, vertical: tenant.vertical })
  const page = getPublicPageRequest(sourcePath)
  const collection = route.collection ?? route.article?.collection
  // Blawby's own catalog addresses are page documents.
  const datasets = page.page && DATASET_PAGES.has(page.page) && !route.product && !route.post
    && !(platform && target.page && (page.page === 'products' || page.page === 'experiences'))
  const surface = target.page?.product ? productSurfaceOf(null, target.page.product) : null
  const product = target.page?.product ?? target.product
  const presentation = sourcePath === '/schedule' && tenant.vertical ? resolveProductPresentation(tenant.vertical) : null
  return [
    ...redirects,
    ...preparePublicShellRows(organizationId, locale, { previewMenu: false, includeReviews: sourcePath === '/reviews', collectionKind: publicDocumentCollectionKind(sourcePath) }).queries,
    ...legal ? [publicConsultationSettingsQuery(organizationId), ...bookableConsultationQueries(organizationId)] : [],
    ...tenant.has_compliance ? publicComplianceQueries(organizationId) : [],
    ...translationQueries(organizationId, locale, sourceLocale),
    ...target.page && pagePath && !datasets && !collection ? preparePublicAuthoredPage(organizationId, pagePath, locale).queries : [],
    ...pagePath === '/contact' || route.careerJob ? [preparePublicInquiryForm(organizationId, locale).statement] : [],
    ...datasets ? publicRouteQueries(organizationId, page, { themeId: tenant.theme_id, sourcePath, undocumentedPath: target.page ? null : pagePath, locale, locationId: target.location_id }) : [],
    ...sourcePath === '/posts' ? preparePublicPostFeed(organizationId, { locale, window: { limit: 12, offset: 0 } }).queries : [],
    ...target.location_id && (page.page === 'location' || page.page === 'posts')
      ? preparePublicPostFeed(organizationId, { locale, locationId: target.location_id, window: { limit: page.page === 'posts' ? 12 : 3, offset: 0 } }).queries : [],
    ...route.post && target.post_id ? [...preparePublicPost(organizationId, route.post, locale, sourceLocale).queries, publicDocumentLocaleQuery(organizationId, target.post_id)] : [],
    // An article's page lists the others of its collection.
    ...collection ? publicArticleCollectionQueries(organizationId, collection, locale) : [],
    ...route.article ? publishedArticleQueries(organizationId, route.article.collection, route.article.slug, locale, sourceLocale, target.article) : [],
    ...route.careerJob ? [publishedCareerJobQuery(organizationId, route.careerJob)] : sourcePath === '/careers' ? [careerJobsQuery(organizationId, { publicOnly: true })] : [],
    ...route.product ? preparePublicProductCollection(organizationId, route.product.surface, { locationSlug: route.product.location, target: { slug: route.product.slug } }).queries
      : target.page?.product && surface ? [configuredPageLocaleQuery(organizationId, locale), productKindQuery(organizationId, target.page.product.id), ...preparePublicProductCollection(organizationId, surface, { target: { id: target.page.product.id } }).queries] : [],
    ...product ? [
      publicResourceLocaleQuery(organizationId, 'product', product.id), ...publicProductReviewQueries(organizationId, product.id),
      ...product.kind === 'item' ? [] : [publicProductHostsQuery(organizationId, product.id)],
      ...product.kind === 'experience' || product.kind === 'service' ? publicBookingSessionQueries(organizationId, product, now) : [],
    ] : [],
    ...presentation ? [publicVerticalQuery(organizationId), ...preparePublicProductCollection(organizationId, presentation.locationCollectionSegment).queries] : [],
  ]
}
