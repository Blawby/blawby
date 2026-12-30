import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { linkGuestIdentitiesByVerifiedEmail, prepareGuestIdentityLink } from '../../server/utils/guest-accounts.ts'
import { executeBatch } from '../../server/db/index.ts'
import { H3Event } from 'h3'
import { dashboardSessionUserQuery } from '../../server/utils/auth.ts'
import { prepareAccountBookingScreen } from '../../server/utils/account-booking-screen.ts'
import { appendMessage } from '../../server/domain/conversations.ts'
import { applySchema } from './support/schema.ts'

const NOW = '2026-10-06T00:00:00.000Z'

test('a verified account gathers the guest identities that used only its email, and nothing else', { timeout: 120000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'guest-accounts-proof', compatibilityDate: '2024-11-01', manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1' } } } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare("INSERT INTO organization(id,name,slug,subdomain,status, default_currency, timezone) VALUES('pottery','Pottery','pottery','pottery','active', 'USD', 'UTC'),('kikuzuki','Kikuzuki','kikuzuki','kikuzuki','active', 'USD', 'UTC')").run()
    const users: Array<[string, string, number, number]> = [
      ['jane', 'Jane@Example.com', 1, 0], ['unverified', 'sam@example.com', 0, 0],
      ['guest-pottery', 'anon-1@customers.blawby.test', 0, 1], ['guest-kikuzuki', 'anon-2@customers.blawby.test', 0, 1],
      ['guest-shared', 'anon-3@customers.blawby.test', 0, 1], ['guest-sam', 'anon-4@customers.blawby.test', 0, 1],
    ]
    for (const [id, email, verified, anonymous] of users) await db.prepare('INSERT INTO user(id,name,email,"emailVerified","isAnonymous") VALUES(?,?,?,?,?)').bind(id, id, email, verified, anonymous).run()
    const request = (id: string, organization: string, user: string, email: string, kind = 'booking') => db.batch([
      db.prepare('INSERT INTO conversations (id,kind,organization_id,user_id,payload_json,last_message_at,created_at) VALUES (?,?,?,?,?,?,?)')
        .bind(id, kind, organization, user, JSON.stringify({ guest: { name: 'Jane', email, phone: null } }), NOW, NOW),
      db.prepare("INSERT INTO conversation_participants (conversation_id,organization_id,user_id,role,created_at) VALUES (?,?,?,'guest',?)")
        .bind(id, organization, user, NOW),
    ])
    await request('pottery-booking', 'pottery', 'guest-pottery', 'jane@example.com')
    await request('pottery-question', 'pottery', 'guest-pottery', 'JANE@example.com', 'contact')
    await request('kikuzuki-booking', 'kikuzuki', 'guest-kikuzuki', 'jane@example.com')
    // One browser booked for Jane and for someone else: whose it is cannot be told from the inbox.
    await request('shared-jane', 'pottery', 'guest-shared', 'jane@example.com')
    await request('shared-alex', 'pottery', 'guest-shared', 'alex@example.com')
    await request('sam-booking', 'kikuzuki', 'guest-sam', 'sam@example.com')
    // What the guest identity wrote, and how far it read, is the account's after the link.
    const written = await appendMessage(db as never, { conversationId: 'pottery-question', authorKind: 'guest', authorUserId: 'guest-pottery', channel: 'web', body: 'Hello' })
    await appendMessage(db as never, { conversationId: 'pottery-question', authorKind: 'member', authorUserId: null, body: 'Hi Jane' })
    await db.prepare("INSERT INTO user_notification_preferences(user_id,category,email_enabled,whatsapp_enabled,push_enabled,updated_at) VALUES('guest-pottery','product_news',0,1,1,?)").bind(NOW).run()

    // The account page links in the session's own batch, the account as SQL: only a verified email of a named account counts.
    const signInAs = async (id: string) => {
      const link = prepareGuestIdentityLink({ query: '(SELECT id FROM user WHERE id = ?)', params: [id] })
      await link.finish(db as never, id, await executeBatch(db as never, link.queries), [])
    }
    await signInAs('unverified')
    await signInAs('guest-sam')
    await signInAs('jane')

    const owners = Object.fromEntries((await db.prepare('SELECT id, user_id FROM conversations ORDER BY id').all<{ id: string; user_id: string }>()).results.map(row => [row.id, row.user_id]))
    assert.deepEqual(owners, {
      'kikuzuki-booking': 'jane', 'pottery-booking': 'jane', 'pottery-question': 'jane',
      'sam-booking': 'guest-sam', 'shared-alex': 'guest-shared', 'shared-jane': 'guest-shared',
    })
    assert.equal(await db.prepare('SELECT author_user_id FROM messages WHERE id = ?').bind(written.id).first('author_user_id'), 'jane')
    assert.deepEqual(await db.prepare("SELECT user_id, role, last_read_message_id FROM conversation_participants WHERE conversation_id = 'pottery-question'").all().then(result => result.results), [{ user_id: 'jane', role: 'guest', last_read_message_id: written.id }])
    // The guest identity's opt-out is Jane's now too.
    assert.deepEqual(await db.prepare("SELECT user_id, email_enabled FROM user_notification_preferences WHERE category='product_news'").all().then(result => result.results), [{ user_id: 'jane', email_enabled: 0 }])

    // A second sign-in finds nothing left to move.
    await linkGuestIdentitiesByVerifiedEmail(db as never, { id: 'jane', email: 'jane@example.com', emailVerified: true, isAnonymous: false })
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM conversations WHERE user_id='jane'").first<{ n: number }>())!.n, 3)
  } finally {
    await runtime.dispose()
  }
})

test('a session that names nobody claims nothing and reads no reservation', { timeout: 120000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'guest-accounts-null-session', compatibilityDate: '2024-11-01', manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1' } } } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare("INSERT INTO organization(id,name,slug,subdomain,status,default_currency,timezone) VALUES('pottery','Pottery','pottery','pottery','active','USD','UTC')").run()
    await db.prepare('INSERT INTO user(id,name,email,"emailVerified","isAnonymous") VALUES(\'jane\',\'Jane\',\'jane@example.com\',1,0)').run()
    await db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','home','pottery','Garden house','garden-house','jane','jane')").run()
    await db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('night','pottery','home','Night','jane','jane')").run()
    // A guest booking nobody holds yet, made with the verified account's email.
    await db.prepare(`INSERT INTO bookings(id,organization_id,user_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,currency)
      VALUES('stay','pottery',NULL,'home','night','2099-11-05','2099-11-08','UTC',2,2,0,0,'confirmed','{}',90000,'USD')`).run()
    await db.prepare("INSERT INTO conversations(id,kind,organization_id,user_id,booking_id,payload_json,last_message_at,created_at) VALUES('stay-thread','booking','pottery',NULL,'stay',?,?,?)")
      .bind(JSON.stringify({ guest: { name: 'Jane', email: 'Jane@Example.com', phone: null } }), NOW, NOW).run()
    // Jane's session has lapsed; another token names no session at all.
    await db.prepare("INSERT INTO session(id,token,userId,expiresAt) VALUES('lapsed','lapsed-token','jane',unixepoch()-60),('live','live-token','jane',unixepoch()+3600)").run()
    const holders = async () => ({
      conversations: (await db.prepare('SELECT id, user_id FROM conversations ORDER BY id').all()).results,
      bookings: (await db.prepare('SELECT id, user_id FROM bookings ORDER BY id').all()).results,
      participants: (await db.prepare('SELECT conversation_id, user_id, role FROM conversation_participants ORDER BY conversation_id, user_id').all()).results,
    })
    const nobody = { conversations: [{ id: 'stay-thread', user_id: null }], bookings: [{ id: 'stay', user_id: null }], participants: [] }
    const event = new H3Event(Object.assign(new Request('https://account.proof.example/api/account/screen'), { runtime: { cloudflare: { env: { DB: db } } } }))
    const jane = { id: 'jane', email: 'jane@example.com', emailVerified: true, isAnonymous: false }
    const read = (token: string) => {
      const plan = prepareAccountBookingScreen(event as never, dashboardSessionUserQuery(token), 'stay-thread')
      return executeBatch(db as never, plan.queries).then(rows => ({ plan, rows }))
    }

    for (const token of ['unknown-token', 'lapsed-token']) {
      const { plan, rows } = await read(token)
      assert.deepEqual(await holders(), nobody, token)
      // Even read as Jane, those rows hold no reservation of hers.
      await assert.rejects(plan.read(jane, rows), (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 404, token)
    }

    // The same batch under Jane's live session claims the booking, so the two above prove a session that names nobody, not a claim that never runs.
    await read('live-token')
    assert.deepEqual(await holders(), {
      conversations: [{ id: 'stay-thread', user_id: 'jane' }], bookings: [{ id: 'stay', user_id: 'jane' }],
      participants: [{ conversation_id: 'stay-thread', user_id: 'jane', role: 'guest' }],
    })
  } finally {
    await runtime.dispose()
  }
})
