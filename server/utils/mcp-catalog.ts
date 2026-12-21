import { createHash } from 'node:crypto'

export interface McpCatalogToolSnapshot {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: object
  securitySchemes?: object[]
}

type JsonSchema = Record<string, unknown>

function resolveSchema(schema: JsonSchema, root: JsonSchema): JsonSchema {
  while (typeof schema.$ref === 'string') {
    const target = schema.$ref.slice(2).split('/').reduce<unknown>((node, key) => (node as JsonSchema | undefined)?.[key], root)
    if (!target) throw new Error(`Missing MCP schema reference: ${schema.$ref}`)
    schema = target as JsonSchema
  }
  return schema
}

function schemaTypes(schema: JsonSchema, root: JsonSchema): string[] {
  const resolved = resolveSchema(schema, root)
  const branches = (resolved.anyOf ?? resolved.oneOf) as JsonSchema[] | undefined
  if (resolved.type) return [resolved.type].flat() as string[]
  return [...new Set((branches ?? []).flatMap(branch => schemaTypes(branch, root)))]
}

// The result's own fields with their types. What is inside them is in the result itself.
function listedOutputSchema(schema: JsonSchema, root = schema): JsonSchema {
  const branches = schema.anyOf as JsonSchema[] | undefined
  return {
    type: 'object',
    ...(schema.properties ? {
      properties: Object.fromEntries(Object.entries(schema.properties as Record<string, JsonSchema>).map(([name, value]) => {
        const field = resolveSchema(value, root)
        const types = schemaTypes(field, root)
        return [name, {
          ...(types.length ? { type: types.length === 1 ? types[0] : types } : {}),
          ...(field.enum ? { enum: field.enum } : {}),
          ...('const' in field ? { const: field.const } : {}),
        }]
      })),
    } : {}),
    ...((schema.required as string[] | undefined)?.length ? { required: schema.required } : {}),
    ...(branches ? { anyOf: branches.map(branch => listedOutputSchema(resolveSchema(branch, root), root)) } : {}),
  }
}

// A pattern that only refuses blank text says nothing a caller needs before it writes.
const NOT_BLANK = new Set(['^[\\s\\S]*\\S[\\s\\S]*$', '^(?=[\\s\\S]*\\S)[^\\r\\n]*$'])

function listedInputSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(listedInputSchema)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key, nested]) => !(key === 'pattern' && NOT_BLANK.has(nested)) && !(key === 'minLength' && nested === 1))
    .map(([key, nested]) => [key, listedInputSchema(nested)]))
}

/** What tools/list sends for a tool. Calls and results are checked against the full definition. */
export function listedMcpTool(tool: McpCatalogToolSnapshot & { fileParams?: string[] }) {
  return {
    name: tool.name, title: tool.title, description: tool.description,
    inputSchema: listedInputSchema(tool.inputSchema) as JsonSchema,
    outputSchema: listedOutputSchema(tool.outputSchema ?? {}),
    annotations: tool.annotations, securitySchemes: tool.securitySchemes,
    _meta: { securitySchemes: tool.securitySchemes, ...(tool.fileParams?.length ? { 'openai/fileParams': tool.fileParams } : {}) },
  }
}

function compareCodePoint(a: string, b: string) {
  const left = Array.from(a)
  const right = Array.from(b)
  const length = Math.min(left.length, right.length)
  for (let i = 0; i < length; i += 1) {
    const delta = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0)
    if (delta !== 0) return delta
  }
  return left.length - right.length
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => compareCodePoint(a, b))
      .map(([key, nested]) => [key, sortValue(nested)]),
  )
}

export function canonicalCatalogSnapshot(tools: McpCatalogToolSnapshot[]) {
  return tools
    .map(tool => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description,
      inputSchema: sortValue(tool.inputSchema) as Record<string, unknown>,
      outputSchema: sortValue(tool.outputSchema ?? {}) as Record<string, unknown>,
      ...(tool.annotations ? { annotations: sortValue(tool.annotations) } : {}),
      ...(tool.securitySchemes ? { securitySchemes: sortValue(tool.securitySchemes) } : {}),
    }))
    .sort((a, b) => compareCodePoint(a.name, b.name))
}

export function serializeCatalogSnapshot(tools: McpCatalogToolSnapshot[]) {
  return JSON.stringify(canonicalCatalogSnapshot(tools))
}

export function catalogFingerprint(tools: McpCatalogToolSnapshot[]) {
  const digest = createHash('sha256').update(serializeCatalogSnapshot(tools)).digest('hex')
  return `sha256:${digest}`
}
