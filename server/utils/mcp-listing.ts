import type { McpCatalogToolSnapshot } from './mcp-catalog'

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

/** A schema as one line: `{title, items?: [{label (What it says)}]}`. A field with no type shown is text; `?` marks an optional one. */
function schemaLine(value: JsonSchema, root: JsonSchema): string {
  const schema = resolveSchema(value, root)
  if ('const' in schema) return JSON.stringify(schema.const)
  if (schema.enum) return (schema.enum as unknown[]).map(String).join('|')
  const branches = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined
  if (branches && !schema.properties) return [...new Set(branches.map(branch => schemaLine(branch, root)))].join(' or ')
  return [schema.type ?? 'any'].flat().map(type => {
    if (type === 'array') return `[${schemaLine((schema.items ?? {}) as JsonSchema, root)}]`
    if (type === 'object' && schema.properties) {
      const required = new Set(schema.required as string[] | undefined)
      return `{${Object.entries(schema.properties as Record<string, JsonSchema>).map(([name, field]) => {
        const line = schemaLine(field, root)
        const note = field.description ?? resolveSchema(field, root).description
        return `${name}${required.has(name) ? '' : '?'}${line === 'string' ? '' : `: ${line}`}${note ? ` (${note})` : ''}`
      }).join(', ')}}`
    }
    const limits = [['minimum', '>='], ['maximum', '<='], ['maxLength', 'max '], ['maxItems', 'max ']]
      .filter(([key]) => schema[key!] !== undefined).map(([key, sign]) => `${sign}${schema[key!]}`)
    const pattern = typeof schema.pattern === 'string' && !NOT_BLANK.has(schema.pattern) ? [schema.pattern] : []
    return [schema.format ?? type, ...limits, ...pattern].join(' ')
  }).join(' or ')
}

const blockTypeOf = (branch: JsonSchema) => ((branch.properties as Record<string, JsonSchema> | undefined)?.type)?.const
const isBlockUnion = (branches: unknown): branches is JsonSchema[] => Array.isArray(branches) && branches.length > 1 && branches.every(blockTypeOf)
const isBlockData = (branches: unknown): branches is JsonSchema[] => Array.isArray(branches) && branches.length > 1
  && branches.every(branch => String(branch.$ref).startsWith('#/$defs/content_') && branch.title)

function blockDataSchema(fields: [unknown, JsonSchema][], root: JsonSchema): JsonSchema {
  return { type: 'object', description: `Fields by block type; ? marks an optional one, and a field with no type shown is text. ${
    fields.map(([type, data]) => `${type} ${schemaLine(data, root)}`).join('; ')}` }
}

// Every block type repeats one wrapper around its own data, so the wrapper is listed once and the data by type.
function listedInputSchema(value: unknown, root: JsonSchema): unknown {
  if (Array.isArray(value)) return value.map(item => listedInputSchema(item, root))
  if (!value || typeof value !== 'object') return value
  const schema = value as JsonSchema
  if (isBlockUnion(schema.anyOf)) {
    const { anyOf, ...wrapper } = schema
    if (wrapper.properties) return listedInputSchema(wrapper, root)
    const properties = Object.assign({}, ...anyOf.map(branch => branch.properties)) as Record<string, JsonSchema>
    return {
      ...wrapper, type: 'object', required: anyOf[0]!.required,
      properties: {
        ...listedInputSchema(properties, root) as Record<string, unknown>,
        type: { type: 'string', enum: anyOf.map(blockTypeOf) },
        data: blockDataSchema(anyOf.map(branch => [blockTypeOf(branch), (branch.properties as Record<string, JsonSchema>).data!]), root),
      },
    }
  }
  if (isBlockData(schema.anyOf)) return blockDataSchema(schema.anyOf.map(branch => [branch.title, branch]), root)
  return Object.fromEntries(Object.entries(schema)
    .filter(([key, nested]) => !(key === 'pattern' && NOT_BLANK.has(nested as string)) && !(key === 'minLength' && nested === 1))
    .map(([key, nested]) => [key, listedInputSchema(nested, root)]))
}

// Which translated values belong to which kind of record, said once in place of a full schema for each kind.
function listedTranslationInput(schema: JsonSchema): JsonSchema {
  const { allOf, ...rest } = schema
  const kinds = (allOf as { if: JsonSchema; then: JsonSchema }[]).map(rule => {
    const then = rule.then.properties as Record<string, JsonSchema>
    const values = then.values ?? ((then.items!.items as JsonSchema).properties as Record<string, JsonSchema>).values!
    return `${(rule.if.properties as Record<string, JsonSchema>).resource_type!.const}: ${Object.keys(values.properties as object).join(', ')}`
  })
  const properties = rest.properties as Record<string, JsonSchema>
  return { ...rest, properties: { ...properties, resource_type: { ...properties.resource_type, description: `Values each kind takes. ${kinds.join('; ')}.${properties.content_blocks ? ' content_blocks and updated_at are for content_document only.' : ''}` } } }
}

function listedInput(tool: McpCatalogToolSnapshot, createProduct: Record<string, JsonSchema>): JsonSchema {
  const isTranslation = (tool.inputSchema.allOf as { if?: JsonSchema }[] | undefined)?.every(rule => (rule.if?.properties as JsonSchema | undefined)?.resource_type)
  const { $defs, ...schema } = listedInputSchema(isTranslation ? listedTranslationInput(tool.inputSchema) : tool.inputSchema, tool.inputSchema) as JsonSchema
  const products = (schema.properties as Record<string, JsonSchema> | undefined)?.products
  const fields = (products?.items as JsonSchema | undefined)?.properties as Record<string, JsonSchema> | undefined
  // A list of products takes the product create_product takes.
  for (const name of ['stay', 'details', 'variants']) {
    if (fields?.[name] && JSON.stringify(fields[name]) === JSON.stringify(createProduct[name])) {
      fields[name] = { type: fields[name].type, description: `Same as ${name} in create_product; read that tool before writing it.` }
    }
  }
  const used = Object.entries(($defs ?? {}) as JsonSchema).filter(([name]) => JSON.stringify(schema).includes(`"#/$defs/${name}"`))
  return used.length ? { ...schema, $defs: Object.fromEntries(used) } : schema
}

/** The blocks in a call, each with the one schema its type has, so a refusal can name the block instead of every type it is not. */
export function blocksInCall(value: unknown, schema: JsonSchema, root = schema, path = ''): { path: string; schema: JsonSchema; value: unknown; takes: string }[] {
  if (Array.isArray(value)) return schema.items ? value.flatMap((item, index) => blocksInCall(item, schema.items as JsonSchema, root, `${path}[${index}]`)) : []
  if (!value || typeof value !== 'object') return []
  const fields = value as Record<string, unknown>
  if (isBlockUnion(schema.anyOf)) {
    const branch = schema.anyOf.find(candidate => blockTypeOf(candidate) === fields.type)
    if (!branch) return []
    const takes = `${fields.type} data takes ${schemaLine((branch.properties as Record<string, JsonSchema>).data!, root)}`
    return [{ path: path || String(fields.type), schema: { ...branch, $defs: root.$defs }, value, takes }]
  }
  return Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)
    .flatMap(([name, field]) => blocksInCall(fields[name], field, root, path ? `${path}.${name}` : name))
}

/** What tools/list sends. Calls and results are checked against the full definitions. */
export function listedMcpTools(tools: (McpCatalogToolSnapshot & { fileParams?: string[] })[]) {
  const createProductTool = tools.find(tool => tool.name === 'create_product')!
  const createProduct = (listedInputSchema(createProductTool.inputSchema, createProductTool.inputSchema) as JsonSchema)
  return tools.map(tool => ({
    name: tool.name, title: tool.title, description: tool.description,
    inputSchema: listedInput(tool, createProduct.properties as Record<string, JsonSchema>),
    outputSchema: listedOutputSchema(tool.outputSchema ?? {}),
    annotations: tool.annotations, securitySchemes: tool.securitySchemes,
    _meta: { securitySchemes: tool.securitySchemes, ...(tool.fileParams?.length ? { 'openai/fileParams': tool.fileParams } : {}) },
  }))
}
