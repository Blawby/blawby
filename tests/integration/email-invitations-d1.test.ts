import assert from 'node:assert/strict'
import test from 'node:test'
import { hashPassword } from 'better-auth/crypto'
import { Miniflare } from 'miniflare'
import { captureEvents } from './support/events.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { H3 } from 'h3'
import invitationRoute from '../../server/api/account/invitation.get.ts'
import { formatTimestamp } from '../../utils/timezone.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen.ts'
import { teamScreenEndpoint } from '../../shared/catalog-routes.ts'
import { applySchema } from './support/schema.ts'
import { createTeamThread } from '../../server/domain/team-messages.ts'
import { resolveConversationAccess } from '../../server/domain/conversations.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { setNotificationPreference } from '../../server/domain/notification-preferences.ts'
import { joinedMemberPrincipal } from '../../server/utils/member-access.ts'
import threadRoute from '../../server/api/messages/[conversation_id]/screen.get.ts'
import { invitationScreenSchema } from '../../shared/auth/invitation.ts'

const BASE = 'https://invitation-proof.example'
const PASSWORD = 'InvitationProof123!'
const ORG = 'org'
const INVITEE = 'cleaner@fixture.blawby.com'

test('invitation and team links verify only their recorded mailbox and require current access', { timeout: 120_000 }, async (t) => {
  const deliveries = t.mock.method(console, 'info', () => {})
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'invitation-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'invitation-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: captureEvents().binding, BETTER_AUTH_SECRET: 'invitation-proof-secret-long-enough', BETTER_AUTH_URL: BASE,
      NUXT_PUBLIC_PLATFORM_DOMAIN: BASE, STRIPE_SECRET_KEY: 'sk_test_invitation_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
      RESEND_API_KEY: 're_controlled_invitation_fixture', EMAIL_FROM: 'Blawby <sender@fixture.blawby.com>',
      EMAIL_REPLY_DOMAIN: 'reply.invitation-proof.example', EMAIL_REPLY_SECRET: 'invitation-reply-proof' } as CloudflareEnv
    const mail: Array<{ to: string[]; html: string; text: string }> = []
    let rejectMail = false
    const fetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== 'https://api.resend.com') return fetch(input, init)
      assert.deepEqual([init?.method, url.pathname], ['POST', '/emails'])
      if (rejectMail) return Response.json({ name: 'application_error', message: 'Fixture refused the email' }, { status: 503 })
      mail.push(JSON.parse(String(init?.body)))
      return Response.json({ id: 'fixture-mail-' + mail.length })
    })
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Strut Stays', 'strut', 'strut', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', 'America/Denver')`).bind(ORG).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    // The owner, and the same invitee already signed in with Apple under a relay address.
    for (const [id, email] of [['owner', 'owner@invitation-proof.example'], ['relay', 'relay@invitation-proof.example'], ['invitee', INVITEE]]) {
      await db.prepare('INSERT INTO user (id, name, email, "emailVerified", createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, id, email).run()
      await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, 0, 0)")
        .bind(`account-${id}`, id, id, await hashPassword(PASSWORD)).run()
    }
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', ?, 'owner', 'owner', 0)").bind(ORG).run()

    const auth = createAuth(env)
    const post = async (path: string, credential: string | null | { cookie: string }, body: unknown) => {
      const response = await auth.handler(new Request(`${BASE}/api/auth${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...typeof credential === 'string' ? { authorization: `Bearer ${credential}` } : credential }, body: JSON.stringify(body),
      }))
      const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      return { status: response.status, token: response.headers.get('set-auth-token'), cookie, body: await response.json() as Record<string, unknown> }
    }
    const signIn = async (email: string) => {
      const response = await post('/sign-in/email', null, { email, password: PASSWORD })
      assert.equal(response.status, 200)
      return response.token!
    }
    const createBusiness = (token: string, slug: string) => post('/organization/create', token, { name: 'Cleaner Co', slug, default_currency: 'USD', timezone: 'America/Denver' })

    // Better Auth leaves expired invitations in the table. The owner can invite the same address again.
    const ownerToken = await signIn('owner@invitation-proof.example')
    const invite = (email: string) => post('/organization/invite-member', ownerToken, { organizationId: ORG, email, role: 'cleaner' })
    const original = await invite(INVITEE)
    assert.equal(original.status, 200)
    await db.prepare('UPDATE invitation SET expiresAt = 0 WHERE id = ?').bind(original.body.id).run()
    const invited = await invite(INVITEE)
    assert.equal(invited.status, 200)
    const invitationId = String(invited.body.id)
    const emailExpiry = formatTimestamp(String(invited.body.expiresAt), 'en', 'America/Denver', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
    assert.ok(deliveries.mock.calls.some(({ arguments: [event, details] }) => event === 'email_delivery_log_only'
      && details?.title === `owner invited you to join Strut Stays on Blawby as Cleaner · accept by ${emailExpiry}`))
    assert.notEqual(invitationId, original.body.id)
    const deliveryReceipts = () => db.prepare(`
      SELECT d.provider_message_id FROM guest_thread_deliveries d JOIN activity_entries a ON a.id = d.activity_entry_id
      WHERE a.dedupe_key = ? AND a.organization_id = ? AND d.provider = 'log_only' AND d.status = 'sent'
    `).bind(`organization-invitation:${invitationId}`, ORG).all<{ provider_message_id: string }>()
    const beforeResend = await deliveryReceipts()
    assert.equal(beforeResend.results.length, 1)
    const resent = await post('/organization/invite-member', ownerToken, { organizationId: ORG, email: INVITEE, role: 'member', resend: true })
    assert.deepEqual([resent.status, resent.body.id], [200, invitationId])
    const afterResend = await deliveryReceipts()
    assert.equal(afterResend.results.length, 2)
    assert.equal(new Set(afterResend.results.map(receipt => receipt.provider_message_id)).size, 2)

    // The Team list says when an invitation's email went and when it lapses, and says so when the email was not sent.
    const app = new H3()
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/account/invitation', invitationRoute)
    app.get('/api/messages/:conversation_id/screen', threadRoute)
    const row = async (email: string) => {
      const response = await app.request(Object.assign(new Request(new URL(teamScreenEndpoint('strut', 'index'), BASE), { headers: { authorization: `Bearer ${ownerToken}`, origin: BASE } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      const found = catalogScreenDocumentSchema.parse(await response.json()).rows.find(item => item.label === email)
      return { summary: found?.summary, lines: found?.lines }
    }
    const day = (at: Date) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'America/Denver' }).format(at)
    const expires = day(new Date(String(resent.body.expiresAt)))
    const sentAt = await db.prepare(`SELECT max(d.created_at) AS sent_at FROM guest_thread_deliveries d JOIN activity_entries a ON a.id = d.activity_entry_id
      WHERE a.dedupe_key = ? AND a.organization_id = ?`).bind(`organization-invitation:${invitationId}`, ORG).first<string>('sent_at')
    assert.deepEqual(await row(INVITEE), { summary: `Cleaner · Sent ${day(new Date(sentAt!))} · Expires ${expires}`, lines: [] })
    // Where email is real, an address on a reserved domain is refused and the refusal is recorded.
    env.EMAIL_DELIVERY_MODE = 'provider'
    const unsent = await invite('unsent@invitation-proof.example')
    env.EMAIL_DELIVERY_MODE = 'log_only'
    assert.equal(unsent.status, 200, JSON.stringify(unsent.body))
    assert.deepEqual(await row('unsent@invitation-proof.example'), { summary: `Cleaner · Expires ${day(new Date(String(unsent.body.expiresAt)))}`, lines: ['The invitation email wasn’t sent. Resend it to try again.'] })

    const getInvitation = async (token?: string) => {
      const url = new URL('/api/auth/organization/get-invitation', BASE)
      url.searchParams.set('id', invitationId)
      const response = await auth.handler(new Request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    assert.equal((await getInvitation()).status, 401)
    const otherLogin = await post('/sign-in/email', null, { email: 'relay@invitation-proof.example', password: PASSWORD })
    assert.equal(otherLogin.status, 200)
    const wrongAccount = otherLogin.token
    assert.ok(wrongAccount && otherLogin.cookie)
    const wrongSession = await auth.handler(new Request(new URL('/api/auth/get-session', BASE), { headers: { authorization: 'Bearer ' + wrongAccount } }))
    assert.equal((await wrongSession.json() as { user?: { id: string } } | null)?.user?.id, 'relay')
    const wrongAnswer = await post('/organization/accept-invitation', wrongAccount, { invitationId })
    assert.deepEqual([wrongAnswer.status, wrongAnswer.body.code], [403, 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION'])
    const wrongRead = await getInvitation(wrongAccount)
    assert.deepEqual([wrongRead.status, wrongRead.body.code], [403, 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION'], JSON.stringify(wrongRead.body))
    const readScreen = async (id: string, credential?: string | { cookie: string }, reference = 'id') => {
      const url = new URL('/api/account/invitation', BASE)
      url.searchParams.set(reference, id)
      const headers = typeof credential === 'string' ? { authorization: `Bearer ${credential}` } : credential
      const response = await app.request(Object.assign(new Request(url, { headers }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200)
      return invitationScreenSchema.parse(await response.json())
    }
    const unsigned = await readScreen(invitationId)
    assert.deepEqual(await readScreen(invitationId, wrongAccount), unsigned)
    assert.equal(unsigned.verification?.lead, 'Continue to send a sign-in code to c•••@•••.')
    assert.equal(unsigned.title, 'owner invited you to join Strut Stays')
    assert.equal(unsigned.organization_name, 'Strut Stays')
    assert.equal(JSON.stringify(unsigned).includes(INVITEE), false)
    assert.equal(unsigned.joined, undefined)
    const expiredScreen = await readScreen(String(original.body.id))
    assert.equal(expiredScreen.verification, undefined)
    assert.equal(expiredScreen.organization_name, undefined)
    const expired = await post('/email-otp/send-verification-otp', null, { invitation_id: original.body.id })
    assert.deepEqual([expired.status, expired.body.code], [404, 'INVITATION_UNAVAILABLE'])
    const spoofed = await post('/email-otp/send-verification-otp', wrongAccount, { invitation_id: invitationId, email: 'other@example.test' })
    assert.deepEqual([spoofed.status, spoofed.body.code], [400, 'INVALID_LINK_VERIFICATION'])
    const cancelled = await post('/organization/cancel-invitation', ownerToken, { invitationId: unsent.body.id })
    assert.equal(cancelled.status, 200)
    assert.equal((await readScreen(String(unsent.body.id))).verification, undefined)

    // Confirm the same code Better Auth sent through the real email adapter.
    async function requestCode(reference: { invitation_id: string } | { delivery_ref: string }) {
      const before = mail.length
      env.EMAIL_DELIVERY_MODE = 'provider'
      try {
        const result = await post('/email-otp/send-verification-otp', wrongAccount, reference)
        assert.deepEqual([result.status, result.body], [200, { success: true }])
      } finally {
        env.EMAIL_DELIVERY_MODE = 'log_only'
      }
      assert.equal(mail.length, before + 1)
      const sent = mail[before]!
      assert.deepEqual(sent.to, [INVITEE])
      const otp = /\b\d{6}\b/.exec(sent.text)?.[0]
      assert.ok(otp)
      return otp
    }
    env.EMAIL_DELIVERY_MODE = 'provider'
    rejectMail = true
    const sendFailure = await post('/email-otp/send-verification-otp', wrongAccount, { invitation_id: invitationId })
    assert.deepEqual([sendFailure.status, sendFailure.body.code], [502, 'CODE_DELIVERY_FAILED'])
    rejectMail = false
    env.EMAIL_DELIVERY_MODE = 'log_only'
    const otp = await requestCode({ invitation_id: invitationId })
    assert.equal(await db.prepare('SELECT count(*) AS count FROM verification WHERE identifier = ?')
      .bind(`sign-in-otp-${INVITEE}`).first('count'), 1, 'a resend replaces the prior sign-in code')
    const invalid = await post('/sign-in/email-otp', wrongAccount, { invitation_id: invitationId, otp: 'wrong-code' })
    assert.deepEqual([invalid.status, invalid.body.code, invalid.token === null], [400, 'INVALID_OTP', true])
    const switched = await post('/sign-in/email-otp', wrongAccount, { invitation_id: invitationId, otp })
    assert.equal(switched.status, 200)
    assert.ok(switched.token)
    const token = switched.token
    const consumed = await post('/sign-in/email-otp', wrongAccount, { invitation_id: invitationId, otp })
    assert.deepEqual([consumed.status, consumed.body.code, consumed.token === null], [400, 'INVALID_OTP', true])
    const invitation = await getInvitation(token)
    assert.equal(invitation.status, 200)
    assert.equal(invitation.body.email, INVITEE)
    assert.equal(invitation.body.organizationName, 'Strut Stays')
    assert.equal(invitation.body.role, 'cleaner')
    const screen = await readScreen(invitationId, token)
    assert.equal(screen.verification, undefined)
    const join = screen.rows.find(row => row.id === 'accept')?.action
    assert.equal(join?.kind === 'request' && join.return_to, '/dashboard/strut?range=upcoming')
    const detailExpiry = formatTimestamp(String(resent.body.expiresAt), 'en', 'America/Denver', { month: 'long', day: 'numeric', year: 'numeric' })
    assert.equal(screen.title, unsigned.title)
    assert.equal(screen.lead, `Your role will be Cleaner. This invitation is for ${INVITEE} and expires on ${detailExpiry}.`)
    // Email-code accounts can send invitations before setting a profile name.
    await db.prepare("UPDATE user SET name = '' WHERE id = 'owner'").run()
    const unnamed = await readScreen(invitationId, wrongAccount)
    assert.equal(unnamed.title, 'o•••@••• invited you to join Strut Stays')
    assert.equal(JSON.stringify(unnamed).includes('owner@invitation-proof.example'), false)
    assert.equal((await readScreen(invitationId, token)).title, 'owner@invitation-proof.example invited you to join Strut Stays')
    await db.prepare("UPDATE user SET name = 'owner' WHERE id = 'owner'").run()
    assert.equal(await db.prepare('SELECT role FROM member WHERE "organizationId" = ? AND "userId" = ?').bind(ORG, 'invitee').first(), null)

    // While the invitation is open, the invitee cannot start a business of their own.
    const refused = await createBusiness(token, 'cleaner-co')
    assert.deepEqual([refused.status, refused.body.code], [403, 'PENDING_INVITATION'])
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM organization WHERE slug = 'cleaner-co'").first('n'), 0)

    // Accepting makes them a member of the inviting business, read back from the member table.
    const accepted = await post('/organization/accept-invitation', token, { invitationId })
    assert.equal(accepted.status, 200)
    assert.deepEqual(await db.prepare('SELECT role FROM member WHERE "organizationId" = ? AND "userId" = ?').bind(ORG, 'invitee').first(), { role: 'cleaner' })
    assert.equal((await getInvitation(token)).status, 400)
    const replay = await post('/organization/accept-invitation', token, { invitationId })
    assert.deepEqual([replay.status, replay.body.code], [400, 'INVITATION_NOT_FOUND'])

    const thread = await createTeamThread(env, db, joinedMemberPrincipal({
      organizationId: ORG, memberId: 'm-owner', userId: 'owner', role: 'owner',
    }, { env }), { member_user_ids: ['invitee'] })
    await setNotificationPreference(db, env, 'invitee', 'messages', { email: true, whatsapp: false, push: false })
    const { conversation, role } = await resolveConversationAccess(db, 'owner', thread.id)
    const send = () => sendConversationMessage(env, {
      conversation, role, userId: 'owner', senderName: 'owner', body: 'Team update', photos: [], idempotencyKey: 'team-notification-fixture',
    })
    const message = await send()
    const delivered = await db.prepare("SELECT id, email_json FROM guest_thread_deliveries WHERE message_id = ? AND channel = 'email' AND status = 'sent'")
      .bind(message.id).first<{ id: string; email_json: string }>()
    assert.ok(delivered)
    const recordedMail = JSON.parse(delivered.email_json) as { message: { to: string; text: string } }
    assert.equal(recordedMail.message.to, INVITEE)
    const link = /https:\/\/[^\s]+\/auth\/team-notification\/([a-f0-9]+)/.exec(recordedMail.message.text)
    assert.ok(link?.[1])
    const reference = link[1]
    assert.equal(link[0].includes(delivered.id), false)
    assert.equal(recordedMail.message.text.includes(`/messages/${thread.id}`), false)
    assert.equal((await send()).id, message.id)
    const replayedMail = await db.prepare("SELECT id, email_json FROM guest_thread_deliveries WHERE message_id = ? AND channel = 'email'")
      .bind(message.id).all<{ id: string; email_json: string }>()
    assert.equal(replayedMail.results.length, 1)
    assert.equal(replayedMail.results[0]?.id, delivered.id)
    assert.equal(replayedMail.results[0]?.email_json === delivered.email_json, true)
    const readRecovery = (id: string, session?: string | { cookie: string }) => readScreen(id, session, 'delivery_ref')
    const absent = await readRecovery('0'.repeat(reference.length))
    assert.deepEqual(await readRecovery(reference), absent)
    assert.deepEqual(await readRecovery(reference, wrongAccount), absent)
    const destination = `/dashboard/strut/messages/${encodeURIComponent(thread.id)}`
    assert.equal((await readRecovery(reference, token)).return_to, destination)

    const recoveryOtp = await requestCode({ delivery_ref: reference })
    const recovered = await post('/sign-in/email-otp', { cookie: otherLogin.cookie }, { delivery_ref: reference, otp: recoveryOtp })
    assert.equal(recovered.status, 200)
    assert.ok(recovered.token)
    assert.equal((await readRecovery(reference, { cookie: recovered.cookie })).return_to, destination)
    const readThread = async (session: string) => app.request(Object.assign(new Request(new URL(`/api/messages/${encodeURIComponent(thread.id)}/screen`, BASE), {
      headers: { authorization: `Bearer ${session}` },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal((await readThread(wrongAccount)).status, 404)
    const recoveredThread = await readThread(recovered.token)
    assert.equal(recoveredThread.status, 200)
    assert.match(JSON.stringify(await recoveredThread.json()), /Team update/)

    const refusedCode = await requestCode({ delivery_ref: reference })
    await db.prepare('UPDATE user SET email = ? WHERE id = ?').bind('updated@fixture.blawby.com', 'invitee').run()
    assert.deepEqual(await readRecovery(reference, recovered.token), absent)
    const stale = await post('/sign-in/email-otp', wrongAccount, { delivery_ref: reference, otp: refusedCode })
    assert.deepEqual([stale.status, stale.body.code, stale.token === null], [400, 'INVALID_OTP', true])
    await db.prepare('UPDATE user SET email = ? WHERE id = ?').bind(INVITEE, 'invitee').run()
    await db.prepare('DELETE FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').bind(thread.id, 'invitee').run()
    assert.deepEqual(await readRecovery(reference, recovered.token), absent)
    assert.equal((await readThread(recovered.token)).status, 404)
    const attempts = mail.length
    const previousDeliveryMode = env.EMAIL_DELIVERY_MODE
    env.EMAIL_DELIVERY_MODE = 'provider'
    try {
      const revoked = await post('/email-otp/send-verification-otp', wrongAccount, { delivery_ref: reference })
      assert.deepEqual([revoked.status, revoked.body, mail.length], [200, { success: true }, attempts])
    } finally {
      env.EMAIL_DELIVERY_MODE = previousDeliveryMode
    }

    // Once answered, a business of their own is theirs to start.
    const created = await createBusiness(token, 'cleaner-co')
    assert.equal(created.status, 200)
    assert.deepEqual(await db.prepare('SELECT m.role FROM member m JOIN organization o ON o.id = m."organizationId" WHERE o.slug = \'cleaner-co\' AND m."userId" = ?').bind('invitee').first(), { role: 'owner' })
  } finally {
    await runtime.dispose()
  }
})
