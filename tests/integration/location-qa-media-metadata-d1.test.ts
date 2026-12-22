import assert from 'node:assert/strict'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import createOrganizationQaRoute from '../../server/api/editor/organizations/[organization_id]/qa.post.ts'
import updateOrganizationQaRoute from '../../server/api/editor/organizations/[organization_id]/qa/[qa_id].patch.ts'
import reorderOrganizationQaRoute from '../../server/api/editor/organizations/[organization_id]/qa/reorder.post.ts'
import deleteLocationRoute from '../../server/api/organizations/[organization_id]/locations/[location_id].delete.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { locationsScreenEndpoint } from '../../shared/catalog-routes.ts'
import type { CatalogScreenDocument } from '../../shared/catalog-screen.ts'
import reorderLocationQaRoute from '../../server/api/editor/organizations/[organization_id]/locations/[location_id]/qa/reorder.post.ts'
import { handleQaTools } from '../../server/utils/mcp-tools/qa.ts'
import type { McpExecutorContext } from '../../server/utils/mcp-tools/execution.ts'
import { createQa, deleteQa, listQa, reorderQa, updateQa } from '../../server/utils/location-qa.ts'
import { createContentDocumentWithBlocks } from '../../server/utils/content/documents.ts'
import { getMediaAsset, updateMediaAssetMetadata } from '../../server/utils/media-asset-manager.ts'
import { createLocation, getLocation, updateLocation } from '../../server/utils/location-management.ts'
import { applySchema } from './support/schema.ts'

const ORG = 'org'
const OTHER_ORG = 'other-org'
const NOW = '2026-09-28T00:00:00.000Z'

async function boot() {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'location-qa-media-metadata-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'location-qa-media-metadata-proof', exportName: 'Hub' } },
  } }] })
  const db = await runtime.getD1Database('DB')
  await applySchema(db)
  for (const org of [ORG, OTHER_ORG]) {
    await db.prepare(`INSERT INTO organization (id, name, slug, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', ?, '{}', 'tenant-theme-v1', 'THB', 'active', 'complete', 'flat', 'restaurant', ?, 'Asia/Bangkok')`).bind(org, org, NOW).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES (?, ?, 'en', 1, 'published')")
      .bind(`locale-${org}`, org).run()
  }
  return { runtime, db }
}

test('organization Q&A routes save page records without widening tenant access', async () => {
  const { runtime, db } = await boot()
  try {
    const password = 'LocalQaRouteProof123!'
    await db.prepare("INSERT INTO user (id, name, email, emailVerified) VALUES ('qa-owner', 'QA Owner', 'qa-owner@proof.example', 1)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role) VALUES ('qa-member', ?, 'qa-owner', 'owner')").bind(ORG).run()
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password) VALUES ('qa-credential', 'qa-owner', 'credential', 'qa-owner', ?)").bind(await hashPassword(password)).run()
    const general = await createQa(db, { organizationId: ORG, locationId: null }, { question: 'General question', answer: 'General answer' }, null)
    const pricing = await createQa(db, { organizationId: ORG, locationId: null, pagePath: '/pricing' }, { question: 'Pricing question', answer: 'Pricing answer' }, null)
    const other = await createQa(db, { organizationId: OTHER_ORG, locationId: null, pagePath: '/pricing' }, { question: 'Other tenant question', answer: 'Private answer' }, null)
    const generalId = (general.data as { id: string }).id
    const pricingId = (pricing.data as { id: string }).id
    const otherId = (other.data as { id: string }).id
    const env = {
      DB: db, EVENTS: captureEvents().binding, BETTER_AUTH_SECRET: 'local-qa-route-proof-secret-long-enough-for-auth',
      BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_local_qa_route_no_provider_requests',
      EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    } as CloudflareEnv
    const login = await createAuth(env).api.signInEmail({ body: { email: 'qa-owner@proof.example', password }, asResponse: true })
    assert.equal(login.status, 200)
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const app = new H3()
    app.post('/api/editor/organizations/:organization_id/qa', createOrganizationQaRoute)
    app.patch('/api/editor/organizations/:organization_id/qa/:qa_id', updateOrganizationQaRoute)
    app.post('/api/editor/organizations/:organization_id/qa/reorder', reorderOrganizationQaRoute)
    app.post('/api/editor/organizations/:organization_id/locations/:location_id/qa/reorder', reorderLocationQaRoute)
    const byId = (id: string) => listQa(db, ORG, null, false, null, undefined, id)
    assert.deepEqual((await byId(pricingId)).map(row => [row.id, row.page_path, row.answer]), [[pricingId, '/pricing', 'Pricing answer']])
    assert.deepEqual((await listQa(db, ORG, null)).map(row => row.id), [generalId])
    assert.deepEqual((await listQa(db, ORG, null, false, '/pricing')).map(row => row.id), [pricingId])
    for (const id of [otherId, 'unknown-qa-id']) assert.deepEqual(await byId(id), [])
    // Another organization's writers neither edit nor delete this one's Q&A.
    const elsewhere = { organizationId: OTHER_ORG, locationId: null, pagePath: '/pricing' }
    await assert.rejects(updateQa(db, elsewhere, pricingId, { answer: 'stolen' }, null), /Q&A not found/)
    assert.equal((await deleteQa(db, elsewhere, pricingId)).status, 404)
    const mutate = (path: string, method: string, body: unknown, org = ORG, authenticated = true) => app.request(Object.assign(new Request(`https://proof.example/api/editor/organizations/${org}/qa${path}`, {
      method, headers: { ...(authenticated ? { cookie } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal((await mutate(`/${otherId}`, 'PATCH', { answer: 'stolen', page_path: '/pricing' }, OTHER_ORG)).status, 404)
    assert.equal((await mutate(`/${pricingId}`, 'PATCH', { answer: 'stolen', page_path: '/pricing' }, ORG, false)).status, 401)
    const createdResponse = await mutate('', 'POST', { question: 'Who answers?', answer: 'The legal team.', page_path: '/pricing', created_by: 'spoofed-user' })
    assert.equal(createdResponse.status, 201)
    const createdId = (await createdResponse.json() as { id: string }).id
    const createdRow = await db.prepare('SELECT created_by, updated_by, updated_at FROM content_documents WHERE id = ?').bind(createdId).first<{ created_by: string; updated_by: string; updated_at: string }>()
    assert.equal(createdRow?.created_by, 'qa-owner')
    assert.equal(createdRow?.updated_by, 'qa-owner')
    const readCreated = (await byId(createdId))[0]!
    assert.equal(readCreated.answer_author, 'QA Owner')
    assert.match(readCreated.answer_date!, /^\d{4}-\d{2}-\d{2}T/)
    const changed = await mutate(`/${createdId}`, 'PATCH', { answer: 'An attorney answers.', page_path: '/pricing', updated_by: 'spoofed-user' })
    assert.equal(changed.status, 200)
    const readChanged = (await byId(createdId))[0]!
    assert.equal(readChanged.answer, 'An attorney answers.')
    assert.equal(readChanged.answer_author, 'QA Owner')
    assert.notEqual(readChanged.answer_date, readCreated.answer_date)
    const beforeRepeat = await db.prepare('SELECT updated_at FROM content_documents WHERE id = ?').bind(createdId).first('updated_at')
    const repeat = await mutate(`/${createdId}`, 'PATCH', { answer: 'An attorney answers.', page_path: '/pricing' })
    assert.equal(repeat.status, 200)
    assert.deepEqual(await repeat.json(), { updated: false, qa_id: createdId })
    assert.equal(await db.prepare('SELECT updated_at FROM content_documents WHERE id = ?').bind(createdId).first('updated_at'), beforeRepeat)
    const receipts = await db.prepare("SELECT actor_user_id, payload_json FROM activity_entries WHERE event_name = 'content.updated' AND json_extract(payload_json, '$.entityId') = ? ORDER BY occurred_at").bind(createdId).all<{ actor_user_id: string; payload_json: string }>()
    assert.equal(receipts.results.length, 2)
    assert.ok(receipts.results.every(entry => entry.actor_user_id === 'qa-owner'))
    assert.deepEqual(JSON.parse(receipts.results[1]!.payload_json).metadata.changed_fields, ['answer'])
    assert.deepEqual(JSON.parse(receipts.results[0]!.payload_json).afterState, { updated_at: createdRow!.updated_at, status: 'published' })
    assert.deepEqual(JSON.parse(receipts.results[1]!.payload_json).afterState, { updated_at: readChanged.updated_at, status: 'published' })
    const hidden = await mutate(`/${createdId}`, 'PATCH', { status: 'hidden', page_path: '/pricing' })
    assert.equal(hidden.status, 200)
    const hiddenRow = (await byId(createdId))[0]!
    assert.equal(hiddenRow.status, 'hidden')
    const statusReceipt = await db.prepare("SELECT payload_json FROM activity_entries WHERE event_name = 'content.updated' AND json_extract(payload_json, '$.entityId') = ? ORDER BY occurred_at DESC, id DESC LIMIT 1").bind(createdId).first<string>('payload_json')
    const statusPayload = JSON.parse(statusReceipt!)
    assert.deepEqual(statusPayload.metadata.changed_fields, ['status'])
    assert.deepEqual(statusPayload.afterState, { updated_at: hiddenRow.updated_at, status: 'hidden' })
    const order = [{ id: pricingId, sort_order: 10 }, { id: createdId, sort_order: 11 }]
    const beforeOrder = await listQa(db, ORG, null, false, '/pricing')
    const reordered = await mutate('/reorder', 'POST', { page_path: '/pricing', updates: order, updated_by: 'spoofed-user' })
    assert.equal(reordered.status, 200)
    assert.deepEqual(await reordered.json(), { updated: 2 })
    const ordered = await listQa(db, ORG, null, false, '/pricing')
    assert.deepEqual(ordered.map(row => ({ id: row.id, sort_order: row.sort_order })), order)
    for (const row of ordered) {
      assert.equal(await db.prepare('SELECT updated_by FROM content_documents WHERE id = ?').bind(row.id).first('updated_by'), 'qa-owner')
      const previous = beforeOrder.find(item => item.id === row.id)!
      assert.notEqual(row.updated_at, previous.updated_at)
      const receipt = JSON.parse((await db.prepare("SELECT payload_json FROM activity_entries WHERE event_name='content.updated' AND json_extract(payload_json,'$.entityId')=? ORDER BY occurred_at DESC,id DESC LIMIT 1").bind(row.id).first<string>('payload_json'))!)
      assert.deepEqual(receipt.metadata.changed_fields, ['sort_order'])
      assert.deepEqual(receipt.beforeState, { updated_at: previous.updated_at, status: previous.status, sort_order: previous.sort_order })
      assert.deepEqual(receipt.afterState, { updated_at: row.updated_at, status: row.status, sort_order: row.sort_order })
    }
    const auditCount = () => db.prepare("SELECT count(*) FROM activity_entries WHERE organization_id=? AND event_name='content.updated'").bind(ORG).first<number>('count(*)')
    const afterOrderAuditCount = await auditCount()
    const repeatOrder = await mutate('/reorder', 'POST', { page_path: '/pricing', updates: order })
    assert.equal(repeatOrder.status, 200)
    assert.deepEqual(await repeatOrder.json(), { updated: 0 })
    assert.deepEqual(await listQa(db, ORG, null, false, '/pricing'), ordered)
    assert.equal(await auditCount(), afterOrderAuditCount)
    const mcpOrder = await handleQaTools({ toolName: 'reorder_qa', args: { page_path: '/pricing', updates: [{ id: pricingId, sort_order: 12 }] },
      organization: { db, env, organizationId: ORG, userId: 'qa-owner', role: 'owner', isPlatformAdmin: false, scopes: ['tenant'],
        membership: { id: 'qa-member', organizationId: ORG, userId: 'qa-owner', role: 'owner' } },
    } as McpExecutorContext)
    assert.deepEqual(mcpOrder, { updated: 1 })
    assert.equal((await byId(pricingId))[0]!.sort_order, 12)
    const mcpActor = await db.prepare("SELECT actor_user_id FROM activity_entries WHERE event_name='content.updated' AND json_extract(payload_json,'$.entityId')=? ORDER BY occurred_at DESC,id DESC LIMIT 1").bind(pricingId).first('actor_user_id')
    assert.equal(mcpActor, 'qa-owner')
    await db.prepare("INSERT INTO business_locations (id,organization_id,slug,title,timezone) VALUES ('qa-office',?,'office','Office','Asia/Bangkok')").bind(ORG).run()
    const locationQa = await createQa(db, { organizationId: ORG, locationId: 'qa-office' }, { question: 'Where is the office?', sort_order: 3 }, null)
    const locationOrder = await app.request(Object.assign(new Request(`https://proof.example/api/editor/organizations/${ORG}/locations/qa-office/qa/reorder`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ updates: [{ id: locationQa.data.id, sort_order: 0 }], updated_by: 'spoofed-user' }),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(locationOrder.status, 200)
    assert.deepEqual(await locationOrder.json(), { updated: 1 })
    assert.equal((await listQa(db, ORG, 'qa-office'))[0]?.sort_order, 0)
    assert.equal(await db.prepare('SELECT updated_by FROM content_documents WHERE id=?').bind(locationQa.data.id).first('updated_by'), 'qa-owner')
    const locationActor = await db.prepare("SELECT actor_user_id FROM activity_entries WHERE location_id='qa-office' AND event_name='content.updated' ORDER BY occurred_at DESC,id DESC LIMIT 1").first('actor_user_id')
    assert.equal(locationActor, 'qa-owner')
  } finally {
    await runtime.dispose()
  }
})

test('media metadata is updated only within its organization', async () => {
  const { runtime, db } = await boot()
  try {
    await db.prepare(`INSERT INTO media_assets (id, organization_id, kind, provider, source, public_url, mime_type, alt_text, status, created_at, updated_at)
      VALUES ('asset-1', ?, 'image', 'cloudflare_images', 'uploaded', 'https://imagedelivery.net/acct/asset-1/public', 'image/png', 'Blawby crab', 'active', ?, ?)`)
      .bind(ORG, NOW, NOW).run()

    assert.equal(await updateMediaAssetMetadata(db, 'asset-1', OTHER_ORG, { alt_text: 'stolen' }), false)
    assert.equal(await updateMediaAssetMetadata(db, 'asset-1', ORG, { alt_text: 'Blawby crab' }), true)
    assert.equal((await getMediaAsset(db, 'asset-1', ORG))?.alt_text, 'Blawby crab')
  } finally {
    await runtime.dispose()
  }
})


test('authored Q&A validation is shared and mixed imported reorders are atomic', async () => {
  const { runtime, db } = await boot()
  const scope = { organizationId: ORG, locationId: null, pagePath: '/pricing' }
  try {
    const authored = await createQa(db, scope, { question: '  Authored question  ', answer: '  Original answer  ', sort_order: 4 }, null)
    const secondAuthored = await createQa(db, scope, { question: 'Second authored question', sort_order: 9 }, null)
    const imported = await createQa(db, scope, { question: 'Imported fixture', sort_order: 7 }, null)
    await db.prepare("UPDATE content_documents SET source = 'import' WHERE id = ?").bind(imported.data.id).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('qa-locale-ja', ?, 'ja', 0, 'published')").bind(ORG).run()
    await createContentDocumentWithBlocks(db, {
      id: 'qa-translation', rowRole: 'representation', rootId: authored.data.id, kind: 'qa', locale: 'ja',
      organizationId: ORG, title: 'Translated question', summary: 'Translated answer',
    }, [])
    const before = await listQa(db, ORG, null, false, '/pricing')
    assert.equal(before.find(row => row.id === authored.data.id)?.question, 'Authored question')
    for (const [input, expected] of [
      [{ question: '' }, /question required/],
      [{ question: 'q'.repeat(501) }, /500 characters/],
      [{ sort_order: '3' }, /sort_order must be an integer/],
      [{ is_owner_answer: 1 }, /is_owner_answer must be a boolean/],
      [{ answer: 123 }, /answer must be a string or null/],
      [{ status: 'draft' }, /Invalid Q&A status/],
    ] as const) {
      await assert.rejects(createQa(db, scope, { question: 'Valid', ...input }, null), expected)
      await assert.rejects(updateQa(db, scope, authored.data.id, input, null), expected)
    }
    await assert.rejects(reorderQa(db, scope, [{ id: authored.data.id, sort_order: 0 }, { id: imported.data.id, sort_order: 1 }], null), /outside the requested scope/)
    assert.deepEqual(await listQa(db, ORG, null, false, '/pricing'), before)
    // Refuse one row of a real multi-row reorder: the other row and its audit must roll back too.
    const beforeReorderAudits = await db.prepare("SELECT count(*) FROM activity_entries WHERE organization_id=? AND event_name='content.updated'").bind(ORG).first('count(*)')
    await db.prepare("CREATE TRIGGER skip_qa_reorder BEFORE UPDATE OF sort_order ON content_documents WHEN OLD.kind = 'qa' AND OLD.sort_order=4 BEGIN SELECT RAISE(IGNORE); END").run()
    try {
      await assert.rejects(reorderQa(db, scope, [{ id: authored.data.id, sort_order: 0 }, { id: secondAuthored.data.id, sort_order: 1 }], null),
        { status: 409, statusText: 'Q&A reorder changed concurrently. Reload and try again.' })
      assert.deepEqual(await listQa(db, ORG, null, false, '/pricing'), before)
      assert.equal(await db.prepare("SELECT count(*) FROM activity_entries WHERE organization_id=? AND event_name='content.updated'").bind(ORG).first('count(*)'), beforeReorderAudits)
    } finally {
      await db.prepare('DROP TRIGGER skip_qa_reorder').run()
    }

    await assert.rejects(updateQa(db, scope, imported.data.id, { answer: 'Overwrite' }, null), /Q&A not found/)
    assert.equal((await deleteQa(db, scope, imported.data.id)).status, 404)
    await assert.rejects(createQa(db, { ...scope, locationId: 'foreign-location', pagePath: null }, { question: 'Wrong tenant' }, null), /Q&A scope not found/)
    await assert.rejects(createQa(db, { ...scope, locationId: 'foreign-location' }, { question: 'Ambiguous scope' }, null), /not both/)
    await updateQa(db, scope, authored.data.id, { answer: null, is_owner_answer: false }, null)
    const changed = (await listQa(db, ORG, null, false, '/pricing')).find(row => row.id === authored.data.id)
    assert.equal(changed?.answer, null)
    assert.equal(changed?.is_owner_answer, 0)
    assert.equal(changed?.question, 'Authored question')
    assert.equal((await listQa(db, ORG, null, false, '/pricing', 'ja'))[0]?.answer, 'Translated answer')
    await deleteQa(db, scope, authored.data.id)
    assert.equal(await db.prepare('SELECT count(*) n FROM content_documents WHERE id = ? OR root_id = ?').bind(authored.data.id, authored.data.id).first('n'), 0)
    assert.equal((await listQa(db, ORG, null, false, '/pricing'))[0]?.source, 'import')
  } finally { await runtime.dispose() }
})


test('location edits record exact changed facts and do not manufacture an edit for unchanged input', async () => {
  const { runtime, db } = await boot()
  try {
    const actor = 'location-editor'
    await db.prepare("INSERT INTO user (id, name, email, emailVerified) VALUES (?, 'Editor', 'location-editor@proof.example', 1)").bind(actor).run()
    await db.prepare("UPDATE organization SET onboarding_status = 'active' WHERE id = ?").bind(ORG).run()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), DB: db, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://blawby.test' } as CloudflareEnv
    const created = await createLocation(env, db, ORG, { title: 'Office', timezone: 'Asia/Bangkok' }, actor)
    assert.equal(created.status, 201)
    const id = (created.data as { location: { id: string } }).location.id
    const original = await getLocation(db, ORG, id)
    assert.ok(original)
    const changed = await updateLocation(db, ORG, id, { phone: '+66812345678', updated_at: original.updated_at }, actor, env)
    assert.equal(changed.status, 200)
    const read = await getLocation(db, ORG, id)
    assert.equal(read!.phone, '+66812345678')
    const entries = async () => (await db.prepare("SELECT actor_user_id, payload_json FROM activity_entries WHERE event_name = 'location.updated' AND json_extract(payload_json, '$.entityId') = ?")
      .bind(id).all<{ actor_user_id: string; payload_json: string }>()).results
    const receipts = await entries()
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0]!.actor_user_id, actor)
    assert.deepEqual(JSON.parse(receipts[0]!.payload_json).metadata.changed_fields, ['phone'])
    const repeat = await updateLocation(db, ORG, id, { phone: '+66812345678', updated_at: read!.updated_at }, actor, env)
    assert.equal(repeat.status, 200)
    assert.equal((await getLocation(db, ORG, id))!.updated_at, read!.updated_at)
    assert.deepEqual(await entries(), receipts)
    const stale = await updateLocation(db, ORG, id, { phone: '+66812345679', updated_at: original.updated_at }, actor, env)
    assert.equal(stale.status, 409)
    assert.equal((await getLocation(db, ORG, id))!.phone, '+66812345678')
  } finally { await runtime.dispose() }
})

test('a location with records that outlive it is not deleted, and the refusal says why in plain words', async () => {
  const { runtime, db } = await boot()
  try {
    const password = 'LocalLocationDelete123!'
    await db.batch([
      db.prepare("INSERT INTO user (id, name, email, emailVerified) VALUES ('owner', 'Owner', 'owner@proof.example', 1)"),
      db.prepare("INSERT INTO member (id, organizationId, userId, role) VALUES ('owner-member', ?, 'owner', 'owner')").bind(ORG),
      db.prepare("INSERT INTO account (id, accountId, providerId, userId, password) VALUES ('owner-credential', 'owner', 'credential', 'owner', ?)").bind(await hashPassword(password)),
      ...['tables', 'home', 'removed-home', 'shop', 'enquiries', 'checkout', 'free', 'other'].map(id =>
        db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, updated_at) VALUES (?, ?, ?, ?, 'active', 'Asia/Bangkok', ?)").bind(id, ORG, id, id, NOW)),
      ...[['table', 'table'], ['cabin', 'stay'], ['old-cabin', 'stay']].flatMap(([id, kind]) => [
        db.prepare('INSERT INTO products (kind, id, organization_id, name, slug, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(kind, id, ORG, id, id, 'owner', 'owner'),
        db.prepare("INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES (?, ?, ?, 'One', 'owner', 'owner')").bind(`${id}-one`, ORG, id),
      ]),
      db.prepare("INSERT INTO product_booking_configs (product_id, organization_id, unit, scheduling_mode, duration_minutes, default_capacity, created_by, updated_by) VALUES ('table', ?, 'slot', 'business', 120, 4, 'owner', 'owner')").bind(ORG),
      ...['tables', 'free'].map(location => db.prepare("INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES (?, 'table', ?, 'owner', 'owner')").bind(ORG, location)),
      ...[['cabin', 'home'], ['old-cabin', 'removed-home']].flatMap(([product, location]) => [
        db.prepare("INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES (?, ?, ?, 'owner', 'owner')").bind(ORG, product, location),
        db.prepare("INSERT INTO product_stay_configs (organization_id, product_id, location_id, created_by, updated_by) VALUES (?, ?, ?, 'owner', 'owner')").bind(ORG, product, location),
      ]),
      db.prepare("UPDATE products SET removed_at = ? WHERE id = 'old-cabin'").bind(NOW),
    ])
    await db.batch([
      // The free location's sessions have no bookings, and one made from its hours was moved to another location.
      db.prepare("INSERT INTO product_availability_rules (id, organization_id, product_id, location_id, timezone, weekday, start_time, created_by, updated_by) VALUES ('free-rule', ?, 'table', 'free', 'Asia/Bangkok', 1, '18:00', 'owner', 'owner')").bind(ORG),
      ...[['tables-session', 'tables', null], ['free-session', 'free', 'free-rule'], ['moved-session', 'other', 'free-rule']].map(([id, location, rule]) =>
        db.prepare(`INSERT INTO product_sessions (id, organization_id, product_id, location_id, availability_rule_id, timezone, starts_at, ends_at, capacity, created_by, updated_by)
          VALUES (?, ?, 'table', ?, ?, 'Asia/Bangkok', '2027-01-04T11:00:00.000Z', '2027-01-04T13:00:00.000Z', 4, 'owner', 'owner')`).bind(id, ORG, location, rule)),
      db.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, product_session_id, location_id, starts_at, ends_at, timezone, party_size, status, policy_json)
        VALUES ('party', ?, 'table', 'table-one', 'tables-session', 'tables', '2027-01-04T11:00:00.000Z', '2027-01-04T13:00:00.000Z', 'Asia/Bangkok', 2, 'confirmed', '{}')`).bind(ORG),
      db.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, location_id, starts_at, ends_at, timezone, party_size, status, policy_json, total_minor, currency)
        VALUES ('old-stay', ?, 'old-cabin', 'old-cabin-one', 'removed-home', '2026-01-04', '2026-01-06', 'Asia/Bangkok', 2, 'confirmed', '{}', 1000, 'THB')`).bind(ORG),
      db.prepare(`INSERT INTO orders (id, organization_id, number, location_id, status, delivery_method, currency, subtotal_amount, created_at, updated_at)
        VALUES ('order', ?, 1001, 'shop', 'pending', 'pickup', 'THB', 1000, ?, ?)`).bind(ORG, NOW, NOW),
      db.prepare("INSERT INTO conversations (id, organization_id, kind, location_id, payload_json, last_message_at) VALUES ('enquiry', ?, 'contact', 'enquiries', ?, ?)").bind(ORG, JSON.stringify({ guest: { name: 'Ana', email: 'ana@proof.example', phone: null } }), NOW),
      db.prepare("INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, created_at, updated_at) VALUES ('paying', ?, 'acct_proof', 0, 'booking', 'THB', 1000, '{}', ?, ?)").bind(ORG, NOW, NOW),
      db.prepare(`INSERT INTO payment_checkout_holds (id, organization_id, location_id, product_id, timezone, payment_id, quantity, amount, currency, starts_at, ends_at, expires_at, created_at)
        VALUES ('hold', ?, 'checkout', 'cabin', 'Asia/Bangkok', 'paying', 1, 1000, 'THB', '2027-01-04', '2027-01-06', '2999-01-01T00:00:00.000Z', ?)`).bind(ORG, NOW),
      db.prepare("INSERT INTO content_documents (id, organization_id, location_id, kind, row_role, locale, title, slug, visibility, status, published_at, updated_at) VALUES ('post', ?, 'free', 'social_post', 'root', 'en', 'Post', 'post', 'listed', 'published', ?, ?)").bind(ORG, NOW, NOW),
      db.prepare(`INSERT INTO post_publications (id, organization_id, post_id, channel, provider_app_id, provider_subject_id, provider_target_id, provider_post_id, state, published_at, payload_hash)
        VALUES ('receipt', ?, 'post', 'facebook', 'app', 'subject', 'page', 'page_post', 'published', ?, 'hash')`).bind(ORG, NOW),
    ])
    const env = {
      ...await runtime.getBindings<CloudflareEnv>(), DB: db, EVENTS: captureEvents().binding, BETTER_AUTH_SECRET: 'local-location-delete-secret-long-enough-for-auth',
      BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_local_location_delete_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    } as CloudflareEnv
    const login = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password }, asResponse: true })
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const app = new H3()
    app.delete('/api/organizations/:organization_id/locations/:location_id', deleteLocationRoute)
    app.get('/api/dashboard/catalog', catalogRoute)
    const request = (path: string, method = 'GET', language = 'en') => app.request(Object.assign(new Request(`https://proof.example${path}`, { method, headers: { cookie, origin: 'https://proof.example', 'accept-language': language } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const listed = async () => {
      const response = await request(locationsScreenEndpoint(ORG, 'index'))
      assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text())
      const document = await response.json() as CatalogScreenDocument
      return [...document.rows, ...document.cards ?? []].map(row => row.label).sort()
    }
    const before = await listed()
    const kept = 'To hide it from your website, set its status to Draft.'
    const answers: Record<string, unknown> = {}
    for (const id of ['tables', 'removed-home', 'home', 'shop', 'enquiries', 'checkout']) {
      const response = await request(`/api/organizations/${ORG}/locations/${id}`, 'DELETE')
      answers[id] = [response.status, await response.json()]
    }
    assert.deepEqual(answers, {
      tables: [409, { error: `This location has bookings, which stay on record, so it can’t be deleted. ${kept}`, code: 'LOCATION_HAS_BOOKINGS' }],
      'removed-home': [409, { error: `This location has bookings, which stay on record, so it can’t be deleted. ${kept}`, code: 'LOCATION_HAS_BOOKINGS' }],
      home: [409, { error: 'This location has a place to stay. Remove the place to stay first.', code: 'LOCATION_HAS_HOME' }],
      shop: [409, { error: `This location has orders, which stay on record, so it can’t be deleted. ${kept}`, code: 'LOCATION_HAS_ORDERS' }],
      enquiries: [409, { error: `This location has conversations in Messages, so it can’t be deleted. ${kept}`, code: 'LOCATION_HAS_CONVERSATIONS' }],
      checkout: [409, { error: 'Someone is paying for a booking at this location. Try again when they have finished.', code: 'LOCATION_HAS_CHECKOUT' }],
    })
    assert.deepEqual(await listed(), before)
    const german = await request(`/api/organizations/${ORG}/locations/home`, 'DELETE', 'de')
    assert.match((await german.json() as { error: string }).error, /^An diesem Standort gibt es eine Unterkunft/)
    // Cancelling a booking keeps its record, so the location is still refused.
    await db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = 'party'").run()
    assert.equal((await request(`/api/organizations/${ORG}/locations/tables`, 'DELETE')).status, 409)
    // Hours, unbooked sessions and posts go with the location; the session moved elsewhere and the record of the Facebook post stay.
    const deleted = await request(`/api/organizations/${ORG}/locations/free`, 'DELETE')
    assert.equal(deleted.status, 200, deleted.status === 200 ? undefined : await deleted.text())
    assert.deepEqual(await listed(), before.filter(label => label !== 'free'))
    assert.deepEqual((await db.prepare("SELECT id, availability_rule_id FROM product_sessions WHERE id IN ('free-session', 'moved-session')").all()).results, [{ id: 'moved-session', availability_rule_id: null }])
    assert.deepEqual(await db.prepare("SELECT post_id, state FROM post_publications WHERE id = 'receipt'").first(), { post_id: null, state: 'published' })
  } finally { await runtime.dispose() }
})
