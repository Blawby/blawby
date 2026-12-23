import { CONTENT_DOCUMENT_KINDS, LOCALIZED_RESOURCE_TYPES } from '~/shared/content-registries'
import type { McpToolDefinition } from './shared'
import { contentBlockObject, organizationTool, workspaceContextObject } from './shared'
import { CONTENT_DOCUMENT_BLOCKS_SCHEMA } from './content'
import { localizedResourceValuesSchema } from '~/server/utils/localization-registry'
import { PRODUCT_KINDS, productDetailsSchema } from '~/shared/product-details'
import type { McpExecutorContext } from './execution'
import type { CloudflareEnv } from '~/server/utils/auth'
import {
  deleteLocalization,
  getProductCatalogLocalization,
  getLocalizationForAuthoring,
  putLocalizationForAuthoring,
  replaceResourceLocalizations,
} from '~/server/utils/localization'
import { listOrganizationLocales } from '~/server/utils/organization-locales'
import { addOrganizationLanguage, publishOrganizationLanguage, disableOrganizationLanguage, deleteDisabledOrganizationLanguageContent } from '~/server/utils/organization-languages'
import { PLATFORM_LOCALES } from '~/shared/platform-locales'
import { NOT_HANDLED, mutationContextPayload, requiredString } from './execution'

const localizedDocumentValues = { type: 'object', properties: {
  title: { type: ['string', 'null'] }, summary: { type: ['string', 'null'] }, seo_keywords: { type: ['string', 'null'] },
  metadata: { type: 'object', properties: { call_to_action: { type: 'object', properties: { label: { type: 'string', pattern: '^[\\s\\S]*\\S[\\s\\S]*$' } }, required: ['label'], additionalProperties: false } }, additionalProperties: false },
}, additionalProperties: false } as const
const resourceValueBranches = LOCALIZED_RESOURCE_TYPES.map(resourceType => ({
  properties: { resource_type: { const: resourceType }, values: localizedResourceValuesSchema(resourceType) },
}))
const resourceValuesInput = {
  type: 'object',
  properties: Object.assign({}, ...LOCALIZED_RESOURCE_TYPES.map(resourceType => localizedResourceValuesSchema(resourceType).properties)),
  additionalProperties: false,
} as const
const organizationLocaleObject = { type: 'object', properties: {
  id: { type: 'string' }, organization_id: { type: 'string' }, locale: { type: 'string' }, label: { type: ['string', 'null'] },
  is_source: { type: 'boolean' }, status: { type: 'string', enum: ['published', 'disabled'] }, created_at: { type: 'string' }, updated_at: { type: 'string' },
}, required: ['id', 'organization_id', 'locale', 'label', 'is_source', 'status', 'created_at', 'updated_at'], additionalProperties: false } as const

const localizationIdentity = { id: { type: 'string' }, organization_id: { type: 'string' }, 
  locale: { type: 'string' }, created_at: { type: 'string' }, updated_at: { type: 'string' } } as const
const localizationObject = { oneOf: [
  { type: 'object', properties: { ...localizationIdentity, resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES] },
      resource_id: { type: 'string' }, values: { type: 'object' }, route_path: { type: ['string','null'] },
      created_by_user_id: { type: 'string' }, updated_by_user_id: { type: 'string' } },
    required: [...Object.keys(localizationIdentity), 'resource_type','resource_id','values','route_path','created_by_user_id','updated_by_user_id'], additionalProperties: false, anyOf: resourceValueBranches },
  { type: 'object', properties: { ...localizationIdentity, kind: { type: 'string', enum: CONTENT_DOCUMENT_KINDS },
      row_role: { const: 'representation' }, root_id: { type: 'string' }, title: { type: ['string','null'] }, summary: { type: ['string','null'] },
      slug: { type: ['string','null'] }, path: { type: ['string','null'] },
      seo_keywords: { type: ['string','null'] }, metadata: { type: 'object', additionalProperties: true },
      content_blocks: { type: 'array', items: contentBlockObject } },
    required: [...Object.keys(localizationIdentity), 'kind','row_role','root_id','title','summary','slug','path','seo_keywords','metadata','content_blocks'], additionalProperties: false },
] } as const

export const LOCALES_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'add_organization_language',
    description: 'Add a website language, disabled until it is translated and published.',
    domain: 'locales', minimumRole: 'admin', inputSchema: { locale: { type: 'string', enum: PLATFORM_LOCALES.map(item => item.locale) } },
    required: ['locale'],
    outputSchema: { type: 'object', properties: { locales: { type: 'array', items: organizationLocaleObject } }, required: ['locales'], additionalProperties: false },
  }),
  organizationTool({
    name: 'set_organization_language_status',
    description: 'Publish a website language, or disable it to take its pages offline and keep the translations. Publishing needs a translated homepage, and for law firms a translated name and consultation button.',
    domain: 'locales', minimumRole: 'admin', inputSchema: { locale: { type: 'string', enum: PLATFORM_LOCALES.map(item => item.locale) }, status: { type: 'string', enum: ['published', 'disabled'] } },
    required: ['locale', 'status'],
    outputSchema: { type: 'object', properties: { locales: { type: 'array', items: organizationLocaleObject } }, required: ['locales'], additionalProperties: false },
  }),
  organizationTool({
    name: 'delete_organization_language',
    description: 'Permanently delete a disabled language and all its translations.',
    domain: 'locales', minimumRole: 'admin', inputSchema: { locale: { type: 'string' } }, required: ['locale'],
    outputSchema: { type: 'object', properties: { deleted: { const: true }, locale: { type: 'string' } }, required: ['deleted', 'locale'], additionalProperties: false },
  }),
  organizationTool({
    name: 'list_organization_locales',
    description: 'List the website’s languages and their status.',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: {},
    outputSchema: {
      type: 'object',
      properties: {
        locales: { type: 'array', items: organizationLocaleObject },
      },
      required: ['locales'],
      additionalProperties: false,
    },
  }),
  organizationTool({
    name: 'get_resource_localization',
    description: 'Read one translation. A missing one is reported as not found.',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: {
      resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES, 'content_document'] },
      resource_id: { type: 'string' },
      locale: { type: 'string' },
    },
    required: ['resource_type', 'resource_id', 'locale'],
    outputSchema: { type: 'object', properties: { localization: localizationObject }, required: ['localization'], additionalProperties: false },
  }),
  organizationTool({
    name: 'put_resource_localization',
    description: 'Replace one translation completely. For content_document send the current updated_at; content_blocks is needed for a new translation, and left out keeps the body. A Q&A takes title (question) and summary (answer).',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: {
      resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES, 'content_document'] },
      resource_id: { type: 'string' },
      locale: { type: 'string' },
      values: { ...resourceValuesInput, properties: { ...resourceValuesInput.properties, ...localizedDocumentValues.properties } },
      content_blocks: CONTENT_DOCUMENT_BLOCKS_SCHEMA,
      updated_at: { type: ['string', 'null'], description: 'content_document: required to replace a translation.' },
      allOf: [
        ...resourceValueBranches.map(branch => ({
          if: { properties: { resource_type: branch.properties.resource_type } },
          then: { properties: { values: branch.properties.values }, not: { anyOf: [{ required: ['content_blocks'] }, { required: ['updated_at'] }] } },
        })),
        { if: { properties: { resource_type: { const: 'content_document' } } }, then: { properties: { values: localizedDocumentValues } } },
      ],
    },
    required: ['resource_type', 'resource_id', 'locale', 'values'],
    outputSchema: { type: 'object', properties: { localization: localizationObject, context: workspaceContextObject }, required: ['localization', 'context'], additionalProperties: false },
  }),
  organizationTool({
    name: 'delete_resource_localization',
    description: 'Permanently delete one translation. The source content stays.',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: {
      resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES, 'content_document'] },
      resource_id: { type: 'string' },
      locale: { type: 'string' },
    },
    required: ['resource_type', 'resource_id', 'locale'],
    outputSchema: { type: 'object', properties: { deleted: { type: 'boolean' }, resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES, 'content_document'] }, resource_id: { type: 'string' }, locale: { type: 'string' }, context: workspaceContextObject }, required: ['deleted', 'resource_type', 'resource_id', 'locale', 'context'], additionalProperties: false },
  }),
  organizationTool({
    name: 'get_product_catalog_localization',
    description: 'Read all product and menu section text with its translations in one language.',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: { locale: { type: 'string' } },
    required: ['locale'],
    outputSchema: { type: 'object', properties: { locale: { type: 'string' },
      products: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, kind: { type: 'string', enum: PRODUCT_KINDS }, source: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, marketing_features: { type: 'array', items: { type: 'string' } }, unit_label: { type: ['string', 'null'] }, details: productDetailsSchema() }, required: ['name', 'description', 'marketing_features', 'unit_label', 'details'], additionalProperties: false },
        localization: { type: ['object', 'null'], properties: { values: localizedResourceValuesSchema('product'), route_path: { type: ['string', 'null'] } }, required: ['values', 'route_path'], additionalProperties: false } }, required: ['id', 'kind', 'source', 'localization'], additionalProperties: false } },
      collections: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, location_id: { type: ['string', 'null'] }, source: { type: 'object', properties: { name: { type: 'string' }, description: { type: ['string', 'null'] } }, required: ['name', 'description'], additionalProperties: false },
        localization: { type: ['object', 'null'], properties: { values: localizedResourceValuesSchema('collection') }, required: ['values'], additionalProperties: false } }, required: ['id', 'location_id', 'source', 'localization'], additionalProperties: false } },
    }, required: ['locale', 'products', 'collections'], additionalProperties: false },
  }),
  organizationTool({
    name: 'replace_resource_localizations',
    description: 'Replace 1–250 translations of one kind in one language, all or none. Others stay.',
    domain: 'locales',
    minimumRole: 'admin',
    inputSchema: {
      resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES] },
      locale: { type: 'string' },
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 250,
        items: {
          type: 'object',
          properties: {
            resource_id: { type: 'string' },
            values: resourceValuesInput,
            route_path: { type: 'null' },
          },
          required: ['resource_id', 'values'],
          additionalProperties: false,
        },
      },
      allOf: LOCALIZED_RESOURCE_TYPES.map(resourceType => ({
        if: { properties: { resource_type: { const: resourceType } } },
        then: { properties: { items: { type: 'array', items: { properties: { values: localizedResourceValuesSchema(resourceType) } } } } },
      })),
    },
    required: ['resource_type', 'locale', 'items'],
    outputSchema: { type: 'object', properties: { locale: { type: 'string' }, resource_type: { type: 'string', enum: [...LOCALIZED_RESOURCE_TYPES] }, updated_resource_ids: { type: 'array', items: { type: 'string' } }, context: workspaceContextObject }, required: ['locale', 'resource_type', 'updated_resource_ids', 'context'], additionalProperties: false },
  }),
]

export async function handleLocalesTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  if (toolName === 'add_organization_language') {
    await addOrganizationLanguage(organization.db, organization.env, { organizationId: organization.organizationId, locale: requiredString(args, 'locale') })
    return await listOrganizationLocales(organization.db, organization.organizationId)
  }
  if (toolName === 'set_organization_language_status') {
    const input = { organizationId: organization.organizationId, locale: requiredString(args, 'locale') }
    if (args.status === 'published') await publishOrganizationLanguage(organization.db, organization.env, input)
    else await disableOrganizationLanguage(organization.db, input)
    return await listOrganizationLocales(organization.db, organization.organizationId)
  }
  if (toolName === 'delete_organization_language') {
    return await deleteDisabledOrganizationLanguageContent(organization.db, { organizationId: organization.organizationId, locale: requiredString(args, 'locale') })
  }
  if (toolName === 'list_organization_locales') {
    return await listOrganizationLocales(organization.db, organization.organizationId)
  }
  if (toolName === 'get_resource_localization') {
    const record = await getLocalizationForAuthoring(organization.env as CloudflareEnv, organization.db, organization.organizationId, requiredString(args, 'resource_type'), requiredString(args, 'resource_id'), requiredString(args, 'locale'))
    return { localization: record }
  }
  if (toolName === 'put_resource_localization') {
    const localization = await putLocalizationForAuthoring(organization.env as CloudflareEnv, organization.db, {
      organizationId: organization.organizationId,
      resourceType: requiredString(args, 'resource_type'),
      resourceId: requiredString(args, 'resource_id'),
      locale: requiredString(args, 'locale'),
      values: args.values,
      contentBlocks: args.content_blocks ?? undefined,
      expectedUpdatedAt: args.updated_at ?? undefined,
      userId: organization.userId,
    })
    return { localization: localization, context: await mutationContextPayload(organization) }
  }
  if (toolName === 'delete_resource_localization') {
    const result = await deleteLocalization(organization.env as CloudflareEnv, organization.db, {
      organizationId: organization.organizationId,
      resourceType: requiredString(args, 'resource_type'),
      resourceId: requiredString(args, 'resource_id'),
      locale: requiredString(args, 'locale'),
    })
    return { ...result, context: await mutationContextPayload(organization) }
  }
  if (toolName === 'get_product_catalog_localization') {
    const catalog = await getProductCatalogLocalization(organization.env as CloudflareEnv, organization.db, organization.organizationId, requiredString(args, 'locale'))
    return catalog
  }
  if (toolName === 'replace_resource_localizations') {
    const result = await replaceResourceLocalizations(organization.env as CloudflareEnv, organization.db, {
      organizationId: organization.organizationId,
      resourceType: requiredString(args, 'resource_type'),
      locale: requiredString(args, 'locale'),
      items: args.items,
      userId: organization.userId,
    })
    return { ...result, context: await mutationContextPayload(organization) }
  }
  return NOT_HANDLED
}
