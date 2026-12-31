import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { executeBatch } from '../../server/db/index.ts'
import { requestInsertQueries, threadPayloadForGuest } from '../../server/domain/requests.ts'
import { appendMessage, markConversationRead, markConversationUnread, type ConversationRow } from '../../server/domain/conversations.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { planTemplateMessages, sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { getTask, listTasks, parseTaskListQuery, taskViewer, updateTask, type TaskViewer } from '../../server/domain/tasks.ts'
import { guestThreadMessagingContext, type MessageTemplateRow } from '../../server/domain/guest-messaging.ts'
import { receiveGuestEmail } from '../../server/domain/guest-threads/inbound-email.ts'
import { claimSessionCapacity } from '../../server/utils/availability.ts'
import { buildReplyToAddress, parseReplyToAddress } from '../../server/utils/reply-address.ts'
import { loadConversationPage } from '../../server/domain/conversation-history.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { archiveConversation, conversationTaskQueries, listConversations, prepareUnreadMailboxes, readGuestInbox, readWorkspaceInbox, unreadBadge } from '../../server/domain/guest-threads/repository.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { joinedMemberPrincipal, listOrganizationNotificationMembers, withViewer } from '../../server/utils/member-access.ts'
import { captureEvents } from './support/events.ts'
import { applySchema } from './support/schema.ts'

// Unread is one statement (conversations.ts unreadSql): a message from someone
// else newer than the person's read position. Every surface reads it: the list
// rows, the Unread filter, the filter counts and the app badge, for a guest's
// conversation and the team's alike.

const ORG = 'org', OWNER = 'owner', CLEANER = 'cleaner', GUEST = 'guest', ADMIN = 'admin', SUCCESSOR = 'successor'
const NOW = '2026-11-01T00:00:00.000Z'

async function mailboxes(db: D1Database, userId: string) {
  const plan = prepareUnreadMailboxes()
  const viewer = { query: 'SELECT ? AS user_id', params: [userId] }
  return plan.read(await executeBatch(db, plan.queries.map(query => withViewer(viewer, query))))
}

test('unread is a message from someone else after your read position, the same count everywhere, for guest and team conversations alike', { timeout: 120_000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'conversation-unread-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'conversation-unread-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.batch([
      `INSERT INTO organization (id,name,slug,default_currency,timezone) VALUES ('${ORG}','Proof','proof','USD','UTC')`,
      ...[[OWNER, 'Owner'], [CLEANER, 'Cleaner'], [GUEST, 'Guest'], [ADMIN, 'Admin'], [SUCCESSOR, 'Successor']].map(([id, name]) => `INSERT INTO user (id,name,email,emailVerified) VALUES ('${id}','${name}','${id}@proof.example',1)`),
      `INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES ('m-owner','${ORG}','${OWNER}','owner',0), ('m-cleaner','${ORG}','${CLEANER}','member',0), ('m-admin','${ORG}','${ADMIN}','admin',0), ('m-successor','${ORG}','${SUCCESSOR}','member',0)`,
      `INSERT INTO business_locations (id,organization_id,slug,title,timezone) VALUES ('loc','${ORG}','loc','Studio','UTC')`,
      `INSERT INTO products (kind,id,organization_id,name,slug,created_by,updated_by) VALUES ('experience','class','${ORG}','Class','class','${OWNER}','${OWNER}')`,
      `INSERT INTO product_variants (id,organization_id,product_id,name,created_by,updated_by) VALUES ('seat','${ORG}','class','Seat','${OWNER}','${OWNER}')`,
      `INSERT INTO product_booking_configs (product_id,organization_id,unit,duration_minutes,default_capacity,scheduling_mode,assigned_member_id,created_by,updated_by) VALUES ('class','${ORG}','slot',60,4,'business','m-owner','${OWNER}','${OWNER}')`,
      `INSERT INTO product_sessions (id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES ('session','${ORG}','class','loc','UTC','2099-01-01T10:00:00.000Z','2099-01-01T11:00:00.000Z',4,'scheduled','${OWNER}','${OWNER}')`,
      `INSERT INTO bookings (id,organization_id,product_id,product_session_id,product_variant_id,location_id,starts_at,ends_at,timezone,user_id,party_size,policy_json,status,created_at,updated_at)
        SELECT 'booking','${ORG}','class',id,'seat',location_id,starts_at,ends_at,timezone,'${GUEST}',1,'{"advance_notice_minutes":null,"party_size_min":null,"party_size_max":null,"minimum_guest_age":null,"accessibility_contact_required":false,"payment":null,"cancellation":null}','confirmed','${NOW}','${NOW}' FROM product_sessions WHERE id = 'session'`,
    ].map(statement => db.prepare(statement)))
    const guestUnread = async (userId: string) => {
      const inbox = await readGuestInbox(db, { userId, mailbox: 'current' })
      const unread = inbox.threads.filter(row => row.unread).length
      assert.equal(inbox.has_unread, unread > 0, 'the dot is the rows marked unread')
      assert.deepEqual(await mailboxes(db, userId), { account_has_unread: unread > 0, organizations: [], badge_count: unread })
      return unread
    }
    /** Every surface's reading of one person's unread state, which must agree. */
    const surfaces = async (userId: string) => {
      const rows = await listConversations(db, ORG, { userId, mailbox: 'current' })
      const filtered = await listConversations(db, ORG, { userId, mailbox: 'current', unreadOnly: true })
      const inbox = await readWorkspaceInbox(db, ORG, { userId, mailbox: 'current' })
      const badge = await unreadBadge(db, userId)
      const unread = rows.filter(row => row.unread).map(row => row.id)
      assert.deepEqual(filtered.map(row => row.id), unread, 'the Unread filter is the rows marked unread')
      assert.deepEqual(inbox.threads.filter(row => row.unread).map(row => row.id), unread, 'the inbox response lists the same rows')
      assert.equal(inbox.has_unread, unread.length > 0, 'the dot is the rows marked unread')
      assert.equal(badge, unread.length, 'the app badge counts the same rows')
      assert.deepEqual(await mailboxes(db, userId), {
        account_has_unread: false, organizations: [{ organization_id: ORG, has_unread: unread.length > 0 }], badge_count: badge,
      })
      return unread.sort()
    }

    // A booking's opening message is Blawby's, written as the guest booked: unread to the business until opened, never to the guest.
    await db.batch(requestInsertQueries({ id: 'booking-conversation', kind: 'booking', organization_id: ORG, location_id: 'loc', booking_id: 'booking', user_id: GUEST,
      payload: threadPayloadForGuest({ name: 'Guest', email: 'guest@proof.example' }), created_at: NOW }, undefined, { opening: 'Class for 1 on Jan 1', note: null })
      .map(write => db.prepare(write.query).bind(...write.params)))
    const opening = (await db.prepare("SELECT id FROM messages WHERE conversation_id = 'booking-conversation' AND event_name = 'thread.opening'").first<string>('id'))!
    assert.deepEqual(await surfaces(OWNER), ['booking-conversation'])
    assert.equal(await guestUnread(GUEST), 0, 'the guest booked it: its opening is theirs')
    // Opening it reads it through the newest message shown.
    await markConversationRead(db, { organizationId: ORG, conversationId: 'booking-conversation', userId: OWNER, throughMessageId: opening })
    assert.deepEqual(await surfaces(OWNER), [])

    // Blawby's messages count as unread: an event in the conversation (here a payment) is unread to the business and the guest.
    await appendMessage(db, { conversationId: 'booking-conversation', authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: null, eventName: 'payment.payment_captured', body: 'Payment received', payload: { amount: 10000, currency: 'USD' } })
    assert.deepEqual(await surfaces(OWNER), ['booking-conversation'])
    assert.equal(await guestUnread(GUEST), 1)
    // A business reply is the guest's to read; the member who wrote it has read it.
    await appendMessage(db, { conversationId: 'booking-conversation', authorKind: 'member', authorUserId: OWNER, eventName: 'thread.member_reply', body: 'See you then', channel: 'web' })
    assert.deepEqual(await surfaces(OWNER), [])
    assert.equal(await guestUnread(GUEST), 1)

    // Mark unread works anywhere there is a message from someone else: the newest one is unread again.
    await markConversationUnread(db, { organizationId: ORG, conversationId: 'booking-conversation', userId: OWNER })
    assert.deepEqual(await surfaces(OWNER), ['booking-conversation'])
    await markConversationRead(db, { organizationId: ORG, conversationId: 'booking-conversation', userId: OWNER })
    assert.deepEqual(await surfaces(OWNER), [])
    // A conversation nobody else wrote in has nothing to mark.
    await db.batch(requestInsertQueries({ id: 'own-contact', kind: 'contact', organization_id: ORG, location_id: null, booking_id: null, user_id: null,
      payload: { guest: { name: 'Walk-in', email: 'walk@proof.example', phone: null }, subject: null, consent_at: null, ip_hash: null, answers: [] }, created_at: NOW })
      .map(write => db.prepare(write.query).bind(...write.params)))
    await assert.rejects(markConversationUnread(db, { organizationId: ORG, conversationId: 'own-contact', userId: OWNER }), { status: 409, data: { code: 'NOTHING_TO_MARK', field: 'conversation_id' } })

    // A team conversation behaves alike: a teammate's message is unread until read, mark unread brings it back, and
    // Blawby's automatic message (a job reminder) is unread to the people it is addressed to. Who sees it is its participants.
    await db.batch([
      db.prepare(`INSERT INTO conversations (id,organization_id,kind,is_group,participants_key,created_by_user_id,last_message_at,created_at) VALUES ('team','${ORG}','team',0,'owner|cleaner','${OWNER}','${NOW}','${NOW}')`),
      db.prepare(`INSERT INTO conversation_participants (conversation_id,organization_id,user_id,role) VALUES ('team','${ORG}','${OWNER}','member'), ('team','${ORG}','${CLEANER}','member')`),
    ])
    assert.deepEqual([await surfaces(OWNER), await surfaces(CLEANER)], [[], []])
    await appendMessage(db, { conversationId: 'team', authorKind: 'member', authorUserId: CLEANER, body: 'Towels are out' })
    assert.deepEqual([await surfaces(OWNER), await surfaces(CLEANER)], [['team'], []])
    await markConversationRead(db, { organizationId: ORG, conversationId: 'team', userId: OWNER })
    assert.deepEqual(await surfaces(OWNER), [])
    await markConversationUnread(db, { organizationId: ORG, conversationId: 'team', userId: OWNER })
    assert.deepEqual(await surfaces(OWNER), ['team'])
    await markConversationRead(db, { organizationId: ORG, conversationId: 'team', userId: OWNER })
    await appendMessage(db, { conversationId: 'team', authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: null, body: 'The turnover starts at 11:00', payload: { key: 'reminder', to: [CLEANER] } })
    assert.deepEqual([await surfaces(OWNER), await surfaces(CLEANER)], [[], ['team']])
    // The guest conversation is the business's, never the cleaner's.
    assert.equal((await listConversations(db, ORG, { userId: CLEANER })).some(row => row.kind !== 'team'), false)

    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth',
      BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests' }
    const transcript = (userId: string, conversationId: string) =>
      loadConversationPage(db, env, { userId, conversationId }, { before: null, limit: 40 })
    const guestThreads = async (userId: string, mailbox: 'current' | 'past' = 'current') =>
      (await readWorkspaceInbox(db, ORG, { userId, mailbox, kind: 'guest' }, new Date('2026-12-03T00:00:00.000Z'))).threads.map(row => row.id).sort()
    const bookingLinks = async (userId: string, conversationId: string) =>
      (await readWorkspaceInbox(db, ORG, { userId, conversationIds: [conversationId], includeReservation: true })).threads.map(row => [row.id, row.booking_id])
    const adminThread = { organizationId: ORG, conversationId: 'booking-conversation', userId: ADMIN }
    assert.deepEqual(await surfaces(ADMIN), ['booking-conversation'], 'admin sees a guest thread without an assigned role or seat')
    assert.deepEqual(await bookingLinks(ADMIN, adminThread.conversationId), [[adminThread.conversationId, 'booking']])
    const history = await transcript(ADMIN, adminThread.conversationId)
    assert.equal(history.viewer_role, 'member')
    assert(history.entries.some(entry => entry.type === 'message' && entry.body === 'See you then'))
    await assert.rejects(transcript(ADMIN, 'team'), { statusCode: 404 })
    await markConversationRead(db, adminThread)
    assert.deepEqual(await surfaces(ADMIN), [])
    await archiveConversation(db, { ...adminThread, archived: true })
    assert.deepEqual(await guestThreads(ADMIN), [])
    assert((await guestThreads(ADMIN, 'past')).includes(adminThread.conversationId))
    assert.deepEqual(await guestThreads(OWNER), [adminThread.conversationId], 'archive belongs to the reader')
    await archiveConversation(db, { ...adminThread, archived: false })

    const assignedProducts = [['home', 'stay'], ['consultation', 'service'], ['dining', 'table']] as const
    await db.batch(assignedProducts.flatMap(([id, kind]) => [
      `INSERT INTO products (kind,id,organization_id,name,slug,created_by,updated_by) VALUES ('${kind}','${id}','${ORG}','${id}','${id}','${OWNER}','${OWNER}')`,
      `INSERT INTO product_variants (id,organization_id,product_id,name,created_by,updated_by) VALUES ('${id}-variant','${ORG}','${id}','${id}','${OWNER}','${OWNER}')`,
      `INSERT INTO product_locations (organization_id,product_id,location_id,created_by,updated_by) VALUES ('${ORG}','${id}','loc','${OWNER}','${OWNER}')`,
      `INSERT INTO product_booking_configs (product_id,organization_id,unit,duration_minutes,default_capacity,min_nights,scheduling_mode,assigned_member_id,created_by,updated_by)
        VALUES ('${id}','${ORG}',${kind === 'stay' ? "'nights',NULL,4,1" : "'slot',60,4,NULL"},'${kind === 'service' ? 'provider' : 'business'}','m-cleaner','${OWNER}','${OWNER}')`,
      ...(kind === 'stay' ? [
        `INSERT INTO product_stay_configs (product_id,organization_id,location_id,created_by,updated_by) VALUES ('${id}','${ORG}','loc','${OWNER}','${OWNER}')`,
      ] : [
        `INSERT INTO product_sessions (id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,created_by,updated_by)
          SELECT '${id}-session',organization_id,'${id}',location_id,timezone,starts_at,ends_at,capacity,created_by,updated_by FROM product_sessions WHERE id = 'session'`,
      ]),
      `INSERT INTO bookings (id,organization_id,product_id,product_session_id,product_variant_id,location_id,starts_at,ends_at,timezone,user_id,party_size,policy_json,status,total_minor,currency)
        SELECT '${id}-booking',organization_id,'${id}',${kind === 'stay' ? 'NULL' : `'${id}-session'`},'${id}-variant',location_id,starts_at,ends_at,timezone,user_id,party_size,policy_json,status,0,'USD' FROM bookings WHERE id = 'booking'`,
    ].map(statement => db.prepare(statement))))
    for (const [id] of assignedProducts) {
      await db.batch(requestInsertQueries({ id: `${id}-conversation`, kind: 'booking', organization_id: ORG, location_id: 'loc', booking_id: `${id}-booking`, user_id: GUEST,
        payload: threadPayloadForGuest({ name: 'Guest', email: 'guest@proof.example' }), created_at: NOW }, undefined, { opening: `Booking for ${id}`, note: 'Looking forward to it' })
        .map(write => db.prepare(write.query).bind(...write.params)))
    }
    const assigned = ['consultation-conversation', 'dining-conversation', 'home-conversation']
    assert.deepEqual(await guestThreads(CLEANER), assigned)
    await assert.rejects(transcript(CLEANER, 'booking-conversation'), { statusCode: 404 })
    await db.prepare("UPDATE product_booking_configs SET assigned_member_id = 'm-cleaner' WHERE product_id = 'class'").run()
    assert.deepEqual(await guestThreads(CLEANER), assigned, 'offering responsibility does not grant access to an earlier class booking')
    for (const id of assigned) assert.equal((await transcript(CLEANER, id)).viewer_role, 'member')
    const diningThread = { ...adminThread, conversationId: 'dining-conversation', userId: CLEANER }
    await markConversationRead(db, diningThread)

    const owner = joinedMemberPrincipal({ userId: OWNER, organizationId: ORG, memberId: 'm-owner', role: 'owner' }, { env })
    const coHostGrant = { listingId: 'home', memberId: 'm-cleaner' }
    await setListingAccess(db, env, owner, { ...coHostGrant, access: 'messaging' })
    await db.prepare("UPDATE product_booking_configs SET assigned_member_id = 'm-successor' WHERE assigned_member_id = 'm-cleaner'").run()
    assert.deepEqual(await guestThreads(ADMIN), ['booking-conversation', ...assigned])
    assert.deepEqual(await guestThreads(SUCCESSOR), ['dining-conversation', 'home-conversation'])
    assert.deepEqual(await guestThreads(CLEANER), ['consultation-conversation', 'home-conversation'], 'booked consultations and independent home grants survive an offering reassignment')
    assert.deepEqual(await bookingLinks(SUCCESSOR, 'home-conversation'), [['home-conversation', 'home-booking']])
    assert.deepEqual(await bookingLinks(CLEANER, 'home-conversation'), [['home-conversation', undefined]])
    assert.equal((await transcript(CLEANER, 'home-conversation')).viewer_role, 'member')
    await assert.rejects(transcript(CLEANER, 'booking-conversation'), { statusCode: 404 })
    await assert.rejects(markConversationRead(db, diningThread), { statusCode: 404 })
    const recipients = async (requestId: string) =>
      (await listOrganizationNotificationMembers(env, ORG, { guestMessage: true, requestId })).map(recipient => recipient.userId).sort()
    assert.deepEqual(await recipients('consultation-conversation'), [ADMIN, CLEANER, OWNER])
    assert.deepEqual(await recipients('home-conversation'), [ADMIN, CLEANER, OWNER, SUCCESSOR])
    await setListingAccess(db, env, owner, { ...coHostGrant, access: null })
    assert.deepEqual(await guestThreads(CLEANER), ['consultation-conversation'])
    assert.equal((await transcript(CLEANER, 'team')).conversation.kind, 'team')

    await db.prepare("INSERT INTO organization (id,name,slug,default_currency,timezone) VALUES ('other-org','Other','other','USD','UTC')").run()
    await db.batch(requestInsertQueries({ id: 'other-contact', kind: 'contact', organization_id: 'other-org', location_id: null, booking_id: null, user_id: null,
      payload: { guest: { name: 'Walk-in', email: 'walk@proof.example', phone: null }, subject: null, consent_at: null, ip_hash: null, answers: [] }, created_at: NOW }, undefined, { words: 'Hello' })
      .map(write => db.prepare(write.query).bind(...write.params)))
    await assert.rejects(readWorkspaceInbox(db, 'other-org', { userId: ADMIN }), { statusCode: 404 })
    await assert.rejects(transcript(ADMIN, 'other-contact'), { statusCode: 404 })
  } finally {
    await runtime.dispose()
  }
})

// A class or experience date is one conversation (conversations.ts, kind
// `session`), as Airbnb's group thread for an experience date: its guests are
// whoever is seated on the session's confirmed bookings, so a cancellation
// takes a guest out of it without a seat to forget.
test('a class date is one conversation: the host writes once to everyone booked, guests reply on the web and by email, and a cancelled booking leaves it', { timeout: 120_000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'session-conversation-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'session-conversation-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
      EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', EVENTS: captureEvents().binding }
    const ANA = 'ana', BEN = 'ben'
    await db.batch([
      `INSERT INTO organization (id,name,slug,subdomain,default_currency,timezone) VALUES ('${ORG}','Proof Kitchen','proof','proof','USD','UTC')`,
      `INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('proof-en', '${ORG}', 'en', 1, 'published')`,
      ...[[OWNER, 'Owner'], [ANA, 'Ana Account'], [BEN, 'Ben Account'], ['class-host', 'Class host'], ['next-host', 'Replacement host']].map(([id, name]) => `INSERT INTO user (id,name,email,emailVerified) VALUES ('${id}','${name}','${id}@proof.example',1)`),
      `INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES ('m-owner','${ORG}','${OWNER}','owner',0)`,
      `INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES ('m-host','${ORG}','class-host','member',0),('m-next','${ORG}','next-host','member',0)`,
      `INSERT INTO business_locations (id,organization_id,slug,title,timezone) VALUES ('loc','${ORG}','loc','Kitchen','UTC')`,
      `INSERT INTO products (kind,id,organization_id,name,slug,active,created_by,updated_by) VALUES ('experience','class','${ORG}','Pizza Night','pizza',1,'${OWNER}','${OWNER}')`,
      `INSERT INTO product_variants (id,organization_id,product_id,name,created_by,updated_by) VALUES ('seat','${ORG}','class','Seat','${OWNER}','${OWNER}')`,
      `INSERT INTO product_locations (organization_id,product_id,location_id,active,published,created_by,updated_by) VALUES ('${ORG}','class','loc',1,1,'${OWNER}','${OWNER}')`,
      `INSERT INTO product_booking_configs (product_id,organization_id,unit,duration_minutes,default_capacity,scheduling_mode,assigned_member_id,created_by,updated_by) VALUES ('class','${ORG}','slot',60,8,'business','m-host','${OWNER}','${OWNER}')`,
      `INSERT INTO product_sessions (id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES ('session','${ORG}','class','loc','UTC','2099-01-01T18:00:00.000Z','2099-01-01T20:00:00.000Z',8,'scheduled','${OWNER}','${OWNER}')`,
    ].map(statement => db.prepare(statement)))
    const policy = JSON.stringify({ advance_notice_minutes: null, party_size_min: null, party_size_max: null, minimum_guest_age: null, accessibility_contact_required: false, payment: null, cancellation: null })
    // Ana and Ben each book the same date the way checkout does: the booking, then its own conversation.
    const book = (userId: string, name: string) => claimSessionCapacity(db, { env, organizationId: ORG, productId: 'class', sessionId: 'session', productVariantId: 'seat', partySize: 1,
      userId, policyJson: policy, websiteSource: null,
      following: bookingId => requestInsertQueries({ id: `${userId}-booking-conversation`, kind: 'booking', organization_id: ORG, location_id: 'loc', booking_id: bookingId, user_id: userId,
        payload: threadPayloadForGuest({ name, email: `${userId}@guest.example` }), created_at: NOW }, { query: 'SELECT 1 FROM bookings WHERE id = ?', params: [bookingId] }, { opening: 'Pizza Night for 1', note: null }) })
    const { bookingId: anaBooking } = await book(ANA, 'Ana Booked')
    const { bookingId: benBooking } = await book(BEN, 'Ben Booked')
    const sessions = (await db.prepare("SELECT * FROM conversations WHERE kind = 'session'").all<ConversationRow>()).results
    assert.equal(sessions.length, 1, 'one conversation for the date, however many book it')
    const session = sessions[0]!
    assert.equal(session.product_session_id, 'session')
    const listed = async (userId: string) => (await listConversations(db, ORG, { userId })).map(row => row.id)
    const guestListed = async (userId: string) => (await readGuestInbox(db, { userId })).threads.map(row => row.id)
    assert.equal((await listed(OWNER)).includes(session.id), false, 'nobody has written in it yet')

    const write = (input: { userId: string; role: 'guest' | 'member'; body: string; key: string }) =>
      sendConversationMessage(env, { conversation: session, role: input.role, userId: input.userId, senderName: input.userId, body: input.body, photos: [], idempotencyKey: input.key })
    const note = await write({ userId: OWNER, role: 'member', body: 'Bring an apron', key: 'session-note-1' })
    // Written once, emailed to each booking's guest.
    const receipts = async (messageId: string) => (await db.prepare('SELECT d.status, d.email_json FROM guest_thread_deliveries d WHERE d.message_id = ? ORDER BY d.id').bind(messageId).all<{ status: string; email_json: string }>()).results
      .map(row => ({ status: row.status, to: JSON.parse(row.email_json).message.to }))
    assert.deepEqual((await receipts(note.id)).map(row => row.to).sort(), [`${ANA}@guest.example`, `${BEN}@guest.example`])
    assert.deepEqual((await receipts(note.id)).map(row => row.status), ['sent', 'sent'])
    await write({ userId: OWNER, role: 'member', body: 'Bring an apron', key: 'session-note-1' })
    assert.equal((await db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND body = 'Bring an apron'").bind(session.id).first<number>('n')), 1, 'a replay writes nothing more')
    assert.equal((await receipts(note.id)).length, 2, 'and sends nothing more')

    assert.equal((await listed(OWNER))[0], session.id)
    for (const guest of [ANA, BEN]) {
      assert.equal((await guestListed(guest))[0], session.id, 'the newest conversation in each guest’s inbox')
      assert.equal((await mailboxes(db, guest)).badge_count, 1, 'the booking gives the guest one unread session conversation')
      const page = await loadConversationPage(db, env, { userId: guest, conversationId: session.id }, { before: null, limit: 40 })
      assert.equal(page.viewer_role, 'guest')
      assert.equal(page.conversation.title, 'Pizza Night')
      assert.deepEqual(page.entries.flatMap(entry => entry.type === 'message' ? [[entry.author, entry.body]] : []), [['Proof Kitchen', 'Bring an apron']])
    }
    const hosted = await loadConversationPage(db, env, { userId: OWNER, conversationId: session.id }, { before: null, limit: 40 })
    assert.deepEqual(hosted.conversation.session, { id: 'session', product_id: 'class', date: '2099-01-01', when: 'Thu, Jan 1, 6:00 PM' })
    assert.deepEqual(hosted.conversation.participants.filter(person => person.role === 'guest').map(person => person.name).sort(), ['Ana Booked', 'Ben Booked'], 'each guest is named as they booked')
    await db.prepare("UPDATE product_booking_configs SET assigned_member_id = 'm-next' WHERE product_id = 'class' AND organization_id = ?").bind(ORG).run()
    for (const conversationId of [session.id, `${ANA}-booking-conversation`]) {
      const read = (userId: string) => loadConversationPage(db, env, { userId, conversationId }, { before: null, limit: 40 })
      assert.equal((await read('class-host')).viewer_role, 'member')
      await assert.rejects(read('next-host'), { statusCode: 404 })
    }
    const bookingConversationId = `${ANA}-booking-conversation`
    await appendMessage(db, { conversationId: bookingConversationId, authorKind: 'guest', authorUserId: ANA,
      eventName: 'booking_change.requested', body: 'Can we change the time?' }, conversationTaskQueries(bookingConversationId, NOW))
    const memberViewer = (memberId: string, userId: string) => taskViewer(joinedMemberPrincipal({ organizationId: ORG, memberId, userId, role: 'member' }, { env }))
    const changeTasks = async (viewer: TaskViewer) => {
      const { sections } = await listTasks(db, viewer, parseTaskListQuery({ kind: 'booking_change' }), new Date(NOW))
      return sections.flatMap(section => section.tasks)
    }
    const originalHost = await memberViewer('m-host', 'class-host')
    const replacement = await memberViewer('m-next', 'next-host')
    const hostTasks = await changeTasks(originalHost)
    assert.deepEqual(hostTasks.map(task => task.booking_id), [anaBooking])
    assert.deepEqual(await changeTasks(replacement), [])
    const [change] = hostTasks
    assert(change)
    const ownerPrincipal = joinedMemberPrincipal({ userId: OWNER, organizationId: ORG, memberId: 'm-owner', role: 'owner' }, { env })
    await updateTask(db, await taskViewer(ownerPrincipal), change.id, { version: change.version, assigned_member_id: 'm-next' })
    assert.deepEqual((await changeTasks(replacement)).map(task => [task.id, task.booking_id]), [[change.id, anaBooking]])
    const handedOff = await getTask(db, replacement, change.id)
    assert.deepEqual([handedOff.booking_id, handedOff.assignee?.id, handedOff.assignee?.you], [anaBooking, 'm-next', true])

    // Suggested replies and MCP read the date as what the conversation is about.
    assert.deepEqual((await guestThreadMessagingContext(db, ownerPrincipal, session.id)).record,
      { unit: 'slot', status: 'scheduled', name: 'Pizza Night', location: 'Kitchen', address: null, phone: null, party_size: 2, timezone: 'UTC', starts: '2099-01-01 18:00', ends: '2099-01-01 20:00' })

    // Ben answers on the web: Ana reads it as his, and it is unread to the host.
    await write({ userId: BEN, role: 'guest', body: 'Can I bring my kid?', key: 'ben-reply-1' })
    const anaView = await loadConversationPage(db, env, { userId: ANA, conversationId: session.id }, { before: null, limit: 40 })
    assert.deepEqual(anaView.entries.flatMap(entry => entry.type === 'message' ? [[entry.author, entry.body]] : []).at(-1), ['Ben', 'Can I bring my kid?'])
    assert.equal((await listConversations(db, ORG, { userId: OWNER, unreadOnly: true })).some(row => row.id === session.id), true)
    // Ana answers the email from the address she booked with; it is hers in the same conversation.
    const address = parseReplyToAddress(await buildReplyToAddress(env, note.id, { kind: 'guest' }))
    const headers = { from: `Ana <${ANA}@guest.example>`, subject: 'Re: your booking at Proof Kitchen', messageId: '<ana-1@guest.example>', inReplyTo: null, references: null }
    await receiveGuestEmail(env, { entryId: note.id, token: address.token, body: 'Yes, see you there', files: [], messageId: 'ana-1', headers })
    const hostView = await loadConversationPage(db, env, { userId: OWNER, conversationId: session.id }, { before: null, limit: 40 })
    assert.deepEqual(hostView.entries.flatMap(entry => entry.type === 'message' ? [[entry.author, entry.body]] : []).slice(-2),
      [['Ben Booked', 'Can I bring my kid?'], ['Ana Booked', 'Yes, see you there']])
    await assert.rejects(receiveGuestEmail(env, { entryId: note.id, token: address.token, body: 'Hi', files: [], messageId: 'stranger-1', headers: { ...headers, from: 'stranger@else.example' } }),
      { message: 'Reply from the address your booking was made with.' })

    // A thank-you two hours after the class is one message for the date, not one per booking, sent into its conversation.
    await db.prepare(`INSERT INTO message_templates (id,organization_id,title,body,schedule_json,schedule_enabled_at,version,created_at,updated_at)
      VALUES ('thanks','${ORG}','Thank you','Thanks for cooking with us',?, '${NOW}',1,'${NOW}','${NOW}')`).bind(JSON.stringify({ trigger: 'check_out', product_ids: ['class'], offset_hours: 2 })).run()
    const template = (await db.prepare("SELECT * FROM message_templates WHERE id = 'thanks'").first<MessageTemplateRow>())!
    await planTemplateMessages(db, template, NOW)
    const planned = (await db.prepare("SELECT booking_id, conversation_id, status, due_at FROM scheduled_guest_messages WHERE template_id = 'thanks'").all()).results
    assert.deepEqual(planned, [{ booking_id: null, conversation_id: session.id, status: 'pending', due_at: '2099-01-01T22:00:00.000Z' }])
    const outbox = await sendDueOutbox(db, env, ORG, '2099-01-01T22:00:00.000Z')
    assert.equal(outbox.sent, 1)
    const thanked = await loadConversationPage(db, env, { userId: ANA, conversationId: session.id }, { before: null, limit: 40 })
    assert.deepEqual(thanked.entries.flatMap(entry => entry.type === 'message' ? [[entry.author, entry.body]] : []).at(-1), ['Proof Kitchen', 'Thanks for cooking with us'])
    const thanks = (await db.prepare("SELECT message_id FROM scheduled_guest_messages WHERE template_id = 'thanks'").first<string>('message_id'))!
    assert.deepEqual((await receipts(thanks)).map(row => row.to).sort(), [`${ANA}@guest.example`, `${BEN}@guest.example`])

    // Ben cancels: the date's conversation is no longer his, and the next note is not emailed to him.
    await db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ?").bind(NOW, benBooking).run()
    await assert.rejects(loadConversationPage(db, env, { userId: BEN, conversationId: session.id }, { before: null, limit: 40 }), { statusCode: 404 })
    assert.equal((await guestListed(BEN)).includes(session.id), false)
    assert.equal((await mailboxes(db, BEN)).badge_count, 0, 'the cancelled booking no longer gives access to the unread session')
    const later = await write({ userId: OWNER, role: 'member', body: 'Doors open at 5:45', key: 'session-note-2' })
    assert.deepEqual((await receipts(later.id)).map(row => row.to), [`${ANA}@guest.example`])
    await db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ?").bind(NOW, anaBooking).run()
    const closedSession = await loadConversationPage(db, env, { userId: 'next-host', conversationId: session.id }, { before: null, limit: 40 })
    assert(closedSession.entries.some(entry => entry.type === 'message' && entry.body === 'Bring an apron'))
  } finally {
    await runtime.dispose()
  }
})
