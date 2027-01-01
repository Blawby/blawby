import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import type { AgreementField } from '../../shared/agreements.ts'
import { agreementScreenSchema } from '../../shared/booking-agreement-screen.ts'
import { anonymousLinkQueries } from '../../server/utils/guest-accounts.ts'
import { acceptConversationGuestInvite, createConversationGuestInvite, removeConversationGuest, setListingAccess } from '../../server/domain/conversation-participants.ts'
import { joinLeaseConversation, readLeaseInvitation } from '../../server/domain/lease-invitations.ts'
import joinLeaseRoute from '../../server/api/messages/invites/lease.post.ts'
import readInboxRoute from '../../server/api/messages/index.get.ts'
import readConversationScreen from '../../server/api/messages/[conversation_id]/screen.get.ts'
import readAccountScreen from '../../server/api/account/screen.get.ts'
import signAgreementRoute from '../../server/api/messages/[conversation_id]/agreement/sign.post.ts'
import readPrivateMedia from '../../server/api/media/[asset_id].get.ts'
import { readFile } from 'node:fs/promises'
import { addLocalDays, formatCalendarRange, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { formatMinorAmount } from '../../shared/prices'
import { createReservationWebhook } from '../../server/domain/reservation-webhooks.ts'
import { createReplayableReservationCancelToken } from '~/server/utils/reservation-cancel-token'
import { formQuestionsRevision } from '../../shared/form-questions.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { paymentDestinationQuery, prepareBookingValueReport, type PaymentDestinationRow } from '../../server/domain/payments/earnings.ts'
import { bookedDays, paidDays } from '../../server/utils/earnings-screen.ts'
import { prepareToday } from '../../server/domain/today.ts'
import { accountTodayPane, listAgenda } from '../../server/utils/dashboard-agenda.ts'
import { prepareDashboardLocations, type AccountSession } from '../../server/utils/dashboard-context.ts'
import type { TodayFeedPayload } from '../../shared/dashboard-today.ts'
import { todayScreenResponseSchema } from '../../shared/today-screen.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { Miniflare } from 'miniflare'
import sharp from 'sharp'
import { saveHomeChecklist, storePrivateHomePhoto } from '../../server/domain/home-checklists.ts'
import { checklistRevision } from '../../shared/turnover-checklist.ts'
import { bindDatabaseEvents, executeBatch, mergeStatements, rowsJson } from '../../server/db/index.ts'
import { createProduct, deleteProduct, getProduct, listOrganizationProducts, removeProductLocation, setProductLocation, setProductPublication, updateProduct } from '../../server/utils/product-management.ts'
import { MAX_AGREEMENT_BYTES, cancelAgreement, readBookingAgreement, resendLeaseNotices, sendAgreement, signAgreement, storeAgreement } from '../../server/domain/agreements.ts'
import { stayItinerary } from '../../server/utils/booking-detail-screen.ts'
import { deleteDepositEntry, readBookingDeposit, recordDepositEntry, setBookingDeposit } from '../../server/domain/deposits.ts'
import { applyChannelBooking, setStayUnit, cancelStay, createStay, deleteStayPayment, getStay, readHomeCalendar, readStayCalendar, prepareStayCalendar, readStayHome, recordStayPayment, importStayNights, moveStay, stayMoveOptionsFrom, stayMoveOptionsQuery, quoteStay, setStayNights, stayCheckoutPolicy, updateStay, updateStayHome, type GuestStay, type StayAccess, type StayQuote, cancelStayAsGuest, createStayRequest, dispatchStayCheckoutDeadlines, readPublicStayHome, type PublicStayCalendar, stayNightsHeldFirst } from '../../server/domain/stays.ts'
import { deleteSeasonalRule, saveSeasonalRule } from '../../server/domain/seasonal-rules.ts'
import { closeTask, createTask, listTasks, parseTaskListQuery, taskViewer } from '../../server/domain/tasks.ts'
import { readUnpaid } from '../../server/domain/unpaid.ts'
import { endOngoingRent, maintainOngoingRent } from '../../server/domain/rent-reminders.ts'
import { rentState } from '../../server/domain/rent-settings.ts'
import { nextRentMonth } from '../../shared/stay-installments.ts'
import { changeBooking } from '../../server/domain/guest-threads/booking-changes.ts'
import { writeMemberScheduling } from '../../server/domain/member-scheduling.ts'
import { getRequestDataMetrics, instrumentD1 } from '../../server/utils/request-metrics.ts'
import { H3Event } from 'h3'
import { H3 } from 'nitro/h3'
import { createAuth } from '../../server/utils/auth.ts'
import guestStayRoute from '../../server/api/public/guest-stays/[activity_id].get.ts'
import accountCancelRoute from '../../server/api/account/bookings/[booking_id]/cancel.post.ts'
import linkCancelRoute from '../../server/api/public/booking-requests/[conversation_id]/cancel.post.ts'
import accountStayRoute from '../../server/api/account/bookings/[booking_id].get.ts'
import accountPayRoute from '../../server/api/account/bookings/[booking_id]/pay.post.ts'
import dashboardBookingDetailsRoute from '../../server/api/dashboard/bookings/[booking_id].get.ts'
import productPatchRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id].patch.ts'
import settingsPatchRoute from '../../server/api/dashboard/settings.patch.ts'
import bookingConfigRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id]/booking.put.ts'
import dashboardBookingCreateRoute from '../../server/api/dashboard/bookings/index.post.ts'
import dashboardBookingPatchRoute from '../../server/api/dashboard/bookings/[booking_id].patch.ts'
import dashboardCalendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import dashboardCatalogRoute from '../../server/api/dashboard/catalog.get.ts'
import stayHomePatchRoute from '../../server/api/dashboard/stay-homes/[product_id].patch.ts'
import stayNightsRoute from '../../server/api/dashboard/stay-homes/nights.get.ts'
import saveStayNightsRoute from '../../server/api/dashboard/stay-homes/nights.post.ts'
import selectStayNightDatesRoute from '../../server/api/dashboard/stay-homes/nights/dates.post.ts'
import { catalogListField, catalogRequestBody } from '../../shared/catalog-form-request.ts'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../shared/catalog-screen.ts'
import { resolveDashboardLevels } from '../../shared/dashboard-route.ts'
import { bookingScreenEndpoint, earningsScreenEndpoint, purchaseScreenEndpoint } from '../../shared/catalog-routes.ts'
import paymentHandoffRoute from '../../server/api/public/payments/[payment_id].get.ts'
import paymentConfirmRoute from '../../server/api/public/payments/[payment_id]/confirm.post.ts'
import paymentReviewRoute from '../../server/api/public/payments/[payment_id]/review.post.ts'
import { createProductBooking, notifyProductBookingCreated } from '../../server/domain/product-bookings.ts'
import publicAvailabilityRoute from '../../server/api/public/products/[slug]/availability.get.ts'
import publicBookingRoute from '../../server/api/public/products/[slug]/book.post.ts'
import publicQuoteRoute from '../../server/api/public/products/[slug]/quote.get.ts'
import { reconcilePaymentIntent } from '../../server/domain/payments/events.ts'
import { requirePayment } from '../../server/domain/payments/index.ts'
import type Stripe from 'stripe'
import { executeGuestThreadOperation } from '../../server/domain/guest-threads/operations.ts'
import { getThreadOperationalRecord, requestActions } from '../../server/domain/requests.ts'
import { projectStripeConnectedAccount, reserveStripeConnectedAccount } from '../../server/utils/stripe-connect.ts'
import paymentReturnRoute from '../../server/api/public/payments/[payment_id]/return.post.ts'
import { updateLocation } from '../../server/utils/location-management.ts'
import { prepareHomesQuote } from '../../server/utils/billing.ts'
import { listOrganizationNotificationMembers, memberAccessPrincipal, membershipByIdQuery, resolveMembership, resolveOrganizationMembership, withViewer } from '../../server/utils/member-access.ts'
import { assertConversationAccess } from '../../server/domain/conversations.ts'
import { listScheduledGuestMessages, saveMessageTemplate } from '../../server/domain/guest-messaging.ts'
import { handleStaysTools, STAYS_TOOLS } from '../../server/utils/mcp-tools/stays.ts'
import { BOOKINGS_TOOLS, handleBookingsTools } from '../../server/utils/mcp-tools/bookings.ts'
import { handleProductsTools, PRODUCTS_TOOLS } from '../../server/utils/mcp-tools/products.ts'
import type { McpOrganizationContext } from '../../server/utils/mcp-auth.ts'
import Ajv from 'ajv'
import { stayHomeAccessibilityDefinitions } from '../../shared/stay-accessibility.ts'
import { hashPassword } from 'better-auth/crypto'
import { loadSettingsPayload, updateOrganizationSettingsFields } from '../../server/utils/organization-settings.ts'
import { buyStay } from './support/stay-checkout.ts'
import { stayPaymentWords } from '../../shared/all-homes-layout.ts'
import { captureEvents } from './support/events.ts'
import { addHomePhotos } from './support/home-photos.ts'
import { applySchema } from './support/schema.ts'

/** The reader's Today or Upcoming feed, as the account's Today pane reads it. */
async function accountToday(db: Parameters<typeof executeBatch>[0], user: string, range: 'today' | 'upcoming', now: Date) {
  const plan = accountTodayPane('en', range, false, now).prepare(user)
  // The feed (not the document) reads no session field.
  return await plan.read({} as AccountSession, await executeBatch(db, plan.queries)) as TodayFeedPayload
}

// A stay write posts its cleaning job and alerts the person doing it, so every environment here can send: logged, never delivered.
const JOB_ALERT_ENV = { MEDIA_BASE_URL: 'https://media.example.test', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-stay-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' }



const ORG = 'org'
const OWNER = 'owner-user'
const CLEANER = 'cleaner-user'
const OUTSIDER = 'outsider-user'
type GuestStayAccount = Omit<GuestStay, 'stay'> & { booking: Omit<GuestStay['stay'], 'id'> & { booking_id: string; unit: 'nights' } }
const NOW = '2026-10-14T00:00:00.000Z'
const manager: StayAccess = { organizationId: ORG, actorId: OWNER, manage: true }
const cleaner: StayAccess = { organizationId: ORG, actorId: CLEANER, manage: false, userId: CLEANER }
const outsider: StayAccess = { organizationId: ORG, actorId: OUTSIDER, manage: false, userId: OUTSIDER }

async function boot() {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'stays-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `
      export class Hub {
        constructor(ctx) { this.ctx = ctx }
        async fetch(request) {
          const url = new URL(request.url)
          const storage = this.ctx.storage
          if (url.pathname === '/observed') return Response.json(await storage.get('events') ?? [])
          if (url.pathname === '/deadlines') return Response.json(await storage.get('deadlines') ?? [])
          if (url.pathname === '/wake') {
            await storage.put('deadlines', [...await storage.get('deadlines') ?? [], await request.json()])
            return new Response(null, { status: 204 })
          }
          if (url.pathname === '/failure') {
            await storage.put('failure', request.method === 'PUT' ? url.searchParams.get('type') ?? '*' : '')
            return new Response(null, { status: 204 })
          }
          const event = await request.json()
          await storage.put('events', [...await storage.get('events') ?? [], event])
          const failure = await storage.get('failure')
          if (failure === '*' || failure === event.type) return new Response('Publication refused', { status: 503 })
          return new Response(null, { status: 204 })
        }
      }
      export default { fetch() { return new Response('ok') } }
    ` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'stays-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), ...JOB_ALERT_ENV, DB: db, EVENTS: queue.binding, BETTER_AUTH_SECRET: 'stay-billing-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', ?, 'America/Denver')`).bind(ORG, NOW).run()
    for (const [id, role] of [[OWNER, 'owner'], [CLEANER, 'member'], [OUTSIDER, 'member']] as const) {
      await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)").bind(id, id, `${id}@example.test`).run()
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(`m-${id}`, ORG, id, role).run()
    }
    for (const loc of ['cabin-site', 'lake-site']) {
      await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'active', 'America/Denver', ?, ?)`).bind(loc, ORG, loc, loc, NOW, NOW).run()
    }
    return { runtime, db, env, queue }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

async function home(db: D1Database, env: CloudflareEnv, input: { name: string; location: string; member?: string; sleeps?: number }) {
  return createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
    kind: 'stay', name: input.name,
    variants: [{ name: input.name, prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
    stay: { location_id: input.location, check_in_time: '16:00', check_out_time: '10:00', max_guests: input.sleeps ?? 4, min_nights: 2, assigned_member_id: input.member ?? `m-${OWNER}` },
  } })
}

function code(expected: string) {
  return (error: unknown) => (error as { data?: { code?: string } }).data?.code === expected
}

const guest = { adults: 2, guest_name: 'Ana', guest_email: 'ana@example.test', total_minor: 45_000 }

const stayWindow = { from: '2026-11-10', to: '2026-11-12' }

async function calendarPage(db: D1Database, input: Parameters<typeof prepareStayCalendar>[0], reader = OWNER) {
  const plan = prepareStayCalendar({ ...input, coverPhotoOnly: true, explainMinimumGaps: true })
  const viewer = membershipByIdQuery(ORG, reader)
  return plan.read(await executeBatch(db, plan.queries.map(query => withViewer(viewer, query))), reader === OWNER)
}


test('Lease invitations seat only their recipient session and the signed packet preserves each field and signer order', async context => {
  const { db, env, runtime } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Lease cabin', location: 'cabin-site' })
    const checkIn = addLocalDays(localDateAt(new Date(), 'America/Denver'), 35)
    const stay = await createStay(db, env, manager, {
      ...guest, guest_name: 'Tenant One', guest_email: 'tenant-one@lease.fixture', product_id: cabin.id,
      idempotency_key: 'lease-proof', check_in_date: checkIn, check_out_date: addLocalDays(checkIn, 120),
    })
    const conversation = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(stay.conversation_id).first<Parameters<typeof sendAgreement>[1]>()
    assert(conversation)
    const pdf = await PDFDocument.create()
    pdf.addPage([612, 792]).setCropBox(25, 40, 700, 900)
    const file = new File([new Uint8Array(await pdf.save())], 'lease.pdf', { type: 'application/pdf' })
    const actor = { userId: OWNER, name: 'Lease Host', email: 'owner@lease.fixture' }
    const owner = { userId: OWNER, verifiedEmail: actor.email, canManage: true, guest: false }
    const signers = [
      { key: `user:${OWNER}`, name: 'Lease Host', role: 'host' },
      { key: 'email:co-owner@lease.fixture', name: 'Co Owner', role: 'host' },
      { key: 'email:tenant-one@lease.fixture', name: 'Tenant One', role: 'guest' },
      { key: 'email:tenant-two@lease.fixture', name: 'Tenant Two', role: 'guest' },
    ] as const
    const fields: AgreementField[] = signers.map((signer, index) => ({ signer_key: signer.key, kind: 'signature', page: 1, x: 0.1, y: 0.1 + index * 0.1, width: 0.4, height: 0.05 }))
    for (const [index, kind] of (['name', 'email', 'initial'] as const).entries()) {
      fields.push({ signer_key: signers[2].key, kind, page: 1, x: 0.5, y: 0.1 + index * 0.1, width: 0.35, height: 0.05 })
    }
    fields.push({ signer_key: signers[1].key, kind: 'initial', page: 1, x: 0.5, y: 0.5, width: 0.15, height: 0.05 })
    const options = { file, fields, signers: [...signers], lease_request: { personal_note: 'Please read the full packet.', email_signed_copy: false, accepted_terms: true } }
    const app = new H3()
    app.post('/api/messages/invites/lease', joinLeaseRoute)
    app.post('/api/messages/:conversation_id/agreement/sign', signAgreementRoute)
    app.get('/api/account/screen', readAccountScreen)
    app.get('/api/messages', readInboxRoute)
    app.get('/api/messages/:conversation_id/screen', readConversationScreen)
    app.get('/api/media/:asset_id', readPrivateMedia)
    const origin = 'https://proof.example'
    const request = (path: string, body?: object, cookie?: string, client?: Record<string, string>) => app.request(Object.assign(new Request(new URL(path, origin), {
      method: body ? 'POST' : 'GET', headers: { origin, ...client, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const mail = async (id: string) => (await db.prepare('SELECT id, email_json FROM guest_thread_deliveries WHERE message_id = ? ORDER BY rowid DESC').bind(id).all<{ id: string; email_json: string }>()).results
      .filter((row, index, rows) => rows.findIndex(other => other.id.split(':again:')[0] === row.id.split(':again:')[0]) === index)
      .map(row => (JSON.parse(row.email_json) as { message: { to: string; text: string; subject: string; attachments?: { filename: string; path: string }[] } }).message)
    const invitation = async (requestId: string, email: string) => {
      const sent = (await mail(requestId)).find(entry => entry.to === email)
      assert(sent?.text.includes('Please read the full packet.'))
      const url = sent.text.match(/https:\/\/proof\.example\/messages\/invite\?lease=1[^#\s]*#[0-9a-f-]+/)?.[0]
      assert(url)
      return { token: new URL(url).hash.slice(1) }
    }
    const read = async () => (await readBookingAgreement(env, conversation, owner, actor)).agreement
    const signAsHost = (id: string) => signAgreement(env, conversation, owner, { documentId: id, typedName: actor.name, consent: true, userAgent: null, ip: null })

    await assert.rejects(sendAgreement(env, conversation, actor, { ...options, lease_request: undefined }), code('LEASE_REQUEST_REQUIRED'))
    await assert.rejects(sendAgreement(env, conversation, actor, { ...options, lease_request: { ...options.lease_request, accepted_terms: false } }), code('LEASE_REQUEST_REQUIRED'))
    assert.equal(await read(), null)
    const emptyPdf = await PDFDocument.create()
    const malformed = new File([new Uint8Array(await emptyPdf.save({ addDefaultPage: false }))], 'empty.pdf', { type: 'application/pdf' })
    await assert.rejects(sendAgreement(env, conversation, actor, { ...options, file: malformed }), code('INVALID_PDF'))
    const missingTrailer = new File([(await file.arrayBuffer()).slice(0, -5)], 'incomplete.pdf', { type: 'application/pdf' })
    await assert.rejects(sendAgreement(env, conversation, actor, { ...options, file: missingTrailer }), code('INVALID_PDF'))
    const locked = await PDFDocument.load(await file.arrayBuffer())
    locked.context.trailerInfo.Encrypt = locked.context.register(locked.context.obj({ Filter: 'Standard' }))
    const protectedPdf = new File([new Uint8Array(await locked.save())], 'protected.pdf', { type: 'application/pdf' })
    await assert.rejects(sendAgreement(env, conversation, actor, { ...options, file: protectedPdf }), code('PROTECTED_PDF'))
    await assert.rejects(storeAgreement(env, conversation, actor, protectedPdf), code('PROTECTED_PDF'))
    assert.equal(await read(), null)
    const cancelled = (await sendAgreement(env, conversation, actor, options)).messageId
    const staleInvite = await invitation(cancelled, 'co-owner@lease.fixture')
    await assert.rejects(sendAgreement(env, conversation, actor, options), code('LEASE_REQUEST_ACTIVE'))
    assert.equal((await read())?.document_id, cancelled)
    const accepted = await request('/api/messages/invites/lease', await invitation(cancelled, 'tenant-two@lease.fixture'))
    assert.equal(accepted.status, 200)
    const cancelledCookie = accepted.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const removedLink = await invitation(cancelled, 'tenant-one@lease.fixture')
    assert.equal((await request('/api/messages/invites/lease', removedLink)).status, 200)
    const removed = await db.prepare('SELECT accepted_user_id FROM conversation_guest_invites WHERE conversation_id = ? AND email = ?').bind(conversation.id, 'tenant-one@lease.fixture').first<string>('accepted_user_id')
    assert(removed)
    await removeConversationGuest(db, env, { conversationId: conversation.id, organizationId: ORG, userId: OWNER, travelerUserId: removed })
    await assert.rejects(signAgreement(env, conversation, { userId: removed, verifiedEmail: 'tenant-one@lease.fixture', guest: true, canManage: false }, {
      documentId: cancelled, consent: true, typedName: 'Tenant One', initials: 'TO', ip: null, userAgent: null,
    }), code('AGREEMENT_CHANGED'))
    const outstanding = await read()
    assert(outstanding?.signers.every(signer => signer.signed_at === null))
    await assert.rejects(storeAgreement(env, conversation, actor, file), code('LEASE_REQUEST_ACTIVE'))
    assert.equal((await read())?.document_id, cancelled)
    // The packet's links open for the people who may read the agreement, and stop opening for all of them when it is canceled.
    const conversationScreen = `/api/messages/${encodeURIComponent(conversation.id)}/screen?scope=account`
    const signScreen = resolveDashboardLevels(`/dashboard/account/messages/${encodeURIComponent(conversation.id)}/agreement`).at(-1)!.documentPath
    const invited = agreementScreenSchema.parse(await (await request(signScreen, undefined, cancelledCookie)).json())
    const held = [invited.sign!.agreement.url, `${invited.sign!.agreement.url}&download=1`, outstanding.url]
    for (const url of held) assert.equal((await request(url)).status, 200)
    const unnamed = new URL(held[0]!)
    unnamed.searchParams.set('reader', OWNER)
    assert.equal((await request(unnamed.href)).status, 404)
    await cancelAgreement(env, conversation, actor, cancelled)
    assert.equal(await read(), null)
    for (const url of held) assert.equal((await request(url)).status, 404)
    const withdrawn = await request('/api/messages/invites/lease', staleInvite)
    assert.equal(withdrawn.status, 404)
    assert.match(await withdrawn.text(), /LEASE_INVITATION_UNAVAILABLE/)
    assert.deepEqual(withdrawn.headers.getSetCookie(), [])
    const ended = catalogScreenDocumentSchema.parse(await (await request(conversationScreen, undefined, cancelledCookie)).json())
    assert.deepEqual([ended.thread, ended.rows, ended.empty_title, ended.empty_detail], [undefined, [], 'This signature request was canceled', 'Your host can send you a new one.'])
    const endedSign = agreementScreenSchema.parse(await (await request(signScreen, undefined, cancelledCookie)).json())
    assert.deepEqual([endedSign.sign, endedSign.labels.agreement_nothing_to_sign], [undefined, ended.empty_title])

    const provider = { ...env, EMAIL_DELIVERY_MODE: 'provider', RESEND_API_KEY: 'controlled-lease-fixture', EMAIL_FROM: 'Blawby <leases@proof.example>' } as CloudflareEnv
    const fetchOther = globalThis.fetch
    const deliveries = new Map<string, string>()
    let failing = 'tenant-one@lease.fixture'
    context.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== 'api.resend.com') return fetchOther(input, init)
      const key = new Headers(init?.headers).get('idempotency-key')
      assert(key)
      const request = String(init?.body)
      const prior = deliveries.get(key)
      if (prior) assert.equal(request, prior)
      deliveries.set(key, request)
      if ((JSON.parse(request).to as string[]).includes(failing)) return Response.json({ message: 'Controlled delivery failure' }, { status: 400 })
      return Response.json({ id: key })
    })
    await assert.rejects(sendAgreement(provider, conversation, actor, options), code('DELIVERY_INCOMPLETE'))
    const undelivered = await read()
    assert.equal(undelivered?.unsent_email, true)
    const sent = undelivered.document_id
    await db.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('verified-lease-fixture','Verified tenant','co-owner@lease.fixture',1,0,0)").run()
    await assert.rejects(acceptConversationGuestInvite(db, env, { ...staleInvite, user: { id: 'verified-lease-fixture', email: 'co-owner@lease.fixture', emailVerified: true } }),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404)
    assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM conversation_participants WHERE conversation_id = ? AND user_id = 'verified-lease-fixture'").bind(conversation.id).first('count'), 0)
    const failedMailCount = deliveries.size
    const failedLink = await invitation(sent, 'tenant-one@lease.fixture')
    failing = ''
    await resendLeaseNotices(provider, conversation, OWNER, sent)
    // The email sent again carries a new link for the same invitation; the one in the refused email no longer opens anything.
    assert.equal(deliveries.size, failedMailCount + 1)
    assert.notEqual((await invitation(sent, 'tenant-one@lease.fixture')).token, failedLink.token)
    assert.equal((await request('/api/messages/invites/lease', failedLink)).status, 404)
    const sentReceipts = await db.prepare("SELECT count(*) AS sent FROM guest_thread_deliveries WHERE message_id = ? AND status IN ('sent', 'accepted')").bind(sent).first('sent')
    assert.equal(sentReceipts, 3)
    assert.equal((await read())?.unsent_email, false)
    Object.assign(env, provider)
    const draft = await read()
    assert(draft)
    assert.deepEqual([draft.label, draft.status, draft.can_sign], ['Lease', 'signing', false])
    assert.deepEqual(draft.signers.map(entry => entry.name), ['Tenant One', 'Tenant Two', 'Co Owner', 'Lease Host'])
    assert.deepEqual(draft.fields, fields)
    await assert.rejects(signAsHost(sent), code('NOTHING_TO_SIGN'))
    await assert.rejects(cancelAgreement(env, conversation, actor, cancelled), code('AGREEMENT_CHANGED'))
    assert.equal((await read())?.document_id, sent)
    const path = `/dashboard/account/messages/${encodeURIComponent(conversation.id)}/agreement`
    assert.equal((await request(resolveDashboardLevels(path).at(-1)!.documentPath)).status, 401)

    const claim = async (email: string) => {
      const invite = await invitation(sent, email)
      const response = await request('/api/messages/invites/lease', invite)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { to: `/dashboard/account/messages/${encodeURIComponent(conversation.id)}` })
      const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      assert(cookie)
      const replay = await request('/api/messages/invites/lease', invite)
      assert.equal(replay.status, 404)
      assert.match(await replay.text(), /LEASE_INVITATION_UNAVAILABLE/)
      assert.deepEqual(replay.headers.getSetCookie(), [])
      const thread = await request(`/api/messages/${encodeURIComponent(conversation.id)}/screen?scope=account`, undefined, cookie)
      assert.equal(thread.status, 200)
      const { thread: document } = catalogScreenDocumentSchema.parse(await thread.json())
      assert(document?.agreement_to)
      assert.equal(document.reservation_to, undefined)
      const sign = resolveDashboardLevels(document.agreement_to).at(-1)
      assert.equal(sign?.screen, 'agreement_sign')
      const screen = await request(sign!.documentPath, undefined, cookie)
      assert.equal(screen.status, 200)
      return { cookie, document: agreementScreenSchema.parse(await screen.json()) }
    }

    const first = await claim('tenant-one@lease.fixture')
    const inboxPath = '/api/messages?view=screen&path=%2Fdashboard%2Faccount%2Fmessages'
    assert.equal((await request(inboxPath)).status, 401)
    const inbox = await request(inboxPath, undefined, first.cookie)
    assert.equal(inbox.status, 200)
    assert((await inbox.text()).includes(path.replace(/\/agreement$/, '')))
    const second = await claim('tenant-two@lease.fixture')
    const coOwner = await claim('co-owner@lease.fixture')
    assert.equal(first.document.sign?.agreement.viewer_signer_key, first.document.sign?.agreement.signers[0]?.key)
    assert.equal(first.document.sign?.agreement.signers[0]?.email, 'tenant-one@lease.fixture')
    assert(!JSON.stringify(first.document).includes('tenant-two@lease.fixture'))
    assert.equal(first.document.sign?.agreement.can_sign, true)
    assert.equal(coOwner.document.sign?.agreement.can_sign, false)
    assert.equal(coOwner.document.sign?.status_line, 'No one has signed yet\nNext to sign: Tenant One and Tenant Two\nWe’ll email you when it’s your turn.')
    const signedBy = (entry: { cookie: string }, typed_name: string, initials?: string) =>
      request(`/api/messages/${encodeURIComponent(conversation.id)}/agreement/sign`, { typed_name, initials, consent: true, document_id: sent }, entry.cookie)
    const missingInitials = await signedBy(first, 'Tenant One')
    assert.equal(missingInitials.status, 422)
    assert.match(await missingInitials.text(), /INITIALS_REQUIRED/)
    assert.deepEqual((await read())?.signers.map(entry => entry.signed_at), [null, null, null, null])
    failing = 'owner@lease.fixture'
    const failedNotice = await signedBy(first, 'Tenant One', 'TO')
    assert.equal(failedNotice.status, 502)
    assert.match(await failedNotice.text(), /DELIVERY_INCOMPLETE/)
    assert.deepEqual((await read())?.signers.map(entry => Boolean(entry.signed_at)), [true, false, false, false])
    failing = ''
    assert.equal((await signedBy(first, 'Tenant One', 'TO')).status, 201)
    assert.deepEqual((await db.prepare("SELECT status FROM guest_thread_deliveries WHERE id LIKE 'lease-tenant-signed:%' ORDER BY rowid").all()).results, [{ status: 'failed' }, { status: 'sent' }])
    await assert.rejects(storeAgreement(env, conversation, actor, file), code('LEASE_REQUEST_ACTIVE'))
    assert.equal((await read())?.document_id, sent)
    assert.equal((await signedBy(second, 'Tenant Two')).status, 201)
    assert.deepEqual((await read())?.signers.map(entry => Boolean(entry.signed_at)), [true, true, false, false])
    await assert.rejects(signAsHost(sent), code('NOTHING_TO_SIGN'))
    const turn = (await db.prepare("SELECT email_json FROM guest_thread_deliveries WHERE id LIKE 'lease-your-turn:%'").all<{ email_json: string }>()).results
      .map(row => (JSON.parse(row.email_json) as { message: { to: string; text: string } }).message)
    assert.deepEqual(turn.map(entry => entry.to), ['co-owner@lease.fixture'])
    const turnLink = turn[0]!.text.match(/https:\/\/proof\.example\/messages\/invite\?lease=1[^#\s]*#([0-9a-f-]+)/)?.[1]
    assert.equal((await request('/api/messages/invites/lease', { token: turnLink }, coOwner.cookie)).status, 200)
    // The App Store build draws signature and date places and has no initials control: its name control, labelled by the server, collects both.
    const released = { 'x-blawby-app-platform': 'ios', 'x-blawby-app-version': '2.0.1 (84)' }
    const releasedScreen = agreementScreenSchema.parse(await (await request(signScreen, undefined, coOwner.cookie, released)).json())
    assert.deepEqual([...new Set(releasedScreen.sign?.agreement.fields.map(field => field.kind))], ['signature'])
    assert.match(releasedScreen.labels.full_legal_name!, /Alex Lee \/ AL/)
    const fromReleased = (typed_name: string) =>
      request(`/api/messages/${encodeURIComponent(conversation.id)}/agreement/sign`, { typed_name, consent: true, document_id: sent }, coOwner.cookie, released)
    const nameOnly = await fromReleased('Co Owner')
    assert.equal(nameOnly.status, 422)
    assert.match(await nameOnly.text(), /Alex Lee \/ AL/)
    assert.equal((await fromReleased('Co Owner / CO')).status, 201)
    assert.equal((await read())?.signers.find(signer => signer.name === 'Co Owner')?.initials, 'CO')
    failing = 'tenant-two@lease.fixture'
    await assert.rejects(signAsHost(sent), code('DELIVERY_INCOMPLETE'))
    failing = ''
    const copy = "SELECT json_extract(email_json, '$.message.attachments[0].path') AS path FROM guest_thread_deliveries WHERE id LIKE 'lease-finalized:%' AND json_extract(email_json, '$.message.to') = 'tenant-two@lease.fixture' ORDER BY rowid DESC LIMIT 1"
    await db.prepare("UPDATE guest_thread_deliveries SET email_json = json_set(email_json, '$.message.attachments[0].path', 'https://proof.example/expired') WHERE id LIKE 'lease-finalized:%' AND status = 'failed'").run()
    await resendLeaseNotices(env, conversation, OWNER, sent)
    const freshCopy = await db.prepare(copy).first<string>('path')
    assert(freshCopy)
    assert.equal((await request(freshCopy)).status, 200)
    const complete = await read()
    assert(complete?.signed_url)
    assert.deepEqual([complete.status, complete.signers[0]?.initials, complete.signers[0]?.email], ['signed', 'TO', 'tenant-one@lease.fixture'])

    const tenantCopy = agreementScreenSchema.parse(await (await request(signScreen, undefined, first.cookie)).json()).sign?.download
    assert.equal(tenantCopy?.label, 'Download signed PDF')
    assert.match((await request(tenantCopy.url)).headers.get('content-disposition')!, /^attachment; filename="lease-signed\.pdf"$/)
    const downloaded = await request(complete.signed_url)
    assert.equal(downloaded.status, 200)
    const signedPdf = await PDFDocument.load(await downloaded.arrayBuffer())
    assert.equal(signedPdf.getPageCount(), 2)
    const contents = signedPdf.getPage(0).node.Contents()
    assert(contents instanceof PDFArray)
    const text = contents.asArray().map(ref => {
      const stream = signedPdf.context.lookup(ref, PDFRawStream)
      return Buffer.from(decodePDFRawStream(stream).decode()).toString().toLowerCase()
    }).join(' ')
    assert.match(text, /1 0 0 1 320\.5 [\d.]+ tm/)
    for (const value of ['Tenant One', 'tenant-one@lease.fixture', 'TO']) assert(text.includes(`<${Buffer.from(value).toString('hex')}>`))

    const signatureEvents = (await db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND event_name = 'agreement.signed' ORDER BY sequence")
      .bind(conversation.id).all<{ id: string }>()).results
    assert.equal(signatureEvents.length, 4)
    assert.deepEqual((await mail(signatureEvents[1]!.id)).map(entry => entry.subject).sort(),
      ['All tenants have signed the lease', 'All tenants have signed the lease', 'Tenant Two has signed the lease'])
    assert.deepEqual((await mail(signatureEvents[2]!.id)).map(entry => [entry.to, entry.subject]), [['owner@lease.fixture', 'Co Owner has signed the lease']])
    const finalized = await mail(signatureEvents[3]!.id)
    assert.deepEqual(finalized.map(entry => entry.to).sort(), ['co-owner@lease.fixture', 'tenant-one@lease.fixture', 'tenant-two@lease.fixture'])
    assert(finalized.every(entry => entry.subject === 'Your lease has been finalized' && entry.attachments?.[0]?.filename === 'lease-signed.pdf'))
    await assert.rejects(cancelAgreement(env, conversation, actor, sent), code('AGREEMENT_SIGNED'))
    await assert.rejects(sendAgreement(env, conversation, actor, options), code('LEASE_HAS_SIGNATURE'))
    assert.equal((await read())?.document_id, sent)

    const largeStay = await createStay(db, env, manager, {
      ...guest, guest_name: 'Tenant One', guest_email: 'tenant-one@lease.fixture', product_id: cabin.id,
      idempotency_key: 'lease-large-proof', check_in_date: addLocalDays(checkIn, 122), check_out_date: addLocalDays(checkIn, 240),
    })
    const largeConversation = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(largeStay.conversation_id).first<Parameters<typeof sendAgreement>[1]>()
    assert(largeConversation)
    const paddedPdf = await PDFDocument.create()
    const paddedPage = paddedPdf.addPage()
    paddedPage.node.addContentStream(paddedPdf.context.register(paddedPdf.context.stream(new Uint8Array(MAX_AGREEMENT_BYTES - 850).fill(32))))
    const paddedFile = new File([new Uint8Array(await paddedPdf.save())], 'large-lease.pdf', { type: 'application/pdf' })
    assert(paddedFile.size < MAX_AGREEMENT_BYTES)
    const packet = { signers: [signers[0], signers[2]], fields: [fields[0]!, fields[2]!], lease_request: options.lease_request }
    const readLarge = async () => (await readBookingAgreement(env, largeConversation, owner, actor)).agreement
    await assert.rejects(sendAgreement(env, largeConversation, actor, { ...packet, file: paddedFile }), code('SIGNED_PDF_TOO_LARGE'))
    assert.equal(await readLarge(), null)

    // A tenant who signs in to their own account keeps their place on the lease, and canceling it still ends their access.
    const partial = (await sendAgreement(env, largeConversation, actor, { ...packet, file })).messageId
    const link = await invitation(partial, 'tenant-one@lease.fixture')
    assert.equal((await request('/api/messages/invites/lease', link)).status, 200)
    const visitor = await db.prepare('SELECT accepted_user_id FROM conversation_guest_invites WHERE conversation_id = ?').bind(largeConversation.id).first<string>('accepted_user_id')
    assert(visitor)
    const account = { userId: 'linked-lease-fixture', verifiedEmail: 'personal@lease.fixture', guest: true, canManage: false }
    await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)').bind(account.userId, 'Linked tenant', account.verifiedEmail).run()
    await executeBatch(db, anonymousLinkQueries(visitor, account.userId, new Date().toISOString()))
    await signAgreement(env, largeConversation, account, { documentId: partial, typedName: 'Tenant One', consent: true, ip: null, userAgent: null })
    assert.deepEqual((await readLarge())?.signers.map(entry => Boolean(entry.signed_at)), [true, false])
    await assert.rejects(storeAgreement(env, largeConversation, actor, file), code('LEASE_REQUEST_ACTIVE'))
    // Dates shortened below a month leave the document what it was sent as.
    const full = await getStay(db, manager, largeStay.id)
    const shortened = await updateStay(db, env, manager, largeStay.id, { version: full.version, check_out_date: addLocalDays(checkIn, 140) }, 'en')
    await assert.rejects(storeAgreement(env, largeConversation, actor, file), code('LEASE_REQUEST_ACTIVE'))
    await cancelAgreement(env, largeConversation, actor, partial)
    await updateStay(db, env, manager, largeStay.id, { version: shortened.version, check_out_date: addLocalDays(checkIn, 240) }, 'en')
    assert.equal(await readLarge(), null)
    assert.equal(await db.prepare("SELECT COUNT(*) AS seats FROM conversation_participants WHERE conversation_id = ? AND role = 'guest'").bind(largeConversation.id).first('seats'), 0)

    // Two tenants open their own links in one signed-out browser: each signs as themself, whichever link was opened last.
    const sharedPacket = { signers: [signers[0], signers[2], signers[3]], fields: [fields[0]!, fields[2]!, fields[3]!], lease_request: options.lease_request }
    const shared = (await sendAgreement(env, largeConversation, actor, { ...sharedPacket, file })).messageId
    const signPathOf = resolveDashboardLevels(`/dashboard/account/messages/${encodeURIComponent(largeConversation.id)}/agreement`).at(-1)!.documentPath
    let jar = ''
    const open = async (email: string) => {
      const response = await request('/api/messages/invites/lease', await invitation(shared, email), jar || undefined)
      assert.equal(response.status, 200)
      const set = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      if (set) jar = set
      const screen = agreementScreenSchema.parse(await (await request(signPathOf, undefined, jar)).json())
      const agreement = screen.sign!.agreement
      return { name: agreement.signers.find(entry => entry.key === agreement.viewer_signer_key)?.name, can_sign: agreement.can_sign, sign: screen.endpoints.sign }
    }
    const tenantOne = await open('tenant-one@lease.fixture')
    const tenantTwo = await open('tenant-two@lease.fixture')
    assert.deepEqual([tenantOne.name, tenantTwo.name], ['Tenant One', 'Tenant Two'])
    const signShared = (path: string, typed_name: string) => request(path, { typed_name, consent: true, document_id: shared }, jar)
    // The first tenant's page is still open and still signs as the first tenant.
    assert.equal((await signShared(tenantOne.sign, 'Tenant One')).status, 201)
    assert.deepEqual(await open('tenant-one@lease.fixture'), { ...tenantOne, can_sign: false })
    assert.equal((await open('tenant-two@lease.fixture')).can_sign, true)
    assert.equal((await signShared(`/api/messages/${encodeURIComponent(largeConversation.id)}/agreement/sign`, 'Tenant Two')).status, 201)
    const signatures = (await db.prepare(`SELECT json_extract(payload_json, '$.signer_key') AS signer, json_extract(payload_json, '$.typed_name') AS name FROM messages
      WHERE conversation_id = ? AND event_name = 'agreement.signed' AND json_extract(payload_json, '$.request_id') = ? ORDER BY sequence`).bind(largeConversation.id, shared).all()).results
    assert.deepEqual(signatures, [{ signer: 'email:tenant-one@lease.fixture', name: 'Tenant One' }, { signer: 'email:tenant-two@lease.fixture', name: 'Tenant Two' }])
    // Signing in to an account takes one signer with it, and the other tenant's link opens again.
    const browser = await db.prepare("SELECT accepted_user_id FROM conversation_guest_invites WHERE conversation_id = ? AND email = 'tenant-two@lease.fixture' AND accepted_at IS NOT NULL").bind(largeConversation.id).first<string>('accepted_user_id')
    assert(browser)
    await executeBatch(db, anonymousLinkQueries(browser, account.userId, new Date().toISOString()))
    const linked = (await readBookingAgreement(env, largeConversation, account, actor)).agreement
    assert.equal(linked?.signers.find(entry => entry.key === linked.viewer_signer_key)?.name, 'Tenant Two')
    jar = ''
    assert.equal((await open('tenant-one@lease.fixture')).name, 'Tenant One')
    await cancelAgreement(env, largeConversation, actor, shared)

    // Canceling ends the seat of a companion the host removed before the lease, and leaves one the host invited and kept.
    const traveler = { id: 'lease-traveler-fixture', email: 'tenant-one@lease.fixture', emailVerified: true }
    await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)').bind(traveler.id, 'Traveler', traveler.email).run()
    const principal = { organizationId: ORG, userId: OWNER }
    const travel = async () => acceptConversationGuestInvite(db, env, { ...await createConversationGuestInvite(db, principal, { conversationId: largeConversation.id, email: traveler.email }), user: traveler })
    const seated = { ...packet, signers: [signers[0], { ...signers[2], key: `user:${traveler.id}` }], fields: [fields[0]!, { ...fields[2]!, signer_key: `user:${traveler.id}` }] }
    const seatAfterCancel = async (asked: typeof seated | typeof packet) => {
      const lease = (await sendAgreement(env, largeConversation, actor, { ...asked, file })).messageId
      await joinLeaseConversation(db, (await readLeaseInvitation(db, (await invitation(lease, traveler.email)).token, 'en')).hash, traveler.id, 'en')
      await cancelAgreement(env, largeConversation, actor, lease)
      return db.prepare("SELECT COUNT(*) AS seats FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND role = 'guest'").bind(largeConversation.id, traveler.id).first('seats')
    }
    await travel()
    await removeConversationGuest(db, env, { conversationId: largeConversation.id, organizationId: ORG, userId: OWNER, travelerUserId: traveler.id })
    assert.equal(await seatAfterCancel(packet), 0)
    await travel()
    assert.equal(await seatAfterCancel(seated), 1)

    Object.assign(env, { ASSETS: { fetch: async (asked: Request) => new Response(new Uint8Array(await readFile(new URL(`../../public${new URL(asked.url).pathname}`, import.meta.url)))) } })
    // A lease close to the limit that was accepted is signed to the end, whatever script the tenant types.
    const nearLimit = await PDFDocument.create()
    const nearPage = nearLimit.addPage()
    nearPage.node.addContentStream(nearLimit.context.register(nearLimit.context.stream(new Uint8Array(MAX_AGREEMENT_BYTES - 700 * 1024).fill(32))))
    const near = (await sendAgreement(env, largeConversation, actor, { ...seated, file: new File([new Uint8Array(await nearLimit.save())], 'near-limit.pdf', { type: 'application/pdf' }) })).messageId
    await joinLeaseConversation(db, (await readLeaseInvitation(db, (await invitation(near, traveler.email)).token, 'en')).hash, traveler.id, 'en')
    const signNear = (typedName: string) => signAgreement(env, largeConversation, { userId: traveler.id, verifiedEmail: traveler.email, guest: true, canManage: false }, { documentId: near, typedName, consent: true, ip: null, userAgent: null })
    // A name the signed copy's fonts cannot draw is refused before it is saved.
    await assert.rejects(signNear('Tenant 🙂'), code('NAME_SCRIPT_UNSUPPORTED'))
    await signNear('歐陽娜娜 김민수 王小明')
    await signAgreement(env, largeConversation, owner, { documentId: near, typedName: actor.name, consent: true, ip: null, userAgent: null })
    const finished = await readLarge()
    assert.equal(finished?.status, 'signed')
    const finishedCopy = await request(finished.signed_url!)
    assert.equal(finishedCopy.status, 200)
    assert((await finishedCopy.arrayBuffer()).byteLength < MAX_AGREEMENT_BYTES)
  } finally {
    await runtime.dispose()
  }
})

test('Calendar pages keep gap context, display-name cursors and Unicode search', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const alpha = await home(db, env, { name: 'Alpha', location: 'cabin-site' })
    const zulu = await home(db, env, { name: 'Zulu', location: 'lake-site' })
    const eclair = await home(db, env, { name: 'Éclair', location: 'cabin-site' })
    await updateStayHome(env, db, manager, eclair.id, { min_nights: 7, calendar_rules: { gap_nights: 5 } })
    await createStay(db, env, manager, { ...guest, product_id: eclair.id, idempotency_key: 'before-window', check_in_date: '2026-11-08', check_out_date: '2026-11-09' })
    await createStay(db, env, manager, { ...guest, product_id: eclair.id, idempotency_key: 'after-window', check_in_date: '2026-11-14', check_out_date: '2026-11-15' })
    const read = (paged: boolean) => calendarPage(db, { ...stayWindow, productId: eclair.id, ...paged && { page: { size: 1 } } })
    const short = (await read(true)).homes[0]!.nights
    assert.deepEqual(short, (await read(false)).homes[0]!.nights)
    assert.deepEqual(short.map(night => night.min_stay_arrival), [1, 1])
    await updateStayHome(env, db, manager, eclair.id, { calendar_rules: { gap_nights: 4 } })
    const restricted = (await read(true)).homes[0]!.nights
    assert.deepEqual(restricted, (await read(false)).homes[0]!.nights)
    assert.deepEqual(restricted.map(night => night.minimum_gap), Array(2).fill({
      from: '2026-11-09', to: '2026-11-14', nights: 5, first_minimum: 7,
    }))
    await db.prepare('UPDATE product_stay_configs SET internal_name = NULL WHERE product_id = ?').bind(eclair.id).run()
    const seen = []
    let after: [string, string] | undefined
    for (const more of [true, true, false]) {
      const result = await calendarPage(db, { ...stayWindow, productId: null, page: { size: 1, after } })
      assert.equal(result.hasNextHome, more)
      assert.equal(result.homes.length, 1)
      const { home: row } = result.homes[0]!
      seen.push(row.product_id)
      after = [row.internal_name, row.product_id]
    }
    assert.deepEqual(seen, [alpha.id, zulu.id, eclair.id])
    const search = await calendarPage(db, { ...stayWindow, productId: null, search: 'ECLAIR', page: { size: 1 } })
    assert.deepEqual(search.homes.map(row => [row.home.product_id, row.home.internal_name]), [[eclair.id, 'Éclair']])
    const parts = await calendarPage(db, { ...stayWindow, productId: null, search: 'PHA AL', page: { size: 3 } })
    assert.deepEqual(parts.homes.map(row => row.home.product_id), [alpha.id])
  } finally {
    await runtime.dispose()
  }
})

test('Calendar stays say what is paid only to the people who read payments', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const stay = (idempotency_key: string, check_in_date: string, check_out_date: string, total_minor: number) =>
      createStay(db, env, manager, { ...guest, product_id: cabin.id, idempotency_key, check_in_date, check_out_date, total_minor })
    const paid = await stay('paid', '2026-11-02', '2026-11-05', 45_000)
    await recordStayPayment(db, env, manager, paid.id, { amount_minor: 45_000, method: 'cash', paid_on: '2026-10-14', idempotency_key: 'paid-in-full' })
    const unpaid = await stay('unpaid', '2026-11-06', '2026-11-09', 45_000)
    const free = await stay('free', '2026-11-10', '2026-11-13', 0)
    const refunded = await stay('refunded', '2026-11-20', '2026-11-23', 45_000)
    for (const amount_minor of [45_000, -45_000]) await recordStayPayment(db, env, manager, refunded.id, { amount_minor, method: 'cash', paid_on: '2026-10-14', idempotency_key: `refunded${amount_minor}` })
    const channel = await applyChannelBooking(db, env, ORG, cabin.id, { provider: 'channex', external_booking_id: 'chx-money', channel_booking_id: 'HMMONEY', channel: 'airbnb',
      revision_id: 'chx-money-1', provider_updated_at: NOW, cancelled: false, check_in_date: '2026-11-14', check_out_date: '2026-11-17', adults: 2, children: 1, infants: 0,
      guest_name: 'Bo', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    const paymentStates = (row: Parameters<typeof stayPaymentWords>[0]) => stayPaymentWords(row, { unknown: 'unknown', paid: 'paid', paid_through: 'paid through {value_1}', upcoming: 'upcoming', overdue: 'overdue' }, date => date)
    const read = async (reader?: string) => new Map((await calendarPage(db, { from: '2026-11-01', to: '2026-11-30', productId: cabin.id, page: { size: 1 } }, reader)).stays.map(row => [row.booking_id, row]))
    const owner = await read()
    assert.deepEqual([paid, unpaid, free, refunded, channel].map(({ id }) => [owner.get(id)!.payment_status, paymentStates(owner.get(id)!)]),
      [['paid', ['paid']], ['unpaid', ['upcoming']], ['paid', ['unknown']], ['paid', ['unknown']], [null, ['unknown']]])

    const membership = await resolveOrganizationMembership(env, { organizationId: ORG, userId: OWNER })
    assert(membership)
    await setListingAccess(db, env, memberAccessPrincipal(membership, { env }), { listingId: cabin.id, memberId: `m-${OUTSIDER}`, access: 'calendar' })
    const member = await read(OUTSIDER)
    assert.equal(member.size, 5)
    for (const row of member.values()) {
      assert.equal('payment_status' in row, false)
      assert.deepEqual(paymentStates(row), ['unknown'])
    }

    // An MCP client reads the calendar with its member's own role.
    const tool = async (userId: string) => {
      const reader = await resolveOrganizationMembership(env, { organizationId: ORG, userId })
      assert(reader)
      const organization: McpOrganizationContext = { env, db, userId, isPlatformAdmin: false, scopes: ['organization:read'], organizationId: ORG, organizationSlug: 'org', role: userId === OWNER ? 'owner' : 'member', membership: reader }
      const result = await handleStaysTools({ organization, toolName: 'get_stay_calendar', args: { product_id: cabin.id, from: '2026-11-01', to: '2026-11-30' } })
      const ajv = new Ajv({ strict: false })
      assert(ajv.validate(STAYS_TOOLS.find(entry => entry.name === 'get_stay_calendar')!.outputSchema, result), ajv.errorsText())
      return new Map((result as Awaited<ReturnType<typeof calendarPage>>).stays.map(row => [row.booking_id, row]))
    }
    const byOwner = await tool(OWNER)
    assert.deepEqual([paid, unpaid, channel].map(({ id }) => byOwner.get(id)!.payment_status), ['paid', 'unpaid', null])
    const byMember = await tool(OUTSIDER)
    assert.equal(byMember.size, 5)
    assert.equal([...byMember.values()].some(row => 'payment_status' in row || 'paid_minor' in row), false)
  } finally {
    await runtime.dispose()
  }
})

test('a lease keeps its billed nights on the calendar until a refund cuts into a month of rent', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const loft = await home(db, env, { name: 'Loft', location: 'cabin-site' })
    const stay = await createStay(db, env, manager, { ...guest, product_id: loft.id, idempotency_key: 'card-lease', check_in_date: '2026-10-01', check_out_date: '2026-12-01' })
    await updateStay(db, env, manager, stay.id, { version: stay.version, monthly_rate_minor: 180_000, rent_due_day: 1, rent_full_installments: true, rent_ongoing: true, rent_first_due_on: '2026-10-01' }, 'en')
    const billed = async () => {
      const row = (await calendarPage(db, { from: '2026-10-01', to: '2027-02-01', productId: loft.id, page: { size: 1 } })).stays.find(entry => entry.booking_id === stay.id)!
      return [row.payment_status, row.billed_nights?.from]
    }
    const paidByCard = (id: string, period_start: string, period_end: string) => db.prepare(`INSERT INTO payments (id, organization_id, buyer_user_id, stripe_account_id, livemode, subject_type, subject_id, location_id,
      currency, amount, captured_amount, surcharge_amount, stripe_payment_intent_id, price_snapshot_json, created_at, updated_at)
      VALUES (?, ?, ?, 'acct_seller', 0, 'booking', ?, 'cabin-site', 'USD', 180000, 185400, 5400, ?, ?, ?, ?)`)
      .bind(id, ORG, OWNER, stay.id, `pi_${id}`, JSON.stringify({ title: `Rent · ${period_start} to ${period_end}`, installment: { period_start, period_end } }), NOW, NOW).run()
    // October by card: its rent, and a surcharge above it.
    await paidByCard('october', '2026-10-01', '2026-11-01')
    const refunded = (amount: number) => db.prepare("UPDATE payments SET refunded_amount = ? WHERE id = 'october'").bind(amount).run()
    assert.deepEqual(await billed(), ['paid', '2026-10-01'])
    // The surcharge given back leaves the month paid; a cent of its rent does not.
    await refunded(5_400)
    assert.deepEqual(await billed(), ['paid', '2026-10-01'])
    await refunded(5_401)
    assert.deepEqual(await billed(), ['paid', undefined])
    // One month's surcharge is no cushion for another month's refund.
    await refunded(0)
    await recordStayPayment(db, env, manager, stay.id, { idempotency_key: 'november', amount_minor: 180_000, period_start: '2026-11-01', method: 'cash', paid_on: '2026-10-14' })
    assert.deepEqual(await billed(), ['paid', '2026-10-01'])
    await recordStayPayment(db, env, manager, stay.id, { idempotency_key: 'november-refund', amount_minor: -5_000, period_start: '2026-11-01', method: 'cash', paid_on: '2026-10-14' })
    assert.deepEqual(await billed(), ['paid', undefined])
    // Each month's payment names the home and its own month; the lease itself has no last month, so it names the day it began and no checkout.
    await paidByCard('december', '2026-12-01', '2027-01-01')
    const paidFor = async (id: string) => {
      const plan = paymentDestinationQuery(ORG, id), row = (await db.prepare(plan.query).bind(...plan.params!).first<PaymentDestinationRow>())!
      return [row.booked_name, paidDays(row, 'en'), bookedDays(row, 'en')]
    }
    assert.deepEqual(await paidFor('october'), ['Loft', formatCalendarRange('2026-10-01', '2026-10-31', 'en'), 'Oct 1'])
    assert.deepEqual(await paidFor('december'), ['Loft', formatCalendarRange('2026-12-01', '2026-12-31', 'en'), 'Oct 1'])
  } finally {
    await runtime.dispose()
  }
})

test('Calendar pages under a location hold only that location\'s homes, in name order, and end', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const ids: Record<string, string> = {}
    for (const [name, location] of [['Aspen', 'cabin-site'], ['Birch', 'lake-site'], ['Cedar', 'cabin-site'], ['Dune', 'lake-site'], ['Elm', 'cabin-site']] as const) {
      ids[name] = (await home(db, env, { name, location })).id
    }
    const read = (after?: [string, string]) => calendarPage(db, { ...stayWindow, productId: null, locationId: 'cabin-site', page: { size: 2, after } })
    const first = await read()
    assert.deepEqual(first.homes.map(row => row.home.product_id), [ids.Aspen, ids.Cedar])
    assert.equal(first.hasNextHome, true)
    const last = first.homes.at(-1)!.home
    const second = await read([last.internal_name, last.product_id])
    assert.deepEqual(second.homes.map(row => row.home.product_id), [ids.Elm])
    assert.equal(second.hasNextHome, false)
  } finally {
    await runtime.dispose()
  }
})

test('a Calendar bar remains overbooked when the conflict is outside the page dates', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const holder = await createStay(db, env, manager, { ...guest, product_id: cabin.id, idempotency_key: 'holder-window', check_in_date: '2026-11-03', check_out_date: '2026-11-05' })
    const later = await createStay(db, env, manager, { ...guest, product_id: cabin.id, idempotency_key: 'longer-window', overbooking: true, check_in_date: '2026-11-04', check_out_date: '2026-11-13' })
    const read = (paged: boolean) => calendarPage(db, { ...stayWindow, productId: cabin.id, ...paged && { page: { size: 1 } } })
    const before = await read(true)
    assert.deepEqual(before.stays, (await read(false)).stays)
    assert.deepEqual(before.stays.map(stay => [stay.booking_id, stay.overbooked]), [[later.id, true]])
    await cancelStay(db, env, manager, holder.id, { version: holder.version, reason: 'Guest changed plans' })
    assert.deepEqual((await read(true)).stays.map(stay => [stay.booking_id, stay.overbooked]), [[later.id, undefined]])

    // Homes grouped in a unit share their nights: the stay put on the sibling's night after the unit's first stay is the overbooked one,
    // on the grid of both homes and on each stay read alone.
    const loft = await home(db, env, { name: 'Loft', location: 'cabin-site' })
    const suite = await home(db, env, { name: 'Suite', location: 'cabin-site' })
    await setStayUnit(db, env, manager, suite.id, loft.id)
    const first = await createStay(db, env, manager, { ...guest, product_id: loft.id, idempotency_key: 'unit-first', check_in_date: '2026-11-10', check_out_date: '2026-11-12' })
    const second = await createStay(db, env, manager, { ...guest, product_id: suite.id, idempotency_key: 'unit-second', overbooking: true, check_in_date: '2026-11-11', check_out_date: '2026-11-13' })
    const grid = await calendarPage(db, { ...stayWindow, productId: null, locationId: 'cabin-site', page: { size: 3 } })
    assert.deepEqual(grid.stays.filter(stay => stay.booking_id !== later.id).map(stay => [stay.booking_id, stay.overbooked]), [[first.id, undefined], [second.id, true]])
    assert.deepEqual([(await getStay(db, manager, first.id)).overbooked, (await getStay(db, manager, second.id)).overbooked], [false, true])

    // A channel reservation put on a stay's nights and then moved to a free home is still judged on the listing it was booked on:
    // the stay holding that listing began before the reservation's first night and stays the one not overbooked.
    const barn = await home(db, env, { name: 'Barn', location: 'lake-site' })
    const shed = await home(db, env, { name: 'Shed', location: 'lake-site' })
    const earlier = await createStay(db, env, manager, { ...guest, product_id: barn.id, idempotency_key: 'barn-earlier', check_in_date: '2026-11-17', check_out_date: '2026-11-21' })
    const booked = await applyChannelBooking(db, env, ORG, barn.id, { provider: 'channex', external_booking_id: 'chx-barn', channel_booking_id: 'HMBARN', channel: 'airbnb',
      revision_id: 'chx-barn-1', provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: '2026-11-19', check_out_date: '2026-11-22', adults: 2, children: 0, infants: 0,
      guest_name: 'Ed', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    const moved = await moveStay(db, env, manager, booked.id, { version: booked.version, product_id: shed.id }, 'en')
    assert.deepEqual([moved.product_id, moved.booked_product_id], [shed.id, barn.id])
    const lake = await calendarPage(db, { from: '2026-11-20', to: '2026-11-22', productId: null, locationId: 'lake-site', page: { size: 2 } })
    assert.deepEqual(lake.stays.map(stay => [stay.booking_id, stay.overbooked]), [[earlier.id, undefined], [booked.id, true]])
    assert.deepEqual([(await getStay(db, manager, earlier.id)).overbooked, (await getStay(db, manager, booked.id)).overbooked], [false, true])
  } finally {
    await runtime.dispose()
  }
})

test('a place to stay is a Product at exactly one location, priced per night', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await boot()
  try {
    await assert.rejects(createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'stay', name: 'No rules' } }), /needs its location/)
    await assert.rejects(createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'item', name: 'Welcome basket', stay: { location_id: 'cabin-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 2, min_nights: 1, assigned_member_id: null } } }), /Only a place to stay/)
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site', member: `m-${CLEANER}` })
    assert.equal(cabin.kind, 'stay')
    assert.equal(cabin.unit_label, 'night')
    assert.deepEqual(cabin.stay, { unit_id: null, internal_name: 'Cabin', location_id: 'cabin-site', check_in_time: '16:00', check_in_end_time: null, check_out_time: '10:00', max_guests: 4, confirmation_mode: 'instant', min_nights: 2, calendar_rules: { max_days_notice: -1 }, deposit_minor: null,
      property_type_group: null, property_type: null, listing_type: null, total_floors: null, listing_floor: null, year_built: null, property_size: null, property_size_unit: null,
      bedrooms: null, beds: null, bathrooms: null, amenities: [], amenity_answers: [], cancellation_policy: 'flexible', long_term_cancellation_policy: 'firm', non_refundable_option: false, assigned_member_id: `m-${CLEANER}`, live: false, listing_status: { status: 'unlisted', tone: 'error', channels: [{ channel: 'website', status: 'unlisted' }] }, photo_rooms: [],
      accessibility: Object.keys(stayHomeAccessibilityDefinitions()).map(feature => ({ feature, available: null, photo_ids: [] })),
      questions: [], questions_revision: formQuestionsRevision([]), restricted_checkin_weekdays: [], restricted_checkout_weekdays: [] })
    // Property classification is either one authored pair or fully unknown.
    // A partial SQL write must refuse the whole edit before canonical readers
    // can encounter a contradictory property classification.
    for (const propertyType of [{ property_type_group: 'houses', property_type: 'cabin' }, { property_type_group: null, property_type: null }] as const) {
      await updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { stay: propertyType } })
      const classified = (await getProduct(db, ORG, cabin.id)).stay
      assert.equal(classified?.property_type_group, propertyType.property_type_group)
      assert.equal(classified?.property_type, propertyType.property_type)
      for (const partial of [['houses', null], [null, 'cabin']] as const) {
        await assert.rejects(db.prepare('UPDATE product_stay_configs SET property_type_group = ?, property_type = ? WHERE organization_id = ? AND product_id = ?').bind(...partial, ORG, cabin.id).run(), /product_stay_configs_property_type_check/)
        assert.deepEqual((await getProduct(db, ORG, cabin.id)).stay, classified)
      }
    }
    // Its one location shows it; the product's publication decides whether anyone does.
    assert.deepEqual(cabin.locations, [{ location_id: 'cabin-site', active: true, published: true }])
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { stay: { location_id: 'lake-site', max_guests: 2 } as never } }), /keeps its location/)
    assert.deepEqual((await getProduct(db, ORG, cabin.id)).locations.map(location => location.location_id), ['cabin-site'])
    await assert.rejects(setProductLocation(db, { organizationId: ORG, productId: cabin.id, locationId: 'lake-site', actor: { actorId: OWNER } }), /exactly one location/)
    await assert.rejects(removeProductLocation(db, { organizationId: ORG, productId: cabin.id, locationId: 'cabin-site' }), /cannot leave the location/)
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { kind: 'experience' } }), /keeps its kind/)
    // Guests book a place to stay on the site and pay in full, so it takes no external booking link.
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { order_url: 'https://www.airbnb.com/rooms/1' } }), /takes no external booking link/)
    const edited = await updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { stay: { max_guests: 6 } } })
    // A save that does not name stay settings leaves them as stored, even if they changed meanwhile.
    await db.prepare('UPDATE product_booking_configs SET min_nights = 5 WHERE product_id = ?').bind(cabin.id).run()
    await updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { name: 'Cliff Cabin' } })
    assert.equal((await getProduct(db, ORG, cabin.id)).stay?.min_nights, 5)
    assert.equal(edited.stay?.max_guests, 6)
    assert.equal(edited.stay?.location_id, 'cabin-site')
  } finally {
    await runtime.dispose()
  }
})

test('a stay holds its nights, and a held night refuses another stay even when two arrive at once', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const first = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k1', check_in_date: '2026-11-01', check_out_date: '2026-11-04', ...guest })
    assert.equal(first.status, 'confirmed')
    assert.equal(first.owner, 'app')
    assert.equal(first.currency, 'USD')
    assert.equal(first.payment_status, 'unpaid')
    // The same key replays the same stay; a different stay under it is refused.
    assert.equal((await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k1', check_in_date: '2026-11-01', check_out_date: '2026-11-04', ...guest })).id, first.id)
    const persistedBeforeRetries = await getStay(db, manager, first.id)
    for (const patch of [{ adults: 1 }, { children: 1 }, { infants: 1 }, { arrival_time: '18:30' }, { guest_name: 'Ana Changed' }, { guest_email: 'changed@example.test' }, { guest_phone: '+61491570154' }, { private_notes: 'Different arrival note' }]) {
      await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k1', check_in_date: '2026-11-01', check_out_date: '2026-11-04', ...guest, ...patch }), code('IDEMPOTENCY_CONFLICT'))
      assert.deepEqual(await getStay(db, manager, first.id), persistedBeforeRetries)
    }
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k1', check_in_date: '2026-11-02', check_out_date: '2026-11-04', ...guest }), code('IDEMPOTENCY_CONFLICT'))
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k2', check_in_date: '2026-11-03', check_out_date: '2026-11-06', ...guest }), code('STAY_OVERLAP'))
    // Checkout morning is the next guest's check-in.
    const next = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k3', check_in_date: '2026-11-04', check_out_date: '2026-11-06', ...guest })
    assert.equal(next.check_in_date, '2026-11-04')
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'k4', check_in_date: '2026-11-10', check_out_date: '2026-11-12', ...guest, adults: 5 }), code('INVALID_STAY_FIELD'))

    const racers = await Promise.allSettled(['r1', 'r2', 'r3'].map(key => createStay(db, env, manager, { product_id: cabin.id, idempotency_key: key, check_in_date: '2026-12-01', check_out_date: '2026-12-05', ...guest })))
    assert.equal(racers.filter(result => result.status === 'fulfilled').length, 1)
    for (const result of racers.filter(result => result.status === 'rejected')) assert(code('STAY_OVERLAP')((result as PromiseRejectedResult).reason))
    const claims = await db.prepare("SELECT count(*) AS n FROM stay_nights WHERE product_id = ? AND date >= '2026-12-01' AND date < '2026-12-05'").bind(cabin.id).first<{ n: number }>()
    assert.equal(claims?.n, 4)
  } finally {
    await runtime.dispose()
  }
})

test('a stay on held nights is refused naming the stays there, saved overbooked only when chosen, and promoted when the holder goes', { timeout: 120_000 }, async () => {
  const { runtime, db, env: bindings } = await boot()
  try {
    const env = { ...bindings, ...JOB_ALERT_ENV, EMAIL_DELIVERY_MODE: 'log_only' }
    await db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG).run()
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${OWNER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { cancellation_policy: 'moderate', long_term_cancellation_policy: 'firm' })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    const rows = async (sql: string, ...params: unknown[]) => (await db.prepare(sql).bind(...params).all()).results
    const nightsOf = async (id: string) => (await rows('SELECT date FROM stay_nights WHERE booking_id = ? ORDER BY date', id)).map(row => row.date)
    // The in-batch assertion is the only guard now: the trigger that duplicated it is gone.
    assert.deepEqual(await rows("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'stay_nights_app_occupancy_insert'"), [])

    const holder = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'holder', check_in_date: day(10), check_out_date: day(14), ...guest, guest_name: 'Ana Holder' })
    const later = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'later', check_in_date: day(20), check_out_date: day(22), ...guest, guest_name: 'Bo Later' })
    const window = { productId: cabin.id, from: day(8), to: day(24) }
    const calendarBefore = (await readHomeCalendar(db, manager, window)).nights.map(({ date, available, booking_id }) => ({ date, available, booking_id }))

    // A refusal names each stay on those nights with its dates.
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'refused', check_in_date: day(12), check_out_date: day(16), ...guest }), (error: unknown) => {
      const data = (error as { data: { code: string; conflicts: unknown } }).data
      assert.equal(data.code, 'STAY_OVERLAP')
      assert.deepEqual(data.conflicts, [{ booking_id: holder.id, guest_name: 'Ana Holder', channel: 'direct', check_in_date: day(10), check_out_date: day(14), name: 'Ana Holder', label: `Ana Holder · ${day(10)} → ${day(14)}` }])
      return true
    })
    // Unflagged writes onto held nights are refused whole: of two at once on free nights one lands, and the other, a move and an extension leave no row behind.
    const racers = await Promise.allSettled(['race-1', 'race-2'].map(key => createStay(db, env, manager, { product_id: cabin.id, idempotency_key: key, check_in_date: day(50), check_out_date: day(52), ...guest })))
    assert.equal(racers.filter(result => result.status === 'fulfilled').length, 1)
    assert(code('STAY_OVERLAP')((racers.find(result => result.status === 'rejected') as PromiseRejectedResult).reason))
    assert.equal((await rows("SELECT id FROM bookings WHERE idempotency_key LIKE 'race-%' OR idempotency_key = 'refused'")).length, 1)
    assert.deepEqual((await rows("SELECT n.date FROM stay_nights n JOIN bookings b ON b.id = n.booking_id WHERE b.idempotency_key LIKE 'race-%' OR b.idempotency_key = 'refused' ORDER BY n.date")).map(row => row.date), [day(50), day(51)])
    const laterNights = await nightsOf(later.id)
    await assert.rejects(updateStay(db, env, manager, later.id, { version: later.version, check_in_date: day(12), check_out_date: day(14) }, 'en'), code('STAY_OVERLAP'))
    await assert.rejects(updateStay(db, env, manager, holder.id, { version: holder.version, check_out_date: day(21) }, 'en'), code('STAY_OVERLAP'))
    assert.deepEqual([(await getStay(db, manager, later.id)).version, await nightsOf(later.id)], [later.version, laterNights])
    assert.deepEqual([(await getStay(db, manager, holder.id)).check_out_date, (await nightsOf(holder.id)).length], [day(14), 4])

    // A guest's request quoted while the nights were free is refused in its own write once a stay takes them.
    const listing = await readPublicStayHome(db, ORG, cabin.id)
    const quote = await quoteStay(db, ORG, listing, { check_in_date: day(30), check_out_date: day(32), adults: 2 })
    const taken = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'taken', check_in_date: day(30), check_out_date: day(32), ...guest })
    await assert.rejects(createStayRequest(db, env, { organizationId: ORG, buyerUserId: OUTSIDER, key: 'guest-hold', fingerprint: 'guest-hold', home: listing, quote, policy: stayCheckoutPolicy(listing.guestTerms, quote),
      guest: { name: 'Cy', email: 'cy@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' }), code('STAY_NIGHTS_UNAVAILABLE'))
    assert.deepEqual(await rows("SELECT id FROM bookings WHERE idempotency_key = 'guest-hold'"), [])
    assert.deepEqual(await nightsOf(taken.id), [day(30), day(31)])

    // Only an owner or admin may choose to overbook.
    const propertyManager: StayAccess = { ...manager, operationalOnly: true }
    await assert.rejects(createStay(db, env, propertyManager, { product_id: cabin.id, idempotency_key: 'pm', check_in_date: day(12), check_out_date: day(16), ...guest, overbooking: true }), code('OVERBOOK_NOT_ALLOWED'))
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'bad', check_in_date: day(12), check_out_date: day(16), ...guest, overbooking: 'yes' }), code('INVALID_STAY_FIELD'))

    const added = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'added', check_in_date: day(12), check_out_date: day(16), ...guest, guest_name: 'Di Added', overbooking: true })
    assert.deepEqual(await nightsOf(added.id), [day(12), day(13), day(14), day(15)])
    assert.deepEqual([(await getStay(db, manager, added.id)).overbooked, (await getStay(db, manager, holder.id)).overbooked], [true, false])
    // The nights it shares were already taken, so what guests can book is the same; the earlier stay still holds them.
    assert.deepEqual((await readHomeCalendar(db, manager, window)).nights.map(({ date, available, booking_id }) => ({ date, available, booking_id }))
      .filter(night => night.date < day(14) || night.date >= day(16)), calendarBefore.filter(night => night.date < day(14) || night.date >= day(16)))
    assert.deepEqual((await readStayCalendar(db, manager, window)).stays.filter(stay => stay.overbooked).map(stay => stay.booking_id), [added.id])

    // The holder cancelled, the added stay holds its nights and is no longer overbooked, with nothing written to it.
    await cancelStay(db, env, manager, holder.id, { version: holder.version, reason: 'Guest changed plans' })
    assert.equal((await getStay(db, manager, added.id)).overbooked, false)
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: cabin.id, from: day(12), to: day(14) })).nights.map(night => night.booking_id), [added.id, added.id])

    // A channel's reservation on held nights reads overbooked, and stops when the stay holding them moves away.
    const channel = await applyChannelBooking(db, env, ORG, cabin.id, { provider: 'channex', external_booking_id: 'chx-over', channel_booking_id: 'HMOVER', channel: 'airbnb',
      revision_id: 'chx-over-1', provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: day(20), check_out_date: day(22), adults: 2, children: 0, infants: 0,
      guest_name: 'Ed', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    assert.equal((await getStay(db, manager, channel.id)).overbooked, true)
    const laterNow = await getStay(db, manager, later.id)
    await updateStay(db, env, manager, later.id, { version: laterNow.version, check_in_date: day(40), check_out_date: day(42) }, 'en')
    assert.equal((await getStay(db, manager, channel.id)).overbooked, false)
    assert.equal((await readStayCalendar(db, manager, window)).stays.some(stay => stay.overbooked), false)

    // A member who is not an owner or admin is refused without the names of who is staying.
    await assert.rejects(createStay(db, env, propertyManager, { product_id: cabin.id, idempotency_key: 'pm-plain', check_in_date: day(20), check_out_date: day(22), ...guest }), (error: unknown) => {
      const refusal = error as { statusMessage: string; data: Record<string, unknown> }
      assert.deepEqual([refusal.statusMessage, refusal.data], ['Another stay already holds one of these nights', { code: 'STAY_OVERLAP', field: 'check_in_date' }])
      return true
    })

    // A stay the host adds on a channel reservation's nights does not make that reservation overbooked when the channel next revises it.
    const onTop = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'on-top', check_in_date: day(20), check_out_date: day(22), ...guest, guest_name: 'Flo Top', overbooking: true })
    const revised = await applyChannelBooking(db, env, ORG, cabin.id, { provider: 'channex', external_booking_id: 'chx-over', channel_booking_id: 'HMOVER', channel: 'airbnb',
      revision_id: 'chx-over-2', provider_updated_at: new Date(Date.now() + 60_000).toISOString(), cancelled: false, check_in_date: day(20), check_out_date: day(22), adults: 3, children: 0, infants: 0,
      guest_name: 'Ed', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    assert.deepEqual([revised.id, revised.overbooked, revised.change?.terms.overbooked], [channel.id, false, false])
    assert.deepEqual(await rows('SELECT adults, overbooked FROM bookings WHERE id = ?', channel.id), [{ adults: 3, overbooked: 0 }])
    assert.deepEqual([(await getStay(db, manager, channel.id)).overbooked, (await getStay(db, manager, onTop.id)).overbooked], [false, true])

    // A guest's pending request holds its nights first: a stay added on them later does not stand in the way of approving and paying it.
    const first = await quoteStay(db, ORG, listing, { check_in_date: day(60), check_out_date: day(62), adults: 2 })
    await createStayRequest(db, env, { organizationId: ORG, buyerUserId: OUTSIDER, key: 'guest-first', fingerprint: 'guest-first', home: listing, quote: first, policy: stayCheckoutPolicy(listing.guestTerms, first),
      guest: { name: 'Gia', email: 'gia@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    const [request] = await rows("SELECT id FROM bookings WHERE idempotency_key = 'guest-first'") as Array<{ id: string }>
    assert.deepEqual(await nightsOf(request!.id), [day(60), day(61)])
    const second = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'on-request', check_in_date: day(60), check_out_date: day(62), ...guest, overbooking: true })
    const heldFirst = async (bookingId: string) => {
      const free = stayNightsHeldFirst({ organizationId: ORG, productId: cabin.id, checkIn: day(60), checkOut: day(62), bookingId, channelHolds: true })
      return (await rows(`SELECT ${free.query} AS free`, ...free.params))[0]
    }
    assert.deepEqual([await heldFirst(request!.id), await heldFirst(second.id)], [{ free: 1 }, { free: 0 }])

    // Airbnb's non-refundable option: an eligible trip is quoted both ways and the guest books the rate they chose.
    assert.equal(listing.non_refundable_option, false)
    const rateTrip = { check_in_date: day(54), check_out_date: day(56), adults: 2 }
    assert.equal((await quoteStay(db, ORG, listing, rateTrip)).rates, null)
    await updateStayHome(env, db, manager, cabin.id, { non_refundable_option: true })
    assert.equal((await readStayHome(db, manager, cabin.id)).non_refundable_option, true)
    const offering = await readPublicStayHome(db, ORG, cabin.id)
    const refundable = await quoteStay(db, ORG, offering, rateTrip)
    const nonRefundable = await quoteStay(db, ORG, offering, { ...rateTrip, rate: 'non_refundable' })
    assert.deepEqual([refundable.rate, refundable.cancellation_policy, nonRefundable.rate, nonRefundable.cancellation_policy], ['refundable', 'moderate', 'non_refundable', 'non_refundable'])
    assert.deepEqual(nonRefundable.nightly.map(night => night.price_minor), refundable.nightly.map(night => Math.round(night.price_minor * 0.9)))
    assert.deepEqual(refundable.rates, nonRefundable.rates)
    assert.deepEqual(refundable.rates, [{ rate: 'refundable', cancellation_policy: 'moderate', total_minor: refundable.total_minor }, { rate: 'non_refundable', cancellation_policy: 'non_refundable', total_minor: nonRefundable.total_minor }])
    const arrival = { product_id: cabin.id, from: day(78), to: day(79) }
    const trip = { check_in_date: day(78), check_out_date: day(80), adults: 2 }
    const baseQuote = await quoteStay(db, ORG, offering, trip)
    await setStayNights(db, env, manager, { ...arrival, cancellation_policy: 'non_refundable' })
    const night = (await readHomeCalendar(db, manager, { productId: cabin.id, from: arrival.from, to: arrival.to })).nights[0]!
    assert.equal(night.cancellation_policy, 'non_refundable')
    const forced = await quoteStay(db, ORG, offering, trip)
    assert.deepEqual([forced.rate, forced.cancellation_policy, forced.rates], ['non_refundable', 'non_refundable', null])
    assert.deepEqual(forced.nightly.map(night => night.price_minor), baseQuote.nightly.map(night => Math.round(night.price_minor * 0.9)))
    const priorArrival = await quoteStay(db, ORG, offering, { ...trip, check_in_date: day(77) })
    assert.equal(priorArrival.cancellation_policy, 'moderate')
    await setStayNights(db, env, manager, { ...arrival, cancellation_policy: null })
    assert.equal((await quoteStay(db, ORG, offering, trip)).cancellation_policy, 'moderate')
    // The stay freezes the terms the guest chose.
    await createStayRequest(db, env, { organizationId: ORG, buyerUserId: OUTSIDER, key: 'guest-nonrefundable', fingerprint: 'guest-nonrefundable', home: offering, quote: nonRefundable, policy: stayCheckoutPolicy(offering.guestTerms, nonRefundable),
      guest: { name: 'Hal', email: 'hal@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    const [chosen] = await rows("SELECT total_minor, policy_json FROM bookings WHERE idempotency_key = 'guest-nonrefundable'") as Array<{ total_minor: number; policy_json: string }>
    assert.deepEqual([chosen!.total_minor, JSON.parse(chosen!.policy_json).cancellation], [nonRefundable.total_minor, 'non_refundable'])
    // A stay of 28 nights or more has no non-refundable rate.
    assert.equal((await quoteStay(db, ORG, offering, { check_in_date: day(100), check_out_date: day(128), adults: 2 })).rates, null)
    await assert.rejects(quoteStay(db, ORG, offering, { check_in_date: day(100), check_out_date: day(128), adults: 2, rate: 'non_refundable' }), code('STAY_NON_REFUNDABLE_UNAVAILABLE'))
  } finally {
    await runtime.dispose()
  }
})

test('the stay put onto held nights is the overbooked one, whichever was created first', { timeout: 120_000 }, async () => {
  const { runtime, db, env: bindings } = await boot()
  try {
    const env = { ...bindings, ...JOB_ALERT_ENV, EMAIL_DELIVERY_MODE: 'log_only' }
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    const overbooked = async (...ids: string[]) => Promise.all(ids.map(async id => (await getStay(db, manager, id)).overbooked))
    // The older stay is moved onto the newer one's nights: the one that moved is overbooked, and the one that stayed put is not.
    const older = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'older', check_in_date: day(10), check_out_date: day(12), ...guest })
    const newer = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'newer', check_in_date: day(20), check_out_date: day(22), ...guest })
    const moved = await updateStay(db, env, manager, older.id, { version: older.version, check_in_date: day(20), check_out_date: day(22), overbooking: true }, 'en')
    assert.deepEqual(await overbooked(older.id, newer.id), [true, false])
    assert.deepEqual((await readStayCalendar(db, manager, { productId: cabin.id, from: day(18), to: day(24) })).stays.filter(stay => stay.overbooked).map(stay => stay.booking_id), [older.id])
    // Extending the holder onto a free night does not surrender the nights it already held.
    const extended = await updateStay(db, env, manager, newer.id, { version: newer.version, check_out_date: day(23), overbooking: true }, 'en')
    assert.deepEqual(await overbooked(older.id, newer.id), [true, false])
    // A change that takes no new night keeps its place: shortened, it is still the one put there.
    const shortened = await updateStay(db, env, manager, older.id, { version: moved.version, check_out_date: day(21), overbooking: true }, 'en')
    assert.deepEqual(await overbooked(older.id, newer.id), [true, false])
    // The holder cancelled, the moved stay holds the nights with nothing written to it.
    await cancelStay(db, env, manager, newer.id, { version: extended.version, reason: 'Guest changed plans' })
    assert.deepEqual([(await getStay(db, manager, older.id)).version, ...(await overbooked(older.id))], [shortened.version, false])

    // A channel's older reservation revised onto a newer stay's nights is the overbooked one, stored and read.
    const revision = (id: string, checkIn: string, checkOut: string, minutes: number) => applyChannelBooking(db, env, ORG, cabin.id, { provider: 'channex', external_booking_id: 'chx-move', channel_booking_id: 'HMMOVE', channel: 'airbnb',
      revision_id: id, provider_updated_at: new Date(Date.now() + minutes * 60_000).toISOString(), cancelled: false, check_in_date: checkIn, check_out_date: checkOut, adults: 2, children: 0, infants: 0,
      guest_name: 'Ed', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    const channel = await revision('chx-move-1', day(40), day(42), 0)
    const settled = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'settled', check_in_date: day(50), check_out_date: day(52), ...guest })
    const revised = await revision('chx-move-2', day(50), day(52), 1)
    assert.deepEqual([revised.id, revised.overbooked, ...(await overbooked(channel.id, settled.id))], [channel.id, true, true, false])
    assert.deepEqual((await db.prepare('SELECT overbooked FROM bookings WHERE id = ?').bind(channel.id).all()).results, [{ overbooked: 1 }])
  } finally {
    await runtime.dispose()
  }
})

test('a long stay switches between its total and a monthly rate, and a rate keeps its total in step with the dates', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'long', check_in_date: '2027-01-17', check_out_date: '2027-03-10', ...guest, total_minor: 500_000 })
    // The change form sends only the fields it shows: with the rate chosen, the hidden total is not sent, and the rate
    // alone replaces the entered total (15/31 of January, February, 9/31 of March).
    const form = { check_in_date: '2027-01-17', check_out_date: '2027-03-10', adults: 2, children: 0, infants: 0, arrival_time: null }
    const change = (body: Record<string, unknown>) => changeBooking(db, env, { organizationId: ORG, bookingId: stay.id, actorUserId: OWNER, body, apply: true, stayAccess: manager }, 'en')
      .then(result => { assert.equal(result.kind, 'stay'); return result.stay as GuestStay })
    const rated = await change({ ...form, version: stay.version, monthly_rate_minor: 300_000 })
    assert.deepEqual([rated.monthly_rate_minor, rated.total_minor], [300_000, 145_161 + 300_000 + 87_097])
    const moved = await updateStay(db, env, manager, stay.id, { version: rated.version, check_out_date: '2027-03-17' }, 'en')
    assert.deepEqual([moved.monthly_rate_minor, moved.total_minor], [300_000, 145_161 + 300_000 + 154_839])
    // Its write says what the later check-out added: the seven March nights' share of the rate.
    assert.deepEqual(moved.extension, { from: '2027-03-10', nights: 7, amount_minor: 154_839 - 87_097 })
    const lease = await updateStay(db, env, manager, stay.id, { version: moved.version, rent_due_day: 20 }, 'en')
    const window = { from: '2027-02-01', to: '2027-02-28' }
    const homeView = await calendarPage(db, { ...window, productId: cabin.id })
    const allHomes = await calendarPage(db, { ...window, productId: null, page: { size: 10 } })
    for (const view of [homeView.stays, allHomes.stays]) {
      const dues = view.find(item => item.booking_id === lease.id)?.dues
      assert.equal(dues?.find(due => due.from === '2027-02-01')?.due_on, '2027-02-20')
    }
    await assert.rejects(updateStay(db, env, manager, stay.id, { version: lease.version, monthly_rate_minor: 300_000, total_minor: 1 }, 'en'), code('INVALID_STAY_FIELD'))
    // A rate whose part month rounds to nothing is refused on the rate, and nothing is stored.
    const field = (name: string) => (error: unknown) => { assert.deepEqual([(error as { statusCode: number }).statusCode, (error as { data: { code: string; field: string } }).data], [422, { code: 'INVALID_STAY_FIELD', field: name }]); return true }
    await assert.rejects(createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'thin-rate', check_in_date: '2028-01-31', check_out_date: '2028-03-10', ...guest, total_minor: undefined, monthly_rate_minor: 10 }), field('monthly_rate_minor'))
    assert.deepEqual((await db.prepare("SELECT id FROM bookings WHERE idempotency_key = 'thin-rate'").all()).results, [])
    // A free stay, or one for a small total, is one amount due and no monthly plan: it saves, edits and reads.
    const free = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'free', check_in_date: '2027-10-01', check_out_date: '2027-11-10', ...guest, total_minor: 0 })
    const small = await updateStay(db, env, manager, free.id, { version: free.version, total_minor: 30 }, 'en')
    // A night added to a stay priced by its total leaves the total as it was and is worth that night's own price.
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2027-11-10', to: '2027-11-11', price_minor: 20_000 })
    const longer = await updateStay(db, env, manager, free.id, { version: small.version, check_out_date: '2027-11-11' }, 'en')
    assert.deepEqual([free.total_minor, small.total_minor, longer.total_minor, longer.check_out_date], [0, 30, 30, '2027-11-11'])
    assert.deepEqual(longer.extension, { from: '2027-11-10', nights: 1, amount_minor: 20_000 })
    // A later check-out saved with a new total is answered by that total: nothing is asked or added, even for an unpriced night.
    const priced = await updateStay(db, env, manager, free.id, { version: longer.version, total_minor: 0, check_out_date: '2027-11-12' }, 'en')
    assert.deepEqual([priced.total_minor, priced.extension], [0, undefined])
    const readFree = await getStay(db, manager, free.id)
    assert.deepEqual([readFree.total_minor, readFree.check_out_date], [0, '2027-11-12'])
    // The small total was one balance to pay, never a month; free again, nothing is left to pay.
    assert.deepEqual((await db.prepare('SELECT dedupe_key, status FROM tasks WHERE subject_id = ? AND kind = ?').bind(free.id, 'payment_due').all()).results, [{ dedupe_key: `payment:${free.id}:balance`, status: 'done' }])
    // With the total chosen, the hidden rate is not sent: the total replaces the rate.
    const total = await change({ ...form, check_out_date: '2027-03-17', version: lease.version, total_minor: 610_000 })
    assert.deepEqual([total.monthly_rate_minor, total.total_minor], [null, 610_000])
    const read = await getStay(db, manager, stay.id)
    assert.deepEqual([read.monthly_rate_minor, read.total_minor], [null, 610_000])
  } finally {
    await runtime.dispose()
  }
})

test('editing and cancelling a stay move and free exactly its nights, under its version', { timeout: 120_000 }, async t => {
  const { runtime, db, env } = await boot()
  try {
    // Every stay here is still to come: none of its nights has been slept.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T00:00:00.000Z') })
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    await createReservationWebhook(db, env, ORG, { url: 'https://receiver.example/stays' })
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'a', check_in_date: '2026-11-01', check_out_date: '2026-11-03', ...guest })
    await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'b', check_in_date: '2026-11-10', check_out_date: '2026-11-12', ...guest })
    const beforeEmptyEdit = await getStay(db, manager, stay.id)
    for (const patch of [{}, { guest_name: stay.guest_name }]) {
      await assert.rejects(updateStay(db, env, manager, stay.id, { version: 1, ...patch }, 'en'), code('INVALID_STAY_FIELD'))
      assert.deepEqual(await getStay(db, manager, stay.id), beforeEmptyEdit)
    }
    await assert.rejects(updateStay(db, env, manager, stay.id, { version: 99, check_out_date: '2026-11-04' }, 'en'), code('STAY_VERSION_CONFLICT'))
    await assert.rejects(updateStay(db, env, manager, stay.id, { version: 1, check_in_date: '2026-11-09', check_out_date: '2026-11-11' }, 'en'), code('STAY_OVERLAP'))
    // A refused move leaves the stay and its nights where they were.
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2026-11-03' })).nights.map(night => night.booking_id), [stay.id, stay.id])
    const moved = await updateStay(db, env, manager, stay.id, { version: 1, check_in_date: '2026-11-05', check_out_date: '2026-11-08', guest_phone: '+61491570154' }, 'en')
    assert.equal(moved.version, 2)
    assert.equal(moved.guest_phone, '+61491570154')
    const calendar = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2026-11-09' })
    // The calendar reads its full 500 nights, with the stays in them.
    const year = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2028-03-15' })
    assert.equal(year.nights.length, 500)
    assert.ok(year.stays.some(row => row.booking_id === stay.id))
    assert.deepEqual(calendar.nights.map(night => night.available), [true, true, true, true, false, false, false, true])
    assert.equal(calendar.nights[0]!.price_minor, 15_000)
    // Two edits from the same version race; whichever wins, the nights held are the winner's.
    const racers = await Promise.allSettled([
      updateStay(db, env, manager, stay.id, { version: 2, check_in_date: '2026-11-20', check_out_date: '2026-11-22' }, 'en'),
      updateStay(db, env, manager, stay.id, { version: 2, check_in_date: '2026-11-25', check_out_date: '2026-11-28' }, 'en'),
    ])
    assert.equal(racers.filter(result => result.status === 'fulfilled').length, 1)
    const winner = await getStay(db, manager, stay.id)
    const held = await db.prepare('SELECT date FROM stay_nights WHERE booking_id = ? ORDER BY date').bind(stay.id).all<{ date: string }>()
    const expected: string[] = []
    for (let day = Date.parse(`${winner.check_in_date}T00:00:00Z`); day < Date.parse(`${winner.check_out_date}T00:00:00Z`); day += 86_400_000) expected.push(new Date(day).toISOString().slice(0, 10))
    assert.deepEqual(held.results.map(row => row.date), expected)
    const cancelled = await cancelStay(db, env, manager, stay.id, { version: 3, reason: 'Guest changed plans' })
    assert.equal(cancelled.status, 'cancelled')
    assert.ok(cancelled.cancelled_at)
    const afterCancellation = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-05', to: '2026-11-30' })
    assert.equal(afterCancellation.nights.length, 25)
    assert(afterCancellation.nights.every(night => night.booking_id !== stay.id))
    await assert.rejects(updateStay(db, env, manager, stay.id, { version: 4, adults: 1 }, 'en'), code('STAY_NOT_EDITABLE'))
    assert.equal(afterCancellation.stays.some(row => row.booking_id === stay.id), false)
    const webhooks = await db.prepare(`SELECT event_name, json_extract(payload_json, '$.data.version') AS version
      FROM activity_entries WHERE organization_id = ? AND json_extract(payload_json, '$.data.booking_id') = ?
      ORDER BY version`).bind(ORG, stay.id).all()
    assert.deepEqual(webhooks.results, [
      { event_name: 'reservation.created', version: 1 },
      { event_name: 'reservation.updated', version: 2 },
      { event_name: 'reservation.updated', version: 3 },
      { event_name: 'reservation.cancelled', version: 4 },
    ])
    const audit = await db.prepare("SELECT event_name FROM activity_entries WHERE organization_id = ? AND event_name LIKE 'stay.%' ORDER BY occurred_at, event_name").bind(ORG).all<{ event_name: string }>()
    assert.deepEqual(audit.results.map(row => row.event_name).sort(), ['stay.cancelled', 'stay.created', 'stay.created', 'stay.updated', 'stay.updated'])
  } finally {
    await runtime.dispose()
  }
})

test('existing stays keep contractual rent independent of the calendar block', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const loft = await home(db, env, { name: 'Loft', location: 'cabin-site' })
    const fixed = await createStay(db, env, manager, { ...guest, product_id: cabin.id, idempotency_key: 'fixed-contract',
      check_in_date: '2026-08-16', check_out_date: '2027-08-16' })
    await updateStay(db, env, manager, fixed.id, { version: fixed.version, monthly_rate_minor: 180000, rent_due_day: 1,
      rent_full_installments: true, rent_ongoing: false, rent_first_due_on: '2026-09-01', rent_last_due_on: '2027-08-01' }, 'en')
    const fixedRead = await getStay(db, manager, fixed.id)
    assert.equal(fixedRead.total_minor, 12 * 180000)
    assert.deepEqual(fixedRead.installments?.map(period => period.due_on), [
      '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01',
      '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01', '2027-07-01', '2027-08-01',
    ])
    assert.equal(fixedRead.installments?.at(-1)?.amount_minor, 180000)
    assert.equal(fixedRead.installments?.at(-1)?.period_end, '2027-08-16')
    assert.equal((await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.find(row => row.booking_id === fixed.id)?.items.some(item => item.owed_since === '2026-08-16'), false)

    const today = localDateAt(new Date(), 'America/Denver')
    const first = today.slice(0, 8) + '01'
    const second = first.slice(0, 8) + '15'
    const previous = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10)
    const earlier = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 3, 1)).toISOString().slice(0, 10)
    const blockEnd = nextRentMonth(first)
    const ongoing = await createStay(db, env, manager, { ...guest, product_id: loft.id, idempotency_key: 'ongoing-contract',
      check_in_date: earlier, check_out_date: blockEnd })
    for (const [period, amount] of [[earlier, 60000], [previous, 45000]] as const) {
      await recordStayPayment(db, env, manager, ongoing.id, { idempotency_key: `cash-${period}`, amount_minor: amount,
        period_start: period, method: 'cash', paid_on: period })
    }
    await recordStayPayment(db, env, manager, ongoing.id, { idempotency_key: 'unassigned-transfer', amount_minor: 25000, method: 'other', paid_on: first })
    await updateStay(db, env, manager, ongoing.id, { version: ongoing.version, monthly_rate_minor: 180000, rent_due_day: 1,
      rent_full_installments: true, rent_ongoing: true, rent_first_due_on: first, rent_second_due_day: 15, rent_second_amount_minor: 90000 }, 'en')
    const preview = await getStay(db, manager, ongoing.id)
    assert.equal(preview.paid_minor, 25000)
    assert.equal(preview.balance_minor, (today >= second ? 180000 : 90000) - 25000)
    const visibleMonth = { from: first, to: blockEnd }
    const single = await calendarPage(db, { ...visibleMonth, productId: loft.id })
    const all = await calendarPage(db, { ...visibleMonth, productId: null, page: { size: 10 } })
    for (const view of [single, all]) {
      const shown = view.stays.find(entry => entry.booking_id === ongoing.id)
      assert.equal(shown?.paid_minor, 25000)
      assert.deepEqual(shown.billed_nights, { from: first, to: preview.installments!.at(-1)!.period_end })
    }
    assert.deepEqual(preview.installments?.slice(0, 2).map(period => [period.due_on, period.paid_minor, period.proposed_paid_minor]),
      [[first, 25000, 25000], [second, 0, 0]])
    assert.deepEqual(preview.payments.filter(receipt => receipt.method === 'cash').map(receipt => [receipt.period_start, receipt.amount_minor]).sort(),
      [[earlier, 60000], [previous, 45000]])
    await recordStayPayment(db, env, manager, ongoing.id, { idempotency_key: 'prior-baselane-receipt',
      amount_minor: 65000, period_start: first, method: 'other', paid_on: first })
    const reconciled = await rentState(db, ORG, ongoing.id)
    assert.deepEqual(reconciled?.settings, { rent_due_day: 1, rent_schedule: { first_due_on: first, last_due_on: null, second_due_day: 15, second_amount_minor: 90000 } })
    assert.deepEqual(reconciled?.periods.slice(0, 2).map(period => [period.due_on, period.amount_minor, period.paid_minor]),
      [[first, 90000, 90000], [second, 90000, 0]])
    const tasks = async () => (await db.prepare("SELECT dedupe_key,status FROM tasks WHERE subject_id=? AND kind='payment_due' ORDER BY dedupe_key")
      .bind(ongoing.id).all<{ dedupe_key: string; status: string }>()).results
    const taskStates = new Map((await tasks()).map(task => [task.dedupe_key, task.status]))
    assert.equal(taskStates.get(`payment:${ongoing.id}:rent:${first}`), 'done')
    assert.equal(taskStates.get(`payment:${ongoing.id}:rent:${second}`), 'open')
    const rolled = nextRentMonth(blockEnd)
    await maintainOngoingRent(db, env, ORG, blockEnd + 'T15:00:00.000Z')
    assert.ok((await tasks()).some(task => task.dedupe_key.endsWith(rolled) && task.status === 'open'))
    assert.equal((await getStay(db, manager, ongoing.id)).check_out_date, blockEnd)
    assert.equal(await db.prepare('SELECT MAX(date) AS day FROM stay_nights WHERE booking_id=?').bind(ongoing.id).first('day'),
      addLocalDays(blockEnd, -1))
    await recordStayPayment(db, env, manager, ongoing.id, { idempotency_key: 'advance-baselane-receipt',
      amount_minor: 45000, period_start: blockEnd, method: 'other', paid_on: today })
    const stopped = await endOngoingRent(db, env, ORG, ongoing.id)
    assert.equal((await endOngoingRent(db, env, ORG, ongoing.id)).stopped_on, stopped.stopped_on)
    assert.deepEqual((await rentState(db, ORG, ongoing.id))?.periods.map(period => [period.due_on, period.amount_minor, period.paid_minor]),
      [[first, 90000, 90000], ...(second <= stopped.stopped_on ? [[second, 90000, 0]] : []), [blockEnd, 45000, 45000]])
    assert.ok(!(await tasks()).some(task => task.dedupe_key.endsWith(rolled) && task.status === 'open'))
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM scheduled_guest_messages WHERE booking_id=?').bind(ongoing.id).first('n'), 0)
  } finally { await runtime.dispose() }
})

test('a channel stay is read-only here and is paid through its channel; an app stay records offline payments', { timeout: 120_000 }, async t => {
  // The months entered below are paid, upcoming or overdue as of this day.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T18:00:00.000Z') })
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    await updateStayHome(env, db, manager, cabin.id, { calendar_rules: { default_max_nights: 1, booking_lead_time: 168, max_days_notice: 0 } })
    const { nights } = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-20', to: '2026-11-21' })
    assert.deepEqual(nights.map(({ available, closed }) => ({ available, closed })), [{ available: false, closed: false }])
    // The channel's reservation lands through its revision feed, as every channel stay does.
    const { id: channelStayId } = await applyChannelBooking(db, env, ORG, cabin.id, { provider: 'channex', external_booking_id: 'chx-1', channel_booking_id: 'HMBO1234', channel: 'airbnb',
      revision_id: 'chx-1-revision', provider_updated_at: NOW, cancelled: false, check_in_date: '2026-11-20', check_out_date: '2026-11-22', adults: 2, children: 0, infants: 0,
      guest_name: 'Bo', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD', imported: false })
    // The refusal links to the reservation on Airbnb, read from the confirmation code Channex sent.
    const airbnb = 'https://www.airbnb.com/hosting/reservations/details/HMBO1234'
    const onAirbnb = (message: string) => (error: unknown) => code('STAY_NOT_EDITABLE')(error)
      && (error as { data: { channel_booking_url: unknown } }).data.channel_booking_url === airbnb && (error as Error).message === message
    await assert.rejects(updateStay(db, env, manager, channelStayId, { version: 1, adults: 1 }, 'en'), onAirbnb(`This stay belongs to Airbnb; change it there: ${airbnb}`))
    await assert.rejects(cancelStay(db, env, manager, channelStayId, { version: 1 }), onAirbnb(`This stay belongs to Airbnb; change it there: ${airbnb}`))
    await assert.rejects(recordStayPayment(db, env, manager, channelStayId, { amount_minor: 100, method: 'cash', paid_on: '2026-11-20', idempotency_key: 'pay-1' }), onAirbnb(`This stay is paid through Airbnb; change it there: ${airbnb}`))
    assert.equal((await getStay(db, manager, channelStayId)).payment_status, null)
    assert.equal((await getStay(db, manager, channelStayId)).channel_booking_url, airbnb)

    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'p', check_in_date: '2026-11-01', check_out_date: '2026-11-04', ...guest })
    // Who owes (#2079): the stay's Today task is written and closed with each receipt, and the Unpaid read says the same.
    const balanceTask = () => db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind(`payment:${stay.id}:balance`).first<string>('status')
    const depositTask = () => db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind(`payment:${stay.id}:deposit`).first<string>('status')
    const owes = async () => (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.find(row => row.booking_id === stay.id)?.items.map(item => [item.reason, item.owed_minor]) ?? []
    assert.deepEqual([await balanceTask(), await owes()], ['open', [['balance', 45_000]]])
    assert.equal(await db.prepare('SELECT count(*) AS n FROM tasks WHERE subject_id = ? AND kind = ?').bind(channelStayId, 'payment_due').first('n'), 0)
    await assert.rejects(readUnpaid(db, { organizationId: ORG, role: 'member' }), (error: unknown) => (error as { status?: number }).status === 403)
    await assert.rejects(recordStayPayment(db, env, manager, stay.id, { amount_minor: 0, method: 'cash', paid_on: '2026-11-01', idempotency_key: 'pay-2' }), code('INVALID_AMOUNT'))
    await assert.rejects(recordStayPayment(db, env, manager, stay.id, { amount_minor: 100, method: 'crypto', paid_on: '2026-11-01', idempotency_key: 'pay-3' }), code('INVALID_STAY_FIELD'))
    const partial = await recordStayPayment(db, env, manager, stay.id, { amount_minor: 20_000, method: 'cash', paid_on: '2026-11-01', reference: 'deposit', idempotency_key: 'pay-4' })
    assert.deepEqual([partial.stay.paid_minor, partial.stay.payment_status, partial.stay.payments.length], [20_000, 'partial', 1])
    assert.deepEqual([await balanceTask(), await owes()], ['open', [['balance', 25_000]]])
    // Money is recorded in USD: the business currency no longer changes.
    assert.deepEqual(await updateOrganizationSettingsFields(db, env, ORG, { default_currency: 'EUR' }, OWNER),
      { status: 409, data: { error: 'The business currency cannot change once money has been recorded or a channel is connected', code: 'CURRENCY_FIXED' } })
    assert.equal(await db.prepare('SELECT default_currency FROM organization WHERE id = ?').bind(ORG).first('default_currency'), 'USD')
    const storedPayment = await db.prepare('SELECT id, amount_minor, reference, note FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND idempotency_key = ?').bind(ORG, stay.id, 'pay-4').first<{ id: string; amount_minor: number; reference: string | null; note: string | null }>()
    assert.deepEqual(storedPayment, { id: partial.payment.id, amount_minor: 20_000, reference: 'deposit', note: null })
    // A retried record is the same payment; the same key for another payment is refused.
    const retried = await recordStayPayment(db, env, manager, stay.id, { amount_minor: 20_000, method: 'cash', paid_on: '2026-11-01', reference: 'deposit', idempotency_key: 'pay-4' })
    assert.equal(retried.stay.payments.length, 1)
    assert.deepEqual(retried.payment, partial.payment)
    for (const patch of [{ reference: 'Changed reference' }, { note: 'Changed note' }]) {
      await assert.rejects(recordStayPayment(db, env, manager, stay.id, { amount_minor: 20_000, method: 'cash', paid_on: '2026-11-01', reference: 'deposit', idempotency_key: 'pay-4', ...patch }), code('IDEMPOTENCY_CONFLICT'))
      assert.deepEqual((await getStay(db, manager, stay.id)).payments, partial.stay.payments)
    }
    await assert.rejects(recordStayPayment(db, env, manager, stay.id, { amount_minor: 1, method: 'cash', paid_on: '2026-11-01', idempotency_key: 'pay-4' }), code('IDEMPOTENCY_CONFLICT'))
    const paid = await recordStayPayment(db, env, manager, stay.id, { amount_minor: 25_000, method: 'bank_transfer', paid_on: '2026-11-02', idempotency_key: 'pay-5' })
    assert.deepEqual([paid.stay.paid_minor, paid.stay.payment_status], [45_000, 'paid'])
    assert.deepEqual([await balanceTask(), await owes()], ['done', []])
    // A refund the host sends on a stay paid in full is money given back, not a balance: it stays paid in full and owes nothing.
    const refunded = await recordStayPayment(db, env, manager, stay.id, { amount_minor: -5_000, method: 'cash', paid_on: '2026-11-03', note: 'Goodwill', idempotency_key: 'pay-6' })
    assert.deepEqual([refunded.stay.payment_status, refunded.stay.paid_minor, refunded.stay.refunded_minor, refunded.stay.balance_minor], ['paid', 40_000, 5_000, 0])
    assert.deepEqual([await balanceTask(), await owes()], ['done', []])
    const removed = await deleteStayPayment(db, env, manager, stay.id, refunded.payment.id)
    assert.deepEqual([removed.paid_minor, removed.payment_status], [45_000, 'paid'])
    assert.deepEqual([await balanceTask(), await owes()], ['done', []])
    await assert.rejects(deleteStayPayment(db, env, manager, stay.id, 'missing'), code('PAYMENT_NOT_FOUND'))
    // A refund comes out of what was paid above the total first: 10,000 over, 15,000 refunded is the excess plus 5,000 given back. It reads paid, owing nothing.
    const over = await recordStayPayment(db, env, manager, stay.id, { amount_minor: 10_000, method: 'cash', paid_on: '2026-11-04', idempotency_key: 'pay-7' })
    assert.deepEqual([over.stay.payment_status, over.stay.paid_minor], ['overpaid', 55_000])
    const back = await recordStayPayment(db, env, manager, stay.id, { amount_minor: -15_000, method: 'cash', paid_on: '2026-11-05', idempotency_key: 'pay-8' })
    assert.deepEqual([back.stay.payment_status, back.stay.paid_minor, back.stay.refunded_minor, back.stay.balance_minor], ['paid', 40_000, 15_000, 0])
    assert.deepEqual([await balanceTask(), await owes()], ['done', []])
    for (const receipt of [back.payment, over.payment]) await deleteStayPayment(db, env, manager, stay.id, receipt.id)
    // A month paid past its rent and refunded the difference carries nothing into the next: February still owes all of it.
    const months = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'months', check_in_date: '2027-01-01', check_out_date: '2027-03-01', ...guest, total_minor: 590_000 })
    await recordStayPayment(db, env, manager, months.id, { amount_minor: 465_000, period_start: '2027-01-01', method: 'cash', paid_on: '2027-01-01', idempotency_key: 'jan-paid' })
    const excess = await recordStayPayment(db, env, manager, months.id, { amount_minor: -155_000, period_start: '2027-01-01', method: 'cash', paid_on: '2027-01-02', idempotency_key: 'jan-excess' })
    assert.deepEqual(excess.stay.installments?.map(period => [period.period_start, period.amount_minor, period.paid_minor, period.status]),
      [['2027-01-01', 310_000, 310_000, 'paid'], ['2027-02-01', 280_000, 0, 'upcoming']])
    assert.deepEqual([excess.stay.paid_minor, excess.stay.refunded_minor, excess.stay.balance_minor], [310_000, 155_000, 280_000])

    // The deposit is a liability: it never counts as paid, and only what is held can go back or be kept.
    const depositor = { organizationId: ORG, actorId: OWNER }
    assert.equal((await setBookingDeposit(db, env, depositor, stay.id, 50_000))?.required_minor, 50_000)
    assert.deepEqual([await depositTask(), await owes()], ['open', [['deposit', 50_000]]])
    const received = await recordDepositEntry(db, env, depositor, stay.id, { kind: 'received', amount_minor: 50_000, method: 'bank_transfer', paid_on: '2026-11-01', idempotency_key: 'dep-1' })
    assert.deepEqual([await depositTask(), await owes()], ['done', []])
    assert.deepEqual([received.deposit.held_minor, (await getStay(db, manager, stay.id)).paid_minor], [50_000, 45_000])
    await assert.rejects(recordDepositEntry(db, env, depositor, stay.id, { kind: 'withheld', amount_minor: 10_000, paid_on: '2026-11-05', idempotency_key: 'dep-x' }), code('VALIDATION_ERROR'))
    await assert.rejects(recordDepositEntry(db, env, depositor, stay.id, { kind: 'withheld', amount_minor: 60_000, paid_on: '2026-11-05', note: 'Too much', idempotency_key: 'dep-y' }), code('DEPOSIT_INSUFFICIENT'))
    const kept = await recordDepositEntry(db, env, depositor, stay.id, { kind: 'withheld', amount_minor: 10_000, paid_on: '2026-11-05', note: 'Broken lamp', idempotency_key: 'dep-2' })
    assert.deepEqual([kept.deposit.held_minor, kept.deposit.withheld_minor], [40_000, 10_000])
    // What was kept is the business's money, but not payment for the nights.
    assert.equal((await getStay(db, manager, stay.id)).paid_minor, 45_000)
    // Two returns of everything at once: only one can take what is held.
    const returns = await Promise.allSettled(['dep-3', 'dep-4'].map(key => recordDepositEntry(db, env, depositor, stay.id, { kind: 'returned', amount_minor: 40_000, method: 'bank_transfer', paid_on: '2026-11-06', idempotency_key: key })))
    assert.deepEqual(returns.map(result => result.status).sort(), ['fulfilled', 'rejected'])
    assert.deepEqual(await db.prepare("SELECT purpose, amount_minor FROM offline_payments WHERE booking_id = ? AND purpose <> 'payment' ORDER BY created_at").bind(stay.id).all().then(rows => rows.results),
      [{ purpose: 'deposit', amount_minor: 50_000 }, { purpose: 'deposit_withheld', amount_minor: 10_000 }, { purpose: 'deposit', amount_minor: -40_000 }])
    // A receipt already returned or kept stays until those entries go.
    await assert.rejects(deleteDepositEntry(db, env, depositor, stay.id, received.entry.id), code('DEPOSIT_IN_USE'))
    const readBack = await readBookingDeposit(db, ORG, stay.id)
    assert.deepEqual([readBack?.required_minor, readBack?.held_minor], [50_000, 0])
    // A deposit received and given back at checkout was paid; it is not owed again.
    assert.deepEqual([await depositTask(), await owes()], ['done', []])
    // Asking for more opens it again; cancelling the stay closes it in the cancellation's own batch.
    await setBookingDeposit(db, env, depositor, stay.id, 60_000)
    assert.deepEqual([await depositTask(), await owes()], ['open', [['deposit', 10_000]]])
    await cancelStay(db, env, manager, stay.id, { version: (await getStay(db, manager, stay.id)).version, reason: 'Guest changed plans' })
    assert.deepEqual([await depositTask(), await owes()], ['cancelled', []])
    // A cancelled stay expects no deposit, and what was received and not given back is to be returned.
    const afterCancel = await readBookingDeposit(db, ORG, stay.id)
    assert.deepEqual([afterCancel?.required_minor, afterCancel?.cancelled], [null, true])
    await assert.rejects(setBookingDeposit(db, env, depositor, stay.id, 70_000), code('BOOKING_CANCELLED'))

    // A guest who already paid: the stay and its first payment are one write, and a replay adds no second payment.
    const withPayment = { product_id: cabin.id, idempotency_key: 'paid-up-front', check_in_date: '2026-12-10', check_out_date: '2026-12-12', ...guest, payment: { amount_minor: 45_000, method: 'cash', paid_on: '2026-12-01', reference: 'cash at the door' } }
    const prepaid = await createStay(db, env, manager, withPayment)
    assert.deepEqual([prepaid.paid_minor, prepaid.payment_status, prepaid.payments.length, prepaid.payments[0]!.method, prepaid.payments[0]!.reference], [45_000, 'paid', 1, 'cash', 'cash at the door'])
    assert.equal((await createStay(db, env, manager, withPayment)).payments.length, 1)
    for (const payment of [null, { ...withPayment.payment, reference: 'Changed initial reference' }, { ...withPayment.payment, note: 'Changed initial note' }, { ...withPayment.payment, amount_minor: 44_000 }]) {
      await assert.rejects(createStay(db, env, manager, { ...withPayment, payment }), code('IDEMPOTENCY_CONFLICT'))
      assert.deepEqual((await getStay(db, manager, prepaid.id)).payments, prepaid.payments)
    }
    assert.equal(await db.prepare('SELECT count(*) FROM offline_payments WHERE booking_id = ?').bind(prepaid.id).first('count(*)'), 1)
    // A bad payment stops the whole create: no stay, no nights.
    await assert.rejects(createStay(db, env, manager, { ...withPayment, idempotency_key: 'bad-payment', check_in_date: '2026-12-20', check_out_date: '2026-12-22', payment: { amount_minor: -100, method: 'cash', paid_on: '2026-12-01' } }), { status: 422, data: { code: 'INVALID_AMOUNT', field: 'payment.amount_minor' } })
    await assert.rejects(createStay(db, env, manager, { ...withPayment, idempotency_key: 'bad-method', check_in_date: '2026-12-20', check_out_date: '2026-12-22', payment: { amount_minor: 100, method: 'crypto', paid_on: '2026-12-01' } }), { status: 422, data: { code: 'INVALID_STAY_FIELD', field: 'payment.method' } })
    assert.equal(await db.prepare("SELECT count(*) FROM bookings WHERE idempotency_key IN ('bad-payment', 'bad-method')").first('count(*)'), 0)
  } finally {
    await runtime.dispose()
  }
})

test('a season follows its own edits and the listing price, and hands its dates back', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const read = async () => (await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-22', to: '2026-11-26' })).nights
      .map(night => [night.price_minor, night.min_stay_arrival, night.max_stay, night.closed_to_arrival, Boolean(night.seasonal_rule_id)])
    const plain = [15_000, 2, null, false, false]
    const { seasonal_rule: season } = await saveSeasonalRule(db, env, manager, { name: 'Thanksgiving', price_change_percent: 20, min_nights: 5, max_nights: 14, restricted_checkin_weekdays: [1] })
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-22', to: '2026-11-25', seasonal_rule_id: season.id })
    // 2026-11-23 is a Monday.
    assert.deepEqual(await read(), [[18_000, 5, 14, false, true], [18_000, 5, 14, true, true], [18_000, 5, 14, false, true], plain])
    // A date the host sets by hand leaves the season: it keeps what was set, and all else the season held returns to the listing's.
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-23', to: '2026-11-24', price_minor: 30_000 })
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-24', to: '2026-11-25', min_stay_arrival: 3 })
    await saveSeasonalRule(db, env, manager, { price_change_percent: 50, min_nights: 4 }, season.id)
    assert.deepEqual(await read(), [[22_500, 4, 14, false, true], [30_000, 2, null, false, false], [15_000, 3, null, false, false], plain])
    const variant = (await getProduct(db, ORG, cabin.id)).variants[0]!
    await updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { variants: [{ id: variant.id, name: variant.name, prices: [{ id: variant.prices[0]!.id, unit_amount: 20_000, currency: 'USD' }] }] } })
    assert.deepEqual((await read()).map(night => night[0]), [30_000, 30_000, 20_000, 20_000])
    // The last-minute minimum still opens a season's dates close to arrival.
    await updateStayHome(env, db, manager, cabin.id, { calendar_rules: { last_minute_days: 60, last_minute_min_nights: 1 } })
    assert.equal((await read())[0]![1], 1)
    const byHand = (await read()).slice(1)
    await deleteSeasonalRule(db, env, manager, season.id)
    assert.deepEqual(await read(), [[20_000, 1, null, false, false], ...byHand])
  } finally { await runtime.dispose() }
})

test('the host sets nights apart from the defaults and resets them', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const beforeRefusedSettings = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2026-11-04' })
    for (const patch of [{}, { reset: false }, { reset: true, closed: true }, { reset: true, price_minor: null }, { min_stay_through: 3, price_minor: 200_00 }]) {
      await assert.rejects(setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-01', to: '2026-11-04', ...patch }), code('INVALID_STAY_FIELD'))
      assert.deepEqual(await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2026-11-04' }), beforeRefusedSettings)
    }
    const closed = await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-01', to: '2026-11-03', closed: true })
    assert.deepEqual(closed.nights.map(night => [night.available, night.source]), [[false, 'host'], [false, 'host']])
    const priced = await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-02', to: '2026-11-04', price_minor: 20_000, min_stay_arrival: 3 })
    assert.deepEqual(priced.nights.map(night => [night.date, night.closed, night.price_minor, night.min_stay_arrival]), [['2026-11-02', true, 20_000, 3], ['2026-11-03', false, 20_000, 3]])
    const based = await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-03', to: '2026-11-04', price_minor: null })
    assert.equal(based.nights[0]!.price_minor, 15_000)
    const reset = await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-01', to: '2026-11-04', reset: true })
    assert(reset.nights.every(night => night.available && night.source === null && night.price_minor === 15_000))
    // A percent moves only the chosen weekdays, each night from its own price; 2026-11-01 is a Sunday.
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-01', to: '2026-11-08', price_change_percent: 5, weekdays: [0] })
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-01', to: '2026-11-04' })).nights.map(night => night.price_minor), [15_750, 15_000, 15_000])
    // A closed night is the host's choice for guests; it does not hold a stay the host takes themselves.
    await setStayNights(db, env, manager, { product_id: cabin.id, from: '2026-11-10', to: '2026-11-11', closed: true })
    await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'closed', check_in_date: '2026-11-10', check_out_date: '2026-11-11', ...guest })
    // A stay arriving after the editor selected free nights refuses the whole range, including its free night.
    const selected = { product_id: cabin.id, from: '2026-11-09', to: '2026-11-11' }
    const readSelection = () => readHomeCalendar(db, manager, { productId: cabin.id, from: selected.from, to: selected.to })
    const before = await readSelection()
    assert(before.nights[1]!.booking_id)
    for (const patch of [{ closed: false }, { price_minor: 21_000 }, { reset: true }]) {
      await assert.rejects(setStayNights(db, env, manager, { ...selected, ...patch }, { requireUnbooked: true }),
        { status: 409, data: { code: 'STAY_NIGHTS_UNAVAILABLE', field: 'from' } })
    }
    assert.deepEqual(await readSelection(), before)
    await setStayNights(db, env, manager, { ...selected, weekdays: [1], price_minor: 21_000 }, { requireUnbooked: true })
    const after = await readSelection()
    assert.equal(after.nights[0]!.price_minor, 21_000)
    assert.deepEqual(after.nights[1], before.nights[1])
    // The explicit home default remains canonical. A dated arrival exception
    // affects only stays starting on that date, not a stay crossing it.
    await assert.rejects(updateStayHome(env, db, manager, cabin.id, { min_nights: null }), code('INVALID_DETAIL'))
    assert.equal((await getProduct(db, ORG, cabin.id)).stay!.min_nights, 2)
    await importStayNights(db, env, manager, cabin.id, [
      { date: '2026-11-20', available: true, closed_for_reservation: false, price_minor: 15_000, min_stay_arrival: 21, max_stay: null, closed_to_arrival: false, closed_to_departure: false },
      { date: '2026-11-21', available: true, closed_for_reservation: false, price_minor: 15_000, min_stay_arrival: 2, max_stay: null, closed_to_arrival: false, closed_to_departure: false },
    ])
    const datedHome = await readStayHome(db, manager, cabin.id)
    const dated = await readHomeCalendar(db, manager, { productId: cabin.id, from: '2026-11-20', to: '2026-11-22' })
    assert.equal(dated.home.min_nights, 2)
    assert.deepEqual(dated.nights.map(night => night.min_stay_arrival), [21, 2])
    assert.equal((await quoteStay(db, ORG, datedHome, { check_in_date: '2026-11-19', check_out_date: '2026-11-21', adults: 1 })).total_minor, 30_000)
    await assert.rejects(quoteStay(db, ORG, datedHome, { check_in_date: '2026-11-20', check_out_date: '2026-11-22', adults: 1 }), code('STAY_MIN_NIGHTS'))
    assert.equal((await quoteStay(db, ORG, datedHome, { check_in_date: '2026-11-22', check_out_date: '2026-11-24', adults: 1 })).total_minor, 30_000)
    // Resolved imports inherit the real policy rather than freezing a copy
    // of the default onto every date. A weekday intentionally set to the
    // same five-night minimum remains five when the default becomes nine.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: datedHome.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    const future = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
    const rules = {
      day_of_week_min_nights: [-1, -1, 5, -1, -1, -1, -1],
      weekend_adjustment_percent: 29,
    }
    await updateStayHome(env, db, manager, cabin.id, { min_nights: 5, base_price_minor: 17_000, calendar_rules: rules })
    const weekend = await db.prepare(`SELECT weekend_adjustment_percent, json_type(calendar_rules, '$.weekend_adjustment_percent') AS stored_in_rules
      FROM product_booking_configs WHERE product_id = ?`).bind(cabin.id).first()
    assert.deepEqual(weekend, { weekend_adjustment_percent: 29, stored_in_rules: null })
    await importStayNights(db, env, manager, cabin.id, Array.from({ length: 6 }, (_, offset) => ({
      date: `2026-12-0${offset + 1}`, available: true, closed_for_reservation: false, price_minor: offset === 2 ? 19_000 : null,
      min_stay_arrival: offset === 2 ? 2 : null, max_stay: null, closed_to_arrival: false, closed_to_departure: false,
    })))
    const policyWindow = { productId: cabin.id, from: '2026-12-01', to: '2026-12-07' }
    assert.deepEqual((await readHomeCalendar(db, manager, policyWindow)).nights.map(night => [night.min_stay_arrival, night.price_minor]), [
      [5, 17_000], [5, 17_000], [2, 19_000], [5, 21_900], [5, 21_900], [5, 17_000],
    ])
    await updateStayHome(env, db, manager, cabin.id, { min_nights: 9, base_price_minor: 18_000 })
    const canonical = await getProduct(db, ORG, cabin.id)
    assert.equal(canonical.stay!.min_nights, 9)
    assert.deepEqual(canonical.stay!.calendar_rules, rules)
    assert.deepEqual((await readHomeCalendar(db, manager, policyWindow)).nights.map(night => [night.min_stay_arrival, night.price_minor]), [
      [9, 18_000], [5, 18_000], [2, 19_000], [9, 23_200], [9, 23_200], [9, 18_000],
    ])
    assert.deepEqual((await db.prepare("SELECT n.date, n.min_stay_arrival, pr.unit_amount AS price_minor FROM product_nights n JOIN product_variants v ON v.organization_id = n.organization_id AND v.product_id = n.product_id LEFT JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id AND pr.stay_date = n.date WHERE n.product_id = ? AND n.date >= '2026-12-01' ORDER BY date").bind(cabin.id).all()).results,
      Array.from({ length: 6 }, (_, offset) => ({ date: `2026-12-0${offset + 1}`, min_stay_arrival: offset === 2 ? 2 : null, price_minor: offset === 2 ? 19_000 : null })))
    const policyHome = await readStayHome(db, manager, cabin.id)
    await assert.rejects(quoteStay(db, ORG, policyHome, { check_in_date: '2026-12-01', check_out_date: '2026-12-06', adults: 1 }), code('STAY_MIN_NIGHTS'))
    assert.equal((await quoteStay(db, ORG, policyHome, { check_in_date: '2026-12-02', check_out_date: '2026-12-07', adults: 1 })).total_minor, 101_400)
    assert.equal((await quoteStay(db, ORG, policyHome, { check_in_date: '2026-12-03', check_out_date: '2026-12-05', adults: 1 })).total_minor, 42_200)
    const futureWeek = await readHomeCalendar(db, manager, { productId: cabin.id, from: future(501), to: future(508) })
    assert.equal(futureWeek.nights[0]!.date, future(501))
    assert.deepEqual(futureWeek.nights.map(night => [night.date, night.min_stay_arrival, night.price_minor]), Array.from({ length: 7 }, (_, offset) => {
      const date = future(501 + offset)
      const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
      return [date, weekday === 'Wednesday' ? 5 : 9, weekday === 'Friday' || weekday === 'Saturday' ? 23_200 : 18_000]
    }))
    await updateStayHome(env, db, manager, cabin.id, {
      calendar_rules: { ...rules, weekend_price_minor: 23_200, weekend_adjustment_percent: 10 },
    }, 'en', undefined, true)
    assert.equal((await readStayHome(db, manager, cabin.id)).calendar_rules?.weekend_adjustment_percent, 10)
    await assert.rejects(updateStayHome(env, db, manager, cabin.id, {
      calendar_rules: { ...rules, weekend_adjustment_percent: 50.01 },
    }, 'en'), code('INVALID_DETAIL'))

  } finally {
    await runtime.dispose()
  }
})

test('a member assigned to a home reads its guest conversation and the turnover details of its stay', { timeout: 120_000 }, async (t) => {
  const { runtime, db, env } = await boot()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T18:00:00.000Z') })
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site', member: `m-${CLEANER}` })
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'turnover', check_in_date: '2026-11-01', check_out_date: '2026-11-03', arrival_time: '15:30',
      adults: 2, children: 1, infants: 1, guest_name: 'Ana Silva', guest_email: 'ana@example.test', private_notes: 'Door code 4411', total_minor: 45_000 })
    await recordStayPayment(db, env, manager, stay.id, { amount_minor: 20_000, method: 'cash', paid_on: '2026-11-01', idempotency_key: 'turnover-pay' })
    assert(stay.conversation_id)
    // The recorded arrival is the stay's start; it leaves at the home's 10:00 checkout.
    const turnover = { id: stay.id, product_id: cabin.id, location_id: 'cabin-site', timezone: 'America/Denver', status: 'confirmed', starts_at: '2026-11-01T22:30:00.000Z', ends_at: '2026-11-03T17:00:00.000Z',
      check_in_date: '2026-11-01', check_out_date: '2026-11-03', adults: 2, children: 1, infants: 1, guest_name: 'Ana' }
    const window = { from: '2026-11-01', to: '2026-11-04' }

    // No stay left the home before Ana, so nothing says whether it is ready.
    assert.deepEqual(await getStay(db, cleaner, stay.id), { ...turnover, readiness: null })
    // The calendar links the assigned member to the guest thread and limits the booking fields to turnover details.
    const calendarTurnover = { unit: 'nights', booking_id: stay.id, conversation_id: stay.conversation_id, product_id: cabin.id, status: 'confirmed', guest_name: 'Ana', adults: 2, children: 1, check_in_date: '2026-11-01', check_out_date: '2026-11-03' }
    assert.deepEqual((await readHomeCalendar(db, cleaner, { productId: cabin.id, ...window })).stays, [calendarTurnover])
    assert.deepEqual((await readStayCalendar(db, cleaner, window)).stays, [calendarTurnover])
    // Owners and admins read the whole stay, unchanged.
    const whole = await getStay(db, manager, stay.id)
    assert.deepEqual([whole.guest_name, whole.guest_email, whole.private_notes, whole.total_minor, whole.paid_minor, whole.payments.length, whole.conversation_id], ['Ana Silva', 'ana@example.test', 'Door code 4411', 45_000, 20_000, 1, stay.conversation_id])
    assert.equal((await readStayCalendar(db, manager, window)).stays[0]!.guest_name, 'Ana Silva')
    // A site checkout saves the guest's whole name in guest_name; the member still reads the first name.
    const wholeName = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'whole-name', check_in_date: '2026-11-05', check_out_date: '2026-11-07', adults: 1, guest_name: '  Bo   Lee ', guest_email: 'bo-lee@example.test', total_minor: 30_000 })
    assert.equal((await getStay(db, cleaner, wholeName.id)).guest_name, 'Bo')
    assert.equal((await getStay(db, manager, wholeName.id)).guest_name, 'Bo   Lee')
    // A member with no responsibility for the home reads nothing of it.
    assert.deepEqual((await readStayCalendar(db, outsider, window)).stays, [])
    await assert.rejects(getStay(db, outsider, stay.id), code('STAY_NOT_FOUND'))

    for (const change of [
      () => updateStay(db, env, cleaner, stay.id, { version: stay.version, adults: 1 }, 'en'),
      () => cancelStay(db, env, cleaner, stay.id, { version: stay.version }),
      () => recordStayPayment(db, env, cleaner, stay.id, { amount_minor: 100, method: 'cash', paid_on: '2026-11-01', idempotency_key: 'member-pay' }),
      () => deleteStayPayment(db, env, cleaner, stay.id, whole.payments[0]!.id),
      () => setStayNights(db, env, cleaner, { product_id: cabin.id, from: '2026-11-10', to: '2026-11-11', closed: true }),
    ]) await assert.rejects(change(), { status: 403, data: { code: 'STAY_ROLE_REQUIRED' } })
    assert.deepEqual(await getStay(db, manager, stay.id), whole)
    // The member's calendar holds only the homes they look after.
    const lake = await home(db, env, { name: 'Lake house', location: 'lake-site' })
    assert.deepEqual((await readStayCalendar(db, cleaner, window)).homes.map(entry => entry.home.product_id), [cabin.id])
    await assert.rejects(readHomeCalendar(db, cleaner, { productId: lake.id, ...window }), code('PRODUCT_NOT_FOUND'))
    // The outbox shows a member only their own replies: none of the business's automatic messages the manager reads.
    await saveMessageTemplate(db, env, manager, null, { title: 'After your stay', body: 'Thanks for staying.', schedule: { trigger: 'check_out', offset_days: 1, local_time: '10:00', product_ids: [cabin.id] } }, '2026-11-01T18:00:00.000Z')
    const [ownerMembership, cleanerMembership] = await Promise.all([OWNER, CLEANER].map(userId => resolveOrganizationMembership(env, { organizationId: ORG, userId })))
    assert(ownerMembership && cleanerMembership)
    const ownerPrincipal = memberAccessPrincipal(ownerMembership, { env })
    const cleanerPrincipal = memberAccessPrincipal(cleanerMembership, { env })
    const managerOutbox = await listScheduledGuestMessages(db, ownerPrincipal, { limit: 20, offset: 0 }, null)
    assert.ok(managerOutbox.messages.some(message => message.booking_id === stay.id && message.author_user_id === null))
    assert.deepEqual((await listScheduledGuestMessages(db, cleanerPrincipal, { limit: 20, offset: 0 }, null)).messages, [])

    // Assignment opens the guest thread and its alerts; automatic outbox messages remain for managers.
    assert.deepEqual((await listScheduledGuestMessages(db, cleanerPrincipal, { limit: 20, offset: 0 }, stay.conversation_id)).messages, [])
    assert.equal((await assertConversationAccess(db, cleanerPrincipal, stay.conversation_id)).id, stay.conversation_id)
    await assertConversationAccess(db, ownerPrincipal, stay.conversation_id)
    assert.deepEqual((await listOrganizationNotificationMembers(env, ORG, { requestId: stay.conversation_id, guestMessage: true })).map(member => member.userId).sort(), [CLEANER, OWNER].sort())

    // The day's agenda names the guest by first name for the member and in full for the owner.
    const today = (membership: typeof ownerMembership) => listAgenda(db, { organizationId: ORG }, { from: '2026-11-01', to: '2026-11-01', kinds: ['booking', 'stay'], principal: { env, membership }, organizationSlug: 'org' })
    assert.deepEqual((await today(cleanerMembership)).items.map(item => [item.booking_id, item.title]), [[stay.id, 'Ana']])
    assert.deepEqual((await today(ownerMembership)).items.map(item => [item.booking_id, item.title]), [[stay.id, 'Ana Silva']])
    const calendarMembership = await resolveOrganizationMembership(env, { organizationId: ORG, userId: OUTSIDER })
    assert(calendarMembership)
    const calendar = () => listAgenda(db, { organizationId: ORG }, { ...window, principal: { env, membership: calendarMembership }, organizationSlug: 'org' })
    assert.deepEqual((await calendar()).items, [])
    await setListingAccess(db, env, ownerPrincipal, { listingId: cabin.id, memberId: calendarMembership.memberId, access: 'calendar' })
    const reservedDays = (await calendar()).items.map(({ booking_id, title, conversation_id, guest_first_name, stay_moment, to }) => (
      { booking_id, title, conversation_id, guest_first_name, stay_moment, to }
    ))
    assert.deepEqual(reservedDays, ['arrival', 'departure'].map(stay_moment => ({
      booking_id: stay.id, title: 'Cabin', conversation_id: null, guest_first_name: null, stay_moment, to: null,
    })))
    // An assigned member can find their clean by the guest name in their conversation. Calendar access alone cannot find it.
    const assignedTasks = await taskViewer(cleanerPrincipal)
    const calendarTasks = await taskViewer(memberAccessPrincipal(calendarMembership, { env }))
    const matchingCleans = async (viewer: typeof assignedTasks, kind: string, q: string) => (await listTasks(db, viewer,
      parseTaskListQuery({ range: 'upcoming', kind, q }))).sections.flatMap(section => section.tasks.map(task => task.booking_id))
    const [firstName, surname] = whole.guest_name!.split(' ')
    for (const kind of ['turnover', 'maintenance,turnover']) {
      assert.deepEqual(await matchingCleans(assignedTasks, kind, firstName!.toUpperCase()), [stay.id])
      assert.deepEqual(await matchingCleans(assignedTasks, kind, surname!), [stay.id])
      assert.deepEqual(await matchingCleans(calendarTasks, kind, firstName!), [])
    }
    assert.deepEqual(await matchingCleans(assignedTasks, 'maintenance,turnover', '%'), [])
    assert.deepEqual(await matchingCleans(calendarTasks, 'maintenance,turnover', surname!), [])
    // MCP returns the same projection, and each tool's output schema admits both views.
    const ajv = new Ajv({ strict: false })
    const mcp = async (membership: typeof ownerMembership, role: McpOrganizationContext['role'], toolName: string, args: Record<string, unknown>) => {
      const organization: McpOrganizationContext = { env, db, userId: membership.userId, isPlatformAdmin: false, scopes: ['organization:read'], organizationId: ORG, organizationSlug: 'org', role, membership }
      // A stay is read through the booking tools; only its nights are the stays tools'.
      const booking = BOOKINGS_TOOLS.some(tool => tool.name === toolName)
      const product = PRODUCTS_TOOLS.some(tool => tool.name === toolName)
      const result = await (booking ? handleBookingsTools : product ? handleProductsTools : handleStaysTools)({ organization, toolName, args })
      const schema = [...BOOKINGS_TOOLS, ...STAYS_TOOLS, ...PRODUCTS_TOOLS].find(tool => tool.name === toolName)!.outputSchema
      assert(ajv.validate(schema, result), `${toolName} output: ${ajv.errorsText()}`)
      return result as Record<string, unknown>
    }
    assert.deepEqual(await mcp(cleanerMembership, 'member', 'get_product_booking', { booking_id: stay.id }), { booking_id: stay.id, unit: 'nights', record: { ...turnover, readiness: null } })
    const listed = (owner: boolean) => mcp(owner ? ownerMembership : cleanerMembership, owner ? 'owner' : 'member', 'list_product_bookings', { from: '2026-11-01T00:00:00.000Z', to: '2026-11-04T00:00:00.000Z' })
      .then(result => (result.bookings as Array<Record<string, unknown>>).map(row => [row.booking_id, row.unit, row.guest, row.starts_at]))
    assert.deepEqual(await listed(false), [[stay.id, 'nights', { name: 'Ana' }, turnover.starts_at]])
    assert.deepEqual((await mcp(cleanerMembership, 'member', 'get_stay_calendar', { product_id: cabin.id, ...window })).stays, [calendarTurnover])
    assert.equal(((await mcp(ownerMembership, 'owner', 'get_product_booking', { booking_id: stay.id })).record as Record<string, unknown>).guest_email, 'ana@example.test')
    assert.deepEqual(await listed(true), [[stay.id, 'nights', { name: 'Ana Silva' }, turnover.starts_at]])
    assert.equal(((await mcp(ownerMembership, 'owner', 'get_stay_calendar', { product_id: cabin.id, ...window })).stays as Array<Record<string, unknown>>)[0]!.guest_name, 'Ana Silva')
    // A home's listing status is stated by list_products as by get_product, from the one status function.
    const listedHome = ((await mcp(ownerMembership, 'owner', 'list_products', { kind: 'stay' })).products as Array<Record<string, unknown>>).find(product => product.id === cabin.id)
    assert.deepEqual([listedHome?.listing_status, ((await mcp(ownerMembership, 'owner', 'get_product', { product_id: cabin.id })).product as Record<string, unknown>).listing_status], ['unlisted', 'unlisted'])
  } finally {
    t.mock.timers.reset()
    await runtime.dispose()
  }
})

test('the agenda’s merged read keeps each row set’s order and a JSON text column as text', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await boot()
  try {
    // Stored after the others with the last id and the first title: only the statement's own order puts it first.
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('z-site', ?, 'z-site', 'Alder', 'active', 'America/Denver', ?, ?)`).bind(ORG, NOW, NOW).run()
    await db.prepare(`UPDATE organization SET settings_json = '{"a":[1,2]}' WHERE id = ?`).bind(ORG).run()
    const membership = await resolveOrganizationMembership(env, { organizationId: ORG, userId: OWNER })
    assert(membership)
    const agenda = await listAgenda(db, { organizationId: ORG }, { from: '2026-11-01', to: '2026-11-01', principal: { env, membership }, organizationSlug: 'org' })
    assert.deepEqual(agenda.locations.map(location => location.title), ['Alder', 'cabin-site', 'lake-site'])

    const places = { name: 'places', order: 'title DESC, id', query: 'SELECT id, title FROM business_locations WHERE organization_id = ?', params: [ORG] }
    const merged = mergeStatements(null, [
      { query: "SELECT places.rows || '' AS rows" },
      { order: 'id DESC', query: "SELECT json_extract(place.value, '$.id') AS id, o.settings_json FROM json_each(places.rows) place JOIN organization o ON o.id = ?", params: [ORG] },
    ], [{ query: `places AS MATERIALIZED (${rowsJson(places)})`, params: places.params }], ['places'])
    const [set, part] = merged.read((await executeBatch(db, [merged.query]))[0]!)
    assert.deepEqual(JSON.parse((set!.results[0] as { rows: string }).rows), [
      { id: 'lake-site', title: 'lake-site' }, { id: 'cabin-site', title: 'cabin-site' }, { id: 'z-site', title: 'Alder' }])
    assert.deepEqual(part!.results, ['z-site', 'lake-site', 'cabin-site'].map(id => ({ id, settings_json: '{"a":[1,2]}' })))
  } finally {
    await runtime.dispose()
  }
})

test('a business’s site shows a guest the stay its signed link names, from any browser, and nothing else', { timeout: 120_000 }, async (context) => {
  const duringStay = Date.parse('2026-11-02T19:00:00.000Z')
  context.mock.timers.enable({ apis: ['Date'], now: duringStay })
  const { runtime, db, env: bindings } = await boot()
  try {
    const env = { ...bindings, ...JOB_ALERT_ENV, BETTER_AUTH_URL: 'https://org.proof.example', BETTER_AUTH_SECRET: 'local-stay-proof-secret-long-enough', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-stay-reply', STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
    // The guest's notices are written in the business's source language.
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const address = { regionCode: 'US', addressLines: ['12 Test Road', 'Apartment 4', 'East building'], languageCode: 'en', locality: 'Boulder', sublocality: 'North Boulder', administrativeArea: 'Colorado', postalCode: '80301' }
    const location = { address, latitude: 40.014984, longitude: -105.270546, maps_url: 'https://maps.google.com/?cid=123456' }
    assert.equal((await updateLocation(db, ORG, 'cabin-site', location, OWNER, env)).status, 200)
    const guide = { check_in_method: 'lockbox' as const, check_in_instructions: 'Use the garden lockbox.', wifi_network: 'Cabin guests', wifi_password: 'private-cabin-wifi', directions: 'Use the east entrance.', house_manual: 'Keep the gate closed.', checkout_instructions: [{ task: 'return_keys' as const, details: 'Leave keys in the box.' }] }
    await updateStayHome(env, db, manager, cabin.id, { ...guide, cancellation_policy: 'moderate', long_term_cancellation_policy: 'firm' })
    // A check-in photo is uploaded privately for the home, then named by the guide's save; nothing else of the business's can be named.
    const pixels = Uint8Array.from(await sharp({ create: { width: 4, height: 3, channels: 3, background: '#16a34a' } }).avif().toBuffer())
    const checkInPhoto = (productId: string, filename: string) => storePrivateHomePhoto(db, env, { purpose: 'check_in', organizationId: ORG, userId: OWNER, productId,
      file: async () => ({ buffer: pixels, contentType: 'image/avif', filename }) }).then(photo => photo.asset_id)
    const doorPhoto = await checkInPhoto(cabin.id, 'door.avif')
    const gatePhoto = await checkInPhoto(cabin.id, 'gate.avif')
    // Another home's own private check-in photo is not this home's to show.
    const lodge = await home(db, env, { name: 'Lodge', location: 'cabin-site' })
    const lodgePhoto = await checkInPhoto(lodge.id, 'lodge.avif')
    await assert.rejects(updateStayHome(env, db, manager, cabin.id, { check_in_photo_ids: [lodgePhoto] }), code('INVALID_DETAIL'))
    // A turnover checklist save clears its own pending uploads only: the check-in uploads are still this home's to save.
    await saveHomeChecklist(db, env, manager, cabin.id, { items: [], expected_revision: checklistRevision([]) })
    await updateStayHome(env, db, manager, cabin.id, { check_in_photo_ids: [doorPhoto, gatePhoto] })
    // A photo taken out of the guide leaves no private file behind.
    const gateKey = (await db.prepare('SELECT r2_key FROM media_assets WHERE id = ?').bind(gatePhoto).first<string>('r2_key'))!
    assert(await env.PRIVATE_MEDIA_BUCKET!.head(gateKey), 'the check-in photo was stored privately')
    await updateStayHome(env, db, manager, cabin.id, { check_in_photo_ids: [doorPhoto] })
    assert.equal(await db.prepare('SELECT status FROM media_assets WHERE id = ?').bind(gatePhoto).first<string>('status'), 'deleted')
    assert.equal(await env.PRIVATE_MEDIA_BUCKET!.head(gateKey), null)
    assert.deepEqual((await db.prepare('SELECT slot, public_url FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id WHERE mp.asset_id = ?').bind(doorPhoto).all()).results,
      [{ slot: 'check_in', public_url: null }])
    const signedDoor = (url: unknown) => typeof url === 'string' && url.includes(doorPhoto) && new URL(url).searchParams.size > 0
    await updateProduct(db, { env, organizationId: ORG, productId: cabin.id, actor: { actorId: OWNER }, patch: { details_mode: 'merge', details: { pets_allowed: false, stairs_required: true, stairs_required_details: 'Two steps at the entrance.' } } })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${OWNER}`, { updated_at: null, public_name: OWNER, public_approved: true })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    // The guest bought the stay on the site while the home was published.
    const signIn = async () => {
      const signed = await createAuth(env).api.signInAnonymous({ headers: new Headers(), returnHeaders: true })
      return { id: signed.response!.user.id, token: signed.headers.get('set-auth-token')!, cookie: signed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') }
    }
    const booker = await signIn()
    const otherGuest = await signIn()
    const linkGuest = await signIn()
    const stay = await buyStay(db, env, { id: 'site-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-01', checkOut: '2026-11-04', adults: 2,
      nightlyMinor: 15_000, currency: 'USD', buyerUserId: booker.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    const surchargedStay = await buyStay(db, env, { id: 'site-surcharged-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-05', checkOut: '2026-11-07', adults: 2,
      nightlyMinor: 15_000, surchargeMinor: 446, currency: 'USD', buyerUserId: otherGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    const strictStay = await buyStay(db, env, { id: 'site-strict-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-07', checkOut: '2026-11-09', adults: 2,
      nightlyMinor: 15_000, surchargeMinor: 300, cancellationPolicy: 'strict', currency: 'USD', buyerUserId: otherGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    const fullStay = await buyStay(db, env, { id: 'site-full-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-09', checkOut: '2026-11-11', adults: 2,
      nightlyMinor: 15_000, surchargeMinor: 300, cancellationPolicy: 'flexible', currency: 'USD', buyerUserId: otherGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    const splitStay = await buyStay(db, env, { id: 'site-split-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-11', checkOut: '2026-11-13', adults: 2,
      nightlyMinor: 15_000, capturedBaseMinor: 25_000, surchargeMinor: 250, currency: 'USD', buyerUserId: otherGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    await db.prepare(`INSERT INTO payments (id, organization_id, buyer_user_id, stripe_account_id, livemode, subject_type, subject_id, location_id,
      currency, amount, captured_amount, surcharge_amount, stripe_payment_intent_id, price_snapshot_json, created_at, updated_at)
      VALUES ('site-split-balance', ?, ?, 'acct_seller', 0, 'booking', ?, 'cabin-site', 'USD', 5000, 5050, 50, 'pi_site_split_balance', '{}', ?, ?)`)
      .bind(ORG, otherGuest.id, splitStay.id, new Date(Date.now() + 1).toISOString(), new Date(Date.now() + 1).toISOString()).run()
    const firstMonthStay = await buyStay(db, env, { id: 'site-first-month-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2026-11-15', checkOut: '2027-02-13', adults: 2,
      nightlyMinor: 1_000, capturedBaseMinor: 30_000, cancellationPolicy: 'long_term_firm', currency: 'USD', buyerUserId: otherGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    const linkedMonthStay = await buyStay(db, env, { id: 'site-linked-month-stay', organizationId: ORG, productId: cabin.id, locationId: 'cabin-site', timezone: 'America/Denver', checkIn: '2027-02-15', checkOut: '2027-05-16', adults: 2,
      nightlyMinor: 1_000, capturedBaseMinor: 30_000, cancellationPolicy: 'long_term_firm', currency: 'USD', buyerUserId: linkGuest.id, guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null } })
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: false, actor: { actorId: OWNER } })
    // The guest's stay is read by its activity ID: its conversation's, as the account reads it.
    const activityId = stay.conversation_id ?? stay.id
    // The link the confirmation email and the paid return carry, signed with the site's secret.
    const link = (await createReplayableReservationCancelToken(env.EMAIL_REPLY_SECRET, activityId)).token
    const otherLink = (await createReplayableReservationCancelToken(env.EMAIL_REPLY_SECRET, 'another-stay')).token
    const read = (organizationId: string, token?: string) => {
      const app = new H3()
      app.use((event) => { event.context.organizationId = organizationId })
      app.get('/api/public/guest-stays/:activity_id', guestStayRoute)
      return app.request(Object.assign(new Request(`https://org.proof.example/api/public/guest-stays/${activityId}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    }
    const accountRead = (cookie?: string, bookingId = stay.id) => {
      const app = new H3()
      app.get('/api/account/bookings/:booking_id', accountStayRoute)
      return app.request(Object.assign(new Request(`https://proof.example/api/account/bookings/${bookingId}`, { headers: cookie ? { cookie } : {} }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    }

    // No session is sent: the link alone opens the stay, as from the email on another device.
    const own = await read(ORG, link)
    assert.equal(own.status, 200)
    assert.equal(own.headers.get('cache-control'), 'private, no-store')
    const body = await own.json() as GuestStay & { manage_url: string }
    const { location: guestLocation, arrival_guide: arrivalGuide, house_rules: rules, safety, ...guestHome } = body.home
    assert.deepEqual({ organization_id: body.organization_id, id: body.stay.id, email: body.stay.guest_email, policy: body.stay.cancellation_policy, dates: [body.stay.check_in_date, body.stay.check_out_date], home: guestHome, cancellation: body.cancellation },
      { organization_id: ORG, id: stay.id, email: 'ana@example.com', policy: 'moderate', dates: ['2026-11-01', '2026-11-04'], home: { name: 'Cabin', organization_name: 'Org', check_in_time: '16:00', check_in_end_time: null, check_out_time: '10:00', photo_urls: Array.from({ length: 5 }, (_, index) => `https://media.example.test/${cabin.id}-photo-${index}.jpg`), listing: null, contact_phone: null, host: { name: OWNER, photo_url: null, bio: null }, co_hosts: [] },
        cancellation: { policy: 'moderate', paid_minor: 45_000, refund_minor: 7_500, currency: 'USD' } })
    assert.equal(body.manage_url, `https://proof.example/dashboard/account/messages/${activityId}/reservation`)
    const { check_in_photo_urls: doorUrls, ...arrival } = arrivalGuide!
    assert.deepEqual(arrival, { product_id: cabin.id, ...guide })
    assert.equal(doorUrls.length, 1)
    assert(signedDoor(doorUrls[0]), `${doorUrls[0]} is not a signed link to the check-in photo`)
    const midStay = await listAgenda(db, { buyerUserId: booker.id }, { from: '2026-11-02', to: '2026-11-02', kinds: ['stay'] })
    assert.deepEqual(midStay.items.map(item => ({ kind: item.kind, title: item.title, requestId: item.conversation_id, to: item.to, startsAt: item.starts_at, endsAt: item.ends_at })), [
      { kind: 'stay', title: 'Cabin', requestId: activityId, to: `/dashboard/account/messages/${activityId}`, startsAt: '2026-11-01T23:00:00.000Z', endsAt: '2026-11-04T17:00:00.000Z' },
    ])
    // Mid-stay, the guest's Today holds the stay; Upcoming holds only days after today, so not the stay that began before it.
    assert.deepEqual((await accountToday(db, booker.id, 'today', new Date('2026-11-02T19:00:00.000Z'))).cards.map(card => card.to), [`/dashboard/account/messages/${activityId}`])
    assert.deepEqual((await accountToday(db, booker.id, 'upcoming', new Date('2026-11-02T19:00:00.000Z'))).cards.map(card => card.to), [])
    assert.deepEqual((await accountToday(db, booker.id, 'upcoming', new Date('2026-10-30T19:00:00.000Z'))).cards.map(card => card.to), [`/dashboard/account/messages/${activityId}`])
    assert.deepEqual((await listAgenda(db, { buyerUserId: otherGuest.id }, { from: '2026-11-02', to: '2026-11-02', kinds: ['stay'] })).items, [])

    assert.deepEqual(rules, ['No pets'])
    assert.deepEqual(safety, ['Guests must climb stairs\nTwo steps at the entrance.', 'Carbon monoxide alarm not reported', 'Smoke alarm not reported'])
    assert(guestLocation?.maps_url)
    assert.deepEqual({ address: guestLocation.address, latitude: guestLocation.latitude, longitude: guestLocation.longitude }, { address, latitude: 40.014984, longitude: -105.270546 })
    assert.equal(new URL(guestLocation.maps_url).origin, 'https://maps.google.com')
    assert.equal(new URL(guestLocation.maps_url).searchParams.get('q'), '40.014984,-105.270546')
    assert.equal(new URL(guestLocation.maps_url).searchParams.has('cid'), false)
    assert.deepEqual({ status: body.stay.status, payment: body.stay.payment_status, paid: body.stay.paid_minor }, { status: 'confirmed', payment: 'paid', paid: 45_000 })
    const account = await accountRead(booker.cookie)
    assert.equal(account.status, 200)
    assert.equal(account.headers.get('cache-control'), 'private, no-store')
    const accountBooking = await account.json() as GuestStayAccount
    assert.equal(accountBooking.booking.booking_id, stay.id)
    assert.deepEqual(accountBooking.booking.available_actions, ['request_change', 'cancel'])
    assert.deepEqual(accountBooking.home.location, guestLocation)
    assert.equal((await accountRead(otherGuest.cookie)).status, 404)
    assert.equal((await accountRead()).status, 401)
    // The guest reads what moved, never the business's reference or note on it; the business still does.
    const receipt = { amount_minor: 50_000, method: 'cash', paid_on: '2026-11-02', reference: 'host-reference', note: 'host-note' } as const
    const depositor = { organizationId: ORG, actorId: OWNER }
    const { entry: heldEntry } = await recordDepositEntry(db, env, depositor, stay.id, { ...receipt, kind: 'received', idempotency_key: 'noted-deposit' })
    const { payment: cash } = await recordStayPayment(db, env, manager, stay.id, { ...receipt, idempotency_key: 'noted-payment' })
    for (const response of [await read(ORG, link), await accountRead(booker.cookie)]) {
      assert.equal(response.status, 200)
      const answer = await response.json() as GuestStay | GuestStayAccount
      const { deposit, payments } = 'booking' in answer ? answer.booking : answer.stay
      assert.deepEqual([deposit?.held_minor, deposit?.entries.map(entry => [entry.kind, entry.amount_minor, entry.paid_on])], [50_000, [['received', 50_000, '2026-11-02']]])
      assert.deepEqual(payments.map(entry => [entry.amount_minor, entry.paid_on]), [[50_000, '2026-11-02']])
      assert.doesNotMatch(JSON.stringify(answer), /host-reference|host-note/)
    }
    const hostDeposit = (await readBookingAgreement(env, { id: activityId, organization_id: ORG, booking_id: stay.id, kind: 'booking' }, { userId: OWNER, verifiedEmail: null, canManage: true, guest: false }, { userId: OWNER, name: OWNER, email: 'owner@lease.fixture' })).deposit
    for (const [entry] of [hostDeposit!.entries, (await getStay(db, manager, stay.id)).payments]) assert.deepEqual([entry!.reference, entry!.note], ['host-reference', 'host-note'])
    await deleteDepositEntry(db, env, depositor, stay.id, heldEntry.id)
    await deleteStayPayment(db, env, manager, stay.id, cash.id)
    // Better Auth owns the guest's portrait: the host reads it through the account the stay belongs to.
    assert.equal((await getStay(db, manager, stay.id)).guest_image_url, null)
    const portraitUrl = 'https://proof.example/platform/blawby-180.png'
    await createAuth(env).api.updateUser({ headers: new Headers({ cookie: booker.cookie }), body: { image: portraitUrl } })
    assert.equal((await getStay(db, manager, stay.id)).guest_image_url, portraitUrl)
    assert.equal((await read('another-org', link)).status, 404)
    assert.equal((await read(ORG, otherLink)).status, 404)
    assert.equal((await read(ORG)).status, 401)
    // November checkout is 10 am in Denver (17:00 UTC): a past guest must
    // not keep reading this home's current access instructions or Wi-Fi.
    context.mock.timers.setTime(Date.parse('2026-11-04T16:59:59.000Z'))
    try {
      const beforeCheckout = await read(ORG, link)
      assert.equal(beforeCheckout.status, 200)
      const arriving = await beforeCheckout.json() as GuestStay
      const { check_in_photo_urls: arrivingDoor, ...arrivingGuide } = arriving.home.arrival_guide!
      assert.deepEqual(arrivingGuide, { product_id: cabin.id, ...guide })
      assert(arrivingDoor.length === 1 && signedDoor(arrivingDoor[0]))
      assert.deepEqual(arriving.stay.available_actions, ['request_change', 'cancel'])
      context.mock.timers.setTime(Date.parse('2026-11-04T17:00:00.000Z'))
      const afterCheckout = await read(ORG, link)
      assert.equal(afterCheckout.status, 200)
      const departed = await afterCheckout.json() as GuestStay
      assert.equal(departed.stay.status, 'confirmed')
      assert.deepEqual(departed.stay.available_actions, [])
      assert.equal(departed.home.arrival_guide, null)
      assert(!JSON.stringify(departed).includes(guide.wifi_password))
      assert(!JSON.stringify(departed).includes(guide.check_in_instructions))
    } finally { context.mock.timers.setTime(duringStay) }
    // Pending app records are not currently made by checkout, but stored
    // unconfirmed state must never disclose an exact location through either read.
    await db.prepare("UPDATE bookings SET status = 'pending' WHERE id = ?").bind(stay.id).run()
    for (const response of [await read(ORG, link), await accountRead(booker.cookie)]) {
      assert.equal(response.status, 200)
      const pending = await response.json() as GuestStay | GuestStayAccount
      assert.equal(('booking' in pending ? pending.booking : pending.stay).status, 'pending')
      assert.equal(pending.home.location, null)
      assert.equal(pending.home.arrival_guide, null)
      assert.deepEqual([pending.home.house_rules, pending.home.safety], [[], []])
      assert(!JSON.stringify(pending).includes(guide.wifi_password))
      for (const exact of [address.addressLines[0]!, String(location.latitude), String(location.longitude), location.maps_url]) assert(!JSON.stringify(pending).includes(exact))
    }
    await db.prepare("UPDATE bookings SET status = 'confirmed' WHERE id = ?").bind(stay.id).run()
    // The guest cancels: the moderate policy refunds what it allows through Stripe,
    // and the cancelled stay stops disclosing where it is on either read.
    const realFetch = globalThis.fetch
    let refunds = 0
    let nativeRefund: Record<string, unknown> | null = null
    context.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return realFetch(request, init)
      if (init?.method === 'GET' && url.pathname === `/v1/refunds/${nativeRefund?.id}`) {
        assert(nativeRefund)
        return Response.json(nativeRefund)
      }
      assert.equal(`${init?.method} ${url.pathname}`, 'POST /v1/refunds')
      refunds++
      const form = new URLSearchParams(String(init?.body))
      const held = await db.prepare('SELECT captured_amount - refunded_amount AS held FROM payments WHERE stripe_payment_intent_id = ?').bind(form.get('payment_intent')).first<number>('held')
      assert(held !== null)
      nativeRefund = { id: `re_site_stay_${refunds}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: Number(form.get('amount') ?? held), currency: 'usd', status: 'succeeded', payment_intent: form.get('payment_intent'), reason: form.get('reason'), metadata: { krabiclaw_refund_id: form.get('metadata[blawby_refund_id]') } }
      return Response.json(nativeRefund)
    })
    const accountCancel = (cookie: string, version: number, headers = { cookie, origin: 'https://proof.example' } as Record<string, string>, bookingId = stay.id) => {
      const app = new H3()
      app.post('/api/account/bookings/:booking_id/cancel', accountCancelRoute)
      const request = new Request(`https://proof.example/api/account/bookings/${bookingId}/cancel`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ version }),
      })
      const runtime = { name: 'cloudflare', cloudflare: { env: { ...env, STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } } }
      return app.request(Object.assign(request, { runtime }))
    }
    const bookingVersion = accountBooking.booking.version
    assert(booker.token)
    assert(otherGuest.token)
    assert.equal((await accountCancel(booker.cookie, bookingVersion, { cookie: booker.cookie, origin: 'https://other.example' })).status, 403)
    assert.equal((await accountCancel(booker.cookie, bookingVersion, { cookie: booker.cookie })).status, 403)
    assert.equal((await accountCancel(otherGuest.cookie, bookingVersion, { authorization: `Bearer ${otherGuest.token}` })).status, 404)
    assert.equal((await accountCancel(otherGuest.cookie, bookingVersion)).status, 404)
    assert.equal((await accountCancel(booker.cookie, bookingVersion + 1)).status, 409)
    const cancelledByBuyer = await accountCancel(booker.cookie, bookingVersion, { authorization: `Bearer ${booker.token}` })
    assert.equal(cancelledByBuyer.status, 200, await cancelledByBuyer.clone().text())
    const cancellation = { success: true, status: 'cancelled', kind: 'stay', refund_minor: 7_500 }
    assert.deepEqual(await cancelledByBuyer.json(), cancellation)
    assert.equal((await requirePayment(db, ORG, 'site-stay-payment')).refunded_amount, 7_500)
    await db.prepare("UPDATE product_booking_configs SET check_in_time=NULL WHERE product_id=?").bind(cabin.id).run()
    const replay = await accountCancel(booker.cookie, bookingVersion)
    assert.equal(replay.status, 200, await replay.clone().text())
    assert.deepEqual(await replay.json(), cancellation)
    assert.equal(refunds, 1, 'the retry uses the recorded refund after the home changes')
    await db.prepare("UPDATE product_booking_configs SET check_in_time='16:00' WHERE product_id=?").bind(cabin.id).run()
    const surchargedRead = await accountRead(otherGuest.cookie, surchargedStay.id)
    assert.equal(surchargedRead.status, 200, await surchargedRead.clone().text())
    const surcharged = await surchargedRead.json() as GuestStayAccount
    assert.deepEqual(surcharged.cancellation, { policy: 'moderate', paid_minor: 30_446, refund_minor: 7_612, currency: 'USD' })
    const otherGuestHeaders = { authorization: `Bearer ${otherGuest.token}` }
    const surchargedCancel = await accountCancel(otherGuest.cookie, surcharged.booking.version, otherGuestHeaders, surchargedStay.id)
    assert.equal(surchargedCancel.status, 200, await surchargedCancel.clone().text())
    assert.deepEqual(await surchargedCancel.json(), { ...cancellation, refund_minor: 7_612 })
    assert.equal((await requirePayment(db, ORG, 'site-surcharged-stay-payment')).refunded_amount, 7_612)
    const strictRead = await accountRead(otherGuest.cookie, strictStay.id)
    assert.equal(strictRead.status, 200, await strictRead.clone().text())
    const strict = await strictRead.json() as GuestStayAccount
    assert.deepEqual(strict.cancellation, { policy: 'strict', paid_minor: 30_300, refund_minor: 0, currency: 'USD' })
    const strictCancel = await accountCancel(otherGuest.cookie, strict.booking.version, otherGuestHeaders, strictStay.id)
    assert.equal(strictCancel.status, 200, await strictCancel.clone().text())
    assert.deepEqual(await strictCancel.json(), { ...cancellation, refund_minor: 0 })
    assert.equal(refunds, 2, 'the strict cancellation does not send the surcharge to Stripe as a refund')
    assert.equal((await requirePayment(db, ORG, 'site-strict-stay-payment')).refunded_amount, 0)

    // A monthly stay's cancellation that cannot stop its future charges is not saved: the same Cancel completes it.
    // Their checkouts froze monthly terms; Stripe holds each stay's later months as advancing invoices.
    const invoices = new Map<string, { id: string; status: 'draft' | 'open'; auto_advance: boolean; metadata: Record<string, string> }>()
    for (const [index, monthly] of [firstMonthStay, linkedMonthStay].entries()) {
      const payment = `${index ? 'site-linked-month-stay' : 'site-first-month-stay'}-payment`
      await db.prepare(`UPDATE payments SET price_snapshot_json = json_set(price_snapshot_json, '$.installments', json(?), '$.stay.timezone', 'America/Denver', '$.price.tax_behavior', 'unspecified', '$.automatic_tax', json('false')) WHERE id = ?`)
        .bind(JSON.stringify([{ period_start: '2026-11-15', period_end: '2026-12-15', amount_minor: 30_000 }, { period_start: '2026-12-15', period_end: '2027-01-14', amount_minor: 30_000 }]), payment).run()
      for (const status of ['draft', 'open'] as const) invoices.set(`in_${status}_${index}`, { id: `in_${status}_${index}`, status, auto_advance: true, metadata: { blawby_booking_id: monthly.id } })
    }
    await db.prepare("INSERT INTO stripe_connected_customers(user_id,stripe_account_id,livemode,stripe_customer_id,created_at) VALUES(?,'acct_seller',0,'cus_other',?),(?,'acct_seller',0,'cus_link',?)").bind(otherGuest.id, NOW, linkGuest.id, NOW).run()
    const stripeFetch = globalThis.fetch
    let stripeRefuses = true
    context.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com' || !url.pathname.startsWith('/v1/invoices')) return stripeFetch(request, init)
      if (stripeRefuses) return Response.json({ error: { type: 'invalid_request_error', message: 'Stripe refused' } }, { status: 400 })
      const [, , , id, action] = url.pathname.split('/')
      if (!id) return Response.json({ object: 'list', has_more: false, url: '/v1/invoices',
        data: [...invoices.values()].filter(invoice => invoice.status === url.searchParams.get('status') && invoice.id.endsWith(url.searchParams.get('customer') === 'cus_other' ? '_0' : '_1')) })
      assert(init?.method === 'DELETE' || action === 'void')
      invoices.delete(id)
      return Response.json({ id })
    })
    const linkedActivity = linkedMonthStay.conversation_id
    const linkedToken = (await createReplayableReservationCancelToken(env.EMAIL_REPLY_SECRET, linkedActivity)).token
    const linkCancel = () => {
      const app = new H3()
      app.use((event) => { event.context.organizationId = ORG })
      app.post('/api/public/booking-requests/:conversation_id/cancel', linkCancelRoute)
      const request = new Request(`https://org.proof.example/api/public/booking-requests/${linkedActivity}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${linkedToken}` } })
      return app.request(Object.assign(request, { runtime: { name: 'cloudflare', cloudflare: { env: { ...env, STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } } } }))
    }
    const monthly = await (await accountRead(otherGuest.cookie, firstMonthStay.id)).json() as GuestStayAccount
    const status = (id: string) => db.prepare('SELECT status FROM bookings WHERE id = ?').bind(id).first<string>('status')
    assert.equal((await accountCancel(otherGuest.cookie, monthly.booking.version, otherGuestHeaders, firstMonthStay.id)).status, 400)
    assert.equal((await linkCancel()).status, 400)
    assert.deepEqual([await status(firstMonthStay.id), await status(linkedMonthStay.id), invoices.size], ['confirmed', 'confirmed', 4])
    stripeRefuses = false
    const linked = await linkCancel()
    assert.equal(linked.status, 200, await linked.clone().text())
    assert.deepEqual([await status(linkedMonthStay.id), [...invoices.keys()].sort(), (await requirePayment(db, ORG, 'site-linked-month-stay-payment')).refunded_amount],
      ['cancelled', ['in_draft_0', 'in_open_0'], 30_000])

    for (const scenario of [
      { stay: fullStay, payment: 'site-full-stay-payment', policy: 'flexible', paid: 30_300, refund: 30_300 },
      { stay: firstMonthStay, payment: 'site-first-month-stay-payment', policy: 'long_term_firm', paid: 30_000, refund: 0 },
    ]) {
      const response = await accountRead(otherGuest.cookie, scenario.stay.id)
      assert.equal(response.status, 200, await response.clone().text())
      const booking = await response.json() as GuestStayAccount
      assert.deepEqual(booking.cancellation, { policy: scenario.policy, paid_minor: scenario.paid, refund_minor: scenario.refund, currency: 'USD' })
      const cancelled = await accountCancel(otherGuest.cookie, booking.booking.version, otherGuestHeaders, scenario.stay.id)
      assert.equal(cancelled.status, 200, await cancelled.clone().text())
      assert.deepEqual(await cancelled.json(), { ...cancellation, refund_minor: scenario.refund })
      assert.equal((await requirePayment(db, ORG, scenario.payment)).refunded_amount, scenario.refund)
    }
    assert.equal(refunds, 4, 'the amount held for the first month does not exceed the policy amount kept')
    assert.deepEqual([await status(firstMonthStay.id), invoices.size], ['cancelled', 0])

    context.mock.timers.setTime(Date.parse('2026-11-07T19:00:00.000Z'))
    const splitRead = await accountRead(otherGuest.cookie, splitStay.id)
    assert.equal(splitRead.status, 200, await splitRead.clone().text())
    const split = await splitRead.json() as GuestStayAccount
    assert.deepEqual(split.cancellation, { policy: 'moderate', paid_minor: 30_300, refund_minor: 7_575, currency: 'USD' })
    const splitCancel = await accountCancel(otherGuest.cookie, split.booking.version, otherGuestHeaders, splitStay.id)
    assert.equal(splitCancel.status, 200, await splitCancel.clone().text())
    assert.deepEqual(await splitCancel.json(), { ...cancellation, refund_minor: 7_575 })
    const splitPayments = await db.prepare('SELECT captured_amount, refunded_amount FROM payments WHERE organization_id = ? AND subject_id = ? ORDER BY created_at, id')
      .bind(ORG, splitStay.id).all()
    assert.deepEqual(splitPayments.results, [{ captured_amount: 25_250, refunded_amount: 2_525 }, { captured_amount: 5_050, refunded_amount: 5_050 }])
    assert.equal(refunds, 6)
    context.mock.timers.setTime(duringStay)
    for (const response of [await read(ORG, link), await accountRead(booker.cookie)]) {
      assert.equal(response.status, 200)
      const cancelled = await response.json() as GuestStay | GuestStayAccount
      assert.equal(('booking' in cancelled ? cancelled.booking : cancelled.stay).status, 'cancelled')
      assert.equal(cancelled.home.location, null)
      assert.equal(cancelled.home.arrival_guide, null)
      assert.deepEqual([cancelled.home.house_rules, cancelled.home.safety], [[], []])
      assert(!JSON.stringify(cancelled).includes(guide.wifi_password))
      for (const exact of [address.addressLines[0]!, String(location.latitude), String(location.longitude), location.maps_url]) assert(!JSON.stringify(cancelled).includes(exact))
    }
    // The link lasts as a booking's does: thirty days from when the stay was booked.
    await db.prepare("UPDATE bookings SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - 31 * 86_400_000).toISOString(), stay.id).run()
    assert.equal((await read(ORG, link)).status, 410)
  } finally {
    await runtime.dispose()
  }
})

test('migration 0017 copies existing workspace booking settings only into existing home configs', async () => {
  const { runtime, db } = await boot()
  try {
    const workspaces = [
      { id: 'instant', method: 'instant', homes: ['instant-one', 'instant-two'] },
      { id: 'review', method: 'review', homes: ['review-one', 'review-two'] },
      { id: 'absent', method: null, homes: ['absent-one'] },
      { id: 'missing-config', method: 'review', homes: ['unconfigured'] },
    ] as const
    await db.batch(workspaces.flatMap(({ id, method, homes }) => [
      db.prepare("INSERT INTO organization(id, name, slug, settings_json, default_currency, timezone) VALUES(?,?,?,?, 'USD', 'UTC')")
        .bind(id, id, id, JSON.stringify(method === null ? {} : { lodging_booking: { confirmation_mode: method } })),
      ...homes.flatMap(productId => [
        db.prepare("INSERT INTO products(id, organization_id, kind, name, slug, created_by, updated_by) VALUES(?,?,'stay',?,?,'fixture','fixture')")
          .bind(productId, id, productId, productId),
        ...(id === 'missing-config' ? [] : [db.prepare(`INSERT INTO product_booking_configs
          (product_id, organization_id, unit, default_capacity, min_nights, scheduling_mode, created_by, updated_by)
          VALUES(?,?,'nights',2,1,'business','fixture','fixture')`).bind(productId, id)]),
      ]),
    ]))
    const migration = await readFile(new URL('../../migrations/0017_stay_confirmation_mode.sql', import.meta.url), 'utf8')
    await db.prepare(migration).run()
    const { results } = await db.prepare(`SELECT p.id, cfg.confirmation_mode FROM products p
      LEFT JOIN product_booking_configs cfg ON cfg.organization_id = p.organization_id AND cfg.product_id = p.id
      ORDER BY p.id`).all()
    assert.deepEqual(results, [
      { id: 'absent-one', confirmation_mode: 'instant' },
      { id: 'instant-one', confirmation_mode: 'instant' },
      { id: 'instant-two', confirmation_mode: 'instant' },
      { id: 'review-one', confirmation_mode: 'review' },
      { id: 'review-two', confirmation_mode: 'review' },
      { id: 'unconfigured', confirmation_mode: null },
    ])
    const { results: stored } = await db.prepare("SELECT id, json_extract(settings_json, '$.lodging_booking.confirmation_mode') AS method FROM organization WHERE id IN ('instant','review','absent','missing-config') ORDER BY id").all()
    assert.deepEqual(stored, [
      { id: 'absent', method: null }, { id: 'instant', method: 'instant' }, { id: 'missing-config', method: 'review' }, { id: 'review', method: 'review' },
    ])
  } finally {
    await runtime.dispose()
  }
})

test('a stay request can be paid only after approval and Stripe confirms the same stay', { timeout: 120_000 }, async t => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const { runtime, db, env: bindings, queue } = await boot()
  try {
    const env = {
      ...bindings, ...JOB_ALERT_ENV, BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
      NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: 'https://sites.example', EMAIL_REPLY_SECRET: 'local-stay-reply',
      EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_live_local_boundary',
      STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_mock',
      STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION: 'pmc_parent',
    }
    await db.batch([
      db.prepare("UPDATE organization SET subdomain='demo' WHERE id=?").bind(ORG),
      db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG),
      db.prepare("INSERT INTO organization_domains(id,organization_id,domain,type,role,status) VALUES('stay-origin',?,'demo.sites.example','subdomain','canonical','active')").bind(ORG),
      db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('stay-plan','business',?,'active',1)").bind(ORG),
    ])
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const instant = await home(db, env, { name: 'Lake House', location: 'lake-site' })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${OWNER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { cancellation_policy: 'firm', long_term_cancellation_policy: 'firm' })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    const reserved = await reserveStripeConnectedAccount(db, { organizationId: ORG, livemode: false, feeMode: 'separate' })
    await projectStripeConnectedAccount(db, { reservationId: reserved.id, organizationId: ORG, stripeAccountId: 'acct_seller', country: 'US', livemode: false, cardPaymentsStatus: 'active', cardPaymentsResolutions: [], requirements: [], stripeRefreshedAt: new Date().toISOString() })
    const template = await saveMessageTemplate(db, env, manager, null, { title: 'Reservation received', body: 'Thanks for your reservation.', schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [cabin.id] } })

    const auth = createAuth(env)
    const buyer = 'previously-verified-stay-buyer'
    const password = 'CabinProof123!'
    const hashedPassword = await hashPassword(password)
    await db.batch([
      db.prepare('INSERT INTO user(id,name,email,emailVerified) VALUES(?,?,?,1)').bind(buyer, 'Ana', 'ana@example.com'),
      ...[buyer, OWNER].map(id => db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(id, id, id, hashedPassword)),
    ])
    const sessions = new Map<string, string>()
    const login = async (email: string) => {
      const signed = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
      const token = signed.headers.get('set-auth-token')
      assert(token)
      const cookie = signed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      sessions.set(cookie, token)
      return cookie
    }
    const [cookie, ownerCookie] = await Promise.all([login('ana@example.com'), login(`${OWNER}@example.test`)])
    const anonymous = await auth.api.signInAnonymous({ headers: new Headers(), returnHeaders: true })
    const siteCookie = anonymous.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const app = new H3()
    app.use(event => {
      event.context.organizationId = ORG
      event.context.tenantType = 'tenant'
      event.context.tenantHost = 'demo.sites.example'
    })
    app.post('/api/account/bookings/:booking_id/pay', accountPayRoute)
    app.get('/api/account/bookings/:booking_id', accountStayRoute)
    app.post('/api/account/bookings/:booking_id/cancel', accountCancelRoute)
    app.get('/api/dashboard/bookings/:booking_id', dashboardBookingDetailsRoute)
    app.patch('/api/dashboard/bookings/:booking_id', dashboardBookingPatchRoute)
    app.patch('/api/editor/organizations/:organization_id/products/:product_id', productPatchRoute)
    app.patch('/api/dashboard/settings', settingsPatchRoute)
    app.get('/api/dashboard/catalog', dashboardCatalogRoute)
    app.get('/api/public/products/:slug/availability', publicAvailabilityRoute)
    app.get('/api/public/products/:slug/quote', publicQuoteRoute)
    app.post('/api/public/products/:slug/book', publicBookingRoute)
    app.get('/api/public/payments/:payment_id', paymentHandoffRoute)
    app.post('/api/public/payments/:payment_id/review', paymentReviewRoute)
    app.post('/api/public/payments/:payment_id/confirm', paymentConfirmRoute)
    app.post('/api/public/payments/:payment_id/return', paymentReturnRoute)
    const runtimeContext = { name: 'cloudflare', cloudflare: { env } }
    const call = (path: string, body?: Record<string, unknown>, session = cookie, method = body === undefined ? 'GET' : 'POST', native = false) => app.request(Object.assign(new Request(`https://proof.example${path}`, {
      method,
      headers: { ...(native ? { authorization: `Bearer ${sessions.get(session)}` } : { cookie: session, origin: 'https://proof.example' }), 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { runtime: runtimeContext }))

    const listing = (screen: string) => call('/api/dashboard/catalog?' + new URLSearchParams({
      org: ORG, document: 'true', view: 'listing', product_id: cabin.id, screen,
    }), undefined, ownerCookie, 'GET', true)
    const booking = await listing('booking')
    assert.equal(booking.status, 200, await booking.clone().text())
    const bookingForm = catalogScreenDocumentSchema.parse(await booking.json())
    assert.equal(bookingForm.fields.find(field => field.key === 'stay.confirmation_mode')?.value, 'instant')
    const saveMode = (form: typeof bookingForm) => {
      if (form.commit?.kind !== 'submit_request') throw new Error('The booking settings editor cannot save')
      const modeBody = catalogRequestBody(form.commit.base, form.fields,
        [{ key: 'stay.confirmation_mode', value: 'review' }], { 'stay.confirmation_mode': 'review' })
      return call(form.commit.path, modeBody, ownerCookie, 'PATCH', true)
    }
    const refusedMode = await saveMode(bookingForm)
    assert.equal(refusedMode.status, 403, await refusedMode.clone().text())
    assert.equal((await refusedMode.json()).data.code, 'DEMO_ORGANIZATION_READ_ONLY')
    assert.equal((await getProduct(db, ORG, cabin.id)).stay?.confirmation_mode, 'instant')
    const membership = await resolveMembership(env, { organizationId: ORG, userId: OWNER })
    assert(membership)
    const organization: McpOrganizationContext = { env, db, organizationId: ORG, subdomain: 'demo', userId: OWNER, isPlatformAdmin: false, scopes: ['tenant'], role: membership.role, membership }
    await assert.rejects(handleProductsTools({ organization, toolName: 'create_product', args: { kind: 'stay', name: 'Demo listing', idempotency_key: 'demo-home', stay: { location_id: 'cabin-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 2, min_nights: 1, confirmation_mode: 'review' } } }), code('DEMO_ORGANIZATION_READ_ONLY'))
    assert.equal(await db.prepare("SELECT count(*) FROM products WHERE organization_id = ? AND name = 'Demo listing'").bind(ORG).first<number>('count(*)'), 0)
    await assert.rejects(handleProductsTools({ organization, toolName: 'update_product', args: { product_id: cabin.id, stay: { confirmation_mode: 'review' } } }), code('DEMO_ORGANIZATION_READ_ONLY'))
    assert.equal((await getProduct(db, ORG, cabin.id)).stay?.confirmation_mode, 'instant')
    const saveWorkspaceMode = (confirmation_mode: string, extra: Record<string, unknown> = {}) => call('/api/dashboard/settings?org=org', {
      lodging_booking: { confirmation_mode }, ...extra,
    }, ownerCookie, 'PATCH', true)
    const refusedWorkspaceMode = await saveWorkspaceMode('review')
    assert.equal(refusedWorkspaceMode.status, 403, await refusedWorkspaceMode.clone().text())
    assert.deepEqual(await refusedWorkspaceMode.json(), { error: 'Demo organization is read-only', code: 'DEMO_ORGANIZATION_READ_ONLY' })
    await db.prepare("UPDATE organization SET subdomain='org' WHERE id=?").bind(ORG).run()
    const settings = async () => loadSettingsPayload(db, env, ORG)
    assert.equal((await settings()).display.booking_summary, 'All homes use Instant Book')
    assert.equal((await settings()).lodging_booking?.confirmation_mode, 'instant')

    await db.prepare(`CREATE TRIGGER refuse_lake_method BEFORE UPDATE OF confirmation_mode ON product_booking_configs
      WHEN OLD.product_id = '${instant.id}' BEGIN SELECT RAISE(ABORT, 'test refuses the second home'); END`).run()
    const failedWorkspace = await saveWorkspaceMode('review', { brand_description: 'Must roll back' })
    assert.equal(failedWorkspace.status, 500, await failedWorkspace.clone().text())
    for (const product of [cabin, instant]) assert.equal((await getProduct(db, ORG, product.id)).stay?.confirmation_mode, 'instant')
    assert.equal((await settings()).brand_description, null)
    await db.prepare('DROP TRIGGER refuse_lake_method').run()

    await db.prepare(`CREATE TRIGGER add_home_on_workspace_update AFTER UPDATE OF brand_description ON organization
      BEGIN INSERT INTO products(id, organization_id, kind, name, slug, created_by, updated_by)
        VALUES('concurrent-home', NEW.id, 'stay', 'Concurrent home', 'concurrent-home', 'fixture', 'fixture'); END`).run()
    const changedWorkspace = await saveWorkspaceMode('review', { brand_description: 'Must also roll back' })
    assert.equal(changedWorkspace.status, 409, await changedWorkspace.clone().text())
    assert.equal((await changedWorkspace.json()).code, 'WORKSPACE_HOMES_CHANGED')
    assert.equal((await settings()).brand_description, null)
    assert.equal(await db.prepare("SELECT id FROM products WHERE id = 'concurrent-home'").first(), null)
    await db.prepare('DROP TRIGGER add_home_on_workspace_update').run()

    const savedWorkspace = await saveWorkspaceMode('review')
    assert.equal(savedWorkspace.status, 200, await savedWorkspace.clone().text())
    for (const product of [cabin, instant]) assert.equal((await getProduct(db, ORG, product.id)).stay?.confirmation_mode, 'review')
    assert.equal((await savedWorkspace.json()).settings.lodging_booking.confirmation_mode, 'review')
    const allReview = await settings()
    assert.equal(allReview.display.booking_summary, 'All homes require approval')
    assert.equal(allReview.lodging_booking?.confirmation_mode, 'review')
    assert.deepEqual(allReview.lodging_booking_choices?.map(choice => choice.value), ['instant', 'review'])
    const newHome = await home(db, env, { name: 'New Cottage', location: 'lake-site' })
    assert.equal((await getProduct(db, ORG, newHome.id)).stay?.confirmation_mode, 'instant')
    const mixed = await settings()
    assert.equal(mixed.display.booking_summary, 'Homes use both booking methods')
    assert.equal(mixed.lodging_booking?.confirmation_mode, 'review')
    const storedSettings = await db.prepare('SELECT settings_json FROM organization WHERE id = ?').bind(ORG).first<string>('settings_json')
    assert.equal(Object.hasOwn(JSON.parse(storedSettings!), 'lodging_booking'), false)
    const resetWorkspace = await saveWorkspaceMode('instant')
    assert.equal(resetWorkspace.status, 200, await resetWorkspace.clone().text())
    const staleMode = await saveMode(bookingForm)
    assert.equal(staleMode.status, 409, await staleMode.clone().text())
    assert.equal((await staleMode.json()).data.code, 'PRODUCT_UPDATE_CONFLICT')
    const latestBooking = await listing('booking')
    assert.equal(latestBooking.status, 200, await latestBooking.clone().text())
    const savedMode = await saveMode(catalogScreenDocumentSchema.parse(await latestBooking.json()))
    assert.equal(savedMode.status, 200, await savedMode.clone().text())
    assert.equal((await loadSettingsPayload(db, env, ORG)).display.booking_summary, 'Homes use both booking methods')
    await db.prepare("UPDATE organization SET subdomain='demo' WHERE id=?").bind(ORG).run()
    const [cabinMode, instantMode] = await Promise.all([readPublicStayHome(db, ORG, cabin.id), getProduct(db, ORG, instant.id)])
    assert.equal(cabinMode.confirmation_mode, 'review')
    assert.equal(instantMode.stay?.confirmation_mode, 'instant')

    await addHomePhotos(db, ORG, instant.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: instant.id, published: true, actor: { actorId: OWNER } })
    const rules = { default_max_nights: 28, booking_lead_time: 168, max_days_notice: 60 }
    const saveRules = async (productId: string, calendar_rules: Record<string, unknown>) => {
      const response = await call(`/api/editor/organizations/${ORG}/products/${productId}`, { stay: { calendar_rules } }, ownerCookie, 'PATCH', true)
      assert.equal(response.status, 200, await response.clone().text())
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now))
    const date = (offset: number) => addLocalDays(today, offset)
    const quote = (slug: string, from: number, to: number) => call(`/api/public/products/${slug}/quote?` + new URLSearchParams({
      check_in_date: date(from), check_out_date: date(to), adults: '2',
    }))
    const calendar = async (slug: string, from: number, to: number) => {
      const response = await call(`/api/public/products/${slug}/availability?from=${date(from)}&to=${date(to)}`)
      assert.equal(response.status, 200, await response.clone().text())
      return await response.json() as PublicStayCalendar
    }
    const submit = (slug: string, confirmation_mode: 'instant' | 'review', from: number, to: number, idempotency_key: string) =>
      call(`/api/public/products/${slug}/book`, { check_in_date: date(from), check_out_date: date(to), adults: 2, confirmation_mode,
        guest_name: 'Ana', guest_email: 'ana@example.com', guest_phone: '+12025550123', idempotency_key })
    const refusal = async (response: Response, expected: string) => {
      assert.equal(response.status, 422, await response.clone().text())
      assert.equal((await response.json()).data.code, expected)
    }
    const accepted = async (response: Response, nights: number, confirmation_mode?: 'instant' | 'review') => {
      assert.equal(response.status, 200, await response.clone().text())
      const { quote } = await response.json()
      assert.equal(quote.nights, nights)
      if (confirmation_mode) assert.equal(quote.confirmation_mode, confirmation_mode)
    }
    const cases = [
      { from: 10, to: 39, boundary: [10, 38], field: 'allow_rtb_above_max_nights', code: 'STAY_MAX_NIGHTS' },
      { from: 6, to: 8, boundary: [7, 9], field: 'allow_rtb_below_booking_lead_time', code: 'STAY_ADVANCE_NOTICE_REQUIRED' },
      { from: 61, to: 63, boundary: [60, 62], field: 'allow_rtb_beyond_max_days_notice', code: 'STAY_OUTSIDE_AVAILABILITY_WINDOW' },
    ] as const

    // Exactly 168 hours before day seven's check-in.
    t.mock.timers.setTime(localDateTimeToInstant(date(7), '16:00', 'America/Denver', 'earlier').getTime() - 168 * 3_600_000)
    await saveRules(cabin.id, rules)
    const hostCalendar = await readHomeCalendar(db, manager, { productId: cabin.id, from: date(60), to: date(62) })
    assert.deepEqual(hostCalendar.nights.map(({ available, closed }) => [available, closed]), [[true, false], [false, false]])
    await saveRules(instant.id, { ...rules, ...Object.fromEntries(cases.map(({ field }) => [field, true])) })
    // Requests for longer stays and inside the advance notice are offered on Instant Book too, as Airbnb's: a stay past either becomes a request the host approves,
    // one within both still books instantly, and the calendar, the quote and the booking write apply the same rule.
    for (const { from, to, boundary, field, code } of cases) {
      const requested = code !== 'STAY_OUTSIDE_AVAILABILITY_WINDOW'
      if (requested) {
        await accepted(await quote(instant.slug, from, to), to - from, 'review')
        const asInstant = await submit(instant.slug, 'instant', from, to, `instant-${code}`)
        assert.equal(asInstant.status, 409, await asInstant.clone().text())
        assert.equal((await asInstant.json()).data.code, 'STAY_BOOKING_MODE_CHANGED')
      } else {
        await refusal(await quote(instant.slug, from, to), code)
        await refusal(await submit(instant.slug, 'instant', from, to, `instant-${code}`), code)
      }
      await accepted(await quote(instant.slug, ...boundary), boundary[1] - boundary[0], 'instant')
      const first = (await calendar(instant.slug, from, to)).nights[0]
      assert.equal(first?.closed_to_arrival, !requested)
      assert.equal(first?.arrival_refusal, requested ? undefined : code)
      // The Instant Book home takes requests for longer stays throughout: no night of it has a maximum a guest is refused at.
      assert.equal(first?.max_stay, null)
      assert.equal((await calendar(instant.slug, ...boundary)).nights[0]?.closed_to_arrival, false)
      await refusal(await quote(cabin.slug, from, to), code)
      await refusal(await submit(cabin.slug, 'review', from, to, code), code)
      await saveRules(cabin.id, { ...rules, [field]: true })
      await accepted(await quote(cabin.slug, from, to), to - from, 'review')
      const allowed = (await calendar(cabin.slug, from, to)).nights[0]
      assert.equal(allowed?.closed_to_arrival, false)
      assert.equal(allowed?.available, true)
      assert.equal(allowed?.max_stay, field === 'allow_rtb_above_max_nights' ? null : 28)
      await saveRules(cabin.id, rules)
    }
    const windowCode = 'STAY_OUTSIDE_AVAILABILITY_WINDOW'
    for (const [product, method] of [[instant, 'instant'], [cabin, 'review']] as const) {
      const boundary = await quote(product.slug, 60, 62)
      assert.equal(boundary.status, 200, await boundary.clone().text())
      assert.partialDeepStrictEqual((await boundary.json()).quote, {
        check_in_date: date(60), check_out_date: date(62), confirmation_mode: method, nights: 2,
        nightly: [60, 61].map(day => ({ date: date(day), price_minor: 15_000 })),
      })
      for (const response of [await quote(product.slug, 61, 63), await submit(product.slug, method, 61, 63, `past-window-${method}`)]) {
        assert.equal(response.status, 422, await response.clone().text())
        assert.deepEqual((await response.json()).data, { code: windowCode, field: 'check_in_date' })
      }
      const windowNights = await calendar(product.slug, 60, 62)
      assert.deepEqual(windowNights.nights.map(({ date, available, closed_to_arrival, closed_to_departure, arrival_refusal }) =>
        [date, available, closed_to_arrival, closed_to_departure, arrival_refusal]), [
        [date(60), true, false, false, undefined],
        [date(61), true, true, false, windowCode],
        [date(62), true, true, false, windowCode],
      ])
    }
    await saveRules(cabin.id, { ...rules, max_days_notice: 0, allow_rtb_beyond_max_days_notice: true })
    await refusal(await quote(cabin.slug, 60, 62), windowCode)
    await refusal(await submit(cabin.slug, 'review', 60, 62, 'closed-window'), windowCode)
    assert.partialDeepStrictEqual((await calendar(cabin.slug, 60, 62)).nights[0], {
      date: date(60), available: false, closed_to_arrival: true, arrival_refusal: windowCode,
    })
    // One millisecond later day seven is inside the notice: a request while the home takes them, and refused at the quote and the booking write once it does not.
    t.mock.timers.setTime(Date.now() + 1)
    await accepted(await quote(instant.slug, 7, 9), 2, 'review')
    await saveRules(instant.id, rules)
    await refusal(await quote(instant.slug, 5, 7), 'STAY_ADVANCE_NOTICE_REQUIRED')
    for (const method of ['instant', 'review'] as const) await refusal(await submit(instant.slug, method, 5, 7, `instant-notice-${method}`), 'STAY_ADVANCE_NOTICE_REQUIRED')
    // Inside a same-day cutoff an arrival is a request while the home takes them, and refused once it does not.
    const beforeArrival = Date.now()
    t.mock.timers.setTime(localDateTimeToInstant(date(0), '16:00', 'America/Denver', 'earlier').getTime() + 1)
    t.mock.timers.setTime(Date.now() - 3_600_000)
    await saveRules(instant.id, { booking_lead_time: 2, allow_rtb_below_booking_lead_time: true })
    await accepted(await quote(instant.slug, 0, 2), 2, 'review')
    assert.equal((await calendar(instant.slug, 0, 2)).nights[0]?.closed_to_arrival, false)
    await saveRules(instant.id, { booking_lead_time: 2, allow_rtb_below_booking_lead_time: false })
    await refusal(await quote(instant.slug, 0, 2), 'STAY_ADVANCE_NOTICE_REQUIRED')
    await refusal(await submit(instant.slug, 'instant', 0, 2, 'instant-cutoff-refused'), 'STAY_ADVANCE_NOTICE_REQUIRED')
    assert.equal((await calendar(instant.slug, 0, 2)).nights[0]?.closed_to_arrival, true)
    // Once its check-in time has passed the arrival is refused whether or not the home takes requests.
    t.mock.timers.setTime(Date.now() + 3_600_000)
    for (const [calendar_rules, expected] of [[{ ...rules, allow_rtb_below_booking_lead_time: true }, 'STAY_REQUEST_CHECK_IN_PASSED'], [rules, 'STAY_ADVANCE_NOTICE_REQUIRED'], [{ booking_lead_time: 2, allow_rtb_below_booking_lead_time: true }, 'STAY_REQUEST_CHECK_IN_PASSED']] as const) {
      await saveRules(instant.id, calendar_rules)
      for (const response of [await quote(instant.slug, 0, 2), await submit(instant.slug, 'review', 0, 2, `instant-passed-${calendar_rules.booking_lead_time}-${expected}`)]) {
        assert.equal(response.status, expected === 'STAY_REQUEST_CHECK_IN_PASSED' ? 409 : 422, await response.clone().text())
        assert.equal((await response.json()).data.code, expected)
      }
      assert.equal((await calendar(instant.slug, 0, 2)).nights[0]?.closed_to_arrival, true)
    }
    // With no cutoff, an Instant Book home still sells tonight.
    await saveRules(instant.id, { booking_lead_time: 0, allow_rtb_below_booking_lead_time: true })
    await accepted(await quote(instant.slug, 0, 2), 2, 'instant')
    assert.equal((await calendar(instant.slug, 0, 2)).nights[0]?.closed_to_arrival, false)
    t.mock.timers.setTime(beforeArrival)
    await saveRules(cabin.id, { default_max_nights: 27, allow_rtb_above_max_nights: true })
    await refusal(await quote(cabin.slug, 10, 38), 'STAY_MAX_NIGHTS')
    // An Instant Book home that does not take requests for longer stays refuses one, at the quote and the booking write.
    await saveRules(instant.id, { ...rules, allow_rtb_above_max_nights: false })
    await refusal(await quote(instant.slug, 10, 39), 'STAY_MAX_NIGHTS')
    await refusal(await submit(instant.slug, 'instant', 10, 39, 'instant-longer-refused'), 'STAY_MAX_NIGHTS')
    assert.equal((await calendar(instant.slug, 10, 39)).nights[0]?.max_stay, 28)
    await saveRules(cabin.id, rules)
    await saveRules(instant.id, { turnover_days: 2 })
    await createStay(db, env, manager, { product_id: instant.id, idempotency_key: 'preparation-stay', check_in_date: date(20), check_out_date: date(22), ...guest })
    const preparation = await calendar(instant.slug, 16, 26)
    assert.deepEqual(preparation.nights.filter(night => night.preparation).map(night => night.date), [18, 19, 22, 23].map(date))
    for (const [from, to] of [[17, 19], [23, 25]] as const) {
      await refusal(await quote(instant.slug, from, to), 'STAY_PREPARATION_TIME')
      await refusal(await submit(instant.slug, 'instant', from, to, `preparation-${from}`), 'STAY_PREPARATION_TIME')
    }
    await accepted(await quote(instant.slug, 16, 18), 2)
    await accepted(await quote(instant.slug, 24, 26), 2)
    await saveRules(instant.id, { turnover_days: 70 })
    assert.deepEqual((await calendar(instant.slug, 90, 94)).nights.filter(night => night.preparation).map(night => night.date), [90, 91].map(date))
    await refusal(await quote(instant.slug, 91, 93), 'STAY_PREPARATION_TIME')
    await accepted(await quote(instant.slug, 92, 94), 2)
    await saveRules(instant.id, { turnover_days: 2 })
    t.mock.timers.setTime(now)

    const subtotal = 30_000
    const expected = 31_000
    const paymentIntentId = 'pi_approved_stay'
    const charge = { id: 'ch_approved_stay', object: 'charge', livemode: false, amount: expected, amount_captured: 0, currency: 'usd',
      created: Math.floor(Date.now() / 1000), payment_intent: paymentIntentId, payment_method: 'pm_card', receipt_url: 'https://pay.stripe.com/receipts/stay',
      billing_details: { email: 'ana@example.com' } }
    const paymentIntent = { id: paymentIntentId, object: 'payment_intent', livemode: false, currency: 'usd', amount: subtotal,
      amount_received: 0, status: 'requires_payment_method', client_secret: 'pi_approved_stay_secret', customer: null, payment_method_types: ['card'],
      application_fee_amount: null, latest_charge: null as typeof charge | null, payment_method: null as string | null,
      last_payment_error: null as { type: string; code: string; message: string } | null,
      hooks: { inputs: { tax: { calculation: null as string | null } } },
      metadata: { blawby_payment_id: '' } }
    let bookingId = ''
    let activity = ''
    let approvedPayUrl = ''
    let intentCount = 0
    let rejections = 0
    let declines = 0
    let captures = 0
    let readinessChecks = 0
    let releaseConcurrentReadiness!: () => void
    const concurrentReadiness = new Promise<void>(resolve => { releaseConcurrentReadiness = resolve })
    const { promise: competingMethodRequested, resolve: methodRequested } = Promise.withResolvers<undefined>()
    const { promise: allowCompetingMethod, resolve: releaseCompetingMethod } = Promise.withResolvers<undefined>()
    const nativeFetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return nativeFetch(request, init)
      if (url.pathname === '/v2/core/accounts/acct_seller') return Response.json({
        id: 'acct_seller', livemode: false, dashboard: 'express', identity: { country: 'US' },
        defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'stripe' } },
        configuration: { merchant: { capabilities: { card_payments: { status: 'active', status_details: [] } } } }, requirements: { entries: [] },
      })
      if (url.pathname === '/v1/payment_method_configurations') {
        if (++readinessChecks === 2) releaseConcurrentReadiness()
        await concurrentReadiness
        return Response.json({ data: [{ id: 'pmc_child', parent: 'pmc_parent', active: true }], has_more: false })
      }
      assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
      if (url.pathname === '/v1/tax/settings') return Response.json({ status: 'active' })
      if (url.pathname === '/v1/tax/registrations') return Response.json({ data: [{ id: 'taxreg_stay' }] })
      if (url.pathname === '/v1/tax/calculations') {
        const other = new URLSearchParams(String(init?.body)).get('customer_details[address][postal_code]') === '94016'
        const tax = other ? 2_000 : 1_000
        return Response.json({ id: other ? 'taxcalc_other' : 'taxcalc_reviewed', amount_total: subtotal + tax, tax_amount_exclusive: tax, tax_amount_inclusive: 0 })
      }
      if (url.pathname === '/v1/tax/calculations/taxcalc_reviewed') return Response.json({ tax_amount_exclusive: 1_000, tax_amount_inclusive: 0 })
      if (url.pathname === '/v1/payment_intents') {
        assert.equal(init?.method, 'POST')
        const params = new URLSearchParams(String(init?.body))
        assert.equal(params.get('amount'), String(subtotal))
        assert.equal(params.has('metadata[krabiclaw_payment_id]'), false)
        paymentIntent.metadata.blawby_payment_id = params.get('metadata[blawby_payment_id]')!
        intentCount++
      } else if (url.pathname === '/v1/customers' && init?.method === 'POST') {
        assert.equal(new URLSearchParams(String(init.body)).get('email'), 'ana@example.com')
        return Response.json({ id: 'cus_approved_stay' })
      } else if (url.pathname === '/v1/customers/cus_approved_stay/payment_methods') {
        return Response.json({ data: [], has_more: false })
      } else if (url.pathname.startsWith('/v1/payment_methods/')) {
        const id = url.pathname.split('/').at(-1)
        const other = id === 'pm_other'
        if (other) {
          methodRequested(undefined)
          await allowCompetingMethod
        }
        return Response.json({ id, type: 'card', card: { brand: 'visa', last4: '4242' }, billing_details: { address: { country: 'US', postal_code: other ? '94016' : '98104' } } })
      } else if (url.pathname === '/v1/charges/ch_approved_stay') {
        return Response.json(charge)
      } else if (url.pathname === '/v1/payment_intents/pi_approved_stay' && init?.method === 'POST') {
        const params = new URLSearchParams(String(init.body))
        paymentIntent.payment_method = params.get('payment_method')
        paymentIntent.amount = Number(params.get('amount'))
        paymentIntent.hooks.inputs.tax.calculation = params.get('hooks[inputs][tax][calculation]')
        paymentIntent.status = 'requires_confirmation'
        paymentIntent.last_payment_error = null
      } else if (url.pathname.endsWith('/confirm')) {
        if (rejections++ === 0) return Response.json({ error: { type: 'invalid_request_error', code: 'parameter_invalid_integer', param: 'amount_to_confirm', message: 'Invalid amount.' } }, { status: 400 })
        if (paymentIntent.payment_method === 'pm_declined') {
          if (++declines === 1) {
            const waiting = await call(`${paymentPath}?claim=${claim}`)
            assert.equal(waiting.status, 200, await waiting.clone().text())
            assert.equal((await waiting.json()).state, 'processing')
            const pendingReturn = await call(`${paymentPath}/return`, { claim })
            assert.equal(pendingReturn.status, 200, await pendingReturn.clone().text())
            assert.deepEqual(await pendingReturn.json(), { state: 'processing' })
            const concurrent = await call(`${paymentPath}/confirm`, { claim, payment_method_id: 'pm_declined', total: expected })
            assert.equal(concurrent.status, 409, await concurrent.clone().text())
            assert.equal((await concurrent.json()).data?.code, 'payment_in_progress')
          }
          const decline = { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' }
          paymentIntent.status = 'requires_payment_method'
          paymentIntent.last_payment_error = decline
          return Response.json({ error: { ...decline, payment_intent: paymentIntent } }, { status: 402 })
        }
        releaseCompetingMethod(undefined)
        const competing = await competingReview
        assert.equal(competing.status, 409, await competing.clone().text())
        assert.equal((await competing.json()).data.code, 'payment_in_progress')
        assert.deepEqual([paymentIntent.payment_method, paymentIntent.amount, paymentIntent.hooks.inputs.tax.calculation], ['pm_other', 32_000, 'taxcalc_other'])
        const params = new URLSearchParams(String(init?.body))
        paymentIntent.payment_method = params.get('payment_method') ?? paymentIntent.payment_method
        paymentIntent.amount = Number(params.get('amount_to_confirm') ?? paymentIntent.amount)
        paymentIntent.hooks.inputs.tax.calculation = params.get('hooks[inputs][tax][calculation]') ?? paymentIntent.hooks.inputs.tax.calculation
        assert.deepEqual([paymentIntent.payment_method, paymentIntent.amount, paymentIntent.hooks.inputs.tax.calculation], ['pm_card', expected, 'taxcalc_reviewed'])
        // Authorization started before the deadline, so its in-flight checkout stays accessible.
        t.mock.timers.setTime(now + 86_400_001)
        const resumed = await call(`/api/account/bookings/${bookingId}/pay`, {})
        assert.equal(resumed.status, 200, await resumed.clone().text())
        assert.deepEqual(await resumed.json(), { pay_url: approvedPayUrl })
        assert.equal(intentCount, 1)
        const activityRead = await call(`/api/account/bookings/${activity}?lookup=conversation`)
        assert.equal(activityRead.status, 200, await activityRead.clone().text())
        const paying = await activityRead.json() as GuestStayAccount
        assert.equal(paying.booking.status, 'pending')
        assert.equal(paying.payment_processing, true)
        assert.deepEqual(paying.booking.available_actions, ['view_payment'])
        assert.deepEqual(requestActions(await getThreadOperationalRecord(db, activity), new Date().toISOString()), [])
        const withdraw = await call(`/api/account/bookings/${bookingId}/cancel`, { version: paying.booking.version })
        assert.equal(withdraw.status, 409)
        paymentIntent.latest_charge = charge
        paymentIntent.status = 'requires_capture'
      } else if (url.pathname.endsWith('/capture')) {
        assert.equal(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(bookingId).first('status'), 'confirmed')
        assert.deepEqual(await db.prepare('SELECT subject_id,captured_amount FROM payments WHERE id=?').bind(paymentIntent.metadata.blawby_payment_id).first(),
          { subject_id: bookingId, captured_amount: 0 })
        paymentIntent.amount_received = expected
        charge.amount_captured = expected
        paymentIntent.status = 'succeeded'
        captures++
      } else {
        assert.equal(url.pathname, '/v1/payment_intents/pi_approved_stay')
        assert.equal(init?.method, 'GET')
      }
      return Response.json(paymentIntent)
    })

    const requestBody = {
      guest_name: 'Ana', guest_email: 'ana@example.com', guest_phone: '+12025550123', check_in_date: date(60), check_out_date: date(62),
      adults: 2, idempotency_key: 'stay-request', confirmation_mode: 'review',
    }
    const submitStayRequest = (session: string, body = requestBody) => createProductBooking(new H3Event(Object.assign(new Request('https://proof.example/api/public/stays/cabin/bookings', {
      headers: { cookie: session, 'cf-connecting-ip': '192.0.2.1' },
    }), { runtime: runtimeContext })), { organizationId: ORG, slug: cabin.slug, body })
    const concurrent = await Promise.all([submitStayRequest(siteCookie), submitStayRequest(siteCookie)])
    const [initial, duplicate] = concurrent.sort((left, right) => right.status - left.status)
    assert(initial && duplicate)
    assert.equal(initial.status, 201, JSON.stringify(initial.body))
    assert.equal(initial.body.status, 'pending')
    assert.equal(initial.body.request_status, 'awaiting_approval')
    assert.deepEqual(duplicate, { status: 200, body: { ...initial.body, replayed: true } })
    bookingId = initial.body.booking_id as string
    activity = initial.body.conversation_id as string
    const payPath = `/api/account/bookings/${bookingId}/pay`
    const scheduledReservationMessage = () => db.prepare('SELECT status, due_at FROM scheduled_guest_messages WHERE booking_id=? AND template_id=?').bind(bookingId, template.id).first()
    const read = async () => {
      const response = await call(`/api/account/bookings/${activity}?lookup=conversation`)
      assert.equal(response.status, 200, await response.clone().text())
      return await response.json() as GuestStayAccount
    }

    assert.equal(await db.prepare('SELECT user_id FROM bookings WHERE id=?').bind(bookingId).first('user_id'), anonymous.response!.user.id)
    const awaitingApproval = await read()
    assert.partialDeepStrictEqual(awaitingApproval.booking, { check_in_date: date(60), check_out_date: date(62) })
    assert.equal(awaitingApproval.booking.request_status, 'awaiting_approval')
    assert.deepEqual(awaitingApproval.booking.available_actions, ['withdraw'])
    assert.equal(await scheduledReservationMessage(), null)
    assert.equal(await db.prepare('SELECT user_id FROM bookings WHERE id=?').bind(bookingId).first('user_id'), buyer)
    assert.equal((await call(payPath, {})).status, 409)
    assert.equal(intentCount, 0)
    const originalClaims = await db.prepare('SELECT date,booking_id FROM stay_nights WHERE booking_id=? ORDER BY date').bind(bookingId).all()
    assert.deepEqual(originalClaims.results, [date(60), date(61)].map(date => ({ date, booking_id: bookingId })))

    // A stay inside an Instant Book home's advance notice is held as a request, never confirmed.
    await saveRules(instant.id, { ...rules, allow_rtb_below_booking_lead_time: true })
    const shortNotice = await submit(instant.slug, 'review', 5, 7, 'instant-short-notice')
    assert.equal(shortNotice.status, 201, await shortNotice.clone().text())
    const shortNoticeId = (await shortNotice.json()).booking_id
    assert.partialDeepStrictEqual(await getStay(db, manager, shortNoticeId), { status: 'pending', request_status: 'awaiting_approval' })
    assert.equal(intentCount, 0)
    // The host stops taking them after a guest's quote: the new claim is refused and leaves nothing, and the request already sent is still that guest's.
    const quotedHome = await readPublicStayHome(db, ORG, instant.id)
    const quoted = await quoteStay(db, ORG, quotedHome, { check_in_date: date(3), check_out_date: date(5), adults: 2 })
    assert.equal(quoted.confirmation_mode, 'review')
    const sendQuoted = () => createStayRequest(db, env, { organizationId: ORG, buyerUserId: buyer, key: 'short-notice-late', fingerprint: 'short-notice-late', home: quotedHome, quote: quoted,
      policy: stayCheckoutPolicy(quotedHome.guestTerms, quoted), guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    const written = async () => (await db.batch<{ n: number }>(['bookings', 'stay_nights', 'conversations', 'tasks'].map(table => db.prepare(`SELECT count(*) AS n FROM ${table}`)))).map(result => result.results[0]!.n)
    const before = await written()
    // A switch no longer known is refused at the claim as at the quote.
    for (const held of [{}, { allow_rtb_below_booking_lead_time: false }]) {
      await saveRules(instant.id, { ...rules, ...held })
      await refusal(await quote(instant.slug, 3, 5), 'STAY_ADVANCE_NOTICE_REQUIRED')
      await assert.rejects(sendQuoted(), code('STAY_NIGHTS_UNAVAILABLE'))
    }
    assert.deepEqual(await written(), before)
    const resent = await submit(instant.slug, 'review', 5, 7, 'instant-short-notice')
    assert.equal(resent.status, 200, await resent.clone().text())
    assert.partialDeepStrictEqual(await resent.json(), { booking_id: shortNoticeId, replayed: true })
    assert.deepEqual(await written(), before)
    // With the exception back on the same quote is claimed.
    await saveRules(instant.id, { ...rules, allow_rtb_below_booking_lead_time: true })
    assert.partialDeepStrictEqual(await getStay(db, manager, (await sendQuoted()).id), { status: 'pending', check_in_date: date(3), check_out_date: date(5) })
    await saveRules(instant.id, { turnover_days: 2 })

    const readStaffActions = async () => {
      const response = await call(`/api/dashboard/bookings/${bookingId}?org=${ORG}`, undefined, ownerCookie, 'GET', true)
      assert.equal(response.status, 200, await response.clone().text())
      const { booking } = await response.json()
      assert.equal(booking.booking_id, bookingId)
      assert.equal(booking.status, 'pending')
      return booking.available_actions
    }
    assert.deepEqual(await readStaffActions(), ['confirm', 'reject'])
    const decision = await executeGuestThreadOperation(db, { threadId: activity, organizationId: ORG, action: 'confirm', actorUserId: OWNER,
      idempotencyKey: 'approve-stay-request', stayManager: true, version: (await read()).booking.version, env })
    assert.equal(decision.ok, true, JSON.stringify(decision))
    assert.deepEqual(await readStaffActions(), ['cancel'])
    const awaitingPayment = await read()
    assert.equal(awaitingPayment.booking.request_status, 'awaiting_payment')
    assert.deepEqual(awaitingPayment.booking.available_actions, ['withdraw', 'pay'])
    const approvedReplay = await submitStayRequest(cookie)
    assert.equal(approvedReplay.status, 200)
    assert.equal(approvedReplay.body.request_status, 'awaiting_payment')
    assert.equal(approvedReplay.body.booking_id, bookingId)
    assert.deepEqual(requestActions(await getThreadOperationalRecord(db, activity), new Date().toISOString()), ['cancel'])
    assert.equal(await scheduledReservationMessage(), null)
    assert.equal((await read()).home.location, null)
    assert.equal((await call(payPath, {}, ownerCookie, 'POST', true)).status, 404)
    const pay = await call(payPath, {}, cookie, 'POST', true)
    assert.equal(pay.status, 200, await pay.clone().text())
    const { pay_url: url } = await pay.json() as { pay_url: string }
    approvedPayUrl = url
    const target = new URL(url)
    assert.equal(target.origin, 'https://demo.sites.example')
    const claim = target.hash.slice(1)
    const paymentPath = target.pathname.replace('/pay/', '/api/public/payments/')
    const beforeNote = await getStay(db, manager, bookingId)
    const note = await call(`/api/dashboard/bookings/${bookingId}?org=${ORG}`, {
      version: beforeNote.version, private_notes: 'Guest asked about parking',
    }, ownerCookie, 'PATCH')
    assert.equal(note.status, 409, await note.clone().text())
    assert.equal((await note.json()).data.code, 'STAY_REQUEST_PENDING')
    const afterNote = await getStay(db, manager, bookingId)
    assert.deepEqual([afterNote.private_notes, afterNote.version], [beforeNote.private_notes, beforeNote.version])
    assert.deepEqual(await (await call(payPath, {})).json(), { pay_url: url })
    assert.equal(intentCount, 1)
    t.mock.timers.setTime(now + 86_400_000 - 60_000)
    const rejectedReview = await call(`${paymentPath}/review`, { claim, payment_method_id: 'pm_declined' })
    assert.equal(rejectedReview.status, 200, await rejectedReview.clone().text())
    const rejected = await call(`${paymentPath}/confirm`, { claim, payment_method_id: 'pm_declined', total: expected })
    assert.equal(rejected.status, 400, await rejected.clone().text())
    assert.equal((await read()).payment_processing, false)
    assert.equal(await db.prepare(`SELECT h.expires_at=p.checkout_expires_at AS deadline_restored
      FROM payment_checkout_holds h JOIN payments p ON p.id=h.payment_id WHERE p.id=?`).bind(paymentIntent.metadata.blawby_payment_id).first('deadline_restored'), 1)
    t.mock.timers.setTime(Date.now() + 1)
    const declinedReview = await call(`${paymentPath}/review`, { claim, payment_method_id: 'pm_declined' })
    assert.equal(declinedReview.status, 200, await declinedReview.clone().text())
    const declined = await call(`${paymentPath}/confirm`, { claim, payment_method_id: 'pm_declined', total: expected })
    assert.equal(declined.status, 402, await declined.clone().text())
    const afterDecline = await read()
    assert.equal(afterDecline.booking.request_status, 'awaiting_payment')
    assert.equal(afterDecline.payment_processing, false)
    assert.equal(await db.prepare(`SELECT h.expires_at=p.checkout_expires_at AS deadline_restored
      FROM payment_checkout_holds h JOIN payments p ON p.id=h.payment_id WHERE p.id=?`).bind(paymentIntent.metadata.blawby_payment_id).first('deadline_restored'), 1)
    t.mock.timers.setTime(Date.now() + 1)
    const review = await call(`${paymentPath}/review`, { claim, payment_method_id: 'pm_card' })
    assert.equal(review.status, 200, await review.clone().text())
    assert.equal((await review.json()).total, expected)
    const competingReview = call(`${paymentPath}/review`, { claim, payment_method_id: 'pm_other' })
    await competingMethodRequested
    const confirm = await call(`${paymentPath}/confirm`, { claim, payment_method_id: 'pm_card', total: expected })
    assert.equal(confirm.status, 200, await confirm.clone().text())
    assert.equal((await confirm.json()).status, 'succeeded')
    assert.equal(captures, 1)

    const receipt = await call(`${paymentPath}/return`, { claim }, '')
    assert.equal(receipt.status, 200, await receipt.clone().text())
    assert.equal((await receipt.json()).activity_id, activity)
    assert.deepEqual(receipt.headers.getSetCookie(), [])
    const confirmed = await read()
    assert.deepEqual({ id: confirmed.booking.booking_id, status: confirmed.booking.status, paid: confirmed.booking.paid_minor,
      progress: confirmed.booking.request_status }, { id: bookingId, status: 'confirmed', paid: expected, progress: null })
    assert.deepEqual(confirmed.cancellation, { policy: 'firm', paid_minor: expected, refund_minor: expected, currency: 'USD' })
    const dates = { productId: cabin.id, from: requestBody.check_in_date, to: requestBody.check_out_date }
    const bars = (await calendarPage(db, { ...dates, page: { size: 1 } })).stays
    assert.deepEqual(bars, (await calendarPage(db, dates)).stays)
    assert.deepEqual(bars.map(bar => [bar.booking_id, bar.paid_minor, bar.conversation_id]), [[bookingId, expected, activity]])
    const confirmedReplay = await submitStayRequest(cookie)
    assert.equal(confirmedReplay.status, 200)
    assert.equal(confirmedReplay.body.status, 'confirmed')
    assert.equal(confirmedReplay.body.request_status, null)
    assert.equal(confirmedReplay.body.activity_path, initial.body.activity_path)
    await assert.rejects(submitStayRequest(cookie, { ...requestBody, adults: 1 }), code('IDEMPOTENCY_CONFLICT'))
    await assert.rejects(submitStayRequest('', requestBody), code('IDEMPOTENCY_CONFLICT'))
    assert.equal(await db.prepare('SELECT received_at FROM bookings WHERE id=?').bind(bookingId).first('received_at'), new Date(now).toISOString())
    assert.equal(await scheduledReservationMessage(), null)
    assert(queue.pending.some(item => item.body.type === 'payment.captured' && item.body.booking?.unit === 'nights' && item.body.booking.id === bookingId))
    await queue.drain(env, 'payment.captured')
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(await scheduledReservationMessage(), { status: 'pending', due_at: new Date(Date.now() + 5 * 60_000).toISOString() })
    assert.deepEqual((await db.prepare('SELECT date,booking_id FROM stay_nights WHERE booking_id=? ORDER BY date').bind(bookingId).all()).results, originalClaims.results)
    assert.equal(await db.prepare('SELECT COUNT(*) FROM bookings WHERE product_id=?').bind(cabin.id).first('COUNT(*)'), 1)

    const toWithdraw = { ...requestBody, idempotency_key: 'withdraw-this-stay', check_in_date: date(14), check_out_date: date(16) }
    const second = await submitStayRequest(cookie, toWithdraw)
    const secondId = second.body.booking_id as string
    const cancellable = await call(`/api/account/bookings/${secondId}`)
    assert.equal(cancellable.status, 200, await cancellable.clone().text())
    const { booking: { version } } = await cancellable.json() as GuestStayAccount
    const withdrawn = await call(`/api/account/bookings/${secondId}/cancel`, { version })
    assert.equal(withdrawn.status, 200, await withdrawn.clone().text())
    const cancelledReplay = await submitStayRequest(cookie, toWithdraw)
    assert.equal(cancelledReplay.status, 200)
    assert.equal(cancelledReplay.body.status, 'cancelled')
    assert.equal(cancelledReplay.body.request_status, null)
    assert.equal(cancelledReplay.body.booking_id, secondId)
    assert.equal(cancelledReplay.body.activity_path, second.body.activity_path)

    const bookFromDifferentIp = (attempt: number) => app.request(Object.assign(new Request(`https://proof.example/api/public/products/${cabin.slug}/book`, {
      method: 'POST',
      headers: { cookie, origin: 'https://proof.example', 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.41' },
      body: JSON.stringify({
        ...requestBody,
        idempotency_key: `repeat-stay-${attempt}`,
        check_in_date: date(22 + attempt * 3),
        check_out_date: date(24 + attempt * 3),
      }),
    }), { runtime: runtimeContext }))
    // The buyer already requested the stay above. Changing networks leaves four attempts.
    for (let attempt = 1; attempt <= 4; attempt++) {
      const response = await bookFromDifferentIp(attempt)
      assert.equal(response.status, 201, await response.clone().text())
    }
    const limited = await bookFromDifferentIp(5)
    assert.equal(limited.status, 429)
    assert.equal((await limited.json()).data?.code, 'RATE_LIMITED')
    const { results: repeatedStays } = await db.prepare("SELECT idempotency_key, status FROM bookings WHERE organization_id=? AND idempotency_key LIKE 'repeat-stay-%' ORDER BY idempotency_key").bind(ORG).all()
    assert.deepEqual(repeatedStays, Array.from({ length: 4 }, (_, index) => ({ idempotency_key: `repeat-stay-${index + 1}`, status: 'pending' })))
    assert.deepEqual(await submitStayRequest(cookie, toWithdraw), cancelledReplay)
    await db.prepare('DELETE FROM activity_entries WHERE organization_id = ? AND dedupe_key = ?').bind(ORG, `stay:${bookingId}:request-paid`).run()
    const withoutConfirmation = await read()
    assert.equal(withoutConfirmation.booking.status, 'confirmed')
    assert.equal(withoutConfirmation.cancellation, null)
    assert(withoutConfirmation.booking.available_actions.includes('contact_host_cancel'))
    const refusedCancellation = await call(`/api/account/bookings/${bookingId}/cancel`, { version: withoutConfirmation.booking.version })
    assert.equal(refusedCancellation.status, 409, await refusedCancellation.clone().text())
    assert.equal((await refusedCancellation.json()).data.code, 'STAY_CONFIRMATION_TIME_REQUIRED')

  } finally {
    await runtime.dispose()
  }
})

test('a non-refundable stay booked through the site is charged and frozen at its quoted rate; the guest cancelling gets nothing back and the host cancelling queues a full refund, stored as a refund with no amount', { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-10T18:00:00.000Z') })
  const { runtime, db, env: bindings } = await boot()
  try {
    const env = {
      ...bindings, ...JOB_ALERT_ENV, BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: 'https://sites.example', EMAIL_REPLY_SECRET: 'local-stay-reply',
      EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_live_local_boundary',
      STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_mock', STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION: 'pmc_parent',
    }
    await db.batch([
      db.prepare("UPDATE organization SET subdomain='demo' WHERE id=?").bind(ORG),
      db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG),
      db.prepare("INSERT INTO organization_domains(id,organization_id,domain,type,role,status) VALUES('stay-origin',?,'demo.sites.example','subdomain','canonical','active')").bind(ORG),
      db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('stay-plan','business',?,'active',1)").bind(ORG),
    ])
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${OWNER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { cancellation_policy: 'flexible', non_refundable_option: true, calendar_rules: { max_days_notice: 30 } })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    const reserved = await reserveStripeConnectedAccount(db, { organizationId: ORG, livemode: false, feeMode: 'separate' })
    await projectStripeConnectedAccount(db, { reservationId: reserved.id, organizationId: ORG, stripeAccountId: 'acct_seller', country: 'US', livemode: false, cardPaymentsStatus: 'active', cardPaymentsResolutions: [], requirements: [], stripeRefreshedAt: new Date().toISOString() })
    const intents: Array<{ id: string; amount: number; payment: string }> = []
    const refunds: string[] = []
    const nativeFetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return nativeFetch(request, init)
      if (url.pathname === '/v2/core/accounts/acct_seller') return Response.json({
        id: 'acct_seller', livemode: false, dashboard: 'express', identity: { country: 'US' },
        defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'stripe' } },
        configuration: { merchant: { capabilities: { card_payments: { status: 'active', status_details: [] } } } }, requirements: { entries: [] },
      })
      if (url.pathname === '/v1/payment_method_configurations') return Response.json({ data: [{ id: 'pmc_child', parent: 'pmc_parent', active: true }], has_more: false })
      if (url.pathname === '/v1/tax/settings') return Response.json({ status: 'pending' })
      if (url.pathname === '/v1/tax/registrations') return Response.json({ data: [] })
      if (url.pathname === '/v1/payment_intents' && init?.method === 'POST') {
        const params = new URLSearchParams(String(init.body))
        const intent = { id: `pi_${intents.length}`, amount: Number(params.get('amount')), payment: params.get('metadata[blawby_payment_id]')! }
        intents.push(intent)
        return Response.json({ id: intent.id, object: 'payment_intent', livemode: false, amount: intent.amount, currency: 'usd', status: 'requires_payment_method', client_secret: `${intent.id}_secret`, metadata: { blawby_payment_id: intent.payment } })
      }
      if (url.pathname === '/v1/refunds') refunds.push(String(init?.body))
      throw new Error(`Unexpected Stripe request ${init?.method ?? 'GET'} ${url.pathname}`)
    })
    const anonymous = await createAuth(env).api.signInAnonymous({ headers: new Headers(), returnHeaders: true })
    const cookie = anonymous.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const token = anonymous.headers.get('set-auth-token')!
    const app = new H3()
    app.use(event => {
      event.context.organizationId = ORG
      event.context.tenantType = 'tenant'
      event.context.tenantHost = 'demo.sites.example'
    })
    app.get('/api/public/products/:slug/availability', publicAvailabilityRoute)
    app.get('/api/public/products/:slug/quote', publicQuoteRoute)
    app.post('/api/public/products/:slug/book', publicBookingRoute)
    app.get('/api/account/bookings/:booking_id', accountStayRoute)
    app.post('/api/account/bookings/:booking_id/cancel', accountCancelRoute)
    app.post('/api/account/bookings/:booking_id/pay', accountPayRoute)
    const runtimeContext = { name: 'cloudflare', cloudflare: { env } }
    const call = (path: string, body?: Record<string, unknown>, headers: Record<string, string> = { cookie, origin: 'https://proof.example' }) => app.request(Object.assign(new Request(`https://proof.example${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { ...headers, 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.61' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { runtime: runtimeContext }))

    const pay = async (payment: Awaited<ReturnType<typeof requirePayment>>, surcharge = 0) => {
      const chargedAmount = payment.amount + surcharge
      const charge = { id: `ch_${payment.id}`, payment_intent: payment.stripe_payment_intent_id, livemode: false, amount: chargedAmount, created: Math.floor(Date.now() / 1000), billing_details: { email: 'ana@example.com' }, receipt_url: null }
      const authorized = { id: payment.stripe_payment_intent_id, livemode: false, currency: 'usd', amount: chargedAmount, amount_details: { surcharge: { amount: surcharge } }, created: charge.created, status: 'requires_capture', metadata: { blawby_payment_id: payment.id }, latest_charge: charge } as unknown as Stripe.PaymentIntent
      await reconcilePaymentIntent(db, { paymentIntents: { capture: async () => ({ ...authorized, status: 'succeeded', amount_received: chargedAmount, latest_charge: { ...charge, amount_captured: chargedAmount } }) } } as unknown as Stripe, payment, authorized, env)
      return { stayId: (await requirePayment(db, ORG, payment.id)).subject_id!, chargedAmount }
    }

    // The guest books each stay at the non-refundable rate the site quoted, through the site's own checkout.
    const book = async (key: string, checkIn: string, checkOut: string, surcharge = 0) => {
      const quoted = await call(`/api/public/products/${cabin.slug}/quote?check_in_date=${checkIn}&check_out_date=${checkOut}&adults=2&rate=non_refundable`)
      assert.equal(quoted.status, 200, await quoted.clone().text())
      const { quote } = await quoted.json() as { quote: StayQuote }
      assert.deepEqual([quote.rate, quote.cancellation_policy, quote.total_minor], ['non_refundable', 'non_refundable', 27_000])
      const booked = await call(`/api/public/products/${cabin.slug}/book`, { guest_name: 'Ana', guest_email: 'ana@example.com', guest_phone: '+12025550123',
        check_in_date: checkIn, check_out_date: checkOut, adults: 2, rate: 'non_refundable', idempotency_key: key })
      assert.equal(booked.status, 201, await booked.clone().text())
      const { payment_id: paymentId } = await booked.json() as { payment_id: string }
      // The payment is the quoted non-refundable total, and the purchase froze the non-refundable terms with it.
      const payment = await requirePayment(db, ORG, paymentId)
      const snapshot = JSON.parse(payment.price_snapshot_json) as { stay: { total_minor: number; cancellation_policy: string }; policy: { cancellation: string } }
      assert.deepEqual([payment.amount, snapshot.stay.total_minor, snapshot.stay.cancellation_policy, snapshot.policy.cancellation], [quote.total_minor, quote.total_minor, 'non_refundable', 'non_refundable'])
      assert.deepEqual(intents.at(-1), { id: payment.stripe_payment_intent_id, amount: quote.total_minor, payment: paymentId })
      // Stripe authorizes it; the booking is saved at that total under the non-refundable policy, then captured.
      const { stayId, chargedAmount } = await pay(payment, surcharge)
      const stored = await db.prepare('SELECT total_minor, policy_json FROM bookings WHERE id = ?').bind(stayId).first<{ total_minor: number; policy_json: string }>()
      assert.deepEqual([stored!.total_minor, JSON.parse(stored!.policy_json).cancellation], [quote.total_minor, 'non_refundable'])
      const captured = await requirePayment(db, ORG, paymentId)
      assert.deepEqual([captured.captured_amount, captured.surcharge_amount], [quote.total_minor + surcharge, surcharge])
      return { stayId, paymentId, chargedAmount }
    }

    const guestStay = await book('non-refundable-guest', '2027-02-09', '2027-02-11', 270)
    await updateStayHome(env, db, manager, cabin.id, { calendar_rules: {} })
    const hostStay = await book('non-refundable-host', '2027-02-20', '2027-02-22')
    await updateStayHome(env, db, manager, cabin.id, { non_refundable_option: false })
    const nextQuote = await call(`/api/public/products/${cabin.slug}/quote?check_in_date=2027-02-15&check_out_date=2027-02-17&adults=2`)
    assert.equal(nextQuote.status, 200, await nextQuote.clone().text())
    const { quote } = await nextQuote.json() as { quote: StayQuote }
    assert.deepEqual([quote.rates, quote.cancellation_policy, quote.total_minor], [null, 'flexible', 30_000])
    const frozen = await getStay(db, manager, guestStay.stayId)
    assert.partialDeepStrictEqual(frozen, { check_in_date: '2027-02-09', check_out_date: '2027-02-11' })
    assert.deepEqual([frozen.cancellation_policy, frozen.total_minor], ['non_refundable', 27_000])
    const recorded = await requirePayment(db, ORG, guestStay.paymentId)
    assert.equal(recorded.captured_amount - recorded.surcharge_amount, frozen.total_minor)
    const guestHeaders = { authorization: `Bearer ${token}` }
    const guestPath = `/api/account/bookings/${guestStay.stayId}`
    const freeCancellation = await call(guestPath, undefined, guestHeaders)
    assert.equal(freeCancellation.status, 200, await freeCancellation.clone().text())
    assert.deepEqual((await freeCancellation.json()).cancellation, {
      policy: 'non_refundable', paid_minor: guestStay.chargedAmount, refund_minor: guestStay.chargedAmount, currency: 'USD',
    })

    // After the free cancellation period ends, Stripe is not asked for a refund.
    t.mock.timers.setTime(Date.parse('2027-01-12T18:00:00.000Z'))
    const guestCancel = await call(`${guestPath}/cancel`, { version: frozen.version }, guestHeaders)
    assert.equal(guestCancel.status, 200, await guestCancel.clone().text())
    assert.deepEqual(await guestCancel.json(), { success: true, status: 'cancelled', kind: 'stay', refund_minor: 0 })
    assert.deepEqual([refunds, await db.prepare('SELECT count(*) AS n FROM payment_refunds WHERE payment_id = ?').bind(guestStay.paymentId).first('n')], [[], 0])

    // The host cancels one: the whole payment is refunded, as Airbnb's host cancellation does, whatever the guest's rate.
    await db.prepare("INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at, approved_at) VALUES ('host-refund', ?, ?, ?, 'cancel_booking', NULL, '2027-01-13T00:00:00.000Z', '2027-01-12T18:00:00.000Z')").bind(ORG, OWNER, hostStay.paymentId).run()
    const cancelled = await cancelStay(db, env, manager, hostStay.stayId, { version: (await getStay(db, manager, hostStay.stayId)).version, reason: 'Pipe burst', authorization_id: 'host-refund', actorRole: 'owner' })
    assert.equal(cancelled.status, 'cancelled')
    assert.deepEqual(await db.prepare('SELECT amount, status FROM payment_refunds WHERE payment_id = ?').bind(hostStay.paymentId).all().then(rows => rows.results), [{ amount: null, status: 'queued' }])

    // An Instant Book home with no check-in time and no notice sells today: the calendar, the quote and the booking write agree, and the stay is saved.
    await updateStayHome(env, db, manager, cabin.id, { check_in_time: null, calendar_rules: { booking_lead_time: 0 } })
    const today = await call(`/api/public/products/${cabin.slug}/availability?from=2027-01-12&to=2027-01-14`)
    assert.equal(today.status, 200, await today.clone().text())
    assert.partialDeepStrictEqual((await today.json()).nights[0], { date: '2027-01-12', available: true, closed_to_arrival: false })
    const tonight = await call(`/api/public/products/${cabin.slug}/quote?check_in_date=2027-01-12&check_out_date=2027-01-14&adults=2`)
    assert.equal(tonight.status, 200, await tonight.clone().text())
    assert.equal((await tonight.json()).quote.confirmation_mode, 'instant')
    const bookedToday = await call(`/api/public/products/${cabin.slug}/book`, { guest_name: 'Ana', guest_email: 'ana@example.com', guest_phone: '+12025550123',
      check_in_date: '2027-01-12', check_out_date: '2027-01-14', adults: 2, confirmation_mode: 'instant', idempotency_key: 'instant-today' })
    assert.equal(bookedToday.status, 201, await bookedToday.clone().text())
    const { stayId: todayId } = await pay(await requirePayment(db, ORG, (await bookedToday.json()).payment_id))
    assert.partialDeepStrictEqual(await getStay(db, manager, todayId), { status: 'confirmed', check_in_date: '2027-01-12', check_out_date: '2027-01-14', total_minor: 30_000 })

    // Inside its same-day cutoff an Instant Book home takes a request. A guest quoted before the notice began is refused, quoted again and sends one; approved, it is paid and confirmed.
    await updateStayHome(env, db, manager, cabin.id, { check_in_time: '16:00', calendar_rules: { booking_lead_time: 15, allow_rtb_below_booking_lead_time: true } })
    const checkIn = localDateTimeToInstant('2027-01-15', '16:00', 'America/Denver', 'earlier').getTime()
    const soon = { check_in_date: '2027-01-15', check_out_date: '2027-01-17' }
    const quotedMode = async () => {
      const response = await call(`/api/public/products/${cabin.slug}/quote?${new URLSearchParams({ ...soon, adults: '2' })}`)
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()).quote.confirmation_mode as 'instant' | 'review'
    }
    const bookAs = (mode: 'instant' | 'review') => call(`/api/public/products/${cabin.slug}/book`, { guest_name: 'Ana', guest_email: 'ana@example.com', guest_phone: '+12025550123',
      ...soon, adults: 2, confirmation_mode: mode, idempotency_key: `short-notice-${mode}` })
    t.mock.timers.setTime(checkIn - 15 * 3_600_000)
    const before = await quotedMode()
    assert.equal(before, 'instant')
    t.mock.timers.setTime(Date.now() + 1)
    const outdated = await bookAs(before)
    assert.equal(outdated.status, 409, await outdated.clone().text())
    assert.equal((await outdated.json()).data.code, 'STAY_BOOKING_MODE_CHANGED')
    const requested = await bookAs(await quotedMode())
    assert.equal(requested.status, 201, await requested.clone().text())
    const request = await requested.json() as { booking_id: string; conversation_id: string }
    const waiting = await getStay(db, manager, request.booking_id)
    assert.partialDeepStrictEqual(waiting, { status: 'pending', request_status: 'awaiting_approval' })
    const approved = await executeGuestThreadOperation(db, { threadId: request.conversation_id, organizationId: ORG, action: 'confirm', actorUserId: OWNER,
      idempotencyKey: 'approve-short-notice', stayManager: true, version: waiting.version, env })
    assert.equal(approved.ok, true, JSON.stringify(approved))
    const payLink = await call(`/api/account/bookings/${request.booking_id}/pay`, {}, guestHeaders)
    assert.equal(payLink.status, 200, await payLink.clone().text())
    const paid = await pay(await requirePayment(db, ORG, new URL((await payLink.json()).pay_url).pathname.split('/').at(-1)!))
    assert.equal(paid.stayId, request.booking_id)
    assert.partialDeepStrictEqual(await getStay(db, manager, request.booking_id), { status: 'confirmed', ...soon, total_minor: 30_000 })
  } finally {
    await runtime.dispose()
  }
})

test('stay request decisions and expiry reconcile the host task and the exact nights', { timeout: 120_000 }, async (t) => {
  // The clock stands at the test's start, so a run that crosses midnight UTC keeps the dates it names and the home's today together.
  const started = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: started })
  const { runtime, db, env: bindings, queue } = await boot()
  try {
    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'reservations_bookings', 1, 0, 0)").bind(OWNER).run()
    const env = {
      ...bindings, ...JOB_ALERT_ENV, NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: 'https://proof.example', NUXT_PUBLIC_HELP_URL: 'https://proof.example/help', EMAIL_REPLY_SECRET: 'local-stay-reply', EMAIL_DELIVERY_MODE: 'log_only',
    }
    await db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG).run()
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site', member: `m-${CLEANER}` })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${CLEANER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { timezone: 'UTC', cancellation_policy: 'moderate', long_term_cancellation_policy: 'firm' })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    const date = (offset: number) => new Date(started + offset * 86_400_000).toISOString().slice(0, 10)
    const submit = async (key: string, offset: number) => {
      const listing = await readPublicStayHome(db, ORG, cabin.id)
      const quote = await quoteStay(db, ORG, listing, { check_in_date: date(offset), check_out_date: date(offset + 2), adults: 2 })
      return createStayRequest(db, env, { organizationId: ORG, buyerUserId: OUTSIDER, key, fingerprint: key, home: listing, quote, policy: stayCheckoutPolicy(listing.guestTerms, quote),
        guest: { name: 'Ana', email: 'ana@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    }
    const decide = (stay: Awaited<ReturnType<typeof submit>>, action: 'confirm' | 'reject', suffix = '') => executeGuestThreadOperation(db, {
      threadId: stay.conversation_id, organizationId: ORG, action, actorUserId: OWNER, idempotencyKey: `${action}:${stay.id}${suffix}`, stayManager: true,
      version: stay.version, env,
    })
    const claims = async (id: string) => await db.prepare('SELECT count(*) AS n FROM stay_nights WHERE booking_id=?').bind(id).first('n')
    const owner = await resolveMembership(env, { organizationId: ORG, userId: OWNER })
    const cleanerMembership = await resolveMembership(env, { organizationId: ORG, userId: CLEANER })
    const visibleTasks = async (membership: NonNullable<typeof owner>) => (await listTasks(db,
      await taskViewer(memberAccessPrincipal(membership, { env })), parseTaskListQuery({ kind: 'booking_review' }))).sections.flatMap(section => section.tasks)

    const approved = await submit('stay-approval', 8)
    assert.equal(approved.request_status, 'awaiting_approval')
    assert.equal(await claims(approved.id), 2)
    assert((await visibleTasks(owner!)).some(task => task.booking_id === approved.id && task.action?.path === `/dashboard/org/bookings/${approved.id}`))
    assert.equal((await visibleTasks(cleanerMembership!)).length, 0)
    const hub = env.GUEST_INBOX_HUBS!.get(env.GUEST_INBOX_HUBS!.idFromName(ORG))
    await queue.runNext(env, 'stay.changed')
    assert.deepEqual(await (await hub.fetch('https://inbox.test/deadlines')).json(), [{ kind: 'checkout', due_at: Date.parse(approved.respond_by!) }])
    await notifyProductBookingCreated(env, db, ORG, approved.conversation_id)
    const { results: deliveries } = await db.prepare(`SELECT d.purpose, d.status FROM guest_thread_deliveries d JOIN messages m ON m.id=d.message_id
      WHERE m.conversation_id=? AND d.channel='email' AND d.purpose IN ('owner_alert','guest_acknowledgement') ORDER BY d.purpose`).bind(approved.conversation_id).all()
    assert.deepEqual(deliveries, [{ purpose: 'guest_acknowledgement', status: 'sent' }, { purpose: 'owner_alert', status: 'sent' }])
    assert.equal((await decide(approved, 'confirm')).ok, true)
    assert.equal((await getStay(db, manager, approved.id)).request_status, 'awaiting_payment')
    await queue.runNext(env, 'booking.status_changed')
    await queue.runNext(env, 'stay.changed')
    const approval = await db.prepare(`SELECT json_extract(m.payload_json, '$.subject') AS subject, json_extract(m.payload_json, '$.email.html') AS html,
      d.status FROM messages m JOIN guest_thread_deliveries d ON d.message_id=m.id WHERE m.conversation_id=? AND m.event_name='booking.confirm'`).bind(approved.conversation_id).first<{ subject: string; html: string; status: string }>()
    // The approval names the stay, its nights and guests, and the deadline to pay by.
    const nights = formatCalendarRange(date(8), date(10), 'en')
    assert(approval!.subject.startsWith(`Stay request approved: Cabin - Org @ ${nights} · 2 guests · Pay by `), approval!.subject)
    assert(approval!.subject.endsWith(' to confirm your stay'), approval!.subject)
    assert(approval?.html.includes(`/dashboard/account/messages/${approved.conversation_id}/reservation`))
    assert.equal(approval?.status, 'sent')
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE dedupe_key=?').bind(`booking_review:${approved.id}`).first('status'), 'done')
    assert.equal(await claims(approved.id), 2)

    const declined = await submit('stay-decline', 12)
    assert.equal((await decide(declined, 'reject')).ok, true)
    assert.equal((await getStay(db, manager, declined.id)).cancellation_reason, 'host_rejected')
    assert.equal(await claims(declined.id), 0)
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE dedupe_key=?').bind(`booking_review:${declined.id}`).first('status'), 'cancelled')

    const withdrawn = await submit('stay-withdraw', 16)
    const cancelled = await cancelStayAsGuest(db, env, ORG, withdrawn.id, OUTSIDER, undefined, withdrawn.version)
    assert.equal(cancelled.stay.cancellation_reason, 'guest_withdrew')
    assert.equal(cancelled.refund_minor, 0)
    assert.equal(await claims(withdrawn.id), 0)

    const expired = await submit('stay-expire', 20)
    const payBy = (await getStay(db, manager, approved.id)).pay_by!
    const deadlines = [Date.parse(expired.respond_by!), Date.parse(payBy)]
    assert.equal(await dispatchStayCheckoutDeadlines(env, ORG, Math.min(...deadlines) - 1), Math.min(...deadlines))
    assert.equal(queue.pending.filter(item => item.body.type === 'stay.checkout_expired').length, 0)
    const due = Math.max(...deadlines)
    t.mock.timers.setTime(due)
    try {
      assert.equal(await dispatchStayCheckoutDeadlines(env, ORG, due), null)
      assert.deepEqual(queue.pending.flatMap(item => item.body.type === 'stay.checkout_expired' ? [item.body.id] : []).sort(), [approved.id, expired.id].sort())
      await queue.drain(env, 'stay.checkout_expired')
    } finally {
      t.mock.timers.setTime(started)
    }
    for (const entry of [expired, approved]) {
      assert.equal((await getStay(db, manager, entry.id)).cancellation_reason, 'stay_request_expired')
      assert.equal(await claims(entry.id), 0)
    }

    await updateStayHome(env, db, manager, cabin.id, { timezone: 'Asia/Bangkok', check_in_time: null, check_out_time: null })
    const collision = await submit('stay-ota-conflict', 24)
    assert.equal(collision.starts_at, date(24))
    await updateStayHome(env, db, manager, cabin.id, { check_in_time: '16:00', check_out_time: '01:00' })
    const channel = await applyChannelBooking(db, env, ORG, cabin.id, {
      provider: 'channex', external_booking_id: 'ota-stay-review-conflict', channel_booking_id: null, channel: 'airbnb',
      revision_id: 'ota-stay-review-revision', provider_updated_at: new Date().toISOString(), cancelled: false,
      check_in_date: date(23), check_out_date: date(25), adults: 2, children: 0, infants: 0,
      guest_name: null, guest_surname: null, guest_email: null, guest_phone: null, total_minor: 20_000, currency: 'USD',
    })
    assert.equal(channel.overbooked, true)
    assert.equal(await claims(channel.id), 2)
    assert.equal(channel.ends_at.slice(0, 10), date(24))
    assert.equal((await decide(collision, 'confirm')).ok, false)
    assert.equal((await getStay(db, manager, collision.id)).request_status, 'awaiting_approval')
    assert.equal((await decide(collision, 'reject')).ok, true)
    assert.equal(await claims(collision.id), 0)
    assert.equal(await claims(channel.id), 2)
    await assert.rejects(submit('stay-ota-refused', 24), code('STAY_NIGHTS_UNAVAILABLE'))
    const hostStay = await createStay(db, env, manager, {
      product_id: cabin.id, idempotency_key: 'host-stay-to-move', check_in_date: date(28), check_out_date: date(29),
      adults: 2, guest_name: 'Host guest', guest_email: 'host-guest@example.test', total_minor: 20_000,
    })
    const password = 'LocalHostBookingProof123!'
    await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(OWNER, OWNER, OWNER, await hashPassword(password)).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: `${OWNER}@example.test`, password }, asResponse: true })
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token')
    assert.ok(token)
    const dashboard = new H3()
    let dashboardEvent: H3Event | undefined
    dashboard.use(event => {
      dashboardEvent = event
      event.context.organizationId = ORG
    })
    dashboard.get('/api/public/products/:slug/availability', publicAvailabilityRoute)
    dashboard.get('/api/public/products/:slug/quote', publicQuoteRoute)
    dashboard.get('/api/dashboard/bookings/:booking_id', dashboardBookingDetailsRoute)
    dashboard.post('/api/dashboard/bookings', dashboardBookingCreateRoute)
    dashboard.patch('/api/dashboard/bookings/:booking_id', dashboardBookingPatchRoute)
    dashboard.get('/api/dashboard/bookings/calendar', dashboardCalendarRoute)
    dashboard.get('/api/dashboard/catalog', dashboardCatalogRoute)
    dashboard.patch('/api/dashboard/stay-homes/:product_id', stayHomePatchRoute)
    dashboard.patch('/api/editor/organizations/:organization_id/products/:product_id', productPatchRoute)
    dashboard.get('/api/dashboard/stay-homes/nights', stayNightsRoute)
    dashboard.post('/api/dashboard/stay-homes/nights', saveStayNightsRoute)
    dashboard.post('/api/dashboard/stay-homes/nights/dates', selectStayNightDatesRoute)
    const hostRequest = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object, params: Record<string, string> = {}, locale = 'en') => dashboard.request(Object.assign(new Request(`https://proof.example${path}?${new URLSearchParams({ org: ORG, ...params })}`, {
      method, headers: { authorization: `Bearer ${token}`, origin: 'https://proof.example', 'content-type': 'application/json', 'accept-language': locale }, body: JSON.stringify(body),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const calendar = `/dashboard/${ORG}/calendar?${new URLSearchParams({ view: 'homes', product_id: cabin.id })}`
    const selection = await hostRequest('POST', '/api/dashboard/stay-homes/nights/dates', {
      product_ids: [cabin.id], calendar, ranges: [[date(31), null], [date(33), date(34)]],
    })
    assert.equal(selection.status, 200, await selection.clone().text())
    const selected = new URL((await selection.json() as { to: string }).to, 'https://proof.example')
    assert.equal(selected.searchParams.get('product_id'), cabin.id)
    const reopenedDates = await hostRequest('GET', '/api/dashboard/stay-homes/nights', undefined, {
      ...Object.fromEntries(selected.searchParams), concern: 'dates', calendar,
    })
    assert.equal(reopenedDates.status, 200, await reopenedDates.clone().text())
    const dates = catalogScreenDocumentSchema.parse(await reopenedDates.json())
    assert.deepEqual(JSON.parse(dates.fields.find(field => field.key === 'ranges')!.value), [
      { start: date(31), end: '' }, { start: date(33), end: date(34) },
    ])
    const readNightSetting = async (concern: string, params = Object.fromEntries(selected.searchParams)) => {
      const response = await hostRequest('GET', '/api/dashboard/stay-homes/nights', undefined, {
        ...params, concern, calendar,
      })
      assert.equal(response.status, 200, await response.clone().text())
      const metrics = getRequestDataMetrics(dashboardEvent!)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const summary = await readNightSetting('summary')
    const editors = Object.entries(summary.documents!)
    assert.deepEqual(editors.map(([key]) => new URL(key, 'https://proof.example').searchParams.get('concern')), ['price', 'minimum'])
    for (const [key, editor] of editors) {
      const query = new URL(key, 'https://proof.example').searchParams
      assert.equal(query.get('org'), ORG)
      assert.equal(query.get('calendar'), calendar)
      assert.equal(query.get('ranges'), selected.searchParams.get('ranges'))
      assert.deepEqual(catalogScreenDocumentSchema.parse(editor), await readNightSetting(query.get('concern')!))
    }
    const policyDocument = await readNightSetting('cancellation')
    assert.deepEqual(policyDocument.fields[0]!.choices?.map(choice => choice.value), ['flexible', 'moderate', 'limited', 'firm', 'non_refundable'])
    assert.equal(policyDocument.commit?.kind, 'submit_request')
    if (policyDocument.commit?.kind !== 'submit_request') throw new Error('Missing date policy form')
    const policyPath = new URL(policyDocument.commit.path, 'https://proof.example')
    const policyWrite = await hostRequest('POST', policyPath.pathname, { ...policyDocument.commit.base, cancellation_policy: 'limited' })
    assert.equal(policyWrite.status, 200, await policyWrite.clone().text())
    assert.equal((await readNightSetting('custom')).rows.find(row => row.id === 'cancellation')?.value, 'Limited')
    const resetPolicy = policyDocument.footer_action?.action
    if (resetPolicy?.kind !== 'request') throw new Error('Missing reset to default action')
    const reset = resetPolicy.requests[0]!
    const resetPath = new URL(reset.path, 'https://proof.example')
    const resetResponse = await hostRequest('POST', resetPath.pathname, reset.body)
    assert.equal(resetResponse.status, 200, await resetResponse.clone().text())
    assert.equal((await readNightSetting('cancellation')).fields[0]!.value, policyDocument.fields[0]!.value)
    const publicWindow = { from: date(30), to: date(31) }
    const availability = async () => {
      const response = await hostRequest('GET', `/api/public/products/${cabin.slug}/availability`, undefined, publicWindow)
      assert.equal(response.status, 200, await response.clone().text())
      assert.ok(dashboardEvent)
      const metrics = getRequestDataMetrics(dashboardEvent)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      const calendar = await response.json() as PublicStayCalendar & { unit: string }
      assert.equal(calendar.unit, 'nights')
      return calendar
    }
    assert.equal((await availability()).nights.find(night => night.date === publicWindow.from)?.available, true)
    const added = await hostRequest('POST', '/api/dashboard/bookings', {
      product_id: cabin.id, idempotency_key: 'host-stay-batched-read', check_in_date: date(30), check_out_date: date(31),
      adults: 2, guest_name: 'Direct guest', guest_email: 'direct-guest@example.test', total_minor: 20_000,
    })
    assert.equal(added.status, 201, await added.clone().text())
    const { booking: saved } = await added.json() as { booking: { booking_id: string } }
    assert.ok(dashboardEvent)
    const createMetrics = getRequestDataMetrics(dashboardEvent)
    assert.deepEqual([createMetrics.batchRoundTrips, createMetrics.singleStatementRoundTrips], [2, 0])
    assert.ok(Number.isFinite(createMetrics.phases.auth_session))
    const persisted = await getStay(db, manager, saved.booking_id)
    assert.deepEqual([persisted.status, persisted.check_in_date, persisted.check_out_date], ['confirmed', date(30), date(31)])
    assert.equal(await claims(saved.booking_id), 1)
    assert.equal((await availability()).nights.find(night => night.date === publicWindow.from)?.available, false)
    const mixed = { product_ids: JSON.stringify([cabin.id]), from: date(30), to: date(32) }
    const mixedSummary = await readNightSetting('summary', mixed)
    assert.ok(mixedSummary.rows.find(row => row.id === 'night-price')?.to)
    assert.equal(mixedSummary.documents, undefined)
    for (const concern of ['price', 'minimum']) {
      const { commit } = await readNightSetting(concern, mixed)
      assert.ok(commit?.kind === 'submit_request')
      assert.deepEqual(commit.base?.booked, { [cabin.id]: [date(30)] })
    }

    const details = await hostRequest('GET', `/api/dashboard/bookings/${saved.booking_id}`)
    assert.equal(details.status, 200, await details.clone().text())
    const reopened = await details.json()
    assert.equal(reopened.booking.status, 'confirmed')
    // A confirmed stay still to come can also move to another home.
    assert.deepEqual(reopened.booking.available_actions, ['edit', 'cancel', 'move_home'])
    assert.equal(reopened.can_message_guest, true)
    const detailMetrics = getRequestDataMetrics(dashboardEvent)
    assert.deepEqual([detailMetrics.batchRoundTrips, detailMetrics.singleStatementRoundTrips], [1, 0],
      'the scoped access lookup and reservation share one batch')

    const updated = await hostRequest('PATCH', `/api/dashboard/bookings/${saved.booking_id}`, {
      version: persisted.version, check_in_date: date(31), check_out_date: date(33), guest_name: 'Edited guest',
    })
    assert.equal(updated.status, 200, await updated.clone().text())
    assert.ok(dashboardEvent)
    const editMetrics = getRequestDataMetrics(dashboardEvent)
    assert.deepEqual([editMetrics.batchRoundTrips, editMetrics.singleStatementRoundTrips], [2, 0])
    assert.ok(Number.isFinite(editMetrics.phases.auth_session))
    const changed = await getStay(db, manager, saved.booking_id)
    assert.deepEqual([changed.guest_name, changed.guest_email, changed.check_in_date, changed.check_out_date, changed.version],
      ['Edited guest', 'direct-guest@example.test', date(31), date(33), persisted.version + 1])
    for (const guest_email of [null, '', '   ']) {
      const refused = await hostRequest('PATCH', `/api/dashboard/bookings/${saved.booking_id}`, { version: changed.version, guest_email })
      assert.equal(refused.status, 422, await refused.clone().text())
      assert.partialDeepStrictEqual(await refused.json(), { data: { code: 'GUEST_EMAIL_REQUIRED', field: 'guest_email' } })
    }
    assert.deepEqual(await getStay(db, manager, saved.booking_id), changed)
    assert.equal(await claims(saved.booking_id), 2)

    // An infant is not counted in the party, for the host or for the person who cleans the home, as Airbnb counts guests.
    const lodge = await home(db, env, { name: 'Lodge', location: 'lake-site', member: `m-${CLEANER}` })
    const family = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'family', check_in_date: date(40), check_out_date: date(42), ...guest, guest_name: 'Priya Nair', children: 1, infants: 1 })
    await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(CLEANER, CLEANER, CLEANER, await hashPassword(password)).run()
    const cleanerToken = (await createAuth(env).api.signInEmail({ body: { email: `${CLEANER}@example.test`, password }, asResponse: true })).headers.get('set-auth-token')!
    const screen = async (path: string, as = token) => {
      const response = await dashboard.request(Object.assign(new Request(`https://proof.example${path}`, { headers: { authorization: `Bearer ${as}`, 'accept-language': 'en' } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    for (const as of [token, cleanerToken]) {
      const record = await screen(bookingScreenEndpoint(ORG, family.id, 'detail'), as)
      assert.equal(record.rows.find(row => row.id === 'summary')?.avatars_more?.label, '+2')
      assert.equal(record.rows.find(row => row.id === 'party')?.label, '3 guests')
    }
    // A stay's money is said once: with nothing paid, or all of it, the total and where it stands; once part is paid, what was paid and what is left as well.
    const money = async () => (await screen(bookingScreenEndpoint(ORG, family.id, 'detail'))).rows.filter(row => ['total', 'paid', 'balance'].includes(row.id)).map(row => [row.id, row.value, ...row.lines ?? []])
    assert.deepEqual(await money(), [['total', '$450.00', 'Unpaid']])
    const part = await recordStayPayment(db, env, manager, family.id, { amount_minor: 20_000, method: 'cash', paid_on: NOW.slice(0, 10), idempotency_key: 'family-part' })
    assert.deepEqual(await money(), [['total', '$450.00', 'Partly paid'], ['paid', '$200.00'], ['balance', '$250.00']])
    await deleteStayPayment(db, env, manager, family.id, part.payment.id)
    // A payment names the home the guest was moved to, whatever it was made for.
    await db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, captured_amount, capture_balance_json, price_snapshot_json, created_at, updated_at)
      VALUES ('family-paid', ?, 'acct_seller', 0, 'booking', ?, 'USD', 45000, 45000, '{"currency":"USD","amount":45000,"deducted_fee_amount":1335,"net":43665}', '{"title":"Cabin"}', ?, ?)`).bind(ORG, family.id, NOW, NOW).run()
    assert.deepEqual(await money(), [['total', '$450.00', 'Paid']])
    // With part of it refunded it is not plain Paid: the amount paid, the refund and the net after refunds add up on the screen.
    await db.prepare("UPDATE payments SET refunded_amount = 6000 WHERE id = 'family-paid'").run()
    const refunded = (await screen(bookingScreenEndpoint(ORG, family.id, 'detail'))).rows.filter(row => ['total', 'paid', 'refunded', 'net', 'balance'].includes(row.id)).map(row => [row.label, row.value, ...row.lines ?? []])
    assert.deepEqual(refunded.slice(1), [['Amount paid', '$450.00'], ['Refunded', '$60.00'], ['Net (after refunds)', '$390.00'], ['Balance', '$0.00']])
    assert.deepEqual(refunded[0]!.slice(1), ['$450.00', 'Partially refunded'])
    // The itinerary means the same by "Amount paid": what was paid, with the refund and the net on their own lines.
    const itinerary = stayItinerary(await getStay(db, manager, family.id), { name: 'Cabin', organization_name: 'Acme', location: null, photo_urls: [], host: null, arrival_guide: null, house_rules: [], check_in_time: null, check_out_time: null }, 'CODE')
    assert.deepEqual([itinerary.paid, itinerary.refunded, itinerary.net], [45_000, 6_000, 39_000].map(amount => [{ amount, currency: 'USD' }]))
    await db.prepare("UPDATE payments SET refunded_amount = 0 WHERE id = 'family-paid'").run()
    const paidToday = { from: addLocalDays(NOW.slice(0, 10), -1), through: NOW.slice(0, 10) }
    await moveStay(db, env, manager, family.id, { version: family.version, product_id: lodge.id }, 'en')
    const detail = await screen(purchaseScreenEndpoint(ORG, 'family-paid', 'detail'))
    const opening = detail.rows.find(row => row.id === 'summary')!
    assert.deepEqual([detail.title, opening.label, opening.summary, opening.lines, detail.rows.find(row => row.id === 'booking')?.summary],
      ['$436.65', 'Priya Nair', `Home · ${formatCalendarRange(date(40), date(42), 'en')}`, ['Lodge'], family.id.slice(0, 8).toUpperCase()])
    assert.equal(detail.rows.find(row => row.id === 'state')?.lines, undefined)
    const ledger = (doc: typeof detail) => doc.rows.filter(row => row.group === 'payments' && row.value).map(row => [row.label, row.value])
    assert.deepEqual(ledger(detail), [['Amount paid', '$450.00'], ['Service fee', '-$13.35'], ['Total (USD)', '$436.65']])
    // The label names the recipient of the refund note.
    const form = await screen(purchaseScreenEndpoint(ORG, 'family-paid', 'refund', { payment: 'family-paid' }))
    const note = form.fields.find(field => field.key === 'note')
    assert.deepEqual([form.lead, note?.label, note?.hint], [undefined, 'Note to Priya', undefined])
    // Two months of rent on one lease with no last month read as two different payments wherever money is listed or given back.
    const villa = await home(db, env, { name: 'Villa', location: 'lake-site' })
    await updateStayHome(env, db, manager, villa.id, { timezone: 'UTC' }, 'en')
    const [first, second, third, end] = [1, 2, 3, 4].map(ahead => { const day = new Date(`${date(0).slice(0, 7)}-01T00:00:00Z`); day.setUTCMonth(day.getUTCMonth() + ahead); return day.toISOString().slice(0, 10) }) as [string, string, string, string]
    const month = (from: string, next: string) => `Villa · ${formatCalendarRange(from, addLocalDays(next, -1), 'en')}`
    const lease = await createStay(db, env, manager, { product_id: villa.id, idempotency_key: 'rent-months', check_in_date: first, check_out_date: end, ...guest, guest_name: 'Élise Đặng' })
    await updateStay(db, env, manager, lease.id, { version: lease.version, monthly_rate_minor: 180_000, rent_due_day: 1, rent_full_installments: true, rent_ongoing: true, rent_first_due_on: first }, 'en')
    const rentPayments = [['rent-second', second, third, '2026-10-13T23:59:59.000Z', 'Oct 13, 2026'], ['rent-third', third, end, NOW, 'Oct 14, 2026']] as const
    for (const [id, period_start, period_end, refundedAt] of rentPayments) {
      await db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, captured_amount, refunded_amount, price_snapshot_json, created_at, updated_at)
        VALUES (?, ?, 'acct_seller', 0, 'booking', ?, 'USD', 180000, 180000, 5000, ?, ?, ?)`)
        .bind(id, ORG, lease.id, JSON.stringify({ title: `Rent · ${period_start} to ${period_end}`, installment: { period_start, period_end } }), NOW, NOW).run()
      await db.prepare("INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at) VALUES (?, ?, ?, 5000, 'requested_by_customer', 'succeeded', ?, ?)").bind(`refund-${id}`, id, id, refundedAt, NOW).run()
    }
    await recordStayPayment(db, env, manager, lease.id, { idempotency_key: 'rent-first', amount_minor: 180_000, period_start: first, method: 'cash', paid_on: NOW.slice(0, 10) })
    for (const action of ['refund', 'cancel_booking']) await db.prepare("INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, expires_at) VALUES (?, ?, ?, 'rent-second', ?, NULL, '2999-01-01T00:00:00.000Z')").bind(`approve-${action}`, ORG, OWNER, action).run()
    const refunds = await screen(earningsScreenEndpoint(ORG, 'refunds'))
    assert.deepEqual(refunds.rows.filter(row => row.label === 'Élise Đặng').map(row => row.summary).sort(), [month(second, third), month(third, end)].sort())
    // The home's midnight changes the refund day on both screens while it is still the previous day for the business.
    for (const [id, from, through, , refundedOn] of rentPayments) {
      const payment = await screen(purchaseScreenEndpoint(ORG, id, 'detail'))
      assert.deepEqual(ledger(payment), [[month(from, through).replace('Villa · ', ''), '$1,800.00'], ['Refund sent', '-$50.00'], ['Total (USD)', '$1,750.00']])
      assert.deepEqual(refunds.rows.find(row => row.id === `refund-${id}`)?.lines, [`Refunded · ${refundedOn}`])
      assert.equal(payment.rows.find(row => row.id === `${id}-refund-${id}`)?.summary, refundedOn)
    }
    // Transactions gives each payment its day, what happened and who paid in one line, and what the business receives of it, as the payment's own page totals it; the foot holds their total and the export. Two months of rent are one home's earnings.
    const paidOn = { year: NOW.slice(0, 4), month: NOW.slice(0, 7) }
    // The list names the year once it is not the business's current one.
    const paidDay = (day: number) => `Oct ${day}${new Intl.DateTimeFormat('en', { timeZone: 'America/Denver', year: 'numeric' }).format() === paidOn.year ? '' : `, ${paidOn.year}`}`
    const transactions = await screen(earningsScreenEndpoint(ORG, 'transactions', paidToday))
    // Midnight on 14 October in UTC is the evening of the 13th in the business's clock; the host recorded the cash on its own 14th.
    assert.deepEqual(transactions.rows.filter(row => row.group === 'transactions').map(row => [row.label, row.summary, row.value, row.image, row.lines, row.value_detail]), [
      [paidDay(14), 'Cash · Élise Đặng', '$1,800.00', undefined, undefined, undefined],
      [paidDay(13), 'Refunded $50.00 · Élise Đặng', '$1,750.00', undefined, undefined, undefined],
      [paidDay(13), 'Refunded $50.00 · Élise Đặng', '$1,750.00', undefined, undefined, undefined],
      [paidDay(13), 'Paid · Priya Nair', '$436.65', undefined, undefined, undefined],
    ])
    assert.deepEqual([transactions.footer_action?.label, transactions.footer_action?.lines, transactions.footer_action?.action?.kind], ['Export CSV', ['$5,736.65 USD'], 'download'])
    // A search keeps a guest's own lines, card and recorded, in any letter case, and the total at the foot is theirs. A guest whose stay another person paid for is found by either name.
    await db.prepare("UPDATE payments SET buyer_user_id = ? WHERE id = 'family-paid'").bind(CLEANER).run()
    for (const [q, lines, total] of [['élise', 3, '$5,300.00 USD'], ['ĐẶNG', 3, '$5,300.00 USD'], ['priya', 1, '$436.65 USD'], [family.id.slice(0, 8).toUpperCase(), 1, '$436.65 USD']] as const) {
      const found = await screen(earningsScreenEndpoint(ORG, 'transactions', { ...paidToday, q }))
      assert.deepEqual([found.rows.filter(row => row.group === 'transactions').length, found.footer_action?.lines], [lines, [total]], q)
    }
    // Its line and its page both name the guest; the page adds who paid.
    const other = await screen(purchaseScreenEndpoint(ORG, 'family-paid', 'detail'))
    const payer = await db.prepare('SELECT name FROM user WHERE id = ?').bind(CLEANER).first<string>('name')
    assert.deepEqual([(await screen(earningsScreenEndpoint(ORG, 'transactions', paidToday))).rows.find(row => row.id === 'family-paid')?.summary, other.rows.find(row => row.id === 'summary')?.label, other.rows.find(row => row.id === 'payer')?.label],
      ['Paid · Priya Nair', 'Priya Nair', `Paid by ${payer}`])
    // The landing draws the chosen month alone, a bar for each of its sources, and opens Performance; it lists no payments.
    const landing = await screen(earningsScreenEndpoint(ORG, 'index', paidOn))
    const [card] = landing.cards!
    assert.deepEqual([card!.value, card!.columns!.map(column => [column.label, column.value]), card!.to], ['$5,736.65', [['Paid', '$5,736.65']], `/dashboard/${ORG}/earnings/performance?month=${paidOn.month}`])
    assert.deepEqual(card!.chart!.bars.map(bar => [bar.height, bar.to]), [[100, undefined]])
    assert.deepEqual(landing.rows.filter(row => row.group !== 'help').map(row => [row.id, row.summary]), [['payments', undefined], ['booking-value', undefined], ['transactions', undefined], ['refunds', undefined]])
    // Card and recorded payments are one month's money, net of refunds and fees: one given back whole, either way it was paid, is not counted, averaged or listed.
    await db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, captured_amount, refunded_amount, price_snapshot_json, created_at, updated_at)
      VALUES ('given-back', ?, 'acct_seller', 0, 'booking', 'USD', 30000, 30000, 30000, '{"title":"Boat trip"}', ?, ?)`).bind(ORG, NOW, NOW).run()
    for (const [id, amount] of [['cash-in', 5000], ['cash-back', -5000]] as const) await db.prepare(`INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, idempotency_key, created_by)
      VALUES (?, ?, ?, ?, 'USD', 'cash', ?, 'payment', ?, ?)`).bind(id, ORG, saved.booking_id, amount, NOW.slice(0, 10), id, OWNER).run()
    const performance = await screen(earningsScreenEndpoint(ORG, 'performance', paidOn))
    assert.deepEqual(performance.cards!.find(card => card.id === 'selected-month')!.details![1]!.rows.map(row => [row.label, row.value]), [['Payments', '4'], ['Average payment', '$1,434.16']])
    assert.deepEqual(performance.rows.filter(row => row.group === 'items' && !row.footnote).map(row => [row.label, row.value, row.summary]), [['Villa', '$5,300.00', '92.4%'], ['Lodge', '$436.65', '7.6%']])
    assert.deepEqual(performance.cards!.find(card => card.id === 'selected-month')!.columns!.map(column => [column.label, column.value]), [['Paid', '$5,736.65'], ['Total (USD)', '$5,736.65']])
    // Only money that is counted is averaged: a refund of an earlier month's rent and a month given back are not. A refund gives back the latest receipt before it, so of the cabin's three only the one not returned counts.
    await db.batch([
      ...([['month-in', saved.booking_id, 5000, first], ['month-back', saved.booking_id, -5000, first], ['rest', saved.booking_id, 20000, null],
        ['earlier-back', family.id, -180000, null]] as const).map(([id, booking, amount, period]) =>
        db.prepare(`INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, period_start, idempotency_key, created_by)
          VALUES (?, ?, ?, ?, 'USD', 'other', ?, 'payment', ?, ?, ?)`).bind(id, ORG, booking, amount, NOW.slice(0, 10), period, id, OWNER)),
    ])
    const netted = await screen(earningsScreenEndpoint(ORG, 'performance', paidOn))
    assert.deepEqual(netted.cards!.find(card => card.id === 'selected-month')!.details![1]!.rows.map(row => [row.label, row.value]), [['Payments', '5'], ['Average payment', '$1,187.33']])
    assert.deepEqual(netted.rows.filter(row => row.group === 'items' && !row.footnote).map(row => [row.label, row.value, row.summary]),
      [['Villa', '$5,300.00', '96.4%'], ['Cabin', '$200.00', '3.6%'], ['Lodge', '-$1,363.35', undefined]])
    assert.deepEqual(netted.cards!.find(card => card.id === 'selected-month')!.columns!.map(column => [column.label, column.value]), [['Paid', '$4,136.65'], ['Total (USD)', '$4,136.65']])
    const approvalFor = async (action: string) => (await screen(earningsScreenEndpoint(ORG, 'refund-approval', { id: `approve-${action}` }))).rows.find(row => row.id === 'subject')?.value
    assert.equal(await approvalFor('refund'), month(second, third))
    // Cancelling gives back every month, so it names the lease: the day it began and no checkout.
    assert.equal(await approvalFor('cancel_booking'), `Villa · ${formatCalendarRange(first, first, 'en')}`)
    // Only a refund Stripe has confirmed is money returned: one it refused, one that failed and any number on their way leave what was received as it was, everywhere it is shown.
    const unconfirmed: Array<[string, string]> = []
    for (const [id, amount, status, label, value] of [['refused', null, 'failed', 'Refund failed', 'Everything still held for this payment'], ['failed', 45_000, 'failed', 'Refund failed', '$450.00'],
      ['part-back', 10_000, 'pending', 'Refund on its way', '$100.00'], ['rest-back', null, 'queued', 'Refund on its way', 'Everything still held for this payment']] as const) {
      await db.prepare("INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at) VALUES (?, 'family-paid', ?, ?, 'business', ?, ?, ?)").bind(id, id, amount, status, NOW, NOW).run()
      unconfirmed.push([label, value])
    }
    const byLine = (lines: Array<[string, string]>) => lines.map(line => line.join(' ')).sort()
    assert.deepEqual(byLine(ledger(await screen(purchaseScreenEndpoint(ORG, 'family-paid', 'detail'))) as Array<[string, string]>), byLine([['Amount paid', '$450.00'], ...unconfirmed, ['Service fee', '-$13.35'], ['Total (USD)', '$436.65']]))
    assert.equal((await screen(earningsScreenEndpoint(ORG, 'transactions', paidToday))).rows.find(row => row.id === 'family-paid')?.value, '$436.65')
    assert.deepEqual((await screen(earningsScreenEndpoint(ORG, 'performance', paidOn))).cards!.find(card => card.id === 'selected-month')!.columns!.map(column => [column.label, column.value]), [['Paid', '$4,136.65'], ['Total (USD)', '$4,136.65']])

    const [created, edited] = await Promise.all([
      hostRequest('POST', '/api/dashboard/bookings', {
        product_id: cabin.id, idempotency_key: 'host-stay-on-channel-night', check_in_date: date(24), check_out_date: date(25),
        adults: 2, guest_name: 'Another guest', guest_email: 'another-guest@example.test', total_minor: 20_000,
      }),
      hostRequest('PATCH', `/api/dashboard/bookings/${hostStay.id}`, { version: hostStay.version, check_in_date: date(23), check_out_date: date(24) }),
    ])
    for (const result of [created, edited]) {
      assert.equal(result.status, 409, await result.clone().text())
      assert.equal((await result.json()).data?.code, 'STAY_OVERLAP')
    }
    assert.equal(await db.prepare("SELECT id FROM bookings WHERE organization_id=? AND idempotency_key='host-stay-on-channel-night'").bind(ORG).first('id'), null)
    const unchangedStay = await getStay(db, manager, hostStay.id)
    assert.deepEqual([unchangedStay.check_in_date, unchangedStay.version], [date(28), hostStay.version])
    const adjacent = await submit('stay-ota-adjacent', 25)
    assert.equal((await decide(adjacent, 'confirm')).ok, true)
    assert.equal((await getStay(db, manager, adjacent.id)).request_status, 'awaiting_payment')

    const readStaySettings = async (section: string, category: string) => {
      const path = `/dashboard/${ORG}/calendar/settings/stay${section}?${new URLSearchParams({ product_id: cabin.id, category })}`
      const response = await hostRequest('GET', '/api/dashboard/bookings/calendar', undefined, { view: 'settings', path })
      assert.equal(response.status, 200, await response.clone().text())
      const metrics = getRequestDataMetrics(dashboardEvent!)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const homePath = `/api/dashboard/stay-homes/${cabin.id}`
    const emptyDiscounts = await readStaySettings('', 'discounts')
    assert.deepEqual(emptyDiscounts.rows.map(row => [row.id, row.label, row.summary, row.value]), [
      ['weekly', 'Weekly discount', 'For 7 nights or more', undefined],
      ['monthly', 'Monthly discount', 'For 28 nights or more', undefined],
      ['last-minute', 'Last-minute discount', undefined, undefined],
      ['early-bird', 'Early-bird discount', undefined, undefined],
      ['trip-length', 'Length-of-stay discount', undefined, undefined],
    ])
    for (const card of emptyDiscounts.rows.filter(row => row.id === 'last-minute' || row.id === 'early-bird')) {
      const empty = await readStaySettings('/' + card.id, 'discounts')
      assert.equal(empty.lead, undefined)
      assert.deepEqual(empty.rows.map(row => row.label), ['Add discount'])
    }

    const pricing_rules = [
      { rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 3, price_change: 10 },
      { rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 7, price_change: 15 },
      { rule_type: 'BOOKED_BEYOND_AT_LEAST_X_DAYS', threshold_one: 90, price_change: 12 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 20 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28, price_change: 25 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 4, price_change: 18 },
    ]
    const configured = await hostRequest('PATCH', homePath, { timezone: 'UTC', calendar_rules: { pricing_rules } })
    assert.equal(configured.status, 200, await configured.clone().text())
    const discounts = await readStaySettings('', 'discounts')
    // Weekly and monthly read as their editors do, the stay's total at the discounted rate; trip length lists the other lengths.
    assert.deepEqual(discounts.rows.map(row => [row.id, row.value, row.value_detail, row.lines]), [
      ['weekly', '20%', '$840 for 7 nights before fees', undefined],
      ['monthly', '25%', '$3,150 for 28 nights before fees', undefined],
      ['last-minute', undefined, undefined, ['10% · For bookings made 3 days or less before arrival', '15% · For bookings made 7 days or less before arrival']],
      ['early-bird', undefined, undefined, ['12% · For bookings made at least 3 months before arrival']],
      ['trip-length', undefined, undefined, ['18% · For stays of 4 nights or more']],
    ])
    const lastMinute = await readStaySettings('/last-minute', 'discounts')
    assert.deepEqual(lastMinute.rows.map(row => row.label), ['10% off', '15% off', 'Add another'])

    const duplicate = await hostRequest('PATCH', homePath, { calendar_rules: { pricing_rules: [...pricing_rules, pricing_rules[3]] } }, {}, 'fr')
    assert.equal(duplicate.status, 422, await duplicate.clone().text())
    assert.partialDeepStrictEqual(await duplicate.json(), {
      message: 'Une réduction de ce type utilise déjà cette durée. Modifiez la réduction existante ou choisissez un autre nombre.',
      data: { code: 'INVALID_DETAIL', field: 'calendar_rules.pricing_rules' },
    })
    const quote = async (offset: number, nights = 2) => {
      const response = await hostRequest('GET', `/api/public/products/${cabin.slug}/quote`, undefined, {
        check_in_date: date(offset), check_out_date: date(offset + nights), adults: '2',
      })
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json() as { quote: StayQuote }).quote.nightly.map(night => night.price_minor)
    }
    // Both last-minute rules qualify on day 3. The 15% rule wins on its own.
    assert.deepEqual(await quote(3), [12_750, 12_750])
    assert.deepEqual(await quote(40, 3), [15_000, 15_000, 15_000])
    assert.deepEqual(await quote(40, 4), [12_300, 12_300, 12_300, 12_300])

    for (const [section, eligible, ineligible, nightly, preview] of [
      ['last-minute', 7, 8, 12_750, '$127.50'],
      ['early-bird', 90, 89, 13_200, '$132'],
    ] as const) {
      const response = await hostRequest('GET', '/api/dashboard/catalog', undefined, {
        document: 'true', view: 'listing', product_id: cabin.id, screen: `price/${section}`,
      })
      assert.equal(response.status, 200, await response.clone().text())
      const editor = catalogScreenDocumentSchema.parse(await response.json())
      assert.ok(editor.rows.some(row => row.lines?.includes(`${preview} per night at your base rate with this discount`)))
      assert.deepEqual(await quote(eligible), [nightly, nightly])
      assert.deepEqual(await quote(ineligible), [15_000, 15_000])
    }

    for (const [stored, displayed, percent, price, default_max_nights] of [[-81.4, '-81', '-81%', '$28', 21], [71.94, '72', '+72%', '$258', 22]] as const) {
      // Seed the migration's persisted representation. Host edits are limited to ±50%.
      await db.prepare('UPDATE product_booking_configs SET weekend_adjustment_percent = ? WHERE product_id = ?').bind(stored, cabin.id).run()
      const weekend = await readStaySettings('/weekend', 'pricing')
      assert.equal(weekend.fields[0]?.value, displayed)
      assert.equal(weekend.fields[0]?.figure?.consequence?.saved_percent, stored)
      assert.partialDeepStrictEqual((await readStaySettings('', 'pricing')).rows.find(row => row.id === 'weekend'), { value: percent, value_align: 'end', summary: `${price} for Fri and Sat` })
      const listingPrice = await hostRequest('GET', '/api/dashboard/catalog', undefined, { document: 'true', view: 'listing', product_id: cabin.id, screen: 'price' })
      assert.equal(listingPrice.status, 200, await listingPrice.clone().text())
      assert.equal(catalogScreenDocumentSchema.parse(await listingPrice.json()).rows.find(row => row.id === 'weekend')?.summary, `${percent} · ${price}`)

      const maximum = await readStaySettings('/maximum-nights', 'availability')
      assert.equal(maximum.commit?.kind, 'submit_request')
      if (maximum.commit?.kind !== 'submit_request') throw new Error('Missing maximum nights form')
      const savedMaximum = await hostRequest(maximum.commit.method as 'PATCH', maximum.commit.path,
        catalogRequestBody(maximum.commit.base, maximum.fields, [{ key: maximum.fields[0]!.key, value: default_max_nights }], {}))
      assert.equal(savedMaximum.status, 200, await savedMaximum.clone().text())
      assert.deepEqual((await getProduct(db, ORG, cabin.id)).stay?.calendar_rules, { pricing_rules, default_max_nights, weekend_adjustment_percent: stored })
    }
  } finally {
    await runtime.dispose()
  }
})

test('All Homes reads the same Unlisted status and red tone as the listing editor', async () => {
  const { runtime, db, env } = await boot()
  try {
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const password = 'LocalHostBookingProof123!'
    await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(OWNER, OWNER, OWNER, await hashPassword(password)).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: `${OWNER}@example.test`, password }, asResponse: true })
    const token = login.headers.get('set-auth-token')
    assert.ok(token)
    const app = new H3()
    app.get('/api/dashboard/bookings/calendar', dashboardCalendarRoute)
    const query = new URLSearchParams({ org: ORG, unit: 'nights', ...stayWindow })
    const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/bookings/calendar?${query}`, {
      headers: { authorization: `Bearer ${token}`, 'accept-language': 'en' },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(response.status, 200, await response.clone().text())
    const { homes } = await response.json() as { homes: Array<{ home: { product_id: string }; status_label?: string; status_tone?: string }> }
    const homeRow = homes.find(row => row.home.product_id === cabin.id)
    assert.deepEqual([homeRow?.status_label, homeRow?.status_tone], ['Unlisted', 'error'])
  } finally {
    await runtime.dispose()
  }
})

test('standing stay restrictions survive a calendar save and use the home’s weekday at midnight', async t => {
  const { runtime, db, env } = await boot()
  try {
    // UTC is still Saturday when Sunday starts in Bangkok.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-08-14T17:00:00.000Z') })
    await db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG).run()
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${OWNER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { timezone: 'Asia/Bangkok', check_in_time: '00:00', cancellation_policy: 'moderate', long_term_cancellation_policy: 'firm' })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })

    const password = 'LocalHostBookingProof123!'
    await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(OWNER, OWNER, OWNER, await hashPassword(password)).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: `${OWNER}@example.test`, password }, asResponse: true })
    const token = login.headers.get('set-auth-token')
    assert.equal(login.status, 200)
    assert.ok(token)
    const app = new H3()
    let requestEvent: H3Event | undefined
    app.use(event => { requestEvent = event; event.context.organizationId = ORG })
    app.get('/api/dashboard/bookings/calendar', dashboardCalendarRoute)
    app.post('/api/dashboard/bookings', dashboardBookingCreateRoute)
    app.put('/api/editor/organizations/:organization_id/products/:product_id/booking', bookingConfigRoute)
    app.get('/api/public/products/:slug/availability', publicAvailabilityRoute)
    app.get('/api/public/products/:slug/quote', publicQuoteRoute)
    app.post('/api/public/products/:slug/book', publicBookingRoute)
    app.get('/api/dashboard/stay-homes/nights', stayNightsRoute)
    app.post('/api/dashboard/stay-homes/nights', saveStayNightsRoute)
    const call = (path: string, method = 'GET', body?: object) => app.request(Object.assign(new Request(new URL(path, 'https://proof.example'), {
      method, headers: { authorization: `Bearer ${token}`, origin: 'https://proof.example', 'content-type': 'application/json', 'accept-language': 'en', 'cf-connecting-ip': '192.0.2.61' },
      body: JSON.stringify(body),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const settings = `/dashboard/${ORG}/calendar/settings/stay`
    const document = async (path: string) => {
      const response = await call('/api/dashboard/bookings/calendar?' + new URLSearchParams({ view: 'settings', path }))
      assert.equal(response.status, 200, await response.clone().text())
      const metrics = getRequestDataMetrics(requestEvent!)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const index = `${settings}?${new URLSearchParams({ product_id: cabin.id, category: 'availability' })}`
    const before = (await document(index)).rows.find(row => row.id === 'restricted-check-in-checkout')!
    assert.deepEqual([before.label, before.summary], ['More availability settings', 'Restrict check-in and checkout days'])
    const editor = await document(before.to!)
    assert.deepEqual(editor.fields.map(field => [field.key, field.choices?.length, field.values]), [
      ['restricted_checkin_weekdays', 7, []], ['restricted_checkout_weekdays', 7, []],
    ])
    const saveDocument = (document: CatalogScreenDocument, picks: Readonly<Record<string, string>>, selections: Readonly<Record<string, string[]>>) => {
      const { commit, fields } = document
      assert.equal(commit?.kind, 'submit_request')
      if (commit?.kind !== 'submit_request') throw new Error('Missing calendar form')
      const draft = Object.fromEntries(fields.map(field => [field.key, picks[field.key] ?? field.value]))
      const sent = fields.map(field => field.kind === 'tags'
        ? catalogListField(field, selections[field.key] ?? field.values!)
        : { key: field.key, value: draft[field.key] })
      return call(commit.path, commit.method, catalogRequestBody(commit.base, fields, sent, draft))
    }
    const selected = editor.fields.map((field, index) => [field.key, [field.choices!.find(choice => choice.label === (index === 0 ? 'Sunday' : 'Wednesday'))!.value]] as const)
    const saved = await saveDocument(editor, {}, Object.fromEntries(selected))
    assert.equal(saved.status, 200, await saved.clone().text())
    assert.deepEqual((await document(before.to!)).fields.map(field => field.values), [['0'], ['3']])
    const product = await getProduct(db, ORG, cabin.id)
    assert.partialDeepStrictEqual(product.stay, { restricted_checkin_weekdays: [0], restricted_checkout_weekdays: [3] })

    const start = '2027-08-15'
    const monday = '2027-08-16'
    const tuesday = '2027-08-17'
    const wednesday = '2027-08-18'
    assert.equal(await db.prepare('SELECT date FROM product_nights WHERE product_id = ? AND date = ?').bind(cabin.id, start).first(), null)
    const root = `/api/public/products/${cabin.slug}`
    const calendar = await call(`${root}/availability?from=${start}&to=${wednesday}`)
    assert.equal(calendar.status, 200, await calendar.clone().text())
    const availability = await calendar.json() as PublicStayCalendar
    assert.equal(availability.home.today, start)
    assert.deepEqual(availability.nights.map(night => [night.date, night.closed_to_arrival, night.closed_to_departure]), [
      [start, true, false], [monday, false, false], [tuesday, false, false], [wednesday, false, true],
    ])
    const quote = (checkIn: string, checkOut: string) => call(`${root}/quote?check_in_date=${checkIn}&check_out_date=${checkOut}&adults=2`)
    const refused = async (response: Response, code: string, field: string) => {
      assert.equal(response.status, 422, await response.clone().text())
      assert.partialDeepStrictEqual(await response.json(), { data: { code, field } })
    }
    await refused(await quote(start, tuesday), 'STAY_CLOSED_TO_ARRIVAL', 'check_in_date')
    await refused(await quote(monday, wednesday), 'STAY_CLOSED_TO_DEPARTURE', 'check_out_date')
    await refused(await call(`${root}/book`, 'POST', {
      check_in_date: start, check_out_date: tuesday, adults: 2, guest_name: guest.guest_name, guest_email: 'guest@example.com',
      guest_phone: '+12025550123', idempotency_key: 'guest-restricted-arrival',
    }), 'STAY_CLOSED_TO_ARRIVAL', 'check_in_date')
    const offered = await quote(monday, '2027-08-19')
    assert.equal(offered.status, 200, await offered.clone().text())
    const { quote: guestQuote } = await offered.json() as { quote: { check_in_date: string; check_out_date: string; nights: number; total_minor: number } }
    assert.partialDeepStrictEqual(guestQuote, { check_in_date: monday, check_out_date: '2027-08-19', nights: 3 })

    const priceRead = await call('/api/dashboard/stay-homes/nights?' + new URLSearchParams({
      org: ORG, product_ids: JSON.stringify([cabin.id]), from: monday, to: '2027-08-19', concern: 'price',
    }))
    assert.equal(priceRead.status, 200, await priceRead.clone().text())
    const priceMetrics = getRequestDataMetrics(requestEvent!)
    assert.deepEqual([priceMetrics.batchRoundTrips, priceMetrics.singleStatementRoundTrips], [1, 0])
    const priceEditor = catalogScreenDocumentSchema.parse(await priceRead.json())
    assert.equal(priceEditor.fields.find(field => field.key === 'price_minor')?.hint?.split('\n')[0],
      `Current guest total before taxes · ${formatMinorAmount(guestQuote.total_minor, 'USD', 'en', 'omit_whole_fraction')}`)

    // The selected nights' price is what a guest booking now pays, beside the price its discount lowers.
    const nightPrice = async (to = tuesday) => {
      const response = await call('/api/dashboard/stay-homes/nights?' + new URLSearchParams({ org: ORG, product_ids: JSON.stringify([cabin.id]), from: monday, to }))
      assert.equal(response.status, 200, await response.clone().text())
      const { rows } = catalogScreenDocumentSchema.parse(await response.json())
      const { value, struck_value } = rows.find(row => row.id === 'night-price')!
      return { value, struck_value }
    }
    const nightly = guestQuote.total_minor / 3
    const shown = (minor: number) => formatMinorAmount(minor, 'USD', 'en', 'omit_whole_fraction')
    assert.deepEqual(await nightPrice(), { value: shown(nightly), struck_value: undefined })
    // A selection can be refused without taking its still-readable calendar away.
    for (const id of [cabin.id, 'unavailable-home']) {
      const route = `/dashboard/${ORG}/calendar/nights?` + new URLSearchParams({ view: 'homes', product_ids: JSON.stringify([id]), from: monday, to: tuesday })
      const [grid, selection] = resolveDashboardLevels(route).map(level => level.documentPath)
      const refresh = await call(selection + '&include_calendar=true')
      assert.equal(refresh.status, id === cabin.id ? 200 : 404, await refresh.clone().text())
      const metrics = getRequestDataMetrics(requestEvent!)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      const body = await refresh.json()
      if (id !== cabin.id) assert.equal(body.data.code, 'SELECTED_NIGHTS_REFRESH_REFUSED')
      const { documents, refusals } = (id === cabin.id ? body : body.data) as { documents: Record<string, unknown>; refusals: Record<string, { status: number }> }
      const operation = catalogScreenDocumentSchema.parse(documents[grid!]).business_calendar?.operation
      assert.equal(operation?.kind, 'inventory')
      assert.ok(operation.scope?.all_homes_window.homes.some(row => row.home.product_id === cabin.id))
      if (id === cabin.id) {
        assert.deepEqual(refusals, {})
        assert.equal(catalogScreenDocumentSchema.parse(documents[selection!]).rows.find(row => row.id === 'night-price')?.value, shown(nightly))
      } else {
        assert.equal(documents[selection!], undefined)
        assert.equal(refusals[selection!]?.status, 404)
      }
    }
    await updateStayHome(env, db, manager, cabin.id, { calendar_rules: { pricing_rules: [{ rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 3, price_change: 10 }] } })
    assert.deepEqual(await nightPrice(), { value: shown(nightly * 0.9), struck_value: shown(nightly) })
    // Nights either side of the discount's reach have one saved price and two a guest pays.
    assert.deepEqual(await nightPrice('2027-08-20'), { value: 'Mixed prices', struck_value: undefined })
    await updateStayHome(env, db, manager, cabin.id, { calendar_rules: { pricing_rules: [] } })

    // Add stay fills in the selected nights only where each of them can be stayed: a night already reserved is not offered again.
    await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'held-beside-free', check_in_date: '2027-08-25', check_out_date: '2027-08-26', ...guest })
    const addStay = async (from: string, to: string) => {
      const response = await call('/api/dashboard/stay-homes/nights?' + new URLSearchParams({ org: ORG, product_ids: JSON.stringify([cabin.id]), from, to }))
      assert.equal(response.status, 200, await response.clone().text())
      const link = catalogScreenDocumentSchema.parse(await response.json()).header_actions?.find(item => item.id === 'add-stay')?.to
      return link && Object.fromEntries(new URL(link, 'https://proof.example').searchParams)
    }
    assert.partialDeepStrictEqual(await addStay('2027-08-26', '2027-08-28'), { product_id: cabin.id, check_in_date: '2027-08-26', check_out_date: '2027-08-28' })
    assert.equal(await addStay('2027-08-25', '2027-08-27'), undefined)

    const nightSettings = async (to: string) => {
      const response = await call('/api/dashboard/stay-homes/nights?' + new URLSearchParams({
        org: ORG, product_ids: JSON.stringify([cabin.id]), from: start, to, concern: 'arrival',
      }))
      assert.equal(response.status, 200, await response.clone().text())
      const metrics = getRequestDataMetrics(requestEvent!)
      assert.deepEqual([metrics.batchRoundTrips, metrics.singleStatementRoundTrips], [1, 0])
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const sunday = await nightSettings(monday)
    assert.equal(sunday.fields.some(field => field.key === 'closed_to_arrival'), false)
    const weekly = sunday.intro?.rows.find(row => row.id === `closed_to_arrival:${cabin.id}`)
    assert.equal(weekly?.summary, 'Not allowed · weekly rule · Sun')
    assert.equal(weekly?.to, before.to)
    const mixed = await nightSettings(tuesday)
    assert.equal(mixed.fields.find(field => field.key === 'closed_to_arrival')?.hint, 'Mixed')
    const closed = await saveDocument(mixed, { closed_to_arrival: 'block' }, {})
    assert.equal(closed.status, 200, await closed.clone().text())
    assert.deepEqual((await db.prepare('SELECT date, closed_to_arrival FROM product_nights WHERE product_id = ? ORDER BY date').bind(cabin.id).all()).results,
      [{ date: monday, closed_to_arrival: 1 }])

    const created = await call('/api/dashboard/bookings?org=org', 'POST', {
      product_id: cabin.id, idempotency_key: 'host-restricted-arrival', check_in_date: start, check_out_date: wednesday, ...guest,
    })
    assert.equal(created.status, 201, await created.clone().text())
    const { booking } = await created.json()
    assert.partialDeepStrictEqual(await getStay(db, manager, booking.booking_id), { check_in_date: start, check_out_date: wednesday, status: 'confirmed' })

  } finally {
    await runtime.dispose()
  }
})

test('a home with past stays is removed and kept for them, one with a stay to come is refused, one with none is deleted', { timeout: 120_000 }, async (t) => {
  const { runtime, db, env } = await boot()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-20T18:00:00.000Z') })
    const [past, coming, bare] = [await home(db, env, { name: 'Past cabin', location: 'cabin-site' }), await home(db, env, { name: 'Lake house', location: 'lake-site' }), await home(db, env, { name: 'Bare loft', location: 'lake-site' })]
    for (const id of [past.id, coming.id, bare.id]) await updateProduct(db, { env, organizationId: ORG, productId: id, actor: { actorId: OWNER }, patch: { active: true } })
    const left = await createStay(db, env, manager, { product_id: past.id, idempotency_key: 'left', check_in_date: '2026-11-01', check_out_date: '2026-11-03', ...guest })
    await createStay(db, env, manager, { product_id: coming.id, idempotency_key: 'coming', check_in_date: '2027-01-10', check_out_date: '2027-01-12', ...guest })
    const protectedHomes: Array<{ id: string; site: string }> = []
    for (const [site, slug, google] of [['first-site', 'main', null], ['google-site', 'google-site', 'google-place']]) {
      await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone, google_place_id) SELECT ?, organization_id, ?, ?, timezone, ? FROM business_locations WHERE id = 'lake-site'").bind(site, slug, site, google).run()
      const { id } = await home(db, env, { name: site!, location: site! })
      await updateProduct(db, { env, organizationId: ORG, productId: id, actor: { actorId: OWNER }, patch: { active: true } })
      await createStay(db, env, manager, { product_id: id, idempotency_key: site!, check_in_date: '2026-11-01', check_out_date: '2026-11-03', ...guest })
      protectedHomes.push({ id, site: site! })
    }
    // The Lake house syncs an Airbnb listing.
    await db.prepare("INSERT INTO product_airbnb_listings (listing_id, organization_id, product_id, channel_id, import_stage, enabled) VALUES ('lake-listing', ?, ?, 'airbnb-channel', 'complete', 1)").bind(ORG, coming.id).run()
    t.mock.timers.setTime(Date.parse('2026-12-01T18:00:00.000Z'))
    const window = { from: '2026-10-25', to: '2027-01-20' }
    const homes = async () => (await readStayCalendar(db, manager, window)).homes.map(entry => entry.home.product_id).sort()
    const listed = async () => (await listOrganizationProducts(db, { organizationId: ORG, kind: 'stay' })).map(product => product.id).sort()
    const usage = async () => (await executeBatch(db, [prepareHomesQuote(ORG).queries[0]!]))[0]!.results[0] as { used: number; drafts: number }
    const before = await usage()

    // A stay still to come refuses the removal before anything is let go: the home stays on, listed and syncing.
    await assert.rejects(deleteProduct(db, { env, organizationId: ORG, productId: coming.id, actorId: OWNER }), { status: 409 })
    assert.equal((await getProduct(db, ORG, coming.id)).active, true)
    assert.equal(await db.prepare("SELECT enabled FROM product_airbnb_listings WHERE listing_id = 'lake-listing'").first<number>('enabled'), 1)

    // A home with past stays is kept for them and removed from everything else; the stay still reads.
    assert.deepEqual(await deleteProduct(db, { env, organizationId: ORG, productId: past.id, actorId: OWNER }), { deleted: false })
    assert.equal(await db.prepare('SELECT count(*) AS n FROM products WHERE id = ?').bind(past.id).first<number>('n'), 1)
    assert(!(await homes()).includes(past.id), 'All Homes')
    assert(!(await listed()).includes(past.id), 'the catalog and list_products')
    await assert.rejects(getProduct(db, ORG, past.id), { status: 404 })
    await assert.rejects(readHomeCalendar(db, manager, { productId: past.id, ...window }), code('PRODUCT_NOT_FOUND'))
    // Neither billed nor counted as a draft to put live.
    const after = await usage()
    assert.equal(after.used + after.drafts, before.used + before.drafts - 1)
    assert.equal((await getStay(db, manager, left.id)).product_id, past.id)
    // Its dates can still be corrected, and a night added there is priced at the home it is at.
    const corrected = await updateStay(db, env, manager, left.id, { version: left.version, check_out_date: '2026-11-04' }, 'en')
    assert.deepEqual([corrected.check_out_date, corrected.total_minor, corrected.extension?.from, corrected.extension?.nights], ['2026-11-04', left.total_minor, '2026-11-03', 1])

    // Its location is kept for the stay, off the site and out of Locations.
    const places = async () => {
      const plan = prepareDashboardLocations(ORG, undefined, true)
      return plan.read(await executeBatch(db, plan.queries)).locations.map(location => location.id)
    }
    assert.equal(await db.prepare("SELECT status FROM business_locations WHERE id = 'cabin-site'").first('status'), 'inactive')
    assert(!(await places()).includes('cabin-site'))
    // The business's first location, and one linked to Google, are not retired with their home, and stay listed when their owner turns them off.
    for (const { id, site } of protectedHomes) {
      assert.deepEqual(await deleteProduct(db, { env, organizationId: ORG, productId: id, actorId: OWNER }), { deleted: false })
      assert.equal(await db.prepare('SELECT status FROM business_locations WHERE id = ?').bind(site).first('status'), 'active', site)
      assert.equal((await updateLocation(db, ORG, site, { status: 'inactive' }, OWNER, env)).status, 200)
      assert.equal(await db.prepare('SELECT status FROM business_locations WHERE id = ?').bind(site).first('status'), 'inactive', site)
      assert((await places()).includes(site), site)
    }

    // A home with no history is deleted.
    assert.deepEqual(await deleteProduct(db, { env, organizationId: ORG, productId: bare.id, actorId: OWNER }), { deleted: true })
    assert.equal(await db.prepare('SELECT count(*) AS n FROM products WHERE id = ?').bind(bare.id).first<number>('n'), 0)
    assert.deepEqual(await homes(), [coming.id])
    assert(!(await listed()).includes(bare.id))
    // Another home is at its location, which stays; a location only it used goes with it.
    assert.equal(await db.prepare("SELECT status FROM business_locations WHERE id = 'lake-site'").first('status'), 'active')
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone) SELECT 'alone-site', organization_id, 'alone-site', 'Alone', timezone FROM business_locations WHERE id = 'lake-site'").run()
    const alone = await home(db, env, { name: 'Alone loft', location: 'alone-site' })
    assert((await places()).includes('alone-site'))
    assert.deepEqual(await deleteProduct(db, { env, organizationId: ORG, productId: alone.id, actorId: OWNER }), { deleted: true })
    assert.equal(await db.prepare("SELECT count(*) AS n FROM business_locations WHERE id = 'alone-site'").first<number>('n'), 0)
    assert((await places()).includes('lake-site'))
    // A location with a job of its own is turned off with its last home, and the job stays.
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone) SELECT 'job-site', organization_id, 'job-site', 'Job site', timezone FROM business_locations WHERE id = 'lake-site'").run()
    const tended = await home(db, env, { name: 'Tended loft', location: 'job-site' })
    const owner = await taskViewer(memberAccessPrincipal({ userId: OWNER, role: 'owner', memberId: `m-${OWNER}`, organizationId: ORG } as never, { env }))
    const { task: job } = await createTask(db, owner, { kind: 'maintenance', title: 'Repair the gate', location_id: 'job-site', assigned_member_id: `m-${OWNER}`, idempotency_key: 'gate' })
    assert.deepEqual(await deleteProduct(db, { env, organizationId: ORG, productId: tended.id, actorId: OWNER }), { deleted: false })
    assert.deepEqual(await db.prepare("SELECT t.title, l.status FROM tasks t JOIN business_locations l ON l.id = t.location_id WHERE t.id = ?").bind(job.id).first(), { title: 'Repair the gate', status: 'inactive' })
  } finally {
    await runtime.dispose()
  }
})

test('a guest moved partway through a stay keeps the nights slept where they slept them; the home left is free from the move and a later cancellation frees every night', async t => {
  const { runtime, db, env } = await boot()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-01T18:00:00.000Z') })
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    // The lake sleeps one; the party is two. The host decides who sleeps where, so it is offered and takes them.
    const lake = await home(db, env, { name: 'Lake', location: 'lake-site', sleeps: 1 })
    const pond = await home(db, env, { name: 'Pond', location: 'lake-site' })
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'staying', check_in_date: '2027-03-01', check_out_date: '2027-03-04', ...guest })
    // Another guest slept at the lake on Mar 1, the first night of this stay.
    const lakeGuest = await createStay(db, env, manager, { product_id: lake.id, idempotency_key: 'lake-guest', check_in_date: '2027-02-27', check_out_date: '2027-03-02', ...guest, adults: 1, guest_name: 'Bo' })
    // Mar 2, 6 PM at the homes: the guest has slept one night.
    t.mock.timers.setTime(Date.parse('2027-03-03T01:00:00.000Z'))
    const state = async () => ({
      booking: await db.prepare('SELECT product_id, version FROM bookings WHERE id = ?').bind(stay.id).first(),
      nights: (await db.prepare('SELECT product_id, date FROM stay_nights WHERE booking_id = ? ORDER BY date').bind(stay.id).all()).results,
      tasks: await db.prepare("SELECT count(*) AS n FROM tasks WHERE dedupe_key LIKE ?").bind(`stay_ready:${stay.id}:%`).first('n'),
    })
    // The picker offers the lake as well as the pond: Bo held the lake only on nights this guest has already slept.
    const options = stayMoveOptionsQuery({ query: '?', params: [ORG] }, stay.id, { sql: '1 = 1', params: [] })
    const offered = stayMoveOptionsFrom(await db.prepare(options.query).bind(...options.params).all().then(rows => rows.results))
    assert.deepEqual(offered.filter(home => !home.taken.length && home.refusal === null).map(home => home.product_id).sort(), [lake.id, pond.id].sort())
    assert.deepEqual(offered.filter(home => home.product_id === lake.id).map(home => [home.max_guests, home.party]), [[1, 2]])
    // Bo's reservation stays in place. Its clean acquires the new arrival's deadline.
    const window = { from: '2027-02-26', to: '2027-03-05' }
    const unmoved = async () => {
      const bo = (stays: Array<{ booking_id: string; guest_name: string | null }>) => stays.filter(item => item.guest_name === 'Bo')
      const grid = await calendarPage(db, { ...window, productId: null, page: { size: 10 } })
      const gridBookings = bo(grid.stays)
      assert.equal(gridBookings.length, 1)
      assert.deepEqual(grid.segments.filter(item => item.booking_id === gridBookings[0]!.booking_id), [])
      const report = prepareBookingValueReport(ORG, 2027)
      const value = report.read(await executeBatch(db, report.queries), ORG, 'lodging', 'en').reports[0]!
      return { calendar: bo((await readStayCalendar(db, manager, window)).stays), gridBookings,
        value: value.items.filter(item => item.month === '2027-02'),
        turnovers: (await db.prepare("SELECT dedupe_key, product_id, starts_at, due_at, status FROM tasks WHERE kind = 'turnover' AND product_id = ? AND dedupe_key NOT LIKE ? ORDER BY dedupe_key").bind(lake.id, `%${stay.id}%`).all()).results }
    }
    const beforeMove = await unmoved()
    const lakeClean = { dedupe_key: `turnover:${lakeGuest.id}`, product_id: lake.id, starts_at: '2027-03-02T17:00:00.000Z', due_at: null, status: 'open' }
    assert.deepEqual(beforeMove.turnovers, [lakeClean])
    const moved = await moveStay(db, env, manager, stay.id, { version: stay.version, product_id: lake.id }, 'en')
    assert.equal(moved.product_id, lake.id)
    assert.deepEqual(await unmoved(), { ...beforeMove, turnovers: [{ ...lakeClean, due_at: '2027-03-02T23:00:00.000Z' }] })
    // Every calendar draws the stay as its part at each home: the cabin's goes on at the lake, the lake's came from the cabin.
    const parts = (stays: Array<{ booking_id: string; product_id: string; check_in_date: string; check_out_date: string }>) => stays.filter(item => item.booking_id === stay.id)
      .map(item => [item.product_id, item.check_in_date, item.check_out_date, 'segment_key' in item ? [item.continues_from, item.continues_to] : null])
    const expected = [[cabin.id, '2027-03-01', '2027-03-02', [false, true]], [lake.id, '2027-03-02', '2027-03-04', [true, false]]]
    const homesCalendar = await readStayCalendar(db, manager, window)
    assert.deepEqual(parts(homesCalendar.segments), expected)
    // `stays` keeps one entry per stay, at the home it is at now, as before the move.
    assert.deepEqual(parts(homesCalendar.stays), [[lake.id, '2027-03-01', '2027-03-04', null]])
    const cabinCalendar = await readHomeCalendar(db, manager, { productId: cabin.id, ...window })
    assert.deepEqual([parts(cabinCalendar.segments), parts(cabinCalendar.stays)], [[expected[0]], []])
    assert.deepEqual(parts((await calendarPage(db, { ...window, productId: null, page: { size: 1 } })).segments), [expected[0]])
    const grid = await calendarPage(db, { ...window, productId: null, page: { size: 10 } })
    assert.deepEqual(parts(grid.segments), expected)
    // A window that begins on the move's morning draws the departure from the cabin, also on a page the lake is not on.
    const fromMove = { from: '2027-03-02', to: '2027-03-05' }
    assert.deepEqual(parts((await calendarPage(db, { ...fromMove, productId: null, page: { size: 1 } })).segments), [expected[0]])
    assert.deepEqual(parts((await readHomeCalendar(db, manager, { productId: cabin.id, ...fromMove })).segments), [expected[0]])
    // The calendar tells parts read before a move from those after it by the booking's version.
    assert.equal(grid.records.find(record => record.id === stay.id)?.version, moved.version)
    // The window's bookings keep one row per stay, at the home it is at, for the released apps.
    assert.deepEqual(parts(grid.stays), [[lake.id, '2027-03-01', '2027-03-04', null]])
    // A cleaner reads the stay's part at each home they clean, whether or not it is the home the guest is at now, and none at another.
    await db.prepare("UPDATE member SET role = 'cleaner' WHERE organizationId = ? AND userId = ?").bind(ORG, OUTSIDER).run()
    const cleans = async (homes: string[], dates = window) => {
      await db.prepare('DELETE FROM listing_message_members WHERE organization_id = ?').bind(ORG).run()
      for (const listing of homes) await db.prepare(`INSERT INTO listing_message_members (organization_id, listing_id, member_id, access)
        SELECT organizationId, ?, id, 'tasks' FROM member WHERE organizationId = ? AND userId = ?`).bind(listing, ORG, OUTSIDER).run()
      const pages = await Promise.all([{ page: { size: 10 } }, {}].map(page => calendarPage(db, { ...dates, productId: null, ...page }, OUTSIDER)))
      return pages.map(({ segments, stays }) => [parts(segments), stays.some(item => item.booking_id === stay.id)])
    }
    const both = <T>(read: T) => [read, read]
    assert.deepEqual(await cleans([cabin.id]), both([[expected[0]], false]))
    assert.deepEqual(await cleans([lake.id]), both([[expected[1]], true]))
    assert.deepEqual(await cleans([cabin.id, lake.id]), both([expected, true]))
    assert.deepEqual(await cleans([pond.id]), both([[], false]))
    // On dates before the move the lake did not hold the stay, though it is the stay's home now.
    const before = { from: '2027-02-26', to: '2027-03-02' }
    assert.deepEqual(await cleans([lake.id], before), both([[], false]))
    assert.deepEqual(parts((await readHomeCalendar(db, manager, { productId: lake.id, ...before })).stays), [])
    // Mar 1 was slept at the cabin and stays there; the nights from Mar 2 are the lake's.
    assert.deepEqual((await state()).nights, [{ product_id: cabin.id, date: '2027-03-01' }, { product_id: lake.id, date: '2027-03-02' }, { product_id: lake.id, date: '2027-03-03' }])
    // Today, the stay is one card: the guest moves from the cabin to the lake.
    const todayPlan = prepareToday({ slug: 'org', userId: OWNER, range: 'today', now: new Date(), document: true })
    const { cards: today, document, resolved_at } = await todayPlan.read(await executeBatch(db, todayPlan.queries))
    const cards = today.filter(card => /^(move|moves-in|moves-out|staying|arrival|departure):/.test(card.id) && card.id.includes(stay.id))
    assert.deepEqual(cards.map(card => [card.id, card.line, card.headline.replace(/^.* moves /, 'moves ')]), [[`move:${stay.id}`, null, 'moves from Cabin to Lake']])
    assert.equal(localDateAt(new Date(resolved_at), 'America/Denver'), '2027-03-02')
    const { screen } = todayScreenResponseSchema.parse(document)
    const moveId = `move:${stay.id}`
    const moveCards = screen.layout.body.children?.flatMap(section => section.children ?? []).filter(card => card.id === `today-item:${moveId}`)
    assert.equal(moveCards?.length, 1)
    const moveCard = moveCards![0]!
    const headline = 'Ana’s group of 2 moves from Cabin to Lake'
    assert.equal(moveCard.children?.length, 1)
    const lead = moveCard.children![0]!
    assert.equal(lead.style, 'card_lead')
    assert.deepEqual(lead.children?.filter(node => node.kind === 'text').map(node => [node.id, node.text]), [
      [`when:${moveId}`, '10:00 AM'], [`title:${moveId}`, headline],
    ])
    const homeText = []
    const nodes = [moveCard]
    while (nodes.length) {
      const node = nodes.pop()!
      if (node.text && /Cabin|Lake/.test(node.text)) homeText.push(node.text)
      nodes.push(...node.children ?? [])
    }
    assert.deepEqual(homeText, [headline])
    assert.equal(moveCard.accessibility_label, headline)
    assert.equal(moveCard.action?.kind, 'route')
    assert.equal(moveCard.action.to, `/dashboard/org/messages/${stay.conversation_id}/reservation/${stay.id}?pane=beside&back=%2Fdashboard%2Forg`)
    // Today's clean is of the cabin the guest left, not the lake they are at.
    const left = await db.prepare('SELECT id FROM tasks WHERE dedupe_key = ?').bind(`turnover:${stay.id}:${cabin.id}:2027-03-02`).first('id')
    assert.equal(today.find(card => card.id === `task:${left}`)?.line, 'Cabin')
    // The cabin turns over on the move date; the stay's checkout turnover is the lake's.
    const turnovers = await db.prepare("SELECT dedupe_key, product_id, status FROM tasks WHERE kind = 'turnover' AND subject_id = ? ORDER BY dedupe_key").bind(stay.id).all()
    assert.deepEqual(turnovers.results, [{ dedupe_key: `turnover:${stay.id}`, product_id: lake.id, status: 'open' }, { dedupe_key: `turnover:${stay.id}:${cabin.id}:2027-03-02`, product_id: cabin.id, status: 'open' }])
    // Booked value follows the nights: the cabin keeps the night slept there, the lake the two to come; Bo's stay, never moved, reads its whole total.
    const report = prepareBookingValueReport(ORG, 2027)
    const value = report.read(await executeBatch(db, report.queries), ORG, 'lodging', 'en').reports[0]!
    assert.deepEqual(value.items.map(item => [item.month, item.product_id, item.total_minor]).sort(),
      [['2027-02', lake.id, 45_000], ['2027-03', cabin.id, 15_000], ['2027-03', lake.id, 30_000]].sort())
    assert.deepEqual(value.months.filter(month => month.total_minor).map(month => [month.month, month.total_minor, month.bookings]), [['2027-02', 45_000, 1], ['2027-03', 45_000, 1]])
    // The cabin is free from the move date and takes another guest for those nights.
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: cabin.id, from: '2027-03-01', to: '2027-03-04' })).nights.map(night => night.booking_id ?? null), [stay.id, null, null])
    const nextCabinGuest = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'after-move', check_in_date: '2027-03-02', check_out_date: '2027-03-04', ...guest, guest_name: 'Cy' })
    // The lake's member is asked to make it ready now, not at the arrival already past.
    assert.equal(await db.prepare('SELECT due_at FROM tasks WHERE dedupe_key = ?').bind(`stay_ready:${stay.id}:${lake.id}`).first('due_at'), '2027-03-03T01:00:00.000Z')
    // The guest in fact arrived a night earlier: that night was slept at the cabin, the stay's first home, not at the lake where Bo was.
    const earlier = await updateStay(db, env, manager, stay.id, { version: (await getStay(db, manager, stay.id)).version, check_in_date: '2027-02-28' }, 'en')
    assert.deepEqual((await state()).nights, [{ product_id: cabin.id, date: '2027-02-28' }, { product_id: cabin.id, date: '2027-03-01' }, { product_id: lake.id, date: '2027-03-02' }, { product_id: lake.id, date: '2027-03-03' }])
    // Extending after the occupied checkout fills a past night at the cabin the guest first held.
    t.mock.timers.setTime(Date.parse('2027-03-05T18:00:00.000Z'))
    const extended = await updateStay(db, env, manager, stay.id, { version: earlier.version, check_out_date: '2027-03-06', total_minor: 75_000 }, 'en')
    assert.deepEqual((await state()).nights.slice(-2), [{ product_id: cabin.id, date: '2027-03-04' }, { product_id: lake.id, date: '2027-03-05' }])
    const cabinClean = db.prepare('SELECT due_at FROM tasks WHERE dedupe_key = ?').bind(`turnover:${nextCabinGuest.id}`)
    assert.equal(await cabinClean.first('due_at'), '2027-03-04T23:00:00.000Z')
    // Cancelling frees every held night and refreshes the clean at the former home.
    const cancellationRequest = new H3Event(new Request('https://proof.example'))
    const measuredDb = instrumentD1(cancellationRequest, db, db)
    bindDatabaseEvents(measuredDb, env)
    await cancelStay(measuredDb, env, manager, stay.id, { version: extended.version, reason: 'Guest left', actorRole: 'owner' })
    const cancelMetrics = getRequestDataMetrics(cancellationRequest)
    assert.deepEqual([cancelMetrics.batchRoundTrips, cancelMetrics.singleStatementRoundTrips], [2, 3])
    assert.deepEqual((await state()).nights, [])
    assert.equal(await cabinClean.first('due_at'), null)
  } finally {
    await runtime.dispose()
  }
})

test('a moved stay has one move-out turnover per home and move date: a move back the same day cancels it, one a person closed stays closed, the stay cannot end before its last move, and cancelling it closes every open one', { timeout: 120_000 }, async t => {
  const { runtime, db, env } = await boot()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-01T18:00:00.000Z') })
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const lake = await home(db, env, { name: 'Lake', location: 'lake-site' })
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'moving-about', check_in_date: '2027-03-01', check_out_date: '2027-03-08', ...guest })
    // The checkout turnover first, then the move-out ones by move date.
    const jobs = async () => (await db.prepare("SELECT dedupe_key, product_id, status FROM tasks WHERE kind = 'turnover' AND subject_id = ? ORDER BY length(dedupe_key), substr(dedupe_key, -10)").bind(stay.id).all()).results
    const move = async (to: string) => moveStay(db, env, manager, stay.id, { version: (await getStay(db, manager, stay.id)).version, product_id: to }, 'en')
    const job = (productId: string, date: string, status: string) => ({ dedupe_key: `turnover:${stay.id}:${productId}:${date}`, product_id: productId, status })
    // Mar 2, 6 PM at the homes: A to B.
    t.mock.timers.setTime(Date.parse('2027-03-03T01:00:00.000Z'))
    await move(lake.id)
    assert.deepEqual(await jobs(), [{ dedupe_key: `turnover:${stay.id}`, product_id: lake.id, status: 'open' }, job(cabin.id, '2027-03-02', 'open')])
    // Back to A the same day: the guest never left the cabin, so it has no turnover; the lake, never slept at, has none either.
    await move(cabin.id)
    assert.deepEqual(await jobs(), [{ dedupe_key: `turnover:${stay.id}`, product_id: cabin.id, status: 'open' }, job(cabin.id, '2027-03-02', 'cancelled')])
    // And to B again: the cabin's turnover for that move date is open again.
    await move(lake.id)
    assert.deepEqual((await jobs()).slice(1), [job(cabin.id, '2027-03-02', 'open')])
    // The cleaner finishes it.
    const owner = await taskViewer(memberAccessPrincipal({ userId: OWNER, role: 'owner', memberId: `m-${OWNER}`, organizationId: ORG } as never, { env }))
    const cabinJob = await db.prepare('SELECT id FROM tasks WHERE dedupe_key = ?').bind(`turnover:${stay.id}:${cabin.id}:2027-03-02`).first<string>('id')
    await closeTask(db, owner, cabinJob!, { status: 'done', env })
    // Mar 3: B to A, the lake turns over on its own date. Mar 4: A to B, the cabin's second move date is its own job.
    t.mock.timers.setTime(Date.parse('2027-03-04T01:00:00.000Z'))
    await move(cabin.id)
    t.mock.timers.setTime(Date.parse('2027-03-05T01:00:00.000Z'))
    await move(lake.id)
    assert.deepEqual((await jobs()).slice(1), [job(cabin.id, '2027-03-02', 'done'), job(lake.id, '2027-03-03', 'open'), job(cabin.id, '2027-03-04', 'open')])
    // A person closes the cabin's turnover for that date by hand; moving the guest back and out again the same day leaves it as they closed it.
    const secondCabinJob = await db.prepare('SELECT id FROM tasks WHERE dedupe_key = ?').bind(`turnover:${stay.id}:${cabin.id}:2027-03-04`).first<string>('id')
    await closeTask(db, owner, secondCabinJob!, { status: 'skipped', env })
    await move(cabin.id)
    await move(lake.id)
    assert.deepEqual((await jobs()).slice(1), [job(cabin.id, '2027-03-02', 'done'), job(lake.id, '2027-03-03', 'open'), job(cabin.id, '2027-03-04', 'skipped')])
    // The stay cannot end before the guest moved to the home it is at; a date change that keeps every move keeps their turnovers.
    await assert.rejects(updateStay(db, env, manager, stay.id, { version: (await getStay(db, manager, stay.id)).version, check_out_date: '2027-03-04' }, 'en'), code('STAY_ENDS_BEFORE_MOVE'))
    const shortened = await updateStay(db, env, manager, stay.id, { version: (await getStay(db, manager, stay.id)).version, check_out_date: '2027-03-06' }, 'en')
    assert.deepEqual((await jobs()).slice(1), [job(cabin.id, '2027-03-02', 'done'), job(lake.id, '2027-03-03', 'open'), job(cabin.id, '2027-03-04', 'skipped')])
    // Cancelling the stay closes every turnover still open; the one done stays done.
    await cancelStay(db, env, manager, stay.id, { version: shortened.version, reason: 'Guest left', actorRole: 'owner' })
    assert.deepEqual(await jobs(), [{ dedupe_key: `turnover:${stay.id}`, product_id: lake.id, status: 'cancelled' },
      job(cabin.id, '2027-03-02', 'done'), job(lake.id, '2027-03-03', 'cancelled'), job(cabin.id, '2027-03-04', 'skipped')])
  } finally {
    await runtime.dispose()
  }
})

test('the host moves a guest to another home free every night: its nights, jobs, pending messages and conversation follow, the total stays', { timeout: 120_000 }, async t => {
  const { runtime, db, env, queue } = await boot()
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-01T18:00:00.000Z') })
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site' })
    const lake = await home(db, env, { name: 'Lake', location: 'lake-site', member: `m-${CLEANER}` })
    await saveMessageTemplate(db, env, manager, null, { title: 'After your stay', body: 'Thanks for staying.', schedule: { trigger: 'check_out', offset_days: 1, local_time: '10:00', product_ids: [cabin.id, lake.id] } }, '2027-02-01T18:00:00.000Z')
    const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'move', check_in_date: '2027-03-01', check_out_date: '2027-03-04', ...guest })
    await queue.drain(env, 'stay.changed')
    const blocker = await createStay(db, env, manager, { product_id: lake.id, idempotency_key: 'blocker', check_in_date: '2027-03-03', check_out_date: '2027-03-05', ...guest, guest_name: 'Bo' })
    const state = async () => ({
      booking: await db.prepare('SELECT product_id, booked_product_id, location_id, version, total_minor FROM bookings WHERE id = ?').bind(stay.id).first(),
      nights: (await db.prepare('SELECT product_id, date FROM stay_nights WHERE booking_id = ? ORDER BY date').bind(stay.id).all()).results,
      messages: (await db.prepare("SELECT product_id FROM scheduled_guest_messages WHERE booking_id = ? AND status <> 'sent'").bind(stay.id).all()).results,
      events: await db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND event_name = 'stay.moved'").bind(stay.conversation_id).first('n'),
    })
    const before = await state()
    assert.deepEqual(before.messages, [{ product_id: cabin.id }])
    // Another stay holds the lake's last night: the move is refused naming it, and nothing is written.
    await assert.rejects(moveStay(db, env, manager, stay.id, { version: stay.version, product_id: lake.id }, 'en'),
      (error: unknown) => code('STAY_MOVE_NIGHTS_TAKEN')(error) && (error as Error).message === 'Lake isn’t free on Mar 3.')
    assert.deepEqual(await state(), before)
    await assert.rejects(moveStay(db, env, manager, stay.id, { version: stay.version, product_id: cabin.id }, 'en'), code('STAY_MOVE_SAME_HOME'))
    await assert.rejects(moveStay(db, env, manager, stay.id, { version: stay.version + 1, product_id: lake.id }, 'en'), code('STAY_VERSION_CONFLICT'))
    // A member who looks after neither home cannot move the guest.
    await assert.rejects(moveStay(db, env, outsider, stay.id, { version: stay.version, product_id: lake.id }, 'en'), { status: 403 })

    await cancelStay(db, env, manager, blocker.id, { version: blocker.version })
    const moved = await moveStay(db, env, manager, stay.id, { version: stay.version, product_id: lake.id }, 'en')
    await queue.drain(env, 'stay.changed')
    // A direct stay is booked where the guest now sleeps; the total is the one agreed.
    assert.deepEqual([moved.product_id, moved.booked_product_id, moved.version, moved.total_minor, moved.conversation_id], [lake.id, null, stay.version + 1, 45_000, stay.conversation_id])
    assert.deepEqual(await state(), {
      booking: { product_id: lake.id, booked_product_id: null, location_id: 'lake-site', version: stay.version + 1, total_minor: 45_000 },
      nights: ['2027-03-01', '2027-03-02', '2027-03-03'].map(date => ({ product_id: lake.id, date })),
      messages: [{ product_id: lake.id }],
      events: 1,
    })
    // The cabin's nights are free again and the lake's are taken by the guest.
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: cabin.id, from: '2027-03-01', to: '2027-03-04' })).nights.map(night => night.booking_id), [null, null, null])
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: lake.id, from: '2027-03-01', to: '2027-03-04' })).nights.map(night => night.booking_id), [stay.id, stay.id, stay.id])
    // The lake's member is asked to get it ready by the guest's arrival.
    assert.deepEqual(await db.prepare("SELECT kind, product_id, title, notes, assigned_member_id, due_at, status FROM tasks WHERE dedupe_key = ?").bind(`stay_ready:${stay.id}:${lake.id}`).first(),
      { kind: 'maintenance', product_id: lake.id, title: 'Get Lake ready', notes: 'Ana was moved here and arrives Mon, Mar 1.', assigned_member_id: `m-${CLEANER}`, due_at: '2027-03-01T23:00:00.000Z', status: 'open' })
    // The conversation records the move; nothing is sent to the guest.
    assert.equal(await db.prepare("SELECT count(*) AS n FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id WHERE m.conversation_id = ?").bind(stay.conversation_id).first('n'), 0)
    assert.equal(await db.prepare("SELECT count(*) AS n FROM activity_entries WHERE organization_id = ? AND event_name = 'stay.moved'").bind(ORG).first('n'), 1)

    // Moving back undoes it: the guest is at the cabin again and the lake no longer needs making ready.
    const back = await moveStay(db, env, manager, stay.id, { version: moved.version, product_id: cabin.id }, 'en')
    assert.equal(back.product_id, cabin.id)
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind(`stay_ready:${stay.id}:${lake.id}`).first('status'), 'cancelled')
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind(`stay_ready:${stay.id}:${cabin.id}`).first('status'), 'open')
    await queue.drain(env, 'stay.changed')

    // A member who looks after both homes moves the guest and is answered with the stay where it now is, and the move is published.
    const ownerMembership = await resolveOrganizationMembership(env, { organizationId: ORG, userId: OWNER })
    assert(ownerMembership)
    for (const listingId of [cabin.id, lake.id]) await setListingAccess(db, env, memberAccessPrincipal(ownerMembership, { env }), { listingId, memberId: `m-${OUTSIDER}`, access: 'operations' })
    const byMember = await moveStay(db, env, outsider, stay.id, { version: back.version, product_id: lake.id }, 'en')
    assert.deepEqual([byMember.id, byMember.product_id, byMember.version], [stay.id, lake.id, back.version + 1])
    const published = queue.pending.filter(item => item.body.type === 'stay.changed').map(item => item.body)
    assert.deepEqual(published.map(event => event.type === 'stay.changed' && [event.product_id, event.version, event.prior_homes?.map(home => home.product_id)]), [[lake.id, back.version + 1, [cabin.id]]])
    await queue.drain(env, 'stay.changed')
    assert.deepEqual((await state()).messages, [{ product_id: lake.id }])
  } finally {
    await runtime.dispose()
  }
})

test('an arrival is readied by the preceding confirmed stay’s clean while a request held, then declined, sits between them', { timeout: 120_000 }, async () => {
  const { runtime, db, env: bindings } = await boot()
  try {
    const env = { ...bindings, ...JOB_ALERT_ENV }
    await db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('org-en',?,'en',1,'published')").bind(ORG).run()
    const cabin = await home(db, env, { name: 'Cabin', location: 'cabin-site', member: `m-${CLEANER}` })
    await writeMemberScheduling({ env, userId: OWNER, organizationId: ORG }, `m-${CLEANER}`, { updated_at: null, public_name: 'Cabin host', public_approved: true })
    await updateStayHome(env, db, manager, cabin.id, { timezone: 'UTC', cancellation_policy: 'moderate', long_term_cancellation_policy: 'firm' })
    await addHomePhotos(db, ORG, cabin.id)
    await setProductPublication(db, { env, organizationId: ORG, productId: cabin.id, published: true, actor: { actorId: OWNER } })
    const date = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    const left = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'left', check_in_date: date(3), check_out_date: date(5), ...guest })
    const listing = await readPublicStayHome(db, ORG, cabin.id)
    const quote = await quoteStay(db, ORG, listing, { check_in_date: date(6), check_out_date: date(8), adults: 2 })
    const held = await createStayRequest(db, env, { organizationId: ORG, buyerUserId: OUTSIDER, key: 'between', fingerprint: 'between', home: listing, quote, policy: stayCheckoutPolicy(listing.guestTerms, quote),
      guest: { name: 'Cy', email: 'cy@example.com', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    const arriving = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'arriving', check_in_date: date(9), check_out_date: date(11), ...guest })
    const clean = await db.prepare("SELECT id FROM tasks WHERE dedupe_key = ? AND status = 'open'").bind(`turnover:${left.id}`).first<string>('id')
    assert.ok(clean)
    // The request holds the nights nearest the arrival, and is not a stay that leaves the home to be cleaned.
    assert.deepEqual((await db.prepare('SELECT b.status, n.date FROM stay_nights n JOIN bookings b ON b.id = n.booking_id WHERE n.booking_id = ? ORDER BY n.date').bind(held.id).all()).results,
      [{ status: 'pending', date: date(6) }, { status: 'pending', date: date(7) }])
    assert.equal((await getStay(db, manager, arriving.id)).readiness?.task_id, clean)
    const declined = await executeGuestThreadOperation(db, { threadId: held.conversation_id, organizationId: ORG, action: 'reject', actorUserId: OWNER,
      idempotencyKey: `reject:${held.id}`, stayManager: true, version: held.version, env })
    assert.equal(declined.ok, true)
    assert.equal((await getStay(db, manager, held.id)).status, 'cancelled')
    assert.equal((await getStay(db, manager, arriving.id)).readiness?.task_id, clean)
  } finally {
    await runtime.dispose()
  }
})
