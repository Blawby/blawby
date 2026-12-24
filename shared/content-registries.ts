import { CONTENT_BLOCK_TEXT_FIELDS, tenantPageBlockRegistry, type LocalizedContentFieldSegment, type TenantPageBlockType, type TenantPageField } from '../utils/tenant-page-blocks'
import { PRICING_CALCULATOR_SCHEMA } from '../utils/pricing-calculator'
import { isRecord } from '../utils/api-clients'

export { CONTENT_BLOCK_TEXT_FIELDS, expandContentFieldPath, readContentFieldValue, type ContentBlockTextField, type ContentFieldPath, type ContentTextFormat, type LocalizedContentFieldSegment } from '../utils/tenant-page-blocks'

export const CONTENT_DOCUMENT_KINDS = [
  'page',
  'article',
  'social_post',
  'qa',
] as const

export type ContentDocumentKind = typeof CONTENT_DOCUMENT_KINDS[number]

export const PUBLICATION_CONTENT_BLOCK_TYPES = [
  'heading',
  'markdown',
  'image',
  'gallery',
  'video',
  'faq',
  'how_to',
  'divider',
  'ai_assistance',
  'cta',
  'subscribe',
  'callout',
  'transcript',
] as const

export type PublicationContentBlockType = typeof PUBLICATION_CONTENT_BLOCK_TYPES[number]

// This is the publication block contract for tenant-authored text. Structural
// fields, URLs, flags, and media references are intentionally absent.
export const PUBLICATION_CONTENT_BLOCK_LOCALIZED_FIELDS = Object.fromEntries(
  PUBLICATION_CONTENT_BLOCK_TYPES.map(type => [type, CONTENT_BLOCK_TEXT_FIELDS[type].map(field => field.path)]),
) as unknown as Record<PublicationContentBlockType, ReadonlyArray<readonly LocalizedContentFieldSegment[]>>

export const CONTENT_BLOCK_TYPES = Object.keys(tenantPageBlockRegistry()) as readonly TenantPageBlockType[]

/** The block types a site page may hold: an article-only block names no page type. */
export const PAGE_CONTENT_BLOCK_TYPES = CONTENT_BLOCK_TYPES.filter(type => tenantPageBlockRegistry()[type].allowedPageTypes.length > 0)

export type ContentBlockType = TenantPageBlockType

export const LOCALIZED_RESOURCE_TYPES = [
  'organization', 'business_location', 'product', 'collection', 'article_category', 'media_asset',
] as const

export type LocalizedResourceType = typeof LOCALIZED_RESOURCE_TYPES[number]

/** JSON Schema comes from the same field registry the editor and writer use. */
function fieldSchema(key: string, field: TenantPageField): Record<string, unknown> {
  if (field.definition) return { $ref: `#/$defs/content_${field.definition}` }
  if (field.kind === 'record') return fieldsSchema(field.of ?? {})
  if (field.kind === 'list') return { type: 'array', ...(field.min !== undefined ? { minItems: field.min } : {}), items: field.of ? fieldsSchema(field.of) : { type: 'string' } }
  if (field.kind === 'number') return { type: 'integer', ...(field.min !== undefined ? { minimum: field.min } : {}), ...(field.max !== undefined ? { maximum: field.max } : {}) }
  if (field.kind === 'reference' && key.endsWith('_ids')) return { type: 'array', ...(field.min !== undefined ? { minItems: field.min } : {}), items: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' }, uniqueItems: true }
  if (field.kind === 'calculator') return PRICING_CALCULATOR_SCHEMA
  return { type: field.required ? 'string' : ['string', 'null'], ...(field.options?.length ? { enum: [...field.options.map(option => option.value), ...(!field.required ? [null] : [])] } : {}), ...(field.kind === 'markdown' || field.description ? { description: [field.kind === 'markdown' ? 'Markdown.' : '', field.description ?? ''].filter(Boolean).join(' ') } : {}) }
}

function fieldsSchema(fields: Readonly<Record<string, TenantPageField>>): Record<string, unknown> {
  const dataFields = Object.entries(fields).filter(([, field]) => field.kind !== 'media' && field.store !== 'level')
  return { type: 'object', properties: Object.fromEntries(dataFields.map(([key, field]) => [key, fieldSchema(key, field)])),
    required: dataFields.filter(([, field]) => field.required && !field.availableWhen).map(([key]) => key), additionalProperties: false }
}

// A record every block shares is defined once, beside the blocks that name it.
const sharedDefinitions = Object.fromEntries(CONTENT_BLOCK_TYPES.flatMap(type => Object.values(tenantPageBlockRegistry()[type].fields))
  .filter(field => field.definition).map(field => [`content_${field.definition}`, fieldsSchema(field.of ?? {})]))
const blockDataDefinitions = {
  ...sharedDefinitions,
  ...Object.fromEntries(CONTENT_BLOCK_TYPES.map(type => [`content_${type}`, fieldsSchema(tenantPageBlockRegistry()[type].fields)])),
}

export function contentBlockDataSchema(type: ContentBlockType) {
  return { $ref: `#/$defs/content_${type}` }
}

/** Include each referenced block contract once at the tool schema root. */
export function contentBlockSchemaDefinitions(schema: unknown, knownDefinitions: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const definitions: Record<string, unknown> = {}
  function visit(value: unknown): void {
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!isRecord(value)) return
    if (typeof value.$ref === 'string' && value.$ref.startsWith('#/$defs/')) {
      const name = value.$ref.slice('#/$defs/'.length)
      if (name.startsWith('content_') || Object.hasOwn(knownDefinitions, name)) {
        const definition = Object.hasOwn(knownDefinitions, name) ? knownDefinitions[name] : blockDataDefinitions[name]
        if (!definition) throw new Error(`Unknown block schema ${name}`)
        if (!Object.hasOwn(definitions, name)) {
          definitions[name] = definition
          visit(definition)
        }
      }
    }
    Object.values(value).forEach(visit)
  }
  visit(schema)
  return definitions
}

/** The localized fields of a catalog resource, stored as a content representation. */
export const RESOURCE_LOCALIZATIONS_SQL = `(SELECT id, organization_id, resource_type, resource_id, locale,
  metadata_json AS values_json, path AS route_path, created_at, created_by AS created_by_user_id, updated_at, updated_by AS updated_by_user_id
  FROM content_documents WHERE kind = 'resource' AND row_role = 'representation')`
