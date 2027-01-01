import { withCte, type BatchQuery } from '~/server/db'
import { careerJobsQuery, publishedCareerJobQuery } from '~/server/domain/career-jobs'
import { publicHtmlEdgesQuery } from '~/server/utils/edge-cache'
import { preparePublicInquiryForm } from '~/server/domain/form-questions'
import { documentOfRootSql } from '~/server/utils/content/documents'
import { configuredPageLocaleQuery, pageRepresentationQuery, type PublicPageIdentity } from '~/server/utils/content/pages'
import { publicArticleCollectionQueries, publishedArticleQueries } from '~/server/utils/content/publishing'
import { organizationLanguageQuery } from '~/server/utils/localization'
import { preparePublicPost, preparePublicPostFeed } from '~/server/utils/post-management'
import { bookableConsultationQueries } from '~/server/utils/product-management'
import { publicConsultationSettingsQuery, publicComplianceQueries } from '~/server/utils/professional-services'
import { publicDocumentLocaleQuery, publicResourceLocaleQuery } from '~/server/utils/public-locale-representations'
import { publicLocalizationsQuery } from '~/server/utils/public-localization'
import { preparePublicProductCollection, productKindQuery, publicProductReviewQueries, publicVerticalQuery } from '~/server/utils/public-products'
import { publicProductHostsQuery } from '~/server/utils/public-provider'
import { preparePublicReview } from '~/server/utils/review-management'
import { publicRouteQueries } from '~/server/utils/public-route'
import { publicBookingSessionQueries } from '~/server/utils/public-session-booking'
import { preparePublicShellRows, publicDocumentCollectionKind } from '~/server/utils/public-shell-query'
import { preparePublicAuthoredPage } from '~/server/utils/public-tenant-pages'
import type { ProductSurface } from '~/server/types/products'
import { RESOURCE_LOCALIZATIONS_SQL } from '~/shared/content-registries'
import type { FaqBlockSource } from '~/shared/faq-block'
import type { ProductKind } from '~/shared/product-details'
import { isLocalizedPublicAliasPath } from '~/shared/public-locale-routes'
import type { ArticleCollection } from '~/utils/article-collections'
import { productSurfaceOf, resolveProductPresentation } from '~/utils/product-presentation'
import { getPublicPageRequest } from '~/utils/public-page-request'
import { hasPublicLocationPages, isLegalPracticeSite, PLATFORM_THEME_IDS } from '~/utils/site-routing'
import { findPublishedTemplateMarketing } from '~/utils/template-marketing'

type NamedProduct = { id: string; kind: ProductKind }

/** The published records a public page's path names, read with the tenant so that the page's one batch can ask for everything about them. */
export interface PublicDocumentTarget {
  page: { identity: PublicPageIdentity; product: NamedProduct | null } | null
  product: NamedProduct | null
  location_id: string | null
  article: { id: string; articleId: string; faqSources: FaqBlockSource[] } | null
  post_id: string | null
  /** The career job, article category or review an address names. */
  record_id: string | null
}

/** Pages that read their content through `readPublicRoute`. */
const DATASET_PAGES = new Set(['locations', 'location', 'contact', 'reservations', 'qa', 'reviews', 'posts', 'photos', 'menu', 'products', 'experiences', 'stays'])
/** Pages the app draws inside the site's layout whether or not the site has written one there. */
const LAYOUT_PAGE = new RegExp(`^/(?:${[
  'contact(?:/confirmed)?', 'reservations', 'qa', 'reviews', 'photos', 'menu', 'cart', 'help', '(?:posts|products|experiences|stays|templates)(?:/[^/]+)?',
  '(?:blog|docs)(?:/(?:category/)?[^/]+)?', 'careers(?:/[^/]+)?', 'locations(?:/[^/]+(?:/(?:contact|experiences|photos|posts|qa|(?:reviews|menu|products)(?:/[^/]+)?))?)?',
  'bookings/[^/]+', '(?:pay|memberships)/[^/]+', 'orders/confirmed', 'booking-changes/[^/]+/[^/]+',
].join('|')})$`)

function parsePublicDocumentPath(path: string) {
  const [first, ...rest] = path.slice(1).split('/')
  const [second, third, fourth] = rest.map(decodeURIComponent)
  const depth = rest.length
  const articles: ArticleCollection | null = first === 'blog' || first === 'docs' ? first : null
  const category = articles && depth === 2 && second === 'category'
  const location = first === 'locations' && depth > 0
  const siteSurface: ProductSurface | null = depth === 1 && (first === 'experiences' || first === 'stays' || first === 'products') ? first : null
  const locationSurface: ProductSurface | null = location && depth === 3 && (third === 'menu' || third === 'products') ? third : null
  return {
    article: articles && depth === 1 ? { collection: articles, slug: second! } : null,
    collection: articles && (!depth || category) ? articles : null,
    category: category ? { collection: articles, slug: third! } : null,
    product: siteSurface ? { surface: siteSurface, slug: second!, location: null }
      : locationSurface ? { surface: locationSurface, slug: fourth!, location: second! } : null,
    location: location && !(depth === 3 && third === 'reviews') ? { slug: second! } : null,
    review: location && depth === 3 && third === 'reviews' ? { location: second!, id: fourth! } : null,
    post: first === 'posts' && depth === 1 ? { slug: second! } : null,
    careerJob: /^\/careers\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path)?.[1] ?? null,
  }
}

/** `organization` is the tenant's SQL term; `pagePath` is null where no page document may answer the path. */
export function publicDocumentTargetQuery(organization: string, path: string, pagePath: string | null, requestedLocale: string | null): BatchQuery {
  const route = parsePublicDocumentPath(path)
  const locale = requestedLocale ? { sql: '?', params: [requestedLocale] } : { sql: `(SELECT locale FROM organization_locales WHERE organization_id = ${organization} AND is_source = 1)`, params: [] }
  const page = pagePath ? pageRepresentationQuery({ path: pagePath, locale, preview: false }, { sql: organization }, 'identity') : null
  const published = (product: string) => `EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = ${organization} AND pub.product_id = ${product} AND pub.published = 1)`
  type Part = [name: keyof PublicDocumentTarget, sql: string, params: unknown[]]
  const parts: Part[] = [
    ...page ? [['page', `(SELECT json_object('identity', json_object('id', page.id, 'page_id', page.page_id, 'organization_id', page.organization_id, 'locale', page.locale,
      'path', page.path, 'product_id', page.product_id), 'product', json((SELECT json_object('id', p.id, 'kind', p.kind) FROM products p
      WHERE p.organization_id = ${organization} AND p.id = page.product_id AND ${published('p.id')}))) FROM (${page.query}) page)`, page.params ?? []] satisfies Part] : [],
    ...route.product ? [['product', `(SELECT json_object('id', id, 'kind', kind) FROM products WHERE organization_id = ${organization} AND slug = ? AND ${published('products.id')})`, [route.product.slug]] satisfies Part] : [],
    // A location's page in another language is its translation, at the same slug.
    ...route.location ? [['location_id', `(SELECT json_quote(bl.id) FROM business_locations bl WHERE bl.organization_id = ${organization} AND bl.slug = ? AND bl.status = 'active'
      ${requestedLocale ? `AND EXISTS (SELECT 1 FROM ${RESOURCE_LOCALIZATIONS_SQL} rl WHERE rl.organization_id = bl.organization_id AND rl.resource_type = 'business_location' AND rl.resource_id = bl.id AND rl.locale = ?)` : ''})`,
    [route.location.slug, ...requestedLocale ? [requestedLocale] : []]] satisfies Part] : [],
    ...route.category ? [['record_id', `(SELECT json_quote(id) FROM article_categories WHERE organization_id = ${organization} AND collection = ? AND slug = ?)`, [route.category.collection, route.category.slug]] satisfies Part] : [],
    ...route.careerJob ? [['record_id', `(SELECT json_quote(id) FROM career_jobs WHERE organization_id = ${organization} AND slug = ? AND status = 'published')`, [route.careerJob]] satisfies Part] : [],
    ...route.review ? [['record_id', `(SELECT json_quote(r.id) FROM reviews r JOIN business_locations bl ON bl.id = r.location_id WHERE r.id = ? AND r.organization_id = ${organization} AND bl.slug = ? AND r.status = 'approved')`, [route.review.id, route.review.location]] satisfies Part] : [],
    ...route.post ? [['post_id', `(SELECT json_quote(id) FROM content_documents WHERE organization_id = ${organization} AND kind = 'social_post' AND row_role = 'root'
      AND slug = ? AND status = 'published')`, [route.post.slug]] satisfies Part] : [],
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
  return { page: read('page'), product: read('product'), location_id: read('location_id'), article: read('article'), post_id: read('post_id'), record_id: read('record_id') } as PublicDocumentTarget
}

export interface PublicDocumentRequest {
  tenant: { id: string; vertical: string | null; theme_id: string | null; has_compliance: number }
  /** The path the URL names in the site's source language, and that of the page document that may answer it. */
  sourcePath: string
  pagePath: string | null
  locale: string
  sourceLocale: string
  target: PublicDocumentTarget
  now: Date
}

const translationQueries = (organizationId: string, locale: string, sourceLocale: string) =>
  locale === sourceLocale ? [] : [organizationLanguageQuery(organizationId, locale), publicLocalizationsQuery(organizationId, locale)]

/** One page document as `/api/public/pages` answers it: no layout. */
export function publicPageDocumentQueries({ tenant, pagePath, locale, sourceLocale, target }: PublicDocumentRequest): BatchQuery[] {
  return target.page && pagePath ? [...preparePublicAuthoredPage(tenant.id, pagePath, locale, false, target.page.identity).queries, ...translationQueries(tenant.id, locale, sourceLocale)] : []
}

/** Whether the address names a record or a page this site does not have. Its 404 draws only the site's identity, so nothing else is read. */
export function publicDocumentMissing({ tenant, sourcePath, locale, sourceLocale, target }: PublicDocumentRequest): boolean {
  if (target.page) return false
  const route = parsePublicDocumentPath(sourcePath)
  const platform = PLATFORM_THEME_IDS.some(id => id === tenant.theme_id)
  const [first, template] = sourcePath.slice(1).split('/')
  if (first === 'help' || first === 'templates') return !platform || Boolean(template && !findPublishedTemplateMarketing(template))
  if (first === 'careers' && platform) return true
  // Only these routes have a language prefix (build/localized-public-routes.ts); under one, any other address is a page document or a career.
  if (locale !== sourceLocale && first !== 'careers' && !isLocalizedPublicAliasPath(sourcePath)) return true
  return Boolean((route.article && !target.article)
    || (route.product && (!target.product || (!route.product.location && productSurfaceOf(null, target.product) !== route.product.surface)))
    || (first === 'locations' && !hasPublicLocationPages(tenant.vertical))
    || (route.location && !target.location_id)
    || (route.post && !target.post_id)
    || ((route.category || route.careerJob || route.review) && !target.record_id))
}

/**
 * Whether the page draws only what the site's own records say: no open-now state, bookable times or nights. Its words, prices, stock
 * and today's hours change with a site change or at an instant `publicHtmlEdgesQuery` names.
 */
export function publicDocumentSteady({ sourcePath, target }: PublicDocumentRequest): boolean {
  const product = target.page?.product ?? target.product
  if (product) return product.kind === 'dish'
  const route = parsePublicDocumentPath(sourcePath)
  return Boolean(target.article || route.collection || target.post_id || sourcePath === '/posts' || sourcePath === '/careers' || route.careerJob)
    || Boolean(target.page) && sourcePath !== '/schedule' && !LAYOUT_PAGE.test(sourcePath)
}

/** The statements of a public page's readers: the site's shell and what the page draws. */
export function publicDocumentQueries(request: PublicDocumentRequest): BatchQuery[] {
  const { tenant, sourcePath, pagePath, locale, sourceLocale, target, now } = request
  const organizationId = tenant.id
  const platform = PLATFORM_THEME_IDS.some(id => id === tenant.theme_id)
  const route = parsePublicDocumentPath(sourcePath)
  const drawn = LAYOUT_PAGE.test(sourcePath) && (hasPublicLocationPages(tenant.vertical) || !sourcePath.startsWith('/locations'))
  if (!target.page && !drawn) return []

  const legal = isLegalPracticeSite({ themeId: tenant.theme_id, vertical: tenant.vertical })
  const page = getPublicPageRequest(sourcePath)
  const collection = route.collection ?? route.article?.collection
  // Blawby's own catalog addresses are page documents.
  const datasets = page.page && DATASET_PAGES.has(page.page) && !route.product && !route.post && !route.review
    && !(platform && target.page && (page.page === 'products' || page.page === 'experiences'))
  const surface = target.page?.product ? productSurfaceOf(null, target.page.product) : null
  const product = target.page?.product ?? target.product
  const presentation = sourcePath === '/schedule' && tenant.vertical ? resolveProductPresentation(tenant.vertical) : null
  return [
    ...preparePublicShellRows(organizationId, locale, { previewMenu: false, includeReviews: sourcePath === '/reviews', collectionKind: publicDocumentCollectionKind(sourcePath) }).queries,
    ...legal ? [publicConsultationSettingsQuery(organizationId), ...bookableConsultationQueries(organizationId)] : [],
    ...tenant.has_compliance ? publicComplianceQueries(organizationId) : [],
    ...translationQueries(organizationId, locale, sourceLocale),
    ...target.page && pagePath && !datasets && !collection ? preparePublicAuthoredPage(organizationId, pagePath, locale, false, target.page.identity).queries : [],
    ...pagePath === '/contact' || route.careerJob ? [preparePublicInquiryForm(organizationId, locale).statement] : [],
    ...datasets ? publicRouteQueries(organizationId, page, { themeId: tenant.theme_id, sourcePath, pagePath, page: target.page?.identity ?? null, locale, locationId: target.location_id }) : [],
    ...sourcePath === '/posts' ? preparePublicPostFeed(organizationId, { locale, window: { limit: 12, offset: 0 } }).queries : [],
    ...target.location_id && (page.page === 'location' || page.page === 'posts')
      ? preparePublicPostFeed(organizationId, { locale, locationId: target.location_id, window: { limit: page.page === 'posts' ? 12 : 3, offset: 0 } }).queries : [],
    ...route.post && target.post_id ? [...preparePublicPost(organizationId, route.post.slug, locale, sourceLocale).queries, publicDocumentLocaleQuery(organizationId, target.post_id)] : [],
    ...route.review ? preparePublicReview(organizationId, route.review.location, route.review.id).queries : [],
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

/** A home address names its page and language inside the tenant's batch. */
export function preparePublicHomeReads(viewer: BatchQuery, now: Date, { locale: requestedLocale, keepHtml }: {
  locale: string | null
  keepHtml: boolean
}) {
  const organization = { sql: '(SELECT id FROM viewer)' }
  const locale = { sql: '(SELECT locale FROM viewer)' }
  const consultation = { sql: "(SELECT id FROM viewer WHERE trim(lower(vertical)) = 'service')" }
  const native = { sql: "(SELECT id FROM viewer WHERE trim(lower(vertical)) = 'service' AND consultation_mode = 'native')" }
  const compliance = { sql: '(SELECT id FROM viewer WHERE has_compliance = 1)' }
  const page = preparePublicAuthoredPage(organization, '/', locale, false, null, true)
  const shell = (site: string | { sql: string }, language: string | { sql: string }) =>
    preparePublicShellRows(site, language, { previewMenu: false, includeReviews: false, homeExperiences: true }).queries
  return {
    queries: [...page.queries, ...shell(organization, locale),
      publicConsultationSettingsQuery(consultation), ...bookableConsultationQueries(native),
      ...publicComplianceQueries(compliance), ...keepHtml ? [publicHtmlEdgesQuery(organization, now)] : [],
      ...requestedLocale ? [organizationLanguageQuery(organization, requestedLocale), publicLocalizationsQuery(organization, requestedLocale)] : [],
    ].map(query => withCte('viewer', viewer, query, true)),
    read(rows: D1Result[], organizationId: string, renderedLocale: string, home: NonNullable<Parameters<typeof page.read>[1]>) {
      const record = page.read(rows.slice(0, page.queries.length), home)
      const readers = [
        ...shell(organizationId, renderedLocale),
        publicConsultationSettingsQuery(organizationId), ...bookableConsultationQueries(organizationId),
        ...publicComplianceQueries(organizationId), ...keepHtml ? [publicHtmlEdgesQuery(organizationId, now)] : [],
        ...requestedLocale ? [organizationLanguageQuery(organizationId, requestedLocale), publicLocalizationsQuery(organizationId, requestedLocale)] : [],
      ]
      return { record, known: readers.map((query, index) => ({ ...query, rows: rows[page.queries.length + index]!.results })) }
    },
  }
}
