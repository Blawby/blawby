import { cancelScheduledPublication, listScheduledPublications, publicationInstant } from '~/server/domain/scheduled-publications'
import { postMutationJsonSchema, PostValidationError } from '~/shared/posts'
import type { McpToolDefinition } from './shared'
import { pageInfoObject, paginationInputSchema, postMutationResultObject, postObject, postPublishResultObject, publishOutcomeObject, publishTargetSchema, publicationScheduleObject, organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { MCP_ERROR, mcpProtocolError } from '~/server/utils/mcp-protocol'
import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { createPost, deletePost, getPost, listPosts, updatePost, type Post } from '~/server/utils/post-management'
import { failureOf, getSocialConnections, parsePublishTargets, publishPost, reconcilePostPublication, SOCIAL_CHANNELS } from '~/server/utils/social-publication'
import { MetaGraphError } from '~/server/utils/meta-graph'
import { DiscordError } from '~/server/utils/discord-bot'
import { listChannelPosts, deleteChannelPost, listDiscordChannels, parseChannelTarget, sendDiscordMessage } from '~/server/utils/social-channel-posts'
import { dashboardOrigin } from '~/server/utils/dashboard-notification-links'
import { findOrganizationById } from '~/server/utils/member-access'
import { renderStructuredResponse, withMcpLink } from '~/server/utils/mcp-render'
import { mcpPageWindow } from '~/server/utils/mcp-pagination'
import { absolutizeOrganizationUrl, attachViewUrlToRecord, NOT_HANDLED, mutationContextPayload, omit, optionalString, requiredString } from './execution'

const { media: postMediaSchema, ...postUpdateProperties } = postMutationJsonSchema.properties
const postSlugSchema = postMutationJsonSchema.properties.slug

const socialConnectionObject = {
  type: 'object',
  properties: {
    channel: { type: 'string', enum: [...SOCIAL_CHANNELS] },
    connected: { type: 'boolean' },
    target_id: { type: ['string', 'null'] },
    target_name: { type: ['string', 'null'] },
    connection_revision: { type: ['string', 'null'] },
    supported_formats: { type: 'array', items: { type: 'string' } },
    problems: { type: 'array', items: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] } },
    supported_operations: { type: 'array', items: { type: 'string', enum: ['list', 'read', 'publish', 'delete'] } },
    deletion_unavailable_reason: { type: ['string', 'null'] },
    connect_url: { type: 'string', description: 'Where a person connects or changes this account in the dashboard.' },
  },
  required: ['channel', 'connected', 'target_id', 'target_name', 'connection_revision', 'supported_formats', 'problems', 'supported_operations', 'deletion_unavailable_reason', 'connect_url'],
}

const channelTargetProperties = {
  channel: { type: 'string', enum: [...SOCIAL_CHANNELS] },
  target_id: { type: 'string', description: 'From get_social_connections.' },
  connection_revision: { type: 'string', description: 'Returned with that target.' },
} as const
const channelTargetRequired = ['channel', 'target_id', 'connection_revision']
const discordChannelInput = { type: 'string', description: 'Discord: from list_discord_channels; defaults to the connected channel.' }
const discordTargetProperties = { ...channelTargetProperties, channel: { type: 'string', enum: ['discord'] } } as const
const channelPostObject = {
  type: 'object', additionalProperties: false,
  properties: {
    channel: { type: 'string', enum: [...SOCIAL_CHANNELS] },
    target_id: { type: 'string' },
    provider_post_id: { type: 'string', description: 'Native provider identity, not a website post_id.' },
    body: { type: ['string', 'null'] },
    public_url: { type: ['string', 'null'], description: 'The provider link. A Discord message link opens only for members of that channel.' },
    published_at: { type: 'string' },
    author: { type: ['object', 'null'], description: 'Who wrote a Discord message, by Discord user id and display name; null for a Facebook Page\'s or Instagram account\'s own post.', additionalProperties: false,
      properties: { id: { type: 'string' }, name: { type: 'string' } }, required: ['id', 'name'] },
    media: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      provider_media_id: { type: ['string', 'null'] }, kind: { type: 'string', enum: ['image', 'video', 'file'], description: 'file: a Discord attachment that is neither an image nor a video, such as a PDF.' },
      public_url: { type: ['string', 'null'] }, thumbnail_url: { type: ['string', 'null'] },
    }, required: ['provider_media_id', 'kind', 'public_url', 'thumbnail_url'] } },
  },
  required: ['channel', 'target_id', 'provider_post_id', 'body', 'public_url', 'published_at', 'author', 'media'],
}

export const POSTS_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'get_social_connections',
    description: 'Read the site’s Facebook, Instagram and Discord connections, with the target_id and connection_revision other tools need.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {},
    outputSchema: {
      type: 'object',
      properties: {
        website: { type: 'object', properties: { channel: { type: 'string', enum: ['organization'] }, target_id: { type: 'string' }, label: { type: 'string' } }, required: ['channel', 'target_id', 'label'] },
        channels: { type: 'array', items: socialConnectionObject },
      },
      required: ['website', 'channels'],
    },
  }),
  organizationTool({
    name: 'list_channel_posts',
    description: 'Read live posts from a connected Facebook Page or Instagram account, or every message in a Discord channel. Needs channel, target_id and connection_revision from get_social_connections. Pass next_after as after for more.',
    domain: 'posts', minimumRole: 'admin', inputSchema: { ...channelTargetProperties, discord_channel_id: discordChannelInput, after: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
    required: channelTargetRequired,
    outputSchema: { type: 'object', properties: { posts: { type: 'array', items: channelPostObject }, next_after: { type: ['string', 'null'] } }, required: ['posts', 'next_after'] },
  }),
  organizationTool({
    name: 'list_discord_channels',
    description: 'List the connected Discord server’s channels. Needs target_id and connection_revision from get_social_connections.',
    domain: 'posts', minimumRole: 'admin', inputSchema: discordTargetProperties,
    required: channelTargetRequired,
    outputSchema: { type: 'object', properties: { channels: { type: 'array', items: { type: 'object', additionalProperties: false,
      properties: { discord_channel_id: { type: 'string' }, name: { type: 'string' }, connected: { type: 'boolean', description: 'The channel Blawby publishes posts to.' } },
      required: ['discord_channel_id', 'name', 'connected'] } } }, required: ['channels'] },
  }),
  organizationTool({
    name: 'send_discord_message',
    description: 'Send a message as the Blawby bot to a Discord channel, only when the user asks. If a retry comes minutes later, check list_channel_posts first.',
    domain: 'posts', minimumRole: 'admin',
    inputSchema: { ...discordTargetProperties, discord_channel_id: discordChannelInput, content: { type: 'string', minLength: 1, maxLength: 2000 },
      reply_to_message_id: { type: 'string', description: 'The provider_post_id to reply to.' },
      idempotency_key: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]{8,128}$' } },
    required: [...channelTargetRequired, 'content', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { post: channelPostObject }, required: ['post'] },
  }),
  organizationTool({
    name: 'delete_channel_post',
    description: 'Permanently delete a Facebook Page post or one of the Blawby bot’s Discord messages. The website post stays. Instagram posts can only be deleted in Instagram.',
    domain: 'posts', minimumRole: 'admin', inputSchema: { ...channelTargetProperties, channel: { type: 'string', enum: ['facebook', 'discord'] }, provider_post_id: { type: 'string' } },
    required: [...channelTargetRequired, 'provider_post_id'],
    outputSchema: { type: 'object', properties: {
      channel: { type: 'string', enum: ['facebook', 'discord'] }, target_id: { type: 'string' }, provider_post_id: { type: 'string' }, deleted: { type: 'boolean' },
      publication: { type: ['object', 'null'], properties: { id: { type: 'string' }, state: { type: 'string', enum: ['removed'] } }, required: ['id', 'state'] },
    }, required: ['channel', 'target_id', 'provider_post_id', 'deleted', 'publication'] },
  }),
  organizationTool({
    name: 'list_posts',
    description: 'List short website posts: scheduled by soonest, then published newest first, then drafts by last edit. Live social posts are in list_channel_posts.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {
      status: { type: 'string', enum: ['draft', 'published', 'scheduled'] },
      location_id: { type: 'string', description: 'Only posts scoped to this location.' },
      ...paginationInputSchema,
    },
    outputSchema: {
      type: 'object',
      properties: { posts: { type: 'array', items: postObject }, page_info: pageInfoObject },
      required: ['posts', 'page_info'],
    },
  }),
  organizationTool({
    name: 'get_post',
    description: 'Read a short website post, its preview link and where it was published.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: { post_id: { type: 'string' } },
    required: ['post_id'],
    outputSchema: { type: 'object', properties: { post: postObject }, required: ['post'] },
  }),
  organizationTool({
    name: 'create_post',
    description: 'Create a draft short post, such as an announcement or offer. Publish it with publish_post. For articles use create_blog_post.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {
      idempotency_key: { type: 'string', minLength: 1, maxLength: 200, description: 'Make one up; reuse only to retry.' },
      ...postUpdateProperties,
      visibility: { ...postUpdateProperties.visibility, default: 'listed', description: 'unlisted: by URL only. Does not publish.' },
      slug: postSlugSchema,
      media: postMediaSchema,
    },
    required: ['idempotency_key'],
    outputSchema: postMutationResultObject,
  }),
  organizationTool({
    name: 'update_post',
    description: 'Edit a website post. Published social posts don’t change.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {
      post_id: { type: 'string' },
      updated_at: { type: 'string', description: 'From get_post.' },
      ...postUpdateProperties,
      location_id: { ...postUpdateProperties.location_id, description: 'Omit to keep; null: the whole organization.' },
      anyOf: Object.keys(postUpdateProperties).map(field => ({ required: [field] })),
    },
    required: ['post_id', 'updated_at'],
    outputSchema: postMutationResultObject,
  }),
  organizationTool({
    name: 'publish_post',
    description: 'Publish or schedule a post to the website, Facebook, Instagram or Discord. Set published_at to schedule it or change its schedule. After provider_unreachable, use reconcile_post_publication with the ID of the matching post on its destination.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {
      post_id: { type: 'string' },
      updated_at: { type: 'string', description: 'The post\'s updated_at as you last read it.' },
      published_at: { type: 'string', format: 'date-time', description: 'A future instant. Omit to publish now.' },
      targets: { type: 'array', minItems: 1, maxItems: 1 + SOCIAL_CHANNELS.length, items: publishTargetSchema, description: 'Each channel once.' },
    },
    required: ['post_id', 'updated_at', 'targets'],
    outputSchema: postPublishResultObject,
  }),
  organizationTool({
    name: 'list_scheduled_publications',
    description: 'List scheduled articles and posts with their dates, destinations and revisions.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {},
    outputSchema: { type: 'object', properties: { publications: { type: 'array', items: {
      ...publicationScheduleObject, properties: { ...publicationScheduleObject.properties, id: { type: 'string' },
        kind: { type: 'string', enum: ['article', 'social_post'] }, title: { type: ['string', 'null'] }, updated_at: { type: 'string' } },
      required: [...publicationScheduleObject.required, 'id', 'kind', 'title', 'updated_at'],
    } } }, required: ['publications'], additionalProperties: false },
  }),
  organizationTool({
    name: 'cancel_scheduled_publication',
    description: 'Cancel a scheduled article or post before it publishes.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: { id: { type: 'string' }, updated_at: { type: 'string' } },
    required: ['id', 'updated_at'],
    outputSchema: { type: 'object', properties: { id: { type: 'string' }, updated_at: { type: 'string' }, status: { const: 'cancelled' } },
      required: ['id', 'updated_at', 'status'], additionalProperties: false },
  }),
  organizationTool({
    name: 'reconcile_post_publication',
    description: 'Check a social post on its destination and update its status, without publishing. provider_post_id must be that exact post.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: {
      publication_id: { type: 'string', description: 'From get_post.' },
      provider_post_id: { type: 'string', description: 'The provider’s ID for the post, if known.' },
    },
    required: ['publication_id'],
    outputSchema: {
      type: 'object',
      properties: { state: { const: 'published' }, publication: publishOutcomeObject },
      required: ['state', 'publication'],
      additionalProperties: false,
    },
  }),
  organizationTool({
    name: 'delete_post',
    description: 'Delete a website post. Its social posts stay; delete those with delete_channel_post.',
    domain: 'posts',
    minimumRole: 'admin',
    inputSchema: { post_id: { type: 'string' } },
    required: ['post_id'],
    outputSchema: {
      type: 'object',
      properties: { post_id: { type: 'string' }, deleted: { type: 'boolean' } },
      required: ['post_id', 'deleted'],
    },
  }),
]

/**
 * The MCP adapter for short posts: it authorizes nothing the domain does not,
 * and serializes the domain's own results. Every rule lives in
 * post-management, social-publication and social-channel-posts, which the dashboard
 * calls too.
 */

async function asMcpValidationError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof PostValidationError) throw mcpProtocolError(MCP_ERROR.invalidParams, error.message, error.data)
    throw error
  }
}

/** A draft has the path it will be published at, but no public URL until it is published. */
function forMcp(post: Post, organization: McpExecutorContext['organization']) {
  const record = {
    ...attachViewUrlToRecord(post, organization, { publicPath: post.status === 'published' ? post.public_path : null }),
    public_path: post.public_path,
    preview_url: absolutizeOrganizationUrl(organization, post.preview_url),
    publications: post.publications,
  } as Record<string, unknown>
  return Object.fromEntries(Object.keys(postObject.properties).filter(field => Object.hasOwn(record, field)).map(field => [field, record[field]]))
}

export async function handlePostsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  const env = organization.env as CloudflareEnv
  switch (toolName) {
    case 'get_social_connections': {
      const record = await findOrganizationById(env, organization.organizationId)
      if (!record) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
      return await getSocialConnections(env, organization.organizationId, { dashboardBase: dashboardOrigin(env, { orgSlug: record.slug, locationSlug: null }) })
    }
    case 'list_posts': {
      const status = optionalString(args, 'status')
      const locationId = optionalString(args, 'location_id')
      const resource = { resource: `posts:${organization.organizationId}:${status ?? ''}:${locationId ?? ''}` }
      const page = await asMcpValidationError(() => listPosts(organization.db, env, organization.organizationId, { status, locationId },
        mcpPageWindow(args, resource), resource))
      return { posts: page.posts.map(post => forMcp(post, organization)), page_info: page.page_info }
    }
    case 'get_post': {
      const postId = requiredString(args, 'post_id')
      const post = await getPost(organization.db, env, organization.organizationId, postId)
      if (!post) {
        throw new HTTPError({
          statusCode: 404,
          statusMessage: `Post '${postId}' not found in this organization. Call list_posts to inspect valid posts.`,
          data: { code: 'POST_NOT_FOUND', post_id: postId, hint: 'Call list_posts to inspect valid posts.' },
        })
      }
      return { post: forMcp(post, organization) }
    }
    case 'create_post': {
      const { post, replayed } = await asMcpValidationError(() => createPost(organization.db, env, organization.organizationId,
        { post: omit(args, ['organization_id', 'idempotency_key']), idempotencyKey: requiredString(args, 'idempotency_key') }, organization.userId))
      const message = replayed ? `Found the existing post ${post.id}.` : `Created draft post ${post.id}.`
      return renderStructuredResponse(
        { ok: true, post: forMcp(post, organization), replayed, context: await mutationContextPayload(organization, { locationId: post.location_id }) },
        post.status === 'published'
          ? withMcpLink(message, 'View post', post.canonical_url)
          : withMcpLink(message, 'Preview post', absolutizeOrganizationUrl(organization, post.preview_url)),
      )
    }
    case 'update_post': {
      const postId = requiredString(args, 'post_id')
      const post = await asMcpValidationError(() => updatePost(organization.db, env, organization.organizationId, postId,
        { changes: omit(args, ['post_id', 'organization_id', 'updated_at']), expectedUpdatedAt: requiredString(args, 'updated_at') }, organization.userId))
      if (!post) {
        throw new HTTPError({
          statusCode: 404,
          statusMessage: `Post '${postId}' not found in this organization. Call list_posts to inspect valid posts.`,
          data: { code: 'POST_NOT_FOUND', post_id: postId, hint: 'Call list_posts to inspect valid posts.' },
        })
      }
      const message = `Updated post ${post.id}.`
      return renderStructuredResponse(
        { ok: true, post: forMcp(post, organization), context: await mutationContextPayload(organization, { locationId: post.location_id }) },
        post.status === 'published'
          ? withMcpLink(message, 'View post', post.canonical_url)
          : withMcpLink(message, 'Preview post', absolutizeOrganizationUrl(organization, post.preview_url)),
      )
    }
    case 'list_scheduled_publications':
      return { publications: await listScheduledPublications(env, organization.organizationId) }
    case 'cancel_scheduled_publication':
      return cancelScheduledPublication(env, organization.organizationId, requiredString(args, 'id'), requiredString(args, 'updated_at'))
    case 'publish_post': {
      let targets
      try { targets = parsePublishTargets(args.targets) } catch (error) {
        if (error instanceof HTTPError) throw mcpProtocolError(MCP_ERROR.invalidParams, error.message)
        throw error
      }
      const publishedAt = args.published_at === undefined ? undefined : publicationInstant(args.published_at)
      const result = await publishPost(env, organization.organizationId, requiredString(args, 'post_id'),
        { expectedUpdatedAt: requiredString(args, 'updated_at'), targets, published_at: publishedAt }, organization.userId)
      if (result.publication_schedule) return renderStructuredResponse(result, `Publication scheduled for ${result.publication_schedule.published_at}.`)
      const labels = { organization: 'Website', facebook: 'Facebook', instagram: 'Instagram', discord: 'Discord' }
      const summary = result.outcomes.map(outcome => {
        const destination = labels[outcome.channel]
        const status = outcome.status === 'already_published' ? 'already published'
          : outcome.status === 'preparing' ? 'is processing the media; read get_post for its result' : outcome.status
        const line = `- ${destination} ${status}${outcome.code ? ` (${outcome.code})` : ''}.`
        return withMcpLink(line, `View on ${destination}`, outcome.public_url)
      }).join('\n')
      const failed = result.outcomes.some(outcome => outcome.status === 'failed' || outcome.status === 'skipped')
      return renderStructuredResponse(result, `${result.ok ? 'Publication complete.' : failed ? 'Publication incomplete.' : 'Publication started.'}\n\n${summary}`, undefined, failed)
    }
    case 'reconcile_post_publication': {
      const result = await reconcilePostPublication(env, organization.organizationId, requiredString(args, 'publication_id'), optionalString(args, 'provider_post_id') ?? null)
      if (result.state !== 'published') throw new HTTPError({ statusCode: 409, statusMessage: ('message' in result ? result.message : undefined) ?? result.publication.message ?? `Publication is ${result.state}`, data: { code: 'POST_PUBLICATION_INCOMPLETE' } })
      return renderStructuredResponse(result, withMcpLink('Publication confirmed.', 'View post', result.publication.public_url))
    }
    case 'list_channel_posts':
    case 'delete_channel_post':
    case 'list_discord_channels':
    case 'send_discord_message': {
      try {
        const target = parseChannelTarget(args)
        const discordChannelId = optionalString(args, 'discord_channel_id') ?? null
        if (toolName === 'list_channel_posts') {
          return await listChannelPosts(env, organization.organizationId, target, {
            after: optionalString(args, 'after') ?? null, limit: args.limit === undefined ? 25 : args.limit as number,
          }, discordChannelId)
        }
        if (toolName === 'list_discord_channels') return await listDiscordChannels(env, organization.organizationId, target)
        if (toolName === 'send_discord_message') {
          return { post: await sendDiscordMessage(env, organization.organizationId, target, {
            discordChannelId, content: requiredString(args, 'content'), replyTo: optionalString(args, 'reply_to_message_id') ?? null, idempotencyKey: requiredString(args, 'idempotency_key'),
          }) }
        }
        return await deleteChannelPost(env, organization.organizationId, target, requiredString(args, 'provider_post_id'), organization.userId)
      } catch (error) {
        if (error instanceof HTTPError && error.statusCode === 400) throw mcpProtocolError(MCP_ERROR.invalidParams, error.message)
        // The provider's own refusal, named the way publish_post names it, with
        // the place to reconnect when the connection itself is what failed.
        if (error instanceof MetaGraphError || error instanceof DiscordError) {
          const failure = failureOf(error)
          const channel = typeof args.channel === 'string' ? args.channel : null
          const record = failure.code === 'connection_error' && channel ? await findOrganizationById(env, organization.organizationId) : null
          const reconnect = record ? ` Reconnect ${channel} at ${dashboardOrigin(env, { orgSlug: record.slug, locationSlug: null })}/integrations/${channel}.` : ''
          throw new Error(`${failure.code}: ${failure.message}${reconnect}`, { cause: error })
        }
        throw error
      }
    }
    case 'delete_post': {
      const postId = requiredString(args, 'post_id')
      const deleted = await deletePost(organization.db, organization.organizationId, postId, organization.userId)
      if (!deleted) {
        throw new HTTPError({
          statusCode: 404,
          statusMessage: `Post '${postId}' not found in this organization. Call list_posts to inspect valid posts.`,
          data: { code: 'POST_NOT_FOUND', post_id: postId, hint: 'Call list_posts to inspect valid posts.' },
        })
      }
      return { post_id: postId, deleted: true }
    }
    default:
      return NOT_HANDLED
  }
}
