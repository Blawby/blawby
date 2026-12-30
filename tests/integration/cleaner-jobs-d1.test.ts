import { PLATFORM_MESSAGE_AUTHOR_KIND, type ConversationPage } from '../../shared/messages-contract.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3, H3Event } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import sharp from 'sharp'
import type { DbClient } from '../../server/db/index.ts'
import { createProduct } from '../../server/utils/product-management.ts'
import { type MemberAccessPrincipal, memberAccessPrincipal, membershipBySlugQuery, reconcileResponsibilities, withViewer } from '../../server/utils/member-access.ts'
import { applyChannelBooking, cancelFailedCheckoutStay, cancelStay, createStay, getStay, moveStay, updateStay, updateStayHome, type StayAccess } from '../../server/domain/stays.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import { loadConversationPage } from '../../server/domain/conversation-history.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { createTeamThread } from '../../server/domain/team-messages.ts'
import { acceptTask, closeTask, createTask, declineTask, executeTurnoverBatch, getTask, jobEndKeys, jobKey, listTasks, maintenanceOptions, parseTaskListQuery, prepareTask, reopenTask, taskViewer, turnoverTaskIdsQuery, turnoverTaskQueries, updateTask, type TaskRow, type TaskView } from '../../server/domain/tasks.ts'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen.ts'
import { CONVERSATION_LEVEL_ID, resolveDashboardRoute } from '../../shared/dashboard-route.ts'
import { platformText } from '../../shared/platform-locales.ts'
import { listConversations } from '../../server/domain/guest-threads/repository.ts'
import { appendMessage, markConversationRead, resolveConversationAccess } from '../../server/domain/conversations.ts'
import { messagePhotoPlacements, uploadMessagePhotos } from '../../server/domain/guest-threads/attachments.ts'
import { prepareToday } from '../../server/domain/today.ts'
import { captureEvents } from './support/events.ts'
import { sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { bindDatabaseEvents, executeBatch } from '../../server/db/index.ts'
import { formatTimestamp, localDateTimeToInstant } from '../../utils/timezone.ts'
import { groupConversationEntries, messageTimes } from '../../shared/message-times.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import completeTaskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/complete.post.ts'
import readTaskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/read.post.ts'
import privateMediaRoute from '../../server/api/media/[asset_id].get.ts'
import conversationRoute from '../../server/api/messages/[conversation_id].get.ts'
import appVersion from '../../server/middleware/00.app-version.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import writeNightsRoute from '../../server/api/dashboard/stay-homes/nights.post.ts'
import writeHomeNightsRoute from '../../server/api/dashboard/stay-homes/[product_id]/nights.put.ts'
import { applySchema } from './support/schema.ts'
import { prepareDashboardWorkspaceAccess } from '../../server/utils/dashboard-context-service.ts'
import { copyHomeChecklist, readHomeChecklist, saveHomeChecklist, storePrivateHomePhoto } from '../../server/domain/home-checklists.ts'
import { setHomeCleaning } from '../../server/domain/home-cleaning.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { postJobs } from '../../server/domain/cleaner-jobs.ts'
import { registerDevice, unregisterDevice } from '../../server/domain/devices.ts'
import { getNotificationPreferences, setNotificationPreference } from '../../server/domain/notification-preferences.ts'
import { checklistRevision } from '../../shared/turnover-checklist.ts'

// A cleaner's job is a team conversation: the job is posted there when it is
// theirs, reminders follow in it, a reassignment or cancellation is told
// there, and Done is their own message in it. Owners and admins read along and
// are warned when a home is not ready two hours before the guests arrive. A
// job an owner keeps for themselves stays a task alert. A repair a guest
// reports is a maintenance job in the same way, in its place's conversation.

const ORG = 'org'
// The home is two hours behind the business it belongs to.
const ZONE = 'America/Denver'
const BUSINESS_ZONE = 'America/New_York'
// Days count from one reading of the clock, so a run that crosses midnight UTC dates its stays and its expectations alike.
const today = Date.now()
const day = (offset: number) => new Date(today + offset * 86_400_000).toISOString().slice(0, 10)
const at = (date: string, time: string) => localDateTimeToInstant(date, time, ZONE, 'compatible')
/** A job write and the outbox's sender at one moment: what the write posts now, and what was stored and has come due. `next` is the earliest send still waiting. */
const runOrganizationJobs = async (queue: ReturnType<typeof captureEvents>, env: CloudflareEnv, db: DbClient, organizationId: string, when = new Date()) => {
  await queue.drain(env, 'stay.changed')
  await queue.drain(env, 'jobs.changed')
  return (await sendDueOutbox(db, env, organizationId, when.toISOString())).next
}
const readTeamThread = async (db: DbClient, viewer: MemberAccessPrincipal, id: string) => {
  const { conversation } = await conversationPageFor(db, viewer.env, viewer, id)
  assert.equal(conversation.kind, 'team')
  return conversation
}

const isUnread = async (db: DbClient, viewer: MemberAccessPrincipal, id: string) =>
  (await listConversations(db, viewer.organizationId, { userId: viewer.userId, kind: 'job' })).find(row => row.id === id)?.unread

test('a cleaning job lives in the stay’s team conversation from assignment to Done', { timeout: 180_000 }, async t => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'cleaner-jobs-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `export class Hub {
      constructor(state, env) { this.env = env }
      async fetch(request) {
        const event = await request.json()
        const cache = this.env.ORGANIZATION_CACHE
        await cache.put('publications', JSON.stringify([...JSON.parse(await cache.get('publications') ?? '[]'), event.type]))
        return new Response(null, { status: 204 })
      }
    } export default { fetch() { return new Response("ok") } }` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, IMAGES: { type: 'images' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'cleaner-jobs-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, MEDIA_BASE_URL: 'https://media.example.test', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Saltleaf', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', ?)`).bind(ORG, BUSINESS_ZONE).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    for (const [id, name] of [['owner', 'Olive Owner'], ['admin', 'Ada Admin'], ['cleaner', 'Cleo Cleaner'], ['cook', 'Cam Cook'], ['fixer', 'Fran Fixer']]) {
      await db.prepare('INSERT INTO user (id, name, email, "emailVerified", createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, name, `${id}@example.test`).run()
    }
    for (const [id, userId, role] of [['m-owner', 'owner', 'owner'], ['m-admin', 'admin', 'admin'], ['m-cleaner', 'cleaner', 'member'], ['m-cook', 'cook', 'member'], ['m-fixer', 'fixer', 'maintenance']]) {
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(id, ORG, userId, role).run()
    }
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('cabin-site', ?, 'cabin', 'Pine Cabin', 'active', ?, '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG, ZONE).run()
    const cabin = await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'cabin-site', check_in_time: '15:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-cleaner' },
    } })
    const manager: StayAccess = { organizationId: ORG, actorId: 'owner', manage: true }
    const principal = (userId: string, role: string, memberId = 'm-' + userId) => memberAccessPrincipal({ userId, role, memberId, organizationId: ORG } as never, { env })
    // The cleaner opens the bookings Calendar. The owner also has Catalog and All Homes.
    await db.prepare(`INSERT INTO user (id, name, email, "emailVerified", createdAt, updatedAt) VALUES ('sweeper', 'Sam Sweeper', 'sweeper@example.test', 1, 0, 0)`).run()
    await db.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-sweeper', ?, 'sweeper', 'cleaner', 0)`).bind(ORG).run()
    const tabs = async (userId: string) => {
      const access = prepareDashboardWorkspaceAccess(ORG, userId, false, 'en', new Date())
      const { calendar, workspaces } = access.read(await executeBatch(db, access.queries, { operation: 'Read the workspace tabs' }), ORG)
      return { calendar: calendar.default_mode, tabs: workspaces[0]!.workspace.sections.map(section => section.id) }
    }
    assert.deepEqual(await tabs('sweeper'), { calendar: 'bookings', tabs: ['today', 'calendar', 'messages', 'menu'] })
    assert.deepEqual(await tabs('owner'), { calendar: 'all_homes', tabs: ['today', 'calendar', 'catalog', 'messages', 'menu'] })
    // Calendar renders for the cleaner and the All Homes night window still requires booking operations access.
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('sweeper-account', 'sweeper', 'credential', 'sweeper', ?, 0, 0)").bind(await hashPassword('sweeper-fixture-password')).run()
    const sweeperToken = (await createAuth(env).api.signInEmail({ body: { email: 'sweeper@example.test', password: 'sweeper-fixture-password' }, asResponse: true })).headers.get('set-auth-token')
    const calendarApp = new H3()
    calendarApp.use(appVersion)
    calendarApp.get('/api/dashboard/bookings/calendar', calendarRoute)
    calendarApp.get('/api/dashboard/catalog', catalogRoute)
    calendarApp.post('/api/dashboard/stay-homes/nights', writeNightsRoute)
    calendarApp.put('/api/dashboard/stay-homes/:product_id/nights', writeHomeNightsRoute)
    const calendarResponse = (query: Record<string, string>, token = sweeperToken, headers: Record<string, string> = {}) => calendarApp.request(Object.assign(new Request(`https://proof.example/api/dashboard/bookings/calendar?${new URLSearchParams(query)}`, {
      headers: { authorization: `Bearer ${token}`, ...headers } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const calendarRead = async (query: Record<string, string>) => {
      const response = await calendarResponse(query)
      const payload = await response.json() as { title?: string; data?: { code?: string } }
      return { status: response.status, title: payload.title, code: payload.data?.code }
    }
    assert.deepEqual(await calendarRead({ view: 'screen', path: `/dashboard/${ORG}/calendar`, pagination: 'grid' }), { status: 200, title: 'Calendar', code: undefined })
    assert.deepEqual(await calendarRead({ org: ORG, view: 'all_homes', unit: 'nights', from: '2026-01-01', to: '2026-01-08' }), { status: 403, title: undefined, code: 'FORBIDDEN' })
    // Channex confirmed another minimum for a night of the home Sam cleans. The owner reads both numbers; Sam, on the web and in the released app, reads neither.
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-account', 'owner', 'credential', 'owner', ?, 0, 0)").bind(await hashPassword('owner-fixture-password')).run()
    const ownerToken = (await createAuth(env).api.signInEmail({ body: { email: 'owner@example.test', password: 'owner-fixture-password' }, asResponse: true })).headers.get('set-auth-token')
    const readTaskDetail = async (documentPath: string) => {
      assert.ok(ownerToken)
      const response = await calendarApp.request(Object.assign(new Request(`https://proof.example${documentPath}`, {
        headers: { authorization: `Bearer ${ownerToken}`, 'accept-language': 'en' },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return catalogScreenDocumentSchema.parse(await response.json()).rows
    }
    await setListingAccess(db, env, principal('owner', 'owner'), { listingId: cabin.id, memberId: 'm-sweeper', access: 'tasks' })
    // An assigned cleaner can see the home on the cleaning calendar, but cannot close it to guests.
    const night = db.prepare('SELECT closed FROM product_nights WHERE organization_id = ? AND product_id = ? AND date = ?').bind(ORG, cabin.id, day(5))
    assert.equal(await night.first(), null)
    for (const [method, path] of [['POST', 'nights'], ['PUT', `${cabin.id}/nights`]] as const) {
      const close = await calendarApp.request(Object.assign(new Request(`https://proof.example/api/dashboard/stay-homes/${path}?org=${ORG}`, {
        method, headers: { authorization: `Bearer ${sweeperToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...method === 'POST' ? { product_ids: [cabin.id] } : {}, from: day(5), to: day(6), closed: true }),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(close.status, 403, await close.clone().text())
      assert.equal((await close.json() as { data: { code: string } }).data.code, 'FORBIDDEN')
      assert.equal(await night.first(), null)
    }
    await db.prepare("INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled) VALUES (?, ?, 'channex', 'property', 'room', 'rate', 'complete', 1)").bind(ORG, cabin.id).run()
    await db.prepare("INSERT INTO channel_night_pushes (organization_id, product_id, provider, date, state, sent_json) VALUES (?, ?, 'channex', ?, 'pushed', '{\"min_stay_arrival\":3}')").bind(ORG, cabin.id, day(5)).run()
    const channelOf = async (token: string | null, headers?: Record<string, string>) => {
      const response = await calendarResponse({ org: ORG, view: 'all_homes', unit: 'nights', from: day(5), to: day(6) }, token, headers)
      assert.equal(response.status, 200, await response.clone().text())
      const { homes } = await response.json() as { homes: Array<{ home: { product_id: string }; nights: Array<{ date: string; channel: unknown }> }> }
      return homes.map(({ home, nights }) => [home.product_id, nights.map(night => [night.date, night.channel])])
    }
    const installed = { 'x-blawby-app-version': '1.9.6 (74)' }
    const confirmed = { state: 'needs_review', detail: 'Blawby has a 1-night minimum. Channex last confirmed a 3-night minimum.' }
    for (const headers of [{}, installed]) {
      assert.deepEqual(await channelOf(ownerToken, headers), [[cabin.id, [[day(5), confirmed]]]])
      assert.deepEqual(await channelOf(sweeperToken, headers), [[cabin.id, [[day(5), null]]]])
    }
    await db.prepare('DELETE FROM product_channel_mappings WHERE product_id = ?').bind(cabin.id).run()
    await db.prepare("DELETE FROM member WHERE id = 'm-sweeper'").run()
    const owner = principal('owner', 'owner', 'm-owner')
    const cleaner = principal('cleaner', 'member', 'm-cleaner')
    const cook = principal('cook', 'member', 'm-cook')
    const taskRow = (key: string) => db.prepare('SELECT * FROM tasks WHERE dedupe_key = ?').bind(key).first<TaskRow>()
    const automatic = (threadId: string) => db.prepare("SELECT id, json_extract(payload_json, '$.key') AS key, body FROM messages WHERE conversation_id = ? AND author_kind = ? ORDER BY sequence").bind(threadId, PLATFORM_MESSAGE_AUTHOR_KIND).all<{ id: string; key: string; body: string }>().then(result => result.results)
    // The caller's team conversations, each as its conversation screen reads it.
    const teamThreads = async (access: MemberAccessPrincipal) => Promise.all((await db.prepare(`SELECT c.id FROM conversations c JOIN conversation_participants seat ON seat.conversation_id = c.id
      WHERE c.organization_id = ? AND c.kind = 'team' AND seat.user_id = ? ORDER BY c.last_message_at DESC, c.id DESC`).bind(ORG, access.userId).all<{ id: string }>()).results.map(row => readTeamThread(db, access, row.id)))

    // Dee leaves in three days; Lee arrives the same afternoon. The turnover is the cleaner's.
    await db.prepare(`INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES
      ('cleaner', 'messages', 1, 0, 0), ('cleaner', 'tasks', 0, 0, 0),
      ('owner', 'tasks', 0, 0, 0), ('admin', 'tasks', 1, 0, 0), ('cook', 'tasks', 1, 0, 0)`).run()
    const dee = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'dee', check_in_date: day(1), check_out_date: day(3), adults: 2, guest_name: 'Dee', guest_email: 'dee@example.test', total_minor: 30_000 })
    const lee = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'lee', check_in_date: day(3), check_out_date: day(5), adults: 1, guest_name: 'Lee', guest_email: 'lee@example.test', total_minor: 30_000 })
    const turnover = (await taskRow(`turnover:${dee.id}`))!
    assert.equal(turnover.assigned_member_id, 'm-cleaner')
    const checkout = at(day(3), '10:00')

    // Posting the job opens the conversation with the cleaner and every owner and admin.
    const now = new Date(checkout.getTime() - 2 * 86_400_000)
    assert.equal(await runOrganizationJobs(queue, env, db, ORG, now), at(day(2), '18:00').toISOString(), 'the next wake is the evening-before reminder')
    // Lee's own turnover is the cleaner's too, so they have one conversation per job.
    const threads = await teamThreads(cleaner)
    assert.deepEqual(threads.map(item => item.booking_id).sort(), [dee.id, lee.id].sort())
    const thread = threads.find(item => item.booking_id === dee.id)!
    // Blawby's post is addressed to the cleaner: unread to them until read.
    assert.deepEqual([thread.name, thread.booking_id, thread.participants.map(person => person.id).sort(), await isUnread(db, cleaner, thread.id)], [null, dee.id, ['admin', 'cleaner', 'owner'], true])
    const [job] = await automatic(thread.id)
    assert.equal(job!.key, jobKey(turnover))
    // The job post is Blawby's own notice: its row's preview is not headed by a sender.
    // The row is titled by the work, at the home, and its preview says the checkout rather than either again.
    const jobRow = async (id: string, userId = 'owner', locale = 'en') => { const row = (await listConversations(db, ORG, { userId, locale, kind: 'job' })).find(item => item.id === id); return [row?.title, row?.home, row?.preview, row?.preview_notice, row?.job_icon] }
    const checkoutTime = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(turnover.starts_at!))
    assert.deepEqual(await jobRow(thread.id), ['Clean up after Dee’s group of 2', 'Cabin', `Checkout: ${checkoutTime}`, true, 'i-lucide-house'])
    // Search finds the row by the title it shows, by the guest and party it names and not another's.
    const found = async (q: string, locale = 'en') => (await listConversations(db, ORG, { userId: 'cleaner', q, locale })).map(item => item.id).sort()
    assert.deepEqual([await found('Clean up after Dee’s group of 2'), await found('clean up after lee'), await found('Clean up after Dee’s group of 3'), await found('clean up cabin')],
      [[thread.id], [threads.find(item => item.booking_id === lee.id)!.id], [], threads.map(item => item.id).sort()])
    assert.deepEqual([await found('group of 2'), await found('up'), await found('dee’s 2 checks'), await found('cabin’s group')], [[thread.id], threads.map(item => item.id).sort(), [thread.id], []])
    // The indexed checkout is always at 10, regardless of the calendar day. A group search must use the party size.
    assert.deepEqual([await found('grupo de Dee de 2', 'es'), await found('grupo de Dee de 3', 'es'), await found('grupo de Dee de 10', 'es')], [[thread.id], [], []])
    assert.deepEqual(await found('limpiar después de 10', 'es'), threads.map(item => item.id).sort())
    // A row carries when its message was sent for the dashboard, which says it in the reader's own zone; the words, for everyone else, are the home's.
    const posted = (await db.prepare('SELECT occurred_at FROM messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT 1').bind(thread.id).first<{ occurred_at: string }>())!.occurred_at
    const clock = new Intl.DateTimeFormat('en', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(posted))
    const [row] = await listConversations(db, ORG, { userId: 'cleaner', includeSentAt: true, conversationIds: [thread.id] }, new Date(posted))
    assert.deepEqual([row!.time, row!.sent_at, row!.preview], [clock, posted, `Checkout: ${checkoutTime}`])
    // The title is in the reader's language, and so is the search for it.
    const [japanese] = await listConversations(db, ORG, { userId: 'cleaner', locale: 'ja', conversationIds: [thread.id] })
    assert.deepEqual([japanese!.title, (await listConversations(db, ORG, { userId: 'cleaner', locale: 'ja', q: japanese!.title })).map(item => item.id)], ['Deeさんのグループ2名の退室後に清掃', [thread.id]])
    const messages = (await conversationPageFor(db, env, cleaner, thread.id)).entries.filter(entry => entry.type === 'message').reverse()
    assert.deepEqual([messages[0]!.automatic, messages[0]!.author_user_id], [true, null])
    // The hosts read along in the conversation; a job addressed to its cleaner is not unread to them.
    assert.equal(await isUnread(db, owner, thread.id), false)
    // Messages email is on, but the assigned cleaner turned off Tasks email.
    const alerted = async (messageId: string) => (await db.prepare(`SELECT json_extract(email_json, '$.message.to') AS recipient
      FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert' AND channel = 'email'
      ORDER BY recipient`).bind(messageId).all<{ recipient: string }>()).results.map(row => row.recipient)
    assert.deepEqual(await alerted(messages[0]!.id), [])
    // The app's "Message host" lands in the same conversation.
    assert.deepEqual(await createTeamThread(env, db, cleaner, { member_user_ids: ['owner', 'admin'], booking_id: dee.id }), { id: thread.id, created: false })
    // Jobs lists the conversations their jobs were posted in, for the cleaner and the hosts; one a member started, about a stay too, is in Team.
    const chat = await createTeamThread(env, db, owner, { member_user_ids: ['cleaner'] })
    const aboutStay = await createTeamThread(env, db, owner, { member_user_ids: ['admin'], booking_id: dee.id })
    // The stay's day is the home's, whatever day it is for the business. At 23:30 there, the business is a day ahead.
    const labels = await Promise.all([at(day(1), '23:30'), at(day(2), '23:30'), at(day(3), '00:30')].map(async instant =>
      (await listConversations(db, ORG, { userId: 'owner', conversationIds: [aboutStay.id] }, instant))[0]!.when))
    assert.deepEqual(labels, ['Check in today', 'Check out tomorrow', 'Check out today'])
    const listed = async (userId: string, kind: 'job' | 'team') => (await listConversations(db, ORG, { userId, kind })).map(row => row.id).sort()
    assert.deepEqual([await listed('cleaner', 'job'), await listed('cleaner', 'team')], [threads.map(item => item.id).sort(), [chat.id]])
    assert.deepEqual([await listed('owner', 'job'), await listed('owner', 'team')], [threads.map(item => item.id).sort(), [chat.id, aboutStay.id].sort()])
    // A second wake posts nothing twice.
    await runOrganizationJobs(queue, env, db, ORG, now)
    assert.equal((await automatic(thread.id)).length, 1)

    // Ending and reopening this future job restores its unsent reminders under the same keys.
    const cleanerViewer = await taskViewer(cleaner)
    const reminderState = async () => (await db.prepare('SELECT id, status FROM scheduled_guest_messages WHERE task_id = ? ORDER BY due_at')
      .bind(turnover.id).all<{ id: string; status: string }>()).results
    const planned = await reminderState()
    assert.equal(planned.length, 3)
    const skipped = await closeTask(db, cleanerViewer, turnover.id, { status: 'skipped', env })
    await runOrganizationJobs(queue, env, db, ORG, now)
    assert.deepEqual(await reminderState(), planned.map(row => ({ ...row, status: 'cancelled' })))
    await reopenTask(db, cleanerViewer, turnover.id, { version: skipped.version })
    await runOrganizationJobs(queue, env, db, ORG, now)
    assert.deepEqual(await reminderState(), planned)

    // The evening before, the morning of, and the warning to the hosts two hours before Lee arrives; each once.
    for (const [when, key] of [
      [at(day(2), '18:05'), `reminder:${turnover.id}:evening:${day(3)}`],
      [at(day(3), '08:05'), `reminder:${turnover.id}:morning:${day(3)}`],
      [at(day(3), '13:05'), `warning:${turnover.id}:${turnover.due_at}`],
    ] as const) {
      await runOrganizationJobs(queue, env, db, ORG, when)
      await runOrganizationJobs(queue, env, db, ORG, when)
      assert.equal((await automatic(thread.id)).filter(message => message.key === key).length, 1, key)
    }
    // Under its own job's card a reminder says only when the job is; its alert still names the job.
    const said = async (kind: 'evening' | 'morning') => (await conversationPageFor(db, env, cleaner, thread.id)).entries
      .filter(entry => entry.type === 'message' && entry.automatic).map(entry => 'body' in entry ? entry.body : null).filter(body => body === `Reminder · ${kind === 'evening' ? 'tomorrow' : 'today'}, 10:00 AM`).length
    assert.deepEqual([await said('evening'), await said('morning')], [1, 1])
    assert.deepEqual((await db.prepare("SELECT body FROM scheduled_guest_messages WHERE task_id = ? AND id LIKE 'reminder:%' ORDER BY due_at").bind(turnover.id).all()).results,
      [{ body: 'Tomorrow: clean Cabin after the 10:00 AM checkout.' }, { body: 'Today: clean Cabin after the 10:00 AM checkout.' }])
    const warningId = await db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(thread.id, `warning:${turnover.id}:${turnover.due_at}`).first<string>('id')
    assert.deepEqual(await alerted(warningId!), ['admin@example.test'], 'only the host who enabled Tasks email receives it')
    assert.equal(await runOrganizationJobs(queue, env, db, ORG, at(day(3), '13:05')), at(day(4), '18:00').toISOString(), 'only Lee’s turnover is still pending')

    // The home is handed to the cook: the job stays in its one conversation, which the cook joins and the cleaner leaves, says who has it now and carries the job for them.
    // The cleaner enables Tasks email before the reassignment.
    await db.prepare("UPDATE user_notification_preferences SET email_enabled = 1 WHERE user_id = 'cleaner' AND category = 'tasks'").run()
    await updateStayHome(env, db, manager, cabin.id, { assigned_member_id: 'm-cook' })
    assert.equal((await taskRow(`turnover:${dee.id}`))!.assigned_member_id, 'm-cook')
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '13:10'))
    const jobConversations = async (bookingId: string) => (await db.prepare("SELECT id FROM conversations WHERE kind = 'team' AND booking_id = ?").bind(bookingId).all<{ id: string }>()).results.map(row => row.id)
    // The other is the chat the owner started about the stay.
    assert.deepEqual((await jobConversations(dee.id)).sort(), [thread.id, aboutStay.id].sort())
    const handedOver = (await automatic(thread.id)).slice(-2)
    const release = await db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(thread.id, `released:${turnover.id}`).first<string>('id')
    assert.deepEqual(handedOver.map(message => message.key), [`released:${turnover.id}`, jobKey(turnover, release!)])
    assert.match(handedOver[0]!.body, /^Cam has this job now: /)
    // Read in the reader's language, it names the job as it was posted.
    const weekday = (date: string, locale = 'en-US') => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${date}T00:00:00Z`))
    const handover = async (locale: string) => (await loadConversationPage(db, env, { conversationId: thread.id, userId: 'cook', locale }, { before: null, limit: 40 })).entries.flatMap(entry => entry.type === 'message' && entry.id === release ? [entry.body] : [])
    assert.deepEqual([await handover('en'), await handover('ja')], [[`Cam has this job now · Clean up after Dee’s group of 2 · Cabin · ${weekday(day(3))}`], [`Camさんが担当になりました · Deeさんのグループ2名の退室後に清掃 · Cabin · ${weekday(day(3), 'ja')}`]])
    assert.deepEqual((await readTeamThread(db, cook, thread.id)).participants.map(person => person.id).sort(), ['admin', 'cook', 'owner'])
    // The cleaner hears the job is no longer theirs.
    assert.deepEqual(await alerted(release!), ['cleaner@example.test'])
    // It opens their Tasks: the conversation is no longer theirs, to open or to answer.
    const told = await db.prepare("SELECT email_json FROM guest_thread_deliveries WHERE message_id = ? AND channel = 'email'").bind(release!).first<string>('email_json')
    assert.match(told!, new RegExp(`/dashboard/[^/"]+/tasks`))
    assert.doesNotMatch(told!, new RegExp(`/messages/${thread.id}|Reply`))
    const cookThreads = [thread]
    const beforeDone = (await automatic(thread.id)).length

    // The installed iPhone reads the sheet and closes it using its bearer session.
    const password = 'cook-task-fixture-password'
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('cook-account', 'cook', 'credential', 'cook', ?, 0, 0)").bind(await hashPassword(password)).run()
    const signed = await createAuth(env).api.signInEmail({ body: { email: 'cook@example.test', password }, asResponse: true })
    const token = signed.headers.get('set-auth-token')
    assert.ok(token)
    const app = new H3()
    app.get('/api/media/:asset_id', privateMediaRoute)
    app.get('/api/messages/:conversation_id', conversationRoute)
    const taskRoute = '/api/organizations/:organization_id/tasks/:task_id'
    app.post(`${taskRoute}/read`, readTaskRoute)
    app.post(`${taskRoute}/complete`, completeTaskRoute)
    const native = async (action: string, body: Record<string, unknown> | FormData): Promise<TaskView> => {
      const headers = new Headers({ authorization: `Bearer ${token}` })
      if (!(body instanceof FormData)) headers.set('content-type', 'application/json')
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/organizations/${ORG}/tasks/${turnover.id}/${action}`, {
        method: 'POST', headers, body: body instanceof FormData ? body : JSON.stringify(body),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json() as { task: TaskView }).task
    }
    const open = await native('read', {})
    assert.deepEqual([open.face, open.tag, open.avatar, open.note, open.outcome], ['photo', 'Turnover', null, null, null])
    assert.deepEqual([open.sheet.checkout, open.sheet.checkin], [
      { label: 'Checkout', time: '10:00 AM', guest: 'Dee' },
      { label: 'Check-in', time: '3:00 PM', guest: 'Lee · 1 guest' },
    ])
    // Done without a note is the cook's own message in the conversation, without alerts.
    const closed = await native('complete', { note: null })
    assert.equal(closed.status, 'done')
    assert.deepEqual(closed.outcome, { note: null, photos: [], closed_at: (await taskRow(`turnover:${dee.id}`))!.closed_at, closed_by: 'You' })
    const cookMessages = (await conversationPageFor(db, env, cook, cookThreads[0]!.id)).entries.filter(entry => entry.type === 'message').reverse()
    assert.deepEqual([cookMessages[0]!.author_user_id, cookMessages[0]!.automatic, cookMessages[0]!.body, cookMessages[0]!.deliveries], ['cook', false, 'Done', []])
    assert.equal((await taskRow(`turnover:${dee.id}`))!.status, 'done')
    // The cook's own message reads the conversation through for them and is unread for the hosts; the cleaner, no longer seated with it, never sees it.
    assert.equal(await isUnread(db, owner, cookThreads[0]!.id), true)
    assert.equal(await isUnread(db, cook, cookThreads[0]!.id), false)
    await assert.rejects(readTeamThread(db, cleaner, cookThreads[0]!.id), { status: 404, data: { code: 'THREAD_NOT_FOUND', field: 'conversation_id' } })
    await assert.rejects(conversationPageFor(db, env, cleaner, cookThreads[0]!.id), { status: 404 })
    // A reminder is sent once for a job: the cook, given it at 13:10 after today's reminders went, was told the job itself; a closed job is told about no more.
    assert.equal((await automatic(thread.id)).length, beforeDone)
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:00'))
    assert.equal((await automatic(thread.id)).length, beforeDone, 'a job a person closed is not told about again')

    const cookViewer = await taskViewer(cook)
    await reopenTask(db, cookViewer, turnover.id, { version: closed.version })
    const outcome = new FormData()
    outcome.set('note', 'Fresh towels are by the door.')
    const pixels = Uint8Array.from(await sharp({ create: { width: 4, height: 3, channels: 3, background: '#16a34a' } }).avif().toBuffer())
    outcome.append('photos', new File([pixels], 'towels.avif', { type: 'image/avif' }))
    const reported = await native('complete', outcome)
    assert.equal(reported.note, '“Fresh towels are by the door.”')
    assert.equal(reported.outcome?.photos.length, 1)
    // The same outcome read again: each read signs its own expiring photo links, so the photos compare by id.
    const outcomeIds = (outcome?: { photos: Array<{ id: string }> } | null) => outcome && { ...outcome, photos: outcome.photos.map(photo => photo.id) }
    assert.deepEqual(outcomeIds((await getTask(db, cookViewer, turnover.id)).outcome), outcomeIds(reported.outcome))
    const report = (await conversationPageFor(db, env, cook, cookThreads[0]!.id)).entries.find(entry => entry.type === 'message' && entry.body === reported.outcome?.note)
    assert(report?.type === 'message')
    assert.equal(report.photos[0]?.id, reported.outcome?.photos[0]?.id)

    // The cleaner, whose job it no longer is, neither lists nor finds its conversation; the hosts read it under its guest's name today.
    assert.deepEqual([(await jobRow(thread.id, 'cleaner'))[0], await found('clean up after dee’s group of 2')], [undefined, []])
    const zed = await updateStay(db, env, manager, dee.id, { version: dee.version, guest_name: 'Zed Park' }, 'en')
    assert.deepEqual((await jobRow(thread.id)).slice(0, 2), ['Clean up after Zed’s group of 2', 'Cabin'])
    await updateStay(db, env, manager, dee.id, { version: zed.version, guest_name: 'Dee' }, 'en')

    // With Tasks email off, missing APNs configuration records a push failure before any network request.
    const may = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'may', check_in_date: day(6), check_out_date: day(8), adults: 1, guest_name: 'May', guest_email: 'may@example.test', total_minor: 30_000 })
    const mayTask = (await taskRow(`turnover:${may.id}`))!
    const mayWakeIndex = queue.pending.findIndex(({ body }) => body.type === 'stay.changed' && body.booking_id === may.id)
    assert.notEqual(mayWakeIndex, -1)
    const [mayWake] = queue.pending.splice(mayWakeIndex, 1)
    assert.ok(mayWake?.body.type === 'stay.changed' && mayWake.body.task_ids.includes(mayTask.id))
    const cookSessionId = await db.prepare('SELECT id FROM session WHERE userId = ?').bind(cook.userId).first<string>('id')
    assert.ok(cookSessionId)
    const device = { kind: 'apns', token: 'ab'.repeat(32), environment: 'sandbox' } as const
    const deviceOwner = { userId: cook.userId, sessionId: cookSessionId }
    const { tasks: cookAlerts } = await getNotificationPreferences(db, cook.userId)
    await registerDevice(db, { ...device, ...deviceOwner })
    await setNotificationPreference(db, env, cook.userId, 'tasks', { email: false, whatsapp: false, push: true })
    const [firstMayDelivery] = await Promise.allSettled([queue.deliver(env, mayWake)])
    const mayThread = (await teamThreads(cook)).find(item => item.booking_id === may.id)!
    const mayPosts = await automatic(mayThread.id)
    assert.equal(mayPosts.length, 1)
    const [mayPost] = mayPosts
    assert.ok(mayPost)
    assert.equal(mayPost.key, jobKey(mayTask))
    const assignmentReceipts = db.prepare(`SELECT id, channel, provider, status, error, provider_message_id, updated_at
      FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert' ORDER BY id`)
    const apnsFailure = 'APNS_CONFIG_REQUIRED: APNS_KEY_ID is not configured for APNs delivery'
    const mayReceipts = (await assignmentReceipts.bind(mayPost.id).all()).results
    assert.deepEqual(mayReceipts.map(({ channel, provider, status, error, provider_message_id }) => ({ channel, provider, status, error, provider_message_id })), [{
      channel: 'push', provider: 'apns', status: 'failed', provider_message_id: null, error: apnsFailure,
    }])
    assert.ok(firstMayDelivery.status === 'rejected', 'the queue must reject the first delivery of the assignment with the failed push')
    assert.ok(firstMayDelivery.reason instanceof AggregateError)
    const [mayNotificationFailure] = firstMayDelivery.reason.errors
    assert.ok(mayNotificationFailure instanceof AggregateError && mayNotificationFailure.cause instanceof Error)
    assert.equal(mayNotificationFailure.cause.message, `Push delivery failed: ${apnsFailure}`)
    assert.ok(queue.pending.includes(mayWake))
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:00'))
    assert.deepEqual(await automatic(mayThread.id), mayPosts, 'redelivery preserves the original assignment post')
    assert.deepEqual((await assignmentReceipts.bind(mayPost.id).all()).results, mayReceipts)
    assert.equal((await taskRow(`turnover:${may.id}`))?.status, 'open')
    const mayPage = await conversationPageFor(db, env, cook, mayThread.id)
    assert.equal(mayPage.job_actions?.[mayPost.id], mayTask.id)
    const visibleMayPost = mayPage.entries.find(entry => entry.type === 'message' && entry.id === mayPost.id)
    assert.ok(visibleMayPost?.type === 'message')
    assert.deepEqual(visibleMayPost.deliveries.map(({ id, channel, status, error }) => ({ id, channel, status, error })), [{
      id: mayReceipts[0]!.id, channel: 'push', status: 'failed',
      error: 'iPhone notifications are unavailable. Ask your teammate to open the conversation in Blawby.',
    }])

    await unregisterDevice(db, device, deviceOwner)
    await setNotificationPreference(db, env, cook.userId, 'tasks', cookAlerts)

    // A cancelled stay cancels its job in the conversation at once.
    await markConversationRead(db, { organizationId: ORG, conversationId: mayThread.id, userId: 'cook' })
    await cancelStay(db, env, manager, may.id, { version: may.version, reason: 'Guest asked', financial_writes_allowed: false })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:05'))
    // The job's change is delivered again: the cancellation is still one notice.
    await queue.binding.send({ type: 'jobs.changed', organization_id: ORG, task_ids: [mayTask.id] })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:06'))
    assert.deepEqual((await automatic(mayThread.id)).map(message => message.key), [jobKey({ id: mayTask.id, product_id: cabin.id }), `cancelled:${mayTask.id}`])
    assert.equal(await db.prepare("SELECT COUNT(*) AS notices FROM messages WHERE organization_id = ? AND json_extract(payload_json, '$.key') = ?").bind(ORG, `cancelled:${mayTask.id}`).first('notices'), 1)
    assert.deepEqual((await jobRow(mayThread.id)).slice(0, 4), ['Clean up after May', 'Cabin', `Cancelled · ${weekday(day(8))}`, true])
    // The owner who cancelled the stay is not shown their own cancellation as unread; the cleaner is.
    assert.equal(await isUnread(db, owner, mayThread.id), false)
    assert.equal(await isUnread(db, cook, mayThread.id), true)
    // The owner edits a stay and Blawby later cancels it (its payment failed): its notice is addressed to the cleaner, so it is not unread for the owner.
    const june = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'june', check_in_date: day(9), check_out_date: day(11), adults: 1, guest_name: 'June', guest_email: 'june@example.test', total_minor: 30_000 })
    const juneWake = queue.pending.find(({ body }) => body.type === 'stay.changed' && body.booking_id === june.id)
    assert.ok(juneWake)
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:10'))
    const juneThread = (await teamThreads(cook)).find(item => item.booking_id === june.id)!
    const junePosts = await automatic(juneThread.id)
    const juneReceipts = assignmentReceipts.bind(junePosts[0]!.id)
    const acceptedJune = (await juneReceipts.all<{ channel: string; status: string; provider_message_id: string }>()).results
    assert.deepEqual(acceptedJune.map(({ channel, status }) => ({ channel, status })), [{ channel: 'email', status: 'sent' }])
    assert.match(acceptedJune[0]!.provider_message_id, /^log-only:email:/)
    await queue.deliver(env, juneWake)
    assert.deepEqual(await automatic(juneThread.id), junePosts)
    assert.deepEqual((await juneReceipts.all()).results, acceptedJune, 'redelivery preserves the accepted send')
    const renamed = await updateStay(db, env, manager, june.id, { version: june.version, guest_name: 'June Park' }, 'en')
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:11'))
    await markConversationRead(db, { organizationId: ORG, conversationId: juneThread.id, userId: 'cook' })
    // Posted before posts carried their job: its notice has the post's words alone, and the row reads them.
    await db.prepare("UPDATE messages SET payload_json = json_remove(payload_json, '$.job') WHERE conversation_id = ?").bind(juneThread.id).run()
    await cancelFailedCheckoutStay(db, env, { organizationId: ORG, bookingId: june.id, reason: 'The payment failed.', now: new Date().toISOString(),
      guard: { query: 'version = ?', params: [renamed.version] }, revokeReview: { query: 'SELECT 1', params: [] } })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:12'))
    const juneTask = (await taskRow(`turnover:${june.id}`))!
    assert.deepEqual([juneTask.status, (await automatic(juneThread.id)).at(-1)?.key], ['cancelled', `cancelled:${juneTask.id}`])
    const juneNotice = await db.prepare("SELECT body, json_type(payload_json, '$.job') AS job FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(juneThread.id, `cancelled:${juneTask.id}`).first()
    assert.deepEqual(juneNotice, { body: `Cancelled: Clean Cabin after June checks out, ${weekday(day(11))}, 10:00 AM.`, job: null })
    assert.deepEqual((await jobRow(juneThread.id)).slice(0, 4), ['Clean up after June', 'Cabin', juneNotice!.body, true])
    assert.equal(await isUnread(db, owner, juneThread.id), false)
    assert.equal(await isUnread(db, cook, juneThread.id), true)

    // A job the owner takes for themselves stays in its one conversation: it says so there, the job is posted for them and its morning reminder follows, once.
    const leeTurnover = (await taskRow(`turnover:${lee.id}`))!
    const ownerViewer = await taskViewer(principal('owner', 'owner'))
    await updateTask(db, ownerViewer, leeTurnover.id, { version: leeTurnover.version, assigned_member_id: 'm-owner' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '08:05'))
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '08:06'))
    const [leeThread, ...otherLeeThreads] = await jobConversations(lee.id)
    assert.deepEqual(otherLeeThreads, [])
    const leePosts = await automatic(leeThread!)
    assert.deepEqual(leePosts.map(message => message.key), [jobKey(leeTurnover),
      `released:${leeTurnover.id}`, jobKey(leeTurnover, leePosts[1]!.id),
      `released:${leeTurnover.id}:${leePosts[2]!.id}`, jobKey(leeTurnover, leePosts[3]!.id),
      `reminder:${leeTurnover.id}:morning:${day(5)}`])
    assert.match(leePosts[3]!.body, /^Olive has this job now: /)

    // A person's own message in a job conversation counts as unread for the others, from where they read.
    await markConversationRead(db, { organizationId: ORG, conversationId: thread.id, userId: 'cook' })
    assert.equal(await isUnread(db, cook, thread.id), false)
    await sendConversationMessage(env, { ...await resolveConversationAccess(db, owner.userId, thread.id), userId: owner.userId, body: 'Thanks Cam', photos: [], idempotencyKey: 'thanks-cam', senderName: 'Olive Owner' })
    assert.equal(await isUnread(db, cook, thread.id), true)
    assert.equal(await isUnread(db, owner, thread.id), false)

    // Dee writes that the AC blows warm air, with a photo.
    const deeConversation = (await db.prepare("SELECT id FROM conversations WHERE booking_id = ? AND kind = 'booking'").bind(dee.id).first<string>('id'))!
    const [acPhoto] = await uploadMessagePhotos(db, env, ORG, [{ bytes: pixels, filename: 'ac.avif' }], { source: 'external', userId: null })
    await appendMessage(db, { id: 'ac-report', conversationId: deeConversation, authorKind: 'guest', authorUserId: null, body: 'The AC is blowing warm air.' },
      messagePhotoPlacements(ORG, 'ac-report', [acPhoto!], new Date().toISOString()))
    // The owner's conversation offers to make a maintenance job of it, at the place it is about; only Dee's own words are hers to report.
    const deePage = await conversationPageFor(db, env, owner, deeConversation)
    assert.deepEqual(deePage.maintenance, { product_id: cabin.id, location_id: 'cabin-site', guest: 'Dee' })
    assert.deepEqual(deePage.entries.flatMap(entry => entry.type === 'message' && entry.author_kind === 'guest' ? [entry.id] : []), ['ac-report'])
    // Repair goes to the maintenance member, an owner or an admin, at the cabin or its location.
    const options = await maintenanceOptions(db, { organizationId: ORG, userId: 'owner' })
    assert.deepEqual(options.assignees.map(person => person.id).sort(), ['m-admin', 'm-fixer', 'm-owner'])
    assert.deepEqual(options.places, [{ product_id: cabin.id, location_id: 'cabin-site', label: 'Cabin' }, { product_id: null, location_id: 'cabin-site', label: 'Pine Cabin' }])
    // The owner moves a stay to another home the cook also cleans: the job posted again for that home is read for the owner, who moved it, and unread for the cook.
    const studio = await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, product: {
      kind: 'stay', name: 'Studio', variants: [{ name: 'Studio', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'cabin-site', check_in_time: '15:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-cook' },
    } })
    const kitCheckout = day(16)
    const kit = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'kit', check_in_date: day(14), check_out_date: kitCheckout, adults: 1, guest_name: 'Kit', guest_email: 'kit@example.test', total_minor: 30_000 })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:20'))
    const kitThread = (await teamThreads(cook)).find(item => item.booking_id === kit.id)!
    await markConversationRead(db, { organizationId: ORG, conversationId: kitThread.id, userId: 'cook' })
    await moveStay(db, env, manager, kit.id, { version: kit.version, product_id: studio.id }, 'en')
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:21'))
    const kitTask = (await taskRow(`turnover:${kit.id}`))!
    const kitPosts = await automatic(kitThread.id)
    const checkoutDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(kitCheckout))
    assert.deepEqual([kitPosts.length, kitPosts.at(-1)?.key.startsWith(`${jobKey({ id: kitTask.id, product_id: studio.id })}:after:`), kitPosts.at(-1)?.body],
      [2, true, `Clean Studio after Kit checks out, ${checkoutDay}, 10:00 AM.`])
    assert.equal(await isUnread(db, owner, kitThread.id), false)
    assert.equal(await isUnread(db, cook, kitThread.id), true)
    // Moved again and cancelled before that move is posted: the cook, last told of Studio, is told Studio is cancelled.
    const kitVersion = async () => (await db.prepare('SELECT version FROM bookings WHERE id = ?').bind(kit.id).first<number>('version'))!
    await moveStay(db, env, manager, kit.id, { version: await kitVersion(), product_id: cabin.id }, 'en')
    await cancelStay(db, env, manager, kit.id, { version: await kitVersion(), reason: 'Guest asked', financial_writes_allowed: false })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:22'))
    assert.deepEqual(await db.prepare("SELECT body, json_extract(payload_json, '$.job.home') AS home, json_extract(payload_json, '$.job.status') AS status FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(kitThread.id, `cancelled:${kitTask.id}`).first(),
      { body: `Cancelled: Clean Studio after Kit checks out, ${checkoutDay}, 10:00 AM.`, home: 'Studio', status: 'cancelled' })
    const repair = { kind: 'maintenance', title: 'AC not cooling', product_id: cabin.id, location_id: 'cabin-site', source_message_id: 'ac-report', due_at: at(day(5), '17:00').toISOString() }
    await assert.rejects(createTask(db, ownerViewer, { ...repair, assigned_member_id: 'm-cleaner', idempotency_key: 'ac-cleaner' }), { status: 422, data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
    await assert.rejects(createTask(db, ownerViewer, { ...repair, product_id: null, location_id: null, assigned_member_id: 'm-fixer', idempotency_key: 'ac-nowhere' }), { status: 422, data: { code: 'TASK_LOCATION_REQUIRED', field: 'location_id' } })
    await assert.rejects(createTask(db, ownerViewer, { ...repair, idempotency_key: 'ac-nobody' }), { status: 422, data: { code: 'JOB_ASSIGNEE_REQUIRED', field: 'assigned_member_id' } })
    const { task: ac } = await createTask(db, ownerViewer, { ...repair, assigned_member_id: 'm-fixer', idempotency_key: 'ac' })
    // Stored as the job of the guest's message, at the cabin, Fran's.
    assert.deepEqual(await db.prepare('SELECT kind, subject_type, subject_id, product_id, location_id, assigned_member_id, claim_role FROM tasks WHERE id = ?').bind(ac.id).first(),
      { kind: 'maintenance', subject_type: 'message', subject_id: 'ac-report', product_id: cabin.id, location_id: 'cabin-site', assigned_member_id: 'm-fixer', claim_role: null })

    const readToday = async (input: Parameters<typeof prepareToday>[0]) => { const plan = prepareToday(input); return plan.read(await executeBatch(db, plan.queries)) }
    const beforePost = await readToday({ slug: ORG, userId: owner.userId, range: 'today', now: at(day(5), '09:00'), document: true })
    const repairItem = `task:${ac.id}`
    // The owner can open the repair. Only the assignee gets a separate Done control.
    const repairDetailAction = beforePost.document?.screen.layout.body.children?.flatMap(section => section.children ?? [])
      .find(card => card.id === `today-item:${repairItem}`)?.action
    assert.ok(repairDetailAction?.kind === 'route')
    const repairDetail = resolveDashboardRoute(repairDetailAction.to)
    assert.ok(repairDetail?.id === 'organization-task')
    const unavailableLabel = platformText('en', 'cms.task_conversation_unavailable')
    const pendingRepair = await readTaskDetail(repairDetail.documentPath)
    assert.deepEqual(pendingRepair.find(row => row.id === 'job-conversation-unavailable'),
      { id: 'job-conversation-unavailable', group: 'links', label: unavailableLabel })
    assert.equal(pendingRepair.some(row => row.id === 'conversation'), false)

    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '09:00'))

    // Fran's job is posted in the cabin's conversation with Fran and every owner and admin, with what Dee wrote and Dee's photo.
    const fixer = principal('fixer', 'maintenance', 'm-fixer')
    const [repairThread, ...otherRepairThreads] = await teamThreads(fixer)
    assert.deepEqual([otherRepairThreads.length, repairThread!.booking_id, repairThread!.participants.map(person => person.id).sort()], [0, null, ['admin', 'fixer', 'owner']])
    const postedRepair = await readTaskDetail(repairDetail.documentPath)
    assert.equal(postedRepair.some(row => row.id === 'job-conversation-unavailable' || row.label === unavailableLabel), false)
    const conversationTo = `/dashboard/${ORG}/messages/${repairThread!.id}`
    const repairConversation = `${conversationTo}?${new URLSearchParams({ back: repairDetailAction.to })}`
    assert.deepEqual(postedRepair.find(row => row.to === repairConversation),
      { id: 'conversation', group: 'links', label: platformText('en', 'cms.open_conversation'), to: repairConversation, pill_action: true, icon: 'i-lucide-message-circle' })
    assert.equal((await db.prepare('SELECT location_id FROM conversations WHERE id = ?').bind(repairThread!.id).first<string>('location_id')), 'cabin-site')
    const repairPage = await conversationPageFor(db, env, fixer, repairThread!.id)
    const post = repairPage.entries.find(entry => entry.type === 'message' && entry.job)
    assert(post?.type === 'message')
    assert.equal(post.body, `Maintenance at Cabin: AC not cooling.\nDue ${ac.sheet.date}\nDee wrote: “The AC is blowing warm air.”`)
    assert.equal(post.photos.length, 1)
    // The reminder's row says when it is due, not the home and the work again.
    const repairDue = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(repair.due_at))
    assert.deepEqual(await jobRow(repairThread!.id), ['AC not cooling', 'Cabin', `Due ${repairDue}`, true, 'i-lucide-house'])
    // Its Done is on the post, for Fran.
    assert.deepEqual(repairPage.job_actions, { [post.id]: ac.id })
    // The cleaner, who looks after the cabin, does not see repair work; Fran sees only her own.
    await assert.rejects(getTask(db, cleanerViewer, ac.id), { status: 404 })
    const fixerViewer = await taskViewer(fixer)
    assert.deepEqual([(await getTask(db, fixerViewer, ac.id)).tag, (await getTask(db, fixerViewer, ac.id)).place], ['Maintenance', 'Cabin'])
    // Fran's Today has the card: it opens the job's conversation and closes in one tap.
    const fixerToday = await readToday({ slug: ORG, userId: 'fixer', range: 'today', now: at(day(5), '09:00'), document: true })
    const card = fixerToday.cards.find(item => item.id === `task:${ac.id}`)
    const repairBack = `/dashboard/${ORG}`
    assert.deepEqual([card?.when, card?.headline, card?.line, card?.to, card?.done?.path],
      ['Maintenance · Due today', 'AC not cooling', 'Cabin', `${conversationTo}?${new URLSearchParams({ back: repairBack })}`, `/api/organizations/${ORG}/tasks/${ac.id}/complete`])
    const sections = fixerToday.document?.screen.layout.body.children
    assert.equal(sections?.find(node => node.id === 'today-title')?.text, 'You have 1 task')
    const cards = sections?.filter(node => node.role === 'list').flatMap(node => node.children ?? [])
    assert.deepEqual(cards?.map(node => node.id), [`today-item:task:${ac.id}`])
    const openRepair = cards?.[0]?.children?.find(node => node.id === `open:task:${ac.id}`)?.action
    const completeRepair = cards?.[0]?.children?.find(node => node.id === `today-item-done:task:${ac.id}`)?.action
    assert.ok(openRepair?.kind === 'route' && completeRepair?.kind === 'submit')
    assert.equal(openRepair.to, card?.to)
    const repairRoute = resolveDashboardRoute(openRepair.to)
    assert.ok(repairRoute?.id === CONVERSATION_LEVEL_ID)
    assert.deepEqual([repairRoute.org, repairRoute.over], [ORG, repairBack])
    assert.deepEqual([completeRepair.method, completeRepair.endpoint], ['POST', card?.done?.path])

    // Fran finishes with a note and a photo: her own message in the job's conversation, read back as the task's outcome.
    const fixed = await closeTask(db, fixerViewer, ac.id, { status: 'done', env, note: 'Replaced the capacitor; cooling again.', photos: [{ bytes: pixels, filename: 'fixed.avif' }] })
    assert.equal(fixed.status, 'done')
    const finished = (await conversationPageFor(db, env, owner, repairThread!.id)).entries.find(entry => entry.type === 'message' && entry.body === 'Replaced the capacitor; cooling again.')
    assert(finished?.type === 'message')
    assert.deepEqual([finished.author_user_id, finished.photos.length], ['fixer', 1])
    assert.deepEqual((await getTask(db, ownerViewer, ac.id)).outcome?.photos.map(photo => photo.id), finished.photos.map(photo => photo.id))
    const repairs = await listTasks(db, ownerViewer, { range: 'history', assignee: 'all', q: 'AC not cooling' })
    const closedRepair = repairs.sections.flatMap(section => section.tasks).find(task => task.id === ac.id)
    assert.deepEqual(closedRepair?.outcome?.photos.map(photo => photo.id), finished.photos.map(photo => photo.id))

    // A repair given back to Fran after someone else had it is announced to her again.
    const { task: hinge } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Gate hinge', location_id: 'cabin-site', assigned_member_id: 'm-fixer', idempotency_key: 'hinge' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:00'))
    const handedOff = await updateTask(db, ownerViewer, hinge.id, { version: hinge.version, assigned_member_id: 'm-admin' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:05'))
    const handedBack = await updateTask(db, ownerViewer, hinge.id, { version: handedOff.version, assigned_member_id: 'm-fixer' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:10'))
    const hingePosts = (await automatic(repairThread!.id)).map(message => message.key).filter(key => key.includes(hinge.id))
    assert.equal(hingePosts.filter(key => key.startsWith(jobKey(hinge))).length, 2, `posts: ${hingePosts.join(', ')}`)
    // Of the repairs in one conversation, the row is the open one's: AC is done and the hinge, posted since, is not.
    assert.deepEqual(await jobRow(repairThread!.id), ['Gate hinge', 'Pine Cabin', '', true, 'i-lucide-list-checks'])
    const { task: lamp } = await createTask(db, ownerViewer, { ...repair, title: 'Porch lamp', source_message_id: undefined, notes: 'Bulbs are in the shed.', assigned_member_id: 'm-fixer', idempotency_key: 'lamp' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:11'))
    assert.equal((await jobRow(repairThread!.id))[0], 'Porch lamp')
    await updateTask(db, ownerViewer, hinge.id, { version: handedBack.version, title: 'Squeaky gate' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:12'))
    assert.deepEqual((await listConversations(db, ORG, { userId: 'fixer', q: 'gate hinge' })).map(row => row.id), [repairThread!.id], 'a renamed repair is found by the title it was posted with')
    assert.deepEqual((await listConversations(db, ORG, { userId: 'fixer', q: 'hinge capacitor' })).map(row => row.id), [repairThread!.id], 'by its title and what was written under it together')
    assert.deepEqual((await listConversations(db, ORG, { userId: 'fixer', q: 'Squeaky gate' })).map(row => row.id), [repairThread!.id], 'and by the title its row shows now')
    // The lamp is done: Fran's "Done" is the lamp's, not the gate's, which is still open.
    const lit = await closeTask(db, fixerViewer, lamp.id, { status: 'done', env })
    assert.deepEqual(await jobRow(repairThread!.id), ['Squeaky gate', 'Pine Cabin', 'Porch lamp · Done', false, 'i-lucide-list-checks'])
    // With nothing open, the row is the last job and how it ended.
    const passed = await closeTask(db, fixerViewer, hinge.id, { status: 'skipped', env })
    assert.deepEqual((await jobRow(repairThread!.id)).slice(0, 4), ['Squeaky gate', 'Pine Cabin', 'Skipped', false])
    // Reopened, the lamp is what is left to do, over the gate's "Skipped"; closed and reopened itself, it is when it is due and its notes.
    const relit = await reopenTask(db, fixerViewer, lamp.id, { version: lit.version })
    assert.deepEqual((await jobRow(repairThread!.id)).slice(0, 4), ['Porch lamp', 'Cabin', 'Squeaky gate · Skipped', false])
    const again = await reopenTask(db, fixerViewer, lamp.id, { version: (await closeTask(db, fixerViewer, relit.id, { status: 'done', env })).version })
    assert.deepEqual((await jobRow(repairThread!.id)).slice(0, 4), ['Porch lamp', 'Cabin', `Due ${repairDue}\nBulbs are in the shed.`, true])
    const matchingRepairs = await listTasks(db, fixerViewer, { range: 'today', assignee: 'all', kind: 'maintenance', q: 'bulbs' }, at(day(5), '10:12'))
    assert.deepEqual(matchingRepairs.sections.flatMap(section => section.tasks.map(task => [task.id, task.card?.detail])),
      [[lamp.id, 'Bulbs are in the shed.']])
    await closeTask(db, fixerViewer, again.id, { status: 'done', env })
    await reopenTask(db, fixerViewer, hinge.id, { version: passed.version })
    // Fran stops doing maintenance: her open repair goes to the owner, she is told it is no longer hers, and it leaves her view.
    await db.prepare("UPDATE member SET role = 'cleaner' WHERE id = 'm-fixer'").run()
    await reconcileResponsibilities(env, db, { organizationId: ORG })
    assert.equal(await db.prepare('SELECT assigned_member_id FROM tasks WHERE id = ?').bind(handedBack.id).first<string>('assigned_member_id'), 'm-owner')
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:15'))
    assert.equal((await automatic(repairThread!.id)).filter(message => message.key.startsWith(`released:${hinge.id}`)).length, 2, 'released again after it came back')
    await assert.rejects(getTask(db, await taskViewer(principal('fixer', 'cleaner', 'm-fixer')), handedBack.id), { status: 404 })
    // What Fran reads is the repair as her post named it, whatever it is called since.
    const mine = ['Gate hinge', 'Pine Cabin', 'Olive has this job now', true]
    assert.deepEqual((await jobRow(repairThread!.id, 'fixer')).slice(0, 4), mine)
    const oiled = await getTask(db, ownerViewer, hinge.id)
    await updateTask(db, ownerViewer, hinge.id, { version: oiled.version, title: 'Oiled latch' })
    assert.deepEqual((await jobRow(repairThread!.id, 'fixer')).slice(0, 4), mine)
    assert.ok((await listConversations(db, ORG, { userId: 'owner', q: 'gate hinge' })).some(row => row.id === repairThread!.id))
    assert.ok((await listConversations(db, ORG, { userId: 'owner', q: 'oiled latch' })).some(row => row.id === repairThread!.id))
    assert.deepEqual(await listConversations(db, ORG, { userId: 'fixer', q: 'oiled latch' }), [])
    await db.prepare("UPDATE member SET role = 'maintenance' WHERE id = 'm-fixer'").run()
    // Doing maintenance again she sees the lamp she fixed, which titles the row; the notice under it names the repair it is about.
    assert.deepEqual((await jobRow(repairThread!.id, 'fixer')).slice(0, 4), ['Porch lamp', 'Cabin', 'Olive has this job now · Gate hinge · Pine Cabin', true])
    // Taken from her and renamed in one edit, the tap is still the one she had, in her row and in the notice; the words of its post stay hers to find.
    const { task: tap } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Dripping tap', location_id: 'cabin-site', assigned_member_id: 'm-fixer', notes: 'Washers are in the shed.', idempotency_key: 'tap' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:16'))
    const taken = await updateTask(db, ownerViewer, tap.id, { version: tap.version, assigned_member_id: 'm-admin', title: 'Burst pipe' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:17'))
    assert.equal((await jobRow(repairThread!.id, 'fixer'))[2], 'Ada has this job now · Dripping tap · Pine Cabin')
    const tapNotice = await db.prepare("SELECT body, payload_json FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(repairThread!.id, `released:${tap.id}`).first<{ body: string; payload_json: string }>()
    assert.deepEqual([tapNotice!.body, JSON.parse(tapNotice!.payload_json).job.title], ['Ada has this job now: Maintenance at Pine Cabin: Dripping tap.', 'Dripping tap'])
    const heard = async (userId: string, q: string) => (await listConversations(db, ORG, { userId, q })).some(row => row.id === repairThread!.id)
    assert.deepEqual([await heard('fixer', 'burst pipe'), await heard('fixer', 'dripping washers'), await heard('owner', 'dripping washers')], [false, true, true])
    await closeTask(db, ownerViewer, taken.id, { status: 'skipped', env })
    // Two open repairs: the row is the newer one's, and the reminder under it names the older one it is about.
    const { task: step } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Loose step', location_id: 'cabin-site', assigned_member_id: 'm-fixer', due_at: repair.due_at, idempotency_key: 'step' })
    await queue.drain(env, 'jobs.changed')
    const { task: door } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Stuck door', location_id: 'cabin-site', assigned_member_id: 'm-fixer', idempotency_key: 'door' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:18'))
    assert.ok((await automatic(repairThread!.id)).at(-1)!.key.startsWith(`reminder:${step.id}:`))
    assert.deepEqual((await jobRow(repairThread!.id, 'fixer')).slice(0, 4), ['Stuck door', 'Pine Cabin', 'Today: maintenance at Pine Cabin: Loose step.', true])
    for (const { id } of [step, door]) await closeTask(db, ownerViewer, id, { status: 'skipped', env })

    // When Fran leaves, her open repair goes to the owner, found by role even when the owner holds two.
    await db.prepare("UPDATE member SET role = 'owner,maintenance' WHERE id = 'm-owner'").run()
    const { task: leak } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Tap drips', location_id: 'cabin-site', assigned_member_id: 'm-fixer', idempotency_key: 'leak' })
    await db.prepare("DELETE FROM member WHERE id = 'm-fixer'").run()
    await reconcileResponsibilities(env, db, { organizationId: ORG })
    assert.equal(await db.prepare('SELECT assigned_member_id FROM tasks WHERE id = ?').bind(leak.id).first<string>('assigned_member_id'), 'm-owner')

    // A home's turnover checklist (#2091): Done names what is missing, counts follow only a same-day arrival, and the submission is one message.
    // A reference photo is uploaded for the checklist and stored privately: its link is signed, and it is never a library asset.
    const reference = (await storePrivateHomePhoto(db, env, { purpose: 'checklist', organizationId: ORG, userId: 'owner', productId: cabin.id, idempotencyKey: 'bed-reference', sourceFileId: 'bed-file', file: async () => ({ buffer: pixels, contentType: 'image/avif', filename: 'bed.avif' }) })).asset_id
    assert.equal((await db.prepare('SELECT public_url FROM media_assets WHERE id = ?').bind(reference).first('public_url')), null)
    const replayedReference = await storePrivateHomePhoto(db, env, { purpose: 'checklist', organizationId: ORG, userId: 'owner', productId: cabin.id, idempotencyKey: 'bed-reference', sourceFileId: 'bed-file',
      file: async () => { throw new Error('The original attachment URL has expired') } })
    assert.equal(replayedReference.asset_id, reference)
    await assert.rejects(storePrivateHomePhoto(db, env, { purpose: 'checklist', organizationId: ORG, userId: 'owner', productId: 'not-a-home',
      file: async () => { throw new Error('Invalid home must be refused before resolving its file') } }), { status: 404 })
    const saved = await saveHomeChecklist(db, env, manager, cabin.id, { items: [
      { title: 'Bed made', type: 'confirm', photo_required: true, reference_photo_id: reference },
      { title: 'TV remote', type: 'confirm', photo_required: false, reference_photo_id: null },
      { title: 'Bath towels', type: 'count', minimum: 1, per_guest: true, baseline: 2, photo_required: false, reference_photo_id: null },
      { title: 'Spare toilet paper', type: 'count', minimum: 2, per_guest: false, photo_required: false, reference_photo_id: null },
    ], expected_revision: checklistRevision([]) })
    assert.equal(saved.items[0]!.reference_photo?.id, reference)
    const [bed, remote, towels, paper] = saved.items.map(item => item.id) as [string, string, string, string]
    // A save made against an older read is refused; a copy gives another home the same items and reference photo.
    await assert.rejects(saveHomeChecklist(db, env, manager, cabin.id, { items: [], expected_revision: checklistRevision([]) }), { status: 409, data: { code: 'CHECKLIST_CHANGED', field: 'expected_revision' } })
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('loft-site', ?, 'loft', 'Loft', 'active', ?, '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG, BUSINESS_ZONE).run()
    const loft = await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, product: {
      kind: 'stay', name: 'Loft', variants: [{ name: 'Loft', prices: [{ unit_amount: 12_000, currency: 'USD' }] }],
      stay: { location_id: 'loft-site', check_in_time: '15:00', check_out_time: '10:00', max_guests: 2, min_nights: 1, assigned_member_id: 'm-owner' },
    } })
    assert.deepEqual((await copyHomeChecklist(db, env, manager, cabin.id, { product_ids: [loft.id] })).product_ids, [loft.id])
    // The same items and reference photo; each read makes its own expiring links.
    const withoutLinks = (items: typeof saved.items) => items.map(({ reference_photo, ...item }) => ({ ...item, reference_photo: reference_photo?.id ?? null }))
    assert.deepEqual(withoutLinks((await readHomeChecklist(db, env, manager, loft.id)).items), withoutLinks(saved.items))
    const ann = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'ann', check_in_date: day(10), check_out_date: day(12), adults: 2, guest_name: 'Ann', guest_email: 'ann@example.test', total_minor: 30_000 })
    const bo = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'bo', check_in_date: day(42), check_out_date: day(43), adults: 3, children: 1, guest_name: 'Bo', guest_email: 'bo@example.test', total_minor: 15_000 })
    const annTurnover = (await taskRow(`turnover:${ann.id}`))!
    const required = async () => (await getTask(db, cookViewer, annTurnover.id)).checklist!
    const laterArrival = await required()
    assert.deepEqual([laterArrival.arrival, laterArrival.arrival_label, laterArrival.items.find(item => item.id === towels)!.required], [null, 'No same-day arrival', 2])
    await cancelStay(db, env, manager, bo.id, { version: bo.version, reason: 'Plans changed', financial_writes_allowed: false })
    const cy = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'cy', check_in_date: day(12), check_out_date: day(14), adults: 3, children: 1, guest_name: 'Cy', guest_email: 'cy@example.test', total_minor: 15_000 })
    const sameDayArrival = await required()
    assert.deepEqual([sameDayArrival.arrival, sameDayArrival.items.find(item => item.id === towels)!.required], [{ guests: 4, check_in_date: day(12) }, 4])
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:20'))
    // The cleaner's job message opens the home's checklist.
    const annThread = (await teamThreads(cook)).find(item => item.booking_id === ann.id)!
    const offered = await conversationPageFor(db, env, cook, annThread.id)
    const assignment = offered.entries.find(entry => entry.type === 'message' && entry.job)
    assert.ok(assignment)
    assert.deepEqual(offered.job_checklists, [assignment.id])
    const submit = async (body: FormData) => app.request(Object.assign(new Request(`https://proof.example/api/organizations/${ORG}/tasks/${annTurnover.id}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body,
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const phonePhoto = Uint8Array.from(await sharp({ create: { width: 2700, height: 1800, channels: 3, background: '#16a34a' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer())
    const answers = (withBedPhoto: boolean, source = phonePhoto) => {
      const form = new FormData()
      form.set('checklist', JSON.stringify({ items: [{ id: bed, confirmed: true }, { id: remote, confirmed: true }, { id: towels, counted: 4 }, { id: paper, counted: 1 }] }))
      if (withBedPhoto) form.append(`photo:${bed}`, new File([source], 'bed.jpg', { type: 'image/jpeg' }))
      return form
    }
    // Cy's card says the home is not cleaned yet, from the stored turnover; once Cy has arrived, the open job is no longer open work.
    const cyCard = async (when: Date) => (await readToday({ slug: ORG, userId: 'owner', range: 'upcoming', now: when })).cards.find(item => item.id === `booking:${cy.id}`)
    // The clean is the home's host's own: nobody has to confirm it.
    assert.match((await cyCard(at(day(9), '09:00')))!.line ?? '', /Not cleaned yet(?! · no cleaner confirmed)/)
    const afterArrival = at(day(12), '16:00')
    assert.match((await getTask(db, cookViewer, annTurnover.id, afterArrival)).status_line ?? '', /^Not marked done/)
    assert.ok(!(await listTasks(db, cookViewer, { range: 'today', assignee: 'all' }, afterArrival)).sections.some(section => section.tasks.some(task => task.id === annTurnover.id)), 'a lapsed turnover is not open work')
    // The installed app's empty Done: a cleaner is told to update, whatever the client.
    const bare = await submit(new FormData())
    assert.equal(bare.status, 422)
    assert.deepEqual(await bare.json().then(body => [(body as { data: { code: string } }).data.code, (body as { message: string }).message]), ['CHECKLIST_REQUIRED', 'This home has a cleaning checklist. Update Blawby to complete it.'])
    const refused = await submit(answers(false))
    assert.equal(refused.status, 422)
    assert.deepEqual((await refused.json() as { data: unknown }).data, { code: 'CHECKLIST_INCOMPLETE', field: 'checklist', missing: [{ id: bed, title: 'Bed made', missing: 'photo' }] })
    assert.equal((await taskRow(`turnover:${ann.id}`))!.status, 'open')
    const invalidPhoto = await submit(answers(true, new TextEncoder().encode('Not a photo')))
    assert.equal(invalidPhoto.status, 422)
    assert.partialDeepStrictEqual(await invalidPhoto.json(), { message: 'bed.jpg is not a JPEG, PNG, WebP, GIF or AVIF photo.' })
    assert.equal((await taskRow(`turnover:${ann.id}`))!.status, 'open')
    const accepted = await submit(answers(true))
    assert.equal(accepted.status, 200, await accepted.clone().text())
    assert.equal((await taskRow(`turnover:${ann.id}`))!.status, 'done')
    const submittedPage = await conversationPageFor(db, env, owner, annThread.id)
    const submitted = submittedPage.entries.filter(entry => entry.type === 'message' && !entry.automatic)
    assert.equal(submitted.length, 1, 'one message carries the whole checklist')
    // Its photos were taken at the home's time, which a reader in another zone (the dashboard regroups in its own) still reads.
    const takenAt = formatTimestamp(submitted[0]!.sent_at, 'en', ZONE, { hour: 'numeric', minute: '2-digit' })
    assert.equal(submitted[0]!.type === 'message' && submitted[0]!.time, takenAt)
    const readerRows = groupConversationEntries(submittedPage.entries, messageTimes('Asia/Bangkok', new Date(), 'en', { today: 'Today', yesterday: 'Yesterday' }))
    const readerCard = readerRows.find(entry => entry.type === 'message' && entry.checklist)
    assert.equal(readerCard?.type === 'message' && readerCard.time, takenAt)
    // The host reads who submitted it, to follow up with them.
    assert.equal(submitted[0]?.type === 'message' && submitted[0].assigned_user_id, cook.userId)
    const submittedCard = submitted[0]!.type === 'message' ? submitted[0]!.checklist! : null
    assert.deepEqual(submittedCard && [submittedCard.summary, submittedCard.items[0]!.id, submittedCard.items[0]!.shortage, submittedCard.items.find(item => item.id === towels)!.required], ['3 of 4 done · 1 short', paper, 1, 4])
    assert.match((await cyCard(at(day(9), '09:00')))!.line ?? '', /Ready · shortage flagged/)
    assert.equal(submittedCard!.items.find(item => item.id === bed)!.photo?.id, submitted[0]!.type === 'message' ? submitted[0]!.photos[0]!.id : null)
    const checklistPhoto = submittedCard!.items.find(item => item.id === bed)!.photo!
    const checklistPhotoResponse = await app.request(Object.assign(new Request(checklistPhoto.url), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(checklistPhotoResponse.status, 200)
    assert.equal(checklistPhotoResponse.headers.get('content-type'), 'image/jpeg')
    const storedPhoto = await checklistPhotoResponse.arrayBuffer()
    assert.deepEqual(new Uint8Array(storedPhoto), phonePhoto)
    const { info } = await sharp(storedPhoto).autoOrient().toBuffer({ resolveWithObject: true })
    assert.deepEqual([info.width, info.height], [1800, 2700])
    assert.equal(submitted[0]!.type === 'message' && submitted[0]!.photos[0]!.previewUrl, undefined)
    // A submission keeps its own reference after the editor removes the home's reference.
    for (const homeId of [cabin.id, loft.id]) {
      const editedChecklist = await readHomeChecklist(db, env, manager, homeId)
      await saveHomeChecklist(db, env, manager, homeId, { expected_revision: editedChecklist.revision,
        items: editedChecklist.items.map(({ reference_photo: _photo, ...item }) => ({ ...item, reference_photo_id: null })) })
    }
    const retainedCard = (await conversationPageFor(db, env, cook, annThread.id)).entries.find(entry => entry.type === 'message' && entry.checklist)
    const retainedPhoto = retainedCard?.type === 'message' ? retainedCard.checklist!.items.find(item => item.id === bed)!.reference_photo : null
    assert.equal(retainedPhoto?.id, reference)
    const retainedResponse = await app.request(Object.assign(new Request(retainedPhoto!.url), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(retainedResponse.status, 200)
    assert.deepEqual(new Uint8Array(await retainedResponse.arrayBuffer()), pixels)
    const unsignedReference = new URL(retainedPhoto!.url)
    unsignedReference.search = ''
    assert.equal((await app.request(Object.assign(new Request(unsignedReference), { runtime: { name: 'cloudflare', cloudflare: { env } } }))).status, 404)
    // An owner closes a job past the checklist, and its message says so.
    const reopened = await reopenTask(db, ownerViewer, annTurnover.id, { version: (await taskRow(`turnover:${ann.id}`))!.version })
    const closedWithoutChecklist = await closeTask(db, ownerViewer, annTurnover.id, { status: 'done', env })
    assert.equal(await db.prepare('SELECT body FROM messages WHERE dedupe_key = ?').bind(`task-closed:${annTurnover.id}:${reopened.version + 1}`).first<string>('body'), 'Done without the checklist')
    const closedDetail = resolveDashboardRoute(`/dashboard/${ORG}/tasks/${annTurnover.id}`)
    assert.ok(closedDetail?.id === 'organization-task')
    assert.equal((await readTaskDetail(closedDetail.documentPath)).find(row => row.id === 'conversation')?.to,
      `/dashboard/${ORG}/messages/${annThread.id}?${new URLSearchParams({ back: closedDetail.path })}`)

    // Section 8: the home's cleaners, first first. A clean goes to the first; Can't do it hands it to the next, then to the host.
    for (const [id, name] of [['cara', 'Cara Clean'], ['dot', 'Dot Dust']]) {
      await db.prepare('INSERT INTO user (id, name, email, "emailVerified", createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, name, `${id}@example.test`).run()
      await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'cleaner', 0)").bind(`m-${id}`, ORG, id).run()
    }
    const ownerPrincipal = principal('owner', 'owner,maintenance', 'm-owner')
    for (const memberId of ['m-dot', 'm-cara']) await setListingAccess(db, env, ownerPrincipal, { listingId: cabin.id, memberId, access: 'tasks' })
    const team = await setHomeCleaning(db, env, manager, cabin.id, { cleaner_ids: ['m-cara', 'm-dot'] })
    assert.deepEqual([team.cleaner_ids, team.host.member_id], [['m-cara', 'm-dot'], 'm-cook'])
    const cara = await taskViewer(principal('cara', 'cleaner')), dot = await taskViewer(principal('dot', 'cleaner'))
    const eve = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'eve', check_in_date: day(20), check_out_date: day(22), adults: 1, guest_name: 'Eve', guest_email: 'eve@example.test', total_minor: 30_000 })
    const fay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'fay', check_in_date: day(23), check_out_date: day(24), adults: 1, guest_name: 'Fay', guest_email: 'fay@example.test', total_minor: 15_000 })
    const eveClean = (await taskRow(`turnover:${eve.id}`))!
    assert.equal(eveClean.assigned_member_id, 'm-cara', 'a new clean goes to the first cleaner')
    assert.equal((await getTask(db, ownerViewer, eveClean.id)).confirmation?.label, 'Not confirmed yet')
    // A broken dashboard link stops alert preparation before there is an email receipt.
    const { tasks: originalAlerts } = await getNotificationPreferences(db, cara.principal.userId)
    await setNotificationPreference(db, env, cara.principal.userId, 'tasks', { email: true, whatsapp: false, push: false })
    const eveAlerts = db.prepare(`SELECT d.status, json_extract(d.email_json, '$.message.to') AS recipient
      FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id
      WHERE m.organization_id = ? AND json_extract(m.payload_json, '$.key') = ?
        AND d.purpose = 'owner_alert' AND d.channel = 'email'`).bind(ORG, jobKey(eveClean))
    await assert.rejects(postJobs({ ...env, NUXT_PUBLIC_PLATFORM_DOMAIN: 'ftp://proof.example' }, db, ORG, [eveClean.id], false, null),
      /NUXT_PUBLIC_PLATFORM_DOMAIN must be an HTTP or HTTPS URL/)
    assert.deepEqual((await eveAlerts.all()).results, [])
    await postJobs(env, db, ORG, [eveClean.id], false, null)
    assert.deepEqual((await eveAlerts.all()).results, [{ status: 'sent', recipient: 'cara@example.test' }])

    // Provider mode refuses the opted-in cleaner's reserved address before contacting Resend.
    const fayIndex = queue.pending.findIndex(({ body }) => body.type === 'stay.changed' && body.booking_id === fay.id)
    assert.notEqual(fayIndex, -1)
    const [fayWake] = queue.pending.splice(fayIndex, 1)
    assert.ok(fayWake)
    await assert.rejects(queue.deliver({ ...env, EMAIL_DELIVERY_MODE: 'provider', EMAIL_FROM: 'sender@proof.example', RESEND_API_KEY: undefined }, fayWake),
      /notifyTeamMessage failed/)
    const fayAssignment = db.prepare(`SELECT m.id AS message_id, c.id AS thread_id, d.id AS receipt_id, d.status, d.error,
        d.provider_message_id, json_extract(d.email_json, '$.message.to') AS recipient
      FROM conversations c JOIN messages m ON m.conversation_id = c.id
      LEFT JOIN guest_thread_deliveries d ON d.message_id = m.id AND d.purpose = 'owner_alert' AND d.channel = 'email'
      WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND m.author_kind = ?
        AND json_extract(m.payload_json, '$.key') LIKE 'job:%'`).bind(ORG, fay.id, PLATFORM_MESSAGE_AUTHOR_KIND)
    const { results: failedAssignment } = await fayAssignment.all<{ message_id: string; thread_id: string; receipt_id: string | null }>()
    const [failedPost] = failedAssignment
    assert.ok(failedPost?.receipt_id)
    assert.deepEqual(failedAssignment, [{
      message_id: failedPost.message_id, thread_id: failedPost.thread_id, receipt_id: failedPost.receipt_id,
      status: 'failed', error: 'RESERVED_TEST_EMAIL_DOMAIN: the recipient is on a reserved test domain that cannot receive mail',
      provider_message_id: null, recipient: 'cara@example.test',
    }])
    const upcomingAt = at(day(5), '10:30')
    await runOrganizationJobs(queue, env, db, ORG, upcomingAt)
    assert.deepEqual((await eveAlerts.all()).results, [{ status: 'sent', recipient: 'cara@example.test' }], 'redelivery leaves one assignment alert')
    assert.deepEqual((await fayAssignment.all()).results, failedAssignment, 'healthy redelivery preserves one assignment and its terminal receipt')
    assert.ok(ownerToken)
    const history = await app.request(Object.assign(new Request(`https://proof.example/api/messages/${encodeURIComponent(failedPost.thread_id)}?view=thread`, {
      headers: { authorization: `Bearer ${ownerToken}`, 'accept-language': 'en' },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(history.status, 200, await history.clone().text())
    const { conversation, entries } = await history.json() as ConversationPage
    assert.deepEqual([conversation.kind, conversation.booking_id], ['team', fay.id])
    assert.deepEqual(entries.flatMap(entry => entry.type === 'message' && entry.job ? [{
      id: entry.id, deliveries: entry.deliveries.map(({ id, channel, status, error }) => ({ id, channel, status, error })),
    }] : []), [{ id: failedPost.message_id, deliveries: [{
      id: failedPost.receipt_id, channel: 'email', status: 'failed',
      error: 'The email notification failed. Ask your teammate to check their email address.',
    }] }])
    await setNotificationPreference(db, env, cara.principal.userId, 'tasks', originalAlerts)
    // Each end of a multi-day clean keeps its own date and time across Tasks, Today and the assignment post.
    const localDay = (instant: Date) => new Intl.DateTimeFormat('en', { timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric' }).format(instant)
    const shortDate = new Intl.DateTimeFormat('en', { timeZone: ZONE, month: 'short', day: 'numeric' })
    const startDate = localDay(at(day(22), '10:00'))
    const deadline = `${localDay(at(day(23), '15:00'))}, 3:00 PM MT`
    const window = `10:00 AM MT · Due ${deadline}`
    const future = await listTasks(db, cara, { range: 'upcoming', assignee: 'me' }, upcomingAt)
    const task = future.sections.find(section => section.id === day(22))?.tasks.find(task => task.id === eveClean.id)
    assert.deepEqual([task?.sheet.date, task?.sheet.checkout?.time, task?.sheet.checkin?.time, task?.when], [startDate, '10:00 AM MT', deadline, window])
    const eveThread = (await teamThreads(owner)).find(item => item.booking_id === eve.id)
    assert.ok(eveThread)
    const upcoming = (await readToday({ slug: ORG, userId: cara.principal.userId, range: 'upcoming', now: upcomingAt })).cards.find(card => card.id === `task:${eveClean.id}`)
    assert.deepEqual([upcoming?.when, upcoming?.to], [`${startDate} · ${window}`, `/dashboard/${ORG}/messages/${eveThread.id}`])
    const assignmentPost = (await conversationPageFor(db, env, cara.principal, eveThread.id)).entries.find(entry => entry.type === 'message' && entry.job)
    assert.ok(assignmentPost?.type === 'message')
    const originalBody = `Clean Cabin after Eve checks out, ${startDate}, 10:00 AM MT. Due ${deadline}.`
    assert.equal(assignmentPost.body, originalBody)
    assert.equal((await jobRow(eveThread.id, 'cara'))[2], `Checkout: ${shortDate.format(at(day(22), '10:00'))}, 10:00 AM MT · Due ${deadline}`)

    // A stay edit changes the live card and inbox row before another post is sent.
    await updateStay(db, env, manager, eve.id, { version: eve.version, check_out_date: day(21) }, 'en')
    await updateStay(db, env, manager, fay.id, { version: fay.version, check_in_date: day(24), check_out_date: day(25) }, 'en')
    const updatedStart = localDay(at(day(21), '10:00'))
    const updatedDeadline = `${localDay(at(day(24), '15:00'))}, 3:00 PM MT`
    const updatedUpcoming = (await readToday({ slug: ORG, userId: cara.principal.userId, range: 'upcoming', now: upcomingAt })).cards.find(card => card.id === `task:${eveClean.id}`)
    assert.equal(updatedUpcoming?.when, `${updatedStart} · 10:00 AM MT · Due ${updatedDeadline}`)
    const activePost = (await conversationPageFor(db, env, cara.principal, eveThread.id)).entries.find(entry => entry.id === assignmentPost.id)
    const updatedBody = `Clean Cabin after Eve checks out, ${updatedStart}, 10:00 AM MT. Due ${updatedDeadline}.`
    assert.equal(activePost?.type === 'message' && activePost.body, updatedBody)
    const olderPage = await loadConversationPage(db, env, { conversationId: eveThread.id, userId: 'cara', installedApp: true },
      { before: assignmentPost.sequence + 1, limit: 40 })
    const pagedPost = olderPage.entries.find(entry => entry.id === assignmentPost.id)
    assert.equal(pagedPost?.type === 'message' && pagedPost.body, updatedBody)
    const updatedPreview = `Checkout: ${shortDate.format(at(day(21), '10:00'))}, 10:00 AM MT · Due ${updatedDeadline}`
    assert.equal((await jobRow(eveThread.id, 'cara'))[2], updatedPreview)
    const [installedRow] = await listConversations(db, ORG, { userId: 'cara', releasedApp: true, conversationIds: [eveThread.id] }, upcomingAt)
    assert.equal(installedRow?.preview, updatedBody)
    assert.equal((await automatic(eveThread.id)).find(message => message.id === assignmentPost.id)?.body, originalBody)
    await declineTask(db, cara, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version, reason: 'Away that week' })
    const reassigned = (await taskRow(`turnover:${eve.id}`))!
    assert.equal(reassigned.assigned_member_id, dot.memberId)
    // The assignment changes before the queue can seat the new cleaner and post the job.
    await assert.rejects(conversationPageFor(db, env, dot.principal, eveThread.id), { status: 404 })
    const handoverPlan = prepareTask(eveClean.id)
    const handoverDetail = async (viewer = dot) => {
      const membership = membershipBySlugQuery(ORG, viewer.principal.userId)
      const rows = await executeBatch(db, handoverPlan.queries.map(query => withViewer(membership, query)))
      const { can: { accept, decline } } = await handoverPlan.read(rows, viewer)
      const installed = prepareTask(eveClean.id, { view: 'json' })
      const installedRows = await executeBatch(db, installed.queries.map(query => withViewer(membership, query)))
      const { can } = await installed.read(installedRows, viewer)
      assert.deepEqual([can.accept, can.decline], [accept, decline], 'Installed job actions agree with the screen on both sides of handover')
      return { ...handoverPlan.jobConversation(rows), accept, decline }
    }
    assert.deepEqual(await handoverDetail(), { outcomeConversationId: null, awaitingFirstPost: true, accept: false, decline: false })
    assert.equal((await handoverDetail(ownerViewer)).awaitingFirstPost, true)
    for (const answer of [acceptTask, declineTask]) {
      await assert.rejects(answer(db, dot, eveClean.id, { version: reassigned.version, reason: null }),
        { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } })
    }
    assert.equal((await taskRow(`turnover:${eve.id}`))!.version, reassigned.version)
    assert.equal(await db.prepare('SELECT id FROM messages WHERE dedupe_key = ?').bind(`task-response:${eveClean.id}:${reassigned.version + 1}`).first(), null)
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    assert.deepEqual(await handoverDetail(), { outcomeConversationId: eveThread.id, awaitingFirstPost: false, accept: true, decline: true })
    assert.equal((await handoverDetail(ownerViewer)).awaitingFirstPost, false)
    const nextCleanerPage = await conversationPageFor(db, env, dot.principal, eveThread.id)
    assert.equal(nextCleanerPage.job_responses?.[assignmentPost.id], undefined)
    assert.deepEqual(Object.values(nextCleanerPage.job_responses ?? {}).map(response => response.task_id), [eveClean.id])
    const earlierPost = (await conversationPageFor(db, env, owner, eveThread.id)).entries.find(entry => entry.id === assignmentPost.id)
    assert.equal(earlierPost?.type === 'message' && earlierPost.body, originalBody)
    await declineTask(db, dot, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version, reason: null })
    assert.equal((await taskRow(`turnover:${eve.id}`))!.assigned_member_id, 'm-cook', 'with no cleaner left it reaches the host')
    assert.deepEqual((await getTask(db, ownerViewer, eveClean.id)).confirmation?.declined, [{ name: 'Cara', reason: 'Away that week' }, { name: 'Dot', reason: null }])
    // The host is alerted by the job's post in its conversation, which says who could not do it and why.
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    const hostPost = await db.prepare(`SELECT m.id, m.body FROM messages m JOIN conversation_participants seat ON seat.conversation_id = m.conversation_id AND seat.user_id = 'cook'
      WHERE m.author_kind = ? AND instr(json_extract(m.payload_json, '$.key'), ?) = 1 ORDER BY m.sequence DESC LIMIT 1`).bind(PLATFORM_MESSAGE_AUTHOR_KIND, jobKey(eveClean)).first<{ id: string; body: string }>()
    assert.match(hostPost!.body, /Cara can’t do it: Away that week\.\nDot can’t do it\./)
    // The host's own clean is never waiting on an Accept: its post carries Done, not Accept or Can't do it.
    const postPage = async (viewer: typeof cara, postId: string) => conversationPageFor(db, env, viewer.principal,
      (await db.prepare('SELECT conversation_id FROM messages WHERE id = ?').bind(postId).first<string>('conversation_id'))!)
    const hostHeld = await postPage(cookViewer, hostPost!.id)
    assert.deepEqual([hostHeld.job_actions?.[hostPost!.id], hostHeld.job_responses], [eveClean.id, undefined])
    const hostCard = hostHeld.entries.find(entry => entry.id === hostPost!.id)
    assert.equal(hostCard?.type === 'message' ? hostCard.job_confirmation : undefined, null)
    const hostTask = await getTask(db, cookViewer, eveClean.id)
    assert.deepEqual([hostTask.can.accept, hostTask.can.decline, hostTask.can.complete, hostTask.confirmation?.label, hostTask.card], [false, false, true, 'Assigned to Cam', { title: 'Open the job', detail: '', icon: 'i-lucide-brush-cleaning', state: null }])
    for (const answer of [acceptTask, declineTask]) await assert.rejects(answer(db, cookViewer, eveClean.id, { version: hostTask.version, reason: null }), { status: 403, data: { code: 'TASK_SCOPE_DENIED', field: 'task_id' } })
    // One alert, sent to the host and nobody else.
    assert.deepEqual((await db.prepare(`SELECT status, json_extract(email_json, '$.message.to') AS recipient FROM guest_thread_deliveries
      WHERE message_id = ? AND purpose = 'owner_alert'`).bind(hostPost!.id).all()).results, [{ status: 'sent', recipient: 'cook@example.test' }], 'the host is alerted')
    // Completed, reopened, then rehomed before the queued posts run: Cara's old
    // "No longer yours" must be followed by a fresh actionable assignment (#2091).
    const eveClosed = await closeTask(db, ownerViewer, eveClean.id, { status: 'done', env })
    await reopenTask(db, ownerViewer, eveClean.id, { version: eveClosed.version })
    await setHomeCleaning(db, env, manager, cabin.id, { cleaner_ids: ['m-cara', 'm-dot'] })
    assert.equal((await taskRow(`turnover:${eve.id}`))!.assigned_member_id, 'm-cara')
    const repeatedWake = queue.pending.find(item => item.body.type === 'jobs.changed')!
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    const returnedJob = async (viewer: typeof cara) => {
      // A task-only cleaner's header redacts booking_id; find the persisted
      // association, then read each conversation through that cleaner's scope.
      const threads = (await db.prepare(`SELECT c.id FROM conversations c JOIN conversation_participants seat ON seat.conversation_id = c.id
        WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND seat.user_id = ? AND seat.role = 'member'`)
        .bind(ORG, eve.id, viewer.principal.userId).all<{ id: string }>()).results
      const pages = await Promise.all(threads.map(item => conversationPageFor(db, env, viewer.principal, item.id)))
      const conversations = pages.map(page => page.conversation)
      if (!viewer.manage) assert.ok(conversations.every(conversation => conversation.booking_id === null), 'task access keeps booking details private')
      const actions = pages.flatMap(page => Object.entries(page.job_actions ?? {}).filter(([, id]) => id === eveClean.id))
      assert.equal(actions.length, 1, actions.length === 1 ? 'the assignee has exactly one actionable post' : JSON.stringify({
        viewer: viewer.memberId, task: await taskRow(`turnover:${eve.id}`),
        conversations: await Promise.all(conversations.map(async conversation => ({
          id: conversation.id, participants: conversation.participants.map(person => person.id), posts: await automatic(conversation.id),
          actions: pages.find(page => page.conversation.id === conversation.id)?.job_actions,
        }))),
      }))
      const page = pages.find(item => item.job_actions?.[actions[0]![0]] === eveClean.id)!
      const lifecycle = (await automatic(page.conversation.id)).filter(message => message.key.startsWith(jobKey(eveClean))
        || jobEndKeys(eveClean.id).some(end => message.key === end || message.key.startsWith(`${end}:`)))
      assert.ok(lifecycle.at(-1)!.key.startsWith(`${jobKey(eveClean)}:after:`), 'the latest assignment follows the previous release')
      return actions[0]![0]
    }
    const returnedPost = await returnedJob(cara)
    assert.equal(await returnedJob(ownerViewer), returnedPost, 'the host sees the same sole current assignment')
    await queue.deliver(env, repeatedWake)
    assert.equal(await returnedJob(cara), returnedPost, 'a redelivery keeps the same assignment post')
    // Handed on to a cleaner who also held it before, then assigned back again.
    await declineTask(db, cara, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version, reason: 'Still away' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    await returnedJob(dot)
    await updateTask(db, ownerViewer, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version, assigned_member_id: 'm-cara' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    const givenPost = await returnedJob(cara)
    assert.notEqual(givenPost, returnedPost, 'a later return gets a new post')
    // Given to Cara and not yet accepted, the post asks Accept or Can't do it; Done waits for her Accept.
    const pending = await postPage(cara, givenPost)
    assert.deepEqual([pending.job_actions?.[givenPost], pending.job_responses?.[givenPost]?.task_id], [eveClean.id, eveClean.id])
    await acceptTask(db, cara, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version })
    const acceptedPage = await postPage(cara, givenPost)
    assert.deepEqual([acceptedPage.job_actions?.[givenPost], acceptedPage.job_responses], [eveClean.id, undefined])
    assert.equal((await getTask(db, ownerViewer, eveClean.id)).confirmation?.label, 'Confirmed by Cara')
    // The next guests' card says who confirmed the clean before them.
    assert.match((await readToday({ slug: ORG, userId: 'owner', range: 'upcoming', now: at(day(19), '09:00') })).cards.find(item => item.id === `booking:${fay.id}`)?.line ?? '', /Not cleaned yet · Cara confirmed/)
    // Accept makes a clean confirmed, by name.
    const fayClean = (await taskRow(`turnover:${fay.id}`))!
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:32'))
    await acceptTask(db, cara, fayClean.id, { version: fayClean.version })
    assert.equal((await getTask(db, ownerViewer, fayClean.id)).confirmation?.label, 'Confirmed by Cara')
    // The owner already sits in the thread when taking the clean by hand. The old post is still there while the new assignment is queued.
    const fayThread = (await teamThreads(owner)).find(item => item.booking_id === fay.id)
    assert.ok(fayThread)
    const fayPost = (await conversationPageFor(db, env, owner, fayThread.id)).entries.find(entry => entry.type === 'message' && entry.job)
    assert.ok(fayPost?.type === 'message')
    const ownerHandoff = await updateTask(db, ownerViewer, fayClean.id, { version: (await taskRow(`turnover:${fay.id}`))!.version, assigned_member_id: ownerViewer.memberId })
    const ownerHandoffPage = await conversationPageFor(db, env, owner, fayThread.id)
    const previousFayPost = ownerHandoffPage.entries.find(entry => entry.id === fayPost.id)
    assert.ok(previousFayPost?.type === 'message' && previousFayPost.job)
    assert.equal(ownerHandoffPage.job_actions?.[fayPost.id], fayClean.id)
    assert.equal(ownerHandoffPage.job_responses?.[fayPost.id], undefined)
    for (const answer of [acceptTask, declineTask]) {
      await assert.rejects(answer(db, ownerViewer, fayClean.id, { version: ownerHandoff.version, reason: null }),
        { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } })
      const after = await conversationPageFor(db, env, owner, fayThread.id)
      assert.equal(after.job_responses?.[fayPost.id], undefined)
      assert.equal(await db.prepare('SELECT id FROM messages WHERE dedupe_key = ?').bind(`task-response:${fayClean.id}:${ownerHandoff.version + 1}`).first(), null)
    }
    // Handed back by hand, it is confirmed only once Cara accepts again.
    await updateTask(db, ownerViewer, fayClean.id, { version: ownerHandoff.version, assigned_member_id: cara.memberId })
    assert.equal((await getTask(db, ownerViewer, fayClean.id)).confirmation?.label, 'Not confirmed yet')
    await acceptTask(db, cara, fayClean.id, { version: (await taskRow(`turnover:${fay.id}`))!.version })
    // Offered to all: the host holds it until the first cleaner to accept takes it; a race leaves exactly one holding it.
    await setHomeCleaning(db, env, manager, cabin.id, { offer_cleans_to_all: true })
    await saveHomeChecklist(db, env, manager, cabin.id, { items: [], expected_revision: (await readHomeChecklist(db, env, manager, cabin.id)).revision })
    assert.equal((await taskRow(`turnover:${fay.id}`))!.accepted_member_id, 'm-cara', 'an accepted clean stays with its cleaner')
    const gus = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'gus', check_in_date: day(26), check_out_date: day(27), adults: 1, guest_name: 'Gus', guest_email: 'gus@example.test', total_minor: 15_000 })
    const gusClean = (await taskRow(`turnover:${gus.id}`))!
    assert.deepEqual([gusClean.assigned_member_id, gusClean.claim_role], ['m-cook', 'cleaner'])
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:33'))
    const offerAt = at(day(27), '09:00')
    const offerToday = await readToday({ slug: ORG, userId: cara.principal.userId, range: 'today', now: offerAt, document: true })
    const offerId = `task:${gusClean.id}`
    const offerCard = offerToday.document?.screen.layout.body.children?.flatMap(section => section.children ?? [])
      .find(card => card.id === `today-item:${offerId}`)
    const openOffer = offerCard?.children?.find(node => node.id === `open:${offerId}`)?.action
    const claimOffer = offerCard?.children?.find(node => node.id === `today-item-claim:${offerId}`)?.action
    assert.ok(openOffer?.kind === 'route' && claimOffer?.kind === 'submit')
    assert.deepEqual([claimOffer.method, claimOffer.body], ['PATCH', { claim: true, version: gusClean.version }])
    const offerPath = `/dashboard/${ORG}/tasks/${encodeURIComponent(gusClean.id)}`
    assert.equal(openOffer.to, `${offerPath}?${new URLSearchParams({ back: `/dashboard/${ORG}` })}`)
    const detailRoute = resolveDashboardRoute(openOffer.to)
    assert.ok(detailRoute?.id === 'organization-task')
    assert.equal(detailRoute.org, ORG)
    const detailQuery = new URL(detailRoute.documentPath, 'https://proof.example').searchParams
    const taskId = detailQuery.get('task_id')
    assert.ok(taskId === gusClean.id)
    const offerDetail = await readTaskDetail(detailRoute.documentPath)
    assert.equal(offerDetail.find(row => row.id === 'summary')?.summary?.split('\n').at(-1),
      platformText('en', 'cms.task_offered_to_the_home_s_cleaners'))
    assert.equal(offerDetail.some(row => row.id === 'job-conversation-unavailable' || row.label === unavailableLabel), false)

    // View all from the searched Cleans count keeps the job for the same cleaner and day.
    const headline = 'Clean up after Gus'
    const scopedUrl = new URL('/api/dashboard/today', 'https://proof.example')
    scopedUrl.search = new URLSearchParams({ org: ORG, document: 'true', category: 'clean', q: headline }).toString()
    const scopedCleans = await readToday({ slug: ORG, userId: cara.principal.userId, range: 'today', now: offerAt, document: true,
      presentation: { env, event: new H3Event(new Request(scopedUrl)) } })
    const searchedBack = `/dashboard/${ORG}?category=clean&q=Clean+up+after+Gus`
    assert.deepEqual(scopedCleans.cards.map(card => [card.id, card.headline, card.to]),
      [[offerId, headline, `${offerPath}?${new URLSearchParams({ back: searchedBack })}`]])
    const viewAll = scopedCleans.document?.screen.layout.header.children?.find(node => node.id === 'tasks-heading')
      ?.children?.find(node => node.id === 'today-full-tasks')?.action
    assert.ok(viewAll?.kind === 'route' && viewAll.document?.kind === 'layout')
    const listQuery = parseTaskListQuery(Object.fromEntries(new URL(viewAll.document.endpoint, scopedUrl).searchParams))
    assert.deepEqual([listQuery.range, listQuery.assignee, listQuery.kind, listQuery.q], ['today', 'all', 'turnover', headline])
    const allCleans = await listTasks(db, cara, { ...listQuery, q: undefined }, offerAt)
    assert.equal(allCleans.sections.flatMap(section => section.tasks).find(task => task.id === gusClean.id)?.title, headline)
    const matchingCleans = await listTasks(db, cara, listQuery, offerAt)
    assert.deepEqual(matchingCleans.sections.flatMap(section => section.tasks.map(task => [task.id, task.title])), [[gusClean.id, headline]])

    // Both contenders read the task through the detail GET's D1 plan before either can accept it.
    const detailPlan = prepareTask(taskId, { now: offerAt })
    for (const viewer of [cara, dot]) {
      const membership = membershipBySlugQuery(ORG, viewer.principal.userId)
      const detail = await detailPlan.read(await executeBatch(db, detailPlan.queries.map(query => withViewer(membership, query))), viewer)
      assert.deepEqual([detail.id, detail.version, detail.confirmation?.state, detail.can.accept], [gusClean.id, gusClean.version, 'offered', true])
    }
    const afterOpen = await taskRow(`turnover:${gus.id}`)
    assert.ok(afterOpen)
    assert.deepEqual([afterOpen.assigned_member_id, afterOpen.accepted_member_id, afterOpen.accepted_at, afterOpen.claim_role, afterOpen.version],
      [gusClean.assigned_member_id, null, null, gusClean.claim_role, gusClean.version])
    const race = await Promise.allSettled([acceptTask(db, cara, gusClean.id, { version: gusClean.version }), acceptTask(db, dot, gusClean.id, { version: gusClean.version })])
    assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
    assert.ok(race.some(result => result.status === 'rejected' && (result.reason as { data?: { code?: string } }).data?.code === 'TASK_CLAIM_UNAVAILABLE'))
    const won = (await taskRow(`turnover:${gus.id}`))!
    assert.ok(['m-cara', 'm-dot'].includes(won.assigned_member_id!) && won.accepted_member_id === won.assigned_member_id && won.claim_role === null)
    // Neither Done nor Skip can leave the winning cleaner’s team without a record.
    const winner = won.assigned_member_id === cara.memberId ? cara : dot
    const claimed = race.find(result => result.status === 'fulfilled')!.value
    const listedWinner = async () => (await listTasks(db, winner, { range: 'today', assignee: 'me' }, offerAt))
      .sections.flatMap(section => section.tasks).find(task => task.id === won.id)
    const pendingJob = await listedWinner()
    assert.deepEqual([pendingJob?.can.complete, pendingJob?.can.skip, pendingJob?.action, pendingJob?.dismiss], [false, false, null, null])
    assert.deepEqual([claimed.can.complete, claimed.can.skip, claimed.action, claimed.dismiss], [false, false, null, null])
    const membership = membershipBySlugQuery(ORG, winner.principal.userId)
    const winningDetail = () => executeBatch(db, detailPlan.queries.map(query => withViewer(membership, query))).then(rows => detailPlan.read(rows, winner))
    assert.equal((await winningDetail()).can.complete, false)
    for (const status of ['done', 'skipped'] as const) await assert.rejects(closeTask(db, winner, won.id, { status, env }),
      { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } })
    assert.equal((await taskRow(`turnover:${gus.id}`))!.status, 'open')
    // An offered clean handed to Ann by hand is hers, not offered: no one else can take it.
    const hal = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'hal', check_in_date: day(28), check_out_date: day(29), adults: 1, guest_name: 'Hal', guest_email: 'hal@example.test', total_minor: 15_000 })
    const halClean = (await taskRow(`turnover:${hal.id}`))!
    assert.equal(halClean.claim_role, 'cleaner')
    await updateTask(db, ownerViewer, halClean.id, { version: halClean.version, assigned_member_id: 'm-cara' })
    const handedHal = (await taskRow(`turnover:${hal.id}`))!
    assert.deepEqual([handedHal.claim_role, handedHal.accepted_member_id, (await getTask(db, ownerViewer, halClean.id)).confirmation?.label], [null, null, 'Not confirmed yet'])
    for (const status of ['done', 'skipped'] as const) await assert.rejects(closeTask(db, cara, halClean.id, { status, env }),
      { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } })
    const assignedBeforePost = await getTask(db, cara, halClean.id)
    assert.deepEqual([assignedBeforePost.can.complete, assignedBeforePost.can.skip], [false, false])

    // The cleaner can finish as soon as D1 commits the assignment, while its email alert is still being prepared.
    for (const userId of new Set([winner.principal.userId, cara.principal.userId])) {
      await setNotificationPreference(db, env, userId, 'tasks', { email: true, whatsapp: false, push: false })
    }
    const assignmentPosts = db.prepare(`SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND m.author_kind = ?
        AND json_extract(m.payload_json, '$.job.task_id') = ? AND json_extract(m.payload_json, '$.member_id') = ?`)
    const winningAssignment = assignmentPosts.bind(ORG, gus.id, PLATFORM_MESSAGE_AUTHOR_KIND, won.id, winner.memberId)
    let interleavedPost: string | null = null
    const racing = new Proxy(db, { get(target, property) {
      if (property === 'batch') return async (...args: Parameters<D1Database['batch']>) => {
        const results = await target.batch(...args)
        if (interleavedPost === null) {
          interleavedPost = await winningAssignment.first<string>('id')
          if (interleavedPost !== null) {
            assert.equal((await winningDetail()).can.complete, true)
            const postedJob = await listedWinner()
            assert.deepEqual([postedJob?.can.complete, postedJob?.can.skip], [true, true])
            await closeTask(db, winner, won.id, { status: 'done', env })
          }
        }
        return results
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    const failingEnv = { ...env }
    delete failingEnv.EMAIL_REPLY_SECRET
    for (const [deliveryDb, taskId] of [[racing, won.id], [db, halClean.id]] as const) {
      await assert.rejects(postJobs(failingEnv, deliveryDb, ORG, [taskId], false, null), (error: unknown) => {
        assert.ok(error instanceof AggregateError)
        assert.equal(error.errors.length, 1)
        const [notification] = error.errors
        assert.ok(notification instanceof AggregateError && notification.cause instanceof Error)
        assert.equal(notification.cause.message, 'EMAIL_REPLY_SECRET is required to sign and verify reply addresses')
        return true
      })
    }
    assert.ok(interleavedPost, 'the winning assignment committed before the alert failed')

    // The handoff's alert failed before any outcome existed. The cleaner can still finish before a retry.
    const directAssignment = assignmentPosts.bind(ORG, hal.id, PLATFORM_MESSAGE_AUTHOR_KIND, halClean.id, cara.memberId)
    const directPost = await directAssignment.first<{ id: string }>()
    assert.ok(directPost, 'the direct assignment survives its alert failure')
    const assignmentEmails = db.prepare(`SELECT id, status, json_extract(email_json, '$.message.to') AS recipient
      FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert' AND channel = 'email'`)
    const assignmentEmail = assignmentEmails.bind(directPost.id)
    const pendingEmail = await assignmentEmail.first<{ id: string; status: string }>()
    assert.ok(pendingEmail)
    assert.equal(pendingEmail.status, 'pending')
    const assignedAfterFailure = await getTask(db, cara, halClean.id)
    assert.deepEqual([assignedAfterFailure.can.complete, assignedAfterFailure.can.skip], [true, true])
    const closedAfterFailure = await closeTask(db, cara, halClean.id, { status: 'done', env })
    const closedHal = await taskRow(`turnover:${hal.id}`)
    assert.deepEqual([closedHal?.status, closedHal?.closed_by_user_id], ['done', cara.principal.userId])
    // Reopen for the decline and claim flow below, and replay while the assignment is active.
    await reopenTask(db, cara, halClean.id, { version: closedAfterFailure.version })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:34'))
    assert.deepEqual((await directAssignment.all()).results, [directPost], 'replay keeps the same sole direct assignment')
    assert.deepEqual((await assignmentEmail.all()).results, [{ id: pendingEmail.id, status: 'sent', recipient: 'cara@example.test' }])
    const assignedAfterPost = await getTask(db, cara, halClean.id)
    assert.deepEqual([assignedAfterPost.can.complete, assignedAfterPost.can.skip], [true, true])
    // Replaying the queued claim keeps the same assignment post followed by the cleaner’s own Done.
    assert.deepEqual((await db.prepare(`SELECT post.id AS post_id, m.body, m.author_user_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      JOIN tasks t ON t.organization_id = c.organization_id AND t.subject_id = c.booking_id
      JOIN messages post ON post.conversation_id = c.id AND post.sequence < m.sequence
        AND post.author_kind = ? AND instr(post.body, ?) > 0
      WHERE t.id = ? AND t.status = 'done' AND c.kind = 'team' AND m.dedupe_key = 'task-closed:' || t.id || ':' || t.version`)
      .bind(PLATFORM_MESSAGE_AUTHOR_KIND, winner === cara ? 'Cara accepted this clean.' : 'Dot accepted this clean.', won.id).all()).results,
    [{ post_id: interleavedPost, body: 'Done', author_user_id: winner.principal.userId }])

    // A pending alert must respect an opt-out before the same job comes back to the cleaner.
    const claimEmail = assignmentEmails.bind(interleavedPost)
    const pendingClaim = await claimEmail.first<{ id: string; status: string }>()
    assert.equal(pendingClaim?.status, 'pending')
    const { tasks: winnerAlerts } = await getNotificationPreferences(db, winner.principal.userId)
    await setNotificationPreference(db, env, winner.principal.userId, 'tasks', { ...winnerAlerts, email: false })
    await reopenTask(db, ownerViewer, won.id, { version: (await getTask(db, winner, won.id)).version })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:35'))
    assert.deepEqual((await winningAssignment.all()).results, [{ id: interleavedPost }])
    assert.deepEqual((await claimEmail.all()).results, [{ id: pendingClaim.id, status: 'skipped', recipient: null }])
    await setNotificationPreference(db, env, winner.principal.userId, 'tasks', winnerAlerts)
    await assert.rejects(acceptTask(db, dot, halClean.id, { version: handedHal.version }), { status: 404 })

    // A default-assigned clean can open to the other cleaners, including a cleaner who manages guest messages.
    await db.prepare("UPDATE member SET role = 'property_manager,cleaner' WHERE id = 'm-dot'").run()
    const managerCleaner = await taskViewer(principal('dot', 'property_manager,cleaner'))
    await setHomeCleaning(db, env, manager, cabin.id, { offer_cleans_to_all: false, offer_cleans_on_decline: true })
    const offeredHal = await declineTask(db, cara, halClean.id, { version: (await getTask(db, cara, halClean.id)).version })
    assert.deepEqual([offeredHal.confirmation?.state, offeredHal.can.accept], ['offered', false])
    await assert.rejects(updateTask(db, cara, halClean.id, { version: offeredHal.version, claim: true }), {
      data: { code: 'TASK_CLAIM_UNAVAILABLE', field: 'version' },
    })
    // Holding the job for the home does not grant access to the claim pool.
    await db.prepare("UPDATE member SET role = 'property_manager,cleaner' WHERE id = 'm-cook'").run()
    const hostCleaner = await taskViewer(principal('cook', 'property_manager,cleaner'))
    assert.equal((await getTask(db, hostCleaner, halClean.id)).can.accept, false)
    await assert.rejects(acceptTask(db, hostCleaner, halClean.id, { version: offeredHal.version }), {
      data: { code: 'TASK_CLAIM_UNAVAILABLE', field: 'version' },
    })
    const readHalToday = (userId: string) => readToday({ slug: ORG, userId, range: 'today', now: at(day(29), '09:00'), document: true })
    const managerToday = await readHalToday('dot')
    assert.equal(managerToday.cards.find(card => card.id === `task:${halClean.id}`)?.claim?.version, offeredHal.version)
    assert.ok(JSON.stringify(managerToday.document?.screen.layout.body).includes(`cleaning-home-${halClean.id}`))
    assert.equal((await getTask(db, managerCleaner, halClean.id)).can.accept, true)
    await setHomeCleaning(db, env, manager, cabin.id, { cleaner_ids: ['m-dot', 'm-cara'] })
    assert.equal((await getTask(db, managerCleaner, halClean.id)).confirmation?.state, 'offered')
    // Hal's booking says on Today what the clean's own card says in Tasks: that it is on offer, then who has it.
    const halDeparture = async () => (await readHalToday('owner')).cards.find(card => card.id === `departure:${hal.id}`)
    const halWords = async () => [(await halDeparture())?.action.title, (await getTask(db, ownerViewer, halClean.id)).card?.title]
    assert.deepEqual(await halWords(), ['Offered to the home’s cleaners', 'Offered to the home’s cleaners'])
    assert.ok(!(await halDeparture())?.line?.includes('Clean scheduled'), 'nobody has the clean yet')
    const onOffer = (await getTask(db, ownerViewer, halClean.id)).card
    assert.deepEqual([onOffer?.detail, onOffer?.state], ['', null])
    const halThread = (await teamThreads(owner)).find(item => item.booking_id === hal.id)
    assert.ok(halThread)
    const beforeClaim = await conversationPageFor(db, env, cara.principal, halThread.id)
    await acceptTask(db, managerCleaner, halClean.id, { version: (await getTask(db, managerCleaner, halClean.id)).version })
    const beforeHandover = await conversationPageFor(db, env, cara.principal, halThread.id)
    assert.deepEqual(beforeHandover.entries.map(entry => entry.id), beforeClaim.entries.map(entry => entry.id),
      'claiming an offer adds no transcript entry while the previous cleaner can still read the thread')
    assert.equal((await getTask(db, ownerViewer, halClean.id)).confirmation?.label, 'Confirmed by Dot')
    assert.deepEqual(await halWords(), ['Dot accepted', 'Dot accepted'])
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:35'))
    const claimedJob = await conversationPageFor(db, env, managerCleaner.principal, halThread.id)
    assert.deepEqual(claimedJob.entries.flatMap(entry => entry.type === 'message' && claimedJob.job_actions?.[entry.id] === halClean.id
      ? [entry.job_confirmation] : []), ['confirmed'])
    await declineTask(db, managerCleaner, halClean.id, { version: (await getTask(db, managerCleaner, halClean.id)).version })
    const afterDecline = await conversationPageFor(db, env, owner, halThread.id)
    assert.deepEqual(afterDecline.entries.flatMap(entry => entry.type === 'message' && entry.job
      ? entry.body?.split('\n').filter(line => line === 'Dot accepted this clean.') ?? [] : []), ['Dot accepted this clean.'])
    const heldByHost = await getTask(db, ownerViewer, halClean.id)
    assert.deepEqual(await halWords(), ['Cam has it', 'Cam has it'])
    assert.deepEqual([heldByHost.assignee?.name, heldByHost.confirmation?.state, heldByHost.confirmation?.declined.map(person => person.name)],
      ['Cam Cook', 'confirmed', ['Cara', 'Dot']])

    // The home's host can claim the offer after being granted task access as a cleaner.
    await setListingAccess(db, env, ownerPrincipal, { listingId: cabin.id, memberId: hostCleaner.memberId, access: 'tasks' })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:36'))
    const hostOffer = await getTask(db, hostCleaner, halClean.id)
    assert.deepEqual([hostOffer.confirmation?.state, hostOffer.can.accept], ['offered', true])
    const beforeHostClaim = (await taskRow(`turnover:${hal.id}`))!
    assert.deepEqual([beforeHostClaim.assigned_member_id, beforeHostClaim.accepted_member_id, beforeHostClaim.claim_role],
      [hostCleaner.memberId, null, 'cleaner'])
    const hostPosts = await automatic(halThread.id)
    const hostAssignment = hostPosts.at(-1)
    assert.ok(hostAssignment?.key.startsWith(`${jobKey(beforeHostClaim)}:after:`))
    assert.match(hostAssignment.body, /^Clean Cabin after Hal checks out, /)

    await updateTask(db, hostCleaner, halClean.id, { version: hostOffer.version, claim: true })
    const afterHostClaim = (await taskRow(`turnover:${hal.id}`))!
    assert.deepEqual([afterHostClaim.assigned_member_id, afterHostClaim.accepted_member_id, afterHostClaim.claim_role, afterHostClaim.version],
      [hostCleaner.memberId, hostCleaner.memberId, null, beforeHostClaim.version + 1])
    const hostAcceptedPosts = await automatic(halThread.id)
    assert.deepEqual(hostAcceptedPosts.slice(0, -1), hostPosts)
    const hostAcceptedPage = await conversationPageFor(db, env, owner, halThread.id)
    const hostAcceptance = hostAcceptedPage.entries.find(entry => entry.id === hostAcceptedPosts.at(-1)?.id)
    assert.equal(hostAcceptance?.type === 'message' && hostAcceptance.body, 'Cam accepted this clean.')
    await queue.runNext(env, 'jobs.changed')
    assert.deepEqual(await automatic(halThread.id), hostAcceptedPosts)

    // The open turnover follows the stay. The original submission keeps the clock on which its photo was taken.
    await reopenTask(db, ownerViewer, annTurnover.id, { version: closedWithoutChecklist.version })
    await moveStay(db, env, manager, ann.id, { version: ann.version, product_id: loft.id }, 'en')
    const movedTurnover = await taskRow(`turnover:${ann.id}`)
    assert.ok(movedTurnover)
    assert.deepEqual([movedTurnover.id, movedTurnover.status, movedTurnover.product_id, movedTurnover.timezone], [annTurnover.id, 'open', loft.id, BUSINESS_ZONE])
    const historicalSubmission = (await conversationPageFor(db, env, owner, annThread.id)).entries.find(entry => entry.id === submitted[0]!.id)
    assert.ok(historicalSubmission?.type === 'message' && historicalSubmission.checklist)
    assert.equal(historicalSubmission.checklist.items.find(item => item.id === bed)?.photo?.id, checklistPhoto.id)
    assert.equal(historicalSubmission.time, takenAt)

    // A guest who has already slept at the studio leaves a clean there when moved to the loft.
    const movedStay = await createStay(db, env, manager, { product_id: studio.id, idempotency_key: 'mid-stay-move', check_in_date: day(40), check_out_date: day(43), adults: 1, guest_name: 'Pat', guest_email: 'pat@example.test', total_minor: 45_000 })
    const moveAt = at(day(41), '12:00')
    t.mock.timers.enable({ apis: ['Date'], now: moveAt })
    const moved = await moveStay(db, env, manager, movedStay.id, { version: movedStay.version, product_id: loft.id }, 'en')
    assert.equal(moved.product_id, loft.id)
    await queue.drain(env, 'stay.changed')
    await queue.drain(env, 'jobs.changed')
    const moveOut = await taskRow(`turnover:${movedStay.id}:${studio.id}:${day(41)}`)
    assert.ok(moveOut)
    const moveThread = (await teamThreads(cook)).find(item => item.booking_id === movedStay.id)
    assert.ok(moveThread)
    const movePost = (await automatic(moveThread.id)).find(post => post.key === jobKey(moveOut))
    assert.ok(movePost)
    const moveBody = `Clean Studio after Pat checks out, ${localDay(moveAt)}, 12:00 PM.`
    const [moveRow] = await listConversations(db, ORG, { userId: cook.userId, releasedApp: true, conversationIds: [moveThread.id] }, moveAt)
    assert.equal(moveRow?.preview, moveBody)

    const movePage = await conversationPageFor(db, env, cook, moveThread.id)
    const activeMove = movePage.entries.find(entry => entry.id === movePost.id)
    assert.deepEqual([movePage.job_actions?.[movePost.id], activeMove?.type === 'message' && activeMove.body], [moveOut.id, moveBody])

    const nearerInput = { product_id: studio.id, idempotency_key: 'nearer-arrival-after-move', check_in_date: day(42), check_out_date: day(43), arrival_time: '14:00', adults: 2, guest_name: 'Kim', guest_email: 'kim@example.test', total_minor: 15_000 }
    const fartherInput = { product_id: studio.id, idempotency_key: 'arrival-after-move', check_in_date: day(44), check_out_date: day(46), adults: 1, guest_name: 'Ari', guest_email: 'ari@example.test', total_minor: 30_000 }
    const arriving = await createStay(db, env, manager, fartherInput)
    const clockSnapshot = await turnoverTaskQueries(db, { organizationId: ORG, before: null, after: arriving, now: moveAt.toISOString() })
    // A nearer booking commits after the other write has taken its clock snapshot.
    const nearer = await createStay(db, env, manager, nearerInput)
    await executeTurnoverBatch(db, clockSnapshot.queries, { operation: 'Refresh the clean after a concurrent booking' })
    const nearerDeadline = at(day(42), '15:00')
    const pendingMoveOut = await getTask(db, ownerViewer, moveOut.id, at(day(42), '10:00'))
    assert.deepEqual([pendingMoveOut.starts_at, pendingMoveOut.due_at, pendingMoveOut.sheet.checkin?.guest], [moveAt.toISOString(), nearerDeadline.toISOString(), 'Kim · 2 guests'])
    assert.equal(pendingMoveOut.overdue, `Cleaning pending since ${localDay(moveAt)}`)
    const { task: lateRepair } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Repair the porch', product_id: studio.id,
      assigned_member_id: 'm-owner', due_at: at(day(41), '17:00').toISOString(), idempotency_key: 'late-repair-before-pending-clean' })
    const carried = (await listTasks(db, ownerViewer, { range: 'today', assignee: 'all' }, at(day(42), '10:00'))).sections.find(section => section.id === 'open')!.tasks
    assert.ok(carried.find(task => task.id === lateRepair.id)?.overdue?.startsWith('Overdue since '))
    assert.ok(carried.findIndex(task => task.id === moveOut.id) > carried.findIndex(task => task.id === lateRepair.id),
      'late maintenance precedes an earlier clean whose arriving guest is still ahead')
    assert.equal((await getTask(db, ownerViewer, moveOut.id, nearerDeadline)).overdue, `Overdue since ${localDay(moveAt)}`)
    const pendingWarnings = async () => {
      await queue.drain(env, 'stay.changed')
      await queue.drain(env, 'jobs.changed')
      const { results } = await db.prepare("SELECT due_at FROM scheduled_guest_messages WHERE task_id = ? AND status = 'pending' AND id LIKE 'warning:%'")
        .bind(moveOut.id).all<{ due_at: string }>()
      return results.map(row => row.due_at)
    }
    assert.deepEqual(await pendingWarnings(), [at(day(42), '13:00').toISOString()])

    const replay = turnoverTaskIdsQuery(ORG, nearer)
    const redelivery = await executeBatch(db, [replay])
    assert.ok(redelivery[0]?.results.some(row => row.changed_task_id === moveOut.id), 'redelivery finds the earlier clean by its arriving booking')

    const cancelledNearer = await cancelStay(db, env, manager, nearer.id, { version: nearer.version, reason: 'Plans changed', actorRole: 'owner', financial_writes_allowed: false })
    const cancelledReplay = await executeBatch(db, [turnoverTaskIdsQuery(ORG, nearer, cancelledNearer.cancelled_at)])
    assert.ok(cancelledReplay[0]?.results.some(row => row.changed_task_id === moveOut.id), 'cancellation redelivery finds the clean whose deadline changed')
    const afterCancellation = await getTask(db, ownerViewer, moveOut.id)
    assert.deepEqual([afterCancellation.due_at, afterCancellation.sheet.checkin?.guest], [arriving.starts_at, 'Ari · 1 guest'])
    assert.deepEqual(await pendingWarnings(), [at(day(44), '13:00').toISOString()])

    await copyHomeChecklist(db, env, manager, loft.id, { product_ids: [studio.id] })
    const incomingMove = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'move-into-studio', check_in_date: day(42), check_out_date: day(44), adults: 1, guest_name: 'Jo', guest_email: 'jo@example.test', total_minor: 30_000 })
    const moveInAt = at(day(43), '12:00')
    t.mock.timers.setTime(moveInAt.getTime())
    await moveStay(db, env, manager, incomingMove.id, { version: incomingMove.version, product_id: studio.id }, 'en')
    const afterMoveIn = await getTask(db, ownerViewer, moveOut.id)
    const homeDeadline = at(day(43), '15:00').toISOString()
    assert.deepEqual([afterMoveIn.due_at, afterMoveIn.sheet.checkin?.guest], [homeDeadline, 'Jo · 1 guest'])

    const channel = { provider: 'channex' as const, channel: 'airbnb' as const, external_booking_id: 'remapped-arrival', channel_booking_id: null,
      revision_id: 'original', provider_updated_at: moveInAt.toISOString(), cancelled: false, imported: true, check_in_date: day(45), check_out_date: day(47),
      adults: 2, children: 0, infants: 0, guest_name: 'Val', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD' }
    const channelStay = await applyChannelBooking(db, env, ORG, cabin.id, channel)
    const atRemap = at(day(46), '11:00')
    t.mock.timers.setTime(atRemap.getTime())
    const channelRevision = await applyChannelBooking(db, env, ORG, studio.id, { ...channel, revision_id: 'remapped', provider_updated_at: atRemap.toISOString() })
    assert.equal(channelRevision.id, channelStay.id)
    assert.equal(await db.prepare(`SELECT COUNT(*) AS total FROM activity_entries WHERE event_name = 'stay.moved' AND json_extract(payload_json, '$.entityId') = ?`)
      .bind(channelStay.id).first('total'), 0)
    const channelDeparture = await taskRow(`turnover:${arriving.id}`)
    assert.ok(channelDeparture)
    const afterRemap = await getTask(db, ownerViewer, channelDeparture.id, atRemap)
    assert.deepEqual([afterRemap.due_at, afterRemap.sheet.checkin?.guest], [at(day(46), '15:00').toISOString(), 'Val · 2 guests'])
    assert.deepEqual(afterRemap.checklist?.arrival, { check_in_date: day(46), guests: 2 })

    const checkingOut = await createStay(db, env, manager, { ...nearerInput, idempotency_key: 'ordinary-checkout-before-move',
      check_in_date: day(48), check_out_date: day(49), guest_name: 'Lee' })
    const ordinary = await taskRow(`turnover:${checkingOut.id}`)
    assert.ok(ordinary)
    const previousAtCabin = await createStay(db, env, manager, { ...nearerInput, product_id: cabin.id, idempotency_key: 'checkout-before-guest-moved-away',
      check_in_date: day(47), check_out_date: day(48) })
    const oldHomeClean = await taskRow(`turnover:${previousAtCabin.id}`)
    assert.ok(oldHomeClean)
    const inHouse = await createStay(db, env, manager, { ...nearerInput, product_id: cabin.id, idempotency_key: 'manual-arrival-after-ordinary-checkout',
      check_in_date: day(48), check_out_date: day(50), adults: 1, guest_name: 'Ren' })
    const atOrdinaryMove = at(day(49), '12:00')
    t.mock.timers.setTime(atOrdinaryMove.getTime())
    const movedIn = await moveStay(db, env, manager, inHouse.id, { version: inHouse.version, product_id: studio.id }, 'en')
    const ordinaryAfterMove = await getTask(db, ownerViewer, ordinary.id, atOrdinaryMove)
    assert.deepEqual([ordinaryAfterMove.due_at, ordinaryAfterMove.sheet.checkin?.guest], [at(day(49), '15:00').toISOString(), 'Ren · 1 guest'])
    assert.equal(ordinaryAfterMove.checklist?.items.find(item => item.title === 'Bath towels')?.required, 1)
    const moverReplay = await executeBatch(db, [turnoverTaskIdsQuery(ORG, movedIn)])
    assert.ok(moverReplay[0]?.results.some(row => row.changed_task_id === ordinary.id), 'redelivery sees the checkout clean preceding an in-house arrival')
    assert.equal((await getTask(db, ownerViewer, oldHomeClean.id, atOrdinaryMove)).due_at, at(day(48), '15:00').toISOString())
    const cancelledMover = await cancelStay(db, env, manager, movedIn.id, { version: movedIn.version, reason: 'Plans changed', actorRole: 'owner', financial_writes_allowed: false })
    const vacatedAgain = await getTask(db, ownerViewer, oldHomeClean.id, atOrdinaryMove)
    assert.deepEqual([vacatedAgain.due_at, vacatedAgain.sheet.checkin], [null, null])
    const cancelledMoverReplay = await executeBatch(db, [turnoverTaskIdsQuery(ORG, movedIn, cancelledMover.cancelled_at)])
    assert.ok(cancelledMoverReplay[0]?.results.some(row => row.changed_task_id === oldHomeClean.id), 'redelivery includes the home whose slept nights were released')

    // The same guest's return is a new arrival at the home they left.
    const roundTrip = await createStay(db, env, manager, { ...nearerInput, idempotency_key: 'returning-to-first-home',
      check_in_date: day(52), check_out_date: day(59), adults: 1, guest_name: 'Uma' })
    t.mock.timers.setTime(at(day(53), '12:00').getTime())
    const wentAway = await moveStay(db, env, manager, roundTrip.id, { product_id: cabin.id, version: roundTrip.version }, 'en')
    const firstMoveOut = await taskRow(`turnover:${roundTrip.id}:${studio.id}:${day(53)}`)
    assert.ok(firstMoveOut)
    t.mock.timers.setTime(at(day(56), '12:00').getTime())
    const cameBack = await moveStay(db, env, manager, roundTrip.id, { product_id: studio.id, version: wentAway.version }, 'en')
    const returningClean = await getTask(db, ownerViewer, firstMoveOut.id)
    assert.deepEqual([returningClean.due_at, returningClean.sheet.checkin?.guest], [at(day(56), '15:00').toISOString(), 'Uma · 1 guest'])
    await queue.drain(env, 'stay.changed')
    await queue.drain(env, 'jobs.changed')
    assert.equal(await db.prepare("SELECT due_at FROM scheduled_guest_messages WHERE task_id = ? AND status = 'pending' AND id LIKE 'warning:%'")
      .bind(firstMoveOut.id).first('due_at'), at(day(56), '13:00').toISOString())

    const finalClean = await taskRow(`turnover:${roundTrip.id}`)
    assert.ok(finalClean)
    const stalePlan = await turnoverTaskQueries(db, { organizationId: ORG, before: { ...cameBack, check_out_date: day(58) },
      after: cameBack, now: new Date().toISOString() })
    const nextGuest = await createStay(db, env, manager, { ...nearerInput, idempotency_key: 'arrival-after-final-checkout',
      check_in_date: day(59), check_out_date: day(61) })
    await assert.rejects(executeBatch(db, stalePlan.queries), /TURNOVER_ARRIVAL_CHANGED/)
    await executeTurnoverBatch(db, stalePlan.queries, { operation: 'Refresh a moved checkout after a concurrent arrival' })

    const finalView = await getTask(db, ownerViewer, finalClean.id)
    const editedDeadline = at(day(59), '13:00').toISOString()
    const scheduled = await updateTask(db, ownerViewer, finalClean.id, { version: finalView.version, due_at: editedDeadline })
    // A settings edit commits the task clock and its warning before the jobs consumer runs.
    const warning = () => db.prepare("SELECT due_at, body FROM scheduled_guest_messages WHERE task_id = ? AND status = 'pending' AND id LIKE 'warning:%'")
      .bind(firstMoveOut.id).all<{ due_at: string; body: string }>()
    await updateStayHome(env, db, manager, studio.id, { check_in_time: '16:00' }, 'en')
    const laterCheckIn = await getTask(db, ownerViewer, firstMoveOut.id)
    assert.deepEqual([laterCheckIn.due_at, laterCheckIn.sheet.checkin?.guest], [at(day(56), '16:00').toISOString(), 'Uma · 1 guest'])
    assert.deepEqual((await warning()).results, [{ due_at: at(day(56), '14:00').toISOString(), body: 'Studio is not marked done and the next guests arrive at 4:00 PM.' }])
    const otherClean = await getTask(db, ownerViewer, oldHomeClean.id)
    const scheduledStart = at(day(48), '12:30').toISOString()
    await updateTask(db, ownerViewer, oldHomeClean.id, { version: otherClean.version, starts_at: scheduledStart })
    const timezone = 'America/Chicago'
    await updateStayHome(env, db, manager, studio.id, { timezone }, 'en')
    const newZone = await getTask(db, ownerViewer, firstMoveOut.id)
    assert.deepEqual([newZone.starts_at, newZone.due_at, newZone.timezone], [returningClean.starts_at,
      localDateTimeToInstant(day(56), '16:00', timezone, 'compatible').toISOString(), timezone])
    assert.deepEqual((await warning()).results, [{ due_at: localDateTimeToInstant(day(56), '14:00', timezone, 'compatible').toISOString(),
      body: 'Studio is not marked done and the next guests arrive at 4:00 PM.' }])
    const siblingClean = await getTask(db, ownerViewer, oldHomeClean.id)
    assert.deepEqual([siblingClean.starts_at, siblingClean.timezone], [scheduledStart, timezone])
    // A later booking cannot refresh the clean for an earlier arrival.
    await createStay(db, env, manager, { ...nearerInput, idempotency_key: 'unrelated-later-arrival',
      check_in_date: day(170), check_out_date: day(172), guest_name: 'Jo' })
    const afterLaterBooking = await getTask(db, ownerViewer, finalClean.id)
    assert.deepEqual([afterLaterBooking.due_at, afterLaterBooking.version], [editedDeadline, scheduled.version])
    const unrelatedClean = await getTask(db, ownerViewer, firstMoveOut.id)
    assert.deepEqual([unrelatedClean.due_at, unrelatedClean.version], [newZone.due_at, newZone.version])
    await cancelStay(db, env, manager, nextGuest.id, { version: nextGuest.version, actorRole: 'owner', financial_writes_allowed: false })
    const afterAdjacentCancellation = await getTask(db, ownerViewer, finalClean.id)
    assert.deepEqual([afterAdjacentCancellation.due_at, afterAdjacentCancellation.sheet.checkin?.guest], [editedDeadline, 'Jo · 2 guests'])
    await updateStay(db, env, manager, roundTrip.id, { version: cameBack.version, check_out_date: day(60), total_minor: 30_000 }, 'en')
    assert.equal((await getStay(db, manager, roundTrip.id)).check_out_date, day(60))
    const afterExtension = await getTask(db, ownerViewer, finalClean.id)
    assert.deepEqual([afterExtension.starts_at, afterExtension.due_at], [scheduled.starts_at, editedDeadline])

    await updateStayHome(env, db, manager, studio.id, { check_out_time: null }, 'en')
    const untimed = await createStay(db, env, manager, { ...nearerInput, idempotency_key: 'untimed-checkout-edit',
      check_in_date: day(180), check_out_date: day(182) })
    const untimedClean = await taskRow(`turnover:${untimed.id}`)
    assert.ok(untimedClean)
    assert.deepEqual([untimedClean.starts_at, untimedClean.due_at], [null, null])
    await updateStay(db, env, manager, untimed.id, { version: untimed.version, check_out_date: day(183), total_minor: 30_000 }, 'en')
    const revision = queue.pending.map(item => item.body).findLast(event => event.type === 'stay.changed' && event.booking_id === untimed.id)
    assert.ok(revision?.type === 'stay.changed' && revision.task_ids.includes(untimedClean.id))
    assert.equal((await getTask(db, ownerViewer, untimedClean.id)).sheet.date, localDay(at(day(183), '12:00')))
  } finally {
    await runtime.dispose()
  }
})
