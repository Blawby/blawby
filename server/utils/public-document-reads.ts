import { combineReadRows, withCte, type BatchQuery } from '~/server/db'
import { careerJobsQuery, publishedCareerJobQuery } from '~/server/domain/career-jobs'
import { publicHtmlEdgesQuery } from '~/server/utils/edge-cache'
import { preparePublicInquiryForm } from '~/server/domain/form-questions'
import { documentOfRootSql } from '~/server/utils/content/documents'
import { configuredPageLocaleQuery, pageRepresentationQuery, type PublicPageIdentity } from '~/server/utils/content/pages'
import { publicArticleCollectionQueries, publishedArticleQueries } from '~/server/utils/content/publishing'
import { organizationLanguageQuery } from '~/server/utils/localization'
import { preparePublicPost, preparePublicPostFeed } from '~/server/utils/post-management'
import { prepareBookableConsultation } from '~/server/utils/product-management'
import { preparePublicCompliance } from '~/server/utils/professional-services'
import { publicDocumentLocaleQuery, publicResourceLocaleQuery } from '~/server/utils/public-locale-representations'
import { publicLocalizationsQuery } from '~/server/utils/public-localization'
import { preparePublicProductCollection, preparePublicProductReviews, productKindQuery, publicVerticalQuery } from '~/server/utils/public-products'
import { publicProductHostsQuery } from '~/server/utils/public-provider'
import { preparePublicReview } from '~/server/utils/review-management'
import { publicRouteQueries } from '~/server/utils/public-route'
import { preparePublicBookingSessions } from '~/server/utils/public-session-booking'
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

function publishedDocumentProduct(organization: string, slug: string): BatchQuery {
  return { query: `SELECT p.id, p.kind FROM products p WHERE p.organization_id = ${organization} AND p.slug = ?
    AND EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = p.organization_id AND pub.product_id = p.id AND pub.published = 1)`,
    params: [slug] }
}

/** `organization` is the tenant's SQL term; `pagePath` is null where no page document may answer the path. */
export function publicDocumentTargetQuery(organization: string, path: string, pagePath: string | null, requestedLocale: string | null): BatchQuery {
  const route = parsePublicDocumentPath(path)
  const locale = requestedLocale ? { sql: '?', params: [requestedLocale] } : { sql: `(SELECT locale FROM organization_locales WHERE organization_id = ${organization} AND is_source = 1)`, params: [] }
  const page = pagePath ? pageRepresentationQuery({ path: pagePath, locale, preview: false }, { sql: organization }, 'identity') : null
  const product = route.product && publishedDocumentProduct(organization, route.product.slug)
  const published = (product: string) => `EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = ${organization} AND pub.product_id = ${product} AND pub.published = 1)`
  type Part = [name: keyof PublicDocumentTarget, sql: string, params: unknown[]]
  const parts: Part[] = [
    ...page ? [['page', `(SELECT json_object('identity', json_object('id', page.id, 'page_id', page.page_id, 'organization_id', page.organization_id, 'locale', page.locale,
      'path', page.path, 'product_id', page.product_id), 'product', json((SELECT json_object('id', p.id, 'kind', p.kind) FROM products p
      WHERE p.organization_id = ${organization} AND p.id = page.product_id AND ${published('p.id')}))) FROM (${page.query}) page)`, page.params ?? []] satisfies Part] : [],
    ...product ? [['product', `(SELECT json_object('id', id, 'kind', kind) FROM (${product.query}))`, product.params ?? []] satisfies Part] : [],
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
  const names = ['page', 'product', 'location_id', 'article', 'post_id', 'record_id'] as const
  const fields = new Map(parts.map(([name, sql, params]) => [name, { sql, params }]))
  return { query: `SELECT ${names.map(name => `${fields.get(name)?.sql ?? 'NULL'} AS ${name}`).join(', ')}`,
    params: names.flatMap(name => fields.get(name)?.params ?? []) }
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

const layoutQueries = (organizationId: string, locale: string, sourcePath: string) =>
  preparePublicShellRows(organizationId, locale, { previewMenu: false, includeReviews: sourcePath === '/reviews', collectionKind: publicDocumentCollectionKind(sourcePath) }).queries

function offeringQueries(organizationId: string, product: NamedProduct, now: Date): BatchQuery[] {
  return [
    publicResourceLocaleQuery(organizationId, 'product', product.id), preparePublicProductReviews(organizationId, product.id).query,
    ...product.kind === 'item' || product.kind === 'dish' ? [] : [publicProductHostsQuery(organizationId, product.id)],
    ...product.kind === 'experience' || product.kind === 'service' ? preparePublicBookingSessions(organizationId, product, now).scheduleQueries : [],
  ]
}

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
    ...layoutQueries(organizationId, locale, sourcePath),
    ...legal ? prepareBookableConsultation(organizationId).queries : [],
    ...tenant.has_compliance ? [preparePublicCompliance(organizationId).query] : [],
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
    ...product ? offeringQueries(organizationId, product, now) : [],
    ...presentation ? [publicVerticalQuery(organizationId), ...preparePublicProductCollection(organizationId, presentation.locationCollectionSegment).queries] : [],
  ]
}

/**
 * A detail document's normal readers bind values returned by this batch's
 * viewer. Use those columns in SQL, then give each reader its own result
 * keyed by the same statement and the resolved binding values.
 */
export function preparePublicDetailReads(viewer: BatchQuery, sourcePath: string, pagePath: string | null,
  requestedLocale: string | null, now: Date, keepHtml: boolean) {
  const route = parsePublicDocumentPath(sourcePath).product
  const authored = pagePath !== null && /^\/services\/[^/]+$/.test(sourcePath)
  if (!route && !authored) return null
  const surface = route?.surface ?? 'products'
  const kind = surface === 'stays' ? 'stay' : surface === 'experiences' ? 'experience' : surface === 'menu' ? 'dish'
    : authored || route?.location ? 'service' : 'item'

  const columns = ['id', 'locale', 'product_id', 'document_id', 'root_id', 'page_path'] as const
  const marker = crypto.randomUUID()
  const markers = columns.map(column => `\0${marker}:${column}`) as [string, string, string, string, string, string]
  const [id, locale, productId, documentId, rootId, path] = markers
  const bindings = new Map(columns.map((column, index) => [markers[index]!, `(SELECT ${column} FROM viewer)`]))
  const product: NamedProduct = { id: productId, kind }
  const identity: PublicPageIdentity = { id: documentId, page_id: rootId, organization_id: id, locale, path, product_id: productId }
  const organization = { sql: '(SELECT id FROM address)' }
  const target = route ? publishedDocumentProduct(organization.sql, route.slug)
    : pageRepresentationQuery({ path: pagePath!, locale: { sql: '(SELECT locale FROM address)' }, preview: false }, organization, 'identity')
  const named = { query: `WITH address AS MATERIALIZED (${viewer.query}),
      target AS MATERIALIZED (${target.query})
    SELECT address.*, ${route ? 'target.id AS product_id'
      : 'target.product_id, target.id AS document_id, target.page_id AS root_id, target.path AS page_path'}
    FROM address JOIN target ON 1`, params: [...viewer.params ?? [], ...target.params ?? []] }
  const scoped = (scope: BatchQuery, predicate: string) => ({ query: `SELECT * FROM (${scope.query}) WHERE ${predicate}`, params: scope.params })
  const statements: Array<{ query: BatchQuery; scopedQuery: BatchQuery; scope: BatchQuery }> = []
  const append = (scope: BatchQuery, queries: BatchQuery[], scopedQueries = queries) =>
    queries.forEach((query, index) => statements.push({ query, scope, scopedQuery: scopedQueries[index]! }))
  append(viewer, layoutQueries(id, locale, sourcePath))
  append(scoped(viewer, "trim(lower(vertical)) = 'service' AND consultation_mode = 'native'"), prepareBookableConsultation(id).queries)
  append(scoped(viewer, 'has_compliance = 1'), [preparePublicCompliance(id).query])
  if (requestedLocale) append(viewer, translationQueries(id, requestedLocale, ''))
  if (authored) {
    const page = preparePublicAuthoredPage(id, pagePath, locale, false, identity)
    const scopedPage = preparePublicAuthoredPage(id, pagePath, locale, false, {
      query: 'SELECT document_id AS id, root_id AS page_id, id AS organization_id, locale, page_path AS path, product_id FROM viewer',
    })
    append(named, page.queries, scopedPage.queries)
  }
  append(route ? viewer : named, preparePublicProductCollection(id, surface, route ? { locationSlug: route.location, target: { slug: route.slug } } : { target: { id: productId } }).queries)
  append(named, offeringQueries(id, product, now))
  if (keepHtml && kind === 'dish') append(viewer, [publicHtmlEdgesQuery(id, now)])

  const groups = [...Map.groupBy(statements, statement => statement.scope)].flatMap(([scope, scoped]) => {
    const bound = scoped.map(({ scopedQuery: query }) => {
      const params: unknown[] = []
      let index = 0
      const sql = query.query.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\?/g, token => {
        if (token !== '?') return token
        const param = query.params?.[index++]
        const column = typeof param === 'string' ? bindings.get(param) : undefined
        if (column !== undefined) return column
        params.push(param)
        return token
      })
      if (index !== (query.params?.length ?? 0)) throw new Error('Public document bindings do not match its statement')
      return { ...query, query: sql, params }
    })
    // Share the host or offering lookup across readers, in groups small enough
    // to keep each statement's expression tree and parameter count bounded.
    const plans = []
    for (let start = 0; start < bound.length; start += 3) {
      const parts = bound.slice(start, start + 3)
      const plan = parts.length === 1 ? { query: parts[0]!, read: (row: D1Result) => [row] } : combineReadRows(parts)
      plans.push({ query: withCte('viewer', scope, plan.query, true), read: plan.read, keys: scoped.slice(start, start + 3) })
    }
    return plans
  })
  return {
    matches({ target }: PublicDocumentRequest) {
      return (target.page?.product ?? target.product)?.kind === kind && (authored || !target.page)
    },
    queries: groups.map(group => group.query),
    read(rows: D1Result[], request: PublicDocumentRequest) {
      const { tenant, target } = request
      const page = target.page?.identity
      const values = new Map<unknown, unknown>([[id, tenant.id], [locale, request.locale], [productId, (target.page?.product ?? target.product)?.id],
        [documentId, page?.id], [rootId, page?.page_id], [path, page?.path]])
      const known: Array<BatchQuery & { rows: unknown[] }> = groups.flatMap((group, index) => group.read(rows[index]!).map(({ results }, part) => {
        const { query } = group.keys[part]!
        return { ...query, params: query.params?.map(value => values.has(value) ? values.get(value) : value), rows: results }
      }))
      if (page) known.push(
        { ...configuredPageLocaleQuery(tenant.id, request.locale), rows: [{ locale: request.locale }] },
        { ...productKindQuery(tenant.id, page.product_id!), rows: [{ kind }] },
      )
      return known
    },
  }
}

/** A home address names its page and language inside the tenant's batch. */
export function preparePublicHomeReads(viewer: BatchQuery, now: Date, { locale: requestedLocale, keepHtml }: {
  locale: string | null
  keepHtml: boolean
}) {
  const organization = { sql: '(SELECT id FROM viewer)' }
  const locale = { sql: '(SELECT locale FROM viewer)' }
  const native = { sql: "(SELECT id FROM viewer WHERE trim(lower(vertical)) = 'service' AND consultation_mode = 'native')" }
  const compliance = { sql: '(SELECT id FROM viewer WHERE has_compliance = 1)' }
  const page = preparePublicAuthoredPage(organization, '/', locale, false, null, true)
  const shell = (site: string | { sql: string }, language: string | { sql: string }) =>
    preparePublicShellRows(site, language, { previewMenu: false, includeReviews: false, homeExperiences: true }).queries
  return {
    queries: [...page.queries, ...shell(organization, locale),
      ...prepareBookableConsultation(native).queries,
      preparePublicCompliance(compliance).query, ...keepHtml ? [publicHtmlEdgesQuery(organization, now)] : [],
      ...requestedLocale ? [organizationLanguageQuery(organization, requestedLocale), publicLocalizationsQuery(organization, requestedLocale)] : [],
    ].map(query => withCte('viewer', viewer, query, true)),
    read(rows: D1Result[], organizationId: string, renderedLocale: string, home: NonNullable<Parameters<typeof page.read>[1]>) {
      const record = page.read(rows.slice(0, page.queries.length), home)
      const readers = [
        ...shell(organizationId, renderedLocale),
        ...prepareBookableConsultation(organizationId).queries,
        preparePublicCompliance(organizationId).query, ...keepHtml ? [publicHtmlEdgesQuery(organizationId, now)] : [],
        ...requestedLocale ? [organizationLanguageQuery(organizationId, requestedLocale), publicLocalizationsQuery(organizationId, requestedLocale)] : [],
      ]
      return { record, known: readers.map((query, index) => ({ ...query, rows: rows[page.queries.length + index]!.results })) }
    },
  }
}
