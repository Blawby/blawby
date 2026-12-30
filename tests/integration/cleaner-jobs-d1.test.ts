import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { H3Event } from 'h3'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import sharp from 'sharp'
import type { DbClient } from '../../server/db/index.ts'
import { createProduct } from '../../server/utils/product-management.ts'
import { type MemberAccessPrincipal, memberAccessPrincipal, membershipBySlugQuery, reconcileResponsibilities } from '../../server/utils/member-access.ts'
import { cancelStay, createStay, updateStayHome, type StayAccess } from '../../server/domain/stays.ts'
import { postJobs } from '../../server/domain/cleaner-jobs.ts'
import { getNotificationPreferences, setNotificationPreference } from '../../server/domain/notification-preferences.ts'
import { registerDevice, unregisterDevice } from '../../server/domain/devices.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { createTeamThread } from '../../server/domain/team-messages.ts'
import { acceptTask, closeTask, createTask, declineTask, getTask, jobEndKeys, jobKey, listTasks, maintenanceOptions, reopenTask, taskViewer, updateTask, type TaskRow, type TaskView } from '../../server/domain/tasks.ts'
import { listConversations } from '../../server/domain/guest-threads/repository.ts'
import { appendMessage, markConversationRead, resolveConversationAccess } from '../../server/domain/conversations.ts'
import { messagePhotoPlacements, uploadMessagePhotos } from '../../server/domain/guest-threads/attachments.ts'
import { prepareToday } from '../../server/domain/today.ts'
import { prepareDashboardToday } from '../../server/utils/dashboard-today.ts'
import { captureEvents } from './support/events.ts'
import { sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { bindDatabaseEvents, executeBatch } from '../../server/db/index.ts'
import { localDateTimeToInstant } from '../../utils/timezone.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import todayRoute from '../../server/api/dashboard/today.get.ts'
import completeTaskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/complete.post.ts'
import readTaskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/read.post.ts'
import privateMediaRoute from '../../server/api/media/[asset_id].get.ts'
import { applySchema } from './support/schema.ts'
import { copyHomeChecklist, readHomeChecklist, saveHomeChecklist, storeReferencePhoto } from '../../server/domain/home-checklists.ts'
import { readHomeTeam, setHomeCleaning } from '../../server/domain/home-cleaning.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { platformText } from '../../shared/platform-locales.ts'
import { todayScreenResponseSchema } from '../../shared/today-screen.ts'
import { checklistRevision } from '../../shared/turnover-checklist.ts'

// A cleaner's job is a team conversation: the job is posted there when it is
// theirs, reminders follow in it, a reassignment or cancellation is told
// there, and Done is their own message in it. Owners and admins read along and
// are warned when a home is not ready two hours before the guests arrive. A
// job an owner keeps for themselves stays a task alert. A repair a guest
// reports is a maintenance job in the same way, in its place's conversation.

const ORG = 'org'
const ZONE = 'America/Denver'
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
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
  (await listConversations(db, viewer.organizationId, { userId: viewer.userId, kind: 'team' })).find(row => row.id === id)?.unread

test('a cleaning job lives in the stay’s team conversation from assignment to Done', { timeout: 180_000 }, async () => {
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
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'cleaner-jobs-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, MEDIA_BASE_URL: 'https://media.example.test', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Saltleaf', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', ?)`).bind(ORG, ZONE).run()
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
    const owner = principal('owner', 'owner', 'm-owner')
    const cleaner = principal('cleaner', 'member', 'm-cleaner')
    const cook = principal('cook', 'member', 'm-cook')
    const taskRow = (key: string) => db.prepare('SELECT * FROM tasks WHERE dedupe_key = ?').bind(key).first<TaskRow>()
    const automatic = (threadId: string) => db.prepare("SELECT json_extract(payload_json, '$.key') AS key, body FROM messages WHERE conversation_id = ? AND author_kind = ? ORDER BY sequence").bind(threadId, PLATFORM_MESSAGE_AUTHOR_KIND).all<{ key: string; body: string }>().then(result => result.results)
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
    const warningId = await db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.key') = ?").bind(thread.id, `warning:${turnover.id}:${turnover.due_at}`).first<string>('id')
    assert.deepEqual(await alerted(warningId!), ['admin@example.test'], 'only the host who enabled Tasks email receives it')
    assert.equal(await runOrganizationJobs(queue, env, db, ORG, at(day(3), '13:05')), at(day(4), '18:00').toISOString(), 'only Lee’s turnover is still pending')

    // The home is handed to the cook: the open job follows, the cleaner is told it is no longer theirs, the cook gets it.
    await updateStayHome(env, db, manager, cabin.id, { assigned_member_id: 'm-cook' })
    assert.equal((await taskRow(`turnover:${dee.id}`))!.assigned_member_id, 'm-cook')
    const assignmentWake = queue.take('jobs.changed')
    assert.ok(assignmentWake?.body.type === 'jobs.changed' && assignmentWake.body.task_ids.includes(turnover.id))
    // Provider mode refuses the reserved recipient locally, before calling Resend.
    const assignmentEnv = { ...env, EMAIL_DELIVERY_MODE: 'provider', EMAIL_FROM: 'jobs@proof.example', RESEND_API_KEY: undefined } as const
    await assert.rejects(queue.deliver(assignmentEnv, assignmentWake), /notifyTeamMessage failed/)
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '13:10'))
    assert.ok((await automatic(thread.id)).some(message => message.key === `released:${turnover.id}`), 'the cleaner is told the job is no longer theirs')
    const cookThreads = (await teamThreads(cook)).filter(item => item.booking_id === dee.id)
    assert.equal(cookThreads.length, 1)
    assert.deepEqual(cookThreads[0]!.participants.map(person => person.id).sort(), ['admin', 'cook', 'owner'])
    assert.ok((await automatic(cookThreads[0]!.id)).some(message => message.key === jobKey(turnover)), 'the job is posted to the cook')
    const readCookAssignment = async () => (await conversationPageFor(db, env, cook, cookThreads[0]!.id)).entries
      .filter(entry => entry.type === 'message' && entry.job)
    const assignments = await readCookAssignment()
    assert.equal(assignments.length, 1)
    const [cookAssignment] = assignments
    assert.ok(cookAssignment?.type === 'message' && cookAssignment.automatic)
    assert.deepEqual(cookAssignment.deliveries.map(({ channel, status, error }) => ({ channel, status, error })), [{
      channel: 'email', status: 'failed', error: 'RESERVED_TEST_EMAIL_DOMAIN: the recipient is on a reserved test domain that cannot receive mail',
    }])
    await queue.deliver(assignmentEnv, assignmentWake)
    assert.deepEqual(await readCookAssignment(), assignments, 'queue replay preserves the sole assignment and its failed alert')
    assert.deepEqual(await alerted(cookAssignment.id), ['cook@example.test'])

    // The installed iPhone reads the sheet and closes it using its bearer session.
    const password = 'cook-task-fixture-password'
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('cook-account', 'cook', 'credential', 'cook', ?, 0, 0)").bind(await hashPassword(password)).run()
    const signed = await createAuth(env).api.signInEmail({ body: { email: 'cook@example.test', password }, asResponse: true })
    const token = signed.headers.get('set-auth-token')
    assert.ok(token)
    const app = new H3()
    app.get('/api/dashboard/today', todayRoute)
    app.get('/api/media/:asset_id', privateMediaRoute)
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
    // A reminder is sent once for a job: the cook, given it at 13:10 after today's reminders went, was told the job itself; a closed job is told about no more.
    assert.deepEqual((await automatic(cookThreads[0]!.id)).map(message => message.key), [jobKey(turnover)])
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:00'))
    assert.equal((await automatic(cookThreads[0]!.id)).length, 1, 'a job a person closed is not told about again')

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

    // Missing APNs configuration fails locally while leaving the new job actionable.
    const may = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'may', check_in_date: day(6), check_out_date: day(8), adults: 1, guest_name: 'May', guest_email: 'may@example.test', total_minor: 30_000 })
    const mayTask = await taskRow(`turnover:${may.id}`)
    assert.ok(mayTask)
    const mayWakeIndex = queue.pending.findIndex(({ body }) => body.type === 'stay.changed' && body.booking_id === may.id)
    assert.notEqual(mayWakeIndex, -1)
    const [mayWake] = queue.pending.splice(mayWakeIndex, 1)
    assert.ok(mayWake?.body.type === 'stay.changed' && mayWake.body.task_ids.includes(mayTask.id))
    const sessionId = await db.prepare('SELECT id FROM session WHERE userId = ?').bind(cook.userId).first<string>('id')
    assert.ok(sessionId)
    const device = { kind: 'apns', token: 'ab'.repeat(32), environment: 'sandbox' } as const
    const deviceOwner = { userId: cook.userId, sessionId }
    const { tasks: cookAlerts } = await getNotificationPreferences(db, cook.userId)
    await registerDevice(db, { ...device, ...deviceOwner })
    await setNotificationPreference(db, env, cook.userId, 'tasks', { email: false, whatsapp: false, push: true })
    const [firstMayDelivery] = await Promise.allSettled([queue.deliver(env, mayWake)])
    const mayThread = (await teamThreads(cook)).find(item => item.booking_id === may.id)!
    const mayPosts = await automatic(mayThread.id)
    assert.equal(mayPosts.length, 1)
    assert.equal(mayPosts[0]!.key, jobKey(mayTask))
    const mayPage = await conversationPageFor(db, env, cook, mayThread.id)
    const mayPost = mayPage.entries.find(entry => entry.type === 'message' && entry.job)
    assert.ok(mayPost?.type === 'message')
    assert.equal(mayPage.job_actions?.[mayPost.id], mayTask.id)
    assert.deepEqual(mayPost.deliveries.map(({ channel, status }) => [channel, status]), [['push', 'failed']])
    const mayAlerts = db.prepare(`SELECT id, channel, provider, status, error, provider_message_id, updated_at
      FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert' ORDER BY id`).bind(mayPost.id)
    const mayReceipts = (await mayAlerts.all()).results
    const apnsFailure = 'APNS_CONFIG_REQUIRED: APNS_KEY_ID is not configured for APNs delivery'
    assert.deepEqual(mayReceipts.map(({ channel, provider, status, error, provider_message_id }) => ({ channel, provider, status, error, provider_message_id })), [{
      channel: 'push', provider: 'apns', status: 'failed', error: apnsFailure, provider_message_id: null,
    }])
    assert.ok(firstMayDelivery.status === 'rejected', 'the queue must reject the first delivery after the assignment push fails')
    assert.ok(firstMayDelivery.reason instanceof AggregateError)
    const [mayNotificationFailure] = firstMayDelivery.reason.errors
    assert.ok(mayNotificationFailure instanceof AggregateError && mayNotificationFailure.cause instanceof Error)
    assert.equal(mayNotificationFailure.cause.message, `Push delivery failed: ${apnsFailure}`)
    assert.ok(queue.pending.includes(mayWake))
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:00'))
    assert.deepEqual(await automatic(mayThread.id), mayPosts)
    assert.deepEqual((await conversationPageFor(db, env, cook, mayThread.id)).job_actions, mayPage.job_actions)
    assert.deepEqual((await mayAlerts.all()).results, mayReceipts, 'redelivery leaves the original failed alert untouched')
    await unregisterDevice(db, device, deviceOwner)
    await setNotificationPreference(db, env, cook.userId, 'tasks', cookAlerts)

    // A cancelled stay cancels its job in the conversation at once.
    await cancelStay(db, env, manager, may.id, { version: may.version, reason: 'Guest asked', financial_writes_allowed: false })
    await runOrganizationJobs(queue, env, db, ORG, at(day(3), '14:05'))
    assert.deepEqual((await automatic(mayThread.id)).map(message => message.key), [jobKey({ id: (await taskRow(`turnover:${may.id}`))!.id, product_id: cabin.id }), `cancelled:${(await taskRow(`turnover:${may.id}`))!.id}`])

    // A job the owner takes for themselves has its conversation too, with the hosts alone: the job is posted there and its morning reminder follows, once.
    const leeTurnover = (await taskRow(`turnover:${lee.id}`))!
    const ownerViewer = await taskViewer(principal('owner', 'owner'))
    const leeCookThread = (await teamThreads(owner)).find(item => item.booking_id === lee.id && item.participants.some(person => person.id === cook.userId))
    assert.ok(leeCookThread)
    const reassignedLee = await updateTask(db, ownerViewer, leeTurnover.id, { version: leeTurnover.version, assigned_member_id: ownerViewer.memberId })
    const previousLeePage = await conversationPageFor(db, env, owner, leeCookThread.id)
    const previousLeePost = previousLeePage.entries.find(entry => entry.type === 'message' && entry.job && previousLeePage.job_actions?.[entry.id] === leeTurnover.id)
    assert.ok(previousLeePost, 'the previous cleaner’s post and its job action are still visible')
    assert.equal(previousLeePage.job_responses?.[previousLeePost.id], undefined, 'the owner cannot respond from the previous cleaner’s thread')
    const pendingLee = { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } }
    await assert.rejects(acceptTask(db, ownerViewer, leeTurnover.id, { version: reassignedLee.version }), pendingLee)
    await assert.rejects(declineTask(db, ownerViewer, leeTurnover.id, { version: reassignedLee.version }), pendingLee)
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '08:05'))
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '08:06'))
    const leeThreads = (await teamThreads(owner)).filter(item => item.booking_id === lee.id)
    const ownThread = leeThreads.find(item => item.participants.every(person => person.id === 'owner' || person.id === 'admin'))!
    const ownLeePage = await conversationPageFor(db, env, owner, ownThread.id)
    const ownLeePost = ownLeePage.entries.find(entry => entry.type === 'message' && entry.job && ownLeePage.job_actions?.[entry.id] === leeTurnover.id)
    assert.ok(ownLeePost)
    assert.deepEqual(ownLeePage.job_responses, { [ownLeePost.id]: { task_id: leeTurnover.id, version: reassignedLee.version } })
    assert.deepEqual((await automatic(ownThread.id)).map(message => message.key).filter(key => !key.startsWith('reminder:') || key.includes(':morning:')), [jobKey(leeTurnover), `reminder:${leeTurnover.id}:morning:${day(5)}`])
    // The cook, who had it, is told.
    assert.ok((await automatic(leeThreads.find(item => item.participants.some(person => person.id === 'cook'))!.id)).some(message => message.key === `released:${leeTurnover.id}`))

    // A person's own message in a job conversation counts as unread for the others, from where they read.
    await markConversationRead(db, { organizationId: ORG, conversationId: thread.id, userId: 'cleaner' })
    assert.equal(await isUnread(db, cleaner, thread.id), false)
    await sendConversationMessage(env, { ...await resolveConversationAccess(db, owner.userId, thread.id), userId: owner.userId, body: 'Thanks Cleo', photos: [], idempotencyKey: 'thanks-cleo', senderName: 'Olive Owner' })
    assert.equal(await isUnread(db, cleaner, thread.id), true)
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
    const repair = { kind: 'maintenance', title: 'AC not cooling', product_id: cabin.id, location_id: 'cabin-site', source_message_id: 'ac-report', due_at: at(day(5), '17:00').toISOString() }
    await assert.rejects(createTask(db, ownerViewer, { ...repair, assigned_member_id: 'm-cleaner', idempotency_key: 'ac-cleaner' }), { status: 422, data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
    await assert.rejects(createTask(db, ownerViewer, { ...repair, product_id: null, location_id: null, assigned_member_id: 'm-fixer', idempotency_key: 'ac-nowhere' }), { status: 422, data: { code: 'TASK_LOCATION_REQUIRED', field: 'location_id' } })
    await assert.rejects(createTask(db, ownerViewer, { ...repair, idempotency_key: 'ac-nobody' }), { status: 422, data: { code: 'JOB_ASSIGNEE_REQUIRED', field: 'assigned_member_id' } })
    const { task: ac } = await createTask(db, ownerViewer, { ...repair, assigned_member_id: 'm-fixer', idempotency_key: 'ac' })
    // Stored as the job of the guest's message, at the cabin, Fran's.
    assert.deepEqual(await db.prepare('SELECT kind, subject_type, subject_id, product_id, location_id, assigned_member_id, claim_role FROM tasks WHERE id = ?').bind(ac.id).first(),
      { kind: 'maintenance', subject_type: 'message', subject_id: 'ac-report', product_id: cabin.id, location_id: 'cabin-site', assigned_member_id: 'm-fixer', claim_role: null })
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '09:00'))

    // Fran's job is posted in the cabin's conversation with Fran and every owner and admin, with what Dee wrote and Dee's photo.
    const fixer = principal('fixer', 'maintenance', 'm-fixer')
    const [repairThread, ...otherRepairThreads] = await teamThreads(fixer)
    assert.deepEqual([otherRepairThreads.length, repairThread!.booking_id, repairThread!.participants.map(person => person.id).sort()], [0, null, ['admin', 'fixer', 'owner']])
    assert.equal((await db.prepare('SELECT location_id FROM conversations WHERE id = ?').bind(repairThread!.id).first<string>('location_id')), 'cabin-site')
    const repairPage = await conversationPageFor(db, env, fixer, repairThread!.id)
    const post = repairPage.entries.find(entry => entry.type === 'message' && entry.job)
    assert(post?.type === 'message')
    assert.equal(post.body, `Maintenance at Cabin: AC not cooling.\nDue ${ac.sheet.date}\nDee wrote: “The AC is blowing warm air.”`)
    assert.equal(post.photos.length, 1)
    // Its Done is on the post, for Fran.
    assert.deepEqual(repairPage.job_actions, { [post.id]: ac.id })
    // The cleaner, who looks after the cabin, does not see repair work; Fran sees only her own.
    await assert.rejects(getTask(db, cleanerViewer, ac.id), { status: 404 })
    const fixerViewer = await taskViewer(fixer)
    assert.deepEqual([(await getTask(db, fixerViewer, ac.id)).tag, (await getTask(db, fixerViewer, ac.id)).place], ['Maintenance', 'Cabin'])
    // Fran's Today has the card: it opens the job's conversation and closes in one tap.
    const readToday = async (input: Parameters<typeof prepareToday>[0]) => { const plan = prepareToday(input); return plan.read(await executeBatch(db, plan.queries)) }
    const fixerToday = await readToday({ slug: ORG, userId: 'fixer', range: 'today', now: new Date(at(day(5), '09:00')) })
    const card = fixerToday.cards.find(item => item.id === `task:${ac.id}`)
    assert.deepEqual([card?.when, card?.headline, card?.line, card?.to, card?.done?.path], ['Maintenance · Due today', 'AC not cooling', 'Cabin', `/dashboard/${ORG}/messages/${repairThread!.id}`, `/api/organizations/${ORG}/tasks/${ac.id}/complete`])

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
    // Fran stops doing maintenance: her open repair goes to the owner, she is told it is no longer hers, and it leaves her view.
    await db.prepare("UPDATE member SET role = 'cleaner' WHERE id = 'm-fixer'").run()
    await reconcileResponsibilities(env, db, { organizationId: ORG })
    assert.equal(await db.prepare('SELECT assigned_member_id FROM tasks WHERE id = ?').bind(handedBack.id).first<string>('assigned_member_id'), 'm-owner')
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:15'))
    assert.equal((await automatic(repairThread!.id)).filter(message => message.key.startsWith(`released:${hinge.id}`)).length, 2, 'released again after it came back')
    await assert.rejects(getTask(db, await taskViewer(principal('fixer', 'cleaner', 'm-fixer')), handedBack.id), { status: 404 })
    await db.prepare("UPDATE member SET role = 'maintenance' WHERE id = 'm-fixer'").run()

    // When Fran leaves, her open repair goes to the owner, found by role even when the owner holds two.
    await db.prepare("UPDATE member SET role = 'owner,maintenance' WHERE id = 'm-owner'").run()
    const { task: leak } = await createTask(db, ownerViewer, { kind: 'maintenance', title: 'Tap drips', location_id: 'cabin-site', assigned_member_id: 'm-fixer', idempotency_key: 'leak' })
    await db.prepare("DELETE FROM member WHERE id = 'm-fixer'").run()
    await reconcileResponsibilities(env, db, { organizationId: ORG })
    assert.equal(await db.prepare('SELECT assigned_member_id FROM tasks WHERE id = ?').bind(leak.id).first<string>('assigned_member_id'), 'm-owner')

    // A home's turnover checklist (#2091): Done names what is missing, counts follow only a same-day arrival, and the submission is one message.
    // A reference photo is uploaded for the checklist and stored privately: its link is signed, and it is never a library asset.
    const reference = (await storeReferencePhoto(db, env, { organizationId: ORG, userId: 'owner', productId: cabin.id, idempotencyKey: 'bed-reference', sourceFileId: 'bed-file', file: async () => ({ buffer: pixels, contentType: 'image/avif', filename: 'bed.avif' }) })).asset_id
    assert.equal((await db.prepare('SELECT public_url FROM media_assets WHERE id = ?').bind(reference).first('public_url')), null)
    const replayedReference = await storeReferencePhoto(db, env, { organizationId: ORG, userId: 'owner', productId: cabin.id, idempotencyKey: 'bed-reference', sourceFileId: 'bed-file',
      file: async () => { throw new Error('The original attachment URL has expired') } })
    assert.equal(replayedReference.asset_id, reference)
    await assert.rejects(storeReferencePhoto(db, env, { organizationId: ORG, userId: 'owner', productId: 'not-a-home',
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
      VALUES ('loft-site', ?, 'loft', 'Loft', 'active', ?, '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG, ZONE).run()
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
    // The same Today detail links to the team conversation once the assignment is posted.
    const detailUrl = new URL('/api/dashboard/today', 'https://proof.example')
    detailUrl.search = new URLSearchParams({ org: ORG, range: 'today', document: 'true', locale: 'en', task_id: annTurnover.id }).toString()
    const readAssignedDetail = async () => {
      const response = await app.request(Object.assign(new Request(detailUrl, { headers: { authorization: `Bearer ${token}` } }),
        { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      const { children } = todayScreenResponseSchema.parse(await response.json()).screen.layout.body
      assert.ok(children)
      return children
    }
    const beforePost = await readAssignedDetail()
    const unavailable = beforePost.find(node => node.id === 'task-job-pending')
    assert.deepEqual([unavailable?.kind, unavailable?.role, unavailable?.text, unavailable?.action],
      ['text', 'status', platformText('en', 'cms.task_conversation_unavailable'), undefined])
    assert.equal(beforePost.some(node => node.id === 'task-team-conversation'), false)

    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:20'))
    const afterPost = await readAssignedDetail()
    const annThread = (await teamThreads(cook)).find(item => item.booking_id === ann.id)!
    assert.equal(afterPost.some(node => node.id === 'task-job-pending'), false)
    const openConversation = afterPost.find(node => node.id === 'task-team-conversation')
    assert.deepEqual([openConversation?.text, openConversation?.action], [platformText('en', 'cms.open_conversation'), {
      kind: 'route', presentation: 'page', native: 'team_conversation',
      to: `/dashboard/${ORG}/messages/${annThread.id}`, query: { conversation_id: annThread.id },
    }])
    const offered = await conversationPageFor(db, env, cook, annThread.id)
    const assignment = offered.entries.find(entry => entry.type === 'message' && entry.job)
    assert.ok(assignment)
    assert.deepEqual(offered.job_checklists, [assignment.id])
    const submit = async (body: FormData) => app.request(Object.assign(new Request(`https://proof.example/api/organizations/${ORG}/tasks/${annTurnover.id}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body,
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const answers = (withBedPhoto: boolean) => {
      const form = new FormData()
      form.set('checklist', JSON.stringify({ items: [{ id: bed, confirmed: true }, { id: remote, confirmed: true }, { id: towels, counted: 4 }, { id: paper, counted: 1 }] }))
      if (withBedPhoto) form.append(`photo:${bed}`, new File([pixels], 'bed.avif', { type: 'image/avif' }))
      return form
    }
    // Cy's card says the home is not cleaned yet, from the stored turnover; once Cy has arrived, the open job is no longer open work.
    const cyCard = async (when: Date) => (await readToday({ slug: ORG, userId: 'owner', range: 'upcoming', now: when })).cards.find(item => item.id === `booking:${cy.id}`)
    assert.match((await cyCard(at(day(9), '09:00')))!.line ?? '', /Not cleaned yet/)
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
    const accepted = await submit(answers(true))
    assert.equal(accepted.status, 200, await accepted.clone().text())
    assert.equal((await taskRow(`turnover:${ann.id}`))!.status, 'done')
    const submitted = (await conversationPageFor(db, env, owner, annThread.id)).entries.filter(entry => entry.type === 'message' && !entry.automatic)
    assert.equal(submitted.length, 1, 'one message carries the whole checklist')
    assert.equal(submitted[0]?.type === 'message' && submitted[0].assigned_user_id, cook.userId)
    const submittedCard = submitted[0]!.type === 'message' ? submitted[0]!.checklist! : null
    assert.deepEqual(submittedCard && [submittedCard.summary, submittedCard.items[0]!.id, submittedCard.items[0]!.shortage, submittedCard.items.find(item => item.id === towels)!.required], ['3 of 4 done · 1 short', paper, 1, 4])
    assert.match((await cyCard(at(day(9), '09:00')))!.line ?? '', /Ready · shortage flagged/)
    assert.equal(submittedCard!.items.find(item => item.id === bed)!.photo?.id, submitted[0]!.type === 'message' ? submitted[0]!.photos[0]!.id : null)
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
    await closeTask(db, ownerViewer, annTurnover.id, { status: 'done', env })
    assert.equal(await db.prepare('SELECT body FROM messages WHERE dedupe_key = ?').bind(`task-closed:${annTurnover.id}:${reopened.version + 1}`).first<string>('body'), 'Done without the checklist')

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
    await assert.rejects(postJobs({ ...env, NUXT_PUBLIC_PLATFORM_DOMAIN: 'ftp://proof.example' }, db, ORG, [eveClean.id], false),
      /NUXT_PUBLIC_PLATFORM_DOMAIN must be an HTTP or HTTPS URL/)
    assert.deepEqual((await eveAlerts.all()).results, [])
    await postJobs(env, db, ORG, [eveClean.id], false)
    assert.deepEqual((await eveAlerts.all()).results, [{ status: 'sent', recipient: 'cara@example.test' }])
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:30'))
    assert.deepEqual((await eveAlerts.all()).results, [{ status: 'sent', recipient: 'cara@example.test' }], 'redelivery leaves one assignment alert')
    await setNotificationPreference(db, env, cara.principal.userId, 'tasks', originalAlerts)
    await declineTask(db, cara, eveClean.id, { version: eveClean.version, reason: 'Away that week' })
    // The job post is for its cleaner; Cara's answer is for everyone else seated, so it is the owner's unread.
    const answered = await db.prepare('SELECT conversation_id FROM messages WHERE dedupe_key = ?').bind(`task-response:${eveClean.id}:${eveClean.version + 1}`).first<{ conversation_id: string }>()
    assert.equal(await isUnread(db, ownerPrincipal, answered!.conversation_id), true)
    const handedOn = (await taskRow(`turnover:${eve.id}`))!
    assert.equal(handedOn.assigned_member_id, dot.memberId)
    const readHandedOnDetail = async () => {
      const url = new URL('/api/dashboard/today', 'https://proof.example')
      url.search = new URLSearchParams({ org: ORG, document: 'true', locale: 'en', task_id: eveClean.id }).toString()
      const plan = prepareDashboardToday(ORG, { env, event: new H3Event(new Request(url)) }, true)(membershipBySlugQuery(ORG, dot.principal.userId))
      const children = (await plan.read(await executeBatch(db, plan.queries))).document?.screen.layout.body.children
      assert.ok(children)
      return children
    }
    const beforeHandoverPost = await readHandedOnDetail()
    assert.equal(beforeHandoverPost.find(node => node.id === 'task-job-pending')?.text, platformText('en', 'cms.task_conversation_unavailable'))
    assert.equal(beforeHandoverPost.some(node => node.id === 'task-team-conversation' || node.id === 'task-accept'), false)
    const pendingTask = await getTask(db, dot, eveClean.id)
    assert.deepEqual([pendingTask.version, pendingTask.can.accept, pendingTask.can.decline], [handedOn.version, false, false])
    const pending = { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } }
    await assert.rejects(acceptTask(db, dot, eveClean.id, { version: handedOn.version }), pending)
    await assert.rejects(declineTask(db, dot, eveClean.id, { version: handedOn.version }), pending)
    assert.deepEqual(await taskRow(`turnover:${eve.id}`), handedOn)

    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    const postedTask = await getTask(db, dot, eveClean.id)
    assert.deepEqual([postedTask.version, postedTask.can.accept, postedTask.can.decline], [handedOn.version, true, true])
    const afterHandoverPost = await readHandedOnDetail()
    assert.equal(afterHandoverPost.some(node => node.id === 'task-job-pending'), false)
    const teamAction = afterHandoverPost.find(node => node.id === 'task-team-conversation')?.action
    assert.ok(teamAction?.kind === 'route' && teamAction.native === 'team_conversation')
    const conversationId = teamAction.query?.conversation_id
    assert.ok(typeof conversationId === 'string')
    const page = await conversationPageFor(db, env, dot.principal, conversationId)
    assert.deepEqual(Object.values(page.job_responses ?? {}), [{ task_id: eveClean.id, version: handedOn.version }])
    await declineTask(db, dot, eveClean.id, { version: handedOn.version, reason: null })
    assert.ok((await automatic(conversationId)).some(message => message.key === `response:${eveClean.id}:${handedOn.version + 1}`))
    assert.equal((await taskRow(`turnover:${eve.id}`))!.assigned_member_id, 'm-cook', 'with no cleaner left it reaches the host')
    assert.deepEqual((await getTask(db, ownerViewer, eveClean.id)).confirmation?.declined, [{ name: 'Cara', reason: 'Away that week' }, { name: 'Dot', reason: null }])
    // The host is alerted by the job's post in their own conversation, which says who could not do it and why.
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:31'))
    const hostPost = await db.prepare(`SELECT m.id, m.body FROM messages m JOIN conversation_participants seat ON seat.conversation_id = m.conversation_id AND seat.user_id = 'cook'
      WHERE m.author_kind = ? AND json_extract(m.payload_json, '$.key') = ? ORDER BY m.sequence DESC LIMIT 1`).bind(PLATFORM_MESSAGE_AUTHOR_KIND, jobKey(eveClean)).first<{ id: string; body: string }>()
    assert.match(hostPost!.body, /Cara can’t do it: Away that week\.\nDot can’t do it\./)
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
    assert.notEqual(await returnedJob(cara), returnedPost, 'a later return gets a new post')
    await acceptTask(db, cara, eveClean.id, { version: (await taskRow(`turnover:${eve.id}`))!.version })
    assert.equal((await getTask(db, ownerViewer, eveClean.id)).confirmation?.label, 'Confirmed by Cara')
    // Accept makes a clean confirmed, by name.
    const fayClean = (await taskRow(`turnover:${fay.id}`))!
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:32'))
    await acceptTask(db, cara, fayClean.id, { version: fayClean.version })
    assert.equal((await getTask(db, ownerViewer, fayClean.id)).confirmation?.label, 'Confirmed by Cara')
    // Handed to someone else and back by hand, it is confirmed only once Cara accepts again.
    for (const memberId of ['m-dot', 'm-cara']) await updateTask(db, ownerViewer, fayClean.id, { version: (await taskRow(`turnover:${fay.id}`))!.version, assigned_member_id: memberId })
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

    // Opening the offered job from Today is a read for an eligible cleaner; Accept is a separate control.
    const beforeOpen = await taskRow(`turnover:${gus.id}`)
    assert.ok(beforeOpen)
    assert.deepEqual([beforeOpen.status, beforeOpen.accepted_member_id], ['open', null])
    const readOfferedToday = (userId: string) => readToday({ slug: ORG, userId, range: 'today', now: at(day(27), '09:00'), document: true })
    const taskCardId = `task:${gusClean.id}`
    const cleanerToday = await readOfferedToday(cara.principal.userId)
    const cleanTitle = cleanerToday.cards.find(card => card.id === taskCardId)?.headline
    assert.equal(cleanTitle, 'Clean up after Gus')
    const matchingCleans = await listTasks(db, cara, { range: 'today', assignee: 'all', kind: 'turnover', q: cleanTitle }, at(day(27), '09:00'))
    assert.deepEqual(matchingCleans.sections.flatMap(section => section.tasks.map(task => [task.id, task.title])), [[gusClean.id, cleanTitle]])
    const cardNode = cleanerToday.document?.screen.layout.body.children?.find(node => node.id === 'today-list')
      ?.children?.find(node => node.id === `today-item:${taskCardId}`)
    assert.ok(cardNode)
    assert.equal(cardNode.action, undefined)
    const openJob = cardNode.children?.find(node => node.id === `open:${taskCardId}`)?.action
    assert.ok(openJob?.kind === 'route' && openJob.document?.kind === 'agenda')
    assert.equal(openJob.to, `/dashboard/${ORG}?task_id=${gusClean.id}`)
    const claimAction = cardNode.children?.find(node => node.id === `today-item-claim:${taskCardId}`)?.action
    assert.deepEqual(claimAction, { kind: 'submit', method: 'PATCH', endpoint: `/api/organizations/${ORG}/tasks/${gusClean.id}`,
      body: { claim: true, version: beforeOpen.version }, expect: { task: { id: gusClean.id, version: beforeOpen.version + 1, assignee: { you: true } } } })

    const endpoint = new URL(openJob.document.endpoint, 'https://proof.example')
    assert.equal(endpoint.pathname, '/api/dashboard/today')
    assert.deepEqual(Object.fromEntries(endpoint.searchParams), { org: ORG, range: 'today', document: 'true', locale: 'en', task_id: gusClean.id })
    const readOpenedJob = async (userId: string) => {
      const event = new H3Event(new Request(endpoint))
      const plan = prepareDashboardToday(ORG, { env, event }, true)(membershipBySlugQuery(ORG, userId))
      return (await plan.read(await executeBatch(db, plan.queries))).document?.screen
    }
    const cleanerDetail = await readOpenedJob(cara.principal.userId)
    assert.ok(cleanerDetail)
    const cleanerActions = cleanerDetail.layout.body.children
    assert.deepEqual(cleanerActions?.find(node => node.id === 'task-claim')?.action, claimAction)
    assert.equal(cleanerActions?.some(node => node.id === 'task-job-pending'), false)
    assert.equal(cleanerActions?.some(node => ['task-accept', 'task-done', 'task-booking', 'task-subject-conversation'].includes(node.id)), false)
    const back = cleanerDetail.layout.header.children?.find(node => node.id === 'task-back')?.action
    assert.ok(back?.kind === 'route')
    assert.equal(back.to, `/dashboard/${ORG}`)

    for (const userId of [owner.userId, 'admin']) {
      const today = await readOfferedToday(userId)
      const summary = today.document?.screen.layout.body.children?.find(node => node.id === 'cleaning-assignments')
      assert.ok(summary?.children?.some(group => group.children?.some(node => node.id === `cleaning-home-${gusClean.id}`)), userId)
      assert.equal(today.cards.some(card => card.id === taskCardId), false, userId)
      const detail = await readOpenedJob(userId)
      assert.ok(detail, userId)
      assert.equal(detail.title, cleanerDetail.title, userId)
      const actions = detail.layout.body.children
      assert.equal(actions?.some(node => node.id === 'task-claim' || node.id === 'task-accept'), false, userId)
      const booking = actions?.find(node => node.id === 'task-booking')?.action
      assert.ok(booking?.kind === 'route', userId)
      assert.equal(booking.to, `/dashboard/${ORG}/bookings/${gus.id}`, userId)
    }
    // The repairer's membership was removed above. Both reads must stop at the workspace boundary.
    await assert.rejects(readOfferedToday(fixer.userId), { status: 404, data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
    await assert.rejects(readOpenedJob(fixer.userId), { status: 404, data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
    assert.deepEqual(await taskRow(`turnover:${gus.id}`), beforeOpen, 'opening the job preserves the stored task')

    const race = await Promise.allSettled([acceptTask(db, cara, gusClean.id, { version: gusClean.version }), acceptTask(db, dot, gusClean.id, { version: gusClean.version })])
    assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
    assert.ok(race.some(result => result.status === 'rejected' && (result.reason as { data?: { code?: string } }).data?.code === 'TASK_CLAIM_UNAVAILABLE'))
    const won = (await taskRow(`turnover:${gus.id}`))!
    assert.ok(['m-cara', 'm-dot'].includes(won.assigned_member_id!) && won.accepted_member_id === won.assigned_member_id && won.claim_role === null)
    // Neither Done nor Skip can leave the winning cleaner’s team without a record.
    const winner = won.assigned_member_id === cara.memberId ? cara : dot
    const claimed = race.find(result => result.status === 'fulfilled')!.value
    const listedWinner = async () => (await listTasks(db, winner, { range: 'today', assignee: 'me' }, at(day(27), '09:00')))
      .sections.flatMap(section => section.tasks).find(task => task.id === won.id)
    const pendingJob = await listedWinner()
    assert.deepEqual([pendingJob?.can.complete, pendingJob?.can.skip, pendingJob?.action, pendingJob?.dismiss], [false, false, null, null])
    assert.deepEqual([claimed.can.complete, claimed.can.skip, claimed.action, claimed.dismiss], [false, false, null, null])
    const pendingActions = (await readOpenedJob(winner.principal.userId))?.layout.body.children
    assert.equal(pendingActions?.some(node => node.id === 'task-job-pending'), true)
    assert.equal(pendingActions?.some(node => node.id === 'task-done'), false)
    for (const status of ['done', 'skipped'] as const) await assert.rejects(closeTask(db, winner, won.id, { status, env }),
      { status: 409, data: { code: 'JOB_CONVERSATION_PENDING', field: 'task_id' } })
    assert.equal((await taskRow(`turnover:${gus.id}`))!.status, 'open')
    const otherCleaner = won.assigned_member_id === cara.memberId ? dot : cara
    assert.equal((await readOfferedToday(otherCleaner.principal.userId)).cards.some(card => card.id === taskCardId), false)
    await assert.rejects(readOpenedJob(otherCleaner.principal.userId), { status: 404, data: { code: 'TASK_NOT_FOUND' } })

    // The winner can finish after D1 commits the assignment and before its email alert fails.
    const winnerId = winner.principal.userId
    const { tasks: previousPreference } = await getNotificationPreferences(db, winnerId)
    await setNotificationPreference(db, env, winnerId, 'tasks', { email: true, whatsapp: false, push: false })
    const winningAssignment = db.prepare(`SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      JOIN conversation_participants seat ON seat.conversation_id = c.id AND seat.role = 'member' AND seat.user_id = ?
      WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND m.author_kind = ?
        AND json_extract(m.payload_json, '$.key') = ?`)
      .bind(winnerId, ORG, gus.id, PLATFORM_MESSAGE_AUTHOR_KIND, jobKey(won))
    const failingEnv = { ...env }
    let interleavedPost: string | null = null
    const racing = new Proxy(db, { get(target, property) {
      if (property === 'batch') return async (...args: Parameters<D1Database['batch']>) => {
        const results = await target.batch(...args)
        if (interleavedPost === null) {
          interleavedPost = await winningAssignment.first<string>('id')
          if (interleavedPost !== null) {
            assert.equal((await readOpenedJob(winnerId))?.layout.body.children?.some(node => node.id === 'task-done'), true)
            const postedJob = await listedWinner()
            assert.deepEqual([postedJob?.can.complete, postedJob?.can.skip], [true, true])
            await closeTask(db, winner, won.id, { status: 'done', env })
            // The prior assignee's release can also send email. Fail only after the winner's post commits.
            delete failingEnv.EMAIL_REPLY_SECRET
          }
        }
        return results
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    await assert.rejects(postJobs(failingEnv, racing, ORG, [won.id], false), (error: unknown) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 1)
      const [notification] = error.errors
      assert.ok(notification instanceof AggregateError && notification.cause instanceof Error)
      assert.equal(notification.cause.message, 'EMAIL_REPLY_SECRET is required to sign and verify reply addresses')
      return true
    })
    assert.ok(interleavedPost, 'the winning assignment committed before the alert failed')
    const closedByWinner = await taskRow(`turnover:${gus.id}`)
    assert.deepEqual([closedByWinner?.status, closedByWinner?.closed_by_user_id], ['done', winnerId])
    await setNotificationPreference(db, env, winnerId, 'tasks', previousPreference)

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

    // A first alert failure must leave an open assignment the cleaner can act on.
    const caraId = cara.principal.userId
    const { tasks: caraPreference } = await getNotificationPreferences(db, caraId)
    await setNotificationPreference(db, env, caraId, 'tasks', { email: true, whatsapp: false, push: false })
    await assert.rejects(postJobs(failingEnv, db, ORG, [halClean.id], false), (error: unknown) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 1)
      const [notification] = error.errors
      assert.ok(notification instanceof AggregateError && notification.cause instanceof Error)
      assert.equal(notification.cause.message, 'EMAIL_REPLY_SECRET is required to sign and verify reply addresses')
      return true
    })
    const handoffPosts = db.prepare(`SELECT m.id, m.conversation_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND m.author_kind = ?
        AND (json_extract(m.payload_json, '$.key') = ? OR instr(json_extract(m.payload_json, '$.key'), ?) = 1)`)
      .bind(ORG, hal.id, PLATFORM_MESSAGE_AUTHOR_KIND, jobKey(halClean), `${jobKey(halClean)}:after:`)
    const { results: postsAfterFailure } = await handoffPosts.all<{ id: string; conversation_id: string }>()
    assert.equal(postsAfterFailure.length, 1, 'the first assignment survives its failed alert')
    const [handoffPost] = postsAfterFailure
    assert.ok(handoffPost)
    const assignmentEmails = db.prepare(`SELECT id, status, json_extract(email_json, '$.message.to') AS recipient
      FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert' AND channel = 'email'`)
    const assignmentEmail = assignmentEmails.bind(handoffPost.id)
    const pendingEmail = await assignmentEmail.first<{ id: string; status: string }>()
    assert.ok(pendingEmail)
    assert.equal(pendingEmail.status, 'pending')
    const handoffPage = await conversationPageFor(db, env, cara.principal, handoffPost.conversation_id)
    assert.equal(handoffPage.job_actions?.[handoffPost.id], halClean.id)
    const assignedAfterFailure = await getTask(db, cara, halClean.id)
    assert.deepEqual([assignedAfterFailure.status, assignedAfterFailure.can.complete, assignedAfterFailure.can.skip], ['open', true, true])

    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:34'))
    assert.deepEqual((await handoffPosts.all()).results, postsAfterFailure, 'replay keeps the same sole assignment')
    assert.deepEqual((await assignmentEmail.all()).results, [{ id: pendingEmail.id, status: 'sent', recipient: 'cara@example.test' }])
    await setNotificationPreference(db, env, caraId, 'tasks', caraPreference)
    const assignedAfterPost = await getTask(db, cara, halClean.id)
    assert.deepEqual([assignedAfterPost.can.complete, assignedAfterPost.can.skip], [true, true])
    // Replaying the queued claim keeps the same assignment post ahead of the winner's Done.
    assert.deepEqual((await db.prepare(`SELECT post.id AS post_id, m.body, m.author_user_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      JOIN tasks t ON t.organization_id = c.organization_id AND t.subject_id = c.booking_id
      JOIN messages post ON post.conversation_id = c.id AND post.sequence < m.sequence
        AND post.author_kind = ? AND instr(post.body, ?) > 0
      WHERE t.id = ? AND t.status = 'done' AND c.kind = 'team' AND m.dedupe_key = 'task-closed:' || t.id || ':' || t.version`)
      .bind(PLATFORM_MESSAGE_AUTHOR_KIND, winner === cara ? 'Cara accepted this clean.' : 'Dot accepted this clean.', won.id).all()).results,
    [{ post_id: interleavedPost, body: 'Done', author_user_id: winnerId }])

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
    await db.prepare("UPDATE member SET role = 'admin,cleaner' WHERE id = 'm-cook'").run()
    const hostCleaner = await taskViewer(principal('cook', 'admin,cleaner'))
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
    const halThread = (userId: string) => db.prepare(`SELECT c.id FROM conversations c JOIN conversation_participants seat ON seat.conversation_id = c.id
      WHERE c.organization_id = ? AND c.kind = 'team' AND c.booking_id = ? AND seat.user_id = ? AND seat.role = 'member'`)
      .bind(ORG, hal.id, userId).first<string>('id')
    const priorThread = await halThread(cara.principal.userId)
    assert.ok(priorThread)
    const priorPage = await conversationPageFor(db, env, cara.principal, priorThread)
    await acceptTask(db, managerCleaner, halClean.id, { version: (await getTask(db, managerCleaner, halClean.id)).version })
    assert.equal((await getTask(db, ownerViewer, halClean.id)).confirmation?.label, 'Confirmed by Dot')
    const afterClaim = await conversationPageFor(db, env, cara.principal, priorThread)
    assert.deepEqual(afterClaim.entries.map(entry => entry.id), priorPage.entries.map(entry => entry.id),
      'an immediate claim adds no response to the previous cleaner’s transcript')
    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:35'))
    const currentThread = await halThread(managerCleaner.principal.userId)
    assert.ok(currentThread)
    assert.notEqual(currentThread, priorThread)
    const currentPage = await conversationPageFor(db, env, managerCleaner.principal, currentThread)
    assert.deepEqual(currentPage.conversation.participants.map(person => person.id).sort(), ['admin', 'cook', 'dot', 'owner'])
    const confirmedPost = currentPage.entries.find(entry => entry.type === 'message' && currentPage.job_actions?.[entry.id] === halClean.id)
    assert.ok(confirmedPost?.type === 'message' && confirmedPost.automatic && confirmedPost.job)
    assert.equal(confirmedPost.job_confirmation, 'confirmed')
    await declineTask(db, managerCleaner, halClean.id, { version: (await getTask(db, managerCleaner, halClean.id)).version })
    const handoffWake = queue.pending.findLast(item => item.body.type === 'jobs.changed' && item.body.task_ids.includes(halClean.id))
    assert.ok(handoffWake)
    const afterDecline = await conversationPageFor(db, env, owner, currentThread)
    assert.deepEqual(afterDecline.entries.flatMap(entry => entry.type === 'message' && entry.job
      ? entry.body?.split('\n').filter(line => line === 'Dot accepted this clean.') ?? [] : []), ['Dot accepted this clean.'])
    const heldByHost = await getTask(db, ownerViewer, halClean.id)
    assert.deepEqual([heldByHost.assignee?.name, heldByHost.confirmation?.state, heldByHost.confirmation?.declined.map(person => person.name)],
      ['Cam Cook', 'not_confirmed', ['Cara', 'Dot']])

    // The host becomes eligible while holding the clean, before the handoff is posted.
    await setListingAccess(db, env, ownerPrincipal, { listingId: cabin.id, memberId: hostCleaner.memberId, access: 'tasks' })
    const hostTeam = await readHomeTeam(db, manager, cabin.id)
    assert.equal(hostTeam.host.member_id, hostCleaner.memberId)
    const hostGrant = hostTeam.members.find(member => member.member_id === hostCleaner.memberId)
    assert.deepEqual([hostGrant?.role, hostGrant?.access, hostGrant?.cleaner], ['admin,cleaner', 'tasks', true])
    const hostOffer = await getTask(db, hostCleaner, halClean.id)
    assert.deepEqual([hostOffer.assignee?.you, hostOffer.confirmation?.state, hostOffer.can.accept], [true, 'offered', true])
    const newHalThreads = async () => (await db.prepare(`SELECT id FROM conversations
      WHERE organization_id = ? AND kind = 'team' AND booking_id = ? AND id NOT IN (?, ?)`)
      .bind(ORG, hal.id, priorThread, currentThread).all<{ id: string }>()).results.map(thread => thread.id)
    const acceptance = 'Cam accepted this clean.'
    const assertPreviousCleanersSeeNoAcceptance = async () => {
      for (const [viewer, threadId] of [[cara, priorThread], [managerCleaner, currentThread]] as const) {
        const previousPage = await conversationPageFor(db, env, viewer.principal, threadId)
        assert.equal(previousPage.entries.some(entry => entry.type === 'message' && entry.body?.includes(acceptance)), false)
      }
    }
    assert.deepEqual(await newHalThreads(), [])
    await assertPreviousCleanersSeeNoAcceptance()

    await updateTask(db, hostCleaner, halClean.id, { version: hostOffer.version, claim: true })
    const confirmedByHost = await getTask(db, ownerViewer, halClean.id)
    assert.deepEqual([confirmedByHost.version, confirmedByHost.assignee, confirmedByHost.confirmation?.state, confirmedByHost.confirmation?.declined],
      [hostOffer.version + 1, heldByHost.assignee, 'confirmed', heldByHost.confirmation?.declined])
    assert.ok(queue.pending.includes(handoffWake))
    await assertPreviousCleanersSeeNoAcceptance()

    await runOrganizationJobs(queue, env, db, ORG, at(day(5), '10:36'))
    const hostThreads = await newHalThreads()
    assert.equal(hostThreads.length, 1)
    const [hostThread] = hostThreads
    assert.ok(hostThread)
    const readHostPage = () => conversationPageFor(db, env, hostCleaner.principal, hostThread)
    const hostClaimPage = await readHostPage()
    assert.deepEqual(hostClaimPage.conversation.participants.map(person => person.id).sort(), ['admin', 'cook', 'owner'])
    assert.deepEqual(hostClaimPage.entries.flatMap(entry => entry.type === 'message' && entry.job ? [entry.job_confirmation] : []), ['confirmed'])
    assert.deepEqual(hostClaimPage.entries.flatMap(entry => entry.type === 'message'
      ? (entry.body?.split('\n') ?? []).filter(line => line === acceptance).map(() => [entry.automatic, Boolean(entry.job)]) : []), [[true, true]])

    await queue.deliver(env, handoffWake)
    assert.deepEqual(await newHalThreads(), hostThreads)
    assert.deepEqual((await readHostPage()).entries.map(entry => entry.id), hostClaimPage.entries.map(entry => entry.id))
    await assertPreviousCleanersSeeNoAcceptance()
  } finally {
    await runtime.dispose()
  }
})
