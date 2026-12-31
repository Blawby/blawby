#!/usr/bin/env node
// Offline transfer of a database export into the current migration chain.
// Never imported by application runtime.
//
//   node scripts/transfer-database-export.mjs <source.sql|source.sqlite> <target.sqlite>
//     [--payload <payload.sql>] [--preserve-destination-auth] [--delta-from <earlier-target.sqlite>]
//
// A source is copied at the migration recorded in its D1 ledger, then every
// migration it has not had runs on the copied rows, as a deploy would run it.
// Any ledger/schema mismatch fails visibly. The result is audited under CHECK
// and foreign-key enforcement.
//
// With --payload the script also writes the data-only replacement for a
// database built from the same migration chain: <payload>.001.sql, .002.sql and
// so on, which `wrangler d1 execute --file` applies in order. A catch-up uses
// one query batch against the previous transformed snapshot.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { CONTENT_DOCUMENT_SCOPE_QUERY, MEDIA_PLACEMENT_OWNER_AUDIT_QUERY } from './audit-orphaned-media-placements.mjs'
import { isSupportedMediaPlacement } from '../shared/media-placement-contract.ts'

register('../tests/unit/support/alias-hooks.mjs', import.meta.url)

const [{ organizationRoles }, { PRODUCT_KINDS }] = await Promise.all([
  import('../utils/organization-access.ts'),
  import('../shared/product-kinds.ts'),
])

/** The roles the access matrix declares. Anything else evaluates to no permissions. */
const DECLARED_ORGANIZATION_ROLES = new Set(Object.keys(organizationRoles))

const MIGRATIONS_DIRECTORY = 'migrations'
const hash = value => createHash('sha256').update(value).digest('hex')
const qi = value => `"${value.replaceAll('"', '""')}"`
const assert = (condition, message) => { if (!condition) throw new Error(message) }

function migrationFiles(directory) {
  return readdirSync(resolve(directory))
    .filter(name => /^\d{4}_.+\.sql$/u.test(name))
    .sort()
}

const V31 = 'migrations-history/v31'
const productionHotfixes = () => migrationFiles(resolve(V31, 'production-hotfixes')).map(name => resolve(V31, 'production-hotfixes', name))

/** The statements of a migration that change rows; two versions may define a view or a pragma differently and still leave the same rows. */
const dataStatements = file => readFileSync(file, 'utf8').split('--> statement-breakpoint')
  .map(statement => statement.replace(/^\s*--.*$/gmu, '').trim())
  .filter(statement => !/^CREATE\s+TRIGGER\b/iu.test(statement) && /(?:^|;)\s*(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/iu.test(statement))
  .join('\n')

function sourceMigrationChains(currentFiles) {
  const v31Staging = migrationFiles(V31).map(name => resolve(V31, name))
  // The production hotfixes were applied to both databases, after two extra
  // migrations on staging. Keep the exact ledger and schema checks for both.
  return [
    currentFiles.map(name => resolve(MIGRATIONS_DIRECTORY, name)),
    [...v31Staging.filter(file => basename(file) < '0012_'), ...productionHotfixes()],
    [...v31Staging, ...productionHotfixes()],
  ]
}

function migrationChainSql() {
  const migrations = migrationFiles(MIGRATIONS_DIRECTORY)
  assert(migrations[0] === '0000_baseline.sql', 'Migration chain must start with migrations/0000_baseline.sql')
  return migrations.map(name => readFileSync(resolve(MIGRATIONS_DIRECTORY, name), 'utf8')).join('\n')
}

/** SQLite may reformat whitespace outside literals when it persists DDL. */
function normalizedSchema(db) {
  return db.prepare(SCHEMA_OBJECTS_QUERY).all().map(row => {
    const sql = row.sql.split(/('(?:[^']|'')*')/).map((part, index) =>
      index % 2 ? part : part.replace(/\s+/g, ' ')).join('').trim()
    return `${row.type} ${row.name}\n${sql}`
  }).sort()
}

function sameSchema(left, right) {
  return JSON.stringify(normalizedSchema(left)) === JSON.stringify(normalizedSchema(right))
}

export function openDatabase(path) {
  if (!path.endsWith('.sql')) return new Database(path, { readonly: true, fileMustExist: true })
  const db = new Database(':memory:')
  db.pragma('foreign_keys = OFF')
  db.exec(readFileSync(path, 'utf8'))
  return db
}

// FTS virtual/shadow rows are derived by their canonical table triggers during the copy.
const tableNames = db => db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT IN ('d1_migrations', '__drizzle_migrations') ORDER BY name").all().map(row => row.name)
const columns = (db, table) => db.prepare(`PRAGMA table_info(${qi(table)})`).all().map(row => row.name)
/** The v31 columns whose values the transfer itself moves; any other column the current schema lacks stops the copy. */
const MOVED_COLUMNS = { bookings: ['nights_held_at'], member_scheduling: ['calendar_account_id', 'calendar_ids_json'] }

/**
 * Copying a row is not the event that created it: a booking's trigger would
 * announce every past reservation again. Only the search index's derived
 * writes run while rows are copied; the other triggers return after them.
 */
const businessTriggers = db => db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name NOT LIKE 'search\\_index\\_%' ESCAPE '\\' ORDER BY name").all()

/** Reservation events the reservation-webhooks task has still to send. */
const PENDING_RESERVATION_WEBHOOK = "webhook_enqueued_at IS NULL AND event_name IN ('reservation.created', 'reservation.updated', 'reservation.cancelled')"
export const PENDING_RESERVATION_WEBHOOKS_QUERY = `SELECT count(*) AS n FROM activity_entries WHERE ${PENDING_RESERVATION_WEBHOOK}`

/** Copy every row by column name. A column new in `to` takes its declared default. */
function copyRows(from, to) {
  const held = new Set(tableNames(to))
  const missing = tableNames(from).filter(table => !held.has(table))
  assert(missing.length === 0, `The current schema has no table for: ${missing.join(', ')}; no rows were written remotely`)
  const schemaMatches = sameSchema(from, to)
  to.pragma('foreign_keys = OFF')
  let addressed = 0
  to.transaction(() => {
    const triggers = businessTriggers(to)
    for (const { name } of triggers) to.exec(`DROP TRIGGER ${qi(name)}`)
    for (const table of tableNames(from)) {
      const accepted = columns(to, table)
      const names = columns(from, table).filter(name => accepted.includes(name))
      const lost = columns(from, table).filter(name => !accepted.includes(name) && !MOVED_COLUMNS[table]?.includes(name))
      assert(lost.length === 0, `The current schema has no column for: ${lost.map(name => `${table}.${name}`).join(', ')}; no rows were written remotely`)
      const rows = transferRows(from, table, names.map(qi).join(','))
      // v32: a translation is addressed by its source document, so it carries no slug or path of its own.
      if (table === 'content_documents' && !schemaMatches) for (const row of rows) {
        if (row.row_role !== 'representation' || (row.slug === null && row.path === null)) continue
        Object.assign(row, { slug: null, path: null })
        addressed++
      }
      const insert = to.prepare(`INSERT INTO ${qi(table)} (${names.map(qi).join(',')}) VALUES (${names.map(() => '?').join(',')})`)
      for (const row of rows) insert.run(...names.map(name => row[name]))
      assert(digest(rows, names) === digest(to.prepare(`SELECT * FROM ${qi(table)}`).all(), names), `${table}: copy differs`)
    }
    for (const { sql } of triggers) to.exec(sql)
  })()
  return addressed
}

const digest = (rows, names) => hash(rows.map(row => JSON.stringify(names.map(name => row[name]))).sort().join('\n'))

/** Advance a private copy; the original replacement artifact stays immutable. */
function comparisonDatabase(path) {
  const original = new Database(path, { readonly: true, fileMustExist: true })
  let comparison
  try { comparison = new Database(original.serialize()) } finally { original.close() }
  const expected = new Database(':memory:')
  try {
    const files = migrationFiles(MIGRATIONS_DIRECTORY)
    const hasManifest = existsSync(`${path}.manifest.json`)
    const recorded = hasManifest ? JSON.parse(readFileSync(`${path}.manifest.json`, 'utf8')) : null
    if (hasManifest) {
      assert(recorded && typeof recorded === 'object' && !Array.isArray(recorded), 'The initial transfer manifest is invalid')
      assert(recorded.baseline_sha256 === hash(readFileSync(resolve(MIGRATIONS_DIRECTORY, files[0]), 'utf8')), 'The initial transfer was built from another baseline')
    }
    const matches = []
    for (let index = 0; index < files.length; index++) {
      expected.exec(readFileSync(resolve(MIGRATIONS_DIRECTORY, files[index]), 'utf8'))
      if (sameSchema(comparison, expected)) matches.push(index)
    }
    let applied
    if (recorded?.target_migrations !== undefined) {
      assert(Array.isArray(recorded.target_migrations) && recorded.target_migrations.length > 0
        && JSON.stringify(recorded.target_migrations) === JSON.stringify(files.slice(0, recorded.target_migrations.length)), 'The initial transfer does not record a prefix of the current migration chain')
      applied = recorded.target_migrations.length - 1
      assert(matches.includes(applied), 'The initial transfer schema differs from its recorded migration stage')
    } else {
      assert(matches.length === 1, 'The initial transfer migration stage is unknown or ambiguous; explicitly reconcile its migration history before a final delta')
      applied = matches[0]
    }
    comparison.pragma('foreign_keys = ON')
    for (const file of files.slice(applied + 1)) comparison.exec(readFileSync(resolve(MIGRATIONS_DIRECTORY, file), 'utf8'))
    assert(sameSchema(comparison, expected), 'The initial transfer cannot advance to the current migration chain')
    assert(comparison.pragma('foreign_key_check').length === 0, 'The advanced comparison has foreign key violations')
    return comparison
  } catch (error) {
    comparison.close()
    throw error
  } finally { expected.close() }
}

const LOCALIZED_OWNER_TABLES = {
  organization: 'organization', business_location: 'business_locations', product: 'products',
  collection: 'collections', media_asset: 'media_assets', article_category: 'article_categories',
}

/** What the data-changing migrations must have done to every copied row; checked again on the loaded database. */
export const MIGRATED_ROW_QUERIES = {
  weekend_prices_are_adjustments: 'SELECT id FROM prices WHERE weekend = 1',
  every_home_has_a_calendar_export_address: 'SELECT product_id FROM product_stay_configs WHERE calendar_export_token IS NULL',
  every_cancelled_message_has_a_reason_code: "SELECT id FROM scheduled_guest_messages WHERE status = 'cancelled' AND error_code IS NULL",
}

/** Every query must return no rows on a valid target. */
export const TARGET_INVARIANT_QUERIES = {
  ...MIGRATED_ROW_QUERIES,
  article_tags_absent: "SELECT id FROM content_documents WHERE kind = 'article' AND json_type(metadata_json, '$.tags') IS NOT NULL",
  // Every media object is addressed by the organization that owns it; a key left
  // anywhere else is a row the rename did not reach.
  // A placement renders its asset; one left pointing at a deleted asset is a
  // broken image on a live page.
  placements_show_live_assets: `SELECT p.id FROM media_placements p JOIN media_assets a ON a.id = p.asset_id
    WHERE p.status = 'active' AND a.status = 'deleted'`,
  media_keys_live_under_their_organization: `SELECT id FROM media_assets
    WHERE r2_key IS NOT NULL AND instr(r2_key, 'organizations/' || organization_id || '/') <> 1`,
  retired_site_names_are_gone: `SELECT id FROM analytics_summaries WHERE kind = 'site_day'
    UNION ALL SELECT id FROM content_blocks WHERE data_json ->> '$.source' LIKE 'site\\_%' ESCAPE '\\'
    UNION ALL SELECT id FROM activity_entries WHERE json_type(payload_json, '$.visibility_scope') IS NOT NULL OR instr(payload_json ->> '$.deep_link', '/sites/') > 0`,
  media_owner_scope: MEDIA_PLACEMENT_OWNER_AUDIT_QUERY,
  document_owner_scope: `WITH scope AS (${CONTENT_DOCUMENT_SCOPE_QUERY}) SELECT d.id FROM content_documents d WHERE (SELECT count(*) FROM scope s WHERE s.id = d.id) <> 1`,
  editorial_representation_scope: `SELECT d.id FROM content_documents d WHERE d.row_role = 'representation' AND d.kind <> 'resource' AND NOT EXISTS (
    SELECT 1 FROM content_documents r WHERE r.id = d.root_id AND r.row_role = 'root'
      AND r.kind = d.kind AND r.organization_id = d.organization_id)`,
  organization_source_locale: `SELECT o.id FROM organization o WHERE
    (o.subdomain IS NOT NULL OR EXISTS(SELECT 1 FROM organization_locales l WHERE l.organization_id=o.id)
     OR EXISTS(SELECT 1 FROM content_documents d WHERE d.organization_id=o.id AND d.row_role='root'))
    AND (SELECT count(*) FROM organization_locales l WHERE l.organization_id=o.id AND l.is_source=1 AND l.status='published')<>1`,
  block_parent_scope: `SELECT b.id FROM content_blocks b WHERE b.parent_block_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_blocks p WHERE p.id = b.parent_block_id AND p.document_id = b.document_id)`,
  // Every localized resource is scoped by its organization. This used to add a
  // site to that scope for all but Product, which was the same organization
  // said twice.
  localized_resource_owner_scope: `SELECT r.id FROM content_documents r WHERE r.kind = 'resource' AND NOT (
    ${Object.entries(LOCALIZED_OWNER_TABLES).map(([type, table]) => `(r.resource_type = '${type}' AND EXISTS (SELECT 1 FROM ${table} o WHERE o.id = r.resource_id AND ${type === 'organization' ? 'o.id' : 'o.organization_id'} = r.organization_id))`).join(' OR ')})`,
  // An Instagram or Facebook thread has no home.
  channel_thread_scope: `SELECT t.external_thread_id FROM channel_threads t JOIN conversations r ON r.id = t.conversation_id
    LEFT JOIN product_stay_configs c ON c.product_id = t.product_id AND c.organization_id = t.organization_id
    LEFT JOIN bookings b ON b.id = r.booking_id AND b.organization_id = r.organization_id
    WHERE r.kind <> 'booking' OR r.organization_id <> t.organization_id
       OR (CASE WHEN t.provider <> 'channex' THEN t.product_id IS NOT NULL
          WHEN c.product_id IS NULL THEN 1
          WHEN b.id IS NULL THEN r.location_id IS NOT c.location_id
          ELSE t.product_id IS NOT coalesce(b.booked_product_id, b.product_id) END)`,
  // A conversation titled by its channel is a channel's thread, or a channel reservation's that named no guest.
  channel_participant_addressable: `SELECT r.id FROM conversations r WHERE json_type(r.payload_json, '$.participant') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM channel_threads t WHERE t.conversation_id = r.id AND t.organization_id = r.organization_id)
    AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = r.booking_id AND b.organization_id = r.organization_id AND b.owner = 'channel')`,
  channel_booking_thread_scope: `SELECT t.external_thread_id FROM channel_threads t JOIN bookings s
    ON s.provider = t.provider AND s.external_booking_id = t.external_booking_id
    WHERE s.organization_id <> t.organization_id OR s.product_id <> t.product_id
      OR (SELECT c.id FROM conversations c WHERE c.booking_id = s.id AND c.kind = 'booking') IS NOT t.conversation_id`,
  // The retired model must leave no trace.
  no_hero_description: "SELECT id FROM content_blocks WHERE type = 'hero' AND json_type(data_json, '$.description') IS NOT NULL",
  no_slug_cased_page_titles: "SELECT id FROM content_documents WHERE kind = 'page' AND title IN ('home','about','contact','location','services','pricing','donate','schedule','privacy','terms','third-party-notices')",
  no_offering_grid_blocks: "SELECT id FROM content_blocks WHERE type = 'offering_grid'",
  // Every Product is buyable: at least one variant. SQL cannot express this as
  // a constraint without making inserts circular, so it is audited here.
  every_product_has_a_variant: 'SELECT p.id FROM products p WHERE NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id)',
  // A place to stay is at one location with its stay settings; the kind alone is not a home.
  every_home_has_stay_settings: "SELECT p.id FROM products p WHERE p.kind = 'stay' AND NOT EXISTS (SELECT 1 FROM product_stay_configs c WHERE c.organization_id = p.organization_id AND c.product_id = p.id)",
  // A location-scoped price belongs to a product that location actually offers.
  price_location_scope: `SELECT p.id FROM prices p WHERE p.location_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM product_variants v JOIN product_locations pl ON pl.product_id = v.product_id AND pl.location_id = p.location_id
     WHERE v.id = p.product_variant_id)`,
  // A page grid names pages published by the same organization.
  page_grid_targets_exist: `SELECT b.id FROM content_blocks b, json_each(b.data_json, '$.page_ids') j
    WHERE b.type = 'page_grid' AND NOT EXISTS (
      SELECT 1 FROM content_documents d JOIN content_documents owner ON owner.id = b.document_id
       WHERE d.id = j.value AND d.kind = 'page' AND d.row_role = 'root' AND d.organization_id = owner.organization_id)`,
  // A booking holds a seat at a real occurrence of the product it names.
  booking_session_scope: `SELECT b.id FROM bookings b WHERE b.product_session_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM product_sessions s WHERE s.id = b.product_session_id AND s.product_id = b.product_id)`,
  // `visibility` says whether a document is listed in its index, and those are
  // the only two answers. The CHECK covers root articles and social posts; this
  // covers every row, so a value stranded on a kind the CHECK does not reach is
  // still caught.
  document_visibility_is_listed_or_unlisted: `SELECT id FROM content_documents
    WHERE visibility IS NOT NULL AND visibility NOT IN ('listed', 'unlisted')`,
  // Social posts are read by the social_posts block from the canonical feed;
  // a grid that copied them, or a block holding its own copy, is stale data.
  social_posts_are_read_not_copied: `SELECT id FROM content_blocks WHERE (type = 'feature_grid' AND data_json ->> '$.source' = 'organization_updates')
    OR (type = 'social_posts' AND json_type(data_json, '$.items') IS NOT NULL)`,

}

export async function auditTargetInvariants(target, checkMedia = true) {
  const results = Object.entries(TARGET_INVARIANT_QUERIES).map(([name, query]) => ({
    name, violations: target.prepare(query).all().reduce((total, row) => total + Number(row.orphaned_count ?? 1), 0), sql_sha256: hash(query),
  }))
  // The owner/slot vocabulary is declared in TypeScript, not in SQL: a slot the
  // contract does not know renders nowhere, and no constraint would catch it.
  const placements = target.prepare('SELECT DISTINCT owner_type, slot FROM media_placements').all()
  const unsupported = placements.filter(row => !isSupportedMediaPlacement(row))
  results.push({ name: 'media_placement_slots_are_declared', violations: unsupported.length, unsupported: unsupported.map(row => `${row.owner_type}:${row.slot}`) })
  // Roles are declared in TypeScript (utils/organization-access.ts), not in SQL.
  // A role the matrix does not know evaluates to no permissions at all, so a row
  // carrying a retired one is a person who quietly cannot reach their own tenant.
  //
  // This fails rather than rewriting the row. Mapping a retired role onto a
  // surviving one is a privilege decision: `member` granted nothing and
  // `editor` was scoped to a single location, so rewriting either to `admin`
  // hands out settings, billing and member management that nobody approved —
  // and an audit that accepts the resulting `admin` cannot see it happened.
  // Whoever runs the transfer resolves the row first.
  //
  // Only live authorization counts. A member row authorizes; an invitation
  // authorizes while it is pending. An accepted or revoked one is a record of
  // what happened and grants nothing.
  const roles = target.prepare(`
    SELECT DISTINCT role FROM member WHERE role IS NOT NULL
    UNION SELECT DISTINCT role FROM invitation WHERE role IS NOT NULL AND status = 'pending'
  `).all().map(row => String(row.role))
  // A member holds several roles, stored comma-separated as Better Auth stores them; each must be declared.
  const undeclared = roles.filter(role => role.split(',').some(name => !DECLARED_ORGANIZATION_ROLES.has(name.trim())))
  results.push({ name: 'organization_roles_are_declared', violations: undeclared.length, undeclared })
  // The R2 keys are the ones this transfer rewrites, and the objects were
  // copied to organizations/<id>/ in R2, outside this file. So every active
  // R2 row's public URL is fetched: one that does not answer 200 is an image
  // the rewrite would break, and the transfer names it. A deleted asset's
  // object is gone on purpose.
  if (!checkMedia) return results
  const media = target.prepare("SELECT id, public_url FROM media_assets WHERE status = 'active' AND provider = 'cloudflare_r2' AND public_url IS NOT NULL").all()
  const unserved = []
  for (let offset = 0; offset < media.length; offset += 12) {
    const batch = await Promise.all(media.slice(offset, offset + 12).map(async (row) => {
      try {
        const response = await fetch(String(row.public_url), { method: 'HEAD', signal: AbortSignal.timeout(20_000) })
        return response.status === 200 ? null : `${row.id} ${row.public_url}: HTTP ${response.status}`
      } catch (error) {
        // "fetch failed" says nothing; the reason is its cause.
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null
        const detail = cause ? [Reflect.get(cause, 'code'), Reflect.get(cause, 'syscall'), Reflect.get(cause, 'hostname'), cause.message].filter(Boolean).join(' ') : null
        return `${row.id} ${row.public_url}: ${error instanceof Error ? error.message : String(error)}${detail ? ` (${detail})` : ''}`
      }
    }))
    unserved.push(...batch.filter(Boolean))
  }
  results.push({ name: 'media_objects_are_served', violations: unserved.length, unserved, fetched: media.length })
  return results
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`
  const text = String(value)
  if (text.includes('\0')) return `CAST(X'${Buffer.from(text).toString('hex')}' AS TEXT)`
  return `'${text.replaceAll("'", "''")}'`
}

/** Child-first order: a table appears before every table it references. */
function childFirstOrder(db, tables) {
  const fks = tables.flatMap(table => db.prepare(`PRAGMA foreign_key_list(${qi(table)})`).all().map(row => ({ child: table, parent: row.table })))
  const order = []
  const pending = new Set(tables)
  while (pending.size) {
    const leaves = [...pending].filter(table => !fks.some(fk => fk.parent === table && fk.child !== table && pending.has(fk.child))).sort()
    assert(leaves.length > 0, `Unresolved foreign key cycle: ${[...pending].join(', ')}`)
    for (const table of leaves) { order.push(table); pending.delete(table) }
  }
  return order
}

/** Primary-key columns in key order; a table without one cannot be copied as a delta. */
function primaryKey(db, table) {
  return db.prepare(`PRAGMA table_info(${qi(table)})`).all().filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name)
}

const isDayCount = (table, row) => table === 'analytics_summaries' && row.kind !== 'session'
const rowKey = (row, names) => JSON.stringify(names.map(name => row[name]))
// Restore local claims before channel claims. A channel may have sold a night
// that was already occupied by a local booking.
function transferRows(db, table, projection = '*') {
  const order = table === 'stay_nights'
    ? " ORDER BY (SELECT owner FROM bookings WHERE id = stay_nights.booking_id) = 'channel'"
    : ''
  return db.prepare(`SELECT ${projection} FROM ${qi(table)}${order}`).all()
}


/** Foreign keys as { child, from, parent, to }, one entry per key. */
function foreignKeys(db, tables) {
  return tables.flatMap((child) => {
    const keys = new Map()
    for (const row of db.prepare(`PRAGMA foreign_key_list(${qi(child)})`).all()) {
      const key = keys.get(row.id) ?? { child, parent: row.table, from: [], to: [] }
      key.from.push(row.from)
      key.to.push(row.to ?? primaryKey(db, row.table)[row.seq])
      keys.set(row.id, key)
    }
    return [...keys.values()]
  })
}

/** A row that names another row of its own table follows it. */
function parentFirst(rows, selfKeys) {
  const key = (row, names) => JSON.stringify(names.map(name => row[name]))
  const parents = selfKeys.map(({ from, to }) => ({ from, rows: new Map(rows.map(row => [key(row, to), row])) }))
  const placed = new Set()
  const ordered = []
  const place = (row) => {
    if (placed.has(row)) return
    placed.add(row)
    for (const parent of parents) {
      const found = parent.rows.get(key(row, parent.from))
      if (found) place(found)
    }
    ordered.push(row)
  }
  rows.forEach(place)
  return ordered
}

export function compareSnapshots(expectedPath, actualPath) {
  const expected = new Database(expectedPath, { readonly: true, fileMustExist: true })
  const actual = new Database(actualPath, { readonly: true, fileMustExist: true })
  try {
    assert(sameSchema(expected, actual), 'Replacement schema differs from the pending snapshot')
    const differences = tableNames(expected).filter(table => {
      const names = columns(expected, table)
      return digest(transferRows(expected, table), names) !== digest(transferRows(actual, table), names)
    })
    assert(!differences.length, `Replacement content differs: ${differences.join(', ')}`)
  } finally { expected.close(); actual.close() }
}

/** Interpret Cloudflare's REST envelope. 7500 wraps SQLite and platform errors. */
export async function readD1QueryResponse(response) {
  const raw = await response.text().catch(error => { throw new Error(`D1 HTTP ${response.status}: unreadable body: ${error.message}`, { cause: error }) })
  let body
  try { body = JSON.parse(raw) } catch {
    throw new Error(`D1 HTTP ${response.status}: ${raw}`)
  }
  if (response.ok && body?.success === true && Array.isArray(body.result) && body.result.length && body.result.every(result => result?.success === true)) {
    return { rows: body.result[0]?.results ?? [] }
  }
  if ((response.ok || response.status === 400) && Array.isArray(body?.errors) && body.errors.length &&
    body.errors.every(error => error?.code === 7500 && /\bSQLITE_CONSTRAINT(?:_[A-Z]+)*\b/u.test(error.message))) {
    return { rows: [], error: body.errors.map(error => error.message).join('; ') }
  }
  throw new Error(`D1 HTTP ${response.status}: ${raw}`)
}

/**
 * @param {{ table: string, names: string[], key: string[], row: Record<string, string | number | null>, events?: Array<{names: string[], row: Record<string, string | number | null>}>, parents?: Array<{table: string, key: unknown[], columns: string[], values: Array<string | number | null>}>, expressionKeys?: Record<string,string> }[]} entries
 * @param {(request: {sql: string, params: string[]} | {batch: Array<{sql: string, params: string[]}>}) => Promise<{ rows: object[], error?: string }>} execute
 * @param {(row: { table: string, key: Array<string | number | null>, status: string }) => void} report
 * @param {Set<string>} applied
 */
export async function applyFinalInserts(entries, execute, report, applied = new Set()) {
  for (const { table, names, key, row, events = [], parents = [], expressionKeys = {} } of entries) {
    const id = key.map(name => row[name])
    const identity = JSON.stringify([table, id])
    if (applied.has(identity)) {
      report({ table, key: id, status: 'already applied' })
      continue
    }
    const fields = names.map(qi).join(', ')
    const values = names.map(name => row[name])
    const bind = values => values.map(value => typeof value === 'string' ? '?' : sqlLiteral(value))
    const strings = values => values.filter(value => typeof value === 'string')
    const statement = (table, names, row) => {
      const values = names.map(name => row[name])
      return { sql: `INSERT INTO ${qi(table)} (${names.map(qi).join(', ')}) VALUES (${bind(values).join(', ')});`, params: strings(values) }
    }
    const insert = statement(table, names, row)
    // A booking, the removal of the event its live trigger appends when endpoints
    // exist, and the booking's own source events commit or are refused together.
    const request = table === 'bookings' ? { batch: [insert, {
      sql: `DELETE FROM activity_entries WHERE rowid = (SELECT max(rowid) FROM activity_entries)
        AND organization_id = ? AND EXISTS (SELECT 1 FROM webhook_endpoints WHERE organization_id = ?)
        AND event_name = 'reservation.created' AND json_extract(payload_json, '$.data.booking_id') = ?`,
      params: [String(row.organization_id), String(row.organization_id), String(row.id)],
    }, ...events.map(event => statement('activity_entries', event.names, event.row))] } : insert
    let status = 'applied', refusal
    try {
      const result = await execute(request)
      if (result.error) {
        const unique = /UNIQUE constraint failed: ([^:\n]+)/u.exec(result.error)?.[1]?.trim()
        const columns = unique?.split(', ').map(column => column.slice(table.length + 1))
        const reported = columns?.length && unique.split(', ').every((column, i) =>
          column === `${table}.${columns[i]}` && names.includes(columns[i])) ? columns : null
        const expression = expressionKeys[/^index '([^']+)'$/u.exec(unique ?? '')?.[1]]
        const match = reported ?? key
        const matchValues = match.map(name => row[name])
        const where = expression
          ? `(${expression}) IS (SELECT ${expression} FROM (SELECT ${bind(values).map((value, i) => `${value} AS ${qi(names[i])}`).join(', ')}))`
          : bind(matchValues).map((value, i) => `${qi(match[i])} IS ${value}`).join(' AND ')
        if (/\bFOREIGN KEY constraint failed\b/u.test(result.error)) {
          const flags = parents.map(({ table, columns, values }, i) =>
            `NOT EXISTS (SELECT 1 FROM ${qi(table)} WHERE ${bind(values).map((value, j) => `${qi(columns[j])} = ${value}`).join(' AND ')}) AS ${qi(String(i))}`)
          const diagnostic = flags.length ? await execute({ sql: `SELECT ${flags.join(', ')}`, params: strings(parents.flatMap(parent => parent.values)) }) : { rows: [] }
          if (diagnostic.error) throw new Error(diagnostic.error)
          refusal = { row, request, error: result.error, missing_parents: parents.flatMap(({ table, key }, i) =>
            diagnostic.rows[0]?.[i] ? [{ table, key }] : []) }
        } else {
          const existing = await execute({ sql: `SELECT ${fields} FROM ${qi(table)} WHERE ${where}`, params: strings(expression ? values : matchValues) })
          if (existing.error) throw new Error(existing.error)
          const live = existing.rows[0]
          if (live && JSON.stringify(names.map(name => live[name])) === JSON.stringify(values)) status = 'already applied'
          else refusal = { row, request, error: result.error, ...(live && unique ? { live_key: key.map(name => live[name]), live } : {}) }
        }
      }
    } catch (error) {
      throw new Error(`Final catch-up stopped at ${table} ${JSON.stringify(id)}: ${error.message}`, { cause: error })
    }
    report({ table, key: id, status: refusal ? 'refused' : status, ...refusal, ...(table === 'bookings' ? { product_id: row.product_id, starts_at: row.starts_at } : table === 'stay_nights' ? { product_id: row.product_id, date: row.date } : {}) })
    if (!refusal) applied.add(identity)
  }
}

export function requireConfirmedSnapshot(receiptPath, earlier) {
  const confirmation = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null
  assert(confirmation?.snapshot === earlier && existsSync(earlier),
    `--delta-from must be the latest confirmed snapshot for this target: ${confirmation?.snapshot ?? 'no confirmed bulk load'}`)
}

export function confirmSnapshot(receiptPath, pendingPath, snapshot) {
  if (pendingPath) {
    renameSync(`${pendingPath}.manifest.json`, `${snapshot}.manifest.json`)
    renameSync(pendingPath, snapshot)
  }
  const pendingReceipt = `${receiptPath}.${process.pid}.tmp`
  writeFileSync(pendingReceipt, JSON.stringify({ snapshot }), { flag: 'wx', mode: 0o600 })
  renameSync(pendingReceipt, receiptPath)
}

/** Remove children first, including rows a referential action would otherwise change implicitly. */
function preSwitchDeletes(earlier, target, order, foreignKeys) {
  const keys = new Map(order.map(table => [table, primaryKey(target, table)]))
  const deletes = new Map()
  target.exec('BEGIN')
  try {
    target.pragma('defer_foreign_keys = ON')
    for (const table of order) {
      const key = keys.get(table)
      const names = columns(target, table).filter(name => !key.includes(name))
      const current = new Map(transferRows(target, table).map(row => [rowKey(row, key), row]))
      const removed = new Map()
      deletes.set(table, removed)
      const probe = names.length && target.prepare(`UPDATE OR IGNORE ${qi(table)} SET ${names.map(name => `${qi(name)} = ?`).join(', ')} WHERE ${key.map(name => `${qi(name)} IS ?`).join(' AND ')}`)
      for (const row of transferRows(earlier, table)) {
        const id = rowKey(row, key)
        const next = current.get(id)
        if (!next) removed.set(id, row)
        else if (probe && names.some(name => sqlLiteral(row[name]) !== sqlLiteral(next[name]))) {
          // If an old attribute set cannot coexist with the final rows, release its
          // unique keys during the delete phase. This also handles unique-key swaps.
          target.exec('SAVEPOINT transfer_unique_probe')
          const { changes } = probe.run(...names.map(name => row[name]), ...key.map(name => row[name]))
          target.exec('ROLLBACK TO transfer_unique_probe; RELEASE transfer_unique_probe')
          if (!changes) removed.set(id, row)
        }
      }
    }
  } finally { target.exec('ROLLBACK') }
  const pending = [...deletes].flatMap(([table, rows]) => [...rows.values()].map(row => ({ table, row })))
  const edges = foreignKeys.map(({ child, parent, from, to }) => ({
    child, parent, to,
    find: earlier.prepare(`SELECT * FROM ${qi(child)} WHERE ${from.map(name => `${qi(name)} = ?`).join(' AND ')}`),
  }))
  for (const { table, row } of pending) {
    for (const { child, parent, to, find } of edges) {
      if (parent !== table) continue
      for (const dependent of find.all(...to.map(name => row[name]))) {
        const key = rowKey(dependent, keys.get(child))
        if (deletes.get(child).has(key)) continue
        deletes.get(child).set(key, dependent)
        pending.push({ table: child, row: dependent })
      }
    }
  }
  return deletes
}

/** What one import file may hold; a single file of every row ended `wrangler d1 execute` with "other side closed". */
const PAYLOAD_FILE_BYTES = 40_000_000
/**
 * Build a bulk replacement or a catch-up. Before the switch, sync source
 * changes. After the switch, preserve live rows on collision and report
 * conflicting inserts, updates and deletes for review.
 * @param {string} payloadPath
 */
export function writePayload(target, payloadPath, schemaSql, { preserveDestinationAuth = false, earlier = null, beforeSwitch = false } = {}) {
  assert(!preserveDestinationAuth || !earlier, 'Destination auth preservation cannot be combined with --delta-from')
  const oauthColumns = ['accessToken', 'refreshToken', 'idToken', 'accessTokenExpiresAt', 'refreshTokenExpiresAt', 'scope']
  const identityColumns = ['id', 'userId', 'providerId', 'accountId']
  const tables = tableNames(target).filter(table => !(preserveDestinationAuth && table === 'jwks'))
  const order = childFirstOrder(target, tables)
  const fks = foreignKeys(target, tables)
  const final = Boolean(earlier && !beforeSwitch)
  const triggers = businessTriggers(target)
  const selfKeys = table => fks.filter(fk => fk.child === table && fk.parent === table)
  const files = []
  let lines = []
  let bytes = 0
  let statements = 0
  let usesPayloadText = false
  const push = (line) => { lines.push(line); bytes += Buffer.byteLength(line) + 1 }
  const wrapPayloadText = (sql, needed) => needed ? [
    'CREATE TABLE __transfer_payload_text (column_name TEXT NOT NULL, part INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (column_name, part));',
    ...sql, 'DROP TABLE __transfer_payload_text;',
  ] : sql
  const finishFile = () => {
    const body = wrapPayloadText(lines, usesPayloadText)
    const path = earlier ? payloadPath : `${payloadPath.replace(/\.sql$/u, '')}.${String(files.length + 1).padStart(3, '0')}.sql`
    const sql = [...(earlier ? [] : ['PRAGMA foreign_keys = OFF;']), 'PRAGMA defer_foreign_keys = ON;',
      ...triggers.map(({ name }) => `DROP TRIGGER ${qi(name)};`), ...body, ...triggers.map(({ sql }) => `${sql};`),
      ...(earlier ? [] : ['PRAGMA foreign_keys = ON;'])]
    writeFileSync(path, sql.join('\n') + '\n', { mode: 0o600 })
    files.push(path)
    statements += sql.length
    lines = []
    bytes = 0
    usesPayloadText = false
  }
  // A D1 row may hold 2 MB, but each SQL statement is limited to 100 KB.
  // Assemble oversized text inside this import, preserving its exact bytes
  // and JSON constraints. Each file creates and removes its own import table.
  const payloadSink = { push, useText: () => { usesPayloadText = true } }
  const write = (table, values, render, expressions = {}, sink = payloadSink) => {
    const sql = Object.fromEntries(Object.entries(values).map(([label, value]) => [label, expressions[label] ?? sqlLiteral(value)]))
    if (Buffer.byteLength(render(sql)) > 100_000) {
      sink.useText()
      sink.push('DELETE FROM __transfer_payload_text WHERE part >= 0;')
      for (const [label, value] of Object.entries(values)) {
        if (expressions[label] || typeof value !== 'string') continue
        let text = '', size = 0, part = 0
        const flush = () => { sink.push(`INSERT INTO __transfer_payload_text VALUES (${sqlLiteral(label)}, ${part++}, ${sqlLiteral(text)});`); text = ''; size = 0 }
        for (const character of value) {
          const length = Buffer.byteLength(character)
          if (size + length > 40_000) flush()
          text += character; size += length
        }
        flush()
        sql[label] = `(SELECT group_concat(value, '') FROM (SELECT value FROM __transfer_payload_text WHERE column_name=${sqlLiteral(label)} AND part >= 0 ORDER BY part))`
      }
    }
    assert(Buffer.byteLength(render(sql)) <= 100_000, `D1 statement exceeds 100 KB: ${table}`)
    sink.push(render(sql))
  }
  const insertRow = (table, names, row, expressions, conflict = '') => write(table, Object.fromEntries(names.map(name => [name, row[name]])),
    sql => `INSERT INTO ${qi(table)} (${names.map(qi).join(', ')}) VALUES (${names.map(name => sql[name]).join(', ')})${conflict ? ` ${conflict}` : ''};`, expressions)

  const delta = {}
  const reviewedDeletes = new Map()
  const inserts = [], reviewRows = []
  const reviewPath = payloadPath + '.review.jsonl'
  const match = (sql, names, prefix) => names.map(name => `${qi(name)} IS ${sql[`${prefix}_${name}`]}`).join(' AND ')
  const fields = (row, names, prefix) => Object.fromEntries(names.map(name => [`${prefix}_${name}`, row[name]]))
  const update = (table, names, sql) => `UPDATE ${qi(table)} SET ${names.map(name => `${qi(name)} = ${sql[`new_${name}`]}`).join(', ')}`
  const review = (table, key, previous, row, modified) => {
    const rowKey = JSON.stringify(key.map(name => previous[name]))
    const queries = []
    let usesText = false
    const sink = { push: line => queries.push(line), useText: () => { usesText = true } }
    const checked = row ? modified : columns(target, table)
    const values = { ...fields(previous, key, 'key'), ...fields(previous, checked, 'old'), ...(row ? fields(row, modified, 'new') : {}) }
    const where = sql => match(sql, key, 'key')
    const children = sql => fks.filter(fk => fk.parent === table).map(({ child, from, to }) => {
      const references = from.map((name, i) => `parent.${qi(to[i])} = child.${qi(name)}`).join(' AND ')
      return `EXISTS (SELECT 1 FROM ${qi(child)} AS child CROSS JOIN ${qi(table)} AS parent WHERE ${references} AND ${key.map(name => `parent.${qi(name)} IS ${sql[`key_${name}`]}`).join(' AND ')}${child === table ? ` AND NOT (${key.map(name => `child.${qi(name)} IS parent.${qi(name)}`).join(' AND ')})` : ''})`
    }).join(' OR ') || '0'
    write(table, values, sql => `${row ? update(table, modified, sql) : `DELETE FROM ${qi(table)}`} WHERE ${where(sql)} AND ${match(sql, checked, 'old')}${row ? '' : ` AND NOT (${children(sql)})`};`, {}, sink)
    write(table, values, sql => {
      const exists = `EXISTS (SELECT 1 FROM ${qi(table)} WHERE ${where(sql)})`
      const confirmed = row ? `EXISTS (SELECT 1 FROM ${qi(table)} WHERE ${where(sql)} AND ${match(sql, modified, 'new')})` : `NOT ${exists}`
      return `SELECT CASE WHEN ${confirmed} THEN NULL ${row ? '' : `WHEN ${children(sql)} THEN 'referencing live child remains' `}WHEN ${exists} THEN 'replacement row changed' ELSE 'replacement row missing' END AS reason;`
    }, {}, sink)
    const command = [...triggers.map(({ name }) => `DROP TRIGGER ${qi(name)};`), ...wrapPayloadText(queries, usesText), ...triggers.map(({ sql }) => `${sql};`)].join('\n')
    reviewRows.push({ table, key: rowKey, kind: row ? 'changed' : 'deleted', sql: command })
  }
  if (earlier) {
    const deletes = beforeSwitch ? preSwitchDeletes(earlier, target, order, fks) : null
    for (const table of [...order].reverse()) {
      const names = columns(target, table)
      const key = primaryKey(target, table)
      assert(key.length > 0, `${table} has no primary key, so its new rows cannot be told apart`)
      const id = row => rowKey(row, key)
      const before = new Map(transferRows(earlier, table).map(row => [id(row), row]))
      const rows = transferRows(target, table)
      const current = new Set(rows.map(id))
      delta[table] = deletes?.get(table).size ?? 0
      if (final) reviewedDeletes.set(table, [...before.values()].filter(row => table !== 'rate_limits' && !isDayCount(table, row) && !current.has(id(row))))
      const ordered = beforeSwitch ? parentFirst(rows, selfKeys(table)).sort((a, b) =>
        Number(!before.has(id(a)) || deletes.get(table).has(id(a))) - Number(!before.has(id(b)) || deletes.get(table).has(id(b)))) : parentFirst(rows, selfKeys(table))
      for (const row of ordered) {
        const previous = deletes?.get(table).has(id(row)) ? undefined : before.get(id(row))
        if (final && (table === 'rate_limits' || isDayCount(table, row))) continue
        if (!previous) {
          if (final) {
            const parents = fks.filter(fk => fk.child === table && fk.from.every(name => row[name] !== null)).map(fk => {
              const values = fk.from.map(name => row[name])
              const key = primaryKey(target, fk.parent)
              const found = target.prepare(`SELECT ${key.map(qi).join(', ')} FROM ${qi(fk.parent)} WHERE ${fk.to.map(name => `${qi(name)} = ?`).join(' AND ')}`).get(...values)
              assert(found, `Final source row in ${table} has no parent in ${fk.parent}`)
              return { table: fk.parent, key: key.map(name => found[name]), columns: fk.to, values }
            })
            const expressionKeys = Object.fromEntries(target.prepare(`SELECT name, sql FROM sqlite_schema
              WHERE name IN (SELECT l.name FROM pragma_index_list(?) l
                WHERE l."unique" = 1 AND l.partial = 0 AND EXISTS (SELECT 1 FROM pragma_index_xinfo(l.name) WHERE cid = -2))`).all(table)
              .map(index => [index.name, index.sql?.match(/\bON\s+[^\s(]+\s*\(([\s\S]+)\)$/iu)?.[1]]).filter(([, expression]) => expression))
            inserts.push({ table, names, key, row: Object.fromEntries(names.map(name => [name, row[name]])), parents, expressionKeys })
          }
          else insertRow(table, names, row)
        } else {
          const modified = names.filter(name => sqlLiteral(previous[name]) !== sqlLiteral(row[name]))
          if (!modified.length) continue
          if (!beforeSwitch) {
            review(table, key, previous, row, modified)
            continue
          }
          write(table, { ...fields(row, modified, 'new'), ...fields(row, key, 'key') }, sql =>
            `${update(table, modified, sql)} WHERE ${match(sql, key, 'key')};`)
        }
        delta[table]++
      }
    }
    if (beforeSwitch) {
      // Prepend child-first deletes after the complete deletion closure is known.
      const writes = lines
      lines = []
      for (const table of order) {
        const key = primaryKey(target, table)
        for (const row of parentFirst([...deletes.get(table).values()], selfKeys(table)).reverse()) write(table, fields(row, key, 'key'), sql =>
          `DELETE FROM ${qi(table)} WHERE ${match(sql, key, 'key')};`)
      }
      lines = [...lines, ...writes]
    } else {
      for (const table of order) for (const row of parentFirst(reviewedDeletes.get(table), selfKeys(table)).reverse()) {
        review(table, primaryKey(target, table), row, null, [])
      }
    }
  } else {
    // Capture the destination's opaque OAuth bundle before replacement deletes its accounts or users.
    if (preserveDestinationAuth) {
      usesPayloadText = true
      push(`INSERT INTO __transfer_payload_text (column_name, part, value)
        SELECT json_array(${identityColumns.map(qi).join(', ')}), -1, json_array(${oauthColumns.map(qi).join(', ')})
        FROM account WHERE providerId <> 'credential';`)
    }
    for (const table of order) push(`DELETE FROM ${qi(table)};`)
    // Accounts return in the file that captured and deleted them, so a load that stops later has not lost their grants.
    const first = preserveDestinationAuth ? ['user', 'account'] : []
    for (const table of [...first, ...[...order].reverse().filter(name => !first.includes(name))]) {
      const names = columns(target, table)
      for (const row of parentFirst(transferRows(target, table), selfKeys(table))) {
        if (bytes >= PAYLOAD_FILE_BYTES && !first.includes(table)) finishFile()
        const preserveOauth = preserveDestinationAuth && table === 'account' && row.providerId !== 'credential'
        insertRow(table, names, row, preserveOauth ? Object.fromEntries(oauthColumns.map((name, index) => [name,
          `(SELECT json_extract(value, '$[${index}]') FROM __transfer_payload_text WHERE part = -1 AND column_name = json_array(${identityColumns.map(column => sqlLiteral(row[column])).join(', ')}))`])) : {})
      }
    }
  }
  if (final) {
    // An event naming a late booking travels in that booking's request, so a
    // refused booking leaves no event for a booking the replacement lacks.
    const bookings = new Map(inserts.filter(entry => entry.table === 'bookings').map(entry => [entry.row.id, entry]))
    const requests = inserts.filter(entry => {
      const booking = entry.table === 'activity_entries' && bookings.get(JSON.parse(entry.row.payload_json).data?.booking_id)
      if (booking) (booking.events ??= []).push({ names: entry.names, row: entry.row })
      return !booking
    })
    writeFileSync(payloadPath, JSON.stringify(requests), { mode: 0o600 })
    writeFileSync(reviewPath, reviewRows.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 })
    return { tables: tables.length, statements: requests.length, files: [payloadPath], delta, review_path: reviewPath }
  }
  finishFile()
  const replay = new Database(':memory:')
  try {
    replay.exec(schemaSql)
    if (earlier) copyRows(earlier, replay)
    replay.pragma('foreign_keys = ON')
    // Each file is one transaction with foreign keys enforced at its end, as D1 runs it.
    const apply = () => { for (const file of files) replay.exec(`BEGIN;\n${readFileSync(file, 'utf8')}\nCOMMIT;`) }
    apply()
    // Replay a replacement twice for idempotence. An empty destination has no OAuth credentials to retain.
    if (!earlier) apply()
    for (const table of tables) {
      const names = columns(target, table)
      const expected = target.prepare(`SELECT * FROM ${qi(table)}`).all()
      if (preserveDestinationAuth && table === 'account') for (const row of expected) {
        if (row.providerId !== 'credential') for (const name of oauthColumns) row[name] = null
      }
      assert(digest(expected, names) === digest(replay.prepare(`SELECT * FROM ${qi(table)}`).all(), names), `Payload replay differs: ${table}`)
    }
    assert(sameSchema(replay, target), 'Payload replay leaves another schema')
    assert(replay.pragma('foreign_key_check').length === 0, 'Payload replay has foreign key violations')
  } finally {
    replay.close()
  }
  return { tables: tables.length, statements, files, ...(earlier ? { delta } : {}) }
}

/** Every schema object, as SQLite reports it; what a destination must carry for the payload to apply. */
export const SCHEMA_OBJECTS_QUERY = "SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND tbl_name NOT IN ('d1_migrations', '__drizzle_migrations') ORDER BY type, name"

/**
 * @typedef {{ table: string, source_rows: number, target_rows: number }} TableTransfer
 * @typedef {{ baseline_sha256: string, source_migrations: string[], target_migrations: string[], tables: TableTransfer[], transforms: Array<{ name: string, changes: number, dropped?: Array<{ member_id: string, calendars: number }> }>,
 *   weekend_price_homes: string[], pending_reservation_webhooks: number, invariants: Array<{ name: string, violations: number, sql_sha256?: string, fetched?: number }>, payload?: { tables: number, statements: number, files: string[], delta?: Record<string, number>, review_path?: string },
 *   schema?: Array<{ type: string, name: string, sql: string }> }} TransferManifest
 */

/**
 * Copy an export of the current migration chain into a new target. The
 * source's D1 ledger names the exact applied files and their order, so an
 * interleaved branch history keeps its pending data-only migrations.
 * @param {string} sourcePath
 * @param {string} targetPath
 * @param {{ payloadPath?: string | null, preserveDestinationAuth?: boolean, omitWebhooks?: boolean, deltaFrom?: string | null, beforeSwitch?: boolean, checkMedia?: boolean }} [options]
 * @returns {Promise<TransferManifest>}
 */
export async function transferDatabaseExport(sourcePath, targetPath, { payloadPath = null, preserveDestinationAuth = false, omitWebhooks = false, deltaFrom = null, beforeSwitch = false, checkMedia = !deltaFrom } = {}) {
  assert(!existsSync(targetPath), `Target already exists: ${targetPath}`)
  assert(!deltaFrom || payloadPath, 'A delta is a payload; pass --payload with --delta-from')
  assert(!preserveDestinationAuth || !deltaFrom, 'Destination auth preservation cannot be combined with --delta-from')
  const files = migrationFiles(MIGRATIONS_DIRECTORY)
  assert(files[0] === '0000_baseline.sql', 'Migration chain must start with migrations/0000_baseline.sql')
  const baseSql = readFileSync(resolve(MIGRATIONS_DIRECTORY, files[0]), 'utf8')
  const schemaSql = migrationChainSql()
  const source = openDatabase(resolve(sourcePath))
  let stage
  let earlier = null
  // The target holds customer and credential rows during preflight. Create it
  // privately before SQLite opens it, including when --out keeps the file.
  writeFileSync(targetPath, '', { flag: 'wx', mode: 0o600 })
  const target = new Database(targetPath)
  /** @type {TransferManifest} */
  const manifest = {
    baseline_sha256: hash(baseSql), source_migrations: [], target_migrations: files, tables: [], transforms: [], weekend_price_homes: [], pending_reservation_webhooks: 0, invariants: [],
  }
  try {
    const hasLedger = source.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'd1_migrations'").get().n === 1
    const ledger = hasLedger ? source.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(row => row.name) : []
    manifest.source_migrations = ledger
    assert(ledger.length > 0, 'Source migration ledger is missing')
    const applied = new Set(ledger)
    assert(applied.size === ledger.length, 'Source migration ledger contains duplicate filenames')
    assert(ledger[0] === '0000_baseline.sql', 'Source migration ledger must start with 0000_baseline.sql')
    const chains = sourceMigrationChains(files)
    const sourceChain = chains.find(migrations => {
      if (ledger.length > migrations.length || !ledger.every((name, index) => name === basename(migrations[index]))) return false
      const candidate = new Database(':memory:')
      try {
        candidate.exec(migrations.slice(0, ledger.length).map(file => readFileSync(file, 'utf8')).join('\n'))
        if (!sameSchema(source, candidate)) return false
        stage = candidate
        return true
      } finally {
        if (stage !== candidate) candidate.close()
      }
    })
    if (!sourceChain || !stage) {
      const current = new Database(':memory:')
      try {
        current.exec(schemaSql)
        const known = new Set(tableNames(current))
        const unknown = tableNames(source).filter(table => !known.has(table))
        throw new Error(`Source schema differs from its recorded migration stage${unknown.length ? `; the current schema has no table for: ${unknown.join(', ')}` : ''}; no rows were copied`)
      } finally { current.close() }
    }
    copyRows(source, stage)
    let pending = sourceChain.slice(ledger.length)
    if (sourceChain !== chains[0]) {
      // v31 ends in another baseline. Its rows go into the current baseline as
      // production's hotfixes left it, and the migrations those hotfixes did
      // not already apply (they keep the same name) run on the rows there.
      for (const migration of pending) stage.exec(readFileSync(migration, 'utf8'))
      const hotfixes = productionHotfixes()
      const applied = new Map(hotfixes.map(file => [basename(file).slice(5), file]))
      const v31 = stage
      try {
        stage = new Database(':memory:')
        stage.exec([baseSql, ...hotfixes.map(file => readFileSync(file, 'utf8'))].join('\n'))
        manifest.transforms.push({ name: 'representation_addresses', changes: copyRows(v31, stage) })
        // v31 production keeps a member's chosen busy calendars on member_scheduling; the target keeps one row per calendar,
        // as migrations-history/v31/0013_living_power_man.sql moved them on staging. Their busy times are read again from Google.
        if (columns(v31, 'member_scheduling').includes('calendar_ids_json')) {
          const selected = v31.prepare(`SELECT ms.member_id, ms.organization_id, c.value AS calendar_id, ms.calendar_account_id AS account_id FROM member_scheduling ms
            JOIN member m ON m.id = ms.member_id AND m.organizationId = ms.organization_id
            JOIN account a ON a.id = ms.calendar_account_id AND a.userId = m.userId AND a.providerId = 'google'
            JOIN json_each(ms.calendar_ids_json) c
            WHERE c.key = (SELECT min(d.key) FROM json_each(ms.calendar_ids_json) d WHERE d.value = c.value)
            ORDER BY ms.member_id, c.key`).all()
          const insert = stage.prepare('INSERT INTO member_busy_calendars (member_id, organization_id, calendar_id, account_id) VALUES (?, ?, ?, ?)')
          for (const row of selected) insert.run(row.member_id, row.organization_id, row.calendar_id, row.account_id)
          // A selection whose Google account is gone or is no longer the member's has nothing to read busy times from: the cutover lists it.
          const dropped = v31.prepare(`SELECT ms.member_id, (SELECT count(DISTINCT c.value) FROM json_each(ms.calendar_ids_json) c) AS calendars FROM member_scheduling ms
            WHERE json_array_length(ms.calendar_ids_json) > 0 AND NOT EXISTS (SELECT 1 FROM member m JOIN account a ON a.id = ms.calendar_account_id AND a.userId = m.userId AND a.providerId = 'google'
              WHERE m.id = ms.member_id AND m.organizationId = ms.organization_id)
            ORDER BY ms.member_id`).all()
          manifest.transforms.push({ name: 'member_busy_calendars', changes: selected.length, dropped })
        }
      } finally { v31.close() }
      pending = chains[0].slice(1).filter((file) => {
        const hotfix = applied.get(basename(file).slice(5))
        if (!hotfix) return true
        assert(hash(dataStatements(hotfix)) === hash(dataStatements(file)), `${basename(hotfix)} was applied to the source, but ${basename(file)} changes its rows differently; no rows were copied`)
        return false
      })
    }
    const weekendHomes = stage.prepare('SELECT DISTINCT v.product_id FROM prices p JOIN product_variants v ON v.id = p.product_variant_id WHERE p.weekend = 1 ORDER BY 1').pluck().all()
    manifest.weekend_price_homes = weekendHomes
    stage.pragma('foreign_keys = ON')
    for (const migration of pending) stage.exec(readFileSync(migration, 'utf8'))
    // The hotfixed bookings recorded when a moved stay took its nights; 0006 knows only when the booking was made.
    if (columns(stage, 'bookings').includes('nights_held_at')) stage.exec(`UPDATE stay_nights SET held_order = CAST(ROUND(unixepoch(b.nights_held_at, 'subsec') * 1000) AS INTEGER)
      FROM bookings b WHERE b.organization_id = stay_nights.organization_id AND b.id = stay_nights.booking_id AND b.nights_held_at IS NOT NULL`)
    const unsupported = stage.prepare('SELECT organization_id, id, kind FROM products ORDER BY organization_id, id').all().filter(row => !PRODUCT_KINDS.includes(row.kind))
    assert(unsupported.length === 0, `Unsupported offerings: ${unsupported.map(row => `${row.organization_id}/${row.id} (${row.kind})`).join(', ')}; no rows were copied`)
    target.exec(schemaSql)
    copyRows(stage, target)
    // A staging booking must never call a business's own URL.
    if (omitWebhooks) target.exec(`DELETE FROM webhook_endpoints; DELETE FROM activity_entries WHERE ${PENDING_RESERVATION_WEBHOOK}`)
    if (deltaFrom) {
      earlier = comparisonDatabase(deltaFrom)
      const keepEarlierValues = (select, update, shouldKeep = () => true) => {
        const keep = target.prepare(update)
        for (const row of earlier.prepare(select).iterate()) {
          if (shouldKeep(row)) keep.run(row)
        }
      }
      // 0024 draws a random address on every run. A home the earlier transfer
      // gave one keeps it: it may already be in someone's calendar.
      if (!columns(source, 'product_stay_configs').includes('calendar_export_token')) {
        keepEarlierValues(
          'SELECT organization_id, product_id, calendar_export_token FROM product_stay_configs',
          'UPDATE product_stay_configs SET calendar_export_token = @calendar_export_token WHERE organization_id = @organization_id AND product_id = @product_id',
        )
      }
      // 0018 timestamps a closure on every run. Reuse the earlier timestamps
      // when the source still has the open version that this migration closed.
      if (pending.some(file => basename(file) === '0018_expire_stay_delivery_tasks.sql')) {
        const open = source.prepare(`SELECT 1 FROM tasks
          WHERE id = ? AND organization_id = ? AND kind = 'message_delivery' AND status = 'open' AND version = ? - 1`)
        keepEarlierValues(
          `SELECT id, organization_id, version, closed_at, updated_at FROM tasks WHERE kind = 'message_delivery' AND status = 'cancelled'`,
          `UPDATE tasks SET closed_at = @closed_at, updated_at = @updated_at
          WHERE id = @id AND organization_id = @organization_id AND kind = 'message_delivery' AND status = 'cancelled' AND version = @version`,
          row => open.get(row.id, row.organization_id, row.version) !== undefined,
        )
      }
    }
    const activity = columns(source, 'activity_entries')
    const webhooks = activity.includes('webhook_enqueued_at')
    const carried = source.prepare(`SELECT * FROM activity_entries${omitWebhooks && webhooks ? ` WHERE NOT (${PENDING_RESERVATION_WEBHOOK})` : ''}`).all()
    assert(digest(carried, activity) === digest(transferRows(target, 'activity_entries'), activity), 'activity_entries differ from the source: the transfer recorded or changed an event')
    const sourcePending = webhooks && !omitWebhooks ? source.prepare(PENDING_RESERVATION_WEBHOOKS_QUERY).get().n : 0
    manifest.pending_reservation_webhooks = target.prepare(PENDING_RESERVATION_WEBHOOKS_QUERY).get().n
    assert(manifest.pending_reservation_webhooks === sourcePending, `The target would send ${manifest.pending_reservation_webhooks} reservation events; it should have ${sourcePending} to send`)
    const sourceTables = tableNames(source)
    const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${qi(table)}`).get().n
    manifest.tables = tableNames(target).map(table => ({ table, source_rows: sourceTables.includes(table) ? count(source, table) : 0, target_rows: count(target, table) }))
    const unconverted = weekendHomes.filter(id => target.prepare('SELECT weekend_adjustment_percent FROM product_booking_configs WHERE product_id = ?').pluck().get(id) == null)
    assert(unconverted.length === 0, `Homes with a weekend price and no weekend adjustment: ${unconverted.join(', ')}`)
    const violations = target.pragma('foreign_key_check')
    assert(violations.length === 0, `Foreign key violations after transfer (${violations.length}): ${JSON.stringify(violations.slice(0, 8))}`)
    assert(target.pragma('integrity_check', { simple: true }) === 'ok', 'Integrity check failed')
    const expected = new Database(':memory:')
    expected.exec(schemaSql)
    manifest.schema = target.prepare(SCHEMA_OBJECTS_QUERY).all()
    assert(sameSchema(target, expected), 'Target schema differs from the migration chain')
    expected.close()
    manifest.invariants = await auditTargetInvariants(target, checkMedia && !earlier)
    const broken = manifest.invariants.filter(result => result.violations > 0)
    assert(broken.length === 0, `Invariant violations: ${JSON.stringify(broken)}`)
    if (payloadPath) manifest.payload = writePayload(target, payloadPath, schemaSql, { preserveDestinationAuth, earlier, beforeSwitch })
    writeFileSync(`${targetPath}.manifest.json`, JSON.stringify(manifest, null, 2), { mode: 0o600 })
    return manifest
  } finally {
    source.close()
    stage?.close()
    earlier?.close()
    target.close()
  }
}

/** The row-count comparison a cutover reads before it repoints anything. */
export function printTransferReport(manifest) {
  const width = Math.max(...manifest.tables.map(entry => entry.table.length))
  console.log(`${'table'.padEnd(width)}  source  target`)
  for (const entry of manifest.tables) {
    console.log(`${entry.table.padEnd(width)}  ${String(entry.source_rows).padStart(6)}  ${String(entry.target_rows).padStart(6)}${entry.source_rows === entry.target_rows ? '' : '  (changed by a forward migration or transform)'}`)
  }
  console.log(`Transforms: ${manifest.transforms.filter(transform => transform.changes > 0).map(transform => `${transform.name}=${transform.changes}`).join(', ') || 'no changes'}`)
  for (const { member_id, calendars } of manifest.transforms.find(transform => transform.name === 'member_busy_calendars')?.dropped ?? []) {
    console.log(`Not carried, chosen busy calendars whose Google account is not the member's: member ${member_id}, ${calendars} calendar(s)`)
  }
  if (manifest.weekend_price_homes.length) console.log(`Weekend prices: ${manifest.weekend_price_homes.length} home(s) now hold a weekend adjustment.`)
  const media = manifest.invariants.find(result => result.name === 'media_objects_are_served')
  if (media) console.log(`Media files fetched to check they are served: ${media.fetched}.`)
  console.log(`Reservation events still to send: ${manifest.pending_reservation_webhooks}.`)
  if (manifest.payload?.delta) console.log(`Catch-up writes: ${Object.entries(manifest.payload.delta).filter(([, rows]) => rows > 0).map(([table, rows]) => `${table}=${rows}`).join(', ') || 'none'}`)
  if (manifest.payload?.review_path) console.log(`Review file: ${manifest.payload.review_path}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = name => { const index = args.indexOf(name); return index >= 0 ? args.splice(index, 1).length > 0 : false }
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args.splice(index, 2)[1] : null }
  const preserveDestinationAuth = flag('--preserve-destination-auth')
  const payloadPath = option('--payload')
  const deltaFrom = option('--delta-from')
  assert(!deltaFrom || payloadPath, '--delta-from requires --payload')
  const [sourcePath, targetPath] = args
  if (!sourcePath || !targetPath || args.length !== 2) throw new Error('Usage: transfer-database-export.mjs <source.sql|source.sqlite> <target.sqlite> [--payload <payload.sql>] [--preserve-destination-auth] [--delta-from <earlier-target.sqlite>]')
  printTransferReport(await transferDatabaseExport(sourcePath, targetPath, { payloadPath, preserveDestinationAuth, deltaFrom }))
  console.log('Transfer passed.')
}
