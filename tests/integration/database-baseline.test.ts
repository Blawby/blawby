import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'
import { Miniflare } from 'miniflare'
import { unstable_splitSqlQuery as splitSql } from 'wrangler'

test('the migration chain applies from zero and builds every table the schema declares', () => {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ idx: number; tag: string }> }
    for (const entry of journal.entries) database.exec(readFileSync(`migrations/${entry.tag}.sql`, 'utf8'))
    const last = journal.entries.at(-1)!
    const snapshot = JSON.parse(readFileSync(`migrations/meta/${String(last.idx).padStart(4, '0')}_snapshot.json`, 'utf8')) as { tables: Record<string, { name: string }> }
    const declared = Object.values(snapshot.tables).map(table => table.name).sort()
    const built = (database.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
      .map(row => row.name)
    assert.deepEqual(built, declared)
  } finally {
    database.close()
  }
})

test('email delivery migration preserves existing pickup orders and their lines under foreign keys', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> }
    const index = journal.entries.findIndex(entry => entry.tag.endsWith('_gift_vouchers'))
    assert(index > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, index).forEach(apply)
    db.exec(`
      INSERT INTO organization(id,name,slug,default_currency,timezone) VALUES('shop','Example Shop','example-shop','USD','UTC');
      INSERT INTO business_locations(id,organization_id,slug,title,timezone) VALUES('shop-place','shop','shop','Shop','UTC');
      INSERT INTO orders(id,organization_id,number,location_id,delivery_method,currency,subtotal_amount,created_at,updated_at)
        VALUES('pickup','shop',1001,'shop-place','pickup','USD',1400,'2099-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z');
      INSERT INTO order_lines(id,organization_id,order_id,product_id,product_variant_id,title,quantity,unit_amount,made_to_order_quantity,stock_taken,sort_order)
        VALUES('pickup-line','shop','pickup','item','item-variant','Mug',2,700,1,2,3);
    `)
    const purchases = () => db.prepare('SELECT o.*, l.* FROM orders o JOIN order_lines l ON l.organization_id=o.organization_id AND l.order_id=o.id').all()
    const before = purchases()
    assert.equal(before.length, 1)
    apply(journal.entries[index]!)
    assert.deepEqual(purchases(), before)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { db.close() }
})

test('the automatic message constraint migrations preserve templates and their sent messages', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }
    const first = journal.entries.findIndex(entry => entry.tag.endsWith('_automatic_message_days'))
    assert(first > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, first).forEach(apply)
    db.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Cabins', 'cabins', 'USD', 'UTC');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('office', 'org', 'office', 'Cabins', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('home', 'org', 'stay', 'Cabin', 'cabin', 'fixture', 'fixture');
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('night', 'org', 'home', 'Night', 'fixture', 'fixture');
      INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency)
        VALUES ('stay', 'org', 'home', 'night', 'office', '2099-01-06', '2099-01-08', 'UTC', 1, '{}', 1000, 'USD');
      INSERT INTO conversations (id, organization_id, kind, booking_id, last_message_at, payload_json)
        VALUES ('thread', 'org', 'booking', 'stay', '2099-01-05T10:00:00.000Z', '{"guest":{"name":"Guest","email":"guest@example.test","phone":null}}');
      INSERT INTO messages (id, organization_id, conversation_id, sequence, author_kind, channel, event_name, body, dedupe_key, occurred_at)
        VALUES ('message', 'org', 'thread', 1, 'blawby', 'email', 'thread.scheduled_message', 'Welcome', 'welcome', '2099-01-05T10:00:00.000Z');
      INSERT INTO message_templates (id, organization_id, title, body, schedule_json, schedule_enabled_at, version, created_at, updated_at)
        VALUES ('template', 'org', 'Welcome', 'Welcome', '{"trigger":"check_in","offset_days":-1,"local_time":"10:00","product_ids":["home"]}',
          '2099-01-01T00:00:00.000Z', 1, '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
      INSERT INTO scheduled_guest_messages (id, organization_id, booking_id, product_id, template_id, template_title, template_version, body, timezone,
        status, due_at, message_id, sent_at, created_at, updated_at)
        VALUES ('outbox', 'org', 'stay', 'home', 'template', 'Welcome', 1, 'Welcome', 'UTC', 'sent', '2099-01-05T10:00:00.000Z',
          'message', '2099-01-05T10:00:00.000Z', '2099-01-01T00:00:00.000Z', '2099-01-05T10:00:00.000Z');
    `)
    const templates = () => db.prepare('SELECT * FROM message_templates').all()
    const messages = () => db.prepare('SELECT * FROM scheduled_guest_messages').all()
    const indexes = () => db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name IN ('message_templates', 'scheduled_guest_messages') ORDER BY name").all()
    const before = [templates(), messages()]
    apply(journal.entries[first]!)
    assert.deepEqual([templates(), messages()], before)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const indexesBefore = indexes()
    for (const entry of journal.entries.slice(first + 1, first + 3)) {
      apply(entry)
      assert.deepEqual([templates(), messages()], before, entry.tag)
      assert.deepEqual(indexes(), indexesBefore, entry.tag)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    }
  } finally { db.close() }
})

test('appointment migration preserves existing responsibility and captures new assignments with the previous Worker insert', () => {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> }
    const migration = journal.entries.findIndex(entry => entry.tag.endsWith('_booked_member'))
    assert(migration > 0)
    const apply = ({ tag }: { tag: string }) => database.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, migration).forEach(apply)
    database.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Workplace', 'workplace', 'USD', 'UTC');
      INSERT INTO user (id, name, email) VALUES ('original', 'Original', 'original@example.test'), ('replacement', 'Replacement', 'replacement@example.test');
      INSERT INTO member (id, organizationId, userId, role) VALUES ('booked-member', 'org', 'original', 'member'), ('future-member', 'org', 'replacement', 'member');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES
        ('consultation', 'org', 'service', 'Legal consultation', 'consultation', 'original', 'original'),
        ('class', 'org', 'experience', 'Class', 'class', 'original', 'original'),
        ('table', 'org', 'table', 'Table', 'table', 'original', 'original');
      INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, scheduling_mode, assigned_member_id, created_by, updated_by)
        SELECT id, organization_id, 'slot', 30, CASE WHEN kind = 'service' THEN 'provider' ELSE 'business' END, 'booked-member', 'original', 'original' FROM products;
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by)
        SELECT id || '-variant', organization_id, id, name, 'original', 'original' FROM products;
      INSERT INTO product_sessions (id, organization_id, product_id, timezone, starts_at, ends_at, created_by, updated_by)
        SELECT id || '-slot', organization_id, id, 'UTC', '2099-01-01T09:00:00.000Z', '2099-01-01T09:30:00.000Z', 'original', 'original' FROM products;
    `)
    const claim = database.prepare(`INSERT INTO bookings
      (id, organization_id, product_id, product_variant_id, product_session_id, starts_at, ends_at, timezone, party_size, policy_json)
      SELECT product_id || ?, organization_id, product_id, product_id || '-variant', id, starts_at, ends_at, timezone, 1, '{}'
      FROM product_sessions`)
    claim.run('-before')
    journal.entries.slice(migration).forEach(apply)
    database.exec("UPDATE product_booking_configs SET assigned_member_id = 'future-member'")
    claim.run('-after')
    assert.deepEqual(database.prepare('SELECT id, assigned_member_id FROM bookings ORDER BY id').all(), [
      { id: 'class-after', assigned_member_id: 'future-member' },
      { id: 'class-before', assigned_member_id: 'booked-member' },
      { id: 'consultation-after', assigned_member_id: 'future-member' },
      { id: 'consultation-before', assigned_member_id: 'booked-member' },
      { id: 'table-after', assigned_member_id: null },
      { id: 'table-before', assigned_member_id: null },
    ])
  } finally {
    database.close()
  }
})

test('weekend prices migrate to signed two-decimal adjustments against the current scoped base', () => {
  const database = new Database(':memory:')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> }
    const migration = journal.entries.findIndex(entry => entry.tag.endsWith('_stay_weekend_adjustment'))
    assert(migration > 0)
    const apply = ({ tag }: { tag: string }) => database.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, migration).forEach(apply)
    database.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Homes', 'homes', 'USD', 'UTC');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('location', 'org', 'location', 'Homes', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('home', 'org', 'stay', 'Home', 'home', 'fixture', 'fixture');
      INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES ('org', 'home', 'location', 'fixture', 'fixture');
      INSERT INTO product_stay_configs (product_id, organization_id, location_id, created_by, updated_by) VALUES ('home', 'org', 'location', 'fixture', 'fixture');
      INSERT INTO product_booking_configs (product_id, organization_id, unit, default_capacity, min_nights, scheduling_mode, created_by, updated_by)
        VALUES ('home', 'org', 'nights', 2, 1, 'business', 'fixture', 'fixture');
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('night', 'org', 'home', 'Night', 'fixture', 'fixture');
      INSERT INTO prices (id, organization_id, product_variant_id, location_id, weekend, currency, unit_amount, created_by, updated_by) VALUES
        ('neutral', 'org', 'night', NULL, 0, 'USD', 12000, 'fixture', 'fixture'),
        ('base', 'org', 'night', 'location', 0, 'USD', 10000, 'fixture', 'fixture'),
        ('weekend', 'org', 'night', NULL, 1, 'USD', 9950, 'fixture', 'fixture');
    `)
    journal.entries.slice(migration).forEach(apply)
    assert.deepEqual(database.prepare('SELECT weekend_adjustment_percent FROM product_booking_configs').all(), [{ weekend_adjustment_percent: -0.5 }])
    assert.deepEqual(database.prepare('SELECT id, unit_amount FROM prices ORDER BY id').all(), [{ id: 'base', unit_amount: 10000 }, { id: 'neutral', unit_amount: 12000 }])
  } finally {
    database.close()
  }
})

/** An Instagram conversation as adoptMetaThread records it: no home, no booking. */
const META_THREAD = `
  INSERT INTO conversations (id, kind, organization_id, payload_json, last_message_at, created_at) VALUES ('social', 'booking', 'org',
    '{"participant":{"kind":"channel","title":"A follower"},"guest":{"name":null,"email":null,"phone":null},"ip_hash":null,"cancellation":{"token_hash":null,"expires_at":null,"used_at":null}}',
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  INSERT INTO channel_threads (provider, external_thread_id, organization_id, conversation_id, provider_updated_at)
    VALUES ('instagram', 'page:person', 'org', 'social', '2026-01-01T00:00:00.000Z');`

test('transfers preserve translated pages, recorded night claim order, and chosen busy calendars', async () => {
  const { transferDatabaseExport } = await import('../../scripts/transfer-database-export.mjs')
  const archive = 'migrations-history/v31'
  const archived = readdirSync(archive).filter(name => name.endsWith('.sql')).sort()
  const hotfixes = readdirSync(`${archive}/production-hotfixes`).filter(name => name.endsWith('.sql')).sort()
  const v32BeforeNightOrder = readdirSync('migrations').filter(name => /^000[0-5]_.*\.sql$/.test(name)).sort()
  const v31Hotfixes = hotfixes.map(name => `${archive}/production-hotfixes/${name}`)
  const histories = [
    ['v31 production', [...archived.filter(name => name < '0012_').map(name => `${archive}/${name}`), ...v31Hotfixes]],
    ['v31 staging', [...archived.map(name => `${archive}/${name}`), ...v31Hotfixes]],
    ['v32 before night order', v32BeforeNightOrder.map(name => `migrations/${name}`)],
  ] as const
  const directory = mkdtempSync(join(tmpdir(), 'blawby-night-order-transfer-'))
  try {
    for (const [environment, history] of histories) {
      const sourcePath = join(directory, `${environment}-source.sqlite`)
      const targetPath = join(directory, `${environment}-target.sqlite`)
      const source = new Database(sourcePath)
      const recordedMove = environment.startsWith('v31')
      let selectionOnScheduling = false
      try {
        for (const file of history) source.exec(readFileSync(file, 'utf8'))
        source.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
        for (const file of history) source.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(basename(file))
        source.exec(`
          INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Cabins', 'cabins', 'USD', 'UTC');
          INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('location', 'org', 'location', 'Cabins', 'UTC');
          INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('cabin', 'org', 'stay', 'Cabin', 'cabin', 'fixture', 'fixture');
          INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES ('org', 'cabin', 'location', 'fixture', 'fixture');
          INSERT INTO product_stay_configs (product_id, organization_id, location_id, created_by, updated_by) VALUES ('cabin', 'org', 'location', 'fixture', 'fixture');
          INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('night', 'org', 'cabin', 'Night', 'fixture', 'fixture');
          INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency, created_at) VALUES
            ('moved', 'org', 'cabin', 'night', 'location', '2099-01-05', '2099-01-06', 'UTC', 1, '{}', 1000, 'USD', '2026-01-01T00:00:00.000Z'),
            ('holder', 'org', 'cabin', 'night', 'location', '2099-01-05', '2099-01-06', 'UTC', 1, '{}', 1000, 'USD', '2026-01-02T00:00:00.000Z');
          INSERT INTO stay_nights (organization_id, product_id, date, booking_id) VALUES ('org', 'cabin', '2099-01-05', 'moved'), ('org', 'cabin', '2099-01-05', 'holder');
          INSERT INTO usage_events (id, organization_id, provider_occurred_at, resource, source, provider, quantity, unit, idempotency_key)
            VALUES ('receipt', 'org', '2026-12-01T00:00:00.000Z', 'stripe_cost', 'payments', 'stripe', 124, 'USD', 'posted-debit');
        `)
        // v31 production and staging retired the Stripe delivery tracking in a hotfix; the v32 chain before 0025 still has it.
        if (source.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'payment_fee_reports'").get()) {
          source.exec(`
            UPDATE usage_events SET delivery_at = '2026-12-01T01:00:00.000Z' WHERE id = 'receipt';
            INSERT INTO payment_fee_reports (id, livemode, interval_start, interval_end, status, created_at, updated_at)
              VALUES ('fees:1:1', 1, 0, 1, 'processed', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
          `)
        }
        if (recordedMove) source.exec(`
          UPDATE bookings SET nights_held_at = '2026-01-03T00:00:00.000Z' WHERE id = 'moved';
          INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES
            ('org-en', 'org', 'en', 1, 'published'), ('org-fr', 'org', 'fr', 0, 'published');
          INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, slug, path)
            VALUES ('page', 'org', 'page', 'root', 'en', 'Cabins', 'cabins', '/cabins');
          INSERT INTO content_documents (id, organization_id, kind, row_role, root_id, root_role, locale, title, slug, path)
            VALUES ('page-fr', 'org', 'page', 'representation', 'page', 'root', 'fr', 'Chalets', 'chalets', '/fr/chalets');
        `)
        selectionOnScheduling = Boolean(source.prepare("SELECT 1 FROM pragma_table_info('member_scheduling') WHERE name = 'calendar_ids_json'").get())
        source.exec(`
          INSERT INTO user (id, name, email) VALUES ('host', 'Host', 'host@example.test'), ('mate', 'Mate', 'mate@example.test');
          INSERT INTO member (id, organizationId, userId, role) VALUES ('member', 'org', 'host', 'owner'), ('teammate', 'org', 'mate', 'member');
          INSERT INTO account (id, accountId, providerId, userId) VALUES ('google', 'subject', 'google', 'host');
        `)
        // v31 production keeps the selection on member_scheduling; v31 staging and v32 keep one row per calendar.
        // The teammate's selection names an account that is not theirs: it has nothing to read and is listed, not carried.
        if (selectionOnScheduling) {
          source.exec(`INSERT INTO member_scheduling (member_id, organization_id, calendar_account_id, calendar_ids_json, updated_at, updated_by)
            VALUES ('member', 'org', 'google', '["work","family","work"]', '2026-01-01T00:00:00.000Z', 'fixture'),
              ('teammate', 'org', 'google', '["shared","team"]', '2026-01-01T00:00:00.000Z', 'fixture')`)
        } else {
          source.exec("INSERT INTO member_busy_calendars (member_id, organization_id, calendar_id, account_id) VALUES ('member', 'org', 'work', 'google'), ('member', 'org', 'family', 'google')")
        }
        // v31 holds Channex threads only.
        if (!recordedMove) source.exec(META_THREAD)
      } finally { source.close() }
      const manifest = await transferDatabaseExport(sourcePath, targetPath)
      assert.deepEqual(manifest.transforms.find((transform: { name: string }) => transform.name === 'member_busy_calendars')?.dropped,
        selectionOnScheduling ? [{ member_id: 'teammate', calendars: 2 }] : undefined, environment)
      const target = new Database(targetPath, { readonly: true, fileMustExist: true })
      try {
        if (recordedMove) assert.deepEqual(target.prepare('SELECT id, root_id, locale, title, slug, path FROM content_documents ORDER BY id').all(), [
          { id: 'page', root_id: null, locale: 'en', title: 'Cabins', slug: 'cabins', path: '/cabins' },
          { id: 'page-fr', root_id: 'page', locale: 'fr', title: 'Chalets', slug: null, path: null },
        ], environment)
        assert.deepEqual(target.prepare('SELECT booking_id AS id, held_order FROM occupied_stay_nights ORDER BY held_order').all(), recordedMove ? [
          { id: 'holder', held_order: Date.parse('2026-01-02T00:00:00.000Z') },
          { id: 'moved', held_order: Date.parse('2026-01-03T00:00:00.000Z') },
        ] : [
          { id: 'moved', held_order: Date.parse('2026-01-01T00:00:00.000Z') },
          { id: 'holder', held_order: Date.parse('2026-01-02T00:00:00.000Z') },
        ], environment)
        assert.deepEqual(target.prepare('SELECT member_id, organization_id, calendar_id, account_id, channel_id, sync_token FROM member_busy_calendars ORDER BY calendar_id').all(), [
          { member_id: 'member', organization_id: 'org', calendar_id: 'family', account_id: 'google', channel_id: null, sync_token: null },
          { member_id: 'member', organization_id: 'org', calendar_id: 'work', account_id: 'google', channel_id: null, sync_token: null },
        ], environment)
        // The retired Stripe delivery tracking is not carried; the usage receipt it marked is.
        assert.deepEqual(target.prepare('SELECT id, organization_id, quantity, unit, idempotency_key FROM usage_events').all(), [
          { id: 'receipt', organization_id: 'org', quantity: 124, unit: 'USD', idempotency_key: 'posted-debit' },
        ], environment)
        assert.deepEqual(target.prepare("SELECT name FROM sqlite_schema WHERE name = 'payment_fee_reports'").all(), [], environment)
      } finally { target.close() }
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('a transfer from production runs the data-changing migrations on its rows, and no copied booking records an event', async () => {
  const { compareSnapshots, confirmSnapshot, printTransferReport, requireConfirmedSnapshot, transferDatabaseExport, applyFinalInserts, readD1QueryResponse, writePayload } = await import('../../scripts/transfer-database-export.mjs')
  const archive = 'migrations-history/v31'
  const list = (path: string) => readdirSync(path).filter(name => name.endsWith('.sql')).sort().map(name => `${path}/${name}`)
  const directory = mkdtempSync(join(tmpdir(), 'blawby-production-transfer-'))
  const sourcePath = join(directory, 'source.sqlite')
  const source = new Database(sourcePath)
  const live = new Database(':memory:')
  try {
    source.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
    const pictureSlots = `${archive}/production-hotfixes/0021_block_picture_slots.sql`
    const apply = (file: string) => {
      source.exec(readFileSync(file, 'utf8'))
      source.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(basename(file))
    }
    for (const file of [...list(archive).filter(path => basename(path) < '0012_'), ...list(`${archive}/production-hotfixes`).filter(file => file < pictureSlots)]) apply(file)
    source.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Cabins', 'cabins', 'USD', 'UTC');
      INSERT INTO organization (id, name, slug, default_currency, timezone, vertical, theme_id) VALUES ('platform', 'Platform', 'platform', 'USD', 'UTC', 'service', 'blawby-theme-v1');
      INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', 'org', 'en', 1, 'published');
      INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, path)
        VALUES ('page', 'org', 'page', 'root', 'en', 'Home', '/');
      INSERT INTO content_blocks (id, document_id, type, data_json) VALUES ('faq', 'page', 'faq', '{}');
      INSERT INTO media_assets (id, organization_id, kind, provider, source) VALUES ('art', 'org', 'image', 'cloudflare_images', 'upload');
      INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id)
        VALUES ('decoration', 'org', 'content_block', 'faq', 'decoration', 'art');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('location', 'org', 'location', 'Cabins', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES
        ('a', 'org', 'stay', 'A', 'a', 'fixture', 'fixture'), ('b', 'org', 'stay', 'B', 'b', 'fixture', 'fixture');
      INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) SELECT 'org', id, 'location', 'fixture', 'fixture' FROM products;
      INSERT INTO product_stay_configs (product_id, organization_id, location_id, created_by, updated_by) SELECT id, 'org', 'location', 'fixture', 'fixture' FROM products;
      INSERT INTO product_booking_configs (product_id, organization_id, unit, default_capacity, min_nights, scheduling_mode, created_by, updated_by)
        SELECT id, 'org', 'nights', 2, 1, 'business', 'fixture', 'fixture' FROM products;
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) SELECT 'night-' || id, 'org', id, 'Night', 'fixture', 'fixture' FROM products;
      INSERT INTO prices (id, organization_id, product_variant_id, weekend, currency, unit_amount, created_by, updated_by) VALUES
        ('a-base', 'org', 'night-a', 0, 'USD', 10000, 'fixture', 'fixture'), ('a-weekend', 'org', 'night-a', 1, 'USD', 12500, 'fixture', 'fixture'),
        ('b-base', 'org', 'night-b', 0, 'USD', 20000, 'fixture', 'fixture');
      INSERT INTO webhook_endpoints (id, organization_id, url, signing_secret_ciphertext) VALUES ('endpoint', 'org', 'https://example.test/hook', 'fixture');
      INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency)
        VALUES ('stay', 'org', 'a', 'night-a', 'location', '2000-01-05', '2000-01-06', 'UTC', 1, '{}', 1000, 'USD');
      INSERT INTO conversations (id, organization_id, kind, booking_id, last_message_at, payload_json)
        VALUES ('guest-thread', 'org', 'booking', 'stay', '2026-01-03T00:00:00.000Z',
          '{"guest":{"name":"Fixture Guest","email":null,"phone":null}}');
      INSERT INTO scheduled_guest_messages (id, organization_id, booking_id, product_id, template_title, template_version, body, due_at, timezone, status, reason, created_at, updated_at)
        VALUES ('message', 'org', 'stay', 'a', 'Welcome', 1, 'Hello', '2099-01-01T00:00:00.000Z', 'UTC', 'cancelled', 'The stay was cancelled.', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
          ('follow-up', 'org', 'stay', 'a', 'Follow-up', 1, 'Thank you', '2099-01-02T00:00:00.000Z', 'UTC', 'cancelled', 'The stay was cancelled.', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, timezone, status, dedupe_key, version, created_at, updated_at)
        SELECT 'delivery-' || id, organization_id, 'message_delivery', 'scheduled_guest_message', id, product_id, timezone,
          'open', 'message_delivery:' || id, 1, created_at, updated_at FROM scheduled_guest_messages;
    `)
    apply(pictureSlots)
    // An old Worker can still save a hero while the deployment advances from the migration to the new Worker.
    source.exec(`INSERT INTO content_blocks (id, document_id, type, data_json) VALUES ('hero', 'page', 'hero', '{"caption":"Saved after 0021"}')`)
    // The booking fired production's trigger once, and production sent it.
    source.exec("UPDATE activity_entries SET webhook_enqueued_at = '2026-01-01T00:00:00.000Z'")
    // D1 runs each file as one transaction with foreign keys enforced.
    const load = (files: string[]) => { for (const file of files) live.exec(`BEGIN;\n${readFileSync(file, 'utf8')}\nCOMMIT;`) }
    const events = (database: InstanceType<typeof Database>) => database.prepare('SELECT * FROM activity_entries ORDER BY id').all()
    assert.equal(events(source).length, 1)
    const booking = (db: InstanceType<typeof Database>, id: string, channelKey: string, date: string) =>
      db.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, starts_at, ends_at, timezone,
        party_size, policy_json, total_minor, currency, channel_booking_id) VALUES (?, 'org', 'b', 'night-b', ?, ?, 'UTC', 1, '{}', 1000, 'USD', ?)`).run(id, date, date, channelKey)
    const night = (db: InstanceType<typeof Database>, id: string, date: string) =>
      db.prepare("INSERT INTO stay_nights (organization_id, product_id, date, booking_id) VALUES ('org', 'b', ?, ?)").run(date, id)
    booking(source, 'earlier-booking', 'reused-key', '2099-03-01')
    night(source, 'earlier-booking', '2099-03-01')
    source.exec(`DELETE FROM activity_entries WHERE json_extract(payload_json, '$.data.booking_id') = 'earlier-booking';
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES
      ('swap-a', 'org', 'slug-a', 'A', 'UTC'), ('swap-b', 'org', 'slug-b', 'B', 'UTC');`)
    source.exec(`INSERT INTO organization_locales (id, organization_id, locale, is_source, status)
      VALUES ('org-fr', 'org', 'fr', 0, 'published');
      INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, path)
      VALUES ('swap-page', 'org', 'page', 'root', 'en', 'Second page', '/swap');
      INSERT INTO content_documents (id, organization_id, kind, row_role, root_id, root_role, locale, title, slug, path)
      VALUES ('swap-translation', 'org', 'page', 'representation', 'page', 'root', 'fr', 'Traduction', 'translation', '/fr/translation');
      INSERT INTO content_blocks (id, document_id, type, data_json)
      VALUES ('legacy-translated-block', 'swap-translation', 'hero', '{"caption":"Retain this block"}');`)
    const receiptPath = join(directory, 'confirmed.json')
    const initialPendingPath = join(directory, 'initial-pending.sqlite')
    const initialPath = join(directory, 'initial.sqlite')
    source.exec(`INSERT INTO analytics_summaries (id, kind, organization_id, date, key, payload_json)
      VALUES ('old-day', 'organization_day', 'org', '2026-01-02', '', '{"page_views":10}')`)
    const initial = await transferDatabaseExport(sourcePath, initialPendingPath, { payloadPath: join(directory, 'initial.sql') })
    assert.deepEqual(initial.source_migrations.slice(-2), ['0020_reservation_webhooks.sql', '0021_block_picture_slots.sql'])
    printTransferReport(initial)
    for (const file of list('migrations')) live.exec(readFileSync(file, 'utf8'))
    load(initial.payload!.files)
    confirmSnapshot(receiptPath, initialPendingPath, initialPath)
    assert.deepEqual(events(live), events(source), 'copying a booking records no event')
    const invalidations = (db: InstanceType<typeof Database>) => db.prepare("SELECT * FROM public_resource_cache_invalidations WHERE reason = 'block_picture_slots' ORDER BY id").all()
    assert.equal(invalidations(source).length, 1)
    assert.deepEqual(invalidations(live), invalidations(source))
    assert.equal(live.prepare("SELECT slot FROM media_placements WHERE id = 'decoration'").pluck().get(), 'background')
    assert.equal(live.prepare("SELECT json_extract(data_json, '$.caption') FROM content_blocks WHERE id = 'hero'").pluck().get(), 'Saved after 0021', 'the transfer does not rerun 0031')
    assert.equal(live.prepare('SELECT count(*) FROM webhook_endpoints').pluck().get(), 1)
    assert.deepEqual(initial.weekend_price_homes, ['a'])
    assert.deepEqual(live.prepare('SELECT product_id, weekend_adjustment_percent, confirmation_mode FROM product_booking_configs ORDER BY product_id').all(), [
      { product_id: 'a', weekend_adjustment_percent: 25, confirmation_mode: 'instant' }, { product_id: 'b', weekend_adjustment_percent: null, confirmation_mode: 'instant' }])
    assert.deepEqual(live.prepare('SELECT id FROM prices ORDER BY id').pluck().all(), ['a-base', 'b-base'])
    assert.deepEqual(live.prepare('SELECT id, error_code, reason FROM scheduled_guest_messages ORDER BY id').all(), [
      { id: 'follow-up', error_code: 'stay_cancelled', reason: null }, { id: 'message', error_code: 'stay_cancelled', reason: null }])
    assert.deepEqual(live.prepare('SELECT id, status, version FROM tasks ORDER BY id').all(), [
      { id: 'delivery-follow-up', status: 'cancelled', version: 2 }, { id: 'delivery-message', status: 'cancelled', version: 2 }])
    assert.equal(live.prepare("SELECT vertical FROM organization WHERE id = 'platform'").pluck().get(), 'agency')
    for (const token of live.prepare('SELECT calendar_export_token FROM product_stay_configs').pluck().all() as string[]) assert.match(token, /^[a-f0-9]{32}$/)
    source.exec(`DELETE FROM media_placements WHERE id = 'decoration';
      INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id)
      VALUES ('replacement-picture', 'org', 'content_block', 'faq', 'background', 'art');
      UPDATE business_locations SET slug = 'temporary' WHERE id = 'swap-a';
      UPDATE business_locations SET slug = 'slug-a' WHERE id = 'swap-b';
      UPDATE business_locations SET slug = 'slug-b' WHERE id = 'swap-a';
      UPDATE content_documents SET path = '/temporary' WHERE id = 'page';
      UPDATE content_documents SET path = '/' WHERE id = 'swap-page';
      UPDATE content_documents SET path = '/swap' WHERE id = 'page';`)
    const caughtUpPath = join(directory, 'caught-up.sqlite')
    const pendingPath = join(directory, 'catch-up-pending.sqlite')
    requireConfirmedSnapshot(receiptPath, initialPath)
    const caughtUp = await transferDatabaseExport(sourcePath, pendingPath, {
      payloadPath: join(directory, 'catch-up.sql'), deltaFrom: initialPath, beforeSwitch: true,
    })
    assert.equal(caughtUp.payload!.review_path, undefined)
    live.exec(`INSERT INTO business_locations (id, organization_id, slug, title, timezone)
      VALUES ('conflicting-location', 'org', 'free', 'Conflict', 'UTC');
      UPDATE business_locations SET slug = 'independent' WHERE id = 'swap-b';
      UPDATE business_locations SET slug = 'slug-b' WHERE id = 'conflicting-location';`)
    assert.throws(() => load(caughtUp.payload!.files), /UNIQUE constraint failed/)
    live.exec('ROLLBACK')
    assert.equal(live.prepare("SELECT id FROM media_placements").pluck().get(), 'decoration')
    assert.throws(() => requireConfirmedSnapshot(receiptPath, pendingPath), /latest confirmed snapshot/)
    requireConfirmedSnapshot(receiptPath, initialPath)
    live.exec("DELETE FROM business_locations WHERE id = 'conflicting-location'")
    const retryPath = join(directory, 'retry-pending.sqlite')
    const retry = await transferDatabaseExport(sourcePath, retryPath, {
      payloadPath: join(directory, 'retry.sql'), deltaFrom: initialPath, beforeSwitch: true,
    })
    const recoveryPath = join(directory, 'replacement-read-back.sqlite')
    await live.backup(recoveryPath)
    assert.throws(() => compareSnapshots(retryPath, recoveryPath), /Replacement content differs/)
    load(retry.payload!.files)
    await live.backup(recoveryPath)
    compareSnapshots(retryPath, recoveryPath)
    assert.equal(live.prepare("SELECT document_id FROM content_blocks WHERE id = 'legacy-translated-block'").pluck().get(), 'swap-translation')
    confirmSnapshot(receiptPath, retryPath, caughtUpPath)
    assert.throws(() => requireConfirmedSnapshot(receiptPath, initialPath), /latest confirmed snapshot/)
    assert.deepEqual(live.prepare("SELECT slug FROM business_locations WHERE id LIKE 'swap-%' ORDER BY id").pluck().all(), ['slug-b', 'slug-a'])
    assert.deepEqual(live.prepare('SELECT id, asset_id FROM media_placements').all(), [{ id: 'replacement-picture', asset_id: 'art' }])
    live.exec("UPDATE bookings SET party_size = 2 WHERE id = 'stay'")
    assert.equal(events(live).length, 2, 'the triggers are back for the replacement’s own changes')

    source.exec(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency)
      VALUES ('late', 'org', 'b', 'night-b', 'location', '2099-02-05', '2099-02-06', 'UTC', 1, '{}', 1000, 'USD');
      UPDATE tasks SET status = 'cancelled', version = version + 1,
        closed_at = '2026-01-02T00:00:00.000Z', updated_at = '2026-01-02T00:00:00.000Z' WHERE id = 'delivery-follow-up';
      UPDATE analytics_summaries SET id = 'source-existing-day', payload_json = '{"page_views":13}' WHERE id = 'old-day';
      INSERT INTO analytics_summaries (id, kind, organization_id, date, key, payload_json)
        VALUES ('source-day', 'organization_day', 'org', '2026-01-03', '', '{"page_views":5}');
      INSERT INTO rate_limits (key, count) VALUES ('hourly', 42);`)
    source.exec(`UPDATE activity_entries SET webhook_enqueued_at = '2026-01-03T00:00:00.000Z'
      WHERE event_name = 'reservation.created' AND json_extract(payload_json, '$.data.booking_id') = 'late';`)
    const revisedBody = 'Updated\0follow-up'
    source.prepare("UPDATE scheduled_guest_messages SET body = ? WHERE id = 'follow-up'").run(revisedBody)
    live.exec(`UPDATE analytics_summaries SET payload_json = '{"page_views":17}', updated_at = '2100-01-01T00:00:00.000Z' WHERE id = 'old-day';
      INSERT INTO analytics_summaries (id, kind, organization_id, date, key, payload_json)
        VALUES ('live-day', 'organization_day', 'org', '2026-01-03', '', '{"page_views":6}');
      INSERT INTO rate_limits (key, count) VALUES ('hourly', 2);`)
    const session = JSON.stringify({ visitor_id: 'visitor', started_at: '2026-01-03T00:00:00.000Z', last_seen_at: '2026-01-03T00:00:00.000Z', duration_seconds: 0, landing_path: '/', attribution: { source: 'direct', medium: 'none' } })
    for (const [db, side] of [[source, 'source'], [live, 'live']] as const) {
      db.prepare("INSERT INTO analytics_summaries (id, kind, organization_id, date, key, payload_json) VALUES (?, 'session', 'org', '', 'same-session', ?)").run(side + '-session', session)
      db.prepare(`INSERT INTO messages (id, organization_id, conversation_id, sequence, author_kind, channel, body, dedupe_key, occurred_at)
        VALUES (?, 'org', 'guest-thread', ?, 'guest', 'email', 'Fixture message', 'same-message', '2026-01-03T00:00:00.000Z')`)
        .run(side + '-message', side === 'live' ? 2 : 1)
      db.prepare(`INSERT INTO article_categories (id, organization_id, collection, name, slug, created_by, updated_by)
        VALUES (?, 'org', 'blog', ?, ?, 'fixture', 'fixture')`).run(side + '-category', side === 'live' ? 'Topics' : 'topics', side + '-topics')
      db.prepare(`INSERT INTO activity_entries (id, organization_id, actor_kind, event_name, dedupe_key, occurred_at)
        VALUES (?, 'org', 'system', 'fixture.event', 'same-event', '2026-01-03T00:00:00.000Z')`).run(side + '-event')
    }
    const deliveryBody = JSON.stringify({ body: 'x'.repeat(110_000) })
    source.prepare(`INSERT INTO guest_thread_deliveries (id, message_id, channel, provider, purpose, email_json)
      VALUES ('source-delivery', 'source-message', 'email', 'resend', 'guest_message', ?)`).run(deliveryBody)
    // Both Workers changed this row after the last comparison.
    live.exec("UPDATE scheduled_guest_messages SET body = 'New replacement copy' WHERE id = 'follow-up'")
    night(live, 'earlier-booking', '2099-03-02')
    source.exec("DELETE FROM bookings WHERE id = 'earlier-booking'")
    booking(source, 'replacement-booking', 'reused-key', '2099-03-01')
    night(source, 'replacement-booking', '2099-03-01')
    booking(source, 'source-booking', 'shared-key', '2099-04-01')
    night(source, 'source-booking', '2099-04-01')
    booking(live, 'live-booking', 'shared-key', '2099-04-01')
    booking(source, 'source-competing', 'source-competing-key', '2099-05-01')
    night(source, 'source-competing', '2099-05-01')
    night(source, 'source-competing', '2099-05-02')
    source.exec(`INSERT INTO conversations (id, organization_id, kind, booking_id, last_message_at, payload_json)
      VALUES ('competing-thread', 'org', 'booking', 'source-competing', '2026-01-03T00:00:00.000Z',
        '{"guest":{"name":"Fixture Guest","email":null,"phone":null}}');`)
    booking(live, 'live-competing', 'live-competing-key', '2099-05-01')
    night(live, 'live-competing', '2099-05-01')
    source.exec(`INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, path)
      VALUES ('late-page', 'org', 'page', 'root', 'en', 'Late page', '/late');`)
    const delta = await transferDatabaseExport(sourcePath, join(directory, 'final.sqlite'), { payloadPath: join(directory, 'delta.json'), deltaFrom: caughtUpPath })
    const runtime = new Miniflare({ workers: [{ config: {
      name: 'final-catch-up', compatibilityDate: '2024-11-01',
      manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
      env: { DB: { type: 'd1' } },
    } }] })
    try {
      const d1 = await runtime.getD1Database('DB')
      const schema = list('migrations').map(path => readFileSync(path, 'utf8')).join('\n')
      const batch = (sql: string) => d1.batch(splitSql(sql).filter(statement => !/^PRAGMA foreign_keys/i.test(statement.trim())).map(statement => d1.prepare(statement)))
      for (const file of list('migrations')) await batch(readFileSync(file, 'utf8'))
      for (const file of writePayload(live, join(directory, 'seed.sql'), schema).files) await batch(readFileSync(file, 'utf8'))
      type Statement = { sql: string; params: string[] }
      const execute = async (request: Statement | { batch: Statement[] }) => {
        const statements = 'batch' in request ? request.batch : [request]
        try {
          const results = await d1.batch(statements.map(({ sql, params }) => d1.prepare(sql).bind(...params)))
          return { rows: results[0]!.results }
        } catch (error) { return { rows: [], error: String(error) } }
      }
      const inserts = JSON.parse(readFileSync(delta.payload!.files[0]!, 'utf8'))
      type Report = { table: string; key: Array<string | number | null>; status: string; error?: string; live_key?: string[]; missing_parents?: object[]; request?: Statement | { batch: Statement[] } }
      for (const status of [401, 403, 429, 503]) {
        let requests = 0
        const seen: Report[] = []
        await assert.rejects(applyFinalInserts(inserts, async () => {
          if (++requests === 1) return { rows: [] }
          return readD1QueryResponse(status === 503
            ? new Response('upstream unavailable', { status })
            : Response.json({ success: false, errors: [{ code: 7500, message: 'SQLITE_CONSTRAINT: fixture body' }] }, { status }))
        }, record => seen.push(record)), new RegExp(`stopped at ${inserts[1].table} .*D1 HTTP ${status}:`, 's'))
        assert.equal(requests, 2)
        assert.deepEqual(seen.map(row => row.status), ['applied'])
      }
      assert.match((await readD1QueryResponse(Response.json({ success: false, errors: [
        { code: 7500, message: 'D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT' },
      ] }, { status: 400 }))).error!, /FOREIGN KEY/)
      await assert.rejects(readD1QueryResponse(Response.json({ success: false, errors: [
        { code: 7500, message: 'D1_ERROR: storage unavailable' },
      ] }, { status: 400 })), /D1 HTTP 400:.*storage unavailable/)
      const applied = new Set<string>()
      const run = async () => {
        const results: Report[] = []
        await applyFinalInserts(inserts, execute, (record: Report) => results.push(record), applied)
        return results
      }
      const first = await run()
      const result = (results: Report[], table: string, key: string) => results.find(row => row.table === table && row.key[0] === key)!
      assert.equal(result(first, 'bookings', 'late').status, 'applied')
      assert.equal(result(first, 'content_documents', 'late-page').status, 'applied')
      assert.match(result(first, 'bookings', 'source-booking').error!, /UNIQUE/)
      assert.match(result(first, 'stay_nights', 'source-booking').error!, /FOREIGN KEY/)
      assert.match(result(first, 'guest_thread_deliveries', 'source-delivery').error!, /FOREIGN KEY/)
      assert.equal(result(first, 'bookings', 'source-booking').status, 'refused')
      assert.equal(result(first, 'guest_thread_deliveries', 'source-delivery').status, 'refused')
      assert.deepEqual(result(first, 'bookings', 'source-booking').live_key, ['live-booking'])
      assert.deepEqual(result(first, 'messages', 'source-message').live_key, ['live-message'])
      assert.deepEqual(result(first, 'article_categories', 'source-category').live_key, ['live-category'])
      assert.deepEqual(result(first, 'stay_nights', 'source-booking').missing_parents, [{ table: 'bookings', key: ['source-booking'] }])
      assert.deepEqual(result(first, 'guest_thread_deliveries', 'source-delivery').missing_parents, [{ table: 'messages', key: ['source-message'] }])
      const deliveryRequest = result(first, 'guest_thread_deliveries', 'source-delivery').request as Statement
      assert.ok(Buffer.byteLength(deliveryRequest.sql) < 100_000)
      assert.ok(deliveryRequest.params.includes(deliveryBody))
      assert.deepEqual(await d1.prepare("SELECT organization_id, product_id, starts_at, ends_at, party_size FROM bookings WHERE id = 'late'").first(),
        { organization_id: 'org', product_id: 'b', starts_at: '2099-02-05', ends_at: '2099-02-06', party_size: 1 })
      assert.deepEqual(await d1.prepare("SELECT organization_id, title, path FROM content_documents WHERE id = 'late-page'").first(),
        { organization_id: 'org', title: 'Late page', path: '/late' })
      assert.equal(await d1.prepare("SELECT id FROM bookings WHERE id = 'source-booking'").first('id'), null)
      const refusedEvents = "SELECT count(*) AS n FROM activity_entries WHERE json_extract(payload_json, '$.data.booking_id') = 'source-booking'"
      assert.equal(source.prepare(refusedEvents).get()!.n, 1)
      assert.equal(await d1.prepare(refusedEvents).first('n'), 0, 'a refused booking leaves no event naming it')
      assert.equal(await d1.prepare("SELECT booking_id FROM stay_nights WHERE booking_id = 'source-booking'").first('booking_id'), null)
      assert.equal(await d1.prepare("SELECT id FROM guest_thread_deliveries WHERE id = 'source-delivery'").first('id'), null)
      assert.equal(await d1.prepare("SELECT count(*) AS n FROM stay_nights WHERE date = '2099-05-01'").first('n'), 2)
      assert.deepEqual((await d1.prepare("SELECT id, webhook_enqueued_at FROM activity_entries WHERE json_extract(payload_json, '$.data.booking_id') = 'late'").all()).results,
        source.prepare("SELECT id, webhook_enqueued_at FROM activity_entries WHERE json_extract(payload_json, '$.data.booking_id') = 'late'").all())
      assert.equal(await d1.prepare("SELECT count FROM rate_limits WHERE key = 'hourly'").first('count'), 2)
      assert.equal(await d1.prepare("SELECT payload_json ->> '$.page_views' AS views FROM analytics_summaries WHERE id = 'old-day'").first('views'), 17)
      await d1.prepare("DELETE FROM content_documents WHERE id = 'late-page'").run()
      const again = await run()
      assert.equal(await d1.prepare("SELECT id FROM content_documents WHERE id = 'late-page'").first('id'), null)
      assert.equal(result(again, 'bookings', 'late').status, 'already applied')
      assert.equal(result(again, 'content_documents', 'late-page').status, 'already applied')
      assert.match(result(again, 'stay_nights', 'source-booking').error!, /FOREIGN KEY/)
      const reviews = readFileSync(delta.payload!.review_path!, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const changed = reviews.find(row => row.table === 'scheduled_guest_messages' && row.kind === 'changed')
      const deleted = reviews.find(row => row.table === 'bookings' && row.kind === 'deleted')
      const task = reviews.find(row => row.table === 'tasks' && row.kind === 'changed')
      assert.ok(task)
      await batch(task.sql)
      assert.deepEqual(await d1.prepare("SELECT status, updated_at FROM tasks WHERE id = 'delivery-follow-up'").first(),
        { status: 'cancelled', updated_at: '2026-01-02T00:00:00.000Z' })
      assert.deepEqual((await d1.prepare("SELECT * FROM public_resource_cache_invalidations WHERE reason = 'block_picture_slots' ORDER BY id").all()).results,
        invalidations(source))
      for (const [review, reason] of [[changed, 'replacement row changed'], [deleted, 'referencing live child remains']]) {
        const results = await batch(review.sql)
        assert.equal(results.flatMap(result => result.results).find(row => row && 'reason' in row)?.reason, reason)
      }
    } finally { await runtime.dispose() }
    const staging = await transferDatabaseExport(sourcePath, join(directory, 'staging.sqlite'), { payloadPath: join(directory, 'staging.sql'), omitWebhooks: true })
    load(staging.payload!.files)
    assert.equal(live.prepare('SELECT count(*) FROM webhook_endpoints').pluck().get(), 0, 'staging holds no endpoint of a business')
    assert.deepEqual(events(live), source.prepare("SELECT * FROM activity_entries WHERE webhook_enqueued_at IS NOT NULL OR event_name NOT IN ('reservation.created', 'reservation.updated', 'reservation.cancelled') ORDER BY id").all(), 'only undelivered reservation webhooks are left out')
    const stagingEventCount = events(live).length
    live.exec("UPDATE bookings SET party_size = 3 WHERE id = 'late'")
    assert.equal(events(live).length, stagingEventCount, 'and a staging booking records none')

    source.exec('CREATE TABLE only_in_production (id TEXT PRIMARY KEY)')
    await assert.rejects(transferDatabaseExport(sourcePath, join(directory, 'refused.sqlite')), /only_in_production/)
  } finally {
    source.close()
    live.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('snapshot payload preserves destination auth for refreshes and carries source auth for replacements', async () => {
  const { writePayload } = await import('../../scripts/transfer-database-export.mjs')
  const directory = mkdtempSync(join(tmpdir(), 'blawby-signing-transfer-'))
  const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> }
  const schema = journal.entries.map(entry => readFileSync(`migrations/${entry.tag}.sql`, 'utf8')).join('\n')
  const source = new Database(':memory:')
  source.exec(schema)
  source.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('org', 'Refreshed content', 'org', 'org', 'USD', 'America/New_York')").run()
  source.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('place', 'org', 'place', 'José Émile', 'America/New_York')").run()
  source.prepare('INSERT INTO jwks (id, publicKey, privateKey, createdAt) VALUES (?, ?, ?, ?)').run('source', 'fixture-public-source', 'fixture-private-source', 1)
  source.prepare("INSERT INTO user (id, name, email) VALUES ('source-user', 'Source user', 'source@example.test'), ('other-user', 'Other user', 'other@example.test')").run()
  const oauthColumns = ['accessToken', 'refreshToken', 'idToken', 'accessTokenExpiresAt', 'refreshTokenExpiresAt', 'scope'] as const
  const accountColumns = ['id', 'userId', 'providerId', 'accountId', ...oauthColumns, 'password']
  const sourceAccounts = ['matched-\'"\\雪', 'user-mismatch', 'provider-mismatch', 'subject-mismatch', 'id-mismatch', 'missing', 'null-destination', 'credential', 'oversized'].map((id, index) => ({
    id, userId: 'source-user', providerId: id === 'credential' ? 'credential' : 'google', accountId: `subject-${id}`,
    accessToken: id === 'oversized' ? 'source-access-token'.repeat(8_000) : `source-access-${id}`,
    refreshToken: `source-refresh-${id}`, idToken: `source-id-${id}`,
    accessTokenExpiresAt: 100 + index, refreshTokenExpiresAt: 200 + index, scope: `source-scope-${id}`,
    // The oversized account takes the text-chunk path even after its OAuth fields become SQL lookups.
    password: id === 'oversized' ? 'source-password'.repeat(8_000) : `source-password-${id}`,
  }))
  const insertAccount = source.prepare(`INSERT INTO account (${accountColumns.join(', ')}) VALUES (${accountColumns.map(() => '?').join(', ')})`)
  for (const row of sourceAccounts) insertAccount.run(...accountColumns.map(name => row[name as keyof typeof row]))
  source.prepare("INSERT INTO member (id, organizationId, userId, role) VALUES ('member', 'org', 'source-user', 'owner')").run()
  source.prepare("INSERT INTO member_busy_calendars (member_id, organization_id, calendar_id, account_id) VALUES ('member', 'org', 'selected-calendar', ?)").run(sourceAccounts[0]!.id)
  try {
    for (const preserveDestinationAuth of [true, false]) {
      const destination = new Database(':memory:')
      try {
        destination.exec(schema)
        destination.prepare('INSERT INTO jwks (id, publicKey, privateKey, createdAt) VALUES (?, ?, ?, ?)').run('destination', 'fixture-public-destination', 'fixture-private-destination', 2)
        destination.prepare("INSERT INTO user (id, name, email) VALUES ('source-user', 'Old source user', 'source@example.test'), ('other-user', 'Old other user', 'other@example.test')").run()
        const destinationAccount = destination.prepare(`INSERT INTO account (${accountColumns.join(', ')}) VALUES (${accountColumns.map(() => '?').join(', ')})`)
        for (const sourceRow of sourceAccounts.filter(row => row.id !== 'missing')) {
          const row = { ...sourceRow,
            id: sourceRow.id === 'id-mismatch' ? 'different-id' : sourceRow.id,
            userId: sourceRow.id === 'user-mismatch' ? 'other-user' : sourceRow.userId,
            providerId: sourceRow.id === 'provider-mismatch' ? 'facebook' : sourceRow.providerId,
            accountId: sourceRow.id === 'subject-mismatch' ? 'different-subject' : sourceRow.accountId,
          }
          const bundle = sourceRow.id === 'null-destination' ? [null, null, null, null, null, null]
            : sourceRow.id === 'oversized' ? [`destination-access-${row.id}`, null, `destination-id-${row.id}`, null, 456, null]
              : [`destination-access-${row.id}`, `destination-refresh-${row.id}`, `destination-id-${row.id}`, 123, 456, `destination-scope-${row.id}`]
          destinationAccount.run(row.id, row.userId, row.providerId, row.accountId, ...bundle, `destination-password-${row.id}`)
        }
        const payload = join(directory, `payload-${preserveDestinationAuth}.sql`)
        const { files } = writePayload(source, payload, schema, { preserveDestinationAuth })
        // The payload must read credentials at application time, after it was generated.
        destination.prepare('UPDATE account SET accessToken = ?, refreshToken = ? WHERE id = ?').run('destination-latest-access', 'destination-latest-refresh', sourceAccounts[0]!.id)
        const destinationAccounts = destination.prepare('SELECT * FROM account').all() as Array<Record<string, unknown>>
        for (const file of [...files, ...files]) destination.exec(readFileSync(file, 'utf8'))
        assert.deepEqual(destination.prepare('SELECT id, publicKey, privateKey, createdAt FROM jwks').all(), [{
          id: preserveDestinationAuth ? 'destination' : 'source',
          publicKey: preserveDestinationAuth ? 'fixture-public-destination' : 'fixture-public-source',
          privateKey: preserveDestinationAuth ? 'fixture-private-destination' : 'fixture-private-source',
          createdAt: preserveDestinationAuth ? 2 : 1,
        }])
        const expectedAccounts = (source.prepare('SELECT * FROM account ORDER BY id').all() as Array<Record<string, unknown>>).map(row => {
          if (!preserveDestinationAuth || row.providerId === 'credential') return row
          const saved = [sourceAccounts[0]!.id, 'null-destination', 'oversized'].includes(String(row.id))
            ? destinationAccounts.find(account => account.id === row.id) : null
          return { ...row, ...Object.fromEntries(oauthColumns.map(name => [name, saved ? saved[name] : null])) }
        })
        assert.deepEqual(destination.prepare('SELECT * FROM account ORDER BY id').all(), expectedAccounts,
          'the whole destination bundle, including NULLs, survives only the exact four-field identity; all other fields copy from source')
        assert.deepEqual(destination.prepare('SELECT account_id, calendar_id FROM member_busy_calendars').all(), [{
          account_id: sourceAccounts[0]!.id, calendar_id: 'selected-calendar',
        }])
        assert.deepEqual(destination.prepare("SELECT name FROM sqlite_schema WHERE name = '__transfer_payload_text'").all(), [], 'the import removes its text helper')
        assert.equal(destination.prepare("SELECT name FROM organization WHERE id = 'org'").get().name, 'Refreshed content')
        const { searchMatchSql, searchIndexMatch } = await import('../../server/domain/search.ts')
        for (const q of ['jose emile', 'é', 'sé']) {
          const search = searchMatchSql(q, hits => `SELECT place.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN business_locations place WHERE ${searchIndexMatch('business_locations', 'place', 'hit')}`, { sources: ['business_locations'], organization: 'org' })!
          assert.deepEqual(destination.prepare(`SELECT title FROM business_locations place WHERE place.rowid IN (${search.sql})`).all(...search.params), [{ title: 'José Émile' }], `transferred index: ${q}`)
        }
        assert.deepEqual(destination.pragma('foreign_key_check'), [])
      } finally {
        destination.close()
      }
    }
    assert.throws(() => writePayload(source, join(directory, 'invalid-delta.sql'), schema, { preserveDestinationAuth: true, earlier: source }), /Destination auth preservation cannot be combined with --delta-from/)
  } finally {
    source.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the delivery-task migration closes ended and cancelled stays and leaves their message history intact', () => {
  const database = new Database(':memory:')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> }
    const migration = journal.entries.findIndex(entry => entry.tag.endsWith('_expire_stay_delivery_tasks'))
    assert(migration > 0)
    for (const { tag } of journal.entries.slice(0, migration)) database.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    database.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Cabins', 'cabins', 'USD', 'America/Denver');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('office', 'org', 'office', 'Cabins', 'America/Denver');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('home', 'org', 'stay', 'Home', 'home', 'fixture', 'fixture');
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('night', 'org', 'home', 'Night', 'fixture', 'fixture');
    `)
    const cases = [
      ['ended', '2026-01-06T17:00:00.000Z', 'confirmed', null, 'cancelled'],
      ['date-only', '2026-01-06', 'confirmed', null, 'cancelled'],
      ['early-checkout', '2099-01-06T17:00:00.000Z', 'confirmed', '2026-01-06', 'cancelled'],
      ['cancelled', '2099-01-06T17:00:00.000Z', 'cancelled', null, 'cancelled'],
      ['upcoming', '2099-01-06T17:00:00.000Z', 'confirmed', null, 'open'],
    ] as const
    for (const [id, endsAt, status, actualCheckout] of cases) {
      database.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency, status, actual_check_out_date, created_at)
        VALUES (?, 'org', 'home', 'night', 'office', '2026-01-05', ?, 'America/Denver', 1, '{}', 1000, 'USD', ?, ?, '2026-01-01T00:00:00.000Z')`).run(id, endsAt, status, actualCheckout)
      database.prepare(`INSERT INTO scheduled_guest_messages (id, organization_id, booking_id, product_id, template_title, template_version, body, timezone, status, reason, error_code, error_field, created_at, updated_at)
        VALUES (?, 'org', ?, 'home', 'Check-in instructions', 1, 'Arrival details', 'America/Denver', 'failed', 'Could not deliver', 'DELIVERY_FAILED', 'delivery', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).run(id, id)
      database.prepare(`INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, timezone, status, dedupe_key, version, created_at, updated_at)
        VALUES (?, 'org', 'message_delivery', 'scheduled_guest_message', ?, 'home', 'America/Denver', 'open', ?, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).run(id, id, 'message_delivery:' + id)
    }
    database.exec(readFileSync(`migrations/${journal.entries[migration]!.tag}.sql`, 'utf8'))
    for (const [id, , , , expected] of cases) {
      const task = database.prepare('SELECT status, version, closed_at, closed_by_user_id, updated_at FROM tasks WHERE id = ?').get(id) as { status: string; version: number; closed_at: string | null; closed_by_user_id: string | null; updated_at: string }
      assert.equal(task.status, expected)
      assert.equal(task.version, expected === 'cancelled' ? 2 : 1)
      assert.equal(task.closed_at, expected === 'cancelled' ? task.updated_at : null)
      assert.equal(task.closed_by_user_id, null)
      assert.deepEqual(database.prepare('SELECT status, reason FROM scheduled_guest_messages WHERE id = ?').get(id), { status: 'failed', reason: 'Could not deliver' })
    }
  } finally { database.close() }
})

test('adding the stay guest-review fields preserves existing booking and guest review rows and schema', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }
    const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_booking_guest_review'))
    assert(at > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, at).forEach(apply)
    db.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Homes', 'homes', 'USD', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('home', 'org', 'stay', 'Home', 'home', 'fixture', 'fixture');
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('night', 'org', 'home', 'Night', 'fixture', 'fixture');
      INSERT INTO bookings (id, organization_id, product_id, product_variant_id, starts_at, ends_at, timezone, party_size, policy_json, total_minor, currency)
        VALUES ('stay', 'org', 'home', 'night', '2026-01-05', '2026-01-06', 'UTC', 1, '{}', 1000, 'USD');
      INSERT INTO reviews (id, organization_id, booking_id, rating, content, private_feedback)
        VALUES ('review', 'org', 'stay', 5, 'A lovely stay', 'Thank you');
      INSERT INTO review_category_ratings (review_id, category, rating) VALUES ('review', 'cleanliness', 5);
    `)
    const read = (table: string) => db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]
    const reviewSchema = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'reviews'").get()
    const booking = read('bookings')[0]
    const reviews = read('reviews')
    const scores = read('review_category_ratings')
    apply(journal.entries[at]!)
    assert.deepEqual(read('bookings'), [{ ...booking, channex_review_id: null, guest_review: null, guest_review_submitted_at: null,
      guest_review_expires_at: null, guest_review_claimed_at: null }])
    assert.deepEqual(read('reviews'), reviews)
    assert.deepEqual(read('review_category_ratings'), scores)
    assert.deepEqual(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'reviews'").get(), reviewSchema)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally { db.close() }
})

test('the Airbnb feedback migration keeps open reviews scoped to their booked home and preserves sent history', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }
    const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_airbnb_guest_review_feedback'))
    assert(at > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, at).forEach(apply)
    db.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Homes', 'homes', 'USD', 'UTC');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('location', 'org', 'location', 'Homes', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES
        ('booked', 'org', 'stay', 'Booked', 'booked', 'fixture', 'fixture'),
        ('moved', 'org', 'stay', 'Moved', 'moved', 'fixture', 'fixture');
      INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES
        ('org', 'booked', 'location', 'fixture', 'fixture');
      INSERT INTO product_stay_configs (product_id, organization_id, location_id, created_by, updated_by) VALUES
        ('booked', 'org', 'location', 'fixture', 'fixture');
      INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled) VALUES
        ('org', 'booked', 'channex', 'booked-property', 'booked-room', 'booked-rate', 'complete', 1);
      INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES
        ('night', 'org', 'moved', 'Night', 'fixture', 'fixture');
      INSERT INTO bookings (id, organization_id, product_id, product_variant_id, booked_product_id, starts_at, ends_at, timezone, party_size,
        policy_json, total_minor, currency, owner, provider, channel, external_booking_id, channex_review_id, guest_review_expires_at, guest_review_submitted_at)
      VALUES
        ('open', 'org', 'moved', 'night', 'booked', '2026-12-30', '2026-12-31', 'UTC', 1,
          '{}', 1000, 'USD', 'channel', 'channex', 'airbnb', 'open-booking', 'open-review', '2027-01-14T00:00:00.000Z', NULL),
        ('sent', 'org', 'moved', 'night', NULL, '2026-12-30', '2026-12-31', 'UTC', 1,
          '{}', 1000, 'USD', 'channel', 'channex', 'airbnb', 'sent-booking', 'sent-review', NULL, '2026-12-31T00:00:00.000Z');
    `)
    apply(journal.entries[at]!)
    assert.deepEqual(db.prepare(`SELECT id, channex_review_property_id, guest_review_expires_at, guest_review_submitted_at
      FROM bookings ORDER BY id`).all(), [
      { id: 'open', channex_review_property_id: 'booked-property', guest_review_expires_at: '2027-01-14T00:00:00.000Z', guest_review_submitted_at: null },
      { id: 'sent', channex_review_property_id: null, guest_review_expires_at: null, guest_review_submitted_at: '2026-12-31T00:00:00.000Z' },
    ])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally { db.close() }
})

test('the Airbnb category migration preserves every existing review category row', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  try {
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }
    const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_airbnb_review_sync'))
    assert(at > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, at).forEach(apply)
    db.exec(`INSERT INTO reviews (id, rating, content) VALUES ('older', 4, 'An existing review'), ('another', 5, 'Another review');`)
    const original = ['food', 'service', 'atmosphere', 'expertise', 'organization', 'enjoyment',
      'listening', 'explanation', 'next_steps', 'cleanliness', 'accuracy', 'check_in', 'communication']
    const insert = db.prepare('INSERT INTO review_category_ratings (review_id, category, rating) VALUES (?, ?, ?)')
    for (const [index, category] of original.entries()) {
      insert.run('older', category, index % 5 + 1)
      insert.run('another', category, (index + 2) % 5 + 1)
    }
    const rows = () => db.prepare('SELECT review_id, category, rating FROM review_category_ratings ORDER BY review_id, category').all()
    const before = rows()
    apply(journal.entries[at]!)
    assert.deepEqual(rows(), before)
    const addCategory = db.prepare('INSERT INTO review_category_ratings (review_id, category, rating) VALUES (?, ?, ?)')
    addCategory.run('older', 'location', 5)
    addCategory.run('older', 'value', 4)
    assert.equal(rows().length, before.length + 2)
    assert.throws(() => addCategory.run('older', 'unknown', 4), /CHECK constraint failed/)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally { db.close() }
})

test('the connected calendars migration gives each existing home its own export address', () => {
  const db = new Database(':memory:')
  try {
    db.pragma('foreign_keys = ON')
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }
    const migration = journal.entries.findIndex(entry => entry.tag.endsWith('_connected_calendars'))
    assert(migration > 0)
    const apply = ({ tag }: { tag: string }) => db.exec(readFileSync(`migrations/${tag}.sql`, 'utf8'))
    journal.entries.slice(0, migration).forEach(apply)
    db.exec(`
      INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('org', 'Homes', 'homes', 'USD', 'UTC');
      INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('location', 'org', 'location', 'Homes', 'UTC');
      INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES
        ('a', 'org', 'stay', 'Home A', 'a', 'fixture', 'fixture'), ('b', 'org', 'stay', 'Home B', 'b', 'fixture', 'fixture');
      INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES
        ('org', 'a', 'location', 'fixture', 'fixture'), ('org', 'b', 'location', 'fixture', 'fixture');
      INSERT INTO product_stay_configs (product_id, organization_id, location_id, created_by, updated_by) VALUES
        ('a', 'org', 'location', 'fixture', 'fixture'), ('b', 'org', 'location', 'fixture', 'fixture');
    `)
    apply(journal.entries[migration]!)
    const rows = db.prepare('SELECT calendar_export_token FROM product_stay_configs ORDER BY product_id').pluck().all() as string[]
    assert.equal(rows.length, 2)
    for (const token of rows) assert.match(token, /^[a-f0-9]{32}$/)
    assert.notEqual(rows[0], rows[1])
  } finally {
    db.close()
  }
})
