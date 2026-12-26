import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { ARTICLE_COLLECTIONS, collectionArticlePath, isArticleCollection } from '~/utils/article-collections'
import { tenantBlogPostPath } from '~/utils/tenant-blog-route'
import { executeBatch, presentProductSql, queryAll, withCte, type BatchQuery, type DbClient } from '~/server/db'
import { platformOrganizationQuery, type PlatformTenantIdentity } from '~/server/utils/platform-organization'
import { BATCH_VIEWER, conversationBookingDetailsSql } from '~/server/utils/member-access'
import { AIRBNB_SUPPORT_CONVERSATION_SQL, GUEST_NOTE_EVENT, SUBMISSION_EVENT, guestConversationMemberSql } from '~/server/domain/conversations'
import { bookingConversationOrRecordPath, guestConversationPath } from '~/shared/messages-contract'
import { roleMatchesSql, workspaceManagementRoles } from '~/utils/organization-access'
import { ALL_VERTICALS } from '~/utils/vertical-copy'
import type { DashboardOrganizationRow } from '~/server/utils/dashboard-context'
import { expandDeployedMcpDocumentationBlocks, MCP_TOOL_REFERENCE_DIRECTIVE, resolveMcpDocumentationBlocks } from '~/server/utils/mcp-documentation'
import {
  PLATFORM_KNOWLEDGE_FAQ_ENTRIES,
  PLATFORM_KNOWLEDGE_PAGE_ENTRIES,
  PLATFORM_KNOWLEDGE_ROUTE_ENTRIES,
  type PlatformKnowledgeResultType,
  type PlatformKnowledgeSurface,
} from '~/config/platform-knowledge'
import { EXPERIENCE_PRESENTATION, resolveProductPresentation } from '~/utils/product-presentation'
import { blogEditorPath, brandEditorPath, collectionEditorPath, locationEditorPath, pageEditorPath, postEditorPath, productEditorPath, qaEditorPath } from '~/server/utils/dashboard-links'
import type { PublicSearchTypeFilter } from '~/server/utils/platform-search-types'
import { renderContentBlocksForLlm } from '~/server/utils/platform-llm'
import { markdownToPlainText } from '~/utils/markdown'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { articleCategoryNameSql } from '~/server/utils/content/article-categories'

export type PublicSearchType = PlatformKnowledgeResultType

export interface PublicSearchResult {
  id: string
  type: PublicSearchType
  title: string
  path: string
  snippet: string
  surface: PlatformKnowledgeSurface
  section: string
  icon: string
  score: number
}

interface SearchOptions {
  limit?: number
  type?: PublicSearchTypeFilter
  surface?: Exclude<PlatformKnowledgeSurface, 'dashboard'>
  organizationId?: string | null
}

interface PlatformKnowledgeDocument {
  id: string
  type: PlatformKnowledgeResultType
  title: string
  path: string | (() => string)
  snippet: string
  section: string
  icon: string
  body: string
  surfaces: PlatformKnowledgeSurface[]
}

interface TenantBlogDocRow {
  id: string
  title: string
  slug: string
  excerpt: string | null
  category: string | null
  seo_keywords: string | null
  collection: string | null
}

interface ContentBlockBodyRow { id: string; type: string; position: number; level: number | null; data_json: string }
type SearchBlock = { type: string; position: number; level: number | null; data: Record<string, unknown>; media: [] }
type ScopedContentBlockRow = ContentBlockBodyRow & { kind: string; collection: string | null }

function readScopedBodies(rows: ScopedContentBlockRow[], organizationId: string, platformOrganizationId: string) {
  return renderBodiesByDocument(rows, (row, blocks) => expandDeployedMcpDocumentationBlocks(blocks, {
    organizationId, platformOrganizationId, kind: row.kind, collection: row.collection,
  }))
}

async function loadContentBodies(db: DbClient, organizationId: string) {
  const rows = await queryAll<ContentBlockBodyRow>(db, `
    SELECT cd.id, cb.type, cb.position, cb.level, cb.data_json
    FROM content_documents cd
    JOIN content_blocks cb ON cb.document_id = cd.id
    WHERE cd.row_role = 'root'
      AND cd.kind = 'article' AND cd.status = 'published' AND cd.visibility = 'listed'
      AND cd.organization_id = ?
    ORDER BY cd.id, cb.position
  `, [organizationId])
  return renderBodiesByDocument(rows, (row, blocks) => resolveMcpDocumentationBlocks(db, row.id, blocks))
}

async function renderBodiesByDocument<Row extends ContentBlockBodyRow>(rows: Row[], expand: (row: Row, blocks: SearchBlock[]) => Promise<SearchBlock[]>) {
  const documents = new Map<string, { row: Row; blocks: SearchBlock[] }>()
  for (const row of rows) {
    let document = documents.get(row.id)
    if (!document) {
      document = { row, blocks: [] }
      documents.set(row.id, document)
    }
    document.blocks.push({ type: row.type, position: row.position, level: row.level, data: JSON.parse(row.data_json) as Record<string, unknown>, media: [] })
  }
  return new Map(await Promise.all([...documents].map(async ([id, { row, blocks }]) => [id,
    markdownToPlainText(renderContentBlocksForLlm(await expand(row, blocks))),
  ] as const)))
}

function stripMarkdown(value: string | null | undefined) {
  return (value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/[*_#>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function truncateSnippet(value: string, maxLength = 180) {
  const text = stripMarkdown(value)
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength - 3).trimEnd()}...`
}

async function buildTenantBlogDocuments(db: DbClient, organizationId: string): Promise<PlatformKnowledgeDocument[]> {
  const [posts, contentBodies] = await Promise.all([queryAll<TenantBlogDocRow>(db, `
    SELECT d.id, d.title, d.slug, d.summary AS excerpt, ${articleCategoryNameSql('d.id')} AS category,
      d.metadata_json ->> '$.collection' AS collection, d.seo_keywords
    FROM content_documents d JOIN organization s ON s.id = d.organization_id
    WHERE d.kind = 'article' AND d.row_role = 'root' AND d.status = 'published' AND d.organization_id = ? AND d.visibility = 'listed' AND ${publicTenantVisibilitySql('s', false)}
    ORDER BY d.published_at DESC, d.updated_at DESC
  `, [organizationId]), loadContentBodies(db, organizationId)])

  return (posts ?? []).map((post) => {
    if (!isArticleCollection(post.collection)) throw new Error(`Article ${post.id} has no valid collection`)
    const collection = post.collection
    const canonicalBody = contentBodies.get(post.id) ?? ''
    const snippet = post.excerpt || canonicalBody || post.title
    const body = [
      post.title,
      post.category ?? '',
      post.seo_keywords ?? '',
      post.excerpt ?? '',
      canonicalBody,
    ].join('\n\n')
    return {
      id: `tenant-blog:${post.id}`,
      type: 'blog' as const,
      title: post.title,
      // Each template decides its blog prefix (/blog or /article); docs are at /docs.
      path: tenantBlogPostPath(post.slug, collection),
      snippet,
      section: post.category || ARTICLE_COLLECTIONS[collection].label,
      icon: 'newspaper',
      body,
      surfaces: ['tenant_blog' as const],
    }
  })
}

const SEARCH_ACCESS = roleMatchesSql(BATCH_VIEWER.role, workspaceManagementRoles)
const WORKSPACE_ORGANIZATION_ID = `(SELECT organization_id FROM viewer WHERE ${SEARCH_ACCESS} AND status = 'active' AND subdomain IS NOT NULL)`

// A skipped block contributes no text. Directive blocks still participate in
// validation, including when they have been disabled in the editor.
const SEARCHABLE_BLOCK = `(
  (cb.data_json ->> '$.status' IS NOT 'inactive' AND json_type(cb.data_json, '$.render_enabled') IS NOT 'false')
  OR (cb.type = 'markdown' AND cb.data_json ->> '$.markdown' = '${MCP_TOOL_REFERENCE_DIRECTIVE}')
)`

function joinWords(...parts: Array<string | null | undefined>) {
  return parts.map(part => (part ?? '').trim()).filter(Boolean).join('\n\n')
}

/**
 * Every record a member can open from a business's dashboard, one document
 * each, carrying the dashboard URL it opens at. Every read is scoped to the
 * authorized organization.
 *
 * Drafts, hidden rows and unpublished products are included: this is the
 * member's own search over their own things, not a public surface.
 */
function workspaceSearchStatements(terms: string[]): BatchQuery[] {
  // An exact phrase match also contains a query term. SQLite's ASCII lower()
  // agrees with the ranker on ASCII; send other text through NFKC in the Worker.
  // Use only fields whose searchable projection is known before rendering.
  function candidates(fields: string[], sections: string[]) {
    const sectionMatches = sections.some(section => terms.some(term => searchText(section).includes(term)))
    if (!terms.length || sectionMatches) return { sql: '', params: [] }
    const content = fields.map(field => `coalesce(${field}, '')`).join(' || char(10) || ')
    return {
      sql: `AND EXISTS (SELECT 1 FROM (SELECT ${content} AS text)
        WHERE length(CAST(text AS BLOB)) <> length(text)
          OR EXISTS (SELECT 1 FROM json_each(?) term WHERE instr(lower(text), term.value) > 0))`,
      params: [JSON.stringify(terms)],
    }
  }

  const productSections = [EXPERIENCE_PRESENTATION.collectionLabel, ...ALL_VERTICALS.map(productCollectionSection)]
  const products = candidates(['p.name', 'p.description'], productSections)
  const collections = candidates(['c.name', 'c.description'], productSections)
  const members = candidates(['u.name', 'u.email', 'm.role'], ['Team'])
  const media = candidates(['ma.file_name', 'ma.kind', 'ma.category', 'ma.id'], ['Photos'])
  const canReadThread = guestConversationMemberSql('r', 'm')
  const canReadBooking = `(r.kind = 'booking' AND b.id IS NOT NULL AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL('r')}
    AND ${conversationBookingDetailsSql('b', 'm.id', 'm.role')})`
  return [
    { query: `
      SELECT bl.id, bl.slug, bl.title, bl.description, bl.short_description, bl.address
      FROM business_locations bl
      WHERE bl.organization_id = ${WORKSPACE_ORGANIZATION_ID}
    ` },
    { query: `
      SELECT p.id, p.name, p.description,
        EXISTS (SELECT 1 FROM product_booking_configs b WHERE b.product_id = p.id AND b.organization_id = p.organization_id) AS bookable
      FROM products p
      JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
      WHERE ${presentProductSql('p')} AND p.organization_id = ${WORKSPACE_ORGANIZATION_ID} ${products.sql}
    `, params: products.params },
    { query: `
      SELECT c.id, c.name, c.description, c.location_id,
        (SELECT COUNT(*) FROM collection_products cp WHERE cp.collection_id = c.id) AS member_count,
        (SELECT COUNT(*) FROM collection_products cp JOIN product_booking_configs b ON b.product_id = cp.product_id AND b.organization_id = cp.organization_id
          WHERE cp.collection_id = c.id) AS bookable_count
      FROM collections c
      WHERE c.organization_id = ${WORKSPACE_ORGANIZATION_ID} ${collections.sql}
    `, params: collections.params },
    { query: `
      SELECT d.id, d.kind, d.title, d.summary, ${articleCategoryNameSql('d.id')} AS category, d.location_id, d.product_id
      FROM content_documents d
      WHERE d.row_role = 'root' AND d.kind IN ('qa', 'social_post', 'page', 'article') AND d.organization_id = ${WORKSPACE_ORGANIZATION_ID}
    ` },
    { query: `
      SELECT cb.document_id AS id, cb.type, cb.position, cb.level, cb.data_json, d.kind, d.metadata_json ->> '$.collection' AS collection
      FROM content_blocks cb
      JOIN content_documents d ON d.id = cb.document_id
      WHERE d.row_role = 'root' AND d.kind IN ('social_post', 'page', 'article') AND d.organization_id = ${WORKSPACE_ORGANIZATION_ID}
        AND ${SEARCHABLE_BLOCK}
      ORDER BY cb.document_id, cb.position
    ` },
    { query: `
      WITH candidates AS MATERIALIZED (
        SELECT r.id, r.organization_id, r.kind, bl.title AS location_title, p.name AS product_name,
          r.payload_json ->> '$.guest.name' AS guest_name, r.payload_json ->> '$.guest.email' AS guest_email,
          COALESCE(r.payload_json ->> '$.participant.title', r.payload_json ->> '$.guest.name') AS title,
          ${canReadThread} AS can_read_thread, CASE WHEN ${canReadBooking} THEN b.id END AS booking_id
        FROM conversations r
        JOIN member m ON m.id = ${BATCH_VIEWER.member} AND m.organizationId = r.organization_id
        LEFT JOIN business_locations bl ON bl.id = r.location_id AND bl.organization_id = r.organization_id
        LEFT JOIN bookings b ON b.id = r.booking_id AND b.organization_id = r.organization_id
        LEFT JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
        WHERE r.kind IN ('contact', 'booking') AND r.organization_id = ${WORKSPACE_ORGANIZATION_ID}
      )
      SELECT id, kind, guest_name, guest_email, title, location_title, product_name, booking_id, can_read_thread,
        CASE WHEN can_read_thread THEN (
          SELECT message.body FROM messages message
          WHERE message.organization_id = candidates.organization_id AND message.conversation_id = candidates.id
            AND message.author_kind = 'guest'
            AND message.event_name = CASE candidates.kind WHEN 'contact' THEN '${SUBMISSION_EVENT}' ELSE '${GUEST_NOTE_EVENT}' END
          ORDER BY message.sequence LIMIT 1
        ) END AS guest_words
      FROM candidates
      WHERE can_read_thread OR booking_id IS NOT NULL
    ` },
    { query: `
      SELECT m.id, m.role, u.name, u.email
      FROM member m JOIN "user" u ON u.id = m."userId"
      WHERE m."organizationId" = ${WORKSPACE_ORGANIZATION_ID} ${members.sql}
    `, params: members.params },
    { query: `
      SELECT ma.id, ma.file_name, ma.category, ma.kind,
        (SELECT bl.slug FROM media_placements mp JOIN business_locations bl ON bl.id = mp.owner_id AND bl.organization_id = mp.organization_id
          WHERE mp.organization_id = ma.organization_id AND mp.asset_id = ma.id AND mp.owner_type = 'business_location'
            AND mp.status = 'active' LIMIT 1) AS location_slug
      FROM media_assets ma
      WHERE ma.status = 'active' AND ma.organization_id = ${WORKSPACE_ORGANIZATION_ID} ${media.sql}
    `, params: media.params },
  ]
}

async function buildWorkspaceDocuments(rows: D1Result[], organization: DashboardOrganizationRow, platformOrganizationId: string): Promise<PlatformKnowledgeDocument[]> {
  const [locations, products, collections, documents, blockRows, threads, members, media] = rows.map(row => row.results) as [
    locations: { id: string; slug: string; title: string; description: string | null; short_description: string | null; address: string | null }[],
    products: { id: string; name: string; description: string | null; bookable: number }[],
    collections: { id: string; name: string; description: string | null; location_id: string | null; member_count: number; bookable_count: number }[],
    documents: { id: string; kind: string; title: string | null; summary: string | null; category: string | null; location_id: string | null; product_id: string | null }[],
    blockRows: ScopedContentBlockRow[],
    threads: { id: string; kind: string; title: string | null; guest_name: string | null; guest_email: string | null; location_title: string | null;
      product_name: string | null; booking_id: string | null; can_read_thread: number; guest_words: string | null }[],
    members: { id: string; role: string; name: string | null; email: string }[],
    media: { id: string; file_name: string | null; category: string | null; kind: string; location_slug: string | null }[],
  ]
  const bodies = await readScopedBodies(blockRows, organization.id, platformOrganizationId)
  const base = () => `/dashboard/${organization.slug}`
  const collectionSection = productCollectionSection(organization.vertical)
  const doc = (type: PlatformKnowledgeResultType, id: string, fields: Pick<PlatformKnowledgeDocument, 'title' | 'path' | 'snippet' | 'section' | 'icon' | 'body'>): PlatformKnowledgeDocument => ({
    id: `dashboard:${type}:${organization.id}:${id}`,
    type,
    title: fields.title,
    path: fields.path,
    snippet: fields.snippet || fields.title,
    section: fields.section,
    icon: fields.icon,
    body: fields.body,
    surfaces: ['dashboard'],
  })

  const records: PlatformKnowledgeDocument[] = []

  for (const row of locations) {
    const address = formatPostalAddress(parsePostalAddress(row.address))
    records.push(doc('location', row.id, {
      title: row.title, path: locationEditorPath(organization.slug, row.slug), snippet: row.short_description || address || row.description || '',
      section: 'Locations', icon: 'map-pin', body: joinWords(row.title, row.short_description, row.description, address),
    }))
  }

  // Every product, collection, post and Q&A has one editor, shared by the
  // organization and scoped to a location by its id, so search opens it there.
  for (const row of products) {
    records.push(doc('product', row.id, {
      title: row.name, path: productEditorPath(organization.slug, row.id), snippet: row.description || '',
      section: row.bookable ? EXPERIENCE_PRESENTATION.collectionLabel : collectionSection, icon: 'utensils',
      body: joinWords(row.name, row.description),
    }))
  }

  for (const row of collections) {
    const bookable = row.member_count > 0 && row.bookable_count === row.member_count
    records.push(doc('collection', row.id, {
      title: row.name, path: collectionEditorPath(organization.slug, row.id, row.location_id), snippet: row.description || '',
      section: bookable ? EXPERIENCE_PRESENTATION.collectionLabel : collectionSection, icon: 'layout-list',
      body: joinWords(row.name, row.description),
    }))
  }

  for (const row of documents) {
    const title = row.title?.trim() || row.summary?.trim() || 'Untitled'
    const body = joinWords(row.title, row.summary, row.category, bodies.get(row.id))
    if (row.kind === 'qa') {
      records.push(doc('qa', row.id, { title, path: qaEditorPath(organization.slug, row.id, row.location_id), snippet: row.summary || '', section: 'Q&A', icon: 'circle-help', body }))
    } else if (row.kind === 'social_post') {
      records.push(doc('post', row.id, { title, path: postEditorPath(organization.slug, row.id, row.location_id), snippet: row.summary || '', section: 'Posts', icon: 'megaphone', body }))
    } else if (row.kind === 'page') {
      records.push(doc('page', row.id, { title, path: pageEditorPath(organization.slug, row), snippet: row.summary || '', section: 'Pages', icon: 'file-text', body }))
    } else {
      records.push(doc('blog', row.id, { title, path: blogEditorPath(organization.slug, row.id), snippet: row.summary || '', section: row.category || 'Blog', icon: 'newspaper', body }))
    }
  }

  for (const row of threads) {
    const title = row.title?.trim()
    if (!title) throw new Error(`Conversation ${row.id} has no participant label`)
    const about = row.product_name ?? row.location_title ?? ''
    records.push(doc('thread', row.id, {
      title, snippet: row.guest_words || about,
      path: () => row.booking_id
        ? bookingConversationOrRecordPath(organization.slug, row.booking_id, row.can_read_thread ? row.id : null)
        : guestConversationPath(organization.slug, row.id),
      section: 'Messages', icon: 'message-circle', body: joinWords(title, row.guest_name, row.guest_email, row.kind, about, row.guest_words),
    }))
  }

  for (const row of members) {
    records.push(doc('member', row.id, {
      title: row.name?.trim() || row.email, path: `${base()}/team`, snippet: `${row.email} · ${row.role}`,
      section: 'Team', icon: 'users', body: joinWords(row.name, row.email, row.role),
    }))
  }

  for (const row of media) {
    // A location's photo opens that location's Photos; anything else is the
    // organization's, never a location guessed for it.
    records.push(doc('media', row.id, {
      title: row.file_name?.trim() || `${row.kind} ${row.id.slice(0, 8)}`,
      path: row.location_slug ? `${locationEditorPath(organization.slug, row.location_slug)}/photos` : brandEditorPath(organization.slug), snippet: row.category || row.kind,
      section: 'Photos', icon: 'image', body: joinWords(row.file_name, row.category, row.kind),
    }))
  }

  return records
}

function platformSearchStatements(dashboard = false): BatchQuery[] {
  const platform = platformOrganizationQuery()
  const identity: BatchQuery = dashboard ? {
    query: `SELECT id FROM (${platform.query}) WHERE ${SEARCH_ACCESS}`, params: platform.params,
  } : platform
  const scope = `d.kind = 'article' AND d.row_role = 'root' AND d.status = 'published' AND d.visibility = 'listed'
    AND d.organization_id = (SELECT id FROM platform)`
  return [
    identity,
    withCte('platform', identity, { query: `
      SELECT id, title, slug, category, excerpt, seo_keywords, collection
      FROM (
        SELECT d.id, d.title, d.slug, ${articleCategoryNameSql('d.id')} AS category, d.summary AS excerpt,
          d.seo_keywords, d.metadata_json ->> '$.collection' AS collection, d.sort_order, d.published_at, d.updated_at
        FROM content_documents d
        WHERE ${scope} AND (d.metadata_json ->> '$.collection') IN ('docs', 'blog')
      )
      ORDER BY collection DESC,
        CASE WHEN collection = 'docs' THEN sort_order END,
        CASE WHEN collection = 'docs' THEN title END,
        CASE WHEN collection = 'blog' THEN category END,
        CASE WHEN collection = 'blog' THEN published_at END DESC,
        CASE WHEN collection = 'blog' THEN updated_at END DESC
    ` }),
    withCte('platform', identity, { query: `
      SELECT d.id, cb.type, cb.position, cb.level, cb.data_json, d.kind, d.metadata_json ->> '$.collection' AS collection
      FROM content_documents d JOIN content_blocks cb ON cb.document_id = d.id
      WHERE ${scope} AND ${SEARCHABLE_BLOCK}
      ORDER BY d.id, cb.position
    ` }),
  ]
}

async function buildPlatformKnowledgeDocuments([identity, articles, blocks]: D1Result[]): Promise<{
  documents: PlatformKnowledgeDocument[]; platformOrganizationId: string
}> {
  const platform = identity!.results[0] as PlatformTenantIdentity | undefined
  if (!platform) throw new Error('No active organization runs the platform site')
  const posts = articles!.results as TenantBlogDocRow[]
  const contentBodies = await readScopedBodies(blocks!.results as ScopedContentBlockRow[], platform.id, platform.id)
  const docRecords: PlatformKnowledgeDocument[] = posts.filter(post => post.collection === 'docs').map((doc) => {
    const path = collectionArticlePath('docs', doc.slug)
    const canonicalBody = contentBodies.get(doc.id) ?? ''
    const snippet = doc.excerpt || canonicalBody || doc.title
    const body = [
      doc.title,
      doc.seo_keywords ?? '',
      doc.excerpt ?? '',
      canonicalBody,
    ].join('\n\n')
    return {
      id: `doc:${doc.id}`,
      type: 'doc',
      title: doc.title,
      path,
      snippet,
      section: (typeof doc.category === 'string' && doc.category.trim()) || 'Docs',
      icon: 'book',
      body,
      surfaces: ['public', 'docs', 'blog', 'help', 'dashboard'],
    }
  })

  const blogRecords: PlatformKnowledgeDocument[] = posts.filter(post => post.collection === 'blog').map((post) => {
    const path = tenantBlogPostPath(post.slug)
    const canonicalBody = contentBodies.get(post.id) ?? ''
    const snippet = post.excerpt || canonicalBody || post.title
    const body = [
      post.title,
      post.category ?? '',
      post.seo_keywords ?? '',
      post.excerpt ?? '',
      canonicalBody,
    ].join('\n\n')
    return {
      id: `blog:${post.id}`,
      type: 'blog',
      title: post.title,
      path,
      snippet,
      section: post.category ?? 'Blog',
      icon: 'newspaper',
      body,
      surfaces: ['public', 'docs', 'blog', 'help', 'dashboard'],
    }
  })

  const faqRecords: PlatformKnowledgeDocument[] = PLATFORM_KNOWLEDGE_FAQ_ENTRIES.map((faq) => ({
    id: `faq:${faq.id}`,
    type: 'faq',
    title: faq.title,
    path: '/help',
    snippet: faq.answer,
    section: 'Support',
    icon: 'circle-help',
    body: `${faq.answer}\n\nKeywords: ${faq.keywords.join(', ')}`,
    surfaces: ['public', 'help', 'dashboard'],
  }))

  const routeRecords: PlatformKnowledgeDocument[] = PLATFORM_KNOWLEDGE_ROUTE_ENTRIES.map((route) => ({
    id: `route:${route.id}`,
    type: 'route',
    title: route.title,
    path: route.path,
    snippet: route.snippet,
    section: route.section,
    icon: route.icon,
    body: `${route.snippet}\n\nKeywords: ${route.keywords.join(', ')}`,
    surfaces: route.surfaces,
  }))

  const pageRecords: PlatformKnowledgeDocument[] = PLATFORM_KNOWLEDGE_PAGE_ENTRIES.map((page) => ({
    id: `page:${page.id}`,
    type: 'platform_page',
    title: page.title,
    path: page.path,
    snippet: page.snippet,
    section: page.section,
    icon: page.icon,
    body: `${page.body}\n\nKeywords: ${page.keywords.join(', ')}`,
    surfaces: page.surfaces,
  }))

  return { documents: [...docRecords, ...blogRecords, ...faqRecords, ...routeRecords, ...pageRecords], platformOrganizationId: platform.id }
}

const STATIC_NAV_TYPES = new Set<PublicSearchType>(['route', 'platform_page'])

// When two records resolve to the same path (e.g. a `route` and a `platform_page` entry
// both pointing at /pricing), keep the richer content record. A business's own records
// each have their own URL and are never collapsed.
const PATH_DEDUP_TYPES = new Set<PublicSearchType>(['route', 'platform_page', 'doc', 'blog', 'faq'])
const TYPE_RICHNESS: Partial<Record<PublicSearchType, number>> = {
  doc: 4,
  blog: 4,
  faq: 3,
  platform_page: 2,
  route: 1,
}

function computeLexicalBoost(query: string, queryWords: string[], result: Pick<PublicSearchResult, 'title' | 'section'>) {
  if (!query) return 0

  const title = result.title.toLowerCase()
  const section = result.section.toLowerCase()
  let boost = 0

  if (title === query) {
    boost += 0.5
  } else if (title.includes(query)) {
    boost += 0.3
  } else if (queryWords.length > 1) {
    const titleWords = new Set(title.split(/\s+/).filter(Boolean))
    const overlap = queryWords.filter(word => titleWords.has(word)).length
    boost += 0.15 * (overlap / queryWords.length)
  }

  if (section.includes(query)) {
    boost += 0.1
  }

  return boost
}

interface RankedSearchDocument {
  document: PlatformKnowledgeDocument
  score: number
  matched: string[]
}

function documentPath({ path }: PlatformKnowledgeDocument) {
  return typeof path === 'string' ? path : path()
}

function dedupeByPath(results: RankedSearchDocument[]) {
  const deduped: RankedSearchDocument[] = []
  const indexByPath = new Map<string, number>()

  for (const result of results) {
    const { document } = result
    if (!PATH_DEDUP_TYPES.has(document.type)) {
      deduped.push(result)
      continue
    }

    const path = documentPath(document)
    const existingIndex = indexByPath.get(path)
    if (existingIndex === undefined) {
      indexByPath.set(path, deduped.length)
      deduped.push(result)
      continue
    }

    const current = deduped[existingIndex]!
    const currentRank = TYPE_RICHNESS[current.document.type] ?? 0
    const nextRank = TYPE_RICHNESS[document.type] ?? 0
    if (nextRank > currentRank || (nextRank === currentRank && result.score > current.score)) {
      deduped[existingIndex] = result
    }
  }

  return deduped
}

// Guarantees static nav records (routes/platform pages) can fill at most half of the
// result slots whenever there's enough non-nav content to fill the other half — so a
// broad query like "google" can't come back as all static pages/links when matching
// docs or articles exist, but a query that genuinely only matches nav destinations still
// returns them instead of an artificially short list.
function balanceResultTypes(results: RankedSearchDocument[], limit: number) {
  const content = results.filter(result => !STATIC_NAV_TYPES.has(result.document.type))
  const nav = results.filter(result => STATIC_NAV_TYPES.has(result.document.type))
  const navSlots = Math.max(0, limit - Math.min(content.length, Math.ceil(limit / 2)))
  const cappedNav = nav
    .sort((a, b) => b.score - a.score)
    .slice(0, navSlots)

  return [...content, ...cappedNav]
}

const COMMON_WORDS = new Set('a an and are can do does for from how i in is it me my of on or the to was what when where which who will with would you your'.split(' '))

function searchText(value: string) {
  return value.normalize('NFKC').toLowerCase()
}

function searchTerms(normalized: string) {
  const phraseTerms = normalized.match(/[\p{L}\p{N}]+/gu) ?? []
  const meaningfulTerms = phraseTerms.filter(term => !COMMON_WORDS.has(term))
  return [...new Set(meaningfulTerms.length ? meaningfulTerms : phraseTerms)]
}

export async function searchPublicResources(
  db: DbClient,
  query: string,
  options: SearchOptions = {},
): Promise<PublicSearchResult[]> {
  const normalized = searchText(query.trim().slice(0, 512))
  if (!normalized) return []

  const surface = options.surface ?? 'public'
  const organizationId = options.organizationId
  let documents: PlatformKnowledgeDocument[]
  if (surface === 'tenant_blog') {
    if (!organizationId) throw new Error('An organization is required for tenant blog search')
    documents = await buildTenantBlogDocuments(db, organizationId)
  } else {
    documents = (await buildPlatformKnowledgeDocuments(await executeBatch(db, platformSearchStatements()))).documents
  }
  return rankSearchDocuments(documents, normalized, searchTerms(normalized), options)
}

function productCollectionSection(vertical: string | null) {
  return resolveProductPresentation(vertical)?.collectionLabel ?? 'Products'
}

const dashboardPlatformStatements = platformSearchStatements(true)
export function prepareDashboardSearch(query: string) {
  const normalized = searchText(query.trim().slice(0, 512))
  const terms = searchTerms(normalized)
  return {
    statements: [...dashboardPlatformStatements, ...workspaceSearchStatements(terms)],
    async read(rows: D1Result[], organization: DashboardOrganizationRow) {
      const { documents, platformOrganizationId } = await buildPlatformKnowledgeDocuments(rows)
      const workspace = await buildWorkspaceDocuments(rows.slice(dashboardPlatformStatements.length), organization, platformOrganizationId)
      return rankSearchDocuments([...documents, ...workspace], normalized, terms, { surface: 'dashboard', limit: 10 })
    },
  }
}

function rankSearchDocuments(documents: PlatformKnowledgeDocument[], normalized: string, terms: string[], options: Omit<SearchOptions, 'surface'> & { surface?: PlatformKnowledgeSurface }): PublicSearchResult[] {
  const surface = options.surface ?? 'public'
  const phraseIsTerm = terms.length === 1 && terms[0] === normalized
  const boostQuery = normalized.toLowerCase().trim()
  const boostWords = boostQuery.split(/\s+/).filter(Boolean)
  const candidates: RankedSearchDocument[] = []
  for (const document of documents) {
    if (!document.surfaces.includes(surface) || (options.type && options.type !== 'all' && document.type !== options.type)) continue

    const title = searchText(document.title)
    const content = searchText(document.body)
    const section = searchText(document.section)
    const matched = terms.filter(term => title.includes(term) || content.includes(term) || section.includes(term))
    const phrase = phraseIsTerm
      ? matched.length > 0
      : title.includes(normalized) || content.includes(normalized) || section.includes(normalized)
    if (!phrase && (!matched.length || (surface === 'tenant_blog' && matched.length < terms.length))) continue

    const titleMatches = matched.filter(term => title.includes(term)).length
    const score = (phrase ? 1 : 0) + (matched.length + titleMatches) / Math.max(terms.length, 1)
      + computeLexicalBoost(boostQuery, boostWords, document)
    candidates.push({ document, score, matched })
  }

  const limit = Math.max(1, Math.min(options.limit ?? 8, 20))
  const byRelevance = (a: RankedSearchDocument, b: RankedSearchDocument) =>
    b.score - a.score || a.document.title.localeCompare(b.document.title)
  candidates.sort(byRelevance)
  // Only selected hits need snippets. Deduplication reads paths only for the types it collapses.
  return balanceResultTypes(dedupeByPath(candidates), limit)
    .sort(byRelevance)
    .slice(0, limit)
    .map(({ document, score, matched }) => {
      const { id, type, title, section, icon, body } = document
      const snippet = STATIC_NAV_TYPES.has(type) ? document.snippet : truncateSnippet(document.snippet)
      return {
        id, type, title, path: documentPath(document),
        snippet: surface === 'help' ? helpSearchExcerpt(body, matched, snippet) : snippet,
        section, icon, surface, score,
      }
    })
}

function helpSearchExcerpt(body: string, terms: string[], snippet: string) {
  const ranked = body.split(/\n+/).filter(paragraph => paragraph.trim()).map(paragraph => {
    const text = searchText(paragraph)
    return { paragraph, matches: terms.filter(term => text.includes(term)).length }
  }).sort((a, b) => b.matches - a.matches)
  const passages = ranked.filter(entry => entry.matches > 0).slice(0, 2).map(({ paragraph }) => {
    const text = searchText(paragraph)
    const first = Math.min(...terms.map(term => text.indexOf(term)).filter(index => index >= 0))
    const start = first > 175 ? Math.max(paragraph.lastIndexOf(' ', first - 110), 0) : 0
    return truncateSnippet(paragraph.slice(start), 210)
  })
  return [...new Set([snippet, ...passages])].filter(Boolean).join(' ')
}

export function formatPublicSearchResultsForPrompt(results: PublicSearchResult[]) {
  return results.map((result, index) =>
    `${index + 1}. [${result.type}] ${result.title} (${result.path}) - ${result.snippet}`,
  ).join('\n')
}
