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

// A pattern that only refuses blank text says nothing a caller needs before it writes.
const NOT_BLANK = new Set(['^[\\s\\S]*\\S[\\s\\S]*$', '^(?=[\\s\\S]*\\S)[^\\r\\n]*$'])

const KNOWN_PATTERNS = new Map([
  ['^([01]\\d|2[0-3]):[0-5]\\d$', 'HH:MM'], ['^([01][0-9]|2[0-3]):[0-5][0-9]$', 'HH:MM'], ['^\\d{4}-\\d{2}-\\d{2}$', 'YYYY-MM-DD'], ['^[A-Z]{3}$', 'ISO 4217'], ['^[a-z0-9][a-z0-9_-]{0,63}$', 'lowercase key'],
])

// `items.N.image`, for a pattern that is only fixed text around a number.
function plainPattern(pattern: string): string {
  const text = pattern.replace(/^\^|\$$/g, '').replaceAll('\\d+', 'N').replaceAll('\\.', '.')
  return /^[\w.-]+$/.test(text) ? text : pattern
}

// `0-24|48|72`, not every number between; `parallax_(sky|clouds)[_xs|_sm]`, not every size of every name.
function enumLine(values: unknown[]): string {
  const parts: string[] = []
  const sizes = ['_xxs', '_xs', '_sm', '_md', '_lg']
  if (values.some(value => values.includes(`${value}${sizes[0]}`))) {
    const sized = values.filter(value => sizes.every(size => values.includes(`${value}${size}`))) as string[]
    const family = sized[0]!.slice(0, sized[0]!.indexOf('_') + 1)
    const names = sized.every(name => name.startsWith(family)) ? `${family}(${sized.map(name => name.slice(family.length)).join('|')})` : `(${sized.join('|')})`
    return [enumLine(values.filter(value => !sized.some(name => value === name || sizes.some(size => value === `${name}${size}`)))), `${names}[${sizes.join('|')}]`].join('|')
  }
  for (let at = 0; at < values.length; at++) {
    let end = at
    while (Number.isInteger(values[at]) && values[end + 1] === (values[end] as number) + 1) end++
    parts.push(end - at > 2 ? `${values[at]}-${values[end]}` : String(values[at]))
    if (end - at > 2) at = end
  }
  return parts.join('|')
}

/** Long values and shapes already written out, by where they were, so each is written once. */
type Written = { tool: string; near?: boolean; first: Map<string, { name: string; tool: string }> }
const nowhere = (): Written => ({ tool: '', first: new Map() })
/** Where `key` was written already, as a reference, or null. */
function earlier(key: string, where: string, written: Written): string | null {
  if (key.length < 60) return null
  const first = written.first.get(key)
  if (first?.tool === written.tool) return first.name === where ? 'as above' : `as ${first.name}`
  if (first && (key.length >= 100 || written.near)) return `as ${first.name} in ${first.tool}`
  return null
}
/** `line`, or a reference to where it was written. A shape is known by `key`, its text written out whole, so its parts' own references do not hide a repeat. */
function once(line: string, where: string, written: Written, key = line): string {
  const reference = earlier(key, where, written)
  if (reference) return reference
  if (key.length >= 60) written.first.set(key, { name: where, tool: written.tool })
  return line
}

/** A schema as one line: `{title, items?: [{label (What it says)}]}`. A field with no type shown is text; `?` marks an optional one, `??` one that also takes null. */
function schemaLine(value: JsonSchema, root: JsonSchema, written: Written = nowhere(), where = ''): string {
  const schema = resolveSchema(value, root)
  if ('const' in schema) return JSON.stringify(schema.const)
  // A null choice stays outside the shortened list, so a field that also takes null reads the same each time it is written.
  if (schema.enum) {
    const values = (schema.enum as unknown[]).filter(value => value !== null)
    const line = once(enumLine(values), where, written)
    return values.length < (schema.enum as unknown[]).length ? `${line}|null` : line
  }
  const branches = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined
  if (branches && !schema.properties) return [...new Set(branches.map(branch => schemaLine(branch, root, written, where)))].join(' or ')
  return [schema.type ?? 'any'].flat().map(type => {
    if (type === 'null') return 'null'
    if (type === 'array') return `[${schemaLine((schema.items ?? {}) as JsonSchema, root, written, where)}]`
    if (type === 'object' && schema.properties) {
      const required = new Set(schema.required as string[] | undefined)
      const shape = (into: Written) => `{${Object.entries(schema.properties as Record<string, JsonSchema>).map(([name, field]) => {
        const full = schemaLine(field, root, into, name)
        const line = required.has(name) ? full : full.replace(/(?: or |\|)null$/, '')
        const described = field.description ?? resolveSchema(field, root).description
        const note = described === `${name[0]!.toUpperCase()}${name.slice(1)}.` ? undefined : described
        return `${name}${required.has(name) ? '' : line === full ? '?' : '??'}${line === 'string' ? '' : `: ${line}`}${note ? ` (${once(note as string, name, into)})` : ''}`
      }).join(', ')}}`
      const key = shape(nowhere())
      return earlier(key, where, written) ?? once(shape(written), where, written, key)
    }
    const range = [schema.minimum, schema.maximum === Number.MAX_SAFE_INTEGER ? undefined : schema.maximum]
    const limits = [
      ...(range.every(limit => limit !== undefined) ? [range.join(' to ')] : range[0] !== undefined ? [`>=${range[0]}`] : range[1] !== undefined ? [`<=${range[1]}`] : []),
      ...(schema.maxLength && Number(schema.maxLength) < 1000 ? [`max ${schema.maxLength}`] : []),
      ...(typeof schema.pattern === 'string' && !NOT_BLANK.has(schema.pattern) ? [KNOWN_PATTERNS.get(schema.pattern) ?? plainPattern(schema.pattern)] : []),
    ]
    return [...(type === 'string' && (schema.format || limits.length) ? [schema.format].filter(Boolean) : [type]), ...limits].join(' ')
  }).join(' or ')
}

const blockTypeOf = (branch: JsonSchema) => ((branch.properties as Record<string, JsonSchema> | undefined)?.type)?.const
const isBlockUnion = (branches: unknown): branches is JsonSchema[] => Array.isArray(branches) && branches.length > 1 && branches.every(blockTypeOf)
const isBlockData = (branches: unknown): branches is JsonSchema[] => Array.isArray(branches) && branches.length > 1
  && branches.every(branch => String(branch.$ref).startsWith('#/$defs/content_') && branch.title)

// A field three in four types share is listed once; a type that repeats an earlier
// type's fields says only what it adds or leaves out.
function blockDataSchema(fields: [unknown, JsonSchema][], root: JsonSchema): JsonSchema {
  const { first } = nowhere()
  const schemas = fields.map(([type, data]) => [type, resolveSchema(data, root)] as const)
  const fieldsOf = (schema: JsonSchema) => Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)
  const shared = [...new Set(schemas.flatMap(([, schema]) => fieldsOf(schema).map(([name]) => name)))].filter((name) => {
    const found = schemas.map(([, schema]) => fieldsOf(schema).find(([other]) => other === name)?.[1]).filter(Boolean)
    return found.length >= schemas.length * 3 / 4 && found.every(field => size(field!) === size(found[0]!))
  })
  const sharedLine = shared.map((name) => {
    const [, schema] = schemas.find(([, schema]) => fieldsOf(schema).some(([other]) => other === name))!
    const lacking = schemas.filter(([, without]) => !fieldsOf(without).some(([field]) => field === name)).map(([type]) => type)
    const line = schemaLine({ type: 'object', required: schema.required, properties: { [name]: (schema.properties as Record<string, JsonSchema>)[name]! } }, root).slice(1, -1)
    return `${lacking.length ? `All but ${lacking.join(', ')}` : 'All'} also take ${line}. `
  }).join('')
  const lines = schemas.map(([type, full]) => {
    const schema: JsonSchema = { ...full, properties: Object.fromEntries(fieldsOf(full).filter(([name]) => !shared.includes(name))) }
    return { type, schema, fields: fieldsOf(schema), line: schemaLine(schema, root, { tool: type as string, near: true, first }) }
  })
  const described = lines.map(({ type, schema, fields: own, line }, index) => {
    const shorter = lines.slice(0, index).map((earlier) => {
      const kept = own.filter(([name, field]) => earlier.fields.some(([other, same]) => other === name && size(same) === size(field)))
      const added = own.filter(field => !kept.includes(field))
      const missing = earlier.fields.map(([name]) => name).filter(name => !kept.some(([other]) => other === name))
      if (kept.length < 3) return line
      return [`as ${earlier.type}`, ...(missing.length ? [`without ${missing.join(', ')}`] : []),
        ...(added.length ? [`plus ${schemaLine({ type: 'object', required: schema.required, properties: Object.fromEntries(added) }, root)}`] : [])].join(' ')
    })
    return `${type} ${[line, ...shorter].sort((a, b) => a.length - b.length)[0]}`
  })
  return { type: 'object', description: `${BLOCK_FIELDS}${sharedLine}${described.join('; ')}` }
}
const BLOCK_FIELDS = 'By type; ? is optional, ?? also takes null, no type shown is text. '

// Every block type repeats one wrapper around its own data, so the wrapper is listed once and the data by type.
function listedInputSchema(value: unknown, root: JsonSchema): unknown {
  if (Array.isArray(value)) return value.map(item => listedInputSchema(item, root))
  if (!value || typeof value !== 'object') return value
  const schema = value as JsonSchema
  if (isBlockUnion(schema.anyOf)) {
    const { anyOf, ...wrapper } = schema
    if (wrapper.properties) {
      // Its data already names every type, so type is not listed a second time.
      const listed = listedInputSchema(wrapper, root) as JsonSchema
      return { ...listed, properties: { ...listed.properties as Record<string, JsonSchema>, type: { type: 'string' } } }
    }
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
    .filter(([key, nested]) => !(key === 'pattern' && NOT_BLANK.has(nested as string)) && !(key === 'minLength' && nested === 1)
      && !(key === 'additionalProperties' && nested === false) && !(key === 'required' && Array.isArray(nested) && !nested.length))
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
  return { ...rest, properties: { ...properties, resource_type: { ...properties.resource_type, description: `Values each kind takes. ${kinds.join('; ')}.${properties.blocks ? ' blocks and updated_at are for content_document only.' : ''}` } } }
}

const size = (value: unknown) => JSON.stringify(value).length
const hasFields = (schema: JsonSchema): boolean => Boolean(schema.properties || (schema.items && hasFields(schema.items as JsonSchema))
  || [schema.anyOf, schema.oneOf].some(branches => (branches as JsonSchema[] | undefined)?.some(hasFields)) || schema.$ref)

// A field whose contents are said in words: its type stays, for clients that build a form or a typed call from it.
function describedField(schema: JsonSchema, description: string): JsonSchema {
  const nullable = ((schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined)?.some(branch => branch.type === 'null')
  const type = schema.type ?? (nullable ? ['object', 'null'] : 'object')
  return {
    type,
    ...([type].flat().includes('array') ? { items: { type: (schema.items as JsonSchema | undefined)?.type ?? 'object' } } : {}),
    ...(schema.maxItems ? { maxItems: schema.maxItems } : {}),
    description,
  }
}

// Page and article blocks are explained once, in update_site_page's description: Codex keeps a tool's description whole, however long its inputs.
const BLOCKS_EXPLAINED_IN = 'update_site_page'

function blocksExplained(schema: JsonSchema): string {
  const items = resolveSchema((schema.properties as Record<string, JsonSchema>).blocks!.items as JsonSchema, schema)
  const { data, media, ...wrapper } = items.properties as Record<string, JsonSchema>
  // What a read adds to a picture is sent back as read, so only what a caller chooses is listed.
  const { asset_id, slot, sort_order, alt_text } = resolveSchema(media!.items as JsonSchema, schema).properties as Record<string, JsonSchema>
  const block = schemaLine({ type: 'object', required: items.required, properties: { ...wrapper, data: { type: 'object' },
    media: { type: 'array', items: { type: 'object', required: ['asset_id', 'slot'], properties: { asset_id, slot, sort_order, alt_text } } } } }, schema)
  const fields = data!.description as string
  return `Each block of a page or article: ${block}. Its data, ${fields[0]!.toLowerCase()}${fields.slice(1)}`
}

function pointToBlocks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pointToBlocks)
  if (!value || typeof value !== 'object') return value
  const schema = value as JsonSchema
  const block = (schema.items as JsonSchema | undefined)?.properties as Record<string, JsonSchema> | undefined
  if ((block?.data?.description as string | undefined)?.startsWith?.(BLOCK_FIELDS)) {
    return { type: schema.type, items: { type: 'object' }, description: `${schema.description ? `${schema.description} ` : ''}Each block as update_site_page describes.` }
  }
  if (schema.$ref === '#/$defs/content_block_media') return { type: 'object', description: 'a picture, as update_site_page describes' }
  if ((schema.description as string | undefined)?.startsWith?.(BLOCK_FIELDS)) return { type: 'object', description: 'the fields update_site_page describes for this type' }
  const listed = Object.fromEntries(Object.entries(schema).map(([key, nested]) => [key, pointToBlocks(nested)]))
  const wrapper = schema.properties as Record<string, JsonSchema> | undefined
  return (wrapper?.data?.description as string | undefined)?.startsWith?.(BLOCK_FIELDS)
    ? { ...listed, properties: { ...listed.properties as object, ...(wrapper!.type ? { type: { type: 'string', description: 'a type update_site_page describes' } } : {}) } } : listed
}

const withoutNull = (schema: JsonSchema): JsonSchema => {
  const branches = (schema.anyOf as JsonSchema[] | undefined)?.filter(branch => branch.type !== 'null')
  if (branches?.length === 1) return { ...branches[0], ...(schema.description ? { description: schema.description } : {}) }
  return Array.isArray(schema.type) && schema.type.includes('null') ? { ...schema, type: schema.type.length === 2 ? schema.type[0] : schema.type.filter(type => type !== 'null') } : schema
}

// Codex drops every note of create_product, which cannot fit its limit, and empties its deepest fields.
// The update tool spells out the ones a price change needs, as their names alone don't say how to fill them.
const SPELLED_OUT: Record<string, string[]> = { stay: ['calendar_rules.weekend_price_minor', 'calendar_rules.pricing_rules'] }

function fieldAt(schema: JsonSchema, path: string, root: JsonSchema): JsonSchema {
  return path.split('.').reduce((node, name) => {
    const resolved = resolveSchema(node, root)
    const field = (resolveSchema((resolved.items as JsonSchema | undefined) ?? resolved, root).properties as Record<string, JsonSchema> | undefined)?.[name]
    if (!field) throw new Error(`MCP listing names a missing field: ${path}`)
    return field
  }, schema)
}

const noted = (name: string, field: JsonSchema, root: JsonSchema) => {
  const note = field.description ?? resolveSchema(field, root).description
  return `${name}: ${schemaLine(field, root)}${note ? ` (${note})` : ''}`
}

// An update takes what its create tool takes, so only what differs is said.
function asInCreate(name: string, field: JsonSchema, created: JsonSchema | undefined, createTool: string, root: JsonSchema): string | null {
  const [fields, known] = [field, created].map(schema => ((schema?.items as JsonSchema | undefined) ?? schema)?.properties as Record<string, JsonSchema> | undefined)
  if (!fields || !known) return null
  const own = Object.entries(fields).filter(([key, value]) => !known[key] || size(withoutNull(value)) !== size(withoutNull(known[key])))
  const missing = Object.keys(known).filter(key => !fields[key])
  const nullable = Object.entries(fields).some(([key, value]) => known[key] && size(value) !== size(known[key]))
  return [`As ${name} in ${createTool}, with only the fields you change`, ...(missing.length ? [`without ${missing.join(', ')}`] : []), ...(nullable ? ['null clears one'] : []),
    ...(own.length ? [`plus ${schemaLine({ type: 'object', properties: Object.fromEntries(own) }, root)}`] : []),
    ...(createTool === 'create_product' ? (SPELLED_OUT[name] ?? []).map(path => noted(path, fieldAt(field, path, root), root)) : [])].join('; ')
}

// The fields of a list's items that another tool already explains, each pointing there.
const ITEMS_EXPLAINED_IN: Record<string, [field: string, tool: string]> = { batch_create_products: ['products', 'create_product'], replace_resource_localizations: ['items', 'put_resource_localization'] }

// OpenAI's Codex deletes every note of a tool whose inputs are longer than this, but keeps field names in the schema itself.
const NOTES_LIMIT = 5000

// The same long list of values twice in one tool is written once.
function withValuesOnce(value: unknown, seen = new Map<string, string>(), name = ''): unknown {
  if (Array.isArray(value)) return value.map(item => withValuesOnce(item, seen, name))
  if (!value || typeof value !== 'object') return value
  const schema = value as JsonSchema
  if (schema.enum && size(schema.enum) > 200) {
    const key = JSON.stringify(schema.enum), first = seen.get(key)
    if (first) return { type: schema.type, description: `${schema.description ? `${schema.description} ` : ''}Values as ${first}.` }
    seen.set(key, name)
  }
  return Object.fromEntries(Object.entries(schema).map(([key, nested]) => [key, key === 'properties'
    ? Object.fromEntries(Object.entries(nested as object).map(([field, inner]) => [field, withValuesOnce(inner, seen, field)])) : withValuesOnce(nested, seen, name)]))
}

function listedInput(tool: McpCatalogToolSnapshot, explained: Map<string, JsonSchema>, written: Written): JsonSchema {
  const isTranslation = (tool.inputSchema.allOf as { if?: JsonSchema }[] | undefined)?.every(rule => (rule.if?.properties as JsonSchema | undefined)?.resource_type)
  const listed = listedInputSchema(isTranslation ? listedTranslationInput(tool.inputSchema) : tool.inputSchema, tool.inputSchema) as JsonSchema
  const root = pointToBlocks(listed) as JsonSchema
  const { $defs, ...whole } = root
  const schema = structuredClone(whole) as JsonSchema
  const fields = schema.properties as Record<string, JsonSchema> | undefined
  if (!fields) return schema
  // The selected business and its ID are explained once, in the server's instructions.
  if (fields.organization_id) fields.organization_id = { type: 'string' }
  const createTool = tool.name.replace(/^update_/, 'create_')
  const created = createTool === tool.name ? undefined : explained.get(createTool)?.properties as Record<string, JsonSchema> | undefined
  const [list, source] = ITEMS_EXPLAINED_IN[tool.name] ?? []
  if (list) {
    const items = (fields[list]!.items as JsonSchema).properties as Record<string, JsonSchema>
    const known = explained.get(source!)!.properties as Record<string, JsonSchema>
    for (const [name, item] of Object.entries(items)) if (known[name] && size(item) > 200) items[name] = { type: item.type, description: `as ${name} in ${source}` }
  }
  for (const [name, field] of Object.entries(fields)) {
    const values = (field.enum ?? (field.items as JsonSchema | undefined)?.enum) as unknown[] | undefined
    const listedIn = values && once(enumLine(values), name, written)
    if (listedIn?.startsWith('as ')) fields[name] = describedField({ ...field, items: field.items && { type: 'string' } }, `${field.description ? `${field.description} ` : ''}Values ${listedIn}.`)
    if (!hasFields(field)) continue
    const resolved = resolveSchema(field, root)
    const note = (field.description ?? resolved.description) as string | undefined
    const contents = [asInCreate(name, resolved, created?.[name], createTool, root), schemaLine(field, root, written, name)].filter(line => line !== null).sort((a, b) => a.length - b.length)[0]!
    const line = describedField(resolved, note ? `${note} ${contents}` : contents)
    if (size(line) < size(field) || JSON.stringify(field).includes('"$ref"')) fields[name] = line
  }
  if (size(schema) <= NOTES_LIMIT) return schema
  return withValuesOnce({ ...whole, properties: { ...whole.properties as object, organization_id: { type: 'string' } } }) as JsonSchema
}

// The tool that explains a value comes first, whatever order the catalog is in.
const explains = (name: string) => name === 'create_product' ? 0 : name === 'update_product' ? 1 : name.startsWith('create_') ? 2 : 3
const byExplaining = (a: { name: string }, b: { name: string }) => explains(a.name) - explains(b.name) || (a.name < b.name ? -1 : 1)

// A long field is explained in the first tool that takes it, create tools first; the others name that tool.
function withSharedFields<T extends { name: string; inputSchema: JsonSchema }>(tools: T[]): T[] {
  const seen = new Map<string, string>()
  for (const tool of [...tools].sort(byExplaining)) {
    const fields = tool.inputSchema.properties as Record<string, JsonSchema> | undefined
    for (const [name, field] of Object.entries(fields ?? {})) {
      const key = JSON.stringify([name, field])
      const source = seen.get(key)
      if (!source) seen.set(key, tool.name)
      else if (size(field) > 200) fields![name] = describedField(field, `As in ${source}.`)
    }
  }
  return tools
}

type Fits = (value: unknown, schema: JsonSchema) => Promise<boolean>
const at = (path: string, name: string) => path ? `${path}.${name}` : name

// Every field of a tool by name, with where it is, to point a misplaced or misnamed field to the right one.
function fieldPaths(schema: JsonSchema, root: JsonSchema, path = '', found = new Map<string, string[]>()): Map<string, string[]> {
  const resolved = resolveSchema(schema, root)
  if (resolved.items) fieldPaths(resolved.items as JsonSchema, root, path, found)
  if (!isBlockUnion(resolved.anyOf)) for (const branch of ((resolved.anyOf ?? resolved.oneOf) as JsonSchema[] | undefined) ?? []) fieldPaths(branch, root, path, found)
  for (const [name, field] of Object.entries((resolved.properties ?? {}) as Record<string, JsonSchema>)) {
    found.set(name, [...new Set([...found.get(name) ?? [], at(path, name)])])
    fieldPaths(field, root, at(path, name), found)
  }
  return found
}

// The field meant: one of that name elsewhere, or the fields sharing its rarest words, such as weekend in weekend_price.
function meant(name: string, paths: Map<string, string[]>): string[] {
  if (paths.has(name)) return paths.get(name)!
  const words = (field: string) => field.split('_').filter(word => word.length > 3)
  const uses = new Map<string, number>()
  for (const field of paths.keys()) for (const word of words(field)) uses.set(word, (uses.get(word) ?? 0) + 1)
  const score = (field: string) => words(field).filter(word => words(name).includes(word)).reduce((sum, word) => sum + 1 / uses.get(word)!, 0)
  const best = Math.max(0, ...[...paths.keys()].map(score))
  // An ID is only meant by a name that is one.
  const near = [...paths].filter(([field]) => best >= 0.5 && score(field) === best && (!field.endsWith('_id') || name.endsWith('_id'))).flatMap(([, where]) => where)
  return near.length <= 3 ? near : []
}

/** What a refused call got wrong, each part with what that place takes, so the caller can fix it instead of guessing. */
export async function whyRefused(value: unknown, root: JsonSchema, fits: Fits): Promise<string[]> {
  const paths = fieldPaths(root, root)
  const walk = async (value: unknown, schema: JsonSchema, path: string, note?: string): Promise<string[]> => {
    const resolved = resolveSchema(schema, root)
    if (await fits(value, resolved)) return []
    const takes = () => `${path ? `${path}: ` : ''}${schemaLine(resolved, root)}${note ? ` (${note})` : ''}`
    if (Array.isArray(value) && resolved.items) {
      const items = (await Promise.all(value.map((item, index) => walk(item, resolved.items as JsonSchema, `${path}[${index}]`, note)))).flat()
      if (items.length) return items
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const fields = value as Record<string, unknown>
      const object = ((resolved.anyOf ?? resolved.oneOf) as JsonSchema[] | undefined)?.filter(branch => resolveSchema(branch, root).properties)
      if (!resolved.properties && object?.length === 1) return walk(value, object[0]!, path, note)
      // A block is checked against the one schema its type has, not every type it is not.
      const blocks = isBlockUnion(resolved.anyOf) ? resolved.anyOf : null
      const block = blocks?.find(candidate => blockTypeOf(candidate) === fields.type)
      const known = { ...resolved.properties as Record<string, JsonSchema> | undefined, ...block?.properties as Record<string, JsonSchema> | undefined }
      if (Object.keys(known).length) {
        const closed = resolved.additionalProperties === false || block?.additionalProperties === false
        const unknown = closed ? Object.keys(fields).filter(name => !known[name]) : []
        const missing = [...new Set([...(resolved.required ?? []) as string[], ...(block?.required ?? []) as string[]])].filter(name => fields[name] === undefined)
        const line = blocks ? '' : takes()
        const small = Boolean(line) && line.length <= 600
        // A field left out is named with what it takes, not left to be found in the whole shape.
        const required = missing.map(name => `${at(path, name)} is required: ${schemaLine(known[name]!, root)}`)
        if (!unknown.length && small) return required.length ? required : [line]
        const inner = small ? [] : (await Promise.all(Object.entries(known).filter(([name]) => fields[name] !== undefined && !(blocks && name === 'type'))
          .map(([name, field]) => walk(fields[name], field, at(path, name), block && name === 'data' ? `${fields.type} data` : (field.description ?? resolveSchema(field, root).description) as string | undefined)))).flat()
        // Names guessed for one field are answered together.
        const byMeant = new Map<string, string[]>()
        for (const name of unknown) {
          const key = meant(name, paths).join(' or ')
          byMeant.set(key, [...byMeant.get(key) ?? [], at(path, name)])
        }
        return [
          ...(blocks && !block ? [`${at(path, 'type')}: a type update_site_page describes`] : []),
          ...[...byMeant].map(([where, names]) => `${names.join(', ')} ${names.length > 1 ? 'are not fields' : 'is not a field'}${where ? `; use ${where}` : ''}`),
          ...(unknown.length ? [small ? line : `${path || 'The call'} takes ${Object.keys(known).join(', ')}`] : []),
          ...required,
          ...inner,
        ]
      }
    }
    return [takes()]
  }
  return walk(value, root, '')
}

/** What tools/list sends. Calls and results are checked against the full definitions. */
export function listedMcpTools(tools: (McpCatalogToolSnapshot & { fileParams?: string[] })[]) {
  const explained = new Map(tools.map(tool => [tool.name, listedInputSchema(tool.inputSchema, tool.inputSchema) as JsonSchema]))
  const first = nowhere().first
  const inputs = new Map([...tools].sort(byExplaining).map(tool => [tool.name, listedInput(tool, explained, { tool: tool.name, first })]))
  return withSharedFields(tools.map((tool) => {
    const { title: _title, idempotentHint, ...hints } = (tool.annotations ?? {}) as Record<string, unknown>
    return {
      name: tool.name, title: tool.title, description: tool.name === BLOCKS_EXPLAINED_IN ? `${tool.description} ${blocksExplained(explained.get(tool.name)!)}` : tool.description,
      inputSchema: inputs.get(tool.name)!,
      // The result carries its own field names; the full contract is in the docs.
      outputSchema: { type: 'object' as const },
      annotations: { ...hints, ...(idempotentHint ? { idempotentHint } : {}) }, securitySchemes: tool.securitySchemes,
      ...(tool.fileParams?.length ? { _meta: { 'openai/fileParams': tool.fileParams } } : {}),
    }
  }))
}
