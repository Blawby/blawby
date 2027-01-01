import { contentBlockDataSchema, contentBlockSchemaDefinitions, contentBlockTypes, type ContentBlockType } from '~/shared/content-registries'
import { timezoneSchema } from '~/utils/timezone'
import { POSTAL_REGION_CODE_PATTERN } from '~/utils/postal-address'
import { openingHoursSchema, specialHoursSchema } from '~/shared/reservation-hours'
import type { OrganizationPermissions } from '~/utils/organization-access'
import type { McpToolRole } from '~/server/utils/mcp-auth'
import { STAY_MAP_SHARING_MODES } from '~/shared/stay-listing'
import { INDEXED_MEDIA_PLACEMENT_SLOTS, MEDIA_PLACEMENT_SLOTS, isEditableMediaPlacement, type EditableMediaPlacementOwnerType } from '~/shared/media-placement-contract'

export interface McpToolDefinition {
  name: string
  title: string
  description: string
  domain: string
  minimumRole: McpToolRole
  requiredPermissions?: OrganizationPermissions
  annotations: McpToolAnnotations
  effects: readonly McpToolEffect[]
  securitySchemes: McpToolSecurityScheme[]
  requiredEntitlement?: string
  inputSchema: Record<string, unknown>
  outputSchema: Record<string, unknown>
  fileParams?: string[]
  uiResourceUri?: string
}

export interface McpToolAnnotations {
  readOnlyHint: boolean
  openWorldHint: boolean
  destructiveHint: boolean
  idempotentHint?: boolean
  title?: string
}

export interface McpToolSecurityScheme {
  type: 'oauth2'
  scopes: string[]
}

/** Every phone a tool takes: stored as E.164, so a number without its calling code is refused. */
/** An ISO 4217 code; whether the business can charge in it is Stripe's answer. */
export const currencyCodeSchema = { type: 'string', pattern: '^[A-Z]{3}$' } as const

export const PHONE_FORMAT = 'With country code, e.g. +66812345678.'

export const MCP_TOOL_SECURITY_SCHEMES: McpToolSecurityScheme[] = [
  { type: 'oauth2', scopes: ['tenant'] },
]

export const paginationInputSchema = {
  limit: { type: 'number', minimum: 1, maximum: 100, description: 'Default 50.' },
  cursor: { type: 'string', description: 'From next_cursor.' },
}

export const pageInfoObject = {
  type: 'object',
  properties: {
    has_more: { type: 'boolean' },
    next_cursor: { type: ['string', 'null'] },
  },
  required: ['has_more', 'next_cursor'],
}

export const workspaceContextObject = {
  type: 'object',
  description: 'The business this call acted on, its public website origin, and the location the call named, or null location fields when it named none.',
  properties: {
    organization_id: { type: ['string', 'null'] },
    organization_name: { type: ['string', 'null'] },
    organization_slug: { type: ['string', 'null'] },
    organization_subdomain: { type: ['string', 'null'] },
    organization_public_url: { type: ['string', 'null'] },
    location_id: { type: ['string', 'null'] },
    location_slug: { type: ['string', 'null'] },
    location_title: { type: ['string', 'null'] },
  },
  required: ['organization_id', 'organization_name', 'organization_slug', 'organization_subdomain', 'organization_public_url', 'location_id', 'location_slug', 'location_title'],
  additionalProperties: false,
}

// --- reusable schema fragments ---



export const openingHoursInputSchema = { ...openingHoursSchema, description: '0 is Sunday. null: unknown; periods []: closed; Sunday 00:00 with no close: always open.' }
export const specialHoursInputSchema = { ...specialHoursSchema, description: 'Replace regular hours on their dates, including hours running past midnight from the day before. periods [] closes. ends_on is inclusive; null: indefinite. A closure wins; one hours entry per date.' }

/**
 * A postal address as `google.type.PostalAddress`, which is what the Places API
 * returns and what the column stores. `addressLines` is ordered and unbounded;
 * `sublocality` is a real part of a Thai address.
 */
export const postalAddressSchema = {
  type: ['object', 'null'],
  properties: {
    regionCode: { type: 'string', pattern: POSTAL_REGION_CODE_PATTERN, description: 'e.g. TH' },
    addressLines: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' }, description: 'In order.' },
    languageCode: { type: 'string', description: 'BCP-47, if known.' },
    locality: { type: 'string', description: 'Town or city.' },
    sublocality: { type: 'string', description: 'Sub-district.' },
    administrativeArea: { type: 'string', description: 'State, province or region.' },
    postalCode: { type: 'string' },
  },
  required: ['regionCode', 'addressLines'],
  additionalProperties: false,
} as const

export const locationObject = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1 },
    slug: { type: 'string', minLength: 1 },
    title: { type: 'string' },
    stay_map_sharing: { type: 'string', enum: [...STAY_MAP_SHARING_MODES], description: 'Public map precision for places to stay at this location; both choices keep their street address private.' },
    phone: { type: ['string', 'null'] },
    email: { type: ['string', 'null'] },
    website_url: { type: ['string', 'null'] },
    maps_url: { type: ['string', 'null'] },
    latitude: { type: ['number', 'null'], minimum: -90, maximum: 90 },
    longitude: { type: ['number', 'null'], minimum: -180, maximum: 180 },
    address: postalAddressSchema,
    opening_hours: openingHoursSchema,
    special_hours: specialHoursSchema,
    rating: { type: ['number', 'null'], description: 'The Google Maps listing’s rating, as last synced. The website shows the rating of the reviews the business approved.' },
    review_count: { type: ['number', 'null'], description: 'How many ratings the Google Maps listing has, as last synced.' },
    description: { type: ['string', 'null'] },
    short_description: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['active', 'inactive'], description: 'Operational state. Inactive locations are hidden. Active locations follow the website’s publication rules; business locations and live homes are counted separately for billing.' },
    timezone: timezoneSchema,
    seo_title: { type: ['string', 'null'] },
    seo_description: { type: ['string', 'null'] },
    canonical_url: { type: ['string', 'null'] },
    media: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          asset_id: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'video'] },
          public_url: { type: 'string' },
          thumbnail_url: { type: ['string', 'null'] },
          alt_text: { type: ['string', 'null'] },
          sort_order: { type: 'number' },
        },
        required: ['asset_id', 'kind', 'public_url', 'sort_order'],
      },
    },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
  },
  required: ['id', 'slug', 'title', 'stay_map_sharing', 'latitude', 'longitude', 'status', 'timezone', 'created_at', 'updated_at', 'media'],
}

export const locationMutationSummaryObject = {
  type: 'object',
  properties: {
    ok: { const: true },
    entity: { type: 'string', enum: ['location'] },
    id: { type: 'string' },
    slug: { type: 'string' },
    changed_fields: { type: 'array', items: { type: 'string' } },
    updated_at: { type: 'string' },
    context: workspaceContextObject,
  },
  required: ['ok', 'entity', 'id', 'slug', 'changed_fields', 'updated_at', 'context'],
}

/** Each branch repeats the complete object contract so connector projections retain common fields. */
export function contentBlockTypeBranches(schema: {
  properties: Record<string, unknown>
  required: readonly string[]
  additionalProperties?: boolean
}, types: readonly ContentBlockType[] = contentBlockTypes()) {
  return types.map(type => ({
    type: 'object',
    ...schema,
    title: type,
    properties: {
      ...schema.properties,
      type: { type: 'string', const: type },
      data: contentBlockDataSchema(type),
    },
    required: [...schema.required],
  }))
}

/** Fixed names, indexed patterns and cardinality come from the placement writer's registry. */
export function mediaPlacementSlotInputSchema(ownerType: EditableMediaPlacementOwnerType, options: { excludedFixedSlots?: readonly string[] } = {}) {
  // The platform hero's scene layers are written by the platform's own pages, not by a business's assistant.
  const slots = MEDIA_PLACEMENT_SLOTS[ownerType].filter(slot => !slot.startsWith('parallax_') && isEditableMediaPlacement({ owner_type: ownerType, slot })
    && !options.excludedFixedSlots?.includes(slot))
  const indexedSlots = INDEXED_MEDIA_PLACEMENT_SLOTS.filter(entry => entry.ownerType === ownerType)
    .map(entry => ({ type: 'string', pattern: entry.runtime.source, examples: [entry.sqlGlob.replace('[0-9]*', '0').replace(/\*$/, 'item_1')] }))
  if (!slots.length && !indexedSlots.length) return null
  const fixedSlots = { type: 'string', enum: slots }
  return indexedSlots.length ? { anyOf: [...(slots.length ? [fixedSlots] : []), ...indexedSlots] } : fixedSlots
}

/**
 * A block's media as a writer sends it. The same object a read returns, so a
 * block read from get_blog_post or get_site_page can be sent back verbatim:
 * only asset_id and slot are taken, the delivery fields are ignored. The input
 * used to accept the two fields alone, and a block echoed with its public_url
 * was refused as an unknown argument — which is how images went missing.
 */
export const contentBlockMediaInputObject = {
  type: 'object',
  properties: {
    asset_id: { type: 'string' },
    slot: mediaPlacementSlotInputSchema('content_block')!,
    sort_order: { type: ['number', 'null'] },
    public_url: { type: ['string', 'null'] },
    thumbnail_url: { type: ['string', 'null'] },
    kind: { type: ['string', 'null'] },
    alt_text: { type: ['string', 'null'] },
    file_name: { type: ['string', 'null'] },
    width: { type: ['number', 'null'] },
    height: { type: ['number', 'null'] },
  },
  required: ['asset_id'],
  additionalProperties: false,
}

export const contentBlockMediaInputRef = { $ref: '#/$defs/content_block_media' }
const contentBlockKnownDefinitions = { content_block_media: contentBlockMediaInputObject }

/** A block's own timestamp as a read returns it. Accepted on a whole-document write so a read can be sent back verbatim; the document's updated_at is the concurrency token there. */
export const contentBlockUpdatedAtInput = { type: ['string', 'null'], description: 'As read.' }

/** The cover: the document's `cover` picture, or null when it has none. */
export const coverObject = {
  type: ['object', 'null'],
  properties: {
    asset_id: { type: 'string' },
    public_url: { type: ['string', 'null'] },
    thumbnail_url: { type: ['string', 'null'] },
    kind: { type: ['string', 'null'] },
    alt_text: { type: ['string', 'null'] },
    width: { type: ['number', 'null'] },
    height: { type: ['number', 'null'] },
  },
  required: ['asset_id', 'public_url', 'thumbnail_url', 'kind', 'alt_text', 'width', 'height'],
  additionalProperties: false,
}

const contentBlockProperties = {
  id: { type: 'string' },
  parent_block_id: { type: ['string', 'null'] },
  type: { type: 'string', enum: [...contentBlockTypes()] },
  source_block_id: { type: ['string', 'null'] },
  position: { type: 'integer' },
  level: { type: ['number', 'null'] },
  data: { type: 'object' },
  media: { type: 'array', items: contentBlockMediaInputRef },
  updated_at: { type: 'string', description: 'The block\'s own timestamp, as read.' },
}
const contentBlockRequired = ['id', 'parent_block_id', 'type', 'level', 'data', 'media', 'updated_at']

export const contentBlockObject = {
  type: 'object',
  properties: contentBlockProperties,
  required: contentBlockRequired,
  additionalProperties: false,
  anyOf: contentBlockTypeBranches({ properties: contentBlockProperties, required: contentBlockRequired, additionalProperties: false }),
}

/** An article's category as posts carry it. */
export const articleCategoryRefObject = {
  type: ['object', 'null'],
  properties: { id: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' } },
  required: ['id', 'name', 'slug'],
  additionalProperties: false,
} as const

/** One of a collection's categories, as the category tools return it. */
export const articleCategoryObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    collection: { type: 'string', enum: ['blog', 'docs'] },
    name: { type: 'string' },
    slug: { type: 'string', description: "The category page's address: /blog/category/{slug} or /docs/category/{slug}. It does not change when the category is renamed." },
    description: { type: ['string', 'null'] },
    parent_id: { type: ['string', 'null'], description: 'The category it sits under; null at the top level.' },
    sort_order: { type: 'integer', description: 'Its place among its siblings.' },
    article_count: { type: 'integer', description: 'Articles in the category itself, drafts included.' },
    child_count: { type: 'integer', description: 'Subcategories directly under it.' },
  },
  required: ['id', 'collection', 'name', 'slug', 'description', 'parent_id', 'sort_order', 'article_count', 'child_count'],
  additionalProperties: false,
} as const

export const publishTargetSchema = {
  anyOf: [
    { type: 'object', additionalProperties: false, properties: { channel: { enum: ['organization'] } }, required: ['channel'], description: 'The organization\'s website.' },
    {
      type: 'object', additionalProperties: false,
      properties: {
        channel: { enum: ['facebook', 'instagram', 'discord'] },
        target_id: { type: 'string', description: 'From get_social_connections.' },
        connection_revision: { type: 'string', description: 'Returned with it.' },
      },
      required: ['channel', 'target_id', 'connection_revision'],
    },
  ],
} as const

export const publishOutcomeObject = {
  type: 'object',
  properties: {
    channel: { type: 'string', enum: ['organization', 'facebook', 'instagram', 'discord'] },
    target_id: { type: 'string' },
    status: { type: 'string', enum: ['published', 'already_published', 'preparing', 'failed', 'skipped'] },
    publication_id: { type: 'string' },
    public_url: { type: ['string', 'null'] },
    code: { type: 'string' },
    message: { type: 'string' },
  },
  required: ['channel', 'target_id', 'status'],
  additionalProperties: false,
}

export const publicationScheduleObject = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['scheduled', 'published', 'failed', 'cancelled'] },
    published_at: { type: 'string' },
    targets: { type: 'array', items: publishTargetSchema },
    outcomes: { type: 'array', items: publishOutcomeObject },
  },
  required: ['status', 'published_at'],
  additionalProperties: false,
}

const nullablePublicationSchedule = { anyOf: [publicationScheduleObject, { type: 'null' }] }

export const blogPostObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    slug: { type: 'string' },
    excerpt: { type: ['string', 'null'] },
    collection: { type: 'string', enum: ['blog', 'docs'] },
    category: articleCategoryRefObject,
    sort_order: { type: 'integer' },
    seo_keywords: { type: ['string', 'null'] },
    site_author_id: { type: ['string', 'null'] },
    author_name: { type: ['string', 'null'] },
    published: { type: 'boolean' },
    published_at: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['draft', 'published', 'scheduled'] },
    publication_schedule: nullablePublicationSchedule,
    visibility: { type: 'string', enum: ['listed', 'unlisted'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    cover: coverObject,
    admin_edit_url: { type: ['string', 'null'] },
    edit_url: { type: ['string', 'null'] },
    public_path: { type: ['string', 'null'] },
    public_url: { type: ['string', 'null'] },
    preview_url: { type: ['string', 'null'] },
    view_url: { type: ['string', 'null'] },
    blocks: { type: 'array', items: contentBlockObject },
  },
  required: [
    'id', 'title', 'slug', 'excerpt', 'collection', 'category', 'sort_order',
    'seo_keywords', 'site_author_id', 'author_name',
    'published', 'published_at', 'status', 'visibility',
    'created_at', 'updated_at', 'cover', 'admin_edit_url', 'edit_url',
    'public_path', 'public_url', 'preview_url', 'view_url',
    'blocks',
  ],
  additionalProperties: false,
}

export const blogPostSummaryObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    slug: { type: 'string' },
    excerpt: { type: ['string', 'null'] },
    collection: { type: 'string', enum: ['blog', 'docs'] },
    category: articleCategoryRefObject,
    sort_order: { type: 'integer' },
    seo_keywords: { type: ['string', 'null'] },
    site_author_id: { type: ['string', 'null'] },
    author_name: { type: ['string', 'null'] },
    published: { type: 'boolean' },
    published_at: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['draft', 'published', 'scheduled'] },
    publication_schedule: nullablePublicationSchedule,
    visibility: { type: 'string', enum: ['listed', 'unlisted'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    cover: coverObject,
    admin_edit_url: { type: ['string', 'null'] },
    edit_url: { type: ['string', 'null'] },
    public_path: { type: ['string', 'null'] },
    public_url: { type: ['string', 'null'] },
    preview_url: { type: ['string', 'null'] },
    view_url: { type: ['string', 'null'] },
  },
  required: [
    'id', 'title', 'slug', 'excerpt', 'collection', 'category', 'sort_order',
    'seo_keywords', 'site_author_id', 'author_name',
    'published', 'published_at', 'status', 'visibility',
    'created_at', 'updated_at', 'cover', 'admin_edit_url', 'edit_url',
    'public_path', 'public_url', 'preview_url', 'view_url',
  ],
  additionalProperties: false,
}

export const blogPostMutationResultObject = {
  type: 'object',
  properties: {
    post: blogPostObject,
  },
  required: ['post'],
  additionalProperties: false,
}

const postPublicationObject = {
  type: 'object',
  description: 'One external publication of this post. Private to the organization.',
  properties: {
    id: { type: 'string', description: 'The publication_id reconcile_post_publication takes.' },
    channel: { type: 'string', enum: ['facebook', 'instagram', 'discord'] },
    target_id: { type: 'string' },
    state: { type: 'string', enum: ['preparing', 'publishing', 'published', 'failed', 'unknown', 'removed'] },
    provider_post_id: { type: ['string', 'null'] },
    public_url: { type: ['string', 'null'], description: 'The provider\'s own permalink, when it returned one. A Discord message link opens only for members of that channel.' },
    code: { type: ['string', 'null'] },
    message: { type: ['string', 'null'] },
    published_at: { type: ['string', 'null'] },
    local_content_changed: { type: 'boolean', description: 'The website copy changed after this was sent. The external post was not edited.' },
  },
  required: ['id', 'channel', 'target_id', 'state', 'provider_post_id', 'public_url', 'code', 'message', 'published_at', 'local_content_changed'],
  additionalProperties: false,
}

export const postObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    organization_id: { type: 'string' },
    location_id: { type: ['string', 'null'] },
    slug: { type: 'string' },
    title: { type: ['string', 'null'] },
    body: { type: ['string', 'null'] },
    call_to_action: { anyOf: [{ type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' } }, required: ['label', 'url'], additionalProperties: false }, { type: 'null' }] },
    status: { type: 'string', enum: ['draft', 'published'] },
    visibility: { type: 'string', enum: ['listed', 'unlisted'] },
    published_at: { type: ['string', 'null'] },
    public_path: { type: 'string' },
    canonical_url: { type: ['string', 'null'] },
    preview_url: { type: ['string', 'null'], description: 'A signed link to the draft as visitors will see it.' },
    public_url: { type: ['string', 'null'] },
    view_url: { type: ['string', 'null'] },
    media: {
      type: 'array',
      description: 'Cover, then gallery, in order.',
      items: {
        type: 'object',
        properties: {
          asset_id: { type: 'string' },
          public_url: { type: 'string' },
          thumbnail_url: { type: ['string', 'null'] },
          kind: { type: 'string', enum: ['image', 'video'] },
          slot: { type: 'string', enum: ['cover', 'gallery'] },
          sort_order: { type: 'number' },
          alt_text: { type: ['string', 'null'] },
          width: { type: ['number', 'null'] },
          height: { type: ['number', 'null'] },
          mime_type: { type: ['string', 'null'] },
          duration: { type: ['number', 'null'] },
          updated_at: { type: 'string' },
        },
        required: ['asset_id', 'public_url', 'kind', 'slot', 'sort_order'],
      },
    },
    publications: { type: 'array', items: postPublicationObject },
    publication_schedule: nullablePublicationSchedule,
    created_at: { type: 'string' },
    updated_at: { type: 'string', description: 'The updated_at update_post and publish_post take.' },
  },
  required: ['id', 'slug', 'status', 'visibility', 'media', 'publications', 'updated_at'],
}

export const postMutationResultObject = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    post: postObject,
    replayed: { type: 'boolean', description: 'True when this idempotency_key had already created the post.' },
    context: workspaceContextObject,
  },
  required: ['ok', 'post'],
}

export const postPublishResultObject = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'True when a schedule is saved or every requested destination is published.' },
    post_id: { type: 'string' },
    updated_at: { type: 'string' },
    outcomes: { type: 'array', items: publishOutcomeObject },
    publication_schedule: publicationScheduleObject,
  },
  required: ['ok', 'post_id', 'updated_at', 'outcomes'],
  additionalProperties: false,
}

export const mediaAssetObject = {
  type: 'object',
  properties: {
    asset_id: { type: 'string' },
    kind: { type: 'string', enum: ['image', 'video', 'file'] },
    provider: { type: 'string' },
    source: { type: 'string' },
    public_url: { type: ['string', 'null'] },
    thumbnail_url: { type: ['string', 'null'] },
    alt_text: { type: ['string', 'null'] },
    category: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['pending', 'active', 'deleted', 'failed'] },
    file_name: { type: ['string', 'null'] },
    created_at: { type: 'string' },
  },
  required: ['asset_id', 'kind', 'provider', 'source', 'status'],
}

export const currentUserObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    is_platform_admin: { type: 'boolean' },
  },
  required: ['id', 'is_platform_admin'],
}

export const fileReferenceObject = {
  type: 'object',
  properties: {
    download_url: { type: 'string' },
    file_id: { type: 'string' },
    mime_type: { type: 'string' },
    file_name: { type: 'string' },
  },
  required: ['download_url', 'file_id'],
}

export const fileInput = {
  ...fileReferenceObject,
  description: 'download_url: https or a base64 data: URL. file_id: any name.',
}

export const resolvedMediaAssetObject = {
  type: 'object',
  properties: {
    asset_id: { type: 'string' },
    kind: { type: 'string', enum: ['image', 'video', 'file'] },
    public_url: { type: 'string' },
    thumbnail_url: { type: ['string', 'null'] },
    mime_type: { type: ['string', 'null'] },
    width: { type: ['number', 'null'] },
    height: { type: ['number', 'null'] },
    duration: { type: ['number', 'null'] },
    alt_text: { type: ['string', 'null'] },
    provider: { type: 'string' },
    status: { type: 'string', enum: ['active'] },
  },
  required: ['asset_id', 'kind', 'public_url', 'status'],
}

export const qaItemObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    question: { type: 'string' },
    answer: { type: ['string', 'null'] },
    sort_order: { type: 'number' },
    location_id: { type: ['string', 'null'] },
    source: { type: 'string' },
    status: { type: 'string', enum: ['published', 'hidden'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
  },
  required: ['id', 'question', 'answer', 'sort_order', 'location_id', 'source', 'status', 'created_at', 'updated_at'],
}

export const reviewObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    author_name: { type: ['string', 'null'] },
    rating: { type: 'number' },
    title: { type: ['string', 'null'] },
    content: { type: ['string', 'null'] },
    owner_reply: { type: ['string', 'null'] },
    source: { type: 'string' },
    status: { type: 'string' },
    created_at: { type: ['string', 'null'] },
    updated_at: { type: 'string' },
    location_id: { type: ['string', 'null'] },
    collection_method: { type: ['string', 'null'] },
    original_review_date: { type: ['string', 'null'] },
    original_reference: { type: ['string', 'null'] },
    publication_authorized: { type: 'boolean' },
    verified: { type: 'boolean' },
    private_feedback: { type: ['string', 'null'], description: 'What the guest told the business privately. Never published.' },
    category_ratings: {
      type: 'array',
      description: "The guest's optional 1-5 scores for the visit's fixed questions; a skipped question has no entry.",
      items: { type: 'object', properties: { category: { type: 'string' }, rating: { type: 'number' } }, required: ['category', 'rating'] },
    },
  },
  required: ['id', 'rating', 'source', 'status', 'created_at', 'updated_at', 'publication_authorized', 'verified'],
}

export const organizationSummaryItem = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string', description: 'Business name, or the subdomain slug when it has none.' },
    subdomain: { type: ['string', 'null'] },
    slug: { type: ['string', 'null'], description: 'Organization slug. Use the location slug from list_locations for /dashboard/{organization_slug}/locations/{location_slug}' },
    public_url: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['active', 'inactive', 'suspended'] },
    active: { type: 'boolean', description: 'True when this is the currently active MCP organization context.' },
  },
  required: ['id', 'name', 'status', 'active'],
}

export const locationListItemObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    slug: { type: 'string' },
    title: { type: 'string' },
    place_name: { type: ['string', 'null'], description: 'The neighbourhood this location\'s address names, or its town. Derived from the address; call get_location for the address itself.' },
    status: { type: 'string' },
    active: { type: 'boolean', description: 'True when this is the currently active MCP location context.' },
  },
  required: ['id', 'slug', 'title', 'status', 'active'],
}

export const organizationListItemObject = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: ['string', 'null'] },
    slug: { type: ['string', 'null'] },
    active: { type: 'boolean', description: 'True when this is the currently active MCP organization context.' },
  },
  required: ['id', 'active'],
}

// ---

export const organizationIdSchema = {
  organization_id: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'ID from list_organizations, not a name or URL. Omit to use the selected business.' },
}

export const MCP_TOOL_RESULT_DESCRIPTION = 'Success fields for this operation. A failure returns MCP isError: true with text content explaining the reason; execution errors may include status, code and recovery fields. Failed results do not use this success schema.'

export function organizationTool(definition: Omit<RawMcpToolDefinition, 'inputSchema' | 'outputSchema'> & {
  inputSchema?: Record<string, unknown>
  required?: string[]
  outputSchema: Record<string, unknown>
}): McpToolDefinition {
  const { oneOf, anyOf, allOf, $defs, ...propertyDefs } = definition.inputSchema ?? {}
  const properties = {
    ...organizationIdSchema,
    ...propertyDefs,
  }
  const required = [...(definition.required ?? [])]
  const combinators: Record<string, unknown> = {}
  if (oneOf !== undefined) combinators.oneOf = oneOf
  if (anyOf !== undefined) combinators.anyOf = anyOf
  if (allOf !== undefined) combinators.allOf = allOf
  const definitions = { ...contentBlockSchemaDefinitions(definition.inputSchema, contentBlockKnownDefinitions), ...($defs as Record<string, unknown> | undefined) }
  return withToolAnnotations({
    name: definition.name,
    title: definition.title,
    description: definition.description,
    domain: definition.domain,
    minimumRole: definition.minimumRole,
    requiredPermissions: definition.requiredPermissions,
    requiredEntitlement: definition.requiredEntitlement,
    inputSchema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
      ...combinators,
      ...(Object.keys(definitions).length ? { $defs: definitions } : {}),
    },
    outputSchema: { ...definition.outputSchema, $defs: { ...contentBlockSchemaDefinitions(definition.outputSchema, contentBlockKnownDefinitions), ...(definition.outputSchema.$defs as Record<string, unknown> | undefined) } },
    fileParams: definition.fileParams,
    uiResourceUri: definition.uiResourceUri,
  })
}

export function globalTool(definition: RawMcpToolDefinition | McpToolDefinition): McpToolDefinition {
  if ('annotations' in definition && 'securitySchemes' in definition) {
    // Validate that both fields exist AND are properly structured
    const hasValidAnnotations = definition.annotations && typeof definition.annotations === 'object'
    const hasValidSecuritySchemes = definition.securitySchemes && Array.isArray(definition.securitySchemes) && definition.securitySchemes.length > 0
    if (hasValidAnnotations && hasValidSecuritySchemes) {
      // Re-validate even on this pre-built-definition path — a caller could
      // hand in annotations that never passed through withToolAnnotations.
      validateToolAnnotations(definition.name, definition.annotations)
      return { ...definition, inputSchema: { ...definition.inputSchema, additionalProperties: false } }
    }
  }

  return withToolAnnotations(definition)
}

export type RawMcpToolDefinition = Omit<McpToolDefinition, 'annotations' | 'securitySchemes' | 'title' | 'effects'> & { title?: string }

// Classify the complete supported contract, including optional branches.
// MCP calls an update destructive when it can overwrite or remove existing
// state. W is reserved for additive writes; D includes ordinary property edits.
// Hosting alone is not open-world. Private account and draft operations stay
// bounded; publishing or changing public website content, guest messages,
// public social audiences and host file downloads cross that scope.
// These effects classify optional branches too. Keep them next to the hints:
// the same destructive write can send, publish, remove data or grant access.
// Only the MCP-defined hints go over the wire.
export type McpToolEffect = 'send' | 'publish' | 'delete' | 'payment' | 'access' | 'spend'
type ReviewedAnnotations = McpToolAnnotations & { effects: readonly McpToolEffect[] }

const R = Object.freeze({
  effects: [],
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
  destructiveHint: false,
})
const W = { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false } as const
const D = { ...W, destructiveHint: true } as const
const publicEdit = { ...D, openWorldHint: true } as const
const publish = { ...publicEdit, effects: ['publish'] } as const
const send = { ...publicEdit, effects: ['send'] } as const
const remove = { ...publicEdit, effects: ['publish', 'delete'] } as const
const ad = { ...publicEdit, effects: ['spend'] } as const

/** Submission-review contract. Every real public tool is listed explicitly. */
export const EXPECTED_TOOL_ANNOTATIONS = {
  get_website_draft: R,
  save_website_draft: { ...D, idempotentHint: true, effects: [] },
  publish_website: { ...publicEdit, effects: ['send', 'publish'] },
  create_qa: { ...W, openWorldHint: true, effects: ['publish'] },
  update_qa: publish,
  delete_qa: remove,
  get_member_scheduling: R,
  set_member_scheduling: publish,
  set_member_busy_calendars: { ...publicEdit, effects: ['publish', 'access'] },
  get_member_public_profile: R,
  update_member_public_profile: publish,
  get_payment_summary: R,
  list_payments: R,
  get_payment: R,
  get_payment_payouts: R,
  get_payments_dashboard_link: R,
  list_memberships: R,
  cancel_membership: { ...publicEdit, idempotentHint: true, effects: ['payment', 'access'] },
  create_product_session: { ...W, openWorldHint: true, idempotentHint: true, effects: ['publish'] },
  create_inquiry: { ...publicEdit, idempotentHint: true, effects: ['send'] },
  list_career_jobs: R,
  get_career_job: R,
  create_career_job: { ...W, effects: [] },
  update_career_job: publish,
  update_product_session: publish,
  create_product_booking: { ...publicEdit, idempotentHint: true, effects: ['send', 'publish'] },
  get_product_booking: R,
  list_product_bookings: R,
  list_unpaid_bookings: R,
  list_product_booking_sessions: R,
  confirm_product_booking: { ...publicEdit, idempotentHint: true, effects: ['send', 'publish'] },
  update_product_booking: { ...publicEdit, effects: ['send', 'publish', 'payment', 'access'] },
  reject_product_booking: { ...publicEdit, idempotentHint: true, effects: ['send', 'publish', 'payment'] },
  cancel_product_booking: { ...publicEdit, idempotentHint: true, effects: ['send', 'publish', 'payment'] },
  request_product_booking_change: { ...publicEdit, idempotentHint: true, effects: ['send', 'publish'] },
  // Sending makes it the booking's agreement, replacing one still being signed.
  send_booking_agreement: { ...publicEdit, effects: ['send', 'delete'] },
  // A change to the deposit can replace its payment request: the guest is messaged, and a saved payment method is charged the new amount.
  set_booking_deposit: { ...publicEdit, idempotentHint: true, effects: ['send', 'payment'] },
  record_booking_deposit: { ...publicEdit, idempotentHint: true, effects: ['send', 'payment'] },
  delete_booking_deposit_entry: { ...publicEdit, effects: ['send', 'delete', 'payment'] },
  get_stay_calendar: R,
  // A receipt change can replace a Stripe invoice for the remaining monthly rent.
  record_stay_payment: { ...publicEdit, idempotentHint: true, effects: ['payment'] },
  // Messages the guest a page to pay on, closing an unpaid request before it.
  request_money: { ...publicEdit, idempotentHint: true, effects: ['send', 'payment'] },
  // Pushes availability for both homes to their channels.
  move_stay: { ...publicEdit, effects: ['send', 'publish'] },
  delete_stay_payment: { ...publicEdit, effects: ['delete', 'payment'] },
  list_airbnb_listings: R,
  get_airbnb_listing: R,
  // Makes the listing public on Airbnb through Channex; a listed one stays listed.
  publish_airbnb_listing: { ...publicEdit, idempotentHint: true, effects: ['publish'] },
  // Sync imports listings as homes. Stopping sync keeps existing homes and reservations.
  sync_airbnb_listings: { ...publicEdit, effects: ['publish', 'spend'] },
  // Repeating a percentage change compounds the price.
  set_stay_nights: remove,
  list_seasonal_rules: R,
  // Saving or deleting a rule changes every coming night it is on, at each home's channel too.
  save_seasonal_rule: publish,
  delete_seasonal_rule: remove,
  list_message_templates: R,
  create_message_template: send,
  update_message_template: send,
  delete_message_template: { ...D, effects: ['delete'] },
  get_guest_messaging_context: R,
  list_scheduled_guest_messages: R,
  cancel_scheduled_guest_message: { ...D, effects: ['delete'] },
  resend_scheduled_guest_message: send,
  schedule_guest_reply: send,
  update_menu: { ...publicEdit, idempotentHint: true, effects: ['publish'] },
  create_blog_post: { ...publicEdit, idempotentHint: true, effects: ['publish'] },
  create_location: { ...W, openWorldHint: true, idempotentHint: true, effects: ['publish'] },
  create_post: { ...D, idempotentHint: true, effects: [] },
  create_product: { ...W, openWorldHint: true, idempotentHint: true, effects: ['publish', 'spend'] },
  create_site_page: { ...W, openWorldHint: true, effects: ['publish'] },
  delete_blog_post: remove,
  delete_media_asset: remove,
  delete_post: remove,
  delete_product: { ...publicEdit, effects: ['publish', 'delete', 'spend'] },
  delete_resource_localization: remove,
  get_blog_post: R,
  list_conversations: R,
  get_conversation: R,
  submit_guest_review: { ...publicEdit, effects: ['send', 'publish'] },
  send_message: { ...publicEdit, idempotentHint: true, effects: ['send'] },
  set_conversation_state: { ...D, idempotentHint: true, effects: [] },
  list_conversation_recipients: R,
  start_conversation: { ...W, idempotentHint: true, effects: ['access'] },
  update_conversation_group: { ...D, idempotentHint: true, effects: ['access'] },
  get_location: R,
  get_post: R,
  get_product: R,
  get_resource_localization: R,
  get_organization: R,
  get_organization_analytics: R,
  query_google_analytics: R,
  get_google_analytics_config: R,
  query_search_console: R,
  list_youtube_videos: R,
  get_youtube_video: R,
  get_youtube_transcript: R,
  list_media_assets: R,
  get_organization_settings: R,
  get_site_page: R,
  get_workspace_context: R,
  list_blog_posts: R,
  list_qa: R,
  list_reviews: R,
  list_locations: R,
  list_posts: R,
  // Asks Meta whether each saved connection's access still works.
  get_social_connections: R,
  // Reads Meta, and records what the read proves about one publication.
  reconcile_post_publication: { ...D, effects: [] },
  list_channel_posts: R,
  list_discord_channels: R,
  send_discord_message: send,
  delete_channel_post: remove,
  list_organization_locales: R,
  list_organization_members: R,
  invite_organization_member: { ...publicEdit, effects: ['send', 'access'] },
  update_organization_member_role: { ...D, effects: ['access'] },
  remove_organization_member: { ...D, effects: ['delete', 'access'] },
  cancel_organization_invitation: { ...D, effects: ['access'] },
  add_organization_language: { ...D, idempotentHint: true, effects: [] },
  set_product_publication: { ...publicEdit, effects: ['publish', 'spend'] },
  update_home_accessibility: publish,
  update_home_rooms: remove,
  update_home_team: { ...publicEdit, idempotentHint: true, effects: ['send', 'access'] },
  update_organization_language: { ...publicEdit, idempotentHint: true, effects: ['publish'] },
  delete_organization_language: { ...D, idempotentHint: true, effects: ['delete'] },
  list_organizations: R,
  list_site_pages: R,
  // Emails every Product News subscriber through a Resend Broadcast.
  send_article_broadcast: send,
  publish_post: { ...publicEdit, effects: ['send', 'publish'] },
  list_scheduled_publications: R,
  cancel_scheduled_publication: { ...D, effects: ['delete'] },
  put_resource_localization: publish,
  set_consultation_mode: publish,
  set_media: remove,
  set_workspace_context: { ...D, effects: [] },
  update_blog_post: remove,
  update_location: { ...publicEdit, effects: ['publish', 'delete', 'spend'] },
  get_calendar: R,
  block_dates: remove,
  open_dates: remove,
  update_media_asset: publish,
  update_post: publish,
  update_product: { ...publicEdit, effects: ['send', 'publish', 'delete', 'spend'] },
  get_product_agreement_template: R,
  set_product_agreement_template: { ...D, effects: ['delete'] },
  update_organization_settings: remove,
  update_site_page: remove,
  delete_site_page: remove,
  list_redirects: R,
  create_redirects: { ...W, openWorldHint: true, effects: ['publish'] },
  delete_redirect: remove,
  save_media_attachment: { ...remove, idempotentHint: true },
  list_products: R,
  list_collections: R,
  create_collection: { ...W, openWorldHint: true, effects: ['publish'] },
  update_collection: remove,
  delete_collection: remove,
  list_blog_authors: R,
  create_blog_author: { ...W, openWorldHint: true, effects: ['publish'] },
  list_article_categories: R,
  // An empty category is not shown publicly, and only an empty one can be created or deleted here.
  create_article_category: { ...W, effects: [] },
  update_article_category: publish,
  delete_article_category: { ...D, effects: ['delete'] },
  get_product_catalog_localization: R,
  list_google_ads_campaigns: R,
  get_google_ads_campaign: R,
  query_google_ads_report: R,
  query_google_ads_change_history: R,
  get_campaign_delivery_diagnostics: R,
  list_conversion_actions: R,
  get_conversion_tracking_health: R,
  list_google_ads_ads: R,
  list_google_ads_keywords: R,
  list_google_ads_sitelinks: R,
  // Ad copy sent to the provider's ad review cannot be recalled.
  create_google_ads_search_campaign: ad,
  update_google_ads_campaign: ad,
  duplicate_google_ads_search_campaign: ad,
  assign_google_ads_campaign_budget: ad,
  create_google_ads_ad_group: ad,
  update_google_ads_ad_group: ad,
  add_google_ads_keywords: ad,
  update_google_ads_keywords: { ...publicEdit, effects: ['delete', 'spend'] },
  create_google_ads_responsive_search_ad: ad,
  update_google_ads_responsive_search_ad: ad,
  upsert_google_ads_sitelinks: { ...publicEdit, effects: ['delete', 'spend'] },
  update_google_ads_conversion_action: ad,
  list_meta_ads_campaigns: R,
  query_meta_ads_report: R,
  create_meta_ads_campaign: ad,
  update_meta_ads_campaign: ad,
  list_tasks: R,
  // Tells the assignee by their own notification settings.
  create_task: { ...publicEdit, idempotentHint: true, effects: ['send', 'access'] },
  update_task: { ...publicEdit, effects: ['send', 'access'] },
  // Both status actions post to the existing private job conversation when present.
  complete_task: { ...D, effects: ['send'] },
  skip_task: { ...D, effects: ['send'] },
  list_opportunities: R,
  get_home_turnover_checklist: R,
  // Replaces the home's checklist and its reference photos; a new item gets a new id each time.
  set_home_turnover_checklist: { ...D, effects: ['delete'] },
  get_turnover_requirements: R,
  list_turnover_submissions: R,
  get_turnover_submission_photos: R,
  get_home_team: R,
  get_inventory: R,
  // These settings change the delivery choices and availability shoppers see.
  set_inventory: publish,
  list_shipping_zones: R,
  save_shipping_zone: remove,
  delete_shipping_zone: remove,
  set_pickup: publish,
  list_orders: R,
  mark_order_ready: { ...publicEdit, idempotentHint: true, effects: ['send'] },
  // Closes the order's ship task and takes it off the open list, and tells the buyer.
  fulfill_order: send,
} as const satisfies Record<string, ReviewedAnnotations>

export function buildToolAnnotationsByName() {
  return new Map<string, ReviewedAnnotations>(Object.entries(EXPECTED_TOOL_ANNOTATIONS))
}

export const TOOL_ANNOTATIONS_BY_NAME = buildToolAnnotationsByName()

export function validateToolAnnotations(name: string, annotations: McpToolAnnotations): void {
  // ChatGPT Apps submission review requires every tool to declare all three
  // hints explicitly. A future classification that forgets openWorldHint or
  // destructiveHint must fail at module load.
  if (typeof annotations.readOnlyHint !== 'boolean' || typeof annotations.openWorldHint !== 'boolean' || typeof annotations.destructiveHint !== 'boolean') {
    throw new Error(`Tool "${name}" must declare readOnlyHint, openWorldHint and destructiveHint explicitly.`)
  }

  if (annotations.readOnlyHint === true) {
    // openWorldHint is independent of readOnlyHint — a read-only tool (e.g. a
    // web search) can legitimately be open-world. destructiveHint is the one
    // that's genuinely incompatible with read-only: a tool that only reads
    // cannot also delete, overwrite, or otherwise mutate state.
    if (annotations.destructiveHint) {
      throw new Error(`Read-only tool "${name}" cannot declare destructiveHint as true.`)
    }
  }
}

// Proper nouns and abbreviations in tool names, as the derived title spells them.
const TOOL_TITLE_WORDS: Record<string, string> = { google: 'Google', meta: 'Meta', ads: 'Ads', qa: 'Q&A', airbnb: 'Airbnb', discord: 'Discord', youtube: 'YouTube' }

export function withToolAnnotations(definition: RawMcpToolDefinition): McpToolDefinition {
  const annotations = TOOL_ANNOTATIONS_BY_NAME.get(definition.name)
  if (!annotations) {
    throw new Error(`Missing MCP tool annotation classification for "${definition.name}".`)
  }

  validateToolAnnotations(definition.name, annotations)
  const { effects, ...hints } = annotations
  const action = definition.name.split('_').map(word => TOOL_TITLE_WORDS[word] ?? word).join(' ')
  const title = definition.title?.trim() || action.charAt(0).toUpperCase() + action.slice(1)

  return {
    ...definition,
    title,
    inputSchema: { ...definition.inputSchema, additionalProperties: false },
    outputSchema: {
      ...definition.outputSchema,
      description: [definition.outputSchema.description, MCP_TOOL_RESULT_DESCRIPTION].filter(Boolean).join(' '),
    },
    securitySchemes: MCP_TOOL_SECURITY_SCHEMES,
    annotations: { title, ...hints },
    effects,
  }
}

