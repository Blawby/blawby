import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'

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

test('a v30 export carries Stripe usage receipts into the current schema', async () => {
  const { transferDatabaseExport } = await import('../../scripts/transfer-database-export.mjs')
  const directory = mkdtempSync(join(tmpdir(), 'blawby-meter-transfer-'))
  const sourcePath = join(directory, 'source.sqlite')
  const targetPath = join(directory, 'target.sqlite')
  try {
    const source = new Database(sourcePath)
    try {
      source.exec(readFileSync('migrations-history/v30/0000_baseline.sql', 'utf8'))
      source.exec(`
        CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        INSERT INTO d1_migrations VALUES (1, '0000_baseline.sql');
        INSERT INTO usage_events
          (id, organization_id, provider_occurred_at, resource, source, provider, quantity, unit, idempotency_key, delivery_at)
        VALUES ('receipt', 'workspace', '2026-12-01T00:00:00.000Z', 'stripe_cost', 'payments', 'stripe', 124, 'USD', 'posted-debit', '2026-12-01T01:00:00.000Z');
      `)
    } finally {
      source.close()
    }
    await transferDatabaseExport(sourcePath, targetPath)
    const target = new Database(targetPath, { readonly: true })
    try {
      assert.deepEqual(target.prepare('SELECT id, organization_id, quantity, unit, idempotency_key FROM usage_events').all(), [
        { id: 'receipt', organization_id: 'workspace', quantity: 124, unit: 'USD', idempotency_key: 'posted-debit' },
      ])
      assert.deepEqual(target.prepare("SELECT name FROM sqlite_schema WHERE name = 'payment_fee_reports'").all(), [])
    } finally {
      target.close()
    }
  } finally {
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
  source.prepare("INSERT INTO member_scheduling (member_id, organization_id, calendar_account_id, calendar_ids_json, updated_at, updated_by) VALUES ('member', 'org', ?, '[\"selected-calendar\"]', '2026-12-01T00:00:00.000Z', 'source-user')").run(sourceAccounts[0]!.id)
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
        writePayload(source, payload, schema, { preserveDestinationAuth })
        // The payload must read credentials at application time, after it was generated.
        destination.prepare('UPDATE account SET accessToken = ?, refreshToken = ? WHERE id = ?').run('destination-latest-access', 'destination-latest-refresh', sourceAccounts[0]!.id)
        const destinationAccounts = destination.prepare('SELECT * FROM account').all() as Array<Record<string, unknown>>
        destination.exec(readFileSync(payload, 'utf8'))
        destination.exec(readFileSync(payload, 'utf8'))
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
        assert.deepEqual(destination.prepare('SELECT calendar_account_id, calendar_ids_json FROM member_scheduling').all(), [{
          calendar_account_id: sourceAccounts[0]!.id, calendar_ids_json: '["selected-calendar"]',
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
    assert.throws(() => writePayload(source, join(directory, 'invalid-delta.sql'), schema, { preserveDestinationAuth: true, deltaFrom: join(directory, 'earlier.sqlite') }), /Destination auth preservation cannot be combined with --delta-from/)
  } finally {
    source.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
