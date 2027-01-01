import { createHash } from 'node:crypto'
import { queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { canonicalCatalogSnapshot } from '~/server/utils/mcp-catalog'
import { platformOrganizationQuery } from '~/server/utils/platform-organization'
import type { McpToolDefinition, McpToolEffect } from '~/server/utils/mcp-tools/shared'

/** An entire source-mode Markdown block opts a CMS article into the deployed reference. */
export const MCP_TOOL_REFERENCE_DIRECTIVE = '<!-- blawby:mcp-tool-reference -->'

interface DocumentationBlock {
  type: string
  data: Record<string, unknown>
}

export interface McpDocumentationScope {
  organizationId: string
  platformOrganizationId: string
  kind: string
  collection: string | null
}

export function mcpDocumentationToolContract(tool: McpToolDefinition) {
  return {
    ...canonicalCatalogSnapshot([tool])[0]!,
    domain: tool.domain,
    ...(tool.effects.length ? { effects: tool.effects } : {}),
    minimumRole: tool.minimumRole,
    ...(tool.requiredPermissions ? { required_permissions: tool.requiredPermissions } : {}),
    requiredEntitlement: tool.requiredEntitlement ?? null,
    fileParams: tool.fileParams ?? [],
    uiResourceUri: tool.uiResourceUri ?? null,
  }
}

/** Includes permissions and entitlements as well as the public JSON Schemas. */
export function mcpDocumentationFingerprint(tools: McpToolDefinition[]) {
  return documentationFingerprint(tools.map(mcpDocumentationToolContract))
}

function documentationFingerprint(contracts: ReturnType<typeof mcpDocumentationToolContract>[]) {
  contracts.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  return `sha256:${createHash('sha256').update(JSON.stringify(contracts)).digest('hex')}`
}

function tableText(value: unknown) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

function schemaObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function schemaType(schema: Record<string, unknown>): string {
  if (typeof schema.$ref === 'string') return schema.$ref
  if (Array.isArray(schema.type)) return schema.type.join(' or ')
  if (typeof schema.type === 'string') {
    return schema.type === 'array' ? `array of ${schemaType(schemaObject(schema.items))}` : schema.type
  }
  const variants = schema.anyOf ?? schema.oneOf
  if (Array.isArray(variants)) return [...new Set(variants.map(value => schemaType(schemaObject(value))))].join(' or ')
  if (Array.isArray(schema.enum)) return 'enum'
  if ('const' in schema) return typeof schema.const
  return 'See schema'
}

const STRUCTURAL_SCHEMA_FIELDS = new Set(['type', 'title', 'description', 'properties', 'items', 'anyOf', 'oneOf', 'allOf', '$defs', '$ref'])

function schemaConstraints(schema: Record<string, unknown>) {
  return Object.entries(schema).filter(([key]) => !STRUCTURAL_SCHEMA_FIELDS.has(key))
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('; ')
}

function referencedSchema(ref: string, root: Record<string, unknown>) {
  if (!ref.startsWith('#/')) throw new Error(`Documentation requires a local JSON Schema reference: ${ref}`)
  let target: unknown = root
  for (const part of ref.slice(2).split('/')) target = schemaObject(target)[part.replace(/~1/g, '/').replace(/~0/g, '~')]
  if (!target || typeof target !== 'object' || Array.isArray(target)) throw new Error(`Documentation JSON Schema reference is missing: ${ref}`)
  return target as Record<string, unknown>
}

function dereferenceSchema(schema: Record<string, unknown>, root: Record<string, unknown>) {
  const seen = new Set<string>()
  while (typeof schema.$ref === 'string') {
    if (seen.has(schema.$ref)) throw new Error(`Circular JSON Schema alias: ${schema.$ref}`)
    seen.add(schema.$ref)
    const { $ref, ...siblings } = schema
    schema = { ...referencedSchema($ref as string, root), ...siblings }
  }
  return schema
}

/** Shared shapes are a rendering projection, never a second schema registry or persisted catalog. */
function sharedSchemaShapes() {
  const shapes = new Map<string, { schema: Record<string, unknown>; root: Record<string, unknown>; serialized: string }>()
  function register(value: Record<string, unknown>, root: Record<string, unknown>) {
    const { $defs: _definitions, ...schema } = dereferenceSchema(value, root)
    const dependencies = new Map<string, Record<string, unknown>>()
    function visit(node: unknown) {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) return node.forEach(visit)
      const object = node as Record<string, unknown>
      if (typeof object.$ref === 'string' && !dependencies.has(object.$ref)) {
        const target = referencedSchema(object.$ref, root)
        dependencies.set(object.$ref, target)
        visit(target)
      }
      for (const [key, child] of Object.entries(object)) if (key !== '$defs') visit(child)
    }
    visit(schema)
    const serialized = JSON.stringify({ schema, dependencies: Object.fromEntries([...dependencies].sort(([a], [b]) => a.localeCompare(b))) })
    const id = `schema-${createHash('sha256').update(serialized).digest('hex').slice(0, 16)}`
    const prior = shapes.get(id)
    if (prior && prior.serialized !== serialized) throw new Error('Documentation schema anchor collision')
    if (!prior) shapes.set(id, { schema, root, serialized })
    return id
  }
  return { shapes, register }
}

type SchemaShapes = ReturnType<typeof sharedSchemaShapes>

function schemaTable(schema: Record<string, unknown>, label: string, root: Record<string, unknown>, shapes: SchemaShapes) {
  const properties = Object.entries(schemaObject(schema.properties))
  if (!properties.length) return `${label}: ${schemaType(schema)}.`
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  return [
    '| Field | Type | Required | Description and constraints |',
    '| --- | --- | --- | --- |',
    ...properties.map(([name, value]) => {
      const field = dereferenceSchema(schemaObject(value), root)
      const description = [field.description, schemaConstraints(field)].filter(Boolean).join(' ')
      const nested = field.properties || field.items || field.anyOf || field.oneOf || field.allOf
      const type = `${tableText(schemaType(field))}${nested ? ` ([fields](#${shapes.register(field, root)}))` : ''}`
      return `| \`${tableText(name)}\` | ${type} | ${required.has(name) ? 'Yes' : 'No'} | ${tableText(description)} |`
    }),
  ].join('\n')
}

function schemaShapeDetails(schema: Record<string, unknown>, root: Record<string, unknown>, shapes: SchemaShapes) {
  const lines = [schemaConstraints(schema)]
  if (schema.items) lines.push(`Array items: [${schemaType(schemaObject(schema.items))}](#${shapes.register(schemaObject(schema.items), root)}).`)
  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    const branches = schema[keyword]
    if (Array.isArray(branches)) lines.push(`${keyword}: ${branches.map((branch, index) => `[shape ${index + 1}](#${shapes.register(schemaObject(branch), root)})`).join(', ')}.`)
  }
  return lines.filter(Boolean).join('\n\n')
}

const effects = {
  send: ['Send messages', 'Send or schedule guest replies, booking notices, agreements, newsletters, invitations and team or order updates. Automatic replies can reach people later. Delivered messages cannot be recalled.'],
  publish: ['Publish and change public information', 'Publish now or schedule content on your website and connected channels. Changes to listings, prices, stock, availability and checkout options can reach customers immediately.'],
  delete: ['Delete or replace data', 'Remove pages, posts, products, files, translations and records, or cancel scheduled messages and publications. Replacing a list can remove items you leave out. Some deletions are permanent.'],
  payment: ['Payments and refunds', 'Send a Stripe payment link, end a membership or record payments, deposits and refunds made elsewhere. On a monthly plan with automatic payments, recording or deleting an offline payment can change what Stripe collects and trigger a charge on the saved card for a balance due now. To issue a refund, use the dashboard.'],
  access: ['Change access', 'Invite or remove teammates, change roles, assign homes and jobs, change calendar connections or share conversation history with new group members. Ending a membership can end customer access.'],
  spend: ['Change spending', 'Manage Google and Meta ads. Enabling campaigns or changing budgets can increase ad spend. Changing the number of live homes can affect your subscription bill.'],
} satisfies Record<McpToolEffect, [string, string]>

/** Both the public reference and the repository README follow the same reviewed tool definitions. */
export function mcpDisclosure(tools: McpToolDefinition[], linkTools = false) {
  const inventory: string[] = []
  const lines = ['## What an assistant can change', '',
    'Connected assistants such as Claude can read and change data within your permissions. Check the workspace, recipients and amounts before approving a change. Your assistant’s settings determine when it asks for confirmation.']
  for (const key of Object.keys(effects) as McpToolEffect[]) {
    const matching = tools.filter(tool => tool.effects.includes(key))
    if (!matching.length) continue
    const [title, summary] = effects[key]
    lines.push('', `**${title}** — ${summary}`)
    inventory.push('', `**${title}**`, '', matching.map(tool => linkTools ? `[\`${tool.name}\`](#${tool.name})` : `\`${tool.name}\``).join(', '))
  }
  if (!inventory.length) return ''
  lines.push('', linkTools ? '### Tools by action' : '<details><summary>Tools by action</summary>', ...inventory)
  if (!linkTools) lines.push('', '</details>')
  return lines.join('\n')
}

export function renderMcpToolReference(tools: McpToolDefinition[]) {
  if (!tools.length) throw new Error('The public MCP tool catalog is empty')
  const entries = tools.map(tool => ({ tool, contract: mcpDocumentationToolContract(tool) }))
  const sorted = entries.sort((a, b) => a.tool.domain.localeCompare(b.tool.domain) || a.tool.name.localeCompare(b.tool.name))
  const domains = Map.groupBy(sorted, ({ tool }) => tool.domain)
  const shapes = sharedSchemaShapes()
  const disclosure = mcpDisclosure(tools, true)
  const lines = [
    'This reference is generated from the tool definitions running on this server. It updates when those definitions are deployed.',
    '',
    `Reference fingerprint: \`${documentationFingerprint(entries.map(entry => entry.contract))}\``,
    '',
    `Tools: ${tools.length}.`,
    '',
    'Connect from [ChatGPT](/docs/mcp-setup) or [Claude and Claude Code](/docs/connect-blawby-to-claude) with the server URL `https://blawby.com/api/mcp`, then read [what AI assistants can do](/docs/what-you-can-edit-through-chatgpt). Select the intended business and use its internal IDs returned by the tools. Permissions and entitlements are checked when each operation runs.',
    '',
    'For step-by-step tasks, see [menu updates](/docs/update-your-menu-with-an-ai-assistant), [bookings](/docs/manage-your-bookings), [photos and video](/docs/add-photos-and-video), [publishing a post](/docs/publish-a-post), and [guest messages and requests](/docs/handle-inquiries-and-reservation-requests).',
    '',
    ...(disclosure ? [disclosure, ''] : []),
    'Tool descriptions specify any required approvals. The read-only, destructive, open-world and idempotent hints do not grant permissions.',
    '',
    'Input and output tables list each field, its required state and schema constraints. Nested objects, array items and schema alternatives link to shared shapes below. These shapes are generated from the same definitions, including local JSON Schema references.',
    '',
    '## Tool groups',
    '',
    ...[...domains].map(([domain, group]) => `- **${domain.replace(/_/g, ' ')}**: ${group.map(({ tool }) => `[\`${tool.name}\`](#${tool.name})`).join(', ')}`),
  ]
  for (const [domain, group] of domains) {
    lines.push('', `## ${domain.charAt(0).toUpperCase() + domain.slice(1).replace(/_/g, ' ')}`)
    for (const { tool, contract } of group) {
      if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) throw new Error(`Tool name cannot form a documentation anchor: ${tool.name}`)
      const access = tool.requiredPermissions
        ? `Required permissions are ${Object.entries(tool.requiredPermissions).flatMap(([resource, actions]) =>
          actions.map(action => `\`${resource}.${action}\``)).join(', ')}.`
        : `Minimum role: **${tool.minimumRole}**.`
      lines.push('', `<a id="${tool.name}"></a>`, '', `### ${tool.title} — \`${tool.name}\``, '', tool.description, '',
        `${access} Required entitlement: **${tool.requiredEntitlement ?? 'None'}**.`, '',
        `Annotations: ${Object.entries(tool.annotations).map(([name, value]) => `\`${name}: ${value}\``).join(', ')}.`, '',
        `Authentication: ${tool.securitySchemes.map(scheme => `${scheme.type}, scopes ${scheme.scopes.map(scope => `\`${scope}\``).join(', ')}`).join('; ')}.`, '',
        '#### Input', '', schemaTable(contract.inputSchema, 'Input', contract.inputSchema, shapes), '', schemaShapeDetails(contract.inputSchema, contract.inputSchema, shapes), '',
        '#### Output', '', schemaTable(contract.outputSchema, 'Output', contract.outputSchema, shapes), '', schemaShapeDetails(contract.outputSchema, contract.outputSchema, shapes))
      if (tool.fileParams?.length) lines.push('', `File parameters: ${tool.fileParams.map(name => `\`${name}\``).join(', ')}.`)
      if (tool.uiResourceUri) lines.push('', `UI resource: \`${tool.uiResourceUri}\`.`)
    }
  }
  if (shapes.shapes.size) lines.push('', '## Shared field shapes')
  for (const [id, shape] of shapes.shapes) {
    lines.push('', `<a id="${id}"></a>`, '', `#### ${schemaType(shape.schema)} fields`, '',
      schemaTable(shape.schema, 'Value', shape.root, shapes), '', schemaShapeDetails(shape.schema, shape.root, shapes))
  }
  return lines.join('\n')
}

function isMcpToolReference(block: DocumentationBlock): boolean {
  return block.type === 'markdown' && block.data.markdown === MCP_TOOL_REFERENCE_DIRECTIVE
}

export function hasMcpToolReference(blocks: DocumentationBlock[]) {
  return blocks.some(isMcpToolReference)
}

/** Public projection only: editors retain the directive instead of storing the generated catalog. */
export function expandMcpDocumentationBlocks<T extends DocumentationBlock>(blocks: T[], scope: McpDocumentationScope, markdown: string): T[] {
  if (!hasMcpToolReference(blocks)) return blocks
  if (scope.organizationId !== scope.platformOrganizationId || scope.kind !== 'article' || scope.collection !== 'docs') {
    throw new Error('The MCP tool reference directive requires a documentation article in the platform organization')
  }
  const references = blocks.filter(isMcpToolReference)
  if (references.length !== 1 || references[0]!.data.editor_mode !== 'source') {
    throw new Error('A documentation article must use exactly one source-mode MCP tool reference directive')
  }
  if (!markdown.trim()) throw new Error('The generated MCP tool reference is empty')
  return blocks.map(block => isMcpToolReference(block)
    ? { ...block, data: { ...block.data, markdown, editor_mode: 'source' } }
    : block)
}

/** A documentation article's owner beside the platform organization, which alone may show the tool reference. */
export function mcpDocumentationScopeQuery(documentId: string): BatchQuery {
  const platform = platformOrganizationQuery()
  return { query: `SELECT root.organization_id, root.kind, (root.metadata_json ->> '$.collection') AS collection,
      (${platform.query}) AS platform_organization_id
      FROM content_documents document
      JOIN content_documents root ON root.id = COALESCE(document.root_id, document.id)
        AND root.organization_id = document.organization_id AND root.row_role = 'root'
     WHERE document.id = ?`, params: [...platform.params ?? [], documentId] }
}

export async function resolveMcpDocumentationBlocks<T extends DocumentationBlock>(db: DbClient, documentId: string, blocks: T[]): Promise<T[]> {
  if (!hasMcpToolReference(blocks)) return blocks
  const { query, params } = mcpDocumentationScopeQuery(documentId)
  const scope = await queryFirst<{ organization_id: string; kind: string; collection: string | null; platform_organization_id: string | null }>(db, query, params)
  if (!scope) throw new Error('The MCP documentation content owner is missing')
  if (!scope.platform_organization_id) throw new Error('No active organization runs the platform site')
  return expandDeployedMcpDocumentationBlocks(blocks, { organizationId: scope.organization_id, platformOrganizationId: scope.platform_organization_id,
    kind: scope.kind, collection: scope.collection })
}

export async function expandDeployedMcpDocumentationBlocks<T extends DocumentationBlock>(blocks: T[], scope: McpDocumentationScope): Promise<T[]> {
  if (!hasMcpToolReference(blocks)) return blocks
  const { loadMcpToolReference } = await import('~/build/mcp-tool-reference')
  return expandMcpDocumentationBlocks(blocks, scope, await loadMcpToolReference())
}
