import { CONTENT_BLOCK_TYPES, PAGE_CONTENT_BLOCK_TYPES, contentBlockDataSchema } from '~/shared/content-registries'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { listPublicLocaleRepresentations, resolvePublicDocumentSourcePath } from '~/server/utils/public-locale-representations'
import { loadExactPublicLocalizations, resolveLocalizedRouteResourceId } from '~/server/utils/public-localization'
import { publicLocationSql } from '~/server/utils/public-locations'
import { pageEditorPath } from '~/server/utils/dashboard-links'
import type { McpToolDefinition } from './shared'
import { contentBlockDataInputSchema, contentBlockMediaInputRef, contentBlockObject, contentBlockTypeBranches, contentBlockUpdatedAtInput, coverObject, pageInfoObject, paginationInputSchema, organizationTool } from './shared'
import { HTTPError } from 'nitro';
import type { McpExecutorContext } from './execution'
import {
  createTenantPage,
  deleteTenantPage,
  getTenantPageById,
  listTenantPages,
  resolvePublishedTenantPageIdentity,
  type TenantPageDto,
  updateTenantPage,
} from '~/server/utils/content/pages'
import {
  appendContentBlock,
  deleteContentBlock,
  getContentBlock,
  getContentDocumentById,
  getContentOutline,
  replaceContentBlock,
  type ContentBlockMedia,
  type ContentBlockType,
} from '~/server/utils/content/documents'
import { prepareTenantBlogContentBlocks } from '~/server/utils/content/publishing'
import { executeBatch, queryFirst } from '~/server/db'
import { hasPublicLocationPages, isPublicLocationPath, resolvePublicSite } from '~/utils/site-routing'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { refreshSocialCard } from '~/server/utils/social-card'
import { renderStructuredResponse, withMcpLink } from '~/server/utils/mcp-render'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, optionalString, requiredString, rethrowAsInvalidParams } from './execution'
import { CLAIMED_PUBLIC_ROUTES } from '#claimed-public-routes'
import { createRedirects, deleteRedirect, listRedirects, MAX_REDIRECTS_PER_BATCH, REDIRECT_BEHAVIORS, REDIRECT_STATUS_CODES } from '~/server/utils/content/redirects'

// Page writes provide complete required metadata; omitted optional values retain
// their stored values on update.
export const TENANT_PAGE_METADATA_SCHEMA = {
  path: { type: 'string', description: 'A new path on a source page moves its language versions too and redirects the old path. System pages, the home page and language versions keep theirs.' },
  title: { type: 'string', description: 'e.g. About; the site name is added. Always send it.' },
  summary: { type: ['string', 'null'], description: 'Omit to keep; null clears.' },
  page_type: { type: 'string', enum: ['custom', 'recipe', 'legal', 'system'], description: 'Send it as last read.' },
  recipe: { type: ['string', 'null'], description: 'The site section it fills, or null. Send it as last read; omitting it clears it.' },
  sort_order: { type: 'number', description: 'Send it as last read.' },
}

/** A whole document's block array, offering only the block types that document may hold. */
function blockArraySchema(types: readonly ContentBlockType[]) {
  const properties = {
    id: { type: 'string' },
    type: { type: 'string', enum: [...types] },
    source_block_id: { type: ['string', 'null'] },
    parent_block_id: { type: ['string', 'null'] },
    level: { type: ['integer', 'null'], minimum: 1, maximum: 6 },
    data: { anyOf: types.map(type => ({ ...contentBlockDataSchema(type), title: type })) },
    media: { type: 'array', items: contentBlockMediaInputRef },
    updated_at: contentBlockUpdatedAtInput,
  }
  return {
    type: 'array',
    items: {
      type: 'object',
      properties,
      required: ['type', 'data'],
      additionalProperties: false,
      anyOf: contentBlockTypeBranches({ properties, required: ['type', 'data'], additionalProperties: false }, types),
    },
    description: 'All the page’s blocks; keep each id. Omit a block’s media to keep its pictures.',
  }
}

export const TENANT_PAGE_BLOCKS_SCHEMA = blockArraySchema(PAGE_CONTENT_BLOCK_TYPES)
/** Any content document's blocks: a translation may be of an article or a page. */
export const CONTENT_DOCUMENT_BLOCKS_SCHEMA = blockArraySchema(CONTENT_BLOCK_TYPES)

// One block, addressed by id, on any content document: a blog article, a tenant
// page variant, a doc. Where it sits is a relationship to a neighbour, so an
// insert names the block it follows and nothing states a position. The whole
// document write (update_blog_post, update_site_page) is for rewriting an
// article; these are for changing one thing in it.
const CONTENT_BLOCK_WRITE_SCHEMA = {
  type: { type: 'string', enum: [...CONTENT_BLOCK_TYPES] },
  data: contentBlockDataInputSchema,
  media: { type: 'array', items: contentBlockMediaInputRef, description: 'Image blocks need one item. Send media back as read.' },
  level: { type: ['integer', 'null'], minimum: 1, maximum: 6, description: 'Heading blocks only.' },
}

const APPEND_CONTENT_BLOCK_PROPERTIES = {
  document_id: { type: 'string', description: 'The blog post id or site page variant id.' },
  after_block_id: { type: ['string', 'null'], description: 'Omit to append at the end.' },
  ...CONTENT_BLOCK_WRITE_SCHEMA,
}
const APPEND_CONTENT_BLOCK_REQUIRED = ['document_id', 'type', 'data']

const CONTENT_BLOCKS_OUTPUT = {
  type: 'object',
  properties: {
    document_id: { type: 'string' },
    updated_at: { type: 'string', description: 'The document\'s new concurrency token.' },
    blocks: { type: 'array', items: contentBlockObject, description: 'Changed blocks with IDs and timestamps; empty after deletion.' },
  },
  required: ['document_id', 'updated_at', 'blocks'],
  additionalProperties: false,
}

const TENANT_PAGE_LIFECYCLE_OUTPUT = {
  type: 'object',
  properties: {
    page: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        page_id: { type: 'string', minLength: 1 },
        organization_id: { type: 'string', minLength: 1 },
        product_id: { type: ['string', 'null'] },
        locale: { type: 'string', minLength: 1 },
        path: { type: 'string' },
        title: { type: 'string' },
        summary: { type: ['string', 'null'] },
        page_type: { type: 'string', enum: ['custom', 'recipe', 'legal', 'system'] },
        recipe: { type: ['string', 'null'] },
        sort_order: { type: 'number' },
        cover: coverObject,
        updated_at: { type: 'string', minLength: 1 },
        blocks: { type: 'array', items: contentBlockObject },
        document: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, updated_at: { type: 'string', minLength: 1 } }, required: ['id', 'updated_at'] },
        admin_edit_url: { type: ['string', 'null'] },
        public_url: { type: ['string', 'null'], description: 'The saved public URL for this variant, when publicly visible.' },
      },
      required: ['id', 'page_id', 'organization_id', 'product_id', 'locale', 'path', 'title', 'summary', 'page_type', 'recipe', 'sort_order', 'cover', 'updated_at', 'blocks', 'document', 'admin_edit_url', 'public_url'],
    },
  },
  required: ['page'],
}

const REDIRECT_OBJECT = {
  type: 'object',
  properties: {
    id: { type: 'string' }, from_path: { type: 'string' }, to_path: { type: ['string', 'null'] },
    status_code: { type: 'integer' }, behavior: { type: 'string' }, locale: { type: 'string' }, created_at: { type: 'string' },
  },
  required: ['id', 'from_path', 'to_path', 'status_code', 'behavior', 'locale', 'created_at'],
  additionalProperties: false,
} as const

export const CONTENT_TOOLS: McpToolDefinition[] = [
  organizationTool({
      name: 'append_content_block',
      description: 'Add a block to an article or site page.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        ...APPEND_CONTENT_BLOCK_PROPERTIES,
        anyOf: contentBlockTypeBranches({ properties: APPEND_CONTENT_BLOCK_PROPERTIES, required: APPEND_CONTENT_BLOCK_REQUIRED }).map(branch => branch.properties.type.const === 'image'
          ? { ...branch, properties: { ...branch.properties, media: { ...CONTENT_BLOCK_WRITE_SCHEMA.media, minItems: 1, maxItems: 1 } }, required: [...branch.required, 'media'] }
          : branch),
      },
      required: APPEND_CONTENT_BLOCK_REQUIRED,
      outputSchema: CONTENT_BLOCKS_OUTPUT,
    }),
  organizationTool({
      name: 'replace_content_block',
      description: 'Replace a block’s whole data. Published content changes at once, so read it first and keep the rest.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        block_id: { type: 'string' },
        updated_at: { type: 'string', description: 'The block\'s updated_at from the last read.' },
        data: { ...CONTENT_BLOCK_WRITE_SCHEMA.data, description: 'Complete replacement data; omitted fields are removed.' },
        media: { ...CONTENT_BLOCK_WRITE_SCHEMA.media, description: 'Omit to keep; otherwise send all.' },
      },
      required: ['block_id', 'updated_at', 'data'],
      outputSchema: CONTENT_BLOCKS_OUTPUT,
    }),
  organizationTool({
      name: 'delete_content_block',
      description: 'Permanently delete a block and the blocks inside it. Published content changes at once.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        block_id: { type: 'string' },
        updated_at: { type: 'string', description: 'The block\'s updated_at from the last read.' },
      },
      required: ['block_id', 'updated_at'],
      outputSchema: CONTENT_BLOCKS_OUTPUT,
    }),
  organizationTool({
      name: 'list_site_pages',
      description: 'List the site’s pages, built-in ones included. Product pages exist without creating a page.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: { locale: { type: ['string', 'null'] }, ...paginationInputSchema },
      outputSchema: {
        type: 'object',
        properties: {
          pages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', minLength: 1 }, page_id: { type: 'string', minLength: 1 },
                locale: { type: 'string', minLength: 1 }, path: { type: 'string' }, title: { type: 'string' },
                page_type: { type: 'string', enum: ['custom', 'recipe', 'legal', 'system'] },
                recipe: { type: ['string', 'null'] }, sort_order: { type: 'number' },
                updated_at: { type: 'string', minLength: 1 }, product_id: { type: ['string', 'null'] },
                removable: { type: 'boolean' }, admin_edit_url: { type: ['string', 'null'] },
              },
              required: ['id', 'page_id', 'locale', 'path', 'title', 'page_type', 'recipe', 'sort_order', 'updated_at', 'product_id', 'removable', 'admin_edit_url'],
              additionalProperties: false,
            },
          },
          built_in_pages: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, recipe: { type: ['string', 'null'] }, public_url: { type: ['string', 'null'] } }, required: ['path', 'recipe', 'public_url'] } },
          page_info: pageInfoObject,
        },
        required: ['pages', 'built_in_pages', 'page_info'],
      },
    }),
  organizationTool({
      name: 'get_site_page',
      description: 'Read a site page in one language, with its blocks and the updated_at that edits need.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: { variant_id: { type: 'string' } },
      required: ['variant_id'],
      outputSchema: TENANT_PAGE_LIFECYCLE_OUTPUT,
    }),
  organizationTool({
      name: 'create_site_page',
      description: 'Create a site page, or a new language version of one, with its content. On a live site it can be public at once.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        page_id: { type: ['string', 'null'], description: 'Only to add a language version: the source page’s ID.' },
        variant_id: { type: ['string', 'null'], description: 'A new ID.' },
        locale: { type: ['string', 'null'], description: 'null: the site’s source language.' },
        ...TENANT_PAGE_METADATA_SCHEMA,
        path: { ...TENANT_PAGE_METADATA_SCHEMA.path, description: 'Unused path in this language.' },
        summary: { ...TENANT_PAGE_METADATA_SCHEMA.summary },
        page_type: { ...TENANT_PAGE_METADATA_SCHEMA.page_type, description: 'Omit for a language version.' },
        recipe: { ...TENANT_PAGE_METADATA_SCHEMA.recipe, description: 'Template section it fills, or null. Omit for a language version.' },
        sort_order: { ...TENANT_PAGE_METADATA_SCHEMA.sort_order, description: 'Omit for a language version.' },
        blocks: { ...TENANT_PAGE_BLOCKS_SCHEMA, description: 'In order. Images go in each block’s media.' },
        cover_asset_id: { type: ['string', 'null'], description: 'The page’s share picture, from list_media_assets; null removes it. Without one, shares use the first picture on the page, a gallery’s first. Set on the source page; a language version shows its source’s.' },
      },
      required: ['path', 'title', 'blocks'],
      outputSchema: TENANT_PAGE_LIFECYCLE_OUTPUT,
    }),
  organizationTool({
      name: 'update_site_page',
      description: 'Replace a page’s details and all its blocks, with the latest updated_at. A block left out must be named to be removed.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        variant_id: { type: 'string' },
        product_id: { type: ['string', 'null'], description: 'Source page only: the product it is for. Omit to keep; null unbinds.' },
        updated_at: { type: 'string' },
        ...TENANT_PAGE_METADATA_SCHEMA,
        blocks: TENANT_PAGE_BLOCKS_SCHEMA,
        cover_asset_id: { type: ['string', 'null'], description: 'The page’s share picture, from list_media_assets; null removes it; omit to keep. Without one, shares use the first picture on the page, a gallery’s first. Set on the source page; a language version shows its source’s.' },
        removed_block_ids: { type: 'array', items: { type: 'string' }, description: 'Blocks you left out on purpose.' },
      },
      required: ['variant_id', 'updated_at', 'path', 'title', 'page_type', 'recipe', 'sort_order', 'blocks'],
      outputSchema: TENANT_PAGE_LIFECYCLE_OUTPUT,
    }),
  organizationTool({
      name: 'delete_site_page',
      description: 'Delete a site page translation; deleting the source language deletes the page and all its translations.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        variant_id: { type: 'string' },
        updated_at: { type: 'string', description: 'From the last read.' },
      },
      required: ['variant_id', 'updated_at'],
      outputSchema: {
        type: 'object',
        properties: {
          deleted: {
            type: 'object',
            properties: {
              id: { type: 'string' }, path: { type: 'string' }, locale: { type: 'string' },
              removed_locales: { type: 'array', items: { type: 'string' } },
            },
            required: ['id', 'path', 'locale', 'removed_locales'],
          },
        },
        required: ['deleted'],
      },
    }),
  organizationTool({
      name: 'list_redirects',
      description: 'List the site’s redirects; one without a new path answers 410 Gone.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: { ...paginationInputSchema },
      outputSchema: {
        type: 'object',
        properties: { redirects: { type: 'array', items: REDIRECT_OBJECT }, page_info: pageInfoObject },
        required: ['redirects', 'page_info'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'create_redirects',
      description: 'Redirect old paths to new ones. All rows are saved or none; an error names the row.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: {
        redirects: {
          type: 'array', minItems: 1, maxItems: MAX_REDIRECTS_PER_BATCH,
          items: {
            type: 'object',
            properties: {
              from_path: { type: 'string', description: 'Starts with /; no query or fragment.' },
              to_path: { type: 'string', description: 'Path on this site; required unless gone.' },
              status_code: { type: 'integer', enum: [...REDIRECT_STATUS_CODES], description: 'Default 301.' },
              behavior: { type: 'string', enum: [...REDIRECT_BEHAVIORS], description: 'gone answers 410.' },
            },
            required: ['from_path'],
            additionalProperties: false,
          },
        },
      },
      required: ['redirects'],
      outputSchema: { type: 'object', properties: { redirects: { type: 'array', items: REDIRECT_OBJECT } }, required: ['redirects'], additionalProperties: false },
    }),
  organizationTool({
      name: 'delete_redirect',
      description: 'Delete one redirect; its old path stops redirecting at once.',
      domain: 'content',
      minimumRole: 'admin',
      inputSchema: { redirect_id: { type: 'string', minLength: 1 } },
      required: ['redirect_id'],
      outputSchema: {
        type: 'object',
        properties: { deleted: { type: 'object', properties: { id: { type: 'string' }, from_path: { type: 'string' } }, required: ['id', 'from_path'], additionalProperties: false } },
        required: ['deleted'],
        additionalProperties: false,
      },
    }),
]

function nullableStringArg(args: Record<string, unknown>, key: string, fallback: string | null): string | null {
  if (!Object.prototype.hasOwnProperty.call(args, key)) return fallback
  const value = args[key]
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw new Error(`${key} must be a string or null`)
  return value.trim()
}

// Required, but legitimately null: a page that fills no site section has no
// recipe. The caller must say which, rather than omitting the key and having the
// stored row read back in.
function requiredNullableString(args: Record<string, unknown>, key: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(args, key)) throw new Error(`${key} is required, and may be null`)
  const value = args[key]
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw new Error(`${key} must be a string or null`)
  return value.trim()
}

function requiredNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} must be a number`)
  return value
}

/** A block as MCP reads it: where it sits is its index in the array, so no position. */
function withoutPosition<T extends { position?: number }>(block: T): Omit<T, 'position'> {
  const { position: _position, ...rest } = block
  return rest
}

/** The dashboard editor for a page: a page a Product owns opens as that Product's Page content. */
function pageEditUrl(organizationSlug: string | undefined, page: { id: string; product_id?: string | null }): string | null {
  return organizationSlug ? pageEditorPath(organizationSlug, { id: page.id }) : null
}

async function tenantPageLifecycleResponse(action: 'Read' | 'Created' | 'Updated', page: TenantPageDto, organization: McpExecutorContext['organization']) {
  const { db, env, organizationId, organizationSlug, publicUrl } = organization
  const identity = publicUrl ? await resolvePublishedTenantPageIdentity(db, organizationId, page.path, page.locale) : null
  let routePath: string | null = null
  if (identity?.id === page.id) {
    if (page.id === page.page_id) routePath = identity.path
    else {
      const sourcePath = await resolvePublicDocumentSourcePath(db, organizationId, page.page_id)
      const routes = await listPublicLocaleRepresentations(env, db, { organizationId, sourcePath, documentId: page.page_id })
      routePath = routes.find(route => route.locale === page.locale)?.route_path ?? null
    }
  }
  const locationSlug = /^\/locations\/([^/]+)$/u.exec(page.path)?.[1]
  if (routePath && locationSlug) {
    const isSource = page.id === page.page_id
    const locationId = isSource ? null : resolveLocalizedRouteResourceId(
      await loadExactPublicLocalizations(env, db, organizationId, page.locale), 'business_location', routePath,
    )
    const location = isSource || locationId ? await queryFirst(db, `
      SELECT bl.id FROM business_locations bl WHERE bl.organization_id = ?
        AND bl.${isSource ? 'slug' : 'id'} = ? AND ${publicLocationSql('bl')} LIMIT 1
    `, [organizationId, locationId ?? locationSlug]) : null
    if (!location) routePath = null
  }
  const public_url = publicUrl && routePath ? new URL(routePath, publicUrl).href : null
  const admin_edit_url = pageEditUrl(organizationSlug, page)
  const payload = { page: { ...page, admin_edit_url, public_url, blocks: page.blocks.map(withoutPosition) } }
  const message = `${action} tenant page.`
  const linkText = public_url
    ? withMcpLink(message, 'View page', public_url)
    : withMcpLink(message, 'Edit page', admin_edit_url ? new URL(admin_edit_url, platformOrigin(env)).href : null)
  return renderStructuredResponse(payload, linkText, { tenant_page: payload })
}

function assertTenantPageRemovedBlockIds(
  page: Awaited<ReturnType<typeof getTenantPageById>>,
  args: Record<string, unknown>,
) {
  if (!Array.isArray(args.blocks)) throw new Error('blocks must be the complete canonical block array')
  const incomingBlockIds = new Set(
    args.blocks
      .map(block => block && typeof block === 'object' && 'id' in block && typeof (block as { id?: unknown }).id === 'string'
        ? (block as { id: string }).id
        : null)
      .filter((id): id is string => Boolean(id)),
  )
  const removedBlockIds = page.blocks.map(block => block.id).filter(id => !incomingBlockIds.has(id)).sort()
  const requestedRemovedIds = Array.isArray(args.removed_block_ids)
    ? args.removed_block_ids.filter((id): id is string => typeof id === 'string').sort()
    : []
  if (requestedRemovedIds.length !== removedBlockIds.length || requestedRemovedIds.some((id, index) => id !== removedBlockIds[index])) {
    throw new HTTPError({
      statusCode: 409,
      statusMessage: 'removed_block_ids must exactly match the blocks removed from the page',
      data: { removed_block_ids: removedBlockIds },
    })
  }
}

/**
 * The document a block operation addresses, and only if it is this site's. A
 * block id from another site is not found here rather than forbidden: the
 * caller learns nothing about what exists elsewhere.
 */
async function requireOrganizationDocument(ctx: McpExecutorContext, documentId: string) {
  const document = await getContentDocumentById(ctx.organization.db, documentId)
  if (!document || document.organization_id !== ctx.organization.organizationId) {
    throw new HTTPError({
      statusCode: 404,
      statusMessage: `Content document '${documentId}' not found in this organization. Call list_site_pages or list_articles to inspect valid document IDs.`,
      data: { code: 'CONTENT_DOCUMENT_NOT_FOUND', document_id: documentId, hint: 'Call list_site_pages or list_articles to inspect valid document IDs.' },
    })
  }
  return document
}

/**
 * After a block changed: the public copy is stale, an article's social card may
 * be, and the receipt contains only the changed block and document timestamp.
 */
async function contentBlocksChanged(ctx: McpExecutorContext, document: { id: string; kind: string }, changedBlockId: string | null, message: string) {
  const { organization } = ctx
  await executeBatch(organization.db, [publicResourceCacheInvalidationQuery(organization.organizationId, `${document.kind}-block-write`)])
  if (document.kind === 'article' && organization.env) {
    await refreshSocialCard({ db: organization.db, env: organization.env, owner: { owner_type: 'content_document', owner_id: document.id } })
  }
  const current = await getContentDocumentById(organization.db, document.id)
  if (!current) throw new HTTPError({ statusCode: 500, statusMessage: 'Content document disappeared after write' })
  const blocks = changedBlockId
    ? (await getContentOutline(organization.db, document.id)).filter(block => block.id === changedBlockId).map(withoutPosition)
    : []
  if (changedBlockId && blocks.length !== 1) throw new HTTPError({ statusCode: 500, statusMessage: 'Changed content block is missing after write' })
  return renderStructuredResponse(
    { document_id: document.id, updated_at: current.updated_at, blocks },
    message,
  )
}

export async function handleContentTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case "list_site_pages":
      try {
        const pages = await listTenantPages(organization.db, organization.organizationId, { locale: optionalString(args, "locale") });
        const page = paginateMcpCollection(pages, args, { resource: `tenant-pages:${organization.organizationId}:${optionalString(args, 'locale') ?? ''}` });
        const organizationSite = await queryFirst<{ vertical: string; theme_id: string }>(organization.db, 'SELECT vertical, theme_id FROM organization WHERE id = ?', [organization.organizationId]);
        if (!organizationSite) throw new HTTPError({ statusCode: 404, message: 'Organization not found' });
        const site = resolvePublicSite({ themeId: organizationSite.theme_id });
        const paths = new Set([...site.sitemap.exactPaths, ...Object.values(site.pageDocuments.recipes)]);
        const built_in_pages = [...paths].filter(path => !isPublicLocationPath(path) || hasPublicLocationPages(organizationSite.vertical)).map(path => ({ path, recipe: Object.entries(site.pageDocuments.recipes).find(([, value]) => value === path)?.[0] ?? null, public_url: organization.publicUrl ? new URL(path, organization.publicUrl).toString() : null }));
        return {
          built_in_pages,
          pages: page.items.map(row => ({
            id: row.id,
            page_id: row.page_id,
            locale: row.locale,
            path: row.path,
            title: row.title,
            page_type: row.page_type,
            recipe: row.recipe,
            sort_order: row.sort_order,
            updated_at: row.updated_at,
            product_id: row.product_id,
            removable: row.removable,
            admin_edit_url: pageEditUrl(organization.organizationSlug, row),
          })),
          page_info: page.page_info,
        };
      } catch (error) {
        return rethrowAsInvalidParams(error);
      }
    case "get_site_page":
      try {
        const page = await getTenantPageById(organization.db, requiredString(args, "variant_id"), {
          organizationId: organization.organizationId,
        })
        return await tenantPageLifecycleResponse("Read", page, organization);
      } catch (error) {
        return rethrowAsInvalidParams(error);
      }
    case "create_site_page":
      try {
        const created = await createTenantPage(organization.db, {
          organizationId: organization.organizationId,
          userId: organization.userId,
          data: {
            id: optionalString(args, "variant_id") ?? undefined,
            page_id: optionalString(args, "page_id") ?? undefined,
            locale: optionalString(args, "locale") ?? undefined,
            path: requiredString(args, "path"),
            title: requiredString(args, "title"),
            summary: nullableStringArg(args, "summary", null),
            // Omitted is omitted: a translation takes its identity from the
            // source page, and a null here would be read as stating a
            // different one.
            page_type: (optionalString(args, "page_type") ?? undefined) as "custom" | "recipe" | "legal" | "system" | undefined,
            recipe: args.recipe === undefined ? undefined : nullableStringArg(args, "recipe", null),
            sort_order: typeof args.sort_order === 'number' ? args.sort_order : undefined,
            blocks: args.blocks,
            cover_asset_id: args.cover_asset_id === undefined ? undefined : requiredNullableString(args, "cover_asset_id"),
          },
          env: organization.env,
        });
        return await tenantPageLifecycleResponse("Created", created.page, organization);
      } catch (error) {
        return rethrowAsInvalidParams(error);
      }
    case "update_site_page":
      try {
        const variantId = requiredString(args, "variant_id");
        const page = await getTenantPageById(organization.db, variantId, {
          organizationId: organization.organizationId,
        });
        assertTenantPageRemovedBlockIds(page, args)
        const updated = await updateTenantPage(organization.db, variantId, {
          userId: organization.userId,
          scope: { organizationId: organization.organizationId},
          data: {
            product_id: args.product_id === undefined ? undefined : requiredNullableString(args, "product_id"),
            path: requiredString(args, "path"),
            title: requiredString(args, "title"),
            summary: args.summary === undefined ? page.summary : nullableStringArg(args, "summary", null),
            page_type: requiredString(args, "page_type") as "custom" | "recipe" | "legal" | "system",
            recipe: requiredNullableString(args, "recipe"),
            sort_order: requiredNumber(args, "sort_order"),
            blocks: args.blocks,
            cover_asset_id: args.cover_asset_id === undefined ? undefined : requiredNullableString(args, "cover_asset_id"),
            updated_at: requiredString(args, "updated_at"),
          },
          env: organization.env,
        });
        return await tenantPageLifecycleResponse("Updated", updated.page, organization);
      } catch (error) {
        return rethrowAsInvalidParams(error);
      }
    case "delete_site_page":
      try {
        const deleted = await deleteTenantPage(organization.db, requiredString(args, "variant_id"), {
          scope: { organizationId: organization.organizationId},
          expectedUpdatedAt: requiredString(args, "updated_at"),
          env: organization.env,
        });
        return renderStructuredResponse(deleted, "Deleted tenant page.", { tenant_page: deleted });
      } catch (error) {
        return rethrowAsInvalidParams(error);
      }
    case "append_content_block": {
      const document = await requireOrganizationDocument(ctx, requiredString(args, "document_id"))
      const afterBlockId = optionalString(args, "after_block_id")
      const id = crypto.randomUUID()
      // The same normalisation every whole-document write goes through: the
      // asset must be this site's, an image block must carry its picture.
      const { blocks, placementQueries } = await prepareTenantBlogContentBlocks(
        organization.db, [{ id, type: args.type as ContentBlockType, data: args.data as Record<string, unknown>, media: args.media as ContentBlockMedia[] | undefined, level: typeof args.level === 'number' ? args.level : null }],
        organization.organizationId,
      )
      const block = blocks[0]!
      // One batch: the block and its media land together or not at all.
      await appendContentBlock(organization.db, document.id, { id, type: block.type, data: block.data, level: block.level ?? null, after_block_id: afterBlockId ?? null }, { additionalQueriesAfter: placementQueries, actorId: organization.userId })
      return await contentBlocksChanged(ctx, document, id, `Added a ${block.type} block.`)
    }
    case "replace_content_block": {
      const blockId = requiredString(args, "block_id")
      const existing = await getContentBlock(organization.db, blockId)
      const document = await requireOrganizationDocument(ctx, existing.document_id)
      const { blocks, placementQueries } = await prepareTenantBlogContentBlocks(
        organization.db, [{ id: blockId, type: existing.type, data: args.data as Record<string, unknown>, media: (args.media ?? existing.media) as ContentBlockMedia[], level: existing.level }],
        organization.organizationId,
      )
      await replaceContentBlock(organization.db, blockId, { data: blocks[0]!.data, updated_at: requiredString(args, "updated_at") }, { additionalQueriesAfter: placementQueries, actorId: organization.userId })
      return await contentBlocksChanged(ctx, document, blockId, `Replaced the ${existing.type} block.`)
    }
    case "delete_content_block": {
      const blockId = requiredString(args, "block_id")
      const existing = await getContentBlock(organization.db, blockId)
      const document = await requireOrganizationDocument(ctx, existing.document_id)
      await deleteContentBlock(organization.db, blockId, { updated_at: requiredString(args, "updated_at"), actorId: organization.userId })
      return await contentBlocksChanged(ctx, document, null, `Deleted the ${existing.type} block.`)
    }
    case "list_redirects": {
      const redirects = await listRedirects(organization.db, organization.organizationId)
      const page = paginateMcpCollection(redirects, args, { resource: `redirects:${organization.organizationId}` })
      return { redirects: page.items, page_info: page.page_info }
    }
    case "create_redirects": {
      const redirects = await createRedirects(organization.db, { organizationId: organization.organizationId, redirects: args.redirects, claims: CLAIMED_PUBLIC_ROUTES })
      return renderStructuredResponse({ redirects }, `Added ${redirects.length} ${redirects.length === 1 ? 'redirect' : 'redirects'}.`)
    }
    case "delete_redirect": {
      const deleted = await deleteRedirect(organization.db, { organizationId: organization.organizationId, redirectId: requiredString(args, "redirect_id") })
      return renderStructuredResponse({ deleted }, `Deleted the redirect from ${deleted.from_path}.`)
    }
    default:
      return NOT_HANDLED
  }
}
