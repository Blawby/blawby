import { getTableColumns, type Table } from 'drizzle-orm'
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1'
import * as schema from './schema'
import { MAX_D1_BATCH_STATEMENTS } from './d1-limits'
import { publishEvent, type DomainEvent, type EventsEnv } from '~/server/events'

export * from './d1-limits'

export type AppSchema = typeof schema
export type AppDb = DrizzleD1Database<AppSchema> & { $client: D1Database }
export type DbClient = AppDb | D1Database
export type QueryResultRow = Record<string, unknown>

const dbCache = new WeakMap<D1Database, AppDb>()
const databaseEvents = new WeakMap<D1Database, EventsEnv>()

/** A request or Worker event owns this database binding's post-commit publications. */
export function bindDatabaseEvents(db: D1Database | undefined, env: EventsEnv): void {
  if (db) databaseEvents.set(db, { DB: db, EVENTS: env.EVENTS, waitUntil: env.waitUntil })
}

export function createDb(client: D1Database): AppDb {
  const cached = dbCache.get(client)
  if (cached) return cached

  const db = drizzle(client, { schema })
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

export async function queryFirst<T>(db: DbClient, query: string, params: unknown[] = []): Promise<T | null> {
  return await rawClient(db).prepare(query).bind(...params).first<T>()
}

export async function queryAll<T>(db: DbClient, query: string, params: unknown[] = []): Promise<T[]> {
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

export type BatchQuery = { query: string; params?: unknown[]; event?: DomainEvent }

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
) {
  if (queries.length > MAX_D1_BATCH_STATEMENTS) {
    throw new RangeError(
      `${opts.operation ?? 'D1 batch'} contains ${queries.length} statements; maximum is ${MAX_D1_BATCH_STATEMENTS}`,
    )
  }
  const client = rawClient(db)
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

export { rawClient, schema }

/** Every column of a table under an alias, named so a merged statement can read them back. */
export function tableColumnsSql(table: Table, alias: string): string {
  return Object.values(getTableColumns(table)).map(column => `${alias}.${column.name}`).join(', ')
}

/** The names a SELECT returns, read from its outermost select list. */
function selectedColumnNames(query: string): string[] {
  const items: string[] = []
  let depth = 0
  let start = -1
  let item = -1
  const word = (at: number, name: string) => query.slice(at, at + name.length).toUpperCase() === name
    && !/\w/.test(query[at - 1] ?? ' ') && !/\w/.test(query[at + name.length] ?? ' ')
  for (let at = 0; at < query.length; at++) {
    const char = query[at]!
    if (char === "'" || char === '"') {
      at = query.indexOf(char, at + 1)
      if (at < 0) throw new Error('Merged statement has an unterminated string')
    } else if (char === '-' && query[at + 1] === '-') {
      at = query.indexOf('\n', at)
      if (at < 0) break
    } else if (char === '(') depth++
    else if (char === ')') depth--
    else if (depth === 0 && start < 0 && word(at, 'SELECT')) {
      start = at + 6
      const first = start + query.slice(start).search(/\S/)
      item = word(first, 'DISTINCT') ? first + 8 : start
    } else if (depth === 0 && start >= 0 && (char === ',' || word(at, 'FROM'))) {
      items.push(query.slice(item, at).trim())
      item = at + 1
      if (char !== ',') { item = -1; break }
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
  }
}

/** The set a merged statement selected once, as a table of `id`s its parts read. */
export const MERGED_SET = '(SELECT value AS id FROM json_each(merged_set.ids))'

/**
 * Statements that read one set of rows, as one statement that selects the set
 * once. D1 plans a CTE's definition again at every reference, so the set is
 * read once into a JSON array and each part, a column of the one row, reads
 * MERGED_SET. Each part's rows come back as a JSON array and read back as that
 * part's result. `derived` are further CTEs after merged_set (`name AS ...`), for sets made from the first; those named in `beside` are
 * one row each, read once beside merged_set, and a part reads a column of one (`name.ids`) as it reads merged_set's.
 */
export function mergeStatements(set: BatchQuery & { context?: string }, parts: BatchQuery[], derived: BatchQuery[] = [], beside: string[] = []) {
  const columns = parts.map((part, index) => `(SELECT json_group_array(json_object(${selectedColumnNames(part.query)
    .map(name => `'${name}', "${name}"`).join(', ')})) FROM (${part.query})) AS part_${index}`)
  // A correlated set carries the existing outer context into the parts without another CTE reference.
  const rows = `SELECT json_group_array(id) AS ids FROM (${set.query})`
  const source = set.context ? `SELECT ${set.context}.*, (${rows}) AS ids FROM ${set.context}` : rows
  return {
    query: {
      query: `WITH merged_set AS MATERIALIZED (${source})${derived.map(cte => `, ${cte.query}`).join('')} SELECT ${columns.join(', ')} FROM ${['merged_set', ...beside].join(', ')}`,
      params: [...set.params ?? [], ...derived.flatMap(cte => cte.params ?? []), ...parts.flatMap(part => part.params ?? [])],
    },
    read(result: D1Result): D1Result[] {
      const row = result.results[0] as Record<string, string>
      return parts.map((_, index) => ({ ...result, results: JSON.parse(row[`part_${index}`]!) as unknown[] }))
    },
  }
}

/**
 * Row sets and the parts that read them, as one statement that reads each set once (see mergeStatements): a set is one row holding its rows
 * as a JSON array, `name.rows`, which a part reads with json_each. A set or part with `when` is read only while `when` returns a row. The
 * sets' rows come back first, then the parts'; a statement whose caller gated it away reads as every result empty.
 */
export function mergeRowSets(sets: Array<BatchQuery & { name: string; when?: BatchQuery }>, parts: Array<BatchQuery & { when?: BatchQuery }>) {
  type Entry = BatchQuery & { when?: BatchQuery }
  const rows = (entry: Entry, alias = '') => `SELECT json_group_array(json_object(${selectedColumnNames(entry.query)
    .map(name => `'${name}', item."${name}"`).join(', ')}))${alias} FROM ${entry.when ? `(${entry.when.query}) shown CROSS JOIN ` : ''}(${entry.query}) item`
  const params = (entry: Entry) => [...entry.when?.params ?? [], ...entry.params ?? []]
  const columns = [...sets.map((set, index) => `${set.name}.rows AS set_${index}`), ...parts.map((part, index) => `(${rows(part)}) AS part_${index}`)]
  return {
    query: {
      query: `${sets.length ? `WITH ${sets.map(set => `${set.name} AS MATERIALIZED (${rows(set, ' AS rows')})`).join(', ')} ` : ''}SELECT ${columns.join(', ')}${
        sets.length ? ` FROM ${sets.map(set => set.name).join(', ')}` : ''}`,
      params: [...sets.flatMap(params), ...parts.flatMap(params)],
    },
    read(result: D1Result | undefined): D1Result[] {
      const row = result?.results[0] as Record<string, string> | undefined
      return [...sets.map((_, index) => `set_${index}`), ...parts.map((_, index) => `part_${index}`)]
        .map(column => ({ ...result!, results: row ? JSON.parse(row[column]!) as unknown[] : [] }))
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
