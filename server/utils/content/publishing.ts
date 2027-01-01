import { localePath } from '~/utils/tenant-locale-path'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { blogEditorPath } from '~/server/utils/dashboard-links'
import { HTTPError } from 'nitro';

import { executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import {
  assertRepresentationCountQuery,
  contentBlockMediaQuery,
  contentBlocksQuery,
  contentBlocksWithMedia,
  contentDocumentQuery,
  createContentDocumentWithBlocks,
  formatBlockOutline,
  prepareContentDocumentDeletion,
  getContentBlocksForDocument,
  getContentDocumentById,
  updateContentDocument,
  type ContentDocumentChanges,
  renderContentBlocksToMarkdown,
  type ContentBlockInput,
  type ContentBlockRow,
  type ContentDocumentRow,
  documentOfRootSql,
} from '~/server/utils/content/documents'
import {
  indexStoredPublicLocalizations,
  loadExactPublicLocalizations,
  projectLocalizedMediaAlt,
  publicLocalizationsQuery,
  type StoredPublicLocalizationRow,
} from '~/server/utils/public-localization'
import { mcpDocumentationScopeQuery } from '~/server/utils/mcp-documentation'
import { listPublicLocaleRepresentations, publicDocumentLocaleQuery } from '~/server/utils/public-locale-representations'
import { slugifyTitle } from '~/server/utils/post-slugs'
import { ARTICLE_COLLECTIONS, ARTICLE_COLLECTION_SLUGS, isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { tenantBlogPostPath } from '~/utils/tenant-blog-route'
import { prepareSlugRenameRedirects, type SlugRenamePair } from '~/server/utils/content/redirects'
import { normalizeBlogSlug } from '~/server/utils/blog-editor'
import { creationDedupeKey, creationRequestHash, organizationEventQuery, readCreationRecord } from '~/server/utils/organization-events'
import { mcpPageInfo, type McpPageInfo } from '~/server/utils/mcp-pagination'
import { hasPublicLocationPages, resolvePublicSite } from '~/utils/site-routing'
import { buildMediaPlacementReplacementQueries, hydrateMediaPlacementRefs } from '~/server/utils/media-asset-manager'
import { COVER_SELECT, attachCoverMedia, coverJoinSql, documentCoverQueries } from '~/server/utils/content/cover'
import { attachPageQa, faqBlockQaQuery } from '~/server/utils/location-qa'
import type { FaqBlockSource } from '~/shared/faq-block'
import { getMediaPlacements } from '~/server/utils/media-placement'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import type { CloudflareEnv } from '~/server/utils/auth'
import { assertExactCanonicalLocale, getPersistedSourceLocale, publishedTranslatedLocalesQuery, sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { platformLocale } from '~/shared/platform-locales'
import { refreshSocialCard, socialCardRefreshOwnersForPlacement } from '~/server/utils/social-card'
import { loadPublicSocialMedia, preparePublicSocialMedia } from '~/server/utils/public-social-image'
import { createPreviewToken, PREVIEW_TOKEN_QUERY } from '~/server/utils/preview-token'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { pageRepresentationQuery } from '~/server/utils/content/pages'
import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { ARTICLE_CATEGORY_SELECT, articleCategoryJoinSql, articleCategoryMembershipQuery, attachArticleCategory, localizedArticleCategories, localizedCategoryList, publicArticleCategories, publicArticleCategoriesQuery } from '~/server/utils/content/article-categories'
import { badRequest, notFound } from '~/server/utils/api-response'
import { publicationInProgress, publicationInstant, publicationSchedule, refreshPublicationWake, requireFuturePublication, withPublicationSchedule } from '~/server/domain/scheduled-publications'
import { hasArticleBody } from '~/shared/article-blocks'

const BLOG_TITLE_MAX = 200
const BLOG_EXCERPT_MAX = 500
const BLOG_SEO_KEYWORDS_MAX = 500
const MAX_SLUG_ATTEMPTS = 8
export const BLOG_UPDATE_MUTATION_FIELDS: Array<keyof PlatformBlogUpdateInput> = [
  'title',
  'excerpt',
  'collection',
  'category_id',
  'site_author_id',
  'seo_keywords',
  'visibility',
  'slug',
  'blocks',
  'cover_asset_id',
  'published_at',
]

export interface BlogScope {
  organization_id?: string | null
}

export interface PlatformBlogCreateInput {
  title: string
  slug?: string | null
  blocks: Array<ContentBlockInput & { id?: string }>
  excerpt?: string | null
  /** Which of the site's collections the article belongs to. Defaults to the blog. */
  collection?: ArticleCollection | null
  /** The article's category, one of its collection's categories. Required before publishing. */
  category_id?: string
  site_author_id?: string | null
  seo_keywords?: string | null
  visibility?: 'listed' | 'unlisted'
  cover_asset_id?: string | null
  published_at?: string | null
}

export interface PlatformBlogUpdateInput {
  title?: string
  excerpt?: string | null
  collection?: ArticleCollection | null
  /** The article's category, one of its collection's categories. Required before publishing. */
  category_id?: string
  site_author_id?: string | null
  seo_keywords?: string | null
  visibility?: 'listed' | 'unlisted'
  slug?: string | null
  blocks?: Array<ContentBlockInput & { id?: string }>
  cover_asset_id?: string | null
  published_at?: string | null
  /** Publishes a draft in the same write; a published article stays published. */
  status?: 'published'
  /** Its place in its collection, 0 first; the others move along. */
  sort_order?: number
  updated_at?: string
}

/** What an update writes besides the article's own content: its publication and its place. */
const BLOG_UPDATE_ONLY_FIELDS = ['status', 'sort_order'] as const

export interface PlatformBlogLifecycleInput {
  updated_at: string
}

export interface PlatformBlogLifecycleState {
  id: string
  status: 'draft' | 'published' | 'scheduled'
  published_at: string | null
  updated_at: string
  /** False when the article was already published: nothing changed, and nothing is announced again. */
  changed: boolean
}

export function parseBlogLifecycleInput(body: unknown): PlatformBlogLifecycleInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) badRequest('Request body must be a valid object')
  const record = body as Record<string, unknown>
  const unknownField = Object.keys(record).find(key => key !== 'updated_at')
  if (unknownField) badRequest(`Unknown request field: ${unknownField}`)
  if (typeof record.updated_at !== 'string' || !record.updated_at.trim()) badRequest('updated_at is required')
  return { updated_at: record.updated_at }
}

// Lets every blog/doc tool accept either the row id or its public slug, so a
// model (or person) holding only a public URL doesn't need a separate
// list-then-match step before it can get/update/publish/delete a post or doc.
function articleIdentityQuery(identifier: string, organization: string | { sql: string }): BatchQuery {
  const org = typeof organization === 'string' ? '?' : organization.sql
  const params = typeof organization === 'string' ? [organization, identifier] : [identifier]
  const scope = `kind = 'article' AND row_role = 'root' AND organization_id = ${org}`
  return {
    query: `SELECT (SELECT id FROM content_documents WHERE ${scope} AND id = ? LIMIT 1) AS by_id,
      (SELECT id FROM content_documents WHERE ${scope} AND slug = ? LIMIT 1) AS by_slug`,
    params: [...params, ...params],
  }
}

type ArticleIdentity = { by_id: string | null; by_slug: string | null }
function articleId(row: ArticleIdentity) {
  if (row.by_id && row.by_slug && row.by_id !== row.by_slug) badRequest('Ambiguous platform content identifier; use the row id.')
  return row.by_id ?? row.by_slug ?? notFound('Post not found')
}

export async function resolvePlatformContentId(db: DbClient, identifier: string, organizationId: string) {
  const { query, params } = articleIdentityQuery(identifier, organizationId)
  return articleId((await queryFirst<ArticleIdentity>(db, query, params))!)
}

function randomSlugSuffix(): string {
  return Math.random().toString(36).slice(2, 8)
}

function normalizeSlugFromTitle(title: string, fallbackPrefix: 'post') {
  const slug = slugifyTitle(title)
  return slug || `${fallbackPrefix}-${Date.now()}`
}

function isUniqueConstraintError(err: unknown) {
  const message = String((err as ApiValue)?.message || err || '')
  const normalized = message.replace(/["'`]/g, '')
  return normalized.includes('content_documents.slug')
}

function assertStringLength(value: string | null | undefined, max: number, field: string) {
  if (value != null && value.length > max) {
    badRequest(`${field} exceeds maximum length (${max})`)
  }
}

export function articleCollectionOf(value: unknown): ArticleCollection {
  if (value === undefined || value === null) return 'blog'
  if (!isArticleCollection(value)) badRequest(`collection must be one of: ${ARTICLE_COLLECTION_SLUGS.join(', ')}`)
  return value
}

/** The tenant's site and identity, which decide article URLs and editor chrome. */
export async function loadOrganizationSite(db: DbClient, organizationId: string) {
  const organization = await queryFirst<{ organization_id: string; theme_id: string | null; vertical: string | null; name: string }>(db, `
    SELECT o.id AS organization_id, o.theme_id, o.vertical, o.name
      FROM organization o
     WHERE o.id = ? LIMIT 1
  `, [organizationId])
  if (!organization) notFound('Organization not found')
  const site = resolvePublicSite({ themeId: organization.theme_id})
  return { ...organization, site, isPlatform: site.slug === 'platform' }
}

type BlockPlacement = { asset_id: string; slot: string }
type NormalizedEditorBlock = ContentBlockInput & { id: string; media: BlockPlacement[] }

export async function assertLocationGridSupported(db: DbClient, organizationId: string, blocks: readonly { type: string }[]) {
  if (blocks.some(block => block?.type === 'location_grid') && !hasPublicLocationPages((await loadOrganizationSite(db, organizationId)).vertical)) {
    badRequest('Lodging pages list homes with a product grid; location pages are not available')
  }
}

async function normalizeEditorContentBlocks(
  db: D1Database,
  blocks: Array<ContentBlockInput & { id?: string }>,
  scope: { organizationId: string },
  existing: ReadonlyMap<string, readonly BlockPlacement[]>,
): Promise<NormalizedEditorBlock[]> {
  await assertLocationGridSupported(db, scope.organizationId, blocks)
  return await Promise.all(blocks.map(async (block): Promise<NormalizedEditorBlock> => {
    if (!block || typeof block !== 'object' || !block.data || typeof block.data !== 'object' || Array.isArray(block.data)) badRequest('Every content block requires an object data payload')
    if (block.type === 'heading' && (typeof block.data.text !== 'string' || !block.data.text.trim())) badRequest('Heading blocks require non-empty data.text')
    const id = block.id ?? crypto.randomUUID()
    // A block that sends no media keeps the media it has.
    const media: Array<Partial<BlockPlacement>> = Array.isArray(block.media) ? block.media : [...existing.get(id) ?? []]
    if (block.type === 'image' && media.length > 1) badRequest('Image blocks accept one media asset')
    const placementMedia = media.map((item, index) => {
      const assetId = typeof item?.asset_id === 'string' ? item.asset_id.trim() : ''
      if (!assetId) badRequest(`blocks media[${index}].asset_id is required`)
      return { asset_id: assetId, slot: typeof item.slot === 'string' && item.slot.trim() ? item.slot.trim() : block.type === 'gallery' ? 'gallery' : 'media' }
    })
    const previous = existing.get(id) ?? []
    if (placementMedia.length !== previous.length || placementMedia.some((item, index) =>
      item.asset_id !== previous[index]?.asset_id || item.slot !== previous[index]?.slot)) {
      await hydrateMediaPlacementRefs(db, {
        ...scope, refs: placementMedia, allowedKinds: ['image', 'video'], fieldName: `blocks.${id}.media`,
      })
    }
    // An image block with no image is nothing: it used to be written anyway,
    // and a post that took fifteen such blocks came back fifteen times from
    // the cover join.
    if (block.type === 'image' && !placementMedia.length) badRequest('An image block needs one saved picture in its media: an asset_id from list_media_assets, or upload it with save_media_attachment first. Steps: https://blawby.com/docs/add-photos-and-video')
    return { ...block, id, data: { ...block.data }, media: placementMedia }
  }))
}

/** The media of those of the blocks that are saved, by block. */
async function savedBlockPlacements(db: DbClient, organizationId: string, blocks: ReadonlyArray<{ id?: string }>) {
  const ids = blocks.flatMap(block => block?.id ? [block.id] : [])
  if (!ids.length) return new Map<string, readonly BlockPlacement[]>()
  const [saved, media] = await Promise.all([
    queryAll<{ id: string }>(db, `SELECT id FROM content_blocks WHERE id IN (SELECT value FROM json_each(?))`, [d1JsonStringSet(ids)]),
    getMediaPlacements(db, { organizationId, ownerType: 'content_block', ownerIds: ids }),
  ])
  return new Map<string, readonly BlockPlacement[]>(saved.map(({ id }) => [id, media.get(id) ?? []]))
}

function contentBlockPlacementQueries(
  blocks: NormalizedEditorBlock[],
  scope: { organizationId: string },
  now: string,
  placements: ReadonlyMap<string, readonly BlockPlacement[]>,
) {
  const queries: BatchQuery[] = []
  for (const block of blocks) {
    const bySlot = new Map<string, Array<{ asset_id: string }>>()
    for (const item of block.media) {
      const items = bySlot.get(item.slot) ?? []
      items.push({ asset_id: item.asset_id })
      bySlot.set(item.slot, items)
    }
    if (placements.has(block.id)) {
      const currentBySlot = new Map<string, string[]>()
      for (const item of placements.get(block.id) ?? []) {
        const ids = currentBySlot.get(item.slot) ?? []
        ids.push(item.asset_id)
        currentBySlot.set(item.slot, ids)
      }
      for (const slot of new Set([...currentBySlot.keys(), ...bySlot.keys()])) {
        const current = currentBySlot.get(slot) ?? []
        const requested = (bySlot.get(slot) ?? []).map(item => item.asset_id)
        if (current.length === requested.length && current.every((assetId, index) => assetId === requested[index])) continue
        // The block's pictures in each slot are the list it was saved with.
        queries.push(...buildMediaPlacementReplacementQueries({
          ...scope,
          placement: { owner_type: 'content_block', owner_id: block.id, slot },
          media: bySlot.get(slot) ?? [],
          now,
        }))
      }
      continue
    }
    queries.push(...[...bySlot.keys()].flatMap(slot => buildMediaPlacementReplacementQueries({
        ...scope,
        placement: { owner_type: 'content_block', owner_id: block.id, slot },
        media: bySlot.get(slot) ?? [],
        now,
      })))
  }
  return queries
}

export async function prepareTenantBlogContentBlocks(
  db: D1Database,
  blocks: Array<ContentBlockInput & { id?: string }>,
  organizationId: string,
  now = new Date().toISOString(),
  saved?: ReadonlyMap<string, readonly BlockPlacement[]>,
) {
  const placementScope = { organizationId }
  const existing = saved ?? await savedBlockPlacements(db, organizationId, blocks)
  const normalizedBlocks = await normalizeEditorContentBlocks(db, blocks, placementScope, existing)
  return {
    blocks: normalizedBlocks,
    placementQueries: contentBlockPlacementQueries(normalizedBlocks, placementScope, now, existing),
  }
}

function renderCanonicalBlogBody(blocks: Array<ContentBlockInput & { id?: string }>) {
  return renderContentBlocksToMarkdown(blocks.map((block, position) => ({
    id: block.id ?? `pending-${position}`,
    type: block.type,
    position,
    level: block.level ?? null,
    data_json: JSON.stringify(block.data),
  })))
}

function attachPublished(record: ApiRecord, published: boolean) {
  return { ...record, published }
}

export interface ContentReviewContext { orgSlug: string; publicOrigin: string | null }

async function contentReviewUrls(
  record: ApiRecord,
  publicPath: string | null,
  organizationId: string,
  context?: ContentReviewContext,
  env?: CloudflareEnv,
) {
  const id = String(record.id ?? '')
  // Every site's articles, Blawby's included, are edited in the shared dashboard CMS.
  const adminEditUrl = context ? blogEditorPath(context.orgSlug, id) : null
  const isPublished = record.status === 'published'
  const publicUrl = isPublished && context?.publicOrigin ? publicPath : null

  // A saved article on a nonpublic site needs the same signed preview as a
  // draft article. The tenant host turns the token into an authorized cookie.
  let previewUrl: string | null = null
  if (!publicUrl && publicPath) {
    if (!env?.PREVIEW_SECRET) throw new HTTPError({ statusCode: 500, statusMessage: 'Preview signing is not configured' })
    const token = await createPreviewToken(env.PREVIEW_SECRET, organizationId)
    previewUrl = `${publicPath}?${PREVIEW_TOKEN_QUERY}=${encodeURIComponent(token)}`
  }

  return {
    ...record,
    admin_edit_url: adminEditUrl,
    edit_url: adminEditUrl,
    public_path: publicPath,
    public_url: publicUrl,
    preview_url: previewUrl,
  }
}

const ARTICLE_SITE_COLUMNS = `o.slug AS editor_slug, o.subdomain AS editor_subdomain, o.name AS editor_name,
  o.theme_id AS editor_theme,
  CASE WHEN ${publicTenantVisibilitySql('o', false)} THEN
    (SELECT d.domain FROM organization_domains d WHERE d.organization_id = o.id AND d.role = 'canonical' AND d.status = 'active')
  END AS editor_domain`

type ArticleSite = { editor_slug: string; editor_subdomain: string | null; editor_name: string; editor_theme: string | null; editor_domain: string | null }

function articleSiteContext(site: ArticleSite, env?: CloudflareEnv): ContentReviewContext | undefined {
  if (!env) throw new Error('CloudflareEnv is required to resolve tenant organization context')
  if (!site.editor_subdomain) return undefined
  return { orgSlug: site.editor_slug, publicOrigin: site.editor_domain ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '',
    freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: site.editor_subdomain,
    canonicalDomain: site.editor_domain,
  }) || null : null }
}

async function resolveTenantContext(db: DbClient, organizationId: string, env?: CloudflareEnv) {
  const site = await queryFirst<ArticleSite>(db, `SELECT ${ARTICLE_SITE_COLUMNS} FROM organization o WHERE o.id = ?`, [organizationId])
  if (!site) return undefined
  return articleSiteContext(site, env)
}

function validateBlogCommon(input: Partial<PlatformBlogCreateInput>, operation: 'create' | 'update') {
  const writable = new Set<string>([...BLOG_UPDATE_MUTATION_FIELDS, ...(operation === 'create' ? [] : ['updated_at', ...BLOG_UPDATE_ONLY_FIELDS])])
  const unknown = Object.keys(input).find(field => !writable.has(field))
  if (unknown) badRequest(unknown + ' is not writable through article ' + operation)
  if ('visibility' in input && input.visibility !== undefined && !['listed', 'unlisted'].includes(String(input.visibility))) badRequest('visibility must be listed or unlisted')
  if (input.title !== undefined) assertStringLength(input.title, BLOG_TITLE_MAX, 'title')
  // A form with the field emptied has none.
  if (input.excerpt === '') input.excerpt = null
  if (input.seo_keywords === '') input.seo_keywords = null
  if (input.excerpt !== undefined) assertStringLength(input.excerpt ?? null, BLOG_EXCERPT_MAX, 'excerpt')
  if (input.seo_keywords !== undefined) assertStringLength(input.seo_keywords ?? null, BLOG_SEO_KEYWORDS_MAX, 'seo_keywords')
}

/**
 * The order every article collection is read in, public and in the dashboard:
 * the order its owner set, and among articles never placed (a new one, or a
 * collection nobody has ordered) newest first.
 */
const ARTICLE_ORDER_SQL = (alias: string) => `${alias}.sort_order, ${alias}.published_at IS NULL, ${alias}.published_at DESC, ${alias}.created_at DESC, ${alias}.id DESC`

const articleSchedule = "json_extract(p.metadata_json, '$.publication_schedule')"

export function recentArticleCardsQuery(organization: string | { sql: string }): BatchQuery {
  return {
    query: `SELECT p.id, p.title, p.status, ${articleSchedule} AS schedule, p.published_at, ${ARTICLE_CATEGORY_SELECT}, ${COVER_SELECT}, count(*) OVER () AS total
      FROM content_documents p ${articleCategoryJoinSql('p')} ${coverJoinSql('p')}
      WHERE p.kind = 'article' AND p.row_role = 'root' AND p.organization_id = ${typeof organization === 'string' ? '?' : organization.sql}
      ORDER BY ${ARTICLE_ORDER_SQL('p')} LIMIT 3`,
    params: typeof organization === 'string' ? [organization] : [],
  }
}

export function recentArticleCards(rows: unknown[]) {
  return (rows as (ApiRecord & { total: number })[]).map(row => attachArticleCategory(attachCoverMedia(withPublicationSchedule(row))))
}

export function publicArticleCollectionQueries(organizationId: string, collection: ArticleCollection, locale: string): BatchQuery[] {
  return [
    sourceLocaleQuery(organizationId),
    publishedTranslatedLocalesQuery(organizationId),
    { query: `
      SELECT
        root.id, p.title, root.slug, p.summary AS excerpt, (root.metadata_json ->> '$.collection') AS collection,
        ${ARTICLE_CATEGORY_SELECT}, p.seo_keywords,
        root.published_at, p.updated_at, root.sort_order, ${COVER_SELECT}
      FROM content_documents root
      JOIN content_documents p ON ${documentOfRootSql('p', 'root')} AND p.locale = ?
      ${coverJoinSql('p')}
      ${articleCategoryJoinSql('root')}
      WHERE root.kind = 'article' AND root.row_role = 'root' AND root.status = 'published' AND root.organization_id = ? AND root.visibility = 'listed'
        AND (root.metadata_json ->> '$.collection') = ?
      ORDER BY ${ARTICLE_ORDER_SQL('root')}
      LIMIT 200
    `, params: [locale, organizationId, collection] },
    publicArticleCategoriesQuery(organizationId, collection),
    pageRepresentationQuery({ path: ARTICLE_COLLECTIONS[collection].pathPrefix, locale, preview: false }, organizationId),
    publicLocalizationsQuery(organizationId, locale),
  ]
}

/**
 * What a public collection page reads about its collection, in one language and
 * one D1 round trip: the published, listed articles (what list_blog_posts
 * returns, in the same order), the page the site publishes at the index path, if
 * any, the categories, and the languages the index is read in. A translated
 * article is read through its representation, so slug and title are the
 * representation's own; `id` is always the article's, the id MCP and the
 * dashboard name it by.
 */
export async function readPublicArticleCollection(db: DbClient, env: CloudflareEnv, organizationId: string, collection: ArticleCollection, locale: string) {
  assertExactCanonicalLocale(locale)
  const sourcePath = ARTICLE_COLLECTIONS[collection].pathPrefix
  const [sourceRows, publishedRows, postRows, categoryRows, indexRows, localizationRows] = await executeBatch(db,
    publicArticleCollectionQueries(organizationId, collection, locale), { operation: 'Read public article collection' })
  const source = sourceLocaleFromRows(organizationId, sourceRows!.results)
  const published = (publishedRows!.results as { locale: string }[]).map(row => row.locale)
  // A language the site has not published is not readable, here or anywhere public.
  if (locale !== source.locale && !(platformLocale(locale) && published.includes(locale))) {
    throw new HTTPError({ statusCode: 404, statusMessage: 'Localized route was not found' })
  }
  const localizations = indexStoredPublicLocalizations(localizationRows!.results as StoredPublicLocalizationRow[], ['article_category'])
  const posts = (postRows!.results as ApiRecord[]).map(row => attachArticleCategory(attachCoverMedia(row)))
  const categories = publicArticleCategories(categoryRows!.results)
  const page = indexRows!.results[0] as { title: string; summary: string | null } | undefined
  return {
    posts: localizedArticleCategories(posts, localizations),
    index: page ? { title: page.title, summary: page.summary } : null,
    categories: localizedCategoryList(categories, localizations),
    // Every language the site publishes reads the index at its locale prefix.
    locale_representations: await listPublicLocaleRepresentations(env, db, { organizationId, sourcePath, publishedLocaleRoute: true, publishedLocales: published, sourceLocale: source }),
  }
}

/**
 * Sets the order a collection is read in. It is chosen whole — every article
 * in the collection named once, drafts included, like a menu's collections: a
 * partial order would leave the unnamed articles wherever they were, which is
 * not an order anyone picked. Positions start at 1, so an article written
 * after the order was set (sort_order 0) leads until it is placed. Reordering
 * is not an edit to any article, so no article's updated_at — its published
 * "modified" date — moves.
 */
/**
 * The collection's whole order in one statement, applied only while its articles are
 * exactly these: an article added, deleted or moved since fails the batch it is in.
 * Positions come from the JSON array, which keeps the bind count constant however long
 * the collection is.
 */
function articleOrderQueries(organizationId: string, collection: ArticleCollection, postIds: string[]): BatchQuery[] {
  const order = JSON.stringify(postIds)
  const inCollection = `organization_id = ? AND kind = 'article' AND row_role = 'root' AND (metadata_json ->> '$.collection') = ?`
  return [
    // A failed check clears a required timestamp, so the whole batch rolls back.
    { query: `UPDATE content_documents SET updated_at = NULL WHERE id = (SELECT value FROM json_each(?) LIMIT 1) AND (
        (SELECT COUNT(*) FROM content_documents WHERE ${inCollection}) <> json_array_length(?)
        OR (SELECT COUNT(*) FROM content_documents d JOIN json_each(?) j ON j.value = d.id
             WHERE d.organization_id = ? AND d.kind = 'article' AND d.row_role = 'root' AND (d.metadata_json ->> '$.collection') = ?) <> json_array_length(?))`,
      params: [order, organizationId, collection, order, order, organizationId, collection, order] },
    { query: `UPDATE content_documents SET sort_order = (SELECT j.key + 1 FROM json_each(?) j WHERE j.value = content_documents.id) WHERE ${inCollection}`,
      params: [order, organizationId, collection] },
    publicResourceCacheInvalidationQuery(organizationId, 'articles-reordered'),
  ]
}

export async function reorderArticles(db: DbClient, organizationId: string, collection: ArticleCollection, postIds: string[]) {
  const existing = await queryAll<{ id: string }>(db, `SELECT id FROM content_documents
    WHERE kind = 'article' AND row_role = 'root' AND organization_id = ? AND (metadata_json ->> '$.collection') = ?`, [organizationId, collection])
  const intended = new Set(postIds)
  if (intended.size !== postIds.length || intended.size !== existing.length || existing.some(row => !intended.has(row.id))) {
    badRequest(`post_ids must list every ${collection} article exactly once`)
  }
  try {
    await executeBatch(db, articleOrderQueries(organizationId, collection, postIds))
  } catch (error) {
    if (/NOT NULL constraint failed: content_documents\.updated_at/.test(String(error))) {
      throw new HTTPError({ statusCode: 409, statusMessage: `The ${collection} changed while it was being reordered; reload and try again`, cause: error })
    }
    throw error
  }
}

export interface SiteAuthor {
  id: string
  name: string
  image: string | null
}

export function articleAuthorJoinSql(alias: 'p') {
  return `LEFT JOIN site_authors a ON a.id = ${alias}.site_author_id AND a.organization_id = ${alias}.organization_id`
}

function articleAuthor(row: ApiRecord) {
  return row.site_author_id && row.author_name
    ? { id: row.site_author_id, name: row.author_name, image: row.author_image ?? null }
    : null
}

export function siteAuthorsQuery(organizationId: string | { sql: string }): BatchQuery {
  return {
    query: `SELECT id, name, image FROM site_authors
      WHERE organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
      ORDER BY name COLLATE NOCASE, id`,
    params: typeof organizationId === 'string' ? [organizationId] : [],
  }
}

export function listSiteAuthors(db: DbClient, organizationId: string) {
  const { query, params } = siteAuthorsQuery(organizationId)
  return queryAll<SiteAuthor>(db, query, params)
}

export async function createSiteAuthor(db: DbClient, organizationId: string, value: unknown): Promise<SiteAuthor> {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) badRequest('Author name must be 1 to 200 characters')
  const author = { id: crypto.randomUUID(), name: value.trim(), image: null }
  await executeBatch(db, [{ query: 'INSERT INTO site_authors (id, organization_id, name) VALUES (?, ?, ?)', params: [author.id, organizationId, author.name] }])
  return author
}

async function validateSiteAuthor(db: DbClient, organizationId: string, id: string | null | undefined) {
  if (id == null) return
  if (typeof id !== 'string' || !id || !await queryFirst(db, 'SELECT id FROM site_authors WHERE id = ? AND organization_id = ?', [id, organizationId])) {
    badRequest('Choose an author from this site or select No author')
  }
}

function blogListQuery(organizationId: string | { sql: string }, status: string | null | undefined, window: { limit: number; offset: number }, collection: ArticleCollection | null): BatchQuery {
  if (status && !['draft', 'published', 'scheduled'].includes(status)) badRequest('status must be draft, published or scheduled')
  const rowStatus = status === 'scheduled' ? 'draft' : status
  const scheduleStatus = "json_extract(p.metadata_json, '$.publication_schedule.status')"
  const scheduleFilter = status === 'scheduled' ? `AND ${scheduleStatus} = 'scheduled'`
    : status === 'draft' ? `AND ${scheduleStatus} IS NOT 'scheduled'` : ''
  return { query: `SELECT
      p.id, p.title, p.slug, p.summary AS excerpt, (p.metadata_json ->> '$.collection') AS collection, ${ARTICLE_CATEGORY_SELECT}, p.status, ${articleSchedule} AS schedule, p.visibility,
      p.seo_keywords, p.sort_order,
      ${COVER_SELECT},
      p.site_author_id, a.name AS author_name, a.image AS author_image,
      p.published_at, p.created_at, p.updated_at
    FROM content_documents p
    ${articleAuthorJoinSql('p')}
    ${coverJoinSql('p')}
    ${articleCategoryJoinSql('p')}
    WHERE p.kind = 'article' AND p.row_role = 'root' AND p.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
      ${rowStatus ? 'AND p.status = ?' : ''} ${scheduleFilter}
      ${collection ? "AND (p.metadata_json ->> '$.collection') = ?" : ''}
    ORDER BY ${ARTICLE_ORDER_SQL('p')} LIMIT ? OFFSET ?`, params: [...(typeof organizationId === 'string' ? [organizationId] : []), ...(rowStatus ? [rowStatus] : []), ...(collection ? [collection] : []), window.limit + 1, window.offset] }
}

export function prepareBlogList(organizationId: string | { sql: string }, status: string | null | undefined, window: { limit: number; offset: number }, collection: ArticleCollection | null) {
  return {
    queries: [blogListQuery(organizationId, status, window, collection)],
    read([listed]: D1Result[], resource: { resource: string }) {
      const rows = listed!.results as ApiRecord[]
      const posts = rows.slice(0, window.limit).map(record => attachArticleCategory(attachCoverMedia(withPublicationSchedule(record))))
      return { posts, page_info: mcpPageInfo(window, posts.length, rows.length > window.limit, resource) }
    },
  }
}

export async function listBlogPosts(
  db: DbClient, organizationId: string, status: string | null | undefined, env: CloudflareEnv | undefined,
  window: { limit: number; offset: number }, resource: { resource: string }, collection: ArticleCollection | null = null,
): Promise<{ posts: ApiRecord[]; page_info: McpPageInfo }> {
  const { query, params } = blogListQuery(organizationId, status, window, collection)
  const rows = await queryAll<ApiRecord>(db, query, params)
  const page = rows.slice(0, window.limit)
  const context = await resolveTenantContext(db, organizationId, env)
  const posts = await Promise.all(page.map((record) => {
    const slug = typeof record.slug === 'string' ? record.slug : ''
    const publicPath = slug ? tenantBlogPostPath(slug, articleCollectionOf(record.collection)) : null
    const withAuthor = {
      ...withPublicationSchedule(record),
      author: articleAuthor(record),
    }
    return contentReviewUrls(attachArticleCategory(attachCoverMedia(attachPublished(withAuthor, record.status === 'published'))), publicPath, organizationId, context, env)
  }))
  return { posts, page_info: mcpPageInfo(window, page.length, rows.length > window.limit, resource) }
}

const articleDocumentId = { sql: '(SELECT COALESCE(by_id, by_slug) FROM article_ref WHERE by_id IS NULL OR by_slug IS NULL OR by_id = by_slug)' }

export function prepareBlogPost(identifier: string, organization: string | { sql: string }) {
  const identity = articleIdentityQuery(identifier, organization)
  const documentId = articleDocumentId
  const queries = [
    identity,
    ...[
      { query: `SELECT p.id, p.title, p.slug, p.summary AS excerpt, (p.metadata_json ->> '$.collection') AS collection,
        ${ARTICLE_CATEGORY_SELECT}, p.status, ${articleSchedule} AS schedule, p.visibility, p.first_published_at, p.seo_keywords, p.sort_order, ${COVER_SELECT},
        p.organization_id, p.kind, p.row_role, p.root_id, p.locale, p.published_at, p.created_at, p.updated_at,
        p.site_author_id, a.name AS author_name, a.image AS author_image, ${ARTICLE_SITE_COLUMNS}
        FROM content_documents p JOIN organization o ON o.id = p.organization_id
        ${articleAuthorJoinSql('p')}
        ${coverJoinSql('p')} ${articleCategoryJoinSql('p')}
        WHERE p.id = ${documentId.sql}` },
      contentBlocksQuery(documentId),
      contentBlockMediaQuery(documentId),
    ].map(statement => ({ query: `WITH article_ref AS (${identity.query}) ${statement.query}`, params: identity.params })),
  ]
  return { queries, read, snapshot: readBlogSnapshot }

  async function read(rows: D1Result[], env?: CloudflareEnv) {
    const { article, document, rawBlocks, blocks } = readBlogSnapshot(rows)
    const { organization_id, kind: _kind, row_role: _rowRole, root_id: _rootId, locale: _locale, editor_slug, editor_subdomain,
      editor_name, editor_theme, editor_domain, ...post } = article
    const context = articleSiteContext({ editor_slug, editor_subdomain, editor_name, editor_theme, editor_domain }, env)
    const surface = resolvePublicSite({ themeId: editor_theme }).slug
    return {
      ...await contentReviewUrls(attachArticleCategory(attachCoverMedia(attachPublished(withPublicationSchedule(post), post.status === 'published'))),
        typeof post.slug === 'string' && post.slug ? tenantBlogPostPath(post.slug, articleCollectionOf(post.collection)) : null, String(organization_id), context, env),
      author: articleAuthor(post),
      get body() { return renderContentBlocksToMarkdown(rawBlocks) },
      content_document: { document, blocks },
      editor_surface: surface,
      editor_organization_name: editor_name,
    }
  }
}

function readBlogSnapshot([found, articles, blocks, placements]: D1Result[]) {
  const id = articleId(found!.results[0] as ArticleIdentity)
  const article = articles!.results[0] as ApiRecord & ArticleSite | undefined
  if (!article) return notFound('Post not found')
  const { organization_id, kind, row_role, root_id, locale, created_at, updated_at } = article
  const document = { id, organization_id, kind, row_role, root_id, locale, created_at, updated_at } as ContentDocumentRow
  const rawBlocks = blocks!.results as ContentBlockRow[]
  return { article, document, rawBlocks,
    blocks: contentBlocksWithMedia(rawBlocks.map(formatBlockOutline), placements!.results as Parameters<typeof contentBlocksWithMedia>[1]) }
}

export async function getBlogPost(db: DbClient, postIdOrSlug: string, organizationId: string, env?: CloudflareEnv) {
  const editor = prepareBlogPost(postIdOrSlug, organizationId)
  return editor.read(await executeBatch(db, editor.queries, { operation: 'Read an article and its editor' }), env)
}

/** `translation` is the language of a translated article, null for the article itself. */
function publishedArticleQuery(organizationId: string, collection: ArticleCollection, slug: string, translation: string | null, previewAuthorized: boolean): BatchQuery {
  return { query: `
    SELECT
      d.id, p.id AS article_id, d.title, p.slug, d.summary AS excerpt, ${ARTICLE_CATEGORY_SELECT}, d.seo_keywords, p.visibility,
      p.published_at, p.created_at, d.updated_at,
      p.site_author_id, a.name AS author_name, a.image AS author_image,
      ${COVER_SELECT}
    FROM content_documents p
    JOIN content_documents d ON ${translation
      ? "d.root_id = p.id AND d.row_role = 'representation' AND d.organization_id = p.organization_id AND d.locale = ?"
      : 'd.id = p.id'}
    ${articleAuthorJoinSql('p')}
    ${coverJoinSql('p')}
    ${articleCategoryJoinSql('p')}
    WHERE p.kind = 'article' AND p.row_role = 'root' AND p.slug = ? AND p.organization_id = ? AND (p.metadata_json ->> '$.collection') = ?
      ${previewAuthorized ? "AND p.status IN ('draft', 'published')" : "AND p.status = 'published'"}
    LIMIT 1
  `, params: [...(translation ? [translation] : []), slug, organizationId, collection] }
}

/** What an article's page reads, once its document is known by id: `id` is the document read, `articleId` its article's root, `faqSources` what its FAQ blocks list. */
export function publishedArticleQueries(organizationId: string, collection: ArticleCollection, slug: string, locale: string, sourceLocale: string, article: { id: string; articleId: string; faqSources: FaqBlockSource[] } | null): BatchQuery[] {
  const published = publishedArticleQuery(organizationId, collection, slug, locale === sourceLocale ? null : locale, false)
  return !article ? [published] : [
    published,
    ...collection === 'docs' ? [mcpDocumentationScopeQuery(article.id)] : [],
    contentDocumentQuery(article.id), contentBlocksQuery(article.id), contentBlockMediaQuery(article.id),
    ...preparePublicSocialMedia(organizationId, 'content_document', [article.id]).queries,
    publicDocumentLocaleQuery(organizationId, article.articleId),
    ...article.faqSources.map(source => faqBlockQaQuery(organizationId, tenantBlogPostPath(slug, collection), source, locale)),
  ]
}

/**
 * One published article of a collection, by slug, in the locale asked for —
 * the read behind every article page on every site. An article is found
 * only in its own collection, so a doc is not also served under /blog.
 */
export async function getPublishedBlogPost(
  db: DbClient,
  organizationId: string,
  collection: ArticleCollection,
  slug: string,
  locale: string,
  env: CloudflareEnv,
  previewAuthorized = false,
) {
  const sourceLocale = await getPersistedSourceLocale(db, organizationId)
  const localizations = locale === sourceLocale.locale ? null
    : await loadExactPublicLocalizations(env, db, organizationId, locale, { sourceLocale, resourceTypes: ['article_category', 'media_asset'] })
  const { query, params } = publishedArticleQuery(organizationId, collection, slug, localizations ? locale : null, previewAuthorized)
  const post = await queryFirst<ApiRecord & { id: string; article_id: string }>(db, query, params)
  if (!post) return null

  const { article_id, site_author_id: _siteAuthorId, author_name: _authorName, author_image: _authorImage, ...postRecord } = attachCoverMedia(post)
  const article = attachArticleCategory(postRecord)
  const sourcePath = tenantBlogPostPath(slug, collection)
  const [outlineBlocks, social, locale_representations] = await Promise.all([
    getContentBlocksForDocument(db, post.id),
    loadPublicSocialMedia(db, organizationId, 'content_document', [post.id]),
    listPublicLocaleRepresentations(env, db, { organizationId, sourcePath, documentId: article_id, sourceLocale }),
  ])
  if (!outlineBlocks) throw new HTTPError({ statusCode: 500, statusMessage: 'Article content is unavailable' })
  const blocks = await attachPageQa(db, organizationId, sourcePath, outlineBlocks, localizations ? locale : undefined)
  const socialMedia = social.get(post.id)
  const media = socialMedia?.media ?? []
  return {
    ...(localizations ? localizedArticleCategories([article], localizations)[0]! : article),
    author: articleAuthor(post),
    blocks: localizations ? blocks.map(block => ({ ...block,
      media: projectLocalizedMediaAlt(block.media.map(item => ({ ...item, alt_text: item.alt_text ?? null })), localizations),
    })) : blocks,
    media: localizations ? projectLocalizedMediaAlt(media, localizations) : media,
    social_image: socialMedia?.social_image ?? null,
    locale_representations,
  }
}

/**
 * Creates an article as a draft. The idempotency key makes a repeat of the
 * same request return the article it made; a different request under the key
 * is refused with that article and its revision; a deleted one is gone.
 */
export async function createBlogPost(
  db: D1Database,
  actorId: string,
  input: PlatformBlogCreateInput & { idempotency_key?: string },
  scope: BlogScope = {},
  env?: CloudflareEnv,
) {
  const { idempotency_key: rawKey, ...article } = input
  const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : ''
  if (!idempotencyKey || idempotencyKey.length > 200) badRequest('idempotency_key must be 1 to 200 characters')
  if (!article.title?.trim()) badRequest('title is required')
  const organizationId = scope.organization_id
  if (!organizationId) badRequest('organization_id is required')
  if (!env?.PREVIEW_SECRET) throw new HTTPError({ statusCode: 500, statusMessage: 'Article preview signing is not configured' })
  await loadOrganizationSite(db, organizationId)
  const requestHash = await creationRequestHash(article)
  const dedupeKey = creationDedupeKey('article', organizationId, idempotencyKey)
  const replay = async () => {
    const record = await readCreationRecord(db, dedupeKey)
    if (!record) return null
    const existing = await queryFirst<{ id: string; updated_at: string }>(db, "SELECT id, updated_at FROM content_documents WHERE id = ? AND kind = 'article' AND row_role = 'root'", [record.entityId])
    if (!existing) throw new HTTPError({ statusCode: 410, statusMessage: 'The article this idempotency_key created has been deleted; it is not created again' })
    if (record.requestHash !== requestHash) throw new HTTPError({ statusCode: 409, statusMessage: 'This idempotency_key was already used for a different article', data: { code: 'ARTICLE_ALREADY_CREATED', ...existing } })
    await refreshSocialCard({ db, env, owner: { owner_type: 'content_document', owner_id: record.entityId }, actorId })
    const result = await createdArticleResult(db, record.entityId, organizationId, env)
    if (result.post.status === 'scheduled') await refreshPublicationWake(env, organizationId)
    return result
  }
  const earlier = await replay()
  if (earlier) return earlier
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  let collection: ArticleCollection
  let customSlug: string | null
  let canonicalBlocks: NormalizedEditorBlock[]
  let additionalQueriesAfter: BatchQuery[]
  // Only preparation can prove no mutation; a failed write, replay or card read stays unconfirmed.
  try {
    validateBlogCommon(article, 'create')
    await validateSiteAuthor(db, organizationId, article.site_author_id)
    collection = articleCollectionOf(article.collection)
    customSlug = typeof article.slug === 'string' && article.slug.trim() ? normalizeBlogSlug(article.slug) : null
    if (!Array.isArray(article.blocks)) badRequest('blocks are required')
    const prepared = await prepareTenantBlogContentBlocks(db, article.blocks, organizationId, now)
    canonicalBlocks = prepared.blocks
    additionalQueriesAfter = [
      ...(article.category_id === undefined ? [] : [await articleCategoryMembershipQuery(db, { organizationId, articleId: id, collection, categoryId: article.category_id })]),
      ...prepared.placementQueries,
      ...await documentCoverQueries(db, { organizationId, documentId: id, assetId: article.cover_asset_id, now }),
      organizationEventQuery({ organizationId, actorId, eventType: 'article.created', entityType: 'article', entityId: id,
        metadata: { request_hash: requestHash, evidence_basis: 'persisted_change', public_visibility: 'unverified' }, dedupeKey }),
    ]
  } catch (error) {
    if (HTTPError.isError(error)) throw new HTTPError({ cause: error, body: error.body,
      data: { ...(typeof error.data === 'object' && error.data !== null && !Array.isArray(error.data) ? error.data : {}), mutation_applied: false } })
    throw error
  }
  const publishedAt = article.published_at == null ? null : publicationInstant(article.published_at)
  const scheduling = publishedAt !== null && Date.parse(publishedAt) > Date.parse(now)
  if (scheduling) {
    requireFuturePublication(publishedAt)
    if (!article.category_id) badRequest('Choose a category before scheduling (category_id)')
    if (!hasArticleBody(canonicalBlocks)) badRequest('Add content before scheduling the article')
  }
  const slugBase = customSlug ?? normalizeSlugFromTitle(article.title, 'post')
  const canonicalBody = renderCanonicalBlogBody(canonicalBlocks)

  const slugAttempts = customSlug ? 1 : MAX_SLUG_ATTEMPTS
  for (let attempt = 0; attempt < slugAttempts; attempt++) {
    const slug = attempt === 0 ? slugBase : `${slugBase}-${randomSlugSuffix()}`
    try {
      await createContentDocumentWithBlocks(db, {
        id, rowRole: 'root', locale: await getSourceLocale(db, organizationId), kind: 'article', organizationId,
        title: article.title, slug, summary: article.excerpt ?? null, status: 'draft', visibility: article.visibility ?? 'listed',
        createdBy: actorId, updatedBy: actorId, site_author_id: article.site_author_id, seoKeywords: article.seo_keywords,
        publishedAt, metadata: { collection, ...(scheduling ? { publication_schedule: { status: 'scheduled', actor_user_id: actorId } } : {}) },
      }, canonicalBlocks, { bodyMarkdown: canonicalBody, additionalQueriesAfter })
      if (scheduling) await refreshPublicationWake(env, organizationId)
      await refreshSocialCard({ db, env, owner: { owner_type: 'content_document', owner_id: id }, actorId })
      return await createdArticleResult(db, id, organizationId, env)
    } catch (err) {
      if (/UNIQUE constraint failed: activity_entries\.dedupe_key/.test(String(err))) {
        const concurrent = await replay()
        if (concurrent) return concurrent
      }
      if (customSlug && isUniqueConstraintError(err)) throw new HTTPError({ statusCode: 409, statusMessage: 'slug is already in use', data: { code: 'SLUG_IN_USE', field: 'slug', mutation_applied: false } })
      if (isUniqueConstraintError(err) && attempt < slugAttempts - 1) continue
      throw err
    }
  }

  throw new HTTPError({ statusCode: 500, statusMessage: 'Failed to create post' })
}

async function createdArticleResult(db: DbClient, id: string, organizationId: string, env: CloudflareEnv) {
  const post = await getBlogPost(db, id, organizationId, env)
  return {
    success: true,
    id,
    slug: post.slug,
    published_at: post.published_at,
    admin_edit_url: post.admin_edit_url,
    edit_url: post.edit_url,
    public_path: post.public_path,
    public_url: post.public_url,
    preview_url: post.preview_url,
    post,
  }
}

/**
 * Publishes a draft article. Publishing one that is already published changes
 * nothing — not its date, not its announcement — and says so.
 */
export async function updateBlogLifecycle(
  db: D1Database,
  postIdOrSlug: string,
  input: PlatformBlogLifecycleInput,
  organizationId: string,
  actorId: string | null,
): Promise<PlatformBlogLifecycleState> {
  if (actorId !== null && (typeof actorId !== 'string' || !actorId.trim())) badRequest('actorId must identify the authenticated actor or explicitly be null')
  if (!input.updated_at?.trim()) badRequest('updated_at is required')
  const plan = prepareBlogPost(postIdOrSlug, organizationId)
  const snapshot = plan.snapshot(await executeBatch(db, plan.queries, { operation: 'Read the article being published' }))
  const source = snapshot.article
  if (source.status === 'published') return { id: source.id, status: 'published', published_at: source.published_at, updated_at: source.updated_at, changed: false }
  const pending = publicationSchedule(source.schedule as string | null, source.published_at)?.status === 'scheduled'
  return publishArticle(db, snapshot, input.updated_at, actorId, pending ? null : source.published_at)
}

export async function publishScheduledArticle(env: CloudflareEnv, organizationId: string, id: string, publishedAt: string, actorId: string | null) {
  const plan = prepareBlogPost(id, organizationId)
  const snapshot = plan.snapshot(await executeBatch(env.DB, plan.queries, { operation: 'Read scheduled article' }))
  const { article } = snapshot
  if (article.published_at !== publishedAt || publicationSchedule(article.schedule as string | null, publishedAt)?.status !== 'scheduled') return
  await publishArticle(env.DB, snapshot, article.updated_at, actorId, publishedAt)
}

function articlePublishedEvent(organizationId: string, article: ApiRecord, actorId: string | null) {
  return organizationEventQuery({ organizationId, actorId, eventType: 'article.published', entityType: 'article', entityId: article.id,
    beforeState: { status: article.status, updated_at: article.updated_at },
    afterStateQuery: { query: "SELECT json_object('status', status, 'published_at', published_at, 'updated_at', updated_at) FROM content_documents WHERE id = ? AND organization_id = ?", params: [article.id, organizationId] },
    metadata: { evidence_basis: 'persisted_change', public_visibility: 'unverified' } })
}

async function publishArticle(db: D1Database, snapshot: ReturnType<typeof readBlogSnapshot>, expected: string, actorId: string | null, date: string | null): Promise<PlatformBlogLifecycleState> {
  const { article, document, blocks } = snapshot
  if (article.updated_at !== expected) throw new HTTPError({ statusCode: 409, statusMessage: 'Article was updated by another writer', data: { code: 'ARTICLE_CHANGED' } })
  if (!article.category_id) badRequest('Choose a category before publishing.')
  if (!hasArticleBody(blocks)) badRequest('Add content before publishing the article')
  const now = new Date().toISOString()
  const publishedAt = date ?? now
  const { updated_at } = await updateContentDocument(db, document, {
    updated_at: expected,
    changes: { status: 'published', published_at: publishedAt, first_published_at: article.first_published_at ?? now, updated_by: actorId,
      ...(publicationSchedule(article.schedule as string | null, article.published_at)?.status === 'scheduled' ? { metadata: { publication_schedule: { status: 'published' } } } : {}) },
    additionalQueriesBefore: [{
      query: `UPDATE content_documents SET updated_at = NULL WHERE id = ? AND NOT EXISTS
        (SELECT 1 FROM article_category_articles WHERE article_id = ?)`,
      params: [document.id, document.id],
    }],
    additionalQueriesAfter: [articlePublishedEvent(document.organization_id, article, actorId)],
  })
  return { id: document.id, status: 'published', published_at: publishedAt, updated_at, changed: true }
}

export async function updateBlogPost(
  db: D1Database, postIdOrSlug: string, input: PlatformBlogUpdateInput,
  organizationId: string, actorId: string | null, env?: CloudflareEnv, snapshot?: ReturnType<typeof readBlogSnapshot>,
) {
  if (actorId !== null && (typeof actorId !== 'string' || !actorId.trim())) badRequest('actorId must identify the authenticated actor or explicitly be null')
  if (![...BLOG_UPDATE_MUTATION_FIELDS, ...BLOG_UPDATE_ONLY_FIELDS].some(field => input[field] !== undefined)) badRequest('At least one blog mutation field is required')
  validateBlogCommon(input, 'update')
  if (input.status !== undefined && input.status !== 'published') badRequest('status takes published: a published article stays published')
  if (input.sort_order !== undefined && (!Number.isSafeInteger(input.sort_order) || input.sort_order < 0)) badRequest('sort_order must be a whole number from 0')
  if (!snapshot) {
    const plan = prepareBlogPost(postIdOrSlug, organizationId)
    snapshot = plan.snapshot(await executeBatch(db, plan.queries, { operation: 'Read the article being saved' }))
  }
  const { article: current, document, rawBlocks, blocks } = snapshot
  const postId = document.id
  if (document.organization_id !== organizationId || (postId !== postIdOrSlug && current.slug !== postIdOrSlug)) notFound('Post not found')
  await validateSiteAuthor(db, organizationId, input.site_author_id)
  if (input.slug === null) badRequest('slug cannot be blank')
  const nextSlug = input.slug !== undefined ? normalizeBlogSlug(input.slug, '') : current.slug
  if (!nextSlug) badRequest('slug cannot be blank')
  if (input.blocks !== undefined && !input.updated_at) badRequest('updated_at is required with blocks')
  if (input.status !== undefined && !input.updated_at) badRequest('updated_at is required with status')
  if (input.published_at !== undefined && !input.updated_at) badRequest('updated_at is required with published_at')
  if (input.updated_at !== undefined && input.updated_at !== current.updated_at) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'Content document was updated by another writer', data: { code: 'ARTICLE_CHANGED' } })
  }
  const effectiveCollection = articleCollectionOf(input.collection === undefined ? current.collection : input.collection)
  // Its category belongs to its collection, so moving an article to the other
  // collection names the category it goes into there.
  if (effectiveCollection !== articleCollectionOf(current.collection) && input.category_id === undefined) {
    badRequest(`Choose a category in ${ARTICLE_COLLECTIONS[effectiveCollection].label} before moving this article there.`)
  }
  const categoryMembership = input.category_id === undefined || input.category_id === current.category_id ? [] : [await articleCategoryMembershipQuery(db, { organizationId, articleId: postId, collection: effectiveCollection, categoryId: input.category_id })]
  const placementScope = { organizationId }
  const media = new Map(blocks.map(block => [block.id, block.media]))
  const normalizedBlocks = input.blocks === undefined ? undefined : await normalizeEditorContentBlocks(db, input.blocks, placementScope, media)
  const now = new Date().toISOString()
  const placementQueries = normalizedBlocks === undefined ? [] : contentBlockPlacementQueries(normalizedBlocks, placementScope, now, media)
  const coverQueries = await documentCoverQueries(db, { organizationId, documentId: postId, assetId: input.cover_asset_id, now, current: typeof current.cover_asset_id === 'string' ? current.cover_asset_id : null })
  let blocksChanged = false
  if (normalizedBlocks !== undefined) {
    const [existingHash, requestedHash] = await Promise.all([
      creationRequestHash(rawBlocks.map(block => ({ id: block.id, source_block_id: block.source_block_id,
        parent_block_id: block.parent_block_id, type: block.type, level: block.level, data: JSON.parse(block.data_json) }))),
      creationRequestHash(normalizedBlocks.map(block => ({ id: block.id, source_block_id: block.source_block_id ?? null,
        parent_block_id: block.parent_block_id ?? null, type: block.type, level: block.level ?? null, data: block.data }))),
    ])
    blocksChanged = existingHash !== requestedHash || placementQueries.length > 0
  }
  const metadata: Record<string, unknown> = {}
  const changes: ContentDocumentChanges = { metadata }
  const changedFields: Array<keyof PlatformBlogUpdateInput> = []
  if (input.title !== undefined) {
    if (!input.title.trim()) badRequest('title cannot be blank')
    if (input.title !== current.title) { changes.title = input.title; changedFields.push('title') }
  }
  if (nextSlug !== current.slug) { changes.slug = nextSlug; changedFields.push('slug') }
  for (const field of ['seo_keywords', 'visibility'] as const) {
    if (input[field] !== undefined && input[field] !== current[field]) { changes[field] = input[field]; changedFields.push(field) }
  }
  if (input.excerpt !== undefined && input.excerpt !== current.excerpt) { changes.summary = input.excerpt; changedFields.push('excerpt') }
  if (effectiveCollection !== articleCollectionOf(current.collection)) { metadata.collection = effectiveCollection; changedFields.push('collection') }
  if (input.category_id !== undefined && input.category_id !== current.category_id) changedFields.push('category_id')
  if (input.site_author_id !== undefined && input.site_author_id !== current.site_author_id) {
    changes.site_author_id = input.site_author_id
    changedFields.push('site_author_id')
  }
  if (blocksChanged) changedFields.push('blocks')
  if (coverQueries.length) changedFields.push('cover_asset_id')
  const schedule = publicationSchedule(current.schedule as string | null, current.published_at)
  const pending = schedule?.status === 'scheduled'
  const publishedAt = input.published_at === undefined
    ? pending && input.status === 'published' ? null : current.published_at as string | null
    : input.published_at === null ? null : publicationInstant(input.published_at)
  const publicationRequested = input.published_at !== undefined || input.status !== undefined
  const scheduling = publicationRequested && publishedAt !== null && publishedAt > now
  const publishing = current.status === 'draft' && !scheduling && (input.status === 'published' || pending && input.published_at != null)
  if (publicationRequested && pending && !publishing && Date.parse(current.published_at) <= Date.parse(now)) publicationInProgress()
  if (scheduling) {
    if (current.status === 'published') badRequest('Only a draft can take a future publication date. A published article stays live.')
    requireFuturePublication(publishedAt)
    if (!env) throw new Error('Scheduling requires the business alarm')
  }
  if ((publishing || scheduling) && !(input.category_id ?? current.category_id)) badRequest('Choose a category before publishing (category_id)')
  if ((publishing || scheduling) && !hasArticleBody(normalizedBlocks ?? blocks)) badRequest('Add content before publishing the article')
  const date = publishing ? publishedAt ?? now : current.status === 'published' ? publishedAt ?? current.published_at ?? now : publishedAt
  if (date !== current.published_at) {
    changes.published_at = date
    changedFields.push('published_at')
    if (!scheduling && schedule?.status === 'failed') metadata.publication_schedule = schedule
  }
  if (scheduling && (!pending || date !== current.published_at)) {
    changes.status = 'draft'
    metadata.publication_schedule = { status: 'scheduled', actor_user_id: actorId }
    changedFields.push('status')
  }
  if (publishing) {
    changes.status = 'published'
    changes.first_published_at = current.first_published_at ?? now
    if (pending) metadata.publication_schedule = { status: 'published' }
    changedFields.push('status')
  } else if (pending && publicationRequested && !scheduling) {
    metadata.publication_schedule = { status: 'cancelled', published_at: current.published_at }
    changedFields.push('status')
  }
  const publicationQueries: BatchQuery[] = publishing ? [
    articlePublishedEvent(organizationId, current, actorId),
  ] : []
  if (publishing || (current.status === 'published' && date !== current.published_at)) {
    publicationQueries.push(publicResourceCacheInvalidationQuery(organizationId, 'article-publication'))
  }
  let orderQueries: BatchQuery[] = []
  if (input.sort_order !== undefined) {
    const others = (await queryAll<{ id: string }>(db, `SELECT p.id FROM content_documents p
      WHERE p.kind = 'article' AND p.row_role = 'root' AND p.organization_id = ? AND (p.metadata_json ->> '$.collection') = ?
      ORDER BY ${ARTICLE_ORDER_SQL('p')}`, [organizationId, effectiveCollection])).map(row => row.id)
    const rest = others.filter(id => id !== postId)
    const placed = [...rest.slice(0, input.sort_order), postId, ...rest.slice(input.sort_order)]
    if (placed.some((id, index) => id !== others[index]) || placed.length !== others.length) {
      orderQueries = articleOrderQueries(organizationId, effectiveCollection, placed)
      changedFields.push('sort_order')
    }
  }
  const changed = changedFields.length > 0
  const pathChanged = nextSlug !== current.slug || effectiveCollection !== articleCollectionOf(current.collection)
  const routeQueries: BatchQuery[] = []
  if (pathChanged) {
    const oldArticlePath = tenantBlogPostPath(current.slug, articleCollectionOf(current.collection))
    const newArticlePath = tenantBlogPostPath(nextSlug, effectiveCollection)
    const representations = await queryAll<{ id: string; locale: string }>(db,
      "SELECT id, locale FROM content_documents WHERE organization_id = ? AND root_id = ? AND row_role = 'representation'",
      [organizationId, postId])
    // Translations are addressed by this article's slug, so they move with it.
    routeQueries.push(assertRepresentationCountQuery(postId, now, representations.length))
    if (current.status === 'published') {
      const pairs: SlugRenamePair[] = [
        { locale: document.locale, oldPath: oldArticlePath, newPath: newArticlePath },
        ...representations.map(rep => ({ locale: rep.locale, oldPath: localePath(oldArticlePath, rep.locale), newPath: localePath(newArticlePath, rep.locale) })),
      ]
      routeQueries.push(...prepareSlugRenameRedirects({ organizationId, pairs, now }))
    }
  }
  try {
    if (changed) {
      changes.updated_by = actorId
      await updateContentDocument(db, document, {
        updated_at: input.updated_at ?? document.updated_at, blocks: blocksChanged ? normalizedBlocks : undefined, changes,
        additionalQueriesAfter: [...placementQueries, ...coverQueries,
          ...(changedFields.includes('category_id') ? categoryMembership : []),
          ...routeQueries,
          ...publicationQueries,
          ...orderQueries,
          organizationEventQuery({ organizationId, actorId, eventType: 'article.updated', entityType: 'article', entityId: postId,
            beforeState: { updated_at: current.updated_at },
            metadata: { changed_fields: changedFields, evidence_basis: 'persisted_change', public_visibility: 'unverified' } })],
      })
    }
    if (env && (scheduling || changed && pending && publicationRequested)) {
      await refreshPublicationWake(env, organizationId)
    }
    const post = await getBlogPost(db, postId, organizationId, env)
    if (!changed && post.updated_at !== document.updated_at) {
      throw new HTTPError({ statusCode: 409, statusMessage: 'Content document was updated by another writer', data: { code: 'ARTICLE_CHANGED' } })
    }
    // Title, excerpt and cover are drawn on the card. An unchanged retry still
    // finishes a card refresh that may have failed after an earlier edit
    // committed, without another article revision.
    const cardInputChanged = input.title !== undefined || input.excerpt !== undefined || input.cover_asset_id !== undefined || normalizedBlocks !== undefined || pathChanged
    if (env && cardInputChanged) await refreshSocialCard({ db, env, owner: { owner_type: 'content_document', owner_id: postId }, actorId })
    // Its translations draw the source's cover.
    if (env && coverQueries.length) for (const owner of await socialCardRefreshOwnersForPlacement(db, { owner_type: 'content_document', owner_id: postId, slot: 'cover' })) {
      if (owner.owner_id !== postId) await refreshSocialCard({ db, env, owner, actorId })
    }
    return { success: true, changed, admin_edit_url: post.admin_edit_url, edit_url: post.edit_url,
      public_path: post.public_path, public_url: post.public_url, preview_url: post.preview_url, post }
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new HTTPError({ statusCode: 400, statusMessage: 'Slug already in use', data: { code: 'SLUG_IN_USE', field: 'slug' } })
    if (orderQueries.length && /NOT NULL constraint failed: content_documents\.updated_at/.test(String(error))) {
      throw new HTTPError({ statusCode: 409, statusMessage: `The ${effectiveCollection} changed while this article was being placed; reload and try again`, cause: error })
    }
    throw error
  }
}

export async function deleteBlogPost(db: D1Database, postIdOrSlug: string, organizationId: string) {
  const postId = await resolvePlatformContentId(db, postIdOrSlug, organizationId)
  const document = await getContentDocumentById(db, postId)
  if (!document) notFound('Document not found')
  await executeBatch(db, prepareContentDocumentDeletion({ documentId: document.id,
    organizationId: document.organization_id }))
  return { success: true }
}
