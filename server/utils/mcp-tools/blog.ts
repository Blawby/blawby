import type { McpToolDefinition } from './shared'
import { articleCategoryObject, blogPostMutationResultObject, blogPostObject, blogPostSummaryObject, contentBlockMediaInputRef, contentBlockTypeBranches, contentBlockUpdatedAtInput, pageInfoObject, paginationInputSchema, organizationTool } from './shared'
import { PUBLICATION_CONTENT_BLOCK_TYPES, contentBlockDataSchema } from '~/shared/content-registries'
import type { McpExecutorContext } from './execution'
import { BLOG_UPDATE_MUTATION_FIELDS, createBlogPost, createSiteAuthor, deleteBlogPost, getBlogPost, listBlogPosts, listSiteAuthors, reorderArticles, updateBlogLifecycle, updateBlogPost } from '~/server/utils/content/publishing'
import { renderStructuredResponse, withMcpLink } from '~/server/utils/mcp-render'
import { isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { mcpProtocolError, MCP_ERROR } from '~/server/utils/mcp-protocol'
import { mcpPageWindow } from '~/server/utils/mcp-pagination'
import { absolutizeOrganizationUrl, NOT_HANDLED, omit, optionalString, requiredString } from './execution'
import { CONTENT_BLOCK_TYPES } from '~/server/utils/content/documents'
import { sendArticleBroadcast } from '~/server/domain/article-broadcast'
import { createArticleCategory, deleteArticleCategory, listArticleCategories, reorderArticleCategories, updateArticleCategory, type ArticleCategory } from '~/server/utils/content/article-categories'

// A block's place is its index in the array; there is no position to state.
// An image block carries exactly one media item, or it is refused.
const blogContentBlockProperties = {
  id: { type: 'string' },
  type: { type: 'string', enum: [...PUBLICATION_CONTENT_BLOCK_TYPES] },
  source_block_id: { type: ['string', 'null'] },
  parent_block_id: { type: ['string', 'null'] },
  level: { type: ['number', 'null'] },
  data: { anyOf: PUBLICATION_CONTENT_BLOCK_TYPES.map(type => ({ ...contentBlockDataSchema(type), title: type })) },
  media: { type: 'array', items: contentBlockMediaInputRef, description: 'Image blocks need one item. Send media back as read.' },
  updated_at: contentBlockUpdatedAtInput,
}

const blogContentBlockSchema = {
  type: 'object',
  properties: blogContentBlockProperties,
  required: ['type', 'data'],
  additionalProperties: false,
  anyOf: contentBlockTypeBranches({ properties: blogContentBlockProperties, required: ['type', 'data'], additionalProperties: false }, PUBLICATION_CONTENT_BLOCK_TYPES),
} as const

const articleCategoryResult = {
  type: 'object',
  properties: { category: articleCategoryObject },
  required: ['category'],
  additionalProperties: false,
} as const

const articleCategoryListResult = {
  type: 'object',
  properties: { categories: { type: 'array', items: articleCategoryObject } },
  required: ['categories'],
  additionalProperties: false,
} as const

const publicationFields = ['id', 'title', 'collection', 'visibility', 'status', 'published', 'published_at', 'updated_at', 'seo_keywords', 'public_url'] as const
const articlePublicationResult = {
  type: 'object',
  properties: {
    post: { type: 'object', properties: Object.fromEntries(publicationFields.map(field => [field, blogPostSummaryObject.properties[field]])), required: [...publicationFields], additionalProperties: false },
    changed: { type: 'boolean' },
  },
  required: ['post', 'changed'],
  additionalProperties: false,
} as const

const siteAuthorSchema = {
  type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, image: { type: ['string', 'null'] } },
  required: ['id', 'name', 'image'], additionalProperties: false,
} as const

export const BLOG_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'list_blog_authors',
    description: 'List the site’s article authors.',
    domain: 'blog',
    minimumRole: 'admin',
    inputSchema: {},
    outputSchema: { type: 'object', properties: { authors: { type: 'array', items: siteAuthorSchema } }, required: ['authors'], additionalProperties: false },
  }),
  organizationTool({
    name: 'create_blog_author',
    description: 'Add a public author profile. It creates no login.',
    domain: 'blog',
    minimumRole: 'admin',
    inputSchema: { name: { type: 'string', minLength: 1, maxLength: 200 } },
    required: ['name'],
    outputSchema: { type: 'object', properties: { author: siteAuthorSchema }, required: ['author'], additionalProperties: false },
  }),
  organizationTool({
      name: 'list_blog_posts',
      description: 'List articles in the blog or documentation, drafts included. Short posts are in list_posts.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: { status: { type: 'string', enum: ['draft', 'published'] }, collection: { type: 'string', enum: ['blog', 'docs'] }, ...paginationInputSchema },
      outputSchema: {
        type: 'object',
        properties: { posts: { type: 'array', items: blogPostSummaryObject }, page_info: pageInfoObject },
        required: ['posts', 'page_info'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'get_blog_post',
      description: 'Read an article by ID or slug, with its blocks and the updated_at that edits need.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: { post_id: { type: 'string', description: 'Post id or slug.' } },
      required: ['post_id'],
      outputSchema: {
        type: 'object',
        properties: {
          post: blogPostObject,
        },
        required: ['post'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'create_blog_post',
      description: 'Create a draft blog or documentation article. It needs a category before it can be published. In Markdown, link dashboard settings as /dashboard/app/<path>, such as /dashboard/app/products.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: {
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200, description: 'Make one up; reuse only to retry.' },
        title: { type: 'string' },
        slug: { type: 'string', minLength: 1, maxLength: 200, description: 'Omit to derive from the title; set it to keep a moved article’s address. Fixed afterwards.' },
        excerpt: { type: 'string' },
        seo_keywords: { type: ['string', 'null'], maxLength: 500, description: 'Omit to keep; null clears.' },
        collection: { type: 'string', enum: ['blog', 'docs'], description: 'Defaults to the blog.' },
        site_author_id: { type: ['string', 'null'], description: 'From list_blog_authors. Omitted or null: no author.' },
        category_id: { type: 'string', description: 'From list_article_categories; publishing needs one.' },
        content_blocks: { type: 'array', minItems: 1, description: 'In order.', items: blogContentBlockSchema },
        cover_asset_id: { type: ['string', 'null'], description: 'The cover: a picture from list_media_assets, drawn above the text and on cards and shares. null removes it. Without one, shares use the first picture in the blocks, a gallery’s first.' },
        visibility: { type: 'string', enum: ['listed', 'unlisted'], description: 'unlisted: by direct URL only.' },
      },
      required: ['idempotency_key', 'title', 'content_blocks'],
      outputSchema: blogPostMutationResultObject,
    }),
  organizationTool({
      name: 'update_blog_post',
      description: 'Edit an article. content_blocks replaces the whole body and needs the latest updated_at. A published article changes at once.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: {
        post_id: { type: 'string', description: 'Post id or slug.' },
        title: { type: 'string' },
        excerpt: { type: 'string' },
        seo_keywords: { type: ['string', 'null'], maxLength: 500, description: 'Omit to keep; null clears.' },
        collection: { type: 'string', enum: ['blog', 'docs'], description: 'Moves it. Omit to keep.' },
        site_author_id: { type: ['string', 'null'], description: 'From list_blog_authors; null: none. Omit to keep.' },
        category_id: { type: 'string', description: 'From list_article_categories; publishing needs one.' },
        content_blocks: { type: 'array', minItems: 1, description: 'Replaces every block; keep each id.', items: blogContentBlockSchema },
        cover_asset_id: { type: ['string', 'null'], description: 'The cover: a picture from list_media_assets, drawn above the text and on cards and shares. null removes it; omit to keep. Without one, shares use the first picture in the blocks, a gallery’s first.' },
        updated_at: { type: 'string', description: 'Required with content_blocks; from get_blog_post.' },
        slug: { type: 'string', description: 'Old addresses redirect.' },
        visibility: { type: 'string', enum: ['listed', 'unlisted'] },
        anyOf: BLOG_UPDATE_MUTATION_FIELDS.map(field => ({ required: [field] })),
        allOf: [{ if: { required: ['content_blocks'] }, then: { required: ['updated_at'] } }],
      },
      required: ['post_id'],
      outputSchema: {
        ...blogPostMutationResultObject,
        properties: {
          ...blogPostMutationResultObject.properties,
          changed: { type: 'boolean', description: 'Whether this request changed the stored article. An equivalent save leaves its revision unchanged.' },
        },
        required: ['post', 'changed'],
      },
    }),
  organizationTool({
      name: 'publish_blog_post',
      description: 'Publish a draft article on the website. It emails nobody and posts nothing to social media.',
      domain: 'blog', minimumRole: 'admin', inputSchema: {
        post_id: { type: 'string', description: 'Post id or slug.' },
        updated_at: { type: 'string', description: 'From the latest get_blog_post or change.' },
      },
      required: ['post_id', 'updated_at'],
      outputSchema: articlePublicationResult,
    }),
  organizationTool({
      name: 'send_article_broadcast',
      description: 'Email a published article to everyone subscribed to the newsletter. It can’t be undone and is sent once per article: show the user the title, summary and URL, and send only when they say so.',
      domain: 'blog',
      minimumRole: 'owner',
      inputSchema: { post_id: { type: 'string' } },
      required: ['post_id'],
      outputSchema: {
        type: 'object',
        properties: {
          broadcast: {
            type: 'object',
            properties: {
              broadcast_id: { type: 'string' },
              post_id: { type: 'string' },
              title: { type: 'string' },
              public_url: { type: 'string' },
              provider_broadcast_id: { type: 'string', description: 'The Resend Broadcast id; starts with log-only: where the environment does not deliver email.' },
              mode: { type: 'string', enum: ['provider', 'log_only'] },
              created_at: { type: 'string' },
            },
            required: ['broadcast_id', 'post_id', 'title', 'public_url', 'provider_broadcast_id', 'mode', 'created_at'],
            additionalProperties: false,
          },
        },
        required: ['broadcast'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'reorder_blog_posts',
      description: 'Set the public order of all articles in the blog or documentation. Send every ID once, drafts included.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: {
        collection: { type: 'string', enum: ['blog', 'docs'] },
        post_ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['collection', 'post_ids'],
      outputSchema: {
        type: 'object',
        properties: { posts: { type: 'array', items: blogPostSummaryObject } },
        required: ['posts'],
      },
    }),
  organizationTool({
      name: 'delete_blog_post',
      description: 'Permanently delete an article, also from the website.',
      domain: 'blog',
      minimumRole: 'admin',
      inputSchema: { post_id: { type: 'string', description: 'Post id or slug.' } },
      required: ['post_id'],
      outputSchema: {
        type: 'object',
        properties: { post_id: { type: 'string' }, deleted: { type: 'boolean' } },
        required: ['post_id', 'deleted'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'list_article_categories',
      description: 'List blog or documentation categories in public order, with their article counts.',
      domain: 'blog', minimumRole: 'admin', inputSchema: { collection: { type: 'string', enum: ['blog', 'docs'] } },
      required: ['collection'],
      outputSchema: articleCategoryListResult,
    }),
  organizationTool({
      name: 'create_article_category',
      description: 'Create a blog or documentation category, optionally under parent_id. Its slug comes from the name.',
      domain: 'blog', minimumRole: 'admin', inputSchema: {
        collection: { type: 'string', enum: ['blog', 'docs'] },
        name: { type: 'string', minLength: 1, maxLength: 100 },
        parent_id: { type: ['string', 'null'], description: 'Same collection; null for the top level. 3 levels at most.' },
        description: { type: ['string', 'null'], maxLength: 500, description: 'Shown on its page and in search.' },
      },
      required: ['collection', 'name'],
      outputSchema: articleCategoryResult,
    }),
  organizationTool({
      name: 'update_article_category',
      description: 'Rename or move a category or change its slug; the old URL redirects. parent_id null moves it to the top level.',
      domain: 'blog', minimumRole: 'admin', inputSchema: {
        category_id: { type: 'string' },
        parent_id: { type: ['string', 'null'], description: 'Omit to keep; null: top level. Same collection, 3 levels at most.' },
        name: { type: 'string', minLength: 1, maxLength: 100 },
        slug: { type: 'string', minLength: 1, maxLength: 100, description: 'Old addresses redirect.' },
        description: { type: ['string', 'null'], maxLength: 500 },
        anyOf: ['parent_id', 'name', 'slug', 'description'].map(field => ({ required: [field] })),
      },
      required: ['category_id'],
      outputSchema: articleCategoryResult,
    }),
  organizationTool({
      name: 'delete_article_category',
      description: 'Delete an empty category. Move its articles (update_blog_post) and subcategories (update_article_category) first; ask the user where.',
      domain: 'blog', minimumRole: 'admin', inputSchema: { category_id: { type: 'string' } },
      required: ['category_id'],
      outputSchema: {
        type: 'object',
        properties: { category_id: { type: 'string' }, deleted: { type: 'boolean' } },
        required: ['category_id', 'deleted'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'reorder_article_categories',
      description: 'Set the public order of categories under one parent (parent_id null for the top level). Send every ID once.',
      domain: 'blog', minimumRole: 'admin', inputSchema: {
        collection: { type: 'string', enum: ['blog', 'docs'] },
        parent_id: { type: ['string', 'null'], description: 'null: the top level.' },
        category_ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['collection', 'category_ids'],
      outputSchema: articleCategoryListResult,
    }),
]

const ARTICLE_COLLECTIONS_SET = new Set(['blog', 'docs'])

function optionalArticleCollection(args: Record<string, unknown>): ArticleCollection | null {
  if (args.collection === undefined || args.collection === null) return null
  if (!isArticleCollection(args.collection)) throw mcpProtocolError(MCP_ERROR.invalidParams, 'collection must be blog or docs.')
  return args.collection
}

const BLOG_CONTENT_BLOCK_TYPES = new Set<string>(CONTENT_BLOCK_TYPES)

const BLOG_POST_STATUSES = new Set(['draft', 'published'])
const BLOG_VISIBILITIES = new Set(['listed', 'unlisted'])

function hasAnyField(args: Record<string, unknown>, fields: readonly string[]) {
  return fields.some(field => Object.prototype.hasOwnProperty.call(args, field))
}

function requireAtLeastOneField(args: Record<string, unknown>, fields: readonly string[], message: string) {
  if (!hasAnyField(args, fields)) throw mcpProtocolError(MCP_ERROR.invalidParams, message)
}

function invalidBlogResponse(path: string, expected: string): never {
  throw mcpProtocolError(MCP_ERROR.internal, `Blog service returned invalid ${path}; expected ${expected}.`)
}

function responseRecord(value: unknown, path: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidBlogResponse(path, 'an object')
  return value as Record<string, unknown>
}

function responseString(value: unknown, path: string) {
  if (typeof value !== 'string' || !value) invalidBlogResponse(path, 'a non-empty string')
  return value
}

function responseEnumString(value: unknown, path: string, allowed: Set<string>) {
  const result = responseString(value, path)
  if (!allowed.has(result)) invalidBlogResponse(path, `one of ${[...allowed].join(', ')}`)
  return result
}

function responseNullableString(value: unknown, path: string) {
  if (value === null) return null
  if (typeof value !== 'string') invalidBlogResponse(path, 'a string or null')
  return value
}

function responseNullableNumber(value: unknown, path: string) {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) invalidBlogResponse(path, 'a finite number or null')
  return value
}

function responseInteger(value: unknown, path: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalidBlogResponse(path, 'an integer')
  return value
}

function responseBoolean(value: unknown, path: string) {
  if (typeof value !== 'boolean') invalidBlogResponse(path, 'a boolean')
  return value
}

function toMedia(value: unknown) {
  if (!Array.isArray(value)) invalidBlogResponse('post.media', 'an array')
  return value.map((item, index) => {
    const path = `post.media[${index}]`
    const media = responseRecord(item, path)
    return {
      asset_id: responseString(media.asset_id, `${path}.asset_id`),
      slot: responseString(media.slot, `${path}.slot`),
      public_url: responseNullableString(media.public_url, `${path}.public_url`),
      kind: responseNullableString(media.kind, `${path}.kind`),
      width: responseNullableNumber(media.width, `${path}.width`),
      height: responseNullableNumber(media.height, `${path}.height`),
    }
  })
}

function toCover(value: unknown) {
  if (value === null || value === undefined) return null
  const cover = responseRecord(value, 'post.cover')
  return {
    asset_id: responseString(cover.asset_id, 'post.cover.asset_id'),
    public_url: responseNullableString(cover.public_url, 'post.cover.public_url'),
    thumbnail_url: responseNullableString(cover.thumbnail_url, 'post.cover.thumbnail_url'),
    kind: responseNullableString(cover.kind, 'post.cover.kind'),
    alt_text: responseNullableString(cover.alt_text, 'post.cover.alt_text'),
    width: responseNullableNumber(cover.width, 'post.cover.width'),
    height: responseNullableNumber(cover.height, 'post.cover.height'),
  }
}

function toContentBlockProjection(value: unknown, index: number) {
  const path = `post.content_document.blocks[${index}]`
  const block = responseRecord(value, path)
  const data = responseRecord(block.data, `${path}.data`)
  return {
    id: responseString(block.id, `${path}.id`),
    parent_block_id: responseNullableString(block.parent_block_id, `${path}.parent_block_id`),
    type: responseEnumString(block.type, `${path}.type`, BLOG_CONTENT_BLOCK_TYPES),
    level: responseNullableNumber(block.level, `${path}.level`),
    data,
    media: toMedia(block.media),
    updated_at: responseString(block.updated_at, `${path}.updated_at`),
  }
}

function toCategoryRef(value: unknown) {
  if (value === null) return null
  const category = responseRecord(value, 'post.category')
  return { id: responseString(category.id, 'post.category.id'), name: responseString(category.name, 'post.category.name'), slug: responseString(category.slug, 'post.category.slug') }
}

function toArticleCategory(category: ArticleCategory) {
  return { id: category.id, collection: category.collection, name: category.name, slug: category.slug,
    description: category.description, parent_id: category.parent_id, sort_order: category.sort_order,
    article_count: category.article_count, child_count: category.child_count }
}

function requiredArticleCollection(args: Record<string, unknown>): ArticleCollection {
  const collection = optionalArticleCollection(args)
  if (!collection) throw mcpProtocolError(MCP_ERROR.invalidParams, 'collection is required.')
  return collection
}

function toBlogPostSummary(post: Record<string, unknown>, organization: McpExecutorContext['organization']) {
  const publicUrl = absolutizeOrganizationUrl(organization, responseNullableString(post.public_url, 'post.public_url'))
  return {
    id: responseString(post.id, 'post.id'),
    title: responseString(post.title, 'post.title'),
    slug: responseString(post.slug, 'post.slug'),
    excerpt: responseNullableString(post.excerpt, 'post.excerpt'),
    collection: responseEnumString(post.collection ?? 'blog', 'post.collection', ARTICLE_COLLECTIONS_SET),
    category: toCategoryRef(post.category),
    sort_order: responseInteger(post.sort_order, 'post.sort_order'),
    seo_keywords: responseNullableString(post.seo_keywords, 'post.seo_keywords'),
    site_author_id: responseNullableString(post.site_author_id, 'post.site_author_id'),
    author_name: responseNullableString(post.author_name, 'post.author_name'),
    published: responseBoolean(post.published, 'post.published'),
    published_at: responseNullableString(post.published_at, 'post.published_at'),
    status: responseEnumString(post.status, 'post.status', BLOG_POST_STATUSES),
    visibility: responseEnumString(post.visibility, 'post.visibility', BLOG_VISIBILITIES),
    created_at: responseString(post.created_at, 'post.created_at'),
    updated_at: responseString(post.updated_at, 'post.updated_at'),
    cover: toCover(post.cover),
    admin_edit_url: responseNullableString(post.admin_edit_url, 'post.admin_edit_url'),
    edit_url: responseNullableString(post.edit_url, 'post.edit_url'),
    public_path: responseNullableString(post.public_path, 'post.public_path'),
    public_url: publicUrl,
    preview_url: absolutizeOrganizationUrl(organization, responseNullableString(post.preview_url, 'post.preview_url')),
    view_url: publicUrl,
  }
}

export function projectBlogPostForMcp(post: Record<string, unknown>, organization: McpExecutorContext['organization']) {
  const contentDocument = responseRecord(post.content_document, 'post.content_document')
  if (!Array.isArray(contentDocument.blocks)) invalidBlogResponse('post.content_document.blocks', 'an array')
  return {
    ...toBlogPostSummary(post, organization),
    content_blocks: contentDocument.blocks.map((block, index) => toContentBlockProjection(block, index)),
  }
}

export async function handleBlogTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case 'list_blog_authors':
      return { authors: await listSiteAuthors(organization.db, organization.organizationId) }
    case 'create_blog_author':
      return { author: await createSiteAuthor(organization.db, organization.organizationId, args.name) }
    case "list_blog_posts":
      {
        const status = optionalString(args, "status");
        const collection = optionalArticleCollection(args);
        const resource = { resource: `blog-posts:${organization.organizationId}:${status ?? ''}:${collection ?? ''}` };
        const page = await listBlogPosts(organization.db, organization.organizationId, status, organization.env, mcpPageWindow(args, resource), resource, collection);
        return { posts: page.posts.map((post) => toBlogPostSummary(post, organization)), page_info: page.page_info };
      }
    case "get_blog_post":
      {
        const post = await getBlogPost(
          organization.db,
          requiredString(args, "post_id"),
          organization.organizationId,
          organization.env,
        );
        return {
          post: projectBlogPostForMcp(post, organization),
        };
      }
    case "create_blog_post": {
      const result = await createBlogPost(
        organization.db,
        organization.userId,
        args as never,
        { organization_id: organization.organizationId, },
        organization.env,
      );
      const post = projectBlogPostForMcp(result.post, organization)
      return renderStructuredResponse(
        { post },
        post.status === 'published'
          ? withMcpLink(`Blog article "${post.title}" is already published.`, 'View article', post.public_url)
          : withMcpLink(`Saved draft blog article "${post.title}".`, 'Preview article', post.preview_url),
      )
    }
    case "update_blog_post": {
      requireAtLeastOneField(args, BLOG_UPDATE_MUTATION_FIELDS, "At least one blog mutation field is required.")
      const result = await updateBlogPost(
        organization.db,
        requiredString(args, "post_id"),
        omit(args, ["post_id", "organization_id"]) as never,
        organization.organizationId,
        organization.userId,
        organization.env,
      );
      const post = projectBlogPostForMcp(result.post, organization)
      const message = result.changed ? `Saved changes to blog article "${post.title}".` : `Blog article "${post.title}" is unchanged.`
      return renderStructuredResponse(
        { post, changed: result.changed },
        post.public_url
          ? withMcpLink(message, 'View article', post.public_url)
          : withMcpLink(message, 'Preview article', post.preview_url),
      )
    }
    case "publish_blog_post": {
      const postId = requiredString(args, "post_id")
      const lifecycle = await updateBlogLifecycle(organization.db, postId, {
        updated_at: requiredString(args, 'updated_at'),
      }, organization.organizationId, organization.userId)
      const result = await getBlogPost(organization.db, postId, organization.organizationId, organization.env)
      const summary = toBlogPostSummary(result, organization)
      const message = lifecycle.changed ? `Published blog article "${summary.title}".` : `Blog article "${summary.title}" was already published.`
      return renderStructuredResponse(
        { post: Object.fromEntries(publicationFields.map(field => [field, summary[field]])), changed: lifecycle.changed },
        withMcpLink(message, 'View article', summary.public_url),
      )
    }
    case "send_article_broadcast": {
      const broadcast = await sendArticleBroadcast(organization.db, organization.env, {
        organizationId: organization.organizationId,
        postId: requiredString(args, 'post_id'),
      })
      const message = broadcast.mode === 'provider'
        ? `Sent "${broadcast.title}" to this business’s newsletter subscribers.`
        : `"${broadcast.title}" was recorded as sent; this environment does not deliver email, so nothing reached subscribers.`
      return renderStructuredResponse({ broadcast }, withMcpLink(message, 'View article', broadcast.public_url))
    }
    case "reorder_blog_posts": {
      const collection = requiredArticleCollection(args)
      if (!Array.isArray(args.post_ids) || args.post_ids.some(id => typeof id !== 'string' || !id.trim())) {
        throw mcpProtocolError(MCP_ERROR.invalidParams, 'post_ids must contain non-empty post ids.')
      }
      await reorderArticles(organization.db, organization.organizationId, collection, args.post_ids.map(id => String(id).trim()))
      // The order that was set, read back whole: every article in the collection, in it.
      const posts: Awaited<ReturnType<typeof listBlogPosts>>['posts'] = []
      const resource = { resource: `article-order:${organization.organizationId}:${collection}` }
      for (let offset = 0, more = true; more; offset += 100) {
        const page = await listBlogPosts(organization.db, organization.organizationId, null, organization.env, { limit: 100, offset }, resource, collection)
        posts.push(...page.posts)
        more = page.page_info.has_more
      }
      return { posts: posts.map(post => toBlogPostSummary(post, organization)) }
    }
    case "list_article_categories": {
      const categories = await listArticleCategories(organization.db, organization.organizationId, requiredArticleCollection(args))
      return { categories: categories.map(toArticleCategory) }
    }
    case "create_article_category": {
      const category = await createArticleCategory(organization.db, { organizationId: organization.organizationId,
        collection: requiredArticleCollection(args), name: args.name, description: args.description, parentId: args.parent_id, actorId: organization.userId })
      return renderStructuredResponse({ category: toArticleCategory(category) }, `Created ${category.collection} category "${category.name}".`)
    }
    case "update_article_category": {
      const category = await updateArticleCategory(organization.db, { organizationId: organization.organizationId,
        categoryId: requiredString(args, 'category_id'), name: args.name, slug: args.slug, description: args.description, parentId: args.parent_id, actorId: organization.userId })
      return renderStructuredResponse({ category: toArticleCategory(category) }, `Saved category "${category.name}".`)
    }
    case "delete_article_category": {
      const categoryId = requiredString(args, 'category_id')
      await deleteArticleCategory(organization.db, { organizationId: organization.organizationId, categoryId })
      return { category_id: categoryId, deleted: true }
    }
    case "reorder_article_categories": {
      const categories = await reorderArticleCategories(organization.db, { organizationId: organization.organizationId,
        collection: requiredArticleCollection(args), parentId: args.parent_id, categoryIds: args.category_ids, actorId: organization.userId })
      return { categories: categories.map(toArticleCategory) }
    }
    case "delete_blog_post": {
      const postId = requiredString(args, "post_id");
      await deleteBlogPost(organization.db, postId, organization.organizationId);
      return { post_id: postId, deleted: true };
    }
    default:
      return NOT_HANDLED
  }
}
