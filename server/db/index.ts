import { getTableColumns, type Table } from 'drizzle-orm'
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1'
import { MAX_D1_BATCH_STATEMENTS } from './d1-limits'
import { publishEvent, type DomainEvent, type EventsEnv } from '~/server/events'

export * from './d1-limits'

export type AppDb = DrizzleD1Database & { $client: D1Database }
export type DbClient = AppDb | D1Database
export type QueryResultRow = Record<string, unknown>

const dbCache = new WeakMap<D1Database, AppDb>()
const databaseEvents = new WeakMap<D1Database, EventsEnv>()

/** A request or Worker event owns this database binding's post-commit publications. */
export function bindDatabaseEvents(db: D1Database | undefined, env: EventsEnv): void {
  if (db) databaseEvents.set(db, { DB: db, EVENTS: env.EVENTS, waitUntil: env.waitUntil })
}

/** Every request has a client of its own, so it names no schema: Drizzle walks every table named here, for relational queries only Better Auth makes (`createAuth`). */
export function createDb(client: D1Database): AppDb {
  const cached = dbCache.get(client)
  if (cached) return cached

  const db = drizzle(client)
  dbCache.set(client, db)
  return db
}

// Distinguish an already-wrapped AppDb from the raw D1Database binding via
// $client, not query — Cloudflare's own D1Database binding has since grown a
// native `query` method (part of its Sessions API), which made the old
// `'query' in client` check a false positive: it misidentified the raw
// binding as already-wrapped, skipped createDb()/drizzle(), and calls like
// `.get()` crashed with "ensureDb(...).get is not a function". $client is a
// Drizzle-only property (AppDb = DrizzleD1Database & { $client: D1Database })
// that the raw binding will never carry, so this stays correct regardless of
// what Cloudflare adds to D1Database next.
function isWrappedDb(client: DbClient): client is AppDb {
  return '$client' in client
}

function rawClient(client: DbClient): D1Database {
  return isWrappedDb(client) ? client.$client : client
}

/** What a request's document batch has read, by statement, and the instant it was read at. */
type ReadAhead = { at: Date; reads: Map<string, D1Result> }
const readAheads = new WeakMap<D1Database, ReadAhead>()
const readKey = (query: string, params: unknown[] = []) => `${query}\0${JSON.stringify(params)}`

/**
 * Sends a document's statements as one batch, each once, before its readers ask for them. A reader on the same request's client that sends the
 * same statement with the same parameters gets those rows; any other statement goes to D1 as usual. `known` are rows the request already holds.
 */
export async function readAhead(db: DbClient, queries: BatchQuery[], opts: { operation: string; at: Date; known?: Array<BatchQuery & { rows: unknown[] }> }) {
  const unique = [...new Map(queries.map(query => [readKey(query.query, query.params), query]))]
  const results = unique.length ? await executeBatch(db, unique.map(([, query]) => query), opts) : []
  readAheads.set(rawClient(db), { at: opts.at, reads: new Map([
    ...unique.map(([key], index): [string, D1Result] => [key, results[index]!]),
    ...(opts.known ?? []).map(({ query, params, rows }): [string, D1Result] => [readKey(query, params), { success: true, results: rows, meta: {} } as unknown as D1Result]),
  ]) })
}

/** The rows the document's batch read for a statement, each reader's own copy. */
function readRows(client: D1Database, query: string, params?: unknown[]): D1Result | undefined {
  const read = readAheads.get(client)?.reads.get(readKey(query, params))
  return read && { ...read, results: (read.results as object[]).map(row => ({ ...row })) }
}

/** The instant a request's reads are made at: its document batch's, or now. */
export function readInstant(db: DbClient): Date {
  return readAheads.get(rawClient(db))?.at ?? new Date()
}

export async function queryFirst<T>(db: DbClient, query: string, params: unknown[] = []): Promise<T | null> {
  const read = readRows(rawClient(db), query, params)
  if (read) return (read.results[0] ?? null) as T | null
  return await rawClient(db).prepare(query).bind(...params).first<T>()
}

export async function queryAll<T>(db: DbClient, query: string, params: unknown[] = []): Promise<T[]> {
  const read = readRows(rawClient(db), query, params)
  if (read) return read.results as T[]
  return (await rawClient(db).prepare(query).bind(...params).all<T>()).results
}

export async function execute(db: DbClient, query: string, params: unknown[] = []) {
  return await rawClient(db).prepare(query).bind(...params).run()
}

type PreparedStatementResult<T> = {
  results: T[]
}

type BoundCompatStatement = {
  first<T = QueryResultRow>(): Promise<T | null>
  all<T = QueryResultRow>(): Promise<PreparedStatementResult<T>>
  run(): Promise<Awaited<ReturnType<AppDb['run']>>>
}

export function prepareStatement(db: DbClient, query: string) {
  const runWithParams = (...params: unknown[]): BoundCompatStatement => ({
    async first<T = QueryResultRow>() {
      return await queryFirst<T>(db, query, params)
    },
    async all<T = QueryResultRow>() {
      return { results: await queryAll<T>(db, query, params) }
    },
    async run() {
      return await execute(db, query, params)
    },
  })

  return {
    first<T = QueryResultRow>() {
      return runWithParams().first<T>()
    },
    all<T = QueryResultRow>() {
      return runWithParams().all<T>()
    },
    run() {
      return runWithParams().run()
    },
    bind(...params: unknown[]): BoundCompatStatement {
      return runWithParams(...params)
    },
  }
}

export type BatchQuery = { query: string; params?: unknown[]; event?: DomainEvent; combinedRows?: true }

/** A value a statement binds, or the SQL that reads it in the statement's batch, as SQL with its parameters. */
export function bound(value: string | BatchQuery): { query: string; params: unknown[] } {
  return typeof value === 'string' ? { query: '?', params: [value] } : { query: value.query, params: value.params ?? [] }
}

/**
 * Runs multiple writes as a single atomic D1 batch (all-or-nothing), unlike
 * sequential execute() calls, which have no transactional guarantee.
 */
export async function executeBatch(
  db: DbClient,
  queries: BatchQuery[],
  opts: { operation?: string } = {},
): Promise<D1Result[]> {
  if (queries.length > MAX_D1_BATCH_STATEMENTS) {
    throw new RangeError(
      `${opts.operation ?? 'D1 batch'} contains ${queries.length} statements; maximum is ${MAX_D1_BATCH_STATEMENTS}`,
    )
  }
  const client = rawClient(db)
  const read = queries.map(({ query, params }) => readRows(client, query, params))
  if (read.some(Boolean)) {
    const missing = queries.filter((_, index) => !read[index])
    const rows = missing.length ? await executeBatch(db, missing, opts) : []
    return read.map(result => result ?? rows.shift()!)
  }
  const statements = queries.map(({ query, params = [] }) => client.prepare(query).bind(...params))
  const results = await client.batch(statements)
  const env = databaseEvents.get(client)
  if (env && queries.some(query => query.event)) {
    const events = queries.flatMap((query, index) => query.event && (results[index]?.meta.changes ?? 0) > 0 ? [query.event] : [])
    try {
      await Promise.all(events.map(event => publishEvent(env, event)))
    } catch (cause) {
      throw new Error(`${opts.operation ?? 'Database batch'} committed, but its events could not be published`, { cause })
    }
  }
  return results
}

export { rawClient }

/** D1 reports its own failures with a `D1_` code ahead of the message (https://developers.cloudflare.com/d1/observability/debug-d1/#error-list). */
export function isDatabaseFailure(error: unknown): boolean {
  return error instanceof Error && /^D1_[A-Z_]+:/.test(error.message)
}

/** Every column of a table under an alias, named so a merged statement can read them back. */
export function tableColumnsSql(table: Table, alias: string): string {
  return Object.values(getTableColumns(table)).map(column => `${alias}.${column.name}`).join(', ')
}

/** The names a SELECT returns, read from its outermost select list. */
export function selectedColumnNames(query: string): string[] {
  const items: string[] = []
  let depth = 0
  let item = -1
  for (const { 0: token, index: at } of query.matchAll(/'[^']*'?|"[^"]*"?|--[^\n]*|[(),]|\bSELECT\b(?:\s+DISTINCT\b)?|\bFROM\b/gi)) {
    if (token[0] === "'" || token[0] === '"') {
      if (token.length === 1 || token.at(-1) !== token[0]) throw new Error('Merged statement has an unterminated string')
    } else if (token === '(') depth++
    else if (token === ')') depth--
    else if (depth || token[0] === '-') continue
    else if (/^S/i.test(token)) { if (item < 0) item = at + token.length }
    else if (item >= 0) {
      items.push(query.slice(item, at).trim())
      item = at + 1
      if (token !== ',') { item = -1; break }
    }
  }
  // A select list with no FROM ends with the statement.
  if (item >= 0) items.push(query.slice(item).trim())
  return items.map(expression => {
    const name = /\bAS\s+(\w+)$/i.exec(expression)?.[1] ?? /^(?:\w+\.)?(\w+)$/.exec(expression)?.[1]
    if (!name) throw new Error(`Merged statement column needs a name: ${expression}`)
    return name
  })
}

/**
 * A statement that reads `source` as the CTE `name`, merged into the statement's own leading WITH. A materialized CTE is read once; D1 otherwise
 * plans its definition into every reference.
 */
export function withCte(name: string, source: BatchQuery, statement: BatchQuery, materialized = false): BatchQuery {
  const query = statement.query.trimStart()
  const cte = `${name} AS ${materialized ? 'MATERIALIZED ' : ''}(${source.query})`
  return {
    query: /^WITH\s/i.test(query) ? `WITH ${cte}, ${query.slice(5)}` : `WITH ${cte} ${query}`,
    params: [...source.params ?? [], ...statement.params ?? []],
    ...statement.combinedRows ? { combinedRows: true } : {},
  }
}

/** The set a merged statement selected once, as a table of `id`s its parts read. */
export const MERGED_SET = '(SELECT value AS id FROM json_each(merged_set.ids))'

/** A statement's rows as one JSON array, `rows`, in the statement's `order` where it names one: an aggregate has no order of its own. */
export function rowsJson(statement: BatchQuery & { order?: string }): string {
  return `SELECT json_group_array(json_object(${selectedColumnNames(statement.query).map(name => `'${name}', "${name}"`).join(', ')})${
    statement.order ? ` ORDER BY ${statement.order}` : ''}) AS rows FROM (${statement.query})`
}

/**
 * Read several relations without collecting a site's rows into one D1 value.
 * The ordinal preserves each SELECT's order across the compound query.
 */
export function combineReadRows(parts: BatchQuery[]) {
  const names = parts.map(part => selectedColumnNames(part.query))
  const query: BatchQuery = {
    combinedRows: true,
    query: parts.map((part, index) =>
      `SELECT ${index} AS part, row_number() OVER () AS ordinal,
        json_array(${names[index]!.map(name => part.combinedRows && name === 'row' ? 'json("row")' : `"${name}"`).join(', ')}) AS row FROM (${part.query})`,
    ).join(' UNION ALL ') + ' ORDER BY part, ordinal',
    params: parts.flatMap(part => part.params ?? []),
  }
  return { query, read(result: D1Result): D1Result[] {
    const rows: unknown[][] = names.map(() => [])
    for (const { part, row } of result.results as { part: number; row: string | unknown[] }[]) {
      const values = typeof row === 'string' ? JSON.parse(row) as unknown[] : row
      rows[part]!.push(Object.fromEntries(names[part]!.map((name, index) => [name, values[index]])))
    }
    return rows.map(results => ({ ...result, results }))
  } }
}

/**
 * Statements that read one set of rows, each selecting the set itself. A set that grows with the business is read this way: merged into one row
 * its parts would meet D1's 2,000,000-byte row limit.
 */
export function statementsOverSet(set: BatchQuery, parts: BatchQuery[]): BatchQuery[] {
  return parts.map(part => part.query.includes(MERGED_SET)
    ? withCte('merged_set', set, { ...part, query: part.query.replaceAll(MERGED_SET, 'merged_set') }, true) : part)
}

export function combineReadsOverSet(set: BatchQuery, parts: BatchQuery[]) {
  const groups: ReturnType<typeof combineReadRows>[] = []
  for (let start = 0; start < parts.length; start += 5) {
    const group = combineReadRows(parts.slice(start, start + 5))
    groups.push({ ...group, query: statementsOverSet(set, [group.query])[0]! })
  }
  return {
    queries: groups.map(group => group.query),
    read: (rows: D1Result[]) => groups.flatMap((group, index) => group.read(rows[index]!)),
  }
}

/**
 * Statements that read one set of rows, as one statement that selects the set
 * once. D1 plans a CTE's definition again at every reference, so the set is
 * read once into a JSON array and each part, a column of the one row, reads
 * MERGED_SET. Each part's rows come back as a JSON array and read back as that
 * part's result. `derived` are further CTEs after merged_set (`name AS ...`), for sets made from the first; those named in `beside` are
 * one row each, read once beside merged_set, and a part reads a column of one (`name.ids`) as it reads merged_set's. Statements that share
 * whole row sets rather than ids pass no `set`: each set is a `derived` CTE of rowsJson, named in `beside`.
 */
export function mergeStatements(set: BatchQuery & { context?: string; order?: string } | null, parts: Array<BatchQuery & { order?: string }>, derived: BatchQuery[] = [], beside: string[] = []) {
  // Each row is a JSON array of its values, read back by the part's column names: an object per row repeats every name and costs D1 the time to build it.
  const names = parts.map(part => selectedColumnNames(part.query))
  const columns = parts.map((part, index) => `(SELECT json_group_array(json_array(${names[index]!.map(name => `"${name}"`).join(', ')})${
    part.order ? ` ORDER BY ${part.order}` : ''}) AS rows FROM (${part.query})) AS part_${index}`)
  // A correlated set carries the existing outer context into the parts without another CTE reference.
  const rows = set && `SELECT json_group_array(id${set.order ? ` ORDER BY ${set.order}` : ''}) AS ids FROM (${set.query})`
  const source = set?.context ? `SELECT ${set.context}.*, (${rows}) AS ids FROM ${set.context}` : rows
  const ctes = [...(source ? [`merged_set AS MATERIALIZED (${source})`] : []), ...derived.map(cte => cte.query)]
  return {
    query: {
      query: `WITH ${ctes.join(', ')} SELECT ${columns.join(', ')} FROM ${[...(set ? ['merged_set'] : []), ...beside].join(', ')}`.replace(/^WITH {2}| FROM $/g, ''),
      params: [...set?.params ?? [], ...derived.flatMap(cte => cte.params ?? []), ...parts.flatMap(part => part.params ?? [])],
    },
    read(result: D1Result): D1Result[] {
      const row = result.results[0] as Record<string, string>
      return names.map((columns, index) => ({ ...result, results: (JSON.parse(row[`part_${index}`]!) as unknown[][])
        .map(values => Object.fromEntries(columns.map((name, at) => [name, values[at]]))) }))
    },
  }
}

/**
 * Every row of a scan that has no natural bound, read a page at a time so a
 * long list is neither cut off nor loaded in one statement. `sql` ends before
 * its LIMIT; the page size and offset are bound here.
 */
export async function queryAllPages<T>(db: DbClient, sql: string, params: unknown[], pageSize = 500): Promise<T[]> {
  const rows: T[] = []
  for (let offset = 0; ; offset += pageSize) {
    const page = await queryAll<T>(db, `${sql} LIMIT ? OFFSET ?`, [...params, pageSize, offset])
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

/** A product that is still the business's: a removed home is kept only for the stays and conversations that name it, and reads everywhere else as an unknown id. */
export const presentProductSql = (alias: string) => `${alias}.removed_at IS NULL`
