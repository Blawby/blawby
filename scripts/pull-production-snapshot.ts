// Transfer a production snapshot, refresh staging, or catch up a named replacement.
import { execFileSync } from 'node:child_process'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { experimental_readRawConfig as readRawWranglerConfig, unstable_readConfig as readWranglerConfig } from 'wrangler'
import { MIGRATED_ROW_QUERIES, PENDING_RESERVATION_WEBHOOKS_QUERY, applyFinalInserts, compareSnapshots, confirmSnapshot, printTransferReport, requireConfirmedSnapshot, readD1QueryResponse, SCHEMA_OBJECTS_QUERY, transferDatabaseExport } from './transfer-database-export.mjs'

const { values } = parseArgs({
  options: {
    staging: { type: 'boolean', default: false },
    production: { type: 'boolean', default: false },
    out: { type: 'string' },
    export: { type: 'string' },
    source: { type: 'string', default: 'DB' },
    target: { type: 'string' },
    'source-file': { type: 'string' },
    'delta-from': { type: 'string' },
    'pre-switch': { type: 'boolean' },
    final: { type: 'boolean' },
    recover: { type: 'string' },
  },
  strict: true,
})
// `--out` alone is the preflight. Beside a load it keeps the transformed
// target at that path, which is what a later `--delta-from` compares against.
const loads = (['staging', 'production'] as const).filter(name => values[name])
if (loads.length > 1 || (loads.length === 0 && !values.out)) throw new Error('Choose one of --staging or --production, or --out <target.sqlite> alone for a preflight.')
const target = loads[0] ?? 'out'
if (target === 'production' && (!values.target || !values.out)) throw new Error('--production requires --target <replacement database name> and --out <snapshot.sqlite>.')
if (target !== 'production' && values.target !== undefined) throw new Error('--target requires --production.')
const deltaFrom = values['delta-from'] ? resolve(values['delta-from']) : null
const beforeSwitch = Boolean(values['pre-switch'])
const productionCatchUp = target === 'production' && Boolean(deltaFrom)
if (productionCatchUp && beforeSwitch === Boolean(values.final)) {
  throw new Error('--production --delta-from requires exactly one of --pre-switch or --final.')
}
if (!productionCatchUp && (beforeSwitch || values.final)) {
  throw new Error('--pre-switch and --final require --production --delta-from.')
}
if (deltaFrom && !productionCatchUp) throw new Error('--delta-from is for production catch-ups. Use --staging for a full staging refresh.')
if (values.recover && !beforeSwitch) throw new Error('--recover requires --production --pre-switch --delta-from.')
const recoveryPath = values.recover ? resolve(values.recover) : null
for (const path of [target !== 'production' ? values.out : undefined, values.export]) {
  if (path && existsSync(resolve(path))) throw new Error(`Target already exists: ${resolve(path)}`)
}
if (recoveryPath && !existsSync(recoveryPath)) throw new Error(`Recovery snapshot does not exist: ${recoveryPath}`)
try { process.loadEnvFile() } catch (error) {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
}
if (values['source-file'] && target !== 'out') throw new Error('--source-file is for a read-only preflight.')
if (values['source-file'] && values.source !== 'DB') throw new Error('Choose --source or --source-file, not both.')
if (values['source-file'] && values.export) throw new Error('--export keeps a new export; --source-file has none to keep.')
// Copied production OAuth ciphertext left Cedar's staging consultations at
// FAILED_TO_GET_ACCESS_TOKEN before any Google request. The transfer cannot
// make foreign ciphertext usable; Better Auth owns reconnect and encryption:
// https://www.better-auth.com/docs/concepts/oauth
const preserveDestinationAuth = target === 'staging' && values.source === 'DB'
// Replacements carry the previous database's auth, so name that source explicitly.
if (target === 'production' && values.source === 'DB') {
  throw new Error(`--${target} loads a replacement database; name that environment's previous database with --source <database>.`)
}
const wrangler = resolve('node_modules/wrangler/bin/wrangler.js')
const accountId = process.env.CF_ACCOUNT_ID
const apiToken = process.env.CLOUDFLARE_API_TOKEN
let apiRequests = 0
let remainingQuota = 1200
const cloudflareFetch: typeof fetch = async (input, options) => {
  apiRequests++
  // The transform holds the event loop for minutes, and Cloudflare closes the
  // read's idle keep-alive connection meanwhile. Until the loop reads that close,
  // fetch reuses the socket and the binding check after the transform failed
  // with "other side closed" (rehearsal, 2026-12-30). One turn of the loop lets
  // the pool drop it first.
  await new Promise(resolve => setImmediate(resolve))
  const response = await fetch(input, options)
  const quotas = [...(response.headers.get('ratelimit') ?? '').matchAll(/;\s*r=(\d+)/gu)]
    .map(match => Number(match[1]))
  if (quotas.length) remainingQuota = Math.min(...quotas)
  return response
}
const live = values.source === 'DB' && !values['source-file']
if (values.export && !values.export.endsWith('.sqlite')) throw new Error('--export keeps the source as SQLite: name it .sqlite.')
// The database the deployed production Worker is using now, whatever wrangler.toml names.
const productionBinding = async () => {
  const workerName = readWranglerConfig({ config: 'wrangler.toml', env: '' }).name
  if (!accountId || !apiToken || !workerName) throw new Error('Production snapshot requires CF_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and a Worker name.')
  const workerUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}`
  const get = async <T>(path: string) => {
    const response = await cloudflareFetch(workerUrl + path, { headers: { authorization: `Bearer ${apiToken}` } })
    if (!response.ok) throw new Error(`Could not read the production Worker ${path}: HTTP ${response.status}`)
    const { success, result } = await response.json() as { success?: boolean; result?: T }
    if (!success || !result) throw new Error(`Cloudflare did not return the production Worker ${path}.`)
    return result
  }
  const { deployments } = await get<{ deployments: Array<{ versions: Array<{ version_id: string; percentage: number }> }> }>('/deployments')
  const active = deployments[0]?.versions.filter(version => version.percentage > 0)
  if (!active?.length) throw new Error('Cloudflare did not return an active production Worker deployment.')
  const databases = await Promise.all(active.map(async ({ version_id }) => {
    const version = await get<{ resources?: { bindings?: Array<{ type: string; name: string; database_id?: string }> } }>(`/versions/${version_id}`)
    const id = version.resources?.bindings?.find(binding => binding.type === 'd1' && binding.name === 'DB')?.database_id
    if (!id) throw new Error('An active production Worker version has no D1 binding named DB.')
    return id
  }))
  if (new Set(databases).size !== 1) throw new Error('Active production Worker versions disagree on the DB binding.')
  return { workerName, databaseId: databases[0]! }
}
if (live) {
  const { workerName, databaseId } = await productionBinding()
  console.log(`Verified deployed Worker ${workerName} serves D1 ${databaseId}. Accepted mode: ${target === 'staging' ? 'staging refresh' : 'preflight'} source read.`)
  values.source = databaseId
}

/**
 * A failed `d1 execute` prints `✘ [ERROR]` with nothing after it and writes the
 * reason to a file, so CI shows an import that died at query 16465 for no
 * stated cause. WRANGLER_LOG_PATH puts that file in a directory we own — the
 * default location differs per platform, and guessing it means the reporter
 * throws ENOENT over the very error it was meant to report.
 */
const logDirectory = mkdtempSync(join(tmpdir(), 'blawby-wrangler-logs-'))

// Wrangler reports a one-hour signed download URL for the entire source. It
// belongs only in the private process output, never in shared CI diagnostics.
const redactExportUrls = (value: string) => value.replace(/https:\/\/[^\s"'<>]*(?:X-Amz-Signature|X-Amz-Credential|Signature)=[^\s"'<>]*/gi, '[redacted signed export URL]')

function printWranglerLogs(): void {
  const names = readdirSync(logDirectory)
  if (names.length === 0) {
    console.error(`wrangler wrote no log under ${logDirectory}.`)
    return
  }
  for (const name of names) {
    const path = join(logDirectory, name)
    console.error(`--- ${path} ---`)
    console.error(redactExportUrls(readFileSync(path, 'utf8')))
    console.error(`--- end ${path} ---`)
  }
}

const run = (args: string[], json = false) => {
  try {
    return execFileSync(process.execPath, [wrangler, ...args], {
      cwd: process.cwd(),
      stdio: json ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId, WRANGLER_LOG_PATH: logDirectory },
    })
  } catch (error) {
    console.error(`wrangler ${args.join(' ')} failed.`)
    printWranglerLogs()
    // Keep the original failure and stack, including captured process output,
    // while removing credentials from every field Node prints for that error.
    if (error instanceof Error) {
      error.message = redactExportUrls(error.message)
      if (error.stack) error.stack = redactExportUrls(error.stack)
      for (const key of ['stdout', 'stderr']) {
        const output = Reflect.get(error, key)
        if (typeof output === 'string') Reflect.set(error, key, redactExportUrls(output))
      }
      const output = Reflect.get(error, 'output')
      if (Array.isArray(output)) Reflect.set(error, 'output', output.map(value => typeof value === 'string' ? redactExportUrls(value) : value))
    }
    throw error
  }
}

const identifier = (value: string) => '"' + value.replaceAll('"', '""') + '"'

/**
 * D1 refuses a query result over 50 MB, and a row can hold 2 MB, so pages are cut by size:
 * https://developers.cloudflare.com/d1/platform/limits/
 * JSON writes a byte as at most six, so 5 MB of values and the row that crosses it stay under 50 MB.
 */
const PAGE_BYTES = 5_000_000
/** Tables whose first page shares one request; most have no second. */
const FIRST_PAGE_TABLES = 25
const FIRST_PAGE_ROWS = 1000

/**
 * Copies the live database into a SQLite file through ordinary paged reads, so
 * it keeps serving throughout. Rows are read in rowid order, and a table is read
 * only after every table that references it: a row commits after the rows it
 * references, so each copied row's parent is committed before its table's read
 * starts. A row written after its table was read is left for the next catch-up.
 */
async function readLiveDatabase(databaseId: string, path: string): Promise<void> {
  type Page = { columns: string[]; rows: SQLInputValue[][] }
  const started = performance.now()
  let requests = 0
  let databaseMs = 0
  const raw = async (batch: Array<{ sql: string; params?: string[] }>): Promise<Page[]> => {
    requests++
    const response = await cloudflareFetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/raw`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ batch }),
    })
    if (!response.ok) throw new Error(`D1 read failed: HTTP ${response.status}: ${await response.text()}`)
    const body = await response.json() as { success?: boolean; result?: Array<{ success?: boolean; meta?: { duration?: number }; results?: Page }> }
    if (body.success !== true || body.result?.length !== batch.length) throw new Error(`D1 read did not return ${batch.length} results: ${batch[0]!.sql}`)
    return body.result.map((result, index) => {
      if (result.success !== true || !result.results) throw new Error(`D1 read did not return results: ${batch[index]!.sql}`)
      databaseMs += result.meta?.duration ?? 0
      return result.results
    })
  }
  const [kinds, objects] = await raw([{ sql: "SELECT name, type FROM pragma_table_list WHERE schema = 'main'" }, { sql: "SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY rowid" }])
  const tableKinds = new Map(kinds!.rows as Array<[string, string]>)
  const schema = objects!.rows.filter(([, name]) => tableKinds.get(String(name)) !== 'shadow') as Array<[string, string, string]>
  writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
  const copy = new DatabaseSync(path)
  try {
    // Tables load one at a time, children before their parents.
    copy.exec('PRAGMA foreign_keys = OFF')
    const tables = schema.filter(([type]) => type === 'table')
    for (const [, , sql] of tables) copy.exec(sql)
    for (const [type, , sql] of schema) if (type === 'view') copy.exec(sql)
    // Only the search index's derived writes run during a copy; business triggers still wait.
    for (const [type, name, sql] of schema) if (type === 'trigger' && name.startsWith('search_index_')) copy.exec(sql)
    const reads = tables.filter(([, name]) => tableKinds.get(name) === 'table').map(([, table]) => {
      // Generated columns are computed again by the copy; only stored ones are read.
      const columns = (copy.prepare(`PRAGMA table_xinfo(${identifier(table)})`).all() as unknown as Array<{ name: string; hidden: number }>)
        .filter(column => column.hidden === 0).map(column => identifier(column.name))
      return {
        table, after: Number.MIN_SAFE_INTEGER, rows: 0, bytes: 0, requests: 0, seconds: 0, done: false,
        sql: `SELECT read_row, read_bytes, ${columns.join(', ')} FROM (
          SELECT *, sum(row_bytes) OVER (ORDER BY read_row ROWS UNBOUNDED PRECEDING) AS read_bytes FROM (
            SELECT rowid AS read_row, ${columns.join(', ')}, ${columns.map(column => `length(CAST(coalesce(${column}, '') AS BLOB))`).join(' + ')} + ${4 * columns.length} AS row_bytes
            FROM ${identifier(table)} WHERE rowid > CAST(? AS INTEGER) ORDER BY rowid LIMIT CAST(? AS INTEGER)))
          WHERE read_bytes - row_bytes < CAST(? AS INTEGER) ORDER BY read_row`,
        insert: copy.prepare(`INSERT INTO ${identifier(table)} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`),
      }
    })
    const save = (read: typeof reads[number], page: Page, rows: number, bytes: number) => {
      copy.exec('BEGIN')
      for (const row of page.rows) read.insert.run(...row.slice(2))
      copy.exec('COMMIT')
      const last = page.rows.at(-1)
      const size = Number(last?.[1] ?? 0)
      // Fewer rows than asked for and fewer bytes than allowed: the table ended.
      read.done = page.rows.length < rows && size < bytes
      if (last) read.after = Number(last[0])
      read.rows += page.rows.length
      read.bytes += size
    }
    // Read parents first and a booking that arrives mid-read leaves its nights and messages without it.
    const referencing = new Map(reads.map(read => [read.table, new Set<string>()]))
    for (const read of reads) {
      for (const { table } of copy.prepare(`PRAGMA foreign_key_list(${identifier(read.table)})`).all() as unknown as Array<{ table: string }>) {
        const children = referencing.get(table)
        if (!children) throw new Error(`${read.table} references ${table}, which is not a table this read copies`)
        if (table !== read.table) children.add(read.table)
      }
    }
    const shared = { requests, seconds: 0 }
    const finished = new Set<string>()
    const bytes = PAGE_BYTES / FIRST_PAGE_TABLES
    while (finished.size < reads.length) {
      const ready = reads.filter(read => !finished.has(read.table) && [...referencing.get(read.table)!].every(child => finished.has(child)))
      if (!ready.length) throw new Error(`Foreign keys form a cycle among: ${reads.filter(read => !finished.has(read.table)).map(read => read.table).join(', ')}`)
      const firstStarted = performance.now()
      for (let start = 0; start < ready.length; start += FIRST_PAGE_TABLES) {
        const group = ready.slice(start, start + FIRST_PAGE_TABLES)
        const pages = await raw(group.map(({ sql, after }) => ({ sql, params: [after, FIRST_PAGE_ROWS, bytes].map(String) })))
        for (const [index, read] of group.entries()) save(read, pages[index]!, FIRST_PAGE_ROWS, bytes)
        shared.requests++
      }
      shared.seconds += (performance.now() - firstStarted) / 1000
      for (const read of ready) {
        const readStarted = performance.now()
        while (!read.done) {
          const rows = Math.ceil(PAGE_BYTES / (read.bytes / read.rows))
          const [page] = await raw([{ sql: read.sql, params: [read.after, rows, PAGE_BYTES].map(String) }])
          save(read, page!, rows, PAGE_BYTES)
          read.requests++
        }
        read.seconds = (performance.now() - readStarted) / 1000
        finished.add(read.table)
      }
    }
    const line = (name: string, rows: number, count: number, size: number, seconds: number) => console.log(`${name.padEnd(36)}${String(rows).padStart(9)}${String(count).padStart(10)}${(size / 1e6).toFixed(2).padStart(9)}${seconds.toFixed(1).padStart(9)}`)
    console.log(`${'read'.padEnd(36)}     rows  requests       MB  seconds`)
    line('(schema and first pages)', 0, shared.requests, 0, shared.seconds)
    for (const read of reads) line(read.table, read.rows, read.requests, read.bytes, read.seconds)
    const total = (key: 'rows' | 'bytes') => reads.reduce((sum, read) => sum + read[key], 0)
    line('total', total('rows'), requests, total('bytes'), (performance.now() - started) / 1000)
    console.log(`D1 spent ${(databaseMs / 1000).toFixed(1)}s of that running the queries.`)
    // Remaining indexes and business triggers follow the rows.
    for (const [type, , sql] of schema) if (type !== 'table' && type !== 'view' && !(type === 'trigger' && sql.startsWith('CREATE TRIGGER search_index_'))) copy.exec(sql)
  } finally {
    copy.close()
  }
}

// The baseline this transfer builds must be the one server/db/schema.ts
// describes, or the payload is written for a schema no deploy will run.
if (!deltaFrom) execFileSync('yarn', ['lint:schema-drift'], { cwd: process.cwd(), stdio: 'inherit' })

const directory = mkdtempSync(join(tmpdir(), 'blawby-snapshot-'))
try {
  const productionEnv = target === 'production' ? ['--env='] : []
  const databaseInfo = (name: string) => JSON.parse(run(['d1', 'info', name, ...productionEnv, '--json'], true)) as { uuid?: string; name?: string; running_in_region?: string }
  let productionTargetId: string | undefined
  if (values.target) {
    const replacement = databaseInfo(values.target)
    if (!replacement.uuid || replacement.name !== values.target) throw new Error('--target must name the replacement database itself.')
    if (replacement.running_in_region !== 'WNAM') throw new Error('The production replacement must be in WNAM.')
    productionTargetId = replacement.uuid
  }
  const checkProductionTarget = async () => {
    if (!productionTargetId) return
    const { workerName, databaseId } = await productionBinding()
    const serving = productionTargetId === databaseId
    if (serving && beforeSwitch) throw new Error('--pre-switch requires a target the deployed production Worker is not serving.')
    if (!serving && values.final) throw new Error('--final requires the deployed production Worker to be serving the target.')
    if (serving && !deltaFrom) throw new Error('The production Worker is already serving the database this bulk load would clear.')
    if (!deltaFrom) {
      const { rawConfig } = readRawWranglerConfig({ config: 'wrangler.toml', env: '' })
      if ([rawConfig, ...Object.values(rawConfig.env ?? {})].some(env =>
        env.d1_databases?.some((database: { binding: string; database_id?: string }) =>
          database.binding === 'DB' && database.database_id === productionTargetId),
      )) throw new Error('A bulk load requires a --target that no environment in wrangler.toml binds as DB.')
    }
    const mode = recoveryPath ? 'pre-switch recovery' : beforeSwitch ? 'pre-switch' : values.final ? 'final' : 'bulk load'
    console.log(`Verified deployed Worker ${workerName} serves D1 ${databaseId}. Accepted mode: ${mode} for D1 ${productionTargetId}.`)
  }
  await checkProductionTarget()
  const destination = productionTargetId ? [productionTargetId, ...productionEnv, '--remote'] : ['DB', '--env', target, '--remote']
  const query = <T>(sql: string) => (JSON.parse(run(['d1', 'execute', ...destination, '--command', sql, '--json'], true)) as Array<{ results: T[] }>)[0]?.results ?? []
  const out = values.out ? resolve(values.out) : join(directory, 'target.sqlite')
  const receiptPath = productionTargetId ? join(dirname(out), `.confirmed-${productionTargetId}.json`) : null
  const verifyStartingPoint = () => {
    if (!receiptPath || !deltaFrom) return
    if (recoveryPath === deltaFrom && !existsSync(receiptPath)) return
    requireConfirmedSnapshot(receiptPath, deltaFrom)
  }
  verifyStartingPoint()
  if (recoveryPath && productionTargetId && receiptPath) {
    if (!accountId || !apiToken) throw new Error('Recovery requires CF_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.')
    const remote = join(directory, 'recovery.sqlite')
    await readLiveDatabase(productionTargetId, remote)
    compareSnapshots(recoveryPath, remote)
    await checkProductionTarget()
    verifyStartingPoint()
    confirmSnapshot(receiptPath, null, recoveryPath)
    console.log(`Zero content differences. Pass this exact path next: --delta-from ${JSON.stringify(recoveryPath)}`)
  } else {
    const runDirectory = receiptPath ? mkdtempSync(join(dirname(out), `${basename(out, '.sqlite')}-${new Date().toISOString().replaceAll(':', '-')}-`)) : dirname(out)
    const confirmedPath = join(runDirectory, basename(out))
    const targetPath = receiptPath ? join(runDirectory, 'pending.sqlite') : out
    const dumpPath = values.export ? resolve(values.export) : join(directory, 'source.sqlite')
    // The transfer below owns validation, destination auth preservation,
    // payload generation and load audits for either copy.
    if (!values['source-file']) {
      if (!accountId || !apiToken) throw new Error('Database snapshot requires a configured Cloudflare account and API token.')
      const source = live ? { uuid: values.source } : databaseInfo(values.source)
      if (!source.uuid) throw new Error(`Could not resolve the source database: ${values.source}`)
      if (source.uuid === productionTargetId) throw new Error('--source and --target must identify different databases.')
      await readLiveDatabase(source.uuid, dumpPath)
    }

    const readFinishedAt = new Date()
    const payloadPath = values.out ? `${confirmedPath}.payload.${values.final ? 'json' : 'sql'}` : join(directory, 'payload.sql')
    const manifest = await transferDatabaseExport(values['source-file'] ? resolve(values['source-file']) : dumpPath, targetPath, { payloadPath, preserveDestinationAuth, omitWebhooks: target === 'staging', deltaFrom, beforeSwitch, checkMedia: target === 'out' })
    printTransferReport(manifest)
    if (beforeSwitch) {
      const snapshot = new DatabaseSync(targetPath, { readOnly: true })
      try {
        const horizon = new Date(readFinishedAt.getTime() + 30 * 60_000).toISOString()
        const pending = snapshot.prepare(`SELECT min(due_at) AS earliest, count(CASE WHEN due_at <= ? THEN 1 END) AS due
          FROM scheduled_guest_messages WHERE status = 'pending'`).get(horizon)!
        console.log(`Pre-switch read finished at ${readFinishedAt.toISOString()}. Earliest pending send: ${pending.earliest ?? 'none'}. Pending due by ${horizon}: ${pending.due}.`)
      } finally { snapshot.close() }
    }
    const rows = manifest.tables.reduce((total, table) => total + table.target_rows, 0)
    if (target === 'out') {
      console.log(`Preflight passed: ${manifest.tables.length} tables (${rows} rows) from ${values.source} into ${targetPath}; payload ${manifest.payload?.files.join(', ')}. Nothing remote was written.`)
    } else {
      // The payload is data only and must match the exact current migration
      // chain before any remote row is written.
      const expectedSchema = manifest.schema
      if (!expectedSchema) throw new Error('The transfer did not report the schema it built')
      const key = (object: { type: string; name: string }) => `${object.type} ${object.name}`
      const actualSchema = new Map(query<{ type: string; name: string; sql: string }>(SCHEMA_OBJECTS_QUERY).map(object => [key(object), object.sql]))
      const drift = expectedSchema.filter(object => actualSchema.get(key(object)) !== object.sql).map(key)
      if (drift.length || actualSchema.size !== expectedSchema.length) {
        throw new Error(`${target} D1 does not carry the current migration chain (${drift.length ? drift.slice(0, 5).join(', ') : 'extra objects'} differ); no data was written. Apply pending forward migrations or use the schema replacement in docs/operations/release-and-outage-prevention.md if a referenced constraint changed.`)
      }
      // Every deploy runs `d1 migrations apply` before it ships. A destination
      // whose ledger does not already record each migration file would have the
      // baseline applied again on top of the rows loaded here, so it is refused
      // until it was built with `wrangler d1 migrations apply`.
      const ledgered = query<{ n: number }>("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'd1_migrations'")[0]?.n === 1
        ? query<{ name: string }>('SELECT name FROM d1_migrations ORDER BY name').map(row => row.name)
        : []
      const migrationFiles = readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()
      if (JSON.stringify(ledgered) !== JSON.stringify(migrationFiles)) {
        throw new Error(`${target} D1 records migrations [${ledgered.join(', ')}] but the repository has [${migrationFiles.join(', ')}]; no data was written. Build it with \`wrangler d1 migrations apply\`, not by executing the baseline file.`)
      }
      if (deltaFrom) {
        if (!accountId || !apiToken) throw new Error('Remote delta requires a configured Cloudflare account and API token.')
        if (!productionTargetId || !receiptPath) throw new Error('Production catch-up requires a named target.')
        requireConfirmedSnapshot(receiptPath, deltaFrom)
        await checkProductionTarget()
        const execute = async (request: { sql: string, params?: string[] } | { batch: Array<{sql: string, params: string[]}> }) =>
          readD1QueryResponse(await cloudflareFetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${productionTargetId}/query`, {
            method: 'POST', headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
            body: JSON.stringify(request),
          }))
        if (values.final) {
          const refused = join(dirname(out), `${basename(runDirectory)}.refused.jsonl`)
          const appliedLog = `${receiptPath}.applied.jsonl`
          const applied = new Set(existsSync(appliedLog) ? readFileSync(appliedLog, 'utf8').split('\n').filter(Boolean) : [])
          const entries = JSON.parse(readFileSync(payloadPath, 'utf8')) as Parameters<typeof applyFinalInserts>[0]
          const pending = entries.filter(entry => !applied.has(JSON.stringify([entry.table, entry.key.map(name => entry.row[name])]))).length
          const budget = Math.min(1200 - apiRequests, remainingQuota)
          if (pending * 2 > budget) throw new Error(`Final catch-up can require ${pending * 2} D1 requests. Only ${Math.max(0, budget)} remain in the request budget.`)
          const counts = { applied: 0, 'already applied': 0, refused: 0 }
          writeFileSync(refused, '', { mode: 0o600 })
          console.log(`Replacement database ID: ${productionTargetId}. Refused inserts: ${refused}. Applied log: ${appliedLog}`)
          try {
            await applyFinalInserts(entries, execute, record => {
              const status = record.status as keyof typeof counts
              counts[status]++
              if (status === 'refused') appendFileSync(refused, JSON.stringify(record) + '\n')
              else {
                const identity = JSON.stringify([record.table, record.key])
                if (!applied.has(identity)) appendFileSync(appliedLog, identity + '\n', { mode: 0o600 })
              }
              if (status !== 'applied' || ['bookings', 'stay_nights'].includes(record.table)) {
                console.log(JSON.stringify(record, (key, value) => ['row', 'request'].includes(key) ? undefined : value))
              }
            }, applied)
          } finally {
            console.log(`Final catch-up: ${counts.applied} applied, ${counts['already applied']} already applied, ${counts.refused} refused. Review file: ${refused}`)
          }
          if (counts.refused) process.exitCode = 1
        } else {
          console.log(`Pending comparison for --recover if needed: ${targetPath}`)
          const applied = await execute({ sql: readFileSync(payloadPath, 'utf8') })
          if (applied.error) throw new Error(applied.error)
        }
      } else {
        // A remote `--file` import prints its upload progress to stdout ahead of
        // the JSON even with `--json`, and an interrupted import exits zero with
        // no JSON at all — so success is the parsed result, not the exit code.
        const files = manifest.payload?.files ?? []
        await checkProductionTarget()
        if (receiptPath) {
          rmSync(receiptPath, { force: true })
          rmSync(`${receiptPath}.applied.jsonl`, { force: true })
        }
        for (const [index, file] of files.entries()) {
          await checkProductionTarget()
          try {
            const importOutput = run(['d1', 'execute', ...destination, '--file', file, '--json'], true)
            const imported = JSON.parse(importOutput.slice(importOutput.indexOf('['))) as Array<{ success: boolean }>
            if (!Array.isArray(imported) || imported.length === 0 || imported.some(result => result.success !== true)) throw new Error('The import did not return a successful D1 result')
          } catch (error) {
            throw new Error(`${target} import stopped at file ${index + 1} of ${files.length} (${file}); the files after it were not sent. Run the load again, with a fresh --export path if one was given: its first file clears what this one left.`, { cause: error })
          }
          console.log(`Loaded file ${index + 1} of ${files.length}.`)
        }
      }
      if (!deltaFrom) {
        // Cross-environment payloads leave destination signing keys untouched;
        // account identities are replaced while their own matching grants stay.
        const restoredTables = manifest.tables.filter(table => !(preserveDestinationAuth && table.table === 'jwks'))
        // Rows of scalar counts: D1 refuses a UNION ALL across every table
        // ("too many terms in compound SELECT") and more than 100 result
        // columns, so the tables are counted 50 to a row.
        const loaded: Record<string, number> = {}
        for (let start = 0; start < restoredTables.length; start += 50) {
          const [counts] = query<Record<string, number>>(`SELECT ${restoredTables.slice(start, start + 50).map(table =>
            `(SELECT count(*) FROM ${identifier(table.table)}) AS ${identifier(table.table)}`,
          ).join(', ')}`)
          Object.assign(loaded, counts)
        }
        const mismatches = restoredTables.filter(table => loaded?.[table.table] !== table.target_rows)
        if (mismatches.length) throw new Error(`${target} import row counts differ: ${mismatches.map(table => table.table).join(', ')}`)
        const pending = query<{ n: number }>(PENDING_RESERVATION_WEBHOOKS_QUERY)[0]?.n
        if (pending === undefined || pending > manifest.pending_reservation_webhooks) throw new Error(`${target} would send ${pending} reservation events; the source has ${manifest.pending_reservation_webhooks} to send`)
        const [unmigrated] = query<Record<string, number>>(`SELECT ${Object.entries(MIGRATED_ROW_QUERIES).map(([name, sql]) => `(SELECT count(*) FROM (${sql})) AS ${identifier(name)}`).join(', ')}`)
        if (!unmigrated || Object.values(unmigrated).some(rows => rows !== 0)) throw new Error(`${target} holds rows the data-changing migrations did not reach: ${JSON.stringify(unmigrated)}`)
      }
      if (receiptPath && !values.final) {
        confirmSnapshot(receiptPath, targetPath, confirmedPath)
        console.log(`Pass this exact path next: --delta-from ${JSON.stringify(confirmedPath)}`)
      }
      if (!values.final) console.log(`Finished snapshot apply for ${values.target ?? target}.`)
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
  rmSync(logDirectory, { recursive: true, force: true })
}
